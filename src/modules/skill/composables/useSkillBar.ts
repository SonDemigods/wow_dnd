/**
 * @fileoverview 技能栏管理 Composable（P3-155 拆分自 store.ts）
 * @description 提供技能装备、卸下和交换功能。
 * @module skill/composables
 */
import { useCharacterStore } from '@/modules/character';
import { validateSkillBarSlot, isSkillEquipped } from '../service';
import type { SkillState } from './useSkillState';
import type { SkillSlotIndex } from '../types';

export function useSkillBar(state: SkillState) {
  const { skills, skillBar, skillTemplates, persist } = state;

  async function equipSkill(skillId: string, slotIndex: SkillSlotIndex): Promise<boolean> {
    if (!validateSkillBarSlot(slotIndex)) return false;

    const skill = skills.value.find(s => s.id === skillId)
      || skillTemplates.value.get(skillId);
    if (!skill) return false;

    const characterStore = useCharacterStore();
    if (skill.unlockLevel > characterStore.level) return false;

    // P15-413 修复：同一技能已装备时拒绝再次装备，否则同一技能可占满 4 个槽位
    if (isSkillEquipped(skillBar.value, skillId)) return false;

    if (!skills.value.some(s => s.id === skillId)) {
      // P17-010：从模板直接装备时自动入列的技能默认 rank 1（与 learnSkill 同口径）
      skills.value.push({ ...skill, rank: 1 });
    }

    skillBar.value.slots[slotIndex] = skillId;
    await persist();
    return true;
  }

  /**
   * 卸下技能：清除技能栏中第一个匹配该 ID 的槽位
   *
   * P15-413 语义固化：槽位模型下同一技能只应占一个槽（equipSkill 已查重），
   * 历史脏数据中若存在多个同 ID 槽位，此处仅清首个，由调用方（UI）逐个触发。
   */
  async function unequipSkill(skillId: string): Promise<boolean> {
    const slotIndex = skillBar.value.slots.findIndex(s => s === skillId);
    if (slotIndex === -1) return false;

    skillBar.value.slots[slotIndex] = null;
    await persist();
    return true;
  }

  async function swapSkills(slotIndex1: SkillSlotIndex, slotIndex2: SkillSlotIndex): Promise<boolean> {
    // P15-413 修复：索引来自存档/网络 JSON 时可能为负数或越界（负键经 JSON 往返会被丢弃），
    // 未校验会写入 slots[-1] 这类非法键，静默丢失交换结果
    if (!validateSkillBarSlot(slotIndex1) || !validateSkillBarSlot(slotIndex2)) return false;
    if (slotIndex1 === slotIndex2) return false;

    const temp = skillBar.value.slots[slotIndex1];
    skillBar.value.slots[slotIndex1] = skillBar.value.slots[slotIndex2];
    skillBar.value.slots[slotIndex2] = temp;

    await persist();
    return true;
  }

  return { equipSkill, unequipSkill, swapSkills };
}
