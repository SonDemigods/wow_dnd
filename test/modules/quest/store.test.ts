/**
 * @fileoverview 任务模块 Pinia Store 单元测试
 *
 * 覆盖 useQuestStore 的：
 * 1. State 初始值（questDefinitions / questInstances 为空 Map、currentCharacterId 为 null）
 * 2. Getters：definitionList / instanceList / activeQuests / completedQuests / turnedInQuests /
 *    availableQuests（canAcceptQuest 过滤）/ inProgressQuests（定义 + 进度合并视图）
 * 3. Actions：
 *    - initialize（加载定义 + 实例 / DB 为空时写入默认模板 / 空 characterId）
 *    - acceptQuest（成功 emit QUEST_ACCEPTED + log / 定义不存在 / 等级不足 / 重复接取）
 *    - onEnemyKilled（部分进度 / 完成+发奖+emit QUEST_COMPLETED / 不匹配）
 *    - onItemCollected（批量累加 / 完成）
 *    - completeQuest（手动完成 / 状态非 in_progress / 目标未达成）
 *    - claimReward（status → turned_in + emit QUEST_REWARDED / 非 completed 拒绝）
 *    - abandonQuest（status → abandoned + log / 非 in_progress 拒绝）
 *    - 查询（getQuestDefinition / getQuestInstance / isQuestAvailable / getQuestsFromBoard / getQuestsToTurnIn）
 *    - 任务板操作（acceptQuestFromBoard / turnInQuestToBoard 的 boardId 校验）
 *    - reset（清空 questInstances + 按 characterId 删除当前角色实例，P15-522）
 * 4. P15-520 / P15-521：进度归一化落库（定义新增 objective 先补建再判完成）、
 *    无当前角色时持久化补上报
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - questDbService 全量 mock，断言调用与参数，不触碰真实 IndexedDB。
 *  - useCharacterStore / useInventoryStore / useLogStore 用 vi.hoisted stub 隔离跨 store 调用。
 *  - generateLogId mock 为固定值。
 *  - eventBus 使用真实实现（纯内存发布订阅），通过 eventBus.on 注册 spy 断言 emit，
 *    beforeEach 调用 eventBus.clearAll() 避免监听器残留。
 *  - service 层纯函数（checkQuestProgress / calculateQuestRewards / canAcceptQuest /
 *    generateQuestInstance / getDefaultQuests）使用真实实现，与样板模式一致。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useQuestStore, setQuestExternalCallbacks, clearQuestExternalCallbacks, setQuestStoreToast } from '@/modules/quest/store';
import { errorReporter } from '@/utils/errorReport';
import { createTestPinia } from '../../utils/setup';
import { eventBus, GameEvents } from '@/modules/bus';
import type { QuestDefinition, QuestInstance, QuestObjective } from '@/modules/quest/types';

/** 跨 store stub + db stub：用 vi.hoisted 保证 mock 工厂可引用 */
const mocks = vi.hoisted(() => ({
  characterStore: {
    level: 5,
    getCharacterId: vi.fn().mockReturnValue('char-1'),
    // P21-028：gainExp/gainGold 现回传"是否已确认落库"，领奖侧据此判定 expGranted/goldGranted，
    // 默认值取"已落库"（原 undefined 会被识破为未到账）
    gainExp: vi.fn().mockResolvedValue(true),
    gainGold: vi.fn().mockResolvedValue(true),
  },
  inventoryStore: {
    addItem: vi.fn(),
    /** P15-504：任务交付扣除目标物品；默认返回请求数量（视为扣除成功） */
    removeItem: vi.fn((_itemId: string, quantity: number): number => quantity),
    /** inventory 数组：acceptQuest 的 collect 初始进度扫描会读取此字段 */
    inventory: [] as Array<{ itemId: string; count: number }>,
  },
  logStore: {
    addLogEntry: vi.fn(),
  },
  toast: {
    show: vi.fn(),
  },
  questDb: {
    getAllQuestDefinitions: vi.fn().mockResolvedValue([]),
    saveQuestDefinition: vi.fn().mockResolvedValue(undefined),
    getQuestDefinition: vi.fn().mockResolvedValue(null),
    deleteQuestDefinition: vi.fn().mockResolvedValue(undefined),
    clearAllQuestDefinitions: vi.fn().mockResolvedValue(undefined),
    getQuestDefinitionsByBoard: vi.fn().mockResolvedValue([]),
    saveQuestInstance: vi.fn().mockResolvedValue(undefined),
    getQuestInstance: vi.fn().mockResolvedValue(null),
    getAllQuestInstances: vi.fn().mockResolvedValue([]),
    deleteQuestInstance: vi.fn().mockResolvedValue(undefined),
    clearAllQuestInstances: vi.fn().mockResolvedValue(undefined),
    deleteCharacterQuests: vi.fn().mockResolvedValue(undefined),
  },
  // P3-153：quest currentCharacterId 改为 gameStore 只读 computed 代理，
  // 测试通过 mocks.gameStore.currentCharacterId 控制持久化触发条件
  gameStore: {
    currentCharacterId: null as string | null,
  },
  // P17-015：任务板清空 → mapStore.unlockNextTierZones 解锁下一等级段区域
  mapStore: {
    unlockNextTierZones: vi.fn().mockReturnValue([]),
  },
}));

vi.mock('@/modules/quest/db', () => ({ questDbService: mocks.questDb }));
vi.mock('@/modules/character/store', () => ({ useCharacterStore: () => mocks.characterStore }));
vi.mock('@/modules/inventory/store', () => ({ useInventoryStore: () => mocks.inventoryStore }));
vi.mock('@/modules/log/store', () => ({ useLogStore: () => mocks.logStore }));
vi.mock('@/modules/log/service', () => ({ generateLogId: vi.fn().mockReturnValue('log-id') }));
// P17-028：Store 不再静态引用 useToast，改由 setQuestStoreToast 注入回调（ARCH-2）
setQuestStoreToast((options) => mocks.toast.show(options));
// P3-153：mock useGameStore，currentCharacterId 由 mocks.gameStore 控制
vi.mock('@/modules/game', () => ({
  useGameStore: () => mocks.gameStore,
}));
// P17-015：mock map store（任务板清空触发 unlockNextTierZones 解锁下一等级段区域）
vi.mock('@/modules/map', () => ({
  useMapStore: () => mocks.mapStore,
}));

import { questDbService } from '@/modules/quest/db';

// ==================== 测试数据 helper ====================

function makeKillObjective(o: Partial<QuestObjective> = {}): QuestObjective {
  return { key: 'kill_goblin', type: 'kill', target: 1, enemyId: 'goblin', ...o };
}

function makeCollectObjective(o: Partial<QuestObjective> = {}): QuestObjective {
  return { key: 'collect_herb', type: 'collect', target: 1, itemId: 'item_herb', ...o };
}

function makeExploreObjective(o: Partial<QuestObjective> = {}): QuestObjective {
  return { key: 'explore_area', type: 'explore', target: 5, ...o };
}

function makeDefinition(o: Partial<QuestDefinition> = {}): QuestDefinition {
  return {
    id: 'q1',
    title: '测试任务',
    description: 'desc',
    type: 'kill',
    objectives: [makeKillObjective()],
    levelRequirement: 1,
    xpReward: 100,
    goldReward: 50,
    boardId: 'village',
    ...o,
  };
}

function makeInstance(o: Partial<QuestInstance> = {}): QuestInstance {
  return {
    questId: 'q1',
    status: 'in_progress',
    progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
    acceptedAt: 1000,
    ...o,
  };
}

function defMap(...defs: QuestDefinition[]): Map<string, QuestDefinition> {
  return new Map(defs.map(d => [d.id, d]));
}

function instMap(...insts: QuestInstance[]): Map<string, QuestInstance> {
  return new Map(insts.map(i => [i.questId, i]));
}

describe('useQuestStore - 任务 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    eventBus.clearAll();
    // 重置 characterStore.level 为默认值（部分用例会修改）
    mocks.characterStore.level = 5;
    // 重置 inventoryStore.inventory（collect 初始进度扫描测试会修改）
    mocks.inventoryStore.inventory = [];
    // P15-521：恢复 getCharacterId 默认返回值（clearAllMocks 不清实现，
    // 无角色用例注入的 mockReturnValue(null) 会泄漏到后续用例）
    mocks.characterStore.getCharacterId.mockReturnValue('char-1');
    // P3-153：重置 gameStore.currentCharacterId（默认未登录状态）
    mocks.gameStore.currentCharacterId = null;

    // ARCH-2 修复：通过回调注入替代 useInventoryStore 直接调用，
    // 测试中注入基于 mocks.inventoryStore 的回调以保持原测试断言有效
    setQuestExternalCallbacks({
      getInventoryItemCount: (itemId) => {
        return mocks.inventoryStore.inventory
          .filter(slot => slot.itemId === itemId)
          .reduce((sum, slot) => sum + slot.count, 0);
      },
      addItemToInventory: (itemId, quantity) => mocks.inventoryStore.addItem(itemId, quantity),
      // P15-504：任务交付扣除 collect 目标物品的回调
      removeItemFromInventory: (itemId, quantity) => mocks.inventoryStore.removeItem(itemId, quantity),
    });
  });

  afterEach(() => {
    // 清除回调引用，避免跨用例泄漏
    clearQuestExternalCallbacks();
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('questDefinitions / questInstances 初始为空 Map', () => {
      const store = useQuestStore();
      expect(store.questDefinitions.size).toBe(0);
      expect(store.questInstances.size).toBe(0);
    });

    it('currentCharacterId 初始为 null', () => {
      const store = useQuestStore();
      expect(store.currentCharacterId).toBeNull();
    });
  });

  // -------------------- Getters --------------------
  describe('Getters', () => {
    it('definitionList / instanceList 返回数组视图', () => {
      const store = useQuestStore();
      const def = makeDefinition();
      const inst = makeInstance();
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(inst),
      });
      expect(store.definitionList).toEqual([def]);
      expect(store.instanceList).toEqual([inst]);
    });

    it('activeQuests 过滤 status=in_progress', () => {
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'in_progress' }),
          makeInstance({ questId: 'q2', status: 'completed' }),
          makeInstance({ questId: 'q3', status: 'turned_in' }),
        ),
      });
      expect(store.activeQuests).toHaveLength(1);
      expect(store.activeQuests[0].questId).toBe('q1');
    });

    it('completedQuests 过滤 status=completed', () => {
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'in_progress' }),
          makeInstance({ questId: 'q2', status: 'completed' }),
        ),
      });
      expect(store.completedQuests).toHaveLength(1);
      expect(store.completedQuests[0].questId).toBe('q2');
    });

    it('turnedInQuests 过滤 status=turned_in', () => {
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'completed' }),
          makeInstance({ questId: 'q2', status: 'turned_in' }),
        ),
      });
      expect(store.turnedInQuests).toHaveLength(1);
      expect(store.turnedInQuests[0].questId).toBe('q2');
    });

    it('availableQuests: 等级满足且无活跃实例的定义可接取', () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'low', levelRequirement: 1 }),
          makeDefinition({ id: 'high', levelRequirement: 10 }),
          makeDefinition({ id: 'taken', levelRequirement: 1 }),
        ),
        questInstances: instMap(
          makeInstance({ questId: 'taken', status: 'in_progress' }),
        ),
      });
      // characterStore.level = 5：low 可接、high 等级不足、taken 已有活跃实例
      const ids = store.availableQuests.map(d => d.id);
      expect(ids).toEqual(['low']);
    });

    it('availableQuests: 已放弃的任务可重新接取', () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', levelRequirement: 1 })),
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'abandoned' }),
        ),
      });
      expect(store.availableQuests).toHaveLength(1);
      expect(store.availableQuests[0].id).toBe('q1');
    });

    it('availableQuests: characterStore.level 为 0 时回退为 1（行 167 || 1 falsy 分支）', () => {
      // level=0 是 falsy，触发 _getCharacterLevel 的 `|| 1` 回退
      mocks.characterStore.level = 0;
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'q1', levelRequirement: 1 }),
          makeDefinition({ id: 'q2', levelRequirement: 2 }),
        ),
      });
      // 回退后 level=1：q1（要求 1）可接，q2（要求 2）等级不足
      const ids = store.availableQuests.map(d => d.id);
      expect(ids).toEqual(['q1']);
    });

    it('inProgressQuests: 合并定义 + 进度视图', () => {
      const store = useQuestStore();
      const def = makeDefinition({ id: 'q1', title: '击杀哥布林' });
      const inst = makeInstance({
        questId: 'q1',
        status: 'in_progress',
        progress: [{ objectiveKey: 'kill_goblin', current: 3, target: 10 }],
      });
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(inst),
      });
      expect(store.inProgressQuests).toHaveLength(1);
      const view = store.inProgressQuests[0];
      expect(view.title).toBe('击杀哥布林');
      expect(view.progress).toEqual([{ objectiveKey: 'kill_goblin', current: 3, target: 10 }]);
    });

    it('inProgressQuests: 跳过定义缺失的进行中任务（行 151 falsy 分支）', () => {
      const store = useQuestStore();
      const def = makeDefinition({ id: 'q1', title: '击杀哥布林' });
      const inst1 = makeInstance({ questId: 'q1', status: 'in_progress' });
      // q_missing 有进行中实例但无定义 → 应被跳过
      const inst2 = makeInstance({ questId: 'q_missing', status: 'in_progress' });
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(inst1, inst2),
      });
      expect(store.inProgressQuests).toHaveLength(1);
      expect(store.inProgressQuests[0].title).toBe('击杀哥布林');
    });
  });

  // -------------------- Actions: initialize --------------------
  describe('Actions: initialize', () => {
    it('initialize 加载任务定义与角色实例，设置 currentCharacterId', async () => {
      const def = makeDefinition();
      const inst = makeInstance();
      vi.mocked(questDbService.getAllQuestDefinitions).mockResolvedValueOnce([def]);
      vi.mocked(questDbService.getAllQuestInstances).mockResolvedValueOnce([inst]);

      const store = useQuestStore();
      // P3-153：currentCharacterId 为 gameStore 只读 computed，需在 initialize 前设置
      mocks.gameStore.currentCharacterId = 'char-1';
      await store.initialize('char-1');

      expect(mocks.gameStore.currentCharacterId).toBe('char-1');
      expect(store.definitionList).toEqual([def]);
      expect(store.instanceList).toEqual([inst]);
    });

    it('initialize 空 characterId 时 questInstances 为空', async () => {
      vi.mocked(questDbService.getAllQuestDefinitions).mockResolvedValueOnce([makeDefinition()]);
      const store = useQuestStore();
      await store.initialize('');
      expect(store.questInstances.size).toBe(0);
      expect(questDbService.getAllQuestInstances).not.toHaveBeenCalled();
    });

    it('DB 无任务定义时写入默认模板（getDefaultQuests 5 个）', async () => {
      vi.mocked(questDbService.getAllQuestDefinitions).mockResolvedValueOnce([]);
      vi.mocked(questDbService.getAllQuestInstances).mockResolvedValueOnce([]);

      const store = useQuestStore();
      await store.initialize('char-1');

      // getDefaultQuests 返回 5 个任务模板
      expect(store.questDefinitions.size).toBe(5);
      expect(questDbService.saveQuestDefinition).toHaveBeenCalledTimes(5);
    });
  });

  // -------------------- Actions: acceptQuest --------------------
  describe('Actions: acceptQuest', () => {
    it('成功接取：创建 in_progress 实例 + emit QUEST_ACCEPTED + 记录日志', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_ACCEPTED, spy);

      const def = makeDefinition({ id: 'q1', levelRequirement: 1 });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
      });

      const result = await store.acceptQuest('q1');

      expect(result).toBe(true);
      const inst = store.getQuestInstance('q1');
      expect(inst).not.toBeNull();
      expect(inst!.status).toBe('in_progress');
      expect(inst!.progress).toEqual([{ objectiveKey: 'kill_goblin', current: 0, target: 1 }]);
      expect(spy).toHaveBeenCalledWith({ questId: 'q1', definition: def });
      expect(questDbService.saveQuestInstance).toHaveBeenCalledWith(inst, 'char-1');
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'quest',
        message: expect.stringContaining('测试任务'),
      }));
    });

    it('任务定义不存在时返回 false', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      const result = await store.acceptQuest('nope');
      expect(result).toBe(false);
    });

    it('等级不足时返回 false', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', levelRequirement: 99 })),
      });
      // characterStore.level = 5
      const result = await store.acceptQuest('q1');
      expect(result).toBe(false);
    });

    it('已有 in_progress 实例时返回 false（不可重复接取）', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', levelRequirement: 1 })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'in_progress' })),
      });
      const result = await store.acceptQuest('q1');
      expect(result).toBe(false);
    });

    it('currentCharacterId 为 null 时回退到 getCharacterId（行 392 || 分支）', async () => {
      const def = makeDefinition({ id: 'q1', levelRequirement: 1 });
      const store = useQuestStore();
      // 不设置 currentCharacterId，getCharacterId 默认返回 'char-1'
      store.$patch({
        questDefinitions: defMap(def),
      });

      const result = await store.acceptQuest('q1');

      expect(result).toBe(true);
      // saveQuestInstance 使用 getCharacterId 返回的 'char-1'
      expect(questDbService.saveQuestInstance).toHaveBeenCalledWith(expect.anything(), 'char-1');
    });

    it('currentCharacterId 和 getCharacterId 均为 null 时返回 false（行 393 falsy 分支）', async () => {
      mocks.characterStore.getCharacterId.mockReturnValueOnce(null);
      const def = makeDefinition({ id: 'q1', levelRequirement: 1 });
      const store = useQuestStore();
      // 不设置 currentCharacterId，getCharacterId 返回 null
      store.$patch({
        questDefinitions: defMap(def),
      });

      const result = await store.acceptQuest('q1');

      expect(result).toBe(false);
    });
  });

  // -------------------- Actions: onEnemyKilled / onItemCollected --------------------
  describe('Actions: onEnemyKilled / onItemCollected', () => {
    it('onEnemyKilled 部分进度：current 累加但未达成，状态不变', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ key: 'kill_goblin', target: 3, enemyId: 'goblin' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 3 }],
        })),
      });

      await store.onEnemyKilled('goblin');

      const inst = store.getQuestInstance('q1');
      expect(inst!.progress[0].current).toBe(1);
      expect(inst!.status).toBe('in_progress');
      expect(questDbService.saveQuestInstance).toHaveBeenCalled();
    });

    it('onEnemyKilled 完成进度：status → completed + emit QUEST_COMPLETED + 发奖', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, spy);

      const def = makeDefinition({
        id: 'q1',
        xpReward: 100,
        goldReward: 50,
        itemRewards: [{ itemId: 'item_potion', count: 2 }],
        objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      await store.onEnemyKilled('goblin');

      const inst = store.getQuestInstance('q1');
      expect(inst!.status).toBe('completed');
      expect(inst!.completedAt).toBeDefined();
      expect(spy).toHaveBeenCalledWith({ questId: 'q1', questTitle: def.title });
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(100);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(50);
      expect(mocks.inventoryStore.addItem).toHaveBeenCalledWith('item_potion', 2);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'quest',
        message: expect.stringContaining('完成了任务'),
      }));
    });

    it('onEnemyKilled 完成：petUnlocks 经 unlockPet 回调解锁宠物并记日志（P17-016）', async () => {
      // P21-009：回调返回「是否真的解锁」，夹具按成功语义返回 true
      const unlockPet = vi.fn(() => true);
      setQuestExternalCallbacks({
        getInventoryItemCount: () => 0,
        addItemToInventory: () => 0,
        unlockPet,
      });

      const def = makeDefinition({
        id: 'q1',
        petUnlocks: ['boar', 'succubus'],
        objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      await store.onEnemyKilled('goblin');

      expect(unlockPet).toHaveBeenCalledTimes(2);
      expect(unlockPet).toHaveBeenCalledWith('boar');
      expect(unlockPet).toHaveBeenCalledWith('succubus');
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'quest',
        message: expect.stringContaining('宠物'),
      }));
    });

    it('onEnemyKilled 完成：解锁被拒（非本职业宠物）时不播「宠物加入」日志，任务照常完成（P21-009）', async () => {
      // 任务奖励混装两职业宠物（配置里 ['boar','succubus'] 即如此），
      // 装配侧按角色职业把非本职业的那条判为失败
      const unlockPet = vi.fn((petType: string) => petType === 'boar');
      setQuestExternalCallbacks({
        getInventoryItemCount: () => 0,
        addItemToInventory: () => 0,
        unlockPet,
      });

      const def = makeDefinition({
        id: 'q1',
        petUnlocks: ['boar', 'succubus'],
        objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      await store.onEnemyKilled('goblin');

      expect(unlockPet).toHaveBeenCalledTimes(2);
      // 只播本职业那一条
      const petLogs = mocks.logStore.addLogEntry.mock.calls
        .map(c => (c[0] as { message: string }).message)
        .filter(m => m.includes('宠物'));
      expect(petLogs).toHaveLength(1);
      // 被拒不等于奖励发放失败：同一条奖励里本职业的宠物已到账，任务正常结算
      expect(store.getQuestInstance('q1')!.status).toBe('completed');
    });

    it('onEnemyKilled 完成：unlockPet 回调未注入时跳过宠物奖励但任务照常完成（P17-016）', async () => {
      // beforeEach 注入的回调不含 unlockPet（模拟旧装配流程）
      const def = makeDefinition({
        id: 'q1',
        petUnlocks: ['boar'],
        objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      await store.onEnemyKilled('goblin');

      expect(store.getQuestInstance('q1')!.status).toBe('completed');
    });

    it('onEnemyKilled 不匹配的 enemyId 不影响进度', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ enemyId: 'goblin' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      await store.onEnemyKilled('wolf');

      const inst = store.getQuestInstance('q1');
      expect(inst!.progress[0].current).toBe(0);
      expect(inst!.status).toBe('in_progress');
    });

    it('onItemCollected 批量累加 amount', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'collect',
          objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'collect_herb', current: 0, target: 5 }],
        })),
      });

      await store.onItemCollected('item_herb', 3);

      const inst = store.getQuestInstance('q1');
      expect(inst!.progress[0].current).toBe(3);
      expect(inst!.status).toBe('in_progress');
    });

    it('onItemCollected 完成时触发 QUEST_COMPLETED', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, spy);

      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      // P21-051：collect 进度是「累计收集」语义，交付仍要求背包真的付得出交付物。
      // 真实链路里拾取事件发生在入包之后，故夹具按"已持有 5 株"预置背包。
      mocks.inventoryStore.inventory.push({ itemId: 'item_herb', count: 5 });
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'collect',
          xpReward: 80,
          goldReward: 30,
          objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'collect_herb', current: 4, target: 5 }],
        })),
      });

      await store.onItemCollected('item_herb', 1);

      expect(store.getQuestInstance('q1')!.status).toBe('completed');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(80);
    });

    it('collect 目标已全部达成但背包付不出交付物：拒绝完成、不发奖、写中文提示（P21-051）', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, spy);

      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      // 累计进度已达成，但途中把 4 株吃掉了（P13-006：消耗不回退进度），背包只剩 1 株
      mocks.inventoryStore.inventory.push({ itemId: 'item_herb', count: 1 });
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'collect',
          xpReward: 80,
          goldReward: 30,
          objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'collect_herb', current: 4, target: 5 }],
        })),
      });

      await store.onItemCollected('item_herb', 1);

      // 状态不变（未落 completed）、不发奖、不发事件
      expect(store.getQuestInstance('q1')!.status).toBe('in_progress');
      expect(spy).not.toHaveBeenCalled();
      expect(mocks.characterStore.gainExp).not.toHaveBeenCalled();
      expect(mocks.characterStore.gainGold).not.toHaveBeenCalled();
      // 交付失败必须玩家可见（P20-025 判据 3：拒绝要给原因，不得静默）
      const logged = mocks.logStore.addLogEntry.mock.calls
        .map(call => String((call[0] as { message?: string }).message ?? ''))
        .join('\n');
      expect(logged).toContain('暂未交付');
      expect(logged).toContain('需 5 个，仅有 1 个');
    });

    it('onEnemyKilled：跳过非 in_progress 状态和缺失定义的任务（continue 分支 行 455/458）', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
        })),
        questInstances: instMap(
          // q1: 正常进行中，有定义 → 应处理
          makeInstance({
            questId: 'q1',
            progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
          }),
          // q2: 已完成状态 → 跳过（continue 行 455）
          makeInstance({
            questId: 'q2',
            status: 'completed',
            progress: [{ objectiveKey: 'kill_goblin', current: 1, target: 1 }],
          }),
          // q3: 进行中但定义缺失 → 跳过（continue 行 458）
          makeInstance({
            questId: 'q3',
            progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
          }),
        ),
      });

      await store.onEnemyKilled('goblin');

      // q1 正常处理，进度累加
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(1);
      // q2 不受影响（已完成）
      expect(store.getQuestInstance('q2')!.progress[0].current).toBe(1);
      // q3 不受影响（无定义）
      expect(store.getQuestInstance('q3')!.progress[0].current).toBe(0);
    });

    it('onItemCollected：跳过非 in_progress 状态和缺失定义的任务（continue 分支 行 475/478）', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'collect',
          objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
        })),
        questInstances: instMap(
          // q1: 正常进行中，有定义 → 应处理
          makeInstance({
            questId: 'q1',
            progress: [{ objectiveKey: 'collect_herb', current: 0, target: 5 }],
          }),
          // q2: 已放弃状态 → 跳过（continue 行 475）
          makeInstance({
            questId: 'q2',
            status: 'abandoned',
            progress: [{ objectiveKey: 'collect_herb', current: 0, target: 5 }],
          }),
          // q3: 进行中但定义缺失 → 跳过（continue 行 478）
          makeInstance({
            questId: 'q3',
            progress: [{ objectiveKey: 'collect_herb', current: 0, target: 5 }],
          }),
        ),
      });

      await store.onItemCollected('item_herb', 2);

      // q1 正常处理，进度累加
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(2);
      // q2 不受影响（已放弃）
      expect(store.getQuestInstance('q2')!.progress[0].current).toBe(0);
      // q3 不受影响（无定义）
      expect(store.getQuestInstance('q3')!.progress[0].current).toBe(0);
    });

    it('onEnemyKilled：currentCharacterId 和 getCharacterId 均为 null 时不持久化（行 188-189 falsy 分支）', async () => {
      mocks.characterStore.getCharacterId.mockReturnValueOnce(null);
      const store = useQuestStore();
      // 不设置 currentCharacterId，getCharacterId 返回 null
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ key: 'kill_goblin', target: 3, enemyId: 'goblin' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 3 }],
        })),
      });

      await store.onEnemyKilled('goblin');

      // 进度仍应更新（内存），但因 cid 为 null 不持久化到 DB
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(1);
      expect(questDbService.saveQuestInstance).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions: onCellExplored（P3-149） --------------------
  describe('Actions: onCellExplored', () => {
    it('onCellExplored 部分进度：current 累加但未达成，状态不变', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'explore',
          objectives: [makeExploreObjective({ key: 'explore_area', target: 5 })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'explore_area', current: 2, target: 5 }],
        })),
      });

      await store.onCellExplored('teldrassil');

      const inst = store.getQuestInstance('q1');
      expect(inst!.progress[0].current).toBe(3);
      expect(inst!.status).toBe('in_progress');
      expect(questDbService.saveQuestInstance).toHaveBeenCalled();
    });

    it('onCellExplored 不传 locationId 时任意探索均计数（目标未限定区域）', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'explore',
          objectives: [makeExploreObjective({ key: 'explore_area', target: 5 })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'explore_area', current: 0, target: 5 }],
        })),
      });

      await store.onCellExplored();

      const inst = store.getQuestInstance('q1');
      expect(inst!.progress[0].current).toBe(1);
    });

    it('onCellExplored 限定 locationId：仅匹配指定区域', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      const def = makeDefinition({
        id: 'q1',
        type: 'explore',
        objectives: [makeExploreObjective({ key: 'explore_area', target: 5, locationId: 'teldrassil' })],
      });
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'explore_area', current: 0, target: 5 }],
        })),
      });

      // 目标限定 teldrassil，探索 elwynn 不计数
      await store.onCellExplored('elwynn');
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(0);

      // 探索 teldrassil 计数
      await store.onCellExplored('teldrassil');
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(1);
    });

    it('onCellExplored 完成进度：status → completed + emit QUEST_COMPLETED + 发奖', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, spy);

      const def = makeDefinition({
        id: 'q1',
        type: 'explore',
        xpReward: 90,
        goldReward: 40,
        objectives: [makeExploreObjective({ key: 'explore_area', target: 5 })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'explore_area', current: 4, target: 5 }],
        })),
      });

      await store.onCellExplored('teldrassil');

      const inst = store.getQuestInstance('q1');
      expect(inst!.status).toBe('completed');
      expect(inst!.completedAt).toBeDefined();
      expect(spy).toHaveBeenCalledWith({ questId: 'q1', questTitle: def.title });
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(90);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(40);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'quest',
        message: expect.stringContaining('完成了任务'),
      }));
    });

    it('onCellExplored 忽略非 in_progress 任务', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          type: 'explore',
          objectives: [makeExploreObjective({ key: 'explore_area', target: 5 })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          status: 'completed',
          progress: [{ objectiveKey: 'explore_area', current: 5, target: 5 }],
        })),
      });

      await store.onCellExplored('teldrassil');

      // 任务已 completed，不影响（状态不变）
      expect(store.getQuestInstance('q1')!.status).toBe('completed');
      expect(questDbService.saveQuestInstance).not.toHaveBeenCalled();
    });

    it('onCellExplored 空实例 Map 时安全执行无副作用', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      await expect(store.onCellExplored('teldrassil')).resolves.toBeUndefined();
      expect(questDbService.saveQuestInstance).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions: completeQuest --------------------
  describe('Actions: completeQuest', () => {
    it('手动完成：progress 全部达成时 emit QUEST_COMPLETED + 发奖', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, spy);

      const def = makeDefinition({ id: 'q1', xpReward: 200, goldReward: 100 });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          status: 'in_progress',
          progress: [{ objectiveKey: 'kill_goblin', current: 1, target: 1 }],
        })),
      });

      const result = await store.completeQuest('q1');

      expect(result).toBe(true);
      expect(store.getQuestInstance('q1')!.status).toBe('completed');
      expect(spy).toHaveBeenCalledWith({ questId: 'q1', questTitle: def.title });
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(200);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(100);
    });

    it('实例不存在时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1' })),
      });
      const result = await store.completeQuest('q1');
      expect(result).toBe(false);
    });

    it('状态非 in_progress 时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed' })),
      });
      const result = await store.completeQuest('q1');
      expect(result).toBe(false);
    });

    it('目标未全部达成时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1' })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          status: 'in_progress',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });
      const result = await store.completeQuest('q1');
      expect(result).toBe(false);
    });
  });

  // -------------------- Actions: claimReward --------------------
  describe('Actions: claimReward', () => {
    it('成功领取：status → turned_in + emit QUEST_REWARDED + 记录日志', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_REWARDED, spy);

      const def = makeDefinition({ id: 'q1', xpReward: 100, goldReward: 50 });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          status: 'completed',
          completedAt: 2000,
        })),
      });

      const result = await store.claimReward('q1');

      expect(result).toBe(true);
      expect(store.getQuestInstance('q1')!.status).toBe('turned_in');
      expect(spy).toHaveBeenCalledWith({ questId: 'q1', definition: def });
      expect(questDbService.saveQuestInstance).toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'quest',
        message: expect.stringContaining('提交了任务'),
      }));
    });

    it('状态非 completed 时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'in_progress' })),
      });
      const result = await store.claimReward('q1');
      expect(result).toBe(false);
    });

    it('任务定义不存在时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed' })),
      });
      const result = await store.claimReward('q1');
      expect(result).toBe(false);
    });
  });

  // -------------------- Actions: 落库失败不得宣称成功（P21-052） --------------------
  describe('Actions: 落库失败不得宣称成功（P21-052）', () => {
    it('acceptQuest：落库失败返回 false、回退内存实例、不 emit 也不写「接受了任务」', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_ACCEPTED, spy);
      vi.mocked(questDbService.saveQuestInstance).mockRejectedValueOnce(new Error('quota exceeded'));
      mocks.gameStore.currentCharacterId = 'char-1';
      const store = useQuestStore();
      store.$patch({ questDefinitions: defMap(makeDefinition({ id: 'q1', levelRequirement: 1 })) });

      const result = await store.acceptQuest('q1');

      expect(result).toBe(false);
      expect(store.getQuestInstance('q1')).toBeNull();
      expect(spy).not.toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('接受了任务') })
      );
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'quest', message: expect.stringContaining('接受任务未能保存') })
      );
    });

    it('acceptQuest：重新接取已放弃任务落库失败时回退为原 abandoned 实例（不是删除）', async () => {
      vi.mocked(questDbService.saveQuestInstance).mockRejectedValueOnce(new Error('write fail'));
      mocks.gameStore.currentCharacterId = 'char-1';
      const abandoned = makeInstance({ questId: 'q1', status: 'abandoned' });
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', levelRequirement: 1 })),
        questInstances: instMap(abandoned),
      });

      const result = await store.acceptQuest('q1');

      expect(result).toBe(false);
      expect(store.getQuestInstance('q1')?.status).toBe('abandoned');
    });

    it('claimReward：落库失败返回 false、状态回退 completed、不 emit QUEST_REWARDED', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_REWARDED, spy);
      vi.mocked(questDbService.saveQuestInstance).mockRejectedValueOnce(new Error('write fail'));
      mocks.gameStore.currentCharacterId = 'char-1';
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed', completedAt: 2000 })),
      });

      const result = await store.claimReward('q1');

      expect(result).toBe(false);
      expect(store.getQuestInstance('q1')!.status).toBe('completed');
      expect(spy).not.toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('提交了任务') })
      );
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('任务提交未能保存') })
      );
    });

    it('abandonQuest：落库失败返回 false、状态回退 in_progress、不写「放弃了任务」', async () => {
      vi.mocked(questDbService.saveQuestInstance).mockRejectedValueOnce(new Error('write fail'));
      mocks.gameStore.currentCharacterId = 'char-1';
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', title: '测试任务' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'in_progress' })),
      });

      const result = await store.abandonQuest('q1');

      expect(result).toBe(false);
      expect(store.getQuestInstance('q1')!.status).toBe('in_progress');
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('放弃了任务') })
      );
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('放弃任务未能保存') })
      );
    });
  });

  // -------------------- Actions: abandonQuest --------------------
  describe('Actions: abandonQuest', () => {
    it('成功放弃：status → abandoned + 记录日志（无 emit）', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, spy);

      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', title: '测试任务' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'in_progress' })),
      });

      const result = await store.abandonQuest('q1');

      expect(result).toBe(true);
      expect(store.getQuestInstance('q1')!.status).toBe('abandoned');
      expect(questDbService.saveQuestInstance).toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'quest',
        message: expect.stringContaining('放弃了任务'),
      }));
      // 放弃任务不触发 QUEST_COMPLETED 事件
      expect(spy).not.toHaveBeenCalled();
    });

    it('状态非 in_progress 时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed' })),
      });
      const result = await store.abandonQuest('q1');
      expect(result).toBe(false);
    });
  });

  // -------------------- Actions: 查询 --------------------
  describe('Actions: 查询', () => {
    it('getQuestDefinition 命中返回定义，未命中返回 null', () => {
      const store = useQuestStore();
      const def = makeDefinition({ id: 'q1' });
      store.$patch({ questDefinitions: defMap(def) });
      expect(store.getQuestDefinition('q1')).toEqual(def);
      expect(store.getQuestDefinition('nope')).toBeNull();
    });

    it('getQuestInstance 命中返回实例，未命中返回 null', () => {
      const store = useQuestStore();
      const inst = makeInstance({ questId: 'q1' });
      store.$patch({ questInstances: instMap(inst) });
      expect(store.getQuestInstance('q1')).toEqual(inst);
      expect(store.getQuestInstance('nope')).toBeNull();
    });

    it('isQuestAvailable: 可接取返回 true，不可接取返回 false', () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'ok', levelRequirement: 1 }),
          makeDefinition({ id: 'high', levelRequirement: 99 }),
        ),
      });
      // characterStore.level = 5
      expect(store.isQuestAvailable('ok')).toBe(true);
      expect(store.isQuestAvailable('high')).toBe(false);
      expect(store.isQuestAvailable('nope')).toBe(false);
    });

    it('getQuestsFromBoard 按 boardId 过滤定义', () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'q1', boardId: 'village' }),
          makeDefinition({ id: 'q2', boardId: 'village' }),
          makeDefinition({ id: 'q3', boardId: 'forest' }),
        ),
      });
      const result = store.getQuestsFromBoard('village');
      expect(result).toHaveLength(2);
      expect(result.map(d => d.id).sort()).toEqual(['q1', 'q2']);
    });

    it('getQuestsToTurnIn 返回 completed 且 boardId 匹配的定义', () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'q1', boardId: 'village' }),
          makeDefinition({ id: 'q2', boardId: 'forest' }),
          makeDefinition({ id: 'q3', boardId: 'village' }),
        ),
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'completed' }),
          makeInstance({ questId: 'q2', status: 'completed' }),
          makeInstance({ questId: 'q3', status: 'in_progress' }),
        ),
      });
      const result = store.getQuestsToTurnIn('village');
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('q1');
    });
  });

  // -------------------- Actions: 任务板操作 --------------------
  describe('Actions: 任务板操作', () => {
    it('acceptQuestFromBoard: boardId 匹配时接取成功', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', boardId: 'village', levelRequirement: 1 })),
      });
      const result = await store.acceptQuestFromBoard('village', 'q1');
      expect(result).toBe(true);
      expect(store.getQuestInstance('q1')).not.toBeNull();
    });

    it('acceptQuestFromBoard: boardId 不匹配时返回 false', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', boardId: 'village' })),
      });
      const result = await store.acceptQuestFromBoard('forest', 'q1');
      expect(result).toBe(false);
      expect(store.getQuestInstance('q1')).toBeNull();
    });

    it('turnInQuestToBoard: boardId 匹配时领取成功', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', boardId: 'village' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed', completedAt: 1 })),
      });
      const result = await store.turnInQuestToBoard('village', 'q1');
      expect(result).toBe(true);
      expect(store.getQuestInstance('q1')!.status).toBe('turned_in');
    });

    it('turnInQuestToBoard: boardId 不匹配时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questDefinitions: defMap(makeDefinition({ id: 'q1', boardId: 'village' })),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed', completedAt: 1 })),
      });
      const result = await store.turnInQuestToBoard('forest', 'q1');
      expect(result).toBe(false);
      expect(store.getQuestInstance('q1')!.status).toBe('completed');
    });
  });

  // -------------------- Actions: reset --------------------
  describe('Actions: reset', () => {
    // P15-522 行为变更：reset 原先调用 clearAllQuestInstances 清空整张 char_quests 表，
    // 会把其他角色的任务进度一并抹掉；现改为按 characterId 精确删除当前角色的实例，
    // 因此断言从"清全表"改为"只删当前角色 + 不得触碰全表清空"。
    it('reset 清空 questInstances 并只删除当前角色的任务数据', async () => {
      // Arrange
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(makeInstance({ questId: 'q1' })),
      });
      expect(store.questInstances.size).toBe(1);

      // Act
      await store.reset();

      // Assert：内存清空，DB 侧按 characterId 删除，全表清空不被调用
      expect(store.questInstances.size).toBe(0);
      expect(questDbService.deleteCharacterQuests).toHaveBeenCalledTimes(1);
      expect(questDbService.deleteCharacterQuests).toHaveBeenCalledWith('char-1');
      expect(questDbService.clearAllQuestInstances).not.toHaveBeenCalled();
    });

    it('reset 无当前角色时只清内存，不删任何角色的任务数据', async () => {
      // Arrange：gameStore 未登录且 characterStore 也取不到角色ID
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(makeInstance({ questId: 'q1' })),
      });
      mocks.characterStore.getCharacterId.mockReturnValue(null);

      // Act
      await store.reset();

      // Assert
      expect(store.questInstances.size).toBe(0);
      expect(questDbService.deleteCharacterQuests).not.toHaveBeenCalled();
      expect(questDbService.clearAllQuestInstances).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions: init --------------------
  describe('Actions: init', () => {
    it('init 从 characterStore 获取角色ID 并执行初始化', async () => {
      const def = makeDefinition();
      vi.mocked(questDbService.getAllQuestDefinitions).mockResolvedValueOnce([def]);
      vi.mocked(questDbService.getAllQuestInstances).mockResolvedValueOnce([]);

      const store = useQuestStore();
      // P3-153：currentCharacterId 为 gameStore 只读 computed，需在 init 前设置
      mocks.gameStore.currentCharacterId = 'char-1';
      await store.init();

      expect(mocks.gameStore.currentCharacterId).toBe('char-1');
      expect(store.definitionList).toEqual([def]);
    });

    it('init 无角色ID时不执行初始化', async () => {
      mocks.characterStore.getCharacterId.mockReturnValueOnce(null);
      const store = useQuestStore();
      await store.init();
      expect(mocks.gameStore.currentCharacterId).toBeNull();
      expect(questDbService.getAllQuestDefinitions).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions: acceptQuest - collect 初始进度 --------------------
  describe('Actions: acceptQuest - collect 初始进度扫描', () => {
    it('接取 collect 任务时根据背包已有数量设置初始进度', async () => {
      // Arrange：背包中已有 item_herb x 3
      mocks.inventoryStore.inventory = [{ itemId: 'item_herb', count: 3 }];
      const def = makeDefinition({
        id: 'q-collect',
        type: 'collect',
        objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
      });

      // Act
      const result = await store.acceptQuest('q-collect');

      // Assert
      expect(result).toBe(true);
      const inst = store.getQuestInstance('q-collect');
      expect(inst!.progress).toEqual([
        { objectiveKey: 'collect_herb', current: 3, target: 5 },
      ]);
    });

    it('背包已有数量超过 target 时，初始进度上限为 target', async () => {
      // Arrange：背包已有 10 个，target=5
      mocks.inventoryStore.inventory = [{ itemId: 'item_herb', count: 10 }];
      const def = makeDefinition({
        id: 'q-collect-2',
        type: 'collect',
        objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
      });

      // Act
      await store.acceptQuest('q-collect-2');

      // Assert：Math.min(10, 5) = 5
      const inst = store.getQuestInstance('q-collect-2');
      expect(inst!.progress[0].current).toBe(5);
    });

    it('接取含多目标的任务时，仅 collect 类型目标应用初始进度', async () => {
      // Arrange：背包有 item_herb x 2
      mocks.inventoryStore.inventory = [{ itemId: 'item_herb', count: 2 }];
      const def = makeDefinition({
        id: 'q-mixed',
        type: 'kill',
        objectives: [
          makeKillObjective({ key: 'kill_goblin', target: 3, enemyId: 'goblin' }),
          makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' }),
        ],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
      });

      // Act
      await store.acceptQuest('q-mixed');

      // Assert：kill 目标 current=0，collect 目标 current=2
      const inst = store.getQuestInstance('q-mixed');
      expect(inst!.progress).toEqual([
        { objectiveKey: 'kill_goblin', current: 0, target: 3 },
        { objectiveKey: 'collect_herb', current: 2, target: 5 },
      ]);
    });

    it('接取纯 kill 类型任务时不触发 collect 初始进度扫描', async () => {
      // Arrange：背包有 item_herb，但任务为纯 kill 类型
      mocks.inventoryStore.inventory = [{ itemId: 'item_herb', count: 5 }];
      const def = makeDefinition({
        id: 'q-kill-only',
        type: 'kill',
        objectives: [makeKillObjective({ key: 'kill_goblin', target: 3, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
      });

      // Act
      await store.acceptQuest('q-kill-only');

      // Assert：kill 目标 current=0（未应用 collect 扫描）
      const inst = store.getQuestInstance('q-kill-only');
      expect(inst!.progress).toEqual([
        { objectiveKey: 'kill_goblin', current: 0, target: 3 },
      ]);
    });

    it('背包为空时 collect 目标初始进度为 0', async () => {
      // Arrange：背包为空（beforeEach 已重置）
      const def = makeDefinition({
        id: 'q-collect-empty',
        type: 'collect',
        objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
      });

      // Act
      await store.acceptQuest('q-collect-empty');

      // Assert
      const inst = store.getQuestInstance('q-collect-empty');
      expect(inst!.progress[0].current).toBe(0);
    });
  });

  // -------------------- Actions: 奖励发放 - 背包满提示 --------------------
  describe('Actions: 奖励发放 - 背包满提示', () => {
    it('任务奖励物品因背包满未完全发放时显示警告 toast', async () => {
      // Arrange：addItem 返回 1（小于 item.count=2），模拟背包未完全发放
      mocks.inventoryStore.addItem.mockReturnValueOnce(1);
      const def = makeDefinition({
        id: 'q-reward',
        xpReward: 0,
        goldReward: 0,
        itemRewards: [{ itemId: 'item_potion', count: 2 }],
        objectives: [makeKillObjective({ target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q-reward',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await store.onEnemyKilled('goblin');

      // Assert：触发任务完成时发放奖励，背包满显示 toast
      expect(mocks.inventoryStore.addItem).toHaveBeenCalledWith('item_potion', 2);
      expect(mocks.toast.show).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('1/2'),
        type: 'warning',
        duration: 3000,
      }));
    });

    it('奖励物品全部发放时不显示 toast', async () => {
      // Arrange：addItem 返回 2（等于 item.count），全部发放
      mocks.inventoryStore.addItem.mockReturnValueOnce(2);
      const def = makeDefinition({
        id: 'q-reward-full',
        xpReward: 0,
        goldReward: 0,
        itemRewards: [{ itemId: 'item_potion', count: 2 }],
        objectives: [makeKillObjective({ target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q-reward-full',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await store.onEnemyKilled('goblin');

      // Assert：全部发放，不显示 toast
      expect(mocks.toast.show).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions: 奖励发放 - 单项失败不中断（P15-510） --------------------
  describe('Actions: 奖励发放 - 单项失败不中断（P15-510）', () => {
    it('经验发放抛错时金币与物品仍照常发放并上报', async () => {
      // Arrange：gainExp 抛错，金币与物品应不受影响继续发放
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      mocks.characterStore.gainExp.mockRejectedValueOnce(new Error('exp 持久化失败'));
      mocks.inventoryStore.addItem.mockReturnValueOnce(2);
      const def = makeDefinition({
        id: 'q-p510',
        xpReward: 100,
        goldReward: 50,
        itemRewards: [{ itemId: 'item_potion', count: 2 }],
        objectives: [makeKillObjective({ target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q-p510',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await store.onEnemyKilled('goblin');

      // Assert：金币与物品发放未被中断，且异常已上报，任务仍置 completed
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(100);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(50);
      expect(mocks.inventoryStore.addItem).toHaveBeenCalledWith('item_potion', 2);
      expect(reportSpy).toHaveBeenCalled();
      expect(store.getQuestInstance('q-p510')!.status).toBe('completed');
    });

    it('经验未确认落库（返回 false 而非抛错）同样记为未到账且不中断金币', async () => {
      // P21-028：gainExp 内部的 persistCharacter 自带 catch，写库失败只回传 false。
      // 领奖侧若只看异常，就会把"没落库的经验"报成已到账。
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      mocks.characterStore.gainExp.mockResolvedValueOnce(false);
      const def = makeDefinition({
        id: 'q-p21-028',
        xpReward: 100,
        goldReward: 50,
        objectives: [makeKillObjective({ target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q-p21-028',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await store.onEnemyKilled('goblin');

      // Assert：经验被识破为未到账并上报，金币照常发放
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(100);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(50);
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'manual', expect.objectContaining({
        context: '任务奖励经验发放失败（exp=100）',
      }));
      reportSpy.mockRestore();
    });

    it('单个物品发放抛错时其余物品仍照常发放并上报', async () => {
      // Arrange：第一个物品 addItem 抛错，第二个应继续发放
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      mocks.inventoryStore.addItem
        .mockImplementationOnce(() => {
          throw new Error('背包写入失败');
        })
        .mockReturnValueOnce(3);
      const def = makeDefinition({
        id: 'q-p510-item',
        xpReward: 0,
        goldReward: 0,
        itemRewards: [
          { itemId: 'item_a', count: 1 },
          { itemId: 'item_b', count: 3 },
        ],
        objectives: [makeKillObjective({ target: 1, enemyId: 'goblin' })],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q-p510-item',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await store.onEnemyKilled('goblin');

      // Assert：两项物品均尝试发放，异常项已上报
      expect(mocks.inventoryStore.addItem).toHaveBeenCalledWith('item_a', 1);
      expect(mocks.inventoryStore.addItem).toHaveBeenCalledWith('item_b', 3);
      expect(reportSpy).toHaveBeenCalled();
    });
  });

  // -------------------- Actions: 边界分支补充 --------------------
  describe('Actions: 边界分支补充', () => {
    it('completeQuest：任务定义不存在时返回 false', async () => {
      const store = useQuestStore();
      store.$patch({
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'in_progress' })),
      });
      // questDefinitions 为空，definition 不存在
      const result = await store.completeQuest('q1');
      expect(result).toBe(false);
    });

    it('claimReward：无奖励（xp=0, gold=0）时日志不含奖励文本', async () => {
      const def = makeDefinition({ id: 'q1', xpReward: 0, goldReward: 0 });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed', completedAt: 1 })),
      });
      await store.claimReward('q1');
      const call = mocks.logStore.addLogEntry.mock.calls[0][0];
      expect(call.message).toBe('提交了任务：测试任务');
      expect(call.message).not.toContain('获得奖励');
    });

    it('claimReward：仅有经验奖励时日志包含经验', async () => {
      const def = makeDefinition({ id: 'q1', xpReward: 100, goldReward: 0 });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed', completedAt: 1 })),
      });
      await store.claimReward('q1');
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('100 经验'),
      }));
    });

    it('claimReward：仅有金币奖励时日志包含金币', async () => {
      const def = makeDefinition({ id: 'q1', xpReward: 0, goldReward: 50 });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'completed', completedAt: 1 })),
      });
      await store.claimReward('q1');
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('50 金币'),
      }));
    });

    it('abandonQuest：任务定义不存在时仍返回 true 但不记录日志', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questInstances: instMap(makeInstance({ questId: 'q1', status: 'in_progress' })),
      });
      // questDefinitions 为空，definition 不存在
      const result = await store.abandonQuest('q1');
      expect(result).toBe(true);
      expect(store.getQuestInstance('q1')!.status).toBe('abandoned');
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalled();
    });
  });

  // -------------------- P15 缺陷回归：500 / 501 / 503 / 504 --------------------
  describe('P15 缺陷回归', () => {
    it('P15-500 完成状态落库失败：不发奖、不发完成事件并回滚内存态', async () => {
      // Arrange：完成时的持久化写入抛错
      const completedSpy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, completedSpy);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      vi.mocked(questDbService.saveQuestInstance).mockRejectedValueOnce(new Error('DB 写入失败'));
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await store.onEnemyKilled('goblin');

      // Assert：内存态回滚为完成前，奖励与完成事件均未发生
      const inst = store.getQuestInstance('q1')!;
      expect(inst.status).toBe('in_progress');
      expect(inst.progress[0].current).toBe(0);
      expect(mocks.characterStore.gainExp).not.toHaveBeenCalled();
      expect(mocks.characterStore.gainGold).not.toHaveBeenCalled();
      expect(completedSpy).not.toHaveBeenCalled();
      expect(reportSpy).toHaveBeenCalled();
      reportSpy.mockRestore();
    });

    it('P15-501 并发击杀同一目标：任务只完成一次且奖励只发一次', async () => {
      // Arrange：单目标任务，两个并发击杀事件同时上报同一敌人
      const completedSpy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, completedSpy);
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
        })),
      });

      // Act
      await Promise.all([store.onEnemyKilled('goblin'), store.onEnemyKilled('goblin')]);

      // Assert
      expect(store.getQuestInstance('q1')!.status).toBe('completed');
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(1);
      expect(completedSpy).toHaveBeenCalledTimes(1);
      expect(mocks.characterStore.gainExp).toHaveBeenCalledTimes(1);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledTimes(1);
    });

    it('P15-501 并发击杀不同目标：两条进度均累加且只发一次奖', async () => {
      // Arrange：双目标任务，两个并发击杀分别命中不同目标
      const completedSpy = vi.fn();
      eventBus.on(GameEvents.QUEST_COMPLETED, completedSpy);
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [
            makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' }),
            makeKillObjective({ key: 'kill_wolf', target: 1, enemyId: 'wolf' }),
          ],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [
            { objectiveKey: 'kill_goblin', current: 0, target: 1 },
            { objectiveKey: 'kill_wolf', current: 0, target: 1 },
          ],
        })),
      });

      // Act
      await Promise.all([store.onEnemyKilled('goblin'), store.onEnemyKilled('wolf')]);

      // Assert：进度不丢失（旧实现各自基于旧快照写入，后写覆盖前写）
      const inst = store.getQuestInstance('q1')!;
      expect(inst.progress).toEqual([
        { objectiveKey: 'kill_goblin', current: 1, target: 1 },
        { objectiveKey: 'kill_wolf', current: 1, target: 1 },
      ]);
      expect(inst.status).toBe('completed');
      expect(completedSpy).toHaveBeenCalledTimes(1);
    });

    it('P15-503 接取即满的 collect 任务：接取后直接进入 completed 并发奖', async () => {
      // Arrange：背包已有 5 株草药，任务目标 5 株
      const acceptedSpy = vi.fn();
      const completedSpy = vi.fn();
      eventBus.on(GameEvents.QUEST_ACCEPTED, acceptedSpy);
      eventBus.on(GameEvents.QUEST_COMPLETED, completedSpy);
      mocks.inventoryStore.inventory = [{ itemId: 'item_herb', count: 5 }];
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q-full',
          type: 'collect',
          xpReward: 80,
          goldReward: 30,
          objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
        })),
      });

      // Act
      const result = await store.acceptQuest('q-full');

      // Assert：无需再等待事件或手动 completeQuest
      expect(result).toBe(true);
      expect(store.getQuestInstance('q-full')!.status).toBe('completed');
      expect(acceptedSpy).toHaveBeenCalledTimes(1);
      expect(completedSpy).toHaveBeenCalledTimes(1);
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(80);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(30);
    });

    it('P15-504 collect 任务完成时扣除目标物品，重接后不再白拿奖励', async () => {
      // Arrange：背包刚好满足目标；扣除时同步清空背包（模拟 removeItem 真实效果）
      mocks.inventoryStore.inventory = [{ itemId: 'item_herb', count: 5 }];
      mocks.inventoryStore.removeItem.mockImplementationOnce(() => {
        mocks.inventoryStore.inventory = [];
        return 5;
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q-consume',
          type: 'collect',
          xpReward: 80,
          goldReward: 30,
          objectives: [makeCollectObjective({ key: 'collect_herb', target: 5, itemId: 'item_herb' })],
        })),
      });

      // Act：接取即满 → 自动完成并发奖（同时交付扣除 5 株草药）
      await store.acceptQuest('q-consume');

      // Assert：目标物品被扣除，奖励发放一次
      expect(mocks.inventoryStore.removeItem).toHaveBeenCalledWith('item_herb', 5);
      expect(store.getQuestInstance('q-consume')!.status).toBe('completed');
      expect(mocks.characterStore.gainExp).toHaveBeenCalledTimes(1);

      // Act：模拟"放弃 → 重接"的刷取路径（此时背包已无目标物品）
      store.$patch({
        questInstances: instMap(makeInstance({
          questId: 'q-consume',
          status: 'abandoned',
          progress: [{ objectiveKey: 'collect_herb', current: 5, target: 5 }],
        })),
      });
      await store.acceptQuest('q-consume');

      // Assert：重接进度归零、任务停留在 in_progress，不会再白拿一次奖励
      const again = store.getQuestInstance('q-consume')!;
      expect(again.status).toBe('in_progress');
      expect(again.progress[0].current).toBe(0);
      expect(mocks.characterStore.gainExp).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- P15-520：任务定义变更后的进度归一化 --------------------
  describe('P15-520：进度条目归一化落库', () => {
    it('completeQuest：定义新增 objective 时先补建条目再判完成，未完成即拒绝且补建落库', async () => {
      // Arrange：定义含两个目标，旧实例只有已达成那一条的进度条目
      //（原实现里 every 会跳过缺失条目，把任务直接判为完成并发奖）
      const def = makeDefinition({
        id: 'q1',
        objectives: [
          makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' }),
          makeCollectObjective({ key: 'collect_herb', target: 2, itemId: 'item_herb' }),
        ],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 1, target: 1 }],
        })),
      });

      // Act
      const result = await store.completeQuest('q1');

      // Assert：缺失条目以 current=0 补建后参与判定 → 拒绝完成、不发奖
      expect(result).toBe(false);
      const inst = store.getQuestInstance('q1')!;
      expect(inst.status).toBe('in_progress');
      expect(inst.progress).toEqual([
        { objectiveKey: 'kill_goblin', current: 1, target: 1 },
        { objectiveKey: 'collect_herb', current: 0, target: 2 },
      ]);
      expect(mocks.characterStore.gainExp).not.toHaveBeenCalled();
      // Assert：归一化结果已落库，而非只改内存
      const savedInstances = vi.mocked(questDbService.saveQuestInstance).mock.calls.map(c => c[0]);
      expect(savedInstances.some(i => i.progress.length === 2)).toBe(true);
    });

    it('事件不匹配时补建结果不再随 null 丢弃：仍归一化并落库', async () => {
      // Arrange：击杀 + 探索双目标任务，旧实例缺 explore_area 条目
      const def = makeDefinition({
        id: 'q1',
        objectives: [
          makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' }),
          makeExploreObjective({ key: 'explore_area', target: 5 }),
        ],
      });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 1, target: 1 }],
        })),
      });

      // Act：采集事件与本任务无关（checkQuestProgress 返回 null）
      await store.onItemCollected('item_other', 1);

      // Assert：无进度变化也要把缺失条目补建并写库
      expect(store.getQuestInstance('q1')!.progress).toEqual([
        { objectiveKey: 'kill_goblin', current: 1, target: 1 },
        { objectiveKey: 'explore_area', current: 0, target: 5 },
      ]);
      expect(questDbService.saveQuestInstance).toHaveBeenCalledWith(
        expect.objectContaining({ questId: 'q1' }),
        'char-1',
      );
    });

    it('进度条目与定义一致时不产生冗余写入', async () => {
      // Arrange：实例进度与定义完全一致
      const def = makeDefinition({ id: 'q1' });
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(def),
        questInstances: instMap(makeInstance({ questId: 'q1' })),
      });

      // Act：无关事件
      await store.onItemCollected('item_other', 1);

      // Assert：归一化无变化 → 不写库（normalizeQuestProgress 返回原数组引用）
      expect(questDbService.saveQuestInstance).not.toHaveBeenCalled();
    });
  });

  // -------------------- P15-521：无角色时的持久化上报 --------------------
  describe('P15-521：_persistInstance 无当前角色补上报', () => {
    it('无当前角色：进度只在内存前进但落库被跳过，并上报（同一 Store 内去重一次）', async () => {
      // Arrange：gameStore 未登录且 characterStore 取不到角色ID
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = null;
      mocks.characterStore.getCharacterId.mockReturnValue(null);
      //（target 取 5：两次击杀只推进进度、不触发完成链，聚焦持久化上报本身）
      store.$patch({
        questDefinitions: defMap(makeDefinition({
          id: 'q1',
          objectives: [makeKillObjective({ key: 'kill_goblin', target: 5, enemyId: 'goblin' })],
        })),
        questInstances: instMap(makeInstance({
          questId: 'q1',
          progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 5 }],
        })),
      });
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act：两次击杀各触发一次持久化
      await store.onEnemyKilled('goblin');
      await store.onEnemyKilled('goblin');

      // Assert：内存进度前进但完全不落库，且高频路径只上报一次
      expect(store.getQuestInstance('q1')!.progress[0].current).toBe(2);
      expect(questDbService.saveQuestInstance).not.toHaveBeenCalled();
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect((reportSpy.mock.calls[0][0] as Error).message).toBe('任务状态未持久化：无当前角色');
      expect(reportSpy.mock.calls[0][1]).toBe('manual');
      expect((reportSpy.mock.calls[0][2] as Record<string, unknown>).questId).toBe('q1');
      reportSpy.mockRestore();
    });
  });

  // -------------------- P17-015：任务板清空 → 解锁下一等级段区域 --------------------
  describe('P17-015：任务板清空触发区域解锁', () => {
    it('任务板最后一个任务完成时调用 mapStore.unlockNextTierZones(boardId)', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      // 板 'village' 上两个任务：q1 已完成，q2 本次完成 → 板清空
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'q1', boardId: 'village' }),
          makeDefinition({
            id: 'q2',
            boardId: 'village',
            objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
          })
        ),
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'completed' }),
          makeInstance({
            questId: 'q2',
            progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
          })
        ),
      });

      await store.onEnemyKilled('goblin');

      expect(store.getQuestInstance('q2')!.status).toBe('completed');
      expect(mocks.mapStore.unlockNextTierZones).toHaveBeenCalledWith('village');
    });

    it('任务板仍有未完成任务时不解锁', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      // 板 'village' 上两个任务：q1 需击杀 3 只（本次只杀 1 只，仍 in_progress），
      // q2 本次完成 → 板未清空
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({
            id: 'q1',
            boardId: 'village',
            objectives: [makeKillObjective({ key: 'kill_goblin', target: 3, enemyId: 'goblin' })],
          }),
          makeDefinition({
            id: 'q2',
            boardId: 'village',
            objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
          })
        ),
        questInstances: instMap(
          makeInstance({
            questId: 'q1',
            progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 3 }],
          }),
          makeInstance({
            questId: 'q2',
            progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
          })
        ),
      });

      await store.onEnemyKilled('goblin');

      expect(store.getQuestInstance('q2')!.status).toBe('completed');
      expect(store.getQuestInstance('q1')!.status).toBe('in_progress');
      expect(mocks.mapStore.unlockNextTierZones).not.toHaveBeenCalled();
    });

    it('已提交（turned_in）的任务计入清空判定', async () => {
      const store = useQuestStore();
      mocks.gameStore.currentCharacterId = 'char-1';
      store.$patch({
        questDefinitions: defMap(
          makeDefinition({ id: 'q1', boardId: 'village' }),
          makeDefinition({
            id: 'q2',
            boardId: 'village',
            objectives: [makeKillObjective({ key: 'kill_goblin', target: 1, enemyId: 'goblin' })],
          })
        ),
        questInstances: instMap(
          makeInstance({ questId: 'q1', status: 'turned_in' }),
          makeInstance({
            questId: 'q2',
            progress: [{ objectiveKey: 'kill_goblin', current: 0, target: 1 }],
          })
        ),
      });

      await store.onEnemyKilled('goblin');

      expect(mocks.mapStore.unlockNextTierZones).toHaveBeenCalledWith('village');
    });
  });
});
