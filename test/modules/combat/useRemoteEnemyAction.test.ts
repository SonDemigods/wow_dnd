/**
 * 远控敌方单位执行层（combat/useRemoteEnemyAction）单元测试
 *
 * 这是 N5 对战的引擎侧核心，重点锁四条行为：
 * 1. 轮到远控单位只发信号、**不推进回合**（否则对手还没动就跳到下一个顺位）；
 * 2. 四道门禁任一不过即失败且**不推进**（防迟到报文双算）；
 * 3. 意图成立后恰好推进一格，且技能伤害走**玩家侧同一公式**（不用敌方 AI 折算系数）；
 * 4. 法力只在行动真正成立时扣除（被拒不白扣蓝）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const emitMock = vi.fn();
vi.mock('@/modules/bus', () => ({
  eventBus: { emit: (...args: unknown[]) => emitMock(...args) },
  GameEvents: { NET_ENEMY_TURN: 'net_enemy_turn' }
}));

// 玩家侧技能伤害公式：打桩成固定值，用于证明本层没有改用敌方 AI 折算系数
const calculateSkillDamageMock = vi.fn(() => 77);
vi.mock('@/modules/skill', () => ({
  calculateSkillDamage: (...args: unknown[]) => calculateSkillDamageMock(...(args as []))
}));

import { useRemoteEnemyAction } from '@/modules/combat/composables/useRemoteEnemyAction';
import { resolveCombatOutcome } from '@/modules/combat/service';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { EnemyInstance } from '@/modules/enemy';

vi.mock('@/modules/combat/service', () => ({
  resolveCombatOutcome: vi.fn(() => null)
}));

const AVATAR_ID = 'net-avatar:p2';

function makeEnemy(over: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: AVATAR_ID,
    dataId: '',
    name: '对手·阿呆',
    icon: 'game-icons:duel',
    maxHp: 320,
    hp: 320,
    damage: [60, 60],
    xp: 0,
    gold: 0,
    dangerLevel: '普通',
    level: 12,
    stats: { str: 30, int: 8, agi: 14, vit: 22, wis: 6, cha: 5 },
    expReward: 0,
    goldReward: 0,
    drops: [],
    origin: 'native',
    skillPool: ['sk_hit', 'sk_heal', 'sk_buff'],
    ...over
  } as EnemyInstance;
}

interface Harness {
  state: any;
  log: any;
  ctx: any;
  enemy: any;
  endCombat: any;
  advance: any;
  removeDeadUnit: any;
  runner: ReturnType<typeof useRemoteEnemyAction>;
}

function makeHarness(opts: {
  enemy?: EnemyInstance;
  mana?: number;
  index?: number;
  order?: string[];
  available?: { id: string }[];
  skill?: unknown;
  castSuccess?: boolean;
  outcome?: string | null;
}): Harness {
  const enemyInstance = opts.enemy ?? makeEnemy();
  const unit = { enemyId: AVATAR_ID, peerId: 'p2', mana: opts.mana ?? 100, maxMana: 100 };
  const state = {
    state: ref('fighting'),
    enemies: ref([enemyInstance]),
    // N6：胜负判定集合（无客侧宠物时恒等 enemies；本套件的 resolveCombatOutcome 是 mock，
    // 集合内容不参与断言，仅要求判定点能取到该字段）
    outcomeEnemies: ref([enemyInstance]),
    initiativeOrder: ref(opts.order ?? ['player', AVATAR_ID]),
    currentInitiativeIndex: ref(opts.index ?? 1),
    isRemoteEnemyUnit: vi.fn((id: string) => id === AVATAR_ID),
    findRemoteEnemyUnit: vi.fn((id: string) => (id === AVATAR_ID ? unit : undefined)),
    spendRemoteEnemyMana: vi.fn((_id: string, cost: number) => {
      if (unit.mana < cost) return false;
      unit.mana -= cost;
      return true;
    })
  };
  const log = { addCombatLog: vi.fn() };
  const ctx = {
    character: { hp: 200 },
    enemy: {
      getEnemyById: vi.fn((id: string) => (id === enemyInstance.id ? enemyInstance : undefined)),
      getAvailableSkills: vi.fn(() => opts.available ?? [{ id: 'sk_hit' }]),
      useSkill: vi.fn(() => (opts.castSuccess === false ? { success: false } : { success: true, damage: 40 }))
    },
    skill: { getSkill: vi.fn(() => (opts.skill === undefined ? skillTemplate() : opts.skill)) }
  };
  const enemy = {
    enemyBasicAttack: vi.fn(() => ({ success: true, type: 'attack', message: '命中', damage: 88 })),
    enemyAttackWithSkill: vi.fn(() => ({ success: true, type: 'skill', message: '技能命中', damage: 77 })),
    applyEnemyDefend: vi.fn(() => ({ success: true, type: 'defend', message: '进入防御姿态' }))
  };
  const endCombat = vi.fn();
  const advance = vi.fn();
  const removeDeadUnit = vi.fn();
  vi.mocked(resolveCombatOutcome).mockReturnValue(opts.outcome as never);
  const runner = useRemoteEnemyAction(state, log, ctx as unknown as ICombatContext, enemy, endCombat, advance, removeDeadUnit);
  return { state, log, ctx, enemy, endCombat, advance, removeDeadUnit, runner };
}

function skillTemplate(over: Record<string, unknown> = {}) {
  return {
    id: 'sk_hit',
    name: '重击',
    type: 'physical_damage',
    targetType: 'single_enemy',
    mpCost: 20,
    ...over
  };
}

beforeEach(() => {
  emitMock.mockClear();
  calculateSkillDamageMock.mockClear();
  vi.mocked(resolveCombatOutcome).mockClear();
});

describe('runUnitTurn：只发信号不推进', () => {
  it('发出 NET_ENEMY_TURN 信号，不调用 advance、不产生任何伤害', () => {
    const h = makeHarness({});
    h.runner.runUnitTurn(AVATAR_ID);
    expect(emitMock).toHaveBeenCalledWith('net_enemy_turn', { unitId: AVATAR_ID });
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.enemy.enemyBasicAttack).not.toHaveBeenCalled();
    expect(h.log.addCombatLog).toHaveBeenCalledTimes(1);
  });

  it('顺位上的化身其实已死 → 清理空顺位而不是挂死对局', () => {
    const h = makeHarness({ enemy: makeEnemy({ hp: 0 }) });
    h.runner.runUnitTurn(AVATAR_ID);
    expect(h.removeDeadUnit).toHaveBeenCalledWith(AVATAR_ID);
    expect(emitMock).not.toHaveBeenCalled();
  });

  it('单位实体不存在同样走清理路径', () => {
    const h = makeHarness({});
    h.ctx.enemy.getEnemyById.mockReturnValue(undefined);
    h.runner.runUnitTurn(AVATAR_ID);
    expect(h.removeDeadUnit).toHaveBeenCalledWith(AVATAR_ID);
  });
});

describe('applyRemoteEnemyAction：四道门禁', () => {
  it('非战斗中 → 拒绝且不推进', () => {
    const h = makeHarness({});
    h.state.state.value = 'ended';
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(r.success).toBe(false);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('不是远控单位 → 拒绝', () => {
    const h = makeHarness({});
    const r = h.runner.applyRemoteEnemyAction('mob_skeleton', { kind: 'attack' });
    expect(r.success).toBe(false);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('实体不存在 → 拒绝', () => {
    const h = makeHarness({});
    h.ctx.enemy.getEnemyById.mockReturnValue(undefined);
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(r.success).toBe(false);
  });

  it('已阵亡 → 拒绝', () => {
    const h = makeHarness({ enemy: makeEnemy({ hp: 0 }) });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(r.success).toBe(false);
  });

  it('先攻序当前顺位不是它（迟到报文）→ 拒绝', () => {
    const h = makeHarness({ index: 0 });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(r.success).toBe(false);
    expect(h.enemy.enemyBasicAttack).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
  });
});

describe('普攻 / 防御 / 跳过', () => {
  it('普攻命中后恰好推进一格', () => {
    const h = makeHarness({});
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(r.success).toBe(true);
    expect(h.enemy.enemyBasicAttack).toHaveBeenCalledTimes(1);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('普攻未成立（引擎返回失败）→ 不推进', () => {
    const h = makeHarness({});
    h.enemy.enemyBasicAttack.mockReturnValue({ success: false, type: 'attack', message: '被闪避' });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(r.success).toBe(false);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('防御复用敌方 AI 同一个 applyEnemyDefend（不另写一份防御姿态）', () => {
    const h = makeHarness({});
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'defend' });
    expect(r.success).toBe(true);
    expect(h.enemy.applyEnemyDefend).toHaveBeenCalledTimes(1);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('跳过：播报后推进', () => {
    const h = makeHarness({});
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skip' });
    expect(r.success).toBe(true);
    expect(h.log.addCombatLog).toHaveBeenCalled();
    expect(h.advance).toHaveBeenCalledTimes(1);
  });
});

describe('技能意图', () => {
  it('未指定技能 / 不在技能池 / 未就绪 → 逐条拒绝', () => {
    const noId = makeHarness({});
    expect(noId.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill' }).success).toBe(false);

    const notInPool = makeHarness({});
    expect(
      notInPool.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_unknown' }).success
    ).toBe(false);

    const onCooldown = makeHarness({ available: [] });
    expect(
      onCooldown.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_hit' }).success
    ).toBe(false);
    expect(onCooldown.advance).not.toHaveBeenCalled();
  });

  it('非伤害型技能本轮拒绝（治疗与增益留下一轮）', () => {
    const h = makeHarness({ skill: skillTemplate({ id: 'sk_heal', type: 'heal' }) });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_heal' });
    expect(r.success).toBe(false);
    expect(h.ctx.enemy.useSkill).not.toHaveBeenCalled();
  });

  it('法力不足 → 拒绝且不扣蓝、不推进', () => {
    const h = makeHarness({ mana: 5 });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_hit' });
    expect(r.success).toBe(false);
    expect(h.state.spendRemoteEnemyMana).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('施法本身失败 → 不扣蓝、不推进', () => {
    const h = makeHarness({ castSuccess: false });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_hit' });
    expect(r.success).toBe(false);
    expect(h.state.spendRemoteEnemyMana).not.toHaveBeenCalled();
  });

  it('成功施法：伤害用玩家侧公式（calculateSkillDamage），成立后才扣蓝', () => {
    const h = makeHarness({});
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_hit' });
    expect(r.success).toBe(true);
    expect(calculateSkillDamageMock).toHaveBeenCalledTimes(1);
    expect(h.enemy.enemyAttackWithSkill).toHaveBeenCalledWith(
      77,
      { id: 'sk_hit', name: '重击', type: 'physical_damage', targetType: 'single_enemy' },
      expect.objectContaining({ id: AVATAR_ID })
    );
    expect(h.state.spendRemoteEnemyMana).toHaveBeenCalledWith(AVATAR_ID, 20);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('魔法伤害技能同样走该公式（伤害类型由被攻击方按技能类型判定）', () => {
    const h = makeHarness({ skill: skillTemplate({ type: 'magic_damage' }) });
    const r = h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'skill', skillId: 'sk_hit' });
    expect(r.success).toBe(true);
    expect(calculateSkillDamageMock).toHaveBeenCalledTimes(1);
  });
});

describe('回合收口', () => {
  it('分出胜负时结束战斗且不再推进（先攻序已被 cleanup 清空）', () => {
    const h = makeHarness({ outcome: 'victory' });
    h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(h.endCombat).toHaveBeenCalledWith('victory');
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('平局同样收口', () => {
    const h = makeHarness({ outcome: 'draw' });
    h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'defend' });
    expect(h.endCombat).toHaveBeenCalledWith('draw');
  });

  it('战斗已结束时 advance 不再被调用', () => {
    const h = makeHarness({});
    h.enemy.enemyBasicAttack.mockImplementation(() => {
      h.state.state.value = 'ended';
      return { success: true, type: 'attack', message: '命中', damage: 1 };
    });
    h.runner.applyRemoteEnemyAction(AVATAR_ID, { kind: 'attack' });
    expect(h.advance).not.toHaveBeenCalled();
  });
});

describe('超时代打与存活查询', () => {
  it('超时按防御代打并推进', () => {
    const h = makeHarness({});
    h.runner.defendForTimeout(AVATAR_ID);
    expect(h.enemy.applyEnemyDefend).toHaveBeenCalledTimes(1);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('不是当前顺位时不代打（避免双份行动）', () => {
    const h = makeHarness({ index: 0 });
    h.runner.defendForTimeout(AVATAR_ID);
    expect(h.enemy.applyEnemyDefend).not.toHaveBeenCalled();
  });

  it('非战斗中直接返回', () => {
    const h = makeHarness({});
    h.state.state.value = 'ended';
    h.runner.defendForTimeout(AVATAR_ID);
    expect(h.enemy.applyEnemyDefend).not.toHaveBeenCalled();
  });

  it('代打时化身已死 → 清理顺位', () => {
    const h = makeHarness({ enemy: makeEnemy({ hp: 0 }) });
    h.runner.defendForTimeout(AVATAR_ID);
    expect(h.removeDeadUnit).toHaveBeenCalledWith(AVATAR_ID);
  });

  it('isRemoteEnemyAlive 按实体血量回答', () => {
    const alive = makeHarness({});
    expect(alive.runner.isRemoteEnemyAlive(AVATAR_ID)).toBe(true);
    const dead = makeHarness({ enemy: makeEnemy({ hp: 0 }) });
    expect(dead.runner.isRemoteEnemyAlive(AVATAR_ID)).toBe(false);
    const missing = makeHarness({});
    missing.ctx.enemy.getEnemyById.mockReturnValue(undefined);
    expect(missing.runner.isRemoteEnemyAlive(AVATAR_ID)).toBe(false);
  });
});
