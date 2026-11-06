/**
 * @fileoverview 装备穿卸操作 Composable（P3-155 拆分自 store.ts）
 * @description 提供装备/卸下装备的核心逻辑，含回滚保护。
 * @module equipment/composables
 */
import { useCharacterStore } from '@/modules/character';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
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

    // P15-212 修复：调整 P12-012 的顺序 —— 先移除属性加成并清空装备槽，再把装备放回背包。
    // 原顺序（先 addItem）一旦后续 removeBonus 抛错，调用方回滚需要"从背包取回该装备"，
    // 取回失败即出现同一件装备同时存在于背包与装备槽的双重持有；现顺序下装备槽是唯一事实来源：
    // addItem 失败（背包满等）时把装备装回槽位并恢复加成，状态与卸下前完全一致。
    await removeBonusesFromSlot(slot);
    equipment.value[slot] = null;

    // P18-022 修复：卸下装备只是把同一件装备从装备槽搬回背包，不是新增来源，
    // 传 skipCollectNotify 阻止其推进收集类任务进度（否则可零成本穿卸无限刷收集）
    const added = cb.addItem()!(equippedItem.item.id, 1, { skipCollectNotify: true });
    if (added <= 0) {
      equipment.value[slot] = equippedItem;
      try {
        await applyBonusForSlot(slot);
      } catch (rollbackErr) {
        console.error('[EquipmentStore] doUnequip 回滚装备 bonus 失败:', rollbackErr);
      }
      errorReporter.report(new Error('背包已满，卸下操作已回滚，装备保留在槽位'), 'manual', {
        context: '卸下装备失败（背包已满）', slot, itemId: equippedItem.item.id,
      });
      throw new Error(`[EquipmentStore] 背包已满，无法卸下「${equippedItem.item.name}」。请先清理背包。`);
    }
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
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true });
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
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true });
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
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true });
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
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true });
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
    // P15-218 修复：双手武器占用主手时副手处于锁定状态（正常流程下副手必为空）。
    // 导入存档 / 异常构造出的"主手双手武器 + 副手有装备"若允许单独卸下副手，
    // 会绕过双手武器占两槽的约束，故与 equipItem 的 P8-207 拦截保持一致：拒绝该操作，
    // 调用方（UI）需先卸下主手双手武器，副手才会解锁并可正常卸下。
    if (slot === 'weapon2' && isSlotLockedByTwoHanded(equipment.value, 'weapon2')) {
      console.warn('[EquipmentStore] 副手被主手双手武器锁定，拒绝单独卸下 weapon2，请先卸下主手武器。');
      return null;
    }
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
