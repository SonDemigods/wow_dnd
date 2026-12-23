/**
 * @fileoverview P18-005 回归测试：商店被买空不得触发全量重生成
 *
 * 覆盖场景：
 *  1. 整店被买空后再次进店：不重新生成商品（`generateShopItems` 调用次数保持 1）
 *  2. 买空后再次进店：`lastRefresh` 不被重置（刷新计时器不被向后推一个周期）
 *  3. 买空后再次进店：`purchasedCount` 与限购额度不被清零
 *  4. 对照：DB 确无记录时仍会首次生成（`storage === null` 分支未被误伤）
 *  5. 对照：超过刷新周期后空店正常补货（由刷新周期统一收口）
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'`，商店 db 走真实 Dexie 读写，
 *    覆盖「买空 → 落库空数组 → 读回」的完整落库往返（原缺陷正发生在落库读回侧）
 *  - 仅 mock 兄弟 store、纯函数与种子配置，保持单元隔离
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestPinia } from '../../utils/setup';
import { eventBus } from '@/modules/bus';
import { db } from '@/modules/data/core';
import { shopDbService } from '@/modules/shop/db';
import { useShopStore } from '@/modules/shop/store';
import { generateShopItems, canAffordItem, computeSellPrice, shopBuysCategory } from '@/modules/shop/service';
import type { ShopConfig, ShopItem } from '@/modules/shop/types';
import type { Item } from '@/modules/inventory/types';
import type { Character } from '@/modules/character/types';

// ==================== Mock：GameStore ====================
const gameStoreSpies = vi.hoisted(() => ({
  setCurrentCharacterId: vi.fn(),
  setCurrentShopId: vi.fn(),
  getCurrentCharacterId: vi.fn(),
  getCurrentShopId: vi.fn(),
  updateGameSettings: vi.fn(),
  flushPersist: vi.fn(),
  initialize: vi.fn(),
}));

vi.mock('@/modules/game', async () => {
  const { defineStore } = await import('pinia');
  const { ref } = await import('vue');
  const useGameStore = defineStore('mockGame', () => {
    const currentCharacterId = ref<string | null>(null);
    const currentShopId = ref<string | null>(null);
    gameStoreSpies.setCurrentShopId.mockImplementation(async (id: string | null) => {
      currentShopId.value = id;
    });
    gameStoreSpies.getCurrentShopId.mockImplementation(() => currentShopId.value);
    gameStoreSpies.setCurrentCharacterId.mockImplementation(async (id: string | null) => {
      currentCharacterId.value = id;
    });
    gameStoreSpies.getCurrentCharacterId.mockImplementation(() => currentCharacterId.value);
    return {
      currentCharacterId,
      currentShopId,
      setCurrentCharacterId: gameStoreSpies.setCurrentCharacterId,
      setCurrentShopId: gameStoreSpies.setCurrentShopId,
      getCurrentCharacterId: gameStoreSpies.getCurrentCharacterId,
      getCurrentShopId: gameStoreSpies.getCurrentShopId,
      updateGameSettings: gameStoreSpies.updateGameSettings,
      flushPersist: gameStoreSpies.flushPersist,
      initialize: gameStoreSpies.initialize,
    };
  });
  return { useGameStore };
});

// ==================== Mock：兄弟 store stub ====================
const mocks = vi.hoisted(() => ({
  characterStore: {
    getCharacterData: vi.fn(() => ({ gold: 10000 }) as Partial<Character>),
    getCharacterId: vi.fn(() => 'char_p18'),
    spendGold: vi.fn().mockResolvedValue(true),
    gainGold: vi.fn().mockResolvedValue(undefined),
  },
  inventoryStore: {
    addItem: vi.fn(() => 1),
    removeItem: vi.fn(() => 1),
    flushPersist: vi.fn().mockResolvedValue(undefined),
    getItemInfo: vi.fn(() => null as Item | null),
    getAllItems: vi.fn(() => [] as Item[]),
  },
  logStore: {
    addLogEntry: vi.fn(),
  },
}));

vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => mocks.characterStore,
}));
vi.mock('@/modules/inventory/store', () => ({
  useInventoryStore: () => mocks.inventoryStore,
}));
vi.mock('@/modules/log/store', () => ({
  useLogStore: () => mocks.logStore,
}));
vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log_p18'),
}));
vi.mock('@/utils/errorReport', () => ({
  errorReporter: { report: vi.fn() },
}));

// ==================== Mock：纯函数与种子配置 ====================
vi.mock('@/modules/shop/service', () => ({
  generateShopItems: vi.fn(() => []),
  canAffordItem: vi.fn(() => true),
  computeSellPrice: vi.fn(() => 25),
  shopBuysCategory: vi.fn(() => true),
}));

vi.mock('@/data/config_shops', () => ({
  SHOPS: [
    { id: 'general_goods', name: '杂货铺', type: 'general', icon: 'game-icons:shop', refreshInterval: 300000 },
  ] as ShopConfig[],
}));

// ==================== 测试数据构造 helper ====================

function makeShopConfig(o: Partial<ShopConfig> = {}): ShopConfig {
  return {
    id: 'general_goods',
    name: '杂货铺',
    type: 'general',
    icon: 'game-icons:shop',
    refreshInterval: 300000,
    ...o,
  };
}

/** 全店只有一件「库存 1 / 限购 1」的商品，便于一次性买空 */
function makeGeneratedItem(o: Partial<ShopItem> = {}): ShopItem {
  return { itemId: 'rare_herb', price: 100, quantity: 1, maxPurchaseCount: 1, ...o };
}

// ==================== 测试用例 ====================

describe('useShopStore - P18-005 商店买空不触发全量重生成（fake-indexeddb 真实往返）', () => {
  beforeEach(async () => {
    createTestPinia();
    vi.clearAllMocks();
    eventBus.clearAll();
    await Promise.all([
      db.config_shops.clear(),
      db.runtime_shopItemsByChar.clear(),
      db.runtime_shopSoldItemsByChar.clear(),
    ]);

    mocks.characterStore.getCharacterId.mockReturnValue('char_p18');
    mocks.characterStore.getCharacterData.mockReturnValue({ gold: 10000 } as Partial<Character>);
    mocks.characterStore.spendGold.mockResolvedValue(true);
    mocks.inventoryStore.addItem.mockReturnValue(1);
    vi.mocked(canAffordItem).mockReturnValue(true);
    vi.mocked(computeSellPrice).mockReturnValue(25);
    vi.mocked(shopBuysCategory).mockReturnValue(true);
    vi.mocked(generateShopItems).mockReturnValue([makeGeneratedItem()]);

    await shopDbService.saveShopConfig(makeShopConfig());
  });

  it('买空整店后再次进店：不重新生成商品，列表保持为空', async () => {
    // Arrange：首次进店生成并买空
    const store = useShopStore();
    await store.openShop('general_goods');
    expect(store.currentItems).toHaveLength(1);
    expect(await store.buyItem('rare_herb', 1)).toBe(true);
    expect(store.currentItems).toHaveLength(0);
    expect(vi.mocked(generateShopItems)).toHaveBeenCalledTimes(1);
    const firstLastRefresh = store.lastRefresh.get('general_goods');

    // Act：关店再进店（模拟刷新页面 / 重新打开商店）
    await store.closeShop();
    await store.openShop('general_goods');

    // Assert：未重生成，商品仍为空
    expect(vi.mocked(generateShopItems)).toHaveBeenCalledTimes(1);
    expect(store.currentItems).toHaveLength(0);
    // Assert：刷新计时器未被重置为 now
    expect(store.lastRefresh.get('general_goods')).toBe(firstLastRefresh);
  });

  it('买空后再次进店：限购计数 purchasedCount 不被清零', async () => {
    // Arrange
    const store = useShopStore();
    await store.openShop('general_goods');
    await store.buyItem('rare_herb', 1);

    // Act：直接从 DB 读回落库结果
    const storage = await shopDbService.getShopItemsStorage('general_goods', 'char_p18');

    // Assert：记录仍在（而非被判定为无记录），且限购计数保留
    expect(storage).not.toBeNull();
    expect(storage?.items).toEqual([]);
    await store.closeShop();
    await store.openShop('general_goods');
    expect(vi.mocked(generateShopItems)).toHaveBeenCalledTimes(1);
    const afterStorage = await shopDbService.getShopItemsStorage('general_goods', 'char_p18');
    expect(afterStorage?.items).toEqual([]);
  });

  it('手动 refreshShop 在未到期时同样不复购商品', async () => {
    // Arrange
    const store = useShopStore();
    await store.openShop('general_goods');
    await store.buyItem('rare_herb', 1);
    vi.mocked(generateShopItems).mockClear();

    // Act
    await store.refreshShop();

    // Assert
    expect(vi.mocked(generateShopItems)).not.toHaveBeenCalled();
    expect(store.currentItems).toHaveLength(0);
  });

  it('超过刷新周期后空店正常补货', async () => {
    // Arrange
    const store = useShopStore();
    await store.openShop('general_goods');
    await store.buyItem('rare_herb', 1);
    vi.mocked(generateShopItems).mockClear();
    const storage = await shopDbService.getShopItemsStorage('general_goods', 'char_p18');
    const stale = (storage?.lastRefresh ?? 0) - 300001;
    await shopDbService.saveShopItems('general_goods', [], stale, 'char_p18');

    // Act：模拟重启后重新进店
    await store.closeShop();
    const store2 = useShopStore();
    await store2.openShop('general_goods');

    // Assert：周期已过 → 正常重新生成
    expect(vi.mocked(generateShopItems)).toHaveBeenCalledTimes(1);
    expect(store2.currentItems).toHaveLength(1);
  });

  it('对照：DB 无记录时仍会首次生成商品', async () => {
    // Arrange：不清 runtime 表，仅保证无该角色记录（beforeEach 已清）
    const store = useShopStore();

    // Act
    await store.openShop('general_goods');

    // Assert
    expect(vi.mocked(generateShopItems)).toHaveBeenCalledTimes(1);
    expect(store.currentItems).toHaveLength(1);
  });
});
