/**
 * @fileoverview 地图模块 Pinia Store 单元测试
 *
 * 覆盖 useMapStore 的：
 * 1. State 初始值（state.view 默认视图、currentLocation null、initialized false）
 * 2. Getters：getView / getCurrentLocation
 * 3. Actions：
 *    - initialize（加载 locations / 恢复 savedState / 恢复 currentLocation）
 *    - enterZone（切换 currentLocation + emit ZONE_ENTERED / 地点不存在返回 false）
 *    - revertLocation（P18-008 取消区域切换：回退 currentLocation + 落库 / 不做等级门槛）
 *    - isLocationUnlocked（地点不存在 / 等级满足 / 等级不足）
 *    - zoomTo / panTo / resetView（视图状态与边界 clamp）
 *    - setCurrentContinent / getState / saveCurrentTab / getCurrentTab
 *    - clearUIState（重置 state/currentLocation/locations/initialized）
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - mapDbService 全量 mock，避免触碰真实 IndexedDB。
 *  - map service 纯函数（getLocationById/isLocationAccessible/getLocationsByContinent/getZoneStatus）全量 mock。
 *  - eventBus 使用真实实现，通过 eventBus.on(ZONE_ENTERED, spy) 断言 emit，
 *    beforeEach 调用 eventBus.clearAll() 清理监听器。
 *  - locations/currentCharacterId 为 store 内部状态未导出，通过 getZones 遍历、
 *    saveMapState 调用等间接验证。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { createTestPinia } from '../../utils/setup';
import { eventBus, GameEvents } from '@/modules/bus';
import { errorReporter } from '@/utils/errorReport';
import type { LocationData, MapState } from '@/modules/map/types';

// ==================== vi.hoisted：跨 store stub 持有对象 ====================
const mocks = vi.hoisted(() => ({
  // P3-153：map currentCharacterId 改为 gameStore 只读 computed 代理，
  // 测试通过 mocks.gameStore.currentCharacterId 控制持久化触发条件
  gameStore: {
    currentCharacterId: null as string | null,
  },
  // P17-015：markZoneCompleted 通关奖励发放走 characterStore
  // P21-028：gainExp/gainGold 现回传"是否已确认落库"，通关侧据此决定日志措辞，
  // 默认值取"已落库"（原 undefined 会被识破为未到账）
  characterStore: {
    gainExp: vi.fn().mockResolvedValue(true),
    gainGold: vi.fn().mockResolvedValue(true),
  },
  // P17-015：完成/解锁日志走 logStore
  logStore: {
    addLogEntry: vi.fn(),
  },
}));

/** mock 地图 DB 层 */
vi.mock('@/modules/map/db', () => ({
  mapDbService: {
    saveMapState: vi.fn().mockResolvedValue(undefined),
    getMapState: vi.fn().mockResolvedValue(null),
    getAllLocationData: vi.fn().mockResolvedValue([]),
    saveCurrentLocationId: vi.fn().mockResolvedValue(undefined),
    getCurrentLocationId: vi.fn().mockResolvedValue(null),
    saveCurrentTab: vi.fn().mockResolvedValue(undefined),
    getCurrentTab: vi.fn().mockResolvedValue(null),
  },
}));

/** mock 地图 service 纯函数 */
vi.mock('@/modules/map/service', () => ({
  getLocationById: vi.fn(),
  isLocationAccessible: vi.fn(),
  getLocationsByContinent: vi.fn(),
  getZoneStatus: vi.fn(),
  getUnlockedZonesAfterCompletion: vi.fn(() => []),
  computeZoneCompletionRewards: vi.fn(() => ({ gold: 0, exp: 0 })),
  clamp: vi.fn((v: number, min: number, max: number) => Math.max(min, Math.min(max, v))),
}));

/** mock game store（P3-153：currentCharacterId 收敛到 GameStore 只读 computed 代理） */
vi.mock('@/modules/game', () => ({
  useGameStore: () => mocks.gameStore,
}));

/** mock character store（P17-015：通关奖励发放） */
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => mocks.characterStore,
}));

/** mock log store（P17-015：完成/解锁日志） */
vi.mock('@/modules/log/store', () => ({
  useLogStore: () => mocks.logStore,
}));
vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log-id'),
}));

/** 从 mock 中取出 spy 引用，便于断言 */
import { mapDbService } from '@/modules/map/db';
import {
  getLocationById,
  isLocationAccessible,
  getLocationsByContinent,
  getZoneStatus,
  getUnlockedZonesAfterCompletion,
  computeZoneCompletionRewards,
  clamp,
} from '@/modules/map/service';
import { useMapStore } from '@/modules/map/store';

// ==================== 测试数据构造 helper ====================

function makeLocation(o: Partial<LocationData> = {}): LocationData {
  return {
    id: 'loc-1',
    name: '艾尔文森林',
    icon: 'game-icons:forest',
    description: '新手区域',
    continent: 'eastern-kingdoms',
    levelRange: [1, 5],
    color: '#00ff00',
    mapX: 10,
    mapY: 20,
    type: 'location',
    ...o,
  } as LocationData;
}

// ==================== 测试用例 ====================

describe('useMapStore - 地图 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    mocks.gameStore.currentCharacterId = null;
    eventBus.clearAll();
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('state.view 为默认视图（zoomLevel=1, panX=0, panY=0）', () => {
      const store = useMapStore();
      expect(store.state.view).toEqual({ zoomLevel: 1, panX: 0, panY: 0 });
    });

    it('currentLocation 初始为 null', () => {
      const store = useMapStore();
      expect(store.currentLocation).toBeNull();
    });

    it('initialized 初始为 false', () => {
      const store = useMapStore();
      expect(store.initialized).toBe(false);
    });
  });

  // -------------------- Getters --------------------
  describe('Getters', () => {
    it('getView 返回 state.view', () => {
      const store = useMapStore();
      store.$patch({ state: { view: { zoomLevel: 3, panX: 5, panY: 6 } } });
      expect(store.getView).toEqual({ zoomLevel: 3, panX: 5, panY: 6 });
    });

    it('getCurrentLocation 返回 currentLocation', () => {
      const store = useMapStore();
      const loc = makeLocation();
      store.$patch({ currentLocation: loc });
      expect(store.getCurrentLocation).toEqual(loc);
    });

    it('getCurrentLocation 初始为 null', () => {
      const store = useMapStore();
      expect(store.getCurrentLocation).toBeNull();
    });
  });

  // -------------------- Action: initialize --------------------
  describe('Action: initialize', () => {
    it('无 savedState 时使用默认视图，并加载 locations（getZones 可遍历）', async () => {
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([
        makeLocation({ id: 'l1' }),
        makeLocation({ id: 'l2' }),
      ]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      vi.mocked(getZoneStatus).mockReturnValue('locked');

      const store = useMapStore();
      await store.initialize('c1');

      expect(store.initialized).toBe(true);
      expect(store.state.view).toEqual({ zoomLevel: 1, panX: 0, panY: 0 });
      // locations 已加载（getZones 遍历 locations，返回 2 个区域）
      const zones = store.getZones(1);
      expect(zones).toHaveLength(2);
      expect(getZoneStatus).toHaveBeenCalledTimes(2);
    });

    it('有 savedState 时恢复 view 与 unlockedZones', async () => {
      const saved: MapState = {
        view: { zoomLevel: 4, panX: 10, panY: 15, currentContinentId: 'ek' },
        unlockedZones: ['z1'],
        completedZones: ['z2'],
      };
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(saved);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);

      const store = useMapStore();
      await store.initialize('c1');

      expect(store.state.view.zoomLevel).toBe(4);
      expect(store.state.view.currentContinentId).toBe('ek');
      expect(store.state.unlockedZones).toEqual(['z1']);
      expect(store.state.completedZones).toEqual(['z2']);
    });

    it('P15-617：恢复 savedState.view 越界时 clamp 到合法范围', async () => {
      // Arrange：存档视图 zoom/pan 明显越界（存档被外部工具改动或跨版本迁移）
      const saved: MapState = {
        view: { zoomLevel: 99, panX: -500, panY: 500, currentContinentId: 'ek' },
        unlockedZones: ['z1'],
        completedZones: ['z2'],
      };
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(saved);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);

      // Act
      const store = useMapStore();
      await store.initialize('c1');

      // Assert：zoom clamp 到 [1,5]，pan clamp 到 [-50,50]，currentContinentId 保留原值
      expect(store.state.view.zoomLevel).toBe(5);
      expect(store.state.view.panX).toBe(-50);
      expect(store.state.view.panY).toBe(50);
      expect(store.state.view.currentContinentId).toBe('ek');
    });

    it('恢复上次选中的 currentLocation', async () => {
      const loc = makeLocation({ id: 'loc-1' });
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([loc]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce('loc-1');
      vi.mocked(getLocationById).mockReturnValueOnce(loc);

      const store = useMapStore();
      await store.initialize('c1');

      expect(getLocationById).toHaveBeenCalled();
      expect(store.currentLocation).toEqual(loc);
    });
  });

  // -------------------- Action: enterZone --------------------
  describe('Action: enterZone', () => {
    it('切换 currentLocation，返回 true（P9-091 修复：不再 emit ZONE_ENTERED）', () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.ZONE_ENTERED, spy);
      const loc = makeLocation({ id: 'zone-a' });
      vi.mocked(getLocationById).mockReturnValueOnce(loc);

      const store = useMapStore();
      const result = store.enterZone('zone-a');

      expect(result).toBe(true);
      expect(store.currentLocation).toEqual(loc);
      // P9-091 修复：enterZone 不再 emit ZONE_ENTERED，由 exploration/store.ts enterArea 统一发射
      expect(spy).not.toHaveBeenCalled();
    });

    it('地点不存在时返回 false', () => {
      vi.mocked(getLocationById).mockReturnValueOnce(undefined);

      const store = useMapStore();
      const result = store.enterZone('no-zone');

      expect(result).toBe(false);
      expect(store.currentLocation).toBeNull();
    });

    it('已初始化角色时持久化当前区域 ID（fire-and-forget）', async () => {
      const loc = makeLocation({ id: 'zone-a' });
      vi.mocked(getLocationById).mockReturnValueOnce(loc);
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);

      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      await store.initialize('c1');

      store.enterZone('zone-a');
      expect(mapDbService.saveCurrentLocationId).toHaveBeenCalledWith('c1', 'zone-a');
    });
  });

  // -------------------- Action: revertLocation（P18-008） --------------------
  describe('Action: revertLocation（P18-008 取消区域切换）', () => {
    it('回退 currentLocation 到仍在探索的区域并落库', async () => {
      const target = makeLocation({ id: 'zone-a' });
      vi.mocked(getLocationById).mockReturnValueOnce(target);

      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      store.currentLocation = makeLocation({ id: 'zone-b' }) as any;

      const result = store.revertLocation('zone-a');

      expect(result).toBe(true);
      expect(store.currentLocation).toEqual(target);
      expect(mapDbService.saveCurrentLocationId).toHaveBeenCalledWith('c1', 'zone-a');
    });

    it('地点不存在时返回 false，不改 currentLocation、不落库', () => {
      vi.mocked(getLocationById).mockReturnValueOnce(undefined);

      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      const before = makeLocation({ id: 'zone-b' });
      store.currentLocation = before as any;

      expect(store.revertLocation('no-zone')).toBe(false);
      expect(store.currentLocation).toEqual(before);
      expect(mapDbService.saveCurrentLocationId).not.toHaveBeenCalled();
    });

    it('不做等级门槛校验（后台调高区域等级后仍能回退）', () => {
      const loc = makeLocation({ id: 'zone-a', levelRange: [50, 60] });
      vi.mocked(getLocationById).mockReturnValue(loc);

      const store = useMapStore();
      // enterZone 有等级门槛（P5-012），revertLocation 是「取消进入」不受门槛约束
      expect(store.enterZone('zone-a', 10)).toBe(false);
      expect(store.revertLocation('zone-a')).toBe(true);
      expect(store.currentLocation).toEqual(loc);
    });

    it('落库失败与 enterZone 同口径上报 errorReporter', async () => {
      const loc = makeLocation({ id: 'zone-a' });
      vi.mocked(getLocationById).mockReturnValueOnce(loc);
      vi.mocked(mapDbService.saveCurrentLocationId).mockRejectedValueOnce(new Error('db down'));
      const errSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      store.revertLocation('zone-a');
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(errSpy.mock.calls[0][2]).toMatchObject({ context: '当前区域持久化失败，UI 与 DB 状态可能不一致', characterId: 'c1', zoneId: 'zone-a' });
      errSpy.mockRestore();
    });
  });

  // -------------------- Action: isLocationUnlocked --------------------
  describe('Action: isLocationUnlocked', () => {
    it('地点不存在时返回 false', () => {
      vi.mocked(getLocationById).mockReturnValueOnce(undefined);
      const store = useMapStore();
      expect(store.isLocationUnlocked('no', 5)).toBe(false);
      expect(isLocationAccessible).not.toHaveBeenCalled();
    });

    it('地点存在且等级满足时返回 true', () => {
      const loc = makeLocation();
      vi.mocked(getLocationById).mockReturnValueOnce(loc);
      vi.mocked(isLocationAccessible).mockReturnValueOnce(true);
      const store = useMapStore();
      expect(store.isLocationUnlocked('loc-1', 5)).toBe(true);
      expect(isLocationAccessible).toHaveBeenCalledWith(loc, 5);
    });

    it('地点存在但等级不足时返回 false', () => {
      const loc = makeLocation();
      vi.mocked(getLocationById).mockReturnValueOnce(loc);
      vi.mocked(isLocationAccessible).mockReturnValueOnce(false);
      const store = useMapStore();
      expect(store.isLocationUnlocked('loc-1', 0)).toBe(false);
    });
  });

  // -------------------- Action: zoomTo / panTo / resetView --------------------
  describe('Action: 视图操作（含 clamp）', () => {
    it('zoomTo 正常值直接设置', () => {
      const store = useMapStore();
      store.zoomTo(3);
      expect(store.state.view.zoomLevel).toBe(3);
    });

    it('zoomTo 低于下限 clamp 到 1', () => {
      const store = useMapStore();
      store.zoomTo(0);
      expect(store.state.view.zoomLevel).toBe(1);
    });

    it('zoomTo 超过上限 clamp 到 5', () => {
      const store = useMapStore();
      store.zoomTo(10);
      expect(store.state.view.zoomLevel).toBe(5);
    });

    it('panTo 正常值直接设置', () => {
      const store = useMapStore();
      store.panTo(20, 30);
      expect(store.state.view.panX).toBe(20);
      expect(store.state.view.panY).toBe(30);
    });

    it('panTo 超出边界 clamp 到 [-50, 50]', () => {
      const store = useMapStore();
      store.panTo(-100, 100);
      expect(store.state.view.panX).toBe(-50);
      expect(store.state.view.panY).toBe(50);
    });

    it('resetView 恢复默认视图', () => {
      const store = useMapStore();
      store.zoomTo(4);
      store.panTo(20, 30);
      store.resetView();
      expect(store.state.view).toEqual({ zoomLevel: 1, panX: 0, panY: 0 });
    });

    it('已初始化角色时视图变更触发 saveMapState', async () => {
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      await store.initialize('c1');
      vi.mocked(mapDbService.saveMapState).mockClear();

      store.zoomTo(3);
      expect(mapDbService.saveMapState).toHaveBeenCalledTimes(1);
      expect(mapDbService.saveMapState).toHaveBeenCalledWith('c1', store.state);
    });

    it('未初始化角色时视图变更不持久化', () => {
      const store = useMapStore();
      store.zoomTo(3);
      expect(mapDbService.saveMapState).not.toHaveBeenCalled();
    });
  });

  // -------------------- Action: setCurrentContinent --------------------
  describe('Action: setCurrentContinent', () => {
    it('设置 view.currentContinentId', () => {
      const store = useMapStore();
      store.setCurrentContinent('kalimdor');
      expect(store.state.view.currentContinentId).toBe('kalimdor');
    });
  });

  // -------------------- Action: markZoneCompleted（P15-612 / P17-015） --------------------
  describe('Action: markZoneCompleted（P15-612 / P17-015）', () => {
    it('首次标记区域完成，写入 completedZones 并触发持久化', async () => {
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      await store.initialize('c1');
      vi.mocked(mapDbService.saveMapState).mockClear();

      await store.markZoneCompleted('zone-a');

      expect(store.state.completedZones).toEqual(['zone-a']);
      expect(mapDbService.saveMapState).toHaveBeenCalledTimes(1);
    });

    it('重复标记同一区域不重复追加，返回 null', async () => {
      const store = useMapStore();
      store.$patch({
        state: { view: { zoomLevel: 1, panX: 0, panY: 0 }, completedZones: ['zone-a'] },
      });

      const result = await store.markZoneCompleted('zone-a');

      expect(result).toBeNull();
      expect(store.state.completedZones).toEqual(['zone-a']);
    });

    it('P17-015：首次完成返回通关奖励（computeZoneCompletionRewards），并发放经验/金币', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 60, exp: 120 });

      const store = useMapStore();
      const result = await store.markZoneCompleted('zone-a');

      expect(result).not.toBeNull();
      expect(result!.rewards).toEqual({ gold: 60, exp: 120 });
      expect(computeZoneCompletionRewards).toHaveBeenCalledTimes(1);
      // fire-and-forget 发放奖励
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(120);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(60);
    });

    it('P19-024：奖励发放发生在 completedZones 落库成功之后（先落库再发奖）', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 30, exp: 90 });
      mocks.gameStore.currentCharacterId = 'c1';
      const store = useMapStore();

      const pending = store.markZoneCompleted('zone-a');

      // 落库尚未完成（safeSaveState 在 await 中）→ 奖励不得已发放
      expect(mocks.characterStore.gainExp).not.toHaveBeenCalled();
      expect(mocks.characterStore.gainGold).not.toHaveBeenCalled();
      // 但通关标记已同步写入内存，落库窗口内的重复调用会被幂等门禁拦截
      expect(store.state.completedZones).toEqual(['zone-a']);

      await pending;
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mocks.characterStore.gainExp).toHaveBeenCalledWith(90);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(30);
    });

    it('P19-024：落库失败时回滚 completedZones、不发奖、不解锁并写中文提示日志', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 30, exp: 90 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue(['zone-b']);
      mocks.gameStore.currentCharacterId = 'c1';
      vi.mocked(mapDbService.saveMapState).mockRejectedValueOnce(new Error('write fail'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      const store = useMapStore();
      const result = await store.markZoneCompleted('zone-a');

      // 内存通关标记回滚到落库前，与 DB 保持一致（下次可重新触发通关）
      expect(result).toBeNull();
      expect(store.state.completedZones).toEqual([]);
      expect(store.state.unlockedZones).toBeUndefined();
      // 奖励与解锁日志均不产生
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mocks.characterStore.gainExp).not.toHaveBeenCalled();
      expect(mocks.characterStore.gainGold).not.toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('解锁新区域') })
      );
      // 用户可见的中文失败提示 + 上报
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('通关奖励暂未发放') })
      );
      expect(reportSpy).toHaveBeenCalled();
      reportSpy.mockRestore();
    });

    it('P17-015：奖励发放失败仅上报，不影响完成状态', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 10, exp: 20 });
      mocks.characterStore.gainExp.mockRejectedValueOnce(new Error('db fail'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      const store = useMapStore();
      const result = await store.markZoneCompleted('zone-a');

      expect(store.state.completedZones).toEqual(['zone-a']);
      expect(result!.rewards).toEqual({ gold: 10, exp: 20 });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'manual', expect.objectContaining({
        context: expect.stringContaining('经验发放失败'),
      }));
      reportSpy.mockRestore();
    });

    it('P17-015：通关解锁下一等级段区域（unlockedZones 写入）', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 0, exp: 0 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue(['zone-b', 'zone-c']);

      const store = useMapStore();
      const result = await store.markZoneCompleted('zone-a');

      expect(result!.unlockedZoneIds).toEqual(['zone-b', 'zone-c']);
      expect(store.state.unlockedZones).toEqual(['zone-b', 'zone-c']);
      // 解锁日志
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('解锁新区域') })
      );
    });
  });

  // -------------------- Action: 同代校验（P21-025） --------------------
  describe('Action: 同代校验（P21-025）', () => {
    it('内存态属于另一角色时中止写库：markZoneCompleted 回滚并返回 null，不跨角色覆盖', async () => {
      // Arrange：当前选中已是 c2（切角色即时生效），内存 state 仍是为 c1 加载的存档
      //（map/db 的 unlockedZones / completedZones 是整字段覆盖写，窗口内写库即串档）
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 30, exp: 90 });
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      mocks.gameStore.currentCharacterId = 'c2';
      const store = useMapStore();
      await store.initialize('c1');
      vi.mocked(mapDbService.saveMapState).mockClear();

      // Act
      const result = await store.markZoneCompleted('zone-a');

      // Assert：写库被中止（未产生任何跨角色覆盖），通关标记回滚、奖励不发
      expect(result).toBeNull();
      expect(mapDbService.saveMapState).not.toHaveBeenCalled();
      expect(store.state.completedZones).toEqual([]);
      expect(store.state.unlockedZones).toBeUndefined();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mocks.characterStore.gainExp).not.toHaveBeenCalled();
      expect(mocks.characterStore.gainGold).not.toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('通关奖励暂未发放') })
      );
      // 上报含代次上下文，便于运维定位串档拦截
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'manual', expect.objectContaining({
        context: expect.stringContaining('跨角色覆盖写'),
        characterId: 'c2',
        stateOwnerCharacterId: 'c1',
      }));
      reportSpy.mockRestore();
    });

    it('内存态与当前角色同一代时照常写库（回归保护）', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 0, exp: 0 });
      // 显式置空解锁目标，避免相邻用例的 mockReturnValue 泄漏成第二次落库
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      mocks.gameStore.currentCharacterId = 'c1';
      const store = useMapStore();
      await store.initialize('c1');
      vi.mocked(mapDbService.saveMapState).mockClear();

      const result = await store.markZoneCompleted('zone-a');

      expect(result).not.toBeNull();
      expect(store.state.completedZones).toEqual(['zone-a']);
      expect(mapDbService.saveMapState).toHaveBeenCalledTimes(1);
      expect(mapDbService.saveMapState).toHaveBeenCalledWith('c1', expect.anything());
    });

    it('从未 initialize（无代次可判定）时保持原行为放行写库', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 0, exp: 0 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      mocks.gameStore.currentCharacterId = 'c1';
      const store = useMapStore();

      await store.markZoneCompleted('zone-a');

      expect(store.state.completedZones).toEqual(['zone-a']);
      expect(mapDbService.saveMapState).toHaveBeenCalledTimes(1);
    });

    it('clearUIState 解除代次记账（切角色重建前不误拦）', async () => {
      mocks.gameStore.currentCharacterId = 'c2';
      const store = useMapStore();
      await store.initialize('c1');
      store.clearUIState();
      vi.mocked(mapDbService.saveMapState).mockClear();

      await store.saveCurrentTab('map');

      expect(mapDbService.saveCurrentTab).toHaveBeenCalledWith('c2', 'map');
    });

    it('同代校验同样拦下当前区域与标签页的跨角色写库', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      mocks.gameStore.currentCharacterId = 'c2';
      const store = useMapStore();
      await store.initialize('c1');

      await store.saveCurrentTab('explore');
      const entered = store.enterZone('zone-a');

      expect(mapDbService.saveCurrentTab).not.toHaveBeenCalled();
      expect(mapDbService.saveCurrentLocationId).not.toHaveBeenCalled();
      // 内存态仍按原语义推进（拦的是跨角色写库，不改变 enterZone 的返回值口径）
      expect(entered).toBe(true);
      expect(store.currentLocation?.id).toBe('zone-a');
      reportSpy.mockRestore();
    });
  });

  // -------------------- Action: 通关奖励到账口径（P21-052） --------------------
  describe('Action: 通关奖励到账口径（P21-052）', () => {
    it('经验与金币均到账时日志逐项列出所得', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 60, exp: 120 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      const store = useMapStore();

      await store.markZoneCompleted('zone-a');

      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'zone',
          message: '完成了区域：测试区域！获得 120 经验、60 金币',
          icon: 'game-icons:check-mark',
        })
      );
    });

    it('经验到账失败、金币到账成功：日志只宣称已到账项并提示未到账，图标转告警', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 30, exp: 90 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      mocks.characterStore.gainExp.mockRejectedValueOnce(new Error('db fail'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useMapStore();

      const result = await store.markZoneCompleted('zone-a');

      // 通关本身仍成立（落库已成功），只有未到账的奖励项不宣称到账
      expect(result).not.toBeNull();
      expect(store.state.completedZones).toEqual(['zone-a']);
      expect(mocks.characterStore.gainGold).toHaveBeenCalledWith(30);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'zone',
          message: '完成了区域：测试区域！已到账 30 金币，经验暂未到账，请稍后重试',
          icon: 'game-icons:warning',
        })
      );
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'manual', expect.objectContaining({
        context: '区域通关经验发放失败（exp=90）',
      }));
      reportSpy.mockRestore();
    });

    it('经验未确认落库（返回 false 而非抛错）：日志按未到账生成并上报', async () => {
      // P21-028：persistCharacter 自带 catch，写库失败不会 reject，
      // 只以返回值 false 表达——通关侧必须消费它，否则日志照写"获得 90 经验"
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 30, exp: 90 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      mocks.characterStore.gainExp.mockResolvedValueOnce(false);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useMapStore();

      const result = await store.markZoneCompleted('zone-a');

      expect(result).not.toBeNull();
      expect(store.state.completedZones).toEqual(['zone-a']);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'zone',
          message: '完成了区域：测试区域！已到账 30 金币，经验暂未到账，请稍后重试',
          icon: 'game-icons:warning',
        })
      );
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'manual', expect.objectContaining({
        context: '区域通关经验发放失败（exp=90）',
      }));
      reportSpy.mockRestore();
    });

    it('零奖励时日志不写「获得 」空尾', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a', name: '测试区域' }));
      vi.mocked(computeZoneCompletionRewards).mockReturnValue({ gold: 0, exp: 0 });
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      const store = useMapStore();

      await store.markZoneCompleted('zone-a');

      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: '完成了区域：测试区域！' })
      );
    });
  });

  // -------------------- 持久化失败暴露面（P21-054） --------------------
  describe('持久化失败暴露面（P21-054）', () => {
    it('写库异常置 persistFailed，后续成功落库自动复位', async () => {
      mocks.gameStore.currentCharacterId = 'c1';
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useMapStore();
      await store.initialize('c1');
      vi.mocked(mapDbService.saveMapState).mockRejectedValueOnce(new Error('quota exceeded'));

      expect(await store.setCurrentContinent('kalimdor')).toBe(false);
      expect(store.persistFailed).toBe(true);

      expect(await store.setCurrentContinent('eastern-kingdoms')).toBe(true);
      expect(store.persistFailed).toBe(false);

      store.clearPersistError();
      expect(store.persistFailed).toBe(false);
      reportSpy.mockRestore();
    });

    it('同代拦截不计为持久化失败（该次写库本就该丢弃）', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      mocks.gameStore.currentCharacterId = 'c2';
      const store = useMapStore();
      await store.initialize('c1');

      expect(await store.zoomTo(3)).toBe(false);
      expect(store.persistFailed).toBe(false);
      reportSpy.mockRestore();
    });

    it('zoomTo / panTo / resetView 落库失败均回传 false（不再 fire-and-forget）', async () => {
      mocks.gameStore.currentCharacterId = 'c1';
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useMapStore();
      await store.initialize('c1');
      vi.mocked(mapDbService.saveMapState).mockRejectedValue(new Error('write fail'));

      expect(await store.zoomTo(3)).toBe(false);
      expect(await store.panTo(10, 10)).toBe(false);
      expect(await store.resetView()).toBe(false);
      // 复位为成功，避免 mockRejectedValue（非 Once）泄漏到后续用例
      vi.mocked(mapDbService.saveMapState).mockResolvedValue(undefined);
      reportSpy.mockRestore();
    });

    it('标签页写库异常被内部捕获（调用方未 await，不得成为未处理 rejection）并置标记', async () => {
      mocks.gameStore.currentCharacterId = 'c1';
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useMapStore();
      await store.initialize('c1');
      vi.mocked(mapDbService.saveCurrentTab).mockRejectedValueOnce(new Error('write fail'));

      await expect(store.saveCurrentTab('explore')).resolves.toBeUndefined();

      expect(store.persistFailed).toBe(true);
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'manual', expect.objectContaining({
        context: expect.stringContaining('当前标签页持久化失败'),
      }));
      reportSpy.mockRestore();
    });

    it('当前区域写库异常同样置标记（地图侧失败口径统一）', async () => {
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'zone-a' }));
      mocks.gameStore.currentCharacterId = 'c1';
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useMapStore();
      await store.initialize('c1');
      vi.mocked(mapDbService.saveCurrentLocationId).mockRejectedValueOnce(new Error('write fail'));

      expect(store.enterZone('zone-a')).toBe(true);
      // fire-and-forget 的 catch 在微任务链末端执行，等一个宏任务确保已跑完
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(store.persistFailed).toBe(true);
      reportSpy.mockRestore();
    });
  });

  // -------------------- Action: unlockNextTierZones（P17-015） --------------------
  describe('Action: unlockNextTierZones（P17-015）', () => {
    it('解锁目标写入 unlockedZones 并返回本次新解锁列表', async () => {
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue(['z2', 'z3']);

      const store = useMapStore();
      const fresh = await store.unlockNextTierZones('z1');

      expect(fresh).toEqual(['z2', 'z3']);
      expect(store.state.unlockedZones).toEqual(['z2', 'z3']);
    });

    it('已解锁/已完成的区域不重复解锁', async () => {
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue(['z2', 'z3']);
      const store = useMapStore();
      store.$patch({
        state: {
          view: { zoomLevel: 1, panX: 0, panY: 0 },
          unlockedZones: ['z2'],
          completedZones: ['z3'],
        },
      });

      const fresh = await store.unlockNextTierZones('z1');

      expect(fresh).toEqual([]);
      expect(store.state.unlockedZones).toEqual(['z2']);
    });

    it('无新解锁目标时不动状态、不写日志', async () => {
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue([]);
      const store = useMapStore();

      const fresh = await store.unlockNextTierZones('z1');

      expect(fresh).toEqual([]);
      expect(store.state.unlockedZones).toBeUndefined();
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalled();
    });

    it('P20-029：落库失败时回滚 unlockedZones、不写解锁成功日志并给中文提示', async () => {
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue(['z2']);
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'z2', name: '新区域' }));
      mocks.gameStore.currentCharacterId = 'c1';
      vi.mocked(mapDbService.saveMapState).mockRejectedValueOnce(new Error('write fail'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      const store = useMapStore();
      const fresh = await store.unlockNextTierZones('z1');

      // 解锁名单回滚到落库前，与 DB 一致（不会出现"日志宣称解锁、重载被阻断"）
      expect(fresh).toEqual([]);
      expect(store.state.unlockedZones).toBeUndefined();
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('解锁新区域') })
      );
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('解锁未能保存') })
      );
      expect(reportSpy).toHaveBeenCalled();
      reportSpy.mockRestore();
    });

    it('P20-029：落库成功后才写解锁日志（先落库再宣称解锁）', async () => {
      vi.mocked(getUnlockedZonesAfterCompletion).mockReturnValue(['z2']);
      vi.mocked(getLocationById).mockReturnValue(makeLocation({ id: 'z2', name: '新区域' }));
      mocks.gameStore.currentCharacterId = 'c1';
      // 落库时刻快照日志状态：解锁成功日志必须尚未产生
      let loggedBeforeSave = true;
      vi.mocked(mapDbService.saveMapState).mockImplementation(async () => {
        loggedBeforeSave = mocks.logStore.addLogEntry.mock.calls.length > 0;
      });

      const store = useMapStore();
      const fresh = await store.unlockNextTierZones('z1');

      expect(fresh).toEqual(['z2']);
      expect(store.state.unlockedZones).toEqual(['z2']);
      expect(loggedBeforeSave).toBe(false);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: '解锁新区域：新区域' })
      );
      // 还原默认落库实现，避免用例间串味
      vi.mocked(mapDbService.saveMapState).mockResolvedValue(undefined);
    });
  });

  // -------------------- Action: getState --------------------
  describe('Action: getState', () => {
    it('返回 state 的深拷贝（含 unlockedZones/completedZones 拷贝）', () => {
      const store = useMapStore();
      store.$patch({
        state: {
          view: { zoomLevel: 2, panX: 1, panY: 1 },
          unlockedZones: ['z1'],
          completedZones: ['z2'],
        },
      });

      const snapshot = store.getState();
      expect(snapshot.view).toEqual({ zoomLevel: 2, panX: 1, panY: 1 });
      expect(snapshot.unlockedZones).toEqual(['z1']);
      expect(snapshot.completedZones).toEqual(['z2']);

      // P9-087 修复：deepFreeze 冻结嵌套对象，修改快照会抛错（strict mode）或静默失败
      // 验证深冻结：嵌套对象不可变
      expect(Object.isFrozen(snapshot.view)).toBe(true);
      expect(Object.isFrozen(snapshot.unlockedZones)).toBe(true);
      expect(Object.isFrozen(snapshot.completedZones)).toBe(true);
      // store 状态不受影响
      expect(store.state.view.zoomLevel).toBe(2);
      expect(store.state.unlockedZones).toEqual(['z1']);
    });

    it('unlockedZones/completedZones 未定义时 getState 返回 undefined', () => {
      const store = useMapStore();
      const snapshot = store.getState();
      expect(snapshot.unlockedZones).toBeUndefined();
      expect(snapshot.completedZones).toBeUndefined();
    });
  });

  // -------------------- Action: getLocationData / getLocationsByContinent --------------------
  describe('Action: getLocationData / getLocationsByContinent', () => {
    it('getLocationData 委托 service.getLocationById', () => {
      const loc = makeLocation();
      vi.mocked(getLocationById).mockReturnValueOnce(loc);
      const store = useMapStore();
      expect(store.getLocationData('loc-1')).toEqual(loc);
      expect(getLocationById).toHaveBeenCalledWith(expect.any(Map), 'loc-1');
    });

    it('getLocationsByContinent 委托 service 并返回结果', () => {
      const list = [makeLocation({ id: 'l1' }), makeLocation({ id: 'l2' })];
      vi.mocked(getLocationsByContinent).mockReturnValueOnce(list);
      const store = useMapStore();
      expect(store.getLocationsByContinent('ek')).toEqual(list);
      expect(getLocationsByContinent).toHaveBeenCalledWith(expect.any(Map), 'ek');
    });
  });

  // -------------------- Action: saveCurrentTab / getCurrentTab --------------------
  describe('Action: saveCurrentTab / getCurrentTab', () => {
    it('未初始化角色时 saveCurrentTab 不持久化、getCurrentTab 返回 null', async () => {
      const store = useMapStore();
      await store.saveCurrentTab('zones');
      expect(mapDbService.saveCurrentTab).not.toHaveBeenCalled();
      expect(await store.getCurrentTab()).toBeNull();
    });

    it('已初始化角色时按角色 ID 持久化与读取', async () => {
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getCurrentTab).mockResolvedValueOnce('quests');

      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      await store.initialize('c1');

      await store.saveCurrentTab('zones');
      expect(mapDbService.saveCurrentTab).toHaveBeenCalledWith('c1', 'zones');

      expect(await store.getCurrentTab()).toBe('quests');
      expect(mapDbService.getCurrentTab).toHaveBeenCalledWith('c1');
    });
  });

  // -------------------- Action: clearUIState --------------------
  describe('Action: clearUIState', () => {
    it('重置 state/currentLocation/initialized，并清空 locations', async () => {
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([makeLocation({ id: 'l1' })]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      vi.mocked(getZoneStatus).mockReturnValue('unlocked');

      const store = useMapStore();
      await store.initialize('c1');
      store.zoomTo(4);
      store.enterZone('l1');
      expect(store.initialized).toBe(true);
      expect(store.getZones(1)).toHaveLength(1);

      store.clearUIState();

      expect(store.state.view).toEqual({ zoomLevel: 1, panX: 0, panY: 0 });
      expect(store.currentLocation).toBeNull();
      expect(store.initialized).toBe(false);
      // locations 已清空，getZones 不再返回区域
      expect(store.getZones(1)).toEqual([]);
    });
  });

  // -------------------- 防御性分支补充 --------------------
  describe('防御性分支补充', () => {
    it('loadLocations：地点缺少 mapX/mapY 坐标时跳过并 console.warn（if FALSE 分支）', async () => {
      // 覆盖 line 73 的 else 分支与 line 76 的 console.warn
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([
        makeLocation({ id: 'has-coords', mapX: 1, mapY: 2 }),
        { ...makeLocation({ id: 'no-coords' }), mapX: null as unknown as number, mapY: null as unknown as number },
      ]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      vi.mocked(getZoneStatus).mockReturnValue('locked');

      const store = useMapStore();
      await store.initialize('c1');

      // 缺坐标的地点被跳过，只加载有坐标的地点
      expect(store.getZones(1)).toHaveLength(1);
      expect(store.getZones(1)[0].id).toBe('has-coords');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no-coords'));
      warnSpy.mockRestore();
    });

    it('savedState 有 view 但无 unlockedZones/completedZones 时回退为空数组（?? 分支）', async () => {
      // 覆盖 line 98 (unlockedZones ?? []) 与 line 99 (completedZones ?? []) 的 ?? 分支
      const saved: MapState = {
        view: { zoomLevel: 2, panX: 3, panY: 4 },
        // 不提供 unlockedZones 与 completedZones
      };
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(saved);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);

      const store = useMapStore();
      await store.initialize('c1');

      // ?? 回退为空数组
      expect(store.state.unlockedZones).toEqual([]);
      expect(store.state.completedZones).toEqual([]);
      expect(store.state.view.zoomLevel).toBe(2);
    });

    it('恢复 currentLocationId 时 getLocationById 返回 undefined → 不设置 currentLocation（if FALSE 分支）', async () => {
      // 覆盖 line 112 的 if (location) FALSE 分支
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce('missing-loc');
      vi.mocked(getLocationById).mockReturnValueOnce(undefined);

      const store = useMapStore();
      await store.initialize('c1');

      // savedLocationId 存在但地点未找到，currentLocation 保持 null
      expect(store.currentLocation).toBeNull();
      expect(getLocationById).toHaveBeenCalledWith(expect.any(Map), 'missing-loc');
    });

    it('safeSaveState：saveMapState 抛错时 catch 记录错误不影响调用方', async () => {
      // 覆盖 line 63 的 console.error catch 分支
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.saveMapState).mockRejectedValueOnce(new Error('db write fail'));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const store = useMapStore();
      mocks.gameStore.currentCharacterId = 'c1';
      await store.initialize('c1');
      store.zoomTo(3); // 触发 safeSaveState（fire-and-forget）

      // 等待微任务执行完 catch 回调
      await new Promise(resolve => setTimeout(resolve, 0));

      // catch 记录错误
      expect(errorSpy).toHaveBeenCalledWith('[map] 保存地图状态失败:', expect.any(Error));
      errorSpy.mockRestore();
    });

    it('enterZone：saveCurrentLocationId 抛错时 catch 记录错误不影响切换', async () => {
      // 覆盖 line 175 的 console.error catch 分支
      const loc = makeLocation({ id: 'zone-a' });
      vi.mocked(getLocationById).mockReturnValueOnce(loc);
      vi.mocked(mapDbService.saveCurrentLocationId).mockRejectedValueOnce(new Error('write fail'));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const store = useMapStore();
      // 先 initialize 加载地图数据，并设置 gameStore.currentCharacterId 以触发持久化
      mocks.gameStore.currentCharacterId = 'c1';
      vi.mocked(mapDbService.getMapState).mockResolvedValueOnce(null);
      vi.mocked(mapDbService.getAllLocationData).mockResolvedValueOnce([]);
      vi.mocked(mapDbService.getCurrentLocationId).mockResolvedValueOnce(null);
      await store.initialize('c1');

      store.enterZone('zone-a'); // 触发 fire-and-forget 持久化

      // 等待微任务执行完 catch 回调
      await new Promise(resolve => setTimeout(resolve, 0));

      // 切换仍成功，catch 记录错误
      expect(store.currentLocation).toEqual(loc);
      expect(errorSpy).toHaveBeenCalledWith('[map] 保存当前区域失败:', expect.any(Error));
      errorSpy.mockRestore();
    });
  });
});
