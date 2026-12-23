/**
 * @fileoverview 资源「外部授予」的落点契约与可观测性 helper（P20-004~007）
 * @description 被动（`resource_gen`）与套装触发（`resource` / `percent_regen` / `chance_grant`）
 *              都属「外部授予」语义，统一收口到两处落点：
 *              - 有资源系统的走 `ResourceSystem.grant()`；
 *              - 法力没有资源系统，走 `IManaGrantChannel`。
 *              本模块承载该契约的公共部分：法力授予通道接口 + 无落点时的去重上报。
 * @module combat/composables/helpers
 */
import { errorReporter } from '@/utils/errorReport';

/**
 * 法力授予通道（P20-007）
 *
 * 法师/牧师/萨满/德鲁伊在 `ResourceSystemFactory.create` 里返回空数组
 * （法力走 `character.maxMana` 而非 ResourceSystem），所以法力必须另开落点。
 * 改造前只有套装侧注入了 `applyManaRegen` 回调，被动侧漏接，
 * 导致 `stat:'mana'` 型被动（如法师「奥术专注」击杀回 15 法力）静默丢弃。
 *
 * 本接口把两种口径（绝对值 / 最大法力百分比）收在**同一实现**上，
 * 由 `combat/store.ts` 单点创建并同时注入套装钩子与被动技能，
 * 使「法力授予」在全库只有这一条通道。
 */
export interface IManaGrantChannel {
  /** 按绝对值授予法力（被动 `resource_gen` 的 `stat:'mana'`） */
  grant(amount: number): void;
  /** 按最大法力百分比授予法力（套装 `percent_regen` 的 `resource:'mp'`） */
  grantPercent(percent: number): void;
}

/** 已上报过的「无落点授予」（键为 `来源:资源类型`），保证同一配置缺陷只上报一次 */
const reportedUnlandableGrants = new Set<string>();

/** 授予来源标识（用于区分被动侧与套装侧，定位是哪条链路配错） */
export type ResourceGrantOrigin = '被动' | '套装';

/**
 * 上报「资源授予无处落点」（P20-004~007）
 *
 * 口径说明：`grant()` 返回 0 有两种成因——
 * 1. 已达 `maxValue` 上限被钳制。这是**正常业务**（怒气满值时被动的「+30 怒气」
 *    本就该只补满差额），若据此上报，上限截断会把错误缓冲区刷满，故不上报；
 * 2. 当前战斗找不到对应资源系统（P20-007 的 mage/priest/shaman/druid 无 mana 系统
 *    即属此类）。这是配置契约缺陷，必须可观测。
 * 因此本 helper 只在成因 2 时上报，成因 1 交由调用方按差额自然丢弃。
 *
 * 去重方式与 `reportUnownedSetBonusKind` 一致：模块级 `Set` 按 `来源:资源类型` 常驻，
 * 同一缺陷整个进程生命周期只上报一次。
 *
 * @param origin - 授予来源（被动 / 套装）
 * @param resourceType - 配置里声明的资源类型
 */
export function reportUnlandableResourceGrant(origin: ResourceGrantOrigin, resourceType: string): void {
  const key = `${origin}:${resourceType}`;
  if (reportedUnlandableGrants.has(key)) return;
  reportedUnlandableGrants.add(key);
  errorReporter.report(
    new Error(`${origin}效果授予 ${resourceType}，但当前战斗没有对应的资源系统，该授予不会生效`),
    'manual',
    { context: '资源授予无处落点（已忽略并上报）', grantOrigin: origin, resourceType },
  );
}
