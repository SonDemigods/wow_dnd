/**
 * @fileoverview 背包模块数据层（inventory/db.ts）内存级 CRUD 测试
 *
 * 使用 fake-indexeddb 在内存中真实执行 Dexie 操作，覆盖：
 *  - saveInventory / getInventory / deleteInventory：背包表 char_inventory 的 CRUD
 *  - saveItemTemplate / getItemTemplate / getAllItemTemplates / deleteItemTemplate：
 *    物品模板表 config_items 的 CRUD + mapToItem 字段映射
 *  - toRawData 去响应式包装（避免 DataCloneError）
 *  - 空数据兜底：getInventory 角色不存在时返回 []
 *  - P15-312：kind='equipment' 行的存读往返（bonus 保留、slots/grip 按 subtype 派生、
 *    脏 subtype 退回 material）
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'` 注入 IndexedDB shim
 *  - beforeEach 清空 char_inventory 与 config_items 两张表，避免用例间污染
 *  - 不 mock db service，确保 put/get/delete/toArray 真实执行
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { inventoryDbService } from '@/modules/inventory/db';
import { db } from '@/modules/data/core';
import type { Item, InventoryItem, ConsumableItem, EquipmentItem } from '@/modules/inventory/types';

// ==================== 测试数据构造 helper ====================

function makeItem(o: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    name: '回复药水',
    kind: 'consumable',
    subtype: 'potion',
    rarity: 'common',
    icon: 'game-icons:potion',
    description: '恢复 50 点生命',
    value: 10,
    stackable: true,
    consumable: true,
    effects: [],
    useMode: 'instant',
    capabilities: ['describable', 'usable', 'stackable', 'sellable'],
    ...o,
  } as Item;
}

function makeInventoryItem(itemId: string, count: number): InventoryItem {
  return { itemId, count };
}

/** P15-312：装备条目构造器（用于验证 kind='equipment' 的存读往返） */
function makeEquipmentItem(o: Partial<EquipmentItem> = {}): EquipmentItem {
  return {
    id: 'equip-1',
    name: '铁剑',
    kind: 'equipment',
    subtype: 'sword',
    grip: 'one_handed',
    rarity: 'rare',
    icon: 'game-icons:broadsword',
    description: '一把铁剑',
    value: 100,
    stackable: false,
    consumable: false,
    bonus: { str: 5 },
    slots: ['weapon1', 'weapon2'],
    occupies: ['weapon1'],
    capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
    ...o,
  } as EquipmentItem;
}

// ==================== 测试用例 ====================

describe('InventoryDbService - 背包数据层（fake-indexeddb 真实 CRUD）', () => {
  beforeEach(async () => {
    await Promise.all([
      db.char_inventory.clear(),
      db.config_items.clear(),
    ]);
  });

  // -------------------- P14-405：mapToItem 脏数据白名单校验 --------------------

  describe('mapToItem：rarity/subtype 脏数据校验（P14-405）', () => {
    /** 以脏数据直接写入 config_items，绕过 saveItemTemplate 的正常字段 */
    async function putRawItem(o: Record<string, unknown>): Promise<void> {
      await db.config_items.put({
        id: 'raw-1',
        name: '脏数据物品',
        type: 'potion',
        rarity: 'common',
        level: 1,
        icon: 'icon',
        description: '',
        bonus: {},
        effect: null,
        value: 0,
        stackable: true,
        consumable: true,
        template: null,
        levelRequirement: null,
        capabilities: [],
        ...o,
      });
    }

    it('非法 rarity 回退为 common，不将脏值带入运行时', async () => {
      await putRawItem({ id: 'dirty-rarity', kind: 'material', rarity: 'raee' });
      const result = await inventoryDbService.getItemTemplate('dirty-rarity');
      expect(result!.rarity).toBe('common');
    });

    it('合法 rarity 原样保留', async () => {
      await putRawItem({ id: 'ok-rarity', kind: 'material', rarity: 'epic' });
      const result = await inventoryDbService.getItemTemplate('ok-rarity');
      expect(result!.rarity).toBe('epic');
    });

    it('非法消耗品 subtype 回退为 potion', async () => {
      await putRawItem({ id: 'dirty-subtype', kind: 'consumable', subtype: 'cake', effects: [] });
      const result = await inventoryDbService.getItemTemplate('dirty-subtype');
      expect(result!.kind).toBe('consumable');
      expect((result as ConsumableItem).subtype).toBe('potion');
    });

    it('合法消耗品 subtype 原样保留', async () => {
      await putRawItem({ id: 'ok-subtype', kind: 'consumable', subtype: 'scroll', effects: [] });
      const result = await inventoryDbService.getItemTemplate('ok-subtype');
      expect((result as ConsumableItem).subtype).toBe('scroll');
    });

    it('货币 subtype 脏值不回传，恒为 gold', async () => {
      await putRawItem({ id: 'dirty-currency', kind: 'currency', subtype: 'gem' });
      const result = await inventoryDbService.getItemTemplate('dirty-currency');
      expect(result!.kind).toBe('currency');
      expect((result as { subtype: string }).subtype).toBe('gold');
    });
  });

  // -------------------- P15-312：mapToItem 的 equipment 分支 --------------------

  describe('mapToItem：equipment 分支存读往返（P15-312）', () => {
    /** 以脏数据直接写入 config_items，模拟后台/手改出来的装备行 */
    async function putRawEquipment(o: Record<string, unknown>): Promise<void> {
      await db.config_items.put({
        id: 'raw-equip',
        name: '脏装备行',
        type: 'weapon',
        rarity: 'rare',
        level: 1,
        icon: 'icon',
        description: '',
        bonus: {},
        effect: null,
        value: 0,
        stackable: false,
        consumable: false,
        template: null,
        levelRequirement: null,
        capabilities: ['describable', 'equippable'],
        ...o,
      });
    }

    // P15-312-1：写库允许 kind='equipment'，读回不得再兜底成 material
    it('装备模板保存后读回仍是 equipment，bonus 与派生的 slots/grip 不丢失', async () => {
      // Arrange
      const equip = makeEquipmentItem({ id: 'sword-1', subtype: 'sword', bonus: { str: 5, dex: 2 } });

      // Act
      await inventoryDbService.saveItemTemplate(equip);
      const result = await inventoryDbService.getItemTemplate('sword-1');

      // Assert：判别字段与装备专有字段完整保留
      expect(result).not.toBeNull();
      expect(result!.kind).toBe('equipment');
      expect(result!.stackable).toBe(false);
      expect(result!.capabilities).toEqual(['describable', 'equippable', 'sellable', 'enchantable']);
      if (result?.kind === 'equipment') {
        expect(result.subtype).toBe('sword');
        expect(result.grip).toBe('one_handed');
        expect(result.bonus).toEqual({ str: 5, dex: 2 });
        expect(result.slots).toEqual(['weapon1', 'weapon2']);
        // config_items 未持久化 occupies，读回按 subtype 派生（plan.md §3.8 单一来源口径）
        expect(result.occupies).toEqual(['weapon1', 'weapon2']);
      }
    });

    // P15-312-2：双手武器的 grip/occupies 由 subtype 派生，占主+副两槽
    it('双手武器（staff）读回 grip=two_handed 且 occupies 含 weapon1+weapon2', async () => {
      // Arrange
      await inventoryDbService.saveItemTemplate(
        makeEquipmentItem({ id: 'staff-1', subtype: 'staff', grip: 'two_handed', slots: ['weapon1'], occupies: ['weapon1', 'weapon2'] })
      );

      // Act
      const result = await inventoryDbService.getItemTemplate('staff-1');

      // Assert
      expect(result?.kind).toBe('equipment');
      if (result?.kind === 'equipment') {
        expect(result.subtype).toBe('staff');
        expect(result.grip).toBe('two_handed');
        expect(result.slots).toEqual(['weapon1']);
        expect(result.occupies).toEqual(['weapon1', 'weapon2']);
      }
    });

    // P15-312-3：装备子类非法时退回原 material 兜底，不伪造可装备条目
    it('kind=equipment 但 subtype 为脏值时回退为 material', async () => {
      // Arrange
      await putRawEquipment({ id: 'dirty-equip', kind: 'equipment', subtype: 'ring' });

      // Act
      const result = await inventoryDbService.getItemTemplate('dirty-equip');

      // Assert
      expect(result!.kind).toBe('material');
      expect((result as { stackable: boolean }).stackable).toBe(true);
      expect((result as { effects: unknown[] }).effects).toEqual([]);
    });

    // P15-312-4：后台直改的装备行（bonus 已落库）读回保留属性加成
    it('后台直改的装备行保留 DB 中的 bonus', async () => {
      // Arrange
      await putRawEquipment({ id: 'raw-bonus', kind: 'equipment', subtype: 'chest', bonus: { str: 9 } });

      // Act
      const result = await inventoryDbService.getItemTemplate('raw-bonus');

      // Assert：护甲子类无 grip，slots 由 subtype 派生为单一部位槽
      expect(result?.kind).toBe('equipment');
      if (result?.kind === 'equipment') {
        expect(result.bonus).toEqual({ str: 9 });
        expect(result.grip).toBeUndefined();
        expect(result.slots).toEqual(['chest']);
      }
    });
  });

  // -------------------- 背包表 char_inventory --------------------

  describe('saveInventory / getInventory：背包读写', () => {
    it('保存背包后可读回完整物品列表', async () => {
      const items = [
        makeInventoryItem('potion', 5),
        makeInventoryItem('sword', 1),
      ];
      await inventoryDbService.saveInventory('char-1', items);

      const result = await inventoryDbService.getInventory('char-1');
      expect(result).toEqual(items);
    });

    it('覆盖保存：相同 characterId 再次保存，新数据替换旧数据', async () => {
      await inventoryDbService.saveInventory('char-1', [makeInventoryItem('a', 1)]);
      await inventoryDbService.saveInventory('char-1', [makeInventoryItem('b', 2)]);

      const result = await inventoryDbService.getInventory('char-1');
      expect(result).toEqual([makeInventoryItem('b', 2)]);
      expect(result).toHaveLength(1);
    });

    it('多角色并存：不同 characterId 各自独立', async () => {
      await inventoryDbService.saveInventory('char-1', [makeInventoryItem('a', 1)]);
      await inventoryDbService.saveInventory('char-2', [makeInventoryItem('b', 2)]);

      expect(await inventoryDbService.getInventory('char-1')).toEqual([makeInventoryItem('a', 1)]);
      expect(await inventoryDbService.getInventory('char-2')).toEqual([makeInventoryItem('b', 2)]);
    });

    it('角色不存在时 getInventory 返回空数组（不返回 null）', async () => {
      const result = await inventoryDbService.getInventory('non-existent');
      expect(result).toEqual([]);
    });

    it('空 items 数组也可正常保存', async () => {
      await inventoryDbService.saveInventory('char-1', []);
      const result = await inventoryDbService.getInventory('char-1');
      expect(result).toEqual([]);
    });

    it('直接通过 Dexie 验证写入字段含 updatedAt 时间戳', async () => {
      await inventoryDbService.saveInventory('char-1', [makeInventoryItem('a', 1)]);
      const raw = await db.char_inventory.get('char-1');
      expect(raw).toBeDefined();
      expect(raw!.characterId).toBe('char-1');
      expect(raw!.updatedAt).toBeTypeOf('number');
      expect(raw!.items).toEqual([makeInventoryItem('a', 1)]);
    });

    it('data.items 不是数组时返回空数组（类型守卫兜底）', async () => {
      // 直接写入损坏的数据（items 字段为字符串）
      await db.char_inventory.put({
        characterId: 'corrupt-str',
        items: 'not-an-array' as unknown as InventoryItem[],
        updatedAt: Date.now()
      });
      const result = await inventoryDbService.getInventory('corrupt-str');
      expect(result).toEqual([]);
    });

    it('data.items 为 null 时返回空数组', async () => {
      await db.char_inventory.put({
        characterId: 'corrupt-null',
        items: null as unknown as InventoryItem[],
        updatedAt: Date.now()
      });
      const result = await inventoryDbService.getInventory('corrupt-null');
      expect(result).toEqual([]);
    });
  });

  describe('deleteInventory：删除背包', () => {
    it('删除已存在记录后，再读返回空数组', async () => {
      await inventoryDbService.saveInventory('char-1', [makeInventoryItem('a', 1)]);
      expect(await inventoryDbService.getInventory('char-1')).toHaveLength(1);

      await inventoryDbService.deleteInventory('char-1');
      expect(await inventoryDbService.getInventory('char-1')).toEqual([]);
    });

    it('删除不存在的记录不抛错', async () => {
      await expect(inventoryDbService.deleteInventory('non-existent')).resolves.toBeUndefined();
    });

    it('删除某角色背包不影响其他角色', async () => {
      await inventoryDbService.saveInventory('char-1', [makeInventoryItem('a', 1)]);
      await inventoryDbService.saveInventory('char-2', [makeInventoryItem('b', 2)]);

      await inventoryDbService.deleteInventory('char-1');
      expect(await inventoryDbService.getInventory('char-1')).toEqual([]);
      expect(await inventoryDbService.getInventory('char-2')).toEqual([makeInventoryItem('b', 2)]);
    });
  });

  // -------------------- 物品模板表 config_items --------------------

  describe('saveItemTemplate / getItemTemplate：模板读写与字段映射', () => {
    it('保存模板后可读回，字段类型被 mapToItem 正确转换', async () => {
      const item = makeItem({
        id: 'potion-hp',
        name: '治疗药水',
        rarity: 'common',
        // P3.3：旧 type/effect/bonus 三字段统一为 kind/subtype/effects[]
        // health_restore 即时效果 + stat 属性加成（旧 bonus）合并为 effects 数组
        effects: [
          { type: 'health_restore', value: 50 },
          { type: 'stat', value: { str: 5 } },
        ],
        levelRequirement: 5,
      });
      await inventoryDbService.saveItemTemplate(item);

      const result = await inventoryDbService.getItemTemplate('potion-hp');
      expect(result).not.toBeNull();
      expect(result!.id).toBe('potion-hp');
      expect(result!.name).toBe('治疗药水');
      expect(result!.kind).toBe('consumable');
      expect(result!.rarity).toBe('common');
      // 判别联合收窄：kind === 'consumable' 后可安全访问 subtype/effects/consumable
      expect((result as ConsumableItem).subtype).toBe('potion');
      expect((result as ConsumableItem).effects).toEqual([
        { type: 'health_restore', value: 50 },
        { type: 'stat', value: { str: 5 } },
      ]);
      expect((result as ConsumableItem).consumable).toBe(true);
      expect(result!.levelRequirement).toBe(5);
    });

    it('物品不存在时 getItemTemplate 返回 null', async () => {
      const result = await inventoryDbService.getItemTemplate('non-existent');
      expect(result).toBeNull();
    });

    it('可选字段缺失时使用默认值（bonus={}、consumable=undefined、levelRequirement=undefined）', async () => {
      // P3.3：旧 type='misc' 在 mapToItem 中兜底为 material（misc 类型不在 config_items 表）
      // material 的字面量字段：stackable=true、consumable=false、effects=[]
      const item: Item = {
        id: 'plain',
        name: '普通物品',
        kind: 'material',
        rarity: 'common',
        icon: 'icon',
        description: '',
        value: 0,
        stackable: true,
        consumable: false,
        effects: [],
        capabilities: ['describable', 'stackable', 'sellable'],
      };
      await inventoryDbService.saveItemTemplate(item);

      const result = await inventoryDbService.getItemTemplate('plain');
      expect(result).not.toBeNull();
      expect(result!.kind).toBe('material');
      // material 的字面量默认值：consumable=false、effects=[]
      expect((result as { consumable: boolean }).consumable).toBe(false);
      expect((result as { effects: unknown[] }).effects).toEqual([]);
      // levelRequirement 为可选字段，未设置时为 undefined（mapToItem 用 ?? 兜底）
      expect(result!.levelRequirement).toBeUndefined();
    });

    it('levelRequirement=0 时保留 0（用 ?? 而非 ||，避免误判为 falsy）', async () => {
      const item = makeItem({ id: 'zero-req', levelRequirement: 0 });
      await inventoryDbService.saveItemTemplate(item);

      const result = await inventoryDbService.getItemTemplate('zero-req');
      expect(result!.levelRequirement).toBe(0);
    });

    it('bonus 为 null 时 mapToItem 返回空对象作为 bonus（|| 兜底）', async () => {
      // 直接写入 bonus 为 null 的损坏数据，验证 mapToItem 的 || {} 兜底
      // P3.3：新模型下旧 bonus 字段被合并到 effects[]（stat 类型效果），
      // bonus=null 时不推入 effects，最终 effects 为空数组（兼容旧"空 bonus"语义）
      await db.config_items.put({
        id: 'null-bonus',
        name: '无加成物品',
        type: 'misc',
        rarity: 'common',
        level: 1,
        icon: 'icon',
        description: '',
        bonus: null as unknown as Record<string, number>,
        effect: null,
        value: 0,
        stackable: false,
        consumable: false,
        template: null,
        levelRequirement: null,
        capabilities: ['describable', 'stackable', 'sellable'],
      });
      const result = await inventoryDbService.getItemTemplate('null-bonus');
      expect(result).not.toBeNull();
      // misc 类型在 mapToItem 中兜底为 material，effects 为空数组（替代旧"bonus={}"语义）
      expect(result!.kind).toBe('material');
      expect((result as { effects: unknown[] }).effects).toEqual([]);
    });

    it('覆盖保存：相同 ID 再次保存，新数据替换旧数据', async () => {
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'dup', name: '旧' }));
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'dup', name: '新' }));

      const result = await inventoryDbService.getItemTemplate('dup');
      expect(result!.name).toBe('新');
    });
  });

  describe('getAllItemTemplates：批量读取', () => {
    it('空表返回空数组', async () => {
      const result = await inventoryDbService.getAllItemTemplates();
      expect(result).toEqual([]);
    });

    it('多模板时全部返回，且字段被 mapToItem 转换', async () => {
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'a', name: 'A' }));
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'b', name: 'B' }));
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'c', name: 'C' }));

      const result = await inventoryDbService.getAllItemTemplates();
      expect(result).toHaveLength(3);
      const ids = result.map(i => i.id).sort();
      expect(ids).toEqual(['a', 'b', 'c']);
    });
  });

  describe('deleteItemTemplate：删除模板', () => {
    it('删除已存在模板后，getItemTemplate 返回 null', async () => {
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'del' }));
      expect(await inventoryDbService.getItemTemplate('del')).not.toBeNull();

      await inventoryDbService.deleteItemTemplate('del');
      expect(await inventoryDbService.getItemTemplate('del')).toBeNull();
    });

    it('删除不影响其他模板', async () => {
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'a' }));
      await inventoryDbService.saveItemTemplate(makeItem({ id: 'b' }));

      await inventoryDbService.deleteItemTemplate('a');
      expect(await inventoryDbService.getItemTemplate('a')).toBeNull();
      expect(await inventoryDbService.getItemTemplate('b')).not.toBeNull();
      expect(await inventoryDbService.getAllItemTemplates()).toHaveLength(1);
    });

    it('删除不存在的模板不抛错', async () => {
      await expect(inventoryDbService.deleteItemTemplate('non-existent')).resolves.toBeUndefined();
    });
  });
});
