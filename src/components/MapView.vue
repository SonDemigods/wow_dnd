<template>
  <div class="map-view">
    <!-- 地图显示区域 -->
    <div 
      class="map-container"
      ref="mapContainerRef"
      @mousedown="onMapMouseDown"
      @mousemove="onMapMouseMove"
      @mouseup="onMapMouseUp"
      @mouseleave="onMapMouseUp"
      @wheel.prevent="onMapWheel"
      @touchstart="onMapTouchStart"
      @touchmove="onMapTouchMove"
      @touchend="onMapTouchEnd"
      @touchcancel="onMapTouchEnd"
    >
      <div 
        class="world-map"
        :style="[mapSizeStyle, mapTransformStyle]"
      >
        <!-- 区域标记 -->
        <div 
          v-for="zone in zones" 
          :key="zone.id"
          :class="['zone-marker', zone.status, { 'is-current': zone.id === currentZoneId, 'high-risk': zone.requiredLevel >= 10 }]"
          :style="getMarkerStyle(zone.coordinates)"
          @click.stop="selectZone(zone)"
        >
          <div class="marker-icon"><BaseIcon :name="zone.icon" gradient="metal" :size="20" /></div>
        </div>
      </div>

      <!-- 缩放控制 -->
      <div class="zoom-controls">
        <button class="zoom-btn" @click.stop="zoomIn" title="放大">+</button>
        <span class="zoom-level">{{ zoomLevel.toFixed(1) }}x</span>
        <button class="zoom-btn" @click.stop="zoomOut" title="缩小">-</button>
      </div>

      <!-- 区域信息面板 -->
      <div class="zone-info-panel">
        <template v-if="selectedZone">
          <div class="panel-header">
            <span class="panel-name">{{ selectedZone.name }}</span>
          </div>
          <div class="panel-body">
            <div class="panel-row">
              <span class="panel-label">等级</span>
              <span class="panel-value">{{ selectedZone.requiredLevel }}+</span>
            </div>
            <div class="panel-row">
              <span class="panel-label">状态</span>
              <span :class="['panel-value', 'status-' + selectedZone.status]">{{ getStatusText(selectedZone.status) }}</span>
            </div>
            <div class="panel-row">
              <span class="panel-label">描述</span>
              <span class="panel-desc">{{ selectedZone.description }}</span>
            </div>
          </div>
          <div class="panel-actions">
            <button 
              v-if="selectedZone.status !== 'locked'"
              class="panel-btn enter"
              @click.stop="onEnterZoneClick"
            >
              进入探索
            </button>
            <button 
              v-else
              class="panel-btn locked"
              disabled
            >
              未解锁
            </button>
          </div>
        </template>
        <template v-else>
          <div class="panel-header">
            <span class="panel-name">区域信息</span>
          </div>
          <div class="panel-body">
            <div class="panel-empty">点击地图上的标记查看详情</div>
          </div>
        </template>
      </div>
    </div>

    <!-- 确认弹窗 -->
    <ConfirmPopup
      :visible="showConfirm"
      title="切换区域"
      message="切换区域将清空当前探索进度，确定继续？"
      @confirm="onConfirmEnter"
      @cancel="showConfirm = false"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 地图视图组件
 * @description 世界地图交互界面，支持缩放和拖拽平移，点击区域标记查看详情并进入对应探索区域
 */

import { ref, computed, onMounted, onUnmounted } from 'vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { useMapStore } from '@/modules/map';
import { useCharacterStore } from '@/modules/character';
import { eventBus, GameEvents } from '@/modules/bus';
import type { MapZone, ZoneStatus } from '@/modules/map';
import ConfirmPopup from './common/ConfirmPopup.vue';
import { useToast } from '@/composables/useToast';
import worldBgImg from '@/images/worldBg.jpg';
// P7-031 修复：魔法数字提取到 config/map.ts
import { MAP_ASPECT_RATIO, MAP_ZOOM_STEP, MAP_ZOOM_MIN, MAP_ZOOM_MAX, PAN_BOUND_MARGIN } from '@/config/map';

const emit = defineEmits<{
  (e: 'enter-zone'): void;
}>();

const mapStore = useMapStore();
const characterStore = useCharacterStore();
/** 直接从 Store 读取的响应式区域列表，依赖角色等级自动刷新 */
const zones = computed(() => {
  if (!mapStore.initialized) return [];
  return mapStore.getZones(characterStore.level || 1);
});
const selectedZone = ref<MapZone | null>(null);
const showConfirm = ref(false);

// 地图容器引用
const mapContainerRef = ref<HTMLElement | null>(null);
// 动态计算的地图尺寸（保持宽高比适配容器）
const mapWidth = ref(0);
const mapHeight = ref(0);
let resizeObserver: ResizeObserver | null = null;
let fitMapRafId: number | null = null;

// 缩放和平移
const zoomLevel = ref(1);
const panX = ref(0);
const panY = ref(0);

// 拖拽状态
const isDragging = ref(false);
const dragStartX = ref(0);
const dragStartY = ref(0);
const dragStartPanX = ref(0);
const dragStartPanY = ref(0);

// 当前区域ID（仅当玩家已通过"进入探索"明确选择区域后才不为空，避免首次进入时误高亮未选中的区域）
const currentZoneId = computed(() => {
  const currentLocation = mapStore.getCurrentLocation;
  if (currentLocation) {
    return currentLocation.id;
  }
  return '';
});

const mapTransformStyle = computed(() => ({
  transform: `translate(${panX.value}px, ${panY.value}px) scale(${zoomLevel.value})`,
  transformOrigin: 'center center',
  backgroundImage: `url(${worldBgImg})`,
  backgroundSize: 'cover',
  backgroundPosition: 'center'
}));

// 动态计算地图尺寸，保持宽高比适配容器
const mapSizeStyle = computed(() => ({
  width: mapWidth.value + 'px',
  height: mapHeight.value + 'px'
}));

function fitMapToContainer() {
  if (!mapContainerRef.value) return;
  const containerWidth = mapContainerRef.value.clientWidth;
  const containerHeight = mapContainerRef.value.clientHeight;
  const aspectRatio = MAP_ASPECT_RATIO;

  // 优先按高度适配
  let w = containerHeight * aspectRatio;
  let h = containerHeight;

  // 若宽度超出容器，改为按宽度适配
  if (w > containerWidth) {
    w = containerWidth;
    h = containerWidth / aspectRatio;
  }

  mapWidth.value = w;
  mapHeight.value = h;
}

function getMarkerStyle(pos: { x: number; y: number }) {
  const counterScale = 1 / zoomLevel.value;
  return {
    left: pos.x + '%',
    top: pos.y + '%',
    transform: `translate(-50%, -50%) scale(${counterScale})`
  };
}

function getStatusText(status: ZoneStatus) {
  const texts: Record<ZoneStatus, string> = {
    locked: '未解锁',
    unlocked: '已解锁',
    completed: '已完成'
  };
  return texts[status];
}

function selectZone(zone: MapZone) {
  selectedZone.value = zone;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'map_zone' });
}

// 缩放控制
function zoomIn() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'map_zoom_in' });
  zoomLevel.value = Math.min(MAP_ZOOM_MAX, zoomLevel.value + MAP_ZOOM_STEP);
  // P8-511 修复：缩放后重新钳制平移边界，防止地图越界
  clampPan(panX.value, panY.value);
}

function zoomOut() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'map_zoom_out' });
  zoomLevel.value = Math.max(MAP_ZOOM_MIN, zoomLevel.value - MAP_ZOOM_STEP);
  // P8-511 修复：缩放后重新钳制平移边界，防止地图越界
  clampPan(panX.value, panY.value);
}

function onMapWheel(e: WheelEvent) {
  if (e.deltaY < 0) {
    zoomIn();
  } else {
    zoomOut();
  }
}

// 拖拽控制 - 鼠标事件
function onMapMouseDown(e: MouseEvent) {
  isDragging.value = true;
  dragStartX.value = e.clientX;
  dragStartY.value = e.clientY;
  dragStartPanX.value = panX.value;
  dragStartPanY.value = panY.value;
}

function onMapMouseMove(e: MouseEvent) {
  if (!isDragging.value) return;
  const dx = e.clientX - dragStartX.value;
  const dy = e.clientY - dragStartY.value;
  clampPan(dragStartPanX.value + dx, dragStartPanY.value + dy);
}

function onMapMouseUp() {
  isDragging.value = false;
}

// P5-030 修复：拖拽平移边界钳制，基于地图与容器尺寸动态计算
// P7-031：PAN_BOUND_MARGIN 从 config/map.ts 导入
// transformOrigin:center center → 缩放从中心扩散，平移范围对称
function clampPan(targetX: number, targetY: number): void {
  const containerW = mapContainerRef.value?.clientWidth ?? 0;
  const containerH = mapContainerRef.value?.clientHeight ?? 0;
  const scaledW = mapWidth.value * zoomLevel.value;
  const scaledH = mapHeight.value * zoomLevel.value;
  // 地图超出容器的半差值：正值表示地图比容器大，可拖动该距离
  const halfX = Math.max(0, (scaledW - containerW) / 2) + PAN_BOUND_MARGIN;
  const halfY = Math.max(0, (scaledH - containerH) / 2) + PAN_BOUND_MARGIN;
  panX.value = Math.max(-halfX, Math.min(halfX, targetX));
  panY.value = Math.max(-halfY, Math.min(halfY, targetY));
}

// 拖拽控制 - 触摸事件（移动端）
function onMapTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1) return;
  const touch = e.touches[0];
  isDragging.value = true;
  dragStartX.value = touch.clientX;
  dragStartY.value = touch.clientY;
  dragStartPanX.value = panX.value;
  dragStartPanY.value = panY.value;
}

function onMapTouchMove(e: TouchEvent) {
  if (!isDragging.value || e.touches.length !== 1) return;
  // P9-096 修复：调用 preventDefault 前判断 e.cancelable，避免控制台警告
  if (e.cancelable) {
    e.preventDefault(); // 拖动时阻止页面滚动
  }
  const touch = e.touches[0];
  const dx = touch.clientX - dragStartX.value;
  const dy = touch.clientY - dragStartY.value;
  clampPan(dragStartPanX.value + dx, dragStartPanY.value + dy);
}

function onMapTouchEnd() {
  isDragging.value = false;
}

// 进入探索
function onEnterZoneClick() {
  if (!selectedZone.value) return;
  showConfirm.value = true;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'enter_zone_btn' });
}

function onConfirmEnter() {
  if (!selectedZone.value) return;
  // P12-031 修复：传入 playerLevel，使 enterZone 的等级校验生效
  const success = mapStore.enterZone(selectedZone.value.id, characterStore.level);
  if (success) {
    showConfirm.value = false;
    emit('enter-zone');
  } else {
    // P14-912 修复：等级不足时关闭弹窗并提示
    showConfirm.value = false;
    useToast().show({ message: '等级不足，无法进入该区域', type: 'warning', duration: 2500 });
  }
}

onMounted(() => {
  // P21-054：地图侧写库失败此前只进 errorReporter，玩家看到「已通关 / 已解锁」而重载后
  // 静默回退，无从判断原因。择小方案（同 P15-1022 探索侧口径）：进地图页提示一次并清除
  // 标记，避免同一失败在每次切回地图时重复提示。
  if (mapStore.persistFailed) {
    useToast().show({ message: '地图进度可能未完全保存，重试一次相关操作即可', type: 'warning', duration: 3000 });
    mapStore.clearPersistError();
  }

  if (mapContainerRef.value) {
    // 使用 ResizeObserver 监听容器尺寸变化，自动重新计算地图尺寸
    resizeObserver = new ResizeObserver(() => {
      fitMapToContainer();
    });
    resizeObserver.observe(mapContainerRef.value);
    // 兜底：rAF 后再次确保尺寸正确（处理部分浏览器 ResizeObserver 回调合并的情况）
    fitMapRafId = requestAnimationFrame(() => {
      fitMapToContainer();
    });
  }
});

onUnmounted(() => {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (fitMapRafId !== null) {
    cancelAnimationFrame(fitMapRafId);
    fitMapRafId = null;
  }
});
</script>

<style lang="less" scoped>
.map-view {
  width: 100%;
  flex: 1;
  .flex-col();
  min-height: 0;
  border-radius: @radius-xl;
  border: @border-card;
  box-shadow: @shadow-card;
  overflow: hidden;
}

.map-container {
  position: relative;
  flex: 1;
  min-height: 400px;
  background: @primary-bg;
  border: none;
  overflow: hidden;
  cursor: grab;
  user-select: none;
  .flex-center();
}

.map-container:active {
  cursor: grabbing;
}

.world-map {
  position: relative;
  aspect-ratio: 1201 / 800;
  transition: transform 0.1s ease-out;
}

/* 区域标记 */
.zone-marker {
  position: absolute;
  cursor: pointer;
  z-index: 2;
}

.zone-marker:hover .marker-dot {
  transform: scale(1.2);
}

.marker-icon {
  width: 36px;
  height: 36px;
  .flex-center();
  font-size: @font-2xl;
  border-radius: 50%;
  border: 2px solid;
  transition: transform @transition-fast;
}

/* 未解锁 - 灰色边框，半透明 */
.zone-marker.locked .marker-icon {
  border-color: @color-dim-gray;
  background: @overlay-mid;
  opacity: @opacity-dimmed;
}

/* 已解锁 - 绿色边框 */
.zone-marker.unlocked .marker-icon {
  border-color: @color-ally;
  background: @overlay-dark;
  box-shadow: 0 0 8px rgba(0, 210, 211, 0.3);
}

/* 高风险 - 红色边框 */
.zone-marker.high-risk .marker-icon {
  border-color: @color-danger-accent;
  background: @overlay-dark;
  box-shadow: 0 0 8px rgba(233, 69, 96, 0.3);
}

/* 当前位置 - 金色边框 */
.zone-marker.is-current .marker-icon {
  border-color: @accent-color;
  background: @overlay-dark;
  box-shadow: 0 0 10px rgba(255, 215, 0, 0.4);
}

/* 缩放控制 */
.zoom-controls {
  position: absolute;
  top: 16px;
  right: 16px;
  .flex-col-center();
  gap: @spacing-2xs;
  background: @overlay-dark;
  border-radius: @radius-lg;
  padding: @spacing-xs;
  z-index: 20;
}

.zoom-btn {
  width: 36px;
  height: 36px;
  background: @white-08;
  border: none;
  border-radius: @radius-md;
  color: @popup-text-color;
  font-size: @font-2xl;
  cursor: pointer;
  .flex-center();
  transition: background @transition-fast;
}

.zoom-btn:hover {
  background: @white-18;
}

.zoom-btn:active {
  background: rgba(255, 255, 255, 0.25);
}

.zoom-level {
  font-size: @font-xs;
  color: rgba(255, 255, 255, 0.5);
  padding: 2px 0;
}

/* 区域信息面板 */
.zone-info-panel {
  position: absolute;
  bottom: 16px;
  right: 16px;
  width: 280px;
  background: rgba(0, 0, 0, 0.75);
  border-radius: 10px;
  z-index: 20;
  overflow: hidden;
  animation: panel-in 0.2s ease-out;
}

.panel-header {
  padding: @spacing-3xl 20px @spacing-xl;
}

.panel-name {
  font-size: @font-xl;
  font-weight: @font-weight-bold;
  color: @popup-text-color;
}

.panel-body {
  padding: 0 20px @spacing-3xl;
  .flex-col();
  gap: @spacing-lg;
}

.panel-row {
  display: flex;
  align-items: baseline;
  gap: @spacing-xl;
}

.panel-label {
  font-size: @font-md;
  color: rgba(255, 255, 255, 0.45);
  flex-shrink: 0;
  min-width: 36px;
}

.panel-value {
  font-size: @font-base;
  color: @popup-text-color;
  font-weight: @font-weight-normal;
}

.panel-value.status-locked {
  color: rgba(255, 255, 255, 0.35);
}

.panel-value.status-unlocked {
  color: #58d68d;
}

.panel-value.status-completed {
  color: #f4d03f;
}

.panel-desc {
  font-size: @font-md;
  color: rgba(255, 255, 255, 0.55);
  line-height: 1.5;
}

.panel-empty {
  font-size: @font-md;
  color: rgba(255, 255, 255, 0.35);
  text-align: center;
  padding: @spacing-3xl 0;
}

.panel-actions {
  padding: 0 20px @spacing-3xl;
}

.panel-btn {
  width: 100%;
  padding: @spacing-xl 20px;
  border: none;
  border-radius: @radius-lg;
  font-size: @font-base;
  font-weight: @font-weight-semibold;
  cursor: pointer;
  transition: all @transition-fast ease;
}

.panel-btn.enter {
  background: @accent-color;
  color: @primary-bg;
}

.panel-btn.enter:hover {
  background: #ffe433;
}

.panel-btn.enter:active {
  background: #e6c200;
}

.panel-btn.locked {
  background: @white-10;
  color: @text-secondary;
  cursor: not-allowed;
}

/* 移动端适配 */
@media (max-width: 768px) {
  .map-container {
    min-height: 300px;
    border-radius: 0;
  }

  .zone-info-panel {
    width: calc(100% - 32px);
    bottom: 12px;
    right: 16px;
    left: 16px;
  }

  .zoom-controls {
    top: 12px;
    right: 12px;
  }
}
</style>
