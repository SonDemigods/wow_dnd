/**
 * @fileoverview P15 系列缺陷回归测试：data/importer.ts 与 data/migrations/service.ts
 *
 * 覆盖：
 * - P15-900：备份缺表不得清空目标表（空表语义已由 P17-019 修订：字段存在但为空→清空恢复快照）
 * - P15-901：旧战斗日志行缺 battleLogId 时导入规范化回填，不再 DataError
 * - P15-902：importData 的 onBeforeCommit 回调与数据写入同事务原子推进
 * - P15-903：角色键控记录归属校验，越权/孤立记录被剔除并上报
 * - P15-904：无法识别备份数据版本时显式拒绝，禁止静默按最新版处理
 * - P15-910：备份代际闸门（supportedVersions）放行历史代际，requiresMigration 已删除
 * - P15-911：校验和覆盖闸门字段（新口径）+ 旧口径回退兼容存量备份 + 校验和先行
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '@/modules/data/core';
import type { GameStateStorage } from '@/modules/data/core';
import type { BackupData, BackupFile } from '@/modules/data/types';
import type { CharacterDataStorage } from '@/modules/character/types';
import { BACKUP_CONFIG } from '@/config/database';
import { CURRENT_DATA_VERSION } from '@/config/version';
import { errorHandler } from '@/services/ErrorHandler';

vi.mock('@/services/ErrorHandler', () => ({
  errorHandler: { report: vi.fn() },
}));

const { ImportService } = await import('@/modules/data/importer');
// P15-911：导入侧双口径校验和需由测试自行签算（新口径含闸门字段，旧口径仅 data）
const { calculateChecksum, calculateBackupChecksum } = await import('@/modules/data/backup');

/** 构造最小可用的备份数据（除 characters 外全部为空） */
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

/** 读取私有方法 extractBackupDataVersion（测试专用收口断言） */
function extractVersion(service: object, data: BackupData): number | undefined {
  return (service as unknown as {
    extractBackupDataVersion: (d: BackupData) => number | undefined;
  }).extractBackupDataVersion(data);
}

describe('P15-900 导入缺表不清空目标表', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.config_factions.clear();
    await db.config_mobs.clear();
    await errorHandler.report.mockClear();
  });

  it('备份缺失某表字段时目标表既有数据保留', async () => {
    // Arrange：库内已有配置数据
    await db.config_factions.bulkPut([
      { id: 'f1', name: '既有阵营', icon: 'x', color: '#000', description: '' },
    ] as never);

    // Act：导入一份不带 factions 字段的备份
    const result = await service.importData(makeBackupData({
      characters: { c1: makeCharacter('c1') },
    }));

    // Assert：导入成功，但既有表未被清空
    expect(result.success).toBe(true);
    expect(result.skippedStores).toContain('config_factions');
    const kept = await db.config_factions.toArray();
    expect(kept.map((f) => f.id)).toEqual(['f1']);
  });

  it('备份带该表非空数据时仍然先清空再写入（保留 P9-018 语义）', async () => {
    // Arrange：库内已有旧 mobs 数据
    await db.config_mobs.bulkPut([
      { id: 'mob_old', name: '旧怪物', dangerLevel: '安全' },
    ] as never);

    // Act：导入带新 mobs 的备份
    const result = await service.importData(makeBackupData({
      characters: { c1: makeCharacter('c1') },
      mobs: [{ id: 'mob_new', name: '新怪物', dangerLevel: '危险' }],
    }));

    // Assert：旧数据被替换
    expect(result.success).toBe(true);
    expect(result.importedStores).toContain('config_mobs');
    const rows = await db.config_mobs.toArray();
    expect(rows.map((m) => m.id)).toEqual(['mob_new']);
  });
});

describe('P15-901 旧战斗日志行导入规范化', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.runtime_combatLogs.clear();
  });

  it('缺 battleLogId 的旧行回填为 combatId 且导入不抛 DataError', async () => {
    // Arrange：v1 时代旧行（主键语义 combatId，无 battleLogId 字段）
    const data = makeBackupData({
      characters: { c1: makeCharacter('c1') },
      combat: {
        'c-9': {
          combatId: 'c-9',
          timestamp: 123,
          turn: 1,
          actorType: 'system',
          actorId: 'sys',
          actorName: '系统',
          eventType: 'combat_start',
          message: '战斗开始',
        } as never,
      },
    });

    // Act
    const result = await service.importData(data);

    // Assert：导入成功且行已带 battleLogId（delete(battleLogId)/backup 往返口径统一）
    expect(result.success).toBe(true);
    const rows = await db.runtime_combatLogs.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].battleLogId).toBe('c-9');
    expect(rows[0].combatId).toBe('c-9');
  });
});

describe('P15-902 导入数据与版本戳原子推进（onBeforeCommit）', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_data.clear();
  });

  it('回调抛错时整个导入事务回滚', async () => {
    // Arrange
    const data = makeBackupData({ characters: { c1: makeCharacter('c1') } });

    // Act：回调模拟版本戳写入失败（如 update 命中 0 行）
    const result = await service.importData(data, undefined, async () => {
      throw new Error('更新版本戳失败：runtime_gameState 中不存在 gameState 记录');
    });

    // Assert：导入失败且数据未写入（同事务回滚）
    expect(result.success).toBe(false);
    expect(result.error).toContain('更新版本戳失败');
    const rows = await db.char_data.toArray();
    expect(rows).toHaveLength(0);
  });

  it('回调成功时数据与回调效果一并提交', async () => {
    // Arrange
    let called = false;
    const data = makeBackupData({ characters: { c1: makeCharacter('c1') } });

    // Act
    const result = await service.importData(data, undefined, async () => {
      called = true;
    });

    // Assert
    expect(result.success).toBe(true);
    expect(called).toBe(true);
    const rows = await db.char_data.toArray();
    expect(rows.map((r) => r.characterId)).toEqual(['c1']);
  });
});

describe('P15-903 角色键控记录归属校验', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_inventory.clear();
    await db.char_quests.clear();
    await errorHandler.report.mockClear();
  });

  it('剔除不属于备份角色的背包/任务记录并上报，currentCharacterId 置空', async () => {
    // Arrange：备份只含角色 c1，但注入了越权角色 evil 的数据
    const data = makeBackupData({
      characters: { c1: makeCharacter('c1') },
      inventory: {
        c1: { characterId: 'c1', items: [] },
        evil: { characterId: 'evil', items: [] },
      } as never,
      quests: [
        { characterId: 'c1', questId: 'q1', status: 'in_progress', progress: [], acceptedAt: 1 },
        { characterId: 'evil', questId: 'q2', status: 'completed', progress: [], acceptedAt: 1 },
      ] as never,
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

    // Assert：evil 记录未入库，正常角色数据完整
    expect(result.success).toBe(true);
    const inventories = await db.char_inventory.toArray();
    expect(inventories.map((i) => i.characterId)).toEqual(['c1']);
    const quests = await db.char_quests.toArray();
    expect(quests.map((q) => q.characterId)).toEqual(['c1']);
    // currentCharacterId 指向不存在角色 → 置空
    const gs = await db.runtime_gameState.get('gameState');
    expect(gs?.currentCharacterId).toBeNull();
    // 违规记录已上报
    expect(errorHandler.report).toHaveBeenCalled();
  });
});

describe('P15-904 备份数据版本识别失败显式拒绝', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(() => {
    service = new ImportService();
  });

  it('gameState 完全缺失时返回 undefined（由 importBackup 拒绝导入）', () => {
    expect(extractVersion(service, makeBackupData())).toBeUndefined();
  });

  it('gameState 记录以其它 id 存放但带合法 dataVersion 时可识别', () => {
    const data = makeBackupData({
      gameState: {
        legacy_id: { id: 'legacy_id', dataVersion: 1 } as GameStateStorage,
      },
    });
    expect(extractVersion(service, data)).toBe(1);
  });

  it('dataVersion 非法（字符串/NaN）时视为不可识别', () => {
    const data = makeBackupData({
      gameState: {
        gameState: { id: 'gameState', dataVersion: 'x' } as unknown as GameStateStorage,
      },
    });
    expect(extractVersion(service, data)).toBeUndefined();
  });

  it('importBackup 对不可识别版本的备份返回失败且错误信息可操作', async () => {
    // Arrange：构造一个校验和正确但无版本戳的备份文件
    const backupPayload: {
      version: string;
      timestamp: string;
      gameVersion: string;
      data: BackupData;
      checksum: string;
    } = {
      version: 'v1.0',
      timestamp: new Date().toISOString(),
      gameVersion: '1.0.0',
      data: makeBackupData({ characters: { c1: makeCharacter('c1') } }),
      checksum: '',
    };
    // P15-911：按旧口径（仅 data）签算校验和，导入侧的旧口径回退使其通过完整性校验，
    // 用例得以聚焦"版本戳缺失被显式拒绝"这一断言
    backupPayload.checksum = await calculateChecksum(backupPayload.data);
    const file = new File([JSON.stringify(backupPayload)], 'bad.json', {
      type: 'application/json',
    });

    // Act
    const result = await service.importBackup(file);

    // Assert：显式拒绝而非静默按最新版导入
    expect(result.success).toBe(false);
    expect(result.error ?? '').toContain('无法识别备份的数据版本');
  });
});

// ============================================================================
// P15-910 / P15-911：备份代际闸门与校验和口径
// ============================================================================

/** 构造带合法数据版本戳、可通过全部导入闸门的最小备份数据 */
function makeVersionedBackupData(): BackupData {
  return makeBackupData({
    characters: { c1: makeCharacter('c1') },
    inventory: { c1: { characterId: 'c1', items: [] } } as never,
    gameState: {
      gameState: { id: 'gameState', dataVersion: CURRENT_DATA_VERSION } as GameStateStorage,
    },
  });
}

/** 把备份信封对象序列化为导入/校验用的 File */
function payloadToFile(payload: unknown): File {
  return new File([JSON.stringify(payload)], 'backup.json', { type: 'application/json' });
}

describe('P15-910 备份代际闸门与历史代际放行', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_data.clear();
    await db.char_inventory.clear();
    await db.runtime_gameState.clear();
  });

  it('历史代际 v1.0 / v1.1 备份仍通过校验（升版不误伤存量备份）', async () => {
    // Arrange & Act：两个历史代际分别校验
    for (const version of ['v1.0', 'v1.1']) {
      const data = makeVersionedBackupData();
      const payload = {
        version,
        timestamp: Date.now(),
        gameVersion: '1.0.0',
        // 旧代际备份按旧口径（仅 data）签算校验和
        checksum: await calculateChecksum(data),
        data,
      };

      // Assert
      await expect(service.validateBackup(payloadToFile(payload))).resolves.toMatchObject({
        success: true,
        version,
      });
    }
  });

  it('未声明 backupVersion 但校验和与数据版本合法的存量备份放行并成功导入', async () => {
    // Arrange：无 version 字段的旧格式信封 + 旧口径校验和
    const data = makeVersionedBackupData();
    const payload = {
      timestamp: Date.now(),
      gameVersion: '1.0.0',
      checksum: await calculateChecksum(data),
      data,
    };

    // Act
    const result = await service.importBackup(payloadToFile(payload));

    // Assert：代际闸门不因缺失标识而误伤，数据确实落库
    expect(result.success).toBe(true);
    expect(result.importedStores).toContain('char_data');
    const rows = await db.char_data.toArray();
    expect(rows.map((r) => r.characterId)).toEqual(['c1']);
  });

  it('显式声明未知代际的备份被拒绝导入（重算校验和后仍被代际闸门拦下）', async () => {
    // Arrange：校验和不是签名，攻击者可重算——闸门必须独立生效
    const payload = {
      version: 'v9.9',
      timestamp: Date.now(),
      gameVersion: '1.0.0',
      data: makeVersionedBackupData(),
      checksum: '',
    };
    payload.checksum = await calculateBackupChecksum(payload);

    // Act
    const result = await service.importBackup(payloadToFile(payload));

    // Assert
    expect(result.success).toBe(false);
    expect(result.error ?? '').toContain('不受支持');
    expect(await db.char_data.count()).toBe(0);
  });

  it('代际白名单包含当前导出代际（新导出备份必然过闸门）', async () => {
    expect(BACKUP_CONFIG.supportedVersions).toContain(BACKUP_CONFIG.backupVersion);
    expect(service.checkVersionCompatibility(BACKUP_CONFIG.backupVersion).compatible).toBe(true);
  });
});

describe('P15-911 校验和覆盖闸门字段与旧口径回退', () => {
  let service: InstanceType<typeof ImportService>;

  beforeEach(async () => {
    service = new ImportService();
    await db.char_data.clear();
    await db.char_inventory.clear();
    await db.runtime_gameState.clear();
  });

  it('新导出的备份：校验和覆盖 version/gameVersion/timestamp + data', async () => {
    // Arrange
    const { BackupService } = await import('@/modules/data/backup');
    const backup = await new BackupService().createBackup();

    // Act & Assert：新口径与备份内记录的校验和一致，且已不同于旧口径（仅 data）
    expect(backup.checksum).toBe(await calculateBackupChecksum(backup));
    expect(backup.checksum).not.toBe(await calculateChecksum(backup.data));
  });

  it('篡改 version / gameVersion / timestamp 而未重算校验和时拒绝导入', async () => {
    // Arrange：先签算一份合法的 v1.5 备份
    const data = makeVersionedBackupData();
    const base = {
      version: BACKUP_CONFIG.backupVersion,
      timestamp: Date.now(),
      gameVersion: '1.0.0',
      data,
      checksum: '',
    };
    base.checksum = await calculateBackupChecksum(base);

    // Act & Assert：闸门字段逐个改写，均被完整性校验发现
    for (const tampered of [
      { ...base, version: 'v1.1' },
      { ...base, gameVersion: '9.9.9' },
      { ...base, timestamp: base.timestamp + 1 },
    ]) {
      const result = await service.importBackup(payloadToFile(tampered));
      expect(result.success).toBe(false);
      expect(result.error ?? '').toContain('损坏');
    }
    expect(await db.char_data.count()).toBe(0);
  });

  it('校验和先于迁移判定：完整性失败时报"损坏"而非"无法识别版本"', async () => {
    // Arrange：既无数据版本戳（P15-904 会拒绝）又带错误校验和（P15-911 更早拒绝）
    const payload = {
      version: BACKUP_CONFIG.backupVersion,
      timestamp: Date.now(),
      gameVersion: '1.0.0',
      checksum: 'deadbeef',
      data: makeBackupData({ characters: { c1: makeCharacter('c1') } }),
    };

    // Act
    const result = await service.importBackup(payloadToFile(payload));

    // Assert：证明未采信 version/dataVersion 做迁移判定
    expect(result.success).toBe(false);
    expect(result.error ?? '').toContain('损坏');
  });

  it('新口径校验和同样被接受（新导出备份可直接回灌）', async () => {
    // Arrange
    const backup: BackupFile = {
      version: BACKUP_CONFIG.backupVersion,
      timestamp: Date.now(),
      gameVersion: '1.0.0',
      checksum: '',
      data: makeVersionedBackupData(),
    };
    backup.checksum = await calculateBackupChecksum(backup);

    // Act
    const result = await service.importBackup(payloadToFile(backup));

    // Assert
    expect(result.success).toBe(true);
    expect(result.importedStores).toContain('runtime_gameState');
  });
});
