/**
 * @fileoverview C3 配置与版本线回归（DES-017 / DES-024）
 *
 * 重点钉住：
 * - 371 件装备（150 基础 + 195 套装部件 + 26 职业专属）全部声明 deconstructable；
 * - 每档稀有度都有分解规则，且全量枚举下经济护栏成立；
 * - 版本线：DATA_VERSION=2 / DB_SCHEMA_VERSION=4 / SEED_FIELD_BACKFILL_VERSION=3 / backup v1.6；
 * - 新增种子与能力声明齐全（凭据三档、crystal_shard、5 条附魔、5 条规则）。
 */
import { describe, it, expect } from 'vitest';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { SET_PARTS } from '@/data/config_set_parts';
import { CLASS_EQUIPMENT } from '@/data/config_class_equipment';
import { LOOT_ITEMS } from '@/data/config_items';
import { ENCHANT_DEFINITIONS } from '@/data/config_enchant_definitions';
import { DECONSTRUCT_RULES } from '@/data/config_deconstruct_rules';
import { BACKUP_CONFIG } from '@/config/database';
import {
  DATA_VERSION,
  DB_SCHEMA_VERSION,
  SEED_FIELD_BACKFILL_VERSION,
} from '@/config/version';
import {
  computeDeconstructYield,
  deconstructRatio,
  isDeconstructProfitWithinCap,
  validateDeconstructRule,
  validateEnchantDefinition,
} from '@/modules/enchant/service';
import { MIGRATIONS } from '@/modules/data/migrations';
import { computeEquipBonusWithEnchant } from '@/modules/equipment/service';
import type { Item } from '@/modules/item';

const ALL_EQUIPMENT = [...EQUIPMENT_ITEMS, ...SET_PARTS, ...CLASS_EQUIPMENT];
const ALL_ITEMS = [...LOOT_ITEMS, ...EQUIPMENT_ITEMS, ...SET_PARTS] as Item[];
const ITEM_MAP = new Map(ALL_ITEMS.map(item => [item.id, item]));
const MATERIAL_MAP = new Map(LOOT_ITEMS.filter(i => i.kind === 'material').map(i => [i.id, i]));
const RULE_MAP = new Map(DECONSTRUCT_RULES.map(rule => [rule.id, rule]));

describe('DES-024：371 条装备枚举回归', () => {
  it('装备总数 = 371（150 基础 + 195 套装部件 + 26 职业专属）', () => {
    expect(EQUIPMENT_ITEMS).toHaveLength(150);
    expect(SET_PARTS).toHaveLength(195);
    expect(CLASS_EQUIPMENT).toHaveLength(26);
    expect(ALL_EQUIPMENT).toHaveLength(371);
  });

  it('每一件装备都声明 deconstructable（禁止按 kind 派生）', () => {
    const missing = ALL_EQUIPMENT.filter(item => !item.capabilities.includes('deconstructable'));
    expect(missing.map(i => i.id)).toEqual([]);
  });

  it('每一件装备都声明 enchantable（附魔能力不因分类漏配）', () => {
    const missing = ALL_EQUIPMENT.filter(item => !item.capabilities.includes('enchantable'));
    expect(missing.map(i => i.id)).toEqual([]);
  });

  it('每档稀有度都有启用的分解规则', () => {
    for (const item of ALL_EQUIPMENT) {
      expect(RULE_MAP.get(item.rarity)?.enabled).toBe(true);
    }
  });

  it('371 件逐一分解：产物非空、比例 30~70%、收益 ≤ 直接出售 70%', () => {
    const violations: string[] = [];
    for (const item of ALL_EQUIPMENT) {
      const rule = RULE_MAP.get(item.rarity);
      if (!rule) {
        violations.push(`${item.id}: 缺规则`);
        continue;
      }
      const { yields } = computeDeconstructYield(item, rule, MATERIAL_MAP);
      if (yields.length === 0) violations.push(`${item.id}: 无产物`);
      const ratio = deconstructRatio(item, yields, MATERIAL_MAP);
      if (ratio < 30 || ratio > 70) violations.push(`${item.id}: 比例 ${ratio.toFixed(1)}%`);
      if (!isDeconstructProfitWithinCap(item, yields, MATERIAL_MAP)) violations.push(`${item.id}: 收益越线`);
    }
    expect(violations).toEqual([]);
  });

  it('配置校验器对全部装备 + 规则通过（后台可直接保存）', () => {
    for (const rule of DECONSTRUCT_RULES) {
      expect(validateDeconstructRule(rule, ITEM_MAP)).toEqual([]);
    }
    for (const def of ENCHANT_DEFINITIONS) {
      expect(validateEnchantDefinition(def, ITEM_MAP)).toEqual([]);
    }
  });
});

describe('DES-003 / DES-004：种子完整性', () => {
  it('新增 crystal_shard：common 材料，买入/卖出价均为 1', () => {
    const shard = LOOT_ITEMS.find(i => i.id === 'crystal_shard')!;
    expect(shard).toMatchObject({ kind: 'material', rarity: 'common', value: 1 });
  });

  it('三档附魔凭据：consumable/scroll，售价分别 40/100/300 基价', () => {
    const scrolls = ['enchant_scroll_minor', 'enchant_scroll_major', 'enchant_scroll_supreme']
      .map(id => LOOT_ITEMS.find(i => i.id === id)!);
    expect(scrolls.map(s => s.value)).toEqual([40, 100, 300]);
    for (const scroll of scrolls) {
      expect(scroll.kind).toBe('consumable');
      expect((scroll as { subtype?: string }).subtype).toBe('scroll');
      // 凭据本身不可附魔/分解（能力组合不应被卷轴分类带入）
      expect(scroll.capabilities).not.toContain('enchantable');
      expect(scroll.capabilities).not.toContain('deconstructable');
    }
  });

  it('5 条附魔 / 5 档分解规则，ID 唯一且凭据存在', () => {
    expect(ENCHANT_DEFINITIONS).toHaveLength(5);
    expect(new Set(ENCHANT_DEFINITIONS.map(d => d.id)).size).toBe(5);
    expect(DECONSTRUCT_RULES).toHaveLength(5);
    expect(new Set(DECONSTRUCT_RULES.map(r => r.id)).size).toBe(5);
    for (const def of ENCHANT_DEFINITIONS) {
      expect(ITEM_MAP.get(def.credentialItemId)?.kind).toBe('consumable');
    }
  });

  it('分解产物只用 material，且 rarity ≤ rare / 无禁止材料', () => {
    for (const rule of DECONSTRUCT_RULES) {
      for (const material of rule.materials) {
        const template = ITEM_MAP.get(material.itemId)!;
        expect(template.kind).toBe('material');
        expect(['common', 'uncommon', 'rare']).toContain(template.rarity);
        expect(['void_crystal', 'sunmote']).not.toContain(material.itemId);
      }
    }
  });
});

describe('DES-005 / DES-006：版本线与旧档兼容', () => {
  it('版本常量按 DD 约定推进', () => {
    expect(DATA_VERSION).toBe(2);
    expect(DB_SCHEMA_VERSION).toBe(4);
    expect(SEED_FIELD_BACKFILL_VERSION).toBe(3);
  });

  it('备份版本 v1.6，且保留历史代际可导入', () => {
    expect(BACKUP_CONFIG.backupVersion).toBe('v1.6');
    expect(BACKUP_CONFIG.supportedVersions).toEqual(['v1.0', 'v1.1', 'v1.5', 'v1.6']);
  });

  it('1→2 迁移已登记且为恒等纯函数（旧档字段原样保留）', () => {
    expect(MIGRATIONS.filter(m => m.from === 1 && m.to === 2)).toHaveLength(1);
    const legacy = {
      characters: {},
      inventory: { c1: { characterId: 'c1', items: [{ itemId: 'iron_sword', count: 1 }] } },
      quests: {},
      equipment: { c1: { characterId: 'c1', equipment: {}, updatedAt: 1 } },
      skills: {},
      exploration: {},
      combat: {},
      adventureLog: {},
      map: [],
      shop: [],
      gameState: { id: 'gameState', dataVersion: 1 },
      shopItems: {},
    };
    const migrated = MIGRATIONS[0].migrate(legacy);
    expect(migrated).toBe(legacy);
    // 旧档无 instanceId/enchant 也能正常参与六维计算
    const sword = ALL_EQUIPMENT.find(i => i.id === 'iron_sword')!;
    expect(() => computeEquipBonusWithEnchant(sword, undefined)).not.toThrow();
  });
});
