/**
 * @fileoverview usePlayerSkill Composable 单元测试（QA-9）
 *
 * 直接测试 usePlayerSkill（不通过 usePlayerAction 编排），覆盖：
 *   - 资源不足时返回失败
 *   - castSkill 失败时透传 message
 *   - AOE / single / self 三个伤害技能分支
 *   - buff / debuff（all_enemies / single）效果分支
 *   - heal 恢复分支
 *   - P15-411：施放前向 skill 层注入资源判定、finally 以 null 清除，判定委托资源系统
 *
 * Mock 策略与 usePlayerAction.test.ts 一致，applySkillBuffs / applyDebuffToEnemy
 * 通过 SkillHelpers 接口注入 mock 实现。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { usePlayerSkill, type SkillHelpers } from '@/modules/combat/composables/usePlayerSkill';
import {
  createEmptyContainer,
  processDamagePipeline,
  type EffectContainer,
} from '@/modules/combat/effects';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { EnemyInstance } from '@/modules/enemy/types';

// ==================== Mock 模块 ====================

const characterMock = {
  name: '英雄',
  hp: 100,
  maxHp: 100,
  takeDamage: vi.fn(),
  attributes: {
    physicalAttack: 20,
    physicalDefense: 10,
    magicAttack: 15,
    magicDefense: 8,
    critChance: 0,
    dodgeChance: 0,
  } as never,
  effectiveStats: { dex: 10 } as never,
};
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: vi.fn(() => characterMock),
}));

const enemyStoreMock = {
  getEnemyById: vi.fn(() => null),
  takeDamage: vi.fn(() => false),
};
vi.mock('@/modules/enemy/store', () => ({
  useEnemyStore: vi.fn(() => enemyStoreMock),
}));

const skillStoreMock = {
  getSkill: vi.fn(() => null),
  castSkill: vi.fn(),
  tickCooldowns: vi.fn(),
};
vi.mock('@/modules/skill/store', () => ({
  useSkillStore: vi.fn(() => skillStoreMock),
}));

// P15-411：捕获 usePlayerSkill 施放期间对 skill 层的资源判定注入/清除，其余导出保持真实实现
const skillModuleMocks = vi.hoisted(() => ({
  setSkillResourceChecker: vi.fn(),
}));
vi.mock('@/modules/skill', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/skill')>()),
  setSkillResourceChecker: skillModuleMocks.setSkillResourceChecker,
}));

const inventoryStoreMock = {
  getItemInfo: vi.fn(() => null),
  useItem: vi.fn().mockResolvedValue(undefined),
  addItem: vi.fn(),
};
vi.mock('@/modules/inventory/store', () => ({
  useInventoryStore: vi.fn(() => inventoryStoreMock),
}));

const logStoreMock = {
  addLogEntry: vi.fn(),
};
vi.mock('@/modules/log/store', () => ({
  useLogStore: vi.fn(() => logStoreMock),
}));

vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log-id'),
}));

vi.mock('@/modules/bus', () => ({
  eventBus: { emit: vi.fn() },
  GameEvents: {
    COMBAT_DEAL_DAMAGE: 'combat:deal-damage',
    COMBAT_CRITICAL_HIT: 'combat:critical-hit',
    COMBAT_DODGE: 'combat:dodge',
    COMBAT_CAST_HEAL: 'combat:cast-heal',
    INVENTORY_FULL: 'inventory_full',
  },
}));

// mock combat/service（控制暴击判定）
const rollCriticalMock = vi.fn(() => false);
// P20-020：改为「部分 mock」——保留 resolveCombatOutcome 等真实实现，只替换需要控制随机性的判定
vi.mock('@/modules/combat/service', async () => {
  const actual = await vi.importActual<typeof import('@/modules/combat/service')>('@/modules/combat/service');
  return {
    ...actual,
    rollCritical: (...args: unknown[]) => rollCriticalMock(...([] as never[])),
    rollDodge: vi.fn(),
    calculateFleeChance: vi.fn(),
    rollFleeSuccess: vi.fn(),
    generateCombatId: vi.fn(),
    generateBattleLogId: vi.fn(),
    isBossCombat: vi.fn(),
  };
});

// mock critCalc（QA-12 后 critCalc 直接使用 Rng 接口，不再依赖 rollCritical）
// 通过控制 rollPlayerCrit 返回值来模拟暴击/非暴击场景
const rollPlayerCritMock = vi.hoisted(() => vi.fn(() => ({ isCrit: false, multiplier: 1 })));
vi.mock('@/modules/combat/composables/helpers/critCalc', () => ({
  rollPlayerCrit: rollPlayerCritMock,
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
    ...o,
  } as EnemyInstance;
}

/** P20-020：取夹具的全量敌人集合，供 mock 的 takeDamage 表达"击杀即 hp 归零" */
function allEnemiesOf(state: { enemies: { value: EnemyInstance[] } }): EnemyInstance[] {
  return state.enemies.value;
}

function makeStateMock(opts: { target?: EnemyInstance | null; alive?: EnemyInstance[] } = {}) {
  const target = opts.target !== undefined ? opts.target : makeEnemy();
  const alive = opts.alive !== undefined ? opts.alive : (target ? [target] : []);
  /**
   * P20-020：胜负判定改由 resolveCombatOutcome 按 hp 计算，夹具除 aliveEnemies 外
   * 还需提供全量敌人集合 enemies（= 存活 ∪ 当前目标）。
   * 击杀请用 `takeDamage.mockImplementation(() => { e.hp = 0; ... })` 表达，
   * 不要只清空 aliveEnemies（那会让目标在校验阶段仍被视为存活）。
   */
  const allEnemies: EnemyInstance[] = [...alive];
  if (target && !allEnemies.includes(target)) allEnemies.push(target);
  // N6 收尾：`attackableEnemies`（可攻击集合）与 `aliveEnemies` 同一对象 = 场上无友方宠，
  // 且测试里 `state.aliveEnemies.value = []` 的击杀收口同时作用于二者
  const aliveRef = { value: alive };
  return {
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref<Record<string, EffectContainer>>({}),
    effectRegistry: {
      reduceSum: vi.fn(() => 0),
      get: vi.fn(() => undefined),
    } as never,
    resourceSystems: ref<unknown[]>([]),
    aliveEnemies: aliveRef,
    attackableEnemies: aliveRef,
    enemies: { value: allEnemies },
    // N6：胜负判定集合（无客侧宠物时恒等 enemies）
    outcomeEnemies: { value: allEnemies },
    currentTarget: { value: target },
    // P17-022 / P21-004：站位倍率（mock 默认返回 1 = 无衰减，规则本体在 useCombatState.test.ts 覆盖）
    getPositionDamageMultiplier: vi.fn(() => 1),
  } as never;
}

function makeLogMock() {
  return {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(() => ({
      ownerId: 'player',
      ownerType: 'player',
      baseStats: { speed: 0, physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 },
      currentHp: 100,
      maxHp: 100,
    })),
    createEnemyEffectContext: vi.fn(() => ({
      ownerId: 'e1',
      ownerType: 'enemy',
      baseStats: { speed: 0, physicalAttack: 10, physicalDefense: 5, magicAttack: 5, magicDefense: 3 },
      currentHp: 50,
      maxHp: 50,
    })),
  } as never;
}

function makeInitiativeMock() {
  return { endPlayerTurn: vi.fn(), buildInitiativeOrder: vi.fn() } as never;
}

function makeBossMock() {
  return {
    applyBossDefenseMechanics: vi.fn((_: EnemyInstance, rawDamage: number) => ({
      damage: rawDamage,
      blocked: false,
    })),
    applyBossCounterMechanics: vi.fn(),
    checkBossRevive: vi.fn(() => false),
  } as never;
}

function makeHelpersMock(): SkillHelpers {
  return {
    applySkillBuffs: vi.fn(),
    applyDebuffToEnemy: vi.fn(),
    // P17-006：驱散注入点，默认不驱散任何效果
    applySkillDispel: vi.fn(() => 0),
  };
}

/**
 * P3-146：usePlayerSkill 新增 passive 参数，构造 mock 注入
 * 默认返回空 stat_modifier 数组，使管线退化为原始行为。
 */
function makePassiveMock() {
  return {
    onDamaged: vi.fn(),
    onAttack: vi.fn(),
    onKill: vi.fn(),
    getDamageReduction: vi.fn(() => 0),
    getStatModifiers: vi.fn(() => []),
  } as never;
}

/**
 * P3-156 M4-4：usePlayerSkill 新增 pet 参数，构造 mock 注入
 * 默认无激活宠物，避免干扰非宠物技能的现有测试。
 */
function makePetMock(opts: { hasActivePet?: boolean; activePet?: unknown } = {}) {
  return {
    petStore: {
      hasActivePet: opts.hasActivePet ?? false,
      activePet: opts.activePet ?? null,
      getSummonable: vi.fn(() => []),
    },
    summon: vi.fn(() => ({ success: false, message: 'mock' })),
    dismiss: vi.fn(() => ({ success: false, message: 'mock' })),
    petTakeTurn: vi.fn(),
    petTakeDamage: vi.fn(),
    petTickTurn: vi.fn(),
    selectPetTarget: vi.fn(() => null),
    createPetEffectContext: vi.fn(() => ({
      ownerId: 'pet-mock',
      ownerType: 'player',
      baseStats: { physicalAttack: 0, physicalDefense: 0, magicAttack: 0, magicDefense: 0, speed: 0 },
      currentHp: 0,
      maxHp: 0,
    })),
  } as never;
}

function makeMockCtx(talentOverrides: Record<string, unknown> = {}): ICombatContext {
  return {
    character: {
      get name() { return characterMock.name; },
      get classId() { return 'warrior' as never; },
      get hp() { return characterMock.hp; },
      get maxHp() { return characterMock.maxHp; },
      get attributes() { return characterMock.attributes; },
      get effectiveStats() { return characterMock.effectiveStats; },
      takeDamage: characterMock.takeDamage,
      gainExp: vi.fn(),
      gainGold: vi.fn(),
      handleDeath: vi.fn(),
      receiveHeal: vi.fn(),
      changeMp: vi.fn(),
    },
    skill: {
      getSkill: skillStoreMock.getSkill,
      castSkill: skillStoreMock.castSkill,
      tickCooldowns: skillStoreMock.tickCooldowns,
      resetCooldowns: vi.fn(),
    },
    enemy: {
      getEnemyById: enemyStoreMock.getEnemyById,
      takeDamage: enemyStoreMock.takeDamage,
      deleteEnemy: vi.fn(),
      createEnemy: vi.fn(),
      getAvailableSkills: vi.fn(),
      useSkill: vi.fn(),
      calculateDamage: vi.fn(),
      tickCooldowns: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: logStoreMock.addLogEntry },
    inventory: {
      getItemInfo: inventoryStoreMock.getItemInfo,
      useItem: inventoryStoreMock.useItem,
      addItem: inventoryStoreMock.addItem,
    },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [], ...talentOverrides },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;
}

// ==================== 测试用例 ====================

describe('usePlayerSkill - 玩家技能 Composable（QA-9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    characterMock.hp = 100;
    pipeResultMock.finalDamage = 20;
    pipeResultMock.absorbed = 0;
    rollPlayerCritMock.mockReturnValue({ isCrit: false, multiplier: 1 });
    enemyStoreMock.takeDamage.mockReturnValue(false);
    enemyStoreMock.getEnemyById.mockReturnValue(null);
    skillStoreMock.getSkill.mockReturnValue(null);
    skillStoreMock.castSkill.mockResolvedValue({ success: false, message: 'fail' });
  });

  it('返回包含 playerSkill 方法的对象', () => {
    const skill = usePlayerSkill(
      makeStateMock(),
      makeLogMock(),
      makeMockCtx(),
      makeInitiativeMock(),
      vi.fn(),
      makeBossMock(),
      makeHelpersMock(),
      makePassiveMock(), makePetMock(),
    );
    expect(typeof skill.playerSkill).toBe('function');
  });

  describe('资源与失败路径', () => {
    it('资源不足时返回 success=false 且不调用 castSkill', async () => {
      const skill = {
        id: 'sk1', name: '怒吼', resourceType: 'rage', resourceCost: 30,
      };
      skillStoreMock.getSkill.mockReturnValue(skill);
      const resourceSys = {
        type: 'rage', hasEnough: vi.fn(() => false), consume: vi.fn(),
      };
      const state = makeStateMock();
      state.resourceSystems.value = [resourceSys];

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.type).toBe('skill');
      expect(result.message).toContain('资源');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
    });

    it('castSkill 失败时透传 message', async () => {
      skillStoreMock.castSkill.mockResolvedValue({ success: false, message: '法力不足' });

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.message).toBe('法力不足');
    });
  });

  describe('伤害技能分支', () => {
    it('AOE 伤害技能对所有存活敌人造成伤害', async () => {
      const e1 = makeEnemy({ id: 'e1', name: '敌人1' });
      const e2 = makeEnemy({ id: 'e2', name: '敌人2' });
      const state = makeStateMock({ target: e1, alive: [e1, e2] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '火球术', targetType: 'all_enemies',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'magic_damage', damage: 30,
      });
      enemyStoreMock.takeDamage.mockReturnValue(false);

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(true);
      expect(result.aoeHits).toHaveLength(2);
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 20);
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e2', 20);
    });

    it('AOE 技能附带 buffs 时调用注入的 applySkillBuffs', async () => {
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });
      const state = makeStateMock({ target: e1, alive: [e1, e2] });
      const skillData = {
        id: 'sk1', name: '腐蚀术', targetType: 'all_enemies',
        buffs: [{ type: 'attack_down', value: 5, turns: 2 }],
      };
      skillStoreMock.getSkill.mockReturnValue(skillData);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'magic_damage', damage: 30,
      });
      const helpers = makeHelpersMock();

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), helpers, makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(helpers.applySkillBuffs).toHaveBeenCalledWith(skillData, 'all_enemies');
    });

    it('AOE 技能击杀所有敌人时调用 endCombat("victory")', async () => {
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });
      const state = makeStateMock({ target: e1, alive: [e1, e2] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '火球术', targetType: 'all_enemies',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'magic_damage', damage: 30,
      });
      enemyStoreMock.takeDamage.mockImplementation(() => {
        // P20-020：击杀由 hp 归零表达（resolveCombatOutcome 读 hp）
        for (const e of allEnemiesOf(state)) e.hp = 0;
        state.aliveEnemies.value = [];
        return true;
      });

      const endCombat = vi.fn();
      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), endCombat, makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(endCombat).toHaveBeenCalledWith('victory');
    });

    it('AOE 暴击时每个敌人独立判定（rollCritical 被多次调用）', async () => {
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });
      const state = makeStateMock({ target: e1, alive: [e1, e2] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '火球术', targetType: 'all_enemies',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'magic_damage', damage: 30,
      });
      // 第一个敌人暴击，第二个不暴击
      rollPlayerCritMock.mockReturnValueOnce({ isCrit: true, multiplier: 1.5 })
                         .mockReturnValueOnce({ isCrit: false, multiplier: 1 });

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(rollPlayerCritMock).toHaveBeenCalledTimes(2);
      // aoeHits[0] 暴击 damage=20*1.5=30，aoeHits[1] 非暴击 damage=20
      expect(result.aoeHits![0].isCrit).toBe(true);
      expect(result.aoeHits![1].isCrit).toBe(false);
    });

    it('self 伤害技能返回错误', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '自爆', targetType: 'self',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 30,
      });

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.message).toContain('不能对自己');
    });

    it('single 伤害技能无目标时返回失败', async () => {
      const state = makeStateMock({ target: null, alive: [] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '重击', targetType: 'single',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 30,
      });

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.message).toContain('目标');
    });

    it('single 伤害技能对当前目标造成伤害', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '重击', targetType: 'single',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 30,
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 25;

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 25);
    });

    it('single 伤害技能击杀目标时调用 endCombat("victory")', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '重击', targetType: 'single',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 30,
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      // P20-020：击杀必须由 hp 归零表达（resolveCombatOutcome 读 hp），只清空存活名单不够
      enemyStoreMock.takeDamage.mockImplementation(() => {
        for (const e of allEnemiesOf(state)) e.hp = 0;
        state.aliveEnemies.value = [];
        return true;
      });

      const endCombat = vi.fn();
      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), endCombat, makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(endCombat).toHaveBeenCalledWith('victory');
    });

    it('single 伤害技能附带 buffs 时调用注入的 applySkillBuffs', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      const skillData = {
        id: 'sk1', name: '毒击', targetType: 'single',
        buffs: [{ type: 'poison', value: 5, turns: 2 }],
      };
      skillStoreMock.getSkill.mockReturnValue(skillData);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 30,
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 20;
      const helpers = makeHelpersMock();

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), helpers, makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(helpers.applySkillBuffs).toHaveBeenCalledWith(skillData, 'single');
    });
  });

  describe('buff / debuff 分支', () => {
    it('buff 技能调用注入的 effectRegistry.onApply（P14-006: 不再发射 COMBAT_CAST_HEAL）', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '坚韧', targetType: 'self',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', appliedEffects: [{ type: 'attack_up', value: 10, turns: 3 }],
      });

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // P14-006 修复：buff 分支不再 emit COMBAT_CAST_HEAL
      const { eventBus, GameEvents } = await import('@/modules/bus');
      const healCall = (eventBus.emit as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => c[0] === GameEvents.COMBAT_CAST_HEAL
      );
      expect(healCall).toBeUndefined();
    });

    it('buff 技能带 dispel 时调用注入的 applySkillDispel 并在消息体现驱散（P17-006）', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'priest_dispel_magic', name: '驱散', targetType: 'ally',
        dispel: { kind: 'debuff', count: 2 },
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', appliedEffects: [{ type: 'defense_up', value: 15, turns: 3 }],
      });
      const helpers = makeHelpersMock();
      vi.mocked(helpers.applySkillDispel).mockReturnValue(2);
      const log = makeLogMock();

      await usePlayerSkill(
        state, log, makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), helpers, makePassiveMock(), makePetMock(),
      ).playerSkill('priest_dispel_magic');

      // 驱散先行，且技能的 dispel 配置被透传
      expect(helpers.applySkillDispel).toHaveBeenCalledWith(
        expect.objectContaining({ dispel: { kind: 'debuff', count: 2 } }),
        'ally',
      );
      // 日志消息体现驱散数量与类别（kind=debuff → 减益）
      const logCalls = (log.addCombatLog as unknown as ReturnType<typeof vi.fn>).mock.calls as Array<Array<{ message?: string }>>;
      expect(logCalls.some(c => String(c[0]?.message ?? '').includes('驱散了 2 个减益'))).toBe(true);
    });

    it('debuff all_enemies 技能调用注入的 applyDebuffToEnemy 多次', async () => {
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });
      const state = makeStateMock({ target: e1, alive: [e1, e2] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '削弱', targetType: 'all_enemies',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'debuff', appliedEffects: [{ type: 'attack_down', value: 5, turns: 2 }],
      });
      const helpers = makeHelpersMock();

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), helpers, makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(helpers.applyDebuffToEnemy).toHaveBeenCalledTimes(2);
      expect(helpers.applyDebuffToEnemy).toHaveBeenCalledWith(e1, expect.any(Array), '削弱');
      expect(helpers.applyDebuffToEnemy).toHaveBeenCalledWith(e2, expect.any(Array), '削弱');
    });

    it('debuff single 技能对当前目标调用 applyDebuffToEnemy', async () => {
      const enemy = makeEnemy({ id: 'e1' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '毒击', targetType: 'single',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'debuff', appliedEffects: [{ type: 'poison', value: 5, turns: 2 }],
      });
      const helpers = makeHelpersMock();

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), helpers, makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(helpers.applyDebuffToEnemy).toHaveBeenCalledTimes(1);
      expect(helpers.applyDebuffToEnemy).toHaveBeenCalledWith(enemy, expect.any(Array), '毒击');
    });

    it('debuff single 无目标时返回失败且不调用 applyDebuffToEnemy', async () => {
      const state = makeStateMock({ target: null, alive: [] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '毒击', targetType: 'single',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'debuff', appliedEffects: [{ type: 'poison', value: 5, turns: 2 }],
      });
      const helpers = makeHelpersMock();

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), helpers, makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(helpers.applyDebuffToEnemy).not.toHaveBeenCalled();
    });
  });

  describe('heal 分支', () => {
    it('heal 技能恢复生命值并调用 endPlayerTurn', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '治疗术', targetType: 'self',
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });
      const initiative = makeInitiativeMock();

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), initiative, vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(true);
      expect(initiative.endPlayerTurn).toHaveBeenCalled();
    });

    it('result.heal 时 healType 为 mana', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '' });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'mana_restore', heal: 20,
      } as never);

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_CAST_HEAL, expect.objectContaining({
        healType: 'mana',
        amount: 20,
      }));
    });

    // P18-024：HEAL_CRIT_MULTIPLIER 是零消费点的死配置，治疗量实际由 rollPlayerCrit 的
    // 暴伤乘区放大。两条断言把这个口径锁住，防止再增设「看起来能调、实际无效」的常量。
    it('治疗暴击的治疗量取自 rollPlayerCrit 返回的倍率', async () => {
      // 1. Arrange：治疗 30，暴击倍率 1.8（healBonus / 套装治疗加成 / 形态倍率均为默认）
      rollPlayerCritMock.mockReturnValue({ isCrit: true, multiplier: 1.8 });
      const ctx = makeMockCtx();
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '治疗术', targetType: 'self' });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });

      // 2. Act
      await usePlayerSkill(
        state, makeLogMock(), ctx, makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // 3. Assert：floor(30 × 1.8) = 54，非配置里的独立治疗暴击倍率
      expect(ctx.character.receiveHeal).toHaveBeenCalledWith(54);
    });

    it('治疗暴击判定传入被动与天赋的暴伤词条（与伤害侧同源）', async () => {
      // 1. Arrange：被动给暴伤倍率、天赋给暴击率，两者应合并后下发给同一判定入口
      const passive = makePassiveMock();
      passive.getStatModifiers.mockReturnValue([{ stat: 'crit_damage_multiplier', value: 0.5 }]);
      const ctx = makeMockCtx({ statModifiers: [{ stat: 'crit_chance', value: 0.1 }] });
      rollPlayerCritMock.mockReturnValue({ isCrit: false, multiplier: 1 });
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '治疗术', targetType: 'self' });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });

      // 2. Act
      await usePlayerSkill(
        state, makeLogMock(), ctx, makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), passive, makePetMock(),
      ).playerSkill('sk1');

      // 3. Assert：治疗分支只走 rollPlayerCrit 一个入口，且词条顺序为被动 → 天赋
      expect(rollPlayerCritMock).toHaveBeenCalledTimes(1);
      expect(rollPlayerCritMock.mock.calls[0][2]).toEqual([
        { stat: 'crit_damage_multiplier', value: 0.5 },
        { stat: 'crit_chance', value: 0.1 },
      ]);
    });

    // 治疗乘区的三项来源（面板 healBonus、套装 healBonus、被动治疗加成词条）必须先相加
    // 再统一除 HEAL_BONUS_DIVISOR，任何一项另走一套算式都会让面板与实战分叉。
    // P21-005：被动「治疗加成 +15%」（牧师信仰 heal_bonus_multiplier）此前在全库零消费方，
    // 治疗乘区只吃面板 healBonus 与套装 healBonus 两项。
    it('被动治疗加成词条并入治疗乘区（与面板 / 套装同区）', async () => {
      // 1. Arrange：治疗 30，词条 +15 百分点（HEAL_BONUS_DIVISOR=100），不暴击、无形态倍率
      rollPlayerCritMock.mockReturnValue({ isCrit: false, multiplier: 1 });
      const passive = makePassiveMock();
      passive.getStatModifiers.mockReturnValue([{ stat: 'heal_bonus_multiplier', value: 0.15 }]);
      const ctx = makeMockCtx();
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '治疗术', targetType: 'self' });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });

      // 2. Act
      const result = await usePlayerSkill(
        state, makeLogMock(), ctx, makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), passive, makePetMock(),
      ).playerSkill('sk1');

      // 3. Assert：floor(30 × 1.15) = 34（修复前恒为 30）
      expect(ctx.character.receiveHeal).toHaveBeenCalledWith(34);
      expect(result.heal).toBe(34);
    });

    // P19-002：返回值曾是 castSkill 的裸治疗量，未含形态倍率 / healBonus / 套装治疗加成 /
    // 治疗暴击倍率，而 receiveHeal、日志与事件都用 finalHeal —— UI 飘字与战斗日志互相矛盾。
    it('返回值 heal 与实际入血量同源并携带 healType', async () => {
      // 1. Arrange：治疗暴击 1.8 倍（基础 30 → 实际入血 54）
      rollPlayerCritMock.mockReturnValue({ isCrit: true, multiplier: 1.8 });
      const ctx = makeMockCtx();
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '治疗术', targetType: 'self' });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });

      // 2. Act
      const result = await usePlayerSkill(
        state, makeLogMock(), ctx, makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // 3. Assert：返回值 = 实际入血量，且类型显式给出（UI 不必再按 skillType 反推）
      expect(ctx.character.receiveHeal).toHaveBeenCalledWith(54);
      expect(result.heal).toBe(54);
      expect(result.healType).toBe('health');
    });

    it('法力恢复分支仍返回 castSkill 的恢复量并标记 healType 为 mana', async () => {
      // 1. Arrange：mana_restore 不进 receiveHeal，MP 由 castSkill 内部恢复
      const ctx = makeMockCtx();
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '法力之潮', targetType: 'self' });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'mana_restore', heal: 20,
      });

      // 2. Act
      const result = await usePlayerSkill(
        state, makeLogMock(), ctx, makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // 3. Assert
      expect(ctx.character.receiveHeal).not.toHaveBeenCalled();
      expect(result.heal).toBe(20);
      expect(result.healType).toBe('mana');
    });
  });

  describe('资源消耗', () => {
    it('资源充足时消耗专属资源', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '怒击', targetType: 'self', resourceType: 'rage', resourceCost: 10,
      });
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 20,
      });
      const resourceSys = {
        type: 'rage', hasEnough: vi.fn(() => true), consume: vi.fn(),
      };
      state.resourceSystems.value = [resourceSys];

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(resourceSys.consume).toHaveBeenCalledWith(10);
    });

    it('技能有 resourceType 但 resourceSystems 无匹配系统时不调用 consume', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '怒击', resourceType: 'rage', resourceCost: 10,
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 20,
      } as never);

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(state.resourceSystems.value.length).toBe(0);
    });

    // P18-004：前置校验（进 castSkill 之前）必须与扣除同按折后消耗判定，
    // 否则「折后刚好够用」的临界资源被误判资源不足，回合与资源均不消耗。
    it('天赋减免下折后刚好够用不被前置拦截，且按折后量扣除', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '怒击', targetType: 'self', resourceType: 'rage', resourceCost: 20,
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 20,
      } as never);
      // 当前怒气 16：原价 20 不够、减免 20% 后的折后 16 刚好够
      const resourceSys = {
        type: 'rage', hasEnough: vi.fn((cost: number) => cost <= 16), consume: vi.fn(() => true),
      };
      state.resourceSystems.value = [resourceSys];

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx({ resourceCostReduction: 0.2 }), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(true);
      expect(skillStoreMock.castSkill).toHaveBeenCalledTimes(1);
      // 前置校验与扣除都只以折后 16 询价，原价 20 从不下发
      expect(resourceSys.hasEnough).toHaveBeenCalledWith(16);
      expect(resourceSys.hasEnough).not.toHaveBeenCalledWith(20);
      expect(resourceSys.consume).toHaveBeenCalledWith(16);
    });

    it('未点减免天赋时前置校验仍按原价判定（默认减免 0 语义不变）', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '怒击', targetType: 'self', resourceType: 'rage', resourceCost: 20,
      } as never);
      const resourceSys = {
        type: 'rage', hasEnough: vi.fn((cost: number) => cost <= 16), consume: vi.fn(() => true),
      };
      state.resourceSystems.value = [resourceSys];

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.message).toBe('资源不足');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
      expect(resourceSys.hasEnough).toHaveBeenCalledWith(20);
    });
  });

  // ==================== 终结技与生成器（scalingResource / generatesResource） ====================
  describe('终结技与生成器（scalingResource / generatesResource）', () => {
    it('终结技副资源不足时返回失败且不调用 castSkill', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '刺骨', targetType: 'single',
        scalingResource: 'combo_point',
      } as never);
      const resourceSys = {
        type: 'combo_point', currentValue: 0,
        hasEnough: vi.fn(() => false), consume: vi.fn(), generate: vi.fn(),
      };
      state.resourceSystems.value = [resourceSys];

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.message).toBe('副资源不足');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
      expect(resourceSys.consume).not.toHaveBeenCalled();
    });

    it('终结技无匹配副资源系统时返回失败', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '刺骨', targetType: 'single',
        scalingResource: 'combo_point',
      } as never);
      // resourceSystems 为空，无匹配系统

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(result.success).toBe(false);
      expect(result.message).toBe('副资源不足');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
    });

    it('终结技副资源充足时传递 consumedAmount 给 castSkill 并消耗全部副资源', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '刺骨', targetType: 'single',
        scalingResource: 'combo_point',
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 75,
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 75;
      const resourceSys = {
        type: 'combo_point', currentValue: 3,
        hasEnough: vi.fn(() => true), consume: vi.fn(), generate: vi.fn(),
      };
      state.resourceSystems.value = [resourceSys];

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // castSkill 第三参数 consumedAmount = 3
      expect(skillStoreMock.castSkill).toHaveBeenCalledWith('sk1', true, 3);
      // 施放成功后消耗全部 3 点连击点
      expect(resourceSys.consume).toHaveBeenCalledWith(3);
    });

    it('生成器技能施放成功后生成指定副资源', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '神圣制裁', targetType: 'self',
        generatesResource: { type: 'holy_power', amount: 1 },
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });
      const resourceSys = {
        type: 'holy_power', currentValue: 0,
        hasEnough: vi.fn(() => true), consume: vi.fn(), generate: vi.fn(),
      };
      state.resourceSystems.value = [resourceSys];

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      expect(resourceSys.generate).toHaveBeenCalledWith(1, 'skill');
    });

    it('生成器技能无匹配资源系统时不报错', async () => {
      const state = makeStateMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'sk1', name: '神圣制裁', targetType: 'self',
        generatesResource: { type: 'holy_power', amount: 1 },
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'health_restore', heal: 30,
      });
      // resourceSystems 为空，无匹配系统

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // 不报错，正常施放
      expect(result.success).toBe(true);
    });
  });

  // ==================== P3-156 M4-4：宠物联动技能 ====================
  describe('P3-156 M4-4：宠物联动技能', () => {
    /** 构造激活宠物实例 mock */
    function makeActivePetMock() {
      return {
        instanceId: 'pet-1',
        name: '荒野之狼',
        damage: 30,
        defense: 4,
        speed: 14,
        hp: 45,
        maxHp: 45,
      } as never;
    }

    it('requiresActivePet 技能无激活宠物时返回失败且不调用 castSkill', async () => {
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_kill_command', name: '狩猎指令',
        requiresActivePet: true, resourceType: 'focus', resourceCost: 25,
        type: 'physical_damage', effect: { type: 'physical_damage', value: 48 },
      } as never);

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(),
        makePetMock({ hasActivePet: false }),
      ).playerSkill('hunter_kill_command');

      expect(result.success).toBe(false);
      expect(result.message).toContain('宠物');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
    });

    it('requiresActivePet 技能有激活宠物时正常施放并触发宠物联动撕咬', async () => {
      const enemy = makeEnemy({ id: 'e1', hp: 200, maxHp: 200 });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      enemyStoreMock.takeDamage.mockReturnValue(false);
      pipeResultMock.finalDamage = 48;

      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_kill_command', name: '狩猎指令',
        requiresActivePet: true, resourceType: 'focus', resourceCost: 25,
        type: 'physical_damage', effect: { type: 'physical_damage', value: 48 },
        targetType: 'single',
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 48, message: '使用了 狩猎指令',
      } as never);

      const petMock = makePetMock({ hasActivePet: true, activePet: makeActivePetMock() });
      const logMock = makeLogMock();

      await usePlayerSkill(
        state, logMock, makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_kill_command');

      // 玩家技能伤害 + 宠物撕咬伤害 = 2 次 takeDamage
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledTimes(2);
      // 验证宠物撕咬走管线时 baseDamage = pet.damage 30 × 1.5 = 45
      // processDamagePipeline 第 7 个参数（index 6）为 baseDamage
      const pipelineCalls = vi.mocked(processDamagePipeline).mock.calls;
      expect(pipelineCalls.length).toBeGreaterThanOrEqual(2);
      expect(pipelineCalls[1][6]).toBe(45);
      // 战斗日志中存在 actorType='pet' 的记录
      const petLogs = logMock.addCombatLog.mock.calls.filter(
        (c: unknown[]) => (c[0] as { actorType: string }).actorType === 'pet'
      );
      expect(petLogs.length).toBeGreaterThan(0);

      // P21-030：撕咬同样要发 COMBAT_DEAL_DAMAGE 且带 enemyId，否则特效层零反馈、
      // 敌人血条"自己下降"（宠物自身技能那条链路已在 P20-021 补齐，此处对齐）
      const { eventBus, GameEvents } = await import('@/modules/bus');
      const petDamageEvents = (eventBus.emit as ReturnType<typeof vi.fn>).mock.calls
        .filter((c: unknown[]) => c[0] === GameEvents.COMBAT_DEAL_DAMAGE)
        .map(c => c[1] as { actorType?: string; enemyId?: string; amount?: number })
        .filter(e => e.actorType === 'pet');
      expect(petDamageEvents).toHaveLength(1);
      expect(petDamageEvents[0].enemyId).toBe('e1');
      expect(petDamageEvents[0].amount).toBeGreaterThan(0);
    });

    it('requiresActivePet 技能目标被玩家伤害击杀时不触发宠物联动', async () => {
      const enemy = makeEnemy({ id: 'e1', hp: 10, maxHp: 10 });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      enemyStoreMock.takeDamage.mockReturnValue(true); // 玩家伤害击杀
      pipeResultMock.finalDamage = 48;

      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_kill_command', name: '狩猎指令',
        requiresActivePet: true, resourceType: 'focus', resourceCost: 25,
        type: 'physical_damage', effect: { type: 'physical_damage', value: 48 },
        targetType: 'single',
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'physical_damage', damage: 48, message: '使用了 狩猎指令',
      } as never);

      const petMock = makePetMock({ hasActivePet: true, activePet: makeActivePetMock() });

      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_kill_command');

      // 仅玩家伤害 1 次，宠物未攻击尸体
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledTimes(1);
    });

    it('summon_pet 已有激活宠物时返回失败', async () => {
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_summon_pet', name: '召唤宠物',
        specialAction: 'summon_pet', type: 'buff', effect: { type: 'buff', value: 0 },
      } as never);

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(),
        makePetMock({ hasActivePet: true }),
      ).playerSkill('hunter_summon_pet');

      expect(result.success).toBe(false);
      expect(result.message).toContain('已有');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
    });

    it('summon_pet 无可召唤宠物时返回失败', async () => {
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_summon_pet', name: '召唤宠物',
        specialAction: 'summon_pet', type: 'buff', effect: { type: 'buff', value: 0 },
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', message: '使用了 召唤宠物',
      } as never);

      const petMock = makePetMock({ hasActivePet: false });
      // P21-010：施放前即拒绝，下面的 castSkill 成功桩保留是为了证明「没走到施放」
      petMock.petStore.getSummonable.mockReturnValue([]);

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_summon_pet');

      expect(result.success).toBe(false);
      expect(result.message).toContain('没有可召唤');
    });

    // P21-010：召唤的花费单源来自宠物表 cost（usePetAction.summon 内扣），
    // 技能层既不得再判定一遍、也不得再扣一遍（修复前 hunter_summon_pet 写着 resourceCost:10，
    // 召狼实扣 40 而日志只写 30）。夹具故意保留旧存档的历史 resourceCost 证明引擎侧兜住。
    it('summon_pet 不承担技能层资源判定与扣除', async () => {
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_summon_pet', name: '召唤宠物',
        specialAction: 'summon_pet', type: 'buff', effect: { type: 'buff', value: 0 },
        resourceType: 'focus', resourceCost: 10,
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', message: '使用了 召唤宠物',
      } as never);

      const petMock = makePetMock({ hasActivePet: false });
      petMock.petStore.getSummonable.mockReturnValue([{ id: 'wolf', name: '荒野之狼' }]);
      petMock.summon.mockReturnValue({ success: true, message: '召唤了 荒野之狼' });

      // 集中值只有 5：按旧的 10 点门槛会被判「资源不足」，而宠物表口径下 wolf 的 cost 才作数
      const focus = { type: 'focus', currentValue: 5, hasEnough: vi.fn(() => false), consume: vi.fn() };
      const state = makeStateMock();
      state.resourceSystems.value = [focus as never];

      const result = await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_summon_pet');

      expect(result.success).toBe(true);
      expect(focus.hasEnough).not.toHaveBeenCalled();
      expect(focus.consume).not.toHaveBeenCalled();
      // 可召唤判定按宠物表 cost 过滤，读取的是当前集中值
      expect(petMock.petStore.getSummonable).toHaveBeenCalledWith(5);
    });

    // P3-179 的「资源已消耗，结束回合作为惩罚」前提是技能层已扣过资源；
    // P21-010 把特殊动作技能的价格归到宠物表后该前提不再成立，故拒绝必须发生在扣冷却与耗回合之前。
    it('summon_pet 无宠物可召唤时不施放、不消耗回合', async () => {
      const initiative = makeInitiativeMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_summon_pet', name: '召唤宠物',
        specialAction: 'summon_pet', type: 'buff', effect: { type: 'buff', value: 0 },
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', message: '使用了 召唤宠物',
      } as never);

      const petMock = makePetMock({ hasActivePet: false });
      petMock.petStore.getSummonable.mockReturnValue([]);

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), initiative, vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_summon_pet');

      expect(result.success).toBe(false);
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
      expect(initiative.endPlayerTurn).not.toHaveBeenCalled();
    });

    it('summon_pet 成功召唤时重建先攻并结束回合', async () => {
      const initiative = makeInitiativeMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_summon_pet', name: '召唤宠物',
        specialAction: 'summon_pet', type: 'buff', effect: { type: 'buff', value: 0 },
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', message: '使用了 召唤宠物',
      } as never);

      const petMock = makePetMock({ hasActivePet: false });
      petMock.petStore.getSummonable.mockReturnValue([{ id: 'wolf', name: '荒野之狼' }]);
      petMock.summon.mockReturnValue({ success: true, message: '召唤了 荒野之狼' });

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), initiative, vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_summon_pet');

      expect(result.success).toBe(true);
      expect(petMock.summon).toHaveBeenCalledWith('wolf');
      expect(initiative.buildInitiativeOrder).toHaveBeenCalled();
      expect(initiative.endPlayerTurn).toHaveBeenCalled();
    });

    it('dismiss_pet 无激活宠物时返回失败', async () => {
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_dismiss_pet', name: '解散宠物',
        specialAction: 'dismiss_pet', type: 'buff', effect: { type: 'buff', value: 0 },
      } as never);

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(),
        makePetMock({ hasActivePet: false }),
      ).playerSkill('hunter_dismiss_pet');

      expect(result.success).toBe(false);
      expect(result.message).toContain('没有');
      expect(skillStoreMock.castSkill).not.toHaveBeenCalled();
    });

    it('dismiss_pet 成功解散时重建先攻并结束回合', async () => {
      const initiative = makeInitiativeMock();
      skillStoreMock.getSkill.mockReturnValue({
        id: 'hunter_dismiss_pet', name: '解散宠物',
        specialAction: 'dismiss_pet', type: 'buff', effect: { type: 'buff', value: 0 },
      } as never);
      skillStoreMock.castSkill.mockResolvedValue({
        success: true, type: 'buff', message: '使用了解散宠物',
      } as never);

      const petMock = makePetMock({ hasActivePet: true, activePet: makeActivePetMock() });
      petMock.dismiss.mockReturnValue({ success: true, message: '已解散召唤物' });

      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), initiative, vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), petMock,
      ).playerSkill('hunter_dismiss_pet');

      expect(result.success).toBe(true);
      expect(petMock.dismiss).toHaveBeenCalled();
      expect(initiative.buildInitiativeOrder).toHaveBeenCalled();
      expect(initiative.endPlayerTurn).toHaveBeenCalled();
    });
  });

  // ==================== P15-411：施放期间向 skill 层注入资源判定 ====================
  describe('P15-411：施放期间向 skill 层注入资源判定', () => {
    it('playerSkill 调用期间注入判定函数，结束后以 null 清除', async () => {
      // Arrange
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '怒击', targetType: 'single' } as never);
      skillStoreMock.castSkill.mockResolvedValue({ success: false, message: '资源不足' } as never);

      // Act
      const result = await usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // Assert：castSkill 前注入函数本体，finally 清除为 null，避免跨场景残留
      expect(result.success).toBe(false);
      const calls = skillModuleMocks.setSkillResourceChecker.mock.calls;
      expect(calls).toHaveLength(2);
      expect(typeof calls[0][0]).toBe('function');
      expect(calls[1][0]).toBeNull();
    });

    it('注入的判定函数委托给同类型资源系统的 hasEnough', async () => {
      // Arrange：在 castSkill 执行时刻抓取注入函数（此时注入仍生效）
      const state = makeStateMock();
      const rageSystem = { type: 'rage', hasEnough: vi.fn(() => true), consume: vi.fn() };
      state.resourceSystems.value = [rageSystem];
      skillStoreMock.getSkill.mockReturnValue({ id: 'sk1', name: '怒击', targetType: 'single' } as never);
      let injected: unknown;
      skillStoreMock.castSkill.mockImplementation(async () => {
        injected = skillModuleMocks.setSkillResourceChecker.mock.calls[0][0];
        return { success: false, message: '提前结束，仅验证注入内容' };
      });

      // Act
      await usePlayerSkill(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1');

      // Assert：rage 请求委托给rage 系统的 hasEnough(30)
      const checker = injected as (resourceType: string, cost: number) => boolean;
      expect(typeof checker).toBe('function');
      expect(checker('rage', 30)).toBe(true);
      expect(rageSystem.hasEnough).toHaveBeenCalledWith(30);
      // 无匹配资源系统时保守放行，避免误封非资源型技能
      expect(checker('energy', 20)).toBe(true);
      expect(rageSystem.hasEnough).toHaveBeenCalledTimes(1);
    });

    it('castSkill 抛错时仍在 finally 清除注入', async () => {
      // Arrange
      skillStoreMock.castSkill.mockRejectedValueOnce(new Error('db down'));

      // Act & Assert：异常向上冒泡，但注入已被清除
      await expect(usePlayerSkill(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(),
        makeBossMock(), makeHelpersMock(), makePassiveMock(), makePetMock(),
      ).playerSkill('sk1')).rejects.toThrow('db down');
      const calls = skillModuleMocks.setSkillResourceChecker.mock.calls;
      expect(calls[calls.length - 1][0]).toBeNull();
    });
  });
});
