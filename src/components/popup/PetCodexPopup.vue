<template>
  <div v-if="visible" class="pet-codex-overlay" @click.self="handleClose">
    <div class="pet-codex-modal">
      <div class="pet-codex-header">
        <span class="pet-codex-title">宠物图鉴</span>
        <span class="pet-codex-progress">已收集 {{ unlockedCount }} / {{ total }}</span>
        <button class="codex-close" @click="handleClose">
          <BaseIcon :name="COMMON_ICONS.cancel" :size="16" />
        </button>
      </div>
      <div class="pet-codex-body">
        <div v-if="groups.length === 0" class="codex-empty">
          {{ emptyText }}
        </div>
        <div v-for="group in groups" :key="group.owner" class="codex-group">
          <div class="codex-group-title">
            {{ group.label }}
          </div>
          <div
            v-for="pet in group.pets"
            :key="pet.id"
            class="codex-pet-card"
            :class="{ 'is-selected': selectedPetId === pet.id }"
            @click="selectPet(pet.id)"
          >
            <div class="codex-pet-icon"><BaseIcon :name="pet.icon" :size="26" /></div>
            <div class="codex-pet-info">
              <div class="codex-pet-name">
                {{ pet.name }}
                <span :class="['codex-badge', { 'badge-unlocked': isUnlocked(pet.id) }]">
                  {{ isUnlocked(pet.id) ? '已解锁' : '未解锁' }}
                </span>
              </div>
              <div class="codex-pet-desc">{{ pet.description }}</div>
              <div class="codex-pet-stats">
                <span class="codex-stat-item">HP {{ pet.attributes.baseHp }}</span>
                <span class="codex-stat-item">攻击 {{ pet.attributes.baseDamage }}</span>
                <span class="codex-stat-item">防御 {{ pet.attributes.baseDefense }}</span>
                <span class="codex-stat-item">速度 {{ pet.attributes.baseSpeed }}</span>
                <span class="codex-ai-tag">{{ aiLabels[pet.aiBehavior] }}</span>
              </div>
              <div class="codex-pet-skills">
                <span
                  v-for="skill in pet.skills"
                  :key="skill.id"
                  class="codex-skill-tag"
                  :title="skill.description"
                >{{ skill.name }}</span>
              </div>
            </div>
            <div class="codex-pet-cost">
              <span class="codex-cost-badge">{{ getCostText(pet) }}</span>
            </div>
            <!-- 选中宠物后的 3D 详情区：按 petType 出模型；2D 档 / 未选中时不渲染，卡片保持原样 -->
            <div v-if="previewIn3D && selectedPetId === pet.id && selectedEntry" class="codex-pet-preview">
              <ModelViewer :entry="selectedEntry" :height-px="180" :spin-speed="0.6" />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 宠物图鉴弹窗组件（P2-3）
 * @description 收集 / 查看全部宠物：展示本职业宠物的属性、技能、AI 行为与收集状态。
 *              P21-008：图鉴按当前角色职业收口（术士只见术士恶魔、猎人只见猎人野兽），
 *              收集进度分母同为本职业宠物数，不再恒为两职业之和。
 *              展示型组件，宠物静态数据直接读取，收集状态经 props 传入。
 */
import { computed, defineAsyncComponent, ref } from 'vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import Scene3DStatus from '@/components/common/Scene3DStatus.vue';
import { COMMON_ICONS } from '@/config/icons';
import { WARLOCK_PETS, HUNTER_PETS, getPetOwnerByClassId, type Pet, type PetOwner } from '@/modules/combat/pets';
import { useModelPreview3D, petPreviewEntry } from '@/composables/useModelPreview';

const props = defineProps<{
  /** 是否显示弹窗 */
  visible: boolean;
  /** 已解锁的宠物类型 ID 列表（收集状态） */
  unlockedIds: string[];
  /** 当前角色职业 ID（用于筛出本职业宠物） */
  classId: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

/**
 * 3D 预览窗（D3）：懒加载渲染层的通用预览组件，避免把 three + TresJS 静态拉进本弹窗 chunk。
 * 点选某只宠物 → 在该卡片的详情区挂一个预览窗，按 petType（即 pet.id）出模型；
 * 只有 3D 档真正可用且已选中宠物时才挂载，否则卡片按 2D 原样显示图标。
 */
const ModelViewer = defineAsyncComponent({
  loader: () => import('@/components/three/ModelViewer.vue'),
  loadingComponent: Scene3DStatus,
  errorComponent: Scene3DStatus,
  delay: 200,
  timeout: 20000,
});
const previewIn3D = useModelPreview3D();
/** 当前选中的宠物类型（pet.id）；再次点击同一张卡片则取消选中 */
const selectedPetId = ref<string | null>(null);
const selectedEntry = computed(() => petPreviewEntry(selectedPetId.value));

/** 点选 / 取消选中某只宠物（同键再点即收起预览窗） */
function selectPet(petId: string): void {
  selectedPetId.value = selectedPetId.value === petId ? null : petId;
}

/** AI 行为中文标签 */
const aiLabels: Record<string, string> = {
  aggressive: '激进',
  defensive: '防御',
  caster: '施法',
  controller: '控制',
  support: '辅助',
};

/** 各职业图鉴分组标题 */
const groupLabels: Record<PetOwner, string> = {
  warlock: '术士恶魔',
  hunter: '猎人野兽',
};

/** 当前角色对应的宠物职业（P21-008：非宠物职业为 null） */
const currentOwner = computed(() => getPetOwnerByClassId(props.classId));

/** 分组展示（P21-008：只保留本职业一组，非宠物职业为空） */
const groups = computed(() => {
  const owner = currentOwner.value;
  if (!owner) return [];
  const pets = (owner === 'warlock' ? Object.values(WARLOCK_PETS) : Object.values(HUNTER_PETS)) as Pet[];
  return [{ owner, label: groupLabels[owner], pets }];
});

/** 收集进度分母 = 本职业宠物数（修复前恒为术士 5 + 猎人 5 = 10） */
const total = computed(() => groups.value.reduce((sum, group) => sum + group.pets.length, 0));

/** 收集进度分子：只数展示集合内已解锁的宠物（P21-008，避免残留的另一职业解锁 ID 撑大进度） */
const unlockedCount = computed(() => groups.value.reduce(
  (sum, group) => sum + group.pets.filter(pet => isUnlocked(pet.id)).length,
  0,
));

/** 非宠物职业的空态文案 */
const emptyText = '当前职业不拥有宠物';

/** 收集状态 */
function isUnlocked(petId: string): boolean {
  return props.unlockedIds.includes(petId);
}

/** 获取宠物的资源消耗文本（R-1：统一 cost 字段） */
function getCostText(pet: Pet): string {
  return pet.resourceType === 'soul_shard' ? `${pet.cost} 灵魂碎片` : `${pet.cost} 集中值`;
}

/** 关闭弹窗（同时收起选中态，避免重开时残留上一次的预览窗） */
function handleClose(): void {
  selectedPetId.value = null;
  emit('close');
}
</script>

<style lang="less" scoped>
.pet-codex-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: rgba(0, 0, 0, 0.75);
  z-index: @z-item-modal;
  .flex-center();
  animation: fadeIn 0.2s ease;
}

.pet-codex-modal {
  width: 90%;
  max-width: 560px;
  max-height: 82vh;
  background: linear-gradient(135deg, rgba(30, 30, 45, 0.98), rgba(20, 20, 30, 0.98));
  border-radius: @radius-md;
  border: 1px solid rgba(167, 139, 250, 0.25);
  box-shadow: 0 8px 32px @overlay-mid, 0 0 16px rgba(167, 139, 250, 0.1);
  .flex-col();
  overflow: hidden;
}

.pet-codex-header {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
  padding: 12px 16px;
  border-bottom: 1px solid @white-08;
}

.pet-codex-title {
  font-size: @font-base;
  font-weight: @font-weight-bold;
  color: #a78bfa;
}

.pet-codex-progress {
  flex: 1;
  font-size: @font-xs;
  color: @color-mid-gray;
}

.codex-close {
  background: none;
  border: none;
  color: @color-mid-gray;
  cursor: pointer;
  padding: 4px;
  .flex-center();
  transition: color 0.2s ease;

  &:hover {
    color: #fff;
  }
}

.pet-codex-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px;
}

.codex-group {
  margin-bottom: 16px;
}

.codex-group-title {
  font-size: @font-sm;
  font-weight: @font-weight-bold;
  color: #a78bfa;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.codex-pet-card {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: @spacing-md;
  padding: 10px 12px;
  margin-bottom: 8px;
  background: @white-03;
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: @radius-sm;
  cursor: pointer;
  transition: border-color 0.2s ease;

  &.is-selected {
    border-color: rgba(167, 139, 250, 0.5);
  }
}

.codex-pet-preview {
  flex: 1 1 100%;
  min-width: 0;
  overflow: hidden;
  border-radius: @radius-sm;
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.codex-pet-icon {
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  .flex-center();
  color: #a78bfa;
  background: rgba(167, 139, 250, 0.1);
  border-radius: @radius-sm;
}

.codex-pet-info {
  flex: 1;
  min-width: 0;
}

.codex-pet-name {
  font-size: @font-sm;
  font-weight: @font-weight-bold;
  color: #e0e0e0;
  margin-bottom: 2px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.codex-empty {
  padding: 24px 0;
  text-align: center;
  font-size: @font-sm;
  color: @color-mid-gray;
}

.codex-badge {
  font-size: 9px;
  padding: 0 6px;
  border-radius: @radius-xs;
  color: @color-dim-gray;
  background: @overlay-light;
  border: 1px solid rgba(255, 255, 255, 0.1);
  font-weight: @font-weight-normal;

  &.badge-unlocked {
    color: #4ade80;
    background: rgba(74, 222, 128, 0.1);
    border-color: rgba(74, 222, 128, 0.25);
  }
}

.codex-pet-desc {
  font-size: @font-xs;
  color: @color-mid-gray;
  margin-bottom: 4px;
  line-height: 1.4;
}

.codex-pet-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 4px;

  .codex-stat-item {
    font-size: 10px;
    color: @color-dim-gray;
    background: @overlay-light;
    padding: 1px 6px;
    border-radius: @radius-xs;
  }
}

.codex-ai-tag {
  font-size: 10px;
  color: #93c5fd;
  background: rgba(147, 197, 253, 0.1);
  border: 1px solid rgba(147, 197, 253, 0.2);
  padding: 1px 6px;
  border-radius: @radius-xs;
}

.codex-pet-skills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;

  .codex-skill-tag {
    font-size: 10px;
    color: #a78bfa;
    background: rgba(167, 139, 250, 0.1);
    padding: 1px 6px;
    border-radius: @radius-xs;
    border: 1px solid rgba(167, 139, 250, 0.15);
    cursor: help;
  }
}

.codex-pet-cost {
  flex-shrink: 0;
  .flex-center();
}

.codex-cost-badge {
  font-size: @font-xs;
  color: #a78bfa;
  background: rgba(167, 139, 250, 0.1);
  padding: 4px 8px;
  border-radius: @radius-sm;
  border: 1px solid rgba(167, 139, 250, 0.2);
}
</style>
