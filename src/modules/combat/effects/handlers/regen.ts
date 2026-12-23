/**
 * @fileoverview 恢复处理器 — regen
 */

import type { EffectHandler } from '../handler';

/**
 * regen — 恢复：每回合回复生命值
 * value 是每回合回复的 HP 量
 */
export const regenHandler: EffectHandler = {
  type: 'regen',

  onTick(effect) {
    // P14-013 修复：防护负数，与 poison/burn 保持一致
    return { dotDamage: 0, regenAmount: Math.max(0, effect.value) };
  },
};
