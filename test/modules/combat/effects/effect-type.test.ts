/**
 * @fileoverview 效果分类表测试（P19-015）
 *
 * 验证 BUFF / DEBUFF 分类表作为「全库唯一 buff/debuff 分类来源」的完整性：
 * 驱散（usePlayerAction / usePetAction）、战斗弹窗（useCombatUiHelpers）、
 * 宠物状态条（PetHpBar）三处共用本表，任一条目漏归类都会让同一效果在不同入口语义相反。
 */
import { describe, expect, it } from 'vitest';
import {
  BUFF_EFFECT_TYPES,
  DEBUFF_EFFECT_TYPES,
  isBuffEffectType,
  isDebuffEffectType,
  isEffectType,
} from '@/modules/combat/effects';

/** EffectType 全集（与 src/modules/combat/effects/effect-type.ts 的类型定义逐值对齐） */
const ALL_EFFECT_TYPES = [
  'poison', 'burn', 'stun', 'freeze', 'silence', 'shield',
  'attack_up', 'attack_down', 'defense_up', 'defense_down',
  'speed_up', 'speed_down', 'regen', 'vulnerable', 'thorn', 'taunt', 'defend_stance',
] as const;

describe('效果分类表（P19-015）', () => {
  it('分类表覆盖全部 EffectType，无漏归类', () => {
    const uncovered = ALL_EFFECT_TYPES.filter(
      t => !isBuffEffectType(t) && !isDebuffEffectType(t)
    );
    expect(uncovered).toEqual([]);
  });

  it('增益表与减益表互不重叠', () => {
    const overlapped = ALL_EFFECT_TYPES.filter(t => isBuffEffectType(t) && isDebuffEffectType(t));
    expect(overlapped).toEqual([]);
  });

  it('分类表条目均为合法 EffectType（防拼写错误静默生效）', () => {
    for (const type of [...BUFF_EFFECT_TYPES, ...DEBUFF_EFFECT_TYPES]) {
      expect(isEffectType(type)).toBe(true);
    }
  });

  it('P19-015：thorn / defend_stance 归增益（原 UI 清单缺失，既不加 + 也不加 −）', () => {
    expect(isBuffEffectType('thorn')).toBe(true);
    expect(isBuffEffectType('defend_stance')).toBe(true);
    expect(isDebuffEffectType('thorn')).toBe(false);
    expect(isDebuffEffectType('defend_stance')).toBe(false);
  });

  it('P19-015：taunt 归减益（以 target: enemy 挂在敌人容器上，限制其目标选择）', () => {
    expect(isDebuffEffectType('taunt')).toBe(true);
    expect(isBuffEffectType('taunt')).toBe(false);
  });

  it('未知类型两表均不命中（UI 侧按中性展示）', () => {
    expect(isBuffEffectType('not_a_real_type')).toBe(false);
    expect(isDebuffEffectType('not_a_real_type')).toBe(false);
  });

  it('分类表为只读集合导出的同一实例（消费方不得各自维护清单）', () => {
    expect(BUFF_EFFECT_TYPES.has('shield')).toBe(true);
    expect(DEBUFF_EFFECT_TYPES.has('poison')).toBe(true);
    expect(BUFF_EFFECT_TYPES.size + DEBUFF_EFFECT_TYPES.size).toBe(ALL_EFFECT_TYPES.length);
  });
});
