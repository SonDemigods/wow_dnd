/**
 * @fileoverview 技能专属资源检查/消耗共享辅助函数
 * @description P14-010 修复：combat/store.ts 与 usePlayerSkill.ts 此前各自内联实现
 *              canCastSkill/consumeSkillResource 逻辑，存在漂移风险，收口至此共享。
 *              MP 检查/消耗仍由 skillsStore.castSkill 内部处理，此处仅处理专属资源。
 * @module combat/resources
 */
import type { ResourceSystem } from './types';

/** 技能资源字段的最小接口（Skill 的子集，避免反向依赖 skill 模块） */
interface SkillResourceFields {
  resourceType?: string;
  resourceCost?: number;
}

/**
 * 检查技能专属资源是否足够
 *
 * @param systems - 当前战斗的资源系统列表
 * @param skill - 技能数据（含可选 resourceType/resourceCost）
 * @returns 是否有足够资源施放（无专属资源配置时恒为 true）
 */
export function hasEnoughSkillResource(systems: ResourceSystem[], skill: SkillResourceFields): boolean {
  const { resourceType, resourceCost } = skill;
  if (!resourceType || !resourceCost) return true;
  const sys = systems.find(s => s.type === resourceType);
  return sys ? sys.hasEnough(resourceCost) : true;
}

/**
 * 消耗技能专属资源
 *
 * @param systems - 当前战斗的资源系统列表
 * @param skill - 技能数据（含可选 resourceType/resourceCost）
 * @returns 是否消耗成功（无专属资源配置时恒为 true）
 */
export function consumeSkillResourceBySystems(systems: ResourceSystem[], skill: SkillResourceFields): boolean {
  const { resourceType, resourceCost } = skill;
  if (!resourceType || !resourceCost) return true;
  const sys = systems.find(s => s.type === resourceType);
  return sys ? sys.consume(resourceCost) : true;
}
