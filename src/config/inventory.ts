/**
 * 背包/物品相关配置
 *
 * 包含稀有度相关的所有配置常量。
 * 类型定义已移至 modules/inventory/types.ts，此处只保留配置数据。
 */

import type { ItemRarity, RarityConfig } from '../modules/inventory/types';

// ==================== 配置常量 ====================

/**
 * 稀有度配置表
 */
export const RARITY_CONFIG: Record<ItemRarity, RarityConfig> = {
  common: { name: '普通', color: '#ffffff'},
  uncommon: { name: '优秀', color: '#1eff00'},
  rare: { name: '稀有', color: '#0070dd'},
  epic: { name: '史诗', color: '#a335ee'},
  legendary: { name: '传说', color: '#ff8000'}
};

/**
 * 稀有度出售折扣率
 */
export const RARITY_SELL_DISCOUNT: Record<ItemRarity, number> = {
  common: 0.5,
  uncommon: 0.4,
  rare: 0.35,
  epic: 0.3,
  legendary: 0.25
};

/**
 * 稀有度价格倍率
 */
export const RARITY_PRICE_MULTIPLIER: Record<ItemRarity, number> = {
  common: 1,
  uncommon: 2.5,
  rare: 5,
  epic: 15,
  legendary: 50
};

/**
 * 按稀有度计算物品的商店购买价
 *
 * 公式：`round(value × RARITY_PRICE_MULTIPLIER)`。
 * 抽取为纯函数供商店与配置校验器共用，避免两侧各写一份倍率口径
 * （CR-002：分解比例必须按 `computeSellPrice` 折算，校验器需要同一公式）。
 *
 * @param value - 物品 `value` 字段
 * @param rarity - 稀有度
 * @returns 购买价（整数）
 */
export function computeRarityBuyPrice(value: number, rarity: ItemRarity): number {
  return Math.round((value || 0) * (RARITY_PRICE_MULTIPLIER[rarity] ?? 1));
}

/**
 * 按稀有度计算物品的商店出售价
 *
 * 公式：`round(购买价 × RARITY_SELL_DISCOUNT)`，与
 * `shop/service.ts` 的 `computeSellPrice` 完全同源。
 *
 * @param value - 物品 `value` 字段
 * @param rarity - 稀有度
 * @returns 出售价（整数）
 */
export function computeRaritySellPrice(value: number, rarity: ItemRarity): number {
  const buyPrice = computeRarityBuyPrice(value, rarity);
  return Math.round(buyPrice * (RARITY_SELL_DISCOUNT[rarity] ?? 0.5));
}

// ==================== 商店商品生成参数（P14-604 修复：魔法数字提取为配置常量） ====================

/**
 * 单次商店生成的商品数量下限
 *
 * @see src/modules/shop/service.ts generateShopItems
 */
export const SHOP_ITEM_COUNT_MIN = 6;

/**
 * 单次商店生成的商品数量上限（物品池不足时按池大小取）
 *
 * @see src/modules/shop/service.ts generateShopItems
 */
export const SHOP_ITEM_COUNT_MAX = 12;

/**
 * 单件商品库存数量下限
 *
 * @see src/modules/shop/service.ts generateShopItems
 */
export const SHOP_ITEM_QUANTITY_MIN = 1;

/**
 * 单件商品库存数量上限
 *
 * @see src/modules/shop/service.ts generateShopItems
 */
export const SHOP_ITEM_QUANTITY_MAX = 5;

/**
 * 稀有及以上稀有度商品的购买次数上限（BIZ-21）
 *
 * 未列出的稀有度（common/uncommon）不限购。
 *
 * @see src/modules/shop/service.ts getMaxPurchaseCount
 */
export const SHOP_RARITY_PURCHASE_LIMIT: Partial<Record<ItemRarity, number>> = {
  rare: 5,
  epic: 3,
  legendary: 1
};

/**
 * 商店装备可售等级上浮档位（P18-019）
 *
 * 与 P17-011 掉落侧「装备穿戴等级 ≤ 角色等级」同口径收口商店商品生成：
 * 商店只上架 `levelRequirement ≤ 角色等级 + 本档位` 的装备，
 * 保留适度超前购买空间（升级后即可用上），避免把高级装备摆给低级角色当金币陷阱。
 *
 * @see src/modules/shop/service.ts generateShopItems
 */
export const SHOP_LEVEL_OVERBUY_SLACK = 5;

/**
 * 单商店回购物品条目（不同 itemId）数量上限（P15-511）
 *
 * 防止 soldItems 无界增长耗尽内存与持久化空间，超限的出售请求将被拒绝并提示。
 *
 * @see src/modules/shop/store.ts sellItem
 */
export const SHOP_SOLD_ITEMS_MAX_ENTRIES = 100;

/**
 * 单商店回购列表中单个物品的累计数量上限（P15-511）
 *
 * 与条目上限配合，避免单一条目数量无限累加。
 *
 * @see src/modules/shop/store.ts sellItem
 */
export const SHOP_SOLD_ITEM_MAX_QUANTITY = 999;
