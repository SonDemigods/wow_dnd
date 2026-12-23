/**
 * @fileoverview 宠物行动 Composable（usePetAction）单元测试（P3-156）
 *
 * 覆盖 usePetAction 的：
 * 1. petTakeTurn：攻击造成伤害、敌人闪避、buff 类技能仅写日志、无目标、宠物未激活
 * 2. petTakeDamage：包装 petStore.takeDamage
 * 3. petTickTurn：包装 petStore.tickTurn
 * 4. summon：成功、资源不足、未解锁、已有激活、灵魂碎片系统未初始化
 * 5. dismiss：成功、无宠物
 * 6. selectPetTarget：优先 currentTarget、回退 aliveEnemies[0]
 * 7. P20-021：宠物命中的 COMBAT_DEAL_DAMAGE 事件（actorType=pet + enemyId + isCrit）
 *
 * Mock 策略：
 *  - usePetStore mock 模块（控制 hasActivePet/activePet/petTakeAction 等）
 *  - processDamagePipeline mock 模块（控制伤害管线结果）
 *  - rollDodge mock 模块（控制闪避判定）
 *  - calculatePetSkillDamage / getPetByType 用实际实现（importActual）
 *  - eventBus 用实际实现 + vi.spyOn(emit)（P20-021 需断言事件载荷）
 *  - state / log / ctx 构造 minimal mock
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { createEmptyContainer, type EffectContainer } from '@/modules/combat/effects';
import { rollDodge, rollCritical } from '@/modules/combat/service';
import { eventBus, GameEvents } from '@/modules/bus';
import type { PetInstance, PetSkill, WarlockPetType } from '@/modules/combat/pets';
import type { EnemyInstance } from '@/modules/enemy/types';
import type { ICombatContext } from '@/modules/combat/combatContext';

// ==================== Mock 数据 ====================

const petSkillAttack: PetSkill = {
  id: 'firebolt', name: '火球术', description: '', category: 'attack',
  damageMultiplier: 1.0, cooldown: 0, priority: 10,
};

const petSkillBuff: PetSkill = {
  id: 'fire_shield', name: '火焰护盾', description: '', category: 'buff',
  damageMultiplier: 0, cooldown: 3, priority: 5,
};

// ==================== P0-2：带效果的技能 fixture ====================

/** 控制技能：对敌人施加眩晕（无伤害） */
const petSkillStun: PetSkill = {
  id: 'seduction', name: '魅惑', description: '', category: 'control',
  damageMultiplier: 0, cooldown: 4, priority: 9,
  effects: [{ type: 'stun', value: 0, turns: 2, target: 'enemy' }],
};

/** 主人增益：为主人施加护盾 */
const petSkillOwnerShield: PetSkill = {
  id: 'blood_shield', name: '契约之盾', description: '', category: 'buff',
  damageMultiplier: 0, cooldown: 3, priority: 5,
  effects: [{ type: 'shield', value: 25, turns: 3, target: 'owner' }],
};

/** 自身增益：提升宠物自身防御 */
const petSkillSelfBuff: PetSkill = {
  id: 'thick_hide', name: '厚皮', description: '', category: 'buff',
  damageMultiplier: 0, cooldown: 4, priority: 7,
  effects: [{ type: 'defense_up', value: 30, turns: 3, target: 'self' }],
};

/** 伤害+控制：冲撞（0.8 伤害 + 眩晕 1 回合） */
const petSkillCharge: PetSkill = {
  id: 'charge', name: '冲撞', description: '', category: 'control',
  damageMultiplier: 0.8, cooldown: 3, priority: 10,
  effects: [{ type: 'stun', value: 0, turns: 1, target: 'enemy' }],
};

/** 驱散+回复：吞噬魔法（驱散敌方 1 个增益 + 自身持续恢复） */
const petSkillDevour: PetSkill = {
  id: 'devour_magic', name: '吞噬魔法', description: '', category: 'debuff',
  damageMultiplier: 0, cooldown: 2, priority: 9,
  effects: [{ type: 'regen', value: 10, turns: 2, target: 'self' }],
  dispel: { target: 'enemy', count: 1, kind: 'buff' },
};

function makePetInstance(overrides: Partial<PetInstance> = {}): PetInstance {
  return {
    instanceId: 'pet_001',
    petId: 'imp' as WarlockPetType,
    name: '小鬼',
    level: 5,
    hp: 30,
    maxHp: 30,
    damage: 15,
    defense: 2,
    speed: 12,
    stats: { str: 3, dex: 8, con: 4, int: 12, wis: 8, cha: 6 },
    skills: [petSkillAttack],
    aiBehavior: 'caster',
    durationRemaining: 0,
    skillCooldowns: {},
    effects: createEmptyContainer(),
    owner: 'warlock',
    ...overrides,
  };
}

// petStore mock（可控的 hasActivePet / activePet / petTakeAction 等）
// 注意：真实 Pinia store 的 computed 属性在 store 实例上会自动解包为值，
// 因此 mock 中 hasActivePet/activePet 使用普通值（非 ref），通过直接赋值控制。
const petStoreMock = {
  hasActivePet: false,
  activePet: null as PetInstance | null,
  petTakeAction: vi.fn((): PetSkill | null => petSkillAttack),
  takeDamage: vi.fn(),
  heal: vi.fn(),
  tickTurn: vi.fn(),
  canSummon: vi.fn(() => ({ canSummon: true, reason: '' })),
  summon: vi.fn(() => true),
  dismiss: vi.fn(),
  unlockedPets: [] as never[],
  // P9-068 修复：测试更新 — 补充 petStore 接口完整字段
  unlockPet: vi.fn(),
  reset: vi.fn(),
  // P3-1：姿态与指令（usePetAction 读取）
  stance: 'active' as string,
  commandTarget: null as string | null,
  commandSkill: null as string | null,
};

vi.mock('@/modules/combat/pets', async () => {
  const actual = await vi.importActual<typeof import('@/modules/combat/pets')>('@/modules/combat/pets');
  return {
    ...actual,
    usePetStore: vi.fn(() => petStoreMock),
  };
});

// mock rollDodge / rollCritical（控制闪避与暴击判定，真实实现返回 boolean）
vi.mock('@/modules/combat/service', () => ({
  rollDodge: vi.fn(() => false),
  generateBattleLogId: vi.fn(() => 'log-id'),
  isBossCombat: vi.fn(() => false),
  generateCombatId: vi.fn(() => 'combat-1'),
  calculateFleeChance: vi.fn(() => 0.5),
  rollFleeSuccess: vi.fn(() => true),
  rollCritical: vi.fn(() => false),
}));

// mock processDamagePipeline（控制伤害管线结果）
const pipeResultMock = { expectedDamage: 15, actualDamage: 15, absorbed: 0, finalDamage: 15 };
vi.mock('@/modules/combat/effects', async () => {
  const actual = await vi.importActual<typeof import('@/modules/combat/effects')>('@/modules/combat/effects');
  return {
    ...actual,
    processDamagePipeline: vi.fn(() => pipeResultMock),
  };
});

// ==================== 测试数据构造 helper ====================

function makeEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'e1',
    dataId: 'slime',
    name: '史莱姆',
    icon: 'icon',
    maxHp: 50,
    hp: 50,
    damage: [3, 6],
    xp: 10,
    gold: 5,
    dangerLevel: 'low',
    level: 1,
    stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 },
    expReward: 10,
    goldReward: 5,
    physicalAttack: 10,
    aiStrategy: 'balanced',
    dodgeChance: 0,
    ...o,
  } as EnemyInstance;
}

function makeStateMock(enemies: EnemyInstance[] = [], target: EnemyInstance | null = null) {
  return {
    state: ref<'idle' | 'fighting' | 'ended'>('fighting'),
    enemyIds: ref(enemies.map(e => e.id)),
    targetEnemyId: ref<string | null>(target?.id ?? null),
    turn: ref<'player' | 'enemy' | 'pet'>('pet'),
    turnCount: ref(1),
    combatId: ref('combat-1'),
    combatLogs: ref<unknown[]>([]),
    enemies: ref(enemies),
    aliveEnemies: ref(enemies.filter(e => e.hp > 0)),
    // N6 收尾：可攻击集合（无友方宠时与存活集合恒等）
    attackableEnemies: ref(enemies.filter(e => e.hp > 0)),
    currentTarget: ref(target),
    hasBossEnemy: ref(false),
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref<Record<string, EffectContainer>>({}),
    effectRegistry: {
      reduceSum: vi.fn(() => 0),
      reduceMultiplier: vi.fn(() => 1),
      tickAll: vi.fn(() => ({ expiredIds: [], dotDamage: 0, regenAmount: 0 })),
      get: vi.fn(() => undefined),
    },
    resourceSystems: ref([
      { type: 'soul_shard', currentValue: 3, hasEnough: vi.fn(() => true), consume: vi.fn(() => true) },
    ]),
    bossInstances: new Map(),
    // P17-022 / P21-004：站位倍率（mock 默认返回 1 = 无衰减，规则本体在 useCombatState.test.ts 覆盖）
    getPositionDamageMultiplier: vi.fn(() => 1),
  } as never;
}

function makeLogMock() {
  return {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(() => ({ ownerId: 'player', ownerType: 'player', baseStats: { speed: 0, physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 }, currentHp: 100, maxHp: 100 })),
    createEnemyEffectContext: vi.fn(() => ({ ownerId: 'e1', ownerType: 'enemy', baseStats: { speed: 0, physicalAttack: 10, physicalDefense: 5, magicAttack: 5, magicDefense: 3 }, currentHp: 50, maxHp: 50 })),
  } as never;
}

function makeBossMock() {
  return {
    applyBossDefenseMechanics: vi.fn((_e: unknown, d: number) => ({ damage: d, blocked: false })),
    applyBossCounterMechanics: vi.fn(),
    checkBossRevive: vi.fn(() => false),
  } as never;
}

function makeMockCtx(overrides: Partial<ICombatContext> = {}): ICombatContext {
  return {
    character: {
      name: '英雄', classId: 'warlock', hp: 100, maxHp: 100, mana: 50, maxMana: 50,
      attributes: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 } as never,
      effectiveStats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } as never,
      takeDamage: vi.fn(), gainExp: vi.fn(), gainGold: vi.fn(), handleDeath: vi.fn(), receiveHeal: vi.fn(), changeMp: vi.fn(),
    },
    skill: { castSkill: vi.fn(), getSkill: vi.fn(), tickCooldowns: vi.fn(), resetCooldowns: vi.fn() },
    enemy: {
      getEnemyById: vi.fn(() => null), deleteEnemy: vi.fn(), takeDamage: vi.fn(() => false),
      createEnemy: vi.fn(), getAvailableSkills: vi.fn(() => []),
      useSkill: vi.fn(() => ({ success: false, damage: 0, isHeal: false })),
      calculateDamage: vi.fn(() => 10), tickCooldowns: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: vi.fn() },
    inventory: { useItem: vi.fn(), getItemInfo: vi.fn(), addItem: vi.fn() },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [] },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
    ...overrides,
  } as unknown as ICombatContext;
}

// ==================== 测试用例 ====================

describe('usePetAction - 宠物行动 Composable（P3-156）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    petStoreMock.hasActivePet = false;
    petStoreMock.activePet = null;
    pipeResultMock.finalDamage = 15;
    vi.mocked(rollDodge).mockReturnValue(false);
    vi.mocked(rollCritical).mockReturnValue(false);
    petStoreMock.petTakeAction.mockReturnValue(petSkillAttack);
    // P3-1：重置姿态与指令
    petStoreMock.stance = 'active';
    petStoreMock.commandTarget = null;
    petStoreMock.commandSkill = null;
  });

  // -------------------- P21-007：范围技能 --------------------

  describe('petTakeTurn：范围技能命中全体存活敌人（P21-007）', () => {
    /** 范围伤害技能（对齐 doomguard.rain_of_fire：1.5×、对所有敌人） */
    const petSkillAoeDamage: PetSkill = {
      id: 'rain_of_fire', name: '火焰之雨', description: '对所有敌人造成范围伤害',
      category: 'attack', damageMultiplier: 1.5, cooldown: 3, priority: 10, aoe: true,
    };
    /** 范围减益技能（对齐 terrifying_roar：0 伤害 + attack_down 全体敌人） */
    const petSkillAoeDebuff: PetSkill = {
      id: 'terrifying_roar', name: '恐惧咆哮', description: '降低全体敌人属性',
      category: 'debuff', damageMultiplier: 0, cooldown: 4, priority: 7, aoe: true,
      effects: [{ type: 'attack_down', value: 20, turns: 2, target: 'enemy' }],
    };
    /** 与上同参数的单体版（用于对照 AOE 分摊系数） */
    const petSkillSingleDamage: PetSkill = { ...petSkillAoeDamage, aoe: false };

    it('范围技能对每只存活敌人各结算一次，单体技能仍只命中一只', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemies = [makeEnemy({ id: 'e1' }), makeEnemy({ id: 'e2' }), makeEnemy({ id: 'e3' })];
      const state = makeStateMock(enemies, enemies[0]);
      const ctx = makeMockCtx();
      petStoreMock.petTakeAction.mockReturnValue(petSkillAoeDamage);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock).petTakeTurn();

      const { processDamagePipeline } = await import('@/modules/combat/effects');
      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledTimes(3);
      expect(ctx.enemy.takeDamage.mock.calls.map(c => c[0])).toEqual(['e1', 'e2', 'e3']);

      // 对照：同一技能去掉 aoe 只命中 selectPetTarget 的策略目标
      vi.mocked(processDamagePipeline).mockClear();
      ctx.enemy.takeDamage.mockClear();
      petStoreMock.petTakeAction.mockReturnValue(petSkillSingleDamage);
      usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock).petTakeTurn();
      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledTimes(1);
      expect(ctx.enemy.takeDamage).toHaveBeenCalledTimes(1);
      expect(ctx.enemy.takeDamage.mock.calls[0][0]).toBe('e1');
    });

    it('范围技能每目标基数 = round(单体基数 × 分摊系数)，与玩家/敌方 AOE 同为 0.8', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemies = [makeEnemy({ id: 'e1' }), makeEnemy({ id: 'e2' })];
      const state = makeStateMock(enemies, enemies[0]);
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const { processDamagePipeline } = await import('@/modules/combat/effects');
      const { PET_SUMMON_CONFIG } = await import('@/modules/combat/pets');

      petStoreMock.petTakeAction.mockReturnValue(petSkillSingleDamage);
      usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock).petTakeTurn();
      const singleBase = vi.mocked(processDamagePipeline).mock.calls[0][6] as number;
      expect(singleBase).toBeGreaterThan(0);

      vi.mocked(processDamagePipeline).mockClear();
      petStoreMock.petTakeAction.mockReturnValue(petSkillAoeDamage);
      usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock).petTakeTurn();
      const aoeCalls = vi.mocked(processDamagePipeline).mock.calls;
      expect(aoeCalls).toHaveLength(2);
      // 分摊系数与玩家侧 PLAYER_AOE_DAMAGE_PENALTY、敌方侧 ENEMY_AOE_DAMAGE_MULTIPLIER 同口径
      expect(PET_SUMMON_CONFIG.aoeDamageMultiplier).toBe(0.8);
      for (const call of aoeCalls) {
        expect(call[6]).toBe(Math.round(singleBase * 0.8));
      }
    });

    it('范围技能逐目标判定闪避：闪避者不落伤害，其余目标照常结算', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemies = [makeEnemy({ id: 'e1' }), makeEnemy({ id: 'e2' })];
      const state = makeStateMock(enemies, enemies[0]);
      const ctx = makeMockCtx();
      const logMock = makeLogMock();
      petStoreMock.petTakeAction.mockReturnValue(petSkillAoeDamage);
      // 第一只闪避、第二只未闪避
      vi.mocked(rollDodge).mockReturnValueOnce(true);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, logMock, ctx, makeBossMock(), petStoreMock).petTakeTurn();

      expect(ctx.enemy.takeDamage.mock.calls.map(c => c[0])).toEqual(['e2']);
      const messages = logMock.addCombatLog.mock.calls.map(c => (c[0] as { message: string }).message);
      expect(messages.filter(m => m.includes('闪避'))).toHaveLength(1);
    });

    it('范围减益技能把 attack_down 施加到全体敌人（自身/主人效果仍只施加一次）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemies = [makeEnemy({ id: 'e1' }), makeEnemy({ id: 'e2' }), makeEnemy({ id: 'e3' })];
      const state = makeStateMock(enemies, enemies[0]);
      const ctx = makeMockCtx();
      petStoreMock.petTakeAction.mockReturnValue(petSkillAoeDebuff);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock).petTakeTurn();

      for (const id of ['e1', 'e2', 'e3']) {
        const applied = state.enemyEffects.value[id]?.effects ?? [];
        expect(applied).toHaveLength(1);
        expect(applied[0].type).toBe('attack_down');
        expect(applied[0].value).toBe(20);
      }
      // 纯减益不造成伤害
      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('Boss 反击击杀宠物后，范围技能不再让已阵亡的宠物继续输出', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemies = [makeEnemy({ id: 'e1' }), makeEnemy({ id: 'e2' }), makeEnemy({ id: 'e3' })];
      const state = makeStateMock(enemies, enemies[0]);
      const ctx = makeMockCtx();
      petStoreMock.petTakeAction.mockReturnValue(petSkillAoeDamage);
      // 第一击后 Boss 反击把宠物打死
      const bossMock = {
        applyBossDefenseMechanics: vi.fn((_e: unknown, d: number) => ({ damage: d, blocked: false })),
        applyBossCounterMechanics: vi.fn(() => { petStoreMock.hasActivePet = false; }),
        checkBossRevive: vi.fn(() => false),
      } as never;

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, makeLogMock(), ctx, bossMock, petStoreMock).petTakeTurn();

      expect(ctx.enemy.takeDamage.mock.calls.map(c => c[0])).toEqual(['e1']);
    });

    it('真实条目：文案写「所有敌人 / 全体敌人」的宠物技能都已标记 aoe', async () => {
      const { getAllPetDefinitions, getPetDefinition } = await import('@/modules/combat/pets');
      const all = [...getAllPetDefinitions('warlock'), ...getAllPetDefinitions('hunter')];
      expect(all.length).toBeGreaterThan(0);
      const flagged: string[] = [];
      for (const def of all) {
        for (const skill of def.skills ?? []) {
          // 描述声明范围收益（所有敌人 / 全体敌人）却没有 aoe 标记 = 文案与实现分叉
          if (/所有敌人|全体敌人/.test(skill.description)) {
            expect(skill.aoe, `${def.name}.${skill.id} 描述声明范围但未标记 aoe`).toBe(true);
            flagged.push(skill.id);
          }
        }
      }
      expect(flagged.sort()).toEqual(['primal_ferocity', 'rain_of_fire', 'terrifying_roar']);
      // 类型标记可经实例深拷贝透传（createPetInstance 用展开复制技能）
      expect(getPetDefinition('doomguard')?.skills?.find(s => s.id === 'rain_of_fire')?.aoe).toBe(true);
    });
  });

  // -------------------- petTakeTurn --------------------

  describe('petTakeTurn：宠物回合行动', () => {
    it('宠物攻击造成伤害并写日志', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();
      const logMock = makeLogMock();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, logMock, ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 15);
      expect(logMock.addCombatLog).toHaveBeenCalled();
    });

    it('宠物天赋伤害倍率超上限时钳制（P17-008）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      // petDamageMultiplier 5.0 远超上限，钳制到 0.5 → 伤害 = floor(15 × 1.5) = 22
      const ctx = makeMockCtx({
        talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [], petDamageMultiplier: 5 },
      } as never);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      // 未钳制时为 floor(15 × 6) = 90；钳制后 22
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 22);
    });

    it('敌人闪避时不造成伤害', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();
      vi.mocked(rollDodge).mockReturnValue(true);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('buff 类技能（damageMultiplier=0）仅写日志不造成伤害', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillBuff);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
      expect(petStoreMock.petTakeAction).toHaveBeenCalled();
    });

    it('无目标时不行动', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const state = makeStateMock([], null);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('宠物未激活时不行动', async () => {
      petStoreMock.hasActivePet = false;
      petStoreMock.activePet = null;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
      expect(petStoreMock.petTakeAction).not.toHaveBeenCalled();
    });

    it('伤害被护盾完全吸收时不调用 takeDamage', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      pipeResultMock.finalDamage = 0;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('P20-021：宠物命中发 COMBAT_DEAL_DAMAGE（actorType=pet + enemyId）供特效层归因', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const emitSpy = vi.spyOn(eventBus, 'emit');

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, makeLogMock(), makeMockCtx(), makeBossMock(), petStoreMock).petTakeTurn();

      expect(emitSpy).toHaveBeenCalledWith(
        GameEvents.COMBAT_DEAL_DAMAGE,
        expect.objectContaining({
          amount: 15,
          damageType: 'magic',
          targetName: '史莱姆',
          actorType: 'pet',
          enemyId: 'e1',
          isCrit: false,
        })
      );
    });

    it('P20-021：宠物暴击时 isCrit 随 COMBAT_DEAL_DAMAGE 下发（飘字走暴击口径）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      vi.mocked(rollCritical).mockReturnValue(true);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const emitSpy = vi.spyOn(eventBus, 'emit');

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, makeLogMock(), makeMockCtx(), makeBossMock(), petStoreMock).petTakeTurn();

      expect(emitSpy).toHaveBeenCalledWith(
        GameEvents.COMBAT_DEAL_DAMAGE,
        expect.objectContaining({ actorType: 'pet', enemyId: 'e1', isCrit: true })
      );
    });

    it('P20-021 回归：宠物伤害被完全吸收时不发 COMBAT_DEAL_DAMAGE（不飘「-0」）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      pipeResultMock.finalDamage = 0;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const emitSpy = vi.spyOn(eventBus, 'emit');

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      usePetAction(state, makeLogMock(), makeMockCtx(), makeBossMock(), petStoreMock).petTakeTurn();

      const dealDamageCalls = emitSpy.mock.calls.filter(c => c[0] === GameEvents.COMBAT_DEAL_DAMAGE);
      expect(dealDamageCalls).toHaveLength(0);
    });
  });

  // -------------------- petTakeDamage / petTickTurn --------------------

  describe('petTakeDamage / petTickTurn：包装方法', () => {
    it('petTakeDamage 调用 petStore.takeDamage', async () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeDamage(10);
      expect(petStoreMock.takeDamage).toHaveBeenCalledWith(10);
    });

    it('petTickTurn 调用 petStore.tickTurn', async () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTickTurn();
      expect(petStoreMock.tickTurn).toHaveBeenCalled();
    });
  });

  // -------------------- createPetEffectContext（P0-1） --------------------

  describe('createPetEffectContext：宠物效果上下文（P0-1）', () => {
    it("ownerType 为 'pet'，携带宠物属性与生命", async () => {
      const pet = makePetInstance();
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      const effectCtx = action.createPetEffectContext(pet);

      expect(effectCtx.ownerType).toBe('pet');
      expect(effectCtx.ownerId).toBe('pet_001');
      expect(effectCtx.baseStats.physicalAttack).toBe(pet.damage);
      expect(effectCtx.baseStats.magicAttack).toBe(pet.damage);
      expect(effectCtx.currentHp).toBe(pet.hp);
      expect(effectCtx.maxHp).toBe(pet.maxHp);
    });
  });

  // -------------------- P0-1：宠物效果容器接入管线 --------------------

  describe('P0-1：宠物效果容器接入', () => {
    it('宠物攻击时将 pet.effects 作为攻击方效果容器传入伤害管线', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const { processDamagePipeline } = await import('@/modules/combat/effects');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledWith(
        expect.anything(),
        pet.effects,
        expect.anything(),
        expect.anything(),
        expect.anything(),
        // P1-1：术士宠物伤害类型为 magical（原硬编码 'physical'）
        'magical',
        expect.any(Number),
        undefined,
        undefined,
        // P21-004：站位倍率作为第 10 个入参交给管线，在护盾之前结算
        { positionMultiplier: 1 },
      );
    });

    it('petTickTurn 推进宠物效果：DOT 伤害作用于宠物', async () => {
      const pet = makePetInstance();
      pet.effects.effects.push({
        id: 'fx1', type: 'poison', remainingTurns: 2, value: 4, source: 'enemy', sourceName: '中毒',
      });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const state = makeStateMock();
      vi.mocked(state.effectRegistry.tickAll).mockReturnValue({
        expiredIds: [], dotDamage: 4, regenAmount: 0,
      });
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTickTurn();

      expect(state.effectRegistry.tickAll).toHaveBeenCalledWith(pet.effects, expect.objectContaining({ ownerType: 'pet' }));
      expect(petStoreMock.takeDamage).toHaveBeenCalledWith(4);
      expect(petStoreMock.tickTurn).toHaveBeenCalled();
    });

    it('petTickTurn 推进宠物效果：regen 恢复宠物生命', async () => {
      const pet = makePetInstance();
      pet.effects.effects.push({
        id: 'fx2', type: 'regen', remainingTurns: 2, value: 6, source: 'skill', sourceName: '恢复',
      });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const state = makeStateMock();
      vi.mocked(state.effectRegistry.tickAll).mockReturnValue({
        expiredIds: [], dotDamage: 0, regenAmount: 6,
      });
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTickTurn();

      expect(petStoreMock.heal).toHaveBeenCalledWith(6);
      expect(petStoreMock.takeDamage).not.toHaveBeenCalled();
    });
  });

  // -------------------- P0-2：技能效果落地 --------------------

  describe('P0-2：技能效果落地', () => {
    it('控制技能对敌人施加眩晕效果（写入 enemyEffects）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillStun);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      const applied = state.enemyEffects.value['e1']?.effects ?? [];
      expect(applied).toHaveLength(1);
      expect(applied[0].type).toBe('stun');
      expect(applied[0].remainingTurns).toBe(2);
      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('主人增益技能为主人施加护盾（写入 playerEffects）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillOwnerShield);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      const applied = state.playerEffects.value.effects;
      expect(applied).toHaveLength(1);
      expect(applied[0].type).toBe('shield');
      expect(applied[0].value).toBe(25);
    });

    it('自身增益技能为宠物施加防御提升（写入 pet.effects）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillSelfBuff);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      const applied = pet.effects.effects;
      expect(applied).toHaveLength(1);
      expect(applied[0].type).toBe('defense_up');
      expect(applied[0].value).toBe(30);
    });

    it('伤害+控制技能同时造成伤害并施加效果', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillCharge);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).toHaveBeenCalled();
      const applied = state.enemyEffects.value['e1']?.effects ?? [];
      expect(applied).toHaveLength(1);
      expect(applied[0].type).toBe('stun');
      expect(applied[0].remainingTurns).toBe(1);
    });

    it('驱散技能移除敌方 1 个增益并为自身施加回复', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillDevour);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      // Arrange：敌方带 1 个增益（attack_up）
      state.enemyEffects.value['e1'] = {
        effects: [{ id: 'fx_buff', type: 'attack_up', remainingTurns: 3, value: 10, source: 'skill', sourceName: '强化' }],
      };
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      // 敌方增益被驱散
      expect(state.enemyEffects.value['e1'].effects).toHaveLength(0);
      // 自身获得 regen
      expect(pet.effects.effects).toHaveLength(1);
      expect(pet.effects.effects[0].type).toBe('regen');
    });
  });

  // -------------------- P1-1：宠物属性与职业强关联 --------------------

  describe('P1-1：宠物属性与职业强关联', () => {
    it("猎人宠物伤害类型为 'physical'", async () => {
      const pet = makePetInstance({ owner: 'hunter' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const { processDamagePipeline } = await import('@/modules/combat/effects');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledWith(
        expect.anything(),
        pet.effects,
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'physical',
        expect.any(Number),
        undefined,
        undefined,
        // P21-004：站位倍率作为第 10 个入参交给管线，在护盾之前结算
        { positionMultiplier: 1 },
      );
    });

    it('术士宠物攻击力继承主人魔法攻击（20%）', async () => {
      const pet = makePetInstance(); // owner=warlock，damage=15，firebolt 倍率 1.0
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx(); // magicAttack=15 → 继承 floor(15×0.2)=3

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const { processDamagePipeline } = await import('@/modules/combat/effects');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        Math.floor((pet.damage + 3) * 1.0),
        undefined,
        undefined,
        // P21-004：站位倍率作为第 10 个入参交给管线，在护盾之前结算
        { positionMultiplier: 1 },
      );
    });

    it('猎人宠物攻击力继承主人物理攻击（20%）', async () => {
      const pet = makePetInstance({ owner: 'hunter', damage: 15 });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx(); // physicalAttack=20 → 继承 floor(20×0.2)=4

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const { processDamagePipeline } = await import('@/modules/combat/effects');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        Math.floor((15 + 4) * 1.0),
        undefined,
        undefined,
        // P21-004：站位倍率作为第 10 个入参交给管线，在护盾之前结算
        { positionMultiplier: 1 },
      );
    });

    it('天赋 petDamageMultiplier 对宠物伤害生效（hunter_beast/warlock_demon 分支）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx({
        talent: {
          damageMultiplier: 0.5, // 全局聚合不应再作用于宠物
          petDamageMultiplier: 0.1,
          damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [],
        },
      } as never);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      // 管线 finalDamage=15，仅乘宠物分支倍率 1.1（忽略全局 0.5）
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', Math.floor(15 * 1.1));
    });

    it('宠物暴击率来源：术士受智力影响（int=10 → 5%）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(rollCritical).toHaveBeenCalledWith(0.05);
    });

    it('宠物暴击率来源：猎人受敏捷影响（dex=20 → 10%）', async () => {
      const pet = makePetInstance({ owner: 'hunter' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();
      (ctx.character.effectiveStats as { dex: number }).dex = 20;

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(rollCritical).toHaveBeenCalledWith(0.1);
    });

    it('暴击时伤害 ×1.5 且日志标记 isCrit', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();
      vi.mocked(rollCritical).mockReturnValue(true);
      const logMock = makeLogMock();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, logMock, ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      // 管线 finalDamage=15 → 暴击 floor(15×1.5)=22
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 22);
      expect(logMock.addCombatLog).toHaveBeenCalledWith(
        expect.objectContaining({ isCrit: true, damage: 22 }),
      );
    });

    /**
     * P19-013：宠物暴击改走 critCalc.resolveCritMultiplier 共享通道，
     * 吃到主人侧 crit_damage_multiplier 词条（原实现硬取 CRIT_DAMAGE_MULTIPLIER 常量）。
     */
    it('P19-013：暴击倍率吃主人侧暴伤词条，并按目标 id 取词条', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();
      vi.mocked(rollCritical).mockReturnValue(true);
      const ownerStatModifiers = vi.fn(() => [{ stat: 'crit_damage_multiplier', value: 0.5 }]);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock, ownerStatModifiers);
      action.petTakeTurn();

      expect(ownerStatModifiers).toHaveBeenCalledWith('e1');
      // 管线 15 → floor(15×1) = 15 → ×（1.5×1.5=2.25）→ floor(33.75) = 33
      // 原实现取常量 1.5 只会得到 22
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 33);
    });

    it('P19-013：暴伤词条来自天赋 statModifiers（未注入 ownerStatModifiers 时仍生效）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx({
        talent: {
          damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [],
          unlockedPets: [], statModifiers: [{ stat: 'crit_damage_multiplier', value: 1 }],
        },
      } as never);
      vi.mocked(rollCritical).mockReturnValue(true);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      // 1.5 × (1 + 1) = 3 → floor(15 × 3) = 45
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 45);
    });

    /**
     * P19-013：取整口径对齐玩家侧「先合区取整 → 乘暴击 → 再取整」。
     * 管线 10.9：原单次 floor(10.9×1.5)=16，现 floor(floor(10.9)×1.5)=15。
     */
    it('P19-013：暴击前先对合区结果取整，与玩家侧口径一致', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();
      pipeResultMock.finalDamage = 10.9;
      vi.mocked(rollCritical).mockReturnValue(true);

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 15);
    });

    it('非伤害技能不进行暴击判定', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.petTakeAction.mockReturnValue(petSkillBuff);
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(rollCritical).not.toHaveBeenCalled();
    });
  });

  // -------------------- summon --------------------

  describe('summon：召唤宠物（资源消耗闭环）', () => {
    it('资源足够且已解锁时召唤成功并消耗灵魂碎片', async () => {
      const state = makeStateMock();
      const soulShardSys = state.resourceSystems.value[0];
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      const result = action.summon('imp' as WarlockPetType);

      expect(result.success).toBe(true);
      expect(petStoreMock.summon).toHaveBeenCalled();
      expect(soulShardSys.consume).toHaveBeenCalled();
    });

    it('资源不足时召唤失败', async () => {
      const state = makeStateMock();
      const soulShardSys = state.resourceSystems.value[0];
      (soulShardSys.hasEnough as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (soulShardSys.consume as ReturnType<typeof vi.fn>).mockReturnValue(false);
      petStoreMock.canSummon.mockReturnValue({ canSummon: false, reason: '灵魂碎片不足' });
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      const result = action.summon('doomguard' as WarlockPetType);

      expect(result.success).toBe(false);
      expect(petStoreMock.summon).not.toHaveBeenCalled();
    });

    it('灵魂碎片系统未初始化时召唤失败', async () => {
      const state = makeStateMock();
      state.resourceSystems.value = [];
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      const result = action.summon('imp' as WarlockPetType);

      expect(result.success).toBe(false);
      expect(result.message).toContain('灵魂碎片系统');
    });
  });

  // -------------------- dismiss --------------------

  describe('dismiss：解散宠物', () => {
    it('有激活宠物时解散成功', async () => {
      petStoreMock.activePet = makePetInstance();
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      const result = action.dismiss();

      expect(result.success).toBe(true);
      expect(petStoreMock.dismiss).toHaveBeenCalled();
    });

    it('无激活宠物时解散失败', async () => {
      petStoreMock.activePet = null;
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      const result = action.dismiss();

      expect(result.success).toBe(false);
    });
  });

  // -------------------- selectPetTarget --------------------

  describe('selectPetTarget：P0-4 AI 目标选择', () => {
    it('aggressive：选择生命最低的敌人', async () => {
      const pet = makePetInstance({ aiBehavior: 'aggressive' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const weak = makeEnemy({ id: 'e_weak', hp: 20 });
      const strong = makeEnemy({ id: 'e_strong', hp: 80 });
      const state = makeStateMock([strong, weak], strong);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e_weak');
    });

    it('caster：选择生命最高的敌人', async () => {
      const pet = makePetInstance({ aiBehavior: 'caster' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const weak = makeEnemy({ id: 'e_weak', hp: 20 });
      const strong = makeEnemy({ id: 'e_strong', hp: 80 });
      const state = makeStateMock([weak, strong], null);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e_strong');
    });

    it('defensive：优先攻击最近攻击主人的敌人', async () => {
      const pet = makePetInstance({ aiBehavior: 'defensive' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });
      const state = makeStateMock([e1, e2], e1);
      // Arrange：e2 最近对玩家造成过伤害
      state.combatLogs.value = [
        { actorType: 'enemy', actorId: 'e2', targetType: 'player', damage: 10 },
      ] as never;
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e2');
    });

    it('controller：优先选择敌方施法者（magical）', async () => {
      const pet = makePetInstance({ aiBehavior: 'controller' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const melee = makeEnemy({ id: 'e_melee', attackType: 'physical' });
      const mage = makeEnemy({ id: 'e_mage', attackType: 'magical' });
      const state = makeStateMock([melee, mage], melee);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e_mage');
    });

    it('support：优先选择敌方施法者', async () => {
      const pet = makePetInstance({ aiBehavior: 'support' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      const melee = makeEnemy({ id: 'e_melee', attackType: 'physical' });
      const mage = makeEnemy({ id: 'e_mage', attackType: 'magical' });
      const state = makeStateMock([melee, mage], melee);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e_mage');
    });

    it('策略无匹配目标时回退玩家当前目标', async () => {
      const pet = makePetInstance({ aiBehavior: 'controller' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      // 无施法者敌人 → 回退 currentTarget
      const melee1 = makeEnemy({ id: 'e1', attackType: 'physical' });
      const melee2 = makeEnemy({ id: 'e2', attackType: 'physical' });
      const state = makeStateMock([melee1, melee2], melee2);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e2');
    });

    it('无存活敌人时返回 null', async () => {
      const state = makeStateMock([], null);
      const ctx = makeMockCtx();
      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      const selected = action.selectPetTarget();

      expect(selected).toBeNull();
    });
  });

  // -------------------- P3-1：指令与姿态 --------------------

  describe('P3-1：指令与姿态', () => {
    it('指令目标优先于 AI 策略（持续集火指定敌人）', async () => {
      const pet = makePetInstance({ aiBehavior: 'aggressive' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.commandTarget = 'e_strong';
      const weak = makeEnemy({ id: 'e_weak', hp: 20 });
      const strong = makeEnemy({ id: 'e_strong', hp: 80 });
      const state = makeStateMock([weak, strong], weak);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      // aggressive 策略本应选 e_weak，指令目标覆盖为 e_strong
      expect(action.selectPetTarget()?.id).toBe('e_strong');
    });

    it('防御姿态强制护卫策略（优先攻击最近攻击主人的敌人）', async () => {
      const pet = makePetInstance({ aiBehavior: 'aggressive' });
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.stance = 'defensive';
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });
      const state = makeStateMock([e1, e2], e1);
      state.combatLogs.value = [
        { actorType: 'enemy', actorId: 'e2', targetType: 'player', damage: 10 },
      ] as never;
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);

      expect(action.selectPetTarget()?.id).toBe('e2');
    });

    it('被动姿态无指令时待命（不选技能不攻击）', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.stance = 'passive';
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(petStoreMock.petTakeAction).not.toHaveBeenCalled();
      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('被动姿态带指令目标时正常行动', async () => {
      const pet = makePetInstance();
      petStoreMock.hasActivePet = true;
      petStoreMock.activePet = pet;
      petStoreMock.stance = 'passive';
      petStoreMock.commandTarget = 'e1';
      const enemy = makeEnemy();
      const state = makeStateMock([enemy], enemy);
      const ctx = makeMockCtx();

      const { usePetAction } = await import('@/modules/combat/composables/usePetAction');
      const action = usePetAction(state, makeLogMock(), ctx, makeBossMock(), petStoreMock);
      action.petTakeTurn();

      expect(petStoreMock.petTakeAction).toHaveBeenCalled();
    });
  });
});
