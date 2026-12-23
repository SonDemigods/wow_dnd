<template>
  <BasePopup :visible="visible" title="任务看板" @close="$emit('close')">
    <template #default>
      <div class="quest-tabs">
        <button 
          :class="['tab-btn', { active: currentTab === 'available' }]"
          @click="switchTab('available')"
        >
          可接取任务
        </button>
        <button 
          :class="['tab-btn', { active: currentTab === 'turnin' }]"
          @click="switchTab('turnin')"
        >
          可交付任务
        </button>
      </div>

      <div v-if="currentTab === 'available'" class="quest-list">
        <DynamicScroller
          v-if="availableQuests.length"
          :items="availableQuests"
          :min-item-size="120"
          key-field="id"
          class="quest-scroller"
        >
          <template #default="{ item: quest, index, active }">
            <DynamicScrollerItem :item="quest" :active="active" :data-index="index">
              <div class="quest-card available">
                <div class="quest-icon"><BaseIcon :name="getQuestIcon(quest.type)" gradient="gold" :size="34" /></div>
                <div class="quest-content">
                  <div class="quest-header-row">
                    <h3>{{ quest.title }}</h3>
                    <span class="quest-level">Lv.{{ quest.levelRequirement }}</span>
                  </div>
                  <p class="quest-desc">{{ quest.description }}</p>
                  <div class="quest-objectives">
                    <div
                      v-for="obj in quest.objectives"
                      :key="obj.key"
                      class="objective"
                    >
                      <span class="objective-text">{{ getObjectiveText(obj) }}</span>
                      <span class="objective-target">{{ obj.target }}</span>
                    </div>
                  </div>
                  <div class="quest-rewards">
                    <span v-if="quest.goldReward"><BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> {{ quest.goldReward }}</span>
                    <span v-if="quest.xpReward"><BaseIcon name="star-formation" gradient="gold" :size="14" /> {{ quest.xpReward }}</span>
                    <span v-if="quest.itemRewards?.length"><BaseIcon :name="COMMON_ICONS.chest" gradient="gold" :size="14" /> {{ quest.itemRewards.length }}</span>
                  </div>
                  <button
                    class="accept-btn"
                    :disabled="characterLevel < quest.levelRequirement"
                    @click="acceptQuest(quest.id)"
                  >
                    接取
                  </button>
                </div>
              </div>
            </DynamicScrollerItem>
          </template>
        </DynamicScroller>
        <EmptyState v-else icon="notebook" text="暂无可接取的任务" />
      </div>

      <div v-else class="quest-list">
        <DynamicScroller
          v-if="turnInQuests.length"
          :items="turnInQuests"
          :min-item-size="100"
          key-field="id"
          class="quest-scroller"
        >
          <template #default="{ item: quest, index, active }">
            <DynamicScrollerItem :item="quest" :active="active" :data-index="index">
              <div class="quest-card turnin">
                <div class="quest-icon"><BaseIcon name="laurel-crown" gradient="gold" :size="34" /></div>
                <div class="quest-content">
                  <div class="quest-header-row">
                    <h3>{{ quest.title }}</h3>
                    <span class="quest-status">可交付</span>
                  </div>
                  <p class="quest-desc">{{ quest.description }}</p>
                  <div class="quest-rewards">
                    <span v-if="quest.goldReward"><BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> {{ quest.goldReward }}</span>
                    <span v-if="quest.xpReward"><BaseIcon name="star-formation" gradient="gold" :size="14" /> {{ quest.xpReward }}</span>
                  </div>
                  <button
                    class="claim-btn"
                    @click="turnInQuest(quest.id)"
                  >
                    交付
                  </button>
                </div>
              </div>
            </DynamicScrollerItem>
          </template>
        </DynamicScroller>
        <EmptyState v-else icon="laurel-crown" text="暂无可交付的任务" />
      </div>
    </template>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 任务看板弹窗组件
 * @description 提供可接取任务和可交付任务两个标签页，支持从当前区域任务板接受/提交任务
 */

import { ref, computed, onMounted, watch } from 'vue';
import { DynamicScroller, DynamicScrollerItem } from 'vue-virtual-scroller';
import { useQuestStore } from '@/modules/quest';
import { useCharacterStore } from '@/modules/character';
import { useExplorationStore } from '@/modules/exploration';
import { useMapStore } from '@/modules/map';
import { eventBus, GameEvents } from '@/modules/bus';
import { useToast } from '@/composables/useToast';
import { errorHandler } from '@/services/ErrorHandler';
import { getObjectiveText } from '@/modules/quest';
import BasePopup from '../common/BasePopup.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS, QUEST_ICONS, QUEST_ICON_FALLBACK } from '@/config/icons';
import EmptyState from '@/components/common/EmptyState.vue';

const props = defineProps<{
  visible: boolean;
  boardId?: string;
}>();

defineEmits<{
  (e: 'close'): void;
}>();

const explorationStore = useExplorationStore();
const mapStore = useMapStore();
const characterStore = useCharacterStore();
const questStore = useQuestStore();
const toast = useToast();

const currentTab = ref<'available' | 'turnin'>('available');

/** P8-507 修复：防重入标志，accept/turnIn 操作进行中时阻止重复触发 */
const busy = ref(false);

function switchTab(tab: 'available' | 'turnin') {
  currentTab.value = tab;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'quest_board_tab' });
}

/** 当前任务板上可接取的任务定义列表，直接从 Store 响应式数据派生 */
const availableQuests = computed(() => {
  const boardId = getBoardId();
  return questStore.getQuestsFromBoard(boardId).filter(q => questStore.isQuestAvailable(q.id));
});

/** 当前任务板上可提交的任务定义列表，直接从 Store 响应式数据派生 */
const turnInQuests = computed(() => {
  const boardId = getBoardId();
  return questStore.getQuestsToTurnIn(boardId);
});

const characterLevel = computed(() => characterStore.level);

function getQuestIcon(type: string): string {
  return QUEST_ICONS[type]?.name || QUEST_ICON_FALLBACK.name;
}

// 获取当前区域的任务板ID
function getBoardId(): string {
  // P14-905 修复：非探索上下文不再回退硬编码 'village'（其并非真实地点 ID，
  // 永远匹配不到任务板）。boardId 与地点共用同一 ID 空间（探索 areaId 即地点 id），
  // 探索上下文外从角色当前所在地点（mapStore 按角色持久化恢复）推导
  if (props.boardId) return props.boardId;
  const areaId = explorationStore.currentAreaId;
  if (areaId) return areaId;
  return mapStore.getCurrentLocation?.id ?? '';
}

async function acceptQuest(questId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'quest_board_accept' });
  // P8-507 修复：防重入 + try/catch
  if (busy.value) return;
  busy.value = true;
  try {
    const boardId = getBoardId();
    const success = await questStore.acceptQuestFromBoard(boardId, questId);
    if (success) {
      const quest = questStore.getQuestDefinition(questId);
      toast.show({ message: `已接受任务: ${quest?.title || questId}`, type: 'success', icon: '✅' });
      loadQuests();
    } else {
      toast.show({ message: '无法接受此任务', type: 'danger', icon: '❌' });
    }
  } catch (e) {
    console.error('[QuestBoardPopup] acceptQuest 失败:', e);
    errorHandler.report(e);
    toast.show({ message: '接受任务失败，请重试', type: 'danger', icon: '❌' });
  } finally {
    busy.value = false;
  }
}

async function turnInQuest(questId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'quest_board_turnin' });
  // P8-507 修复：防重入 + try/catch
  if (busy.value) return;
  busy.value = true;
  try {
    const boardId = getBoardId();
    const success = await questStore.turnInQuestToBoard(boardId, questId);
    if (success) {
      const quest = questStore.getQuestDefinition(questId);
      toast.show({ message: `已领取奖励: ${quest?.title || questId}`, type: 'success', icon: '🏆' });
      loadQuests();
    } else {
      toast.show({ message: '无法领取奖励', type: 'danger', icon: '❌' });
    }
  } catch (e) {
    console.error('[QuestBoardPopup] turnInQuest 失败:', e);
    errorHandler.report(e);
    toast.show({ message: '交付任务失败，请重试', type: 'danger', icon: '❌' });
  } finally {
    busy.value = false;
  }
}

async function loadQuests() {
  // P8-507 修复：try/catch 包裹
  try {
    await questStore.init();
  } catch (e) {
    console.error('[QuestBoardPopup] loadQuests 失败:', e);
    errorHandler.report(e);
    toast.show({ message: '加载任务列表失败，请重试', type: 'danger' });
  }
}

watch(() => props.visible, (val) => {
  if (val) loadQuests();
});

onMounted(() => {
  if (props.visible) loadQuests();
});
</script>

<style lang="less" scoped>
.quest-tabs {
  display: flex;
  gap: @spacing-lg;
  margin-bottom: 14px;
  flex-wrap: wrap;
}

.tab-btn {
  padding: @spacing-md 18px;
  background: @white-10;
  border: @border-card;
  border-radius: @radius-md;
  color: @popup-text-color;
  font-size: @font-md;
  cursor: pointer;
  transition: all @transition-normal;
}

.tab-btn:hover {
  border-color: @color-dim-gray;
}

.tab-btn.active {
  background: @gold-bg-active;
  border-color: @accent-color;
  color: @accent-color;
}

.quest-list {
  .flex-col();
  gap: @spacing-lg;
}

.quest-scroller {
  max-height: 400px;
}

/* DynamicScroller 测量 item-view 的直接子元素（DynamicScrollerItem 的 <div>）的 offsetHeight
   来定位，padding 必须加在子元素上才会被计入尺寸，加在 item-view 上会导致条目重叠、间距消失 */
.quest-scroller :deep(.vue-recycle-scroller__item-view > div) {
  padding-bottom: @spacing-lg;
  box-sizing: border-box;
}

.quest-card {
  background: @white-05;
  border: @border-card;
  border-radius: @radius-md;
  padding: 14px;
  display: flex;
  gap: @spacing-lg;
  /* 任务卡片入场动画 */
  animation: card-slide-in 0.35s ease;
}

.quest-card.available {
  border-color: @skill-blue;
}

.quest-card.turnin {
  border-color: @heal-hp;
}

.quest-icon {
  font-size: @font-5xl;
  flex-shrink: 0;
}

.quest-content {
  flex: 1;
}

.quest-header-row {
  .flex-between();
  margin-bottom: @spacing-sm;
}

.quest-content h3 {
  font-size: @font-lg;
  color: @popup-text-color;
  font-weight: @font-weight-bold;
  margin: 0;
}

.quest-level {
  padding: 3px @spacing-md;
  background: @gold-bg-active;
  border-radius: @radius-sm;
  color: @accent-color;
  font-size: @font-sm;
}

.quest-status {
  padding: 3px @spacing-md;
  background: rgba(76, 175, 80, 0.2);
  border-radius: @radius-sm;
  color: @heal-hp;
  font-size: @font-sm;
}

.quest-desc {
  color: #aaa;
  font-size: @font-base;
  margin: 6px 0;
}

.quest-objectives {
  .flex-col();
  gap: @spacing-xs;
  margin-bottom: @spacing-md;
}

.objective {
  display: flex;
  align-items: center;
  gap: @spacing-md;
  padding: @spacing-xs @spacing-md;
  background: @white-05;
  border-radius: @radius-sm;
}

.objective-text {
  flex: 1;
  color: #ccc;
  font-size: @font-base;
}

.objective-target {
  color: @accent-color;
  font-size: @font-base;
}

.quest-rewards {
  display: flex;
  gap: @spacing-lg;
  margin-bottom: @spacing-lg;
}

.quest-rewards span {
  padding: 3px @spacing-md;
  background: @white-10;
  border-radius: @radius-sm;
  font-size: @font-base;
}

.accept-btn, .claim-btn {
  padding: @spacing-sm 14px;
  border: none;
  border-radius: @radius-sm;
  font-size: @font-base;
  font-weight: @font-weight-bold;
  cursor: pointer;
  transition: all @transition-normal;
}

.accept-btn {
  background: linear-gradient(135deg, @heal-hp, #45a049);
  color: @popup-text-color;
}

.claim-btn {
  background: linear-gradient(135deg, @accent-color, #ff8c00);
  color: @color-text-dark;
}

.accept-btn:hover:not(:disabled), .claim-btn:hover {
  transform: translateY(-2px);
}

.accept-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}


</style>
