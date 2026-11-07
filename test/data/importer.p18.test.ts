/**
 * @fileoverview P18-014 回归测试：data/importer.ts 全量改写落库后发 DATA_IMPORTED
 *
 * 背景：导入备份与数据迁移（`MigrationService` 复用 `importData`）都是「整表重写」，
 * 但原实现只有 ArchiveManagerPopup 在 UI 层手动 emit DATA_IMPORTED —— 后台仪表盘导入与
 * 迁移两条路径完全不通知，运行时缓存（物品/装备模板、天赋树、职业被动、套装定义）停在旧代，
 * 渲染与结算按旧配置，期间落库还会把旧配置固化进角色数据。
 *
 * 修复把通知点收口到 `importData` 落库事务成功之后，本文件锁：
 * - 导入成功 → 恰好发一次 DATA_IMPORTED（载荷 null）
 * - 校验/迁移失败等未落库路径 → 不发（避免缓存被无效失效）
 * 真实迁移写回路径（复用 importData）与修复基础数据路径分别见
 * test/data/migrations.test.ts、test/data/initializer.p18.test.ts。
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '@/modules/data/core';
import type { BackupData } from '@/modules/data/types';
import { eventBus, GameEvents } from '@/modules/bus';
import { CURRENT_DATA_VERSION } from '@/config/version';

const { ImportService } = await import('@/modules/data/importer');

/** 构造最小可用的备份数据（各字段均显式声明为空快照） */
function makeBackupData(overrides: Partial<BackupData> = {}): BackupData {
  return {
    characters: { c1: { characterId: 'c1', name: 'c1', level: 1 } as never },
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

/** 从 emit 调用序列里取出 DATA_IMPORTED 的次数 */
function emittedImportedSignals(emitSpy: ReturnType<typeof vi.spyOn>): number {
  return emitSpy.mock.calls.filter(([event]) => event === GameEvents.DATA_IMPORTED).length;
}

describe('P18-014 importData 成功后发 DATA_IMPORTED 收口信号', () => {
  let service: InstanceType<typeof ImportService>;
  let emitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_data.clear();
    await db.char_quests.clear();
    await db.runtime_combatLogs.clear();
    await db.runtime_adventureLogs.clear();
    await db.runtime_gameState.clear();
    emitSpy = vi.spyOn(eventBus, 'emit');
  });

  afterEach(() => {
    emitSpy.mockRestore();
  });

  it('导入成功：落库后恰好发一次 DATA_IMPORTED，载荷为 null', async () => {
    const result = await service.importData(makeBackupData());

    expect(result.success).toBe(true);
    expect(emittedImportedSignals(emitSpy)).toBe(1);
    const call = emitSpy.mock.calls.find(([event]) => event === GameEvents.DATA_IMPORTED);
    expect(call?.[1]).toBeNull();
    expect(await db.char_data.count()).toBe(1);
  });

  it('数据格式无效：未落库不发信号（避免无谓失效运行时缓存）', async () => {
    const result = await service.importData(null as unknown as BackupData);

    expect(result.success).toBe(false);
    expect(emittedImportedSignals(emitSpy)).toBe(0);
  });

  it('备份版本高于当前版本：迁移抛错整单拒绝，不发信号', async () => {
    const result = await service.importData(makeBackupData(), CURRENT_DATA_VERSION + 99);

    expect(result.success).toBe(false);
    expect(emittedImportedSignals(emitSpy)).toBe(0);
    expect(await db.char_data.count()).toBe(0);
  });
});
