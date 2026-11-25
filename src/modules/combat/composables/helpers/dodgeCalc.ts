/**
 * @fileoverview 玩家闪避率合成 helper（P21-005）
 *
 * 与 `critCalc.ts` 对称：暴击率有 `rollPlayerCrit(attrs, rng, statModifiers)` 把面板值与
 * 天赋 / 被动词条合成在一处，而闪避此前是**三处各自**直接读
 * `ctx.character.attributes.dodgeChance / 100`（普攻、技能、范围攻击），
 * 于是被动「闪避率 +10%/+12%/+15%」（盗贼闪避大师、武僧醉拳大师、猎人生存本能）
 * 完全没有消费方——被动栏挂着、日志播「触发被动」，闪避概率纹丝不动。
 *
 * 本 helper 是闪避率的**唯一合成口径**：面板 `dodgeChance`（百分点，dex 派生、
 * 受 `DODGE_CHANCE_CAP` 钳制）+ `dodge_chance` 词条（百分点）→ 0~1 判定概率。
 *
 * @module combat/composables/helpers/dodgeCalc
 */
import type { Attributes } from '@/modules/character';
import type { StatModifierEntry } from '../../effects/pipeline';
import { extractDodgeChancePoints } from '../../effects/statModifierKeys';

/**
 * 合成玩家的闪避率（百分点，已钳制到 [0, 100]）
 *
 * P21-059：属性面板此前只能显示 `attrs.dodgeChance`（dex 派生），被动
 * 「闪避率 +10% / +12% / +15%」不进面板——与本模块存在的理由（把这些词条接进结算）
 * 正好是同一件事的另一面。把百分点版本导出后，面板显示的就是判定用的那个数，
 * 且不必对概率做 `× 100` 反算（`29 / 100 = 0.29`，而 `0.29 × 100` 落到
 * 28.999999999999996，向下取整就少一个百分点），展示侧因此无需自造取整规则来对抗浮点尾数。
 *
 * @param attrs - 角色属性（读取百分点口径的 `dodgeChance`）
 * @param statModifiers - 被动 / 天赋 / 套装合并后的 `stat_modifier` 列表，可缺省
 * @returns 闪避率百分点（0 ~ 100）
 */
export function resolvePlayerDodgeChancePoints(
  attrs: Pick<Attributes, 'dodgeChance'>,
  statModifiers?: ReadonlyArray<StatModifierEntry>,
): number {
  const base = Number.isFinite(attrs.dodgeChance) ? attrs.dodgeChance : 0;
  const points = base + extractDodgeChancePoints(statModifiers);
  return Math.max(0, Math.min(100, points));
}

/**
 * 合成玩家本次受击的闪避概率
 *
 * 钳制到 [0,1]（P14-008 同族判据）：面板值与词条叠加后理论上可越界，
 * 而 `rng.bool(p)` 对 p>1 恒真、对 NaN 恒假，越界会静默把闪避变成「必闪 / 从不闪」。
 *
 * @param attrs - 角色属性（读取百分点口径的 `dodgeChance`）
 * @param statModifiers - 被动 / 天赋 / 套装合并后的 `stat_modifier` 列表，可缺省
 * @returns 闪避概率（0~1，供 `rollDodge` 使用）
 */
export function resolvePlayerDodgeChance(
  attrs: Attributes,
  statModifiers?: ReadonlyArray<StatModifierEntry>,
): number {
  return resolvePlayerDodgeChancePoints(attrs, statModifiers) / 100;
}
