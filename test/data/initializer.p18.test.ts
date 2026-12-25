/**
 * @fileoverview P18-015 回归测试：data/initializer.ts 种子字段级补齐（backfill）
 *
 * 背景：seedMissingRows 的补种语义是"bulkGet 判重 → 只 bulkPut 缺失的整行"，
 * 因此既有配置行永远不会被重新写入。而写侧存在字段白名单 put 的路径
 * （equipment/db.ts 的 saveEquipmentTemplate 曾长期不落 effects 等列），
 * 一次写回就把这些列从 DB 行上永久抹除，形成"行在、列缺"的损坏，补种无法自愈。
 *
 * 覆盖：
 * - 版本落后的既有缺列行：白名单列按种子常量回填，其余列原样保留
 * - 后台改过的值（列存在）不被覆盖
 * - 白名单外的列不回填
 * - 补齐版本已盖时不重复执行（同一版本只跑一次）
 * - 全新库首次初始化把补齐版本随初始化标记一并写满
 * - P18-014：reinitializeData（修复基础数据）成功后发 DATA_IMPORTED 收口信号
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '@/modules/data/core';
import type { GameStateStorage } from '@/modules/data/core';
import { SEED_FIELD_BACKFILL_VERSION, CURRENT_DATA_VERSION } from '@/config/version';
import { DataInitializer } from '@/modules/data/initializer';
import { eventBus, GameEvents } from '@/modules/bus';

// ============================================================================
// Mock：@/data 种子数据（可控，装备种子行携带 effects / capabilities 等白名单列）
// ============================================================================

const { mockSeedData } = vi.hoisted(() => ({
  mockSeedData: {
    FACTIONS: [{ id: 'faction_p18', name: '阵营', icon: 'i', color: '#000', description: '' }],
    RACES: [{ id: 'race_p18', name: '种族', factionId: 'faction_p18', icon: 'i', description: '' }],
    CLASSES: [{ id: 'class_p18', name: '职业', primaryStat: 'strength', icon: 'i', description: '' }],
    LOOT_ITEMS: [{ id: 'item_p18', name: '物品', type: 'consumable', rarity: 'common' }],
    EQUIPMENT_ITEMS: [
      {
        id: 'eq_p18',
        name: '奥术法杖',
        type: 'weapon',
        rarity: 'rare',
        icon: 'game-icons:staff',
        description: '可持杖施法',
        bonus: { int: 3 },
        value: 120,
        slots: ['weapon1'],
        levelRequirement: 1,
        stackable: false,
        template: '',
        subtype: 'staff',
        grip: 'two_handed',
        occupies: ['weapon1'],
        setId: 'set_p18',
        effects: [{ type: 'magic_damage', value: 25 }],
        capabilities: ['describable', 'equippable', 'usable'],
      },
    ],
    SET_PARTS: [] as unknown[],
    MOBS: [{ id: 'mob_p18', name: '怪物', dangerLevel: '安全' }],
    BOSSES: [
      { id: 'boss_p18', name: 'Boss', icon: 'i', maxHp: 100, damage: [10, 20], xp: 50, gold: 25, dangerLevel: '危险', baseLevel: 12 },
    ],
    CONTINENTS: [{ id: 'cont_p18', name: '大陆', type: 'continent', position: 'west', color: '#000', icon: 'i', description: '' }],
    LOCATIONS: [{ id: 'loc_p18', name: '地点', type: 'location', continent: 'cont_p18' }],
    SHOPS: [{ id: 'shop_p18', name: '商店' }],
    QUESTS: [{ id: 'quest_p18', boardId: 'board_1', type: 'kill', name: '任务' }],
    CLASS_ABILITIES: [
      {
        class_id: 'class_p18',
        skills: [
          { id: 'skill_p18', name: '技能', icon: 'i', description: '', mpCost: 0, type: 'physical_damage', effect: { type: 'physical_damage', value: 1 }, unlockLevel: 1, cooldown: 0, targetType: 'single' },
        ],
      },
    ],
    MONSTER_ABILITIES: [] as unknown[],
    CLASS_EQUIPMENT: [{ id: 'class_eq_p18', name: '职业装备', type: 'weapon', rarity: 'rare' }],
    CLASS_PASSIVES: [{ id: 'passive_p18', classId: 'class_p18', trigger: 'on_attack', name: '被动' }],
    CLASS_TALENT_TREES: [{ id: 'talent_p18', classId: 'class_p18', name: '天赋树' }],
    SET_DEFINITIONS: [{ id: 'set_p18', classRestriction: 'class_p18', name: '套装' }],
    // C3：附魔 / 分解配置表
    ENCHANT_DEFINITIONS: [{ id: 'ench_p18', name: '测试附魔' }],
    DECONSTRUCT_RULES: [{ id: 'common', returnRatio: 30, materials: [], enabled: true }],
    MAX_LEVEL: 60,
  },
}));

vi.mock('@/data', () => mockSeedData);
vi.mock('@/config/character', () => ({ MAX_LEVEL: mockSeedData.MAX_LEVEL }));

/** 测试间需清空的表 */
const TABLES_TO_CLEAR = [
  db.config_factions, db.config_races, db.config_classes, db.config_items,
  db.config_equipment_items, db.config_mobs, db.config_bosses, db.config_locations,
  db.config_shops, db.config_quests, db.config_skills, db.config_class_equipment,
  db.config_class_passives, db.config_class_talents, db.config_set_definitions,
  db.runtime_gameState, db.runtime_mapState,
] as const;

/** 把补齐版本退回旧值，模拟"本次修复之前种下的存档" */
async function markBackfillStale(): Promise<void> {
  const flag = await db.runtime_gameState.get('data_initialized');
  await db.runtime_gameState.put({
    ...flag,
    id: 'data_initialized',
    seedFieldBackfillVersion: SEED_FIELD_BACKFILL_VERSION - 1,
  } as GameStateStorage);
}

/** 把补种版本退回旧值，模拟"落后于 DATA_VERSION、会触发补种重跑的存档" */
async function markSeedVersionStale(): Promise<void> {
  const flag = await db.runtime_gameState.get('data_initialized');
  await db.runtime_gameState.put({
    ...flag,
    id: 'data_initialized',
    seedDataVersion: CURRENT_DATA_VERSION - 1,
  } as GameStateStorage);
}

/** 模拟老写回路径抹除字段后的"行在、列缺"装备行 */
async function writeStrippedEquipmentRow(patch: Record<string, unknown> = {}): Promise<void> {
  await db.config_equipment_items.put({
    id: 'eq_p18',
    name: '后台改名',
    type: 'weapon',
    rarity: 'rare',
    icon: 'game-icons:staff',
    description: '可持杖施法',
    bonus: { int: 3 },
    value: 120,
    slots: ['weapon1'],
    levelRequirement: 1,
    stackable: false,
    template: '',
    // 白名单列一律缺失（P18-001 修复前 saveEquipmentTemplate 的 put 清单就是这样）
    ...patch,
  } as never);
}

/** 模拟老存档的 Boss 行：行在、baseLevel 列缺（initBosses 在 N13 之前从不落该列） */
async function writeStrippedBossRow(): Promise<void> {
  const row = (await db.config_bosses.get('boss_p18')) as unknown as Record<string, unknown>;
  delete row.baseLevel;
  await db.config_bosses.put(row as never);
}

describe('P18-015 种子字段级补齐', () => {
  let initializer: DataInitializer;

  beforeEach(async () => {
    await Promise.all(TABLES_TO_CLEAR.map((t) => t.clear()));
    initializer = new DataInitializer();
  });

  it('缺列的既有行按白名单回填种子字段，非白名单列原样保留', async () => {
    // Arrange：初始化后行被老写回路径抹去白名单列，且补齐版本落后
    await initializer.initializeData();
    await writeStrippedEquipmentRow();
    await markBackfillStale();

    // Act
    await initializer.initializeData();

    // Assert：白名单列全部回填
    const row = await db.config_equipment_items.get('eq_p18');
    expect(row?.effects).toEqual([{ type: 'magic_damage', value: 25 }]);
    expect(row?.capabilities).toEqual(['describable', 'equippable', 'usable']);
    expect(row?.subtype).toBe('staff');
    expect(row?.grip).toBe('two_handed');
    expect(row?.setId).toBe('set_p18');
    // 非白名单列（含后台改过的 name）不被种子值覆盖
    expect(row?.name).toBe('后台改名');
    // 补齐版本随完成而推进
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedFieldBackfillVersion).toBe(SEED_FIELD_BACKFILL_VERSION);
  });

  it('N13：config_bosses 的 baseLevel 随种子入库，并为缺列老行回填', async () => {
    // Arrange：首次初始化 —— 新库的 Boss 行必须直接带上 baseLevel
    await initializer.initializeData();
    expect((await db.config_bosses.get('boss_p18'))?.baseLevel).toBe(12);

    // 模拟 N13 之前的老存档：行在、baseLevel 列缺
    await writeStrippedBossRow();
    expect((await db.config_bosses.get('boss_p18'))?.baseLevel).toBeUndefined();
    await markBackfillStale();

    // Act
    await initializer.initializeData();

    // Assert：老行按白名单补齐 baseLevel（否则锚定修正对老档静默失效）
    expect((await db.config_bosses.get('boss_p18'))?.baseLevel).toBe(12);
  });

  it('列已存在（后台改过值）时不被种子值覆盖', async () => {
    // Arrange：effects 列存在且是后台自定义值
    await initializer.initializeData();
    await writeStrippedEquipmentRow({ effects: [{ type: 'magic_damage', value: 999 }] });
    await markBackfillStale();

    // Act
    await initializer.initializeData();

    // Assert：只补缺，不覆盖
    const row = await db.config_equipment_items.get('eq_p18');
    expect(row?.effects).toEqual([{ type: 'magic_damage', value: 999 }]);
  });

  it('白名单外的列缺失不回填', async () => {
    // Arrange：value 不在补齐白名单内
    await initializer.initializeData();
    await writeStrippedEquipmentRow({ value: undefined });
    await markBackfillStale();

    // Act
    await initializer.initializeData();

    // Assert：白名单列补上了，白名单外的缺列保持缺失
    const row = await db.config_equipment_items.get('eq_p18');
    expect(row?.effects).toBeDefined();
    expect(row?.value).toBeUndefined();
  });

  it('补齐版本已是最新时不重复执行（同一版本只跑一次）', async () => {
    // Arrange：首次初始化已把补齐版本写满
    await initializer.initializeData();
    expect((await db.config_equipment_items.get('eq_p18'))?.effects).toBeDefined();
    // 之后 effects 又被抹掉（模拟新的写回缺陷），但补齐版本仍是最新
    await db.config_equipment_items.update('eq_p18', { effects: undefined });

    // Act
    await initializer.initializeData();

    // Assert：门禁生效，未再次回填
    expect((await db.config_equipment_items.get('eq_p18'))?.effects).toBeUndefined();
  });

  it('全新库首次初始化把补齐版本随初始化标记一并写满', async () => {
    // Act
    await initializer.initializeData();

    // Assert
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedFieldBackfillVersion).toBe(SEED_FIELD_BACKFILL_VERSION);
  });

  // -------------------- P21-026 / L-P21-005b：补种路径不得代盖字段补齐版本章 --------------------

  it('补种重跑的当次启动就把缺列行补齐（补种不得代盖字段补齐版本关掉闸门）', async () => {
    // Arrange：老存档（补种版本落后 → 必触发补种重跑）+ 缺列的既有装备行 + 补齐版本落后。
    // 这正是 P18-015 的目标人群：P15-912 之前的存档没有 seedDataVersion，
    // 升级后第一次启动必然走 needsReseed 分支。
    await initializer.initializeData();
    await writeStrippedEquipmentRow();
    await markBackfillStale();
    await markSeedVersionStale();

    // Act：一次启动（补种 + 字段回填同批发生）
    await initializer.initializeData();

    // Assert：白名单缺列在本次即回填，而不是被补种写满的伪章永久跳过
    const row = await db.config_equipment_items.get('eq_p18');
    expect(row?.effects).toEqual([{ type: 'magic_damage', value: 25 }]);
    expect(row?.subtype).toBe('staff');
    // 补齐版本确实推进到当前（由 backfillSeedFields 本人盖章，不是补种代盖）
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedFieldBackfillVersion).toBe(SEED_FIELD_BACKFILL_VERSION);
    expect(flag?.seedDataVersion).toBe(CURRENT_DATA_VERSION);
  });

  it('旧存档标记（无补齐版本）遇补种重跑时仍执行字段回填', async () => {
    // Arrange：模拟 P18-015 上线前种下的存档——标记上连 seedFieldBackfillVersion 都没有
    await initializer.initializeData();
    await writeStrippedEquipmentRow();
    const flag = await db.runtime_gameState.get('data_initialized');
    await db.runtime_gameState.put({
      id: 'data_initialized',
      initializedAt: flag?.initializedAt,
    } as GameStateStorage);

    // Act
    await initializer.initializeData();

    // Assert：标记无补齐版本 + 无补种版本 → 两条闸门都应打开并各自盖章
    const row = await db.config_equipment_items.get('eq_p18');
    expect(row?.effects).toEqual([{ type: 'magic_damage', value: 25 }]);
    const after = await db.runtime_gameState.get('data_initialized');
    expect(after?.seedFieldBackfillVersion).toBe(SEED_FIELD_BACKFILL_VERSION);
    expect(after?.seedDataVersion).toBe(CURRENT_DATA_VERSION);
  });

  it('字段回填失败时不盖补齐版本（下次启动可重跑）', async () => {
    // Arrange：补齐闸门打开，但目标表写入抛错（配额满 / 隐私模式）
    await initializer.initializeData();
    await writeStrippedEquipmentRow();
    await markBackfillStale();
    const bulkPutSpy = vi
      .spyOn(db.config_equipment_items, 'bulkPut')
      .mockRejectedValue(new Error('配额已满'));

    // Act & Assert：异常向上抛出，不静默成功
    await expect(initializer.initializeData()).rejects.toThrow('配额已满');

    // 补齐版本未被盖满 → 下次启动仍会重跑（幂等自愈的前提）
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedFieldBackfillVersion).toBe(SEED_FIELD_BACKFILL_VERSION - 1);
    bulkPutSpy.mockRestore();
  });
});

/**
 * P18-014：修复基础数据同样是「config 表全量清空重种」，必须与导入 / 迁移共用
 * DATA_IMPORTED 收口，让运行时缓存（物品与装备模板、天赋树、职业被动、套装定义）
 * 一起失效重建。原实现只发 GAME_DATA_UPDATED，而它的订阅方只有 baseStore
 * （重载阵营/种族/职业）与 UI，其余缓存停在旧代配置。
 */
describe('P18-014 修复基础数据后发 DATA_IMPORTED 收口信号', () => {
  let initializer: DataInitializer;

  beforeEach(async () => {
    await Promise.all(TABLES_TO_CLEAR.map((t) => t.clear()));
    initializer = new DataInitializer();
  });

  it('reinitializeData 成功：GAME_DATA_UPDATED 与 DATA_IMPORTED 各发一次', async () => {
    const emitSpy = vi.spyOn(eventBus, 'emit');

    await initializer.reinitializeData();

    expect(
      emitSpy.mock.calls.filter(([event]) => event === GameEvents.GAME_DATA_UPDATED),
    ).toHaveLength(1);
    const signals = emitSpy.mock.calls.filter(([event]) => event === GameEvents.DATA_IMPORTED);
    expect(signals).toHaveLength(1);
    expect(signals[0][1]).toBeNull();
    emitSpy.mockRestore();
  });
});
