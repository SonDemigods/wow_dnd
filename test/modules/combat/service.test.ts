/**
 * @fileoverview 战斗模块 service 核心纯函数单元测试
 *
 * 覆盖范围：
 * 1. rollCritical —— 暴击判定（随机数边界）
 * 2. rollDodge —— 闪避判定
 * 3. calculateFleeChance —— 逃跑成功率公式
 * 4. rollFleeSuccess —— 逃跑判定
 * 5. generateCombatId / generateBattleLogId —— ID 生成
 * 6. isBossCombat —— Boss 战判定
 * 7. computePositionDamageMultiplier —— 站位减伤倍率（P17-022）
 * 8. pickEnemySlot / countFreeEnemySlots —— 3×2 站位分配（P20-013）
 * 9. resolveCombatOutcome —— 胜负判定单源（P20-020）
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  rollCritical,
  rollDodge,
  calculateFleeChance,
  rollFleeSuccess,
  generateCombatId,
  generateBattleLogId,
  isBossCombat,
  computePositionDamageMultiplier,
  pickEnemySlot,
  countFreeEnemySlots,
  resolveCombatOutcome,
} from '@/modules/combat/service';
import type { EnemyInstance } from '@/modules/enemy/types';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rollCritical 暴击判定', () => {
  it('Math.random 返回值小于 critChance 时暴击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.04);
    expect(rollCritical(0.05)).toBe(true);
  });

  it('Math.random 返回值大于等于 critChance 时不暴击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.05);
    expect(rollCritical(0.05)).toBe(false);
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    expect(rollCritical(0.05)).toBe(false);
  });

  it('critChance=0 时永远不暴击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(rollCritical(0)).toBe(false);
  });

  it('critChance=1 时永远暴击', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    expect(rollCritical(1)).toBe(true);
  });
});

describe('rollDodge 闪避判定', () => {
  it('Math.random 返回值小于 dodgeChance 时闪避', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.02);
    expect(rollDodge(0.03)).toBe(true);
  });

  it('Math.random 返回值大于等于 dodgeChance 时不闪避', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    expect(rollDodge(0.03)).toBe(false);
  });

  it('dodgeChance=0 时永远不闪避', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(rollDodge(0)).toBe(false);
  });
});

describe('calculateFleeChance 逃跑成功率', () => {
  it('基础公式：0.5 + dex * 0.01', () => {
    expect(calculateFleeChance(0)).toBe(0.5);
    expect(calculateFleeChance(10)).toBe(0.6);
    expect(calculateFleeChance(50)).toBe(1.0);
  });

  it('敏捷越高逃跑成功率越高', () => {
    const low = calculateFleeChance(5);
    const high = calculateFleeChance(30);
    expect(high).toBeGreaterThan(low);
  });
});

describe('rollFleeSuccess 逃跑判定', () => {
  it('Math.random 小于成功率时逃跑成功', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.4);
    expect(rollFleeSuccess(0.5)).toBe(true);
  });

  it('Math.random 大于等于成功率时逃跑失败', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    expect(rollFleeSuccess(0.5)).toBe(false);
  });
});

describe('generateCombatId / generateBattleLogId ID 生成', () => {
  it('generateCombatId 以 combat_ 为前缀', () => {
    expect(generateCombatId().startsWith('combat_')).toBe(true);
  });

  it('generateBattleLogId 以 log_ 为前缀', () => {
    expect(generateBattleLogId().startsWith('log_')).toBe(true);
  });

  it('多次生成返回不同 ID', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 50; i++) {
      ids.add(generateCombatId());
    }
    expect(ids.size).toBe(50);
  });
});

describe('isBossCombat Boss 战判定', () => {
  it('enemy.isBoss=true 时返回 true', () => {
    const enemy = { isBoss: true } as EnemyInstance;
    expect(isBossCombat(enemy)).toBe(true);
  });

  it('enemy.isBoss=false 时返回 false', () => {
    const enemy = { isBoss: false } as EnemyInstance;
    expect(isBossCombat(enemy)).toBe(false);
  });

  it('enemy.isBoss 为 undefined 时返回 false（Boolean 兜底）', () => {
    const enemy = { isBoss: undefined } as EnemyInstance;
    expect(isBossCombat(enemy)).toBe(false);
  });

  it('enemy.isBoss 为 truthy 字符串时返回 true', () => {
    const enemy = { isBoss: 'yes' as unknown as boolean } as EnemyInstance;
    expect(isBossCombat(enemy)).toBe(true);
  });
});

describe('computePositionDamageMultiplier 站位减伤倍率（P17-022）', () => {
  it('后排目标被前排阻挡时物理伤害衰减 20%', () => {
    expect(computePositionDamageMultiplier('back', true, 'physical')).toBeCloseTo(0.8);
  });

  it('魔法伤害可越过前排，不衰减', () => {
    expect(computePositionDamageMultiplier('back', true, 'magical')).toBe(1);
  });

  it('前排目标不受阻挡衰减', () => {
    expect(computePositionDamageMultiplier('front', true, 'physical')).toBe(1);
  });

  it('前排全灭（无阻挡者）时后排不衰减', () => {
    expect(computePositionDamageMultiplier('back', false, 'physical')).toBe(1);
  });

  it('无站位数据时返回 1', () => {
    expect(computePositionDamageMultiplier(undefined, true, 'physical')).toBe(1);
  });
});

/**
 * P20-013：站位分配的单一职责入口
 *
 * 缺陷回顾：开战布阵（useInitiative）与 Boss 召唤（useBossMechanics）各写一份取位逻辑，
 * 满位行为相反——前者不写位置、后者回落到 {back, col:0} 与 Boss 同格，
 * 于是第 7 个单位起渲染重叠，并被误判为后排而白拿 20% 物理减伤。
 */
describe('pickEnemySlot / countFreeEnemySlots 站位分配（P20-013）', () => {
  it('空格时按优先排从左到右分配', () => {
    expect(pickEnemySlot([], ['front', 'back'])).toEqual({ row: 'front', col: 0 });
    expect(pickEnemySlot([], ['back', 'front'])).toEqual({ row: 'back', col: 0 });
  });

  it('优先排内继续找空位，不跨排抢占', () => {
    expect(pickEnemySlot([{ row: 'front', col: 0 }], ['front', 'back'])).toEqual({ row: 'front', col: 1 });
    expect(pickEnemySlot([{ row: 'back', col: 0 }], ['back', 'front'])).toEqual({ row: 'back', col: 1 });
  });

  it('优先排占满后溢出到另一排', () => {
    const frontFull = [{ row: 'front', col: 0 }, { row: 'front', col: 1 }, { row: 'front', col: 2 }];
    expect(pickEnemySlot(frontFull, ['front', 'back'])).toEqual({ row: 'back', col: 0 });
  });

  it('undefined 占位不计入占用（站位表按 id 索引，可能含缺失项）', () => {
    expect(pickEnemySlot([undefined, { row: 'front', col: 1 }], ['front', 'back'])).toEqual({ row: 'front', col: 0 });
  });

  it('网格满时返回 null —— 绝不回落到已占用的格子', () => {
    const allSlots: Array<{ row: 'front' | 'back'; col: number }> = [];
    for (const row of ['front', 'back'] as const) {
      for (let col = 0; col < 3; col++) allSlots.push({ row, col });
    }
    expect(pickEnemySlot(allSlots, ['front', 'back'])).toBeNull();
    expect(pickEnemySlot(allSlots, ['back', 'front'])).toBeNull();
  });

  it('重复记录同一格只算一次占用', () => {
    const duplicated = [{ row: 'back' as const, col: 0 }, { row: 'back' as const, col: 0 }];
    expect(pickEnemySlot(duplicated, ['back', 'front'])).toEqual({ row: 'back', col: 1 });
    expect(countFreeEnemySlots(duplicated)).toBe(5);
  });

  it('countFreeEnemySlots 与 pickEnemySlot 口径一致：满位为 0、空格为 6', () => {
    expect(countFreeEnemySlots([])).toBe(6);
    expect(countFreeEnemySlots([undefined])).toBe(6);
    const allSlots: Array<{ row: 'front' | 'back'; col: number }> = [];
    for (const row of ['front', 'back'] as const) {
      for (let col = 0; col < 3; col++) allSlots.push({ row, col });
    }
    expect(countFreeEnemySlots(allSlots)).toBe(0);
    expect(countFreeEnemySlots(allSlots.slice(0, 4))).toBe(2);
  });
});

/**
 * P20-020：胜负判定单源
 *
 * 缺陷回顾：同一语义在 7 处各写一遍且优先级相反 —— `startCombat` 起手是 victory 在前，
 * 回合内各路径是 defeat 在前；玩家行动链更是完全没有自身 HP 判定。
 * 收口为纯函数后，defeat 优先是唯一口径。
 */
describe('resolveCombatOutcome：胜负判定单源（P20-020）', () => {
  /** 只关心 hp，构造最小敌人实例 */
  const foe = (hp: number): EnemyInstance => ({ hp } as EnemyInstance);

  it('玩家存活且全场敌人倒下 → victory', () => {
    expect(resolveCombatOutcome([foe(0), foe(-3)], 50)).toBe('victory');
  });

  it('仍有存活敌人 → null（不判胜负）', () => {
    expect(resolveCombatOutcome([foe(0), foe(12)], 50)).toBeNull();
  });

  it('玩家倒下但敌人未清空 → defeat', () => {
    expect(resolveCombatOutcome([foe(30)], 0)).toBe('defeat');
  });

  it('同回合双灭 → defeat 优先（不发胜利奖励）', () => {
    expect(resolveCombatOutcome([foe(0)], 0)).toBe('defeat');
    expect(resolveCombatOutcome([foe(0), foe(0)], -5)).toBe('defeat');
  });

  it('空敌人集合不判 victory（every 恒真守卫）', () => {
    expect(resolveCombatOutcome([], 50)).toBeNull();
    // 空集合 + 玩家死亡仍判负
    expect(resolveCombatOutcome([], 0)).toBe('defeat');
  });

  it('hp 恰为 0 视为倒下（边界：<= 0 而非 < 0）', () => {
    expect(resolveCombatOutcome([foe(0)], 1)).toBe('victory');
    expect(resolveCombatOutcome([foe(1)], 0)).toBe('defeat');
  });
});
