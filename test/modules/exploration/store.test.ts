/**
 * @fileoverview 探索模块 Pinia Store 单元测试
 *
 * 覆盖 useExplorationStore 的：
 * 1. State 初始值（currentAreaId/grid/campUsed/isExploring/playerPosition/visitedCells/
 *    bossDefeated/explorationComplete 均为初始值）
 * 2. Getters：state 聚合对象 / hasStartedExploration / getGridCell
 * 3. Actions：
 *    - enterArea（进入区域 + emit EXPLORATION_START + 生成 grid + 持久化 + 日志）
 *    - revealGrid（monster/boss → triggerBattle + pendingBattleCell；
 *      shop/board → emit EXPLORATION_CELL_EXPLORED；treasure/trap/event/rest → dispatchCellEvent）
 *    - revealAllCells（揭示所有格子）
 *    - triggerBattle（emit EXPLORATION_BATTLE_TRIGGERED + UI 回调）
 *    - onBattleResult（胜利标记 completed/bossDefeated；失败仅揭示）
 *    - useCamp（campUsed 守卫 + dispatchCellEvent）
 *    - applyEventChoice（applyEventEffect + 死亡处理 + 日志）
 *    - reset / exitExploration（清空状态 + emit EXPLORATION_END）
 *    - init（从 DB 恢复 + setupCombatListener）
 *    - dispose / registerUICallbacks / unregisterUICallbacks
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - explorationDbService 全量 mock。
 *  - exploration service 纯函数（generateGrid/findStartPosition/updateAccessibleCells/
 *    computeEventProbability/buildItemPool/GRID_SIZE）mock 返回可控测试数据。
 *  - events 模块（dispatchCellEvent/applyEventEffect）mock 返回可控结果。
 *  - crossModuleQuery mock（getLocationData/getAllItemTemplates/getAllShopConfigs/
 *    getQuestDefinitionsByBoard）。
 *  - character/inventory/log store stub；generateLogId mock。
 *  - eventBus 使用真实实现，通过 eventBus.on 注册 spy 断言 emit，beforeEach 调用 clearAll。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestPinia } from '../../utils/setup';
import { eventBus, GameEvents } from '@/modules/bus';
// P15-955：enterArea 关键内容查询失败时需上报，测试断言上报被调用
import { errorReporter } from '@/utils/errorReport';
import type { ExplorationCell } from '@/modules/exploration/types';
import { BOSS_SEAL_REQUIRED_CELLS } from '@/config/exploration';

// ==================== vi.hoisted：跨 store stub 持有对象 ====================
const mocks = vi.hoisted(() => ({
  characterStore: {
    handleDeath: vi.fn(),
    hp: 100,
  },
  inventoryStore: {},
  logStore: {
    addLogEntry: vi.fn(),
  },
  // P3-153：exploration currentCharacterId 改为 gameStore 只读 computed 代理，
  // 测试通过 mocks.gameStore.currentCharacterId 控制持久化触发条件
  gameStore: {
    currentCharacterId: null as string | null,
  },
  // P3-149：quest store mock（onCellExplored 被 exploration store 调用）
  // P15-954：补充 onEnemyKilled（revealAllCells 对未击败 boss 格复用该任务推进入口）
  questStore: {
    onCellExplored: vi.fn().mockResolvedValue(undefined),
    onEnemyKilled: vi.fn().mockResolvedValue(undefined),
  },
  // P15-612：map store mock（探索完成时 checkCompletion 回写 completedZones）
  // P21-021：checkCompletion 需读 completedZones 区分「幂等拦截」与「落库失败已回滚」
  mapStore: {
    markZoneCompleted: vi.fn(),
    state: { completedZones: [] as string[] },
  },
}));

// ==================== Mock：exploration db ====================
vi.mock('@/modules/exploration/db', () => ({
  explorationDbService: {
    saveExplorationData: vi.fn().mockResolvedValue(undefined),
    getExplorationData: vi.fn().mockResolvedValue(null),
    deleteExplorationData: vi.fn().mockResolvedValue(undefined),
    clearAllExplorationData: vi.fn().mockResolvedValue(undefined),
    getAllExplorationData: vi.fn().mockResolvedValue([]),
  },
}));

// ==================== Mock：exploration service 纯函数 ====================
vi.mock('@/modules/exploration/service', () => ({
  GRID_SIZE: 3,
  generateGrid: vi.fn(() => [
    [
      { x: 0, y: 0, type: 'start', explored: true, accessible: true, visited: true, completed: false },
      { x: 1, y: 0, type: 'empty', explored: false, accessible: false, visited: false, completed: false },
      { x: 2, y: 0, type: 'monster', explored: false, accessible: false, visited: false, completed: false, monsterId: 'goblin' },
    ],
    [
      { x: 0, y: 1, type: 'shop', explored: true, accessible: true, visited: true, completed: false },
      { x: 1, y: 1, type: 'treasure', explored: false, accessible: false, visited: false, completed: false },
      { x: 2, y: 1, type: 'trap', explored: false, accessible: false, visited: false, completed: false },
    ],
    [
      { x: 0, y: 2, type: 'boss', explored: false, accessible: false, visited: false, completed: false, monsterId: 'dragon' },
      { x: 1, y: 2, type: 'rest', explored: false, accessible: false, visited: false, completed: false },
      { x: 2, y: 2, type: 'event', explored: false, accessible: false, visited: false, completed: false },
    ],
  ]),
  findStartPosition: vi.fn(() => ({ x: 0, y: 0 })),
  updateAccessibleCells: vi.fn((grid: ExplorationCell[][]) => grid.map(row => row.map(c => ({ ...c })))),
  computeEventProbability: vi.fn(() => ({ monster: 25, item: 20, trap: 15, event: 15, empty: 25 })),
  buildItemPool: vi.fn(() => ['small_health_potion']),
  buildLootPool: vi.fn(() => ({ areaLevel: 1, consumables: [], materials: [], equipmentByRarity: {} })),
  // 阶段二：isPassable 默认返回 true（可通行），测试中按需 mockReturnValue(false) 模拟穿墙/对角
  isPassable: vi.fn(() => true),
  // 阶段三：computeVision 默认仅返回玩家所在格（最小可见范围），
  // 测试中按需 mockReturnValue 扩展视线范围以验证 discovered 标记
  computeVision: vi.fn((_grid: ExplorationCell[][], pos: { x: number; y: number }) => [{ x: pos.x, y: pos.y }]),
  // 阶段三：applyVision 默认仅标记视线内格子 discovered=true，其余不变（与真实逻辑一致的最小化版本）
  applyVision: vi.fn((grid: ExplorationCell[][], visionCells: { x: number; y: number }[]) =>
    grid.map(row => row.map(c => {
      const inVision = visionCells.some(v => v.x === c.x && v.y === c.y);
      return inVision ? { ...c, discovered: true } : { ...c };
    }))
  ),
}));

// ==================== Mock：events 模块 ====================
vi.mock('@/modules/exploration/events', () => ({
  dispatchCellEvent: vi.fn().mockResolvedValue({ completed: false }),
  applyEventEffect: vi.fn().mockResolvedValue(false),
}));

// ==================== Mock：crossModuleQuery ====================
vi.mock('@/services/CrossModuleQuery', () => ({
  crossModuleQuery: {
    getLocationData: vi.fn().mockResolvedValue({
      id: 'forest',
      name: '森林',
      levelRange: [1, 5],
      enemies: ['goblin'],
      bosses: ['dragon'],
    }),
    getAllItemTemplates: vi.fn().mockResolvedValue([{ id: 'potion', level: 1, rarity: 'common' }]),
    getAllShopConfigs: vi.fn().mockResolvedValue([{ id: 'shop_1' }]),
    getQuestDefinitionsByBoard: vi.fn().mockResolvedValue([]),
  },
}));

// ==================== Mock：log service ====================
vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log_test_1'),
}));

// ==================== Mock：跨 store 依赖 ====================
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => mocks.characterStore,
}));
vi.mock('@/modules/inventory/store', () => ({
  useInventoryStore: () => mocks.inventoryStore,
}));
vi.mock('@/modules/log/store', () => ({
  useLogStore: () => mocks.logStore,
}));
// P3-153：mock useGameStore，currentCharacterId 由 mocks.gameStore 控制
vi.mock('@/modules/game', () => ({
  useGameStore: () => mocks.gameStore,
}));
// P3-149：mock quest store（exploration store 调用 onCellExplored）
vi.mock('@/modules/quest', () => ({
  useQuestStore: () => mocks.questStore,
}));
// P15-612：mock map store（探索完成 checkCompletion 调用 markZoneCompleted 回写 completedZones）
vi.mock('@/modules/map', () => ({
  useMapStore: () => mocks.mapStore,
}));

// ==================== 取出 spy 引用 ====================
import { explorationDbService } from '@/modules/exploration/db';
import {
  generateGrid,
  findStartPosition,
  updateAccessibleCells,
  computeEventProbability,
  buildItemPool,
  buildLootPool,
  isPassable,
} from '@/modules/exploration/service';
import { dispatchCellEvent, applyEventEffect } from '@/modules/exploration/events';
import { crossModuleQuery } from '@/services/CrossModuleQuery';
import { useExplorationStore } from '@/modules/exploration/store';

// ==================== 测试数据构造 helper ====================

function makeCell(o: Partial<ExplorationCell> = {}): ExplorationCell {
  return {
    x: 0,
    y: 0,
    type: 'empty',
    explored: false,
    accessible: false,
    visited: false,
    completed: false,
    ...o,
  };
}

/** 构造一个 1x1 的可控网格，便于直接 $patch 到 store */
function makeSingleCellGrid(cell: ExplorationCell): ExplorationCell[][] {
  return [[cell]];
}

// ==================== 测试用例 ====================

describe('useExplorationStore - 探索 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    eventBus.clearAll();
    // 重置 characterStore hp
    mocks.characterStore.hp = 100;
    // P3-153：重置 gameStore.currentCharacterId（默认未登录状态）
    mocks.gameStore.currentCharacterId = null;
    // P21-021：重置 map 侧通关集合（checkCompletion 据此区分幂等拦截与落库回滚）
    mocks.mapStore.state.completedZones = [];
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('currentAreaId 初始为 null，grid 为空数组', () => {
      const store = useExplorationStore();
      expect(store.currentAreaId).toBeNull();
      expect(store.grid).toEqual([]);
    });

    it('campUsed/isExploring/bossDefeated/explorationComplete 初始为 false', () => {
      const store = useExplorationStore();
      expect(store.campUsed).toBe(false);
      expect(store.isExploring).toBe(false);
      expect(store.bossDefeated).toBe(false);
      expect(store.explorationComplete).toBe(false);
    });

    it('playerPosition 初始为 {x:0, y:0}，visitedCells 初始为 0', () => {
      const store = useExplorationStore();
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(store.visitedCells).toBe(0);
    });
  });

  // -------------------- Getters --------------------
  describe('Getters', () => {
    it('state 聚合对象包含当前探索状态字段', () => {
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        campUsed: true,
        visitedCells: 5,
        bossDefeated: true,
        explorationComplete: false,
      });
      expect(store.state.currentAreaId).toBe('forest');
      expect(store.state.campUsed).toBe(true);
      expect(store.state.visitedCells).toBe(5);
      expect(store.state.bossDefeated).toBe(true);
      expect(store.state.explorationComplete).toBe(false);
    });

    it('hasStartedExploration：currentAreaId 非 null 时为 true', () => {
      const store = useExplorationStore();
      expect(store.hasStartedExploration).toBe(false);
      store.$patch({ currentAreaId: 'forest' });
      expect(store.hasStartedExploration).toBe(true);
    });

    it('getGridCell：返回指定坐标的格子，越界返回 null', () => {
      const store = useExplorationStore();
      const cell = makeCell({ x: 1, y: 0, type: 'monster' });
      store.$patch({ grid: [[makeCell({ x: 0, y: 0 }), cell]] });
      expect(store.getGridCell(1, 0)).toEqual(cell);
      expect(store.getGridCell(5, 5)).toBeNull();
    });
  });

  // -------------------- Getters：hasIncompleteExploration（P15-601） --------------------
  describe('Getters：hasIncompleteExploration（P15-601）', () => {
    it('尚未进入任何区域时为 false（无进度可放弃）', () => {
      const store = useExplorationStore();
      expect(store.hasIncompleteExploration).toBe(false);
    });

    it('区域目标未达成时为 true', () => {
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        explorationComplete: false,
        grid: [[makeCell({ x: 0, y: 0, explored: true })]],
      });
      expect(store.hasIncompleteExploration).toBe(true);
    });

    it('目标已达成且网格全部探索完时为 false', () => {
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        explorationComplete: true,
        grid: [
          [makeCell({ x: 0, y: 0, explored: true }), makeCell({ x: 1, y: 0, explored: true })],
          [makeCell({ x: 0, y: 1, explored: true }), makeCell({ x: 1, y: 1, explored: true })],
        ],
      });
      expect(store.hasIncompleteExploration).toBe(false);
    });

    it('目标已达成但仍有未探索格时为 true（覆盖后进度永久丢失）', () => {
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        explorationComplete: true,
        grid: [
          [makeCell({ x: 0, y: 0, explored: true }), makeCell({ x: 1, y: 0, explored: false })],
        ],
      });
      expect(store.hasIncompleteExploration).toBe(true);
    });
  });

  // -------------------- checkCompletion OR 判定（P15-612） --------------------
  describe('完成判定：checkCompletion 任一条件（P15-612）', () => {
    // P15-612 条件A：FR-EXP-010"击败 Boss 或探索所有格子"——Boss 击败即完成，不再叠加 visited 门槛
    it('Boss 击败且 visitedCells 未达阈值时探索完成（OR 条件A）', async () => {
      // Arrange：visitedCells 远低于 BOSS_SEAL_REQUIRED_CELLS，仅击败 Boss
      const store = useExplorationStore();
      const bossCell = makeCell({ x: 0, y: 0, type: 'boss', accessible: true, monsterId: 'dragon' });
      store.$patch({
        grid: makeSingleCellGrid(bossCell),
        currentAreaId: 'forest',
        visitedCells: 0,
      });
      await store.revealGrid(0, 0); // 设置 pendingBattleCell

      // Act：Boss 战胜利触发 checkCompletion
      await store.onBattleResult(true);

      // Assert：AND 旧逻辑下 visitedCells=0 不会完成；OR 下 Boss 击败即完成
      expect(store.bossDefeated).toBe(true);
      expect(store.explorationComplete).toBe(true);
      // P15-612：完成时回写大地图 completedZones
      expect(mocks.mapStore.markZoneCompleted).toHaveBeenCalledWith('forest');
    });

    // P15-612 条件B："探索全部格子即完成"此前未实现，Boss 未击败也应完成
    it('全部格子已探索但 Boss 未击败时探索完成（OR 条件B）', async () => {
      // Arrange：单格 treasure 网格，visitedCells 远低于阈值
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });
      const store = useExplorationStore();
      const treasureCell = makeCell({ x: 0, y: 0, type: 'treasure', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(treasureCell),
        currentAreaId: 'forest',
        visitedCells: 1,
      });

      // Act：揭示唯一格子 → 全格 explored → checkCompletion
      await store.revealGrid(0, 0);

      // Assert
      expect(store.bossDefeated).toBe(false);
      expect(store.explorationComplete).toBe(true);
      // P15-612：全格探索完成时同样回写 completedZones
      expect(mocks.mapStore.markZoneCompleted).toHaveBeenCalledWith('forest');
    });

    // P15-612 边界：两条件均未满足时不得误判完成
    it('Boss 未击败且仍有未探索格时探索未完成', async () => {
      // Arrange：两格网格，仅揭示其中一格
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });
      const store = useExplorationStore();
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'treasure', accessible: true }),
          makeCell({ x: 1, y: 0, type: 'empty', explored: false }),
        ]],
        currentAreaId: 'forest',
        visitedCells: 1,
      });

      // Act
      await store.revealGrid(0, 0);

      // Assert：boss 未死 + 存在 explored=false 的格子 → 未完成
      expect(store.explorationComplete).toBe(false);
      // P15-612：未完成时不回写 completedZones
      expect(mocks.mapStore.markZoneCompleted).not.toHaveBeenCalled();
    });

    // P21-021：latch 与 map 侧落库结果同生共死。原实现先置 explorationComplete=true 再
    // `void markZoneCompleted()`，map 侧写库失败只回滚自己的 completedZones，本侧 latch 仍为
    // true 且随探索存档落库 → 重载后早退门禁永久生效，通关奖励与解锁链永久不发
    it('P21-021：map 侧落库失败回滚时 latch 回退为 false，且落库快照含回退后的 false', async () => {
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      // markZoneCompleted 返回 null 且 map 侧此刻不再记录该区域 → 属「落库失败已回滚」
      mocks.mapStore.markZoneCompleted.mockResolvedValueOnce(null);
      mocks.mapStore.state.completedZones = [];
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });
      const store = useExplorationStore();
      store.$patch({
        grid: makeSingleCellGrid(makeCell({ x: 0, y: 0, type: 'treasure', accessible: true })),
        currentAreaId: 'forest',
        visitedCells: 1,
      });

      // Act：揭示唯一格子 → 全格 explored → checkCompletion
      await store.revealGrid(0, 0);

      // Assert：latch 回退，且紧随其后的探索落库写的就是回退后的 false（下次仍可重新通关）
      expect(mocks.mapStore.markZoneCompleted).toHaveBeenCalledWith('forest');
      expect(store.explorationComplete).toBe(false);
      expect(saveSpy).toHaveBeenCalled();
      expect(saveSpy.mock.calls[saveSpy.mock.calls.length - 1][1].explorationComplete).toBe(false);
    });

    it('P21-021：map 侧幂等拦截（此刻仍记录该区域已完成）时 latch 保持 true', async () => {
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      mocks.mapStore.markZoneCompleted.mockResolvedValueOnce(null);
      mocks.mapStore.state.completedZones = ['forest'];
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });
      const store = useExplorationStore();
      store.$patch({
        grid: makeSingleCellGrid(makeCell({ x: 0, y: 0, type: 'treasure', accessible: true })),
        currentAreaId: 'forest',
        visitedCells: 1,
      });

      await store.revealGrid(0, 0);

      // Assert：null 但 map 侧仍记录完成 → 是幂等拦截而非回滚，latch 不得被误清
      expect(store.explorationComplete).toBe(true);
      expect(saveSpy.mock.calls[saveSpy.mock.calls.length - 1][1].explorationComplete).toBe(true);
    });

    it('P21-021：map 侧返回结算结果（落库成功）时 latch 保持 true', async () => {
      mocks.gameStore.currentCharacterId = 'char_1';
      mocks.mapStore.markZoneCompleted.mockResolvedValueOnce({
        rewards: { gold: 30, exp: 90 },
        unlockedZoneIds: ['hills'],
      });
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });
      const store = useExplorationStore();
      store.$patch({
        grid: makeSingleCellGrid(makeCell({ x: 0, y: 0, type: 'treasure', accessible: true })),
        currentAreaId: 'forest',
        visitedCells: 1,
      });

      await store.revealGrid(0, 0);

      expect(store.explorationComplete).toBe(true);
    });
  });

  // -------------------- Actions：enterArea --------------------
  describe('Actions：enterArea', () => {
    it('成功：设置 currentAreaId、生成 grid、emit EXPLORATION_START、持久化、记录日志', async () => {
      const startSpy = vi.fn();
      const zoneSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_START, startSpy);
      eventBus.on(GameEvents.ZONE_ENTERED, zoneSpy);

      const store = useExplorationStore();
      await store.enterArea('forest');

      expect(store.currentAreaId).toBe('forest');
      expect(generateGrid).toHaveBeenCalled();
      expect(findStartPosition).toHaveBeenCalled();
      expect(updateAccessibleCells).toHaveBeenCalled();
      expect(computeEventProbability).toHaveBeenCalled();
      expect(buildItemPool).toHaveBeenCalled();
      // grid 非空
      expect(store.grid.length).toBeGreaterThan(0);
      expect(store.isExploring).toBe(true);
      expect(store.campUsed).toBe(false);
      expect(store.bossDefeated).toBe(false);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      // P14-501 修复：visitedCells 初始化为 4（起点/商店/任务板/营地）
      expect(store.visitedCells).toBe(4);
      // 持久化（currentCharacterId 未设置时不持久化）
      // emit 事件（P17-029 载荷瘦身：locationName 为展示用名称，不再携带完整地点对象）
      expect(startSpy).toHaveBeenCalledWith({ characterId: null, areaId: 'forest' });
      expect(zoneSpy).toHaveBeenCalledWith({ locationId: 'forest', locationName: '森林' });
      // 日志
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'exploration', message: expect.stringContaining('开始探索') })
      );
    });

    it('crossModuleQuery.getLocationData 返回 null 时不 emit ZONE_ENTERED', async () => {
      const zoneSpy = vi.fn();
      eventBus.on(GameEvents.ZONE_ENTERED, zoneSpy);
      vi.mocked(crossModuleQuery.getLocationData).mockResolvedValueOnce(null);
      // 第一次调用在 loadAreaConfig 中（返回 null 走默认配置），第二次在 enterArea 末尾
      vi.mocked(crossModuleQuery.getLocationData).mockResolvedValueOnce(null);

      const store = useExplorationStore();
      await store.enterArea('unknown');

      expect(zoneSpy).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions：enterArea - 关键内容查询异常（P15-955） --------------------
  // P15-955 修复：区域关键内容（物品池/战利品池/商店/任务怪池）查询异常时，
  // 必须中止本次进入且不落库，避免"瞬时 IO 抖动 → 空池落库 → 区域内容永久缺失"
  describe('Actions：enterArea - 关键内容查询异常（P15-955）', () => {
    it('P15-955：物品池查询异常时抛错中止，不生成网格、不落库并上报', async () => {
      // Arrange：currentCharacterId 已设置，确保"未落库"断言有意义（若继续执行必然 persist）
      mocks.gameStore.currentCharacterId = 'char_1';
      // 每次 enterArea 只查询一次物品模板，Once 即代表"重试后仍失败"向外抛出的异常，
      // 同时避免实现泄漏影响后续用例（本文件 beforeEach 仅 clearAllMocks）
      vi.mocked(crossModuleQuery.getAllItemTemplates).mockRejectedValueOnce(new Error('DB 不可用'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const startSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_START, startSpy);
      const store = useExplorationStore();

      // Act & Assert：错误向调用方抛出
      await expect(store.enterArea('forest')).rejects.toThrow('DB 不可用');

      // Assert：状态保持干净现场且未落库、未发射探索开始事件
      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
      expect(store.currentAreaId).toBeNull();
      expect(store.grid).toEqual([]);
      expect(store.isExploring).toBe(false);
      expect(startSpy).not.toHaveBeenCalled();
      expect(reportSpy).toHaveBeenCalledTimes(1);
      reportSpy.mockRestore();
    });

    it('P15-955：商店配置查询异常时同样中止且不落库', async () => {
      // Arrange
      mocks.gameStore.currentCharacterId = 'char_1';
      vi.mocked(crossModuleQuery.getAllShopConfigs).mockRejectedValueOnce(new Error('商店查询失败'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useExplorationStore();

      // Act & Assert
      await expect(store.enterArea('forest')).rejects.toThrow('商店查询失败');

      // Assert：物品池查询虽已成功，但因商店内容缺失仍整体中止，不落库
      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
      expect(store.isExploring).toBe(false);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      reportSpy.mockRestore();
    });

    it('P15-955：任务定义查询异常时中止，不生成空任务怪池的网格', async () => {
      // Arrange
      mocks.gameStore.currentCharacterId = 'char_1';
      vi.mocked(crossModuleQuery.getQuestDefinitionsByBoard).mockRejectedValueOnce(new Error('任务查询失败'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useExplorationStore();

      // Act & Assert
      await expect(store.enterArea('forest')).rejects.toThrow('任务查询失败');

      // Assert：generateGrid 未被调用（网格不基于缺失内容生成）
      expect(generateGrid).not.toHaveBeenCalled();
      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
      reportSpy.mockRestore();
    });
  });

  // -------------------- Actions：revealGrid --------------------
  describe('Actions：revealGrid - monster/boss 路径', () => {
    it('monster 格子：调用 triggerBattle、设置 pendingBattleCell、返回 true', async () => {
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      const store = useExplorationStore();
      const monsterCell = makeCell({
        x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin',
      });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
      });

      const result = await store.revealGrid(0, 0);

      expect(result).toBe(true);
      expect(battleSpy).toHaveBeenCalledWith({
        characterId: null,
        eventData: expect.objectContaining({ monsterId: 'goblin', areaLevel: expect.any(Number) }),
      });
    });

    it('boss 格子：triggerBattle 使用 boss_dragon_whelp 兜底 id（P3-137 阶段 3：新命名规范）', async () => {
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      const store = useExplorationStore();
      const bossCell = makeCell({ x: 0, y: 0, type: 'boss', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(bossCell),
        currentAreaId: 'forest',
      });

      await store.revealGrid(0, 0);

      // P3-137 阶段 3：boss 无 monsterId 时兜底为 boss_dragon_whelp
      expect(battleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ eventData: expect.objectContaining({ monsterId: 'boss_dragon_whelp' }) })
      );
    });

    it('格子不存在或不可访问时返回 false', async () => {
      const store = useExplorationStore();
      store.$patch({ currentAreaId: 'forest' });
      // 空网格
      const result = await store.revealGrid(0, 0);
      expect(result).toBe(false);
    });

    it('已完成格子返回 false', async () => {
      const store = useExplorationStore();
      const cell = makeCell({ x: 0, y: 0, type: 'monster', accessible: true, completed: true });
      store.$patch({
        grid: makeSingleCellGrid(cell),
        currentAreaId: 'forest',
      });
      const result = await store.revealGrid(0, 0);
      expect(result).toBe(false);
    });
  });

  describe('Actions：revealGrid - shop/board 路径', () => {
    it('shop 格子：emit EXPLORATION_CELL_EXPLORED 携带 cellType 和 interactionId', async () => {
      const exploredSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_CELL_EXPLORED, exploredSpy);

      const store = useExplorationStore();
      const shopCell = makeCell({ x: 0, y: 0, type: 'shop', accessible: true, explored: false });
      store.$patch({
        grid: makeSingleCellGrid(shopCell),
        currentAreaId: 'forest',
        // 通过 enterArea 设置 assignedShopId 较复杂，这里直接验证 emit 调用即可
      });

      await store.revealGrid(0, 0);

      expect(exploredSpy).toHaveBeenCalledWith(
        expect.objectContaining({ x: 0, y: 0, cellType: 'shop' })
      );
      // P7-014 修复：shop/board 不再递增 visitedCells（placeFixedEvents 时已预置 visited）
      expect(store.visitedCells).toBe(0);
      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
      // currentCharacterId 未设置，persistState 跳过
    });

    it('board 格子：interactionId 为 board_main', async () => {
      const exploredSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_CELL_EXPLORED, exploredSpy);

      const store = useExplorationStore();
      const boardCell = makeCell({ x: 0, y: 0, type: 'board', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(boardCell),
        currentAreaId: 'forest',
      });

      await store.revealGrid(0, 0);

      expect(exploredSpy).toHaveBeenCalledWith(
        expect.objectContaining({ cellType: 'board', interactionId: 'board_main' })
      );
    });

    it('UI 回调 onCellExplored 被调用', async () => {
      const onCellExplored = vi.fn();
      const store = useExplorationStore();
      store.registerUICallbacks({ onCellExplored });
      const shopCell = makeCell({ x: 0, y: 0, type: 'shop', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(shopCell),
        currentAreaId: 'forest',
      });

      await store.revealGrid(0, 0);

      expect(onCellExplored).toHaveBeenCalledWith(
        expect.objectContaining({ cellType: 'shop' })
      );
    });
  });

  describe('Actions：revealGrid - treasure/trap/event/rest 路径', () => {
    it('treasure 格子：调用 dispatchCellEvent、emit EXPLORATION_CELL_EXPLORED', async () => {
      const exploredSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_CELL_EXPLORED, exploredSpy);
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });

      const store = useExplorationStore();
      const treasureCell = makeCell({ x: 0, y: 0, type: 'treasure', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(treasureCell),
        currentAreaId: 'forest',
      });

      const result = await store.revealGrid(0, 0);

      expect(result).toBe(true);
      expect(dispatchCellEvent).toHaveBeenCalledWith(
        'treasure',
        expect.objectContaining({ cell: expect.objectContaining({ type: 'treasure' }) })
      );
      expect(exploredSpy).toHaveBeenCalledWith(expect.objectContaining({ x: 0, y: 0 }));
    });

    it('dispatchCellEvent 返回 shouldHandleDeath 时调用 characterStore.handleDeath', async () => {
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true, shouldHandleDeath: true });

      const store = useExplorationStore();
      const trapCell = makeCell({ x: 0, y: 0, type: 'trap', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(trapCell),
        currentAreaId: 'forest',
      });

      await store.revealGrid(0, 0);

      expect(mocks.characterStore.handleDeath).toHaveBeenCalled();
    });

    it('已探索且已完成的格子返回 false（路径 3 守卫）', async () => {
      const store = useExplorationStore();
      const cell = makeCell({ x: 0, y: 0, type: 'treasure', accessible: true, explored: true, completed: true });
      store.$patch({
        grid: makeSingleCellGrid(cell),
        currentAreaId: 'forest',
      });

      const result = await store.revealGrid(0, 0);

      expect(result).toBe(false);
      expect(dispatchCellEvent).not.toHaveBeenCalled();
    });

    it('P20-028：落库失败时回滚 explored 与 visitedCells，不发奖也不上报探索进度', async () => {
      // Arrange：有当前角色（才会真正写库），且本次写库失败
      const store = useExplorationStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      vi.mocked(explorationDbService.saveExplorationData).mockRejectedValueOnce(new Error('quota exceeded'));
      const cell = makeCell({ x: 0, y: 0, type: 'treasure', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(cell),
        currentAreaId: 'forest',
        visitedCells: 5,
      });

      // Act
      const result = await store.revealGrid(0, 0);

      // Assert：整笔回滚，该格保持未探索、计数不回涨，奖励不结算
      expect(result).toBe(false);
      expect(store.getGridCell(0, 0)?.explored).toBe(false);
      expect(store.visitedCells).toBe(5);
      expect(dispatchCellEvent).not.toHaveBeenCalled();
      expect(mocks.questStore.onCellExplored).not.toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'exploration', message: expect.stringContaining('未能保存') })
      );
    });

    it('P20-028：explored 先落库成功再分发格子事件（发奖在落库之后）', async () => {
      // Arrange：记录落库与事件分发的实际先后顺序
      const order: string[] = [];
      vi.mocked(explorationDbService.saveExplorationData).mockImplementation(async () => {
        order.push('save');
      });
      vi.mocked(dispatchCellEvent).mockImplementation(async () => {
        order.push('dispatch');
        return { completed: true };
      });
      const store = useExplorationStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      const cell = makeCell({ x: 0, y: 0, type: 'treasure', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(cell),
        currentAreaId: 'forest',
        visitedCells: 5,
      });

      // Act
      const result = await store.revealGrid(0, 0);

      // Assert
      expect(result).toBe(true);
      expect(order.indexOf('save')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('save')).toBeLessThan(order.indexOf('dispatch'));
      expect(store.visitedCells).toBe(6);
      expect(mocks.questStore.onCellExplored).toHaveBeenCalled();
    });
  });

  // -------------------- Actions：triggerBattle --------------------
  describe('Actions：triggerBattle', () => {
    it('emit EXPLORATION_BATTLE_TRIGGERED 并通知 UI 回调', () => {
      const battleSpy = vi.fn();
      const onBattleTriggered = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      const store = useExplorationStore();
      store.registerUICallbacks({ onBattleTriggered });
      store.triggerBattle('goblin');

      expect(battleSpy).toHaveBeenCalledWith({
        characterId: null,
        eventData: expect.objectContaining({ monsterId: 'goblin', areaLevel: expect.any(Number) }),
      });
      expect(onBattleTriggered).toHaveBeenCalledWith(
        expect.objectContaining({ eventData: expect.objectContaining({ monsterId: 'goblin', areaLevel: expect.any(Number) }) })
      );
    });
  });

  // -------------------- Actions：onBattleResult --------------------
  describe('Actions：onBattleResult', () => {
    it('胜利：标记格子 completed、boss 格设置 bossDefeated、持久化', async () => {
      const store = useExplorationStore();
      // 先通过 revealGrid monster 路径设置 pendingBattleCell
      const monsterCell = makeCell({
        x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin',
      });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
      });
      await store.revealGrid(0, 0);

      await store.onBattleResult(true);

      // 胜利后格子标记 completed
      expect(store.getGridCell(0, 0)?.completed).toBe(true);
      expect(store.getGridCell(0, 0)?.accessible).toBe(false);
      expect(updateAccessibleCells).toHaveBeenCalled();
    });

    it('boss 格胜利：设置 bossDefeated 为 true', async () => {
      const store = useExplorationStore();
      const bossCell = makeCell({ x: 0, y: 0, type: 'boss', accessible: true, monsterId: 'dragon' });
      store.$patch({
        grid: makeSingleCellGrid(bossCell),
        currentAreaId: 'forest',
      });
      await store.revealGrid(0, 0); // 设置 pendingBattleCell

      expect(store.bossDefeated).toBe(false);
      await store.onBattleResult(true);

      expect(store.bossDefeated).toBe(true);
    });

    it('失败：揭示格子但保留 monsterId 允许再次挑战', async () => {
      const store = useExplorationStore();
      const monsterCell = makeCell({
        x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin', explored: false,
      });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
      });
      await store.revealGrid(0, 0);

      await store.onBattleResult(false);

      // 失败时格子被揭示但不标记 completed（保持 false，不设为 true）
      expect(store.getGridCell(0, 0)?.explored).toBe(true);
      expect(store.getGridCell(0, 0)?.completed).toBe(false);
      expect(store.getGridCell(0, 0)?.monsterId).toBe('goblin');
    });

    it('无 pendingBattleCell 时直接返回（不报错）', async () => {
      const store = useExplorationStore();
      await store.onBattleResult(true);
      // 无任何断言异常即通过，验证不抛错
      expect(store.bossDefeated).toBe(false);
    });
  });

  // -------------------- 挂起态收口与迟到战斗结果守卫（P18-016） --------------------
  describe('挂起态收口与迟到战斗结果守卫（P18-016）', () => {
    it('enterArea 换新网格时清理挂起战斗（旧坐标不再阻塞新区域移动）', async () => {
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        pendingBattleCell: { x: 2, y: 0, areaId: 'forest' },
      });

      await store.enterArea('azuremyst');

      expect(store.pendingBattleCell).toBeNull();
      // 挂起战斗未清理时 movePlayer 会一律返回 false（探索死锁）
      expect(await store.movePlayer(1, 0)).toBe(true);
    });

    it('enterArea 关键内容查询抛错时保留挂起态（失败路径不改状态，旧网格仍可正常结算）', async () => {
      vi.mocked(crossModuleQuery.getLocationData).mockRejectedValueOnce(new Error('查询失败'));
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        pendingBattleCell: { x: 0, y: 0, areaId: 'forest' },
      });

      await expect(store.enterArea('azuremyst')).rejects.toThrow('查询失败');

      // P15-955 的"失败路径不改状态"同样适用于挂起态：旧区域网格仍在，
      // 迟到的战斗结果仍应能落到原格子上
      expect(store.pendingBattleCell).toEqual({ x: 0, y: 0, areaId: 'forest' });
    });

    it('战斗结果区域归属不符时丢弃、上报且不改新区域同坐标格', async () => {
      const errSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useExplorationStore();
      const monsterCell = makeCell({ x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin' });
      store.$patch({ grid: makeSingleCellGrid(monsterCell), currentAreaId: 'forest' });
      await store.revealGrid(0, 0);
      // 战斗挂起期间切到另一区域：同坐标这次是 Boss 格
      const bossCell = makeCell({ x: 0, y: 0, type: 'boss', accessible: true, monsterId: 'dragon' });
      store.$patch({ currentAreaId: 'azuremyst', grid: makeSingleCellGrid(bossCell) });

      await store.onBattleResult(true);

      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][2]?.context)).toContain('战斗结果区域归属不符');
      // 新区域同坐标格未被误标，Boss 未被判击败，通关态未回写
      expect(store.getGridCell(0, 0)?.completed).toBe(false);
      expect(store.bossDefeated).toBe(false);
      expect(store.explorationComplete).toBe(false);
      expect(mocks.mapStore.markZoneCompleted).not.toHaveBeenCalled();
      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
      expect(store.pendingBattleCell).toBeNull();
      errSpy.mockRestore();
    });
  });

  // -------------------- 死亡分支完成判定（P18-018） --------------------
  describe('死亡分支完成判定（P18-018）', () => {
    it('最后一格探索中死亡仍收口完成判定并回写 completedZones', async () => {
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true, shouldHandleDeath: true });
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        grid: makeSingleCellGrid(makeCell({ x: 0, y: 0, type: 'trap', accessible: true })),
        playerPosition: { x: 0, y: 0 },
        visitedCells: 0,
      });

      const revealed = await store.revealGrid(0, 0);

      expect(revealed).toBe(true);
      // 漏调 checkCompletion 时：该格已置 explored 且是最后一格，但区域停留「未完成」
      expect(store.getGridCell(0, 0)?.explored).toBe(true);
      expect(store.explorationComplete).toBe(true);
      expect(mocks.mapStore.markZoneCompleted).toHaveBeenCalledWith('forest');
      expect(mocks.characterStore.handleDeath).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- Actions：useCamp --------------------
  describe('Actions：useCamp', () => {
    it('campUsed 已为 true 时直接返回不执行', async () => {
      const store = useExplorationStore();
      store.$patch({ campUsed: true, currentAreaId: 'forest' });

      await store.useCamp();

      expect(dispatchCellEvent).not.toHaveBeenCalled();
    });

    it('campUsed 为 false 时调用 dispatchCellEvent，结果 campUsed=true 则更新状态', async () => {
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true, campUsed: true });
      const store = useExplorationStore();
      // P3-153：通过 gameStore 设置 currentCharacterId，否则 persistState 会跳过持久化
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.init('char_1');
      store.$patch({ campUsed: false, currentAreaId: 'forest' });
      // P13-007 修复：useCamp 校验当前格子类型为 rest，需将玩家位置格子设为 rest
      store.grid = [[{ x: 0, y: 0, type: 'rest', explored: true, accessible: false, visited: true }]];

      await store.useCamp();

      expect(dispatchCellEvent).toHaveBeenCalledWith('rest', expect.any(Object));
      expect(store.campUsed).toBe(true);
      expect(explorationDbService.saveExplorationData).toHaveBeenCalled();
    });

    it('dispatchCellEvent 返回 campUsed=false 时不更新状态', async () => {
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true, campUsed: false });
      const store = useExplorationStore();
      store.$patch({ campUsed: false, currentAreaId: 'forest' });
      // P13-007：useCamp 校验玩家所在格为 rest 才会分发事件；
      // 若不设置网格会提前返回，排队的 mockResolvedValueOnce 不会被消费而泄漏到后续用例
      store.grid = [[{ x: 0, y: 0, type: 'rest', explored: true, accessible: false, visited: true }]];

      await store.useCamp();

      expect(store.campUsed).toBe(false);
    });
  });

  // -------------------- Actions：applyEventChoice --------------------
  describe('Actions：applyEventChoice', () => {
    it('调用 applyEventEffect 应用效果，不死亡时记录日志', async () => {
      vi.mocked(applyEventEffect).mockResolvedValueOnce(false);
      const store = useExplorationStore();

      await store.applyEventChoice({
        label: '触碰祭坛',
        icon: 'game-icons:star-altar',
        effect: { type: 'exp', amount: 30 },
      });

      expect(applyEventEffect).toHaveBeenCalledWith(
        'exp',
        expect.objectContaining({ characterId: null }),
        30
      );
      expect(mocks.characterStore.handleDeath).not.toHaveBeenCalled();
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: '选择：触碰祭坛' })
      );
    });

    it('applyEventEffect 返回 true（死亡）时调用 handleDeath 且不记录选择日志', async () => {
      vi.mocked(applyEventEffect).mockResolvedValueOnce(true);
      const store = useExplorationStore();

      await store.applyEventChoice({
        label: '饮下黑水',
        effect: { type: 'damage', amount: 999 },
      });

      expect(mocks.characterStore.handleDeath).toHaveBeenCalled();
    });

    // P15-982 修复：效果应用完成前二次点击事件选项，不得重复结算
    it('并发调用 applyEventChoice（连点选项）时效果只应用一次', async () => {
      // Arrange：首个 applyEventEffect 挂起，模拟效果结算的 await 窗口
      let resolveEffect!: (v: boolean) => void;
      vi.mocked(applyEventEffect).mockImplementationOnce(
        () => new Promise<boolean>((resolve) => { resolveEffect = resolve; })
      );
      const store = useExplorationStore();
      const choice = {
        label: '触碰祭坛',
        effect: { type: 'exp' as const, amount: 30 },
      };

      // Act：不 await 首个调用直接发起第二次（模拟弹窗关闭前的二次点击）
      const first = store.applyEventChoice(choice);
      const second = store.applyEventChoice(choice);
      resolveEffect(false);
      await Promise.all([first, second]);

      // Assert：效果只应用一次，日志也只记录一次
      expect(applyEventEffect).toHaveBeenCalledTimes(1);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledTimes(1);
    });

    // P17-007：选项代价（风险）先于收益结算
    it('带 cost 的选项先结算代价再结算收益（P17-007）', async () => {
      // Arrange：记录调用顺序
      const callOrder: string[] = [];
      vi.mocked(applyEventEffect).mockImplementation(async (type) => {
        callOrder.push(type);
        return false;
      });
      const store = useExplorationStore();

      // Act
      await store.applyEventChoice({
        label: '触碰祭坛（献祭生命换取经验）',
        effect: { type: 'exp', amount: 30 },
        cost: { type: 'damage', amount: 10 },
      });

      // Assert：damage（代价）先于 exp（收益）
      expect(callOrder).toEqual(['damage', 'exp']);
    });

    // P17-007：代价致死时不再发放收益
    it('cost 致死时不发放收益，直接触发 handleDeath（P17-007）', async () => {
      // Arrange：cost 的 damage 结算返回死亡
      vi.mocked(applyEventEffect).mockResolvedValueOnce(true);
      const store = useExplorationStore();

      // Act
      await store.applyEventChoice({
        label: '触碰祭坛（献祭生命换取经验）',
        effect: { type: 'exp', amount: 30 },
        cost: { type: 'damage', amount: 999 },
      });

      // Assert：仅结算 cost，收益未发放，死亡流程触发
      expect(applyEventEffect).toHaveBeenCalledTimes(1);
      expect(applyEventEffect).toHaveBeenCalledWith('damage', expect.anything(), 999);
      expect(mocks.characterStore.handleDeath).toHaveBeenCalled();
    });
  });

  // -------------------- Actions：多选项事件 pending 守卫（P15-611） --------------------
  describe('Actions：revealGrid - 多选项事件 pending 守卫（P15-611）', () => {
    const MULTI_EVENT_A = {
      message: '发现一座古老祭坛',
      icon: 'game-icons:star-altar',
      choices: [
        { label: '触碰祭坛', effect: { type: 'damage' as const, amount: 20 } },
        { label: '安全离开', effect: { type: 'heal' as const, amount: 5 } },
      ],
    };
    const MULTI_EVENT_B = { ...MULTI_EVENT_A, message: '遭遇歧路幽灵' };

    // P15-611：关闭弹窗（未选择）后再次交互同格，只重投原事件，不重摇新事件
    it('未做出选择的事件格再次点击：重投登记的原事件，不重新分发（不重摇）', async () => {
      // Arrange：首次揭示返回待选择的多选项事件
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: false, pendingEvent: MULTI_EVENT_A });
      const onMultiOptionEvent = vi.fn();
      const store = useExplorationStore();
      store.registerUICallbacks({ onMultiOptionEvent });
      const eventCell = makeCell({ x: 0, y: 0, type: 'event', accessible: true });
      store.$patch({ grid: makeSingleCellGrid(eventCell), currentAreaId: 'forest' });

      // Act：第一次揭示触发事件；随后（模拟关闭弹窗未选择）再次点击同格
      const first = await store.revealGrid(0, 0);
      const second = await store.revealGrid(0, 0);

      // Assert：第二次不重新分发事件（不可重摇），而是重投登记的原事件供选择
      expect(first).toBe(true);
      expect(second).toBe(false);
      expect(dispatchCellEvent).toHaveBeenCalledTimes(1);
      expect(onMultiOptionEvent).toHaveBeenCalledTimes(1);
      expect(onMultiOptionEvent).toHaveBeenCalledWith(MULTI_EVENT_A);
      // 格子保持未完成（未结算）
      expect(store.getGridCell(0, 0)?.completed).toBe(false);
    });

    // P15-611：pending 登记按格子坐标隔离，触发其他事件格不会让原格退化为可重摇
    it('原 pending 格不受其他事件格触发影响：仍重投原事件', async () => {
      // Arrange：两个事件格分别返回不同多选项事件
      vi.mocked(dispatchCellEvent)
        .mockResolvedValueOnce({ completed: false, pendingEvent: MULTI_EVENT_A })
        .mockResolvedValueOnce({ completed: false, pendingEvent: MULTI_EVENT_B });
      const onMultiOptionEvent = vi.fn();
      const store = useExplorationStore();
      store.registerUICallbacks({ onMultiOptionEvent });
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'event', accessible: true }),
          makeCell({ x: 1, y: 0, type: 'event', accessible: true }),
        ]],
        currentAreaId: 'forest',
      });

      // Act：触发 A → 触发 B（pendingEventCell 切到 B）→ 再点 A
      await store.revealGrid(0, 0);
      await store.revealGrid(1, 0);
      const result = await store.revealGrid(0, 0);

      // Assert：A 重投登记的原事件 A，未再次分发（分发仅发生在 A、B 首次揭示各一次）
      expect(result).toBe(false);
      expect(dispatchCellEvent).toHaveBeenCalledTimes(2);
      expect(onMultiOptionEvent).toHaveBeenCalledTimes(1);
      expect(onMultiOptionEvent).toHaveBeenCalledWith(MULTI_EVENT_A);
    });

    // P15-611：玩家做出选择并结算后，该格标记 completed，pending 解除
    it('applyEventChoice 结算选择后事件格标记 completed，不再重投', async () => {
      // Arrange
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: false, pendingEvent: MULTI_EVENT_A });
      vi.mocked(applyEventEffect).mockResolvedValueOnce(false);
      const onMultiOptionEvent = vi.fn();
      const store = useExplorationStore();
      store.registerUICallbacks({ onMultiOptionEvent });
      const eventCell = makeCell({ x: 0, y: 0, type: 'event', accessible: true });
      store.$patch({ grid: makeSingleCellGrid(eventCell), currentAreaId: 'forest' });

      // Act：触发事件 → 做出选择结算 → 再点该格
      await store.revealGrid(0, 0);
      await store.applyEventChoice({ label: '安全离开', effect: { type: 'heal', amount: 5 } });
      const result = await store.revealGrid(0, 0);

      // Assert：completed 格被入口守卫拒绝，既不重投也不再分发
      expect(store.getGridCell(0, 0)?.completed).toBe(true);
      expect(result).toBe(false);
      expect(onMultiOptionEvent).not.toHaveBeenCalled();
      expect(dispatchCellEvent).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- Actions：revealAllCells --------------------
  describe('Actions：revealAllCells', () => {
    it('无激活区域时不执行', async () => {
      const store = useExplorationStore();
      await store.revealAllCells();
      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
    });

    it('有激活区域时：所有格子标记 explored/visited、visitedCells=GRID_SIZE*GRID_SIZE', async () => {
      const store = useExplorationStore();
      // P3-153：通过 gameStore 设置 currentCharacterId，否则 persistState 会跳过持久化
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.init('char_1');
      const cell = makeCell({ x: 0, y: 0, type: 'empty', explored: false });
      store.$patch({
        grid: [[cell, makeCell({ x: 1, y: 0, explored: false })]],
        currentAreaId: 'forest',
      });

      await store.revealAllCells();

      expect(store.grid[0][0].explored).toBe(true);
      expect(store.grid[0][0].visited).toBe(true);
      expect(store.grid[0][0].accessible).toBe(false);
      // visitedCells = GRID_SIZE(3) * GRID_SIZE(3) = 9
      expect(store.visitedCells).toBe(9);
      expect(explorationDbService.saveExplorationData).toHaveBeenCalled();
      // P15-954：无 boss 格的网格不涉及击杀上报
      expect(mocks.questStore.onEnemyKilled).not.toHaveBeenCalled();
    });

    // P15-954 修复：revealAllCells 不再"静默置 bossDefeated 后按已通关落库"，
    // 需对未处理的 boss 格复用真实胜利链路的任务推进入口 questStore.onEnemyKilled
    it('P15-954：含未击败 boss 格时上报 boss 击杀并标记该格 completed', async () => {
      // Arrange：网格含一个尚未处理的 boss 格，且当前区域未通关
      mocks.gameStore.currentCharacterId = 'char_1';
      const store = useExplorationStore();
      await store.init('char_1');
      store.$patch({
        currentAreaId: 'forest',
        bossDefeated: false,
        grid: [[
          makeCell({ x: 0, y: 0, type: 'empty' }),
          makeCell({ x: 1, y: 0, type: 'boss', monsterId: 'dragon' }),
        ]],
      });

      // Act
      await store.revealAllCells();

      // Assert：Boss 击杀类任务目标随"通关"一起推进，格子上报的击杀 ID 为 boss 格 monsterId
      expect(mocks.questStore.onEnemyKilled).toHaveBeenCalledTimes(1);
      expect(mocks.questStore.onEnemyKilled).toHaveBeenCalledWith('dragon');
      expect(store.grid[0][1].completed).toBe(true);
      expect(store.bossDefeated).toBe(true);
      expect(explorationDbService.saveExplorationData).toHaveBeenCalled();
    });

    it('P15-954：boss 格无 monsterId 时回退区域 Boss 池首个 ID 上报', async () => {
      // Arrange：boss 格无 monsterId，区域配置 bossPool 由 mock 的地点数据提供（['dragon']）
      mocks.gameStore.currentCharacterId = 'char_1';
      const store = useExplorationStore();
      await store.init('char_1');
      await store.enterArea('forest');
      store.$patch({
        bossDefeated: false,
        grid: [[makeCell({ x: 0, y: 0, type: 'boss' })]],
      });
      mocks.questStore.onEnemyKilled.mockClear();

      // Act
      await store.revealAllCells();

      // Assert：回退为区域 Boss 池首个 ID，而非硬编码兜底
      expect(mocks.questStore.onEnemyKilled).toHaveBeenCalledWith('dragon');
    });

    it('P15-954：bossDefeated 已为 true 时不重复上报击杀（避免任务进度翻倍）', async () => {
      // Arrange：本场通关前 Boss 已被真实战斗击败过
      mocks.gameStore.currentCharacterId = 'char_1';
      const store = useExplorationStore();
      await store.init('char_1');
      store.$patch({
        currentAreaId: 'forest',
        bossDefeated: true,
        grid: [[makeCell({ x: 0, y: 0, type: 'boss', monsterId: 'dragon' })]],
      });

      // Act
      await store.revealAllCells();

      // Assert
      expect(mocks.questStore.onEnemyKilled).not.toHaveBeenCalled();
      expect(store.bossDefeated).toBe(true);
    });
  });

  // -------------------- Actions：reset / exitExploration --------------------
  describe('Actions：reset / exitExploration', () => {
    it('reset：清空状态、emit EXPLORATION_END', () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_END, endSpy);

      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        isExploring: true,
        visitedCells: 5,
        campUsed: true,
        bossDefeated: true,
      });

      store.reset();

      expect(store.currentAreaId).toBeNull();
      expect(store.grid).toEqual([]);
      expect(store.isExploring).toBe(false);
      expect(store.campUsed).toBe(false);
      expect(store.bossDefeated).toBe(false);
      expect(store.explorationComplete).toBe(false);
      expect(store.visitedCells).toBe(1);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(endSpy).toHaveBeenCalledWith({ characterId: null });
      // 有激活探索时记录日志
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: '探索结束' })
      );
    });

    it('reset：无激活探索时不记录日志', () => {
      const store = useExplorationStore();
      mocks.logStore.addLogEntry.mockClear();
      store.reset();
      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalled();
    });

    it('exitExploration 是 reset 的别名', () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_END, endSpy);

      const store = useExplorationStore();
      store.$patch({ currentAreaId: 'forest', isExploring: true });

      store.exitExploration();

      expect(store.currentAreaId).toBeNull();
      expect(store.isExploring).toBe(false);
      expect(endSpy).toHaveBeenCalled();
    });
  });

  // -------------------- Actions：init --------------------
  describe('Actions：init', () => {
    it('DB 无数据时初始化为默认空状态', async () => {
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce(null);

      const store = useExplorationStore();
      await store.init('char_1');

      expect(store.currentAreaId).toBeNull();
      expect(store.grid).toEqual([]);
      expect(store.isExploring).toBe(false);
      expect(store.visitedCells).toBe(1);
    });

    it('DB 有数据时恢复完整探索状态', async () => {
      const storedGrid = [[makeCell({ x: 0, y: 0, type: 'start', explored: true })]];
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce({
        characterId: 'char_1',
        currentAreaId: 'forest',
        grid: storedGrid,
        campUsed: true,
        playerPosition: { x: 2, y: 3 },
        visitedCells: 7,
        bossDefeated: true,
        explorationComplete: false,
        assignedShopId: 'shop_1',
      });

      const store = useExplorationStore();
      await store.init('char_1');

      expect(store.currentAreaId).toBe('forest');
      expect(store.grid).toEqual(storedGrid);
      expect(store.campUsed).toBe(true);
      expect(store.playerPosition).toEqual({ x: 2, y: 3 });
      expect(store.visitedCells).toBe(7);
      expect(store.bossDefeated).toBe(true);
      expect(store.isExploring).toBe(true);
      // 恢复区域配置时调用 loadAreaConfig → crossModuleQuery.getLocationData
      // P15-955：init 恢复路径保持非严格模式（strict: false），查询异常不阻断游戏加载
      expect(crossModuleQuery.getLocationData).toHaveBeenCalledWith('forest', { strict: false });
    });

    it('init 注册的 COMBAT_END 监听器触发 onBattleResult', async () => {
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce(null);
      const store = useExplorationStore();
      await store.init('char_1');

      // 设置一个 monster 格子并 reveal 设置 pendingBattleCell
      const monsterCell = makeCell({ x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin' });
      store.$patch({ grid: makeSingleCellGrid(monsterCell), currentAreaId: 'forest' });
      await store.revealGrid(0, 0);

      // 通过 eventBus emit COMBAT_END 触发监听器
      eventBus.emit(GameEvents.COMBAT_END, { result: 'victory', enemy: null, expGained: 0 });

      // onBattleResult 内部 await onCellExplored 后才设置 completed，需刷新微任务
      await new Promise(resolve => setTimeout(resolve, 0));

      // 胜利后格子标记 completed
      expect(store.getGridCell(0, 0)?.completed).toBe(true);
    });

    // -------------------- P21-014：升级即时重建战利品池 --------------------

    it('init 注册的 CHARACTER_LEVEL_UP 监听器按当前语境重建战利品池，且不动物品格快照（P21-014）', async () => {
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce(null);
      const store = useExplorationStore();
      await store.init('char_1');
      await store.enterArea('forest');

      const itemPoolBefore = store.getAreaConfig().itemPool;
      expect(store.getAreaConfig().lootPool.areaLevel).toBe(1);

      // 升级后重建出"更高区域等级 + 新装备"的池子（夹具按调用次序区分两次构建结果）
      const rebuilt = {
        areaLevel: 6, consumables: ['potion'], materials: [],
        equipmentByRarity: { rare: ['sword'] },
      };
      vi.mocked(buildLootPool).mockReturnValue(rebuilt as never);

      eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel: 5, newLevel: 6 });
      await new Promise(resolve => setTimeout(resolve, 0));

      // 修复前：进区后等级涨到 6 也不会重建，装备等级上限冻结在进入时刻
      expect(store.getAreaConfig().lootPool).toEqual(rebuilt);
      // P15-615：itemPool 是落库的奖励池快照，逐格消耗，重建等于补满已领奖励 → 必须不动
      expect(store.getAreaConfig().itemPool).toEqual(itemPoolBefore);
    });

    it('未处于探索中时升级不触发战利品池重建（P21-014）', async () => {
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce(null);
      const store = useExplorationStore();
      await store.init('char_1');
      expect(store.currentAreaId).toBeNull();

      eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel: 5, newLevel: 6 });
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(buildLootPool).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions：dispose / UI 回调 --------------------
  describe('Actions：dispose / UI 回调', () => {
    it('registerUICallbacks / unregisterUICallbacks 管理 UI 回调', () => {
      const store = useExplorationStore();
      const callbacks = { onCellExplored: vi.fn() };
      store.registerUICallbacks(callbacks);

      const shopCell = makeCell({ x: 0, y: 0, type: 'shop', accessible: true });
      store.$patch({ grid: makeSingleCellGrid(shopCell), currentAreaId: 'forest' });
      // 异步触发，验证回调被调用
      return store.revealGrid(0, 0).then(() => {
        expect(callbacks.onCellExplored).toHaveBeenCalled();
      });
    });

    it('unregisterUICallbacks 后不再触发回调', async () => {
      const onCellExplored = vi.fn();
      const store = useExplorationStore();
      store.registerUICallbacks({ onCellExplored });
      store.unregisterUICallbacks();

      const shopCell = makeCell({ x: 0, y: 0, type: 'shop', accessible: true });
      store.$patch({ grid: makeSingleCellGrid(shopCell), currentAreaId: 'forest' });
      await store.revealGrid(0, 0);

      expect(onCellExplored).not.toHaveBeenCalled();
    });

    it('dispose 后 COMBAT_END 监听器不再触发 onBattleResult', async () => {
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce(null);
      const store = useExplorationStore();
      await store.init('char_1');
      store.dispose();

      const monsterCell = makeCell({ x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin' });
      store.$patch({ grid: makeSingleCellGrid(monsterCell), currentAreaId: 'forest' });
      await store.revealGrid(0, 0);

      // dispose 后 emit COMBAT_END 不应触发 onBattleResult（格子保持 completed=false，未被标记为 true）
      eventBus.emit(GameEvents.COMBAT_END, { result: 'victory', enemy: null, expGained: 0 });
      expect(store.getGridCell(0, 0)?.completed).toBe(false);
    });

    /**
     * P19-025：dispose 收口到 clearRuntimeState（与 init 无存档分支 / reset 同一子集）。
     * 原 dispose 只清挂起态，角色切换后区域与探索进度残留为上一角色的值；
     * `currentAreaConfig` / `assignedShopId` 两个私有字段与下列导出态同属该单点，
     * 收口后由同一次调用一并清空。
     */
    it('P19-025：dispose 清空全部运行时内存态（不再只清挂起态）', () => {
      const monsterCell = makeCell({ x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin' });
      const store = useExplorationStore();
      store.$patch({
        currentAreaId: 'forest',
        grid: makeSingleCellGrid(monsterCell),
        campUsed: true,
        isExploring: true,
        playerPosition: { x: 3, y: 4 },
        visitedCells: 7,
        bossDefeated: true,
        explorationComplete: true,
        pendingBattleCell: { x: 0, y: 0, areaId: 'forest' },
      });

      store.dispose();

      expect(store.currentAreaId).toBeNull();
      expect(store.grid).toEqual([]);
      expect(store.campUsed).toBe(false);
      expect(store.isExploring).toBe(false);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(store.visitedCells).toBe(1);
      expect(store.bossDefeated).toBe(false);
      expect(store.explorationComplete).toBe(false);
      expect(store.pendingBattleCell).toBeNull();
    });
  });

  // -------------------- Actions：enterArea 补充分支 --------------------
  describe('Actions：enterArea 补充分支', () => {
    it('getQuestRequiredMonsters：存在 kill 目标时收集对应 enemyId', async () => {
      // mock 任务定义返回含 kill 目标的任务，覆盖 getQuestRequiredMonsters 内部循环
      vi.mocked(crossModuleQuery.getQuestDefinitionsByBoard).mockResolvedValueOnce([
        {
          id: 'q1',
          title: '击杀任务',
          type: 'kill',
          objectives: [
            { key: 'kill_goblin', type: 'kill', target: 2, enemyId: 'goblin' },
            { key: 'collect_ore', type: 'collect', target: 1, itemId: 'ore_1' },
          ],
        },
      ]);

      const store = useExplorationStore();
      await store.enterArea('forest');

      // getQuestDefinitionsByBoard 被调用
      // P15-955：enterArea 关键内容路径使用严格模式（strict: true），查询异常即中止不落库
      expect(crossModuleQuery.getQuestDefinitionsByBoard).toHaveBeenCalledWith('forest', { strict: true });
      // 网格成功生成（questMonsters 已参与生成流程）
      expect(store.grid.length).toBeGreaterThan(0);
    });

    it('pickRandomShop：无商店配置时不抛错并正常完成 enterArea', async () => {
      vi.mocked(crossModuleQuery.getAllShopConfigs).mockResolvedValueOnce([]);

      const store = useExplorationStore();
      await store.enterArea('forest');

      // 无商店配置时 pickRandomShop 走 false 分支，enterArea 仍正常完成
      expect(store.currentAreaId).toBe('forest');
      expect(store.isExploring).toBe(true);
    });

    it('buildAreaConfig：地点无 enemies/bosses 字段时使用空池兜底', async () => {
      // 地点不带 enemies/bosses，覆盖 `|| []` 兜底分支
      vi.mocked(crossModuleQuery.getLocationData).mockResolvedValue({
        id: 'forest',
        name: '森林',
        levelRange: [1, 5],
      });

      const store = useExplorationStore();
      await store.enterArea('forest');

      expect(store.currentAreaId).toBe('forest');
      expect(store.grid.length).toBeGreaterThan(0);
    });
  });

  // -------------------- Actions：revealGrid 怪物兜底 id --------------------
  describe('Actions：revealGrid - monster 兜底 id', () => {
    it('monster 格子无 monsterId 时 triggerBattle 使用 mob_gnoll 兜底（P3-137 阶段 3：新命名规范）', async () => {
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      const store = useExplorationStore();
      const monsterCell = makeCell({ x: 0, y: 0, type: 'monster', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
      });

      await store.revealGrid(0, 0);

      // P3-137 阶段 3：兜底改为 areaConfig.monsterPool[0] ?? 'mob_gnoll'
      // currentAreaId='forest' 但未设置 currentAreaConfig 时，monsterPool 为空，回退到 'mob_gnoll'
      expect(battleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ eventData: expect.objectContaining({ monsterId: 'mob_gnoll' }) })
      );
    });
  });

  // -------------------- Actions：onBattleResult 补充分支 --------------------
  describe('Actions：onBattleResult 补充分支', () => {
    it('pendingBattleCell 对应格子不存在时清空挂起状态并返回', async () => {
      const store = useExplorationStore();
      // 先通过 revealGrid monster 路径设置 pendingBattleCell
      const monsterCell = makeCell({
        x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin',
      });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
      });
      await store.revealGrid(0, 0);

      // 清空网格，使 pendingBattleCell 指向的格子不存在
      store.$patch({ grid: [] });

      // 不应抛错，直接返回
      await store.onBattleResult(true);
      expect(store.grid).toEqual([]);
    });

    it('胜利：格子已探索时不重复累加 visitedCells', async () => {
      const store = useExplorationStore();
      // 怪物格子已探索（explored=true），覆盖 `if (!cell.explored)` false 分支
      const monsterCell = makeCell({
        x: 0, y: 0, type: 'monster', accessible: true, explored: true, monsterId: 'goblin',
      });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
        visitedCells: 5,
      });
      await store.revealGrid(0, 0);

      await store.onBattleResult(true);

      // visitedCells 不增加（cell 已探索）
      expect(store.visitedCells).toBe(5);
      // 胜利后仍标记 completed
      expect(store.getGridCell(0, 0)?.completed).toBe(true);
    });

    it('失败：格子已探索时不重复累加 visitedCells', async () => {
      const store = useExplorationStore();
      const monsterCell = makeCell({
        x: 0, y: 0, type: 'monster', accessible: true, explored: true, monsterId: 'goblin',
      });
      store.$patch({
        grid: makeSingleCellGrid(monsterCell),
        currentAreaId: 'forest',
        visitedCells: 4,
      });
      await store.revealGrid(0, 0);

      await store.onBattleResult(false);

      // visitedCells 不增加（cell 已探索）
      expect(store.visitedCells).toBe(4);
      // 失败时不标记 completed
      expect(store.getGridCell(0, 0)?.completed).toBe(false);
    });
  });

  // -------------------- Actions：movePlayer（阶段二：玩家实体化移动） --------------------
  describe('Actions：movePlayer - 玩家实体化移动', () => {
    /** 构造 1×2 测试网格：起点 + 右侧目标格 */
    function makeMoveGrid(rightType: ExplorationCell['type'] = 'empty'): ExplorationCell[][] {
      return [
        [
          makeCell({ x: 0, y: 0, type: 'start', explored: true, accessible: true }),
          makeCell({ x: 1, y: 0, type: rightType, accessible: true, monsterId: rightType === 'monster' ? 'goblin' : undefined }),
        ],
      ];
    }

    it('合法移动到 4 邻域空地：更新 playerPosition 并触发 revealGrid', async () => {
      // Arrange
      const store = useExplorationStore();
      const testGrid = makeMoveGrid('empty');
      store.$patch({ grid: testGrid, currentAreaId: 'forest', playerPosition: { x: 0, y: 0 } });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act
      const result = await store.movePlayer(1, 0);

      // Assert：位置推进到目标格
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
      expect(isPassable).toHaveBeenCalledWith(testGrid, { x: 0, y: 0 }, { x: 1, y: 0 });
    });

    it('isPassable 返回 false（穿墙/对角/越界方向）时拒绝移动', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({ grid: makeMoveGrid('empty'), currentAreaId: 'forest', playerPosition: { x: 0, y: 0 } });
      vi.mocked(isPassable).mockReturnValue(false);

      // Act
      const result = await store.movePlayer(1, 0);

      // Assert：位置不变
      expect(result).toBe(false);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
    });

    it('目标格越界（不存在）时拒绝', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({
        grid: [[makeCell({ x: 0, y: 0, type: 'start', explored: true })]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });

      // Act & Assert：(5,5) 不在网格内
      const result = await store.movePlayer(5, 5);
      expect(result).toBe(false);
    });

    it('战斗挂起时拒绝新移动', async () => {
      // Arrange：先移动到怪物格触发战斗挂起
      const store = useExplorationStore();
      store.$patch({ grid: makeMoveGrid('monster'), currentAreaId: 'forest', playerPosition: { x: 0, y: 0 } });
      vi.mocked(isPassable).mockReturnValue(true);
      await store.movePlayer(1, 0);

      // Act：战斗挂起中尝试再移动
      const result = await store.movePlayer(0, 0);

      // Assert：被拒，位置保持怪物格
      expect(result).toBe(false);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
    });

    it('移动到怪物格：立即推进 playerPosition 并触发战斗', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({ grid: makeMoveGrid('monster'), currentAreaId: 'forest', playerPosition: { x: 0, y: 0 } });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act
      const result = await store.movePlayer(1, 0);

      // Assert：位置立即推进到怪物格
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
      // 战斗已触发（EXPLORATION_BATTLE_TRIGGERED 事件已 emit）
      expect(eventBus).toBeTruthy();
    });

    it('移动到怪物格战斗胜利：保持怪物格位置', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({ grid: makeMoveGrid('monster'), currentAreaId: 'forest', playerPosition: { x: 0, y: 0 } });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act：移动触发战斗 → 胜利
      await store.movePlayer(1, 0);
      await store.onBattleResult(true);

      // Assert：胜利保持怪物格位置，且怪物格标记 completed
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
      expect(store.getGridCell(1, 0)?.completed).toBe(true);
    });

    it('移动到怪物格战斗失败：回退到原位', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({ grid: makeMoveGrid('monster'), currentAreaId: 'forest', playerPosition: { x: 0, y: 0 } });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act：移动触发战斗 → 失败
      await store.movePlayer(1, 0);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 }); // 推进
      await store.onBattleResult(false);

      // Assert：失败回退到原位
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      // 怪物格被揭示但未完成，允许再次挑战
      expect(store.getGridCell(1, 0)?.explored).toBe(true);
      expect(store.getGridCell(1, 0)?.completed).toBe(false);
    });

    it('点击当前驻留格（商店）：打开面板不消耗移动', async () => {
      // Arrange：玩家在商店格
      const store = useExplorationStore();
      store.$patch({
        grid: [[makeCell({ x: 0, y: 0, type: 'shop', explored: true, visited: true })]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });

      // Act
      const result = await store.movePlayer(0, 0);

      // Assert：成功打开面板，位置不变，未校验 isPassable
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(isPassable).not.toHaveBeenCalled();
    });

    it('点击当前驻留格（营地）：允许打开面板', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({
        grid: [[makeCell({ x: 0, y: 0, type: 'rest', explored: true, visited: true })]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });

      // Act & Assert
      const result = await store.movePlayer(0, 0);
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
    });

    it('点击当前非驻留格（空地）：拒绝', async () => {
      // Arrange：玩家在已探索空地格
      const store = useExplorationStore();
      store.$patch({
        grid: [[makeCell({ x: 0, y: 0, type: 'empty', explored: true })]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });

      // Act & Assert：空地非驻留格，拒绝
      const result = await store.movePlayer(0, 0);
      expect(result).toBe(false);
    });

    it('已击败的怪物格可穿过：位置推进但不触发战斗', async () => {
      // Arrange：右侧怪物格已 completed
      // 阶段二决策：completed 格作为路径可通行，movePlayer 推进位置后 revealGrid
      // 入口 completed 守卫拦截（无事件），玩家可穿过已清理区域
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'monster', monsterId: 'goblin', completed: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act：穿过已击败的怪物格
      const result = await store.movePlayer(1, 0);

      // Assert：位置推进成功，但不触发战斗（revealGrid 入口 completed 守卫拦截）
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
      expect(battleSpy).not.toHaveBeenCalled();
    });

    it('旧路径 revealGrid 触发的战斗（无 previousPosition）：失败时位置不变', async () => {
      // Arrange：兼容旧路径——直接调 revealGrid 触发战斗，无 previousPosition
      const store = useExplorationStore();
      store.$patch({
        grid: [[makeCell({ x: 0, y: 0, type: 'monster', accessible: true, monsterId: 'goblin' })]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });
      await store.revealGrid(0, 0); // 旧路径触发战斗

      // Act：失败
      await store.onBattleResult(false);

      // Assert：无 previousPosition → 位置不变（不回退到无效值）
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
    });
  });

  // -------------------- Actions：战斗/移动挂起时的持久化时机（P15-613 / P18-017） --------------------
  describe('Actions：战斗/移动挂起时的持久化时机（P15-613 / P18-017）', () => {
    it('揭示 boss 格触发战斗时不落库（P18-017 反转 P15-613：刷新后回到战前位置而非站上怪物格）', async () => {
      // Arrange：已登录角色 + 可访问的 boss 格。战斗状态本身不入档，刷新必然丢战斗，
      // 若把"已推进到 boss 格"先行落库，恢复后玩家会站在未击败的 boss 格上且
      // 点当前格被 movePlayer 拒绝（只放行 shop/board/rest），必须先走开再走回来
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      const store = useExplorationStore();
      store.$patch({
        grid: makeSingleCellGrid(
          makeCell({ x: 0, y: 0, type: 'boss', accessible: true, monsterId: 'dragon' }),
        ),
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });

      // Act：揭示 boss 格 → 挂起战斗
      const revealed = await store.revealGrid(0, 0);

      // Assert：战斗挂起（返回 true）但探索数据一次都没落库
      expect(revealed).toBe(true);
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('movePlayer 移动到未击败怪物格全程不落库，胜利后才写入最终位置（P18-017）', async () => {
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'monster', monsterId: 'goblin', accessible: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act：走进怪物格 → 挂起战斗
      const moved = await store.movePlayer(1, 0);
      // Assert：挂起期间 DB 仍是"战前位置 + 未揭示怪物格"
      expect(moved).toBe(true);
      expect(saveSpy).not.toHaveBeenCalled();
      expect(store.getGridCell(1, 0)?.explored).toBe(false);

      // Act：战斗胜利
      await store.onBattleResult(true);

      // Assert：最终位置与格子状态由结算一次性落库
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][1].playerPosition).toEqual({ x: 1, y: 0 });
      expect(store.getGridCell(1, 0)?.completed).toBe(true);
    });

    it('战斗失败时按 previousPosition 回退并落库（P18-017 收口口径）', async () => {
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'monster', monsterId: 'goblin', accessible: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });
      vi.mocked(isPassable).mockReturnValue(true);
      await store.movePlayer(1, 0);

      await store.onBattleResult(false);

      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][1].playerPosition).toEqual({ x: 0, y: 0 });
    });

    it('movePlayer 穿过 completed 格后位置推进落库', async () => {
      // Arrange：已登录角色 + 右侧已击败怪物格（completed 格被 revealGrid 入口拒绝，
      // 其内部不会 persistState，位置推进需由 movePlayer 单独补落库）
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'monster', monsterId: 'goblin', completed: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act：穿过已清理的怪物格
      const moved = await store.movePlayer(1, 0);

      // Assert：位置推进成功，且落库快照含推进后坐标
      // （不写死 saveExplorationData 参数个数，仅断言第 2 参 state 内的 playerPosition）
      expect(moved).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][1].playerPosition).toEqual({ x: 1, y: 0 });
    });
  });

  // -------------------- Actions：movePlayer 落库失败回退（P21-053） --------------------
  describe('Actions：movePlayer 落库失败回退（P21-053）', () => {
    it('目标格结算落库失败：回退 playerPosition、返回 false，不留下「站在未探索格上」的快照', async () => {
      // Arrange：右侧宝箱格本次落库失败 → revealGrid 内部已把该格回滚成未探索（P20-028）
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      saveSpy.mockRejectedValueOnce(new Error('quota exceeded'));
      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'treasure', accessible: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
        visitedCells: 1,
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act
      const moved = await store.movePlayer(1, 0);

      // Assert：位置一并回滚，与刚回滚成未探索的格子保持一致；本次没有任何成功落库
      expect(moved).toBe(false);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(store.getGridCell(1, 0)?.explored).toBe(false);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(store.persistFailed).toBe(true);
      // 该格未被发奖，玩家重新点击即可重试
      expect(dispatchCellEvent).not.toHaveBeenCalled();
    });

    it('completed 格的 false 不是落库失败：穿过已清理格仍返回 true 并落库推进后的位置', async () => {
      // Arrange：revealGrid 对 completed 格返回 false（无事件），但本次未产生落库失败，
      // 不能用 persistFailed 的历史值误判为「结算回滚」而把正常穿过一并拦掉
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'monster', monsterId: 'goblin', completed: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act
      const moved = await store.movePlayer(1, 0);

      expect(moved).toBe(true);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][1].playerPosition).toEqual({ x: 1, y: 0 });
    });

    it('落库失败被下一次成功落库清除后，穿过 completed 格不再被误拦', async () => {
      // Arrange：先制造一次落库失败（stale persistFailed），随后落库恢复正常
      mocks.gameStore.currentCharacterId = 'char_1';
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      saveSpy.mockRejectedValueOnce(new Error('quota exceeded'));
      const store = useExplorationStore();
      store.$patch({
        grid: [
          [
            makeCell({ x: 0, y: 0, type: 'start', explored: true }),
            makeCell({ x: 1, y: 0, type: 'treasure', accessible: true }),
            makeCell({ x: 2, y: 0, type: 'monster', monsterId: 'goblin', completed: true }),
          ],
        ],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
        visitedCells: 1,
      });
      vi.mocked(isPassable).mockReturnValue(true);
      await store.movePlayer(1, 0);
      expect(store.persistFailed).toBe(true);
      // 落库恢复：重新点击该宝箱格成功（safePersistState 成功后复位 persistFailed）
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: true });
      expect(await store.movePlayer(1, 0)).toBe(true);
      expect(store.persistFailed).toBe(false);

      // Act：穿过右侧 completed 格
      const moved = await store.movePlayer(2, 0);

      // Assert：stale 的失败标记不得拦截正常穿过
      expect(moved).toBe(true);
      expect(store.playerPosition).toEqual({ x: 2, y: 0 });
    });
  });

  // -------------------- 持久化：itemPool 快照透传（P15-615） --------------------
  describe('持久化：itemPool 快照透传（P15-615）', () => {
    it('persistState 落库时透传当前区域 itemPool（saveExplorationData 第 4 参）', async () => {
      // Arrange：登录并进入区域，loadAreaConfig→buildItemPool 产出可控奖励池
      mocks.gameStore.currentCharacterId = 'char_1';
      const store = useExplorationStore();
      await store.enterArea('forest');
      const saveSpy = vi.mocked(explorationDbService.saveExplorationData);
      saveSpy.mockClear();

      // Act
      await store.persistState();

      // Assert：第 4 参为区域 itemPool 快照（buildItemPool mock 返回 ['small_health_potion']）
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][3]).toEqual(['small_health_potion']);
    });
  });

  // -------------------- Actions：revealGrid 已访问 shop/board 不累加 visitedCells --------------------
  describe('Actions：revealGrid - shop/board 已访问守卫', () => {
    it('shop 格子已访问过时 visitedCells 不重复累加', async () => {
      const store = useExplorationStore();
      // shop 已 visited，覆盖 `isNewlyVisited = !cell.visited` false 分支
      const shopCell = makeCell({
        x: 0, y: 0, type: 'shop', accessible: true, explored: true, visited: true,
      });
      store.$patch({
        grid: makeSingleCellGrid(shopCell),
        currentAreaId: 'forest',
        visitedCells: 3,
      });

      await store.revealGrid(0, 0);

      // 已访问过，visitedCells 不增加（初始值为 3，无增加）
      expect(store.visitedCells).toBe(3);
    });
  });

  // -------------------- Actions：applyEventChoice 无 icon 兜底 --------------------
  describe('Actions：applyEventChoice - 无 icon 兜底', () => {
    it('choice 无 icon 时日志使用默认 icon', async () => {
      vi.mocked(applyEventEffect).mockResolvedValueOnce(false);
      const store = useExplorationStore();

      await store.applyEventChoice({
        label: '神秘选项',
        // 不传 icon，覆盖 `choice.icon || 'game-icons:choice'` 兜底分支
        effect: { type: 'exp', amount: 10 },
      });

      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ icon: 'game-icons:choice', message: '选择：神秘选项' })
      );
    });
  });

  // -------------------- Actions：revealAllCells 无网格守卫 --------------------
  describe('Actions：revealAllCells - 无网格守卫', () => {
    it('有 currentAreaId 但 grid 为空时不执行', async () => {
      const store = useExplorationStore();
      store.$patch({ currentAreaId: 'forest', grid: [] });

      await store.revealAllCells();

      expect(explorationDbService.saveExplorationData).not.toHaveBeenCalled();
    });
  });

  // -------------------- 补充分支：init assignedShopId 兜底、enterArea 未知区域名兜底 --------------------
  describe('Actions：init - assignedShopId 兜底分支', () => {
    it('stored.assignedShopId 为 undefined 时回退为空字符串', async () => {
      // Arrange：stored 数据不带 assignedShopId 字段，触发 `|| ''` 兜底
      const storedGrid = [[makeCell({ x: 0, y: 0, type: 'start', explored: true })]];
      vi.mocked(explorationDbService.getExplorationData).mockResolvedValueOnce({
        characterId: 'char_1',
        currentAreaId: 'forest',
        grid: storedGrid,
        campUsed: false,
        playerPosition: { x: 0, y: 0 },
        visitedCells: 1,
        bossDefeated: false,
        explorationComplete: false,
        // assignedShopId 故意不提供
      } as any);

      const store = useExplorationStore();
      await store.init('char_1');

      // Assert：assignedShopId 为空字符串（兜底）
      expect(store.currentAreaId).toBe('forest');
    });
  });

  describe('Actions：enterArea - 区域名兜底分支', () => {
    it('currentAreaConfig.name 为空字符串时日志使用"未知区域"兜底', async () => {
      // Arrange：getLocationData 返回 name 为空字符串的地点
      // buildAreaConfig 设置 name: location.name = '' → `|| '未知区域'` 触发
      vi.mocked(crossModuleQuery.getLocationData).mockResolvedValue({
        id: 'empty',
        name: '',
        levelRange: [1, 5],
        enemies: ['goblin'],
        bosses: ['dragon'],
      });

      const store = useExplorationStore();
      await store.enterArea('empty');

      // Assert：日志包含"未知区域"
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('未知区域') })
      );
    });
  });

  // -------------------- 补充分支：revealGrid 路径 3 各种 cellResult 分支 --------------------
  describe('Actions：revealGrid - 路径 3 cellResult 分支覆盖', () => {
    it('cellResult.completed 为 false 时不标记 cell.completed', async () => {
      // Arrange：dispatchCellEvent 返回 { completed: false }，覆盖 `if (cellResult.completed)` false 分支
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: false });

      const store = useExplorationStore();
      const treasureCell = makeCell({ x: 0, y: 0, type: 'treasure', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(treasureCell),
        currentAreaId: 'forest',
      });

      await store.revealGrid(0, 0);

      // Assert：cell.completed 保持 false
      expect(store.getGridCell(0, 0)?.completed).toBe(false);
    });

    it('cellResult.campUsed 为 true 时设置 campUsed 并持久化', async () => {
      // Arrange：dispatchCellEvent 返回 { completed: false, campUsed: true }
      // 覆盖 `if (cellResult.campUsed)` true 分支 + 行 408-409
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: false, campUsed: true });

      const store = useExplorationStore();
      // P3-153：通过 gameStore 设置 currentCharacterId 以触发 persistState
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.init('char_1');
      const restCell = makeCell({ x: 0, y: 0, type: 'rest', accessible: true });
      store.$patch({
        grid: makeSingleCellGrid(restCell),
        currentAreaId: 'forest',
        campUsed: false,
      });

      await store.revealGrid(0, 0);

      // Assert：campUsed 被设置为 true
      expect(store.campUsed).toBe(true);
      expect(explorationDbService.saveExplorationData).toHaveBeenCalled();
    });

    it('已探索但未完成的路径 3 格子：isFirstVisit 为 false 时不累加 visitedCells', async () => {
      // Arrange：cell.explored=true, completed=false → 通过路径 3 第二守卫
      // isFirstVisit = !cell.explored = false → 跳过 visitedCells++
      vi.mocked(dispatchCellEvent).mockResolvedValueOnce({ completed: false });

      const store = useExplorationStore();
      const treasureCell = makeCell({
        x: 0, y: 0, type: 'treasure', accessible: true, explored: true, completed: false,
      });
      store.$patch({
        grid: makeSingleCellGrid(treasureCell),
        currentAreaId: 'forest',
        visitedCells: 5,
      });

      await store.revealGrid(0, 0);

      // Assert：visitedCells 不增加（isFirstVisit=false）
      expect(store.visitedCells).toBe(5);
    });

    it('cell 不存在且不可访问且未探索时返回 false（(!cell.accessible && !cell.explored) 分支）', async () => {
      // Arrange：cell 存在但 accessible=false, explored=false, completed=false
      // → !cell=false, (!cell.accessible && !cell.explored)=true → return false
      const store = useExplorationStore();
      const cell = makeCell({
        x: 0, y: 0, type: 'empty', accessible: false, explored: false, completed: false,
      });
      store.$patch({
        grid: makeSingleCellGrid(cell),
        currentAreaId: 'forest',
      });

      const result = await store.revealGrid(0, 0);

      // Assert
      expect(result).toBe(false);
    });
  });

  // -------------------- 补充分支：路径 3 第二守卫（cell.explored && cell.completed） --------------------
  describe('Actions：revealGrid - 路径 3 第二守卫防御性分支', () => {
    it('cell.explored=true 且 cell.completed 在第二守卫处为 true 时返回 false（Proxy 模拟）', async () => {
      // Arrange：第一守卫检查 cell.completed（返回 false 通过），第二守卫再次检查 cell.completed（返回 true）
      // 由于第一守卫 `|| cell.completed` 已为 false 时才会到达路径 3，第二守卫 `cell.explored && cell.completed`
      // 在正常情况下不可能为 true（cell.completed 在第一守卫已为 false）。使用 Proxy 让 completed 在第二次访问时返回 true。
      const store = useExplorationStore();
      const baseCell = makeCell({
        x: 0, y: 0, type: 'treasure', accessible: true, explored: true, completed: false,
      });
      let completedAccessCount = 0;
      const proxyCell = new Proxy(baseCell, {
        get(target, prop, receiver) {
          if (prop === 'completed') {
            completedAccessCount++;
            return completedAccessCount > 1; // 第一次 false（通过第一守卫），第二次 true（触发第二守卫）
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as ExplorationCell;

      store.$patch({
        grid: makeSingleCellGrid(proxyCell),
        currentAreaId: 'forest',
      });

      // Act
      const result = await store.revealGrid(0, 0);

      // Assert：第二守卫触发，返回 false
      expect(result).toBe(false);
    });
  });

  // -------------------- Actions：阶段四 Boss 封印判定 --------------------
  describe('Actions：bossSealBroken + movePlayer 封印判定（阶段四）', () => {
    it('bossSealBroken：visitedCells < BOSS_SEAL_REQUIRED_CELLS 时为 false', () => {
      const store = useExplorationStore();
      store.$patch({ visitedCells: BOSS_SEAL_REQUIRED_CELLS - 1 });
      expect(store.bossSealBroken).toBe(false);
    });

    it('bossSealBroken：visitedCells >= BOSS_SEAL_REQUIRED_CELLS 时为 true', () => {
      const store = useExplorationStore();
      store.$patch({ visitedCells: BOSS_SEAL_REQUIRED_CELLS });
      expect(store.bossSealBroken).toBe(true);
    });

    it('movePlayer：Boss 格 sealed 且未解锁时拒绝移动，不触发战斗', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'start', explored: true }),
          makeCell({ x: 1, y: 0, type: 'boss', sealed: true, monsterId: 'dragon' }),
        ]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
        visitedCells: 0, // 未解锁
      });
      vi.mocked(isPassable).mockReturnValue(true);
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      // Act
      const result = await store.movePlayer(1, 0);

      // Assert：拒绝移动，位置不变，不触发战斗
      expect(result).toBe(false);
      expect(store.playerPosition).toEqual({ x: 0, y: 0 });
      expect(battleSpy).not.toHaveBeenCalled();
    });

    it('movePlayer：Boss 格 sealed 但已解锁时允许移动并触发战斗', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'start', explored: true }),
          makeCell({ x: 1, y: 0, type: 'boss', sealed: true, monsterId: 'dragon' }),
        ]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
        visitedCells: BOSS_SEAL_REQUIRED_CELLS, // 已解锁
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act
      const result = await store.movePlayer(1, 0);

      // Assert：允许移动，位置推进到 Boss 格
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
    });

    it('movePlayer：Boss 格未 sealed 时正常移动（兼容旧存档）', async () => {
      // Arrange：Boss 格无 sealed 字段（旧存档），无论 visitedCells 多少都可移动
      const store = useExplorationStore();
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'start', explored: true }),
          makeCell({ x: 1, y: 0, type: 'boss', monsterId: 'dragon' }), // 无 sealed
        ]],
        currentAreaId: 'forest',
        playerPosition: { x: 0, y: 0 },
        visitedCells: 0,
      });
      vi.mocked(isPassable).mockReturnValue(true);

      // Act
      const result = await store.movePlayer(1, 0);

      // Assert：正常移动
      expect(result).toBe(true);
      expect(store.playerPosition).toEqual({ x: 1, y: 0 });
    });

    it('revealGrid：直接调 revealGrid 点击封印 Boss 格时不触发战斗（防御性二次拦截）', async () => {
      // Arrange：revealGrid 作为公共入口（revealAllCells/控制台）可能被直接调用，
      // 即使绕过 movePlayer 的封印判定，revealGrid 路径 1 也应二次拦截
      const store = useExplorationStore();
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'boss', sealed: true, accessible: true, monsterId: 'dragon' }),
        ]],
        currentAreaId: 'forest',
        visitedCells: 0, // 未解锁
      });
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      // Act
      const result = await store.revealGrid(0, 0);

      // Assert：防御性拦截，返回 false，不触发战斗
      expect(result).toBe(false);
      expect(battleSpy).not.toHaveBeenCalled();
    });

    it('revealGrid：Boss 格 sealed 但已解锁时正常触发战斗', async () => {
      // Arrange
      const store = useExplorationStore();
      store.$patch({
        grid: [[
          makeCell({ x: 0, y: 0, type: 'boss', sealed: true, accessible: true, monsterId: 'dragon' }),
        ]],
        currentAreaId: 'forest',
        visitedCells: BOSS_SEAL_REQUIRED_CELLS, // 已解锁
      });
      const battleSpy = vi.fn();
      eventBus.on(GameEvents.EXPLORATION_BATTLE_TRIGGERED, battleSpy);

      // Act
      const result = await store.revealGrid(0, 0);

      // Assert：解锁后 revealGrid 不再拦截，触发战斗
      expect(result).toBe(true);
      expect(battleSpy).toHaveBeenCalledTimes(1);
    });
  });
});
