/**
 * @fileoverview EffectContainer 操作函数
 * @description 效果的增删查改、ID 生成等纯函数操作
 */

import type { Effect, EffectContainer, EffectType, StackStrategy, EffectContext, EffectApplyResult } from './types';
import type { EffectHandlerRegistry } from './handler';
import { generateId } from '@/utils/db-helpers';

/** 生成唯一效果 ID（格式：effect_时间戳_随机串） */
export function generateEffectId(): string {
  return generateId('effect');
}

// P5-020 修复：兜底空上下文（调用方未传入真实 ctx 时使用，避免硬编码散落）
// 当前内置 handler 的 onRemove 均不读取 ctx，风险较低；新增依赖 ctx 的 handler 时应透传真实上下文
const FALLBACK_EFFECT_CONTEXT: EffectContext = {
  ownerId: '',
  ownerType: 'player',
  baseStats: { physicalAttack: 0, physicalDefense: 0, magicAttack: 0, magicDefense: 0, speed: 0 },
  currentHp: 0,
  maxHp: 0,
};

/**
 * P20-010：消耗型效果类型清单 —— value 会在结算中被运行时扣减的效果。
 *
 * 目前只有护盾：`handlers/shield.ts` 的 getDamageAbsorb 按剩余伤害扣减 effect.value，
 * 于是 effect.value 表示的是「剩余吸收量」而非「施加时的盾量」。
 */
const CONSUMABLE_EFFECT_TYPES: readonly EffectType[] = ['shield'];

/**
 * 为容器添加效果
 * 根据叠加策略处理与已有同类型效果的合并
 *
 * P4-004 修复：
 * - replace 策略：先调用旧 effect 的 onRemove 回调，再用 splice 原地移除（保持数组引用）
 * - additive/independent 达到 maxStacks 时：同样调用旧 effect 的 onRemove 后再替换
 *
 * P5-020 修复：新增可选 ctx 参数，供 onRemove 回调读取真实上下文；
 * 未传入时使用 FALLBACK_EFFECT_CONTEXT 兜底。
 *
 * P14-004 修复：返回布尔值表示效果是否实际被添加到容器中（max 合并/additive 溢出时返回 false），
 * 供调用方决定是否调用 onApply 回调，避免对未入容器的"幽灵效果"施加副作用。
 *
 * P15-016 修复：返回值升级为 EffectApplyResult，除 applied（是否新增条目）外，
 * 额外携带 outcome（added/replaced/refreshed/ignored），供施盾等调用方区分
 * "真正新增/同类合并/被更弱同类吞掉"并据实反馈。
 *
 * @param container - 效果容器
 * @param effect - 要添加的效果
 * @param registry - 效果处理器注册表（可选，用于调用 onRemove 回调）
 * @param ctx - 效果持有者上下文（可覆盖交互时语义受损的实测数据）
 * @returns 实际生效结果（applied=是否新增条目；outcome=生效类型）
 */
export function addEffectToContainer(
  container: EffectContainer,
  effect: Effect,
  registry?: EffectHandlerRegistry,
  ctx?: EffectContext,
): EffectApplyResult {
  // P20-010 修复：消耗型效果（value 被运行时扣减）不得沿用默认的 'max'——
  // 'max' 的「value 取大」会把已吸收掉的盾量重新补满，配合 remainingTurns 独立取 max，
  // 「重放同类盾」就等价于「回补已吸收量 + 续期」，可无限维持满额免伤且永不过期，
  // 与 P14-015「护盾是消耗性资源」的定性直接矛盾。
  // 故消耗型在未显式声明 stackStrategy 时按 'replace' 处理：新盾整体接管 value/remainingTurns
  // （二者绑定），已吸收量不补偿——要拿满额盾就得再花一次施法与冷却，这才构成真实取舍。
  // 非消耗型（attack_up / defense_up / speed_up 等）保持原 'max' 语义不变；
  // 显式声明 stackStrategy 的效果（配置与测试）一律以显式值优先，不受本修正影响。
  const strategy: StackStrategy = effect.stackStrategy
    ?? (CONSUMABLE_EFFECT_TYPES.includes(effect.type) ? 'replace' : 'max');
  const existing = container.effects.find(e => e.type === effect.type);
  const removeCtx = ctx ?? FALLBACK_EFFECT_CONTEXT;
  // P15-016：replace 策略命中同类旧效果并移除后置为 true，最终 push 的 outcome 记为 replaced
  let replaced = false;

  switch (strategy) {
    case 'replace':
      // P4-004：先调用旧 effect 的 onRemove 回调，再用 splice 原地移除（保持数组引用不变）
      if (existing) {
        if (registry) {
          const handler = registry.get(existing.type);
          handler?.onRemove?.(existing, removeCtx);
        }
        const idx = container.effects.indexOf(existing);
        if (idx !== -1) container.effects.splice(idx, 1);
        replaced = true;
      }
      break;
    case 'max':
      // P3-91 修复：max 策略语义说明
      /**
       * max 策略：新效果值和已有效果值取较大者。
       * 注意：此策略仅比较 value 字段，不处理 duration（取较大 duration）。
       * 即 value 和 remainingTurns 各自独立取 max，互不影响。
       */
      if (existing) {
        existing.remainingTurns = Math.max(existing.remainingTurns, effect.remainingTurns);
        existing.value = Math.max(existing.value, effect.value);
        // P14-014 修复：合并时更新 source/sourceName，保持日志/UI 归因正确
        existing.source = effect.source;
        existing.sourceName = effect.sourceName;
        return { applied: false, outcome: 'refreshed' };
      }
      break;
    case 'additive':
    case 'independent':
      // P3-180：限制叠加层数，防止 DOT/Buff 无限叠加导致内存泄漏与数值失控
      // 当同类型效果数量达到 maxStacks（默认 5）时，不再继续叠加。
      // 采用"刷新"语义：超出上限时更新最早效果为最新效果，
      // 避免无限 push 的同时保持持续刷新。
      // P6-005 说明：additive 与 independent 当前走同一分支，语义等价。
      // 若未来需要区分（independent 应每来源独立条目），在此拆分逻辑。
      // 刷新时保留旧 id 不变，避免外部引用断链（UI 定位/去重依赖 id 稳定性）。
      {
        const maxStacks = effect.maxStacks ?? 5;
        if (maxStacks > 0) {
          const sameType = container.effects.filter(e => e.type === effect.type);
          if (sameType.length >= maxStacks) {
            // P4-004：刷新最早效果前，先调用其 onRemove 回调
            const oldest = sameType[0];
            if (registry) {
              const handler = registry.get(oldest.type);
              handler?.onRemove?.(oldest, removeCtx);
            }
            oldest.remainingTurns = effect.remainingTurns;
            oldest.value = effect.value;
            oldest.source = effect.source;
            oldest.sourceName = effect.sourceName;
            return { applied: false, outcome: 'ignored' };
          }
        }
      }
      break;
  }

  container.effects.push({ ...effect });
  return { applied: true, outcome: replaced ? 'replaced' : 'added' };
}

/**
 * 从容器中移除指定类型的效果
 *
 * P9-040 修复：新增可选 registry + ctx 参数，移除前调用 onRemove 回调，
 * 确保 stat_modifier 等效果的清理逻辑被执行。
 *
 * @returns 移除的效果数量
 */
export function removeEffectFromContainer(
  container: EffectContainer,
  type: EffectType,
  registry?: EffectHandlerRegistry,
  ctx?: EffectContext,
): number {
  const removeCtx = ctx ?? FALLBACK_EFFECT_CONTEXT;
  const count = container.effects.filter(e => e.type === type).length;
  // P4-004：使用 splice 原地移除，避免 filter 重建数组破坏外部引用
  for (let i = container.effects.length - 1; i >= 0; i--) {
    if (container.effects[i].type === type) {
      // P9-040：移除前调用 onRemove 回调
      if (registry) {
        const handler = registry.get(container.effects[i].type);
        handler?.onRemove?.(container.effects[i], removeCtx);
      }
      container.effects.splice(i, 1);
    }
  }
  return count;
}

/**
 * 检查容器中是否存在指定类型的效果
 */
export function hasEffect(container: EffectContainer, type: EffectType): boolean {
  return container.effects.some(e => e.type === type);
}

/**
 * 创建空效果容器
 */
export function createEmptyContainer(): EffectContainer {
  return { effects: [] };
}

/**
 * 清空效果容器
 *
 * P10-019 修复：新增可选 registry + ctx 参数，清空前逐个调用 onRemove 回调，
 * 确保 stat_modifier 等效果的清理逻辑被执行。
 * 未传入 registry 时仅清空数组（保持向后兼容）。
 *
 * @param container - 效果容器
 * @param registry - 效果处理器注册表（可选，用于调用 onRemove 回调）
 * @param ctx - 效果持有者上下文（可选，供 onRemove 回调读取真实上下文）
 */
export function clearContainer(container: EffectContainer, registry?: EffectHandlerRegistry, ctx?: EffectContext): void {
  const removeCtx = ctx ?? FALLBACK_EFFECT_CONTEXT;
  // P10-019：若传入了 registry，逐个调用 onRemove 回调后再清空
  if (registry) {
    for (const effect of container.effects) {
      const handler = registry.get(effect.type);
      handler?.onRemove?.(effect, removeCtx);
    }
  }
  // P14-012 修复：使用 splice 原地清空，保持数组引用不变（与 removeEffectFromContainer 策略一致）
  container.effects.splice(0, container.effects.length);
}
