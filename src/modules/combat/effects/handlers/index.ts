/**
 * @fileoverview 效果处理器聚合 — 注册所有内置处理器
 */

import type { EffectHandlerRegistry } from '../handler';

import { attackUpHandler, attackDownHandler } from './attackMod';
import { defenseUpHandler, defenseDownHandler, vulnerableHandler, defendStanceHandler } from './defenseMod';
import { speedUpHandler, speedDownHandler } from './speedMod';
import { regenHandler } from './regen';
import { poisonHandler, burnHandler } from './dot';
import { stunHandler, freezeHandler, silenceHandler, tauntHandler } from './control';
import { shieldHandler } from './shield';

/** 所有内置效果处理器 */
export { attackUpHandler, attackDownHandler } from './attackMod';
export { defenseUpHandler, defenseDownHandler, vulnerableHandler, defendStanceHandler } from './defenseMod';
export { speedUpHandler, speedDownHandler } from './speedMod';
export { regenHandler } from './regen';
export { poisonHandler, burnHandler } from './dot';
export { stunHandler, freezeHandler, silenceHandler, tauntHandler } from './control';
export { shieldHandler } from './shield';

/**
 * 创建默认注册表（预注册全部内置效果处理器）
 */
export function createDefaultRegistry(registry: EffectHandlerRegistry): void {
  registry.registerAll([
    // 持续伤害
    poisonHandler,
    burnHandler,
    // 控制
    stunHandler,
    freezeHandler,
    silenceHandler,
    // 嘲讽（P0-3）
    tauntHandler,
    // 护盾
    shieldHandler,
    // 攻击修正
    attackUpHandler,
    attackDownHandler,
    // 防御修正
    defenseUpHandler,
    defenseDownHandler,
    // 易伤
    vulnerableHandler,
    // P15-018：敌方防御姿态（独立单例槽，避免与 defense_up 互污 value）
    defendStanceHandler,
    // 速度
    speedUpHandler,
    speedDownHandler,
    // 恢复
    regenHandler,
  ]);
}
