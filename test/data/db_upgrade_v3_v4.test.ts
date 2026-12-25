/**
 * @fileoverview Dexie schema v3 → v4 真升级夹具（C3 / DES-005）
 *
 * 与 migrations.test.ts（数据字段迁移链）不同，本文件验证**表结构升级**：
 * 先在 fake-indexeddb 中真实建一个 v3 库并写入老档行，再用应用侧 `db`
 * （声明到 version(4)）打开，断言只新增两张 C3 配置表、老行逐字段不变、
 * 且升级过程不写数据（新表由 initializer 幂等补种）。
 */
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, it, expect } from 'vitest';
import { DATABASE_CONFIG } from '@/config/database';
import { DB_SCHEMA_VERSION } from '@/config/version';

type RawRow = Record<string, unknown>;

describe('Dexie v3 → v4 真升级', () => {
  it('打开 v3 库后升到 v4：新增附魔/分解表，老档行与 dataVersion 不动', async () => {
    // Arrange：真实建一个 v3 库（表结构取应用 v3 声明中的关键表）
    const raw = new Dexie(DATABASE_CONFIG.name);
    raw.version(3).stores({
      char_inventory: 'characterId',
      char_equipment: 'characterId',
      runtime_gameState: 'id',
      runtime_shopItemsByChar: '[characterId+shopId], characterId',
      runtime_shopSoldItemsByChar: '[characterId+shopId], characterId',
    });
    await raw.open();
    await raw.table<RawRow, string>('char_inventory').put({
      characterId: 'old-char',
      items: [{ itemId: 'iron_sword', count: 2 }],
    });
    await raw.table<RawRow, string>('char_equipment').put({
      characterId: 'old-char',
      equipment: { weapon1: 'iron_sword' },
      updatedAt: 1,
    });
    await raw.table<RawRow, string>('runtime_gameState').put({ id: 'gameState', dataVersion: 1 });
    raw.close();

    // Act：应用侧连接声明到 version(4)，打开即触发真实 upgrade
    const { db } = await import('@/modules/data/core');
    await db.open();

    // Assert：版本与新表
    expect(db.verno).toBe(DB_SCHEMA_VERSION);
    const tableNames = db.tables.map(table => table.name);
    expect(tableNames).toEqual(expect.arrayContaining([
      'config_enchant_definitions',
      'config_deconstruct_rules',
    ]));

    // Assert：老档行逐字段保留，不被动添加实例字段
    expect(await db.char_inventory.get('old-char')).toEqual({
      characterId: 'old-char',
      items: [{ itemId: 'iron_sword', count: 2 }],
    });
    const equipment = await db.char_equipment.get('old-char');
    expect(equipment?.equipment.weapon1).toBe('iron_sword');
    expect(equipment?.equipmentInstances).toBeUndefined();

    // Assert：schema 升级只建空表，不代跑补种；dataVersion 保持 1（由迁移链负责）
    expect(await db.config_enchant_definitions.count()).toBe(0);
    expect(await db.config_deconstruct_rules.count()).toBe(0);
    expect((await db.runtime_gameState.get('gameState'))?.dataVersion).toBe(1);

    await db.delete();
  });
});
