/**
 * @fileoverview Buff/Debuff 效果系统 — 类型定义
 * @description 效果类型、效果实例、效果容器、效果上下文等核心数据结构
 */

// P3-164：EffectType 拆分到独立文件，供 skill 等外部模块引用以消除循环依赖
export type { EffectType } from './effect-type';
import type { EffectType } from './effect-type';

/** 叠加策略 */
export type StackStrategy = 'replace' | 'max' | 'additive' | 'independent';

/** 单个效果实例 */
export interface Effect {
  id: string;
  type: EffectType;
  /** 剩余持续回合数 */
  remainingTurns: number;
  /** 效果数值（伤害/护盾量/百分比值） */
  value: number;
  /** 来源类型（P17-024：'player' 为玩家自身动作，如防御姿态） */
  source: 'skill' | 'item' | 'enemy' | 'passive' | 'player';
  /** 来源名称 */
  sourceName: string;
  /**
   * 叠加策略。缺省时非消耗型取 'max'，消耗型（护盾，见 container.ts 的
   * CONSUMABLE_EFFECT_TYPES）取 'replace' —— P20-010：护盾的 value 是「剩余吸收量」，
   * 'max' 会把已吸收量回补，故新盾整体接管 value/remainingTurns。
   */
  stackStrategy?: StackStrategy;
  /** P3-180：最大叠加层数（仅对 additive/independent 策略生效，默认 5） */
  maxStacks?: number;
}

/** 效果容器（每个单位可拥有多个效果） */
export interface EffectContainer {
  effects: Effect[];
}

/** 效果上下文 — 提供给 Handler 的效果持有者信息 */
export interface EffectContext {
  /** 效果持有者 ID */
  ownerId: string;
  /** 持有者类型（P0-1：新增 'pet'，宠物为独立战斗单位） */
  ownerType: 'player' | 'enemy' | 'pet';
  /** 持有者基础属性 */
  baseStats: {
    physicalAttack: number;
    physicalDefense: number;
    magicAttack: number;
    magicDefense: number;
    speed: number;
  };
  /** 当前生命值 */
  currentHp: number;
  /** 最大生命值 */
  maxHp: number;
}

/**
 * P15-016 修复：效果添加的实际生效结果
 *
 * 全库此前无 stackStrategy/maxStacks 配置，addEffect 仅返回 boolean（是否 push），
 * 调用方无法区分"真正新增""与已有同类合并刷新""被更弱的同类效果吞掉"，
 * 导致护盾等效果"弱盾被吞仍提示成功"。此处携带实际生效信息供调用方据实反馈。
 *
 * - `added`     未找到同类效果，作为新条目加入容器
 * - `replaced`  replace 策略：移除同类旧效果后加入新条目
 * - `refreshed` max 策略：与同类已有效果合并（value/duration 取大），未新增条目
 * - `ignored`   additive/independent 已达 maxStacks：仅刷新最早条目，未新增条目
 */
export type EffectApplyOutcome = 'added' | 'replaced' | 'refreshed' | 'ignored';

/** addEffectToContainer 的返回值（P15-016） */
export interface EffectApplyResult {
  /** 是否作为新条目实际写入容器（true 时才应对"新条目"施加 onApply 副作用） */
  applied: boolean;
  /** 实际生效类型，供调用方区分新增/合并/被吞 */
  outcome: EffectApplyOutcome;
}

/** 效果每回合推进的返回值 */
export interface TickResult {
  /** 持续伤害量 */
  dotDamage: number;
  /** 持续生命恢复量 */
  regenAmount: number;
}

/** 伤害计算管线的输出 */
export interface DamagePipelineResult {
  /** 攻击方预期伤害 */
  expectedDamage: number;
  /** 进入护盾结算的伤害（防御方容器修正 + 形态 / 被动 / 站位减伤之后，P21-004） */
  actualDamage: number;
  /** 护盾吸收量（恒满足 absorbed + finalDamage === actualDamage） */
  absorbed: number;
  /** 最终扣血量 */
  finalDamage: number;
}

/** 伤害类型 */
export type DamageType = 'physical' | 'magical';
