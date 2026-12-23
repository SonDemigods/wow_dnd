/**
 * @fileoverview 统一物品模板层纯函数服务
 * @description
 *   提供装备模板 → Item 格式的转换，以及普通物品与装备模板的合并逻辑。
 *   所有函数均为纯函数，无副作用，便于独立测试。
 *
 *   转换逻辑从 inventory/store.ts 第 152-171 行迁移而来（A1/G1 修复），
 *   使 inventory 模块不再感知装备模板的字段映射细节。
 *
 * @module item-template
 */
import type { Item } from './types';
import type { EquipmentItem } from '@/modules/equipment';

/**
 * 将装备模板转换为统一的 Item 格式
 *
 * P3.3 升级：EquipmentItem 已是 Item 判别联合的成员（kind='equipment'），
 * 不再需要"丢字段"转换。本函数现作为 identity 保留，供 mergeItemTemplates 调用，
 * 保持调用方接口不变。
 *
 * 旧版问题（plan.md T3）：显式丢弃 slots/classRestriction/setId，导致统一 Map 视图中
 * 装备退化为普通 Item，形成"双源数据"。判别联合彻底消除此问题——UI 通过
 * `item.kind === 'equipment'` 窄化即可安全访问全部装备专有字段。
 *
 * @param equip - 装备模板（EquipmentItem，已是 Item 联合成员）
 * @returns 统一物品格式（Item）
 */
export function convertEquipmentToItem(equip: EquipmentItem): Item {
  return equip;
}

/**
 * 合并普通物品模板与装备模板为统一的 Map
 *
 * 合并策略：
 * - 先插入普通物品模板，再插入装备模板
 * - ID 冲突时**装备模板优先**（P15-312 修复，原为普通物品优先）：
 *   config_equipment_items 是装备字段的权威来源，普通物品行不含 bonus/slots/grip，
 *   若保留普通物品会让同 ID 装备在统一视图里退化成不可装备的材料，
 *   属性加成与槽位信息静默丢失（后台脏数据 / 手改 config_items 即可触发）。
 *   选择"装备优先"而非"冲突上报"，是为了保持本文件的纯函数属性（不引入上报副作用），
 *   且装备模板覆盖普通物品是可预期的单向结果，无额外状态需要清理。
 * - 装备模板通过 convertEquipmentToItem 转换为 Item 格式后插入
 *
 * 此函数不修改入参数组，返回新的 Map 实例。
 *
 * @param items - 普通物品模板列表（来自 config_items 表）
 * @param equipment - 装备模板列表（来自 config_equipment_items 表）
 * @returns 合并后的 Map<itemId, Item>，key 为物品 ID，value 为统一 Item 格式
 */
export function mergeItemTemplates(items: Item[], equipment: EquipmentItem[]): Map<string, Item> {
  const map = new Map<string, Item>();
  // 第一步：普通物品模板先插入（无冲突条目保持原有顺序语义）
  items.forEach(item => map.set(item.id, item));
  // 第二步：装备模板插入，同名冲突时覆盖普通物品（P15-312：装备字段更完整、更权威）
  equipment.forEach(equip => map.set(equip.id, convertEquipmentToItem(equip)));
  return map;
}
