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
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let pinchStart = 0;

    const onPointerDown = (event: PointerEvent): void => {
      // 浮层（弹窗按钮等）起手不当作转视角手势，也不捕获指针 —— 见 `isOverlayTarget`
      if (isOverlayTarget(event.target)) return;
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      element.setPointerCapture?.(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      pose.value = event.shiftKey || event.buttons === 2 ? panBy(pose.value, dx, dy) : orbitBy(pose.value, dx, dy);
      desired.value = null;
    };
    const onPointerUp = (event: PointerEvent): void => {
      dragging = false;
      element.releasePointerCapture?.(event.pointerId);
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      pose.value = stepZoom(pose.value, event.deltaY);
    };
    const onTouchStart = (event: TouchEvent): void => {
      if (event.touches.length === 2) {
        pinchStart = touchDistance(event.touches);
      }
    };
    const onTouchMove = (event: TouchEvent): void => {
      if (event.touches.length !== 2 || !pinchStart) return;
      const now = touchDistance(event.touches);
      if (Math.abs(now - pinchStart) < 8) return;
      pose.value = stepZoom(pose.value, pinchStart - now);
      pinchStart = now;
    };
    const onContextMenu = (event: MouseEvent): void => event.preventDefault();

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointermove', onPointerMove);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerUp);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('touchstart', onTouchStart, { passive: true });
    element.addEventListener('touchmove', onTouchMove, { passive: true });
    element.addEventListener('contextmenu', onContextMenu);

    detach = () => {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('touchstart', onTouchStart);
      element.removeEventListener('touchmove', onTouchMove);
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

/** 两指间距（双指缩放用） */
function touchDistance(touches: TouchList): number {
  const a = touches[0];
  const b = touches[1];
  if (!a || !b) return 0;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}
