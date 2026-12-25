/**
 * @fileoverview 附魔 / 分解纯函数服务层（DD-001 v1.1 §7.3）
 *
 * 全部为纯函数：不读库、不改 Store、不发事件。数值与映射一律来自配置参数，
 * 本层只承载公式、判据与校验逻辑（NFR-C3-004）。
 */
import type { Item, ItemRarity, EquipmentItem } from '@/modules/item';
import type { Stats } from '@/modules/character';
import type { StatModifierEntry } from '@/modules/combat/effects/pipeline';
import {
  isModifierListStatModKey,
  normalizeStatModKey,
} from '@/modules/combat/effects/statModifierKeys';
import { computeRaritySellPrice } from '@/config/inventory';
import { EQUIPMENT_BONUS_STAT_KEYS } from '@/modules/equipment/service';
import { MAX_STACK } from '@/modules/inventory/service';
import type { CapabilityRegistry } from '@/modules/item/capabilityRegistry';
import { RARITY_ORDER } from '@/modules/inventory/service';
import type { Rng } from '@/utils/rng';
import type {
  DeconstructRule,
  DeconstructYield,
  DeconstructCheck,
  DeconstructPreview,
  EnchantCheck,
  EnchantContext,
  EnchantDefinition,
  EnchantErrorCode,
  EnchantInstance,
  EnchantModifier,
} from './types';
import {
  DECONSTRUCT_FORBIDDEN_MATERIALS,
  DECONSTRUCT_MATERIAL_RARITY_MAX,
  DECONSTRUCT_PROFIT_CAP_RATIO,
  DECONSTRUCT_RATIO_MAX,
  DECONSTRUCT_RATIO_MIN,
  ENCHANT_SLOT_COUNT,
  MAX_ENCHANT_STAT_PER_DEF,
  MAX_ENCHANT_STAT_TOTAL,
  SHOP_ENCHANT_SELL_PREMIUM_RATIO,
} from './config';
import { messageFor } from './messages';

const ENCHANT_STAT_KEY_SET: ReadonlySet<string> = new Set<string>(EQUIPMENT_BONUS_STAT_KEYS);
const VALID_RARITIES: readonly string[] = ['common', 'uncommon', 'rare', 'epic', 'legendary'];

/**
 * 物品可实现售价（与商店 `computeSellPrice` 同源）
 *
 * 商店的 `computeSellPrice` 就是 `calculatePrice(item, false)` 的薄封装，
 * 二者最终都落在 `config/inventory.ts` 的同一个公式上。这里直接调用公式层，
 * 避免本模块经商店模块反向牵出装备/背包 Store 的运行期依赖环。
 */
function sellPrice(item: Item): number {
  return computeRaritySellPrice(item.value, item.rarity);
}

/** 材料堆叠上限（装备等不可堆叠物品无该字段，按通用上限处理） */
function maxStackOf(item: Item): number {
  const value = (item as { maxStack?: number }).maxStack;
  return typeof value === 'number' && value > 0 ? value : MAX_STACK;
}

/**
 * 能力声明查询
 *
 * 刻意不 import `@/modules/item` 的 `hasCapability`：本模块会被能力处理器注册表
 * 反向引用，经 `item/index` 取函数会形成运行期循环依赖。这里只做数组包含判断，
 * 语义与 `hasCapability` 完全一致（DD §3.3：能力 = 配置层声明）。
 */
function declares(item: Item, cap: 'enchantable' | 'deconstructable'): boolean {
  return Array.isArray(item.capabilities) && item.capabilities.includes(cap);
}

// ============================================================================
// 实例标识
// ============================================================================

/**
 * 生成背包/装备槽条目实例 ID（角色内唯一即可）
 *
 * 优先 `crypto.randomUUID()`；不可用时回退时间戳 + 随机串。
 */
export function generateInstanceId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 确保条目拥有实例 ID：缺则生成，重复则重生成（脏数据自愈）
 *
 * @param existing - 已有实例 ID
 * @param taken - 当前角色已占用的实例 ID 集合
 * @returns 可用实例 ID（调用方负责把新 ID 写回条目并加入 taken）
 */
export function ensureInstanceId(
  existing: string | undefined | null,
  taken: ReadonlySet<string>,
): string {
  let id = typeof existing === 'string' && existing.length > 0 ? existing : generateInstanceId();
  let guard = 0;
  while (taken.has(id) && guard < 100) {
    id = generateInstanceId();
    guard += 1;
  }
  return id;
}

// ============================================================================
// 附魔资格与执行（DD §5.1 / §5.2）
// ============================================================================

/**
 * 附魔资格判定（与能力处理器 `canEnchant` 共用本函数，禁止复制判据）
 *
 * 判定顺序与错误码严格对齐 DD §5.1：未选角色 → 非装备/未声明 → 已穿戴 →
 * 条目缺失/关闭 → 门槛 → 凭据 → 金币。
 *
 * @param item - 目标物品模板
 * @param def - 附魔条目（null 表示 defId 查不到）
 * @param ctx - 角色语境（凭据数量 / 金币 / 是否穿戴）
 */
export function canEnchant(
  item: Item,
  def: EnchantDefinition | null,
  ctx: EnchantContext,
): EnchantCheck {
  if (!ctx.characterId) return fail('E_NO_CHARACTER');
  if (item.kind !== 'equipment' || !declares(item, 'enchantable')) {
    return fail('E_ENCHANT_NOT_ALLOWED');
  }
  if (ctx.isEquipped) return fail('E_ITEM_EQUIPPED');
  if (!def) return fail('E_ENCHANT_DEF_UNKNOWN');
  if (!def.enabled) return fail('E_ENCHANT_DEF_DISABLED');
  if (RARITY_ORDER[item.rarity] < RARITY_ORDER[def.minRarity]) return fail('E_ENCHANT_TIER_LOW');
  if ((item.levelRequirement ?? 0) < (def.minLevel ?? 0)) return fail('E_ENCHANT_TIER_LOW');
  if (ctx.credentialCount < 1) return fail('E_ENCHANT_MATERIAL_MISSING');
  if (ctx.gold < def.goldCost) return fail('E_ENCHANT_GOLD_NOT_ENOUGH');
  return { ok: true, code: null, message: '' };
}

/**
 * 成功率判定（RNG 注入，便于 1000 次可复现实验）
 *
 * @param rate - 成功率（0~100，配置已保证整数，运行时再钳制一次）
 * @param rng - 随机源
 */
export function rollEnchant(rate: number, rng: Rng): boolean {
  const safe = Math.max(0, Math.min(100, Number.isFinite(rate) ? rate : 0));
  if (safe <= 0) return false;
  if (safe >= 100) return true;
  return rng.bool(safe / 100);
}

/**
 * 构造附魔快照实例（纯函数；instanceId 由调用方负责确保存在）
 *
 * 快照语义（DQ-005 A）：名称/图标/数值/词条全部固定在实例上，后台改配置不动存量。
 *
 * @param def - 附魔条目
 * @param costPaid - 本次附魔实付总成本（凭据售价 + 金币）
 * @param now - 时间戳
 */
export function buildEnchantInstance(
  def: EnchantDefinition,
  costPaid: number,
  now: number,
): EnchantInstance {
  const stats: Partial<Stats> = {};
  for (const key of EQUIPMENT_BONUS_STAT_KEYS) {
    const value = def.statBonuses?.[key];
    if (typeof value === 'number' && value !== 0) stats[key] = value;
  }
  return {
    defId: def.id,
    name: def.name,
    icon: def.icon,
    stats,
    modifiers: (def.combatModifiers ?? [])
      .filter(m => isModifierListStatModKey(m.stat))
      .map(m => ({ stat: normalizeStatModKey(m.stat) ?? m.stat, value: m.value })),
    defFingerprint: `${def.id}@${def.updatedAt ?? 0}`,
    appliedAt: now,
    costPaid,
  };
}

/**
 * 从附魔快照提取战斗词条（只放行引擎已登记 key，非法 key 裁剪并返回报告）
 *
 * @param enchant - 附魔快照
 * @returns 合法词条 + 被裁剪的 key 列表
 */
export function extractEnchantModifiers(
  enchant: EnchantInstance | null | undefined,
): { modifiers: StatModifierEntry[]; dropped: string[] } {
  if (!enchant) return { modifiers: [], dropped: [] };
  const modifiers: StatModifierEntry[] = [];
  const dropped: string[] = [];
  for (const modifier of enchant.modifiers ?? []) {
    if (!isModifierListStatModKey(modifier.stat)) {
      dropped.push(modifier.stat);
      continue;
    }
    modifiers.push({ stat: normalizeStatModKey(modifier.stat)!, value: modifier.value });
  }
  return { modifiers, dropped };
}

/**
 * 已附魔装备售价（DQ-009 B：只加一项，不改基础公式）
 *
 * @param baseSellPrice - `sellPrice(装备)` 的结果
 * @param enchant - 附魔快照
 * @returns 出售价（≥ 基础售价，禁止价格倒挂）
 */
export function computeEnchantedSellPrice(
  baseSellPrice: number,
  enchant: EnchantInstance | null | undefined,
): number {
  if (!enchant) return baseSellPrice;
  const premium = Math.round((enchant.costPaid ?? 0) * SHOP_ENCHANT_SELL_PREMIUM_RATIO);
  return baseSellPrice + Math.max(0, premium);
}

/**
 * 附魔指纹（回购分行键的组成部分，REQ-011-4）
 *
 * 未附魔固定为 `plain`；已附魔按 defId + 排序后的六维/词条生成，保证同状态可合并、
 * 不同状态分行。
 */
export function enchantFingerprint(enchant: EnchantInstance | null | undefined): string {
  if (!enchant) return 'plain';
  const stats = Object.keys(enchant.stats ?? {})
    .sort()
    .map(key => `${key}:${(enchant.stats as Record<string, number>)[key]}`)
    .join(',');
  const modifiers = (enchant.modifiers ?? [])
    .map(m => `${m.stat}:${m.value}`)
    .sort()
    .join(',');
  return `${enchant.defId}|${stats}|${modifiers}`;
}

/** 回购行键：同 itemId 不同附魔指纹不得静默合并（REQ-011-4） */
export function soldEntryKey(itemId: string, enchant: EnchantInstance | null | undefined): string {
  return `${itemId}#${enchantFingerprint(enchant)}`;
}

// ============================================================================
// 分解资格与返还（DD §4.1 / §4.2）
// ============================================================================

/**
 * 分解资格判定（与能力处理器 `canDeconstruct` 共用本函数）
 *
 * 不判定穿戴（由调用方传入 `isEquipped`，仍在本函数内短路），也不判定背包容量。
 */
export function canDeconstruct(
  item: Item,
  rule: DeconstructRule | null | undefined,
  isEquippedOrContext: boolean | { isEquipped: boolean },
): DeconstructCheck {
  const isEquipped = typeof isEquippedOrContext === 'boolean'
    ? isEquippedOrContext
    : isEquippedOrContext.isEquipped;
  if (item.kind === 'quest') return fail('E_DECONSTRUCT_QUEST');
  if (item.kind !== 'equipment') return fail('E_DECONSTRUCT_NOT_ALLOWED');
  if (!declares(item, 'deconstructable')) return fail('E_DECONSTRUCT_NOT_ALLOWED');
  if (isEquipped) return fail('E_ITEM_EQUIPPED');
  // undefined = 调用方只做物品级判定（能力处理器场景）；null = 规则确实缺失
  if (rule !== undefined && (!rule || !rule.enabled)) return fail('E_DECONSTRUCT_RULE_MISSING');
  return { ok: true, code: null, message: '' };
}

/**
 * 计算分解产物与所需槽位数
 *
 * 口径（CR-002）：分子与分母都按 `computeSellPrice` 折算，禁止使用 `item.value`。
 * 件数公式：`count = max(1, ceil(目标金币 ÷ Σ材料单价))`，对单材料即 DD 的
 * `ceil(equipSell × ratio / 100 / materialSell)`；多材料时按同一件数分配，
 * 总价值仍约等于目标值（校验器会拦截越界映射）。
 *
 * @param item - 装备模板
 * @param rule - 分解规则
 * @param materialTemplates - 材料模板表（id → Item）
 */
export function computeDeconstructYield(
  item: EquipmentItem,
  rule: DeconstructRule,
  materialTemplates: ReadonlyMap<string, Item>,
): { yields: DeconstructYield[]; slotsNeeded: number } {
  const equipSell = sellPrice(item);
  if (equipSell <= 0) return { yields: [], slotsNeeded: 0 };

  const entries = rule.materials
    .map(material => {
      const template = materialTemplates.get(material.itemId);
      if (!template) return null;
      const unitSell = sellPrice(template);
      if (unitSell <= 0) return null;
      const maxStack = maxStackOf(template);
      return { itemId: material.itemId, unitSell, maxStack };
    })
    .filter((entry): entry is { itemId: string; unitSell: number; maxStack: number } => entry !== null);
  if (entries.length === 0) return { yields: [], slotsNeeded: 0 };

  const target = (equipSell * rule.returnRatio) / 100;
  const unitSum = entries.reduce((sum, entry) => sum + entry.unitSell, 0);
  const count = Math.max(1, Math.ceil(target / unitSum));

  const yields: DeconstructYield[] = entries.map(entry => ({ itemId: entry.itemId, count }));
  const slotsNeeded = entries.reduce(
    (sum, entry) => sum + Math.ceil(count / entry.maxStack),
    0,
  );
  return { yields, slotsNeeded };
}

/**
 * 分解预览（供背包二次确认弹窗展示产物清单）
 */
export function previewDeconstruct(
  item: EquipmentItem,
  rule: DeconstructRule,
  materialTemplates: ReadonlyMap<string, Item>,
): DeconstructPreview {
  return computeDeconstructYield(item, rule, materialTemplates);
}

/**
 * 实际返还比例（百分比），供回归断言与 UI 调试使用
 */
export function deconstructRatio(
  item: EquipmentItem,
  yields: readonly DeconstructYield[],
  materialTemplates: ReadonlyMap<string, Item>,
): number {
  const equipSell = sellPrice(item);
  if (equipSell <= 0) return 0;
  const total = yields.reduce((sum, entry) => {
    const template = materialTemplates.get(entry.itemId);
    return sum + (template ? sellPrice(template) : 0) * entry.count;
  }, 0);
  return (total / equipSell) * 100;
}

/**
 * 分解收益红线：产物可实现金币合计 ≤ 装备直接出售 × 70%（REQ-018-4）
 */
export function isDeconstructProfitWithinCap(
  item: EquipmentItem,
  yields: readonly DeconstructYield[],
  materialTemplates: ReadonlyMap<string, Item>,
): boolean {
  const equipSell = sellPrice(item);
  if (equipSell <= 0) return true;
  const total = yields.reduce((sum, entry) => {
    const template = materialTemplates.get(entry.itemId);
    return sum + (template ? sellPrice(template) : 0) * entry.count;
  }, 0);
  return total <= equipSell * DECONSTRUCT_PROFIT_CAP_RATIO;
}

// ============================================================================
// 配置校验（REQ-013 / DES-007）
// ============================================================================

/** 是否合法稀有度 */
function isRarity(value: unknown): value is ItemRarity {
  return typeof value === 'string' && VALID_RARITIES.includes(value);
}

/**
 * 附魔条目校验（后台保存前调用，返回中文错误列表；空数组 = 通过）
 *
 * @param def - 待校验条目（未知类型，来自后台表单）
 * @param items - 物品模板表（校验凭据存在性）
 */
export function validateEnchantDefinition(
  def: unknown,
  items: ReadonlyMap<string, Item>,
): string[] {
  const errors: string[] = [];
  if (!def || typeof def !== 'object') return ['附魔配置必须是对象'];
  const row = def as Partial<EnchantDefinition>;

  if (typeof row.id !== 'string' || row.id.length === 0) errors.push('附魔 ID 必填');
  if (typeof row.name !== 'string' || row.name.length === 0) errors.push('附魔名称必填');
  if (typeof row.icon !== 'string' || row.icon.length === 0) errors.push('附魔图标必填');
  if (!Number.isInteger(row.goldCost) || (row.goldCost ?? -1) < 0) {
    errors.push('金币消耗必须是 ≥0 的整数');
  }
  if (!Number.isInteger(row.successRate) || (row.successRate ?? -1) < 0 || (row.successRate ?? 101) > 100) {
    errors.push('成功率必须是 0~100 的整数');
  }
  if (!isRarity(row.minRarity)) errors.push('稀有度门槛非法');
  if (!Number.isInteger(row.minLevel) || (row.minLevel ?? -1) < 0) {
    errors.push('等级门槛必须是 ≥0 的整数');
  }

  const statBonuses = (row.statBonuses ?? {}) as Record<string, unknown>;
  if (typeof statBonuses !== 'object' || Array.isArray(statBonuses)) {
    errors.push('六维加成必须是对象');
  } else {
    for (const [key, value] of Object.entries(statBonuses)) {
      if (!ENCHANT_STAT_KEY_SET.has(key)) {
        errors.push(`属性键「${key}」不在六维白名单内`);
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`属性「${key}」的数值必须是数字`);
        continue;
      }
      if (value > MAX_ENCHANT_STAT_PER_DEF) {
        errors.push(`属性「${key}」单条附魔不得超过 ${MAX_ENCHANT_STAT_PER_DEF}（PvP 容差 ${MAX_ENCHANT_STAT_TOTAL}）`);
      }
    }
  }

  const modifiers = row.combatModifiers ?? [];
  if (!Array.isArray(modifiers)) {
    errors.push('战斗词条必须是数组');
  } else {
    for (const modifier of modifiers) {
      const stat = (modifier as EnchantModifier | undefined)?.stat;
      if (!isModifierListStatModKey(stat)) {
        errors.push(`战斗词条「${String(stat)}」不是引擎已接线的属性键`);
      }
      if (typeof (modifier as EnchantModifier | undefined)?.value !== 'number') {
        errors.push('战斗词条数值必须是数字');
      }
    }
  }

  if (Object.keys(statBonuses).length === 0 && modifiers.length === 0) {
    errors.push('六维加成与战斗词条至少一项非空（否则是配置了不生效的空附魔）');
  }

  if (typeof row.credentialItemId !== 'string' || row.credentialItemId.length === 0) {
    errors.push('附魔凭据 ID 必填');
  } else {
    const credential = items.get(row.credentialItemId);
    if (!credential) {
      errors.push(`附魔凭据「${row.credentialItemId}」不存在`);
    } else if (credential.kind !== 'consumable') {
      errors.push(`附魔凭据「${row.credentialItemId}」必须是消耗品`);
    }
  }

  return errors;
}

/**
 * 分解规则校验（后台保存前调用）
 *
 * 必校验（CR-002）：
 * 1) 产物 id 存在且 kind='material'；
 * 2) 产物 rarity ≤ rare，且不得是 void_crystal / sunmote；
 * 3) 表内 value 必须等于实时 computeSellPrice；
 * 4) returnRatio ∈ [30,70]，且对同稀有度全部装备算出的实际比例仍在该区间。
 */
export function validateDeconstructRule(
  rule: unknown,
  items: ReadonlyMap<string, Item>,
): string[] {
  const errors: string[] = [];
  if (!rule || typeof rule !== 'object') return ['分解规则必须是对象'];
  const row = rule as Partial<DeconstructRule>;

  if (!isRarity(row.id)) errors.push('分解规则主键必须是合法稀有度');
  if (!Number.isInteger(row.returnRatio)
    || (row.returnRatio ?? -1) < DECONSTRUCT_RATIO_MIN
    || (row.returnRatio ?? 101) > DECONSTRUCT_RATIO_MAX) {
    errors.push(`返还比例必须是 ${DECONSTRUCT_RATIO_MIN}~${DECONSTRUCT_RATIO_MAX} 的整数`);
  }
  if (!Array.isArray(row.materials) || row.materials.length === 0) {
    errors.push('产物映射至少需要 1 项');
    return errors;
  }

  const materialTemplates = new Map<string, Item>();
  for (const material of row.materials) {
    const itemId = material?.itemId;
    const template = typeof itemId === 'string' ? items.get(itemId) : undefined;
    if (!template) {
      errors.push(`产物「${String(itemId)}」不存在`);
      continue;
    }
    if (template.kind !== 'material') {
      errors.push(`产物「${itemId}」必须是材料（kind='material'）`);
      continue;
    }
    if (RARITY_ORDER[template.rarity] > RARITY_ORDER[DECONSTRUCT_MATERIAL_RARITY_MAX]) {
      errors.push(`产物「${itemId}」稀有度必须 ≤ ${DECONSTRUCT_MATERIAL_RARITY_MAX}`);
    }
    if (DECONSTRUCT_FORBIDDEN_MATERIALS.includes(template.id)) {
      errors.push(`产物「${itemId}」属于禁止清单（会导致分解收益超过直接出售）`);
    }
    const actualSell = sellPrice(template);
    if (material.value !== actualSell) {
      errors.push(`产物「${itemId}」表内价值 ${material.value} 与实时售价 ${actualSell} 不一致`);
    }
    materialTemplates.set(template.id, template);
  }

  if (errors.length > 0 || !isRarity(row.id)) return errors;

  // 逐条枚举同稀有度装备，断言实际比例落在 [30%,70%] 且不超过直接出售 ×70%
  const ruleValue = row as DeconstructRule;
  for (const item of items.values()) {
    if (item.kind !== 'equipment' || item.rarity !== row.id) continue;
    const { yields } = computeDeconstructYield(item, ruleValue, materialTemplates);
    if (yields.length === 0) continue;
    const ratio = deconstructRatio(item, yields, materialTemplates);
    if (ratio < DECONSTRUCT_RATIO_MIN || ratio > DECONSTRUCT_RATIO_MAX) {
      errors.push(`装备「${item.id}」实际返还比例 ${ratio.toFixed(1)}% 越界（${DECONSTRUCT_RATIO_MIN}%~${DECONSTRUCT_RATIO_MAX}%）`);
    }
    if (!isDeconstructProfitWithinCap(item, yields, materialTemplates)) {
      errors.push(`装备「${item.id}」分解收益超过直接出售 ×${DECONSTRUCT_PROFIT_CAP_RATIO * 100}%`);
    }
  }
  return errors;
}

/**
 * PvP 附魔预算校验（REQ-004-4 / REQ-018-5 / DD R-13）
 *
 * - 单条附魔单属性 ≤ floor(30/7)=4；
 * - 任一属性键的"7 槽满附魔"合计 ≤ 30。
 */
export function validateEnchantPvpBudget(defs: readonly EnchantDefinition[]): string[] {
  const errors: string[] = [];
  const perStat: Map<string, number[]> = new Map();

  for (const def of defs) {
    if (!def.enabled) continue;
    for (const [key, value] of Object.entries(def.statBonuses ?? {})) {
      if (typeof value !== 'number' || value <= 0) continue;
      if (value > MAX_ENCHANT_STAT_PER_DEF) {
        errors.push(`附魔「${def.id}」的 ${key} 加成 ${value} 超过单条上限 ${MAX_ENCHANT_STAT_PER_DEF}`);
      }
      const list = perStat.get(key) ?? [];
      list.push(value);
      perStat.set(key, list);
    }
  }

  for (const [key, values] of perStat) {
    const top = [...values].sort((a, b) => b - a).slice(0, ENCHANT_SLOT_COUNT);
    const total = top.reduce((sum, value) => sum + value, 0);
    if (total > MAX_ENCHANT_STAT_TOTAL) {
      errors.push(`属性 ${key} 的 7 槽满附魔合计 ${total} 超过 PvP 容差 ${MAX_ENCHANT_STAT_TOTAL}`);
    }
  }
  return errors;
}

/**
 * "配置了不生效"扫描（REQ-013-4 / P20-032 复盘第 4 条）
 *
 * 物品声明了 enchantable/deconstructable 却无对应处理器时返回告警文本，
 * 后台/开发环境必须可见，不得静默通过。
 */
export function auditCapabilityWiring(
  items: readonly Item[],
  registry: CapabilityRegistry,
): string[] {
  const warnings: string[] = [];
  for (const item of items) {
    if (declares(item, 'enchantable') && !registry.enchantable) {
      warnings.push(`物品「${item.id}」声明了 enchantable 但没有附魔处理器`);
    }
    if (declares(item, 'deconstructable') && !registry.deconstructable) {
      warnings.push(`物品「${item.id}」声明了 deconstructable 但没有分解处理器`);
    }
  }
  return warnings;
}

// ============================================================================
// 内部工具
// ============================================================================

function fail(code: EnchantErrorCode): EnchantCheck {
  return { ok: false, code, message: messageFor(code) };
}
