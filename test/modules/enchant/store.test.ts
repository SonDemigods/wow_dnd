/**
 * @fileoverview C3 附魔 / 分解 Store 行为测试（原子性、容量、替换、二次确认前置条件）
 *
 * 采用模块 mock 隔离背包/装备/角色/日志/DB，只验证 Store 自身的编排契约。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { InventoryItem } from '@/modules/inventory';
import type { EquipmentSlot } from '@/modules/equipment';
import type { Item } from '@/modules/item';
import { LOOT_ITEMS } from '@/data/config_items';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { ENCHANT_DEFINITIONS } from '@/data/config_enchant_definitions';
import { DECONSTRUCT_RULES } from '@/data/config_deconstruct_rules';
import type { DeconstructRule } from '@/modules/enchant/types';

const SLOTS: EquipmentSlot[] = ['weapon1', 'weapon2', 'helm', 'chest', 'gloves', 'legs', 'boots'];
let rngSuccess = true;

const inventoryStoreMock = {
  inventory: [] as InventoryItem[],
  itemTemplates: new Map<string, Item>(),
  getEntryAt(index: number) {
    return inventoryStoreMock.inventory[index] ?? null;
  },
  commitItems: vi.fn(async (next: InventoryItem[]) => {
    inventoryStoreMock.inventory = next.map(item => ({ ...item }));
    return true;
  }),
  flushPersist: vi.fn(async () => undefined),
};

const equipmentStoreMock = {
  equipment: Object.fromEntries(SLOTS.map(slot => [slot, null])) as Record<EquipmentSlot, unknown>,
  equippedEnchantModifiers: [],
};

const characterStoreMock = {
  currentCharacterId: 'char-1',
  gold: 10000,
  spendGold: vi.fn(async (amount: number) => {
    if (characterStoreMock.gold < amount) return false;
    characterStoreMock.gold -= amount;
    return true;
  }),
};

vi.mock('@/modules/inventory', () => ({ useInventoryStore: () => inventoryStoreMock }));
vi.mock('@/modules/equipment', () => ({
  ALL_EQUIPMENT_SLOTS: ['weapon1', 'weapon2', 'helm', 'chest', 'gloves', 'legs', 'boots'],
  useEquipmentStore: () => equipmentStoreMock,
}));
vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterStoreMock }));
vi.mock('@/modules/log', () => ({
  useLogStore: () => ({ addLogEntry: vi.fn(async () => undefined) }),
  generateLogId: () => 'log-1',
}));
vi.mock('@/modules/enchant/db', () => ({
  enchantDbService: {
    getEnchantDefinitions: vi.fn(async () => []),
    getDeconstructRules: vi.fn(async () => []),
    saveEnchantDefinitions: vi.fn(async () => undefined),
    saveDeconstructRules: vi.fn(async () => undefined),
  },
}));
vi.mock('@/utils/rng', () => ({
  defaultRng: { bool: () => rngSuccess },
}));

import { useEnchantStore } from '@/modules/enchant/store';

const sword = EQUIPMENT_ITEMS.find(i => i.rarity === 'common' && i.value >= 6)!;
const rareSword = EQUIPMENT_ITEMS.find(i => i.rarity === 'rare')!;
const scroll = LOOT_ITEMS.find(i => i.id === 'enchant_scroll_minor')!;
const defMinor = ENCHANT_DEFINITIONS.find(d => d.id === 'ench_sharp_1')!;
const defGuard = ENCHANT_DEFINITIONS.find(d => d.id === 'ench_guard_1')!;

function reset(items: InventoryItem[]): void {
  inventoryStoreMock.inventory = items.map(item => ({ ...item }));
  equipmentStoreMock.equipment = Object.fromEntries(SLOTS.map(slot => [slot, null]));
  characterStoreMock.gold = 10000;
  inventoryStoreMock.commitItems.mockClear();
  inventoryStoreMock.flushPersist.mockClear();
  characterStoreMock.spendGold.mockClear();
  rngSuccess = true;
}

function makeStore() {
  setActivePinia(createPinia());
  const store = useEnchantStore();
  store.definitions = [defMinor, defGuard];
  store.deconstructRules = [...DECONSTRUCT_RULES];
  return store;
}

describe('附魔执行（DES-010）', () => {
  beforeEach(() => {
    inventoryStoreMock.itemTemplates = new Map([...LOOT_ITEMS, ...EQUIPMENT_ITEMS].map(i => [i.id, i as Item]));
  });

  it('成功：扣凭据 + 写附魔快照 + 扣金币 + 一次整表提交', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 2 }]);
    const store = makeStore();
    const result = await store.enchantByIndex(0, defMinor.id);

    expect(result.ok).toBe(true);
    expect(inventoryStoreMock.inventory[0].enchant?.defId).toBe(defMinor.id);
    expect(inventoryStoreMock.inventory[0].instanceId).toBeTruthy();
    expect(inventoryStoreMock.inventory[1].count).toBe(1);
    expect(characterStoreMock.gold).toBe(10000 - defMinor.goldCost);
    expect(inventoryStoreMock.commitItems).toHaveBeenCalledTimes(1);
  });

  it('失败：仍然消耗凭据、不扣金币、不写附魔（REQ-002-7 / REQ-005-4）', async () => {
    rngSuccess = false;
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 1 }]);
    const store = makeStore();
    store.definitions = [{ ...defMinor, successRate: 0 }];
    const result = await store.enchantByIndex(0, defMinor.id);

    expect(result).toMatchObject({ ok: false, code: 'E_ENCHANT_ROLL_FAILED' });
    expect(inventoryStoreMock.inventory[0].enchant).toBeUndefined();
    expect(inventoryStoreMock.inventory.find(i => i.itemId === scroll.id)).toBeUndefined();
    expect(characterStoreMock.spendGold).not.toHaveBeenCalled();
  });

  it('替换：再次附魔覆盖旧附魔，只保留一条（DQ-004 A）', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 2 }]);
    const store = makeStore();
    await store.enchantByIndex(0, defMinor.id);
    const second = await store.enchantByIndex(0, defGuard.id);

    expect(second.ok).toBe(true);
    expect(inventoryStoreMock.inventory[0].enchant?.defId).toBe(defGuard.id);
    expect(inventoryStoreMock.inventory[0].enchant?.name).toBe(defGuard.name);
  });

  it('已穿戴的同一实例 → 拒绝（REQ-008-3）', async () => {
    reset([{ itemId: sword.id, count: 1, instanceId: 'i-1' }, { itemId: scroll.id, count: 1 }]);
    equipmentStoreMock.equipment.weapon1 = {
      item: sword,
      equippedAt: 1,
      instance: { instanceId: 'i-1', enchant: null },
    };
    const store = makeStore();
    const result = await store.enchantByIndex(0, defMinor.id);
    expect(result).toMatchObject({ ok: false, code: 'E_ITEM_EQUIPPED' });
    expect(inventoryStoreMock.commitItems).not.toHaveBeenCalled();
  });

  it('凭据不足 / 金币不足：不产生任何写操作', async () => {
    reset([{ itemId: sword.id, count: 1 }]);
    const store = makeStore();
    expect(await store.enchantByIndex(0, defMinor.id)).toMatchObject({ code: 'E_ENCHANT_MATERIAL_MISSING' });

    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 1 }]);
    characterStoreMock.gold = 0;
    expect(await store.enchantByIndex(0, defMinor.id)).toMatchObject({ code: 'E_ENCHANT_GOLD_NOT_ENOUGH' });
    expect(inventoryStoreMock.commitItems).not.toHaveBeenCalled();
  });

  it('金币并发扣款失败：整笔回滚（凭据与附魔都不留）', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 1 }]);
    characterStoreMock.spendGold.mockResolvedValueOnce(false);
    const store = makeStore();
    const result = await store.enchantByIndex(0, defMinor.id);
    expect(result).toMatchObject({ ok: false, code: 'E_ENCHANT_GOLD_NOT_ENOUGH' });
    expect(inventoryStoreMock.inventory[1].count).toBe(1);
    expect(inventoryStoreMock.inventory[0].enchant).toBeUndefined();
  });

  it('T-35 防连点：首笔未结算时第二次提交 → E_OPERATION_IN_PROGRESS，只消耗一套资源', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 2 }]);
    const store = makeStore();
    // 两笔在同一同步轮发起，第二笔命中 in-flight 守卫
    const [first, second] = await Promise.all([
      store.enchantByIndex(0, defMinor.id),
      store.enchantByIndex(0, defMinor.id),
    ]);

    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, code: 'E_OPERATION_IN_PROGRESS' });
    expect(inventoryStoreMock.commitItems).toHaveBeenCalledTimes(1);
    expect(inventoryStoreMock.inventory[1].count).toBe(1);
    expect(characterStoreMock.gold).toBe(10000 - defMinor.goldCost);
  });

  it('T-06 凭据仅 1 份时连续 3 次提交 → 只有第 1 次成功，凭据 -1、金币 -G', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 1 }]);
    const store = makeStore();
    const results: Awaited<ReturnType<typeof store.enchantByIndex>>[] = [];
    for (let i = 0; i < 3; i++) {
      results.push(await store.enchantByIndex(0, defMinor.id));
    }

    expect(results[0].ok).toBe(true);
    expect(results[1]).toMatchObject({ ok: false, code: 'E_ENCHANT_MATERIAL_MISSING' });
    expect(results[2]).toMatchObject({ ok: false, code: 'E_ENCHANT_MATERIAL_MISSING' });
    expect(inventoryStoreMock.inventory.find(i => i.itemId === scroll.id)).toBeUndefined();
    expect(characterStoreMock.gold).toBe(10000 - defMinor.goldCost);
  });
});

describe('分解执行（DES-011）', () => {
  beforeEach(() => {
    inventoryStoreMock.itemTemplates = new Map([...LOOT_ITEMS, ...EQUIPMENT_ITEMS].map(i => [i.id, i as Item]));
  });

  it('原子性：一次整表提交，移除装备并写入产物', async () => {
    reset([{ itemId: rareSword.id, count: 1 }, { itemId: 'magic_dust', count: 1 }]);
    const store = makeStore();
    const result = await store.deconstructByIndex(0);

    expect(result.ok).toBe(true);
    expect(inventoryStoreMock.inventory.find(i => i.itemId === rareSword.id)).toBeUndefined();
    expect(inventoryStoreMock.inventory.find(i => i.itemId === 'magic_dust')!.count).toBeGreaterThan(1);
    expect(inventoryStoreMock.commitItems).toHaveBeenCalledTimes(1);
  });

  it('容量按槽位预检：满包 + 需要 2 格产物 → 拒绝且背包不变', async () => {
    const rule: DeconstructRule = {
      id: 'rare',
      returnRatio: 70,
      materials: [
        { itemId: 'magic_dust', value: 8 },
        { itemId: 'primal_water', value: 88 },
      ],
      enabled: true,
    };
    const filler: InventoryItem[] = Array.from({ length: 49 }, () => ({ itemId: 'crystal_shard', count: 1 }));
    reset([{ itemId: rareSword.id, count: 1 }, ...filler]);
    const store = makeStore();
    store.deconstructRules = [rule];
    const before = JSON.stringify(inventoryStoreMock.inventory);

    const result = await store.deconstructByIndex(0);
    expect(result).toMatchObject({ ok: false, code: 'E_INVENTORY_FULL' });
    expect(JSON.stringify(inventoryStoreMock.inventory)).toBe(before);
    expect(inventoryStoreMock.commitItems).not.toHaveBeenCalled();
  });

  it('已穿戴 → 拒绝，且不提交', async () => {
    reset([{ itemId: rareSword.id, count: 1, instanceId: 'i-2' }]);
    equipmentStoreMock.equipment.weapon1 = {
      item: rareSword,
      equippedAt: 1,
      instance: { instanceId: 'i-2', enchant: null },
    };
    const store = makeStore();
    expect(await store.deconstructByIndex(0)).toMatchObject({ code: 'E_ITEM_EQUIPPED' });
    expect(inventoryStoreMock.commitItems).not.toHaveBeenCalled();
  });

  it('批量分解：逐件结算，无效索引不影响有效件', async () => {
    reset([{ itemId: rareSword.id, count: 1 }, { itemId: sword.id, count: 1 }]);
    const store = makeStore();
    const result = await store.batchDeconstruct([0, 1, 99]);
    expect(result.successCount).toBe(2);
    expect(result.failureCount).toBe(1);
  });

  it('无规则 → E_DECONSTRUCT_RULE_MISSING', async () => {
    reset([{ itemId: sword.id, count: 1 }]);
    const store = makeStore();
    store.deconstructRules = [];
    expect(await store.deconstructByIndex(0)).toMatchObject({ code: 'E_DECONSTRUCT_RULE_MISSING' });
  });
});

describe('BUG-001：老档无实例的同名装备不得误判为已穿戴', () => {
  beforeEach(() => {
    inventoryStoreMock.itemTemplates = new Map([...LOOT_ITEMS, ...EQUIPMENT_ITEMS].map(i => [i.id, i as Item]));
  });

  it('槽位老档无 instance + 背包同名装备 → 附魔放行（不再 E_ITEM_EQUIPPED）', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 1 }]);
    // 老档：已穿戴但槽位没有 instance 字段
    equipmentStoreMock.equipment.weapon1 = { item: sword, equippedAt: 1 };
    const store = makeStore();

    const result = await store.enchantByIndex(0, defMinor.id);

    expect(result.ok).toBe(true);
    expect(inventoryStoreMock.inventory[0].enchant?.defId).toBe(defMinor.id);
  });

  it('槽位老档无 instance + 背包同名装备 → 分解放行', async () => {
    reset([{ itemId: rareSword.id, count: 1 }]);
    equipmentStoreMock.equipment.weapon1 = { item: rareSword, equippedAt: 1 };
    const store = makeStore();

    const result = await store.deconstructByIndex(0);

    expect(result.ok).toBe(true);
    expect(inventoryStoreMock.inventory.find(i => i.itemId === rareSword.id)).toBeUndefined();
  });

  it('槽位已有实例但背包条目无实例（同名）→ 仍是两件，放行', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 1 }]);
    equipmentStoreMock.equipment.weapon1 = {
      item: sword,
      equippedAt: 1,
      instance: { instanceId: 'i-equipped', enchant: null },
    };
    const store = makeStore();

    expect(await store.enchantByIndex(0, defMinor.id)).toMatchObject({ ok: true });
  });
});

describe('BUG-004：进行中键以 characterId 为前缀（DD §5.7）', () => {
  beforeEach(() => {
    inventoryStoreMock.itemTemplates = new Map([...LOOT_ITEMS, ...EQUIPMENT_ITEMS].map(i => [i.id, i as Item]));
  });

  it('同角色同槽位进行中 → isPending 命中；切角色后不再命中同一键', async () => {
    reset([{ itemId: sword.id, count: 1 }, { itemId: scroll.id, count: 2 }]);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    inventoryStoreMock.commitItems.mockImplementationOnce(async (next: InventoryItem[]) => {
      await gate;
      inventoryStoreMock.inventory = next.map(item => ({ ...item }));
      return true;
    });
    const store = makeStore();

    const first = store.enchantByIndex(0, defMinor.id);
    expect(store.isPending(0)).toBe(true);
    // 切到另一角色：同一背包下标不是同一操作键
    characterStoreMock.currentCharacterId = 'char-2';
    expect(store.isPending(0)).toBe(false);
    characterStoreMock.currentCharacterId = 'char-1';
    expect(store.isPending(0)).toBe(true);

    release();
    expect((await first).ok).toBe(true);
    expect(store.isPending(0)).toBe(false);
  });
});
