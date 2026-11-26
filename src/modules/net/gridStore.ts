/**
 * @fileoverview 共享探索网格的镜像 Store（N2 探索协作）
 * @description 联机副本里网格只有一份，由房主持有并裁决；本 Store 是**双端同形状**的
 *              共享视图：房主侧由 `gridHostRuntime` 把本机 exploration 状态换算成同样的
 *              线格式帧写进来，队友侧由 `gridGuestRuntime` 写入房主下发的帧。
 *              因此视图层只认这一个 Store，不必区分「我是房主还是队友」。
 *
 *              口径：
 *              - **队友不落 `char_exploration`**：联机副本的格子进度是共享临时态，
 *                副本结束即弃；个人收益（经验/金币/物品）已各自落档（见 `gridGuestRuntime`）；
 *              - 全量帧覆盖、增量帧按坐标合并（与战斗快照/日志同一套收发语义，
 *                晚入房或归队的成员靠全量帧追平）；
 *              - 只存「已揭示或视野内可达」的格子，隐藏格内容不过网也不在本地留影。
 * @module net
 */
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { NetCellOutcomePayload, NetExploreDeltaPayload, NetExploreStatePayload, NetGridCellWire } from './types';

/** 播报条目：归属结果 + 本机落库结论（P21-052 口径，false 时 UI 必须显示未到账） */
export interface NetGridFeedEntry extends NetCellOutcomePayload {
  persisted: boolean;
}

/** 播报尾巴上限（超出丢弃最早的，避免长副本内存无界增长） */
const FEED_LIMIT = 60;

/** 坐标 → 格子键（与 exploration 内部 `${x},${y}` 口径一致） */
export function gridCellKey(x: number, y: number): string {
  return `${x},${y}`;
}

/** 房主自身单位 ID（与先攻序里的 `'player'` 同口径） */
export const NET_SELF_UNIT_ID = 'player';

export const useNetGridStore = defineStore('netGrid', () => {
  // ==================== 状态 ====================

  /** 区域标识（空串表示当前没有共享副本） */
  const areaId = ref('');
  /** 区域名（展示用） */
  const areaName = ref('');
  const width = ref(0);
  const height = ref(0);
  /** 格子表（键 `x,y`） */
  const cells = ref<Record<string, NetGridCellWire>>({});
  /** 单位位置表（键单位 ID） */
  const positions = ref<Record<string, { x: number; y: number }>>({});
  /** 已踩格数（房主口径，双端同值） */
  const visitedCells = ref(0);
  /** 房主是否仍在副本中 */
  const exploring = ref(false);
  /** 播报流（格子事件结果，含队友触发的只读播报） */
  const feed = ref<NetGridFeedEntry[]>([]);
  /** 本机单位 ID（房主 `player`，队友 `party:<selfId>`，由运行时写入） */
  const selfUnitId = ref(NET_SELF_UNIT_ID);

  // ==================== 计算属性 ====================

  /** 是否有可展示的共享网格 */
  const hasGrid = computed(() => exploring.value && width.value > 0);
  /** 渲染用格子列表（按行优先排序，模板直接 v-for） */
  const cellList = computed<NetGridCellWire[]>(() =>
    Object.values(cells.value).sort((a, b) => (a.y - b.y) || (a.x - b.x))
  );
  /** 队友位置（排除房主自身单位，供房主网格叠加角标） */
  const partyPositions = computed(() =>
    Object.entries(positions.value)
      .filter(([unitId]) => unitId !== NET_SELF_UNIT_ID)
      .map(([unitId, pos]) => ({ unitId, ...pos }))
  );
  /** 本机位置 */
  const myPosition = computed(() => positions.value[selfUnitId.value] ?? null);
  /** 探索进度百分比（整幅地图为分母，未揭示部分也计入，与房主面板口径一致） */
  const progressPercent = computed(() => {
    const total = width.value * height.value;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((visitedCells.value / total) * 100));
  });

  // ==================== 查询 ====================

  function cellAt(x: number, y: number): NetGridCellWire | null {
    return cells.value[gridCellKey(x, y)] ?? null;
  }

  /** 是否为四邻域（与探索模块 `isPassable` 的规则 1 同口径） */
  function isAdjacent(x: number, y: number): boolean {
    const mine = myPosition.value;
    if (!mine) return false;
    return Math.abs(x - mine.x) + Math.abs(y - mine.y) === 1;
  }

  /** 本机是否可点击该格上行揭示意图（真正的裁决仍在房主侧） */
  function canReveal(x: number, y: number): boolean {
    const cell = cellAt(x, y);
    if (!cell || cell.completed) return false;
    return cell.accessible && isAdjacent(x, y);
  }

  // ==================== 动作 ====================

  function mergeCells(list: readonly NetGridCellWire[]): void {
    if (list.length === 0) return;
    const next = { ...cells.value };
    for (const cell of list) {
      next[gridCellKey(cell.x, cell.y)] = cell;
    }
    cells.value = next;
  }

  function mergePositions(list: readonly { unitId: string; x: number; y: number }[]): void {
    const next: Record<string, { x: number; y: number }> = {};
    for (const item of list) next[item.unitId] = { x: item.x, y: item.y };
    positions.value = next;
  }

  /** 应用全量帧（进副本 / 入房 / 归队追平） */
  function applyState(payload: NetExploreStatePayload): void {
    exploring.value = payload.exploring;
    if (!payload.exploring) {
      reset();
      return;
    }
    areaId.value = payload.areaId;
    areaName.value = payload.areaName;
    width.value = payload.width;
    height.value = payload.height;
    cells.value = {};
    mergeCells(payload.cells);
    mergePositions(payload.positions);
    visitedCells.value = payload.visitedCells;
  }

  /** 应用增量帧（每次揭示 / 移动） */
  function applyDelta(payload: NetExploreDeltaPayload): void {
    if (payload.cleared) {
      reset();
      return;
    }
    mergeCells(payload.cells);
    mergePositions(payload.positions);
    visitedCells.value = payload.visitedCells;
  }

  /** 追加一条播报 */
  function pushOutcome(entry: NetGridFeedEntry): void {
    feed.value = [...feed.value, entry].slice(-FEED_LIMIT);
  }

  /** 设置本机单位 ID */
  function setSelfUnitId(unitId: string): void {
    selfUnitId.value = unitId || NET_SELF_UNIT_ID;
  }

  /** 清空共享视图（离房 / 房主退出副本） */
  function reset(): void {
    areaId.value = '';
    areaName.value = '';
    width.value = 0;
    height.value = 0;
    cells.value = {};
    positions.value = {};
    visitedCells.value = 0;
    exploring.value = false;
  }

  /** 彻底销毁（连播报一起清） */
  function dispose(): void {
    reset();
    feed.value = [];
  }

  return {
    // 状态
    areaId,
    areaName,
    width,
    height,
    cells,
    positions,
    visitedCells,
    exploring,
    feed,
    selfUnitId,
    // 计算属性
    hasGrid,
    cellList,
    partyPositions,
    myPosition,
    progressPercent,
    // 查询
    cellAt,
    isAdjacent,
    canReveal,
    // 动作
    applyState,
    applyDelta,
    pushOutcome,
    setSelfUnitId,
    reset,
    dispose
  };
});

/** Store 实例类型 */
export type NetGridStoreInstance = ReturnType<typeof useNetGridStore>;
