/**
 * @fileoverview 统一物品描述器
 * @description
 *   物品系统升级（plan.md §3.6）的 UI 描述层单一来源。收口旧版散落在 InventoryPopup /
 *   ShopPopup / CombatPopup 三处的 `getEffectText` / `getEffectValueText` / `getEffectToast` /
 *   `rarityNames` / `typeNames` / `getStatName`，统一为 `getRarityName` / `getStatName` /
 *   `describeEffect` / `formatStatBonus` / `describeSetProgress`（plan.md U1/U3 一次性消除）。
 *
 *   新增效果类型只需在 `EFFECT_DESCRIBERS` 追加一行，无需改任何弹窗（开闭原则）。
 *
 *   阶段定位：P3.3 已完成迁移。UI 弹窗（InventoryPopup / ShopPopup / CombatPopup /
 *   CharacterEquipment 等）已切换到本描述器的细粒度出口，旧版散落的 `rarityNames` /
 *   `getStatName` / `getEffectToast` 本地映射已删除。
 *
 *   P20-032③：曾有整件物品级出口 `describeItem(item): string[]`，零调用方且会把
 *   `classRestriction` / `setId` 的内部 ID 直接吐给玩家，已删除（见下方"物品描述"小节）。
 *
 * @module item
 */
import type { Stats } from '@/modules/character';
import type { ItemRarity, ItemEffect } from '@/modules/inventory';
import { SLOT_CONFIG } from '@/modules/equipment';
import type { SetBonusEffect } from '@/modules/equipment';
import type { SetProgress } from '@/modules/equipment';

// ============================================================================
// 名称映射表
// ============================================================================

/** 六大核心属性中文名 */
const STAT_NAMES: Record<keyof Stats, string> = {
  str: '力量',
  dex: '敏捷',
  con: '体质',
  int: '智力',
  wis: '感知',
  cha: '魅力'
};

/** 属性展示顺序（固定，避免 Object.keys 顺序依赖） */
const STAT_KEYS: (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** 稀有度中文名 */
const RARITY_NAMES: Record<ItemRarity, string> = {
  common: '普通',
  uncommon: '优秀',
  rare: '稀有',
  epic: '史诗',
  legendary: '传说'
};

// P20-032③：原 `GRIP_NAMES`（武器握持方式中文表）只被已删除的 describeItem 使用，一并移除。

// ============================================================================
// 属性加成格式化
// ============================================================================

/**
 * 格式化属性加成为多行文本
 *
 * 仅展示非零属性，按固定顺序输出。正数带 `+` 前缀，负数直接显示 `-`。
 *
 * @example formatStatBonus({ str: 5, con: -2 }) → ['力量 +5', '体质 -2']
 */
export function formatStatBonus(bonus: Partial<Stats>): string[] {
  return STAT_KEYS
    .filter(k => bonus[k] !== undefined && bonus[k] !== 0)
    .map(k => {
      const v = bonus[k] as number;
      return `${STAT_NAMES[k]} ${v > 0 ? '+' : ''}${v}`;
    });
}

/** formatStatBonus 的别名（plan.md §3.6 使用 formatBonus 命名） */
export const formatBonus = formatStatBonus;

// ============================================================================
// 效果描述注册表
// ============================================================================

/**
 * 效果描述注册表：新增效果类型只需在此追加一行
 *
 * key 为 `ItemEffectType`（physical_damage / magic_damage / health_restore /
 * mana_restore / buff / debuff / stat）。
 */
const EFFECT_DESCRIBERS: Record<string, (value: number | Partial<Stats>) => string> = {
  health_restore: v => `恢复 ${v} 点生命值`,
  mana_restore: v => `恢复 ${v} 点法力值`,
  physical_damage: v => `造成 ${v} 点物理伤害`,
  magic_damage: v => `造成 ${v} 点法术伤害`,
  stat: v => (typeof v === 'number' ? '' : formatStatBonus(v).join('，')),
  buff: v => `增益效果（${v}）`,
  debuff: v => `减益效果（${v}）`
  // 新增效果类型在此追加一行
};

/**
 * 描述单个物品效果（含百分比恢复）
 *
 * B-005：health_restore/mana_restore 效果如果有 percentValue，
 * 显示为"恢复 X+Z% 最大生命/法力值"格式。
 * 未注册的效果类型降级为 `${type}: ${value}`，保证永远有输出。
 */
export function describeEffect(effect: ItemEffect): string {
  const fn = EFFECT_DESCRIBERS[effect.type];
  if (!fn) return `${effect.type}: ${String(effect.value)}`;
  if (effect.percentValue && (effect.type === 'health_restore' || effect.type === 'mana_restore')) {
    const baseValue = effect.value as number;
    const resourceName = effect.type === 'health_restore' ? '生命' : '法力';
    return `恢复 ${baseValue}+${effect.percentValue}% 最大${resourceName}值`;
  }
  return fn(effect.value);
}

// ============================================================================
// 物品描述（P20-032③ 已删除 describeItem）
// ============================================================================
//
// 本文件曾有 `describeItem(item): string[]`（一次性产出整件物品的展示行），
// 生产代码零调用方：各弹窗实际用的是本文件的细粒度出口
// （`getRarityName` / `getStatName` / `describeEffect` / `formatStatBonus`）自行拼装。
// 更严重的是它的装备分支直接输出内部 ID——
// `职业限制：${item.classRestriction.join('、')}` 会显示 `warrior`，
// `所属套装：${item.setId}` 会显示 `warrior_t1`，一旦被接入玩家就能看到内部标识。
// 与其留一份"接上就出错"的实现，不如删除；随它一起删除的还有只被它使用的
// `GRIP_NAMES`（握持方式中文表）与 `getItemDisplayName` / `hasCapability` 导入。
//
// 若将来需要整件物品的描述行，请以 UI 现用的细粒度出口为准重建，
// 并把 classRestriction 经 CLASS_NAMES、setId 经套装名翻译后再展示。

// ============================================================================
// 套装进度描述
// ============================================================================

/**
 * 物品 ID → 名称解析器（describeSetProgress 用）
 *
 * 当前阶段尚无统一物品模板 Map，故由调用方注入名称解析器。
 * 未提供时，部件行仅展示槽位名。
 */
export type ItemNameResolver = (itemId: string) => string | undefined;

/**
 * 描述单个套装奖励效果
 *
 * `SetBonusEffect` 各变体均含 `description` 字段，直接使用；无 description 时降级为 kind 标识。
 */
export function describeSetBonusEffect(bonus: SetBonusEffect): string {
  return bonus.description ?? `效果：${bonus.kind}`;
}

/**
 * 描述套装进度为多行文本（供装备面板"套装"分区展示）
 *
 * 输出内容：
 * - 首行：`套装名（已穿/总件 件）`
 * - 各部件：`✓/○ 槽位名：装备名`（未提供名称解析器时仅展示槽位名）
 * - 已激活档位：`[已激活 N件] 效果描述`
 * - 下一档：`[还需 M 件] 效果描述`
 */
export function describeSetProgress(
  progress: SetProgress,
  resolveName?: ItemNameResolver
): string[] {
  const lines: string[] = [];
  lines.push(`${progress.setName}（${progress.equippedPieces}/${progress.totalPieces} 件）`);

  progress.partsStatus.forEach(p => {
    const slotName = SLOT_CONFIG[p.spec.slot].name;
    const itemName = p.itemId && resolveName ? (resolveName(p.itemId) ?? p.itemId) : null;
    lines.push(`  ${p.equipped ? '✓' : '○'} ${slotName}${itemName ? '：' + itemName : ''}`);
  });

  progress.activeTiers.forEach(tier => {
    tier.bonuses.forEach(b => {
      lines.push(`  [已激活 ${tier.requiredPieces}件] ${describeSetBonusEffect(b)}`);
    });
  });

  if (progress.nextTier) {
    const remain = progress.nextTier.requiredPieces - progress.equippedPieces;
    progress.nextTier.bonuses.forEach(b => {
      lines.push(`  [还需 ${remain} 件] ${describeSetBonusEffect(b)}`);
    });
  }

  return lines;
}

// ============================================================================
// 稀有度名称（导出供 UI 直接使用）
// ============================================================================

/**
 * 获取稀有度中文名
 */
export function getRarityName(rarity: ItemRarity): string {
  return RARITY_NAMES[rarity];
}

/**
 * 获取属性中文名
 */
export function getStatName(stat: keyof Stats): string {
  return STAT_NAMES[stat];
}
