<template>
  <span class="skill-tags">
    <EffectTag :type="skill.type" />
    <span class="skill-tag skill-tag-cost">{{ skill.mpCost ?? 0 }} MP</span>
    <span v-if="cooldownTurns > 0" class="skill-tag skill-tag-cooldown">
      冷却 {{ cooldownTurns }} 回合
    </span>
    <span v-if="skill.targetType" class="skill-tag skill-tag-target">
      {{ getTargetTypeName(skill.targetType) }}
    </span>
  </span>
</template>

<script setup lang="ts">
/**
 * @fileoverview 技能标签组件
 * @description 展示技能的类型（复用 EffectTag）、MP消耗、冷却时间、目标类型等标签
 */

import { computed } from 'vue';
import type { Skill } from '@/modules/skill';
import { getSkillCooldown } from '@/modules/skill';
import { useSkillDisplay } from '@/composables/useSkillDisplay';
import EffectTag from './EffectTag.vue';

const props = defineProps<{
  skill: Skill;
}>();

const { getTargetTypeName } = useSkillDisplay();

// P20-035②：冷却标签改按"生效冷却"展示（含零冷却治疗技能的内置冷却），
// 否则玩家看到的「无冷却」与施放后实际被封锁一回合不一致
const cooldownTurns = computed(() => getSkillCooldown(props.skill));
</script>

<style lang="less" scoped>
.skill-tags {
  display: flex;
  gap: @spacing-sm;
  flex-wrap: wrap;
}

.skill-tag {
  .tag-base();
}

/* MP 消耗标签 */
.skill-tag-cost {
  background: rgba(110, 155, 255, 0.15);
  color: #6e9bff;
}

/* 冷却时间标签 */
.skill-tag-cooldown {
  background: rgba(255, 165, 0, 0.15);
  color: #ffa500;
}

/* 目标类型标签 */
.skill-tag-target {
  background: rgba(160, 100, 255, 0.15);
  color: #a064ff;
}
</style>
