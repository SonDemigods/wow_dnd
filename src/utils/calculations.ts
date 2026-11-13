/**
 * @fileoverview 计算函数模块
 * @description 包含属性计算和升级经验查询函数
 * @module utils/calculations
 */

import type { Stats } from '@/modules/character/types';
import {
  MAX_LEVEL,
  LEVEL_EXP_REQUIREMENTS,
  type Level,
  HP_BASE,
  HP_CON_COEFFICIENT,
  MP_BASE,
  MP_INT_COEFFICIENT,
  MP_WIS_COEFFICIENT,
  MP_CHA_COEFFICIENT,
  PATTACK_STR_COEFFICIENT,
  PATTACK_DEX_COEFFICIENT,
  PDEF_CON_COEFFICIENT,
  PDEF_DEX_COEFFICIENT,
  MATTACK_INT_COEFFICIENT,
  MATTACK_WIS_COEFFICIENT,
  MATTACK_CHA_COEFFICIENT,
  MDEF_WIS_COEFFICIENT,
  MDEF_INT_COEFFICIENT,
  MDEF_CHA_COEFFICIENT,
  CRIT_CHANCE_CAP,
  CRIT_DEX_COEFFICIENT,
  DODGE_CHANCE_CAP,
  DODGE_DEX_COEFFICIENT,
  HEAL_WIS_COEFFICIENT,
  HEAL_CHA_COEFFICIENT
} from '@/config/character';
// P20-017：消耗品治疗量公式收口到本模块，需与治疗加成除数同源
import { HEAL_BONUS_DIVISOR } from '@/config/combat';

/**
 * 计算最大生命值
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 最大生命值
 */
export function calculateMaxHp(stats: Stats): number {
  return HP_BASE + stats.con * HP_CON_COEFFICIENT;
}

/**
 * 计算最大魔法值
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 最大魔法值
 */
export function calculateMaxMana(stats: Stats): number {
  return MP_BASE
    + stats.int * MP_INT_COEFFICIENT
    + stats.wis * MP_WIS_COEFFICIENT
    + stats.cha * MP_CHA_COEFFICIENT;
}

/**
 * 由「属性 → 系数」映射派生影响该派生值的属性清单（P20-008）
 *
 * 清单不写成硬编码数组，而是与公式**共用同一批系数常量**：
 * 本缺陷的成因正是「门禁处的手写注释断言 cha 不影响法力，而 `calculateMaxMana`
 * 含 `+ cha * MP_CHA_COEFFICIENT`」——注释与公式各自成文后必然漂移。
 * 派生后，配置侧把某系数调成 0 会让该属性自动退出清单，反向漏项不可能发生。
 */
function affectingStats(coeffs: Partial<Record<keyof Stats, number>>): readonly (keyof Stats)[] {
  return (Object.keys(coeffs) as (keyof Stats)[]).filter(k => (coeffs[k] ?? 0) !== 0);
}

/** 影响 maxHp 的属性（与 `calculateMaxHp` 逐项对应） */
export const HP_AFFECTING_STATS = affectingStats({ con: HP_CON_COEFFICIENT });

/**
 * 影响 maxMana 的属性（与 `calculateMaxMana` 逐项对应，**含 cha**）
 *
 * P20-008：原门禁写为 `con || int || wis` 并注释「cha 不影响」，
 * 而公式含 `cha × MP_CHA_COEFFICIENT`（系数 2），四条加点/加成路径全部漏重算。
 */
export const MP_AFFECTING_STATS = affectingStats({
  int: MP_INT_COEFFICIENT,
  wis: MP_WIS_COEFFICIENT,
  cha: MP_CHA_COEFFICIENT,
});

/** HP/MP 重算门禁的唯一判据：影响 maxHp 或 maxMana 的属性并集 */
export const HP_MP_AFFECTING_STATS: readonly (keyof Stats)[] = [
  ...new Set([...HP_AFFECTING_STATS, ...MP_AFFECTING_STATS]),
];

/**
 * 判定一次属性变更是否需要重算 HP/MP 上限（四处调用点共用，P20-008）
 *
 * 用 `!== 0` 而非真值判断：负向变更（卸装、洗天赋）同样需要重算。
 *
 * @param delta - 属性变更量（可正可负，缺项视为 0）
 */
export function affectsHpMp(delta: Partial<Stats>): boolean {
  return HP_MP_AFFECTING_STATS.some(k => (delta[k] ?? 0) !== 0);
}

/**
 * 计算物理攻击力
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 物理攻击力
 */
export function calculatePhysicalAttack(stats: Stats): number {
  return Math.floor(stats.str * PATTACK_STR_COEFFICIENT + stats.dex * PATTACK_DEX_COEFFICIENT);
}

/**
 * 计算物理防御力
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 物理防御力
 */
export function calculatePhysicalDefense(stats: Stats): number {
  return Math.floor(stats.con * PDEF_CON_COEFFICIENT + stats.dex * PDEF_DEX_COEFFICIENT);
}

/**
 * 计算魔法攻击力
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 魔法攻击力
 */
export function calculateMagicAttack(stats: Stats): number {
  return Math.floor(
    stats.int * MATTACK_INT_COEFFICIENT
    + stats.wis * MATTACK_WIS_COEFFICIENT
    + stats.cha * MATTACK_CHA_COEFFICIENT
  );
}

/**
 * 计算魔法防御力
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 魔法防御力
 */
export function calculateMagicDefense(stats: Stats): number {
  return Math.floor(
    stats.wis * MDEF_WIS_COEFFICIENT
    + stats.int * MDEF_INT_COEFFICIENT
    + stats.cha * MDEF_CHA_COEFFICIENT
  );
}

/**
 * 计算暴击率 (%)
 *
 * 暴击率由职业主属性（primaryStat）推导，而非固定使用 dex。
 * 例如战士主属性为 str → 暴击率 = str * CRIT_DEX_COEFFICIENT。
 * 系数沿用 CRIT_DEX_COEFFICIENT（历史命名保留），单位主属性收益不变。
 *
 * @param {Stats} stats - 角色主属性对象
 * @param {keyof Stats} primaryStat - 职业主属性键
 * @returns {number} 暴击率百分比
 */
export function calculateCritChance(stats: Stats, primaryStat: keyof Stats): number {
  return Math.min(CRIT_CHANCE_CAP, Math.floor(stats[primaryStat] * CRIT_DEX_COEFFICIENT));
}

/**
 * 计算闪避率 (%)
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 闪避率百分比
 */
export function calculateDodgeChance(stats: Stats): number {
  return Math.min(DODGE_CHANCE_CAP, Math.floor(stats.dex * DODGE_DEX_COEFFICIENT));
}

/**
 * 计算生命恢复加成（治疗加成，百分点）
 *
 * P20-035③：取整口径由 `floor` 改为 `Math.round`。
 * 原实现按整段截断，`wis` 需 5 点、`cha` 需 10 点才进位 1 百分点，
 * 于是低点数投入被**整段吞掉**（`wis: 4, cha: 9` → 0%），玩家看不到属性点的任何收益。
 * 改为四舍五入后累加仍只在最后取整一次（不引入小数百分点、面板展示保持整数），
 * 单次差异至多 ±1 百分点，不改变治疗加成的量级。
 *
 * 刻意**不采纳**「把系数放大到可进位量级」：`healBonus` 是技能治疗量与消耗品恢复量的
 * 共享乘区（`HEAL_BONUS_DIVISOR` 口径），而 P20-035 的病理恰是「治疗吞吐高于敌方输出」。
 * 放大系数会在①（tier 按等级取）、②（零冷却治疗补内置冷却）之外再加一层治疗放大，
 * 与本项修复方向相反。档案中「`cha`/`wis` 对多数职业无有效输出收益」的观察成立，
 * 但那属于六维属性点预算的价值分配，需要独立的数值重标定，不在本项口径内。
 *
 * @param {Stats} stats - 角色主属性对象
 * @returns {number} 生命恢复加成（百分点，整数）
 */
export function calculateHealBonus(stats: Stats): number {
  return Math.round(stats.wis * HEAL_WIS_COEFFICIENT + stats.cha * HEAL_CHA_COEFFICIENT);
}

/**
 * 消耗品恢复量的公共项：固定值 + 按上限百分比（P20-017）
 *
 * 百分比部分先向下取整再参与后续倍率，保持与历史「先算 `floor(maxHp × percent / 100)`」
 * 完全一致的口径，收口后两条调用链不会再各自实现一遍。
 */
function itemRestoreBase(value: number, percentValue: number | undefined, cap: number): number {
  const percent = percentValue && percentValue > 0 ? Math.floor(cap * percentValue / 100) : 0;
  return value + percent;
}

/**
 * 计算消耗品（`health_restore`）的实际入血量（P20-017）
 *
 * 「healBonus 只作用于生命」与「百分比部分与固定值同享治疗加成」两条规则此前分散在
 * `useItemEffect`（不含 healBonus）与 `usePlayerItem`（不含 percentValue）两处，
 * 一次喝药产出两套互不相容的量（飘字与入血不符、套装治疗加成永久失效）。
 * 现由本函数单点定义，背包侧施加、战斗侧事件量与返回值全部复用。
 *
 * @param value - 配置固定恢复量
 * @param percentValue - 配置按最大生命百分比恢复（百分点，可缺省）
 * @param maxHp - 角色当前最大生命快照
 * @param healBonusPercent - 治疗加成合计（百分点，= 面板 healBonus + 战斗侧套装加成）
 */
export function computeItemHeal(
  value: number,
  percentValue: number | undefined,
  maxHp: number,
  healBonusPercent: number,
): number {
  return Math.floor(
    itemRestoreBase(value, percentValue, maxHp) * (1 + healBonusPercent / HEAL_BONUS_DIVISOR)
  );
}

/**
 * 计算消耗品（`mana_restore`）的实际回蓝量（P20-017）
 *
 * 治疗加成（healBonus）按设计**只作用于生命**，法力恢复不吃任何加成，
 * 因此单独成函数而不是与 `computeItemHeal` 共用一个带开关的参数。
 *
 * @param value - 配置固定恢复量
 * @param percentValue - 配置按最大法力百分比恢复（百分点，可缺省）
 * @param maxMana - 角色当前最大法力快照
 */
export function computeItemManaRestore(
  value: number,
  percentValue: number | undefined,
  maxMana: number,
): number {
  return itemRestoreBase(value, percentValue, maxMana);
}

/**
 * 所有衍生属性集合
 *
 * P3-131 修复：显式声明返回类型，便于消费方引用精确类型。
 */
export interface Attributes {
  physicalAttack: number;
  physicalDefense: number;
  magicAttack: number;
  magicDefense: number;
  critChance: number;
  dodgeChance: number;
  maxHp: number;
  maxMana: number;
  healBonus: number;
}

/**
 * 计算所有衍生属性
 * @param {Stats} stats - 角色主属性对象
 * @param {keyof Stats} primaryStat - 职业主属性键（决定暴击率推导来源）
 * @returns {Attributes} 包含所有衍生属性的对象
 */
export function calculateAllAttributes(stats: Stats, primaryStat: keyof Stats): Attributes {
  return {
    physicalAttack: calculatePhysicalAttack(stats),
    physicalDefense: calculatePhysicalDefense(stats),
    magicAttack: calculateMagicAttack(stats),
    magicDefense: calculateMagicDefense(stats),
    critChance: calculateCritChance(stats, primaryStat),
    dodgeChance: calculateDodgeChance(stats),
    maxHp: calculateMaxHp(stats),
    maxMana: calculateMaxMana(stats),
    healBonus: calculateHealBonus(stats)
  };
}

/**
 * 获取指定等级所需的经验值
 *
 * P3-130 修复：LEVEL_EXP_REQUIREMENTS 键类型收窄为 `Level`（1~20），
 * 此处通过边界检查后用类型断言访问，保证不会越界。
 * @param {number} level - 目标等级
 * @returns {number} 升级到该等级所需的经验值
 */
export function getExpForLevel(level: number): number {
  if (level <= 1) return 0;
  // P6-204 修复：超出最大等级时返回 Infinity 表示已封顶，调用方可据此判断不可再升级
  if (level > MAX_LEVEL) return Infinity;
  return LEVEL_EXP_REQUIREMENTS[level as Level] ?? 0;
}
