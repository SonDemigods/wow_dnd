/**
 * @fileoverview Boss 阶段管理器
 * @description 管理 Boss 多阶段战斗逻辑，包括阶段定位、阶段切换检测。
 *              从原 engine.ts 中独立拆分，以解决 types.ts ↔ engine.ts 的循环依赖问题。
 *
 *              阶段七升级（P3-92）：
 *              - currentPhaseIndex 改为 ref<number>，使 UI 组件可直接订阅阶段变化
 *              - 外部通过 readonly currentPhaseIndex 读取响应式索引
 *              - combat 层无需手动同步索引到 store，减少重复状态
 */
import { ref, readonly, type Ref, type DeepReadonly } from 'vue';
import type { BossPhase } from './types';

/**
 * Boss 阶段管理器
 *
 * 维护 currentPhaseIndex 内部状态以跟踪当前阶段。战斗开始时索引为 -1（未初始化），
 * 首次调用 getCurrentPhase 时自动定位到对应阶段（P15-005：该次定位视为初始化，不上报 changed）。
 * 阶段切换通过 changed 返回值通知调用方。
 *
 * 阶段查找规则：从高索引向低索引遍历 phases 数组，返回第一个 hpPercent ≤ hpThreshold 的阶段。
 * 若 HP 高于所有阈值，则处于基础阶段（数组最后一个，即索引最大的阶段）。
 *
 * 响应式说明（阶段七）：
 *   - 内部 _currentPhaseIndex 为 ref<number>，阶段切换时响应式更新
 *   - 外部通过 readonly currentPhaseIndex 订阅变化，UI 组件可直接 watch
 *   - combat 层不再需要在 store 中维护重复的 currentPhaseIndex ref
 */
export class BossPhaseManager {
  /** 当前阶段索引（响应式），-1 表示未初始化（战斗开始时自动定位到对应阶段） */
  private readonly _currentPhaseIndex: Ref<number> = ref(-1);

  /** P14-606 修复：全零阈值警告去重标志 */
  private _allZeroWarned = false;

  /** P14-609 修复：非降序阈值警告去重标志 */
  private _orderWarned = false;

  /**
   * P14-609 修复：上次校验过的 phases 数组引用及其规范化结果缓存
   *
   * getCurrentPhase 每次调用都会收到 phases，逐次数组排序代价高且无必要，
   * 按数组引用缓存规范化结果：同一引用只校验/排序一次。
   */
  private _lastRawPhases: BossPhase[] | null = null;

  /** P14-609 修复：与 _lastRawPhases 对应的规范化（阈值降序）数组 */
  private _normalizedPhases: BossPhase[] | null = null;

  /**
   * 当前阶段索引的只读响应式引用
   *
   * 供 UI 组件和外部订阅者读取阶段变化。写入仅限本类内部通过 getCurrentPhase/reset。
   *
   * @returns DeepReadonly<Ref<number>> - 只读 ref，值为当前阶段索引（-1 表示未初始化）
   */
  readonly currentPhaseIndex: DeepReadonly<Ref<number>> = readonly(this._currentPhaseIndex);

  /**
   * 获取当前阶段并检测是否发生切换
   *
   * @param phases - 阶段配置数组（按 HP 阈值降序排列，索引越大阈值越高）
   * @param currentHp - Boss 当前 HP
   * @param maxHp - Boss 最大 HP
   * @returns phase：当前应处于的阶段（null 表示 phases 为空）；changed：本次调用是否发生了阶段切换
   */
  getCurrentPhase(phases: BossPhase[], currentHp: number, maxHp: number): {
    phase: BossPhase | null;
    changed: boolean;
  } {
    // P8-024 修复：maxHp 为 0 时返回基础阶段，避免 NaN 导致阶段定位失真
    if (maxHp <= 0) return { phase: null, changed: false };
    const hpPercent = currentHp / maxHp;
    // P14-609 修复：对 phases 做阈值降序规范化（内部副本，不改动调用方数组），
    // 使 findPhaseIndex 的"高阈值优先"查找在非降序输入下仍能得到正确阶段
    const normalized = this.normalizePhases(phases);
    const newIndex = this.findPhaseIndex(normalized, hpPercent);

    if (newIndex === null) return { phase: null, changed: false };

    // P15-005 修复：索引 -1 表示尚未定位过阶段，首次定位属于初始化而非阶段转换。
    // 若按 changed 上报，开战首个 Boss 回合即会打出【阶段转换】日志、触发 transitionEffect
    // 特效，并用基础阶段的 aiStrategy 覆盖模板配置的 Boss 专属策略（如 boss_phase）。
    const changed = this._currentPhaseIndex.value !== -1 && newIndex !== this._currentPhaseIndex.value;
    this._currentPhaseIndex.value = newIndex;
    return { phase: normalized[newIndex] || null, changed };
  }

  /**
   * 重置阶段索引到未初始化状态
   *
   * 战斗重新开始或 Boss 复活时调用，使 getCurrentPhase 在下一次调用时重新定位阶段。
   * 响应式更新 _currentPhaseIndex，订阅者会收到变化通知。
   */
  reset(): void {
    this._currentPhaseIndex.value = -1;
  }

  /**
   * 将 phases 规范化为按 hpThreshold 降序（P14-609 修复）
   *
   * 阶段查找（findPhaseIndex）约定 phases 按阈值降序（索引越大阈值越低）。当调用方
   * 传入非降序数组时，内部按阈值降序排序副本兜底，保证定位正确；不修改调用方原数组。
   *
   * 缓存策略：findPhaseIndex 每次 getCurrentPhase 都会被调用，逐次排序代价高且无必要，
   * 故按数组引用缓存规范化结果 —— 同一引用只校验/排序一次（保持索引稳定，切换检测可靠）。
   * 首次检测到非降序时告警一次（去重），提示调用方修正数据源排序。
   *
   * @param phases - 调用方传入的阶段数组
   * @returns 阈值降序的阶段数组（已降序时为原引用，乱序时为排序副本）
   */
  private normalizePhases(phases: BossPhase[]): BossPhase[] {
    // 命中缓存：同一数组引用直接复用规范化结果
    if (this._lastRawPhases === phases && this._normalizedPhases) {
      return this._normalizedPhases;
    }

    let normalized = phases;
    // 检测相邻阈值是否出现递增（即非降序）；若出现则排序副本并告警一次
    for (let i = 0; i < phases.length - 1; i++) {
      if (phases[i].hpThreshold < phases[i + 1].hpThreshold) {
        normalized = [...phases].sort((a, b) => b.hpThreshold - a.hpThreshold);
        if (!this._orderWarned) {
          this._orderWarned = true;
          console.warn('[BossPhaseManager] phases 未按 hpThreshold 降序排列，已内部规范化排序以兜底定位');
        }
        break;
      }
    }

    this._lastRawPhases = phases;
    this._normalizedPhases = normalized;
    return normalized;
  }

  /**
   * 根据 HP 百分比查找应处于的阶段索引
   *
   * 从高索引向低索引遍历（高阈值优先），找到第一个满足 hpPercent ≤ hpThreshold 的阶段。
   * 跳过 hpThreshold === 0 的基础阶段（BIZ-23 修复：防止 BOSS 临死时切回基础阶段）。
   * 若 HP 高于所有阈值，返回最后一个阶段索引（基础阶段）。
   * 若 phases 为空，返回 null。
   */
  private findPhaseIndex(phases: BossPhase[], hpPercent: number): number | null {
    // P9-089 修复：检测全 0 阈值（仅基础阶段），显式记录日志而非静默回退
    // P14-606 修复：去重，仅首次 warn
    const hasNonZeroThreshold = phases.some(p => p.hpThreshold > 0);
    if (!hasNonZeroThreshold && phases.length > 0 && !this._allZeroWarned) {
      this._allZeroWarned = true;
      console.warn('[BossPhaseManager] 所有阶段阈值为 0，Boss 将始终处于基础阶段');
    }
    for (let i = phases.length - 1; i >= 0; i--) {
      // 跳过基础阶段（hpThreshold === 0），防止 BOSS HP=0 时切回基础阶段而非濒死挣扎阶段
      if (phases[i].hpThreshold === 0) continue;
      if (hpPercent <= phases[i].hpThreshold) {
        return i;
      }
    }
    // HP 高于所有阈值时，处于基础阶段（数组最后一个阶段）
    return phases.length > 0 ? phases.length - 1 : null;
  }
}
