/**
 * @fileoverview 数据备份服务
 *
 * 提供游戏数据的备份功能，包括：
 * - 创建备份
 * - 导出备份文件
 *
 * 从 service.ts 拆分而来（QA-11）。版本基线重构后移除了自动备份管理功能，
 * 仅保留手动导出/导入；collectAllData 改为 public 供 MigrationService 复用。
 */
import type { Table } from 'dexie';
import { db, getTable } from './core';
import type { GameStateStorage, GameDatabaseSchema } from './core';
import type { FactionStorage, RaceStorage, ClassStorage, PassiveSkill } from '../character/types';
import type { TalentTree } from '../character/talents/types';
import type { ItemStorage } from '../inventory/types';
import type { EquipmentTemplateStorage, EquipmentItem } from '../equipment/types';
import type { ItemSet } from '../equipment/setTypes';
import type { EnemyStorage } from '../enemy/types';
import type { BossStorage } from '../boss/types';
import type { LocationData, MapStateStorage } from '../map/types';
import type { ShopConfig, ShopItemsStorage, ShopSoldItemsStorage } from '../shop/types';
import type { SkillTemplateStorage } from '../skill/types';
import type { CombatLogStorage } from '../combat/types';
import type { QuestDefinitionStorage } from '../quest/types';
import type { EnchantDefinitionStorage, DeconstructRuleStorage } from '@/modules/enchant';
import { BACKUP_CONFIG } from '@/config/database';
import { APP_VERSION } from '@/config/version';
import { downloadBlob } from '@/utils/fileDownload';

import type {
  BackupFile,
  BackupData,
  IBackupService,
  PreMigrationBackupResult
} from './types';

/**
 * 需要备份的数组形状表配置
 *
 * 定义备份中"直接以数组形式存储"的表（配置表 + map/shop）。
 * collectAllData 读取与 importData 写入均基于此配置驱动，避免重复的 if/else
 * 和散落的类型断言（CODE-34/CODE-38）。
 *
 * 注意：getTable<T> 内部收敛了 Table 类型断言（CODE-5），调用方无需再断言。
 */
/** 数组形状备份字段名集合（用于类型安全的字段访问） */
type ArrayBackupField =
  | 'map'
  | 'shop'
  | 'factions'
  | 'races'
  | 'classes'
  | 'items'
  | 'equipmentItems'
  | 'mobs'
  | 'bosses'
  | 'skillTemplates'
  // P6-200 修复：补齐遗漏的配置表
  | 'questDefinitions'
  | 'classEquipment'
  | 'classPassives'
  | 'classTalents'
  | 'setDefinitions'
  // C3：附魔条目 / 分解规则配置表（DES-005）
  | 'enchantDefinitions'
  | 'deconstructRules';

const TABLES_TO_BACKUP: ReadonlyArray<{
  /** BackupData 中对应的字段名 */
  field: ArrayBackupField;
  /** GameDatabase 中对应的表名 */
  table: keyof GameDatabaseSchema;
  /** 导入结果中记录的存储表名 */
  storeName: string;
}> = [
  { field: 'map', table: 'config_locations', storeName: 'config_locations' },
  { field: 'shop', table: 'config_shops', storeName: 'config_shops' },
  { field: 'factions', table: 'config_factions', storeName: 'config_factions' },
  { field: 'races', table: 'config_races', storeName: 'config_races' },
  { field: 'classes', table: 'config_classes', storeName: 'config_classes' },
  { field: 'items', table: 'config_items', storeName: 'config_items' },
  { field: 'equipmentItems', table: 'config_equipment_items', storeName: 'config_equipment_items' },
  { field: 'mobs', table: 'config_mobs', storeName: 'config_mobs' },
  { field: 'bosses', table: 'config_bosses', storeName: 'config_bosses' },
  { field: 'skillTemplates', table: 'config_skills', storeName: 'config_skills' },
  // P6-200 修复：补齐遗漏的配置表，避免备份/导入丢失任务与职业数据
  { field: 'questDefinitions', table: 'config_quests', storeName: 'config_quests' },
  { field: 'classEquipment', table: 'config_class_equipment', storeName: 'config_class_equipment' },
  { field: 'classPassives', table: 'config_class_passives', storeName: 'config_class_passives' },
  { field: 'classTalents', table: 'config_class_talents', storeName: 'config_class_talents' },
  { field: 'setDefinitions', table: 'config_set_definitions', storeName: 'config_set_definitions' },
  // C3：新增两张配置表，缺表即跳过（旧备份仍可导入，P15-900）
  { field: 'enchantDefinitions', table: 'config_enchant_definitions', storeName: 'config_enchant_definitions' },
  { field: 'deconstructRules', table: 'config_deconstruct_rules', storeName: 'config_deconstruct_rules' },
];

// TABLES_TO_BACKUP 在 backup.ts 与 importer.ts 间共享：通过下方 export 暴露给 importer 使用。
export { TABLES_TO_BACKUP };
export type { ArrayBackupField };

/**
 * 手动导出备份的文件名前缀
 *
 * 最终文件名为 `wow_dnd_backup_${ ISO 时间戳 }.json`（时间戳中的 `:` 与 `.` 替换为 `-`）。
 */
export const BACKUP_FILE_PREFIX = 'wow_dnd_backup';

/**
 * 全量迁移预备份的文件名前缀（P15-920）
 *
 * 迁移会整体改写 IndexedDB 数据，一旦迁移链或写回出错，存档即不可回退。
 * 因此 `MigrationService.runStartupMigration` 在改写前先用该前缀导出一份
 * 改写前的全量存档，文件名即可与用户手动导出区分，成为唯一回滚依据。
 */
export const PRE_MIGRATION_BACKUP_FILE_PREFIX = 'wow_dnd_preMigration_backup';

/**
 * 迁移预备份的 localStorage 暂存键（P17-031）
 *
 * 无下载能力的嵌入环境无法产出文件副本，原实现（仅 downloadBlob 一条通道）
 * 会因此永久中止迁移。该键承载"能力无关"的预备份 JSON 暂存：
 * 写入成功即可放行迁移，迁移出问题后可从 localStorage 取出回灌。
 * 同键覆盖，仅保留最近一次迁移前的副本。
 */
export const PRE_MIGRATION_BACKUP_STORAGE_KEY = 'wow_dnd_preMigration_backup';

/**
 * 计算数据的校验和（SHA-256）
 *
 * 用于验证备份文件的完整性。采用 Web Crypto API 的 SHA-256 算法，
 * 替代原基于 `(hash << 5) - hash` 的 32 位 DJB2 变种哈希。
 *
 * P3-113 迁移原因：
 * - 原算法为 32 位非加密哈希，碰撞概率较高（约 2^-32），备份文件若发生
 *   局部比特翻转且恰好使哈希值不变，校验会误判为"未损坏"。
 * - SHA-256 输出 256 位摘要，碰撞概率可忽略（约 2^-128），且为业界标准。
 *
 * 异步化原因：
 * - Web Crypto API 的 `crypto.subtle.digest` 为异步接口。
 * - 调用方（`BackupService.createBackup` / `ImportService.validateBackup`）
 *   均为 async 函数，await 即可；不影响外部 API 形状。
 *
 * 兼容性：
 * - 浏览器：所有现代浏览器（Chrome 60+/Firefox 75+/Safari 11+）原生支持。
 * - 测试环境（Node）：Node 16+ 通过 `globalThis.crypto.subtle` 暴露 Web Crypto API。
 *
 * @param data - 要计算校验和的数据
 * @returns 64 字符的 SHA-256 十六进制字符串
 */
export async function calculateChecksum(data: unknown): Promise<string> {
  const str = JSON.stringify(data);
  // TextEncoder 将字符串编码为 Uint8Array（UTF-8），digest 接受 BufferSource
  const buffer = new TextEncoder().encode(str);
  const digestBuffer = await crypto.subtle.digest('SHA-256', buffer);
  // 将 ArrayBuffer 转换为十六进制字符串
  const bytes = new Uint8Array(digestBuffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * 备份文件闸门字段（参与校验和计算的信封字段）
 *
 * P15-911：version / gameVersion / timestamp 是导入侧的兼容与迁移闸门输入，
 * 必须与 data 一起被校验和覆盖，否则可被任意改写而不被发现。
 */
export type BackupEnvelope = Pick<BackupFile, 'version' | 'gameVersion' | 'timestamp' | 'data'>;

/**
 * 计算备份文件的校验和（新口径，P15-911 修复）
 *
 * 原实现只对 `data` 求摘要，version / gameVersion / timestamp 三个闸门字段游离在
 * 校验范围之外：改写字段即可让旧代际备份冒充新代际、或伪造 gameVersion。
 * 现按固定键序 `{ version, gameVersion, timestamp, data }` 组对象后求摘要。
 *
 * 说明：校验和是完整性校验而非签名——攻击者可自行重算，因此它只防"意外损坏/
 * 局部篡改"，真正的越权防线是导入侧的归属校验（P15-903）与版本闸门（P15-904）。
 *
 * @param envelope - 备份信封（version / gameVersion / timestamp / data）
 * @returns 64 字符的 SHA-256 十六进制字符串
 */
export async function calculateBackupChecksum(envelope: BackupEnvelope): Promise<string> {
  return calculateChecksum({
    version: envelope.version,
    gameVersion: envelope.gameVersion,
    timestamp: envelope.timestamp,
    data: envelope.data
  });
}

/**
 * 备份服务类
 *
 * 提供游戏数据的备份功能，包括：
 * - 创建备份
 * - 导出备份文件
 *
 * 版本基线重构后移除了基于 localStorage 的自动备份管理（getAutoBackups /
 * deleteBackup / clearAutoBackups / createAutoBackup），仅保留手动导出/导入。
 */
export class BackupService implements IBackupService {
  /** 备份版本号 */
  private readonly BACKUP_VERSION = BACKUP_CONFIG.backupVersion;

  /**
   * 创建备份
   *
   * 收集所有游戏数据并生成备份对象
   * @returns BackupFile - 备份文件对象
   */
  async createBackup(): Promise<BackupFile> {
    const timestamp = Date.now();
    const data = await this.collectAllData();
    // P3-113：calculateChecksum 改为异步（SHA-256 via Web Crypto API），需 await
    // P15-911：校验和范围扩展为闸门字段 + data（导入侧保留旧口径回退以兼容存量备份）
    const checksum = await calculateBackupChecksum({
      version: this.BACKUP_VERSION,
      gameVersion: APP_VERSION,
      timestamp,
      data
    });

    return {
      version: this.BACKUP_VERSION,
      timestamp,
      checksum,
      // 从 APP_VERSION 注入，避免硬编码字符串与 package.json 脱节
      gameVersion: APP_VERSION,
      data
    };
  }

  /**
   * 导出备份文件
   *
   * 将备份数据导出为 JSON 文件供用户下载
   *
   * P15-920：文件名前缀参数化，供全量迁移在改写数据前产出"预备份"
   * （前缀 `wow_dnd_preMigration_backup`），与用户手动导出的存档区分，
   * 便于迁移出问题后识别并回灌改写前的原始数据。
   *
   * @param filePrefix - 下载文件名前缀，默认 `wow_dnd_backup`（手动导出语义）
   */
  async exportBackup(filePrefix: string = BACKUP_FILE_PREFIX): Promise<void> {
    const backup = await this.createBackup();
    this.downloadBackupJson(JSON.stringify(backup, null, 2), filePrefix);
  }

  /**
   * 导出迁移预备份（P17-031 双通道）
   *
   * 全量迁移会整体改写存档，改写前必须至少留住一份改写前副本（P15-920）。
   * 原实现仅有下载导出一条通道，无下载能力的嵌入环境（downloadBlob 抛错）
   * 会因此永久中止迁移。现改为双通道、各自容错：
   *
   * - 通道一（能力无关保底）：预备份 JSON 写入 localStorage
   *   （键 `PRE_MIGRATION_BACKUP_STORAGE_KEY`，同键覆盖仅留最近一次），
   *   不依赖 DOM/下载能力，迁移出问题后可程序化回灌；
   * - 通道二（用户可感知副本）：触发浏览器下载，文件名带预备份前缀。
   *
   * 调用方据返回值放行迁移：两路至少一路成功即可继续，全部失败才中止。
   *
   * @returns 双通道各自的写入结果
   */
  async exportPreMigrationBackup(): Promise<PreMigrationBackupResult> {
    const backup = await this.createBackup();
    const json = JSON.stringify(backup, null, 2);

    // 通道一：localStorage 暂存（配额满/存储不可用时留给下载通道兜底）
    let localStored = false;
    try {
      localStorage.setItem(PRE_MIGRATION_BACKUP_STORAGE_KEY, json);
      localStored = true;
    } catch (error) {
      console.error('[BackupService] 迁移预备份 localStorage 暂存失败:', error);
    }

    // 通道二：下载导出（无下载能力环境由 localStorage 通道兜底）
    // 注意：downloadBlob 静默失败（如 webview 吞掉下载）不可探测，
    // 此处的 true 仅表示"未抛错"，兜底保证由通道一承担
    let downloadStored = false;
    try {
      this.downloadBackupJson(json, PRE_MIGRATION_BACKUP_FILE_PREFIX);
      downloadStored = true;
    } catch (error) {
      console.error('[BackupService] 迁移预备份下载导出失败:', error);
    }

    return { localStored, downloadStored };
  }

  /**
   * 触发备份 JSON 的浏览器下载（exportBackup / exportPreMigrationBackup 共用）
   *
   * @param json - 已序列化的 BackupFile JSON
   * @param filePrefix - 下载文件名前缀
   */
  private downloadBackupJson(json: string, filePrefix: string): void {
    const blob = new Blob([json], {
      type: 'application/json'
    });
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-');
    downloadBlob(blob, `${filePrefix}_${dateStr}.json`);
  }

  /**
   * 收集所有游戏数据
   *
   * 从数据库中读取所有需要备份的数据表，包括运行时数据和完整配置表。
   *
   * 性能与实现说明：
   * - PERF-2：所有互不依赖的表通过 Promise.all 并行读取，避免串行阻塞主线程。
   * - CODE-38：配置表清单与 TABLES_TO_BACKUP 保持一致，importData 写入时
   *   通过该配置驱动遍历，避免读取/写入两侧表名散落。
   * - CODE-5：配置表的 Table 类型断言收敛在 getTable<T> 内部，调用方无需
   *   `as unknown as XXX` 双重断言。
   *
   * 可见性说明：原为 private，版本号基线重构后改为 public，
   * 供 MigrationService.runStartupMigration 复用（收集全量数据做迁移）。
   *
   * @returns BackupData - 备份数据对象
   */
  async collectAllData(): Promise<BackupData> {
    // PERF-2：互不依赖的表用 Promise.all 并行读取，避免串行阻塞主线程
    const [
      characterRecords, inventoryRecords, questsRecords, equipmentRecords,
      skillsRecords, explorationRecords, combatRecords, adventureLogRecords,
      gameStateRecords, mapStateRecords, shopItemsRecords,
      // P7-001 修复：补齐 runtime_shopSoldItems 读取
      shopSoldItemsRecords,
      mapRecords, shopRecords, factionsRecords, racesRecords, classesRecords,
      itemsRecords, equipmentItemsRecords, mobsRecords, bossesRecords, skillTemplatesRecords,
      // P6-200 修复：补齐遗漏的配置表读取
      questDefinitionsRecords, classEquipmentRecords, classPassivesRecords,
      classTalentsRecords, setDefinitionsRecords,
      enchantDefinitionsRecords, deconstructRulesRecords
    ] = await Promise.all([
      // 角色表（Record 形状，以 characterId 为键）
      db.char_data.toArray(),
      db.char_inventory.toArray(),
      db.char_quests.toArray(),
      db.char_equipment.toArray(),
      db.char_skills.toArray(),
      db.char_exploration.toArray(),
      // 运行时表
      db.runtime_combatLogs.toArray(),
      db.runtime_adventureLogs.toArray(),
      db.runtime_gameState.toArray(),
      db.runtime_mapState.toArray(),
      db.runtime_shopItemsByChar.toArray(),
      // P7-001 修复：补齐回购表读取（P16-001 起为按角色分行的复合主键表）
      db.runtime_shopSoldItemsByChar.toArray(),
      // 配置表（数组形状）：通过 getTable<具体类型> 收敛 Table 类型断言（CODE-5）
      // 表清单与 TABLES_TO_BACKUP 配置保持一致
      getTable<LocationData>(db, 'config_locations').toArray(),
      getTable<ShopConfig>(db, 'config_shops').toArray(),
      getTable<FactionStorage>(db, 'config_factions').toArray(),
      getTable<RaceStorage>(db, 'config_races').toArray(),
      getTable<ClassStorage>(db, 'config_classes').toArray(),
      getTable<ItemStorage>(db, 'config_items').toArray(),
      getTable<EquipmentTemplateStorage>(db, 'config_equipment_items').toArray(),
      getTable<EnemyStorage>(db, 'config_mobs').toArray(),
      getTable<BossStorage>(db, 'config_bosses').toArray(),
      getTable<SkillTemplateStorage>(db, 'config_skills').toArray(),
      // P6-200 修复：补齐遗漏的配置表
      getTable<QuestDefinitionStorage>(db, 'config_quests').toArray(),
      getTable<EquipmentItem>(db, 'config_class_equipment').toArray(),
      getTable<PassiveSkill>(db, 'config_class_passives').toArray(),
      getTable<TalentTree>(db, 'config_class_talents').toArray(),
      getTable<ItemSet>(db, 'config_set_definitions').toArray(),
      // C3：附魔条目 / 分解规则配置表
      getTable<EnchantDefinitionStorage>(db, 'config_enchant_definitions').toArray(),
      getTable<DeconstructRuleStorage>(db, 'config_deconstruct_rules').toArray(),
    ]);

    // P10-002 修复：char_quests 是复合主键 [characterId+questId] 多行表，不能用 toCharacterRecord 折叠
    const characters = this.toCharacterRecord(characterRecords);
    const inventory = this.toCharacterRecord(inventoryRecords);
    const quests = questsRecords;  // 数组形状，保留全部任务进度行
    const equipment = this.toCharacterRecord(equipmentRecords);
    const skills = this.toCharacterRecord(skillsRecords);
    const exploration = this.toCharacterRecord(explorationRecords);

    // combat 使用特殊键名（battleLogId 优先，缺失时降级为 combatId+timestamp 组合）
    const combat: Record<string, CombatLogStorage> = {};
    combatRecords.forEach((item) => {
      const key = item.battleLogId || `${item.combatId}_${item.timestamp}`;
      combat[key] = item;
    });

    // P9-060 修复：保留原始 updatedAt 时间戳，直接存储完整 AdventureLogData 记录
    // 原实现按 characterId 分组为 Record<string, LogEntry[]>，丢失了 updatedAt 字段
    const adventureLog = adventureLogRecords;

    // id-keyed Record
    const gameState: Record<string, GameStateStorage> = {};
    gameStateRecords.forEach((item) => { gameState[item.id] = item; });

    const mapState: Record<string, MapStateStorage> = {};
    mapStateRecords.forEach((item) => { mapState[item.id] = item; });

    // P16-001：商店运行时行按 `[characterId+shopId]` 分行，备份键必须同为复合键，
    // 否则同一商店的多角色行会在 Record 折叠时互相覆盖（与 DB 侧原缺陷同构）。
    const shopItemsKey = (row: { characterId?: string; shopId: string }): string =>
      `${row.characterId ?? ''}::${row.shopId}`;

    const shopItems: Record<string, ShopItemsStorage> = {};
    shopItemsRecords.forEach((item) => { shopItems[shopItemsKey(item)] = item; });

    // P7-001 修复：补齐回购表备份
    const shopSoldItems: Record<string, ShopSoldItemsStorage> = {};
    shopSoldItemsRecords.forEach((item) => { shopSoldItems[shopItemsKey(item)] = item; });

    return {
      characters,
      inventory,
      quests,
      equipment,
      skills,
      exploration,
      combat,
      adventureLog,
      map: mapRecords,
      shop: shopRecords,
      gameState,
      shopItems,
      // P7-001 修复：补齐 runtime_shopSoldItems 备份输出
      shopSoldItems,
      mapState,
      factions: factionsRecords,
      races: racesRecords,
      classes: classesRecords,
      items: itemsRecords,
      equipmentItems: equipmentItemsRecords,
      mobs: mobsRecords,
      bosses: bossesRecords,
      skillTemplates: skillTemplatesRecords,
      // P6-200 修复：补齐遗漏的配置表数据
      questDefinitions: questDefinitionsRecords,
      classEquipment: classEquipmentRecords,
      classPassives: classPassivesRecords,
      classTalents: classTalentsRecords,
      setDefinitions: setDefinitionsRecords,
      enchantDefinitions: enchantDefinitionsRecords,
      deconstructRules: deconstructRulesRecords,
    };
  }

  /**
   * 将数组转换为以 characterId 为键的 Record
   */
  private toCharacterRecord<T extends { characterId: string }>(items: T[]): Record<string, T> {
    const record: Record<string, T> = {};
    for (const item of items) {
      record[item.characterId] = item;
    }
    return record;
  }
}

/** Table 类型导出，便于 importer.ts 复用辅助函数 */
export type { Table };
