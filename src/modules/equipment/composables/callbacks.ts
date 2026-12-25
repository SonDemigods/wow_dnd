/**
 * @fileoverview 装备回调类型定义（P3-155 拆分辅助文件）
 * @module equipment/composables
 */

/**
 * 入包选项（P18-022 / C3）
 *
 * 权威定义在 inventory 模块的 `types.ts`（`addItem` 的第 3 参），
 * 此处以结构等价的内联声明复用，避免 equipment → inventory 的跨模块类型依赖。
 * `skipCollectNotify: true` 表示本次入包不计入收集类任务进度；
 * `instance` 用于卸下装备时把同一 instanceId + 附魔快照搬回背包（C3 / DES-002）。
 */
export type AddItemOptions = {
  skipCollectNotify?: boolean;
  instance?: import('@/modules/enchant/types').EquipmentInstanceMeta | null;
};

export type AddItemToInventoryCallback = (itemId: string, quantity: number, opts?: AddItemOptions) => number;
export type RemoveItemFromInventoryCallback = (itemId: string, quantity: number) => number;
/** C3：按槽位移除（附魔装备必须按槽位取，itemId 不唯一） */
export type RemoveItemByIndexFromInventoryCallback = (index: number) => number;
/** C3：按实例移除（回滚已附魔装备时精确到实例） */
export type RemoveItemByInstanceFromInventoryCallback = (instanceId: string) => number;
