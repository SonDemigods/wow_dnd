/**
 * @fileoverview 任务模块 —— 状态管理（Pinia Store）
 *
 * Store 是任务数据的**唯一持有者**，所有响应式状态集中管理。
 *
 * ## 架构分层与数据流
 *
 *   外部事件（战斗/收集）
 *        │
 *        ▼
 *   ┌─────────────┐
 *   │  Store Action │  编排层：接收外部事件，调用 service 纯函数，更新状态，触发持久化
 *   └──────┬──────┘
 *          │
 *     ┌────┴────┐
 *     ▼         ▼
 *   service    db.ts
 *   (纯计算)   (持久化)
 *     │         │
 *     └────┬────┘
 *          ▼
 *   ┌─────────────┐
 *   │   状态更新    │  更新 questInstances / questDefinitions（响应式）
 *   └──────┬──────┘
 *          ▼
 *   ┌─────────────┐
 *   │  通知/日志   │  eventBus.emit() → UI 刷新；useLogStore() → 冒险日志
 *   └─────────────┘
 *
 * ## 关键设计决策
 *
 * 1. **奖励在完成时自动发放**：
 *    _handleQuestCompletion() 在标记 completed 的同时调用 _grantQuestRewards()，
 *    claimReward() 仅做状态转换（completed → turned_in），不重复发奖。
 *
 * 2. **Progress 检查与完成逻辑分离**：
 *    _processQuestProgress() 负责"进度计算 + 是否完成判定"，
 *    _handleQuestCompletion() 负责"完成后的收尾"（发奖/通知/日志），
 *    两者独立，便于 completeQuest（手动完成）复用 _handleQuestCompletion。
 *
 * 3. **Map 作为核心数据结构**：
 *    questDefinitions / questInstances 使用 Map<string, T> 存储，查询 O(1)。
 *    每次更新都创建新的 Map 实例以触发 Vue 响应式更新。
 *
 * P3 BIZ-8 审计决策（2026-07-31）：
 *   QUEST_ACCEPTED / QUEST_REWARDED 事件载荷包含完整 QuestDefinition 对象。
 *   - 消费者清单：audio/service.ts 监听但仅 playSfx，不读 data
 *   - 保留原因：测试中存在断言 definition 字段的用例（test/quest/store.test.ts 等），
 *     且未来 UI 组件（如任务奖励弹窗）可能需要立即展示任务标题/奖励信息
 *   P17-029（2026-11-05）：QUEST_COMPLETED 已按"最小信号"口径瘦身（{ questId, questTitle }），
 *   不再携带完整定义对象；ACCEPTED / REWARDED 维持本决策不变。
 *
 * @module quest/store
 */

import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';
import type { QuestDefinition, QuestInstance } from './types';
import { questDbService } from './db';
import { errorReporter } from '@/utils/errorReport';
import { eventBus, GameEvents } from '@/modules/bus';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
import { useCharacterStore } from '@/modules/character';
// P17-028：Store 层不再静态引用 composables/useToast（跨层值依赖），
// 改用类型导入 + 回调注入（ARCH-2 模式，由应用装配点 main.ts 注入）
import type { ToastOptions } from '@/composables/useToast';
import { useGameStore } from '@/modules/game';
import {
  checkQuestProgress,
  normalizeQuestProgress,
  calculateQuestRewards,
  canAcceptQuest,
  generateQuestInstance,
  getDefaultQuests,
  isBoardCleared
} from './service';
import { useMapStore } from '@/modules/map';

/**
 * 背包操作回调类型（ARCH-2 修复：回调注入替代 quest → inventory 静态依赖）
 *
 * quest 模块在 acceptQuest（查询 collect 任务初始进度）和 _grantQuestRewards（发放物品奖励）
 * 时需要访问背包数据，原直接 import useInventoryStore 形成循环依赖。
 * 通过回调注入切断依赖，由 GameBootstrap 在初始化时注入 inventoryStore 的对应方法。
 */
type GetInventoryItemCountCallback = (itemId: string) => number;
type AddItemToInventoryCallback = (itemId: string, quantity: number) => number;
/** P15-504：任务交付扣除 collect 目标物品的回调（走 inventory.removeItem，不受 quest kind 禁丢门禁影响） */
type RemoveItemFromInventoryCallback = (itemId: string, quantity: number) => number;
/**
 * P17-016：宠物解锁回调（完成带 petUnlocks 奖励的任务时调用，由 GameBootstrap 注入 petStore.unlockPet）
 *
 * P21-009：返回「是否真的解锁」。任务板按区域开放给全职业，而单条奖励可混装两职业的
 * 宠物（`config_quests.ts` 的 `['felhunter','cat']` / `['boar','succubus']`），注入方会
 * 按角色职业拒绝非本职业条目；调用方据此决定是否播「新的宠物加入了你的队伍！」。
 */
type UnlockPetCallback = (petType: string) => boolean;

/**
 * 背包操作回调引用（模块级单例）
 *
 * 由 GameBootstrap.initialize 调用 setQuestExternalCallbacks 注入，
 * quest/store 内部 acceptQuest / _grantQuestRewards 通过此回调访问背包。
 *
 * 设计权衡同 inventory/store.ts 的 onItemCollectedCallback：
 * - 同步语义优于 EventBus 异步触发
 * - 回调注入消除 quest → inventory 静态依赖（循环依赖）
 */
let getInventoryItemCountCallback: GetInventoryItemCountCallback | null = null;
let addItemToInventoryCallback: AddItemToInventoryCallback | null = null;
let removeItemFromInventoryCallback: RemoveItemFromInventoryCallback | null = null;
let unlockPetCallback: UnlockPetCallback | null = null;

/**
 * 设置 quest 模块的外部回调（供 GameBootstrap 在初始化时调用）
 *
 * @param callbacks - 外部回调集合，传 null 表示清除
 *   P15-504：`removeItemFromInventory` 为可选回调，供任务交付扣除 collect 目标物品；
 *   未注入时跳过扣除并通过 errorReporter 上报（兼容旧调用方）
 */
export function setQuestExternalCallbacks(callbacks: {
  getInventoryItemCount: GetInventoryItemCountCallback;
  addItemToInventory: AddItemToInventoryCallback;
  removeItemFromInventory?: RemoveItemFromInventoryCallback;
  unlockPet?: UnlockPetCallback;
} | null): void {
  getInventoryItemCountCallback = callbacks?.getInventoryItemCount ?? null;
  addItemToInventoryCallback = callbacks?.addItemToInventory ?? null;
  removeItemFromInventoryCallback = callbacks?.removeItemFromInventory ?? null;
  unlockPetCallback = callbacks?.unlockPet ?? null;
}

/**
 * 清除 quest 模块的外部回调（供 GameBootstrap.dispose 调用，避免回调泄漏）
 * P9-052 修复：提供 clear/reset 回调方法，避免模块级回调变量在测试中互相污染
 */
export function clearQuestExternalCallbacks(): void {
  getInventoryItemCountCallback = null;
  addItemToInventoryCallback = null;
  removeItemFromInventoryCallback = null;
  unlockPetCallback = null;
}

/** Store 层 toast 回调（P17-028：由应用装配点 main.ts 注入） */
let storeToast: ((options: ToastOptions) => void) | null = null;

/** 注入 Store 层 toast 回调（应用装配点调用，传 null 清除） */
export function setQuestStoreToast(show: ((options: ToastOptions) => void) | null): void {
  storeToast = show;
}

/**
 * 任务奖励发放结果摘要（P15-510）
 *
 * 用于向上层反馈哪些奖励项因异常未能发放，便于日志与后续补偿。
 */
export interface QuestRewardGrantResult {
  /** 经验是否成功发放（未配置经验奖励时视为 true） */
  expGranted: boolean;
  /** 金币是否成功发放（未配置金币奖励时视为 true） */
  goldGranted: boolean;
  /** 未完整发放的物品奖励清单（背包未满但发放异常，或回调未注入） */
  failedItems: Array<{ itemId: string; expected: number; added: number }>;
  /** 是否所有已配置的奖励项均成功发放 */
  allSucceeded: boolean;
}

/**
 * 任务状态存储
 *
 * 使用 Pinia Composition API（defineStore + setup 函数）实现。
 * 导出为组合函数 useQuestStore，在组件中通过 useQuestStore() 获取实例。
 */
export const useQuestStore = defineStore('quest', () => {

  // ==================== 响应式状态 ====================

  /**
   * 任务定义缓存
   *
   * key: questId（如 "teldrassil_defense"）
   * 在 initialize() 时从 config_quests 表一次性加载，
   * 全局共享（所有角色看到同一份任务定义）。
   *
   * P3-144 修复：改用 shallowRef。更新模式为整体替换，无原地 mutate，避免深度响应式追踪开销。
   */
  const questDefinitions = shallowRef<Map<string, QuestDefinition>>(new Map());

  /**
   * 任务实例缓存
   *
   * key: questId
   * 在 initialize() 时从 char_quests 表按当前角色加载，
   * 每个角色独立（切换角色时重新加载）。
   *
   * P3-144 修复：同 questDefinitions，改用 shallowRef。
   */
  const questInstances = shallowRef<Map<string, QuestInstance>>(new Map());

  /**
   * 当前选中的角色ID（P3-153 扩展：收敛到 GameStore 只读 computed 代理）
   */
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);

  // ==================== 计算属性 ====================

  /** 所有任务实例的数组视图（便于 filter/map 操作） */
  const instanceList = computed<QuestInstance[]>(() =>
    Array.from(questInstances.value.values())
  );

  /** 所有任务定义的数组视图 */
  const definitionList = computed<QuestDefinition[]>(() =>
    Array.from(questDefinitions.value.values())
  );

  /** 进行中的任务（status === in_progress） */
  const activeQuests = computed<QuestInstance[]>(() =>
    instanceList.value.filter(i => i.status === 'in_progress')
  );

  /** 已完成待提交的任务（status === completed） */
  const completedQuests = computed<QuestInstance[]>(() =>
    instanceList.value.filter(i => i.status === 'completed')
  );

  /** 进行中 + 已完成待提交的任务总数（用于菜单徽章） */
  const activeCount = computed(() => activeQuests.value.length + completedQuests.value.length);

  /** 已提交终态的任务（status === turned_in） */
  const turnedInQuests = computed<QuestInstance[]>(() =>
    instanceList.value.filter(i => i.status === 'turned_in')
  );

  /**
   * 当前可接取的任务定义
   *
   * 筛选条件：等级满足 + 不存在活跃实例（或上次已放弃）。
   * 由 canAcceptQuest() 纯函数计算。
   */
  const availableQuests = computed<QuestDefinition[]>(() => {
    const characterLevel = _getCharacterLevel();
    return definitionList.value.filter(def =>
      canAcceptQuest(def, characterLevel, instanceList.value)
    );
  });

  /**
   * 进行中任务的组合视图（定义 + 进度）
   *
   * 将 QuestDefinition 和 QuestInstance.progress 合并，
   * 便于 UI 层一次性获取任务标题、目标列表和当前进度。
   */
  const inProgressQuests = computed<(QuestDefinition & { progress: QuestInstance['progress'] })[]>(() => {
    const result: (QuestDefinition & { progress: QuestInstance['progress'] })[] = [];
    for (const instance of activeQuests.value) {
      const definition = questDefinitions.value.get(instance.questId);
      if (definition) {
        result.push({ ...definition, progress: instance.progress });
      }
    }
    return result;
  });

  // ==================== 私有辅助 ====================

  /**
   * 从 characterStore 获取当前角色等级
   *
   * characterStore 是 Pinia 全局单例，无需注入。
   * 没有角色时回退为 1（防止 canAcceptQuest 因 level=0 全部拒绝）。
   */
  function _getCharacterLevel(): number {
    return useCharacterStore().level || 1;
  }

  /**
   * 从 characterStore 获取当前角色ID
   *
   * @returns 角色ID，无角色时返回 null
   */
  function _getCharacterId(): string | null {
    return useCharacterStore().getCharacterId();
  }

  /**
   * P15-501：按角色ID 串行化进度更新的互斥链
   *
   * combat 侧用 `Promise.all` 并发上报多个击杀，多条进度链各自基于旧快照
   * （current=0）计算进度且不复核状态，导致单目标任务奖励双发、多目标丢进度。
   * 所有进度事件与完成操作都排入所属角色的 Promise 链，前一个 settle 后才执行下一个，
   * 链内一律重新从 questInstances 读取最新实例并复核 status。
   *
   * key: 角色ID（无角色时退化为固定 key，保证同一会话内仍串行）
   */
  const progressChains = new Map<string, Promise<unknown>>();

  /** 无角色ID 时的排队 key（保证无登录态下进度事件仍串行） */
  const ANONYMOUS_QUEUE_KEY = '__anonymous__';

  /**
   * 把任务排入指定角色的互斥链执行
   *
   * @param characterId - 角色ID（决定串行队列）
   * @param task - 链内执行的任务
   * @returns task 的结果（异常原样抛给调用方）
   */
  function _runExclusive<T>(characterId: string, task: () => Promise<T>): Promise<T> {
    const prev = progressChains.get(characterId) ?? Promise.resolve();
    const run = prev.then(() => task());
    // 链尾吞掉异常：仅用于排队；前序失败不应阻断后续任务，真实错误由 run 抛给调用方
    const tail = run.then(() => undefined, () => undefined);
    progressChains.set(characterId, tail);
    tail.then(() => {
      // 链已排空时清理，避免 Map 随角色切换无限增长
      if (progressChains.get(characterId) === tail) progressChains.delete(characterId);
    });
    return run;
  }

  /**
   * 获取当前角色对应的串行队列 key
   *
   * 仅用 gameStore 代理的 currentCharacterId（P3-153：当前角色的唯一权威来源），
   * 无登录态时统一退化为固定 key —— 仍在同一链上串行，不影响正确性。
   */
  function _queueKey(): string {
    return currentCharacterId.value || ANONYMOUS_QUEUE_KEY;
  }

  /**
   * P15-521：无当前角色的上报去重标记
   *
   * _persistInstance 由进度更新/完成/提交等高频路径调用，无角色属于会持续存在的异常，
   * 不去重会每次操作都刷一条上报。Store 实例重建（切换角色 / 测试重建 pinia）即重置。
   */
  let noCharacterReported = false;

  /**
   * 持久化单个任务实例到数据库
   *
   * 从 currentCharacterId 或 characterStore 获取角色ID，
   * 调用 questDbService.saveQuestInstance() 写入 char_quests 表。
   *
   * P3-151：补齐 try-catch + errorReporter 上报，参考 inventory/store.ts 的最佳实践。
   * P15-500：返回持久化成败供调用方做发奖门禁 —— 原实现吞掉写库异常永不抛错，
   * "先持久化失败则不发奖"的设计形同虚设（DB 仍 in_progress 而奖励已发 → 重载后再次发奖）。
   * P15-521：无角色ID 时补 errorReporter 上报（原先静默跳过）。
   *
   * @param instance - 需要持久化的任务实例
   * @returns 是否成功写入 DB（无角色ID 视为未持久化）
   */
  async function _persistInstance(instance: QuestInstance): Promise<boolean> {
    const cid = currentCharacterId.value || _getCharacterId();
    if (!cid) {
      // P15-521 修复：原先静默返回 false，任务状态只在内存里前进、DB 始终停在旧值，
      // 重载后进度回退且无人知晓。补中文上报（同一 Store 实例内去重一次）。
      if (!noCharacterReported) {
        noCharacterReported = true;
        errorReporter.report(new Error('任务状态未持久化：无当前角色'), 'manual', {
          context: '_persistInstance 无当前角色，已跳过写入（内存与 DB 状态可能不一致）',
          questId: instance.questId,
        });
      }
      return false;
    }
    try {
      await questDbService.saveQuestInstance(instance, cid);
      return true;
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: '任务实例持久化失败，UI 与 DB 状态可能不一致',
        characterId: cid,
        questId: instance.questId,
      });
      return false;
    }
  }

  /**
   * 更新内存中的任务实例并持久化
   *
   * 创建新 Map → set → 赋值给 ref 以触发 Vue 响应式更新，
   * 然后调用 _persistInstance 写入数据库。
   *
   * @param questId  - 任务ID
   * @param instance - 更新后的任务实例
   * @returns 是否成功持久化（P15-500：发奖前需确认此结果为 true）
   */
  async function _updateAndPersistInstance(questId: string, instance: QuestInstance): Promise<boolean> {
    // 创建新 Map 实例触发 ref 的响应式替换
    const newInstances = new Map(questInstances.value);
    newInstances.set(questId, instance);
    questInstances.value = newInstances;
    return await _persistInstance(instance);
  }

  /**
   * 回滚内存中的任务实例（不写库）
   *
   * P15-500：完成状态落库失败时，把内存态恢复到完成前，避免"内存已 completed + 奖励已发，
   * 但 DB 仍 in_progress"导致重载后再次发奖。
   *
   * @param questId  - 任务ID
   * @param instance - 需要恢复的实例（完成前状态）
   */
  function _restoreInstance(questId: string, instance: QuestInstance): void {
    const newInstances = new Map(questInstances.value);
    newInstances.set(questId, instance);
    questInstances.value = newInstances;
  }

  /**
   * 按当前任务定义归一化实例进度，有变化时同步内存并落库（P15-520）
   *
   * 归一化 = 过滤定义已删除的过期条目 + 补建定义新增的缺失条目（P7-019 / P10-005）。
   * 原实现只在 checkQuestProgress 内部补建，而事件不匹配时该函数返回 null、
   * 补建结果被整体丢弃，归一化永不落库；于是"定义新增 objective 后旧实例缺条目"
   * 会让 `every` 跳过缺失条目，把任务直接判为完成。
   *
   * 依赖 normalizeQuestProgress 的引用语义：无变化时返回入参原数组 → 不写库。
   *
   * @param instance   - 待归一化的任务实例
   * @param definition - 当前任务定义（目标清单的唯一权威来源）
   * @returns 归一化后的实例（无变化时为入参本身）
   */
  async function _normalizeAndPersistInstance(
    instance: QuestInstance,
    definition: QuestDefinition
  ): Promise<QuestInstance> {
    const normalized = normalizeQuestProgress(instance, definition);
    if (normalized === instance.progress) return instance;

    const normalizedInstance: QuestInstance = { ...instance, progress: normalized };
    // 写库失败不回滚内存：归一化只是条目结构对齐，不回写 DB 也不会产生错误完成判定
    await _updateAndPersistInstance(instance.questId, normalizedInstance);
    return normalizedInstance;
  }

  /**
   * 初始化任务定义
   *
   * 优先从 DB 加载已有数据，DB 为空时使用 getDefaultQuests() 写入默认模板。
   * 默认模板仅在首次启动或数据库被清空时生效。
   */
  async function _initDefaultQuestDefinitions(): Promise<void> {
    const existingDefs = await questDbService.getAllQuestDefinitions();
    if (existingDefs.length > 0) {
      // DB 中已有数据，直接加载
      const defMap = new Map<string, QuestDefinition>();
      existingDefs.forEach(def => defMap.set(def.id, def));
      questDefinitions.value = defMap;
      return;
    }

    // DB 中没有任务定义（首次启动或数据重置），写入默认模板
    const defaults = getDefaultQuests();
    const defMap = new Map<string, QuestDefinition>();
    for (const quest of defaults) {
      await questDbService.saveQuestDefinition(quest);
      defMap.set(quest.id, quest);
    }
    questDefinitions.value = defMap;
  }

  /**
   * 处理任务完成后的公共逻辑
   *
   * 执行以下步骤（按顺序）：
   * 1. 以最新实例复核状态（P15-501：并发进度链不得重复完成同一任务）
   * 2. 构建 updatedInstance（status → completed, completedAt → 当前时间）
   * 3. 更新内存 + 持久化（_updateAndPersistInstance），落库失败则回滚内存态并直接返回 null
   * 4. 扣除 collect 目标物品（P15-504）
   * 5. 发放奖励（_grantQuestRewards）
   * 6. 触发 QUEST_COMPLETED 事件
   * 7. 记录冒险日志
   *
   * 被 _processQuestProgress（自动完成）、completeQuest（手动完成）与
   * acceptQuest（接取即满）共用。
   *
   * P15-500：先持久化再发奖，且以 _persistInstance 的真实成败作为发奖门禁；
   * 落库失败时回滚内存态、不发放奖励并上报 errorReporter，
   * 杜绝"DB 仍 in_progress 而奖励已发 → 重载后再次发奖刷任务奖励"。
   *
   * @param questId    - 任务ID
   * @param instance   - 当前任务实例（进度已更新至完成状态）
   * @param definition - 任务定义（用于奖励计算和日志文本）
   * @returns 完成后的任务实例（status = completed）；持久化失败时返回 null
   */
  async function _handleQuestCompletion(
    questId: string,
    instance: QuestInstance,
    definition: QuestDefinition
  ): Promise<QuestInstance | null> {
    // P15-501：以 Map 中的最新实例复核状态，非 in_progress 说明已被其他进度链完成
    const latest = questInstances.value.get(questId);
    if (latest && latest.status !== 'in_progress') return latest;

    // P21-051：交付可行性预检 —— collect 进度是「累计收集」语义（P13-006），物品被吃掉 /
    // 卖掉都不回退进度，故"目标已全部达成"不等于"背包里还付得出交付物"。
    // 修复前扣除不足只 errorReporter，任务照常 completed 并发奖 → 白拿奖励（P15-504 闸门失效）。
    // 门禁必须落在 status 落库**之前**：completed 一旦持久化，回退要跨表，且会留下
    // "已 completed 但未发奖"的补发窗口（P19-024：先落库成功再发奖）。
    const shortage = _checkCollectObjectivesDeliverable(definition);
    if (shortage) {
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'quest',
        message: `背包中的交付物不足（需 ${shortage.need} 个，仅有 ${shortage.have} 个），`
          + `任务「${definition.title}」暂未交付，补齐后再次获得即可交付`,
        icon: 'game-icons:concern'
      });
      return null;
    }

    const updatedInstance: QuestInstance = {
      ...instance,
      status: 'completed',
      completedAt: Date.now()
    };

    // P15-500：先持久化再发奖，落库失败回滚内存态并跳过发奖，避免玩家可重复刷取
    const persisted = await _updateAndPersistInstance(questId, updatedInstance);
    if (!persisted) {
      errorReporter.report(new Error('任务完成状态持久化失败，已回滚内存态并跳过发奖'), 'manual', {
        context: '任务完成落库失败，未发放奖励',
        questId,
        characterId: currentCharacterId.value || _getCharacterId(),
      });
      _restoreInstance(questId, latest ?? instance);
      return null;
    }

    // P15-504：交付扣除 collect 目标物品，防止"买 1 件触发完成 → 放弃 → 重接 → 再买"无限刷
    _consumeCollectObjectives(definition);

    await _grantQuestRewards(definition);

    // 通知 UI 刷新（如任务面板、进度条）
    // P17-029：载荷瘦身——只发标识与展示标题，不再携带完整 QuestDefinition
    eventBus.emit(GameEvents.QUEST_COMPLETED, { questId, questTitle: definition.title });

    // 记录冒险日志
    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'quest',
      message: `完成了任务：${definition.title}！`,
      icon: 'game-icons:check-mark'
    });

    // P17-015：任务板清空 → 解锁下一等级段区域（任务 → 解锁新区域联动）
    // P20-029：解锁改「先落库成功再宣称」，需等待落库结果
    await _checkBoardClearedAndUnlock(definition);

    return updatedInstance;
  }

  /**
   * 检查任务板是否清空，清空时解锁下一等级段区域（P17-015：任务 → 解锁新区域）
   *
   * boardId 约定等于任务板所在区域 ID（P11-201），任务板全部任务完成/提交后
   * 调用 mapStore.unlockNextTierZones(boardId) 解锁同大陆下一等级段区域。
   * quest → map 无循环依赖（map 不依赖 quest）。
   *
   * P20-029：`unlockNextTierZones` 改为「先落库成功再宣称解锁」的异步方法，
   * 本函数随之改异步并由任务完成流程 await，避免解锁落库失败时内存与 DB 分叉。
   *
   * @param definition - 刚完成的任务定义（取其 boardId 作为推进的区域）
   */
  async function _checkBoardClearedAndUnlock(definition: QuestDefinition): Promise<void> {
    const boardDefs = [...questDefinitions.value.values()].filter(
      d => d.boardId === definition.boardId
    );
    if (!isBoardCleared(boardDefs, questInstances.value)) return;
    await useMapStore().unlockNextTierZones(definition.boardId);
  }

  /**
   * 处理单个任务的进度更新（公共逻辑）
   *
   * 被 onEnemyKilled 和 onItemCollected 共用。
   * 调用 checkQuestProgress() 纯函数计算新进度，
   * 若目标未全部完成则仅更新进度，若全部完成则委托给 _handleQuestCompletion。
   *
   * @param questId      - 任务ID
   * @param instance     - 当前任务实例
   * @param definition   - 任务定义
   * @param relevantData - 触发进度检查的事件数据
   * @param relevantData.enemyId - 被击杀的敌人ID
   * @param relevantData.itemId  - 被收集的物品ID
   * @param relevantData.explored - 是否为新探索格（explore 任务触发标志）
   * @param relevantData.locationId - 当前探索区域ID（explore 任务可选过滤）
   * @param relevantData.amount  - 数量（默认 1）
   * @returns 是否触发了任务完成（供调用方判断是否需要额外 UI 响应）
   */
  async function _processQuestProgress(
    questId: string,
    instance: QuestInstance,
    definition: QuestDefinition,
    relevantData: { enemyId?: string; itemId?: string; explored?: boolean; locationId?: string; amount?: number }
  ): Promise<boolean> {
    // P15-520 修复：先按当前定义归一化并落库，再计算本次事件的进度。
    // 原实现的补建只在 checkQuestProgress 内做，事件不匹配时结果随 null 一起被丢弃，
    // 缺失条目永不补建 → 后续 every 跳过缺失条目误判完成。
    const normalizedInstance = await _normalizeAndPersistInstance(instance, definition);

    const result = checkQuestProgress(normalizedInstance, definition, relevantData);
    // 无匹配目标：本次事件与任务无关，忽略进度变化（归一化结果已在上一步落库）
    if (!result) return false;

    const updatedInstance: QuestInstance = {
      ...normalizedInstance,
      progress: result.progress
    };

    // 所有目标全部达成 → 完成
    if (result.isComplete) {
      const completed = await _handleQuestCompletion(questId, updatedInstance, definition);
      return completed !== null;
    }

    // 仅更新进度，任务未完成
    await _updateAndPersistInstance(questId, updatedInstance);
    return false;
  }

  // ==================== Action：初始化 ====================

  /**
   * 初始化任务模块
   *
   * 从数据库加载任务定义（全局）和指定角色的任务实例。
   * 应在角色登录/切换时调用。
   *
   * 加载顺序：
   * 1. 加载任务定义（_initDefaultQuestDefinitions）
   * 2. 加载当前角色的任务实例
   *
   * @param characterId - 要加载的角色ID
   */
  async function initialize(characterId: string): Promise<void> {
    // P3-153 扩展：currentCharacterId 为只读 computed，由 GameStore 代理，无需在此赋值

    // 加载任务定义 —— 全局数据，所有角色共享
    await _initDefaultQuestDefinitions();

    // 加载当前角色的任务实例
    if (characterId) {
      const instances = await questDbService.getAllQuestInstances(characterId);
      const instMap = new Map<string, QuestInstance>();
      instances.forEach(inst => instMap.set(inst.questId, inst));
      questInstances.value = instMap;
    } else {
      questInstances.value = new Map();
    }
  }

  /**
   * 无参初始化（兼容旧接口）
   *
   * 自动从 characterStore 获取当前角色ID。
   */
  async function init(): Promise<void> {
    const cid = _getCharacterId();
    if (cid) {
      await initialize(cid);
    }
  }

  // ==================== Action：接受任务 ====================

  /**
   * 接受任务
   *
   * 执行步骤：
   * 1. 校验任务定义存在
   * 2. 校验角色存在
   * 3. 调用 canAcceptQuest() 检查是否可接取
   * 4. 调用 generateQuestInstance() 创建实例
   * 5. 更新 Store 状态 + 持久化到 DB
   * 6. 触发 QUEST_ACCEPTED 事件 + 记录日志
   *
   * @param questId - 要接受的任务ID
   * @returns 是否成功接受（false = 校验失败）
   */
  async function acceptQuest(questId: string): Promise<boolean> {
    const definition = questDefinitions.value.get(questId);
    if (!definition) return false;

    const cid = currentCharacterId.value || _getCharacterId();
    if (!cid) return false;

    // 检查等级和重复接取限制
    const characterLevel = _getCharacterLevel();
    if (!canAcceptQuest(definition, characterLevel, instanceList.value)) return false;

    // 创建新任务实例（status = in_progress, 所有 progress.current = 0）
    const instance = generateQuestInstance(definition);

    // P1-1：对 collect 类型目标，扫描当前背包设置初始进度
    // ARCH-2 修复：通过回调注入替代 useInventoryStore() 直接调用，消除 quest → inventory 静态依赖
    //
    // P13-006 判定（设计保留，非缺陷）：collect 进度采用"累计收集"语义 ——
    // 接单时按当前持有数预置，之后由拾取事件累加，物品被出售/丢弃/消耗均不回退。
    // 依据：目标文案为"收集 N 个 X"，玩家确实已完成收集动作；若改为跟随背包回退，
    // 需在每条消耗路径反向通知 quest（inventory → quest 反向依赖），且会出现
    // "卖掉物品导致任务进度倒退甚至不可完成"的惩罚性体验。
    // 已知边界（可接受）：接单前已持有足量物品可直接交付；接单后卖掉仍可按已收集数交付。
    // P21-051 收紧后半句：累计进度仍不回退，但**交付**需要背包真的付得出交付物，
    // 付不出即由 `_checkCollectObjectivesDeliverable` 拒绝完成并给出中文提示。
    const hasCollectObjective = definition.objectives.some(obj => obj.type === 'collect' && obj.itemId);
    const getItemCount = getInventoryItemCountCallback;
    if (hasCollectObjective && getItemCount) {
      instance.progress = instance.progress.map(prog => {
        const obj = definition.objectives.find(o => o.key === prog.objectiveKey);
        if (obj?.type === 'collect' && obj.itemId) {
          const owned = getItemCount(obj.itemId);
          return { ...prog, current: Math.min(owned, prog.target) };
        }
        return prog;
      });
    }

    // 更新内存状态
    // P21-052：留存接单前的实例（重新接取已放弃任务时有旧实例），落库失败需原样回退
    const prevInstance = questInstances.value.get(questId) ?? null;
    const newInstances = new Map(questInstances.value);
    newInstances.set(questId, instance);
    questInstances.value = newInstances;

    // 持久化到 IndexedDB
    // P21-052 修复：落库结果必须消费。原实现 `await _persistInstance(instance)` 丢弃返回值
    // 就 emit QUEST_ACCEPTED 并写「接受了任务」日志，写库失败时重载后任务根本不存在，
    // 而冒险日志永久宣称已接单（与 P15-500 发奖侧「落库失败不发奖」的既有口径分叉）。
    if (!(await _persistInstance(instance))) {
      if (prevInstance) {
        _restoreInstance(questId, prevInstance);
      } else {
        const rolled = new Map(questInstances.value);
        rolled.delete(questId);
        questInstances.value = rolled;
      }
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'quest',
        message: `接受任务未能保存：${definition.title}，请重新接取`,
        icon: 'game-icons:warning'
      });
      return false;
    }

    // 通知 UI + 记录日志
    eventBus.emit(GameEvents.QUEST_ACCEPTED, { questId, definition });
    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'quest',
      message: `接受了任务：${definition.title}`,
      icon: 'game-icons:notebook'
    });

    // P15-503：回填 collect 初始进度后目标已全部达成 → 直接走统一完成流程（置 completed + 发奖）。
    // 原实现接取即满的任务停留在 in_progress，而 UI 提交只认 status==='completed'，
    // completeQuest 又无生产调用方，任务永久无法完成。
    const allCompleteOnAccept = instance.progress.length > 0
      && instance.progress.every(p => p.current >= p.target);
    if (allCompleteOnAccept) {
      await completeQuest(questId);
    }

    return true;
  }

  // ==================== Action：进度事件处理 ====================

  /**
   * P15-501：把一次进度事件排入当前角色的互斥链执行
   *
   * 链内按 questId 重新读取 questInstances 中的最新实例（不使用调用方传入的快照），
   * 逐个进行中任务处理，保证并发事件（如 combat 用 Promise.all 并发上报多个击杀）
   * 不会各自基于旧进度重复计算与重复发奖。
   *
   * @param handler - 单个任务的进度处理函数，返回是否触发了任务完成
   */
  async function _queueProgressEvent(
    handler: (questId: string, instance: QuestInstance, definition: QuestDefinition) => Promise<boolean>
  ): Promise<void> {
    await _runExclusive(_queueKey(), async () => {
      for (const questId of Array.from(questInstances.value.keys())) {
        // 链内读取最新实例，仅处理进行中的任务（前序事件可能已完成它）
        const instance = questInstances.value.get(questId);
        if (!instance || instance.status !== 'in_progress') continue;

        const definition = questDefinitions.value.get(questId);
        if (!definition) continue;

        await handler(questId, instance, definition);
      }
    });
  }

  /**
   * 处理敌人击杀事件
   *
   * 遍历所有进行中的任务，调用 _processQuestProgress 检查是否有匹配的击杀目标。
   * 由 combat/store.ts 在战斗结束时调用。
   *
   * 性能说明：当前实现为 O(n * m)，n = 任务数，m = 每个任务的目标数。
   * 对于当前规模（数十个任务，每个 1-2 个目标）无性能瓶颈。
   *
   * @param enemyId - 被击杀的敌人ID
   */
  async function onEnemyKilled(enemyId: string): Promise<void> {
    await _queueProgressEvent((questId, instance, definition) =>
      _processQuestProgress(questId, instance, definition, { enemyId })
    );
  }

  /**
   * 处理物品收集事件
   *
   * 遍历所有进行中的任务，检查是否有匹配的收集目标。
   *
   * @param itemId - 收集的物品ID
   * @param amount - 收集数量（默认 1，批量收集时可传入具体数量）
   */
  async function onItemCollected(itemId: string, amount: number = 1): Promise<void> {
    await _queueProgressEvent((questId, instance, definition) =>
      _processQuestProgress(questId, instance, definition, { itemId, amount })
    );
  }

  /**
   * 处理探索新格事件
   *
   * 遍历所有进行中的任务，检查是否有匹配的探索目标。
   * 由 exploration/store.ts 在 revealGrid / onBattleResult 新格首次探索时调用。
   *
   * @param locationId - 当前探索区域ID（可选，explore 目标可用 locationId 限定区域）
   */
  async function onCellExplored(locationId?: string): Promise<void> {
    await _queueProgressEvent((questId, instance, definition) =>
      _processQuestProgress(questId, instance, definition, { explored: true, locationId })
    );
  }

  // ==================== Action：完成任务（手动触发） ====================

  /**
   * 手动完成任务
   *
   * 与 _processQuestProgress 不同，不走 checkQuestProgress() 进度计算，
   * 而是直接检查所有 progress.current >= target 后调用 _handleQuestCompletion。
   *
   * 适用场景：任务目标已通过进度条显示达成，玩家手动点击"完成"按钮。
   *
   * @param questId - 任务ID
   * @returns 是否成功完成（false = 实例不存在 / 状态非 in_progress / 目标未全部达成）
   */
  async function completeQuest(questId: string): Promise<boolean> {
    // P15-501：与进度事件共用同一条互斥链，避免与并发进度事件同时完成同一任务
    return await _runExclusive(_queueKey(), async () => {
      const instance = questInstances.value.get(questId);
      if (!instance || instance.status !== 'in_progress') return false;

      const definition = questDefinitions.value.get(questId);
      if (!definition) return false;

      // P15-520 修复：完成判定前先归一化（复用 checkQuestProgress 的补建/过滤规则）。
      // 定义新增 objective 而旧实例缺条目时，every 会跳过缺失条目把任务判为完成，
      // 归一化后缺失条目以 current=0 参与判定，未完成即拒绝。
      const normalizedInstance = await _normalizeAndPersistInstance(instance, definition);

      // 手动确认所有目标均已达成
      const allComplete = normalizedInstance.progress.every(p => p.current >= p.target);
      if (!allComplete) return false;

      // P15-500：持久化失败时不发奖（返回 null），此处对外返回 false
      const completed = await _handleQuestCompletion(questId, normalizedInstance, definition);
      return completed !== null;
    });
  }

  // ==================== Action：领取奖励（提交任务） ====================

  /**
   * 领取任务奖励（提交任务）
   *
   * 注意：奖励已在完成时通过 _handleQuestCompletion → _grantQuestRewards 自动发放，
   * 此方法仅将状态从 completed 转换为 turned_in（终态）。
   *
   * @param questId - 任务ID
   * @returns 是否成功领取（false = 实例不存在 / 状态非 completed）
   */
  async function claimReward(questId: string): Promise<boolean> {
    const instance = questInstances.value.get(questId);
    if (!instance || instance.status !== 'completed') return false;

    const definition = questDefinitions.value.get(questId);
    if (!definition) return false;

    // 标记为已提交（终态）
    const updatedInstance: QuestInstance = {
      ...instance,
      status: 'turned_in'
    };
    // P21-052 修复：提交状态落库结果必须消费（口径同 P15-500 发奖侧）。原实现丢弃
    // `_updateAndPersistInstance` 返回值即 emit QUEST_REWARDED 并写「提交了任务」日志，
    // 写库失败时重载后任务回到 completed，而冒险日志已宣称提交完毕。
    // 注：奖励在 completed 阶段已发（P15-500 已守「落库失败不发奖」），本处失败只回退
    // 「已提交」这一状态位，不会造成重复发奖。
    if (!(await _updateAndPersistInstance(questId, updatedInstance))) {
      _restoreInstance(questId, instance);
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'quest',
        message: `任务提交未能保存：${definition.title}，请重新提交`,
        icon: 'game-icons:warning'
      });
      return false;
    }

    // 通知 UI
    eventBus.emit(GameEvents.QUEST_REWARDED, { questId, definition });

    // 记录冒险日志（显示奖励详情）
    const rewardParts: string[] = [];
    if (definition.xpReward > 0) rewardParts.push(`${definition.xpReward} 经验`);
    if (definition.goldReward > 0) rewardParts.push(`${definition.goldReward} 金币`);
    const rewardText = rewardParts.length > 0 ? `，获得奖励：${rewardParts.join('、')}` : '';
    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'quest',
      message: `提交了任务：${definition.title}${rewardText}`,
      icon: 'game-icons:laurel-crown'
    });

    return true;
  }

  // ==================== Action：放弃任务 ====================

  /**
   * 放弃任务
   *
   * 将状态标记为 abandoned，后续可通过 acceptQuest 重新接取。
   *
   * @param questId - 任务ID
   * @returns 是否成功放弃（false = 实例不存在 / 状态非 in_progress）
   */
  async function abandonQuest(questId: string): Promise<boolean> {
    const instance = questInstances.value.get(questId);
    if (!instance || instance.status !== 'in_progress') return false;

    const updatedInstance: QuestInstance = {
      ...instance,
      status: 'abandoned'
    };
    // P21-052：与接取 / 提交同一口径——落库失败即回退内存态、不写「放弃了任务」日志
    if (!(await _updateAndPersistInstance(questId, updatedInstance))) {
      _restoreInstance(questId, instance);
      const def = questDefinitions.value.get(questId);
      if (def) {
        useLogStore().addLogEntry({
          id: generateLogId(),
          timestamp: Date.now(),
          type: 'quest',
          message: `放弃任务未能保存：${def.title}，请重新放弃`,
          icon: 'game-icons:warning'
        });
      }
      return false;
    }

    // 记录冒险日志
    const definition = questDefinitions.value.get(questId);
    if (definition) {
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'quest',
        message: `放弃了任务：${definition.title}`,
        icon: 'game-icons:cancel'
      });
    }

    return true;
  }

  // ==================== 私有：任务交付扣除物品 ====================

  /**
   * 交付可行性预检（P21-051）
   *
   * collect 目标采用「累计收集」语义（P13-006），进度不因消耗 / 出售回退，
   * 所以完成判定通过后仍可能付不出交付物。本预检在 status 落库前把关，
   * 不足即拒绝完成（不发奖、不发事件、不改状态），并给出玩家可见的中文提示。
   *
   * @param definition - 任务定义（读取 collect 类型目标）
   * @returns null = 可交付；否则返回首个缺口，供提示文案使用
   */
  function _checkCollectObjectivesDeliverable(
    definition: QuestDefinition
  ): { itemId: string; need: number; have: number } | null {
    const getItemCount = getInventoryItemCountCallback;
    // 回调未注入时无从判定持有量：不以此阻塞任务链路（扣除侧的 errorReporter 仍会暴露异常）
    if (!getItemCount) return null;
    for (const objective of definition.objectives) {
      if (objective.type !== 'collect' || !objective.itemId) continue;
      const have = getItemCount(objective.itemId);
      if (have < objective.target) {
        return { itemId: objective.itemId, need: objective.target, have };
      }
    }
    return null;
  }

  /**
   * 扣除任务 collect 目标所需的物品（P15-504）
   *
   * 原实现在完成发奖时不扣除目标物品，当 collect 目标为商店商品（如面包、小治疗药水）时，
   * 玩家可以"买 1 件触发完成 → 放弃 → 重接 → 再买"反复刷经验与金币。
   *
   * P21-051：正常路径已由 `_checkCollectObjectivesDeliverable` 在落库前把住关口，
   * 走到本函数时理论上必然付得出；此处保留"扣除不足"上报，只兜预检之后、
   * 扣除之前的并发消耗窗口（如玩家在 await 落库期间把物品用掉）。
   *
   * 扣除走 inventoryStore.removeItem（经回调注入），该路径不带 quest kind 禁丢门禁
   * （门禁只在 removeItemByIndex / dropItemByIndex / dropItemsByIndices 的丢弃入口），
   * 因此任务物品作为交付目标时同样能被正常扣除，不会被误拦。
   *
   * @param definition - 任务定义（读取 collect 类型目标）
   */
  function _consumeCollectObjectives(definition: QuestDefinition): void {
    for (const objective of definition.objectives) {
      if (objective.type !== 'collect' || !objective.itemId) continue;
      const itemId = objective.itemId;
      if (!removeItemFromInventoryCallback) {
        errorReporter.report(new Error('removeItemFromInventoryCallback 未注入'), 'manual', {
          context: '任务交付物品无法扣除，请检查 GameBootstrap 初始化流程',
          questId: definition.id,
          itemId,
        });
        continue;
      }
      const removed = removeItemFromInventoryCallback(itemId, objective.target);
      if (removed < objective.target) {
        errorReporter.report(new Error('任务交付物品扣除不足'), 'manual', {
          context: '背包中目标物品数量不足，已按实际数量扣除',
          questId: definition.id,
          itemId,
          need: objective.target,
          removed,
        });
      }
    }
  }

  // ==================== 私有：发放任务奖励 ====================

  /**
   * 向角色发放任务奖励
   *
   * 调用 calculateQuestRewards() 纯函数计算奖励，
   * 然后分别调用 characterStore 和 inventoryStore 的 Action 发放。
   *
   * 注意：物品奖励通过 inventoryStore.addItem 同步调用（非 async），
   * 这是 Pinia Store 内部 Action 调用的典型模式。
   *
   * P3 DB-12 审计决策（2026-07-31）：跨模块发奖未使用 db.transaction 保护，属有意设计权衡：
   * - 跨 char_data（经验/金币）与 char_inventory（物品）的事务在 Dexie 中实现成本高
   * - _handleQuestCompletion 已通过"先持久化任务状态再发奖"避免重复刷取（行 269-270）
   * - 部分失败场景：经验/金币已发但物品背包满时，已通过 toast 提示玩家（行 673-678）
   * - 若未来要求严格事务性，需将 char_data 与 char_inventory 写入包在 db.transaction 中，
   *   但跨模块事务实现成本较高，建议保留现状但增强日志记录丢失的奖励
   *
   * @param definition - 任务定义（含奖励字段）
   * @returns 发放结果摘要（P15-510：单项失败不中断其余奖励发放）
   */
  async function _grantQuestRewards(definition: QuestDefinition): Promise<QuestRewardGrantResult> {
    const rewards = calculateQuestRewards(definition);
    const result: QuestRewardGrantResult = {
      expGranted: true,
      goldGranted: true,
      failedItems: [],
      allSucceeded: true,
    };

    // 经验奖励 → characterStore（P15-510：单项异常不中断其余奖励）
    // P21-028 补口：gainExp 内部的 persistCharacter 自带 catch（fire-and-forget），
    // 写库失败不会抛到这里，必须同时消费返回值才能识破"没落库的成功"。
    if (rewards.exp > 0) {
      try {
        if (!(await useCharacterStore().gainExp(rewards.exp))) {
          throw new Error('经验未确认落库');
        }
      } catch (error) {
        result.expGranted = false;
        result.allSucceeded = false;
        errorReporter.report(error as Error, 'manual', {
          context: `任务奖励经验发放失败（exp=${rewards.exp}）`,
        });
      }
    }

    // 金币奖励 → characterStore（P15-510：单项异常不中断其余奖励）
    // P21-028 补口：同经验段，返回值 false 即未确认落库。
    if (rewards.gold > 0) {
      try {
        if (!(await useCharacterStore().gainGold(rewards.gold))) {
          throw new Error('金币未确认落库');
        }
      } catch (error) {
        result.goldGranted = false;
        result.allSucceeded = false;
        errorReporter.report(error as Error, 'manual', {
          context: `任务奖励金币发放失败（gold=${rewards.gold}）`,
        });
      }
    }

    // 物品奖励 → inventoryStore（ARCH-2 修复：通过回调注入替代 useInventoryStore() 直接调用）
    for (const item of rewards.items) {
      // P2-2：检查 addItem 返回值，背包满时提示玩家
      // P4-013 修复：回调未注入时用 errorReporter 上报（P7-020：统一为 errorReporter 模式）
      if (!addItemToInventoryCallback) {
        result.allSucceeded = false;
        result.failedItems.push({ itemId: item.itemId, expected: item.count, added: 0 });
        errorReporter.report(new Error('addItemToInventoryCallback 未注入'), 'manual', {
          context: '任务奖励物品无法发放，请检查 GameBootstrap 初始化流程',
        });
        continue;
      }
      // P15-510：单项物品发放异常（抛错）不中断其余物品与奖励发放，记录失败清单并上报
      let added = 0;
      try {
        added = addItemToInventoryCallback(item.itemId, item.count);
      } catch (error) {
        result.allSucceeded = false;
        result.failedItems.push({ itemId: item.itemId, expected: item.count, added: 0 });
        errorReporter.report(error as Error, 'manual', {
          context: `任务奖励物品发放失败（itemId=${item.itemId}，count=${item.count}）`,
        });
        continue;
      }
      if (added < item.count) {
        result.allSucceeded = false;
        result.failedItems.push({ itemId: item.itemId, expected: item.count, added });
        // P17-028：toast 回调未注入时静默跳过（同 shop/character Store 口径）
        storeToast?.({
          message: `背包已满，任务奖励物品仅获得 ${added}/${item.count}`,
          type: 'warning',
          duration: 3000
        });
      }
    }

    // P17-016：宠物解锁奖励（回调注入，口径同物品奖励；未注入时跳过并上报）
    for (const petType of definition.petUnlocks ?? []) {
      if (!unlockPetCallback) {
        errorReporter.report(new Error('unlockPetCallback 未注入'), 'manual', {
          context: `任务宠物奖励无法发放（petType=${petType}），请检查 GameBootstrap 初始化流程`,
        });
        continue;
      }
      // P21-009：解锁被拒（非本职业宠物 / 未知 ID）时不播奖励日志——修复前无条件写
      // 「新的宠物加入了你的队伍！」，而该宠物会在下一场战斗初始化时按 owner 被丢弃，
      // 玩家白拿一次提示且召唤窗里找不到它。奖励本身不因此判为发放失败：
      // 同一条奖励里属于本职业的宠物已正常到账。
      if (!unlockPetCallback(petType)) continue;
      useLogStore().addLogEntry({
        id: generateLogId(), timestamp: Date.now(), type: 'quest',
        message: '任务奖励：新的宠物加入了你的队伍！', icon: 'game-icons:laurel-crown'
      });
    }

    return result;
  }

  // ==================== Action：查询 ====================

  /**
   * 获取任务定义（同步查询，O(1)）
   *
   * @param questId - 任务ID
   * @returns 任务定义，不存在时返回 null
   */
  function getQuestDefinition(questId: string): QuestDefinition | null {
    return questDefinitions.value.get(questId) || null;
  }

  /**
   * 获取任务实例（同步查询，O(1)）
   *
   * @param questId - 任务ID
   * @returns 任务实例，不存在时返回 null
   */
  function getQuestInstance(questId: string): QuestInstance | null {
    return questInstances.value.get(questId) || null;
  }

  /**
   * 检查任务是否可接取
   *
   * @param questId - 任务ID
   * @returns 是否可接取（false = 定义不存在 / 等级不足 / 已有活跃实例）
   */
  function isQuestAvailable(questId: string): boolean {
    const definition = questDefinitions.value.get(questId);
    if (!definition) return false;

    const characterLevel = _getCharacterLevel();
    return canAcceptQuest(definition, characterLevel, instanceList.value);
  }

  /**
   * 获取指定任务板上的所有任务定义
   *
   * @param boardId - 任务板ID（如 "teldrassil"、"elwynn"）
   * @returns 该任务板上的任务定义列表
   */
  function getQuestsFromBoard(boardId: string): QuestDefinition[] {
    return definitionList.value.filter(def => def.boardId === boardId);
  }

  /**
   * 获取指定任务板上可提交（已完成）的任务定义
   *
   * 遍历 questInstances，筛选 status='completed' 且 definition.boardId 匹配的任务。
   *
   * @param boardId - 任务板ID
   * @returns 可提交的任务定义列表
   */
  function getQuestsToTurnIn(boardId: string): QuestDefinition[] {
    const result: QuestDefinition[] = [];
    for (const [questId, instance] of questInstances.value) {
      if (instance.status === 'completed') {
        const definition = questDefinitions.value.get(questId);
        if (definition && definition.boardId === boardId) {
          result.push(definition);
        }
      }
    }
    return result;
  }

  /**
   * 从指定任务板接受任务（带 boardId 校验）
   *
   * @param boardId - 任务板ID
   * @param questId - 任务ID
   * @returns 是否成功接受
   */
  async function acceptQuestFromBoard(boardId: string, questId: string): Promise<boolean> {
    const definition = questDefinitions.value.get(questId);
    if (!definition || definition.boardId !== boardId) return false;
    return acceptQuest(questId);
  }

  /**
   * 在指定任务板提交任务（领取奖励）
   *
   * @param boardId - 任务板ID
   * @param questId - 任务ID
   * @returns 是否成功提交
   */
  async function turnInQuestToBoard(boardId: string, questId: string): Promise<boolean> {
    const definition = questDefinitions.value.get(questId);
    if (!definition || definition.boardId !== boardId) return false;
    return claimReward(questId);
  }

  // ==================== Action：重置 ====================

  /**
   * 重置任务数据
   *
   * 清空内存中的任务实例 + 删除当前角色在数据库中的 char_quests 行。
   * 注意：任务定义（config_quests）不受影响。
   *
   * P15-522：改为按 characterId 删除（deleteCharacterQuests）。
   * 原实现调用 clearAllQuestInstances 清空整张表，会把其他角色的任务进度一并抹掉。
   * 无当前角色时只清内存，不动数据库（避免误删任何角色的数据）。
   */
  async function reset(): Promise<void> {
    questInstances.value = new Map();
    const cid = currentCharacterId.value || _getCharacterId();
    if (cid) {
      await questDbService.deleteCharacterQuests(cid);
    }
  }

  // ==================== 导出 ====================

  return {
    // —— 状态 ——
    questDefinitions,
    questInstances,
    currentCharacterId,

    // —— 计算属性 ——
    definitionList,
    instanceList,
    activeQuests,
    completedQuests,
    activeCount,
    turnedInQuests,
    availableQuests,
    inProgressQuests,

    // —— Action：初始化 ——
    initialize,
    init,

    // —— Action：核心操作 ——
    acceptQuest,
    onEnemyKilled,
    onItemCollected,
    onCellExplored,
    completeQuest,
    claimReward,
    abandonQuest,

    // —— Action：查询 ——
    getQuestDefinition,
    getQuestInstance,
    isQuestAvailable,
    getQuestsFromBoard,
    getQuestsToTurnIn,

    // —— Action：任务板操作 ——
    acceptQuestFromBoard,
    turnInQuestToBoard,

    // —— Action：重置 ——
    reset
  };
});
