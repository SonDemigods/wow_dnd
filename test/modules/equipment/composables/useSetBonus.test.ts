/**
 * @fileoverview equipment/composables/useSetBonus 套装奖励 diff 单元测试
 *
 * 覆盖：
 * 1. reapplySetBonuses 正常 diff：失效档位减加成、新档位加加成、基线同步为当前进度
 * 2. P15-210：移除循环半途失败 → 本次已减除条目原数加回 + 中文上报 + 上抛，appliedSetBonuses 基线不变
 * 3. P15-213：percent_stat / resource 两档无归属方 → 按 setId+kind 去重上报一次；stat / trigger 不上报
 * 4. syncAppliedBonuses：仅对齐基线，不触碰 applyBonus / removeBonus
 * 5. P19-016：restoreAppliedBonuses 读档按落库快照做双向 diff（上调补齐 / 未变幂等 / 旧存档回退）
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - setService 以 importOriginal 展开，只把 getAllSetProgresses 替换为 vi.fn 注入进度；
 *    reportUnownedSetBonusKind 保留真实实现 —— 它的 setId+kind 去重集合是模块级的，
 *    因此各用例使用互不相同的 setId，避免跨用例污染去重状态。
 *  - useCharacterStore / useGameStore / equipment db / character db / configCache / errorReporter
 *    全部 stub，不触达真实 store、IndexedDB 与 localStorage。
 *  - state 使用真实 useEquipmentState()（仅构造响应式状态，不调 initialize/persist），
 *    以保证 appliedSetBonuses 的条目结构与生产一致。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useEquipmentState } from '@/modules/equipment/composables/useEquipmentState';
import { useSetBonus } from '@/modules/equipment/composables/useSetBonus';
import type { SetProgress } from '@/modules/equipment/setService';
import type { SetBonusEffect, SetBonusTier } from '@/modules/equipment/setTypes';
import { createTestPinia } from '../../../utils/setup';

/** 跨模块 stub：用 vi.hoisted 保证 mock 工厂可引用 */
const mocks = vi.hoisted(() => ({
  characterStore: {
    applyBonus: vi.fn().mockResolvedValue(undefined),
    removeBonus: vi.fn().mockResolvedValue(undefined),
  },
  equipmentDb: {
    saveEquipment: vi.fn().mockResolvedValue(undefined),
    getEquipment: vi.fn().mockResolvedValue(null),
    deleteEquipment: vi.fn().mockResolvedValue(undefined),
    saveEquipmentTemplate: vi.fn().mockResolvedValue(undefined),
    getEquipmentTemplate: vi.fn().mockResolvedValue(null),
    getAllEquipmentTemplates: vi.fn().mockResolvedValue([]),
    deleteEquipmentTemplate: vi.fn().mockResolvedValue(undefined),
  },
  characterDb: {
    getCharacterData: vi.fn().mockResolvedValue(null),
  },
  gameStore: {
    currentCharacterId: null as string | null,
  },
  /** errorReporter 用 stub 捕获上报，避免测试环境写 localStorage */
  errorReporter: {
    report: vi.fn(),
  },
}));

vi.mock('@/modules/character/store', () => ({ useCharacterStore: () => mocks.characterStore }));
vi.mock('@/modules/equipment/db', () => ({ equipmentDbService: mocks.equipmentDb }));
vi.mock('@/modules/character/db', () => ({ characterDbService: mocks.characterDb }));
vi.mock('@/modules/game', () => ({ useGameStore: () => mocks.gameStore }));
vi.mock('@/utils/errorReport', () => ({ errorReporter: mocks.errorReporter }));
vi.mock('@/modules/config', () => ({
  configCache: { getSetDefinitions: () => [] },
}));
// 保留真实 reportUnownedSetBonusKind（P15-213 的去重行为依赖其模块级集合），仅替换进度查询
vi.mock('@/modules/equipment/setService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/equipment/setService')>();
  return { ...actual, getAllSetProgresses: vi.fn() };
});

import { getAllSetProgresses } from '@/modules/equipment/setService';

// ==================== 测试数据 helper ====================

/** 构造单档已激活的套装进度（bonuses 为该档效果列表） */
function makeProgress(setId: string, bonuses: SetBonusEffect[], requiredPieces = 2): SetProgress {
  const tier: SetBonusTier = { requiredPieces, bonuses };
  return {
    setId,
    setName: `${setId} 套装`,
    category: 'armor_set',
    totalPieces: requiredPieces,
    equippedPieces: requiredPieces,
    activeTiers: [tier],
    nextTier: null,
    partsStatus: [],
  };
}

/** 注入 getAllSetProgresses 返回值（useSetBonus 唯一的进度来源） */
function stubProgresses(progresses: SetProgress[]): void {
  vi.mocked(getAllSetProgresses).mockReturnValue(progresses);
}

describe('useSetBonus 套装奖励 diff', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    // clearAllMocks 不清 once 队列，显式重置避免跨用例的 rejection 污染
    mocks.characterStore.applyBonus.mockReset();
    mocks.characterStore.applyBonus.mockResolvedValue(undefined);
    mocks.characterStore.removeBonus.mockReset();
    mocks.characterStore.removeBonus.mockResolvedValue(undefined);
    vi.mocked(getAllSetProgresses).mockReset();
    mocks.gameStore.currentCharacterId = null;
  });

  // -------------------- 正常 diff --------------------
  it('失效档位减加成、新档位加加成，并把基线同步为当前进度', async () => {
    // Arrange：基线里是 2 件套 str+5，当前进度变成 2 件套 dex+3
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    state.appliedSetBonuses.value = [
      { setId: 'diff_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
    ];
    stubProgresses([
      makeProgress('diff_set', [{ kind: 'stat', stat: 'dex', value: 3, description: '2件：敏捷 +3' }]),
    ]);

    // Act
    await setBonus.reapplySetBonuses();

    // Assert
    expect(mocks.characterStore.removeBonus).toHaveBeenCalledTimes(1);
    expect(mocks.characterStore.removeBonus).toHaveBeenCalledWith({ str: 5 });
    expect(mocks.characterStore.applyBonus).toHaveBeenCalledTimes(1);
    expect(mocks.characterStore.applyBonus).toHaveBeenCalledWith({ dex: 3 });
    expect(state.appliedSetBonuses.value).toEqual([
      { setId: 'diff_set', stat: 'dex', value: 3, requiredPieces: 2, tierIndex: 0 },
    ]);
  });

  it('进度未变化时不做任何增减（同 key 命中基线）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    const progress = makeProgress('stable_set', [
      { kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' },
    ]);
    stubProgresses([progress]);
    await setBonus.reapplySetBonuses();
    mocks.characterStore.applyBonus.mockClear();
    mocks.characterStore.removeBonus.mockClear();

    // Act：相同进度再跑一次
    await setBonus.reapplySetBonuses();

    // Assert
    expect(mocks.characterStore.applyBonus).not.toHaveBeenCalled();
    expect(mocks.characterStore.removeBonus).not.toHaveBeenCalled();
    expect(state.appliedSetBonuses.value).toHaveLength(1);
  });

  // -------------------- P15-210：移除循环失败回滚 --------------------
  it('移除循环第二条失败时把已减除的加成原数加回并保持基线（P15-210）', async () => {
    // Arrange：基线两条，当前无任何激活档位 → 两条都需移除；第二条 removeBonus 抛错
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    state.appliedSetBonuses.value = [
      { setId: 'rollback_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
      { setId: 'rollback_set', stat: 'con', value: 4, requiredPieces: 4, tierIndex: 1 },
    ];
    stubProgresses([]);
    mocks.characterStore.removeBonus
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('remove fail'));

    // Act & Assert：错误保持 P11-102 语义向上传播
    await expect(setBonus.reapplySetBonuses()).rejects.toThrow('remove fail');

    // Assert：本次已减除的 str+5 被等量加回，避免调用方重试时重复扣减
    expect(mocks.characterStore.applyBonus).toHaveBeenCalledTimes(1);
    expect(mocks.characterStore.applyBonus).toHaveBeenCalledWith({ str: 5 });
    // Assert：基线未被赋值覆盖，仍为失败前的两条
    expect(state.appliedSetBonuses.value).toHaveLength(2);
    expect(state.appliedSetBonuses.value[1].stat).toBe('con');
    // Assert：失败已中文上报
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const context = mocks.errorReporter.report.mock.calls[0][2] as { context: string };
    expect(context.context).toContain('套装 bonus 移除失败');
  });

  it('回滚加回本身也失败时输出错误日志且仍上报并上抛（P15-210）', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    state.appliedSetBonuses.value = [
      { setId: 'rollback_fail_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
      { setId: 'rollback_fail_set', stat: 'con', value: 4, requiredPieces: 4, tierIndex: 1 },
    ];
    stubProgresses([]);
    mocks.characterStore.removeBonus
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('remove fail'));
    mocks.characterStore.applyBonus.mockRejectedValueOnce(new Error('rollback fail'));

    // Act & Assert
    await expect(setBonus.reapplySetBonuses()).rejects.toThrow('remove fail');

    // Assert：回滚失败被记录（非空 catch），且不吞掉原始错误
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('回滚已移除套装 bonus 失败'),
      expect.anything(),
    );
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it('第一条即失败时无需回滚，仍上报并上抛（P15-210）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    state.appliedSetBonuses.value = [
      { setId: 'first_fail_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
    ];
    stubProgresses([]);
    mocks.characterStore.removeBonus.mockRejectedValueOnce(new Error('first fail'));

    await expect(setBonus.reapplySetBonuses()).rejects.toThrow('first fail');

    // Assert：没有已减除条目 → 不回滚，但失败仍上报且基线不变
    expect(mocks.characterStore.applyBonus).not.toHaveBeenCalled();
    expect(state.appliedSetBonuses.value).toHaveLength(1);
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
  });

  // -------------------- P15-213：无归属效果上报 --------------------
  it('percent_stat 奖励会上报一次，重复计算不再重复上报（P15-213）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    const percentProgress = makeProgress('p213_percent_set', [
      { kind: 'percent_stat', stat: 'dex', percent: 0.03, description: '2件：敏捷提升 3%' },
    ]);

    // Act：同一 setId+kind 连续两轮计算
    stubProgresses([percentProgress]);
    await setBonus.reapplySetBonuses();
    const firstRoundCalls = mocks.errorReporter.report.mock.calls.length;

    stubProgresses([percentProgress]);
    await setBonus.reapplySetBonuses();

    // Assert：第一轮上报一次，第二轮被去重
    expect(firstRoundCalls).toBe(1);
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const context = mocks.errorReporter.report.mock.calls[0][2] as {
      context: string;
      setId: string;
      effectKind: string;
    };
    expect(context.context).toContain('无归属方');
    expect(context.setId).toBe('p213_percent_set');
    expect(context.effectKind).toBe('percent_stat');
    // Assert：percent_stat 不进角色属性加成
    expect(mocks.characterStore.applyBonus).not.toHaveBeenCalled();
  });

  it('resource 奖励按独立 key 上报一次（P15-213）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);

    stubProgresses([
      makeProgress('p213_resource_set', [
        { kind: 'resource', resource: 'energy', perTurn: 2, description: '2件：每回合 +2 能量' },
      ]),
    ]);
    await setBonus.reapplySetBonuses();

    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const context = mocks.errorReporter.report.mock.calls[0][2] as { setId: string; effectKind: string };
    expect(context.setId).toBe('p213_resource_set');
    expect(context.effectKind).toBe('resource');
  });

  it('stat 与 trigger 属已有归属方，不上报（P15-213 不误报）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);

    stubProgresses([
      makeProgress('p213_owned_set', [
        { kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' },
        { kind: 'trigger', triggerId: 'rage_gen_on_hit_1', description: '2件：攻击时产生怒气' },
      ]),
    ]);
    await setBonus.reapplySetBonuses();

    // Assert：stat 正常计入 bonusStats，trigger 交给战斗侧，两者都不上报
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
    expect(mocks.characterStore.applyBonus).toHaveBeenCalledWith({ str: 5 });
  });

  // -------------------- syncAppliedBonuses --------------------
  it('syncAppliedBonuses 仅对齐基线，不做任何增减', () => {
    // Arrange
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    stubProgresses([
      makeProgress('sync_set', [
        { kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' },
        { kind: 'trigger', triggerId: 'rage_gen_on_hit_1', description: '2件：攻击时产生怒气' },
      ]),
    ]);

    // Act
    setBonus.syncAppliedBonuses();

    // Assert：基线只记录 stat 类效果（trigger 不计入 bonusStats）
    expect(mocks.characterStore.applyBonus).not.toHaveBeenCalled();
    expect(mocks.characterStore.removeBonus).not.toHaveBeenCalled();
    expect(state.appliedSetBonuses.value).toEqual([
      { setId: 'sync_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
    ]);
  });

  // -------------------- P19-016：读档按落库快照做双向 diff --------------------
  it('restoreAppliedBonuses：有落库快照且后台上调档位数值 → 扣旧加新并把新快照落库（P19-016）', async () => {
    // Arrange：存档侧快照为 2 件套 str+5（旧配置值），当前配置同一档位已上调为 str+8
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    mocks.gameStore.currentCharacterId = 'char_p19_016_up';
    state.hasSavedSetBaseline.value = true;
    state.appliedSetBonuses.value = [
      { setId: 'p19_up_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
    ];
    stubProgresses([
      makeProgress('p19_up_set', [{ kind: 'stat', stat: 'str', value: 8, description: '2件：力量 +8' }]),
    ]);

    // Act
    await setBonus.restoreAppliedBonuses();

    // Assert：旧值扣除、新值施加（原口径只 sync → 上调部分永不施加）
    expect(mocks.characterStore.removeBonus).toHaveBeenCalledWith({ str: 5 });
    expect(mocks.characterStore.applyBonus).toHaveBeenCalledWith({ str: 8 });
    expect(state.appliedSetBonuses.value).toEqual([
      { setId: 'p19_up_set', stat: 'str', value: 8, requiredPieces: 2, tierIndex: 0 },
    ]);
    // Assert：新快照随装备落库，否则下次登录会以旧快照再 diff 一次造成重复结算
    expect(mocks.equipmentDb.saveEquipment).toHaveBeenCalledWith(
      'char_p19_016_up',
      expect.anything(),
      [{ setId: 'p19_up_set', stat: 'str', value: 8, requiredPieces: 2, tierIndex: 0 }],
    );
  });

  it('restoreAppliedBonuses：有落库快照且配置未变 → 不做增减也不回写快照（P19-016 幂等）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    mocks.gameStore.currentCharacterId = 'char_p19_016_stable';
    state.hasSavedSetBaseline.value = true;
    state.appliedSetBonuses.value = [
      { setId: 'p19_stable_set', stat: 'str', value: 5, requiredPieces: 2, tierIndex: 0 },
    ];
    stubProgresses([
      makeProgress('p19_stable_set', [{ kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' }]),
    ]);

    await setBonus.restoreAppliedBonuses();

    // Assert：P9-006 语义保持 —— 快照与当前配置一致时不重复施加
    expect(mocks.characterStore.removeBonus).not.toHaveBeenCalled();
    expect(mocks.characterStore.applyBonus).not.toHaveBeenCalled();
    expect(mocks.equipmentDb.saveEquipment).not.toHaveBeenCalled();
  });

  it('restoreAppliedBonuses：旧存档无落库快照 → 回退为只对齐基线（P19-016 回退路径）', async () => {
    const state = useEquipmentState();
    const setBonus = useSetBonus(state);
    mocks.gameStore.currentCharacterId = 'char_p19_016_legacy';
    // 旧存档：getAppliedSetBonuses 返回 null → hasSavedSetBaseline 保持 false
    state.hasSavedSetBaseline.value = false;
    stubProgresses([
      makeProgress('p19_legacy_set', [{ kind: 'stat', stat: 'con', value: 4, description: '2件：体质 +4' }]),
    ]);

    await setBonus.restoreAppliedBonuses();

    // Assert：历史施加值无从重算时不得凭空扣加，只对齐基线
    expect(mocks.characterStore.removeBonus).not.toHaveBeenCalled();
    expect(mocks.characterStore.applyBonus).not.toHaveBeenCalled();
    expect(state.appliedSetBonuses.value).toEqual([
      { setId: 'p19_legacy_set', stat: 'con', value: 4, requiredPieces: 2, tierIndex: 0 },
    ]);
  });
});
