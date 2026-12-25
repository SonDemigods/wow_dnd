<template>
  <BasePopup :visible="visible" title="背包" @close="$emit('close')">
    <template #header-extra>
      <div class="header-info">
        <div class="gold-display">
          <BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="16" /> {{ gold }}
        </div>
        <div class="inventory-count">
          {{ inventoryItems.length }} / {{ maxSlots }}
        </div>
      </div>
    </template>

    <template #default>
      <div class="inventory-content">
        <div class="category-tabs">
          <button
            v-for="cat in categories"
            :key="cat.id"
            :class="['tab-btn', { active: selectedCategory === cat.id }]"
            @click="selectCategory(cat.id)"
          >
            {{ cat.name }}
          </button>
        </div>

        <div ref="gridContainerRef" class="inventory-grid">
          <RecycleScroller
            :items="gridData"
            :item-size="itemSize"
            :grid-items="gridItems"
            :item-secondary-size="itemSize"
            key-field="id"
            class="inventory-scroller"
          >
            <template #default="{ item }">
              <div
                v-if="item.type === 'item'"
                :data-item-id="item.entry.item.itemId"
                :class="[
                  'item-slot',
                  item.entry.info?.rarity,
                  {
                    equipped: isEquipped(item.entry.item.itemId),
                    selected: selectedEntry?.item === item.entry.item
                  }
                ]"
                @click="selectItem(item.entry)"
              >
                <ItemIcon
                  :icon="item.entry.info?.icon"
                  :rarity="item.entry.info?.rarity"
                  size="sm"
                />
                <span v-if="item.entry.item.count > 1" class="item-count">{{
                  item.entry.item.count
                }}</span>
              </div>
              <div v-else class="item-slot empty"></div>
            </template>
          </RecycleScroller>
        </div>

        <div class="item-detail">
          <template v-if="selectedEntry">
            <div class="detail-header">
              <h3 :class="selectedEntry.info?.rarity">
                {{ selectedEntry.info?.name }}
              </h3>
              <span class="quality-badge">{{
                getRarityName(selectedEntry.info?.rarity || 'common')
              }}</span>
            </div>
            <p class="detail-desc">{{ selectedEntry.info?.description }}</p>
            <div class="detail-info">
              <span>类型: {{ selectedEntry.info ? getItemDisplayName(selectedEntry.info) : '未知' }}</span>
              <span>数量: {{ selectedEntry.item.count }}</span>
              <span v-if="selectedEntry.info?.levelRequirement"
                >等级: {{ selectedEntry.info.levelRequirement }}</span
              >
            </div>
            <div v-if="selectedBonus.length" class="bonus-info">
              <div
                v-for="item in selectedBonus"
                :key="item.stat"
                class="bonus-item"
              >
                <span class="bonus-name">{{ getStatName(item.stat) }}</span>
                <span class="bonus-value">{{ item.value > 0 ? '+' : '' }}{{ item.value }}</span>
              </div>
            </div>
            <div v-if="selectedEnchantRows.length" class="enchant-info">
              <div class="enchant-title">
                附魔：{{ selectedEntry.item.enchant?.name }}
              </div>
              <div
                v-for="(row, idx) in selectedEnchantRows"
                :key="`ench-${idx}`"
                class="enchant-item"
              >
                <span class="enchant-name">{{ row.label }}</span>
                <span class="enchant-value">{{ row.valueText }}</span>
              </div>
            </div>
            <div v-if="selectedEffects.length" class="effect-list">
              <div v-for="(eff, i) in selectedEffects" :key="i" class="effect-info">
                <EffectTag :type="eff.type" />
                <span class="effect-value">{{ describeEffect(eff) }}</span>
              </div>
            </div>
            <div class="detail-actions">
              <button
                v-if="selectedEntry.info?.kind === 'consumable'"
                class="action-btn use"
                @click="useItem(selectedEntry.item.itemId)"
              >
                使用
              </button>
              <button
                v-if="selectedEntry.info?.kind === 'equipment'"
                class="action-btn equip"
                @click="equipItem(selectedEntry.item.itemId)"
              >
                {{ isEquipped(selectedEntry.item.itemId) ? '卸下' : '装备' }}
              </button>
              <button
                v-if="canDeconstructSelected"
                class="action-btn deconstruct"
                @click="openDeconstruct"
              >
                分解
              </button>
              <!-- P15-301 修复：任务物品不提供丢弃入口，仅提示不可丢弃 -->
              <button
                v-if="selectedEntry.info?.kind !== 'quest'"
                class="action-btn drop"
                @click="dropItem(selectedEntry.item.itemId)"
              >
                丢弃
              </button>
              <span v-else class="quest-drop-tip">任务物品不可丢弃</span>
            </div>
          </template>
          <EmptyState v-else icon="backpack" text="点击物品查看详情" />
        </div>
      </div>
    </template>

    <template #footer>
      <button class="popup-footer-btn organize" @click="doOrganize">
        整理背包
      </button>
    </template>
  </BasePopup>

  <ConfirmPopup
    :visible="showDropConfirm"
    title="丢弃物品"
    :message="`确定要丢弃 ${selectedEntry?.info?.name || '此物品'} 吗？`"
    type="danger"
    @confirm="confirmDrop"
    @cancel="cancelDrop"
  />

  <!-- 装备槽位选择弹窗 -->
  <BasePopup
    :visible="showSlotSelect"
    title="选择装备位置"
    max-width="360px"
    @close="cancelSlotSelect"
  >
    <div class="slot-select-content">
      <p class="slot-select-hint">
        为 {{ pendingEquipItem?.name }} 选择装备位置：
      </p>
      <div class="slot-options">
        <button
          v-for="slot in availableSlots"
          :key="slot"
          class="slot-option-btn"
          @click="selectEquipSlot(slot)"
        >
          <span class="slot-icon"
            ><BaseIcon :name="getSlotIcon(slot)" gradient="metal" :size="18"
          /></span>
          <span class="slot-name">{{ SLOT_CONFIG[slot].name }}</span>
        </button>
      </div>
    </div>
  </BasePopup>

  <!-- C3 分解二次确认：必须先展示产物清单，玩家确认后才创建快照并移除装备 -->
  <BasePopup
    :visible="showDeconstruct"
    title="分解装备"
    max-width="380px"
    @close="cancelDeconstruct"
  >
    <div class="deconstruct-content">
      <p class="deconstruct-hint">
        分解「{{ selectedEntry?.info?.name }}」后装备将消失，获得：
      </p>
      <ul class="deconstruct-yields">
        <li v-for="entry in deconstructPreview" :key="entry.itemId">
          {{ entry.name }} ×{{ entry.count }}
        </li>
      </ul>
      <p v-if="selectedEntry?.item.enchant" class="deconstruct-warning">
        该装备上的附魔「{{ selectedEntry.item.enchant.name }}」会一并消失。
      </p>
      <div class="deconstruct-actions">
        <button class="action-btn cancel" :disabled="deconstructBusy" @click="cancelDeconstruct">
          取消
        </button>
        <button class="action-btn confirm" :disabled="deconstructBusy" @click="confirmDeconstruct">
          {{ deconstructBusy ? '分解中…' : '确认分解' }}
        </button>
      </div>
    </div>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 背包弹窗组件
 * @description 展示角色背包物品网格，支持按分类筛选、整理堆叠、使用消耗品、装备武器/护甲到槽位及丢弃物品操作
 */

import { ref, computed, onMounted, onUnmounted } from 'vue';
import { RecycleScroller } from 'vue-virtual-scroller';
import BasePopup from '../common/BasePopup.vue';
import ConfirmPopup from '../common/ConfirmPopup.vue';
import ItemIcon from '../common/ItemIcon.vue';
import EffectTag from '../common/EffectTag.vue';
import EmptyState from '@/components/common/EmptyState.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS } from '@/config/icons';
import { useInventoryStore } from '@/modules/inventory';
// P7-032 修复：缓存 store 引用，避免 computed 内重复 useInventoryStore() 调用
const inventoryStore = useInventoryStore();
const enchantStore = useEnchantStore();
import { useCharacterStore } from '@/modules/character';
import { useEquipmentStore } from '@/modules/equipment';
// C3：分解入口 + 附魔展示（三处共用 descriptors 单一出口）
import { useEnchantStore, describeEnchantRows, generateInstanceId } from '@/modules/enchant';
import { eventBus, GameEvents } from '@/modules/bus';
import { useToast } from '@/composables/useToast';
import { errorHandler } from '@/services/ErrorHandler';
import { useResponsiveGrid } from '@/composables/useResponsiveGrid';
import type {
  InventoryItem,
  Item,
  ItemEffect
} from '@/modules/inventory';
import type { Stats } from '@/modules/character';
import { SLOT_CONFIG, type EquipmentSlot, type EquipmentItem } from '@/modules/equipment';
import { getRarityName, describeEffect, getStatName } from '@/modules/item/descriptors';
import {
  getItemDisplayName,
  getItemCategory,
  CATEGORY_ORDER,
  CATEGORY_NAMES,
  type ItemCategory
} from '@/modules/item/typeRegistry';

interface ItemEntry {
  item: InventoryItem;
  info: Item | null;
}

// P3.1：槽位中文名直接复用 SLOT_CONFIG，避免重复维护 7 槽映射
// SLOT_CONFIG 定义于 slotRegistry.ts，包含 name/icon/group 三元数据

// P2 BIZ-9 修复：跟踪待清理的 animationend 监听器，弹窗卸载时主动移除
// 避免 { once: true } 在动画未触发时残留（如弹窗快速关闭）
const pendingAnimCleanup: Array<{ el: HTMLElement; handler: EventListenerOrEventListenerObject }> = [];

/** 注册一次性 animationend 监听器并加入清理队列 */
function registerAnimCleanup(el: HTMLElement, handler: () => void): void {
  // P15-991 修复：{ once:true } 只摘除 DOM 监听，不会从 pendingAnimCleanup 出队，
  // 长时间会话里每次装备/卸下动画都会残留一条条目使队列线性增长。
  // 用包装 handler：动画结束触发后除执行原逻辑外，把自己从清理队列移除。
  const wrapped = (): void => {
    handler();
    const idx = pendingAnimCleanup.findIndex((entry) => entry.handler === wrapped);
    if (idx !== -1) pendingAnimCleanup.splice(idx, 1);
  };
  pendingAnimCleanup.push({ el, handler: wrapped });
  el.addEventListener('animationend', wrapped, { once: true });
}

defineProps<{
  visible: boolean;
}>();

defineEmits<{
  (e: 'close'): void;
}>();

const characterStore = useCharacterStore();
const equipmentStore = useEquipmentStore();
const toast = useToast();
const gold = computed(() => characterStore.gold);

const selectedCategory = ref<'all' | ItemCategory>('all');
const selectedEntry = ref<ItemEntry | null>(null);

// 丢弃确认弹窗状态
const showDropConfirm = ref(false);
const pendingDropItemId = ref<string | null>(null);
// P15-980 修复：确认丢弃 in-flight 标志（非响应式，仅用于同步防重入）
let dropConfirmInFlight = false;

// 装备槽位选择弹窗状态
const showSlotSelect = ref(false);
const availableSlots = ref<EquipmentSlot[]>([]);
const pendingEquipItem = ref<EquipmentItem | null>(null);
// P15-983 修复：装备 in-flight 标志（非响应式，仅用于同步防重入，
// 与 P15-980 dropConfirmInFlight 同款姿势，拦截单槽直装路径的连点双扣）
let equipInFlight = false;

/** 直接从 Store 读取的响应式背包物品列表 */
const inventoryItems = computed(() => inventoryStore.inventory);

/** 已装备物品ID集合，直接从装备 Store 响应式数据派生 */
const equippedItemIds = computed(() => {
  const ids = new Set<string>();
  Object.values(equipmentStore.equipment).forEach((e) => {
    if (e) ids.add(e.item.id);
  });
  return ids;
});
const maxSlots = 50;

/** 虚拟网格容器 ref，供 useResponsiveGrid 测量宽度计算列数 */
const gridContainerRef = ref<HTMLElement | null>(null);
const { gridItems, itemSize } = useResponsiveGrid(gridContainerRef, 48, 6);

// P3.3：分类标签从 typeRegistry 的 CATEGORY_ORDER 派生（消耗品/装备/材料/其他），
// 替代旧版平铺 9 个 ItemType 的认知负担（plan.md U5）
const categories = [
  { id: 'all' as const, name: '全部' },
  ...CATEGORY_ORDER.map(cat => ({ id: cat, name: CATEGORY_NAMES[cat] }))
];

/** 使用物品时的 toast 文案（委托 describeEffect 统一效果描述） */
function getEffectToast(info: Item): string {
  // P3.3：消耗品用 effects[] 表达多效果，非消耗品无使用效果
  if (info.kind === 'consumable' && info.effects.length > 0) {
    return info.effects.map(describeEffect).join('，');
  }
  return `使用了 ${info.name}`;
}

function isEquipped(itemId: string): boolean {
  if (!equippedItemIds.value.has(itemId)) return false;
  // 如果背包中仍有该物品的副本，说明存在未被装备的实例，不应显示为"已装备"
  // （所有副本都已装备时，物品不会出现在背包网格中，equipped 样式不会误显示）
  const stillInInventory = inventoryItems.value.some(
    (i) => i.itemId === itemId
  );
  return !stillInInventory;
}

/** 根据槽位返回对应的图标名称（P3.1：复用 SLOT_CONFIG，替代旧版 startsWith 硬编码） */
function getSlotIcon(slot: EquipmentSlot): string {
  return SLOT_CONFIG[slot].icon;
}

const filteredItems = computed(() => {
  if (selectedCategory.value === 'all') return inventoryItems.value;
  // P3.3：用 getItemCategory（基于 kind+subtype）替代旧 info?.type 比较
  return inventoryItems.value.filter((item) => {
    const info = inventoryStore.getItemInfo(item.itemId);
    return info !== null && getItemCategory(info) === selectedCategory.value;
  });
});

const displayItems = computed<ItemEntry[]>(() => {
  return filteredItems.value.map((item) => ({
    item,
    info: inventoryStore.getItemInfo(item.itemId)
  }));
});

/**
 * 选中装备的属性加成列表（仅装备类物品有 bonus）
 * P3.3：bonus 下沉为 EquipmentItem 专有字段，需 kind 收窄后访问。
 * 按固定属性顺序输出非零项，支持负值显示。
 */
const selectedBonus = computed<Array<{ stat: keyof Stats; value: number }>>(() => {
  const info = selectedEntry.value?.info;
  if (!info || info.kind !== 'equipment') return [];
  return (Object.keys(info.bonus) as (keyof Stats)[])
    .filter(stat => {
      const v = info.bonus[stat];
      return v !== undefined && v !== 0;
    })
    .map(stat => ({ stat, value: info.bonus[stat] as number }));
});

/**
 * 选中物品的使用效果列表
 * P3.3：消耗品 effects 为必填数组，装备 effects 为可选（被动效果），其余类别无效果。
 */
const selectedEffects = computed<ItemEffect[]>(() => {
  const info = selectedEntry.value?.info;
  if (!info) return [];
  if (info.kind === 'consumable') return info.effects;
  if (info.kind === 'equipment') return info.effects ?? [];
  return [];
});

/** 选中条目在背包中的槽位（C3：附魔/分解都按槽位，itemId 不唯一） */
const selectedIndex = computed(() => {
  const entry = selectedEntry.value?.item;
  if (!entry) return -1;
  return inventoryStore.inventory.indexOf(entry);
});

/** 选中装备的附魔词条行（REQ-018-3：与其它两处共用 describeEnchantRows） */
const selectedEnchantRows = computed(() => describeEnchantRows(selectedEntry.value?.item.enchant));

/** 是否显示分解入口：装备声明 deconstructable 且未被穿戴 */
const canDeconstructSelected = computed(() => {
  const info = selectedEntry.value?.info;
  if (!info || info.kind !== 'equipment') return false;
  if (!info.capabilities.includes('deconstructable')) return false;
  if (selectedIndex.value < 0) return false;
  return !enchantStore.isEquipped(selectedEntry.value!.item);
});

/** 分解确认弹窗状态 */
const showDeconstruct = ref(false);
const deconstructPreview = ref<Array<{ itemId: string; count: number; name: string }>>([]);
const deconstructBusy = ref(false);

function openDeconstruct(): void {
  if (selectedIndex.value < 0) return;
  const preview = enchantStore.previewDeconstructAt(selectedIndex.value);
  deconstructPreview.value = (preview?.yields ?? []).map(entry => ({
    ...entry,
    name: inventoryStore.getItemInfo(entry.itemId)?.name ?? entry.itemId,
  }));
  showDeconstruct.value = true;
}

function cancelDeconstruct(): void {
  if (deconstructBusy.value) return;
  showDeconstruct.value = false;
  deconstructPreview.value = [];
}

async function confirmDeconstruct(): Promise<void> {
  if (deconstructBusy.value || selectedIndex.value < 0) return;
  deconstructBusy.value = true;
  try {
    const result = await enchantStore.deconstructByIndex(selectedIndex.value);
    if (result.ok) {
      toast.show({
        message: `分解成功，获得 ${result.yields.length} 种材料`,
        type: 'success',
      });
      await loadInventory();
      selectedEntry.value = null;
      showDeconstruct.value = false;
    } else {
      toast.show({ message: result.message, type: 'warning' });
    }
  } catch (e) {
    errorHandler.report(e);
    toast.show({ message: '分解失败，请重试', type: 'danger' });
  } finally {
    deconstructBusy.value = false;
    deconstructPreview.value = [];
  }
}

const emptySlots = computed(() => {
  return Math.max(0, maxSlots - filteredItems.value.length);
});

/** RecycleScroller 渲染数据：合并物品槽位与空槽位，每个条目带唯一 id 供 keyField 使用 */
const gridData = computed(() => {
  const items = displayItems.value.map((entry, idx) => ({
    id: `item-${entry.item.itemId}-${idx}`,
    type: 'item' as const,
    entry,
  }));
  const empties = Array.from({ length: emptySlots.value }, (_, i) => ({
    id: `empty-${i}`,
    type: 'empty' as const,
  }));
  return [...items, ...empties];
});

function selectCategory(catId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_category' });
  selectedCategory.value = catId as 'all' | ItemCategory;
  // P12-022 修复：切换分类时清除已选中物品详情，避免操作不可见物品
  selectedEntry.value = null;
}

/**
 * 整理背包：自动堆叠相同物品并按品质、分类排序
 */
async function doOrganize() {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_organize' });
  // P13-016 修复：补 try/catch（对齐 loadInventory 的 P8-029 口径）。
  // organizeInventory 内部的 Dexie 写库失败原样抛出 → 异步事件处理器里成为
  // 未处理拒绝，用户看不到任何反馈且背包顺序可能与落盘结果不一致
  try {
    // P11-601 修复：await organizeInventory 完成后再 loadInventory，避免竞态条件
    await inventoryStore.organizeInventory();
    await loadInventory();
    selectedEntry.value = null;
    toast.show({ message: '背包已整理', type: 'success', icon: '📋' });
  } catch (e) {
    console.error('[InventoryPopup] 整理背包失败:', e);
    errorHandler.report(e);
    toast.show({ message: '整理背包失败，请重试', type: 'danger' });
  }
}

function selectItem(entry: ItemEntry) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_select_item' });
  selectedEntry.value = entry;
}

/**
 * 查找物品索引，优先使用选中的那一组
 * 当背包中存在多组相同 itemId 的物品时，优先返回当前选中的位置
 */
function findSelectedOrFirstIndex(itemId: string): number {
  // 优先查找当前选中物品的位置
  if (selectedEntry.value && selectedEntry.value.item.itemId === itemId) {
    const idx = inventoryItems.value.findIndex(
      (i) =>
        i.itemId === itemId &&
        selectedEntry.value &&
        i === selectedEntry.value.item
    );
    if (idx >= 0) return idx;
  }
  return inventoryItems.value.findIndex((i) => i.itemId === itemId);
}

async function useItem(itemId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_use_item' });
  // 优先使用选中的那一组
  const index = findSelectedOrFirstIndex(itemId);
  if (index === -1) return;

  const info = inventoryStore.getItemInfo(itemId);
  // P3.3：consumable 下沉为判别字面量，用 kind 收窄替代旧 info.consumable 布尔
  if (!info || info.kind !== 'consumable') return;

  // P16-004 修复：伤害型效果只在战斗中由战斗侧结算，背包是非战斗入口。
  // 原此处理念上依赖 store 放行伤害型效果（P15-001），导致战斗外使用攻击卷轴
  // 会扣除物品却不产生任何伤害、还提示使用成功。现明确拒绝并给出可用场景提示。
  const hasDamageEffect = info.effects.some(
    (e) => e.type === 'physical_damage' || e.type === 'magic_damage'
  );
  if (hasDamageEffect) {
    toast.show({ message: `${info.name} 需在战斗中施放`, type: 'warning' });
    return;
  }

  // P14-908 修复：await 前捕获被使用堆叠的稳定标识（槽位索引 + 使用前数量），
  // 重载数组对象全部重建后据此重新定位，避免多组同 ID 堆叠时与点击项错位
  const usedCount = inventoryItems.value[index].count;

  // 使用物品（内部处理HP/MP恢复和堆叠数量递减）
  // P13-016 修复：useItemByIndex 内部会写库（背包落盘 + 角色 HP/MP 变更落盘），
  // 失败原样抛出在事件处理器中成为未处理拒绝，用户只看到点了没反应。
  // 此处兜住并给出与失败分支一致的提示（下方 loadInventory 自带 P8-029 兜底）
  let success: boolean;
  try {
    success = await inventoryStore.useItemByIndex(index);
  } catch (e) {
    console.error('[InventoryPopup] 使用物品失败:', e);
    errorHandler.report(e);
    toast.show({ message: '物品使用失败，请重试', type: 'danger' });
    return;
  }
  if (!success) {
    // P15-981 修复：失败静默 return 用户无感知，补充 toast 提示
    // （含连点时 store 层互斥保护拒绝重入的场景）
    toast.show({ message: '物品使用失败，请重试', type: 'warning' });
    return;
  }

  // 物品使用弹跳动画
  // P3 TS-13 修复：使用 instanceof 守卫收窄 HTMLElement 类型，替代 as 断言
  const slotElRaw = document.querySelector(`[data-item-id="${itemId}"]`);
  if (slotElRaw instanceof HTMLElement) {
    slotElRaw.style.animation = 'item-bounce 0.4s ease';
    // P2 BIZ-9 修复：使用 registerAnimCleanup 跟踪监听器，弹窗卸载时主动清理
    registerAnimCleanup(slotElRaw, () => {
      slotElRaw.style.animation = '';
    });
  }

  toast.show({ message: getEffectToast(info), type: 'success', icon: '💊' });

  await loadInventory();
  // P10-028 修复：基于使用后的新数量判断是否清除选中，而非使用前旧的 invItem.count
  // P14-908 修复：按 await 前捕获的 index 重新定位被使用的堆叠（原 find 返回第一个同 ID 堆叠，
  // 多组堆叠时错位：被清空的堆叠移除后选中态不会清除，或误保留其他堆叠的选中详情）
  const updatedItem = inventoryItems.value[index];
  const stackConsumed =
    usedCount <= 1 || !updatedItem || updatedItem.itemId !== itemId || updatedItem.count <= 0;
  if (stackConsumed) {
    selectedEntry.value = null;
  } else if (selectedEntry.value && selectedEntry.value.item !== updatedItem) {
    // 重新定位成功后同步选中项引用，保持详情数量与高亮和实际操作堆叠一致
    selectedEntry.value = { item: updatedItem, info: selectedEntry.value.info };
  }
}

function equipItem(itemId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_equip_item' });
  // 获取装备模板
  const equipTemplate = equipmentStore.getEquipmentTemplate(itemId);
  if (!equipTemplate) {
    toast.show({ message: '无法找到该装备的配置数据', type: 'warning' });
    return;
  }

  // 获取该装备可用的槽位
  const slots = equipTemplate.slots;
  if (!slots || slots.length === 0) {
    toast.show({ message: '该装备没有可用的槽位', type: 'warning' });
    return;
  }

  // P3.2：过滤掉被双手武器锁定的槽位（weapon1 双手时 weapon2 不可选）
  const usableSlots = slots.filter(slot => !equipmentStore.isSlotLocked(slot));
  if (usableSlots.length === 0) {
    // 旧文案把"槽位全不可用"一律写成"副手槽被双手武器占用"：只有副手槽的盾牌恰好成立，
    // 多槽装备则会把"没有可用槽位"误报成副手问题。改为按实际被锁槽位给话，并点名装备。
    const lockedSlots = slots.filter(slot => equipmentStore.isSlotLocked(slot));
    toast.show({
      message: lockedSlots.length === slots.length
        ? `${lockedSlots.map(slot => SLOT_CONFIG[slot].name).join('、')}槽被双手武器占用，请先卸下双手武器再装备「${equipTemplate.name}」`
        : `「${equipTemplate.name}」所需的槽位当前不可用`,
      type: 'warning',
    });
    return;
  }

  // 如果只有一个可用槽位，直接装备
  if (usableSlots.length === 1) {
    doEquip(equipTemplate, usableSlots[0]);
    return;
  }

  // 多个可用槽位时，弹出选择框
  pendingEquipItem.value = equipTemplate;
  availableSlots.value = usableSlots;
  showSlotSelect.value = true;
}

async function doEquip(item: EquipmentItem, slot: EquipmentSlot) {
  // P15-983 修复：单可用槽位直装路径不经过槽位选择遮罩，连点两次"装备"按钮时
  // equipmentStore.equipItem 同步扣 1 件后第二次仍会成功 → 多消耗一件装备。
  // 与 useItem（store 层互斥 + P15-981 toast）对齐，在弹窗层做同步防重入：
  // 入口判 busy 即 return，finally 复位；selectEquipSlot 亦经此收口，无需重复守卫
  if (equipInFlight) return;
  equipInFlight = true;
  // P11-602 修复：用 try/finally 确保弹窗状态始终被清理
  try {
    // C3：按背包槽位取件，并把实例 + 附魔快照一起带进装备槽
    const entry = selectedEntry.value?.item.itemId === item.id
      ? selectedEntry.value.item
      : inventoryStore.inventory.find(e => e.itemId === item.id);
    const index = entry ? inventoryStore.inventory.indexOf(entry) : -1;
    const instance = entry
      ? { instanceId: entry.instanceId ?? generateInstanceId(), enchant: entry.enchant ?? null }
      : undefined;
    const result = await equipmentStore.equipItem(slot, item, {
      index: index >= 0 ? index : undefined,
      instance,
    });
    if (result.success) {
      // 装备槽填充动画（如果角色面板打开）
      // P3 TS-13 修复：使用 instanceof 守卫收窄 HTMLElement 类型，替代 as 断言
      const slotElRaw = document.querySelector(`[data-equip-slot="${slot}"]`);
      if (slotElRaw instanceof HTMLElement) {
        slotElRaw.classList.add('equip-anim-fill');
        // P2 BIZ-9 修复：使用 registerAnimCleanup 跟踪监听器，弹窗卸载时主动清理
        registerAnimCleanup(slotElRaw, () => {
          slotElRaw.classList.remove('equip-anim-fill');
        });
      }
      toast.show({
        message: `已装备 ${item.name} 到 ${SLOT_CONFIG[slot].name}`,
        type: 'success',
        icon: '🛡️'
      });
      await loadInventory();
      selectedEntry.value = null;
    } else {
      // P21-036：直显 Store 回传的具体原因（槽位 / 双手锁定 / 等级 / 职业 / 回滚…），
      // 不再用一句猜测式文案把四条门禁混成「可能等级不足或槽位不匹配」
      toast.show({
        message: result.reason,
        type: 'warning'
      });
    }
  } catch (e) {
    // P13-016 修复：补 catch。equipItem 涉及背包扣除 + 落库，异常原样抛出会成为
    // 未处理拒绝；此时槽位选择遮罩与 in-flight 标志仍由下方 finally 复位
    console.error('[InventoryPopup] 装备失败:', e);
    errorHandler.report(e);
    toast.show({ message: '装备失败，请重试', type: 'danger' });
  } finally {
    showSlotSelect.value = false;
    pendingEquipItem.value = null;
    // P15-983 修复：无论成败均复位装备 in-flight 标志
    equipInFlight = false;
  }
}

function selectEquipSlot(slot: EquipmentSlot) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_equip_slot' });
  if (pendingEquipItem.value) {
    doEquip(pendingEquipItem.value, slot);
  }
}

function cancelSlotSelect() {
  showSlotSelect.value = false;
  pendingEquipItem.value = null;
  availableSlots.value = [];
}

function dropItem(itemId: string) {
  // P15-301 修复：任务物品不提供丢弃入口，此处兜底拦截异常入口（如详情数据过期）
  if (inventoryStore.getItemInfo(itemId)?.kind === 'quest') {
    toast.show({ message: '任务物品不可丢弃', type: 'warning' });
    return;
  }
  eventBus.emit(GameEvents.UI_CLICK, { source: 'inventory_drop_item' });
  pendingDropItemId.value = itemId;
  showDropConfirm.value = true;
}

async function confirmDrop() {
  // P15-980 修复：确认按钮连点时，第二次会经 findSelectedOrFirstIndex 重新定位
  // 到另一堆同 ID 物品再删一次（误删不可恢复）。此处同步拒绝重入，
  // 并在首个 await 前立即关闭确认弹窗（对齐 QuestPanel "先关弹窗再 await" 的正确姿势）
  if (dropConfirmInFlight) return;
  const itemId = pendingDropItemId.value;
  if (!itemId) return;
  dropConfirmInFlight = true;
  showDropConfirm.value = false;

  try {
    const info = inventoryStore.getItemInfo(itemId);
    // 优先丢弃选中的那一组
    const index = findSelectedOrFirstIndex(itemId);
    if (index !== -1) {
      // P11-601 修复：await removeItemByIndex 完成后再 loadInventory，避免竞态条件
      // P15-301 修复：store 层返回 0 表示拒绝移除（任务物品 / 无当前角色），
      // 此时不报"已丢弃"也不发 ITEM_DROPPED，避免 UI 与存档不一致
      const removed = await inventoryStore.removeItemByIndex(index);
      if (removed > 0) {
        eventBus.emit(GameEvents.ITEM_DROPPED, { itemId });
        toast.show({
          message: `已丢弃 ${info?.name || '物品'}`,
          type: 'info',
          icon: '🗑️'
        });
        await loadInventory();
        selectedEntry.value = null;
      } else {
        toast.show({
          message: info?.kind === 'quest' ? '任务物品不可丢弃' : '丢弃失败，请重试',
          type: 'warning'
        });
      }
    }
  } catch (e) {
    // P13-016 修复：补 catch。removeItemByIndex 落盘失败原样抛出会成为未处理拒绝，
    // 用户看不到"丢弃失败"提示，只感觉点了没反应
    console.error('[InventoryPopup] 丢弃物品失败:', e);
    errorHandler.report(e);
    toast.show({ message: '丢弃失败，请重试', type: 'danger' });
  } finally {
    // P15-980 修复：无论成败失败均复位待丢弃标记与 in-flight 标志
    pendingDropItemId.value = null;
    dropConfirmInFlight = false;
  }
}

function cancelDrop() {
  showDropConfirm.value = false;
  pendingDropItemId.value = null;
}

async function loadInventory() {
  // P8-029 修复：try/catch 包裹，catch 中 errorHandler.report + toast 提示
  try {
    const id = characterStore.currentCharacterId;
    if (!id) return;
    await inventoryStore.initialize(id);
    // 确保装备 Store 已初始化（装备模块需要从装备 Store 加载）
    await equipmentStore.initialize(id);
  } catch (e) {
    console.error('[InventoryPopup] loadInventory 失败:', e);
    errorHandler.report(e);
    toast.show({ message: '加载背包数据失败，请重试', type: 'danger' });
  }
}

onMounted(() => {
  loadInventory();
});

// P2 BIZ-9 修复：弹窗卸载时主动清理未触发的 animationend 监听器
onUnmounted(() => {
  pendingAnimCleanup.forEach(({ el, handler }) => {
    el.removeEventListener('animationend', handler);
  });
  pendingAnimCleanup.length = 0;
});
</script>

<style lang="less" scoped>
.inventory-content {
  .flex-col();
  height: 100%;
  gap: 14px;
}

.header-info {
  display: flex;
  align-items: center;
  gap: @spacing-xl;
}

.gold-display {
  padding: @spacing-xs 10px;
  background: @gold-bg-hover;
  border: @border-gold;
  border-radius: @radius-sm;
  color: @accent-color;
  font-size: @font-base;
  font-weight: @font-weight-bold;
}

.inventory-count {
  padding: @spacing-xs 10px;
  background: @white-10;
  border-radius: @radius-sm;
  color: @color-dodge;
  font-size: @font-sm;
}

.category-tabs {
  display: flex;
  gap: @spacing-sm;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.tab-btn {
  padding: @spacing-sm 14px;
  background: @white-05;
  border: @border-sm;
  border-radius: @radius-sm;
  color: @color-dodge;
  font-size: @font-base;
  cursor: pointer;
  transition: all @transition-normal;
}

.tab-btn:hover {
  border-color: @color-dim-gray;
}

.tab-btn.active {
  background: rgba(0, 153, 255, 0.2);
  border-color: @skill-blue;
  color: @skill-blue;
}

.inventory-grid {
  background: @overlay-mid;
  padding: @spacing-lg;
  border-radius: @radius-md;
  border: @border-card;
  flex: 1;
  min-height: 0;
}

.inventory-scroller {
  max-height: 280px;
  .custom-scrollbar();
  &::-webkit-scrollbar-thumb:hover {
    background: @color-dim-gray;
  }
}

/* RecycleScroller gridItems 模式下，每个条目 wrapper 由组件设置宽高，
   此处添加 padding 制造视觉间距（等效原 gap: @spacing-sm） */
.inventory-scroller :deep(.vue-recycle-scroller__item-view) {
  padding: 3px;
  box-sizing: border-box;
}

.item-slot {
  width: 100%;
  height: 100%;
  background: @white-05;
  border-radius: @radius-sm;
  .flex-center();
  cursor: pointer;
  transition: all @transition-normal;
  position: relative;
  box-sizing: border-box;
  /* 物品入场动画 */
  animation: scaleIn 0.25s ease;
}

.item-slot:hover {
  background: @white-10;
  transform: translateY(-2px);
}

.item-slot.empty {
  border: @border-dashed;
  opacity: 0.3;
}

.item-slot.equipped {
  outline: 2px solid @heal-hp;
  outline-offset: -2px;
  background: rgba(76, 175, 80, 0.2);
}

.item-slot.selected {
  background: @gold-bg-strong;
}

.item-count {
  position: absolute;
  bottom: 2px;
  right: 3px;
  font-size: @font-2xs;
  color: @popup-text-color;
  font-weight: @font-weight-bold;
  text-shadow: 1px 1px 2px @overlay-heavy;
}

.item-detail {
  background: @overlay-deep;
  border-radius: @radius-md;
  padding: 14px;
  border: @border-sm;
  flex-shrink: 0;
}

.detail-header {
  .flex-between();
  margin-bottom: @spacing-md;
}

.item-detail h3 {
  font-size: @font-lg;
  color: @popup-text-color;
  font-weight: @font-weight-bold;
  margin: 0;
}

.item-detail h3.common {
  color: @popup-text-color;
}
.item-detail h3.uncommon {
  color: #1eff00;
}
.item-detail h3.rare {
  color: #0070dd;
}
.item-detail h3.epic {
  color: #a335ee;
}
.item-detail h3.legendary {
  color: #ff8000;
}

.quality-badge {
  padding: 3px @spacing-md;
  background: @white-10;
  border-radius: @radius-sm;
  color: @color-dodge;
  font-size: @font-sm;
}

.detail-desc {
  color: #aaa;
  font-size: @font-base;
  margin: @spacing-md 0;
}

.detail-info {
  display: flex;
  gap: @spacing-xl;
  margin-bottom: @spacing-md;
}

.detail-info span {
  padding: @spacing-xs @spacing-md;
  background: @white-10;
  border-radius: @radius-sm;
  color: @color-dodge;
  font-size: @font-base;
}

.bonus-info {
  .flex-col();
  gap: @spacing-xs;
  margin-bottom: @spacing-md;
}

.bonus-item {
  .flex-between();
  padding: @spacing-xs @spacing-md;
  background: @green-bg;
  border-radius: @radius-sm;
}

.bonus-name {
  color: @text-secondary;
  font-size: @font-base;
}

.bonus-value {
  color: @heal-hp;
  font-size: @font-base;
  font-weight: @font-weight-bold;
}

/* P3.3：多效果列表容器，每个效果一行 */
.effect-list {
  .flex-col();
  gap: @spacing-xs;
  margin-bottom: @spacing-md;
}

.effect-info {
  display: flex;
  align-items: center;
  gap: @spacing-md;
}

.effect-info .effect-value {
  color: @accent-color;
  font-size: @font-base;
  font-weight: @font-weight-bold;
}

.detail-actions {
  display: flex;
  gap: @spacing-lg;
  margin-top: 14px;
}

.action-btn {
  .action-btn-base();
  padding: @spacing-md 14px;
  border: none;
  border-radius: @radius-sm;
  font-size: @font-base;
}

.action-btn.use {
  background: linear-gradient(135deg, @heal-hp, #45a049);
  color: @popup-text-color;
}

.action-btn.equip {
  background: linear-gradient(135deg, @skill-blue, #0066cc);
  color: @popup-text-color;
}

.action-btn.drop {
  background: linear-gradient(135deg, #ff4444, #cc0000);
  color: @popup-text-color;
}

/* C3：分解入口与二次确认 */
.action-btn.deconstruct {
  background: linear-gradient(135deg, #b07d3a, #7a4f1d);
  color: @popup-text-color;
}

.enchant-info {
  margin-top: @spacing-lg;
  padding: @spacing-md;
  border: @border-sm;
  border-radius: @radius-sm;
  background: rgba(155, 89, 182, 0.12);
}

.enchant-title {
  color: #d7a6e8;
  font-weight: @font-weight-bold;
  margin-bottom: @spacing-xs;
}

.enchant-item {
  display: flex;
  justify-content: space-between;
  color: #cbb3d6;
  font-size: @font-sm;
}

.deconstruct-content {
  .flex-col();
  gap: @spacing-md;
}

.deconstruct-hint,
.deconstruct-warning {
  margin: 0;
  color: #ccc;
  font-size: @font-base;
}

.deconstruct-warning {
  color: #e0a35c;
}

.deconstruct-yields {
  margin: 0;
  padding-left: @spacing-xl;
  color: @popup-text-color;
}

.deconstruct-actions {
  display: flex;
  justify-content: flex-end;
  gap: @spacing-md;
}

.action-btn.cancel {
  background: @white-10;
  color: #ccc;
}

.action-btn.confirm {
  background: linear-gradient(135deg, #b07d3a, #7a4f1d);
  color: @popup-text-color;
}

.action-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

/* P15-301：任务物品无丢弃入口，改为文字提示 */
.quest-drop-tip {
  align-self: center;
  color: @color-dodge;
  font-size: @font-sm;
}

.slot-select-content {
  .flex-col();
  gap: 14px;
  align-items: center;
}

.slot-select-hint {
  color: #aaa;
  font-size: @font-md;
  margin: 0;
}

.slot-options {
  .flex-col();
  gap: @spacing-md;
  width: 100%;
}

.slot-option-btn {
  display: flex;
  align-items: center;
  gap: @spacing-lg;
  padding: @spacing-lg @spacing-3xl;
  background: @white-05;
  border: @border-sm;
  border-radius: @radius-md;
  color: #ccc;
  font-size: @font-md;
  cursor: pointer;
  transition: all @transition-quick;
}

.slot-option-btn:hover {
  background: rgba(0, 153, 255, 0.15);
  border-color: @skill-blue;
  color: @popup-text-color;
}

.slot-icon {
  font-size: @font-xl;
}

.slot-name {
  font-weight: @font-weight-bold;
}
</style>
