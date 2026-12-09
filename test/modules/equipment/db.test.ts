/**
 * @fileoverview 装备模块数据层（equipment/db.ts）内存级 CRUD 测试
 *
 * 使用 fake-indexeddb 在内存中真实执行 Dexie 操作，覆盖：
 *  - saveEquipment / getEquipment / deleteEquipment：装备表 char_equipment 的 CRUD
 *  - saveEquipmentTemplate / getEquipmentTemplate / getAllEquipmentTemplates / deleteEquipmentTemplate：
 *    装备模板表 config_equipment_items 的 CRUD + mapTemplateToEquipmentItem 字段映射
 *  - 空数据兜底：getEquipment 角色不存在时返回全 null 的默认槽位映射
 *  - P19-016：getAppliedSetBonuses 套装加成快照的落库读回与旧存档 null 口径
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'` 注入 IndexedDB shim
 *  - beforeEach 清空 char_equipment 与 config_equipment_items 两张表
 *  - 不 mock db service，确保 put/get/delete/toArray 真实执行
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { equipmentDbService } from '@/modules/equipment/db';
import { db } from '@/modules/data/core';
import { errorReporter } from '@/utils/errorReport';
import { createEmptySlotMap } from '@/modules/equipment/service';
import type { AppliedSetBonus, EquipmentItem, EquipmentSlot } from '@/modules/equipment/types';
import { isReactive, reactive } from 'vue';

// ==================== 测试数据构造 helper ====================

function makeEquipmentItem(o: Partial<EquipmentItem> = {}): EquipmentItem {
  return {
    id: 'eq-1',
    name: '铁剑',
    // P3.3：判别联合字面量（装备恒为 kind='equipment'，非消耗品）
    kind: 'equipment',
    subtype: 'sword',
    grip: 'one_handed',
    rarity: 'common',
    icon: 'game-icons:sword',
    description: '一把普通的铁剑',
    value: 50,
    stackable: false,
    consumable: false,
    slots: ['weapon1'],
    occupies: ['weapon1'],
    bonus: { str: 3 },
    levelRequirement: 1,
    capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
    ...o,
  } as EquipmentItem;
}

function makeEmptyEquipment(): Record<EquipmentSlot, string | null> {
  return createEmptySlotMap<string | null>(null);
}

// ==================== 测试用例 ====================

describe('EquipmentDbService - 装备数据层（fake-indexeddb 真实 CRUD）', () => {
  beforeEach(async () => {
    await Promise.all([
      db.char_equipment.clear(),
      db.config_equipment_items.clear(),
    ]);
  });

  // -------------------- char_equipment 表 --------------------

  describe('saveEquipment / getEquipment：装备槽位读写', () => {
    it('保存装备后可读回完整槽位映射', async () => {
      const equipment: Record<EquipmentSlot, string | null> = {
        ...makeEmptyEquipment(),
        weapon1: 'sword-1',
        helm: 'helmet-1',
      };
      await equipmentDbService.saveEquipment('char-1', equipment);

      const result = await equipmentDbService.getEquipment('char-1');
      expect(result).toEqual(equipment);
      expect(result.weapon1).toBe('sword-1');
      expect(result.helm).toBe('helmet-1');
      expect(result.weapon2).toBeNull();
      expect(result.boots).toBeNull();
    });

    it('角色不存在时 getEquipment 返回默认全 null 槽位映射（不返回 null）', async () => {
      const result = await equipmentDbService.getEquipment('non-existent');
      expect(result).toEqual(makeEmptyEquipment());
      expect(Object.keys(result)).toHaveLength(7);
      expect(result.weapon1).toBeNull();
      expect(result.boots).toBeNull();
    });

    // P19-016：套装加成快照随装备落库，读档才能按存档侧基线做双向 diff
    it('saveEquipment 带套装加成快照后可读回；不带该字段时返回 null（旧存档口径）', async () => {
      const snapshot = [
        { setId: 'set_a', stat: 'str' as const, value: 8, requiredPieces: 2, tierIndex: 0 },
      ];

      await equipmentDbService.saveEquipment('char_snap', makeEmptyEquipment(), snapshot);
      expect(await equipmentDbService.getAppliedSetBonuses('char_snap')).toEqual(snapshot);

      // 旧口径写入（无第三参数）→ 记录存在但没有该字段，必须回 null 而非空数组，
      // 调用方据此区分「旧存档无从重算」与「快照确实为空」
      await equipmentDbService.saveEquipment('char_legacy', makeEmptyEquipment());
      expect(await equipmentDbService.getAppliedSetBonuses('char_legacy')).toBeNull();
    });

    it('角色无装备记录时 getAppliedSetBonuses 返回 null', async () => {
      expect(await equipmentDbService.getAppliedSetBonuses('non-existent-snap')).toBeNull();
    });

    it('覆盖保存：相同 characterId 再次保存，新数据替换旧数据', async () => {
      const eq1 = { ...makeEmptyEquipment(), weapon1: 'old-sword' };
      const eq2 = { ...makeEmptyEquipment(), weapon1: 'new-sword' };
      await equipmentDbService.saveEquipment('char-1', eq1);
      await equipmentDbService.saveEquipment('char-1', eq2);

      const result = await equipmentDbService.getEquipment('char-1');
      expect(result.weapon1).toBe('new-sword');
    });

    it('多角色并存：不同 characterId 各自独立', async () => {
      await equipmentDbService.saveEquipment('char-1', { ...makeEmptyEquipment(), weapon1: 'a' });
      await equipmentDbService.saveEquipment('char-2', { ...makeEmptyEquipment(), weapon1: 'b' });

      expect((await equipmentDbService.getEquipment('char-1')).weapon1).toBe('a');
      expect((await equipmentDbService.getEquipment('char-2')).weapon1).toBe('b');
    });

    it('直接通过 Dexie 验证写入字段含 updatedAt 时间戳', async () => {
      await equipmentDbService.saveEquipment('char-1', { ...makeEmptyEquipment(), weapon1: 'w' });
      const raw = await db.char_equipment.get('char-1');
      expect(raw).toBeDefined();
      expect(raw!.characterId).toBe('char-1');
      expect(raw!.updatedAt).toBeTypeOf('number');
      expect(raw!.equipment.weapon1).toBe('w');
    });

    it('data.equipment 不是对象时返回默认全 null 槽位映射（类型守卫兜底）', async () => {
      // 直接写入损坏的数据（equipment 字段为字符串）
      await db.char_equipment.put({
        characterId: 'corrupt-str',
        equipment: 'not-an-object' as unknown as Record<EquipmentSlot, string | null>,
        updatedAt: Date.now()
      });
      const result = await equipmentDbService.getEquipment('corrupt-str');
      expect(result).toEqual(makeEmptyEquipment());
    });

    it('data.equipment 为 null 时返回默认全 null 槽位映射', async () => {
      await db.char_equipment.put({
        characterId: 'corrupt-null',
        equipment: null as unknown as Record<EquipmentSlot, string | null>,
        updatedAt: Date.now()
      });
      const result = await equipmentDbService.getEquipment('corrupt-null');
      expect(result).toEqual(makeEmptyEquipment());
    });
  });

  describe('deleteEquipment：删除装备', () => {
    it('删除已存在记录后，再读返回默认全 null 映射', async () => {
      await equipmentDbService.saveEquipment('char-1', { ...makeEmptyEquipment(), weapon1: 'w' });
      expect((await equipmentDbService.getEquipment('char-1')).weapon1).toBe('w');

      await equipmentDbService.deleteEquipment('char-1');
      expect(await equipmentDbService.getEquipment('char-1')).toEqual(makeEmptyEquipment());
    });

    it('删除不影响其他角色', async () => {
      await equipmentDbService.saveEquipment('char-1', { ...makeEmptyEquipment(), weapon1: 'a' });
      await equipmentDbService.saveEquipment('char-2', { ...makeEmptyEquipment(), weapon1: 'b' });

      await equipmentDbService.deleteEquipment('char-1');
      expect((await equipmentDbService.getEquipment('char-1')).weapon1).toBeNull();
      expect((await equipmentDbService.getEquipment('char-2')).weapon1).toBe('b');
    });

    it('删除不存在的记录不抛错', async () => {
      await expect(equipmentDbService.deleteEquipment('non-existent')).resolves.toBeUndefined();
    });
  });

  // -------------------- config_equipment_items 表 --------------------

  describe('saveEquipmentTemplate / getEquipmentTemplate：模板读写与字段映射', () => {
    it('保存模板后可读回，字段类型被 mapTemplateToEquipmentItem 正确转换', async () => {
      const item = makeEquipmentItem({
        id: 'iron-sword',
        name: '铁剑',
        subtype: 'sword',
        rarity: 'common',
        bonus: { str: 5, dex: 2 },
        slots: ['weapon1', 'weapon2'],
        levelRequirement: 5,
        stackable: false,
      });
      await equipmentDbService.saveEquipmentTemplate(item);

      const result = await equipmentDbService.getEquipmentTemplate('iron-sword');
      expect(result).not.toBeNull();
      expect(result!.id).toBe('iron-sword');
      expect(result!.name).toBe('铁剑');
      // P3.3：旧 type 字段已删除，改为 kind='equipment' + subtype='sword'
      expect(result!.kind).toBe('equipment');
      expect(result!.subtype).toBe('sword');
      expect(result!.grip).toBe('one_handed');
      expect(result!.consumable).toBe(false);
      expect(result!.rarity).toBe('common');
      expect(result!.icon).toBe('game-icons:sword');
      expect(result!.description).toBe('一把普通的铁剑');
      expect(result!.bonus).toEqual({ str: 5, dex: 2 });
      expect(result!.value).toBe(50);
      // P3.1：slots 始终由 subtype='sword' 派生为 ['weapon1','weapon2']，忽略输入 slots
      expect(result!.slots).toEqual(['weapon1', 'weapon2']);
      // P20-032②：occupies 与 slots 一样由 subtype 派生（sword 未在 SUBTYPE_OCCUPIES 中
      // 列出 → 回落 slots），DB 传入的 ['weapon1'] 被忽略
      expect(result!.occupies).toEqual(['weapon1', 'weapon2']);
      expect(result!.levelRequirement).toBe(5);
      expect(result!.stackable).toBe(false);
    });

    // -------------------- P19-018：grip 一律由 subtype 派生 --------------------
    // 原缺陷：grip 优先取 DB 列，后台把双手子类型行的 grip 写成 one_handed（或历史脏列）后，
    // 装备双手武器不再清空副手、副手锁定失效，玩家白拿一个槽的全部加成且可正常落库复现。
    it('P19-018：DB grip 列与双手子类型不一致时以 subtype 派生为准并上报', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      await equipmentDbService.saveEquipmentTemplate(
        makeEquipmentItem({ id: 'p19_018_greatsword', subtype: 'greatsword', grip: 'two_handed', slots: ['weapon1'], occupies: ['weapon1', 'weapon2'] })
      );
      // 模拟后台把 grip 列写脏（与 subtype 不一致）
      await db.config_equipment_items.update('p19_018_greatsword', { grip: 'one_handed' });

      const result = await equipmentDbService.getEquipmentTemplate('p19_018_greatsword');

      expect(result).not.toBeNull();
      expect(result!.subtype).toBe('greatsword');
      expect(result!.grip).toBe('two_handed');
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('P19-018'))).toBe(true);
      reportSpy.mockRestore();
    });

    it('P19-018：单手剑 grip 与 subtype 一致时不上报握持漂移', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      await equipmentDbService.saveEquipmentTemplate(
        makeEquipmentItem({ id: 'p19_018_sword', subtype: 'sword', grip: 'one_handed' })
      );

      const result = await equipmentDbService.getEquipmentTemplate('p19_018_sword');

      expect(result!.grip).toBe('one_handed');
      // P20-032②：本用例的 fixture 手写 occupies=['weapon1']（非派生值），会另触发一条
      // occupies 漂移上报，与本用例关注的握持口径无关，故按 context 精确断言 grip 未上报
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('P19-018'))).toBe(false);
      reportSpy.mockRestore();
    });

    // -------------------- P20-032②：occupies 一律由 subtype 派生 --------------------
    // 原缺陷：occupies「DB 列优先」，而实际占用判定只读 grip，后台改这一列既不生效也不报错，
    // 成为「看起来可配」的死字段。现改为派生为准 + 脏列上报（与 grip 同口径）。
    it('P20-032：DB occupies 列与派生值不一致时以派生为准并上报', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      await equipmentDbService.saveEquipmentTemplate(
        makeEquipmentItem({ id: 'p20_032_sword', subtype: 'sword', grip: 'one_handed' })
      );
      // 模拟后台把 occupies 列改成与子类型派生值不同的集合
      await db.config_equipment_items.update('p20_032_sword', { occupies: ['weapon1'] });

      const result = await equipmentDbService.getEquipmentTemplate('p20_032_sword');

      expect(result).not.toBeNull();
      expect(result!.occupies).toEqual(['weapon1', 'weapon2']);
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('P20-032'))).toBe(true);
      reportSpy.mockRestore();
    });

    it('P20-032：occupies 集合等价（仅顺序不同）时视为一致，不上报', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      await equipmentDbService.saveEquipmentTemplate(
        makeEquipmentItem({
          id: 'p20_032_greatbow', subtype: 'greatbow', grip: 'two_handed',
          occupies: ['weapon2', 'weapon1']
        })
      );

      const result = await equipmentDbService.getEquipmentTemplate('p20_032_greatbow');

      expect(result!.occupies).toEqual(['weapon1', 'weapon2']);
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('P20-032'))).toBe(false);
      reportSpy.mockRestore();
    });

    it('P20-032：DB 无 occupies 列（旧数据）时按派生补齐且不上报', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      await equipmentDbService.saveEquipmentTemplate(
        makeEquipmentItem({ id: 'p20_032_helm', subtype: 'helm', grip: undefined })
      );
      await db.config_equipment_items.update('p20_032_helm', { occupies: null });

      const result = await equipmentDbService.getEquipmentTemplate('p20_032_helm');

      expect(result!.occupies).toEqual(['helm']);
      expect(reportSpy.mock.calls.some(c => String(c[2]?.context).includes('P20-032'))).toBe(false);
      reportSpy.mockRestore();
    });

    // -------------------- P18-001：effects 读写双侧保真 --------------------
    // 原缺陷：EquipmentTemplateStorage 无 effects 字段，put 清单与读库清单双侧都不含它，
    // 运行时装备模板恒无主动技能（法杖「持杖施法」全线失效），且写回会把 DB 行的
    // effects 永久抹除。以下两条用例走"真实落库 → 读回"，堵住单测直接构造
    // 运行时对象而绕过 DB 层的盲区。
    it('P18-001：saveEquipmentTemplate 落库 effects 并可读回（DB 往返保真）', async () => {
      const effects = [{ type: 'magic_damage', value: 25 }] as EquipmentItem['effects'];
      const staff = makeEquipmentItem({ id: 'oak_staff', subtype: 'staff', effects });

      await equipmentDbService.saveEquipmentTemplate(staff);

      // 写侧：DB 原始行确实带 effects 列（不是只在内存对象上存在）
      const raw = await db.config_equipment_items.get('oak_staff');
      expect(raw?.effects).toEqual([{ type: 'magic_damage', value: 25 }]);

      // 读侧：mapTemplateToEquipmentItem 透传该列
      const result = await equipmentDbService.getEquipmentTemplate('oak_staff');
      expect(result?.effects).toEqual(effects);
    });

    it('P18-001：补种写入的裸种子行（未经 saveEquipmentTemplate）读回同样保留 effects', async () => {
      // Arrange：模拟 initializer.seedMissingRows 的 bulkPut 原样常量写入
      await db.config_equipment_items.put({
        id: 'ash_staff',
        name: '白橡木杖',
        type: 'weapon',
        rarity: 'common',
        icon: 'game-icons:staff',
        description: '',
        bonus: {},
        value: 30,
        slots: ['weapon1'],
        levelRequirement: 1,
        stackable: false,
        template: '',
        subtype: 'staff',
        grip: 'two_handed',
        effects: [{ type: 'magic_damage', value: 20 }],
      } as never);

      // Act & Assert
      const result = await equipmentDbService.getEquipmentTemplate('ash_staff');
      expect(result?.effects).toEqual([{ type: 'magic_damage', value: 20 }]);
    });

    it('P18-001：无 effects 的装备读回保持 undefined（不被兜底成空数组）', async () => {
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'iron_sword' }));

      const result = await equipmentDbService.getEquipmentTemplate('iron_sword');
      expect(result).not.toBeNull();
      expect(result!.effects).toBeUndefined();
    });

    it('装备不存在时 getEquipmentTemplate 返回 null', async () => {
      const result = await equipmentDbService.getEquipmentTemplate('non-existent');
      expect(result).toBeNull();
    });

    it('可选字段缺失时使用默认值（bonus={}、levelRequirement=undefined、stackable=false、template=undefined）', async () => {
      const item: EquipmentItem = {
        id: 'plain',
        name: '普通装备',
        kind: 'equipment',
        subtype: 'chest',
        grip: undefined,
        rarity: 'common',
        icon: 'icon',
        description: '',
        value: 0,
        stackable: false,
        consumable: false,
        slots: ['chest'],
        occupies: ['chest'],
        capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
      };
      await equipmentDbService.saveEquipmentTemplate(item);

      const result = await equipmentDbService.getEquipmentTemplate('plain');
      expect(result).not.toBeNull();
      expect(result!.bonus).toEqual({});
      expect(result!.levelRequirement).toBeUndefined();
      expect(result!.stackable).toBe(false);
      expect(result!.template).toBeUndefined();
    });

    it('levelRequirement=0 时存储为 null，读回为 undefined（用 || 而非 ??，0 被视为 falsy）', async () => {
      const item = makeEquipmentItem({ id: 'zero-req', levelRequirement: 0 });
      await equipmentDbService.saveEquipmentTemplate(item);

      const result = await equipmentDbService.getEquipmentTemplate('zero-req');
      expect(result!.levelRequirement).toBeUndefined();
    });

    it('bonus 为 null 时 mapTemplateToEquipmentItem 返回空对象（|| 兜底分支）', async () => {
      // 直接写入 bonus 为 null 的损坏数据，验证 || {} 兜底
      await db.config_equipment_items.put({
        id: 'null-bonus',
        name: '无加成装备',
        type: 'weapon',
        rarity: 'common',
        icon: 'icon',
        description: '',
        bonus: null as unknown as Record<string, number>,
        value: 0,
        slots: ['weapon1'],
        levelRequirement: null,
        stackable: false,
        template: '',
        capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
      });
      const result = await equipmentDbService.getEquipmentTemplate('null-bonus');
      expect(result).not.toBeNull();
      expect(result!.bonus).toEqual({});
    });

    it('DB slots 字段损坏时由 subtype 派生 slots（P3.1：slots 始终由 subtype 派生，忽略 DB slots）', async () => {
      // 直接写入 slots 为非数组的损坏数据，验证 slots 由 subtype 派生而非读 DB
      await db.config_equipment_items.put({
        id: 'bad-slots',
        name: '损坏槽位装备',
        type: 'weapon',
        subtype: 'sword',
        rarity: 'common',
        icon: 'icon',
        description: '',
        bonus: { str: 1 },
        value: 0,
        slots: 'not-an-array' as unknown as string[],
        levelRequirement: null,
        stackable: false,
        template: '',
        capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
      });
      const result = await equipmentDbService.getEquipmentTemplate('bad-slots');
      expect(result).not.toBeNull();
      // slots 由 subtype='sword' 派生为 ['weapon1','weapon2']，忽略损坏的 DB slots
      expect(result!.slots).toEqual(['weapon1', 'weapon2']);
    });

    it('覆盖保存：相同 ID 再次保存，新数据替换旧数据', async () => {
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'dup', name: '旧' }));
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'dup', name: '新' }));

      const result = await equipmentDbService.getEquipmentTemplate('dup');
      expect(result!.name).toBe('新');
    });
  });

  describe('getAllEquipmentTemplates：批量读取', () => {
    it('空表返回空数组', async () => {
      const result = await equipmentDbService.getAllEquipmentTemplates();
      expect(result).toEqual([]);
    });

    it('多模板时全部返回，且字段被 mapTemplateToEquipmentItem 转换', async () => {
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'a', name: 'A' }));
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'b', name: 'B' }));
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'c', name: 'C' }));

      const result = await equipmentDbService.getAllEquipmentTemplates();
      expect(result).toHaveLength(3);
      const ids = result.map(i => i.id).sort();
      expect(ids).toEqual(['a', 'b', 'c']);
    });
  });

  describe('deleteEquipmentTemplate：删除模板', () => {
    it('删除已存在模板后，getEquipmentTemplate 返回 null', async () => {
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'del' }));
      expect(await equipmentDbService.getEquipmentTemplate('del')).not.toBeNull();

      await equipmentDbService.deleteEquipmentTemplate('del');
      expect(await equipmentDbService.getEquipmentTemplate('del')).toBeNull();
    });

    it('删除不影响其他模板', async () => {
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'a' }));
      await equipmentDbService.saveEquipmentTemplate(makeEquipmentItem({ id: 'b' }));

      await equipmentDbService.deleteEquipmentTemplate('a');
      expect(await equipmentDbService.getEquipmentTemplate('a')).toBeNull();
      expect(await equipmentDbService.getEquipmentTemplate('b')).not.toBeNull();
      expect(await equipmentDbService.getAllEquipmentTemplates()).toHaveLength(1);
    });

    it('删除不存在的模板不抛错', async () => {
      await expect(equipmentDbService.deleteEquipmentTemplate('non-existent')).resolves.toBeUndefined();
    });
  });
});

/**
 * 写库前的响应式剥离（真机回归：穿戴被回滚）
 *
 * 本文件的两处 put 都是 Dexie 直调，不走 `BaseDbService.save` 那条自带 `toRawData` 的通路。
 * 真机上 Store 传下来的 `appliedSetBonuses` 与模板的 `slots` / `occupies` 都是 reactive 代理，
 * 直传 IndexedDB 得到 `Failed to execute 'put' on 'IDBObjectStore': [object Array] could not
 * be cloned` —— 该异常被 `equipItem` 末尾的 `await persist()` 捕获后走「进度未能保存，已回滚」
 * 分支，刚穿的装备被清空、物品退回背包，穿戴只在内存里成立、刷新必丢。
 *
 * 判据只看一件事：**交给 Dexie 的那份数据必须是纯数据**（`isReactive === false`）。
 * fake-indexeddb 对代理对象比浏览器宽容（按属性访问照样拷得动），所以不能靠"落库有没有抛错"
 * 来判，必须直接查交到 put 的实参。
 */
describe('写库前的响应式剥离（装备表与装备模板表）', () => {
  const snapshot = (): AppliedSetBonus[] => [
    { setId: 'set_a', stat: 'str', value: 3, requiredPieces: 2, tierIndex: 0 },
  ];

  it('saveEquipment 交给 Dexie 的记录不含响应式代理', async () => {
    const put = vi.spyOn(db.char_equipment, 'put');
    try {
      await equipmentDbService.saveEquipment('c-proxy', makeEmptyEquipment(), reactive(snapshot()));
      const record = put.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
      expect(record).toBeTruthy();
      expect(isReactive(record.appliedSetBonuses)).toBe(false);
      expect(isReactive(record.equipment)).toBe(false);
      expect(record.appliedSetBonuses).toEqual(snapshot());
    } finally {
      put.mockRestore();
    }
  });

  it('reactive 的套装加成快照仍能落库并原样读回（清洗不等于丢字段）', async () => {
    await equipmentDbService.saveEquipment('c-round', makeEmptyEquipment(), reactive(snapshot()));
    expect(await equipmentDbService.getAppliedSetBonuses('c-round')).toEqual(snapshot());
  });

  it('saveEquipmentTemplate 交给 Dexie 的记录不含响应式数组', async () => {
    const put = vi.spyOn(db.config_equipment_items, 'put');
    try {
      const item = reactive(makeEquipmentItem({ id: 'proxy-template' }));
      await equipmentDbService.saveEquipmentTemplate(item);
      const record = put.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
      expect(isReactive(record.slots)).toBe(false);
      expect(isReactive(record.occupies)).toBe(false);
      expect(isReactive(record.capabilities)).toBe(false);
    } finally {
      put.mockRestore();
    }
  });
});
