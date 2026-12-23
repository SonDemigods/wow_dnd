/**
 * @fileoverview 先攻排序与回合推进 Composable（useInitiative）单元测试
 *
 * 覆盖 useInitiative 的：
 * 1. assignEnemyPositions：纯函数，3×2 网格位置分配
 *    - Boss 优先后排
 *    - 普通敌人优先前排，溢出后排
 * 2. advanceTurn：先攻索引推进 + turnCount 累加（回绕到 0 时）
 * 3. toggleCombatSpeed：1x ↔ 2x 切换
 * 4. buildInitiativeOrder / advanceToNextUnit / endPlayerTurn：smoke test
 *    - 验证返回值结构正确
 *    - 验证基本状态变更（不深入复杂业务逻辑）
 *
 * Mock 策略：
 *  - useCharacterStore / useSkillStore mock 模块（内部调用）
 *  - eventBus / boss engine mock 模块（避免触发真实事件/引擎）
 *  - state / log / enemyAction / boss / passive 构造 minimal mock
 *  - endCombat 直接传入 vi.fn()
 */
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { ref, computed } from 'vue';
import { useInitiative } from '@/modules/combat/composables/useInitiative';
import { createEmptyContainer, type EffectContainer } from '@/modules/combat/effects';
import { processBossPhaseMechanics, applyPhaseStats } from '@/modules/boss/engine';
import { wrapAsBossInstance } from '@/modules/boss/service';
import type { EnemyInstance, BossPhase } from '@/modules/enemy/types';
import type { CombatResult, CombatPartyUnit } from '@/modules/combat/types';
import type { Stats } from '@/modules/character/types';
import type { ICombatContext } from '@/modules/combat/combatContext';

// mock characterStore
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: vi.fn(() => ({
    name: '英雄',
    effectiveStats: { dex: 10 } as never,
    attributes: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 } as never,
    hp: 100,
    maxHp: 100,
  })),
}));

// mock skillStore（advanceToNextUnit 中调用 tickCooldowns）
vi.mock('@/modules/skill/store', () => ({
  useSkillStore: vi.fn(() => ({ tickCooldowns: vi.fn() })),
}));

// mock enemyStore
vi.mock('@/modules/enemy/store', () => ({
  useEnemyStore: vi.fn(() => ({ getEnemyById: vi.fn(() => null) })),
}));

// mock eventBus 避免触发真实监听器
vi.mock('@/modules/bus', () => ({
  eventBus: { emit: vi.fn() },
  GameEvents: {
    COMBAT_TURN_END: 'combat:turn:end',
    COMBAT_PLAYER_TURN: 'combat_player_turn',
    COMBAT_BOSS_PHASE: 'combat_boss_phase',
  },
}));

// mock boss engine 避免触发真实阶段机制
vi.mock('@/modules/boss/engine', () => ({
  processBossPhaseMechanics: vi.fn(),
  applyPhaseStats: vi.fn(),
}));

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

/**
 * 用例创建过的 state 登记表（afterEach 清理敌人回合计时器用，见该处注释）
 */
const createdStates: Array<{ turnTimerId: { value: number | null } }> = [];

function makeStateMock() {
  const mock: Record<string, unknown> = {
    state: ref<'idle' | 'fighting' | 'victory' | 'defeat' | 'flee'>('fighting'),
    enemyIds: ref<string[]>([]),
    targetEnemyId: ref<string | null>(null),
    turn: ref<'player' | 'enemy'>('player'),
    turnCount: ref(0),
    combatId: ref('combat-1'),
    combatLogs: ref<unknown[]>([]),
    combatResult: ref<CombatResult | null>(null),
    expGained: ref(0),
    goldGained: ref(0),
    initiativeOrder: ref<string[]>([]),
    currentInitiativeIndex: ref(0),
    combatSpeed: ref<1 | 2>(1),
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref<Record<string, EffectContainer>>({}),
    enemyPositions: ref<Record<string, { row: 'front' | 'back'; col: number }>>({}),
    // P20-013：advanceToNextUnit 每轮开始释放死者站位，mock 只需提供同名入口
    pruneEnemyPositions: vi.fn(() => 0),
    bossPhaseManagers: new Map<string, unknown>(),
    bossInstances: new Map(),
    resourceSystems: ref<unknown[]>([]),
    effectRegistry: {
      reduceSum: vi.fn(() => 0),
      tickAll: vi.fn(() => ({ expiredIds: [], dotDamage: 0, regenAmount: 0 })),
      getDisabledActions: vi.fn(() => ({ skipTurn: false, types: [] })),
    },
    enemies: computed<EnemyInstance[]>(() => []),
    hasBossEnemy: computed(() => false),
    turnTimerId: ref<number | null>(null),
    // N1：联机队友单位。单人 mock 恒为空数组——真实 store 里先攻序 / 速度 / 回合推进
    // 三处的队友分支全部由 `partyUnits` 守卫，空数组即逐帧复现单人路径。
    partyUnits: ref<CombatPartyUnit[]>([]),
    findPartyUnit: (unitId: string) =>
      (mock.partyUnits as { value: CombatPartyUnit[] }).value.find(u => u.id === unitId)
  };
  // N1：与真实 store 同源派生（= partyUnits.filter(alive && hp > 0)），
  // 用例覆盖 mock.partyUnits 后本派生自动跟随，避免两份队友列表各自维护而失真。
  mock.alivePartyUnits = computed(() =>
    (mock.partyUnits as { value: CombatPartyUnit[] }).value.filter(u => u.alive && u.hp > 0)
  );
  // P21-032：aliveEnemies 与真实 store 保持同源派生（= enemies.filter(hp > 0)）。
  // 用惰性 computed 读取 mock.enemies，用例覆盖 state.enemies 后本派生自动跟随，
  // 避免 mock 内两份敌人列表各自维护而失真（真实 store 从不允许二者不一致）。
  mock.aliveEnemies = computed(() =>
    (mock.enemies as { value: EnemyInstance[] }).value.filter(e => e.hp > 0)
  );
  // N6：outcomeEnemies 与真实 store 同源（胜负判定集合，无客侧宠物时恒等 enemies）。
  // 同样用惰性 computed 读取 mock.enemies，用例覆盖 state.enemies 后自动跟随。
  mock.outcomeEnemies = computed(() => (mock.enemies as { value: EnemyInstance[] }).value);
  createdStates.push(mock as unknown as { turnTimerId: { value: number | null } });
  return mock as never;
}

afterEach(() => {
  // 敌人回合经 `advanceToNextUnit` 内的真实 `setTimeout`（500 / combatSpeed ms）延迟执行。
  // 很多用例只断言到「已排期」就结束，那颗计时器会在**后续别的文件**跑到时才点火：
  // 轻则空跑一回合污染 EventBus 与日志，重则在套装钩子只给了局部桩的用例里
  // 抛 `setBonusHooks?.onTurnStart is not a function`，被 vitest 记成 unhandled error，
  // 把整条门禁的退出码顶成 1（用例仍然全绿，CI 却红）。
  // 逐颗清掉登记表里的延迟器，本文件的所有用例都不再把计时器留给下一个文件。
  for (const state of createdStates.splice(0)) {
    if (state.turnTimerId.value !== null) {
      clearTimeout(state.turnTimerId.value);
      state.turnTimerId.value = null;
    }
  }
});

function makeLogMock() {
  return {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(() => ({ ownerId: 'player', ownerType: 'player', baseStats: { speed: 0 }, currentHp: 100, maxHp: 100 })),
    createEnemyEffectContext: vi.fn(() => ({ ownerId: 'e1', ownerType: 'enemy', baseStats: { speed: 0 }, currentHp: 50, maxHp: 50 })),
  } as never;
}

/** 构造 ICombatContext mock（character/skill/enemy 域字段供 useInitiative 实际使用） */
function makeMockCtx(opts: {
  characterEffectiveStats?: Partial<Stats>;
} = {}): ICombatContext {
  return {
    character: {
      name: '英雄',
      classId: 'warrior',
      hp: 100,
      maxHp: 100,
      attributes: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 } as never,
      effectiveStats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...opts.characterEffectiveStats } as never,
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
      setAiStrategy: vi.fn(),
      receiveHeal: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: vi.fn() },
    inventory: { useItem: vi.fn(), getItemInfo: vi.fn(), addItem: vi.fn() },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [] },
    // P12-006 修复：测试更新 — 补充 form 域
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;
}

function makeEnemyActionMock() {
  return {
    enemyAction: vi.fn(),
    applyEnemyDamageToPlayer: vi.fn(),
    enemyBasicAttack: vi.fn(),
    enemyAttackWithSkill: vi.fn(),
    getStrategy: vi.fn(),
  } as never;
}

function makeBossMock() {
  return {
    initBossFeatures: vi.fn(),
    applyMechanicEffect: vi.fn(),
    scaleBossEffectValue: vi.fn(),
    // P17-020：敌方回合击杀需 Boss 复活判定
    checkBossRevive: vi.fn(() => false),
  } as never;
}

function makePassiveMock() {
  return {
    loadPassives: vi.fn(),
    onCombatStart: vi.fn(),
    onTurnStart: vi.fn(),
    onAttack: vi.fn(),
    onDamaged: vi.fn(),
    onKill: vi.fn(),
    getPassives: vi.fn(() => []),
    getDamageReduction: vi.fn(() => 0),
    getStatModifiers: vi.fn(() => []),
  } as never;
}

// ==================== 测试用例 ====================

describe('useInitiative - 先攻排序与回合推进 Composable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // -------------------- assignEnemyPositions（纯函数） --------------------

  describe('assignEnemyPositions：3×2 网格位置分配', () => {
    it('Boss 优先占后排，普通敌人优先填前排', () => {
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const boss = makeEnemy({ id: 'boss-1', isBoss: true });
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2' });

      init.assignEnemyPositions([boss, e1, e2]);

      const positions = state.enemyPositions.value;
      // Boss 在后排
      expect(positions['boss-1'].row).toBe('back');
      // 普通敌人在前排
      expect(positions['e1'].row).toBe('front');
      expect(positions['e2'].row).toBe('front');
    });

    it('前排满后普通敌人填后排', () => {
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const enemies = [
        makeEnemy({ id: 'e1' }),
        makeEnemy({ id: 'e2' }),
        makeEnemy({ id: 'e3' }),
        makeEnemy({ id: 'e4' }), // 前排满，应进后排
      ];
      init.assignEnemyPositions(enemies);

      const positions = state.enemyPositions.value;
      expect(positions['e1'].row).toBe('front');
      expect(positions['e2'].row).toBe('front');
      expect(positions['e3'].row).toBe('front');
      expect(positions['e4'].row).toBe('back');
    });

    it('多个 Boss 各占后排一个位置', () => {
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const b1 = makeEnemy({ id: 'b1', isBoss: true });
      const b2 = makeEnemy({ id: 'b2', isBoss: true });

      init.assignEnemyPositions([b1, b2]);

      expect(state.enemyPositions.value['b1'].row).toBe('back');
      expect(state.enemyPositions.value['b2'].row).toBe('back');
      // col 互不相同
      expect(state.enemyPositions.value['b1'].col).not.toBe(state.enemyPositions.value['b2'].col);
    });

    it('空敌人列表时位置映射为空对象', () => {
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.assignEnemyPositions([]);

      expect(state.enemyPositions.value).toEqual({});
    });

    it('每个敌人 col ∈ {0, 1, 2}', () => {
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const enemies = Array.from({ length: 6 }, (_, i) =>
        makeEnemy({ id: `e${i}`, isBoss: i < 2 })
      );
      init.assignEnemyPositions(enemies);

      for (const e of enemies) {
        const pos = state.enemyPositions.value[e.id];
        expect(pos.row).toMatch(/^(front|back)$/);
        expect(pos.col).toBeGreaterThanOrEqual(0);
        expect(pos.col).toBeLessThanOrEqual(2);
      }
    });
  });

  // -------------------- advanceTurn --------------------

  describe('advanceTurn：先攻索引推进', () => {
    it('推进索引并返回当前行动者', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1', 'e2'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const result = init.advanceTurn();

      expect(state.currentInitiativeIndex.value).toBe(1);
      expect(result.unitId).toBe('e1');
      expect(result.isPlayer).toBe(false);
    });

    it('索引回绕到 0 时 turnCount +1', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      state.turnCount.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const result = init.advanceTurn();

      expect(state.currentInitiativeIndex.value).toBe(0);
      expect(state.turnCount.value).toBe(1);
      expect(result.unitId).toBe('player');
      expect(result.isPlayer).toBe(true);
    });

    it('识别玩家单位（unitId === "player"）', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const r1 = init.advanceTurn();
      expect(r1.isPlayer).toBe(false);

      state.currentInitiativeIndex.value = 0;
      const r2 = init.advanceTurn();
      // 推进到 e1
      expect(r2.isPlayer).toBe(false);
    });
  });

  // -------------------- toggleCombatSpeed --------------------

  describe('toggleCombatSpeed：1x ↔ 2x 切换', () => {
    it('1 → 2', () => {
      const state = makeStateMock();
      state.combatSpeed.value = 1;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.toggleCombatSpeed();

      expect(state.combatSpeed.value).toBe(2);
    });

    it('2 → 1', () => {
      const state = makeStateMock();
      state.combatSpeed.value = 2;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.toggleCombatSpeed();

      expect(state.combatSpeed.value).toBe(1);
    });

    it('多次切换在 1 和 2 间循环', () => {
      const state = makeStateMock();
      state.combatSpeed.value = 1;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.toggleCombatSpeed();
      expect(state.combatSpeed.value).toBe(2);
      init.toggleCombatSpeed();
      expect(state.combatSpeed.value).toBe(1);
      init.toggleCombatSpeed();
      expect(state.combatSpeed.value).toBe(2);
    });
  });

  // -------------------- buildInitiativeOrder（smoke test） --------------------

  describe('buildInitiativeOrder：构建先攻顺序（smoke test）', () => {
    it('按速度降序排列玩家与敌人，结果写入 initiativeOrder', () => {
      const state = makeStateMock();
      // 模拟 enemies 计算属性返回敌人列表
      const e1 = makeEnemy({ id: 'e1', stats: { str: 5, dex: 8, con: 5, int: 5, wis: 5, cha: 5 } });
      const e2 = makeEnemy({ id: 'e2', stats: { str: 5, dex: 3, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [e1, e2]);
      // 玩家速度：effectiveStats.dex(10) + speedMod(0) = 10
      state.initiativeOrder.value = [];

      // buildInitiativeOrder 已改为无参函数：玩家速度从 ctx.character.effectiveStats 读取
      const ctx = makeMockCtx({ characterEffectiveStats: { dex: 10 } });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // 期望顺序：player(10) > e1(8) > e2(3)
      expect(state.initiativeOrder.value).toEqual(['player', 'e1', 'e2']);
      // currentInitiativeIndex 设为 player 的位置
      expect(state.currentInitiativeIndex.value).toBe(0);
    });

    it('玩家速度最高时排在第一位', () => {
      const state = makeStateMock();
      const slowEnemy = makeEnemy({ id: 'slow', stats: { str: 5, dex: 2, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [slowEnemy]);

      // buildInitiativeOrder 已改为无参函数：玩家速度从 ctx.character.effectiveStats 读取
      const ctx = makeMockCtx({ characterEffectiveStats: { dex: 15 } });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());
      init.buildInitiativeOrder();

      expect(state.initiativeOrder.value[0]).toBe('player');
    });

    it('P21-032：重建时不把已死敌人重新纳入先攻序（尸体不占顺位）', () => {
      const state = makeStateMock();
      // 尸体速度刻意最高：若能进入待行动后缀，必然被排到存活敌人之前
      const corpse = makeEnemy({ id: 'corpse', hp: 0, stats: { str: 5, dex: 99, con: 5, int: 5, wis: 5, cha: 5 } });
      const living = makeEnemy({ id: 'living', hp: 30, stats: { str: 5, dex: 4, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [corpse, living]);
      // 重建前序列：尸体已被 singleEnemyTurn 摘除，只剩玩家与存活敌人
      state.initiativeOrder.value = ['player', 'living'];
      state.currentInitiativeIndex.value = 0;

      const ctx = makeMockCtx({ characterEffectiveStats: { dex: 10 } });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());
      init.buildInitiativeOrder();

      expect(state.initiativeOrder.value).not.toContain('corpse');
      expect(state.initiativeOrder.value).toEqual(['player', 'living']);
    });

    it('P21-032：首次构建同样只纳入存活敌人（hp>0 的单位不受影响）', () => {
      const state = makeStateMock();
      const corpse = makeEnemy({ id: 'corpse', hp: 0, stats: { str: 5, dex: 50, con: 5, int: 5, wis: 5, cha: 5 } });
      const living = makeEnemy({ id: 'living', hp: 40, stats: { str: 5, dex: 8, con: 5, int: 5, wis: 5, cha: 5 } });
      const slow = makeEnemy({ id: 'slow', hp: 10, stats: { str: 5, dex: 3, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [corpse, living, slow]);
      state.initiativeOrder.value = [];

      const ctx = makeMockCtx({ characterEffectiveStats: { dex: 10 } });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());
      init.buildInitiativeOrder();

      // 期望顺序：player(10) > living(8) > slow(3)，尸体不参与排序也不占位
      expect(state.initiativeOrder.value).toEqual(['player', 'living', 'slow']);
    });
  });

  // -------------------- endPlayerTurn（smoke test） --------------------

  describe('endPlayerTurn：结束玩家回合（smoke test）', () => {
    it('调用 saveLogs 并推进到下一单位', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const log = makeLogMock();
      const ctx = makeMockCtx();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.endPlayerTurn();

      expect(log.saveLogs).toHaveBeenCalled();
      // 索引推进到 1（e1）
      expect(state.currentInitiativeIndex.value).toBe(1);
    });
  });

  // -------------------- 返回值结构 --------------------

  describe('返回值结构', () => {
    it('返回包含 7 个方法的对象', () => {
      const init = useInitiative(makeStateMock(), makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());
      expect(typeof init.assignEnemyPositions).toBe('function');
      expect(typeof init.buildInitiativeOrder).toBe('function');
      expect(typeof init.advanceTurn).toBe('function');
      expect(typeof init.toggleCombatSpeed).toBe('function');
      expect(typeof init.advanceToNextUnit).toBe('function');
      expect(typeof init.singleEnemyTurn).toBe('function');
      expect(typeof init.endPlayerTurn).toBe('function');
    });
  });

  // -------------------- advanceTurn：空数组防御 --------------------

  describe('advanceTurn：空数组防御', () => {
    it('initiativeOrder 为空时返回空 unitId 且不推进索引', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = [];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const result = init.advanceTurn();

      expect(result.unitId).toBe('');
      expect(result.isPlayer).toBe(false);
      // 索引不变（取模运算未执行）
      expect(state.currentInitiativeIndex.value).toBe(0);
    });
  });

  // -------------------- advanceToNextUnit --------------------

  describe('advanceToNextUnit：推进到下一行动者', () => {
    it('state 非 fighting 时直接 return 不推进', () => {
      const state = makeStateMock();
      state.state.value = 'idle';
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // 索引未推进
      expect(state.currentInitiativeIndex.value).toBe(0);
    });

    it('推进到玩家回合时设置 turn=player 并触发 tickCooldowns/onTurnStart/emit', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['e1', 'player'];
      state.currentInitiativeIndex.value = 0; // 当前 e1
      const resourceOnTurnStart = vi.fn();
      state.resourceSystems.value = [{ onTurnStart: resourceOnTurnStart }];
      const ctx = makeMockCtx();
      const passive = makePassiveMock();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), passive);

      init.advanceToNextUnit();

      // 推进到索引 1（player）
      expect(state.currentInitiativeIndex.value).toBe(1);
      expect(state.turn.value).toBe('player');
      expect(ctx.skill.tickCooldowns).toHaveBeenCalled();
      expect(resourceOnTurnStart).toHaveBeenCalled();
      expect(passive.onTurnStart).toHaveBeenCalled();
    });

    it('推进到敌人回合时设置 turn=enemy 并启动 setTimeout 调度', () => {
      vi.useFakeTimers();
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0; // 当前 player
      const ctx = makeMockCtx();
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, makeLogMock(), ctx, enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // 推进到索引 1（e1，enemy）
      expect(state.currentInitiativeIndex.value).toBe(1);
      expect(state.turn.value).toBe('enemy');
      expect(state.turnTimerId.value).not.toBeNull();

      // 推进 timer，触发 singleEnemyTurn
      vi.advanceTimersByTime(500);
      expect(enemyAction.enemyAction).toHaveBeenCalled();
      // timer 已清空
      expect(state.turnTimerId.value).toBeNull();

      vi.useRealTimers();
    });

    it('combatSpeed=2 时 setTimeout 延迟减半（250ms）', () => {
      vi.useFakeTimers();
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      state.combatSpeed.value = 2;
      const ctx = makeMockCtx();
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, makeLogMock(), ctx, enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // 2x 速度下延迟为 250ms，249ms 不足以触发
      vi.advanceTimersByTime(249);
      expect(enemyAction.enemyAction).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(enemyAction.enemyAction).toHaveBeenCalled();

      vi.useRealTimers();
    });

    it('先攻索引回绕到 0 时触发 tickAllEffects 并 turnCount+1', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1; // 当前 e1，推进后回绕到 0
      const ctx = makeMockCtx();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // 索引回绕到 0，触发 tickAllEffects
      expect(state.currentInitiativeIndex.value).toBe(0);
      expect(state.effectRegistry.tickAll).toHaveBeenCalled();
      expect(state.turnCount.value).toBe(1);
      // P20-013：新一轮开始同样释放死者站位记录
      expect(state.pruneEnemyPositions).toHaveBeenCalledTimes(1);
    });

    it('同一轮内推进（索引未回绕）不释放站位记录（P20-013）', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(state.currentInitiativeIndex.value).toBe(1);
      expect(state.pruneEnemyPositions).not.toHaveBeenCalled();
    });

    it('resourceSystems 中 onTurnStart 为空时安全跳过（可选链）', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['e1', 'player'];
      state.currentInitiativeIndex.value = 0;
      // onTurnStart 为 undefined 的资源系统
      state.resourceSystems.value = [{ onTurnStart: undefined }];
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      expect(() => init.advanceToNextUnit()).not.toThrow();
    });

    it('passive 未传入时不调用 onTurnStart（可选链）', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['e1', 'player'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn());

      expect(() => init.advanceToNextUnit()).not.toThrow();
      expect(state.turn.value).toBe('player');
    });
  });

  // -------------------- tickAllEffects --------------------

  describe('tickAllEffects：效果 tick 处理', () => {
    it('player dotDamage>0 时调用 takeDamage 并记录伤害日志', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1; // 推进后回绕到 0
      const ctx = makeMockCtx();
      vi.mocked(state.effectRegistry.tickAll).mockReturnValue({ expiredIds: [], dotDamage: 15, regenAmount: 0 });
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(ctx.character.takeDamage).toHaveBeenCalledWith(15);
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ damage: 15, eventType: 'combat_damage' }));
    });

    it('player regenAmount>0 时调用 receiveHeal 并记录恢复日志', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      vi.mocked(state.effectRegistry.tickAll).mockReturnValue({ expiredIds: [], dotDamage: 0, regenAmount: 20 });
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(ctx.character.receiveHeal).toHaveBeenCalledWith(20);
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ heal: 20, eventType: 'combat_heal' }));
    });

    it('P15-019：player 同轮 dot+regen 时先 receiveHeal 后 takeDamage', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      vi.mocked(state.effectRegistry.tickAll).mockReturnValue({ expiredIds: [], dotDamage: 15, regenAmount: 20 });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(ctx.character.receiveHeal).toHaveBeenCalledWith(20);
      expect(ctx.character.takeDamage).toHaveBeenCalledWith(15);
      // P15-019：regen 必须先于 DOT 结算，致死 DOT 不再被同轮 regen 救回
      expect(ctx.character.receiveHeal.mock.invocationCallOrder[0])
        .toBeLessThan(ctx.character.takeDamage.mock.invocationCallOrder[0]);
    });

    it('P15-019：enemy 同轮 dot+regen 时先 receiveHeal 后 takeDamage', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 30, maxHp: 50 });
      state.enemies = computed(() => [enemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.enemy.getEnemyById = vi.fn(() => enemy);
      // tickAll 第一次（player）返回 0，第二次（enemy e1）同轮返回 dot+regen
      vi.mocked(state.effectRegistry.tickAll)
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 0 })
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 15, regenAmount: 20 });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(ctx.enemy.receiveHeal).toHaveBeenCalledWith('e1', 20);
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 15);
      // P15-019：敌人侧同样先回血后扣血
      expect(ctx.enemy.receiveHeal.mock.invocationCallOrder[0])
        .toBeLessThan(ctx.enemy.takeDamage.mock.invocationCallOrder[0]);
    });

    it('enemy dotDamage>0 且敌人存在时调用 takeDamage 并记录日志', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50, maxHp: 50 });
      state.enemies = computed(() => [enemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.enemy.getEnemyById = vi.fn(() => enemy);
      // regen 通过 takeDamage(eId, -regenAmount) 实现，mock 需要真正修改 hp
      ctx.enemy.takeDamage = vi.fn((id: string, damage: number) => {
        const target = [enemy].find(e => e.id === id);
        if (target) {
          target.hp = Math.max(0, Math.min(target.maxHp, target.hp - damage));
        }
        return false;
      });
      // tickAll 第一次（player）返回 0，第二次（enemy e1）返回 dotDamage
      vi.mocked(state.effectRegistry.tickAll)
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 0 })
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 12, regenAmount: 0 });
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 12);
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ damage: 12, targetId: 'e1' }));
    });

    it('enemy regenAmount>0 且敌人存在时增加 hp 并记录恢复日志', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 30, maxHp: 50 });
      state.enemies = computed(() => [enemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.enemy.getEnemyById = vi.fn(() => enemy);
      // P3-184：regen 通过 receiveHeal(eId, amount) 实现，mock 需要真正修改 hp
      ctx.enemy.receiveHeal = vi.fn((id: string, amount: number) => {
        const target = [enemy].find(e => e.id === id);
        if (target) {
          target.hp = Math.min(target.maxHp, target.hp + amount);
        }
      });
      vi.mocked(state.effectRegistry.tickAll)
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 0 })
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 10 });
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // P3-184：验证通过 receiveHeal 恢复，而非 takeDamage(负值)
      expect(ctx.enemy.receiveHeal).toHaveBeenCalledWith('e1', 10);
      // hp 增加，但不超过 maxHp
      expect(enemy.hp).toBe(40);
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ heal: 10, targetId: 'e1' }));
    });

    it('enemy regenAmount>0 时 hp 不超过 maxHp', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 48, maxHp: 50 });
      state.enemies = computed(() => [enemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.enemy.getEnemyById = vi.fn(() => enemy);
      // P3-184：regen 通过 receiveHeal(eId, amount) 实现，mock 需要真正修改 hp
      ctx.enemy.receiveHeal = vi.fn((id: string, amount: number) => {
        const target = [enemy].find(e => e.id === id);
        if (target) {
          target.hp = Math.min(target.maxHp, target.hp + amount);
        }
      });
      vi.mocked(state.effectRegistry.tickAll)
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 0 })
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 10 });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // hp 被 maxHp 限制为 50
      expect(enemy.hp).toBe(50);
    });

    it('已死亡敌人（hp<=0）的效果容器被清理', () => {
      const state = makeStateMock();
      const deadEnemy = makeEnemy({ id: 'e1', hp: 0, maxHp: 50 });
      state.enemies = computed(() => [deadEnemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.enemy.getEnemyById = vi.fn(() => deadEnemy);
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // e1 因 hp<=0 被加入 deadEnemyIds，效果容器被删除
      expect(state.enemyEffects.value.e1).toBeUndefined();
    });

    it('敌人不存在（getEnemyById 返回 null）时效果容器被清理', () => {
      const state = makeStateMock();
      state.enemies = computed(() => []);
      state.enemyEffects.value = { ghostE1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.enemy.getEnemyById = vi.fn(() => null);
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(state.enemyEffects.value.ghostE1).toBeUndefined();
    });

    it('character.hp<=0 时调用 endCombat("defeat") 并 saveLogs', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.character.hp = 0; // 玩家已死亡
      const log = makeLogMock();
      const endCombat = vi.fn();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), endCombat, makePassiveMock());

      init.advanceToNextUnit();

      expect(endCombat).toHaveBeenCalledWith('defeat');
      // P2-37 修复：tickAllEffects 中移除了重复的 saveLogs 调用，由 endCombat 内部统一处理
      // 此处 endCombat 为 mock，不会调用 saveLogs；真实 endCombat 会调用
    });

    it('所有敌人 hp<=0 时调用 endCombat("victory")', () => {
      const state = makeStateMock();
      const deadEnemy = makeEnemy({ id: 'e1', hp: 0, maxHp: 50 });
      state.enemies = computed(() => [deadEnemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.character.hp = 100;
      const endCombat = vi.fn();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), endCombat, makePassiveMock());

      init.advanceToNextUnit();

      expect(endCombat).toHaveBeenCalledWith('victory');
    });

    // P20-020：胜负判定收口到 resolveCombatOutcome，同回合双灭一律判负
    it('玩家与全场敌人同回合倒下：判负不判胜（P20-020 defeat 优先）', () => {
      const state = makeStateMock();
      const deadEnemy = makeEnemy({ id: 'e1', hp: 0, maxHp: 50 });
      state.enemies = computed(() => [deadEnemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.character.hp = 0;
      const endCombat = vi.fn();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), endCombat, makePassiveMock());

      init.advanceToNextUnit();

      expect(endCombat).toHaveBeenCalledWith('defeat');
      expect(endCombat).not.toHaveBeenCalledWith('victory');
    });

    it('enemies 为空数组时不触发 victory（length>0 守卫）', () => {
      const state = makeStateMock();
      state.enemies = computed(() => []);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.character.hp = 100;
      const endCombat = vi.fn();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), endCombat, makePassiveMock());

      init.advanceToNextUnit();

      // enemies 为空，不触发 victory
      expect(endCombat).not.toHaveBeenCalled();
    });

    it('dotDamage 与 regenAmount 同时为 0 时不调用 takeDamage/receiveHeal', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      vi.mocked(state.effectRegistry.tickAll).mockReturnValue({ expiredIds: [], dotDamage: 0, regenAmount: 0 });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(ctx.character.takeDamage).not.toHaveBeenCalled();
      expect(ctx.character.receiveHeal).not.toHaveBeenCalled();
    });
  });

  // -------------------- singleEnemyTurn --------------------

  describe('singleEnemyTurn：单个敌人回合', () => {
    it('state 非 fighting 时直接 return', () => {
      const state = makeStateMock();
      state.state.value = 'idle';
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      expect(enemyAction.enemyAction).not.toHaveBeenCalled();
    });

    it('敌人不存在于 enemies 列表时推进到下一单位', () => {
      const state = makeStateMock();
      state.enemies = computed(() => []);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      // enemyAction 未被调用（敌人不存在）
      expect(enemyAction.enemyAction).not.toHaveBeenCalled();
    });

    it('敌人 hp<=0 时从先攻序列移除并清理效果容器', () => {
      const state = makeStateMock();
      const deadEnemy = makeEnemy({ id: 'e1', hp: 0 });
      state.enemies = computed(() => [deadEnemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1; // 当前指向 e1
      state.enemyEffects.value = { e1: createEmptyContainer() };
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      // e1 从先攻序列移除
      expect(state.initiativeOrder.value).not.toContain('e1');
      // 效果容器被清理
      expect(state.enemyEffects.value.e1).toBeUndefined();
      // enemyAction 未被调用
      expect(enemyAction.enemyAction).not.toHaveBeenCalled();
    });

    it('敌人 hp<=0 且移除索引在当前索引之前时递减当前索引', () => {
      const state = makeStateMock();
      const deadEnemy = makeEnemy({ id: 'e1', hp: 0 });
      state.enemies = computed(() => [deadEnemy]);
      state.initiativeOrder.value = ['player', 'e1', 'e2'];
      state.currentInitiativeIndex.value = 2; // 当前指向 e2
      state.enemyEffects.value = { e1: createEmptyContainer() };
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      // e1 从先攻序列移除
      expect(state.initiativeOrder.value).toEqual(['player', 'e2']);
      // e1 在索引 1，当前索引 2，移除后递减为 1（e2）
      // 然后 advanceToNextUnit 推进：(1+1)%2 = 0（player）
      expect(state.currentInitiativeIndex.value).toBe(0);
      expect(state.turn.value).toBe('player');
    });

    it('敌方回合内被反伤击杀时逐杀触发 onKill 并即时胜利判定（P17-020）', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const resourceOnKill = vi.fn();
      state.resourceSystems.value = [{ onKill: resourceOnKill }];
      const passive = makePassiveMock();
      const setBonusOnKill = vi.fn();
      const endCombat = vi.fn();
      const enemyAction = makeEnemyActionMock();
      // 荆棘反伤击杀攻击者
      enemyAction.enemyAction.mockImplementation(() => { enemy.hp = 0; });

      const init = useInitiative(
        state, makeLogMock(), makeMockCtx(), enemyAction, makeBossMock(), endCombat, passive, undefined,
        { onKill: setBonusOnKill } as never,
      );
      init.singleEnemyTurn('e1');

      // P17-020：原实现仅由下一轮 tickAllEffects 兜底，击杀收益丢失、胜利确认滞后
      expect(resourceOnKill).toHaveBeenCalledTimes(1);
      expect(passive.onKill).toHaveBeenCalledTimes(1);
      expect(setBonusOnKill).toHaveBeenCalledTimes(1);
      expect(endCombat).toHaveBeenCalledWith('victory');
    });

    it('敌方回合内击杀单个敌人（未清场）时触发 onKill 但不结束战斗（P17-020）', () => {
      const state = makeStateMock();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      const e2 = makeEnemy({ id: 'e2', hp: 50 });
      state.enemies = computed(() => [e1, e2]);
      state.initiativeOrder.value = ['player', 'e1', 'e2'];
      state.currentInitiativeIndex.value = 1;
      const resourceOnKill = vi.fn();
      state.resourceSystems.value = [{ onKill: resourceOnKill }];
      const endCombat = vi.fn();
      const enemyAction = makeEnemyActionMock();
      enemyAction.enemyAction.mockImplementation(() => { e1.hp = 0; });

      const init = useInitiative(
        state, makeLogMock(), makeMockCtx(), enemyAction, makeBossMock(), endCombat, makePassiveMock(), undefined,
        { onKill: vi.fn() } as never,
      );
      init.singleEnemyTurn('e1');

      expect(resourceOnKill).toHaveBeenCalledTimes(1);
      expect(endCombat).not.toHaveBeenCalled();
    });

    it('敌人活着时执行 enemyAction 并推进回合', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      const enemyAction = makeEnemyActionMock();
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      // P15-008：敌人回合需感知自身 silence，enemyAction 新增 skillsDisabled 上下文参数
      expect(enemyAction.enemyAction).toHaveBeenCalledWith(enemy, { skillsDisabled: false });
      expect(ctx.enemy.tickCooldowns).toHaveBeenCalledWith('e1');
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'combat_turn_start' }));
    });

    it('P15-702：单个敌人回合只推进一次自身技能冷却（避免双重递减提前解封）', () => {
      // P15-702：敌人冷却采用与玩家侧 P15-400 相同的 N+1 补偿口径，
      // 前提是"每个自身回合恰好 tick 一次"——回合内多处递减会让 cooldown=N 提前解封。
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      expect(ctx.enemy.tickCooldowns).toHaveBeenCalledTimes(1);
      expect(ctx.enemy.tickCooldowns).toHaveBeenCalledWith('e1');
    });

    it('敌人行动后玩家 hp<=0 时调用 endCombat("defeat")', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.character.hp = 0; // 玩家死亡
      const enemyAction = makeEnemyActionMock();
      const endCombat = vi.fn();
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, enemyAction, makeBossMock(), endCombat, makePassiveMock());

      init.singleEnemyTurn('e1');

      expect(endCombat).toHaveBeenCalledWith('defeat');
      // P2-37 修复：singleEnemyTurn 中移除了重复的 saveLogs 调用，由 endCombat 内部统一处理
    });
  });

  // -------------------- singleEnemyTurn：Boss 阶段处理 --------------------

  describe('singleEnemyTurn：Boss 阶段处理', () => {
    /** 构造 BossPhase 配置 */
    function makeBossPhase(overrides: Partial<BossPhase> = {}): BossPhase {
      return {
        hpThreshold: 0.5,
        name: '狂暴阶段',
        dialogue: ['尝尝我的厉害！', '感受愤怒吧！'],
        transitionEffect: 'flame',
        aiStrategy: 'aggressive',
        mechanics: [{ type: 'enrage', intervalTurns: 1 }],
        statMultipliers: { physicalAttack: 1.5 },
        ...overrides,
      };
    }

    it('Boss 阶段切换时应用属性并记录日志、emit 事件', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase();
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      // mock phaseManager 返回阶段切换
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        // P20-015②：阶段转换演出按 currentPhaseIndex 去重，mock 需提供该响应式索引
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      // mock processBossPhaseMechanics 返回空（无机制触发）
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const ctx = makeMockCtx();
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      // 阶段切换时调用 applyPhaseStats
      // P20-015②：断言取 store 中的实际实例（阶段演出会往 runtime 登记 triggeredPhaseIndexes，
      // 重新 wrap 一份新实例做深比较会因该字段缺失而失败）
      expect(applyPhaseStats).toHaveBeenCalledWith(state.bossInstances.get('boss1'), phase);
      // aiStrategy 被更新（P3-175：通过 ctx.enemy.setAiStrategy 调用）
      expect(ctx.enemy.setAiStrategy).toHaveBeenCalledWith('boss1', 'aggressive');
      // 阶段转换日志
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({
        eventType: 'combat_event',
        message: expect.stringContaining('阶段转换'),
      }));
    });

    /**
     * P20-015②：半血治疗 / regenerate 把血线抬回阈值之上会让同一阶段被反复判为"刚进入"，
     * 原实现每次都会重播【阶段转换】日志、阶段台词与 transitionEffect 特效。
     * 现按 runtime.triggeredPhaseIndexes 去重：属性与 AI 策略仍同步，演出不重复。
     */
    it('重复进入同一阶段时只同步属性与策略，不再重播阶段转换演出（P20-015②）', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase({ dialogue: ['力量回来了！'] });
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        // 两次调用都上报 changed（模拟血线反复跨越阈值）
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      const bossInstance = wrapAsBossInstance(bossEnemy);
      state.bossInstances.set('boss1', bossInstance);
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const ctx = makeMockCtx();
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');
      init.singleEnemyTurn('boss1');

      const transitionLogs = log.addCombatLog.mock.calls
        .map(c => (c[0] as { message: string }).message)
        .filter(m => m.includes('阶段转换'));
      expect(transitionLogs).toHaveLength(1);
      const dialogueLogs = log.addCombatLog.mock.calls
        .map(c => (c[0] as { message: string }).message)
        .filter(m => m.includes('力量回来了！'));
      expect(dialogueLogs).toHaveLength(1);
      // 状态对齐不受去重影响：两次都同步了属性乘数与 AI 策略
      expect(vi.mocked(applyPhaseStats).mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(ctx.enemy.setAiStrategy).toHaveBeenCalledWith('boss1', 'aggressive');
      // 去重依据已登记
      expect(bossInstance.runtime.triggeredPhaseIndexes).toEqual([0]);
    });

    it('Boss 阶段切换时发射 COMBAT_BOSS_PHASE 事件', async () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase();
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        // P20-015②：阶段转换演出按 currentPhaseIndex 去重，mock 需提供该响应式索引
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const { eventBus, GameEvents } = await import('@/modules/bus');
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_BOSS_PHASE, expect.objectContaining({
        enemyId: 'boss1',
        phaseName: '狂暴阶段',
      }));
    });

    it('Boss 阶段切换时 dialogue 逐条记录日志', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase({ dialogue: ['第一句台词', '第二句台词'] });
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        // P20-015②：阶段转换演出按 currentPhaseIndex 去重，mock 需提供该响应式索引
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const log = makeLogMock();
      const init = useInitiative(state, log, makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      // dialogue 每条记录一次日志
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ message: '"第一句台词"' }));
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ message: '"第二句台词"' }));
    });

    it('Boss 阶段未切换时不调用 applyPhaseStats', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase();
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      // changed: false，阶段未切换
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: false })),
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      vi.mocked(applyPhaseStats).mockClear();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      // 记录调用前的 turnCount（singleEnemyTurn 内部 advanceToNextUnit 会使索引回绕并 turnCount+1）
      const expectedTurnCount = state.turnCount.value;

      init.singleEnemyTurn('boss1');

      // 阶段未切换，不调用 applyPhaseStats
      expect(applyPhaseStats).not.toHaveBeenCalled();
      // 但 currentPhase 存在，仍调用 processBossPhaseMechanics
      expect(processBossPhaseMechanics).toHaveBeenCalledWith(expect.objectContaining({ base: bossEnemy }), phase, expectedTurnCount);
    });

    it('Boss 阶段机制触发时记录机制日志并调用 applyMechanicEffect', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase();
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: false })),
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      // mock processBossPhaseMechanics 返回触发的机制（P21-046：回传机制本体）
      vi.mocked(processBossPhaseMechanics).mockReturnValue([{ type: 'enrage', intervalTurns: 1 }]);
      const boss = makeBossMock();
      const log = makeLogMock();
      const init = useInitiative(state, log, makeMockCtx(), makeEnemyActionMock(), boss, vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      // 机制日志
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('狂暴'),
      }));
      // 调用 boss.applyMechanicEffect（P21-046：第二参数是触发的机制本体，不再传 phase 反查）
      expect(boss.applyMechanicEffect).toHaveBeenCalledWith(
        expect.objectContaining({ base: bossEnemy }),
        expect.objectContaining({ type: 'enrage' })
      );
    });

    it('phaseManager 不存在时不处理阶段逻辑', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      bossEnemy.phases = [makeBossPhase()];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      // bossPhaseManagers 不包含 boss1
      vi.mocked(processBossPhaseMechanics).mockClear();
      vi.mocked(applyPhaseStats).mockClear();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      expect(processBossPhaseMechanics).not.toHaveBeenCalled();
      expect(applyPhaseStats).not.toHaveBeenCalled();
    });

    it('currentPhase 为 null 时不调用 applyPhaseStats 和 processBossPhaseMechanics', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      bossEnemy.phases = [makeBossPhase()];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      // getCurrentPhase 返回 null
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase: null, changed: false })),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockClear();
      vi.mocked(applyPhaseStats).mockClear();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      expect(applyPhaseStats).not.toHaveBeenCalled();
      expect(processBossPhaseMechanics).not.toHaveBeenCalled();
    });

    it('非 Boss 敌人不进入阶段处理逻辑', () => {
      const state = makeStateMock();
      const normalEnemy = makeEnemy({ id: 'e1', isBoss: false, hp: 50 });
      state.enemies = computed(() => [normalEnemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      vi.mocked(processBossPhaseMechanics).mockClear();
      vi.mocked(applyPhaseStats).mockClear();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('e1');

      expect(processBossPhaseMechanics).not.toHaveBeenCalled();
      expect(applyPhaseStats).not.toHaveBeenCalled();
    });

    it('Boss phases 为空数组时不进入阶段处理', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      bossEnemy.phases = [];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      vi.mocked(processBossPhaseMechanics).mockClear();
      vi.mocked(applyPhaseStats).mockClear();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      expect(processBossPhaseMechanics).not.toHaveBeenCalled();
      expect(applyPhaseStats).not.toHaveBeenCalled();
    });

    it('阶段切换且 dialogue 为空数组时不记录台词日志', () => {
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase({ dialogue: [] });
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        // P20-015②：阶段转换演出按 currentPhaseIndex 去重，mock 需提供该响应式索引
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const log = makeLogMock();
      const init = useInitiative(state, log, makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      // 不应记录台词日志（message 以双引号包裹的）
      const dialogueCalls = vi.mocked(log.addCombatLog).mock.calls.filter(
        call => typeof call[0] === 'object' && call[0] !== null && 'message' in call[0] && typeof (call[0] as { message: string }).message === 'string' && (call[0] as { message: string }).message.startsWith('"')
      );
      expect(dialogueCalls.length).toBe(0);
    });

    it('阶段切换且 aiStrategy 缺失时不更新敌人策略', () => {
      // 覆盖 useInitiative.ts 第 302 行：if (currentPhase.aiStrategy) falsy 分支
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase({ aiStrategy: undefined });
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        // P20-015②：阶段转换演出按 currentPhaseIndex 去重，mock 需提供该响应式索引
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      // aiStrategy 缺失，不应赋值（保持 undefined）
      expect(bossEnemy.aiStrategy).toBeUndefined();
      // 阶段切换日志仍记录
      expect(applyPhaseStats).toHaveBeenCalledWith(state.bossInstances.get('boss1'), phase);
    });

    it('阶段切换且 transitionEffect 缺失时事件 effect 默认为 darken', async () => {
      // 覆盖 useInitiative.ts 第 316 行：currentPhase.transitionEffect || 'darken' falsy 分支
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase({ transitionEffect: undefined });
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: true })),
        // P20-015②：阶段转换演出按 currentPhaseIndex 去重，mock 需提供该响应式索引
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockReturnValue([]);
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_BOSS_PHASE, expect.objectContaining({
        effect: 'darken',
      }));
    });

    it('机制触发未知 mechType 时日志兜底「未知机制」，不回显英文原文', () => {
      // 覆盖 getBossMechanicName 未知类型兜底分支
      const state = makeStateMock();
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      const phase = makeBossPhase();
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const phaseManager = {
        getCurrentPhase: vi.fn(() => ({ phase, changed: false })),
        currentPhaseIndex: ref(0),
        reset: vi.fn(),
      };
      state.bossPhaseManagers.set('boss1', phaseManager);
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      // 返回未知机制类型（不在 mechNames 映射中；P21-046 后回传的是机制本体）
      vi.mocked(processBossPhaseMechanics).mockReturnValue([{ type: 'unknown_mech', intervalTurns: 1 } as never]);
      const boss = makeBossMock();
      const log = makeLogMock();
      const init = useInitiative(state, log, makeMockCtx(), makeEnemyActionMock(), boss, vi.fn(), makePassiveMock());

      init.singleEnemyTurn('boss1');

      // 未知机制类型兜底为中文，日志不得出现英文 mechType
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('未知机制'),
      }));
      expect(boss.applyMechanicEffect).toHaveBeenCalledWith(
        expect.objectContaining({ base: bossEnemy }),
        expect.objectContaining({ type: 'unknown_mech' })
      );
    });
  });

  // -------------------- 边界分支补充：regenAmount 时 enemy 为 null --------------------

  // -------------------- singlePetTurn：宠物逐杀 onKill（P17-005） --------------------

  describe('singlePetTurn：宠物击杀逐杀触发 onKill（P17-005）', () => {
    /** 构造带激活宠物的 pet mock，击杀行为由 petTakeTurn 注入 */
    function makePetMock(killAction: () => void) {
      return {
        petStore: {
          hasActivePet: true,
          activePet: { name: '小鬼', instanceId: 'p1' },
        },
        petTakeTurn: vi.fn(killAction),
      } as never;
    }

    it('宠物击杀单个非末位敌人时逐杀触发资源/被动/套装 onKill', () => {
      const state = makeStateMock();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      const e2 = makeEnemy({ id: 'e2', hp: 50 });
      state.enemies = computed(() => [e1, e2]);
      state.initiativeOrder.value = ['player', 'pet', 'e1', 'e2'];
      state.currentInitiativeIndex.value = 1;
      const resourceOnKill = vi.fn();
      state.resourceSystems.value = [{ onKill: resourceOnKill }];
      const passive = makePassiveMock();
      const setBonusOnKill = vi.fn();
      const pet = makePetMock(() => { e1.hp = 0; });

      const init = useInitiative(
        state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), passive, pet,
        { onKill: setBonusOnKill } as never,
      );
      init.singlePetTurn();

      // P17-005：原实现仅全场清空才触发，击杀单个敌人漏资源/被动/套装收益
      expect(resourceOnKill).toHaveBeenCalledTimes(1);
      expect(passive.onKill).toHaveBeenCalledTimes(1);
      expect(setBonusOnKill).toHaveBeenCalledTimes(1);
    });

    it('宠物击杀全部敌人时触发胜利且 onKill 不重复', () => {
      const state = makeStateMock();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [e1]);
      state.initiativeOrder.value = ['player', 'pet', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const resourceOnKill = vi.fn();
      state.resourceSystems.value = [{ onKill: resourceOnKill }];
      const passive = makePassiveMock();
      const setBonusOnKill = vi.fn();
      const endCombat = vi.fn();
      const pet = makePetMock(() => { e1.hp = 0; });

      const init = useInitiative(
        state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), endCombat, passive, pet,
        { onKill: setBonusOnKill } as never,
      );
      init.singlePetTurn();

      expect(resourceOnKill).toHaveBeenCalledTimes(1);
      expect(passive.onKill).toHaveBeenCalledTimes(1);
      expect(setBonusOnKill).toHaveBeenCalledTimes(1);
      expect(endCombat).toHaveBeenCalledWith('victory');
    });

    // P20-020：宠物回合原本只看"敌人是否清空"，玩家同时倒下时会误判胜利
    it('宠物清空敌人但玩家已倒下：判负不判胜（P20-020 defeat 优先）', () => {
      const state = makeStateMock();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [e1]);
      state.initiativeOrder.value = ['player', 'pet', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      ctx.character.hp = 0;
      const endCombat = vi.fn();
      const pet = makePetMock(() => { e1.hp = 0; });

      const init = useInitiative(
        state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), endCombat, makePassiveMock(), pet,
      );
      init.singlePetTurn();

      expect(endCombat).toHaveBeenCalledWith('defeat');
      expect(endCombat).not.toHaveBeenCalledWith('victory');
    });

    it('宠物未击杀敌人时不触发 onKill 也不结束战斗', () => {
      const state = makeStateMock();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [e1]);
      state.initiativeOrder.value = ['player', 'pet', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const resourceOnKill = vi.fn();
      state.resourceSystems.value = [{ onKill: resourceOnKill }];
      const passive = makePassiveMock();
      const endCombat = vi.fn();
      const pet = makePetMock(() => { /* 不击杀 */ });

      const init = useInitiative(
        state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), endCombat, passive, pet,
        { onKill: vi.fn() } as never,
      );
      init.singlePetTurn();

      expect(resourceOnKill).not.toHaveBeenCalled();
      expect(passive.onKill).not.toHaveBeenCalled();
      expect(endCombat).not.toHaveBeenCalled();
    });
  });

  describe('边界分支补充：tick 阶段后 enemy 为 null', () => {
    it('enemy dotDamage>0 但二次查询 getEnemyById 返回 null 时不记录伤害日志', () => {
      // 覆盖 useInitiative.ts 第 205 行：if (enemy) falsy 分支
      // 阶段 1（line 170）getEnemyById 返回 enemy（不被跳过），阶段 2（line 204）返回 null
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 30, maxHp: 50 });
      state.enemies = computed(() => [enemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      // 第一次调用返回 enemy（line 170），第二次调用返回 null（line 204）
      ctx.enemy.getEnemyById = vi.fn()
        .mockReturnValueOnce(enemy)
        .mockReturnValue(null);
      ctx.enemy.takeDamage = vi.fn();
      vi.mocked(state.effectRegistry.tickAll)
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 0 })
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 12, regenAmount: 0 });
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // takeDamage 被调用（line 203），但 enemy 为 null 不记录日志
      expect(ctx.enemy.takeDamage).toHaveBeenCalledWith('e1', 12);
      expect(log.addCombatLog).not.toHaveBeenCalledWith(expect.objectContaining({ eventType: 'combat_damage', targetId: 'e1' }));
    });

    it('enemy regenAmount>0 但二次查询 getEnemyById 返回 null 时不调用 takeDamage', () => {
      // 覆盖 useInitiative.ts 第 217 行：if (enemy) falsy 分支
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 30, maxHp: 50 });
      state.enemies = computed(() => [enemy]);
      state.enemyEffects.value = { e1: createEmptyContainer() };
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1;
      const ctx = makeMockCtx();
      // 第一次调用返回 enemy（line 170），第二次调用返回 null（line 216）
      ctx.enemy.getEnemyById = vi.fn()
        .mockReturnValueOnce(enemy)
        .mockReturnValue(null);
      const takeDamageSpy = vi.fn();
      ctx.enemy.takeDamage = takeDamageSpy;
      vi.mocked(state.effectRegistry.tickAll)
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 0 })
        .mockReturnValueOnce({ expiredIds: [], dotDamage: 0, regenAmount: 10 });
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // enemy 为 null，不调用 takeDamage，不记录恢复日志
      expect(takeDamageSpy).not.toHaveBeenCalled();
      expect(log.addCombatLog).not.toHaveBeenCalledWith(expect.objectContaining({ eventType: 'combat_heal', targetId: 'e1' }));
    });
  });

  // -------------------- 边界分支补充：buildInitiativeOrder stats 回退 --------------------

  describe('边界分支补充：buildInitiativeOrder 中 stats 缺失', () => {
    it('敌人 stats 缺失时 dex 回退为 5', () => {
      // 覆盖 useInitiative.ts 第 89 行：e.stats?.dex ?? 5 falsy 分支
      const state = makeStateMock();
      const enemyNoStats = makeEnemy({ id: 'e1' });
      // 使用类型断言清除 stats，触发 ?? 5 回退
      (enemyNoStats as { stats?: unknown }).stats = undefined;
      state.enemies = computed(() => [enemyNoStats]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const ctx = makeMockCtx();
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // 验证先攻顺序已构建（包含 player 和 e1）
      expect(state.initiativeOrder.value).toContain('player');
      expect(state.initiativeOrder.value).toContain('e1');
    });

    it('玩家 effectiveStats.dex 为 0 时 speed 回退为 0', () => {
      // 覆盖 useInitiative.ts 第 78 行：ctx.character.effectiveStats.dex || 0 falsy 分支
      const state = makeStateMock();
      state.enemies = computed(() => []);
      state.initiativeOrder.value = [];
      state.currentInitiativeIndex.value = 0;
      // 构造 dex=0 的 ctx（触发 || 0 回退）
      const ctx = makeMockCtx({ characterEffectiveStats: { dex: 0 } as never });
      const init = useInitiative(state, makeLogMock(), ctx, makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // 验证先攻顺序包含 player
      expect(state.initiativeOrder.value).toContain('player');
    });
  });

  // -------------------- 边界分支补充：assignEnemyPositions 超出格子 --------------------

  describe('边界分支补充：assignEnemyPositions Boss 超出后排', () => {
    it('Boss 数量超过后排位置时溢到前排，不再与首个 Boss 同格（P20-013）', () => {
      // 旧实现为 `backSlots.shift() ?? 0`：第 4 个 Boss 会回退到 {back, col:0}，
      // 与首个 Boss 同格（渲染重叠 + 被误判为该格单位）。
      // 现与召唤路径共用 pickEnemySlot，后排满后按 ['back','front'] 继续找空位。
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      // 4 个 Boss，超过后排 3 个位置
      const bosses = Array.from({ length: 4 }, (_, i) =>
        makeEnemy({ id: `boss${i}`, isBoss: true })
      );

      init.assignEnemyPositions(bosses);

      const positions = state.enemyPositions.value;
      // 前 3 个 Boss 依次占后排 0/1/2
      expect(positions['boss0']).toEqual({ row: 'back', col: 0 });
      expect(positions['boss1']).toEqual({ row: 'back', col: 1 });
      expect(positions['boss2']).toEqual({ row: 'back', col: 2 });
      // 第 4 个 Boss 溢到前排，不再与 boss0 同格
      expect(positions['boss3']).toEqual({ row: 'front', col: 0 });
      // 不变量：任意两个单位的站位不重复
      const slots = Object.values(positions).map(p => `${p.row}:${p.col}`);
      expect(new Set(slots).size).toBe(slots.length);
    });

    it('前排和后排都满时第 7 个普通敌人不分配位置', () => {
      // 覆盖 useInitiative.ts 第 57 行：backSlots.length > 0 的 falsy 分支
      // 3 前排 + 3 后排 = 6 格全部占满，第 7 个普通敌人无处可放
      const state = makeStateMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      const enemies = Array.from({ length: 7 }, (_, i) =>
        makeEnemy({ id: `e${i}` })
      );

      init.assignEnemyPositions(enemies);

      // 前 6 个敌人有位置
      for (let i = 0; i < 6; i++) {
        expect(state.enemyPositions.value[`e${i}`]).toBeDefined();
      }
      // 第 7 个敌人（e6）无位置（frontSlots 和 backSlots 都已空）
      expect(state.enemyPositions.value['e6']).toBeUndefined();
    });
  });

  // -------------------- 边界分支补充：buildInitiativeOrder playerIndex < 0 --------------------

  describe('边界分支补充：buildInitiativeOrder 中 player 不在先攻序列', () => {
    it('initiativeOrder 不含 player 时 currentInitiativeIndex 回退为 0', () => {
      // 覆盖 useInitiative.ts 第 98 行：playerIndex >= 0 ? playerIndex : 0 的 falsy 分支
      // 使用 writable computed 在 setter 中过滤掉 'player'，使 indexOf 返回 -1
      const inner = ref<string[]>([]);
      const writableFiltering = computed({
        get: () => inner.value,
        set: (val: string[]) => {
          // 模拟 setter 过滤掉 'player'（防御性回退测试）
          inner.value = val.filter(id => id !== 'player');
        },
      });

      const enemy = makeEnemy({ id: 'e1' });
      const state = makeStateMock();
      state.enemies = computed(() => [enemy]);
      // 替换 initiativeOrder 为过滤型 writable computed
      (state as { initiativeOrder: unknown }).initiativeOrder = writableFiltering;

      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // player 被过滤，currentInitiativeIndex 回退为 0
      expect(state.currentInitiativeIndex.value).toBe(0);
      // initiativeOrder 中不含 player
      expect(state.initiativeOrder.value).not.toContain('player');
    });
  });

  // -------------------- P15-015：玩家被控自动结束回合 --------------------

  describe('P15-015：玩家回合检测到 skipTurn 自动结束回合', () => {
    it('玩家被眩晕时回合开始即自动推进，不 emit COMBAT_PLAYER_TURN，敌人回合不受影响', async () => {
      vi.useFakeTimers();
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', hp: 50 });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['e1', 'player'];
      state.currentInitiativeIndex.value = 0; // 推进一步即进入玩家回合
      // 仅玩家容器命中 skipTurn（敌人容器不受影响，与真实效果系统一致）
      vi.mocked(state.effectRegistry.getDisabledActions).mockImplementation(
        (container: unknown) => ({
          skipTurn: container === state.playerEffects.value,
          types: [],
        }),
      );
      const log = makeLogMock();
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, log, makeMockCtx(), enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // 记录"无法行动"日志（与 store 端 endTurnWhenControlled 文案一致）
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({ message: '英雄 无法行动！' }));
      // 自动结束回合后由敌人接管（停留界面不再停摆）
      expect(state.turn.value).toBe('enemy');
      expect(state.turnTimerId.value).not.toBeNull();
      // 不向 UI 推送玩家回合事件
      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).not.toHaveBeenCalledWith(GameEvents.COMBAT_PLAYER_TURN, null);
      // 敌人回合正常执行
      vi.advanceTimersByTime(500);
      expect(enemyAction.enemyAction).toHaveBeenCalledWith(enemy, { skillsDisabled: false });
      vi.useRealTimers();
    });

    it('玩家未被控时不自动结束回合（正常等待玩家行动）', () => {
      const state = makeStateMock();
      state.initiativeOrder.value = ['e1', 'player'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(state.turn.value).toBe('player');
      expect(state.currentInitiativeIndex.value).toBe(1);
    });
  });

  // -------------------- P19-003：控制判定前置于阶段机制与冷却推进 --------------------

  /**
   * 原顺序为「Boss 阶段机制 → 冷却推进 → 控制检查 → 行动」，skipTurn 只拦住最后的行动，
   * 被眩晕 / 冰冻的 Boss 仍会照常触发 arena_hazard（直接对玩家扣血）、stun_player /
   * silence_player / debuff_aura、召唤与分裂 —— 玩家看到「被控制，无法行动」却又挨了一下。
   */
  describe('P19-003：被控敌人回合不触发 Boss 阶段机制', () => {
    it('Boss 被眩晕时不触发机制、不行动，但冷却照常推进', () => {
      // 1. Arrange：带 arena_hazard 机制的 Boss 处于被控状态
      const state = makeStateMock();
      const phase = {
        hpThreshold: 0.5,
        name: '狂暴阶段',
        mechanics: [{ type: 'arena_hazard', intervalTurns: 1 }],
      } as unknown as BossPhase;
      const bossEnemy = makeEnemy({ id: 'boss1', isBoss: true, hp: 30, maxHp: 100 });
      bossEnemy.phases = [phase];
      state.enemies = computed(() => [bossEnemy]);
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      state.bossPhaseManagers.set('boss1', {
        getCurrentPhase: vi.fn(() => ({ phase, changed: false })),
        reset: vi.fn(),
      });
      state.bossInstances.set('boss1', wrapAsBossInstance(bossEnemy));
      vi.mocked(processBossPhaseMechanics).mockClear().mockReturnValue(['arena_hazard']);
      // 仅 Boss 容器命中 skipTurn（玩家容器不受影响，与真实效果系统一致）
      const bossContainer = {
        effects: [{
          effectId: 'stun_1', type: 'stun', source: 'player', sourceId: 'player',
          duration: 2, stacking: { maxStacks: 1, refreshOnReapply: true },
        }],
        hasEffect: () => true,
        tickTurn: vi.fn(() => ({ expiredIds: [], dotDamage: 0, regenAmount: 0 })),
      };
      state.enemyEffects.value = { boss1: bossContainer };
      // 仅 Boss 容器命中 skipTurn（玩家容器不受影响，与真实效果系统一致）；
      // 必须与 state.enemyEffects.value.boss1 比较（ref 会把对象包成响应式代理，与裸对象不等）
      vi.mocked(state.effectRegistry.getDisabledActions).mockImplementation(
        (container: unknown) => ({ skipTurn: container === state.enemyEffects.value.boss1, types: [] }),
      );
      const boss = makeBossMock();
      vi.mocked(boss.applyMechanicEffect).mockClear();
      const ctx = makeMockCtx();
      const enemyAction = makeEnemyActionMock();
      const log = makeLogMock();
      const init = useInitiative(state, log, ctx, enemyAction, boss, vi.fn(), makePassiveMock());

      // 2. Act
      init.singleEnemyTurn('boss1');

      // 3. Assert：机制与行动全部跳过；冷却推进（回合照样过去）与跳过日志照常
      expect(processBossPhaseMechanics).not.toHaveBeenCalled();
      expect(boss.applyMechanicEffect).not.toHaveBeenCalled();
      expect(enemyAction.enemyAction).not.toHaveBeenCalled();
      expect(ctx.enemy.tickCooldowns).toHaveBeenCalledWith('boss1');
      expect(log.addCombatLog).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('被控制'),
      }));
      // 回合指针照常推进到玩家
      expect(state.currentInitiativeIndex.value).toBe(0);
    });
  });

  // -------------------- P15-020：回合切换时未行动单位按当前速度重排 --------------------

  describe('P15-020：回合切换时按当前有效速度重排未行动单位', () => {
    it('中途减速的先攻靠前敌人被重排到后行动单位之后，已行动前缀保持原位', () => {
      vi.useFakeTimers();
      const state = makeStateMock();
      const e1 = makeEnemy({ id: 'e1', stats: { str: 5, dex: 8, con: 5, int: 5, wis: 5, cha: 5 } });
      const e2 = makeEnemy({ id: 'e2', stats: { str: 5, dex: 3, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [e1, e2]);
      // 开战构建的先攻表：e1（dex 8）原本排在 e2（dex 3）之前
      state.initiativeOrder.value = ['player', 'e1', 'e2'];
      state.currentInitiativeIndex.value = 0; // 玩家行动结束，触发回合切换
      // 战斗中途对 e1 施加减速（getSpeedMod -20，容器级区分）
      // 注意：enemyEffects 经 ref 深代理，比较须取回代理后的容器
      state.enemyEffects.value = { e1: createEmptyContainer() };
      const slowedContainer = state.enemyEffects.value.e1;
      vi.mocked(state.effectRegistry.reduceSum).mockImplementation(
        (container: unknown) => (container === slowedContainer ? -20 : 0),
      );
      const enemyAction = makeEnemyActionMock();
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), enemyAction, makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      // 未行动后缀按当前有效速度重排：e1(8-20=-12) 落到 e2(3) 之后；已行动前缀（player）不动
      expect(state.initiativeOrder.value).toEqual(['player', 'e2', 'e1']);
      expect(state.currentInitiativeIndex.value).toBe(1);
      expect(state.turn.value).toBe('enemy');
      // 下一个实际行动的是 e2（减速后顺位生效）
      vi.advanceTimersByTime(500);
      expect(enemyAction.enemyAction).toHaveBeenCalledWith(e2, { skillsDisabled: false });
      vi.useRealTimers();
    });

    it('未行动单位不足两个时序列保持不变（无抖动）', () => {
      vi.useFakeTimers();
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1' });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.advanceToNextUnit();

      expect(state.initiativeOrder.value).toEqual(['player', 'e1']);
      vi.useRealTimers();
    });
  });

  // -------------------- P15-021：先攻重建保留当前行动单位 --------------------

  describe('P15-021：buildInitiativeOrder 保留当前行动单位（Boss 异步召唤不回拨回合）', () => {
    it('Boss 回合中召唤落地后重建，当前索引按单位 id 重定位到 Boss 而非回拨玩家位', () => {
      const state = makeStateMock();
      const boss = makeEnemy({ id: 'boss1', stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 } });
      const minion = makeEnemy({ id: 'm1', stats: { str: 5, dex: 20, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [boss, minion]);
      // Boss 正在行动（玩家 dex=10 高于 Boss dex=5，旧逻辑会把索引重置到玩家位）
      state.initiativeOrder.value = ['player', 'boss1'];
      state.currentInitiativeIndex.value = 1;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // P19-001：已行动前缀（player、boss1）原样保留，新召唤的小怪只进待行动后缀
      expect(state.initiativeOrder.value).toEqual(['player', 'boss1', 'm1']);
      expect(state.currentInitiativeIndex.value).toBe(1);
      // Boss 正常结束回合：推进至下一未行动单位 m1，不回拨玩家回合、不让 player 二次行动
      expect(init.advanceTurn().unitId).toBe('m1');
    });

    it('当前行动单位已在重建前消失时回退玩家位置', () => {
      const state = makeStateMock();
      state.enemies = computed(() => []);
      state.initiativeOrder.value = ['player', 'e1'];
      state.currentInitiativeIndex.value = 1; // e1 正在行动但已从战场消失
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      expect(state.initiativeOrder.value).toEqual(['player']);
      expect(state.currentInitiativeIndex.value).toBe(0);
    });

    it('首次构建（开战）保持原行为：索引指向玩家位置', () => {
      const state = makeStateMock();
      const enemy = makeEnemy({ id: 'e1', stats: { str: 5, dex: 15, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [enemy]);
      state.initiativeOrder.value = [];
      state.currentInitiativeIndex.value = 0;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // e1(15) 快于 player(10)，索引仍应指向玩家位 1
      expect(state.initiativeOrder.value).toEqual(['e1', 'player']);
      expect(state.currentInitiativeIndex.value).toBe(1);
    });
  });

  // -------------------- P19-001：先攻重建保留「本轮已行动前缀」 --------------------

  /**
   * 原实现按速度全量重排整张先攻表，本轮已在回绕后行动过的单位（索引在当前指针之前）
   * 会被重排到当前指针之后，`advanceTurn` 纯取模推进于是让它同一回合再行动一次，
   * 而 turnCount 并未进位 —— 玩家凭空多承受一整轮敌方伤害。
   */
  describe('P19-001：先攻重建不让本轮已行动单位二次行动', () => {
    it('Boss 召唤小怪后，本轮已行动过的敌人不被重排回待行动区', () => {
      const state = makeStateMock();
      // 本轮已回绕过一次：eA（回绕位 0）与 eB 均已行动，现在是 boss 的回合（索引 2）
      const eA = makeEnemy({ id: 'eA', stats: { str: 5, dex: 15, con: 5, int: 5, wis: 5, cha: 5 } });
      const eB = makeEnemy({ id: 'eB', stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 } });
      const boss = makeEnemy({ id: 'boss1', stats: { str: 5, dex: 10, con: 5, int: 5, wis: 5, cha: 5 } });
      const minion = makeEnemy({ id: 'm1', stats: { str: 5, dex: 20, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [eA, eB, boss, minion]);
      // 本轮已回绕过一次：eA（回绕位 0）、player、eB 均已行动，现在轮到 boss（索引 3）
      state.initiativeOrder.value = ['eA', 'player', 'eB', 'boss1'];
      state.currentInitiativeIndex.value = 3;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      // 已行动前缀保持原位，小怪只追加到待行动后缀
      // （旧行为：整表按速度重排把 eA/eB 拉到 boss 之后，二者本轮再行动一次）
      expect(state.initiativeOrder.value).toEqual(['eA', 'player', 'eB', 'boss1', 'm1']);
      expect(state.currentInitiativeIndex.value).toBe(3);
      // Boss 结束回合 → 新召唤的小怪行动 → 再回绕，eA 的第二次行动属下一回合
      expect(init.advanceTurn().unitId).toBe('m1');
      const turnCountBefore = state.turnCount.value;
      expect(init.advanceTurn().unitId).toBe('eA');
      expect(state.turnCount.value).toBeGreaterThan(turnCountBefore);
    });

    it('前缀中的阵亡单位被剔除，不参与保留', () => {
      const state = makeStateMock();
      const survivor = makeEnemy({ id: 'e2', stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 } });
      state.enemies = computed(() => [survivor]);
      // e1 已阵亡离场，但其行动记录仍构成前缀的一部分
      state.initiativeOrder.value = ['e1', 'player', 'e2'];
      state.currentInitiativeIndex.value = 2;
      const init = useInitiative(state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock());

      init.buildInitiativeOrder();

      expect(state.initiativeOrder.value).toEqual(['player', 'e2']);
      expect(state.currentInitiativeIndex.value).toBe(1);
    });
  });
});

// -------------------- P21-039：宠物先攻速度吃 getSpeedMod --------------------

describe('P21-039：宠物先攻速度应用 getSpeedMod 效果修正', () => {
  /**
   * 玩家速度 = dex(10) + 玩家侧修正（mock 恒为 0）。
   * 宠物基准速度分别取低于 / 高于玩家两种档位，用来观察速度效果能否真的改变行动顺序。
   */
  function build(opts: { petSpeed: number; petMod: number }) {
    const state = makeStateMock();
    const petEffects = createEmptyContainer();
    // reduceSum 按效果上下文分流：宠物容器返回 petMod，其余容器返回 0
    state.effectRegistry.reduceSum = vi.fn(
      (_container: unknown, _hook: string, ctxArg: { ownerType?: string }) =>
        (ctxArg?.ownerType === 'pet' ? opts.petMod : 0),
    ) as never;
    const pet = {
      petStore: {
        hasActivePet: true,
        activePet: { name: '猎豹', instanceId: 'pet_1', speed: opts.petSpeed, effects: petEffects },
      },
      createPetEffectContext: vi.fn(() => ({
        ownerId: 'pet_1', ownerType: 'pet', baseStats: { speed: opts.petSpeed }, currentHp: 20, maxHp: 20,
      })),
      petTakeTurn: vi.fn(),
    } as never;
    const init = useInitiative(
      state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock(), pet,
    );
    return { state, init, pet };
  }

  it('无速度效果：慢于玩家的宠物排在玩家之后（与修复前一致）', () => {
    const { state, init } = build({ petSpeed: 6, petMod: 0 });
    init.buildInitiativeOrder();
    expect(state.initiativeOrder.value).toEqual(['player', 'pet']);
  });

  it('猎豹 speed_up 计入先攻速度，把慢于玩家的宠物提到玩家之前', () => {
    const { state, init, pet } = build({ petSpeed: 6, petMod: 30 });
    init.buildInitiativeOrder();
    expect(state.initiativeOrder.value).toEqual(['pet', 'player']);
    // 修正必须读宠物自身的效果容器（speed_up 挂在 petInstance.effects 上）
    expect(pet.createPetEffectContext).toHaveBeenCalledWith(pet.petStore.activePet);
  });

  it('减速拖慢宠物：原本先手的宠物被排到玩家之后', () => {
    const { state, init } = build({ petSpeed: 12, petMod: -5 });
    init.buildInitiativeOrder();
    expect(state.initiativeOrder.value).toEqual(['player', 'pet']);
  });

  it('无激活宠物时不进先攻序列（回归）', () => {
    const state = makeStateMock();
    const init = useInitiative(
      state, makeLogMock(), makeMockCtx(), makeEnemyActionMock(), makeBossMock(), vi.fn(), makePassiveMock(),
      { petStore: { hasActivePet: false, activePet: null }, createPetEffectContext: vi.fn(), petTakeTurn: vi.fn() } as never,
    );
    init.buildInitiativeOrder();
    expect(state.initiativeOrder.value).toEqual(['player']);
  });
});
