/**
 * @fileoverview 术士召唤系统类型定义（Phase 6.4）
 * @description 定义术士可召唤的 5 种恶魔：小鬼、虚空行者、魅魔、地狱犬、末日守卫。
 *              召唤消耗灵魂碎片，召唤物有独立 AI 和行动逻辑。
 * @module combat/pets
 */
import type { Stats } from '@/modules/character';
import type { EffectContainer, EffectType } from '../effects';

// ============================================================================
// 召唤物类型枚举
// ============================================================================

/**
 * 术士召唤物类型
 *
 * - `imp`：小鬼，远程法术输出，低生命高伤害
 * - `voidwalker`：虚空行者，坦克型，高生命高防御，可嘲讽
 * - `succubus`：魅魔，近战输出，可魅惑控制敌人
 * - `felhunter`：地狱犬，反制型，可驱散和沉默敌人
 * - `doomguard`：末日守卫，终极召唤，强力范围伤害
 */
export type WarlockPetType = 'imp' | 'voidwalker' | 'succubus' | 'felhunter' | 'doomguard';

/**
 * 猎人野兽宠物类型（P3-156 扩展）
 *
 * - `wolf`：荒野之狼，近战输出，aggressive
 * - `bear`：战熊，坦克型，defensive
 * - `cat`：猎豹，高速输出，aggressive
 * - `boar`：野猪，控制型，controller
 * - `devilsaur`：魔暴龙，终极输出，aggressive（限时）
 */
export type HunterPetType = 'wolf' | 'bear' | 'cat' | 'boar' | 'devilsaur';

/**
 * 宠物所有者类型
 *
 * - `warlock`：术士召唤物（消耗灵魂碎片）
 * - `hunter`：猎人野兽宠物（消耗集中值）
 */
export type PetOwner = 'warlock' | 'hunter';

/**
 * 宠物姿态（P3-1：指令面板）
 *
 * - `active`（主动）：按宠物 aiBehavior 对应策略自主选择目标并攻击
 * - `defensive`（防御）：护卫主人，优先攻击最近攻击主人的敌人
 * - `passive`（被动）：不主动行动，仅响应指令目标/指令技能
 */
export type PetStance = 'active' | 'defensive' | 'passive';

/**
 * 通用宠物类型 ID（术士 + 猎人）
 */
export type PetType = WarlockPetType | HunterPetType;

// ============================================================================
// 召唤物定义接口
// ============================================================================

/**
 * 召唤物 AI 行为类型
 *
 * - `aggressive`：激进型，优先攻击生命最低的敌人
 * - `defensive`：防御型，优先攻击正在攻击主人的敌人
 * - `caster`：施法型，保持距离优先释放法术
 * - `controller`：控制型，优先释放控制技能
 * - `support`：辅助型，优先驱散/反制敌方施法者
 */
export type PetAIBehavior = 'aggressive' | 'defensive' | 'caster' | 'controller' | 'support';

/**
 * 召唤物基础属性接口
 *
 * 描述召唤物的基础属性值（不含等级加成）。
 *
 * @property {Stats} baseStats - 基础六维属性
 * @property {number} baseHp - 基础生命值
 * @property {number} baseDamage - 基础伤害值
 * @property {number} baseDefense - 基础防御值
 * @property {number} baseSpeed - 基础速度值
 */
export interface PetBaseAttributes {
  baseStats: Stats;
  baseHp: number;
  baseDamage: number;
  baseDefense: number;
  baseSpeed: number;
}

/**
 * 宠物技能效果定义（P0-2）
 *
 * 描述技能附带的 buff/debuff/控制效果，由 usePetAction 在技能生效时
 * 施加到目标效果容器（复用 combat/effects 效果系统）。
 *
 * @property {EffectType} type - 效果类型（stun/silence/shield/attack_up 等）
 * @property {number} value - 效果数值（语义随类型：百分比点数/护盾量/每回合回复量）
 * @property {number} turns - 持续回合数
 * @property {'enemy' | 'self' | 'owner'} target - 施加目标：敌人 / 宠物自身 / 主人
 */
export interface PetSkillEffect {
  type: EffectType;
  value: number;
  turns: number;
  target: 'enemy' | 'self' | 'owner';
}

/**
 * 宠物技能驱散定义（P0-2）
 *
 * @property {'enemy' | 'self'} target - 驱散目标（敌方或宠物自身）
 * @property {number} count - 驱散数量
 * @property {'buff' | 'debuff'} kind - 驱散类别：敌方驱散增益 / 自身驱散减益
 */
export interface PetSkillDispel {
  target: 'enemy' | 'self';
  count: number;
  kind: 'buff' | 'debuff';
}

/**
 * 召唤物技能接口
 *
 * 描述召唤物可使用的技能，简化版技能结构（仅包含战斗所需字段）。
 *
 * @property {string} id - 技能 ID
 * @property {string} name - 技能名称
 * @property {string} description - 技能描述
 * @property {'attack' | 'debuff' | 'buff' | 'control' | 'heal'} category - 技能类别
 * @property {number} damageMultiplier - 伤害倍率（基于召唤物基础伤害）
 * @property {number} cooldown - 冷却回合数（0 表示每回合可用）
 * @property {number} priority - AI 选择优先级（数值越大越优先）
 * @property {PetSkillEffect[]} [effects] - 附带效果列表（P0-2）
 * @property {PetSkillDispel} [dispel] - 驱散配置（P0-2）
 * @property {boolean} [aoe] - P21-007：命中全体存活敌人的范围技能（伤害与 `target:'enemy'`
 *   附带效果都按存活集合逐个结算，伤害另乘 `PET_SUMMON_CONFIG.aoeDamageMultiplier` 分摊系数）
 */
export interface PetSkill {
  id: string;
  name: string;
  description: string;
  category: 'attack' | 'debuff' | 'buff' | 'control' | 'heal';
  damageMultiplier: number;
  cooldown: number;
  priority: number;
  effects?: PetSkillEffect[];
  dispel?: PetSkillDispel;
  aoe?: boolean;
}

/**
 * 统一宠物定义接口（R-1：合并原术士/猎人两套定义）
 *
 * 消耗字段合并为单一 `cost`，数量语义由 `resourceType` 决定
 * （`soul_shard`=灵魂碎片、`focus`=集中值），消除双字段分支。
 *
 * @property {PetType} id - 宠物 ID
 * @property {string} name - 宠物名称
 * @property {string} icon - 宠物图标（Iconify 格式）
 * @property {string} description - 宠物描述
 * @property {PetAIBehavior} aiBehavior - AI 行为类型
 * @property {PetBaseAttributes} attributes - 基础属性
 * @property {PetSkill[]} skills - 可用技能列表
 * @property {number} cost - 召唤资源消耗（语义由 resourceType 决定）
 * @property {number} duration - 持续回合数（0 表示永久，直到被解散或死亡）
 * @property {PetOwner} owner - 所有者职业（'warlock' 或 'hunter'）
 * @property {'soul_shard' | 'focus'} resourceType - 资源类型
 */
export interface PetDefinition {
  id: PetType;
  name: string;
  icon: string;
  description: string;
  aiBehavior: PetAIBehavior;
  attributes: PetBaseAttributes;
  skills: PetSkill[];
  cost: number;
  duration: number;
  owner: PetOwner;
  resourceType: 'soul_shard' | 'focus';
}

/**
 * 通用宠物定义类型（术士 + 猎人，R-1 起为统一 PetDefinition）
 */
export type Pet = PetDefinition;

/** 兼容别名（R-1 迁移期保留，等价于 PetDefinition） */
export type WarlockPet = PetDefinition;
/** 兼容别名（R-1 迁移期保留，等价于 PetDefinition） */
export type HunterPet = PetDefinition;

// ============================================================================
// 召唤物运行时状态接口
// ============================================================================

/**
 * 召唤物运行时实例接口
 *
 * 召唤物在战斗中的实际状态，由 base 属性 + 等级加成计算得出。
 *
 * @property {string} instanceId - 实例唯一 ID（用于战斗中区分多个召唤物）
 * @property {PetType} petId - 宠物类型 ID（术士或猎人）
 * @property {string} name - 显示名称
 * @property {number} level - 召唤物等级（通常等于主人等级）
 * @property {number} hp - 当前生命值
 * @property {number} maxHp - 最大生命值
 * @property {number} damage - 伤害值
 * @property {number} defense - 防御值
 * @property {number} speed - 速度值
 * @property {Stats} stats - 当前六维属性
 * @property {PetSkill[]} skills - 可用技能列表
 * @property {PetAIBehavior} aiBehavior - AI 行为类型
 * @property {number} durationRemaining - 持续剩余回合数
 * @property {Record<string, number>} skillCooldowns - 技能冷却映射（技能 ID → 剩余冷却）
 * @property {PetOwner} owner - 所有者职业（'warlock' 或 'hunter'）
 * @property {EffectContainer} effects - 效果容器（P0-1：宠物承载 buff/debuff 的容器）
 */
export interface PetInstance {
  instanceId: string;
  petId: PetType;
  name: string;
  level: number;
  hp: number;
  maxHp: number;
  damage: number;
  defense: number;
  speed: number;
  stats: Stats;
  skills: PetSkill[];
  aiBehavior: PetAIBehavior;
  durationRemaining: number;
  skillCooldowns: Record<string, number>;
  owner: PetOwner;
  effects: EffectContainer;
}

/**
 * 召唤系统状态接口
 *
 * @property {PetInstance | null} activePet - 当前激活的召唤物（无则 null）
 * @property {PetType[]} unlockedPets - 已解锁的宠物列表（术士或猎人）
 * @property {number} resummonCooldown - 重召冷却剩余回合（P1-3：宠物阵亡后进入冷却，
 *   冷却期间禁止召唤，防止"死亡即免费满血重召"）
 */
export interface PetSystemState {
  activePet: PetInstance | null;
  unlockedPets: PetType[];
  resummonCooldown: number;
}

/**
 * 宠物养成数据（P2-1：独立经验/亲密度）
 *
 * 每种宠物独立记录养成进度，打破"宠物等级恒等于主人等级"：
 * - 宠物实际等级 = 主人等级 + bonusLevel（经验驱动的额外等级）
 * - 亲密度影响属性（getAffinityMultiplier）
 *
 * @property {number} exp - 当前经验值（达到 expPerLevelBase × 当前等级 时升级）
 * @property {number} bonusLevel - 经验驱动的额外等级（0..bonusLevelCap）
 * @property {number} affinity - 亲密度（0..100）：参战胜利增长、阵亡/不参战衰减
 */
export interface PetGrowth {
  exp: number;
  bonusLevel: number;
  affinity: number;
}

/** 宠物养成数据映射（key 为 PetType） */
export type PetGrowthMap = Record<string, PetGrowth>;

// ============================================================================
// 召唤配置常量
// ============================================================================

/**
 * 召唤系统配置常量
 */
export const PET_SUMMON_CONFIG = {
  /**
   * 每级生命值加成系数（每级 +6%）
   *
   * P1-4 校准：对齐敌人伤害成长曲线（ENEMY_LEVEL_SCALE_COEFFICIENT=0.06），
   * 使宠物承伤回合数不随等级劣化，保障坦克宠（虚空行者/战熊）的承伤定位。
   */
  hpGrowthPerLevel: 0.06,
  /** 每级伤害加成系数（每级 +3%） */
  damageGrowthPerLevel: 0.03,
  /** 每级防御加成系数（每级 +3%） */
  defenseGrowthPerLevel: 0.03,
  /** 每级属性加成值（每级 +1 点全属性） */
  statGrowthPerLevel: 1,
  /** 召唤消耗的回合数 */
  actionPointCost: 1,
  /** 实例 ID 前缀 */
  instanceIdPrefix: 'pet_',
  /** 主人攻强继承比例（P1-1：宠物攻击力 += 主人对应攻击属性 × 该比例） */
  ownerAttackInheritRatio: 0.2,
  /** 宠物暴击率系数（P1-1：暴击率 = 主人职业主属性 × 该系数） */
  critStatCoefficient: 0.5,
  /** 宠物暴击率上限（百分比，P1-1） */
  critChanceCap: 50,
  /** 宠物阵亡后的重召冷却回合数（P1-3） */
  resummonCooldownTurns: 3,
  /** 宠物获得战斗经验的比例（P2-1：战斗经验 × 该比例） */
  expGainRatio: 0.5,
  /** 升级所需经验基数（P2-1：所需经验 = expPerLevelBase × 宠物当前等级） */
  expPerLevelBase: 30,
  /** 宠物可超出主人等级的额外等级上限（P2-1） */
  bonusLevelCap: 5,
  /** 亲密度上限 */
  affinityMax: 100,
  /** 亲密度下限 */
  affinityMin: 0,
  /** 参战胜利增加的亲密度 */
  affinityGainPerWin: 1,
  /** 阵亡损失的亲密度（P2-1 死亡衰减） */
  affinityLossOnDeath: 5,
  /** 不参战衰减的亲密度（P2-1） */
  affinityDecayUnused: 1,
  /** 亲密度属性系数（P2-1：属性系数 = 1 + affinity × 该系数，满 100 = +20%） */
  affinityAttrCoefficient: 0.002,
  /** 宠物技能效果值每级成长系数（P17-016：效果值 × (1 + 该系数 × (等级-1))，修复技能数值不可升级） */
  skillValueGrowthPerLevel: 0.05,
  /**
   * 范围技能每目标伤害分摊系数（P21-007）
   *
   * 范围技能对每个敌人的伤害 = round(单体口径伤害 × 该系数)，与玩家侧
   * `PLAYER_AOE_DAMAGE_PENALTY`、敌方侧 `ENEMY_AOE_DAMAGE_MULTIPLIER` 同为 0.8，
   * 三侧共用「多目标换低单价」口径；否则把单体技能改成真范围等于凭空获得 N 倍增益。
   */
  aoeDamageMultiplier: 0.8,
  /** 猎人驯服概率（P17-016：战胜可驯服敌人后按此概率将其驯为宠物） */
  tameChance: 0.35,
} as const;

/**
 * AI 行为对应的目标选择优先级
 *
 * 用于 AI 在多个敌人中选择攻击目标的策略。
 */
export const PET_AI_TARGET_PRIORITY: Record<PetAIBehavior, string> = {
  aggressive: 'lowest_hp',
  defensive: 'attacking_master',
  caster: 'highest_hp',
  controller: 'caster_enemy',
  support: 'caster_enemy',
};
