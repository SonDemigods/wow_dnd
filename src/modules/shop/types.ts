/**
 * @fileoverview 商店模块类型定义
 * @description 定义商店系统的核心数据结构，包括商店配置、商品、展示商品、
 *              存储格式和回购条目。所有类型均复用 inventory 模块的基础类型
 *              （ItemType / ItemRarity / ItemEffect）以保持体系一致性。
 * @module shop
 */

import type { ItemRarity, ItemEffect } from '@/modules/inventory';
import type { ItemKind } from '@/modules/item';

/**
 * 商店类型（联合类型字面量）
 *
 * 决定商店可售物品的类别范围，与 {@link SHOP_TYPE_ITEM_TYPE_MAP} 一一对应。
 * 外部新增商店配置时，必须使用此联合类型中的值，编译期即可校验。
 *
 * - `general`   — 杂货类（药水、卷轴、食物、材料）
 * - `potion`    — 药水类（药水、消耗品）
 * - `scroll`    — 卷轴类（卷轴、消耗品）
 * - `food`      — 食品类（食物、消耗品）
 * - `material`  — 材料类（材料、消耗品）
 * - `equipment` — 装备类（武器、护甲）
 */
export type ShopType = 'general' | 'potion' | 'scroll' | 'food' | 'material' | 'equipment';

/**
 * 商店配置
 *
 * 定义单个商店的静态属性。数据来源为硬编码种子数据（{@link SHOPS}），
 * 首次运行时写入 IndexedDB，后续从 DB 读取并支持运行时修改（如管理后台）。
 * 持久化时通过 {@link cloneShopConfig} 浅拷贝防止共享引用。
 *
 * @property {string} id - 商店唯一标识（如 'general_goods'）
 * @property {string} name - 商店名称，显示给玩家
 * @property {ShopType} type - 商店类型，决定可售商品类别范围
 * @property {string} icon - 商店图标标识（Iconify 格式）
 * @property {number} refreshInterval - 商品自动刷新间隔（毫秒），0 表示不自动刷新
 * @property {string} [locationId] - 商店所属地点 ID（可选），用于关联商店与地图地点。P3-134 修复
 *
 * @see cloneShopConfig 写入 DB 前通过此函数创建浅拷贝
 * @see SHOPS 硬编码种子数据
 */
export interface ShopConfig {
  id: string;
  name: string;
  type: ShopType;
  icon: string;
  refreshInterval: number;
  /** 商店所属地点 ID（可选），用于关联商店与地图地点。P3-134 修复 */
  locationId?: string;
}

/**
 * 商店商品（运行时库存条目）
 *
 * 表示商店中当前可购买的单个商品行。可能来源于：
 * 1. 系统自动生成（通过 {@link generateShopItems} 根据商店类型随机产出）
 * 2. 玩家出售回购（写入 {@link soldItems} Map，与生成商品合并展示）
 *
 * 购买操作（{@link buyItem}）会扣减 quantity，归零后从列表移除。
 *
 * BIZ-21：生成商品可选携带 `maxPurchaseCount` 限制单商品购买次数，
 * `purchasedCount` 在购买时累计并随商品列表持久化，达到上限后阻止继续购买。
 * 回购物品不携带这两个字段（其可购买次数由 quantity 自然限制）。
 *
 * @property {string} itemId - 物品ID，对应 inventory 模块中的 Item.id
 * @property {number} price - 当前售价（已根据稀有度倍率计算）
 * @property {number} quantity - 库存数量，回购物品为可回购累计数量
 * @property {number} [maxPurchaseCount] - 购买次数上限（可选），用于限制稀有商品。未定义表示不限制
 * @property {number} [purchasedCount] - 已购买次数（运行时维护），达到 maxPurchaseCount 时阻止购买
 *
 * @see generateShopItems 自动生成商品列表
 * @see buyItem 购买时扣减 quantity 并累计 purchasedCount
 */
export interface ShopItem {
  itemId: string;
  price: number;
  quantity: number;
  /** 购买次数上限（可选），用于限制稀有商品的购买次数。未定义表示不限制。 */
  maxPurchaseCount?: number;
  /** 已购买次数（运行时维护），达到 maxPurchaseCount 时阻止购买。随商品列表持久化。 */
  purchasedCount?: number;
  /**
   * 回购行键（C3 / REQ-011-4）：`itemId#附魔指纹`
   *
   * 仅回购行走此字段；生成商品为 undefined。同 itemId 不同附魔必须分行，
   * 购买时按本键定位具体那一行，避免买错附魔状态。
   */
  soldKey?: string;
  /** 回购行的附魔快照（用于还原实例与展示） */
  enchant?: import('@/modules/enchant/types').EnchantInstance | null;
  /** 回购行的实例 ID（用于还原背包条目） */
  instanceId?: string;
}

/**
 * 商店展示商品（UI 渲染用）
 *
 * 将 {@link ShopItem} 的库存信息与 {@link Item} 模板的详情字段合并，
 * 供 ShopPopup 等组件直接渲染，无需额外查询物品详情。
 * 由 {@link mergeItems} 函数生成，不在 DB 中单独存储。
 *
 * P3.3 升级：旧 `type: ItemType` 改为 `kind: ItemKind` + `typeName: string`
 * （预计算的显示名，UI 直接渲染无需再查 typeRegistry）；旧 `effect?: ItemEffect`
 * （单效果）改为 `effects?: ItemEffect[]`（多效果数组）。
 *
 * @property {string} id - 展示唯一标识（用于 v-for key，通常等于 itemId）
 * @property {string} itemId - 物品ID
 * @property {string} name - 物品名称
 * @property {ItemKind} kind - 物品大类（判别字段，P3.3 替代旧 type）
 * @property {string} typeName - 物品类型显示名（预计算，供 UI 直接渲染）
 * @property {ItemRarity} quality - 稀有度，复用 inventory 的 ItemRarity
 * @property {string} icon - 物品图标
 * @property {string} description - 物品描述文本
 * @property {number} price - 当前售价
 * @property {number} quantity - 库存数量
 * @property {ItemEffect[]} [effects] - 物品效果列表（可选，P3.3 替代旧单 effect）
 *
 * @see mergeItems 生成此类型的函数
 */
export interface ShopDisplayItem {
  id: string;
  itemId: string;
  name: string;
  kind: ItemKind;
  typeName: string;
  quality: ItemRarity;
  icon: string;
  description: string;
  price: number;
  quantity: number;
  effects?: ItemEffect[];
  /** C3：回购行键（同 itemId 多附魔行时用于精确定位） */
  soldKey?: string;
  /** C3：回购行附魔快照（展示「装备名·附魔名」） */
  enchant?: import('@/modules/enchant/types').EnchantInstance | null;
}

// ============================================================================
// 存储/持久化接口
// ============================================================================

/**
 * 商店商品持久化格式
 *
 * 存储在 IndexedDB `runtime_shopItemsByChar` 表中，主键为复合键 `[characterId+shopId]`（P16-001）。
 * `lastRefresh` 记录上次生成时间戳，用于判断是否超过 {@link ShopConfig.refreshInterval}
 * 并触发自动刷新。
 *
 * @property {string} shopId - 商店ID，复合主键的第二段
 * @property {ShopItem[]} items - 商品列表
 * @property {number} lastRefresh - 上次生成时间戳（Date.now()）
 * @property {string} [characterId] - 归属角色ID（P16-001 复合主键第一段）；
 *              无角色上下文与 P15-513 之前的存量公共行统一落 ''
 *
 * @see shopDbService.saveShopItems 写入此格式到 DB
 * @see shopDbService.getShopItems 从 DB 读取此格式
 */
export interface ShopItemsStorage {
  shopId: string;
  items: ShopItem[];
  lastRefresh: number;
  /** P15-513：记录该商品记录归属的角色，读取时按角色过滤，避免多角色串用库存/限购计数 */
  characterId?: string;
}

/**
 * 商店回购列表持久化格式（BIZ-16）
 *
 * 存储在 IndexedDB `runtime_shopSoldItems` 表中，以 shopId 为主键。
 * 每个商店一条记录，包含该商店的全部回购物品列表。
 * 页面刷新后通过 {@link ShopDbService.getAllSoldItems} 恢复到内存 Map。
 *
 * @property {string} shopId - 商店ID，作为主键
 * @property {SoldItemEntry[]} soldItems - 回购物品列表
 * @property {string} [characterId] - 归属角色ID（P15-513），用于多角色读写隔离；旧行缺省视为公共
 *
 * @see shopDbService.saveSoldItems 写入此格式到 DB
 * @see shopDbService.getSoldItems 从 DB 读取此格式
 */
export interface ShopSoldItemsStorage {
  shopId: string;
  soldItems: SoldItemEntry[];
  /** P15-513：记录该回购记录归属的角色，读取时按角色过滤，避免多角色串用回购物品 */
  characterId?: string;
}

/**
 * 回购条目
 *
 * 玩家向商店出售物品时记录，按 `shopId → itemId` 二级 Map 组织。
 * quantity 跟踪可回购的累计数量（同物品多次出售会合并）。
 * 玩家可在当前会话中按出售原价回购，商店关闭后回购列表保留在内存中。
 *
 * @property {string} itemId - 物品ID
 * @property {number} price - 出售时的单价（回购时以此价格买回）
 * @property {number} quantity - 可回购的累计数量
 *
 * @see sellItem 出售物品时写入此条目
 * @see buyItem 回购路径从 soldItems Map 中读取此条目
 */
export interface SoldItemEntry {
  itemId: string;
  price: number;
  quantity: number;
  /** C3：出售时的装备实例 ID（回购还原用，未附魔也保留） */
  instanceId?: string;
  /** C3：出售时的附魔快照（DQ-009 B：回购保留附魔） */
  enchant?: import('@/modules/enchant/types').EnchantInstance | null;
}
