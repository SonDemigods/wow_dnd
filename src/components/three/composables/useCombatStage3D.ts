/**
 * @fileoverview 3D 战斗舞台装配层
 * @description 3D 化改造 D2：把战斗状态投影成站位模型 + 血条标签，并播放动画导演给出的指令。
 *
 *   数据源是**快照投影**（`CombatStageSnapshot`），本机战斗由本文件从 combatStore 适配；
 *   将来联机镜像（net mirrorStore）只要产出同一形状的快照，就能直接复用同一个舞台组件
 *   —— 这正是设计稿风险表里"CombatPopup 深绑本机 store"一条的解法。
 *
 *   渲染层只读：本文件读 Store 投影、只播放动画，不写任何业务状态；
 *   战斗事件订阅经 `useEventAnimDirector` 统一登记在 `'three'` 组，卸载时 `clearGroup`。
 * @module components/three/composables/useCombatStage3D
 */

import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import * as THREE from 'three';
import { useCombatStore, type CombatResult } from '@/modules/combat';
import { useCharacterStore } from '@/modules/character';
import { useEquipmentStore } from '@/modules/equipment';
import { useGameStore } from '@/modules/game';
import { ResourceSystemFactory, RESOURCE_TYPE_NAMES, getResourceTypeName } from '@/modules/combat/resources';
import {
  planStageUnits,
  planStageFraming,
  planHitWidths,
  planLabelLifts,
  planStageProps,
  estimateLabelWidth,
  shouldCompactLabels,
  HIT_MAX_WIDTH,
  stageCommandKeys,
  stageVisibleHeight,
  type CombatStageSnapshot,
  type StageBar,
  type StageEquipment,
  type StagePropKind,
  type StageResource,
  type StageUnit,
} from './useCombatStage';
import { netStageSnapshot, type NetStageSource } from './netStageSnapshot';
import { useEventAnimDirector, type AnimCommand } from './useEventAnimDirector';
import { planStageEffects, type StageAnchor, type StageEffect } from './stageEffects';
import { createCombatEffect, applyCombatEffect, type CombatEffectHandle } from '../primitives/combatEffects';
import { COMBAT_STAGE_ENV, qualityPreset, type QualityPreset } from '../registry/stylePresets';
import { deltaToMs } from '../loopDelta';
import { resolveModel, type ModelAttachment } from '../registry/ModelRegistry';
import type { ModelEntry } from '../registry/model-types';

/** 舞台上的一件挂模型单位 */
export interface StageUnitView {
  /** 单位键 */
  unitId: string;
  entry: ModelEntry;
  /**
   * 挂件挂载清单（角色已穿戴的武器 / 盾 / 头盔；空则一件都不挂）
   *
   * 由站位层的 `planStageUnits` 与 `entry` 一同产出，这里只透传 —— 渲染层不该自己判断
   * "哪个槽位挂哪个挂点"。挂在本体树下，故随 `scale` 与 `rotationY` / `rotationX` 一起变换。
   */
  attachments?: ModelAttachment[];
  /** 世界坐标（含动画位移） */
  position: [number, number, number];
  rotationY: number;
  /**
   * 绕 X 轴倒下角度（弧度，负值向后仰倒）
   *
   * 存活单位为 0，死亡单位由倒地进度映射而来（`fallTransform`）。淡出一律不走材质
   * opacity（材质按引用共享，会把同类单位一起淡掉），消失感由角度 + 下沉 + 缩小三个
   * 几何量合成。
   */
  rotationX: number;
  label: string;
  hpPercent: number;
  alive: boolean;
  acting: boolean;
  /** 阵营（决定能否被点选为目标） */
  side: 'ally' | 'enemy';
  /** 是否为当前攻击目标（金色描边） */
  targeted: boolean;
  /** 是否可点选（存活的敌方非宠物单位，判据见 `StageUnit.selectable`） */
  selectable: boolean;
  /** 飘字（伤害 / 治疗 / 闪避 / 免疫），无则 null */
  float: { text: string; tone: 'damage' | 'heal' | 'crit' | 'miss' | 'info' } | null;
  /** 头顶资源条（生命 + 至多一条主资源），由 `planUnitBars` 投影 */
  bars: StageBar[];
  /** 可接收的动画指令键（由单位键 / 阵营 / 名字推导，见 `stageCommandKeys`） */
  commandKeys: string[];
  /** 屏幕投影位置（血条 / 名字标签用），未投影时为 null */
  screen: { x: number; y: number } | null;
  /**
   * 舞台缩放（≥1）
   *
   * 取景按最高模型算距离，矮怪（蜘蛛 0.55）因此只占 11% 屏高。装配层把这个值透传给
   * 模型，矮怪在舞台上被放大到 `MIN_VISIBLE_HEIGHT`，高模型恒为 1。
   */
  scale: number;
  /** 实际可见身高（配方身高 × 舞台缩放），特效锚点与标签投影的基准 */
  height: number;
  /** 头顶标签的垂直错位（像素），同侧相邻单位三档循环，避免标签矩形互压 */
  labelLift: number;
  /** 点选热区宽度（像素），按同帧屏幕间距收紧，避免相邻热区重叠点错目标 */
  hitWidth: number;
}

/** 舞台上的一件氛围道具（身份层：火盆 / 残柱 / 碎石，与战斗状态无关） */
export interface StagePropView {
  key: string;
  kind: StagePropKind;
  entry: ModelEntry;
  position: [number, number, number];
  rotationY: number;
  /**
   * 实例缩放（由 `planStageProps` 按格 / 按列的哈希给定）
   *
   * 必须进契约：模板把它绑到 `ProceduralModel` 的 `scale`，而它正是"六根残柱不再是
   * 一排复制粘贴的墓碑"的唯一手段（真机第一轮截图就是栽在六根同尺寸上）。漏声明等于
   * 让缩放随时能在装配层被"顺手删掉"而无人报错。
   */
  scale: number;
  castShadow: boolean;
}

/** 舞台装配句柄 */
export interface CombatStage3DHandle {
  /** 画质档 */
  preset: ComputedRef<QualityPreset>;
  /** 交给 TresCanvas 的相机 */
  camera: THREE.PerspectiveCamera;
  /** 舞台单位（模板消费） */
  views: ShallowRef<StageUnitView[]>;
  /**
   * 舞台氛围道具（模板消费）
   *
   * 一次算好、整场不动：站位每帧都在变（前冲 / 受击位移），若把这层并进 `views` 的
   * 重建路径，道具会跟着单位动画一起被反复重挂。
   */
  stageProps: ComputedRef<StagePropView[]>;
  /** 容器 ref（由模板的回调 ref 写入） */
  hostRef: RefLike;
  /**
   * 每帧推进
   * @param deltaSeconds 帧间隔**秒**（TresCanvas `@loop` 的 delta，来自 THREE.Timer/Clock）
   * @param width 画布宽度（TresCanvas `@loop` 的 sizes.width）
   * @param height 画布高度
   */
  onLoop: (deltaSeconds: number, width: number, height: number) => void;
  /** Boss 阶段横幅（覆盖层用） */
  stageBanner: ComputedRef<AnimCommand | null>;
  /** 舞台特效节点（挂进 Canvas；随指令生成、到期自动释放） */
  effectNodes: ShallowRef<THREE.Group[]>;
  /** 首帧是否已渲染（canvas 淡入用，D4 加载过渡） */
  ready: Ref<boolean>;
  /** 是否走紧凑标签排布（窄舞台，D4 移动端） */
  compactLabels: Ref<boolean>;
}

/** 容器 ref（避免从 vue 再拉一个 Ref 类型别名） */
export type RefLike = { value: HTMLDivElement | null };

/** 舞台装配入参（由宿主面板注入，保持本层不直连战斗面板） */
export interface CombatStage3DOptions {
  /** 当前攻击目标 id（决定哪个敌方单位描金边），由宿主提供 */
  targetEnemyId?: () => string | null | undefined;
  /**
   * 联机镜像数据源（提供即进入**镜像模式**，本机 combatStore 一律不参与站位）
   *
   * 队友侧不跑战斗引擎，本机 `combatStore` 在联机战斗期间保持 `idle`；此时若仍按
   * 本机投影站位，舞台会摆出一个根本没在打的"我"。因此这个入口的语义是**整条数据源
   * 的替换**而不是补充，且返回的对象必须是稳定引用（宿主用 `computed` 给出），
   * 否则站位 watch 每轮都判定为变化。
   */
  netSource?: () => NetStageSource | null | undefined;
}

/** 飘字存活时长（毫秒） */
const FLOATER_MS = 900;

/** 由指令负载推导飘字文本（治疗加号、伤害减号、纯文案原样） */
export function floaterOfPayload(
  payload: AnimCommand['payload'],
): { text: string; tone: 'damage' | 'heal' | 'crit' | 'miss' | 'info' } | null {
  if (!payload) return null;
  if (payload.text) return { text: payload.text, tone: payload.tone ?? 'info' };
  if (payload.amount == null || payload.amount <= 0) return null;
  if (payload.tone === 'heal') return { text: `+${payload.amount}`, tone: 'heal' };
  return { text: `-${payload.amount}`, tone: payload.tone ?? 'damage' };
}

/**
 * 相机放在 **+Z** 侧看向原点 —— 此时世界 +X 落在屏幕右侧，我方才真的显示在左
 * （真机验收第一轮放在 -Z 侧，左右整体反了）。具体距离与俯角不再写死，
 * 由 `planStageFraming` 按"最外侧单位 + 最高模型头顶标签"反解，人物才会撑满画面。
 */

/** 每类动作的位移幅度（世界单位）：出手前冲、受击后仰 */
const LUNGE_DISTANCE = 0.9;
const SHAKE_DISTANCE = 0.28;
/** 震屏幅度（世界单位）：3D 档的主力反馈交给三维特效，抖动只当配角，大了就晕 */
const CAMERA_SHAKE = 0.08;
/** 同屏特效上限（超出回收最老的一件，防事件风暴把场景撑爆） */
const MAX_EFFECTS = 26;

/**
 * 战斗结束后舞台战场的保留窗（毫秒）
 *
 * 单机路径上 `endCombat` 在 `emit(COMBAT_END)` 的同一批就 `cleanup()` 清空 enemies，
 * 而舞台是 Store 的**纯投影**，于是"单位连同头顶标签消失"与"结算面板盖上"落在同一帧
 * （3D 验收清单 3.10 真机取证：hp 归零 510ms → 单位消失 / 面板盖上同为 548ms）。
 * 结算与发奖时序是 `endCombat` 的唯一权威、不许动，因此只在**渲染层**把最后一份战场
 * 快照冻结这么久再放行，给死亡演出留出播放窗口。
 *
 * 与 CombatPopup 结算面板的延迟 `RESULT_OVERLAY_DELAY_MS = 800ms` 是一对配套常量，
 * 必须满足 **面板延迟 < 保留窗**：玩家先看见单位倒下，800ms 后才被面板盖住。
 * 保留窗一旦短于面板延迟，面板就在单位还站着的时候盖上来，等于这条修复没做。
 */
export const STAGE_END_HOLD_MS = 1100;
/** 倒地动画时长（毫秒）：`alive === false` 的单位在这个时长内把进度从 0 推到 1 */
export const STAGE_FALL_MS = 500;
/** 倒地终态的绕 X 轴角度（弧度 ≈ -83°）：不倒扣到 90°，保留"瘫倒"而不是"翻板"的轮廓 */
const FALL_ROTATION_X = -1.45;
/** 倒地终态沿 Y 的下沉量（世界单位）：再深就沉到地台以下看不见，消失感交给角度与缩小 */
const FALL_SINK = -0.25;
/** 倒地终态的缩小比例（轻微，与下沉一起做出"瘫下去"） */
const FALL_SHRINK = 0.12;

/** 保留窗里冻结的一份战场现场 */
export interface StageEndHold {
  /** 已按胜负归一化死亡状态的战场快照，渲染层照它继续摆位 */
  snapshot: CombatStageSnapshot;
  /** 保留窗起点（调用方给的单调毫秒钟，本机传舞台帧累计时钟） */
  since: number;
}

/** 保留窗判定的胜负口径：除三种结果外还要接受"还没有结果"（null / undefined） */
export type StageEndOutcome = CombatResult | null | undefined;

/**
 * 快照里是否还有敌方单位（含敌方宠物）—— 保留窗的触发与解除只看这一条
 *
 * 不能用"快照有没有单位"判：本机投影里玩家永远存在，那样永远判定为"仗还在打"。
 * 写成类型谓词是为了让冻结侧直接拿到非空快照，不必再兜一次空。
 */
export function hasEnemyUnits(snapshot: CombatStageSnapshot | null | undefined): snapshot is CombatStageSnapshot {
  if (!snapshot) return false;
  if ((snapshot.enemies?.length ?? 0) > 0) return true;
  return (snapshot.pets ?? []).some(pet => pet?.side === 'enemy');
}

/**
 * 冻结快照的死亡状态归一化（纯函数）
 *
 * 必须归一化而不能直接沿用最后一帧：`endCombat` 里清空 enemies 与最后一次血条更新
 * 不在同一个响应式批次，冻结到的可能是**击杀前**的陈旧数据（敌方 hp 还剩一截），
 * 于是单位满血杵着整个保留窗。这里按最终胜负把该死的一方压成 `alive: false / hp: 0`
 * （`planStageUnits` 由 hp 派生血条与 `selectable`，无需再补别的字段）。
 *
 * - `victory`：敌方（含敌方宠物）全倒，我方保持真实血量；
 * - `defeat`：玩家倒下，敌方保持；
 * - 其它（`fled` / 还没结果）：原样返回，调用方决定不保留。
 */
export function normalizeFrozenStage(
  snapshot: CombatStageSnapshot,
  outcome: StageEndOutcome,
): CombatStageSnapshot {
  if (outcome === 'victory') {
    return {
      ...snapshot,
      enemies: (snapshot.enemies ?? []).map(enemy => ({ ...enemy, alive: false, hp: 0 })),
      pets: (snapshot.pets ?? []).map(pet => (pet?.side === 'enemy' ? { ...pet, alive: false, hp: 0 } : pet)),
    };
  }
  if (outcome === 'defeat') {
    return { ...snapshot, player: { ...snapshot.player, alive: false, hp: 0 } };
  }
  return snapshot;
}

/** 保留窗的可持久状态（调用方持有并逐帧原样回传，闩锁因此能在纯函数层被断言） */
export interface StageEndHoldState {
  /** 当前生效的保留窗（null = 不在保留） */
  hold: StageEndHold | null;
  /**
   * 这一场是否还允许触发保留窗
   *
   * 一次性闩锁：到期放行时落闩（置 false），此后同一场战斗不再重开保留窗；
   * 唯一的重新武装入口是「新一场开打」（`inCombat` 为真，或实时快照重新出现敌方单位）。
   */
  armed: boolean;
}

/** 未触发过的初始状态（舞台装配与单测共用，避免各处各写一份默认值） */
export function idleStageEndHoldState(): StageEndHoldState {
  return { hold: null, armed: true };
}

/**
 * 保留窗判定（纯函数，不碰 Pinia 以便单测）
 *
 * 触发：上一份快照还有敌方单位、实时快照已无敌方单位、且战斗已经不在进行中 ——
 * 这正是 `endCombat` 的 `cleanup()` 把敌人清光的那一刻。命中后把上一份快照冻结
 * `STAGE_END_HOLD_MS`，超时即放行（回到实时快照 = 空场）。
 *
 * 解除：`inCombat` 为真或实时快照重新有敌方单位（新一场战斗开打）立刻让位，
 * 绝不能把上一场的战场叠进新战斗；`fled` 从不进入保留窗（逃跑不该播死亡演出）。
 *
 * 闩锁（真机复采第 11 轮）：放行之后入参完全没变（仍不在战斗、实时仍无敌方单位、
 * 胜负仍是 victory、冻结源仍带着敌人），于是下一帧又从头触发一个新的保留窗，尸体
 * 每隔约 `STAGE_END_HOLD_MS` 闪现一次。所以"这一场已经放行过"必须由 `armed` 显式
 * 携带并回传，不能只藏在调用方闭包里 —— 那条判据也得能在纯函数层钉住。
 *
 * @param prev - 上一份**有敌方单位**的快照（调用方负责只在非空时更新它）
 * @param live - 当前实时快照（本机投影，不含保留）
 * @param inCombat - `combatStore.isInCombat`
 * @param outcome - `combatStore.combatResult`
 * @param nowMs - 单调毫秒钟（本机用舞台帧累计时钟，测试直接传常量）
 * @param state - 上一帧回传的保留窗状态（含闩锁），缺省视为"从未触发过"
 * @returns 本帧的保留窗状态：`hold` 交给渲染层，整体原样存回去给下一帧
 */
export function planStageEndHold(
  prev: CombatStageSnapshot | null,
  live: CombatStageSnapshot | null,
  inCombat: boolean,
  outcome: StageEndOutcome,
  nowMs: number,
  state: StageEndHoldState = idleStageEndHoldState(),
): StageEndHoldState {
  // 新一场开打：唯一重新武装的入口，同时把旧战场立刻让位出去
  if (inCombat || hasEnemyUnits(live)) return { hold: null, armed: true };
  // 脏时钟（首帧 / 时钟未启动）不冻结也不落闩锁，等下一帧再说
  if (!Number.isFinite(nowMs)) return { hold: null, armed: state.armed };
  if (state.hold) {
    // 到期放行并落下闩锁 —— 这一场到此为止，绝不再重开
    if (nowMs - state.hold.since >= STAGE_END_HOLD_MS) return { hold: null, armed: false };
    // 冻结源本身没有敌人（中途被换过一份空快照），继续冻下去就是摆空场；
    // 这一帧只把空场让出去，闩锁不动（它不是"已放行"，下一帧还能拿到有效的冻结源）
    return hasEnemyUnits(state.hold.snapshot)
      ? { hold: state.hold, armed: state.armed }
      : { hold: null, armed: state.armed };
  }
  // 已经放行过：本场只剩空场，胜负与冻结源都不再参与判定
  if (!state.armed) return { hold: null, armed: false };
  if (outcome !== 'victory' && outcome !== 'defeat') return { hold: null, armed: state.armed };
  if (!hasEnemyUnits(prev)) return { hold: null, armed: state.armed };
  return { hold: { snapshot: normalizeFrozenStage(prev, outcome), since: nowMs }, armed: state.armed };
}

/**
 * 推进单个单位的倒地进度（纯函数）
 *
 * 死亡从上一帧的进度继续推到 1 封顶；存活一律回到 0，因此同一单位"复活 / 换场"
 * 不会带着上一次的倒地姿态上台。
 */
export function advanceFallProgress(
  previous: number,
  alive: boolean,
  deltaMs: number,
  durationMs: number = STAGE_FALL_MS,
): number {
  if (alive) return 0;
  const base = Number.isFinite(previous) ? Math.min(1, Math.max(0, previous)) : 0;
  const dt = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
  const span = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : STAGE_FALL_MS;
  return Math.min(1, base + dt / span);
}

/**
 * 倒地进度 → 模型几何量（纯函数）
 *
 * 全程只用几何量表达：绕 X 轴倒下 + 沿 Y 下沉 + 轻微缩小。**不许用材质 opacity**
 * —— 程序化模型的材质按引用共享（见 `ProceduralModel` 文件头注释），动透明度会把
 * 同类型的所有单位一起淡掉。
 */
export function fallTransform(progress: number): { rotationX: number; sink: number; scale: number } {
  const p = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
  // easeOutCubic：出手那一刻就倒下去，收尾停在瘫倒姿态，不做匀速的"机械翻板"
  const eased = 1 - Math.pow(1 - p, 3);
  return {
    rotationX: FALL_ROTATION_X * eased,
    sink: FALL_SINK * eased,
    scale: 1 - FALL_SHRINK * eased,
  };
}

/** 装配 3D 战斗舞台 */
export function useCombatStage3D(options: CombatStage3DOptions = {}): CombatStage3DHandle {
  const combatStore = useCombatStore();
  const characterStore = useCharacterStore();
  const gameStore = useGameStore();
  const equipmentStore = useEquipmentStore();
  const director = useEventAnimDirector();

  const hostRef = ref<HTMLDivElement | null>(null);
  /** 首帧是否已渲染（容器淡入用） */
  const ready = ref(false);
  /** 窄舞台 → 紧凑头顶标签（D4 移动端，见 `shouldCompactLabels`） */
  const compactLabels = ref(false);
  const preset = computed(() => qualityPreset(gameStore.gameSettings?.renderQuality));
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 120);
  const views = shallowRef<StageUnitView[]>([]);

  /**
   * 舞台氛围道具（身份层）清单
   *
   * 低画质档只砍**铺点层**（碎石）：火盆是全舞台唯一的暖色发光源、残柱是唯一的背景层，
   * 两者一共 8 件固定实例，砍掉等于这一批没做；碎石是数量可调的一层纹理，先砍它。
   */
  const stageProps = computed<StagePropView[]>(() =>
    planStageProps(preset.value.decorations ? COMBAT_STAGE_ENV.gritCount : 0).map(item => ({
      key: item.key,
      kind: item.kind,
      entry: resolveModel('prop', item.modelId).entry,
      position: item.position,
      rotationY: item.rotationY,
      scale: item.scale,
      castShadow: item.castShadow && preset.value.shadows,
    })),
  );

  /**
   * 玩家头顶的那一条主资源（法力或职业专属主资源）
   *
   * 只给一条：头顶是模型的延伸而不是第二块面板，完整资源面板仍在 2D 侧栏。
   * 取舍口径与 CombatPopup 的 `showManaBar` 一致 —— 有替代法力的职业资源系统时取
   * 职业主资源（怒气 / 能量 / 集中值…；连击点、灵魂碎片这类**副资源不占位**），
   * 否则取法力。名字走 `RESOURCE_TYPE_NAMES` 单源，不在 3D 层另立一张中文表。
   */
  const playerResources = computed<StageResource[]>(() => {
    const classId = characterStore.classId;
    const systems = combatStore.resourceSystems ?? [];
    if (!ResourceSystemFactory.replacesMana(classId)) {
      const maxMana = characterStore.maxMana ?? 0;
      if (maxMana > 0) {
        return [{ type: 'mana', label: RESOURCE_TYPE_NAMES.mana, current: characterStore.mana ?? 0, max: maxMana }];
      }
    }
    const primary = systems.find(system => !system.isSecondary) ?? systems[0];
    if (!primary || !(primary.maxValue > 0)) return [];
    return [
      {
        type: primary.type,
        label: getResourceTypeName(primary.type) ?? '资源',
        current: primary.currentValue,
        max: primary.maxValue,
      },
    ];
  });

  /**
   * 已穿戴三槽 → 舞台挂件摘要（主手 / 副手 / 头盔）
   *
   * 只取"有没有 + 稀有度档"两件事，与角色预览窗同一份取数来源（equipmentStore 的当前穿戴），
   * 两档表现不再一个是"穿了"一个是"没穿"。三槽全空返回 undefined —— 站位层连字段都不带，
   * 渲染层也就一个挂件节点都不挂。
   */
  const playerEquipment = computed<StageEquipment | undefined>(() => {
    const worn = equipmentStore.equipment;
    const weapon1 = worn?.weapon1?.item ?? null;
    const weapon2 = worn?.weapon2?.item ?? null;
    const helm = worn?.helm?.item ?? null;
    if (!weapon1 && !weapon2 && !helm) return undefined;
    return {
      weapon1: weapon1?.id ?? null,
      weapon2: weapon2?.id ?? null,
      helm: helm?.id ?? null,
      rarities: { weapon1: weapon1?.rarity, weapon2: weapon2?.rarity, helm: helm?.rarity },
    };
  });

  /** 本机战斗 → 舞台快照（联机镜像走 `netStageSnapshot` 这另一个适配器） */
  const localSnapshot = computed<CombatStageSnapshot>(() => {
    const data = characterStore.getCharacterData();
    const pet = combatStore.activePet;
    return {
      initiativeOrder: [...(combatStore.initiativeOrder ?? [])],
      activeUnitId: combatStore.initiativeOrder?.[combatStore.currentInitiativeIndex] ?? null,
      player: {
        name: data?.name ?? '勇者',
        hp: data?.hp ?? 0,
        maxHp: data?.maxHp ?? 1,
        raceId: data?.raceId,
        classId: data?.classId,
        alive: (data?.hp ?? 0) > 0,
        equipment: playerEquipment.value,
        resources: playerResources.value,
      },
      pet: pet
        ? { petId: pet.petId, name: pet.name, hp: pet.hp, maxHp: pet.maxHp || 1, alive: pet.hp > 0 }
        : null,
      enemies: (combatStore.enemies ?? []).map(enemy => ({
        id: enemy.id,
        dataId: enemy.dataId ?? enemy.id,
        name: enemy.name,
        hp: enemy.hp,
        maxHp: enemy.maxHp || 1,
        alive: enemy.hp > 0,
      })),
      // 队友快照只带数值面板（`CombatPartyUnit` 不含外观字段），外观统一走默认人形
      partyUnits: (combatStore.partyUnits ?? []).map(member => ({
        id: member.id,
        name: member.name,
        hp: member.hp,
        maxHp: member.maxHp || 1,
        alive: member.alive,
      })),
    };
  });

  /**
   * 舞台快照的唯一入口：有联机数据源就走镜像适配器，否则走本机投影
   *
   * 返回 `null` 表示"镜像还没开局"，此时舞台渲染成空场（只有地台）——
   * 不能退回本机投影，那会把一场没在打的本机战斗摆进联机界面。
   */
  const snapshot = computed<CombatStageSnapshot | null>(() => {
    const net = options.netSource?.();
    if (net) return netStageSnapshot(net);
    return localSnapshot.value;
  });

  /** 动画状态：单位键 → 当前动作与剩余时间 */
  const playing = new Map<string, { command: AnimCommand; elapsed: number }>();
  /** 飘字：指令目标键 → 剩余时长（到期即消失） */
  const floaters = new Map<string, { text: string; tone: 'damage' | 'heal' | 'crit' | 'miss' | 'info'; left: number }>();
  /** 舞台级特效（震屏 / 顿帧）剩余时间 */
  let shakeLeft = 0;
  let stopLeft = 0;
  /** 舞台累计时长（驱动待机呼吸，避免所有模型同相位） */
  let elapsedTotal = 0;
  /**
   * 上一份**有敌方单位**的战场快照 —— 收尾保留窗的冻结源
   *
   * 只在有敌人时更新，于是它留住的永远是"仗还在打"的那一幕；`endCombat` 的 cleanup
   * 把 enemies 清空后，实时快照已经没有东西可摆，就拿它顶上。
   */
  let lastLiveStage: CombatStageSnapshot | null = null;
  /** 当前生效的收尾保留窗与一次性闩锁（逐帧由 `planStageEndHold` 回传） */
  let endHoldState: StageEndHoldState = idleStageEndHoldState();
  /** 单位键 → 倒地进度 0→1（存活单位一律回到 0，见 `advanceFallProgress`） */
  const fallProgress = new Map<string, number>();
  /** 正在播放的三维特效（指令驱动，到期释放材质） */
  const effectItems: Array<{ effect: StageEffect; handle: CombatEffectHandle }> = [];
  const effectNodes = shallowRef<THREE.Group[]>([]);
  let effectSeq = 0;

  /** 站位单位 → 模板视图（`units` 由调用方给出，避免同帧内重复投影） */
  function viewsOf(units: StageUnit[]): StageUnitView[] {
    const targetId = options.targetEnemyId?.() ?? null;
    return units.map((unit: StageUnit) => ({
      unitId: unit.unitId,
      entry: unit.entry,
      attachments: unit.attachments,
      position: [unit.position[0], unit.position[1], unit.position[2]],
      rotationY: unit.facing,
      rotationX: 0,
      label: unit.label,
      hpPercent: unit.hpPercent,
      alive: unit.alive,
      acting: unit.acting,
      side: unit.side,
      targeted: unit.side === 'enemy' && unit.unitId === targetId && unit.alive,
      selectable: unit.selectable,
      float: null,
      bars: unit.bars,
      commandKeys: stageCommandKeys(unit),
      screen: null,
      scale: unit.scale,
      height: stageVisibleHeight(unit),
      labelLift: unit.labelLift,
      hitWidth: HIT_MAX_WIDTH,
    }));
  }

  /**
   * 渲染层实际使用的战场快照 = 实时投影 + 收尾保留窗
   *
   * 镜像模式**原样返回**镜像快照，不参与保留：那份数据来自 mirrorStore，敌方消失是
   * 房主权威引擎的结果，本机无权替它把战场留 1.1 秒（而且本机 `combatResult` 在联机
   * 战斗期间根本不在打这场）。
   *
   * 用普通变量而不是 computed：保留窗的到期只随帧钟推进，放进 computed 就得把帧钟
   * 做成 ref，白白让快照每帧失效重算。`endHoldState`（保留窗 + 闩锁）跟着它一起放在
   * 这层闭包里，本函数是 `baseViews()` 与 `onLoop` 共用的唯一入口，因此同帧调两次也
   * 只是把同一份状态原样回传，不会重复开窗。
   */
  function stageForRender(): CombatStageSnapshot | null {
    if (options.netSource?.()) return snapshot.value;
    const live = localSnapshot.value;
    endHoldState = planStageEndHold(
      lastLiveStage,
      live,
      combatStore.isInCombat,
      combatStore.combatResult,
      elapsedTotal,
      endHoldState,
    );
    if (hasEnemyUnits(live)) lastLiveStage = live;
    return endHoldState.hold ? endHoldState.hold.snapshot : live;
  }

  function baseViews(): StageUnitView[] {
    const stage = stageForRender();
    return stage ? viewsOf(planStageUnits(stage)) : [];
  }

  /** 指令键 → 特效锚点索引（一个单位的所有别名键都指向同一个锚点） */
  function anchorIndex(list: StageUnitView[]): Map<string, StageAnchor> {
    const index = new Map<string, StageAnchor>();
    for (const view of list) {
      // 锚点高度用**可见身高**：矮怪被舞台放大后，特效得跟着放大后的手 / 胸口，
      // 否则火球从蜘蛛原始高度的头顶飞过去（打空）
      const anchor: StageAnchor = {
        x: view.position[0],
        y: 0,
        z: view.position[2],
        height: view.height,
      };
      for (const key of view.commandKeys) {
        if (!index.has(key)) index.set(key, anchor);
      }
    }
    return index;
  }

  /** 把一批指令变成舞台特效（起点取出手方、终点取对面受击方，见 `planStageEffects`） */
  function spawnEffects(commands: readonly AnimCommand[], list: StageUnitView[]): void {
    if (!commands.length || !list.length) return;
    const index = anchorIndex(list);
    const planned = planStageEffects(
      commands.map(command => ({
        targetId: command.targetId,
        action: command.action,
        payload: command.payload
          ? { damageType: command.payload.damageType, amount: command.payload.amount }
          : undefined,
      })),
      targetId => index.get(targetId) ?? null,
      () => (effectSeq += 1),
    );
    for (const effect of planned) {
      effectItems.push({ effect, handle: createCombatEffect(effect) });
    }
    // 事件风暴保险：超出上限先回收最老的一件
    while (effectItems.length > MAX_EFFECTS) {
      effectItems.shift()?.handle.dispose();
    }
  }

  /** 推进并回收特效（顿帧期间也不冻结特效，否则法术会僵在半空） */
  function tickEffects(dt: number): void {
    if (!effectItems.length) return;
    for (let i = effectItems.length - 1; i >= 0; i -= 1) {
      const item = effectItems[i];
      if (!item) continue;
      item.effect.elapsed += dt;
      if (!(item.effect.elapsed < item.effect.duration)) {
        item.handle.dispose();
        effectItems.splice(i, 1);
        continue;
      }
      applyCombatEffect(item.handle, item.effect);
    }
    effectNodes.value = effectItems.map(item => item.handle.group);
  }

  // 战斗状态变化时重建站位（先攻序、血量、召唤物增减都走这里）
  watch(
    () => [
      combatStore.state,
      combatStore.enemies,
      combatStore.initiativeOrder,
      combatStore.currentInitiativeIndex,
      combatStore.activePet,
      combatStore.partyUnits,
      // 联机模式：镜像的快照引用（宿主以 computed 给，稳定引用，不会每轮都判定为变化）
      options.netSource?.(),
    ],
    () => {
      views.value = baseViews();
    },
    { immediate: true },
  );

  /** 把导演指令派发到对应单位的动画状态，并据此生成三维特效 */
  function consumeCommands(list: StageUnitView[]): void {
    const commands = director.next();
    if (!commands.length) return;
    // 特效先按"出手 + 受击成对"的整批指令规划，单独派发就找不到飞行物的对侧终点
    spawnEffects(commands, list);
    for (const command of commands) {
      // 胜负指令不再在这里另开一条 DOM 横幅：战斗结果文案由 CombatPopup 既有的
      // .result-overlay 结算面板单一来源承担（真机实测本层横幅从未显示），
      // 指令本身照常进入 playing，留给舞台做胜利/败北动作
      if (command.action === 'hit_stop') {
        stopLeft = command.duration;
        continue;
      }
      if (command.action === 'shake_camera') {
        shakeLeft = command.duration;
        continue;
      }
      const float = floaterOfPayload(command.payload);
      if (float) floaters.set(command.targetId, { ...float, left: FLOATER_MS });
      playing.set(`${command.targetId}|${command.channel}`, { command, elapsed: 0 });
    }
  }

  /** 计算某单位在当前动画下的位移（沿模型朝向轴） */
  function offsetOf(view: StageUnitView): [number, number] {
    let forward = 0;
    let lateral = 0;
    for (const slot of playing.values()) {
      if (!view.commandKeys.includes(slot.command.targetId)) continue;
      const t = Math.min(1, slot.elapsed / Math.max(1, slot.command.duration));
      // 前冲用正弦半波（出去再回来），受击用衰减抖动
      const wave = slot.command.action === 'hurt' || slot.command.action === 'crit_react'
        ? Math.sin(t * Math.PI * 4) * (1 - t) * SHAKE_DISTANCE
        : Math.sin(t * Math.PI) * LUNGE_DISTANCE;
      if (slot.command.channel === 'act') forward += wave;
      else lateral += wave;
    }
    // rotationY = ±π/2 时模型分别朝 +X / -X
    const dirX = Math.sin(view.rotationY);
    const dirZ = Math.cos(view.rotationY);
    return [dirX * forward + dirZ * lateral, dirZ * forward - dirX * lateral];
  }

  /** 取该单位当前应显示的飘字（按指令键别名集合匹配） */
  function pickFloat(view: StageUnitView): StageUnitView['float'] {
    for (const key of view.commandKeys) {
      const float = floaters.get(key);
      if (float) return { text: float.text, tone: float.tone };
    }
    return null;
  }

  const projected = new THREE.Vector3();

  function onLoop(deltaSeconds: number, width: number, height: number): void {
    const dt = deltaToMs(deltaSeconds);
    const stage = stageForRender();
    const units = stage ? planStageUnits(stage) : [];
    const frame = viewsOf(units);
    consumeCommands(frame);

    // 倒地进度按帧推进：`alive === false` 从 0 推到 1，存活回到 0。
    // 有了上面的保留窗，死亡单位才会继续留在 `frame` 里被这一帧帧推进 ——
    // 这正是清单 3.10「先播倒地再消失」在单机路径上此前根本没有的播放窗口。
    const frameKeys = new Set<string>();
    for (const view of frame) {
      frameKeys.add(view.unitId);
      fallProgress.set(view.unitId, advanceFallProgress(fallProgress.get(view.unitId) ?? 0, view.alive, dt));
    }
    for (const key of [...fallProgress.keys()]) {
      if (!frameKeys.has(key)) fallProgress.delete(key);
    }

    if (stopLeft > 0) {
      // 顿帧：冻结动画推进但继续渲染，做出"卡一帧"的打击感
      stopLeft -= dt;
    } else {
      for (const [key, slot] of playing) {
        slot.elapsed += dt;
        if (slot.elapsed >= slot.command.duration) {
          director.complete(slot.command);
          playing.delete(key);
        }
      }
    }

    for (const [key, float] of floaters) {
      float.left -= dt;
      if (float.left <= 0) floaters.delete(key);
    }

    if (width > 0 && height > 0) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }

    // 取景按当前全场单位反解：单位增减 / 站位摊开时自动拉远拉近，人物不再固定小成一撮
    const framing = planStageFraming(units, camera.fov, camera.aspect);
    const shake = shakeLeft > 0 ? (Math.random() - 0.5) * CAMERA_SHAKE : 0;
    if (shakeLeft > 0) shakeLeft -= dt;
    camera.position.set(framing.position[0] + shake, framing.position[1] + shake, framing.position[2]);
    camera.lookAt(framing.lookAt[0], framing.lookAt[1], framing.lookAt[2]);

    tickEffects(dt);

    const laid = frame.map(view => {
      const [dx, dz] = offsetOf(view);
      const x = view.position[0] + dx;
      const z = view.position[2] + dz;
      // 待机呼吸：让静止的模型也有微起伏，避免"纸片立牌"感（按单位键错相位）
      const idle = Math.sin(elapsedTotal / 420 + view.unitId.length) * 0.02;
      // 倒地：绕 X 轴倒下 + 沿 Y 下沉 + 轻微缩小（不用材质透明度，理由见 `fallTransform`）
      const fall = fallTransform(fallProgress.get(view.unitId) ?? 0);
      const y = idle + fall.sink;
      // 投影点取放大后的头顶：矮怪放大到 MIN_VISIBLE_HEIGHT，标签要跟着抬到放大后的头顶
      projected.set(x, view.height * 1.05 + y, z).project(camera);
      const host = hostRef.value;
      const screen = host && Number.isFinite(projected.x)
        ? {
            x: (projected.x * 0.5 + 0.5) * host.clientWidth,
            y: (-projected.y * 0.5 + 0.5) * host.clientHeight,
          }
        : null;
      return {
        ...view,
        position: [x, y, z] as [number, number, number],
        rotationX: fall.rotationX,
        scale: view.scale * fall.scale,
        screen,
        float: pickFloat(view),
      };
    });

    const stageHost = hostRef.value;
    const stageWidth = stageHost?.clientWidth ?? 0;
    const stageHeight = stageHost?.clientHeight ?? 0;
    const compact = shouldCompactLabels(stageWidth);
    if (compact !== compactLabels.value) compactLabels.value = compact;

    // 热区宽度按**同帧**屏幕横向间距收紧：三敌挤在 48px 间距时固定 96px 宽的热区会
    // 大面积互相压住，点中间那个命中的却是压在上面的邻居
    const widths = planHitWidths(laid.map(view => view.screen?.x ?? Number.NaN));
    // 头顶标签的垂直错位也按**同帧**屏幕位置定档（宽屏同高、窄屏多档，见 `planLabelLifts`）
    const lifts = planLabelLifts(
      laid.map(view => ({
        x: view.screen?.x ?? Number.NaN,
        headY: view.screen?.y ?? Number.NaN,
        width: estimateLabelWidth(view.label, view.bars, compact),
      })),
      stageHeight,
    );
    views.value = laid.map((view, index) => ({
      ...view,
      hitWidth: widths[index] ?? HIT_MAX_WIDTH,
      labelLift: lifts[index] ?? 0,
    }));
    if (stageWidth > 0 && stageHeight > 0 && !ready.value) ready.value = true;

    elapsedTotal += dt;
  }

  onScopeDispose(() => {
    playing.clear();
    floaters.clear();
    fallProgress.clear();
    endHoldState = idleStageEndHoldState();
    lastLiveStage = null;
    while (effectItems.length) effectItems.pop()?.handle.dispose();
    effectNodes.value = [];
    director.reset();
    camera.dispose();
  });

  return {
    preset,
    camera,
    views,
    stageProps,
    hostRef,
    ready,
    compactLabels,
    onLoop,
    stageBanner: director.stageBanner,
    effectNodes,
  };
}
