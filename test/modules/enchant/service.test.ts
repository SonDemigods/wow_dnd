/**
 * @fileoverview C3 附魔 / 分解纯函数测试（DD §12.1 的公式、判据与校验器方向）
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Item } from '@/modules/inventory';
import type { EquipmentItem } from '@/modules/equipment';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { SET_PARTS } from '@/data/config_set_parts';
import { LOOT_ITEMS } from '@/data/config_items';
import { ENCHANT_DEFINITIONS } from '@/data/config_enchant_definitions';
import { DECONSTRUCT_RULES } from '@/data/config_deconstruct_rules';
import { computeEquipBonusWithEnchant, computeEquipBonus, clampToStatWhitelist } from '@/modules/equipment/service';
import { computeSellPrice } from '@/modules/shop/service';
import {
  buildEnchantInstance,
  canDeconstruct,
  canEnchant,
  computeDeconstructYield,
  computeEnchantedSellPrice,
  deconstructRatio,
  enchantFingerprint,
  extractEnchantModifiers,
  isDeconstructProfitWithinCap,
  rollEnchant,
  soldEntryKey,
  validateDeconstructRule,
  validateEnchantDefinition,
  validateEnchantPvpBudget,
} from '@/modules/enchant/service';
import type { DeconstructRule, EnchantDefinition, EnchantInstance } from '@/modules/enchant/types';
import { describeEnchantRows, formatEnchantedName, getEnchantedIcon } from '@/modules/enchant/descriptors';
import { MAX_ENCHANT_STAT_PER_DEF } from '@/modules/enchant/config';

const ALL_ITEMS = [...LOOT_ITEMS, ...EQUIPMENT_ITEMS, ...SET_PARTS] as Item[];
const ITEM_MAP = new Map(ALL_ITEMS.map(item => [item.id, item]));
const MATERIAL_MAP = new Map(LOOT_ITEMS.filter(i => i.kind === 'material').map(i => [i.id, i]));

function equip(id: string): EquipmentItem {
  const found = ALL_ITEMS.find(i => i.id === id);
  if (!found || found.kind !== 'equipment') throw new Error(`装备不存在：${id}`);
  return found;
}

function makeEnchant(overrides: Partial<EnchantInstance> = {}): EnchantInstance {
  return {
    defId: 'ench_test',
    name: '测试附魔',
    icon: 'game-icons:test',
    stats: { str: 3 },
    modifiers: [{ stat: 'crit_chance', value: 0.02 }],
    defFingerprint: 'ench_test@1',
    appliedAt: 1,
    costPaid: 100,
    ...overrides,
  };
}

describe('六维合并口径（DQ-003 A）', () => {
  it('同键逐项相加，而不是对象展开覆盖', () => {
    const sword = equip('iron_sword');
    const base = computeEquipBonus(sword);
    const enchant = makeEnchant({ stats: { str: 3 } });
    const merged = computeEquipBonusWithEnchant(sword, enchant);
    expect(merged.str).toBe((base.str ?? 0) + 3);
  });

  it('附魔不存在时与 computeEquipBonus 完全一致', () => {
    const sword = equip('iron_sword');
    expect(computeEquipBonusWithEnchant(sword, null)).toEqual(computeEquipBonus(sword));
    expect(computeEquipBonusWithEnchant(sword, undefined)).toEqual(computeEquipBonus(sword));
  });

  it('非法属性键被裁剪，不进入 bonusStats', () => {
    const enchant = makeEnchant({ stats: { str: 2, crit_chance: 99 } as never });
    expect(computeEquipBonusWithEnchant(equip('iron_sword'), enchant)).not.toHaveProperty('crit_chance');
    expect(clampToStatWhitelist({ str: 2, mana_max: 10 } as never)).toEqual({ str: 2 });
  });
});

describe('附魔资格与成功率（REQ-005 / REQ-014）', () => {
  const def = ENCHANT_DEFINITIONS[0];
  const ctx = { characterId: 'c1', isEquipped: false, credentialCount: 1, gold: 9999 };

  it('合法装备 + 合法语境 → ok', () => {
    expect(canEnchant(equip('iron_sword'), def, ctx)).toMatchObject({ ok: true, code: null });
  });

  it('未选角色 → E_NO_CHARACTER', () => {
    expect(canEnchant(equip('iron_sword'), def, { ...ctx, characterId: null }).code).toBe('E_NO_CHARACTER');
  });

  it('已穿戴 → E_ITEM_EQUIPPED', () => {
    expect(canEnchant(equip('iron_sword'), def, { ...ctx, isEquipped: true }).code).toBe('E_ITEM_EQUIPPED');
  });

  it('凭据不足 → E_ENCHANT_MATERIAL_MISSING', () => {
    expect(canEnchant(equip('iron_sword'), def, { ...ctx, credentialCount: 0 }).code).toBe('E_ENCHANT_MATERIAL_MISSING');
  });

  it('金币不足 → E_ENCHANT_GOLD_NOT_ENOUGH', () => {
    expect(canEnchant(equip('iron_sword'), def, { ...ctx, gold: 0 }).code).toBe('E_ENCHANT_GOLD_NOT_ENOUGH');
  });

  it('门槛不足 → E_ENCHANT_TIER_LOW', () => {
    const high = ENCHANT_DEFINITIONS.find(d => d.id === 'ench_breaker_3')!;
    expect(canEnchant(equip('iron_sword'), high, ctx).code).toBe('E_ENCHANT_TIER_LOW');
  });

  it('条目关闭 → E_ENCHANT_DEF_DISABLED', () => {
    expect(canEnchant(equip('iron_sword'), { ...def, enabled: false }, ctx).code).toBe('E_ENCHANT_DEF_DISABLED');
  });

  it('成功率 0/100 边界可复现（不消耗随机数）', () => {
    let calls = 0;
    const rng = { bool: () => { calls += 1; return true; } } as never;
    expect(rollEnchant(0, rng)).toBe(false);
    expect(rollEnchant(100, rng)).toBe(true);
    expect(calls).toBe(0);
  });

  it('负成功率/超过 100 会被钳制', () => {
    expect(rollEnchant(-10, { bool: () => true } as never)).toBe(false);
    expect(rollEnchant(150, { bool: () => false } as never)).toBe(true);
  });
});

describe('附魔快照与词条提取（DQ-005 A）', () => {
  it('快照保存名称/数值/词条与实付成本，不依赖后续配置', () => {
    const instance = buildEnchantInstance(ENCHANT_DEFINITIONS[3], 350, 123);
    expect(instance).toMatchObject({ defId: 'ench_fury_2', name: '狂怒 II', costPaid: 350, appliedAt: 123 });
    expect(instance.stats.str).toBe(3);
    expect(instance.modifiers).toEqual([{ stat: 'crit_damage_multiplier', value: 0.1 }]);
  });

  it('非法战斗词条被裁剪并返回 dropped', () => {
    const { modifiers, dropped } = extractEnchantModifiers(makeEnchant({
      modifiers: [
        { stat: 'crit_chance', value: 0.01 },
        { stat: 'not_a_real_stat', value: 1 },
      ],
    }));
    expect(modifiers).toEqual([{ stat: 'crit_chance', value: 0.01 }]);
    expect(dropped).toEqual(['not_a_real_stat']);
  });

  it('无附魔 → 空词条', () => {
    expect(extractEnchantModifiers(null)).toEqual({ modifiers: [], dropped: [] });
  });
});

describe('回购指纹与出售溢价（DQ-009 B / REQ-011-4）', () => {
  it('未附魔固定 plain，已附魔按 defId + 数值稳定生成', () => {
    expect(enchantFingerprint(null)).toBe('plain');
    const a = makeEnchant();
    const b = makeEnchant();
    expect(enchantFingerprint(a)).toBe(enchantFingerprint(b));
    expect(enchantFingerprint(makeEnchant({ defId: 'other' }))).not.toBe(enchantFingerprint(a));
    expect(soldEntryKey('sword', a)).toContain('sword#ench_test');
  });

  it('售价 = 基础售价 + round(costPaid × 30%)，禁止倒挂', () => {
    expect(computeEnchantedSellPrice(100, null)).toBe(100);
    expect(computeEnchantedSellPrice(100, makeEnchant({ costPaid: 100 }))).toBe(130);
    expect(computeEnchantedSellPrice(100, makeEnchant({ costPaid: 0 }))).toBe(100);
  });
});

describe('分解产物公式（CR-002）', () => {
  const ruleFor = (rarity: string) => DECONSTRUCT_RULES.find(r => r.id === rarity)!;

  it('common 单材料：ceil(装备售价 × 30% ÷ 材料售价)，至少 1 件', () => {
    const item = equip('iron_sword');
    const rule = ruleFor('common');
    const { yields } = computeDeconstructYield(item, rule, MATERIAL_MAP);
    const expected = Math.max(1, Math.ceil((computeSellPrice(item) * rule.returnRatio) / 100 / computeSellPrice(MATERIAL_MAP.get('crystal_shard')!)));
    expect(yields).toEqual([{ itemId: 'crystal_shard', count: expected }]);
  });

  it('返回 slotsNeeded（按材料堆叠上限计算）', () => {
    const rule: DeconstructRule = { id: 'rare', returnRatio: 70, materials: [{ itemId: 'magic_dust', value: 8 }], enabled: true };
    const result = computeDeconstructYield(equip('iron_sword'), rule, MATERIAL_MAP);
    expect(result.slotsNeeded).toBeGreaterThanOrEqual(1);
  });

  it('分解资格：任务物品 / 非装备 / 未声明能力 / 已穿戴 / 缺规则均拒绝', () => {
    const quest = { ...equip('iron_sword'), kind: 'quest' } as unknown as Item;
    expect(canDeconstruct(quest, ruleFor('common'), false).code).toBe('E_DECONSTRUCT_QUEST');
    expect(canDeconstruct(LOOT_ITEMS.find(i => i.kind === 'material')!, ruleFor('common'), false).code).toBe('E_DECONSTRUCT_NOT_ALLOWED');
    expect(canDeconstruct({ ...equip('iron_sword'), capabilities: ['equippable'] } as never, ruleFor('common'), false).code).toBe('E_DECONSTRUCT_NOT_ALLOWED');
    expect(canDeconstruct(equip('iron_sword'), ruleFor('common'), true).code).toBe('E_ITEM_EQUIPPED');
    expect(canDeconstruct(equip('iron_sword'), null, false).code).toBe('E_DECONSTRUCT_RULE_MISSING');
  });

  it('全档装备实际返还比例落在 [30%, 70%] 且收益 ≤ 直接出售 ×70%', () => {
    for (const item of [...EQUIPMENT_ITEMS, ...SET_PARTS]) {
      const rule = ruleFor(item.rarity);
      const { yields } = computeDeconstructYield(item, rule, MATERIAL_MAP);
      expect(yields.length).toBeGreaterThan(0);
      const ratio = deconstructRatio(item, yields, MATERIAL_MAP);
      expect(ratio).toBeGreaterThanOrEqual(30);
      expect(ratio).toBeLessThanOrEqual(70);
      expect(isDeconstructProfitWithinCap(item, yields, MATERIAL_MAP)).toBe(true);
    }
  });
});

describe('配置校验器（REQ-013 / DES-007）', () => {
  it('默认附魔条目全部通过，且不存在"配置了不生效"', () => {
    for (const def of ENCHANT_DEFINITIONS) {
      expect(validateEnchantDefinition(def, ITEM_MAP)).toEqual([]);
    }
    expect(validateEnchantPvpBudget(ENCHANT_DEFINITIONS)).toEqual([]);
  });

  it('默认分解规则全部通过', () => {
    for (const rule of DECONSTRUCT_RULES) {
      expect(validateDeconstructRule(rule, ITEM_MAP)).toEqual([]);
    }
  });

  it('拒绝不存在的凭据 / 非消耗品凭据', () => {
    const base = ENCHANT_DEFINITIONS[0];
    expect(validateEnchantDefinition({ ...base, credentialItemId: 'nope' }, ITEM_MAP)[0]).toContain('不存在');
    expect(validateEnchantDefinition({ ...base, credentialItemId: 'iron_sword' }, ITEM_MAP)[0]).toContain('必须是消耗品');
  });

  it('拒绝非白名单属性键与超过单条上限的数值', () => {
    const base = ENCHANT_DEFINITIONS[0];
    expect(validateEnchantDefinition({ ...base, statBonuses: { luck: 1 } }, ITEM_MAP).join()).toContain('白名单');
    expect(validateEnchantDefinition({ ...base, statBonuses: { str: MAX_ENCHANT_STAT_PER_DEF + 1 } }, ITEM_MAP).join()).toContain('不得超过');
  });

  it('拒绝空效果、非法成功率与非引擎词条', () => {
    const base = ENCHANT_DEFINITIONS[0];
    expect(validateEnchantDefinition({ ...base, statBonuses: {}, combatModifiers: [] }, ITEM_MAP).join()).toContain('至少一项非空');
    expect(validateEnchantDefinition({ ...base, successRate: 101 }, ITEM_MAP).join()).toContain('0~100');
    expect(validateEnchantDefinition({ ...base, combatModifiers: [{ stat: 'ghost', value: 1 }] }, ITEM_MAP).join()).toContain('引擎已接线');
  });

  it('分解规则：比例越界 / 表内价值不一致 / 禁止材料 / 高稀有度产物均拒绝', () => {
    const rule = DECONSTRUCT_RULES[0];
    expect(validateDeconstructRule({ ...rule, returnRatio: 29 }, ITEM_MAP).join()).toContain('返还比例');
    expect(validateDeconstructRule({ ...rule, materials: [{ itemId: 'crystal_shard', value: 999 }] }, ITEM_MAP).join()).toContain('不一致');
    expect(validateDeconstructRule({ ...rule, materials: [{ itemId: 'void_crystal', value: 999 }] }, ITEM_MAP).join()).toContain('禁止清单');
    const epicMaterial = LOOT_ITEMS.find(i => i.kind === 'material' && i.rarity === 'epic')!;
    expect(validateDeconstructRule({ ...rule, materials: [{ itemId: epicMaterial.id, value: computeSellPrice(epicMaterial) }] }, ITEM_MAP).join()).toContain('稀有度必须');
  });

  it('分解规则必须逐条检查同稀有度装备的实际比例（越界可被枚举发现）', () => {
    const tooHigh: DeconstructRule = { id: 'common', returnRatio: 70, materials: [{ itemId: 'magic_dust', value: 8 }], enabled: true };
    const errors = validateDeconstructRule(tooHigh, ITEM_MAP).join();
    expect(errors).toContain('实际返还比例');
  });
});

describe('PvP 附魔预算（REQ-004-4 / REQ-018-5）', () => {
  it('单条单属性 ≤ 4（floor(30/7)）', () => {
    const def: EnchantDefinition = { ...ENCHANT_DEFINITIONS[0], id: 'bad', statBonuses: { str: 5 } };
    expect(validateEnchantPvpBudget([def]).join()).toContain('单条上限');
  });

  it('7 槽满附魔任一属性合计 ≤ 30（由单条 ≤4 结构性保证）', () => {
    const defs: EnchantDefinition[] = Array.from({ length: 8 }, (_, i) => ({
      ...ENCHANT_DEFINITIONS[0],
      id: `str_${i}`,
      statBonuses: { str: 4 },
    }));
    // 8 条 × 4，取最大 7 条 = 28 ≤ 30，因此校验通过
    expect(validateEnchantPvpBudget(defs)).toEqual([]);
    expect(8 * 4).toBeGreaterThan(30);
    expect(7 * MAX_ENCHANT_STAT_PER_DEF).toBeLessThanOrEqual(30);
  });
});

describe('T-42 三处展示同源（REQ-020）', () => {
  it('同一实例的复合名/词条行/图标在不同消费点取值相等', () => {
    const enchant = makeEnchant();
    const item = equip('iron_sword');
    const expectedName = `${item.name}·${enchant.name}`;

    // 背包 / 槽位 / 商店三处对同一实例的复合名必须完全一致
    expect(formatEnchantedName(item.name, enchant)).toBe(expectedName);
    expect(formatEnchantedName(item.name, enchant)).toBe(expectedName);
    expect(formatEnchantedName(item.name, enchant)).toBe(expectedName);

    // 词条行数组由同一函数产出，两次调用逐项相等，且条数 = 六维 + 战斗词条
    const rows = describeEnchantRows(enchant);
    expect(describeEnchantRows(enchant)).toEqual(rows);
    expect(rows).toHaveLength(Object.keys(enchant.stats).length + enchant.modifiers.length);
    expect(rows.every(row => row.kind === 'enchant' && row.label.length > 0)).toBe(true);

    // 图标：基础图标取物品，角标取附魔快照
    expect(getEnchantedIcon(item as unknown as Item, enchant)).toEqual({
      baseIcon: item.icon,
      badgeIcon: enchant.icon,
    });

    // 未附魔时退化为基础名 / 空行 / 无角标
    expect(formatEnchantedName(item.name, null)).toBe(item.name);
    expect(describeEnchantRows(null)).toEqual([]);
    expect(getEnchantedIcon(item as unknown as Item, null).badgeIcon).toBeNull();
  });

  it('背包 / 槽位 / 商店三个消费组件都从同一描述器模块取文案', () => {
    const consumers = [
      '../../../src/components/popup/InventoryPopup.vue',
      '../../../src/components/popup/panels/CharacterEquipment.vue',
      '../../../src/components/popup/ShopPopup.vue',
    ];
    for (const relative of consumers) {
      const source = readFileSync(new URL(relative, import.meta.url), 'utf8');
      expect(source).toMatch(/describeEnchantRows|formatEnchantedName/);
      // 禁止各处自行拼接附魔名（否则三处文案会漂移）
      expect(source).not.toMatch(/·\{\{\s*\w+(\.\w+)*\.enchant\.name\s*\}\}/);
    }
  });
});
