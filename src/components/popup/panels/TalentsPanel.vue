<template>
  <div class="talents-panel-wrap">
  <div class="talent-content" v-if="talentStore.currentClassId">
    <!-- 头部：点数信息 + 重置按钮 -->
    <div class="talent-header">
      <div class="points-info">
        <span class="points-label">可用点数</span>
        <span class="points-value" :class="{ zero: talentStore.availablePoints === 0 }">
          {{ talentStore.availablePoints }}
        </span>
        <span class="points-sep">/</span>
        <span class="points-total">{{ talentStore.totalPoints }}</span>
      </div>
      <div class="header-actions">
        <!-- T3-2b：保存当前构筑为方案 -->
        <button
          class="save-preset-btn"
          :disabled="talentStore.spentPoints === 0 || applying"
          @click="savePreset"
        >
          保存方案
        </button>
        <!-- T3-2：一键推荐加点 -->
        <button
          class="recommend-btn"
          :disabled="talentStore.availablePoints === 0 || applying"
          @click="applyRecommended"
        >
          推荐加点
        </button>
        <button
          class="reset-btn"
          :disabled="talentStore.spentPoints === 0 || applying"
          @click="confirmReset"
        >
          重置天赋
        </button>
      </div>
    </div>

    <!-- 天赋树网格 -->
    <div class="talent-tree-container">
      <!-- 节点网格（含 SVG 连线层） -->
      <div class="talent-grid" :style="{ width: gridWidth + 'px', height: gridHeight + 'px' }">
        <svg class="connections-layer" :width="gridWidth" :height="gridHeight">
          <line
            v-for="(line, i) in connectionLines"
            :key="i"
            :x1="line.x1" :y1="line.y1"
            :x2="line.x2" :y2="line.y2"
            :class="['conn-line', { active: line.active }]"
          />
        </svg>
        <div
          v-for="node in allNodes"
          :key="node.talent.id"
          :class="['talent-node', nodeStateClass(node)]"
          :style="nodeStyle(node)"
          @click="onNodeClick(node)"
          @contextmenu.prevent="onNodeRightClick(node)"
        >
          <div class="node-col-indicator" :style="{ background: colColor(node.talent.col) }" />
          <BaseIcon
            :name="node.talent.icon || COMMON_ICONS.star"
            :gradient="characterStore.classId"
            :size="28"
          />
          <span class="node-name">{{ node.talent.name }}</span>
          <span class="node-rank" :class="{ maxed: node.rank >= node.talent.maxRank }">
            {{ node.rank }}/{{ node.talent.maxRank }}
          </span>
          <span v-if="node.talent.tier === 6" class="node-ultimate-badge">★</span>
          <span v-if="nodeStateClass(node) === 'locked'" class="node-lock">
            <BaseIcon :name="COMMON_ICONS.padlock" :size="12" />
          </span>
        </div>
      </div>
    </div>

    <!-- 选中节点详情 -->
    <div class="talent-detail" v-if="selectedTalent">
      <div class="detail-header">
        <BaseIcon :name="selectedTalent.icon" :gradient="characterStore.classId" :size="32" />
        <div class="detail-info">
          <h3>{{ selectedTalent.name }}</h3>
          <p class="detail-desc">{{ selectedTalent.description }}</p>
          <!-- T3-1：效果收益（当前/下一级，数字与配置同源） -->
          <ul class="detail-effects" v-if="selectedEffects.length > 0">
            <li v-for="(eff, i) in selectedEffects" :key="i">
              <span class="eff-label">{{ eff.label }}</span>
              <span class="eff-current" v-if="eff.currentText">{{ eff.currentText }}</span>
              <span class="eff-next" v-else-if="eff.nextText">学习后：{{ eff.nextText }}</span>
              <span class="eff-next" v-if="eff.currentText && eff.nextText">→ {{ eff.nextText }}</span>
            </li>
          </ul>
        </div>
      </div>
      <div class="detail-actions">
        <button
          class="action-btn learn-btn"
          :disabled="!talentStore.canLearn(selectedTalent.id)"
          @click="learnSelected"
        >
          学习
        </button>
        <button
          class="action-btn unlearn-btn"
          :disabled="!talentStore.canUnlearn(selectedTalent.id)"
          @click="unlearnSelected"
        >
          取消
        </button>
        <!-- T3-1：锁定原因提示 -->
        <span class="learn-reason" v-if="learnReason">{{ learnReason }}</span>
      </div>
    </div>
    <div class="talent-detail empty" v-else>
      <span>点击天赋节点查看详情，左键学习，右键取消</span>
    </div>

    <!-- T3-2b：构筑预设（点击应用，右键删除） -->
    <div class="preset-bar" v-if="talentStore.presets.length > 0">
      <span class="preset-label">方案</span>
      <span
        v-for="(preset, i) in talentStore.presets"
        :key="i"
        :class="['preset-chip', { disabled: applying }]"
        :title="applying ? '上一次洗点尚未完成' : '点击应用（消耗洗点费用），右键删除'"
        @click="applyPreset(i)"
        @contextmenu.prevent="removePreset(i)"
      >
        方案 {{ i + 1 }}（{{ presetPointCount(preset) }} 点）
      </span>
    </div>

    <!-- T3-1：构筑效果总览 -->
    <div class="build-summary" v-if="summaryItems.length > 0">
      <div class="summary-title">当前构筑效果</div>
      <div class="summary-list">
        <span v-for="item in summaryItems" :key="item" class="summary-item">{{ item }}</span>
      </div>
    </div>

    <!-- Toast 提示 -->
    <Transition name="toast">
      <div v-if="toastMessage" class="talent-toast">{{ toastMessage }}</div>
    </Transition>
  </div>
  <div v-else class="talent-empty">
    <span>请先选择角色</span>
  </div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 天赋面板内容组件（无 BasePopup 外壳）
 * @description 展示天赋树网格、点数分配与节点详情。供 BuildPopup 分段复用。
 */
import { ref, computed, watch, onUnmounted } from 'vue';
import { useTalentStore } from '@/modules/character/talents';
import { describeTalentEffects } from '@/modules/character/talents/service';
import { useCharacterStore } from '@/modules/character';
// P21-041：天赋 tooltip 的「已解锁技能 / XX伤害提升」需要技能中文名，取自技能模块
import { useSkillStore } from '@/modules/skill';
import type { Talent } from '@/modules/character/talents/types';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS } from '@/config/icons';
import {
  TALENT_NODE_W, TALENT_NODE_H, TALENT_COL_GAP, TALENT_ROW_GAP,
  TALENT_COL1_COLOR, TALENT_COL2_COLOR, TALENT_COL3_COLOR, TALENT_COL_DEFAULT_COLOR,
} from '@/config/talentLayout';

const talentStore = useTalentStore();
const characterStore = useCharacterStore();
const skillStore = useSkillStore();

const selectedTalent = ref<Talent | null>(null);
const toastMessage = ref('');
// P12-026 修复：移除未使用的 containerRef 死绑定

// ==================== T3-1：详情增强（效果收益/锁定原因/构筑总览） ====================

/**
 * P21-041：技能中文名解析（`getSkill` 同步查已学 / 职业模板 / 敌方模板三层缓存）。
 * 技能模板尚未加载时返回 undefined，由服务层回落中文短语，不会吐裸 skillId。
 */
function resolveSkillName(skillId: string): string | undefined {
  return skillStore.getSkill(skillId)?.name;
}

/** 选中天赋的效果收益（当前/下一级，与配置数值同源） */
const selectedEffects = computed(() => {
  if (!selectedTalent.value) return [];
  return describeTalentEffects(
    selectedTalent.value,
    talentStore.getTalentRank(selectedTalent.value.id),
    resolveSkillName
  );
});

/** 选中天赋的锁定原因（可学习时为空字符串） */
const learnReason = computed(() => {
  if (!selectedTalent.value) return '';
  if (talentStore.getTalentRank(selectedTalent.value.id) >= selectedTalent.value.maxRank) return '';
  if (talentStore.canLearn(selectedTalent.value.id)) return '';
  return talentStore.getLearnReason(selectedTalent.value.id);
});

/** 当前构筑效果总览（由 effectSummary 聚合生成关键条目） */
const summaryItems = computed<string[]>(() => {
  const s = talentStore.effectSummary;
  const items: string[] = [];
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  if (s.damageMultiplier > 0) items.push(`全伤害 +${pct(s.damageMultiplier)}`);
  if (s.physicalDamageMultiplier > 0) items.push(`物理伤害 +${pct(s.physicalDamageMultiplier)}`);
  if (s.magicalDamageMultiplier > 0) items.push(`魔法伤害 +${pct(s.magicalDamageMultiplier)}`);
  if (s.damageReduction > 0) items.push(`减伤 ${pct(s.damageReduction)}`);
  if (s.healingMultiplier > 0) items.push(`治疗 +${pct(s.healingMultiplier)}`);
  if (s.cooldownReduction > 0) items.push(`冷却 -${pct(s.cooldownReduction)}`);
  if (s.resourceCostReduction > 0) items.push(`消耗 -${pct(s.resourceCostReduction)}`);
  for (const m of s.statModifiers) {
    if (m.stat === 'crit_chance') items.push(`暴击率 +${pct(m.value)}`);
    else if (m.stat === 'crit_damage_multiplier') items.push(`暴击伤害 +${pct(m.value)}`);
  }
  if (s.skillEnhancements.length > 0) items.push(`技能强化 ×${s.skillEnhancements.length}`);
  if (s.procs.length > 0) items.push(`触发效果 ×${s.procs.length}`);
  const statEntries = Object.entries(s.statBonuses).filter(([, v]) => v > 0);
  if (statEntries.length > 0) {
    const STAT_LABELS: Record<string, string> = { str: '力量', dex: '敏捷', con: '体质', int: '智力', wis: '感知', cha: '魅力' };
    items.push(statEntries.map(([k, v]) => `${STAT_LABELS[k] ?? k} +${v}`).join('、'));
  }
  return items;
});

// P14-906 修复：无匹配时不回退到第一棵树（可能是其他职业），返回 undefined 避免跨职业分配
const tree = computed(() =>
  talentStore.talentTrees.find(t => t.classId === characterStore.classId)
);

interface GridNode {
  talent: Talent;
  rank: number;
  x: number;
  y: number;
  col: number;
  tier: number;
}

const allNodes = computed<GridNode[]>(() => {
  if (!tree.value) return [];
  return tree.value.talents.map(t => {
    const col = t.col || 1;
    const tier = t.tier;
    return {
      talent: t,
      rank: talentStore.getTalentRank(t.id),
      x: (col - 1) * (TALENT_NODE_W + TALENT_COL_GAP),
      y: (tier - 1) * (TALENT_NODE_H + TALENT_ROW_GAP),
      col,
      tier,
    };
  });
});

const gridWidth = computed(() => 3 * TALENT_NODE_W + 2 * TALENT_COL_GAP);
const gridHeight = computed(() => 6 * TALENT_NODE_H + 5 * TALENT_ROW_GAP);

interface ConnLine {
  x1: number; y1: number; x2: number; y2: number;
  active: boolean;
}

const connectionLines = computed<ConnLine[]>(() => {
  if (!tree.value) return [];
  const lines: ConnLine[] = [];
  const nodeMap = new Map(allNodes.value.map(n => [n.talent.id, n]));

  for (const node of allNodes.value) {
    if (!node.talent.requires) continue;
    for (const reqId of node.talent.requires) {
      const from = nodeMap.get(reqId);
      if (!from) continue;
      lines.push({
        x1: from.x + TALENT_NODE_W / 2,
        y1: from.y + TALENT_NODE_H,
        x2: node.x + TALENT_NODE_W / 2,
        y2: node.y,
        active: from.rank > 0,
      });
    }
  }
  return lines;
});

function nodeStateClass(node: GridNode): string {
  if (node.rank >= node.talent.maxRank) return 'maxed';
  if (node.rank > 0) return 'learned';
  if (talentStore.canLearn(node.talent.id)) return 'learnable';
  return 'locked';
}

function nodeStyle(node: GridNode): Record<string, string> {
  return {
    left: node.x + 'px',
    top: node.y + 'px',
    width: TALENT_NODE_W + 'px',
    height: TALENT_NODE_H + 'px',
  };
}

function colColor(col?: number): string {
  switch (col) {
    case 1: return TALENT_COL1_COLOR;
    case 2: return TALENT_COL2_COLOR;
    case 3: return TALENT_COL3_COLOR;
    default: return TALENT_COL_DEFAULT_COLOR;
  }
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let resetConfirmTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(msg: string): void {
  toastMessage.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMessage.value = ''; }, 2500);
}

async function onNodeClick(node: GridNode): Promise<void> {
  selectedTalent.value = node.talent;
  if (talentStore.canLearn(node.talent.id)) {
    if (!(await talentStore.learn(node.talent.id))) {
      showToast('无法学习该天赋');
    }
  } else {
    const result = canLearnReason(node.talent.id);
    if (result) showToast(result);
  }
}

async function onNodeRightClick(node: GridNode): Promise<void> {
  selectedTalent.value = node.talent;
  if (talentStore.canUnlearn(node.talent.id)) {
    if (!(await talentStore.unlearn(node.talent.id))) {
      showToast('无法取消该天赋');
    }
  } else {
    showToast('该天赋未学习或等级为 0');
  }
}

function canLearnReason(talentId: string): string | null {
  if (talentStore.availablePoints <= 0) return '没有可用的天赋点数';
  const node = allNodes.value.find(n => n.talent.id === talentId);
  if (!node) return null;
  if (node.rank >= node.talent.maxRank) return '该天赋已达最大等级';
  if (!talentStore.canLearn(talentId)) return '前置天赋未学习或层级未解锁';
  return null;
}

async function learnSelected(): Promise<void> {
  if (!selectedTalent.value) return;
  if (!(await talentStore.learn(selectedTalent.value.id))) {
    showToast('无法学习该天赋');
  }
}

async function unlearnSelected(): Promise<void> {
  if (!selectedTalent.value) return;
  if (!(await talentStore.unlearn(selectedTalent.value.id))) {
    showToast('无法取消该天赋');
  }
}

const showResetConfirm = ref(false);

/**
 * P19-010 修复：洗点类操作（重置 / 应用方案 / 推荐加点）的统一在途互斥标志。
 * 这三条链路都要 `await` 落库，且在途窗口内界面没有任何同步可见变化，
 * 下一次点击必然再次进入执行分支，导致重复扣洗点费与 learn 循环交错。
 */
const applying = ref(false);

/** T3-2：一键应用职业推荐加点 */
async function applyRecommended(): Promise<void> {
  if (applying.value) return;
  applying.value = true;
  try {
    const applied = await talentStore.applyRecommendedBuild();
    showToast(applied > 0 ? `已按推荐方案投入 ${applied} 点` : '没有可投入的点数');
  } catch (e) {
    console.error('[TalentsPanel] applyRecommended 推荐加点失败:', e);
    showToast('推荐加点失败，请重试');
  } finally {
    applying.value = false;
  }
}

// ==================== T3-2b：构筑预设 ====================

/** 预设点数合计 */
function presetPointCount(preset: Record<string, number>): number {
  return Object.values(preset).reduce((s, v) => s + v, 0);
}

/** 保存当前构筑为方案 */
async function savePreset(): Promise<void> {
  // P19-030 修复：与同文件其他入口对齐补 try/catch，持久化失败不再变成未处理 rejection
  try {
    const count = await talentStore.savePreset();
    if (count < 0) {
      showToast(talentStore.spentPoints <= 0 ? '当前没有已分配的点数' : '方案数量已达上限（5 个）');
      return;
    }
    showToast(`已保存方案（共 ${count} 个）`);
  } catch (e) {
    console.error('[TalentsPanel] savePreset 保存方案失败:', e);
    showToast('保存方案失败，请重试');
  }
}

/** 应用方案（洗点重排，消耗洗点费用） */
async function applyPreset(index: number): Promise<void> {
  if (applying.value) return;
  applying.value = true;
  try {
    // P18-021：applyPreset 改为「扣费前校验」并返回落地情况，未落地的点数必须让玩家看到
    const result = await talentStore.applyPreset(index);
    if (result.droppedPoints > 0) {
      showToast(
        `已按可学部分应用方案 ${index + 1}（${result.appliedPoints}/${result.wantedPoints} 点），剩余 ${result.droppedPoints} 点无法投入`
      );
      return;
    }
    showToast(`已应用方案 ${index + 1}`);
  } catch (e) {
    console.error('[TalentsPanel] applyPreset 应用方案失败:', e);
    showToast(e instanceof Error ? e.message : '应用方案失败，请重试');
  } finally {
    applying.value = false;
  }
}

/** 删除方案（右键） */
async function removePreset(index: number): Promise<void> {
  // P19-030 修复：补 try/catch，持久化失败时给出中文提示（内存预设未被改写）
  try {
    await talentStore.removePreset(index);
    showToast(`已删除方案 ${index + 1}`);
  } catch (e) {
    console.error('[TalentsPanel] removePreset 删除方案失败:', e);
    showToast('删除方案失败，请重试');
  }
}

async function confirmReset(): Promise<void> {
  if (applying.value) return;
  if (!showResetConfirm.value) {
    showResetConfirm.value = true;
    // T3-3：确认提示带洗点成本
    const cost = talentStore.getResetCost();
    showToast(cost > 0 ? `再次点击「重置天赋」以确认（消耗 ${cost} 金币）` : '再次点击「重置天赋」以确认重置');
    if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
    resetConfirmTimer = setTimeout(() => { showResetConfirm.value = false; }, 3000);
    return;
  }
  // P19-010 修复：确认态与互斥标志在 `await` 之前同步落定。
  // 原实现在 `await` 之后才关闭确认态，在途窗口内第三次点击会重新走完
  // 「确认 → 执行」整条链路，洗点费（等级 × 10 金）被重复扣除。
  showResetConfirm.value = false;
  if (resetConfirmTimer) { clearTimeout(resetConfirmTimer); resetConfirmTimer = null; }
  applying.value = true;
  // P15-985 修复：resetAllAllocations 为 async，失败需给中文提示，
  // 避免假成功 + unhandled rejection（原修复仅落在 TalentPopup，随其删除迁回本组件）
  try {
    await talentStore.resetAllAllocations();
    showToast('已重置所有天赋分配');
  } catch (e) {
    console.error('[TalentsPanel] confirmReset 重置天赋失败:', e);
    // T3-3：金币不足等失败原因直接可感知
    showToast(e instanceof Error ? e.message : '重置天赋失败，请重试');
  } finally {
    applying.value = false;
  }
}

onUnmounted(() => {
  if (toastTimer) clearTimeout(toastTimer);
  if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
});

watch(() => talentStore.allocations, () => {
  if (selectedTalent.value) {
    selectedTalent.value = allNodes.value.find(n => n.talent.id === selectedTalent.value!.id)?.talent ?? null;
  }
}, { deep: true });
</script>

<style lang="less" scoped>
.talent-content {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.talent-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: @overlay-light;
  border-radius: 6px;
}

.points-info {
  display: flex;
  align-items: center;
  gap: 4px;
}

.points-label {
  font-size: 13px;
  color: #ccc;
}

.points-value {
  font-size: 18px;
  font-weight: bold;
  color: #ffd700;
}

.points-value.zero {
  color: #888;
}

.points-sep, .points-total {
  font-size: 14px;
  color: #888;
}

.reset-btn {
  padding: 4px 12px;
  background: #444;
  color: #ff6b6b;
  border: 1px solid #666;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.reset-btn:hover:not(:disabled) {
  background: #555;
}

.reset-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.talent-tree-container {
  overflow: auto;
  padding: 8px;
  max-height: 40vh;
  .custom-scrollbar();
}

.connections-layer {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.conn-line {
  stroke: #555;
  stroke-width: 2;
  opacity: 0.4;
}

.conn-line.active {
  stroke: #ffd700;
  opacity: 0.8;
}

.talent-grid {
  position: relative;
  margin: 0 auto;
}

.talent-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border: 2px solid #555;
  border-radius: 8px;
  background: @overlay-mid;
  cursor: pointer;
  transition: all 0.15s;
  user-select: none;
}

.talent-node:hover {
  transform: scale(1.05);
  border-color: #888;
}

.talent-node.learned {
  border-color: #4a9eff;
  background: rgba(74, 158, 255, 0.15);
}

.talent-node.learnable {
  border-color: #ffd700;
  box-shadow: 0 0 8px rgba(255, 215, 0, 0.4);
}

.talent-node.maxed {
  border-color: #ffd700;
  background: rgba(255, 215, 0, 0.2);
  box-shadow: 0 0 12px rgba(255, 215, 0, 0.6);
}

.talent-node.locked {
  opacity: 0.45;
  filter: grayscale(0.7);
}

.node-col-indicator {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  border-radius: 8px 8px 0 0;
}

.node-name {
  font-size: 10px;
  color: #ddd;
  text-align: center;
  line-height: 1.1;
  max-width: 80px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-rank {
  font-size: 10px;
  color: #888;
}

.node-rank.maxed {
  color: #ffd700;
  font-weight: bold;
}

.node-ultimate-badge {
  position: absolute;
  top: 2px;
  right: 4px;
  font-size: 10px;
  color: #ffd700;
}

.node-lock {
  position: absolute;
  top: 2px;
  right: 4px;
  display: flex;
  align-items: center;
}

.talent-detail {
  padding: 8px 12px;
  background: @overlay-light;
  border-radius: 6px;
  min-height: 60px;
}

.talent-detail.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #888;
  font-size: 12px;
}

.detail-header {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}

.detail-info h3 {
  margin: 0;
  font-size: 14px;
  color: #fff;
}

.detail-desc {
  margin: 4px 0 0;
  font-size: 12px;
  color: #aaa;
}

.detail-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.action-btn {
  .action-btn-base();
  padding: 4px 16px;
  border: 1px solid @color-mid-gray;
  border-radius: @radius-sm;
  font-size: @font-sm;

  &:disabled {
    opacity: @opacity-disabled;
  }
}

.learn-btn {
  background: rgba(74, 158, 255, 0.2);
  color: #4a9eff;
}

.unlearn-btn {
  background: rgba(255, 107, 107, 0.15);
  color: #ff6b6b;
}

.talent-toast {
  position: absolute;
  bottom: 8px;
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 16px;
  background: rgba(0, 0, 0, 0.85);
  color: #ff6b6b;
  border-radius: 4px;
  font-size: 12px;
  z-index: 100;
}

.toast-enter-active, .toast-leave-active {
  transition: opacity 0.3s;
}

.toast-enter-from, .toast-leave-to {
  opacity: 0;
}

.talent-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #888;
  font-size: 14px;
  min-height: 200px;
}

/* T3-1：效果收益/锁定原因/构筑总览 */
.detail-effects {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.detail-effects li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.eff-label {
  padding: 0 6px;
  border-radius: 3px;
  background: rgba(74, 158, 255, 0.2);
  color: #4a9eff;
  font-size: 11px;
  flex-shrink: 0;
}

.eff-current {
  color: #ccc;
}

.eff-next {
  color: #ffd700;
  opacity: 0.85;
}

.learn-reason {
  font-size: 12px;
  color: #ff6b6b;
  align-self: center;
}

.build-summary {
  padding: 8px 12px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: 6px;
}

.summary-title {
  font-size: 12px;
  color: #888;
  margin-bottom: 6px;
}

.summary-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.summary-item {
  padding: 2px 8px;
  border-radius: 4px;
  background: rgba(255, 215, 0, 0.12);
  border: 1px solid rgba(255, 215, 0, 0.35);
  color: #ffd700;
  font-size: 11px;
}

/* T3-2：头部按钮组 */
.header-actions {
  display: flex;
  gap: 8px;
}

.recommend-btn {
  padding: 4px 12px;
  background: rgba(74, 158, 255, 0.2);
  color: #4a9eff;
  border: 1px solid #4a9eff;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.recommend-btn:hover:not(:disabled) {
  background: rgba(74, 158, 255, 0.35);
}

.recommend-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* T3-2b：构筑预设 */
.save-preset-btn {
  padding: 4px 12px;
  background: rgba(100, 200, 120, 0.18);
  color: #7ddea0;
  border: 1px solid #7ddea0;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.save-preset-btn:hover:not(:disabled) {
  background: rgba(100, 200, 120, 0.32);
}

.save-preset-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.preset-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 12px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: 6px;
}

.preset-label {
  font-size: 12px;
  color: #888;
}

.preset-chip {
  padding: 2px 10px;
  border-radius: 10px;
  background: rgba(125, 222, 160, 0.12);
  border: 1px solid rgba(125, 222, 160, 0.4);
  color: #7ddea0;
  font-size: 11px;
  cursor: pointer;
}

.preset-chip:hover {
  background: rgba(125, 222, 160, 0.28);
}

.preset-chip.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>