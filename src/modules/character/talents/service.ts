/**
 * @fileoverview 天赋系统纯函数服务层（Phase 6.2）
 * @description 提供天赋点数分配校验、效果计算等纯函数。
 *              不持有状态、不发射事件，可独立进行单元测试。
 *              天赋树数据通过 configCache 从 DB 加载，调用方需确保缓存已就绪。
 * @module character/talents
 */
import type { Talent, TalentTree, TalentAllocation, TalentEffect, ProcEffect } from './types';
import { TALENT_POINT_RULES, calculateTotalTalentPoints } from './types';
import { configCache } from '@/modules/config';
import type { DamageType } from '@/modules/combat';
// P20-023 修复：天赋面板 tooltip 的「概率施加 XXX」面向玩家，必须取全库唯一效果中文名表。
// 这里走 `effects/effect-type` 深路径而非 `@/modules/combat` 桶文件：后者会连带导出 combat store
// （combat store 又引 character store），把本已有的「仅 type 导入」变成运行时环依赖；
// `effect-type.ts` 本身零 import，不引入任何模块间依赖。
import { getEffectTypeName } from '@/modules/combat/effects/effect-type';
// P21-041 修复：天赋 tooltip 的「XX上限」面向玩家，必须取资源中文名单源表。
// 同样走深路径（`resources/types.ts` 仅 import vue 的 type），不引入模块间依赖。
import { RESOURCE_TYPE_NAMES, type ResourceType } from '@/modules/combat/resources/types';
import type { Stats } from '../types';

// ============================================================
// 天赋可学习性校验
// ============================================================

/**
 * 检查天赋是否满足前置条件
 *
 * 前置条件：requires 列表中的所有天赋必须已学习（等级 > 0）。
 *
 * @param talent - 目标天赋
 * @param allocations - 当前天赋分配状态
 * @returns 是否满足前置条件
 */
export function meetsRequirements(talent: Talent, allocations: TalentAllocation): boolean {
  if (!talent.requires || talent.requires.length === 0) {
    return true;
  }
  return talent.requires.every(reqId => (allocations[reqId] || 0) > 0);
}

/**
 * 计算指定天赋树中已投入的点数总和
 *
 * @param tree - 天赋树
 * @param allocations - 当前天赋分配状态
 * @returns 该天赋树已投入的总点数
 */
export function getTreeSpentPoints(tree: TalentTree, allocations: TalentAllocation): number {
  return tree.talents.reduce((sum, talent) => sum + (allocations[talent.id] || 0), 0);
}

/**
 * 计算指定列（系）已投入的点数总和
 *
 * 合并为 1 棵树后，UI 仍需展示单系投入。按 talent.col 过滤统计。
 *
 * @param tree - 天赋树
 * @param col - 列号（1/2/3）
 * @param allocations - 当前天赋分配状态
 * @returns 该列已投入的总点数
 */
export function getColSpentPoints(tree: TalentTree, col: number, allocations: TalentAllocation): number {
  return tree.talents
    .filter(t => t.col === col)
    .reduce((sum, talent) => sum + (allocations[talent.id] || 0), 0);
}

/**
 * 检查天赋层级是否已解锁
 *
 * 解锁规则（全树累计投入）：
 * - tier 1：始终解锁
 * - tier N：全树累计投入 >= rowUnlockRequirements[N-1] 点
 *
 * @param talent - 目标天赋
 * @param tree - 所属天赋树
 * @param allocations - 当前天赋分配状态
 * @returns 层级是否已解锁
 */
export function isTierUnlocked(
  talent: Talent,
  tree: TalentTree,
  allocations: TalentAllocation
): boolean {
  if (talent.tier === 1) return true;

  const spent = getTreeSpentPoints(tree, allocations);
  return spent >= TALENT_POINT_RULES.rowUnlockRequirements[talent.tier - 1];
}

/**
 * 综合检查天赋是否可以学习
 *
 * 校验项：
 * 1. 前置天赋是否已学习
 * 2. 层级是否已解锁
 * 3. 是否还有可用点数
 * 4. 当前等级是否已达 maxRank
 *
 * @param talentId - 目标天赋 ID
 * @param classId - 角色 职业 ID
 * @param allocations - 当前天赋分配状态
 * @param availablePoints - 剩余可用点数
 * @returns 校验结果对象
 */
export function canLearnTalent(
  talentId: string,
  classId: string,
  allocations: TalentAllocation,
  availablePoints: number
): { canLearn: boolean; reason: string } {
  // 1. 查找天赋定义
  const found = configCache.getTalentById(talentId);
  if (!found) {
    return { canLearn: false, reason: '天赋不存在' };
  }

  const { talent, tree } = found;

  // 2. 检查职业匹配
  if (tree.classId !== classId) {
    return { canLearn: false, reason: '该天赋不属于当前职业' };
  }

  // 3. 检查可用点数
  if (availablePoints <= 0) {
    return { canLearn: false, reason: '没有可用的天赋点数' };
  }

  // 4. 检查是否已达上限（P5-011 修复：取 maxRank 与 maxPointsPerTalent 的较小值）
  const currentRank = allocations[talentId] || 0;
  const maxRank = Math.min(talent.maxRank, TALENT_POINT_RULES.maxPointsPerTalent);
  if (currentRank >= maxRank) {
    return { canLearn: false, reason: '该天赋已达最大等级' };
  }

  // 5. 检查前置条件
  if (!meetsRequirements(talent, allocations)) {
    return { canLearn: false, reason: '前置天赋未学习' };
  }

  // 6. 检查层级解锁
  if (!isTierUnlocked(talent, tree, allocations)) {
    return { canLearn: false, reason: `需要该系投入更多点数解锁第 ${talent.tier} 层` };
  }

  return { canLearn: true, reason: '' };
}

// ============================================================
// 天赋效果计算
// ============================================================

/**
 * 天赋效果聚合结果
 *
 * 按效果类型分组累加，便于战斗系统查询。
 */
export interface TalentEffectSummary {
  /** 属性加成（stat_bonus），key 为属性键，value 为总加成值 */
  statBonuses: Record<string, number>;
  /** 伤害倍率总和（damage_multiplier 未限定 damageType 的"全类型池"，T1-1） */
  damageMultiplier: number;
  /** 物理伤害倍率总和（damage_multiplier 限定 damageType: 'physical' 的分型池，T1-1） */
  physicalDamageMultiplier: number;
  /** 魔法伤害倍率总和（damage_multiplier 限定 damageType: 'magical' 的分型池，T1-1） */
  magicalDamageMultiplier: number;
  /**
   * 宠物分支伤害倍率总和（P1-1：宠物属性与职业强关联）
   *
   * 仅宠物专属分支（猎人野兽掌握 hunter_beast / 术士恶魔学识 warlock_demon）
   * 的 damage_multiplier 计入此字段，供宠物伤害计算使用；
   * 其他分支（射击/生存/痛苦/毁灭等）只强化主人自身，不影响宠物。
   */
  petDamageMultiplier: number;
  /** 伤害减免总和（damage_reduction） */
  damageReduction: number;
  /**
   * 战斗属性修正列表（stat_modifier，T1-2 新增）
   *
   * 与被动 getStatModifiers() 同构（StatModifierEntry），消费方并入
   * 伤害管线与暴击判定的 statModifiers 通道。
   */
  statModifiers: Array<{ stat: string; value: number }>;
  /** 资源加成（resource_bonus），key 为资源键，value 为总加成值 */
  resourceBonuses: Record<string, number>;
  /** 治疗倍率总和（healing_multiplier，P2-75 新增），如 0.24 表示治疗量提升 24% */
  healingMultiplier: number;
  // P9-083 修复：hp_multiplier 为死代码（天赋效果类型已移除），hpMultiplier 字段移除
  // T0-2 清理：special 为死代码（效果类型已移除），specialEffects 字段移除
  /** 技能增强列表（skill_enhance） */
  skillEnhancements: Array<{ skillId: string; value: number }>;
  /** 已解锁宠物列表（unlock_pet，P3-156 新增），记录所有通过天赋解锁的宠物类型 ID */
  unlockedPets: string[];
  /** 冷却缩减总和（cooldown_reduction，T1-3 新增），如 0.1 = 技能冷却 -10% */
  cooldownReduction: number;
  /** 资源消耗减免总和（resource_cost_reduction，T1-3 新增），如 0.1 = 消耗 -10% */
  resourceCostReduction: number;
  /** 触发效果列表（proc，T1-3 新增），战斗中命中/暴击/受击时按概率施加 */
  procs: ProcEffect[];
  /** 已解锁主动技能列表（active_unlock，T1-3 新增），记录通过天赋解锁的技能 ID */
  unlockedSkills: string[];
}

/**
 * 创建空的天赋效果聚合对象
 */
export function createEmptyEffectSummary(): TalentEffectSummary {
  return {
    statBonuses: {},
    damageMultiplier: 0,
    physicalDamageMultiplier: 0,
    magicalDamageMultiplier: 0,
    petDamageMultiplier: 0,
    damageReduction: 0,
    statModifiers: [],
    resourceBonuses: {},
    healingMultiplier: 0,
    // P9-083 修复：hpMultiplier 字段移除（死代码）
    // T0-2 清理：specialEffects 字段移除（special 效果类型为死代码）
    skillEnhancements: [],
    unlockedPets: [],
    cooldownReduction: 0,
    resourceCostReduction: 0,
    procs: [],
    unlockedSkills: []
  };
}

/**
 * 宠物伤害天赋分支前缀（P1-1：宠物伤害倍率与主人职业强关联）
 *
 * 仅猎人野兽掌握（hunter_beast_*）/ 术士恶魔学识（warlock_demon_*）分支的
 * damage_multiplier 对宠物生效，其他分支只强化主人自身。
 */
const PET_DAMAGE_TALENT_PREFIXES = ['hunter_beast_', 'warlock_demon_'];

/**
 * 判断天赋是否属于宠物伤害分支（P1-1）
 */
function isPetDamageTalent(talentId: string): boolean {
  return PET_DAMAGE_TALENT_PREFIXES.some(prefix => talentId.startsWith(prefix));
}

/**
 * 累加单个天赋效果到聚合结果
 *
 * P3-139 修复：基于可辨识联合类型，TS 自动收窄每个 case 的 effect 形状，
 * 不再需要 `if (effect.stat)` 守卫，stat 字段在对应分支中保证存在。
 *
 * @param summary - 聚合结果对象（会被修改）
 * @param effect - 天赋效果
 * @param rank - 当前天赋等级
 * @param talentId - 天赋 ID（P1-1：判断是否属于宠物伤害分支）
 */
function accumulateEffect(summary: TalentEffectSummary, effect: TalentEffect, rank: number, talentId: string): void {
  if (rank <= 0) return;

  // P3-156 新增：unlock_pet 是一次性解锁效果，不参与数值累加，
  // 仅将 petType 收集到 unlockedPets 列表供调用方读取。
  // 此处提前返回，避免后续访问 effect.valuePerRank（UnlockPetEffect 无该字段）
  if (effect.type === 'unlock_pet') {
    if (!summary.unlockedPets.includes(effect.petType)) {
      summary.unlockedPets.push(effect.petType);
    }
    return;
  }

  // T1-3 新增：proc 为一次性触发配置（chance/turns 不随等级线性叠加），
  // 原值收集到 procs 列表，同样提前返回（ProcEffect 无 valuePerRank 字段）
  if (effect.type === 'proc') {
    summary.procs.push(effect);
    return;
  }

  // T1-3 新增：active_unlock 为一次性解锁语义，收集 skillId（ActiveUnlockEffect 无 valuePerRank）
  if (effect.type === 'active_unlock') {
    if (!summary.unlockedSkills.includes(effect.skillId)) {
      summary.unlockedSkills.push(effect.skillId);
    }
    return;
  }

  const totalValue = effect.valuePerRank * rank;

  switch (effect.type) {
    case 'stat_bonus': {
      // effect 已收窄为 StatBonusEffect，stat 字段保证为 keyof Stats
      const { stat } = effect;
      summary.statBonuses[stat] = (summary.statBonuses[stat] || 0) + totalValue;
      break;
    }
    case 'damage_multiplier':
      // T1-1：按 damageType 分流——缺省进全类型池，指定类型进对应分型池
      if (effect.damageType === 'physical') {
        summary.physicalDamageMultiplier += totalValue;
      } else if (effect.damageType === 'magical') {
        summary.magicalDamageMultiplier += totalValue;
      } else {
        summary.damageMultiplier += totalValue;
      }
      // P1-1：宠物专属分支（hunter_beast/warlock_demon）的伤害倍率单独聚合，供宠物伤害使用
      if (isPetDamageTalent(talentId)) {
        summary.petDamageMultiplier += totalValue;
      }
      break;
    case 'damage_reduction':
      summary.damageReduction += totalValue;
      break;
    case 'stat_modifier':
      // T1-2：与被动 stat_modifier 同口径，汇入 statModifiers 供伤害管线/暴击判定合并
      summary.statModifiers.push({ stat: effect.stat, value: totalValue });
      break;
    case 'resource_bonus': {
      // effect 已收窄为 ResourceBonusEffect，stat 字段保证为 ResourceStatKey
      const { stat } = effect;
      summary.resourceBonuses[stat] = (summary.resourceBonuses[stat] || 0) + totalValue;
      break;
    }
    case 'healing_multiplier':
      // P2-75 修复：将"治疗效果提升"从 special 提升为一等公民类型，
      // 供 skill/store.ts 在治疗计算中读取并应用（原 special 类型无消费方，导致天赋失效）
      summary.healingMultiplier += totalValue;
      break;
    case 'cooldown_reduction':
      // T1-3：全技能冷却缩减，消费方（useSkillCasting）折减冷却回合数
      summary.cooldownReduction += totalValue;
      break;
    case 'resource_cost_reduction':
      // T1-3：资源消耗减免，消费方（useSkillCasting/combat 资源系统）折减消耗
      summary.resourceCostReduction += totalValue;
      break;
    // P9-083 修复：hp_multiplier 为死代码（validate.ts 已禁用，配置已转为 stat_bonus(con)），移除处理分支
    // T0-2 清理：special 为死代码（效果类型已移除），移除处理分支
    case 'skill_enhance':
      // effect 已收窄为 SkillEnhanceEffect，targetSkill 字段保证为 string
      summary.skillEnhancements.push({
        skillId: effect.targetSkill,
        value: totalValue
      });
      break;
  }
}

/**
 * 计算指定天赋分配下的所有激活效果
 *
 * 遍历职业的所有天赋树，对已学习的天赋累加效果。
 *
 * @param classId - 角色 职业 ID
 * @param allocations - 当前天赋分配状态
 * @returns 效果聚合结果
 */
export function calculateTalentEffects(
  classId: string,
  allocations: TalentAllocation
): TalentEffectSummary {
  const summary = createEmptyEffectSummary();
  const trees = configCache.getTalentTreesByClassId(classId);

  for (const tree of trees) {
    for (const talent of tree.talents) {
      const rank = allocations[talent.id] || 0;
      if (rank <= 0) continue;

      for (const effect of talent.effects) {
        accumulateEffect(summary, effect, rank, talent.id);
      }
    }
  }

  return summary;
}

/**
 * 计算指定伤害类型的天赋伤害倍率（T1-1）
 *
 * 语义：全类型池（damage_multiplier 未限定 damageType）+ 该伤害类型的分型池。
 * 旧配置（无 damageType）对所有类型生效，行为与细分前一致。
 *
 * @param summary - 效果聚合结果
 * @param damageType - 伤害类型
 * @returns 该伤害类型适用的总伤害倍率加成（如 0.12 = +12%）
 */
export function getDamageMultiplierByType(
  summary: TalentEffectSummary,
  damageType: DamageType
): number {
  const typed = damageType === 'physical'
    ? summary.physicalDamageMultiplier
    : summary.magicalDamageMultiplier;
  return summary.damageMultiplier + typed;
}

/**
 * 计算天赋提供的属性加成（仅 stat_bonus 类型）
 *
 * 返回 Partial<Stats>，可直接传给 characterStore.applyBonus。
 *
 * @param classId - 角色 职业 ID
 * @param allocations - 当前天赋分配状态
 * @returns 属性加成对象
 */
export function getTalentStatBonuses(
  classId: string,
  allocations: TalentAllocation
): Partial<Stats> {
  const summary = calculateTalentEffects(classId, allocations);
  const stats: Partial<Stats> = {};

  // 仅映射基础属性（str/dex/con/int/wis/cha）
  const validStatKeys: Array<keyof Stats> = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
  for (const key of validStatKeys) {
    if (summary.statBonuses[key] !== undefined) {
      stats[key] = summary.statBonuses[key];
    }
  }

  return stats;
}

// ============================================================
// 天赋状态管理辅助
// ============================================================

/**
 * 计算当前已使用的总点数
 *
 * @param allocations - 当前天赋分配状态
 * @returns 已使用的总点数
 */
export function calculateSpentPoints(allocations: TalentAllocation): number {
  return Object.values(allocations).reduce((sum, rank) => sum + rank, 0);
}

/**
 * 计算剩余可用点数
 *
 * @param level - 角色等级
 * @param allocations - 当前天赋分配状态
 * @returns 剩余可用点数
 */
export function calculateAvailablePoints(level: number, allocations: TalentAllocation): number {
  const total = calculateTotalTalentPoints(level);
  const spent = calculateSpentPoints(allocations);
  return Math.max(0, total - spent);
}

/**
 * 学习天赋（纯函数，返回新的分配状态）
 *
 * 注意：此函数不检查可学习性，调用方应先调用 canLearnTalent。
 *
 * @param allocations - 当前天赋分配状态
 * @param talentId - 要学习的天赋 ID
 * @returns 新的天赋分配状态
 */
export function learnTalent(
  allocations: TalentAllocation,
  talentId: string
): TalentAllocation {
  return {
    ...allocations,
    [talentId]: (allocations[talentId] || 0) + 1
  };
}

/**
 * 取消学习天赋（纯函数，返回新的分配状态）
 *
 * 注意：此函数不检查是否可取消，调用方应先校验当前等级 > 0。
 * 宠物解锁回退由 store 层处理（unlearn 后检查是否需要 lockPet）。
 *
 * @param allocations - 当前天赋分配状态
 * @param talentId - 要取消的天赋 ID
 * @returns 新的天赋分配状态
 */
export function unlearnTalent(
  allocations: TalentAllocation,
  talentId: string
): TalentAllocation {
  const currentRank = allocations[talentId] || 0;
  if (currentRank <= 0) return allocations;

  const newRank = currentRank - 1;
  if (newRank === 0) {
    const rest = { ...allocations };
    delete rest[talentId];
    return rest;
  }
  return {
    ...allocations,
    [talentId]: newRank
  };
}

/**
 * 重置天赋分配（清空所有点数）
 *
 * @returns 空的天赋分配状态
 */
export function resetAllocations(): TalentAllocation {
  return {};
}

/**
 * 初始化角色的天赋状态
 *
 * @param level - 角色等级
 * @returns 初始天赋状态
 */
export function createInitialTalentState(level: number): {
  allocations: TalentAllocation;
  totalPoints: number;
  availablePoints: number;
} {
  const total = calculateTotalTalentPoints(level);
  return {
    allocations: {},
    totalPoints: total,
    availablePoints: total
  };
}

// ============================================================
// 天赋效果展示（T1-4：效果描述数据化）
// ============================================================

/**
 * 天赋效果的展示条目（T1-4）
 *
 * 描述文本由效果值自动生成（与配置数值同源），UI 无需手写数字。
 */
export interface TalentEffectDisplay {
  /** 效果类型标签（中文短语） */
  label: string;
  /** 当前等级的数值描述（rank=0 时为空字符串） */
  currentText: string;
  /** 下一级的数值描述（已达上限或一次性效果已解锁时为空字符串） */
  nextText: string;
}

/**
 * 基础属性中文名映射
 *
 * P21-041：从 `Record<string, string>` 收成 `Record<keyof Stats, string>`，
 * 新增核心属性时编译期即要求补名，`stat_bonus` 分支不再需要 `?? effect.stat` 兜底
 * （那个兜底会把 `str` 这类裸键印到玩家眼前）。
 */
const STAT_LABELS: Record<keyof Stats, string> = {
  str: '力量', dex: '敏捷', con: '体质', int: '智力', wis: '感知', cha: '魅力',
};

/**
 * 技能 ID → 中文名解析器（P21-041）
 *
 * 天赋配置只存 `skillId`（active_unlock）与 `targetSkill`（skill_enhance），技能名
 * 属于技能模块的数据，天赋服务层不自行持有，由调用方注入（天赋面板传
 * `skillStore.getSkill(id)?.name`，同步查三层内存缓存）。
 */
export type SkillNameResolver = (skillId: string) => string | undefined;

/** 百分比格式化（0.05 → "5%"，0.025 → "2.5%"） */
function formatPercent(value: number): string {
  const pct = value * 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

/** 数值格式化（整数原样，小数保留 1 位） */
function formatNumber(value: number): string {
  return Number.isInteger(value) ? `${value}` : value.toFixed(1);
}

/**
 * 生成单个效果的展示条目
 *
 * @param effect - 天赋效果
 * @param rank - 当前等级
 * @param maxRank - 有效最大等级（含 maxPointsPerTalent 钳制）
 * @param resolveSkillName - 技能中文名解析器（P21-041，仅 active_unlock / skill_enhance 用）
 */
function describeEffect(
  effect: TalentEffect,
  rank: number,
  maxRank: number,
  resolveSkillName?: SkillNameResolver
): TalentEffectDisplay {
  // P21-041：收成 `satisfies` 全键表——新增效果类型时编译期就要求补中文名；
  // 运行期兜底也不再回落裸枚举（原 `labels[effect.type] ?? effect.type` 会把
  // `stat_bonus` 这类键名直接印到玩家眼前）。
  const labels = {
    stat_bonus: '属性',
    damage_multiplier: '伤害',
    damage_reduction: '防御',
    stat_modifier: '战斗属性',
    resource_bonus: '资源',
    skill_enhance: '技能强化',
    healing_multiplier: '治疗',
    cooldown_reduction: '冷却',
    resource_cost_reduction: '消耗',
    unlock_pet: '宠物',
    proc: '触发',
    active_unlock: '解锁技能',
  } satisfies Record<TalentEffect['type'], string>;

  // 一次性效果（unlock_pet/proc/active_unlock）：无等级数值，展示解锁语义
  if (effect.type === 'unlock_pet') {
    return {
      label: labels.unlock_pet,
      currentText: rank > 0 ? '已解锁宠物' : '',
      nextText: rank > 0 ? '' : '解锁宠物',
    };
  }
  if (effect.type === 'proc') {
    const text = `命中时机触发：${formatPercent(effect.chance)} 概率施加 ${getEffectTypeName(effect.effectType)}（${effect.turns} 回合）`;
    return {
      label: labels.proc,
      currentText: rank > 0 ? text : '',
      nextText: rank > 0 ? '' : text,
    };
  }
  if (effect.type === 'active_unlock') {
    // P21-041：原实现直接插值 `${effect.skillId}`，玩家在 tooltip 里看到的是
    // `已解锁技能 paladin_light_of_dawn`。技能名由调用方注入；解析不到（技能模板
    // 尚未加载）时回落中文短语而**不是**裸 id——宿主天赋的 description 已写明中文
    // 技能名（如 config_class_talents.ts:227「解锁技能「圣光降临」」），信息不丢失。
    const skillName = resolveSkillName?.(effect.skillId);
    return {
      label: labels.active_unlock,
      currentText: rank > 0 ? (skillName ? `已解锁技能「${skillName}」` : '已解锁专属技能') : '',
      nextText: rank > 0 ? '' : (skillName ? `解锁技能「${skillName}」` : '解锁专属技能'),
    };
  }

  // 数值累加效果：按 valuePerRank × 等级生成当前/下一级文本
  const at = (r: number): string => {
    const v = effect.valuePerRank * r;
    switch (effect.type) {
      case 'stat_bonus':
        // P21-041：STAT_LABELS 已收成 Record<keyof Stats, string>，裸键兜底不再需要
        return `${STAT_LABELS[effect.stat]} +${formatNumber(v)}`;
      case 'damage_multiplier': {
        const prefix = effect.damageType === 'physical' ? '物理'
          : effect.damageType === 'magical' ? '魔法' : '';
        return `${prefix}伤害提升 ${formatPercent(v)}`;
      }
      case 'damage_reduction':
        return `受到伤害减免 ${formatPercent(v)}`;
      case 'stat_modifier':
        return effect.stat === 'crit_chance'
          ? `暴击率 +${formatPercent(v)}`
          : `暴击伤害 +${formatPercent(v)}`;
      case 'resource_bonus': {
        // P21-041：原 `effect.stat.replace(/_max$/, '')` 交给玩家的是 `rage` /
        // `soul_shard` 这类裸键（渲染成「rage上限 +20」）。stat 形如
        // `${ResourceType}_max`（ResourceStatKey），剥掉 `_max` 后查资源中文名单源表。
        const resourceType = effect.stat.slice(0, -'_max'.length) as ResourceType;
        return `${RESOURCE_TYPE_NAMES[resourceType] ?? '资源'}上限 +${formatNumber(v)}`;
      }
      case 'skill_enhance': {
        // P21-041：同上，`「${effect.targetSkill}」` 印的是 `warrior_bloodthirst` 裸 id；
        // 解析不到时回落「专属技能」，宿主 description 已带中文技能名。
        const skillName = resolveSkillName?.(effect.targetSkill);
        return `${skillName ? `「${skillName}」` : '专属技能'}伤害提升 ${formatPercent(v)}`;
      }
      case 'healing_multiplier':
        return `治疗效果提升 ${formatPercent(v)}`;
      case 'cooldown_reduction':
        return `技能冷却 -${formatPercent(v)}`;
      case 'resource_cost_reduction':
        return `资源消耗 -${formatPercent(v)}`;
      // 一次性效果（unlock_pet/proc/active_unlock）已在上方提前返回，此处兜底
      default:
        return '';
    }
  };

  return {
    // 表已由 `satisfies` 保证全键覆盖，`?? '效果'` 只防运行期脏配置，且绝不回落裸枚举
    label: labels[effect.type] ?? '效果',
    currentText: rank > 0 ? at(rank) : '',
    nextText: rank >= maxRank ? '' : at(rank + 1),
  };
}

/**
 * 生成天赋节点的效果展示列表（T1-4）
 *
 * UI 详情面板直接消费：当前等级收益（currentText）与下一级收益（nextText），
 * 文本数字与配置值同源，配置改动不再产生文案漂移。
 *
 * @param talent - 天赋节点
 * @param rank - 当前已分配等级
 * @param resolveSkillName - 技能中文名解析器（P21-041）：不传时 `active_unlock` /
 *                           `skill_enhance` 回落中文短语，任何情况下都不吐裸 skillId
 * @returns 每个效果一条展示记录
 */
export function describeTalentEffects(
  talent: Talent,
  rank: number,
  resolveSkillName?: SkillNameResolver
): TalentEffectDisplay[] {
  const effectiveMaxRank = Math.min(talent.maxRank, TALENT_POINT_RULES.maxPointsPerTalent);
  return talent.effects.map(effect => describeEffect(effect, rank, effectiveMaxRank, resolveSkillName));
}
