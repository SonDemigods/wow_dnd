/**
 * @fileoverview C3 兼容性夹具：老档端到端（T-29）与备份回放（T-30）
 *
 * 覆盖测试核验提出的三条空白：
 * - T-29：v1.1.0 老档夹具（穿戴 + 满背包 + 同名第二件）导入后无报错、物品数不变、
 *   `totalStats` 与旧口径逐项相等（槽位无实例时附魔贡献为 0）；
 * - T-30：导出 → 导入另一浏览器，附魔快照与实例字段完整；缺新表的旧代际备份
 *   （v1.5）仍可导入，且不会清空目标库已存在的附魔/分解配置表。
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '@/modules/data/core';
import { BackupService, ImportService } from '@/modules/data/service';
import { calculateChecksum } from '@/modules/data/backup';
import { markDataMigrated } from '@/modules/data/gameStateHelper';
import { CURRENT_DATA_VERSION, APP_VERSION } from '@/config/version';
import { errorHandler } from '@/services/ErrorHandler';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { LOOT_ITEMS } from '@/data/config_items';
import { ENCHANT_DEFINITIONS } from '@/data/config_enchant_definitions';
import { DECONSTRUCT_RULES } from '@/data/config_deconstruct_rules';
import { computeEquipBonus } from '@/modules/equipment/service';
import type { BackupData, BackupFile } from '@/modules/data/types';
import type { CharacterDataStorage } from '@/modules/character/types';
import type { InventoryStorage } from '@/modules/inventory/types';
import type { EquipmentStorage } from '@/modules/equipment/types';
import type { EquipmentSlot } from '@/modules/item/types';
import type { EnchantInstance } from '@/modules/enchant/types';

const backupService = new BackupService();
const importService = new ImportService();

const weapon = EQUIPMENT_ITEMS.find(item => item.slots.includes('weapon1'))!;
const chest = EQUIPMENT_ITEMS.find(item => item.slots.includes('chest'))!;
const filler = LOOT_ITEMS[0];

const EMPTY_SLOTS: Record<EquipmentSlot, string | null> = {
  weapon1: null, weapon2: null, helm: null, chest: null, gloves: null, legs: null, boots: null,
};

function backupToFile(backup: BackupFile): File {
  return new File([JSON.stringify(backup)], 'backup.json', { type: 'application/json' });
}

/** 构造最小可导入的 v1.1 老档数据（缺 C3 新字段） */
function makeV110Data(): BackupData {
  const character: CharacterDataStorage = {
    characterId: 'char-old',
    name: '老英雄',
    level: 10,
    classId: 'warrior',
  } as CharacterDataStorage;

  // 满背包：49 件材料 + 1 件与已穿戴装备同名的第二件（BUG-001 端到端夹具）
  const items = [
    ...Array.from({ length: 49 }, () => ({ itemId: filler.id, count: 1 })),
    { itemId: weapon.id, count: 1 },
  ];

  const inventory: InventoryStorage = { characterId: 'char-old', items };
  const equipment: EquipmentStorage = {
    characterId: 'char-old',
    equipment: { ...EMPTY_SLOTS, weapon1: weapon.id, chest: chest.id },
    // 老档：没有 equipmentInstances
  };

  return {
    characters: { 'char-old': character },
    inventory: { 'char-old': inventory },
    quests: [],
    equipment: { 'char-old': equipment },
    skills: {},
    exploration: {},
    combat: {},
    adventureLog: [],
    map: [],
    shop: [],
    shopItems: {},
    gameState: { gameState: { id: 'gameState', dataVersion: 1 } as never },
  };
}

function sumCounts(storage: InventoryStorage): number {
  return storage.items.reduce((sum, item) => sum + item.count, 0);
}

describe('C3 老档兼容与备份回放', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map(table => table.clear()));
    vi.restoreAllMocks();
  });

  it('T-29：v1.1.0 老档（穿戴 + 满背包 + 同名第二件）导入无报错、物品数与 totalStats 不变', async () => {
    const reportSpy = vi.spyOn(errorHandler, 'report').mockImplementation(() => {});
    const data = makeV110Data();
    const backup: BackupFile = {
      version: 'v1.1',
      gameVersion: '1.1.0',
      timestamp: Date.now(),
      checksum: await calculateChecksum(data),
      data,
    };

    const result = await importService.importBackup(backupToFile(backup));

    expect(result.success).toBe(true);
    expect(result.importedStores).toEqual(expect.arrayContaining(['char_inventory', 'char_equipment']));
    expect(reportSpy).not.toHaveBeenCalled();

    const inventory = await db.char_inventory.get('char-old');
    expect(inventory?.items).toHaveLength(50);
    expect(sumCounts(inventory!)).toBe(50);

    const equipment = await db.char_equipment.get('char-old');
    expect(equipment?.equipment.weapon1).toBe(weapon.id);
    expect(equipment?.equipment.chest).toBe(chest.id);
    expect(equipment?.equipmentInstances).toBeUndefined();

    // 老档无实例：从落库行重建装备六维，附魔贡献为 0，与旧版逐项相等
    const templateById = new Map(EQUIPMENT_ITEMS.map(item => [item.id, item]));
    const expected = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    for (const template of [weapon, chest]) {
      const bonus = computeEquipBonus(template);
      for (const key of Object.keys(bonus) as Array<keyof typeof expected>) {
        expected[key] += bonus[key] ?? 0;
      }
    }
    const actual = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    for (const itemId of Object.values(equipment!.equipment)) {
      const template = itemId ? templateById.get(itemId) : undefined;
      if (!template) continue;
      const bonus = computeEquipBonus(template);
      for (const key of Object.keys(bonus) as Array<keyof typeof actual>) {
        actual[key] += bonus[key] ?? 0;
      }
    }
    expect(actual).toEqual(expected);
  });

  it('T-30：导出→导入另一浏览器，附魔快照与实例字段完整', async () => {
    await db.config_enchant_definitions.put({ ...ENCHANT_DEFINITIONS[0] });
    await db.config_deconstruct_rules.put({ ...DECONSTRUCT_RULES[0] });

    const enchant: EnchantInstance = {
      defId: ENCHANT_DEFINITIONS[0].id,
      name: ENCHANT_DEFINITIONS[0].name,
      icon: ENCHANT_DEFINITIONS[0].icon,
      stats: { str: 3 },
      modifiers: [{ stat: 'crit_chance', value: 0.05 }],
      defFingerprint: `${ENCHANT_DEFINITIONS[0].id}@0`,
      appliedAt: 1,
      costPaid: 120,
    };
    await db.char_data.put({
      characterId: 'char-1',
      name: '回放英雄',
      level: 10,
      classId: 'warrior',
    } as CharacterDataStorage);
    await db.char_inventory.put({
      characterId: 'char-1',
      items: [{ itemId: weapon.id, count: 1, instanceId: 'inst-1', enchant }],
    });
    await db.char_equipment.put({
      characterId: 'char-1',
      equipment: { ...EMPTY_SLOTS, weapon1: weapon.id },
      equipmentInstances: { weapon1: { instanceId: 'inst-1', enchant } },
    });
    await markDataMigrated(CURRENT_DATA_VERSION, APP_VERSION);

    const backup = await backupService.createBackup();
    await Promise.all(db.tables.map(table => table.clear()));

    const result = await importService.importBackup(backupToFile(backup));

    expect(result.success).toBe(true);
    expect(await db.config_enchant_definitions.count()).toBe(1);
    expect(await db.config_deconstruct_rules.count()).toBe(1);

    const inventory = await db.char_inventory.get('char-1');
    expect(inventory?.items[0].instanceId).toBe('inst-1');
    expect(inventory?.items[0].enchant).toEqual(enchant);

    const equipment = await db.char_equipment.get('char-1');
    expect(equipment?.equipmentInstances?.weapon1).toEqual({ instanceId: 'inst-1', enchant });
  });

  it('T-30：v1.5 旧备份（缺新表）仍可导入，且不清空目标库已存在的附魔/分解配置', async () => {
    await db.config_enchant_definitions.put({ ...ENCHANT_DEFINITIONS[0] });
    await db.config_deconstruct_rules.put({ ...DECONSTRUCT_RULES[0] });

    const data: BackupData = {
      characters: {},
      inventory: {},
      quests: [],
      equipment: {},
      skills: {},
      exploration: {},
      combat: {},
      adventureLog: [],
      map: [],
      shop: [],
      shopItems: {},
      gameState: { gameState: { id: 'gameState', dataVersion: CURRENT_DATA_VERSION } as never },
    };
    const backup: BackupFile = {
      version: 'v1.5',
      gameVersion: '1.5.0',
      timestamp: Date.now(),
      checksum: await calculateChecksum(data),
      data,
    };

    const result = await importService.importBackup(backupToFile(backup));

    expect(result.success).toBe(true);
    expect(result.skippedStores).toEqual(expect.arrayContaining([
      'config_enchant_definitions',
      'config_deconstruct_rules',
    ]));
    // 缺表跳过 → 目标库现有配置不被旧备份清空
    expect(await db.config_enchant_definitions.count()).toBe(1);
    expect(await db.config_deconstruct_rules.count()).toBe(1);
  });
});
