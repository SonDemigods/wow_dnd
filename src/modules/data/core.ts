/**
 * 数据库核心模块
 * 
 * 封装基于 Dexie 的 IndexedDB 数据库操作，提供基础的数据库管理功能，
 * 包括数据库连接、重试机制等核心能力。
 * 
 * 注意：Storage 类型定义已迁移到各模块的 types.ts 中。
 * 此文件仅保留 Dexie 表声明的通用类型。
 */
import Dexie, { Table } from 'dexie';
import { DATABASE_CONFIG, DB_SERVICE_CONFIG } from '@/config/database';
import { APP_VERSION, DATA_VERSION } from '@/config/version';
// P2-80 修复：类型直接从 data/types 导入，避免经 config/database.ts 再导出
import type { DBServiceConfig } from '@/modules/data/types';

// ==================== 各模块 Storage 类型导入 ====================
import type { FactionStorage, RaceStorage, ClassStorage, CharacterDataStorage, PassiveSkill } from '@/modules/character';
import type { TalentTree } from '@/modules/character/talents';
import type { ItemStorage, InventoryDataStorage } from '@/modules/inventory';
import type { EquipmentTemplateStorage, EquipmentStorage, EquipmentItem } from '@/modules/equipment';
import type { ItemSet } from '@/modules/equipment';
import type { EnchantDefinitionStorage, DeconstructRuleStorage } from '@/modules/enchant';
import type { EnemyStorage } from '@/modules/enemy';
import type { BossStorage } from '@/modules/boss';
import type { LocationStorage, MapStateStorage } from '@/modules/map';
import type { ShopConfig, ShopItemsStorage, ShopSoldItemsStorage } from '@/modules/shop';
import type { SkillTemplateStorage, SkillsData } from '@/modules/skill';
import type { QuestDefinitionStorage, CharQuestStorage } from '@/modules/quest';
import type { ExplorationStorage } from '@/modules/exploration';
import type { CombatLogStorage } from '@/modules/combat';
import type { AdventureLogData } from '@/modules/log';

/**
 * 全局游戏状态存储格式
 * 属于 data 模块自身的运行时状态，不归属任何业务模块
 *
 * P3-116 修复：
 * - gameSettings 字段（合并原 audio_settings 键的音频设置数据）
 *
 * 版本号基线重构：
 * - 新增 appVersion 字段：写入时的 APP_VERSION（语义化版本）
 * - 新增 dataVersion 字段：写入时的 DATA_VERSION（数据格式版本，整数递增）
 * - 启动时通过 dataVersion 与 CURRENT_DATA_VERSION 比较判断是否需要迁移
 * - 删除 settings / maxLevel 废弃字段（放弃历史版本兼容，新库从 v1 重新开始）
 */
export interface GameStateStorage {
  id: string;
  currentCharacterId?: string | null;
  currentShopId?: string | null;
  lastPlayedAt?: string;
  initializedAt?: string;
  /** 写入时的 APP_VERSION（语义化版本，UI 展示与备份文件头使用） */
  appVersion?: string;
  /** 写入时的 DATA_VERSION（数据格式版本，整数递增，迁移服务据此判断是否需要迁移） */
  dataVersion?: number;
  /** P18-015：已完成的种子字段补齐版本（仅 data_initialized 标记记录使用） */
  seedFieldBackfillVersion?: number;
  /** P3-116：游戏设置（含音频设置），合并原 audio_settings 键的数据 */
  gameSettings?: {
    masterVolume: number;
    sfxVolume: number;
    bgmVolume: number;
    muted: boolean;
    sfxEnabled: boolean;
    bgmEnabled: boolean;
    autoSave?: boolean;
    difficulty?: string;
  };
  [key: string]: unknown;
}

/**
 * 游戏数据库 Schema 接口定义
 * 
 * 定义数据库中所有表的结构，按数据类型分为三类：
 * 1. 配置表（config_*）：游戏定义数据，所有角色共享
 * 2. 角色表（char_*）：绑定角色ID，每个角色独立
 * 3. 运行时表（runtime_*）：日志和临时状态
 * 
 * 表类型已从 `Table<any, string>` 升级为具体的 Storage 类型，
 * 具体的 Storage 类型定义在各模块的 types.ts 中。
 */
export interface GameDatabaseSchema {
  // ==================== 配置表（config_*）====================
  config_factions: Table<FactionStorage, string>;
  config_races: Table<RaceStorage, string>;
  config_classes: Table<ClassStorage, string>;
  config_items: Table<ItemStorage, string>;
  config_equipment_items: Table<EquipmentTemplateStorage, string>;
  config_mobs: Table<EnemyStorage, string>;
  config_bosses: Table<BossStorage, string>;
  config_quests: Table<QuestDefinitionStorage, string>;
  config_skills: Table<SkillTemplateStorage, string>;
  config_locations: Table<LocationStorage, string>;
  config_shops: Table<ShopConfig, string>;
  // C3：附魔条目与分解规则配置表（DES-003 / DES-004）
  config_enchant_definitions: Table<EnchantDefinitionStorage, string>;
  config_deconstruct_rules: Table<DeconstructRuleStorage, string>;
  // 以下为 DATA-4：职业专属数据持久化表（供 admin 后台编辑）
  config_class_equipment: Table<EquipmentItem, string>;
  config_class_passives: Table<PassiveSkill, string>;
  config_class_talents: Table<TalentTree, string>;
  config_set_definitions: Table<ItemSet, string>;

  // ==================== 角色表（char_*）====================
  char_data: Table<CharacterDataStorage, string>;
  char_inventory: Table<InventoryDataStorage, string>;
  char_equipment: Table<EquipmentStorage, string>;
  char_skills: Table<SkillsData, string>;
  char_quests: Table<CharQuestStorage, string>;
  char_exploration: Table<ExplorationStorage, string>;

  // ==================== 运行时表（runtime_*）====================
  runtime_gameState: Table<GameStateStorage, string>;
  runtime_combatLogs: Table<CombatLogStorage, string>;
  runtime_adventureLogs: Table<AdventureLogData, string>;
  runtime_mapState: Table<MapStateStorage, string>;
  runtime_shopItemsByChar: Table<ShopItemsStorage, [string, string]>;
  runtime_shopSoldItemsByChar: Table<ShopSoldItemsStorage, [string, string]>;
}

/**
 * 游戏数据库类
 * 
 * 继承 Dexie，封装游戏所需的所有数据表定义。
 * 使用单例模式，通过 db 实例对外提供服务。
 */
export class GameDatabase extends Dexie {
  // ==================== 配置表（config_*）====================
  config_factions!: Table<FactionStorage, string>;
  config_races!: Table<RaceStorage, string>;
  config_classes!: Table<ClassStorage, string>;
  config_items!: Table<ItemStorage, string>;
  config_equipment_items!: Table<EquipmentTemplateStorage, string>;
  config_mobs!: Table<EnemyStorage, string>;
  config_bosses!: Table<BossStorage, string>;
  config_quests!: Table<QuestDefinitionStorage, string>;
  config_skills!: Table<SkillTemplateStorage, string>;
  config_locations!: Table<LocationStorage, string>;
  config_shops!: Table<ShopConfig, string>;
  // C3：附魔条目与分解规则配置表（DES-003 / DES-004）
  config_enchant_definitions!: Table<EnchantDefinitionStorage, string>;
  config_deconstruct_rules!: Table<DeconstructRuleStorage, string>;
  // DATA-4：职业专属数据持久化表（供 admin 后台编辑）
  config_class_equipment!: Table<EquipmentItem, string>;
  config_class_passives!: Table<PassiveSkill, string>;
  config_class_talents!: Table<TalentTree, string>;
  config_set_definitions!: Table<ItemSet, string>;

  // ==================== 角色表（char_*）====================
  char_data!: Table<CharacterDataStorage, string>;
  char_inventory!: Table<InventoryDataStorage, string>;
  char_equipment!: Table<EquipmentStorage, string>;
  char_skills!: Table<SkillsData, string>;
  char_quests!: Table<CharQuestStorage, string>;
  char_exploration!: Table<ExplorationStorage, string>;

  // ==================== 运行时表（runtime_*）====================
  runtime_gameState!: Table<GameStateStorage, string>;
  runtime_combatLogs!: Table<CombatLogStorage, string>;
  runtime_adventureLogs!: Table<AdventureLogData, string>;
  runtime_mapState!: Table<MapStateStorage, string>;
  runtime_shopItemsByChar!: Table<ShopItemsStorage, [string, string]>;
  runtime_shopSoldItemsByChar!: Table<ShopSoldItemsStorage, [string, string]>;

  /**
   * 构造函数：初始化数据库连接和表结构
   */
  constructor() {
    super(DATABASE_CONFIG.name);

    /**
     * 版本 1：全量表结构（合并原 v1+v2+v3）
     *
     * 版本号基线重构：放弃历史版本兼容，数据库名改为 wow_dnd_game_v1 让旧库自然废弃，
     * 新库从 version(1) 干净开始。原 v1/v2/v3 三段增量声明合并为单段，包含全部 27 张表。
     *
     * 表分类：
     * - 配置表（config_*）：游戏定义数据，所有角色共享
     * - 角色表（char_*）：绑定角色 ID，每个角色独立
     * - 运行时表（runtime_*）：日志和临时状态
     */
    this.version(1).stores({
      // 配置表
      config_factions: 'id, name',
      config_races: 'id, name, factionId',
      config_classes: 'id, name, primaryStat',
      config_items: 'id, name, type, rarity',
      config_equipment_items: 'id, name, type, rarity',
      config_mobs: 'id, name, dangerLevel',
      config_bosses: 'id, name, dangerLevel',
      config_quests: 'id, boardId, type',
      config_skills: 'id, classRestriction, type, usableBy',
      config_locations: 'id, type, continent',
      config_shops: 'id',
      // 职业专属数据持久化表（原 v3，DATA-4：供 admin 后台编辑）
      config_class_equipment: 'id, name, type, rarity',
      config_class_passives: 'id, classId, trigger',
      config_class_talents: 'id, classId',
      config_set_definitions: 'id, classRestriction',

      // 角色表
      char_data: 'characterId',
      char_inventory: 'characterId',
      char_equipment: 'characterId',
      char_skills: 'characterId',
      char_quests: '[characterId+questId], characterId, status',
      char_exploration: 'characterId, currentAreaId',

      // 运行时表
      runtime_combatLogs: 'combatId, timestamp',
      runtime_adventureLogs: 'characterId, timestamp',
      runtime_gameState: 'id',
      runtime_mapState: 'id',
      runtime_shopItems: 'shopId',
      // 商店回购列表持久化表（原 v2，BIZ-16）
      runtime_shopSoldItems: 'shopId'
    });

    // P14-703 修复：runtime_combatLogs 主键改为 battleLogId（每条日志唯一），
    // combatId 作为索引（同一场战斗多条日志）。原主键 combatId 导致同场战斗日志互相覆盖。
    //
    // P15-901 说明（Dexie 4.4.x 实测结论）：Dexie 不支持同一表名跨版本变更主键，
    // 即使补 .upgrade() 也会在 versionchange 时抛 UpgradeError:
    // "Not yet support for changing primary key"。官方 workaround 是新增表名两步搬迁，
    // 但 version(2) 声明已发布、改声明会使已升到 v2 的库报 InvalidStateError，
    // 故此处无法追加自动迁移。旧行缺 battleLogId 的导入风险已由
    // ImportService.importData 写库前规范化回填兜底（缺 battleLogId 回填为 combatId）。
    // 注：此处必须保持字面量 2。DB_SCHEMA_VERSION 已升至 3，
    // 若沿用常量会使 version(2) 声明消失，已升到 v2 的库将报 InvalidStateError（P15-901）。
    this.version(2).stores({
      runtime_combatLogs: 'battleLogId, combatId, timestamp',
    });

    /**
     * 版本 3：商店运行时表按角色隔离（P16-001）
     *
     * 原 runtime_shopItems / runtime_shopSoldItems 主键仅 shopId，
     * `saveShopItems` / `saveSoldItems` 直接 `put()` 整行（characterId 只是普通字段），
     * 角色 B 打开同一商店即整行覆盖角色 A 的数据；P15-513 只做了读侧过滤，
     * 写侧未隔离 → A 的回购物品（出售时背包已扣，回购记录是唯一副本）被永久销毁，
     * 库存扣减与 purchasedCount 限购计数一并归零。
     *
     * Dexie 不支持同一表名跨版本变更主键（P15-901 实测结论），故按官方
     * workaround 新增表名两步搬迁：新表以 `[characterId+shopId]` 为复合主键、
     * `characterId` 独立索引，upgrade 内把旧行复制到新表后删除旧表。
     *
     * 旧行无 characterId（P15-513 之前写入的公共行）归属键落 ''；读侧在自有行
     * 缺失时回落 '' 行，保留 P15-513 "旧公共行可读" 语义，而首次写入即按当前
     * 角色另存副本（copy-on-write），不再互相覆盖。
     */
    this.version(3).stores({
      runtime_shopItemsByChar: '[characterId+shopId], characterId',
      runtime_shopSoldItemsByChar: '[characterId+shopId], characterId',
      // 旧表数据已在 upgrade 中搬迁，删除避免残留过期行
      runtime_shopItems: null,
      runtime_shopSoldItems: null,
    }).upgrade(async tx => {
      const migrateRows = async (
        fromName: string,
        toName: string
      ): Promise<void> => {
        const rows = await tx.table(fromName).toArray() as Array<Record<string, unknown>>;
        if (rows.length === 0) return;
        // 复合主键要求两个键字段均非 undefined，旧公共行统一落 ''
        await tx.table(toName).bulkPut(
          rows.map(row => ({ ...row, characterId: row.characterId ?? '' }))
        );
      };
      await migrateRows('runtime_shopItems', 'runtime_shopItemsByChar');
      await migrateRows('runtime_shopSoldItems', 'runtime_shopSoldItemsByChar');
    });

    /**
     * 版本 4：C3 附魔 / 分解新增两张配置表（DES-003 / DES-004 / DES-005）
     *
     * 只声明新增表；既有表沿用 version(1)~(3) 的声明，不得改写。
     * Dexie 对已有 v3 库执行 upgrade 时只建空表，老档不用人工操作；
     * 空表由 initializer 的幂等补种填充（DATA_VERSION = 2）。
     *
     * 注意：上面的 v3 声明刻意使用字面量 3 而非 DB_SCHEMA_VERSION，
     * 与 version(2) 同因（P15-901）：常量升到 4 后，若沿用常量会让 v3 声明消失，
     * 已升到 v3 的库会因版本链断裂报错。
     */
    this.version(4).stores({
      config_enchant_definitions: 'id, minRarity, enabled',
      config_deconstruct_rules: 'id, enabled',
    });

    /**
     * 数据库首次创建时触发，初始化默认游戏状态
     */
    this.on('populate', () => this.populateInitialData());
  }

  /**
   * 初始化默认游戏状态
   *
   * 在数据库首次创建时调用，设置初始游戏配置
   *
   * P3-116 修复：使用 gameSettings 字段替代原 settings 字段，
   * 合并原 audio_settings 键的音频设置默认值。
   *
   * 版本号基线重构：写入 appVersion / dataVersion 版本戳，
   * 启动时据此判断存档是否需要迁移。
   */
  private async populateInitialData(): Promise<void> {
    await this.runtime_gameState.put({
      id: 'gameState',
      currentCharacterId: null,
      currentShopId: null,
      lastPlayedAt: new Date().toISOString(),
      initializedAt: new Date().toISOString(),
      // 版本戳：记录写入时的 APP_VERSION / DATA_VERSION
      appVersion: APP_VERSION,
      dataVersion: DATA_VERSION,
      // P3-116：使用 gameSettings 替代原 settings 字段，合并音频设置默认值
      gameSettings: {
        masterVolume: 0.7,
        sfxVolume: 0.8,
        bgmVolume: 0.5,
        muted: false,
        sfxEnabled: true,
        bgmEnabled: true,
        autoSave: true,
        difficulty: 'normal',
      },
    });
  }
}

/**
 * 数据库实例
 *
 * 游戏全局唯一的数据库连接实例，所有数据库操作通过此实例进行
 */
export const db = new GameDatabase();

/**
 * 获取指定表的强类型引用（收敛类型断言）
 *
 * Dexie 的 Table 类型声明与备份数据中的字段类型存在轻微差异
 * （如 BackupData.map 为 LocationData[]，而 config_locations 表声明为
 * Table<LocationStorage>；又如动态遍历配置表时无法静态推断记录类型）。
 * 统一通过此函数做一次断言，避免在调用方散落 `as unknown as XXX` 双重断言（CODE-5）。
 *
 * @typeParam T - 期望的表记录类型
 * @param dbInstance - 数据库实例
 * @param name - 表名（GameDatabaseSchema 的键）
 * @returns 强类型 Table 引用
 */
export function getTable<T>(
  dbInstance: GameDatabase,
  name: keyof GameDatabaseSchema
): Table<T, string> {
  return dbInstance[name] as unknown as Table<T, string>;
}

/**
 * 数据库服务类
 *
 * 提供带重试机制的数据库操作封装，用于处理数据库操作失败时的自动重试。
 * 配置类型 DBServiceConfig 定义在 @/modules/data/types 中。
 */
export class DBService {
  /** 当前配置选项 */
  private options: DBServiceConfig;

  /**
   * 构造函数
   * @param options - 可选配置，覆盖默认值
   */
  constructor(options?: Partial<DBServiceConfig>) {
    this.options = { ...DB_SERVICE_CONFIG, ...options };
  }

  /**
   * 带重试的异步操作封装
   * 
   * @param fn - 需要执行的异步函数
   * @returns Promise<T> - 函数执行结果
   */
  async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let delay = this.options.delay;

    for (let retries = 0; retries < this.options.maxRetries; retries++) {
      try {
        return await fn();
      } catch (error) {
        if (retries >= this.options.maxRetries - 1) {
          throw error;
        }
        await this.sleep(delay);
        if (this.options.backoff === 'exponential') {
          delay *= 2;
        }
      }
    }
    // P8-019: 循环内最后一次迭代已抛出，此 throw 不可达但满足 TypeScript 返回类型推断
    throw new Error('所有重试均已耗尽');
  }

  /**
   * 等待指定时间
   * @param ms - 等待时间（毫秒）
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * 更新配置选项
   * @param options - 新的配置选项
   */
  setOptions(options: Partial<DBServiceConfig>): void {
    this.options = { ...this.options, ...options };
  }
}

/**
 * DBService 实例
 * 
 * 全局唯一的数据库服务实例，提供带重试机制的操作能力
 */
export const dbService = new DBService();
