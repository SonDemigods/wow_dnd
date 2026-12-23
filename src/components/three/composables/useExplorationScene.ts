/**
 * @fileoverview 3D 探索场景投影
 * @description 3D 化改造 D1：把 exploration Store 的网格状态投影成"该渲染什么"的纯数据，
 *   渲染层只消费投影结果，不改任何业务状态。
 *
 *   三条性能口径（设计稿 §2 原则 4）：
 *   1. **仅渲染已揭示 + 前沿格**：未揭示且不与任何可见格相邻的格子不进入实例化缓冲；
 *   2. **实例化渲染**：地面瓦 / 迷雾瓦 / 墙段各用一个 InstancedMesh，一次 draw call 画完整张地图；
 *   3. **可视上限**：按到玩家的曼哈顿距离裁剪到画质档给的 `maxVisibleTiles`，作为极端区域的硬保险丝。
 *
 *   坐标映射：格子 (x, y) → 世界 (x · TILE, 0, y · TILE)，Y 轴向上。
 *   2D 侧的等距投影不再复用 —— 3D 下由相机俯仰角负责"等距感"，网格本身保持正交更省心。
 * @module components/three/composables/useExplorationScene
 */

import { isFrontierCell } from '@/modules/exploration';
import type { ExplorationCell, ExplorationState } from '@/modules/exploration';

/** 单个瓦片的边长（世界单位） */
export const TILE_SIZE = 1;
/** 迷雾瓦相对地面的抬升（避免与地面 z-fighting） */
export const FOG_TILE_Y = 0.02;
/** 墙段厚度 */
export const WALL_THICKNESS = 0.12;
/** 墙段高度 */
export const WALL_HEIGHT = 0.72;

/** 瓦片可见性三态（与 2D 侧 explored / discovered / 未知 一一对应） */
export type TileVisibility = 'explored' | 'discovered' | 'hidden';

/** 渲染计划里的一条瓦片 */
export interface TilePlan {
  /** 格子列 */
  x: number;
  /** 格子行 */
  y: number;
  /** 可见性 */
  visibility: TileVisibility;
  /** 格子类型（未知格也带类型，但渲染层只在 explored 上放道具体） */
  cellType: string;
  /** 上边（y-1 方向）是否有墙 */
  wallTop: boolean;
  /** 左边（x-1 方向）是否有墙 */
  wallLeft: boolean;
  /**
   * 是否位于最右列（地图右外边界）
   *
   * 只画外边界、不画内部右墙：内部右墙与右邻格的 left 墙是同一面墙，两批实例
   * 会在同一位置共面重叠 → Z-fighting。
   */
  wallRight: boolean;
  /** 是否位于最下行（地图下外边界），口径同 `wallRight` */
  wallBottom: boolean;
  /** 是否为封印中的 Boss 格（渲染锁门而不是传送门） */
  sealedBoss: boolean;
}

/** 实例化缓冲的一份数据 */
export interface InstanceField {
  /** 每个实例的 4×4 矩阵（列主序，长度 = count × 16） */
  matrices: Float32Array;
  /** 实例数 */
  count: number;
}

/** 场景渲染计划 */
export interface ScenePlan {
  /** 需要渲染的瓦片（已按可见性与上限裁剪） */
  tiles: TilePlan[];
  /** 玩家所在格 */
  player: { x: number; y: number } | null;
  /** 是否全部揭示完毕 */
  complete: boolean;
}

/** 格子坐标 → 世界坐标（XZ 平面） */
export function gridToWorld(x: number, y: number): [number, number] {
  return [x * TILE_SIZE, y * TILE_SIZE];
}

/** 判定单格可见性（与 2D 侧渲染条件同口径：explored ⊇ discovered ⊇ 未知） */
export function cellVisibility(cell: ExplorationCell): TileVisibility {
  if (cell.explored) return 'explored';
  if (cell.discovered) return 'discovered';
  return 'hidden';
}

/** 只有已揭示格才摆道具体（模糊可见格保持"看得见形状、看不清内容"的悬念） */
export function shouldRenderProp(visibility: TileVisibility, cellType: string): boolean {
  return visibility === 'explored' && cellType !== 'empty';
}

/** 到玩家的曼哈顿距离（用于可视上限裁剪） */
function distanceTo(player: { x: number; y: number }, x: number, y: number): number {
  return Math.abs(player.x - x) + Math.abs(player.y - y);
}

/**
 * 生成场景渲染计划（纯函数）
 *
 * @param grid - `explorationStore.state.grid`（二维 [y][x]）
 * @param playerPosition - 玩家当前格
 * @param maxTiles - 可视瓦片上限（来自画质档）
 * @param bossSealBroken - Boss 封印是否已解除（决定 Boss 格画传送门还是画锁门）
 */
export function planScene(
  grid: ExplorationCell[][],
  playerPosition: { x: number; y: number } | null,
  maxTiles: number,
  bossSealBroken = true,
): ScenePlan {
  const tiles: TilePlan[] = [];
  // 空网格（尚未进入任何区域）不算"已探明" —— 否则 3D 档在未初始化时会误显「区域已探明」
  let complete = grid.length > 0;

  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    if (!row) continue;
    for (let x = 0; x < row.length; x++) {
      const cell = row[x];
      if (!cell) continue;
      const visibility = cellVisibility(cell);
      // 前沿判定与 2D 侧共用模块层的同一个纯函数，两条渲染路径不允许分叉
      if (visibility === 'hidden' && !isFrontierCell(grid, x, y)) {
        complete = false;
        continue;
      }
      if (visibility === 'hidden') complete = false;
      tiles.push({
        x,
        y,
        visibility,
        cellType: cell.type,
        wallTop: cell.walls?.top === true,
        wallLeft: cell.walls?.left === true,
        // 迷宫生成只在界内邻居之间开通路，最右列 / 最下行的外边界墙永远封着，
        // 渲染层按边界补齐（不读 walls.right / walls.bottom，避免与邻格墙重复）
        wallRight: x + 1 >= row.length,
        wallBottom: y + 1 >= grid.length,
        sealedBoss: cell.type === 'boss' && cell.sealed === true && !bossSealBroken,
      });
    }
  }

  const limit = Math.max(1, Math.floor(maxTiles));
  if (tiles.length > limit && playerPosition) {
    tiles.sort((a, b) => distanceTo(playerPosition, a.x, a.y) - distanceTo(playerPosition, b.x, b.y));
    tiles.length = limit;
  }

  return { tiles, player: playerPosition, complete };
}

/** 平移到实例矩阵数组的偏移量 */
const MATRIX_STRIDE = 16;

/**
 * 写入一个实例矩阵（平移 × 缩放，不含旋转 —— 瓦片与墙段的朝向由各自的基础几何决定）
 *
 * 直接手写列主序 4×4，避开每帧 `new THREE.Matrix4()` 的分配压力。
 */
export function writeInstanceMatrix(
  target: Float32Array,
  index: number,
  position: [number, number, number],
  scale: [number, number, number],
): void {
  const offset = index * MATRIX_STRIDE;
  target[offset] = scale[0];
  target[offset + 1] = 0;
  target[offset + 2] = 0;
  target[offset + 3] = 0;
  target[offset + 4] = 0;
  target[offset + 5] = scale[1];
  target[offset + 6] = 0;
  target[offset + 7] = 0;
  target[offset + 8] = 0;
  target[offset + 9] = 0;
  target[offset + 10] = scale[2];
  target[offset + 11] = 0;
  target[offset + 12] = position[0];
  target[offset + 13] = position[1];
  target[offset + 14] = position[2];
  target[offset + 15] = 1;
}

/** 屏幕坐标 → 归一化设备坐标（-1..1），供射线拾取用 */
export function screenToNdc(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const x = ((clientX - rect.left) / rect.width) * 2 - 1;
  const y = -(((clientY - rect.top) / rect.height) * 2 - 1);
  // 归一化 -0 为 +0：调用方常拿它做矩阵/向量分量，-0 会让断言与序列化意外不等
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

/**
 * 把地面实例索引还原成格子
 *
 * 必须用 `buildInstanceFields` 产出的 `groundTiles`，**不能**直接索引 `plan.tiles`：
 * 未知格只进迷雾场、不进地面场，地面实例序号与 `plan.tiles` 下标会随前沿隐藏格数量
 * 整体错位（实测 10×10 新图 planLen=13 / groundCount=6，序号 4 的实例几何在 (0,1)
 * 却被认成 (4,0)），点击于是导向错误的格子。这是"点击揭示"复用 2D 侧
 * `handleCellClick` 入口的桥，映射错一次就是移错格。
 */
export function tileAtInstanceId(groundTiles: TilePlan[], instanceId: number | undefined): TilePlan | null {
  if (instanceId === undefined || instanceId < 0) return null;
  return groundTiles[instanceId] ?? null;
}

/** 六类实例场的缓冲与计数 */
export interface InstanceFieldSets {
  groundMatrices: Float32Array;
  groundCount: number;
  /** 地面实例 → 格子的映射（下标即 instanceId），未知格不进地面场故不能直接用 plan.tiles */
  groundTiles: TilePlan[];
  fogMatrices: Float32Array;
  fogCount: number;
  wallTopMatrices: Float32Array;
  wallTopCount: number;
  wallLeftMatrices: Float32Array;
  wallLeftCount: number;
  /** 地图右外边界墙实例场（用沿 Z 延展的墙几何） */
  wallRightMatrices: Float32Array;
  wallRightCount: number;
  /** 地图下外边界墙实例场（用沿 X 延展的墙几何） */
  wallBottomMatrices: Float32Array;
  wallBottomCount: number;
}

/** 单类实例的容量上限（一次分配够 20×20 全图，避免每帧重新分配 typed array） */
const FIELD_CAPACITY = 400;

/**
 * 把渲染计划摊平成六类实例缓冲（纯函数）
 *
 * 地面实例 = 已揭示 + 已发现格（迷雾实例只给未知格），保证"揭开迷雾"在视觉上是一次点亮；
 * 墙段拆成四批各一次 draw call：上墙 / 左墙取格子 `walls` 字段（内部墙与外边界一并覆盖），
 * 右墙 / 下墙只取地图外边界（内部右墙 = 右邻格左墙，重复画会共面 Z-fighting）。
 */
export function buildInstanceFields(plan: ScenePlan): InstanceFieldSets {
  const capacity = FIELD_CAPACITY;
  const groundMatrices = new Float32Array(capacity * MATRIX_STRIDE);
  const fogMatrices = new Float32Array(capacity * MATRIX_STRIDE);
  const wallTopMatrices = new Float32Array(capacity * MATRIX_STRIDE);
  const wallLeftMatrices = new Float32Array(capacity * MATRIX_STRIDE);
  const wallRightMatrices = new Float32Array(capacity * MATRIX_STRIDE);
  const wallBottomMatrices = new Float32Array(capacity * MATRIX_STRIDE);
  let groundCount = 0;
  let fogCount = 0;
  let wallTopCount = 0;
  let wallLeftCount = 0;
  let wallRightCount = 0;
  let wallBottomCount = 0;
  /** 地面实例对应的格子（下标 = 地面实例序号），射线拾取靠它回映射 */
  const groundTiles: TilePlan[] = [];

  for (const tile of plan.tiles) {
    const [wx, wz] = gridToWorld(tile.x, tile.y);
    if (tile.visibility === 'hidden') {
      if (fogCount < capacity) writeInstanceMatrix(fogMatrices, fogCount++, [wx, 0, wz], [1, 1, 1]);
    } else if (groundCount < capacity) {
      writeInstanceMatrix(groundMatrices, groundCount++, [wx, 0, wz], [1, 1, 1]);
      // 与 groundMatrices 严格同步 push（含容量夹取），实例序号即此数组下标
      groundTiles.push(tile);
    }
    if (tile.wallTop && wallTopCount < capacity) {
      writeInstanceMatrix(wallTopMatrices, wallTopCount++, [wx, WALL_HEIGHT / 2, wz - TILE_SIZE / 2], [1, 1, 1]);
    }
    if (tile.wallLeft && wallLeftCount < capacity) {
      writeInstanceMatrix(wallLeftMatrices, wallLeftCount++, [wx - TILE_SIZE / 2, WALL_HEIGHT / 2, wz], [1, 1, 1]);
    }
    // 外边界墙复用两份墙几何：右边界沿 Z 延展（同左墙形状），下边界沿 X 延展（同上墙形状）
    if (tile.wallRight && wallRightCount < capacity) {
      writeInstanceMatrix(wallRightMatrices, wallRightCount++, [wx + TILE_SIZE / 2, WALL_HEIGHT / 2, wz], [1, 1, 1]);
    }
    if (tile.wallBottom && wallBottomCount < capacity) {
      writeInstanceMatrix(wallBottomMatrices, wallBottomCount++, [wx, WALL_HEIGHT / 2, wz + TILE_SIZE / 2], [1, 1, 1]);
    }
  }

  return {
    groundMatrices,
    groundCount,
    groundTiles,
    fogMatrices,
    fogCount,
    wallTopMatrices,
    wallTopCount,
    wallLeftMatrices,
    wallLeftCount,
    wallRightMatrices,
    wallRightCount,
    wallBottomMatrices,
    wallBottomCount,
  };
}

/** 从探索状态取出渲染所需的原始输入（把 Store 结构差异收敛在这里） */
export function readGridInput(state: ExplorationState): {
  grid: ExplorationCell[][];
  player: { x: number; y: number };
} {
  return { grid: state.grid, player: { x: state.playerPosition.x, y: state.playerPosition.y } };
}
