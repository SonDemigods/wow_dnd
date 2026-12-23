/**
 * @fileoverview dodgeCalc 闪避率合成单元测试（P21-005 建单源、P21-059 接面板）
 *
 * P21-059 之前没有任何测试直接盯过 `resolvePlayerDodgeChance`（只在受击路径的集成用例里
 * 被间接覆盖），而本批把百分点版本导出给属性面板用，两侧必须钉在同一口径上，
 * 故补本文件：百分点 ↔ 概率的换算、词条计入、钳制边界、非有限值处理。
 */
import { describe, it, expect } from 'vitest';
import { resolvePlayerDodgeChance, resolvePlayerDodgeChancePoints } from '@/modules/combat/composables/helpers/dodgeCalc';
import { STAT_MOD_KEY } from '@/modules/combat/effects/statModifierKeys';
import type { Attributes } from '@/modules/character';

function makeAttrs(dodgeChance: number): Attributes {
  return { dodgeChance } as Attributes;
}

describe('resolvePlayerDodgeChancePoints 闪避率百分点合成（面板口径）', () => {
  it('无词条时等于面板基础值', () => {
    expect(resolvePlayerDodgeChancePoints(makeAttrs(12))).toBe(12);
    expect(resolvePlayerDodgeChancePoints(makeAttrs(12), [])).toBe(12);
  });

  it('dodge_chance 词条按 ×100 计入（盗贼 +10%、武僧 +12%、猎手低血 +15%）', () => {
    const mods = [
      { stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.1 },
      { stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.15 },
      // 非闪避词条不得混入
      { stat: STAT_MOD_KEY.CRIT_CHANCE, value: 0.05 },
    ];
    expect(resolvePlayerDodgeChancePoints(makeAttrs(12), mods)).toBeCloseTo(12 + 10 + 15, 10);
  });

  it('钳制 [0,100]：满溢与负向修正都不会把闪避变成越界值', () => {
    expect(resolvePlayerDodgeChancePoints(makeAttrs(95), [{ stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.2 }])).toBe(100);
    expect(resolvePlayerDodgeChancePoints(makeAttrs(5), [{ stat: STAT_MOD_KEY.DODGE_CHANCE, value: -0.2 }])).toBe(0);
  });

  it('基础值为非有限值时按 0 处理，词条照常计入', () => {
    expect(resolvePlayerDodgeChancePoints(makeAttrs(Number.NaN), [{ stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.1 }])).toBe(10);
  });
});

describe('百分点与判定概率两个出口同源（P21-059 面板不得对概率反算）', () => {
  it('resolvePlayerDodgeChance 恒等于百分点 ÷ 100（含词条与钳制两档）', () => {
    const cases: Array<[number, Array<{ stat: string; value: number }>]> = [
      [12, []],
      [12, [{ stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.1 }]],
      [23, [{ stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.15 }]],
      [95, [{ stat: STAT_MOD_KEY.DODGE_CHANCE, value: 0.2 }]],
    ];
    for (const [base, mods] of cases) {
      expect(resolvePlayerDodgeChance(makeAttrs(base), mods)).toBeCloseTo(resolvePlayerDodgeChancePoints(makeAttrs(base), mods) / 100, 12);
    }
  });

  it('整数百分点经「概率 → 百分点」反算会掉精度，面板因此必须走百分点出口', () => {
    // 29 / 100 = 0.29，而 0.29 × 100 = 28.999999999999996：向下取整会少一个百分点。
    // 百分点出口不经过除法，面板拿到的就是判定用的那个整数。
    const probability = resolvePlayerDodgeChance(makeAttrs(29));
    expect(Math.floor(probability * 100)).toBe(28);
    expect(resolvePlayerDodgeChancePoints(makeAttrs(29))).toBe(29);
    // 四舍五入可以把这类尾数捞回来——面板的显示取整因此统一用 Math.round
    expect(Math.round(probability * 100)).toBe(29);
  });
});
