/**
 * @fileoverview 版本号统一源
 * @description
 *   版本号体系（各线独立演进，互不干扰）：
 *   - APP_VERSION：语义化版本，与 package.json 同步，UI 展示与备份文件头使用
 *   - DATA_VERSION：数据格式版本，整数递增，管数据字段演进
 *   - CURRENT_DATA_VERSION：当前代码期望的数据版本（= DATA_VERSION）
 *   - DB_SCHEMA_VERSION：Dexie schema 版本（Dexie version(N) 的最大值），仅管表结构演进
 *   - SEED_FIELD_BACKFILL_VERSION：种子字段补齐版本，管配置表既有行的缺列回填
 *
 *   APP_VERSION 与 DATA_VERSION 解耦——发版可能不改数据格式，
 *   也可能一个版本内多次数据格式变更。
 *
 */
/** 应用版本号（语义化版本，与 package.json 同步） */
export const APP_VERSION = '1.1.0';
/** 数据格式版本（整数递增，管数据字段演进） */
export const DATA_VERSION = 2;
/** 当前代码期望的数据版本（供迁移服务比较存档版本戳） */
export const CURRENT_DATA_VERSION = DATA_VERSION;
/**
 * 数据库 Schema 版本（Dexie version(N) 的最大值）
 *
 * 仅管表结构演进（加表、加索引、改索引）。新增表或修改索引时升此版本，
 * 不影响 DATA_VERSION（DATA_VERSION 管数据字段演进，与表结构无关）。
 *
 * core.ts 中 GameDatabase 构造函数直接使用此常量调用 version(DB_SCHEMA_VERSION)。
 *
 * 升版记录：
 * - 1：全量表结构基线（27 表）
 * - 2：runtime_combatLogs 主键改 battleLogId（P14-703）
 * - 3：商店运行时表按角色隔离，新增 runtime_shopItemsByChar /
 *      runtime_shopSoldItemsByChar 复合主键表并搬迁删除旧表（P16-001）
 * - 4：C3 附魔/分解新增两张配置表 config_enchant_definitions /
 *      config_deconstruct_rules（DES-003/004/005；Dexie 不可降级）
 */
export const DB_SCHEMA_VERSION = 4;
/**
 * 种子字段补齐版本（P18-015）
 *
 * 第四条独立版本线，写在初始化标记记录（runtime_gameState.data_initialized）的
 * seedFieldBackfillVersion 字段上，与 seedDataVersion / gameState.dataVersion 互不干扰：
 * - seedDataVersion 管"整行有没有补种过"（bulkPut 幂等补种）
 * - dataVersion 管"存档字段格式需不需要走迁移链"（触发主菜单迁移门禁）
 * - 本常量管"既有配置行缺失的种子字段有没有回填过"
 *
 * 之所以不复用 DATA_VERSION：动它会让全部既有存档被强制拦到主菜单等人工点"数据迁移"，
 * 而字段回填是幂等、无破坏性的自动修复，不值得走那套门禁。
 *
 * 配置表变更的回灌通道（P21-026 / L-P21-005b 收口的口径，改配置常量时按此对号入座）：
 * - 新增整行（新物品 / 新技能 / 新任务）→ 升 DATA_VERSION，幂等补种只补缺失键；
 * - 既有行新增字段（老行缺列）→ 升 SEED_FIELD_BACKFILL_VERSION，并在
 *   initializer 的 getSeedFieldBackfillSpecs 登记表与字段白名单；
 * - 字段语义变更（旧值必须换算）→ 只能走迁移链（DATA_VERSION + MIGRATIONS）。
 * 两条自动通道的版本章由**干活的方法自己盖**（seedDataVersion 由补种写、
 * seedFieldBackfillVersion 由 backfillSeedFields 写），任何方法代盖他人版本章
 * 都会把对方的闸门提前关闭。
 *
 * 升版记录：
 * - 1：回填 config_equipment_items 的 effects / capabilities / subtype / grip /
 *   occupies / classRestriction / setId（P18-001 修复后，老存档行需一次性回填）
 * - 2：回填 config_bosses 的 baseLevel（N13：该列此前从未随种子入库，老存档 Boss 行
 *   整列缺失会让面板锚定修正静默退回 1，等于修复对老档不生效）
 * - 3：C3：回填 config_equipment_items / config_class_equipment 的 capabilities
 *   （新增 deconstructable 声明；后台改过的能力数组不覆盖）
 */
export const SEED_FIELD_BACKFILL_VERSION = 3;
