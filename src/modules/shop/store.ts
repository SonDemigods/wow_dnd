/**
 * @fileoverview 商店模块状态管理（Pinia Store）
 * @description Store 是商店数据的唯一持有者，所有响应式状态在此集中管理。
 *              Action 负责编排完整业务流程：
 *              Service 纯函数 → Store 状态更新 → DB 持久化 → 事件总线通知。
 *
 * **核心设计决策**：
 * - **回购列表**：用 `ref<Map>` 而非 `reactive`，通过 `_replaceSoldItems` 辅助函数整体替换
 *   触发响应式（ARCH-14 修复），避免 Map 内部变更不被追踪的问题。
 *   BIZ-16：`soldItems` 持久化到 IndexedDB `runtime_shopSoldItems` 表，`init` 时恢复。
 * - **商品刷新**：配置加载与商品生成分离——`loadShopConfigs` 只加载商店元数据，
 *   `loadOrGenerateItems` 按需加载/生成商品，避免一次性加载所有数据。
 *   BIZ-20：`lastRefresh` 随 `runtime_shopItems` 表持久化，`init`/`loadOrGenerateItems` 时恢复，
 *   避免页面刷新后刷新检查被跳过。
 * - **购买次数限制**：BIZ-21 — 生成商品可选携带 `maxPurchaseCount`，`buyItem` 累计 `purchasedCount`
 *   并在达到上限时阻止购买（toast 提示），`purchasedCount` 随商品列表持久化。
 * - **种子数据回退**：DB 中无配置时自动从硬编码 {@link SHOPS} 播种并写回，确保首次运行不报错。
 * - **页面恢复**：关闭/刷新页面时通过 `saveCurrentShopId` 持久化当前商店ID，
 *   下次 `init` 时自动恢复。
 *
 * **事件通知**（通过 {@link eventBus}）：
 * - `SHOP_OPENED`      — 打开商店时触发
 * - `SHOP_CLOSED`      — 关闭商店时触发
 * - `SHOP_TRANSACTION` — 买卖操作完成时触发（携带交易详情）
 */

import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { ShopConfig, ShopItem, SoldItemEntry } from './types';
import { shopDbService } from './db';
import { eventBus, GameEvents } from '@/modules/bus';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
import { useCharacterStore } from '@/modules/character';
import { useInventoryStore } from '@/modules/inventory';
import { generateShopItems, canAffordItem, computeSellPrice, shopBuysCategory } from './service';
import { defaultRng } from '@/utils/rng';
// P17-018 修复：Store 层不再静态引用 composables/useToast（会与 composables → shop
// 方向构成目录级值导入互指环），改用类型导入 + 回调注入（ARCH-2 模式，
// 由 GameBootstrap 装配层注入，未注入时静默跳过，不影响业务流程）
import type { ToastOptions } from '@/composables/useToast';
import { SHOPS } from '@/data/config_shops';
import { SHOP_SOLD_ITEMS_MAX_ENTRIES, SHOP_SOLD_ITEM_MAX_QUANTITY } from '@/config/inventory';
import { errorHandler } from '@/services';
import { errorReporter } from '@/utils/errorReport';
import { useGameStore } from '@/modules/game';
import { hasCapability } from '@/modules/item';
import {
  computeEnchantedSellPrice,
  soldEntryKey,
} from '@/modules/enchant';
import type { EnchantInstance } from '@/modules/enchant';

/**
 * 回购行键（C3）
 *
 * 基础键 = itemId + 附魔指纹；带实例 ID 时再追加，保证两件同名同附魔但实例不同的
 * 装备不会被合并成一行（否则回购会把同一 instanceId 复制成两件）。
 */
function soldRowKey(entry: {
  itemId: string;
  instanceId?: string;
  enchant?: EnchantInstance | null;
}): string {
  // 未附魔且无实例：沿用历史的 itemId 键，保证老存档/老测试语义不变
  if (!hasInstanceIdentity(entry)) return entry.itemId;
  const base = soldEntryKey(entry.itemId, entry.enchant);
  return entry.instanceId ? `${base}#${entry.instanceId}` : base;
}

/** 判断条目是否带实例身份（C3，装备出售走槽位路径） */
function hasInstanceIdentity(entry: { instanceId?: string; enchant?: EnchantInstance | null }): boolean {
  return Boolean(entry.instanceId || entry.enchant);
}

/** Store 层 toast 回调（P17-018：由 GameBootstrap 装配层注入） */
let storeToast: ((options: ToastOptions) => void) | null = null;

/** 注入 Store 层 toast 回调（GameBootstrap 初始化时调用，传 null 清除） */
export function setShopStoreToast(show: ((options: ToastOptions) => void) | null): void {
  storeToast = show;
}

/** Store 内统一的提示出口（未注入回调时静默跳过） */
function showToast(options: ToastOptions): void {
  storeToast?.(options);
}

/**
 * 商店 Pinia Store
 *
 * 使用 Setup Store 语法（组合式 API），所有状态和方法定义在同一函数作用域内，
 * 通过 return 选择性地暴露给外部。
 */
export const useShopStore = defineStore('shop', () => {
  // ==================== 响应式状态 ====================

  /** 全部商店配置列表（从 DB 加载，空则用种子数据播种） */
  const shops = ref<ShopConfig[]>([]);

  // P3-116 修复：currentShopId 收敛到 GameStore，shopStore 通过只读 computed 代理访问。
  // 所有修改必须通过 gameStore.setCurrentShopId() 完成（触发持久化），
  // 不能直接赋值 currentShopId.value（只读 computed 会触发 Vue 警告且不生效）。
  const gameStore = useGameStore();
  /** 当前打开的商店ID，null 表示未打开任何商店 */
  const currentShopId = computed<string | null>(() => gameStore.currentShopId);

  /** 当前商店的商品列表（生成商品 + 回购物品合并后） */
  const currentItems = ref<ShopItem[]>([]);

  /** 初始化加载标志，防止重复 init（供 UI 展示加载态） */
  const isLoading = ref(false);

  /**
   * P14-607 修复：init 的 in-flight Promise
   *
   * 原实现仅用 isLoading 标志守卫，第二个并发调用者会立即返回，
   * 此时商店配置尚未加载完成（拿到空 shops）。改为缓存进行中的 Promise，
   * 后续调用者直接等待首个加载完成（与 audio/service.ts P14-702 的
   * ensureReverbReady in-flight 去重写法一致）。
   */
  let initPromise: Promise<void> | null = null;

  // ==================== 内部状态（仅 ref 层面响应式） ====================

  /**
   * 玩家出售给商店的物品（回购跟踪）
   *
   * 结构：`shopId → itemId → SoldItemEntry` 二级 Map。
   *
   * ARCH-14 修复：Vue 3 的 `ref<Map>` 对 Map 的 `.set()` / `.delete()` 不触发深层响应式，
   * 因此修改后必须创建新 Map 实例整体替换。`_replaceSoldItems` 辅助函数封装该模式，
   * 在副本上执行修改后整体赋值，避免遗漏。
   * BIZ-16：修改后通过 {@link shopDbService.saveSoldItems} 持久化到 IndexedDB。
   */
  const soldItems = ref<Map<string, Map<string, SoldItemEntry>>>(new Map());

  /**
   * 各商店上次商品生成时间戳
   *
   * 用于判断打开商店时是否需要重新生成商品（超过 refreshInterval 则刷新）。
   * BIZ-20：持久化到 IndexedDB（随 runtime_shopItems 表的 lastRefresh 字段），
   * init 时从 DB 恢复，避免页面刷新后刷新检查被跳过。
   */
  const lastRefresh = ref<Map<string, number>>(new Map());

  /**
   * 整体替换 soldItems 触发响应式更新（ARCH-14 修复）
   *
   * Vue 3 的 `ref<Map>` 对 Map 的 `.set()` / `.delete()` 不触发深层响应式，
   * 因此修改前先深拷贝二级 Map，在副本上执行修改，再整体赋值给 `soldItems.value`。
   *
   * P15-523：条目对象同样逐条浅拷贝（`{ ...entry }`）。原实现只重建两层 Map，
   * `SoldItemEntry` 对象仍被新旧快照共享，购买/回滚靠"同一对象二次加减自抵消"
   * 侥幸成立，一旦有人改成非对偶更新就会污染上一个快照。
   *
   * @param mutator - 在副本上执行的修改函数
   */
  function _replaceSoldItems(mutator: (map: Map<string, Map<string, SoldItemEntry>>) => void): void {
    // 深拷贝二级 Map 及条目对象，避免修改原引用（含跨快照共享的条目）
    const newMap = new Map<string, Map<string, SoldItemEntry>>();
    for (const [shopId, innerMap] of soldItems.value) {
      const innerCopy = new Map<string, SoldItemEntry>();
      for (const [itemId, entry] of innerMap) {
        innerCopy.set(itemId, { ...entry });
      }
      newMap.set(shopId, innerCopy);
    }
    mutator(newMap);
    soldItems.value = newMap;
  }

  /**
   * 整体替换 lastRefresh 触发响应式更新（P11-308 修复）
   *
   * 与 _replaceSoldItems 同理：Vue 3 的 `ref<Map>` 对 Map 的 `.set()` 不触发深层响应式，
   * 因此创建新 Map 实例，在副本上修改后整体赋值。
   *
   * @param mutator - 在副本上执行的修改函数
   */
  function _replaceLastRefresh(mutator: (map: Map<string, number>) => void): void {
    const newMap = new Map(lastRefresh.value);
    mutator(newMap);
    lastRefresh.value = newMap;
  }

  // ==================== 计算属性 ====================

  /** 当前商店配置对象的快捷访问，未打开商店时返回 null */
  const currentShopConfig = computed<ShopConfig | null>(() => {
    if (!currentShopId.value) return null;
    return shops.value.find(shop => shop.id === currentShopId.value) || null;
  });

  // ==================== 内部工具函数 ====================

  /**
   * 当前角色 ID（P15-513：运行时表多角色读写隔离）
   *
   * runtime_shopItems / runtime_shopSoldItems 的读写均携带该归属角色，
   * 避免多角色串用库存扣减、限购计数与回购列表。
   * 未选择角色（启动早期等场景）返回 undefined，此时读写不做角色过滤。
   */
  function _currentCharacterId(): string | undefined {
    return useCharacterStore().getCharacterId() || undefined;
  }

  /**
   * 合并生成商品与回购物品为统一展示列表
   *
   * 合并规则：
   * 1. 回购物品排在最前面
   * 2. 生成商品中排除已在回购列表的物品（避免重复）
   * 3. 过滤掉库存为 0 的商品
   *
   * @param generatedItems - DB 中的生成商品列表
   * @returns 合并后的商品列表（回购物品在前，生成商品在后）
   */
  function mergeItems(generatedItems: ShopItem[]): ShopItem[] {
    // P3-103 修复：使用显式守卫替代非空断言，避免 currentShopId 为 null 时意外通过
    const shopId = currentShopId.value;
    if (!shopId) return [...generatedItems];
    const soldMap = soldItems.value.get(shopId);
    const sold: ShopItem[] = soldMap
      ? Array.from(soldMap.entries()).map(([soldKey, e]) => ({
          itemId: e.itemId,
          price: e.price,
          quantity: e.quantity,
          // C3：回购行按 itemId + 附魔指纹 + 实例分行（REQ-011-4）
          soldKey,
          enchant: e.enchant ?? null,
          instanceId: e.instanceId,
        }))
      : [];

    const soldIds = new Set(sold.map(s => s.itemId));
    const filtered = generatedItems.filter(i => !soldIds.has(i.itemId) && i.quantity > 0);

    return [...sold, ...filtered];
  }

  // ==================== 数据加载 ====================

  /**
   * 加载商店配置（DB → 状态）
   *
   * DB 有数据时直接使用；DB 为空（首次运行或数据损坏）时回退到硬编码种子数据
   * 并异步写回 DB，保证后续启动从 DB 读取。
   */
  async function loadShopConfigs(): Promise<void> {
    const configs = await shopDbService.getAllShopConfigs();
    if (configs.length > 0) {
      shops.value = configs;
    } else {
      // DB 中无商店配置（数据损坏或首次运行），回退到硬编码数据
      console.warn('[ShopStore] 数据库中无商店配置，使用硬编码种子数据');
      shops.value = [...SHOPS];
      // 回写到 DB，修复数据
      for (const shop of SHOPS) {
        shopDbService.saveShopConfig(shop).catch(err => {
          console.error('[ShopStore] 种子商店配置写入失败:', err);
        });
      }
    }
  }

  /**
   * 按需加载或生成商店商品
   *
   * 优先从 DB 恢复已保存的商品；DB 为空时调用 regenerateItems 重新生成。
   * 此设计避免在 init 阶段一次性为所有商店生成商品，改为按需懒加载。
   *
   * BIZ-20：从 DB 加载商品时同步恢复 `lastRefresh` 时间戳，避免页面刷新后
   * 刷新检查被跳过（玩家通过刷新页面重置商店刷新计时器的漏洞）。
   *
   * P18-005 修复：区分「DB 无记录」与「记录存在但 items 已被买空」。
   * 原实现以 `items.length > 0` 作为复用条件，玩家买空整店后存下空数组，
   * 下次进店即被判为「无记录」而直接全量重生成 —— 既绕过 BIZ-20 刷新周期，
   * 又把 `purchasedCount` 归零绕过 BIZ-21 限购。现改为：只要记录存在就复用
   * （即便为空），刷新与限购计数统一由 `loadItemsByRefreshCycle` 按周期收口。
   *
   * @param shopId - 商店ID
   * @returns 商品列表
   */
  async function loadOrGenerateItems(shopId: string): Promise<ShopItem[]> {
    // 读取完整 storage（包含 lastRefresh 元数据）
    const storage = await shopDbService.getShopItemsStorage(shopId, _currentCharacterId());
    if (storage) {
      // BIZ-20: 恢复 lastRefresh 到内存 Map（与 init 中的恢复幂等，确保最新）
      // P11-308 修复：通过 _replaceLastRefresh 触发 Vue 响应式
      if (typeof storage.lastRefresh === 'number') {
        _replaceLastRefresh(newMap => newMap.set(shopId, storage.lastRefresh));
      }
      // P18-005：记录存在即复用，空数组代表「已被买空」而非「从未生成」
      return storage.items ?? [];
    }

    // 仅当 DB 确无该商店记录时才首次生成
    return await regenerateItems(shopId);
  }

  /**
   * 强制重新生成商店商品并持久化
   *
   * 调用 {@link generateShopItems} 生成新商品列表，写入 DB 并更新内存中的刷新时间戳。
   *
   * BIZ-20：内存与 DB 中的 `lastRefresh` 使用同一时间戳，避免不一致导致刷新计时器错乱。
   *
   * @param shopId - 商店ID
   * @returns 生成的商品列表（商店不存在时返回空数组）
   */
  async function regenerateItems(shopId: string): Promise<ShopItem[]> {
    const config = shops.value.find(s => s.id === shopId);
    if (!config) return [];

    const inventoryStore = useInventoryStore();
    const allTemplates = inventoryStore.getAllItems();
    // P18-019 修复：把角色等级传给商品生成，装备商品按可穿戴等级过滤，
    // 避免把玩家当前等级穿不上（且永远买回来用不了）的高级装备摆上货架
    const characterLevel = useCharacterStore().level;
    const items = generateShopItems(config, allTemplates, defaultRng, characterLevel);

    // BIZ-20: 统一内存与 DB 中的 lastRefresh 时间戳
    // P11-308 修复：通过 _replaceLastRefresh 触发 Vue 响应式
    const now = Date.now();
    _replaceLastRefresh(newMap => newMap.set(shopId, now));
    // P15-513：写入归属角色，使商品记录（含库存/限购计数）按角色隔离
    await shopDbService.saveShopItems(shopId, items, now, _currentCharacterId());

    return items;
  }

  /**
   * P15-502：按刷新周期加载商品（进入商店/手动刷新的统一入口）
   *
   * 未到刷新周期时**只从 DB 读取现有商品**，不重新生成 —— 原实现在每次进店都
   * `regenerateItems`，把 `purchasedCount` 归零（绕过 BIZ-21 限购）并重置
   * `lastRefresh`（商品全换、刷新计时器被无限重置）。
   * 仅当距 `lastRefresh` 超过 `ShopConfig.refreshInterval` 才重新生成。
   *
   * @param shopId - 商店ID
   * @returns 商品列表（未超周期为 DB 中的现有商品）
   */
  async function loadItemsByRefreshCycle(shopId: string): Promise<ShopItem[]> {
    const items = await loadOrGenerateItems(shopId);

    const config = shops.value.find(s => s.id === shopId);
    const lastTime = lastRefresh.value.get(shopId);
    if (!config || config.refreshInterval <= 0 || typeof lastTime !== 'number') {
      return items;
    }
    if (Date.now() - lastTime >= config.refreshInterval) {
      return await regenerateItems(shopId);
    }
    return items;
  }

  // ==================== Action：初始化 ====================

  /**
   * 初始化商店模块
   *
   * 调用时机：应用启动时由 bootstrap 调用。
   * 流程：加载商店配置 → 恢复上次会话打开的商店ID（如有）→ 恢复回购列表与刷新时间戳。
   * 注意：此处只恢复商店ID与运行时状态，商品数据在 openShop 时才按需加载。
   *
   * BIZ-16：从 IndexedDB 恢复回购列表（soldItems），避免页面刷新后回购列表清空。
   * BIZ-20：从 IndexedDB 恢复各商店 lastRefresh 时间戳，避免刷新检查被跳过。
   */
  async function init(): Promise<void> {
    // P14-607 修复：复用进行中的加载 Promise —— 并发 init 的第二个调用者
    // 等待首个加载完成后才 resolve，而非旧实现"isLoading 为 true 时立即返回"
    // 导致拿到尚未加载完成的空 shops（与 audio/service.ts P14-702 去重口径一致）
    if (initPromise) return initPromise;
    initPromise = doInit();
    return initPromise;
  }

  /** init 的实际加载逻辑（由 init 通过 in-flight Promise 去重调用） */
  async function doInit(): Promise<void> {
    isLoading.value = true;

    try {
      await loadShopConfigs();

      // P3-116 修复：currentShopId 已由 GameStore 持有（App.vue 初始化时从 DB 恢复）
      // 此处仅需验证 savedShopId 是否在当前商店配置中有效，无效则清空
      const savedShopId = gameStore.getCurrentShopId();
      if (savedShopId && !shops.value.some(s => s.id === savedShopId)) {
        // 商店配置中不存在该 ID（数据损坏或版本变更），清空 currentShopId
        await gameStore.setCurrentShopId(null);
      }

      // BIZ-16: 恢复回购列表（持久化数据 → 内存 Map）
      // P15-513：按当前角色过滤，不加载其他角色的私有数据（旧公共数据仍可见）
      // P19-008 修复：由「以旧 Map 为基底增量 set」改为**整体替换**。原实现从不删除他角色键，
      // 而 shopStore 不在装配层的 initialize / dispose 清单内（init 由 ShopPopup 挂载时触发），
      // 角色 B 打开与 A 相同的 shopId 时会看到 A 出售的物品并按 A 的卖价买回（跨角色复制物品）。
      // 现每次 init 从空 Map 重建，只装本次查询命中的行（未选角色时查询不做角色过滤，行为同旧）。
      const allSoldItems = await shopDbService.getAllSoldItems(_currentCharacterId());
      const nextSoldItems = new Map<string, Map<string, SoldItemEntry>>();
      for (const record of allSoldItems) {
        const innerMap = new Map<string, SoldItemEntry>();
        for (const entry of record.soldItems) {
          // C3：按 itemId + 附魔指纹 + 实例重建行键，避免同名不同附魔被折叠
          innerMap.set(soldRowKey(entry), { ...entry });
        }
        nextSoldItems.set(record.shopId, innerMap);
      }
      soldItems.value = nextSoldItems;

      // BIZ-20: 恢复各商店上次刷新时间戳，避免页面刷新后刷新检查被跳过
      // P11-308 修复：赋新 Map 实例触发 Vue 响应式
      // P15-513：按当前角色过滤，不恢复其他角色的刷新计时器
      // P19-008 修复：同上新增，改整体替换；否则 B 继承 A 的刷新计时，
      // 下一次 saveSoldItems 会把污染固化进 B 的行
      const allStorages = await shopDbService.getAllShopItemsStorage(_currentCharacterId());
      const nextLastRefresh = new Map<string, number>();
      for (const storage of allStorages) {
        if (typeof storage.lastRefresh === 'number') {
          nextLastRefresh.set(storage.shopId, storage.lastRefresh);
        }
      }
      lastRefresh.value = nextLastRefresh;
    } catch (err) {
      console.error('[ShopStore] 初始化失败:', err);
      errorHandler.report(err, '加载商店失败');
    } finally {
      isLoading.value = false;
      // P14-607 修复：加载结束后清除 in-flight Promise，允许后续 init 重新加载
      initPromise = null;
    }
  }

  // ==================== Action：打开商店 ====================

  /**
   * 打开指定商店
   *
   * 完整流程：
   * 1. 校验 shopId 有效性
   * 2. 切换商店时清空旧商品列表
   * 3. 确保配置已加载（首次调用时触发 loadShopConfigs）
   * 4. 加载/生成商品，按需自动刷新
   * 5. 持久化当前商店ID（供页面恢复）
   * 6. 更新 Store 状态
   * 7. emit SHOP_OPENED 通知 UI
   *
   * @param shopId - 商店ID
   */
  async function openShop(shopId: string): Promise<void> {
    if (!shopId) {
      console.warn('[ShopStore] openShop 收到空 shopId，已忽略');
      return;
    }

    // 切换商店时清空旧数据
    if (currentShopId.value !== shopId) {
      currentItems.value = [];
    }

    try {
      // 确保配置已加载
      if (shops.value.length === 0) {
        await loadShopConfigs();
      }

      const config = shops.value.find(s => s.id === shopId);
      if (!config) {
        console.warn(`[ShopStore] 商店 "${shopId}" 不存在`);
        return;
      }

      // P15-502：进店只加载商品，未到刷新周期不重新生成（保留库存扣减与限购计数）
      const generatedItems = await loadItemsByRefreshCycle(shopId);

      // P3-116 修复：通过 GameStore 设置并持久化 currentShopId（只读 computed 自动反映）
      await gameStore.setCurrentShopId(shopId);

      // 更新 Store 状态
      currentItems.value = mergeItems(generatedItems);

      // 通知 UI（音效等）
      const characterStore = useCharacterStore();
      const characterId = characterStore.getCharacterId();
      eventBus.emit(GameEvents.SHOP_OPENED, { shopId, characterId: characterId || undefined });
    } catch (err) {
      console.error('[ShopStore] 打开商店失败:', err);
      errorHandler.report(err, '加载商店失败');
    }
  }

  // ==================== Action：购买物品 ====================

  /**
   * 从当前商店购买物品
   *
   * 完整交易流程：
   * 1. 校验商店状态、物品库存
   * 2. BIZ-21：校验购买次数上限（仅生成商品，回购物品不限制）
   * 3. 检查金币 → 扣除金币（spendGold）
   * 4. 添加物品到背包（addItem）→ 失败则返还金币
   * 5. 更新商店库存（回购列表或生成商品）
   * 6. 刷新当前商品列表
   * 7. emit SHOP_TRANSACTION 通知 UI
   * 8. 写入冒险日志
   *
   * 购买有两种路径：
   * - **回购路径**：物品在 soldItems Map 中，直接扣减回购数量（BIZ-16：同步持久化）
   * - **生成商品路径**：物品来自系统生成，从 DB 商品列表中扣减（BIZ-21：累计 purchasedCount）
   *
   * @param itemId   - 物品ID
   * @param quantity - 购买数量，默认 1
   * @returns 是否购买成功
   */
  async function buyItem(itemId: string, quantity: number = 1, soldKey?: string): Promise<boolean> {
    if (!currentShopId.value || quantity <= 0) return false;

    const shopId = currentShopId.value;

    // 查找商品（C3：回购行必须按行键定位，同 itemId 可能有多条附魔状态）
    const shopItem = soldKey
      ? currentItems.value.find(item => item.soldKey === soldKey)
      : currentItems.value.find(item => item.itemId === itemId);
    if (!shopItem) return false;

    // P14-601 修复：库存校验移到限购校验之后，允许限购部分购买
    // 先执行限购校验（可能调低 quantity），再校验库存是否足够

    // 判断是否为回购物品（回购物品不限制购买次数，其可购买次数由 quantity 自然限制）
    const soldMap = soldItems.value.get(shopId);
    // C3：优先用传入行键；未传时按 itemId 找第一条回购行（兼容旧 UI）
    const resolvedSoldKey = shopItem.soldKey
      ?? soldKey
      ?? (soldMap
        ? Array.from(soldMap.entries()).find(([, entry]) => entry.itemId === itemId)?.[0]
        : undefined);
    const isBuyback = resolvedSoldKey !== undefined && (soldMap?.has(resolvedSoldKey) ?? false);
    const buybackEntry = resolvedSoldKey ? soldMap?.get(resolvedSoldKey) : undefined;
    // 带实例的回购行一次只能买 1 件（否则会把同一 instanceId 复制成多件）
    if (isBuyback && buybackEntry && hasInstanceIdentity(buybackEntry)) {
      quantity = 1;
    }

    // BIZ-21: 校验购买次数上限（仅对生成商品，回购物品不限制）
    if (!isBuyback && shopItem.maxPurchaseCount !== undefined) {
      const currentPurchased = shopItem.purchasedCount ?? 0;
      if (currentPurchased + quantity > shopItem.maxPurchaseCount) {
        const remaining = Math.max(0, shopItem.maxPurchaseCount - currentPurchased);
        if (remaining > 0) {
          // P6-055 修复：有剩余额度时按剩余数量部分购买
          showToast({
            message: `该商品限购 ${shopItem.maxPurchaseCount} 次，本次仅可购买 ${remaining} 件`,
            type: 'warning',
            duration: 2500
          });
          quantity = remaining;
        } else {
          showToast({
            message: `该商品已达购买上限（${shopItem.maxPurchaseCount} 次）`,
            type: 'warning',
            duration: 2500
          });
          return false;
        }
      }
    }

    // P14-601 修复：限购校验后再校验库存
    if (shopItem.quantity < quantity) return false;

    // P9-049 修复：校验商品价格为正数，价格为 0 或负数时拒绝购买
    if (shopItem.price <= 0) return false;

    let totalPrice = shopItem.price * quantity;

    // 1. 检查并扣除金币
    const characterStore = useCharacterStore();
    const character = characterStore.getCharacterData();
    if (!character || !canAffordItem(character, totalPrice)) return false;

    const spent = await characterStore.spendGold(totalPrice);
    if (!spent) return false;

    // 2. 添加物品到背包（C3：回购带实例/附魔时按原实例还原）
    const inventoryStore = useInventoryStore();
    const instance = isBuyback && buybackEntry && hasInstanceIdentity(buybackEntry)
      ? {
          instanceId: buybackEntry.instanceId ?? '',
          enchant: buybackEntry.enchant ?? null,
        }
      : undefined;
    const added = instance
      ? inventoryStore.addItem(itemId, quantity, { instance })
      : inventoryStore.addItem(itemId, quantity);
    if (added < quantity) {
      // P2-1：背包空间不足，按未添加比例返还金币（避免部分成功时白嫖）
      const unitPrice = shopItem.price;
      const refundAmount = unitPrice * (quantity - added);
      if (refundAmount > 0) {
        await characterStore.gainGold(refundAmount);
      }
      if (added === 0) {
        return false;
      }
      // 部分成功：继续后续流程，商店库存/日志按实际购买量 added 处理
      showToast({
        message: `背包空间不足，仅成功购买 ${added} 件`,
        type: 'warning',
        duration: 2500
      });
      quantity = added;
      totalPrice = shopItem.price * added;
    }

    // 3. 更新商店库存（ARCH-14：通过 _replaceSoldItems 整体替换触发响应式）
    // P2-54 修复：将扣金币、加背包、减库存视为事务，第 3 步失败时回滚前两步
    let generated: ShopItem[] | null = null;

    try {
      if (isBuyback && soldMap && resolvedSoldKey) {
        // 从回购列表中扣减（C3：按行键，不能用 itemId 折叠多附魔行）
        _replaceSoldItems(newMap => {
          const innerMap = newMap.get(shopId);
          if (!innerMap) return;
          const entry = innerMap.get(resolvedSoldKey);
          if (!entry) return;
          entry.quantity -= quantity;
          if (entry.quantity <= 0) {
            innerMap.delete(resolvedSoldKey);
          }
          if (innerMap.size === 0) {
            newMap.delete(shopId);
          }
        });

        // BIZ-16: 持久化回购列表到 IndexedDB（整体替换后读取最新状态，P15-513：归属当前角色）
        const updatedSoldMap = soldItems.value.get(shopId);
        await shopDbService.saveSoldItems(shopId, updatedSoldMap ? Array.from(updatedSoldMap.values()) : [], _currentCharacterId());
      } else {
        // 从生成商品中扣减（读取完整 storage 以保留原 lastRefresh，避免重置刷新计时器；P15-513：按角色过滤）
        const storage = await shopDbService.getShopItemsStorage(shopId, _currentCharacterId());
        generated = storage?.items ?? null;
        // P14-610 修复：storage 为 null（DB 记录被清除）时库存扣减为 best-effort，不回滚购买
        // 购买流程已扣金币加背包成功，若回滚会导致玩家已付款但无物品
        // P15-512 修复：与 idx === -1 分支同口径，统一由 errorReporter 上报（原仅 console.warn）
        if (!generated) {
          errorReporter.report(new Error('buyItem: 商店 storage 为 null，无法持久化库存扣减'), 'manual', {
            context: '商店购买库存扣减跳过：storage 为 null（DB 记录可能被清除）',
            shopId,
            itemId,
            quantity,
          });
        } else {
          const idx = generated.findIndex(i => i.itemId === itemId);
          if (idx === -1) {
            // P15-512 修复：storage 存在但缺该 itemId（常见于并发 refreshShop 重新生成库存）。
            // 与 storage 为 null 同口径：购买已完成（金币已扣、物品已入背包），回滚会导致玩家已付款却无物品，
            // 故库存扣减保持 best-effort 不回滚（与 refreshShop 重置库存的收口一致），仅上报以便监测库存不一致。
            errorReporter.report(new Error('buyItem: 生成商品库存缺失该 itemId，无法持久化库存扣减'), 'manual', {
              context: '商店购买库存扣减跳过：storage 存在但缺该 itemId（可能并发 refreshShop）',
              shopId,
              itemId,
              quantity,
            });
          } else {
            generated[idx].quantity -= quantity;
            // BIZ-21: 累计已购买次数（仅当商品携带 maxPurchaseCount 时）
            if (generated[idx].maxPurchaseCount !== undefined) {
              generated[idx].purchasedCount = (generated[idx].purchasedCount ?? 0) + quantity;
            }
            if (generated[idx].quantity <= 0) {
              generated.splice(idx, 1);
            }
            // BIZ-20: 保留原 lastRefresh，避免购买操作重置刷新计时器
            // P15-513：回写时维持归属角色，避免扣减后的库存被其他角色读到
            await shopDbService.saveShopItems(shopId, generated, storage?.lastRefresh, _currentCharacterId());
          }
        }
      }
    } catch (err) {
      // P2-54 修复：商店库存更新失败，回滚金币和背包
      // DB-3 增强：回滚失败时上报 errorReporter，确保运维可监测
      console.error('[ShopStore] buyItem 更新商店库存失败，回滚金币和背包:', err);
      errorReporter.report(err, 'manual', {
        context: '商店购买库存更新失败，已回滚金币和背包',
        shopId,
        itemId,
        quantity,
      });
      // 回滚背包：移除已添加的物品
      try {
        inventoryStore.removeItem(itemId, quantity);
        // DB-3 修复：等待回滚的背包持久化完成，确保 DB 状态与内存一致
        // 与 DB-1/DB-2 同源问题：addItem 的 fire-and-forget persistInventory1
        // 与回滚 removeItem 的 persistInventory2 竞态，若 persistInventory1 后完成
        // 会覆盖回滚状态导致物品残留。flushPersist 等待最新 persist 完成即可
        // （Dexie 同表写入串行化，await 最后一个隐式 await 所有前序）
        await inventoryStore.flushPersist();
      } catch (rollbackErr) {
        console.error('[ShopStore] buyItem 回滚背包失败:', rollbackErr);
        errorReporter.report(rollbackErr, 'manual', {
          context: '商店购买回滚背包失败，物品可能残留',
          shopId, itemId, quantity,
        });
      }
      // 回滚金币：返还已扣的金币
      try {
        await characterStore.gainGold(totalPrice);
      } catch (rollbackErr) {
        console.error('[ShopStore] buyItem 回滚金币失败:', rollbackErr);
        errorReporter.report(rollbackErr, 'manual', {
          context: '商店购买回滚金币失败，金币可能未退还',
          shopId, totalPrice,
        });
      }
      // P11-305 修复：回购路径回滚 soldItems（将被扣减的 quantity 加回，参照 sellItem catch 块对称逻辑）
      if (isBuyback && soldMap) {
        _replaceSoldItems(newMap => {
          let innerMap = newMap.get(shopId);
          if (!innerMap) {
            // innerMap 因购买后变空被删除，需重建
            innerMap = new Map();
            newMap.set(shopId, innerMap);
          }
          const entry = innerMap.get(itemId);
          if (entry) {
            entry.quantity += quantity;
          } else {
            // entry 因购买后数量归零被删除，需重建
            innerMap.set(itemId, { itemId, price: shopItem.price, quantity });
          }
        });
      }
      showToast({
        message: '商店库存更新失败，已退还金币和物品',
        type: 'danger',
        duration: 3000
      });
      return false;
    }

    // 4. 刷新当前商品列表（回购路径需重新读取 DB，生成路径复用已读取的数据；P15-513：按角色过滤）
    // P18-020 修复：best-effort 扣减分支（storage 为 null / storage 缺该 itemId）下 generated 仍是
    // null，原实现把 null 走成 mergeItems([]) → 购买成功后商店面板瞬间被搬空，重新打开商店商品
    // 又全部出现（DB 未变），玩家易误判为「没买到」而重复购买同一物品。
    // 改为：取不到权威列表（null）时保留当前展示不动，空数组仍如实清空（商品确实售罄）。
    const currentGenerated = isBuyback
      ? await shopDbService.getShopItems(shopId, _currentCharacterId())
      : generated;
    if (currentGenerated) {
      currentItems.value = mergeItems(currentGenerated);
    }

    // 5. 通知 UI（音效等）
    eventBus.emit(GameEvents.SHOP_TRANSACTION, { shopId, itemId, quantity, totalPrice });

    // 6. 记录冒险日志
    // P11-307 修复：await addLogEntry，避免 fire-and-forget 异步
    const itemTemplate = inventoryStore.getItemInfo(itemId);
    if (itemTemplate) {
      const qtyText = quantity > 1 ? ` x${quantity}` : '';
      await useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'shop',
        message: `购买了：${itemTemplate.name}${qtyText}，花费 ${totalPrice} 金币`,
        icon: 'game-icons:shopping-cart'
      });
    }

    return true;
  }

  // ==================== Action：出售物品 ====================

  /**
   * 向当前商店出售物品
   *
   * 完整交易流程：
   * 1. 获取物品模板，计算出售价格（{@link computeSellPrice}）
   * 2. 从背包移除物品（removeItem）
   * 3. 添加金币（gainGold）
   * 4. 加入回购列表（soldItems Map），同物品多次出售会合并数量
   * 5. 刷新商品列表（回购物品出现在商店顶部）
   * 6. emit SHOP_TRANSACTION 通知 UI
   * 7. 写入冒险日志
   *
   * @param itemId   - 物品ID
   * @param quantity - 出售数量，默认 1
   * @returns 是否出售成功
   */
  async function sellItem(itemId: string, quantity: number = 1): Promise<boolean> {
    if (!currentShopId.value || quantity <= 0) return false;

    const shopId = currentShopId.value;
    const inventoryStore = useInventoryStore();

    // 1. 获取物品模板信息
    const itemTemplate = inventoryStore.getItemInfo(itemId);
    if (!itemTemplate) return false;

    // P1-15 修复：任务物品不可出售，防止玩家出售后无法找回导致存档损坏
    // C2：按 sellable 能力查询分发（替代旧 itemTemplate.kind === 'quest' 判断）
    // C1 配置中任务物品不声明 sellable，行为与旧 kind === 'quest' 等价；
    // C3 引入复合物品时，能力查询天然支持"任务物品即便有其他能力也不可出售"
    if (!hasCapability(itemTemplate, 'sellable')) return false;

    // 2. 计算售价（复用已获取的 itemTemplate，避免重复查询）
    // C3：带附魔/实例身份的装备必须按槽位出售，走溢价 + 保留实例的回购路径
    if (itemTemplate.kind === 'equipment') {
      const identityIndex = inventoryStore.inventory.findIndex(
        entry => entry.itemId === itemId && hasInstanceIdentity(entry),
      );
      if (identityIndex >= 0) return sellItemByIndex(identityIndex);
    }
    const unitPrice = computeSellPrice(itemTemplate);
    if (unitPrice <= 0) return false;

    // P15-511 修复：商店收购类别校验（单一事实来源 SHOP_CATEGORIES）。
    // 收购范围过滤此前仅在 UI 层，直接调用 store 可越类出售；此处按商店类型二次校验。
    // 商店配置未加载（shops 为空）时无法判定类别，保持既有行为放行（真实流程 openShop 已加载配置）。
    const sellShopConfig = getShopConfig(shopId);
    if (sellShopConfig && !shopBuysCategory(sellShopConfig, itemTemplate)) {
      showToast({
        message: `${sellShopConfig.name} 不收购该物品`,
        type: 'warning',
        duration: 3000,
      });
      return false;
    }

    // P15-511 修复：回购列表容量校验，防止 soldItems 无界增长。
    // 在改动任何状态（背包/金币/回购列表）之前拦截，无需回滚。
    const currentSoldMap = soldItems.value.get(shopId);
    // C3：未附魔普通物品沿用 itemId 键（历史语义）；附魔/实例装备走 sellItemByIndex
    const soldKey = itemId;
    const existingSoldEntry = currentSoldMap?.get(soldKey);
    if (!existingSoldEntry && (currentSoldMap?.size ?? 0) >= SHOP_SOLD_ITEMS_MAX_ENTRIES) {
      showToast({
        message: '商店回购栏已满，暂时无法收购更多种类的物品',
        type: 'warning',
        duration: 3000,
      });
      return false;
    }
    if ((existingSoldEntry?.quantity ?? 0) + quantity > SHOP_SOLD_ITEM_MAX_QUANTITY) {
      showToast({
        message: `该物品回购数量已达上限（${SHOP_SOLD_ITEM_MAX_QUANTITY}）`,
        type: 'warning',
        duration: 3000,
      });
      return false;
    }

    // 3. 从背包移除物品
    const removed = inventoryStore.removeItem(itemId, quantity);
    if (removed <= 0) return false;
    // P9-051 修复：await removeItem 的持久化，确保背包状态已写入 DB
    await inventoryStore.flushPersist();

    const actualQuantity = removed;
    const actualSellPrice = unitPrice * actualQuantity;

    // 4. 添加金币
    // P11-301 修复：gainGold 包裹 try-catch，失败时回滚背包
    const characterStore = useCharacterStore();
    try {
      await characterStore.gainGold(actualSellPrice);
    } catch (err) {
      console.error('[ShopStore] sellItem gainGold 失败，回滚背包:', err);
      errorReporter.report(err, 'manual', {
        context: '商店出售添加金币失败，已回滚背包',
        shopId, itemId, quantity: actualQuantity,
      });
      try {
        inventoryStore.addItem(itemId, actualQuantity);
        await inventoryStore.flushPersist();
      } catch (rollbackErr) {
        console.error('[ShopStore] sellItem 回滚背包失败:', rollbackErr);
        errorReporter.report(rollbackErr, 'manual', {
          context: '商店出售回滚背包失败，物品可能未恢复',
          shopId, itemId, quantity: actualQuantity,
        });
      }
      showToast({
        message: '出售失败，已恢复物品',
        type: 'danger',
        duration: 3000
      });
      return false;
    }

    // 5. 加入回购列表（ARCH-14：通过 _replaceSoldItems 整体替换触发响应式）
    // P5-010 修复：持久化阶段加 try-catch，失败时回滚背包和金币
    _replaceSoldItems(newMap => {
      let innerMap = newMap.get(shopId);
      if (!innerMap) {
        innerMap = new Map();
        newMap.set(shopId, innerMap);
      }
      const existing = innerMap.get(soldKey);
      if (existing) {
        existing.quantity += actualQuantity;
      } else {
        innerMap.set(soldKey, { itemId, price: unitPrice, quantity: actualQuantity });
      }
    });

    try {
      // BIZ-16: 持久化回购列表到 IndexedDB（整体替换后读取最新状态，P15-513：归属当前角色）
      const currentSoldMap = soldItems.value.get(shopId);
      await shopDbService.saveSoldItems(shopId, currentSoldMap ? Array.from(currentSoldMap.values()) : [], _currentCharacterId());

      // 6. 刷新当前商品列表（合并回购物品，P15-513：按角色过滤）
      const currentGenerated = await shopDbService.getShopItems(shopId, _currentCharacterId());
      currentItems.value = mergeItems(currentGenerated || []);
    } catch (err) {
      // P5-010 修复：持久化失败，回滚背包和金币
      // P6-051 修复：同时回滚 soldItems Map（内存中已添加但持久化失败的回购条目）
      console.error('[ShopStore] sellItem 持久化失败，回滚背包和金币:', err);
      errorReporter.report(err, 'manual', {
        context: '商店出售持久化失败，已回滚背包和金币',
        shopId, itemId, quantity: actualQuantity,
      });
      // P6-051：回滚 soldItems Map —— 移除刚加入的回购条目
      _replaceSoldItems(newMap => {
        const innerMap = newMap.get(shopId);
        if (!innerMap) return;
        const entry = innerMap.get(soldKey);
        if (!entry) return;
        if (entry.quantity > actualQuantity) {
          entry.quantity -= actualQuantity;
        } else {
          innerMap.delete(soldKey);
        }
        if (innerMap.size === 0) {
          newMap.delete(shopId);
        }
      });
      // 回滚背包：加回物品
      try {
        inventoryStore.addItem(itemId, actualQuantity);
        await inventoryStore.flushPersist();
      } catch (rollbackErr) {
        console.error('[ShopStore] sellItem 回滚背包失败:', rollbackErr);
        errorReporter.report(rollbackErr, 'manual', {
          context: '商店出售回滚背包失败，物品可能未恢复',
          shopId, itemId, quantity: actualQuantity,
        });
      }
      // 回滚金币：扣回获得的金币
      try {
        await characterStore.spendGold(actualSellPrice);
      } catch (rollbackErr) {
        console.error('[ShopStore] sellItem 回滚金币失败:', rollbackErr);
        errorReporter.report(rollbackErr, 'manual', {
          context: '商店出售回滚金币失败，金币可能未扣除',
          shopId, sellPrice: actualSellPrice,
        });
      }
      showToast({
        message: '出售失败，已恢复物品和金币',
        type: 'danger',
        duration: 3000
      });
      return false;
    }

    // 7. 通知 UI（音效等）
    eventBus.emit(GameEvents.SHOP_TRANSACTION, { shopId, itemId, quantity: actualQuantity, sellPrice: actualSellPrice });

    // 8. 记录冒险日志
    // P11-307 修复：await addLogEntry，避免 fire-and-forget 异步
    const qtyText = actualQuantity > 1 ? ` x${actualQuantity}` : '';
    await useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'shop',
      message: `出售了：${itemTemplate.name}${qtyText}，获得 ${actualSellPrice} 金币`,
      icon: 'game-icons:two-coins'
    });

    return true;
  }

  // ==================== Action：按槽位出售（C3） ====================

  /**
   * 按背包槽位出售（C3 / REQ-011-1 / DQ-009）
   *
   * 为什么必须按槽位：附魔装备的 itemId 不唯一，按 itemId 出售无法确定卖的是哪一件、
   * 也无法计算各自的溢价。本方法一次只卖 1 件，移除与回购写入都绑定该槽位的实例。
   *
   * @param index - 背包槽位
   * @returns 是否出售成功
   */
  async function sellItemByIndex(index: number): Promise<boolean> {
    if (!currentShopId.value) return false;
    const shopId = currentShopId.value;
    const inventoryStore = useInventoryStore();
    const entry = inventoryStore.getEntryAt(index);
    if (!entry) return false;

    const itemTemplate = inventoryStore.getItemInfo(entry.itemId);
    if (!itemTemplate || !hasCapability(itemTemplate, 'sellable')) return false;

    const sellShopConfig = getShopConfig(shopId);
    if (sellShopConfig && !shopBuysCategory(sellShopConfig, itemTemplate)) {
      showToast({ message: `${sellShopConfig.name} 不收购该物品`, type: 'warning', duration: 3000 });
      return false;
    }

    // DQ-009 B：基础售价 + 实付成本 × 固定比例，只加一项，不另算公式
    const basePrice = computeSellPrice(itemTemplate);
    const unitPrice = computeEnchantedSellPrice(basePrice, entry.enchant ?? null);
    if (unitPrice <= 0) return false;

    const rowKey = soldRowKey(entry);
    const currentSoldMap = soldItems.value.get(shopId);
    const existingSoldEntry = currentSoldMap?.get(rowKey);
    if (!existingSoldEntry && (currentSoldMap?.size ?? 0) >= SHOP_SOLD_ITEMS_MAX_ENTRIES) {
      showToast({ message: '商店回购栏已满，暂时无法收购更多种类的物品', type: 'warning', duration: 3000 });
      return false;
    }
    if ((existingSoldEntry?.quantity ?? 0) + 1 > SHOP_SOLD_ITEM_MAX_QUANTITY) {
      showToast({
        message: `该物品回购数量已达上限（${SHOP_SOLD_ITEM_MAX_QUANTITY}）`,
        type: 'warning',
        duration: 3000,
      });
      return false;
    }

    // 原子收口：内存算好最终数组再整表提交
    const before = inventoryStore.inventory.map(item => ({ ...item }));
    const next = before.filter((_, i) => i !== index);
    if (!(await inventoryStore.commitItems(next))) return false;
    await inventoryStore.flushPersist();

    const characterStore = useCharacterStore();
    try {
      await characterStore.gainGold(unitPrice);
    } catch (err) {
      errorReporter.report(err, 'manual', { context: '按槽位出售添加金币失败，已回滚背包', shopId, index });
      await inventoryStore.commitItems(before);
      await inventoryStore.flushPersist();
      showToast({ message: '出售失败，已恢复物品', type: 'danger', duration: 3000 });
      return false;
    }

    // 回购行：带实例与附魔，键含实例 ID，绝不与同名其它装备合并
    _replaceSoldItems(newMap => {
      let innerMap = newMap.get(shopId);
      if (!innerMap) {
        innerMap = new Map();
        newMap.set(shopId, innerMap);
      }
      const existing = innerMap.get(rowKey);
      if (existing) {
        existing.quantity += 1;
      } else {
        innerMap.set(rowKey, {
          itemId: entry.itemId,
          price: unitPrice,
          quantity: 1,
          instanceId: entry.instanceId,
          enchant: entry.enchant ?? null,
        });
      }
    });

    try {
      const updatedSoldMap = soldItems.value.get(shopId);
      await shopDbService.saveSoldItems(
        shopId,
        updatedSoldMap ? Array.from(updatedSoldMap.values()) : [],
        _currentCharacterId(),
      );
      const currentGenerated = await shopDbService.getShopItems(shopId, _currentCharacterId());
      currentItems.value = mergeItems(currentGenerated || []);
    } catch (err) {
      errorReporter.report(err, 'manual', { context: '按槽位出售持久化回购列表失败，已回滚', shopId, index });
      // 回滚回购行、金币、背包
      _replaceSoldItems(newMap => {
        const innerMap = newMap.get(shopId);
        const entrySold = innerMap?.get(rowKey);
        if (!innerMap || !entrySold) return;
        if (entrySold.quantity > 1) entrySold.quantity -= 1;
        else innerMap.delete(rowKey);
        if (innerMap.size === 0) newMap.delete(shopId);
      });
      await characterStore.spendGold(unitPrice);
      await inventoryStore.commitItems(before);
      await inventoryStore.flushPersist();
      showToast({ message: '出售失败，已恢复物品和金币', type: 'danger', duration: 3000 });
      return false;
    }

    eventBus.emit(GameEvents.SHOP_TRANSACTION, { shopId, itemId: entry.itemId, quantity: 1, sellPrice: unitPrice });
    await useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'shop',
      message: `出售了：${itemTemplate.name}${entry.enchant ? `（附魔：${entry.enchant.name}）` : ''}，获得 ${unitPrice} 金币`,
      icon: 'game-icons:two-coins',
    });
    return true;
  }

  // ==================== Action：关闭商店 ====================

  /**
   * 关闭当前商店
   *
   * 持久化空商店ID → 清空内存状态 → emit SHOP_CLOSED。
   */
  async function closeShop(): Promise<void> {
    const closedShopId = currentShopId.value;
    if (!closedShopId) return;

    // P3-116 修复：通过 GameStore 清空 currentShopId（触发持久化，只读 computed 自动反映）
    await gameStore.setCurrentShopId(null);

    // 清理状态
    currentItems.value = [];

    // 通知 UI
    eventBus.emit(GameEvents.SHOP_CLOSED, { shopId: closedShopId });
  }

  // ==================== Action：刷新商店 ====================

  /**
   * 手动刷新当前商店商品
   *
   * P15-502：刷新同样受 `ShopConfig.refreshInterval` 约束 —— 未到刷新周期时只从 DB
   * 重新加载现有商品（保留 purchasedCount 与库存扣减），超过周期才 regenerateItems。
   * 刷新后回购列表不变，通过 mergeItems 自动合并。
   */
  async function refreshShop(): Promise<void> {
    if (!currentShopId.value) return;

    const shopId = currentShopId.value;
    try {
      const generatedItems = await loadItemsByRefreshCycle(shopId);
      currentItems.value = mergeItems(generatedItems);
    } catch (err) {
      console.error('[ShopStore] 刷新商店失败:', err);
      errorHandler.report(err, '加载商店失败');
    }
  }

  // ==================== 查询辅助方法 ====================

  /**
   * 获取指定商店的配置
   *
   * @param shopId - 商店ID
   * @returns 商店配置或 null
   */
  function getShopConfig(shopId: string): ShopConfig | null {
    return shops.value.find(s => s.id === shopId) || null;
  }

  /**
   * 计算物品在当前商店的出售价格（供 UI 预览使用）
   *
   * 通过物品ID查询模板并计算售价，不修改任何状态。
   *
   * @param itemId - 物品ID
   * @returns 出售价格，物品不存在返回 0
   */
  function calculateSellPrice(itemId: string): number {
    const inventoryStore = useInventoryStore();
    const itemTemplate = inventoryStore.getItemInfo(itemId);
    if (!itemTemplate) return 0;

    return computeSellPrice(itemTemplate);
  }

  /**
   * 查询物品在当前商店的可回购数量
   *
   * @param itemId - 物品ID
   * @returns 可回购数量，非回购物品返回 0
   */
  function getSoldItemCount(itemId: string): number {
    if (!currentShopId.value) return 0;
    const soldMap = soldItems.value.get(currentShopId.value);
    if (!soldMap) return 0;
    const entry = soldMap.get(itemId);
    return entry ? entry.quantity : 0;
  }

  // ==================== Action：重置 ====================

  /**
   * 重置所有商店数据（清空 DB → 清空内存状态）
   *
   * 通常在"新游戏"或调试清档时调用。
   * BIZ-16：同步清空回购列表持久化数据。
   */
  async function reset(): Promise<void> {
    await shopDbService.clearAllShopItems();
    await shopDbService.clearAllSoldItems();
    shops.value = [];
    // P3-116 修复：通过 GameStore 清空 currentShopId（触发持久化）
    await gameStore.setCurrentShopId(null);
    currentItems.value = [];
    soldItems.value = new Map();
    lastRefresh.value = new Map();
  }

  // ==================== 公开导出 ====================

  return {
    // 响应式状态
    shops,
    currentShopId,
    currentItems,
    isLoading,

    // 内部状态（供 UI 查询回购信息及商品刷新状态）
    soldItems,
    lastRefresh,

    // 计算属性
    currentShopConfig,

    // Action：核心业务流程
    init,           // 初始化 → 加载配置，恢复商店ID
    openShop,       // 打开商店 → 加载/生成商品，emit SHOP_OPENED
    buyItem,        // 购买物品 → 扣金币 → 加背包 → 减库存，emit SHOP_TRANSACTION
    sellItem,       // 出售物品 → 减背包 → 加金币 → 进回购，emit SHOP_TRANSACTION
    sellItemByIndex, // C3：按槽位出售（附魔溢价 + 实例化回购）
    closeShop,      // 关闭商店 → 清空状态，emit SHOP_CLOSED
    refreshShop,    // 刷新商品 → 按刷新周期加载/重新生成，合并回购

    // 查询辅助
    getShopConfig,
    calculateSellPrice,
    getSoldItemCount,

    // 生命周期
    reset
  };
});
