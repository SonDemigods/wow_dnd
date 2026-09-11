/**
 * @fileoverview AI 策略类型定义
 * @description 包含战斗上下文、AI 策略接口和决策结果类型
 */

import type { EnemyInstance } from '@/modules/enemy/types';

/** 战斗上下文（AI 做决策需要感知的信息） */
export interface BattleContext {
  playerHp: number;
  playerMaxHp: number;
  enemyHp: number;
  enemyMaxHp: number;
  availableSkills: { id: string; name: string; isHeal?: boolean; isBuff?: boolean; /** P15-017：isBuff 技能中是否为施加给玩家的减益（不受 enemyHasBuff 门控） */ isDebuff?: boolean }[];
  turnCount: number;
  /** 敌人是否已有激活的增益效果（仅用于门控"施加给自身"的增益技能，P15-017） */
  enemyHasBuff: boolean;
  // P14-016 修复：playerHasDebuff 死字段已移除（全策略未消费）
}

/** AI 策略接口 */
export interface IAiStrategy {
  readonly name: string;
  /** 决定下一步行动 */
  decideAction(enemy: EnemyInstance, context: BattleContext): AiDecision;
}

/** AI 决策结果 */
export type AiDecision =
  | { type: 'basic_attack' }
  | { type: 'skill'; skillId: string }
  | { type: 'heal'; skillId: string }
  | { type: 'buff'; skillId: string }
  | { type: 'defend' };
