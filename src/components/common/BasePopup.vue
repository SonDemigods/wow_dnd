<template>
  <Transition name="popup">
    <div v-if="visible" class="popup-overlay" @click.self="$emit('close')">
      <!-- P12-024 修复：补对话框语义与可访问性基础。
           role/aria-modal 让读屏软件识别为模态框，aria-label 提供名称（无标题时给兜底文案）；
           tabindex="-1" 配合打开时主动聚焦，键盘用户不必 Tab 遍历整页才能进入弹窗 -->
      <div
        ref="contentRef"
        class="popup-content"
        :style="contentStyle"
        role="dialog"
        aria-modal="true"
        :aria-label="title || '对话框'"
        tabindex="-1"
      >
        <div class="popup-header">
          <h2 class="popup-title">{{ title }}</h2>
          <slot name="header-extra" />
          <button v-if="showClose" class="popup-close-btn" @click="$emit('close')">×</button>
        </div>

        <div class="popup-body" :class="bodyClass">
          <slot />
        </div>

        <div v-if="$slots.footer || showFooterClose" class="popup-footer">
          <slot name="footer" />
          <button v-if="showFooterClose" class="popup-footer-btn" @click="$emit('close')">关闭</button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
/**
 * @fileoverview 基础弹窗组件
 * @description 通用的弹出层容器组件，提供标题栏、内容区、底部操作栏的插槽布局，支持自定义最大宽度和关闭按钮显隐
 */

import { computed, nextTick, ref, watch, onBeforeUnmount } from 'vue';

const props = withDefaults(defineProps<{
  visible: boolean;
  title?: string;
  maxWidth?: string;
  showClose?: boolean;
  showFooterClose?: boolean;
  bodyClass?: string;
}>(), {
  title: '',
  maxWidth: '600px',
  showClose: true,
  showFooterClose: true,
  bodyClass: ''
});

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const contentStyle = computed(() => ({
  maxWidth: props.maxWidth
}));

// ==================== P12-024：键盘关闭与焦点可达 ====================

const contentRef = ref<HTMLElement | null>(null);

/**
 * 打开时把焦点移入对话框。
 *
 * 弹窗此前只响应鼠标（遮罩/关闭按钮），键盘用户需 Tab 遍历整页才能进入。
 * tabindex="-1" + 主动 focus 让 Escape、Tab 首跳都落在弹窗内。
 */
function focusIntoDialog(): void {
  nextTick(() => contentRef.value?.focus());
}

/**
 * Escape 关闭：仅最上层弹窗响应。
 *
 * 同屏可能挂载多个弹窗（如战斗弹窗与背包弹窗），若每个实例都响应 Escape，
 * 一次按键会连锁关闭多层。以 DOM 中最后一个 .popup-overlay 判定最上层，
 * 与视觉层级（后来者在上）一致。
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  const overlays = document.querySelectorAll('.popup-overlay');
  const topmost = overlays[overlays.length - 1];
  if (!topmost || !topmost.contains(contentRef.value)) return;
  event.stopPropagation();
  emit('close');
}

let escRegistered = false;
watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      focusIntoDialog();
      if (!escRegistered) {
        document.addEventListener('keydown', onKeydown);
        escRegistered = true;
      }
    } else if (escRegistered) {
      document.removeEventListener('keydown', onKeydown);
      escRegistered = false;
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  if (escRegistered) {
    document.removeEventListener('keydown', onKeydown);
    escRegistered = false;
  }
});
</script>
