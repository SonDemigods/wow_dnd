/**
 * @fileoverview 共享探索网格镜像 Store（net/gridStore.ts）单元测试
 *
 * 覆盖范围：
 * 1. 初始状态与投影初值（未进副本时镜像全空、`hasGrid` 为假、进度 0）
 * 2. `applyState`：全量帧整体覆盖（旧格不残留）、`exploring:false` 直接清空且不丢播报
 * 3. `applyDelta`：格子按坐标合并不覆盖未提及格、位置在帧内全量替换、`cleared` 清空
 * 4. 查询：`cellAt` / `isAdjacent`（四邻域、对角与同格不算、无本机位置）/
 *    `canReveal` 的四种拒绝（无格、非相邻、不可达、已完成）
 * 5. 投影：`cellList` 按 y 再 x 排序、`partyPositions` 排除房主单位、
 *    `myPosition` 随 `setSelfUnitId` 变化（空串回退为房主单位）
 * 6. `progressPercent`：0 尺寸返回 0、四舍五入、100 封顶
 * 7. `pushOutcome`：上限 60 条丢最早；`dispose` 连播报一起清而 `reset` 不清
 *
 * 无外部依赖：纯内存 Store，不触网络、不触 IndexedDB，也无需定时器。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { setActivePinia } from 'pinia';
import { createTestPinia } from '../../utils/setup';
import { NET_SELF_UNIT_ID, gridCellKey, useNetGridStore } from '@/modules/net/gridStore';
import type { NetGridFeedEntry } from '@/modules/net/gridStore';
import type {
  NetExploreDeltaPayload,
  NetExploreStatePayload,
  NetGridCellWire,
  NetGridPositionWire
} from '@/modules/net/types';

/** 构造一格线格式（默认「已揭示且踩过」的已结算前格） */
function cell(x: number, y: number, overrides: Partial<NetGridCellWire> = {}): NetGridCellWire {
  return {
    x,
    y,
    type: 'empty',
    explored: true,
    accessible: false,
    visited: true,
    completed: false,
    sealed: false,
    ...overrides
  };
}

/** 构造位置表 */
function positions(list: Array<[string, number, number]>): NetGridPositionWire[] {
  return list.map(([unitId, x, y]) => ({ unitId, x, y }));
}

/** 构造全量帧（默认 3 × 2 的矿道） */
function state(overrides: Partial<NetExploreStatePayload> = {}): NetExploreStatePayload {
  return {
    areaId: 'area-mine',
    areaName: '幽暗矿道',
    width: 3,
    height: 2,
    cells: [],
    positions: [],
    visitedCells: 0,
    exploring: true,
    ...overrides
  };
}

/** 构造增量帧 */
function delta(overrides: Partial<NetExploreDeltaPayload> = {}): NetExploreDeltaPayload {
  return { cells: [], positions: [], visitedCells: 0, cleared: false, ...overrides };
}

/** 构造一条播报 */
function outcome(overrides: Partial<NetGridFeedEntry> = {}): NetGridFeedEntry {
  return {
    triggerPeerId: 'p2',
    owned: true,
    restore: false,
    x: 1,
    y: 0,
    cellType: 'monster',
    message: '你击败了一只哥布林',
    exp: 20,
    gold: 5,
    items: [],
    hpDelta: -8,
    manaDelta: 0,
    battle: false,
    persisted: true,
    ...overrides
  };
}

beforeEach(() => {
  setActivePinia(createTestPinia());
});

describe('net/gridStore 初始状态', () => {
  it('未进副本时镜像全空且所有投影取初值', () => {
    const grid = useNetGridStore();

    expect(grid.areaId).toBe('');
    expect(grid.areaName).toBe('');
    expect(grid.width).toBe(0);
    expect(grid.height).toBe(0);
    expect(grid.cells).toEqual({});
    expect(grid.positions).toEqual({});
    expect(grid.visitedCells).toBe(0);
    expect(grid.exploring).toBe(false);
    expect(grid.feed).toEqual([]);
    expect(grid.selfUnitId).toBe('player');
    expect(grid.hasGrid).toBe(false);
    expect(grid.cellList).toEqual([]);
    expect(grid.partyPositions).toEqual([]);
    expect(grid.myPosition).toBeNull();
    expect(grid.progressPercent).toBe(0);
  });

  it('格子键与房主单位标识遵循线格式口径', () => {
    expect(gridCellKey(0, 0)).toBe('0,0');
    expect(gridCellKey(-1, 5)).toBe('-1,5');
    expect(NET_SELF_UNIT_ID).toBe('player');
  });
});

describe('net/gridStore 全量帧', () => {
  it('应用全量帧后写入区域信息与格子位置', () => {
    const grid = useNetGridStore();

    grid.applyState(
      state({
        cells: [cell(0, 0, { type: 'start' }), cell(1, 0, { type: 'monster', accessible: true })],
        positions: positions([['player', 0, 0], ['party:p2', 1, 0]]),
        visitedCells: 2
      })
    );

    expect(grid.hasGrid).toBe(true);
    expect(grid.areaId).toBe('area-mine');
    expect(grid.areaName).toBe('幽暗矿道');
    expect(grid.width).toBe(3);
    expect(grid.height).toBe(2);
    expect(grid.exploring).toBe(true);
    expect(grid.visitedCells).toBe(2);
    expect(grid.cellAt(1, 0)?.type).toBe('monster');
    expect(grid.myPosition).toEqual({ x: 0, y: 0 });
  });

  it('全量帧整体覆盖，上一帧的格子不残留', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(0, 0), cell(1, 1)], positions: positions([['player', 0, 0]]) }));

    grid.applyState(state({ cells: [cell(2, 1)], positions: positions([['player', 2, 1]]), visitedCells: 1 }));

    expect(grid.cellList).toHaveLength(1);
    expect(grid.cellAt(0, 0)).toBeNull();
    expect(grid.cellAt(1, 1)).toBeNull();
    expect(grid.cellAt(2, 1)).not.toBeNull();
    expect(grid.myPosition).toEqual({ x: 2, y: 1 });
    expect(grid.visitedCells).toBe(1);
  });

  it('exploring 为假的全量帧清空镜像但保留播报', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(0, 0)], positions: positions([['player', 0, 0]]), visitedCells: 1 }));
    grid.pushOutcome(outcome());

    grid.applyState(state({ exploring: false }));

    expect(grid.exploring).toBe(false);
    expect(grid.hasGrid).toBe(false);
    expect(grid.areaId).toBe('');
    expect(grid.areaName).toBe('');
    expect(grid.width).toBe(0);
    expect(grid.height).toBe(0);
    expect(grid.cells).toEqual({});
    expect(grid.positions).toEqual({});
    expect(grid.visitedCells).toBe(0);
    expect(grid.feed).toHaveLength(1);
  });
});

describe('net/gridStore 增量帧', () => {
  it('按坐标合并，未提及的格子保持原样', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(0, 0, { type: 'start' }), cell(0, 1)], positions: positions([['player', 0, 0]]) }));

    grid.applyDelta(
      delta({
        cells: [cell(0, 1, { type: 'treasure', completed: true }), cell(1, 1, { type: 'monster', accessible: true })],
        positions: positions([['player', 0, 1]]),
        visitedCells: 3
      })
    );

    expect(grid.cellAt(0, 0)?.type).toBe('start');
    expect(grid.cellAt(0, 1)?.type).toBe('treasure');
    expect(grid.cellAt(0, 1)?.completed).toBe(true);
    expect(grid.cellAt(1, 1)?.accessible).toBe(true);
    expect(grid.cellList).toHaveLength(3);
    expect(grid.visitedCells).toBe(3);
    expect(grid.myPosition).toEqual({ x: 0, y: 1 });
  });

  it('增量帧的位置整表替换（帧内始终带全量位置）', () => {
    const grid = useNetGridStore();
    grid.applyState(
      state({ positions: positions([['player', 0, 0], ['party:p2', 1, 0], ['party:p9', 2, 0]]) })
    );

    grid.applyDelta(delta({ positions: positions([['player', 0, 0], ['party:p2', 1, 1]]) }));

    expect(grid.partyPositions).toEqual([{ unitId: 'party:p2', x: 1, y: 1 }]);
  });

  it('空增量帧不改动既有格子表', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(0, 0)], visitedCells: 1 }));

    grid.applyDelta(delta({ visitedCells: 1 }));

    expect(grid.cellList).toHaveLength(1);
    expect(grid.cellAt(0, 0)).not.toBeNull();
  });

  it('cleared 增量帧清空镜像但不丢播报', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(0, 0)], positions: positions([['player', 0, 0]]), visitedCells: 1 }));
    grid.pushOutcome(outcome());

    grid.applyDelta(delta({ cleared: true }));

    expect(grid.cells).toEqual({});
    expect(grid.positions).toEqual({});
    expect(grid.visitedCells).toBe(0);
    expect(grid.hasGrid).toBe(false);
    expect(grid.feed).toHaveLength(1);
  });
});

describe('net/gridStore 坐标查询', () => {
  it('cellAt 命中返回格子，未命中返回 null', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(1, 0, { type: 'trap' })] }));

    expect(grid.cellAt(1, 0)?.type).toBe('trap');
    expect(grid.cellAt(0, 0)).toBeNull();
    expect(grid.cellAt(9, 9)).toBeNull();
  });

  it('isAdjacent 只认四邻域，对角与同格不算相邻', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ positions: positions([['player', 1, 1]]) }));

    expect(grid.isAdjacent(0, 1)).toBe(true);
    expect(grid.isAdjacent(2, 1)).toBe(true);
    expect(grid.isAdjacent(1, 0)).toBe(true);
    expect(grid.isAdjacent(1, 2)).toBe(true);
    expect(grid.isAdjacent(0, 0)).toBe(false);
    expect(grid.isAdjacent(2, 2)).toBe(false);
    expect(grid.isAdjacent(1, 1)).toBe(false);
  });

  it('本机没有位置时 isAdjacent 恒为假', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ positions: positions([['party:p2', 1, 1]]) }));

    expect(grid.myPosition).toBeNull();
    expect(grid.isAdjacent(1, 0)).toBe(false);
  });

  it('canReveal 放行相邻的可达未完成格', () => {
    const grid = useNetGridStore();
    grid.applyState(
      state({
        cells: [cell(1, 1, { type: 'start' }), cell(1, 0, { accessible: true, explored: false })],
        positions: positions([['player', 1, 1]])
      })
    );

    expect(grid.canReveal(1, 0)).toBe(true);
  });

  it('格不存在时 canReveal 拒绝', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ positions: positions([['player', 1, 1]]) }));

    expect(grid.canReveal(1, 0)).toBe(false);
  });

  it('不可达的相邻格 canReveal 拒绝', () => {
    const grid = useNetGridStore();
    grid.applyState(
      state({
        cells: [cell(1, 0, { accessible: false })],
        positions: positions([['player', 1, 1]])
      })
    );

    expect(grid.isAdjacent(1, 0)).toBe(true);
    expect(grid.canReveal(1, 0)).toBe(false);
  });

  it('已完成的相邻可达格 canReveal 拒绝', () => {
    const grid = useNetGridStore();
    grid.applyState(
      state({
        cells: [cell(1, 0, { type: 'treasure', accessible: true, completed: true })],
        positions: positions([['player', 1, 1]])
      })
    );

    expect(grid.canReveal(1, 0)).toBe(false);
  });

  it('非相邻的可达格 canReveal 拒绝', () => {
    const grid = useNetGridStore();
    grid.applyState(
      state({
        cells: [cell(0, 0, { accessible: true })],
        positions: positions([['player', 1, 1]])
      })
    );

    expect(grid.cellAt(0, 0)?.accessible).toBe(true);
    expect(grid.isAdjacent(0, 0)).toBe(false);
    expect(grid.canReveal(0, 0)).toBe(false);
  });
});

describe('net/gridStore 投影', () => {
  it('cellList 按 y 再 x 排序供模板直接渲染', () => {
    const grid = useNetGridStore();

    grid.applyState(state({ cells: [cell(2, 0), cell(0, 1), cell(1, 0)] }));

    expect(grid.cellList.map(item => gridCellKey(item.x, item.y))).toEqual(['1,0', '2,0', '0,1']);
  });

  it('partyPositions 排除房主自身单位', () => {
    const grid = useNetGridStore();

    grid.applyState(
      state({ positions: positions([['player', 0, 0], ['party:p2', 1, 0], ['party:p9', 2, 1]]) })
    );

    expect(grid.partyPositions).toEqual([
      { unitId: 'party:p2', x: 1, y: 0 },
      { unitId: 'party:p9', x: 2, y: 1 }
    ]);
  });

  it('myPosition 随 setSelfUnitId 切换本机单位', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ positions: positions([['player', 0, 0], ['party:p2', 2, 1]]) }));

    expect(grid.myPosition).toEqual({ x: 0, y: 0 });

    grid.setSelfUnitId('party:p2');

    expect(grid.selfUnitId).toBe('party:p2');
    expect(grid.myPosition).toEqual({ x: 2, y: 1 });
  });

  it('空串单位标识回退为房主单位，位置缺失时投影为 null', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ positions: positions([['player', 0, 0]]) }));

    grid.setSelfUnitId('');

    expect(grid.selfUnitId).toBe('player');
    expect(grid.myPosition).toEqual({ x: 0, y: 0 });

    grid.setSelfUnitId('party:none');

    expect(grid.myPosition).toBeNull();
  });

  it('地图尺寸为 0 时进度返回 0', () => {
    const grid = useNetGridStore();

    grid.applyDelta(delta({ visitedCells: 5 }));

    expect(grid.width).toBe(0);
    expect(grid.height).toBe(0);
    expect(grid.progressPercent).toBe(0);
  });

  it('进度按整幅地图为分母四舍五入', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ visitedCells: 2 }));

    expect(grid.progressPercent).toBe(33);

    grid.applyState(state({ width: 4, height: 2, visitedCells: 1 }));

    expect(grid.progressPercent).toBe(13);

    grid.applyDelta(delta({ visitedCells: 2 }));

    expect(grid.progressPercent).toBe(25);
  });

  it('已踩格数超过地图容量时进度封顶 100', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ width: 2, height: 2, visitedCells: 10 }));

    expect(grid.progressPercent).toBe(100);
  });
});

describe('net/gridStore 播报流', () => {
  it('按顺序追加播报', () => {
    const grid = useNetGridStore();

    grid.pushOutcome(outcome({ message: '踩中陷阱' }));
    grid.pushOutcome(outcome({ message: '开出宝箱' }));

    expect(grid.feed.map(item => item.message)).toEqual(['踩中陷阱', '开出宝箱']);
    expect(grid.feed[1]?.owned).toBe(true);
    expect(grid.feed[1]?.persisted).toBe(true);
  });

  it('超出 60 条上限时丢弃最早的播报', () => {
    const grid = useNetGridStore();

    for (let i = 1; i <= 65; i += 1) grid.pushOutcome(outcome({ message: `动态 ${i}` }));

    expect(grid.feed).toHaveLength(60);
    expect(grid.feed[0]?.message).toBe('动态 6');
    expect(grid.feed[59]?.message).toBe('动态 65');
  });

  it('dispose 连播报一起清空，reset 不清播报', () => {
    const grid = useNetGridStore();
    grid.applyState(state({ cells: [cell(0, 0)], positions: positions([['player', 0, 0]]), visitedCells: 1 }));
    grid.pushOutcome(outcome());

    grid.reset();

    expect(grid.cells).toEqual({});
    expect(grid.exploring).toBe(false);
    expect(grid.feed).toHaveLength(1);
    expect(grid.selfUnitId).toBe('player');

    grid.dispose();

    expect(grid.feed).toEqual([]);
  });
});
