/**
 * @fileoverview playerStatModifiers 玩家词条三源共用构造层单元测试（P21-012）
 *
 * 本模块存在的意义是「战斗外面板与战斗内结算共用同一构造函数」，故测试分两层：
 * 1. 各来源函数自身的过滤/换算口径（条件求值、登记表白名单、套装 passive 聚合）；
 * 2. **同源断言**——面板算出的暴击率 ÷100 必须逐位等于 `rollPlayerCrit` 交给 RNG 的
 *    概率值。这条断言就是 P21-012 的回归闸：任何一侧私自改换算或钳制，两侧就会分开。
 *
 * Mock 策略：全部为纯函数，无需 Pinia；`SetProgress` 用与
 * useSetBonusHooks.test.ts 相同的最小夹具构造。唯一涉及上报的用例 stub
 * `@/utils/errorReport`，避免测试环境写 localStorage。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  collectSetBonusIntents,
  evaluatePassiveCondition,
  flattenStatModifierGroups,
  passiveStatModifiers,
  playerStatModifierGroups,
  playerStatModifiers,
  resolvePlayerHealBonusPercent,
  setPassiveModifiers,
  setPassiveStatModifiers,
} from '@/modules/combat/composables/helpers/playerStatModifiers';
import {
  extractCritChancePoints,
  resolvePlayerCritChance,
  rollPlayerCrit,
} from '@/modules/combat/composables/helpers/critCalc';
import { STAT_MOD_KEY } from '@/modules/combat/effects/statModifierKeys';
import type { Attributes, PassiveEffect, PassiveSkill } from '@/modules/character';
import type { SetProgress } from '@/modules/equipment/setService';
import type { SetBonusEffect, SetBonusTier } from '@/modules/equipment/setTypes';
import type { Rng } from '@/utils/rng';

const mocks = vi.hoisted(() => ({ errorReporter: { report: vi.fn() } }));
vi.mock('@/utils/errorReport', () => ({ errorReporter: mocks.errorReporter }));

// ==================== 夹具 ====================

/** 构造被动条目（默认给一条常驻暴击词条） */
function makePassive(o: Partial<PassiveSkill> & { effect?: Partial<PassiveEffect> } = {}): PassiveSkill {
  const { effect: effectOverride, ...rest } = o;
  return {
    id: 'p_crit',
    name: '暴击被动',
    description: '描述',
    icon: 'icon',
    classId: 'mage',
    trigger: 'passive',
    ...rest,
    effect: {
      type: 'stat_modifier',
      target: 'self',
      stat: STAT_MOD_KEY.CRIT_CHANCE,
      value: 0.05,
      ...effectOverride,
    },
  } as PassiveSkill;
}

/** 构造单档已激活的套装进度 */
function makeProgress(setId: string, bonuses: SetBonusEffect[]): SetProgress {
  const tier: SetBonusTier = { requiredPieces: 4, bonuses };
  return {
    setId,
    setName: `${setId} 套装`,
    category: 'armor_set',
    totalPieces: 4,
    equippedPieces: 4,
    activeTiers: [tier],
    nextTier: null,
    partsStatus: [],
  };
}

/** 满血满蓝快照（战斗外面板即此口径：无 targetHpRatio） */
const FULL_SNAPSHOT = { hpRatio: 1, mpRatio: 1 };

/** 只关心 critChance 的属性夹具 */
function makeAttrs(critChance: number): Attributes {
  return { critChance } as Attributes;
}

/** 捕获 `rng.bool` 收到的概率值，用于「面板值 = 结算概率」的同源断言 */
function captureRng(): { rng: Rng; handed: () => number | null } {
  let probability: number | null = null;
  return {
    handed: () => probability,
    rng: {
      next: () => 0,
      int: (_min: number, max: number) => max,
      bool: (p: number) => { probability = p; return true; },
      pick: <T,>(arr: readonly T[]): T => arr[0],
    },
  };
}

describe('evaluatePassiveCondition 被动条件求值（战斗内外同一算式）', () => {
  it('hp 条件按快照求值（0.2 < 0.3 成立、0.8 不成立）', () => {
    expect(evaluatePassiveCondition('hp < 0.3', { hpRatio: 0.2, mpRatio: 1 })).toBe(true);
    expect(evaluatePassiveCondition('hp < 0.3', { hpRatio: 0.8, mpRatio: 1 })).toBe(false);
  });

  it('mp 条件按快照求值（maxMana≤0 由调用方折算成 0 传入）', () => {
    expect(evaluatePassiveCondition('mp <= 0.3', { hpRatio: 1, mpRatio: 0 })).toBe(true);
    expect(evaluatePassiveCondition('mp <= 0.3', { hpRatio: 1, mpRatio: 0.9 })).toBe(false);
  });

  it('target_hp 条件无目标快照即不成立（战斗外面板不计入斩杀类词条）', () => {
    expect(evaluatePassiveCondition('target_hp < 0.2', FULL_SNAPSHOT)).toBe(false);
    expect(evaluatePassiveCondition('target_hp < 0.2', { ...FULL_SNAPSHOT, targetHpRatio: 0.1 })).toBe(true);
    expect(evaluatePassiveCondition('target_hp < 0.2', { ...FULL_SNAPSHOT, targetHpRatio: 0.5 })).toBe(false);
  });

  it('未知左侧量不成立、无法解析的条件串成立（与战斗内原实现一致）', () => {
    expect(evaluatePassiveCondition('str < 10', { hpRatio: 0, mpRatio: 0 })).toBe(false);
    expect(evaluatePassiveCondition('hp 低于三成', { hpRatio: 1, mpRatio: 1 })).toBe(true);
  });
});

describe('passiveStatModifiers 被动词条过滤（战斗内外共用）', () => {
  const always = () => true;

  it('只保留已登记消费方的 stat_modifier（未登记与瞬时型一律排除）', () => {
    const list = [
      makePassive({ id: 'ok' }),
      // 未登记 key（P21-005 登记的已知缺口）
      makePassive({ id: 'unwired', effect: { stat: 'max_mana_multiplier', value: 0.1 } }),
      // 瞬时型：已在触发时结算，进列表会让消费方拿到看不懂的条目
      makePassive({ id: 'regen', effect: { stat: STAT_MOD_KEY.MANA_REGEN_PERCENT, value: 0.05 } }),
      // 非 stat_modifier 类型
      makePassive({ id: 'reduce', effect: { type: 'damage_reduction', value: 0.2 } as Partial<PassiveEffect> }),
    ];
    expect(passiveStatModifiers(list, always)).toEqual([{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 }]);
  });

  it('历史别名归一为规范 key（老存档里的 physical_attack）', () => {
    const list = [makePassive({ id: 'alias', effect: { stat: 'physical_attack', value: 0.15 } })];
    expect(passiveStatModifiers(list, always)).toEqual([
      { stat: STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER, value: 0.15 },
    ]);
  });

  it('条件不成立的词条被剔除，且 targetId 透传给求值器', () => {
    const list = [makePassive({ id: 'exec', effect: { condition: 'target_hp < 0.2' } })];
    const seen: Array<string | undefined> = [];
    const result = passiveStatModifiers(list, (cond, targetId) => {
      seen.push(targetId);
      return cond === 'target_hp < 0.2' && targetId === 'e1';
    }, 'e1');
    expect(result).toEqual([{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 }]);
    expect(seen).toEqual(['e1']);
    expect(passiveStatModifiers(list, () => false)).toEqual([]);
  });
});

describe('套装 passive 词条（collectSetBonusIntents / setPassiveModifiers）', () => {
  beforeEach(() => mocks.errorReporter.report.mockReset());

  it('crit 修正以 0~1 小数下发 crit_chance，不预乘 100（P16-003 口径迁移后不变）', () => {
    const sets = [makeProgress('helper_p21_crit', [{ kind: 'trigger', triggerId: 'crit_bonus_3_percent', description: '4件：暴击率 +3%' }])];
    expect(setPassiveModifiers(sets)).toEqual({ healBonus: 0, critBonus: 0.03, magicDamageBonus: 0 });
    expect(setPassiveStatModifiers(setPassiveModifiers(sets))).toEqual([{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.03 }]);
  });

  it('heal 只进聚合值、不进 stat_modifier 列表；magic_damage 落到魔法伤害乘区', () => {
    const sets = [
      makeProgress('helper_p21_heal', [{ kind: 'trigger', triggerId: 'heal_bonus_20_percent', description: '4件：治疗 +20%' }]),
      makeProgress('helper_p21_magic', [{ kind: 'trigger', triggerId: 'magic_damage_bonus_12_percent', description: '4件：魔法伤害 +12%' }]),
    ];
    const merged = setPassiveModifiers(sets);
    expect(merged.healBonus).toBe(0.2);
    expect(merged.magicDamageBonus).toBe(0.12);
    expect(setPassiveStatModifiers(merged)).toEqual([{ stat: STAT_MOD_KEY.BONUS_MAGIC_DAMAGE_PERCENT, value: 0.12 }]);
  });

  it('percent_stat 无归属方仍上报一次（P15-213 上报口径随函数迁移保持）', () => {
    const sets = [makeProgress('helper_p21_unowned', [{ kind: 'percent_stat', stat: 'dex', percent: 0.03, description: '4件：敏捷 +3%' }])];
    expect(collectSetBonusIntents(sets, 'passive')).toEqual([]);
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const context = mocks.errorReporter.report.mock.calls[0][2] as { setId: string; effectKind: string };
    expect(context.setId).toBe('helper_p21_unowned');
    expect(context.effectKind).toBe('percent_stat');
  });
});

describe('playerStatModifierGroups / playerStatModifiers 三源合成', () => {
  it('按来源分组，拼平顺序为被动 → 天赋 → 套装（与战斗内五处一致）', () => {
    const groups = playerStatModifierGroups({
      passives: [makePassive({ id: 'p' })],
      talents: [{ stat: STAT_MOD_KEY.CRIT_DAMAGE_MULTIPLIER, value: 0.15 }],
      sets: [makeProgress('helper_p21_order', [{ kind: 'trigger', triggerId: 'crit_bonus_5_percent', description: '4件：暴击率 +5%' }])],
      condition: FULL_SNAPSHOT,
    });
    expect(groups.passive).toEqual([{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 }]);
    expect(groups.talent).toEqual([{ stat: STAT_MOD_KEY.CRIT_DAMAGE_MULTIPLIER, value: 0.15 }]);
    expect(groups.set).toEqual([{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 }]);
    expect(flattenStatModifierGroups(groups)).toEqual([
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 },
      { stat: STAT_MOD_KEY.CRIT_DAMAGE_MULTIPLIER, value: 0.15 },
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 },
    ]);
  });

  it('被动条件按快照实时过滤：低血词条在满血时不计入面板', () => {
    const list = [makePassive({ id: 'lowhp', effect: { stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.15, condition: 'hp < 0.3' } })];
    expect(playerStatModifiers({ passives: list, talents: [], sets: [], condition: FULL_SNAPSHOT })).toEqual([]);
    expect(playerStatModifiers({ passives: list, talents: [], sets: [], condition: { hpRatio: 0.2, mpRatio: 1 } })).toEqual([
      { stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.15 },
    ]);
  });

  it('斩杀型（target_hp）词条战斗外不计入，常驻与低血词条计入', () => {
    const list = [
      makePassive({ id: 'exec', effect: { stat: STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER, value: 0.15, condition: 'target_hp < 0.2' } }),
      makePassive({ id: 'crit' }),
      makePassive({ id: 'lowhp', effect: { stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.15, condition: 'hp < 0.3' } }),
    ];
    const result = playerStatModifiers({ passives: list, talents: [], sets: [], condition: FULL_SNAPSHOT });
    expect(result).toEqual([{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 }]);
  });
});

describe('面板暴击率与战斗结算同源（P21-012 回归闸）', () => {
  it('面板值（基础 + 被动 + 天赋 + 套装）与 rollPlayerCrit 交给 RNG 的概率逐位相同', () => {
    const attrs = makeAttrs(18);
    const modifiers = playerStatModifiers({
      passives: [makePassive({ id: 'mage_crit', effect: { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 } })],
      talents: [{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.03 }, { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.03 }],
      sets: [makeProgress('helper_p21_same', [{ kind: 'trigger', triggerId: 'crit_bonus_7_percent', description: '4件：暴击率 +7%' }])],
      condition: FULL_SNAPSHOT,
    });

    // 面板侧：Math.floor 仅为去掉浮点尾数（0.08×100 = 8.000000000000002），不参与钳制
    const panelValue = Math.floor(resolvePlayerCritChance(attrs, modifiers));
    expect(panelValue).toBe(36);

    // 结算侧：同一个词条列表下 rollPlayerCrit 递给 rng.bool 的概率必须就是 0.36
    const { rng, handed } = captureRng();
    rollPlayerCrit(attrs, rng, modifiers);
    expect(handed()).toBeCloseTo(panelValue / 100, 10);
  });

  it('超过 100 钳到 100、负向修正钳到 0（面板与结算共用同一次钳制）', () => {
    expect(resolvePlayerCritChance(makeAttrs(95), [{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.2 }])).toBe(100);
    expect(resolvePlayerCritChance(makeAttrs(10), [{ stat: STAT_MOD_KEY.CRIT_CHANCE, value: -0.5 }])).toBe(0);
    expect(resolvePlayerCritChance(makeAttrs(18))).toBe(18);
  });

  it('非有限值的词条条目逐条丢弃，不污染面板值', () => {
    expect(extractCritChancePoints([
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: Number.NaN },
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: Number.POSITIVE_INFINITY },
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.03 },
    ])).toBe(3);
    expect(resolvePlayerCritChance(makeAttrs(18), [
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: Number.NaN },
    ])).toBe(18);
  });
});

describe('resolvePlayerHealBonusPercent 治疗乘区三源合计（P21-059）', () => {
  it('面板 + 词条（×100）+ 套装（加性小数 ×100）三项相加，与两处结算式逐字同式', () => {
    expect(resolvePlayerHealBonusPercent(
      { healBonus: 12 },
      [{ stat: STAT_MOD_KEY.HEAL_BONUS_MULTIPLIER, value: 0.15 }],
      0.1,
    )).toBeCloseTo(12 + 15 + 10, 10);
  });

  it('套装参数缺省为 0；非治疗词条与其他乘区词条一律不计入', () => {
    expect(resolvePlayerHealBonusPercent({ healBonus: 12 }, [
      { stat: STAT_MOD_KEY.HEAL_BONUS_MULTIPLIER, value: 0.15 },
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 },
      { stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.1 },
    ])).toBeCloseTo(27, 10);
    expect(resolvePlayerHealBonusPercent({ healBonus: 12 })).toBe(12);
  });

  it('不做上限钳制：治疗乘区本就没有上限，除法（HEAL_BONUS_DIVISOR）留在调用方', () => {
    expect(resolvePlayerHealBonusPercent(
      { healBonus: 90 },
      [{ stat: STAT_MOD_KEY.HEAL_BONUS_MULTIPLIER, value: 0.5 }],
      0.2,
    )).toBeCloseTo(160, 10);
  });

  it('面板值或套装加成为非有限值时逐源归 0，不把治疗量污染成 NaN', () => {
    expect(resolvePlayerHealBonusPercent({ healBonus: Number.NaN }, [], 0.1)).toBe(10);
    expect(resolvePlayerHealBonusPercent({ healBonus: 12 }, [], Number.NaN)).toBe(12);
  });
});
