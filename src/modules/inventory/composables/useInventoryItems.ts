/**
 * @fileoverview 背包物品操作 Composable（P3-155 拆分自 store.ts）
 * @description 提供添加、移除、丢弃、整理物品功能。
 * @module inventory/composables
 */
import { computeStackResult, MAX_STACK, INVENTORY_SIZE, sortItems } from '../service';
import type { AddItemOptions } from '../types';
import { errorReporter } from '@/utils/errorReport';
import type { InventoryState } from './useInventoryState';
import type { InventoryItem } from '../types';

export function useInventoryItems(state: InventoryState) {
  const { inventory, itemTemplates, currentCharacterId, persistInventory, logItemAcquired, logItemDropped, notifyItemCollected, sortBy, sortOrder } = state;

  /**
   * 向背包添加物品
   *
   * @param itemId   - 物品模板 ID
   * @param quantity - 数量
   * @param opts     - `skipCollectNotify: true` 表示本次入包不计入收集类任务进度。
   *                   P18-022 修复：卸下装备、穿戴失败回滚等"物品只是换了个位置"的入包
   *                   必须传入该标记，否则玩家可以「穿→卸」零成本无限刷收集进度
   *                   （穿戴侧 removeItem 不回退收集进度，形成单向累加）。
   *                   只有真正的新增来源（拾取 / 奖励 / 购买 / 掉落）才计入收集进度。
   * @returns 实际入包数量
   */
  function addItem(itemId: string, quantity: number, opts?: AddItemOptions): number {
    if (!currentCharacterId.value || quantity <= 0) return 0;
    const itemTemplate = itemTemplates.value.get(itemId);
    if (!itemTemplate) return 0;

    let added = 0;
    const newInventory = inventory.value.map(item => ({ ...item }));

    // C3：带实例的装备独立占格，不参与堆叠；instanceId/附魔原样保留
    if (opts?.instance && !itemTemplate.stackable && newInventory.length < INVENTORY_SIZE && quantity > 0) {
      newInventory.push({
        itemId,
        count: 1,
        instanceId: opts.instance.instanceId,
        enchant: opts.instance.enchant ?? null,
      });
      added = 1;
    }

    if (itemTemplate.stackable) {
      // P9-013 修复：使用物品模板的 maxStack 替代硬编码 MAX_STACK
      const maxStack = itemTemplate.maxStack ?? MAX_STACK;
      for (let i = 0; i < newInventory.length && added < quantity; i++) {
        if (newInventory[i].itemId !== itemId) continue;
        // P18-007 修复：已满槽（含脏数据的超堆上限槽）直接跳过，既不写槽也不计入 delta
        if (newInventory[i].count >= maxStack) continue;
        const result = computeStackResult(newInventory[i].count, quantity - added, maxStack);
        const delta = result.quantity - newInventory[i].count;
        newInventory[i] = { ...newInventory[i], count: result.quantity };
        added += delta;
      }
    }

    const perSlot = itemTemplate.stackable ? (itemTemplate.maxStack ?? MAX_STACK) : 1;
    while (added < quantity && newInventory.length < INVENTORY_SIZE) {
      const slotCount = Math.min(quantity - added, perSlot);
      newInventory.push({ itemId, count: slotCount });
      added += slotCount;
    }

    if (added > 0) {
      inventory.value = newInventory;
      persistInventory();
      logItemAcquired(itemTemplate.name, added);
      // P18-022 修复：仅"真实新增来源"推进收集类任务进度，回灌型入包按调用方标记跳过
      if (opts?.skipCollectNotify !== true) {
        notifyItemCollected(itemId, added);
      }
    }
    return added;
  }

  function removeItem(itemId: string, quantity: number): number {
    if (!currentCharacterId.value || quantity <= 0) return 0;
    let removed = 0;
    const newInventory: InventoryItem[] = [];
    for (const invItem of inventory.value) {
      if (invItem.itemId === itemId && removed < quantity) {
        const toRemove = Math.min(invItem.count, quantity - removed);
        removed += toRemove;
        if (invItem.count > toRemove) {
          newInventory.push({ ...invItem, count: invItem.count - toRemove });
        }
      } else {
        newInventory.push(invItem);
      }
    }
    if (removed > 0) {
      inventory.value = newInventory;
      persistInventory();
    }
    return removed;
  }

  function removeItemByIndex(index: number): number {
    // P15-301 修复：与 dropItemByIndex 对齐，补齐角色身份校验与任务物品拦截。
    // UI"丢弃"走的正是本方法，缺失校验会让 quest 物品被直接丢弃导致任务链永久卡死。
    if (!currentCharacterId.value) return 0;
    if (index < 0 || index >= inventory.value.length) return 0;
    const invItem = inventory.value[index];
    const itemTemplate = itemTemplates.value.get(invItem.itemId);
    if (itemTemplate?.kind === 'quest') return 0;

    const newInventory = [...inventory.value];
    newInventory.splice(index, 1);
    inventory.value = newInventory;
    persistInventory();
    return invItem.count;
  }

  function dropItemByIndex(index: number, count?: number): boolean {
    if (index < 0 || index >= inventory.value.length) return false;
    const invItem = inventory.value[index];
    const itemTemplate = itemTemplates.value.get(invItem.itemId);
    if (itemTemplate?.kind === 'quest') return false;

    // P8-205 修复：确保 dropCount 不超过实际堆叠数，日志用 dropCount
    const dropCount = Math.min(count ?? invItem.count, invItem.count);
    if (dropCount >= invItem.count) {
      inventory.value = inventory.value.filter((_, i) => i !== index);
    } else {
      inventory.value = inventory.value.map((item, i) =>
        i === index ? { ...item, count: item.count - dropCount } : item
      );
    }
    persistInventory();

    // P9-048 修复：复用已取出的 itemTemplate 变量，避免重复 get
    if (itemTemplate) logItemDropped(itemTemplate.name, dropCount);
    return true;
  }

  async function dropItemsByIndices(indices: number[]): Promise<boolean> {
    if (indices.length === 0) return false;
    const validIndices = indices.filter(index => {
      if (index < 0 || index >= inventory.value.length) return false;
      const invItem = inventory.value[index];
      const itemTemplate = itemTemplates.value.get(invItem.itemId);
      return itemTemplate?.kind !== 'quest';
    });
    if (validIndices.length === 0) return false;

    // P9-014 修复：批量丢弃前记录日志
    // P11-306 修复：await logItemDropped，避免 fire-and-forget 异步
    // P14-403 修复：await 前先把槽位身份（索引 + itemId + 堆叠数）固定下来，
    // 日志与后续写入都以固定身份为准；await 期间背包若被其他流程改写，
    // 身份已变的槽位直接跳过，避免按陈旧索引删错行。
    const targets = validIndices.map(index => {
      const invItem = inventory.value[index];
      const itemTemplate = itemTemplates.value.get(invItem.itemId);
      return { index, itemId: invItem.itemId, count: invItem.count, name: itemTemplate?.name };
    });

    for (const target of targets) {
      if (target.name) await logItemDropped(target.name, target.count);
    }

    const safeIndices = targets
      .filter(target => {
        const current = inventory.value[target.index];
        return !!current && current.itemId === target.itemId && current.count === target.count;
      })
      .map(target => target.index);
    if (safeIndices.length === 0) return false;

    const sortedIndices = [...safeIndices].sort((a, b) => b - a);
    const newInventory = [...inventory.value];
    sortedIndices.forEach(index => {
      if (index >= 0 && index < newInventory.length) {
        newInventory.splice(index, 1);
      }
    });
    inventory.value = newInventory;
    persistInventory();
    return true;
  }

  function organizeInventory(): void {
    // C3：带实例（instanceId / 附魔）的装备必须保持独立槽位，
    // 不得按 itemId 汇总后重新展开——那会把两件不同附魔的同名装备合成一批、
    // 丢掉实例身份（REQ-003-3 迁移后一次整理即损坏数据）。
    const itemsMap = new Map<string, number>();
    const instanceRows: InventoryItem[] = [];
    inventory.value.forEach(item => {
      if (item.instanceId || item.enchant) {
        instanceRows.push({ ...item });
        return;
      }
      itemsMap.set(item.itemId, (itemsMap.get(item.itemId) || 0) + item.count);
    });

    const newInventory: InventoryItem[] = [];
    itemsMap.forEach((totalCount, itemId) => {
      const itemInfo = itemTemplates.value.get(itemId);
      if (!itemInfo?.stackable) {
        for (let i = 0; i < totalCount; i++) {
          newInventory.push({ itemId, count: 1 });
        }
      } else {
        const itemMaxStack = itemInfo.maxStack ?? MAX_STACK;
        let remaining = totalCount;
        while (remaining > 0) {
          const stackSize = Math.min(remaining, itemMaxStack);
          newInventory.push({ itemId, count: stackSize });
          remaining -= stackSize;
        }
      }
    });
    newInventory.push(...instanceRows);

    // P9-053 修复：整理后按用户排序偏好（sortBy/sortOrder）排序，而非硬编码稀有度+名称
    // P18-007 修复：拆分后的槽位数超出背包容量时放弃本次整理。
    // 原实现直接写入超出 INVENTORY_SIZE 的列表，破坏容量不变量（UI 出现超额格子）；
    // 与其截断丢弃（静默销毁物品）不如保持原背包不动并上报。
    if (newInventory.length > INVENTORY_SIZE) {
      errorReporter.report(new Error('整理背包的拆分结果超出背包容量，已放弃本次整理'), 'manual', {
        context: 'organizeInventory 拆分结果超出 INVENTORY_SIZE',
        requiredSlots: newInventory.length,
        capacity: INVENTORY_SIZE,
      });
      return;
    }
    inventory.value = sortItems(newInventory, itemTemplates.value, sortBy.value, sortOrder.value);
    persistInventory();
  }

  /**
   * 读取指定槽位条目（C3：附魔/分解/出售都按槽位定位，避免同 itemId 歧义）
   */
  function getEntryAt(index: number): InventoryItem | null {
    if (index < 0 || index >= inventory.value.length) return null;
    return inventory.value[index] ?? null;
  }

  /**
   * 以"整表替换"方式提交背包并等待落盘（C3 原子性收口）
   *
   * 附魔消耗凭据、分解产物写入、出售移除等跨多格操作必须在内存里一次性算出
   * 最终 items[] 再提交，禁止逐条 addItem/removeItem（中间态会被持久化，
   * 失败回滚时无法区分"已扣未加"）。
   *
   * @param next - 新的背包数组（调用方负责不再修改）
   * @returns 是否提交成功（未选角色返回 false）
   */
  async function commitItems(next: InventoryItem[]): Promise<boolean> {
    if (!currentCharacterId.value) return false;
    inventory.value = next;
    await persistInventory();
    return true;
  }

  /**
   * 按实例 ID 移除（C3：回滚"刚放回背包的已附魔装备"必须精确到实例）
   */
  function removeItemByInstance(instanceId: string): number {
    if (!currentCharacterId.value || !instanceId) return 0;
    const index = inventory.value.findIndex(entry => entry.instanceId === instanceId);
    if (index < 0) return 0;
    const removed = inventory.value[index];
    const newInventory = [...inventory.value];
    newInventory.splice(index, 1);
    inventory.value = newInventory;
    persistInventory();
    return removed.count;
  }

  return {
    addItem,
    removeItem,
    removeItemByIndex,
    removeItemByInstance,
    dropItemByIndex,
    dropItemsByIndices,
    organizeInventory,
    getEntryAt,
    commitItems,
  };
}
