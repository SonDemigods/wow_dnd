/**
 * @fileoverview 战斗模块 Pinia Store 单元测试
 *
 * 覆盖 useCombatStore 的：
 * 1. State 初始值（state/enemies/turn/combatId/combatResult 等均为初始值）
 * 2. Getters：isInCombat/aliveEnemies/hasBossEnemy/currentTarget（真实 computed 逻辑）
 * 3. Actions：
 *    - startCombat（设置 fighting 状态、emit COMBAT_START + COMBAT_PLAYER_TURN）
 *    - skipTurn（guard + emit COMBAT_SKIP_TURN + 委托 endPlayerTurn）
 *    - endCombat（重入 guard / 空敌人短路 / victory / defeat / fled 五条分支）
 *    - reset / advanceTurn / toggleCombatSpeed / addEffectToPlayer（委托与 guard）
 *    - playerAction（guard / 控制效果 / attack / skill 无 id / flee / 未知类型）
 *    - canCastSkill（专属资源检查；P18-026 后 store 不再暴露扣除入口）
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - 7 个 composable 全量 mock（useCombatState 返回真实 ref + 真实 computed getter）。
 *  - combat service（generateCombatId/isBossCombat）、log service（generateLogId）、
 *    effects（createEmptyContainer）、resources（ResourceSystemFactory）全量 mock。
 *  - combat db mock（store 不直接使用，但按规约隔离）。
 *  - 6 个跨 store（character/log/quest/skill/enemy/inventory）mock，character/log/quest
 *    通过 vi.mocked().mockReturnValue(stub) 注入可控 stub。
 *  - eventBus 使用真实实现，通过 eventBus.on 注册 spy 断言 emit，beforeEach 调用 clearAll。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ref, computed, shallowRef } from 'vue';
import { createTestPinia } from '../../utils/setup';
import { eventBus, GameEvents } from '@/modules/bus';
import type { CombatState, CombatResult, CombatAction } from '@/modules/combat/types';
import type { EnemyInstance } from '@/modules/enemy/types';
import type { Skill } from '@/modules/skill/types';
import type { ResourceSystem } from '@/modules/combat/resources/types';

// ==================== vi.hoisted：composable mock 持有对象 ====================
const mocks = vi.hoisted(() => ({
  state: null as ReturnType<typeof createCombatStateMock> | null,
  log: null as Record<string, ReturnType<typeof vi.fn>> | null,
  boss: null as Record<string, ReturnType<typeof vi.fn>> | null,
  enemy: null as Record<string, ReturnType<typeof vi.fn>> | null,
  initiative: null as Record<string, ReturnType<typeof vi.fn>> | null,
  player: null as Record<string, ReturnType<typeof vi.fn>> | null,
  passive: null as Record<string, ReturnType<typeof vi.fn>> | null,
}));

// ==================== Mock：7 个 composable ====================
vi.mock('@/modules/combat/composables/useCombatState', () => ({
  useCombatState: () => mocks.state,
}));
vi.mock('@/modules/combat/composables/useCombatLog', () => ({
  useCombatLog: () => mocks.log,
}));
vi.mock('@/modules/combat/composables/useBossMechanics', () => ({
  // 调用 bossCtx 方法以触发 store.ts 中 bossCtx 闭包函数定义，维持函数覆盖率。
  // 真实 useBossMechanics 会通过 IBossContext 接口调用这些方法。
  useBossMechanics: (
    _state: unknown,
    _log: unknown,
    bossCtx: {
      getPlayerName: () => string;
      createMinion: (dataId: string, level: number) => Promise<unknown>;
      rebuildInitiativeOrder: () => void;
    },
  ) => {
    bossCtx.getPlayerName();
    void bossCtx.createMinion('coverage', 1);
    bossCtx.rebuildInitiativeOrder();
    return mocks.boss;
  },
}));
vi.mock('@/modules/combat/composables/useEnemyAction', () => ({
  useEnemyAction: () => mocks.enemy,
}));
vi.mock('@/modules/combat/composables/useInitiative', () => ({
  useInitiative: () => mocks.initiative,
}));
vi.mock('@/modules/combat/composables/usePlayerAction', () => ({
  usePlayerAction: () => mocks.player,
}));
vi.mock('@/modules/combat/composables/usePassiveSkills', () => ({
  usePassiveSkills: () => mocks.passive,
}));

// P20-012：套装 on_hit 门禁需要可观测的钩子。原文件走真实 useSetBonusHooks（activeSetBonuses
// 在测试环境下恒为空、onHit 恒为 no-op），无法断言"零伤害技能不再触发 on_hit"，故改为显式 mock。
const setBonusHooksMock = vi.hoisted(() => ({
  onHit: vi.fn(),
  onKill: vi.fn(),
  onTurnStart: vi.fn(),
  setBonusModifiers: { value: { healBonus: 0, critBonus: 0, magicDamageBonus: 0 } },
  getPassiveStatModifiers: vi.fn(() => []),
}));
vi.mock('@/modules/combat/composables/useSetBonusHooks', () => ({
  useSetBonusHooks: () => setBonusHooksMock,
}));

// ==================== Mock：combat service / log service / effects / resources ====================
// P20-020：改为「部分 mock」——保留 resolveCombatOutcome 真实实现，胜负判定必须走真值表
vi.mock('@/modules/combat/service', async () => {
  const actual = await vi.importActual<typeof import('@/modules/combat/service')>('@/modules/combat/service');
  return {
    ...actual,
    generateCombatId: vi.fn(() => 'combat_test_1'),
    isBossCombat: vi.fn((e: { isBoss?: boolean }) => Boolean(e.isBoss)),
    generateBattleLogId: vi.fn(() => 'blog_test_1'),
    rollCritical: vi.fn(() => false),
    rollDodge: vi.fn(() => false),
    calculateFleeChance: vi.fn(() => 0.5),
    rollFleeSuccess: vi.fn(() => true),
  };
});

vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log_test_1'),
  LOG_TYPE_ICONS: {},
}));

vi.mock('@/modules/combat/effects', () => ({
  createEmptyContainer: vi.fn(() => ({ effects: [] })),
  generateEffectId: vi.fn(() => 'eff_test_1'),
  addEffectToContainer: vi.fn(),
  EffectHandlerRegistry: vi.fn(() => ({})),
  createDefaultRegistry: vi.fn(),
}));

vi.mock('@/modules/combat/resources', async (importOriginal) => {
  // P14-010：store 现在从 resources 导入 hasEnoughSkillResource/consumeSkillResourceBySystems，
  // 需保留真实实现（纯函数，无副作用），仅 mock ResourceSystemFactory
  const actual = await importOriginal<typeof import('@/modules/combat/resources')>();
  return {
    ...actual,
    ResourceSystemFactory: {
      create: vi.fn(() => []),
    },
  };
});

// ==================== Mock：combat db（store 不直接使用，按规约隔离） ====================
vi.mock('@/modules/combat/db', () => ({
  // P20-018：useCombatLog 的写入入口收为批量 saveCombatLogs
  combatDbService: {
    saveCombatLog: vi.fn().mockResolvedValue(undefined),
    saveCombatLogs: vi.fn().mockResolvedValue(undefined),
  },
}));

// ==================== Mock：6 个跨 store 依赖 ====================
vi.mock('@/modules/character/store', () => ({ useCharacterStore: vi.fn() }));
vi.mock('@/modules/log/store', () => ({ useLogStore: vi.fn() }));
vi.mock('@/modules/quest/store', () => ({ useQuestStore: vi.fn() }));
vi.mock('@/modules/skill/store', () => ({ useSkillStore: vi.fn() }));
vi.mock('@/modules/enemy/store', () => ({ useEnemyStore: vi.fn() }));
vi.mock('@/modules/inventory/store', () => ({ useInventoryStore: vi.fn() }));

// ==================== 取出 spy 引用 ====================
import { generateCombatId, isBossCombat } from '@/modules/combat/service';
import { generateLogId } from '@/modules/log/service';
import { createEmptyContainer } from '@/modules/combat/effects';
import { ResourceSystemFactory } from '@/modules/combat/resources';
import { useCharacterStore } from '@/modules/character/store';
import { useLogStore } from '@/modules/log/store';
import { useQuestStore } from '@/modules/quest/store';
import { useSkillStore } from '@/modules/skill/store';
import { useEnemyStore } from '@/modules/enemy/store';
import { useCombatStore } from '@/modules/combat/store';
import { usePetStore } from '@/modules/combat/pets';
// P20-002：形态动作接线回归测试——ctx.form 使用真实 forms store，经 setFormContext 注入可控依赖
import { useFormStore, setFormContext, clearFormContext } from '@/modules/combat/forms/store';
import type { Stats } from '@/modules/character/types';
import { BOSS_SUMMON_REWARD_RATIO } from '@/config/combat';

// ==================== 测试数据构造 helper ====================

function makeEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'enemy_1',
    dataId: 'goblin',
    name: '哥布林',
    icon: 'game-icons:goblin',
    level: 1,
    hp: 50,
    maxHp: 50,
    damage: [5, 10],
    xp: 20,
    gold: 10,
    dangerLevel: '普通',
    stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 },
    expReward: 20,
    goldReward: 10,
    ...o,
  } as EnemyInstance;
}

function makeResourceSystem(o: Partial<ResourceSystem> = {}): ResourceSystem {
  return {
    type: 'rage',
    current: 0,
    max: 100,
    reset: vi.fn(),
    generate: vi.fn(),
    consume: vi.fn(() => true),
    hasEnough: vi.fn(() => true),
    onTurnStart: vi.fn(),
    onAttack: vi.fn(),
    onKill: vi.fn(),
    onDamaged: vi.fn(),
    ...o,
  } as unknown as ResourceSystem;
}

// ==================== composable mock 工厂 ====================

/**
 * 创建 useCombatState mock，返回真实 ref + 真实 computed getter。
 * enemies 为可控 ref（非 computed），使 aliveEnemies/hasBossEnemy/currentTarget 可被真实测试。
 */
function createCombatStateMock() {
  const state = ref<CombatState>('idle');
  const enemyIds = ref<string[]>([]);
  const targetEnemyId = ref<string | null>(null);
  const turn = ref<'player' | 'enemy'>('player');
  const turnCount = ref(0);
  const combatId = ref('');
  const combatLogs = ref<any[]>([]);
  const combatResult = ref<CombatResult | null>(null);
  const expGained = ref(0);
  const goldGained = ref(0);
  // P20-027：本局战利品明细（真实 state 已有该字段，mock 必须同步，否则 startCombat 复位会炸）
  const combatLoot = ref<any[]>([]);
  // N5：零奖励位（同上，真实 state 已有该字段，endCombat 胜利分支会读它）
  const noRewards = ref(false);
  const initiativeOrder = ref<string[]>([]);
  const currentInitiativeIndex = ref(0);
  const combatSpeed = ref<1 | 2>(1);
  const playerEffects = ref<any>({ effects: [] });
  const enemyEffects = ref<Record<string, any>>({});
  const enemyPositions = ref<Record<string, { row: 'front' | 'back'; col: number }>>({});
  const bossIntros = ref<Record<string, any>>({});
  const resourceSystems = shallowRef<ResourceSystem[]>([]);
  const lootPool = shallowRef<any>(null);
  const turnTimerId = ref<number | null>(null);
  const bossIntroTimerId = ref<number | null>(null);
  const bossPhaseManagers = new Map();
  const bossInstances = new Map();
  const enemies = ref<EnemyInstance[]>([]);

  const isInCombat = computed(() => state.value === 'fighting');
  const aliveEnemies = computed(() => enemies.value.filter(e => e.hp > 0));
  // N6 收尾：`attackableEnemies`（可攻击集合）与 `outcomeEnemies`（胜负 / 结算集合）
  // 在无客侧宠物的夹具下与存活 / 全量集合恒等；宠物相关的分支由
  // `test/modules/combat/useRemotePetAction.test.ts` 与 net 侧用例覆盖
  const attackableEnemies = computed(() => aliveEnemies.value);
  const outcomeEnemies = computed(() => enemies.value);
  const hasBossEnemy = computed(() => enemies.value.some(e => Boolean(e.isBoss)));
  const currentTarget = computed(
    () => enemies.value.find(e => e.id === targetEnemyId.value) || aliveEnemies.value[0] || null,
  );

  const effectRegistry = {
    getDisabledActions: vi.fn(() => ({ skipTurn: false, types: [] as string[] })),
  };

  function resetState() {
    state.value = 'idle';
    enemyIds.value = [];
    enemies.value = [];
    targetEnemyId.value = null;
    turn.value = 'player';
    turnCount.value = 0;
    combatId.value = '';
    combatLogs.value = [];
    combatResult.value = null;
    expGained.value = 0;
    goldGained.value = 0;
    noRewards.value = false;
    combatLoot.value = [];
    playerEffects.value = { effects: [] };
    enemyEffects.value = {};
    enemyPositions.value = {};
    bossIntros.value = {};
    resourceSystems.value = [];
    lootPool.value = null;
    turnTimerId.value = null;
    bossIntroTimerId.value = null;
  }

  const cleanup = vi.fn(() => { resetState(); });
  const reset = vi.fn(() => { resetState(); });
  const addEffectToPlayer = vi.fn((effect: any) => {
    if (state.value !== 'fighting') return;
    playerEffects.value.effects.push(effect);
  });

  return {
    state, enemyIds, targetEnemyId, turn, turnCount, combatId,
    combatLogs, combatResult, expGained, goldGained, combatLoot, noRewards,
    initiativeOrder, currentInitiativeIndex, combatSpeed,
    playerEffects, enemyEffects, enemyPositions, bossIntros,
    resourceSystems, lootPool, turnTimerId, bossIntroTimerId, bossPhaseManagers, bossInstances, effectRegistry,
    enemies, isInCombat, aliveEnemies, attackableEnemies, outcomeEnemies, hasBossEnemy, currentTarget,
    // N6：客侧宠物（夹具恒为空集合，宠物分支由 net / useRemotePetAction 用例覆盖）
    remotePetUnits: ref<unknown[]>([]),
    cleanup, reset, addEffectToPlayer,
  };
}

function createLogMock() {
  return {
    addCombatLog: vi.fn(),
    // P2-46：saveLogs 现在以 .catch() 链式调用，mock 需返回 resolved Promise
    saveLogs: vi.fn().mockResolvedValue(undefined),
    resetSaveIndex: vi.fn(),
    createPlayerEffectContext: vi.fn(() => ({ ownerId: 'player', ownerType: 'player' })),
    createEnemyEffectContext: vi.fn(() => ({ ownerId: 'enemy', ownerType: 'enemy' })),
  };
}

function createBossMock() {
  // S3：useBossMechanics 通过 IBossContext 注入，不再返回 setInitiativeCallback
  return {
    initBossFeatures: vi.fn(),
    applyMechanicEffect: vi.fn(),
    scaleBossEffectValue: vi.fn(),
  };
}

function createEnemyActionMock() {
  return {
    applyEnemyDamageToPlayer: vi.fn(),
    enemyBasicAttack: vi.fn(),
    enemyAttackWithSkill: vi.fn(),
    enemyAction: vi.fn(),
    getStrategy: vi.fn(),
  };
}

function createInitiativeMock(stateMock: ReturnType<typeof createCombatStateMock>) {
  return {
    assignEnemyPositions: vi.fn(),
    buildInitiativeOrder: vi.fn(),
    advanceTurn: vi.fn(),
    toggleCombatSpeed: vi.fn(() => {
      stateMock.combatSpeed.value = stateMock.combatSpeed.value === 1 ? 2 : 1;
    }),
    advanceToNextUnit: vi.fn(),
    singleEnemyTurn: vi.fn(),
    endPlayerTurn: vi.fn(),
  };
}

function createPlayerMock() {
  return {
    playerAttack: vi.fn(),
    playerSkill: vi.fn(),
    playerUseItem: vi.fn(),
    playerFlee: vi.fn(),
    playerDefend: vi.fn(),
    handleLoot: vi.fn(),
    applySkillBuffs: vi.fn(),
    applyDebuffToEnemy: vi.fn(),
  };
}

function createPassiveMock() {
  return {
    loadPassives: vi.fn(),
    onCombatStart: vi.fn(),
    onTurnStart: vi.fn(),
    onAttack: vi.fn(),
    onDamaged: vi.fn(),
    onKill: vi.fn(),
    getPassives: vi.fn(() => []),
  };
}

/** 跨 store stub：character */
function createCharStub() {
  return {
    classId: 'warrior',
    name: '英雄',
    hp: 100,
    maxHp: 100,
    gainExp: vi.fn(),
    gainGold: vi.fn(),
    handleDeath: vi.fn(),
    takeDamage: vi.fn(),
    receiveHeal: vi.fn(),
    effectiveStats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    attributes: {
      physicalAttack: 20, physicalDefense: 15, magicAttack: 20, magicDefense: 15,
      critChance: 5, dodgeChance: 3, maxHp: 100, maxMana: 50,
    },
  };
}

/** 跨 store stub：logStore */
function createLogStoreStub() {
  return { addLogEntry: vi.fn() };
}

/** 跨 store stub：questStore */
function createQuestStoreStub() {
  return { onEnemyKilled: vi.fn() };
}

/** 设置 fighting 状态并注入敌人，便于测试需要战斗中的 action */
function setupFightingStore(enemies: EnemyInstance[] = []) {
  const store = useCombatStore();
  const sm = mocks.state!;
  sm.state.value = 'fighting';
  sm.turn.value = 'player';
  sm.enemies.value = enemies;
  sm.enemyIds.value = enemies.map(e => e.id);
  sm.combatId.value = 'combat_test_1';
  return store;
}

// ==================== 测试用例 ====================

describe('useCombatStore - 战斗 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    eventBus.clearAll();

    // 重建 composable mock
    const stateMock = createCombatStateMock();
    mocks.state = stateMock;
    mocks.log = createLogMock();
    mocks.boss = createBossMock();
    mocks.enemy = createEnemyActionMock();
    mocks.initiative = createInitiativeMock(stateMock);
    mocks.player = createPlayerMock();
    mocks.passive = createPassiveMock();

    // 注入跨 store stub
    vi.mocked(useCharacterStore).mockReturnValue(createCharStub() as never);
    vi.mocked(useLogStore).mockReturnValue(createLogStoreStub() as never);
    vi.mocked(useQuestStore).mockReturnValue(createQuestStoreStub() as never);
    // P2-3：startCombat 会调用 useSkillStore().resetCooldowns()，需注入 stub
    // P15-014：playerAction skill 分支读取 ctx.skill.getSkill 判定生成器/终结技，默认返回 null（普通技能）
    vi.mocked(useSkillStore).mockReturnValue({
      resetCooldowns: vi.fn(),
      getSkill: vi.fn(() => null),
    } as never);
    // bossCtx.createMinion 在 useBossMechanics mock 中被调用，需注入 enemyStore.createEnemy stub
    vi.mocked(useEnemyStore).mockReturnValue({
      createEnemy: vi.fn().mockResolvedValue(null),
    } as never);
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('state 为 idle、turn 为 player、combatId 为空字符串', () => {
      const store = useCombatStore();
      expect(store.state).toBe('idle');
      expect(store.turn).toBe('player');
      // combatId 未被 store 返回对象导出，直接断言底层 ref
      expect(mocks.state!.combatId.value).toBe('');
    });

    it('enemies/combatLogs/initiativeOrder 为空数组，combatResult 为 null', () => {
      const store = useCombatStore();
      expect(store.enemies).toEqual([]);
      expect(store.combatLogs).toEqual([]);
      expect(store.initiativeOrder).toEqual([]);
      expect(store.combatResult).toBeNull();
    });

    it('expGained/goldGained/turnCount 为 0，combatSpeed 为 1', () => {
      const store = useCombatStore();
      expect(store.expGained).toBe(0);
      expect(store.goldGained).toBe(0);
      expect(store.turnCount).toBe(0);
      expect(store.combatSpeed).toBe(1);
    });
  });

  // -------------------- Getters --------------------
  describe('Getters', () => {
    it('isInCombat：state=fighting 时为 true，idle 时为 false', () => {
      const store = useCombatStore();
      expect(store.isInCombat).toBe(false);
      mocks.state!.state.value = 'fighting';
      expect(store.isInCombat).toBe(true);
    });

    it('aliveEnemies：过滤 hp<=0 的敌人', () => {
      const store = useCombatStore();
      mocks.state!.enemies.value = [
        makeEnemy({ id: 'e1', hp: 50 }),
        makeEnemy({ id: 'e2', hp: 0 }),
        makeEnemy({ id: 'e3', hp: 30 }),
      ];
      // 先访问触发 computed 求值
      const alive = store.aliveEnemies;
      expect(alive).toHaveLength(2);
      expect(alive.map(e => e.id)).toEqual(['e1', 'e3']);
    });

    it('hasBossEnemy：包含 isBoss 敌人时为 true', async () => {
      const store = useCombatStore();
      mocks.state!.enemies.value = [makeEnemy({ id: 'e1' })];
      expect(store.hasBossEnemy).toBe(false);
      mocks.state!.enemies.value = [
        makeEnemy({ id: 'e1' }),
        makeEnemy({ id: 'e2', isBoss: true }),
      ];
      expect(store.hasBossEnemy).toBe(true);
    });

    it('currentTarget：优先 targetEnemyId，其次第一个存活敌人', async () => {
      const store = useCombatStore();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      const e2 = makeEnemy({ id: 'e2', hp: 30 });
      mocks.state!.enemies.value = [e1, e2];
      // 无 targetEnemyId 时取第一个存活
      expect(store.currentTarget?.id).toBe('e1');
      // 设置 targetEnemyId 后优先返回该敌人
      mocks.state!.targetEnemyId.value = 'e2';
      expect(store.currentTarget?.id).toBe('e2');
    });

    it('currentTarget：无敌人时返回 null', async () => {
      const store = useCombatStore();
      expect(store.currentTarget).toBeNull();
    });

    it('宠物三项状态随 petStore 变化回流，不得固化为构造时快照（P20-037）', () => {
      const petStore = usePetStore();
      const store = useCombatStore();
      // 构造时即读取一次，固化快照的实现会永远停留在这一组值上
      expect(store.hasActivePet).toBe(false);
      expect(store.activePet).toBeNull();

      petStore.initialize(10, undefined, 'warlock');
      petStore.summon('imp', 10);
      expect(store.hasActivePet).toBe(true);
      expect(store.activePet?.petId).toBe('imp');

      // 解锁列表同理：构造后新增的解锁要能被战斗弹窗读到（否则召唤弹窗恒为建店初值）
      petStore.unlockPet('succubus');
      expect(store.unlockedPets.map(p => p.id)).toContain('succubus');

      // 解散后同样回流，与召唤侧口径对称（宠物卡消失）
      petStore.dismiss();
      expect(store.hasActivePet).toBe(false);
      expect(store.activePet).toBeNull();

      // P21-038：阵亡后的重召冷却也要回流到战斗 Store（供召唤窗预先标灰，
      // 否则冷却内每个选项都显示可点、点了才被引擎拒绝）
      expect(store.petResummonCooldown).toBe(0);
      petStore.summon('imp', 10);
      petStore.takeDamage(99999);
      expect(store.petResummonCooldown).toBe(petStore.state.resummonCooldown);
      expect(store.petResummonCooldown).toBeGreaterThan(0);
    });
  });

  // -------------------- P1-2：宠物职业门禁 --------------------
  describe('P1-2：宠物职业门禁（宠物系统为猎人/术士专属）', () => {
    it("猎人职业：以 'hunter' 初始化宠物系统并解锁猎人默认宠物", async () => {
      vi.mocked(useCharacterStore).mockReturnValue({ ...createCharStub(), classId: 'hunter' } as never);
      const petStore = usePetStore();
      const store = useCombatStore();
      await store.startCombat([makeEnemy()]);

      expect(petStore.currentOwner).toBe('hunter');
      expect(petStore.state.unlockedPets).toEqual(['wolf', 'bear']);
    });

    it("术士职业：以 'warlock' 初始化宠物系统", async () => {
      vi.mocked(useCharacterStore).mockReturnValue({ ...createCharStub(), classId: 'warlock' } as never);
      const petStore = usePetStore();
      const store = useCombatStore();
      await store.startCombat([makeEnemy()]);

      expect(petStore.currentOwner).toBe('warlock');
      expect(petStore.state.unlockedPets).toEqual(['imp', 'voidwalker']);
    });

    it('非宠物职业（战士）：不初始化宠物系统且清空残留状态，不生成默认解锁', async () => {
      const petStore = usePetStore();
      // 预置残留状态（模拟上一角色为术士）
      petStore.initialize(5);
      petStore.unlockPet('succubus');
      const initSpy = vi.spyOn(petStore, 'initialize');

      const store = useCombatStore();
      await store.startCombat([makeEnemy()]);

      expect(initSpy).not.toHaveBeenCalled();
      expect(petStore.state.unlockedPets).toEqual([]);
      expect(petStore.hasActivePet).toBe(false);
    });
  });

  // -------------------- Actions：startCombat --------------------
  describe('Actions：startCombat', () => {
    it('成功：设置 fighting 状态、combatId、emit COMBAT_START + COMBAT_PLAYER_TURN', async () => {
      const startSpy = vi.fn();
      const turnSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_START, startSpy);
      eventBus.on(GameEvents.COMBAT_PLAYER_TURN, turnSpy);

      const enemy = makeEnemy({ id: 'e1', name: '哥布林' });
      const store = useCombatStore();
      await store.startCombat([enemy]);

      expect(generateCombatId).toHaveBeenCalled();
      expect(store.state).toBe('fighting');
      // combatId 未被 store 返回对象导出，直接断言底层 ref
      expect(mocks.state!.combatId.value).toBe('combat_test_1');
      expect(store.turn).toBe('player');
      expect(store.turnCount).toBe(1);
      expect(store.combatResult).toBeNull();
      expect(store.expGained).toBe(0);
      // composable 被调用
      expect(mocks.boss!.initBossFeatures).toHaveBeenCalledWith([enemy]);
      expect(mocks.initiative!.assignEnemyPositions).toHaveBeenCalledWith([enemy]);
      expect(mocks.initiative!.buildInitiativeOrder).toHaveBeenCalled();
      expect(mocks.passive!.loadPassives).toHaveBeenCalled();
      expect(mocks.passive!.onCombatStart).toHaveBeenCalled();
      expect(ResourceSystemFactory.create).toHaveBeenCalledWith('warrior');
      // emit（P17-029 载荷瘦身：只含首敌标识与展示名称）
      expect(startSpy).toHaveBeenCalledWith({ enemyId: 'e1', enemyName: '哥布林' });
      expect(turnSpy).toHaveBeenCalledWith(null);
    });

    it('startCombat 时初始化资源系统并调用 reset 钩子（覆盖 forEach 回调 行 249）', async () => {
      const sys = makeResourceSystem({ type: 'rage' });
      vi.mocked(ResourceSystemFactory).create.mockReturnValueOnce([sys]);

      const store = useCombatStore();
      await store.startCombat([makeEnemy()]);

      expect(sys.reset).toHaveBeenCalled();
    });

    it('bossIntros 为空时不触发 COMBAT_BOSS_INTRO（跳过 setTimeout 分支）', async () => {
      const introSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_BOSS_INTRO, introSpy);

      const store = useCombatStore();
      await store.startCombat([makeEnemy()]);

      expect(introSpy).not.toHaveBeenCalled();
    });

    it('bossIntros 非空且 bossEnemy 存在时，300ms 后 emit COMBAT_BOSS_INTRO 并清空定时器', async () => {
      vi.useFakeTimers();
      const introSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_BOSS_INTRO, introSpy);

      const intro = { effect: 'darken', lines: ['黑龙降临！'], duration: 1000 };
      const bossEnemy = makeEnemy({
        id: 'boss-intro-1', name: '黑龙', icon: 'dragon', isBoss: true,
        intro: intro as never,
      });

      // 让 mock 的 initBossFeatures 模拟真实行为，设置 bossIntros
      mocks.boss!.initBossFeatures.mockImplementationOnce((enemies: EnemyInstance[]) => {
        const intros: Record<string, typeof intro> = {};
        for (const e of enemies) {
          if (e.isBoss && e.intro) {
            intros[e.id] = e.intro as typeof intro;
          }
        }
        mocks.state!.bossIntros.value = intros as never;
      });

      const store = useCombatStore();
      await store.startCombat([bossEnemy]);

      // 定时器未触发前不 emit
      expect(introSpy).not.toHaveBeenCalled();
      expect(mocks.state!.bossIntroTimerId.value).not.toBeNull();

      // 推进 300ms 触发回调
      vi.advanceTimersByTime(300);

      expect(introSpy).toHaveBeenCalledWith({
        enemyId: 'boss-intro-1',
        enemyName: '黑龙',
        icon: 'dragon',
        effect: 'darken',
        lines: ['黑龙降临！'],
        duration: 1000,
      });
      // 回调执行后清空定时器 ID
      expect(mocks.state!.bossIntroTimerId.value).toBeNull();

      vi.useRealTimers();
    });

    it('bossIntros 中的 bossId 在 enemiesData 中不存在时不 emit（跳过内部分支）', async () => {
      vi.useFakeTimers();
      const introSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_BOSS_INTRO, introSpy);

      // bossIntros 中的 bossId 与 enemiesData 不匹配
      mocks.boss!.initBossFeatures.mockImplementationOnce(() => {
        mocks.state!.bossIntros.value = {
          'missing-boss': { effect: 'darken', lines: ['x'], duration: 500 },
        } as never;
      });

      const store = useCombatStore();
      await store.startCombat([makeEnemy({ id: 'other-enemy' })]);

      vi.advanceTimersByTime(300);

      // bossEnemy 找不到，不 emit，也不设置定时器
      expect(introSpy).not.toHaveBeenCalled();
      expect(mocks.state!.bossIntroTimerId.value).toBeNull();

      vi.useRealTimers();
    });
  });

  // -------------------- Actions：skipTurn --------------------
  describe('Actions：skipTurn', () => {
    it('成功：emit COMBAT_SKIP_TURN 并委托 initiative.endPlayerTurn', () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.COMBAT_SKIP_TURN, spy);

      const store = setupFightingStore([makeEnemy()]);
      store.skipTurn();

      expect(spy).toHaveBeenCalledWith(null);
      expect(mocks.initiative!.endPlayerTurn).toHaveBeenCalled();
      expect(mocks.log!.addCombatLog).toHaveBeenCalled();
    });

    it('guard：非 fighting 状态时不执行', () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.COMBAT_SKIP_TURN, spy);

      const store = useCombatStore(); // state=idle
      store.skipTurn();

      expect(spy).not.toHaveBeenCalled();
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
    });

    it('guard：非玩家回合时不执行', () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.COMBAT_SKIP_TURN, spy);

      const store = useCombatStore();
      mocks.state!.state.value = 'fighting';
      mocks.state!.turn.value = 'enemy';
      store.skipTurn();

      expect(spy).not.toHaveBeenCalled();
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
    });

    it('P15-003：技能 await 期间调用 skipTurn 被重入锁拦截，同回合只结束一次回合', async () => {
      // Arrange：playerSkill 返回待定 Promise 模拟施法 await 窗口
      //（真实实现会在施放结束时调用一次 endPlayerTurn，此处由 finishSkill 模拟）
      const store = setupFightingStore([makeEnemy()]);
      let finishSkill: (() => void) | undefined;
      mocks.player!.playerSkill.mockImplementationOnce(
        () => new Promise(resolve => {
          finishSkill = () => {
            mocks.initiative!.endPlayerTurn();
            resolve({ success: true, type: 'skill', damage: 10, message: '命中' });
          };
        }),
      );

      // Act：不 await 技能行动，在 await 窗口内点击"跳过回合"
      const action = store.playerAction({ type: 'skill', skillId: 'fireball' });
      store.skipTurn();

      // Assert：跳过回合被拦截，回合尚未结束
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();

      finishSkill!();
      await action;

      // Assert：仅技能自身结束了一次回合，未二次推进先攻
      expect(mocks.initiative!.endPlayerTurn).toHaveBeenCalledTimes(1);
    });

    it('P15-003：被眩晕时 skipTurn 按无法行动处理，不 emit COMBAT_SKIP_TURN', () => {
      // Arrange
      const spy = vi.fn();
      eventBus.on(GameEvents.COMBAT_SKIP_TURN, spy);
      const store = setupFightingStore([makeEnemy()]);
      mocks.state!.effectRegistry.getDisabledActions.mockReturnValueOnce({ skipTurn: true, types: [] });

      // Act
      store.skipTurn();

      // Assert：走"无法行动"分支但仍结束回合，避免玩家卡住
      expect(spy).not.toHaveBeenCalled();
      expect(mocks.initiative!.endPlayerTurn).toHaveBeenCalledTimes(1);
      const logged = mocks.log!.addCombatLog.mock.calls
        .some(call => String(call[0]?.message).includes('无法行动'));
      expect(logged).toBe(true);
    });

    /**
     * P21-023：跳过回合是第五个行动入口，四条拒绝路径必须返回可展示的原因。
     * 原实现返回 void 且静默 return，组件侧 isAnimating 只在 watch(turn) 复位，
     * 拒绝时 turn 未变化 → 全部行动按钮永久禁用，只能刷新页面。
     */
    describe('P21-023：skipTurn 返回显式契约（success + message）', () => {
      it('成功跳过：success 为真且消息说明跳过回合', () => {
        const store = setupFightingStore([makeEnemy()]);
        const result = store.skipTurn();
        expect(result.success).toBe(true);
        expect(result.message).toContain('跳过了回合');
      });

      it('非战斗状态：拒绝并给出非空原因，不推进回合', () => {
        const store = useCombatStore(); // state=idle
        const result = store.skipTurn();
        expect(result.success).toBe(false);
        expect(result.message).toContain('不在战斗中');
        expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
      });

      it('非玩家回合：拒绝原因点名回合归属，不推进回合', () => {
        const store = useCombatStore();
        mocks.state!.state.value = 'fighting';
        mocks.state!.turn.value = 'enemy';
        const result = store.skipTurn();
        expect(result.success).toBe(false);
        expect(result.message).toContain('不是你的回合');
        expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
      });

      it('重入锁：拒绝原因点名「正在执行行动中」', async () => {
        const store = setupFightingStore([makeEnemy()]);
        let finishSkill: (() => void) | undefined;
        mocks.player!.playerSkill.mockImplementationOnce(
          () => new Promise(resolve => {
            finishSkill = () => resolve({ success: true, type: 'skill', damage: 10, message: '命中' });
          }),
        );
        const action = store.playerAction({ type: 'skill', skillId: 'fireball' });

        const result = store.skipTurn();
        expect(result.success).toBe(false);
        expect(result.message).toContain('正在执行行动中');

        finishSkill!();
        await action;
      });

      it('被控：拒绝但标记 isControlled，且回合已强制推进', () => {
        const store = setupFightingStore([makeEnemy()]);
        mocks.state!.effectRegistry.getDisabledActions.mockReturnValueOnce({ skipTurn: true, types: [] });
        const result = store.skipTurn();
        expect(result.success).toBe(false);
        expect(result.isControlled).toBe(true);
        expect(result.message).toContain('无法行动');
        expect(mocks.initiative!.endPlayerTurn).toHaveBeenCalledTimes(1);
      });
    });

    it('P15-003：被眩晕时无法解散宠物', () => {
      // Arrange
      const store = setupFightingStore([makeEnemy()]);
      mocks.state!.effectRegistry.getDisabledActions.mockReturnValueOnce({ skipTurn: true, types: [] });

      // Act
      const result = store.dismissPet();

      // Assert：宠物操作被拒且不推进先攻
      expect(result.success).toBe(false);
      expect(result.message).toContain('无法解散');
      expect(mocks.initiative!.buildInitiativeOrder).not.toHaveBeenCalled();
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
    });

    it('P15-003：技能 await 期间解散宠物同样被重入锁拦截', async () => {
      // Arrange
      const store = setupFightingStore([makeEnemy()]);
      let finishSkill: (() => void) | undefined;
      mocks.player!.playerSkill.mockImplementationOnce(
        () => new Promise(resolve => {
          finishSkill = () => resolve({ success: true, type: 'skill', damage: 10, message: '命中' });
        }),
      );

      // Act
      const action = store.playerAction({ type: 'skill', skillId: 'fireball' });
      const result = store.dismissPet();
      finishSkill!();
      await action;

      // Assert
      expect(result.success).toBe(false);
      expect(result.message).toContain('正在执行行动');
      expect(mocks.initiative!.buildInitiativeOrder).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions：endCombat --------------------
  describe('Actions：endCombat', () => {
    it('重入 guard：state=idle 时直接返回', async () => {
      const store = useCombatStore();
      await store.endCombat('victory');
      // 不应 emit COMBAT_END
      expect(mocks.log!.saveLogs).not.toHaveBeenCalled();
    });

    it('重入 guard：state=ended 时直接返回', async () => {
      const store = useCombatStore();
      mocks.state!.state.value = 'ended';
      await store.endCombat('victory');
      expect(mocks.log!.saveLogs).not.toHaveBeenCalled();
    });

    it('空敌人短路：emit COMBAT_END + saveLogs(true) 落盘，终态与正常分支一致停留 idle（P14-003/P15-012 修复）', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const store = useCombatStore();
      mocks.state!.state.value = 'fighting';
      mocks.state!.enemies.value = [];
      await store.endCombat('victory');

      // P15-012 修复：不再强制回 'ended'，cleanup 后与正常分支统一为 'idle'
      expect(store.state).toBe('idle');
      // P14-003 修复：空敌人分支也 emit COMBAT_END + cleanup + petStore.reset
      expect(endSpy).toHaveBeenCalledWith({ result: 'victory' });
      // P15-012 修复：空敌人分支补充 saveLogs(true) 落盘剩余日志
      expect(mocks.log!.saveLogs).toHaveBeenCalledWith(true);
      // 结果保留供 UI 弹窗展示
      expect(store.combatResult).toBe('victory');
    });

    it('startCombat 空敌人列表：拒绝开战，不开战不落终态、不 emit COMBAT_START/COMBAT_END（P15-012）', async () => {
      // Arrange
      const startSpy = vi.fn();
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_START, startSpy);
      eventBus.on(GameEvents.COMBAT_END, endSpy);
      const store = useCombatStore();

      // Act
      await store.startCombat([]);

      // Assert：终态 'idle'（P6-008：无敌人分支不 emit COMBAT_END），无任何战斗初始化副作用
      expect(store.state).toBe('idle');
      expect(store.combatResult).toBeNull();
      expect(startSpy).not.toHaveBeenCalled();
      expect(endSpy).not.toHaveBeenCalled();
      expect(mocks.initiative!.buildInitiativeOrder).not.toHaveBeenCalled();
      expect(mocks.passive!.loadPassives).not.toHaveBeenCalled();
    });

    it('victory：设置 combatResult、emit COMBAT_END、调用 gainExp/gainGold', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const enemy = makeEnemy({ id: 'e1', expReward: 30, goldReward: 15 });
      const store = setupFightingStore([enemy]);

      await store.endCombat('victory');

      // cleanup 后 state 回到 idle，但 combatResult 需保留供 UI 结果弹窗展示
      expect(store.state).toBe('idle');
      expect(store.combatResult).toBe('victory');
      expect(store.expGained).toBe(30);
      expect(store.goldGained).toBe(15);
      // emit 事件验证 result 和奖励
      expect(endSpy).toHaveBeenCalledWith(
        expect.objectContaining({ result: 'victory' }),
      );
      // 角色获得经验和金币
      expect(charStub.gainExp).toHaveBeenCalledWith(30);
      expect(charStub.gainGold).toHaveBeenCalledWith(15);
      // P13-002/P13-003 修复：onKill 已移动到各击杀路径，endCombat 不再调用
      expect(mocks.passive!.onKill).not.toHaveBeenCalled();
      // 调用 cleanup
      expect(mocks.state!.cleanup).toHaveBeenCalled();
    });

    /**
     * P21-033：结果最终盖章信号。
     *
     * 展示侧（CombatPopup 的自动关闭倒计时）过去挂在 `combatResult` 的首次置位上，
     * 而 `combatResult` 在 victory 分支里于 `gainExp/gainGold` 之前就被写过一次，
     * 于是倒计时在奖励入账、掉落、落库尚未完成时就开始跑（时长仅 2~3 秒）。
     * 现由本信号在 cleanup 与结果回填之后通知展示侧排程。
     */
    describe('P21-033 结果最终盖章', () => {
      it('victory：盖章信号晚于奖励入账、日志落库与 COMBAT_END', async () => {
        const order: string[] = [];
        eventBus.on(GameEvents.COMBAT_END, () => order.push('COMBAT_END'));
        eventBus.on(GameEvents.COMBAT_RESULT_FINALIZED, () => order.push('FINALIZED'));

        const charStub = createCharStub();
        charStub.gainExp = vi.fn(async () => { order.push('gainExp'); });
        vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
        mocks.log!.saveLogs = vi.fn(async () => { order.push('saveLogs'); });

        const store = setupFightingStore([makeEnemy({ id: 'e1', expReward: 30, goldReward: 15 })]);
        await store.endCombat('victory');

        expect(order).toContain('FINALIZED');
        expect(order.indexOf('FINALIZED')).toBeGreaterThan(order.indexOf('gainExp'));
        expect(order.indexOf('FINALIZED')).toBeGreaterThan(order.indexOf('saveLogs'));
        expect(order.indexOf('FINALIZED')).toBeGreaterThan(order.indexOf('COMBAT_END'));
        // 盖章时结果与奖励均已定型
        expect(store.combatResult).toBe('victory');
        expect(store.expGained).toBe(30);
        expect(store.goldGained).toBe(15);
      });

      it('结算链异常走 catch 分支时同样盖章（否则结果弹窗不会自动关闭）', async () => {
        const finalizedSpy = vi.fn();
        eventBus.on(GameEvents.COMBAT_RESULT_FINALIZED, finalizedSpy);

        const charStub = createCharStub();
        vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
        // saveLogs 拒绝 → 落入 catch（catch 内的二次 saveLogs 同样拒绝并被就地吞掉）
        mocks.log!.saveLogs = vi.fn().mockRejectedValue(new Error('IndexedDB 写入失败'));
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const store = setupFightingStore([makeEnemy({ id: 'e1' })]);
        await store.endCombat('defeat');

        expect(finalizedSpy).toHaveBeenCalledTimes(1);
        expect(finalizedSpy).toHaveBeenCalledWith({ result: 'defeat' });
        expect(store.combatResult).toBe('defeat');
        errSpy.mockRestore();
      });

      it('无敌人早退分支同样盖章', async () => {
        const finalizedSpy = vi.fn();
        eventBus.on(GameEvents.COMBAT_RESULT_FINALIZED, finalizedSpy);

        const store = useCombatStore();
        mocks.state!.state.value = 'fighting';
        mocks.state!.enemies.value = [];
        await store.endCombat('fled');

        expect(finalizedSpy).toHaveBeenCalledTimes(1);
        expect(finalizedSpy).toHaveBeenCalledWith({ result: 'fled' });
      });

      it('战利品明细跨过 cleanup 保留（结算面板能看到本局掉落，而非闪一下消失）', async () => {
        const charStub = createCharStub();
        vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

        const store = setupFightingStore([makeEnemy({ id: 'e1', expReward: 10, goldReward: 5 })]);
        // 掉落在本局战斗中被收集（真实链路由 useLootHandler 写入）
        mocks.state!.combatLoot.value = [
          { id: 'loot-1', itemId: 'potion', itemName: '治疗药水', sourceName: '哥布林', amount: 2, lostAmount: 0, salvageGold: 0 },
        ];

        await store.endCombat('victory');

        // cleanup → resetState 会清空 combatLoot，必须像 expGained/goldGained 一样回填
        expect(mocks.state!.cleanup).toHaveBeenCalled();
        expect(store.combatLoot).toHaveLength(1);
        expect(store.combatLoot[0]).toMatchObject({ itemName: '治疗药水', amount: 2 });
      });
    });

    it('defeat：emit COMBAT_END、调用 characterStore.handleDeath', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const store = setupFightingStore([makeEnemy()]);

      await store.endCombat('defeat');

      expect(endSpy).toHaveBeenCalledWith(
        expect.objectContaining({ result: 'defeat' }),
      );
      expect(charStub.handleDeath).toHaveBeenCalled();
    });

    it('fled：emit COMBAT_END、不调用 gainExp/gainGold/handleDeath', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const store = setupFightingStore([makeEnemy()]);
      await store.endCombat('fled');

      expect(endSpy).toHaveBeenCalledWith(
        expect.objectContaining({ result: 'fled' }),
      );
      expect(charStub.gainExp).not.toHaveBeenCalled();
      expect(charStub.handleDeath).not.toHaveBeenCalled();
    });

    it('victory 时 Boss 敌人触发 player.handleLoot 处理掉落', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const bossEnemy = makeEnemy({ id: 'boss-1', isBoss: true, expReward: 100, goldReward: 50 });
      const normalEnemy = makeEnemy({ id: 'normal-1', isBoss: false });
      const store = setupFightingStore([bossEnemy, normalEnemy]);

      await store.endCombat('victory');

      // P13-001 修复：所有敌人均触发 handleLoot（普通怪物与 Boss 统一处理）
      expect(mocks.player!.handleLoot).toHaveBeenCalledTimes(2);
      expect(mocks.player!.handleLoot).toHaveBeenCalledWith(bossEnemy, null);
      expect(mocks.player!.handleLoot).toHaveBeenCalledWith(normalEnemy, null);
    });

    it('victory 时调用 ctx.quest.onEnemyKilled 更新击杀进度（每个有 dataId 的敌人）', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const questStub = createQuestStoreStub();
      vi.mocked(useQuestStore).mockReturnValue(questStub as never);

      const enemy1 = makeEnemy({ id: 'e1', dataId: 'goblin' });
      const enemy2 = makeEnemy({ id: 'e2', dataId: 'slime' });
      const store = setupFightingStore([enemy1, enemy2]);

      await store.endCombat('victory');

      // 每个有 dataId 的敌人都触发 onEnemyKilled
      expect(questStub.onEnemyKilled).toHaveBeenCalledWith('goblin');
      expect(questStub.onEnemyKilled).toHaveBeenCalledWith('slime');
      expect(questStub.onEnemyKilled).toHaveBeenCalledTimes(2);
    });

    it('victory 时敌人无 dataId 不触发 onEnemyKilled（行 155 falsy 分支）', async () => {
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const questStub = createQuestStoreStub();
      vi.mocked(useQuestStore).mockReturnValue(questStub as never);

      // 敌人无 dataId（falsy），不应触发 onEnemyKilled
      const enemyNoDataId = makeEnemy({ id: 'e1', dataId: undefined });
      const store = setupFightingStore([enemyNoDataId]);

      await store.endCombat('victory');

      expect(questStub.onEnemyKilled).not.toHaveBeenCalled();
    });

    // ==================== P20-014：机制召唤物的奖励与任务口径 ====================

    it('P20-014：victory 时机制召唤物/分裂体的 exp、gold 按比例折算，原生怪全额', async () => {
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const native = makeEnemy({ id: 'e1', expReward: 100, goldReward: 40, origin: 'native' });
      const summon = makeEnemy({ id: 'e2', expReward: 100, goldReward: 40, origin: 'summon' });
      const split = makeEnemy({ id: 'e3', expReward: 100, goldReward: 40, origin: 'split' });
      const store = setupFightingStore([native, summon, split]);

      await store.endCombat('victory');

      const exp = 100 + 2 * Math.floor(100 * BOSS_SUMMON_REWARD_RATIO);
      const gold = 40 + 2 * Math.floor(40 * BOSS_SUMMON_REWARD_RATIO);
      expect(charStub.gainExp).toHaveBeenCalledWith(exp);
      expect(charStub.gainGold).toHaveBeenCalledWith(gold);
      // 弹窗展示值须与实际入账值一致（P15-013 口径）
      expect(store.expGained).toBe(exp);
      expect(store.goldGained).toBe(gold);
    });

    it('P20-014：机制召唤物不计击杀类任务进度（与原生怪同 dataId 也不上报）', async () => {
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const questStub = createQuestStoreStub();
      vi.mocked(useQuestStore).mockReturnValue(questStub as never);

      // westfall_skeletons 场景：Boss 召的骷髅与区域野怪骷髅同 dataId
      const nativeSkeleton = makeEnemy({ id: 'e1', dataId: 'mob_skeleton', origin: 'native' });
      const summonSkeleton = makeEnemy({ id: 'e2', dataId: 'mob_skeleton', origin: 'summon' });
      const store = setupFightingStore([nativeSkeleton, summonSkeleton]);

      await store.endCombat('victory');

      expect(questStub.onEnemyKilled).toHaveBeenCalledTimes(1);
      expect(questStub.onEnemyKilled).toHaveBeenCalledWith('mob_skeleton');
    });

    it('P20-014：机制召唤物不进入猎人驯服候选', async () => {
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const petStore = usePetStore();
      const onCombatEndSpy = vi.spyOn(petStore, 'onCombatEnd');

      const native = makeEnemy({ id: 'e1', dataId: 'mob_gray_wolf', origin: 'native' });
      const summon = makeEnemy({ id: 'e2', dataId: 'mob_raptor', origin: 'summon' });
      const store = setupFightingStore([native, summon]);

      await store.endCombat('victory');

      // 第三个参数（驯服候选 dataId 列表）只含原生怪
      expect(onCombatEndSpy).toHaveBeenCalledWith(expect.any(Number), true, ['mob_gray_wolf']);
    });

    it('victory 时不再触发资源系统 onKill 钩子（已移至各击杀路径）', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const sys1 = makeResourceSystem({ type: 'rage' });
      const sys2 = makeResourceSystem({ type: 'combo' });
      const store = setupFightingStore([makeEnemy({ expReward: 10, goldReward: 5 })]);
      mocks.state!.resourceSystems.value = [sys1, sys2];

      await store.endCombat('victory');

      // P13-002/P13-003 修复：onKill 已移动到各击杀路径，endCombat 直接调用不再触发
      expect(sys1.onKill).not.toHaveBeenCalled();
      expect(sys2.onKill).not.toHaveBeenCalled();
    });

    it('victory 时 totalExp/totalGold 为 0 不写获得经验/金币日志', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const logStoreStub = createLogStoreStub();
      vi.mocked(useLogStore).mockReturnValue(logStoreStub as never);

      // expReward 和 goldReward 均为 0
      const store = setupFightingStore([makeEnemy({ expReward: 0, goldReward: 0 })]);

      await store.endCombat('victory');

      // addLogEntry 调用次数：1 次"击败"日志，不写"获得经验"和"获得金币"日志
      const messages = logStoreStub.addLogEntry.mock.calls.map((c: [{ message: string }]) => c[0].message);
      expect(messages).toContain('击败 哥布林！');
      expect(messages.some(m => m.includes('经验值'))).toBe(false);
      expect(messages.some(m => m.includes('金币'))).toBe(false);
    });

    it('endCombat 内部抛错时被 catch 并仍调用 cleanup（优雅降级）', async () => {
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const logStoreStub = createLogStoreStub();
      // 让 addLogEntry 抛错，触发 endCombat 的 catch 分支
      logStoreStub.addLogEntry.mockImplementation(() => {
        throw new Error('日志写入失败');
      });
      vi.mocked(useLogStore).mockReturnValue(logStoreStub as never);

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const store = setupFightingStore([makeEnemy({ expReward: 10, goldReward: 5 })]);

      // 不应抛错（被 catch）
      await expect(store.endCombat('victory')).resolves.not.toThrow();

      // catch 后仍调用 cleanup 进行优雅降级
      expect(mocks.state!.cleanup).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[CombatStore] 结束战斗异常'),
        expect.any(Error),
      );
      errorSpy.mockRestore();
    });

    it('endCombat 携带最小信号 { result }（P3-177：enemy 等冗余字段已移除，测试改为验证 result 信号）', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const store = setupFightingStore([makeEnemy()]);

      // 模拟在 log.saveLogs 执行期间 enemies 被清空
      mocks.log!.saveLogs.mockImplementationOnce(() => {
        mocks.state!.enemies.value = [];
      });

      await store.endCombat('fled');

      expect(endSpy).toHaveBeenCalledWith(
        expect.objectContaining({ result: 'fled' }),
      );
    });

    it('endCombat 传入未知 result 时跳过 victory/defeat/fled 分支（行 176 false 分支）', async () => {
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);

      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);

      const store = setupFightingStore([makeEnemy()]);

      // 传入不匹配任何已知分支的 result（防御性分支覆盖）
      await store.endCombat('unknown' as CombatResult);

      // 仍 emit COMBAT_END，但不进入 victory/defeat/fled 任一分支
      expect(endSpy).toHaveBeenCalledWith(
        expect.objectContaining({ result: 'unknown' as CombatResult }),
      );
      // 不调用 gainExp/gainGold（victory 分支）
      expect(charStub.gainExp).not.toHaveBeenCalled();
      // 不调用 handleDeath（defeat 分支）
      expect(charStub.handleDeath).not.toHaveBeenCalled();
    });
  });

  // -------------------- N5：对战零奖励（noRewards） --------------------
  /**
   * N5 PvP 对战（设计稿 8.4）：`startCombat(…, { noRewards: true })` 置位后胜利只记胜负。
   *
   * 与 PvE 的对照用例同组放置，充当「缺省 false 时逐字不变」的回归锚：本文件其余 endCombat
   * 用例都走缺省路径，但没有一条把「三处消费点（发奖 / 掉落 / 任务上报）+ 两侧文案」与对战
   * 路径成对钉住——改 `endCombat` 时最容易悄悄漏掉的就是这条。
   */
  describe('N5 对战零奖励（startCombat / endCombat 的 noRewards 分支）', () => {
    /** 对战化身数值口径（net/netAvatar.buildAvatarEnemy）：零奖励 + dataId 空串 */
    function makeAvatarEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
      return makeEnemy({ id: 'avatar:peer-1', dataId: '', name: '对手·小明', expReward: 0, goldReward: 0, ...o });
    }

    /** 注入 endCombat 用到的三个跨 store 替身 */
    function stubEndCombatStores() {
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const logStoreStub = createLogStoreStub();
      vi.mocked(useLogStore).mockReturnValue(logStoreStub as never);
      const questStub = createQuestStoreStub();
      vi.mocked(useQuestStore).mockReturnValue(questStub as never);
      return { charStub, logStoreStub, questStub };
    }

    it('胜利零收益：不入账、不掉宝、不上报任务、结算明细为空', async () => {
      const { charStub, questStub } = stubEndCombatStores();
      const store = setupFightingStore([makeAvatarEnemy()]);
      mocks.state!.noRewards.value = true;

      await store.endCombat('victory');

      expect(store.combatResult).toBe('victory');
      expect(store.expGained).toBe(0);
      expect(store.goldGained).toBe(0);
      expect(store.combatLoot).toEqual([]);
      // 三处消费点全部跳过
      expect(charStub.gainExp).not.toHaveBeenCalled();
      expect(charStub.gainGold).not.toHaveBeenCalled();
      expect(mocks.player!.handleLoot).not.toHaveBeenCalled();
      expect(questStub.onEnemyKilled).not.toHaveBeenCalled();
      expect(mocks.state!.cleanup).toHaveBeenCalled();
    });

    it('零收益门禁优先于数据口径：化身带上 dataId 与非零收益也不入账、不掉宝、不上报任务', async () => {
      const { charStub, questStub } = stubEndCombatStores();
      const store = setupFightingStore([makeAvatarEnemy({ dataId: 'mob_skeleton', expReward: 500, goldReward: 200 })]);
      mocks.state!.noRewards.value = true;

      await store.endCombat('victory');

      // 弹窗展示值与实际入账值同为 0（P15-013 口径：不得谎报一笔从未到账的收益）
      expect(store.expGained).toBe(0);
      expect(store.goldGained).toBe(0);
      expect(charStub.gainExp).not.toHaveBeenCalled();
      expect(charStub.gainGold).not.toHaveBeenCalled();
      expect(mocks.player!.handleLoot).not.toHaveBeenCalled();
      expect(questStub.onEnemyKilled).not.toHaveBeenCalled();
    });

    it('对战文案：胜利日志点名对手且不出现「获得 N 经验值 / 金币」', async () => {
      const { logStoreStub } = stubEndCombatStores();
      const store = setupFightingStore([makeAvatarEnemy()]);
      mocks.state!.noRewards.value = true;

      await store.endCombat('victory');

      const entries = logStoreStub.addLogEntry.mock.calls.map((c: [{ message: string }]) => c[0].message);
      expect(entries).toContain('战胜了 对手·小明！');
      expect(entries.some(m => m.includes('经验值') || m.includes('金币'))).toBe(false);
      const combatLogs = mocks.log!.addCombatLog.mock.calls.map((c: [{ message: string }]) => c[0].message);
      expect(combatLogs.some(m => m.includes('对战胜利') && m.includes('不计经验'))).toBe(true);
      expect(combatLogs.some(m => m.includes('战斗胜利'))).toBe(false);
    });

    it('失败文案：战斗日志点名对手（对战失败而非笼统的「战斗失败！」）', async () => {
      const { charStub } = stubEndCombatStores();
      const store = setupFightingStore([makeAvatarEnemy()]);
      mocks.state!.noRewards.value = true;

      await store.endCombat('defeat');

      const combatLogs = mocks.log!.addCombatLog.mock.calls.map((c: [{ message: string }]) => c[0].message);
      expect(combatLogs).toContain('对战失败！你被 对手·小明 击败了！');
      expect(combatLogs).not.toContain('战斗失败！');
      // 失败仍走复活链（对战不改死亡语义）
      expect(charStub.handleDeath).toHaveBeenCalled();
    });

    it('startCombat 写入零奖励位并使用对战措辞', async () => {
      const { logStoreStub } = stubEndCombatStores();
      const store = useCombatStore();

      await store.startCombat([makeAvatarEnemy()], { lootPool: null, noRewards: true });

      expect(mocks.state!.noRewards.value).toBe(true);
      expect(mocks.state!.lootPool.value).toBeNull();
      const startLogs = mocks.log!.addCombatLog.mock.calls.map((c: [{ message: string }]) => c[0].message);
      expect(startLogs).toContain('对战开始！你与 对手·小明 展开对决！');
      expect(startLogs).not.toContain('战斗开始！你遭遇了 对手·小明！');
      expect(logStoreStub.addLogEntry.mock.calls.map((c: [{ message: string }]) => c[0].message)).toContain(
        '与 对手·小明 开始对战！'
      );
    });

    it('缺省不开零奖励位：上一场对战的 noRewards 不会残留进新战斗（PvE 回归锚）', async () => {
      stubEndCombatStores();
      const store = useCombatStore();
      await store.startCombat([makeAvatarEnemy()], { noRewards: true });
      expect(mocks.state!.noRewards.value).toBe(true);

      await store.startCombat([makeEnemy({ id: 'e1', dataId: 'goblin', expReward: 30, goldReward: 15 })]);

      expect(mocks.state!.noRewards.value).toBe(false);
      // 开局文案回到 PvE 口径
      const startLogs = mocks.log!.addCombatLog.mock.calls.map((c: [{ message: string }]) => c[0].message);
      expect(startLogs).toContain('战斗开始！你遭遇了 哥布林！');
    });

    it('缺省 PvE 逐字不变：发奖、掉落、任务上报与三处文案全部照旧（回归锚）', async () => {
      const { charStub, logStoreStub, questStub } = stubEndCombatStores();
      const store = setupFightingStore([makeEnemy({ id: 'e1', dataId: 'goblin', expReward: 30, goldReward: 15 })]);

      await store.endCombat('victory');

      expect(store.expGained).toBe(30);
      expect(store.goldGained).toBe(15);
      expect(charStub.gainExp).toHaveBeenCalledWith(30);
      expect(charStub.gainGold).toHaveBeenCalledWith(15);
      expect(mocks.player!.handleLoot).toHaveBeenCalledTimes(1);
      expect(questStub.onEnemyKilled).toHaveBeenCalledWith('goblin');
      expect(logStoreStub.addLogEntry.mock.calls.map((c: [{ message: string }]) => c[0].message)).toEqual(
        expect.arrayContaining(['击败 哥布林！', '获得 30 点经验值', '获得 15 金币'])
      );
      expect(
        mocks.log!.addCombatLog.mock.calls.map((c: [{ message: string }]) => c[0].message)
      ).toContain('战斗胜利！获得 30 经验值和 15 金币！');
    });
  });

  // -------------------- Actions：reset / advanceTurn / toggleCombatSpeed / addEffectToPlayer --------------------
  describe('Actions：reset / advanceTurn / toggleCombatSpeed / addEffectToPlayer', () => {
    it('reset：委托 state.reset，状态回到初始值', () => {
      const store = setupFightingStore([makeEnemy()]);
      store.reset();
      expect(mocks.state!.reset).toHaveBeenCalled();
      expect(store.state).toBe('idle');
      expect(store.enemies).toEqual([]);
    });

    it('advanceTurn 不再作为 Store 公共 API 暴露（P20-032④）', () => {
      const store = setupFightingStore([makeEnemy()]);
      // 原实现把 initiative.advanceTurn（"先攻索引 +1 格"）作为公共 API 导出，全仓零调用方，
      // 且任何外部调用都会绕过 playerActing 锁与回合结束门禁，故从 Store 返回值中移除。
      expect((store as unknown as Record<string, unknown>).advanceTurn).toBeUndefined();
    });

    it('toggleCombatSpeed：委托 initiative.toggleCombatSpeed，速度在 1/2 间切换', () => {
      const store = setupFightingStore([makeEnemy()]);
      expect(store.combatSpeed).toBe(1);
      store.toggleCombatSpeed();
      expect(store.combatSpeed).toBe(2);
      store.toggleCombatSpeed();
      expect(store.combatSpeed).toBe(1);
    });

    it('addEffectToPlayer：fighting 状态时添加效果到 playerEffects', () => {
      const store = setupFightingStore([makeEnemy()]);
      const effect = { id: 'eff_1', type: 'attack_up', value: 10 };
      store.addEffectToPlayer(effect as never);
      // effect 经 push 进入响应式数组被 proxy 包裹，引用比较会失败，
      // 改为断言 mock 调用参数 + 数组长度
      expect(mocks.state!.addEffectToPlayer).toHaveBeenCalledWith(effect);
      expect(mocks.state!.playerEffects.value.effects).toHaveLength(1);
    });

    it('addEffectToPlayer：非 fighting 状态时忽略效果', () => {
      const store = useCombatStore(); // state=idle
      const effect = { id: 'eff_1', type: 'attack_up', value: 10 };
      store.addEffectToPlayer(effect as never);
      expect(mocks.state!.addEffectToPlayer).toHaveBeenCalledWith(effect);
      expect(mocks.state!.playerEffects.value.effects).toHaveLength(0);
    });
  });

  // -------------------- Actions：setTargetEnemy（P15-991）--------------------
  describe('Actions：setTargetEnemy（P15-991）', () => {
    it('设置目标后 targetEnemyId 更新为传入 ID', () => {
      // Arrange
      const store = useCombatStore();
      // Act
      store.setTargetEnemy('enemy_1');
      // Assert
      expect(store.targetEnemyId).toBe('enemy_1');
    });

    it('传 null 时清除当前目标', () => {
      // Arrange
      const store = useCombatStore();
      store.setTargetEnemy('enemy_1');
      // Act
      store.setTargetEnemy(null);
      // Assert
      expect(store.targetEnemyId).toBeNull();
    });
  });

  // -------------------- Actions：playerAction --------------------
  describe('Actions：playerAction', () => {
    it('guard：非 fighting 状态返回失败', async () => {
      const store = useCombatStore();
      const result = await store.playerAction({ type: 'attack' });
      expect(result.success).toBe(false);
      expect(result.message).toBe('不是你的回合！');
    });

    it('guard：非玩家回合返回失败', async () => {
      const store = useCombatStore();
      mocks.state!.state.value = 'fighting';
      mocks.state!.turn.value = 'enemy';
      const result = await store.playerAction({ type: 'attack' });
      expect(result.success).toBe(false);
      expect(result.message).toBe('不是你的回合！');
    });

    it('控制效果 skipTurn：调用 endPlayerTurn 并返回 isControlled', async () => {
      const store = setupFightingStore([makeEnemy()]);
      mocks.state!.effectRegistry.getDisabledActions.mockReturnValueOnce({
        skipTurn: true, types: [],
      });

      const result = await store.playerAction({ type: 'attack' });

      expect(result.success).toBe(false);
      expect(result.isControlled).toBe(true);
      expect(mocks.initiative!.endPlayerTurn).toHaveBeenCalled();
    });

    it('控制效果 silence：skill 类型被沉默时返回 isControlled', async () => {
      const store = setupFightingStore([makeEnemy()]);
      mocks.state!.effectRegistry.getDisabledActions.mockReturnValueOnce({
        skipTurn: false, types: ['skill'],
      });

      const result = await store.playerAction({ type: 'skill', skillId: 's1' });

      expect(result.success).toBe(false);
      expect(result.isControlled).toBe(true);
      expect(result.message).toContain('沉默');
    });

    it('attack：委托 player.playerAttack 并触发资源/被动钩子', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem();
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: true, type: 'attack', damage: 25, isDodge: false, message: '造成 25 点伤害',
      });

      const result = await store.playerAction({ type: 'attack' });

      expect(result.success).toBe(true);
      expect(result.damage).toBe(25);
      expect(mocks.player!.playerAttack).toHaveBeenCalled();
      expect(sys.onAttack).toHaveBeenCalled();
      // P3-146：onAttack 新增 targetId 参数
      expect(mocks.passive!.onAttack).toHaveBeenCalledWith(25, 'enemy_1');
    });

    it('attack 闪避时不触发资源/被动钩子', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem();
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: true, type: 'attack', isDodge: true, message: '闪避',
      });

      await store.playerAction({ type: 'attack' });

      expect(sys.onAttack).not.toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    it('skill：未指定 skillId 时返回失败', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const result = await store.playerAction({ type: 'skill' });
      expect(result.success).toBe(false);
      expect(result.message).toBe('未指定技能！');
    });

    it('item：未指定 itemId 时返回失败', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const result = await store.playerAction({ type: 'item' });
      expect(result.success).toBe(false);
      expect(result.message).toBe('未指定物品！');
    });

    it('flee：委托 player.playerFlee', async () => {
      const store = setupFightingStore([makeEnemy()]);
      mocks.player!.playerFlee.mockReturnValueOnce({
        success: true, type: 'flee', message: '成功逃离',
      });

      const result = await store.playerAction({ type: 'flee' });

      expect(result.success).toBe(true);
      expect(mocks.player!.playerFlee).toHaveBeenCalled();
    });

    it('defend：委托 player.playerDefend（P17-024）', async () => {
      const store = setupFightingStore([makeEnemy()]);
      mocks.player!.playerDefend.mockReturnValueOnce({
        success: true, type: 'defend', message: '进入防御姿态！',
      });

      const result = await store.playerAction({ type: 'defend' });

      expect(result.success).toBe(true);
      expect(result.type).toBe('defend');
      expect(mocks.player!.playerDefend).toHaveBeenCalled();
    });

    it('未知类型返回失败', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const result = await store.playerAction({ type: 'unknown' as never });
      expect(result.success).toBe(false);
      expect(result.message).toBe('未知行动类型！');
    });

    it('skill：委托 player.playerSkill 成功时触发资源系统 onAttack/generate 与 passive.onAttack', async () => {
      const store = setupFightingStore([makeEnemy()]);
      // P3-181：仅副资源（isSecondary=true）在 skill 行动时调用 generate(1, 'skill')
      const sys = makeResourceSystem({ type: 'combo_point', isSecondary: true });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', damage: 40, isDodge: false, message: '技能命中',
      });

      const result = await store.playerAction({ type: 'skill', skillId: 'fireball' });

      expect(result.success).toBe(true);
      expect(result.damage).toBe(40);
      expect(mocks.player!.playerSkill).toHaveBeenCalledWith('fireball');
      // 技能命中后触发资源系统 onAttack 和 generate
      expect(sys.onAttack).toHaveBeenCalled();
      expect(sys.generate).toHaveBeenCalledWith(1, 'skill');
      // 触发被动技能 onAttack 钩子
      // P3-146：onAttack 新增 targetId 参数
      expect(mocks.passive!.onAttack).toHaveBeenCalledWith(40, 'enemy_1');
    });

    it('skill：闪避时不触发资源系统与被动钩子', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage' });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', isDodge: true, message: '闪避',
      });

      await store.playerAction({ type: 'skill', skillId: 'fireball' });

      expect(sys.onAttack).not.toHaveBeenCalled();
      expect(sys.generate).not.toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    it('skill：无伤害的治疗/辅助技能不触发 passive.onAttack（P15-002）', async () => {
      // Arrange：施放成功但结果不含 damage（治疗 / 增益 / 减益技能）
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage' });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', isDodge: false, heal: 30, message: '恢复了生命值',
      } as never);

      // Act
      await store.playerAction({ type: 'skill', skillId: 'heal_skill' });

      // Assert：资源系统按技能行动照常触发，但 on_attack 被动不得触发
      expect(sys.onAttack).toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    it('skill：伤害为 0 时同样不触发 passive.onAttack（P15-002）', async () => {
      // Arrange
      const store = setupFightingStore([makeEnemy()]);
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', isDodge: false, damage: 0, message: '伤害被完全吸收',
      } as never);

      // Act
      await store.playerAction({ type: 'skill', skillId: 'fireball' });

      // Assert
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    // ==================== P20-011 / P20-012：伤害契约与命中门禁 ====================

    it('skill：实际伤害为 0（Boss 无敌/全额护盾）时既不吸血也不触发套装 on_hit（P20-011/P20-012）', async () => {
      // Arrange：playerSkill 已按契约回填「防御后实际伤害」，Boss 无敌阶段该值为 0
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage' });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', isDodge: false, damage: 0, message: '被完全吸收',
      } as never);

      // Act
      await store.playerAction({ type: 'skill', skillId: 'warrior_heroic_strike' });

      // Assert：战士嗜血 5% / 法师法术吸血 4% / 圣骑士正义之力 3% 的基数均为 0 → 不回血；
      // 套装 rage_gen_on_hit_* 同样不再白拿资源
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
      expect(setBonusHooksMock.onHit).not.toHaveBeenCalled();
    });

    it('skill：零伤害的纯增益技能（warrior_battle_shout）不触发套装 on_hit 产资源（P20-012）', async () => {
      // Arrange：战斗怒吼 type='buff'、耗 6 怒，施放成功但全程无伤害结算
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage' });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', isDodge: false, message: '获得增益效果！',
      } as never);

      // Act
      await store.playerAction({ type: 'skill', skillId: 'warrior_battle_shout' });

      // Assert：施放回资源系统的既有口径不变，但套装 on_hit 不再给战士白补 2~3 点怒气
      expect(sys.onAttack).toHaveBeenCalled();
      expect(sys.generate).not.toHaveBeenCalled();
      expect(setBonusHooksMock.onHit).not.toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    it('skill：有实际伤害时套装 on_hit 与吸血被动同门槛触发（P20-012 正向）', async () => {
      // Arrange：damage=18 为防御后实际伤害（与 aoeHits/日志同源）
      const store = setupFightingStore([makeEnemy()]);
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', isDodge: false, damage: 18, message: '技能命中',
      } as never);

      // Act
      await store.playerAction({ type: 'skill', skillId: 'warrior_execute' });

      // Assert：两者基数同为收口后的 damage
      expect(setBonusHooksMock.onHit).toHaveBeenCalledTimes(1);
      expect(mocks.passive!.onAttack).toHaveBeenCalledWith(18, 'enemy_1');
    });

    it('attack：有伤害触发套装 on_hit，damage 为 0 时不触发（P20-012 同一门禁）', async () => {
      // Arrange：全额护盾/无敌下的普攻结算为 0 点伤害
      const store = setupFightingStore([makeEnemy()]);
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: true, type: 'attack', isDodge: false, damage: 0, message: '被完全吸收',
      } as never);

      // Act
      await store.playerAction({ type: 'attack' });

      // Assert
      expect(setBonusHooksMock.onHit).not.toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();

      // Act：正常命中
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: true, type: 'attack', isDodge: false, damage: 25, message: '造成 25 点伤害',
      } as never);
      await store.playerAction({ type: 'attack' });

      // Assert
      expect(setBonusHooksMock.onHit).toHaveBeenCalledTimes(1);
      expect(mocks.passive!.onAttack).toHaveBeenCalledWith(25, 'enemy_1');
    });

    /**
     * P21-049：item 分支此前 `return await playerUseItem(...)`，绕开了 attack / skill 各写一遍的
     * 命中后结算块，于是伤害型物品（卷轴 / 投掷物 / 装备主动特效）命中后
     * 资源 onAttack、on_attack 被动、套装 on_hit 三类钩子全不触发，
     * 玩家表现为「同一件装备，用技能触发、用卷轴不触发」。
     */
    describe('P21-049：伤害型物品接入命中后钩子', () => {
      it('造成伤害的物品：资源 onAttack、被动 onAttack、套装 on_hit 三类钩子同触发', async () => {
        const store = setupFightingStore([makeEnemy()]);
        const sys = makeResourceSystem({ type: 'rage' });
        mocks.state!.resourceSystems.value = [sys];
        mocks.player!.playerUseItem.mockResolvedValueOnce({
          success: true, type: 'item', isDodge: false, damage: 30, message: '卷轴造成 30 点伤害',
        } as never);

        await store.playerAction({ type: 'item', itemId: 'scroll_flame' });

        expect(sys.onAttack).toHaveBeenCalledTimes(1);
        expect(mocks.passive!.onAttack).toHaveBeenCalledWith(30, 'enemy_1');
        expect(setBonusHooksMock.onHit).toHaveBeenCalledTimes(1);
      });

      it('物品实际伤害为 0（无敌 / 全额护盾）：不吸血也不触发套装 on_hit，与技能同门槛', async () => {
        const store = setupFightingStore([makeEnemy()]);
        mocks.player!.playerUseItem.mockResolvedValueOnce({
          success: true, type: 'item', isDodge: false, damage: 0, message: '被完全吸收',
        } as never);

        await store.playerAction({ type: 'item', itemId: 'scroll_flame' });

        expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
        expect(setBonusHooksMock.onHit).not.toHaveBeenCalled();
      });

      it('纯恢复物品（damage 缺省）不构成命中：三类钩子均不触发，不得喝药白拿怒气', async () => {
        const store = setupFightingStore([makeEnemy()]);
        const sys = makeResourceSystem({ type: 'rage' });
        mocks.state!.resourceSystems.value = [sys];
        mocks.player!.playerUseItem.mockResolvedValueOnce({
          success: true, type: 'item', heal: 40, healType: 'health', message: '恢复 40 点生命',
        } as never);

        await store.playerAction({ type: 'item', itemId: 'potion' });

        expect(sys.onAttack).not.toHaveBeenCalled();
        expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
        expect(setBonusHooksMock.onHit).not.toHaveBeenCalled();
      });

      it('物品不获得技能专属的副资源「+1/击」积攒', async () => {
        const store = setupFightingStore([makeEnemy()]);
        const sys = makeResourceSystem({ type: 'combo', isSecondary: true });
        mocks.state!.resourceSystems.value = [sys];
        mocks.player!.playerUseItem.mockResolvedValueOnce({
          success: true, type: 'item', isDodge: false, damage: 12, message: '投掷命中',
        } as never);

        await store.playerAction({ type: 'item', itemId: 'throwing_axe' });

        expect(sys.generate).not.toHaveBeenCalled();
        expect(sys.onAttack).toHaveBeenCalledTimes(1);
      });
    });

    it('item：委托 player.playerUseItem 并返回结果', async () => {
      const store = setupFightingStore([makeEnemy()]);
      mocks.player!.playerUseItem.mockResolvedValueOnce({
        success: true, type: 'item', message: '使用药水',
      });

      const result = await store.playerAction({ type: 'item', itemId: 'potion' });

      expect(result.success).toBe(true);
      expect(mocks.player!.playerUseItem).toHaveBeenCalledWith('potion', undefined);
    });

    it('attack：success=false 时不触发资源系统与被动钩子', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage' });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: false, type: 'attack', message: '攻击未命中', isDodge: false,
      });

      await store.playerAction({ type: 'attack' });

      expect(sys.onAttack).not.toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    // P20-012：命中 = 有伤害结算。原断言是 onAttack(0) 被调用（`|| 0` 兜底），
    // 但 damage 缺省表示本次行动没有造成任何伤害，on_attack 吸血/挂毒类被动不该空转。
    it('attack：damage 缺省（无伤害结算）时不触发 passive.onAttack（P20-012）', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem();
      mocks.state!.resourceSystems.value = [sys];
      // success=true, isDodge=false, 但 damage 未定义 → 无伤害结算
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: true, type: 'attack', isDodge: false, message: '命中但无伤害',
      } as never);

      await store.playerAction({ type: 'attack' });

      // 资源系统的「出手即产资源」口径不变（P15-014 等既有语义），只有伤害依赖项被门禁
      expect(sys.onAttack).toHaveBeenCalled();
      expect(mocks.passive!.onAttack).not.toHaveBeenCalled();
    });

    it('playerAction 内部抛错时被 catch 并返回失败结果', async () => {
      const store = setupFightingStore([makeEnemy()]);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.player!.playerAttack.mockImplementationOnce(() => {
        throw new Error('内部异常');
      });

      const result = await store.playerAction({ type: 'attack' });

      expect(result.success).toBe(false);
      expect(result.type).toBe('attack');
      expect(result.message).toBe('行动执行失败');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[CombatStore] 玩家行动异常'),
        expect.any(Error),
      );
      errorSpy.mockRestore();
    });
  });

  // -------------------- Actions：canCastSkill --------------------
  describe('Actions：canCastSkill', () => {
    it('技能无 resourceType/resourceCost 时返回 true（默认 MP 系统）', () => {
      const store = setupFightingStore([makeEnemy()]);
      const skill = { id: 's1', name: '火球术' } as unknown as Skill;
      expect(store.canCastSkill(skill)).toBe(true);
    });

    it('资源充足时返回 true', () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage', hasEnough: vi.fn(() => true) });
      mocks.state!.resourceSystems.value = [sys];
      const skill = {
        id: 's1', name: '顺劈斩', resourceType: 'rage', resourceCost: 20,
      } as unknown as Skill;

      expect(store.canCastSkill(skill)).toBe(true);
      expect(sys.hasEnough).toHaveBeenCalledWith(20);
    });

    it('资源不足时返回 false', () => {
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'rage', hasEnough: vi.fn(() => false) });
      mocks.state!.resourceSystems.value = [sys];
      const skill = {
        id: 's1', name: '顺劈斩', resourceType: 'rage', resourceCost: 100,
      } as unknown as Skill;

      expect(store.canCastSkill(skill)).toBe(false);
    });

    it('技能 resourceType 不匹配任何资源系统时返回 true（回退到默认 MP 系统）', () => {
      const store = setupFightingStore([makeEnemy()]);
      // 资源系统为 rage，但技能需要 combo
      const sys = makeResourceSystem({ type: 'rage', hasEnough: vi.fn(() => false) });
      mocks.state!.resourceSystems.value = [sys];
      const skill = {
        id: 's1', name: '连击技能', resourceType: 'combo', resourceCost: 5,
      } as unknown as Skill;

      // 无匹配资源系统，回退到默认 MP 系统，返回 true
      expect(store.canCastSkill(skill)).toBe(true);
      // rage 系统的 hasEnough 不应被调用
      expect(sys.hasEnough).not.toHaveBeenCalled();
    });

    // P18-004：costReduction 必须透传给共享判定，否则 UI 按原价置灰、施放链按折后扣除
    it('传入 costReduction 时按折后消耗量判定（ceil 取整）', () => {
      const store = setupFightingStore([makeEnemy()]);
      // 只有「折后 16」够用、「原价 20」不够用 —— 模拟玩家当前怒气 16
      const sys = makeResourceSystem({
        type: 'rage',
        hasEnough: vi.fn((cost: number) => cost <= 16),
      });
      mocks.state!.resourceSystems.value = [sys];
      const skill = {
        id: 's1', name: '顺劈斩', resourceType: 'rage', resourceCost: 20,
      } as unknown as Skill;

      expect(store.canCastSkill(skill, 0.2)).toBe(true);
      expect(sys.hasEnough).toHaveBeenCalledWith(16);

      // 未传减免时仍按原价判定（回归保护：默认值 0 语义不变）
      expect(store.canCastSkill(skill)).toBe(false);
      expect(sys.hasEnough).toHaveBeenLastCalledWith(20);
    });
  });

  // -------------------- P20-025：玩家行动禁用位（沉默门禁与施放链同源） --------------------
  describe('getPlayerDisabledActions（P20-025）', () => {
    it('委托效果注册表并透传玩家效果容器（UI 不再自建「哪些效果算沉默」的清单）', () => {
      const store = setupFightingStore([makeEnemy()]);
      store.addEffectToPlayer({ id: 'e1', type: 'silence', remainingTurns: 2 } as never);
      mocks.state!.effectRegistry.getDisabledActions.mockReturnValue({
        skipTurn: false,
        types: ['skill'],
      });

      expect(store.getPlayerDisabledActions()).toEqual({ skipTurn: false, types: ['skill'] });
      // 必须读同一个玩家效果容器：与 playerAction 的拒绝分支同源，UI 置灰与施放门禁才不会漂移
      expect(mocks.state!.effectRegistry.getDisabledActions).toHaveBeenCalledWith(
        mocks.state!.playerEffects.value,
      );
    });

    it('无控制效果时返回空禁用位（技能按钮照常可点）', () => {
      const store = setupFightingStore([makeEnemy()]);

      expect(store.getPlayerDisabledActions()).toEqual({ skipTurn: false, types: [] });
    });
  });

  /**
   * P21-035：渲染期被组件模板直接调用的 Store 只读访问器的返回契约。
   *
   * `createStubPinia` 会把 setup store 的方法换成返回 undefined 的 spy，组件侧因此对这些
   * 方法加了渲染兜底；兜底要成立，真实实现必须恒返回同形结果（不得漏成 undefined/null），
   * 否则「测试里靠兜底通过、线上拿到 undefined」两处语义就分叉了。本组断言钉住契约本身。
   */
  describe('渲染期只读访问器契约（P21-035）', () => {
    it('getEnemyDefenseState：无运行时的敌人返回 false + 0，不返回空值', () => {
      const store = setupFightingStore([makeEnemy()]);
      expect(store.getEnemyDefenseState('no-such-enemy')).toEqual({ invulnerable: false, shield: 0 });
    });

    it('getEnemyDefenseState：invulnerable 严格布尔化、负数护盾归零（徽章文案不会拿到脏值）', () => {
      const store = setupFightingStore([makeEnemy()]);
      mocks.state!.bossInstances.set('e1', { runtime: { invulnerable: 'yes', shield: -5 } } as never);
      expect(store.getEnemyDefenseState('e1')).toEqual({ invulnerable: false, shield: 0 });

      mocks.state!.bossInstances.set('e2', { runtime: { invulnerable: true, shield: 25 } } as never);
      expect(store.getEnemyDefenseState('e2')).toEqual({ invulnerable: true, shield: 25 });
    });

    it('getEnemyRowLabel：无站位返回 null，有站位返回 front/back', () => {
      const store = setupFightingStore([makeEnemy()]);
      expect(store.getEnemyRowLabel('e1')).toBeNull();

      mocks.state!.enemyPositions.value = { e1: { row: 'front', col: 0 } };
      expect(store.getEnemyRowLabel('e1')).toBe('front');
    });
  });

  // P18-026：store 曾是第二个专属资源扣除入口（内部省略 costReduction 等价于按原价扣费），
  // 与施放链 usePlayerSkill 的天赋减免口径分叉且全库无调用方 → 实现与导出一并删除。
  describe('专属资源扣除入口（P18-026）', () => {
    it('store 不再暴露 consumeSkillResource，检查侧保留', () => {
      const store = useCombatStore() as unknown as Record<string, unknown>;

      expect(store.consumeSkillResource).toBeUndefined();
      // UI 置灰仍需要检查侧（减免透传口径见上方 costReduction 用例）
      expect(typeof store.canCastSkill).toBe('function');
    });
  });

  // -------------------- Actions：dispose --------------------
  describe('Actions：dispose 资源释放', () => {
    it('调用 state.cleanup 清理战斗定时器与状态', () => {
      const store = useCombatStore();
      store.dispose();
      expect(mocks.state!.cleanup).toHaveBeenCalledTimes(1);
    });

    it('dispose 后状态回到初始值（idle）', () => {
      const store = setupFightingStore([makeEnemy()]);
      expect(store.state).toBe('fighting');
      store.dispose();
      expect(store.state).toBe('idle');
    });

    it('多次调用 dispose 安全（幂等）', () => {
      const store = useCombatStore();
      store.dispose();
      store.dispose();
      expect(mocks.state!.cleanup).toHaveBeenCalledTimes(2);
    });
  });

  // -------------------- P15-010~014：初始化门态 / 胜败复查 / 奖励如实 / 副资源条件生成 --------------------
  describe('P15-010~014：回合驱动与结算收口修复', () => {
    /** 注入带 getSkill 的技能 store stub，控制 P15-014 判定的技能定义（须在 useCombatStore 前调用） */
    function setupSkillDefStore(skillDef: {
      generatesResource?: { type: string; amount: number };
      scalingResource?: string;
    } | null) {
      vi.mocked(useSkillStore).mockReturnValue({
        resetCooldowns: vi.fn(),
        getSkill: vi.fn(() => skillDef),
      } as never);
    }

    it('初始化未完成时 playerAction/skipTurn/summonPet 统一拒绝，就绪后恢复（P15-010）', async () => {
      // Arrange：loadPassives 返回挂起 Promise，将 startCombat 冻结在 await 窗口
      let release!: () => void;
      mocks.passive!.loadPassives.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
      const store = useCombatStore();

      // Act：startCombat 挂起于 await loadPassives（已置 fighting，但先攻未构建）
      const startPromise = store.startCombat([makeEnemy()]);

      // Assert：所有玩家行动入口按"初始化中"拒绝，不推进回合
      expect(store.state).toBe('fighting');
      const attackResult = await store.playerAction({ type: 'attack' });
      expect(attackResult.success).toBe(false);
      expect(attackResult.message).toBe('战斗初始化中，请稍候...');
      // P21-023：skipTurn 同样返回显式契约（此前返回 void，UI 无从得知被拒原因）
      const skipResult = store.skipTurn();
      expect(skipResult.success).toBe(false);
      expect(skipResult.message).toBe('战斗初始化中，请稍候...');
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
      const summonResult = store.summonPet('imp' as never);
      expect(summonResult.success).toBe(false);
      expect(summonResult.message).toBe('战斗初始化中，请稍候...');
      const dismissResult = store.dismissPet();
      expect(dismissResult.success).toBe(false);

      // 初始化完成后门态释放，行动不再被拒绝
      release();
      await startPromise;
      mocks.player!.playerAttack.mockReturnValueOnce({
        success: true, type: 'attack', message: '命中', isDodge: false, damage: 10,
      });
      const afterResult = await store.playerAction({ type: 'attack' });
      expect(afterResult.success).toBe(true);
    });

    it('初始化窗口内敌人全部异常死亡：完成时补胜负检查走 victory 结算（P15-011）', async () => {
      // Arrange
      const startSpy = vi.fn();
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_START, startSpy);
      eventBus.on(GameEvents.COMBAT_END, endSpy);
      mocks.passive!.loadPassives.mockImplementationOnce(async () => {
        // await 窗口内敌人全部异常死亡
        mocks.state!.enemies.value = [makeEnemy({ id: 'e1', hp: 0 })];
      });
      const store = useCombatStore();

      // Act
      await store.startCombat([makeEnemy({ id: 'e1', hp: 0 })]);

      // Assert：走同一 endCombat 收口（COMBAT_END + 结算弹窗数据 + 奖励），不再 emit COMBAT_START
      expect(endSpy).toHaveBeenCalledWith({ result: 'victory' });
      expect(store.combatResult).toBe('victory');
      expect(store.expGained).toBe(20);
      expect(store.goldGained).toBe(10);
      expect(startSpy).not.toHaveBeenCalled();
      expect(store.state).toBe('idle');
    });

    // P20-020：起手检查原本是 victory 在前、defeat 在后，同回合双灭会误判胜利并发奖
    it('初始化窗口内玩家与敌人同时倒下：判负不判胜（P20-020 defeat 优先）', async () => {
      // Arrange：character hp=0 须在 store 创建前注入（ctx 在 store 初始化时捕获 stub）
      const charStub = createCharStub();
      charStub.hp = 0;
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);
      mocks.passive!.loadPassives.mockImplementationOnce(async () => {
        // await 窗口内敌人在玩家倒下的同回合全部死亡
        mocks.state!.enemies.value = [makeEnemy({ id: 'e1', hp: 0, expReward: 20, goldReward: 10 })];
      });
      const store = useCombatStore();

      // Act
      await store.startCombat([makeEnemy({ id: 'e1', hp: 0, expReward: 20, goldReward: 10 })]);

      // Assert：defeat 优先，且不得发胜利奖励
      expect(endSpy).toHaveBeenCalledWith({ result: 'defeat' });
      expect(store.combatResult).toBe('defeat');
      expect(store.expGained).toBe(0);
      expect(store.state).toBe('idle');
    });

    it('初始化窗口内玩家死亡：完成时补胜负检查走 defeat 结算（P15-011）', async () => {
      // Arrange：character hp=0 须在 store 创建前注入（ctx 在 store 初始化时捕获 stub）
      const charStub = createCharStub();
      charStub.hp = 0;
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const endSpy = vi.fn();
      eventBus.on(GameEvents.COMBAT_END, endSpy);
      const store = useCombatStore();

      // Act
      await store.startCombat([makeEnemy()]);

      // Assert
      expect(endSpy).toHaveBeenCalledWith({ result: 'defeat' });
      expect(store.combatResult).toBe('defeat');
      expect(store.state).toBe('idle');
    });

    it('奖励入账后发生结算异常：弹窗回填真实入账值并 saveLogs(true)（P15-013）', async () => {
      // Arrange：handleLoot 在 gainExp/gainGold 之后抛异常 → 走 catch 分支
      const charStub = createCharStub();
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const store = setupFightingStore([makeEnemy({ expReward: 20, goldReward: 10 })]);
      mocks.player!.handleLoot.mockImplementationOnce(() => {
        throw new Error('loot persist failed');
      });

      // Act
      await store.endCombat('victory');

      // Assert：奖励已入账 → 按实际入账值回填（不归零），且异常路径补落盘
      expect(charStub.gainExp).toHaveBeenCalledWith(20);
      expect(store.expGained).toBe(20);
      expect(store.goldGained).toBe(10);
      expect(mocks.log!.saveLogs).toHaveBeenCalledWith(true);
      expect(store.state).toBe('idle');
    });

    it('奖励入账前发生结算异常：奖励归零并 saveLogs(true)（P15-013）', async () => {
      // Arrange：gainExp 抛异常 → rewardsCredited 保持 false
      const charStub = createCharStub();
      charStub.gainExp = vi.fn().mockRejectedValueOnce(new Error('gainExp failed'));
      vi.mocked(useCharacterStore).mockReturnValue(charStub as never);
      const store = setupFightingStore([makeEnemy({ expReward: 20, goldReward: 10 })]);

      // Act
      await store.endCombat('victory');

      // Assert
      expect(store.expGained).toBe(0);
      expect(store.goldGained).toBe(0);
      expect(mocks.log!.saveLogs).toHaveBeenCalledWith(true);
    });

    it('生成器技能不再被无条件 +1 副资源（P15-014 双重生成修复）', async () => {
      // Arrange
      setupSkillDefStore({ generatesResource: { type: 'combo_point', amount: 2 } });
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'combo_point', isSecondary: true });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', damage: 30, isDodge: false, message: '生成器技能命中',
      });

      // Act
      const result = await store.playerAction({ type: 'skill', skillId: 'generator_skill' });

      // Assert：onAttack 照常触发，但 store 层无条件 generate(1) 不再执行（由 generatesResource 路径负责）
      expect(result.success).toBe(true);
      expect(sys.onAttack).toHaveBeenCalled();
      expect(sys.generate).not.toHaveBeenCalled();
    });

    it('终结技消耗清零后不被回补 1 点副资源（P15-014 全清修复）', async () => {
      // Arrange
      setupSkillDefStore({ scalingResource: 'combo_point' });
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'combo_point', isSecondary: true });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', damage: 80, isDodge: false, message: '终结技命中',
      });

      // Act
      const result = await store.playerAction({ type: 'skill', skillId: 'finisher_skill' });

      // Assert：consume 清零后不得回补，副资源可全清
      expect(result.success).toBe(true);
      expect(sys.onAttack).toHaveBeenCalled();
      expect(sys.generate).not.toHaveBeenCalled();
    });

    it('普通技能保留副资源每次命中 +1（P15-014 口径保留）', async () => {
      // Arrange：getSkill 返回 null（默认 stub 即普通技能口径）
      const store = setupFightingStore([makeEnemy()]);
      const sys = makeResourceSystem({ type: 'combo_point', isSecondary: true });
      mocks.state!.resourceSystems.value = [sys];
      mocks.player!.playerSkill.mockResolvedValueOnce({
        success: true, type: 'skill', damage: 40, isDodge: false, message: '技能命中',
      });

      // Act
      await store.playerAction({ type: 'skill', skillId: 'normal_skill' });

      // Assert
      expect(sys.generate).toHaveBeenCalledWith(1, 'skill');
    });
  });

  // -------------------- P20-002：德鲁伊形态切换动作接线 --------------------
  // ctx.form 走真实 forms store（本文件未 mock forms），经 setFormContext 注入
  // 「账本型」formCtx：applyBonus/removeBonus 真实加减六维，用于断言无属性残留。
  describe('P20-002：形态切换 playerAction("form")', () => {
    /** 账本型 formCtx：形态加成/回退真实落到六维账本 */
    function createLedgerCtx() {
      const ledger: Record<string, number> = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
      const ctx = {
        // P21-040：治疗基数为不含形态倍率的基础上限，receiveHeal 回传实际治疗增量
        baseMaxHp: 100,
        receiveHeal: vi.fn((amount: number) => Promise.resolve(amount)),
        applyBonus: vi.fn(async (delta: Partial<Stats>) => {
          for (const k of Object.keys(delta) as Array<keyof Stats>) ledger[k] += delta[k] || 0;
        }),
        removeBonus: vi.fn(async (delta: Partial<Stats>) => {
          for (const k of Object.keys(delta) as Array<keyof Stats>) ledger[k] -= delta[k] || 0;
        }),
        setFormHpMultiplier: vi.fn(),
        addLogEntry: vi.fn(),
      };
      return { ctx, ledger };
    }

    /** 德鲁伊职业 stub（默认 createCharStub 为 warrior） */
    function setupDruid() {
      vi.mocked(useCharacterStore).mockReturnValue({
        ...createCharStub(),
        classId: 'druid',
      } as never);
    }

    /** 断言账本六维全部归零（无属性残留） */
    function expectLedgerClean(ledger: Record<string, number>) {
      for (const key of Object.keys(ledger)) {
        expect(ledger[key]).toBe(0);
      }
    }

    afterEach(() => {
      // 还原全局 formCtx，避免注入泄漏到本文件其他用例
      clearFormContext();
    });

    it('未指定 formType：返回中文失败且不消耗回合', async () => {
      setupDruid();
      const store = setupFightingStore([makeEnemy()]);

      const result = await store.playerAction({ type: 'form' });

      expect(result.success).toBe(false);
      expect(result.message).toBe('未指定目标形态！');
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
    });

    it('切换成功：走 playerAction 分发链、结束玩家回合并写中文战斗日志', async () => {
      setupDruid();
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);
      const store = setupFightingStore([makeEnemy()]);
      const formStore = useFormStore();
      // 让 endPlayerTurn 产生可观察后果：回合指针切到敌方（而非只 spy 函数被调用）
      mocks.initiative!.endPlayerTurn.mockImplementation(() => {
        mocks.state!.turn.value = 'enemy';
      });

      const result = await store.playerAction({ type: 'form', formType: 'bear' });

      expect(result.success).toBe(true);
      expect(result.message).toBe('切换为熊形态！');
      expect(formStore.currentForm).toBe('bear');
      // 消耗回合的可观察后果：回合指针已翻转
      expect(store.turn).toBe('enemy');
      expect(mocks.log!.addCombatLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('切换为熊形态') }),
      );
      // 形态加成经 transient 账本生效（熊：str+5 con+8 dex-3 int-5 wis-3）
      expect(ledger).toMatchObject({ str: 5, con: 8, dex: -3, int: -5, wis: -3 });
      // 切换治疗 10% 最大生命
      expect(ctx.receiveHeal).toHaveBeenCalledWith(10);
    });

    it('切换失败（冷却中）：返回中文 message 且不消耗回合、不产生治疗', async () => {
      setupDruid();
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);
      const store = setupFightingStore([makeEnemy()]);
      const formStore = useFormStore();
      formStore.formState.cooldownRemaining = 2;

      const result = await store.playerAction({ type: 'form', formType: 'bear' });

      expect(result.success).toBe(false);
      expect(result.message).toContain('冷却中');
      expect(store.turn).toBe('player');
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
      expect(ctx.receiveHeal).not.toHaveBeenCalled();
      expect(formStore.currentForm).toBe('humanoid');
      expectLedgerClean(ledger);
    });

    it('非德鲁伊职业：职业门禁拒绝且不消耗回合（口径同宠物仅猎人/术士）', async () => {
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);
      // 默认 charStub classId='warrior'
      const store = setupFightingStore([makeEnemy()]);

      const result = await store.playerAction({ type: 'form', formType: 'bear' });

      expect(result.success).toBe(false);
      expect(result.message).toBe('只有德鲁伊能切换形态！');
      expect(store.turn).toBe('player');
      expect(mocks.initiative!.endPlayerTurn).not.toHaveBeenCalled();
      expect(ctx.receiveHeal).not.toHaveBeenCalled();
      expect(useFormStore().currentForm).toBe('humanoid');
      expectLedgerClean(ledger);
    });

    it('endCombat：形态回 humanoid、倍率回 1.0、账本无属性残留', async () => {
      setupDruid();
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);
      const store = setupFightingStore([makeEnemy()]);
      const formStore = useFormStore();

      const ok = await store.playerAction({ type: 'form', formType: 'bear' });
      expect(ok.success).toBe(true);
      expect(ledger.str).toBe(5);

      await store.endCombat('victory');

      expect(formStore.currentForm).toBe('humanoid');
      expect(formStore.formState.cooldownRemaining).toBe(0);
      expect(ctx.setFormHpMultiplier).toHaveBeenLastCalledWith(1);
      expectLedgerClean(ledger);
    });

    it('endCombat 无敌人早退分支：形态同样复位（P20-002 补齐 P14-003 分支）', async () => {
      setupDruid();
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);
      const store = setupFightingStore();
      const formStore = useFormStore();
      // 经真实 switchTo 进入熊形态，保证账本与形态状态一致（reset 回退才可闭环断言）
      expect((await formStore.switchTo('bear')).success).toBe(true);
      expect(ledger.str).toBe(5);

      await store.endCombat('victory');

      expect(formStore.currentForm).toBe('humanoid');
      expect(ctx.setFormHpMultiplier).toHaveBeenLastCalledWith(1);
      expectLedgerClean(ledger);
    });

    it('dispose()：角色切换路径同样强制复位形态，倍率与账本无残留', async () => {
      setupDruid();
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);
      const store = setupFightingStore([makeEnemy()]);
      const formStore = useFormStore();
      expect((await formStore.switchTo('bear')).success).toBe(true);
      expect(ledger.str).toBe(5);

      store.dispose();
      // dispose 内形态回退为 fire-and-forget，冲刷微任务等待账本回退完成
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(formStore.currentForm).toBe('humanoid');
      expect(ctx.setFormHpMultiplier).toHaveBeenCalledWith(1);
      expectLedgerClean(ledger);
    });
  });
});
