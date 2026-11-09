/**
 * @fileoverview 天赋树系统类型定义（Phase 6.2）
 * @description 定义天赋节点、天赋树、天赋效果等核心数据结构。
 *              每个职业拥有 3 系天赋树，玩家通过分配天赋点数激活天赋效果。
 * @module character/talents
 */
import type { ClassType } from '../../character/types';
import type { Stats } from '../../character/types';
import type { ResourceType } from '@/modules/combat';
import type { PetType } from '@/modules/combat';
import type { DamageType } from '@/modules/combat';
import type { EffectType } from '@/modules/combat';

// ============================================================================
// 天赋效果类型
// ============================================================================

/**
 * 资源上限字段联合类型
 *
 * P3-139 修复：将 resource_bonus 的 stat 字段收窄为精确联合类型，
 * 避免拼写错误导致天赋效果静默失效。
 * 形式为 `${ResourceType}_max`，对应 resourceBonuses 的 key。
 */
export type ResourceStatKey = `${ResourceType}_max`;

/**
 * 天赋效果类型枚举
 *
 * - `stat_bonus`：属性加成（力量/敏捷/智力等基础属性，stat 限定为 keyof Stats）
 * - `damage_multiplier`：伤害倍率（可选 damageType 限定物理/魔法，缺省为全类型，T1-1 细分）
 * - `damage_reduction`：伤害减免（受到伤害百分比降低）
 * - `stat_modifier`：战斗属性修正（暴击率/暴击伤害等，与被动 stat_modifier 同口径，T1-2 新增）
 * - `resource_bonus`：资源加成（怒气/能量上限提升等，stat 限定为 ResourceStatKey）
 * - `skill_enhance`：技能增强（特定技能效果提升）
 * - `healing_multiplier`：治疗倍率（治疗效果百分比提升，P2-75 新增，替代 special 的"治疗效果提升"语义）
 * - `unlock_pet`：解锁宠物（P3-156 新增，学习该天赋后解锁指定宠物，由天赋系统在加点时调用 petStore.unlockPet）
 * - `cooldown_reduction`：技能冷却缩减（T1-3 新增）
 * - `resource_cost_reduction`：资源消耗减免（T1-3 新增，覆盖 MP/怒气/能量等）
 * - `proc`：触发效果（T1-3 新增，命中/暴击/受击时按概率施加 combat/effects 效果）
 * - `active_unlock`：解锁主动技能（T1-3 新增，技能进入可用列表）
 *
 * P9-083 修复：移除 `hp_multiplier` 天赋效果类型——该类型在 validate.ts 中已被禁用，
 * 实际天赋配置已全部转为 stat_bonus(con)，属于死代码。
 * T0-2 清理：移除 `special` 天赋效果类型——配置 0 处使用且聚合后无任何消费方（死代码）。
 *
 * P19-032：改为运行时单源常量 `TALENT_EFFECT_TYPES` 派生类型（后台 JSON 校验按它做
 * 枚举门禁），新增 / 删除类型时编译期类型与运行时清单自动一致，不再有第二份清单。
 */
export const TALENT_EFFECT_TYPES = [
  'stat_bonus',
  'damage_multiplier',
  'damage_reduction',
  'stat_modifier',
  'resource_bonus',
  'skill_enhance',
  'healing_multiplier',
  'unlock_pet',
  'cooldown_reduction',
  'resource_cost_reduction',
  'proc',
  'active_unlock',
] as const;

export type TalentEffectType = typeof TALENT_EFFECT_TYPES[number];

/**
 * 基础属性加成效果（stat_bonus）
 *
 * stat 字段限定为 keyof Stats（str/dex/con/int/wis/cha），
 * 编译期拦截 'hp_max' / 'armor' 等非法属性键。
 */
export interface StatBonusEffect {
  type: 'stat_bonus';
  /** 受影响的属性键，必须为 Stats 的合法 key */
  stat: keyof Stats;
  /** 每级天赋提供的属性值（绝对数值，如 str +3） */
  valuePerRank: number;
}

/**
 * 资源上限加成效果（resource_bonus）
 *
 * stat 字段限定为 ResourceStatKey（如 'rage_max' / 'mana_max'），
 * 对应 resourceBonuses 的 key。
 */
export interface ResourceBonusEffect {
  type: 'resource_bonus';
  /** 受影响的资源上限键，形如 `${ResourceType}_max` */
  stat: ResourceStatKey;
  /** 每级天赋提供的资源上限值（整数如 +10 怒气，或小数如 +0.10 法力倍率） */
  valuePerRank: number;
}

/**
 * 技能增强效果（skill_enhance）
 */
export interface SkillEnhanceEffect {
  type: 'skill_enhance';
  /** 目标技能 ID */
  targetSkill: string;
  /** 每级天赋提供的增强值（通常为百分比小数） */
  valuePerRank: number;
}

/**
 * 解锁宠物效果（unlock_pet，P3-156 新增）
 *
 * 学习该天赋后解锁指定宠物。此效果为"一次性解锁"语义，不参与数值累加，
 * 由天赋系统在 learnTalent 时读取天赋定义并调用 petStore.unlockPet(petType)。
 *
 * 典型用途：猎人"野兽掌握"天赋树 T4-T6 节点，解锁猎豹/野猪/魔暴龙。
 *
 * @property {PetType} petType - 要解锁的宠物类型 ID（如 'cat' / 'boar' / 'devilsaur'）
 */
export interface UnlockPetEffect {
  type: 'unlock_pet';
  /** 要解锁的宠物类型 ID（HunterPetType 或 WarlockPetType） */
  petType: PetType;
}

/**
 * 冷却缩减效果（cooldown_reduction，T1-3 新增）
 *
 * 全技能冷却缩减，消费方按聚合值折减冷却回合数（至少保留 1 回合）。
 */
export interface CooldownReductionEffect {
  type: 'cooldown_reduction';
  /** 每级缩减比例（0~1 小数，如 0.05 = 每级 -5% 冷却） */
  valuePerRank: number;
  /** 效果描述（可选，仅用于配置文档化） */
  description?: string;
}

/**
 * 资源消耗减免效果（resource_cost_reduction，T1-3 新增）
 *
 * 覆盖 MP 与专属资源（怒气/能量/集中值等），消费方按聚合值折减消耗。
 */
export interface ResourceCostReductionEffect {
  type: 'resource_cost_reduction';
  /** 每级减免比例（0~1 小数，如 0.05 = 每级 -5% 消耗） */
  valuePerRank: number;
  /** 效果描述（可选，仅用于配置文档化） */
  description?: string;
}

/**
 * 触发效果（proc，T1-3 新增）
 *
 * 命中/暴击/受击时按 chance 概率对 target 施加一个 combat/effects 效果。
 * 触发参数不随天赋等级线性叠加，配置应将 maxRank 设为 1（聚合按一次性收集）。
 */
export interface ProcEffect {
  type: 'proc';
  /** 触发时机：命中 / 暴击 / 受击 */
  trigger: 'on_hit' | 'on_crit' | 'on_damaged';
  /** 触发概率（0~1 小数，如 0.15 = 15%） */
  chance: number;
  /** 施加的效果类型（combat/effects 的 EffectType，如 'stun' / 'burn'） */
  effectType: EffectType;
  /** 效果数值（语义随 effectType，如 burn 每回合伤害） */
  value: number;
  /** 持续回合数 */
  turns: number;
  /** 施加目标：敌人或自身 */
  target: 'enemy' | 'self';
}

/**
 * 解锁主动技能效果（active_unlock，T1-3 新增）
 *
 * 学习该天赋后，指定技能进入玩家可用技能列表（一次性解锁语义，不参与数值累加）。
 */
export interface ActiveUnlockEffect {
  type: 'active_unlock';
  /** 要解锁的技能 ID（config_skills 中的技能） */
  skillId: string;
}

/**
 * 伤害倍率效果（damage_multiplier，T1-1 按伤害类型细分）
 *
 * damageType 缺省时对全部伤害类型生效（兼容旧配置，"全类型池"）；
 * 指定 physical/magical 时仅对该类型伤害生效（"分型池"）。
 * 战斗结算时取 全类型池 + 该伤害类型的分型池。
 */
export interface DamageMultiplierEffect {
  type: 'damage_multiplier';
  /** 受影响的伤害类型，缺省为全类型 */
  damageType?: DamageType;
  /** 每级天赋提供的数值（百分比小数，如 0.05 = 5%） */
  valuePerRank: number;
  /** 效果描述（可选，仅用于配置文档化） */
  description?: string;
}

/**
 * 战斗属性修正效果（stat_modifier，T1-2 新增）
 *
 * 与被动技能的 stat_modifier 同名同构（StatModifierEntry），聚合后并入
 * 伤害管线与暴击判定（rollPlayerCrit）的 statModifiers 通道。
 * 值语义与被动一致：crit_chance / crit_damage_multiplier 均为 0~1 小数
 * （如 0.02 = 每级 +2% 暴击率）。
 */
export interface StatModifierEffect {
  type: 'stat_modifier';
  /** 修正属性键（当前支持暴击相关，与 critCalc/pipeline 消费口径一致） */
  stat: 'crit_chance' | 'crit_damage_multiplier';
  /** 每级天赋提供的值（0~1 小数语义） */
  valuePerRank: number;
  /** 效果描述（可选，仅用于配置文档化） */
  description?: string;
}

/**
 * 无 stat 字段的数值累加效果
 *
 * 涵盖 damage_reduction / healing_multiplier，这些类型仅需 valuePerRank 字段进行累加。
 */
export interface SimpleMultiplierEffect {
  // P9-083 修复：移除 'hp_multiplier'（死代码，validate.ts 已禁用，配置已转为 stat_bonus）
  // T0-2 清理：移除 'special'（死代码）；T1-2：'crit_bonus' 退役，由 stat_modifier 承载暴击语义
  // T1-1：'damage_multiplier' 拆出为 DamageMultiplierEffect（支持 damageType 细分）
  type: 'damage_reduction' | 'healing_multiplier';
  /** 每级天赋提供的数值（百分比小数，如 0.05 = 5%） */
  valuePerRank: number;
  /** 效果描述（可选，仅用于配置文档化） */
  description?: string;
}

/**
 * 天赋效果可辨识联合类型
 *
 * P3-139 修复：将原 `stat?: keyof Stats | string` 宽松类型拆分为可辨识联合，
 * 让 stat_bonus 的 stat 字段编译期保证为 keyof Stats，
 * resource_bonus 的 stat 字段编译期保证为 ResourceStatKey，
 * 消除 'hp_max' 等非法键导致的静默失效 bug。
 */
export type TalentEffect =
  | StatBonusEffect
  | DamageMultiplierEffect
  | StatModifierEffect
  | ResourceBonusEffect
  | SkillEnhanceEffect
  | UnlockPetEffect
  | CooldownReductionEffect
  | ResourceCostReductionEffect
  | ProcEffect
  | ActiveUnlockEffect
  | SimpleMultiplierEffect;

// ============================================================================
// 天赋节点类型
// ============================================================================

/**
 * 天赋节点接口
 *
 * 描述单个天赋的完整信息，包括前置条件、最大等级、效果等。
 *
 * @property {string} id - 天赋唯一标识（如 'warrior_arms_t1'）
 * @property {string} name - 天赋名称
 * @property {string} description - 天赋描述
 * @property {string} icon - 图标（Iconify 格式）
 * @property {number} tier - 天赋层级（1-6，需逐层解锁；T4-T6 为 P3-156 扩展，用于宠物解锁等特殊节点）
 * @property {number} maxRank - 最大等级（通常为 3-5，解锁型节点为 1）
 * @property {string[]} [requires] - 前置天赋 ID 列表（需全部学习到指定等级才可学习）
 * @property {TalentEffect[]} effects - 天赋效果列表
 */
export interface Talent {
  id: string;
  name: string;
  description: string;
  icon: string;
  tier: 1 | 2 | 3 | 4 | 5 | 6;
  col?: 1 | 2 | 3;
  maxRank: number;
  requires?: string[];
  effects: TalentEffect[];
}

// ============================================================================
// 天赋树类型
// ============================================================================

/**
 * 天赋树接口
 *
 * 一个职业的一系天赋集合，按 tier 分层组织。
 *
 * @property {string} id - 天赋树 ID（如 'warrior_arms'）
 * @property {string} name - 天赋树名称（如 '武器'）
 * @property {string} classId - 所属职业 ID
 * @property {string} icon - 天赋树图标
 * @property {string} description - 天赋树描述
 * @property {Talent[]} talents - 天赋节点列表
 */
export interface TalentTree {
  id: string;
  name: string;
  classId: ClassType;
  icon: string;
  description: string;
  talents: Talent[];
}

// ============================================================================
// 天赋状态类型
// ============================================================================

/**
 * 天赋学习状态
 *
 * 记录玩家已学习天赋的等级分配情况。
 * key 为天赋 ID，value 为当前等级（0 表示未学习）。
 */
export type TalentAllocation = Record<string, number>;

/**
 * 天赋树系统状态接口
 *
 * @property {TalentAllocation} allocations - 天赋等级分配映射
 * @property {number} totalPoints - 已使用的总点数
 * @property {number} availablePoints - 剩余可用点数
 */
export interface TalentState {
  allocations: TalentAllocation;
  totalPoints: number;
  availablePoints: number;
}

// ============================================================================
// 天赋点数配置
// ============================================================================

/**
 * 天赋点数获取规则
 *
 * 角色每升 X 级获得 1 点天赋点数。
 *
 * 解锁规则口径（两套并用，T2-3 文档化）：
 * 1. **层级解锁（全树累计）**：tier N 需全树累计投入 rowUnlockRequirements[N-1] 点；
 * 2. **前置链（requires）**：同列上一行节点已学（行 4-5 允许跨列依赖 1 个上一行节点）。
 *
 * 点数预算：10 级起每级 2 点，20 级满级 22 点；单列点满需 11 点
 * （行 1-5 各 maxRank 2 + 行 6 终极 maxRank 1），T6 层需全树累计 15 点——
 * 即单列点满后仍需涉足第二列 4 点才能点终极天赋，引导"主列深耕 + 副列点缀"的构筑分布。
 *
 * P3-156 扩展：新增 tier4/5/6 解锁阈值，用于猎人"野兽掌握"天赋树的宠物解锁节点。
 * 阈值递增设计：T1-T3 满级（9 点）解锁 T4，之后每投入 1 点解锁下一层，
 * 确保玩家在 level 18（9 点天赋）解锁猎豹，level 20 解锁野猪，level 22 解锁魔暴龙。
 */
export const TALENT_POINT_RULES = {
  /** 天赋点数起始等级：10 级起 */
  pointsStartLevel: 10,
  /** 起始等级后每级获得的天赋点数 */
  pointsPerLevelFrom: 2,
  /** 行解锁：全树累计投入点数阈值（索引 = tier-1） */
  rowUnlockRequirements: [0, 3, 6, 9, 12, 15] as const,
  /** 单个天赋最大可分配点数（上限保护） */
  maxPointsPerTalent: 2,
} as const;

/**
 * 职业推荐加点列（T3-2）
 *
 * 每职业推荐"主列 + 副列"两列点满（单列 11 点 × 2 = 22 点，恰好满级点数预算），
 * 供 applyRecommendedBuild 一键应用。值为列号（1/2/3，对应各树 col 字段）。
 */
export const RECOMMENDED_COLUMNS: Record<ClassType, readonly [number, number]> = {
  warrior: [1, 2],       // 武器 + 狂怒
  paladin: [1, 3],       // 神圣 + 惩戒
  hunter: [2, 1],        // 射击 + 野兽掌握
  rogue: [1, 3],         // 刺杀 + 敏锐
  priest: [1, 2],        // 神圣 + 暗影
  shaman: [1, 2],        // 元素 + 增强
  mage: [2, 1],          // 火焰 + 奥术
  warlock: [1, 3],       // 痛苦 + 毁灭
  monk: [1, 2],          // 酒仙 + 风行
  druid: [1, 2],         // 平衡 + 野性
  death_knight: [1, 2],  // 鲜血 + 冰霜
  demon_hunter: [1, 2],  // 复仇 + 浩劫
  evoker: [1, 3],        // 湮灭 + 增辉
};

/**
 * 计算角色在指定等级时应拥有的总天赋点数
 *
 * 10 级起每级 2 点，20 级满级共 22 点。
 * @param level - 角色等级
 * @returns 总天赋点数
 */
export function calculateTotalTalentPoints(level: number): number {
  if (level < TALENT_POINT_RULES.pointsStartLevel) return 0;
  return (level - TALENT_POINT_RULES.pointsStartLevel + 1) * TALENT_POINT_RULES.pointsPerLevelFrom;
}

/**
 * 天赋 ID 迁移映射（T4-1：配置版本化迁移）
 *
 * key 为历史天赋 ID，value 为当前 ID。存档恢复时自动将旧 ID 等级迁移到新 ID；
 * 已删除且不在映射表中的天赋会被过滤（点数自动退还到可用点数）。
 * 天赋改名/重构时在此登记映射，替代静默回收，避免玩家点数凭空消失。
 */
export const TALENT_ID_MIGRATIONS: Readonly<Record<string, string>> = {};
