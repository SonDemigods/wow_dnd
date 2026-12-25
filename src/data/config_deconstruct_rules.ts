/**
 * @fileoverview 分解规则种子（C3 / DES-004，CR-002 裁定落实）
 *
 * 口径（CR-002）：`materials[].value` 是**材料可实现售价**（`computeSellPrice`），
 * 不是 `Item.value`；比例两侧统一按可实现金币折算。
 *
 * 默认映射（可调，非冻结）：
 * | 稀有度 | returnRatio | 产物 | 材料售价 |
 * | common | 30 | crystal_shard | 1 |
 * | uncommon | 40 | crystal_shard | 1 |
 * | rare | 45 | magic_dust | 8 |
 * | epic | 55 | primal_water | 88 |
 * | legendary | 65 | dragon_scale | 140 |
 *
 * 红线：产物 `rarity ≤ rare`，禁止 `void_crystal` / `sunmote`（CR-002）。
 */
import type { DeconstructRule } from '@/modules/enchant/types';

/** 分解规则默认种子（一档一行） */
export const DECONSTRUCT_RULES: readonly DeconstructRule[] = [
  {
    id: 'common',
    returnRatio: 30,
    materials: [{ itemId: 'crystal_shard', value: 1 }],
    enabled: true,
  },
  {
    id: 'uncommon',
    returnRatio: 40,
    materials: [{ itemId: 'crystal_shard', value: 1 }],
    enabled: true,
  },
  {
    id: 'rare',
    returnRatio: 45,
    materials: [{ itemId: 'magic_dust', value: 8 }],
    enabled: true,
  },
  {
    id: 'epic',
    returnRatio: 55,
    materials: [{ itemId: 'primal_water', value: 88 }],
    enabled: true,
  },
  {
    id: 'legendary',
    returnRatio: 65,
    materials: [{ itemId: 'dragon_scale', value: 140 }],
    enabled: true,
  },
];
