/**
 * @fileoverview 附魔展示文案单一出口（REQ-020）
 *
 * 背包详情 / 装备槽详情 / 商店与回购列表三处必须共用本文件，
 * 禁止各写一套名称或词条文案（否则三处不一致无法用测试钉住）。
 */
import type { Item } from '@/modules/item';
import { getStatName } from '@/modules/item/descriptors';
import { normalizeStatModKey, getStatModDisplayName } from '@/modules/combat/effects/statModifierKeys';
import type { Stats } from '@/modules/character';
import type { EnchantInstance } from './types';

/** 展示行（基础加成与附魔加成分组渲染） */
export interface EnchantRow {
  label: string;
  valueText: string;
  kind: 'base' | 'enchant';
}

/** 已附魔名称模板：已附魔 → 「装备名·附魔名」；未附魔 → 装备名 */
export function formatEnchantedName(itemName: string, enchant: EnchantInstance | null | undefined): string {
  return enchant ? `${itemName}·${enchant.name}` : itemName;
}

/** 词条数值文案：六维 +N；战斗词条按引擎口径格式化（暴击率为百分点、倍率为百分比） */
function formatModifier(stat: string, value: number): string {
  const key = normalizeStatModKey(stat) ?? stat;
  if (key === 'crit_chance' || key === 'dodge_chance') {
    // 引擎口径为小数，展示统一乘 100（唯一换算点，禁止面板再乘一次，P16-003）
    return `+${Number((value * 100).toFixed(2))}%`;
  }
  return `+${Number((value * 100).toFixed(2))}%`;
}

/**
 * 附魔词条行（只输出附魔部分，基础加成由调用方另行输出）
 *
 * @param enchant - 附魔快照
 * @returns 展示行数组
 */
export function describeEnchantRows(enchant: EnchantInstance | null | undefined): EnchantRow[] {
  if (!enchant) return [];
  const rows: EnchantRow[] = [];
  for (const [stat, value] of Object.entries(enchant.stats)) {
    if (typeof value !== 'number' || value === 0) continue;
    rows.push({
      label: getStatName(stat as keyof Stats),
      valueText: `${value > 0 ? '+' : ''}${value}`,
      kind: 'enchant',
    });
  }
  for (const modifier of enchant.modifiers) {
    rows.push({
      label: getStatModDisplayName(modifier.stat),
      valueText: formatModifier(modifier.stat, modifier.value),
      kind: 'enchant',
    });
  }
  return rows;
}

/** 图标：返回基础图标与附魔角标（角标仅已附魔时有值） */
export function getEnchantedIcon(
  item: Item,
  enchant: EnchantInstance | null | undefined,
): { baseIcon: string; badgeIcon: string | null } {
  return { baseIcon: item.icon, badgeIcon: enchant ? enchant.icon : null };
}
