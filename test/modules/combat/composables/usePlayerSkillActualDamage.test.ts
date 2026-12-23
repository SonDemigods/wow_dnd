/**
 * @fileoverview P20-011 回归：CombatActionResult.damage 契约 = 防御结算后的实际造成伤害合计
 *
 * 与同目录 usePlayerSkill.test.ts 的分工：那份文件把 processDamagePipeline 整体 mock 成
 * 固定返回值（只验分支流转），本文件反向——**使用真实 effects 管线 + 真实处理器注册表**，
 * 用「高防御目标 + defense_up + 护盾 + Boss 无敌阶段」把面板值与实际值拉开到几十倍，
 * 这样才测得出缺陷：原实现的单目标/AOE 分支都回填 castSkill 的面板裸值（100），
 * 而实际结算只有个位数，吸血被动与套装 on_hit 门禁因此长期以虚高基数运行。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { usePlayerSkill, type SkillHelpers } from '@/modules/combat/composables/usePlayerSkill';
import {
  EffectHandlerRegistry,
  createDefaultRegistry,
  createEmptyContainer,
  addEffectToContainer,
  generateEffectId,
  type EffectContainer,
  type EffectType,
} from '@/modules/combat/effects';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { EnemyInstance } from '@/modules/enemy/types';

// ==================== Mock：仅隔离 store 与随机项，effects 管线保持真实 ====================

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

vi.mock('@/modules/inventory/store', () => ({
  useInventoryStore: vi.fn(() => ({
    getItemInfo: vi.fn(() => null),
    useItem: vi.fn().mockResolvedValue(undefined),
    addItem: vi.fn(),
  })),
}));

vi.mock('@/modules/log/store', () => ({
  useLogStore: vi.fn(() => ({ addLogEntry: vi.fn() })),
}));

vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log-id'),
}));

vi.mock('@/modules/bus', () => ({
  eventBus: { emit: vi.fn() },
  GameEvents: {
    COMBAT_DEAL_DAMAGE: 'combat:deal-damage',
    COMBAT_CRITICAL_HIT: 'combat:critical-hit',
    COMBAT_CAST_HEAL: 'combat:cast-heal',
  },
}));

// 暴击固定为非暴击（倍率 1），使「面板 → 实际」的每一层都只剩减伤与吸收
const rollPlayerCritMock = vi.hoisted(() => vi.fn(() => ({ isCrit: false, multiplier: 1 })));
vi.mock('@/modules/combat/composables/helpers/critCalc', () => ({
  rollPlayerCrit: rollPlayerCritMock,
}));

// ==================== 测试夹具 ====================

/** 面板物理伤害：故意取 100，便于与实际值形成数量级差 */
const PANEL_DAMAGE = 100;
/** 敌方高防御：减伤按 DEFENSE_REDUCTION_MAX_RATIO 封顶在 70%，即 100 → 30 */
const ENEMY_PHYSICAL_DEFENSE = 70;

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
    ...o,
  } as EnemyInstance;
}

/** 向敌人容器写入真实效果（与战斗内技能 buff 同一入口，叠加策略同样生效） */
function addEnemyEffect(
  container: EffectContainer,
  registry: EffectHandlerRegistry,
  type: EffectType,
  value: number,
  turns: number,
): void {
  addEffectToContainer(
    container,
    {
      id: generateEffectId(),
      type,
      remainingTurns: turns,
      value,
      source: 'skill',
      sourceName: '测试增益',
    },
    registry,
  );
}

function makeFixtures(opts: { enemies: EnemyInstance[]; target?: EnemyInstance | null }) {
  const registry = new EffectHandlerRegistry();
  createDefaultRegistry(registry);
  const enemies = opts.enemies;
  const target = opts.target !== undefined ? opts.target : (enemies[0] ?? null);
  const enemyEffects: Record<string, EffectContainer> = {};
  for (const e of enemies) enemyEffects[e.id] = createEmptyContainer();

  const state = {
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref(enemyEffects),
    effectRegistry: registry,
    resourceSystems: ref<unknown[]>([]),
    aliveEnemies: { value: enemies },
    // N6 收尾：可攻击集合（无友方宠时与存活集合恒等）
    attackableEnemies: { value: enemies },
    // P20-020：胜负判定 resolveCombatOutcome 需要全量敌人列表
    enemies: { value: enemies },
    // N6：胜负判定集合（无客侧宠物时恒等 enemies）
    outcomeEnemies: { value: enemies },
    currentTarget: { value: target },
    getPositionDamageMultiplier: vi.fn(() => 1),
  } as never;

  const log = {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(() => ({
      ownerId: 'player',
      ownerType: 'player',
      baseStats: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8, speed: 10 },
      currentHp: 100,
      maxHp: 100,
    })),
    // 高防御目标：管线阶段 1 按 physicalDefense 计算减伤（封顶 70%）
    createEnemyEffectContext: vi.fn(() => ({
      ownerId: 'e1',
      ownerType: 'enemy',
      baseStats: {
        physicalAttack: 10,
        physicalDefense: ENEMY_PHYSICAL_DEFENSE,
        magicAttack: 5,
        magicDefense: ENEMY_PHYSICAL_DEFENSE,
        speed: 5,
      },
      currentHp: 500,
      maxHp: 500,
    })),
  } as never;

  const ctx = {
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
      tickCooldowns: vi.fn(),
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
    log: { addLogEntry: vi.fn() },
    inventory: { getItemInfo: vi.fn(() => null), useItem: vi.fn(), addItem: vi.fn() },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [] },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;

  const helpers: SkillHelpers = {
    applySkillBuffs: vi.fn(),
    applyDebuffToEnemy: vi.fn(),
    applySkillDispel: vi.fn(() => 0),
  };
  const passive = {
    onDamaged: vi.fn(), onAttack: vi.fn(), onKill: vi.fn(),
    getDamageReduction: vi.fn(() => 0), getStatModifiers: vi.fn(() => []),
  } as never;
  const pet = {
    petStore: { hasActivePet: false, activePet: null, getSummonable: vi.fn(() => []) },
    summon: vi.fn(), dismiss: vi.fn(), petTakeTurn: vi.fn(), petTakeDamage: vi.fn(),
    petTickTurn: vi.fn(), selectPetTarget: vi.fn(() => null),
    createPetEffectContext: vi.fn(() => ({
      ownerId: 'pet', ownerType: 'pet',
      baseStats: { physicalAttack: 0, physicalDefense: 0, magicAttack: 0, magicDefense: 0, speed: 0 },
      currentHp: 0, maxHp: 0,
    })),
  } as never;

  return {
    state,
    log,
    ctx,
    registry,
    enemyEffects,
    helpers,
    passive,
    pet,
    initiative: { endPlayerTurn: vi.fn(), buildInitiativeOrder: vi.fn() } as never,
    /** Boss 防御机制：默认全透传；无敌阶段传 blockedAll 后实际伤害恒为 0 */
    makeBoss: (blockedAll = false) => ({
      applyBossDefenseMechanics: vi.fn((_e: EnemyInstance, rawDamage: number) => ({
        damage: blockedAll ? 0 : rawDamage,
        blocked: blockedAll,
      })),
      applyBossCounterMechanics: vi.fn(),
      checkBossRevive: vi.fn(() => false),
    }) as never,
  };
}

/** 施放配置：物理单体/群体技能，面板恒为 PANEL_DAMAGE */
function setupSkill(targetType: 'single' | 'all_enemies') {
  skillStoreMock.getSkill.mockReturnValue({
    id: 'skill_panel', name: '面板技能', targetType,
  } as never);
  skillStoreMock.castSkill.mockResolvedValue({
    success: true, type: 'physical_damage', damage: PANEL_DAMAGE, message: '使用了 面板技能',
  } as never);
}

// ==================== 测试用例 ====================

describe('P20-011：playerSkill 返回的 damage = 防御结算后的实际伤害', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rollPlayerCritMock.mockReturnValue({ isCrit: false, multiplier: 1 });
    enemyStoreMock.takeDamage.mockReturnValue(false);
  });

  it('单目标：damage 等于管线/减伤/护盾结算后的实际伤害，而非面板值', async () => {
    // 1. Arrange：高防御 + 减伤 50% + 剩余 5 点护盾 → 面板 100 实际只剩 5
    const enemy = makeEnemy({ id: 'e1' });
    const f = makeFixtures({ enemies: [enemy] });
    enemyStoreMock.getEnemyById.mockReturnValue(enemy);
    addEnemyEffect(f.enemyEffects.e1, f.registry, 'defense_up', 50, 3);
    addEnemyEffect(f.enemyEffects.e1, f.registry, 'shield', 5, 3);
    setupSkill('single');

    // 2. Act
    const result = await usePlayerSkill(
      f.state, f.log, f.ctx, f.initiative, vi.fn(), f.makeBoss(), f.helpers, f.passive, f.pet,
    ).playerSkill('skill_panel');

    // 3. Assert：100 →(高防御减伤 70%) 30 →(defense_up 50%) 15 →(护盾吸收 5) 实际 10
    expect(result.damage).toBe(10);
    expect(result.damage).not.toBe(PANEL_DAMAGE);
    // 扣血与返回值同源（吸血被动以此为基数）
    expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 10);
  });

  it('AOE：damage 等于逐目标实际伤害之和，与 aoeHits 严格同源', async () => {
    // 1. Arrange：e1 带减伤与护盾，e2 只吃防御减伤。AOE 惩罚 0.8 → 每目标面板 80，
    //    经高防御减伤（70% 上限）后 24；e1 再经 defense_up 50% 与 5 点护盾 → 7
    const e1 = makeEnemy({ id: 'e1', name: '带盾杂兵' });
    const e2 = makeEnemy({ id: 'e2', name: '裸装杂兵' });
    const f = makeFixtures({ enemies: [e1, e2] });
    enemyStoreMock.getEnemyById.mockImplementation((id: string) =>
      [e1, e2].find(e => e.id === id) ?? null);
    addEnemyEffect(f.enemyEffects.e1, f.registry, 'defense_up', 50, 3);
    addEnemyEffect(f.enemyEffects.e1, f.registry, 'shield', 5, 3);
    setupSkill('all_enemies');

    // 2. Act
    const result = await usePlayerSkill(
      f.state, f.log, f.ctx, f.initiative, vi.fn(), f.makeBoss(), f.helpers, f.passive, f.pet,
    ).playerSkill('skill_panel');

    // 3. Assert：原实现返回的是"单个目标未打折的面板值 100"，与逐目标伤害毫无对应
    const sumOfHits = (result.aoeHits ?? []).reduce((s, h) => s + h.damage, 0);
    expect(result.damage).toBe(sumOfHits);
    expect(result.damage).toBe(31);
    expect(result.aoeHits?.find(h => h.enemyId === 'e1')?.damage).toBe(7);
    expect(result.aoeHits?.find(h => h.enemyId === 'e2')?.damage).toBe(24);
    expect(result.damage).not.toBe(PANEL_DAMAGE);
    expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e1', 7);
    expect(enemyStoreMock.takeDamage).toHaveBeenCalledWith('e2', 24);
  });

  it('Boss 无敌阶段：单目标 damage 为 0（吸血基数不再虚高，也不进扣血）', async () => {
    // 1. Arrange：applyBossDefenseMechanics 全额拦截（无敌阶段）
    const enemy = makeEnemy({ id: 'e1' });
    const f = makeFixtures({ enemies: [enemy] });
    enemyStoreMock.getEnemyById.mockReturnValue(enemy);
    addEnemyEffect(f.enemyEffects.e1, f.registry, 'shield', 999, 3);
    setupSkill('single');

    // 2. Act
    const result = await usePlayerSkill(
      f.state, f.log, f.ctx, f.initiative, vi.fn(), f.makeBoss(true), f.helpers, f.passive, f.pet,
    ).playerSkill('skill_panel');

    // 3. Assert：原实现此处返回面板 100，嗜血 5% 会白回 5 点血
    expect(result.success).toBe(true);
    expect(result.damage).toBe(0);
    expect(enemyStoreMock.takeDamage).not.toHaveBeenCalled();
  });

  it('Boss 无敌阶段：AOE damage 为 0 且逐目标伤害同为 0', async () => {
    // 1. Arrange
    const e1 = makeEnemy({ id: 'e1' });
    const e2 = makeEnemy({ id: 'e2' });
    const f = makeFixtures({ enemies: [e1, e2] });
    enemyStoreMock.getEnemyById.mockImplementation((id: string) =>
      [e1, e2].find(e => e.id === id) ?? null);
    setupSkill('all_enemies');

    // 2. Act
    const result = await usePlayerSkill(
      f.state, f.log, f.ctx, f.initiative, vi.fn(), f.makeBoss(true), f.helpers, f.passive, f.pet,
    ).playerSkill('skill_panel');

    // 3. Assert
    expect(result.damage).toBe(0);
    expect((result.aoeHits ?? []).every(h => h.damage === 0)).toBe(true);
    expect(enemyStoreMock.takeDamage).not.toHaveBeenCalled();
  });
});
