/**
 * @fileoverview 对战面板复算（net/panelVerify.ts）单元测试
 *
 * 覆盖范围（设计稿 8.3 的四道校验逐条钉死）：
 * 1. 干净构建数据放行，且通过时返回的是**房主复算值**；
 * 2. 篡改声明六维 → 拒（链①精确相等，不留舍入空间）；
 * 3. 篡改声明面板 → 拒（链②±1%，容差内放行）；
 * 4. 表外装备模板 / 槽位与类型不符 → 拒（链③）；
 * 5. 加成层低于装备+天赋+坐骑合计、或高于合计+历史容差 → 拒（链④），边界值放行。
 *
 * 数值全部由**真实派生链**现场算出（不写死期望值），数据表用最小替身——
 * 这样复算器与 character 公式的口径漂移会在本文件立刻炸出来。
 */
import { describe, it, expect } from 'vitest';
import { computeAttributes, computeEffectiveStats, computeInitialStats } from '@/modules/character';
import type { EquipmentItem, Stats } from '@/modules/equipment/types';
import {
  NET_PANEL_HISTORY_TOLERANCE,
  verifyDuelPanel,
  type NetPanelTables
} from '@/modules/net/panelVerify';
import type { NetAttributes, NetCharacterBuild, NetCharacterSnapshot } from '@/modules/net/types';

// ============================================================================
// 夹具：用真实派生链现场算出「诚实玩家」的声明值
// ============================================================================

const RACE_BONUS: Partial<Stats> = { str: 2, con: 2 };
const CLASS_BONUS: Partial<Stats> = { int: 4 };
const POTION: Stats = { str: 1, dex: 1, con: 1, int: 1, wis: 1, cha: 1 };
const ALLOCATED: Stats = { str: 0, dex: 5, con: 4, int: 0, wis: 0, cha: 0 };
const TALENT: Partial<Stats> = { int: 3 };
/** 新手剑：力量 +5，子类型 sword 可占 weapon1/weapon2 槽（与 slotRegistry 的映射同源） */
const WEAPON = {
  id: 'sword-1',
  name: '新手剑',
  subtype: 'sword',
  bonus: { str: 5 }
} as unknown as EquipmentItem;

/** 一份「诚实玩家」的完整输入；override 用于构造各种作弊形状 */
function makeFixture(overrides: {
  bonusStats?: Partial<Stats>;
  equipmentSlots?: { slot: string; templateId: string }[];
} = {}) {
  const bonusStats = overrides.bonusStats ?? { str: 5, int: 3, dex: 2 };
  const equipmentSlots = overrides.equipmentSlots ?? [{ slot: 'weapon1', templateId: 'sword-1' }];
  const build: NetCharacterBuild = {
    raceId: 'human',
    classId: 'mage',
    level: 12,
    potionStats: { ...POTION },
    allocatedStats: { ...ALLOCATED },
    bonusStats: { ...bonusStats },
    equipmentSlots,
    mountChoices: [null, null],
    talentAllocations: { 'tal-int-1': 1 }
  };
  // 声明六维 = 复算六维（诚实玩家两边必然同值）
  const stats = computeEffectiveStats(
    computeInitialStats(RACE_BONUS, CLASS_BONUS),
    POTION,
    ALLOCATED,
    bonusStats
  );
  const full = computeAttributes(stats, 'int');
  const attributes: NetAttributes = {
    maxHp: full.maxHp,
    maxMana: full.maxMana,
    physicalAttack: full.physicalAttack,
    physicalDefense: full.physicalDefense,
    magicAttack: full.magicAttack,
    magicDefense: full.magicDefense,
    critChance: full.critChance,
    dodgeChance: full.dodgeChance
  };
  const snapshot: NetCharacterSnapshot = {
    name: '对手',
    level: 12,
    className: '法师',
    raceName: '人类',
    stats,
    attributes,
    skillIds: []
  };
  const tables: NetPanelTables = {
    raceBonus: { ...RACE_BONUS },
    classBonus: { ...CLASS_BONUS },
    primaryStat: 'int',
    talentStatBonuses: { ...TALENT },
    equipmentTemplates: [WEAPON]
  };
  return { snapshot, build, tables, stats, attributes };
}

describe('net/panelVerify 面板复算', () => {
  it('诚实构建数据放行，且通过时携带的是房主复算值', () => {
    const { snapshot, build, tables, stats, attributes } = makeFixture();

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stats).toEqual(stats);
    expect(result.attributes).toEqual(attributes);
  });

  it('篡改声明六维一项 → 拒（链①精确相等，不留舍入空间）', () => {
    const { snapshot, build, tables } = makeFixture();
    snapshot.stats.dex += 40;

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('六维');
    expect(result.reason).toContain('dex');
  });

  it('篡改声明面板（超容差）→ 拒（链②±1%）', () => {
    const { snapshot, build, tables } = makeFixture();
    snapshot.attributes.maxHp *= 2;

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('面板');
    expect(result.reason).toContain('maxHp');
  });

  it('面板差 1（小数值面板的最低容差）→ 放行，不把人当挂', () => {
    const { snapshot, build, tables } = makeFixture();
    snapshot.attributes.critChance += 1;

    expect(verifyDuelPanel(snapshot, build, tables).ok).toBe(true);
  });

  it('表外装备模板 id → 拒（挡「表外挂装备」）', () => {
    const { snapshot, build, tables } = makeFixture({
      equipmentSlots: [{ slot: 'weapon1', templateId: 'sword-cheat' }]
    });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('不存在');
    expect(result.reason).toContain('sword-cheat');
  });

  it('槽位与装备类型不符 → 拒（武器谎报占头甲位）', () => {
    const { snapshot, build, tables } = makeFixture({
      equipmentSlots: [{ slot: 'helm', templateId: 'sword-1' }]
    });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('槽位与装备类型不符');
  });

  it('声明加成层低于装备+天赋+坐骑合计 → 拒（装备穿了却不认账，聚合值被压低重划）', () => {
    // 装备 str+5、天赋 int+3：声明里把 str 抹成 0（声明六维已按同一份 bonus 自洽）
    const { snapshot, build, tables } = makeFixture({ bonusStats: { int: 3, dex: 2 } });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('低于');
    expect(result.reason).toContain('str');
  });

  it('声明加成层高于合计+历史容差 → 拒（凭空多出的加成）', () => {
    const { snapshot, build, tables } = makeFixture({
      bonusStats: { str: 5, int: 3, dex: 2 + NET_PANEL_HISTORY_TOLERANCE + 1 }
    });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('超出');
  });

  it('加成层恰在区间两端（下界与上界）→ 放行', () => {
    const lower = makeFixture({ bonusStats: { str: 5, int: 3 } });
    expect(verifyDuelPanel(lower.snapshot, lower.build, lower.tables).ok).toBe(true);

    const upper = makeFixture({
      bonusStats: { str: 5 + NET_PANEL_HISTORY_TOLERANCE, int: 3 }
    });
    expect(verifyDuelPanel(upper.snapshot, upper.build, upper.tables).ok).toBe(true);
  });
});
