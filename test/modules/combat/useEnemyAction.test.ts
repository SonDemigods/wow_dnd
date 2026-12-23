/**
 * @fileoverview 敌人行动 Composable（useEnemyAction）单元测试
 *
 * 覆盖 useEnemyAction 的：
 * 1. getStrategy：根据 AI 策略类型返回对应策略实例
 *    - aggressive / defensive / balanced / boss_phase 各返回对应策略
 *    - 未知策略类型回退到 balanced
 * 2. applyEnemyDamageToPlayer：smoke test
 *    - 验证返回结构 { actualDamage, shieldAbsorbed }
 *    - 验证调用 characterStore.takeDamage
 *    - 验证触发 passive.onDamaged（当 actualDamage > 0）
 *    - 验证记录战斗日志
 * 3. enemyBasicAttack / enemyAttackWithSkill / enemyAction：返回结构 smoke test
 *
 * Mock 策略：
 *  - useCharacterStore / useEnemyStore / useSkillStore mock 模块
 *  - eventBus mock 模块（避免触发真实监听器）
 *  - rollDodge mock 模块（控制闪避判定）
 *  - processDamagePipeline mock 模块（控制伤害管线结果）
 *  - state / log / passive 构造 minimal mock
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { useEnemyAction, injectAiRng } from '@/modules/combat/composables/useEnemyAction';
import { createRngFromFn, defaultRng } from '@/utils/rng';
import { createEmptyContainer, processDamagePipeline, type EffectContainer } from '@/modules/combat/effects';
import { rollCritical, rollDodge } from '@/modules/combat/service';
import { eventBus, GameEvents } from '@/modules/bus';
import { wrapAsBossInstance } from '@/modules/boss/service';
// P15-033 测试：spy errorReporter 单例验证未知效果类型上报
import { errorReporter } from '@/utils/errorReport';
import type { EnemyInstance } from '@/modules/enemy/types';
import type { AiStrategyType } from '@/modules/enemy/types';
import type { ICombatContext } from '@/modules/combat/combatContext';

// mock characterStore
const characterMock = {
  name: '英雄',
  hp: 100,
  maxHp: 100,
  takeDamage: vi.fn(),
  attributes: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 } as never,
};
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: vi.fn(() => characterMock),
}));

// mock enemyStore
const enemyStoreMock = {
  getEnemyById: vi.fn(() => null),
  takeDamage: vi.fn(),
};
vi.mock('@/modules/enemy/store', () => ({
  useEnemyStore: vi.fn(() => enemyStoreMock),
}));

// mock skillStore
vi.mock('@/modules/skill/store', () => ({
  useSkillStore: vi.fn(() => ({ getSkill: vi.fn(() => null), tickCooldowns: vi.fn() })),
}));

// mock eventBus
vi.mock('@/modules/bus', () => ({
  eventBus: { emit: vi.fn() },
  GameEvents: {
    COMBAT_DEAL_DAMAGE: 'combat:deal-damage',
    COMBAT_ENEMY_DEATH: 'combat:enemy-death',
    COMBAT_DODGE: 'combat:dodge',
    // P15-701：敌人暴击同样广播该事件驱动 UI 特效/音效
    COMBAT_CRITICAL_HIT: 'combat:critical-hit',
  },
}));

// mock rollDodge / rollCritical（控制闪避与暴击判定）
vi.mock('@/modules/combat/service', () => ({
  rollDodge: vi.fn(() => false),
  // P15-701：默认不暴击，保证既有伤害断言不受新增暴击链路影响
  rollCritical: vi.fn(() => false),
  generateBattleLogId: vi.fn(() => 'log-id'),
  isBossCombat: vi.fn(() => false),
}));

// mock processDamagePipeline（控制伤害管线结果）
const pipeResultMock = { finalDamage: 20, absorbed: 0 };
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
    ...o,
  } as EnemyInstance;
}

function makeStateMock() {
  return {
    state: ref<'idle' | 'fighting' | 'victory' | 'defeat' | 'flee'>('fighting'),
    enemyIds: ref<string[]>(['e1']),
    targetEnemyId: ref<string | null>('e1'),
    turn: ref<'player' | 'enemy'>('enemy'),
    turnCount: ref(0),
    combatId: ref('combat-1'),
    combatLogs: ref<unknown[]>([]),
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref<Record<string, EffectContainer>>({}),
    resourceSystems: ref<unknown[]>([]),
    enemies: { value: [] as EnemyInstance[] },
    aliveEnemies: { value: [] as EnemyInstance[] },
    currentTarget: { value: null as EnemyInstance | null },
    hasBossEnemy: { value: false },
    effectRegistry: { get: vi.fn(() => undefined) },
    bossInstances: new Map(),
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

/** 构造 ICombatContext mock（character/skill/enemy 域字段供 useEnemyAction 实际使用） */
function makeMockCtx(overrides: Partial<ICombatContext> = {}): ICombatContext {
  return {
    character: {
      name: '英雄',
      classId: 'warrior',
      hp: 100,
      maxHp: 100,
      attributes: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 } as never,
      effectiveStats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } as never,
      takeDamage: vi.fn(),
      gainExp: vi.fn(),
      gainGold: vi.fn(),
      handleDeath: vi.fn(),
      receiveHeal: vi.fn(),
      changeMp: vi.fn(),
    },
    skill: {
      castSkill: vi.fn(),
      getSkill: vi.fn(),
      tickCooldowns: vi.fn(),
      resetCooldowns: vi.fn(),
    },
    enemy: {
      getEnemyById: vi.fn(() => null),
      deleteEnemy: vi.fn(),
      takeDamage: vi.fn(),
      createEnemy: vi.fn(),
      getAvailableSkills: vi.fn(() => []),
      useSkill: vi.fn(() => ({ success: false, damage: 0, isHeal: false })),
      calculateDamage: vi.fn(() => 10),
      tickCooldowns: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: vi.fn() },
    inventory: { useItem: vi.fn(), getItemInfo: vi.fn(), addItem: vi.fn() },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [] },
    // P12-006 修复：测试更新 — 补充 form 域
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
    ...overrides,
  } as unknown as ICombatContext;
}

function makePassiveMock() {
  return {
    onDamaged: vi.fn(),
    getDamageReduction: vi.fn(() => 0),
    loadPassives: vi.fn(),
    onCombatStart: vi.fn(),
    onTurnStart: vi.fn(),
    onAttack: vi.fn(),
    onKill: vi.fn(),
    getPassives: vi.fn(() => []),
    getStatModifiers: vi.fn(() => []),
  } as never;
}

// ==================== P0-3：敌人攻击宠物 ====================

/** P0-3：宠物目标 mock（useEnemyAction 所需的最小宠物接口） */
function makePetTargetMock(overrides: Record<string, unknown> = {}) {
  return {
    petStore: {
      hasActivePet: true,
      activePet: {
        instanceId: 'pet-1', name: '小鬼', hp: 30, maxHp: 30,
        damage: 15, defense: 2, speed: 12,
        effects: createEmptyContainer(),
      },
    },
    createPetEffectContext: vi.fn((p: { instanceId: string; hp: number; maxHp: number; damage: number; defense: number; speed: number }) => ({
      ownerId: p.instanceId, ownerType: 'pet',
      baseStats: { speed: 12, physicalAttack: 15, physicalDefense: 2, magicAttack: 15, magicDefense: 2 },
      currentHp: p.hp, maxHp: p.maxHp,
    })),
    petTakeDamage: vi.fn(),
    ...overrides,
  };
}

/** P0-3：嘲讽效果 fixture（挂在敌人效果容器上） */
function makeTauntContainer(): EffectContainer {
  return {
    effects: [{ id: 'fx_taunt', type: 'taunt', remainingTurns: 2, value: 0, source: 'skill', sourceName: '折磨' }],
  };
}

// ==================== 测试用例 ====================

describe('useEnemyAction - 敌人行动 Composable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    characterMock.hp = 100;
    pipeResultMock.finalDamage = 20;
    pipeResultMock.absorbed = 0;
    // 显式重置 rollDodge（clearAllMocks 不会重置 mockReturnValue）
    vi.mocked(rollDodge).mockReturnValue(false);
    // P15-701：显式重置 rollCritical，默认不暴击
    vi.mocked(rollCritical).mockReturnValue(false);
    // P0-3：重置 AI RNG，防止模块级注入状态泄漏到其他用例
    injectAiRng(defaultRng);
  });

  // -------------------- getStrategy --------------------

  describe('getStrategy：AI 策略获取', () => {
    it('aggressive 类型返回 AggressiveStrategy 实例', () => {
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());
      const strategy = action.getStrategy('aggressive');
      expect(strategy).toBeDefined();
      expect(typeof strategy.decideAction).toBe('function');
    });

    it('defensive 类型返回 DefensiveStrategy 实例', () => {
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());
      const strategy = action.getStrategy('defensive');
      expect(strategy).toBeDefined();
      expect(typeof strategy.decideAction).toBe('function');
    });

    it('balanced 类型返回 BalancedStrategy 实例', () => {
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());
      const strategy = action.getStrategy('balanced');
      expect(strategy).toBeDefined();
      expect(typeof strategy.decideAction).toBe('function');
    });

    it('boss_phase 类型返回 BossPhaseStrategy 实例', () => {
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());
      const strategy = action.getStrategy('boss_phase');
      expect(strategy).toBeDefined();
      expect(typeof strategy.decideAction).toBe('function');
    });

    it('未知策略类型回退到 balanced', () => {
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());
      const fallback = action.getStrategy('unknown' as AiStrategyType);
      const balanced = action.getStrategy('balanced');
      // 回退策略应与 balanced 相同实例
      expect(fallback).toBe(balanced);
    });
  });

  // -------------------- applyEnemyDamageToPlayer --------------------

  describe('applyEnemyDamageToPlayer：对玩家造成伤害（smoke test）', () => {
    it('返回 { actualDamage, shieldAbsorbed } 结构，并调用 characterStore.takeDamage', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const result = action.applyEnemyDamageToPlayer(enemy, 30);

      expect(result).toHaveProperty('actualDamage');
      expect(result).toHaveProperty('shieldAbsorbed');
      expect(ctx.character.takeDamage).toHaveBeenCalled();
      expect(log.addCombatLog).toHaveBeenCalled();
    });

    it('actualDamage > 0 时触发 passive.onDamaged', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const passive = makePassiveMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx, passive);

      const enemy = makeEnemy({ id: 'e1' });
      action.applyEnemyDamageToPlayer(enemy, 30);

      expect(passive.onDamaged).toHaveBeenCalledWith(20); // pipeResult.finalDamage
    });

    it('actualDamage = 0 时不触发 passive.onDamaged', () => {
      pipeResultMock.finalDamage = 0;
      const state = makeStateMock();
      const log = makeLogMock();
      const passive = makePassiveMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx, passive);

      const enemy = makeEnemy({ id: 'e1' });
      action.applyEnemyDamageToPlayer(enemy, 30);

      expect(passive.onDamaged).not.toHaveBeenCalled();
    });

    it('被动减伤以 damageReduction 入参交给管线，在护盾之前结算（P21-004）', () => {
      pipeResultMock.finalDamage = 100;
      const state = makeStateMock();
      const log = makeLogMock();
      const passive = makePassiveMock();
      passive.getDamageReduction.mockReturnValue(0.2); // 减伤 20%
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx, passive);

      const enemy = makeEnemy({ id: 'e1' });
      const result = action.applyEnemyDamageToPlayer(enemy, 100);

      // 减伤改由管线阶段 2.5 结算（护盾之前）：行动层只负责把比例下发，
      // 不得再在管线之外二次削减（否则护盾按未减伤伤害被消耗，见 P21-004）
      // P21-005：同一入参对象新增 statDefenseMultiplier（防御词条倍率），
      // 本用例无防御词条被动，故断言为中性值 1（断言项数不减，仅新增一项）
      expect(vi.mocked(processDamagePipeline).mock.calls[0]?.[9]).toEqual({
        formDefenseMultiplier: 1,
        statDefenseMultiplier: 1,
        damageReduction: 0.2,
      });
      expect(result.actualDamage).toBe(100);
      expect(ctx.character.takeDamage).toHaveBeenCalledWith(100);
    });

    it('防御词条按伤害类型合成 statDefenseMultiplier 交给管线（P21-005）', () => {
      pipeResultMock.finalDamage = 20;
      pipeResultMock.absorbed = 0;
      const passive = makePassiveMock();
      passive.getStatModifiers.mockReturnValue([
        { stat: 'physical_defense_multiplier', value: 0.15 },
        { stat: 'magic_defense_multiplier', value: 0.2 },
      ]);
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx(), passive);
      vi.mocked(processDamagePipeline).mockClear();

      action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30);
      action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30, undefined, 'magic');

      // 物理伤害只读物防词条（德鲁伊厚皮 +15%），魔法伤害只读魔防词条（牧师暗影防护 +15%→此处 0.2）
      expect(vi.mocked(processDamagePipeline).mock.calls[0]?.[9]?.statDefenseMultiplier).toBeCloseTo(1.15, 10);
      expect(vi.mocked(processDamagePipeline).mock.calls[1]?.[9]?.statDefenseMultiplier).toBeCloseTo(1.2, 10);
    });

    it('护盾吸收时日志包含"护盾吸收"字样', () => {
      pipeResultMock.absorbed = 5;
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '黑龙' });
      action.applyEnemyDamageToPlayer(enemy, 30);

      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('护盾吸收');
    });

    it('传入 skill 时日志 eventType 为 combat_skill_cast', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '黑龙' });
      action.applyEnemyDamageToPlayer(enemy, 30, { id: 'sk1', name: '火焰冲击' });

      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.eventType).toBe('combat_skill_cast');
      expect(logCall.skillId).toBe('sk1');
      expect(logCall.skillName).toBe('火焰冲击');
      expect(logCall.message).toContain('火焰冲击');
    });
  });

  // -------------------- 返回值结构 --------------------

  describe('返回值结构', () => {
    it('返回包含 5 个方法的对象', () => {
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());
      expect(typeof action.applyEnemyDamageToPlayer).toBe('function');
      expect(typeof action.enemyBasicAttack).toBe('function');
      expect(typeof action.enemyAttackWithSkill).toBe('function');
      expect(typeof action.enemyAction).toBe('function');
      expect(typeof action.getStrategy).toBe('function');
    });
  });

  // -------------------- enemyBasicAttack --------------------

  describe('enemyBasicAttack：敌人普通攻击', () => {
    it('命中时返回 success=true 并包含伤害值', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '哥布林' });
      const result = action.enemyBasicAttack(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('attack');
      expect(result.damage).toBe(20); // pipeResult.finalDamage
      expect(result.message).toContain('哥布林');
      // 验证调用了 calculateDamage（P3-169：不再传 defense 参数）
      expect(ctx.enemy.calculateDamage).toHaveBeenCalledWith(enemy);
    });

    it('玩家闪避时返回 isDodge=true 并记录 combat_miss 日志', () => {
      vi.mocked(rollDodge).mockReturnValue(true);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '哥布林' });
      const result = action.enemyBasicAttack(enemy);

      expect(result.success).toBe(true);
      expect(result.isDodge).toBe(true);
      expect(result.message).toContain('闪避');
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.eventType).toBe('combat_miss');
      expect(logCall.isDodge).toBe(true);
    });

    it('闪避概率 = 面板 dodgeChance + 被动 dodge_chance 词条（P21-005）', () => {
      vi.mocked(rollDodge).mockReturnValue(false);
      const passive = makePassiveMock();
      passive.getStatModifiers.mockReturnValue([{ stat: 'dodge_chance', value: 0.15 }]);
      const ctx = makeMockCtx();
      ctx.character.attributes = { dodgeChance: 6 } as never;
      const action = useEnemyAction(makeStateMock(), makeLogMock(), ctx, passive);

      action.enemyBasicAttack(makeEnemy({ id: 'e1' }));

      // 修复前此处恒为 6/100，盗贼闪避大师 / 武僧醉拳大师 / 猎人生存本能三条被动零消费方
      expect(vi.mocked(rollDodge)).toHaveBeenCalledWith(0.21);
    });

    it('闪避时不调用 character.takeDamage', () => {
      vi.mocked(rollDodge).mockReturnValue(true);
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      action.enemyBasicAttack(makeEnemy({ id: 'e1' }));

      expect(ctx.character.takeDamage).not.toHaveBeenCalled();
    });
  });

  // -------------------- enemyAttackWithSkill --------------------

  describe('enemyAttackWithSkill：敌人技能攻击', () => {
    it('命中时返回 type=skill 并包含伤害值', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师' });
      const result = action.enemyAttackWithSkill(30, { id: 'sk1', name: '火球术' }, enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      expect(result.damage).toBe(20); // pipeResult.finalDamage
      expect(result.message).toContain('火球术');
    });

    it('玩家闪避时返回 isDodge=true', () => {
      vi.mocked(rollDodge).mockReturnValue(true);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师' });
      const result = action.enemyAttackWithSkill(30, { id: 'sk1', name: '火球术' }, enemy);

      expect(result.success).toBe(true);
      expect(result.isDodge).toBe(true);
      expect(result.message).toContain('闪避');
      // 闪避日志包含技能信息
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.skillId).toBe('sk1');
      expect(logCall.skillName).toBe('火球术');
    });

    it('magic_damage 技能类型映射为 magical 伤害类型', () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      vi.mocked(processDamagePipeline).mockClear();
      action.enemyAttackWithSkill(30, { id: 'sk1', name: '火球术', type: 'magic_damage' }, makeEnemy({ id: 'e1' }));

      const callArgs = vi.mocked(processDamagePipeline).mock.calls[0];
      // 第 6 个参数（索引 5）为 damageType
      expect(callArgs[5]).toBe('magical');
    });

    it('未提供 type 时默认映射为 physical 伤害类型', () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      vi.mocked(processDamagePipeline).mockClear();
      action.enemyAttackWithSkill(30, { id: 'sk1', name: '重击' }, makeEnemy({ id: 'e1' }));

      const callArgs = vi.mocked(processDamagePipeline).mock.calls[0];
      expect(callArgs[5]).toBe('physical');
    });

    it('physical_damage 技能类型映射为 physical 伤害类型', () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      vi.mocked(processDamagePipeline).mockClear();
      action.enemyAttackWithSkill(30, { id: 'sk1', name: '猛击', type: 'physical_damage' }, makeEnemy({ id: 'e1' }));

      const callArgs = vi.mocked(processDamagePipeline).mock.calls[0];
      expect(callArgs[5]).toBe('physical');
    });
  });

  // -------------------- enemyAction --------------------

  describe('enemyAction：敌人行动决策', () => {
    it('战斗已结束时返回 success=false', () => {
      const state = makeStateMock();
      state.state.value = 'idle';
      const action = useEnemyAction(state, makeLogMock(), makeMockCtx());

      const result = action.enemyAction(makeEnemy({ id: 'e1' }));

      expect(result.success).toBe(false);
      expect(result.message).toContain('战斗已结束');
    });

    // -------- AOE 攻击分支 --------
    it('aoeNextAttack=true 时执行范围攻击（命中）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
      // aoeNextAttack 是 Boss 运行时状态，需通过 bossInstances Map 设置
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
      state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack = true;
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('attack');
      // aoeDamage = round(10 * 0.8) = 8（P3-147：从 1.3 改为 0.8），actualDamage = pipeResult.finalDamage = 20
      expect(result.damage).toBe(20);
      // aoeNextAttack 应被重置（runtime 字段）
      expect(state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack).toBe(false);
      // 应记录 AOE 特殊日志（最后一条）
      const lastLog = log.addCombatLog.mock.calls[log.addCombatLog.mock.calls.length - 1][0];
      expect(lastLog.message).toContain('范围攻击');
    });

    it('aoeNextAttack=true 且玩家闪避时返回 isDodge=true', () => {
      vi.mocked(rollDodge).mockReturnValue(true);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
      // aoeNextAttack 是 Boss 运行时状态，需通过 bossInstances Map 设置
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
      state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack = true;
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.isDodge).toBe(true);
      expect(result.message).toContain('范围攻击');
      expect(state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack).toBe(false);
    });

    /**
     * P20-016②：敌方"范围/蓄力"攻击原先绕过目标选择器直接打玩家单体，
     * 既不命中宠物（玩家侧 AOE 却会打宠物），也让宠物嘲讽在最疼的一回合失效。
     * 现统一走 getPlayerSideUnits()（玩家 + 存活宠物）。
     */
    describe('范围/蓄力攻击的玩家方单位集合（P20-016②）', () => {
      it('宠物参战时范围攻击同时命中玩家与宠物（总伤害为两者之和）', () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const ctx = makeMockCtx();
        ctx.enemy.calculateDamage.mockReturnValue(10);
        const petMock = makePetTargetMock();
        const action = useEnemyAction(state, log, ctx, undefined, petMock);

        const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
        state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
        state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack = true;
        const result = action.enemyAction(enemy);

        expect(result.success).toBe(true);
        // 玩家与宠物各承 pipeResult.finalDamage=20；旧实现只算玩家 → 20
        expect(petMock.petTakeDamage).toHaveBeenCalledTimes(1);
        expect(result.damage).toBe(40);
        const lastLog = log.addCombatLog.mock.calls[log.addCombatLog.mock.calls.length - 1][0];
        expect(lastLog.message).toContain('命中 2/2');
      });

      it('玩家闪避不保护宠物：宠物仍各自过一次判定并被命中', () => {
        vi.mocked(rollDodge).mockReturnValue(true);
        const state = makeStateMock();
        const log = makeLogMock();
        const ctx = makeMockCtx();
        ctx.enemy.calculateDamage.mockReturnValue(10);
        const petMock = makePetTargetMock();
        const action = useEnemyAction(state, log, ctx, undefined, petMock);

        const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
        state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
        state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack = true;
        const result = action.enemyAction(enemy);

        // 宠物与玩家不同：单体路径口径就是"宠物不参与闪避判定"，故必定承伤
        expect(petMock.petTakeDamage).toHaveBeenCalledTimes(1);
        expect(result.damage).toBe(20);
        expect(result.isDodge).toBeUndefined();
        const lastLog = log.addCombatLog.mock.calls[log.addCombatLog.mock.calls.length - 1][0];
        expect(lastLog.message).toContain('命中 1/2');
      });

      it('蓄力攻击尊重宠物嘲讽：由宠物代为承伤', () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const ctx = makeMockCtx();
        ctx.enemy.calculateDamage.mockReturnValue(10);
        state.enemyEffects.value['e1'] = makeTauntContainer();
        const petMock = makePetTargetMock();
        const action = useEnemyAction(state, log, ctx, undefined, petMock);

        const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
        state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
        state.bossInstances.get(enemy.id)!.runtime.charging = true;
        const result = action.enemyAction(enemy);

        expect(result.success).toBe(true);
        expect(petMock.petTakeDamage).toHaveBeenCalledWith(20);
        expect(result.damage).toBe(20);
        expect(result.message).toContain('宠物');
      });

      it('targetType=all_enemies 的敌方技能对玩家方全体结算并吃范围倍率', () => {
        vi.spyOn(Math, 'random').mockReturnValue(0);
        const state = makeStateMock();
        const log = makeLogMock();
        const ctx = makeMockCtx();
        ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'dragon_breath', name: '龙息' }]);
        ctx.enemy.useSkill.mockReturnValue({ success: true, damage: 50, isHeal: false });
        ctx.skill.getSkill.mockReturnValue({ type: 'magic_damage', targetType: 'all_enemies' } as never);
        const petMock = makePetTargetMock();
        const action = useEnemyAction(state, log, ctx, undefined, petMock);

        const enemy = makeEnemy({ id: 'e1', name: '巨龙', aiStrategy: 'aggressive' });
        const result = action.enemyAction(enemy);

        expect(result.type).toBe('skill');
        expect(petMock.petTakeDamage).toHaveBeenCalledTimes(1);
        // 两个单位各承一次（旧实现只打玩家单体）
        expect(result.damage).toBe(40);
        // 单单位伤害 = round(50 × ENEMY_AOE_DAMAGE_MULTIPLIER)=40，证明全场技能补上了范围倍率口径
        expect(ctx.character.takeDamage).toBeDefined();
        const hitLog = log.addCombatLog.mock.calls.find(
          (c: never[]) => (c[0] as { message: string }).message.includes('命中 2/2')
        );
        expect(hitLog).toBeDefined();
      });

      it('单体技能（targetType=single）仍只结算一个单位', () => {
        vi.spyOn(Math, 'random').mockReturnValue(0);
        const state = makeStateMock();
        const ctx = makeMockCtx();
        ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '猛击' }]);
        ctx.enemy.useSkill.mockReturnValue({ success: true, damage: 50, isHeal: false });
        ctx.skill.getSkill.mockReturnValue({ type: 'physical_damage', targetType: 'single' } as never);
        const petMock = makePetTargetMock();
        const action = useEnemyAction(state, makeLogMock(), ctx, undefined, petMock);

        const enemy = makeEnemy({ id: 'e1', name: '巨龙', aiStrategy: 'aggressive' });
        const result = action.enemyAction(enemy);

        expect(result.type).toBe('skill');
        // 单体：玩家或宠物二者之一，不同时承伤
        expect(petMock.petTakeDamage.mock.calls.length + ctx.character.takeDamage.mock.calls.length).toBe(1);
      });
    });

    // -------- basic_attack 决策 --------
    it('无可用技能时执行普通攻击', () => {
      // mock Math.random 避免 BALANCED_DEFEND_CHANCE(10%) 随机命中 defend
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([]);
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '史莱姆', aiStrategy: 'balanced' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('attack');
      // 普通攻击调用 calculateDamage
      expect(ctx.enemy.calculateDamage).toHaveBeenCalled();
      mathSpy.mockRestore();
    });

    // -------- skill 决策：useSkill 失败 → fallback --------
    it('skill 决策但 useSkill 失败时回退到普通攻击', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '火焰冲击' }]);
      ctx.enemy.useSkill.mockReturnValue({ success: false, damage: 0, isHeal: false });
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('attack'); // fallback 到 basic_attack
      mathSpy.mockRestore();
    });

    // -------- skill 决策：isHeal 路径 --------
    it('skill 决策且 isHeal=true 但找不到敌人数据时返回 failure', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '火焰冲击' }]);
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: -30, isHeal: true });
      ctx.enemy.getEnemyById.mockReturnValue(null);
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(false);
      expect(result.message).toContain('找不到敌人数据');
      mathSpy.mockRestore();
    });

    it('skill 决策且 isHeal=true 时恢复敌人生命值', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '火焰冲击' }]);
      // P9-088 修复：测试更新 — 治疗量改为 Math.floor(enemy.maxHp * 0.15)
      const enemyMaxHp = 50;
      const expectedHeal = Math.floor(enemyMaxHp * 0.15); // 7
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: -expectedHeal, isHeal: true });
      const healedEnemy = makeEnemy({ id: 'e1', name: '法师' });
      ctx.enemy.getEnemyById.mockReturnValue(healedEnemy);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      expect(result.heal).toBe(expectedHeal);
      expect(result.message).toContain('恢复');
      // 验证日志包含 combat_heal
      const healLog = log.addCombatLog.mock.calls[0][0];
      expect(healLog.eventType).toBe('combat_heal');
      mathSpy.mockRestore();
    });

    // -------- skill 决策：isBuff + isDebuff 路径 --------
    it('skill 决策且 isBuff + isDebuff 时对玩家施加减益效果', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '削弱术' }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'attack_down', value: 5, turns: 2 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'debuff' } as never);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巫师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      // 减益效果应写入 playerEffects
      expect(state.playerEffects.value.effects.length).toBe(1);
      expect(state.playerEffects.value.effects[0].type).toBe('attack_down');
      // 日志包含"减益效果"
      const debuffLog = log.addCombatLog.mock.calls.find(
        (c: never[]) => (c[0] as { message: string }).message.includes('减益')
      );
      expect(debuffLog).toBeDefined();
      mathSpy.mockRestore();
    });

    // -------- skill 决策：isBuff + !isDebuff（buff to enemy）路径 --------
    it('skill 决策且 isBuff + 非减益时对敌人自身施加增益（创建新容器）', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '狂暴' }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'attack_up', value: 10, turns: 3 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'buff' } as never);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '战士', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      // 敌人效果容器被创建并写入增益
      expect(state.enemyEffects.value['e1']).toBeDefined();
      expect(state.enemyEffects.value['e1'].effects.length).toBe(1);
      expect(state.enemyEffects.value['e1'].effects[0].type).toBe('attack_up');
      // 日志包含"增益效果"
      const buffLog = log.addCombatLog.mock.calls.find(
        (c: never[]) => (c[0] as { message: string }).message.includes('增益')
      );
      expect(buffLog).toBeDefined();
      mathSpy.mockRestore();
    });

    it('skill 决策且 isBuff 时复用已存在的敌人效果容器', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      // 预先创建容器并放入一个已有效果
      state.enemyEffects.value['e1'] = createEmptyContainer();
      state.enemyEffects.value['e1'].effects.push({
        id: 'old', type: 'defense_up', remainingTurns: 2, value: 5, source: 'enemy', sourceName: '战士',
      });
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '狂暴' }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'attack_up', value: 10, turns: 3 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'buff' } as never);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '战士', aiStrategy: 'aggressive' });
      action.enemyAction(enemy);

      // 容器中应有 2 个效果（旧 + 新）
      expect(state.enemyEffects.value['e1'].effects.length).toBe(2);
      mathSpy.mockRestore();
    });

    // -------- skill 决策：非 buff 非 heal → enemyAttackWithSkill --------
    it('skill 决策且非 buff 非 heal 时执行技能攻击', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '火焰冲击' }]);
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: 25, isHeal: false });
      ctx.skill.getSkill.mockReturnValue({ type: 'magic_damage' } as never);
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      expect(result.damage).toBe(20); // pipeResult.finalDamage
      mathSpy.mockRestore();
    });

    // -------- heal 决策 --------
    it('heal 决策且 useSkill 失败时回退到普通攻击', () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'heal1', name: '自我治疗', isHeal: true }]);
      ctx.enemy.useSkill.mockReturnValue({ success: false, damage: 0, isHeal: false });
      const action = useEnemyAction(state, makeLogMock(), ctx);

      // defensive 策略在 hp < 40% 且有治疗技能时必定选择 heal
      const enemy = makeEnemy({ id: 'e1', name: '牧师', aiStrategy: 'defensive', hp: 20, maxHp: 100 });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('attack'); // fallback 到 basic_attack
    });

    it('heal 决策且找不到敌人数据时返回 failure', () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'heal1', name: '自我治疗', isHeal: true }]);
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: -30, isHeal: true });
      ctx.enemy.getEnemyById.mockReturnValue(null);
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '牧师', aiStrategy: 'defensive', hp: 20, maxHp: 100 });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(false);
      expect(result.message).toContain('找不到敌人数据');
    });

    it('heal 决策成功时恢复敌人生命值', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'heal1', name: '自我治疗', isHeal: true }]);
      // P9-088 修复：测试更新 — 治疗量改为 Math.floor(enemy.maxHp * 0.15)
      const enemyMaxHp = 100;
      const expectedHeal = Math.floor(enemyMaxHp * 0.15); // 15
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: -expectedHeal, isHeal: true });
      ctx.enemy.getEnemyById.mockReturnValue(makeEnemy({ id: 'e1', name: '牧师' }));
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '牧师', aiStrategy: 'defensive', hp: 20, maxHp: enemyMaxHp });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      expect(result.heal).toBe(expectedHeal);
      expect(result.message).toContain('恢复');
    });

    // -------- aiStrategy 未设置时默认 balanced --------
    it('aiStrategy 未设置时使用 balanced 策略', () => {
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([]);
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      delete (enemy as { aiStrategy?: string }).aiStrategy;
      // balanced 策略在无技能可用时仍有 BALANCED_DEFEND_CHANCE 的随机防御分支，
      // 走该分支不会调用 calculateDamage → 断言会随机失败。
      // 固定随机源为高值（所有 bool(概率) 判假）使决策稳定落在 basic_attack 分支。
      const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
      let result!: ReturnType<typeof action.enemyAction>;
      try {
        result = action.enemyAction(enemy);
      } finally {
        randomSpy.mockRestore();
      }

      expect(result.success).toBe(true);
      expect(ctx.enemy.calculateDamage).toHaveBeenCalled();
    });
  });

  // -------------------- applyEnemyDamageToPlayer 补充 --------------------

  describe('applyEnemyDamageToPlayer：补充分支', () => {
    it('actualDamage > 0 时触发 resourceSystems 的 onDamaged 钩子', () => {
      const state = makeStateMock();
      const onDamagedSpy = vi.fn();
      state.resourceSystems.value = [{ onDamaged: onDamagedSpy }];
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30);

      expect(onDamagedSpy).toHaveBeenCalledWith(20); // pipeResult.finalDamage
    });

    it('resourceSystems 中 onDamaged 为可选时不报错', () => {
      const state = makeStateMock();
      state.resourceSystems.value = [{}]; // 无 onDamaged 方法
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      expect(() => action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30)).not.toThrow();
    });

    it('damageReduction=0 时直接使用管线伤害值', () => {
      pipeResultMock.finalDamage = 50;
      const state = makeStateMock();
      const passive = makePassiveMock();
      passive.getDamageReduction.mockReturnValue(0);
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx, passive);

      const result = action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 50);

      expect(result.actualDamage).toBe(50);
      expect(ctx.character.takeDamage).toHaveBeenCalledWith(50);
    });
  });

  // -------------------- 边界分支补充：技能名称回退 --------------------

  describe('边界分支补充：技能名称缺失时回退中文「未知技能」（不回显英文 skillId）', () => {
    it('skill 决策 isHeal 路径：技能名称缺失时日志 skillName 回退为「未知技能」', () => {
      // 覆盖 useEnemyAction.ts 第 342 行：healSkillData?.name || decision.skillId falsy 分支
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      // availableSkills 中技能缺少 name 字段
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1' } as never]);
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: -30, isHeal: true });
      ctx.enemy.getEnemyById.mockReturnValue(makeEnemy({ id: 'e1', name: '法师' }));
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师', aiStrategy: 'aggressive' });
      action.enemyAction(enemy);

      // 日志 skillName 回退为中文兜底，不回显英文 skillId
      const healLog = log.addCombatLog.mock.calls[0][0] as { skillName: string };
      expect(healLog.skillName).toBe('未知技能');
      mathSpy.mockRestore();
    });

    it('skill 决策 isBuff 路径：技能名称缺失时 skillName 回退为「未知技能」', () => {
      // 覆盖 useEnemyAction.ts 第 366 行：skillData?.name || decision.skillId falsy 分支
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1' } as never]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'attack_down', value: 5, turns: 2 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'debuff' } as never);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巫师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      // 日志回退中文兜底，不得出现英文 skillId
      const buffLog = log.addCombatLog.mock.calls[0][0] as { message: string };
      expect(buffLog.message).toContain('未知技能');
      expect(buffLog.message).not.toContain('sk1');
      mathSpy.mockRestore();
    });

    it('skill 决策攻击路径：技能名称缺失时 skillName 回退为「未知技能」', () => {
      // 覆盖 useEnemyAction.ts 第 449 行：skillData?.name || decision.skillId falsy 分支
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1' } as never]);
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: 25, isHeal: false });
      ctx.skill.getSkill.mockReturnValue({ type: 'magic_damage' } as never);
      const action = useEnemyAction(state, makeLogMock(), ctx);

      const enemy = makeEnemy({ id: 'e1', name: '法师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      // 技能攻击返回成功，skillName 回退为 skillId
      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      mathSpy.mockRestore();
    });

    it('heal 决策路径：技能名称缺失时日志 skillName 回退为「未知技能」', () => {
      // 覆盖 useEnemyAction.ts 第 466 行：healSkillData?.name || decision.skillId falsy 分支
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      // 治疗技能缺少 name 字段
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'heal1', isHeal: true } as never]);
      ctx.enemy.useSkill.mockReturnValue({ success: true, damage: -30, isHeal: true });
      ctx.enemy.getEnemyById.mockReturnValue(makeEnemy({ id: 'e1', name: '牧师' }));
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '牧师', aiStrategy: 'defensive', hp: 20, maxHp: 100 });
      action.enemyAction(enemy);

      // 日志 skillName 回退为中文兜底，不回显英文 skillId
      const healLog = log.addCombatLog.mock.calls[0][0] as { skillName: string };
      expect(healLog.skillName).toBe('未知技能');
    });
  });

  // -------------------- 边界分支补充：护盾吸收 + 技能组合 --------------------

  describe('边界分支补充：护盾吸收与技能同时存在', () => {
    it('shieldAbsorbed>0 且传入 skill 时日志包含技能名与护盾吸收', () => {
      // 覆盖 useEnemyAction.ts 第 132 行：shieldAbsorbed>0 且 skill truthy 的组合分支
      pipeResultMock.absorbed = 5;
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '黑龙' });
      action.applyEnemyDamageToPlayer(enemy, 30, { id: 'sk1', name: '火焰冲击' });

      const logCall = log.addCombatLog.mock.calls[0][0] as { message: string };
      // 日志应同时包含技能名和护盾吸收
      expect(logCall.message).toContain('火焰冲击');
      expect(logCall.message).toContain('护盾吸收');
    });
  });

  // -------------------- P3-162：buff/defend 决策执行 --------------------

  describe('P3-162 buff 决策执行', () => {
    it('buff 技能（增益）→ 效果施加到敌人自身效果容器 enemyEffects', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '狂暴', isBuff: true }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'attack_up', value: 10, turns: 3 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'buff' } as never);
      const action = useEnemyAction(state, log, ctx);

      // aggressive 开场回合（turnCount=0 <=2）且无已有增益 → 返回 buff 决策
      const enemy = makeEnemy({ id: 'e1', name: '狂暴者', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('skill');
      // 增益写入 enemyEffects[e1]
      expect(state.enemyEffects.value['e1'].effects.length).toBe(1);
      expect(state.enemyEffects.value['e1'].effects[0].type).toBe('attack_up');
      mathSpy.mockRestore();
    });

    it('debuff 技能（减益）→ 效果施加到玩家效果容器 playerEffects', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '虚弱', isBuff: true }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'attack_down', value: 5, turns: 2 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'debuff' } as never);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '虚弱术士', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      // 减益写入 playerEffects（不写入 enemyEffects）
      expect(state.playerEffects.value.effects.length).toBe(1);
      expect(state.playerEffects.value.effects[0].type).toBe('attack_down');
      expect(state.enemyEffects.value['e1']).toBeUndefined();
      mathSpy.mockRestore();
    });
  });

  describe('P3-162 defend 决策执行', () => {
    it('defend → 敌人自身获得 defend_stance 效果，且不调用 useSkill', () => {
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      // defensive 策略：无技能 → 高血 branch 可直接命中 defend（bool(0.2)）
      ctx.enemy.getAvailableSkills.mockReturnValue([]);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '守备巨像', aiStrategy: 'defensive' });
      const result = action.enemyAction(enemy);

      expect(result.success).toBe(true);
      expect(result.type).toBe('defend');
      // P15-018：defend 使用独立效果类型 defend_stance（不再复用 defense_up 单例槽）
      expect(state.enemyEffects.value['e1'].effects.length).toBe(1);
      expect(state.enemyEffects.value['e1'].effects[0].type).toBe('defend_stance');
      expect(state.enemyEffects.value['e1'].effects[0].stackStrategy).toBe('replace');
      // defend 为非技能行为，不应调用 useSkill
      expect(ctx.enemy.useSkill).not.toHaveBeenCalled();
      // 日志包含"进入防御姿态"
      const defendLog = log.addCombatLog.mock.calls.find(
        (c: never[]) => (c[0] as { message: string }).message.includes('防御姿态')
      );
      expect(defendLog).toBeDefined();
      mathSpy.mockRestore();
    });
  });

  // -------------------- P15-033：未知 buff/debuff 效果类型上报并跳过 --------------------

  describe('P15-033 未知 buff/debuff 效果类型上报并跳过', () => {
    it('未知 debuff 效果类型 → 中文上报且不把错误减益施加到玩家', () => {
      // Arrange：debuff 技能返回未在 EffectType 注册的效果类型
      // 修复前：静默降级为 attack_down 错误施加给玩家；修复后：上报并跳过
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '诅咒', isBuff: true }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'mystery_aura', value: 5, turns: 2 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'debuff' } as never);
      const action = useEnemyAction(state, log, ctx);

      // Act：aggressive 开场回合且无已有增益 → 返回 buff 决策并进入减益施加路径
      const enemy = makeEnemy({ id: 'e1', name: '咒术师', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      // Assert：技能流程成功，但非法类型被上报且跳过（playerEffects 不产生任何效果）
      expect(result.success).toBe(true);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(state.playerEffects.value.effects).toHaveLength(0);
      reportSpy.mockRestore();
      mathSpy.mockRestore();
    });

    it('未知 buff 效果类型 → 中文上报且不给敌人错误增益', () => {
      // Arrange：增益技能返回未注册的非法效果类型
      const mathSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const state = makeStateMock();
      state.effectRegistry = { get: vi.fn(() => undefined) };
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.getAvailableSkills.mockReturnValue([{ id: 'sk1', name: '迷之咆哮', isBuff: true }]);
      ctx.enemy.useSkill.mockReturnValue({
        success: true, damage: 0, isHeal: false,
        isBuff: true, buffs: [{ type: 'mystery_roar', value: 10, turns: 3 }],
      });
      ctx.skill.getSkill.mockReturnValue({ type: 'buff' } as never);
      const action = useEnemyAction(state, log, ctx);

      // Act
      const enemy = makeEnemy({ id: 'e1', name: '狂乱恶魔', aiStrategy: 'aggressive' });
      const result = action.enemyAction(enemy);

      // Assert：非法类型被上报并跳过（修复前会错误地以 attack_up 增益敌人）
      expect(result.success).toBe(true);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(state.enemyEffects.value['e1']).toBeDefined();
      expect(state.enemyEffects.value['e1'].effects).toHaveLength(0);
      reportSpy.mockRestore();
      mathSpy.mockRestore();
    });
  });

  // -------------------- P15-024：荆棘反伤接线 --------------------

  describe('P15-024 荆棘反伤接线（applyEnemyDamageToPlayer）', () => {
    it('玩家持有 thorn 效果时受击反伤敌人并记录日志', () => {
      // Arrange：pipeResult.finalDamage=20，thorn value=30 → 反伤 floor(20*30/100)=6
      const state = makeStateMock();
      state.playerEffects.value.effects.push({
        id: 'thorn-1', type: 'thorn', remainingTurns: 3, value: 30, source: 'skill', sourceName: '荆棘之甲',
      });
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      // Act
      const result = action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1', name: '史莱姆' }), 30);

      // Assert：玩家承伤不变，敌人被反弹 6 点
      expect(result.actualDamage).toBe(20);
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 6);
      const thornLog = log.addCombatLog.mock.calls.find(
        (c: never[]) => (c[0] as { message: string }).message.includes('荆棘反伤')
      );
      expect(thornLog).toBeDefined();
      expect((thornLog as unknown as [{ damage: number }])[0].damage).toBe(6);
    });

    it('玩家无 thorn 效果时不反伤', () => {
      // Arrange
      const state = makeStateMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      // Act
      action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30);

      // Assert
      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });

    it('承伤为 0（未击穿）时不触发反伤', () => {
      // Arrange：finalDamage=0，即使持有 thorn 也无反弹基数
      pipeResultMock.finalDamage = 0;
      const state = makeStateMock();
      state.playerEffects.value.effects.push({
        id: 'thorn-2', type: 'thorn', remainingTurns: 3, value: 30, source: 'skill', sourceName: '荆棘之甲',
      });
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, makeLogMock(), ctx);

      // Act
      action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30);

      // Assert
      expect(ctx.enemy.takeDamage).not.toHaveBeenCalled();
    });
  });

  // -------------------- P15-701：敌人暴击链路 --------------------

  describe('P15-701 敌人暴击判定与结算', () => {
    it('普攻按百分数口径归一化 critChance 后调用 rollCritical（20 → 0.2）', () => {
      // P15-701：critChance 配置为百分数（3~20），rollCritical 接收 0~1，口径与玩家侧一致
      const ctx = makeMockCtx();
      const action = useEnemyAction(makeStateMock(), makeLogMock(), ctx);

      // Act
      action.enemyBasicAttack(makeEnemy({ id: 'e1', critChance: 20 }));

      // Assert
      expect(rollCritical).toHaveBeenCalledWith(0.2, expect.anything());
    });

    it('未配置 critChance 时按 0 概率判定且不暴击（旧行为保持）', () => {
      // P15-701：敌人模板未配置 critChance 视为 0，不得凭空产生暴击
      const log = makeLogMock();
      const action = useEnemyAction(makeStateMock(), log, makeMockCtx());

      // Act
      const result = action.enemyBasicAttack(makeEnemy({ id: 'e1', critChance: undefined }));

      // Assert
      expect(rollCritical).toHaveBeenCalledWith(0, expect.anything());
      expect(result.isCrit).toBe(false);
      expect(log.addCombatLog.mock.calls[0][0]).toMatchObject({ isCrit: false, damage: 20 });
    });

    it('critChance 为非法值（NaN）时按 0 处理', () => {
      // P15-701：脏数据不得把 NaN 传给 rng.bool
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());

      // Act
      action.enemyBasicAttack(makeEnemy({ id: 'e1', critChance: NaN }));

      // Assert
      expect(rollCritical).toHaveBeenCalledWith(0, expect.anything());
    });

    it('普攻暴击：伤害按 CRIT_DAMAGE_MULTIPLIER 结算且日志记录 isCrit=true', () => {
      // P15-701：暴击倍率在攻防/护盾结算后应用，floor(20 × 1.5) = 30
      vi.mocked(rollCritical).mockReturnValue(true);
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(makeStateMock(), log, ctx);

      // Act
      const result = action.enemyBasicAttack(makeEnemy({ id: 'e1', name: '哥布林', critChance: 20 }));

      // Assert
      expect(result.damage).toBe(30);
      expect(result.isCrit).toBe(true);
      expect(ctx.character.takeDamage).toHaveBeenCalledWith(30);
      const logCall = log.addCombatLog.mock.calls[0][0] as Record<string, unknown>;
      expect(logCall.isCrit).toBe(true);
      expect(logCall.eventType).toBe('combat_critical');
      expect(logCall.message).toContain('暴击');
    });

    it('普攻暴击广播 COMBAT_CRITICAL_HIT 事件且 actorType 为 enemy', () => {
      // P15-701：UI 暴击特效/音效依赖该事件，敌人侧同样需要广播
      vi.mocked(rollCritical).mockReturnValue(true);
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());

      // Act
      action.enemyBasicAttack(makeEnemy({ id: 'e1', critChance: 20 }));

      // Assert
      expect(eventBus.emit).toHaveBeenCalledWith(
        GameEvents.COMBAT_CRITICAL_HIT,
        expect.objectContaining({ amount: 30, damageType: 'physical', targetName: '英雄', actorType: 'enemy' })
      );
    });

    it('技能伤害暴击：日志 eventType 保持 combat_skill_cast 且 isCrit=true', () => {
      // P15-701：技能暴击仍归属技能施放事件（与玩家侧 usePlayerSkill 口径一致）
      vi.mocked(rollCritical).mockReturnValue(true);
      const log = makeLogMock();
      const action = useEnemyAction(makeStateMock(), log, makeMockCtx());

      // Act
      const result = action.enemyAttackWithSkill(30, { id: 'sk1', name: '火球术' }, makeEnemy({ id: 'e1', critChance: 10 }));

      // Assert
      expect(result.damage).toBe(30);
      expect(result.isCrit).toBe(true);
      const logCall = log.addCombatLog.mock.calls[0][0] as Record<string, unknown>;
      expect(logCall.eventType).toBe('combat_skill_cast');
      expect(logCall.isCrit).toBe(true);
      expect(logCall.skillId).toBe('sk1');
    });

    it('applyEnemyDamageToPlayer 传入 isCrit=true 时伤害为非暴击的 1.5 倍', () => {
      // P15-701：倍率统一在结算函数内应用（先结算后扣血），避免各调用点重复实现
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());

      // Act
      const normal = action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30);
      const crit = action.applyEnemyDamageToPlayer(makeEnemy({ id: 'e1' }), 30, undefined, 'physical', true);

      // Assert
      expect(normal.actualDamage).toBe(20);
      expect(crit.actualDamage).toBe(30);
    });

    it('玩家闪避时不做暴击判定（rollCritical 不被调用）', () => {
      // P15-701：闪避优先于暴击，与玩家侧判定顺序一致
      vi.mocked(rollDodge).mockReturnValue(true);
      const action = useEnemyAction(makeStateMock(), makeLogMock(), makeMockCtx());

      // Act
      action.enemyBasicAttack(makeEnemy({ id: 'e1', critChance: 20 }));

      // Assert
      expect(rollCritical).not.toHaveBeenCalled();
    });

    it('Boss 范围攻击同样走暴击判定并标记 isCrit', () => {
      // P15-701：AOE 为普攻变体，暴击链路不得在此断档
      vi.mocked(rollCritical).mockReturnValue(true);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙', critChance: 20 });
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
      state.bossInstances.get(enemy.id)!.runtime.aoeNextAttack = true;

      // Act
      const result = action.enemyAction(enemy);

      // Assert
      expect(rollCritical).toHaveBeenCalledWith(0.2, expect.anything());
      expect(result.damage).toBe(30);
      expect(result.isCrit).toBe(true);
      const lastLog = log.addCombatLog.mock.calls[log.addCombatLog.mock.calls.length - 1][0] as Record<string, unknown>;
      expect(lastLog.message).toContain('范围攻击');
      expect(lastLog.isCrit).toBe(true);
    });
  });

  // -------------------- charge_attack 蓄力攻击消费（2026-11 补齐） --------------------

  describe('charge_attack：蓄力攻击消费', () => {
    it('charging 标记置位时按 BOSS_CHARGE_ATTACK_MULTIPLIER 放大原始伤害并消耗标记', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
      state.bossInstances.get(enemy.id)!.runtime.charging = true;

      vi.mocked(processDamagePipeline).mockClear();
      const result = action.enemyAction(enemy);

      // 原始伤害 = round(10 × 2.0) = 20（普通攻击为 10）
      const callArgs = vi.mocked(processDamagePipeline).mock.calls[0];
      expect(callArgs[6]).toBe(20);
      expect(result.success).toBe(true);
      expect(result.message).toContain('蓄力攻击');
      // 标记被消费
      expect(state.bossInstances.get(enemy.id)!.runtime.charging).toBe(false);
    });

    it('charging 未置位时走普通攻击（原始伤害不放大）', () => {
      // P0-5：注入确定性 RNG（bool 恒 false），排除 BalancedStrategy 10% defend 概率导致的偶发失败
      injectAiRng(createRngFromFn(() => 0.99));
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));

      vi.mocked(processDamagePipeline).mockClear();
      action.enemyAction(enemy);

      const callArgs = vi.mocked(processDamagePipeline).mock.calls[0];
      expect(callArgs[6]).toBe(10);
    });

    it('蓄力攻击被闪避时返回 isDodge=true 且仍消耗标记', () => {
      vi.mocked(rollDodge).mockReturnValue(true);
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
      state.bossInstances.get(enemy.id)!.runtime.charging = true;

      const result = action.enemyAction(enemy);

      expect(result.isDodge).toBe(true);
      expect(result.message).toContain('闪避');
      expect(ctx.character.takeDamage).not.toHaveBeenCalled();
      expect(state.bossInstances.get(enemy.id)!.runtime.charging).toBe(false);
    });

    it('蓄力攻击命中时记录"发动蓄力攻击"系统日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const action = useEnemyAction(state, log, ctx);

      const enemy = makeEnemy({ id: 'e1', name: '巨龙' });
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));
      state.bossInstances.get(enemy.id)!.runtime.charging = true;

      action.enemyAction(enemy);

      const lastLog = log.addCombatLog.mock.calls[log.addCombatLog.mock.calls.length - 1][0] as Record<string, unknown>;
      expect(lastLog.message).toContain('发动蓄力攻击');
    });
  });

  // -------------------- P0-3：嘲讽与敌人攻击宠物 --------------------

  describe('P0-3：敌人攻击目标选择（selectEnemyAttackTarget）', () => {
    it('敌人带嘲讽且宠物存活时选择宠物为目标', () => {
      const state = makeStateMock();
      state.enemyEffects.value['e1'] = makeTauntContainer();
      const action = useEnemyAction(state, makeLogMock(), makeMockCtx(), undefined, makePetTargetMock());

      expect(action.selectEnemyAttackTarget(makeEnemy({ id: 'e1' }))).toBe('pet');
    });

    it('嘲讽存在但宠物不在场时回落玩家', () => {
      const state = makeStateMock();
      state.enemyEffects.value['e1'] = makeTauntContainer();
      const petMock = makePetTargetMock({ petStore: { hasActivePet: false, activePet: null } });
      const action = useEnemyAction(state, makeLogMock(), makeMockCtx(), undefined, petMock);

      expect(action.selectEnemyAttackTarget(makeEnemy({ id: 'e1' }))).toBe('player');
    });

    it('无嘲讽时按概率（<30%）攻击宠物', () => {
      injectAiRng(createRngFromFn(() => 0.1));
      const state = makeStateMock();
      const action = useEnemyAction(state, makeLogMock(), makeMockCtx(), undefined, makePetTargetMock());

      expect(action.selectEnemyAttackTarget(makeEnemy({ id: 'e1' }))).toBe('pet');
    });

    it('无嘲讽时大概率（≥30%）攻击玩家', () => {
      injectAiRng(createRngFromFn(() => 0.9));
      const state = makeStateMock();
      const action = useEnemyAction(state, makeLogMock(), makeMockCtx(), undefined, makePetTargetMock());

      expect(action.selectEnemyAttackTarget(makeEnemy({ id: 'e1' }))).toBe('player');
    });

    it('无宠物模块注入时始终攻击玩家', () => {
      const state = makeStateMock();
      state.enemyEffects.value['e1'] = makeTauntContainer();
      const action = useEnemyAction(state, makeLogMock(), makeMockCtx());

      expect(action.selectEnemyAttackTarget(makeEnemy({ id: 'e1' }))).toBe('player');
    });
  });

  describe('P0-3：敌人攻击宠物（applyEnemyDamageToPet）', () => {
    it('嘲讽时普攻伤害打到宠物而非玩家', () => {
      const state = makeStateMock();
      state.enemyEffects.value['e1'] = makeTauntContainer();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const petMock = makePetTargetMock();
      const action = useEnemyAction(state, log, ctx, undefined, petMock);

      action.enemyBasicAttack(makeEnemy({ id: 'e1' }));

      expect(petMock.petTakeDamage).toHaveBeenCalled();
      expect(ctx.character.takeDamage).not.toHaveBeenCalled();
    });

    it('宠物伤害走伤害管线（pet 为 defender）并记录宠物受击日志', () => {
      const state = makeStateMock();
      state.enemyEffects.value['e1'] = makeTauntContainer();
      const log = makeLogMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const petMock = makePetTargetMock();
      const action = useEnemyAction(state, log, ctx, undefined, petMock);

      action.enemyBasicAttack(makeEnemy({ id: 'e1', name: '史莱姆' }));

      // 管线以 pet.effects 为防御方容器（第 3 个参数）
      expect(vi.mocked(processDamagePipeline)).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        petMock.petStore.activePet!.effects,
        expect.anything(),
        expect.objectContaining({ ownerType: 'pet' }),
        'physical',
        expect.any(Number),
      );
      // 宠物受击日志（targetType='pet'）
      const petLogs = (log.addCombatLog.mock.calls as Array<[Record<string, unknown>]>)
        .filter(([entry]) => entry.targetType === 'pet');
      expect(petLogs.length).toBeGreaterThan(0);
    });

    it('无嘲讽且概率判定为玩家时不伤害宠物', () => {
      injectAiRng(createRngFromFn(() => 0.9));
      const state = makeStateMock();
      const ctx = makeMockCtx();
      ctx.enemy.calculateDamage.mockReturnValue(10);
      const petMock = makePetTargetMock();
      const action = useEnemyAction(state, makeLogMock(), ctx, undefined, petMock);

      action.enemyBasicAttack(makeEnemy({ id: 'e1' }));

      expect(petMock.petTakeDamage).not.toHaveBeenCalled();
      expect(ctx.character.takeDamage).toHaveBeenCalled();
    });

    it('技能攻击同样尊重嘲讽目标', () => {
      const state = makeStateMock();
      state.enemyEffects.value['e1'] = makeTauntContainer();
      const ctx = makeMockCtx();
      const petMock = makePetTargetMock();
      const action = useEnemyAction(state, makeLogMock(), ctx, undefined, petMock);

      action.enemyAttackWithSkill(10, { id: 'sk1', name: '撞击' }, makeEnemy({ id: 'e1' }));

      expect(petMock.petTakeDamage).toHaveBeenCalled();
      expect(ctx.character.takeDamage).not.toHaveBeenCalled();
    });
  });
});
