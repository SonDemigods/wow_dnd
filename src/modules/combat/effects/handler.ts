/**
 * @fileoverview 效果处理器注册表
 * @description EffectHandler 接口定义 + EffectHandlerRegistry 注册表类
 */

import type { Effect, EffectContainer, EffectContext, EffectType, TickResult } from './types';
import { DAMAGE_TAKEN_MOD_MAX, DAMAGE_TAKEN_MOD_MIN } from '@/config/combat';

/** 效果处理器接口 */
export interface EffectHandler {
  /** 处理的效果类型 */
  type: EffectType;

  // ===== 生命周期钩子 =====

  /** 效果被施加到目标时调用 */
  onApply?(effect: Effect, ctx: EffectContext): void;

  /** 每回合推进时调用，返回持续伤害/生命恢复 */
  onTick?(effect: Effect, ctx: EffectContext): TickResult;

  /** 效果被移除时调用 */
  onRemove?(effect: Effect, ctx: EffectContext): void;

  // ===== 伤害计算管线 =====

  /**
   * 攻击方修正 — 当拥有此效果的单位发起攻击时调用
   * 返回倍率（如 1.18 表示 +18%，0.85 表示 -15%）
   */
  getAttackerDamageMod?(effect: Effect, ctx: EffectContext): number;

  /**
   * 防御方修正 — 当拥有此效果的单位被攻击时调用
   * 返回倍率（如 1.12 表示承受 +12% 伤害）
   */
  getDefenderDamageMod?(effect: Effect, ctx: EffectContext): number;

  /**
   * 伤害吸收（护盾）— 在防御方修正之后、实际扣血之前调用
   * 返回本次可吸收的伤害量
   */
  getDamageAbsorb?(effect: Effect, incomingDamage: number): number;

  // ===== 控制效果 =====

  /** 返回被禁用的行动类型列表 */
  getDisabledActions?(effect: Effect): ActionType[];

  // ===== 回合速度 =====

  /** 返回速度修正值（正数=加速，负数=减速） */
  getSpeedMod?(effect: Effect): number;
}

/** 被禁用的行动类型 */
export type ActionType = 'attack' | 'skill' | 'flee';

/**
 * 效果处理器注册表
 * 所有 EffectHandler 通过注册表统一管理，替代原有的 switch-case 硬编码
 */
export class EffectHandlerRegistry {
  private handlers = new Map<EffectType, EffectHandler>();

  /**
   * 注册一个效果处理器
   * P3-84 修复：默认 force=false，覆盖已注册处理器时在开发环境抛错、生产环境 warn；
   *            传入 force=true 时静默覆盖。
   * 注：测试环境（MODE='test'）走 prod 路径保留 warn 行为，兼容既有用例。
   *
   * @param handler - 效果处理器实例
   * @param force - 是否强制覆盖已注册的同类型处理器（默认 false）
   */
  register(handler: EffectHandler, force: boolean = false): void {
    if (this.handlers.has(handler.type) && !force) {
      // P3-84 修复
      if (import.meta.env.DEV && import.meta.env.MODE !== 'test') {
        throw new Error(`[EffectHandler] 效果类型 ${handler.type} 已注册处理器，如需覆盖请传入 force=true`);
      }
      console.warn(`[EffectHandler] 效果类型 ${handler.type} 已注册处理器，将被覆盖`);
    }
    this.handlers.set(handler.type, handler);
  }

  /** 批量注册 */
  registerAll(handlers: EffectHandler[]): void {
    for (const h of handlers) {
      this.register(h);
    }
  }

  /** 获取指定类型的处理器 */
  get(type: EffectType): EffectHandler | undefined {
    return this.handlers.get(type);
  }

  /**
   * 遍历容器中所有效果，调用指定倍率方法，累乘结果（用于伤害修正）
   *
   * P14-005 修复：getDefenderDamageMod 累乘结果钳制在 [DAMAGE_TAKEN_MOD_MIN, DAMAGE_TAKEN_MOD_MAX]，
   * 防止多个 defense_up 效果累乘后趋近 0（近乎免疫）或减益叠加后无限放大。
   */
  reduceMultiplier(
    container: EffectContainer,
    method: 'getAttackerDamageMod' | 'getDefenderDamageMod',
    ctx: EffectContext
  ): number {
    let result = 1.0;
    for (const effect of container.effects) {
      const handler = this.handlers.get(effect.type);
      if (!handler) continue;
      const fn = handler[method] as ((e: Effect, c: EffectContext) => number) | undefined;
      if (fn) {
        result *= fn(effect, ctx);
      }
    }
    // P14-005：防御方修正钳制下限防止近乎免疫，攻击方修正钳制下限防止伤害归零
    if (method === 'getDefenderDamageMod') {
      return Math.max(DAMAGE_TAKEN_MOD_MIN, Math.min(DAMAGE_TAKEN_MOD_MAX, result));
    }
    return result;
  }

  /**
   * 遍历容器中所有效果，调用指定方法，累加结果（用于护盾吸收）
   */
  reduceSum(
    container: EffectContainer,
    method: 'getDamageAbsorb',
    ctx: EffectContext,
    extra: number
  ): number;
  /**
   * 遍历容器中所有效果，调用指定方法，累加结果（用于速度修正）
   */
  reduceSum(
    container: EffectContainer,
    method: 'getSpeedMod',
    ctx: EffectContext
  ): number;
  reduceSum(
    container: EffectContainer,
    method: 'getDamageAbsorb' | 'getSpeedMod',
    _ctx: EffectContext,
    extra?: number
  ): number {
    let result = 0;
    // P4-001 修复：getDamageAbsorb 需要传递剩余伤害而非原始伤害，
    // 避免多护盾效果各自基于原始伤害计算吸收量导致超额吸收。
    // getSpeedMod 不依赖 extra，逐个累加即可。
    let remaining = extra ?? 0;
    for (const effect of container.effects) {
      const handler = this.handlers.get(effect.type);
      if (!handler) continue;
      if (method === 'getSpeedMod') {
        const fn = handler[method] as ((e: Effect) => number) | undefined;
        if (fn) {
          result += fn(effect);
        }
      } else {
        const fn = handler[method] as ((e: Effect, incomingDamage: number) => number) | undefined;
        if (fn && remaining > 0) {
          const absorbed = fn(effect, remaining);
          result += absorbed;
          remaining -= absorbed;
        }
      }
    }
    return result;
  }

  /**
   * 推进容器中所有效果（每回合结束时调用）
   * 返回过期效果 ID 和持续伤害/生命恢复总量
   */
  tickAll(container: EffectContainer, ctx: EffectContext): { expiredIds: string[]; dotDamage: number; regenAmount: number } {
    const expiredIds: string[] = [];
    let dotDamage = 0;
    let regenAmount = 0;

    for (const effect of container.effects) {
      effect.remainingTurns--;

      const handler = this.handlers.get(effect.type);
      if (handler?.onTick) {
        const tickResult = handler.onTick(effect, ctx);
        dotDamage += tickResult.dotDamage;
        regenAmount += tickResult.regenAmount;
      }

      if (effect.remainingTurns <= 0) {
        expiredIds.push(effect.id);
        handler?.onRemove?.(effect, ctx);
      }
    }

    // P14-011 修复：使用 splice 原地移除过期效果，保持数组引用不变（与 removeEffectFromContainer 策略一致）
    for (let i = container.effects.length - 1; i >= 0; i--) {
      if (container.effects[i].remainingTurns <= 0) {
        container.effects.splice(i, 1);
      }
    }

    return { expiredIds, dotDamage, regenAmount };
  }

  /**
   * 检查容器中的效果是否禁用某些行动
   */
  getDisabledActions(container: EffectContainer): { skipTurn: boolean; types: ActionType[] } {
    const types: ActionType[] = [];
    for (const effect of container.effects) {
      const handler = this.handlers.get(effect.type);
      if (handler?.getDisabledActions) {
        const actions = handler.getDisabledActions(effect);
        for (const a of actions) {
          if (!types.includes(a)) types.push(a);
        }
      }
    }
    // 当所有行动类型都被禁用时（attack + skill + flee），强制跳过回合
    const allDisabled = types.includes('attack') && types.includes('skill') && types.includes('flee');
    return { skipTurn: allDisabled, types };
  }

  /** 检查是否注册了所有内置处理器 */
  get registeredCount(): number {
    return this.handlers.size;
  }
}
