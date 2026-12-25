/**
 * @fileoverview 迁移注册表与运行入口
 * @description
 *   迁移注册表按版本顺序排列（v1 为版本基线，C3 起登记 1→2 恒等迁移）。
 *   未来版本变更时，在此数组追加 Migration 文件导出。
 *
 *   runMigrations 将备份数据从 fromVersion 逐步迁移到 CURRENT_DATA_VERSION。
 *   恒等迁移只满足版本闸门与补种，不改写既有字段。
 *
 * @module data/migrations
 */
import type { BackupData } from '../types';
import type { Migration } from './types';
import { CURRENT_DATA_VERSION } from '@/config/version';
import { migration_001_c3_equipment_instances } from './001_c3_equipment_instances';

/**
 * 迁移注册表（按版本顺序排列）
 *
 * - v1：版本基线；
 * - 1→2：C3 装备实例/附魔字段与配置表（恒等迁移，仅满足版本闸门）。
 */
export const MIGRATIONS: readonly Migration[] = [
  migration_001_c3_equipment_instances,
];

/**
 * 迁移注册表结构门禁（P21-058）
 *
 * 迁移链由人工登记，注册表本身没有任何编译期保证。以下三类登记错误都会把玩家存档
 * 打进不可恢复的状态，且都要等到某个老存档启动才第一次执行到——必须在运行前拒绝：
 * - `to <= from`：`runMigrations` 的 `while (currentStep < CURRENT)` 靠 `currentStep = m.to`
 *   推进，目标版本不高于源版本即**原地死循环**（启动线程被挂住，无报错、无超时）；
 * - `to > targetVersion`：越过当前代码版本继续往前迁，把数据改成当前代码读不懂的形状；
 * - 同一 `from` 有两条：`find` 只取第一条，另一条静默永不执行，存档停在"半迁移"状态。
 *
 * 空注册表不报错：DATA_VERSION = 1 基线本就无迁移，是否"该有迁移却没有"属于
 * 升版纪律，由测试侧的版本闸门把守（见 test/data/migrations.test.ts），
 * 运行时无法区分"没有变更"与"忘了写迁移"。
 *
 * @param migrations - 待校验的注册表
 * @param targetVersion - 当前代码期望的数据版本
 * @throws 注册表结构非法时抛出中文错误
 */
export function validateMigrationChain(migrations: readonly Migration[], targetVersion: number): void {
  const seenFrom = new Set<number>();
  for (const m of migrations) {
    const label = `迁移 ${m.from}→${m.to}（${m.description}）`;
    if (!Number.isInteger(m.from) || !Number.isInteger(m.to)) {
      throw new Error(`迁移链结构非法：${label} 的端点版本必须是整数`);
    }
    if (m.to <= m.from) {
      throw new Error(`迁移链结构非法：${label} 目标版本未高于源版本，运行会原地死循环或使版本倒退`);
    }
    if (m.to > targetVersion) {
      throw new Error(`迁移链结构非法：${label} 目标版本高于当前数据版本 v${targetVersion}`);
    }
    if (seenFrom.has(m.from)) {
      throw new Error(`迁移链结构非法：存在两条从 v${m.from} 出发的迁移，后者永不执行`);
    }
    seenFrom.add(m.from);
  }
}

/**
 * 运行迁移链
 *
 * 将备份数据从 fromVersion 逐步迁移到 CURRENT_DATA_VERSION。
 * 当前无迁移，直接原样返回。
 *
 * @param data - 备份数据（不会被修改）
 * @param fromVersion - 备份的数据版本
 * @returns 迁移后的新备份数据
 */
export function runMigrations(data: BackupData, fromVersion: number): BackupData {
  // 已是当前版本，无需迁移
  if (fromVersion === CURRENT_DATA_VERSION) {
    return data;
  }
  // P9-022 修复：检测版本降级（备份版本高于当前代码版本），拒绝直接使用高版本数据
  if (fromVersion > CURRENT_DATA_VERSION) {
    throw new Error(`存档版本 v${fromVersion} 高于当前应用版本 v${CURRENT_DATA_VERSION}，可能存在兼容性问题，请更新应用`);
  }
  // P21-058 修复：动数据之前先校验注册表本身，避免把登记错误带进真实写库
  validateMigrationChain(MIGRATIONS, CURRENT_DATA_VERSION);
  // P7-026 修复：改用显式链式步进，从 fromVersion 逐步推进到 CURRENT_DATA_VERSION
  // 每步只匹配 m.from === currentStep 的迁移，应用后推进 currentStep = m.to
  let result = data;
  let currentStep = fromVersion;
  while (currentStep < CURRENT_DATA_VERSION) {
    const migration = MIGRATIONS.find(m => m.from === currentStep);
    if (!migration) {
      // P8-017 修复：迁移链断裂时禁止静默推进
      // 当注册表为空时（无迁移定义），直接返回数据（无迁移可执行）
      if (MIGRATIONS.length === 0) {
        return result;
      }
      throw new Error(`迁移链断裂：找不到从版本 ${currentStep} 开始的迁移步骤`);
    }
    result = migration.migrate(result);
    currentStep = migration.to;
  }
  return result;
}

export type { Migration, MigrationResult } from './types';
