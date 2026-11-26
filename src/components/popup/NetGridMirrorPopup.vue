<template>
  <BasePopup
    :visible="visible"
    :title="popupTitle"
    max-width="760px"
    :show-footer-close="false"
    @close="$emit('close')"
  >
    <div v-if="!grid.hasGrid" class="gm-empty">
      房主当前不在副本中，进入副本后这里会显示共享地图。
    </div>

    <div v-else class="gm-body">
      <!-- ==================== 概览 ==================== -->
      <div class="gm-row">
        <span class="gm-tag">{{ grid.areaName || grid.areaId }}</span>
        <span class="gm-tag">{{ grid.width }} × {{ grid.height }}</span>
        <span class="gm-tag">已探索 {{ grid.visitedCells }} 格（{{ grid.progressPercent }}%）</span>
        <span v-if="grid.myPosition" class="gm-tag">我的位置 {{ grid.myPosition.x }},{{ grid.myPosition.y }}</span>
        <span class="gm-tag gm-tag-self">{{ isHost ? '房主' : '队友' }}</span>
      </div>

      <!-- ==================== 共享网格 ==================== -->
      <div class="gm-scroll">
        <div class="gm-grid" :style="{ gridTemplateColumns: `repeat(${grid.width}, ${CELL_PX}px)` }">
          <div
            v-for="entry in flatCells"
            :key="`${entry.x},${entry.y}`"
            :class="entry.classes"
            :style="{ width: `${CELL_PX}px`, height: `${CELL_PX}px` }"
            @click="onCellClick(entry.x, entry.y)"
          >
            <span class="gm-glyph">{{ entry.glyph }}</span>
            <span v-if="entry.label" class="gm-who">{{ entry.label }}</span>
          </div>
        </div>
      </div>

      <p class="gm-hint">
        点击<span class="gm-legend-target">绿色可达格</span>即可揭示（仅限与自己所处格相邻的四格），
        陷阱与宝箱只作用于踩上去的那个人，经验金币全队均分。
      </p>

      <!-- ==================== 播报流 ==================== -->
      <div class="gm-section">
        <h3 class="gm-title">副本动态</h3>
        <ul ref="feedListRef" class="gm-feed">
          <li v-for="(entry, index) in grid.feed" :key="`${index}-${entry.x}-${entry.y}`" :class="['gm-feed-item', { own: entry.owned }]">
            <span class="gm-feed-text">{{ entry.message }}</span>
            <span v-if="entry.owned && !entry.persisted" class="gm-error">收益未到账，请稍后在背包中确认</span>
          </li>
          <li v-if="grid.feed.length === 0" class="gm-hint">还没有动态。</li>
        </ul>
      </div>
    </div>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 队友侧共享网格视图（N2 探索协作）
 * @description 网格由房主持有并裁决，本机是**只读投影 + 意图上行**：渲染房主下发的格子增量，
 *              点击自己相邻的绿色可达格即上行「揭示」意图。
 *
 *              与 `ExplorationView` 完全分开（同 `NetCombatMirrorPopup` 的取舍）：后者深绑
 *              本机 exploration store，改造面大且会波及单人路径；这里用等比方格 + 中文字形
 *              渲染，不追求等距投影演出一致（设计稿 4.2 的既定口径）。
 *
 *              未用 `@iconify/vue`：本弹窗要在弱网下也能画出来，字形走纯文本。
 */
import { computed, nextTick, ref, watch } from 'vue';
import BasePopup from '../common/BasePopup.vue';
import { getActiveNetGridGuestRuntime, useNetGridStore, useNetRoomStore } from '@/modules/net';

defineProps<{ visible: boolean }>();
defineEmits<{ (e: 'close'): void }>();

const grid = useNetGridStore();
const room = useNetRoomStore();

const feedListRef = ref<HTMLElement | null>(null);
/** 单格边长（方格视图，够放下字形与昵称角标即可） */
const CELL_PX = 22;

/** 格子类型 → 中文字形（不用图标库，弱网也能渲染） */
const GLYPHS: Record<string, string> = {
  unknown: '',
  empty: '·',
  start: '起',
  monster: '怪',
  boss: '王',
  treasure: '宝',
  trap: '陷',
  event: '事',
  rest: '营',
  shop: '店',
  board: '务'
};

const isHost = computed(() => room.isHost);
const popupTitle = computed(() => `共享地图 · ${grid.areaName || grid.areaId || '未进入副本'}`);

/** 昵称按对等标识取，避免把 `party:xxxx` 这类内部标识漏到界面上 */
const peerLabelMap = computed<Map<string, string>>(() => {
  const map = new Map<string, string>();
  for (const entry of grid.partyPositions) {
    const peerId = entry.unitId.startsWith('party:') ? entry.unitId.slice('party:'.length) : entry.unitId;
    const nick = room.members.find(member => member.peerId === peerId)?.nick ?? '队友';
    const key = `${entry.x},${entry.y}`;
    map.set(key, map.has(key) ? `${map.get(key)}、${nick}` : nick);
  }
  return map;
});

/** 铺平成一维渲染表（缺失格补成不可见格，保证方格矩阵不缺角） */
interface GridEntry {
  x: number;
  y: number;
  glyph: string;
  label: string;
  classes: string[];
}

const flatCells = computed<GridEntry[]>(() => {
  const list: GridEntry[] = [];
  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const cell = grid.cellAt(x, y);
      const mine = !!grid.myPosition && grid.myPosition.x === x && grid.myPosition.y === y;
      const clickable = !isHost.value && grid.canReveal(x, y);
      const classes = ['gm-cell'];
      if (!cell) classes.push('gm-cell-void');
      else if (cell.explored) classes.push('gm-cell-explored', `gm-type-${cell.type}`);
      else if (cell.accessible) classes.push('gm-cell-open');
      else classes.push('gm-cell-void');
      if (cell?.completed) classes.push('gm-cell-done');
      if (clickable) classes.push('gm-cell-target');
      if (mine) classes.push('gm-cell-mine');
      list.push({
        x,
        y,
        glyph: cell ? GLYPHS[cell.type] ?? '' : '',
        label: peerLabelMap.value.get(`${x},${y}`) ?? '',
        classes
      });
    }
  }
  return list;
});

function onCellClick(x: number, y: number): void {
  if (isHost.value) return;
  getActiveNetGridGuestRuntime()?.reveal(x, y);
}

// 新动态自动置底
watch(
  () => grid.feed.length,
  async () => {
    await nextTick();
    const el = feedListRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  }
);
</script>

<style lang="less" scoped>
.gm-empty {
  padding: @spacing-lg;
  text-align: center;
  font-size: @font-small;
  color: @text-primary;
  opacity: 0.7;
}

.gm-body {
  .flex-col();
  gap: @spacing-md;
}

.gm-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: @spacing-xs;
}

.gm-tag {
  padding: 2px 6px;
  border: @border-card;
  border-radius: 3px;
  background: @primary-bg;
  font-size: @font-tiny;
  color: @text-primary;
}

.gm-tag-self {
  border-color: @accent-color;
  color: @accent-color;
}

.gm-scroll {
  overflow: auto;
  padding: @spacing-xs;
  border: @border-card;
  border-radius: 6px;
}

.gm-grid {
  display: grid;
  gap: 1px;
}

.gm-cell {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 2px;
  background: @primary-bg;
  color: @text-primary;
  font-size: @font-tiny;
}

.gm-cell-void {
  opacity: 0.25;
}

.gm-cell-explored {
  background: mix(@primary-bg, @text-primary, 88%);
}

.gm-cell-open {
  background: rgba(76, 175, 80, 0.22);
}

.gm-cell-done {
  opacity: 0.5;
}

.gm-cell-target {
  cursor: pointer;
  outline: 1px solid rgba(76, 175, 80, 0.7);
}

.gm-cell-mine {
  outline: 1px solid @accent-color;
}

.gm-glyph {
  line-height: 1;
}

.gm-who {
  position: absolute;
  top: -1px;
  right: 0;
  padding: 0 2px;
  border-radius: 2px;
  background: @primary-bg;
  border: 1px solid @accent-color;
  color: @accent-color;
  font-size: 10px;
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: none;
}

.gm-hint {
  margin: 0;
  font-size: @font-small;
  color: @text-primary;
  opacity: 0.7;
}

.gm-legend-target {
  color: rgba(76, 175, 80, 0.95);
}

.gm-section {
  .flex-col();
  gap: @spacing-xs;
}

.gm-title {
  margin: 0;
  font-size: @font-small;
  color: @accent-color;
}

.gm-feed {
  margin: 0;
  padding: 0;
  list-style: none;
  .flex-col();
  gap: 2px;
  max-height: 160px;
  overflow-y: auto;
  font-size: @font-small;
  color: @text-primary;
}

.gm-feed-item {
  line-height: 1.4;

  &.own .gm-feed-text {
    color: @accent-color;
  }
}

.gm-error {
  margin-left: @spacing-xs;
  color: @danger-color;
  font-size: @font-tiny;
}
</style>
