/**
 * @fileoverview 场景相机手势的 DOM 接线与跟随缓动（验收清单 2.7 / 2.9 / 5.3）
 * @description 相机位姿数学与触控手势状态机的**纯函数侧**已在
 *   `test/components/three/composables/useSceneProjection.test.ts` 里钉死（俯仰限位、
 *   轨道 / 缩放 / 平移算子、单指轨道 / 双指标定 / 死区 / 三指 idle、`isOverlayTarget`
 *   的判定表）。那些测试证明"判定函数是对的"，但**真机上坏掉的从来不是判定函数**，
 *   而是它和 DOM 之间的那段接线：监听没挂上、浮层起手仍然 `setPointerCapture` 把按钮的
 *   click 吃掉、双指缩放同时把视角甩出去、解绑没解干净。这些只有真的派发事件才测得出来，
 *   所以本文件只补既有测试没碰的两段：
 *
 *   1. **attach 接线**（2.7 / 5.3）：真实派发 pointer / wheel / contextmenu 后位姿确实按
 *      预期变化；Shift 与右键拖拽走平移不改视角；双指缩放**不许动四元数**（"不打架"的
 *      硬判据）；第三指落下后位姿整体冻结；
 *   2. **浮层让路**（2.9）：在按钮上起手既不进拖拽也**不调用 `setPointerCapture`** ——
 *      既有测试只验证了 `isOverlayTarget` 认得出按钮，没验证 attach 真的据此跳过捕获；
 *   3. **解绑干净**：`detach()` 与 `effectScope.stop()` 之后事件不再影响位姿（不泄漏监听）；
 *   4. **跟随缓动**：`followTo` + `tick` 收敛、到位自动收手、长帧步长收敛更快。
 *
 *   仍然要人工做的部分（清单保留人工项）：真手指压下去的手感（跟不跟手、有无粘滞），
 *   以及真实触摸屏上 `pointer: coarse` 与 `maxTouchPoints` 的取值是否符合预期。
 * @test components/three/useSceneCameraDom
 */

import { describe, it, expect, vi } from 'vitest';
import { effectScope } from 'vue';
import { CAMERA_LIMITS, useSceneCamera } from '@/components/three/composables/useSceneCamera';

/** jsdom 没有 PointerEvent 构造器，用 Event + 显式字段模拟（处理函数只读这些字段） */
type PointerInit = {
  pointerId: number;
  clientX: number;
  clientY: number;
  shiftKey?: boolean;
  buttons?: number;
};

function firePointer(
  node: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: PointerInit,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerType: 'touch', isPrimary: init.pointerId === 1, button: 0, buttons: 1 }, init);
  node.dispatchEvent(event);
  return event;
}

function fireWheel(node: EventTarget, deltaY: number): Event {
  const event = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(event, { deltaY });
  node.dispatchEvent(event);
  return event;
}

/** 建一个带确认按钮的容器（复现 BasePopup 无 Teleport、就地渲染在手势容器内部的情形） */
function mount(): {
  host: HTMLDivElement;
  button: HTMLButtonElement;
  capture: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
} {
  const host = document.createElement('div');
  host.className = 'exploration-scene-3d';
  const button = document.createElement('button');
  button.className = 'popup-footer-btn';
  button.textContent = '确定';
  host.appendChild(button);
  document.body.appendChild(host);
  const capture = vi.fn();
  const release = vi.fn();
  host.setPointerCapture = capture as unknown as HTMLDivElement['setPointerCapture'];
  host.releasePointerCapture = release as unknown as HTMLDivElement['releasePointerCapture'];
  return { host, button, capture, release };
}

function withCamera(initial?: Parameters<typeof useSceneCamera>[0]) {
  const scope = effectScope();
  let handle!: ReturnType<typeof useSceneCamera>;
  scope.run(() => {
    handle = useSceneCamera(initial);
  });
  return { scope, handle };
}

describe('手势监听的 DOM 接线（清单 2.7 / 5.3）', () => {
  it('单指拖拽改方位角；Shift 与右键拖拽改注视点而不改视角', () => {
    const { host } = mount();
    const { scope, handle } = withCamera();
    handle.attach(host);

    const yaw0 = handle.pose.value.yaw;
    firePointer(host, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    firePointer(host, 'pointermove', { pointerId: 1, clientX: 160, clientY: 100 });
    expect(handle.pose.value.yaw).toBeCloseTo(yaw0 - 60 * CAMERA_LIMITS.orbitPerPixel, 10);

    const before = handle.pose.value;
    firePointer(host, 'pointerdown', { pointerId: 2, clientX: 100, clientY: 100, shiftKey: true });
    firePointer(host, 'pointermove', { pointerId: 2, clientX: 100, clientY: 160, shiftKey: true });
    expect(handle.pose.value.targetZ).not.toBe(before.targetZ);
    expect(handle.pose.value.yaw).toBeCloseTo(before.yaw, 12);
    expect(handle.pose.value.pitch).toBeCloseTo(before.pitch, 12);

    firePointer(host, 'pointerdown', { pointerId: 3, clientX: 100, clientY: 100, buttons: 2 });
    firePointer(host, 'pointermove', { pointerId: 3, clientX: 160, clientY: 100, buttons: 2 });
    expect(handle.pose.value.targetX).not.toBe(before.targetX);
    expect(handle.pose.value.yaw).toBeCloseTo(before.yaw, 12);

    scope.stop();
  });

  it('双指张开只拉近视距与平移注视点，绝不改视角（"不绕圈"的硬判据）', () => {
    const { host } = mount();
    const { scope, handle } = withCamera();
    handle.attach(host);

    const yaw0 = handle.pose.value.yaw;
    const pitch0 = handle.pose.value.pitch;
    firePointer(host, 'pointerdown', { pointerId: 1, clientX: 140, clientY: 300 });
    firePointer(host, 'pointerdown', { pointerId: 2, clientX: 260, clientY: 300 });
    const distance0 = handle.pose.value.distance;
    firePointer(host, 'pointermove', { pointerId: 1, clientX: 100, clientY: 300 });

    expect(handle.pose.value.distance).toBeLessThan(distance0);
    expect(handle.pose.value.yaw).toBeCloseTo(yaw0, 12);
    expect(handle.pose.value.pitch).toBeCloseTo(pitch0, 12);
    // 中点被拖走 → 注视点跟着平移（旧实现里这里同时被当成轨道甩，就是"绕圈抖动"）
    expect(handle.pose.value.targetX).not.toBe(0);

    scope.stop();
  });

  it('第三指落下后位姿整体冻结', () => {
    const { host } = mount();
    const { scope, handle } = withCamera();
    handle.attach(host);

    firePointer(host, 'pointerdown', { pointerId: 1, clientX: 140, clientY: 300 });
    firePointer(host, 'pointerdown', { pointerId: 2, clientX: 260, clientY: 300 });
    firePointer(host, 'pointerdown', { pointerId: 3, clientX: 200, clientY: 200 });
    const frozen = { ...handle.pose.value };
    firePointer(host, 'pointermove', { pointerId: 1, clientX: 60, clientY: 340 });
    firePointer(host, 'pointermove', { pointerId: 2, clientX: 340, clientY: 260 });
    firePointer(host, 'pointermove', { pointerId: 3, clientX: 200, clientY: 480 });
    expect(handle.pose.value).toEqual(frozen);

    scope.stop();
  });

  it('滚轮缩放被接受并阻止页面滚动；右键菜单被拦下', () => {
    const { host } = mount();
    const { scope, handle } = withCamera();
    handle.attach(host);

    const before = handle.pose.value.distance;
    const wheel = fireWheel(host, 120);
    expect(handle.pose.value.distance).toBeCloseTo(before * 1.12, 6);
    expect(wheel.defaultPrevented).toBe(true);

    const menu = new Event('contextmenu', { bubbles: true, cancelable: true });
    host.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);

    scope.stop();
  });

  it('抬手与 pointercancel 都结束拖拽；解绑与 effectScope 结束都不残留监听', () => {
    const { host } = mount();
    const { scope, handle } = withCamera();
    const detach = handle.attach(host);

    firePointer(host, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    firePointer(host, 'pointermove', { pointerId: 1, clientX: 160, clientY: 100 });
    firePointer(host, 'pointercancel', { pointerId: 1, clientX: 160, clientY: 100 });
    const yaw0 = handle.pose.value.yaw;
    firePointer(host, 'pointermove', { pointerId: 1, clientX: 400, clientY: 400 });
    expect(handle.pose.value.yaw).toBe(yaw0);

    detach();
    firePointer(host, 'pointerdown', { pointerId: 7, clientX: 10, clientY: 10 });
    firePointer(host, 'pointermove', { pointerId: 7, clientX: 300, clientY: 300 });
    expect(handle.pose.value.yaw).toBe(yaw0);

    const { host: host2 } = mount();
    const { scope: scope2, handle: handle2 } = withCamera();
    handle2.attach(host2);
    const yaw2 = handle2.pose.value.yaw;
    scope2.stop();
    firePointer(host2, 'pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
    firePointer(host2, 'pointermove', { pointerId: 1, clientX: 400, clientY: 400 });
    expect(handle2.pose.value.yaw).toBe(yaw2);

    scope.stop();
  });
});

describe('浮层起手让路（清单 2.9 的根因守卫）', () => {
  it('在确认按钮上起手：不进拖拽、不调用 setPointerCapture', () => {
    const { host, button, capture } = mount();
    const { scope, handle } = withCamera();
    handle.attach(host);

    const yaw0 = handle.pose.value.yaw;
    firePointer(button, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    firePointer(button, 'pointermove', { pointerId: 1, clientX: 200, clientY: 100 });
    expect(handle.pose.value.yaw).toBe(yaw0);
    // 一旦捕获指针，按规范后续 click 会被重定向到容器，按钮的 @click 永远收不到
    expect(capture).not.toHaveBeenCalled();

    firePointer(button, 'pointerup', { pointerId: 1, clientX: 200, clientY: 100 });
    expect(capture).not.toHaveBeenCalled();

    scope.stop();
  });

  it('普通区域起手才捕获指针，抬手时释放', () => {
    const { host, capture, release } = mount();
    const { scope, handle } = withCamera();
    handle.attach(host);

    firePointer(host, 'pointerdown', { pointerId: 4, clientX: 100, clientY: 100 });
    expect(capture).toHaveBeenCalledWith(4);
    firePointer(host, 'pointerup', { pointerId: 4, clientX: 140, clientY: 100 });
    expect(release).toHaveBeenCalledWith(4);

    scope.stop();
  });

  it('带 data-scene-ui 的场景 HUD 同样让路', () => {
    const { host, capture } = mount();
    const hud = document.createElement('div');
    hud.setAttribute('data-scene-ui', '1');
    hud.innerHTML = '<span class="hud-inner">探索进度</span>';
    host.appendChild(hud);
    const { scope, handle } = withCamera();
    handle.attach(host);

    const yaw0 = handle.pose.value.yaw;
    const inner = hud.querySelector('.hud-inner') as HTMLElement;
    firePointer(inner, 'pointerdown', { pointerId: 5, clientX: 100, clientY: 100 });
    firePointer(inner, 'pointermove', { pointerId: 5, clientX: 240, clientY: 100 });
    expect(handle.pose.value.yaw).toBe(yaw0);
    expect(capture).not.toHaveBeenCalled();

    scope.stop();
  });
});

describe('相机跟随缓动', () => {
  it('followTo 后逐帧收敛，到位即收手；无目标时 tick 不动位姿', () => {
    const scope = effectScope();
    let handle!: ReturnType<typeof useSceneCamera>;
    scope.run(() => {
      handle = useSceneCamera();
    });

    const start = handle.pose.value.targetX;
    handle.followTo(8, 0);
    handle.tick(16);
    const first = handle.pose.value.targetX;
    expect(first).toBeGreaterThan(start);
    expect(first).toBeLessThan(8);

    for (let i = 0; i < 400; i += 1) handle.tick(16);
    // 到位判据是"离目标 < 0.01 即收手"，不要求浮点精确相等
    expect(Math.abs(handle.pose.value.targetX - 8)).toBeLessThan(0.01);
    const settled = { ...handle.pose.value };
    handle.tick(16);
    handle.tick(200);
    expect(handle.pose.value).toEqual(settled);

    scope.stop();
  });

  it('长帧步长收敛更快（按帧时长补偿，不是一帧固定比例）', () => {
    const scope = effectScope();
    let slow!: ReturnType<typeof useSceneCamera>;
    let fast!: ReturnType<typeof useSceneCamera>;
    scope.run(() => {
      slow = useSceneCamera();
      fast = useSceneCamera();
    });
    slow.followTo(8, 0);
    fast.followTo(8, 0);
    slow.tick(16);
    fast.tick(64);
    expect(fast.pose.value.targetX).toBeGreaterThan(slow.pose.value.targetX);
    scope.stop();
  });
});
