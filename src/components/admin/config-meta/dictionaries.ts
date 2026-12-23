/**
 * @fileoverview 配置表字典映射
 * @description 字典值 → 中文翻译映射表，供列定义和表单字段共用。
 * @module admin/config-meta
 */

/** 单元格值类型（对齐 AdminTable.vue 中的 CellValue） */
export type CellValue = string | number | boolean | null | unknown[];

/** 阵营名称 */
export const FACTION_NAMES: Record<string, string> = {
  alliance: '光辉盟约', horde: '铁血盟约', neutral: '中立',
};

/** 属性名称 */
export const STAT_NAMES: Record<string, string> = {
  str: '力量', dex: '敏捷', con: '体质', int: '智力', wis: '感知', cha: '魅力',
};

/** 稀有度名称（与 src/config/inventory.ts 的 RARITY_CONFIG 保持一致） */
export const RARITY_NAMES: Record<string, string> = {
  common: '普通', uncommon: '优秀', rare: '稀有', epic: '史诗', legendary: '传说',
};

/** 物品类型名称 */
export const ITEM_TYPE_NAMES: Record<string, string> = {
  potion: '药水', scroll: '卷轴', food: '食物', material: '材料', quest: '任务物品', misc: '杂项',
};

/** 装备类型名称 */
export const EQUIP_TYPE_NAMES: Record<string, string> = {
  weapon: '武器', armor: '护甲',
};

/** 地点类型名称 */
export const LOCATION_TYPE_NAMES: Record<string, string> = {
  location: '地点', continent: '大陆',
};

/**
 * 任务类型名称
 *
 * P15-1050 修复：补齐 explore 项。QuestType 联合类型为 'kill' | 'collect' | 'explore'
 * （见 modules/quest/types.ts），且 config_quests 中存在探索类任务；字典缺项时列表列
 * 会退化为显示英文 key，与同列其他中文值口径不一致。
 */
export const QUEST_TYPE_NAMES: Record<string, string> = {
  kill: '击杀', collect: '收集', explore: '探索',
};

/** 技能类型名称 */
export const SKILL_TYPE_NAMES: Record<string, string> = {
  physical_damage: '物理伤害', magic_damage: '魔法伤害', health_restore: '生命恢复', mana_restore: '法力恢复',
  buff: '增益', debuff: '减益',
};

/** 商店类型名称 */
export const SHOP_TYPE_NAMES: Record<string, string> = {
  general: '杂货', potion: '药水', scroll: '卷轴', food: '食品', material: '材料',
};

/**
 * 套装分类名称
 *
 * P15-1050 修复：新增套装 category 字典。取值口径对齐
 * modules/equipment/setTypes.ts 的 SetCategory 联合类型（weapon_set / armor_set /
 * mixed_set / accessory_set），与 modules/admin/formFields.ts 中 category 下拉选项一致。
 * 现有种子数据（data/config_set_definitions.ts）全部为 armor_set，字典按完整枚举建映射，
 * 避免管理员通过表单新建其他分类后列表列直显英文 key。
 */
export const SET_CATEGORY_NAMES: Record<string, string> = {
  weapon_set: '武器套', armor_set: '护甲套', mixed_set: '混合套', accessory_set: '饰品套',
};

/**
 * 获取字典翻译，若未匹配则原样返回
 *
 * P15-1050 口径说明：shops.type / quests.type 在表单里是自由文本，管理员可直接写入
 * 中文标签（如"杂货"）或字典未收录的值（如 shops 的 equipment）。此类值在字典中查不到时
 * 必须原样返回，不能丢值也不能显示 undefined——原样展示既保留用户写入的中文标签，
 * 也让未收录的英文 key 可见以便补字典。调用方不得改成 `?? '-'` 之类的吞值写法。
 */
export function t(map: Record<string, string>, val: CellValue): string {
  if (val === null || val === undefined) return '-';
  return map[String(val)] ?? String(val);
}
