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
 * 计算天赋资源消耗减免后的实际消耗量（T1-3 唯一口径）
 *
 * P18-004：校验（{@link hasEnoughSkillResource}）、扣除（{@link consumeSkillResourceBySystems}）
 * 与 UI 展示（`useCombatUiHelpers`）必须共用本函数，否则会出现「按原价判定、按折后扣除」
 * 的口径分裂 —— 临界资源时技能被误判不可用、技能栏数值与真实扣减量不一致。
 *
 * @param cost - 配置的原始消耗量（`Skill.resourceCost` / `Skill.mpCost`）
 * @param costReduction - 资源消耗减免比例（0~1 小数）
 * @returns 折后消耗量（ceil 取整，减免比例越界时钳制为非负）
 */
export function getEffectiveSkillCost(cost: number, costReduction = 0): number {
  return Math.max(0, Math.ceil(cost * (1 - costReduction)));
}

/**
 * 检查技能专属资源是否足够
 *
 * @param systems - 当前战斗的资源系统列表
 * @param skill - 技能数据（含可选 resourceType/resourceCost）
 * @param costReduction - T1-3：资源消耗减免比例（0~1 小数），按折后消耗校验
 * @returns 是否有足够资源施放（无专属资源配置时恒为 true）
 */
export function hasEnoughSkillResource(systems: ResourceSystem[], skill: SkillResourceFields, costReduction = 0): boolean {
  const { resourceType, resourceCost } = skill;
  if (!resourceType || !resourceCost) return true;
  const sys = systems.find(s => s.type === resourceType);
  // T1-3：与实际消耗同口径（ceil 取整，减免后至少 1 点时按配置值非零保底）
  return sys ? sys.hasEnough(getEffectiveSkillCost(resourceCost, costReduction)) : true;
}

/**
 * 消耗技能专属资源
 *
 * @param systems - 当前战斗的资源系统列表
 * @param skill - 技能数据（含可选 resourceType/resourceCost）
 * @param costReduction - T1-3：资源消耗减免比例（0~1 小数），按折后消耗扣除
 * @returns 是否消耗成功（无专属资源配置时恒为 true）
 */
export function consumeSkillResourceBySystems(systems: ResourceSystem[], skill: SkillResourceFields, costReduction = 0): boolean {
  const { resourceType, resourceCost } = skill;
  if (!resourceType || !resourceCost) return true;
  const sys = systems.find(s => s.type === resourceType);
  // T1-3：与校验同口径的折后消耗
  return sys ? sys.consume(getEffectiveSkillCost(resourceCost, costReduction)) : true;
}
