/**
 * @fileoverview 术士召唤系统单元测试
 * @description 覆盖：
 * 1. warlockPets 数据：5 种召唤物定义、getPetByType、getAllPets、getSummonablePets
 * 2. pets/service 纯函数：
 *    - calculatePetAttributes（等级加成计算）
 *    - createPetInstance（实例创建）
 *    - canSummonPet / canDismissPet（校验）
 *    - summonPet / dismissPet（状态更新）
 *    - calculatePetSkillDamage / damagePet / healPet / isPetDead
 *    - isSkillReady / getReadySkills / setSkillCooldown / tickSkillCooldowns
 *    - selectPetAction（AI 行动选择）
 *    - createInitialPetState / unlockPet / tickPetTurn
 * 3. PET_SUMMON_CONFIG 常量
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  WARLOCK_PETS,
  DEFAULT_UNLOCKED_PETS,
  getPetByType,
  getAllPets,
  getSummonablePets,
} from '@/modules/combat/pets/warlockPets';
import {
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
  createInitialPetState,
  unlockPet,
  tickPetTurn,
  getActivePetDefinition,
  getActivePetSoulShardCost,
  getPetDamageType,
  calculatePetCritChance,
  calculatePetOwnerAttackBonus,
  petDied,
  getGrowth,
  petExpToNextLevel,
  gainPetExp,
  changePetAffinity,
  getAffinityMultiplier,
  getPetLevel,
} from '@/modules/combat/pets/service';
import { PET_SUMMON_CONFIG } from '@/modules/combat/pets/types';
import type {
  PetInstance,
  PetSystemState,
  PetType,
  PetGrowth,
  WarlockPetType,
  PetSkill,
} from '@/modules/combat/pets/types';
import { getPetDefinition, rollTamePet, getPetOwnerByClassId, getPetOwnerOf, getAllPetDefinitions } from '@/modules/combat/pets/service';
import { createRngFromFn } from '@/utils/rng';
import { ENEMY_LEVEL_SCALE_COEFFICIENT, PLAYER_AOE_DAMAGE_PENALTY, ENEMY_AOE_DAMAGE_MULTIPLIER } from '@/config/combat';

// ============================================================
// PET_SUMMON_CONFIG 常量
// ============================================================

describe('PET_SUMMON_CONFIG 常量', () => {
  it('hpGrowthPerLevel 为 0.06（每级 +6%，P1-4 对齐敌人伤害成长曲线）', () => {
    expect(PET_SUMMON_CONFIG.hpGrowthPerLevel).toBe(0.06);
  });

  it('damageGrowthPerLevel 为 0.03（每级 +3%）', () => {
    expect(PET_SUMMON_CONFIG.damageGrowthPerLevel).toBe(0.03);
  });

  it('defenseGrowthPerLevel 为 0.03（每级 +3%）', () => {
    expect(PET_SUMMON_CONFIG.defenseGrowthPerLevel).toBe(0.03);
  });

  it('statGrowthPerLevel 为 1（每级 +1 全属性）', () => {
    expect(PET_SUMMON_CONFIG.statGrowthPerLevel).toBe(1);
  });

  it('instanceIdPrefix 为 "pet_"', () => {
    expect(PET_SUMMON_CONFIG.instanceIdPrefix).toBe('pet_');
  });

  it('ownerAttackInheritRatio 为 0.2（主人攻强继承比例）', () => {
    expect(PET_SUMMON_CONFIG.ownerAttackInheritRatio).toBe(0.2);
  });

  it('critStatCoefficient 为 0.5（宠物暴击率系数）', () => {
    expect(PET_SUMMON_CONFIG.critStatCoefficient).toBe(0.5);
  });

  it('critChanceCap 为 50（宠物暴击率上限百分比）', () => {
    expect(PET_SUMMON_CONFIG.critChanceCap).toBe(50);
  });

  it('resummonCooldownTurns 为 3（P1-3 重召冷却回合数）', () => {
    expect(PET_SUMMON_CONFIG.resummonCooldownTurns).toBe(3);
  });

  it('aoeDamageMultiplier 为 0.8，与玩家 / 敌方 AOE 每目标系数同口径（P21-007）', () => {
    expect(PET_SUMMON_CONFIG.aoeDamageMultiplier).toBe(0.8);
    expect(PET_SUMMON_CONFIG.aoeDamageMultiplier).toBe(PLAYER_AOE_DAMAGE_PENALTY);
    expect(PET_SUMMON_CONFIG.aoeDamageMultiplier).toBe(ENEMY_AOE_DAMAGE_MULTIPLIER);
  });
});

// ============================================================

describe('getPetOwnerByClassId 职业→宠物所有者映射（P21-008）', () => {
  it('猎人为 hunter、术士为 warlock', () => {
    expect(getPetOwnerByClassId('hunter')).toBe('hunter');
    expect(getPetOwnerByClassId('warlock')).toBe('warlock');
  });

  it('非宠物职业返回 null 而不是兜底成某个职业', () => {
    for (const classId of ['warrior', 'priest', 'mage', 'rogue', 'druid', 'shaman', 'paladin', 'monk', 'deathknight', '']) {
      expect(getPetOwnerByClassId(classId)).toBeNull();
    }
  });

  it('映射结果与宠物定义归属一致：该职业可召唤的宠物全部归属它', () => {
    for (const classId of ['hunter', 'warlock']) {
      const owner = getPetOwnerByClassId(classId);
      expect(owner).not.toBeNull();
      const pets = getAllPetDefinitions(owner as 'hunter' | 'warlock');
      expect(pets.length).toBeGreaterThan(0);
      expect(pets.every(pet => getPetOwnerOf(pet.id as PetType) === owner)).toBe(true);
    }
  });
});

// ============================================================
// WARLOCK_PETS 数据
// ============================================================

describe('WARLOCK_PETS 召唤物数据', () => {
  it('包含 5 种召唤物', () => {
    expect(Object.keys(WARLOCK_PETS)).toHaveLength(5);
    expect(Object.keys(WARLOCK_PETS)).toEqual(
      expect.arrayContaining(['imp', 'voidwalker', 'succubus', 'felhunter', 'doomguard'])
    );
  });

  describe('imp 小鬼', () => {
    const pet = WARLOCK_PETS.imp;

    it('消耗 1 灵魂碎片', () => {
      expect(pet.cost).toBe(1);
    });

    it('永久存在（duration=0）', () => {
      expect(pet.duration).toBe(0);
    });

    it('AI 行为为 caster', () => {
      expect(pet.aiBehavior).toBe('caster');
    });

    it('有 3 个技能', () => {
      expect(pet.skills).toHaveLength(3);
    });

    it('火球术 damageMultiplier=1.0', () => {
      const firebolt = pet.skills.find(s => s.id === 'firebolt');
      expect(firebolt?.damageMultiplier).toBe(1.0);
    });
  });

  describe('voidwalker 虚空行者', () => {
    const pet = WARLOCK_PETS.voidwalker;

    it('消耗 1 灵魂碎片', () => {
      expect(pet.cost).toBe(1);
    });

    it('AI 行为为 defensive（坦克）', () => {
      expect(pet.aiBehavior).toBe('defensive');
    });

    it('高生命高防御', () => {
      expect(pet.attributes.baseHp).toBe(80);
      expect(pet.attributes.baseDefense).toBe(10);
    });
  });

  describe('succubus 魅魔', () => {
    const pet = WARLOCK_PETS.succubus;

    it('消耗 2 灵魂碎片', () => {
      expect(pet.cost).toBe(2);
    });

    it('AI 行为为 controller', () => {
      expect(pet.aiBehavior).toBe('controller');
    });

    it('有魅惑控制技能', () => {
      expect(pet.skills.some(s => s.id === 'seduction')).toBe(true);
    });
  });

  describe('felhunter 地狱犬', () => {
    const pet = WARLOCK_PETS.felhunter;

    it('消耗 2 灵魂碎片', () => {
      expect(pet.cost).toBe(2);
    });

    it('AI 行为为 support', () => {
      expect(pet.aiBehavior).toBe('support');
    });

    it('有法术封锁技能（沉默）', () => {
      expect(pet.skills.some(s => s.id === 'spell_lock')).toBe(true);
    });
  });

  describe('doomguard 末日守卫', () => {
    const pet = WARLOCK_PETS.doomguard;

    it('消耗 3 灵魂碎片（最贵）', () => {
      expect(pet.cost).toBe(3);
    });

    it('限时 10 回合', () => {
      expect(pet.duration).toBe(10);
    });

    it('AI 行为为 aggressive', () => {
      expect(pet.aiBehavior).toBe('aggressive');
    });

    it('最强属性（baseDamage=25）', () => {
      expect(pet.attributes.baseDamage).toBe(25);
    });

    it('有火焰之雨（范围伤害，倍率 1.5）', () => {
      const rain = pet.skills.find(s => s.id === 'rain_of_fire');
      expect(rain?.damageMultiplier).toBe(1.5);
    });
  });
});

describe('DEFAULT_UNLOCKED_PETS', () => {
  it('默认解锁 imp 和 voidwalker', () => {
    expect(DEFAULT_UNLOCKED_PETS).toEqual(['imp', 'voidwalker']);
  });
});

describe('getPetByType', () => {
  it('返回指定召唤物定义', () => {
    expect(getPetByType('imp')).toBe(WARLOCK_PETS.imp);
    expect(getPetByType('doomguard')).toBe(WARLOCK_PETS.doomguard);
  });
});

describe('getAllPets', () => {
  it('返回全部 5 种召唤物数组', () => {
    const all = getAllPets();
    expect(all).toHaveLength(5);
  });
});

describe('getSummonablePets', () => {
  it('soulShards=0 时返回空数组', () => {
    expect(getSummonablePets(0)).toEqual([]);
  });

  it('soulShards=1 时返回 1 碎片的召唤物（imp, voidwalker）', () => {
    const pets = getSummonablePets(1);
    expect(pets.map(p => p.id)).toEqual(expect.arrayContaining(['imp', 'voidwalker']));
    expect(pets).toHaveLength(2);
  });

  it('soulShards=2 时返回 4 种召唤物', () => {
    const pets = getSummonablePets(2);
    expect(pets.map(p => p.id)).toEqual(
      expect.arrayContaining(['imp', 'voidwalker', 'succubus', 'felhunter'])
    );
    expect(pets).toHaveLength(4);
  });

  it('soulShards=3 时返回全部 5 种', () => {
    const pets = getSummonablePets(3);
    expect(pets).toHaveLength(5);
  });

  it('soulShards>=3 时仍返回 5 种（不会超过）', () => {
    expect(getSummonablePets(10)).toHaveLength(5);
  });
});

// ============================================================
// generatePetInstanceId
// ============================================================

describe('generatePetInstanceId', () => {
  it('返回以 "pet_" 开头的 ID', () => {
    const id = generatePetInstanceId();
    expect(id.startsWith('pet_')).toBe(true);
  });

  it('每次调用返回不同 ID', () => {
    const id1 = generatePetInstanceId();
    const id2 = generatePetInstanceId();
    expect(id1).not.toBe(id2);
  });
});

// ============================================================
// calculatePetAttributes — 等级加成计算
// ============================================================

describe('calculatePetAttributes 等级加成', () => {
  it('level=1 时无加成（levelBonus=0）', () => {
    const attrs = calculatePetAttributes('imp', 1);
    const base = WARLOCK_PETS.imp.attributes;
    expect(attrs.maxHp).toBe(base.baseHp);
    expect(attrs.damage).toBe(base.baseDamage);
    expect(attrs.defense).toBe(base.baseDefense);
    expect(attrs.speed).toBe(base.baseSpeed);
  });

  it('level=2 时 life 按 hpGrowthPerLevel 增长（levelBonus=1）', () => {
    const attrs = calculatePetAttributes('imp', 2);
    const base = WARLOCK_PETS.imp.attributes;
    expect(attrs.maxHp).toBe(Math.floor(base.baseHp * (1 + PET_SUMMON_CONFIG.hpGrowthPerLevel)));
  });

  it('level=10 时 damage +27%（levelBonus=9）', () => {
    const attrs = calculatePetAttributes('imp', 10);
    const base = WARLOCK_PETS.imp.attributes;
    // damage = floor(15 * (1 + 0.03 * 9)) = floor(15 * 1.27) = floor(19.05) = 19
    expect(attrs.damage).toBe(Math.floor(base.baseDamage * (1 + 0.03 * 9)));
  });

  it('speed 不随等级变化', () => {
    const attrs1 = calculatePetAttributes('imp', 1);
    const attrs10 = calculatePetAttributes('imp', 10);
    expect(attrs10.speed).toBe(attrs1.speed);
  });

  it('六维属性按 statGrowthPerLevel 增长', () => {
    const attrs = calculatePetAttributes('imp', 3);
    const base = WARLOCK_PETS.imp.attributes;
    // levelBonus=2, statGrowth=1 → 每项 +2
    expect(attrs.stats.str).toBe(base.baseStats.str + 2);
    expect(attrs.stats.int).toBe(base.baseStats.int + 2);
  });

  it('level=0 时按 level=1 处理（max(0, -1)=0）', () => {
    const attrs = calculatePetAttributes('imp', 0);
    const base = WARLOCK_PETS.imp.attributes;
    expect(attrs.maxHp).toBe(base.baseHp);
  });

  it('不同召唤物的基础属性不同', () => {
    const imp = calculatePetAttributes('imp', 1);
    const voidwalker = calculatePetAttributes('voidwalker', 1);
    expect(voidwalker.maxHp).toBeGreaterThan(imp.maxHp);
    expect(imp.damage).toBeGreaterThan(voidwalker.damage);
  });
});

// ============================================================
// P1-4：成长曲线校准（对照玩家/敌人成长曲线）
// ============================================================

describe('P1-4：成长曲线校准', () => {
  // 对照模型（与 enemy/service.generateEnemyStats 同口径）：
  // - 敌人曲线：伤害/生命均按 levelScale = 1 + (level-1) × ENEMY_LEVEL_SCALE_COEFFICIENT（+6%/级）缩放
  // - 主人模型：每级 POINTS_PER_LEVEL(3) 点全投主属性（str/int 每点 +2 攻击），攻击属性 +6/级；
  //   宠物经 ownerAttackInheritRatio(20%) 继承主人攻强（P1-1）
  const levelScale = (level: number) => 1 + (level - 1) * ENEMY_LEVEL_SCALE_COEFFICIENT;
  const modeledOwnerAttack = (level: number) => 30 + 6 * (level - 1);

  /** 宠物单次技能伤害（含主人攻强继承，取首个伤害技能） */
  function petHitDamage(petType: PetType, level: number): number {
    const pet = createPetInstance(petType, level);
    const skill = getPetDefinition(petType).skills.find(s => s.damageMultiplier > 0)!;
    const attackBonus = Math.floor(
      modeledOwnerAttack(level) * PET_SUMMON_CONFIG.ownerAttackInheritRatio
    );
    return calculatePetSkillDamage(pet, skill, attackBonus);
  }

  it('宠物输出占比随等级不下降（伤害/敌人生命 比值 L20 ≥ L1 × 0.95）', () => {
    // 敌人生命基准：maxHp=25 的普通怪（mob_gnoll）按 levelScale 缩放
    const ratio1 = petHitDamage('imp', 1) / (25 * levelScale(1));
    const ratio20 = petHitDamage('imp', 20) / (25 * levelScale(20));
    expect(ratio20).toBeGreaterThanOrEqual(ratio1 * 0.95);

    const tankRatio1 = petHitDamage('voidwalker', 1) / (25 * levelScale(1));
    const tankRatio20 = petHitDamage('voidwalker', 20) / (25 * levelScale(20));
    expect(tankRatio20).toBeGreaterThanOrEqual(tankRatio1 * 0.95);
  });

  it('宠物承伤回合数随等级不下降（生命/敌人单次伤害 比值 L20 ≥ L1 × 0.95）', () => {
    // 敌人单次平均伤害：伤害范围均值 7（mob_gnoll [4,8]）按 levelScale 缩放
    const enemyHit = (level: number) => 7 * levelScale(level);
    for (const petType of ['voidwalker', 'imp'] as PetType[]) {
      const ratio1 = calculatePetAttributes(petType, 1).maxHp / enemyHit(1);
      const ratio20 = calculatePetAttributes(petType, 20).maxHp / enemyHit(20);
      expect(ratio20).toBeGreaterThanOrEqual(ratio1 * 0.95);
    }
  });

  it('基础伤害成长保持 0.03，避免与主人攻强继承双重叠加超模', () => {
    // P1-4 校准结论：伤害成长由主人攻强继承（P1-1）锚定职业成长线，
    // 基础系数不再上调；hpGrowthPerLevel 对齐敌人伤害成长（0.06）
    expect(PET_SUMMON_CONFIG.damageGrowthPerLevel).toBe(0.03);
    expect(PET_SUMMON_CONFIG.hpGrowthPerLevel).toBe(0.06);
  });
});

// ============================================================
// P2-1：宠物养成（经验/亲密度）
// ============================================================

describe('P2-1：宠物养成纯函数', () => {
  it('getGrowth 无记录时返回默认养成数据', () => {
    const g = getGrowth({}, 'imp');
    expect(g).toEqual({ exp: 0, bonusLevel: 0, affinity: 0 });
  });

  it('petExpToNextLevel = expPerLevelBase × 宠物等级', () => {
    expect(petExpToNextLevel(1)).toBe(PET_SUMMON_CONFIG.expPerLevelBase);
    expect(petExpToNextLevel(10)).toBe(PET_SUMMON_CONFIG.expPerLevelBase * 10);
  });

  it('gainPetExp 累加经验但未达阈值不升级', () => {
    const next = gainPetExp({}, 'imp', 100, 10);
    expect(next.imp.exp).toBe(100);
    expect(next.imp.bonusLevel).toBe(0);
  });

  it('gainPetExp 达到阈值时升级并结转经验', () => {
    // 主人等级 10，阈值 = 30 × 10 = 300
    const next = gainPetExp({}, 'imp', 350, 10);
    expect(next.imp.bonusLevel).toBe(1);
    expect(next.imp.exp).toBe(50);
  });

  it('gainPetExp 多次升级', () => {
    const next = gainPetExp({}, 'imp', 700, 10);
    expect(next.imp.bonusLevel).toBe(2);
    expect(next.imp.exp).toBe(70); // 700 - 300（10级阈值）- 330（11级阈值）
  });

  it('gainPetExp 额外等级不超过 bonusLevelCap', () => {
    const next = gainPetExp({}, 'imp', 999999, 10);
    expect(next.imp.bonusLevel).toBe(PET_SUMMON_CONFIG.bonusLevelCap);
  });

  it('changePetAffinity 增减并 clamp 到 [0, 100]', () => {
    let map = changePetAffinity({}, 'imp', 30);
    expect(map.imp.affinity).toBe(30);
    map = changePetAffinity(map, 'imp', -50);
    expect(map.imp.affinity).toBe(0);
    map = changePetAffinity(map, 'imp', 999);
    expect(map.imp.affinity).toBe(PET_SUMMON_CONFIG.affinityMax);
  });

  it('getAffinityMultiplier：0 亲密度系数为 1，满亲密度为 1.2', () => {
    expect(getAffinityMultiplier(0)).toBe(1);
    expect(getAffinityMultiplier(100)).toBeCloseTo(1.2);
  });

  it('getPetLevel = 主人等级 + bonusLevel', () => {
    const map = gainPetExp({}, 'imp', 350, 10);
    expect(getPetLevel(map, 'imp', 10)).toBe(11);
    expect(getPetLevel(map, 'voidwalker', 10)).toBe(10);
  });

  it('calculatePetAttributes：亲密度系数作用于生命/伤害/防御（不影响速度）', () => {
    const growth: PetGrowth = { exp: 0, bonusLevel: 0, affinity: 100 };
    // level=1 无等级成长：属性 = 基础值 × 亲密度系数（1 + 100×0.002 = 1.2）
    const imp = calculatePetAttributes('imp', 1, growth);
    expect(imp.maxHp).toBe(Math.floor(WARLOCK_PETS.imp.attributes.baseHp * 1.2));
    expect(imp.damage).toBe(Math.floor(WARLOCK_PETS.imp.attributes.baseDamage * 1.2));
    const voidwalker = calculatePetAttributes('voidwalker', 1, growth);
    expect(voidwalker.defense).toBe(Math.floor(WARLOCK_PETS.voidwalker.attributes.baseDefense * 1.2));
    // 速度不受亲密度影响
    expect(imp.speed).toBe(WARLOCK_PETS.imp.attributes.baseSpeed);
  });
});

// ============================================================
// P17-016 宠物养成侧补全：技能效果缩放 + 驯服获取
// ============================================================

describe('P17-016 宠物技能效果随等级缩放', () => {
  it('技能效果值按 (1 + skillValueGrowthPerLevel × (等级-1)) 缩放', () => {
    const low = createPetInstance('wolf', 1);
    const high = createPetInstance('wolf', 11);
    const pickFx = (inst: ReturnType<typeof createPetInstance>) =>
      inst.skills.find(s => s.effects && s.effects.length > 0)?.effects?.[0];
    const lowFx = pickFx(low);
    const highFx = pickFx(high);
    expect(lowFx).toBeDefined();
    expect(highFx).toBeDefined();
    // 等级 11：1 + 0.05 × 10 = 1.5 倍
    expect(highFx!.value).toBe(Math.floor(lowFx!.value * 1.5));
  });

  it('模板效果值不被实例缩放污染（可重复创建）', () => {
    const first = createPetInstance('wolf', 11);
    const second = createPetInstance('wolf', 1);
    const fxOf = (inst: ReturnType<typeof createPetInstance>) =>
      inst.skills.find(s => s.effects && s.effects.length > 0)?.effects?.[0];
    const tplFx = getPetDefinition('wolf').skills
      .find(s => s.effects && s.effects.length > 0)!.effects![0];
    // level 1 实例效果值 = 模板原值；高等级实例更大（证明模板未被写入缩放值）
    expect(fxOf(second)!.value).toBe(tplFx.value);
    expect(fxOf(first)!.value).toBeGreaterThan(fxOf(second)!.value);
  });

  it('damageMultiplier 保持模板值（倍率语义不随数值缩放改变）', () => {
    const inst = createPetInstance('bear', 10);
    const template = getPetDefinition('bear');
    for (const skill of inst.skills) {
      const tpl = template.skills.find(s => s.id === skill.id);
      expect(skill.damageMultiplier).toBe(tpl!.damageMultiplier);
    }
  });
});

describe('P17-016 rollTamePet 驯服判定', () => {
  it('猎人战胜可驯服敌人且概率命中时返回对应宠物', () => {
    const tamed = rollTamePet(['mob_boar'], ['wolf', 'bear'], 'hunter', createRngFromFn(() => 0));
    expect(tamed).toBe('boar');
  });

  it('术士不可驯服', () => {
    expect(rollTamePet(['mob_boar'], [], 'warlock', createRngFromFn(() => 0))).toBeNull();
  });

  it('未映射敌人与已解锁宠物跳过', () => {
    expect(rollTamePet(['mob_orc_grunt'], [], 'hunter', createRngFromFn(() => 0))).toBeNull();
    expect(rollTamePet(['mob_boar'], ['boar'], 'hunter', createRngFromFn(() => 0))).toBeNull();
  });

  it('概率未命中返回 null', () => {
    expect(rollTamePet(['mob_boar'], [], 'hunter', createRngFromFn(() => 0.99))).toBeNull();
  });
});

// ============================================================
// createPetInstance — 实例创建
// ============================================================

describe('createPetInstance 实例创建', () => {
  it('返回完整 PetInstance 对象', () => {
    const instance = createPetInstance('imp', 1);
    expect(instance).toHaveProperty('instanceId');
    expect(instance).toHaveProperty('petId', 'imp');
    expect(instance).toHaveProperty('name', '小鬼');
    expect(instance).toHaveProperty('level', 1);
    expect(instance).toHaveProperty('hp');
    expect(instance).toHaveProperty('maxHp');
    expect(instance).toHaveProperty('skillCooldowns');
  });

  it('hp 初始等于 maxHp（满血）', () => {
    const instance = createPetInstance('imp', 5);
    expect(instance.hp).toBe(instance.maxHp);
  });

  it('技能冷却映射初始化为 0', () => {
    const instance = createPetInstance('imp', 1);
    for (const skill of instance.skills) {
      expect(instance.skillCooldowns[skill.id]).toBe(0);
    }
  });

  it('durationRemaining 等于定义的 duration', () => {
    const imp = createPetInstance('imp', 1);
    expect(imp.durationRemaining).toBe(0); // imp 永久

    const doomguard = createPetInstance('doomguard', 1);
    expect(doomguard.durationRemaining).toBe(10); // 末日守卫 10 回合
  });

  it('aiBehavior 来自召唤物定义', () => {
    expect(createPetInstance('imp', 1).aiBehavior).toBe('caster');
    expect(createPetInstance('voidwalker', 1).aiBehavior).toBe('defensive');
    expect(createPetInstance('doomguard', 1).aiBehavior).toBe('aggressive');
  });

  it('skills 是定义技能的副本（不共享引用）', () => {
    const instance = createPetInstance('imp', 1);
    expect(instance.skills).not.toBe(WARLOCK_PETS.imp.skills);
    expect(instance.skills).toEqual(WARLOCK_PETS.imp.skills);
  });

  it('effects 初始化为空效果容器（P0-1）', () => {
    const instance = createPetInstance('imp', 1);
    expect(instance.effects).toEqual({ effects: [] });
  });

  it('全部非伤害技能均配置效果或驱散，无"假技能"（P0-2/P0-5）', () => {
    for (const pet of Object.values(WARLOCK_PETS)) {
      for (const skill of pet.skills) {
        if (skill.damageMultiplier <= 0) {
          const hasEffects = (skill.effects?.length ?? 0) > 0 || skill.dispel !== undefined;
          expect(hasEffects, `${pet.name}·${skill.name} 缺少效果配置`).toBe(true);
        }
      }
    }
  });

  it('不同实例不共享效果容器引用（P0-1）', () => {
    const a = createPetInstance('imp', 1);
    const b = createPetInstance('imp', 1);
    expect(a.effects).not.toBe(b.effects);
  });

  it('instanceId 唯一', () => {
    const a = createPetInstance('imp', 1);
    const b = createPetInstance('imp', 1);
    expect(a.instanceId).not.toBe(b.instanceId);
  });
});

// ============================================================
// canSummonPet / canDismissPet — 校验
// ============================================================

describe('canSummonPet 召唤校验', () => {
  it('已解锁 + 碎片足够 + 无激活 → 可召唤', () => {
    const state = createInitialPetState();
    const result = canSummonPet('imp', state, 1);
    expect(result.canSummon).toBe(true);
    expect(result.reason).toBe('');
  });

  it('未解锁的召唤物不可召唤', () => {
    const state = createInitialPetState(); // 默认仅 imp, voidwalker
    const result = canSummonPet('succubus', state, 5);
    expect(result.canSummon).toBe(false);
    expect(result.reason).toContain('尚未解锁');
  });

  it('灵魂碎片不足不可召唤', () => {
    const state = createInitialPetState();
    const result = canSummonPet('imp', state, 0); // imp 需要 1 碎片
    expect(result.canSummon).toBe(false);
    expect(result.reason).toContain('灵魂碎片不足');
    expect(result.reason).toContain('1');
  });

  it('已有激活召唤物不可召唤', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('imp', 1),
      unlockedPets: ['imp', 'voidwalker'],
      resummonCooldown: 0,
    };
    const result = canSummonPet('voidwalker', state, 5);
    expect(result.canSummon).toBe(false);
    expect(result.reason).toContain('已有激活');
  });

  it('doomguard 需要 3 碎片', () => {
    const state: PetSystemState = {
      activePet: null,
      unlockedPets: ['imp', 'voidwalker', 'succubus', 'felhunter', 'doomguard'],
      resummonCooldown: 0,
    };
    expect(canSummonPet('doomguard', state, 2).canSummon).toBe(false);
    expect(canSummonPet('doomguard', state, 3).canSummon).toBe(true);
  });
});

describe('canDismissPet 解散校验', () => {
  it('有激活召唤物时可解散', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('imp', 1),
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    expect(canDismissPet(state).canDismiss).toBe(true);
  });

  it('无激活召唤物时不可解散', () => {
    const state = createInitialPetState();
    const result = canDismissPet(state);
    expect(result.canDismiss).toBe(false);
    expect(result.reason).toContain('没有激活');
  });
});

// ============================================================
// P1-3：死亡惩罚（重召冷却）
// ============================================================

describe('canSummonPet 重召冷却校验（P1-3）', () => {
  it('冷却期间不可召唤，提示剩余回合', () => {
    const state: PetSystemState = {
      activePet: null,
      unlockedPets: ['imp', 'voidwalker'],
      resummonCooldown: 2,
    };
    const result = canSummonPet('imp', state, 5);
    expect(result.canSummon).toBe(false);
    expect(result.reason).toContain('重新召唤');
    expect(result.reason).toContain('2');
  });

  it('冷却归零后可正常召唤', () => {
    const state = createInitialPetState();
    expect(canSummonPet('imp', state, 5).canSummon).toBe(true);
  });

  it('冷却校验优先于资源校验', () => {
    const state: PetSystemState = {
      activePet: null,
      unlockedPets: ['imp', 'voidwalker'],
      resummonCooldown: 1,
    };
    // 资源为 0 也应报冷却而非资源不足
    const result = canSummonPet('imp', state, 0);
    expect(result.canSummon).toBe(false);
    expect(result.reason).toContain('重新召唤');
  });
});

describe('petDied 阵亡进入重召冷却（P1-3）', () => {
  it('清空 activePet 并进入重召冷却', () => {
    const pet = createPetInstance('imp', 1);
    const state: PetSystemState = {
      activePet: damagePet(pet, 9999),
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const result = petDied(state);
    expect(result.activePet).toBeNull();
    expect(result.resummonCooldown).toBe(PET_SUMMON_CONFIG.resummonCooldownTurns);
  });

  it('保留 unlockedPets 且不修改原状态', () => {
    const pet = createPetInstance('imp', 1);
    const state: PetSystemState = {
      activePet: pet,
      unlockedPets: ['imp', 'voidwalker'],
      resummonCooldown: 0,
    };
    const result = petDied(state);
    expect(result.unlockedPets).toEqual(['imp', 'voidwalker']);
    expect(state.activePet).not.toBeNull();
    expect(state.resummonCooldown).toBe(0);
  });
});

// ============================================================
// summonPet / dismissPet — 状态更新
// ============================================================

describe('summonPet 召唤', () => {
  it('返回新状态，activePet 为新实例', () => {
    const state = createInitialPetState();
    const newState = summonPet(state, 'imp', 5);
    expect(newState.activePet).not.toBeNull();
    expect(newState.activePet?.petId).toBe('imp');
    expect(newState.activePet?.level).toBe(5);
  });

  it('不修改原状态', () => {
    const state = createInitialPetState();
    summonPet(state, 'imp', 1);
    expect(state.activePet).toBeNull();
  });

  it('保留 unlockedPets', () => {
    const state = createInitialPetState();
    const newState = summonPet(state, 'imp', 1);
    expect(newState.unlockedPets).toEqual(['imp', 'voidwalker']);
  });
});

describe('dismissPet 解散', () => {
  it('返回新状态，activePet 为 null', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('imp', 1),
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const newState = dismissPet(state);
    expect(newState.activePet).toBeNull();
  });

  it('不修改原状态', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('imp', 1),
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    dismissPet(state);
    expect(state.activePet).not.toBeNull();
  });
});

// ============================================================
// 战斗逻辑
// ============================================================

describe('calculatePetSkillDamage 技能伤害', () => {
  it('返回 floor(pet.damage × skill.damageMultiplier)', () => {
    const pet = createPetInstance('imp', 1);
    const skill = WARLOCK_PETS.imp.skills[0]; // firebolt, 1.0
    expect(calculatePetSkillDamage(pet, skill)).toBe(Math.floor(pet.damage * 1.0));
  });

  it('damageMultiplier=1.5 时正确计算', () => {
    const pet = createPetInstance('doomguard', 1);
    const skill = WARLOCK_PETS.doomguard.skills[0]; // rain_of_fire, 1.5
    expect(calculatePetSkillDamage(pet, skill)).toBe(Math.floor(pet.damage * 1.5));
  });

  it('damageMultiplier=0 时返回 0', () => {
    const pet = createPetInstance('imp', 1);
    const buffSkill = WARLOCK_PETS.imp.skills.find(s => s.damageMultiplier === 0)!;
    expect(calculatePetSkillDamage(pet, buffSkill)).toBe(0);
  });

  it('attackBonus 计入攻击力后再乘技能倍率（P1-1 主人攻强继承）', () => {
    const pet = createPetInstance('imp', 1);
    const skill = WARLOCK_PETS.imp.skills[0]; // firebolt, 1.0
    expect(calculatePetSkillDamage(pet, skill, 7)).toBe(Math.floor((pet.damage + 7) * 1.0));
  });

  it('attackBonus 与技能倍率同时生效（P1-1）', () => {
    const pet = createPetInstance('doomguard', 1);
    const skill = WARLOCK_PETS.doomguard.skills[0]; // rain_of_fire, 1.5
    expect(calculatePetSkillDamage(pet, skill, 10)).toBe(Math.floor((pet.damage + 10) * 1.5));
  });
});

// ============================================================
// P1-1：宠物属性与职业强关联
// ============================================================

describe('getPetDamageType 伤害类型分流（P1-1）', () => {
  it("猎人宠物伤害类型为 'physical'", () => {
    expect(getPetDamageType('hunter')).toBe('physical');
  });

  it("术士宠物伤害类型为 'magical'", () => {
    expect(getPetDamageType('warlock')).toBe('magical');
  });
});

describe('calculatePetOwnerAttackBonus 主人攻强继承（P1-1）', () => {
  const ownerStats = { physicalAttack: 40, magicAttack: 25, physicalDefense: 10, magicDefense: 8, critChance: 5, dodgeChance: 3, healBonus: 0, maxHp: 100, maxMana: 50 };

  it('猎人宠物继承主人物理攻击 × 继承比例', () => {
    expect(calculatePetOwnerAttackBonus('hunter', ownerStats)).toBe(Math.floor(40 * PET_SUMMON_CONFIG.ownerAttackInheritRatio));
  });

  it('术士宠物继承主人魔法攻击 × 继承比例', () => {
    expect(calculatePetOwnerAttackBonus('warlock', ownerStats)).toBe(Math.floor(25 * PET_SUMMON_CONFIG.ownerAttackInheritRatio));
  });

  it('向下取整', () => {
    const attrs = { ...ownerStats, magicAttack: 27 };
    expect(calculatePetOwnerAttackBonus('warlock', attrs)).toBe(Math.floor(27 * 0.2));
  });
});

describe('calculatePetCritChance 宠物暴击率（P1-1）', () => {
  it('猎人宠物暴击率受主人敏捷影响', () => {
    const stats = { str: 10, dex: 20, con: 10, int: 5, wis: 10, cha: 10 };
    expect(calculatePetCritChance('hunter', stats)).toBe(Math.floor(20 * PET_SUMMON_CONFIG.critStatCoefficient));
  });

  it('术士宠物暴击率受主人智力影响', () => {
    const stats = { str: 10, dex: 20, con: 10, int: 30, wis: 10, cha: 10 };
    expect(calculatePetCritChance('warlock', stats)).toBe(Math.floor(30 * PET_SUMMON_CONFIG.critStatCoefficient));
  });

  it('暴击率上限为 critChanceCap', () => {
    const stats = { str: 10, dex: 200, con: 10, int: 200, wis: 10, cha: 10 };
    expect(calculatePetCritChance('hunter', stats)).toBe(PET_SUMMON_CONFIG.critChanceCap);
    expect(calculatePetCritChance('warlock', stats)).toBe(PET_SUMMON_CONFIG.critChanceCap);
  });

  it('主属性为 0 时暴击率为 0', () => {
    const stats = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    expect(calculatePetCritChance('hunter', stats)).toBe(0);
  });
});

describe('damagePet 受伤', () => {
  it('扣减 HP', () => {
    const pet = createPetInstance('imp', 1);
    const damaged = damagePet(pet, 10);
    expect(damaged.hp).toBe(pet.maxHp - 10);
  });

  it('HP 不会低于 0', () => {
    const pet = createPetInstance('imp', 1);
    const damaged = damagePet(pet, 9999);
    expect(damaged.hp).toBe(0);
  });

  it('负伤害不治疗（max(0, damage)）', () => {
    const pet = createPetInstance('imp', 1);
    const damaged = damagePet(pet, -10);
    expect(damaged.hp).toBe(pet.maxHp);
  });

  it('不修改原实例', () => {
    const pet = createPetInstance('imp', 1);
    damagePet(pet, 10);
    expect(pet.hp).toBe(pet.maxHp);
  });
});

describe('healPet 治疗', () => {
  it('恢复 HP', () => {
    const pet = createPetInstance('imp', 1);
    const damaged = damagePet(pet, 20);
    const healed = healPet(damaged, 10);
    expect(healed.hp).toBe(damaged.hp + 10);
  });

  it('HP 不会超过 maxHp', () => {
    const pet = createPetInstance('imp', 1);
    const damaged = damagePet(pet, 5);
    const healed = healPet(damaged, 9999);
    expect(healed.hp).toBe(pet.maxHp);
  });

  it('满血时治疗无效', () => {
    const pet = createPetInstance('imp', 1);
    const healed = healPet(pet, 10);
    expect(healed.hp).toBe(pet.maxHp);
  });
});

describe('isPetDead 死亡判定', () => {
  it('HP>0 时返回 false', () => {
    const pet = createPetInstance('imp', 1);
    expect(isPetDead(pet)).toBe(false);
  });

  it('HP=0 时返回 true', () => {
    const pet = createPetInstance('imp', 1);
    const dead = damagePet(pet, 9999);
    expect(isPetDead(dead)).toBe(true);
  });

  it('HP<0 时返回 true（异常情况）', () => {
    const pet: PetInstance = { ...createPetInstance('imp', 1), hp: -5 };
    expect(isPetDead(pet)).toBe(true);
  });
});

// ============================================================
// 技能冷却管理
// ============================================================

describe('isSkillReady 技能可用', () => {
  it('冷却为 0 时可用', () => {
    const pet = createPetInstance('imp', 1);
    expect(isSkillReady(pet, 'firebolt')).toBe(true);
  });

  it('冷却 >0 时不可用', () => {
    const pet = createPetInstance('imp', 1);
    // firebolt 的 cooldown=0 无法触发冷却，改用 fire_shield（cooldown=3）
    const onCooldown = setSkillCooldown(pet, 'fire_shield');
    expect(isSkillReady(onCooldown, 'fire_shield')).toBe(false);
  });

  it('未知技能 ID 返回 true（冷却 0）', () => {
    const pet = createPetInstance('imp', 1);
    expect(isSkillReady(pet, 'unknown_skill')).toBe(true);
  });
});

describe('getReadySkills 可用技能', () => {
  it('初始状态下所有技能可用', () => {
    const pet = createPetInstance('imp', 1);
    expect(getReadySkills(pet)).toHaveLength(pet.skills.length);
  });

  it('设置冷却后该技能被过滤', () => {
    const pet = createPetInstance('imp', 1);
    // firebolt cooldown=0 无法触发冷却，改用 fire_shield（cooldown=3）
    const onCooldown = setSkillCooldown(pet, 'fire_shield');
    const ready = getReadySkills(onCooldown);
    expect(ready).toHaveLength(pet.skills.length - 1);
    expect(ready.some(s => s.id === 'fire_shield')).toBe(false);
  });
});

describe('setSkillCooldown 设置冷却', () => {
  it('设置技能冷却为 skill.cooldown', () => {
    const pet = createPetInstance('imp', 1);
    const fireShield = WARLOCK_PETS.imp.skills.find(s => s.id === 'fire_shield')!;
    const result = setSkillCooldown(pet, 'fire_shield');
    expect(result.skillCooldowns['fire_shield']).toBe(fireShield.cooldown);
  });

  it('不修改原实例', () => {
    const pet = createPetInstance('imp', 1);
    setSkillCooldown(pet, 'firebolt');
    expect(pet.skillCooldowns['firebolt']).toBe(0);
  });

  it('未知技能 ID 返回原实例', () => {
    const pet = createPetInstance('imp', 1);
    const result = setSkillCooldown(pet, 'unknown_skill');
    expect(result).toBe(pet);
  });

  it('冷却 0 的技能设置后仍为 0', () => {
    const pet = createPetInstance('imp', 1);
    const result = setSkillCooldown(pet, 'firebolt'); // firebolt cooldown=0
    expect(result.skillCooldowns['firebolt']).toBe(0);
  });
});

describe('tickSkillCooldowns 冷却推进', () => {
  it('所有冷却 -1', () => {
    const pet = createPetInstance('imp', 1);
    let state = setSkillCooldown(pet, 'fire_shield'); // cooldown=3
    state = setSkillCooldown(state, 'blood_pact'); // cooldown=5
    state = tickSkillCooldowns(state);
    expect(state.skillCooldowns['fire_shield']).toBe(2);
    expect(state.skillCooldowns['blood_pact']).toBe(4);
  });

  it('冷却不会低于 0', () => {
    const pet = createPetInstance('imp', 1);
    let state = setSkillCooldown(pet, 'firebolt'); // cooldown=0
    state = tickSkillCooldowns(state);
    expect(state.skillCooldowns['firebolt']).toBe(0);
  });

  it('不修改原实例', () => {
    const pet = createPetInstance('imp', 1);
    const state = setSkillCooldown(pet, 'fire_shield');
    tickSkillCooldowns(state);
    expect(state.skillCooldowns['fire_shield']).toBe(3);
  });
});

// ============================================================
// selectPetAction — AI 行动选择
// ============================================================

describe('selectPetAction AI 行动选择', () => {
  it('无可用技能时返回默认攻击', () => {
    // 使用 doomguard：所有技能 cooldown>0（rain_of_fire=3, doom_bolt=2, cripple=4）
    const pet = createPetInstance('doomguard', 1);
    let cooledDown = pet;
    for (const skill of pet.skills) {
      cooledDown = setSkillCooldown(cooledDown, skill.id);
    }
    const action = selectPetAction(cooledDown);
    expect(action.id).toBe('basic_attack');
    expect(action.damageMultiplier).toBe(1.0);
    expect(action.priority).toBe(0);
  });

  it('imp 优先选择可用的特色技能而非普攻（P15-030）', () => {
    const pet = createPetInstance('imp', 1);
    // P15-030：imp 普攻 firebolt（cooldown=0）priority=10 虽最高，
    // 但初始 fire_shield(5)、blood_pact(3) 均可用，应优先选特色技能中优先级最高的 fire_shield
    const action = selectPetAction(pet);
    expect(action.id).toBe('fire_shield');
    expect(action.cooldown).toBeGreaterThan(0); // 确认选中的是特色技能而非普攻
  });

  it('选择优先级最高的技能（doomguard）', () => {
    const pet = createPetInstance('doomguard', 1);
    // doomguard: rain_of_fire=10, doom_bolt=9, cripple=7
    const action = selectPetAction(pet);
    expect(action.id).toBe('rain_of_fire');
  });

  it('部分技能冷却时选可用中优先级最高的', () => {
    // 使用 doomguard：rain_of_fire=10, doom_bolt=9, cripple=7
    const pet = createPetInstance('doomguard', 1);
    // 将 rain_of_fire（priority=10）设为冷却
    const cooled = setSkillCooldown(pet, 'rain_of_fire');
    const action = selectPetAction(cooled);
    // 剩余：doom_bolt=9, cripple=7 → 选 doom_bolt
    expect(action.id).toBe('doom_bolt');
  });

  it('特色技能全部冷却时回退普攻（P15-030）', () => {
    // imp 特色技能 fire_shield、blood_pact 进入冷却后，仅剩普攻 firebolt（cooldown=0）可用
    const pet = createPetInstance('imp', 1);
    let cooled = setSkillCooldown(pet, 'fire_shield');
    cooled = setSkillCooldown(cooled, 'blood_pact');
    const action = selectPetAction(cooled);
    // 无可用特色技能 → 回退到普攻 firebolt
    expect(action.id).toBe('firebolt');
  });
});

// ============================================================
// 状态管理
// ============================================================

describe('createInitialPetState 初始状态', () => {
  it('无激活召唤物', () => {
    const state = createInitialPetState();
    expect(state.activePet).toBeNull();
  });

  it('默认解锁 imp 和 voidwalker', () => {
    const state = createInitialPetState();
    expect(state.unlockedPets).toEqual(['imp', 'voidwalker']);
  });

  it('返回新对象（不共享引用）', () => {
    const a = createInitialPetState();
    const b = createInitialPetState();
    expect(a).not.toBe(b);
    expect(a.unlockedPets).not.toBe(b.unlockedPets);
  });
});

describe('unlockPet 解锁召唤物', () => {
  it('解锁新召唤物', () => {
    const state = createInitialPetState();
    const newState = unlockPet(state, 'succubus');
    expect(newState.unlockedPets).toContain('succubus');
    expect(newState.unlockedPets).toHaveLength(3);
  });

  it('已解锁的召唤物不重复添加', () => {
    const state = createInitialPetState();
    const newState = unlockPet(state, 'imp'); // 已解锁
    expect(newState.unlockedPets).toEqual(state.unlockedPets);
    expect(newState).toBe(state); // 返回原状态
  });

  it('不修改原状态', () => {
    const state = createInitialPetState();
    unlockPet(state, 'succubus');
    expect(state.unlockedPets).toHaveLength(2);
  });

  it('连续解锁多个', () => {
    let state = createInitialPetState();
    state = unlockPet(state, 'succubus');
    state = unlockPet(state, 'felhunter');
    state = unlockPet(state, 'doomguard');
    expect(state.unlockedPets).toHaveLength(5);
  });
});

describe('tickPetTurn 回合推进', () => {
  it('无激活召唤物时返回原状态', () => {
    const state = createInitialPetState();
    const result = tickPetTurn(state);
    expect(result).toBe(state);
  });

  it('召唤物死亡时清空 activePet', () => {
    const pet = createPetInstance('imp', 1);
    const deadPet = damagePet(pet, 9999);
    const state: PetSystemState = {
      activePet: deadPet,
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.activePet).toBeNull();
  });

  it('减少技能冷却', () => {
    const pet = createPetInstance('imp', 1);
    const onCooldown = setSkillCooldown(pet, 'fire_shield'); // cooldown=3
    const state: PetSystemState = {
      activePet: onCooldown,
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.activePet?.skillCooldowns['fire_shield']).toBe(2);
  });

  it('永久召唤物（duration=0）不减少持续时间', () => {
    const pet = createPetInstance('imp', 1); // duration=0
    const state: PetSystemState = {
      activePet: pet,
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.activePet?.durationRemaining).toBe(0);
  });

  it('限时召唤物减少持续时间', () => {
    const pet = createPetInstance('doomguard', 1); // duration=10
    const state: PetSystemState = {
      activePet: pet,
      unlockedPets: ['doomguard'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.activePet?.durationRemaining).toBe(9);
  });

  it('持续时间到期时清空 activePet', () => {
    const pet = createPetInstance('doomguard', 1);
    // 手动设置 durationRemaining=1
    const almostExpired: PetInstance = { ...pet, durationRemaining: 1 };
    const state: PetSystemState = {
      activePet: almostExpired,
      unlockedPets: ['doomguard'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.activePet).toBeNull();
  });

  it('召唤物死亡时进入重召冷却（P1-3）', () => {
    const pet = createPetInstance('imp', 1);
    const deadPet = damagePet(pet, 9999);
    const state: PetSystemState = {
      activePet: deadPet,
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.resummonCooldown).toBe(PET_SUMMON_CONFIG.resummonCooldownTurns);
  });

  it('持续时间到期不进入重召冷却（P1-3）', () => {
    const pet = createPetInstance('doomguard', 1);
    const almostExpired: PetInstance = { ...pet, durationRemaining: 1 };
    const state: PetSystemState = {
      activePet: almostExpired,
      unlockedPets: ['doomguard'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.resummonCooldown).toBe(0);
  });

  it('无激活宠物时推进重召冷却（P1-3）', () => {
    const state: PetSystemState = {
      activePet: null,
      unlockedPets: ['imp'],
      resummonCooldown: 3,
    };
    const result = tickPetTurn(state);
    expect(result.resummonCooldown).toBe(2);
  });

  it('重召冷却不会减到负数（P1-3）', () => {
    const state: PetSystemState = {
      activePet: null,
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    const result = tickPetTurn(state);
    expect(result.resummonCooldown).toBe(0);
    expect(result).toBe(state);
  });

  it('不修改原状态', () => {
    const pet = createPetInstance('doomguard', 1);
    const state: PetSystemState = {
      activePet: pet,
      unlockedPets: ['doomguard'],
      resummonCooldown: 0,
    };
    tickPetTurn(state);
    expect(state.activePet?.durationRemaining).toBe(10);
  });
});

// ============================================================
// 辅助查询函数
// ============================================================

describe('getActivePetDefinition', () => {
  it('无激活召唤物时返回 null', () => {
    const state = createInitialPetState();
    expect(getActivePetDefinition(state)).toBeNull();
  });

  it('有激活召唤物时返回定义', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('imp', 1),
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    expect(getActivePetDefinition(state)).toBe(WARLOCK_PETS.imp);
  });
});

describe('getActivePetSoulShardCost', () => {
  it('无激活召唤物时返回 0', () => {
    const state = createInitialPetState();
    expect(getActivePetSoulShardCost(state)).toBe(0);
  });

  it('返回激活召唤物的碎片消耗', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('imp', 1),
      unlockedPets: ['imp'],
      resummonCooldown: 0,
    };
    expect(getActivePetSoulShardCost(state)).toBe(1);
  });

  it('doomguard 返回 3', () => {
    const state: PetSystemState = {
      activePet: createPetInstance('doomguard', 1),
      unlockedPets: ['doomguard'],
      resummonCooldown: 0,
    };
    expect(getActivePetSoulShardCost(state)).toBe(3);
  });
});
