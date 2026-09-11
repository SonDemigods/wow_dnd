<template>
  <BasePopup :visible="visible" title="构筑" max-width="640px" @close="$emit('close')">
    <template #default>
      <div class="build-tabs">
        <button
          :class="['build-tab', { active: activeTab === 'skills' }]"
          @click="activeTab = 'skills'"
        >
          <BaseIcon :name="COMMON_ICONS.swordSpin" gradient="gold" :size="16" /> 技能
          <!-- P15-1020 修复：原 :count="0" 使 MenuBadge 内 visible=count!==0 恒为 false，
               即便外层 v-if 成立也永不渲染。改传 -1（MenuBadge 约定的纯点形态），
               有可分配点数时以蓝点提示玩家前往处理 -->
          <MenuBadge v-if="talentStore.availablePoints > 0" :count="-1" variant="info" />
        </button>
        <button
          :class="['build-tab', { active: activeTab === 'talents' }]"
          @click="activeTab = 'talents'"
        >
          <BaseIcon :name="COMMON_ICONS.star" gradient="gold" :size="16" /> 天赋
          <MenuBadge :count="talentStore.availablePoints" variant="danger" />
        </button>
      </div>
      <div class="build-panel-body">
        <SkillsPanel v-show="activeTab === 'skills'" />
        <TalentsPanel v-show="activeTab === 'talents'" />
      </div>
    </template>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 构筑弹窗（技能 + 天赋 合并）
 * @description 分段容器：[技能] [天赋] 标签切换，复用 SkillsPanel/TalentsPanel 内容组件。
 *              默认进入天赋段当有未分配天赋点，否则进入技能段。
 */
import { ref, watch } from 'vue';
import BasePopup from '../common/BasePopup.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS } from '@/config/icons';
import MenuBadge from '../common/MenuBadge.vue';
import SkillsPanel from './panels/SkillsPanel.vue';
import TalentsPanel from './panels/TalentsPanel.vue';
import { useTalentStore } from '@/modules/character/talents';

const props = defineProps<{
  visible: boolean;
}>();

defineEmits<{
  (e: 'close'): void;
}>();

const talentStore = useTalentStore();
const activeTab = ref<'skills' | 'talents'>('skills');

// 打开时若有未分配天赋点，默认切到天赋段
// P15-1011 修复：GameMain 对弹窗懒挂载（v-if + visible 同时置 true），组件挂载时
// props.visible 已为 true，缺 immediate 会导致首开永不切天赋段（有天赋点也被留在
// 技能段）。回调仅按 val 决定分段，挂载即 true 场景幂等安全。
watch(() => props.visible, (val) => {
  if (val && talentStore.availablePoints > 0) {
    activeTab.value = 'talents';
  } else if (val) {
    activeTab.value = 'skills';
  }
}, { immediate: true });
</script>

<style lang="less" scoped>
.build-tabs {
  .segment-tabs();
}

.build-tab {
  .segment-tab();
}

.build-panel-body {
  .segment-panel-body();
}
</style>
