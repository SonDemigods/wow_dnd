/**
 * @fileoverview 宠物系统模块入口（Phase 6.4 + P3-156 扩展）
 * @description 集中导出术士召唤物和猎人野兽宠物的类型、数据、服务函数和 Store。
 * @module combat/pets
 */

// 类型
export type {
  WarlockPetType,
  HunterPetType,
  PetOwner,
  PetStance,
  PetType,
  PetAIBehavior,
  PetBaseAttributes,
  PetSkill,
  PetSkillEffect,
  PetSkillDispel,
  PetDefinition,
  WarlockPet,
  HunterPet,
  Pet,
  PetInstance,
  PetSystemState,
  PetGrowth,
  PetGrowthMap,
} from './types';

// 常量
export { PET_SUMMON_CONFIG, PET_AI_TARGET_PRIORITY } from './types';

// 术士宠物数据
export {
  WARLOCK_PETS,
  DEFAULT_UNLOCKED_PETS,
  getPetByType,
  getAllPets,
  getSummonablePets,
} from './warlockPets';

// 猎人宠物数据（P3-156 扩展）
export {
  HUNTER_PETS,
  DEFAULT_UNLOCKED_HUNTER_PETS,
  TAMEABLE_ENEMY_PETS,
  getHunterPetByType,
  getAllHunterPets,
  getSummonableHunterPets,
} from './hunterPets';

// 服务层纯函数
export {
  generatePetInstanceId,
  calculatePetAttributes,
  createPetInstance,
  canSummonPet,
  canDismissPet,
  summonPet,
  dismissPet,
  calculatePetSkillDamage,
  damagePet,
  healPet,
  isPetDead,
  isSkillReady,
  getReadySkills,
  setSkillCooldown,
  tickSkillCooldowns,
  selectPetAction,
  rollTamePet,
  createInitialPetState,
  unlockPet,
  tickPetTurn,
  getActivePetDefinition,
  getActivePetSoulShardCost,
  // P3-156 扩展：通用宠物查询辅助
  getPetDefinition,
  getPetResourceCost,
  getDefaultUnlockedPets,
  // P20-009：解锁列表按 owner 过滤（角色级数据跨职业复用的收口点）
  getPetOwnerOf,
  filterPetIdsByOwner,
  // P21-008：角色职业 → 宠物所有者职业的唯一映射（无宠物职业返回 null）
  getPetOwnerByClassId,
  // R-1：统一宠物查询（合并原术士/猎人分叉查询）
  getAllPetDefinitions,
  getSummonablePetDefinitions,
  // P1-1：宠物属性与职业强关联
  getPetDamageType,
  calculatePetOwnerAttackBonus,
  calculatePetCritChance,
  // P1-3：死亡惩罚（重召冷却）
  petDied,
  // P2-1：养成纯函数
  getGrowth,
  petExpToNextLevel,
  gainPetExp,
  changePetAffinity,
  getAffinityMultiplier,
  getPetLevel,
} from './service';

// Store
export { usePetStore } from './store';
