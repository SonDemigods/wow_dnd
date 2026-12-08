/**
 * @fileoverview 3D 场景几何 / 相机 / 站位投影测试（3D 化改造 D1-D2）
 * @description 这三个文件是 3D 层的"可测面"：相机数学、实例化缓冲、可视裁剪与站位投影
 *   全部是纯函数，渲染层只是把它们的结果搬到 GPU。渲染表现由人工清单兜底。
 */

import { describe, it, expect } from 'vitest';
import {
  CAMERA_LIMITS,
  clampPose,
  defaultPose,
  isOverlayTarget,
  orbitBy,
  panBy,
  poseToEye,
  stepZoom,
} from '@/components/three/composables/useSceneCamera';
import {
  FACING_LEFT,
  FACING_RIGHT,
  UNIT_SPACING,
  clampHpPercent,
  planStageUnits,
  stageCameraTarget,
  stageCommandKeys,
} from '@/components/three/composables/useCombatStage';
import type { CombatStageSnapshot } from '@/components/three/composables/useCombatStage';
import { floaterOfPayload } from '@/components/three/composables/useCombatStage3D';
import { deltaToMs } from '@/components/three/loopDelta';
import {
  TILE_SIZE,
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

  it('同侧沿 Z 轴按先攻序居中展开', () => {
    const units = planStageUnits(snapshot);
    const allies = units.filter(u => u.side === 'ally');
    expect(allies[0]?.unitId).toBe('player');
    expect(allies[1]?.unitId).toBe('pet');
    expect(allies[1]!.position[2] - allies[0]!.position[2]).toBeCloseTo(UNIT_SPACING);
    expect(allies[0]!.position[2]).toBeCloseTo(-UNIT_SPACING / 2);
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
