/**
 * @fileoverview 天赋机制化分布回归测试（P17-012）
 *
 * 锚定"机制化重平衡"方向，防止天赋配置回退为纯数值堆叠：
 * 1. 数值型效果（stat_bonus/damage_multiplier/damage_reduction）占比不超过 73%
 *    （P17-012 改造后实测 72.4%，此前为 78.1%）
 * 2. 每棵职业树的 tier-1 层各含冷却缩减与资源减免机制效果（13 棵树 × 2 机制锚点）
 * 3. 效果类型全部合法（与 TalentEffectType 联合一致）
 */
import { describe, it, expect } from 'vitest';
import { CLASS_TALENT_TREES } from '@/data/config_class_talents';
import type { TalentEffect } from '@/modules/character/talents';

/** 数值堆叠型效果（审计口径：纯数值占比） */
const NUMERIC_EFFECT_TYPES = new Set(['stat_bonus', 'damage_multiplier', 'damage_reduction']);

/** 全部合法效果类型（与 TalentEffectType 联合一致） */
const VALID_EFFECT_TYPES = new Set([
  'stat_bonus', 'damage_multiplier', 'damage_reduction', 'stat_modifier',
  'resource_bonus', 'skill_enhance', 'healing_multiplier', 'unlock_pet',
  'cooldown_reduction', 'resource_cost_reduction', 'proc', 'active_unlock',
]);

function allEffects(): Array<{ treeId: string; talentId: string; tier: number; effect: TalentEffect }> {
  const out: Array<{ treeId: string; talentId: string; tier: number; effect: TalentEffect }> = [];
  for (const tree of CLASS_TALENT_TREES) {
    for (const talent of tree.talents) {
      for (const effect of talent.effects) {
        out.push({ treeId: tree.classId, talentId: talent.id, tier: talent.tier, effect });
      }
    }
  }
  return out;
}

describe('天赋机制化分布（P17-012）', () => {
  it('数值型效果占比 ≤ 73%（机制化重平衡不回退）', () => {
    const effects = allEffects();
    const numeric = effects.filter(e => NUMERIC_EFFECT_TYPES.has(e.effect.type));
    const share = numeric.length / effects.length;
    expect(
      share,
      `数值型占比 ${(share * 100).toFixed(1)}% 超标（${numeric.length}/${effects.length}）`
    ).toBeLessThanOrEqual(0.73);
  });

  it('每棵职业树 tier-1 各含冷却缩减与资源减免机制效果', () => {
    const violations: string[] = [];
    for (const tree of CLASS_TALENT_TREES) {
      const tier1Types = tree.talents
        .filter(t => t.tier === 1)
        .flatMap(t => t.effects.map(e => e.type));
      if (!tier1Types.includes('cooldown_reduction')) {
        violations.push(`${tree.classId}: tier-1 缺少 cooldown_reduction`);
      }
      if (!tier1Types.includes('resource_cost_reduction')) {
        violations.push(`${tree.classId}: tier-1 缺少 resource_cost_reduction`);
      }
    }
    expect(violations.join('\n')).toBe('');
  });

  it('效果类型全部合法，且冷却/减免数值在合理区间', () => {
    const violations: string[] = [];
    for (const { treeId, talentId, effect } of allEffects()) {
      if (!VALID_EFFECT_TYPES.has(effect.type)) {
        violations.push(`${treeId}/${talentId}: 非法效果类型 ${effect.type}`);
      }
      if (effect.type === 'cooldown_reduction' || effect.type === 'resource_cost_reduction') {
        const value = (effect as { valuePerRank: number }).valuePerRank;
        if (!(value > 0 && value <= 0.1)) {
          violations.push(`${treeId}/${talentId}: ${effect.type} 数值越界 ${value}`);
        }
      }
    }
    expect(violations.join('\n')).toBe('');
  });

  it('每棵树结构完整（6 层 × 3 列，18 个天赋）', () => {
    const violations: string[] = [];
    for (const tree of CLASS_TALENT_TREES) {
      if (tree.talents.length !== 18) {
        violations.push(`${tree.classId}: 天赋数 ${tree.talents.length} != 18`);
      }
    }
    expect(violations.join('\n')).toBe('');
  });
});
