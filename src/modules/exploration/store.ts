/**
 * @fileoverview 探索模块状态管理层（Store 核心架构）
 * @description Store 是探索数据的唯一持有者，所有响应式状态集中管理。
 * Action 负责编排：调用 Service 纯函数 → 更新 Store 状态 → 调用 DB 持久化 → 通知其他模块。
 * 跨模块通信全部改为直接 Store Action 调用，不再通过 EventBus 发射数据变更事件。
 * @module exploration
 */
import { defineStore } from 'pinia';
import { ref, computed, shallowRef } from 'vue';
import type { ExplorationCell, ExplorationState, AreaConfig, ExplorationUICallbacks, EventChoice, MultiOptionEventResult } from './types';
import type { LocationData } from '@/modules/map';
import { MOUNT_MOBILITY } from '@/data/config_mounts';
import { explorationDbService } from './db';
import { crossModuleQuery } from '@/services';
import { errorReporter } from '@/utils/errorReport';
import { eventBus, GameEvents } from '@/modules/bus';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
import { useGameStore } from '@/modules/game';
import { useCharacterStore } from '@/modules/character';
import { useInventoryStore } from '@/modules/inventory';
import { useQuestStore } from '@/modules/quest';
import { useMapStore } from '@/modules/map';
import {
  generateGrid,
  findStartPosition,
  updateAccessibleCells,
  computeEventProbability,
  buildItemPool,
  buildLootPool,
  isPassable,
  computeVision,
  applyVision,
  GRID_SIZE
} from './service';
import { VISION_RANGE, BOSS_SEAL_REQUIRED_CELLS } from '@/config/exploration';
import { getAreaEventTemplates } from '@/data/config_area_events';
import { dispatchCellEvent, applyEventEffect, type ExplorationContext } from './events';

/** P5-014 修复：新区域默认已访问格子数（起点+商店+任务板+营地） */
/** P14-501 修复：placeFixedEvents 标记 4 格 visited=true，此处须与之一致 */
const DEFAULT_VISITED_CELLS = 4;
import { defaultRng, type Rng } from '@/utils/rng';

export const useExplorationStore = defineStore('exploration', () => {
  // ==================== 响应式状态（Store 是唯一数据源） ====================

  // P3-153 修复：currentCharacterId 收敛到 GameStore，explorationStore 通过只读 computed 代理访问。
  // 所有修改必须通过 gameStore.setCurrentCharacterId() 完成（触发持久化），
  // 不能直接赋值 currentCharacterId.value（只读 computed 会触发 Vue 警告且不生效）。
  // 调用方（GameBootstrap/ExplorationView）在调用 init 前已通过 character 模块设置好 gameStore.currentCharacterId。
  const gameStore = useGameStore();

  /** 当前探索区域 ID */
  const currentAreaId = ref<string | null>(null);
  /** 探索网格 */
  const grid = ref<ExplorationCell[][]>([]);
  /** 营地是否已使用 */
  const campUsed = ref(false);
  /** 是否正在探索中 */
  const isExploring = ref(false);
  /** 玩家当前位置 */
  const playerPosition = ref({ x: 0, y: 0 });
  /** 已访问格子数 */
  const visitedCells = ref(0);
  /** Boss 是否已被击败 */
  const bossDefeated = ref(false);
  /** 探索是否完成 */
  const explorationComplete = ref(false);
  /**
   * P15-1022：探索状态持久化失败标记。
   * persistState 落库异常时置真（内部仍上报，不抛出）；成功后复位。
   * 供 ExplorationView 在重新 init（从 DB 重载会回滚未落库的内存进度）时提示玩家。
   */
  const persistFailed = ref(false);

  /** 当前选中的角色 ID（只读代理，由 GameStore 统一管理） */
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);
  /**
   * 当前等待战斗结果的格子坐标（含登记时的区域归属）
   *
   * P18-016：areaId 用于校验"迟到战斗结果"的归属。战斗挂起期间玩家切区域会换一张
   * 全新网格，若 COMBAT_END 仍按裸坐标套用，会把新区域同坐标格误标 completed
   * （Boss 格则直接判通关并回写 completedZones）。
   */
  const pendingBattleCell = ref<{ x: number; y: number; areaId: string | null } | null>(null);
  /**
   * 战斗前玩家原位置（阶段二：战斗落点回退）
   *
   * movePlayer 移动到怪物/Boss 格时立即推进 playerPosition 并记录原位到此；
   * onBattleResult 胜利时清空（保持怪物格），失败/逃跑时用此回退 playerPosition。
   * 仅在战斗挂起期间有值，不持久化（运行时态）。
   */
  const previousPosition = ref<{ x: number; y: number } | null>(null);
  /** 本次探索随机选取的商店 ID */
  const assignedShopId = ref('');
  /** 当前区域配置（缓存） */
  const currentAreaConfig = ref<AreaConfig | null>(null);
  /**
   * P9-036 修复：当前等待多选项事件选择的格子坐标
   *
   * revealGrid 遇到 event 格时记录坐标，applyEventChoice 据此精确定位目标格，
   * 替代原先搜索整个网格的回退逻辑。
   */
  const pendingEventCell = ref<{ x: number; y: number } | null>(null);
  /**
   * P15-611 修复：等待玩家选择的多选项事件数据登记表（key = "x,y" 格子坐标）。
   *
   * 多选项事件触发（dispatchCellEvent 返回 pendingEvent）时登记；玩家在做出选择前
   * 再次交互该格时，直接重投登记的原事件并阻止重摇——关闭弹窗视为"未处理"而非"放弃"，
   * 修复"离开再走回同格重摇新事件 → 反复重摇规避负面选项"。
   * 玩家完成选择（settleEventChoice）后删除对应条目。
   * 运行时态不持久化：刷新后登记表清空，该格回到可重摇状态（与原实现刷新语义一致）。
   */
  const pendingEvents = ref<Map<string, MultiOptionEventResult>>(new Map());
  /**
   * P15-982 修复：applyEventChoice 结算互斥标志。
   * 效果应用（含 await）先于完成标记，弹窗关闭前二次进入会把同一事件的
   * 奖励/伤害重复结算。首个结算进行中的重入调用直接拒绝，
   * 保证同一事件实例只结算一次。
   */
  const eventChoiceApplying = ref(false);

  // ==================== UI 回调（替代 EventBus 跨模块数据事件） ====================

  /** 注册的 UI 回调集（由 GameMain 等 UI 组件设置，使用 shallowRef 确保响应式追踪，EXP-3/7 修复） */
  const uiCallbacks = shallowRef<ExplorationUICallbacks | null>(null);

  /** 注册 UI 回调 */
  function registerUICallbacks(callbacks: ExplorationUICallbacks): void {
    uiCallbacks.value = callbacks;
  }

  /** 取消注册 UI 回调 */
  function unregisterUICallbacks(): void {
    uiCallbacks.value = null;
  }

  // ==================== 计算属性 ====================

  /** 探索状态对象（兼容旧 API，供 ExplorationView 使用） */
  const state = computed<ExplorationState>(() => ({
    currentAreaId: currentAreaId.value,
    grid: grid.value,
    campUsed: campUsed.value,
    playerPosition: playerPosition.value,
    visitedCells: visitedCells.value,
    bossDefeated: bossDefeated.value,
    explorationComplete: explorationComplete.value
  }));

  /** 是否已开始探索 */
  const hasStartedExploration = computed(() => currentAreaId.value !== null);

  /**
   * 当前区域探索进度是否未完成（P15-601）
   *
   * char_exploration 每角色仅一行，enterArea 切换区域会直接覆盖上一区域
   * 未完成的进度，切换前需据此向玩家确认是否放弃。判定口径：
   * - 尚未进入任何区域 → 无进度可放弃，返回 false
   * - 区域目标未达成（explorationComplete=false）→ 未完成
   * - 目标已达成但网格仍有未探索格 → 覆盖后这些格子将永久丢失，仍视为未完成
   */
  const hasIncompleteExploration = computed<boolean>(() => {
    if (currentAreaId.value === null) return false;
    if (!explorationComplete.value) return true;
    return grid.value.some(row => row.some(cell => !cell.explored));
  });

  /**
   * Boss 封印是否已解除（阶段四）
   *
   * 解锁条件A：visitedCells >= BOSS_SEAL_REQUIRED_CELLS（约 1/3 网格，强制充分探索）。
   * 解锁条件B（选配）：守卫怪击败数 >= GUARD_MONSTER_COUNT；GUARD_MONSTER_COUNT=0 时不启用。
   * 未解锁时 Boss 格 sealed=true，movePlayer 拒绝推进、不触发战斗。
   */
  const bossSealBroken = computed<boolean>(() => {
    // 条件A：已探索格数达标
    if (visitedCells.value >= BOSS_SEAL_REQUIRED_CELLS) return true;
    // 条件B（选配）：守卫怪击败数达标。GUARD_MONSTER_COUNT=0 表示不启用守卫怪方案
    // 启用该方案时需额外维护 guardsDefeated 计数并持久化（本阶段默认不启用）
    return false;
  });

  /** 获取指定坐标的格子数据 */
  function getGridCell(x: number, y: number): ExplorationCell | null {
    return grid.value[y]?.[x] || null;
  }

  // ==================== 内部辅助方法 ====================

  /**
   * 持久化当前探索状态到数据库
   *
   * P3-151：补齐 try-catch + errorReporter 上报，参考 inventory/store.ts 的最佳实践。
   * persist 失败时 UI 与 DB 状态可能不一致，需通过 errorReporter 记录便于监测。
   */
  async function persistState(): Promise<void> {
    await safePersistState();
  }

  /**
   * 落库并回传"是否成功"
   *
   * P20-028：即时结算格（宝箱/陷阱/营地）需要"先落库成功再发奖"，故与 map 模块
   * `safeSaveState` 同构地提供布尔返回版本：false 仅表示写库失败（调用方需回滚内存态、
   * 拒绝发奖）；无当前角色时本就不落库，内存态即会话态，不存在重复发奖问题，视为可继续。
   */
  async function safePersistState(): Promise<boolean> {
    if (!currentCharacterId.value) return true;
    try {
      await explorationDbService.saveExplorationData(
        currentCharacterId.value,
        state.value,
        assignedShopId.value,
        // P15-615：落库物品奖励池快照，恢复时复用避免重跑 buildItemPool 导致奖励池漂移
        currentAreaConfig.value?.itemPool
      );
      // P15-1022：落库成功 → 内存与 DB 一致，清除失败标记
      persistFailed.value = false;
      return true;
    } catch (err) {
      // P15-1022：标记持久化失败，供重新 init 回滚时向玩家提示"进度可能未完全保存"
      persistFailed.value = true;
      errorReporter.report(err, 'manual', {
        context: '探索数据持久化失败，UI 与 DB 状态可能不一致',
        characterId: currentCharacterId.value,
      });
      return false;
    }
  }

  /**
   * P15-1022：清除持久化失败标记。
   * ExplorationView 重新 init 从 DB 重载（内存已与 DB 对齐）并提示玩家后调用，
   * 避免同一失败提示在后续每次切回探索页时重复弹出。
   */
  function clearPersistError(): void {
    persistFailed.value = false;
  }

  /**
   * 清理战斗 / 事件挂起态（P18-016）
   *
   * 这四项都是「坐标 + 运行时数据」，只在登记时的那张网格内有效：换一张网格
   * （enterArea）、退出探索（reset）或模块回收（dispose）后，旧坐标要么指向
   * 另一区域的同坐标格，要么指向已不存在的格子，迟到的 COMBAT_END / 事件结算
   * 会据此改错格子状态（Boss 格甚至会直接判通关并回写 completedZones）。
   *
   * 注意与 init 的边界：init 从 DB 重载的是**同一区域**的已落库网格（格子类型在
   * 生成时即固定，坐标仍有效），故 init 不清理挂起态 —— 否则「战斗中切页签再切回」
   * 会把挂起态抹掉、战斗结果被静默丢弃，怪物格永不 completed，反而制造新的不一致。
   */
  function clearPendingStates(): void {
    pendingBattleCell.value = null;
    previousPosition.value = null;
    pendingEventCell.value = null;
    // P15-611 修复：切换/退出区域时清空多选项事件 pending 登记表
    pendingEvents.value.clear();
  }

  /**
   * 清空探索运行时内存态（P19-025：与 P18-016 的 `clearPendingStates` 同一收口手法）
   *
   * 三处共用：`init` 的「无存档」分支、`reset()`、`dispose()`。
   * 原 init 分支只重置八项、漏 `currentAreaConfig` 与 `assignedShopId`，而 `reset()` 清十项、
   * `dispose()` 只清挂起态，三份口径各不相同，跨角色切换会残留上一角色的区域配置与商店分配。
   * 收口为单点后，新增运行时状态只需改这一处，不会再有第三处漏改。
   */
  function clearRuntimeState(): void {
    currentAreaId.value = null;
    grid.value = [];
    campUsed.value = false;
    isExploring.value = false;
    playerPosition.value = { x: 0, y: 0 };
    visitedCells.value = 1; // P5-014 修复：无网格时为 1（起点占位，与 enterArea 的 3 区分）
    bossDefeated.value = false;
    explorationComplete.value = false;
    currentAreaConfig.value = null;
    assignedShopId.value = '';
    clearPendingStates();
  }

  /**
   * 检查探索是否完成（P15-612 修复：按"任一条件"OR 判定）
   *
   * 判定依据：EXPLORATION_MODULE_DESIGN.md FR-EXP-010 明确为
   * "击败 Boss 或探索所有格子后探索完成"（"或"=任一条件满足即完成），
   * 原实现为 AND（bossDefeated && visitedCells >= BOSS_SEAL_REQUIRED_CELLS），
   * 导致"全探索但未杀 Boss"永不完成。
   * - 条件A：Boss 被击败（原 P7-015"放宽 visited 要求"的意图在 OR 分支下自然成立，
   *   Boss 击败即完成，无需再叠加 visited 门槛）；
   * - 条件B：网格全部格子已揭示（explored=true，对应 FR-EXP-010"探索所有格子"）。
   *
   * completedZones 回写：首次判定完成时调用 mapStore.markZoneCompleted 回写大地图完成态
   * （exploration→map 无循环依赖，符合"业务逻辑优先 Store Action 直接调用"规范）。
   * explorationComplete 亦随探索存档落库供 UI/后续迭代消费。
   *
   * P21-021 修复：latch 与 map 侧落库结果同生共死。原实现把 `explorationComplete = true`
   * 放在 `void markZoneCompleted()` 之前且不感知结果，而该标志紧随其后的 `persistState()`
   * 会随探索存档落库；map 侧 `saveMapState` 失败时只回滚自己的 `completedZones`，本侧 latch
   * 仍为 true → 重载后 `:300` 的早退门禁永久生效，通关奖励与下一等级段解锁**永久不发**，
   * 日志却写着「请稍后重试」（无重试入口可执行）。
   *
   * 现口径：先占位（本方法可被多路径并发命中，门禁必须先进入占位态防重入），
   * `await` map 侧结果，失败即回退占位，调用方紧随其后的 `persistState()` 落库的就是
   * 回退后的 false，玩家下一次探索同一区域仍可重新触发通关。
   *
   * `markZoneCompleted` 返回 null 有两种含义：① 该区域此前已完成（幂等拦截）；
   * ② 落库失败已回滚。两者用「map 侧此刻是否仍记录该区域已完成」区分——
   * ①仍记录，②已回滚。
   */
  async function checkCompletion(): Promise<void> {
    if (explorationComplete.value) return;
    const allCellsExplored =
      grid.value.length > 0 && grid.value.every(row => row.every(cell => cell.explored));
    if (!(bossDefeated.value || allCellsExplored)) return;

    explorationComplete.value = true;
    if (!currentAreaId.value) return;
    // P15-612 修复：探索完成回写大地图 completedZones（FR-EXP-010"任一条件"完成语义）
    const areaId = currentAreaId.value;
    const mapStore = useMapStore();
    // P19-024：markZoneCompleted 内部「先落库成功再发奖」，失败的回滚与日志已在 map 侧处理
    const result = await mapStore.markZoneCompleted(areaId);
    if (result === null && !mapStore.state.completedZones?.includes(areaId)) {
      explorationComplete.value = false;
    }
  }

  /**
   * 阶段三：刷新探索网格（视线 + 可访问性）
   *
   * 调用顺序固定为"先视线后扩散"：
   * 1. `applyVision`：基于玩家当前位置计算视线，标记 discovered（只增不减），
   *    被扫到的隐藏房间清除 hidden 标志（允许通行）。
   * 2. `updateAccessibleCells`：扩散 accessible，此时被视线扫到的隐藏房间 hidden 已清除，
   *    `isPassable` 不再阻止其被标记为可访问。
   *
   * 必须在 `playerPosition` 更新后调用，确保视线基于最新位置。
   */
  function refreshGrid(): void {
    // P17-014：骑乘时探索视野 +MOUNT_MOBILITY.visionBonus（移动视野更远，推进更快）
    const mounted = (useCharacterStore().character?.mountChoices ?? []).some(c => c !== null);
    const visionCells = computeVision(grid.value, playerPosition.value, VISION_RANGE + (mounted ? MOUNT_MOBILITY.visionBonus : 0));
    const visionedGrid = applyVision(grid.value, visionCells);
    grid.value = updateAccessibleCells(visionedGrid);
  }

  /**
   * 根据地点数据构建区域配置（含 DB 查询）
   * @param location - 地点数据
   * @param strict - P15-955 修复：物品池查询失败时是否抛错（enterArea 传 true，
   *                 避免"查询异常"被当作"无物品"构建空 itemPool/lootPool 后落库）
   * @returns 区域配置对象
   */
  async function buildAreaConfig(location: LocationData, strict = false): Promise<AreaConfig> {
    const [minLevel, maxLevel] = location.levelRange;
    const avgLevel = Math.floor((minLevel + maxLevel) / 2);

    // 委托给 service 纯函数计算事件概率
    const eventProbability = computeEventProbability(avgLevel);

    // 怪物池和 Boss 池：直接使用地点数据，两者天然分离
    const monsterPool = location.enemies || [];
    const bossPool = location.bosses || [];

    // 物品池：委托给 service 纯函数筛选
    // P17-011：装备掉落钳制到角色可穿戴等级，避免宽段区域掉出穿不上的装备
    // P21-015：一并传入职业，排除本职业永久穿不上的装备（如战士套装件掉给猎人）
    const allItems = await crossModuleQuery.getAllItemTemplates({ strict });
    const characterStore = useCharacterStore();
    const characterLevel = characterStore.level;
    const classId = characterStore.classId;
    const itemPool = buildItemPool(allItems, minLevel, maxLevel, undefined, undefined, characterLevel, classId);
    const lootPool = buildLootPool(allItems, minLevel, maxLevel, characterLevel, classId);

    return {
      // P6-105 修复：areaId 存储 location.id 而非 location.name，保持语义一致
      areaId: location.id,
      name: location.name,
      level: minLevel,
      eventProbability,
      monsterPool,
      bossPool,
      itemPool,
      lootPool,
      // 阶段四：区域专属事件池，按 location.id 查找；未命中时为空（走通用事件）
      areaEvents: getAreaEventTemplates(location.id)
    };
  }

  /**
   * 从数据库加载区域配置并缓存
   * @param areaId - 区域 ID
   * @param strict - P15-955 修复：关键内容查询失败时是否抛错（仅 enterArea 传 true）。
   *                 注意"地点数据不存在"（返回 null）仍走默认配置回退，两者语义不同
   */
  async function loadAreaConfig(areaId: string, strict = false): Promise<void> {
    const location = await crossModuleQuery.getLocationData(areaId, { strict });
    if (location) {
      currentAreaConfig.value = await buildAreaConfig(location, strict);
    } else {
      // 回退：使用默认配置
      currentAreaConfig.value = {
        areaId,
        name: areaId,
        level: 1,
        eventProbability: { monster: 25, item: 20, trap: 15, event: 15, empty: 25 },
        monsterPool: [],
        bossPool: [],
        itemPool: ['small_health_potion'],
        lootPool: { areaLevel: 1, consumables: [], materials: [], equipmentByRarity: {} }
      };
    }
  }

  /** 获取当前区域配置（优先使用缓存的，否则返回默认配置） */
  function getAreaConfig(): AreaConfig {
    return currentAreaConfig.value || {
      areaId: 'unknown',
      name: '未知区域',
      level: 1,
      eventProbability: { monster: 25, item: 20, trap: 15, event: 15, empty: 25 },
      monsterPool: [],
      bossPool: [],
      itemPool: ['small_health_potion'],
      lootPool: { areaLevel: 1, consumables: [], materials: [], equipmentByRarity: {} }
    };
  }

  /**
   * 从数据库加载所有商店配置，随机选取一个作为本次探索的商店
   * @param rng - 随机数生成器，默认使用 defaultRng（DB-6 修复：支持注入确定性 RNG 用于测试与回放）
   * @param strict - P15-955 修复：商店配置查询失败时是否抛错（enterArea 传 true，
   *                 避免"未分配商店"被当作"无商店配置"落库）
   */
  async function pickRandomShop(rng: Rng = defaultRng, strict = false): Promise<void> {
    const shops = await crossModuleQuery.getAllShopConfigs({ strict });
    if (shops && shops.length > 0) {
      assignedShopId.value = rng.pick(shops).id;
    }
  }

  /**
   * 获取当前区域任务所需的非 Boss 怪物 ID 列表（去重后的优先怪物池）
   * @param areaId - 区域 ID
   * @param strict - P15-955 修复：任务定义查询失败时是否抛错（enterArea 传 true，
   *                 避免任务怪池缺失被当作"该区域无任务"落库）
   * @returns 任务所需的怪物 ID 数组
   */
  async function getQuestRequiredMonsters(areaId: string, strict = false): Promise<string[]> {
    const required: string[] = [];
    const seen = new Set<string>();
    // P10-040 说明：areaId 即 location.id，quest 数据中 boardId 与 location.id 取相同值
    // （如 'teldrassil'、'azuremyst'、'elwynn' 等），config_quests 的 boardId 字段是
    // 专门为匹配 location.id 而设计的，因此 areaId 可直接作为 boardId 查询。
    const quests = await crossModuleQuery.getQuestDefinitionsByBoard(areaId, { strict });
    for (const quest of quests) {
      for (const obj of quest.objectives) {
        if (obj.type === 'kill' && obj.enemyId) {
          // P10-047 修复：对同一 enemyId 去重，仅 push 一次。
          // generateGrid 通过遍历 questNormalMonsters 逐个占格放置怪物，
          // 数组长度决定占格数量。按 target 重复 push 会导致同一 enemyId 占用
          // 多个格子（如 target=5 会放 5 个相同怪物格），挤占网格空位。
          // generateGrid 只需知道该 enemyId 需要放置，击杀数量由任务 target 决定。
          if (!seen.has(obj.enemyId)) {
            seen.add(obj.enemyId);
            required.push(obj.enemyId);
          }
        }
      }
    }
    return required;
  }

  // ==================== Action：初始化 ====================

  /**
   * 初始化探索模块——从数据库加载角色探索状态
   *
   * P3-153 修复：currentCharacterId 已由 GameStore 统一管理（只读 computed 代理），
   * 调用方（GameBootstrap/ExplorationView）在调用 init 前已通过 character 模块的
   * selectCharacter/createCharacter 设置好 gameStore.currentCharacterId。
   * 此处保留 characterId 参数用于从 DB 加载该角色的探索数据。
   *
   * @param characterId - 角色 ID（应与 gameStore.currentCharacterId 一致）
   */
  async function init(characterId: string): Promise<void> {
    // P3-153：currentCharacterId 为只读 computed，由 GameStore 代理，无需在此赋值

    // 日志、背包等依赖 Store 已由 GameBootstrap 预先初始化（EXP-5 修复），此处仅加载自身状态
    const stored = await explorationDbService.getExplorationData(characterId);

    if (stored && stored.currentAreaId && stored.grid && stored.grid.length > 0) {
      // 从数据库恢复完整的探索状态
      currentAreaId.value = stored.currentAreaId;
      grid.value = stored.grid;
      campUsed.value = stored.campUsed;
      playerPosition.value = stored.playerPosition;
      visitedCells.value = stored.visitedCells;
      bossDefeated.value = stored.bossDefeated;
      explorationComplete.value = stored.explorationComplete;
      assignedShopId.value = stored.assignedShopId || '';
      isExploring.value = currentAreaId.value !== null;

      // 恢复区域配置
      await loadAreaConfig(stored.currentAreaId);

      // P15-615：优先复用存档中的物品奖励池快照，避免重跑 buildItemPool 导致奖励池漂移；
      // 旧档缺 itemPool 字段时保留 loadAreaConfig 重跑结果作为兼容兜底
      if (stored.itemPool && currentAreaConfig.value) {
        currentAreaConfig.value.itemPool = stored.itemPool;
      }

      // 恢复后基于玩家当前位置刷新视线与可访问性
      // refreshGrid 基于当前 playerPosition 重新计算视线，确保 discovered 状态正确。
      refreshGrid();
    } else {
      // P19-025：无存档即全新会话，运行时态收口到 clearRuntimeState（原漏清区域配置与商店分配）
      clearRuntimeState();
    }

    // 设置跨模块监听（COMBAT_END 战斗结算 / CHARACTER_LEVEL_UP 战利品池刷新）
    setupCrossModuleListeners();
  }

  // ==================== Action：进入区域 / 开始探索 ====================

  /**
   * 进入指定区域进行探索（兼容旧 API，等同于 startExploration）
   * 加载区域配置 → 生成网格 → 持久化 → 发射探索开始事件
   *
   * P15-955 修复：区域关键内容（物品池/战利品池/商店/任务怪池）以 strict 模式查询，
   * 任一查询异常（CrossModuleQuery 内部已重试一次仍失败）即上报并原样抛出，
   * 保持"未生成网格、未修改状态、未落库"的干净现场，避免瞬时 IO 抖动导致区域内容永久缺失落库。
   *
   * @param areaId - 区域 ID
   */
  async function enterArea(areaId: string): Promise<void> {
    // 1~3. 关键内容查询（P15-955：失败即中止，下方状态变更与 persistState 不会执行）
    let areaConfig: AreaConfig;
    let questNormalMonsters: string[];
    try {
      // 1. 加载区域配置（含怪物池、Boss 池、物品池）
      await loadAreaConfig(areaId, true);

      // 2. 随机选取商店
      await pickRandomShop(defaultRng, true);

      // 3. 获取任务所需的怪物列表，并过滤掉 Boss（Boss 由固定事件放置，不应出现在普通怪物格子中）
      const questMonsters = await getQuestRequiredMonsters(areaId, true);
      areaConfig = getAreaConfig();
      const bossPool = areaConfig.bossPool;
      questNormalMonsters = questMonsters.filter(id => !bossPool.includes(id));
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: `进入探索区域失败：区域关键内容查询异常，已中止本次进入且未落库（areaId=${areaId}）`,
        characterId: currentCharacterId.value ?? undefined,
      });
      throw err;
    }

    // 4. 调用纯函数生成网格
    const newGrid = generateGrid({
      size: GRID_SIZE,
      eventProbability: areaConfig.eventProbability,
      monsterPool: areaConfig.monsterPool,
      bossPool: areaConfig.bossPool,
      questNormalMonsters
    });

    // 5. 找到起点并更新状态（P15-955：currentAreaId 延后到关键内容齐备后才赋值，失败路径无需回滚）
    const startPos = findStartPosition(newGrid);
    // P18-016 修复：换新网格前收口清理旧区域的挂起态（战斗格 / 战前位置 / 事件格 / 事件登记表）。
    // ExplorationView 切区域是直接调 enterArea、不经过 reset()，旧坐标会一直指向另一区域的
    // 同坐标格，迟到的 COMBAT_END 会把新区域那一格误标 completed（Boss 格直接判通关）。
    clearPendingStates();
    currentAreaId.value = areaId;
    grid.value = newGrid;
    playerPosition.value = startPos;
    visitedCells.value = DEFAULT_VISITED_CELLS; // P5-014 修复：统一默认值
    campUsed.value = false;
    bossDefeated.value = false;
    explorationComplete.value = false;
    isExploring.value = true;

    // 6. 更新可访问状态
    refreshGrid();

    // 7. 持久化
    await persistState();

    // 8. 发射 UI/音效事件
    eventBus.emit(GameEvents.EXPLORATION_START, { characterId: currentCharacterId.value, areaId });

    // 获取地点数据并发射区域进入事件
    const location = await crossModuleQuery.getLocationData(areaId);
    if (location) {
      // P17-029 修复：载荷瘦身——P3 BIZ-7 曾保留完整 location 对象供"未来区域
      // 名称提示"，现按最小信号口径改为 locationId + locationName（展示用名称），
      // 不再携带完整业务对象
      eventBus.emit(GameEvents.ZONE_ENTERED, { locationId: areaId, locationName: location.name });
    }

    // 9. 记录冒险日志
    const areaName = currentAreaConfig.value?.name || '未知区域';
    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'exploration',
      message: `开始探索：${areaName}`,
      icon: 'game-icons:treasure-map'
    });
  }

  // ==================== Action：探索格子 ====================

  /**
   * 揭示指定坐标的格子并触发对应事件。
   *
   * 处理逻辑分为三条路径：
   * 1. 怪物/BOSS 格子 → 触发战斗，挂起等待 COMBAT_END 事件回调
   * 2. 商店/任务板 → 可直接交互，发射探索事件通知 UI 打开对应面板
   * 3. 宝箱/陷阱/事件/营地 → 立即结算效果（物品/伤害/随机事件/恢复）
   *
   * @param x - X 坐标
   * @param y - Y 坐标
   * @returns 是否成功揭示
   */
  async function revealGrid(x: number, y: number): Promise<boolean> {
    const cell = grid.value[y]?.[x];
    // 允许 accessible 的格子（新探索）以及已探索但未完成的格子（商店/任务板/未击败怪物）交互
    if (!cell || (!cell.accessible && !cell.explored) || cell.completed) {
      return false;
    }

    const characterStore = useCharacterStore();
    const inventoryStore = useInventoryStore();

    // ===== 路径 1：怪物/BOSS 格子 → 触发战斗 =====
    if (cell.type === 'monster' || cell.type === 'boss') {
      // 阶段四：Boss 封印防御——movePlayer 已检查，但 revealGrid 作为公共入口
      // （revealAllCells/控制台）可能被直接调用，此处二次拦截避免绕过封印
      if (cell.type === 'boss' && cell.sealed && !bossSealBroken.value) {
        return false;
      }
      // P3-137 阶段 0.7 + 阶段 3：兜底 ID 使用新命名规范
      // 优先取当前区域怪物池/Boss 池首个 ID 作为兜底，避免硬编码
      const areaConfig = getAreaConfig();
      const battleId = cell.monsterId || (cell.type === 'boss'
        ? (areaConfig.bossPool[0] ?? 'boss_dragon_whelp')
        : (areaConfig.monsterPool[0] ?? 'mob_gnoll'));
      triggerBattle(battleId);
      // 记录待处理的战斗格子，COMBAT_END 事件回调会消费此坐标（含区域归属，见 pendingBattleCell）
      pendingBattleCell.value = { x, y, areaId: currentAreaId.value };
      // P18-017 修复（反转 P15-613 的落库时机）：怪物/Boss 格触发战斗时**不**落库位置推进。
      // 战斗状态本身不入档（runtime_combatLogs 只存日志），刷新页面必然丢战斗，
      // 若把"已推进到怪物格"先行落库，恢复后玩家会站在未击败的怪物格上：
      // 点当前格只放行 shop/board/rest（movePlayer 直接返回 false），必须先走开再走回来
      // 才能重新挑战，且 previousPosition 已丢失。改为不落库后，DB 始终是"战前位置 +
      // 未揭示怪物格"，恢复后重新踏入即可再战（本场战斗未结算，不构成刷取）；
      // 战斗结果确定后由 onBattleResult 按胜/败落库最终位置与格子状态。
      return true;
    }

    // ===== 路径 2：商店/任务板 → 发射交互事件 =====
    if (cell.type === 'shop' || cell.type === 'board') {
      // P7-014 修复：shop/board 在 placeFixedEvents 时已设 visited:true，无需重复计数
      cell.explored = true;
      cell.visited = true;

      refreshGrid();

      const interactionId = cell.type === 'shop' ? assignedShopId.value : 'board_main';
      eventBus.emit(GameEvents.EXPLORATION_CELL_EXPLORED, {
        characterId: currentCharacterId.value,
        x,
        y,
        cellType: cell.type,
        interactionId
      });

      // 同步通知已注册的 UI 回调（替代 EventBus 跨模块监听）
      uiCallbacks.value?.onCellExplored?.({ cellType: cell.type, interactionId });

      await persistState();
      return true;
    }

    // ===== 路径 3：宝箱/陷阱/事件/营地 → 立即结算 =====
    // 已探索且已完成的格子不允许再次交互
    if (cell.explored && cell.completed) {
      return false;
    }

    // P11-204 修复：未完成的多选项事件格不重新生成事件
    // P14-502 修复：仅阻塞 pendingEventCell 指向的那一格，不阻塞其他事件格
    // P15-611 修复：登记表命中的格子优先重投登记的原事件（关闭弹窗=未处理，同格不可重摇新事件）；
    // 无登记数据时（如分发方未携带事件数据）保留原 pendingEventCell 守卫静默阻塞的兜底行为
    if (cell.type === 'event' && cell.explored && !cell.completed) {
      const pendingEvent = pendingEvents.value.get(`${x},${y}`);
      if (pendingEvent) {
        uiCallbacks.value?.onMultiOptionEvent?.(pendingEvent);
        return false;
      }
      if (
        pendingEventCell.value &&
        pendingEventCell.value.x === x && pendingEventCell.value.y === y
      ) {
        return false;
      }
    }

    const isFirstVisit = !cell.explored;
    const wasVisited = cell.visited;
    cell.explored = true;
    cell.visited = true;
    if (isFirstVisit) visitedCells.value++;

    // P20-028 修复：即时结算格改为「先落库成功再发奖」（与 P19-024 markZoneCompleted 同口径）。
    // 原顺序是 dispatchCellEvent 先发奖（宝箱 addItem、祭坛 gainExp、营地回血…），落库推迟到
    // 本方法末尾，写库失败 → 重载后该格 explored=false，同一格的奖励可以再领一次。
    // 现在 explored 先落库：失败即回滚内存态（含 visitedCells 计数），本次不发奖、也不上报
    // 探索任务进度，玩家可重新点击该格。
    if (!(await safePersistState())) {
      if (isFirstVisit) {
        cell.explored = false;
        visitedCells.value--;
      }
      cell.visited = wasVisited;
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'exploration',
        message: '探索进度未能保存，该格奖励暂未发放，请稍后重试',
        icon: 'game-icons:warning'
      });
      return false;
    }

    if (isFirstVisit) {
      // P3-149：探索新格触发 explore 任务进度
      // P20-028：挪到落库成功之后，避免回滚后同一格重复累加 explore 任务进度
      await useQuestStore().onCellExplored(currentAreaId.value ?? undefined);
    }

    // P9-036 修复：记录事件格坐标，供 applyEventChoice 精确定位
    if (cell.type === 'event') {
      pendingEventCell.value = { x, y };
    }

    // 通过事件处理器注册表分发格子事件（ARCH-11 修复）
    // 处理逻辑迁移至 events.ts 的 cellEventHandlers，store.ts 不再硬编码每个 cell 类型。
    // 必须在 updateAccessibleCells 之前完成，否则 completed 状态无法通过浅拷贝同步到新网格中。
    const cellResult = await dispatchCellEvent(cell.type, {
      cell,
      characterStore,
      inventoryStore,
      areaConfig: getAreaConfig(),
      uiCallbacks: uiCallbacks.value,
      characterId: currentCharacterId.value,
      campUsed: campUsed.value
    });

    if (cellResult.completed) {
      cell.completed = true;
    }
    // P15-611 修复：登记多选项事件数据，该格在玩家做出选择前保持 pending（重投原事件、禁重摇）
    if (cell.type === 'event' && cellResult.pendingEvent) {
      pendingEvents.value.set(`${x},${y}`, cellResult.pendingEvent);
    }
    if (cellResult.campUsed) {
      campUsed.value = true;
      await persistState();
    }
    if (cellResult.shouldHandleDeath) {
      // BIZ-9 修复：探索中死亡需手动触发 handleDeath（战斗中由 endCombat 统一处理）
      // 先更新网格状态以反映 cell.completed，再触发死亡处理
      refreshGrid();
      // P18-018 修复：死亡分支同样要收口完成判定（与本方法正常路径、onBattleResult 胜/败
      // 路径同口径）。
      // 上面已把最后一格置 explored 并递增 visitedCells，漏调 checkCompletion 会让
      // 「只剩最后一格未探索时被打死」的区域永久停留「未完成」，completedZones 不回写，
      // 下游解锁链受影响（此后不再有成功移动，也没有任何路径会重算 explorationComplete）
      await checkCompletion();
      await persistState();
      await characterStore.handleDeath();
      return true;
    }

    // 更新可访问格子（浅拷贝会将上面设置的 completed 状态同步到新网格）
    refreshGrid();

    // 发射格子探索事件
    eventBus.emit(GameEvents.EXPLORATION_CELL_EXPLORED, {
      characterId: currentCharacterId.value,
      x,
      y
    });

    // 同步通知已注册的 UI 回调（无 cellType 的普通格子探索）
    uiCallbacks.value?.onCellExplored?.({});

    await checkCompletion();
    await persistState();
    return true;
  }

  // ==================== Action：玩家移动（阶段二） ====================

  /**
   * 玩家实体化移动到 4 邻域可通行格（阶段二主入口）。
   *
   * 校验链：目标格存在 → 非战斗挂起 → 4 邻域 + isPassable → 目标格类型分发。
   * 落点决策（用户确认：立即推进，失败时回退）：
   *   - 怪物/Boss：先记录 previousPosition 并推进 playerPosition 到目标格，再调 revealGrid
   *     触发战斗；胜利保持位置，失败/逃跑由 onBattleResult 回退到 previousPosition。
   *   - 商店/任务板/营地/宝箱/陷阱/事件/空地：推进 playerPosition 后调 revealGrid 结算。
   *   - 点击玩家当前格：仅驻留格（商店/任务板/营地）允许打开面板，不消耗移动。
   *
   * revealGrid 保留旧 accessible||explored 校验作为兼容入口（revealAllCells/控制台），
   * movePlayer 通过 isPassable 把关后确保目标格 accessible=true 以通过 revealGrid 入口。
   *
   * @param x - 目标格 X 坐标
   * @param y - 目标格 Y 坐标
   * @returns 是否成功移动（触发战斗/结算事件）
   */
  async function movePlayer(x: number, y: number): Promise<boolean> {
    const cell = grid.value[y]?.[x];
    if (!cell) return false;

    // 战斗未结束时拒绝新移动，防止状态错乱
    if (pendingBattleCell.value) return false;

    // 点击玩家当前格：仅驻留格（商店/任务板/营地）允许打开面板，不消耗移动
    if (x === playerPosition.value.x && y === playerPosition.value.y) {
      if (cell.type === 'shop' || cell.type === 'board' || cell.type === 'rest') {
        return revealGrid(x, y);
      }
      return false;
    }

    // 移动校验：4 邻域 + isPassable（墙判断 + 隐藏房间未揭示拦截）
    if (!isPassable(grid.value, playerPosition.value, { x, y })) return false;

    // 阶段四：Boss 封印判定——未解锁时不推进位置、不触发战斗
    // UI 层（ExplorationView）通过 bossSealBroken computed 判断是否显示封印提示
    if (cell.type === 'boss' && cell.sealed && !bossSealBroken.value) {
      return false;
    }

    // 未击败的怪物/Boss：立即推进，记录 previousPosition 供战斗落点回退
    if ((cell.type === 'monster' || cell.type === 'boss') && !cell.completed) {
      previousPosition.value = { ...playerPosition.value };
      playerPosition.value = { x, y };
      // 确保 revealGrid 入口校验通过（isPassable 已确认可通行）
      cell.accessible = true;
      await revealGrid(x, y); // 触发战斗，设置 pendingBattleCell
      return true;
    }

    // 其他格（含已击败怪物/已开宝箱等 completed 格）：推进位置后结算
    // completed 格 revealGrid 入口拒绝（无事件），但位置推进成功，玩家可穿过已清理区域
    const from = { ...playerPosition.value };
    playerPosition.value = { x, y };
    cell.accessible = true;
    // P21-053：记录调用前的落库失败标记，用于区分 revealGrid 返回 false 的两种原因
    const persistFailedBefore = persistFailed.value;
    const revealed = await revealGrid(x, y);
    // P9-034 修复：revealGrid 对 completed 格返回 false，但仍需刷新视线以更新可见区域
    // P15-613 修复：revealGrid 未接管结算（返回 false）时其内部不会 persistState，
    // 位置推进需在此单独落库，否则刷新后 playerPosition 回退至上一持久格；
    // revealed=true 时 revealGrid 各路径已自行持久化，不重复落库
    if (!revealed) {
      // P21-053 修复：revealGrid 的 false 有两种含义——① completed 格无事件（正常穿过）；
      // ② 即时结算格落库失败，其内部已把该格回滚成未探索（P20-028）。原实现在 ② 之下仍
      // `persistState()`，把 :848 已推进的 playerPosition 写到刚回滚成未探索的格上，DB 出现
      // 「玩家站在未探索格上」；该格非驻留格时下一次 movePlayer 直接 return false，
      // P20-028 那句「请稍后重试」根本无从执行，必须走开再走回才能恢复。
      // 两种 false 用「本次调用是否新产生落库失败」区分：仅 ② 会让 persistFailed 由 false 翻真。
      if (persistFailed.value && !persistFailedBefore) {
        playerPosition.value = from;
        refreshGrid();
        return false;
      }
      refreshGrid();
      await persistState();
    }
    return true;
  }

  // ==================== Action：战斗结果 ====================

  /**
   * 处理战斗结果（供 COMBAT_END 事件监听调用）。
   *
   * 三条分支（阶段二新增位置回退）：
   * - 胜利 → 格子标记已完成/不可访问，Boss 格额外设置 bossDefeated 标志；
   *   playerPosition 保持怪物格（movePlayer 已推进），清空 previousPosition。
   * - 失败/逃跑 → 揭示格子内容，保留 monsterId 允许再次挑战；
   *   playerPosition 回退到 previousPosition（原位），清空 previousPosition。
   * - 无 previousPosition（兼容旧路径直接调 revealGrid 触发的战斗）→ 位置不变。
   *
   * @param victory - 是否胜利
   */
  async function onBattleResult(victory: boolean): Promise<void> {
    const cellCoords = pendingBattleCell.value;
    if (!cellCoords) return;

    // P18-016 修复：战斗结果必须属于登记时的同一张网格。区域切换已在 enterArea 清理挂起态，
    // 此处是最后一道守卫（例如挂起期间 init 从 DB 重载了另一区域的网格）：
    // 按裸坐标套用会把新区域同坐标格误标 completed，Boss 格更会直接判通关并回写 completedZones。
    if (cellCoords.areaId !== currentAreaId.value) {
      errorReporter.report(new Error('战斗结果与挂起战斗格不属于同一区域'), 'manual', {
        context: `战斗结果区域归属不符，已丢弃（登记=${cellCoords.areaId}，当前=${currentAreaId.value}）`,
        characterId: currentCharacterId.value ?? undefined,
        x: cellCoords.x,
        y: cellCoords.y,
      });
      clearPendingStates();
      return;
    }

    const { x, y } = cellCoords;
    const cell = grid.value[y]?.[x];

    if (!cell) {
      pendingBattleCell.value = null;
      previousPosition.value = null;
      return;
    }

    if (victory) {
      // 战斗胜利：标记格子为已探索
      if (cell.type === 'boss') {
        bossDefeated.value = true;
      }
      if (!cell.explored) {
        cell.explored = true;
        cell.visited = true;
        visitedCells.value++;
        // P3-149：探索新格触发 explore 任务进度
        await useQuestStore().onCellExplored(currentAreaId.value ?? undefined);
      }
      cell.completed = true; // 击败后标记为已完成，前端显示褪色
      cell.accessible = false;
      // 胜利保持 playerPosition（已在怪物格），清空 previousPosition
      previousPosition.value = null;

      refreshGrid();
      await checkCompletion();
      await persistState();
    } else {
      // 战斗失败或逃跑：揭示格子内容，但保持可再次挑战
      if (!cell.explored) {
        cell.explored = true;
        cell.visited = true;
        visitedCells.value++;
        // P6-101 修复：战斗失败/逃跑不应触发 explore 任务进度（仅胜利才算探索成功）
      }
      // 失败/逃跑：回退到 previousPosition（movePlayer 记录的原位）
      if (previousPosition.value) {
        playerPosition.value = { ...previousPosition.value };
        previousPosition.value = null;
      }
      refreshGrid();
      // P9-092 修复：失败路径也触发 checkCompletion，确保已满足条件时能正确标记探索完成
      await checkCompletion();
      await persistState();
    }

    pendingBattleCell.value = null;
  }

  // ==================== Action：触发战斗 ====================

  /** 触发战斗事件（通过 EventBus 通知战斗模块） */
  function triggerBattle(monsterId: string): void {
    const areaConfig = getAreaConfig();
    const areaLevel = areaConfig.level;
    const lootPool = areaConfig.lootPool ?? null;

    eventBus.emit(GameEvents.EXPLORATION_BATTLE_TRIGGERED, {
      characterId: currentCharacterId.value,
      eventData: { monsterId, areaLevel, lootPool }
    });

    // 同步通知已注册的 UI 回调（替代 EventBus 跨模块监听）
    uiCallbacks.value?.onBattleTriggered?.({ eventData: { monsterId, areaLevel, lootPool } });
  }

  // ==================== Action：结束探索 ====================

  /** 重置探索内存状态（兼容旧 reset() API） */
  function reset(): void {
    const hadActiveExploration = currentAreaId.value !== null;

    // P19-025：内存态收口到 clearRuntimeState（与 init 无存档分支 / dispose 同一子集）
    clearRuntimeState();

    eventBus.emit(GameEvents.EXPLORATION_END, { characterId: currentCharacterId.value });

    // 只在真正有探索进行中时才记录日志
    if (hadActiveExploration) {
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'exploration',
        message: '探索结束',
        icon: 'game-icons:entry-door'
      });
    }
  }

  /** 退出探索（reset 的别名，保留以兼容外部旧调用） */
  function exitExploration(): void {
    reset();
  }

  // ==================== 内部处理：营地、事件选择（ARCH-11 修复后物品/陷阱/随机事件逻辑迁移至 events.ts） ====================

  /**
   * 应用多选项事件中玩家选择的选项效果
   *
   * 玩家在多选项事件弹窗中选择某个选项后，UI 调用此方法应用对应效果。
   * 通过 effectHandlers 注册表分发，避免硬编码每个效果类型的 switch。
   *
   * @param choice - 玩家选择的事件选项
   */
  async function applyEventChoice(choice: EventChoice): Promise<void> {
    // P15-982 修复：结算进行中的重入调用直接拒绝，保证同一事件实例只结算一次
    // （选择守卫方案而非"先标完成再应用效果"：单纯调序只封住格子占位窗口，
    // 效果重复结算路径仍在；守卫从源头串行化，改动最小且覆盖所有入口）
    if (eventChoiceApplying.value) return;
    eventChoiceApplying.value = true;
    try {
      await settleEventChoice(choice);
    } finally {
      eventChoiceApplying.value = false;
    }
  }

  /** applyEventChoice 的无守卫内部实现（P15-982 拆出，仅由守卫包装调用） */
  async function settleEventChoice(choice: EventChoice): Promise<void> {
    const characterStore = useCharacterStore();
    const handlerCtx: ExplorationContext = {
      characterStore,
      inventoryStore: useInventoryStore(),
      areaConfig: getAreaConfig(),
      uiCallbacks: uiCallbacks.value,
      characterId: currentCharacterId.value
    };

    // P17-007 修复：先结算选项代价（风险，如"献祭生命"的扣血），
    // 代价致死时不再发放收益（原实现只结算收益，风险选项无风险）
    let shouldHandleDeath = false;
    if (choice.cost) {
      shouldHandleDeath = await applyEventEffect(choice.cost.type, handlerCtx, choice.cost.amount);
    }
    if (!shouldHandleDeath) {
      // 通过效果处理器注册表分发（ARCH-11 修复）
      // P2 TS-6 修复：参数类型已使用 EventChoice，effect.type 已是 RandomEventEffectType，消除断言
      const { type, amount } = choice.effect;
      shouldHandleDeath = await applyEventEffect(type, handlerCtx, amount);
    }

    // P5-013 修复：玩家做出选择后，标记当前格子为已完成
    // P9-036 修复：优先使用 pendingEventCell 精确定位事件格，替代全网格搜索
    const coords = pendingEventCell.value;
    const pos = playerPosition.value;
    const cell = coords
      ? grid.value[coords.y]?.[coords.x]
      : grid.value[pos.y]?.[pos.x];

    // P15-611 修复：玩家已做出选择，事件结算完成后解除该格的 pending 登记
    if (cell && cell.type === 'event' && !cell.completed) {
      cell.completed = true;
      pendingEvents.value.delete(`${cell.x},${cell.y}`);
      refreshGrid();
      await persistState();
    } else if (!cell || cell.type !== 'event') {
      // 兜底：pendingEventCell 未记录时搜索整个 grid 找到第一个未完成的事件格
      let targetCell: ExplorationCell | null = null;
      for (const row of grid.value) {
        for (const c of row) {
          if (c.type === 'event' && !c.completed) {
            targetCell = c;
            break;
          }
        }
        if (targetCell) break;
      }
      if (targetCell) {
        targetCell.completed = true;
        pendingEvents.value.delete(`${targetCell.x},${targetCell.y}`);
        refreshGrid();
        await persistState();
      }
    }
    pendingEventCell.value = null;

    if (shouldHandleDeath) {
      // BIZ-9 修复：探索中死亡需手动触发 handleDeath
      await characterStore.handleDeath();
      return;
    }

    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'info',
      message: `选择：${choice.label}`,
      icon: choice.icon || 'game-icons:choice'
    });
  }

  /**
   * 使用营地休息，恢复全部生命值和法力值
   *
   * 通过 cellEventHandlers.rest 注册表分发，复用与 revealGrid 路径 3 相同的恢复逻辑。
   * 营地只能使用一次：campUsed 已为 true 时直接返回。
   * P13-007 修复：非营地格调用时直接返回，避免状态不一致。

  /**
   * 清除挂起的事件格坐标
   *
   * P13-004 修复：多选项事件弹窗关闭（未选择选项）时调用，
   * 防止 pendingEventCell 残留导致事件格永久不可交互。
   */
  function clearPendingEventCell(): void {
    pendingEventCell.value = null;
  }

  /**
   * 使用营地休息，恢复全部生命值和法力值
   */
  async function useCamp(): Promise<void> {
    if (campUsed.value) {
      return;
    }

    // P13-007 修复：校验玩家当前格子是否为营地类型
    const pos = playerPosition.value;
    const currentCell = grid.value[pos.y]?.[pos.x];
    if (!currentCell || currentCell.type !== 'rest') {
      return;
    }

    const characterStore = useCharacterStore();
    // 通过事件处理器注册表分发营地事件（ARCH-11 修复）
    // 传入最小 cell 对象（rest handler 不依赖坐标等字段）
    const result = await dispatchCellEvent('rest', {
      cell: { x: 0, y: 0, type: 'rest', explored: true, accessible: false, visited: true },
      characterStore,
      inventoryStore: useInventoryStore(),
      areaConfig: getAreaConfig(),
      uiCallbacks: uiCallbacks.value,
      characterId: currentCharacterId.value,
      campUsed: campUsed.value
    });

    if (result.campUsed) {
      campUsed.value = true;
      // P8-021 修复：通过 playerPosition 获取真实营地格并标记 completed
      // P12-011 修复：仅当当前格为 rest 类型时才标记 completed，避免误标记非营地格
      const pos = playerPosition.value;
      const cell = grid.value[pos.y]?.[pos.x];
      if (cell && cell.type === 'rest') {
        cell.completed = true;
        refreshGrid();
      }
      await persistState();
    }
  }

  // ==================== 跨模块监听（COMBAT_END / CHARACTER_LEVEL_UP） ====================

  /**
   * P21-014：升级后按**当前**角色等级重建当前区域的战利品池
   *
   * 战利品池在进区 / 读档时以当时的角色等级求值（P17-011 把装备钳制到可穿戴等级），
   * 而 `loadAreaConfig` 只由 `enterArea` / `init` 调用，升级不触发重建 →
   * 同区连续练级时装备等级上限冻结在进入时刻，越练越不出新装备。
   *
   * 刻意只重建 `lootPool`：`itemPool` 是 P15-615 明确落库的**奖励池快照**，
   * 随探索格逐格消耗，重建等于把已领走的奖励补回来，故不在此触碰。
   */
  async function refreshLootPoolOnLevelUp(): Promise<void> {
    const areaId = currentAreaId.value;
    if (!areaId || !currentAreaConfig.value) return;
    try {
      const location = await crossModuleQuery.getLocationData(areaId);
      if (!location) return;
      // 复用 buildAreaConfig，与进区走同一条构造路径（等级 / 职业语境同源），只采纳 lootPool
      const rebuilt = await buildAreaConfig(location);
      // 期间可能已切区 / 退出探索：仍指向原区域才写回，避免把上一区域的池子盖进来
      if (currentAreaConfig.value && currentAreaId.value === areaId) {
        currentAreaConfig.value.lootPool = rebuilt.lootPool;
      }
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: '升级后刷新战利品池失败，掉落装备等级上限仍按进入区域时的等级',
        areaId,
      });
    }
  }

  /** 监听战斗结束 / 角色升级事件，处理探索中的战斗结果与战利品池刷新。
   *
   * 使用分组订阅（'exploration'），便于在 dispose() 中一次性清理所有监听器，
   * 避免角色切换或组件重挂载时监听器累积导致的状态错乱（EXP-1 修复）。
   */
  function setupCrossModuleListeners(): void {
    // 先清理旧监听器，确保 init 多次调用时不会累积（EXP-1）
    eventBus.clearGroup('exploration');
    eventBus.onGroup('exploration', GameEvents.COMBAT_END, (data: { result: string }) => {
      const isVictory = data.result === 'victory';
      onBattleResult(isVictory);
    });
    // P21-014：升级即时刷新战利品池（fire-and-forget，失败已在 errorReporter 暴露）
    eventBus.onGroup('exploration', GameEvents.CHARACTER_LEVEL_UP, () => {
      void refreshLootPoolOnLevelUp();
    });
  }

  // ==================== 调试 / 开发用 ====================

  /**
   * 揭示当前探索区域的所有格子（调试/控制台命令专用）
   * 构建全新网格对象，将所有格子的 explored/visited 设为 true，accessible 设为 false
   *
   * P15-954 修复：不再静默 `bossDefeated = true` 后按"已通关"落库。
   * 选中方案：保留调试命令"揭示全图 + 视为通关"的语义，但对网格中尚未处理的 boss 格
   * 复用真实胜利链路的任务推进入口 `questStore.onEnemyKilled`
   * （与 combat/store.ts endCombat 胜利分支的击杀上报为同一入口），
   * 使 Boss 击杀类任务目标随"通关"一起推进，并同步把 boss 格标记 completed（与 onBattleResult 胜利一致）。
   *
   * 选择理由：
   * - 备选方案"含未击败 Boss 时拒绝置通关"会让 revealAll 在所有含 Boss 区域失效
   *   （调试命令的本意就是跳过探索流程），且仍需处理"已揭示但未通关"的半状态落库；
   * - 本方案只需复用单个已导出的 quest 进度入口，落库状态与任务进度自洽。
   * - 边界说明：Boss 掉落与普通怪物击杀仍由战斗结算链路（handleLoot / onEnemyKilled）负责，
   *   调试命令不复制战斗掉落路径，避免与真实战斗重复发奖。
   */
  async function revealAllCells(): Promise<void> {
    if (!currentAreaId.value || grid.value.length === 0) {
      console.warn('[探索] 当前没有激活的探索区域');
      return;
    }

    // P15-954：先记录通关前状态，判断 boss 格是否为"本次才视为被击败"
    const hadBossDefeated = bossDefeated.value;
    const areaConfig = getAreaConfig();
    // 本次才视为被击败的 boss 格（原网格中尚未 completed），其击杀需按真实胜利链路上报任务模块
    const pendingBossIds = hadBossDefeated ? [] : grid.value
      .flat()
      .filter(cell => cell.type === 'boss' && !cell.completed)
      .map(cell => cell.monsterId ?? areaConfig.bossPool[0] ?? 'boss_dragon_whelp');

    // 构建全新网格 — 每个 cell 都是新对象，确保 Vue computed 能追踪到引用变化
    const newGrid: ExplorationCell[][] = grid.value.map(row =>
      row.map(cell => ({
        ...cell,
        explored: true,
        visited: true,
        accessible: false,
        // P15-954：本次被视为击败的 boss 格与 onBattleResult 胜利分支一致标记 completed，
        // 避免之后再次点击 boss 格重复触发战斗并二次推进击杀任务
        completed: cell.completed || (cell.type === 'boss' && !hadBossDefeated),
      }))
    );

    grid.value = newGrid;
    visitedCells.value = GRID_SIZE * GRID_SIZE;
    // P6-100 修复：revealAllCells 同时设置 bossDefeated，使 checkCompletion 能正常触发
    // P15-954：置位前先把未处理 boss 格的击杀上报给任务模块，保证任务链与"已通关"落库一致
    for (const bossId of pendingBossIds) {
      await useQuestStore().onEnemyKilled(bossId);
    }
    bossDefeated.value = true;
    await checkCompletion();
    await persistState();
  }

  // ==================== 清洁 ====================

  /** 清理资源：清除探索模块的所有 EventBus 监听器与 UI 回调，重置挂起状态（EXP-2 修复）
   *
   * P4-018 说明：dispose() 清除 COMBAT_END 监听后不会自动重挂。
   * 调用方（GameBootstrap）须确保 dispose 后重新调用 init() 才能恢复监听。
   * 当前架构中 dispose 仅在角色切换/退出时调用，随后 init 会被重新调用，
   * 属于配对使用模式。若未来出现 dispose 后不 init 但继续探索的场景，需显式重调 init。
   */
  function dispose(): void {
    // 1. 清理 EventBus 监听器（分组订阅一次性移除，避免监听器累积）
    eventBus.clearGroup('exploration');

    // 2. 清理 UI 回调
    uiCallbacks.value = null;

    // 3. 清空运行时内存态（P19-025：含挂起态 + 区域配置 + 商店分配，与 reset 同一子集。
    //    原先只清挂起态，角色切换后 currentAreaConfig / assignedShopId 残留为上一角色的值）
    clearRuntimeState();
  }

  // ==================== 导出 ====================

  return {
    // 响应式状态
    currentAreaId,
    grid,
    campUsed,
    isExploring,
    playerPosition,
    visitedCells,
    bossDefeated,
    explorationComplete,
    pendingBattleCell,
    // P15-1022：持久化失败标记，供视图在重新 init 回滚时提示玩家
    persistFailed,
    // 计算属性
    state,
    hasStartedExploration,
    hasIncompleteExploration,
    bossSealBroken,
    getGridCell,
    // P21-014：区域配置读取入口（含升级后即时重建的 lootPool），供战斗取池与测试观测
    getAreaConfig,

    // Action（核心流程）
    init,
    enterArea,
    revealGrid,
    movePlayer,
    revealAllCells,
    onBattleResult,
    triggerBattle,
    reset,
    exitExploration,
    useCamp,
    applyEventChoice,
    // P13-004 修复：清除挂起事件坐标（多选项事件弹窗关闭时调用，防止事件格永久阻塞）
    clearPendingEventCell,
    // P15-1012 修复：导出既有持久化收口函数，供角色登出流程在清空
    // currentCharacterId 之前 await 末次探索进度落库
    persistState,
    // P15-1022：清除持久化失败标记（视图提示后调用）
    clearPersistError,

    // 生命周期
    dispose,

    // 回调注册（替代 EventBus 跨模块数据事件）
    registerUICallbacks,
    unregisterUICallbacks
  };
});
