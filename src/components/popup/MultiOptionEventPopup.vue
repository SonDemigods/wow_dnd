<template>
  <BasePopup :visible="visible" title="事件" :show-footer-close="false" max-width="480px" @close="$emit('close')">
    <template #default>
      <div v-if="event" class="event-content">
        <div class="event-icon"><BaseIcon :name="event.icon" :size="32" /></div>
        <p class="event-message">{{ event.message }}</p>
        <div class="event-choices">
          <button
            v-for="(choice, idx) in event.choices"
            :key="idx"
            class="event-choice-btn"
            :disabled="choiceInFlight"
            @click="selectChoice(choice)"
          >
            <BaseIcon v-if="choice.icon" :name="choice.icon" :size="16" />
            <span>{{ choice.label }}</span>
          </button>
        </div>
      </div>
    </template>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 多选项事件弹窗
 * @description 探索中触发多选项事件时弹出，供玩家选择选项后应用对应效果
 */
import { ref, watch } from 'vue';
import BasePopup from '@/components/common/BasePopup.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import type { MultiOptionEventResult, EventChoice } from '@/modules/exploration';

const props = defineProps<{
  visible: boolean;
  event: MultiOptionEventResult | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'select', choice: EventChoice): void;
}>();

// P15-982 修复：选项结算 in-flight 标志。父组件在 applyEventChoice 完成后才关弹窗，
// await 期间弹窗仍可见，连点会重复 emit select 导致奖励/伤害重复结算。
// 首个点击后禁用全部选项按钮，重复点击直接忽略。
const choiceInFlight = ref(false);

/** 新事件到达或弹窗关闭（event 置空）时复位禁用态 */
watch(() => props.event, () => {
  choiceInFlight.value = false;
});

function selectChoice(choice: EventChoice): void {
  if (choiceInFlight.value) return;
  choiceInFlight.value = true;
  emit('select', choice);
}
</script>

<style lang="less" scoped>
.event-content {
  .flex-col();
  align-items: center;
  gap: @spacing-xl;
  padding: @spacing-lg 0;
}

.event-icon {
  .flex-center();
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: @gold-bg;
  border: 2px solid rgba(255, 215, 0, 0.3);
}

.event-message {
  font-size: @font-md;
  color: @text-primary;
  text-align: center;
  line-height: 1.6;
  margin: 0;
}

.event-choices {
  .flex-col();
  gap: @spacing-md;
  width: 100%;
}

.event-choice-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: @spacing-sm;
  padding: @spacing-md @spacing-xl;
  background: @white-05;
  border: @border-card;
  border-radius: @radius-md;
  color: @popup-text-color;
  font-size: @font-md;
  cursor: pointer;
  transition: all @transition-quick;

  &:hover {
    border-color: @accent-color;
    background: @gold-bg;
    color: @accent-color;
  }

  &:active {
    transform: scale(0.98);
  }
}
</style>
