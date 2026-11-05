/**
 * 战斗模块服务层（纯函数）
 * 
 * 提供战斗相关的纯计算函数，不持有任何状态，不产生任何副作用。
 * 所有状态管理和副作用（持久化、事件通知）由 Store 层负责。
 */
import type { EnemyInstance } from '../enemy/types';
import type { DamageType } from './effects/types';
import { generateId } from '@/utils/db-helpers';
import { defaultRng, type Rng } from '@/utils/rng';
import { FLEE_BASE_CHANCE, FLEE_DEX_COEFFICIENT, BACK_ROW_DAMAGE_REDUCTION_PERCENT } from '@/config/combat';

/**
 * 暴击判定
 * @param critChance - 暴击几率（0~1 之间的小数，如 0.05 表示 5%）
 * @param rng - 随机数生成器，默认 `defaultRng`。传入确定性 RNG 可复现战斗
 * @returns 是否暴击
 */
export function rollCritical(critChance: number, rng: Rng = defaultRng): boolean {
  return rng.bool(critChance);
}

/**
 * 闪避判定
 * @param dodgeChance - 闪避几率（0~1 之间的小数，如 0.03 表示 3%）
 * @param rng - 随机数生成器，默认 `defaultRng`
 * @returns 是否闪避
 */
export function rollDodge(dodgeChance: number, rng: Rng = defaultRng): boolean {
  return rng.bool(dodgeChance);
}

/**
 * 计算逃跑成功率
 * @param dex - 敏捷值
 * @returns 逃跑成功率（0~1 之间的小数）
 */
export function calculateFleeChance(dex: number): number {
  // P8-005 修复：钳制到 [0,1]，防止 debuff 导致 dex 为负时逃跑概率为负
  return Math.max(0, Math.min(1, FLEE_BASE_CHANCE + dex * FLEE_DEX_COEFFICIENT));
}

/**
 * 逃跑成功判定
 * @param fleeChance - 逃跑成功率（0~1 之间的小数）
 * @param rng - 随机数生成器，默认 `defaultRng`
 * @returns 是否逃跑成功
 */
export function rollFleeSuccess(fleeChance: number, rng: Rng = defaultRng): boolean {
  return rng.bool(fleeChance);
}

/**
 * 生成战斗 ID
 * @returns 战斗 ID 字符串
 */
export function generateCombatId(): string {
  return generateId('combat');
}

/**
 * 生成战斗日志 ID
 * @returns 战斗日志 ID 字符串
 */
export function generateBattleLogId(): string {
  return generateId('log');
}

/**
 * 判断是否为 Boss 战
 * @param enemy - 敌人实例
 * @returns 是否为 Boss 战
 */
export function isBossCombat(enemy: EnemyInstance): boolean {
  return Boolean(enemy.isBoss);
}

/**
 * 站位减伤倍率（P17-022）
 *
 * 3×2 前后排网格此前仅 UI 消费（布阵纯展示）。站位规则：
 * - 前排阻挡：后排目标在前排仍有存活敌人时，受到的物理伤害按
 *   `BACK_ROW_DAMAGE_REDUCTION_PERCENT` 衰减
 * - 魔法伤害可越过前排，不受阻挡衰减
 * - 目标在前排、前排全灭或无站位数据时倍率为 1
 *
 * 仅作用于指向性攻击（普攻/技能/物品/宠物攻击）；持续伤害与反伤
 * 为非指向性伤害，不受站位影响。
 *
 * @param targetRow - 目标所在排（undefined 表示无站位数据）
 * @param hasFrontRowBlocker - 目标同侧前排是否有存活敌人
 * @param damageType - 伤害类型
 * @returns 伤害倍率（1 或小于 1）
 */
export function computePositionDamageMultiplier(
  targetRow: 'front' | 'back' | undefined,
  hasFrontRowBlocker: boolean,
  damageType: DamageType
): number {
  if (targetRow !== 'back' || !hasFrontRowBlocker) return 1;
  if (damageType !== 'physical') return 1;
  return 1 - BACK_ROW_DAMAGE_REDUCTION_PERCENT / 100;
}
