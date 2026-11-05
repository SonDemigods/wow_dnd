/**
 * @fileoverview 技能学习 Composable（P3-155 拆分自 store.ts）
 * @description 提供技能学习和等级解锁检查功能。
 * @module skill/composables
 */
import { useCharacterStore } from '@/modules/character';
import { canLearnSkill } from '../service';
import { SKILL_RANK_RULES } from '../types';
import type { SkillState } from './useSkillState';
import type { Skill } from '../types';

export function useSkillLearning(state: SkillState) {
  const { skills, skillBar, skillTemplates, availableSkillPoints, persist, logSkillLearned } = state;

  async function learnSkill(skillId: string): Promise<boolean> {
    const template = skillTemplates.value.get(skillId);
    if (!template) return false;

    const characterStore = useCharacterStore();
    if (!canLearnSkill(template, characterStore.level, skills.value)) {
      return false;
    }

    skills.value.push({ ...template, rank: 1 });

    const emptySlot = skillBar.value.slots.findIndex(s => s === null);
    if (emptySlot !== -1) {
      skillBar.value.slots[emptySlot] = skillId;
    }

    await persist();
    logSkillLearned(template);

    return true;
  }

  async function checkLevelUnlocks(shouldAutoEquip: boolean = true): Promise<void> {
    const characterStore = useCharacterStore();
    const characterLevel = characterStore.level;

    let hasNewSkills = false;

    skillTemplates.value.forEach((template: Skill) => {
      const exists = skills.value.some(s => s.id === template.id);
      if (!exists && template.unlockLevel <= characterLevel) {
        skills.value.push({ ...template, rank: 1 });
        hasNewSkills = true;

        if (shouldAutoEquip) {
          const emptySlot = skillBar.value.slots.findIndex(s => s === null);
          if (emptySlot !== -1) {
            skillBar.value.slots[emptySlot] = template.id;
          }
        }

        logSkillLearned(template);
      }
    });

    if (hasNewSkills) {
      await persist();
    }
  }

  /**
   * 提升技能等级（P17-010 技能升级线）
   *
   * 门禁：技能已学、未达等级上限（SKILL_RANK_RULES.maxRank）、剩余技能点足够
   * （每级消耗 SKILL_RANK_RULES.upgradeCost 点）。成功后立即持久化。
   *
   * @param skillId - 要升级的技能 ID
   * @returns 是否升级成功
   */
  async function upgradeSkill(skillId: string): Promise<boolean> {
    const skill = skills.value.find(s => s.id === skillId);
    if (!skill) return false;

    const rank = skill.rank ?? 1;
    if (rank >= SKILL_RANK_RULES.maxRank) return false;
    if (availableSkillPoints.value < SKILL_RANK_RULES.upgradeCost) return false;

    skill.rank = rank + 1;
    await persist();
    return true;
  }

  return { learnSkill, checkLevelUnlocks, upgradeSkill };
}
