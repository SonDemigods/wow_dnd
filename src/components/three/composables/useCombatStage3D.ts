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

import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';
import * as THREE from 'three';
import { useCombatStore } from '@/modules/combat';
import { useCharacterStore } from '@/modules/character';
import { useGameStore } from '@/modules/game';
import { planStageUnits, stageCameraTarget, stageCommandKeys, type CombatStageSnapshot, type StageUnit } from './useCombatStage';
import { useEventAnimDirector, type AnimCommand } from './useEventAnimDirector';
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
  /** 是否可点选（存活的敌方单位） */
  selectable: boolean;
  /** 飘字（伤害 / 治疗 / 闪避 / 免疫），无则 null */
  float: { text: string; tone: 'damage' | 'heal' | 'crit' | 'miss' | 'info' } | null;
  /** 可接收的动画指令键（由单位键 / 阵营 / 名字推导，见 `stageCommandKeys`） */
  commandKeys: string[];
  /** 屏幕投影位置（血条 / 名字标签用），未投影时为 null */
  screen: { x: number; y: number } | null;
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
}

/** 容器 ref（避免从 vue 再拉一个 Ref 类型别名） */
export type RefLike = { value: HTMLDivElement | null };

/** 舞台装配入参（由宿主面板注入，保持本层不直连战斗面板） */
export interface CombatStage3DOptions {
  /** 当前攻击目标 id（决定哪个敌方单位描金边），由宿主提供 */
  targetEnemyId?: () => string | null | undefined;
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
 * 相机站位：放在 **+Z** 侧看向原点 —— 此时世界 +X 落在屏幕右侧，
 * `ALLY_X = -3.4` 才真的显示在左、`ENEMY_X = +3.4` 在右（真机验收第一轮放在 -Z 侧，
 * 左右整体反了）。模型朝向由 `FACING_RIGHT/LEFT` 绕 Y 决定，与相机在哪侧无关，
 * 翻相机不影响"我方朝右、敌方朝左"的对峙关系。
 */
const STAGE_CAMERA_Z = 11.5;
const STAGE_CAMERA_Y = 4.6;

/** 每类动作的位移幅度（世界单位）：出手前冲、受击后仰 */
const LUNGE_DISTANCE = 0.9;
const SHAKE_DISTANCE = 0.28;

/** 装配 3D 战斗舞台 */
export function useCombatStage3D(options: CombatStage3DOptions = {}): CombatStage3DHandle {
  const combatStore = useCombatStore();
  const characterStore = useCharacterStore();
  const gameStore = useGameStore();
  const director = useEventAnimDirector();

  const hostRef = ref<HTMLDivElement | null>(null);
  const preset = computed(() => qualityPreset(gameStore.gameSettings?.renderQuality));
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 120);
  const views = shallowRef<StageUnitView[]>([]);

  /** 本机战斗 → 舞台快照（联机镜像走同一形状的另一个适配器） */
  const snapshot = computed<CombatStageSnapshot>(() => {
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

  /** 动画状态：单位键 → 当前动作与剩余时间 */
  const playing = new Map<string, { command: AnimCommand; elapsed: number }>();
  /** 飘字：指令目标键 → 剩余时长（到期即消失） */
  const floaters = new Map<string, { text: string; tone: 'damage' | 'heal' | 'crit' | 'miss' | 'info'; left: number }>();
  /** 舞台级特效（震屏 / 顿帧）剩余时间 */
  let shakeLeft = 0;
  let stopLeft = 0;
  /** 舞台累计时长（驱动待机呼吸，避免所有模型同相位） */
  let elapsedTotal = 0;

  function baseViews(): StageUnitView[] {
    const targetId = options.targetEnemyId?.() ?? null;
    return planStageUnits(snapshot.value).map((unit: StageUnit) => ({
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
      selectable: unit.side === 'enemy' && unit.alive,
      float: null,
      commandKeys: stageCommandKeys(unit),
      screen: null,
    }));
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
    ],
    () => {
      views.value = baseViews();
    },
    { immediate: true },
  );

  /** 把导演指令派发到对应单位的动画状态 */
  function consumeCommands(): void {
    for (const command of director.next()) {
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
    consumeCommands();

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

    const current = baseViews();
    const target = stageCameraTarget(planStageUnits(snapshot.value));
    const shake = shakeLeft > 0 ? (Math.random() - 0.5) * 0.22 : 0;
    if (shakeLeft > 0) shakeLeft -= dt;
    camera.position.set(target[0] + shake, STAGE_CAMERA_Y + shake, STAGE_CAMERA_Z);
    camera.lookAt(target[0], target[1], target[2]);

    views.value = current.map(view => {
      const [dx, dz] = offsetOf(view);
      const x = view.position[0] + dx;
      const z = view.position[2] + dz;
      // 待机呼吸：让静止的模型也有微起伏，避免"纸片立牌"感（按单位键错相位）
      const idle = Math.sin(elapsedTotal / 420 + view.unitId.length) * 0.02;
      projected.set(x, view.entry.recipe.height * 1.05 + idle, z).project(camera);
      const host = hostRef.value;
      const screen = host && Number.isFinite(projected.x)
        ? {
            x: (projected.x * 0.5 + 0.5) * host.clientWidth,
            y: (-projected.y * 0.5 + 0.5) * host.clientHeight,
          }
        : null;
      return { ...view, position: [x, idle, z] as [number, number, number], screen, float: pickFloat(view) };
    });

    elapsedTotal += dt;
  }

  onScopeDispose(() => {
    playing.clear();
    floaters.clear();
    director.reset();
    camera.dispose();
  });

  return {
    preset,
    camera,
    views,
    hostRef,
    onLoop,
    stageBanner: director.stageBanner,
  };
}
