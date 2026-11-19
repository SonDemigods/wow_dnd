/**
 * @fileoverview 猎人集中值资源系统
 * @description 集中值是猎人的核心资源，通过攻击和回合回复积累，消耗于射击和宠物指令技能。
 *              设计要点：
 *              - 战斗开始时以 70/100 起手（P21-050：原先起手即满值，
 *                导致被动「集中值掌控：战斗开始时获得 30 点集中值」被 `maxValue` 钳成 0，
 *                是个永远不生效的死配置，且与战士「怒气掌控」（起手 0）行为不一致）
 *              - 每回合开始回复 10 点
 *              - 攻击命中获取 5 点
 *              - 上限 100，整数型资源
 *              集中值消耗于瞄准射击、多重射击等强力技能。
 * @module combat/resources
 */
import { BaseResourceSystem } from './BaseResourceSystem';
import type { ResourceSource } from './types';

/** 每回合被动回复的集中值 */
const FOCUS_REGEN_PER_TURN = 10;

/**
 * 战斗开始时的起手集中值（P21-050）
 *
 * 留出 30 点缺口给被动「集中值掌控」（`hunter_focus_mastery`，`on_combat_start` 授予 30），
 * 使该被动全额落地后正好满集中值。改动此值时必须同步守住测试
 * 「起手缺口 ≥ 起手型资源被动的授予量」，否则又会退回静默无效的形态。
 */
export const FOCUS_INITIAL_VALUE = 70;

/** 集中值获取上限配置 */
const FOCUS_CAPS: Record<ResourceSource, number> = {
  attack: 5,
  damaged: 3,
  turn: FOCUS_REGEN_PER_TURN,
  skill: 5,
  kill: 10,
  // P2-43：被动技能触发的资源生成不截断，按配置值全额生成
  passive: Infinity,
};

export class FocusSystem extends BaseResourceSystem {
  readonly type = 'focus' as const;

  constructor(initialValue: number = FOCUS_INITIAL_VALUE) {
    super({ maxValue: 100, initialValue, isInteger: true });
  }

  generate(amount: number, source: ResourceSource): void {
    const cap = FOCUS_CAPS[source] ?? amount;
    const actual = Math.min(amount, cap);
    this.applyGeneration(actual);
  }

  onTurnStart(): void {
    this.generate(FOCUS_REGEN_PER_TURN, 'turn');
  }

  onAttack(): void {
    this.generate(5, 'attack');
  }

  // P9-009 修复：实现 onDamaged 钩子，使猎人在受伤时获取集中值（FOCUS_CAPS.damaged = 3）
  onDamaged(amount: number): void {
    this.generate(Math.floor(amount * 0.1), 'damaged');
  }
}
