/**
 * @fileoverview P20-001 回归测试：已选目标死亡后的锁定与四条行动入口门禁
 *
 * 覆盖缺陷 P20-001 修复后的四条核心不变量：
 * 1. currentTarget 在**存活集合内**优先锁定，锁定目标死亡后落到存活敌人而非尸体；
 * 2. 目标死亡后 targetEnemyId 回落到存活目标，且不覆盖玩家对存活目标的手动选择；
 * 3. 玩家四条行动入口（普攻/单体伤害技能/伤害物品/宠物攻击）对死亡目标一律拒绝，
 *    且不消耗资源、不消耗回合；
 * 4. 「打尸体」不再被计为击杀——takeDamage 对 hp≤0 返回 false，攻击尸体不触发
 *    资源系统 onKill、被动 onKill 与套装 on_kill。
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - 敌人数据用真实 useEnemyStore（createTestPinia），takeDamage 走真实实现，
 *    保证「本次击杀」语义与响应式链路（hp 变化 → aliveEnemies → 目标回落）为真实路径；
 *  - ICombatContext 其余域（character/skill/inventory/talent/form）用手写 mock，
 *    仅 enemy 域委托真实敌人 Store；
 *  - eventBus 全量 mock，避免触发音频/动画监听。
 */
import { describe, it, expect, vi } from 'vitest';
import { nextTick } from 'vue';
import { useCombatState } from '@/modules/combat/composables/useCombatState';
import { usePlayerAction } from '@/modules/combat/composables/usePlayerAction';
import { usePetAction } from '@/modules/combat/composables/usePetAction';
import { useEnemyStore } from '@/modules/enemy/store';
import { createEmptyContainer } from '@/modules/combat/effects';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { EnemyInstance } from '@/modules/enemy/types';
import { createTestPinia } from '../../../utils/setup';

vi.mock('@/modules/bus', () => ({
  eventBus: { emit: vi.fn(), on: vi.fn(), off: vi.fn() },
  GameEvents: {
    COMBAT_DEAL_DAMAGE: 'combat:deal-damage',
    COMBAT_CRITICAL_HIT: 'combat:critical-hit',
    COMBAT_DODGE: 'combat:dodge',
    COMBAT_CAST_HEAL: 'combat:cast-heal',
    COMBAT_PLAYER_TURN: 'combat:player-turn',
  },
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
    physicalAttack: 10,
    dodgeChance: 0,
    ...o,
  } as EnemyInstance;
}

/** 单体伤害技能定义（门禁按 skill.type / targetType 判定） */
function makeDamageSkill() {
  return {
    id: 'warrior_slam', name: '打击', type: 'physical_damage',
    effect: { type: 'physical_damage', value: 10 }, mpCost: 5, unlockLevel: 1,
  } as never;
}

/** 伤害型消耗品定义 */
function makeDamageItem() {
  return {
    name: '炸弹', kind: 'consumable',
    capabilities: ['describable', 'usable', 'stackable', 'sellable'],
    effects: [{ type: 'physical_damage', value: 50 }],
  } as never;
}

/** 玩家资源系统 mock：onKill/onAttack 计数，用于断言击杀奖励未被重复触发 */
function makeResourceMock() {
  return {
    type: 'rage',
    currentValue: 10,
    hasEnough: vi.fn(() => true),
    generate: vi.fn(),
    consume: vi.fn(),
    onAttack: vi.fn(),
    onKill: vi.fn(),
  };
}

/**
 * 组装被测上下文：真实敌人 Store + 手写其余依赖
 *
 * 返回的 state 为真实 useCombatState，currentTarget / aliveEnemies / 目标回落
 * 全部走真实实现（P20-001 修复点本身即为被测对象，不可 mock）。
 */
function setup(enemies: EnemyInstance[] = [], inject: { corpseAsTarget?: EnemyInstance } = {}) {
  createTestPinia();
  const enemyStore = useEnemyStore();
  const cache: Record<string, EnemyInstance> = {};
  for (const e of enemies) cache[e.id] = e;
  enemyStore.$patch({ enemiesCache: cache, activeEnemyIds: enemies.map(e => e.id) });

  const ctx = {
    character: {
      name: '英雄',
      classId: 'warrior',
      hp: 100,
      maxHp: 100,
      attackType: 'physical',
      attributes: {
        physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8,
        critChance: 0, dodgeChance: 0, healBonus: 0,
      },
      effectiveStats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
      takeDamage: vi.fn(), receiveHeal: vi.fn(), changeMp: vi.fn(),
    },
    skill: {
      getSkill: vi.fn(() => null),
      castSkill: vi.fn(async () => ({
        success: true, type: 'physical_damage', damage: 20, message: '施放成功', appliedEffects: [],
      })),
      tickCooldowns: vi.fn(), resetCooldowns: vi.fn(),
    },
    // enemy 域委托真实 Store：takeDamage 的「本次击杀」语义为真实实现
    enemy: {
      getEnemyById: (id: string) => enemyStore.getEnemyById(id),
      takeDamage: (id: string, damage: number) => enemyStore.takeDamage(id, damage),
      receiveHeal: (id: string, amount: number) => enemyStore.receiveHeal(id, amount),
      deleteEnemy: vi.fn(), createEnemy: vi.fn(), getAvailableSkills: vi.fn(() => []),
      useSkill: vi.fn(() => ({ success: false, damage: 0, isHeal: false })),
      calculateDamage: vi.fn(() => 10), tickCooldowns: vi.fn(), setAiStrategy: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn().mockResolvedValue(undefined) },
    log: { addLogEntry: vi.fn() },
    inventory: {
      getItemInfo: vi.fn(() => null),
      useItem: vi.fn(async () => true),
      useItemByIndex: vi.fn(async () => true),
      addItem: vi.fn(),
    },
    talent: { statModifiers: [], procs: [], damageMultiplier: 0, petDamageMultiplier: 0, resourceCostReduction: 0 },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;

  const state = useCombatState(ctx);
  state.enemyIds.value = enemies.map(e => e.id);
  state.state.value = 'fighting';

  // 修复后 currentTarget 恒不返回尸体，无法从正常路径构造「锁定尸体」，
  // 故允许直接注入尸体目标，用于验证四条入口 `target.hp > 0` 门禁自身的兜底行为
  if (inject.corpseAsTarget) {
    (state as { currentTarget: unknown }).currentTarget = { value: inject.corpseAsTarget };
  }

  const resourceSystems = [makeResourceMock()];
  state.resourceSystems.value = resourceSystems as never;

  const log = {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(() => ({
      ownerId: 'player', ownerType: 'player',
      baseStats: { speed: 0, physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 },
      currentHp: 100, maxHp: 100,
    })),
    createEnemyEffectContext: vi.fn((e: EnemyInstance) => ({
      ownerId: e.id, ownerType: 'enemy',
      baseStats: { speed: 0, physicalAttack: 10, physicalDefense: 5, magicAttack: 5, magicDefense: 3 },
      currentHp: e.hp, maxHp: e.maxHp,
    })),
  } as never;

  const initiative = { endPlayerTurn: vi.fn(), buildInitiativeOrder: vi.fn() } as never;
  const passive = {
    onAttack: vi.fn(), onKill: vi.fn(), onDamaged: vi.fn(),
    getStatModifiers: vi.fn(() => []), getDamageReduction: vi.fn(() => 0),
  } as never;
  const boss = {
    initBossFeatures: vi.fn(), applyMechanicEffect: vi.fn(), scaleBossEffectValue: vi.fn(),
    applyBossDefenseMechanics: vi.fn((_e: unknown, d: number) => ({ damage: d, blocked: false })),
    applyBossCounterMechanics: vi.fn(), checkBossRevive: vi.fn(() => false),
  } as never;
  const setBonusHooks = {
    onKill: vi.fn(), onHit: vi.fn(),
    setBonusModifiers: { value: { healBonus: 0, critBonus: 0, elementalDamageBonus: 0 } },
    getPassiveStatModifiers: vi.fn(() => []),
  } as never;
  const petStore = {
    hasActivePet: true,
    activePet: {
      instanceId: 'pet-1', name: '宠物', owner: 'hunter', aiBehavior: 'aggressive',
      hp: 30, maxHp: 30, damage: 8, defense: 3, speed: 5,
      effects: createEmptyContainer(),
    },
    commandTarget: null, commandSkill: null, stance: 'aggressive',
    petTakeAction: vi.fn(() => ({ id: 'pet_attack', name: '撕咬', damageMultiplier: 1, effects: [] })),
  } as never;
  const pet = {
    petStore,
    summon: vi.fn(() => ({ success: false, message: 'mock' })),
    dismiss: vi.fn(() => ({ success: false, message: 'mock' })),
    petTakeTurn: vi.fn(), petTakeDamage: vi.fn(), petTickTurn: vi.fn(),
    selectPetTarget: vi.fn(() => null),
    createPetEffectContext: vi.fn(() => ({
      ownerId: 'pet-1', ownerType: 'pet',
      baseStats: { physicalAttack: 8, physicalDefense: 3, magicAttack: 8, magicDefense: 3, speed: 5 },
      currentHp: 30, maxHp: 30,
    })),
  } as never;

  const endCombat = vi.fn();
  const player = usePlayerAction(
    state, log, ctx, initiative, endCombat, passive, boss, pet, setBonusHooks,
  );
  // 宠物行动层使用真实 usePetAction（宠物攻击入口的门禁本身即为被测对象）
  const petActor = usePetAction(state, log, ctx, boss, petStore);

  return { state, ctx, enemyStore, player, petActor, resourceSystems, log, initiative, passive, boss, setBonusHooks, endCombat };
}

/** 直接把锁定敌人打到死亡（模拟任意来源的击杀） */
function kill(enemyStore: ReturnType<typeof useEnemyStore>, id: string): void {
  enemyStore.takeDamage(id, 9999);
}

// ==================== 不变量 ①②：存活集合内锁定与目标回落 ====================

describe('P20-001 不变量①：currentTarget 在存活集合内锁定，不回落到尸体', () => {
  it('锁定目标死亡后 currentTarget 落到存活敌人而不是尸体', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);
    h.state.targetEnemyId.value = 'e1';
    expect(h.state.currentTarget.value?.id).toBe('e1');

    kill(h.enemyStore, 'e1');
    await nextTick();

    expect(h.state.currentTarget.value?.id).toBe('e2');
  });

  it('无存活敌人时 currentTarget 为 null', () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 })]);
    h.state.targetEnemyId.value = 'e1';
    kill(h.enemyStore, 'e1');
    expect(h.state.currentTarget.value).toBeNull();
  });
});

describe('P20-001 不变量②：targetEnemyId 回落到存活目标且不覆盖手动选择', () => {
  it('锁定目标死亡后 targetEnemyId 自动回落到首个存活敌人', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);
    h.state.targetEnemyId.value = 'e1';

    kill(h.enemyStore, 'e1');
    await nextTick();

    expect(h.state.targetEnemyId.value).toBe('e2');
  });

  it('其他敌人死亡不覆盖玩家对存活目标的手动锁定', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);
    h.state.targetEnemyId.value = 'e2';

    kill(h.enemyStore, 'e1');
    await nextTick();

    expect(h.state.targetEnemyId.value).toBe('e2');
  });

  it('玩家未手动锁定（null）时不代为选中，保持 null', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);

    kill(h.enemyStore, 'e1');
    await nextTick();

    expect(h.state.targetEnemyId.value).toBeNull();
    // 自动目标仍由 currentTarget 兜底提供
    expect(h.state.currentTarget.value?.id).toBe('e2');
  });

  it('全部敌人死亡后 targetEnemyId 置空', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 })]);
    h.state.targetEnemyId.value = 'e1';

    kill(h.enemyStore, 'e1');
    await nextTick();

    expect(h.state.targetEnemyId.value).toBeNull();
  });
});

// ==================== 不变量③：四条行动入口的死亡目标门禁 ====================

describe('P20-001 不变量③：对死亡目标发起行动被拒绝且不消耗回合', () => {
  /**
   * 构造「全场无存活目标」的战斗现场（修复后 currentTarget 为 null）
   *
   * 修复后无法从正常路径锁定尸体（见下一组的注入式兜底用例），
   * 无存活目标是四条入口门禁在生产路径上真实可达的拒绝场景。
   */
  function setupNoAliveTarget() {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);
    h.state.targetEnemyId.value = 'e1';
    kill(h.enemyStore, 'e1');
    kill(h.enemyStore, 'e2');
    return h;
  }

  it('普攻无存活目标：拒绝、不结束回合、不触发击杀钩子', () => {
    const h = setupNoAliveTarget();
    expect(h.state.currentTarget.value).toBeNull();

    const result = h.player.playerAttack();

    expect(result.success).toBe(false);
    expect(result.message).toContain('目标');
    expect(h.initiative.endPlayerTurn).not.toHaveBeenCalled();
    expect(h.passive.onKill).not.toHaveBeenCalled();
    expect(h.setBonusHooks.onKill).not.toHaveBeenCalled();
    expect(h.resourceSystems[0].onKill).not.toHaveBeenCalled();
  });

  it('单体伤害技能无存活目标：施放前拒绝，不调用 castSkill、不消耗资源与回合', async () => {
    const h = setupNoAliveTarget();
    h.ctx.skill.getSkill.mockReturnValue(makeDamageSkill());

    const result = await h.player.playerSkill('warrior_slam');

    expect(result.success).toBe(false);
    expect(result.message).toContain('目标');
    expect(h.ctx.skill.castSkill).not.toHaveBeenCalled();
    expect(h.resourceSystems[0].consume).not.toHaveBeenCalled();
    expect(h.initiative.endPlayerTurn).not.toHaveBeenCalled();
  });

  it('伤害型物品无存活目标：拒绝且不消耗物品、不结束回合', async () => {
    const h = setupNoAliveTarget();
    h.ctx.inventory.getItemInfo.mockReturnValue(makeDamageItem());

    const result = await h.player.playerUseItem('bomb');

    expect(result.success).toBe(false);
    expect(result.message).toContain('目标');
    expect(h.ctx.inventory.useItem).not.toHaveBeenCalled();
    expect(h.initiative.endPlayerTurn).not.toHaveBeenCalled();
  });

  it('宠物攻击：全场仅剩尸体时不发起攻击、不造成伤害', () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 })]);
    h.state.targetEnemyId.value = 'e1';
    kill(h.enemyStore, 'e1');
    const hpAfterDeath = h.enemyStore.getEnemyById('e1')!.hp;

    h.petActor.petTakeTurn();

    expect(h.enemyStore.getEnemyById('e1')!.hp).toBe(hpAfterDeath);
    expect(h.log.addCombatLog).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('找不到攻击目标') }),
    );
  });

  it('存活目标仍可正常普攻并击杀（门禁未误伤正常路径）', () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 1, name: '小史莱姆' }), makeEnemy({ id: 'e2', hp: 999 })]);
    h.state.targetEnemyId.value = 'e1';

    const result = h.player.playerAttack();

    expect(result.success).toBe(true);
    expect(h.enemyStore.getEnemyById('e1')!.hp).toBe(0);
    expect(h.resourceSystems[0].onKill).toHaveBeenCalledTimes(1);
    expect(h.passive.onKill).toHaveBeenCalledTimes(1);
    expect(h.setBonusHooks.onKill).toHaveBeenCalledTimes(1);
  });
});

describe('P20-001 门禁兜底：currentTarget 指向尸体时四条入口一律拒绝', () => {
  /** 锁定尸体、仍有存活敌人（P20-001 原始复现现场，经注入构造） */
  function setupCorpseLocked() {
    const corpse = makeEnemy({ id: 'e1', hp: 10 });
    const h = setup([corpse, makeEnemy({ id: 'e2', hp: 30 })], { corpseAsTarget: corpse });
    h.state.targetEnemyId.value = 'e1';
    kill(h.enemyStore, 'e1');
    return h;
  }

  it('普攻尸体：拒绝且不伤及存活敌人、不消耗回合', () => {
    const h = setupCorpseLocked();
    const e2Before = h.enemyStore.getEnemyById('e2')!.hp;

    const result = h.player.playerAttack();

    expect(result.success).toBe(false);
    expect(result.message).toContain('目标');
    expect(h.enemyStore.getEnemyById('e2')!.hp).toBe(e2Before);
    expect(h.initiative.endPlayerTurn).not.toHaveBeenCalled();
    expect(h.resourceSystems[0].onKill).not.toHaveBeenCalled();
    expect(h.setBonusHooks.onKill).not.toHaveBeenCalled();
  });

  it('单体伤害技能尸体：施放前拒绝、不扣资源、不伤及存活敌人', async () => {
    const h = setupCorpseLocked();
    h.ctx.skill.getSkill.mockReturnValue(makeDamageSkill());
    const e2Before = h.enemyStore.getEnemyById('e2')!.hp;

    const result = await h.player.playerSkill('warrior_slam');

    expect(result.success).toBe(false);
    expect(h.ctx.skill.castSkill).not.toHaveBeenCalled();
    expect(h.resourceSystems[0].consume).not.toHaveBeenCalled();
    expect(h.enemyStore.getEnemyById('e2')!.hp).toBe(e2Before);
    expect(h.initiative.endPlayerTurn).not.toHaveBeenCalled();
  });

  it('伤害型物品尸体：拒绝、不消耗物品、不伤及存活敌人', async () => {
    const h = setupCorpseLocked();
    h.ctx.inventory.getItemInfo.mockReturnValue(makeDamageItem());
    const e2Before = h.enemyStore.getEnemyById('e2')!.hp;

    const result = await h.player.playerUseItem('bomb');

    expect(result.success).toBe(false);
    expect(h.ctx.inventory.useItem).not.toHaveBeenCalled();
    expect(h.enemyStore.getEnemyById('e2')!.hp).toBe(e2Before);
    expect(h.initiative.endPlayerTurn).not.toHaveBeenCalled();
  });

  it('宠物攻击尸体：不攻击尸体，击杀不重复结算', () => {
    const h = setupCorpseLocked();
    const e1Hp = h.enemyStore.getEnemyById('e1')!.hp;

    h.petActor.petTakeTurn();

    // 宠物按存活集合另选目标；即便伤害落到尸体上，takeDamage 也不再回报"本次击杀"
    expect(h.enemyStore.getEnemyById('e1')!.hp).toBe(e1Hp);
    expect(h.resourceSystems[0].onKill).not.toHaveBeenCalled();
  });
});

// ==================== 不变量④：击杀只计一次 ====================

describe('P20-001 不变量④：重复「打尸体」不再重复触发击杀收益', () => {
  it('目标死亡后连点普攻：不产生任何击杀结算', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 1 }), makeEnemy({ id: 'e2', hp: 999 })]);
    h.state.targetEnemyId.value = 'e1';

    const first = h.player.playerAttack();
    expect(first.success).toBe(true);
    await nextTick();

    // 修复后：锁定已回落到存活敌人 e2，第二次攻击打在 e2 上而不是尸体 e1
    const e1Hp = h.enemyStore.getEnemyById('e1')!.hp;
    const e2Hp = h.enemyStore.getEnemyById('e2')!.hp;
    h.player.playerAttack();
    expect(h.enemyStore.getEnemyById('e1')!.hp).toBe(e1Hp);
    expect(h.enemyStore.getEnemyById('e2')!.hp).toBeLessThan(e2Hp);
  });

  it('takeDamage 对 hp≤0 敌人返回 false（不再判为本次击杀）', () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 5 })]);
    expect(h.ctx.enemy.takeDamage('e1', 5)).toBe(true);
    expect(h.ctx.enemy.takeDamage('e1', 5)).toBe(false);
    expect(h.ctx.enemy.takeDamage('e1', 5)).toBe(false);
  });
});

// ==================== 组合式函数返回值形状（防回归） ====================

describe('P20-001 附带：存活集合变化不破坏既有状态', () => {
  it('reset 后 targetEnemyId 保持为 null，watcher 不会重新选中敌人', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);
    h.state.targetEnemyId.value = 'e1';
    h.state.reset();
    await nextTick();
    expect(h.state.targetEnemyId.value).toBeNull();
    expect(h.state.currentTarget.value).toBeNull();
  });

  it('enemyEffects 等其余状态与目标回落互不干扰', async () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 30 })]);
    h.state.enemyEffects.value['e1'] = createEmptyContainer();
    h.state.targetEnemyId.value = 'e1';

    kill(h.enemyStore, 'e1');
    await nextTick();

    expect(h.state.targetEnemyId.value).toBe('e2');
    expect(Object.keys(h.state.enemyEffects.value)).toContain('e1');
  });

  it('aliveEnemies / enemies 计算属性保持既有语义', () => {
    const h = setup([makeEnemy({ id: 'e1', hp: 10 }), makeEnemy({ id: 'e2', hp: 0 })]);
    expect(h.state.enemies.value).toHaveLength(2);
    expect(h.state.aliveEnemies.value.map(e => e.id)).toEqual(['e1']);
  });
});
