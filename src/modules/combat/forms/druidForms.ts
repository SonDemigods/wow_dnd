/**
 * @fileoverview 德鲁伊形态数据（Phase 6.3）
 * @description 定义 4 种德鲁伊形态的属性加成和可用技能。
 *              形态切换由 forms/service.ts 处理，形态效果应用到战斗由 combat Store 消费。
 * @module combat/forms
 */
import type { DruidForm, DruidFormType } from './types';
// P20-002 修复：形态技能池防悬空校验需读取技能表（data 层为只读配置，方向合法）
import { CLASS_ABILITIES } from '@/data/config_skills';

/**
 * 全部德鲁伊形态定义
 *
 * 设计原则：
 * 1. 每种形态有明确的定位（坦克/输出/施法/平衡）
 * 2. 形态间属性差异明显，鼓励根据战况切换
 * 3. 切换形态恢复 10% 生命，作为切换的奖励
 * 4. 技能集互斥，人形形态可使用所有基础技能
 *
 * ## P20-002 修复：`availableSkills` 技能池划分依据
 *
 * 原配置的 16 个 id（`moonfire` / `wrath` / `shred` / `starfall` …）在
 * `src/data/config_skills.ts` 中**一个都不存在**，真实德鲁伊技能 id 均带 `druid_` 前缀，
 * 因此形态互斥语义在生产环境等于 0（技能面板与施放链都过滤不出任何可施放技能）。
 * 现改引技能表真实存在的 16 个德鲁伊技能（`class_id: 'druid'` 分组），按形态风味划分：
 *
 * | 形态 | 定位 | 划分口径 |
 * |------|------|----------|
 * | humanoid | 平衡施法/治疗 | 全部恢复系（rejuvenation/lifebloom/regrowth）+ 平衡系直伤（wrath/moonfire/thorns）+ 控制（entangling_roots） |
 * | bear | 坦克/生存 | 自身减益与回复（barkskin/berserking_regeneration/rejuvenation）+ 唯一的近战物理（feral_charge） |
 * | cat | 敏捷近战物理 | 物理伤害系（shred/feral_charge）+ 战斗内回复（berserking_regeneration） |
 * | moonkin | 远程法术爆发 | 全部奥术/自然法术（starfire/wrath/sunfire/moonfire/hurricane/typhoon/stars_fall） |
 *
 * 划分只取「形态风味」，不为凑数跨职业取 id：技能池内的 id 必须属于 `class_id: 'druid'`
 * 分组（由 `validateDruidFormSkillRefs` 在 DEV 期断言）。物理系技能在熊/猎豹可用、
 * 法术系在枭兽可用，治疗与控制在人形/熊可用，符合"切形态即换打法"的招牌机制。
 */
export const DRUID_FORMS: Record<DruidFormType, DruidForm> = {
  // ============================================================
  // 人形形态：平衡的施法形态
  // ============================================================
  humanoid: {
    id: 'humanoid',
    name: '人形形态',
    icon: 'game-icons:elf-helmet',
    description: '平衡的施法形态，可使用治疗和平衡法术',
    modifiers: {
      statModifiers: {},
      hpMultiplier: 1.0,
      damageMultiplier: 1.0,
      defenseMultiplier: 1.0,
      speedMultiplier: 1.0
    },
    availableSkills: [
      'druid_wrath',
      'druid_moonfire',
      'druid_thorns',
      'druid_rejuvenation',
      'druid_lifebloom',
      'druid_regrowth',
      'druid_entangling_roots'
    ],
    healPercent: 0.10
  },

  // ============================================================
  // 熊形态：坦克形态，高生命高防御
  // ============================================================
  bear: {
    id: 'bear',
    name: '熊形态',
    icon: 'game-icons:bear-face',
    description: '坚韧的坦克形态，生命和防御大幅提升',
    modifiers: {
      statModifiers: { str: 5, con: 8, dex: -3, int: -5, wis: -3 },
      hpMultiplier: 1.3,       // +30% 生命
      damageMultiplier: 0.9,   // -10% 伤害
      defenseMultiplier: 1.3,  // +30% 防御
      speedMultiplier: 0.8     // -20% 速度
    },
    availableSkills: [
      'druid_feral_charge',
      'druid_barkskin',
      'druid_berserking_regeneration',
      'druid_rejuvenation'
    ],
    healPercent: 0.10
  },

  // ============================================================
  // 猎豹形态：近战输出，高敏捷高暴击
  // ============================================================
  cat: {
    id: 'cat',
    name: '猎豹形态',
    icon: 'game-icons:cat',
    description: '敏捷的近战输出形态，暴击和速度大幅提升',
    modifiers: {
      statModifiers: { str: 3, dex: 8, con: -2, int: -5, wis: -3 },
      hpMultiplier: 0.9,       // -10% 生命
      damageMultiplier: 1.2,   // +20% 伤害
      defenseMultiplier: 0.9,  // -10% 防御
      speedMultiplier: 1.3     // +30% 速度
    },
    availableSkills: [
      'druid_shred',
      'druid_feral_charge',
      'druid_berserking_regeneration'
    ],
    healPercent: 0.10
  },

  // ============================================================
  // 枭兽形态：远程法术输出，高智力高暴击
  // ============================================================
  moonkin: {
    id: 'moonkin',
    name: '枭兽形态',
    icon: 'game-icons:owl',
    description: '远程法术输出形态，魔法伤害和暴击大幅提升',
    modifiers: {
      statModifiers: { str: -3, dex: -2, con: 3, int: 8, wis: 5 },
      hpMultiplier: 1.1,       // +10% 生命
      damageMultiplier: 1.15,  // +15% 伤害
      defenseMultiplier: 1.1,  // +10% 防御
      speedMultiplier: 0.9     // -10% 速度
    },
    availableSkills: [
      'druid_starfire',
      'druid_wrath',
      'druid_moonfire',
      'druid_sunfire',
      'druid_hurricane',
      'druid_typhoon',
      'druid_stars_fall'
    ],
    healPercent: 0.10
  }
};

/**
 * 默认初始形态（人形）
 */
export const DEFAULT_FORM: DruidFormType = 'humanoid';

/**
 * 根据形态 ID 获取形态定义
 * @param formType - 形态 ID
 * @returns 形态定义
 */
export function getFormByType(formType: DruidFormType): DruidForm {
  return DRUID_FORMS[formType];
}

/**
 * 获取所有形态定义列表
 * @returns 全部形态数组
 */
export function getAllForms(): DruidForm[] {
  return Object.values(DRUID_FORMS);
}

/**
 * 获取德鲁伊可切换的目标形态列表（不含当前形态）
 * @param currentForm - 当前形态
 * @returns 可切换的形态列表
 */
export function getSwitchableForms(currentForm: DruidFormType): DruidForm[] {
  return Object.values(DRUID_FORMS).filter(form => form.id !== currentForm);
}

/**
 * 校验形态技能池引用的技能 id 全部存在且属于德鲁伊（P20-002 防复发校验）
 *
 * 缺陷：形态技能池原先配的 16 个 id 在技能表里一个都没有，而形态过滤一旦接线生效，
 * 后果不是"报错"而是"所有技能都不可用"——典型的静默配置失效，必须靠校验兜住。
 * 与 `src/data/validate.ts` 同口径：校验逻辑本身是纯函数（可在单测中直接断言），
 * 自动执行只在 `import.meta.env.DEV` 块内，生产构建整段被 tree-shaking，运行时零开销。
 *
 * 校验规则：`availableSkills` 的每个 id 必须存在于 `CLASS_ABILITIES` 的 `druid` 分组。
 *
 * @returns 校验通过的「形态 × 技能」引用数量；存在无效引用时在控制台输出错误日志
 */
export function validateDruidFormSkillRefs(): number {
  const druidSkillIds = new Set(
    CLASS_ABILITIES.filter(g => g.class_id === 'druid').flatMap(g => g.skills.map(s => s.id))
  );
  const errors: string[] = [];
  let validCount = 0;

  for (const form of Object.values(DRUID_FORMS)) {
    for (const skillId of form.availableSkills) {
      if (druidSkillIds.has(skillId)) {
        validCount++;
      } else {
        errors.push(`形态 ${form.id} (${form.name}) 的 availableSkills 引用了不存在或非德鲁伊的技能 "${skillId}"`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[数据校验] 德鲁伊形态技能池存在 ${errors.length} 处无效引用:`);
    errors.forEach(e => console.error(`  - ${e}`));
  } else {
    console.log(`[数据校验] 德鲁伊形态技能池校验通过：${validCount} 处「形态 × 技能」引用均为真实德鲁伊技能`);
  }
  return validCount;
}

// 开发环境自动执行形态技能池校验（生产构建 import.meta.env.DEV 为 false，整段被 tree-shaking）
if (import.meta.env.DEV) {
  validateDruidFormSkillRefs();
}
