/**
 * @fileoverview P15-912 回归测试：data/initializer.ts 初始化标记与数据版本关联
 *
 * 覆盖：
 * - 初始化标记写入 seedDataVersion（复用 CURRENT_DATA_VERSION 口径）
 * - 标记版本落后时重跑幂等补种：升级新增的静态常量补入既有存档
 * - 补种重跑不覆盖用户/后台已改写的配置行（存在即跳过）
 * - 旧存档标记（无 seedDataVersion）被视为落后并触发一次补种
 * - 标记为当前版本时不重跑
 * - 补种重跑不写 gameState 的 dataVersion 版本戳（不与迁移门禁冲突）
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '@/modules/data/core';
import type { GameStateStorage } from '@/modules/data/core';
import { CURRENT_DATA_VERSION } from '@/config/version';
import { DataInitializer } from '@/modules/data/initializer';
import * as gameStateHelper from '@/modules/data/gameStateHelper';

// ============================================================================
// Mock：@/data 种子数据（可控且可变，用于模拟"升级后新增静态常量"）
// ============================================================================

const { mockSeedData } = vi.hoisted(() => ({
  mockSeedData: {
    FACTIONS: [{ id: 'faction_p15', name: '阵营', icon: 'i', color: '#000', description: '' }],
    RACES: [{ id: 'race_p15', name: '种族', factionId: 'faction_p15', icon: 'i', description: '' }],
    CLASSES: [{ id: 'class_p15', name: '职业', primaryStat: 'strength', icon: 'i', description: '' }],
    LOOT_ITEMS: [{ id: 'item_p15', name: '物品', type: 'consumable', rarity: 'common' }],
    EQUIPMENT_ITEMS: [{ id: 'eq_p15', name: '装备', type: 'weapon', rarity: 'rare' }],
    SET_PARTS: [] as unknown[],
    MOBS: [{ id: 'mob_p15', name: '怪物', dangerLevel: '安全' }],
    BOSSES: [
      { id: 'boss_p15', name: 'Boss', icon: 'i', maxHp: 100, damage: [10, 20], xp: 50, gold: 25, dangerLevel: '危险' },
    ],
    CONTINENTS: [{ id: 'cont_p15', name: '大陆', type: 'continent', position: 'west', color: '#000', icon: 'i', description: '' }],
    LOCATIONS: [{ id: 'loc_p15', name: '地点', type: 'location', continent: 'cont_p15' }],
    SHOPS: [{ id: 'shop_p15', name: '商店' }],
    QUESTS: [{ id: 'quest_p15', boardId: 'board_1', type: 'kill', name: '任务' }],
    CLASS_ABILITIES: [
      {
        class_id: 'class_p15',
        skills: [
          { id: 'skill_p15', name: '技能', icon: 'i', description: '', mpCost: 0, type: 'physical_damage', effect: { type: 'physical_damage', value: 1 }, unlockLevel: 1, cooldown: 0, targetType: 'single' },
        ],
      },
    ],
    MONSTER_ABILITIES: [] as unknown[],
    CLASS_EQUIPMENT: [{ id: 'class_eq_p15', name: '职业装备', type: 'weapon', rarity: 'rare' }],
    CLASS_PASSIVES: [{ id: 'passive_p15', classId: 'class_p15', trigger: 'on_attack', name: '被动' }],
    CLASS_TALENT_TREES: [{ id: 'talent_p15', classId: 'class_p15', name: '天赋树' }],
    SET_DEFINITIONS: [{ id: 'set_p15', classRestriction: 'class_p15', name: '套装' }],
    // C3：附魔 / 分解配置表
    ENCHANT_DEFINITIONS: [{ id: 'ench_p15', name: '测试附魔' }],
    DECONSTRUCT_RULES: [{ id: 'common', returnRatio: 30, materials: [], enabled: true }],
    MAX_LEVEL: 60,
  },
}));

vi.mock('@/data', () => mockSeedData);
vi.mock('@/config/character', () => ({ MAX_LEVEL: mockSeedData.MAX_LEVEL }));

// P15-921：包装 gameStateHelper 为 spy（保留真实实现），
// 用于断言 initializer 对 runtime_gameState 的写入确实统一经由 helper 收口
vi.mock('@/modules/data/gameStateHelper', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/data/gameStateHelper')>();
  return {
    ...actual,
    saveGameState: vi.fn(actual.saveGameState),
    deleteGameState: vi.fn(actual.deleteGameState),
  };
});

/** 测试间需清空的表 */
const TABLES_TO_CLEAR = [
  db.config_factions, db.config_races, db.config_classes, db.config_items,
  db.config_equipment_items, db.config_mobs, db.config_bosses, db.config_locations,
  db.config_shops, db.config_quests, db.config_skills, db.config_class_equipment,
  db.config_class_passives, db.config_class_talents, db.config_set_definitions,
  db.runtime_gameState, db.runtime_mapState,
] as const;

/** 把初始化标记回拨为"落后于当前数据版本"，模拟升级后的既有存档 */
async function markSeedVersionStale(): Promise<void> {
  const flag = await db.runtime_gameState.get('data_initialized');
  await db.runtime_gameState.put({
    ...flag,
    id: 'data_initialized',
    seedDataVersion: CURRENT_DATA_VERSION - 1,
  } as GameStateStorage);
}

describe('P15-912 初始化标记关联数据版本', () => {
  let initializer: DataInitializer;

  beforeEach(async () => {
    await Promise.all(TABLES_TO_CLEAR.map((t) => t.clear()));
    initializer = new DataInitializer();
    // P15-921：清理 helper spy 的调用记录，保证计次断言只反映本用例
    vi.mocked(gameStateHelper.saveGameState).mockClear();
    vi.mocked(gameStateHelper.deleteGameState).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('初始化标记记录 seedDataVersion 为当前数据版本', async () => {
    // Act
    await initializer.initializeData();

    // Assert
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedDataVersion).toBe(CURRENT_DATA_VERSION);
  });

  it('标记版本落后时补种重跑：升级新增常量补入且不覆盖用户改动', async () => {
    // Arrange：完成一次初始化后，用户改写了物品名（模拟后台编辑）
    await initializer.initializeData();
    await db.config_items.put({
      id: 'item_p15', name: '用户改名', type: 'consumable', rarity: 'common',
    } as never);
    // 模拟升级到新版本：@/data 新增了物品常量，而存档标记仍停留在旧版本
    mockSeedData.LOOT_ITEMS.push({ id: 'item_new_p15', name: '新增物品', type: 'consumable', rarity: 'common' });
    await markSeedVersionStale();

    // Act
    await initializer.initializeData();

    // Assert：新增键被补种，既有键保持用户数据不被覆盖
    const items = await db.config_items.toArray();
    expect(items.map((i) => i.id).sort()).toEqual(['item_new_p15', 'item_p15']);
    expect(items.find((i) => i.id === 'item_p15')?.name).toBe('用户改名');
    // 标记版本随补种完成而推进
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedDataVersion).toBe(CURRENT_DATA_VERSION);
    mockSeedData.LOOT_ITEMS.pop();
  });

  it('旧存档标记无 seedDataVersion 时视为落后并触发补种', async () => {
    // Arrange：初始化后删除一条种子行，并把标记退回"无版本字段"的历史格式
    await initializer.initializeData();
    await db.config_mobs.delete('mob_p15');
    expect(await db.config_mobs.count()).toBe(0);
    const flag = await db.runtime_gameState.get('data_initialized');
    const legacyFlag = { ...(flag ?? {}) } as GameStateStorage;
    delete legacyFlag.seedDataVersion;
    await db.runtime_gameState.put(legacyFlag);

    // Act
    await initializer.initializeData();

    // Assert：缺版本标记被判定落后 → 种子数据补回，且标记补写版本
    expect(await db.config_mobs.count()).toBe(1);
    const updated = await db.runtime_gameState.get('data_initialized');
    expect(updated?.seedDataVersion).toBe(CURRENT_DATA_VERSION);
  });

  it('标记为当前版本时不重跑补种', async () => {
    // Arrange：完成初始化（标记已是当前版本）
    await initializer.initializeData();
    const seedItems = vi.spyOn(
      initializer as unknown as { initItems: () => Promise<void> },
      'initItems'
    );

    // Act
    await initializer.initializeData();

    // Assert：版本未落后 → 补种流程未再执行
    expect(seedItems).not.toHaveBeenCalled();
    expect(await initializer.isDataInitialized()).toBe(true);
  });

  it('补种重跑不写 gameState 的 dataVersion 版本戳（不与迁移门禁冲突）', async () => {
    // Arrange：gameState 带有低于当前版本的数据版本戳（迁移门禁尚未放行的状态）
    await initializer.initializeData();
    await db.runtime_gameState.put({
      id: 'gameState',
      dataVersion: CURRENT_DATA_VERSION - 1,
    } as GameStateStorage);
    await markSeedVersionStale();

    // Act
    await initializer.initializeData();

    // Assert：补种只动标记，不伪造 gameState 的迁移版本戳
    const gameState = await db.runtime_gameState.get('gameState');
    expect(gameState?.dataVersion).toBe(CURRENT_DATA_VERSION - 1);
  });

  // -------------------- P15-921：runtime_gameState 写入收口 gameStateHelper --------------------
  it('P15-921：初始化标记写入经 gameStateHelper.saveGameState 收口', async () => {
    // Act：全新库首次初始化（writeInitFlag 恰执行一次）
    await initializer.initializeData();

    const calls = vi.mocked(gameStateHelper.saveGameState).mock.calls;
    // Assert：写入统一经由 helper（而非 initializer 直连 db put），
    // 且全部落在标记键自身——不允许任何一次写到 gameState 等其它记录上。
    // P21-026 口径说明：初始化路径现在有两笔 helper 写入（补种版本 + 字段补齐版本，
    // 各自的章由各自的方法盖），故"恰一次"收敛为"带 seedDataVersion 的那一笔恰一次"，
    // 收口约束（必须经 helper）与"只写标记键"约束均保持原样。
    expect(calls.every(([, key]) => key === 'data_initialized')).toBe(true);
    expect(calls.filter(([patch]) => patch.seedDataVersion !== undefined)).toHaveLength(1);
    expect(gameStateHelper.saveGameState).toHaveBeenCalledWith(
      expect.objectContaining({ seedDataVersion: CURRENT_DATA_VERSION }),
      'data_initialized'
    );
    const flag = await db.runtime_gameState.get('data_initialized');
    expect(flag?.seedDataVersion).toBe(CURRENT_DATA_VERSION);
  });

  it('P15-921：resetData 删除初始化标志经 gameStateHelper.deleteGameState 收口', async () => {
    // Arrange：完成一次初始化，标志记录已存在
    await initializer.initializeData();
    expect(await initializer.isDataInitialized()).toBe(true);

    // Act
    await initializer.resetData();

    // Assert：删除经由 helper 且只针对标记键；标志确实被移除
    expect(vi.mocked(gameStateHelper.deleteGameState)).toHaveBeenCalledTimes(1);
    expect(gameStateHelper.deleteGameState).toHaveBeenCalledWith('data_initialized');
    expect(await initializer.isDataInitialized()).toBe(false);
  });
});
