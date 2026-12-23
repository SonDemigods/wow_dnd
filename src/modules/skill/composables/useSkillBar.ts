/**
 * @fileoverview 技能栏管理 Composable（P3-155 拆分自 store.ts）
 * @description 提供技能装备、卸下和交换功能。
 * @module skill/composables
 */
import { useCharacterStore } from '@/modules/character';
// P21-042：装备门禁与施法侧共用解锁判据（天赋 active_unlock 解锁的技能不得装不上技能栏）
import { useTalentStore } from '@/modules/character/talents';
import { validateSkillBarSlot, isSkillEquipped, isSkillUnlocked } from '../service';
import type { SkillState } from './useSkillState';
import type { SkillSlotIndex } from '../types';

export function useSkillBar(state: SkillState) {
  const { skills, skillBar, skillTemplates, persist } = state;

  /** 解析可装备的技能（已学列表优先，其次模板），解析不到返回 null */
  function resolveEquipableSkill(skillId: string) {
    return skills.value.find(s => s.id === skillId) || skillTemplates.value.get(skillId) || null;
  }

  /**
   * 装备可行性预检：只做判定不改动任何状态
   *
   * P18-010：把原先内联在 equipSkill 里的四道校验（槽位合法 / 技能可解析 /
   * 等级达标 / 未重复装备）抽成纯函数，供 equipSkill 与 replaceSkillAtSlot
   * 共用同一口径，避免 UI 侧「先遗忘再判定」时口径分叉。
   */
  function canEquipSkill(skillId: string, slotIndex: SkillSlotIndex): boolean {
    if (!validateSkillBarSlot(slotIndex)) return false;

    const skill = resolveEquipableSkill(skillId);
    if (!skill) return false;

    // P21-042：改走 `service.isSkillUnlocked` 单源判据。修前这里只看 `unlockLevel`，
    // 天赋 active_unlock 解锁的技能在等级不足时「能施放却装不进技能栏」。
    if (!isSkillUnlocked(skill, {
      level: useCharacterStore().level,
      talentUnlockedIds: useTalentStore().effectSummary.unlockedSkills,
    })) return false;

    // P15-413 修复：同一技能已装备时拒绝再次装备，否则同一技能可占满 4 个槽位
    if (isSkillEquipped(skillBar.value, skillId)) return false;

    return true;
  }

  /** 通过预检后写入槽位并落库；调用方必须先用 canEquipSkill 判定 */
  function writeEquippedSkill(skillId: string, slotIndex: SkillSlotIndex): void {
    const skill = resolveEquipableSkill(skillId);
    if (!skill) return;

    if (!skills.value.some(s => s.id === skillId)) {
      // P17-010：从模板直接装备时自动入列的技能默认 rank 1（与 learnSkill 同口径）
      skills.value.push({ ...skill, rank: 1 });
    }

    skillBar.value.slots[slotIndex] = skillId;
  }

  async function equipSkill(skillId: string, slotIndex: SkillSlotIndex): Promise<boolean> {
    if (!canEquipSkill(skillId, slotIndex)) return false;

    writeEquippedSkill(skillId, slotIndex);
    await persist();
    return true;
  }

  /**
   * 原子替换指定槽位（P18-010）
   *
   * 槽满时的替换语义：先在目标槽位上完成全部可行性校验，再一次性写入新技能，
   * 校验不通过时槽位保持原技能不变（不会先遗忘旧的再报失败），因此不存在
   * 「旧技能已持久化遗忘、新技能没记住」的不可逆丢失。
   *
   * @param slotIndex - 被替换的槽位
   * @param skillId - 要装备的技能
   * @returns `true` = 替换成功并已落库
   */
  async function replaceSkillAtSlot(slotIndex: SkillSlotIndex, skillId: string): Promise<boolean> {
    if (!canEquipSkill(skillId, slotIndex)) return false;

    // 被顶替的技能仍留在已学列表中，玩家可随时重新装备
    writeEquippedSkill(skillId, slotIndex);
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

  return { equipSkill, replaceSkillAtSlot, unequipSkill, swapSkills };
}
