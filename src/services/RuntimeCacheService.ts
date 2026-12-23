/**
 * @fileoverview 运行时配置缓存收口服务（装配层）
 * @description
 *   「全量改写 DB」的三条路径 —— 导入备份（含后台仪表盘导入）、数据迁移、修复基础数据 ——
 *   会把配置表整体替换，但运行时缓存仍是旧代：DB 已是新配置，物品/装备模板（名称、图标、
 *   `bonus`、`capabilities`）、天赋树、职业被动、套装定义继续按旧值渲染与结算，
 *   期间任何落库还会把旧配置固化进角色数据，只有刷新页面才一致（P18-014）。
 *
 *   本服务提供唯一失效入口 `invalidateAllConfigCaches()`，并订阅 `DATA_IMPORTED`
 *   让所有全量改写路径共用同一收口，消除「只有 initializer 会通知」的分叉。
 *
 *   为什么在装配层而不是 data 模块内部：data 是 DB 基础设施层，被 config / item-template /
 *   inventory 反向依赖，在 data 内直接引用这些缓存会重新引入目录级互指环（P17 已清零的那类）。
 *   按 code_rule §一.5「跨模块业务通知例外」，data 侧只发最小信号事件 DATA_IMPORTED
 *   （载荷 null），由本监听方自行失效并重建各模块缓存。
 *
 *   消费方仅 `main.ts`（应用装配点），不经 `@/services` 聚合入口导出，
 *   避免模块层 → services → 各业务 Store 的文件级运行时环。
 * @module services/RuntimeCacheService
 */
import { eventBus, GameEvents } from '@/modules/bus';
import { errorReporter } from '@/utils/errorReport';
import { configCache } from '@/modules/config';
import { unifiedItemTemplateCache } from '@/modules/item-template';
import { useInventoryStore } from '@/modules/inventory';

/**
 * 失效全部运行时配置缓存并立即回填
 *
 * 失效顺序固定为「先失效、后回填」：两处缓存都带代际号，先 invalidate 才能让
 * 在途的旧代加载结果被丢弃（P14-705 语义），回填读到的必然是改写后的 DB 快照。
 *
 * 回填不可省：`configCache` 的同步 getter（天赋树 / 被动 / 套装）与背包
 * `itemTemplates` 在失效后分别返回空数组 / 空表，只失效不回填会让已打开的
 * 天赋面板、套装进度与背包图标直接空掉，直到下次 Store initialize。
 */
export async function invalidateAllConfigCaches(): Promise<void> {
  configCache.invalidate();
  unifiedItemTemplateCache.invalidate();

  try {
    await configCache.loadAll();
  } catch (err) {
    errorReporter.report(err, 'manual', {
      context: '配置缓存重建失败，天赋/被动/套装界面可能显示为空',
    });
  }

  try {
    await useInventoryStore().loadItemTemplates();
  } catch (err) {
    errorReporter.report(err, 'manual', {
      context: '物品模板缓存重建失败，背包/商店可能仍显示旧模板',
    });
  }
}

/**
 * 注册「全量改写落库 → 缓存失效」监听
 *
 * 在应用入口调用一次即可：DATA_IMPORTED 只在用户主动触发的存档级操作
 * （导入 / 迁移 / 修复）成功后发出，生命周期与应用一致，无需随角色切换重置。
 *
 * @returns 注销函数（供测试或未来热重载使用）
 */
export function setupRuntimeCacheInvalidation(): () => void {
  const handler = (): void => {
    void invalidateAllConfigCaches();
  };
  eventBus.on(GameEvents.DATA_IMPORTED, handler);
  return () => eventBus.off(GameEvents.DATA_IMPORTED, handler);
}
