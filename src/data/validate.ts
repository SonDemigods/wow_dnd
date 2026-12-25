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
// P20-036：buffs 合法性改走单一来源的类型守卫，不再在校验器里另立一份清单（深路径 import，
// 该模块零依赖不构成模块环；不走 @/modules/combat 桶文件以免把战斗运行时拉进 data 层）
import { isEffectType } from '@/modules/combat/effects/effect-type';
// P21-005：被动 stat_modifier 词条 key 必须落在引擎消费表内（单源判据同 P20-036）
import {
  STAT_MOD_CONSUMER,
  STAT_MOD_UNWIRED,
  normalizeStatModKey,
} from '@/modules/combat/effects/statModifierKeys';
import { COLLECT_TARGET_MAX_BOSS_BATTLES, ENEMY_SKILL_PHASE_MULTIPLIER_MAX, ENEMY_SKILL_COEFFICIENT_DEFAULT, ENEMY_SKILL_COEFFICIENT_MAX, BOSS_ENRAGE_ATTACK_MULTIPLIER_DEFAULT } from '@/config/combat';
import { BOSS_MECHANIC_TYPES } from '@/modules/boss/types';
import { TALENT_EFFECT_TYPES } from '@/modules/character/talents/types';
// C3 / DES-007：附魔与分解配置的三条校验（条目 / 规则 / 能力接线）
import {
  auditCapabilityWiring,
  validateDeconstructRule,
  validateEnchantDefinition,
} from '@/modules/enchant/service';
import { CAPABILITY_REGISTRY } from '@/modules/item/capabilityRegistry';
import { ENCHANT_DEFINITIONS } from './config_enchant_definitions';
import { DECONSTRUCT_RULES } from './config_deconstruct_rules';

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

      // P21-048：阈值 0 的基础阶段配 `statMultipliers` 是**死配置**。
      // 首次定位阶段时 `getCurrentPhase` 有意把 `changed` 置为 false（P15-005：首定位
      // 不是阶段转换，否则开战即播【阶段转换】日志并覆盖模板 AI），而 `useInitiative`
      // 只在 `result.changed` 时调 `applyPhaseStats` —— 基础阶段的属性倍率永远不会被应用。
      // 现网全部 Boss 的基础阶段都留空（当前不可达），但配上去读起来像生效、实际不生效，
      // 与 P20-033 系列的「配置写了却没走到引擎」同一族，故按错误拦截。
      if (phase.hpThreshold === 0 && phase.statMultipliers && Object.keys(phase.statMultipliers).length > 0) {
        errors.push(
          `Boss ${boss.id} (${boss.name}) 的 phases[${i}] "${phase.name}"（hpThreshold=0 的基础阶段）` +
          `配了 statMultipliers ${JSON.stringify(phase.statMultipliers)}，但基础阶段的倍率永不生效` +
          `（首次定位不算阶段转换，不调 applyPhaseStats）；需按倍率生效请改配到具体阈值阶段或直接调 Boss 基础属性`
        );
        bossValid = false;
      }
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
 * P20-036：合法集合改由 `isEffectType`（`effect-type.ts` 的 `EFFECT_TYPE_VALUES` 单一来源）
 * 判定。原实现在本函数内**另立了一份 15 项硬编码清单**，而 `EffectType` 当时已含
 * `taunt` / `defend_stance` 等 17 项 —— 配了这两个类型的技能会被误报"不在 EffectType 联合中"，
 * 而新增效果类型时两处必然再次分叉（与 P20-023 的英文名表分叉同族：同一份枚举被抄了两遍）。
 *
 * @returns 校验通过的技能数量；若存在无效 type，会在控制台输出错误日志
 */
export function validateSkillBuffs(): number {
  const errors: string[] = [];
  let validCount = 0;

  for (const group of CLASS_ABILITIES) {
    for (const skill of group.skills) {
      let skillValid = true;
      if (skill.buffs && skill.buffs.length > 0) {
        for (let i = 0; i < skill.buffs.length; i++) {
          const buff = skill.buffs[i];
          if (!isEffectType(buff.type)) {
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
  // P21-043：白名单从 `TALENT_EFFECT_TYPES` 派生，不再自带第二份清单。
  // 原先这里硬编码 12 项，与 `character/talents/types.ts` 的同名常量重复：
  // 两份当前一致，但新增效果类型时只需改一处就会让校验器把它判为「未知效果类型」，
  // 属 P20-023 / 036 同族的「同一事实两处登记」分叉风险（后台表单的枚举提示也用同一常量）。
  const validEffectTypes: ReadonlySet<string> = new Set(TALENT_EFFECT_TYPES);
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
 * 校验 Boss 面板标定等级（`baseLevel`）与其散布区间的匹配（N13 重写，2026-12-24）
 *
 * 旧口径（P20-003 修复④）：`baseLevel` 只用于校验，要求"出现区域的 levelRange 必须覆盖它"，
 * 目的是拦住"高等级面板挂进低级区"的必败遭遇。但该口径无法解决**同一份面板被散布到
 * 22 个区域**的问题——幼龙在 Lv1 区要玩家打 22 回合、Lv14~17 只需 6~7 回合，
 * 两端都不是"越级配置"能描述的。N13 把 `baseLevel` 升级为运行时面板锚点
 * （`createBossInstance` → `generateBossStats` → `resolveBossPanelScale`），
 * 旧"区域必须覆盖 baseLevel"随之失去意义（出现在低于标定等级的区域是**预期行为**，
 * 由锚定修正等比下调面板）。
 *
 * 新口径（本函数校验）：
 * - 凡是出现在区域里的 Boss **必须**声明 `baseLevel`（漏声明会让该 Boss 退回旧口径，
 *   即"静默不缩放"，正是 N13 要消灭的缺口）；
 * - `baseLevel` 必须是正整数，且 **等于该 Boss 出现等级档区间的中点**
 *   `round((最小 levelRange[0] + 最大 levelRange[0]) / 2)`——取中点使两端相对标定等级的
 *   偏离最小，两端 TTK 最接近；
 * - 未被任何区域引用的 Boss 不参与本校验（引用完整性由 `validateLocationData` 负责）。
 *
 * @returns 校验通过的「区域 × Boss」配对数量；违例会输出错误日志
 */
export function validateBossLevelRanges(): number {
  // 收集每个 Boss 出现过的等级档（运行时敌人等级取 levelRange[0]）
  const tiersById = new Map<string, number[]>();
  for (const loc of LOCATIONS) {
    // BUG-009：测试夹具可能只提供 id/bosses 的窄化形状，缺 levelRange 的地点不参与本口径
    // （与同文件 validateBossDropLevels 的 `loc.levelRange?.[1]` 约定一致）
    const tier = loc.levelRange?.[0];
    if (tier === undefined) continue;
    for (const bossId of loc.bosses ?? []) {
      const tiers = tiersById.get(bossId) ?? [];
      tiers.push(tier);
      tiersById.set(bossId, tiers);
    }
  }

  const errors: string[] = [];
  let validCount = 0;

  for (const boss of BOSSES) {
    const tiers = tiersById.get(boss.id);
    // 未被任何区域引用：交给引用完整性校验，不在此重复报错
    if (!tiers || tiers.length === 0) continue;

    const minTier = Math.min(...tiers);
    const maxTier = Math.max(...tiers);
    const expected = Math.round((minTier + maxTier) / 2);
    const baseLevel = boss.baseLevel;

    if (baseLevel === undefined) {
      errors.push(
        `Boss ${boss.id} 未声明 baseLevel（出现等级档 ${minTier}~${maxTier}，应为 ${expected}）`
      );
      continue;
    }
    if (!Number.isInteger(baseLevel) || baseLevel < 1) {
      errors.push(`Boss ${boss.id} 的 baseLevel ${baseLevel} 不是正整数`);
      continue;
    }
    if (baseLevel !== expected) {
      errors.push(
        `Boss ${boss.id} 的 baseLevel ${baseLevel} 与出现等级档中点 ${expected}（${minTier}~${maxTier}）不一致`
      );
      continue;
    }
    validCount += tiers.length;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] Boss 面板标定等级存在 ${errors.length} 处问题:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] Boss 面板标定等级校验通过：${validCount} 处「区域 × Boss」配对均声明且等于出现档中点`);
  }
  return validCount;
}

/**
 * 校验 Boss 固定掉落中的装备不高出其出现地图的最高等级（2026-11-25 口径）
 *
 * 口径：**装备掉落等级只跟地图等级绑定**——区域池侧已由
 * `exploration/service.isItemInAreaWindow` 按 `levelRequirement ≤ 区域 maxLevel` 过滤，
 * 但 Boss 的 `drops` 挂在 Boss 模板上、跨区复用（如幼龙被 22 个区域共用），
 * 不经区域池过滤，缺一道同口径的静态校验就会出现"低级图刷出的 Boss 掉出超出
 * 地图等级的装备"（修复前实测：幼龙在赤岩谷 [1,5] 可掉 lr10 的 `mithril_sword`）。
 *
 * 校验规则：
 * - Boss 出现在至少一个地点 → 其 drops 中装备的 `levelRequirement` 不得超过该 Boss
 *   出现地点的**最小 maxLevel**（最严地图），否则低级图必然越级掉落；
 * - 非装备掉落（材料/消耗品）不参与装备掉落等级口径，跳过；
 * - 未出现在任何地点的 Boss 不参与本校验（引用完整性由 validateLocationData 负责）。
 *
 * @returns 校验通过的 Boss 数量；若存在越级掉落，会在控制台输出错误日志
 */
export function validateBossDropLevels(): number {
  // 每个 Boss 出现地点中的最小 maxLevel（"最严地图"），掉落必须容得下所有出现地
  const strictestMaxByBoss = new Map<string, number>();
  for (const loc of LOCATIONS) {
    // 测试夹具可能只提供 id/bosses 的窄化形状，缺 levelRange 的地点不参与本口径
    const maxLevel = loc.levelRange?.[1];
    if (maxLevel === undefined) continue;
    for (const bossId of loc.bosses ?? []) {
      const current = strictestMaxByBoss.get(bossId);
      if (current === undefined || maxLevel < current) strictestMaxByBoss.set(bossId, maxLevel);
    }
  }

  const equipById = new Map(EQUIPMENT_ITEMS.map(e => [e.id, e] as const));
  const errors: string[] = [];
  let validCount = 0;

  for (const boss of BOSSES) {
    const strictestMax = strictestMaxByBoss.get(boss.id);
    if (strictestMax === undefined || !boss.drops?.length) continue;
    let bossValid = true;
    for (const drop of boss.drops) {
      const equip = equipById.get(drop.itemId);
      const required = equip?.levelRequirement;
      // 非装备掉落（材料/消耗品）或穿戴等级未声明 → 不参与装备掉落等级口径
      if (required === undefined || required === null) continue;
      if (required > strictestMax) {
        errors.push(
          `Boss ${boss.id} (${boss.name}) 的掉落装备 ${drop.itemId} (${equip?.name}) 穿戴等级 ${required} 高出其出现地点的最小 maxLevel ${strictestMax}`
        );
        bossValid = false;
      }
    }
    if (bossValid) validCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] Boss 掉落存在 ${errors.length} 处装备高出地图等级:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] Boss 掉落等级校验通过：${validCount} 个 Boss 的掉落装备均不高出其出现地图的最高等级`);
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

/**
 * 校验 Boss 阶段机制类型必须落在引擎注册表内（P21-018 枚举门禁）
 *
 * 缺陷：`mechanics[].type` 此前没有枚举校验，而引擎查不到执行器时 `return false`
 * 静默跳过（调用方照播「触发了机制」）。后台 `phases` 又是裸 JSON 文本框，
 * 拼错一个字母（`enrage` → `endrage`）= 整场狂暴不发生、日志照播、零报错。
 *
 * 白名单取 `BOSS_MECHANIC_TYPES`（与派生联合类型、执行器注册表同源）：
 * 执行器表是 `Record<BossMechanicType, MechanicExecutor>`，类型系统保证清单内
 * 每一项都有执行器，因此「清单内但引擎不认识」不可能发生，清单即执行器键集。
 *
 * @returns 机制类型全部合法的 Boss 数量；发现未知类型时输出 console.error
 */
export function validateBossMechanicTypes(): number {
  const known = new Set<string>(BOSS_MECHANIC_TYPES);
  const errors: string[] = [];
  let cleanCount = 0;

  for (const boss of BOSSES) {
    let bossClean = true;
    for (const [i, phase] of (boss.phases ?? []).entries()) {
      for (const [j, mechanic] of (phase.mechanics ?? []).entries()) {
        if (known.has(mechanic.type)) continue;
        errors.push(
          `Boss ${boss.id} (${boss.name}) 的 phases[${i}] "${phase.name}" mechanics[${j}] ` +
          `type="${String(mechanic.type)}" 不在机制类型清单内，引擎查不到执行器会静默不生效` +
          `（合法取值：${BOSS_MECHANIC_TYPES.join(' / ')}）`
        );
        bossClean = false;
      }
    }
    if (bossClean) cleanCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] Boss 阶段机制类型有 ${errors.length} 处不在引擎清单内:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] Boss 阶段机制类型枚举校验通过：${cleanCount} 个 Boss 的全部机制 type 均落在 ${BOSS_MECHANIC_TYPES.length} 种已注册类型内`);
  }
  return cleanCount;
}

/**
 * 检查同一阶段内是否出现重复的机制类型（P21-046，仅告警）
 *
 * 缺陷：`processBossPhaseMechanics` 曾把触发的机制退化成一个类型数组，消费方按类型
 * 反查参数，同阶段两条同类型机制时第二条的参数永久失效且无提示。引擎已改为回传机制本体
 * （各自带自己的参数，均生效），因此这里降级为**告警**：重复不再是"静默错参数"，
 * 但同阶段同类型通常仍是误配（想配两种减益光环时更常见的写法是漏删前一条）。
 *
 * @returns 无重复类型的 Boss 数量
 */
export function validateBossMechanicUniqueness(): number {
  const warnings: string[] = [];
  let cleanCount = 0;

  for (const boss of BOSSES) {
    let bossClean = true;
    for (const [i, phase] of (boss.phases ?? []).entries()) {
      const seen = new Map<string, number>();
      for (const mechanic of phase.mechanics ?? []) {
        seen.set(mechanic.type, (seen.get(mechanic.type) ?? 0) + 1);
      }
      for (const [type, count] of seen) {
        if (count > 1) {
          warnings.push(
            `Boss ${boss.id} (${boss.name}) 的 phases[${i}] "${phase.name}" 有 ${count} 条 type="${type}" 机制：` +
            `两条都会各自按自己的参数触发，请确认是有意配置而非漏删前一条`
          );
          bossClean = false;
        }
      }
    }
    if (bossClean) cleanCount++;
  }

  if (warnings.length > 0) {
    console.warn(`[数据校验] Boss 阶段存在 ${warnings.length} 处同类型重复机制:`);
    warnings.forEach(w => console.warn(`  - ${w}`));
  }
  return cleanCount;
}

/**
 * 校验敌方治疗技能的配置与治疗口径一致（P20-033①）
 *
 * 口径（与 `src/modules/enemy/store.ts` 的治疗分支一一对应）：
 * 敌方 `type:'health_restore'` 技能的治疗量 = 配置的 `effect.value`（> 0 时），
 * 缺省或为 0 才回落到 `maxHp × ENEMY_HEAL_HP_RATIO`；`effect.coefficient` 不参与治疗量。
 *
 * 原实现完全忽略 `effect.value`、无条件按 15% maxHp 计算，使 `soul_drain` 配的
 * `value: 25` 成了"配了不生效、后台改了也没反馈"的死配置。本校验把口径固定下来：
 * 一旦有人给治疗技能配了 `coefficient`（读起来像"按攻击力回血"但实际不生效），即报错。
 *
 * @returns 配置与治疗口径一致的敌方治疗技能数量；不一致时输出 console.error
 */
export function validateEnemyHealSkills(): number {
  const errors: string[] = [];
  let validCount = 0;

  for (const skill of MONSTER_ABILITIES) {
    if (skill.type !== 'health_restore') continue;
    const coefficient = skill.effect.coefficient ?? 0;
    if (coefficient !== 0) {
      errors.push(
        `敌方治疗技能 ${skill.id} (${skill.name}) 配置了 effect.coefficient=${coefficient}，但治疗量不与攻击力挂钩（口径：effect.value 优先，缺省回落 maxHp × ENEMY_HEAL_HP_RATIO），该配置不会生效`
      );
      continue;
    }
    validCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 敌方治疗技能配置有 ${errors.length} 处与治疗口径不一致:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 敌方治疗技能口径校验通过：${validCount} 个 health_restore 技能的 effect 配置均与治疗口径一致`);
  }
  return validCount;
}

/**
 * 校验敌方伤害技能必须显式声明有效的 `effect.coefficient`（P21-016）
 *
 * 口径（与 `src/modules/enemy/store.ts` 的技能伤害分支一一对应）：
 * 敌方技能伤害 = `round(攻击属性 × (effect.coefficient ?? ENEMY_SKILL_COEFFICIENT_DEFAULT) + value)`。
 *
 * 缺陷：`coefficient` 此前是一个**可选且漏配即按 1.0** 的字段，而 P20-034 已把全部敌方伤害
 * 技能标定到 0.35~0.55 —— 漏配不是回到中性而是拿到上限 1.8 倍的伤害，且配错完全不报错。
 * `death_grip`（死亡之握）正是漏配后由亡灵骑士 / 亡者领主 / 死亡骑士整场使用的那条。
 *
 * 两条判据（与 P20-036「零数值闸」同族：配置数值必须真的有效）：
 * 1. 未声明 / 非有限值 / ≤ 0 → 错误（引擎会回落到缺省，等于静默改变伤害）；
 * 2. 超过标定带上限 `ENEMY_SKILL_COEFFICIENT_MAX` → 错误（判据④只覆盖 Boss 战，
 *    小怪在普通遭遇里配超高系数此前无人拦截）。
 *
 * @returns 配置有效的敌方伤害技能数量；不合规时输出 console.error
 */
export function validateEnemyDamageCoefficients(): number {
  const errors: string[] = [];
  let validCount = 0;

  for (const skill of MONSTER_ABILITIES) {
    if (skill.type !== 'magic_damage' && skill.type !== 'physical_damage') continue;
    const coefficient = skill.effect.coefficient;
    if (typeof coefficient !== 'number' || !Number.isFinite(coefficient) || coefficient <= 0) {
      errors.push(
        `敌方伤害技能 ${skill.id} (${skill.name}) 未声明有效的 effect.coefficient` +
        `（当前${coefficient === undefined ? '缺省' : `为 ${coefficient}`}），` +
        `引擎会回落到缺省 ${ENEMY_SKILL_COEFFICIENT_DEFAULT}；漏配等于静默改变伤害，必须显式声明`
      );
      continue;
    }
    if (coefficient > ENEMY_SKILL_COEFFICIENT_MAX) {
      errors.push(
        `敌方伤害技能 ${skill.id} (${skill.name}) 的 effect.coefficient=${coefficient} 超过标定带上限 ` +
        `${ENEMY_SKILL_COEFFICIENT_MAX}（P20-034 收口带 0.35~0.55；判据④只拦 Boss 战，小怪配超同样会让一次技能远超普攻）`
      );
      continue;
    }
    validCount++;
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 敌方伤害技能 coefficient 有 ${errors.length} 处不合规:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 敌方伤害技能 coefficient 校验通过：${validCount} 个伤害技能均显式声明且落在标定带内`);
  }
  return validCount;
}

/**
 * 危险度排序（数值越大越危险），与 `EnemyData.dangerLevel` 的联合类型逐值对应。
 *
 * 校验器需要"≥ 危险"这样的序比较，而 `DangerLevel` 是字符串字面量联合（运行时不消费，
 * 仅 UI 标签），没有序，故在此显式登记一档表。新增危险度等级时必须同步本表，
 * 否则未知等级按 0 处理（不触发 `skillPool` 要求），属可见的保守降级。
 */
const DANGER_LEVEL_RANK: Record<string, number> = {
  '普通': 0,
  '困难': 1,
  '危险': 2,
  '极危险': 3,
  '致命': 4,
};

/** 要求"必须配 skillPool"的最低危险度档（P20-036 判据⑤：危险及以上） */
const SKILL_POOL_REQUIRED_DANGER_RANK = DANGER_LEVEL_RANK['危险'];

/**
 * 数值区间不变量校验（P20-036）
 *
 * 此前 12 个 DEV 校验全是**引用与顺序**类（ID 是否存在、阈值是否降序），对"数值配错"
 * 零覆盖——P20-003 / 013 / 015 / 033 / 034 全靠人工发现，第十七、十八轮又各修过一批调平问题。
 * 本函数补齐可静态判定的三条数值判据，与既有校验的分工如下（避免重复实现）：
 *
 * - 判据①「区域 levelRange vs 敌人基准 HP/伤害的 TTK 区间」**不在本函数实现**：
 *   TTK 需要玩家侧战斗模型（同档装备、属性分配、防御减免、随机项派生），约 200 行且依赖
 *   玩家数值，属于**测试侧资产**。它已由 `test/data/balance-invariants.test.ts` 的
 *   不变量 A/B/C 全量覆盖，把该模型复制进 `src` 只会让校验器长出玩家依赖并产生双份口径。
 * - 判据②「Boss 基准等级不得越出所在区域 levelRange」已由 `validateBossLevelRanges` 承担。
 * - 判据③④⑤ 由本函数实现，逐条如下。
 *
 * ### 判据③ collect 任务目标量的可完成性
 * `config_quests.ts` 只写 `target`（要几个），`config_bosses.ts` 只写 `dropRate/min/max`
 * （每场给几个），两列互不引用，配错任一列都不会报错、只会让玩家永远交不齐。断言：
 * - collect 目标必须声明 `itemId`（`validateQuestData` 只校验"引用是否存在"，
 *   对"引用缺失"是 `obj.itemId && ...` 直接跳过 → 该目标永不推进）；
 * - `target` 必须 ≥ 1；
 * - 目标物必须有**可获取来源**：区域掉落池可达（与 `exploration/service.ts`
 *   `isItemInAreaWindow` 同口径——非装备只受 `maxLevel + 2` 上限约束），
 *   或任一 Boss `drops` 掉落它；
 * - 若唯一来源是 Boss 掉落（区域池不可达），按 `avg(minAmount, maxAmount) × dropRate`
 *   取单场期望上限，凑满 `target` 所需场次不得超过 `COLLECT_TARGET_MAX_BOSS_BATTLES`；
 * - 若目标物在**任务板面所在区域**内既不可掉落也无本地 Boss 产出（必须跨区域刷）→ 告警。
 *
 * 「任务奖励」刻意不计入来源集合：奖励是"完成后的产出"，当成"完成所需输入"会构成自举循环。
 *
 * ### 判据④ 阶段倍率 × 技能 coefficient 总上限
 * 敌方技能伤害 = `round(攻击属性 × coefficient + value)`，而 Boss 阶段 `statMultipliers`
 * 先整体放大同一攻击属性再喂进该公式，两者叠乘无上限（P20-034 的成因）。P20-034 已把
 * coefficient 收口到 0.35~0.55，本判据则**锁住这个收口不回潮**：任一新配置让
 * 「阶段倍率 × coefficient」超过 `ENEMY_SKILL_PHASE_MULTIPLIER_MAX` 即报错。
 * 上限刻意只在配置层生效（不在运行时钳制），理由见该常量的取值推导。
 * 只统计真正消费 coefficient 的伤害类技能（`magic_damage` / `physical_damage`），
 * buff / debuff / 治疗类走各自的口径（治疗见 `validateEnemyHealSkills`）。
 *
 * ### 判据⑤ 危险及以上的小怪必须配 skillPool
 * `config_mobs.ts` 46 只小怪**一律没有** `skillPool` 与 `aiStrategy`，全部落到 `balanced`
 * 回退——敌方技能系统与策略差异在 100% 小怪战斗中空转。危险度标签（危险/极危险/致命）
 * 是对玩家的**承诺**（UI 徽章写着"危险"），承诺却无机制支撑，故要求该档及以上的小怪
 * 至少配一个技能；低于该档的小怪保持纯普攻是合法设计，不参与本判据也不计入通过数。
 *
 * @returns 通过的断言条目数（③ 的 collect 目标 + ④ 的「阶段 × 技能」配对 + ⑤ 的高危小怪）；
 *          违例输出 console.error，跨区域收集输出 console.warn
 */
export function validateNumericBands(): number {
  const errors: string[] = [];
  const warnings: string[] = [];
  let validCount = 0;

  // ==================== 判据③：collect 任务目标量 vs 可获取来源 ====================

  /** 掉落池可达性只需"是否存在某个区域的上限容得下该物品"（非装备无下限约束） */
  const maxAreaLevel = LOCATIONS.reduce((max, loc) => Math.max(max, loc.levelRange[1]), 0);
  /** 区域 id → 该区域内 Boss 能掉落的 itemId 集合（用于"板面区域内是否拿得到"判定） */
  const dropsByLocation = new Map<string, Set<string>>();
  /** itemId → 单场期望掉落量上限（跨所有 Boss 取最大） */
  const bossDropExpectedByItem = new Map<string, number>();
  for (const loc of LOCATIONS) {
    const items = new Set<string>();
    for (const bossId of loc.bosses ?? []) {
      const boss = BOSSES.find(b => b.id === bossId);
      for (const drop of boss?.drops ?? []) {
        items.add(drop.itemId);
        const expected = ((drop.minAmount + drop.maxAmount) / 2) * drop.dropRate;
        bossDropExpectedByItem.set(drop.itemId, Math.max(bossDropExpectedByItem.get(drop.itemId) ?? 0, expected));
      }
    }
    dropsByLocation.set(loc.id, items);
  }
  const lootItemById = new Map(LOOT_ITEMS.map(item => [item.id, item]));
  const boardLevelById = new Map(LOCATIONS.map(loc => [loc.id, loc.levelRange]));

  for (const quest of QUESTS) {
    for (const obj of quest.objectives) {
      if (obj.type !== 'collect') continue;

      if (!obj.itemId) {
        errors.push(`任务 ${quest.id} (${quest.title}) 的 collect 目标 "${obj.key}" 未声明 itemId，进度永不推进`);
        continue;
      }
      if (obj.target < 1) {
        errors.push(`任务 ${quest.id} (${quest.title}) 的 collect 目标 "${obj.key}" target=${obj.target} 小于 1，永远无法完成`);
        continue;
      }

      const item = lootItemById.get(obj.itemId);
      const itemLevel = item?.level ?? 0;
      const reachableByLootPool = itemLevel <= maxAreaLevel + 2;
      const bossExpected = bossDropExpectedByItem.get(obj.itemId) ?? 0;

      if (!reachableByLootPool && bossExpected <= 0) {
        errors.push(
          `任务 ${quest.id} (${quest.title}) 的收集目标物 "${obj.itemId}"（等级 ${itemLevel}）无任何获取来源：` +
          `无区域掉落池可达（最高区域上限 ${maxAreaLevel} + 2）且无 Boss 掉落，target=${obj.target} 不可能完成`
        );
        continue;
      }

      if (!reachableByLootPool) {
        const battles = Math.ceil(obj.target / bossExpected);
        if (battles > COLLECT_TARGET_MAX_BOSS_BATTLES) {
          errors.push(
            `任务 ${quest.id} (${quest.title}) 的收集目标物 "${obj.itemId}" 唯一来源是 Boss 掉落` +
            `（单场期望上限 ${bossExpected.toFixed(2)}），凑满 target=${obj.target} 需 ${battles} 场，` +
            `超过上限 ${COLLECT_TARGET_MAX_BOSS_BATTLES} 场`
          );
          continue;
        }
      }

      // 板面区域内是否拿得到：区域掉落池命中 或 该区域任一 Boss 掉落
      const boardRange = boardLevelById.get(quest.boardId);
      if (boardRange) {
        const inBoardArea = itemLevel <= boardRange[1] + 2;
        const boardBossDrop = dropsByLocation.get(quest.boardId)?.has(obj.itemId) ?? false;
        if (!inBoardArea && !boardBossDrop) {
          warnings.push(
            `任务 ${quest.id} (${quest.title}) 的板面区域 ${quest.boardId}（levelRange [${boardRange[0]}, ${boardRange[1]}]）` +
            `内拿不到收集目标物 "${obj.itemId}"（等级 ${itemLevel}），玩家必须跨区域刷取`
          );
        }
      }
      validCount++;
    }
  }

  // ==================== 判据④：阶段倍率 × 狂暴倍率 × 技能 coefficient 总上限 ====================

  const abilityById = new Map(MONSTER_ABILITIES.map(ability => [ability.id, ability]));
  for (const boss of BOSSES) {
    const phases = boss.phases ?? [];
    if (phases.length === 0) continue;

    // P21-017：把 `enrage` 的第三段乘区计入。狂暴把 base 两攻整体再乘一次
    // （`boss/engine.ts` 的 enrage 执行器），且 P12-008 后每次 `applyPhaseStats` 都按
    // `runtime.enraged` 补回，一旦触发就不再复位。原判据只乘 `statMultipliers`，
    // 于是「阶段倍率 × 狂暴 × coefficient」的中间段完全不被统计：
    // 亡者领主「死亡挣扎」魔攻 ×1.5 × 狂暴 1.5 × death_grip 缺省 1.0 = 2.25 > 上限 2.0，
    // 校验器却算得 1.5 放行。
    // 取交口径与运行时一致：
    // - 阶段按 `hpThreshold` 降序规范化（与 `phaseManager.normalizePhases` 同规则），
    //   降序即战斗中的时间序，HP 由高到低逐个进入；
    // - 狂暴是单向棘轮，故按时间序累计「至此为止的最大狂暴倍率」，
    //   未触发过狂暴的阶段不计入（避免把不可能同时出现的组合误判为超限）。
    const chronological = phases
      .map((phase, idx) => ({ phase, idx }))
      .sort((a, b) => b.phase.hpThreshold - a.phase.hpThreshold);
    const enrageFactorByPhase = new Array<number>(phases.length).fill(1);
    let enrageFactor = 1;
    for (const { phase, idx } of chronological) {
      const enrage = phase.mechanics?.find(m => m.type === 'enrage');
      if (enrage) {
        const raw = enrage.params?.attackMultiplier;
        const declared = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
          ? raw
          : BOSS_ENRAGE_ATTACK_MULTIPLIER_DEFAULT;
        enrageFactor = Math.max(enrageFactor, declared);
      }
      enrageFactorByPhase[idx] = enrageFactor;
    }

    for (const skillId of boss.skillPool ?? []) {
      const skill = abilityById.get(skillId);
      // 引用有效性由 validateBossSkillPool 负责，此处只关心已被消费的 coefficient
      if (!skill) continue;
      if (skill.type !== 'magic_damage' && skill.type !== 'physical_damage') continue;
      // P21-016：缺省口径与 `enemy/store.ts` 取同一常量，不再各写一个 1
      const coefficient = skill.effect.coefficient ?? ENEMY_SKILL_COEFFICIENT_DEFAULT;
      // 与 `enemy/store.ts` 的 `skill.type === 'magic_damage' ? magicAttack : physicalAttack` 同口径
      const statKey = skill.type === 'magic_damage' ? 'magicAttack' : 'physicalAttack';
      for (let i = 0; i < phases.length; i++) {
        const multiplier = phases[i].statMultipliers?.[statKey] ?? 1;
        const enrage = enrageFactorByPhase[i];
        const total = multiplier * enrage * coefficient;
        if (total > ENEMY_SKILL_PHASE_MULTIPLIER_MAX) {
          errors.push(
            `Boss ${boss.id} (${boss.name}) 的 phases[${i}] "${phases[i].name}" ${statKey}×${multiplier}` +
            `${enrage > 1 ? ` × 狂暴×${enrage}` : ''} ` +
            `与技能 ${skill.id} coefficient=${coefficient} 叠乘为 ${total.toFixed(2)}，` +
            `超过总倍率上限 ${ENEMY_SKILL_PHASE_MULTIPLIER_MAX}（P20-034 的"阶段倍率 × 技能系数"无上限缺陷，需调平）`
          );
        } else {
          validCount++;
        }
      }
    }
  }

  // ==================== 判据⑤：危险及以上的小怪必须配 skillPool ====================

  for (const mob of MOBS) {
    if ((DANGER_LEVEL_RANK[mob.dangerLevel] ?? 0) < SKILL_POOL_REQUIRED_DANGER_RANK) continue;
    if (!mob.skillPool || mob.skillPool.length === 0) {
      errors.push(
        `小怪 ${mob.id} (${mob.name}) 的 dangerLevel="${mob.dangerLevel}" 属高危档` +
        `（≥ "危险"），但未配置 skillPool，敌方技能系统对其完全空转，危险度标签无机制支撑`
      );
      continue;
    }
    validCount++;
  }

  if (warnings.length > 0) {
    console.warn(`[数据校验] 收集任务存在 ${warnings.length} 处「板面区域内拿不到目标物」:`);
    warnings.forEach(w => console.warn(`  - ${w}`));
  }
  if (errors.length > 0) {
    console.error(`[数据校验] 数值区间存在 ${errors.length} 处违例:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 数值区间校验通过：${validCount} 项断言成立（collect 可完成性 / 阶段×技能总倍率 / 高危小怪技能池）`);
  }
  return validCount;
}

/**
 * 校验被动 `stat_modifier` 的词条 key 是否被引擎消费（P21-005）
 *
 * 病理：被动效果 `stat` 是自由字符串，而消费方（伤害管线 / 暴击 / 闪避 / 治疗 / 法力）
 * 各自只认自己硬编码的几个 key。写了没人认识的 key **不会报错、不会告警**，
 * 玩家侧表现为「被动栏挂着、日志播『触发被动』，数值分毫未动」——
 * 本轮排查时 32 条 `stat_modifier` 里有 15 条属此类。
 *
 * 判据（与 P20-036「配置 key 必须落在引擎白名单内」同族）：
 * - key 归一（`normalizeStatModKey`，兼容 IndexedDB 里的历史别名）后落在
 *   `STAT_MOD_CONSUMER` 键集内 → 计为有效；
 * - 落在 `STAT_MOD_UNWIRED`（已登记但缺层未接线）→ **告警**并单列，不混进错误数，
 *   由测试钉住该集合不得长大；
 * - 其余（拼错 / 新增无人消费的词条）→ **错误**。
 *
 * @returns 已接线的词条条数
 */
export function validatePassiveStatKeys(): number {
  const errors: string[] = [];
  const pending: string[] = [];
  let validCount = 0;

  for (const passive of CLASS_PASSIVES) {
    if (passive.effect.type !== 'stat_modifier') continue;
    const stat = passive.effect.stat;
    const canonical = normalizeStatModKey(stat);
    if (canonical !== undefined && Object.prototype.hasOwnProperty.call(STAT_MOD_CONSUMER, canonical)) {
      validCount++;
      continue;
    }
    const label = `被动 ${passive.id} (${passive.name}) 的词条 stat="${stat ?? '<未声明>'}"`;
    if (canonical !== undefined && Object.prototype.hasOwnProperty.call(STAT_MOD_UNWIRED, canonical)) {
      pending.push(`${label} 已登记为「未接线」：${STAT_MOD_UNWIRED[canonical]}`);
    } else {
      errors.push(`${label} 无任何消费方（已接线 key：${Object.keys(STAT_MOD_CONSUMER).join(' / ')}）`);
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 被动词条存在 ${errors.length} 处无人消费:`);
    errors.forEach(e => console.error(`  - ${e}`));
  }
  if (pending.length > 0) {
    console.warn(`[数据校验] 被动词条存在 ${pending.length} 处「已登记未接线」:`);
    pending.forEach(e => console.warn(`  - ${e}`));
  }
  if (errors.length === 0 && pending.length === 0) {
    console.log(`[数据校验] 被动词条校验通过：${validCount} 条 stat_modifier 均有消费方`);
  }

  return validCount;
}

/**
 * 校验特殊动作技能不承担技能层价格（P21-010）
 *
 * 判据：带 `specialAction`（召唤 / 解散宠物）的技能，其 `resourceCost` 必须为 0。
 * 这类技能的实际花费由它所操作的对象单源决定（宠物表 `cost`，在 `usePetAction.summon`
 * 成功后扣除），技能层再写一份就是双重计费：修复前 `hunter_summon_pet` 写着 10，
 * 召狼实扣 40（10 + 30）而日志只写 30，与技能描述「集中值消耗依宠物类型而定」矛盾。
 *
 * 引擎侧（`usePlayerSkill.playerSkill`）对这类技能一律不作技能层资源判定、不作扣除，
 * 因此本校验拦的是「配置又悄悄写回一个价格」——那种写法在旧存档上不会生效，
 * 只会让面板显示的价格与实付不一致。
 *
 * @returns 合规的特殊动作技能条数
 */
export function validateSpecialActionSkillCost(): number {
  const errors: string[] = [];
  let validCount = 0;

  for (const group of CLASS_ABILITIES) {
    for (const skill of group.skills) {
      const action = (skill as { specialAction?: string }).specialAction;
      if (!action) continue;
      const cost = (skill as { resourceCost?: number }).resourceCost ?? 0;
      if (cost > 0) {
        errors.push(
          `技能 ${skill.id} (${skill.name}) 是特殊动作技能（${action}）却写着 resourceCost=${cost}，`
          + `会与宠物表 cost 双重计费，须归 0`,
        );
      } else {
        validCount++;
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 特殊动作技能存在 ${errors.length} 处技能层价格:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 特殊动作技能校验通过：${validCount} 条自身均不定价（价格由宠物表 cost 单源决定）`);
  }

  return validCount;
}

/**
 * C3：附魔条目 / 分解规则 / 能力接线三条校验（DES-007）
 *
 * 1) 每条附魔：凭据存在且为消耗品、属性白名单、单属性 ≤ 4、成功率 0~100、
 *    词条 key 必须在引擎消费表内；
 * 2) 每条分解规则：产物为 material 且 rarity ≤ rare、禁清单、表内价值 = 实时售价、
 *    实际返还比例与收益红线逐条枚举同稀有度装备验证；
 * 3) 能力接线：声明 enchantable / deconstructable 的装备必须有处理器
 *    （P20-032 复盘：配置了不生效必须可见）。
 *
 * @returns 校验通过的附魔条目 + 分解规则条数
 */
export function validateEnchantAndDeconstruct(): number {
  // 单测会按需 mock 物品表为空做隔离；空物品表时无法判定凭据/产物引用，直接跳过
  if (LOOT_ITEMS.length === 0) return 0;
  const items = new Map<string, (typeof LOOT_ITEMS)[number]>();
  for (const item of [...LOOT_ITEMS, ...EQUIPMENT_ITEMS, ...SET_PARTS]) {
    items.set(item.id, item as (typeof LOOT_ITEMS)[number]);
  }

  const errors: string[] = [];
  const seenDefIds = new Set<string>();
  for (const def of ENCHANT_DEFINITIONS) {
    if (seenDefIds.has(def.id)) errors.push(`附魔 ID 重复：${def.id}`);
    seenDefIds.add(def.id);
    errors.push(...validateEnchantDefinition(def, items).map(e => `附魔 ${def.id}：${e}`));
  }

  const seenRarities = new Set<string>();
  for (const rule of DECONSTRUCT_RULES) {
    if (seenRarities.has(rule.id)) errors.push(`分解规则稀有度重复：${rule.id}`);
    seenRarities.add(rule.id);
    errors.push(...validateDeconstructRule(rule, items).map(e => `分解规则 ${rule.id}：${e}`));
  }

  const wiringWarnings = auditCapabilityWiring(
    [...EQUIPMENT_ITEMS, ...SET_PARTS, ...CLASS_EQUIPMENT] as never[],
    CAPABILITY_REGISTRY,
  );

  if (errors.length > 0) {
    console.error(`[数据校验] 附魔/分解配置存在 ${errors.length} 处问题：`);
    errors.forEach(e => console.error(`  - ${e}`));
  }
  if (wiringWarnings.length > 0) {
    console.error(`[数据校验] 能力接线告警 ${wiringWarnings.length} 条：`);
    wiringWarnings.forEach(w => console.error(`  - ${w}`));
  }
  if (errors.length === 0 && wiringWarnings.length === 0) {
    console.log(
      `[数据校验] 附魔/分解配置校验通过：${ENCHANT_DEFINITIONS.length} 条附魔、`
      + `${DECONSTRUCT_RULES.length} 条分解规则、能力接线完整`,
    );
  }
  return ENCHANT_DEFINITIONS.length + DECONSTRUCT_RULES.length;
}

// 开发环境自动执行校验（生产环境构建时 import.meta.env.DEV 为 false，整段会被 tree-shaking）
if (import.meta.env.DEV) {
  validateLocationData();  validateQuestData();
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
  // 2026-11-25 口径：装备掉落等级只跟地图等级绑定，Boss 固定掉落不得越出出现地图等级
  validateBossDropLevels();
  // P20-033①：敌方治疗技能的配置与治疗口径一致性
  validateEnemyHealSkills();
  // P21-005：被动词条 key 必须被引擎消费（曾有 15 条词条静默无效）
  validatePassiveStatKeys();
  // P21-010：特殊动作技能自身不定价（价格由宠物表 cost 单源决定）
  validateSpecialActionSkillCost();
  // P21-016：敌方伤害技能必须显式声明有效的 coefficient（漏配曾按 1.0 结算）
  validateEnemyDamageCoefficients();
  // P21-018：Boss 阶段机制类型必须落在引擎注册表内（拼错即整场静默失效）
  validateBossMechanicTypes();
  // P21-046：同阶段同类型重复机制告警
  validateBossMechanicUniqueness();
  // C3：附魔条目 / 分解规则 / 能力接线（DES-007）
  validateEnchantAndDeconstruct();
}
