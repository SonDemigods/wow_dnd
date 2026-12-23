/**
 * @fileoverview Buff/Debuff 效果系统 — 统一导出入口
 */

// 类型（EffectType 通过 types.ts 从 effect-type.ts 间接导出，P3-164）
export type {
  EffectType,
  Effect,
  EffectContainer,
  EffectContext,
  TickResult,
  DamagePipelineResult,
  DamageType,
  StackStrategy,
  EffectApplyResult,
  EffectApplyOutcome,
} from './types';

// P4-022：类型守卫
export { isEffectType } from './effect-type';
// P19-015：buff / debuff 分类的唯一来源（驱散、战斗弹窗、宠物状态条共用）
export {
  BUFF_EFFECT_TYPES,
  DEBUFF_EFFECT_TYPES,
  isBuffEffectType,
  isDebuffEffectType,
} from './effect-type';
// P20-023：效果中文名的唯一来源（战斗徽章、宠物状态条、技能面板、战斗日志共用）
export { EFFECT_TYPE_NAMES, getEffectTypeName } from './effect-type';

// 注册表
export { EffectHandlerRegistry } from './handler';
export type { EffectHandler, ActionType } from './handler';

// 容器操作
export {
  generateEffectId,
  addEffectToContainer,
  removeEffectFromContainer,
  hasEffect,
  createEmptyContainer,
  clearContainer,
} from './container';

// 伤害管线
export {
  processDamagePipeline,
  applyEffect,
  computeThornReflect,
  // P20-003 修复①：玩家伤害随机范围随攻击力派生（导出供数值标定/回归测试消费）
  playerDamageRandomRange,
  // P21-004：防御方「护盾前」减伤（形态 / 被动 / 站位）统一结算点
  applyDefenderPreShieldModifiers,
} from './pipeline';
// P3-146：stat_modifier 接入管线所需的类型
export type { StatModifierEntry } from './pipeline';
// P21-004：护盾前减伤入参类型
export type { DefenderPreShieldModifiers } from './pipeline';

// P21-005：stat_modifier 词条 key 单源登记表（key 常量 / 消费方表 / 各通道提取函数）
export {
  STAT_MOD_KEY,
  STAT_MOD_CONSUMER,
  STAT_MOD_UNWIRED,
  STAT_MOD_ALIAS,
  normalizeStatModKey,
  STAT_MOD_DISPLAY_NAMES,
  getStatModDisplayName,
  SUPPORTED_STAT_MOD_KEYS,
  isSupportedStatModKey,
  isModifierListStatModKey,
  extractDefenseStatMultiplier,
  extractDodgeChancePoints,
  extractHealBonusPoints,
} from './statModifierKeys';

// 处理器注册
export { createDefaultRegistry } from './handlers/index';
