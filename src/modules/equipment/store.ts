/**
 * @fileoverview 装备模块状态管理（Pinia Store — 组合入口）
 * @description P3-155 拆分后，Store 仅负责组合各 composable 并暴露扁平公共 API。
 *              状态/持久化/初始化在 useEquipmentState，套装计算在 useSetBonus，
 *              装备穿卸在 useEquipmentOps。
 * @module equipment
 */
import { defineStore } from 'pinia';
import { useEquipmentState, setInventoryCallbacks, clearInventoryCallbacks } from './composables/useEquipmentState';
import { useSetBonus } from './composables/useSetBonus';
import { useEquipmentOps } from './composables/useEquipmentOps';

// 重新导出回调管理函数（供 GameBootstrap 调用）
export { setInventoryCallbacks, clearInventoryCallbacks };

export const useEquipmentStore = defineStore('equipment', () => {
  const state = useEquipmentState();
  const setBonus = useSetBonus(state);
  const ops = useEquipmentOps(state, setBonus);

  async function initialize(characterId: string): Promise<void> {
    await state.initialize(characterId);
    // P9-006 修复：角色加载时对齐 diff 基线，不重复 applyBonus（bonusStats 已从 DB 恢复）
    // P19-016 修复：有落库快照时改走快照 diff，后台改套装档位数值后读档可双向自愈；
    // 无快照的旧存档在 restoreAppliedBonuses 内回退为上面这条「只对齐基线」的旧口径
    await setBonus.restoreAppliedBonuses();
  }

  // P15-214 修复：删除 Store 层零调用方的 reset（useEquipmentState 内的第二套实现已一并删除）。
  // 两套 reset 在"套装加成移除方式"和"是否清空模板缓存"上分叉，任一侧修补都会让另一侧静默带病；
  // 登出 / 角色切换的状态清理由 clearState（GameBootstrap.dispose）承担，装备本身仍归属各角色存档。

  return {
    // 状态
    equipment: state.equipment,
    equipmentTemplates: state.equipmentTemplates,
    currentCharacterId: state.currentCharacterId,
    isLoading: state.isLoading,
    persistError: state.persistError,

    // 计算属性
    totalStats: state.totalStats,
    equippedCount: state.equippedCount,
    slotList: state.slotList,
    weaponSlots: state.weaponSlots,
    armorSlots: state.armorSlots,
    activeSetBonuses: state.activeSetBonuses,
    // C3：附魔战斗词条第四来源
    equippedEnchantModifiers: state.equippedEnchantModifiers,

    // 生命周期
    initialize,
    clearState: state.clearState,

    // 装备操作
    equipItem: ops.equipItem,
    unequipItem: ops.unequipItem,

    // 查询
    getEquipment: state.getEquipment,
    getEquippedItem: state.getEquippedItem,
    // P20-032①：`canEquip` 死 API 已删除（组件层零引用，穿戴门禁由 equipItem 内部逐条校验）
    isSlotLocked: ops.isSlotLocked,
    getEquipmentTemplate: state.getEquipmentTemplate,

    // 模板管理（P15-211：removeEquipmentTemplate 为零调用方死代码，已随 state 层一并删除）
    addEquipmentTemplate: state.addEquipmentTemplate,
  };
});
