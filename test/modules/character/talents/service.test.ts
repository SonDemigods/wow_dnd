/**
 * @fileoverview 天赋系统纯函数服务层单元测试（QA-3）
 *
 * 覆盖 service.ts 的 12 个导出函数：
 * 1. meetsRequirements：前置条件校验
 * 2. getTreeSpentPoints：单树已投入点数
 * 3. isTierUnlocked：tier1/2/3 解锁阈值边界
 * 4. canLearnTalent：综合校验 6 个失败分支 + 成功路径
 * 5. createEmptyEffectSummary：空聚合对象形状
 * 6. calculateTalentEffects：7 种 effect 类型累加（T0-2 移除 special）
 * 7. getTalentStatBonuses：仅 stat_bonus 映射、过滤非基础属性
 * 8. calculateSpentPoints：已使用总点数
 * 9. calculateAvailablePoints：剩余点数 clamp 至 0
 * 10. learnTalent：纯函数返回新对象、不修改原对象
 * 11. resetAllocations：返回空对象
 * 12. createInitialTalentState：按等级计算初始点数
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - mock @/modules/config 的 configCache.getTalentById / getTalentTreesByClassId，
 *    使 canLearnTalent / calculateTalentEffects / getTalentStatBonuses 在受控 fixture 下测试。
 *  - 纯函数无状态、无 DB、无 eventBus 依赖。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Talent, TalentTree, TalentEffect } from '@/modules/character/talents/types';
import { TALENT_POINT_RULES, calculateTotalTalentPoints } from '@/modules/character/talents/types';

/** mock configCache，使 service 在受控 fixture 下测试（替代原 @/data/config_class_talents） */
const getTalentByIdMock = vi.fn();
const getTalentTreesByClassIdMock = vi.fn();
vi.mock('@/modules/config', () => ({
  configCache: {
    getTalentById: (id: string) => getTalentByIdMock(id),
    getTalentTreesByClassId: (id: string) => getTalentTreesByClassIdMock(id),
    getSetDefinitions: vi.fn(() => []),
    getPassivesByClassId: vi.fn(() => []),
    loadAll: vi.fn(() => Promise.resolve()),
  },
}));

import {
  meetsRequirements,
  getTreeSpentPoints,
  getColSpentPoints,
  isTierUnlocked,
  canLearnTalent,
  createEmptyEffectSummary,
  calculateTalentEffects,
  getDamageMultiplierByType,
  describeTalentEffects,
  getTalentStatBonuses,
  calculateSpentPoints,
  calculateAvailablePoints,
  learnTalent,
  unlearnTalent,
  resetAllocations,
  createInitialTalentState,
} from '@/modules/character/talents/service';
// 从 configCache mock 中取出 spy 引用
const getTalentById = getTalentByIdMock;
const getTalentTreesByClassId = getTalentTreesByClassIdMock;

// ==================== Fixture 工厂 ====================

/** 构造天赋节点 */
function makeTalent(o: Partial<Talent> = {}): Talent {
  return {
    id: 't1',
    name: 'T1',
    description: 'd',
    icon: 'i',
    tier: 1,
    maxRank: 3,
    effects: [],
    ...o,
  } as Talent;
}

/** 构造天赋树 */
function makeTree(o: Partial<TalentTree> = {}): TalentTree {
  return {
    id: 'warrior_arms',
    name: '武器',
    classId: 'warrior' as never,
    icon: 'i',
    description: '武器系',
    talents: [
      makeTalent({ id: 't1', tier: 1 }),
      makeTalent({ id: 't2', tier: 2 }),
      makeTalent({ id: 't3', tier: 3 }),
    ],
    ...o,
  } as TalentTree;
}

/**
 * 构造天赋效果
 *
 * P3-139 修复后：TalentEffect 为可辨识联合类型，每个分支有独立的必填字段。
 * 默认构造 stat_bonus 分支（stat='str'），调用方可通过 o 覆盖 type 与其他字段。
 * 对于 resource_bonus 分支，stat 默认为 'rage_max'（合法 ResourceStatKey）。
 */
function makeEffect(o: Partial<TalentEffect> = {}): TalentEffect {
  // 根据传入的 type 推断默认必填字段（可辨识联合分支的差异化默认值）
  const type = o.type ?? 'stat_bonus';
  const defaultsByType: Record<string, Partial<TalentEffect>> = {
    stat_bonus: { stat: 'str' },
    resource_bonus: { stat: 'rage_max' },
    skill_enhance: { targetSkill: 'fireball' },
    // T1-2：crit_bonus 退役，stat_modifier 承载暴击语义（默认 crit_chance）
    stat_modifier: { stat: 'crit_chance' },
    proc: { trigger: 'on_hit', chance: 0.15, effectType: 'burn', value: 5, turns: 2, target: 'enemy' },
    active_unlock: { skillId: 'fireball' },
    damage_multiplier: {},
    damage_reduction: {},
    healing_multiplier: {},
    unlock_pet: { petType: 'cat' },
  };
  return {
    type: 'stat_bonus',
    valuePerRank: 1,
    ...defaultsByType[type],
    ...o,
  } as TalentEffect;
}

// ==================== 测试用例 ====================

describe('talents/service - 天赋纯函数服务层', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // -------------------- meetsRequirements --------------------
  describe('meetsRequirements - 前置条件校验', () => {
    it('requires 为空时返回 true', () => {
      const talent = makeTalent({ requires: [] });
      expect(meetsRequirements(talent, {})).toBe(true);
    });

    it('requires 为 undefined 时返回 true', () => {
      const talent = makeTalent({});
      delete talent.requires;
      expect(meetsRequirements(talent, {})).toBe(true);
    });

    it('所有前置天赋已学习（等级 > 0）时返回 true', () => {
      const talent = makeTalent({ requires: ['a', 'b'] });
      expect(meetsRequirements(talent, { a: 1, b: 2 })).toBe(true);
    });

    it('部分前置未学习时返回 false', () => {
      const talent = makeTalent({ requires: ['a', 'b'] });
      expect(meetsRequirements(talent, { a: 1, b: 0 })).toBe(false);
    });

    it('全部前置未学习时返回 false', () => {
      const talent = makeTalent({ requires: ['a', 'b'] });
      expect(meetsRequirements(talent, { a: 0, b: 0 })).toBe(false);
    });

    it('前置 ID 在 allocations 中不存在时返回 false', () => {
      const talent = makeTalent({ requires: ['a'] });
      expect(meetsRequirements(talent, {})).toBe(false);
    });
  });

  // -------------------- getTreeSpentPoints --------------------
  describe('getTreeSpentPoints - 单树已投入点数', () => {
    it('空 allocations 返回 0', () => {
      const tree = makeTree();
      expect(getTreeSpentPoints(tree, {})).toBe(0);
    });

    it('部分天赋已学习时累加等级', () => {
      const tree = makeTree({
        talents: [
          makeTalent({ id: 't1' }),
          makeTalent({ id: 't2' }),
          makeTalent({ id: 't3' }),
        ],
      });
      expect(getTreeSpentPoints(tree, { t1: 2, t3: 1 })).toBe(3);
    });

    it('全部天赋已学习时累加全部等级', () => {
      const tree = makeTree({
        talents: [
          makeTalent({ id: 't1' }),
          makeTalent({ id: 't2' }),
        ],
      });
      expect(getTreeSpentPoints(tree, { t1: 3, t2: 3 })).toBe(6);
    });

    it('allocations 中包含树外天赋 ID 时不计入', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1' })],
      });
      expect(getTreeSpentPoints(tree, { t1: 1, other: 5 })).toBe(1);
    });
  });

  // -------------------- isTierUnlocked --------------------
  describe('isTierUnlocked - 层级解锁', () => {
    it('tier 1 始终解锁（allocations 为空）', () => {
      const tree = makeTree();
      const talent = makeTalent({ tier: 1 });
      expect(isTierUnlocked(talent, tree, {})).toBe(true);
    });

    it('tier 2：已投入点数 < 阈值时未解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 2 });
      // rowUnlockRequirements[1] = 3，spent=2
      expect(isTierUnlocked(talent, tree, { t1: 2 })).toBe(false);
    });

    it('tier 2：已投入点数 = 阈值时解锁（边界）', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 2 });
      expect(isTierUnlocked(talent, tree, { t1: 3 })).toBe(true);
    });

    it('tier 2：已投入点数 > 阈值时解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 2 });
      expect(isTierUnlocked(talent, tree, { t1: 4 })).toBe(true);
    });

    it('tier 3：已投入点数 < 阈值时未解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 3 });
      // rowUnlockRequirements[2] = 6，spent=5
      expect(isTierUnlocked(talent, tree, { t1: 5 })).toBe(false);
    });

    it('tier 3：已投入点数 = 阈值时解锁（边界）', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 3 });
      expect(isTierUnlocked(talent, tree, { t1: 6 })).toBe(true);
    });

    it('tier 3：已投入点数 > 阈值时解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 3 });
      expect(isTierUnlocked(talent, tree, { t1: 7 })).toBe(true);
    });

    // tier 4/5/6 解锁阈值边界测试（新规则：累计 9/12/15）
    it('tier 4：已投入点数 < 阈值（9）时未解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 4 });
      expect(isTierUnlocked(talent, tree, { t1: 8 })).toBe(false);
    });

    it('tier 4：已投入点数 = 阈值（9）时解锁（边界）', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 4 });
      expect(isTierUnlocked(talent, tree, { t1: 9 })).toBe(true);
    });

    it('tier 5：已投入点数 < 阈值（12）时未解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 5 });
      expect(isTierUnlocked(talent, tree, { t1: 11 })).toBe(false);
    });

    it('tier 5：已投入点数 = 阈值（12）时解锁（边界）', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 5 });
      expect(isTierUnlocked(talent, tree, { t1: 12 })).toBe(true);
    });

    it('tier 6：已投入点数 < 阈值（15）时未解锁', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 6 });
      expect(isTierUnlocked(talent, tree, { t1: 14 })).toBe(false);
    });

    it('tier 6：已投入点数 = 阈值（15）时解锁（边界）', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1 })],
      });
      const talent = makeTalent({ tier: 6 });
      expect(isTierUnlocked(talent, tree, { t1: 15 })).toBe(true);
    });

    it('未知 tier（非 1/2/3/4/5/6）返回 false', () => {
      const tree = makeTree();
      const talent = makeTalent({ tier: 99 as never });
      // rowUnlockRequirements[98] 为 undefined，>= undefined 为 false
      expect(isTierUnlocked(talent, tree, { t1: 100 })).toBe(false);
    });
  });

  // -------------------- canLearnTalent --------------------
  describe('canLearnTalent - 综合可学习性校验', () => {
    /** 构造已注册天赋的常见场景 */
    function setupFoundTalent(overrides: Partial<Talent> = {}, treeOverrides: Partial<TalentTree> = {}) {
      const tree = makeTree({
        classId: 'warrior' as never,
        talents: [makeTalent({ id: 't1', tier: 1, maxRank: 3, ...overrides })],
        ...treeOverrides,
      });
      const talent = tree.talents[0];
      vi.mocked(getTalentById).mockReturnValue({ talent, tree });
      return { talent, tree };
    }

    it('天赋不存在时返回 false', () => {
      vi.mocked(getTalentById).mockReturnValue(undefined);
      const result = canLearnTalent('unknown', 'warrior', {}, 5);
      expect(result).toEqual({ canLearn: false, reason: '天赋不存在' });
    });

    it('职业不匹配时返回 false', () => {
      const tree = makeTree({ classId: 'mage' as never, talents: [makeTalent({ id: 't1' })] });
      vi.mocked(getTalentById).mockReturnValue({ talent: tree.talents[0], tree });
      const result = canLearnTalent('t1', 'warrior', {}, 5);
      expect(result).toEqual({ canLearn: false, reason: '该天赋不属于当前职业' });
    });

    it('可用点数 <= 0 时返回 false', () => {
      setupFoundTalent();
      const result = canLearnTalent('t1', 'warrior', {}, 0);
      expect(result).toEqual({ canLearn: false, reason: '没有可用的天赋点数' });
    });

    it('可用点数为负数时返回 false', () => {
      setupFoundTalent();
      const result = canLearnTalent('t1', 'warrior', {}, -1);
      expect(result).toEqual({ canLearn: false, reason: '没有可用的天赋点数' });
    });

    it('当前等级已达 maxRank 时返回 false', () => {
      setupFoundTalent({ maxRank: 3 });
      const result = canLearnTalent('t1', 'warrior', { t1: 3 }, 5);
      expect(result).toEqual({ canLearn: false, reason: '该天赋已达最大等级' });
    });

    it('前置天赋未学习时返回 false', () => {
      // tier 1 + requires，避免 isTierUnlocked 分支干扰
      setupFoundTalent({ tier: 1, requires: ['pre'], maxRank: 3 });
      const result = canLearnTalent('t1', 'warrior', {}, 5);
      expect(result).toEqual({ canLearn: false, reason: '前置天赋未学习' });
    });

    it('层级未解锁时返回 false', () => {
      // tier 2，spent=0 < tier2Requirement
      setupFoundTalent({ tier: 2, maxRank: 3 });
      const result = canLearnTalent('t1', 'warrior', {}, 5);
      expect(result.canLearn).toBe(false);
      expect(result.reason).toContain('需要该系投入更多点数解锁第 2 层');
    });

    it('全部校验通过时返回 canLearn=true', () => {
      setupFoundTalent({ tier: 1, maxRank: 3 });
      const result = canLearnTalent('t1', 'warrior', {}, 5);
      expect(result).toEqual({ canLearn: true, reason: '' });
    });

    it('已投入部分等级但未满 maxRank 时可继续学习', () => {
      // P5-011 修复：maxPointsPerTalent=2 生效，effective maxRank = min(maxRank, 2)
      // maxRank:3 配合 currentRank:1 验证"部分投入可继续"逻辑
      setupFoundTalent({ tier: 1, maxRank: 3 });
      const result = canLearnTalent('t1', 'warrior', { t1: 1 }, 5);
      expect(result.canLearn).toBe(true);
    });
  });

  // -------------------- createEmptyEffectSummary --------------------
  describe('createEmptyEffectSummary - 空聚合对象', () => {
    it('返回形状正确的空对象', () => {
      const summary = createEmptyEffectSummary();
      expect(summary).toEqual({
        statBonuses: {},
        damageMultiplier: 0,
        // T1-1：伤害倍率分型池
        physicalDamageMultiplier: 0,
        magicalDamageMultiplier: 0,
        statModifiers: [],
        damageReduction: 0,
        resourceBonuses: {},
        healingMultiplier: 0,
        // P9-083 修复：测试更新 — hpMultiplier 字段已移除（死代码）
        // T0-2 清理：specialEffects 字段已移除（special 效果类型为死代码）
        skillEnhancements: [],
        unlockedPets: [],
        // T1-3：机制型效果聚合字段
        cooldownReduction: 0,
        resourceCostReduction: 0,
        procs: [],
        unlockedSkills: [],
        // P1-1：宠物分支伤害倍率聚合字段
        petDamageMultiplier: 0,
      });
    });

    it('每次调用返回独立对象（非单例引用）', () => {
      const a = createEmptyEffectSummary();
      const b = createEmptyEffectSummary();
      a.statBonuses.str = 1;
      a.damageMultiplier = 0.5;
      // P9-083 修复：测试更新 — hpMultiplier 字段已移除
      expect(b.statBonuses.str).toBeUndefined();
      expect(b.damageMultiplier).toBe(0);
    });
  });

  // -------------------- calculateTalentEffects --------------------
  describe('calculateTalentEffects - 效果聚合', () => {
    it('无天赋树时返回空聚合对象', () => {
      vi.mocked(getTalentTreesByClassId).mockReturnValue([]);
      const summary = calculateTalentEffects('warrior', {});
      expect(summary).toEqual(createEmptyEffectSummary());
    });

    it('allocations 为空时不累加任何效果', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', {});
      expect(summary.statBonuses.str).toBeUndefined();
    });

    it('rank <= 0 的天赋跳过不累加', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 0 });
      expect(summary.statBonuses.str).toBeUndefined();
    });

    it('stat_bonus 累加 valuePerRank * rank', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 3 });
      expect(summary.statBonuses.str).toBe(6);
    });

    it('stat_bonus 同属性多天赋累加', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 1 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2, t2: 1 });
      expect(summary.statBonuses.str).toBe(5);
    });

    it('damage_multiplier 累加', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.1 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 3 });
      expect(summary.damageMultiplier).toBeCloseTo(0.3);
    });

    it('T1-1：damage_multiplier 限定 damageType 时进入分型池，不进全类型池', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'damage_multiplier', damageType: 'physical', valuePerRank: 0.05 })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'damage_multiplier', damageType: 'magical', valuePerRank: 0.04 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2, t2: 2 });
      expect(summary.physicalDamageMultiplier).toBeCloseTo(0.1);
      expect(summary.magicalDamageMultiplier).toBeCloseTo(0.08);
      expect(summary.damageMultiplier).toBe(0);
    });

    it('T1-1：getDamageMultiplierByType = 全类型池 + 该类型分型池', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.06 })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'damage_multiplier', damageType: 'physical', valuePerRank: 0.05 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 1, t2: 1 });
      expect(getDamageMultiplierByType(summary, 'physical')).toBeCloseTo(0.11);
      expect(getDamageMultiplierByType(summary, 'magical')).toBeCloseTo(0.06);
    });

    it('petDamageMultiplier：hunter_beast 分支的 damage_multiplier 单独聚合（P1-1）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 'hunter_beast_t3',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.08 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { hunter_beast_t3: 2 });
      expect(summary.petDamageMultiplier).toBeCloseTo(0.16);
      // 全局聚合同样累加（供玩家自身伤害使用）
      expect(summary.damageMultiplier).toBeCloseTo(0.16);
    });

    it('petDamageMultiplier：warlock_demon 分支同样聚合（P1-1）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 'warlock_demon_t3',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.09 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warlock', { warlock_demon_t3: 1 });
      expect(summary.petDamageMultiplier).toBeCloseTo(0.09);
    });

    it('petDamageMultiplier：非宠物分支不计入（P1-1 职业强关联）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 'hunter_marks_t2',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.08 })],
          }),
          makeTalent({
            id: 'warlock_dest_t1',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.06 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { hunter_marks_t2: 2, warlock_dest_t1: 1 });
      // 仅全局聚合累加，宠物倍率保持 0
      expect(summary.damageMultiplier).toBeCloseTo(0.22);
      expect(summary.petDamageMultiplier).toBe(0);
    });

    it('petDamageMultiplier：宠物分支与非宠物分支混合累加（P1-1）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 'hunter_beast_t3',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.08 })],
          }),
          makeTalent({
            id: 'hunter_marks_t2',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.08 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { hunter_beast_t3: 1, hunter_marks_t2: 1 });
      expect(summary.damageMultiplier).toBeCloseTo(0.16);
      expect(summary.petDamageMultiplier).toBeCloseTo(0.08);
    });

    it('damage_reduction 累加', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'damage_reduction', valuePerRank: 0.05 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2 });
      expect(summary.damageReduction).toBeCloseTo(0.1);
    });

    it('T1-2：stat_modifier 聚合进 statModifiers（crit_chance/crit_damage_multiplier）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_modifier', stat: 'crit_chance', valuePerRank: 0.02 })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'stat_modifier', stat: 'crit_damage_multiplier', valuePerRank: 0.1 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 3, t2: 2 });
      expect(summary.statModifiers).toEqual([
        { stat: 'crit_chance', value: 0.06 },
        { stat: 'crit_damage_multiplier', value: 0.2 },
      ]);
    });

    it('T1-3：cooldown_reduction / resource_cost_reduction 按等级累加', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [
              makeEffect({ type: 'cooldown_reduction', valuePerRank: 0.05 }),
              makeEffect({ type: 'resource_cost_reduction', valuePerRank: 0.04 }),
            ],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2 });
      expect(summary.cooldownReduction).toBeCloseTo(0.1);
      expect(summary.resourceCostReduction).toBeCloseTo(0.08);
    });

    it('T1-3：proc 一次性收集（参数不随等级累乘）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({
              type: 'proc', trigger: 'on_hit', chance: 0.15,
              effectType: 'burn', value: 5, turns: 2, target: 'enemy',
            })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2 });
      expect(summary.procs).toHaveLength(1);
      expect(summary.procs[0]).toMatchObject({
        trigger: 'on_hit', chance: 0.15, effectType: 'burn', value: 5, turns: 2, target: 'enemy',
      });
    });

    it('T1-3：active_unlock 收集 skillId（rank>0 才收集）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'active_unlock', skillId: 'fireball' })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      expect(calculateTalentEffects('mage', { t1: 1 }).unlockedSkills).toEqual(['fireball']);
      expect(calculateTalentEffects('mage', {}).unlockedSkills).toEqual([]);
    });

    it('resource_bonus 累加到 resourceBonuses', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'resource_bonus', stat: 'rage_max', valuePerRank: 5 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2 });
      expect(summary.resourceBonuses.rage_max).toBe(10);
    });

    it('resource_bonus 同资源多天赋累加', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'resource_bonus', stat: 'mana_max', valuePerRank: 0.1 })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'resource_bonus', stat: 'mana_max', valuePerRank: 0.05 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('mage', { t1: 3, t2: 2 });
      expect(summary.resourceBonuses.mana_max).toBeCloseTo(0.4);
    });

    it('healing_multiplier 累加（P2-75 修复）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'healing_multiplier', valuePerRank: 0.08 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 3 });
      expect(summary.healingMultiplier).toBeCloseTo(0.24);
    });

    // P9-083 修复：测试更新 — hp_multiplier 效果类型已移除（死代码），删除相关测试用例
    // T0-2 清理：special 效果类型已移除（死代码），删除相关测试用例

    it('skill_enhance 追加到 skillEnhancements', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'skill_enhance', targetSkill: 'fireball', valuePerRank: 0.15 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('warrior', { t1: 2 });
      expect(summary.skillEnhancements).toEqual([{ skillId: 'fireball', value: 0.3 }]);
    });

    // P3-156 新增：unlock_pet 效果聚合测试
    it('unlock_pet 收集 petType 到 unlockedPets', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'cat' })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { t1: 1 });
      expect(summary.unlockedPets).toEqual(['cat']);
    });

    it('unlock_pet 多天赋累加不同 petType', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'cat' })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'boar' })],
          }),
          makeTalent({
            id: 't3',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'devilsaur' })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { t1: 1, t2: 1, t3: 1 });
      expect(summary.unlockedPets).toEqual(['cat', 'boar', 'devilsaur']);
    });

    it('unlock_pet 相同 petType 不重复收集（去重）', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'cat' })],
          }),
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'cat' })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { t1: 1, t2: 1 });
      expect(summary.unlockedPets).toEqual(['cat']);
    });

    it('unlock_pet rank=0 时不收集', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'unlock_pet', petType: 'cat' })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const summary = calculateTalentEffects('hunter', { t1: 0 });
      expect(summary.unlockedPets).toEqual([]);
    });

    it('多天赋树效果跨树累加', () => {
      const tree1 = makeTree({
        id: 'arms',
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 })],
          }),
        ],
      });
      const tree2 = makeTree({
        id: 'fury',
        talents: [
          makeTalent({
            id: 't2',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 1 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree1, tree2]);
      const summary = calculateTalentEffects('warrior', { t1: 2, t2: 1 });
      expect(summary.statBonuses.str).toBe(5);
    });
  });

  // -------------------- getTalentStatBonuses --------------------
  // -------------------- describeTalentEffects（T1-4） --------------------
  describe('describeTalentEffects - 效果描述数据化', () => {
    it('数值效果生成当前/下一级文本（数字与配置同源）', () => {
      const talent = makeTalent({
        maxRank: 2,
        effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 5 })],
      });
      const displays = describeTalentEffects(talent, 1);
      expect(displays).toHaveLength(1);
      expect(displays[0]).toEqual({
        label: '属性',
        currentText: '力量 +5',
        nextText: '力量 +10',
      });
    });

    it('满级后下一级文本为空', () => {
      const talent = makeTalent({
        maxRank: 2,
        effects: [makeEffect({ type: 'damage_multiplier', damageType: 'physical', valuePerRank: 0.05 })],
      });
      const displays = describeTalentEffects(talent, 2);
      expect(displays[0].currentText).toBe('物理伤害提升 10%');
      expect(displays[0].nextText).toBe('');
    });

    it('rank=0 时当前文本为空，一次性效果（proc）走解锁语义', () => {
      const talent = makeTalent({
        maxRank: 1,
        effects: [
          makeEffect({ type: 'damage_reduction', valuePerRank: 0.05 }),
          makeEffect({ type: 'proc', trigger: 'on_hit', chance: 0.15, effectType: 'burn', value: 5, turns: 2, target: 'enemy' }),
        ],
      });
      const displays = describeTalentEffects(talent, 0);
      expect(displays[0].currentText).toBe('');
      expect(displays[0].nextText).toBe('受到伤害减免 5%');
      expect(displays[1].label).toBe('触发');
      expect(displays[1].currentText).toBe('');
      // P20-023：原断言 `15% 概率施加 burn` 固化的正是「把英文枚举直接渲染给玩家」这一缺陷，
      // 按新契约改为中文名（效果名全库唯一来源 `EFFECT_TYPE_NAMES`）
      expect(displays[1].nextText).toContain('15% 概率施加 灼烧');
    });

    // P21-041 修复：tooltip 三处把内部标识直接插进面向玩家的文本
    // （`rage上限 +20` / `「warrior_bloodthirst」伤害提升` / `已解锁技能 paladin_light_of_dawn`）。

    it('resource_bonus 用资源中文名，不吐 ResourceStatKey 裸键（P21-041）', () => {
      const talent = makeTalent({
        maxRank: 2,
        effects: [makeEffect({ type: 'resource_bonus', stat: 'rage_max', valuePerRank: 10 })],
      });
      const displays = describeTalentEffects(talent, 2);
      expect(displays[0].currentText).toBe('怒气上限 +20');
      expect(displays[0].currentText).not.toContain('rage');
      expect(displays[0].currentText).not.toContain('_max');

      // soul_shard_max 这类多段键同样不得漏出英文
      const shard = makeTalent({
        maxRank: 1,
        effects: [makeEffect({ type: 'resource_bonus', stat: 'soul_shard_max', valuePerRank: 1 })],
      });
      expect(describeTalentEffects(shard, 1)[0].currentText).toBe('碎片上限 +1');
    });

    it('skill_enhance 优先用解析器给的技能名，解析不到也不吐裸 targetSkill（P21-041）', () => {
      const talent = makeTalent({
        maxRank: 2,
        effects: [makeEffect({ type: 'skill_enhance', targetSkill: 'warrior_bloodthirst', valuePerRank: 0.05 })],
      });
      // 注入解析器（面板侧即 skillStore.getSkill(id)?.name）
      const named = describeTalentEffects(talent, 1, id => (id === 'warrior_bloodthirst' ? '嗜血猛击' : undefined));
      expect(named[0].currentText).toBe('「嗜血猛击」伤害提升 5%');

      // 未注入 / 技能模板未加载：回落中文短语，绝不回落裸 id
      const unnamed = describeTalentEffects(talent, 1);
      expect(unnamed[0].currentText).toBe('专属技能伤害提升 5%');
      expect(unnamed[0].currentText).not.toContain('warrior_bloodthirst');
    });

    it('active_unlock 优先用技能名，未解析时回落中文短语（P21-041）', () => {
      const talent = makeTalent({
        maxRank: 2,
        effects: [makeEffect({ type: 'active_unlock', skillId: 'paladin_light_of_dawn' })],
      });
      const resolve = (id: string) => (id === 'paladin_light_of_dawn' ? '圣光降临' : undefined);

      const learned = describeTalentEffects(talent, 1, resolve);
      expect(learned[0].label).toBe('解锁技能');
      expect(learned[0].currentText).toBe('已解锁技能「圣光降临」');

      const pending = describeTalentEffects(talent, 0);
      expect(pending[0].nextText).toBe('解锁专属技能');
      expect(pending[0].nextText).not.toContain('paladin_light_of_dawn');
    });

    it('脏效果类型的 label 不回落裸枚举（P21-041）', () => {
      const talent = makeTalent({
        maxRank: 1,
        effects: [{ type: 'not_a_real_type', valuePerRank: 1 } as unknown as TalentEffect],
      });
      expect(describeTalentEffects(talent, 1)[0].label).toBe('效果');
    });
  });

  describe('getTalentStatBonuses - 属性加成映射', () => {
    it('仅返回基础属性 str/dex/con/int/wis/cha', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [
              makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 }),
              makeEffect({ type: 'stat_bonus', stat: 'dex', valuePerRank: 1 }),
              makeEffect({ type: 'stat_bonus', stat: 'con', valuePerRank: 3 }),
              makeEffect({ type: 'stat_bonus', stat: 'int', valuePerRank: 1 }),
              makeEffect({ type: 'stat_bonus', stat: 'wis', valuePerRank: 1 }),
              makeEffect({ type: 'stat_bonus', stat: 'cha', valuePerRank: 1 }),
            ],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const bonuses = getTalentStatBonuses('warrior', { t1: 1 });
      expect(bonuses).toEqual({ str: 2, dex: 1, con: 3, int: 1, wis: 1, cha: 1 });
    });

    it('非基础属性（如 armor）不映射到返回值', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'armor', valuePerRank: 5 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const bonuses = getTalentStatBonuses('warrior', { t1: 1 });
      expect(bonuses).toEqual({});
    });

    it('无 stat_bonus 效果时返回空对象', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'damage_multiplier', valuePerRank: 0.1 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const bonuses = getTalentStatBonuses('warrior', { t1: 3 });
      expect(bonuses).toEqual({});
    });

    it('allocations 为空时返回空对象', () => {
      const tree = makeTree({
        talents: [
          makeTalent({
            id: 't1',
            effects: [makeEffect({ type: 'stat_bonus', stat: 'str', valuePerRank: 2 })],
          }),
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const bonuses = getTalentStatBonuses('warrior', {});
      expect(bonuses).toEqual({});
    });
  });

  // -------------------- calculateSpentPoints --------------------
  describe('calculateSpentPoints - 已使用总点数', () => {
    it('空 allocations 返回 0', () => {
      expect(calculateSpentPoints({})).toBe(0);
    });

    it('单天赋已学习返回其等级', () => {
      expect(calculateSpentPoints({ t1: 3 })).toBe(3);
    });

    it('多天赋已学习时累加等级', () => {
      expect(calculateSpentPoints({ t1: 2, t2: 3, t3: 1 })).toBe(6);
    });

    it('包含 0 等级时不影响总和', () => {
      expect(calculateSpentPoints({ t1: 2, t2: 0, t3: 1 })).toBe(3);
    });
  });

  // -------------------- calculateAvailablePoints --------------------
  describe('calculateAvailablePoints - 剩余可用点数', () => {
    it('等级 1（< 10 级）：total=0，available=0', () => {
      expect(calculateAvailablePoints(1, {})).toBe(0);
    });

    it('等级 9（< 10 级）：total=0，available=0', () => {
      expect(calculateAvailablePoints(9, {})).toBe(0);
    });

    it('等级 10：total=2，available=2', () => {
      expect(calculateAvailablePoints(10, {})).toBe(2);
    });

    it('等级 11：total=4，available=4', () => {
      expect(calculateAvailablePoints(11, {})).toBe(4);
    });

    it('等级 20：total=22，available=22', () => {
      expect(calculateAvailablePoints(20, {})).toBe(22);
    });

    it('已使用部分点数：total - spent', () => {
      expect(calculateAvailablePoints(10, { t1: 1 })).toBe(1);
    });

    it('spent 超过 total 时 clamp 至 0', () => {
      expect(calculateAvailablePoints(5, { t1: 5 })).toBe(0);
    });

    it('spent 等于 total 时返回 0', () => {
      expect(calculateAvailablePoints(10, { t1: 2 })).toBe(0);
    });
  });

  // -------------------- learnTalent --------------------
  describe('learnTalent - 学习天赋（纯函数）', () => {
    it('未学习时返回等级 1', () => {
      const result = learnTalent({}, 't1');
      expect(result).toEqual({ t1: 1 });
    });

    it('已学习时等级 +1', () => {
      const result = learnTalent({ t1: 2 }, 't1');
      expect(result).toEqual({ t1: 3 });
    });

    it('不修改原 allocations 对象（返回新对象）', () => {
      const original = { t1: 1, t2: 2 };
      const result = learnTalent(original, 't1');
      expect(original).toEqual({ t1: 1, t2: 2 });
      expect(result).not.toBe(original);
    });

    it('学习新天赋时保留其他天赋等级', () => {
      const result = learnTalent({ t1: 1, t2: 2 }, 't3');
      expect(result).toEqual({ t1: 1, t2: 2, t3: 1 });
    });
  });

  // -------------------- unlearnTalent --------------------
  describe('unlearnTalent - 取消学习天赋（纯函数）', () => {
    it('等级 > 1 时等级 -1', () => {
      const result = unlearnTalent({ t1: 2, t2: 1 }, 't1');
      expect(result).toEqual({ t1: 1, t2: 1 });
    });

    it('等级 = 1 时移除该 key', () => {
      const result = unlearnTalent({ t1: 1, t2: 1 }, 't1');
      expect(result).toEqual({ t2: 1 });
      expect(result.t1).toBeUndefined();
    });

    it('等级 = 0（不存在）时返回原对象不变', () => {
      const original = { t1: 1 };
      const result = unlearnTalent(original, 't2');
      expect(result).toBe(original);
    });

    it('不修改原 allocations 对象（返回新对象）', () => {
      const original = { t1: 2 };
      const result = unlearnTalent(original, 't1');
      expect(original).toEqual({ t1: 2 });
      expect(result).not.toBe(original);
    });
  });

  // -------------------- resetAllocations --------------------
  describe('resetAllocations - 重置分配', () => {
    it('返回空对象', () => {
      expect(resetAllocations()).toEqual({});
    });

    it('每次调用返回新的空对象', () => {
      const a = resetAllocations();
      const b = resetAllocations();
      expect(a).not.toBe(b);
      a.t1 = 1;
      expect(b.t1).toBeUndefined();
    });
  });

  // -------------------- createInitialTalentState --------------------
  describe('createInitialTalentState - 初始天赋状态', () => {
    it('等级 1（< 10）：totalPoints=0、availablePoints=0、allocations 为空', () => {
      const state = createInitialTalentState(1);
      expect(state).toEqual({
        allocations: {},
        totalPoints: 0,
        availablePoints: 0,
      });
    });

    it('等级 9（< 10）：totalPoints=0、availablePoints=0', () => {
      const state = createInitialTalentState(9);
      expect(state.totalPoints).toBe(0);
      expect(state.availablePoints).toBe(0);
    });

    it('等级 10：totalPoints=2、availablePoints=2', () => {
      const state = createInitialTalentState(10);
      expect(state.totalPoints).toBe(2);
      expect(state.availablePoints).toBe(2);
    });

    it('等级 15：totalPoints=12、availablePoints=12', () => {
      const state = createInitialTalentState(15);
      expect(state.totalPoints).toBe(12);
      expect(state.availablePoints).toBe(12);
    });

    it('等级 20：totalPoints=22、availablePoints=22', () => {
      const state = createInitialTalentState(20);
      expect(state.totalPoints).toBe(22);
      expect(state.availablePoints).toBe(22);
    });

    it('allocations 始终为空对象且独立', () => {
      const state = createInitialTalentState(10);
      expect(state.allocations).toEqual({});
      state.allocations.t1 = 1;
      const state2 = createInitialTalentState(10);
      expect(state2.allocations.t1).toBeUndefined();
    });
  });

  // -------------------- 配置规则一致性（回归保护） --------------------
  describe('TALENT_POINT_RULES 规则常量', () => {
    it('pointsStartLevel 为 10', () => {
      expect(TALENT_POINT_RULES.pointsStartLevel).toBe(10);
    });

    it('pointsPerLevelFrom 为 2', () => {
      expect(TALENT_POINT_RULES.pointsPerLevelFrom).toBe(2);
    });

    it('rowUnlockRequirements 为 [0, 3, 6, 9, 12, 15]', () => {
      expect(TALENT_POINT_RULES.rowUnlockRequirements).toEqual([0, 3, 6, 9, 12, 15]);
    });

    it('maxPointsPerTalent 为 2', () => {
      expect(TALENT_POINT_RULES.maxPointsPerTalent).toBe(2);
    });
  });

  // -------------------- calculateTotalTalentPoints --------------------
  describe('calculateTotalTalentPoints - 总天赋点数计算', () => {
    it('等级 1-9：0 点', () => {
      expect(calculateTotalTalentPoints(1)).toBe(0);
      expect(calculateTotalTalentPoints(5)).toBe(0);
      expect(calculateTotalTalentPoints(9)).toBe(0);
    });

    it('等级 10：2 点', () => {
      expect(calculateTotalTalentPoints(10)).toBe(2);
    });

    it('等级 15：12 点', () => {
      expect(calculateTotalTalentPoints(15)).toBe(12);
    });

    it('等级 20：22 点', () => {
      expect(calculateTotalTalentPoints(20)).toBe(22);
    });
  });

  // -------------------- getColSpentPoints --------------------
  describe('getColSpentPoints - 按列统计已投入点数', () => {
    it('正确统计指定列的点数', () => {
      const tree = makeTree({
        talents: [
          makeTalent({ id: 'c1_t1', tier: 1, col: 1 }),
          makeTalent({ id: 'c2_t1', tier: 1, col: 2 }),
          makeTalent({ id: 'c3_t1', tier: 1, col: 3 }),
          makeTalent({ id: 'c1_t2', tier: 2, col: 1 }),
        ],
      });
      const allocations = { c1_t1: 2, c2_t1: 1, c3_t1: 0, c1_t2: 1 };
      expect(getColSpentPoints(tree, 1, allocations)).toBe(3);
      expect(getColSpentPoints(tree, 2, allocations)).toBe(1);
      expect(getColSpentPoints(tree, 3, allocations)).toBe(0);
    });

    it('无节点匹配该列时返回 0', () => {
      const tree = makeTree({
        talents: [makeTalent({ id: 't1', tier: 1, col: 1 })],
      });
      expect(getColSpentPoints(tree, 2, { t1: 5 })).toBe(0);
    });
  });
});
