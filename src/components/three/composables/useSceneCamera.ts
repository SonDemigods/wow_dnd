/**
 * @fileoverview 3D 场景相机控制
 * @description 3D 化改造 D1：用极简的球坐标轨道相机替代第三方 OrbitControls，
 *   复刻原 2.5D 等距视角的观感（俯仰 30°~70°），并支持拖拽转视角、滚轮 / 双指缩放、
 *   跟随玩家平滑平移。
 *
 *   为什么不用 cientos 的 OrbitControls：本项目只需要"限制俯仰 + 缩放 + 跟随"三件事，
 *   自己实现是 30 行纯数学（可单测、可控阻尼、不受三方库版本节奏影响），
 *   而引入三方控制器要连带 its three-stdlib 依赖与 dpr 交互细节，收益不抵成本。
 *
 *   纯函数部分（`clampPose` / `poseToEye` / `orbitBy` / `stepZoom`）不碰 DOM，可直接单测。
 * @module components/three/composables/useSceneCamera
 */

import { onScopeDispose, ref, type Ref } from 'vue';

/** 相机位姿（球坐标：以 target 为球心，绕 Y 轴 yaw、绕水平轴 pitch） */
export interface CameraPose {
  /** 注视点世界 X */
  targetX: number;
  /** 注视点世界 Z */
  targetZ: number;
  /** 球半径（视距） */
  distance: number;
  /** 方位角（弧度） */
  yaw: number;
  /** 俯仰角（弧度，0 = 水平，π/2 = 正俯视） */
  pitch: number;
}

/** 相机限位（俯仰区间直接对应原等距视角的观感） */
export const CAMERA_LIMITS = {
  minPitch: (30 * Math.PI) / 180,
  maxPitch: (70 * Math.PI) / 180,
  minDistance: 7,
  maxDistance: 34,
  defaultDistance: 15,
  /** 单次滚轮的视距步进 */
  zoomStep: 1.6,
  /** 每像素拖拽对应的角度变化 */
  orbitPerPixel: 0.006,
} as const;

/** 缺省位姿（斜 3/4 视角，接近原 2:1 等距） */
export function defaultPose(targetX = 0, targetZ = 0): CameraPose {
  return {
    targetX,
    targetZ,
    distance: CAMERA_LIMITS.defaultDistance,
    yaw: Math.PI / 4,
    pitch: (Math.PI / 180) * 48,
  };
}

/** 夹取位姿到合法区间（非法数值回落到缺省，避免 NaN 把相机甩飞） */
export function clampPose(pose: CameraPose): CameraPose {
  const finite = (value: number, fallback: number): number => (Number.isFinite(value) ? value : fallback);
  return {
    targetX: finite(pose.targetX, 0),
    targetZ: finite(pose.targetZ, 0),
    distance: Math.min(CAMERA_LIMITS.maxDistance, Math.max(CAMERA_LIMITS.minDistance, finite(pose.distance, CAMERA_LIMITS.defaultDistance))),
    yaw: finite(pose.yaw, Math.PI / 4),
    pitch: Math.min(CAMERA_LIMITS.maxPitch, Math.max(CAMERA_LIMITS.minPitch, finite(pose.pitch, (Math.PI / 180) * 48))),
  };
}

/** 位姿 → 眼睛世界坐标（纯函数，y 向上） */
export function poseToEye(pose: CameraPose): [number, number, number] {
  const safe = clampPose(pose);
  const horizontal = safe.distance * Math.cos(safe.pitch);
  return [
    safe.targetX + horizontal * Math.sin(safe.yaw),
    safe.distance * Math.sin(safe.pitch),
    safe.targetZ + horizontal * Math.cos(safe.yaw),
  ];
}

/** 拖拽轨道（dx 转方位角、dy 转俯仰角） */
export function orbitBy(pose: CameraPose, dxPixels: number, dyPixels: number): CameraPose {
  return clampPose({
    ...pose,
    yaw: pose.yaw - dxPixels * CAMERA_LIMITS.orbitPerPixel,
    pitch: pose.pitch + dyPixels * CAMERA_LIMITS.orbitPerPixel,
  });
}

/** 滚轮 / 双指缩放（delta 为正 = 滚离屏幕 = 拉远） */
export function stepZoom(pose: CameraPose, wheelDelta: number): CameraPose {
  const factor = wheelDelta > 0 ? 1.12 : wheelDelta < 0 ? 0.89 : 1;
  return clampPose({ ...pose, distance: pose.distance * factor });
}

/** 平移注视点（右键 / 双指拖动） */
export function panBy(pose: CameraPose, dxPixels: number, dyPixels: number): CameraPose {
  // 平移量按视距比例缩放：拉得越远拖得越快，符合空间直觉
  const scale = (pose.distance / CAMERA_LIMITS.defaultDistance) * 0.02;
  const cos = Math.cos(pose.yaw);
  const sin = Math.sin(pose.yaw);
  return clampPose({
    ...pose,
    targetX: pose.targetX - (dxPixels * cos - dyPixels * sin) * scale,
    targetZ: pose.targetZ - (dxPixels * sin + dyPixels * cos) * scale,
  });
}

/* ---------------------------------------------------------------------------
 * 手势状态机（D4 移动端）
 *
 * 旧实现用一组**共享**的 `dragging / lastX / lastY` 跟踪拖拽，触控板上没问题，
 * 到手机上是两处硬伤：
 * 1. 双指缩放时两根手指的 `pointermove` 交替改写同一份 `lastX/lastY`，彼此污染，
 *    相机在缩放的同时被乱甩；
 * 2. 缩放走 `touchmove`、轨道走 `pointermove`，两套事件对同一次手势各算一遍。
 *
 * 现在全部收进 pointer 事件 + 按 `pointerId` 分别记录的活动指针表：单指轨道、
 * 双指「捏合缩放 + 中点平移」，判定逻辑是纯函数，可在 jsdom 下直接断言。
 * ------------------------------------------------------------------------- */

/** 双指缩放的死区（像素）：手指抖动在这个量级内不改视距，免得画面持续呼吸 */
export const TOUCH_ZOOM_DEADZONE = 8;

/** 一根活动指针 */
export interface GesturePointer {
  id: number;
  x: number;
  y: number;
}

/** 手势状态：按下的指针 + 上一帧的双指间距（0 = 尚未标定） */
export interface GestureState {
  pointers: GesturePointer[];
  pinchDistance: number;
}

/** 一次指针移动解出的手势增量 */
export interface GestureDelta {
  /** idle = 这次移动不该驱动相机（未跟踪的指针 / 三指及以上） */
  mode: 'idle' | 'orbit' | 'pinch';
  /** orbit：单指位移；pinch：双指中点位移（平移量） */
  dx: number;
  dy: number;
  /** 双指间距变化（正 = 张开 = 拉近），未过死区为 0 */
  pinchDelta: number;
}

const IDLE_DELTA: GestureDelta = { mode: 'idle', dx: 0, dy: 0, pinchDelta: 0 };

/** 空手势状态（绑定时与抬手后都用它） */
export function startGesture(): GestureState {
  return { pointers: [], pinchDistance: 0 };
}

/** 按下：登记指针；凑满两指就地标定间距，避免下一帧用陈旧值算出跳变 */
export function gestureDown(state: GestureState, id: number, x: number, y: number): GestureState {
  const pointers = state.pointers.filter(pointer => pointer.id !== id);
  pointers.push({ id, x, y });
  return { pointers, pinchDistance: distanceOf(pointers) };
}

/** 抬手：摘掉该指针并清空间距标定（下一轮双指重新起算） */
export function gestureUp(state: GestureState, id: number): GestureState {
  return { pointers: state.pointers.filter(pointer => pointer.id !== id), pinchDistance: 0 };
}

/**
 * 移动：更新指针位置并判出手势类型
 *
 * 单指 → orbit（由调用方按 shift / 右键决定转视角还是平移）；
 * 双指 → pinch（间距过死区才给缩放，中点位移始终给平移）；
 * 三指及以上 → idle，不驱动相机。
 */
export function gestureMove(
  state: GestureState,
  id: number,
  x: number,
  y: number,
): { state: GestureState; delta: GestureDelta } {
  const current = state.pointers.find(pointer => pointer.id === id);
  if (!current) return { state, delta: IDLE_DELTA };

  const pointers = state.pointers.map(pointer => (pointer.id === id ? { ...pointer, x, y } : pointer));
  if (pointers.length === 1) {
    return {
      state: { pointers, pinchDistance: 0 },
      delta: { mode: 'orbit', dx: x - current.x, dy: y - current.y, pinchDelta: 0 },
    };
  }
  if (pointers.length !== 2) return { state: { ...state, pointers }, delta: IDLE_DELTA };

  const [a, b] = pointers;
  const [prevA, prevB] = state.pointers;
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  const calibrated = state.pinchDistance > 0;
  const raw = calibrated ? distance - state.pinchDistance : 0;
  const applied = calibrated && Math.abs(raw) >= TOUCH_ZOOM_DEADZONE;
  return {
    state: { pointers, pinchDistance: calibrated ? (applied ? distance : state.pinchDistance) : distance },
    delta: {
      mode: 'pinch',
      dx: (a.x + b.x) / 2 - (prevA.x + prevB.x) / 2,
      dy: (a.y + b.y) / 2 - (prevA.y + prevB.y) / 2,
      pinchDelta: applied ? raw : 0,
    },
  };
}

/** 两指间距（不足两指记 0 = 未标定） */
function distanceOf(pointers: readonly GesturePointer[]): number {
  if (pointers.length !== 2) return 0;
  const [a, b] = pointers;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 触控为主设备的判定媒体查询 */
const COARSE_POINTER_QUERY = '(pointer: coarse)';

/**
 * 是否触控为主的设备（D4 移动端）
 *
 * 只用来决定操作提示文案这类纯表现分支，探测不到（无 DOM、jsdom、老浏览器）一律按
 * 鼠标档 —— 宁可提示词偏桌面，也不要在桌面上冒出"双指"这种说不通的话。
 */
export function detectCoarsePointer(
  matchMedia?: ((query: string) => { matches: boolean }) | undefined,
  maxTouchPoints?: number,
): boolean {
  if (typeof maxTouchPoints === 'number' && maxTouchPoints > 0) return true;
  if (typeof matchMedia !== 'function') return false;
  try {
    return matchMedia(COARSE_POINTER_QUERY).matches === true;
  } catch {
    return false;
  }
}

/** 桌面档操作提示 */
export const SCENE_HINT_POINTER = '拖拽转视角 · 滚轮缩放 · 右键平移 · 点击格子移动';
/** 触控档操作提示（与上面一句等价，只是把鼠标词换成手指词） */
export const SCENE_HINT_TOUCH = '单指拖拽转视角 · 双指捏合缩放 · 双指拖动平移 · 点击格子移动';

/** 按设备类型取场景操作提示（纯函数，供 HUD 用） */
export function sceneHint(coarsePointer: boolean): string {
  return coarsePointer ? SCENE_HINT_TOUCH : SCENE_HINT_POINTER;
}

/** 相机控制句柄 */
export interface SceneCameraHandle {
  /** 当前位姿（响应式） */
  pose: Ref<CameraPose>;
  /** 绑定指针 / 滚轮手势（返回解绑函数） */
  attach(element: HTMLElement): () => void;
  /** 平滑跟随到世界坐标（相机注视点缓动过去，不瞬移） */
  followTo: (x: number, z: number) => void;
  /** 每帧推进缓动（由渲染循环调用；无循环时可直接设 pose） */
  tick: (dtMs: number) => void;
}

/** 注视点缓动系数（每 16ms 收敛比例，0.18 ≈ 120ms 量级到位） */
const FOLLOW_LERP = 0.18;

/**
 * 自带点击语义的浮层：弹窗按钮、链接、表单控件，以及显式标了 `data-scene-ui` 的场景 UI
 *
 * 为什么手势要让开它们：`BasePopup` 不用 Teleport，确认弹窗就地渲染在手势容器
 * （`.exploration-scene-3d`）内部。一旦在按钮上起手并 `setPointerCapture`，按 Pointer
 * Events 规范，后续的 mouseup / **click** 会被重定向到捕获元素（容器），`<button>` 上的
 * `@click` 永远收不到 —— 实测表现为「确认/取消点了都没反应」。命中测试看起来完全正常
 * （`elementFromPoint` 就是那个按钮），所以只有从事件派发这一层拦才修得掉。
 */
const OVERLAY_SELECTOR = '.popup-overlay, button, a[href], input, select, textarea, [data-scene-ui]';

/** 判断指针事件的起点是否落在浮层（此时不该进入拖拽 / 不该捕获指针 / 不该做格子拾取） */
export function isOverlayTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(OVERLAY_SELECTOR) !== null;
}

/** 创建相机控制（DOM 手势 + 缓动状态） */
export function useSceneCamera(initial?: Partial<CameraPose>): SceneCameraHandle {
  const pose = ref<CameraPose>(clampPose({ ...defaultPose(), ...initial }));
  const desired = ref<{ x: number; z: number } | null>(null);
  let detach: (() => void) | null = null;

  function attach(element: HTMLElement): () => void {
    let gesture = startGesture();

    const onPointerDown = (event: PointerEvent): void => {
      // 浮层（弹窗按钮等）起手不当作转视角手势，也不捕获指针 —— 见 `isOverlayTarget`
      if (isOverlayTarget(event.target)) return;
      gesture = gestureDown(gesture, event.pointerId, event.clientX, event.clientY);
      element.setPointerCapture?.(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent): void => {
      const next = gestureMove(gesture, event.pointerId, event.clientX, event.clientY);
      gesture = next.state;
      const delta = next.delta;
      if (delta.mode === 'orbit') {
        pose.value = event.shiftKey || event.buttons === 2
          ? panBy(pose.value, delta.dx, delta.dy)
          : orbitBy(pose.value, delta.dx, delta.dy);
      } else if (delta.mode === 'pinch') {
        // 张开 = 距离变大 = 拉近，stepZoom 的正负号按滚轮定义，这里取反
        if (delta.pinchDelta !== 0) pose.value = stepZoom(pose.value, -delta.pinchDelta);
        if (delta.dx !== 0 || delta.dy !== 0) pose.value = panBy(pose.value, delta.dx, delta.dy);
      } else {
        return;
      }
      desired.value = null;
    };
    const onPointerUp = (event: PointerEvent): void => {
      gesture = gestureUp(gesture, event.pointerId);
      element.releasePointerCapture?.(event.pointerId);
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      pose.value = stepZoom(pose.value, event.deltaY);
    };
    const onContextMenu = (event: MouseEvent): void => event.preventDefault();

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointermove', onPointerMove);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerUp);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('contextmenu', onContextMenu);

    detach = () => {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('contextmenu', onContextMenu);
    };
    return detach;
  }

  function followTo(x: number, z: number): void {
    desired.value = { x, z };
  }

  function tick(dtMs: number): void {
    const goal = desired.value;
    if (!goal) return;
    const rate = 1 - Math.pow(1 - FOLLOW_LERP, Math.max(1, dtMs / 16));
    const nextX = pose.value.targetX + (goal.x - pose.value.targetX) * rate;
    const nextZ = pose.value.targetZ + (goal.z - pose.value.targetZ) * rate;
    pose.value = clampPose({ ...pose.value, targetX: nextX, targetZ: nextZ });
    if (Math.abs(goal.x - nextX) < 0.01 && Math.abs(goal.z - nextZ) < 0.01) desired.value = null;
  }

  onScopeDispose(() => {
    detach?.();
    detach = null;
    desired.value = null;
  });

  return { pose, attach, followTo, tick };
}
