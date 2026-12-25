/**
 * @fileoverview 附魔 / 分解模块常量（全部为可调参数，非冻结数值）
 *
 * NFR-C3-004：凭据价、成功率、掉落概率等数值一律走配置表；
 * 本文件只承载"公式系数"与"由公式导出的硬上限"，不得把条目数值写进逻辑。
 */

/**
 * 已附魔装备出售溢价比例（DQ-009 B：X 固定 30%）
 *
 * 售价 = 基础售价 + round(costPaid × 本系数)，只加一项、不改基础公式。
 */
export const SHOP_ENCHANT_SELL_PREMIUM_RATIO = 0.3;

/**
 * PvP 面板历史容差（与 `NET_PANEL_HISTORY_TOLERANCE` 同源口径，DD R-13）
 *
 * 附魔在该容差内向 PvP 复算暴露加成；单属性附魔合计不得超过此值。
 */
export const MAX_ENCHANT_STAT_TOTAL = 30;

/** 装备槽位数（7），用于推导单条附魔单属性上限 floor(30 / 7) = 4 */
export const ENCHANT_SLOT_COUNT = 7;

/**
 * 单条附魔单属性上限
 *
 * floor(30 / 7) = 4：保证"7 槽满附魔"任一属性合计 ≤ 30，否则 PvP 复算会把
 * 含附魔客户端误判为作弊（REQ-004-4、REQ-018-5、DD §3.4）。
 */
export const MAX_ENCHANT_STAT_PER_DEF = Math.floor(MAX_ENCHANT_STAT_TOTAL / ENCHANT_SLOT_COUNT);

/** 分解返还比例区间下限（百分比，REQ-010-2 / REQ-018-4） */
export const DECONSTRUCT_RATIO_MIN = 30;

/** 分解返还比例区间上限（百分比，REQ-010-2 / REQ-018-4） */
export const DECONSTRUCT_RATIO_MAX = 70;

/**
 * 分解收益红线倍率（REQ-018-4：产物可实现金币合计 ≤ 直接出售 × 70%）
 *
 * 与区间上限同源，单独命名以免后续调参时把"区间"和"红线"改分叉。
 */
export const DECONSTRUCT_PROFIT_CAP_RATIO = 0.7;

/** 分解产物单次最多占用的背包槽位数（REQ-010-3） */
export const DECONSTRUCT_MAX_SLOTS = 5;

/** 允许作为分解产物的材料稀有度上限（CR-002 红线：rarity ≤ rare） */
export const DECONSTRUCT_MATERIAL_RARITY_MAX = 'rare' as const;

/**
 * 禁止作为分解产物的材料（CR-002：单件售价 ≥ 最低 epic 装备售价，会变金币水龙头）
 */
export const DECONSTRUCT_FORBIDDEN_MATERIALS: readonly string[] = ['void_crystal', 'sunmote'];

/**
 * 附魔属性键的六维白名单
 *
 * 直接复用 `equipment/service` 的 `EQUIPMENT_BONUS_STAT_KEYS`，禁止另建一份
 * （NFR-C3-007：附魔不得绕过 `computeEquipBonus` 的白名单口径）。
 */
export { EQUIPMENT_BONUS_STAT_KEYS as ENCHANT_STAT_KEYS } from '@/modules/equipment/service';
