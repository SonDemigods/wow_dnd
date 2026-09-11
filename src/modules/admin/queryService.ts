/**
 * @fileoverview 管理后台查询服务
 * @description 收口控制台命令模块对 enemy/boss/inventory/equipment DbService 的直接依赖
 *              （CHR-5 修复），统一管理后台的数据查询入口。
 *
 * ## 职责边界
 *
 * - **输入**：物品 ID、敌人 ID 等查询参数
 * - **输出**：模板数据或列表
 * - **内部**：聚合调用 enemy/boss/inventory/equipment 各模块 DbService 的查询方法
 * - **不负责**：数据写入操作（写入仍通过各模块 Store Action，确保业务校验）
 *
 * ## 设计原则
 *
 * - 管理后台不直接访问 DbService，避免绕过 Store 的业务校验
 * - 查询类操作通过本服务聚合，减少 console.ts 的跨模块 import
 * - 服务层无状态，仅聚合查询，不持有缓存（缓存由 modules/item-template 的 unifiedItemTemplateCache 负责）
 *
 * @module admin
 */
import { enemyDbService } from '@/modules/enemy';
import { bossDbService } from '@/modules/boss';
import { inventoryDbService } from '@/modules/inventory';
import { equipmentDbService } from '@/modules/equipment';
import type { Item } from '@/modules/inventory';
import type { EquipmentItem } from '@/modules/equipment';
import type { EnemyData } from '@/modules/enemy';
import type { BossTemplate } from '@/modules/boss';
import { errorReporter } from '@/utils/errorReport';

/**
 * 管理后台查询服务
 *
 * 将控制台命令对物品/敌人/Boss 模板的查询统一收口，
 * 消除 console.ts 对 4 个模块 DbService 的直接依赖。
 */
export class AdminQueryService {
  // ========================================================================
  // 物品模板查询
  // ========================================================================

  /**
   * 查询所有物品模板（消耗品 + 装备）
   *
   * 用于 `item` 命令无参数时列出所有可用物品。
   *
   * @returns 包含消耗品列表和装备列表的对象
   *
   * @see inventoryDbService.getAllItemTemplates
   * @see equipmentDbService.getAllEquipmentTemplates
   */
  async queryAllItemTemplates(): Promise<{
    items: Item[];
    equipments: EquipmentItem[];
  }> {
    try {
      const [items, equipments] = await Promise.all([
        inventoryDbService.getAllItemTemplates(),
        equipmentDbService.getAllEquipmentTemplates(),
      ]);
      return { items, equipments };
    } catch (error) {
      // P10-026 修复：查询失败时不抛出，记录错误并返回空列表
      console.error('[AdminQueryService] queryAllItemTemplates 失败:', error);
      errorReporter.report(error, 'manual', {
        context: 'AdminQueryService.queryAllItemTemplates 查询所有物品模板失败',
      });
      return { items: [], equipments: [] };
    }
  }

  /**
   * 查询单个物品模板（并行查询消耗品与装备表，选择命中结果）
   *
   * 用于 `item` 命令添加物品时按 ID 查找模板。
   * P3-120 修复：原实现先查消耗品未命中再查装备（串行），改为 Promise.all 并行查询两表，
   * 降低查询延迟；消耗品优先级高于装备（同时命中时返回消耗品）。
   *
   * @param itemId - 物品 ID
   * @returns 物品模板和类型标识，未找到时返回 null
   *
   * @see inventoryDbService.getItemTemplate
   * @see equipmentDbService.getEquipmentTemplate
   */
  async queryItemTemplate(
    itemId: string
  ): Promise<{ type: 'item'; data: Item } | { type: 'equipment'; data: EquipmentItem } | null> {
    // P3-120 修复：并行查询消耗品与装备表，避免串行等待。
    // P13-022 修复：改用 allSettled。Promise.all 下任一表读失败即整体 reject，
    // 另一张表已成功的命中被丢弃 → 单表故障时 item 命令对所有物品都报"未找到"。
    // allSettled 保留可用一侧的结果，失败侧单独上报。
    try {
      const [itemResult, equipResult] = await Promise.allSettled([
        inventoryDbService.getItemTemplate(itemId),
        equipmentDbService.getEquipmentTemplate(itemId),
      ]);
      if (itemResult.status === 'rejected') {
        console.error(`[AdminQueryService] queryItemTemplate(${itemId}) 消耗品表查询失败:`, itemResult.reason);
        errorReporter.report(itemResult.reason, 'manual', {
          context: `AdminQueryService.queryItemTemplate(${itemId}) 查询消耗品模板失败`,
        });
      }
      if (equipResult.status === 'rejected') {
        console.error(`[AdminQueryService] queryItemTemplate(${itemId}) 装备表查询失败:`, equipResult.reason);
        errorReporter.report(equipResult.reason, 'manual', {
          context: `AdminQueryService.queryItemTemplate(${itemId}) 查询装备模板失败`,
        });
      }
      const lootItem = itemResult.status === 'fulfilled' ? itemResult.value : null;
      const equipItem = equipResult.status === 'fulfilled' ? equipResult.value : null;

      // 同时命中时消耗品优先（与原串行逻辑的返回顺序保持一致）
      if (lootItem) {
        return { type: 'item', data: lootItem };
      }
      if (equipItem) {
        return { type: 'equipment', data: equipItem };
      }

      return null;
    } catch (error) {
      // P10-026 修复：查询失败时不抛出，记录错误并返回 null
      console.error(`[AdminQueryService] queryItemTemplate(${itemId}) 失败:`, error);
      errorReporter.report(error, 'manual', {
        context: `AdminQueryService.queryItemTemplate(${itemId}) 查询物品模板失败`,
      });
      return null;
    }
  }

  // ========================================================================
  // 敌人模板查询
  // ========================================================================

  /**
   * 查询所有敌人模板（普通怪物 + Boss）
   *
   * 用于 `spawn` 命令无参数时列出所有可用敌人。
   *
   * @returns 包含普通怪物列表和 Boss 列表的对象
   *
   * @see enemyDbService.getAllEnemyTemplates
   * @see bossDbService.getAllBossTemplates
   */
  async queryAllEnemyTemplates(): Promise<{
    mobs: EnemyData[];
    bosses: BossTemplate[];
  }> {
    try {
      const [mobs, bosses] = await Promise.all([
        enemyDbService.getAllEnemyTemplates(),
        bossDbService.getAllBossTemplates(),
      ]);
      return { mobs, bosses };
    } catch (error) {
      // P10-026 修复：查询失败时不抛出，记录错误并返回空列表
      console.error('[AdminQueryService] queryAllEnemyTemplates 失败:', error);
      errorReporter.report(error, 'manual', {
        context: 'AdminQueryService.queryAllEnemyTemplates 查询所有敌人模板失败',
      });
      return { mobs: [], bosses: [] };
    }
  }
}

/** 管理后台查询服务单例 */
export const adminQueryService = new AdminQueryService();
