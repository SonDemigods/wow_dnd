/**
 * @fileoverview 物品使用效果 Composable（P3-155 拆分自 store.ts）
 * @description 提供消耗品使用逻辑，包括效果应用和物品消耗。
 * @module inventory/composables
 */
import { useCharacterStore } from '@/modules/character/store';
import { findItemIndex, computeStatBonus } from '../service';
import { hasCapability } from '../../item/capabilityRegistry';
import type { InventoryState } from './useInventoryState';

export function useItemEffect(state: InventoryState) {
  const { inventory, itemTemplates, currentCharacterId, persistInventory, logItemUsed } = state;

  async function useItem(itemId: string): Promise<boolean> {
    if (!currentCharacterId.value) return false;

    const idx = findItemIndex(inventory.value, itemId);
    if (idx === -1) return false;

    return useItemAt(idx);
  }

  /**
   * 使用指定槽位索引的堆叠（useItem / useItemByIndex 的共同核心逻辑）
   * P14-908 修复：useItemByIndex 原实现按索引取 itemId 后再查找第一个同 ID 堆叠，
   * 多组同 ID 堆叠时实际扣减与指定索引（用户点击项）错位，现直接按索引定位
   */
  async function useItemAt(index: number): Promise<boolean> {
    if (!currentCharacterId.value) return false;

    const invItem = inventory.value[index];
    if (!invItem) return false;

    const itemTemplate = itemTemplates.value.get(invItem.itemId);
    if (!itemTemplate || !hasCapability(itemTemplate, 'usable')) return false;

    const characterStore = useCharacterStore();

    if (itemTemplate.levelRequirement && characterStore.level < itemTemplate.levelRequirement) {
      return false;
    }

    // P9-046 修复：遍历处理所有非 stat 效果（此前仅处理首个非 stat 效果）
    // P14-402 修复：先验证所有非 stat 效果是否可处理，再统一应用，避免部分效果应用后 return false 导致物品未消耗
    if (itemTemplate.kind === 'consumable') {
      const nonStatEffects = itemTemplate.effects.filter(e => e.type !== 'stat');
      // 预校验：所有非 stat 效果必须为可处理的类型
      for (const effect of nonStatEffects) {
        const { type, value, percentValue } = effect;
        const isSupported =
          (type === 'health_restore' && typeof value === 'number' && (value > 0 || (percentValue && percentValue > 0))) ||
          (type === 'mana_restore' && typeof value === 'number' && (value > 0 || (percentValue && percentValue > 0)));
        if (!isSupported) {
          if (import.meta.env.DEV) {
            console.warn(
              `[InventoryStore] 消耗品 ${itemTemplate.id} (${itemTemplate.name}) 的效果类型 ${type} 未被处理，已阻止消耗。`
            );
          }
          return false;
        }
      }
      // 全部通过校验后统一应用效果
      for (const effect of nonStatEffects) {
        const { type, value, percentValue } = effect;
        const numValue = typeof value === 'number' ? value : 0;
        if (type === 'health_restore') {
          const percentHeal = percentValue
            ? Math.floor(characterStore.maxHp * percentValue / 100)
            : 0;
          await characterStore.receiveHeal(numValue + percentHeal);
        } else if (type === 'mana_restore') {
          const percentHeal = percentValue
            ? Math.floor(characterStore.maxMana * percentValue / 100)
            : 0;
          await characterStore.changeMp(numValue + percentHeal);
        }
      }
    }

    const statBonus = computeStatBonus(itemTemplate);
    if (statBonus && Object.keys(statBonus).length > 0) {
      if (hasCapability(itemTemplate, 'attribute_potion')) {
        await characterStore.applyPotionBonus(statBonus);
      } else {
        if (import.meta.env.DEV) {
          console.warn(
            `[InventoryStore] 消耗品 ${itemTemplate.id} (${itemTemplate.name}) 配置了 stat 效果，` +
            `使用时将永久叠加到 bonusStats。建议改为 buff 系统实现临时增益。`
          );
        }
        await characterStore.applyBonus(statBonus);
      }
    }

    // P14-403 修复：效果应用含 await，期间背包可能被装备/丢弃/整理等流程改写，
    // 不可再直接用 await 前捕获的 index 与 count 落库。消耗前重新校验目标槽位身份，
    // 身份（itemId 或堆叠数）已变化则中止，避免扣错槽位或凭空多扣。
    const current = inventory.value[index];
    if (!current || current.itemId !== invItem.itemId || current.count !== invItem.count) {
      return false;
    }

    if (invItem.count > 1) {
      inventory.value = inventory.value.map((item, i) =>
        i === index ? { ...item, count: item.count - 1 } : item
      );
    } else {
      inventory.value = inventory.value.filter((_, i) => i !== index);
    }

    await persistInventory();
    // P9-054 修复：await 异步日志写入，避免 fire-and-forget
    await logItemUsed(itemTemplate.name);
    return true;
  }

  async function useItemByIndex(index: number): Promise<boolean> {
    if (index < 0 || index >= inventory.value.length) return false;
    // P14-908 修复：直接对指定索引的堆叠执行使用逻辑，不再转 itemId 后回退到第一个同 ID 堆叠
    return useItemAt(index);
  }

  return { useItem, useItemByIndex };
}
