<template>
  <div class="skills-content">
    <div class="skill-bar-section">
      <h3>已记忆技能 (战斗中使用)</h3>
      <div class="skill-bar" :key="barRenderKey">
        <div
          v-for="(slot, index) in skillBarSlots"
          :key="slot.index"
          :class="['bar-slot', { empty: !slot.skill, selected: selectedSlotIndex === index }]"
          @click="selectBarSlot(index)"
        >
          <BaseIcon v-if="slot.skill" :name="slot.skill.icon" :gradient="characterStore.classId" :size="24" />
          <span v-if="slot.skill" class="bar-name">{{ slot.skill.name }}</span>
          <span v-if="!slot.skill" class="bar-empty">+</span>
        </div>
      </div>
    </div>

    <div class="skills-grid-section">
      <h3>已学习技能</h3>
      <div ref="skillsGridContainerRef" class="skills-grid">
        <RecycleScroller
          :items="skillsGridData"
          :item-size="skillsItemSize"
          :grid-items="skillsGridItems"
          :item-secondary-size="skillsItemSize"
          key-field="id"
          class="skills-scroller"
        >
          <template #default="{ item }">
            <div
              :class="['skill-slot', { equipped: isSkillEquipped(item.skill.id), locked: !canUnlock(item.skill), selected: selectedSkill?.id === item.skill.id }]"
              @click="selectSkill(item.skill)"
            >
              <BaseIcon :name="item.skill.icon" :gradient="characterStore.classId" :size="24" />
              <span v-if="!canUnlock(item.skill)" class="lock-badge"><BaseIcon :name="COMMON_ICONS.padlock" :size="14" /></span>
              <span v-if="isSkillEquipped(item.skill.id)" class="equipped-badge"><BaseIcon :name="COMMON_ICONS.checkMark" gradient="heal" :size="14" /></span>
            </div>
          </template>
        </RecycleScroller>
      </div>
    </div>

    <div :class="['skill-detail', { locked: selectedSkill && !canUnlock(selectedSkill) }]">
      <template v-if="selectedSkill">
        <div class="detail-top">
          <div class="detail-header">
            <BaseIcon :name="selectedSkill.icon" :gradient="characterStore.classId" :size="36" />
            <div class="detail-info">
              <h3>{{ selectedSkill.name }}</h3>
              <SkillTags :skill="selectedSkill" />
            </div>
          </div>
          <div class="detail-actions">
            <button
              v-if="isSkillEquipped(selectedSkill.id)"
              class="action-btn forget"
              @click="deactivateSkill(selectedSkill.id)"
            >
              遗忘
            </button>
            <button
              v-else-if="canUnlock(selectedSkill)"
              class="action-btn memorize"
              @click="activateSkill(selectedSkill.id)"
            >
              记忆
            </button>
          </div>
        </div>
        <p class="detail-desc">{{ selectedSkill.description }}</p>
        <div class="detail-bottom">
          <div class="detail-effect">
            <span class="effect-label">效果:</span>
            <span :class="['effect-value', selectedSkill.type]">{{ getEffectText(selectedSkill) }}</span>
          </div>
          <div class="detail-level-req">
            <template v-if="!canUnlock(selectedSkill)">
              <span class="level-lock-icon"><BaseIcon :name="COMMON_ICONS.padlock" :size="14" /></span>
              <span class="level-lock-text">需要等级 {{ selectedSkill.unlockLevel }}</span>
            </template>
            <template v-else>
              <span class="level-unlock-icon"><BaseIcon :name="COMMON_ICONS.checkMark" gradient="heal" :size="14" /></span>
              <span class="level-unlock-text">解锁等级 {{ selectedSkill.unlockLevel }}</span>
            </template>
          </div>
          <!-- P17-010：技能升级线（已学技能显示等级与升级入口） -->
          <div v-if="isLearned(selectedSkill)" class="detail-rank">
            <span class="rank-label">技能等级</span>
            <span class="rank-value">{{ getRank(selectedSkill) }}/{{ SKILL_RANK_RULES.maxRank }}</span>
            <span class="rank-points">剩余技能点 {{ availableSkillPoints }}</span>
            <button
              class="action-btn upgrade"
              :disabled="!canUpgrade(selectedSkill)"
              @click="handleUpgrade(selectedSkill.id)"
            >
              升级
            </button>
          </div>
        </div>
      </template>
      <EmptyState v-else icon="sword-clash" text="点击技能查看详情" />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 技能面板内容组件（无 BasePopup 外壳）
 * @description 展示角色已学习技能与战斗技能栏，支持记忆/遗忘到技能槽位。供 BuildPopup 分段复用。
 */
import { ref, computed, onMounted } from 'vue';
import { RecycleScroller } from 'vue-virtual-scroller';
import { useSkillStore, SKILL_RANK_RULES } from '@/modules/skill';
import { useCharacterStore } from '@/modules/character';
import { eventBus, GameEvents } from '@/modules/bus';
import { useToast } from '@/composables/useToast';
import { errorHandler } from '@/services/ErrorHandler';
import { useSkillDisplay } from '@/composables/useSkillDisplay';
import { useResponsiveGrid } from '@/composables/useResponsiveGrid';
import type { Skill, SkillSlotIndex } from '@/modules/skill';
import SkillTags from '../../common/SkillTags.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS } from '@/config/icons';
import EmptyState from '../../common/EmptyState.vue';

const skillsStore = useSkillStore();
const characterStore = useCharacterStore();
const toast = useToast();

const selectedSkill = ref<Skill | null>(null);
const selectedSlotIndex = ref<SkillSlotIndex | null>(null);
const classSkills = ref<Skill[]>([]);
const barRenderKey = ref(0);

/** 虚拟网格容器 ref，供 useResponsiveGrid 测量宽度计算列数 */
const skillsGridContainerRef = ref<HTMLElement | null>(null);
const { gridItems: skillsGridItems, itemSize: skillsItemSize } = useResponsiveGrid(skillsGridContainerRef, 48, 6);

/** RecycleScroller 渲染数据：技能列表映射为带 id 的条目 */
const skillsGridData = computed(() =>
  classSkills.value.map(skill => ({ id: skill.id, skill }))
);

const skillBarSlots = computed(() => {
  void barRenderKey.value;
  return skillsStore.skillBarSlots;
});

const { getSkillEffectText } = useSkillDisplay();

function getEffectText(skill: Skill): string {
  // P17-010：已学技能用运行时实例（携带 rank），展示值随技能等级缩放
  const learned = skillsStore.skills.find(s => s.id === skill.id);
  return getSkillEffectText(learned ?? skill, characterStore.effectiveStats);
}

// ==================== P17-010 技能升级线 ====================

/** 剩余技能点 */
const availableSkillPoints = computed(() => skillsStore.availableSkillPoints);

/** 技能是否已学（已学才有等级与升级入口） */
function isLearned(skill: Skill): boolean {
  return skillsStore.skills.some(s => s.id === skill.id);
}

/** 已学技能的当前等级（模板缺省 1） */
function getRank(skill: Skill): number {
  return skillsStore.skills.find(s => s.id === skill.id)?.rank ?? 1;
}

/** 可升级判定：已学 + 未满级 + 剩余技能点足够 */
function canUpgrade(skill: Skill): boolean {
  return isLearned(skill)
    && getRank(skill) < SKILL_RANK_RULES.maxRank
    && availableSkillPoints.value >= SKILL_RANK_RULES.upgradeCost;
}

/** 升级技能并给出反馈 */
async function handleUpgrade(skillId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'skill_upgrade' });
  const success = await skillsStore.upgradeSkill(skillId);
  const name = skillsStore.getSkill(skillId)?.name || '技能';
  if (success) {
    const newRank = skillsStore.skills.find(s => s.id === skillId)?.rank ?? 1;
    toast.show({ message: `「${name}」提升到 ${newRank} 级`, type: 'success' });
  } else {
    toast.show({ message: '技能升级失败：技能点不足或已达等级上限', type: 'warning' });
  }
}

function isSkillEquipped(skillId: string): boolean {
  return skillsStore.skillBar.slots.includes(skillId);
}

function canUnlock(skill: Skill): boolean {
  return skill.unlockLevel <= characterStore.level;
}

function selectSkill(skill: Skill) {
  selectedSkill.value = skill;
  // P11-603 修复：切换选中技能时清除槽位选中状态，避免误装备到之前选中的槽位
  selectedSlotIndex.value = null;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'skill_select' });
}

function selectBarSlot(index: number) {
  selectedSlotIndex.value = index as SkillSlotIndex;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'skill_bar_slot' });
  const slot = skillBarSlots.value[index];
  if (slot.skill) {
    selectedSkill.value = slot.skill;
  }
}

async function activateSkill(skillId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'skill_memorize' });
  // P15-984 修复：与 SkillsPopup 对齐——await equipSkill/unequipSkill 并按返回值给出
  // toast 反馈，成功后才递增 barRenderKey；并补齐 P14-903 的槽满替换提示
  // （查重逻辑由 skill 模块 equipSkill 内部承担，此处不重复实现）
  try {
    const targetSlot = selectedSlotIndex.value ?? findEmptySlot();
    let success = false;
    if (targetSlot === null) {
      const skillAtSlot0 = skillsStore.skillBar.slots[0];
      if (skillAtSlot0) {
        await skillsStore.unequipSkill(skillAtSlot0);
        // P14-903 修复（对齐 SkillsPopup）：技能槽已满时明确提示被替换的技能
        const replacedName = skillsStore.getSkill(skillAtSlot0)?.name || '原技能';
        const newSkillName = skillsStore.getSkill(skillId)?.name || selectedSkill.value?.name || '新技能';
        toast.show({
          message: `技能槽已满，已记忆「${newSkillName}」并替换「${replacedName}」`,
          type: 'warning'
        });
      }
      success = await skillsStore.equipSkill(skillId, 0);
    } else {
      success = await skillsStore.equipSkill(skillId, targetSlot);
    }
    if (!success) {
      toast.show({ message: '技能记忆失败，请重试', type: 'danger' });
      return;
    }
    selectedSlotIndex.value = null;
    barRenderKey.value++;
  } catch (err) {
    console.error('[SkillsPanel] activateSkill 失败:', err);
    toast.show({ message: '技能记忆失败，请重试', type: 'danger' });
  }
}

async function deactivateSkill(skillId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'skill_forget' });
  // P15-984 修复：与 SkillsPopup 对齐——await unequipSkill 并按返回值反馈，
  // 成功后才清空选中与递增 barRenderKey
  try {
    const slotIndex = skillsStore.skillBar.slots.findIndex(id => id === skillId);
    if (slotIndex !== -1) {
      const success = await skillsStore.unequipSkill(skillId);
      if (!success) {
        toast.show({ message: '技能遗忘失败，请重试', type: 'danger' });
        return;
      }
    }
    if (selectedSkill.value?.id === skillId) {
      selectedSkill.value = null;
    }
    barRenderKey.value++;
  } catch (err) {
    console.error('[SkillsPanel] deactivateSkill 失败:', err);
    toast.show({ message: '技能遗忘失败，请重试', type: 'danger' });
  }
}

function findEmptySlot(): SkillSlotIndex | null {
  // P11-604 修复：统一使用 slot === null 判空，与 SkillsPopup 保持一致
  const emptyIndex = skillsStore.skillBar.slots.findIndex(slot => slot === null);
  return emptyIndex !== -1 ? (emptyIndex as SkillSlotIndex) : null;
}

async function loadClassSkills() {
  const classId = characterStore.classId;
  if (classId) {
    const templates = await skillsStore.getSkillTemplatesByClass(classId);
    classSkills.value = [...templates].sort((a, b) => a.unlockLevel - b.unlockLevel);
  } else {
    classSkills.value = [];
  }
}

async function loadData() {
  try {
    const id = characterStore.currentCharacterId;
    if (!id) return;
    await skillsStore.initialize(id);
    await loadClassSkills();
  } catch (e) {
    console.error('[SkillsPanel] loadData 失败:', e);
    errorHandler.report(e);
    toast.show({ message: '加载技能数据失败，请重试', type: 'danger' });
  }
}

onMounted(async () => {
  await loadData();
});
</script>

<style lang="less" scoped>
.skills-content {
  display: flex;
  flex-direction: column;
  gap: @spacing-2xl;
}

.skill-bar-section h3,
.skills-grid-section h3 {
  font-size: @font-base;
  color: @accent-color;
  margin-bottom: @spacing-md;
  font-weight: @font-weight-bold;
}

.skill-bar {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: @spacing-md;
  background: @overlay-dim;
  padding: @spacing-lg;
  border-radius: @radius-md;
  border: @border-card;
}

.bar-slot {
  position: relative;
  padding: @spacing-lg @spacing-sm;
  background: @white-05;
  border: @border-card;
  border-radius: @radius-md;
  text-align: center;
  cursor: pointer;
  transition: all @transition-quick;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: @spacing-xs;
  min-height: 60px;
  justify-content: center;
  animation: scaleIn 0.3s ease;
}

.bar-slot:hover {
  background: @white-10;
  border-color: @color-dodge;
}

.bar-slot.selected {
  border-color: @accent-color;
  background: @gold-bg-hover;
  box-shadow: 0 0 10px @gold-border;
}

.bar-slot.empty {
  border-style: dashed;
  border-color: @color-dark-line;
}

.bar-icon {
  font-size: @font-3xl;
}

.bar-name {
  font-size: @font-2xs;
  color: @popup-text-color;
  font-weight: @font-weight-bold;
}

.bar-empty {
  font-size: @font-4xl;
  color: @color-dark-line;
}

.skills-grid {
  background: @overlay-dim;
  padding: @spacing-lg;
  border-radius: @radius-md;
  border: @border-card;
}

.skills-scroller {
  max-height: 180px;
  .custom-scrollbar();
}

.skills-scroller :deep(.vue-recycle-scroller__item-view) {
  padding: 3px;
  box-sizing: border-box;
}

.skill-slot {
  width: 100%;
  height: 100%;
  background: @white-05;
  border: @border-card;
  border-radius: @radius-sm;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all @transition-quick;
  position: relative;
  box-sizing: border-box;
}

.skill-slot:hover {
  background: @white-10;
  transform: translateY(-2px);
}

.skill-slot.equipped {
  border-color: @heal-hp;
  background: @green-bg-hover;
}

.skill-slot.locked {
  opacity: @opacity-faded;
  cursor: not-allowed;
}

.skill-slot.locked:hover {
  transform: none;
}

.skill-slot.selected {
  background: @gold-bg-active;
  border-color: transparent;
}

.skill-slot.equipped.selected {
  border-color: @heal-hp;
}

.skill-icon {
  font-size: @font-3xl;
}

.lock-badge {
  position: absolute;
  top: -2px;
  right: -2px;
  font-size: @font-2xs;
}

.equipped-badge {
  position: absolute;
  bottom: -2px;
  right: -2px;
  font-size: @font-2xs;
  color: @heal-hp;
  background: @overlay-heavy;
  border-radius: 50%;
  width: @spacing-2xl;
  height: @spacing-2xl;
  display: flex;
  align-items: center;
  justify-content: center;
}

.skill-detail {
  background: @overlay-mid;
  border-radius: @radius-md;
  padding: @spacing-2xl;
  border: @border-sm;
  flex-shrink: 0;
  min-height: 80px;
  transition: all @transition-normal;
}

.skill-detail.locked {
  border-color: @color-dodge;
  opacity: @opacity-high;
}

.detail-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: @spacing-xl;
  margin-bottom: @spacing-lg;
}

.detail-header {
  display: flex;
  align-items: flex-start;
  gap: @spacing-xl;
  flex: 1;
}

.detail-icon {
  font-size: 36px;
  flex-shrink: 0;
}

.skill-detail.locked .detail-icon {
  filter: grayscale(0.5);
}

.detail-info {
  flex: 1;
}

.detail-info h3 {
  font-size: @font-lg;
  color: @popup-text-color;
  font-weight: @font-weight-bold;
  margin: 0 0 @spacing-sm 0;
}

.skill-detail.locked .detail-info h3 {
  color: #999;
}

.detail-actions {
  flex-shrink: 0;
}

.action-btn {
  .action-btn-base();
  padding: @spacing-md @spacing-3xl;
  border: none;
  border-radius: @radius-sm;
  font-size: @font-base;
  transition: all @transition-quick;

  &:hover {
    filter: brightness(1.1);
  }

  &:active {
    transform: translateY(0);
  }
}

.action-btn.memorize {
  background: linear-gradient(135deg, @heal-hp, #45a049);
  color: @popup-text-color;
}

.action-btn.forget {
  background: linear-gradient(135deg, @damage-physical, #ee5a24);
  color: @popup-text-color;
}

.detail-desc {
  color: #aaa;
  font-size: @font-base;
  margin: 0 0 @spacing-lg 0;
  line-height: 1.4;
}

.skill-detail.locked .detail-desc {
  color: #777;
}

.detail-bottom {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.detail-effect {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
}

.effect-label {
  font-size: @font-sm;
  color: @color-dodge;
}

.effect-value {
  font-size: @font-base;
  font-weight: @font-weight-bold;
}

.effect-value.physical_damage {
  color: @damage-physical;
}

.effect-value.magic_damage {
  color: @damage-magic;
}

.effect-value.heal {
  color: @heal-hp;
}

.skill-detail.locked .effect-value {
  color: @color-dodge;
}

.detail-level-req {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  padding: @spacing-xs @spacing-lg;
  border-radius: @radius-sm;
  font-size: @font-sm;
  font-weight: @font-weight-bold;
}

.level-lock-icon {
  font-size: @font-sm;
}

.level-lock-text {
  color: @damage-physical;
}

.detail-level-req:has(.level-lock-icon) {
  background: rgba(255, 107, 107, 0.15);
  border: 1px solid rgba(255, 107, 107, 0.3);
}

.level-unlock-icon {
  font-size: @font-sm;
}

.level-unlock-text {
  color: @heal-hp;
}

.detail-level-req:has(.level-unlock-icon) {
  background: @green-bg;
  border: 1px solid rgba(76, 175, 80, 0.2);
}

@media (max-width: 600px) {
  .skill-bar {
    gap: @spacing-sm;
    padding: @spacing-md;
  }

  .bar-slot {
    padding: @spacing-md @spacing-xs;
    min-height: 50px;
  }

  .bar-icon {
    font-size: @font-xl;
  }

  .bar-name {
    font-size: 9px;
  }

  .skills-scroller {
    max-height: 130px;
  }
}
// ==================== P17-010 技能升级 ====================
.detail-rank {
  display: flex;
  align-items: center;
  gap: 8px;

  .rank-label {
    opacity: 0.75;
    font-size: 12px;
  }

  .rank-value {
    font-weight: 600;
  }

  .rank-points {
    opacity: 0.75;
    font-size: 12px;
    margin-left: auto;
  }

  .action-btn.upgrade:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}
</style>