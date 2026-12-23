/**
 * @fileoverview item 模块聚合入口（P17-028 跨模块深路径收敛）
 * @description 统一导出物品类型、能力注册表与类型注册表等公共 API，
 *              其他模块一律经 `@/modules/item` 引用，不再直连内部文件。
 *
 * 本模块为纯类型/工具层（无 Store、无 DB），依赖闭包轻量：
 * types/capabilityTypes 仅类型依赖 character/skill 的类型，
 * capabilityRegistry/typeRegistry 为纯函数与常量。
 *
 * @module item
 */

/** 物品基础类型（判别联合、装备/消耗品/材料/任务物品等） */
export type {
  ItemRarity,
  ItemEffectType,
  ItemEffect,
  ItemKind,
  ItemBase,
  ConsumableSubtype,
  ConsumableUseMode,
  ConsumableItem,
  MaterialItem,
  CurrencySubtype,
  CurrencyItem,
  QuestItem,
  EquipmentSlot,
  WeaponGrip,
  WeaponSubtype,
  ArmorSubtype,
  EquipmentSubtype,
  EquipmentItem,
  Item,
  EquippedItem,
  EquipmentState,
} from './types';
export { isEquipment, isConsumable, isTwoHanded } from './types';

/** 物品能力系统类型（能力注册表的类型契约） */
export type {
  Capability,
  CapabilityCheckResult,
  UseContext,
  UseResult,
  EquipIntent,
  UnequipIntent,
  EnchantSpec,
  DescribableHandler,
  UsableHandler,
  EquippableHandler,
  DeconstructableHandler,
  EnchantableHandler,
  SellableHandler,
} from './capabilityTypes';

/** 物品能力注册表（能力判定纯函数） */
export type { CapabilityRegistry } from './capabilityRegistry';
export { CAPABILITY_REGISTRY, getCapability, hasCapability } from './capabilityRegistry';

/** 物品类型注册表（分类/显示名等工具） */
export type { ItemCategory, ItemTypeMeta } from './typeRegistry';
export {
  CATEGORY_ORDER,
  CATEGORY_NAMES,
  TYPE_REGISTRY,
  lookupTypeMeta,
  getItemCategory,
  getItemDisplayName,
  getCategoryName,
} from './typeRegistry';
