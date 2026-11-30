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
import { PET_SUMMON_CONFIG } from '@/modules/combat/pets';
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

// ============================================================================
// 宠物道（N6 余项：客侧宠物并入对战，链⑤）
//
// classId 只参与宠物道判定（链①-④的数据表全由 `tables` 传入，与 classId 字符串
// 无关），因此宠物夹具直接改写 `build.classId` 即可，不必重建整条数值链。
// ============================================================================

describe('net/panelVerify 宠物道（N6 余项）', () => {
  /** 召唤职业夹具：`pet` 传 undefined 表示不带宠物字段 */
  function makePetFixture(pet?: NetCharacterBuild['pet'], classId = 'warlock') {
    const fixture = makeFixture();
    fixture.build.classId = classId;
    if (pet) fixture.build.pet = pet;
    return fixture;
  }

  it('术士 + 合法解锁集与养成 → 放行，携带房主归一化的宠物数据（exp 归 0）', () => {
    const { snapshot, build, tables } = makePetFixture({
      unlockedPets: ['imp', 'voidwalker'],
      growth: [{ petId: 'imp', bonusLevel: 2, affinity: 50 }]
    });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pet).toEqual({
      owner: 'warlock',
      unlockedPets: ['imp', 'voidwalker'],
      growthByPetId: { imp: { exp: 0, bonusLevel: 2, affinity: 50 } }
    });
  });

  it('不带 pet 字段 → 放行且结果无 pet（无宠物对战零影响）', () => {
    const { snapshot, build, tables } = makePetFixture();

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pet).toBeUndefined();
  });

  it('解锁集重复去重；解锁集外的养成声明按噪声忽略（不校验区间、不拒）', () => {
    const { snapshot, build, tables } = makePetFixture({
      unlockedPets: ['imp', 'imp'],
      growth: [{ petId: 'wolf', bonusLevel: 99, affinity: 9999 }]
    });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pet?.unlockedPets).toEqual(['imp']);
    expect(result.pet?.growthByPetId).toEqual({});
  });

  it('非召唤职业携带宠物构建 → 拒（链⑤第一判）', () => {
    const { snapshot, build, tables } = makePetFixture({ unlockedPets: ['imp'], growth: [] }, 'mage');

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('非召唤职业');
  });

  it('解锁集含跨职业宠物（术士报猎人野兽）→ 拒', () => {
    const { snapshot, build, tables } = makePetFixture({ unlockedPets: ['wolf'], growth: [] });

    const result = verifyDuelPanel(snapshot, build, tables);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('跨职业');
  });

  it('养成等级超上限 / 非整数 → 拒', () => {
    const over = makePetFixture({
      unlockedPets: ['imp'],
      growth: [{ petId: 'imp', bonusLevel: PET_SUMMON_CONFIG.bonusLevelCap + 1, affinity: 0 }]
    });
    const overResult = verifyDuelPanel(over.snapshot, over.build, over.tables);
    expect(overResult.ok).toBe(false);
    if (!overResult.ok) expect(overResult.reason).toContain('养成等级超出合法区间');

    const fraction = makePetFixture({
      unlockedPets: ['imp'],
      growth: [{ petId: 'imp', bonusLevel: 1.5, affinity: 0 }]
    });
    expect(verifyDuelPanel(fraction.snapshot, fraction.build, fraction.tables).ok).toBe(false);
  });

  it('亲密度越界（负值 / 超上限）→ 拒', () => {
    const negative = makePetFixture({
      unlockedPets: ['imp'],
      growth: [{ petId: 'imp', bonusLevel: 0, affinity: -1 }]
    });
    const negResult = verifyDuelPanel(negative.snapshot, negative.build, negative.tables);
    expect(negResult.ok).toBe(false);
    if (!negResult.ok) expect(negResult.reason).toContain('亲密度超出合法区间');

    const overMax = makePetFixture({
      unlockedPets: ['imp'],
      growth: [{ petId: 'imp', bonusLevel: 0, affinity: PET_SUMMON_CONFIG.affinityMax + 1 }]
    });
    expect(verifyDuelPanel(overMax.snapshot, overMax.build, overMax.tables).ok).toBe(false);
  });

  it('养成区间两端（0 与 bonusLevelCap）→ 放行', () => {
    const lower = makePetFixture({
      unlockedPets: ['imp'],
      growth: [{ petId: 'imp', bonusLevel: 0, affinity: PET_SUMMON_CONFIG.affinityMin }]
    });
    expect(verifyDuelPanel(lower.snapshot, lower.build, lower.tables).ok).toBe(true);

    const upper = makePetFixture({
      unlockedPets: ['imp'],
      growth: [
        {
          petId: 'imp',
          bonusLevel: PET_SUMMON_CONFIG.bonusLevelCap,
          affinity: PET_SUMMON_CONFIG.affinityMax
        }
      ]
    });
    const upperResult = verifyDuelPanel(upper.snapshot, upper.build, upper.tables);
    expect(upperResult.ok).toBe(true);
    if (!upperResult.ok) return;
    expect(upperResult.pet?.growthByPetId.imp.bonusLevel).toBe(PET_SUMMON_CONFIG.bonusLevelCap);
  });

  it('猎人职业口径：猎人野兽放行、术士恶魔拒', () => {
    const hunter = makePetFixture({ unlockedPets: ['wolf'], growth: [] }, 'hunter');
    const hunterResult = verifyDuelPanel(hunter.snapshot, hunter.build, hunter.tables);
    expect(hunterResult.ok).toBe(true);
    if (!hunterResult.ok) return;
    expect(hunterResult.pet?.owner).toBe('hunter');

    const mixed = makePetFixture({ unlockedPets: ['wolf', 'imp'] }, 'hunter');
    expect(verifyDuelPanel(mixed.snapshot, mixed.build, mixed.tables).ok).toBe(false);
  });
});
