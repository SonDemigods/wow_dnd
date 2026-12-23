/**
 * @fileoverview 商店模块数据持久化层
 * @description 封装商店相关数据的 IndexedDB 操作，提供带重试机制的异步读写能力。
 *              所有方法通过 {@link dbService.withRetry} 包裹，确保并发写入安全。
 *
 * **存储表说明**：
 * - `config_shops`                   — 商店配置（静态数据，种子 → DB 单向同步）
 * - `runtime_shopItemsByChar`        — 商店当前商品 + lastRefresh 时间戳（BIZ-20），
 *   复合主键 `[characterId+shopId]`（P16-001）
 * - `runtime_shopSoldItemsByChar`    — 商店回购列表（BIZ-16，页面刷新后恢复），
 *   复合主键 `[characterId+shopId]`（P16-001）
 *
 * P3-116 修复：currentShopId 的 GameState 操作已迁移到 GameStore，
 * 本模块不再直接访问 runtime_gameState 表。
 *
 * **数据流向**：
 * ```
 * 种子 SHOPS → saveShopConfig() → config_shops 表
 *                              → getAllShopConfigs() → Store.shops
 *
 * generateShopItems() → saveShopItems() → runtime_shopItemsByChar 表
 *                                       → getShopItems() → Store.currentItems
 * ```
 */

import { db as gameDb, dbService } from '@/modules/data';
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
 * 公共（无角色归属）行的归属键（P16-001）
 *
 * 复合主键 `[characterId+shopId]` 要求两个键字段均非 undefined，
 * 因此 P15-513 之前写入的无归属旧行统一以 '' 作为归属角色落键。
 */
const PUBLIC_OWNER = '';

/**
 * 构造商店运行时行的复合主键（P16-001 多角色隔离）
 *
 * 无角色上下文（启动早期等）的读写归入 {@link PUBLIC_OWNER} 键，
 * 与具体角色的行天然分离，不会再互相覆盖。
 *
 * @param characterId - 归属角色 ID，未指定时落公共键
 * @param shopId      - 商店 ID
 * @returns Dexie 复合主键
 */
function shopRowKey(characterId: string | undefined, shopId: string): [string, string] {
  return [characterId ?? PUBLIC_OWNER, shopId];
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
   * P16-001：以 `[characterId+shopId]` 复合主键写入，不同角色各占一行，
   * 彻底消除"角色 B 开店即整行覆盖角色 A"的数据销毁。
   *
   * @param shopId      - 商店ID
   * @param items       - 商品列表
   * @param lastRefresh - 上次刷新时间戳（可选），未传入则使用当前时间
   * @param characterId - 归属角色ID（可选），未传入时落公共键（无角色上下文场景）
   */
  async saveShopItems(shopId: string, items: ShopItem[], lastRefresh?: number, characterId?: string): Promise<void> {
    await dbService.withRetry(async () => {
      // JSON 序列化去除 Vue/Proxy 包装，避免 IndexedDB DataCloneError
      const cleanData = toRawData({
        characterId: characterId ?? PUBLIC_OWNER,
        shopId,
        items,
        lastRefresh: lastRefresh ?? Date.now()
      });
      await gameDb.runtime_shopItemsByChar.put(cleanData);
    });
  }

  /**
   * 获取商店当前商品列表
   *
   * @param shopId      - 商店ID
   * @param characterId - 查询角色ID（可选，不传则读公共键行）
   * @returns 商品列表，不存在时返回 null
   */
  async getShopItems(shopId: string, characterId?: string): Promise<ShopItem[] | null> {
    const storage = await this.getShopItemsStorage(shopId, characterId);
    return storage ? storage.items : null;
  }

  /**
   * 获取商店商品完整存储记录（包含 lastRefresh 元数据）
   *
   * BIZ-20：用于在加载商品时同步恢复刷新时间戳，避免页面刷新后刷新检查被跳过。
   * P16-001：按复合主键精确取本角色行；自有行缺失时回落无归属公共行
   * （P15-513 之前的存量数据），保留旧数据可读语义，而调用方再次写入时
   * 会按当前角色另存副本（copy-on-write）。
   *
   * @param shopId      - 商店ID
   * @param characterId - 查询角色ID（可选，不传则读公共键行）
   * @returns 存储记录，不存在时返回 null
   */
  async getShopItemsStorage(shopId: string, characterId?: string): Promise<ShopItemsStorage | null> {
    return dbService.withRetry(async () => {
      const table = gameDb.runtime_shopItemsByChar;
      const own = await table.get(shopRowKey(characterId, shopId)) as ShopItemsStorage | undefined;
      if (own) return own;
      if (!characterId) return null;
      const legacy = await table.get(shopRowKey(undefined, shopId)) as ShopItemsStorage | undefined;
      return legacy ?? null;
    });
  }

  /**
   * 获取全部商店商品存储记录（init 恢复用）
   *
   * BIZ-20：在应用启动时一次性恢复所有商店的 lastRefresh 时间戳。
   * P16-001：传入 characterId 时仅返回本角色行与无归属公共行（存量兼容）。
   *
   * @param characterId - 查询角色ID（可选，不传则返回全表）
   * @returns 存储记录列表
   */
  async getAllShopItemsStorage(characterId?: string): Promise<ShopItemsStorage[]> {
    return dbService.withRetry(async () => {
      const table = gameDb.runtime_shopItemsByChar;
      if (!characterId) {
        return await table.toArray() as ShopItemsStorage[];
      }
      return await table.where('characterId').anyOf([characterId, PUBLIC_OWNER]).toArray() as ShopItemsStorage[];
    });
  }

  /**
   * 删除指定商店的商品数据
   *
   * @param shopId      - 商店ID
   * @param characterId - 归属角色ID（可选，不传则删公共键行）
   */
  async deleteShopItems(shopId: string, characterId?: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopItemsByChar.delete(shopRowKey(characterId, shopId));
    });
  }

  /**
   * 清空全部商店商品数据
   */
  async clearAllShopItems(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopItemsByChar.clear();
    });
  }

  // ==================== 回购列表持久化（BIZ-16）====================

  /**
   * 保存指定商店的回购列表
   *
   * BIZ-16：将玩家出售给商店的物品持久化到 IndexedDB `runtime_shopSoldItemsByChar` 表，
   * 页面刷新后可通过 {@link getSoldItems} / {@link getAllSoldItems} 恢复到内存 Map。
   * P16-001：以 `[characterId+shopId]` 复合主键写入。回购记录是出售后物品的唯一副本，
   * 原单 shopId 主键下被其他角色整行覆盖即等于物品被销毁，故必须按角色分行。
   *
   * @param shopId      - 商店ID
   * @param soldItems   - 回购物品列表（可为空数组，表示清空该商店的回购列表）
   * @param characterId - 归属角色ID（可选），未传入时落公共键（无角色上下文场景）
   */
  async saveSoldItems(shopId: string, soldItems: SoldItemEntry[], characterId?: string): Promise<void> {
    await dbService.withRetry(async () => {
      const cleanData = toRawData({ characterId: characterId ?? PUBLIC_OWNER, shopId, soldItems });
      await gameDb.runtime_shopSoldItemsByChar.put(cleanData);
    });
  }

  /**
   * 获取指定商店的回购列表
   *
   * P16-001：按复合主键取本角色行，自有行缺失时回落无归属公共行（存量兼容）。
   *
   * @param shopId      - 商店ID
   * @param characterId - 查询角色ID（可选，不传则读公共键行）
   * @returns 回购物品列表，不存在时返回空数组
   */
  async getSoldItems(shopId: string, characterId?: string): Promise<SoldItemEntry[]> {
    return dbService.withRetry(async () => {
      const table = gameDb.runtime_shopSoldItemsByChar;
      const own = await table.get(shopRowKey(characterId, shopId)) as ShopSoldItemsStorage | undefined;
      if (own) return own.soldItems;
      if (!characterId) return [];
      const legacy = await table.get(shopRowKey(undefined, shopId)) as ShopSoldItemsStorage | undefined;
      return legacy?.soldItems ?? [];
    });
  }

  /**
   * 获取全部商店的回购列表（init 恢复用）
   *
   * BIZ-16：在应用启动时一次性恢复所有商店的回购列表到内存 Map。
   * P16-001：传入 characterId 时仅返回本角色行与无归属公共行（存量兼容）。
   *
   * @param characterId - 查询角色ID（可选，不传则返回全表）
   * @returns 回购列表存储记录数组
   */
  async getAllSoldItems(characterId?: string): Promise<ShopSoldItemsStorage[]> {
    return dbService.withRetry(async () => {
      const table = gameDb.runtime_shopSoldItemsByChar;
      if (!characterId) {
        return await table.toArray() as ShopSoldItemsStorage[];
      }
      return await table.where('characterId').anyOf([characterId, PUBLIC_OWNER]).toArray() as ShopSoldItemsStorage[];
    });
  }

  /**
   * 清空全部商店回购列表数据
   *
   * 在 `reset`（新游戏/清档）时调用。
   */
  async clearAllSoldItems(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopSoldItemsByChar.clear();
    });
  }

  /**
   * 删除某角色的全部商店运行时数据（P19-023：角色删除级联用）
   *
   * P16-001 把 `runtime_shopItemsByChar` / `runtime_shopSoldItemsByChar` 改成
   * `[characterId+shopId]` 复合主键后，`cascadeDeleteCharacter` 的级联清单未同步，
   * 商品快照与回购清单永久残留且无回收路径。
   *
   * 只删本角色的行，**不动无归属公共行**（`PUBLIC_OWNER` 行是存量公共数据、为所有角色共享，
   * 删掉会误伤其他角色）。
   *
   * @param characterId - 归属角色 ID
   */
  async deleteCharacterShopData(characterId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_shopItemsByChar.where('characterId').equals(characterId).delete();
      await gameDb.runtime_shopSoldItemsByChar.where('characterId').equals(characterId).delete();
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
