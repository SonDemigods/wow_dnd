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
  validateSlot, computeEquipBonusWithEnchant, checkEquipWearable,
  SLOT_CONFIG, isSlotLockedByTwoHanded,
} from '../service';
import type { EquipmentState } from './useEquipmentState';
import type { EquipResult, EquipmentItem, EquipmentSlot, EquippedItem } from '../types';
import type { EquipmentInstanceMeta } from '@/modules/enchant/types';
import { ensureInstanceId } from '@/modules/enchant/service';

/** P21-036：构造穿戴失败结果（reason 为可直接展示给玩家的中文原因） */
function rejectEquip(reason: string): EquipResult {
  return { success: false, reason };
}

export function useEquipmentOps(state: EquipmentState, setBonus: ReturnType<typeof import('./useSetBonus').useSetBonus>) {
  const { equipment, currentCharacterId, persist, persistError, getInventoryCallbacks } = state;

  /**
   * 从背包精确取回一件"刚被卸下"的装备（C3）
   *
   * 优先按实例 ID 定位；旧档无实例时退回 itemId 语义（与 C3 之前行为一致）。
   */
  function takeBackFromInventory(target: EquippedItem | null): void {
    if (!target) return;
    const cb = getInventoryCallbacks();
    const byInstance = cb.removeItemByInstance();
    const instanceId = target.instance?.instanceId;
    if (instanceId && byInstance && byInstance(instanceId) > 0) return;
    cb.removeItem()?.(target.item.id, 1);
  }

  async function removeBonusesFromSlot(slot: EquipmentSlot): Promise<void> {
    const eq = equipment.value[slot];
    if (!eq) return;
    const bonus = computeEquipBonusWithEnchant(eq.item, eq.instance?.enchant);
    if (Object.keys(bonus).length > 0) {
      await useCharacterStore().removeBonus(bonus);
    }
  }

  async function applyBonusForSlot(slot: EquipmentSlot): Promise<void> {
    const eq = equipment.value[slot];
    if (!eq) return;
    // C3：装备 + 附魔合并后进 bonusStats，附魔不得绕过白名单单写一条路径
    const bonus = computeEquipBonusWithEnchant(eq.item, eq.instance?.enchant);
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
    const added = cb.addItem()!(equippedItem.item.id, 1, {
      skipCollectNotify: true,
      // C3：实例与附魔随件回包；老档无实例时保持旧调用形状
      ...(equippedItem.instance ? { instance: equippedItem.instance } : {}),
    });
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

  async function equipItem(
    slot: EquipmentSlot,
    item: EquipmentItem,
    opts?: { index?: number; instance?: EquipmentInstanceMeta | null }
  ): Promise<EquipResult> {
    if (!currentCharacterId.value) return rejectEquip('尚未选择角色，无法装备');
    if (!validateSlot(item, slot)) return rejectEquip(`「${item.name}」无法装备到${SLOT_CONFIG[slot].name}`);
    if (slot === 'weapon2' && isSlotLockedByTwoHanded(equipment.value, 'weapon2')) {
      return rejectEquip('副手槽被双手武器占用，请先卸下双手武器');
    }

    const characterStore = useCharacterStore();
    // P21-036：等级 / 职业两条门禁走 service.checkEquipWearable 单源判定，
    // 并把具体原因回传给 UI 直显（修复前四条门禁一律 return false，UI 只能猜）
    const rejection = checkEquipWearable(item, {
      level: characterStore.level,
      classId: characterStore.classId,
    });
    if (rejection) {
      return rejectEquip(rejection.reason === 'level'
        ? `「${item.name}」需要等级 ${rejection.requiredLevel}，当前等级 ${characterStore.level}`
        : `「${item.name}」限定职业可穿戴，你当前的职业「${characterStore.className}」无法穿戴`);
    }

    const cb = getInventoryCallbacks();
    if (!cb.removeItem()) {
      console.warn('[EquipmentStore] inventoryRemoveItemCallback 未注入，无法装备物品。');
      return rejectEquip('装备功能尚未就绪，请稍后重试');
    }

    // C3 / DES-002：实例随装备一起进槽位；老档条目无实例时惰性分配
    const taken = new Set<string>();
    for (const eq of Object.values(equipment.value)) {
      if (eq?.instance?.instanceId) taken.add(eq.instance.instanceId);
    }
    const instance: EquipmentInstanceMeta | null = opts?.instance
      ? {
          instanceId: ensureInstanceId(opts.instance.instanceId, taken),
          enchant: opts.instance.enchant ?? null,
        }
      : null;

    // 按槽位取出（附魔装备 itemId 不唯一）；无索引时退回 itemId 语义
    const removeByIndex = cb.removeItemByIndex();
    const removed = opts?.index !== undefined && removeByIndex
      ? removeByIndex(opts.index)
      : cb.removeItem()!(item.id, 1);
    if (removed <= 0) return rejectEquip(`背包中已没有「${item.name}」`);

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
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true, ...(instance ? { instance } : {}) });
      // P9-029 修复：若 previousEquipped 已被卸下（doUnequip 成功但后续 weapon2 卸下失败），
      // 需重新装备 previousEquipped 到原槽位并恢复 bonus
      if (previousEquipped) {
        takeBackFromInventory(previousEquipped);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：若有 weapon2 被卸下，也恢复
      if (unequippedWeapon2) {
        takeBackFromInventory(unequippedWeapon2);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      // P14-308 修复：与其他 3 个失败回滚分支一致，补充 flushPersist
      if (cb.flushPersist()) await cb.flushPersist()!();
      return rejectEquip('装备失败（旧装备未能卸下），已回滚，请重试');
    }

    equipment.value[slot] = instance
      ? { item, equippedAt: Date.now(), instance }
      : { item, equippedAt: Date.now() };

    try {
      const newBonus = computeEquipBonusWithEnchant(item, instance?.enchant);
      if (Object.keys(newBonus).length > 0) {
        await characterStore.applyBonus(newBonus);
      }
    } catch (e) {
      console.error('[EquipmentStore] equipItem applyBonus 失败，回滚装备状态:', e);
      equipment.value[slot] = null;
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true, ...(instance ? { instance } : {}) });
      if (previousEquipped) {
        takeBackFromInventory(previousEquipped);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：恢复 weapon2
      if (unequippedWeapon2) {
        takeBackFromInventory(unequippedWeapon2);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      // P7-013 修复：回滚后调用 flushPersist，与其他回滚分支保持一致
      if (cb.flushPersist()) await cb.flushPersist()!();
      return rejectEquip('装备失败（属性加成未能生效），已回滚，请重试');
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
        const newBonus = computeEquipBonusWithEnchant(item, instance?.enchant);
        if (Object.keys(newBonus).length > 0) await useCharacterStore().removeBonus(newBonus);
      } catch (rollbackErr) {
        console.error('[EquipmentStore] equipItem 回滚新装备 bonus 失败:', rollbackErr);
      }
      equipment.value[slot] = null;
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true, ...(instance ? { instance } : {}) });
      if (previousEquipped) {
        takeBackFromInventory(previousEquipped);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：恢复 weapon2
      if (unequippedWeapon2) {
        takeBackFromInventory(unequippedWeapon2);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      // P11-103 修复：回滚装备后重算套装 bonus，与 unequipItem 回滚一致
      await setBonus.reapplySetBonuses();
      if (cb.flushPersist()) await cb.flushPersist()!();
      return rejectEquip('装备失败（套装加成重算异常），已回滚，请重试');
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
        const newBonus = computeEquipBonusWithEnchant(item, instance?.enchant);
        if (Object.keys(newBonus).length > 0) await useCharacterStore().removeBonus(newBonus);
      } catch (rollbackErr) {
        console.error('[EquipmentStore] equipItem 回滚新装备 bonus 失败:', rollbackErr);
      }
      equipment.value[slot] = null;
      // P18-022：回滚入包同样不计入收集进度
      if (cb.addItem()) cb.addItem()!(item.id, 1, { skipCollectNotify: true, ...(instance ? { instance } : {}) });
      if (previousEquipped) {
        takeBackFromInventory(previousEquipped);
        equipment.value[slot] = previousEquipped;
        try { await applyBonusForSlot(slot); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚旧装备 bonus 失败:', rollbackErr);
        }
      }
      // P10-003 修复：恢复 weapon2
      if (unequippedWeapon2) {
        takeBackFromInventory(unequippedWeapon2);
        equipment.value.weapon2 = unequippedWeapon2;
        try { await applyBonusForSlot('weapon2'); } catch (rollbackErr) {
          console.error('[EquipmentStore] equipItem 回滚 weapon2 bonus 失败:', rollbackErr);
        }
      }
      await setBonus.reapplySetBonuses();
      if (cb.flushPersist()) await cb.flushPersist()!();
      return rejectEquip('装备失败（进度未能保存），已回滚，请重试');
    }

    useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'item',
      message: `装备了：${item.name}（${SLOT_CONFIG[slot].name}）`, icon: 'game-icons:crossed-swords'
    });
    return { success: true };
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
      takeBackFromInventory(equippedItem);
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
      takeBackFromInventory(equippedItem);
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

  /**
   * P20-032① 删除的死 API：`canEquip(item, slot?)`
   *
   * 经 `equipment/store.ts` 导出后组件层零引用——`InventoryPopup` 的穿戴门禁是自己
   * 查 `template.slots` + `isSlotLocked` 后调用 `equipItem`，真正的校验在 `equipItem`
   * 内部逐条执行（职业 / 等级 / 槽位 / 双手锁定 / 背包装备栏）。这一层不仅没人用，
   * 其「不传 slot」分支还依赖 `service.canEquipItem` 的「所有兼容槽位已满 → 不可装备」，
   * 与 `equipItem` 的替换装备语义相反。删除以免后续改动落到不生效的分支上；
   * `isSlotLocked` 保留（UI 渲染锁定遮罩在用）。
   */

  function isSlotLocked(slot: EquipmentSlot): boolean {
    return isSlotLockedByTwoHanded(equipment.value, slot);
  }

  return { equipItem, unequipItem, isSlotLocked };
}
