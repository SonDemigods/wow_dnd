/**
 * @fileoverview 数据初始化服务
 *
 * 负责在游戏首次启动时初始化基础游戏数据，包括：
 * - 阵营、种族、职业数据
 * - 物品、装备、敌人数据
 * - 地图、商店、任务数据
 * - 配置信息
 *
 * 从 service.ts 拆分而来（QA-11），保持原逻辑与公开 API 完全不变。
 */
import type { Table } from 'dexie';
import { db } from './core';
// P15-921 修复：runtime_gameState 读写收口到 gameStateHelper，
// 初始化器不再直连 db.runtime_gameState 写入（读取判定仍走 get 点查）
import { saveGameState, deleteGameState } from './gameStateHelper';
import { eventBus, GameEvents } from '@/modules/bus';
// P15-912 修复：初始化标记需记录补种时的数据版本，复用 CURRENT_DATA_VERSION 常量口径，
// 不新增独立版本常量（seedDataVersion 与 DATA_VERSION 同源）
// P18-015 修复：种子字段级补齐走 SEED_FIELD_BACKFILL_VERSION 独立版本线，
// 不复用 DATA_VERSION（后者会强制既有存档走主菜单迁移门禁）
import { CURRENT_DATA_VERSION, SEED_FIELD_BACKFILL_VERSION } from '@/config/version';
import type { BossStorage } from '@/modules/boss';
import type { SkillTemplateStorage } from '@/modules/skill';
import {
  CONTINENTS,
  LOCATIONS,
  SHOPS,
  QUESTS,
  MOBS,
  BOSSES,
  EQUIPMENT_ITEMS,
  LOOT_ITEMS,
  CLASSES,
  CLASS_ABILITIES,
  MONSTER_ABILITIES,
  RACES,
  FACTIONS,
  CLASS_EQUIPMENT,
  CLASS_PASSIVES,
  CLASS_TALENT_TREES,
  SET_DEFINITIONS,
  SET_PARTS,
  // C3：附魔条目 / 分解规则种子（DES-003 / DES-004）
  ENCHANT_DEFINITIONS,
  DECONSTRUCT_RULES
} from '@/data';

// P8-020 修复：模块级互斥锁，防止并发重复初始化
let initPromise: Promise<void> | null = null;

/**
 * 种子字段补齐规格（P18-015）
 *
 * @property table - 目标 Dexie 表
 * @property seedRows - 种子行来源，必须与对应 initXxx 的补种口径完全一致
 * @property fields - 允许回填的字段白名单（只补这些列，其余列一律不动）
 */
interface SeedFieldBackfillSpec {
  table: Table;
  seedRows: () => readonly unknown[];
  fields: readonly string[];
}

/**
 * 各配置表的字段补齐规格（P18-015）
 *
 * config_equipment_items 是本轮确认的受害表：写侧 `saveEquipmentTemplate` 与
 * 读侧 `mapTemplateToEquipmentItem` 双侧都不含 P3.1/P3.4 新增列，任何一次写回
 * 都会把既有行的这些列抹掉（effects 尤其致命——法杖主动技能全线失效）。
 * 补齐只按白名单进行，且只填"DB 行为 undefined 而种子行有值"的列，
 * 因此不会覆盖用户在后台改过的配置行。
 *
 * 以函数形式提供而非模块级常量：避免模块求值期就访问 Dexie 表属性，
 * 让规格只在真正需要补齐时构造。
 */
function getSeedFieldBackfillSpecs(): readonly SeedFieldBackfillSpec[] {
  return [
    {
      table: db.config_equipment_items,
      seedRows: () => [...EQUIPMENT_ITEMS, ...SET_PARTS],
      fields: ['effects', 'capabilities', 'subtype', 'grip', 'occupies', 'classRestriction', 'setId']
    },
    {
      // N13：config_bosses 长期只补种不写 baseLevel（initBosses 曾漏该列），
      // 而 P15-912 起既有行不覆盖 ⇒ 老存档的 Boss 行整列缺失，锚定修正会静默退回 1。
      // 现网 16 个 Boss 全部声明了 baseLevel，按白名单回填即可自愈；后台改过的值不覆盖。
      table: db.config_bosses,
      seedRows: () => BOSSES,
      fields: ['baseLevel']
    },
    {
      // C3 / DES-014：config_class_equipment 此前没有补齐规格，
      // 老行永远拿不到新增的 deconstructable 能力标签。
      // 只补 capabilities 列（后台改过的能力数组不覆盖，因为列存在即跳过）。
      table: db.config_class_equipment,
      seedRows: () => CLASS_EQUIPMENT,
      fields: ['capabilities']
    }
  ];
}

/**
 * 数据初始化服务类
 *
 * 负责在游戏首次启动时初始化基础游戏数据，包括：
 * - 阵营、种族、职业数据
 * - 物品、装备、敌人数据
 * - 地图、商店、任务数据
 * - 配置信息
 */
export class DataInitializer {
  /** 初始化标志键名 */
  private initFlagKey = 'data_initialized';

  /**
   * 检查数据是否已初始化
   *
   * 语义仅回答"是否种过一遍基础数据"，不回答"种的数据是否等于当前常量版本"——
   * 版本落后由 needsReseed() 判定（P15-912）。
   *
   * @returns true 表示已初始化，false 表示未初始化
   */
  async isDataInitialized(): Promise<boolean> {
    const result = await db.runtime_gameState.get(this.initFlagKey);
    return result !== undefined;
  }

  /**
   * 判断已初始化的存档是否需要补种重跑（P15-912 修复）
   *
   * 原实现只有一次性布尔标记：升级后 @/data 新增的物品/怪物/任务永远不会补种进
   * 既有存档，只能靠人工"修复基础数据"（清空 config 表，代价过大）。
   * 现标记记录写入时的 seedDataVersion，落后于 CURRENT_DATA_VERSION 即需重跑。
   *
   * 旧存档（本次修复前写入的标记）没有 seedDataVersion 字段，一律视为落后：
   * 补种已改为"存在即跳过"的幂等语义，重跑只会补新增键，不覆盖用户数据。
   *
   * @returns true 表示需要重跑幂等补种
   */
  private async needsReseed(): Promise<boolean> {
    const flag = await db.runtime_gameState.get(this.initFlagKey);
    if (flag === undefined) {
      // 未初始化由 initializeData 的另一分支处理，这里不重复触发
      return false;
    }
    const seeded = flag.seedDataVersion;
    if (typeof seeded !== 'number' || !Number.isFinite(seeded)) {
      return true;
    }
    return seeded < CURRENT_DATA_VERSION;
  }

  /**
   * 写入/更新初始化标记（带补种版本，P15-912）
   *
   * 只操作 `data_initialized` 这条标记记录，不触碰 gameState 记录，
   * 因此不会写 gameState.dataVersion 版本戳——迁移门禁（markDataMigrated 体系）
   * 与补种版本是两条互不干扰的版本线。
   *
   * P21-026 / L-P21-005b 修复：本方法**只**推进 `seedDataVersion`，不再顺带盖
   * `seedFieldBackfillVersion`。原实现把两个版本一起写满，而补种（seedMissingRows）
   * 的语义是"存在即跳过"，既有行原样保留，因此这条写入等于对**没有被重新写入的旧行**
   * 宣称"字段已齐全"。后果恰好命中 P18-015 的目标人群：P15-912 之前的老存档没有
   * seedDataVersion → needsReseed 为真 → 补种路径把 seedFieldBackfillVersion 盖成当前值
   * → backfillSeedFields 门禁判定"已补齐"直接返回 → 那些"行在、列缺"的行永远补不上，
   * 且此后任何一次 SEED_FIELD_BACKFILL_VERSION 升版都被这条伪标记吞掉。
   *
   * 单一归属：`seedFieldBackfillVersion` 只由 backfillSeedFields 在其工作真正完成后写，
   * 两条版本线各自的事件各自盖章。多出来的一次开销仅是全新库上的一趟幂等空跑
   * （种子行字段本就齐全，patched 为空即不写库）。
   */
  private async writeInitFlag(): Promise<void> {
    // P15-921 修复：改走 gameStateHelper.saveGameState 的部分字段合并事务，
    // 与原 get+put 语义等价（保留既有字段 + 固定 id），但读写入口收口到 helper；
    // 只写标记记录自身的字段，不触碰 gameState 记录，迁移门禁语义不受影响
    await saveGameState(
      {
        initializedAt: new Date().toISOString(),
        // P15-912：标记关联数据版本，升级后据此触发幂等补种
        seedDataVersion: CURRENT_DATA_VERSION
      },
      this.initFlagKey
    );
  }

  /**
   * 初始化游戏数据
   *
   * 未初始化时执行完整初始化流程；已初始化但标记版本落后于 CURRENT_DATA_VERSION 时
   * 重跑幂等补种（P15-912：所有补种写入均为"存在即跳过"，只补新增键，
   * 不覆盖用户/后台已改过的配置行，也不写 gameState.dataVersion 版本戳）。
   */
  async initializeData(): Promise<void> {
    // P8-020 修复：模块级互斥锁，防止并发重复初始化
    if (initPromise) return initPromise;

    initPromise = (async () => {
    const isInitialized = await this.isDataInitialized();
    // P15-912 修复：初始化标记与数据版本关联，标记落后（含旧存档无 seedDataVersion）时补种
    const needsReseed = isInitialized && (await this.needsReseed());

    if (import.meta.env.DEV) console.log('初始化游戏数据中...');

    try {
      await db.transaction(
        'rw',
        [
          db.config_factions,
          db.config_races,
          db.config_classes,
          db.config_items,
          db.config_equipment_items,
          db.config_mobs,
          db.config_bosses,
          db.config_locations,
          db.config_shops,
          db.config_quests,
          db.config_skills,
          db.config_class_equipment,
          db.config_class_passives,
          db.config_class_talents,
          db.config_set_definitions,
          // C3：附魔条目 / 分解规则配置表
          db.config_enchant_definitions,
          db.config_deconstruct_rules,
          db.runtime_gameState,
          // P21-026 同族卫生（同 P9-063）：初始化路径不读写 runtime_mapState，
          // 列入事务表只是白拿一张写锁，会无故阻塞地图侧的并发写库
        ],
        async () => {
          if (!isInitialized || needsReseed) {
            // P11-502 修复：地点/大陆数据移入初始化块内，避免每次启动覆盖
            await this.initLocations();
            await this.initContinents();

            // P9-059 修复：抽取公共 initAllConfigTables 方法，消除与 reinitializeData 的重复初始化逻辑
            await this.initAllConfigTables();

            // P15-912 修复：标记改为带版本的写入（首次初始化与补种重跑共用）
            await this.writeInitFlag();
          }
        }
      );

      // P18-015 修复：补种只处理"整行缺失"，既有行的缺列（老写回路径抹掉的字段）
      // 需字段级补齐。放在 GAME_DATA_UPDATED 事件之前，让下游缓存拿到补齐后的行。
      await this.backfillSeedFields();

      if (import.meta.env.DEV) console.log('游戏数据初始化完成');

      // BIZ-9：跨模块业务通知例外（参考 code_rule.md §一.5）
      // data 模块不应反向依赖 baseStore，故通过 EventBus 传递最小信号通知重载，
      // 而非直接调用 baseStore.reload()。事件载荷仅含信号，不含业务数据。
      eventBus.emit(GameEvents.GAME_DATA_UPDATED, { type: 'init', action: 'bulk', id: '*' });
    } catch (error) {
      console.error('初始化游戏数据失败:', error);
      // DBG-3：生产环境仅输出简短信息，避免泄露完整堆栈
      if (error instanceof Error) {
        if (import.meta.env.DEV) {
          console.error('错误名称:', error.name);
          console.error('错误信息:', error.message);
          console.error('错误栈:', error.stack);
        } else {
          console.error('错误:', error.message);
        }
      }
      throw error;
    }
    })();

    try {
      await initPromise;
    } finally {
      initPromise = null;
    }
  }

  /**
   * 通用的表数据初始化方法
   *
   * 将数据数组写入指定的数据库表。
   * INIT-1：使用 bulkPut 替代逐条 await put，减少事务往返，加速冷启动。
   *
   * P15-912 修复：写入语义由"无条件 upsert"改为"存在即跳过"（见 seedMissingRows）。
   * 首次初始化（表为空）与 reinitializeData（先 clear 再种）下键全部不存在，行为与
   * 原实现一致；而版本落后触发的补种重跑因此只补新增键，不会把用户在后台改过的
   * 配置行覆盖回静态常量值。
   *
   * @param table - 目标数据库表
   * @param data - 待写入的数据数组
   */
  private async initTable(table: Table, data: readonly unknown[]): Promise<void> {
    if (data.length > 0) {
      await this.seedMissingRows(table, data);
    }
  }

  /**
   * 只写入库中尚不存在的种子行（P15-912 修复：幂等补种的基础能力）
   *
   * 按各表主键（这些 config_ 表的主键均为 `id`）批量点查，过滤掉已存在的键后再
   * bulkPut 剩余行，使补种可安全重跑：既不会覆盖既有行，也保留一次批量写入的
   * 性能（bulkGet + bulkPut 各一次往返）。
   *
   * 无字符串主键的行无法判重，按原样写入（与修复前行为一致，实际种子常量均带 id）。
   *
   * @param table - 目标数据库表
   * @param data - 待写入的数据数组
   */
  private async seedMissingRows(table: Table, data: readonly unknown[]): Promise<void> {
    const rows = data as Array<Record<string, unknown>>;
    const seedIdOf = (row: Record<string, unknown>): string | undefined =>
      typeof row?.id === 'string' ? row.id : undefined;

    const ids: string[] = [];
    for (const row of rows) {
      const key = seedIdOf(row);
      if (key !== undefined) ids.push(key);
    }

    const existing = await table.bulkGet(ids);
    const existingIds = new Set<string>();
    ids.forEach((id, index) => {
      if (existing[index] !== undefined) existingIds.add(id);
    });

    const missing = rows.filter((row) => {
      const key = seedIdOf(row);
      return key === undefined || !existingIds.has(key);
    });
    if (missing.length > 0) {
      await table.bulkPut(missing);
    }
  }

  /**
   * 判断是否需要执行种子字段级补齐（P18-015 修复）
   *
   * 与 needsReseed() 是两条独立判定：needsReseed 管"整行有没有补种过"，
   * 本方法管"既有行的缺列有没有回填过"。未初始化的库由 initializeData
   * 的另一分支处理（种子行本身字段齐全），此处一律返回 false。
   */
  private async needsFieldBackfill(): Promise<boolean> {
    const flag = await db.runtime_gameState.get(this.initFlagKey);
    if (flag === undefined) {
      return false;
    }
    const done = flag.seedFieldBackfillVersion;
    if (typeof done !== 'number' || !Number.isFinite(done)) {
      return true;
    }
    return done < SEED_FIELD_BACKFILL_VERSION;
  }

  /**
   * 回填既有配置行缺失的种子字段（P18-015 修复）
   *
   * 背景：seedMissingRows 用 bulkGet 判重后 bulkPut，语义是"只补种、不覆盖既有行"，
   * 因此升级后既有的行永远不会被重新写入。而写侧存在字段白名单 put 的路径
   * （典型是 equipment/db.ts 的 saveEquipmentTemplate 曾长期不落 effects、capabilities 等列），
   * 任何一次写回就把这些列从 DB 行上永久抹除，读侧只能拿到 undefined。
   * 补种无法自愈这种"行在、列缺"的损坏，必须由本方法按字段级补齐。
   *
   * 安全性：只处理白名单列，且只填"DB 行为 undefined 而种子行有值"的列，
   * 用户在后台改过的值（列存在）一律不动；补齐完成后在初始化标记上盖版本，
   * 同一版本只跑一次。中途失败不盖版本，下次启动重跑（幂等）。
   *
   * P21-026 / L-P21-005b：本方法是 `seedFieldBackfillVersion` 的**唯一**写入方
   * （writeInitFlag 不再代写），版本章只可能盖在"回填真的跑完"这件事之后，
   * 否则闸门会被一次什么都没做的补种关闭。
   */
  private async backfillSeedFields(): Promise<void> {
    if (!(await this.needsFieldBackfill())) {
      return;
    }

    for (const spec of getSeedFieldBackfillSpecs()) {
      await this.backfillTableFields(spec);
    }

    await saveGameState(
      { seedFieldBackfillVersion: SEED_FIELD_BACKFILL_VERSION },
      this.initFlagKey
    );
  }

  /**
   * 按规格补齐单表的缺列字段
   *
   * 以种子行按主键点查（一次 bulkGet），对既有的行按白名单合并缺失列后 bulkPut。
   * 合并起点是 DB 里的整行对象，因此除白名单外的列原样保留。
   *
   * @param spec - 补齐规格
   */
  private async backfillTableFields(spec: SeedFieldBackfillSpec): Promise<void> {
    const seedById = new Map<string, Record<string, unknown>>();
    for (const row of spec.seedRows() as Array<Record<string, unknown>>) {
      if (typeof row?.id === 'string') {
        seedById.set(row.id, row);
      }
    }
    if (seedById.size === 0) return;

    const keys = [...seedById.keys()];
    const existingRows = await spec.table.bulkGet(keys);

    const patched: Array<Record<string, unknown>> = [];
    keys.forEach((key, index) => {
      const existing = existingRows[index] as Record<string, unknown> | undefined;
      if (!existing) return;
      const seed = seedById.get(key) as Record<string, unknown>;

      const row = { ...existing };
      let changed = false;
      for (const field of spec.fields) {
        if (row[field] === undefined && seed[field] !== undefined) {
          row[field] = seed[field];
          changed = true;
        }
      }
      if (changed) patched.push(row);
    });

    if (patched.length > 0) {
      await spec.table.bulkPut(patched);
    }
  }

  /**
   * 初始化所有配置表（公共方法）
   *
   * P9-059 修复：抽取 initializeData 与 reinitializeData 中重复的配置表初始化逻辑，
   * 供两者复用。地点/大陆数据（initLocations/initContinents）因调用时机不同不纳入此方法。
   */
  private async initAllConfigTables(): Promise<void> {
    await this.initFactions();
    await this.initRaces();
    await this.initClasses();
    await this.initItems();
    await this.initEquipment();
    await this.initMobs();
    await this.initBosses();
    await this.initShops();
    await this.initQuests();
    await this.initSkillTemplates();
    // P15-921 修复：移除 initGameConstants 对 `{ id: 'game_constants' }` 空记录的写入——
    // 该键在全库无任何消费方（仅历史文档提及），空记录只会随备份/迁移无谓放大。
    // 旧存档中已存在的 game_constants 残留记录无害：无人读取，备份回灌也原样保留
    // DATA-4：职业专属数据持久化（供 admin 后台编辑）
    await this.initClassItems();
    await this.initClassPassives();
    await this.initClassTalents();
    await this.initItemSets();
    // C3：附魔条目与分解规则（DES-003 / DES-004）
    await this.initEnchantDefinitions();
    await this.initDeconstructRules();
  }

  /**
   * 初始化阵营数据
   */
  private async initFactions(): Promise<void> {
    await this.initTable(db.config_factions, FACTIONS);
  }

  /**
   * 初始化种族数据
   */
  private async initRaces(): Promise<void> {
    await this.initTable(db.config_races, RACES);
  }

  /**
   * 初始化职业数据
   */
  private async initClasses(): Promise<void> {
    await this.initTable(db.config_classes, CLASSES);
  }

  /**
   * 初始化物品数据
   */
  private async initItems(): Promise<void> {
    await this.initTable(db.config_items, LOOT_ITEMS);
  }

  /**
   * 初始化装备数据
   *
   * P9-017 修复：合并 SET_PARTS（195 件套装部件）到装备表，
   * 确保 unifiedItemTemplateCache 能查询到套装部件。
   */
  private async initEquipment(): Promise<void> {
    await this.initTable(db.config_equipment_items, [...EQUIPMENT_ITEMS, ...SET_PARTS]);
  }

  /**
   * 初始化普通怪物数据
   */
  private async initMobs(): Promise<void> {
    await this.initTable(db.config_mobs, MOBS);
  }

  /**
   * 初始化 Boss 怪物数据
   * ARCH-1 修复：移除对 boss 模块 DbService 的运行时依赖，内联字段转换逻辑，
   * 使用 bulkPut 批量写入（同时优化 PERF-1 的 N+1 写入问题）。
   * 字段转换与 boss/db.ts 的 saveBossTemplate 保持一致。
   */
  private async initBosses(): Promise<void> {
    if (BOSSES.length === 0) return;
    const bossData: BossStorage[] = BOSSES.map(boss => ({
      id: boss.id,
      name: boss.name,
      icon: boss.icon,
      maxHp: boss.maxHp,
      damage: boss.damage,
      xp: boss.xp,
      gold: boss.gold,
      dangerLevel: boss.dangerLevel,
      isBoss: 1,
      // undefined → null：确保 IndexedDB 索引字段存在
      physicalAttack: boss.physicalAttack ?? null,
      physicalDefense: boss.physicalDefense ?? null,
      magicAttack: boss.magicAttack ?? null,
      magicDefense: boss.magicDefense ?? null,
      critChance: boss.critChance ?? null,
      dodgeChance: boss.dodgeChance ?? null,
      // undefined 直接保留（这些字段不参与索引）
      skillPool: boss.skillPool || undefined,
      aiStrategy: boss.aiStrategy || undefined,
      phases: boss.phases || undefined,
      intro: boss.intro || undefined,
      // P12-001 修复：补充遗漏的 attackType 和 drops 字段
      attackType: boss.attackType || undefined,
      drops: boss.drops || undefined,
      // N13：baseLevel 是运行时面板锚定等级，必须一并入库；
      // 历史存档行由 backfillSeedFields 按白名单补齐（见 getSeedFieldBackfillSpecs）
      baseLevel: boss.baseLevel
    }));
    // P15-912 修复：改用幂等补种（存在即跳过），补种重跑不覆盖后台已编辑的 Boss
    await this.seedMissingRows(db.config_bosses, bossData);
  }

  /**
   * 初始化地点数据
   */
  private async initLocations(): Promise<void> {
    await this.initTable(db.config_locations, LOCATIONS);
  }

  /**
   * 初始化大陆数据
   */
  private async initContinents(): Promise<void> {
    await this.initTable(db.config_locations, CONTINENTS);
  }

  /**
   * 初始化商店数据
   */
  private async initShops(): Promise<void> {
    await this.initTable(db.config_shops, SHOPS);
  }

  /**
   * 初始化任务数据
   */
  private async initQuests(): Promise<void> {
    await this.initTable(db.config_quests, QUESTS);
  }

  /**
   * 初始化技能模板数据（含职业技能与怪物技能）
   *
   * P3-143：使用 bulkPut 替代嵌套循环逐条 put，将数百次事务往返压缩为一次批量写入，
   * 与 initTable/initBosses 模式保持一致，加速冷启动。
   *
   * P9-066 修复：@/data 常量已带显式类型注解（CLASS_ABILITIES: { class_id; skills: Skill[] }[]、
   * MONSTER_ABILITIES: Skill[]），spread 后附加 classRestriction/usableBy 与 SkillTemplateStorage
   * 结构兼容，故将原 `as unknown as` 双重断言收敛为单层 `as SkillTemplateStorage`。
   */
  private async initSkillTemplates(): Promise<void> {
    const allSkills: SkillTemplateStorage[] = [];
    // 1. 收集职业技能模板（usableBy 默认为 'player'）
    for (const entry of CLASS_ABILITIES) {
      for (const skill of entry.skills) {
        allSkills.push({
          ...skill,
          classRestriction: entry.class_id,
          usableBy: 'player'
        } as SkillTemplateStorage);
      }
    }
    // 2. 收集怪物/首领技能模板（usableBy = 'enemy'）
    for (const skill of MONSTER_ABILITIES) {
      allSkills.push({
        ...skill,
        classRestriction: null,
        usableBy: 'enemy'
      } as SkillTemplateStorage);
    }
    if (allSkills.length > 0) {
      // P15-912 修复：改用幂等补种（存在即跳过），补种重跑不覆盖后台已编辑的技能模板
      await this.seedMissingRows(db.config_skills, allSkills);
    }
  }

  /**
   * 初始化职业专属装备数据（DATA-4）
   *
   * 将静态常量 CLASS_EQUIPMENT 写入 config_class_equipment 表，
   * 供 admin 后台编辑。业务模块仍直接 import 静态常量保持同步访问。
   */
  private async initClassItems(): Promise<void> {
    await this.initTable(db.config_class_equipment, CLASS_EQUIPMENT);
  }

  /**
   * 初始化职业被动技能数据（DATA-4）
   */
  private async initClassPassives(): Promise<void> {
    await this.initTable(db.config_class_passives, CLASS_PASSIVES);
  }

  /**
   * 初始化职业天赋树数据（DATA-4）
   */
  private async initClassTalents(): Promise<void> {
    await this.initTable(db.config_class_talents, CLASS_TALENT_TREES);
  }

  /**
   * 初始化套装定义数据（DATA-4）
   */
  private async initItemSets(): Promise<void> {
    await this.initTable(db.config_set_definitions, SET_DEFINITIONS);
  }

  /**
   * 初始化附魔条目配置（C3 / DES-003）
   *
   * 幂等补种：存在即跳过，不覆盖后台已调整的成功率/价格/门槛。
   */
  private async initEnchantDefinitions(): Promise<void> {
    await this.initTable(db.config_enchant_definitions, ENCHANT_DEFINITIONS);
  }

  /**
   * 初始化分解规则配置（C3 / DES-004，CR-002 档位映射）
   */
  private async initDeconstructRules(): Promise<void> {
    await this.initTable(db.config_deconstruct_rules, DECONSTRUCT_RULES);
  }

  /**
   * 重置数据初始化标志
   *
   * 调用此方法后，下次启动时会重新初始化数据
   */
  async resetData(): Promise<void> {
    // P15-921 修复：删除操作改走 gameStateHelper.deleteGameState，收口 runtime_gameState 写入口径
    await deleteGameState(this.initFlagKey);
    if (import.meta.env.DEV) console.log('数据初始化标志已重置');
  }

  /**
   * 修复基础数据：清空所有 config_ 开头的表，然后重新导入默认数据
   *
   * 用于用户手动触发的基础数据修复操作。
   * 注意：此操作不会影响角色数据（char_* 表）。
   */
  async reinitializeData(): Promise<void> {
    if (import.meta.env.DEV) console.log('开始修复基础数据...');

    try {
      await db.transaction(
        'rw',
        [
          db.config_factions,
          db.config_races,
          db.config_classes,
          db.config_items,
          db.config_equipment_items,
          db.config_mobs,
          db.config_bosses,
          db.config_locations,
          db.config_shops,
          db.config_quests,
          db.config_skills,
          db.config_class_equipment,
          db.config_class_passives,
          db.config_class_talents,
          db.config_set_definitions,
          // C3：附魔条目 / 分解规则配置表
          db.config_enchant_definitions,
          db.config_deconstruct_rules,
          db.runtime_gameState,
          // P9-063 修复：移除事务中未使用的 runtime_mapState（reinitializeData 不读写该表）
        ],
        async () => {
          // 清空所有 config 表
          await db.config_factions.clear();
          await db.config_races.clear();
          await db.config_classes.clear();
          await db.config_items.clear();
          await db.config_equipment_items.clear();
          await db.config_mobs.clear();
          await db.config_bosses.clear();
          await db.config_locations.clear();
          await db.config_shops.clear();
          await db.config_quests.clear();
          await db.config_skills.clear();
          await db.config_class_equipment.clear();
          await db.config_class_passives.clear();
          await db.config_class_talents.clear();
          await db.config_set_definitions.clear();
          await db.config_enchant_definitions.clear();
          await db.config_deconstruct_rules.clear();

          // P9-059 修复：复用公共 initAllConfigTables 方法，消除重复初始化逻辑
          await this.initAllConfigTables();
          await this.initLocations();
          await this.initContinents();

          // 更新初始化标志
          // P15-912 修复：修复基础数据是全量重种，标记同步写入当前 seedDataVersion
          await this.writeInitFlag();
        }
      );

      if (import.meta.env.DEV) console.log('基础数据修复完成');

      // BIZ-9：跨模块业务通知例外（参考 code_rule.md §一.5）
      eventBus.emit(GameEvents.GAME_DATA_UPDATED, { type: 'repair', action: 'bulk', id: '*' });
      // P18-014 修复：修复基础数据同样是「config 表全量清空重种」，
      // 与导入/迁移共用 DATA_IMPORTED 收口，让运行时缓存（模板/天赋/被动/套装）一起失效重建。
      // 此前只有 baseStore 经 GAME_DATA_UPDATED 重载阵营/种族/职业，其余缓存仍是旧代。
      eventBus.emit(GameEvents.DATA_IMPORTED, null);
    } catch (error) {
      console.error('修复基础数据失败:', error);
      throw error;
    }
  }
}
