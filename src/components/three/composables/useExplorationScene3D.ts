/**
 * @fileoverview 3D 探索场景装配层
 * @description 3D 化改造 D1：把 Store 投影、实例场、相机与拾取粘合成 `ExplorationScene3D.vue`
 *   模板需要的东西。组件本身只留模板与一行装配调用，逻辑全部收敛在这里（对齐项目
 *   "组件逻辑超 50 行抽 composable"的规范）。
 *
 *   渲染层只读：本文件 import Store 读投影、只把点击意图转交给 `useExplorationMove`，
 *   不自己写任何业务状态，也不新增 EventBus 事件。唯一的 Store 写入是经由
 *   `useExplorationSession` 触发 `enterArea` 生成网格 —— 与 2D 档走同一个入口，
 *   避免"3D 档没人初始化，场景恒为空网格"（详见该组合式的 fileoverview）。
 * @module components/three/composables/useExplorationScene3D
 */

import { computed, onMounted, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import * as THREE from 'three';
import { useExplorationStore, type ExplorationCell } from '@/modules/exploration';
import { useCharacterStore } from '@/modules/character';
import { useGameStore } from '@/modules/game';
import { useExplorationMove } from '@/composables/useExplorationMove';
import { useExplorationSession } from '@/composables/useExplorationSession';
import { resolveEnvironmentByArea, qualityPreset, decorCellHit, type QualityPreset, type SceneEnvironment } from '../registry/stylePresets';
import { resolveCharacterModel, resolveModel } from '../registry/ModelRegistry';
import { buildInstanceFields, planScene, screenToNdc, tileAtInstanceId, gridToWorld, type ScenePlan, type TilePlan } from './useExplorationScene';
import { createSceneStatics, disposeSceneStatics, pickInstanceId, type SceneStaticObjects } from '../primitives/sceneObjects';
import { detectCoarsePointer, poseToEye, isOverlayTarget, sceneHint, useSceneCamera } from './useSceneCamera';
import { deltaToMs } from '../loopDelta';
import type { ModelEntry } from '../registry/model-types';

/** 场景内一件可挂模型的道具 */
export interface ScenePropItem {
  /** v-for 稳定键 */
  key: string;
  entry: ModelEntry;
  x: number;
  z: number;
  rotationY: number;
  /** 主题装饰层道具（贴地氛围件）：不参与投影，否则发光裂缝会在自己脚下甩一道黑影 */
  decor?: boolean;
}

/** 装配结果（模板直接消费） */
export interface ExplorationScene3DHandle {
  /** 场景环境（背景 / 雾 / 灯光 / 地面色） */
  env: ComputedRef<SceneEnvironment>;
  /** 画质档 */
  preset: ComputedRef<QualityPreset>;
  /** 交给 TresCanvas 的相机实例 */
  camera: THREE.PerspectiveCamera;
  /** 实例场（网格状态变化时重建） */
  statics: ShallowRef<SceneStaticObjects | null>;
  /** 道具模型清单 */
  propItems: ComputedRef<ScenePropItem[]>;
  /** 玩家棋子模型 */
  playerEntry: ComputedRef<ModelEntry | null>;
  /** 玩家棋子坐标 */
  playerWorld: ComputedRef<[number, number]>;
  /** 探索进度百分比 */
  progress: ComputedRef<number>;
  /** 绑定手势的容器（由模板的回调 ref 写入） */
  hostRef: Ref<HTMLDivElement | null>;
  /** 场景操作提示（按触控 / 鼠标设备换词，D4 移动端） */
  hint: ComputedRef<string>;
  /** 首帧是否已渲染（容器淡入用，D4 加载过渡） */
  ready: Ref<boolean>;
  /**
   * 每帧推进相机
   * @param deltaSeconds 帧间隔**秒**（TresCanvas `@loop` 的 delta，来自 THREE.Timer/Clock）
   * @param width 画布宽度（TresCanvas `@loop` 的 sizes.width）
   * @param height 画布高度
   */
  onLoop: (deltaSeconds: number, width: number, height: number) => void;
  /** 是否已完成全部揭示 */
  complete: ComputedRef<boolean>;
  /** 是否展示区域切换覆盖确认弹窗（与 2D 档同一套 P15-601 语义） */
  showAreaSwitchConfirm: ComputedRef<boolean>;
  /** 用户确认放弃未完成进度后执行区域切换 */
  confirmAreaSwitch: () => Promise<void>;
  /** 取消区域切换（回退地图侧当前区域） */
  cancelAreaSwitch: () => void;
}

/** 拾取判定用的拖拽阈值（像素）：超过它视为转视角而不是点格子 */
const PICK_DRAG_THRESHOLD = 6;

/** 装配 3D 探索场景 */
export function useExplorationScene3D(): ExplorationScene3DHandle {
  const explorationStore = useExplorationStore();
  const characterStore = useCharacterStore();
  const gameStore = useGameStore();
  const explorationMove = useExplorationMove();
  /**
   * 3D 化改造 D1：网格由共用会话生成
   *
   * 3D 档不挂载 ExplorationView，而"载入进度 + 按当前区域 enterArea 生成网格"原先只写在
   * 它的 onMounted 里 —— 不在这里 start()，Store 的 grid 恒为空，四类实例场 count 全 0，
   * 画面只剩玩家棋子与一片空地（实测：亮像素 0.35%）。
   */
  const session = useExplorationSession();
  onMounted(() => {
    void session.start();
  });

  const hostRef = ref<HTMLDivElement | null>(null);
  const statics = shallowRef<SceneStaticObjects | null>(null);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 220);
  const controls = useSceneCamera();
  /** 首帧是否已渲染（容器淡入用） */
  const ready = ref(false);
  /** 操作提示（一次判定，触控档换手指词；D4 移动端） */
  const hint = computed(() =>
    sceneHint(
      detectCoarsePointer(
        // 必须 bind(window)：裸调 matchMedia 在浏览器里是 Illegal Invocation，
        // 会被 detectCoarsePointer 的 try/catch 吞掉，触控档永远探测不出来
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia.bind(window)
          : undefined,
        typeof navigator !== 'undefined' ? navigator.maxTouchPoints : undefined,
      ),
    ),
  );

  const env = computed(() => resolveEnvironmentByArea(explorationStore.currentAreaId));
  const preset = computed(() => qualityPreset(gameStore.gameSettings?.renderQuality));

  const plan = shallowRef<ScenePlan>({ tiles: [], player: null, complete: false });
  /** 地面实例序号 → 格子（射线拾取的回映射表，与地面场严格同序） */
  const groundTiles = shallowRef<TilePlan[]>([]);

  function rebuild(): void {
    const grid = explorationStore.state.grid as ExplorationCell[][];
    plan.value = planScene(grid, explorationStore.playerPosition, preset.value.maxVisibleTiles, explorationStore.bossSealBroken);
    const fields = buildInstanceFields(plan.value);
    groundTiles.value = fields.groundTiles;
    disposeSceneStatics(statics.value);
    statics.value = createSceneStatics({
      ...fields,
      surfaceColor: env.value.surfaceColor,
      fogTileColor: env.value.fogTileColor,
      wallColor: env.value.wallColor,
      tileAlbedoGain: env.value.tileAlbedoGain,
      shadows: preset.value.shadows,
    });
  }

  watch(
    () => [
      explorationStore.currentAreaId,
      explorationStore.state.grid,
      explorationStore.playerPosition.x,
      explorationStore.playerPosition.y,
      explorationStore.bossSealBroken,
      preset.value.maxVisibleTiles,
      env.value.surfaceColor,
    ],
    rebuild,
    { immediate: true, deep: false },
  );

  const propItems = computed<ScenePropItem[]>(() => {
    const items: ScenePropItem[] = [];
    if (!preset.value.decorations) return items;
    for (const tile of plan.value.tiles) {
      if (tile.visibility !== 'explored' || tile.cellType === 'empty') continue;
      const resolved = resolveModel('prop', tile.sealedBoss ? 'boss' : tile.cellType);
      if (resolved.entry.invisible) continue;
      const [wx, wz] = gridToWorld(tile.x, tile.y);
      items.push({
        key: `${tile.x},${tile.y}`,
        entry: resolved.entry,
        x: wx,
        z: wz,
        rotationY: ((tile.x * 7 + tile.y * 13) % 8) * (Math.PI / 4),
      });
    }
    // 主题装饰层：已揭示的空格上按主题铺贴地氛围道具（岩浆口等）。空格原本在画面里是
    // 一整片无特征的暗地面，是"画面平"的主要来源；装饰不可交互，不改变任何格子语义。
    const decorId = env.value.decorProp;
    if (decorId) {
      const decor = resolveModel('prop', decorId);
      const player = explorationStore.playerPosition;
      for (const tile of plan.value.tiles) {
        if (tile.visibility !== 'explored' || tile.cellType !== 'empty') continue;
        if (tile.sealedBoss) continue;
        // 玩家脚下不铺：贴地的发光裂缝压在棋子底下会被棋子整个遮住，只剩半截难看
        if (tile.x === player.x && tile.y === player.y) continue;
        if (!decorCellHit(tile.x, tile.y, env.value.decorDensity)) continue;
        const [wx, wz] = gridToWorld(tile.x, tile.y);
        items.push({
          key: `d${tile.x},${tile.y}`,
          entry: decor.entry,
          x: wx,
          z: wz,
          // 取与格子道具不同的系数，免得整片岩浆口朝向一致像铺了地砖
          rotationY: ((tile.x * 5 + tile.y * 11) % 8) * (Math.PI / 4),
          decor: true,
        });
      }
    }
    return items;
  });

  const playerEntry = computed<ModelEntry | null>(() => {
    const role = characterStore.getCharacterData();
    if (!role) return null;
    return resolveCharacterModel(role.raceId, role.classId, {}).body;
  });
  const playerWorld = computed<[number, number]>(() => {
    const p = explorationStore.playerPosition;
    return gridToWorld(p.x, p.y);
  });

  const progress = computed(() => {
    const grid = explorationStore.state.grid as ExplorationCell[][];
    let total = 0;
    let explored = 0;
    for (const row of grid) {
      for (const cell of row) {
        total++;
        if (cell.explored) explored++;
      }
    }
    return total ? Math.round((explored / total) * 100) : 0;
  });

  // 相机跟随玩家
  watch(
    () => `${explorationStore.playerPosition.x},${explorationStore.playerPosition.y}`,
    () => {
      const [wx, wz] = playerWorld.value;
      controls.followTo(wx, wz);
    },
    { immediate: true },
  );

  function onLoop(deltaSeconds: number, width: number, height: number): void {
    controls.tick(deltaToMs(deltaSeconds));
    if (width > 0 && height > 0) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      ready.value = true;
    }
    const pose = controls.pose.value;
    const [ex, ey, ez] = poseToEye(pose);
    camera.position.set(ex, ey, ez);
    camera.lookAt(pose.targetX, 0, pose.targetZ);
  }

  // 点击拾取：自己管射线，避免把交互语义压在第三方指针事件实现上
  const raycaster = new THREE.Raycaster();
  let downX = 0;
  let downY = 0;

  const onPointerDown = (event: PointerEvent): void => {
    downX = event.clientX;
    downY = event.clientY;
  };

  const onClick = (event: MouseEvent): void => {
    // 点弹窗按钮 / 表单等浮层时不做格子拾取，否则会顺带触发一次 moveTo
    if (isOverlayTarget(event.target)) return;
    if (Math.hypot(event.clientX - downX, event.clientY - downY) > PICK_DRAG_THRESHOLD) return;
    const element = hostRef.value;
    const field = statics.value?.ground ?? null;
    if (!element || !field) return;
    const ndc = screenToNdc(event.clientX, event.clientY, element.getBoundingClientRect());
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const instanceId = pickInstanceId(raycaster, field);
    const tile = tileAtInstanceId(groundTiles.value, instanceId ?? undefined);
    if (!tile) return;
    const cell = explorationStore.state.grid[tile.y]?.[tile.x];
    if (!cell) return;
    void explorationMove.moveTo(cell);
  };

  // 手势只在容器出现后绑定一次（模板 ref 在 setup 阶段还是 null，必须走 watch）
  watch(hostRef, element => {
    if (!element) return;
    controls.attach(element);
    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('click', onClick);
  });

  onScopeDispose(() => {
    disposeSceneStatics(statics.value);
    statics.value = null;
    const element = hostRef.value;
    if (element) {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('click', onClick);
    }
    camera.dispose();
  });

  return {
    env,
    preset,
    camera,
    statics,
    propItems,
    playerEntry,
    playerWorld,
    progress,
    hostRef,
    hint,
    ready,
    onLoop,
    complete: computed(() => plan.value.complete),
    showAreaSwitchConfirm: session.showAreaSwitchConfirm,
    confirmAreaSwitch: session.confirmAreaSwitch,
    cancelAreaSwitch: session.cancelAreaSwitch,
  };
}
