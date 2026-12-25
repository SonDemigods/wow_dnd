/**
 * @fileoverview 数据导入服务
 *
 * 提供游戏数据的导入功能，包括：
 * - 验证备份文件
 * - 导入备份数据
 * - 版本兼容性检查
 *
 * 从 service.ts 拆分而来（QA-11），保持原逻辑与公开 API 完全不变。
 */
import type { Table } from 'dexie';
import { db, getTable } from './core';
import type { AdventureLogData, LogEntry } from '@/modules/log';
import { BACKUP_CONFIG } from '@/config/database';
import { CURRENT_DATA_VERSION } from '@/config/version';
import { runMigrations } from './migrations';
import { eventBus, GameEvents } from '@/modules/bus';
// P17-028 口径：data 位于 services 依赖闭包下游（services → @/modules/db → 各模块 db
// → data），此处保持对 services 叶文件的引用——走 @/services 聚合入口会形成
// services/index ↔ data 的文件级运行时环；模块层消费方统一走 @/services
import { errorHandler } from '@/services/ErrorHandler';

import type {
  BackupFile,
  BackupData,
  ValidationResult,
  ImportResult,
  CompatibilityResult,
  IImportService
} from './types';
import { calculateChecksum, calculateBackupChecksum, TABLES_TO_BACKUP } from './backup';

/**
 * 导入服务类
 *
 * 提供游戏数据的导入功能，包括：
 * - 验证备份文件
 * - 导入备份数据
 * - 版本兼容性检查
 */
export class ImportService implements IImportService {
  /** 支持的备份版本列表 */
  private readonly SUPPORTED_VERSIONS = BACKUP_CONFIG.supportedVersions;

  /**
   * 备份文件大小上限（50MB）
   *
   * P10-012 修复：原 validateBackup 与 importBackup 中各自重复定义的局部常量，
   * 提取为类级别私有常量统一管理。
   */
  private readonly MAX_BACKUP_SIZE = 50 * 1024 * 1024;

  /**
   * 验证备份文件
   *
   * 检查备份文件的格式、完整性和版本兼容性
   * @param file - 备份文件
   * @returns ValidationResult - 验证结果
   */
  async validateBackup(file: File): Promise<ValidationResult> {
    // P10-012 修复：MAX_BACKUP_SIZE 已提取为类级别私有常量
    if (file.size > this.MAX_BACKUP_SIZE) {
      return { success: false, error: '备份文件过大（超过 50MB），请检查是否选择了正确的文件' };
    }
    return new Promise((resolve) => {
      const reader = new FileReader();

      reader.onload = async () => {
        try {
          const content = reader.result as string;
          const backup = JSON.parse(content) as BackupFile;
          resolve(await this.validateBackupData(backup));
        } catch {
          resolve({ success: false, error: '备份文件格式错误' });
        }
      };

      reader.onerror = () => {
        resolve({ success: false, error: '读取文件失败' });
      };

      // P10-013 修复：补充 onabort 回调，与 onerror 一致，防止文件读取被中止时 Promise 永不 resolve
      reader.onabort = () => {
        resolve({ success: false, error: '读取文件失败' });
      };

      reader.readAsText(file);
    });
  }

  /**
   * 验证已解析的备份对象（内部方法）
   *
   * P9-056 修复：抽取公共验证逻辑，供 validateBackup 和 importBackup 复用，
   * 避免重复读取文件——importBackup 读取一次后直接调用本方法校验。
   *
   * P15-911 修复：判定顺序固定为「信封形状 → 校验和 → 版本闸门」。
   * 原实现先信 backup.version 再验校验和，而校验和只覆盖 data，
   * 被改写的 version / gameVersion / timestamp 无从发现；现要求校验和通过后
   * 才采信闸门字段（迁移判定所需的 dataVersion 也在校验和通过后由 importBackup 读取）。
   *
   * P15-910 修复：backupVersion 定位为「结构代际闸门」——只在备份显式声明了
   * supportedVersions 之外的代际时拒绝；未声明代际的存量备份不因本次升版被误伤，
   * 其数据字段是否需要迁移由备份内 gameState.dataVersion 判定（P15-904 已强制该闸门）。
   *
   * @param backup - 已解析的备份对象
   * @returns ValidationResult - 验证结果
   */
  private async validateBackupData(backup: BackupFile): Promise<ValidationResult> {
    // 信封形状：data 必须是对象，否则校验和与后续导入均无意义
    if (!backup || typeof backup !== 'object' || !backup.data || typeof backup.data !== 'object') {
      return { success: false, error: '备份文件格式错误' };
    }

    // P15-911：先验完整性，通过后才允许采信 version / gameVersion / timestamp
    if (!(await this.verifyBackupChecksum(backup))) {
      return { success: false, error: '备份文件已损坏' };
    }

    // P15-910：代际闸门仅对"显式声明的代际"生效；缺代际标识的老备份交由 dataVersion 闸门兜底
    if (backup.version) {
      const compatibility = this.checkVersionCompatibility(backup.version);
      if (!compatibility.compatible) {
        return { success: false, error: compatibility.message };
      }
    }

    return {
      success: true,
      version: backup.version,
      timestamp: backup.timestamp,
      gameVersion: backup.gameVersion
    };
  }

  /**
   * 双口径校验和验证（P15-911 修复）
   *
   * 新口径覆盖 version / gameVersion / timestamp + data，旧口径只覆盖 data。
   * 先按新口径计算，失配再按旧口径回退算一次：旧口径是校验和升版前所有存量备份的
   * 写入口径，不回退会让历史导出的备份全部误判为"损坏"。两种口径都不匹配才判损坏。
   *
   * 安全边界：校验和不是签名（攻击者可自行重算），它只防意外损坏与未被察觉的局部
   * 改写；越权/注入数据的真正防线是 P15-903 归属校验与 P15-904 版本闸门。
   *
   * @param backup - 已解析的备份对象
   * @returns true 表示任一口径匹配
   */
  private async verifyBackupChecksum(backup: BackupFile): Promise<boolean> {
    const newScoped = await calculateBackupChecksum(backup);
    if (newScoped === backup.checksum) {
      return true;
    }
    // 旧口径回退：兼容升版前导出的存量备份
    return (await calculateChecksum(backup.data)) === backup.checksum;
  }

  /**
   * 导入备份文件
   *
   * 验证备份文件后，将数据导入数据库
   * @param file - 备份文件
   * @returns ImportResult - 导入结果
   */
  async importBackup(file: File): Promise<ImportResult> {
    // P9-056 修复：一次 FileReader 读取同时完成校验与导入，避免重复读取文件
    // P10-012 修复：MAX_BACKUP_SIZE 已提取为类级别私有常量
    if (file.size > this.MAX_BACKUP_SIZE) {
      return {
        success: false,
        error: '备份文件过大（超过 50MB），请检查是否选择了正确的文件',
        importedStores: [],
        skippedStores: []
      };
    }

    const reader = new FileReader();
    return new Promise((resolve) => {
      // P2-3：补充 onerror 回调，防止文件读取失败时 Promise 永不 resolve 导致 UI 卡死
      reader.onerror = () => {
        resolve({
          success: false,
          error: '读取文件失败',
          importedStores: [],
          skippedStores: []
        });
      };
      // P10-013 修复：补充 onabort 回调，与 onerror 一致，防止文件读取被中止时 Promise 永不 resolve
      reader.onabort = () => {
        resolve({
          success: false,
          error: '读取文件失败',
          importedStores: [],
          skippedStores: []
        });
      };
      reader.onload = async () => {
        try {
          const content = reader.result as string;
          const backup = JSON.parse(content) as BackupFile;

          // 复用 validateBackupData 校验，无需二次读取文件
          const validation = await this.validateBackupData(backup);
          if (!validation.success) {
            resolve({
              success: false,
              error: validation.error,
              importedStores: [],
              skippedStores: []
            });
            return;
          }

          // P14-704 修复：从备份的 gameState 记录提取数据版本戳（runtime_gameState.dataVersion），
          // 导入前先经迁移链升级。
          // P15-904 修复：无法识别数据版本时显式拒绝导入——原实现 `?? CURRENT_DATA_VERSION`
          // 会把识别失败静默当作最新版，跳过迁移链导致旧结构数据原样入库。
          // P15-911 修复：本段刻意放在 validateBackupData 之后——校验和（含闸门字段的新口径）
          // 未通过的备份不得进入 dataVersion 迁移判定，避免被改写的版本字段左右迁移路径。
          const backupDataVersion = this.extractBackupDataVersion(backup.data);
          if (backupDataVersion === undefined) {
            resolve({
              success: false,
              error:
                '无法识别备份的数据版本（gameState.dataVersion 缺失或非法），' +
                '为避免跳过迁移链导致数据损坏，已拒绝导入',
              importedStores: [],
              skippedStores: []
            });
            return;
          }
          const result = await this.importData(backup.data, backupDataVersion);
          resolve(result);
        } catch (error) {
          resolve({
            success: false,
            error: '导入失败: ' + (error as Error).message,
            importedStores: [],
            skippedStores: []
          });
        }
      };

      reader.readAsText(file);
    });
  }

  /**
   * 检查版本兼容性（结构代际闸门，P15-910 收口）
   *
   * 语义边界：backupVersion 标识的是"备份文件结构代际"，本方法只回答
   * "这代备份我们还认不认识"——显式声明且不在 supportedVersions 白名单内即不兼容，
   * message 带上具体版本信息便于用户排查（如 v0.9 不受支持，当前支持 v1.0, v1.1, v1.5）。
   *
   * P15-910：删除 requiresMigration 返回值。全仓无消费方，且其语义（备份版本 < 最新版本
   * ⇒ 需要迁移）与真实迁移判定重复且互相矛盾：是否需要迁移只由备份内
   * gameState.dataVersion 与 CURRENT_DATA_VERSION 的差决定——判定收敛在
   * extractBackupDataVersion（识别代际内的数据版本）+ importData 的
   * `fromVersion !== CURRENT_DATA_VERSION → runMigrations`（P14-704）这一条已有路径上，
   * 备份文件信封的 backupVersion 不参与迁移决策。
   *
   * @param backupVersion - 备份版本号（结构代际）
   * @returns CompatibilityResult - 兼容性检查结果
   */
  checkVersionCompatibility(backupVersion: string): CompatibilityResult {
    if (this.SUPPORTED_VERSIONS.includes(backupVersion)) {
      return {
        compatible: true,
        message: '版本兼容'
      };
    }
    return {
      compatible: false,
      message: `备份文件版本 ${backupVersion} 不受支持，当前支持版本：${this.SUPPORTED_VERSIONS.join(', ')}`
    };
  }

  /**
   * 从备份数据中提取数据版本戳（P15-904 修复）
   *
   * 优先读约定的 gameState['gameState'].dataVersion；取不到时遍历全部 gameState
   * 记录寻找合法的数值版本戳（兼容以其它 id 存放的旧格式）。
   * 全部寻找失败返回 undefined，由调用方显式拒绝导入，禁止静默按最新版处理。
   */
  private extractBackupDataVersion(data: BackupData): number | undefined {
    if (!data || typeof data !== 'object') {
      return undefined;
    }
    const direct = data.gameState?.gameState?.dataVersion;
    if (typeof direct === 'number' && Number.isFinite(direct)) {
      return direct;
    }
    for (const gs of Object.values(data.gameState ?? {})) {
      if (typeof gs?.dataVersion === 'number' && Number.isFinite(gs.dataVersion)) {
        return gs.dataVersion;
      }
    }
    return undefined;
  }

  /**
   * 归属校验：剔除不属于本备份 characters 集合的角色键控记录（P15-903 修复）
   *
   * 备份校验和只覆盖内容不含签名，攻击者可自算并注入孤立/越权角色记录
   * （bulkPut 按记录自身 characterId 落库）。导入前逐条校验记录归属，
   * 违规记录跳过并经 errorHandler 上报；gameState.currentCharacterId
   * 指向不存在角色时置空。
   *
   * P19-029 修复：`characters` 字段缺失（undefined/null/非对象）时不再把"字段缺失"
   * 折成空集合（`data.characters ?? {}`）。原实现下全部角色键控记录都被判为
   * "不属于备份内任何角色"而裁剪干净，随后 bulkPutIfPresent 的 clear + bulkPut(空)
   * 会清空 char_inventory / char_equipment / char_skills / char_exploration /
   * char_quests / runtime_adventureLogs —— 与 P15-900「备份缺字段不清库」的既定语义
   * 相反，且上报原因是误导性的"记录不属于备份内任何角色"。
   * 现按两条口径处理：缺失却仍带角色键控记录 → 备份结构无效，返回错误由调用方整单拒绝
   * （既不静默清库，也不放行无法校验归属的记录）；缺失且角色键控字段全空 → 返回 null
   * 跳过校验正常导入（与 char_data 自身"缺字段即跳过保留"口径一致）。
   * `characters` 存在但为空对象属合法快照语义（备份确实不含角色），仍按原样裁剪。
   *
   * @returns 备份结构无效时返回可直接展示给用户的拒绝原因；否则返回 null
   */
  private stripForeignCharacterRecords(data: BackupData): string | null {
    // 声明为 unknown：类型上 characters 必填，但导入链路对旧/手工编辑备份不做类型保证
    const characters: unknown = data.characters;
    if (!characters || typeof characters !== 'object' || Array.isArray(characters)) {
      // 角色键控字段：Record 形状的键即 characterId，数组形状的 element.characterId 即归属
      const carrierFields: Array<keyof BackupData> = [
        'inventory',
        'equipment',
        'skills',
        'exploration',
        'quests',
        'adventureLog',
      ];
      const hasRows = (value: unknown): boolean => {
        if (Array.isArray(value)) return value.length > 0;
        return !!value && typeof value === 'object' && Object.keys(value).length > 0;
      };
      const carriers = carrierFields.filter((field) => hasRows(data[field]));
      if (carriers.length > 0) {
        return `备份缺少 characters 字段，却仍带有 ${carriers.join(' / ')} 记录，无法校验记录归属，已拒绝导入`;
      }
      return null;
    }
    const allowedIds = new Set(Object.keys(characters as Record<string, unknown>));
    const report = (storeName: string, ids: string[]) => {
      errorHandler.report(
        new Error(`记录不属于备份内任何角色，已跳过导入: ${ids.join(', ')}`),
        `导入归属校验拒绝(${storeName})`
      );
    };

    // Record 形状的角色键控表：记录键即 characterId（原地删除违规键）
    const recordTables: Array<'inventory' | 'equipment' | 'skills' | 'exploration'> = [
      'inventory',
      'equipment',
      'skills',
      'exploration',
    ];
    for (const field of recordTables) {
      const record = data[field] as Record<string, unknown> | undefined;
      if (!record || typeof record !== 'object') continue;
      const foreign = Object.keys(record).filter((cid) => !allowedIds.has(cid));
      if (foreign.length > 0) {
        for (const cid of foreign) {
          delete record[cid];
        }
        report(field, foreign);
      }
    }

    // 数组形状的角色键控表：按记录自身 characterId 字段校验（原地裁剪违规元素）
    const arrayTables: Array<'quests' | 'adventureLog'> = ['quests', 'adventureLog'];
    for (const field of arrayTables) {
      const items = data[field] as Array<{ characterId?: string } | undefined> | undefined;
      if (!Array.isArray(items)) continue;
      const foreignIds = items
        .filter((it) => !allowedIds.has(it?.characterId ?? ''))
        .map((it) => it?.characterId ?? '(缺失characterId)');
      if (foreignIds.length > 0) {
        for (let i = items.length - 1; i >= 0; i--) {
          if (!allowedIds.has(items[i]?.characterId ?? '')) {
            items.splice(i, 1);
          }
        }
        report(field, foreignIds);
      }
    }

    // gameState.currentCharacterId 必须指向备份内角色，否则置空
    const gs = data.gameState?.gameState;
    if (gs?.currentCharacterId && !allowedIds.has(gs.currentCharacterId)) {
      report('gameState', [String(gs.currentCharacterId)]);
      gs.currentCharacterId = null;
    }
    return null;
  }

  /**
   * 导入数据到数据库
   *
   * 将备份数据写入数据库的各个表。
   *
   * 可见性说明：原为 private，版本号基线重构后改为 public，
   * 供 MigrationService.runStartupMigration 复用（写回迁移后的全量数据）。
   *
   * P4-009 修复：导入前对备份数据做结构性校验，拒绝缺少关键字段的无效备份。
   *
   * P14-704 修复：原注释声明"未来版本变更时调用 runMigrations"但从未实现，
   * 现真正接入迁移链：传入 fromVersion 时先经 runMigrations 逐步升级到
   * CURRENT_DATA_VERSION 再写库；不传则跳过（用于调用方已自行完成迁移的场景，
   * 如 MigrationService.runStartupMigration，避免迁移被重复应用）。
   *
   * @param data - 备份数据
   * @param fromVersion - 备份的数据版本（可选）；传入且与当前版本不一致时执行迁移
   * @param onBeforeCommit - （P15-902 修复）可选的提交前回调，在同一导入事务内、
   *   全部数据写入之后执行；回调抛错将回滚整个导入事务。迁移服务借此把
   *   dataVersion 版本戳写入与数据改写合并为原子操作，避免"数据已迁移而
   *   版本戳未升 → 重启后迁移链重跑"的中间态。
   * @returns ImportResult - 导入结果
   */
  async importData(
    inputData: BackupData,
    fromVersion?: number,
    onBeforeCommit?: () => Promise<void>
  ): Promise<ImportResult> {
    const importedStores: string[] = [];
    const skippedStores: string[] = [];

    // P4-009 修复：结构性校验 — 拒绝非对象类型或 null/undefined 的备份数据
    if (!inputData || (typeof inputData !== 'object')) {
      return { success: false, error: '备份数据格式无效', importedStores, skippedStores };
    }

    // P14-704 修复：由 migrations/index.ts 注册表驱动数据格式升级。
    // 版本相等时 runMigrations 直接原样返回；备份版本高于当前版本时抛错拒绝导入。
    let data: BackupData = inputData;
    if (fromVersion !== undefined && fromVersion !== CURRENT_DATA_VERSION) {
      try {
        data = runMigrations(inputData, fromVersion);
      } catch (error) {
        console.error('数据迁移失败:', error);
        return {
          success: false,
          error: `数据迁移失败: ${(error as Error).message}`,
          importedStores,
          skippedStores
        };
      }
    }

    // P15-901 修复：runtime_combatLogs 主键已改为 battleLogId（P14-703），
    // 旧版备份/旧库导出的行可能缺 battleLogId，直接 bulkPut 会抛 DataError 导致整单回滚。
    // 写库前统一规范化：缺失 battleLogId 的旧行回填为 combatId（与旧主键语义一致），
    // 保证导入后 delete(battleLogId) / backup 往返口径统一。
    if (data.combat && typeof data.combat === 'object') {
      for (const [key, log] of Object.entries(data.combat)) {
        if (log && typeof log === 'object' && !log.battleLogId) {
          log.battleLogId = log.combatId ?? key;
        }
      }
    }

    // P15-903 修复：写库前做角色归属校验，剔除注入的孤立/越权角色记录
    // P19-029 修复：characters 缺失而角色键控字段非空属备份结构无效，整单拒绝（不触碰任何表）
    const ownershipError = this.stripForeignCharacterRecords(data);
    if (ownershipError) {
      errorHandler.report(new Error(ownershipError), '导入归属校验前置拒绝');
      return { success: false, error: ownershipError, importedStores, skippedStores };
    }

    try {
      await db.transaction(
        'rw',
        [
          db.char_data,
          db.char_inventory,
          db.char_quests,
          db.char_equipment,
          db.char_skills,
          db.char_exploration,
          db.runtime_combatLogs,
          db.runtime_adventureLogs,
          db.config_locations,
          db.config_shops,
          db.runtime_gameState,
          db.config_factions,
          db.config_races,
          db.config_classes,
          db.config_items,
          db.config_equipment_items,
          db.config_mobs,
          db.config_bosses,
          db.config_skills,
          // P6-200 修复：补齐遗漏的配置表到导入事务
          db.config_quests,
          db.config_class_equipment,
          db.config_class_passives,
          db.config_class_talents,
          db.config_set_definitions,
          // C3：附魔条目 / 分解规则配置表（DES-005，TABLES_TO_BACKUP 驱动导入）
          db.config_enchant_definitions,
          db.config_deconstruct_rules,
          db.runtime_mapState,
          db.runtime_shopItemsByChar,
          // P7-001 修复：补齐回购表到导入事务（P16-001 起为复合主键表）
          db.runtime_shopSoldItemsByChar,
        ],
        async () => {
          // 辅助函数：Record 形状数据按快照语义导入——字段存在即 clear+bulkPut 覆盖目标表
          // P9-018 修复：导入前 clear 目标表，避免旧数据残留。
          // P15-900 修复：原实现在判空前无条件 clear，旧版本备份缺少某表字段时会把
          // 目标表清空且仅记 skipped，同事务又写回 data_initialized，重启后
          // initializer 跳过补种 → 配置表永久清空。
          // P17-019 修复：P15-900 把"字段缺失"与"字段存在但为空"一并跳过，
          // 迁移链/快照的空表态（{}/[]）无从生效，目标表旧数据残留成混合态。
          // 现按字段存在性分流：缺失（undefined/null，或非对象畸形值）→ 跳过不动
          // （P15-900 语义，旧备份缺表不清库）；字段存在（含空）→ clear+bulkPut
          // 恢复快照语义（空表 bulkPut 空集合即仅清空残留）。
          const bulkPutIfPresent = async <T>(
            table: Table,
            record: Record<string, T> | undefined,
            storeName: string
          ) => {
            if (record === undefined || record === null || typeof record !== 'object') {
              skippedStores.push(storeName);
              return;
            }
            await table.clear();
            await table.bulkPut(Object.values(record));
            importedStores.push(storeName);
          };

          // 辅助函数：数组形状数据按快照语义导入（CODE-34），分流口径同上
          const bulkPutArrayIfPresent = async (
            table: Table,
            items: readonly unknown[] | undefined,
            storeName: string
          ) => {
            if (!Array.isArray(items)) {
              skippedStores.push(storeName);
              return;
            }
            await table.clear();
            await table.bulkPut(items as unknown[]);
            importedStores.push(storeName);
          };

          // P16-001 辅助：商店运行时行规范化。表主键已改为复合键 [characterId+shopId]，
          // 旧版本备份行缺 characterId 会使复合键取值为 undefined 而抛 DataBindingFailure，
          // 故写库前统一回填 ''（同 P15-901 对 battleLogId 的兜底口径）
          const normalizeShopRows = <T extends { shopId: string; characterId?: string }>(
            record: Record<string, T> | undefined
          ): Record<string, T> | undefined =>
            record
              ? Object.fromEntries(
                  Object.entries(record).map(
                    ([key, row]) => [key, { ...row, characterId: row.characterId ?? '' }] as [string, T]
                  )
                )
              : undefined;

          // Record 形状的表（角色表 + 运行时表）
          await bulkPutIfPresent(db.char_data, data.characters, 'char_data');
          await bulkPutIfPresent(db.char_inventory, data.inventory, 'char_inventory');
          // P10-002 修复：char_quests 改为数组形状导入（每角色多行），避免 Record 折叠丢失
          await bulkPutArrayIfPresent(db.char_quests, data.quests, 'char_quests');
          await bulkPutIfPresent(db.char_equipment, data.equipment, 'char_equipment');
          await bulkPutIfPresent(db.char_skills, data.skills, 'char_skills');
          await bulkPutIfPresent(db.char_exploration, data.exploration, 'char_exploration');
          await bulkPutIfPresent(db.runtime_combatLogs, data.combat, 'runtime_combatLogs');
          await bulkPutIfPresent(db.runtime_gameState, data.gameState, 'runtime_gameState');
          await bulkPutIfPresent(db.runtime_mapState, data.mapState, 'runtime_mapState');
          await bulkPutIfPresent(db.runtime_shopItemsByChar, normalizeShopRows(data.shopItems), 'runtime_shopItemsByChar');
          // P7-001 修复：补齐回购表导入
          await bulkPutIfPresent(db.runtime_shopSoldItemsByChar, normalizeShopRows(data.shopSoldItems), 'runtime_shopSoldItemsByChar');

          // adventureLog：转换为 AdventureLogData[] 后统一处理
          // P9-060 修复：保留备份中的原始 updatedAt 时间戳，而非用 Date.now()
          // 兼容旧格式（Record<string, LogEntry[]>）：若 adventureLog 为对象则降级为 Date.now()
          // P17-019 修复：缺失字段不得折成 [] 参与导入——那会把"备份不覆盖该表"
          // 误当成"空快照"清空目标表（P15-900 语义要求缺失即跳过不动）。
          const adventureLogEntries: AdventureLogData[] | undefined =
            data.adventureLog === undefined || data.adventureLog === null
              ? undefined
              : Array.isArray(data.adventureLog)
                ? data.adventureLog
                : Object.entries(data.adventureLog as unknown as Record<string, LogEntry[]>).map(
                    ([characterId, entries]) => ({
                      characterId,
                      entries,
                      // 旧版备份无 updatedAt 字段，用当前时间降级（仅影响旧存档导入）
                      updatedAt: Date.now()
                    })
                  );
          await bulkPutArrayIfPresent(
            db.runtime_adventureLogs,
            adventureLogEntries,
            'runtime_adventureLogs'
          );

          // CODE-34：数组形状的配置表通过 TABLES_TO_BACKUP 配置驱动，
          // 消除 11 处结构相同的 if/else；断言收敛在 getTable 内部（CODE-5）
          for (const { field, table, storeName } of TABLES_TO_BACKUP) {
            await bulkPutArrayIfPresent(getTable<unknown>(db, table), data[field], storeName);
          }

          // P15-902 修复：提交前回调在同一事务内执行（如迁移版本戳写入），
          // 回调抛错则整个导入事务回滚，保证"数据改写 + 版本戳"原子推进
          if (onBeforeCommit) {
            await onBeforeCommit();
          }
        }
      );

      // P18-014 修复：全量改写已落库 → 发 DATA_IMPORTED 最小信号（code_rule §一.5 跨模块
      // 业务通知例外）。导入 / 后台导入 / 数据迁移（复用本方法）三条路径由此共用同一收口，
      // 由装配层监听失效物品/装备模板、天赋树、职业被动、套装定义等运行时缓存。
      // 通知点收口在此而非各 UI：原实现只有 ArchiveManagerPopup 手动 emit，
      // 后台仪表盘导入与迁移两条路径完全不通知，内存停在旧代配置。
      eventBus.emit(GameEvents.DATA_IMPORTED, null);

      return { success: true, importedStores, skippedStores };
    } catch (error) {
      console.error('导入数据失败:', error);
      return {
        success: false,
        error: (error as Error).message,
        importedStores,
        skippedStores
      };
    }
  }
}

/** 显式导出 LogEntry 类型别名，便于本模块在类型上下文中引用 */
export type { LogEntry };
