/**
 * 掉落系统配置常量
 *
 * 普通怪物掉落由区域等级决定，从区域掉落池中按稀有度权重随机选取。
 * Boss 使用自身 inline drops，不受此配置影响。
 *
 * @module config/loot
 */

import type { ItemRarity } from '@/modules/item/types';

/** 普通怪物每次击杀的掉落触发概率 */
export const MONSTER_DROP_CHANCE = 0.15;

/** 掉落类别权重（掉落触发时按权重随机选择类别）
 *
 * P17-009：装备权重 15→30（装备掉率 2.25%→4.5%/杀），
 * 降低装备获取对商店的依赖、增强掉落正反馈；消耗品相应 60→45，材料保持 25。
 * 与商店价格曲线的统一标定留待经济重平衡统一处理。
 */
export const DROP_CATEGORY_WEIGHTS = {
  consumable: 45,
  material: 25,
  equipment: 30,
} as const;

/** 稀有度等级分段 */
export type RarityBracket = 'low' | 'mid' | 'high' | 'end';

/**
 * 稀有度权重按等级分段
 *
 * 区域等级越低，高稀有度物品出现概率越低或为零：
 * - low (Lv1-5):  不掉史诗/传说
 * - mid (Lv6-10): 开始出现史诗，无传说
 * - high (Lv11-15): 史诗增多，传说极少
 * - end (Lv16-20): 传说有少量概率
 */
export const RARITY_WEIGHTS_BY_BRACKET: Record<RarityBracket, Partial<Record<ItemRarity, number>>> = {
  low:  { common: 100, uncommon: 30,  rare: 5,  epic: 0,   legendary: 0 },
  mid:  { common: 70,  uncommon: 50,  rare: 20, epic: 3,   legendary: 0 },
  high: { common: 50,  uncommon: 50,  rare: 30, epic: 10,  legendary: 1 },
  end:  { common: 30,  uncommon: 50,  rare: 35, epic: 15,  legendary: 3 },
};

/** 根据区域等级获取稀有度分段 */
export function getRarityBracket(areaLevel: number): RarityBracket {
  if (areaLevel <= 5) return 'low';
  if (areaLevel <= 10) return 'mid';
  if (areaLevel <= 15) return 'high';
  return 'end';
}

/** 消耗品掉落数量范围（闭区间） */
export const CONSUMABLE_DROP_AMOUNT = { min: 1, max: 2 };

/** 材料掉落数量范围（闭区间） */
export const MATERIAL_DROP_AMOUNT = { min: 1, max: 3 };
