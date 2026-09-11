/**
 * @fileoverview 背包筛选排序 Composable（P3-155 拆分自 store.ts）
 * @description 提供筛选、排序、搜索功能。
 *              待 UI 接线（P15-314）：searchItems/filterInventory/updateSort/setFilters/
 *              setSearchKeyword/resetFilters 在 src 内均无调用方（InventoryPopup 自行筛选），
 *              仅由 test/inventory/store.test.ts 覆盖；属 Store 公共 API 的预留口径，保留不删。
 * @module inventory/composables
 */
import { sortAndFilterInventory } from '../service';
import type { InventoryState } from './useInventoryState';
import type { InventoryItem, SortField, SortOrder, ItemFilters } from '../types';

export function useInventoryFilter(state: InventoryState) {
  const { inventory, itemTemplates, filters, sortBy, sortOrder, searchKeyword } = state;

  function searchItems(keyword: string): InventoryItem[] {
    return sortAndFilterInventory(inventory.value, itemTemplates.value, {}, sortBy.value, sortOrder.value, keyword);
  }

  function filterInventory(filtersParam: ItemFilters): InventoryItem[] {
    return sortAndFilterInventory(inventory.value, itemTemplates.value, filtersParam, sortBy.value, sortOrder.value, searchKeyword.value);
  }

  // 待 UI 接线（P15-314）：无调用方 → sortBy 恒默认，P9-053"按用户偏好整理"未生效
  function updateSort(sortField: SortField, order: SortOrder): void {
    sortBy.value = sortField;
    sortOrder.value = order;
  }

  function setFilters(newFilters: ItemFilters): void {
    filters.value = newFilters;
  }

  function setSearchKeyword(keyword: string): void {
    searchKeyword.value = keyword;
  }

  function resetFilters(): void {
    filters.value = {};
    searchKeyword.value = '';
  }

  return { searchItems, filterInventory, updateSort, setFilters, setSearchKeyword, resetFilters };
}
