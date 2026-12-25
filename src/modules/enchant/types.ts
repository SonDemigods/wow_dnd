/**
 * @fileoverview 附魔 / 分解模块类型层（C3）
 *
 * 契约来源：DD-001 v1.1 §3.2 / §3.4 / §3.5 / §7.3 / §7.4 / §7.5。
 *
 * 结构要点（不可自行降级）：
 * - 实例级：`instanceId` + `enchant` 内联在 `char_inventory.items[]` 与
 *   `char_equipment.equipmentInstances` 上，只对 `kind='equipment'` 写入；
 * - 快照语义（DQ-005 A）：`EnchantInstance` 保存附魔当时的名称/数值/词条，
 *   读档不按当前配置重算；
 * - 一件装备最多 1 条附魔（DQ-004 A）：结构上只有一个 `enchant` 字段，非法状态不可表达。
 */
import type { ItemRarity, EquipmentSlot } from '@/modules/item';
import type { Stats } from '@/modules/character';

// ============================================================================
// 附魔实例（快照）
// ============================================================================

/**
 * 附魔战斗词条（快照值）
 *
 * `stat` 必须落在 `STAT_MOD_CONSUMER` 内（由校验器与读档裁剪双重把关），
 * `value` 为引擎口径的原始小数（如暴击率 0.02 表示 2 个百分点）。
 */
export interface EnchantModifier {
  stat: string;
  value: number;
}

/**
 * 已附魔实例数据（DQ-005 A 快照语义）
 */
export interface EnchantInstance {
  /** 来源附魔条目 ID（config_enchant_definitions.id） */
  defId: string;
  /** 展示名快照（后台改名不影响存量展示一致性） */
  name: string;
  /** 图标快照 */
  icon: string;
  /** 六维加成快照（只含白名单键） */
  stats: Partial<Stats>;
  /** 战斗词条快照（可空数组） */
  modifiers: EnchantModifier[];
  /** 附魔时的配置指纹（defId@version，仅审计/排查，不参与计算） */
  defFingerprint: string;
  /** 附魔时间戳 */
  appliedAt: number;
  /** 本次附魔实付总成本（凭据售价 + 金币），供 DQ-009 溢价计算 */
  costPaid: number;
}

/**
 * 装备实例身份（只对 kind='equipment' 的条目存在）
 *
 * `itemId` 不冗余存储：运行时始终以 `char_equipment.equipment[slot]` /
 * `InventoryItem.itemId` 为模板权威键，避免两处 ID 分叉。
 */
export interface EquipmentInstanceMeta {
  instanceId: string;
  enchant: EnchantInstance | null;
}

// ============================================================================
// 配置表一：附魔条目
// ============================================================================

/**
 * 附魔条目（config_enchant_definitions 行）
 *
 * 全部数值（凭据、金币、成功率、门槛、加成）均来自配置，业务层不得硬编码。
 */
export interface EnchantDefinition {
  id: string;
  name: string;
  icon: string;
  description: string;
  /** 关联凭据物品 ID（必须存在于 config_items 且 kind='consumable'） */
  credentialItemId: string;
  /** 金币消耗（≥0 整数） */
  goldCost: number;
  /** 成功率（0~100 整数） */
  successRate: number;
  /** 装备稀有度门槛（DQ-001 参数化） */
  minRarity: ItemRarity;
  /** 装备等级门槛（levelRequirement，0 = 不限） */
  minLevel: number;
  /** 六维白名单键的子集（可空对象） */
  statBonuses: Partial<Stats>;
  /** 战斗词条（stat 必须 ∈ STAT_MOD_CONSUMER，可空数组） */
  combatModifiers: EnchantModifier[];
  /** 关闭后不出现在列表、不可提交（存量附魔仍生效） */
  enabled: boolean;
  /** 审计用版本戳（内容变更时更新；缺省视为 0） */
  updatedAt?: number;
}

/** DB 行类型（与 EnchantDefinition 同形状，独立别名便于备份/导入声明） */
export type EnchantDefinitionStorage = EnchantDefinition;

// ============================================================================
// 配置表二：分解规则
// ============================================================================

/**
 * 分解产物映射项
 *
 * `value` 是**材料可实现售价**（`computeSellPrice` 结果），不是 `Item.value`。
 * 表内值与实时价格不一致时校验器拒写（DD §3.5）。
 */
export interface DeconstructMaterial {
  itemId: string;
  value: number;
}

/**
 * 分解规则（config_deconstruct_rules 行，一行一档稀有度）
 */
export interface DeconstructRule {
  /** 主键 = 稀有度 */
  id: ItemRarity;
  /** 目标返还比例（0~100 整数） */
  returnRatio: number;
  /** 产物映射（至少 1 项） */
  materials: DeconstructMaterial[];
  /** 关闭后该档不可分解 */
  enabled: boolean;
}

/** DB 行类型 */
export type DeconstructRuleStorage = DeconstructRule;

// ============================================================================
// 错误码（DD §7.5，唯一、可判定）
// ============================================================================

export type EnchantErrorCode =
  | 'E_NO_CHARACTER'
  | 'E_ENCHANT_NOT_ALLOWED'
  | 'E_ENCHANT_DEF_UNKNOWN'
  | 'E_ENCHANT_DEF_DISABLED'
  | 'E_ENCHANT_TIER_LOW'
  | 'E_ENCHANT_MATERIAL_MISSING'
  | 'E_ENCHANT_GOLD_NOT_ENOUGH'
  | 'E_ENCHANT_ROLL_FAILED'
  | 'E_ITEM_EQUIPPED'
  | 'E_ITEM_NOT_IN_INVENTORY'
  | 'E_INVENTORY_FULL'
  | 'E_OPERATION_IN_PROGRESS'
  | 'E_DECONSTRUCT_NOT_ALLOWED'
  | 'E_DECONSTRUCT_QUEST'
  | 'E_DECONSTRUCT_RULE_MISSING'
  | 'E_PERSIST_FAILED';

// ============================================================================
// 服务层结果类型（DD §7.4）
// ============================================================================

export interface EnchantCheck {
  ok: boolean;
  code: EnchantErrorCode | null;
  message: string;
}

/** 分解资格结果（与附魔同形状，独立别名避免调用方误用文案） */
export type DeconstructCheck = EnchantCheck;

export interface DeconstructYield {
  itemId: string;
  count: number;
}

export type EnchantActionResult =
  | {
      ok: true;
      enchant: EnchantInstance;
      cost: { credentialItemId: string; gold: number };
    }
  | {
      ok: false;
      code: EnchantErrorCode;
      message: string;
      loss?: { credentialItemId: string; count: number };
    };

export type DeconstructActionResult =
  | {
      ok: true;
      yields: DeconstructYield[];
      lostEnchant: EnchantInstance | null;
    }
  | { ok: false; code: EnchantErrorCode; message: string };

/** 批量分解结果（REQ-019，P2） */
export interface BatchDeconstructResult {
  successCount: number;
  failureCount: number;
  successes: DeconstructYield[][];
  failures: Array<{ index: number; code: EnchantErrorCode; message: string }>;
}

/** 附魔资格上下文（不含物品/条目本身） */
export interface EnchantContext {
  characterId: string | null;
  isEquipped: boolean;
  credentialCount: number;
  gold: number;
}

/** 分解资格上下文 */
export interface DeconstructContext {
  isEquipped: boolean;
}

/** 供 UI 预览的分解结果 */
export interface DeconstructPreview {
  yields: DeconstructYield[];
  slotsNeeded: number;
}

/** 已附魔装备的槽位摘要（只读查询用） */
export interface EquippedEnchantSlot {
  slot: EquipmentSlot;
  instance: EquipmentInstanceMeta | null;
}
