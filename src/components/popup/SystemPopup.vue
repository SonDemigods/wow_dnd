<template>
  <BasePopup
    :visible="visible"
    title="系统设置"
    max-width="340px"
    :show-footer-close="false"
    @close="$emit('close')"
  >
    <div class="system-body">
      <button class="system-btn audio-btn" @click="openAudioSettings">
        <BaseIcon name="sound-on" gradient="gold" :size="20" />
        <span class="system-btn-label">音量设置</span>
      </button>
      <button class="system-btn audio-btn" @click="openNetRoom">
        <BaseIcon name="globe" gradient="gold" :size="20" />
        <span class="system-btn-label">联机房间</span>
      </button>
      <button v-if="showExitButton" class="system-btn exit-btn" @click="handleExit">
        <BaseIcon name="exit-door" gradient="blood" :size="20" />
        <span class="system-btn-label">返回主菜单</span>
      </button>

      <!-- 3D 化改造 D4：渲染档位选择。只影响表现层，两条档位共用同一套 Store 与结算路径 -->
      <div class="render-section">
        <div class="render-title">画面渲染</div>
        <div class="about-info">
          <div class="info-row">
            <span class="info-label">渲染模式</span>
            <span class="seg-group">
              <button
                v-for="opt in RENDER_MODE_OPTIONS"
                :key="opt.value"
                type="button"
                :class="['seg-btn', { 'is-active': mode === opt.value }]"
                @click="chooseMode(opt.value)"
              >{{ opt.label }}</button>
            </span>
          </div>
          <div class="info-row">
            <span class="info-label">画质</span>
            <span class="seg-group">
              <button
                v-for="opt in RENDER_QUALITY_OPTIONS"
                :key="opt.value"
                type="button"
                :class="['seg-btn', { 'is-active': quality === opt.value, 'is-locked': !webgl2Supported }]"
                :disabled="!webgl2Supported"
                @click="chooseQuality(opt.value)"
              >{{ opt.label }}</button>
            </span>
          </div>
          <p v-if="!webgl2Supported" class="render-hint">当前设备不支持 WebGL2，3D 档自动回退为 2D</p>
        </div>
      </div>

      <!-- 版本信息区块：显示三层版本号 -->
      <div class="about-section">
        <div class="about-title">版本信息</div>
        <div class="about-info">
          <div class="info-row">
            <span class="info-label">应用</span>
            <span class="info-value">{{ appVersion }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">数据</span>
            <span class="info-value">v{{ dataVersion }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">数据库</span>
            <span class="info-value">v{{ dbSchemaVersion }}</span>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <button class="popup-footer-btn" @click="handleClose">关闭</button>
    </template>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 系统弹窗组件
 * @description 提供音量设置入口和退出游戏功能，作为游戏主界面底部"系统"按钮的弹出面板
 *
 * 版本号基线重构后新增"关于"区块，展示三层版本号（APP_VERSION / DATA_VERSION / DB_SCHEMA_VERSION），
 * 便于用户反馈问题时提供版本信息。
 */

import { eventBus, GameEvents } from '@/modules/bus';
import BasePopup from '../common/BasePopup.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { APP_VERSION, DATA_VERSION, DB_SCHEMA_VERSION } from '@/config/version';
// 3D 化改造 D4：渲染档位设置（该组合式只依赖 vue 与 game 模块，不把 three 拉进本弹窗）
import { useRenderMode } from '@/components/three/composables/useRenderMode';
import type { RenderMode, RenderQuality } from '@/modules/game';

withDefaults(defineProps<{
  visible: boolean;
  /** 是否显示"返回主菜单"按钮：主菜单复用时传 false 隐藏，游戏内默认 true */
  showExitButton?: boolean;
}>(), {
  showExitButton: true,
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'exit'): void;
  (e: 'open-audio'): void;
  (e: 'open-net'): void;
}>();

/** 关于区块显示的版本号（来源于 version.ts 统一版本源） */
const appVersion = APP_VERSION;
const dataVersion = DATA_VERSION;
const dbSchemaVersion = DB_SCHEMA_VERSION;

/** 渲染模式选项：自动按设备能力选档，2D 为永久保留的降级档 */
const RENDER_MODE_OPTIONS: ReadonlyArray<{ value: RenderMode; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: '2d', label: '2D' },
  { value: '3d', label: '3D' },
];

/** 画质档选项 */
const RENDER_QUALITY_OPTIONS: ReadonlyArray<{ value: RenderQuality; label: string }> = [
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
];

const { mode, quality, webgl2Supported, setMode, setQuality } = useRenderMode();

/** 切换渲染模式（写 gameSettings，所有消费方同帧更新） */
function chooseMode(next: RenderMode): void {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'system_render_mode' });
  void setMode(next);
}

/** 切换画质档 */
function chooseQuality(next: RenderQuality): void {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'system_render_quality' });
  void setQuality(next);
}

function openAudioSettings() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'system_audio' });
  emit('close');
  emit('open-audio');
}

function openNetRoom() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'system_net' });
  emit('close');
  emit('open-net');
}

function handleExit() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'system_exit' });
  emit('exit');
}

function handleClose() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'system_close' });
  emit('close');
}
</script>

<style lang="less" scoped>
.system-body {
  .flex-col();
  gap: @spacing-3xl;
  padding: @spacing-md @spacing-xs;
}

.system-btn {
  display: flex;
  align-items: center;
  gap: @spacing-3xl;
  padding: @spacing-4xl 24px;
  border: @border-card;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  color: #ccc;
  cursor: pointer;
  transition: all 0.25s;
  font-size: @font-lg;
}

.system-btn:hover {
  transform: translateY(-2px);
}

.system-btn:active {
  transform: translateY(0);
}

.system-btn-icon {
  font-size: @font-5xl;
  line-height: 1;
}

.system-btn-label {
  font-weight: 500;
}

/* 音量按钮 */
.system-btn.audio-btn:hover {
  border-color: @accent-color;
  background: rgba(255, 215, 0, 0.08);
  color: @accent-color;
  box-shadow: 0 4px 16px @gold-bg;
}

/* 退出按钮 */
.system-btn.exit-btn {
  color: rgba(255, 100, 100, 0.8);
}

.system-btn.exit-btn:hover {
  border-color: @danger-color;
  background: rgba(255, 68, 68, 0.1);
  color: #ff6b6b;
  box-shadow: 0 4px 16px rgba(255, 68, 68, 0.1);
}

/* 渲染档位区块：与关于区块同款外壳，内部用分段按钮 */
.render-section {
  padding: @spacing-3xl @spacing-2xl;
  border: @border-card;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.02);
}

/* 标题与关于区块同款，但不复用 .about-title 类名，避免"关于标题"断言被本区块抢走 */
.render-title {
  color: @color-dodge;
  font-size: @font-md;
  font-weight: @font-weight-bold;
  margin-bottom: @spacing-xl;
  text-align: center;
  letter-spacing: 1px;
}

.seg-group {
  display: flex;
  gap: @spacing-xs;
}
.seg-btn {
  min-width: 40px;
  padding: @spacing-xs @spacing-md;
  border: @border-card;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  color: #999;
  font-size: @font-sm;
  cursor: pointer;
  transition: all 0.2s;

  &:hover:not(:disabled) {
    color: @accent-color;
    border-color: @accent-color;
  }

  &.is-active {
    color: @accent-color;
    border-color: @accent-color;
    background: rgba(255, 215, 0, 0.12);
    font-weight: @font-weight-bold;
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.render-hint {
  margin: 0;
  font-size: @font-xs;
  color: rgba(255, 215, 106, 0.75);
}

/* 关于区块：显示三层版本号 */
.about-section {
  margin-top: @spacing-md;
  padding: @spacing-3xl @spacing-2xl;
  border: @border-card;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.02);
}

.about-title {
  color: @color-dodge;
  font-size: @font-md;
  font-weight: @font-weight-bold;
  margin-bottom: @spacing-xl;
  text-align: center;
  letter-spacing: 1px;
}

.about-info {
  display: flex;
  flex-direction: column;
  gap: @spacing-md;
}

.info-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: @font-sm;
}

.info-label {
  color: #888;
}

.info-value {
  color: @accent-color;
  font-weight: @font-weight-bold;
  font-family: monospace;
}
</style>
