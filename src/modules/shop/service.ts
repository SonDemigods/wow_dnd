/**
 * @fileoverview 商店模块核心服务函数（纯函数层）
 * @description 提供商店系统的价格计算、商品生成、角色校验等无副作用的核心逻辑。
 *              所有函数均为纯函数，不依赖 Store 或 DB，不修改参数，仅基于输入计算输出。
 *
 * **职责边界**：
 * - ✅ 价格计算（稀有度倍率 × 基价，买卖价格区分）
 * - ✅ 商品生成（根据商店类型从物品池中随机选取）
 * - ✅ 角色校验（金币是否足够）
 * - ❌ 状态管理（由 Store 负责）
 * - ❌ 数据持久化（由 DB 层负责）
 */

import type { Item } from '@/modules/inventory';
import type { ShopConfig, ShopItem, ShopType } from './types';
import type { Character } from '@/modules/character';
import {
  RARITY_PRICE_MULTIPLIER,
  RARITY_SELL_DISCOUNT,
  SHOP_ITEM_COUNT_MIN,
  SHOP_ITEM_COUNT_MAX,
  SHOP_ITEM_QUANTITY_MIN,
  SHOP_ITEM_QUANTITY_MAX,
  SHOP_RARITY_PURCHASE_LIMIT,
  SHOP_LEVEL_OVERBUY_SLACK
} from '@/config/inventory';
import { defaultRng, type Rng } from '@/utils/rng';
import { isWeaponSubtype } from '@/modules/equipment';

/**
 * 商店分类（P3.3：替代旧 SHOP_TYPE_ITEM_TYPE_MAP）
 *
 * 每个分类含 `id`（唯一标识，供 UI 选中态使用）、`name`（展示名）、
 * `match`（物品匹配谓词，基于判别联合 `kind`+`subtype` 精确匹配）。
 *
 * P3.3 升级：旧版按扁平 `ItemType`（potion/scroll/food/material/weapon/armor）筛选，
 * 新版按判别字段 `kind`+`subtype` 筛选（如 `consumable`+`potion`）。
 * 装备商店区分武器/护甲两组，通过 `isWeaponSubtype` 判定。
 */
export interface ShopCategory {
  /** 分类唯一标识（供 UI selectedCategory 使用） */
  id: string;
  /** 分类展示名 */
  name: string;
  /** 物品匹配谓词：返回 true 表示该物品属于此分类 */
  match: (item: Item) => boolean;
}

/**
 * 商店类型 → 分类列表映射表
 *
 * `Record<ShopType, ShopCategory[]>` 确保每种商店类型都有对应的分类列表，
 * 新增 ShopType 时 TypeScript 会强制要求补充映射，编译期防止遗漏。
 *
 * UI 的分类标签从此表派生（加 "全部" 前缀），物品筛选也复用 `match` 谓词，
 * 消除旧版 ShopPopup 中 `type === selectedCategory` 的硬编码。
 */
export const SHOP_CATEGORIES: Record<ShopType, ShopCategory[]> = {
  // P1-2：general 杂货商店售卖消耗品（药水/卷轴/食物/材料）
  general: [
    { id: 'potion', name: '药水', match: i => i.kind === 'consumable' && i.subtype === 'potion' },
    { id: 'scroll', name: '卷轴', match: i => i.kind === 'consumable' && i.subtype === 'scroll' },
    { id: 'food', name: '食物', match: i => i.kind === 'consumable' && i.subtype === 'food' },
    { id: 'material', name: '材料', match: i => i.kind === 'material' },
  ],
  potion: [
    { id: 'potion', name: '药水', match: i => i.kind === 'consumable' && i.subtype === 'potion' },
  ],
  scroll: [
    { id: 'scroll', name: '卷轴', match: i => i.kind === 'consumable' && i.subtype === 'scroll' },
  ],
  food: [
    { id: 'food', name: '食物', match: i => i.kind === 'consumable' && i.subtype === 'food' },
  ],
  material: [
    { id: 'material', name: '材料', match: i => i.kind === 'material' },
  ],
  // P3-161：装备商店售卖武器和护甲，按子类型分组
  equipment: [
    { id: 'weapon', name: '武器', match: i => i.kind === 'equipment' && isWeaponSubtype(i.subtype) },
    { id: 'armor', name: '护甲', match: i => i.kind === 'equipment' && !isWeaponSubtype(i.subtype) },
  ],
};

/**
 * 判断商店是否收购某类物品（P15-511）
 *
 * 复用 {@link SHOP_CATEGORIES} 的 `match` 谓词，作为收购范围的单一事实来源：
 * 商店只收购其类型分类列表覆盖的物品，UI 筛选与 store 校验共用同一份规则，
 * 避免仅前端过滤导致直接调用 store 时越类出售。
 *
 * @param shopConfig   - 商店配置（提供 `type`）
 * @param itemTemplate - 待出售的物品模板
 * @returns 商店是否收购该物品
 */
export function shopBuysCategory(shopConfig: ShopConfig, itemTemplate: Item): boolean {
  const categories = SHOP_CATEGORIES[shopConfig.type];
  if (!categories) return false;
  return categories.some(cat => cat.match(itemTemplate));
}

/**
 * 计算物品在商店中的标准价格
 *
 * 公式：
 * - 购买价 = `Math.round(基价 × RARITY_PRICE_MULTIPLIER)`
 * - 出售价 = `Math.round(购买价 × RARITY_SELL_DISCOUNT)`
 *
 * 倍率与折扣均来源于 `config/inventory.ts` 的常量，service 层无硬编码，
 * 平衡性调整只需修改 config，无需改动本函数。
 *
 * @param itemTemplate - 物品模板（来自 inventory 模块）
 * @param isBuyPrice   - `true` 返回购买价，`false` 返回出售价，默认为 `true`
 * @returns 计算后的整数价格
 */
export function calculatePrice(itemTemplate: Item, isBuyPrice = true): number {
  const baseValue = itemTemplate.value || 0;
  const rarityMultiplier = getRarityMultiplier(itemTemplate.rarity);
  const buyPrice = Math.round(baseValue * rarityMultiplier);
  if (isBuyPrice) return buyPrice;

  const sellDiscount = getSellDiscount(itemTemplate.rarity);
  return Math.round(buyPrice * sellDiscount);
}

/**
 * 计算物品出售价格
 *
 * {@link calculatePrice} 的语义化包装，固定 isBuyPrice = false。
 * 供 Store 中 {@link sellItem} 和 {@link calculateSellPrice} 统一调用，
 * 避免多处硬编码 false 参数。
 *
 * @param itemTemplate - 物品模板
 * @returns 出售价格（购买价 × RARITY_SELL_DISCOUNT 后取整）
 */
export function computeSellPrice(itemTemplate: Item): number {
  return calculatePrice(itemTemplate, false);
}

/**
 * 检查角色金币是否足够购买物品
 *
 * 纯校验函数，不执行扣款。扣款由 Store 的 `spendGold` 负责。
 *
 * @param character - 角色数据
 * @param price     - 物品价格
 * @returns 金币是否足够
 */
export function canAffordItem(character: Character, price: number): boolean {
  return (character.gold ?? 0) >= price;
}

/**
 * 根据稀有度返回购买价格倍率
 *
 * 倍率来源于 `config/inventory.ts` 的 `RARITY_PRICE_MULTIPLIER`，
 * 平衡性调整只需修改 config，service 层无硬编码。
 *
 * @param rarity - 稀有度字符串（common / uncommon / rare / epic / legendary）
 * @returns 对应的倍率，未识别的稀有度返回 1.0 作为容错
 */
function getRarityMultiplier(rarity: string): number {
  const multipliers = RARITY_PRICE_MULTIPLIER as Record<string, number>;
  return multipliers[rarity] ?? 1.0;
}

/**
 * 根据稀有度返回出售折扣率
 *
 * 折扣来源于 `config/inventory.ts` 的 `RARITY_SELL_DISCOUNT`，
 * 稀有度越高折扣越低，避免玩家靠出售稀有装备套利。
 *
 * @param rarity - 稀有度字符串（common / uncommon / rare / epic / legendary）
 * @returns 对应的折扣率，未识别的稀有度返回 0.5 作为容错
 */
function getSellDiscount(rarity: string): number {
  const discounts = RARITY_SELL_DISCOUNT as Record<string, number>;
  return discounts[rarity] ?? 0.5;
}

/**
 * 按角色可穿戴等级过滤商店物品池（P18-019）
 *
 * - 装备：仅保留 `levelRequirement ≤ 角色等级 + SHOP_LEVEL_OVERBUY_SLACK`，
 *   保留适度超前购买空间（升几级即可用上），但不摆出永久用不上的高级货
 * - 非装备（消耗品 / 材料 / 任务物 / 杂项）：不过滤，补给与收集物与等级无关
 * - 过滤后货架会空时回退到未过滤池：宁可摆出高级装备，也不能让商店整店空转
 *
 * @param items - 已按商店分类匹配的物品池
 * @param characterLevel - 角色等级，未传（无角色语境）时不做过滤
 * @returns 过滤后的物品池
 */
function filterByWearableLevel(items: Item[], characterLevel?: number): Item[] {
  if (characterLevel === undefined) return items;
  const ceiling = characterLevel + SHOP_LEVEL_OVERBUY_SLACK;
  const kept = items.filter(item => item.kind !== 'equipment' || (item.levelRequirement ?? 0) <= ceiling);
  return kept.length > 0 ? kept : items;
}

/**
 * 为指定商店生成商品列表
 *
 * 算法流程：
 * 1. 通过 {@link SHOP_CATEGORIES} 获取该商店的分类列表（含 match 谓词）
 * 2. 从物品池中筛选匹配任一分类的模板
 * 3. 随机抽取 SHOP_ITEM_COUNT_MIN~SHOP_ITEM_COUNT_MAX 件物品（不足时全取）
 * 4. 每件物品调用 {@link calculatePrice} 计算购买价
 * 5. 随机生成 SHOP_ITEM_QUANTITY_MIN~SHOP_ITEM_QUANTITY_MAX 的库存数量
 * 6. BIZ-21：稀有及以上商品携带 `maxPurchaseCount` 限制购买次数，`purchasedCount` 初始化为 0
 *
 * P14-604 修复：商品数量、库存数量的上下限均为 `config/inventory.ts` 配置常量，
 * service 层无硬编码，平衡性调整只需修改 config。
 *
 * P3.3：旧版用 `SHOP_TYPE_ITEM_TYPE_MAP[type].includes(item.type)` 按扁平 ItemType 筛选，
 * 新版用 `SHOP_CATEGORIES[type].some(cat => cat.match(item))` 按判别联合 kind+subtype 筛选。
 *
 * @param shopConfig    - 商店配置
 * @param allItems      - 所有物品模板列表
 * @param rng           - 随机数生成器，默认 `defaultRng`。传入确定性 RNG 可复现商品列表
 * @param characterLevel - 角色等级（P18-019：装备商品按可穿戴等级过滤），缺省不做等级过滤
 * @returns 生成的商品列表，物品池为空时返回空数组
 */
export function generateShopItems(
  shopConfig: ShopConfig,
  allItems: Item[],
  rng: Rng = defaultRng,
  characterLevel?: number
): ShopItem[] {
  const categories = SHOP_CATEGORIES[shopConfig.type];

  // 筛选出该商店可售分类的物品模板（匹配任一分类即入选）
  const matched = allItems.filter(item =>
    categories.some(cat => cat.match(item))
  );
  // P18-019 修复：装备商品按角色可穿戴等级过滤，与 P17-011 掉落侧同口径。
  // 原实现只看分类不看等级，铁匠铺会把 20 级史诗装备摆给 1 级角色且可购买，
  // 玩家花光金币买回永久用不上的装备（金币陷阱），商店侧零提示零门禁。
  const availableItems = filterByWearableLevel(matched, characterLevel);

  // 随机选择商品（数量区间取自配置常量 SHOP_ITEM_COUNT_MIN/MAX，物品池不足时按池大小取）
  const count = Math.min(rng.int(SHOP_ITEM_COUNT_MIN, SHOP_ITEM_COUNT_MAX), availableItems.length);
  // BIZ-8：使用 Fisher-Yates 洗牌算法，避免 sort(random) 分布不均匀（阶段十二：复用 rng.shuffle）
  const shuffled = rng.shuffle(availableItems);
  const selected = shuffled.slice(0, count);

  // 生成商品列表
  return selected.map(item => {
    const shopItem: ShopItem = {
      itemId: item.id,
      price: calculatePrice(item, true),
      quantity: Math.max(
        SHOP_ITEM_QUANTITY_MIN,
        rng.int(SHOP_ITEM_QUANTITY_MIN, SHOP_ITEM_QUANTITY_MAX)
      ),
    };
    // BIZ-21：为稀有及以上商品设置购买次数上限，防止玩家囤积稀有物品
    const maxPurchaseCount = getMaxPurchaseCount(item.rarity);
    if (maxPurchaseCount !== undefined) {
      shopItem.maxPurchaseCount = maxPurchaseCount;
      shopItem.purchasedCount = 0;
    }
    return shopItem;
  });
}

/**
 * 根据稀有度返回购买次数上限（BIZ-21）
 *
 * 稀有及以上商品限制购买次数，防止玩家囤积稀有物品：
 * - rare（稀有）     : 5 次
 * - epic（史诗）     : 3 次
 * - legendary（传说）: 1 次
 * - 其他             : 不限制（返回 undefined）
 *
 * P14-604 修复：上限表提取至 config/inventory.ts 的 SHOP_RARITY_PURCHASE_LIMIT，
 * 平衡性调整只需修改 config，service 层无硬编码。
 *
 * @param rarity - 物品稀有度
 * @returns 购买次数上限，未定义表示不限制
 */
function getMaxPurchaseCount(rarity: string): number | undefined {
  const limits = SHOP_RARITY_PURCHASE_LIMIT as Partial<Record<string, number>>;
  return limits[rarity];
}
