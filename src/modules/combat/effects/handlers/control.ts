/**
 * @fileoverview 控制效果处理器 — stun / freeze / silence
 */

import type { EffectHandler, ActionType } from '../handler';
import { FREEZE_SPEED_MOD } from '@/config/combat';

/**
 * stun — 眩晕：跳过回合，禁止所有行动
 */
export const stunHandler: EffectHandler = {
  type: 'stun',

  getDisabledActions(): ActionType[] {
    return ['attack', 'skill', 'flee'];
  },
};

/**
 * freeze — 冰冻：跳过回合，禁止所有行动，并降低速度
 */
export const freezeHandler: EffectHandler = {
  type: 'freeze',

  getDisabledActions(): ActionType[] {
    return ['attack', 'skill', 'flee'];
  },

  getSpeedMod(): number {
    return FREEZE_SPEED_MOD;
  },
};

/**
 * silence — 沉默：禁止使用技能，但可以普通攻击
 */
export const silenceHandler: EffectHandler = {
  type: 'silence',

  getDisabledActions(): ActionType[] {
    return ['skill'];
  },
};

/**
 * taunt — 嘲讽：标记型效果，施加在敌人效果容器上（source=宠物），
 * 使该敌人强制攻击嘲讽来源的宠物。无数值钩子，目标选择由
 * useEnemyAction.selectEnemyAttackTarget 消费 hasEffect(container, 'taunt')。
 */
export const tauntHandler: EffectHandler = {
  type: 'taunt',
};
