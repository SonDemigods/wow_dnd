/**
 * @fileoverview 掉落系统配置常量测试
 */
import { describe, it, expect } from 'vitest';
import {
  MONSTER_DROP_CHANCE,
  DROP_CATEGORY_WEIGHTS,
  RARITY_WEIGHTS_BY_BRACKET,
  getRarityBracket,
  CONSUMABLE_DROP_AMOUNT,
  MATERIAL_DROP_AMOUNT,
  type RarityBracket,
} from '@/config/loot';

describe('掉落系统配置', () => {
  describe('MONSTER_DROP_CHANCE', () => {
    it('为 0-1 之间的数', () => {
      expect(MONSTER_DROP_CHANCE).toBeGreaterThan(0);
      expect(MONSTER_DROP_CHANCE).toBeLessThanOrEqual(1);
    });
  });

  describe('DROP_CATEGORY_WEIGHTS', () => {
    it('三个类别权重均为正数', () => {
      expect(DROP_CATEGORY_WEIGHTS.consumable).toBeGreaterThan(0);
      expect(DROP_CATEGORY_WEIGHTS.material).toBeGreaterThan(0);
      expect(DROP_CATEGORY_WEIGHTS.equipment).toBeGreaterThan(0);
    });

    it('P17-009：装备掉率不低于 4%/杀（不依赖商店也能获得装备）', () => {
      const total = DROP_CATEGORY_WEIGHTS.consumable + DROP_CATEGORY_WEIGHTS.material + DROP_CATEGORY_WEIGHTS.equipment;
      const equipmentDropRate = MONSTER_DROP_CHANCE * (DROP_CATEGORY_WEIGHTS.equipment / total);
      expect(equipmentDropRate).toBeGreaterThanOrEqual(0.04);
    });
  });

  describe('RARITY_WEIGHTS_BY_BRACKET', () => {
    const brackets: RarityBracket[] = ['low', 'mid', 'high', 'end'];

    it('每个分段都包含 common 和 uncommon', () => {
      for (const b of brackets) {
        expect(RARITY_WEIGHTS_BY_BRACKET[b]).toHaveProperty('common');
        expect(RARITY_WEIGHTS_BY_BRACKET[b]).toHaveProperty('uncommon');
      }
    });

    it('low 分段不掉史诗和传说', () => {
      expect(RARITY_WEIGHTS_BY_BRACKET.low.epic).toBe(0);
      expect(RARITY_WEIGHTS_BY_BRACKET.low.legendary).toBe(0);
    });

    it('mid 分段不掉传说', () => {
      expect(RARITY_WEIGHTS_BY_BRACKET.mid.legendary).toBe(0);
    });

    it('end 分段传说概率大于 0', () => {
      expect(RARITY_WEIGHTS_BY_BRACKET.end.legendary).toBeGreaterThan(0);
    });

    it('common 权重随等级递减', () => {
      expect(RARITY_WEIGHTS_BY_BRACKET.low.common)
        .toBeGreaterThan(RARITY_WEIGHTS_BY_BRACKET.mid.common);
      expect(RARITY_WEIGHTS_BY_BRACKET.mid.common)
        .toBeGreaterThan(RARITY_WEIGHTS_BY_BRACKET.high.common);
      expect(RARITY_WEIGHTS_BY_BRACKET.high.common)
        .toBeGreaterThan(RARITY_WEIGHTS_BY_BRACKET.end.common);
    });

    it('epic 权重随等级递增', () => {
      expect(RARITY_WEIGHTS_BY_BRACKET.mid.epic)
        .toBeGreaterThan(RARITY_WEIGHTS_BY_BRACKET.low.epic);
      expect(RARITY_WEIGHTS_BY_BRACKET.high.epic)
        .toBeGreaterThan(RARITY_WEIGHTS_BY_BRACKET.mid.epic);
      expect(RARITY_WEIGHTS_BY_BRACKET.end.epic)
        .toBeGreaterThan(RARITY_WEIGHTS_BY_BRACKET.high.epic);
    });
  });

  describe('getRarityBracket', () => {
    it('Lv1-5 → low', () => {
      expect(getRarityBracket(1)).toBe('low');
      expect(getRarityBracket(5)).toBe('low');
    });

    it('Lv6-10 → mid', () => {
      expect(getRarityBracket(6)).toBe('mid');
      expect(getRarityBracket(10)).toBe('mid');
    });

    it('Lv11-15 → high', () => {
      expect(getRarityBracket(11)).toBe('high');
      expect(getRarityBracket(15)).toBe('high');
    });

    it('Lv16+ → end', () => {
      expect(getRarityBracket(16)).toBe('end');
      expect(getRarityBracket(20)).toBe('end');
    });
  });

  describe('掉落数量范围', () => {
    it('CONSUMABLE_DROP_AMOUNT min <= max', () => {
      expect(CONSUMABLE_DROP_AMOUNT.min).toBeLessThanOrEqual(CONSUMABLE_DROP_AMOUNT.max);
    });

    it('MATERIAL_DROP_AMOUNT min <= max', () => {
      expect(MATERIAL_DROP_AMOUNT.min).toBeLessThanOrEqual(MATERIAL_DROP_AMOUNT.max);
    });
  });
});
