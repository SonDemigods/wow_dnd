/**
 * @fileoverview 装备穿卸操作 Composable（P3-155 拆分自 store.ts）
 * @description 提供装备/卸下装备的核心逻辑，含回滚保护。
 * @module equipment/composables
 */
import { useCharacterStore } from '@/modules/character/store';
import { useLogStore } from '@/modules/log/store';
import { generateLogId } from '@/modules/log/service';
import { errorReporter } from '@/utils/errorReport';
import {
  validateSlot, computeEquipBonus, canEquipItem, checkClassRestriction,
  SLOT_CONFIG, isSlotLockedByTwoHanded,
} from '../service';
import type { EquipmentState } from './useEquipmentState';
import type { EquipmentItem, EquipmentSlot, EquippedItem } from '../types';

export function useEquipmentOps(state: EquipmentState, setBonus: ReturnType<typeof import('./useSetBonus').useSetBonus>) {
  const { equipment, currentCharacterId, persist, persistError, getInventoryCallbacks } = state;

  async function removeBonusesFromSlot(slot: EquipmentSlot): Promise<void> {
    const eq = equipment.value[slot];
    if (!eq) return;
    const bonus = computeEquipBonus(eq.item);
    if (Object.keys(bonus).length > 0) {
      await useCharacterStore().removeBonus(bonus);
    }
  }

  async function applyBonusForSlot(slot: EquipmentSlot): Promise<void> {
    const eq = equipment.value[slot];
    if (!eq) return;
    const bonus = computeEquipBonus(eq.item);
    if (Object.keys(bonus).length > 0) {
      await useCharacterStore().applyBonus(bonus);
    }
  }

  async function doUnequip(slot: EquipmentSlot): Promise<EquippedItem | null> {
    const equippedItem = equipment.value[slot];
    if (!equippedItem) return null;

    const cb = getInventoryCallbacks();
    if (!cb.addItem()) {
      throw new Error('[EquipmentStore] inventoryAddItemCallback 未注入，无法卸下装备。请检查 GameBootstrap 初始化流程。');
    }

    // P12-012 修复：先尝试添加到背包，成功后再移除装备槽和属性加成，避免异常时装备丢失
    const added = cb.addItem()!(equippedItem.item.id, 1);
    if (added <= 0) {
      throw new Error(`[EquipmentStore] 背包已满，无法卸下「${equippedItem.item.name}」。请先清理背包。`);
    }

    await removeBonusesFromSlot(slot);
    equipment.value[slot] = null;
    return equippedItem;
  }

  async function equipItem(slot: EquipmentSlot, item: EquipmentItem): Promise<boolean> {
    if (!currentCharacterId.value) return false;
    if (!validateSlot(item, slot)) return false;
    if (slot === 'weapon2' && isSlotLockedByTwoHanded(equipment.value, 'weapon2')) return false;

    const characterStore = useCharacterStore();
    if (item.levelRequirement && characterStore.level < item.levelRequirement) return false;
    if (!checkClassRestriction(item, characterStore.classId)) return false;

    const cb = getInventoryCallbacks();
    if (!cb.removeItem()) {
      console.warn('[EquipmentStore] inventoryRemoveItemCallback 未注入，无法装备物品。');
      return false;
    }
    const removed = cb.removeItem()!(item.id, 1);
    if (removed <= 0) return false;

    let previousEquipped: EquippedItem | null = null;
    // P10-003 修复：暂存自动卸下的 weapon2，用于失败回滚时恢复
    let unequippedWeapon2: EquippedItem | null = null;
    try {
      previousEquipped = await doUnequip(slot);
      // P8-015 修复：双手武器装 weapon1 时，先卸下 weapon2 残留装备
      if (item.grip === 'two_handed' && slot === 'weapon1' && equipment.value.weapon2) {
        unequippedWeapon2 = await doUnequip('weapon2');
      }
    } catch (e) {
      console.error('[EquipmentStore] equipItem 卸下旧装备失败，回滚已移除的物品:', e);
      if (cb.addItem()) cb.addItem()!(item.id, 1);
      // P9-029 修复：若 previousEquipped 已被卸下（doUnequip 成功但后续 weapon2 卸下失败），
      // 需重新装备 previousEquipped 到原槽位并恢复 bonus
      if (previousEquipped) {
        if (cb.removeItem()) cb.removeItem()!(previousEquipped.item.id, 1);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：若有 weapon2 被卸下，也恢复
      if (unequippedWeapon2) {
        if (cb.removeItem()) cb.removeItem()!(unequippedWeapon2.item.id, 1);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      // P14-308 修复：与其他 3 个失败回滚分支一致，补充 flushPersist
      if (cb.flushPersist()) await cb.flushPersist()!();
      return false;
    }

    equipment.value[slot] = { item, equippedAt: Date.now() };

    try {
      const newBonus = computeEquipBonus(item);
      if (Object.keys(newBonus).length > 0) {
        await characterStore.applyBonus(newBonus);
      }
    } catch (e) {
      console.error('[EquipmentStore] equipItem applyBonus 失败，回滚装备状态:', e);
      equipment.value[slot] = null;
      if (cb.addItem()) cb.addItem()!(item.id, 1);
      if (previousEquipped) {
        if (cb.removeItem()) cb.removeItem()!(previousEquipped.item.id, 1);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：恢复 weapon2
      if (unequippedWeapon2) {
        if (cb.removeItem()) cb.removeItem()!(unequippedWeapon2.item.id, 1);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      // P7-013 修复：回滚后调用 flushPersist，与其他回滚分支保持一致
      if (cb.flushPersist()) await cb.flushPersist()!();
      return false;
    }

    // P6-053 修复：reapplySetBonuses 纳入 try-catch，失败时回滚装备状态
    try {
      await setBonus.reapplySetBonuses();
    } catch (e) {
      console.error('[EquipmentStore] equipItem reapplySetBonuses 失败，回滚装备状态:', e);
      errorReporter.report(e, 'manual', {
        context: '套装重算失败，已回滚装备状态', characterId: currentCharacterId.value,
      });
      try {
        const newBonus = computeEquipBonus(item);
        if (Object.keys(newBonus).length > 0) await useCharacterStore().removeBonus(newBonus);
      } catch (rollbackErr) {
        console.error('[EquipmentStore] equipItem 回滚新装备 bonus 失败:', rollbackErr);
      }
      equipment.value[slot] = null;
      if (cb.addItem()) cb.addItem()!(item.id, 1);
      if (previousEquipped) {
        if (cb.removeItem()) cb.removeItem()!(previousEquipped.item.id, 1);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：恢复 weapon2
      if (unequippedWeapon2) {
        if (cb.removeItem()) cb.removeItem()!(unequippedWeapon2.item.id, 1);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      // P11-103 修复：回滚装备后重算套装 bonus，与 unequipItem 回滚一致
      await setBonus.reapplySetBonuses();
      if (cb.flushPersist()) await cb.flushPersist()!();
      return false;
    }

    try {
      await persist();
    } catch (persistErr) {
      console.error('[EquipmentStore] equipItem persist 失败，回滚装备状态:', persistErr);
      persistError.value = persistErr instanceof Error ? persistErr.message : String(persistErr);
      errorReporter.report(persistErr, 'manual', {
        context: '装备持久化失败，已回滚装备和背包状态', characterId: currentCharacterId.value,
      });
      try {
        const newBonus = computeEquipBonus(item);
        if (Object.keys(newBonus).length > 0) await useCharacterStore().removeBonus(newBonus);
      } catch (rollbackErr) {
        console.error('[EquipmentStore] equipItem 回滚新装备 bonus 失败:', rollbackErr);
      }
      equipment.value[slot] = null;
      if (cb.addItem()) cb.addItem()!(item.id, 1);
      if (previousEquipped) {
        if (cb.removeItem()) cb.removeItem()!(previousEquipped.item.id, 1);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：恢复 weapon2
      if (unequippedWeapon2) {
        if (cb.removeItem()) cb.removeItem()!(unequippedWeapon2.item.id, 1);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      await setBonus.reapplySetBonuses();
      if (cb.flushPersist()) await cb.flushPersist()!();
      return false;
    }

    useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'item',
      message: `装备了：${item.name}（${SLOT_CONFIG[slot].name}）`, icon: 'game-icons:crossed-swords'
    });
    return true;
  }

  async function unequipItem(slot: EquipmentSlot): Promise<EquippedItem | null> {
    if (!currentCharacterId.value) return null;
    const equippedItem = await doUnequip(slot);
    if (!equippedItem) return null;

    // P7-003 修复：reapplySetBonuses 纳入 try-catch，与 equipItem 保持一致
    try {
      await setBonus.reapplySetBonuses();
    } catch (e) {
      console.error('[EquipmentStore] unequipItem reapplySetBonuses 失败:', e);
      errorReporter.report(e, 'manual', {
        context: '套装重算失败（卸下装备），尝试回滚装备状态', characterId: currentCharacterId.value,
      });
      const cb = getInventoryCallbacks();
      if (cb.removeItem()) cb.removeItem()!(equippedItem.item.id, 1);
      equipment.value[slot] = equippedItem;
      try { await applyBonusForSlot(slot); } catch (rollbackErr) {
        console.error('[EquipmentStore] unequipItem 回滚装备 bonus 失败:', rollbackErr);
      }
      await setBonus.reapplySetBonuses();
      if (cb.flushPersist()) await cb.flushPersist()!();
      return null;
    }

    try {
      await persist();
    } catch (persistErr) {
      console.error('[EquipmentStore] unequipItem persist 失败，回滚装备状态:', persistErr);
      persistError.value = persistErr instanceof Error ? persistErr.message : String(persistErr);
      errorReporter.report(persistErr, 'manual', {
        context: '装备持久化失败，已回滚装备状态', characterId: currentCharacterId.value,
      });
      const cb = getInventoryCallbacks();
      if (cb.removeItem()) cb.removeItem()!(equippedItem.item.id, 1);
      equipment.value[slot] = equippedItem;
      try { await applyBonusForSlot(slot); } catch (rollbackErr) {
        console.error('[EquipmentStore] unequipItem 回滚装备 bonus 失败:', rollbackErr);
      }
      await setBonus.reapplySetBonuses();
      if (cb.flushPersist()) await cb.flushPersist()!();
      return null;
    }

    useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'item',
      message: `卸下了：${equippedItem.item.name}`, icon: 'game-icons:armor-downgrade'
    });
    return equippedItem;
  }

  function canEquip(item: EquipmentItem, slot?: EquipmentSlot): boolean {
    const characterStore = useCharacterStore();
    if (item.levelRequirement && characterStore.level < item.levelRequirement) return false;
    if (!checkClassRestriction(item, characterStore.classId)) return false;
    if (slot) {
      if (!validateSlot(item, slot)) return false;
      // P8-015 修复：双手武器装 weapon1 时自动卸下 weapon2，不再阻止装备
      if (slot === 'weapon2' && isSlotLockedByTwoHanded(equipment.value, 'weapon2')) return false;
      return true;
    }
    return canEquipItem(item, equipment.value).canEquip;
  }

  function isSlotLocked(slot: EquipmentSlot): boolean {
    return isSlotLockedByTwoHanded(equipment.value, slot);
  }

  return { equipItem, unequipItem, canEquip, isSlotLocked };
}
