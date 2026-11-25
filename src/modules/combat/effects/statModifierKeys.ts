/**
 * @fileoverview `stat_modifier` 词条 key 单源登记表（P21-005）
 *
 * 缺陷原貌：被动表 `effect.stat` 有 14 种 key、78 条被动里的 32 条 `stat_modifier`，
 * 但全库只有两处消费方各自硬编码了自己认识的几个 key
 * （`pipeline.ts` 只认 4 个攻击类 key、`critCalc.ts` 只认 2 个暴击类 key）。
 * 于是防御 / 闪避 / 治疗 / 法力四类共 15 条词条**没有任何消费方**：
 * 被动栏挂着、日志照播「触发被动」，数值一点没变，而文件注释还宣称「已接入伤害管线」。
 *
 * 本模块把「哪些 key 存在、谁消费它」收为唯一事实来源：
 * - 各消费方（管线 / 暴击 / 闪避 / 治疗 / 法力通道）改用这里的 key 常量与提取函数；
 * - `usePassiveSkills.getStatModifiers()` 按登记表过滤，未登记的 key 不再混进修正列表；
 * - `src/data/validate.ts` 用同一张表在 DEV 扫描被动配置，新增死词条立即暴露
 *   （与 P20-036「配置 key 必须落在引擎白名单内」的判据一致）。
 *
 * 口径约定（与 `config_class_passives.ts` 文件头 P2-74 的 value 单位约定一致）：
 * 所有 `value` 为百分比小数（0.15 = +15%）。倍率类词条统一以「1 + Σvalue」下发；
 * 百分点类词条（暴击率 / 闪避率 / 治疗加成）统一 ×100 转百分点后与面板同口径相加。
 *
 * @module combat/effects
 */
import type { DamageType } from './types';
import type { StatModifierEntry } from './pipeline';

/**
 * `stat_modifier` 词条 key 常量
 *
 * 命名即语义：`*_multiplier` = 相对倍率（1+Σvalue），`*_percent` / `*_chance` / `*_bonus` =
 * 百分点或百分比增量。数据表必须使用这里的字符串，拼错即被 DEV 校验点名（P21-005）。
 */
export const STAT_MOD_KEY = {
  /** 面板物理攻击力倍率（管线阶段 0.5） */
  PHYSICAL_ATTACK_MULTIPLIER: 'physical_attack_multiplier',
  /** 面板魔法攻击力倍率（管线阶段 0.5） */
  MAGIC_ATTACK_MULTIPLIER: 'magic_attack_multiplier',
  /** 物理额外伤害百分比（管线阶段 1.5） */
  BONUS_PHYSICAL_DAMAGE_PERCENT: 'bonus_physical_damage_percent',
  /** 魔法额外伤害百分比（管线阶段 1.5） */
  BONUS_MAGIC_DAMAGE_PERCENT: 'bonus_magic_damage_percent',
  /** 暴击率百分点（`rollPlayerCrit`） */
  CRIT_CHANCE: 'crit_chance',
  /** 暴击伤害倍率（`resolveCritMultiplier`） */
  CRIT_DAMAGE_MULTIPLIER: 'crit_damage_multiplier',
  /** 物理防御倍率：受到物理伤害 ÷（管线阶段 2.5，P21-005 新接线） */
  PHYSICAL_DEFENSE_MULTIPLIER: 'physical_defense_multiplier',
  /** 魔法防御倍率：受到魔法伤害 ÷（管线阶段 2.5，P21-005 新接线） */
  MAGIC_DEFENSE_MULTIPLIER: 'magic_defense_multiplier',
  /** 闪避率百分点（`resolvePlayerDodgeChance`，P21-005 新接线） */
  DODGE_CHANCE: 'dodge_chance',
  /** 治疗加成百分点（与面板 `healBonus` 同乘区，P21-005 新接线） */
  HEAL_BONUS_MULTIPLIER: 'heal_bonus_multiplier',
  /** 回合开始按最大法力百分比回蓝（被动侧法力授予通道，P21-005 新接线） */
  MANA_REGEN_PERCENT: 'mana_regen_percent',
} as const;

/**
 * key → 消费方说明
 *
 * 键集即「已被引擎消费的 key 白名单」。`src/data/validate.ts` 扫描 `CLASS_PASSIVES` 时，
 * 凡 `stat_modifier` 的 `stat` 不在本表键集内，DEV 即告警——这是 P21-005 的防回归闸：
 * 以后新增词条只有两处真接上才不再告警，挂在配置里的死词条过不了这一关。
 */
export const STAT_MOD_CONSUMER: Readonly<Record<string, string>> = {
  [STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER]: '伤害管线阶段 0.5（物理攻击倍率）',
  [STAT_MOD_KEY.MAGIC_ATTACK_MULTIPLIER]: '伤害管线阶段 0.5（魔法攻击倍率）',
  [STAT_MOD_KEY.BONUS_PHYSICAL_DAMAGE_PERCENT]: '伤害管线阶段 1.5（物理额外伤害百分比）',
  [STAT_MOD_KEY.BONUS_MAGIC_DAMAGE_PERCENT]: '伤害管线阶段 1.5（魔法额外伤害百分比）',
  [STAT_MOD_KEY.CRIT_CHANCE]: 'rollPlayerCrit（暴击率百分点）',
  [STAT_MOD_KEY.CRIT_DAMAGE_MULTIPLIER]: 'resolveCritMultiplier（暴击伤害倍率）',
  [STAT_MOD_KEY.PHYSICAL_DEFENSE_MULTIPLIER]: '伤害管线阶段 2.5（受到物理伤害 ÷倍率）',
  [STAT_MOD_KEY.MAGIC_DEFENSE_MULTIPLIER]: '伤害管线阶段 2.5（受到魔法伤害 ÷倍率）',
  [STAT_MOD_KEY.DODGE_CHANCE]: 'resolvePlayerDodgeChance（闪避率百分点）',
  [STAT_MOD_KEY.HEAL_BONUS_MULTIPLIER]: '治疗乘区（面板 healBonus 同区百分点）',
  [STAT_MOD_KEY.MANA_REGEN_PERCENT]: '被动 on_turn_start → 法力授予通道 grantPercent',
};

/**
 * 已登记但**尚未接线**的 key → 未接线原因
 *
 * 这些 key 既不在 `STAT_MOD_CONSUMER` 键集内，也不允许被静默接受：DEV 校验照常点名，
 * 只是把它们单列为「已知缺口」，以便测试钉住「已知缺口集合不得长大」
 * （新增一条无人消费的词条会让该集合变化，测试即失败）。
 */
export const STAT_MOD_UNWIRED: Readonly<Record<string, string>> = {
  max_mana_multiplier:
    '缺少「战斗外最大法力上限」层：maxMana 由角色存档字段派生，被动是战斗内系统，'
    + '改上限需要跨战斗的属性层设计（P21-005 遗留 L-P21-005a）',
};

/** 已接线 key 列表（供校验器与测试遍历） */
export const SUPPORTED_STAT_MOD_KEYS: readonly string[] = Object.keys(STAT_MOD_CONSUMER);

/**
 * 词条 key → 中文名（战斗日志 / UI 文案的单源词表）
 *
 * 「战斗日志有英文变量」修复：被动 `stat_modifier` / `buff` 词条此前把
 * `dodge_chance`、`corruption_dot` 等配置 key 直接拼进玩家可见日志。
 * 键集必须覆盖 `STAT_MOD_CONSUMER` ∪ `STAT_MOD_UNWIRED` 全部 key 及
 * buff 类词条 key（`corruption_dot`），由测试逐 key 断言，防新增词条漏登记。
 * 别名无需登记：查表前先过 `normalizeStatModKey` 归一。
 */
export const STAT_MOD_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  [STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER]: '物理攻击',
  [STAT_MOD_KEY.MAGIC_ATTACK_MULTIPLIER]: '魔法攻击',
  [STAT_MOD_KEY.BONUS_PHYSICAL_DAMAGE_PERCENT]: '物理额外伤害',
  [STAT_MOD_KEY.BONUS_MAGIC_DAMAGE_PERCENT]: '魔法额外伤害',
  [STAT_MOD_KEY.CRIT_CHANCE]: '暴击率',
  [STAT_MOD_KEY.CRIT_DAMAGE_MULTIPLIER]: '暴击伤害',
  [STAT_MOD_KEY.PHYSICAL_DEFENSE_MULTIPLIER]: '物理防御',
  [STAT_MOD_KEY.MAGIC_DEFENSE_MULTIPLIER]: '魔法防御',
  [STAT_MOD_KEY.DODGE_CHANCE]: '闪避率',
  [STAT_MOD_KEY.HEAL_BONUS_MULTIPLIER]: '治疗加成',
  [STAT_MOD_KEY.MANA_REGEN_PERCENT]: '法力回复',
  max_mana_multiplier: '最大法力',
  corruption_dot: '腐蚀',
};

/**
 * 词条 key → 玩家可见中文名
 *
 * 未登记 key 兜底为「未知属性」而非回显英文原文——配置漏登记最多损失可读性，
 * 不得把 `xxx_chance` 这类内部 key 漏进玩家日志。
 */
export function getStatModDisplayName(stat: string | undefined): string {
  if (!stat) return '未知属性';
  return STAT_MOD_DISPLAY_NAMES[normalizeStatModKey(stat)!] ?? '未知属性';
}

/**
 * 历史别名 → 规范 key（P21-005）
 *
 * 为什么必须有：被动表在首次启动时被**整行 seed 进 IndexedDB**（`config_class_passives`），
 * 而补种是「存在即跳过」的幂等语义（`initializer.ts` P15-912），改常量表里的 key
 * **不会**回灌到既有存档。若引擎只认规范 key，老存档里战士「重甲精通」、
 * 战士 / 猎人 / 盗贼「斩杀本能」四条就会继续是无人认识的死词条——修复形同虚设。
 *
 * 因此引擎在此把两种写法归一，静态配置表则统一改用规范 key（新存档即规范形态）。
 * 别名只减不增：新增词条必须直接登记进 `STAT_MOD_CONSUMER`，不得再加别名。
 */
export const STAT_MOD_ALIAS: Readonly<Record<string, string>> = {
  physical_attack: STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER,
  physical_defense: STAT_MOD_KEY.PHYSICAL_DEFENSE_MULTIPLIER,
};

/**
 * 把词条 key 归一为规范写法
 *
 * @param stat - 配置 / 存档里的词条 key
 * @returns 规范 key；未登记的名字原样返回（由白名单判定负责拒绝）
 */
export function normalizeStatModKey(stat: string | undefined): string | undefined {
  if (stat === undefined) return undefined;
  return STAT_MOD_ALIAS[stat] ?? stat;
}

/**
 * 该 key 是否已被引擎消费（历史别名视为已消费）
 *
 * @param stat - 词条 key（配置里缺省 `stat` 时传 undefined，视为未登记）
 */
export function isSupportedStatModKey(stat: string | undefined): boolean {
  const key = normalizeStatModKey(stat);
  return key !== undefined && Object.prototype.hasOwnProperty.call(STAT_MOD_CONSUMER, key);
}

/**
 * 该 key 是否属于「修正列表」通道
 *
 * `getStatModifiers()` 返回的列表由管线 / 暴击 / 闪避 / 治疗四类消费方就地读取。
 * `mana_regen_percent` 虽然已接线，但它是**回合开始的瞬时结算**（在 `applyPassive`
 * 内直接走法力授予通道），把它放进修正列表只会让四个消费方各自拿到一个自己
 * 不认识的 key，故在此排除。
 */
export function isModifierListStatModKey(stat: string | undefined): boolean {
  const key = normalizeStatModKey(stat);
  return key !== undefined
    && key !== STAT_MOD_KEY.MANA_REGEN_PERCENT
    && Object.prototype.hasOwnProperty.call(STAT_MOD_CONSUMER, key);
}

/**
 * 提取防御方「防御倍率」（按伤害类型取对应 key）
 *
 * 口径说明：本词条与德鲁伊形态 `defenseMultiplier` 同用**除法**通道（1.15 表示
 * 伤害 ÷1.15），而不是把面板 `physicalDefense` 乘 1.15 再喂给减伤公式——后者在
 * `applyDefenseReduction` 的 `max(floor(dmg×0.3), defense)` 保底之下常常**完全不起作用**
 * （防御低于伤害 30% 时乘多少都被保底吞掉），正是 P21-005 要消除的「词条无效」；
 * 且形态减伤已在同一结算点，两类防御加成走两套算式会重演 P21-004 的「同类修正不同结算点」。
 *
 * 非法值处理：非有限值丢弃；负值（增益为负）丢弃——防御词条不应让人受伤更多，
 * 需要「受伤更多」语义的应由 `vulnerable` 类效果表达，而非防御词条。
 *
 * @param modifiers - 已合并的 `stat_modifier` 列表
 * @param damageType - 本次伤害类型，决定取物防还是魔防词条
 * @returns 防御倍率（≥1；无有效词条时为 1）
 */
export function extractDefenseStatMultiplier(
  modifiers: ReadonlyArray<StatModifierEntry> | undefined,
  damageType: DamageType,
): number {
  const key = damageType === 'physical'
    ? STAT_MOD_KEY.PHYSICAL_DEFENSE_MULTIPLIER
    : STAT_MOD_KEY.MAGIC_DEFENSE_MULTIPLIER;
  let bonus = 0;
  for (const m of modifiers ?? []) {
    if (m.stat === key && Number.isFinite(m.value) && m.value > 0) bonus += m.value;
  }
  return bonus > 0 ? 1 + bonus : 1;
}

/**
 * 提取闪避率加成（百分点，与面板 `attributes.dodgeChance` 同口径）
 *
 * 与 `crit_chance` 同一换算约定：配置 value 是 0~1 小数（0.15 = +15 个百分点），
 * 在此 ×100 后由 `resolvePlayerDodgeChance` 与面板值相加。
 */
export function extractDodgeChancePoints(
  modifiers: ReadonlyArray<StatModifierEntry> | undefined,
): number {
  let points = 0;
  for (const m of modifiers ?? []) {
    if (m.stat === STAT_MOD_KEY.DODGE_CHANCE && Number.isFinite(m.value)) points += m.value * 100;
  }
  return points;
}

/**
 * 提取治疗加成（百分点，与面板 `attributes.healBonus` / 套装 `healBonus` 同口径）
 *
 * 换算与套装侧治疗加成一致（`usePlayerSkill` / `usePlayerItem` 里的 `×100`），
 * 三者相加后统一除 `HEAL_BONUS_DIVISOR`，治疗乘区全库只有一处算式。
 */
export function extractHealBonusPoints(
  modifiers: ReadonlyArray<StatModifierEntry> | undefined,
): number {
  let points = 0;
  for (const m of modifiers ?? []) {
    if (m.stat === STAT_MOD_KEY.HEAL_BONUS_MULTIPLIER && Number.isFinite(m.value)) points += m.value * 100;
  }
  return points;
}
