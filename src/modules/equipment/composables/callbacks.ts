/**
 * @fileoverview 装备回调类型定义（P3-155 拆分辅助文件）
 * @module equipment/composables
 */

/**
 * 入包选项（P18-022）
 *
 * 权威定义在 inventory 模块的 `types.ts`（`addItem` 的第 3 参），
 * 此处以结构等价的内联声明复用，避免 equipment → inventory 的跨模块类型依赖。
 * `skipCollectNotify: true` 表示本次入包不计入收集类任务进度。
 */
export type AddItemOptions = { skipCollectNotify?: boolean };

export type AddItemToInventoryCallback = (itemId: string, quantity: number, opts?: AddItemOptions) => number;
export type RemoveItemFromInventoryCallback = (itemId: string, quantity: number) => number;
