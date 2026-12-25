/**
 * @fileoverview 附魔 / 分解错误码 → 中文文案（唯一出口，DD §7.5）
 *
 * UI 只做 `messageFor(code)` 映射，禁止在组件里再拼一份文案。
 */
import type { EnchantErrorCode } from './types';

/** 错误码 → 固定中文文案（REQ-014-1：每个码唯一且可判定） */
export const ENCHANT_ERROR_MESSAGES: Readonly<Record<EnchantErrorCode, string>> = {
  E_NO_CHARACTER: '请先选择角色',
  E_ENCHANT_NOT_ALLOWED: '该装备不可附魔',
  E_ENCHANT_DEF_UNKNOWN: '附魔配置不存在',
  E_ENCHANT_DEF_DISABLED: '该附魔暂未开放',
  E_ENCHANT_TIER_LOW: '该装备不满足此附魔的稀有度或等级要求',
  E_ENCHANT_MATERIAL_MISSING: '缺少附魔材料',
  E_ENCHANT_GOLD_NOT_ENOUGH: '金币不足',
  E_ENCHANT_ROLL_FAILED: '附魔失败，损失附魔材料 ×1',
  E_ITEM_EQUIPPED: '装备正被穿戴，请先卸下',
  E_ITEM_NOT_IN_INVENTORY: '背包中已没有该物品',
  E_INVENTORY_FULL: '背包空间不足',
  E_OPERATION_IN_PROGRESS: '操作进行中，请稍候',
  E_DECONSTRUCT_NOT_ALLOWED: '该装备不可分解',
  E_DECONSTRUCT_QUEST: '任务物品不可分解',
  E_DECONSTRUCT_RULE_MISSING: '分解配置缺失，暂时无法分解',
  E_PERSIST_FAILED: '保存失败，已回滚',
};

/**
 * 取错误码对应的中文文案
 *
 * @param code - 错误码
 * @returns 固定中文文案
 */
export function messageFor(code: EnchantErrorCode): string {
  return ENCHANT_ERROR_MESSAGES[code];
}
