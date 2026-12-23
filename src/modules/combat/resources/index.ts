/**
 * @fileoverview 战斗资源系统模块入口
 * @description 集中导出资源系统的类型、基类、具体实现和工厂。
 * @module combat/resources
 */
export type { ResourceType, ResourceSource, ResourceSystem, ResourceSystemFactoryMap } from './types';
// 资源中文名单源表（P21-041）：战斗资源条、技能消耗文案、3D 头顶资源条共用同一份，
// 不再各处各维护一份 Record（历史上两份表已分叉过一次）
export { RESOURCE_TYPE_NAMES, getResourceTypeName } from './types';
export { BaseResourceSystem } from './BaseResourceSystem';
export { RageSystem } from './RageSystem';
export { EnergySystem } from './EnergySystem';
export { ComboPointSystem } from './ComboPointSystem';
export { SoulShardSystem } from './SoulShardSystem';
export { ChiSystem } from './ChiSystem';
export { FocusSystem } from './FocusSystem';
export { HolyPowerSystem } from './HolyPowerSystem';
export { RunicPowerSystem } from './RunicPowerSystem';
export { RuneSystem } from './RuneSystem';
export { FurySystem } from './FurySystem';
export { SoulSystem } from './SoulSystem';
export { EssenceSystem } from './EssenceSystem';
export { ResourceSystemFactory } from './ResourceSystemFactory';
export { hasEnoughSkillResource, consumeSkillResourceBySystems, getEffectiveSkillCost } from './skillResource';
