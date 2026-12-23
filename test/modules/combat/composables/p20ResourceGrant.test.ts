/**
 * @fileoverview P20-004~007 授予契约收口的配置级回归测试
 *
 * 用**真实配置条目**驱动两条下发链路，断言它们在运行时真的产出：
 * ③ 被动侧（config_class_passives）：圣骑士 holy_power、潜行者开局 combo_point +2、
 *    术士开局 soul_shard +2 与 on_kill soul_shard +1、武僧 chi、恶魔猎手 soul；
 *    套装侧（config_set_definitions）：chi_regen_1/2/3、rune_regen_1/2/3、
 *    essence_regen_1/2/3、soul_shard_on_kill_20/30/40_percent；
 * ④ stat:'mana' 型被动（法师「奥术专注」等）经法力授予通道入账，
 *    且与套装 'mp' 分支共用**同一通道实例**。
 *
 * 资源侧使用真实 ResourceSystem 实例（非 mock），保证 source 白名单、上限钳制
 * 这些真实约束参与断言；仅 mock configCache（避免 Dexie）与 errorReporter（避免写 localStorage）。
 *
 * @module test/modules/combat/composables
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { usePassiveSkills } from '@/modules/combat/composables/usePassiveSkills';
import { useSetBonusHooks } from '@/modules/combat/composables/useSetBonusHooks';
import type { IManaGrantChannel } from '@/modules/combat/composables/helpers/resourceGrant';
import { ResourceSystemFactory, type ResourceSystem } from '@/modules/combat/resources';
import type { SetProgress } from '@/modules/equipment/setService';
import type { SetBonusTier } from '@/modules/equipment/setTypes';
import type { PassiveSkill } from '@/modules/character/types';
import type { ICombatContext } from '@/modules/combat/combatContext';
import { CLASS_PASSIVES } from '@/data/config_class_passives';
import { SET_DEFINITIONS } from '@/data/config_set_definitions';
import { createRngFromFn } from '@/utils/rng';

// 被动加载走 configCache，测试内直接喂真实配置表，避免 Dexie
vi.mock('@/modules/config', async () => {
  const { CLASS_PASSIVES: passives } = await import('@/data/config_class_passives');
  return {
    configCache: {
      getPassivesByClassId: (classId: string) => passives.filter((p) => p.classId === classId),
      loadPassives: () => Promise.resolve(),
      loadAll: vi.fn(() => Promise.resolve()),
    },
  };
});
// errorReporter 用 stub 捕获，避免测试环境写 localStorage
const mocks = vi.hoisted(() => ({ errorReporter: { report: vi.fn() } }));
vi.mock('@/utils/errorReport', () => ({ errorReporter: mocks.errorReporter }));

// ==================== 测试夹具 ====================

const characterMock = {
  classId: 'mage',
  name: '英雄',
  hp: 100,
  maxHp: 100,
  mana: 10,
  maxMana: 200,
  receiveHeal: vi.fn(),
  changeMp: vi.fn(),
};

function makeMockCtx(): ICombatContext {
  return {
    character: {
      get name() { return characterMock.name; },
      get classId() { return characterMock.classId as never; },
      get hp() { return characterMock.hp; },
      get maxHp() { return characterMock.maxHp; },
      get mana() { return characterMock.mana; },
      get maxMana() { return characterMock.maxMana; },
      receiveHeal: characterMock.receiveHeal,
      changeMp: characterMock.changeMp,
      attributes: {} as never,
      effectiveStats: {} as never,
      takeDamage: vi.fn(),
      gainExp: vi.fn(),
      gainGold: vi.fn(),
      handleDeath: vi.fn(),
    },
    skill: { castSkill: vi.fn(), getSkill: vi.fn(), tickCooldowns: vi.fn(), resetCooldowns: vi.fn() },
    enemy: { getEnemyById: vi.fn() },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: vi.fn() },
    inventory: { useItem: vi.fn(), getItemInfo: vi.fn(), addItem: vi.fn() },
  } as unknown as ICombatContext;
}

function makeStateMock(systems: ResourceSystem[]) {
  // 不能用 ref()：深响应会把资源系统实例里的 _value/_maxValue 解包成裸数值，
  // 令 BaseResourceSystem 内部的 this._value.value 写入失败。此处只需 .value 读取语义。
  return { resourceSystems: { value: systems }, enemyEffects: {}, effectRegistry: { get: vi.fn() } } as never;
}

function makeLogMock() {
  return { addCombatLog: vi.fn(), createEnemyEffectContext: vi.fn() } as never;
}

/** 法力通道空实现（套装钩子必填项，本用例不关注法力时使用） */
const NO_MANA: IManaGrantChannel = { grant: () => {}, grantPercent: () => {} };

/** 从真实套装配置里取指定 triggerId 所在档位，构造已激活的 SetProgress */
function makeSetProgressByTrigger(triggerId: string): SetProgress {
  const def = SET_DEFINITIONS.find((s) =>
    s.bonusTiers.some((t) => t.bonuses.some((b) => b.kind === 'trigger' && b.triggerId === triggerId))
  );
  if (!def) throw new Error(`真实套装配置里找不到 triggerId=${triggerId}`);
  const tier: SetBonusTier = def.bonusTiers.find((t) =>
    t.bonuses.some((b) => b.kind === 'trigger' && b.triggerId === triggerId)
  )!;
  return {
    setId: def.id,
    setName: def.name,
    category: def.category,
    totalPieces: def.parts.length,
    equippedPieces: tier.requiredPieces,
    activeTiers: [tier],
    nextTier: null,
    partsStatus: [],
  };
}

/** 取当前战斗资源系统中指定类型（找不到即断言失败） */
function pick(systems: ResourceSystem[], type: string): ResourceSystem {
  const sys = systems.find((s) => s.type === type);
  if (!sys) throw new Error(`职业资源系统里缺少 ${type}`);
  return sys;
}

/** 按职业构造真实资源系统并保证起点干净（工厂按 classId 缓存实例） */
function systemsFor(classId: string): ResourceSystem[] {
  const systems = ResourceSystemFactory.create(classId);
  systems.forEach((s) => s.reset());
  return systems;
}

// ==================== ③ 被动侧真实配置条目 ====================

describe('③ 被动 resource_gen 真实配置条目端到端生效（P20-004）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ResourceSystemFactory.clearCache();
    characterMock.classId = 'mage';
    characterMock.mana = 10;
    characterMock.maxMana = 200;
  });

  /** 以指定职业装配被动（rng=0 → 概率判定恒通过） */
  async function startAs(classId: string) {
    characterMock.classId = classId;
    const systems = systemsFor(classId);
    const passive = usePassiveSkills(
      makeStateMock(systems),
      makeLogMock(),
      makeMockCtx(),
      undefined,
      createRngFromFn(() => 0),
    );
    await passive.loadPassives();
    return { systems, passive };
  }

  it('潜行者「影遁」开局 +2 连击点', async () => {
    const { systems, passive } = await startAs('rogue');
    passive.onCombatStart();
    expect(pick(systems, 'combo_point').currentValue).toBe(2);
  });

  it('术士「灵魂收割」开局 +2 灵魂碎片', async () => {
    const { systems, passive } = await startAs('warlock');
    passive.onCombatStart();
    expect(pick(systems, 'soul_shard').currentValue).toBe(2);
  });

  it('术士「灵魂虹吸」on_kill 再 +1 碎片（与开局授予叠加为 3）', async () => {
    const { systems, passive } = await startAs('warlock');
    passive.onCombatStart();
    passive.onKill();
    expect(pick(systems, 'soul_shard').currentValue).toBe(3);
  });

  it('圣骑士「神圣使命」on_attack（真实概率 0.15）+1 神圣能量', async () => {
    const { systems, passive } = await startAs('paladin');
    passive.onAttack(50, 'enemy-1');
    expect(pick(systems, 'holy_power').currentValue).toBe(1);
  });

  it('武僧「真气流」开局 +2 真气', async () => {
    const { systems, passive } = await startAs('monk');
    passive.onCombatStart();
    expect(pick(systems, 'chi').currentValue).toBe(2);
  });

  it('恶魔猎手「灵魂收割」开局 +1 灵魂', async () => {
    const { systems, passive } = await startAs('demon_hunter');
    passive.onCombatStart();
    expect(pick(systems, 'soul').currentValue).toBe(1);
  });

  it('副资源连续授予被 maxValue 钳制，不溢出上限', async () => {
    // Arrange：术士碎片上限 5，开局 +2 后再触发 5 次 on_kill +1
    const { systems, passive } = await startAs('warlock');

    // Act
    passive.onCombatStart();
    for (let i = 0; i < 5; i++) passive.onKill();

    // Assert
    const shard = pick(systems, 'soul_shard');
    expect(shard.currentValue).toBe(5);
    expect(shard.currentValue).toBeLessThanOrEqual(shard.maxValue);
  });
});

// ==================== ④ stat:'mana' 单通道 ====================

describe('④ stat:\'mana\' 型被动经法力授予通道入账（P20-007）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ResourceSystemFactory.clearCache();
    characterMock.classId = 'mage';
    characterMock.mana = 10;
    characterMock.maxMana = 200;
  });

  it('法师「奥术专注」击杀回 15 法力经通道 grant，不直连 character.changeMp', async () => {
    // Arrange：真实配置条目 mage_arcane_concentration（on_kill / mana / 15）
    const magePassive = CLASS_PASSIVES.find((p) => p.id === 'mage_arcane_concentration') as PassiveSkill;
    expect(magePassive?.effect).toMatchObject({ type: 'resource_gen', stat: 'mana', value: 15 });

    const manaGrant: IManaGrantChannel = { grant: vi.fn(), grantPercent: vi.fn() };
    characterMock.classId = 'mage';
    const passive = usePassiveSkills(makeStateMock([]), makeLogMock(), makeMockCtx(), manaGrant);
    await passive.loadPassives();

    // Act
    passive.onKill();

    // Assert：走的是注入通道，被动侧没有第二条 changeMp 直连链路
    expect(manaGrant.grant).toHaveBeenCalledTimes(1);
    expect(manaGrant.grant).toHaveBeenCalledWith(15);
    expect(characterMock.changeMp).not.toHaveBeenCalled();
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
  });

  it('德鲁伊 / 萨满开局 15 法力同样经通道入账', async () => {
    for (const classId of ['druid', 'shaman']) {
      vi.clearAllMocks();
      characterMock.classId = classId;
      const manaGrant: IManaGrantChannel = { grant: vi.fn(), grantPercent: vi.fn() };
      const passive = usePassiveSkills(makeStateMock([]), makeLogMock(), makeMockCtx(), manaGrant);
      await passive.loadPassives();

      passive.onCombatStart();

      expect(manaGrant.grant).toHaveBeenCalledTimes(1);
      expect(manaGrant.grant).toHaveBeenCalledWith(15);
      expect(characterMock.changeMp).not.toHaveBeenCalled();
    }
  });

  it('被动与套装 mp 分支共用同一通道实例（法力授予全库单通道）', async () => {
    // Arrange：同一 IManaGrantChannel 实例同时注入被动技能与套装钩子（与 store.ts 装配一致）
    const manaGrant: IManaGrantChannel = { grant: vi.fn(), grantPercent: vi.fn() };
    characterMock.classId = 'mage';
    const passive = usePassiveSkills(makeStateMock([]), makeLogMock(), makeMockCtx(), manaGrant);
    await passive.loadPassives();
    const hooks = useSetBonusHooks(() => [makeSetProgressByTrigger('mp_regen_5_percent')], () => [], manaGrant);

    // Act
    passive.onKill();
    hooks.onTurnStart();

    // Assert：两个来源都落到同一实例的两种口径上
    expect(manaGrant.grant).toHaveBeenCalledWith(15);
    expect(manaGrant.grantPercent).toHaveBeenCalledTimes(1);
    expect(manaGrant.grantPercent).toHaveBeenCalledWith(0.05);
  });
});

// ==================== ③ 套装侧真实配置条目 ====================

describe('③ 套装触发真实配置条目端到端生效（P20-005 / P20-006）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ResourceSystemFactory.clearCache();
  });

  /** 「每回合额外恢复 N 点」档位，数值取自 config_set_definitions 的四件套文案 */
  const TURN_REGEN_CASES = [
    { triggerId: 'chi_regen_1', classId: 'monk', resource: 'chi', amount: 1 },
    { triggerId: 'chi_regen_2', classId: 'monk', resource: 'chi', amount: 2 },
    { triggerId: 'chi_regen_3', classId: 'monk', resource: 'chi', amount: 3 },
    { triggerId: 'rune_regen_1', classId: 'death_knight', resource: 'rune', amount: 1 },
    { triggerId: 'rune_regen_2', classId: 'death_knight', resource: 'rune', amount: 2 },
    { triggerId: 'rune_regen_3', classId: 'death_knight', resource: 'rune', amount: 3 },
    { triggerId: 'essence_regen_1', classId: 'evoker', resource: 'essence', amount: 1 },
    { triggerId: 'essence_regen_2', classId: 'evoker', resource: 'essence', amount: 2 },
    { triggerId: 'essence_regen_3', classId: 'evoker', resource: 'essence', amount: 3 },
  ];

  it.each(TURN_REGEN_CASES)('$triggerId：回合开始额外产出 $amount 点 $resource', ({ triggerId, classId, resource, amount }) => {
    // Arrange
    const systems = systemsFor(classId);
    const target = pick(systems, resource);
    target.valueRef.value = 0; // 从耗尽态起算，避免满值钳制掩盖授予量
    const hooks = useSetBonusHooks(() => [makeSetProgressByTrigger(triggerId)], () => systems, NO_MANA);

    // Act
    hooks.onTurnStart();

    // Assert：改造前这些档位的授予被 source 白名单整份吞掉（增量恒为 0）
    expect(target.currentValue).toBe(amount);
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
  });

  it('rune_regen_3 叠加在原生每回合 1 点之上（合计 +4）', () => {
    // Arrange：符文原生节奏是 onTurnStart +1，套装文案是「额外恢复 3 点」
    const systems = systemsFor('death_knight');
    const rune = pick(systems, 'rune');
    rune.valueRef.value = 0;
    const hooks = useSetBonusHooks(() => [makeSetProgressByTrigger('rune_regen_3')], () => systems, NO_MANA);

    // Act
    rune.onTurnStart();
    hooks.onTurnStart();

    // Assert：若套装授予仍走 generate(3,'turn')，会被 +1 节流钳回 1，合计只有 2
    expect(rune.currentValue).toBe(4);
  });

  const SHARD_CHANCE_CASES = [
    { triggerId: 'soul_shard_on_kill_20_percent', chance: 0.2 },
    { triggerId: 'soul_shard_on_kill_30_percent', chance: 0.3 },
    { triggerId: 'soul_shard_on_kill_40_percent', chance: 0.4 },
  ];

  it.each(SHARD_CHANCE_CASES)('$triggerId：判定成功即必产出 1 碎片', ({ triggerId, chance }) => {
    // Arrange
    const systems = systemsFor('warlock');
    const shard = pick(systems, 'soul_shard');
    const hooks = useSetBonusHooks(() => [makeSetProgressByTrigger(triggerId)], () => systems, NO_MANA);
    const rngBool = vi.fn(() => true);

    // Act：原实现判定成功后仍被 SoulShardSystem 的 'skill' 白名单吞掉（有效概率为 0）
    hooks.onKill(rngBool);

    // Assert：概率参数确实来自配置，且判定成功必有产出
    expect(rngBool).toHaveBeenCalledWith(chance);
    expect(shard.currentValue).toBe(1);
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
  });

  it.each(SHARD_CHANCE_CASES)('$triggerId：判定失败不产出碎片、也不误上报', ({ triggerId }) => {
    const systems = systemsFor('warlock');
    const shard = pick(systems, 'soul_shard');
    const hooks = useSetBonusHooks(() => [makeSetProgressByTrigger(triggerId)], () => systems, NO_MANA);

    hooks.onKill(() => false);

    expect(shard.currentValue).toBe(0);
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
  });

  it('术士碎片授予到上限后不再溢出', () => {
    // Arrange：上限 5，连触发 7 次成功判定
    const systems = systemsFor('warlock');
    const shard = pick(systems, 'soul_shard');
    const hooks = useSetBonusHooks(
      () => [makeSetProgressByTrigger('soul_shard_on_kill_40_percent')],
      () => systems,
      NO_MANA,
    );

    // Act
    for (let i = 0; i < 7; i++) hooks.onKill(() => true);

    // Assert
    expect(shard.currentValue).toBe(shard.maxValue);
    expect(shard.currentValue).toBe(5);
  });

  it('战士 rage_gen_on_hit_3 授予量与改造前一致（+3 怒气，CAPS 侧不变量）', () => {
    // Arrange
    const systems = systemsFor('warrior');
    const rage = pick(systems, 'rage');
    const hooks = useSetBonusHooks(() => [makeSetProgressByTrigger('rage_gen_on_hit_3')], () => systems, NO_MANA);

    // Act
    hooks.onHit(() => true);

    // Assert：改造前走 generate(3,'passive')（RAGE_CAPS.passive=Infinity）同样是 +3
    expect(rage.currentValue).toBe(3);
  });
});
