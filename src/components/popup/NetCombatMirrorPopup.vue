<template>
  <BasePopup
    :visible="visible"
    :title="`远程战斗 · 第 ${mirror.turnCount} 回合`"
    max-width="720px"
    :show-close="false"
    :show-footer-close="false"
    @close="$emit('close')"
  >
    <div class="rm-body">
      <!-- ==================== 本方成员（房主 + 队友） ==================== -->
      <div class="rm-section">
        <h3 class="rm-title">我方</h3>
        <ul class="rm-units">
          <li v-for="unit in mirror.members" :key="unit.id" class="rm-unit">
            <div class="rm-unit-head">
              <span class="rm-unit-name">{{ unit.name }}</span>
              <span v-if="unit.id === mirror.myUnitId" class="rm-badge">我</span>
              <span v-if="mirror.snapshot?.turnOwner === unit.id" class="rm-badge rm-badge-turn">行动中</span>
              <span v-if="!unit.alive" class="rm-badge rm-badge-dead">阵亡</span>
            </div>
            <div class="rm-bar">
              <div class="rm-bar-fill hp" :style="{ width: percent(unit.hp, unit.maxHp) }"></div>
              <span class="rm-bar-text">{{ unit.hp }} / {{ unit.maxHp }}</span>
            </div>
            <div v-if="unit.maxMana > 0" class="rm-bar rm-bar-mana">
              <div class="rm-bar-fill mp" :style="{ width: percent(unit.mana, unit.maxMana) }"></div>
              <span class="rm-bar-text">{{ unit.mana }} / {{ unit.maxMana }}</span>
            </div>
          </li>
        </ul>
      </div>

      <!-- ==================== 敌人 ==================== -->
      <div class="rm-section">
        <h3 class="rm-title">敌方（点击选中为目标）</h3>
        <ul class="rm-enemies">
          <li
            v-for="enemy in mirror.enemies"
            :key="enemy.id"
            :class="['rm-enemy', { dead: !enemy.alive, picked: enemy.id === targetId }]"
            @click="targetId = enemy.id"
          >
            <div class="rm-unit-head">
              <span class="rm-unit-name">{{ enemy.name }}</span>
              <span v-if="!enemy.alive" class="rm-badge rm-badge-dead">已击败</span>
            </div>
            <div class="rm-bar">
              <div class="rm-bar-fill hp" :style="{ width: percent(enemy.hp, enemy.maxHp) }"></div>
              <span class="rm-bar-text">{{ enemy.hp }} / {{ enemy.maxHp }}</span>
            </div>
          </li>
        </ul>
      </div>

      <!-- ==================== 行动条（仅轮到本机时可用） ==================== -->
      <div v-if="mirror.isMyTurn && !mirror.settlement" class="rm-actions">
        <select v-model="selectedSkillId" class="rm-select">
          <option value="">普通攻击</option>
          <option v-for="skill in skills" :key="skill.id" :value="skill.id">{{ skill.name }}</option>
        </select>
        <button class="popup-footer-btn confirm" :disabled="!targetId" @click="onAttack">
          {{ selectedSkillId ? '施放' : '攻击' }}
        </button>
        <button class="popup-footer-btn" @click="onDefend">防御</button>
        <button class="popup-footer-btn" @click="onSkip">跳过</button>
      </div>
      <p v-else-if="!mirror.settlement && !mirror.isFinished" class="rm-wait">
        {{ waitingLabel }}
      </p>

      <!-- ==================== 结算 ==================== -->
      <div v-if="mirror.settlement" class="rm-settle">
        <h3 class="rm-title">{{ settleTitle }}</h3>
        <p class="rm-settle-line">经验 +{{ mirror.settlement.exp }} / 金币 +{{ mirror.settlement.gold }}</p>
        <p v-if="mirror.settlement.loot.length" class="rm-settle-line">
          战利品：{{ lootSummary }}
        </p>
        <p v-if="!mirror.settlementPersisted" class="rm-error">收益未到账，稍后请重新打开联机面板确认。</p>
      </div>

      <!-- ==================== 日志流 ==================== -->
      <div class="rm-section">
        <h3 class="rm-title">战斗记录</h3>
        <ul ref="logListRef" class="rm-logs">
          <li v-for="entry in mirror.logs" :key="entry.battleLogId" class="rm-log">
            <span class="rm-log-turn">{{ entry.turn }}</span>{{ entry.message }}
          </li>
        </ul>
      </div>
    </div>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 队友侧远程战斗镜像
 * @description 战斗数值跑在房主浏览器，本机不跑引擎，本组件是 `mirrorStore` 的只读投影
 *              + 意图上行入口（普攻 / 伤害型技能 / 防御 / 跳过）。
 *
 *              与本机 `CombatPopup` 完全分开：后者深绑本机 combatStore，改造面大且会
 *              波及单人路径；这里用「日志流 + 最小快照」渲染（设计稿 7 章既定取舍：
 *              不追求逐帧演出一致）。
 */
import { computed, nextTick, ref, watch } from 'vue';
import BasePopup from '../common/BasePopup.vue';
import { useSkillStore } from '@/modules/skill';
import { getActiveGuestRuntime, useNetMirrorStore } from '@/modules/net';

defineProps<{ visible: boolean }>();
defineEmits<{ (e: 'close'): void }>();

const mirror = useNetMirrorStore();
const skillStore = useSkillStore();

const targetId = ref('');
const selectedSkillId = ref('');
const logListRef = ref<HTMLElement | null>(null);

/** 本机可上报的技能（与快照上报的白名单同一判据：只有伤害型） */
const skills = computed(() =>
  skillStore.skills.filter(skill => skill.type === 'physical_damage' || skill.type === 'magic_damage')
);

const waitingLabel = computed(() => {
  const owner = mirror.snapshot?.turnOwner ?? '';
  if (!owner) return '等待房主开始战斗…';
  if (owner === 'player') return '等待房主行动…';
  if (owner.startsWith('party:')) {
    const member = mirror.members.find(unit => unit.id === owner);
    return `等待 ${member?.name ?? '队友'} 行动…`;
  }
  return '等待敌方行动…';
});

const settleTitle = computed(() => {
  const result = mirror.settlement?.result;
  if (result === 'victory') return '战斗胜利';
  if (result === 'defeat') return '战斗失败';
  if (result === 'fled') return '已撤离';
  return '战斗结束';
});

const lootSummary = computed(() =>
  (mirror.settlement?.loot ?? []).map(entry => `${entry.itemName} ×${entry.count}`).join('、')
);

function percent(value: number, total: number): string {
  if (total <= 0) return '0%';
  return `${Math.max(0, Math.min(100, (value / total) * 100))}%`;
}

function onAttack(): void {
  if (!targetId.value) return;
  const runtime = getActiveGuestRuntime();
  if (!runtime) return;
  if (selectedSkillId.value) runtime.castSkill(selectedSkillId.value, targetId.value);
  else runtime.attack(targetId.value);
}

function onDefend(): void {
  getActiveGuestRuntime()?.defend();
}

function onSkip(): void {
  getActiveGuestRuntime()?.skip();
}

// 日志新条目自动置底
watch(
  () => mirror.logs.length,
  async () => {
    await nextTick();
    const el = logListRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  }
);

// 目标被击败后自动换到下一个存活敌人，避免按钮一直因「目标不存在」被拒
watch(
  () => mirror.snapshot,
  snapshot => {
    if (!snapshot) return;
    const alive = snapshot.enemies.filter(enemy => enemy.alive);
    if (!alive.some(enemy => enemy.id === targetId.value)) {
      targetId.value = alive[0]?.id ?? '';
    }
  },
  { immediate: true }
);
</script>

<style lang="less" scoped>
.rm-body {
  .flex-col();
  gap: @spacing-md;
}

.rm-section {
  .flex-col();
  gap: @spacing-xs;
}

.rm-title {
  margin: 0;
  font-size: @font-small;
  color: @accent-color;
}

.rm-units,
.rm-enemies,
.rm-logs {
  margin: 0;
  padding: 0;
  list-style: none;
  .flex-col();
  gap: @spacing-xs;
}

.rm-unit,
.rm-enemy {
  .flex-col();
  gap: 2px;
  padding: @spacing-xs;
  border: @border-card;
  border-radius: 6px;
}

.rm-enemy {
  cursor: pointer;

  &.picked {
    border-color: @accent-color;
  }

  &.dead {
    opacity: 0.45;
    cursor: default;
  }
}

.rm-unit-head {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  font-size: @font-small;
  color: @text-primary;
}

.rm-unit-name {
  font-weight: bold;
}

.rm-badge {
  padding: 0 4px;
  border-radius: 3px;
  border: @border-card;
  font-size: @font-tiny;
  color: @accent-color;
}

.rm-badge-turn {
  border-color: @accent-color;
}

.rm-badge-dead {
  border-color: @danger-color;
  color: @danger-color;
}

.rm-bar {
  position: relative;
  height: 16px;
  border: @border-card;
  border-radius: 4px;
  overflow: hidden;
}

.rm-bar-mana {
  height: 12px;
}

.rm-bar-fill {
  height: 100%;
  background: @accent-color;
  transition: width 0.2s ease;

  &.mp {
    opacity: 0.6;
  }
}

.rm-bar-text {
  position: absolute;
  inset: 0;
  .flex-center();
  font-size: @font-tiny;
  color: @text-primary;
}

.rm-actions {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
}

.rm-select {
  flex: 1;
  padding: @spacing-xs @spacing-sm;
  border: @border-card;
  border-radius: 4px;
  background: @primary-bg;
  color: @text-primary;
}

.rm-wait {
  margin: 0;
  font-size: @font-small;
  opacity: 0.7;
}

.rm-settle {
  .flex-col();
  gap: 2px;
  padding: @spacing-sm;
  border: @border-card;
  border-radius: 6px;
}

.rm-settle-line {
  margin: 0;
  font-size: @font-small;
  color: @text-primary;
}

.rm-logs {
  max-height: 180px;
  overflow-y: auto;
  font-size: @font-small;
  color: @text-primary;
}

.rm-log {
  line-height: 1.4;
}

.rm-log-turn {
  margin-right: @spacing-xs;
  font-size: @font-tiny;
  opacity: 0.5;
}

.rm-error {
  margin: 0;
  padding: @spacing-xs @spacing-sm;
  border: 1px solid @danger-color;
  border-radius: 4px;
  color: @danger-color;
  font-size: @font-small;
}
</style>
