/**
 * @fileoverview 天赋触发效果（proc）helper 单元测试（T1-3）
 *
 * 覆盖 triggerTalentProcs：
 * 1. trigger 时机过滤（仅命中时机的 proc 参与判定）
 * 2. 概率判定（chance=1 必触发 / chance=0 必不触发，RNG 注入可控）
 * 3. 施加目标分流（target='enemy' 进敌人容器 / 'self' 进自身容器）
 * 4. 返回实际触发列表供调用方写日志
 *
 * 遵循 code_rule：纯逻辑测试，注入 Rng 控制判定，不依赖真实随机。
 */
import { describe, it, expect } from 'vitest';
import { triggerTalentProcs, type ProcContainers } from '@/modules/combat/composables/helpers/talentProc';
import { EffectHandlerRegistry } from '@/modules/combat/effects/handler';
import { createEmptyContainer } from '@/modules/combat/effects/container';
import type { EffectContext } from '@/modules/combat/effects/types';
import type { ProcEffect } from '@/modules/character/talents/types';
import type { Rng } from '@/utils/rng';

function makeCtx(ownerId: string, ownerType: 'player' | 'enemy'): EffectContext {
  return {
    ownerId,
    ownerType,
    baseStats: { physicalAttack: 10, physicalDefense: 5, magicAttack: 10, magicDefense: 5, speed: 10 },
    currentHp: 100,
    maxHp: 100,
  };
}

function makeContainers(): ProcContainers {
  return {
    self: { container: createEmptyContainer(), ctx: makeCtx('player', 'player') },
    enemy: { container: createEmptyContainer(), ctx: makeCtx('e1', 'enemy') },
  };
}

function makeProc(o: Partial<ProcEffect> = {}): ProcEffect {
  return {
    type: 'proc',
    trigger: 'on_hit',
    chance: 1,
    effectType: 'burn',
    value: 5,
    turns: 2,
    target: 'enemy',
    ...o,
  };
}

/** 注入固定结果的 RNG */
function fixedRng(result: boolean): Rng {
  return { bool: () => result, int: () => 0, pick: <T>(arr: readonly T[]): T => arr[0], shuffle: <T>(arr: readonly T[]): T[] => arr } as unknown as Rng;
}

describe('triggerTalentProcs - 天赋触发效果（T1-3）', () => {
  it('trigger 时机不匹配的 proc 不参与判定', () => {
    const containers = makeContainers();
    const procs = [makeProc({ trigger: 'on_crit' })];
    const triggered = triggerTalentProcs(new EffectHandlerRegistry(), procs, 'on_hit', containers, fixedRng(true));
    expect(triggered).toHaveLength(0);
    expect(containers.enemy.container.effects).toHaveLength(0);
  });

  it('chance=1 且 RNG 通过时触发，效果施加到 enemy 容器', () => {
    const containers = makeContainers();
    const procs = [makeProc({ target: 'enemy' })];
    const triggered = triggerTalentProcs(new EffectHandlerRegistry(), procs, 'on_hit', containers, fixedRng(true));
    expect(triggered).toHaveLength(1);
    expect(containers.enemy.container.effects).toHaveLength(1);
    expect(containers.enemy.container.effects[0]).toMatchObject({
      type: 'burn', value: 5, remainingTurns: 2, source: 'passive',
    });
    expect(containers.self.container.effects).toHaveLength(0);
  });

  it('chance=0 时即使 RNG 通过也不触发（钳制保护）', () => {
    const containers = makeContainers();
    const procs = [makeProc({ chance: 0 })];
    const triggered = triggerTalentProcs(new EffectHandlerRegistry(), procs, 'on_hit', containers, fixedRng(true));
    expect(triggered).toHaveLength(0);
    expect(containers.enemy.container.effects).toHaveLength(0);
  });

  it('RNG 判定失败时不触发', () => {
    const containers = makeContainers();
    const procs = [makeProc()];
    const triggered = triggerTalentProcs(new EffectHandlerRegistry(), procs, 'on_hit', containers, fixedRng(false));
    expect(triggered).toHaveLength(0);
    expect(containers.enemy.container.effects).toHaveLength(0);
  });

  it("target='self' 时效果施加到自身容器", () => {
    const containers = makeContainers();
    const procs = [makeProc({ target: 'self', effectType: 'shield', value: 20, turns: 3, trigger: 'on_damaged' })];
    const triggered = triggerTalentProcs(new EffectHandlerRegistry(), procs, 'on_damaged', containers, fixedRng(true));
    expect(triggered).toHaveLength(1);
    expect(containers.self.container.effects).toHaveLength(1);
    expect(containers.self.container.effects[0]).toMatchObject({ type: 'shield', value: 20, remainingTurns: 3 });
    expect(containers.enemy.container.effects).toHaveLength(0);
  });

  it('多个 proc 独立判定并逐个施加', () => {
    const containers = makeContainers();
    const procs = [
      makeProc({ chance: 1 }),
      makeProc({ chance: 1, effectType: 'poison', value: 3, turns: 1 }),
    ];
    const triggered = triggerTalentProcs(new EffectHandlerRegistry(), procs, 'on_hit', containers, fixedRng(true));
    expect(triggered).toHaveLength(2);
    expect(containers.enemy.container.effects).toHaveLength(2);
  });
});
