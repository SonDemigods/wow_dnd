/**
 * @fileoverview useCombatUiHelpers 战斗 UI 辅助单元测试（P18-004）
 *
 * 覆盖与「天赋资源消耗减免」口径相关的两个函数：
 *   - getSkillCostText：消耗文案按折后值展示，有减免时同时显示原价
 *   - canCastSkill：MP 阈值按折后值判定，专属资源判定委托 combatStore 并透传减免比例
 *
 * Mock 策略：
 *  - `@/modules/combat` 只保留 `getEffectiveSkillCost` 真实实现（避免为纯函数拉起整个战斗模块），
 *    `useCombatStore` 换成可控 mock；角色/天赋 store 同样以对象 mock。
 *  - 断言聚焦「UI 下发给权威判定的询价金额」，直接锁住口径，而非仅看布尔结果。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useCombatUiHelpers } from '@/composables/useCombatUiHelpers';
import type { Skill } from '@/modules/skill';

const storeMocks = vi.hoisted(() => ({
  combat: {
    canCastSkill: vi.fn(() => true),
    // P20-002：canCastSkill 新增形态门禁委托——本文件测资源消耗口径，与形态无关，恒放行
    // （形态门禁的自身用例在 test/modules/combat/store.test.ts P20-002 节）
    isSkillAllowedInForm: vi.fn(() => true),
  },
  character: { mana: 100 },
  talent: { effectSummary: { resourceCostReduction: 0 } },
}));

vi.mock('@/modules/combat', async () => {
  const actual = await vi.importActual<typeof import('@/modules/combat/resources/skillResource')>(
    '@/modules/combat/resources/skillResource'
  );
  return {
    getEffectiveSkillCost: actual.getEffectiveSkillCost,
    useCombatStore: () => storeMocks.combat,
  };
});
vi.mock('@/modules/character', () => ({ useCharacterStore: () => storeMocks.character }));
vi.mock('@/modules/character/talents', () => ({ useTalentStore: () => storeMocks.talent }));
vi.mock('@/composables/useSkillDisplay', () => ({
  useSkillDisplay: () => ({
    getSkillEffectBrief: vi.fn(() => ''),
    getTargetTypeName: vi.fn(() => ''),
  }),
}));

function makeSkill(o: Partial<Skill> = {}): Skill {
  return { id: 'sk1', name: '顺劈斩', mpCost: 0, ...o } as Skill;
}

describe('useCombatUiHelpers - 技能消耗口径（P18-004）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeMocks.combat.canCastSkill.mockReturnValue(true);
    storeMocks.combat.isSkillAllowedInForm.mockReturnValue(true);
    storeMocks.character.mana = 100;
    storeMocks.talent.effectSummary.resourceCostReduction = 0;
  });

  describe('getSkillCostText 消耗文案', () => {
    it('无减免时只显示配置值', () => {
      // Arrange
      const { getSkillCostText } = useCombatUiHelpers();

      // Act & Assert
      expect(getSkillCostText(makeSkill({ resourceType: 'rage', resourceCost: 20 }))).toBe('20 怒气');
      expect(getSkillCostText(makeSkill({ mpCost: 30 }))).toBe('30 MP');
    });

    it('有减免时显示「原价→折后」', () => {
      // Arrange
      storeMocks.talent.effectSummary.resourceCostReduction = 0.2;
      const { getSkillCostText } = useCombatUiHelpers();

      // Act & Assert
      expect(getSkillCostText(makeSkill({ resourceType: 'rage', resourceCost: 20 }))).toBe('20→16 怒气');
      expect(getSkillCostText(makeSkill({ mpCost: 30 }))).toBe('30→24 MP');
    });

    it('未知资源类型仍显示折后数值（不吞掉减免信息）', () => {
      // Arrange
      storeMocks.talent.effectSummary.resourceCostReduction = 0.5;
      const { getSkillCostText } = useCombatUiHelpers();

      // Act & Assert
      expect(getSkillCostText(makeSkill({ resourceType: 'unknown_res', resourceCost: 10 }))).toBe('10→5 ');
    });
  });

  describe('canCastSkill 置灰判定', () => {
    it('MP 按折后阈值判定：折后够用即放行', () => {
      // Arrange：原价 30、减免 20% → 折后 24，当前 MP 25
      storeMocks.talent.effectSummary.resourceCostReduction = 0.2;
      storeMocks.character.mana = 25;
      const { canCastSkill } = useCombatUiHelpers();

      // Act & Assert
      expect(canCastSkill(makeSkill({ mpCost: 30 }))).toBe(true);
    });

    it('MP 不足折后阈值时拦截且不再查专属资源', () => {
      // Arrange
      storeMocks.character.mana = 20;
      const { canCastSkill } = useCombatUiHelpers();

      // Act & Assert
      expect(canCastSkill(makeSkill({ mpCost: 30 }))).toBe(false);
      expect(storeMocks.combat.canCastSkill).not.toHaveBeenCalled();
    });

    it('专属资源判定委托 combatStore 并透传减免比例', () => {
      // Arrange
      storeMocks.talent.effectSummary.resourceCostReduction = 0.2;
      const skill = makeSkill({ resourceType: 'rage', resourceCost: 20 });
      const { canCastSkill } = useCombatUiHelpers();

      // Act
      expect(canCastSkill(skill)).toBe(true);

      // Assert：UI 不再内联一份按原价的资源查询
      expect(storeMocks.combat.canCastSkill).toHaveBeenCalledWith(skill, 0.2);
    });

    // P20-002：形态过滤在技能面板侧真实生效——当前形态不可用的技能即使资源充足也置灰
    it('形态门禁拒绝时置灰（资源判定通过但 isSkillAllowedInForm=false）', () => {
      storeMocks.combat.isSkillAllowedInForm.mockReturnValue(false);
      const skill = makeSkill({ mpCost: 10 });
      const { canCastSkill } = useCombatUiHelpers();

      expect(canCastSkill(skill)).toBe(false);
      expect(storeMocks.combat.isSkillAllowedInForm).toHaveBeenCalledWith(skill.id);
    });
  });
});

/**
 * P19-015：buff / debuff 分类改由 effects 层的单一来源驱动。
 * 原 UI 侧硬编码清单缺 thorn / taunt / defend_stance，与驱散侧语义相反。
 */
describe('useCombatUiHelpers - 效果分类（P19-015）', () => {
  it('thorn / defend_stance 判为增益，数值带 + 前缀', () => {
    const { isBuffEffect, isDebuffEffect, formatEffectValue } = useCombatUiHelpers();

    expect(isBuffEffect('thorn')).toBe(true);
    expect(isDebuffEffect('thorn')).toBe(false);
    expect(formatEffectValue('thorn', 8)).toBe('+8');
    expect(isBuffEffect('defend_stance')).toBe(true);
    expect(formatEffectValue('defend_stance', 3)).toBe('+3');
  });

  it('taunt 判为减益，数值带 − 前缀（挂在敌人容器上限制其目标选择）', () => {
    const { isBuffEffect, isDebuffEffect, formatEffectValue } = useCombatUiHelpers();

    expect(isDebuffEffect('taunt')).toBe(true);
    expect(isBuffEffect('taunt')).toBe(false);
    expect(formatEffectValue('taunt', 1)).toBe('-1');
  });

  it('既有增益 / 减益分类保持不变', () => {
    const { isBuffEffect, isDebuffEffect, formatEffectValue } = useCombatUiHelpers();

    expect(isBuffEffect('shield')).toBe(true);
    expect(formatEffectValue('attack_up', 10)).toBe('+10');
    expect(isDebuffEffect('poison')).toBe(true);
    expect(formatEffectValue('poison', 5)).toBe('-5');
  });

  it('分类与驱散侧同源（effects 层的 BUFF / DEBUFF 表）', async () => {
    const effects = await import('@/modules/combat/effects');
    const { isBuffEffect, isDebuffEffect } = useCombatUiHelpers();
    const allTypes = [...effects.BUFF_EFFECT_TYPES, ...effects.DEBUFF_EFFECT_TYPES];

    for (const type of allTypes) {
      expect(isBuffEffect(type)).toBe(effects.isBuffEffectType(type));
      expect(isDebuffEffect(type)).toBe(effects.isDebuffEffectType(type));
    }
  });
});
