/**
 * @fileoverview 商店模块数据持久化层
 * @description 封装商店相关数据的 IndexedDB 操作，提供带重试机制的异步读写能力。
 *              所有方法通过 {@link dbService.withRetry} 包裹，确保并发写入安全。
 *
 * **存储表说明**：
 * - `config_shops`            — 商店配置（静态数据，种子 → DB 单向同步）
 * - `runtime_shopItems`       — 商店当前商品 + lastRefresh 时间戳（BIZ-20）
 * - `runtime_shopSoldItems`   — 商店回购列表（BIZ-16，页面刷新后恢复）
 *
 * P3-116 修复：currentShopId 的 GameState 操作已迁移到 GameStore，
 * 本模块不再直接访问 runtime_gameState 表。
 *
 * **数据流向**：
 * ```
 * 种子 SHOPS → saveShopConfig() → config_shops 表
 *                              → getAllShopConfigs() → Store.shops
 *
 * generateShopItems() → saveShopItems() → runtime_shopItems 表
 *                                       → getShopItems() → Store.currentItems
 * ```
 */

import { db as gameDb, dbService } from '@/modules/data/core';
import type { ShopConfig, ShopItem, ShopItemsStorage, ShopSoldItemsStorage, SoldItemEntry } from './types';
import { toRawData } from '../../utils';

/**
 * 浅拷贝商店配置
 *
 * 每次写入 IndexedDB 前创建副本，避免源对象被 Vue 响应式 Proxy 包装后
 * 导致 IndexedDB DataCloneError，也防止多处引用同一对象产生的意外联动修改。
 * 使用展开运算符确保未来新增字段不会被遗漏。
 *
 * @param config - 商店配置
 * @returns 浅拷贝副本
 */
function cloneShopConfig(config: ShopConfig): ShopConfig {
  return { ...config };
}

/**
 * 判断运行时表行记录是否对指定角色可见（P15-513 多角色隔离）
 *
 * 过滤规则（字段 + 过滤方案，不改动表主键结构）：
 * - 查询未指定角色（characterId 为空）→ 全部可见（兼容启动早期等无角色上下文读写）；
 * - 旧行无 characterId → 视为公共可读（迁移兼容，存量数据对所有人可见）；
 * - 其余情况要求行归属角色与查询角色一致。
 *
 * @param row         - 行记录（可能携带 characterId 归属字段）
 * @param characterId - 查询角色 ID，未指定时不做过滤
 * @returns 该行是否对查询方可见
 */
function isRowOwnedBy(row: { characterId?: string }, characterId?: string): boolean {
  if (!characterId) return true;
  if (!row.characterId) return true;
  return row.characterId === characterId;
}

/**
 * 商店数据层服务
 *
 * 所有异步方法均通过 {@link dbService.withRetry} 包裹，IndexedDB 事务
 * 冲突时自动重试（最多 3 次），避免并发操作导致的写入失败。
 */
export class ShopDbService {

  /**
   * 保存（新增或覆盖）单个商店配置
   *
   * @param config - 商店配置对象
   */
  async saveShopConfig(config: ShopConfig): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_shops.put(cloneShopConfig(config));
    });
  }

  /**
   * 根据 ID 获取单个商店配置
   *
   * @param shopId - 商店ID
   * @returns 商店配置，不存在时返回 null
   */
  async getShopConfig(shopId: string): Promise<ShopConfig | null> {
    return dbService.withRetry(async () => {
      const result = await gameDb.config_shops.get(shopId) as ShopConfig | undefined;
      if (!result) return null;
      return cloneShopConfig(result);
    });
  }

  /**
   * 获取全部商店配置
   *
   * @returns 商店配置列表（可能为空数组）
   */
  async getAllShopConfigs(): Promise<ShopConfig[]> {
    return dbService.withRetry(async () => {
      const results = await gameDb.config_shops.toArray() as ShopConfig[];
      return results.map(result => cloneShopConfig(result));
    });
  }

  /**
   * 删除指定商店配置
   *
   * @param shopId - 商店ID
   */
  async deleteShopConfig(shopId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_shops.delete(shopId);
    });
  }

  /**
   * 清空全部商店配置
   */
  async clearAllShopConfigs(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_shops.clear();
    });
  }

  /**
   * 保存商店当前商品列表
   *
   * 内部通过 {@link toRawData} 对数据做 JSON 序列化/反序列化，
   * 彻底剥离 Vue 响应式 Proxy 包装，避免 IndexedDB 写入失败。
   *
   * BIZ-20：新增可选 `lastRefresh` 参数，调用方可传入与内存中一致的时间戳，
   * 确保刷新计时器在内存与 DB 间保持一致；未传入时回退到 `Date.now()`。
   * P15-513：新增可选 `characterId` 参数，写入行记录的归属角色，供读取时按角色过滤。
   *
   * @param shopId      - 商店ID
   * @param items       - 商品列表
   * @param lastRefresh - 上次刷新时间戳（可选），未传入则使用当前时间
   * @param characterId - 归属角色ID（可选，P15-513），未传入时行记录不带归属
   */
  async saveShopItems(shopId: string, items: ShopItem[], lastRefresh?: number, characterId?: string): Promise<void> {
    await dbService.withRetry(async () => {
      // JSON 序列化去除 Vue/Proxy 包装，避免 IndexedDB DataCloneError
      const cleanData = toRawData({
        shopId,
        items,
        lastRefresh: lastRefresh ?? Date.now(),
        characterId
      });
      await gameDb.runtime_shopItems.put(cleanData);
    });
  }

  /**
   * 获取商店当前商品列表
   *
   * P15-513：传入 characterId 时按角色过滤，非本角色的行视为不存在（返回 null）。
   *
   * @param shopId      - 商店ID
   * @param characterId - 查询角色ID（可选，不传则不做角色过滤）
   * @returns 商品列表，不存在或不属于该角色时返回 null
   */
  async getShopItems(shopId: string, characterId?: string): Promise<ShopItem[] | null> {
    return dbService.withRetry(async () => {
      const result = await gameDb.runtime_shopItems.get(shopId) as ShopItemsStorage | undefined;
      if (!result || !isRowOwnedBy(result, characterId)) return null;
      return result.items;
    });
  }

  /**
   * 获取商店商品完整存储记录（包含 lastRefresh 元数据）
   *
   * BIZ-20：用于在加载商品时同步恢复刷新时间戳，避免页面刷新后刷新检查被跳过。
   * P15-513：传入 characterId 时按角色过滤，非本角色的行视为不存在（返回 null）。
   *
   * @param shopId      - 商店ID
   * @param characterId - 查询角色ID（可选，不传则不做角色过滤）
   * @returns 存储记录，不存在或不属于该角色时返回 null
   */
  async getShopItemsStorage(shopId: string, characterId?: string): Promise<ShopItemsStorage | null> {
    return dbService.withRetry(async () => {
      const result = await gameDb.runtime_shopItems.get(shopId) as ShopItemsStorage | undefined;
      if (!result || !isRowOwnedBy(result, characterId)) return null;
      return result;
    });
  }

  /**
   * 获取全部商店商品存储记录（init 恢复用）
   *
   * BIZ-20：在应用启动时一次性恢复所有商店的 lastRefresh 时间戳。
   * P15-513：传入 characterId 时仅返回本角色与公共（旧数据）行。
   *
   * @param characterId - 查询角色ID（可选，不传则不做角色过滤）
   * @returns 存储记录列表
   */
  async getAllShopItemsStorage(characterId?: string): Promise<ShopItemsStorage[]> {
    return dbService.withRetry(async () => {
      const rows = await gameDb.runtime_shopItems.toArray() as ShopItemsStorage[];
      return rows.filter(row => isRowOwnedBy(row, characterId));
    });
  }

  /**
   * 删除指定商店的商品数据
   *
   * @param shopId - 商店ID
   */
  async deleteShopItems(shopId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopItems.delete(shopId);
    });
  }

  /**
   * 清空全部商店商品数据
   */
  async clearAllShopItems(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopItems.clear();
    });
  }

  // ==================== 回购列表持久化（BIZ-16）====================

  /**
   * 保存指定商店的回购列表
   *
   * BIZ-16：将玩家出售给商店的物品持久化到 IndexedDB `runtime_shopSoldItems` 表，
   * 页面刷新后可通过 {@link getSoldItems} / {@link getAllSoldItems} 恢复到内存 Map。
   * P15-513：新增可选 `characterId` 参数，写入行记录的归属角色，供读取时按角色过滤。
   *
   * @param shopId      - 商店ID
   * @param soldItems   - 回购物品列表（可为空数组，表示清空该商店的回购列表）
   * @param characterId - 归属角色ID（可选，P15-513），未传入时行记录不带归属
   */
  async saveSoldItems(shopId: string, soldItems: SoldItemEntry[], characterId?: string): Promise<void> {
    await dbService.withRetry(async () => {
      const cleanData = toRawData({ shopId, soldItems, characterId });
      await gameDb.runtime_shopSoldItems.put(cleanData);
    });
  }

  /**
   * 获取指定商店的回购列表
   *
   * P15-513：传入 characterId 时按角色过滤，非本角色的行视为不存在（返回空数组）。
   *
   * @param shopId      - 商店ID
   * @param characterId - 查询角色ID（可选，不传则不做角色过滤）
   * @returns 回购物品列表，不存在或不属于该角色时返回空数组
   */
  async getSoldItems(shopId: string, characterId?: string): Promise<SoldItemEntry[]> {
    return dbService.withRetry(async () => {
      const result = await gameDb.runtime_shopSoldItems.get(shopId) as ShopSoldItemsStorage | undefined;
      if (!result || !isRowOwnedBy(result, characterId)) return [];
      return result.soldItems;
    });
  }

  /**
   * 获取全部商店的回购列表（init 恢复用）
   *
   * BIZ-16：在应用启动时一次性恢复所有商店的回购列表到内存 Map。
   * P15-513：传入 characterId 时仅返回本角色与公共（旧数据）行。
   *
   * @param characterId - 查询角色ID（可选，不传则不做角色过滤）
   * @returns 回购列表存储记录数组
   */
  async getAllSoldItems(characterId?: string): Promise<ShopSoldItemsStorage[]> {
    return dbService.withRetry(async () => {
      const rows = await gameDb.runtime_shopSoldItems.toArray() as ShopSoldItemsStorage[];
      return rows.filter(row => isRowOwnedBy(row, characterId));
    });
  }

  /**
   * 清空全部商店回购列表数据
   *
   * 在 `reset`（新游戏/清档）时调用。
   */
  async clearAllSoldItems(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopSoldItems.clear();
    });
  }

  // P3-116：saveCurrentShopId / getCurrentShopId 已迁移到 GameStore，本模块不再持有这两个方法
}

/**
 * 商店数据层单例
 *
 * 全局唯一实例，由 Store 统一引用。
 */
export const shopDbService = new ShopDbService();
