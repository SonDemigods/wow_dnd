/**
 * @fileoverview 天赋系统 Pinia Store 单元测试
 *
 * 覆盖 useTalentStore 的：
 * 1. State 初始值（allocations/currentClassId/currentLevel）
 * 2. Getters：spentPoints / totalPoints / availablePoints / talentTrees / effectSummary / statBonuses
 * 3. Actions：
 *    - initialize（设置 classId/level/恢复存档）
 *    - updateLevel（影响 totalPoints）
 *    - learn（学习成功 / 不可学返回 false / 无职业返回 false）
 *    - canLearn（委托 service）
 *    - resetAllAllocations（清空 allocations）
 *    - getTalentRank / getTreeSpentPoints
 *    - reset 清空全部状态
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - talent service 全量 mock（canLearnTalent/learnTalent/calculateTalentEffects/
 *    calculateSpentPoints/resetAllocations/getTalentStatBonuses）。
 *  - @/data/config_class_talents 的 getTalentTreesByClassId 全量 mock，
 *    用于 talentTrees getter 与 getTreeSpentPoints 的隔离。
 *  - 纯内存状态，无 DB / eventBus 依赖。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestPinia } from '../../../utils/setup';
import type { TalentTree } from '@/modules/character/talents/types';
import { errorReporter } from '@/utils/errorReport';

// P3-156 M4-2：mock 宠物 Store，使用 hoisted 确保单例引用可断言
const { mockPetStore } = vi.hoisted(() => ({
  mockPetStore: { unlockPet: vi.fn(), lockPet: vi.fn() },
}));

/** mock 天赋 service 纯函数层 */
vi.mock('@/modules/character/talents/service', () => ({
  canLearnTalent: vi.fn(),
  learnTalent: vi.fn(),
  calculateTalentEffects: vi.fn(),
  calculateSpentPoints: vi.fn(),
  resetAllocations: vi.fn(),
  getTalentStatBonuses: vi.fn(),
}));

/** T4-1：mock types 的 ID 迁移映射（legacy_talent → t1），其余导出保持真实 */
vi.mock('@/modules/character/talents/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/character/talents/types')>();
  return {
    ...actual,
    TALENT_ID_MIGRATIONS: { legacy_talent: 't1' } as Readonly<Record<string, string>>,
  };
});

/** mock 配置缓存层（替代原 @/data/config_class_talents mock） */
const getTalentTreesByClassIdMock = vi.fn<(classId: string) => TalentTree[]>();
const getTalentByIdMock = vi.fn<(talentId: string) => { talent: TalentTree['talents'][number]; tree: TalentTree } | undefined>();
vi.mock('@/modules/config', () => ({
  configCache: {
    getTalentTreesByClassId: (classId: string) => getTalentTreesByClassIdMock(classId),
    getTalentById: (talentId: string) => getTalentByIdMock(talentId),
    loadTalentTrees: vi.fn(() => Promise.resolve()),
    loadAll: vi.fn(() => Promise.resolve()),
  },
}));

/** mock 宠物 Store（P3-156 M4-2：learn 方法会调用 petStore.unlockPet） */
vi.mock('@/modules/combat/pets', () => ({
  usePetStore: vi.fn(() => mockPetStore),
}));

/** mock 角色 Store（P9-006/007/026：initialize/learn 会调用 applyBonus/removeBonus/persistCharacter） */
const { mockCharacterStore } = vi.hoisted(() => ({
  mockCharacterStore: {
    applyBonus: vi.fn(() => Promise.resolve()),
    removeBonus: vi.fn(() => Promise.resolve()),
    persistCharacter: vi.fn(() => Promise.resolve()),
    spendGold: vi.fn(() => Promise.resolve(true)),
    getCharacterData: vi.fn(() => ({ name: 'test', classId: 'warrior', level: 10, talentAllocations: {} })),
    character: null as unknown,
  },
}));
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: vi.fn(() => mockCharacterStore),
}));

/** 从 mock 中取出 spy 引用，便于断言 */
import {
  canLearnTalent,
  learnTalent,
  calculateTalentEffects,
  calculateSpentPoints,
  resetAllocations,
  getTalentStatBonuses,
} from '@/modules/character/talents/service';
import { useTalentStore } from '@/modules/character/talents/store';

// 从 mock 中取出 spy 引用
const getTalentTreesByClassId = getTalentTreesByClassIdMock;
const getTalentById = getTalentByIdMock;

// ==================== 测试数据构造 helper ====================

function makeTree(o: Partial<TalentTree> = {}): TalentTree {
  return {
    id: 'warrior_arms',
    name: '武器',
    classId: 'warrior' as never,
    icon: 'i',
    description: '武器系',
    talents: [
      { id: 't1', name: 'T1', description: 'd', icon: 'i', tier: 1, maxRank: 3, effects: [] },
      { id: 't2', name: 'T2', description: 'd', icon: 'i', tier: 2, maxRank: 3, effects: [] },
    ],
    ...o,
  } as TalentTree;
}

// ==================== 测试用例 ====================

describe('useTalentStore - 天赋 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('allocations 初始为空对象', () => {
      const store = useTalentStore();
      expect(store.allocations).toEqual({});
    });

    it('currentClassId 初始为空字符串', () => {
      const store = useTalentStore();
      expect(store.currentClassId).toBe('');
    });

    it('currentLevel 初始为 1', () => {
      const store = useTalentStore();
      expect(store.currentLevel).toBe(1);
    });
  });

  // -------------------- Getters --------------------
  describe('Getters', () => {
    it('spentPoints：委托 calculateSpentPoints 计算', () => {
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(3);
      const store = useTalentStore();
      store.$patch({ allocations: { t1: 1, t2: 2 } });
      expect(store.spentPoints).toBe(3);
      expect(calculateSpentPoints).toHaveBeenCalledWith({ t1: 1, t2: 2 });
    });

    it('totalPoints：等级 < 10 时为 0', () => {
      const store = useTalentStore();
      store.$patch({ currentLevel: 9 });
      expect(store.totalPoints).toBe(0);
    });

    it('totalPoints：等级 10 = 2，等级 20 = 22', () => {
      const store = useTalentStore();
      store.$patch({ currentLevel: 10 });
      expect(store.totalPoints).toBe(2);
      store.$patch({ currentLevel: 20 });
      expect(store.totalPoints).toBe(22);
    });

    it('availablePoints：totalPoints - spentPoints，最小为 0', () => {
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(1);
      const store = useTalentStore();
      store.$patch({ currentLevel: 10 }); // totalPoints = 2
      expect(store.availablePoints).toBe(1);
    });

    it('availablePoints：spent 超过 total 时 clamp 为 0', () => {
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(10);
      const store = useTalentStore();
      store.$patch({ currentLevel: 4 }); // totalPoints = 0
      expect(store.availablePoints).toBe(0);
    });

    it('talentTrees：无 classId 时返回空数组', () => {
      const store = useTalentStore();
      expect(store.talentTrees).toEqual([]);
      expect(getTalentTreesByClassId).not.toHaveBeenCalled();
    });

    it('talentTrees：有 classId 时委托 getTalentTreesByClassId', () => {
      const trees = [makeTree()];
      vi.mocked(getTalentTreesByClassId).mockReturnValue(trees);
      const store = useTalentStore();
      store.$patch({ currentClassId: 'warrior' });
      expect(store.talentTrees).toEqual(trees);
      expect(getTalentTreesByClassId).toHaveBeenCalledWith('warrior');
    });

    it('effectSummary：无 classId 时返回空聚合对象', () => {
      const store = useTalentStore();
      expect(store.effectSummary).toEqual({
        statBonuses: {},
        damageMultiplier: 0,
        // T1-1：伤害倍率分型池
        physicalDamageMultiplier: 0,
        magicalDamageMultiplier: 0,
        petDamageMultiplier: 0,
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
      });
    });

    it('effectSummary：有 classId 时委托 calculateTalentEffects', () => {
      const summary = { statBonuses: { str: 2 }, damageMultiplier: 0.1, damageReduction: 0,
        physicalDamageMultiplier: 0, magicalDamageMultiplier: 0,
        statModifiers: [], resourceBonuses: {}, healingMultiplier: 0, skillEnhancements: [], unlockedPets: [],
        cooldownReduction: 0, resourceCostReduction: 0, procs: [], unlockedSkills: [] };
      vi.mocked(calculateTalentEffects).mockReturnValue(summary);
      const store = useTalentStore();
      store.$patch({ currentClassId: 'warrior', allocations: { t1: 1 } });
      expect(store.effectSummary).toEqual(summary);
      expect(calculateTalentEffects).toHaveBeenCalledWith('warrior', { t1: 1 });
    });

    it('statBonuses：无 classId 时返回空对象', () => {
      const store = useTalentStore();
      expect(store.statBonuses).toEqual({});
    });

    it('statBonuses：有 classId 时委托 getTalentStatBonuses', () => {
      vi.mocked(getTalentStatBonuses).mockReturnValue({ str: 2 });
      const store = useTalentStore();
      store.$patch({ currentClassId: 'warrior' });
      expect(store.statBonuses).toEqual({ str: 2 });
      expect(getTalentStatBonuses).toHaveBeenCalledWith('warrior', store.allocations);
    });
  });

  // -------------------- Action: initialize --------------------
  describe('Action: initialize', () => {
    it('设置 classId/level，未提供存档时 allocations 为空对象', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      expect(store.currentClassId).toBe('warrior');
      expect(store.currentLevel).toBe(10);
      expect(store.allocations).toEqual({});
    });

    it('提供 savedAllocations 时拷贝恢复', async () => {
      const store = useTalentStore();
      const saved = { t1: 2, t2: 1 };
      await store.initialize('warrior', 10, saved);
      expect(store.allocations).toEqual(saved);
      // 应为拷贝，修改 store 不影响原对象
      store.$patch({ allocations: { t1: 3 } });
      expect(saved.t1).toBe(2);
    });

    it('T4-1：存档旧 ID 按迁移映射转换为新 ID', async () => {
      // Arrange：树含 t1（maxRank 2），迁移映射 legacy_talent → t1（见顶部 types mock）
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      const store = useTalentStore();

      // Act
      await store.initialize('warrior', 10, { legacy_talent: 2 });

      // Assert：旧 ID 等级迁移到新 ID
      expect(store.allocations).toEqual({ t1: 2 });
    });

    it('T4-1：已删除且无映射的天赋被过滤，点数自动退还', async () => {
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      vi.mocked(calculateSpentPoints).mockImplementation(alloc =>
        Object.values(alloc).reduce((s: number, v) => s + (v as number), 0)
      );
      const store = useTalentStore();

      // legacy_talent 迁移到 t1（2 点），ghost_talent 无映射且树中不存在（1 点退还）
      await store.initialize('warrior', 10, { legacy_talent: 2, ghost_talent: 1 });

      expect(store.allocations).toEqual({ t1: 2 });
      // 10 级共 2 点，t1 已投 2 点（ghost 的 1 点已退还，不影响 spentPoints）
      expect(store.spentPoints).toBe(2);
      expect(store.availablePoints).toBe(0);
    });

    // P9-006/007 修复：initialize 不应调用 applyBonus/removeBonus（bonusStats 已从 DB 恢复），
    // 仅对齐 diff 基线，防止重复施加
    it('initialize 不重复 applyBonus（对齐基线）', async () => {
      vi.mocked(getTalentStatBonuses).mockReturnValue({ str: 5, con: 3 });
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      // initialize 后不应调用 applyBonus 或 removeBonus
      expect(mockCharacterStore.applyBonus).not.toHaveBeenCalled();
      expect(mockCharacterStore.removeBonus).not.toHaveBeenCalled();
    });

    // P18-011 修复：钳制越界 rank 后必须把「未钳制聚合 − 钳制后聚合」的差额从 bonusStats 扣掉，
    // 否则差额永久虚高（P9-006 之后 initialize 不重施加，后续 unlearn 只按钳制基线扣）
    it('P18-011：钳制越界 rank 时回退 bonusStats 差额并落库', async () => {
      // Arrange：t1 上限 2，存档 5 级；属性聚合按 rank×2 线性增长（未钳制 10 / 钳制后 4）
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      vi.mocked(getTalentStatBonuses).mockImplementation((_classId, alloc) => ({
        str: (alloc?.t1 ?? 0) * 2,
      }));
      const store = useTalentStore();

      // Act
      await store.initialize('warrior', 10, { t1: 5 });

      // Assert：rank 钳到上限，属性差额 10−4=6 被扣除（removeBonus 内部负责 persistCharacter）
      expect(store.allocations).toEqual({ t1: 2 });
      expect(mockCharacterStore.removeBonus).toHaveBeenCalledTimes(1);
      expect(mockCharacterStore.removeBonus).toHaveBeenCalledWith({ str: 6 });
      expect(mockCharacterStore.applyBonus).not.toHaveBeenCalled();
      // 基线对齐到钳制后的较小聚合，后续 unlearn 只按该基线扣除
      expect(store.statBonuses).toEqual({ str: 4 });
    });

    it('P18-011：存档等级未越界时不动 bonusStats（无差额不误扣）', async () => {
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      vi.mocked(getTalentStatBonuses).mockImplementation((_classId, alloc) => ({
        str: (alloc?.t1 ?? 0) * 2,
      }));
      const store = useTalentStore();

      await store.initialize('warrior', 10, { t1: 2 });

      expect(store.allocations).toEqual({ t1: 2 });
      expect(mockCharacterStore.removeBonus).not.toHaveBeenCalled();
    });

    it('P18-011：越界但属性聚合无差异时不调用 removeBonus', async () => {
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      vi.mocked(getTalentStatBonuses).mockReturnValue({ str: 4 });
      const store = useTalentStore();

      await store.initialize('warrior', 10, { t1: 5 });

      expect(store.allocations).toEqual({ t1: 2 });
      expect(mockCharacterStore.removeBonus).not.toHaveBeenCalled();
    });

    // P19-009 修复：存在性过滤丢弃的失效 ID 也是一等差额来源。
    // 原实现 `if (maxRank === undefined) continue;` 既不进 clamped 也不上报，
    // 其历史上写入 bonusStats 的 stat_bonus 只按过滤后基线扣除 → 属性永久虚高不自愈。
    it('P19-009：失效天赋 ID（已挪到别的职业树）按全局索引回退属性差额并上报', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // 当前职业树只有 t1；ghost_talent 已被挪到别的职业（全局索引仍可命中）
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      const ghostTree: TalentTree = {
        id: 'mage_fire', name: '火焰', classId: 'mage', icon: 'i', description: 'd',
        talents: [{
          id: 'ghost_talent', name: 'g', description: '', icon: '', tier: 1, maxRank: 3,
          effects: [{ type: 'stat_bonus', stat: 'dex', valuePerRank: 2 }],
        }],
      };
      getTalentByIdMock.mockImplementation((id) =>
        id === 'ghost_talent' ? { talent: ghostTree.talents[0], tree: ghostTree } : undefined,
      );
      // 聚合按当前职业树算：ghost_talent 不在 warrior 树内 → 贡献 0
      vi.mocked(getTalentStatBonuses).mockImplementation((_classId, alloc) => ({
        str: (alloc?.t1 ?? 0) * 2,
      }));
      const store = useTalentStore();

      // Act：t1 合规（2/2），ghost_talent 3 级失效
      await store.initialize('warrior', 10, { t1: 2, ghost_talent: 3 });

      // Assert：失效 ID 从分配表剔除
      expect(store.allocations).toEqual({ t1: 2 });
      // Assert：按全局索引还原的历史贡献 dex 2×3=6 被回退
      expect(mockCharacterStore.removeBonus).toHaveBeenCalledTimes(1);
      expect(mockCharacterStore.removeBonus).toHaveBeenCalledWith({ dex: 6 });
      // Assert：失效 ID 上报可观测
      expect(reportSpy).toHaveBeenCalledTimes(1);
      const message = (reportSpy.mock.calls[0][0] as Error).message;
      expect(message).toContain('ghost_talent(3)');
      expect(message).toContain('配置中已不存在');
      reportSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it('P19-009：失效天赋条目已被彻底删除时仍上报，不凭空扣除（差额无从重算）', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      getTalentByIdMock.mockReturnValue(undefined);
      vi.mocked(getTalentStatBonuses).mockImplementation((_classId, alloc) => ({
        str: (alloc?.t1 ?? 0) * 2,
      }));
      const store = useTalentStore();

      await store.initialize('warrior', 10, { t1: 2, deleted_talent: 4 });

      // Assert：配置条目已删除 → 历史属性无从重算，不得凭空扣减
      expect(store.allocations).toEqual({ t1: 2 });
      expect(mockCharacterStore.removeBonus).not.toHaveBeenCalled();
      // Assert：但「分配表被改档」必须可观测
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect((reportSpy.mock.calls[0][0] as Error).message).toContain('deleted_talent(4)');
      reportSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it('P19-009：无失效 ID 时不上报、不动 bonusStats（避免噪声）', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [{ id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] }],
      }]);
      vi.mocked(getTalentStatBonuses).mockImplementation((_classId, alloc) => ({
        str: (alloc?.t1 ?? 0) * 2,
      }));
      const store = useTalentStore();

      await store.initialize('warrior', 10, { t1: 2 });

      expect(reportSpy).not.toHaveBeenCalled();
      expect(mockCharacterStore.removeBonus).not.toHaveBeenCalled();
      reportSpy.mockRestore();
    });
  });

  // -------------------- Action: learn 持久化 --------------------
  describe('Action: learn 持久化（P9-026）', () => {
    it('learn 后调用 persistCharacter 落盘', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      vi.mocked(learnTalent).mockReturnValue({ t1: 1 });
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(0);
      vi.mocked(getTalentStatBonuses).mockReturnValue({});
      const store = useTalentStore();
      await store.initialize('warrior', 10);

      // learn 应返回 true（P14-301: learn 现为 async）
      const result = await store.learn('t1');
      expect(result).toBe(true);

      // P9-026 修复：syncAllocationsToCharacter 应调用 persistCharacter
      expect(mockCharacterStore.persistCharacter).toHaveBeenCalled();
    });
  });

  // -------------------- Action: updateLevel --------------------
  describe('Action: updateLevel', () => {
    it('更新等级并影响 totalPoints', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 9);
      expect(store.totalPoints).toBe(0);
      store.updateLevel(10);
      expect(store.currentLevel).toBe(10);
      expect(store.totalPoints).toBe(2);
    });
  });

  // -------------------- Action: learn --------------------
  describe('Action: learn', () => {
    it('无 classId 时返回 false 且不调用 service', async () => {
      const store = useTalentStore();
      expect(await store.learn('t1')).toBe(false);
      expect(canLearnTalent).not.toHaveBeenCalled();
    });

    it('canLearnTalent 返回 canLearn=false 时返回 false 且不更新 allocations', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: false, reason: '没有可用点数' });
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ allocations: { t1: 1 } });

      expect(await store.learn('t2')).toBe(false);
      expect(learnTalent).not.toHaveBeenCalled();
      expect(store.allocations).toEqual({ t1: 1 });
    });

    it('canLearnTalent 返回 canLearn=true 时调用 learnTalent、返回 true、更新 allocations', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      vi.mocked(learnTalent).mockReturnValue({ t1: 1 });
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(0);
      const store = useTalentStore();
      await store.initialize('warrior', 10);

      expect(await store.learn('t1')).toBe(true);
      expect(canLearnTalent).toHaveBeenCalledWith('t1', 'warrior', {}, 2);
      expect(learnTalent).toHaveBeenCalledWith({}, 't1');
      expect(store.allocations).toEqual({ t1: 1 });
    });

    // P3-156 M4-2：unlock_pet 效果接入测试
    it('学习含 unlock_pet 效果的天赋时调用 petStore.unlockPet', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      vi.mocked(learnTalent).mockReturnValue({ hunter_beast_t4: 1 });
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(0);
      vi.mocked(getTalentById).mockReturnValue({
        talent: {
          id: 'hunter_beast_t4', name: '驯服猎豹', description: '解锁猎豹',
          icon: 'game-icons:cat', tier: 4, maxRank: 1, requires: ['hunter_beast_t3'],
          effects: [{ type: 'unlock_pet', petType: 'cat' }]
        } as never,
        tree: {} as never
      });

      const store = useTalentStore();
      await store.initialize('hunter', 20);

      // P3-172：通过回调注入替代直接 import usePetStore
      store.setPetCallbacks(mockPetStore.unlockPet, vi.fn());

      expect(await store.learn('hunter_beast_t4')).toBe(true);
      expect(mockPetStore.unlockPet).toHaveBeenCalledWith('cat');
    });

    it('学习不含 unlock_pet 效果的天赋时不调用 petStore.unlockPet', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      vi.mocked(learnTalent).mockReturnValue({ hunter_beast_t1: 1 });
      vi.mocked(calculateSpentPoints).mockReturnValueOnce(0);
      vi.mocked(getTalentById).mockReturnValue({
        talent: {
          id: 'hunter_beast_t1', name: '野兽训练', description: '提升敏捷',
          icon: 'game-icons:paw', tier: 1, maxRank: 3,
          effects: [{ type: 'stat_bonus', stat: 'dex', valuePerRank: 3 }]
        } as never,
        tree: {} as never
      });

      const store = useTalentStore();
      await store.initialize('hunter', 10);

      expect(await store.learn('hunter_beast_t1')).toBe(true);
      expect(mockPetStore.unlockPet).not.toHaveBeenCalled();
    });
  });

  // -------------------- Action: canLearn --------------------
  describe('Action: canLearn', () => {
    it('无 classId 时返回 false', () => {
      const store = useTalentStore();
      expect(store.canLearn('t1')).toBe(false);
      expect(canLearnTalent).not.toHaveBeenCalled();
    });

    it('委托 canLearnTalent 返回 canLearn 字段', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      expect(store.canLearn('t1')).toBe(true);
    });

    it('canLearnTalent 返回 false 时 canLearn 返回 false', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: false, reason: '已达最大等级' });
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      expect(store.canLearn('t1')).toBe(false);
    });

    it('getLearnReason：可学习时返回空字符串，不可学习时返回原因（T3-1）', async () => {
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      expect(store.getLearnReason('t1')).toBe('');

      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: false, reason: '前置天赋未学习' });
      expect(store.getLearnReason('t2')).toBe('前置天赋未学习');
    });

    it('getLearnReason：未初始化时返回提示语（T3-1）', () => {
      const store = useTalentStore();
      expect(store.getLearnReason('t1')).toBe('请先选择角色');
    });
  });

  // -------------------- Action: applyRecommendedBuild（T3-2） --------------------
  describe('Action: applyRecommendedBuild', () => {
    it('按推荐列逐点学习直到点数耗尽，返回投入点数', async () => {
      // Arrange：canLearnTalent 恒可学（点数校验由 availablePoints 内联控制）
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      vi.mocked(learnTalent).mockImplementation((alloc, id) => ({ ...alloc, [id]: (alloc[id] || 0) + 1 }));
      vi.mocked(calculateSpentPoints).mockImplementation(alloc =>
        Object.values(alloc).reduce((s: number, v) => s + (v as number), 0)
      );
      const tree: TalentTree = {
        id: 'warrior', name: '战士', classId: 'warrior', icon: 'i', description: 'd',
        talents: [
          { id: 'w1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 2, effects: [] },
          { id: 'w2', name: 'b', description: '', icon: '', tier: 2, col: 1, maxRank: 2, effects: [] },
        ],
      };
      getTalentTreesByClassIdMock.mockReturnValue([tree]);
      const store = useTalentStore();
      await store.initialize('warrior', 11); // 11 级 → 4 点可用，恰为 w1/w2 各 2 点

      // Act
      const applied = await store.applyRecommendedBuild();

      // Assert：多轮扫描收敛到推荐列点满（w1/w2 各 2 点）
      expect(applied).toBe(4);
      expect(store.allocations).toEqual({ w1: 2, w2: 2 });
    });

    it('未初始化时返回 0', async () => {
      const store = useTalentStore();
      expect(await store.applyRecommendedBuild()).toBe(0);
    });
  });

  // -------------------- Action: 构筑预设（T3-2b） --------------------
  describe('Action: 构筑预设', () => {
    beforeEach(() => {
      mockCharacterStore.spendGold.mockResolvedValue(true as never);
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: true, reason: '' });
      vi.mocked(learnTalent).mockImplementation((alloc, id) => ({ ...alloc, [id]: (alloc[id] || 0) + 1 }));
      vi.mocked(resetAllocations).mockReturnValue({});
      vi.mocked(calculateSpentPoints).mockImplementation(alloc =>
        Object.values(alloc).reduce((s: number, v) => s + (v as number), 0)
      );
      // P18-021：applyPreset 现在先对预设做合法性归一化，需要职业天赋树提供 maxRank
      getTalentTreesByClassIdMock.mockReturnValue([{
        id: 'arms', name: '武器', classId: 'warrior', description: '', icon: '',
        talents: [
          { id: 't1', name: 'a', description: '', icon: '', tier: 1, col: 1, maxRank: 3, effects: [] },
          { id: 't2', name: 'b', description: '', icon: '', tier: 2, col: 1, maxRank: 3, effects: [] },
        ],
      } as unknown as TalentTree]);
    });

    it('savePreset：保存当前分配为预设并持久化', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ allocations: { t1: 2 } });

      const count = await store.savePreset();

      expect(count).toBe(1);
      expect(store.presets).toEqual([{ t1: 2 }]);
      expect(mockCharacterStore.persistCharacter).toHaveBeenCalled();
    });

    it('savePreset：当前无分配时返回 -1', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      expect(await store.savePreset()).toBe(-1);
      expect(store.presets).toEqual([]);
    });

    it('savePreset：超过 5 个上限返回 -1', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({
        allocations: { t1: 1 },
        presets: [{ t1: 1 }, { t1: 1 }, { t1: 1 }, { t1: 1 }, { t1: 1 }],
      });

      expect(await store.savePreset()).toBe(-1);
      expect(store.presets).toHaveLength(5);
    });

    it('applyPreset：洗点扣费后按预设逐点重排', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 11); // 11 级 → 4 点
      store.$patch({ presets: [{ t1: 2, t2: 2 }] });

      await store.applyPreset(0);

      expect(mockCharacterStore.spendGold).toHaveBeenCalled();
      expect(store.allocations).toEqual({ t1: 2, t2: 2 });
    });

    it('applyPreset：预设不存在时抛错', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      await expect(store.applyPreset(3)).rejects.toThrow('构筑预设不存在');
    });

    // -------------------- P18-021：预设归一化 + 扣费前 dry-run --------------------
    it('P18-021：预设含旧 ID / 超额 rank / 已删除项时先归一化再应用，并写回预设', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useTalentStore();
      await store.initialize('warrior', 13); // 13 级 → 8 点
      store.$patch({ presets: [{ legacy_talent: 1, t1: 9, ghost_talent: 2 }] });

      const result = await store.applyPreset(0);

      // legacy_talent→t1 合并后 t1 = 10 → 钳到 maxRank 3；ghost_talent 不在树内被丢弃
      expect(store.allocations).toEqual({ t1: 3 });
      expect(store.presets[0]).toEqual({ t1: 3 });
      expect(mockCharacterStore.persistCharacter).toHaveBeenCalled();
      expect(result).toEqual({ wantedPoints: 3, appliedPoints: 3, droppedPoints: 0 });
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('预设合法性归一化'))).toBe(true);
      reportSpy.mockRestore();
    });

    it('P18-021：预设一点都学不了时抛错中止，不扣洗点费、不动现有构筑', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      vi.mocked(canLearnTalent).mockReturnValue({ canLearn: false, reason: '前置未满足' });
      const store = useTalentStore();
      await store.initialize('warrior', 11);
      store.$patch({ allocations: { t1: 2 }, presets: [{ t1: 2, t2: 2 }] });

      // 原实现：先 resetAllAllocations（已扣金币、已洗构筑），learn 返回值被丢弃
      await expect(store.applyPreset(0)).rejects.toThrow('未消耗洗点费用');

      expect(mockCharacterStore.spendGold).not.toHaveBeenCalled();
      expect(store.allocations).toEqual({ t1: 2 });
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('已中止且不扣洗点费'))).toBe(true);
      reportSpy.mockRestore();
    });

    it('P18-021：只能部分落地时返回未落地点数并上报（界面无需再靠猜）', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      // 只有 t1 可学：dry-run 只规划出 t1 一点，t2 两点注定落不进
      vi.mocked(canLearnTalent).mockImplementation((id) =>
        id === 't1' ? { canLearn: true, reason: '' } : { canLearn: false, reason: '前置未满足' }
      );
      const store = useTalentStore();
      await store.initialize('warrior', 11);
      store.$patch({ presets: [{ t1: 1, t2: 2 }] });

      const result = await store.applyPreset(0);

      expect(result).toEqual({ wantedPoints: 3, appliedPoints: 1, droppedPoints: 2 });
      expect(store.allocations).toEqual({ t1: 1 });
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('有天赋点未能投入'))).toBe(true);
      reportSpy.mockRestore();
    });

    it('P18-021：dry-run 与 learn 同谓词，规划顺序满足前置（低层先点）', async () => {
      // 前置口径：t2 需要先有 t1（模拟真实 canLearnTalent 的前置规则）
      vi.mocked(canLearnTalent).mockImplementation((id, _classId, alloc) =>
        id === 't2'
          ? { canLearn: (alloc['t1'] || 0) >= 1, reason: '' }
          : { canLearn: true, reason: '' }
      );
      const store = useTalentStore();
      await store.initialize('warrior', 11);
      // 预设键序刻意把 t2 放在前面：旧实现按 Object.entries 顺序逐点尝试，t2 会被静默跳过
      store.$patch({ presets: [{ t2: 2, t1: 2 }] });

      const result = await store.applyPreset(0);

      expect(result).toEqual({ wantedPoints: 4, appliedPoints: 4, droppedPoints: 0 });
      expect(store.allocations).toEqual({ t2: 2, t1: 2 });
    });

    it('removePreset：删除指定预设并持久化', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ presets: [{ t1: 1 }, { t2: 1 }] });

      await store.removePreset(0);

      expect(store.presets).toEqual([{ t2: 1 }]);
      expect(mockCharacterStore.persistCharacter).toHaveBeenCalled();
    });

    // -------------------- P19-010：洗点在途互斥 --------------------
    it('P19-010：applyPreset 在途期间的重复调用直接拒绝，不重复扣费', async () => {
      // Arrange：扣费挂起，制造「已扣未落定」的在途窗口
      let releaseGold: (v: boolean) => void = () => {};
      mockCharacterStore.spendGold.mockImplementation(
        () => new Promise<boolean>(res => { releaseGold = res; })
      );
      const store = useTalentStore();
      await store.initialize('warrior', 11); // 11 级 → 4 点
      store.$patch({ presets: [{ t1: 2, t2: 2 }] });

      // Act：第一次进入在途窗口后立刻重复点击
      const first = store.applyPreset(0);
      const second = store.applyPreset(0);

      // Assert：第二次被拒绝且未产生第二次扣费
      await expect(second).rejects.toThrow('上一次洗点尚未完成');
      expect(mockCharacterStore.spendGold).toHaveBeenCalledTimes(1);

      releaseGold(true);
      await first;
      expect(mockCharacterStore.spendGold).toHaveBeenCalledTimes(1);
    });

    // -------------------- P19-030：预设先落库再提交内存 --------------------
    it('P19-030：savePreset 落库失败时抛错且内存预设不被改写', async () => {
      mockCharacterStore.persistCharacter.mockRejectedValueOnce(new Error('模拟写库失败'));
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ allocations: { t1: 2 } });

      await expect(store.savePreset()).rejects.toThrow('模拟写库失败');
      expect(store.presets).toEqual([]);
    });

    it('P19-030：removePreset 落库失败时抛错且预设仍在（内存与 DB 不错位）', async () => {
      mockCharacterStore.persistCharacter.mockRejectedValueOnce(new Error('模拟写库失败'));
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ presets: [{ t1: 1 }, { t2: 1 }] });

      await expect(store.removePreset(0)).rejects.toThrow('模拟写库失败');
      expect(store.presets).toEqual([{ t1: 1 }, { t2: 1 }]);
    });

    it('initialize：从存档恢复构筑预设', async () => {
      mockCharacterStore.getCharacterData.mockReturnValueOnce({
        name: 'test', classId: 'warrior', level: 10, talentAllocations: {}, talentPresets: [{ t1: 2 }],
      } as never);
      const store = useTalentStore();

      await store.initialize('warrior', 10);

      expect(store.presets).toEqual([{ t1: 2 }]);
    });
  });

  // -------------------- Action: resetAllAllocations --------------------
  describe('Action: resetAllAllocations', () => {
    // T3-3：洗点前置扣金，默认金币充足（个别用例按需覆盖）
    beforeEach(() => {
      mockCharacterStore.spendGold.mockResolvedValue(true as never);
    });

    it('T3-3：洗点成本 = 等级 × 10', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 15);
      expect(store.getResetCost()).toBe(150);
    });

    it('T3-3：金币不足时拒绝重置并抛错，allocations 不变', async () => {
      mockCharacterStore.spendGold.mockResolvedValueOnce(false as never);
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ allocations: { t1: 1 } });

      await expect(store.resetAllAllocations()).rejects.toThrow('金币不足');
      expect(store.allocations).toEqual({ t1: 1 });
    });

    it('T3-3：金币充足时按成本扣费', async () => {
      mockCharacterStore.spendGold.mockResolvedValueOnce(true as never);
      const store = useTalentStore();
      await store.initialize('warrior', 10);

      await store.resetAllAllocations();
      expect(mockCharacterStore.spendGold).toHaveBeenCalledWith(100);
    });

    it('P19-010：洗点在途期间的重复调用直接拒绝，不重复扣费', async () => {
      let releaseGold: (v: boolean) => void = () => {};
      mockCharacterStore.spendGold.mockImplementation(
        () => new Promise<boolean>(res => { releaseGold = res; })
      );
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ allocations: { t1: 2 } });

      const first = store.resetAllAllocations();
      const second = store.resetAllAllocations();

      await expect(second).rejects.toThrow('上一次洗点尚未完成');
      expect(mockCharacterStore.spendGold).toHaveBeenCalledTimes(1);

      releaseGold(true);
      await first;
      expect(mockCharacterStore.spendGold).toHaveBeenCalledTimes(1);
    });
    it('委托 resetAllocations 清空 allocations', async () => {
      vi.mocked(resetAllocations).mockReturnValue({});
      const store = useTalentStore();
      store.$patch({ allocations: { t1: 2, t2: 1 } });

      // T3-3：resetAllAllocations 含前置扣金异步链，需 await
      await store.resetAllAllocations();

      expect(resetAllocations).toHaveBeenCalledTimes(1);
      expect(store.allocations).toEqual({});
    });

    // P15-100 修复：洗点仅回退 stat_bonus 而不清除宠物解锁，
    // 会导致猎豹/魔暴龙等天赋宠物永久留在已解锁列表中收不回
    it('清空分配时对失去的 unlock_pet 天赋调用宠物回锁回调（同宠物去重）', async () => {
      // Arrange：t4/t5 均解锁猎豹，t6 解锁魔暴龙，t1 无宠物效果
      vi.mocked(resetAllocations).mockReturnValue({});
      vi.mocked(getTalentStatBonuses).mockReturnValue({});
      vi.mocked(getTalentById).mockImplementation((talentId: string) => {
        const petType: Record<string, string> = {
          hunter_beast_t4: 'cat',
          hunter_beast_t5: 'cat',
          hunter_beast_t6: 'raptor',
        };
        if (!petType[talentId]) return undefined;
        return {
          talent: {
            id: talentId, name: talentId, description: 'd', icon: 'i',
            tier: 4, maxRank: 1,
            effects: [{ type: 'unlock_pet', petType: petType[talentId] }],
          },
          tree: {},
        } as never;
      });
      const lockSpy = vi.fn();
      const store = useTalentStore();
      store.setPetCallbacks(mockPetStore.unlockPet, lockSpy);
      store.$patch({
        currentClassId: 'hunter',
        allocations: { hunter_beast_t4: 1, hunter_beast_t5: 1, hunter_beast_t6: 1, t1: 3 },
      });

      // Act
      await store.resetAllAllocations();

      // Assert：两只宠物各回锁一次，且分配已清空
      expect(lockSpy).toHaveBeenCalledTimes(2);
      expect(lockSpy).toHaveBeenCalledWith('cat');
      expect(lockSpy).toHaveBeenCalledWith('raptor');
      expect(store.allocations).toEqual({});
    });

    it('洗点时等级为 0 的 unlock_pet 天赋不回锁，未注入回锁回调时不报错', async () => {
      // Arrange：t4 已学习（需回锁），t7 等级为 0（不影响解锁，不应回锁）
      vi.mocked(resetAllocations).mockReturnValue({});
      vi.mocked(getTalentStatBonuses).mockReturnValue({});
      vi.mocked(getTalentById).mockImplementation((talentId: string) => {
        if (talentId !== 'hunter_beast_t4') return undefined;
        return {
          talent: {
            id: talentId, name: talentId, description: 'd', icon: 'i',
            tier: 4, maxRank: 1, effects: [{ type: 'unlock_pet', petType: 'cat' }],
          },
          tree: {},
        } as never;
      });
      const store = useTalentStore();
      store.setPetCallbacks(vi.fn(), mockPetStore.lockPet);
      store.$patch({
        currentClassId: 'hunter',
        allocations: { hunter_beast_t4: 1, hunter_beast_t7: 0 },
      });

      // Act
      await store.resetAllAllocations();

      // Assert
      expect(mockPetStore.lockPet).toHaveBeenCalledTimes(1);
      expect(mockPetStore.lockPet).toHaveBeenCalledWith('cat');
    });

    it('未注入宠物回调时洗点仍完成清空与持久化', async () => {
      // Arrange：GameBootstrap 未注入回调（clearPetCallbacks 后）不应抛错
      vi.mocked(resetAllocations).mockReturnValue({});
      const store = useTalentStore();
      store.$patch({ allocations: { t1: 2 } });

      // Act
      await store.resetAllAllocations();

      // Assert
      expect(store.allocations).toEqual({});
      expect(mockCharacterStore.persistCharacter).toHaveBeenCalled();
    });
  });

  // -------------------- Action: getTalentRank --------------------
  describe('Action: getTalentRank', () => {
    it('已学习天赋返回当前等级', () => {
      const store = useTalentStore();
      store.$patch({ allocations: { t1: 2 } });
      expect(store.getTalentRank('t1')).toBe(2);
    });

    it('未学习天赋返回 0', () => {
      const store = useTalentStore();
      expect(store.getTalentRank('unknown')).toBe(0);
    });
  });

  // -------------------- Action: getTreeSpentPoints --------------------
  describe('Action: getTreeSpentPoints', () => {
    it('treeId 不存在时返回 0', async () => {
      vi.mocked(getTalentTreesByClassId).mockReturnValue([makeTree({ id: 'arms' })]);
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      expect(store.getTreeSpentPoints('fury')).toBe(0);
    });

    it('累加该树下所有已学习天赋的等级', async () => {
      const tree = makeTree({
        id: 'arms',
        talents: [
          { id: 't1', name: 'T1', description: 'd', icon: 'i', tier: 1, maxRank: 3, effects: [] },
          { id: 't2', name: 'T2', description: 'd', icon: 'i', tier: 2, maxRank: 3, effects: [] },
          { id: 't3', name: 'T3', description: 'd', icon: 'i', tier: 3, maxRank: 3, effects: [] },
        ],
      });
      vi.mocked(getTalentTreesByClassId).mockReturnValue([tree]);
      const store = useTalentStore();
      await store.initialize('warrior', 10);
      store.$patch({ allocations: { t1: 2, t3: 1 } }); // t2 未学习

      expect(store.getTreeSpentPoints('arms')).toBe(3);
    });
  });

  // -------------------- Action: reset --------------------
  describe('Action: reset', () => {
    it('清空 allocations/classId/level', async () => {
      const store = useTalentStore();
      await store.initialize('warrior', 10, { t1: 2 });

      await store.reset();

      expect(store.allocations).toEqual({});
      expect(store.currentClassId).toBe('');
      expect(store.currentLevel).toBe(1);
    });

    // P15-103 修复：reset 改为 async 并 await removeBonus，回收 lastAppliedStats 基线
    it('P15-103：reset 移除已应用 stat_bonus 并回收加成基线', async () => {
      vi.mocked(getTalentStatBonuses).mockReturnValue({ str: 5, con: 3 });
      const store = useTalentStore();
      await store.initialize('warrior', 10); // initialize 后 lastAppliedStats = { str: 5, con: 3 }
      mockCharacterStore.removeBonus.mockClear();

      await store.reset();

      // stat_bonus 基线经 await removeBonus 移除
      expect(mockCharacterStore.removeBonus).toHaveBeenCalledWith({ str: 5, con: 3 });
      expect(store.allocations).toEqual({});
    });

    // P15-102/P15-100 协同：reset 清空分配前收集并回锁 unlock_pet 天赋宠物
    it('P15-102：reset 回锁天赋来源的 unlock_pet 宠物', async () => {
      vi.mocked(getTalentStatBonuses).mockReturnValue({});
      vi.mocked(getTalentById).mockImplementation((talentId: string) => {
        if (talentId !== 'hunter_beast_t4') return undefined;
        return {
          talent: {
            id: talentId, name: '驯服猎豹', description: 'd', icon: 'i',
            tier: 4, maxRank: 1, effects: [{ type: 'unlock_pet', petType: 'cat' }],
          },
          tree: {},
        } as never;
      });
      const lockSpy = vi.fn();
      const store = useTalentStore();
      store.setPetCallbacks(vi.fn(), lockSpy);
      store.$patch({ currentClassId: 'hunter', allocations: { hunter_beast_t4: 1 } });

      await store.reset();

      expect(lockSpy).toHaveBeenCalledWith('cat');
      expect(store.allocations).toEqual({});
      expect(store.currentClassId).toBe('');
    });
  });
});
