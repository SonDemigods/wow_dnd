/**
 * @fileoverview 装备模块 service 纯函数单元测试
 *
 * 覆盖范围：
 * 1. ALL_EQUIPMENT_SLOTS / createEmptySlotMap —— 槽位基础设施
 * 2. validateSlot —— 装备与槽位匹配校验（类型匹配 + 槽位兼容）
 * 3. computeEquipBonus —— 装备属性加成计算（含浅拷贝保护 + 六维白名单裁剪 P15-216）
 * 4. getEquipmentBySlot —— 槽位查询（含兜底）
 * 5. checkClassRestriction —— 职业限制校验
 * 6. isSlotLockedByTwoHanded —— 双手武器副手锁定
 *
 * P20-032①：原 `canEquipItem`（可装备性综合判断）为零调用方死校验，已删除，用例随之移除。
 *
 * P3.3b：套装件数统计与激活奖励计算已迁移至 setService.ts，对应测试在 setService.test.ts。
 */
import { describe, it, expect } from 'vitest';
import {
  ALL_EQUIPMENT_SLOTS,
  createEmptySlotMap,
  validateSlot,
  computeEquipBonus,
  EQUIPMENT_BONUS_STAT_KEYS,
  getEquipmentBySlot,
  checkClassRestriction,
  checkEquipWearable,
  isSlotLockedByTwoHanded,
} from '@/modules/equipment/service';
import type { EquipmentItem, EquippedItem, EquipmentSlot } from '@/modules/equipment/types';

/** 构造测试用 EquipmentItem（P3.1：含 subtype/grip/occupies 默认值） */
function makeItem(overrides: Partial<EquipmentItem> = {}): EquipmentItem {
  return {
    id: 'item_w1',
    name: '测试武器',
    type: 'weapon',
    subtype: 'sword',
    grip: 'one_handed',
    rarity: 'common',
    icon: 'game-icons:sword',
    description: '测试用',
    value: 10,
    stackable: false,
    slots: ['weapon1'],
    occupies: ['weapon1'],
    bonus: { str: 5 },
    capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
    ...overrides,
  };
}

/** 构造测试用 EquippedItem */
function makeEquipped(item: EquipmentItem, equippedAt = 1000): EquippedItem {
  return { item, equippedAt };
}

/** 构造空装备状态 */
function emptyEquipment(): Record<EquipmentSlot, EquippedItem | null> {
  return createEmptySlotMap<EquippedItem | null>(null);
}

describe('ALL_EQUIPMENT_SLOTS 槽位定义', () => {
  it('包含 7 个槽位', () => {
    expect(ALL_EQUIPMENT_SLOTS).toHaveLength(7);
  });

  it('包含 weapon1 / weapon2 两个武器槽', () => {
    expect(ALL_EQUIPMENT_SLOTS).toContain('weapon1');
    expect(ALL_EQUIPMENT_SLOTS).toContain('weapon2');
  });

  it('包含 5 个护甲部位槽（helm/chest/gloves/legs/boots）', () => {
    expect(ALL_EQUIPMENT_SLOTS).toContain('helm');
    expect(ALL_EQUIPMENT_SLOTS).toContain('chest');
    expect(ALL_EQUIPMENT_SLOTS).toContain('gloves');
    expect(ALL_EQUIPMENT_SLOTS).toContain('legs');
    expect(ALL_EQUIPMENT_SLOTS).toContain('boots');
  });
});

describe('createEmptySlotMap 空槽位映射', () => {
  it('为所有 7 个槽位生成键', () => {
    const map = createEmptySlotMap<string | null>(null);
    expect(Object.keys(map)).toHaveLength(7);
    for (const slot of ALL_EQUIPMENT_SLOTS) {
      expect(map[slot]).toBeNull();
    }
  });

  it('使用传入的默认值填充每个槽位', () => {
    const map = createEmptySlotMap(0);
    for (const slot of ALL_EQUIPMENT_SLOTS) {
      expect(map[slot]).toBe(0);
    }
  });

  it('支持任意类型默认值', () => {
    const map = createEmptySlotMap<boolean>(false);
    expect(map.weapon1).toBe(false);
  });
});

describe('validateSlot 槽位校验', () => {
  it('武器匹配武器槽时返回 true', () => {
    const weapon = makeItem({ type: 'weapon', slots: ['weapon1'] });
    expect(validateSlot(weapon, 'weapon1')).toBe(true);
  });

  it('武器不匹配护甲槽时返回 false', () => {
    const weapon = makeItem({ type: 'weapon', slots: ['weapon1'] });
    expect(validateSlot(weapon, 'helm')).toBe(false);
  });

  it('护甲匹配护甲槽时返回 true', () => {
    const armor = makeItem({ type: 'armor', subtype: 'helm', grip: undefined, slots: ['helm'], occupies: ['helm'] });
    expect(validateSlot(armor, 'helm')).toBe(true);
  });

  it('护甲不匹配武器槽时返回 false', () => {
    const armor = makeItem({ type: 'armor', subtype: 'helm', grip: undefined, slots: ['helm'], occupies: ['helm'] });
    expect(validateSlot(armor, 'weapon1')).toBe(false);
  });

  it('盾牌（副手武器）只能装副手槽', () => {
    const shield = makeItem({ type: 'weapon', subtype: 'shield', grip: 'off_hand', slots: ['weapon2'], occupies: ['weapon2'] });
    expect(validateSlot(shield, 'weapon2')).toBe(true);
    expect(validateSlot(shield, 'weapon1')).toBe(false);
  });

  it('单手武器同时兼容 weapon1 和 weapon2（subtype=sword）', () => {
    const weapon = makeItem({ type: 'weapon', slots: ['weapon1', 'weapon2'] });
    expect(validateSlot(weapon, 'weapon1')).toBe(true);
    expect(validateSlot(weapon, 'weapon2')).toBe(true);
  });
});

describe('computeEquipBonus 装备属性加成', () => {
  it('返回装备的 bonus 字段', () => {
    const item = makeItem({ bonus: { str: 5, con: 3 } });
    expect(computeEquipBonus(item)).toEqual({ str: 5, con: 3 });
  });

  it('无 bonus 字段时返回空对象', () => {
    const item = makeItem({ bonus: undefined });
    expect(computeEquipBonus(item)).toEqual({});
  });

  it('返回浅拷贝，修改结果不影响原装备', () => {
    const item = makeItem({ bonus: { str: 5 } });
    const result = computeEquipBonus(item);
    result.str = 999;
    expect(item.bonus!.str).toBe(5);
  });

  // P15-216：bonus 来自后台可编辑的配置 json，六维之外的非法键必须在进入
  // 角色 bonusStats 之前被裁剪，否则会被永久固化进存档
  it('裁剪六维之外的非法属性键', () => {
    const item = makeItem({ bonus: { str: 5, dex: 2, armorPenetration: 9, haste: 1 } as never });
    expect(computeEquipBonus(item)).toEqual({ str: 5, dex: 2 });
  });

  it('全部为非法键时返回空对象（等价于无加成）', () => {
    const item = makeItem({ bonus: { armorPenetration: 9 } as never });
    expect(computeEquipBonus(item)).toEqual({});
  });

  it('导出的白名单与 totalStats 六维持平', () => {
    expect([...EQUIPMENT_BONUS_STAT_KEYS].sort()).toEqual(['cha', 'con', 'dex', 'int', 'str', 'wis']);
  });
});

// P20-032①：原 `canEquipItem 可装备性判断`（4 例）随死 API 删除一并移除。
// 它的「所有兼容槽位已被占用 → 不可装备」与真正生效的 equipment/store.ts `equipItem`
// 语义相反（替换装备本就是既有行为，旧装备自动回背包），且全仓零调用方。
// 穿戴门禁的实际行为由 test/modules/equipment/store.test.ts 的 equipItem 用例覆盖。

describe('getEquipmentBySlot 槽位查询', () => {
  it('返回指定槽位的装备', () => {
    const weapon = makeItem();
    const equipment = emptyEquipment();
    equipment.weapon1 = makeEquipped(weapon);
    expect(getEquipmentBySlot(equipment, 'weapon1')).toEqual(makeEquipped(weapon));
  });

  it('空槽位返回 null', () => {
    expect(getEquipmentBySlot(emptyEquipment(), 'weapon1')).toBeNull();
  });
});

describe('checkClassRestriction 职业限制', () => {
  it('无 classRestriction 字段时允许任何职业', () => {
    const item = makeItem({ classRestriction: undefined });
    expect(checkClassRestriction(item, 'warrior')).toBe(true);
    expect(checkClassRestriction(item, 'mage')).toBe(true);
  });

  it('classRestriction 为空数组时允许任何职业', () => {
    const item = makeItem({ classRestriction: [] });
    expect(checkClassRestriction(item, 'warrior')).toBe(true);
  });

  it('职业在限制列表中时允许', () => {
    const item = makeItem({ classRestriction: ['warrior', 'paladin'] });
    expect(checkClassRestriction(item, 'warrior')).toBe(true);
    expect(checkClassRestriction(item, 'paladin')).toBe(true);
  });

  it('职业不在限制列表中时拒绝', () => {
    const item = makeItem({ classRestriction: ['warrior'] });
    expect(checkClassRestriction(item, 'mage')).toBe(false);
  });
});

// ============================================================================
// P21-013 / 015 / 036：可穿戴门禁（穿戴 / 取池 / 掉落三侧共用的单源判据）
// ============================================================================

describe('checkEquipWearable 可穿戴门禁', () => {
  it('无等级与职业限制时任何语境都可穿戴', () => {
    const item = { levelRequirement: undefined, classRestriction: undefined };
    expect(checkEquipWearable(item, { level: 1, classId: 'hunter' })).toBeNull();
  });

  it('等级不足返回 level 原因并携带所需等级', () => {
    const item = { levelRequirement: 10 };
    expect(checkEquipWearable(item, { level: 9 })).toEqual({ reason: 'level', requiredLevel: 10 });
    // 刚好达标即可穿戴（门禁是 `<`，不是 `<=`）
    expect(checkEquipWearable(item, { level: 10 })).toBeNull();
  });

  it('levelRequirement 为 0 / null 时不做等级判定', () => {
    expect(checkEquipWearable({ levelRequirement: 0 }, { level: 1 })).toBeNull();
    expect(checkEquipWearable({ levelRequirement: null }, { level: 1 })).toBeNull();
  });

  it('职业不在限制列表返回 class 原因', () => {
    const item = { classRestriction: ['warrior'] };
    expect(checkEquipWearable(item, { level: 99, classId: 'hunter' })).toEqual({ reason: 'class' });
    expect(checkEquipWearable(item, { level: 99, classId: 'warrior' })).toBeNull();
  });

  it('语境维度缺省即该维度不参与判定（调用方须传全已知维度）', () => {
    const item = { levelRequirement: 10, classRestriction: ['warrior'] };
    // 不知道等级 → 不做等级判定；不知道职业 → 不做职业判定
    expect(checkEquipWearable(item, {})).toBeNull();
    expect(checkEquipWearable(item, { classId: 'hunter' })).toEqual({ reason: 'class' });
    expect(checkEquipWearable(item, { level: 1 })).toEqual({ reason: 'level', requiredLevel: 10 });
  });

  it('等级与职业同时不满足时优先返回等级原因', () => {
    const item = { levelRequirement: 10, classRestriction: ['warrior'] };
    expect(checkEquipWearable(item, { level: 1, classId: 'mage' })).toEqual({ reason: 'level', requiredLevel: 10 });
  });

  it('非装备物品模板（无这两个字段）不受门禁影响', () => {
    // Item 判别联合的非装备成员没有 levelRequirement / classRestriction，可直接传入
    const consumable = { name: '小治疗药水' };
    expect(checkEquipWearable(consumable, { level: 1, classId: 'hunter' })).toBeNull();
  });
});

// ============================================================================
// 套装相关测试已迁移至 test/equipment/setService.test.ts
// ============================================================================

// ============================================================================
// P3.2：双手武器联动测试
// ============================================================================

// P20-032①：原 `P3.2 双手武器联动 canEquipItem`（5 例）随死 API 删除一并移除。
// 双手武器联动的真实口径（装主手自动卸副手 / 主手双手武器时副手锁定）由下面的
// `isSlotLockedByTwoHanded` 用例组与 store.test.ts 的 equipItem 用例组覆盖，未丢失覆盖。

describe('P3.2 isSlotLockedByTwoHanded 槽位锁定查询', () => {
  /** 构造双手武器 */
  function makeTwoHandedWeapon(): EquipmentItem {
    return makeItem({
      id: 'two_handed_w',
      subtype: 'greatsword',
      grip: 'two_handed',
      slots: ['weapon1'],
      occupies: ['weapon1', 'weapon2'],
    });
  }

  it('weapon1 无装备时 weapon2 未锁定', () => {
    expect(isSlotLockedByTwoHanded(emptyEquipment(), 'weapon2')).toBe(false);
  });

  it('weapon1 装备单手武器时 weapon2 未锁定', () => {
    const equipment = emptyEquipment();
    equipment.weapon1 = makeEquipped(makeItem({ grip: 'one_handed' }));
    expect(isSlotLockedByTwoHanded(equipment, 'weapon2')).toBe(false);
  });

  it('weapon1 装备双手武器时 weapon2 被锁定', () => {
    const equipment = emptyEquipment();
    equipment.weapon1 = makeEquipped(makeTwoHandedWeapon());
    expect(isSlotLockedByTwoHanded(equipment, 'weapon2')).toBe(true);
  });

  it('非 weapon2 槽位永远不锁定', () => {
    const equipment = emptyEquipment();
    equipment.weapon1 = makeEquipped(makeTwoHandedWeapon());
    expect(isSlotLockedByTwoHanded(equipment, 'weapon1')).toBe(false);
    expect(isSlotLockedByTwoHanded(equipment, 'helm')).toBe(false);
    expect(isSlotLockedByTwoHanded(equipment, 'chest')).toBe(false);
  });
});
