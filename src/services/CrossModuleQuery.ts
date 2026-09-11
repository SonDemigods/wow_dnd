/**
 * @fileoverview 跨模块查询服务
 * @description 集中管理探索模块对其他模块数据的查询需求，避免 Store 直接依赖各模块的 DbService。
 *              通过聚合层隔离跨层调用，使探索模块仅依赖本服务而非具体数据层实现（EXP-4 修复）。
 * @module services
 */
import { mapDbService } from '@/modules/map';
import { questDbService } from '@/modules/quest';
import { shopDbService } from '@/modules/shop';
import { equipmentDbService } from '@/modules/equipment';
// ARCH-1 修复：改用统一物品模板缓存（合并普通物品 + 装备），消除 services/ItemTemplateCache 双重缓存
import { unifiedItemTemplateCache } from '@/modules/item-template';
// P3-125 修复：引入 errorReporter 用于查询失败时记录错误并降级返回安全默认值
import { errorReporter } from '@/utils/errorReport';
import type { LocationData } from '@/modules/map';
import type { Item } from '@/modules/inventory';
import type { QuestDefinition } from '@/modules/quest';
import type { ShopConfig } from '@/modules/shop';
import type { EquipmentItem } from '@/modules/equipment';

/**
 * 跨模块查询失败异常（P15-955 修复）
 *
 * 用于区分"查询异常"与"真无数据"：默认（非严格）调用方仍拿到降级值（null / 空数组），
 * 需要区分二者的调用方（如 exploration enterArea 初始化）传 `{ strict: true }` 后，
 * 重试一次仍失败即抛出本异常，由调用方中止流程，
 * 避免把"瞬时 IO 抖动导致的区域内容缺失"当作正常结果持久化落库。
 */
export class CrossModuleQueryError extends Error {
  /** 末次失败的原始异常（保留供上层日志与上报使用） */
  readonly reason: unknown;

  constructor(context: string, reason: unknown) {
    super(`跨模块查询失败: ${context}`);
    this.name = 'CrossModuleQueryError';
    this.reason = reason;
  }
}

/** 查询方法的可选项（P15-955 修复） */
export interface CrossQueryOptions {
  /**
   * 严格模式：查询异常（重试一次仍失败）时抛出 CrossModuleQueryError 而非返回降级值。
   * 默认 false，保持既有调用面语义不变。
   */
  strict?: boolean;
}

/** 单次查询最大尝试次数（含首次）。P15-955 修复：瞬时 IO 抖动重试一次即可恢复 */
const MAX_QUERY_ATTEMPTS = 2;

/**
 * 跨模块查询服务
 *
 * 将探索模块对地图、背包、任务、商店数据的查询统一收口，
 * 消除探索 Store 直接 import 其他模块 DbService 的跨层依赖。
 * 物品模板缓存由 modules/item-template 的 unifiedItemTemplateCache 提供（ARCH-1 修复后统一）。
 *
 * P3-125 修复：每个查询方法均添加 try-catch，失败时通过 errorReporter 记录错误
 * 并返回安全默认值（null 或空数组），避免单点查询异常导致探索流程整体崩溃。
 *
 * P15-955 修复：
 * 1. 查询异常统一先重试一次（瞬时 IO 抖动可恢复），仍失败才降级返回并 errorReporter 上报；
 * 2. 新增 strict 选项区分"查询失败"与"真无数据"，供 enterArea 等
 *    "内容缺失不可静默落库"的路径中止初始化（严格模式下由调用方负责上报，避免重复上报）。
 */
export class CrossModuleQueryService {
  /**
   * 执行查询，异常时重试一次（P15-955 修复）
   *
   * @param context - 查询上下文（用于日志与异常消息）
   * @param query - 实际查询函数
   * @throws {CrossModuleQueryError} 重试一次仍失败时抛出
   */
  private async queryWithRetry<T>(context: string, query: () => Promise<T>): Promise<T> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= MAX_QUERY_ATTEMPTS; attempt++) {
      try {
        return await query();
      } catch (err) {
        lastError = err;
        if (attempt < MAX_QUERY_ATTEMPTS) {
          console.warn(`[CrossModuleQuery] ${context} 第 ${attempt} 次查询异常，自动重试一次`);
        }
      }
    }
    throw new CrossModuleQueryError(context, lastError);
  }

  /** 获取地点数据（失败时返回 null；strict 模式下重试仍失败则抛错） */
  async getLocationData(areaId: string, options?: CrossQueryOptions): Promise<LocationData | null> {
    try {
      return await this.queryWithRetry(`getLocationData(${areaId})`, () => mapDbService.getLocationData(areaId));
    } catch (err) {
      // P15-955 修复：严格模式交由调用方（exploration enterArea）中止流程并上报，此处不再降级
      if (options?.strict) throw err;
      // P3-125 修复：记录错误并降级返回 null，调用方按"无地点数据"处理
      errorReporter.report(err, 'manual', { context: `CrossModuleQuery.getLocationData(${areaId}) 失败（重试一次仍失败，降级返回 null）` });
      return null;
    }
  }

  /** 获取所有物品模板（命中统一内存缓存，含普通物品 + 装备，避免重复 DB I/O，PERF-1 修复；失败时返回空数组；strict 模式下重试仍失败则抛错） */
  async getAllItemTemplates(options?: CrossQueryOptions): Promise<Item[]> {
    try {
      return await this.queryWithRetry('getAllItemTemplates', () => unifiedItemTemplateCache.getAll());
    } catch (err) {
      // P15-955 修复：严格模式交由调用方中止，避免"查询异常"被当作"物品模板为空"
      // 构建出空 itemPool/lootPool 并被 enterArea 落库，造成区域内容永久缺失
      if (options?.strict) throw err;
      // P3-125 修复：缓存加载失败时降级返回空数组，避免阻塞探索物品池构建
      errorReporter.report(err, 'manual', { context: 'CrossModuleQuery.getAllItemTemplates 失败（重试一次仍失败，降级返回空数组）' });
      return [];
    }
  }

  /** 获取区域相关的任务定义（失败时返回空数组；strict 模式下重试仍失败则抛错） */
  async getQuestDefinitionsByBoard(areaId: string, options?: CrossQueryOptions): Promise<QuestDefinition[]> {
    try {
      return await this.queryWithRetry(`getQuestDefinitionsByBoard(${areaId})`, () => questDbService.getQuestDefinitionsByBoard(areaId));
    } catch (err) {
      // P15-955 修复：严格模式交由调用方中止，避免任务怪池缺失被当作"该区域无任务"落库
      if (options?.strict) throw err;
      // P3-125 修复：任务查询失败时降级返回空数组，该区域不生成任务
      errorReporter.report(err, 'manual', { context: `CrossModuleQuery.getQuestDefinitionsByBoard(${areaId}) 失败（重试一次仍失败，降级返回空数组）` });
      return [];
    }
  }

  /** 获取所有商店配置（失败时返回空数组；strict 模式下重试仍失败则抛错） */
  async getAllShopConfigs(options?: CrossQueryOptions): Promise<ShopConfig[]> {
    try {
      return await this.queryWithRetry('getAllShopConfigs', () => shopDbService.getAllShopConfigs());
    } catch (err) {
      // P15-955 修复：严格模式交由调用方中止，避免"未分配商店"被当作"无商店配置"落库
      if (options?.strict) throw err;
      // P3-125 修复：商店配置查询失败时降级返回空数组，不渲染商店
      errorReporter.report(err, 'manual', { context: 'CrossModuleQuery.getAllShopConfigs 失败（重试一次仍失败，降级返回空数组）' });
      return [];
    }
  }

  /** 获取所有装备模板（ARCH-2 修复：通过聚合层隔离 inventory 对 equipment DbService 的直接依赖；失败时返回空数组） */
  async getAllEquipmentTemplates(): Promise<EquipmentItem[]> {
    try {
      return await this.queryWithRetry('getAllEquipmentTemplates', () => equipmentDbService.getAllEquipmentTemplates());
    } catch (err) {
      // P3-125 修复：装备模板查询失败时降级返回空数组
      errorReporter.report(err, 'manual', { context: 'CrossModuleQuery.getAllEquipmentTemplates 失败（重试一次仍失败，降级返回空数组）' });
      return [];
    }
  }
}

/** 跨模块查询服务单例 */
export const crossModuleQuery = new CrossModuleQueryService();
