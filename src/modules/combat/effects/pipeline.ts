/**
 * @fileoverview 伤害计算管线
 * @description 4 阶段伤害计算：基础伤害 → 攻击方修正 → 防御方修正 → 护盾/反伤
 *
 * P3-146：阶段 1 接入 stat_modifier 类被动（physical/magic_attack_multiplier、
 * bonus_physical/magic_damage_percent），让法师奥术精通、猎手精准等被动生效。
 * P21-005：这些 key 以及其余通道的 key 收口到 `statModifierKeys.ts` 单源登记表，
 * 本文件不再自行硬编码词条字符串（原硬编码是「半数词条无人消费」的成因之一）。
 */

import type { EffectContainer, EffectContext, DamageType, DamagePipelineResult, Effect, EffectApplyResult } from './types';
import { EffectHandlerRegistry } from './handler';
import { addEffectToContainer } from './container';
import { STAT_MOD_KEY } from './statModifierKeys';
import { defaultRng, type Rng } from '@/utils/rng';
import { DAMAGE_BASE_COEFFICIENT, DAMAGE_RANDOM_RANGE, PLAYER_RANDOM_RANGE_ATTACK_COEFFICIENT, PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT, MAGICAL_DEFENSE_REDUCTION_COEFFICIENT, DEFENSE_REDUCTION_MAX_RATIO } from '@/config/combat';

/**
 * 被动 stat_modifier 条目
 *
 * 由 usePassiveSkills.getStatModifiers() 返回，pipeline 在阶段 1 合并到攻击方修正。
 * - `physical_attack_multiplier` / `magic_attack_multiplier`：面板攻击力倍率（如 0.1 = +10%）
 * - `bonus_physical_damage_percent` / `bonus_magic_damage_percent`：额外伤害百分比（如 0.05 = +5% 最终伤害）
 *
 * 完整 key 清单与各 key 的消费方见 `statModifierKeys.ts`（P21-005 单源登记表），
 * 本模块只负责其中攻击方两个乘区 + 防御方护盾前减伤的读取。
 */
export interface StatModifierEntry {
  stat: string;
  value: number;
}

/**
 * 玩家侧伤害随机范围（P20-003 修复①）
 *
 * `DAMAGE_RANDOM_RANGE` 固定 0~9 不随等级成长，而敌人侧 `damage` 区间随等级缩放，
 * 等级越高敌人的伤害期望与方差优势越大（Lv17 Boss 区间宽 35 vs 玩家恒 9）。
 * 玩家随机范围改为随攻击力派生，使"随机项 / 基础伤害"的比例在各等级保持稳定。
 *
 * 仅玩家侧派生，敌人侧保持 `DAMAGE_RANDOM_RANGE` 定值——敌方随机性由其 `damage`
 * 区间承载（区间本身的降权属 P20-034 之外的 P20-003 修复②，见 enemy/service.ts）。
 *
 * @param attack - 攻击方面板攻击力（物攻或魔攻，与本次伤害类型对应）
 * @returns 随机范围上限（不含），即 `rng.int(0, 返回值 - 1)` 的取值个数
 */
export function playerDamageRandomRange(attack: number): number {
  if (!Number.isFinite(attack) || attack <= 0) return DAMAGE_RANDOM_RANGE;
  return DAMAGE_RANDOM_RANGE + Math.floor(attack * PLAYER_RANDOM_RANGE_ATTACK_COEFFICIENT);
}

/**
 * 计算攻击方原始伤害（不含防御）
 *
 * 按伤害类型选择对应攻击属性（物攻/魔攻），不含防御减免。
 * 防御减免由 applyDefenseReduction 独立处理，确保技能伤害也受防御影响。
 *
 * 随机项按持有者类型分口径（P20-003 修复①）：玩家随攻击力派生，敌人维持定值。
 * 判定依赖 `ctx.ownerType` 而非新增入参，`processDamagePipeline` 签名保持不变。
 *
 * @param rng - 随机数生成器，用于伤害浮动（玩家 0~range-1，敌人 0~9 的整数增量）
 */
function calcAttackDamage(
  attackerCtx: EffectContext,
  damageType: DamageType,
  rng: Rng
): number {
  const attack = damageType === 'physical'
    ? attackerCtx.baseStats.physicalAttack
    : attackerCtx.baseStats.magicAttack;
  // P20-003：仅玩家侧随机项随攻击力派生，敌人侧维持定值（其随机性由 damage 区间承载）。
  // 'pet' 走 baseDamageOverride 进管线，不经过本函数，故无需分口径
  const range = attackerCtx.ownerType === 'player' ? playerDamageRandomRange(attack) : DAMAGE_RANDOM_RANGE;
  return Math.floor(attack * DAMAGE_BASE_COEFFICIENT) + rng.int(0, range - 1);
}

/**
 * 减伤公式：按伤害类型选择对应防御属性（物防/魔防），独立计算减伤
 *
 * 取大值：防御可全额生效，coefficient × 伤害 作为最低保底减免。
 * 无论伤害来源是技能还是普攻，减伤公式始终应用。
 */
function applyDefenseReduction(
  rawDamage: number,
  defenderStats: EffectContext['baseStats'],
  damageType: DamageType
): number {
  const defense = damageType === 'physical' ? defenderStats.physicalDefense : defenderStats.magicDefense;
  const coefficient = damageType === 'physical'
    ? PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT
    : MAGICAL_DEFENSE_REDUCTION_COEFFICIENT;
  // B-002 修复：限制防御减伤不超过伤害的 DEFENSE_REDUCTION_MAX_RATIO（70%），
  // 防止高防御在低伤害区间完全压制攻击（原公式 max(floor(dmg×0.3), defense) 可导致减伤 > 伤害）。
  const maxDefenseReduction = Math.floor(rawDamage * DEFENSE_REDUCTION_MAX_RATIO);
  const cappedDefense = Math.min(defense, maxDefenseReduction);
  const defenseReduction = Math.max(Math.floor(rawDamage * coefficient), cappedDefense);
  return Math.max(1, rawDamage - defenseReduction);
}

/**
 * 从 stat_modifier 列表中提取与当前伤害类型相关的攻击方倍率
 *
 * P3-146：将 passive 的 stat_modifier 转换为管线可用的 multiplier：
 * - `*_attack_multiplier`：作为面板攻击力倍率，减伤前乘入 baseDamage
 * - `bonus_*_damage_percent`：作为最终伤害额外百分比，减伤后乘入预期伤害
 *
 * @returns { attackMultiplier, bonusPercent } — 攻击力倍率与额外伤害百分比
 */
function extractAttackerModifiers(
  modifiers: ReadonlyArray<StatModifierEntry> | undefined,
  damageType: DamageType,
): { attackMultiplier: number; bonusPercent: number } {
  if (!modifiers || modifiers.length === 0) {
    return { attackMultiplier: 1, bonusPercent: 0 };
  }
  let attackBonus = 0;
  let bonusPercent = 0;
  const attackKey = damageType === 'physical' ? STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER : STAT_MOD_KEY.MAGIC_ATTACK_MULTIPLIER;
  const bonusKey = damageType === 'physical' ? STAT_MOD_KEY.BONUS_PHYSICAL_DAMAGE_PERCENT : STAT_MOD_KEY.BONUS_MAGIC_DAMAGE_PERCENT;
  for (const m of modifiers) {
    if (m.stat === attackKey && Number.isFinite(m.value)) {
      // P14-021 修复：attack_multiplier 改为加法叠加（与 bonus_percent 语义一致），
      // 原复利乘法（1.1×1.1=1.21）导致多个百分比加成时收益被高估
      attackBonus += m.value;
    } else if (m.stat === bonusKey && Number.isFinite(m.value)) {
      bonusPercent += m.value;
    }
  }
  return { attackMultiplier: 1 + attackBonus, bonusPercent };
}

/**
 * 防御方「护盾前」减伤修正（P21-004）
 *
 * 缺陷原貌：德鲁伊形态 `defenseMultiplier`、被动 `damage_reduction`、站位减伤三类
 * 防御方修正原先在管线**之外**应用，而护盾在管线阶段 3 内结算——于是护盾按
 * **未减伤**的伤害被消耗，日志「护盾吸收 N」+「造成 M 点伤害」之和大于原始伤害，
 * 数值不守恒，玩家无法核对；形态/被动越硬，护盾被多吞得越多（5%~23%）。
 *
 * 修复后三者与容器内 `defense_up`（阶段 2）同区，统一在护盾之前结算。
 * 各来源保持**逐步取整**（与迁移前各自的 `Math.floor` 口径一致），避免合并取整引入偏差。
 *
 * P21-005 把被动「物理 / 魔法防御力 +N%」词条（`*_defense_multiplier`）也接进本阶段：
 * 原先该词条全库零消费方，被动栏挂着、日志照播，受伤数值分毫未变。
 */
export interface DefenderPreShieldModifiers {
  /** 形态护甲倍率（除法口径：熊形态 1.3 表示伤害 ÷1.3；≤0 或非法值视为 1） */
  formDefenseMultiplier?: number;
  /**
   * 防御类词条倍率（除法口径：`physical/magic_defense_multiplier` 0.15 → 1.15 表示伤害 ÷1.15）
   *
   * P21-005 新接线。倍率由调用方按本次伤害类型经 `extractDefenseStatMultiplier` 取对应 key，
   * 与形态同用除法通道的理由见该函数注释。
   */
  statDefenseMultiplier?: number;
  /** 被动百分比减伤合计（0~1，如 0.2 = 受伤 -20%；上限钳制 0.95） */
  damageReduction?: number;
  /** 站位伤害倍率（1 = 无衰减，0.8 = 后排被前排阻挡 -20%；钳制 [0,1]） */
  positionMultiplier?: number;
}

/**
 * 应用防御方「护盾前」减伤（管线阶段 2.5）
 *
 * 顺序固定为「形态 → 防御词条 → 被动减伤 → 站位」，与迁移前各调用点的外层顺序一致；
 * 无修正项时原样返回，保证未接入该参数的调用点行为完全不变。
 *
 * @param damage - 阶段 2（容器 `defense_up`/`vulnerable`）之后的伤害
 * @param mods - 防御方护盾前修正，可缺省
 * @returns 减伤后、进入护盾结算的伤害
 */
export function applyDefenderPreShieldModifiers(
  damage: number,
  mods?: DefenderPreShieldModifiers,
): number {
  if (!mods || damage <= 0) return damage;
  let result = damage;

  const formMult = mods.formDefenseMultiplier;
  if (formMult !== undefined && Number.isFinite(formMult) && formMult > 0 && formMult !== 1) {
    result = Math.floor(result / formMult);
  }

  // P21-005：防御类词条（物理 / 魔法防御倍率）与形态同区同口径，同在护盾之前
  const statMult = mods.statDefenseMultiplier;
  if (statMult !== undefined && Number.isFinite(statMult) && statMult > 0 && statMult !== 1) {
    result = Math.floor(result / statMult);
  }

  const reduction = mods.damageReduction;
  if (reduction !== undefined && Number.isFinite(reduction) && reduction > 0) {
    result = Math.floor(result * (1 - Math.min(0.95, reduction)));
  }

  const positionMult = mods.positionMultiplier;
  if (positionMult !== undefined && Number.isFinite(positionMult) && positionMult < 1) {
    result = Math.floor(result * Math.max(0, positionMult));
  }

  return Math.max(0, result);
}

/**
 * 执行完整伤害计算管线
 *
 * 阶段 0: 计算原始伤害（技能传 baseDamageOverride 跳过，普攻打 calcAttackDamage）
 * 阶段 0.5: 攻击方攻击力倍率（passive attack_multiplier + effect attack_up/attack_down 合并，减伤前应用）
 * 阶段 1: 减伤公式（始终应用，无论来源是技能还是普攻）
 * 阶段 1.5: 攻击方最终伤害加成 → 预期伤害（stat_modifier 的 bonus_damage_percent，减伤后应用）
 * 阶段 2: 防御方容器修正（defense_up / vulnerable 等）
 * 阶段 2.5: 防御方管线外减伤（形态 / 被动 / 站位）→ P21-004 由管线外迁入，保持在护盾之前
 * 阶段 3: 护盾吸收 → 最终伤害（恒满足 吸收 + 最终 = 阶段 2.5 输出）
 *
 * @param rng - 随机数生成器，默认 `defaultRng`。仅在未传 baseDamageOverride 时用于阶段 0 基础伤害浮动
 * @param attackerStatModifiers - 攻击方 stat_modifier 列表（来自被动技能），可选
 * @param defenderPreModifiers - 防御方「护盾前」减伤（形态 / 被动 / 站位），可选，见 P21-004
 */
export function processDamagePipeline(
  registry: EffectHandlerRegistry,
  attackerEffects: EffectContainer,
  defenderEffects: EffectContainer,
  attackerCtx: EffectContext,
  defenderCtx: EffectContext,
  damageType: DamageType,
  baseDamageOverride?: number,
  rng: Rng = defaultRng,
  attackerStatModifiers?: ReadonlyArray<StatModifierEntry>,
  defenderPreModifiers?: DefenderPreShieldModifiers,
): DamagePipelineResult {
  // 阶段 0: 原始伤害（技能传 override，普攻打 calcAttackDamage）
  // P14-022 修复：负的 baseDamageOverride 静默变为 1 点伤害，难定位。改为显式记录并钳制为 0
  const rawDamage = baseDamageOverride !== undefined
    ? Math.max(0, baseDamageOverride)
    : calcAttackDamage(attackerCtx, damageType, rng);

  // 提取 passive stat_modifier 的攻击力倍率与最终伤害加成
  const { attackMultiplier, bonusPercent } = extractAttackerModifiers(attackerStatModifiers, damageType);

  // 阶段 0.5: 攻击方攻击力倍率（减伤前应用）
  // P9-041 修复：attackMultiplier 在防御减免前应用（影响"面板攻击力"层），
  // 否则当防御值大于 coefficient×伤害 时，攻击力倍率被过度削减
  // P10-039 修复：effect 系统的 attack_up/attack_down（attackerMod）与 passive 的
  // attack_multiplier 同属"攻击加成"，统一在减伤前合并应用，避免同类修正被拆到减伤两侧
  const attackerMod = registry.reduceMultiplier(attackerEffects, 'getAttackerDamageMod', attackerCtx);
  // P2-5：NaN 防御，效果系统返回 NaN（除零/未初始化）时归零，防止腐蚀 HP 状态
  const safeAttackerMod = Number.isFinite(attackerMod) ? attackerMod : 1;
  const combinedAttackMultiplier = attackMultiplier * safeAttackerMod;
  const scaledDamage = Math.floor(rawDamage * combinedAttackMultiplier);

  // 阶段 1: 减伤公式（始终应用，无论来源是技能还是普攻）
  const defendedDamage = applyDefenseReduction(scaledDamage, defenderCtx.baseStats, damageType);

  // 阶段 1.5: 攻击方最终伤害加成 → 预期伤害
  // bonus_percent 是独立最终伤害加成，保持在减伤后（如猎手鹰眼 +5% 物理伤害）
  const baseDamage = defendedDamage;
  const expectedDamage = Math.floor(baseDamage * (1 + bonusPercent));

  // 阶段 2: 防御方容器修正（defense_up / vulnerable 等效果）
  const defenderMod = registry.reduceMultiplier(defenderEffects, 'getDefenderDamageMod', defenderCtx);
  const safeDefenderMod = Number.isFinite(defenderMod) ? defenderMod : 1;
  const containerAdjusted = Math.floor(expectedDamage * safeDefenderMod);

  // 阶段 2.5: 防御方「护盾前」减伤（形态 / 被动 / 站位）→ actualDamage
  // P21-004：这三类减伤原先散落在管线之外、护盾之后，导致护盾按未减伤伤害被消耗。
  // 迁入后 actualDamage 即「进入护盾结算的伤害」，恒满足 absorbed + finalDamage === actualDamage
  const actualDamage = applyDefenderPreShieldModifiers(containerAdjusted, defenderPreModifiers);

  // 阶段 3: 护盾吸收 → 最终伤害
  const absorbed = registry.reduceSum(defenderEffects, 'getDamageAbsorb', defenderCtx, actualDamage);
  const rawFinal = actualDamage - absorbed;
  const finalDamage = Number.isFinite(rawFinal) ? Math.max(0, rawFinal) : 0;

  return { expectedDamage, actualDamage, absorbed, finalDamage };
}

/**
 * 对目标施加效果（辅助函数，封装 addEffect + registry.onApply）
 *
 * P14-004 修复：仅当效果实际被添加到容器中时才调用 onApply 回调，
 * 避免 max 合并/additive 溢出时对未入容器的"幽灵效果"施加副作用。
 *
 * P15-016 修复：返回 addEffectToContainer 的实际生效结果（含 outcome），
 * 供调用方（如施盾逻辑）据"新增/合并/被吞"给出准确反馈。
 */
export function applyEffect(
  registry: EffectHandlerRegistry,
  container: EffectContainer,
  effect: Effect,
  ctx: EffectContext
): EffectApplyResult {
  // P4-004：传入 registry 使 addEffectToContainer 能调用旧 effect 的 onRemove 回调
  // P10-017 修复：透传 ctx，使 onRemove 回调能读取真实上下文
  const result = addEffectToContainer(container, effect, registry, ctx);

  if (result.applied) {
    const handler = registry.get(effect.type);
    handler?.onApply?.(effect, ctx);
  }
  return result;
}

/**
 * P15-024 修复：计算反伤（thorn）反弹量
 *
 * thorn 效果此前仅存在于类型与 UI 文案，伤害管线无反弹计算 → 纯展示不生效。
 * 受击结算后，攻击者应按受击方容器内 thorn 效果的 value（百分比点数，
 * 与 defense_up/attack_up 等 value 语义一致）反弹等量伤害。
 *
 * 简化直伤规则（避免连锁/复杂化）：
 * - 多个 thorn 效果的 value 累加后一次性计算，不逐条触发；
 * - 不暴击、不参与攻防修正/护盾、不触发连锁反伤；
 * - 至少造成 1 点（value>0 时），value<=0 或无 thorn 时返回 0。
 *
 * @param defenderEffects - 受击方（持有 thorn 效果）的效果容器
 * @param incomingDamage - 受击方本次实际承受的最终伤害
 * @returns 反弹给攻击者的伤害量
 */
export function computeThornReflect(defenderEffects: EffectContainer, incomingDamage: number): number {
  if (incomingDamage <= 0) return 0;
  let percent = 0;
  for (const effect of defenderEffects.effects) {
    if (effect.type === 'thorn' && Number.isFinite(effect.value) && effect.value > 0) {
      percent += effect.value;
    }
  }
  if (percent <= 0) return 0;
  return Math.max(1, Math.floor(incomingDamage * percent / 100));
}
