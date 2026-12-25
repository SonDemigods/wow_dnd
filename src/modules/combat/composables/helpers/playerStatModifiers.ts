/**
 * @fileoverview 玩家 `stat_modifier` 词条的三源共用构造层（P21-012 前置）
 *
 * 要解决的问题：战斗结算用的词条列表由三个来源现场拼成（职业被动 + 已选天赋 + 已穿套装），
 * 而面板拿不到战斗内的实例，只能显示基础属性派生的值，于是「面板 18% / 结算 24%」——
 * 玩家据此判断天赋与被动没生效，构筑决策失真（P21-012）。
 *
 * 第三批（2026-11-19）判定不修的理由正是「战斗外一份词条列表都拿不到」。本模块把这句
 * 话拆掉：三个来源的数据本身就都在战斗外可达（被动是 `configCache.getPassivesByClassId`、
 * 天赋是 `talentStore.effectSummary.statModifiers`、套装是 `equipmentStore.activeSetBonuses`），
 * 缺的只是**与战斗内同式的构造函数**。故此处只提供纯函数，战斗内外共用同一套：
 *
 * | 来源 | 战斗内 | 战斗外 | 共用函数 |
 * |------|--------|--------|----------|
 * | 职业被动 | `usePassiveSkills.getStatModifiers` | `configCache.getPassivesByClassId` | `passiveStatModifiers` |
 * | 已选天赋 | `ctx.talent.statModifiers` | `talentStore.effectSummary.statModifiers` | 同一 store 字段，无需构造 |
 * | 已穿套装 | `useSetBonusHooks.getPassiveStatModifiers` | `equipmentStore.activeSetBonuses` | `collectSetBonusIntents` + `setPassiveModifiers` |
 *
 * 依赖方向：本模块只依赖 `character` 的类型与 `equipment` 的**深路径**模块
 * （`setService` / `setBonusRegistry`），不经 `@/modules/equipment` 桶文件——
 * 桶文件把 store 与 UI 描述层一并拉进来，历史上在 talents 侧造成过运行时环依赖。
 *
 * @module combat/composables/helpers/playerStatModifiers
 */
import type { Attributes, PassiveSkill } from '@/modules/character';
import { reportUnownedSetBonusKind, type SetProgress } from '@/modules/equipment/setService';
import { executeSetBonus, type SetBonusIntent, type SetBonusSource } from '@/modules/equipment/setBonusRegistry';
import type { StatModifierEntry } from '../../effects/pipeline';
import { extractHealBonusPoints, isModifierListStatModKey, normalizeStatModKey } from '../../effects/statModifierKeys';

// ==================== 被动条件求值 ====================

/**
 * 被动条件求值所需的状态快照
 *
 * `usePassiveSkills.evaluateCondition` 原来直接读 `ctx.character` 与敌人实例，战斗外没有
 * 这两个对象。把「读哪些实时值」收成一个快照参数后，同一份求值式在两侧通用：
 * - 战斗内：由 `ICombatContext` + 敌人实例填充；
 * - 战斗外：由角色 Store 的 `hp / maxHp / mana / maxMana` 填充，`targetHpRatio` 缺省。
 *
 * `targetHpRatio` 缺省的语义是**条件不成立**，与战斗内 `evaluateCondition` 里
 * 「`target_hp` 条件未传 targetId 直接返回 false」逐字一致——战斗外面板不会把
 * 「斩杀本能」这类只对残血目标生效的词条算进面板值。
 */
export interface PassiveConditionSnapshot {
  /** 玩家当前生命百分比（hp / maxHp） */
  readonly hpRatio: number;
  /** 玩家当前法力百分比（mana / maxMana；maxMana ≤ 0 时应传 0） */
  readonly mpRatio: number;
  /** 目标敌人生命百分比；无目标（战斗外或单体判定未指定目标）时缺省 */
  readonly targetHpRatio?: number;
}

/**
 * 求值被动条件表达式
 *
 * 支持 `'hp < 0.3'`、`'mp < 0.3'`、`'target_hp < 0.2'` 三种左侧量与
 * `< <= > >= == !=` 六种比较符，算式与取默认值的行为与
 * `usePassiveSkills.evaluateCondition` 完全一致（本函数即由该函数抽出）：
 * - 无法解析的条件串 → 视为成立（配置侧漏写比较符时不放走效果）；
 * - 未知左侧量 → 视为不成立（避免拿初始值 0 参与比较而误判，P1-9）。
 *
 * @param condition - 条件表达式字符串
 * @param snapshot - 实时状态快照
 * @returns 条件是否成立
 */
export function evaluatePassiveCondition(condition: string, snapshot: PassiveConditionSnapshot): boolean {
  const match = condition.match(/(\w+)\s*([<>=!]+)\s*([\d.]+)/);
  if (!match) return true;
  const [, stat, op, valueStr] = match;
  const value = parseFloat(valueStr);
  let currentValue = 0;
  if (stat === 'hp') {
    currentValue = snapshot.hpRatio;
  } else if (stat === 'mp') {
    currentValue = snapshot.mpRatio;
  } else if (stat === 'target_hp') {
    // 无目标即不成立（与战斗内 `if (!targetId) return false` 同口径）
    if (snapshot.targetHpRatio === undefined) return false;
    currentValue = snapshot.targetHpRatio;
  } else {
    return false;
  }
  switch (op) {
    case '<': return currentValue < value;
    case '<=': return currentValue <= value;
    case '>': return currentValue > value;
    case '>=': return currentValue >= value;
    case '==': return currentValue === value;
    case '!=': return currentValue !== value;
    default: return true;
  }
}

// ==================== 来源一：职业被动 ====================

/**
 * 从被动列表中取出当前生效的属性修正词条
 *
 * 过滤口径与 `usePassiveSkills.getStatModifiers` 一致（本函数即由该函数抽出）：
 * - 只取 `effect.type === 'stat_modifier'`；
 * - 只取已在 `statModifierKeys.ts` 登记消费方的 key（未登记的死词条与瞬时型
 *   `mana_regen_percent` 不进列表，P21-005）；
 * - 按 `evalCondition` 实时过滤条件；
 * - 以规范 key 下发（存档里的历史别名在此归一）。
 *
 * @param passives - 被动技能列表（调用方按职业过滤）
 * @param evalCondition - 条件求值器（战斗内注入读战斗态的版本，战斗外注入读快照的版本）
 * @param targetId - 可选目标敌人 ID，透传给求值器用于 `target_hp` 条件
 * @returns 属性修正词条列表
 */
export function passiveStatModifiers(
  passives: readonly PassiveSkill[],
  evalCondition: (condition: string, targetId?: string) => boolean,
  targetId?: string,
): StatModifierEntry[] {
  const result: StatModifierEntry[] = [];
  for (const p of passives) {
    if (p.effect.type !== 'stat_modifier') continue;
    if (!isModifierListStatModKey(p.effect.stat)) continue;
    if (p.effect.condition && !evalCondition(p.effect.condition, targetId)) continue;
    if (p.effect.stat) {
      result.push({ stat: normalizeStatModKey(p.effect.stat)!, value: p.effect.value });
    }
  }
  return result;
}

// ==================== 来源三：已穿套装 ====================

/**
 * 收集指定时机的所有已激活套装触发效果意图
 *
 * 由 `useSetBonusHooks.collectIntents` 抽为共用函数：`passive` 时机产出的修正词条
 * 既要喂给战斗结算（`getPassiveStatModifiers`），也要喂给战斗外的属性面板，
 * 两处必须是同一份遍历与同一份执行器调用。
 *
 * 分支口径保持不变（P15-213）：
 * - `kind === 'trigger'` → 交执行器下发意图；
 * - `kind === 'percent_stat' | 'resource'` → 无归属方，按 setId+kind 去重上报；
 * - `kind === 'stat'` → 由 equipment 侧计入 `bonusStats`（已含进面板基础属性），此处不处理。
 *
 * @param activeSetBonuses - 已激活的套装进度
 * @param source - 触发时机
 * @returns 执行器下发的效果意图列表
 */
export function collectSetBonusIntents(
  activeSetBonuses: ReadonlyArray<SetProgress>,
  source: SetBonusSource,
): SetBonusIntent[] {
  const intents: SetBonusIntent[] = [];
  const emit = (intent: SetBonusIntent): void => { intents.push(intent); };
  for (const progress of activeSetBonuses) {
    for (const tier of progress.activeTiers) {
      for (const bonus of tier.bonuses) {
        if (bonus.kind === 'trigger') {
          executeSetBonus(bonus.triggerId, {
            characterId: '',
            piecesEquipped: progress.equippedPieces,
            source,
            emit,
          });
        } else if (bonus.kind === 'percent_stat' || bonus.kind === 'resource') {
          reportUnownedSetBonusKind(progress.setId, bonus.kind);
        }
      }
    }
  }
  return intents;
}

/** 套装 `passive` 时机的修正系数聚合 */
export interface SetPassiveModifiers {
  /** 治疗效果加成（加性小数，0.10 = +10%） */
  readonly healBonus: number;
  /** 暴击率加成（加性小数，0.03 = +3%） */
  readonly critBonus: number;
  /** 魔法伤害加成（加性小数，0.05 = +5%，落地为管线阶段 1.5 的 `bonus_magic_damage_percent`） */
  readonly magicDamageBonus: number;
}

/**
 * 聚合套装 `passive` 时机的修正系数
 *
 * 数值口径为**加性小数**（0.03 = +3%），×100 换百分点由唯一消费方
 * `critCalc.extractCritModifiers` 负责，此处不得提前放大（P16-003：预乘会与消费侧
 * 的 ×100 叠成双次放大，暴击率被钳到 100% 导致每击必暴）。
 */
export function setPassiveModifiers(activeSetBonuses: ReadonlyArray<SetProgress>): SetPassiveModifiers {
  let healBonus = 0;
  let critBonus = 0;
  let magicDamageBonus = 0;
  for (const intent of collectSetBonusIntents(activeSetBonuses, 'passive')) {
    if (intent.kind === 'modifier') {
      if (intent.modifier === 'heal') healBonus += intent.value;
      else if (intent.modifier === 'crit') critBonus += intent.value;
      else if (intent.modifier === 'magic_damage') magicDamageBonus += intent.value;
    }
  }
  return { healBonus, critBonus, magicDamageBonus };
}

/**
 * 把套装修正系数改写成 `stat_modifier` 词条口径
 *
 * - `crit` → `crit_chance`（0~1 小数）
 * - `magic_damage` → `bonus_magic_damage_percent`（加性小数）
 * - `heal` 无 `stat_modifier` 管线字段，由 `usePlayerSkill` / `usePlayerItem` 直接读聚合值
 */
export function setPassiveStatModifiers(m: SetPassiveModifiers): StatModifierEntry[] {
  const result: StatModifierEntry[] = [];
  if (m.critBonus > 0) result.push({ stat: 'crit_chance', value: m.critBonus });
  if (m.magicDamageBonus > 0) result.push({ stat: 'bonus_magic_damage_percent', value: m.magicDamageBonus });
  return result;
}

// ==================== 三源合成 ====================

/** 玩家词条的三源输入 */
export interface PlayerStatModifierSources {
  /** 已按职业过滤的被动技能（`configCache.getPassivesByClassId`） */
  readonly passives: readonly PassiveSkill[];
  /** 天赋聚合词条（`talentStore.effectSummary.statModifiers`） */
  readonly talents: readonly StatModifierEntry[];
  /** 已激活的套装进度（`equipmentStore.activeSetBonuses`） */
  readonly sets: ReadonlyArray<SetProgress>;
  /** C3：已穿戴装备的附魔词条（`equipmentStore.equippedEnchantModifiers`） */
  readonly enchants?: readonly StatModifierEntry[];
  /** 被动条件求值快照 */
  readonly condition: PassiveConditionSnapshot;
}

/**
 * 按来源分组的玩家词条列表
 *
 * 分组的唯一用途是展示层写「被动 +8% / 天赋 +6% / 套装 +7%」这类分解说明
 * （P21-012：面板光给一个合计数，玩家依然无法自查天赋有没有生效）。
 * 数值侧仍只消费 `playerStatModifiers` 的扁平列表，分组不参与任何结算。
 */
export interface PlayerStatModifierGroups {
  /** 职业被动词条 */
  readonly passive: StatModifierEntry[];
  /** 已选天赋词条 */
  readonly talent: StatModifierEntry[];
  /** 已穿套装词条 */
  readonly set: StatModifierEntry[];
  /** C3：已穿戴附魔词条（第四来源，没有附魔时为空数组） */
  readonly enchant: StatModifierEntry[];
}

/**
 * 按来源分组合成玩家词条（战斗外口径：无目标）
 *
 * 是 `playerStatModifiers` 的同一份构造，只是不按顺序拼平。两侧共用到此为止：
 * 战斗内仍走各自 composable 里已有的三源拼接（顺序与传参不同），不参与本函数。
 *
 * @param sources - 三源输入
 * @returns 三个来源各自的词条列表
 */
export function playerStatModifierGroups(sources: PlayerStatModifierSources): PlayerStatModifierGroups {
  return {
    passive: passiveStatModifiers(sources.passives, condition => evaluatePassiveCondition(condition, sources.condition)),
    talent: [...sources.talents],
    set: setPassiveStatModifiers(setPassiveModifiers(sources.sets)),
    // C3：附魔词条是快照，不参与条件求值，直接透传（已由 extractEnchantModifiers 裁剪）
    enchant: sources.enchants ? [...sources.enchants] : [],
  };
}

/**
 * 把分组列表拼平为结算口径的词条列表
 *
 * 拼平顺序（**被动 → 天赋 → 套装 → 附魔**）与战斗内五条结算路径（普攻 / 单体技能 / AOE /
 * 物品 / 宠物）的展开顺序逐字一致。顺序本身不影响暴击率的求和结果，但让两侧列表在
 * 调试输出里可直接逐项比对，避免「看起来不一样」重新变成排查成本。
 * 展示侧需要拼平时必须走本函数，不要在调用处重写顺序。
 */
export function flattenStatModifierGroups(groups: PlayerStatModifierGroups): StatModifierEntry[] {
  return [...groups.passive, ...groups.talent, ...groups.set, ...(groups.enchant ?? [])];
}

/**
 * 合成玩家词条列表（战斗外口径：无目标）
 *
 * 与战斗内的唯一差异是条件快照里没有 `targetHpRatio`，因此 `target_hp` 类条件词条
 * 不计入——这与战斗内「未指定目标时该词条也不生效」是同一口径，不是展示层的妥协。
 *
 * @param sources - 三源输入
 * @returns 合并后的词条列表（面板与结算共用同一换算）
 */
export function playerStatModifiers(sources: PlayerStatModifierSources): StatModifierEntry[] {
  return flattenStatModifierGroups(playerStatModifierGroups(sources));
}

// ==================== 治疗乘区合成（P21-059） ====================

/**
 * 合成玩家的治疗加成合计（百分点）
 *
 * 治疗乘区在库里由**三个来源**汇入同一个百分点口径：
 *
 * | 来源 | 口径 | 取法 |
 * |------|------|------|
 * | 面板基础值 | 百分点（wis/cha 派生） | `attrs.healBonus` |
 * | 已穿套装 | 加性小数（0.10 = +10%） | `setPassiveModifiers(...).healBonus`，本函数内 ×100 |
 * | 被动 / 天赋词条 | 0~1 小数 | `extractHealBonusPoints`（×100 单点在 `statModifierKeys`） |
 *
 * P21-005 接线后这条算式在 `usePlayerSkill`（治疗技能）与 `usePlayerItem`（恢复物品，
 * 经 `computeItemHeal` 透传）各写了一份；属性面板要显示同一口径就是第三份。
 * 收成一个函数后三处调用同一式，展示侧不再自造乘法。
 *
 * 返回的是**未钳制的百分点合计**（与两处既有结算式逐字一致：治疗乘区没有上限，
 * `HEAL_BONUS_DIVISOR` 的除法留在调用方，因为恢复量与技能治疗量的公式不同）。
 * 非有限值逐源归 0——既有写法在 `healBonus` 为 NaN 时会把治疗量整体污染成 NaN，
 * 现网无该取值路径，此处只是把防御收回单点。
 *
 * 不含的两项（不是遗漏）：① 治疗**暴击倍率**（`healCritMultiplier`）是独立乘区，
 * 不属于「治疗加成」；② 德鲁伊形态 `damageMultiplier` 是战斗态乘区。两者都不进面板。
 *
 * @param attrs - 角色属性（读取 `healBonus` 百分点）
 * @param statModifiers - 被动 / 天赋词条列表（套装 heal 不走词条，见 `setHealBonusRatio`）
 * @param setHealBonusRatio - 套装 `passive` 的治疗加成（加性小数，缺省 0）
 * @returns 治疗加成合计（百分点）
 */
export function resolvePlayerHealBonusPercent(
  attrs: Pick<Attributes, 'healBonus'>,
  statModifiers?: ReadonlyArray<StatModifierEntry>,
  setHealBonusRatio = 0,
): number {
  const base = Number.isFinite(attrs.healBonus) ? attrs.healBonus : 0;
  const setPoints = Number.isFinite(setHealBonusRatio) ? setHealBonusRatio * 100 : 0;
  return base + setPoints + extractHealBonusPoints(statModifiers);
}
