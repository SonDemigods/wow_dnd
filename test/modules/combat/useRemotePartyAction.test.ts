/**
 * 联机队友行动执行层（combat/useRemotePartyAction）单元测试（N6 收尾）
 *
 * 本模块此前由 net/hostRuntime 的用例间接覆盖，本文件补两条**房主侧权威**行为：
 * 1. 友伤守卫：协作队友的宠物与野怪同库同列，而客侧上报的 `targetId` 不可信，
 *    命中 `side === 'friendly'` 的宠物即拒——且 `reject` 路径**不推进回合、不扣法力**
 *    （回合留在队友手里，客侧改选真目标即可，不被一次误点白白耗掉回合）；
 * 2. `finishRemotePartyTurn`（`finishUnitTurn`）：召唤成立的回合收口——按先攻序校验
 *    归属、走 `settleTurn` 推进，且**不写**「没有采取行动」日志（召唤不是跳过）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useRemotePartyAction } from '@/modules/combat/composables/useRemotePartyAction';
import { resolveCombatOutcome, rollCritical, rollDodge } from '@/modules/combat/service';
import type { CombatPartyUnit, CombatRemotePetUnit } from '@/modules/combat/types';
import type { EnemyInstance } from '@/modules/enemy';
import type { ICombatContext } from '@/modules/combat/combatContext';

vi.mock('@/modules/combat/service', () => ({
  resolveCombatOutcome: vi.fn(() => null),
  rollDodge: vi.fn(() => false),
  rollCritical: vi.fn(() => false)
}));

// 技能基数只用于让「法力是否被扣」这条断言可观测，公式本身归 skill 模块的用例
vi.mock('@/modules/skill', () => ({
  calculateSkillDamage: vi.fn(() => 30)
}));

const PARTY_ID = 'party:p1';
const PET_ID = 'net-pet:p1';

function makeEnemy(over: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'e1',
    dataId: 'skeleton',
    name: '骷髅',
    icon: 'game-icons:skull',
    maxHp: 200,
    hp: 200,
    damage: [10, 12],
    xp: 20,
    gold: 5,
    dangerLevel: '普通',
    level: 6,
    stats: { str: 10, dex: 10, con: 10, int: 5, wis: 5, cha: 5 },
    physicalAttack: 18,
    physicalDefense: 0,
    magicAttack: 10,
    magicDefense: 0,
    critChance: 0,
    dodgeChance: 0,
    expReward: 20,
    goldReward: 5,
    ...over
  } as EnemyInstance;
}

function makePartyUnit(over: Partial<CombatPartyUnit> = {}): CombatPartyUnit {
  return {
    id: PARTY_ID,
    peerId: 'p1',
    name: '阿呆',
    level: 14,
    stats: { str: 18, dex: 11, con: 14, int: 8, wis: 9, cha: 7 },
    hp: 120,
    maxHp: 120,
    mana: 50,
    maxMana: 50,
    physicalAttack: 40,
    magicAttack: 12,
    physicalDefense: 12,
    magicDefense: 10,
    speed: 11,
    critChance: 0,
    dodgeChance: 0,
    skillIds: ['fireball'],
    alive: true,
    ...over
  };
}

interface Harness {
  state: any;
  unit: CombatPartyUnit;
  log: any;
  ctx: any;
  boss: any;
  endCombat: any;
  advance: any;
  runner: ReturnType<typeof useRemotePartyAction>;
  messages: () => string[];
}

/**
 * 最小上下文
 *
 * 效果注册表给中性替身（无注册类型、管线三项聚合按「无修正」返回），Boss 机制默认
 * 全不触发——本套件关心的是「守卫是否拦住、回合是否保留」，不是数值。
 */
function makeHarness(opts: { petSide?: 'friendly' | 'hostile' | null; currentUnit?: string } = {}): Harness {
  const foe = makeEnemy();
  const pet = makeEnemy({ id: PET_ID, name: '小鬼·阿呆', hp: 60, maxHp: 60, dataId: '', icon: 'game-icons:imp' });
  const unit = makePartyUnit();
  const remotePetUnit = {
    enemyId: PET_ID,
    peerId: 'p1',
    avatarEnemyId: PARTY_ID,
    petId: 'imp',
    owner: 'hunter',
    instance: {},
    attackBonus: 0,
    damageType: 'physical',
    petDamageMultiplier: 0,
    side: opts.petSide ?? 'friendly'
  } as unknown as CombatRemotePetUnit;
  const state = {
    state: ref('fighting'),
    enemies: ref([foe, pet]),
    outcomeEnemies: ref([foe]),
    remotePetUnits: ref<CombatRemotePetUnit[]>(opts.petSide ? [remotePetUnit] : []),
    enemyEffects: ref<Record<string, any>>({}),
    effectRegistry: {
      get: vi.fn(() => undefined),
      reduceMultiplier: vi.fn(() => 1),
      reduceSum: vi.fn(() => 0)
    },
    findPartyUnit: vi.fn((id: string) => (id === PARTY_ID ? unit : undefined)),
    initiativeOrder: ref([PARTY_ID, 'e1']),
    currentInitiativeIndex: ref(opts.currentUnit === undefined ? 0 : 1),
    getPositionDamageMultiplier: vi.fn(() => 1)
  };
  const log = {
    addCombatLog: vi.fn(),
    createEnemyEffectContext: vi.fn((enemy: EnemyInstance) => ({
      ownerId: enemy.id,
      ownerType: 'enemy',
      baseStats: {
        physicalAttack: enemy.physicalAttack ?? 0,
        physicalDefense: enemy.physicalDefense ?? 0,
        magicAttack: enemy.magicAttack ?? 0,
        magicDefense: enemy.magicDefense ?? 0,
        speed: enemy.stats?.dex ?? 0
      },
      currentHp: enemy.hp,
      maxHp: enemy.maxHp
    }))
  };
  const ctx = {
    character: { hp: 200, name: '房主' },
    enemy: { takeDamage: vi.fn(() => false) },
    skill: {
      getSkill: vi.fn((id: string) =>
        id === 'fireball'
          ? ({ id: 'fireball', name: '火球术', type: 'magic_damage', mpCost: 20 } as never)
          : null
      )
    }
  };
  const boss = {
    applyBossDefenseMechanics: vi.fn((_target: EnemyInstance, damage: number) => ({ damage })),
    applyBossCounterMechanics: vi.fn(),
    checkBossRevive: vi.fn()
  };
  const endCombat = vi.fn();
  const advance = vi.fn();
  const runner = useRemotePartyAction(
    state,
    log,
    ctx as unknown as ICombatContext,
    boss,
    endCombat,
    advance
  );
  return {
    state,
    unit,
    log,
    ctx,
    boss,
    endCombat,
    advance,
    runner,
    messages: () => log.addCombatLog.mock.calls.map(call => call[0].message as string)
  };
}

beforeEach(() => {
  vi.mocked(resolveCombatOutcome).mockReset();
  vi.mocked(resolveCombatOutcome).mockReturnValue(null);
  vi.mocked(rollDodge).mockReset();
  vi.mocked(rollDodge).mockReturnValue(false);
  vi.mocked(rollCritical).mockReset();
  vi.mocked(rollCritical).mockReturnValue(false);
});

describe('useRemotePartyAction 友伤守卫：协作宠物不可被队友自己打', () => {
  it('普攻指向友方宠：拒绝且回合保留（不推进、不承伤、不收场）', () => {
    const h = makeHarness({ petSide: 'friendly' });

    const result = h.runner.applyRemotePartyAction(PARTY_ID, { kind: 'attack', targetId: PET_ID });

    expect(result.success).toBe(false);
    expect(result.message).toBe('不能攻击友方宠物');
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.ctx.enemy.takeDamage).not.toHaveBeenCalled();
    expect(h.endCombat).not.toHaveBeenCalled();
    expect(h.messages()).toEqual([]);
  });

  it('技能指向友方宠：拒绝且不扣法力', () => {
    const h = makeHarness({ petSide: 'friendly' });

    const result = h.runner.applyRemotePartyAction(PARTY_ID, {
      kind: 'skill',
      skillId: 'fireball',
      targetId: PET_ID
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe('不能攻击友方宠物');
    expect(h.unit.mana).toBe(50);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('守卫按 side 精确匹配：对战（hostile）宠物不在拦截面内，照常可打', () => {
    const h = makeHarness({ petSide: 'hostile' });

    const result = h.runner.applyRemotePartyAction(PARTY_ID, { kind: 'attack', targetId: PET_ID });

    expect(result.success).toBe(true);
    expect(h.ctx.enemy.takeDamage).toHaveBeenCalledWith(PET_ID, expect.any(Number));
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('打真敌人照常成立并推进回合（守卫不放水）', () => {
    const h = makeHarness({ petSide: 'friendly' });

    const result = h.runner.applyRemotePartyAction(PARTY_ID, { kind: 'attack', targetId: 'e1' });

    expect(result.success).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('目标已死仍按原口径拒绝（守卫排在存活校验之后，文案不串台）', () => {
    const h = makeHarness({ petSide: 'friendly' });
    h.state.enemies.value[1].hp = 0;

    const result = h.runner.applyRemotePartyAction(PARTY_ID, { kind: 'attack', targetId: PET_ID });

    expect(result.message).toBe('目标不存在或已被击败');
  });
});

describe('useRemotePartyAction.finishUnitTurn：召唤成立的回合收口', () => {
  it('回合归属正确：判胜负 + 推进，且不留「没有采取行动」日志', () => {
    const h = makeHarness();

    const result = h.runner.finishUnitTurn(PARTY_ID);

    expect(result.success).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.messages()).toEqual([]);
  });

  it('回合不归属时拒绝且不推进（先攻序是归属的唯一权威）', () => {
    const h = makeHarness({ currentUnit: 'other' });

    const result = h.runner.finishUnitTurn(PARTY_ID);

    expect(result.success).toBe(false);
    expect(result.message).toBe('现在不是该队友的行动回合');
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('队友单位不存在时拒绝', () => {
    const h = makeHarness();

    const result = h.runner.finishUnitTurn('party:none');

    expect(result.success).toBe(false);
    expect(result.message).toBe('队友单位不存在');
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('胜负已分时交给 endCombat 收场，不再推进回合', () => {
    const h = makeHarness();
    vi.mocked(resolveCombatOutcome).mockReturnValue({ result: 'victory' } as never);

    const result = h.runner.finishUnitTurn(PARTY_ID);

    expect(result.success).toBe(true);
    expect(h.endCombat).toHaveBeenCalledTimes(1);
    expect(h.advance).not.toHaveBeenCalled();
  });
});
