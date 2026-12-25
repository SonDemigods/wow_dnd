/**
 * 数据库相关配置
 *
 * 包含数据库连接、重试策略和备份的配置常量。
 * 类型定义位于 modules/data/types.ts，调用方应直接从该模块导入类型。
 * P2-80 修复：移除无意义的类型再导出，避免同一类型存在两个导入入口。
 */

import type {
  DatabaseConfig,
  DBServiceConfig,
  BackupConfig
} from '../modules/data/types';

/**
 * 数据库连接配置
 *
 * 数据库名改名（wow_dnd_game → wow_dnd_game_v1）让旧库自然废弃：
 * Dexie 不允许版本降级，若保留原名则必须保留 version(1/2/3) 链；
 * 改名后旧库不被读取，新库从 version(1) 干净开始。
 */
export const DATABASE_CONFIG: DatabaseConfig = {
  name: 'wow_dnd_game_v1'
};

/**
 * 数据库服务重试配置
 */
export const DB_SERVICE_CONFIG: DBServiceConfig = {
  maxRetries: 3,
  delay: 1000,
  backoff: 'exponential'
};

/**
 * 数据备份配置
 *
 * 自动备份 localStorage 功能已移除（autoBackupKey / maxAutoBackups 删除），
 * 仅保留手动导出/导入（JSON 文件下载/上传）。
 *
 * P15-910 修复：backupVersion 长期停留在 v1.0，而 BackupData 结构历经多轮变更
 * 未升版，导致"备份文件版本"与实际结构代际脱节。现按结构演进史升版至 v1.5：
 * - v1.0：版本基线重置后的初始结构
 * - v1.1：P3-116 全局状态收敛（gameSettings 合并进 gameState）
 * - v1.2~v1.4：P6-200 补齐 5 张配置表、P7-001 补 runtime_shopSoldItems、
 *   P9-060 adventureLog 改数组、P10-002 char_quests 改数组（历史上未落盘版本号）
 * - v1.5：P14-703 runtime_combatLogs 主键改 battleLogId 后的当前结构（本次落盘）
 * - v1.6：C3 新增 config_enchant_definitions / config_deconstruct_rules 两张备份表，
 *   `char_inventory` / `char_equipment` 内联附魔实例字段（DES-005）
 *
 * supportedVersions 保留历史代际 v1.0 / v1.1 / v1.5 / v1.6：导入侧对缺表/空表是"不动目标表"
 * 的宽松语义（P15-900），旧代际备份仍可安全导入，升版不得误伤存量备份。
 * 真正的数据字段迁移判定不以 backupVersion 为依据，而以备份内
 * gameState.dataVersion 与 CURRENT_DATA_VERSION 的比较为准（P15-904 / P14-704）。
 */
export const BACKUP_CONFIG: BackupConfig = {
  backupVersion: 'v1.6',
  supportedVersions: ['v1.0', 'v1.1', 'v1.5', 'v1.6']
};
