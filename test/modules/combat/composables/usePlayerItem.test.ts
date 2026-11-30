/**
 * @fileoverview usePlayerItem Composable 单元测试（QA-9）
 *
 * 直接测试 usePlayerItem（不通过 usePlayerAction 编排），覆盖：
 *   - 伤害型物品（physical_damage / magic_damage）分支
 *   - 恢复型物品（health_restore / mana_restore）分支
 *   - 暴击倍率影响（QA-12 联动）
 *   - Boss 复活机制
 *   - 无 itemInfo 的边界路径
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { usePlayerItem } from '@/modules/combat/composables/usePlayerItem';
import { useBossMechanics, type IBossContext } from '@/modules/combat/composables/useBossMechanics';
import {
  createEmptyContainer,
  type EffectContainer,
} from '@/modules/combat/effects';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { EnemyInstance } from '@/modules/enemy/types';
import { wrapAsBossInstance } from '@/modules/boss/service';
import type { BossEnemyInstance } from '@/modules/boss/types';

// ==================== Mock 模块 ====================

const characterMock = {
  name: '英雄',
  hp: 100,
  maxHp: 100,
  // P20-017：百分比回蓝按 maxMana 换算，mock 需提供该快照（与 maxHp 对称）
  maxMana: 200,
  takeDamage: vi.fn(),
  attributes: {
    physicalAttack: 20,
    physicalDefense: 10,
    magicAttack: 15,
    magicDefense: 8,
    critChance: 0,
    dodgeChance: 0,
    // P20-017：显式置 0，使既有用例的期望量不变，治疗加成用例按需临时改写
    healBonus: 0,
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

const inventoryStoreMock = {
  getItemInfo: vi.fn(() => null),
  useItem: vi.fn().mockResolvedValue(undefined),
  useItemByIndex: vi.fn().mockResolvedValue(undefined),
  addItem: vi.fn(),
};
vi.mock('@/modules/inventory/store', () => ({
  useInventoryStore: vi.fn(() => inventoryStoreMock),
}));

const logStoreMock = { addLogEntry: vi.fn() };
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

const pipeResultMock = { finalDamage: 40, absorbed: 0 };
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

/** 构造 BossEnemyInstance（用于 Boss 复活等 Boss 专属机制测试） */
function makeBossEnemy(o: Partial<BossEnemyInstance> = {}): BossEnemyInstance {
  return {
    ...makeEnemy(),
    id: 'boss1',
    name: 'Boss',
    isBoss: true,
    phases: [],
    ...o,
  };
}

/** P20-020：取夹具的全量敌人集合，供 mock 的 takeDamage 表达"击杀即 hp 归零" */
function allEnemiesOf(state: { enemies: { value: EnemyInstance[] } }): EnemyInstance[] {
  return state.enemies.value;
}

function makeStateMock(opts: { target?: EnemyInstance | null; alive?: EnemyInstance[]; hasBoss?: boolean } = {}) {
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
  return {
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref<Record<string, EffectContainer>>({}),
    effectRegistry: {
      reduceSum: vi.fn(() => 0),
      get: vi.fn(() => undefined),
    } as never,
    resourceSystems: ref<unknown[]>([]),
    aliveEnemies: { value: alive },
    enemies: { value: allEnemies },
    // N6：胜负判定集合（无客侧宠物时恒等 enemies）
    outcomeEnemies: { value: allEnemies },
    currentTarget: { value: target },
    hasBossEnemy: { value: opts.hasBoss ?? false },
    bossInstances: new Map(),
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
  return { endPlayerTurn: vi.fn() } as never;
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

/**
 * P3-146：usePlayerItem 新增 passive 参数，构造 mock 注入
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

function makeMockCtx(): ICombatContext {
  return {
    character: {
      get name() { return characterMock.name; },
      get classId() { return 'warrior' as never; },
      get hp() { return characterMock.hp; },
      get maxHp() { return characterMock.maxHp; },
      // P20-017：百分比回蓝量依赖 maxMana 快照
      get maxMana() { return characterMock.maxMana; },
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
      useItemByIndex: inventoryStoreMock.useItemByIndex,
      addItem: inventoryStoreMock.addItem,
    },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [] },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;
}

// ==================== 测试用例 ====================

describe('usePlayerItem - 玩家物品 Composable（QA-9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    characterMock.hp = 100;
    // P20-017：治疗加成复位（个别用例按需改写，避免跨用例污染）
    (characterMock.attributes as unknown as { healBonus: number }).healBonus = 0;
    pipeResultMock.finalDamage = 40;
    pipeResultMock.absorbed = 0;
    rollPlayerCritMock.mockReturnValue({ isCrit: false, multiplier: 1 });
    enemyStoreMock.takeDamage.mockReturnValue(false);
    enemyStoreMock.getEnemyById.mockReturnValue(null);
    inventoryStoreMock.getItemInfo.mockReturnValue(null);
    // P15-001 修复：战斗侧开始检查消耗返回值，默认按"消耗成功"构造正常路径
    inventoryStoreMock.useItem.mockResolvedValue(true);
    inventoryStoreMock.useItemByIndex.mockResolvedValue(true);
  });

  it('返回包含 playerUseItem 方法的对象', () => {
    const item = usePlayerItem(
      makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
    );
    expect(typeof item.playerUseItem).toBe('function');
  });

  describe('P16-002：setBonusHooks 注入链路', () => {
    /** 伤害型消耗品 + 击杀结果的公共前置（返回 takeDamage 已置 true 的 state） */
    function prepareKillingItemUse() {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '投掷炸弹',
        kind: 'consumable',
        capabilities: ['describable', 'usable', 'stackable', 'sellable'],
        effects: [{ type: 'physical_damage', value: 50 }],
      });
      return state;
    }

    it('物品击杀敌人时触发套装 on_kill 钩子', async () => {
      const state = prepareKillingItemUse();
      enemyStoreMock.takeDamage.mockReturnValue(true);
      const onKill = vi.fn();
      const hooks = {
        onKill,
        setBonusModifiers: { value: { healBonus: 0, critBonus: 0, magicDamageBonus: 0 } },
        getPassiveStatModifiers: vi.fn((): [] => []),
      } as never;

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(), hooks,
      ).playerUseItem('bomb_1');

      expect(result.success).toBe(true);
      // 原缺陷：物品击杀路径连 setBonusHooks 参数都没有，灵魂碎片类击杀回资源套装静默失效
      expect(onKill).toHaveBeenCalledTimes(1);
      // 钩子收到的是按概率取布尔的 roll 回调
      const roll = onKill.mock.calls[0][0] as (probability: number) => boolean;
      expect(roll(1)).toBe(true);
      expect(roll(0)).toBe(false);
    });

    it('物品未击杀时不触发套装 on_kill 钩子', async () => {
      const state = prepareKillingItemUse();
      enemyStoreMock.takeDamage.mockReturnValue(false);
      const onKill = vi.fn();
      const hooks = {
        onKill,
        setBonusModifiers: { value: { healBonus: 0, critBonus: 0, magicDamageBonus: 0 } },
        getPassiveStatModifiers: vi.fn((): [] => []),
      } as never;

      await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(), hooks,
      ).playerUseItem('bomb_1');

      expect(onKill).not.toHaveBeenCalled();
    });

    it('物品伤害路径消费套装 getPassiveStatModifiers（P17-004）', async () => {
      const state = prepareKillingItemUse();
      enemyStoreMock.takeDamage.mockReturnValue(false);
      const getPassiveStatModifiers = vi.fn((): [] => []);
      const hooks = {
        onKill: vi.fn(),
        setBonusModifiers: { value: { healBonus: 0, critBonus: 0, magicDamageBonus: 0 } },
        getPassiveStatModifiers,
      } as never;

      await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(), hooks,
      ).playerUseItem('bomb_1');

      // P17-004：物品伤害路径原漏套装修正，与技能/普攻口径不一致
      expect(getPassiveStatModifiers).toHaveBeenCalled();
    });
  });

  describe('伤害型物品', () => {
    it('无目标时返回 success=false', async () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '炸弹', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      const state = makeStateMock({ target: null, alive: [] });

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      expect(result.success).toBe(false);
      expect(result.type).toBe('item');
      expect(result.message).toContain('目标');
    });

    it('physical_damage 物品对目标造成伤害', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '炸弹', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      enemyStoreMock.takeDamage.mockReturnValue(false);
      pipeResultMock.finalDamage = 40;

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      expect(result.success).toBe(true);
      expect(result.type).toBe('item');
      expect(result.damage).toBe(40);
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 40);
    });

    it('magic_damage 物品使用 magical 管线', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '魔法卷轴', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'magic_damage', value: 50 }],
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 35;

      await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 35);
    });

    it('暴击时伤害 ×CRIT_DAMAGE_MULTIPLIER（QA-12 联动）', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '炸弹', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 40;
      rollPlayerCritMock.mockReturnValue({ isCrit: true, multiplier: 1.5 });

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      // finalDamage = 40 * 1.5 = 60
      expect(result.damage).toBe(60);
      expect(result.isCrit).toBe(true);
    });

    it('击杀所有敌人时调用 endCombat("victory")', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '炸弹', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      // P20-020：击杀必须由 hp 归零表达（resolveCombatOutcome 读 hp），只清空存活名单不够
      enemyStoreMock.takeDamage.mockImplementation(() => {
        for (const e of allEnemiesOf(state)) e.hp = 0;
        state.aliveEnemies.value = [];
        return true;
      });

      const endCombat = vi.fn();
      await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), endCombat, makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      expect(endCombat).toHaveBeenCalledWith('victory');
    });

    it('击杀 BOSS 且 canRevive 时复活并调用 endPlayerTurn', async () => {
      const boss = makeBossEnemy({ id: 'boss1', name: 'Boss', maxHp: 100 });
      const state = makeStateMock({ target: boss, alive: [boss] });
      state.bossInstances.set(boss.id, wrapAsBossInstance(boss));
      state.bossInstances.get(boss.id)!.runtime.canRevive = true;
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '炸弹', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      // P20-020：击杀必须由 hp 归零表达（resolveCombatOutcome 读 hp），只清空存活名单不够
      enemyStoreMock.takeDamage.mockImplementation(() => {
        for (const e of allEnemiesOf(state)) e.hp = 0;
        state.aliveEnemies.value = [];
        return true;
      });

      // 使用真实 useBossMechanics 以验证复活逻辑（顶部已静态导入）
      const ctx = makeMockCtx();
      const bossCtx: IBossContext = {
        getPlayerName: () => ctx.character.name,
        createMinion: async () => null,
        // P21-047：撤销入口（本文件不覆盖召唤放弃入场的分支）
        removeMinion: () => {},
        rebuildInitiativeOrder: () => {},
        applyDamageToPlayer: (amount) => ctx.character.takeDamage(amount),
        // P19-014：本文件不覆盖 healing_zone，回血入口按无副作用实现
        healEnemy: () => {},
      };
      const realBoss = useBossMechanics(state, makeLogMock(), bossCtx);

      const endCombat = vi.fn();
      const initiative = makeInitiativeMock();
      await usePlayerItem(
        state, makeLogMock(), ctx, initiative, endCombat, realBoss as never, makePassiveMock(),
      ).playerUseItem('item1');

      expect(boss.hp).toBe(50);
      expect(initiative.endPlayerTurn).toHaveBeenCalled();
      expect(endCombat).not.toHaveBeenCalled();
    });
  });

  describe('恢复型物品', () => {
    it('mana_restore 物品触发 healType=mana 事件', async () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '法力药水', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'mana_restore', value: 20 }],
      });

      await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_CAST_HEAL, expect.objectContaining({
        healType: 'mana',
        amount: 20,
      }));
    });

    it('health_restore 物品触发 healType=health 事件', async () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '生命药水', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'health_restore', value: 30 }],
      });

      await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_CAST_HEAL, expect.objectContaining({
        healType: 'health',
        amount: 30,
      }));
    });
    // P20-017 回归：治疗药的实际入血量由背包侧按同一公式计算，
    // 战斗侧必须把套装治疗加成（百分点）随调用下发，否则两侧口径不一致
    it('P20-017：healBonus 与 percentValue 同时计入事件量与返回值（原两套口径）', async () => {
      (characterMock.attributes as unknown as { healBonus: number }).healBonus = 25;
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '优质生命药水', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'],
        effects: [{ type: 'health_restore', value: 20, percentValue: 15 }],
      });

      const result = await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      // 原缺陷：事件量 = floor(20×1.25)=25（漏 15% 部分），返回值 = 20+15=35（漏 healBonus）
      // (20 + floor(100×15/100)) × (1 + 25/100) = 35 × 1.25 = 43.75 → 43
      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_CAST_HEAL, expect.objectContaining({
        healType: 'health',
        amount: 43,
      }));
      expect(result.heal).toBe(43);
      expect(inventoryStoreMock.useItem).toHaveBeenCalledWith('item1', 25);
    });

    it('P20-017：套装治疗加成并入百分点后下发并计入事件量', async () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '生命药水', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'],
        effects: [{ type: 'health_restore', value: 20 }],
      });
      const hooks = {
        onKill: vi.fn(),
        // 套装 heal_bonus_20：加性小数 0.20，转百分点后与面板 healBonus 同口径
        setBonusModifiers: { value: { healBonus: 0.2, critBonus: 0, magicDamageBonus: 0 } },
        getPassiveStatModifiers: vi.fn((): [] => []),
      } as never;

      const result = await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(), hooks,
      ).playerUseItem('item1');

      // 面板 healBonus=0 + 套装 20 → 20 × 1.2 = 24（修复前恒为 20，套装治疗特效对药水永久失效）
      expect(inventoryStoreMock.useItem).toHaveBeenCalledWith('item1', 20);
      expect(result.heal).toBe(24);
    });

    it('P20-017：mana_restore 计入 percentValue 但不吃任何治疗加成', async () => {
      (characterMock.attributes as unknown as { healBonus: number }).healBonus = 50;
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '超级法力药水', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'],
        effects: [{ type: 'mana_restore', value: 30, percentValue: 20 }],
      });

      const result = await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      // 30 + floor(200×20/100)=40 → 70；healBonus 只作用于生命，此处必须不生效
      // 原缺陷：事件量取 value=30（漏 percentValue），返回值取 70，两者不一致
      const { eventBus, GameEvents } = await import('@/modules/bus');
      expect(eventBus.emit).toHaveBeenCalledWith(GameEvents.COMBAT_CAST_HEAL, expect.objectContaining({
        healType: 'mana',
        amount: 70,
      }));
      expect(result.heal).toBe(70);
    });
  });

  describe('边界路径', () => {
    it('无 itemInfo 时仍调用 useItem 并记录物品日志', async () => {
      inventoryStoreMock.getItemInfo.mockReturnValue(null);

      const result = await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      // P20-017：调用附带治疗加成合计（本 mock 面板与套装均为 0）
      expect(inventoryStoreMock.useItem).toHaveBeenCalledWith('item1', 0);
      expect(result.success).toBe(true);
      expect(result.message).toContain('物品');
    });

    it('itemInfo.name 为空时日志回退为"卷轴"', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 40;

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      expect(result.success).toBe(true);
      expect(result.message).toContain('卷轴');
    });

    it('非伤害/恢复型 effect 时仅记录物品使用日志', async () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '神秘物品', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'custom', value: 50 }],
      });

      const result = await usePlayerItem(
        makeStateMock(), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('item1');

      expect(result.success).toBe(true);
      // 非伤害型，无 damage
      expect(result.damage).toBeUndefined();
    });
  });

  // ==================== P15-001：消耗与效果施加的一致性 ====================

  describe('P15-001 消耗失败时不施加效果', () => {
    it('消耗品消耗失败时返回 success=false 且不造成伤害', async () => {
      // Arrange：伤害卷轴有有效目标，但背包侧拒绝消耗（返回 false）
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '攻击符文', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });
      inventoryStoreMock.useItem.mockResolvedValue(false);
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      const initiative = makeInitiativeMock();

      // Act
      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), initiative, vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('rune1');

      // Assert：不施加伤害、不推进回合，并给出失败提示
      expect(result.success).toBe(false);
      expect(result.type).toBe('item');
      expect(result.message).toContain('无法使用');
      expect(enemyStoreMock.takeDamage).not.toHaveBeenCalled();
      expect(initiative.endPlayerTurn).not.toHaveBeenCalled();
    });

    it('按索引消耗失败时同样不施加效果', async () => {
      // Arrange：战斗弹窗传入背包索引，按索引消耗失败
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '攻击卷轴', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'magic_damage', value: 50 }],
      });
      inventoryStoreMock.useItemByIndex.mockResolvedValue(false);

      // Act
      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('scroll1', 3);

      // Assert
      expect(result.success).toBe(false);
      // P20-017：第二参为治疗加成合计（本 mock 为 0）
      expect(inventoryStoreMock.useItemByIndex).toHaveBeenCalledWith(3, 0);
      expect(inventoryStoreMock.useItem).not.toHaveBeenCalled();
      expect(enemyStoreMock.takeDamage).not.toHaveBeenCalled();
    });

    it('伤害型物品无目标时不消耗物品', async () => {
      // Arrange
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '攻击符文', kind: 'consumable', capabilities: ['describable', 'usable', 'stackable', 'sellable'], effects: [{ type: 'physical_damage', value: 50 }],
      });

      // Act
      const result = await usePlayerItem(
        makeStateMock({ target: null, alive: [] }), makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('rune1');

      // Assert：无目标时提前返回，物品不被扣减
      expect(result.success).toBe(false);
      expect(inventoryStoreMock.useItem).not.toHaveBeenCalled();
    });
  });

  // ==================== C3：复合物品（魔法武器主动技能）====================

  describe('C3 复合物品：已装备法杖施放主动技能', () => {
    /**
     * C3 场景：法杖是 equippable + usable 复合物品。
     - getItemInfo 返回 kind='equipment' + capabilities 含 usable + equippable
     * - effects 含 magic_damage（主动技能）
     * - inventory.useItem 返回 false（装备不在背包中，不消耗）
     * - 伤害应正确施加到目标，物品不被消耗
     */
    function makeStaffItem() {
      return {
        name: '橡木法杖',
        kind: 'equipment' as const,
        subtype: 'staff',
        grip: 'two_handed',
        stackable: false,
        consumable: false,
        capabilities: ['describable', 'equippable', 'usable', 'sellable', 'enchantable'],
        effects: [{ type: 'magic_damage', value: 50 }],
        bonus: { int: 10 },
        slots: ['weapon1'],
        occupies: ['weapon1', 'weapon2'],
      };
    }

    it('法杖 magic_damage 主动技能对目标造成法术伤害', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      // 装备不在背包中，useItem 返回 false（不消耗）
      inventoryStoreMock.useItem.mockResolvedValue(false);
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 35;

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff');

      expect(result.success).toBe(true);
      expect(result.type).toBe('item');
      expect(result.damage).toBe(35);
      // 法术伤害施加到目标
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 35);
    });

    it('法杖使用后不消耗物品（inventory.useItem 被调用但返回 false）', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      // 装备不在背包中，useItem 返回 false（不消耗）
      inventoryStoreMock.useItem.mockResolvedValue(false);
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff');

      // useItem 被调用（内部 findItemIndex 返回 -1 → 返回 false，不消耗）
      expect(inventoryStoreMock.useItem).toHaveBeenCalledWith('oak_staff', 0);
      // P15-001：装备类物品消耗返回 false 不阻塞效果施加（P14-002 设计意图），仍视为成功
      expect(result.success).toBe(true);
    });

    it('法杖 magic_damage 使用 magical 伤害管线', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      inventoryStoreMock.useItem.mockResolvedValue(false);
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 30;

      await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff');

      // processDamagePipeline 被 mock，验证 takeDamage 收到管线输出
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 30);
    });

    it('法杖暴击时伤害 ×critMultiplier', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      inventoryStoreMock.useItem.mockResolvedValue(false);
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 40;
      rollPlayerCritMock.mockReturnValue({ isCrit: true, multiplier: 1.5 });

      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff');

      // finalDamage = 40 * 1.5 = 60
      expect(result.damage).toBe(60);
      expect(result.isCrit).toBe(true);
    });

    it('法杖击杀敌人时调用 endCombat("victory")', async () => {
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      inventoryStoreMock.useItem.mockResolvedValue(false);
      // P20-020：击杀必须由 hp 归零表达（resolveCombatOutcome 读 hp），只清空存活名单不够
      enemyStoreMock.takeDamage.mockImplementation(() => {
        for (const e of allEnemiesOf(state)) e.hp = 0;
        state.aliveEnemies.value = [];
        return true;
      });

      const endCombat = vi.fn();
      await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), endCombat, makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff');

      expect(endCombat).toHaveBeenCalledWith('victory');
    });
  });

  // ==================== P15-302：背包内装备副本拒绝使用 ====================

  describe('P15-302 背包内装备副本拒绝使用', () => {
    /** 与 C3 同款法杖（equippable + usable，带 magic_damage 主动效果） */
    function makeStaffItem() {
      return {
        name: '橡木法杖',
        kind: 'equipment' as const,
        subtype: 'staff',
        grip: 'two_handed',
        stackable: false,
        consumable: false,
        capabilities: ['describable', 'equippable', 'usable', 'sellable', 'enchantable'],
        effects: [{ type: 'magic_damage', value: 50 }],
        bonus: { int: 10 },
        slots: ['weapon1'],
        occupies: ['weapon1', 'weapon2'],
      };
    }

    it('传入背包索引时使用装备副本被拒绝，不施加伤害也不扣减', async () => {
      // Arrange：背包槽 2 放着一把与已装备同 ID 的法杖副本
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      const initiative = makeInitiativeMock();
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // Act：战斗弹窗按背包索引发起（会被 useItemByIndex 整槽销毁）
      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), initiative, vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff', 2);

      // Assert：拒绝、不消耗、不造成伤害、不推进回合
      expect(result.success).toBe(false);
      expect(result.type).toBe('item');
      expect(result.message).toContain('装备');
      expect(inventoryStoreMock.useItemByIndex).not.toHaveBeenCalled();
      expect(inventoryStoreMock.useItem).not.toHaveBeenCalled();
      expect(enemyStoreMock.takeDamage).not.toHaveBeenCalled();
      expect(initiative.endPlayerTurn).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('拒绝对背包内装备副本使用物品'));
      consoleSpy.mockRestore();
    });

    it('装备来源（index=-1）施放不受门禁影响，伤害照常结算', async () => {
      // Arrange：持杖施法走"装备来源"通道（CombatPopup 的 equippedUsableItems 传 -1）
      const enemy = makeEnemy({ id: 'e1', name: '史莱姆' });
      const state = makeStateMock({ target: enemy, alive: [enemy] });
      inventoryStoreMock.getItemInfo.mockReturnValue(makeStaffItem());
      inventoryStoreMock.useItem.mockResolvedValue(false);
      enemyStoreMock.getEnemyById.mockReturnValue(enemy);
      pipeResultMock.finalDamage = 35;

      // Act
      const result = await usePlayerItem(
        state, makeLogMock(), makeMockCtx(), makeInitiativeMock(), vi.fn(), makeBossMock(), makePassiveMock(),
      ).playerUseItem('oak_staff', -1);

      // Assert：P15-302 门禁只封锁背包索引路径，装备主动技能仍可用
      expect(result.success).toBe(true);
      expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 35);
    });
  });
});
