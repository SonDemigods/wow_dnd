/**
 * @fileoverview 技能模块服务层（纯函数集合）
 * @description 所有函数均为纯函数——无状态、无副作用、无异步操作、无外部依赖（仅依赖类型定义）。
 *              负责技能伤害计算、Buff 效果计算、施放条件校验等核心业务逻辑。
 *              状态管理、持久化、异步编排全部交由 Store 层处理。
 * @module skill
 */

import type { Skill, SkillBar, SkillBuffEffect, SkillType, StatKey } from './types';
import { skillRankMultiplier } from './types';
import type { Stats } from '@/modules/character';
// P20-035②：零冷却生命恢复技能的内置冷却（config/combat.ts 无依赖，不构成模块环）
import { HEAL_RESTORE_MIN_COOLDOWN } from '@/config/combat';

// ============================================================================
// 类型守卫
// ============================================================================

/**
 * 合法的技能目标类型集合
 *
 * 用于 `isValidTargetType` 类型守卫的运行时校验，确保从 DB 读取的 string
 * 在收窄为字面量联合类型前通过运行时验证。
 */
const VALID_TARGET_TYPES: ReadonlySet<NonNullable<Skill['targetType']>> = new Set([
  'single',
  'all_enemies',
  'self',
  'ally',
]);

/**
 * 技能目标类型类型守卫
 *
 * 运行时校验 `data.targetType`（DB 中存储为 string）是否为合法的目标类型字面量。
 * 替代 `as Skill['targetType']` 不安全类型断言，确保类型收窄基于运行时数据。
 *
 * @param value - 待校验的字符串值（通常来自 DB 读取）
 * @returns 为 true 时收窄为 `Skill['targetType']`，为 false 时调用方应使用 undefined
 *
 * @see toSkill 在 DB → 运行时转换中使用此守卫
 */
export function isValidTargetType(value: string | undefined | null): value is NonNullable<Skill['targetType']> {
  return value != null && VALID_TARGET_TYPES.has(value as NonNullable<Skill['targetType']>);
}

// ============================================================================
// 伤害/效果计算
// ============================================================================

/**
 * 计算技能伤害/效果值（综合核心算法）
 *
 * 根据技能类型选择对应的属性加成公式，计算最终效果值。
 * 公式通用结构：`基础值 + 属性 × 系数`，不同技能类型对应不同属性：
 *
 * | 技能类型         | 加成属性 | 系数来源                       |
 * |------------------|----------|-------------------------------|
 * | physical_damage  | STR(力量) | effect.coefficient 或等级系数  |
 * | magic_damage     | INT(智力) | effect.coefficient 或等级系数  |
 * | health_restore   | WIS(智慧) | effect.coefficient 或等级系数  |
 * | mana_restore     | INT(智力) | effect.coefficient 或等级系数  |
 * | buff / debuff    | —        | 固定返回 0（效果通过 buffs 字段计算） |
 *
 * 系数优先级：`skill.effect.coefficient`（手动指定）> `getSkillCoefficient(等级 tier, type)`（自动计算）
 *
 * P20-035①：tier 的取值等级由 `unlockLevel` 改为 **`max(unlockLevel, 施法者当前等级)`**。
 * 原实现把「技能解锁等级」当作 tier 的唯一来源，而 tier 表表达的其实是
 * 「施法者等级 → 属性转化为技能威力的比例」——解锁等级恒 ≤ 当前等级（`castSkill` 的
 * unlockLevel 门禁），于是任何 Lv1 技能在其后的 19 级里系数**冻结在 tier 0**，
 * 玩家等级成长只剩属性点一条腿，治疗/伤害曲线与敌人成长脱钩（P20-035 的空转局即由此而来）。
 * 改为按当前等级取 tier 后，`max()` 的下限只对 T1-3 天赋提前解锁的技能生效
 * （此时按解锁等级取，保留"提前解锁=提前拿到完整 tier"的天赋收益）。
 *
 * @param skill - 技能数据（需要 effect.value、effect.coefficient、unlockLevel、type 字段）
 * @param stats - 角色核心属性（STR/INT/WIS/DEX 四维）
 * @param consumedAmount - 终结技消耗的副资源数量（缺省不缩放）
 * @param characterLevel - P20-035①：施法者当前等级；缺省时回退 `unlockLevel`（保持旧口径）
 * @returns 计算后的最终效果值（已 `Math.floor` 向下取整）
 *
 * @see getSkillCoefficient 自动系数计算逻辑
 * @see calculateBuffValue buff/debuff 类型使用此函数计算单个效果值
 *
 * @example
 * // 物理伤害技能：基础 50 + 力量 15 × 系数 0.5 = 57
 * calculateSkillDamage({ type: 'physical_damage', effect: { value: 50 } }, { str: 15 })
 */
export function calculateSkillDamage(
  skill: Skill,
  stats: Stats,
  consumedAmount?: number,
  characterLevel?: number
): number {
  // buff/debuff：不通过此函数计算伤害，返回 0 占位
  if (skill.type === 'buff' || skill.type === 'debuff') return 0;

  const statKey = skill.effect.statKey ?? defaultStatForType(skill.type);
  // P15-412 修复：按设计口径 'damage' = 伤害 / 法力恢复，仅生命恢复走 heal 系数。
  // 原实现把 mana_restore 归入 isHeal，回蓝只取 heal 系数（0.30~0.56），约为设计值 60%。
  const isHeal = skill.type === 'health_restore';
  // P20-035①：tier 按 max(解锁等级, 当前等级) 取（未传当前等级时等价于旧口径）
  const tierLevel = Math.max(skill.unlockLevel, characterLevel ?? skill.unlockLevel);
  const coef = skill.effect.coefficient ?? getSkillCoefficient(tierLevel, isHeal ? 'heal' : 'damage');
  // P17-010：技能等级缩放（rank 1 = 1.0，每级 +10%），作用于属性加成后的基础值
  const base = (skill.effect.value + stats[statKey] * coef) * skillRankMultiplier(skill.rank ?? 1);

  // 终结技缩放：消耗全部副资源，效果按数量线性缩放
  if (skill.scalingResource && consumedAmount && consumedAmount > 0) {
    const multiplier = skill.scalingMultiplier ?? 1.0;
    return Math.floor(base * consumedAmount * multiplier);
  }

  return Math.floor(base);
}

/**
 * 按 SkillType 返回默认的加成属性键
 *
 * 未配置 `effect.statKey` 时使用此映射，保持向后兼容。
 */
function defaultStatForType(type: SkillType): StatKey {
  switch (type) {
    case 'physical_damage':
      return 'str';
    case 'magic_damage':
      return 'int';
    case 'health_restore':
      return 'wis';
    case 'mana_restore':
      return 'int';
    default:
      return 'int';
  }
}

/**
 * 按等级获取技能属性加成系数（分层缩放算法）
 *
 * 系数随等级阶梯式提升，模拟"等级越高，属性转化为技能威力的比例越高"的 RPG 设计。
 * 分层规则（按 tier 取值等级，覆盖 1-20 级；P20-035① 后该等级 = 施法者当前等级）：
 *
 * | 等级区间  | Tier | damage 系数 | heal 系数 |
 * |-----------|------|-------------|-----------|
 * | 1-2       | 0    | 0.50        | 0.30      |
 * | 3-5       | 1    | 0.55        | 0.34      |
 * | 6-8       | 2    | 0.62        | 0.38      |
 * | 9-12      | 3    | 0.72        | 0.43      |
 * | 13-16     | 4    | 0.84        | 0.49      |
 * | 17-20     | 5    | 0.98        | 0.56      |
 *
 * 递增型曲线：高等级系数接近 1.0，保证 Lv20 玩家的技能伤害与主属性成长同步，
 * 避免系数停滞导致后期技能伤害不足。
 *
 * P20-035① 口径变更：本函数的**入参语义**由「技能解锁等级」改为「tier 取值等级」，
 * 函数体的分层映射与曲线值不变（既有断言 `getSkillCoefficient(13, 'damage') = 0.84`
 * 之类的用例继续成立）。变更只发生在调用方 `calculateSkillDamage` 传入的等级上，
 * 详见该函数的 P20-035① 说明。
 *
 * @param level - tier 取值等级（1-20）：P20-035① 后为 `max(技能解锁等级, 施法者当前等级)`
 * @param type - 计算类型（'damage' = 伤害/法力恢复，'heal' = 生命恢复，'buff' = 固定 0）
 * @returns 属性加成系数
 *
 * @remarks 此函数为模块内部辅助函数，不应被外部直接调用。外部应通过 `calculateSkillDamage` 间接使用。
 */
export function getSkillCoefficient(level: number, type: 'damage' | 'heal' | 'buff'): number {
  // buff 类型不受属性影响，固定返回 0
  if (type === 'buff') return 0;

  // 各区间系数表（递增型曲线）
  const damageCoefficients = [0.50, 0.55, 0.62, 0.72, 0.84, 0.98];
  const healCoefficients = [0.30, 0.34, 0.38, 0.43, 0.49, 0.56];

  // 分层映射：Lv 1-2 / 3-5 / 6-8 / 9-12 / 13-16 / 17-20
  const tier = level <= 2 ? 0
    : level <= 5 ? 1
    : level <= 8 ? 2
    : level <= 12 ? 3
    : level <= 16 ? 4
    : 5;

  return type === 'heal' ? healCoefficients[tier] : damageCoefficients[tier];
}

/**
 * 取技能的生效冷却回合数（配置冷却 + 内置冷却）
 *
 * P20-035②：`cooldown: 0` 的**生命恢复**技能补 `HEAL_RESTORE_MIN_COOLDOWN` 内置冷却。
 *
 * 病理：`paladin_holy_light`（`cooldown: 0 / mpCost: 12`）配合 `cha` 同时抬高治疗量与
 * `maxMana`（每点 +2），使玩家能在同一场战斗里连续把回合全部投给治疗，
 * 治疗吞吐单调高于敌方输出 → 永不濒死、也打不死 Boss 的空转局。
 * 内置 1 回合冷却让"回一回合血"必须让出一次输出回合，把治疗从"无代价的回合替代"
 * 变成"有代价的回合取舍"，同时不改动任何技能的单次治疗量（保留治疗职业的手感）。
 *
 * 口径边界：
 * - 只对 `health_restore` 生效。`mana_restore` 不吃 `healBonus` 且不回血，不是本项病理；
 * - 配置了 `cooldown > 0` 的技能完全按配置走，内置值只是**下限**，不做上限钳制；
 * - 敌方技能走 `enemy/store.ts` 的 `recordCooldown`，不经过本函数（本函数属玩家施放路径）。
 *
 * @param skill - 技能数据
 * @returns 生效冷却回合数（0 = 无冷却）
 *
 * @see src/modules/skill/composables/useSkillCasting.ts castSkill 冷却写入处
 * @see src/components/common/SkillTags.vue 冷却标签展示（与结算同口径）
 */
export function getSkillCooldown(skill: Skill): number {
  const configured = skill.cooldown ?? 0;
  if (configured > 0) return configured;
  return skill.type === 'health_restore' ? HEAL_RESTORE_MIN_COOLDOWN : 0;
}

/**
 * 计算 Buff/Debuff 技能的实际效果值（受属性加成）
 *
 * 每种效果类型有不同的属性加成规则，根据游戏平衡需求手动调校。
 *
 * 效果分类及加成规则：
 *
 * **百分比类（影响攻防数值的百分比变化）**
 * - attack_up / attack_down：`value + WIS × 0.30`
 * - defense_up / defense_down：`value + WIS × 0.25`
 * - vulnerable（易伤）：`value + WIS × 0.20`
 *
 * **固定值类（HP 相关的持续效果，缩放匹配 HP 成长曲线）**
 * - poison（中毒）：`value + WIS × 0.50`
 * - burn（灼烧）：`value + WIS × 0.60`
 * - regen（再生）：`value + WIS × 0.50`
 * - shield（护盾）：`value + WIS × 0.80`
 *
 * **控制类（不随属性缩放，稳定控制收益）**
 * - stun / freeze / silence：直接返回 `value`
 *
 * **速度类（敏捷 DEX 加成）**
 * - speed_up / speed_down：`value + DEX × 0.30`
 *
 * @param buffEffect - Buff/Debuff 效果配置（type + value）
 * @param stats - 角色核心属性
 * @param rank - P17-010：技能等级（缺省 1；控制类不随等级缩放，维持控制收益稳定）
 * @returns 经过属性加成后的最终效果值
 *
 * @see SkillBuffEffect 效果配置类型定义
 * @see calculateSkillDamage buff/debuff 技能的伤害计算返回 0，实际效果通过此函数计算
 */
export function calculateBuffValue(buffEffect: SkillBuffEffect, stats: Stats, rank: number = 1): number {
  const base = computeBuffBase(buffEffect, stats);
  // P17-010：控制类（stun/freeze/silence）不随技能等级缩放
  if (buffEffect.type === 'stun' || buffEffect.type === 'freeze' || buffEffect.type === 'silence') {
    return base;
  }
  return Math.floor(base * skillRankMultiplier(rank));
}

/** calculateBuffValue 的等级缩放前基础计算（属性加成公式本体） */
function computeBuffBase(buffEffect: SkillBuffEffect, stats: Stats): number {
  const { type, value } = buffEffect;

  switch (type) {
    // ===== 百分比类：value 即百分比点数，受 WIS 适度加成 =====
    case 'attack_up':
    case 'attack_down':
      return Math.floor(value + stats.wis * 0.30);

    case 'defense_up':
    case 'defense_down':
      return Math.floor(value + stats.wis * 0.25);

    case 'vulnerable':
      return Math.floor(value + stats.wis * 0.20);

    // ===== 固定值类：缩放匹配 HP 成长曲线，高额 WIS 加成使后期 buff 更有价值 =====
    case 'poison':
      return Math.floor(value + stats.wis * 0.50);

    case 'burn':
      return Math.floor(value + stats.wis * 0.60);

    case 'regen':
      return Math.floor(value + stats.wis * 0.50);

    case 'shield':
      return Math.floor(value + stats.wis * 0.80);

    // ===== 控制类：不缩放，保证控制效果的稳定性 =====
    case 'stun':
    case 'freeze':
    case 'silence':
      return value;

    // ===== 速度类：DEX（敏捷）加成 =====
    case 'speed_up':
    case 'speed_down':
      return Math.floor(value + stats.dex * 0.30);

    // 未知效果类型：安全兜底，返回原始值
    default:
      return value;
  }
}

// ============================================================================
// 条件校验
// ============================================================================

/**
 * 判断角色是否可以学习某个技能模板
 *
 * 两个必要条件：
 * 1. 角色等级 >= 技能解锁等级（`unlockLevel`）
 * 2. 角色尚未学习该技能（防重复学习）
 *
 * @param skillTemplate - 要检查的技能模板
 * @param characterLevel - 角色当前等级
 * @param currentSkills - 角色已学技能列表
 * @returns `true` = 可以学习，`false` = 不满足条件
 *
 * @see learnSkill Store 中调用此函数进行学习前校验
 */
export function canLearnSkill(
  skillTemplate: Skill,
  characterLevel: number,
  currentSkills: Skill[]
): boolean {
  // 等级不足 → 不可学习
  if (skillTemplate.unlockLevel > characterLevel) return false;
  // 已学习 → 不可重复学习
  return !currentSkills.some(s => s.id === skillTemplate.id);
}

/**
 * 技能解锁判据（P21-042 单源）
 *
 * 「这个技能现在算不算已解锁」原先有四条各自为政的读取路径：施法 `castSkill`、UI 可用性
 * `canUseSkill`、列表展示 `unlockedSkills` / `lockedSkills`、技能栏装备 `canEquipSkill`。
 * 只有前两条把天赋 `active_unlock`（`effectSummary.unlockedSkills`）当放行依据，后两条只看
 * `unlockLevel`，同一个技能可以「施得出来却装不上技能栏」，也可以「解锁列表里查无此人」。
 *
 * 本函数把四侧收成同一个判据：等级达标 **或** 已被天赋解锁。等级与天赋清单由调用方传入
 * （判据不读 Store，避免 skill 模块反向依赖 character / talents）。
 *
 * @param skill - 待判定技能（只需 id 与 unlockLevel）
 * @param context.level - 角色当前等级
 * @param context.talentUnlockedIds - 天赋 active_unlock 已解锁的技能 ID
 *        （即 `talentStore.effectSummary.unlockedSkills`）
 * @returns `true` = 已解锁
 */
export function isSkillUnlocked(
  skill: Pick<Skill, 'id' | 'unlockLevel'>,
  context: { level: number; talentUnlockedIds: readonly string[] }
): boolean {
  return skill.unlockLevel <= context.level || context.talentUnlockedIds.includes(skill.id);
}

/**
 * 验证技能栏槽位索引是否有效
 *
 * 技能栏固定 4 个槽位（0-3），此函数提供运行时边界检查。
 *
 * @param slotIndex - 待校验的槽位索引
 * @returns `true` = 索引在 0-3 范围内
 *
 * @see SkillSlotIndex 编译时类型约束（字面量联合类型 0|1|2|3）
 * @see equipSkill Store 中调用此函数校验槽位
 */
export function validateSkillBarSlot(slotIndex: number): boolean {
  return slotIndex >= 0 && slotIndex <= 3;
}

/**
 * 检查技能是否已装备在技能栏中
 *
 * 遍历 4 个槽位检查是否存在目标技能 ID。用于 UI 层高亮已装备技能。
 *
 * @param skillBar - 当前技能栏状态
 * @param skillId - 待检查的技能 ID
 * @returns `true` = 已装备在某个槽位中
 */
export function isSkillEquipped(skillBar: SkillBar, skillId: string): boolean {
  return skillBar.slots.includes(skillId);
}

/**
 * canCastSkill 的扩展选项接口（BIZ-11）
 *
 * 封装除技能本身和法力值之外的所有施放前校验输入。
 * 通过对象形式提供，便于未来扩展（如施法材料、距离等）。
 *
 * @property {number} currentMana - 角色当前法力值（必填，对应旧签名第二个参数）
 * @property {boolean} [isSilenced] - 是否处于沉默状态（true 时禁止施放任何技能）
 * @property {number} [currentCooldown] - 当前剩余冷却回合数（>0 表示冷却中；未传入则跳过冷却校验）
 * @property {(resourceType: string, cost: number) => boolean} [hasEnoughResource]
 *           资源充足判定回调，由调用方根据角色实际资源状态实现。
 *           仅当 skill 配置了 `resourceType` + `resourceCost` 且本回调被传入时才执行资源校验。
 *
 * @see canCastSkill 使用此接口进行扩展校验
 */
export interface CanCastSkillOptions {
  currentMana: number;
  isSilenced?: boolean;
  currentCooldown?: number;
  hasEnoughResource?: (resourceType: string, cost: number) => boolean;
  /** T1-3：资源消耗减免比例（0~1 小数，来自天赋 resource_cost_reduction），校验按折后消耗 */
  mpCostReduction?: number;
}

/**
 * 校验技能是否可施放（BIZ-11 四维校验）
 *
 * 校验顺序（短路求值，命中即返回失败原因）：
 * 1. **沉默状态**：`isSilenced === true` → 禁止施放任何技能
 * 2. **冷却时间**：`currentCooldown > 0` → 冷却中
 * 3. **法力值**   ：`currentMana < skill.mpCost` → 法力不足
 * 4. **资源系统** ：skill 配置了 `resourceType` + `resourceCost` 且 `hasEnoughResource` 回调
 *                   返回 false → 资源不足
 *
 * 向后兼容：第二个参数为 `number` 时视为 `currentMana`，等价于 `{ currentMana }`。
 *
 * @param skill - 技能数据
 * @param options - 校验选项对象（或旧签名的 currentMana 数字）
 * @returns 包含校验结果的对象：
 *   - `canCast: true`  → 可以施放（`reason` 为空字符串）
 *   - `canCast: false` → 不可施放（`reason` 为失败原因描述）
 *
 * @see castSkill Store 中调用此函数进行施放前校验
 */
export function canCastSkill(
  skill: Skill,
  options: CanCastSkillOptions | number
): { canCast: boolean; reason: string } {
  // 向后兼容：旧签名第二个参数为 number
  const opts: CanCastSkillOptions = typeof options === 'number'
    ? { currentMana: options }
    : options;

  // 1. 沉默校验
  if (opts.isSilenced) {
    return { canCast: false, reason: '被沉默，无法施放技能' };
  }

  // 2. 冷却校验（未传入 currentCooldown 时跳过）
  if (opts.currentCooldown !== undefined && opts.currentCooldown > 0) {
    return { canCast: false, reason: '技能冷却中' };
  }

  // 3. 法力值校验（P2-76：mpCost 可选，undefined 视为 0；T1-3：按资源减免折后消耗校验，与实际扣除同口径）
  const effectiveMpCost = Math.ceil((skill.mpCost ?? 0) * (1 - (opts.mpCostReduction ?? 0)));
  if (opts.currentMana < effectiveMpCost) {
    return { canCast: false, reason: '法力不足' };
  }

  // 4. 资源系统校验（仅在 skill 配置了 resourceType + resourceCost 且传入回调时执行）
  if (
    skill.resourceType &&
    skill.resourceCost !== undefined &&
    opts.hasEnoughResource
  ) {
    // T1-3：专属资源消耗同样按减免折减（与实际消耗同口径）
    const effectiveResourceCost = Math.ceil(skill.resourceCost * (1 - (opts.mpCostReduction ?? 0)));
    if (!opts.hasEnoughResource(skill.resourceType, effectiveResourceCost)) {
      return { canCast: false, reason: '资源不足' };
    }
  }

  // 5. 终结技校验（scalingResource 技能至少需要 1 点副资源才能施放）
  if (skill.scalingResource && opts.hasEnoughResource) {
    if (!opts.hasEnoughResource(skill.scalingResource, 1)) {
      return { canCast: false, reason: '副资源不足' };
    }
  }

  return { canCast: true, reason: '' };
}
