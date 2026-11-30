/**
 * @fileoverview 本机角色快照构造（net/snapshot.ts）单元测试
 *
 * 覆盖范围：
 * 1. `collectCombatSkillIds`：只收集伤害型技能（队友 v1 能打的动作即上报白名单）
 * 2. `buildCharacterSnapshot`：未登录返回 null；昵称优先于角色名；
 *    六维与面板属性按字段直取（联机快照与本机面板同源）
 * 3. N6 原始构建数据 `build`：槽位明细只列非空槽、各分层字段如实装配；
 *    角色数据装配不出来时省略 build（对战开局侧据此拒开，协作不受影响）
 *
 * Mock 策略：角色 / 技能 / 装备 Store 用替身，避免触达 IndexedDB 与派生链。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia } from 'pinia';
import { createTestPinia } from '../../utils/setup';
import { buildCharacterSnapshot, collectCharacterBuild, collectCombatSkillIds } from '@/modules/net/snapshot';

const ALL_SKILLS = [
  { id: 'skill-smite', type: 'physical_damage' },
  { id: 'skill-fireball', type: 'magic_damage' },
  { id: 'skill-heal', type: 'healing' },
  { id: 'skill-buff', type: 'buff' }
];

const skillView = { skills: [...ALL_SKILLS] };

const characterView = {
  isLoggedIn: true,
  name: '银月',
  level: 12,
  className: '法师',
  raceName: '人类',
  bonusStats: { str: 5, dex: 3 } as Record<string, number>,
  /** N2：陷阱减伤判据取自「是否已选坐骑档位」，替身需带上这一项 */
  character: {
    raceId: 'human',
    classId: 'mage',
    level: 12,
    potionStats: { str: 1, dex: 0, con: 0, int: 2, wis: 0, cha: 0 },
    allocatedStats: { str: 0, dex: 4, con: 2, int: 0, wis: 0, cha: 0 },
    mountChoices: [null, null] as (string | null)[],
    talentAllocations: { 'tal-int-burst': 1 }
  } as Record<string, unknown> | null,
  effectiveStats: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 9 },
  attributes: {
    maxHp: 60,
    maxMana: 120,
    physicalAttack: 12,
    physicalDefense: 8,
    magicAttack: 45,
    magicDefense: 20,
    critChance: 0.1,
    dodgeChance: 0.05
  }
};

/** 装备槽位替身：只有武器位有装备（模板引用，无随机 roll） */
const equipmentView = {
  equipment: {
    weapon: { item: { id: 'sword-1' }, equippedAt: 0 },
    head: null,
    chest: null
  } as Record<string, { item: { id: string }; equippedAt: number } | null>
};

/** 宠物 Store 替身：只暴露 `collectPetBuild` 读取的两个位（解锁集与养成表） */
const petView = {
  state: { unlockedPets: [] as string[] },
  growth: {} as Record<string, { bonusLevel: number; affinity: number }>
};

vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));
vi.mock('@/modules/skill', () => ({ useSkillStore: () => skillView }));
vi.mock('@/modules/equipment', () => ({ useEquipmentStore: () => equipmentView }));
// N6 余项：召唤职业判定用最小替身（职业归属本体在 pets 模块自己的套件钉死）
vi.mock('@/modules/combat/pets', () => ({
  usePetStore: () => petView,
  getPetOwnerByClassId: (classId: string) =>
    classId === 'warlock' || classId === 'hunter' ? classId : null
}));

beforeEach(() => {
  setActivePinia(createTestPinia());
  skillView.skills = [...ALL_SKILLS];
  characterView.isLoggedIn = true;
  characterView.bonusStats = { str: 5, dex: 3 };
  characterView.character = {
    raceId: 'human',
    classId: 'mage',
    level: 12,
    potionStats: { str: 1, dex: 0, con: 0, int: 2, wis: 0, cha: 0 },
    allocatedStats: { str: 0, dex: 4, con: 2, int: 0, wis: 0, cha: 0 },
    mountChoices: [null, null],
    talentAllocations: { 'tal-int-burst': 1 }
  };
  equipmentView.equipment = {
    weapon: { item: { id: 'sword-1' }, equippedAt: 0 },
    head: null,
    chest: null
  };
  petView.state.unlockedPets = [];
  petView.growth = {};
});

describe('net/snapshot 可上报技能', () => {
  it('只收集物理与魔法伤害型技能', () => {
    expect(collectCombatSkillIds()).toEqual(['skill-smite', 'skill-fireball']);
  });

  it('没有可用技能时返回空数组', () => {
    skillView.skills = [];

    expect(collectCombatSkillIds()).toEqual([]);
  });
});

describe('net/snapshot 角色快照', () => {
  it('未登录角色不产出快照', () => {
    characterView.isLoggedIn = false;

    expect(buildCharacterSnapshot('旅伴')).toBeNull();
  });

  it('昵称优先，未填昵称时回落角色名（调用方负责先 trim）', () => {
    expect(buildCharacterSnapshot('旅伴')?.name).toBe('旅伴');
    expect(buildCharacterSnapshot('')?.name).toBe('银月');
  });

  it('六维、面板属性与可上报技能按字段直取', () => {
    const snapshot = buildCharacterSnapshot('旅伴');

    expect(snapshot).toEqual({
      name: '旅伴',
      level: 12,
      className: '法师',
      raceName: '人类',
      stats: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 9 },
      attributes: {
        maxHp: 60,
        maxMana: 120,
        physicalAttack: 12,
        physicalDefense: 8,
        magicAttack: 45,
        magicDefense: 20,
        critChance: 0.1,
        dodgeChance: 0.05
      },
      skillIds: ['skill-smite', 'skill-fireball'],
      mounted: false,
      build: {
        raceId: 'human',
        classId: 'mage',
        level: 12,
        potionStats: { str: 1, dex: 0, con: 0, int: 2, wis: 0, cha: 0 },
        allocatedStats: { str: 0, dex: 4, con: 2, int: 0, wis: 0, cha: 0 },
        bonusStats: { str: 5, dex: 3 },
        equipmentSlots: [{ slot: 'weapon', templateId: 'sword-1' }],
        mountChoices: [null, null],
        talentAllocations: { 'tal-int-burst': 1 }
      }
    });
  });

  it('已选坐骑档位时透出 mounted，供房主替队友复刻陷阱减伤', () => {
    (characterView.character as Record<string, unknown>).mountChoices = ['mount_wolf', null];

    expect(buildCharacterSnapshot('旅伴')?.mounted).toBe(true);

    (characterView.character as Record<string, unknown>).mountChoices = [null, null];
    expect(buildCharacterSnapshot('旅伴')?.mounted).toBe(false);
  });
});

describe('net/snapshot 原始构建数据（N6 面板复算输入）', () => {
  it('只列非空槽位，分层字段与内存聚合值如实装配', () => {
    equipmentView.equipment.weapon = null;

    const build = collectCharacterBuild();

    expect(build).toEqual({
      raceId: 'human',
      classId: 'mage',
      level: 12,
      potionStats: { str: 1, dex: 0, con: 0, int: 2, wis: 0, cha: 0 },
      allocatedStats: { str: 0, dex: 4, con: 2, int: 0, wis: 0, cha: 0 },
      bonusStats: { str: 5, dex: 3 },
      equipmentSlots: [],
      mountChoices: [null, null],
      talentAllocations: { 'tal-int-burst': 1 }
    });
  });

  it('角色数据装配不出来时省略 build（对战开局侧据此拒开，协作不受影响）', () => {
    characterView.character = null;

    const snapshot = buildCharacterSnapshot('旅伴');

    expect(snapshot).not.toBeNull();
    expect(snapshot && 'build' in snapshot ? snapshot.build : undefined).toBeUndefined();
  });
});

describe('net/snapshot 宠物构建数据（N6 余项）', () => {
  it('非召唤职业即使解锁表有脏数据也不带 pet 字段', () => {
    petView.state.unlockedPets = ['imp'];

    const build = collectCharacterBuild();

    expect(build).toBeDefined();
    expect(build && 'pet' in build ? build.pet : undefined).toBeUndefined();
  });

  it('召唤职业无解锁 → 省略 pet 字段（房主据此判无宠物）', () => {
    (characterView.character as Record<string, unknown>).classId = 'warlock';

    const build = collectCharacterBuild();

    expect(build).toBeDefined();
    expect(build && 'pet' in build ? build.pet : undefined).toBeUndefined();
  });

  it('解锁集逐个装配养成，表外宠物按零养成补齐（房主侧区间校验兜底）', () => {
    (characterView.character as Record<string, unknown>).classId = 'warlock';
    petView.state.unlockedPets = ['imp', 'voidwalker'];
    petView.growth = { imp: { bonusLevel: 2, affinity: 55 } };

    const build = collectCharacterBuild();

    expect(build?.pet).toEqual({
      unlockedPets: ['imp', 'voidwalker'],
      growth: [
        { petId: 'imp', bonusLevel: 2, affinity: 55 },
        { petId: 'voidwalker', bonusLevel: 0, affinity: 0 }
      ]
    });
  });
});
