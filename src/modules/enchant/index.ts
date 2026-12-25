/**
 * @fileoverview 附魔 / 分解模块统一导出入口（C3）
 *
 * 外部只从这里取类型、纯函数与 Store；配置持久化细节不对外暴露。
 */
export type {
  BatchDeconstructResult,
  DeconstructActionResult,
  DeconstructCheck,
  DeconstructMaterial,
  DeconstructPreview,
  DeconstructRule,
  DeconstructRuleStorage,
  DeconstructYield,
  EnchantActionResult,
  EnchantCheck,
  EnchantContext,
  EnchantDefinition,
  EnchantDefinitionStorage,
  EnchantErrorCode,
  EnchantInstance,
  EnchantModifier,
  EquipmentInstanceMeta,
} from './types';

export {
  auditCapabilityWiring,
  buildEnchantInstance,
  canDeconstruct,
  canEnchant,
  computeDeconstructYield,
  computeEnchantedSellPrice,
  deconstructRatio,
  enchantFingerprint,
  ensureInstanceId,
  extractEnchantModifiers,
  generateInstanceId,
  isDeconstructProfitWithinCap,
  previewDeconstruct,
  rollEnchant,
  soldEntryKey,
  validateDeconstructRule,
  validateEnchantDefinition,
  validateEnchantPvpBudget,
} from './service';

export {
  DECONSTRUCT_PROFIT_CAP_RATIO,
  DECONSTRUCT_RATIO_MAX,
  DECONSTRUCT_RATIO_MIN,
  MAX_ENCHANT_STAT_PER_DEF,
  MAX_ENCHANT_STAT_TOTAL,
  SHOP_ENCHANT_SELL_PREMIUM_RATIO,
} from './config';

export { ENCHANT_ERROR_MESSAGES, messageFor } from './messages';
export { describeEnchantRows, formatEnchantedName, getEnchantedIcon } from './descriptors';
export { enchantDbService, EnchantDbService } from './db';
export { useEnchantStore } from './store';
export type { EnchantState } from './store';
