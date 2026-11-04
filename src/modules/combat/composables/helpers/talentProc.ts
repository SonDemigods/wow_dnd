/**
 * @fileoverview 天赋触发效果（proc）判定与施加 helper（T1-3）
 * @description 命中/暴击/受击后按概率触发天赋 proc 效果（如"命中时 15% 概率施加灼烧"）。
 *              封装概率判定 + 效果施加，供 usePlayerAction / usePlayerSkill / useEnemyAction 复用。
 *              时机判定（何时算命中/暴击/受击）由调用方负责，本模块只做纯触发逻辑。
 * @module combat/composables/helpers
 */
import type { Effect, EffectContainer, EffectContext } from '../../effects/types';
import type { EffectHandlerRegistry } from '../../effects/handler';
import { applyEffect } from '../../effects/pipeline';
import { generateEffectId } from '../../effects/container';
import type { ProcEffect } from '@/modules/character/talents/types';
import { defaultRng, type Rng } from '@/utils/rng';

/**
 * proc 施加目标容器对
 *
 * self 为效果持有者本人（玩家），enemy 为对应的敌人侧
 *（攻击场景为目标敌人，受击场景为攻击者）。
 */
export interface ProcContainers {
  self: { container: EffectContainer; ctx: EffectContext };
  enemy: { container: EffectContainer; ctx: EffectContext };
}

/**
 * 按触发时机判定并施加天赋 proc 效果
 *
 * 对 procs 中 trigger 命中的条目逐一进行概率判定（chance 钳制 0~1），
 * 判定通过则对 proc.target 指定的一侧施加 combat/effects 效果
 *（source 标记为 'passive'，sourceName 为"天赋触发"）。
 *
 * @param registry - 效果处理器注册表（用于 onApply 回调）
 * @param procs - 天赋聚合的触发效果列表
 * @param trigger - 本次结算的触发时机
 * @param containers - 玩家侧与敌人侧的效果容器与上下文
 * @param rng - 可选 RNG 注入（测试用），默认 defaultRng
 * @returns 本次实际触发的 proc 列表（供调用方写战斗日志）
 */
export function triggerTalentProcs(
  registry: EffectHandlerRegistry,
  procs: ReadonlyArray<ProcEffect>,
  trigger: ProcEffect['trigger'],
  containers: ProcContainers,
  rng: Rng = defaultRng
): ProcEffect[] {
  const triggered: ProcEffect[] = [];
  for (const proc of procs) {
    if (proc.trigger !== trigger) continue;
    const chance = Math.max(0, Math.min(1, proc.chance));
    if (chance <= 0 || !rng.bool(chance)) continue;

    const dest = proc.target === 'enemy' ? containers.enemy : containers.self;
    const effect: Effect = {
      id: generateEffectId(),
      type: proc.effectType,
      remainingTurns: proc.turns,
      value: proc.value,
      source: 'passive',
      sourceName: '天赋触发',
    };
    applyEffect(registry, dest.container, effect, dest.ctx);
    triggered.push(proc);
  }
  return triggered;
}
