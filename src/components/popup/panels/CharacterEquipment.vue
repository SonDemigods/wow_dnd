<template>
  <div class="equipment-section">
    <div class="equipment-header">
      <h3>装备</h3>
    </div>

    <div class="equipment-group">
      <div class="group-label"><BaseIcon name="sword-clash" gradient="gold" :size="12" /> 武器</div>
      <div class="equipment-grid weapon-grid">
        <div
          v-for="slot in weaponSlots"
          :key="slot.key"
          :data-equip-slot="slot.key"
          :class="['equip-slot', { equipped: slot.equipment, selected: selectedSlot?.key === slot.key, locked: slot.locked }, slot.equipment ? 'rarity-' + (slot.equipment?.rarity || 'common') : '']"
          @click="selectEquipment(slot)"
        >
          <div v-if="slot.locked" class="slot-lock-overlay" title="被双手武器占用">
            <BaseIcon :name="COMMON_ICONS.padlock" gradient="metal" :size="20" />
            <span class="lock-text">占用</span>
          </div>
          <template v-else-if="slot.equipment">
            <ItemIcon :icon="slot.equipment?.icon" :rarity="slot.equipment?.rarity" fallback="broadsword" size="lg" />
          </template>
          <template v-else>
            <ItemIcon icon="" fallback="broadsword" size="lg" />
          </template>
          <span class="slot-name">{{ slot.name }}</span>
        </div>
      </div>
    </div>

    <div class="equipment-group">
      <div class="group-label"><BaseIcon name="checked-shield" gradient="gold" :size="12" /> 护甲</div>
      <div class="equipment-grid armor-grid">
        <div
          v-for="slot in armorSlots"
          :key="slot.key"
          :data-equip-slot="slot.key"
          :class="['equip-slot', { equipped: slot.equipment, selected: selectedSlot?.key === slot.key }, slot.equipment ? 'rarity-' + (slot.equipment?.rarity || 'common') : '']"
          @click="selectEquipment(slot)"
        >
          <template v-if="slot.equipment">
            <ItemIcon :icon="slot.equipment?.icon" :rarity="slot.equipment?.rarity" fallback="checked-shield" size="lg" />
          </template>
          <template v-else>
            <ItemIcon icon="" fallback="checked-shield" size="lg" />
          </template>
          <span class="slot-name">{{ slot.name }}</span>
        </div>
      </div>
    </div>

    <div v-if="setProgressGroups.length" class="equipment-group">
      <div class="group-label"><BaseIcon name="chest-armor" gradient="gold" :size="12" /> 套装</div>
      <div v-for="group in setProgressGroups" :key="group.setId" class="set-card">
        <div
          v-for="(line, lineIndex) in group.lines"
          :key="`${group.setId}-${lineIndex}`"
          :class="lineIndex === 0 ? 'set-line set-line-title' : 'set-line set-line-detail'"
        >{{ line }}</div>
      </div>
    </div>

    <div v-if="selectedSlot" class="equipment-detail">
      <template v-if="selectedSlot.equipment">
        <div class="detail-header">
          <ItemIcon :icon="selectedSlot.equipment.icon" :rarity="selectedSlot.equipment.rarity" size="xl" />
          <div class="detail-info">
            <h4 :class="selectedSlot.equipment.rarity">{{ selectedSlot.equipment.name }}</h4>
            <span :class="['detail-rarity', selectedSlot.equipment.rarity]">{{ getRarityName(selectedSlot.equipment.rarity) }}</span>
            <!-- C3：装备槽详情必须展示附魔（REQ-018-2） -->
            <span v-if="selectedEnchant" class="detail-enchant">附魔：{{ selectedEnchant.name }}</span>
          </div>
        </div>
        <p class="detail-desc">{{ selectedSlot.equipment.description }}</p>
        <div v-if="selectedSlot.equipment.bonus" class="detail-stats">
          <div v-for="(value, stat) in selectedSlot.equipment.bonus" :key="stat" class="stat-item">
            <span class="stat-name">{{ getStatName(stat as keyof Stats) }}</span>
            <span class="stat-value">+{{ value }}</span>
          </div>
        </div>
        <div v-if="selectedEnchantRows.length" class="detail-stats enchant-stats">
          <div v-for="(row, idx) in selectedEnchantRows" :key="`ench-${idx}`" class="stat-item">
            <span class="stat-name">{{ row.label }}</span>
            <span class="stat-value">{{ row.valueText }}</span>
          </div>
        </div>
        <div v-if="selectedSlot.equipment.levelRequirement" class="detail-requirement">
          需要等级: {{ selectedSlot.equipment.levelRequirement }}
        </div>
        <div class="detail-actions">
          <button class="action-btn unequip" @click="unequipItem(selectedSlot.key)">卸下</button>
        </div>
      </template>
      <EmptyState v-else icon="empty-box" gradient="metal" text="槽位为空" />
    </div>
    <div v-else class="equipment-detail">
      <EmptyState icon="shield" text="点击装备槽位查看详情" />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 装备面板（只读展示 + 卸下 + 跳转背包）
 * @description 展示装备槽位网格与选中装备详情。装备/换装主入口在 InventoryPopup；
 *              此处仅支持查看与卸下，提供"前往背包装备"按钮跳转。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useEquipmentStore } from '@/modules/equipment';
// C3：装备槽详情展示附魔（与背包/商店共用同一文案出口）
import { describeEnchantRows } from '@/modules/enchant';
import { useCharacterStore } from '@/modules/character';
import { eventBus, GameEvents } from '@/modules/bus';
import { useToast } from '@/composables/useToast';
import { errorHandler } from '@/services/ErrorHandler';
import type { EquipmentSlot, EquipmentItem } from '@/modules/equipment';
import type { Stats } from '@/modules/character';
import { getRarityName, getStatName, describeSetProgress } from '@/modules/item/descriptors';
import ItemIcon from '../../common/ItemIcon.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS } from '@/config/icons';
import EmptyState from '../../common/EmptyState.vue';

const equipmentStore = useEquipmentStore();
const characterStore = useCharacterStore();
const toast = useToast();

const pendingAnimCleanup: Array<{ el: HTMLElement; handler: EventListenerOrEventListenerObject }> = [];

interface SlotInfo {
  key: EquipmentSlot;
  name: string;
  equipment: EquipmentItem | null;
  locked: boolean;
}

const weaponSlots = computed<SlotInfo[]>(() => [
  { key: 'weapon1', name: '主手武器', equipment: equipmentStore.equipment.weapon1?.item || null, locked: false },
  { key: 'weapon2', name: '副手武器', equipment: equipmentStore.equipment.weapon2?.item || null, locked: equipmentStore.isSlotLocked('weapon2') }
]);

const armorSlots = computed<SlotInfo[]>(() => [
  { key: 'helm', name: '头部', equipment: equipmentStore.equipment.helm?.item || null, locked: false },
  { key: 'chest', name: '胸部', equipment: equipmentStore.equipment.chest?.item || null, locked: false },
  { key: 'gloves', name: '手套', equipment: equipmentStore.equipment.gloves?.item || null, locked: false },
  { key: 'legs', name: '腿部', equipment: equipmentStore.equipment.legs?.item || null, locked: false },
  { key: 'boots', name: '鞋子', equipment: equipmentStore.equipment.boots?.item || null, locked: false }
]);

// P15-990 修复：原 selectedSlot 直接存 SlotInfo 快照，装备段在父弹窗内为 v-show 常驻，
// 他处（InventoryPopup）换装后 equipmentStore 已更新，但快照仍指向旧装备 →
// 详情展示旧数据，而"卸下"却作用于当前槽位装备，二者错位。改为只存槽位 key，
// 详情用 computed 按 key 从最新的 weaponSlots/armorSlots 派生，始终与当前装备一致。
const selectedSlotKey = ref<EquipmentSlot | null>(null);
const selectedSlot = computed<SlotInfo | null>(() => {
  const key = selectedSlotKey.value;
  if (!key) return null;
  return [...weaponSlots.value, ...armorSlots.value].find(s => s.key === key) ?? null;
});

/** C3：选中槽位的附魔快照与展示行 */
const selectedEnchant = computed(() => {
  const key = selectedSlotKey.value;
  return key ? equipmentStore.equipment[key]?.instance?.enchant ?? null : null;
});
const selectedEnchantRows = computed(() => describeEnchantRows(selectedEnchant.value));

/**
 * P21-037：套装进度展示行（`item/descriptors.describeSetProgress` 是本面板的唯一文本出口）
 *
 * `equipmentStore.activeSetBonuses` 早已是结算侧的唯一套装真源（战斗侧 `useSetBonusHooks`
 * 与装备侧 `useSetBonus` 都读它），但展示层从未接入，导致「穿满 2 件吃到力量 +5，
 * 面板上却一个字都不提」。此处接线同时把 `describeSetProgress` 从死 API 变为生产调用。
 *
 * 名称解析域 = 当前在穿的 7 件装备：`partsStatus.itemId` 经 P21-037 修正后只在
 * 「该槽位穿的确实是本套装部件」时非 null，因此该槽位的装备名一定能在这里解析到；
 * 解析域之外的 id 返回 undefined，部件行退化为只展示槽位名。
 */
function resolveEquippedItemName(itemId: string): string | undefined {
  return [...weaponSlots.value, ...armorSlots.value]
    .find(slot => slot.equipment?.id === itemId)?.equipment?.name;
}

const setProgressGroups = computed(() =>
  equipmentStore.activeSetBonuses.map(progress => ({
    setId: progress.setId,
    lines: describeSetProgress(progress, resolveEquippedItemName),
  }))
);

function selectEquipment(slot: SlotInfo) {
  if (slot.locked) {
    toast.show({ message: '该槽位被双手武器占用，无法操作', type: 'warning', icon: '🔒' });
    return;
  }
  selectedSlotKey.value = slot.key;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'equip_slot' });
}

// P15-990 修复：卸下 await 期间连点会重复结算（对齐 InventoryPopup equipInFlight 同款防抖），
// 入口判 busy 即 return，finally 复位
let unequipInFlight = false;

async function unequipItem(slotKey: string) {
  if (unequipInFlight) return;
  unequipInFlight = true;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'unequip_btn' });
  try {
    const result = await equipmentStore.unequipItem(slotKey as EquipmentSlot);
    if (result) {
      const slotElRaw = document.querySelector(`[data-equip-slot="${slotKey}"]`);
      if (slotElRaw instanceof HTMLElement) {
        slotElRaw.classList.add('equip-anim-empty');
        const handler = () => slotElRaw.classList.remove('equip-anim-empty');
        pendingAnimCleanup.push({ el: slotElRaw, handler });
        slotElRaw.addEventListener('animationend', handler, { once: true });
      }
      selectedSlotKey.value = null;
    }
  } catch (e) {
    toast.show({ message: e instanceof Error ? e.message : '卸下装备失败', type: 'danger', duration: 3000 });
  } finally {
    unequipInFlight = false;
  }
}

onMounted(async () => {
  try {
    if (characterStore.currentCharacterId) {
      await equipmentStore.initialize(characterStore.currentCharacterId);
    }
  } catch (e) {
    console.error('[CharacterEquipment] onMounted 失败:', e);
    errorHandler.report(e);
  }
});

onUnmounted(() => {
  pendingAnimCleanup.forEach(({ el, handler }) => el.removeEventListener('animationend', handler));
  pendingAnimCleanup.length = 0;
});
</script>

<style lang="less" scoped>
.equipment-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: @spacing-lg;
}

.equipment-header h3 {
  font-size: @font-md;
  color: @accent-color;
  margin: 0;
  font-weight: @font-weight-bold;
}

.equipment-group {
  margin-bottom: @spacing-xl;
}

.group-label {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  font-size: @font-sm;
  color: @text-secondary;
  font-weight: @font-weight-bold;
  margin-bottom: @spacing-sm;
  padding-left: @spacing-xs;
}

.equipment-grid {
  display: grid;
  gap: @spacing-md;
  margin-bottom: 0;
}

.weapon-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.armor-grid {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}

.equip-slot {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: @spacing-xs;
  padding: @spacing-sm @spacing-xs;
  background: @white-05;
  border-radius: @radius-lg;
  cursor: pointer;
  transition: all @transition-normal;
  min-height: 72px;
  min-width: 0;
  overflow: hidden;
}

.slot-name {
  font-size: @font-2xs;
  color: @text-secondary;
  font-weight: @font-weight-bold;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.equip-slot:hover .slot-name { color: @text-primary; }
.equip-slot.selected .slot-name { color: @accent-color; }

.equip-slot.equip-anim-empty { animation: equip-slot-empty 0.6s ease; }
.equip-slot:hover { background: @white-10; }
.equip-slot.selected { background: @gold-bg-strong; }
.equip-slot.equipped { background: @white-08; }
.equip-slot.equipped.selected { background: @gold-bg-strong; }

.equip-slot.locked {
  background: @overlay-deep;
  border: 1px dashed @color-dim-gray;
  cursor: not-allowed;
  opacity: 0.6;
  position: relative;
}

.equip-slot.locked:hover { background: @overlay-deep; transform: none; }

.slot-lock-overlay {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: @spacing-2xs;
  color: @color-dim-gray;
}

.slot-lock-overlay .lock-text { font-size: @font-2xs; color: @text-secondary; font-weight: @font-weight-bold; }

.set-card {
  background: @overlay-light;
  border: @border-sm;
  border-radius: @radius-lg;
  padding: @spacing-md @spacing-lg;

  & + .set-card { margin-top: @spacing-md; }
}

/* describeSetProgress 用行首两个空格表达部件行/奖励行的层级，需保留空白 */
.set-line { white-space: pre-wrap; }

.set-line-title {
  color: @accent-color;
  font-size: @font-base;
  font-weight: @font-weight-bold;
  margin-bottom: @spacing-xs;
}

.set-line-detail {
  color: @text-secondary;
  font-size: @font-sm;
}

.equipment-detail {
  background: @overlay-light;
  border: @border-sm;
  border-radius: @radius-lg;
  padding: 14px;
}

.detail-header {
  display: flex;
  gap: @spacing-xl;
  align-items: center;
  margin-bottom: @spacing-lg;
}

.detail-info { flex: 1; }
.detail-info h4 { font-size: @font-lg; font-weight: @font-weight-bold; margin: 0 0 @spacing-xs 0; }
.detail-info h4.common { color: @popup-text-color; }
.detail-info h4.uncommon { color: #1eff00; }
.detail-info h4.rare { color: #0070dd; }
.detail-info h4.epic { color: #a335ee; }
.detail-info h4.legendary { color: #ff8000; }

.detail-rarity { font-size: @font-sm; }
.detail-rarity.common { color: #9d9d9d; }
.detail-rarity.uncommon { color: #1eff00; }
.detail-rarity.rare { color: #0070dd; }
.detail-rarity.epic { color: #a335ee; }
.detail-rarity.legendary { color: #ff8000; }
/* C3：附魔展示（槽位详情） */
.detail-enchant { font-size: @font-sm; color: #d7a6e8; }
.enchant-stats { margin-top: @spacing-xs; }
.enchant-stats .stat-value { color: #d7a6e8; }

.detail-desc { color: #aaa; font-size: @font-base; margin: @spacing-md 0; }

.detail-stats { display: flex; flex-direction: column; gap: @spacing-xs; margin-bottom: @spacing-lg; }

.stat-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: @spacing-xs @spacing-md;
  background: @green-bg;
  border-radius: @radius-sm;
}

.stat-name { color: @text-secondary; font-size: @font-base; }
.stat-value { color: @heal-hp; font-size: @font-base; font-weight: @font-weight-bold; }

.detail-requirement {
  color: @accent-color;
  font-size: @font-sm;
  margin-bottom: @spacing-lg;
  padding: @spacing-xs @spacing-md;
  background: @gold-bg;
  border-radius: @radius-sm;
  display: inline-block;
}

.detail-actions { display: flex; gap: @spacing-md; margin-top: @spacing-lg; }

.action-btn {
  .action-btn-base();
  padding: @spacing-md @spacing-3xl;
  border: none;
  border-radius: @radius-sm;
  font-size: @font-base;
  transition: all @transition-quick;

  &:hover:not(:disabled) {
    transform: translateY(-1px);
  }
}

.unequip { background: linear-gradient(135deg, #ff9800, #f57c00); color: @popup-text-color; }
</style>