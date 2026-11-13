/**
 * @fileoverview 技能展示公共 composable
 * @description 提供技能类型、目标类型、效果文本等展示相关的工具函数，供 SkillsPopup 和 CombatPopup 共用
 *
 * P3-122 修复：映射表 key 由 `string` 收窄为 `SkillType`/`EffectType`/`TargetType` 精确联合类型，
 * 拼写错误可在编译期发现，避免运行时静默 fallback。
 */

import type { Skill, SkillType } from '@/modules/skill';
import type { EffectType } from '@/modules/combat/effects/effect-type';
// P20-023 修复：效果中文名全库唯一来源。本文件原有私有 `effectTypeNames` 表，
// 与 `CombatPopup.vue` 的组件私有表措辞不同，导致同一效果在战斗徽章与宠物状态条上显示不一致。
import { getEffectTypeName, isEffectType } from '@/modules/combat/effects/effect-type';
import type { Stats } from '@/modules/character';
import { calculateSkillDamage } from '@/modules/skill';
import { useCombatStore } from '@/modules/combat/store';
import { getActivePinia } from 'pinia';
import { useCharacterStore } from '@/modules/character';

/**
 * P15-987：取与战斗结算同口径的终结技消耗量（consumedAmount）用于展示。
 *
 * 结算侧（usePlayerSkill → castSkill → calculateSkillDamage）对 skill.scalingResource
 * 终结技按 `base × consumedAmount × scalingMultiplier` 缩放，consumedAmount = 施放时
 * 战斗内该副资源的 currentValue（施放即全量消耗）。展示侧原实现未传该参数，
 * 导致战斗按钮/详情按未缩放 base 显示，远低于实际结算值。
 *
 * 口径：
 * - 非终结技返回 undefined，calculateSkillDamage 保持现行未缩放行为；
 * - 终结技在战斗内从 combatStore.resourceSystems 惰性读取当前值（只读不消耗），
 *   并取 ≥1 下限（结算侧要求至少 1 点才可施放）；
 * - 战斗外（资源系统未初始化/无该资源）返回 undefined，维持原 base 展示。
 */
function getDisplayConsumedAmount(skill: Skill): number | undefined {
  if (!skill.scalingResource) return undefined;
  const scalingSys = useCombatStore().resourceSystems.find(
    sys => sys.type === skill.scalingResource
  );
  if (!scalingSys) return undefined;
  return scalingSys.currentValue >= 1 ? scalingSys.currentValue : 1;
}

/**
 * P20-035①：展示侧的 tier 取值等级（= 施法者当前等级）
 *
 * 结算侧 `castSkill` 传入 `characterStore.level`，展示侧必须同口径，
 * 否则战斗按钮/详情会按旧 tier 低估实际伤害（P15-987 立下的"展示值=结算值"规矩）。
 *
 * 无活动 pinia（纯函数单测、状态树未初始化）时返回 undefined，
 * 由 `calculateSkillDamage` 回退 `unlockLevel` 旧口径。
 */
function getDisplayLevel(): number | undefined {
  return getActivePinia() ? useCharacterStore().level : undefined;
}

/**
 * 技能目标类型
 *
 * 与 `Skill.targetType` 字段类型保持一致，确保映射表 key 与业务类型对齐。
 */
type TargetType = 'single' | 'all_enemies' | 'self' | 'ally';

/** 技能类型中文名映射 */
const skillTypeNames: Record<SkillType, string> = {
  physical_damage: '物理伤害',
  magic_damage: '魔法伤害',
  health_restore: '生命恢复',
  mana_restore: '法力恢复',
  buff: '增益',
  debuff: '减益'
};

/** 技能类型图标映射 */
const skillTypeIcons: Record<SkillType, string> = {
  physical_damage: 'game-icons:sword-clash',
  magic_damage: 'game-icons:magic-swirl',
  health_restore: 'game-icons:health-increase',
  mana_restore: 'game-icons:magic-palm',
  buff: 'game-icons:upgrade',
  debuff: 'game-icons:armor-downgrade'
};

/** 目标类型中文名映射 */
const targetTypeNames: Record<TargetType, string> = {
  single: '单体',
  all_enemies: '多目标',
  self: '自身',
  ally: '友方'
};

export function useSkillDisplay() {
  /** 获取技能类型中文名 */
  function getSkillTypeName(type: SkillType): string {
    return skillTypeNames[type] ?? type;
  }

  /** 获取技能类型图标 */
  function getSkillTypeIcon(type: SkillType): string {
    return skillTypeIcons[type] ?? 'game-icons:sparkles';
  }

  /** 获取目标类型中文名 */
  function getTargetTypeName(type: TargetType): string {
    return targetTypeNames[type] ?? type;
  }

  /** 获取技能效果描述文本（详细版，用于技能详情面板） */
  function getSkillEffectText(skill: Skill, stats?: Stats): string {
    if (!skill.effect) return '';
    const { type, value } = skill.effect;
    // P20-035①：tier 取值等级与结算侧同口径（缺省回退 unlockLevel）
    const tierLevel = getDisplayLevel();
    // P15-987：三处展示计算补传与结算侧同口径的 consumedAmount（终结技缩放，非终结技为 undefined）
    if (type === 'physical_damage' || type === 'magic_damage') {
      const estimated = stats ? calculateSkillDamage(skill, stats, getDisplayConsumedAmount(skill), tierLevel) : value;
      return `造成 ${estimated} 点伤害`;
    }
    if (type === 'health_restore') {
      const estimated = stats ? calculateSkillDamage(skill, stats, getDisplayConsumedAmount(skill), tierLevel) : value;
      return `恢复 ${estimated} 点生命值`;
    }
    if (type === 'mana_restore') {
      const estimated = stats ? calculateSkillDamage(skill, stats, getDisplayConsumedAmount(skill), tierLevel) : value;
      return `恢复 ${estimated} 点法力值`;
    }
    if (type === 'buff' && skill.buffs) {
      return skill.buffs.map(b => {
        const names: Partial<Record<EffectType, string>> = {
          shield: `护盾 +${b.value}`, attack_up: `攻击 +${b.value}`,
          defense_up: `防御 +${b.value}`, speed_up: `速度 +${b.value}`,
          regen: `每回合回复 ${b.value}`
        };
        // P20-023 修复：表未登记的**合法**效果类型（thorn / defend_stance 等）回落到全库中文名表，
        // 原 `?? b.type` 会把英文枚举直接渲染给玩家；非 EffectType 的脏数据仍原样透出，便于定位配置错误
        // 标记型效果（value 为 0）不带数值后缀，避免出现「防御姿态 +0」
        const buffValue = b.value === 0 ? '' : ` +${b.value}`;
        const label = names[b.type]
          ?? (isEffectType(b.type) ? `${getEffectTypeName(b.type)}${buffValue}` : b.type);
        return `${label} (${b.turns}回合)`;
      }).join('，');
    }
    if (type === 'debuff' && skill.buffs) {
      return skill.buffs.map(b => {
        const names: Partial<Record<EffectType, string>> = {
          poison: `每回合中毒伤害 ${b.value}`, burn: `每回合灼烧伤害 ${b.value}`,
          stun: `眩晕`, attack_down: `攻击 -${b.value}`,
          defense_down: `防御 -${b.value}`, speed_down: `速度 -${b.value}`,
          silence: `沉默`
        };
        // P20-023 修复：同上，未登记的**合法**减益类型（vulnerable / taunt）回落中文名；
        // 标记型效果（value 为 0）不带数值后缀，避免出现「嘲讽 -0」
        const fallbackValue = b.value === 0 ? '' : ` -${b.value}`;
        const label = names[b.type]
          ?? (isEffectType(b.type) ? `${getEffectTypeName(b.type)}${fallbackValue}` : b.type);
        return `${label} (${b.turns}回合)`;
      }).join('，');
    }
    // P14-931 修复：buff/debuff 为空时 fallthrough 显示 value，可能为 undefined
    return `${value ?? 0}`;
  }

  /** 获取技能效果简述（紧凑版，用于战斗按钮） */
  function getSkillEffectBrief(skill: Skill, stats?: Stats): string {
    const effect = skill.effect;
    if (!effect) return '';
    const value = effect.value ?? 0;
    // P15-987：战斗按钮简述同样补传终结技消耗量，与结算口径一致
    // P20-035①：tier 取值等级同样与结算侧同口径
    const estimated = stats ? calculateSkillDamage(skill, stats, getDisplayConsumedAmount(skill), getDisplayLevel()) : value;
    switch (effect.type) {
      case 'physical_damage': return `物理伤害${estimated}`;
      case 'magic_damage': return `魔法伤害${estimated}`;
      case 'health_restore': return `生命恢复${estimated}`;
      case 'mana_restore': return `法力恢复${estimated}`;
      case 'buff': {
        if (skill.buffs && skill.buffs.length > 0) {
          const names = skill.buffs.map(b => getEffectTypeName(b.type));
          return `增益:${names.join('/')}`;
        }
        return '增益';
      }
      case 'debuff': {
        if (skill.buffs && skill.buffs.length > 0) {
          const names = skill.buffs.map(b => getEffectTypeName(b.type));
          return `减益:${names.join('/')}`;
        }
        return '减益';
      }
      default: return '';
    }
  }

  return {
    getSkillTypeName,
    getSkillTypeIcon,
    getTargetTypeName,
    // P20-023：透出 effects 层的中文名函数，保持 `useSkillDisplay().getEffectTypeName` 调用方不变
    getEffectTypeName,
    getSkillEffectText,
    getSkillEffectBrief
  };
}
