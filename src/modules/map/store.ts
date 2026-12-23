/**
 * 地图模块状态管理层（Store 核心架构）
 *
 * Store 是地图数据的唯一持有者，Action 负责编排：
 *   调纯函数 → 更新 Store 状态 → 调 DB 持久化 → emit 事件通知 UI
 */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { MapState, MapView, LocationData, MapZone, ZoneCompletionResult, ZoneRewards } from './types';
import {
  getLocationById,
  isLocationAccessible,
  getLocationsByContinent,
  getZoneStatus,
  getUnlockedZonesAfterCompletion,
  computeZoneCompletionRewards,
  clamp
} from './service';
import { mapDbService } from './db';
import { errorReporter } from '@/utils/errorReport';
import { useGameStore } from '@/modules/game';
import { useCharacterStore } from '@/modules/character/store';
import { useLogStore } from '@/modules/log/store';
import { generateLogId } from '@/modules/log/service';

/** 缩放边界常量 */
const ZOOM_MIN = 1;
const ZOOM_MAX = 5;

/** 平移边界常量 */
const PAN_MIN = -50;
const PAN_MAX = 50;

/** 默认地图视图 */
const DEFAULT_MAP_VIEW: MapView = {
  zoomLevel: 1,
  panX: 0,
  panY: 0,
};

/**
 * 深冻结对象，递归冻结所有嵌套对象和数组，防止外部 mutate
 *
 * P9-087 修复：Object.freeze 仅冻结顶层，嵌套对象（如 view、unlockedZones 数组）仍可被修改。
 * 使用 deepFreeze 确保返回的状态对象在所有层级上不可变。
 */
function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  const keys = Object.keys(obj as Record<string, unknown>);
  for (const key of keys) {
    const val = (obj as Record<string, unknown>)[key];
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}


/**
 * 地图状态存储
 */
export const useMapStore = defineStore('map', () => {
  // ==================== 状态 ====================
  /** 当前地图状态 */
  const state = ref<MapState>({
    view: { ...DEFAULT_MAP_VIEW }
  });

  /** 地点数据缓存（全局共享，所有角色共用） */
  const locations = ref<Map<string, LocationData>>(new Map());

  /** 当前角色 ID（P3-153 扩展：收敛到 GameStore 只读 computed 代理） */
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);

  /** 当前选中的地点 */
  const currentLocation = ref<LocationData | null>(null);

  /** 模块是否已完成初始化 */
  const initialized = ref(false);

  /**
   * 当前内存态 `state` 所属的角色 ID（P21-025 同代校验的代次标记）
   *
   * `currentCharacterId` 是 GameStore 的只读 computed，切角色时**立即**指向新角色，
   * 而 `state` 要到 `initialize(newCid)` 的多层 await 之后才被换成新角色的存档
   * （`useGameActions.ts` 的 `setCurrentCharacterId` 先于 `gameBootstrap.initialize`，
   * 其间隔着 bootstrap 四层 `Promise.all`）。这段窗口内任何落库都会把**旧角色的整份
   * 解锁 / 通关集合**写进**新角色**的记录（`map/db.ts` 的 unlockedZones / completedZones
   * 是整字段覆盖），且覆盖写不可回滚。
   *
   * 只在 `initialize` 完成状态换页后置位、`clearUIState` 清空，因此它表达的是
   * 「这份内存态是为谁加载的」，与「当前选中的是谁」分开记账。
   */
  const stateOwnerCharacterId = ref<string | null>(null);

  /**
   * 地图状态持久化失败标记（P21-054 残余缺口收口）
   *
   * 口径与 `exploration/store.ts` 的 `persistFailed`、`inventory/store.ts` 的
   * `persistError` 对齐：地图侧此前所有写库失败只进 errorReporter，UI 无从提示，
   * 玩家看到「已通关 / 已解锁」而重载后回退，却不知为何回退。
   *
   * 只在**真实写库异常**时置真（成功即复位）；P21-025 的同代拦截**不**置真 ——
   * 那一次写库本就该被丢弃，内存态属于另一个角色，标记它会让下一个玩家看到误导性提示。
   */
  const persistFailed = ref(false);

  // ==================== 计算属性 ====================
  // P15-617 说明：getView 为未接线的 store 级视图读口。生产视图 MapView.vue 使用组件本地
  // zoomLevel/panX/panY ref 管理视图，不读取本计算属性。当前仅单元测试覆盖，保留作 API 契约。
  const getView = computed(() => state.value.view);
  const getCurrentLocation = computed(() => currentLocation.value);

  // ==================== 持久化 ====================
  /**
   * 同代校验：内存态是否仍属于当前选中的角色（P21-025）
   *
   * 判定依据见 `stateOwnerCharacterId` 注释 —— 切角色到 `initialize` 换页完成之间，
   * `currentCharacterId` 已指向新角色而内存 `state` 仍是旧角色的，此时写库会把旧角色
   * 的整份解锁 / 通关集合覆盖进新角色的记录（`map/db.ts` 的整字段覆盖写不可回滚），
   * 故一律中止并上报，由调用方走既有的落库失败回滚分支。
   *
   * `stateOwnerCharacterId` 为 null（本模块从未 `initialize`，或已被 `clearUIState` 清空）
   * 时无从判定代次，保持原行为放行 —— 该形态下内存态是空默认值而非某个具体角色的存档，
   * 不构成跨角色覆盖。
   *
   * @param action - 落库动作的中文描述，用于上报上下文
   * @returns true 可继续落库；false 已判定跨代，调用方须放弃本次写库
   */
  function isStateSameGeneration(action: string): boolean {
    const owner = stateOwnerCharacterId.value;
    if (owner === null || owner === currentCharacterId.value) return true;
    errorReporter.report(new Error('地图状态代次不一致，已中止落库'), 'manual', {
      context: `地图${action}已中止：内存态属于角色 ${owner}，当前角色为 ${currentCharacterId.value}，已避免跨角色覆盖写`,
      characterId: currentCharacterId.value,
      stateOwnerCharacterId: owner,
    });
    return false;
  }

  /**
   * 安全保存地图状态，捕获并记录错误，避免影响到调用方
   *
   * P19-024：返回值用于"落库是否成功"的判定 —— false 仅表示写库失败（调用方需感知，
   * 如 markZoneCompleted 要据此回滚通关标记、拒绝发奖）；无当前角色时本就不落库，
   * 内存态即会话态、不存在回滚与重复发奖问题，视为可继续（true）。
   */
  async function safeSaveState(): Promise<boolean> {
    if (!currentCharacterId.value) return true;
    // P21-025：内存态与当前角色非同一代时中止写库（调用方据此走回滚分支）
    if (!isStateSameGeneration('状态持久化')) return false;
    try {
      await mapDbService.saveMapState(currentCharacterId.value, state.value);
      // P21-054：落库成功 → 内存与 DB 一致，清除失败标记
      persistFailed.value = false;
      return true;
    } catch (err) {
      // P2 DB-5 修复：上报 errorReporter 便于运维监测，与 inventory/store.ts 的 persistInventory 模式一致
      // P21-054：同时置失败标记，供 UI 提示「地图进度可能未完全保存」
      persistFailed.value = true;
      console.error('[map] 保存地图状态失败:', err);
      errorReporter.report(err, 'manual', {
        context: '地图状态持久化失败，UI 与 DB 状态可能不一致',
        characterId: currentCharacterId.value,
      });
      return false;
    }
  }

  // ==================== 地点数据加载 ====================
  /** 从数据库加载地点数据（全局共享） */
  async function loadLocations(): Promise<void> {
    const locationList = await mapDbService.getAllLocationData();
    const map = new Map<string, LocationData>();
    locationList.forEach(location => {
      if (location.mapX != null && location.mapY != null) {
        map.set(location.id, location);
      } else {
        console.warn(`[map] 地点 "${location.name}" (${location.id}) 缺少坐标数据，已跳过`);
      }
    });
    locations.value = map;
  }

  // ==================== 动作 ====================

  /**
   * 初始化地图模块 —— 加载地图状态和地点数据
   */
  async function initialize(characterId: string): Promise<void> {
    // P3-153 扩展：currentCharacterId 为只读 computed，由 GameStore 代理，无需在此赋值

    // 先重置 currentLocation，避免上一个角色的数据残留（新角色无保存的 locationId 时不会进入下面的恢复分支）
    currentLocation.value = null;

    // 加载地图状态
    const savedState = await mapDbService.getMapState(characterId);
    if (savedState?.view) {
      // P15-617 修复：恢复时对视图做边界 clamp，防止存档被外部工具改动或跨版本迁移
      // 产生越界 zoomLevel/pan（渲染错乱）。currentContinentId 保留原值。
      const v = savedState.view;
      state.value = {
        view: {
          zoomLevel: clamp(v.zoomLevel, ZOOM_MIN, ZOOM_MAX),
          panX: clamp(v.panX, PAN_MIN, PAN_MAX),
          panY: clamp(v.panY, PAN_MIN, PAN_MAX),
          ...(v.currentContinentId !== undefined ? { currentContinentId: v.currentContinentId } : {}),
        },
        unlockedZones: savedState.unlockedZones ?? [],
        completedZones: savedState.completedZones ?? []
      };
    } else {
      state.value = { view: { ...DEFAULT_MAP_VIEW } };
    }
    // P21-025：状态换页完成即记账"这份内存态属于谁"，此前的落库一律被同代校验拦截
    stateOwnerCharacterId.value = characterId;

    // 加载地点数据
    await loadLocations();

    // 从数据库恢复上次选中的区域
    const savedLocationId = await mapDbService.getCurrentLocationId(characterId);
    if (savedLocationId) {
      const location = getLocationById(locations.value, savedLocationId);
      if (location) {
        currentLocation.value = location;
      }
    }

    initialized.value = true;
  }

  /** 获取地图状态（深拷贝，防止外部修改污染 Store） */
  function getState(): MapState {
    // P9-087 修复：使用深冻结替代 Object.freeze，确保嵌套对象（view 及数组）也不可变
    return deepFreeze({
      view: { ...state.value.view },
      unlockedZones: state.value.unlockedZones ? [...state.value.unlockedZones] : undefined,
      completedZones: state.value.completedZones ? [...state.value.completedZones] : undefined
    });
  }

  /** 获取地点数据 */
  function getLocationData(locationId: string): LocationData | undefined {
    return getLocationById(locations.value, locationId);
  }

  /**
   * 获取所有区域（转换为 MapZone 格式，用于大地图 UI 展示）
   */
  function getZones(playerLevel: number): MapZone[] {
    const result: MapZone[] = [];

    locations.value.forEach(location => {
      const status = getZoneStatus(state.value, location.id, location, playerLevel);
      result.push({
        id: location.id,
        name: location.name,
        icon: location.icon,
        description: location.description,
        coordinates: { x: location.mapX, y: location.mapY },
        requiredLevel: location.levelRange[0],
        status
      });
    });

    return result;
  }

  /**
   * 检查地点是否解锁
   * P17-015：unlockedZones（任务/通关解锁）中的区域无视等级门槛视为已解锁
   */
  function isLocationUnlocked(locationId: string, playerLevel: number): boolean {
    const location = getLocationById(locations.value, locationId);
    if (!location) return false;
    if (state.value.unlockedZones?.includes(locationId)) return true;
    return isLocationAccessible(location, playerLevel);
  }

  /**
   * 持久化当前区域 ID（fire and forget，捕获错误避免影响调用方）
   *
   * P18-008：enterZone 与 revertLocation 共用同一落库口径，避免两条写 currentLocation
   * 的路径只有一条会上报失败。
   *
   * P21-025：补同代校验。`initialize` 一开始就把 `currentLocation` 置 null，因此切角色
   * 窗口内不存在"旧角色的区域"残留，但该校验仍必要 —— 换页未完成时把当时选中的区域写进
   * 新角色的记录同样属于跨角色覆盖，且 currentLocationId 是整字段覆盖写、不可回滚。
   */
  function persistCurrentLocationId(zoneId: string): void {
    if (!currentCharacterId.value) return;
    if (!isStateSameGeneration('当前区域持久化')) return;
    mapDbService.saveCurrentLocationId(currentCharacterId.value, zoneId)
      .catch(err => {
        // P2 DB-5 修复：上报 errorReporter 便于运维监测
        // P21-054：地图侧写库失败统一置失败标记（口径同 safeSaveState）
        persistFailed.value = true;
        console.error('[map] 保存当前区域失败:', err);
        errorReporter.report(err, 'manual', {
          context: '当前区域持久化失败，UI 与 DB 状态可能不一致',
          characterId: currentCharacterId.value,
          zoneId,
        });
      });
  }

  /**
   * 进入区域
   * P5-012 修复：增加角色等级校验，低等级角色不能进入高等级区域
   * P17-015 扩展：任务/通关解锁的区域（unlockedZones）不受等级门槛限制
   */
  function enterZone(zoneId: string, playerLevel?: number): boolean {
    const location = getLocationById(locations.value, zoneId);
    if (!location) return false;

    // P5-012：等级校验（playerLevel 由调用方传入，避免 Store 直接依赖 characterStore）
    // P17-015：已解锁区域（unlockedZones）提前开放，跳过等级门槛
    if (
      playerLevel !== undefined &&
      playerLevel < location.levelRange[0] &&
      !state.value.unlockedZones?.includes(zoneId)
    ) {
      return false;
    }

    currentLocation.value = location;
    persistCurrentLocationId(zoneId);

    // P9-091 修复：ZONE_ENTERED 由 exploration/store.ts enterArea 统一发射，
    // enterZone 不再重复发射（两者在进入探索时形成双重触发）
    // eventBus.emit(GameEvents.ZONE_ENTERED, { locationId: zoneId, location });
    return true;
  }

  /**
   * 把当前区域回退到仍在探索的区域（P18-008：探索页放弃切换时调用）
   *
   * enterZone 已把 currentLocation 指向新区域并落库，探索页随后弹「切换将丢弃进度」
   * 确认；玩家点「取消」时 enterArea 不会被调用，网格与进度仍留在旧区域 —— 若不同步
   * 回退 currentLocation，顶栏「区域:」与进度弹窗显示新区域、网格与配色主题仍是旧区域，
   * 且每次从地图切回探索页都会重复弹同一确认（currentAreaId 永不追平）。
   *
   * 与 enterZone 的区别：这是「取消进入」而不是「进入」，因此不做等级门槛校验 ——
   * 玩家本就身处该区域，加了门槛只会在后台把区域等级改高后把回退一并误拦。
   */
  function revertLocation(zoneId: string): boolean {
    const location = getLocationById(locations.value, zoneId);
    if (!location) return false;
    currentLocation.value = location;
    persistCurrentLocationId(zoneId);
    return true;
  }

  /**
   * 标记区域为已完成并结算（P15-612 探索回写；P17-015 转正完成奖励与解锁联动）
   *
   * 首次完成时：
   * 1. 写入 completedZones（幂等，重复调用直接返回 null，不重复发奖）；
   * 2. 按区域等级标定发放一次性通关奖励（computeZoneCompletionRewards →
   *    characterStore.gainExp/gainGold，逐项 await 并按落库确认结果生成日志，
   *    失败仅上报与改写日志，不回滚已落库的通关）；
   * 3. 解锁同大陆下一等级段区域（unlockNextTierZones，任务/通关 → 解锁新区域）。
   *
   * exploration 的 checkCompletion 依据 FR-EXP-010 "击败 Boss 或探索全部格子
   * （任一条件）即完成"调用本方法；exploration→map 无循环依赖。
   *
   * P19-024 修复：改「先落库成功再发奖」。原实现 `void safeSaveState()` 既不等待也不感知
   * 失败，写库失败时内存显示已通关而 DB 仍是未通关，下次登录该区域回到未通关、再通关一次
   * 时幂等门禁不再拦截，通关奖励与解锁日志被重复发放。现在 completedZones 先同步写内存
   * （落库窗口内的重复调用仍被幂等门禁拦截），落库成功后才解锁与发奖；落库失败则回滚
   * 通关标记并写中文日志提示，本次不发奖、不解锁，玩家可重新触发通关。
   *
   * @param zoneId - 已完成的区域 ID
   * @returns 首次完成返回结算结果（奖励 + 新解锁区域）；重复完成或落库失败返回 null
   */
  async function markZoneCompleted(zoneId: string): Promise<ZoneCompletionResult | null> {
    const completed = state.value.completedZones ?? [];
    if (completed.includes(zoneId)) return null;
    state.value.completedZones = [...completed, zoneId];

    // 通关奖励（P17-015：区域完成一次性奖励，按等级上限标定）
    const location = getLocationById(locations.value, zoneId);
    const rewards: ZoneRewards = location
      ? computeZoneCompletionRewards(location)
      : { gold: 0, exp: 0 };

    // P19-024：通关标记先落库成功，才允许进入发奖与解锁（失败即回滚，避免重复发奖）
    if (!(await safeSaveState())) {
      state.value.completedZones = completed;
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'zone',
        message: `区域通关未能保存：${location?.name ?? zoneId}，通关奖励暂未发放，请稍后重试`,
        icon: 'game-icons:warning'
      });
      return null;
    }

    // 通关 → 解锁下一等级段区域（内部含"先落库再宣称解锁"与解锁日志）
    // P20-029：unlockNextTierZones 改异步，需等待其落库结果
    const unlockedZoneIds = await unlockNextTierZones(zoneId);

    // P21-052 修复：通关奖励改「到账后才宣称到账」。原实现 `void gainExp/gainGold` 不等待
    // 也不感知失败，却无条件写「获得 X 经验、Y 金币」日志；写库失败时玩家看到的日志与
    // 实际所得不符，且重载后所得蒸发（与 P20-029 解锁段、P17-016 宠物段的口径分叉）。
    // P21-028 补口：光 await + try/catch 感知不到失败——`gainExp` / `gainGold` 内部的
    // persistCharacter 自带 catch（P3-108 fire-and-forget），异常到不了本处的 catch 分支。
    // 现同时消费其返回值：false 即未确认落库，按未到账处理。
    const granted: string[] = [];
    const failed: string[] = [];
    if (rewards.exp > 0) {
      try {
        if (await useCharacterStore().gainExp(rewards.exp)) {
          granted.push(`${rewards.exp} 经验`);
        } else {
          failed.push('经验');
          errorReporter.report(new Error('区域通关经验未确认落库'), 'manual', {
            context: `区域通关经验发放失败（exp=${rewards.exp}）`,
            zoneId,
          });
        }
      } catch (err) {
        errorReporter.report(err as Error, 'manual', {
          context: `区域通关经验发放失败（exp=${rewards.exp}）`,
          zoneId,
        });
        failed.push('经验');
      }
    }
    if (rewards.gold > 0) {
      try {
        if (await useCharacterStore().gainGold(rewards.gold)) {
          granted.push(`${rewards.gold} 金币`);
        } else {
          failed.push('金币');
          errorReporter.report(new Error('区域通关金币未确认落库'), 'manual', {
            context: `区域通关金币发放失败（gold=${rewards.gold}）`,
            zoneId,
          });
        }
      } catch (err) {
        errorReporter.report(err as Error, 'manual', {
          context: `区域通关金币发放失败（gold=${rewards.gold}）`,
          zoneId,
        });
        failed.push('金币');
      }
    }

    const zoneName = location?.name ?? zoneId;
    // 无奖励项（exp/gold 均为 0）时不写「获得 」这类空尾，保持日志可读
    const completionMessage = failed.length === 0
      ? (granted.length > 0 ? `完成了区域：${zoneName}！获得 ${granted.join('、')}` : `完成了区域：${zoneName}！`)
      : `完成了区域：${zoneName}！${granted.length > 0 ? `已到账 ${granted.join('、')}，` : ''}${failed.join('、')}暂未到账，请稍后重试`;
    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'zone',
      message: completionMessage,
      icon: failed.length === 0 ? 'game-icons:check-mark' : 'game-icons:warning'
    });

    return { rewards, unlockedZoneIds };
  }

  /**
   * 解锁指定区域的下一等级段区域（P17-015：任务/通关 → 解锁新区域）
   *
   * 目标区域由 getUnlockedZonesAfterCompletion 派生（同大陆下一等级段），
   * 过滤已完成/已解锁后写入 unlockedZones 并持久化；unlockedZones 中的区域
   * 无视等级门槛可进入（见 isLocationUnlocked / enterZone）。
   *
   * 被 markZoneCompleted（通关）与 quest store（任务板清空）共用。
   *
   * P20-029 修复：改「先落库成功再宣称解锁」。原实现 `void safeSaveState()` 立即改内存 +
   * 写解锁日志后就不管了，写库失败时重载会静默退回未解锁，但冒险日志已宣称解锁，
   * 玩家被硬阻断在下一区域入口且无从判断原因。现在落库失败即回滚 `unlockedZones`、
   * 不写解锁成功日志，改写一条中文「未能保存」提示，调用方可据此重试。
   *
   * @param sourceZoneId - 已推进的区域 ID（任务板所在区域 / 已通关区域）
   * @returns 本次新解锁的区域 ID 列表（全部已解锁、或落库失败回滚时为空数组）
   */
  async function unlockNextTierZones(sourceZoneId: string): Promise<string[]> {
    const targets = getUnlockedZonesAfterCompletion(locations.value, sourceZoneId);
    const prevUnlocked = state.value.unlockedZones;
    const unlocked = prevUnlocked ?? [];
    const completed = state.value.completedZones ?? [];
    const fresh = targets.filter(id => !unlocked.includes(id) && !completed.includes(id));
    if (fresh.length === 0) return [];

    const names = fresh
      .map(id => getLocationById(locations.value, id)?.name ?? id)
      .join('、');

    state.value.unlockedZones = [...unlocked, ...fresh];
    // P20-029：落库失败 → 回滚解锁名单（原样还原，含"此前未设置"的 undefined），本次不宣称解锁
    if (!(await safeSaveState())) {
      state.value.unlockedZones = prevUnlocked;
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'zone',
        message: `新区域解锁未能保存：${names}，请重新通关或完成任务后再试`,
        icon: 'game-icons:warning'
      });
      return [];
    }

    useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'zone',
      message: `解锁新区域：${names}`,
      icon: 'game-icons:treasure-map'
    });
    return fresh;
  }

  /**
   * 缩放到指定级别
   *
   * P15-617 说明：未接线。生产视图 MapView.vue 使用组件内本地 zoomLevel ref 与
   * container-aware clampPan（边界随画布尺寸/缩放动态计算，见 P5-030/P8-511），
   * 不消费本方法（固定 ZOOM_MIN/MAX 边界会破坏其动态约束）。
   * 当前仅单元测试覆盖，保留作为 store 级视图 API 契约。
   *
   * P21-054：改 await 落库结果并回传是否成功（原实现既不等待也不感知失败，与本模块
   * P19-024 / P20-029 已确立的「先落库成功再宣称生效」口径不一致）。
   */
  async function zoomTo(level: number): Promise<boolean> {
    state.value.view.zoomLevel = clamp(level, ZOOM_MIN, ZOOM_MAX);
    return await safeSaveState();
  }

  /**
   * 平移到指定位置
   *
   * P15-617 说明：未接线。原因同 zoomTo——MapView.vue 使用 container-aware clampPan，
   * 边界非固定 PAN_MIN/MAX。当前仅单元测试覆盖。
   * P21-054：同 zoomTo，await 落库结果并回传。
   */
  async function panTo(x: number, y: number): Promise<boolean> {
    state.value.view.panX = clamp(x, PAN_MIN, PAN_MAX);
    state.value.view.panY = clamp(y, PAN_MIN, PAN_MAX);
    return await safeSaveState();
  }

  /**
   * 重置视图
   *
   * P15-617 说明：未接线。MapView.vue 视图状态为组件本地 ref，不消费本方法。当前仅单元测试覆盖。
   * P21-054：同 zoomTo，await 落库结果并回传。
   */
  async function resetView(): Promise<boolean> {
    state.value.view = { ...DEFAULT_MAP_VIEW };
    return await safeSaveState();
  }

  /**
   * 设置当前大陆
   *
   * P15-617 说明：未接线。当前无生产调用方消费 view.currentContinentId。仅单元测试覆盖。
   * P21-054：同 zoomTo，await 落库结果并回传（清单原述的「点大陆即触发跨角色覆盖写」
   * 入口已由 P21-025 的同代校验拦住）。
   */
  async function setCurrentContinent(continentId: string): Promise<boolean> {
    state.value.view.currentContinentId = continentId;
    return await safeSaveState();
  }

  /**
   * 保存当前标签页（按角色隔离持久化）
   *
   * P21-025：与状态 / 当前区域同一同代校验口径，避免切角色窗口内把上一个角色的标签页
   * 写进新角色的记录（同为整字段覆盖写）。
   *
   * P21-054：补 catch。原实现只 `await` 不捕获，而调用方（`useGameActions.ts` 的两个页签
   * 点击处理）并不 await，写库失败即成为未处理 rejection；现按地图侧统一口径上报并置
   * 失败标记。标签页属 UI 偏好而非玩法进度，失败不回退内存态。
   */
  async function saveCurrentTab(tab: string): Promise<void> {
    if (!currentCharacterId.value) return;
    if (!isStateSameGeneration('标签页持久化')) return;
    try {
      await mapDbService.saveCurrentTab(currentCharacterId.value, tab);
    } catch (err) {
      persistFailed.value = true;
      console.error('[map] 保存当前标签页失败:', err);
      errorReporter.report(err, 'manual', {
        context: '当前标签页持久化失败，UI 与 DB 状态可能不一致',
        characterId: currentCharacterId.value,
        tab,
      });
    }
  }

  /** 获取当前标签页（按角色隔离读取） */
  async function getCurrentTab(): Promise<string | null> {
    if (currentCharacterId.value) {
      return mapDbService.getCurrentTab(currentCharacterId.value);
    }
    return null;
  }

  /** 获取指定大陆下的所有地点 */
  function getContinentLocations(continentId: string): LocationData[] {
    return getLocationsByContinent(locations.value, continentId);
  }

  /**
   * 清除持久化失败标记（P21-054）
   *
   * 口径同 `exploration/store.ts` 的 `clearPersistError`：UI 提示过一次后调用，
   * 避免同一失败在每次切回地图页时重复提示。
   */
  function clearPersistError(): void {
    persistFailed.value = false;
  }

  /** 清除 UI 状态（不删除数据库数据） */
  function clearUIState(): void {
    state.value = { view: { ...DEFAULT_MAP_VIEW } };
    currentLocation.value = null;
    locations.value = new Map();
    initialized.value = false;
    // P21-025：内存态已回到空默认值，不再代表任何角色的存档，解除代次记账
    stateOwnerCharacterId.value = null;
  }

  return {
    // 状态
    state,
    currentLocation,
    initialized,
    // P21-054：持久化失败暴露面（口径同 exploration / inventory）
    persistFailed,

    // 计算属性
    getView,
    getCurrentLocation,

    // 动作
    initialize,
    getState,
    getLocationData,
    getLocationsByContinent: getContinentLocations,
    getZones,
    isLocationUnlocked,
    enterZone,
    revertLocation,
    markZoneCompleted,
    unlockNextTierZones,
    zoomTo,
    panTo,
    resetView,
    setCurrentContinent,
    saveCurrentTab,
    getCurrentTab,
    clearPersistError,
    clearUIState
  };
});
