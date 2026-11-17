<template>
  <div :class="['pet-hp-bar', { 'pet-dead': isDead }]">
    <div class="pet-avatar">
      <BaseIcon :name="petIcon" :size="18" />
    </div>
    <div class="pet-info">
      <div class="pet-header">
        <span class="pet-name">
          {{ petName }}
          <span class="pet-level">Lv.{{ pet.level }}</span>
        </span>
        <span class="pet-meta">
          <span
            v-if="affinity !== undefined"
            class="pet-affinity"
            :title="`亲密度 ${affinity}（宠物属性 +${Math.round((affinityMultiplier - 1) * 100)}%）`"
          >♥{{ affinity }}</span>
          <span v-if="durationText" class="pet-duration">{{ durationText }}</span>
        </span>
      </div>
      <div class="pet-hp-track" :class="{ 'hp-flash': flashRed }">
        <div class="pet-hp-fill" :style="{ width: hpPercent + '%' }"></div>
        <div class="pet-hp-text">{{ petHp }}/{{ petMaxHp }}</div>
      </div>
      <!-- P20-021：宠物受击/回复飘字。此前宠物血量变化只有血条宽度动画，
           敌人打宠物、宠物被打反击都无数字反馈，玩家无法判断宠物为何掉血。
           :key 递增用于同数值连续变化时重启动画（CSS 动画只在元素重建时重新播放）。 -->
      <span
        v-if="floating"
        :key="floatingKey"
        :class="['pet-floating', floating.type]"
      >{{ floating.text }}</span>
      <!-- P3-2：效果与技能冷却状态 -->
      <div v-if="effectChips.length || cooldownChips.length" class="pet-chips">
        <span
          v-for="chip in effectChips"
          :key="chip.id"
          :class="['pet-chip', chip.isBuff ? 'chip-buff' : 'chip-debuff']"
        >{{ chip.label }}</span>
        <span
          v-for="chip in cooldownChips"
          :key="chip.id"
          class="pet-chip chip-cooldown"
          :title="`${chip.name} 冷却中`"
        >{{ chip.name }}·{{ chip.cd }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 宠物 HP 条组件（P3-156 + P3-2 增强）
 * @description 战斗 UI 中展示召唤物的紧凑型血条，包含头像、名称、等级、亲密度、
 *              HP 进度条、持续时间、身上效果与技能冷却。受伤时闪红动画并飘出伤害数字，
 *              回复时飘绿色数字（P20-021：宠物承伤侧的可见反馈），死亡时灰化。
 */
import { computed, ref, watch, onUnmounted } from 'vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { FALLBACK_ICON } from '@/config/icons';
import { useSkillDisplay } from '@/composables/useSkillDisplay';
import { getAffinityMultiplier, type PetInstance } from '@/modules/combat/pets';
// P19-015：buff / debuff 分类改用 effects 层的单一来源（与战斗弹窗、驱散同口径）
import { isBuffEffectType } from '@/modules/combat/effects';

const props = defineProps<{
  pet: PetInstance;
  /** 亲密度（P3-2，来自宠物养成数据；未传时不显示） */
  affinity?: number;
}>();

const { getEffectTypeName } = useSkillDisplay();

const petName = computed(() => props.pet.name);
const petIcon = computed(() => {
  // PetInstance 没有 icon 字段，通过 petId 映射到图标
  // 包含术士恶魔和猎人野兽宠物
  const iconMap: Record<string, string> = {
    // 术士宠物
    imp: 'game-icons:imp',
    voidwalker: 'game-icons:falling-ovoid',
    succubus: 'game-icons:charm',
    felhunter: 'game-icons:dog-house',
    doomguard: 'game-icons:evil-minion',
    // 猎人宠物
    wolf: 'game-icons:wolf-head',
    bear: 'game-icons:bear-head',
    cat: 'game-icons:cat',
    boar: 'game-icons:boar-tusks',
    devilsaur: 'game-icons:t-rex-skull',
  };
  return iconMap[props.pet.petId] || FALLBACK_ICON;
});

const petHp = computed(() => Math.max(0, props.pet.hp));
const petMaxHp = computed(() => props.pet.maxHp);
const hpPercent = computed(() => {
  if (petMaxHp.value <= 0) return 0;
  return Math.max(0, Math.min(100, (petHp.value / petMaxHp.value) * 100));
});

const isDead = computed(() => petHp.value <= 0);

const durationText = computed(() => {
  if (props.pet.durationRemaining > 0) {
    return `${props.pet.durationRemaining}回合`;
  }
  return '';
});

/** 亲密度属性系数（P3-2 提示用） */
const affinityMultiplier = computed(() =>
  props.affinity !== undefined ? getAffinityMultiplier(props.affinity) : 1
);

/** 身上效果（P3-2）：名称 + 剩余回合，按增益/减益着色 */
const effectChips = computed(() =>
  props.pet.effects.effects.map(e => ({
    id: e.id,
    label: `${getEffectTypeName(e.type)}${e.remainingTurns > 0 ? `·${e.remainingTurns}` : ''}`,
    isBuff: isBuffEffectType(e.type),
  }))
);

/** 技能冷却（P3-2）：仅展示冷却中的技能 */
const cooldownChips = computed(() =>
  props.pet.skills
    .filter(s => (props.pet.skillCooldowns[s.id] ?? 0) > 0)
    .map(s => ({ id: s.id, name: s.name, cd: props.pet.skillCooldowns[s.id] }))
);

// 受伤闪红动画：HP 下降时触发
const flashRed = ref(false);
let prevHp = props.pet.hp;
// P8-510 修复：存储 timer 以便卸载时清理
let flashTimer: ReturnType<typeof setTimeout> | null = null;

// P20-021：宠物血量变化的飘字（伤害红 / 回复绿）
const floating = ref<{ text: string; type: 'damage' | 'heal' } | null>(null);
const floatingKey = ref(0);
let floatingTimer: ReturnType<typeof setTimeout> | null = null;

function showPetFloating(delta: number): void {
  floating.value = delta < 0
    ? { text: `${delta}`, type: 'damage' }
    : { text: `+${delta}`, type: 'heal' };
  floatingKey.value++;
  if (floatingTimer) clearTimeout(floatingTimer);
  floatingTimer = setTimeout(() => { floating.value = null; }, 900);
}

watch(() => props.pet.hp, (newHp) => {
  if (newHp < prevHp) {
    flashRed.value = true;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashRed.value = false; }, 400);
    showPetFloating(newHp - prevHp);
  } else if (newHp > prevHp) {
    showPetFloating(newHp - prevHp);
  }
  prevHp = newHp;
});
onUnmounted(() => {
  if (flashTimer) clearTimeout(flashTimer);
  if (floatingTimer) clearTimeout(floatingTimer);
});
</script>

<style lang="less" scoped>
.pet-hp-bar {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
  width: 100%;
  padding: 2px 0;
  transition: opacity 0.3s ease;

  &.pet-dead {
    opacity: 0.4;
    filter: grayscale(1);
  }
}

.pet-avatar {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  .flex-center();
  color: #4ade80;
}

.pet-info {
  flex: 1;
  min-width: 0;
  /* P20-021：飘字的定位父级 */
  position: relative;
}

/* P20-021：宠物受击/回复飘字（与玩家侧浮动数字同一交互语义，尺寸随紧凑血条收窄） */
.pet-floating {
  position: absolute;
  right: 6px;
  top: -12px;
  z-index: 2;
  font-size: 11px;
  font-weight: @font-weight-semibold;
  pointer-events: none;
  text-shadow: @text-shadow-label;
  animation: pet-floating-anim 0.9s ease-out forwards;

  &.damage {
    color: #ff6b6b;
  }

  &.heal {
    color: #4ade80;
  }
}

@keyframes pet-floating-anim {
  0% {
    opacity: 0;
    transform: translateY(4px);
  }
  20% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translateY(-12px);
  }
}

.pet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1px;
}

.pet-name {
  font-size: @font-2xs;
  color: #4ade80;
  font-weight: @font-weight-semibold;
  text-shadow: @text-shadow-label;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pet-duration {
  font-size: 10px;
  color: @color-dim-gray;
  flex-shrink: 0;
  margin-left: @spacing-xs;
}

/* P3-2：等级与亲密度标识 */
.pet-level {
  font-size: 10px;
  color: @color-dim-gray;
  font-weight: @font-weight-normal;
  margin-left: 3px;
}

.pet-meta {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  flex-shrink: 0;
}

.pet-affinity {
  font-size: 10px;
  color: #f472b6;
  flex-shrink: 0;
  cursor: help;
}

/* P3-2：效果与技能冷却状态条 */
.pet-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  margin-top: 2px;
}

.pet-chip {
  font-size: 9px;
  line-height: 1.2;
  padding: 0 4px;
  border-radius: @radius-xs;
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.chip-buff {
    color: #4ade80;
    background: rgba(74, 222, 128, 0.12);
    border: 1px solid rgba(74, 222, 128, 0.25);
  }

  &.chip-debuff {
    color: #f87171;
    background: rgba(248, 113, 113, 0.12);
    border: 1px solid rgba(248, 113, 113, 0.25);
  }

  &.chip-cooldown {
    color: #93c5fd;
    background: rgba(147, 197, 253, 0.1);
    border: 1px solid rgba(147, 197, 253, 0.2);
  }
}

.pet-hp-track {
  position: relative;
  height: 14px;
  background: rgba(0, 0, 0, 0.45);
  border-radius: @radius-xs;
  overflow: hidden;
  border: 1px solid rgba(74, 222, 128, 0.2);
  transition: box-shadow 0.3s ease;

  &.hp-flash {
    animation: hp-flash-anim 0.4s ease;
  }
}

.pet-hp-fill {
  height: 100%;
  background: linear-gradient(90deg, #22c55e, #4ade80);
  box-shadow: 0 0 6px rgba(74, 222, 128, 0.3);
  transition: width 0.4s cubic-bezier(0.4, 0, 0.2, 1);
  border-radius: @radius-xs;
}

.pet-hp-text {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  color: #e0e0e0;
  font-weight: @font-weight-semibold;
  text-shadow: @text-shadow-label;
}

@keyframes hp-flash-anim {
  0%, 100% { box-shadow: 0 0 6px rgba(74, 222, 128, 0.3); }
  50% { box-shadow: 0 0 12px rgba(255, 82, 82, 0.6); border-color: rgba(255, 82, 82, 0.6); }
}
</style>
