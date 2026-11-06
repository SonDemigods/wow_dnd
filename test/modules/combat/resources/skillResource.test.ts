/**
 * @fileoverview skillResource 共享辅助函数单元测试（P18-004）
 *
 * 覆盖：
 *   - getEffectiveSkillCost：折后消耗的唯一计算口径（ceil 取整、减免越界钳制非负）
 *   - hasEnoughSkillResource / consumeSkillResourceBySystems：校验与扣除同口径下发折后消耗量
 *   - 未配专属资源 / 无匹配资源系统时的放行语义
 *
 * P18-004 教训：减免值此前只在「扣除」侧生效，「校验」侧按原价判定，
 * 结果断言无法暴露该分裂，故此处对下发给资源系统的**询价金额**直接断言。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  getEffectiveSkillCost,
  hasEnoughSkillResource,
  consumeSkillResourceBySystems,
} from '@/modules/combat/resources/skillResource';
import type { ResourceSystem } from '@/modules/combat/resources/types';

/** 仅构造被测函数实际访问的成员，其余成员以 never 断言占位 */
function makeSystem(overrides: { type?: string; hasEnough?: (n: number) => boolean; consume?: (n: number) => boolean } = {}) {
  return {
    type: 'rage',
    hasEnough: vi.fn(() => true),
    consume: vi.fn(() => true),
    ...overrides,
  } as unknown as ResourceSystem;
}

describe('getEffectiveSkillCost 折后消耗口径', () => {
  it('无减免时原样返回配置值', () => {
    // Arrange & Act & Assert
    expect(getEffectiveSkillCost(20)).toBe(20);
    expect(getEffectiveSkillCost(20, 0)).toBe(20);
  });

  it('按减免比例折减并向上取整', () => {
    // Arrange & Act & Assert：20 × (1-0.2) = 16；7 × (1-0.2) = 5.6 → 6
    expect(getEffectiveSkillCost(20, 0.2)).toBe(16);
    expect(getEffectiveSkillCost(7, 0.2)).toBe(6);
  });

  it('减免比例越界（≥1）时钳制为非负', () => {
    // Arrange & Act & Assert：配置异常也不得下发负消耗量（负值会让 consume 反向加资源）
    expect(getEffectiveSkillCost(20, 1)).toBe(0);
    expect(getEffectiveSkillCost(20, 1.5)).toBe(0);
  });

  it('消耗量为 0 时恒为 0', () => {
    expect(getEffectiveSkillCost(0, 0.5)).toBe(0);
  });
});

describe('hasEnoughSkillResource 专属资源校验', () => {
  it('技能未配 resourceType/resourceCost 时放行且不询价', () => {
    // Arrange
    const sys = makeSystem();

    // Act
    const ok = hasEnoughSkillResource([sys], { resourceType: 'rage' });

    // Assert
    expect(ok).toBe(true);
    expect(sys.hasEnough).not.toHaveBeenCalled();
  });

  it('传入减免时按折后消耗量询价', () => {
    // Arrange：当前怒气只够折后 16，不够原价 20
    const sys = makeSystem({ hasEnough: vi.fn((cost: number) => cost <= 16) });

    // Act
    const ok = hasEnoughSkillResource([sys], { resourceType: 'rage', resourceCost: 20 }, 0.2);

    // Assert
    expect(ok).toBe(true);
    expect(sys.hasEnough).toHaveBeenCalledWith(16);
  });

  it('省略减免时按原价询价（默认 0 语义不变）', () => {
    const sys = makeSystem();

    hasEnoughSkillResource([sys], { resourceType: 'rage', resourceCost: 20 });

    expect(sys.hasEnough).toHaveBeenCalledWith(20);
  });

  it('resourceType 无匹配系统时放行且不询价', () => {
    // Arrange
    const sys = makeSystem();

    // Act
    const ok = hasEnoughSkillResource([sys], { resourceType: 'energy', resourceCost: 20 }, 0.2);

    // Assert
    expect(ok).toBe(true);
    expect(sys.hasEnough).not.toHaveBeenCalled();
  });
});

describe('consumeSkillResourceBySystems 专属资源扣除', () => {
  it('校验与扣除下发同一折后消耗量（同口径）', () => {
    // Arrange
    const sys = makeSystem();
    const skill = { resourceType: 'rage', resourceCost: 20 };

    // Act
    const enough = hasEnoughSkillResource([sys], skill, 0.2);
    const consumed = consumeSkillResourceBySystems([sys], skill, 0.2);

    // Assert
    expect(enough).toBe(true);
    expect(consumed).toBe(true);
    expect(sys.hasEnough).toHaveBeenCalledWith(16);
    expect(sys.consume).toHaveBeenCalledWith(16);
  });

  it('技能未配专属资源时放行且不扣除', () => {
    // Arrange
    const sys = makeSystem();

    // Act
    const consumed = consumeSkillResourceBySystems([sys], { resourceType: 'rage' }, 0.2);

    // Assert
    expect(consumed).toBe(true);
    expect(sys.consume).not.toHaveBeenCalled();
  });
});
