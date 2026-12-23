/**
 * @fileoverview 数据迁移服务
 * @description
 *   提供启动时手动迁移全量存档的能力。
 *
 *   迁移流程：
 *   1. 读取 runtime_gameState.dataVersion（当前存档版本戳）
 *   2. 若 dataVersion < CURRENT_DATA_VERSION，先导出迁移预备份（P15-920，
 *      P17-031 改双通道：localStorage 暂存 + 下载导出；两路皆失败即中止
 *      且不触碰任何数据）
 *   3. 收集全量数据为 BackupData
 *   4. 调用 runMigrations 运行迁移链
 *   5. 清空所有表，写入迁移后的数据（复用 ImportService.importData）
 *   6. 更新 runtime_gameState.dataVersion = CURRENT_DATA_VERSION
 *
 *   复用 BackupService.collectAllData 读取数据，复用 ImportService.importData 写回数据，
 *   确保迁移路径与备份导入路径一致，避免两套写入逻辑分叉。
 *
 * @module data/migrations
 */
import { db } from '../core';
import { runMigrations } from './index';
import type { MigrationResult } from './types';
import type { PreMigrationBackupResult } from '../types';
import { CURRENT_DATA_VERSION, APP_VERSION } from '@/config/version';
import { BackupService } from '../backup';
import { ImportService } from '../importer';

/**
 * 数据迁移服务
 *
 * 提供启动时手动迁移全量存档的能力。单机游戏存档量小，全量读写无性能瓶颈，
 * 且用户可控（迁移前可提示备份）。
 */
export class MigrationService {
  /**
   * 执行启动时全量迁移
   *
   * 流程：
   * 1. 读取 runtime_gameState.dataVersion（当前存档版本戳）
   * 2. 若 dataVersion < CURRENT_DATA_VERSION，收集全量数据并迁移
   * 3. 清空并重写所有表（复用 ImportService.importData）
   * 4. 更新版本戳
   *
   * @returns 迁移结果
   */
  async runStartupMigration(): Promise<MigrationResult> {
    // 1. 读取当前版本戳
    const gameState = await db.runtime_gameState.get('gameState');
    const fromVersion = gameState?.dataVersion ?? 1;

    // P11-500 修复：区分版本相等与版本降级
    if (fromVersion === CURRENT_DATA_VERSION) {
      return {
        success: true,
        fromVersion,
        toVersion: CURRENT_DATA_VERSION,
        migratedRecords: 0,
        error: '当前存档已是最新版本，无需迁移'
      };
    }

    if (fromVersion > CURRENT_DATA_VERSION) {
      return {
        success: false,
        fromVersion,
        toVersion: CURRENT_DATA_VERSION,
        migratedRecords: 0,
        error: '存档版本高于当前应用版本，请更新应用'
      };
    }

    try {
      // 2. P15-920 修复：全量改写前先导出一份"预备份"存档
      //    迁移会在单个事务里清空并重写所有表，一旦迁移链或写回失败，
      //    改写前的数据再无第二份副本可回灌。
      //    P17-031 修复：预备份改双通道（localStorage 暂存 + 下载导出），
      //    原实现仅 downloadBlob 一条通道，无下载能力的嵌入环境会因此永久
      //    中止迁移。现两路至少一路留住副本即放行，全部失败才中止，
      //    不触碰任何数据。
      const backupService = new BackupService();
      let preBackup: PreMigrationBackupResult;
      try {
        preBackup = await backupService.exportPreMigrationBackup();
      } catch (backupError) {
        return {
          success: false,
          fromVersion,
          toVersion: fromVersion,
          migratedRecords: 0,
          error: `迁移已中止：预备份创建失败（${(backupError as Error).message}），未改写任何数据。`
            + `请先通过"导出存档"手动备份后再重试迁移`
        };
      }
      if (!preBackup.localStored && !preBackup.downloadStored) {
        return {
          success: false,
          fromVersion,
          toVersion: fromVersion,
          migratedRecords: 0,
          error: '迁移已中止：预备份 localStorage 暂存与下载导出均失败，未改写任何数据。'
            + '请先通过"导出存档"手动备份后再重试迁移'
        };
      }

      // 3. 收集全量数据（复用 BackupService.collectAllData）
      const data = await backupService.collectAllData();

      // 4. 运行迁移链
      const migratedData = runMigrations(data, fromVersion);

      // 5. 写回迁移后的数据（复用 ImportService.importData）
      //    P8-016 修复：importData 为覆盖式写入（bulkPut），不删除已有记录。
      //    P17-019 修复：迁移链把某表清空（{}/[]）时，importData 按空快照 clear
      //    目标表，"迁移需删除"场景不再残留旧数据成混合态（缺字段才跳过不动）。
      //    P15-902 修复：版本戳写入移入 importData 的同一事务（onBeforeCommit 回调）——
      //    原实现数据导入与版本戳 update 分属两事务，中途崩溃或 update 命中 0 行时
      //    数据已改写而 dataVersion 未升，重启后迁移链在已迁移数据上重跑、字段重复变换。
      //    现两者原子推进：回调抛错（含 update 命中 0 行）即回滚整个导入事务。
      const importService = new ImportService();
      const importResult = await importService.importData(migratedData, undefined, async () => {
        const updatedCount = await db.runtime_gameState.update('gameState', {
          dataVersion: CURRENT_DATA_VERSION,
          appVersion: APP_VERSION
        });
        if (updatedCount === 0) {
          throw new Error('更新版本戳失败：runtime_gameState 中不存在 gameState 记录');
        }
      });

      // P7-004 修复：校验 importData 返回值，失败时不更新版本戳（版本戳已并入事务，
      // 导入失败即意味着版本戳同样未写入）
      if (!importResult.success) {
        return {
          success: false,
          fromVersion,
          toVersion: fromVersion,
          migratedRecords: 0,
          error: `数据写入失败: ${importResult.error ?? '未知错误'}`
        };
      }

      return {
        success: true,
        fromVersion,
        toVersion: CURRENT_DATA_VERSION,
        migratedRecords: Object.keys(migratedData.characters).length
      };
    } catch (error) {
      return {
        success: false,
        fromVersion,
        toVersion: fromVersion,
        migratedRecords: 0,
        error: (error as Error).message
      };
    }
  }
}

/** 迁移服务单例 */
export const migrationService = new MigrationService();
