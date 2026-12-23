<template>
  <div :class="['scene-3d-status', { 'is-error': Boolean(error) }]">
    <template v-if="error">
      <p class="status-text">3D 场景加载失败</p>
      <p class="status-hint">可在「系统设置 · 画面渲染」里把渲染模式切回 2D，玩法与数值不受影响</p>
      <button v-if="canRetry" type="button" class="status-retry" @click="onRetry">重新加载</button>
    </template>
    <template v-else>
      <span class="status-ring" aria-hidden="true"></span>
      <p class="status-text">{{ label }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 3D 分块的加载 / 失败占位
 * @description 3D 化改造 D4：three + TresJS 约 600KB，3D 场景与预览窗全部走懒加载，
 *   加载期间原来是一句裸的"加载中..."文本 —— 在 300px 高的战斗舞台里既不居中也不动，
 *   看起来就是"卡住了"。本组件统一三处挂载点（探索场景 / 战斗舞台 / 图鉴预览窗）的
 *   占位表现：加载中给旋转指示，失败给重试出口与降级指引。
 *
 *   依赖红线：本文件被 2D 侧的宿主面板**静态**引用（作为 `defineAsyncComponent` 的
 *   loadingComponent / errorComponent），因此绝不 import `@/components/three/**`，
 *   否则 three + TresJS 会被拉进 2D chunk，懒加载前功尽弃。
 *
 *   `error` / `retry` / `delay` 三个 prop 由 Vue 的 `defineAsyncComponent` 在失败时注入，
 *   同一个组件因此兼任"加载中"与"加载失败"两态，不必再写第二个组件。
 * @module components/common/Scene3DStatus
 */

import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    /** 加载失败时由 defineAsyncComponent 注入；有值即渲染失败态 */
    error?: Error | null;
    /** 重新触发加载的回调（由 defineAsyncComponent 注入） */
    retry?: (() => void) | null;
    /** defineAsyncComponent 注入的延迟阈值，此处不消费，声明只为避免落到根节点属性上 */
    delay?: number;
    /** 加载态文案 */
    label?: string;
  }>(),
  { error: null, retry: null, delay: undefined, label: '正在装载 3D 场景…' },
);

const canRetry = computed(() => typeof props.retry === 'function');

function onRetry(): void {
  props.retry?.();
}
</script>

<style scoped lang="less">
.scene-3d-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: @spacing-sm;
  width: 100%;
  height: 100%;
  min-height: 120px;
  padding: @spacing-sm;
  color: rgba(255, 255, 255, 0.72);
  font-size: @font-sm;
  text-align: center;
  background: #10101a;
  border-radius: @radius-lg;
}

.status-text {
  margin: 0;
}

.status-hint {
  margin: 0;
  font-size: @font-2xs;
  opacity: 0.62;
}

.status-ring {
  width: 26px;
  height: 26px;
  border: 2px solid rgba(255, 255, 255, 0.16);
  border-top-color: #ffd76a;
  border-radius: 50%;
  animation: scene-3d-spin 0.9s linear infinite;
}

.is-error {
  .status-text {
    color: #ff8a8a;
  }
}

.status-retry {
  padding: 3px 14px;
  color: #ffd76a;
  font-size: @font-xs;
  background: rgba(255, 215, 106, 0.1);
  border: 1px solid rgba(255, 215, 106, 0.45);
  border-radius: @radius-md;
  cursor: pointer;

  &:hover {
    background: rgba(255, 215, 106, 0.2);
  }
}

@keyframes scene-3d-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
