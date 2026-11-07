/**
 * @fileoverview 背包模块状态层（P3-155 拆分自 store.ts）
 * @description 持有所有背包响应式状态、计算属性、持久化逻辑和初始化流程。
 *              其他 composable（items/filter/effect）通过此模块返回的 state 对象读写共享状态。
 * @module inventory/composables
 */
import { ref, computed, shallowRef } from 'vue';
import type { Item, InventoryItem, SortField, SortOrder, ItemFilters, ItemRarity, ItemKind } from '../types';
import { inventoryDbService } from '../db';
import { unifiedItemTemplateCache } from '@/modules/item-template';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
import { useGameStore } from '@/modules/game';
import { errorReporter } from '@/utils/errorReport';
import { RARITY_CONFIG } from '../../../config/inventory';
import { sortAndFilterInventory, INVENTORY_SIZE, MAX_STACK } from '../service';

/** 物品收集通知回调类型（ARCH-2 修复：回调注入替代 inventory → quest 静态依赖） */
type OnItemCollectedCallback = (itemId: string, quantity: number) => void;

let onItemCollectedCallback: OnItemCollectedCallback | null = null;

export function setInventoryExternalCallbacks(callbacks: {
  onItemCollected: OnItemCollectedCallback;
} | null): void {
  onItemCollectedCallback = callbacks?.onItemCollected ?? null;
}

export function clearInventoryExternalCallbacks(): void {
  // P9-052 修复：提供 clear/reset 回调方法，避免模块级回调变量在测试中互相污染
  onItemCollectedCallback = null;
}

export function useInventoryState() {
  // ==================== 状态 ====================
  const inventory = ref<InventoryItem[]>([]);
  const itemTemplates = shallowRef<Map<string, Item>>(new Map());
  const filters = ref<ItemFilters>({});
  // 待 UI 接线（P15-314）：写入这两个 ref 的唯一入口是 updateSort，而它在全仓无调用方，
  // 故 sortBy/sortOrder 恒为默认 kind/asc，organizeInventory 的"按用户偏好整理"（P9-053）实际未生效
  const sortBy = ref<SortField>('kind');
  const sortOrder = ref<SortOrder>('asc');
  const searchKeyword = ref('');
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);
  const isLoading = ref(false);
  const persistError = ref<string | null>(null);
  // P15-300 修复：initialize 成功标志。加载失败/未加载时 inventory 只是空占位，
  // 若照常持久化会用"空背包 + 本次变更"整体覆盖 DB，一次 DB 抖动即可清空存档背包。
  const isLoaded = ref(false);
  let pendingPersistPromise: Promise<void> | null = null;

  // ==================== 计算属性 ====================
  // P15-314 判定：filteredInventory / emptySlots / isFull / totalValue / itemCountByKind /
  // allItemKinds / allRarities 在 src 内无 UI 与跨模块消费方（InventoryPopup 自行计算
  // 空槽位与展示列表，商店/战斗只用 inventory + getItemInfo），仅由 test/inventory/store.test.ts
  // 覆盖。它们是 Store 对外公共 API 的预留口径，按判定结论保留不删；
  // 待 UI 接线后再收敛与 UI 自算逻辑的重复，届时 sortBy 才会脱离默认值。
  const filteredInventory = computed(() => {
    return sortAndFilterInventory(inventory.value, itemTemplates.value, filters.value, sortBy.value, sortOrder.value, searchKeyword.value);
  });
  const emptySlots = computed(() => INVENTORY_SIZE - inventory.value.length);
  const isFull = computed(() => inventory.value.length >= INVENTORY_SIZE);
  const totalValue = computed(() => {
    let total = 0;
    inventory.value.forEach(invItem => {
      const item = itemTemplates.value.get(invItem.itemId);
      if (item) total += item.value * invItem.count;
    });
    return total;
  });
  const itemCountByKind = computed(() => {
    const counts: Record<ItemKind, number> = { consumable: 0, material: 0, equipment: 0, quest: 0, currency: 0, misc: 0 };
    inventory.value.forEach(invItem => {
      const item = itemTemplates.value.get(invItem.itemId);
      if (item) counts[item.kind] += invItem.count;
    });
    return counts;
  });
  const allItemKinds = computed(() => {
    const kindNames: Record<ItemKind, string> = { consumable: '消耗品', material: '材料', equipment: '装备', quest: '任务物品', currency: '货币', misc: '杂项' };
    return (Object.keys(kindNames) as ItemKind[]).map(kind => ({ id: kind, name: kindNames[kind] }));
  });
  const allRarities = computed(() => {
    return Object.entries(RARITY_CONFIG).map(([key, value]) => ({ id: key as ItemRarity, name: value.name, color: value.color }));
  });

  // ==================== 持久化 ====================
  async function persistInventory(): Promise<void> {
    const charId = currentCharacterId.value;
    if (charId) {
      // P15-300 修复：未成功加载前 inventory 只是空占位，整体 put 会用"空背包 + 本次变更"
      // 覆盖存档（initialize 失败后 currentCharacterId 仍有效，任意 addItem/drop 即触发），
      // 此处拒绝写入并上报，内存状态保持待上层重新加载
      if (!isLoaded.value) {
        const reason = '背包未完成加载，已拒绝持久化（避免空背包覆盖存档）';
        persistError.value = reason;
        errorReporter.report(new Error(reason), 'manual', {
          context: 'persistInventory 在 initialize 未成功时被调用',
          characterId: charId, itemCount: inventory.value.length,
        });
        return;
      }
      // P8-204 修复：串行化持久化，链式 .then() 确保顺序写入，避免竞态
      const promise = (pendingPersistPromise ?? Promise.resolve()).then(async () => {
        try {
          await inventoryDbService.saveInventory(charId, inventory.value);
          persistError.value = null;
        } catch (err) {
          persistError.value = err instanceof Error ? err.message : String(err);
          errorReporter.report(err, 'manual', {
            context: '背包数据持久化失败，UI 与 DB 状态可能不一致',
            characterId: charId, itemCount: inventory.value.length,
          });
        }
      });
      pendingPersistPromise = promise;
      return promise;
    }
  }

  async function flushPersist(): Promise<void> {
    if (pendingPersistPromise) {
      await pendingPersistPromise;
      pendingPersistPromise = null;
    }
  }

  // ==================== 模板加载 ====================
  async function loadItemTemplates(): Promise<void> {
    const items = await unifiedItemTemplateCache.getAll();
    const map = new Map<string, Item>();
    items.forEach(item => map.set(item.id, item));
    itemTemplates.value = map;
  }

  // ==================== 初始化 ====================

  /**
   * P18-007 修复：把「槽位 count 大于当前 maxStack」的脏数据拆分为合法堆叠
   *
   * 脏数据来源：导入旧存档、后台下调 `config_items.maxStack`、后台恢复默认值后
   * 与既有存档不一致。这类槽位会让 `computeStackResult` 算出负可用容量，
   * 并使 `organizeInventory` 的拆分突破 `INVENTORY_SIZE`。
   * 口径：能安全拆分（结果不超背包容量）就自愈并落库；拆不开（会超容量，
   * 意味着必然丢物品）则保持原样并上报，绝不静默销毁玩家资产。
   */
  async function reconcileOverstockedSlots(characterId: string): Promise<void> {
    const overstocked = inventory.value.filter(slot => {
      const template = itemTemplates.value.get(slot.itemId);
      if (!template?.stackable) return false;
      return slot.count > (template.maxStack ?? MAX_STACK);
    });
    if (overstocked.length === 0) return;

    const reconciled: InventoryItem[] = [];
    for (const slot of inventory.value) {
      const template = itemTemplates.value.get(slot.itemId);
      const maxStack = template?.stackable ? (template.maxStack ?? MAX_STACK) : 0;
      if (!maxStack || slot.count <= maxStack) {
        reconciled.push(slot);
        continue;
      }
      let remaining = slot.count;
      while (remaining > 0) {
        const stackSize = Math.min(remaining, maxStack);
        reconciled.push({ itemId: slot.itemId, count: stackSize });
        remaining -= stackSize;
      }
    }

    if (reconciled.length > INVENTORY_SIZE) {
      errorReporter.report(new Error('背包超堆叠上限数据无法在容量内拆分，已保持原样'), 'manual', {
        context: 'reconcileOverstockedSlots 拆分结果超出 INVENTORY_SIZE',
        characterId,
        overstockedIds: overstocked.map(s => s.itemId),
        requiredSlots: reconciled.length,
      });
      return;
    }

    inventory.value = reconciled;
    await persistInventory();
  }

  async function initialize(characterId: string): Promise<void> {
    isLoading.value = true;
    // P15-300 修复：重新加载期间关闭门禁，避免用上一次会话的 loaded 状态放行写入
    isLoaded.value = false;
    try {
      if (characterId) {
        inventory.value = await inventoryDbService.getInventory(characterId);
      } else {
        inventory.value = [];
      }
      await loadItemTemplates();
      // P15-300 修复：仅当背包与模板全部加载成功才视为"已加载"，允许后续持久化
      isLoaded.value = true;
      // P18-007 修复：对账「槽位 count > 当前 maxStack」的历史脏数据（可自愈 + 可感知）
      await reconcileOverstockedSlots(characterId);
    } catch (err) {
      // P14-404 修复：加载失败时降级为空背包并上报，避免上层拿到半初始化状态却无任何线索；
      // 记录后重新抛出，保持调用方可捕获（与 admin/store P14-801 口径一致）
      // P15-300：isLoaded 保持 false，此后任何持久化都会被拒绝，空背包不会覆盖存档
      inventory.value = [];
      errorReporter.report(err, 'manual', {
        context: '背包数据加载失败，已降级为空背包',
        characterId,
      });
      throw err;
    } finally {
      isLoading.value = false;
    }
  }

  // ==================== 查询 ====================
  function getItemInfo(itemId: string): Item | null {
    return itemTemplates.value.get(itemId) || null;
  }
  function getAllItems(): Item[] {
    return Array.from(itemTemplates.value.values());
  }

  // ==================== 模板管理 ====================
  // P14-407 修复：改为 await DB 写入（原为 fire-and-forget），调用方可确定落库完成时机；
  // 失败仍按 P8-206 口径记录并上报，不向外抛出（内存已更新，抛出会让调用方误判整体失败）
  //
  // P19-020 修复：失效点必须在 `await` 写库之后。`unifiedItemTemplateCache` 的代际号只丢弃
  // 「失效之前发起」的在途读，原实现先失效再写库，于是「失效之后、DB 提交之前」发起的读
  // 会把不含新条目的旧快照回填并置 loaded，此后不再有失效点 → 新物品在下次失效前不掉落 /
  // 不生效且无上报。成功与失败分支都失效：失败时统一缓存同样不该保留可能已变更的旧快照。
  async function addItemTemplate(item: Item): Promise<void> {
    const newMap = new Map(itemTemplates.value);
    newMap.set(item.id, item);
    itemTemplates.value = newMap;
    try {
      await inventoryDbService.saveItemTemplate(item);
    } catch (err) {
      console.error('[InventoryStore] 保存物品模板失败:', item.id, err);
      errorReporter.report(err, 'manual', { context: '保存物品模板失败', itemId: item.id });
    } finally {
      // P14-401 修复：同步失效统一缓存，防止后续 loadItemTemplates 从旧缓存恢复
      unifiedItemTemplateCache.invalidate();
    }
  }
  async function removeItemTemplate(itemId: string): Promise<void> {
    const newMap = new Map(itemTemplates.value);
    newMap.delete(itemId);
    itemTemplates.value = newMap;
    try {
      await inventoryDbService.deleteItemTemplate(itemId);
    } catch (err) {
      console.error('[InventoryStore] 删除物品模板失败:', itemId, err);
      errorReporter.report(err, 'manual', { context: '删除物品模板失败', itemId });
    } finally {
      // P14-401 修复：同步失效统一缓存（失效点须在写库之后，见 addItemTemplate 注释）
      unifiedItemTemplateCache.invalidate();
    }
  }

  // ==================== 重置 ====================
  // P9-047 修复：改为 async 并 await persistInventory，避免角色切换竞态
  async function resetInventory(): Promise<void> {
    inventory.value = [];
    await persistInventory();
  }

  // ==================== 日志辅助 ====================
  // P9-054 修复：日志函数改为 async 并 await addLogEntry，避免 fire-and-forget 异步
  async function logItemAcquired(itemName: string, count: number): Promise<void> {
    const countText = count > 1 ? ` x${count}` : '';
    await useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'item',
      message: `获得了物品：${itemName}${countText}`, icon: 'game-icons:chest'
    });
  }
  async function logItemUsed(itemName: string): Promise<void> {
    await useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'item',
      message: `使用了：${itemName}`, icon: 'game-icons:potion-ball'
    });
  }
  async function logItemDropped(itemName: string, count: number): Promise<void> {
    const countText = count > 1 ? ` x${count}` : '';
    await useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'item',
      message: `丢弃了：${itemName}${countText}`, icon: 'game-icons:trash-can'
    });
  }

  // ==================== 回调通知 ====================
  function notifyItemCollected(itemId: string, quantity: number): void {
    // P9-015 修复：包装回调返回值，捕获异步错误避免静默吞没
    try {
      const result = onItemCollectedCallback?.(itemId, quantity);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        Promise.resolve(result as Promise<unknown>).catch(err => {
          errorReporter.report(err, 'manual', {
            context: 'onItemCollected 回调异步失败', itemId, quantity,
          });
        });
      }
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: 'onItemCollected 回调同步异常', itemId, quantity,
      });
    }
  }

  return {
    // 状态
    inventory, itemTemplates, filters, sortBy, sortOrder, searchKeyword,
    currentCharacterId, isLoading, persistError, isLoaded,
    // 计算属性
    filteredInventory, emptySlots, isFull, totalValue, itemCountByKind, allItemKinds, allRarities,
    // 持久化
    persistInventory, flushPersist,
    // 初始化
    initialize, loadItemTemplates,
    // 查询
    getItemInfo, getAllItems,
    // 模板管理
    addItemTemplate, removeItemTemplate,
    // 重置
    resetInventory,
    // 日志辅助
    logItemAcquired, logItemUsed, logItemDropped,
    // 回调
    notifyItemCollected,
  };
}

export type InventoryState = ReturnType<typeof useInventoryState>;
