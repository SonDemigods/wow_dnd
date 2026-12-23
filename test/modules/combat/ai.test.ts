/**
 * @fileoverview 战斗 AI 策略单元测试
 * @description 覆盖：
 * 1. 4 种 AI 策略：AggressiveStrategy / DefensiveStrategy / BalancedStrategy / BossPhaseStrategy
 *    - 各 HP 百分比阈值下的决策分支
 *    - Math.random 概率边界（mock 确定性测试）
 *    - 无技能/只有治疗技能/只有攻击技能的回退行为
 *
 * P17-021：目标选择器（targetSelection.ts）为无调用点的死代码，已随其用例一并删除。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  AggressiveStrategy,
  DefensiveStrategy,
  BalancedStrategy,
  BossPhaseStrategy,
} from '@/modules/combat/ai/strategies';
import type { BattleContext } from '@/modules/combat/ai/types';
import type { EnemyInstance } from '@/modules/enemy/types';
import { createRngFromFn, type Rng } from '@/utils/rng';

// ============================================================
// 工厂函数
// ============================================================

/** 构造一个最小 EnemyInstance（策略中未使用其字段，可按需覆盖） */
function makeEnemy(overrides: Partial<EnemyInstance> = {}): EnemyInstance {
  return { id: 'enemy_1', ...overrides } as unknown as EnemyInstance;
}

function makeCtx(overrides: Partial<BattleContext> = {}): BattleContext {
  return {
    playerHp: 100,
    playerMaxHp: 100,
    enemyHp: 100,
    enemyMaxHp: 100,
    availableSkills: [],
    turnCount: 5,
    enemyHasBuff: false,
    playerHasDebuff: false,
    ...overrides,
  };
}

const attackSkill = { id: 'fireball', name: '火球术' };
const healSkill = { id: 'heal', name: '治疗术', isHeal: true };

// ============================================================
// AggressiveStrategy — 激进型
// ============================================================

describe('AggressiveStrategy 激进型', () => {
  const strategy = new AggressiveStrategy();
  const enemy = makeEnemy();

  it('name 为 "aggressive"', () => {
    expect(strategy.name).toBe('aggressive');
  });

  it('Math.random<0.5 时使用技能（有攻击技能）', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.3);
    const ctx = makeCtx({ availableSkills: [attackSkill] });
    const decision = strategy.decideAction(enemy, ctx);
    expect(decision.type).toBe('skill');
    expect((decision as { skillId: string }).skillId).toBe('fireball');
  });

  it('Math.random>=0.5 时普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    const ctx = makeCtx({ availableSkills: [attackSkill] });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('Math.random=0.5 边界（不小于 0.5）→ 普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const ctx = makeCtx({ availableSkills: [attackSkill] });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('Math.random=0.499 边界（小于 0.5）→ 技能', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.499);
    const ctx = makeCtx({ availableSkills: [attackSkill] });
    expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
  });

  it('无技能时始终普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({ availableSkills: [] });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('只有治疗技能时（过滤后无攻击技能）→ 普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({ availableSkills: [healSkill] });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('多个攻击技能时随机选择', () => {
    const skill1 = { id: 'fireball', name: '火球术' };
    const skill2 = { id: 'frostbolt', name: '寒冰箭' };
    // random=0.3 → 进入技能分支；floor(0.3*2)=0 → 选第一个
    vi.spyOn(Math, 'random').mockReturnValue(0.3);
    const ctx = makeCtx({ availableSkills: [skill1, skill2] });
    const decision = strategy.decideAction(enemy, ctx) as { type: 'skill'; skillId: string };
    expect(decision.skillId).toBe('fireball');
  });

  it('激进型不治疗（即使 HP 很低）', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({
      enemyHp: 10,
      enemyMaxHp: 100,
      availableSkills: [attackSkill, healSkill],
    });
    const decision = strategy.decideAction(enemy, ctx);
    // random<0.5 会选攻击技能（healSkill 被过滤），不会是 heal
    expect(decision.type).not.toBe('heal');
  });
});

// ============================================================
// DefensiveStrategy — 防御型
// ============================================================

describe('DefensiveStrategy 防御型', () => {
  const strategy = new DefensiveStrategy();
  const enemy = makeEnemy();

  it('name 为 "defensive"', () => {
    expect(strategy.name).toBe('defensive');
  });

  it('HP<40% 且有治疗技能 → 治疗', () => {
    const ctx = makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [healSkill],
    });
    const decision = strategy.decideAction(enemy, ctx);
    expect(decision.type).toBe('heal');
    expect((decision as { skillId: string }).skillId).toBe('heal');
  });

  it('HP=40% 边界（不小于 0.4）→ 不强制治疗', () => {
    // hpPercent = 40/100 = 0.4，不满足 < 0.4
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    const ctx = makeCtx({
      enemyHp: 40,
      enemyMaxHp: 100,
      availableSkills: [healSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('HP<40% 但无治疗技能 → 普通攻击或技能', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    const ctx = makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [attackSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('高血（>=60%）random<0.2 → 进入防御姿态 defend', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [attackSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('defend');
  });

  it('高血（>=60%）random>=0.2 且未命中防御/技能 → 普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.3);
    const ctx = makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [attackSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('高血（>=60%）无攻击技能但有治疗技能 → 不治疗，防御姿态', () => {
    // 高血量不治疗；无 buff/attack 时 random<0.2 命中 defend
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [healSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('defend');
  });

  it('HP<40% 有治疗技能时优先治疗（忽略 random）', () => {
    // 即使 random=0.99 也应治疗（HP 低优先）
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const ctx = makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [attackSkill, healSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('heal');
  });
});

// ============================================================
// BalancedStrategy — 均衡型
// ============================================================

describe('BalancedStrategy 均衡型', () => {
  const strategy = new BalancedStrategy();
  const enemy = makeEnemy();

  it('name 为 "balanced"', () => {
    expect(strategy.name).toBe('balanced');
  });

  it('HP<50% 且有治疗技能 且 random<0.6 → 治疗', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const ctx = makeCtx({
      enemyHp: 40,
      enemyMaxHp: 100,
      availableSkills: [healSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('heal');
  });

  it('HP<50% 有治疗技能 → 必定治疗（P14-018：不再受概率门控）', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.7);
    const ctx = makeCtx({
      enemyHp: 40,
      enemyMaxHp: 100,
      availableSkills: [healSkill, attackSkill],
    });
    // P14-018 修复：低血时治疗优先，不受概率门控
    expect(strategy.decideAction(enemy, ctx).type).toBe('heal');
  });

  it('HP>=50% 且有攻击技能 且 random<0.3 → 技能', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.2);
    const ctx = makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [attackSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
  });

  it('HP>=50% 且 random>=0.3 → 普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.4);
    const ctx = makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [attackSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });

  it('HP=50% 边界（不小于 0.5）→ 不进入治疗分支', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({
      enemyHp: 50,
      enemyMaxHp: 100,
      availableSkills: [healSkill, attackSkill],
    });
    // hpPercent=0.5 不满足 <0.5；random=0.1<0.3 → 技能
    expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
  });

  it('HP<50% 无治疗技能 → 进入技能判定', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.2);
    const ctx = makeCtx({
      enemyHp: 40,
      enemyMaxHp: 100,
      availableSkills: [attackSkill],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
  });

  it('无任何技能 → 普通攻击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const ctx = makeCtx({
      enemyHp: 40,
      enemyMaxHp: 100,
      availableSkills: [],
    });
    expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
  });
});

// ============================================================
// BossPhaseStrategy — Boss 阶段型
// ============================================================

describe('BossPhaseStrategy Boss 阶段型', () => {
  const strategy = new BossPhaseStrategy();
  const enemy = makeEnemy();

  it('name 为 "boss_phase"', () => {
    expect(strategy.name).toBe('boss_phase');
  });

  describe('狂暴阶段（HP<20%）', () => {
    it('有攻击技能时必用技能（忽略 random）', () => {
      // 即使 random=0.99 也必技能
      vi.spyOn(Math, 'random').mockReturnValue(0.99);
      const ctx = makeCtx({
        enemyHp: 10,
        enemyMaxHp: 100,
        availableSkills: [attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
    });

    it('无攻击技能时普通攻击', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.1);
      const ctx = makeCtx({
        enemyHp: 10,
        enemyMaxHp: 100,
        availableSkills: [healSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
    });

    it('HP=20% 边界（不小于 0.2）→ 不进入狂暴，进入半血分支', () => {
      // hpPercent=0.2 不满足 <0.2，进入半血分支（<0.5）
      // 半血分支：无治疗技能跳过治疗；random=0.9>=0.6 不技能 → basic_attack
      vi.spyOn(Math, 'random').mockReturnValue(0.9);
      const ctx = makeCtx({
        enemyHp: 20,
        enemyMaxHp: 100,
        availableSkills: [attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
    });

    it('狂暴阶段不治疗（即使有治疗技能）', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.1);
      const ctx = makeCtx({
        enemyHp: 10,
        enemyMaxHp: 100,
        availableSkills: [healSkill, attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).not.toBe('heal');
    });
  });

  describe('半血阶段（20%<=HP<50%）', () => {
    it('有治疗技能 且 random<0.2 → 治疗', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.1);
      const ctx = makeCtx({
        enemyHp: 30,
        enemyMaxHp: 100,
        availableSkills: [healSkill, attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('heal');
    });

    it('有攻击技能 且 random<0.6 → 技能（不治疗时）', () => {
      // 第一次 random=0.3（>=0.2 不治疗），第二次 random=0.3（<0.6 技能）
      // 但 vi.spyOn 只能 mock 一次返回值，需用 mockReturnValueOnce 链式
      vi.spyOn(Math, 'random')
        .mockReturnValueOnce(0.3) // 治疗判定：不治疗
        .mockReturnValueOnce(0.3); // 技能判定：技能
      const ctx = makeCtx({
        enemyHp: 30,
        enemyMaxHp: 100,
        availableSkills: [healSkill, attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
    });

    it('不治疗且不技能 → 普通攻击', () => {
      vi.spyOn(Math, 'random')
        .mockReturnValueOnce(0.3) // 不治疗
        .mockReturnValueOnce(0.7); // 不技能
      const ctx = makeCtx({
        enemyHp: 30,
        enemyMaxHp: 100,
        availableSkills: [healSkill, attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
    });

    it('HP=50% 边界（不小于 0.5）→ 不进入半血', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.4);
      const ctx = makeCtx({
        enemyHp: 50,
        enemyMaxHp: 100,
        availableSkills: [attackSkill],
      });
      // 进入正常分支：0.4>=0.3 不技能 → basic_attack
      expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
    });
  });

  describe('正常阶段（HP>=50%）', () => {
    it('有攻击技能 且 random<0.3 → 技能', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.2);
      const ctx = makeCtx({
        enemyHp: 80,
        enemyMaxHp: 100,
        availableSkills: [attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('skill');
    });

    it('random>=0.3 → 普通攻击', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.4);
      const ctx = makeCtx({
        enemyHp: 80,
        enemyMaxHp: 100,
        availableSkills: [attackSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
    });

    it('无攻击技能 → 普通攻击', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.1);
      const ctx = makeCtx({
        enemyHp: 80,
        enemyMaxHp: 100,
        availableSkills: [healSkill],
      });
      expect(strategy.decideAction(enemy, ctx).type).toBe('basic_attack');
    });
  });
});

// ============================================================
// P3-162 AI 决策扩展 — buff / defend
// ============================================================

/** 用预设随机数序列构造 Rng，实现确定性分支覆盖 */
function rngFromSequence(values: number[]): Rng {
  let i = 0;
  return createRngFromFn(() => (i < values.length ? values[i++] : 0));
}

const warCry = { id: 'war_cry', name: '战吼', isBuff: true };

describe('P3-162 AggressiveStrategy buff/defend', () => {
  const enemy = makeEnemy();

  it('开场回合（1-2）有 buff 技能且无已有增益 → 返回 buff', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.3]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      availableSkills: [attackSkill, warCry],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('war_cry');
  });

  it('已有增益（enemyHasBuff）→ 开场不 buff', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.8]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      enemyHasBuff: true,
      availableSkills: [attackSkill, warCry],
    }));
    expect(decision.type).not.toBe('buff');
  });

  it('玩家残血（<25%）→ 不 buff，攻击终结', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.8]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      playerHp: 20,
      playerMaxHp: 100,
      availableSkills: [attackSkill, warCry],
    }));
    expect(decision.type).not.toBe('buff');
    expect(decision.type).toBe('basic_attack');
  });

  it('常规阶段（非开场）有 buff 技能 → 低概率返回 buff', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.8, 0.05]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 5,
      availableSkills: [attackSkill, warCry],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('war_cry');
  });

  it('无 buff 技能时不返回 buff', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      availableSkills: [attackSkill],
    }));
    expect(decision.type).not.toBe('buff');
  });
});

describe('P3-162 DefensiveStrategy buff/defend', () => {
  const enemy = makeEnemy();

  it('高血（≥60%）有 buff 技能 → 返回 buff', () => {
    const strategy = new DefensiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [warCry],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('war_cry');
  });

  it('高血（≥60%）无 buff 技能 → 可返回 defend', () => {
    const strategy = new DefensiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      availableSkills: [],
    }));
    expect(decision.type).toBe('defend');
  });

  it('中血（40%~60%）→ 可返回 defend', () => {
    const strategy = new DefensiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 50,
      enemyMaxHp: 100,
      availableSkills: [],
    }));
    expect(decision.type).toBe('defend');
  });

  it('低血（<40%）有治疗技能 → 治疗保命', () => {
    const strategy = new DefensiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [healSkill],
    }));
    expect(decision.type).toBe('heal');
  });

  it('低血有多个治疗技能 → rng.pick 随机选择而非固定第一个（P15-032）', () => {
    // P15-032 修复：旧逻辑固定 healSkills[0]（注入随机值也不会选中非首个）；
    // 修复后走 rng.pick：注入 0.9 → 索引 floor(0.9×2)=1 → 选中第二个治疗技能
    const strategy = new DefensiveStrategy(rngFromSequence([0.9]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [healSkill, { id: 'heal_greater', name: '强效治疗', isHeal: true }],
    })) as { type: 'heal'; skillId: string };
    expect(decision.type).toBe('heal');
    expect(decision.skillId).toBe('heal_greater');
  });

  it('低血（<40%）无治疗技能 → 可返回 defend 苟活', () => {
    const strategy = new DefensiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [],
    }));
    expect(decision.type).toBe('defend');
  });
});

describe('P3-162 BalancedStrategy buff/defend', () => {
  const enemy = makeEnemy();

  it('高血（≥50%）有 buff 技能且非开场 → 可返回 buff', () => {
    const strategy = new BalancedStrategy(rngFromSequence([0.9, 0.05]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 5,
      availableSkills: [attackSkill, warCry],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('war_cry');
  });

  it('高血（≥50%）无技能 → 可返回 defend', () => {
    const strategy = new BalancedStrategy(rngFromSequence([0.05]));
    const decision = strategy.decideAction(enemy, makeCtx({
      availableSkills: [],
    }));
    expect(decision.type).toBe('defend');
  });

  it('玩家残血（<25%）→ 优先攻击补刀', () => {
    const strategy = new BalancedStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      playerHp: 20,
      playerMaxHp: 100,
      availableSkills: [attackSkill, warCry],
    }));
    expect(decision.type).toBe('skill');
    expect((decision as { skillId: string }).skillId).toBe('fireball');
  });

  it('低血（<50%）有治疗技能 → 治疗优先', () => {
    const strategy = new BalancedStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 30,
      enemyMaxHp: 100,
      availableSkills: [healSkill],
    }));
    expect(decision.type).toBe('heal');
  });

  /**
   * P19-026 回归：低血治疗不存在任何概率门控。
   * 旧配置 BALANCED_HEAL_CHANCE=0.6 自 P14-018 起零读路径（死配置，已删除），
   * 若有人重新接回门控，随机值 ≥0.6 的用例会失败。
   */
  it.each([0, 0.59, 0.6, 0.75, 0.99])(
    '低血（<50%）随机值为 %s 时仍必定治疗（P19-026：无治疗概率门控）',
    (value) => {
      const strategy = new BalancedStrategy(rngFromSequence([value]));
      const decision = strategy.decideAction(enemy, makeCtx({
        enemyHp: 10,
        enemyMaxHp: 100,
        availableSkills: [healSkill, attackSkill],
      }));
      expect(decision.type).toBe('heal');
    },
  );
});

describe('P3-162 BossPhaseStrategy buff', () => {
  const enemy = makeEnemy();

  it('正常阶段开场（回合 1-3）有 buff 技能 → 返回 buff', () => {
    const strategy = new BossPhaseStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      availableSkills: [attackSkill, warCry],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('war_cry');
  });

  it('半血阶段（<50%）有 buff 技能 → 可返回 buff', () => {
    const strategy = new BossPhaseStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 40,
      enemyMaxHp: 100,
      availableSkills: [attackSkill, warCry],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('war_cry');
  });

  it('狂暴阶段（<20%）→ 不 buff，全力技能攻击', () => {
    const strategy = new BossPhaseStrategy(rngFromSequence([0.0]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 10,
      enemyMaxHp: 100,
      availableSkills: [attackSkill, warCry],
    }));
    expect(decision.type).not.toBe('buff');
    expect(decision.type).toBe('skill');
  });

  it('已有增益（enemyHasBuff）→ 正常阶段不 buff', () => {
    const strategy = new BossPhaseStrategy(rngFromSequence([0.9]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      enemyHasBuff: true,
      availableSkills: [attackSkill, warCry],
    }));
    expect(decision.type).not.toBe('buff');
  });
});

describe('P3-162 BattleContext 扩展', () => {
  const enemy = makeEnemy();

  it('enemyHasBuff=true 时策略不返回 buff 决策', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.9]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      enemyHasBuff: true,
      availableSkills: [warCry],
    }));
    expect(decision.type).not.toBe('buff');
  });

  it('playerHasDebuff 不阻断攻击等正常决策', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.3]));
    const decision = strategy.decideAction(enemy, makeCtx({
      playerHasDebuff: true,
      availableSkills: [attackSkill],
    }));
    expect(['skill', 'basic_attack']).toContain(decision.type);
  });
});

// ============================================================
// P15-017 — debuff 类 buff 技能不受 enemyHasBuff 门控
// ============================================================

/** P15-017：施加给玩家的减益技能（isBuff + isDebuff），不应被"敌人已有增益"门控 */
const curse = { id: 'curse', name: '诅咒', isBuff: true, isDebuff: true };

describe('P15-017 debuff 不受 enemyHasBuff 门控', () => {
  const enemy = makeEnemy();

  it('Aggressive：enemyHasBuff=true 开场仍可决策 buff 施放减益', () => {
    const strategy = new AggressiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      enemyHasBuff: true,
      availableSkills: [attackSkill, curse],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('curse');
  });

  it('Defensive：enemyHasBuff=true 高血仍可决策 buff 施放减益', () => {
    const strategy = new DefensiveStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      enemyHp: 80,
      enemyMaxHp: 100,
      enemyHasBuff: true,
      availableSkills: [curse],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('curse');
  });

  it('Balanced：enemyHasBuff=true 常规回合仍可决策 buff 施放减益', () => {
    const strategy = new BalancedStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 5,
      enemyHasBuff: true,
      availableSkills: [curse],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('curse');
  });

  it('BossPhase：enemyHasBuff=true 正常阶段开场仍可决策 buff 施放减益', () => {
    const strategy = new BossPhaseStrategy(rngFromSequence([0.1]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      enemyHasBuff: true,
      availableSkills: [attackSkill, curse],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('curse');
  });

  it('对照：warCry（无 isDebuff 的自身增益）在 enemyHasBuff=true 时仍被过滤', () => {
    // buffSkills 过滤后仅剩 curse（warCry 被门控剔除），开场命中概率必选 curse
    const strategy = new AggressiveStrategy(rngFromSequence([0.1, 0.9]));
    const decision = strategy.decideAction(enemy, makeCtx({
      turnCount: 1,
      enemyHasBuff: true,
      availableSkills: [warCry, curse],
    })) as { type: 'buff'; skillId: string };
    expect(decision.type).toBe('buff');
    expect(decision.skillId).toBe('curse');
  });
});
