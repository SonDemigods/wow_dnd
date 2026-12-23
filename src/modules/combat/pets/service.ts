/**
 * @fileoverview 术士召唤系统纯函数服务层（Phase 6.4）
 * @description 提供召唤物属性计算、召唤校验、AI 行动选择等纯函数。
 *              不持有状态、不调用 DB、不发射事件，可独立进行单元测试。
 * @module combat/pets
 */
import type {
  PetInstance,
  PetSkill,
  PetSystemState,
  Pet,
  PetType,
  PetOwner,
  PetGrowth,
  PetGrowthMap,
  WarlockPetType,
  HunterPetType,
} from './types';
import { PET_SUMMON_CONFIG } from './types';
import { WARLOCK_PETS, DEFAULT_UNLOCKED_PETS, getPetByType } from './warlockPets';
import { HUNTER_PETS, DEFAULT_UNLOCKED_HUNTER_PETS, getHunterPetByType, TAMEABLE_ENEMY_PETS } from './hunterPets';
import type { Stats } from '@/modules/character';
import type { Attributes } from '@/modules/character';
import { generateId } from '@/utils/db-helpers';
import { defaultRng, type Rng } from '@/utils/rng';
import { createEmptyContainer, type DamageType } from '../effects';

// ============================================================
// 通用宠物定义查询（P3-156 扩展：术士 + 猎人）
// ============================================================

/**
 * 根据宠物类型 ID 获取定义（通用版，支持术士和猎人）
 *
 * @param petType - 宠物类型 ID
 * @returns 宠物定义
 */
export function getPetDefinition(petType: PetType): Pet {
  const warlockTypes: WarlockPetType[] = ['imp', 'voidwalker', 'succubus', 'felhunter', 'doomguard'];
  if (warlockTypes.includes(petType as WarlockPetType)) {
    return getPetByType(petType as WarlockPetType);
  }
  return getHunterPetByType(petType as HunterPetType);
}

/**
 * 获取宠物的资源消耗量（R-1：统一 cost 字段）
 *
 * @param pet - 宠物定义
 * @returns 资源消耗数量（语义由 resourceType 决定）
 */
export function getPetResourceCost(pet: Pet): number {
  return pet.cost;
}

/**
 * 获取全部宠物定义（R-1：合并原 getAllPets / getAllHunterPets）
 *
 * @param owner - 所有者职业
 */
export function getAllPetDefinitions(owner: PetOwner): Pet[] {
  return owner === 'warlock' ? Object.values(WARLOCK_PETS) : Object.values(HUNTER_PETS);
}

/**
 * 按资源数量筛选可召唤宠物（R-1：合并原 getSummonablePets / getSummonableHunterPets）
 *
 * @param owner - 所有者职业
 * @param resourceAmount - 当前资源数量（灵魂碎片或集中值）
 */
export function getSummonablePetDefinitions(owner: PetOwner, resourceAmount: number): Pet[] {
  return getAllPetDefinitions(owner).filter(pet => pet.cost <= resourceAmount);
}

/**
 * 查询宠物归属的主人职业（P20-009：解锁列表按 owner 过滤的前置查询）
 *
 * 未知 ID 返回 null，调用方据此剔除脏数据，避免把不存在的宠物写进解锁列表并落库。
 *
 * @param petType - 宠物类型 ID
 * @returns 宠物所属职业；ID 不存在于任一定义表时为 null
 */
export function getPetOwnerOf(petType: PetType): PetOwner | null {
  if (petType in WARLOCK_PETS) return 'warlock';
  if (petType in HUNTER_PETS) return 'hunter';
  return null;
}

/**
 * 由角色职业 ID 推导宠物所有者职业（P21-008：宠物职业归属的唯一映射口径）
 *
 * 宠物系统是猎人 / 术士专属，其余职业没有宠物，因此返回 null 而不是兜底成某个职业。
 * 此前战斗初始化（`combat/store.ts`）与宠物图鉴（`PetCodexPopup.vue`）各写了一份
 * `classId === 'hunter' ? 'hunter' : 'warlock'` 三元式，后者让战士图鉴里出现整页术士恶魔、
 * 收集进度分母恒为 10。
 *
 * @param classId - 角色职业 ID
 * @returns 对应的宠物所有者职业；该职业不拥有宠物时为 null
 */
export function getPetOwnerByClassId(classId: string): PetOwner | null {
  if (classId === 'hunter') return 'hunter';
  if (classId === 'warlock') return 'warlock';
  return null;
}

/**
 * 按所有者职业过滤宠物 ID（P20-009）
 *
 * 用途：解锁列表是角色级长线数据（随 exportPetData 落库），单例 petStore 在跨职业
 * 复用时必须只保留属于当前 owner 的解锁项，否则上一职业（或术士默认）的宠物会被
 * 写进本角色存档。
 *
 * @param petTypes - 待过滤的宠物 ID 列表
 * @param owner - 目标所有者职业
 * @returns 属于该职业且定义存在的宠物 ID（保持原顺序）
 */
export function filterPetIdsByOwner(petTypes: readonly PetType[], owner: PetOwner): PetType[] {
  return petTypes.filter(petType => getPetOwnerOf(petType) === owner);
}

/**
 * 获取默认已解锁宠物列表（按所有者职业）
 *
 * @param owner - 所有者职业
 * @returns 默认已解锁的宠物类型列表
 */
export function getDefaultUnlockedPets(owner: PetOwner): PetType[] {
  const defaults: readonly PetType[] = owner === 'warlock' ? DEFAULT_UNLOCKED_PETS : DEFAULT_UNLOCKED_HUNTER_PETS;
  // P20-009 修复：默认解锁列表参与「按 owner 过滤 + 并集保留」的前提是列表内宠物全部
  // 归属该职业，配置漂移会静默把另一职业的宠物烤进角色存档，故开发期断言该配置约束
  if (import.meta.env.DEV) {
    const mismatched = defaults.filter(petType => getPetOwnerOf(petType) !== owner);
    if (mismatched.length > 0) {
      console.warn(`[宠物配置] owner=${owner} 的默认解锁列表含不属于该职业的宠物: ${mismatched.join(', ')}`);
    }
  }
  return [...defaults];
}

// ============================================================
// 召唤物实例创建与属性计算
// ============================================================

/**
 * 生成召唤物实例的唯一 ID
 *
 * P3-86 修复：复用统一的 generateId 工具函数，避免手动拼接 Math.random。
 *
 * @returns 形如 `pet_xxxxxxxx` 的唯一 ID
 */
export function generatePetInstanceId(): string {
  return generateId(PET_SUMMON_CONFIG.instanceIdPrefix.replace(/_$/, ''));
}

/**
 * 根据等级计算召唤物的实际属性
 *
 * 召唤物属性 = 基础属性 × (1 + 等级加成系数 × 等级) × 亲密度系数
 * 属性加成包含：生命、伤害、防御和六维属性
 *
 * @param petType - 宠物类型（术士或猎人）
 * @param level - 召唤物等级（主人等级 + 额外养成等级）
 * @param growth - 养成数据（P2-1：亲密度系数作用于生命/伤害/防御）
 * @returns 计算后的实例属性
 */
export function calculatePetAttributes(
  petType: PetType,
  level: number,
  growth?: PetGrowth
): {
  maxHp: number;
  damage: number;
  defense: number;
  speed: number;
  stats: Stats;
} {
  const pet = getPetDefinition(petType);
  const attrs = pet.attributes;

  // 等级加成系数（level 1 时为 0，level 10 时为 9×系数）
  const levelBonus = Math.max(0, level - 1);

  // P2-1：亲密度属性系数（0 亲密度时为 1，满亲密度 +20%）
  const affinityMult = growth ? getAffinityMultiplier(growth.affinity) : 1;

  // 生命值：基础 + 基础 × (6% × 等级加成)，再乘亲密度系数
  const maxHp = Math.floor(
    attrs.baseHp * (1 + PET_SUMMON_CONFIG.hpGrowthPerLevel * levelBonus) * affinityMult
  );

  // 伤害值：基础 + 基础 × (3% × 等级加成)，再乘亲密度系数
  const damage = Math.floor(
    attrs.baseDamage * (1 + PET_SUMMON_CONFIG.damageGrowthPerLevel * levelBonus) * affinityMult
  );

  // 防御值：基础 + 基础 × (3% × 等级加成)，再乘亲密度系数
  const defense = Math.floor(
    attrs.baseDefense * (1 + PET_SUMMON_CONFIG.defenseGrowthPerLevel * levelBonus) * affinityMult
  );

  // 速度值：不随等级变化（保持召唤物特色）
  const speed = attrs.baseSpeed;

  // 六维属性：基础 + 等级加成值 × 等级加成
  const statGrowth = PET_SUMMON_CONFIG.statGrowthPerLevel * levelBonus;
  const stats: Stats = {
    str: attrs.baseStats.str + statGrowth,
    dex: attrs.baseStats.dex + statGrowth,
    con: attrs.baseStats.con + statGrowth,
    int: attrs.baseStats.int + statGrowth,
    wis: attrs.baseStats.wis + statGrowth,
    cha: attrs.baseStats.cha + statGrowth,
  };

  return { maxHp, damage, defense, speed, stats };
}

/**
 * 创建召唤物实例
 *
 * 根据召唤物定义和主人等级创建运行时实例。
 *
 * @param petType - 宠物类型（术士或猎人）
 * @param level - 召唤物等级
 * @param growth - 养成数据（P2-1：亲密度系数作用于属性）
 * @returns 召唤物实例
 */
export function createPetInstance(petType: PetType, level: number, growth?: PetGrowth): PetInstance {
  const pet = getPetDefinition(petType);
  const attrs = calculatePetAttributes(petType, level, growth);

  // 初始化技能冷却映射（所有技能初始冷却为 0）
  // P10-020 修复：Map 不可序列化，改用 Record
  const skillCooldowns: Record<string, number> = {};
  for (const skill of pet.skills) {
    skillCooldowns[skill.id] = 0;
  }

  return {
    instanceId: generatePetInstanceId(),
    petId: petType,
    name: pet.name,
    level,
    hp: attrs.maxHp,
    maxHp: attrs.maxHp,
    damage: attrs.damage,
    defense: attrs.defense,
    speed: attrs.speed,
    stats: attrs.stats,
    // P17-016：技能效果值随宠物等级缩放（修复"宠物技能固定数值不可升级"）——
    // 必须深拷贝技能与效果，避免写入共享的 PetSkill 模板对象污染数据
    skills: pet.skills.map(skill => ({
      ...skill,
      effects: skill.effects?.map(fx => ({
        ...fx,
        value: Math.floor(fx.value * (1 + PET_SUMMON_CONFIG.skillValueGrowthPerLevel * Math.max(0, level - 1))),
      })),
    })),
    aiBehavior: pet.aiBehavior,
    durationRemaining: pet.duration,
    skillCooldowns,
    owner: pet.owner,
    // P0-1：每个实例独立的效果容器（不共享引用）
    effects: createEmptyContainer(),
  };
}

/**
 * 驯服判定（P17-016：猎人驯服获取宠物，纯函数）
 *
 * 对本场战斗击败的敌人逐一查 `TAMEABLE_ENEMY_PETS` 映射：
 * 仅猎人（owner='hunter'）可驯服；已解锁的宠物跳过；命中映射后按
 * `PET_SUMMON_CONFIG.tameChance` 概率驯服，每场战斗至多驯服一只。
 *
 * @param defeatedEnemyIds - 本场战斗击败的敌人 ID 列表
 * @param unlockedPets - 已解锁宠物列表（跳过已有的）
 * @param owner - 所有者职业（仅 'hunter' 可驯服）
 * @param rng - 随机数生成器（默认 defaultRng，供测试注入）
 * @returns 驯服成功的宠物类型；未命中或判定失败返回 null
 */
export function rollTamePet(
  defeatedEnemyIds: readonly string[],
  unlockedPets: readonly PetType[],
  owner: PetOwner,
  rng: Rng = defaultRng
): PetType | null {
  if (owner !== 'hunter') return null;
  for (const enemyId of defeatedEnemyIds) {
    const petType = TAMEABLE_ENEMY_PETS[enemyId];
    if (!petType || unlockedPets.includes(petType)) continue;
    if (rng.bool(PET_SUMMON_CONFIG.tameChance)) return petType;
  }
  return null;
}

// ============================================================
// 召唤校验
// ============================================================

/**
 * 检查是否可以召唤指定宠物
 *
 * 校验项：
 * 1. 宠物必须已解锁
 * 2. 资源（灵魂碎片/集中值）必须足够
 * 3. 当前没有其他激活的宠物（一次只能有一个宠物）
 *
 * @param petType - 目标宠物
 * @param state - 当前召唤系统状态
 * @param resourceAmount - 当前资源数量（灵魂碎片或集中值）
 * @returns 校验结果
 */
export function canSummonPet(
  petType: PetType,
  state: PetSystemState,
  resourceAmount: number
): { canSummon: boolean; reason: string } {
  // 1. 检查是否已解锁
  if (!state.unlockedPets.includes(petType)) {
    return { canSummon: false, reason: '该宠物尚未解锁' };
  }

  // 2. 检查重召冷却（P1-3：宠物阵亡后禁止立即免费满血重召）
  if (state.resummonCooldown > 0) {
    return {
      canSummon: false,
      reason: `宠物阵亡，${state.resummonCooldown} 回合后可重新召唤`,
    };
  }

  // 3. 检查资源是否足够
  const pet = getPetDefinition(petType);
  const cost = pet.cost;
  if (resourceAmount < cost) {
    const resourceName = pet.resourceType === 'soul_shard' ? '灵魂碎片' : '集中值';
    return {
      canSummon: false,
      reason: `${resourceName}不足（需要 ${cost}，当前 ${resourceAmount}）`,
    };
  }

  // 4. 检查是否已有激活的宠物
  if (state.activePet !== null) {
    return { canSummon: false, reason: '已有激活的宠物，请先解散' };
  }

  return { canSummon: true, reason: '' };
}

/**
 * 检查是否可以解散当前召唤物
 *
 * @param state - 当前召唤系统状态
 * @returns 校验结果
 */
export function canDismissPet(
  state: PetSystemState
): { canDismiss: boolean; reason: string } {
  if (state.activePet === null) {
    return { canDismiss: false, reason: '当前没有激活的召唤物' };
  }
  return { canDismiss: true, reason: '' };
}

// ============================================================
// 召唤与解散（纯函数，返回新状态）
// ============================================================

/**
 * 执行召唤（纯函数，返回新状态）
 *
 * 注意：此函数不检查可召唤性，调用方应先调用 canSummonPet。
 * 此函数也不消耗资源，由调用方负责。
 *
 * @param state - 当前召唤系统状态
 * @param petType - 目标宠物
 * @param level - 宠物等级
 * @param growth - 养成数据（P2-1：亲密度系数作用于属性）
 * @returns 新的召唤系统状态
 */
export function summonPet(
  state: PetSystemState,
  petType: PetType,
  level: number,
  growth?: PetGrowth
): PetSystemState {
  const instance = createPetInstance(petType, level, growth);
  return {
    ...state,
    activePet: instance,
  };
}

/**
 * 执行解散（纯函数，返回新状态）
 *
 * @param state - 当前召唤系统状态
 * @returns 新的召唤系统状态
 */
export function dismissPet(state: PetSystemState): PetSystemState {
  return {
    ...state,
    activePet: null,
  };
}

/**
 * 召唤物阵亡（P1-3：死亡惩罚）
 *
 * 清空激活宠物并进入重召冷却（resummonCooldownTurns 回合），
 * 禁止"死亡即免费满血重召"。冷却期间 canSummonPet 拒绝召唤。
 *
 * @param state - 当前召唤系统状态
 * @returns 新状态（activePet 为 null，resummonCooldown 为冷却回合数）
 */
export function petDied(state: PetSystemState): PetSystemState {
  return {
    ...state,
    activePet: null,
    resummonCooldown: PET_SUMMON_CONFIG.resummonCooldownTurns,
  };
}

// ============================================================
// 召唤物战斗逻辑
// ============================================================

/**
 * 计算召唤物技能伤害
 *
 * @param pet - 召唤物实例
 * @param skill - 使用的技能
 * @param attackBonus - 主人攻强继承加成（P1-1，计入攻击力后再乘技能倍率）
 * @returns 伤害值（向下取整）
 */
export function calculatePetSkillDamage(pet: PetInstance, skill: PetSkill, attackBonus = 0): number {
  return Math.floor((pet.damage + attackBonus) * skill.damageMultiplier);
}

/**
 * 获取宠物伤害类型（P1-1：伤害类型与主人职业强关联）
 *
 * - 猎人宠物：物理伤害（physical），继承主人物理攻击/敏捷向加成
 * - 术士宠物：魔法伤害（magical），继承主人法术强度/智力向加成
 *
 * @param owner - 宠物所有者职业
 * @returns 伤害类型
 */
export function getPetDamageType(owner: PetOwner): DamageType {
  return owner === 'hunter' ? 'physical' : 'magical';
}

/**
 * 计算宠物继承的主人攻强加成（P1-1：宠物属性与职业强关联）
 *
 * 宠物攻击力继承主人攻击属性（含装备/天赋加成后的实际值）：
 * - 猎人宠物 → 主人物理攻击（力量/敏捷向）
 * - 术士宠物 → 主人魔法攻击（智力向）
 *
 * 加成 = floor(主人攻击属性 × ownerAttackInheritRatio)
 *
 * @param owner - 宠物所有者职业
 * @param attributes - 主人攻击属性（physicalAttack / magicAttack）
 * @returns 计入宠物攻击力的加成值
 */
export function calculatePetOwnerAttackBonus(
  owner: PetOwner,
  attributes: Pick<Attributes, 'physicalAttack' | 'magicAttack'>
): number {
  const ownerAttack = owner === 'hunter' ? attributes.physicalAttack : attributes.magicAttack;
  return Math.floor(ownerAttack * PET_SUMMON_CONFIG.ownerAttackInheritRatio);
}

/**
 * 计算宠物暴击率（P1-1：宠物暴击接入管线）
 *
 * 暴击率随主人职业主属性缩放（与玩家暴击公式同口径）：
 * - 猎人宠物 → 主人敏捷（dex）
 * - 术士宠物 → 主人智力（int）
 *
 * 公式：min(critChanceCap, floor(主属性 × critStatCoefficient))
 *
 * @param owner - 宠物所有者职业
 * @param ownerStats - 主人六维属性（effectiveStats）
 * @returns 暴击率（百分比整数，如 5 表示 5%）
 */
export function calculatePetCritChance(owner: PetOwner, ownerStats: Stats): number {
  const mainStat = owner === 'hunter' ? ownerStats.dex : ownerStats.int;
  return Math.min(
    PET_SUMMON_CONFIG.critChanceCap,
    Math.floor(mainStat * PET_SUMMON_CONFIG.critStatCoefficient)
  );
}

// ============================================================
// P2-1：宠物养成（经验/亲密度）纯函数
// ============================================================

/**
 * 获取宠物养成数据（无记录时返回默认值）
 */
export function getGrowth(growth: PetGrowthMap, petType: PetType): PetGrowth {
  return growth[petType] ?? { exp: 0, bonusLevel: 0, affinity: 0 };
}

/**
 * 宠物升级所需经验 = expPerLevelBase × 宠物当前等级
 *
 * @param petLevel - 宠物当前等级（主人等级 + 额外养成等级）
 */
export function petExpToNextLevel(petLevel: number): number {
  return PET_SUMMON_CONFIG.expPerLevelBase * Math.max(1, petLevel);
}

/**
 * 宠物获得经验（P2-1：战斗获得经验）
 *
 * 达到阈值自动升级并结转经验；额外等级上限 bonusLevelCap
 * （宠物等级 = 主人等级 + bonusLevel，打破"等级恒等于主人等级"）。
 *
 * @param ownerLevel - 主人等级（决定升级阈值与等级上限）
 * @returns 新的养成数据映射（不修改原映射）
 */
export function gainPetExp(
  growth: PetGrowthMap,
  petType: PetType,
  amount: number,
  ownerLevel: number
): PetGrowthMap {
  const current = getGrowth(growth, petType);
  const entry: PetGrowth = {
    exp: current.exp + Math.max(0, amount),
    bonusLevel: current.bonusLevel,
    affinity: current.affinity,
  };

  let petLevel = ownerLevel + entry.bonusLevel;
  while (
    entry.bonusLevel < PET_SUMMON_CONFIG.bonusLevelCap &&
    entry.exp >= petExpToNextLevel(petLevel)
  ) {
    entry.exp -= petExpToNextLevel(petLevel);
    entry.bonusLevel++;
    petLevel++;
  }

  return { ...growth, [petType]: entry };
}

/**
 * 亲密度增减（P2-1：参战胜利增长 / 阵亡与不参战衰减）
 *
 * @param delta - 变化量（正增长、负衰减），结果 clamp 到 [affinityMin, affinityMax]
 * @returns 新的养成数据映射（不修改原映射）
 */
export function changePetAffinity(
  growth: PetGrowthMap,
  petType: PetType,
  delta: number
): PetGrowthMap {
  const current = getGrowth(growth, petType);
  const affinity = Math.max(
    PET_SUMMON_CONFIG.affinityMin,
    Math.min(PET_SUMMON_CONFIG.affinityMax, current.affinity + delta)
  );
  return { ...growth, [petType]: { ...current, affinity } };
}

/**
 * 亲密度属性系数（P2-1：亲密度系数影响属性）
 *
 * 公式：1 + affinity × affinityAttrCoefficient（满亲密度 +20%）
 */
export function getAffinityMultiplier(affinity: number): number {
  const clamped = Math.max(
    PET_SUMMON_CONFIG.affinityMin,
    Math.min(PET_SUMMON_CONFIG.affinityMax, affinity)
  );
  return 1 + clamped * PET_SUMMON_CONFIG.affinityAttrCoefficient;
}

/**
 * 获取宠物实际等级 = 主人等级 + 额外养成等级（P2-1）
 */
export function getPetLevel(growth: PetGrowthMap, petType: PetType, ownerLevel: number): number {
  return ownerLevel + getGrowth(growth, petType).bonusLevel;
}

/**
 * 召唤物受到伤害
 *
 * 返回受到伤害后的实例（不可变更新）。
 *
 * @param pet - 召唤物实例
 * @param damage - 原始伤害值（已扣除防御）
 * @returns 更新后的实例
 */
export function damagePet(pet: PetInstance, damage: number): PetInstance {
  const actualDamage = Math.max(0, damage);
  const newHp = Math.max(0, pet.hp - actualDamage);
  return { ...pet, hp: newHp };
}

/**
 * 召唤物恢复生命
 *
 * @param pet - 召唤物实例
 * @param heal - 治疗量
 * @returns 更新后的实例
 */
export function healPet(pet: PetInstance, heal: number): PetInstance {
  const newHp = Math.min(pet.maxHp, pet.hp + heal);
  return { ...pet, hp: newHp };
}

/**
 * 检查召唤物是否死亡
 *
 * @param pet - 召唤物实例
 * @returns 是否死亡
 */
export function isPetDead(pet: PetInstance): boolean {
  return pet.hp <= 0;
}

// ============================================================
// 技能冷却管理
// ============================================================

/**
 * 检查技能是否可用（冷却完毕）
 *
 * @param pet - 召唤物实例
 * @param skillId - 技能 ID
 * @returns 是否可用
 */
export function isSkillReady(pet: PetInstance, skillId: string): boolean {
  const cooldown = pet.skillCooldowns[skillId] ?? 0;
  return cooldown <= 0;
}

/**
 * 获取召唤物所有可用技能（冷却完毕）
 *
 * @param pet - 召唤物实例
 * @returns 可用技能列表
 */
export function getReadySkills(pet: PetInstance): PetSkill[] {
  return pet.skills.filter(skill => isSkillReady(pet, skill.id));
}

/**
 * 使用技能后设置冷却（返回新实例）
 *
 * @param pet - 召唤物实例
 * @param skillId - 使用的技能 ID
 * @returns 更新后的实例
 */
export function setSkillCooldown(pet: PetInstance, skillId: string): PetInstance {
  const skill = pet.skills.find(s => s.id === skillId);
  if (!skill) return pet;

  // P10-020 修复：Map 不可序列化，改用 Record
  const newCooldowns = { ...pet.skillCooldowns };
  newCooldowns[skillId] = skill.cooldown;
  return { ...pet, skillCooldowns: newCooldowns };
}

/**
 * 回合结束时减少所有技能冷却（返回新实例）
 *
 * @param pet - 召唤物实例
 * @returns 更新后的实例
 */
export function tickSkillCooldowns(pet: PetInstance): PetInstance {
  // P10-020 修复：Map 不可序列化，改用 Record
  const newCooldowns: Record<string, number> = {};
  for (const [skillId, cooldown] of Object.entries(pet.skillCooldowns)) {
    newCooldowns[skillId] = Math.max(0, cooldown - 1);
  }
  return { ...pet, skillCooldowns: newCooldowns };
}

// ============================================================
// 召唤物 AI 行动逻辑
// ============================================================

/**
 * AI 选择行动
 *
 * 根据召唤物的 AI 行为类型，从可用技能中选择技能。
 * 如果没有可用技能，则使用默认攻击（damageMultiplier=1.0）。
 *
 * P15-030 修复：普攻即 cooldown===0 的技能（恒定可用、优先级通常最高），
 * 旧逻辑仅按 priority 降序取首个，导致普攻永远优先、特色技能永不被选。
 * 现改为：优先在"当前可用的非普攻特色技能"（cooldown>0）中按 priority 降序选择，
 * 无特色技能可用时再回退到含普攻的全部可用技能。不改动 priority 数据语义。
 *
 * @param pet - 召唤物实例
 * @returns 选择的技能
 */
export function selectPetAction(pet: PetInstance): PetSkill {
  const readySkills = getReadySkills(pet);
  if (readySkills.length === 0) {
    // 无可用技能时返回默认攻击
    return {
      id: 'basic_attack',
      name: '普通攻击',
      description: '召唤物的普通攻击',
      category: 'attack',
      damageMultiplier: 1.0,
      cooldown: 0,
      priority: 0,
    };
  }

  // P15-030：优先使用特色技能（cooldown>0），普攻（cooldown===0）仅作回退
  const featureSkills = readySkills.filter(skill => skill.cooldown > 0);
  const pool = featureSkills.length > 0 ? featureSkills : readySkills;

  // 在候选池内按优先级降序排列，选择最高优先级
  const sorted = [...pool].sort((a, b) => b.priority - a.priority);
  return sorted[0];
}

// ============================================================
// 状态管理
// ============================================================

/**
 * 创建初始召唤系统状态
 *
 * 默认无激活宠物，已解锁默认宠物列表。
 * 术士默认解锁小鬼和虚空行者；猎人默认解锁荒野之狼和战熊。
 *
 * @param owner - 所有者职业（默认 'warlock'）
 * @returns 初始召唤系统状态
 */
export function createInitialPetState(owner: PetOwner = 'warlock'): PetSystemState {
  return {
    activePet: null,
    unlockedPets: getDefaultUnlockedPets(owner),
    resummonCooldown: 0,
  };
}

/**
 * 解锁新宠物（纯函数，返回新状态）
 *
 * @param state - 当前状态
 * @param petType - 要解锁的宠物
 * @returns 新状态
 */
export function unlockPet(
  state: PetSystemState,
  petType: PetType
): PetSystemState {
  if (state.unlockedPets.includes(petType)) return state;
  return {
    ...state,
    unlockedPets: [...state.unlockedPets, petType],
  };
}

/**
 * 锁定（移除解锁）宠物
 *
 * 天赋 unlearn 时回退宠物解锁。如果该宠物当前被召唤，一并解散。
 */
export function lockPet(
  state: PetSystemState,
  petType: PetType
): PetSystemState {
  if (!state.unlockedPets.includes(petType)) return state;
  const newState: PetSystemState = {
    ...state,
    unlockedPets: state.unlockedPets.filter(p => p !== petType),
  };
  if (state.activePet?.petId === petType) {
    newState.activePet = null;
  }
  return newState;
}

/**
 * 回合结束时更新召唤物状态
 *
 * 1. 无激活宠物时推进重召冷却（P1-3）
 * 2. 减少技能冷却
 * 3. 减少持续时间（如果有）
 * 4. 检查召唤物是否过期或死亡（死亡进入重召冷却）
 *
 * @param state - 当前召唤系统状态
 * @returns 更新后的状态
 */
export function tickPetTurn(state: PetSystemState): PetSystemState {
  if (state.activePet === null) {
    // 无激活宠物：仅推进重召冷却（不减到负数）
    if (state.resummonCooldown > 0) {
      return { ...state, resummonCooldown: state.resummonCooldown - 1 };
    }
    return state;
  }

  const pet = state.activePet;

  // 召唤物已死亡（P1-3：死亡进入重召冷却）
  if (isPetDead(pet)) {
    return petDied(state);
  }

  // 减少技能冷却
  let newPet = tickSkillCooldowns(pet);

  // 减少持续时间（duration=0 表示永久，不减少）
  if (newPet.durationRemaining > 0) {
    newPet = { ...newPet, durationRemaining: newPet.durationRemaining - 1 };
    // 持续时间到期（正常离场，不进入重召冷却）
    if (newPet.durationRemaining <= 0) {
      return { ...state, activePet: null };
    }
  }

  return { ...state, activePet: newPet };
}

/**
 * 获取当前宠物定义
 *
 * @param state - 召唤系统状态
 * @returns 宠物定义（无激活宠物时返回 null）
 */
export function getActivePetDefinition(state: PetSystemState): Pet | null {
  if (state.activePet === null) return null;
  return getPetDefinition(state.activePet.petId);
}

/**
 * 获取当前激活宠物的资源消耗
 *
 * @param state - 召唤系统状态
 * @returns 资源消耗（无激活宠物时返回 0）
 */
export function getActivePetSoulShardCost(state: PetSystemState): number {
  const def = getActivePetDefinition(state);
  return def ? def.cost : 0;
}
