/**
 * @fileoverview 数据迁移框架单元测试
 *
 * 覆盖 migrations/ 子模块：
 * 1. runMigrations：空迁移链原样返回数据（fromVersion === CURRENT_DATA_VERSION 与 fromVersion < CURRENT_DATA_VERSION 两路）
 * 2. MIGRATIONS：注册表当前为空（基线版本无迁移）；P21-058 版本闸门——DATA_VERSION 每 +1
 *    必须有且仅有一条该步迁移，且每条迁移必须幂等、不改入参
 * 3. validateMigrationChain：P21-058 注册表结构门禁（to<=from 死循环 / 越过当前版本 /
 *    同源版本重复 / 非整数端点）
 * 4. MigrationService.runStartupMigration：存档已是最新版本时返回 migratedRecords: 0
 * 5. P15-920：真实迁移路径先留存预备份且早于数据写回；P17-031：预备份双通道
 *    （localStorage 暂存 + 下载导出）至少一路成功即放行，两路皆失败才中止不改写数据
 * 6. P18-014：真实迁移写回成功后发 DATA_IMPORTED（运行时缓存收口信号），中止迁移时不发
 *
 * 版本基线重构后 DATA_VERSION = 1 为基线，迁移链为空。
 * 未来版本变更时新增 Migration 文件并在此测试中补充对应用例。
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'` 注入 IndexedDB shim
 *  - beforeEach 清空 runtime_gameState 表
 *  - 不 mock db，使用 fake-indexeddb 真实执行事务
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { runMigrations, MIGRATIONS, validateMigrationChain } from '@/modules/data/migrations';
import type { Migration } from '@/modules/data/migrations/types';
import { MigrationService, migrationService } from '@/modules/data/migrations/service';
import { CURRENT_DATA_VERSION } from '@/config/version';
import { db } from '@/modules/data/core';
import { BackupService } from '@/modules/data/backup';
import { ImportService } from '@/modules/data/importer';
import { eventBus, GameEvents } from '@/modules/bus';
import type { BackupData } from '@/modules/data/types';

/** 构造最小化的有效 BackupData（所有字段为空） */
function createMinimalBackupData(): BackupData {
  return {
    characters: {},
    inventory: {},
    quests: {},
    equipment: {},
    skills: {},
    exploration: {},
    combat: {},
    adventureLog: {},
    map: [],
    shop: [],
    gameState: {},
    shopItems: {},
  };
}

describe('migrations 迁移框架', () => {
  describe('MIGRATIONS 注册表', () => {
    it('DATA_VERSION = 2：登记 1→2 的 C3 恒等迁移', () => {
      expect(MIGRATIONS).toHaveLength(1);
      expect(MIGRATIONS[0].from).toBe(1);
      expect(MIGRATIONS[0].to).toBe(2);
      expect(CURRENT_DATA_VERSION).toBe(2);
    });

    // -------------------- P21-058：版本闸门（升 DATA_VERSION 必须同步登记迁移） --------------------

    it('版本闸门：DATA_VERSION 每次 +1 都必须有且仅有一条从该版本出发的迁移', () => {
      // 服务把缺失 dataVersion 的存档按 v1 起算（service.ts 的 `?? 1`），
      // 因此链条必须从 v1 起逐级覆盖到 CURRENT_DATA_VERSION，中间不得跳级或重复。
      // 本用例是"改了 DATA_VERSION 却忘了写迁移"的唯一自动拦截点：
      // 运行时无法区分"确实无变更"与"忘了登记"，只能由这条升版纪律把守。
      if (CURRENT_DATA_VERSION <= 1) {
        expect(MIGRATIONS).toHaveLength(0);
        return;
      }
      for (let v = 1; v < CURRENT_DATA_VERSION; v++) {
        expect(MIGRATIONS.filter(m => m.from === v)).toHaveLength(1);
      }
    });

    it('注册表自身通过结构门禁（无死循环 / 无越界 / 无重复起点）', () => {
      expect(() => validateMigrationChain(MIGRATIONS, CURRENT_DATA_VERSION)).not.toThrow();
    });

    it('每条已登记迁移都必须幂等且不修改入参（注册表为空时视为通过）', () => {
      // 迁移会在"数据已改写、版本戳未落"的窗口被重跑（P15-902 之前的历史存档、
      // 以及导入路径的重复调用），因此同一步跑两次必须得到同一结果。
      for (const m of MIGRATIONS) {
        const base = createMinimalBackupData();
        const once = m.migrate(base);
        const twice = m.migrate(once);
        expect(twice).toEqual(once);
        // 纯函数：不得就地改写入参
        expect(base).toEqual(createMinimalBackupData());
      }
    });
  });

  describe('validateMigrationChain 注册表结构门禁（P21-058）', () => {
    /** 构造一条合法迁移（migrate 为恒等，只用于结构校验） */
    const step = (from: number, to: number, description = `v${from}→v${to}`): Migration => ({
      from,
      to,
      description,
      migrate: (data: BackupData) => data,
    });

    it('合法链通过校验', () => {
      expect(() => validateMigrationChain([step(1, 2), step(2, 3)], 3)).not.toThrow();
    });

    it('to <= from 被判为死循环并拒绝', () => {
      expect(() => validateMigrationChain([step(2, 2)], 3)).toThrow('死循环');
      expect(() => validateMigrationChain([step(2, 1)], 3)).toThrow('死循环');
    });

    it('目标版本越过当前数据版本被拒绝', () => {
      expect(() => validateMigrationChain([step(1, 5)], 3)).toThrow('高于当前数据版本');
    });

    it('同一源版本登记两条被拒绝（另一条会静默永不执行）', () => {
      expect(() => validateMigrationChain([step(1, 2, '甲'), step(1, 2, '乙')], 2)).toThrow(
        '两条从 v1 出发'
      );
    });

    it('非整数端点版本被拒绝', () => {
      expect(() => validateMigrationChain([step(1.5, 2)], 3)).toThrow('必须是整数');
    });

    it('空注册表不报错（基线版本本就无迁移）', () => {
      expect(() => validateMigrationChain([], 1)).not.toThrow();
    });
  });

  describe('runMigrations 运行迁移链', () => {
    it('fromVersion === CURRENT_DATA_VERSION 时原样返回数据', () => {
      const data = createMinimalBackupData();
      const result = runMigrations(data, CURRENT_DATA_VERSION);
      // 空迁移链原样返回同一引用
      expect(result).toBe(data);
    });

    it('fromVersion < CURRENT_DATA_VERSION 时执行恒等迁移并返回同一引用', () => {
      const data = createMinimalBackupData();
      // v1 → v2 为恒等迁移（只做加法，无字段换算）
      const result = runMigrations(data, 1);
      expect(result).toBe(data);
    });

    it('不修改传入的原始数据', () => {
      const data = createMinimalBackupData();
      const original = { ...data };
      runMigrations(data, 1);
      // 原对象未被修改（纯函数语义）
      expect(data).toEqual(original);
    });
  });

  describe('MigrationService 迁移服务', () => {
    beforeEach(async () => {
      await db.runtime_gameState.clear();
    });

    it('runStartupMigration 在存档已是最新版本时返回 migratedRecords: 0', async () => {
      // Arrange：写入 dataVersion = CURRENT_DATA_VERSION 的 gameState
      await db.runtime_gameState.put({
        id: 'gameState',
        dataVersion: CURRENT_DATA_VERSION,
      });

      // Act
      const service = new MigrationService();
      const result = await service.runStartupMigration();

      // Assert
      expect(result.success).toBe(true);
      expect(result.fromVersion).toBe(CURRENT_DATA_VERSION);
      expect(result.toVersion).toBe(CURRENT_DATA_VERSION);
      expect(result.migratedRecords).toBe(0);
      expect(result.error).toContain('最新版本');
    });

    it('runStartupMigration 在无 gameState 时按 v1 起算并执行 1→2 迁移', async () => {
      // Arrange：不写入 gameState（service 按 `?? 1` 视为 v1 基线），但需存在版本戳行才能推进
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      vi.spyOn(BackupService.prototype, 'exportPreMigrationBackup').mockResolvedValue({
        localStored: true,
        downloadStored: true,
      });

      // Act
      const service = new MigrationService();
      const result = await service.runStartupMigration();

      // Assert：v1 → v2 恒等迁移成功，版本戳推进
      expect(result.success).toBe(true);
      expect(result.fromVersion).toBe(1);
      expect(result.toVersion).toBe(CURRENT_DATA_VERSION);
      expect(result.migratedRecords).toBe(0);
      vi.restoreAllMocks();
    });

    it('migrationService 单例是 MigrationService 类的实例', () => {
      expect(migrationService).toBeInstanceOf(MigrationService);
    });

    // -------------------- P15-920 / P17-031：迁移前强制留存预备份 --------------------
    it('P15-920：真实迁移路径下预备份留存先于数据写回发生', async () => {
      // 1. Arrange：低版本存档（dataVersion = 1）触发真实迁移路径；
      //    MigrationService 内部 new BackupService()，故 spy 原型而非实例
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      const backupSpy = vi
        .spyOn(BackupService.prototype, 'exportPreMigrationBackup')
        .mockResolvedValue({ localStored: true, downloadStored: true });
      const importSpy = vi.spyOn(ImportService.prototype, 'importData');

      // 2. Act
      const service = new MigrationService();
      const result = await service.runStartupMigration();

      // 3. Assert：预备份恰好留存一次，且发生在 importData 写回之前（调用序号可比序）
      expect(result.success).toBe(true);
      expect(backupSpy).toHaveBeenCalledTimes(1);
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(backupSpy.mock.invocationCallOrder[0]).toBeLessThan(
        importSpy.mock.invocationCallOrder[0]
      );
      // 迁移完成后版本戳推进到当前版本
      const gameState = await db.runtime_gameState.get('gameState');
      expect(gameState?.dataVersion).toBe(CURRENT_DATA_VERSION);

      backupSpy.mockRestore();
      importSpy.mockRestore();
    });

    // -------------------- P18-014：迁移写回后通知运行时缓存收口 --------------------
    it('P18-014：真实迁移写回成功后发一次 DATA_IMPORTED', async () => {
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      vi.spyOn(BackupService.prototype, 'exportPreMigrationBackup').mockResolvedValue({
        localStored: true,
        downloadStored: true,
      });
      const emitSpy = vi.spyOn(eventBus, 'emit');

      const service = new MigrationService();
      const result = await service.runStartupMigration();

      expect(result.success).toBe(true);
      const signals = emitSpy.mock.calls.filter(([event]) => event === GameEvents.DATA_IMPORTED);
      expect(signals).toHaveLength(1);
      expect(signals[0][1]).toBeNull();

      emitSpy.mockRestore();
    });

    it('P18-014：预备份双通道皆失败中止迁移时不发 DATA_IMPORTED（未改写数据）', async () => {
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      vi.spyOn(BackupService.prototype, 'exportPreMigrationBackup').mockRejectedValue(
        new Error('双通道均失败'),
      );
      const emitSpy = vi.spyOn(eventBus, 'emit');

      const service = new MigrationService();
      const result = await service.runStartupMigration();

      expect(result.success).toBe(false);
      expect(
        emitSpy.mock.calls.filter(([event]) => event === GameEvents.DATA_IMPORTED),
      ).toHaveLength(0);

      emitSpy.mockRestore();
    });

    it('P17-031：下载导出失败但 localStorage 暂存成功时迁移放行', async () => {
      // 无下载能力环境的降级路径：预备份走 localStorage 通道，不再永久中止
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      const backupSpy = vi
        .spyOn(BackupService.prototype, 'exportPreMigrationBackup')
        .mockResolvedValue({ localStored: true, downloadStored: false });
      const importSpy = vi.spyOn(ImportService.prototype, 'importData');

      const service = new MigrationService();
      const result = await service.runStartupMigration();

      expect(result.success).toBe(true);
      expect(importSpy).toHaveBeenCalledTimes(1);
      const gameState = await db.runtime_gameState.get('gameState');
      expect(gameState?.dataVersion).toBe(CURRENT_DATA_VERSION);

      backupSpy.mockRestore();
      importSpy.mockRestore();
    });

    it('P17-031：localStorage 暂存失败但下载导出成功时迁移放行', async () => {
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      const backupSpy = vi
        .spyOn(BackupService.prototype, 'exportPreMigrationBackup')
        .mockResolvedValue({ localStored: false, downloadStored: true });
      const importSpy = vi.spyOn(ImportService.prototype, 'importData');

      const service = new MigrationService();
      const result = await service.runStartupMigration();

      expect(result.success).toBe(true);
      expect(importSpy).toHaveBeenCalledTimes(1);
      const gameState = await db.runtime_gameState.get('gameState');
      expect(gameState?.dataVersion).toBe(CURRENT_DATA_VERSION);

      backupSpy.mockRestore();
      importSpy.mockRestore();
    });

    it('P15-920：预备份双通道皆失败时迁移中止，返回失败且未改写任何数据', async () => {
      // 1. Arrange：低版本存档 + 库内业务数据；双通道均失败时维持"中止保安全"底线
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      await db.config_mobs.put({ id: 'mob_keep', name: '迁移前怪物' } as never);
      const backupSpy = vi
        .spyOn(BackupService.prototype, 'exportPreMigrationBackup')
        .mockResolvedValue({ localStored: false, downloadStored: false });
      const importSpy = vi.spyOn(ImportService.prototype, 'importData');

      // 2. Act
      const service = new MigrationService();
      const result = await service.runStartupMigration();

      // 3. Assert：迁移中止并回传含"预备份"的错误；写回从未发生，数据原样保留
      expect(result.success).toBe(false);
      expect(result.error).toContain('预备份');
      expect(importSpy).not.toHaveBeenCalled();
      const gameState = await db.runtime_gameState.get('gameState');
      expect(gameState?.dataVersion).toBe(1);
      const mob = await db.config_mobs.get('mob_keep');
      expect(mob?.name).toBe('迁移前怪物');

      backupSpy.mockRestore();
      importSpy.mockRestore();
    });

    it('P17-031：预备份创建抛错时迁移中止且不改写数据', async () => {
      await db.runtime_gameState.put({ id: 'gameState', dataVersion: 1 });
      const backupSpy = vi
        .spyOn(BackupService.prototype, 'exportPreMigrationBackup')
        .mockRejectedValue(new Error('数据库读取失败'));
      const importSpy = vi.spyOn(ImportService.prototype, 'importData');

      const service = new MigrationService();
      const result = await service.runStartupMigration();

      expect(result.success).toBe(false);
      expect(result.error).toContain('预备份创建失败');
      expect(importSpy).not.toHaveBeenCalled();
      const gameState = await db.runtime_gameState.get('gameState');
      expect(gameState?.dataVersion).toBe(1);

      backupSpy.mockRestore();
      importSpy.mockRestore();
    });
  });
});
