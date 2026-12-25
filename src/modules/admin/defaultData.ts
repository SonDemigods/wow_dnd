/**
 * @fileoverview 配置表默认数据映射
 * @description 将 config_*.ts 源文件中的静态常量映射到对应的 Dexie 表名，
 *              供"单表重置默认值"功能使用。
 *
 * 注意：config_skills 表的默认数据需要从 CLASS_ABILITIES + MONSTER_ABILITIES
 * 展平为 SkillTemplateStorage 格式，与 initializer.ts 的 initSkillTemplates 逻辑一致。
 * @module admin
 */

// 直接 import 静态常量
import { FACTIONS } from '@/data/config_factions';
import { RACES } from '@/data/config_races';
import { CLASSES } from '@/data/config_classes';
import { CONTINENTS, LOCATIONS } from '@/data/config_locations';
import { LOOT_ITEMS } from '@/data/config_items';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { SET_PARTS } from '@/data/config_set_parts';
import { MOBS } from '@/data/config_mobs';
import { BOSSES } from '@/data/config_bosses';
import { QUESTS } from '@/data/config_quests';
import { CLASS_ABILITIES, MONSTER_ABILITIES } from '@/data/config_skills';
import { SHOPS } from '@/data/config_shops';
import { CLASS_PASSIVES } from '@/data/config_class_passives';
import { CLASS_TALENT_TREES } from '@/data/config_class_talents';
import { SET_DEFINITIONS } from '@/data/config_set_definitions';
// C3：附魔 / 分解配置默认值
import { ENCHANT_DEFINITIONS } from '@/data/config_enchant_definitions';
import { DECONSTRUCT_RULES } from '@/data/config_deconstruct_rules';

/** 技能默认数据：从 CLASS_ABILITIES + MONSTER_ABILITIES 展平 */
function buildDefaultSkills(): Record<string, unknown>[] {
  const allSkills: Record<string, unknown>[] = [];
  for (const entry of CLASS_ABILITIES) {
    for (const skill of entry.skills) {
      allSkills.push({
        ...skill,
        classRestriction: entry.class_id,
        usableBy: 'player',
      });
    }
  }
  for (const skill of MONSTER_ABILITIES) {
    allSkills.push({
      ...skill,
      classRestriction: null,
      usableBy: 'enemy',
    });
  }
  return allSkills;
}

/** 默认数据映射表：dbTable → 默认记录数组 */
export const DEFAULT_DATA_MAP: Record<string, () => Record<string, unknown>[]> = {
  config_factions: () => FACTIONS as unknown as Record<string, unknown>[],
  config_races: () => RACES as unknown as Record<string, unknown>[],
  config_classes: () => CLASSES as unknown as Record<string, unknown>[],
  // P15-930 修复：config_locations 表由 initializer 以 LOCATIONS + CONTINENTS 双源补种
  // （initLocations 写 type='location'，initContinents 写 type='continent'）。
  // 原实现仅返回 CONTINENTS，导致侧栏"重置"clear 后只回写大陆，
  // 全部 type='location' 行丢失、quests.boardId 悬空。
  // 现与 initializer 补种口径完全一致，返回两类数据的合并。
  config_locations: () =>
    [...LOCATIONS, ...CONTINENTS] as unknown as Record<string, unknown>[],
  config_items: () => LOOT_ITEMS as unknown as Record<string, unknown>[],
  // P18-003 修复：与 config_locations 同类的漏源问题（见上方 P15-930 注释）。
  // initializer 的补种口径是 EQUIPMENT_ITEMS + SET_PARTS（P9-017 为让
  // unifiedItemTemplateCache 能查到套装部件而合并双源），本表原先只返回
  // EQUIPMENT_ITEMS，侧栏"装备 → 恢复默认"clear 后 195 件套装部件永久消失：
  // 统一模板缓存查不到（背包/掉落中部件名称与图标丢失）、已穿戴槽位下次
  // initialize 解析失败、config_set_definitions.parts[].itemId 全部悬空。
  config_equipment_items: () =>
    [...EQUIPMENT_ITEMS, ...SET_PARTS] as unknown as Record<string, unknown>[],
  config_mobs: () => MOBS as unknown as Record<string, unknown>[],
  config_bosses: () => BOSSES as unknown as Record<string, unknown>[],
  config_quests: () => QUESTS as unknown as Record<string, unknown>[],
  config_skills: buildDefaultSkills,
  config_shops: () => SHOPS as unknown as Record<string, unknown>[],
  // P18-013：config_class_equipment 已退出 CONFIG_TABLES（无运行时读路径），
  // resetToDefaults 的可写白名单会先拒绝该表，此处映射不可达，随之移除。
  // 该表的源码下种仍由 initializer.initClassEquipment 负责，备份/导入走 data 模块自有清单。
  config_class_passives: () => CLASS_PASSIVES as unknown as Record<string, unknown>[],
  config_class_talents: () => CLASS_TALENT_TREES as unknown as Record<string, unknown>[],
  config_set_definitions: () => SET_DEFINITIONS as unknown as Record<string, unknown>[],
  // C3：附魔条目 / 分解规则（与 initializer 补种口径一致，DES-009）
  config_enchant_definitions: () => ENCHANT_DEFINITIONS as unknown as Record<string, unknown>[],
  config_deconstruct_rules: () => DECONSTRUCT_RULES as unknown as Record<string, unknown>[],
};
