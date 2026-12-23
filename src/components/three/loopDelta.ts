/**
 * @fileoverview TresCanvas 帧间隔单位换算
 * @description 3D 化改造 D2 真机验收发现：`@loop` 载荷里的 `delta` 来自
 *   `THREE.Timer.getDelta()` / `THREE.Clock.getDelta()`（见 @tresjs/core dist 的 createTimer），
 *   **单位是秒**，而本层的动画调参常量（`FOLLOW_LERP` 每 16ms、`FLOATER_MS` 900、
 *   `ANIM_PROFILES.*.duration`、待机呼吸 `elapsedTotal/420`）一律是毫秒。
 *   直接当毫秒用会让前冲 / 受击抖动 / 飘字存活 / 相机跟随 / 预览自转整体慢 1000 倍
 *   （实测：2.4s 墙钟只推进约 2.4"毫秒"，前冲远够不到 LUNGE_DISTANCE；探索相机
 *   followTo 缓动因此永远收敛不到位）。
 *
 *   所以帧间隔的毫秒值**只允许**从这里出，三个装配层（探索 / 战斗 / 预览）共用同一函数，
 *   避免任何一处再直接拿 `ctx.delta` 当毫秒。
 * @module components/three/loopDelta
 */

/** 拿不到有效帧间隔时按 60fps 的一帧兜底（避免首帧 0 或 NaN 把动画冻住） */
const FALLBACK_MS = 16;

/**
 * 把 TresCanvas `@loop` 的 `delta`（秒）换算成毫秒
 * @param delta 秒制帧间隔；非有限值（首帧 / 时钟未启动）走兜底
 * @returns 非负毫秒
 */
export function deltaToMs(delta: number): number {
  return Number.isFinite(delta) ? Math.max(0, delta * 1000) : FALLBACK_MS;
}
