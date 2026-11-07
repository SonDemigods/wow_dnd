/**
 * @fileoverview 商店模块数据层（shop/db.ts）内存级 CRUD 测试
 *
 * 使用 fake-indexeddb 在内存中真实执行 Dexie 操作，覆盖：
 *  - saveShopConfig / getShopConfig / getAllShopConfigs / deleteShopConfig / clearAllShopConfigs：
 *    配置表 config_shops 的 CRUD
 *  - saveShopItems / getShopItems / getShopItemsStorage / getAllShopItemsStorage / clearAllShopItems：
 *    商品表 runtime_shopItemsByChar 的 CRUD + lastRefresh 时间戳语义
 *  - saveSoldItems / getSoldItems / getAllSoldItems / clearAllSoldItems：
 *    回购表 runtime_shopSoldItemsByChar 的 CRUD
 *  - saveCurrentShopId / getCurrentShopId：当前商店ID（runtime_gameState 表）读写
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'` 注入 IndexedDB shim
 *  - beforeEach 清空 config_shops / runtime_shopItemsByChar /
 *    runtime_shopSoldItemsByChar / runtime_gameState 四张表
 *  - 不 mock db service，确保 put/get/delete/toArray 真实执行
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { shopDbService } from '@/modules/shop/db';
import { db } from '@/modules/data/core';
import type { ShopConfig, ShopItem, SoldItemEntry } from '@/modules/shop/types';

// ==================== 测试数据构造 helper ====================

function makeShopConfig(o: Partial<ShopConfig> = {}): ShopConfig {
  return {
    id: 'shop-1',
    name: '杂货店',
    type: 'general',
    icon: 'game-icons:shop',
    refreshInterval: 60000,
    ...o,
  };
}

function makeShopItem(itemId: string, price: number, quantity: number): ShopItem {
  return { itemId, price, quantity };
}

function makeSoldItem(itemId: string, price: number, quantity: number): SoldItemEntry {
  return { itemId, price, quantity };
}

// ==================== 测试用例 ====================

describe('ShopDbService - 商店数据层（fake-indexeddb 真实 CRUD）', () => {
  beforeEach(async () => {
    // 清空四张相关表，确保每个用例从空库开始
    await Promise.all([
      db.config_shops.clear(),
      db.runtime_shopItemsByChar.clear(),
      db.runtime_shopSoldItemsByChar.clear(),
      db.runtime_gameState.clear(),
    ]);
  });

  // -------------------- 配置表 config_shops --------------------

  describe('saveShopConfig / getShopConfig：商店配置读写', () => {
    it('保存配置后可读回完整数据', async () => {
      // Arrange
      const config = makeShopConfig({ id: 'general_goods', name: '通用杂货店' });
      // Act
      await shopDbService.saveShopConfig(config);
      const result = await shopDbService.getShopConfig('general_goods');
      // Assert
      expect(result).not.toBeNull();
      expect(result).toEqual(config);
    });

    it('配置不存在时 getShopConfig 返回 null', async () => {
      // Arrange & Act
      const result = await shopDbService.getShopConfig('non-existent');
      // Assert
      expect(result).toBeNull();
    });

    it('覆盖保存：相同 ID 再次保存，新数据替换旧数据', async () => {
      // Arrange
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'dup', name: '旧' }));
      // Act
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'dup', name: '新' }));
      const result = await shopDbService.getShopConfig('dup');
      // Assert
      expect(result!.name).toBe('新');
    });
  });

  describe('getAllShopConfigs：批量读取', () => {
    it('空表返回空数组', async () => {
      // Arrange & Act
      const result = await shopDbService.getAllShopConfigs();
      // Assert
      expect(result).toEqual([]);
    });

    it('多记录全部返回', async () => {
      // Arrange
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'a', name: 'A' }));
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'b', name: 'B' }));
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'c', name: 'C' }));
      // Act
      const result = await shopDbService.getAllShopConfigs();
      // Assert
      expect(result).toHaveLength(3);
      const ids = result.map(c => c.id).sort();
      expect(ids).toEqual(['a', 'b', 'c']);
    });
  });

  describe('deleteShopConfig / clearAllShopConfigs：删除', () => {
    it('deleteShopConfig 删除指定配置后读回 null', async () => {
      // Arrange
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'del' }));
      expect(await shopDbService.getShopConfig('del')).not.toBeNull();
      // Act
      await shopDbService.deleteShopConfig('del');
      // Assert
      expect(await shopDbService.getShopConfig('del')).toBeNull();
    });

    it('deleteShopConfig 删除不影响其他配置', async () => {
      // Arrange
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'a' }));
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'b' }));
      // Act
      await shopDbService.deleteShopConfig('a');
      // Assert
      expect(await shopDbService.getShopConfig('a')).toBeNull();
      expect(await shopDbService.getShopConfig('b')).not.toBeNull();
      expect(await shopDbService.getAllShopConfigs()).toHaveLength(1);
    });

    it('clearAllShopConfigs 清空后 getAllShopConfigs 返回空数组', async () => {
      // Arrange
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'a' }));
      await shopDbService.saveShopConfig(makeShopConfig({ id: 'b' }));
      // Act
      await shopDbService.clearAllShopConfigs();
      // Assert
      expect(await shopDbService.getAllShopConfigs()).toEqual([]);
    });
  });

  // -------------------- 商品表 runtime_shopItems --------------------

  describe('saveShopItems / getShopItems：商品列表读写', () => {
    it('保存商品列表后可读回', async () => {
      // Arrange
      const items = [
        makeShopItem('potion', 10, 5),
        makeShopItem('sword', 100, 1),
      ];
      // Act
      await shopDbService.saveShopItems('shop-1', items);
      const result = await shopDbService.getShopItems('shop-1');
      // Assert
      expect(result).not.toBeNull();
      expect(result).toEqual(items);
    });

    it('商品不存在时 getShopItems 返回 null', async () => {
      // Arrange & Act
      const result = await shopDbService.getShopItems('non-existent');
      // Assert
      expect(result).toBeNull();
    });

    it('空商品列表也可正常保存', async () => {
      // Arrange
      const items: ShopItem[] = [];
      // Act
      await shopDbService.saveShopItems('shop-1', items);
      const result = await shopDbService.getShopItems('shop-1');
      // Assert
      expect(result).toEqual([]);
    });
  });

  describe('saveShopItems 的 lastRefresh 参数', () => {
    it('传入 lastRefresh 时保存指定时间戳', async () => {
      // Arrange
      const fixedTimestamp = 1700000000000;
      // Act
      await shopDbService.saveShopItems('shop-1', [makeShopItem('a', 1, 1)], fixedTimestamp);
      const storage = await shopDbService.getShopItemsStorage('shop-1');
      // Assert
      expect(storage).not.toBeNull();
      expect(storage!.lastRefresh).toBe(fixedTimestamp);
    });

    it('不传 lastRefresh 时使用 Date.now()', async () => {
      // Arrange
      const before = Date.now();
      // Act
      await shopDbService.saveShopItems('shop-1', [makeShopItem('a', 1, 1)]);
      const after = Date.now();
      const storage = await shopDbService.getShopItemsStorage('shop-1');
      // Assert
      expect(storage).not.toBeNull();
      expect(storage!.lastRefresh).toBeGreaterThanOrEqual(before);
      expect(storage!.lastRefresh).toBeLessThanOrEqual(after);
    });
  });

  describe('getShopItemsStorage：完整存储记录', () => {
    it('返回完整存储记录（含 shopId / items / lastRefresh）', async () => {
      // Arrange
      const items = [makeShopItem('a', 10, 3)];
      await shopDbService.saveShopItems('shop-1', items, 1700000000000);
      // Act
      const result = await shopDbService.getShopItemsStorage('shop-1');
      // Assert
      expect(result).not.toBeNull();
      expect(result!.shopId).toBe('shop-1');
      expect(result!.items).toEqual(items);
      expect(result!.lastRefresh).toBe(1700000000000);
    });

    it('记录不存在时返回 null', async () => {
      // Arrange & Act
      const result = await shopDbService.getShopItemsStorage('non-existent');
      // Assert
      expect(result).toBeNull();
    });
  });

  describe('getAllShopItemsStorage：批量读取', () => {
    it('空表返回空数组', async () => {
      // Arrange & Act
      const result = await shopDbService.getAllShopItemsStorage();
      // Assert
      expect(result).toEqual([]);
    });

    it('多商店商品记录全部返回', async () => {
      // Arrange
      await shopDbService.saveShopItems('shop-a', [makeShopItem('a', 1, 1)], 1000);
      await shopDbService.saveShopItems('shop-b', [makeShopItem('b', 2, 2)], 2000);
      // Act
      const result = await shopDbService.getAllShopItemsStorage();
      // Assert
      expect(result).toHaveLength(2);
      const ids = result.map(s => s.shopId).sort();
      expect(ids).toEqual(['shop-a', 'shop-b']);
    });
  });

  describe('clearAllShopItems：清空商品表', () => {
    it('清空后 getAllShopItemsStorage 返回空数组，getShopItems 返回 null', async () => {
      // Arrange
      await shopDbService.saveShopItems('shop-a', [makeShopItem('a', 1, 1)]);
      await shopDbService.saveShopItems('shop-b', [makeShopItem('b', 2, 2)]);
      // Act
      await shopDbService.clearAllShopItems();
      // Assert
      expect(await shopDbService.getAllShopItemsStorage()).toEqual([]);
      expect(await shopDbService.getShopItems('shop-a')).toBeNull();
    });
  });

  describe('deleteShopItems：删除指定商店商品', () => {
    it('删除已存在商品后 getShopItems 返回 null', async () => {
      // Arrange
      await shopDbService.saveShopItems('shop-1', [makeShopItem('a', 1, 1)]);
      expect(await shopDbService.getShopItems('shop-1')).not.toBeNull();
      // Act
      await shopDbService.deleteShopItems('shop-1');
      // Assert
      expect(await shopDbService.getShopItems('shop-1')).toBeNull();
    });

    it('删除不影响其他商店', async () => {
      // Arrange
      await shopDbService.saveShopItems('shop-a', [makeShopItem('a', 1, 1)]);
      await shopDbService.saveShopItems('shop-b', [makeShopItem('b', 2, 2)]);
      // Act
      await shopDbService.deleteShopItems('shop-a');
      // Assert
      expect(await shopDbService.getShopItems('shop-a')).toBeNull();
      expect(await shopDbService.getShopItems('shop-b')).not.toBeNull();
      expect(await shopDbService.getAllShopItemsStorage()).toHaveLength(1);
    });

    it('删除不存在的商品不抛错', async () => {
      // Arrange & Act & Assert
      await expect(shopDbService.deleteShopItems('non-existent')).resolves.toBeUndefined();
    });
  });

  // -------------------- 回购表 runtime_shopSoldItems --------------------

  describe('saveSoldItems / getSoldItems：回购列表读写', () => {
    it('保存回购列表后可读回', async () => {
      // Arrange
      const soldItems = [
        makeSoldItem('sword', 50, 1),
        makeSoldItem('shield', 30, 2),
      ];
      // Act
      await shopDbService.saveSoldItems('shop-1', soldItems);
      const result = await shopDbService.getSoldItems('shop-1');
      // Assert
      expect(result).toEqual(soldItems);
    });

    it('回购列表不存在时 getSoldItems 返回空数组', async () => {
      // Arrange & Act
      const result = await shopDbService.getSoldItems('non-existent');
      // Assert
      expect(result).toEqual([]);
    });

    it('保存空数组可清空该商店回购列表', async () => {
      // Arrange
      await shopDbService.saveSoldItems('shop-1', [makeSoldItem('a', 10, 1)]);
      // Act
      await shopDbService.saveSoldItems('shop-1', []);
      const result = await shopDbService.getSoldItems('shop-1');
      // Assert
      expect(result).toEqual([]);
    });
  });

  describe('getAllSoldItems：批量读取', () => {
    it('空表返回空数组', async () => {
      // Arrange & Act
      const result = await shopDbService.getAllSoldItems();
      // Assert
      expect(result).toEqual([]);
    });

    it('多商店回购列表全部返回', async () => {
      // Arrange
      await shopDbService.saveSoldItems('shop-a', [makeSoldItem('a', 1, 1)]);
      await shopDbService.saveSoldItems('shop-b', [makeSoldItem('b', 2, 2)]);
      // Act
      const result = await shopDbService.getAllSoldItems();
      // Assert
      expect(result).toHaveLength(2);
      const ids = result.map(s => s.shopId).sort();
      expect(ids).toEqual(['shop-a', 'shop-b']);
    });
  });

  describe('clearAllSoldItems：清空回购表', () => {
    it('清空后 getSoldItems 返回空数组', async () => {
      // Arrange
      await shopDbService.saveSoldItems('shop-a', [makeSoldItem('a', 1, 1)]);
      await shopDbService.saveSoldItems('shop-b', [makeSoldItem('b', 2, 2)]);
      // Act
      await shopDbService.clearAllSoldItems();
      // Assert
      expect(await shopDbService.getSoldItems('shop-a')).toEqual([]);
      expect(await shopDbService.getSoldItems('shop-b')).toEqual([]);
      expect(await shopDbService.getAllSoldItems()).toEqual([]);
    });
  });

  // -------------------- P16-001：运行时表多角色隔离（复合主键 [characterId+shopId]） --------------------

  describe('P16-001：runtime_shopItemsByChar 多角色隔离', () => {
    it('同一商店被 B 角色重新生成不再整行覆盖 A 角色的商品数据', async () => {
      // Arrange：A 角色先建商品并扣减库存，B 角色随后打开同一商店
      const itemsA = [makeShopItem('potion', 10, 1)];
      await shopDbService.saveShopItems('shop-1', itemsA, 1000, 'charA');
      const itemsB = [makeShopItem('potion', 10, 5), makeShopItem('elixir', 99, 3)];
      await shopDbService.saveShopItems('shop-1', itemsB, 2000, 'charB');

      // Act & Assert：A 的行仍在且内容未被 B 覆盖（原缺陷：整行 put 导致 A 数据销毁）
      expect(await shopDbService.getShopItems('shop-1', 'charA')).toEqual(itemsA);
      // 注：必须写成 `(await f())?.x`。`await f()?.x` 会解析为 `await (f()?.x)`，
      // 在 Promise 上取属性恒为 undefined。
      expect((await shopDbService.getShopItemsStorage('shop-1', 'charA'))?.lastRefresh).toBe(1000);
      expect(await shopDbService.getShopItems('shop-1', 'charB')).toEqual(itemsB);
      expect((await shopDbService.getShopItemsStorage('shop-1', 'charB'))?.lastRefresh).toBe(2000);
      // 两角色各占一行，互不覆盖
      expect(await db.runtime_shopItemsByChar.toArray()).toHaveLength(2);
    });

    it('A 角色写入的商品行，B 角色与未指定角色（公共键）均读不到', async () => {
      // Arrange：以角色 A 身份写入商品
      const items = [makeShopItem('potion', 10, 5)];
      await shopDbService.saveShopItems('shop-1', items, 1000, 'charA');

      // Act & Assert：B 角色读取视为不存在
      expect(await shopDbService.getShopItems('shop-1', 'charB')).toBeNull();
      expect(await shopDbService.getShopItemsStorage('shop-1', 'charB')).toBeNull();
      // 未指定角色读公共键行，A 的私有行对其不可见
      expect(await shopDbService.getShopItems('shop-1')).toBeNull();
      // A 角色可读取
      expect(await shopDbService.getShopItems('shop-1', 'charA')).toEqual(items);
    });

    it('自有行缺失时回落无归属公共行（存量兼容），且写入按角色另存副本', async () => {
      // Arrange：直接写入无归属（characterId=''）的旧格式行，模拟 P15-513 之前存量数据
      const legacyItems = [makeShopItem('old_sword', 80, 1)];
      await db.runtime_shopItemsByChar.put({ characterId: '', shopId: 'shop-legacy', items: legacyItems, lastRefresh: 500 });

      // Act & Assert：任意角色查询均可见（迁移兼容）
      expect(await shopDbService.getShopItems('shop-legacy', 'charA')).toEqual(legacyItems);
      expect(await shopDbService.getShopItems('shop-legacy', 'charB')).toEqual(legacyItems);

      // Act：A 角色基于公共行改价后写回自己的行
      await shopDbService.saveShopItems('shop-legacy', [makeShopItem('old_sword', 60, 1)], 600, 'charA');

      // Assert：公共行原样保留，B 角色仍读公共行（copy-on-write，不互相覆盖）
      expect(await shopDbService.getShopItems('shop-legacy', 'charA')).toEqual([makeShopItem('old_sword', 60, 1)]);
      expect(await shopDbService.getShopItems('shop-legacy', 'charB')).toEqual(legacyItems);
    });

    it('getAllShopItemsStorage 按角色过滤：仅返回本角色与公共旧行', async () => {
      // Arrange：A 行 / B 行 / 无归属旧行 各一
      await shopDbService.saveShopItems('shop-a', [makeShopItem('a', 1, 1)], 1000, 'charA');
      await shopDbService.saveShopItems('shop-b', [makeShopItem('b', 1, 1)], 2000, 'charB');
      await db.runtime_shopItemsByChar.put({ characterId: '', shopId: 'shop-legacy', items: [], lastRefresh: 1 });

      // Act
      const forA = await shopDbService.getAllShopItemsStorage('charA');
      const all = await shopDbService.getAllShopItemsStorage();

      // Assert：charA 只见自己的行 + 公共旧行；不传角色时全部返回
      expect(forA.map(s => s.shopId).sort()).toEqual(['shop-a', 'shop-legacy']);
      expect(all).toHaveLength(3);
    });
  });

  describe('P16-001：runtime_shopSoldItemsByChar 多角色隔离', () => {
    it('A 角色的回购物品不会被 B 角色开店覆盖销毁', async () => {
      // Arrange：A 出售物品形成回购记录（背包已扣，该记录是唯一副本）
      const soldA = [makeSoldItem('sword', 50, 1)];
      await shopDbService.saveSoldItems('shop-1', soldA, 'charA');

      // Act：B 角色在同一商店出售别的物品
      await shopDbService.saveSoldItems('shop-1', [makeSoldItem('staff', 30, 2)], 'charB');

      // Assert：A 的回购副本仍在
      expect(await shopDbService.getSoldItems('shop-1', 'charA')).toEqual(soldA);
      expect(await shopDbService.getSoldItems('shop-1', 'charB')).toEqual([makeSoldItem('staff', 30, 2)]);
    });

    it('A 角色写入的回购行，B 角色与未指定角色（公共键）均读不到', async () => {
      // Arrange
      const soldItems = [makeSoldItem('sword', 50, 1)];
      await shopDbService.saveSoldItems('shop-1', soldItems, 'charA');

      // Act & Assert：B 角色与未指定角色读取为空数组，A 角色可读取
      expect(await shopDbService.getSoldItems('shop-1', 'charB')).toEqual([]);
      expect(await shopDbService.getSoldItems('shop-1')).toEqual([]);
      expect(await shopDbService.getSoldItems('shop-1', 'charA')).toEqual(soldItems);
    });

    it('旧行无 characterId 视为公共可读；getAllSoldItems 按角色过滤', async () => {
      // Arrange：A 行 / B 行 / 无归属旧行
      await shopDbService.saveSoldItems('shop-a', [makeSoldItem('a', 1, 1)], 'charA');
      await shopDbService.saveSoldItems('shop-b', [makeSoldItem('b', 1, 1)], 'charB');
      await db.runtime_shopSoldItemsByChar.put({ characterId: '', shopId: 'shop-legacy', soldItems: [makeSoldItem('old', 1, 1)] });

      // Act
      const forA = await shopDbService.getAllSoldItems('charA');
      const legacyDirect = await shopDbService.getSoldItems('shop-legacy', 'charB');

      // Assert：charA 仅见本角色行 + 公共旧行；旧行对任意角色直接可读
      expect(forA.map(s => s.shopId).sort()).toEqual(['shop-a', 'shop-legacy']);
      expect(legacyDirect).toEqual([makeSoldItem('old', 1, 1)]);
    });
  });

  // -------------------- P19-023：角色删除级联清理两张按角色复合键表 --------------------

  describe('P19-023：deleteCharacterShopData 按角色清理两张运行时表', () => {
    it('删除本角色的商品快照与回购清单，不动他角色行', async () => {
      await shopDbService.saveShopItems('shop-1', [makeShopItem('a', 10, 1)], 100, 'charA');
      await shopDbService.saveSoldItems('shop-1', [makeSoldItem('a', 5, 1)], 'charA');
      await shopDbService.saveShopItems('shop-1', [makeShopItem('b', 20, 2)], 200, 'charB');
      await shopDbService.saveSoldItems('shop-1', [makeSoldItem('b', 8, 1)], 'charB');

      await shopDbService.deleteCharacterShopData('charA');

      // 行本身被删除（store 读取会回退公共行，故直接查表确认无孤儿残留）
      expect(await db.runtime_shopItemsByChar.get(['charA', 'shop-1'])).toBeUndefined();
      expect(await db.runtime_shopSoldItemsByChar.get(['charA', 'shop-1'])).toBeUndefined();
      expect(await db.runtime_shopItemsByChar.get(['charB', 'shop-1'])).toBeDefined();
      expect(await db.runtime_shopSoldItemsByChar.get(['charB', 'shop-1'])).toBeDefined();
    });

    it('无归属公共行（存量数据）不被误删', async () => {
      await db.runtime_shopItemsByChar.put({ characterId: '', shopId: 'shop-legacy', items: [], lastRefresh: 1 });
      await db.runtime_shopSoldItemsByChar.put({ characterId: '', shopId: 'shop-legacy', soldItems: [] });

      await shopDbService.deleteCharacterShopData('charA');

      expect(await db.runtime_shopItemsByChar.get(['', 'shop-legacy'])).toBeDefined();
      expect(await db.runtime_shopSoldItemsByChar.get(['', 'shop-legacy'])).toBeDefined();
    });
  });

  // P3-116：saveCurrentShopId / getCurrentShopId 已迁移到 GameStore，本模块不再持有这两个方法
  // 相关测试用例已删除（GameState 读写测试见 test/game/store.test.ts）
});
