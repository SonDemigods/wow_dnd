/**
 * @fileoverview 战斗 UI 辅助 Composable（P3-163 拆分自 CombatPopup.vue）
 * @description 封装战斗界面中纯展示性质的辅助函数，包括技能消耗文本、效果图标、伤害类型样式等。
 *              这些函数不依赖 DOM refs，仅依赖 combatStore / characterStore / talentStore 数据。
 * @module composables
 */
import { useCombatStore, getEffectiveSkillCost } from '@/modules/combat';
import { useCharacterStore } from '@/modules/character';
import { useTalentStore } from '@/modules/character/talents';
import { useSkillDisplay } from '@/composables/useSkillDisplay';
import { describeEffect } from '@/modules/item/descriptors';
import { EFFECT_ICONS as CONFIG_EFFECT_ICONS, EFFECT_ICON_FALLBACK } from '@/config/icons';
// P21-041：资源中文名单源（深路径导入，避免经 combat 桶文件连带拉入 combat store）
import { RESOURCE_TYPE_NAMES, type ResourceType } from '@/modules/combat/resources/types';
// P19-015：buff / debuff 分类的唯一来源（与驱散、宠物状态条共用同一张表）
import { isBuffEffectType, isDebuffEffectType, getEffectTypeName } from '@/modules/combat/effects';
import type { Skill } from '@/modules/skill';
import type { Item } from '@/modules/inventory';
import type { CombatLog } from '@/modules/combat';

// P21-041：资源中文名收口到 `combat/resources/types` 的单源表（Record<ResourceType, string>）。
// 本文件原先自持一份 `Record<string, string>`，缺 `rune` 键（亡灵骑士符文技能的消耗文案
// 因此印成「5  」空名），且把 runic_power 错标成「符文」（那是 rune 的名字）。

const EFFECT_ICONS = CONFIG_EFFECT_ICONS;

export function useCombatUiHelpers() {
  const combatStore = useCombatStore();
  const characterStore = useCharacterStore();
  const talentStore = useTalentStore();
  const { getSkillEffectBrief, getTargetTypeName } = useSkillDisplay();

  /**
   * P18-004：天赋「资源消耗减免」比例
   *
   * 置灰判定与消耗文案必须走与权威施放链（`usePlayerSkill` / `castSkill`）同一口径，
   * 否则会出现「按钮按原价置灰、实际按折后扣除」，玩家在临界资源下无法点击技能。
   */
  function getCostReduction(): number {
    return talentStore.effectSummary.resourceCostReduction ?? 0;
  }

  function getSkillCostText(skill: Skill): string {
    const reduction = getCostReduction();
    if (skill.resourceType && skill.resourceCost) {
      const name = RESOURCE_TYPE_NAMES[skill.resourceType as ResourceType] ?? '';
      const effective = getEffectiveSkillCost(skill.resourceCost, reduction);
      return effective === skill.resourceCost
        ? `${effective} ${name}`
        : `${skill.resourceCost}→${effective} ${name}`;
    }
    const mpCost = skill.mpCost ?? 0;
    const effectiveMp = getEffectiveSkillCost(mpCost, reduction);
    return effectiveMp === mpCost ? `${effectiveMp} MP` : `${mpCost}→${effectiveMp} MP`;
  }

  function canCastSkill(skill: Skill): boolean {
    const reduction = getCostReduction();
    if (characterStore.mana < getEffectiveSkillCost(skill.mpCost ?? 0, reduction)) return false;
    // P18-004：专属资源判定委托 combatStore，避免 UI 再内联一份按原价的重复实现
    // P20-002 修复：叠加德鲁伊形态技能池门禁——切形态后不在当前形态技能池内的技能
    // 必须在技能面板上就不可用，否则玩家会看到「能点但被施放链拒绝」的不一致体验；
    // 非德鲁伊恒为 true（口径见 combatContext.isSkillAllowedByForm）
    return combatStore.canCastSkill(skill, reduction) && combatStore.isSkillAllowedInForm(skill.id);
  }

  function getHpPercent(e: { hp: number; maxHp: number }): number {
    // P10-043 修复：maxHp=0 时避免除零得到 Infinity 并被 Math.min 夹成 100，直接返回 0
    if (e.maxHp <= 0) return 0;
    return Math.max(0, Math.min(100, (e.hp / e.maxHp) * 100));
  }

  /**
   * 取某一排（前排 / 后排）的敌人，按列号稳定排序
   *
   * 2D 档布局改造：原来是"固定 3×2 六格 + 逐列查询 + 空位画占位卡"，两个敌人时
   * 画面里一半是灰掉的空位，真正有信息的卡片被挤到一角。改成一排一个容器、
   * 一排里 N 个敌人 N 张卡，空排整排不渲染，位置语义（前/后排）仍由 `enemyPositions` 决定。
   */
  function getEnemiesInRow(row: 'front' | 'back') {
    const positions = combatStore.enemyPositions;
    return combatStore.enemies
      .map(enemy => ({ enemy, pos: positions[enemy.id] }))
      .filter(item => item.pos && item.pos.row === row)
      .sort((a, b) => (a.pos?.col ?? 0) - (b.pos?.col ?? 0))
      .map(item => item.enemy);
  }

  function getEnemyEffects(enemyId: string) {
    return combatStore.enemyEffects[enemyId]?.effects || [];
  }

  function getEnemyEffectCount(enemyId: string): number {
    return getEnemyEffects(enemyId).length;
  }

  function buildItemDescription(info: Item): string {
    if (info.kind === 'consumable' && info.effects.length > 0) {
      return info.effects.map(describeEffect).join('，');
    }
    return info.description || '';
  }

  function getSkillEffectText(skill: Skill): string {
    return getSkillEffectBrief(skill, characterStore.effectiveStats);
  }

  function getTargetTypeText(targetType?: 'single' | 'all_enemies' | 'self' | 'ally'): string {
    if (!targetType || targetType === 'single') return '';
    return getTargetTypeName(targetType);
  }

  function getDamageTypeClass(log: CombatLog): string {
    if (log.eventType === 'combat_skill_cast') return 'magic-damage';
    if (log.eventType === 'combat_critical') return 'crit-damage';
    return 'physical-damage';
  }

  function getDamageTypeIcon(log: CombatLog): string {
    if (log.eventType === 'combat_skill_cast') return 'magic-swirl';
    if (log.eventType === 'combat_critical') return 'sword-clash';
    return 'pointy-sword';
  }

  // P19-015 修复：分类不再在本文件硬编码清单（原表缺 thorn / taunt / defend_stance，
  // 与驱散侧的增益集合不一致，导致同一效果「驱散按增益移除、UI 按减益展示」语义相反、
  // thorn 数值既无 + 也无 −）。改由 effects 层的 BUFF/DEBUFF 分类表统一驱动。
  function isBuffEffect(type: string): boolean {
    return isBuffEffectType(type);
  }

  function isDebuffEffect(type: string): boolean {
    return isDebuffEffectType(type);
  }

  function formatEffectValue(type: string, value: number): string {
    // P20-023 修复：标记型效果（嘲讽 / 眩晕 / 沉默等 value 恒为 0）不显示数值，
    // 原实现渲染成「嘲讽 -0」，玩家读作「减了 0 点」的无效信息
    if (value === 0) return '';
    if (isBuffEffect(type)) return `+${value}`;
    // P5-015 修复：debuff 显示为负值
    if (isDebuffEffect(type)) return `-${value}`;
    return `${value}`;
  }

  function getEffectIcon(type: string): string {
    return EFFECT_ICONS[type] || EFFECT_ICON_FALLBACK;
  }

  return {
    getSkillCostText, canCastSkill, getHpPercent,
    getEnemiesInRow, getEnemyEffects, getEnemyEffectCount,
    buildItemDescription, getSkillEffectText, getTargetTypeText,
    getDamageTypeClass, getDamageTypeIcon,
    isBuffEffect, isDebuffEffect, formatEffectValue, getEffectIcon,
    // P20-023：效果徽章的名字也走全库唯一中文名表，组件不得再建私有表
    getEffectTypeName,
  };
}
