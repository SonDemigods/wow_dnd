/**
 * @fileoverview 统一物品模板层数据聚合
 * @description
 *   聚合 config_items（普通物品）与 config_equipment_items（装备）两表的查询，
 *   消除 inventory 模块对 equipment DbService 的直接依赖（A1/G1 修复）。
 *
 *   依赖方向：item-template → modules/db（仅数据层叶子，单向，无循环）
 *   本模块是 inventory 与 equipment 之间的只读聚合层，不持有任何写入逻辑。
 *
 * @module item-template
 */
// ARCH-7 说明：item-template 作为聚合层，不走 @/modules/inventory 公共入口——
// 入口会拉入 Store 层形成循环依赖（inventory/store → item-template → inventory/index → inventory/store）。
// P17-018 修复：改经 @/modules/db 公共 DbService 聚合入口引用 inventory/equipment 的
// 数据层单例，item-template 目录不再静态指向 inventory/equipment 目录，目录级互指环消除。
// 依赖方向：item-template → modules/db（仅数据层叶子，单向）。
import { inventoryDbService, equipmentDbService } from '@/modules/db';
import type { Item } from './types';
import type { EquipmentItem } from '../equipment/types';

/**
 * 统一物品模板数据层服务
 *
 * 聚合普通物品模板（config_items）与装备模板（config_equipment_items）的查询。
 * 本类仅提供原始数据查询，类型转换与合并逻辑由 service.ts 提供，
 * 保持数据层与服务层的职责分离。
 */
export class ItemTemplateDbService {
  /**
   * 获取全部普通物品模板（config_items 表）
   *
   * 委托 inventoryDbService，保持单一数据来源。
   * 返回的 Item 列表包含 effect/consumable/template 等消耗品字段。
   */
  async getAllItemTemplates(): Promise<Item[]> {
    return await inventoryDbService.getAllItemTemplates();
  }

  /**
   * 获取全部装备模板（config_equipment_items 表，原始 EquipmentItem 格式）
   *
   * 委托 equipmentDbService 查询装备模板。
   * 保留原始 EquipmentItem 格式，供需要装备专有字段（slots/classRestriction/setId）
   * 的调用方使用，以及供 service.ts 的 convertEquipmentToItem 转换。
   */
  async getAllEquipmentTemplates(): Promise<EquipmentItem[]> {
    return await equipmentDbService.getAllEquipmentTemplates();
  }
}

/** 统一物品模板数据层单例 */
export const itemTemplateDbService = new ItemTemplateDbService();
