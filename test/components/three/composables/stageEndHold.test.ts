/**
 * @fileoverview 3D 舞台收尾保留窗与倒地映射单测（3D 验收清单 3.10）
 * @description 清单 3.10 的原判据是「死亡单位先播倒地动画再消失」，真机取证为
 *   hp 归零 510ms → 单位连同头顶标签消失 / 结算面板盖上同为 548ms，两个子判据都不成立。
 *   根因在渲染层：单机路径的 `endCombat` 与 `cleanup()` 同批把 enemies 清空，而舞台是
 *   Store 的纯投影，"死亡单位保留在队列里播倒地"从来没有生效窗口。
 *
 *   修复把这件事拆成两个可独立验证的纯函数（不 mock Pinia，按 3D 侧测试惯例直测）：
 *   - `planStageEndHold` / `normalizeFrozenStage` / `hasEnemyUnits`：什么时候把上一份
 *     战场快照冻结、冻结成什么死法、什么时候放行；
 *   - `advanceFallProgress` / `fallTransform`：倒地进度怎么推进、进度怎么变成几何量。
 *
 *   纯函数覆盖不到的接线（保留窗只作用于单机路径、模型真的收到 rotationX、
 *   淡出不得走共享材质、闩锁状态由装配层闭包持有并在卸载时复位）用源码守卫钉住，
 *   与 `scene3dStatus.test.ts` 同一套路。
 *
 *   取景数学、触控手势状态机、镜像适配器已由 `useSceneProjection` / `netStageSnapshot`
 *   各自覆盖，这里不重复。
 * @test components/three/composables/stageEndHold
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STAGE_END_HOLD_MS,
  STAGE_FALL_MS,
  advanceFallProgress,
  fallTransform,
  hasEnemyUnits,
  idleStageEndHoldState,
  normalizeFrozenStage,
  planStageEndHold,
  type StageEndHold,
  type StageEndHoldState,
} from '@/components/three/composables/useCombatStage3D';
import { planStageUnits, type CombatStageSnapshot } from '@/components/three/composables/useCombatStage';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../../../src');
const STAGE_FILE = join(SRC, 'components/three/composables/useCombatStage3D.ts');
const MODEL_FILE = join(SRC, 'components/three/ProceduralModel.vue');
const SHELL_FILE = join(SRC, 'components/three/CombatStage3D.vue');

/** 去掉注释后的代码（守卫不能把注释里提到的属性名当成实现） */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(line => !line.trim().startsWith('//'))
    .join('\n');
}

const STAGE_CODE = stripComments(readFileSync(STAGE_FILE, 'utf8'));
const MODEL_CODE = stripComments(readFileSync(MODEL_FILE, 'utf8'));
const SHELL_CODE = stripComments(readFileSync(SHELL_FILE, 'utf8'));

/** 战场内的一份快照：玩家半血、一只敌方怪、一只敌方宠（本机投影只有玩家 + 敌方怪） */
function battlefield(over: Partial<CombatStageSnapshot> = {}): CombatStageSnapshot {
  return {
    initiativeOrder: ['player', 'pet', 'enemy-1', 'enemy-pet'],
    activeUnitId: 'player',
    player: { name: '勇者', hp: 77, maxHp: 100, raceId: 'human', classId: 'warrior', alive: true },
    pet: { petId: 'wolf', name: '灰狼', hp: 30, maxHp: 40, alive: true },
    pets: [{ id: 'enemy-pet', petId: 'spider', name: '毒蛛', hp: 12, maxHp: 12, alive: true, side: 'enemy' }],
    enemies: [{ id: 'enemy-1', dataId: 'mob_skeleton', name: '骷髅', hp: 40, maxHp: 50, alive: true }],
    ...over,
  };
}

/** `cleanup()` 之后的实时快照：敌方全部清空（保留窗的触发条件） */
function emptied(over: Partial<CombatStageSnapshot> = {}): CombatStageSnapshot {
  return battlefield({ enemies: [], pets: [], ...over });
}

/** 把生效中的保留窗装回跨帧状态（闩锁默认仍举着，闩锁本身另有专门用例直测） */
function asState(hold: StageEndHold | null, armed = true): StageEndHoldState {
  return { hold, armed };
}

/** 只取本帧生效的保留窗（触发 / 归一化 / 解除这组用例不关心闩锁，省掉 `.hold` 噪声） */
function holdOf(
  prev: CombatStageSnapshot | null,
  live: CombatStageSnapshot | null,
  inCombat: boolean,
  outcome: 'victory' | 'defeat' | 'fled' | null | undefined,
  nowMs: number,
  state: StageEndHoldState = idleStageEndHoldState(),
): StageEndHold | null {
  return planStageEndHold(prev, live, inCombat, outcome, nowMs, state).hold;
}

describe('planStageEndHold 收尾保留窗', () => {
  it('触发：上一份还有敌人 + 实时已无敌人 + 不在战斗中 → 冻结上一份', () => {
    const hold = holdOf(battlefield(), emptied(), false, 'victory', 1000);
    expect(hold).not.toBeNull();
    expect(hold?.since).toBe(1000);
    expect(hasEnemyUnits(hold?.snapshot ?? null)).toBe(true);
  });

  it('victory 归一化：敌方（含敌方宠物）全倒、玩家与己宠保持真实血量', () => {
    const frozen = holdOf(battlefield(), emptied(), false, 'victory', 0)?.snapshot;
    expect(frozen).toBeTruthy();
    for (const enemy of frozen?.enemies ?? []) {
      expect(enemy.alive).toBe(false);
      expect(enemy.hp).toBe(0);
    }
    for (const pet of frozen?.pets ?? []) {
      expect(pet.alive).toBe(false);
      expect(pet.hp).toBe(0);
    }
    expect(frozen?.player.hp).toBe(77);
    expect(frozen?.player.alive).toBe(true);
    expect(frozen?.pet?.hp).toBe(30);
    expect(frozen?.pet?.alive).toBe(true);
  });

  it('归一化不是只改快照字段：站位投影真的把它当死人（血条 0、不再可点选）', () => {
    const units = planStageUnits(holdOf(battlefield(), emptied(), false, 'victory', 0)?.snapshot ?? emptied());
    const enemy = units.find(unit => unit.unitId === 'enemy-1');
    expect(enemy?.alive).toBe(false);
    expect(enemy?.hpPercent).toBe(0);
    expect(enemy?.selectable).toBe(false);
    expect(enemy?.bars[0]?.percent).toBe(0);
    expect(units.find(unit => unit.unitId === 'player')?.alive).toBe(true);
  });

  it('defeat 归一化：玩家倒下，敌方保持最后一帧的样子', () => {
    const frozen = holdOf(battlefield(), emptied(), false, 'defeat', 0)?.snapshot;
    expect(frozen?.player.alive).toBe(false);
    expect(frozen?.player.hp).toBe(0);
    // 敌方保持（败北时怪还活着才是真相），不能被 victory 的口径顺手抹平
    expect(frozen?.enemies[0]?.alive).toBe(true);
    expect(frozen?.enemies[0]?.hp).toBe(40);
  });

  it('陈旧最后一帧被归一化救回：击杀前 hp 还剩一截也不会满血杵着', () => {
    // 冻结源是击杀前那一刻（怪 hp 40 / 满血宠），直接沿用就会满血站满整个保留窗
    const stale = battlefield({ enemies: [{ id: 'enemy-1', name: '骷髅', hp: 40, maxHp: 50, alive: true }] });
    expect(normalizeFrozenStage(stale, 'victory').enemies[0]?.alive).toBe(false);
    expect(normalizeFrozenStage(stale, 'victory').enemies[0]?.hp).toBe(0);
  });

  it('fled 不进入保留窗：逃跑不播死亡演出，立刻放行空场', () => {
    expect(holdOf(battlefield(), emptied(), false, 'fled', 0)).toBeNull();
  });

  it('还没有胜负结果（null / undefined）不冻结，避免摆出一场没有结论的战场', () => {
    expect(holdOf(battlefield(), emptied(), false, null, 0)).toBeNull();
    expect(holdOf(battlefield(), emptied(), false, undefined, 0)).toBeNull();
  });

  it('上一份没有敌人 / 实时还有敌人 / 仍在战斗中，三种情形都不触发', () => {
    expect(holdOf(null, emptied(), false, 'victory', 0)).toBeNull();
    expect(holdOf(emptied(), emptied(), false, 'victory', 0)).toBeNull();
    expect(holdOf(battlefield(), battlefield(), false, 'victory', 0)).toBeNull();
    expect(holdOf(battlefield(), emptied(), true, 'victory', 0)).toBeNull();
  });

  it('到期清空：整窗内继续冻结，到点放行', () => {
    const opened = planStageEndHold(battlefield(), emptied(), false, 'victory', 2000);
    const hold = opened.hold as StageEndHold;
    expect(holdOf(battlefield(), emptied(), false, 'victory', 2000 + STAGE_END_HOLD_MS - 1, opened)).toBe(hold);
    expect(holdOf(battlefield(), emptied(), false, 'victory', 2000 + STAGE_END_HOLD_MS, opened)).toBeNull();
  });

  it('新战斗立即替换：inCombat 或实时快照重新有敌人，保留窗当帧作废', () => {
    const opened = planStageEndHold(battlefield(), emptied(), false, 'victory', 0);
    expect(holdOf(battlefield(), battlefield(), false, 'victory', 10, opened)).toBeNull();
    expect(holdOf(battlefield(), emptied(), true, 'victory', 10, opened)).toBeNull();
  });

  it('冻结源自己被换成空快照后不再继续保留（不摆空场）', () => {
    const hold = holdOf(battlefield(), emptied(), false, 'victory', 0) as StageEndHold;
    const corrupted: StageEndHold = { snapshot: emptied(), since: hold.since };
    expect(holdOf(battlefield(), emptied(), false, 'victory', 10, asState(corrupted))).toBeNull();
  });

  it('脏时钟不冻结也不抛（NaN / Infinity 一律不保留）', () => {
    expect(holdOf(battlefield(), emptied(), false, 'victory', Number.NaN)).toBeNull();
    expect(holdOf(battlefield(), emptied(), false, 'victory', Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('保留窗常量在位且为有限正数（面板延迟配套关系见 combatResultOverlayDelay 守卫）', () => {
    expect(STAGE_END_HOLD_MS).toBeGreaterThan(0);
    expect(STAGE_FALL_MS).toBeGreaterThan(0);
    expect(STAGE_FALL_MS).toBeLessThanOrEqual(STAGE_END_HOLD_MS);
  });

  it('保留窗只挂单机路径：镜像分流在保留判定之前原样返回镜像快照（源码守卫）', () => {
    expect(STAGE_CODE).toMatch(/function stageForRender\(\)[\s\S]{0,120}?options\.netSource\?\.\(\)\) return snapshot\.value;/);
    // 保留判定确实只读本机投影与本机胜负
    expect(STAGE_CODE).toMatch(/const live = localSnapshot\.value;/);
    expect(STAGE_CODE).toMatch(/planStageEndHold\([\s\S]{0,120}?combatStore\.isInCombat,[\s\S]{0,60}?combatStore\.combatResult,/);
    // 舞台的两个取快照入口（帧循环与站位重建 watch）都必须走保留窗入口
    expect(STAGE_CODE).toMatch(/const stage = stageForRender\(\);/);
    expect(STAGE_CODE).toMatch(/function baseViews\(\): StageUnitView\[\] \{[\s\S]{0,80}?stageForRender\(\);/);
  });
});

/**
 * 一次性闩锁（真机复采第 11 轮）
 *
 * 放行之后入参完全没变 —— 仍不在战斗、实时仍无敌方单位、胜负仍是 victory、冻结源
 * 仍带着敌人 —— 于是下一帧又从"触发"分支重开一个保留窗，实测尸体每隔约 1.1 秒
 * 闪现一次（1718 / 2815 两次回灌）。闩锁判据必须能在纯函数层钉住，因此它进了
 * `planStageEndHold` 的入参与返回值，而不是只藏在调用方闭包里。
 */
describe('planStageEndHold 一次性闩锁（同一场只允许放行一次）', () => {
  /** 打到"保留窗已到期放行"的那一帧，返回放行后的状态 */
  function expiredState(startMs = 2000): StageEndHoldState {
    const opened = planStageEndHold(battlefield(), emptied(), false, 'victory', startMs);
    return planStageEndHold(battlefield(), emptied(), false, 'victory', startMs + STAGE_END_HOLD_MS, opened);
  }

  it('到期放行的那一帧就落闩锁（armed 置 false）', () => {
    const state = expiredState();
    expect(state.hold).toBeNull();
    expect(state.armed).toBe(false);
  });

  it('放行后同一场连续多帧调用仍返回 null，不再把尸体灌回来', () => {
    let state = expiredState();
    for (let frame = 1; frame <= 12; frame += 1) {
      state = planStageEndHold(battlefield(), emptied(), false, 'victory', 4000 + frame * 16, state);
      expect(state.hold, `第 ${frame} 帧又被重新武装了`).toBeNull();
      expect(state.armed).toBe(false);
    }
  });

  it('放行后换了胜负结果（fled / null）也不会重新触发', () => {
    const spent = expiredState();
    expect(planStageEndHold(battlefield(), emptied(), false, 'fled', 9000, spent).hold).toBeNull();
    expect(planStageEndHold(battlefield(), emptied(), false, null, 9000, spent).hold).toBeNull();
    // 落定的闩锁不被"结果又变回 victory"解开
    expect(planStageEndHold(battlefield(), emptied(), false, 'victory', 9000, spent).hold).toBeNull();
  });

  it('新一场开打（inCombat 转真）重新武装，敌人再清空时能再开一窗', () => {
    let state = expiredState();
    // 新一场开打：当帧只让位，顺带把闩锁举回来
    state = planStageEndHold(battlefield(), battlefield(), true, null, 5000, state);
    expect(state.hold).toBeNull();
    expect(state.armed).toBe(true);
    // 这一场打完（同样清空敌人）→ 保留窗照常再来一次，尸体不会在第二场里缺席
    const next = planStageEndHold(battlefield(), emptied(), false, 'victory', 6000, state);
    expect(next.hold).not.toBeNull();
    expect(next.hold?.since).toBe(6000);
    expect(hasEnemyUnits(next.hold?.snapshot ?? null)).toBe(true);
  });

  it('新一场开打（实时快照重新出现敌方单位）也算重新武装', () => {
    let state = expiredState();
    state = planStageEndHold(battlefield(), battlefield(), false, 'victory', 5000, state);
    expect(state.hold).toBeNull();
    expect(state.armed).toBe(true);
    // 敌人再次被清光 → 又能保留一次（第二场的倒地演出照样有窗口）
    const next = planStageEndHold(battlefield(), emptied(), false, 'victory', 6000, state);
    expect(next.hold?.snapshot.enemies[0]?.alive).toBe(false);
  });

  it('保留窗进行中原样回传状态不会把闩锁提前消费掉（armed 仍为真）', () => {
    const opened = planStageEndHold(battlefield(), emptied(), false, 'victory', 1000);
    expect(opened.armed).toBe(true);
    const held = planStageEndHold(battlefield(), emptied(), false, 'victory', 1500, opened);
    expect(held.hold).toBe(opened.hold);
    expect(held.armed).toBe(true);
  });

  it('闩锁不干扰首次触发与 defeat 归一化（举着闩锁的第一帧行为不变）', () => {
    const first = planStageEndHold(battlefield(), emptied(), false, 'defeat', 700, idleStageEndHoldState());
    expect(first.armed).toBe(true);
    expect(first.hold?.snapshot.player.alive).toBe(false);
    expect(first.hold?.snapshot.player.hp).toBe(0);
    expect(first.hold?.snapshot.enemies[0]?.alive).toBe(true);
  });

  it('脏时钟那一帧既不冻结也不落闩锁（下一帧仍能正常开窗）', () => {
    const dirty = planStageEndHold(battlefield(), emptied(), false, 'victory', Number.NaN);
    expect(dirty.hold).toBeNull();
    expect(dirty.armed).toBe(true);
    expect(planStageEndHold(battlefield(), emptied(), false, 'victory', 100, dirty).hold).not.toBeNull();
  });

  it('闩锁状态由装配层闭包持有、逐帧回传并在卸载时复位（源码守卫）', () => {
    expect(STAGE_CODE).toMatch(/let endHoldState: StageEndHoldState = idleStageEndHoldState\(\);/);
    expect(STAGE_CODE).toMatch(/endHoldState = planStageEndHold\([\s\S]{0,160}?endHoldState,\s*\);/);
    expect(STAGE_CODE).toMatch(/return endHoldState\.hold \? endHoldState\.hold\.snapshot : live;/);
    // 卸载复位与 endHold / lastLiveStage / fallProgress 同一路子
    expect(STAGE_CODE).toMatch(/onScopeDispose\(\(\) => \{[\s\S]*?fallProgress\.clear\(\);[\s\S]*?endHoldState = idleStageEndHoldState\(\);[\s\S]*?lastLiveStage = null;/);
  });
});

describe('倒地进度与倒地几何量', () => {
  it('死亡单位进度从 0 单调推进到 1 封顶', () => {
    let p = 0;
    const samples: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      p = advanceFallProgress(p, false, 120);
      samples.push(p);
    }
    expect(samples[0]).toBeGreaterThan(0);
    for (let i = 1; i < samples.length; i += 1) {
      expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]);
    }
    expect(samples[samples.length - 1]).toBe(1);
  });

  it('推满 STAGE_FALL_MS 正好到 1，之后不再越过', () => {
    let p = 0;
    for (let elapsed = 0; elapsed < STAGE_FALL_MS; elapsed += 50) {
      p = advanceFallProgress(p, false, 50);
    }
    expect(p).toBeCloseTo(1, 6);
    expect(advanceFallProgress(p, false, 500)).toBe(1);
  });

  it('存活单位进度重置为 0（同一单位换场不带上一场的倒地姿态）', () => {
    expect(advanceFallProgress(1, true, 500)).toBe(0);
    expect(advanceFallProgress(0.6, true, 0)).toBe(0);
  });

  it('脏入参不倒退：进度 / 帧间隔 / 时长非法都归到安全值', () => {
    expect(advanceFallProgress(Number.NaN, false, Number.NaN)).toBe(0);
    expect(advanceFallProgress(2, false, 0)).toBe(1);
    expect(advanceFallProgress(-1, false, 16)).toBeCloseTo(16 / STAGE_FALL_MS, 6);
    // 时长给 0 / 负数时退回缺省时长，不出现除零
    expect(advanceFallProgress(0, false, 16, 0)).toBeCloseTo(16 / STAGE_FALL_MS, 6);
  });

  it('rotationX 存活为 0：进度 0 时三个几何量全是"没在倒"', () => {
    const rest = fallTransform(0);
    expect(rest.rotationX).toBeCloseTo(0);
    expect(rest.sink).toBeCloseTo(0);
    expect(rest.scale).toBe(1);
  });

  it('rotationX 倒下终态约 -1.45 弧度（≈83°），下沉不超过 -0.25、只轻微缩小', () => {
    const down = fallTransform(1);
    expect(down.rotationX).toBeCloseTo(-1.45, 6);
    expect(down.sink).toBeCloseTo(-0.25, 6);
    expect(down.scale).toBeGreaterThan(0.8);
    expect(down.scale).toBeLessThan(1);
  });

  it('倒地过程单调：进度越大越倒、越沉、越小', () => {
    const a = fallTransform(0.2);
    const b = fallTransform(0.6);
    const c = fallTransform(1);
    expect(b.rotationX).toBeLessThan(a.rotationX);
    expect(c.rotationX).toBeLessThan(b.rotationX);
    expect(b.sink).toBeLessThan(a.sink);
    expect(c.sink).toBeLessThan(b.sink);
    expect(b.scale).toBeLessThan(a.scale);
  });

  it('easeOut（先快后慢）：半程已倒过一半以上，不做匀速翻板', () => {
    expect(fallTransform(0.5).rotationX).toBeLessThan(-1.45 / 2);
  });

  it('进度越界与脏值夹回安全区间', () => {
    expect(fallTransform(2)).toEqual(fallTransform(1));
    expect(fallTransform(-3)).toEqual(fallTransform(0));
    expect(fallTransform(Number.NaN)).toEqual(fallTransform(0));
  });

  it('倒地量只用几何量，绝不下探共享材质的 opacity（源码守卫）', () => {
    expect(MODEL_CODE).not.toMatch(/opacity/);
    expect(STAGE_CODE).not.toMatch(/opacity/);
    expect(STAGE_CODE).toMatch(/rotationX:\s*fall\.rotationX,/);
    expect(STAGE_CODE).toMatch(/scale:\s*view\.scale \* fall\.scale,/);
    expect(STAGE_CODE).toMatch(/position:\s*\[x,\s*y,\s*z\]/);
    // 存活单位的基线必须是 0，否则新上台的单位带着上一次的倒地姿态
    expect(STAGE_CODE).toMatch(/rotationX:\s*0,/);
    // 帧间隔仍只从 loopDelta 换算（TresJS 的 ctx.delta 是秒）
    expect(STAGE_CODE).toMatch(/const dt = deltaToMs\(deltaSeconds\);/);
  });

  it('rotationX 一路透传到模型：宿主挂点 + 模型绕 X 轴 + 进第二个 watch（源码守卫）', () => {
    expect(SHELL_CODE).toMatch(/:rotation-x="view\.rotationX"/);
    expect(MODEL_CODE).toMatch(/group\.rotation\.x = props\.rotationX \?\? 0;/);
    expect(MODEL_CODE).toMatch(/\[props\.x, props\.y, props\.z, props\.rotationY, props\.rotationX, props\.scale, props\.castShadow\]/);
    // 换条目仍单独一个 watch（混进变换 watch 会让每次前冲都深拷一棵模型树）
    expect(MODEL_CODE).toMatch(/watch\(\(\) => props\.entry, rebuild, \{ immediate: true \}\);/);
  });
});
