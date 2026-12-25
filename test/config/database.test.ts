/**
 * @fileoverview 数据库配置常量单元测试
 * @description 验证 @/config/database 中三项配置的结构不变量：
 * - DATABASE_CONFIG：name 非空（版本基线重构后为 wow_dnd_game_v1，已删除 version 死字段）
 * - DB_SERVICE_CONFIG：maxRetries 非负、delay 正数、backoff 为 exponential
 * - BACKUP_CONFIG：backupVersion 为 v1.5、supportedVersions 为 ['v1.0','v1.1','v1.5']
 *   （P15-910 升版：代际标识与 BackupData 实际结构对齐，同时保留历史代际避免误伤；
 *   版本基线重构后删除 autoBackupKey / maxAutoBackups，自动备份功能移除）
 *
 * supportedVersions 未包含当前版本会导致存档导入校验失败。
 */
import { describe, it, expect } from 'vitest';
import { DATABASE_CONFIG, DB_SERVICE_CONFIG, BACKUP_CONFIG } from '@/config/database';

describe('DATABASE_CONFIG 数据库连接配置', () => {
  it('name 为非空字符串', () => {
    expect(typeof DATABASE_CONFIG.name).toBe('string');
    expect(DATABASE_CONFIG.name.length).toBeGreaterThan(0);
  });

  it('name 为 wow_dnd_game_v1（改名让旧库自然废弃）', () => {
    expect(DATABASE_CONFIG.name).toBe('wow_dnd_game_v1');
  });

  it('不再包含 version 字段（死字段已删除）', () => {
    expect('version' in DATABASE_CONFIG).toBe(false);
  });
});

describe('DB_SERVICE_CONFIG 重试配置', () => {
  it('maxRetries 为非负整数', () => {
    expect(Number.isInteger(DB_SERVICE_CONFIG.maxRetries)).toBe(true);
    expect(DB_SERVICE_CONFIG.maxRetries).toBeGreaterThanOrEqual(0);
  });

  it('delay 为正数', () => {
    expect(DB_SERVICE_CONFIG.delay).toBeGreaterThan(0);
  });

  it('backoff 为 exponential', () => {
    expect(DB_SERVICE_CONFIG.backoff).toBe('exponential');
  });
});

describe('BACKUP_CONFIG 备份配置', () => {
  // P15-910 契约变更：BackupData 结构历经 P6-200/P7-001/P9-060/P10-002/P14-703 多轮变更后
  // backupVersion 由恒定的 v1.0 升版至 v1.5，代际标识需与实际结构一致
  // C3 变更：备份新增附魔定义/分解规则两张配置表，代际升至 v1.6
  it('backupVersion 为 v1.6（BackupData 当前结构代际）', () => {
    expect(BACKUP_CONFIG.backupVersion).toBe('v1.6');
  });

  // P15-910 契约变更：升版不得误伤存量备份，历史代际 v1.0 / v1.1 保留在白名单内
  it('supportedVersions 含当前代际与历史代际 v1.0 / v1.1 / v1.5', () => {
    expect(BACKUP_CONFIG.supportedVersions).toEqual(['v1.0', 'v1.1', 'v1.5', 'v1.6']);
  });

  it('supportedVersions 非空且包含当前 backupVersion', () => {
    expect(BACKUP_CONFIG.supportedVersions.length).toBeGreaterThan(0);
    expect(BACKUP_CONFIG.supportedVersions).toContain(BACKUP_CONFIG.backupVersion);
  });

  // P15-910：代际白名单只影响"结构是否认识"，迁移判定由 gameState.dataVersion 负责，
  // 因此 backupVersion 与 CURRENT_DATA_VERSION 是两条独立版本线，不要求数值同源
  it('当前 backupVersion 是 supportedVersions 的末位（最新代际）', () => {
    expect(BACKUP_CONFIG.supportedVersions[BACKUP_CONFIG.supportedVersions.length - 1]).toBe(
      BACKUP_CONFIG.backupVersion
    );
  });

  it('不再包含 autoBackupKey / maxAutoBackups 字段（自动备份功能已移除）', () => {
    expect('autoBackupKey' in BACKUP_CONFIG).toBe(false);
    expect('maxAutoBackups' in BACKUP_CONFIG).toBe(false);
  });
});
