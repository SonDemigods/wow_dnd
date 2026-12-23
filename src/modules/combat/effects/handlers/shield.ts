/**
 * @fileoverview 护盾处理器 — shield
 */

import type { EffectHandler } from '../handler';

/**
 * shield — 护盾：吸收伤害直到护盾值耗尽
 * value 是护盾总吸收量
 *
 * P9-109 修复：护盾值耗尽后标记 remainingTurns=0，pipeline 的 tickAllEffects 会清理。
 * P14-015 修复：文档标注副作用——getDamageAbsorb 按 reduceSum 管线设计需修改 effect.value
 * 以追踪剩余护盾量。这是有意设计（护盾是消耗性资源），非查询方法。
 * 副作用安全：reduceSum 串行调用且传入剩余伤害，不会并发修改同一 effect。
 */
export const shieldHandler: EffectHandler = {
  type: 'shield',

  getDamageAbsorb(effect, incomingDamage) {
    const absorb = Math.min(incomingDamage, effect.value);
    effect.value -= absorb;
    if (effect.value <= 0) {
      effect.remainingTurns = 0;
    }
    return absorb;
  },
};
