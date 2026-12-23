/**
 * @fileoverview P19-029 回归测试：data/importer.ts 归属校验不得把「缺 characters」折成空集合
 *
 * 背景：`stripForeignCharacterRecords` 原以 `data.characters ?? {}` 取允许的角色集合，
 * 备份缺 characters 字段时该集合静默折成空集，于是全部角色键控记录都被判为
 * 「不属于备份内任何角色」而裁剪干净；随后 bulkPutIfPresent 的 clear + bulkPut(空)
 * 会把 char_inventory / char_equipment / char_skills / char_exploration /
 * char_quests / runtime_adventureLogs 整表清空，与 P15-900「备份缺字段不清库」
 * 的既定语义相反，且上报原因是误导性的「记录不属于备份内任何角色」。
 *
 * 现口径：缺 characters 却仍带角色键控记录 → 备份结构无效，整单拒绝且不触碰任何表；
 * 缺 characters 且角色键控字段全空 → 跳过归属校验正常导入；characters 存在（含空对象）
 * → 归属校验照常执行。
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '@/modules/data/core';
import type { GameStateStorage } from '@/modules/data/core';
import type { BackupData } from '@/modules/data/types';
import type { CharacterDataStorage } from '@/modules/character/types';
import { errorHandler } from '@/services/ErrorHandler';

vi.mock('@/services/ErrorHandler', () => ({
  errorHandler: { report: vi.fn() },
}));

const { ImportService } = await import('@/modules/data/importer');

/** 构造最小可用的备份数据（角色键控字段均为空快照） */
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

describe('P19-029 缺 characters 字段不再隐式清空角色键控表', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_data.clear();
    await db.char_inventory.clear();
    await db.char_quests.clear();
    await db.runtime_adventureLogs.clear();
    await errorHandler.report.mockClear();
  });

  it('缺 characters 但带角色键控记录：整单拒绝，库内既有角色数据完整保留', async () => {
    // Arrange：库内已有角色与其背包 / 任务 / 冒险日志
    await db.char_data.bulkPut([makeCharacter('c1')] as never);
    await db.char_inventory.bulkPut([
      { characterId: 'c1', items: [{ itemId: 'i1', quantity: 1 }] },
    ] as never);
    await db.char_quests.bulkPut([
      { characterId: 'c1', questId: 'q1', status: 'in_progress', progress: [], acceptedAt: 1 },
    ] as never);
    await db.runtime_adventureLogs.bulkPut([
      { characterId: 'c1', title: '既有日志', updatedAt: 1 },
    ] as never);

    // Act：手工编辑过的备份删掉了 characters 字段，却仍带着别的角色的记录
    const data = makeBackupData({
      inventory: { ghost: { characterId: 'ghost', items: [] } } as never,
    });
    delete (data as Partial<BackupData>).characters;

    const result = await service.importData(data);

    // Assert：整单拒绝，且不做任何裁剪式写入
    expect(result.success).toBe(false);
    expect(result.error).toContain('缺少 characters 字段');
    expect(result.importedStores).toEqual([]);
    expect((await db.char_data.toArray()).map((c) => c.characterId)).toEqual(['c1']);
    expect((await db.char_inventory.toArray()).map((i) => i.characterId)).toEqual(['c1']);
    expect((await db.char_quests.toArray()).map((q) => q.characterId)).toEqual(['c1']);
    expect(await db.runtime_adventureLogs.count()).toBe(1);
  });

  it('缺 characters 的拒绝原因指向备份结构，而非误导性的「不属于备份内任何角色」', async () => {
    // Arrange
    const data = makeBackupData({
      equipment: { ghost: { characterId: 'ghost', slots: {} } } as never,
    });
    delete (data as Partial<BackupData>).characters;

    // Act
    const result = await service.importData(data);

    // Assert
    expect(result.success).toBe(false);
    const reported = errorHandler.report.mock.calls.map((call) => String(call[0]));
    expect(reported.length).toBeGreaterThan(0);
    expect(reported.every((msg) => !msg.includes('不属于备份内任何角色'))).toBe(true);
    expect(reported.some((msg) => msg.includes('缺少 characters 字段'))).toBe(true);
  });

  it('characters 为畸形值（数组）且带角色键控记录：同样整单拒绝', async () => {
    // Arrange
    const data = makeBackupData({
      skills: { ghost: { characterId: 'ghost', skills: {} } } as never,
    });
    data.characters = [] as never;

    // Act
    const result = await service.importData(data);

    // Assert
    expect(result.success).toBe(false);
    expect(result.error).toContain('缺少 characters 字段');
  });

  it('缺 characters 且角色键控字段全空：跳过归属校验正常导入，char_data 既有数据保留', async () => {
    // Arrange
    await db.char_data.bulkPut([makeCharacter('c1')] as never);
    const data = makeBackupData();
    delete (data as Partial<BackupData>).characters;

    // Act
    const result = await service.importData(data);

    // Assert：导入不被结构闸门拒绝，char_data 走「缺字段即跳过保留」
    expect(result.success).toBe(true);
    expect(result.skippedStores).toContain('char_data');
    expect((await db.char_data.toArray()).map((c) => c.characterId)).toEqual(['c1']);
  });

  it('characters 存在时归属校验照常执行：越权记录被剔除并上报', async () => {
    // Arrange：备份含 c1，却注入越权角色 evil
    const data = makeBackupData({
      characters: { c1: makeCharacter('c1') },
      inventory: {
        c1: { characterId: 'c1', items: [] },
        evil: { characterId: 'evil', items: [] },
      } as never,
      gameState: {
        gameState: {
          id: 'gameState',
          currentCharacterId: 'evil',
          dataVersion: 1,
        } as GameStateStorage,
      },
    });

    // Act
    const result = await service.importData(data);

    // Assert
    expect(result.success).toBe(true);
    expect((await db.char_inventory.toArray()).map((i) => i.characterId)).toEqual(['c1']);
    expect((await db.runtime_gameState.get('gameState'))?.currentCharacterId).toBeNull();
    expect(
      errorHandler.report.mock.calls.some((call) =>
        String(call[0]).includes('不属于备份内任何角色')
      )
    ).toBe(true);
  });
});
