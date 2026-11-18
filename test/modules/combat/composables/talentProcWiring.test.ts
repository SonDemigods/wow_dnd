/**
 * @fileoverview P21-003 回归测试：天赋 proc 必须写进 `enemyEffects` 的实体条目
 *
 * 缺陷原貌：四条 proc 写入路径以 `enemyEffects.value[id] || createEmptyContainer()`
 * 取得"写入容器"，而 `enemyEffects` 起手是空对象、条目只在施效果时懒建——
 * 首次挂效果的敌人拿到的是游离容器，proc 条目随对象一起被丢弃，
 * 日志写「天赋触发：灼烧」而敌人身上无任何 DOT / 减益。
 *
 * 本文件从**行动入口**驱动（而非直接调 helper），断言写入真的落到
 * `state.enemyEffects.value[敌人 id]`，覆盖四条入口：
 *  ① 玩家普攻 on_hit；② 玩家单体技能 on_hit；③ 玩家 AOE 技能 on_hit（逐目标）；
 *  ④ 玩家受击 on_damaged 的反制类 proc（写入攻击者容器）。
 */
import { describe, it, expect, vi } from 'vitest';
import { useCombatState } from '@/modules/combat/composables/useCombatState';
import { usePlayerAction } from '@/modules/combat/composables/usePlayerAction';
import { useEnemyAction } from '@/modules/combat/composables/useEnemyAction';
import { useEnemyStore } from '@/modules/enemy/store';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { EnemyInstance } from '@/modules/enemy/types';
import type { ProcEffect } from '@/modules/character/talents/types';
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

function makeEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'e1',
    dataId: 'slime',
    name: '史莱姆',
    icon: 'icon',
    maxHp: 500,
    hp: 500,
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

/** 必触发的敌人侧 DOT proc（对应 config_class_talents 的"命中 20% 施加灼烧"） */
function makeBurnProc(trigger: ProcEffect['trigger'] = 'on_hit'): ProcEffect {
  return { type: 'proc', trigger, chance: 1, effectType: 'burn', value: 5, turns: 2, target: 'enemy' };
}

/**
 * 组装被测上下文
 *
 * `procs` 注入到 `ctx.talent.procs`（chance=1 必触发）；`enemyEffects` 保持起手空对象，
 * 即以「首次挂效果的敌人」为现场——正是缺陷丢失写入的那一类目标。
 */
function setup(opts: { enemies?: EnemyInstance[]; procs?: ProcEffect[]; aoe?: boolean } = {}) {
  createTestPinia();
  const enemyStore = useEnemyStore();
  const enemies = opts.enemies ?? [makeEnemy()];
  const cache: Record<string, EnemyInstance> = {};
  for (const e of enemies) cache[e.id] = e;
  enemyStore.$patch({ enemiesCache: cache, activeEnemyIds: enemies.map(e => e.id) });

  const ctx = {
    character: {
      name: '英雄',
      classId: 'mage',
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
      getSkill: vi.fn(() => (opts.aoe ? makeAoeSkill() : makeSingleSkill())),
      castSkill: vi.fn(async () => ({
        success: true, type: 'physical_damage', damage: 20, message: '施放成功', appliedEffects: [],
      })),
      tickCooldowns: vi.fn(), resetCooldowns: vi.fn(),
    },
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
    talent: {
      statModifiers: [],
      procs: opts.procs ?? [],
      damageMultiplier: 0, petDamageMultiplier: 0, resourceCostReduction: 0,
    },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;

  const state = useCombatState(ctx);
  state.enemyIds.value = enemies.map(e => e.id);
  state.state.value = 'fighting';
  state.resourceSystems.value = [{
    type: 'mana', currentValue: 100, hasEnough: vi.fn(() => true),
    generate: vi.fn(), consume: vi.fn(), onAttack: vi.fn(), onKill: vi.fn(),
  }] as never;

  const log = {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(() => ({
      ownerId: 'player', ownerType: 'player',
      baseStats: { speed: 10, physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8 },
      currentHp: 100, maxHp: 100,
    })),
    createEnemyEffectContext: vi.fn((e: EnemyInstance) => ({
      ownerId: e.id, ownerType: 'enemy',
      baseStats: { speed: 10, physicalAttack: 10, physicalDefense: 5, magicAttack: 5, magicDefense: 3 },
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
  const pet = {
    petStore: { hasActivePet: false, activePet: null },
    summon: vi.fn(() => ({ success: false, message: 'mock' })),
    dismiss: vi.fn(() => ({ success: false, message: 'mock' })),
    petTakeTurn: vi.fn(), petTakeDamage: vi.fn(), petTickTurn: vi.fn(),
    selectPetTarget: vi.fn(() => null),
    createPetEffectContext: vi.fn(),
  } as never;

  const player = usePlayerAction(
    state, log, ctx, initiative, vi.fn(), passive, boss, pet as never, setBonusHooks,
  );
  const enemyActor = useEnemyAction(state, log, ctx, passive, pet as never);

  return { state, ctx, enemyStore, player, enemyActor, enemies };
}

function makeSingleSkill() {
  return {
    id: 'mage_bolt', name: '魔飞弹', type: 'physical_damage', targetType: 'single',
    effect: { type: 'physical_damage', value: 10 }, mpCost: 5, resourceCost: 0, unlockLevel: 1,
  } as never;
}

function makeAoeSkill() {
  return {
    id: 'mage_storm', name: '奥术风暴', type: 'physical_damage', targetType: 'all_enemies',
    effect: { type: 'physical_damage', value: 10 }, mpCost: 5, resourceCost: 0, unlockLevel: 1,
  } as never;
}

/** 读取指定敌人实体条目内的效果类型（条目不存在时返回 null，用于区分「未建条目」与「空条目」） */
function effectTypesOf(state: ReturnType<typeof useCombatState>, id: string): string[] | null {
  const c = state.enemyEffects.value[id];
  return c ? c.effects.map(e => String(e.type)) : null;
}

describe('P21-003：天赋 proc 写入必须落到 enemyEffects 实体条目', () => {
  it('普攻 on_hit：首次挂效果的敌人真的拿到灼烧条目', () => {
    const h = setup({ procs: [makeBurnProc()] });
    h.state.targetEnemyId.value = 'e1';
    expect(h.state.enemyEffects.value['e1']).toBeUndefined();

    const result = h.player.playerAttack();

    expect(result.success).toBe(true);
    expect(effectTypesOf(h.state, 'e1')).toContain('burn');
  });

  it('单体技能 on_hit：写入落到目标条目而不是游离容器', async () => {
    const h = setup({ procs: [makeBurnProc()] });
    h.state.targetEnemyId.value = 'e1';

    const result = await h.player.playerSkill('mage_bolt');

    expect(result.success).toBe(true);
    expect(effectTypesOf(h.state, 'e1')).toContain('burn');
  });

  it('AOE 技能 on_hit：每个存活敌人各自拿到条目，不互相覆盖也不丢失', async () => {
    const h = setup({
      procs: [makeBurnProc()],
      aoe: true,
      enemies: [makeEnemy({ id: 'e1' }), makeEnemy({ id: 'e2', name: '蝙蝠' })],
    });

    const result = await h.player.playerSkill('mage_storm');

    expect(result.success).toBe(true);
    expect(effectTypesOf(h.state, 'e1')).toContain('burn');
    expect(effectTypesOf(h.state, 'e2')).toContain('burn');
  });

  it('受击 on_damaged：反制类 proc 落到攻击敌人的条目', () => {
    const h = setup({ procs: [makeBurnProc('on_damaged')] });
    const attacker = h.enemies[0];

    const { actualDamage } = h.enemyActor.applyEnemyDamageToPlayer(attacker, 20);

    expect(actualDamage).toBeGreaterThan(0);
    expect(effectTypesOf(h.state, 'e1')).toContain('burn');
  });

  it('已有条目的敌人：proc 与既有效果共存（修复未改变合并语义）', () => {
    const h = setup({ procs: [makeBurnProc()] });
    h.state.targetEnemyId.value = 'e1';
    h.state.enemyEffects.value['e1'] = {
      effects: [{
        id: 'pre-1', type: 'defense_up', remainingTurns: 2, value: 10,
        source: 'skill', sourceName: '前置效果',
      }],
    } as never;

    h.player.playerAttack();

    const types = effectTypesOf(h.state, 'e1') ?? [];
    expect(types).toContain('defense_up');
    expect(types).toContain('burn');
  });
});
