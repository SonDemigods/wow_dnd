/**
 * @fileoverview 玩家暴击计算 helper（QA-12）
 *
 * 抽离自 usePlayerAction.ts 中 4 处重复的暴击判定模式：
 *   1. playerAttack（普通攻击）
 *   2. playerSkill AOE 分支（每个敌人独立判定）
 *   3. playerSkill single 分支
 *   4. playerUseItem 伤害型分支
 *
 * 统一收口暴击倍率常量（CRIT_DAMAGE_MULTIPLIER），避免散落的 1.5 魔法数字。
 *
 * P3-146：暴击判定接入 stat_modifier 类被动：
 *   - `crit_chance`：暴击率加成（value 为 0~1 小数，如 0.05 = +5% 暴击率）
 *   - `crit_damage_multiplier`：暴击伤害倍率加成（value 为 0~1 小数，如 0.5 = +50% 暴击伤害）
 *
 * 设计说明：直接依赖 Rng 接口而非 rollCritical，使 helper 成为纯函数模块，
 * 测试无需 mock service 模块，仅通过注入 rng 即可控制判定结果。
 *
 * P19-013：倍率解析抽为 `resolveCritMultiplier` 并对外导出，宠物分支改走本通道，
 * 使「暴伤词条 + 4 倍上限」在全库只有一处算式。
 *
 * @module combat/composables/helpers/critCalc
 */
import type { Attributes } from '@/modules/character';
import { CRIT_DAMAGE_MULTIPLIER } from '@/config/combat';
import { defaultRng, type Rng } from '@/utils/rng';
import type { StatModifierEntry } from '../../effects/pipeline';
import { STAT_MOD_KEY } from '../../effects/statModifierKeys';

/**
 * 暴击判定结果
 *
 * @property isCrit - 是否触发暴击
 * @property multiplier - 暴击倍率（暴击时为 CRIT_DAMAGE_MULTIPLIER，否则 1）
 */
export interface PlayerCritResult {
  isCrit: boolean;
  multiplier: number;
}

/**
 * 从 stat_modifier 列表中提取暴击率加成（百分点）
 *
 * `crit_chance` 的 value 是 0~1 小数（如 0.05 = +5% 暴击率），转换为百分点（+5）后
 * 与 `attrs.critChance` 同口径相加。P21-012 起对外导出，供属性面板按来源分组算出
 * 「被动 +8% / 天赋 +6%」这类分解说明——换算只有这一处，面板不自造第二套乘法。
 *
 * 非法值处理：非有限值（NaN / Infinity）逐条丢弃，与原 `extractCritModifiers` 一致。
 */
export function extractCritChancePoints(
  modifiers: ReadonlyArray<StatModifierEntry> | undefined,
): number {
  let critChanceBonus = 0;
  for (const m of modifiers ?? []) {
    if (!Number.isFinite(m.value)) continue;
    if (m.stat === STAT_MOD_KEY.CRIT_CHANCE) {
      // value 是 0~1 小数，乘 100 转换为百分点（与 attrs.critChance 同口径）
      critChanceBonus += m.value * 100;
    }
  }
  return critChanceBonus;
}

/**
 * 从 stat_modifier 列表中提取暴击相关加成
 *
 * P3-146：将 passive 的 crit_chance / crit_damage_multiplier 转换为暴击判定可用参数。
 * 暴击率部分复用 `extractCritChancePoints`，避免同一条词条有两份换算式。
 *
 * @returns { critChanceBonus, critDamageMultiplierBonus } — 暴击率百分点加成与暴击伤害倍率加成
 */
function extractCritModifiers(
  modifiers: ReadonlyArray<StatModifierEntry> | undefined,
): { critChanceBonus: number; critDamageMultiplierBonus: number } {
  if (!modifiers || modifiers.length === 0) {
    return { critChanceBonus: 0, critDamageMultiplierBonus: 0 };
  }
  let critDamageMultiplierBonus = 0;
  for (const m of modifiers) {
    if (!Number.isFinite(m.value)) continue;
    if (m.stat === STAT_MOD_KEY.CRIT_DAMAGE_MULTIPLIER) critDamageMultiplierBonus += m.value;
  }
  return { critChanceBonus: extractCritChancePoints(modifiers), critDamageMultiplierBonus };
}

/**
 * 解析暴击伤害倍率（P19-013 抽为共享通道）
 *
 * 暴击率算法各攻击方不同（玩家取 attrs.critChance、宠物按主人主属性推导），
 * 但**倍率口径必须唯一**：`CRIT_DAMAGE_MULTIPLIER × (1 + crit_damage_multiplier 词条)`，
 * 并保留 4 倍上限钳制（P14-008）。原宠物分支硬取 `CRIT_DAMAGE_MULTIPLIER`，
 * 完全不吃暴伤词条，导致宠物暴击低于配置预期，故导出本函数供其复用。
 *
 * @param isCrit - 本次是否暴击
 * @param statModifiers - 攻击方的 stat_modifier 列表（仅消费 crit_damage_multiplier）
 */
export function resolveCritMultiplier(
  isCrit: boolean,
  statModifiers?: ReadonlyArray<StatModifierEntry>,
): number {
  if (!isCrit) return 1;
  const { critDamageMultiplierBonus } = extractCritModifiers(statModifiers);
  return Math.min(CRIT_DAMAGE_MULTIPLIER * 4, CRIT_DAMAGE_MULTIPLIER * (1 + critDamageMultiplierBonus));
}

/**
 * 解析玩家的最终暴击率（百分点，已钳制）
 *
 * P21-012：原先这行算式只存在于 `rollPlayerCrit` 内部，属性面板拿不到，只能显示
 * `attributes.critChance`（基础属性派生值），于是面板与结算分叉成两个数——
 * 面板 18%、结算按 24% 判定，玩家据此以为天赋/被动没生效。
 *
 * 把它抽成导出函数后，**面板显示的数与判定用的数是同一次调用的结果**，
 * 连 `[0, 100]` 钳制与「非有限值归 0」两条防御都不需要在展示侧重写一遍。
 *
 * 口径：`面板基础值 + Σ(crit_chance 词条 ×100)`，钳制 [0,100]。
 * 战斗内传完整词条列表，战斗外面板传 `playerStatModifiers` 合成的三源列表。
 *
 * @param attrs - 角色属性（读取 `critChance` 百分点）
 * @param statModifiers - 玩家的 `stat_modifier` 词条列表，可缺省（等价于只取基础值）
 * @returns 最终暴击率百分点（0 ~ 100）
 */
export function resolvePlayerCritChance(
  attrs: Pick<Attributes, 'critChance'>,
  statModifiers?: ReadonlyArray<StatModifierEntry>,
): number {
  const rawChance = attrs.critChance + extractCritChancePoints(statModifiers);
  // P14-008 修复：钳制 [0, 100]，防止 NaN/负值传入 rng.bool
  return Math.max(0, Math.min(100, Number.isFinite(rawChance) ? rawChance : 0));
}

/**
 * 玩家暴击判定
 *
 * 内部将角色 attrs.critChance（百分比，如 5 表示 5%）归一化为 0~1 小数后调用 rng.bool。
 * 倍率统一来自 `CRIT_DAMAGE_MULTIPLIER` 常量，避免硬编码 1.5。
 *
 * P3-146：可选传入 statModifiers，叠加 crit_chance（暴击率）和 crit_damage_multiplier
 * （暴击伤害倍率）类被动加成。暴击率上限 100%，避免 rng.bool 接收 >1 的概率值。
 *
 * @param attrs - 角色属性（需包含 critChance 百分比值）
 * @param rng   - 可选 RNG 注入（用于测试与回放），默认使用 defaultRng
 * @param statModifiers - 可选的 stat_modifier 列表（来自被动技能 getStatModifiers()）
 */
export function rollPlayerCrit(
  attrs: Attributes,
  rng: Rng = defaultRng,
  statModifiers?: ReadonlyArray<StatModifierEntry>,
): PlayerCritResult {
  const isCrit = rng.bool(resolvePlayerCritChance(attrs, statModifiers) / 100);
  // P14-008 修复：暴击倍率上限钳制，防止极端 crit_damage_multiplier 叠加导致一击必杀
  return { isCrit, multiplier: resolveCritMultiplier(isCrit, statModifiers) };
}
