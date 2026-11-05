/**
 * @fileoverview P17 系列缺陷回归测试：data/importer.ts 空表快照语义（P17-019）
 *
 * 覆盖：
 * - P17-019：备份字段存在但为空（{}/[]）时必须清空目标表残留数据——
 *   迁移链清空某表或空快照导入后，不再与目标表旧数据混杂成混合态；
 *   字段缺失（旧备份不覆盖该表）仍跳过不动（P15-900 语义不回退）。
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '@/modules/data/core';
import type { BackupData } from '@/modules/data/types';
import type { CharacterDataStorage } from '@/modules/character/types';

const { ImportService } = await import('@/modules/data/importer');

/** 构造最小可用的备份数据（各字段均显式声明为空快照） */
function makeBackupData(overrides: Partial<BackupData> = {}): BackupData {
  return {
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
    gameState: {},
    shopItems: {},
    ...overrides,
  };
}

/** 最小角色记录（仅主键字段，DB 层不做 schema 校验） */
function makeCharacter(characterId: string): CharacterDataStorage {
  return { characterId, name: characterId, level: 1 } as unknown as CharacterDataStorage;
}

describe('P17-019 空表快照导入清空目标表残留数据', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_data.clear();
    await db.char_quests.clear();
    await db.runtime_combatLogs.clear();
    await db.runtime_adventureLogs.clear();
    await db.runtime_gameState.clear();
    await db.config_factions.clear();
  });

  it('Record 形状空字段（{}）清空目标表残留数据', async () => {
    // Arrange：目标库有旧战斗日志，备份声明 combat 为空快照
    await db.runtime_combatLogs.put({
      battleLogId: 'battle_stale', combatId: 'combat_stale', timestamp: 1,
      turn: 1, actorType: 'player', actorId: 'c1', actorName: '旧',
      eventType: 'normal_attack', message: '残留',
    } as never);
    const data = makeBackupData({ characters: { c1: makeCharacter('c1') }, combat: {} });

    // Act
    const result = await service.importData(data);

    // Assert：空快照如实恢复——残留行被清空，表计入 importedStores
    expect(result.success).toBe(true);
    expect(result.importedStores).toContain('runtime_combatLogs');
    expect(await db.runtime_combatLogs.count()).toBe(0);
  });

  it('数组形状空字段（[]）清空目标表残留数据（覆盖迁移链清表写回场景）', async () => {
    // Arrange：目标库有旧配置行，备份声明 factions 为空数组。
    // migrations/service.ts 的迁移写回同走 importData——迁移链把某表清空成 []
    // 后即由此契约清掉目标表残留，不再与旧数据混合
    await db.config_factions.bulkPut([
      { id: 'f_stale', name: '残留阵营', icon: 'x', color: '#000', description: '' },
    ] as never);
    const data = makeBackupData({
      characters: { c1: makeCharacter('c1') },
      factions: [],
    });

    // Act
    const result = await service.importData(data);

    // Assert
    expect(result.success).toBe(true);
    expect(result.importedStores).toContain('config_factions');
    expect(await db.config_factions.count()).toBe(0);
  });

  it('adventureLog 空数组同样清空残留（归一化路径保留空/缺区分）', async () => {
    // Arrange
    await db.runtime_adventureLogs.put({
      characterId: 'c1',
      entries: [{ id: 'l1', timestamp: 1, type: 'combat', message: '旧' }],
      updatedAt: 1,
    } as never);
    const data = makeBackupData({ characters: { c1: makeCharacter('c1') }, adventureLog: [] });

    // Act
    const result = await service.importData(data);

    // Assert
    expect(result.success).toBe(true);
    expect(result.importedStores).toContain('runtime_adventureLogs');
    expect(await db.runtime_adventureLogs.count()).toBe(0);
  });

  it('字段缺失仍跳过不动目标表（P15-900 语义不回退）', async () => {
    // Arrange：旧备份不覆盖 factions 字段，目标库有数据
    await db.config_factions.bulkPut([
      { id: 'f_keep', name: '保留阵营', icon: 'x', color: '#000', description: '' },
    ] as never);
    const { factions: _omit, ...rest } = makeBackupData({ characters: { c1: makeCharacter('c1') } });
    const data = rest as BackupData;

    // Act
    const result = await service.importData(data);

    // Assert：缺失字段计入 skippedStores，既有数据保留
    expect(result.success).toBe(true);
    expect(result.skippedStores).toContain('config_factions');
    const kept = await db.config_factions.toArray();
    expect(kept.map((f) => f.id)).toEqual(['f_keep']);
  });

  it('字段形态非法（非对象/非数组）按缺失口径跳过，不误清目标表', async () => {
    // Arrange：手裁备份把 factions 写成字符串、quests 写成数字
    await db.config_factions.bulkPut([
      { id: 'f_keep', name: '保留阵营', icon: 'x', color: '#000', description: '' },
    ] as never);
    const data = makeBackupData({
      characters: { c1: makeCharacter('c1') },
      factions: 'garbage' as never,
      quests: 5 as never,
    });

    // Act
    const result = await service.importData(data);

    // Assert：畸形字段不触发清表，目标表既有数据保留
    expect(result.success).toBe(true);
    expect(result.skippedStores).toContain('config_factions');
    expect(result.skippedStores).toContain('char_quests');
    expect(await db.config_factions.count()).toBe(1);
  });
});
