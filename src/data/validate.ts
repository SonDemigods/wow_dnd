/**
 * @fileoverview 数据完整性校验模块
 * @description 在开发环境下校验各 data 文件之间的引用完整性（如地点的 enemies/bosses ID、
 *              任务目标的 enemyId/itemId、套装 ID 唯一性等）。
 *              生产环境构建时校验逻辑会被 tree-shaking 移除，不会产生运行时副作用。
 * @module data/validate
 */

import { LOCATIONS } from './config_locations';
import { MOBS } from './config_mobs';
import { BOSSES } from './config_bosses';
import { QUESTS } from './config_quests';
import { LOOT_ITEMS } from './config_items';
import { EQUIPMENT_ITEMS } from './config_equipment_items';
import { SET_DEFINITIONS } from './config_set_definitions';
import { SET_PARTS } from './config_set_parts';
import { CLASS_EQUIPMENT } from './config_class_equipment';
import { CLASS_ABILITIES, MONSTER_ABILITIES } from './config_skills';
import { CLASS_TALENT_TREES } from './config_class_talents';
import { CLASS_PASSIVES } from './config_class_passives';
import { CLASSES } from './config_classes';
import type { EffectType } from '@/modules/combat/effects/effect-type';

/**
 * 校验所有地点的 enemies/bosses ID 是否存在于 MOBS/BOSSES 数据集
 *
 * 校验规则：
 * - LOCATIONS 中每个地点的 `enemies` 数组中的 ID 必须存在于 MOBS
 * - LOCATIONS 中每个地点的 `bosses` 数组中的 ID 必须存在于 BOSSES
 *
 * 校验结果通过 console 输出，仅在开发环境（import.meta.env.DEV）执行。
 *
 * @returns 校验通过的地点数量；若存在无效引用，会在控制台输出错误日志
 */
export function validateLocationData(): number {
  const mobIds = new Set(MOBS.map(m => m.id));
  const bossIds = new Set(BOSSES.map(b => b.id));

  const errors: string[] = [];
  let validLocationCount = 0;

  for (const loc of LOCATIONS) {
    let locValid = true;

    // 校验 enemies 引用
    if (loc.enemies) {
      for (const enemyId of loc.enemies) {
        if (!mobIds.has(enemyId)) {
          errors.push(`地点 ${loc.id} (${loc.name}) 的 enemy ID "${enemyId}" 不存在于 MOBS`);
          locValid = false;
        }
      }
    }

    // 校验 bosses 引用
    if (loc.bosses) {
      for (const bossId of loc.bosses) {
        if (!bossIds.has(bossId)) {
          errors.push(`地点 ${loc.id} (${loc.name}) 的 boss ID "${bossId}" 不存在于 BOSSES`);
          locValid = false;
        }
      }
    }

    if (locValid) validLocationCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 地点数据存在 ${errors.length} 处无效引用:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 地点数据校验通过：${validLocationCount}/${LOCATIONS.length} 个地点的 enemies/bosses ID 均有效`);
  }

  return validLocationCount;
}

/**
 * 校验任务目标的引用完整性
 *
 * P3-2：扩展校验范围，覆盖任务 objectives 的 enemyId（kill 类型）和 itemId（collect 类型）。
 * 防止任务引用不存在的敌人/物品导致任务永远无法完成（如 P3-5 的 goblin 引用问题）。
 *
 * @returns 校验通过的任务数量；若存在无效引用，会在控制台输出错误日志
 */
export function validateQuestData(): number {
  const mobIds = new Set(MOBS.map(m => m.id));
  const itemIds = new Set(LOOT_ITEMS.map(i => i.id));

  const errors: string[] = [];
  let validQuestCount = 0;

  for (const quest of QUESTS) {
    let questValid = true;
    for (const obj of quest.objectives) {
      if (obj.type === 'kill' && obj.enemyId && !mobIds.has(obj.enemyId)) {
        errors.push(`任务 ${quest.id} (${quest.title}) 的 objective "${obj.key}" 引用了不存在的 enemyId "${obj.enemyId}"`);
        questValid = false;
      }
      if (obj.type === 'collect' && obj.itemId && !itemIds.has(obj.itemId)) {
        errors.push(`任务 ${quest.id} (${quest.title}) 的 objective "${obj.key}" 引用了不存在的 itemId "${obj.itemId}"`);
        questValid = false;
      }
    }
    if (questValid) validQuestCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 任务数据存在 ${errors.length} 处无效引用:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 任务数据校验通过：${validQuestCount}/${QUESTS.length} 个任务的 objectives 引用均有效`);
  }

  return validQuestCount;
}

/**
 * 校验套装定义的结构完整性
 *
 * P3-2：防止套装 ID 重复定义导致 setService.getAllSetProgresses 计算错误。
 *
 * P15-219 修复：补充两条结构校验（与 setService 的计件口径对齐）：
 * 1. `parts` 不得重复声明同一槽位 —— 重复声明会让 totalPieces 虚高、UI 部件清单重复；
 * 2. `bonusTiers` 的 requiredPieces 必须严格递增 —— 乱序或重复门槛会让
 *    getSetProgress 的 activeTiers / nextTier 判定错乱（同一件数重复激活同档奖励）。
 *
 * @returns 校验通过的套装数量；若存在问题，会在控制台输出错误日志
 */
export function validateItemSets(): number {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  // P15-219：结构违规的套装 ID（同一套装多条违规只扣减一次有效计数）
  const invalidSetIds = new Set<string>();
  let duplicateCount = 0;

  for (const set of SET_DEFINITIONS) {
    if (seenIds.has(set.id)) {
      errors.push(`套装 ID "${set.id}" 重复定义`);
      duplicateCount++;
    }
    seenIds.add(set.id);

    // P15-219 校验①：parts 槽位不得重复
    const partSlots = new Set<string>();
    for (const part of set.parts) {
      if (partSlots.has(part.slot)) {
        errors.push(`套装 ${set.id} (${set.name}) 的 parts 重复声明槽位 "${part.slot}"`);
        invalidSetIds.add(set.id);
      }
      partSlots.add(part.slot);
    }

    // P15-219 校验②：bonusTiers 的 requiredPieces 必须按声明顺序严格递增
    for (let i = 1; i < set.bonusTiers.length; i++) {
      const prev = set.bonusTiers[i - 1].requiredPieces;
      const curr = set.bonusTiers[i].requiredPieces;
      if (curr <= prev) {
        errors.push(`套装 ${set.id} (${set.name}) 的 bonusTiers[${i}].requiredPieces=${curr} 未严格大于前一档 ${prev}`);
        invalidSetIds.add(set.id);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 套装数据存在 ${errors.length} 处问题:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 套装数据校验通过：${SET_DEFINITIONS.length} 个套装的 ID/parts/bonusTiers 均合法`);
  }

  return SET_DEFINITIONS.length - duplicateCount - invalidSetIds.size;
}

/**
 * 校验 Boss 阶段配置的 hpThreshold 降序排列
 *
 * P2-81：Boss 的 phases 数组中 hpThreshold 必须严格降序（如 0.5 → 0.25 → 0），
 * 否则阶段切换逻辑可能跳过中间阶段或反复触发。此校验确保数据在开发期被发现。
 *
 * @returns 校验通过的 Boss 数量；若存在降序问题，会在控制台输出错误日志
 */
export function validateBossPhasesOrder(): number {
  const errors: string[] = [];
  let validCount = 0;

  for (const boss of BOSSES) {
    if (!boss.phases || boss.phases.length === 0) {
      validCount++;
      continue;
    }
    let prevThreshold = Infinity;
    let bossValid = true;
    for (let i = 0; i < boss.phases.length; i++) {
      const phase = boss.phases[i];
      if (phase.hpThreshold > prevThreshold) {
        errors.push(`Boss ${boss.id} (${boss.name}) 的 phases[${i}].hpThreshold=${phase.hpThreshold} 未降序（前一个为 ${prevThreshold}）`);
        bossValid = false;
      }
      prevThreshold = phase.hpThreshold;
    }
    if (bossValid) validCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] Boss 阶段数据存在 ${errors.length} 处降序问题:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] Boss 阶段数据校验通过：${validCount}/${BOSSES.length} 个 Boss 的 phases hpThreshold 均降序`);
  }

  return validCount;
}

/**
 * 校验装备的 setId 引用是否存在于 SET_DEFINITIONS 定义
 *
 * P2-79：装备的 setId 必须能在 SET_DEFINITIONS 中找到对应套装，
 * 否则 setService.getAllSetProgresses 计算时会被静默忽略，玩家穿戴后无法激活套装奖励。
 *
 * 校验范围：CLASS_EQUIPMENT 中所有带 setId 的装备。
 *
 * @returns 校验通过的装备数量；若存在无效引用，会在控制台输出错误日志
 */
export function validateItemSetReferences(): number {
  const setIds = new Set(SET_DEFINITIONS.map(s => s.id));
  const errors: string[] = [];
  let validCount = 0;

  for (const item of CLASS_EQUIPMENT) {
    if (item.setId && !setIds.has(item.setId)) {
      errors.push(`装备 ${item.id} (${item.name}) 的 setId "${item.setId}" 不存在于 SET_DEFINITIONS`);
    } else {
      validCount++;
    }
  }

  // P11-401 修复：同时校验 SET_PARTS 中的套装部件 setId 引用
  for (const item of SET_PARTS) {
    if (item.setId && !setIds.has(item.setId)) {
      errors.push(`套装部件 ${item.id} (${item.name}) 的 setId "${item.setId}" 不存在于 SET_DEFINITIONS`);
    } else {
      validCount++;
    }
  }

  const totalItems = CLASS_EQUIPMENT.length + SET_PARTS.length;

  if (errors.length > 0) {
    console.error(`[数据校验] 装备 setId 引用存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 装备 setId 引用校验通过：${validCount}/${totalItems} 件装备的 setId 均有效`);
  }

  return validCount;
}

/**
 * 校验技能 buffs 的 type 字段是否为合法的 EffectType
 *
 * P2-79：技能 buffs 数组中每个元素的 type 必须是 EffectType 联合类型的一员，
 * 否则 effectRegistry.get(type) 会返回 undefined，导致 onApply 回调不执行，
 * 玩家施放的 buff/debuff 技能静默失效。
 *
 * 校验范围：CLASS_ABILITIES 中所有技能的 buffs 字段。
 *
 * @returns 校验通过的技能数量；若存在无效 type，会在控制台输出错误日志
 */
export function validateSkillBuffs(): number {
  const validEffectTypes: ReadonlySet<EffectType> = new Set<EffectType>([
    'poison', 'burn', 'stun', 'freeze', 'silence', 'shield',
    'attack_up', 'attack_down', 'defense_up', 'defense_down',
    'speed_up', 'speed_down', 'regen', 'vulnerable', 'thorn',
  ]);

  const errors: string[] = [];
  let validCount = 0;

  for (const group of CLASS_ABILITIES) {
    for (const skill of group.skills) {
      let skillValid = true;
      if (skill.buffs && skill.buffs.length > 0) {
        for (let i = 0; i < skill.buffs.length; i++) {
          const buff = skill.buffs[i];
          if (!validEffectTypes.has(buff.type)) {
            errors.push(`技能 ${skill.id} (${skill.name}) 的 buffs[${i}].type="${buff.type}" 不在 EffectType 联合中`);
            skillValid = false;
          }
        }
      }
      if (skillValid) validCount++;
    }
  }

  const totalSkills = CLASS_ABILITIES.reduce((sum, g) => sum + g.skills.length, 0);

  if (errors.length > 0) {
    console.error(`[数据校验] 技能 buffs type 存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 技能 buffs type 校验通过：${validCount}/${totalSkills} 个技能的 buffs type 均合法`);
  }

  return validCount;
}

/**
 * 校验天赋数据的结构完整性与效果合规性
 *
 * 校验范围：
 * 1. 每个职业恰好 1 棵树、18 节点（6 行 × 3 列）
 * 2. tier(1-6) 与 col(1-3) 范围合法
 * 3. requires 引用的天赋 ID 必须存在
 * 4. 效果字段完整性（stat_bonus 需 stat/value、resource_bonus 需 stat/value、skill_enhance 需 targetSkill/value 等）
 * 5. 禁用效果类型（crit_bonus / hp_multiplier / special / mana_max）数量必须为 0（效果合规约束）
 *
 * @returns 校验通过的树数量；若存在问题，会在控制台输出错误日志
 */
export function validateTalentData(): number {
  const errors: string[] = [];
  const validEffectTypes: ReadonlySet<string> = new Set([
    'stat_bonus', 'damage_multiplier', 'damage_reduction', 'stat_modifier',
    'healing_multiplier', 'resource_bonus', 'skill_enhance', 'unlock_pet',
    // T1-3 新增机制型效果
    'cooldown_reduction', 'resource_cost_reduction', 'proc', 'active_unlock',
  ]);
  // 禁用效果类型（违反 2.1 合规约束）：crit_bonus / hp_multiplier / special / mana_max
  // P9-062 修复：补充遗漏的 mana_max 到 bannedEffectTypes
  // T0-2/T1-2：special 已删除；crit_bonus 已退役（由 stat_modifier 承载暴击语义），保留禁用校验防误配
  const bannedEffectTypes: ReadonlySet<string> = new Set(['crit_bonus', 'hp_multiplier', 'special', 'mana_max']);
  let validCount = 0;

  for (const tree of CLASS_TALENT_TREES) {
    let treeValid = true;
    const talentIds = new Set(tree.talents.map(t => t.id));

    // 1. 节点数量：18 个
    if (tree.talents.length !== 18) {
      errors.push(`树 ${tree.id} (${tree.name}) 节点数为 ${tree.talents.length}，应为 18`);
      treeValid = false;
    }

    for (const talent of tree.talents) {
      // 2. tier/col 范围
      if (![1, 2, 3, 4, 5, 6].includes(talent.tier)) {
        errors.push(`天赋 ${talent.id} tier=${talent.tier} 非法（应为 1-6）`);
        treeValid = false;
      }
      if (talent.col !== undefined && ![1, 2, 3].includes(talent.col)) {
        errors.push(`天赋 ${talent.id} col=${talent.col} 非法（应为 1-3）`);
        treeValid = false;
      }

      // 3. requires 引用有效性
      if (talent.requires) {
        for (const reqId of talent.requires) {
          if (!talentIds.has(reqId)) {
            errors.push(`天赋 ${talent.id} 的 requires 引用了不存在的天赋 ${reqId}`);
            treeValid = false;
          }
        }
      }

      // 4. 效果字段完整性
      for (const effect of talent.effects) {
        const et = effect.type as string;
        if (!validEffectTypes.has(et)) {
          if (bannedEffectTypes.has(et)) {
            errors.push(`天赋 ${talent.id} 使用禁用效果类型 ${et}（违反合规约束）`);
          } else {
            errors.push(`天赋 ${talent.id} 使用未知效果类型 ${et}`);
          }
          treeValid = false;
          continue;
        }
        // stat_bonus / resource_bonus / stat_modifier：需 stat 字段
        if ((et === 'stat_bonus' || et === 'resource_bonus' || et === 'stat_modifier') && !('stat' in effect)) {
          errors.push(`天赋 ${talent.id} 的 ${et} 效果缺少 stat 字段`);
          treeValid = false;
        }
        // skill_enhance：需 targetSkill 字段
        if (et === 'skill_enhance' && !('targetSkill' in effect)) {
          errors.push(`天赋 ${talent.id} 的 skill_enhance 效果缺少 targetSkill 字段`);
          treeValid = false;
        }
        // T1-3：proc 需完整触发字段；active_unlock 需 skillId
        if (et === 'proc') {
          const p = effect as unknown as Record<string, unknown>;
          if (p.trigger === undefined || p.chance === undefined || p.effectType === undefined
            || p.value === undefined || p.turns === undefined || p.target === undefined) {
            errors.push(`天赋 ${talent.id} 的 proc 效果缺少必填字段（trigger/chance/effectType/value/turns/target）`);
            treeValid = false;
          } else if (typeof p.chance === 'number' && (p.chance <= 0 || p.chance > 1)) {
            // T4-1：proc 概率值域（0~1 小数）
            errors.push(`天赋 ${talent.id} 的 proc chance=${p.chance} 越界（应为 0~1 小数）`);
            treeValid = false;
          } else if (typeof p.turns === 'number' && p.turns < 1) {
            errors.push(`天赋 ${talent.id} 的 proc turns=${p.turns} 非法（应 >= 1）`);
            treeValid = false;
          }
        }
        if (et === 'active_unlock' && !('skillId' in effect)) {
          errors.push(`天赋 ${talent.id} 的 active_unlock 效果缺少 skillId 字段`);
          treeValid = false;
        }
        // T4-1：百分比类效果单级值域上限（防止配置失控，0.5 = 每级 50%）
        if (['damage_multiplier', 'damage_reduction', 'healing_multiplier',
          'cooldown_reduction', 'resource_cost_reduction'].includes(et)) {
          const v = (effect as { valuePerRank?: unknown }).valuePerRank;
          if (typeof v === 'number' && (v <= 0 || v > 0.5)) {
            errors.push(`天赋 ${talent.id} 的 ${et} valuePerRank=${v} 越界（应为 0~0.5）`);
            treeValid = false;
          }
        }
      }
    }

    if (treeValid) validCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 天赋数据存在 ${errors.length} 处问题:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 天赋数据校验通过：${validCount}/${CLASS_TALENT_TREES.length} 棵树结构完整且效果合规`);
  }

  return validCount;
}

/**
 * 校验 CLASS_ABILITIES 的 class_id 是否存在于 CLASSES 定义
 *
 * P5-018 修复：防止技能分组引用不存在的职业 ID，导致技能无法被加载。
 *
 * @returns 校验通过的技能分组数量
 */
export function validateClassSkillRefs(): number {
  const classIds = new Set<string>(CLASSES.map(c => c.id));
  const errors: string[] = [];
  let validCount = 0;

  for (const group of CLASS_ABILITIES) {
    if (!classIds.has(group.class_id)) {
      errors.push(`技能分组 class_id "${group.class_id}" 不存在于 CLASSES 定义`);
    } else {
      validCount++;
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 职业-技能引用存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 职业-技能引用校验通过：${validCount}/${CLASS_ABILITIES.length} 个技能分组的 class_id 均有效`);
  }

  return validCount;
}

/**
 * 校验 Boss skillPool 中的技能 ID 是否存在于 MONSTER_ABILITIES
 *
 * P11-402：Boss 的 skillPool 数组中的 ID 必须能在 MONSTER_ABILITIES 中找到对应技能，
 * 否则 Boss AI 选中该技能时无法获取技能数据，导致 Boss 战斗行为异常。
 *
 * 校验范围：BOSSES 中所有带 skillPool 的 Boss。
 *
 * @returns 校验通过的 Boss 数量；若存在无效引用，会在控制台输出错误日志
 */
export function validateBossSkillPool(): number {
  const abilityIds = new Set(MONSTER_ABILITIES.map(a => a.id));
  const errors: string[] = [];
  let validCount = 0;

  for (const boss of BOSSES) {
    let bossValid = true;
    if (boss.skillPool && boss.skillPool.length > 0) {
      for (const skillId of boss.skillPool) {
        if (!abilityIds.has(skillId)) {
          errors.push(`Boss ${boss.id} (${boss.name}) 的 skillPool ID "${skillId}" 不存在于 MONSTER_ABILITIES`);
          bossValid = false;
        }
      }
    }
    if (bossValid) validCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] Boss skillPool 引用存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] Boss skillPool 引用校验通过：${validCount}/${BOSSES.length} 个 Boss 的 skillPool ID 均有效`);
  }

  return validCount;
}

/**
 * 校验掉落与套装部件的物品引用（P17-017）
 *
 * 校验规则：
 * - Boss `drops[].itemId` 必须存在于物品全集（普通物品 + 装备 + 套装部件）
 * - 套装 `parts[].itemId`（精确套装声明）必须存在于装备全集
 *
 * P18-013：物品全集不再并入 CLASS_EQUIPMENT。该表的 26 件职业专属装备既未下种到
 * 运行时读取的任何模板缓存，也无掉落/商店/任务引用，属于运行时不可获得的数据；
 * 把它们算作合法 itemId 会让"配置引用了拿不到的物品"这类真问题通过校验。
 *
 * @returns 校验通过的引用条数；若存在无效引用，会在控制台输出错误日志
 */
export function validateItemRefs(): number {
  const allItemIds = new Set([
    ...LOOT_ITEMS.map(i => i.id),
    ...EQUIPMENT_ITEMS.map(i => i.id),
    ...SET_PARTS.map(i => i.id),
  ]);
  const equipmentIds = new Set([
    ...EQUIPMENT_ITEMS.map(i => i.id),
    ...SET_PARTS.map(i => i.id),
  ]);
  const errors: string[] = [];
  let validCount = 0;

  for (const boss of BOSSES) {
    for (const drop of boss.drops ?? []) {
      if (!allItemIds.has(drop.itemId)) {
        errors.push(`Boss ${boss.id} (${boss.name}) 的掉落物 "${drop.itemId}" 不存在于物品配置`);
      } else {
        validCount++;
      }
    }
  }
  for (const set of SET_DEFINITIONS) {
    for (const part of set.parts) {
      if (part.itemId === undefined) continue;
      if (!equipmentIds.has(part.itemId)) {
        errors.push(`套装 ${set.id} 的部件 "${part.itemId}" 不存在于装备配置`);
      } else {
        validCount++;
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 物品引用存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 物品引用校验通过：${validCount} 处掉落/部件引用均有效`);
  }
  return validCount;
}

/**
 * 校验天赋技能引用与各配置的职业引用（P17-017）
 *
 * 校验规则：
 * - 天赋 `skill_enhance.targetSkill` / `active_unlock.skillId` 必须存在于技能全集（职业技能 + 怪物技能）
 * - 天赋树 / 职业被动的 `classId` 与套装 `classRestriction` 必须存在于 CLASSES
 * - 装备与套装部件的 `classRestriction` 数组每一项必须存在于 CLASSES（P18-023）
 *
 * P18-023：装备侧的 `classRestriction` 是职业 ID 数组（区别于套装的单值），由
 * `checkClassRestriction` 做成员判定 —— 数组里出现不存在的职业 ID 时该条目永不命中，
 * 对应装备对全职业都不可装备，且此前零告警，属静默配置失效，故纳入本函数校验。
 *
 * @returns 校验通过的引用条数；若存在无效引用，会在控制台输出错误日志
 */
export function validateTalentAndClassRefs(): number {
  const skillIds = new Set([
    ...CLASS_ABILITIES.flatMap(g => g.skills.map(s => s.id)),
    ...MONSTER_ABILITIES.map(a => a.id),
  ]);
  const classIds = new Set<string>(CLASSES.map(c => c.id));
  const errors: string[] = [];
  let validCount = 0;

  for (const tree of CLASS_TALENT_TREES) {
    if (!classIds.has(tree.classId)) {
      errors.push(`天赋树 ${tree.id} 的 classId "${tree.classId}" 不存在于职业配置`);
    } else {
      validCount++;
    }
    for (const talent of tree.talents) {
      for (const effect of talent.effects) {
        const et = effect.type as string;
        if (et === 'skill_enhance' && 'targetSkill' in effect) {
          const skillRef = (effect as { targetSkill: string }).targetSkill;
          if (!skillIds.has(skillRef)) {
            errors.push(`天赋 ${talent.id} 的 skill_enhance 引用了不存在的技能 "${skillRef}"`);
          } else {
            validCount++;
          }
        }
        if (et === 'active_unlock' && 'skillId' in effect) {
          const skillRef = (effect as { skillId: string }).skillId;
          if (!skillIds.has(skillRef)) {
            errors.push(`天赋 ${talent.id} 的 active_unlock 引用了不存在的技能 "${skillRef}"`);
          } else {
            validCount++;
          }
        }
      }
    }
  }

  for (const passive of CLASS_PASSIVES) {
    if (!classIds.has(passive.classId)) {
      errors.push(`被动 ${passive.id} 的 classId "${passive.classId}" 不存在于职业配置`);
    } else {
      validCount++;
    }
  }
  for (const set of SET_DEFINITIONS) {
    if (set.classRestriction === undefined) continue;
    if (!classIds.has(set.classRestriction)) {
      errors.push(`套装 ${set.id} 的 classRestriction "${set.classRestriction}" 不存在于职业配置`);
    } else {
      validCount++;
    }
  }

  // P18-023：装备 / 套装部件的职业限制数组。缺失或空数组等价于「无职业限制」，与
  // checkClassRestriction 的判定口径保持一致，故不计入错误也不计入有效数。
  const validateRestrictionList = (label: string, list: string[] | undefined): void => {
    if (!list || list.length === 0) return;
    let listValid = true;
    for (const restriction of list) {
      if (!classIds.has(restriction)) {
        errors.push(`${label} 的 classRestriction 包含不存在的职业 "${restriction}"`);
        listValid = false;
      }
    }
    if (listValid) validCount++;
  };
  for (const item of CLASS_EQUIPMENT) {
    validateRestrictionList(`装备 ${item.id} (${item.name})`, item.classRestriction);
  }
  for (const part of SET_PARTS) {
    validateRestrictionList(`套装部件 ${part.id} (${part.name})`, part.classRestriction);
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 天赋/职业引用存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 天赋/职业引用校验通过：${validCount} 处引用均有效`);
  }
  return validCount;
}

/**
 * 校验探索类任务目标的地点引用（P17-017）
 *
 * 校验规则：任务 `objectives[]` 中 `type: 'explore'` 且声明了 `locationId` 的目标，
 * 其地点必须存在于 LOCATIONS。
 *
 * @returns 校验通过的引用条数；若存在无效引用，会在控制台输出错误日志
 */
export function validateQuestLocationRefs(): number {
  const locationIds = new Set(LOCATIONS.map(l => l.id));
  const errors: string[] = [];
  let validCount = 0;

  for (const quest of QUESTS) {
    for (const obj of quest.objectives) {
      if (obj.type !== 'explore' || obj.locationId === undefined) continue;
      if (!locationIds.has(obj.locationId)) {
        errors.push(`任务 ${quest.id} 的 explore 目标引用了不存在的地点 "${obj.locationId}"`);
      } else {
        validCount++;
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 任务地点引用存在 ${errors.length} 处无效:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 任务地点引用校验通过：${validCount} 处 explore 目标地点均有效`);
  }
  return validCount;
}

/**
 * 校验 Boss 基准等级与所在区域等级段的匹配（P20-003 修复④）
 *
 * 缺陷：Boss 模板没有"面板按几级标定"的声明，`bosses` 数组又是程序化散布的，
 * 导致 `boss_frost_giant`（maxHp 220 / damage[20,38] / 物攻 50）能挂进 Lv5-10 的镜湖谷。
 * 按 `test/data/balance-invariants.test.ts` 的玩家口径复算（修复前的数值口径）：
 * 穿同档装备的 Lv5 玩家需 24 回合击杀、自身可扛 21 回合；玩家装备未跟上时
 * （裸装 Lv5，pAtk 43 / HP 200）退化为 42 回合击杀、仅扛 5 回合
 * ——即"打不死、扛不住"的不可胜遭遇被静默配置出来。
 *
 * 校验规则：
 * - Boss 声明了 `baseLevel` → 其出现的**每个**区域 `levelRange` 必须覆盖该等级，否则报错
 * - Boss 未声明 `baseLevel` → 按"回退为所在区域 levelRange[1]"处理，即视为任意同区域
 *   等级段均可出现，不参与本校验（见 BossTemplate.baseLevel 的缺省语义说明）
 *
 * @returns 校验通过的「区域 × Boss」配对数量；若存在越级配置，会在控制台输出错误日志
 */
export function validateBossLevelRanges(): number {
  const baseLevelById = new Map(BOSSES.map(b => [b.id, b.baseLevel]));
  const errors: string[] = [];
  let validCount = 0;

  for (const loc of LOCATIONS) {
    for (const bossId of loc.bosses ?? []) {
      const baseLevel = baseLevelById.get(bossId);
      // 未声明基准等级：回退到所在区域 levelRange[1]，恒成立，跳过
      if (baseLevel === undefined) continue;
      const [minLevel, maxLevel] = loc.levelRange;
      if (baseLevel < minLevel || baseLevel > maxLevel) {
        errors.push(
          `Boss ${bossId} 的基准等级 ${baseLevel} 不在地点 ${loc.id} (${loc.name}) 的 levelRange [${minLevel}, ${maxLevel}] 内`
        );
      } else {
        validCount++;
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] Boss 越级配置存在 ${errors.length} 处:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] Boss 基准等级校验通过：${validCount} 处「区域 × Boss」配对的 levelRange 均覆盖 baseLevel`);
  }
  return validCount;
}

/**
 * 校验 Boss 同阶段的「眩晕 + 回盾」机制组合（P20-003 修复③）
 *
 * 缺陷：`damage_shield` 原实现无上限累加，与 `stun_player` 同阶段共存时，
 * 玩家在被眩晕的回合里无法输出、清醒回合又要先啃掉新护盾，DPS 缺口被放大到
 * 战斗永不收敛（岩石之王山崩阶段为典型）。这类组合是否致命取决于玩家面板，
 * 无法在配置期判定为"必错"，故**只告警不抛错**，避免阻断后台调参。
 *
 * @returns 不含该危险组合的 Boss 数量；命中时输出 console.warn
 */
export function validateBossMechanicCombos(): number {
  const warnings: string[] = [];
  let cleanCount = 0;

  for (const boss of BOSSES) {
    let bossClean = true;
    for (let i = 0; i < (boss.phases ?? []).length; i++) {
      const types = new Set((boss.phases?.[i]?.mechanics ?? []).map(m => m.type));
      if (types.has('stun_player') && types.has('damage_shield')) {
        warnings.push(
          `Boss ${boss.id} (${boss.name}) 的 phases[${i}] "${boss.phases?.[i]?.name}" 同时配置 stun_player + damage_shield，玩家被控回合无输出且护盾持续回补，易拖成无解遭遇`
        );
        bossClean = false;
      }
    }
    if (bossClean) cleanCount++;
  }

  if (warnings.length > 0) {
    console.warn(`[数据校验] Boss 阶段机制存在 ${warnings.length} 处「眩晕 + 回盾」高危组合:`);
    warnings.forEach(w => console.warn(`  - ${w}`));
  }
  return cleanCount;
}

// 开发环境自动执行校验（生产环境构建时 import.meta.env.DEV 为 false，整段会被 tree-shaking）
if (import.meta.env.DEV) {
  validateLocationData();
  validateQuestData();
  validateItemSets();
  validateBossPhasesOrder();
  validateItemSetReferences();
  validateSkillBuffs();
  validateTalentData();
  validateClassSkillRefs();
  validateBossSkillPool();
  // P17-017：补齐掉落物/套装部件/天赋技能/职业/任务地点的引用校验
  validateItemRefs();
  validateTalentAndClassRefs();
  validateQuestLocationRefs();
  // P20-003：Boss 越级配置（硬校验）与「眩晕 + 回盾」高危组合（仅告警）
  validateBossLevelRanges();
  validateBossMechanicCombos();
}
