/**
 * @fileoverview 天赋系统模块导出（Phase 6.2）
 * @description 集中导出天赋系统的类型、服务函数和 Store
 * @module character/talents
 */
export type {
  TalentEffectType,
  TalentEffect,
  Talent,
  TalentTree,
  TalentAllocation,
  TalentState,
  ProcEffect
} from './types';

export { TALENT_EFFECT_TYPES, TALENT_POINT_RULES, calculateTotalTalentPoints } from './types';

export {
  meetsRequirements,
  getTreeSpentPoints,
  isTierUnlocked,
  canLearnTalent,
  createEmptyEffectSummary,
  calculateTalentEffects,
  getTalentStatBonuses,
  calculateSpentPoints,
  calculateAvailablePoints,
  learnTalent,
  // P15-111 修复：补齐 barrel 缺失导出。unlearnTalent / getColSpentPoints 已在 service 实现
  // 且被 talents/store 使用，外部模块（如备份校验、天赋 UI）无法从 barrel 引入，
  // 只能深层 import './talents/service'，绕过了模块边界。
  unlearnTalent,
  getColSpentPoints,
  resetAllocations,
  createInitialTalentState,
  type TalentEffectSummary
} from './service';

export { useTalentStore } from './store';
