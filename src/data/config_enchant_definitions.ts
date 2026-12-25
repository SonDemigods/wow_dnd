/**
 * @fileoverview 附魔条目种子（C3 / DES-003）
 *
 * 全部数值均为**可调参数**，不是冻结数值（DD §14.3 缺项 1）：
 * 凭据价、金币、成功率、门槛、加成均在 UAT 前由需求 + 用户代表定档。
 * 本文件只提供"可执行、可校验"的最小默认档，任何业务逻辑不得硬编码这些数值。
 *
 * 约束（校验器会拒绝违反项）：
 * - 单条附魔单属性 ≤ 4（floor(30/7)，PvP 容差 30）；
 * - `statBonuses` 与 `combatModifiers` 至少一项非空；
 * - 凭据必须在 `config_items` 中存在且 `kind='consumable'`。
 */
import type { EnchantDefinition } from '@/modules/enchant/types';

/** 附魔条目默认种子（3 档凭据 + 5 条附魔） */
export const ENCHANT_DEFINITIONS: readonly EnchantDefinition[] = [
  {
    id: 'ench_sharp_1',
    name: '锋锐 I',
    icon: 'game-icons:sharp-smile',
    description: '在武器刃口铭刻锋锐符文，提升力量。',
    credentialItemId: 'enchant_scroll_minor',
    goldCost: 20,
    successRate: 90,
    minRarity: 'common',
    minLevel: 0,
    statBonuses: { str: 2 },
    combatModifiers: [],
    enabled: true,
    updatedAt: 1,
  },
  {
    id: 'ench_guard_1',
    name: '守护 I',
    icon: 'game-icons:shield-reflect',
    description: '在护甲内侧烙下守护印记，提升体质。',
    credentialItemId: 'enchant_scroll_minor',
    goldCost: 20,
    successRate: 90,
    minRarity: 'common',
    minLevel: 0,
    statBonuses: { con: 2 },
    combatModifiers: [],
    enabled: true,
    updatedAt: 1,
  },
  {
    id: 'ench_precise_1',
    name: '精准 I',
    icon: 'game-icons:crosshair',
    description: '校准武器的重心与符纹，小幅提升暴击率。',
    credentialItemId: 'enchant_scroll_minor',
    goldCost: 20,
    successRate: 80,
    minRarity: 'uncommon',
    minLevel: 0,
    statBonuses: {},
    combatModifiers: [{ stat: 'crit_chance', value: 0.02 }],
    enabled: true,
    updatedAt: 1,
  },
  {
    id: 'ench_fury_2',
    name: '狂怒 II',
    icon: 'game-icons:enrage',
    description: '以中级凭据激活狂怒符纹，提升力量与暴击伤害。',
    credentialItemId: 'enchant_scroll_major',
    goldCost: 300,
    successRate: 75,
    minRarity: 'rare',
    minLevel: 0,
    statBonuses: { str: 3 },
    combatModifiers: [{ stat: 'crit_damage_multiplier', value: 0.1 }],
    enabled: true,
    updatedAt: 1,
  },
  {
    id: 'ench_breaker_3',
    name: '破军 III',
    icon: 'game-icons:battered-axe',
    description: '以高级凭据铭刻破军符纹，大幅提升力量与物理额外伤害。',
    credentialItemId: 'enchant_scroll_supreme',
    goldCost: 2000,
    successRate: 70,
    minRarity: 'epic',
    minLevel: 0,
    statBonuses: { str: 4 },
    combatModifiers: [{ stat: 'bonus_physical_damage_percent', value: 0.05 }],
    enabled: true,
    updatedAt: 1,
  },
];
