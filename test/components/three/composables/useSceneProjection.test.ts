/**
 * @fileoverview 3D 场景几何 / 相机 / 站位投影测试（3D 化改造 D1-D2）
 * @description 这三个文件是 3D 层的"可测面"：相机数学、实例化缓冲、可视裁剪与站位投影
 *   全部是纯函数，渲染层只是把它们的结果搬到 GPU。渲染表现由人工清单兜底。
 */

import { describe, it, expect } from 'vitest';
import {
  CAMERA_LIMITS,
  SCENE_HINT_POINTER,
  SCENE_HINT_TOUCH,
  TOUCH_ZOOM_DEADZONE,
  clampPose,
  defaultPose,
  detectCoarsePointer,
  gestureDown,
  gestureMove,
  gestureUp,
  isOverlayTarget,
  orbitBy,
  panBy,
  poseToEye,
  sceneHint,
  startGesture,
  stepZoom,
} from '@/components/three/composables/useSceneCamera';
import {
  ALLY_X,
  DEPTH_STAGGER,
  FACING_LEFT,
  FACING_RIGHT,
  HIT_MAX_WIDTH,
  HIT_MIN_WIDTH,
  LABEL_HEADROOM,
  LABEL_STAGGER_PX,
  MAX_FRAME_DISTANCE,
  MIN_FRONT_GAP,
  MIN_VISIBLE_HEIGHT,
  SIDE_SPACING,
  UNIT_HALF_WIDTH,
  LABEL_MAX_TIERS,
  NARROW_STAGE_PX,
  MAX_STAGE_GRIT,
  STAGE_BRAZIER_X,
  STAGE_BRAZIER_Z,
  STAGE_GRIT_COLS,
  STAGE_GRIT_DX,
  STAGE_GRIT_DZ,
  STAGE_GRIT_LANE_ABS_Z,
  STAGE_GRIT_MIN_CLEARANCE,
  STAGE_GRIT_ROWS,
  STAGE_GRIT_X0,
  STAGE_GRIT_Z0,
  STAGE_MONOLITH_XS,
  STAGE_MONOLITH_Z,
  clampHpPercent,
  estimateLabelWidth,
  planHitWidths,
  planLabelLifts,
  planStageFraming,
  planStageProps,
  planStageUnits,
  planUnitBars,
  shouldCompactLabels,
  stageCameraTarget,
  stageCellHash01,
  stageCommandKeys,
  stageVisibleHeight,
} from '@/components/three/composables/useCombatStage';
import type { CombatStageSnapshot } from '@/components/three/composables/useCombatStage';
import {
  EFFECT_DURATIONS,
  clampUnit,
  easeInOutQuad,
  easeOutCubic,
  effectProgress,
  effectTransform,
  lerpPoint,
  planStageEffects,
} from '@/components/three/composables/stageEffects';
import type { StageAnchor, StageEffect, StageEffectCommand } from '@/components/three/composables/stageEffects';
import { floaterOfPayload } from '@/components/three/composables/useCombatStage3D';
import { deltaToMs } from '@/components/three/loopDelta';
import {
  TILE_SIZE,
  WALL_HEIGHT,
  buildInstanceFields,
  cellVisibility,
  gridToWorld,
  planScene,
  readGridInput,
  screenToNdc,
  shouldRenderProp,
  tileAtInstanceId,
  writeInstanceMatrix,
} from '@/components/three/composables/useExplorationScene';
import type { ExplorationCell } from '@/modules/exploration';

/** 造一格（只填渲染关心的字段） */
function cell(overrides: Partial<ExplorationCell> = {}): ExplorationCell {
  return {
    x: 0,
    y: 0,
    type: 'empty',
    explored: false,
    accessible: true,
    visited: false,
    ...overrides,
  };
}

/** 造 n×n 网格，按回调决定每格状态 */
function makeGrid(n: number, build: (x: number, y: number) => Partial<ExplorationCell>): ExplorationCell[][] {
  return Array.from({ length: n }, (_, y) =>
    Array.from({ length: n }, (_, x) => cell({ x, y, ...build(x, y) })),
  );
}

describe('相机位姿数学', () => {
  it('俯仰被夹在 30°~70°（复刻等距观感，不允许钻到地板下）', () => {
    expect(clampPose({ ...defaultPose(), pitch: 0 }).pitch).toBeCloseTo(CAMERA_LIMITS.minPitch);
    expect(clampPose({ ...defaultPose(), pitch: Math.PI }).pitch).toBeCloseTo(CAMERA_LIMITS.maxPitch);
  });

  it('视距被夹在限位内', () => {
    expect(clampPose({ ...defaultPose(), distance: 0.1 }).distance).toBe(CAMERA_LIMITS.minDistance);
    expect(clampPose({ ...defaultPose(), distance: 9999 }).distance).toBe(CAMERA_LIMITS.maxDistance);
  });

  it('NaN / Infinity 位姿回落到缺省而不是把相机甩飞', () => {
    const safe = clampPose({ targetX: NaN, targetZ: Infinity, distance: NaN, yaw: NaN, pitch: NaN });
    for (const value of Object.values(safe)) expect(Number.isFinite(value)).toBe(true);
  });

  it('眼睛高度 = 视距 × sin(俯仰)，水平半径 = 视距 × cos(俯仰)', () => {
    const pose = { targetX: 0, targetZ: 0, distance: 10, yaw: 0, pitch: Math.PI / 4 };
    const [x, y, z] = poseToEye(pose);
    expect(y).toBeCloseTo(10 * Math.SQRT1_2);
    expect(z).toBeCloseTo(10 * Math.SQRT1_2);
    expect(x).toBeCloseTo(0);
  });

  it('拖拽改变方位角与俯仰角（向下拖更俯视、向右拖转体）', () => {
    const base = defaultPose();
    const next = orbitBy(base, 100, 50);
    expect(next.yaw).toBeLessThan(base.yaw);
    expect(next.pitch).toBeGreaterThan(base.pitch);
    // 幅度过大时被夹到上限，不会钻到地板下或翻过顶
    expect(clampPose(orbitBy(base, 0, 9999)).pitch).toBeCloseTo(CAMERA_LIMITS.maxPitch);
  });

  it('滚轮正向拉远、负向拉近', () => {
    const base = defaultPose();
    expect(stepZoom(base, 100).distance).toBeGreaterThan(base.distance);
    expect(stepZoom(base, -100).distance).toBeLessThan(base.distance);
  });

  it('平移按视距比例缩放（拉得越远拖得越快）', () => {
    const base = defaultPose();
    const near = panBy({ ...base, distance: 8 }, 50, 0);
    const far = panBy({ ...base, distance: 32 }, 50, 0);
    expect(Math.abs(far.targetX - base.targetX) + Math.abs(far.targetZ - base.targetZ))
      .toBeGreaterThan(Math.abs(near.targetX - base.targetX) + Math.abs(near.targetZ - base.targetZ));
  });
});

describe('屏幕坐标 → NDC', () => {
  it('中心点为 (0,0)，四角为 ±1', () => {
    const rect = { left: 10, top: 20, width: 200, height: 100 };
    expect(screenToNdc(110, 70, rect)).toEqual({ x: 0, y: 0 });
    expect(screenToNdc(10, 20, rect)).toEqual({ x: -1, y: 1 });
    expect(screenToNdc(210, 120, rect)).toEqual({ x: 1, y: -1 });
  });

  it('尺寸为 0 时返回中心而不是除零出 NaN', () => {
    expect(screenToNdc(0, 0, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0, y: 0 });
  });
});

describe('探索场景渲染计划', () => {
  it('格子坐标按瓦片边长映射到世界坐标', () => {
    expect(gridToWorld(3, 5)).toEqual([3 * TILE_SIZE, 5 * TILE_SIZE]);
  });

  it('可见性判定与 2D 侧同口径（explored 优先于 discovered）', () => {
    expect(cellVisibility(cell({ explored: true, discovered: true }))).toBe('explored');
    expect(cellVisibility(cell({ discovered: true }))).toBe('discovered');
    expect(cellVisibility(cell({}))).toBe('hidden');
  });

  it('只有已揭示格摆道具体，空格永不摆', () => {
    expect(shouldRenderProp('explored', 'treasure')).toBe(true);
    expect(shouldRenderProp('discovered', 'treasure')).toBe(false);
    expect(shouldRenderProp('explored', 'empty')).toBe(false);
  });

  it('未揭示且不与任何可见格相邻的格子完全不进缓冲（前沿渲染）', () => {
    const grid = makeGrid(5, (x, y) => (x === 0 && y === 0 ? { explored: true, discovered: true } : {}));
    const plan = planScene(grid, { x: 0, y: 0 }, 400);
    const keys = plan.tiles.map(t => `${t.x},${t.y}`).sort();
    expect(keys).toEqual(['0,0', '0,1', '1,0']);
    expect(plan.complete).toBe(false);
  });

  it('全部揭示完毕时 complete 为真', () => {
    const grid = makeGrid(3, () => ({ explored: true, discovered: true }));
    expect(planScene(grid, { x: 0, y: 0 }, 400).complete).toBe(true);
  });

  it('空网格（尚未进入区域）不算已探明，避免误显「区域已探明」', () => {
    // 3D 档下网格由 useExplorationSession 生成；初始化前 grid 长度 0，
    // 若 complete 仍为 true，HUD 会在 0% 进度时打出「区域已探明」
    const plan = planScene([], null, 400);
    expect(plan.complete).toBe(false);
    expect(plan.tiles).toHaveLength(0);
  });

  it('超上限时按到玩家的曼哈顿距离裁剪', () => {
    const grid = makeGrid(9, () => ({ explored: true, discovered: true }));
    const plan = planScene(grid, { x: 4, y: 4 }, 9);
    expect(plan.tiles).toHaveLength(9);
    expect(plan.tiles.every(t => Math.abs(t.x - 4) + Math.abs(t.y - 4) <= 2)).toBe(true);
  });

  it('墙体与封印 Boss 标记透传到计划里', () => {
    const grid = [[cell({ x: 0, y: 0, explored: true, walls: { top: true, left: false, right: false, bottom: false } })],
      [cell({ x: 0, y: 1, type: 'boss', sealed: true, explored: true })]];
    const plan = planScene(grid as ExplorationCell[][], { x: 0, y: 0 }, 100, false);
    expect(plan.tiles[0]?.wallTop).toBe(true);
    expect(plan.tiles[0]?.wallLeft).toBe(false);
    expect(plan.tiles[1]?.sealedBoss).toBe(true);
    // 封印已解除时 Boss 格画传送门而不是锁门
    expect(planScene(grid as ExplorationCell[][], { x: 0, y: 0 }, 100, true).tiles[1]?.sealedBoss).toBe(false);
  });

  it('地图外边界：最右列 wallRight、最下行 wallBottom，内部格两者皆 false', () => {
    const grid = makeGrid(3, () => ({ explored: true, discovered: true }));
    const plan = planScene(grid, { x: 1, y: 1 }, 100);
    expect(plan.tiles).toHaveLength(9);
    for (const tile of plan.tiles) {
      // 迷宫生成只在界内邻居之间开通路，最右列 / 最下行的外边界必然封墙，
      // 而渲染层内部墙只画 top / left，右与下两条边界必须按索引边界补齐
      expect(tile.wallRight).toBe(tile.x === 2);
      expect(tile.wallBottom).toBe(tile.y === 2);
    }
    expect(plan.tiles.find(t => t.x === 1 && t.y === 1)).toMatchObject({ wallRight: false, wallBottom: false });
  });

  it('右 / 下边界实例场只收外边界，实例数与矩阵平移分量逐一对应', () => {
    // 每格四面全封墙：上墙 / 左墙照旧逐格取 walls 字段（3×3 共 9 + 9），
    // 右墙 / 下墙只认索引边界（内部右墙 = 右邻格左墙，重复画会共面 Z-fighting）
    const grid = makeGrid(3, () => ({
      explored: true,
      discovered: true,
      walls: { top: true, right: true, bottom: true, left: true },
    }));
    const plan = planScene(grid, { x: 1, y: 1 }, 100);
    const fields = buildInstanceFields(plan);
    expect(fields.wallTopCount).toBe(9);
    expect(fields.wallLeftCount).toBe(9);
    expect(fields.wallRightCount).toBe(3);
    expect(fields.wallBottomCount).toBe(3);

    // 实例按行主序产出：右墙依次为 (2,0)(2,1)(2,2)，下墙依次为 (0,2)(1,2)(2,2)
    // 矩阵落在 Float32Array 上，高度分量按 Float32 精度比对（0.72/2 存不进 float32）
    const wallY = new Float32Array([WALL_HEIGHT / 2])[0];
    for (let i = 0; i < fields.wallRightCount; i += 1) {
      const offset = i * 16;
      expect([
        fields.wallRightMatrices[offset + 12],
        fields.wallRightMatrices[offset + 13],
        fields.wallRightMatrices[offset + 14],
      ]).toEqual([2 * TILE_SIZE + TILE_SIZE / 2, wallY, i * TILE_SIZE]);
      // 单位缩放（与上墙 / 左墙同一套矩阵写法）
      expect(fields.wallRightMatrices[offset]).toBe(1);
      expect(fields.wallRightMatrices[offset + 15]).toBe(1);
    }
    for (let i = 0; i < fields.wallBottomCount; i += 1) {
      const offset = i * 16;
      expect([
        fields.wallBottomMatrices[offset + 12],
        fields.wallBottomMatrices[offset + 13],
        fields.wallBottomMatrices[offset + 14],
      ]).toEqual([i * TILE_SIZE, wallY, 2 * TILE_SIZE + TILE_SIZE / 2]);
      expect(fields.wallBottomMatrices[offset]).toBe(1);
      expect(fields.wallBottomMatrices[offset + 15]).toBe(1);
    }
    // 高度确实是墙高中点（不是贴地也不是浮空），排除"写错 Y 分量却恰好通过"的假绿
    expect(wallY).toBeCloseTo(WALL_HEIGHT / 2, 6);
  });

  it('边界墙实例场不影响地面场与 groundTiles 的严格同序关系', () => {
    // 地面场是点击落格的回映射表，新增两个墙场不得扰动它的下标语义
    const grid = makeGrid(3, (x, y) => {
      if (x === 2 && y === 2) return {};                                  // 未知前沿格（迷雾）
      return { explored: true, discovered: true, walls: { top: true, right: true, bottom: true, left: true } };
    });
    const plan = planScene(grid, { x: 0, y: 0 }, 100);
    const fields = buildInstanceFields(plan);
    expect(fields.groundCount).toBe(fields.groundTiles.length);
    expect(fields.groundTiles.map(t => `${t.x},${t.y}`)).not.toContain('2,2');
    for (let i = 0; i < fields.groundCount; i += 1) {
      const tile = fields.groundTiles[i];
      const offset = i * 16;
      expect([fields.groundMatrices[offset + 12], fields.groundMatrices[offset + 14]]).toEqual([
        tile.x * TILE_SIZE,
        tile.y * TILE_SIZE,
      ]);
    }
    // 未知前沿格仍在迷雾场里（能看见形状、点得进去）
    expect(fields.fogCount).toBe(1);
    // 未知前沿格的边界墙照样画（与既有上墙 / 左墙在未知格上的表现一致）
    expect(fields.wallRightCount).toBe(3);
    expect(fields.wallBottomCount).toBe(3);
  });

  it('实例矩阵按列主序写入缩放与平移', () => {
    const buffer = new Float32Array(16 * 2);
    writeInstanceMatrix(buffer, 1, [2, 3, 4], [5, 6, 7]);
    const offset = 16;
    expect([buffer[offset], buffer[offset + 5], buffer[offset + 10]]).toEqual([5, 6, 7]);
    expect([buffer[offset + 12], buffer[offset + 13], buffer[offset + 14]]).toEqual([2, 3, 4]);
    expect(buffer[offset + 15]).toBe(1);
    expect(buffer[0]).toBe(0);
  });

  it('实例索引映射回格子（点击揭示的桥）', () => {
    const grid = makeGrid(2, () => ({ explored: true, discovered: true }));
    const plan = planScene(grid, { x: 0, y: 0 }, 100);
    const { groundTiles } = buildInstanceFields(plan);
    expect(tileAtInstanceId(groundTiles, 0)).toMatchObject({ x: 0, y: 0 });
    expect(tileAtInstanceId(groundTiles, -1)).toBeNull();
    expect(tileAtInstanceId(groundTiles, undefined)).toBeNull();
    expect(tileAtInstanceId(groundTiles, 9999)).toBeNull();
  });

  it('地面实例序号必须跳过未知格计数，不能拿 plan.tiles 直接索引', () => {
    // 未知格只进迷雾场：若按 plan.tiles 下标回映射，序号会随前沿隐藏格数量整体错位，
    // 点击于是导向错误的格子（实测 10×10 新图 groundCount=6 时序号 4 指错格）
    const grid = makeGrid(3, (x, y) => {
      if (x === 1 && y === 0) return {};                                  // 未知（迷雾）
      if (x === 0 && y === 1) return {};                                  // 未知（迷雾）
      return { explored: true, discovered: true };
    });
    const plan = planScene(grid, { x: 0, y: 0 }, 100);
    const fields = buildInstanceFields(plan);
    const groundIndices = fields.groundTiles.map(t => `${t.x},${t.y}`);

    // 与地面实例矩阵逐一对应：第 i 个实例的平移分量就是 groundTiles[i] 的世界坐标
    expect(fields.groundCount).toBe(groundIndices.length);
    expect(groundIndices).not.toContain('1,0');
    expect(groundIndices).not.toContain('0,1');
    for (let i = 0; i < fields.groundCount; i += 1) {
      const tile = fields.groundTiles[i];
      const offset = i * 16;
      expect([fields.groundMatrices[offset + 12], fields.groundMatrices[offset + 14]]).toEqual([
        tile.x * TILE_SIZE,
        tile.y * TILE_SIZE,
      ]);
    }
    // 用 plan.tiles 直接索引会拿到隐藏格，正是这个 bug 的形态
    const wrong = plan.tiles.find(t => t.visibility === 'hidden');
    expect(wrong).toBeTruthy();
  });

  it('从探索状态读取网格与玩家位置', () => {
    const grid = makeGrid(2, () => ({ explored: true }));
    const input = readGridInput({
      currentAreaId: 'elwynn',
      grid,
      campUsed: false,
      playerPosition: { x: 1, y: 1 },
      visitedCells: 4,
      bossDefeated: false,
      explorationComplete: true,
    });
    expect(input.grid).toBe(grid);
    expect(input.player).toEqual({ x: 1, y: 1 });
  });
});

describe('战斗舞台站位', () => {
  const snapshot: CombatStageSnapshot = {
    initiativeOrder: ['mob_brown_bear', 'player', 'pet', 'mob_gnoll'],
    activeUnitId: 'player',
    player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior', alive: true },
    pet: { petId: 'wolf', name: '灰狼', hp: 30, maxHp: 30, alive: true },
    enemies: [
      { id: 'mob_gnoll', dataId: 'mob_gnoll', name: '豺狼人', hp: 10, maxHp: 25 },
      { id: 'mob_brown_bear', dataId: 'mob_brown_bear', name: '棕熊', hp: 0, maxHp: 40, alive: false },
    ],
  };

  it('血量百分比夹在 0~1，脏数据不产出 NaN', () => {
    expect(clampHpPercent(50, 100)).toBe(0.5);
    expect(clampHpPercent(-10, 100)).toBe(0);
    expect(clampHpPercent(200, 100)).toBe(1);
    expect(clampHpPercent(1, 0)).toBe(0);
    expect(clampHpPercent(NaN, 10)).toBe(0);
  });

  it('玩家 / 宠物 / 队友在我方一侧，敌人在另一侧且朝向相对', () => {
    const units = planStageUnits(snapshot);
    const allies = units.filter(u => u.side === 'ally');
    const enemies = units.filter(u => u.side === 'enemy');
    expect(allies).toHaveLength(2);
    expect(enemies).toHaveLength(2);
    expect(allies.every(u => u.position[0] < 0)).toBe(true);
    expect(enemies.every(u => u.position[0] > 0)).toBe(true);
    expect(allies.every(u => u.facing === FACING_RIGHT)).toBe(true);
    expect(enemies.every(u => u.facing === FACING_LEFT)).toBe(true);
  });

  it('同侧沿屏幕横向（世界 X）展开，Z 只做前后错落', () => {
    const units = planStageUnits(snapshot);
    const allies = units.filter(u => u.side === 'ally');
    expect(allies[0]?.unitId).toBe('player');
    expect(allies[1]?.unitId).toBe('pet');
    // 相机在 +Z 侧看原点，屏幕左右 = 世界 X。旧口径把同侧单位沿 Z 排开，
    // 三个敌人在屏幕上叠成一列互相遮挡（真机验收「人物太小且有重叠」）
    expect(allies[1]!.position[0] - allies[0]!.position[0]).toBeCloseTo(SIDE_SPACING);
    expect(allies[0]!.position[0]).toBeCloseTo(ALLY_X - SIDE_SPACING / 2);
    // 前后错落只用来分开剪影，量级必须远小于横向间距
    expect(allies[0]!.position[2]).toBeCloseTo(-DEPTH_STAGGER);
    expect(allies[1]!.position[2]).toBeCloseTo(DEPTH_STAGGER);
  });

  it('孤身一个单位站在站位带中心，不做前后错落', () => {
    const units = planStageUnits({
      ...snapshot,
      pet: null,
      enemies: [{ id: 'mob_wolf', dataId: 'mob_wolf', name: '恶狼', hp: 10, maxHp: 10 }],
    });
    const player = units.find(u => u.unitId === 'player');
    expect(player?.position[0]).toBeCloseTo(ALLY_X);
    expect(player?.position[2]).toBe(0);
  });

  it('单位再多也不越过中线，两军始终保留对峙间隙', () => {
    const units = planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      pet: { petId: 'wolf', name: '灰狼', hp: 30, maxHp: 30 },
      partyUnits: [
        { id: 'party:a', name: '甲', hp: 40, maxHp: 40 },
        { id: 'party:b', name: '乙', hp: 40, maxHp: 40 },
        { id: 'party:c', name: '丙', hp: 40, maxHp: 40 },
      ],
      enemies: [1, 2, 3, 4, 5].map(i => ({ id: `e${i}`, dataId: 'mob_wolf', name: `恶狼${i}`, hp: 10, maxHp: 10 })),
    });
    const allyX = units.filter(u => u.side === 'ally').map(u => u.position[0]);
    const enemyX = units.filter(u => u.side === 'enemy').map(u => u.position[0]);
    const innerAlly = Math.max(...allyX);
    const innerEnemy = Math.min(...enemyX);
    expect(innerAlly).toBeLessThan(0);
    expect(innerEnemy).toBeGreaterThan(0);
    expect(innerEnemy - innerAlly).toBeGreaterThanOrEqual(MIN_FRONT_GAP - 1e-6);
  });

  describe('头顶资源条投影', () => {
    it('没有资源输入时只有一条生命条，数值净化为非负整数', () => {
      const bars = planUnitBars(23.7, 40);
      expect(bars).toHaveLength(1);
      expect(bars[0]).toMatchObject({ key: 'hp', label: '生命', current: 23, max: 40, tone: 'hp' });
      expect(bars[0]!.percent).toBeCloseTo(0.5925, 3);
    });

    it('脏数据不产出 NaN：非有限值归零、上限非法时比例为 0', () => {
      expect(planUnitBars(Number.NaN, 100)[0]).toMatchObject({ current: 0, percent: 0 });
      expect(planUnitBars(50, 0)[0]!.percent).toBe(0);
      expect(planUnitBars(-8, 100)[0]!.current).toBe(0);
    });

    it('至多带一条主资源，法力按 mp 配色、职业资源按 resource 配色', () => {
      const bars = planUnitBars(80, 100, [
        { type: 'mana', label: '法力', current: 40, max: 120 },
        { type: 'combo_point', label: '连击', current: 3, max: 5 },
      ]);
      expect(bars).toHaveLength(2);
      expect(bars[1]).toMatchObject({ key: 'res:mana', label: '法力', tone: 'mp', current: 40, max: 120 });
      expect(bars[1]!.percent).toBeCloseTo(1 / 3, 3);
      const rage = planUnitBars(80, 100, [{ type: 'rage', label: '怒气', current: 55, max: 100 }]);
      expect(rage[1]!.tone).toBe('resource');
    });

    it('上限为 0 / 非有限的资源被丢弃，不画空条', () => {
      expect(planUnitBars(10, 20, [{ type: 'rage', label: '怒气', current: 0, max: 0 }])).toHaveLength(1);
      expect(planUnitBars(10, 20, [{ type: 'rage', label: '怒气', current: 0, max: Number.NaN }])).toHaveLength(1);
    });

    it('站位单位自带资源条，敌方仍只有生命条', () => {
      const units = planStageUnits({
        ...snapshot,
        player: { ...snapshot.player, resources: [{ type: 'rage', label: '怒气', current: 30, max: 100 }] },
      });
      expect(units.find(u => u.unitId === 'player')?.bars).toHaveLength(2);
      expect(units.find(u => u.unitId === 'player')?.bars[1]?.label).toBe('怒气');
      expect(units.find(u => u.unitId === 'mob_gnoll')?.bars).toHaveLength(1);
    });
  });

  it('当前行动单位被标记，死亡单位保留在队列里', () => {
    const units = planStageUnits(snapshot);
    expect(units.find(u => u.unitId === 'player')?.acting).toBe(true);
    const dead = units.find(u => u.unitId === 'mob_brown_bear');
    expect(dead?.alive).toBe(false);
    expect(dead?.hpPercent).toBe(0);
  });

  it('模型按业务 id 解析：怪物走怪物表、宠物走宠物表、角色走角色表', () => {
    const units = planStageUnits(snapshot);
    expect(units.find(u => u.unitId === 'mob_gnoll')?.entry.recipe.archetype).toBe('biped');
    expect(units.find(u => u.unitId === 'pet')?.entry.recipe.archetype).toBe('quadruped');
    expect(units.find(u => u.unitId === 'player')?.entry.recipe.archetype).toBe('biped');
    expect(units.find(u => u.unitId === 'player')?.entry.recipe.palette.secondary)
      .not.toBe(units.find(u => u.unitId === 'player')?.entry.recipe.palette.body);
  });

  it('联机队友并入我方站位', () => {
    const units = planStageUnits({
      ...snapshot,
      partyUnits: [{ id: 'party:peer-1', name: '队友', hp: 40, maxHp: 40, raceId: 'orc', classId: 'mage' }],
    });
    const ally = units.find(u => u.unitId === 'party:peer-1');
    expect(ally?.side).toBe('ally');
    expect(ally?.entry.recipe.palette.secondary).toBeDefined();
  });

  it('空快照不抛错，相机注视点给出默认高度', () => {
    expect(planStageUnits({ initiativeOrder: [], player: { name: '', hp: 0, maxHp: 1 }, enemies: [] })).toHaveLength(1);
    expect(stageCameraTarget([])).toEqual([0, 0.8, 0]);
    const units = planStageUnits(snapshot);
    const [x, y, z] = stageCameraTarget(units);
    expect(y).toBe(0.8);
    expect(Number.isFinite(x) && Number.isFinite(z)).toBe(true);
  });
});

describe('舞台可见身高与头顶标签错位', () => {
  /** 一矮（昆虫 0.55）一中（四足 0.95）一高（人形 1.72）的敌人 + 玩家 */
  const mixed = () =>
    planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: [
        { id: 'spider', dataId: 'mob_poison_spider', name: '剧毒蜘蛛', hp: 10, maxHp: 10 },
        { id: 'bear', dataId: 'mob_brown_bear', name: '棕熊', hp: 10, maxHp: 10 },
        { id: 'gnoll', dataId: 'mob_gnoll', name: '豺狼人', hp: 10, maxHp: 10 },
      ],
    });

  it('矮于最小可见身高的模型在舞台侧被放大，高模型保持原比例', () => {
    const units = mixed();
    const spider = units.find(u => u.unitId === 'spider');
    const bear = units.find(u => u.unitId === 'bear');
    const gnoll = units.find(u => u.unitId === 'gnoll');
    if (!spider || !bear || !gnoll) throw new Error('缺少敌人单位');
    // 前提取证：蜘蛛配方身高确实矮到在屏幕上找不到（真机第一轮 11%、第四轮 0.95 档仍只有 17.97%）
    expect(spider.entry.recipe.height).toBeLessThan(MIN_VISIBLE_HEIGHT);
    expect(spider.scale).toBeCloseTo(MIN_VISIBLE_HEIGHT / spider.entry.recipe.height);
    expect(stageVisibleHeight(spider)).toBeCloseTo(MIN_VISIBLE_HEIGHT);
    // 四足兽形怪（0.95）同样低于门槛：低矮的兽比人形怪更难看清，一并抬到门槛
    expect(bear.entry.recipe.height).toBeLessThan(MIN_VISIBLE_HEIGHT);
    expect(stageVisibleHeight(bear)).toBeCloseTo(MIN_VISIBLE_HEIGHT);
    // 人形怪不放大，否则两军的相对大小失真
    expect(gnoll.entry.recipe.height).toBeGreaterThanOrEqual(MIN_VISIBLE_HEIGHT);
    expect(gnoll.scale).toBe(1);
    expect(stageVisibleHeight(gnoll)).toBeCloseTo(gnoll.entry.recipe.height);
  });

  it('缺身高 / 脏缩放的条目按缺省身高兜底，不产出 NaN', () => {
    const base = mixed()[0];
    if (!base) throw new Error('站位投影为空');
    const broken = {
      ...base,
      entry: { ...base.entry, recipe: { ...base.entry.recipe, height: Number.NaN } },
      scale: Number.NaN,
    };
    const height = stageVisibleHeight(broken);
    expect(Number.isFinite(height)).toBe(true);
    expect(height).toBeGreaterThan(0);
  });

  it('取景的竖直余量跟着放大后的可见身高走（scale 变大 ⇒ 相机拉远）', () => {
    const base = mixed().find(u => u.unitId === 'gnoll');
    if (!base) throw new Error('缺少敌人单位');
    const one = (scale: number) => [{ ...base, position: [0, 0, 0] as [number, number, number], scale }];
    // 若取景仍读配方原始身高，放大后的矮怪就会被裁在画面外（头顶标签先出画）
    expect(planStageFraming(one(2), 42, 2.25).distance).toBeGreaterThan(
      planStageFraming(one(1), 42, 2.25).distance,
    );
  });

  it('同侧头顶标签奇偶两档错位，错距高过最高标签', () => {
    const units = planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: [1, 2, 3, 4].map(i => ({ id: `e${i}`, dataId: 'mob_wolf', name: `恶狼${i}`, hp: 10, maxHp: 10 })),
    });
    expect(units.filter(u => u.side === 'enemy').map(u => u.labelLift))
      .toEqual([0, LABEL_STAGGER_PX, 0, LABEL_STAGGER_PX]);
    // 两档的错位量必须盖住"名字 + 生命 + 主资源"三行标签的高度，否则矩形仍会相交；
    // 而三档会把最上面那一档抬到 92px，直接顶出 300px 高的舞台（真机验收第二轮的取舍）
    expect(LABEL_STAGGER_PX).toBeGreaterThanOrEqual(45);
    expect(LABEL_STAGGER_PX * 2).toBeLessThan(100);
  });
});

describe('目标热区宽度', () => {
  it('孤立与宽松站位给满宽，拥挤时按最近邻间距收紧', () => {
    expect(planHitWidths([100])).toEqual([HIT_MAX_WIDTH]);
    expect(planHitWidths([100, 400])).toEqual([HIT_MAX_WIDTH, HIT_MAX_WIDTH]);
    // 实测三敌屏幕间距仅 48px：96px 的固定热区必然互相压住，收紧到 0.92 × 间距
    for (const width of planHitWidths([100, 148])) expect(width).toBeCloseTo(48 * 0.92);
  });

  it('只与最近邻比较，不被远处的单位干扰判定', () => {
    const widths = planHitWidths([100, 200, 210]);
    expect(widths[0]).toBeCloseTo(100 * 0.92);
    expect(widths[1]).toBe(HIT_MIN_WIDTH);
    expect(widths[2]).toBe(HIT_MIN_WIDTH);
  });

  it('脏坐标不产出 NaN，也不把邻居一起拖垮', () => {
    const widths = planHitWidths([100, Number.NaN, 160]);
    expect(widths[0]).toBeCloseTo(60 * 0.92);
    expect(widths[2]).toBeCloseTo(60 * 0.92);
    expect(widths[1]).toBe(HIT_MAX_WIDTH);
    for (const width of widths) {
      expect(Number.isFinite(width)).toBe(true);
      expect(width).toBeGreaterThanOrEqual(HIT_MIN_WIDTH);
      expect(width).toBeLessThanOrEqual(HIT_MAX_WIDTH);
    }
  });

  it('空数组给空数组，完全重叠的坐标也不会算出 0 宽', () => {
    expect(planHitWidths([])).toEqual([]);
    for (const width of planHitWidths([5, 5])) {
      expect(width).toBeGreaterThanOrEqual(HIT_MIN_WIDTH);
      expect(width).toBeLessThanOrEqual(HIT_MAX_WIDTH);
    }
  });
});

describe('战斗舞台取景', () => {
  /** 造 n 个敌人 + 玩家 */
  const stageOf = (enemyCount: number): ReturnType<typeof planStageUnits> =>
    planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: Array.from({ length: enemyCount }, (_, i) => ({
        id: `e${i}`,
        dataId: 'mob_wolf',
        name: `恶狼${i}`,
        hp: 10,
        maxHp: 10,
      })),
    });

  it('相机恒在 +Z 侧且高于注视点（左右朝向与俯视构图靠这条保证）', () => {
    for (const count of [1, 2, 5]) {
      const framing = planStageFraming(stageOf(count), 42, 3);
      expect(framing.position[2]).toBeGreaterThan(0);
      expect(framing.position[1]).toBeGreaterThan(framing.lookAt[1]);
      expect(framing.distance).toBeGreaterThanOrEqual(5);
      expect(framing.distance).toBeLessThanOrEqual(MAX_FRAME_DISTANCE);
    }
  });

  it('横向为约束时场面越宽取景越远；宽屏下竖直是约束，敌人变多不该把相机推远', () => {
    // 窄画布（方形，例如竖屏手机）：横向决定一切，敌人摊开就得拉远
    expect(planStageFraming(stageOf(5), 42, 1).distance)
      .toBeGreaterThan(planStageFraming(stageOf(1), 42, 1).distance);
    // 宽画布（真机实测 aspect 2.25~3）：头顶标签的竖直余量才是约束，此时人物大小不该被
    // 敌人数量牺牲 —— 包围盒中点修好之后，1v3 与 1v5 同样是 6.26 的距离
    const flatNarrow = planStageFraming(stageOf(1), 42, 3);
    const flatWide = planStageFraming(stageOf(5), 42, 3);
    expect(flatWide.distance).toBeGreaterThanOrEqual(flatNarrow.distance);
    expect(flatWide.distance).toBeLessThanOrEqual(MAX_FRAME_DISTANCE);
  });

  it('取景高度按最高模型的头顶标签留余量', () => {
    const units = stageOf(1);
    const tallest = Math.max(...units.map(u => u.entry.recipe.height ?? 0));
    const framing = planStageFraming(units, 42, 3);
    // 竖直方向需要覆盖"注视点 → 头顶 + 标签余量"，因此距离至少与该高度成正比
    expect(framing.distance).toBeGreaterThanOrEqual((tallest + LABEL_HEADROOM - framing.lookAt[1]) * 1.5);
  });

  it('空单位集与脏参数都不产出 NaN', () => {
    const empty = planStageFraming([], 42, 3);
    expect(Number.isFinite(empty.distance) && Number.isFinite(empty.position[1])).toBe(true);
    for (const framing of [planStageFraming(stageOf(2), 0, 0), planStageFraming(stageOf(2), Number.NaN, Number.NaN)]) {
      expect(Number.isFinite(framing.distance)).toBe(true);
      expect(framing.position.every(Number.isFinite)).toBe(true);
    }
  });

  it('敌我数量不对称时注视点取包围盒中点，不被单位多的一侧拽偏', () => {
    // 一我三敌是最常见的一场战斗。均值把注视点拖向敌人一侧，孤身在左的玩家于是离注视点
    // 很远，半宽被这段"人物与空位之间的距离"撑大、相机退远（真机验收第 4 轮 A 项 FAIL：
    // 最高的人物只占画面 29.1%）
    const units = planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: [1, 2, 3].map(i => ({ id: `e${i}`, dataId: 'mob_gnoll', name: `豺狼人${i}`, hp: 10, maxHp: 10 })),
    });
    const xs = units.map(u => u.position[0]);
    const [targetX] = stageCameraTarget(units);
    const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length;
    expect(targetX).toBeCloseTo((Math.min(...xs) + Math.max(...xs)) / 2);
    expect(Math.abs(targetX - mean)).toBeGreaterThan(0.1);
    // 包围盒半宽严格小于"最外侧单位到均值的距离" ⇒ 取景距离更近、人物更大
    const halfWidth = (Math.max(...xs) - Math.min(...xs)) / 2;
    expect(halfWidth).toBeLessThan(Math.max(...xs.map(x => Math.abs(x - mean))));
    // 两军仍然对称地留在画面里：两侧的最外侧单位到注视点等距
    expect(Math.abs(Math.max(...xs) - targetX)).toBeCloseTo(Math.abs(targetX - Math.min(...xs)));
  });

  it('一我三敌在真机实测的宽高比下，最高单位仍占画面高度 ≥ 30%', () => {
    // 2560×1440 下舞台画布实测 1005×447（aspect 2.25）、fov 42。第 4 轮真机只做到 29.1%，
    // 这条把验收线本身钉进单测：人物占比是"能不能一眼看清战场"的直接指标
    const units = planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: [1, 2, 3].map(i => ({ id: `e${i}`, dataId: 'mob_gnoll', name: `豺狼人${i}`, hp: 10, maxHp: 10 })),
    });
    const fov = 42;
    const aspect = 2.25;
    const framing = planStageFraming(units, fov, aspect);
    const forward = framing.position[2] - framing.lookAt[2];
    const tallest = Math.max(...units.map(u => stageVisibleHeight(u)));
    const share = tallest / (2 * Math.tan((fov * Math.PI) / 360) * forward);
    expect(share).toBeGreaterThanOrEqual(0.3);
  });

  it('矮怪放大后在真机实测的宽高比下仍占画面高度 ≥ 22%', () => {
    // 第 4 轮真机：蜘蛛（配方 0.55）实测只占 17.97%，验收线 22%
    const units = planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: [{ id: 'spider', dataId: 'mob_poison_spider', name: '剧毒蜘蛛', hp: 10, maxHp: 10 }],
    });
    const fov = 42;
    const framing = planStageFraming(units, fov, 2.25);
    const forward = framing.position[2] - framing.lookAt[2];
    const spider = units.find(u => u.unitId === 'spider');
    if (!spider) throw new Error('缺少蜘蛛');
    expect(spider.entry.recipe.height).toBeLessThan(0.6);
    const share = stageVisibleHeight(spider) / (2 * Math.tan((fov * Math.PI) / 360) * forward);
    expect(share).toBeGreaterThanOrEqual(0.22);
  });

  it('混合高度场景下每个单位都占画面高度 ≥ 24%', () => {
    // 第 5 轮真机的尾巴：同一场里狗头人（配方 1.28）只占 20.79%，比被放大 2.18 倍的蜘蛛
    // （23.02%）还小 —— 因为占比是相对"最高模型决定的取景距离"而言的相对量，
    // 配方身高刚好高于门槛的单位反而一点没被放大。门槛提到 1.3 把它一并抬起来
    const units = planStageUnits({
      initiativeOrder: [],
      player: { name: '勇者', hp: 50, maxHp: 100, raceId: 'human', classId: 'warrior' },
      enemies: [
        { id: 'orc', dataId: 'mob_orc_grunt', name: '兽人战士', hp: 40, maxHp: 40 },
        { id: 'skeleton', dataId: 'mob_skeleton', name: '骷髅', hp: 30, maxHp: 30 },
        { id: 'kobold', dataId: 'mob_kobold', name: '狗头人', hp: 20, maxHp: 20 },
      ],
    });
    const kobold = units.find(u => u.unitId === 'kobold');
    if (!kobold) throw new Error('缺少狗头人');
    expect(kobold.entry.recipe.height).toBeLessThan(MIN_VISIBLE_HEIGHT);
    const fov = 42;
    const framing = planStageFraming(units, fov, 2.248);
    const forward = framing.position[2] - framing.lookAt[2];
    const denominator = 2 * Math.tan((fov * Math.PI) / 360) * forward;
    for (const unit of units) {
      expect(stageVisibleHeight(unit) / denominator).toBeGreaterThanOrEqual(0.24);
    }
  });

  it('取景中心取两军中点（多单位时不再偏向一侧）', () => {
    const units = stageOf(3);
    const framing = planStageFraming(units, 42, 3);
    const [targetX, , targetZ] = stageCameraTarget(units);
    expect(framing.lookAt[0]).toBeCloseTo(targetX);
    expect(framing.lookAt[2]).toBeCloseTo(targetZ);
    // 半宽超过画面宽度时按横向约束拉开：最外侧单位要留在画面内
    const outermost = Math.max(...units.map(u => Math.abs(u.position[0] - targetX))) + UNIT_HALF_WIDTH;
    expect(framing.distance).toBeGreaterThanOrEqual(outermost / (Math.tan((42 * Math.PI) / 360) * 3));
  });
});

describe('战斗舞台特效投影', () => {
  /** 造一个锚点 */
  const anchor = (x: number, height = 1.7): StageAnchor => ({ x, y: 0, z: 0, height });
  const command = (targetId: string, action: string, payload?: StageEffectCommand['payload']): StageEffectCommand => ({
    targetId,
    action,
    payload,
  });
  /** 左我右敌的固定索引 */
  const index = new Map<string, StageAnchor>([
    ['player', anchor(-3.4)],
    ['enemy:恶狼', anchor(3.4)],
  ]);
  const locate = (targetId: string): StageAnchor | null => index.get(targetId) ?? null;
  const idSeq = (() => {
    let n = 0;
    return () => (n += 1);
  })();

  it('物理攻击 = 出手弧光 + 受击爆点，各归各的位置', () => {
    const effects = planStageEffects(
      [command('player', 'attack'), command('enemy:恶狼', 'hurt', { amount: 12, damageType: 'physical' })],
      locate,
      idSeq,
    );
    expect(effects.map(e => e.kind)).toEqual(['slash', 'impact']);
    expect(effects[0]!.from[0]).toBeCloseTo(-3.4);
    expect(effects[1]!.from[0]).toBeCloseTo(3.4);
    expect(effects[1]!.tone).toBe('physical');
  });

  it('法术出手在攻击方与受击方之间拉出一条法球轨迹', () => {
    const effects = planStageEffects(
      [command('player', 'cast'), command('enemy:恶狼', 'hurt', { amount: 20, damageType: 'magic' })],
      locate,
      idSeq,
    );
    const projectile = effects.find(e => e.kind === 'projectile');
    expect(projectile).toBeTruthy();
    expect(projectile!.from[0]).toBeLessThan(0);
    expect(projectile!.to[0]).toBeGreaterThan(0);
    expect(projectile!.tone).toBe('magic');
    // 发射点举到手的高度，落点落在胸口
    expect(projectile!.from[1]).toBeCloseTo(1.7 * 0.72);
    expect(projectile!.to[1]).toBeCloseTo(1.7 * 0.52);
  });

  it('找不到对面锚点时退化成原地特效，绝不猜坐标', () => {
    const effects = planStageEffects([command('player', 'cast')], locate, idSeq);
    expect(effects).toHaveLength(1);
    expect(effects[0]!.kind).toBe('rune');
    expect(effects[0]!.from).toEqual(effects[0]!.to);
  });

  it('暴击走更大的爆裂、治疗走光柱、召唤与阶段各成一套', () => {
    expect(planStageEffects([command('enemy:恶狼', 'crit_react', { amount: 40 })], locate, idSeq)[0]).toMatchObject({
      kind: 'crit_burst',
      tone: 'crit',
    });
    expect(planStageEffects([command('player', 'heal', { amount: 30 })], locate, idSeq)[0]).toMatchObject({
      kind: 'heal',
      tone: 'heal',
    });
    expect(planStageEffects([command('player', 'summon')], locate, idSeq)[0]?.kind).toBe('rune');
    const stage = planStageEffects([command('stage', 'phase')], () => anchor(0), idSeq);
    expect(stage[0]?.kind).toBe('stage_ring');
  });

  it('零伤害（吸收 / 免疫）不炸火花，改画护盾圈', () => {
    const effects = planStageEffects([command('player', 'hurt', { amount: 0 })], locate, idSeq);
    expect(effects[0]?.kind).toBe('shield');
  });

  it('抖动 / 顿帧 / 胜负这类舞台指令不产出三维特效', () => {
    expect(planStageEffects([command('stage', 'shake_camera'), command('stage', 'hit_stop'), command('stage', 'victory')], locate, idSeq)).toHaveLength(0);
  });

  it('认不出的单位键直接跳过，不产出悬空特效', () => {
    expect(planStageEffects([command('enemy:不存在的怪', 'hurt', { amount: 5 })], locate, idSeq)).toHaveLength(0);
  });

  it('每种特效的时长都取自单源时长表', () => {
    const effects = planStageEffects([command('player', 'cast'), command('enemy:恶狼', 'hurt', { amount: 3 })], locate, idSeq);
    for (const effect of effects) expect(effect.duration).toBe(EFFECT_DURATIONS[effect.kind]);
  });

  /** 造一件特效 */
  const fx = (kind: StageEffect['kind'], duration = 400, scale = 1): StageEffect => ({
    id: 1,
    kind,
    tone: 'magic',
    from: [-3.4, 1, 0],
    to: [3.4, 1, 0],
    duration,
    elapsed: 0,
    scale,
  });

  it('进度与缓动都夹在 0~1，脏时长直接算播完', () => {
    expect(clampUnit(-1)).toBe(0);
    expect(clampUnit(2)).toBe(1);
    expect(clampUnit(Number.NaN)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeInOutQuad(0.5)).toBeCloseTo(0.5);
    const effect = fx('impact');
    expect(effectProgress({ ...effect, elapsed: 200 })).toBeCloseTo(0.5);
    expect(effectProgress({ ...effect, elapsed: 9999 })).toBe(1);
    expect(effectProgress({ ...effect, duration: 0 })).toBe(1);
    expect(lerpPoint([0, 0, 0], [10, 2, -4], 0.5)).toEqual([5, 1, -2]);
  });

  it('飞行物沿轨迹推进并在中段最大，末端淡出', () => {
    const effect = fx('projectile');
    const mid = effectTransform(effect, 0.5);
    expect(mid.position[0]).toBeGreaterThan(-3.4);
    expect(mid.position[0]).toBeLessThan(3.4);
    expect(mid.opacity).toBe(1);
    const tail = effectTransform(effect, 1);
    expect(tail.position[0]).toBeCloseTo(3.4);
    expect(tail.opacity).toBeLessThan(1);
  });

  it('扩散类特效单调放大并淡出，原地类特效贴地', () => {
    const impact = fx('impact');
    expect(effectTransform(impact, 0.2).scale).toBeLessThan(effectTransform(impact, 0.9).scale);
    expect(effectTransform(impact, 0.2).opacity).toBeGreaterThan(effectTransform(impact, 0.9).opacity);
    expect(effectTransform(fx('rune'), 0.5).position[1]).toBeLessThan(0.2);
    expect(effectTransform(fx('dust'), 0.5).position[1]).toBeLessThan(0.2);
  });

  it('脏数值只让特效看不见，不会把 NaN 写进矩阵', () => {
    const broken = fx('impact', Number.NaN, Number.NaN);
    const frame = effectTransform({ ...broken, elapsed: Number.NaN }, 0.5);
    expect(frame.position.every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(frame.scale)).toBe(true);
    expect(frame.scale).toBeGreaterThan(0);
    expect(Number.isFinite(frame.opacity)).toBe(true);
  });
});

describe('动画指令键别名与飘字', () => {
  /** 一队伍 + 两敌人 + 一宠物的完整快照 */
  const full: CombatStageSnapshot = {
    initiativeOrder: ['player', 'pet', 'e1', 'e2'],
    activeUnitId: 'player',
    player: { name: '勇者', hp: 100, maxHp: 100, raceId: 'human', classId: 'warrior' },
    pet: { petId: 'wolf', name: '灰牙', hp: 40, maxHp: 40 },
    enemies: [
      { id: 'e1', dataId: 'mob_wolf', name: '恶狼', hp: 10, maxHp: 10 },
      { id: 'e2', dataId: 'boss_lich', name: '巫妖', hp: 200, maxHp: 200 },
    ],
    partyUnits: [{ id: 'party:peer-1', name: '队友', hp: 80, maxHp: 80 }],
  };

  /** 取指定单位键的指令别名集合 */
  const keysOf = (unitId: string): string[] => {
    const unit = planStageUnits(full).find(u => u.unitId === unitId);
    if (!unit) throw new Error(`缺少单位 ${unitId}`);
    return stageCommandKeys(unit);
  };

  it('玩家只认 player 一个键', () => {
    expect(keysOf('player')).toEqual(['player']);
  });

  it('宠物同时认单位键、名字键与无名兜底键', () => {
    // 事件层的 PET_* / actorType='pet' 只带名字，甚至不带名字，三种写法都要能命中
    expect(keysOf('pet')).toEqual(['pet', 'pet:灰牙', 'pet:pet']);
  });

  it('敌方单位同时认名字键、id 键与裸先攻序键', () => {
    // COMBAT_DEAL_DAMAGE 多数发射点不带 enemyId（只有 targetName），带 enemyId 的路径
    //（COMBAT_DAMAGE_BLOCKED / 宠物指令）用的是实例 id，两种都得匹配得上；
    // 键取先攻序里的实例 id，不用 dataId（同种怪多只时 dataId 会串）
    expect(keysOf('e1')).toEqual(['enemy:恶狼', 'enemy:e1', 'e1']);
    expect(keysOf('e2')).toEqual(['enemy:巫妖', 'enemy:e2', 'e2']);
  });

  it('队友只认自己的先攻序键', () => {
    expect(keysOf('party:peer-1')).toEqual(['party:peer-1']);
  });

  it('纯文案负载原样显示，缺配色语义时按 info 收口', () => {
    expect(floaterOfPayload({ text: '闪避', tone: 'miss' })).toEqual({ text: '闪避', tone: 'miss' });
    expect(floaterOfPayload({ text: '封印' })).toEqual({ text: '封印', tone: 'info' });
  });

  it('治疗带加号、伤害带减号，暴击沿用 crit 配色', () => {
    expect(floaterOfPayload({ amount: 12, tone: 'heal' })).toEqual({ text: '+12', tone: 'heal' });
    expect(floaterOfPayload({ amount: 30, tone: 'damage' })).toEqual({ text: '-30', tone: 'damage' });
    expect(floaterOfPayload({ amount: 99, tone: 'crit' })).toEqual({ text: '-99', tone: 'crit' });
  });

  it('无负载 / 无文案 / 归零伤害都不出飘字（归零由吸收与免疫文案显式给出）', () => {
    expect(floaterOfPayload(undefined)).toBeNull();
    expect(floaterOfPayload({})).toBeNull();
    expect(floaterOfPayload({ amount: 0 })).toBeNull();
  });
});

describe('帧间隔单位换算', () => {
  it('TresCanvas 的 delta 是秒，必须放大一千倍才是本层用的毫秒', () => {
    // 真机第一轮验收就是栽在这里：按毫秒直接用 0.0167 → 前冲/抖动/飘字/相机跟随整体慢 1000 倍
    expect(deltaToMs(0.0167)).toBeCloseTo(16.7, 4);
    expect(deltaToMs(1 / 60)).toBeCloseTo(16.667, 3);
    expect(deltaToMs(1)).toBe(1000);
  });

  it('零帧保留零（不擅自补一帧，避免把暂停当成在推进）', () => {
    expect(deltaToMs(0)).toBe(0);
    expect(deltaToMs(-0.5)).toBe(0);
  });

  it('时钟未启动 / 非有限值按 60fps 一帧兜底', () => {
    expect(deltaToMs(Number.NaN)).toBe(16);
    expect(deltaToMs(Number.POSITIVE_INFINITY)).toBe(16);
  });
});

describe('战斗舞台身份层摆位（planStageProps）', () => {
  /**
   * 真机取证（2026-12-10）：相机距离 5.88 / fov 42 / 宽高比 2.25 下，画面下沿可见的
   * 地面只有 x ∈ [−3.6, 3.6]、z = +2.5，而地台宽 26 深 14；地台表面六个采样窗的色桶数
   * 清一色为 1、我方窗与敌方窗的读数只差 0.1，后场两个窗量到 13,13,22、覆盖率 0%。
   * 三层道具就是照着这组数摆的，下面的守卫钉的是"摆的位置必须真的是取证过的位置"。
   */
  it('三层都在：两只火盆、一排残柱、若干碎石，一层都不能少', () => {
    const items = planStageProps(MAX_STAGE_GRIT);
    const byKind = (kind: string) => items.filter(item => item.kind === kind);
    expect(byKind('brazier'), '火盆少于两只 —— 全台唯一的暖色发光源就断了').toHaveLength(2);
    expect(byKind('monolith').length, '残柱少于四根就撑不成"一排"，读不出背景层').toBeGreaterThanOrEqual(4);
    expect(byKind('grit').length, '碎石一颗都不铺，地台仍是纯色').toBeGreaterThanOrEqual(4);
    expect(byKind('grit').length, '碎石超出封顶（帧率纪律）').toBeLessThanOrEqual(MAX_STAGE_GRIT);
    for (const item of items) {
      expect(item.modelId, `道具 ${item.key} 没有登记 id`).toMatch(/^stage_/);
      expect(Number.isFinite(item.position[0]) && Number.isFinite(item.position[2]), `${item.key} 坐标为 NaN`).toBe(true);
    }
  });

  it('火盆在两军外侧、单位身后（既不被挡住也不挡在对峙线上）', () => {
    const braziers = planStageProps(0).filter(item => item.kind === 'brazier');
    const xs = braziers.map(item => item.position[0]);
    expect(Math.min(...xs), '左侧火盆没有站在我方外侧').toBeLessThan(-3.4);
    expect(Math.max(...xs), '右侧火盆没有站在敌方外侧').toBeGreaterThan(3.4);
    for (const item of braziers) {
      expect(item.position[2], '火盆跑到单位身前会把两军挡住').toBeLessThan(0);
      expect(Math.abs(item.position[0]), '火盆压在中央中线上').toBeGreaterThan(1);
      expect(item.castShadow, '火盆有 1.16 的身高，不投影就还是浮在地面上').toBe(true);
    }
    // 两只盆不能是同一条朝向的镜像复制（真机第一轮读出来就是一对镜像道具）
    expect(new Set(braziers.map(item => item.rotationY)).size).toBe(2);
  });

  it('残柱成排站在远端，且必须高低错落、朝向各异（同尺寸同形 = 复制粘贴的墓碑栅栏）', () => {
    const columns = planStageProps(0).filter(item => item.kind === 'monolith');
    for (const item of columns) {
      expect(item.position[2], '残柱没有站在火盆之后，挡的不是背景而是战场').toBeLessThan(STAGE_BRAZIER_Z);
      expect(Math.abs(item.position[0]), '残柱横向跑到地台之外，画面上读不到').toBeLessThanOrEqual(9);
      expect(item.castShadow, '残柱投影会把阴影甩进两军的站位带').toBe(false);
    }
    const scales = columns.map(item => item.scale);
    expect(Math.max(...scales) - Math.min(...scales), '六根柱子同尺寸 —— 真机上是一排复制粘贴的墓碑').toBeGreaterThanOrEqual(0.2);
    expect(new Set(columns.map(item => item.rotationY)).size, '朝向全等 —— 换个缩放而已，剪影仍全同').toBeGreaterThan(2);
    for (const scale of scales) {
      expect(scale, '缩放越界就是在偷改观感水位').toBeGreaterThanOrEqual(0.75);
      expect(scale).toBeLessThanOrEqual(1.3);
    }
    // 进深也要错落，一整排同进深会读成一面墙
    expect(new Set(columns.map(item => item.position[2])).size).toBeGreaterThan(1);
  });

  it('碎石既不进站位带、也不从火盆 / 残柱 / 中线里长出来', () => {
    const items = planStageProps(MAX_STAGE_GRIT);
    const blockers = items.filter(item => item.kind !== 'grit').map(item => [item.position[0], item.position[2]] as const);
    const grits = items.filter(item => item.kind === 'grit');
    expect(grits.length, '封顶数量下碎石一个都没铺').toBeGreaterThan(0);
    for (const item of grits) {
      expect(Math.abs(item.position[2]), '碎石进了两军脚下的站位带，会从模型腿间戳出来').toBeGreaterThanOrEqual(STAGE_GRIT_LANE_ABS_Z);
      expect(Math.abs(item.position[0]), '碎石压在中央中线上，把那条线打断').toBeGreaterThanOrEqual(0.45);
      for (const [bx, bz] of blockers) {
        const near = Math.abs(bx - item.position[0]) < 0.9 && Math.abs(bz - item.position[2]) < 0.9;
        expect(near, `碎石 ${item.key} 与道具 (${bx}, ${bz}) 重叠`).toBe(false);
      }
      expect(item.castShadow, '贴地碎石投影只会把刚补上的地面纹理糊成黑斑').toBe(false);
      expect(item.scale).toBeGreaterThanOrEqual(0.75);
      expect(item.scale).toBeLessThanOrEqual(1.35);
    }
  });

  it('铺点是确定性的：同参数两次调用完全相同（computed 重算不许让碎石换位置）', () => {
    const first = planStageProps(7);
    const second = planStageProps(7);
    expect(second.map(item => item.key)).toEqual(first.map(item => item.key));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    for (let i = 0; i < 40; i += 1) {
      expect(stageCellHash01(i, 3), '哈希跑出 [0,1) 之外').toBeGreaterThanOrEqual(0);
      expect(stageCellHash01(i, 3)).toBeLessThan(1);
      expect(stageCellHash01(i, 3)).toBe(stageCellHash01(i, 3));
    }
    // 哈希必须散得开：连续 60 个格子里跑进同一个八分之一区间的不能是全部
    const spread = new Set(Array.from({ length: 60 }, (_, i) => Math.floor(stageCellHash01(i, 1) * 8)));
    expect(spread.size, '哈希退化，碎石会全挤在一小块').toBeGreaterThanOrEqual(6);
  });

  it('数量入参夹到合法区间：0 只留火盆与残柱，脏值不产出 NaN，超上限按封顶截断', () => {
    const bare = planStageProps(0);
    expect(bare.filter(item => item.kind === 'grit')).toHaveLength(0);
    expect(bare.filter(item => item.kind === 'brazier')).toHaveLength(2);
    expect(bare.filter(item => item.kind === 'monolith').length).toBeGreaterThanOrEqual(4);
    for (const dirty of [-3, Number.NaN, Number.POSITIVE_INFINITY, 9999]) {
      const items = planStageProps(dirty);
      const grits = items.filter(item => item.kind === 'grit');
      expect(grits.length, `脏值 ${dirty} 让铺点数跑飞`).toBeGreaterThanOrEqual(0);
      expect(grits.length).toBeLessThanOrEqual(MAX_STAGE_GRIT);
      for (const item of grits) expect(Number.isFinite(item.position[0]) && Number.isFinite(item.position[2])).toBe(true);
    }
  });

  it('铺点网格覆盖到画面里的地面带（改前那片纯色就在这个范围内）', () => {
    // 常量本身也被钉住：改动网格就等于改动"看得见多少地面"，必须是有意的
    expect(STAGE_GRIT_COLS, '列数太少，横向铺不满可见地面').toBeGreaterThanOrEqual(9);
    expect(STAGE_GRIT_ROWS, '行数太少，纵深铺不到火盆那一圈').toBeGreaterThanOrEqual(5);
    expect(STAGE_GRIT_X0, '网格起点收得太紧，画面两侧仍是纯色').toBeLessThanOrEqual(-7);
    expect(STAGE_GRIT_Z0, '网格远端太近，够不着改前的硬边').toBeLessThanOrEqual(-5);
    expect(STAGE_GRIT_DZ).toBeGreaterThan(0.8);
    expect(STAGE_GRIT_DX, '格距太宽，铺完仍是大片纯色').toBeGreaterThan(0.8);
    // 避让量必须钉**绝对值**：上面几条比的是"碎石 ≥ 常量"，把常量本身改成 0 就一起通过了，
    // 那种写法等于允许"把尺子刻度抹掉"而不是"不许越线"。
    expect(STAGE_GRIT_LANE_ABS_Z, '站位带避让量被抹掉，碎石会从模型腿间戳出来').toBeGreaterThanOrEqual(1.0);
    expect(STAGE_GRIT_MIN_CLEARANCE, '道具避让量被抹掉，碎石会从火盆 / 残柱身体里长出来').toBeGreaterThanOrEqual(0.9);
    expect(MAX_STAGE_GRIT, '封顶被放开就是在拿帧率换纹理（一簇 5 件）').toBeLessThanOrEqual(12);
    expect(STAGE_BRAZIER_X, '火盆横向量被抹掉，会退回到压在对峙线上').toBeGreaterThanOrEqual(3.6);
    expect(Math.abs(STAGE_BRAZIER_Z), '火盆进深量被抹掉，会站到单位身前挡住两军').toBeGreaterThanOrEqual(1.5);
    // 残柱排的进深与横排同样钉绝对值：改前那片纯背景就在这一排的位置上（两窗量到 13,13,22 / cov 0%）
    expect(STAGE_MONOLITH_Z, '残柱排站得不够靠后，遮的就不是背景而是战场').toBeLessThanOrEqual(STAGE_BRAZIER_Z - 1);
    expect(STAGE_MONOLITH_XS.length, '柱子少于四根撑不成"一排"').toBeGreaterThanOrEqual(4);
    expect(
      Math.max(...STAGE_MONOLITH_XS.map(x => Math.abs(x))),
      '横排收得太紧，画面两侧仍是纯背景',
    ).toBeGreaterThanOrEqual(8);
    // 左右不许做成严格镜像：镜像的一排柱子在真机上读出来就是复制粘贴
    expect(
      STAGE_MONOLITH_XS.some((x, i) => x !== -STAGE_MONOLITH_XS[STAGE_MONOLITH_XS.length - 1 - i]),
      '残柱横排被做成严格镜像，整排像同一根柱子摆了两遍',
    ).toBe(true);
  });
});

describe('场景浮层手势判定', () => {  /** 场景容器里内嵌一个确认弹窗（BasePopup 无 Teleport，就在容器内部） */
  function mountOverlayDom(): { container: HTMLElement; button: HTMLElement; sceneCanvas: HTMLElement } {
    const container = document.createElement('div');
    container.className = 'exploration-scene-3d';
    container.innerHTML = `
      <canvas></canvas>
      <div class="scene-hud" data-scene-ui><span>探索进度</span></div>
      <div class="popup-overlay"><div class="popup-content"><div class="popup-footer">
        <button class="popup-footer-btn cancel">取消</button>
      </div></div></div>
    `;
    const button = container.querySelector('.popup-footer-btn.cancel') as HTMLElement;
    const sceneCanvas = container.querySelector('canvas') as HTMLElement;
    return { container, button, sceneCanvas };
  }

  it('弹窗按钮及其内部子节点算浮层（不能捕获指针，否则 click 被重定向到容器）', () => {
    const { button } = mountOverlayDom();
    expect(isOverlayTarget(button)).toBe(true);
    // 事件起点常是按钮里的文字节点所在元素，closest 要能往上找到 button
    const inner = document.createElement('span');
    button.appendChild(inner);
    expect(isOverlayTarget(inner)).toBe(true);
  });

  it('画布与空容器不算浮层（正常转视角 / 拾取）', () => {
    const { container, sceneCanvas } = mountOverlayDom();
    expect(isOverlayTarget(sceneCanvas)).toBe(false);
    expect(isOverlayTarget(container.parentElement)).toBe(false);
    expect(isOverlayTarget(null)).toBe(false);
    expect(isOverlayTarget('plain string')).toBe(false);
  });

  it('显式标 data-scene-ui 的区域算浮层', () => {
    const { container } = mountOverlayDom();
    const hud = container.querySelector('.scene-hud') as HTMLElement;
    expect(isOverlayTarget(hud)).toBe(true);
  });
});

describe('触控手势状态机（D4 移动端）', () => {
  it('单指按下后移动判为轨道，位移按相邻两帧之差给出', () => {
    const down = gestureDown(startGesture(), 1, 100, 100);
    const first = gestureMove(down, 1, 108, 104);
    expect(first.delta).toEqual({ mode: 'orbit', dx: 8, dy: 4, pinchDelta: 0 });
    const second = gestureMove(first.state, 1, 110, 104);
    expect(second.delta).toEqual({ mode: 'orbit', dx: 2, dy: 0, pinchDelta: 0 });
  });

  it('未登记的指针移动不驱动相机（抬手后残留的 move）', () => {
    const down = gestureDown(startGesture(), 1, 0, 0);
    expect(gestureMove(down, 2, 10, 10).delta.mode).toBe('idle');
  });

  it('第二指落下即以落地瞬间的间距标定，张开为正、捏合为负', () => {
    let state = gestureDown(startGesture(), 1, 0, 0);
    state = gestureDown(state, 2, 0, 60);
    expect(state.pointers).toHaveLength(2);
    expect(state.pinchDistance).toBeCloseTo(60, 4);
    expect(gestureMove(state, 2, 0, 100).delta).toMatchObject({ mode: 'pinch', pinchDelta: 40 });
    // 从 60 捏到 20：距离变小 → 负 → 装配层取反后是"拉远"
    expect(gestureMove(state, 2, 0, 20).delta.pinchDelta).toBeCloseTo(-40, 4);
  });

  it('双指时不再产出轨道位移，两指各自的位移只以中点平移的形式给出', () => {
    // 旧口径用一份共享的 lastX/lastY，两指的 move 交替改写它 → 缩放的同时相机被乱甩
    let state = gestureDown(startGesture(), 1, 10, 10);
    state = gestureDown(state, 2, 10, 70);
    const result = gestureMove(state, 1, 30, 30);
    expect(result.delta.mode).toBe('pinch');
    expect(result.delta.dx).toBeCloseTo(10, 4);
    expect(result.delta.dy).toBeCloseTo(10, 4);
  });

  it('死区内的手指抖动既不改视距也不漂移标定值', () => {
    let state = gestureDown(startGesture(), 1, 0, 0);
    state = gestureDown(state, 2, 0, 60);
    const jitter = gestureMove(state, 2, 0, 60 + TOUCH_ZOOM_DEADZONE / 2);
    expect(jitter.delta.pinchDelta).toBe(0);
    expect(jitter.state.pinchDistance).toBeCloseTo(60, 4);
    // 累计越过死区才一次性给出真实增量，并按此重新标定
    const beyond = gestureMove(state, 2, 0, 60 + TOUCH_ZOOM_DEADZONE);
    expect(beyond.delta.pinchDelta).toBeCloseTo(TOUCH_ZOOM_DEADZONE, 4);
    expect(beyond.state.pinchDistance).toBeCloseTo(60 + TOUCH_ZOOM_DEADZONE, 4);
  });

  it('抬起一指后回到单指轨道，并清空捏合标定', () => {
    let state = gestureDown(startGesture(), 1, 0, 0);
    state = gestureDown(state, 2, 0, 60);
    state = gestureUp(state, 2);
    expect(state.pinchDistance).toBe(0);
    expect(gestureMove(state, 1, 5, 9).delta).toMatchObject({ mode: 'orbit', dx: 5, dy: 9 });
  });

  it('三指及以上不驱动相机', () => {
    let state = gestureDown(startGesture(), 1, 0, 0);
    state = gestureDown(state, 2, 0, 60);
    state = gestureDown(state, 3, 60, 0);
    expect(gestureMove(state, 1, 5, 5).delta.mode).toBe('idle');
  });

  it('同一指针重复按下按新位置覆盖，不留重复项', () => {
    let state = gestureDown(startGesture(), 1, 10, 10);
    state = gestureDown(state, 1, 80, 40);
    expect(state.pointers).toEqual([{ id: 1, x: 80, y: 40 }]);
    expect(gestureMove(state, 1, 84, 44).delta).toMatchObject({ mode: 'orbit', dx: 4, dy: 4 });
  });

  it('触控判定：有触点即算触控，无 matchMedia 与探测抛错都不影响启动', () => {
    expect(detectCoarsePointer(undefined, 5)).toBe(true);
    expect(detectCoarsePointer(undefined, 0)).toBe(false);
    expect(detectCoarsePointer(() => ({ matches: true }), 0)).toBe(true);
    expect(detectCoarsePointer(() => ({ matches: false }), undefined)).toBe(false);
    expect(detectCoarsePointer(() => {
      throw new Error('非法调用');
    }, undefined)).toBe(false);
  });

  it('操作提示按设备换词，触控档不再出现鼠标词', () => {
    expect(sceneHint(true)).toBe(SCENE_HINT_TOUCH);
    expect(sceneHint(false)).toBe(SCENE_HINT_POINTER);
    expect(SCENE_HINT_TOUCH).not.toContain('滚轮');
    expect(SCENE_HINT_POINTER).toContain('滚轮');
  });
});

describe('窄舞台头顶标签排布（D4 移动端）', () => {
  const bar = (label: string) => ({ label });

  it('窄于阈值才走紧凑排布，脏宽度按宽屏处理', () => {
    expect(shouldCompactLabels(NARROW_STAGE_PX - 1)).toBe(true);
    expect(shouldCompactLabels(NARROW_STAGE_PX)).toBe(false);
    expect(shouldCompactLabels(0)).toBe(false);
    expect(shouldCompactLabels(Number.NaN)).toBe(false);
  });

  it('标签宽度取"名字"与"最宽资源条"的较大者，紧凑档去掉条名与部分轨道', () => {
    const bars = [bar('生命'), bar('集中值')];
    const wide = estimateLabelWidth('剧毒蜘蛛', bars, false);
    const compact = estimateLabelWidth('剧毒蜘蛛', bars, true);
    expect(compact).toBeLessThan(wide);
    // 名字更长就把标签撑宽（资源条不变），这是排布要按名字估宽的原因
    expect(estimateLabelWidth('被诅咒的骷髅战士队长', [bar('生命')], false)).toBeGreaterThan(
      estimateLabelWidth('勇者', [bar('生命')], false),
    );
    expect(estimateLabelWidth('勇者', [], false)).toBeGreaterThan(0);
  });

  it('宽屏开得下就全部同档同高，不做无谓抬升', () => {
    const slots = [20, 300, 580, 860].map(x => ({ x, headY: 200, width: 100 }));
    expect(planLabelLifts(slots, 300)).toEqual([0, 0, 0, 0]);
  });

  it('挤在一起时逐档抬高，同档内两两不压住', () => {
    const slots = [100, 130, 160].map(x => ({ x, headY: 260, width: 100 }));
    const lifts = planLabelLifts(slots, 300);
    expect(lifts).toEqual([0, LABEL_STAGGER_PX, LABEL_STAGGER_PX * 2]);
    for (let i = 0; i < slots.length; i += 1) {
      for (let j = i + 1; j < slots.length; j += 1) {
        const pressed = Math.abs(slots[i].x - slots[j].x) < (slots[i].width + slots[j].width) / 2;
        if (pressed) expect(lifts[i]).not.toBe(lifts[j]);
      }
    }
  });

  it('竖直预算不足时不再往上抬 —— 宁可轻微压住，也不把标签顶出舞台', () => {
    const slots = [100, 130, 160].map(x => ({ x, headY: 40, width: 100 }));
    expect(planLabelLifts(slots, 300)).toEqual([0, 0, 0]);
  });

  it('档位上限受 LABEL_MAX_TIERS 约束，再多单位也只抬到最后一档', () => {
    const slots = Array.from({ length: 8 }, (_, index) => ({ x: 100 + index * 10, headY: 400, width: 100 }));
    const lifts = planLabelLifts(slots, 600);
    expect(Math.max(...lifts)).toBe((LABEL_MAX_TIERS - 1) * LABEL_STAGGER_PX);
  });

  it('未投影与脏数据一律不抬升，也不抛错', () => {
    expect(planLabelLifts([], 300)).toEqual([]);
    expect(planLabelLifts([{ x: Number.NaN, headY: 100, width: 100 }], 300)).toEqual([0]);
    expect(planLabelLifts([{ x: 10, headY: Number.NaN, width: 100 }], 300)).toEqual([0]);
    expect(planLabelLifts([{ x: 10, headY: 100, width: 0 }], 300)).toEqual([0]);
    expect(planLabelLifts([{ x: 10, headY: 100, width: 100 }], 0)).toEqual([0]);
  });
});
