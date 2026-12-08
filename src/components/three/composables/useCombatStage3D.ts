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
import { useCombatStore } from '@/modules/combat';
import { useCharacterStore } from '@/modules/character';
import { useGameStore } from '@/modules/game';
import { ResourceSystemFactory, RESOURCE_TYPE_NAMES, getResourceTypeName } from '@/modules/combat/resources';
import {
  planStageUnits,
  planStageFraming,
  planHitWidths,
  planLabelLifts,
  estimateLabelWidth,
  shouldCompactLabels,
  HIT_MAX_WIDTH,
  stageCommandKeys,
  stageVisibleHeight,
  type CombatStageSnapshot,
  type StageBar,
  type StageResource,
  type StageUnit,
} from './useCombatStage';
import { netStageSnapshot, type NetStageSource } from './netStageSnapshot';
import { useEventAnimDirector, type AnimCommand } from './useEventAnimDirector';
import { planStageEffects, type StageAnchor, type StageEffect } from './stageEffects';
import { createCombatEffect, applyCombatEffect, type CombatEffectHandle } from '../primitives/combatEffects';
import { qualityPreset, type QualityPreset } from '../registry/stylePresets';
import { deltaToMs } from '../loopDelta';
import type { ModelEntry } from '../registry/model-types';

/** 舞台上的一件挂模型单位 */
export interface StageUnitView {
  /** 单位键 */
  unitId: string;
  entry: ModelEntry;
  /** 世界坐标（含动画位移） */
  position: [number, number, number];
  rotationY: number;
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

/** 舞台装配句柄 */
export interface CombatStage3DHandle {
  /** 画质档 */
  preset: ComputedRef<QualityPreset>;
  /** 交给 TresCanvas 的相机 */
  camera: THREE.PerspectiveCamera;
  /** 舞台单位（模板消费） */
  views: ShallowRef<StageUnitView[]>;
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

/** 装配 3D 战斗舞台 */
export function useCombatStage3D(options: CombatStage3DOptions = {}): CombatStage3DHandle {
  const combatStore = useCombatStore();
  const characterStore = useCharacterStore();
  const gameStore = useGameStore();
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
      position: [unit.position[0], unit.position[1], unit.position[2]],
      rotationY: unit.facing,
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

  function baseViews(): StageUnitView[] {
    const stage = snapshot.value;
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
    const stage = snapshot.value;
    const units = stage ? planStageUnits(stage) : [];
    const frame = viewsOf(units);
    consumeCommands(frame);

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
      // 投影点取放大后的头顶：矮怪放大到 MIN_VISIBLE_HEIGHT，标签要跟着抬到放大后的头顶
      projected.set(x, view.height * 1.05 + idle, z).project(camera);
      const host = hostRef.value;
      const screen = host && Number.isFinite(projected.x)
        ? {
            x: (projected.x * 0.5 + 0.5) * host.clientWidth,
            y: (-projected.y * 0.5 + 0.5) * host.clientHeight,
          }
        : null;
      return { ...view, position: [x, idle, z] as [number, number, number], screen, float: pickFloat(view) };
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
    while (effectItems.length) effectItems.pop()?.handle.dispose();
    effectNodes.value = [];
    director.reset();
    camera.dispose();
  });

  return {
    preset,
    camera,
    views,
    hostRef,
    ready,
    compactLabels,
    onLoop,
    stageBanner: director.stageBanner,
    effectNodes,
  };
}
