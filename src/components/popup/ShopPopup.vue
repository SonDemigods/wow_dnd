<template>
  <BasePopup :visible="visible" :title="shopName || '商店'" @close="$emit('close')">
    <template #header-extra>
      <div class="header-info">
        <span :class="['gold-display', { flash: goldFlash }]"><BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="16" /> {{ gold }}</span>
      </div>
    </template>

    <template #default>
      <div class="shop-content">
        <!-- 买卖标签 -->
        <div class="shop-tabs">
          <button
            :class="['tab-btn', { active: currentTab === 'buy' }]"
          @click="switchTab('buy')"
          >
            购买
          </button>
          <button
            :class="['tab-btn', { active: currentTab === 'sell' }]"
          @click="switchTab('sell')"
          >
            出售
          </button>
          <!-- C3：附魔入口仅铁匠铺出现（REQ-007-1） -->
          <button
            v-if="isEnchantTabVisible"
            :class="['tab-btn', { active: currentTab === 'enchant' }]"
            @click="switchTab('enchant')"
          >
            附魔
          </button>
        </div>

        <!-- 分类筛选 -->
        <div v-if="currentTab !== 'enchant'" class="category-tabs">
          <button
            v-for="cat in categories"
            :key="cat.id"
            :class="['cat-btn', { active: selectedCategory === cat.id }]"
            @click="selectShopCategory(cat.id)"
          >
            {{ cat.name }}
          </button>
        </div>

        <!-- 购买标签：商店物品列表 -->
        <div v-if="currentTab === 'buy'" class="item-list">
          <div
            v-for="(entry, index) in displayShopItems"
            :key="entry.id"
            :class="['item-card', entry.quality, { selected: buySelectedIndex === index }]"
            @click="selectBuyItem(entry, index)"
          >
            <ItemIcon :icon="entry.icon" :rarity="entry.quality" size="md" />
            <div class="card-info">
              <div class="card-name">
                <span :class="{ 'enchant-tag': entry.enchant }">{{ formatEnchantedName(entry.name, entry.enchant) }}</span>
              </div>
              <div class="card-desc">{{ entry.description }}</div>
              <div v-if="entry.quantity > 0" class="card-quantity">库存: {{ entry.quantity }}</div>
            </div>
            <div class="card-price"><BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> {{ entry.price }}</div>
          </div>
        </div>

        <!-- 出售标签：背包物品列表 -->
        <div v-else-if="currentTab === 'sell'" class="item-list">
          <div
            v-for="(entry, index) in displaySellItems"
            :key="entry.item.itemId"
            :class="['item-card', entry.info?.rarity, { selected: sellSelectedIndex === index }]"
            @click="selectSellItem(entry, index)"
          >
            <ItemIcon :icon="entry.info?.icon" :rarity="entry.info?.rarity" size="md" />
            <div class="card-info">
              <div class="card-name">{{ entry.info?.name }}</div>
              <div class="card-desc">{{ entry.info?.description }}</div>
              <div class="card-count">数量: {{ entry.item.count }}</div>
            </div>
            <div class="card-price"><BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> {{ getSellPrice(entry.item.itemId) }}</div>
          </div>
        </div>

        <!-- C3 附魔标签：可附魔装备列表 -->
        <div v-else class="item-list">
          <div
            v-for="entry in enchantStore.enchantableEntries"
            :key="`${entry.index}-${entry.instanceId ?? entry.item.id}`"
            :class="['item-card', entry.item.rarity, { selected: selectedEnchantIndex === entry.index }]"
            @click="selectEnchantItem(entry.index)"
          >
            <ItemIcon :icon="entry.item.icon" :rarity="entry.item.rarity" size="md" />
            <div class="card-info">
              <div class="card-name">
                <span :class="{ 'enchant-tag': entry.enchant }">{{ formatEnchantedName(entry.item.name, entry.enchant) }}</span>
              </div>
              <div class="card-desc">{{ entry.item.description }}</div>
            </div>
            <div class="card-price">{{ entry.enchant ? '已附魔' : '未附魔' }}</div>
          </div>
          <EmptyState
            v-if="enchantStore.enchantableEntries.length === 0"
            icon="anvil"
            text="背包中没有可附魔的装备"
          />
        </div>

        <!-- 物品详情面板 -->
        <div class="item-detail">
          <!-- 购买详情 -->
          <template v-if="currentTab === 'buy' && selectedBuyEntry">
            <div class="detail-header">
              <h3 :class="selectedBuyEntry.quality">
                <span :class="{ 'enchant-tag': selectedBuyEntry.enchant }">{{ formatEnchantedName(selectedBuyEntry.name, selectedBuyEntry.enchant) }}</span>
              </h3>
              <span class="quality-badge">{{ getRarityName(selectedBuyEntry.quality) }}</span>
            </div>
            <p class="detail-desc">{{ selectedBuyEntry.description }}</p>
            <div class="detail-info">
              <span>类型: {{ selectedBuyEntry.typeName }}</span>
              <span>单价: <BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> {{ selectedBuyEntry.price }}</span>
            </div>
            <div v-if="selectedBuyEntry.effects?.length" class="effect-info">
              <span v-for="(eff, i) in selectedBuyEntry.effects" :key="i">{{ describeEffect(eff) }}</span>
            </div>
            <div class="detail-actions">
              <div class="quantity-selector">
                <button class="qty-btn" :disabled="buyQuantity <= 1" @click="decBuyQty">−</button>
                <input
                  type="number"
                  class="qty-input"
                  v-model.number="buyQuantity"
                  :min="1"
                  :max="buyMaxQuantity"
                  @change="clampBuyQuantity"
                />
                <button class="qty-btn" :disabled="buyQuantity >= buyMaxQuantity" @click="incBuyQty">+</button>
              </div>
              <button
                class="action-btn buy"
                :disabled="!canAffordBuy()"
                @click="handleBuy(selectedBuyEntry.itemId, selectedBuyEntry.soldKey)"
              >
                <BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> 购买 ×{{ buyQuantity }}（{{ totalBuyPrice }}）
              </button>
            </div>
          </template>

          <!-- 出售详情 -->
          <template v-else-if="currentTab === 'sell' && selectedSellEntry">
            <div class="detail-header">
              <h3 :class="selectedSellEntry.info?.rarity">{{ selectedSellEntry.info?.name }}</h3>
              <span class="quality-badge">{{ getRarityName(selectedSellEntry.info?.rarity || 'common') }}</span>
            </div>
            <p class="detail-desc">{{ selectedSellEntry.info?.description }}</p>
            <div class="detail-info">
              <span>类型: {{ getSellItemTypeName(selectedSellEntry.info) }}</span>
              <span>持有: {{ selectedSellEntry.item.count }}</span>
              <span>单价: <BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> {{ getSellPrice(selectedSellEntry.item.itemId) }}</span>
            </div>
            <div v-if="getItemEffects(selectedSellEntry.info).length" class="effect-info">
              <span v-for="(eff, i) in getItemEffects(selectedSellEntry.info)" :key="i">{{ describeEffect(eff) }}</span>
            </div>
            <div class="detail-actions">
              <div class="quantity-selector">
                <button class="qty-btn" :disabled="sellQuantity <= 1" @click="decSellQty">−</button>
                <input
                  type="number"
                  class="qty-input"
                  v-model.number="sellQuantity"
                  :min="1"
                  :max="selectedSellEntry.item.count"
                  @change="clampSellQuantity"
                />
                <button class="qty-btn" :disabled="sellQuantity >= selectedSellEntry.item.count" @click="incSellQty">+</button>
              </div>
              <button
                class="action-btn sell"
                :disabled="selectedSellEntry.item.count <= 0"
                @click="handleSell(selectedSellEntry.item.itemId)"
              >
                <BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> 出售 ×{{ sellQuantity }}（{{ totalSellPrice }}）
              </button>
            </div>
          </template>

          <!-- C3 附魔详情 -->
          <template v-else-if="currentTab === 'enchant' && selectedEnchantEntry">
            <div class="detail-header">
              <h3 :class="selectedEnchantEntry.item.rarity">{{ selectedEnchantEntry.item.name }}</h3>
              <span class="quality-badge">{{ getRarityName(selectedEnchantEntry.item.rarity) }}</span>
            </div>
            <p class="detail-desc">{{ selectedEnchantEntry.item.description }}</p>
            <div class="detail-info">
              <span v-if="selectedEnchantEntry.enchant">当前附魔: {{ selectedEnchantEntry.enchant.name }}</span>
              <span v-else>当前附魔: 无</span>
              <!-- BUG-003：持有凭据按“当前选中的附魔条目”统计，不再固定取第一条 -->
              <span v-if="selectedEnchantDef">
                持有凭据: {{ selectedEnchantCredentialCount }}（{{ credentialName(selectedEnchantDef) }}）
              </span>
            </div>
            <div class="enchant-options">
              <button
                v-for="def in availableEnchantDefs"
                :key="def.id"
                :class="['enchant-option', { selected: selectedEnchantDef?.id === def.id }]"
                :disabled="enchantBusy"
                @click="selectEnchantDef(def)"
              >
                <span class="enchant-option-name">{{ def.name }}</span>
                <span class="enchant-option-meta">
                  {{ def.successRate }}% ｜ {{ credentialName(def) }} ×1 ｜ {{ def.goldCost }} 金币
                </span>
              </button>
              <p v-if="availableEnchantDefs.length === 0" class="enchant-empty">
                该装备没有满足门槛的附魔条目
              </p>
            </div>
            <p v-if="pendingReplaceDefId" class="enchant-warning">
              该装备已有附魔，继续将覆盖原附魔且不返还材料。再次点击「确认附魔」以确认替换。
            </p>
            <div v-if="selectedEnchantDef" class="enchant-submit-row">
              <button class="enchant-submit" :disabled="enchantBusy" @click="doEnchant(selectedEnchantDef)">
                确认附魔：{{ selectedEnchantDef.name }}（成功率 {{ selectedEnchantDef.successRate }}%）
              </button>
            </div>
          </template>

          <EmptyState v-else icon="chest" text="点击物品查看详情" />
        </div>
      </div>
    </template>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 商店弹窗组件
 * @description 提供购买和出售两个标签页的商品交易界面，支持按分类筛选物品，以列表形式展示。
 */

import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useShopStore } from '@/modules/shop';
import { useCharacterStore } from '@/modules/character';
import { useInventoryStore } from '@/modules/inventory';
import { eventBus, GameEvents } from '@/modules/bus';
import { errorHandler } from '@/services/ErrorHandler';
import { SHOP_CATEGORIES } from '@/modules/shop';
import type { ShopDisplayItem } from '@/modules/shop';
import type { Item, ItemEffect } from '@/modules/inventory';
import { getRarityName, describeEffect } from '@/modules/item/descriptors';
import { getItemDisplayName } from '@/modules/item/typeRegistry';
import BasePopup from '../common/BasePopup.vue';
import ItemIcon from '../common/ItemIcon.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import { COMMON_ICONS } from '@/config/icons';
import EmptyState from '@/components/common/EmptyState.vue';
// P3-163：抽离交易逻辑与金币闪烁动画为独立 Composable
import { useShopTransactions, type SellItemEntry } from './composables/useShopTransactions';
import { useGoldFlash } from './composables/useGoldFlash';
// C3：铁匠铺附魔入口（REQ-007-1：仅 weapon_shop 出现）
import { useEnchantStore, formatEnchantedName } from '@/modules/enchant';
import type { EnchantDefinition } from '@/modules/enchant';
import { useToast } from '@/composables/useToast';

defineProps<{
  visible: boolean;
}>();

defineEmits<{
  (e: 'close'): void;
}>();

const shopStore = useShopStore();
const characterStore = useCharacterStore();
const inventoryStore = useInventoryStore();

// P3-163：金币闪烁动画抽离为独立 Composable
const { goldFlash, trigger: triggerGoldFlash } = useGoldFlash();

// P3-163：交易逻辑（买卖流程、数量选择、金币校验）抽离为独立 Composable
const {
  selectedBuyEntry, buySelectedIndex, selectedSellEntry, sellSelectedIndex,
  buyQuantity, sellQuantity, gold, buyMaxQuantity, totalBuyPrice, totalSellPrice,
  getSellPrice, canAffordBuy, clampBuyQuantity, clampSellQuantity,
  selectBuyItem, selectSellItem, decBuyQty, incBuyQty, decSellQty, incSellQty,
  handleBuy, handleSell, resetSelection,
} = useShopTransactions({
  shopStore, characterStore, inventoryStore, onTransactionSuccess: triggerGoldFlash,
});

// ==================== 标签与分类 ====================

const currentTab = ref<'buy' | 'sell' | 'enchant'>('buy');
function switchTab(tab: 'buy' | 'sell' | 'enchant') {
  currentTab.value = tab;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'shop_tab' });
}

const selectedCategory = ref<'all' | string>('all');
function selectShopCategory(catId: string) {
  eventBus.emit(GameEvents.UI_CLICK, { source: 'shop_category' });
  selectedCategory.value = catId;
}

const currentShopId = computed(() => shopStore.currentShopId || '');
const shopName = computed(() => shopStore.getShopConfig(currentShopId.value)?.name || '商店');

// ==================== C3：铁匠铺附魔 ====================

const enchantStore = useEnchantStore();
const toast = useToast();
const isEnchantTabVisible = computed(() => currentShopId.value === 'weapon_shop');
const selectedEnchantIndex = ref<number | null>(null);
const selectedEnchantEntry = computed(() =>
  selectedEnchantIndex.value === null ? null : enchantStore.enchantableEntries.find(e => e.index === selectedEnchantIndex.value) ?? null,
);
const availableEnchantDefs = computed<EnchantDefinition[]>(() =>
  selectedEnchantIndex.value === null ? [] : enchantStore.availableDefinitions(selectedEnchantIndex.value),
);
/** 二次确认：替换已有附魔必须先确认（REQ-006-4 / REQ-015-3） */
const pendingReplaceDefId = ref<string | null>(null);
const enchantBusy = ref(false);
/** BUG-003：当前选中的附魔条目（持有凭据 / 消耗 / 成功率都按它展示） */
const selectedEnchantDefId = ref<string | null>(null);

const selectedEnchantDef = computed<EnchantDefinition | null>(() => {
  const defs = availableEnchantDefs.value;
  if (defs.length === 0) return null;
  return defs.find(def => def.id === selectedEnchantDefId.value) ?? defs[0];
});

const selectedEnchantCredentialCount = computed(() => {
  const def = selectedEnchantDef.value;
  return def ? enchantStore.countItem(def.credentialItemId) : 0;
});

function selectEnchantItem(index: number): void {
  selectedEnchantIndex.value = index;
  pendingReplaceDefId.value = null;
  selectedEnchantDefId.value = null;
}

function selectEnchantDef(def: EnchantDefinition): void {
  selectedEnchantDefId.value = def.id;
  // 换了目标附魔就要重新确认覆盖，避免「确认 A 却提交 B」
  if (pendingReplaceDefId.value !== def.id) pendingReplaceDefId.value = null;
}

function credentialName(def: EnchantDefinition): string {
  return inventoryStore.getItemInfo(def.credentialItemId)?.name ?? def.credentialItemId;
}

async function doEnchant(def: EnchantDefinition): Promise<void> {
  if (selectedEnchantIndex.value === null || enchantBusy.value) return;
  if (selectedEnchantEntry.value?.enchant && pendingReplaceDefId.value !== def.id) {
    // 已有附魔：第一次点击只进入确认态，不执行任何写操作
    pendingReplaceDefId.value = def.id;
    return;
  }
  enchantBusy.value = true;
  try {
    const result = await enchantStore.enchantByIndex(selectedEnchantIndex.value, def.id);
    pendingReplaceDefId.value = null;
    if (result.ok) {
      triggerGoldFlash();
      toast.show({ message: `附魔成功：${def.name}`, type: 'success' });
      await inventoryStore.loadInventory();
    } else {
      toast.show({ message: result.message, type: 'warning' });
    }
  } finally {
    enchantBusy.value = false;
  }
}

// ==================== 辅助函数（P3.3：从 Item 判别联合提取展示数据） ====================

/** 从 Item 提取效果列表（供模板展示，窄化判别联合） */
function getItemEffects(info: Item | null): ItemEffect[] {
  if (!info) return [];
  if (info.kind === 'consumable') return info.effects;
  if (info.kind === 'equipment') return info.effects ?? [];
  return [];
}

/** 获取出售物品的类型展示名 */
function getSellItemTypeName(info: Item | null): string {
  return info ? getItemDisplayName(info) : '杂项';
}

// ==================== 分类（P3.3：按 SHOP_CATEGORIES 动态生成） ====================

const categories = computed(() => {
  const base = [{ id: 'all' as const, name: '全部' }];
  const config = shopStore.getShopConfig(currentShopId.value);
  if (!config) return base;
  const shopCats = SHOP_CATEGORIES[config.type];
  return [...base, ...shopCats.map(c => ({ id: c.id, name: c.name }))];
});

// ==================== 商品列表（UI 派生数据：富化 + 按分类筛选） ====================

/**
 * 将 store 的 ShopItem[] 富化为 ShopDisplayItem[]（注入物品模板信息），并按分类筛选
 *
 * P3.3：富化时从 Item 判别联合提取 kind/typeName/effects，替代旧版 type/effect。
 * 分类筛选复用 SHOP_CATEGORIES 的 match 谓词，替代旧版 type === selectedCategory。
 */
const displayShopItems = computed<ShopDisplayItem[]>(() => {
  const config = shopStore.getShopConfig(currentShopId.value);
  const shopCats = config ? SHOP_CATEGORIES[config.type] : [];

  const enriched = shopStore.currentItems.map(shopItem => {
    const itemInfo = inventoryStore.getItemInfo(shopItem.itemId);
    if (!itemInfo) return null;
    // P3.3：从 Item 提取 kind/typeName/effects（替代旧 type/effect）
    const effects = itemInfo.kind === 'consumable' ? itemInfo.effects
      : itemInfo.kind === 'equipment' ? itemInfo.effects
      : undefined;
    return {
      // C3：回购行可能同 itemId 多行，id 必须带行键保证 v-for key 唯一
      id: `${itemInfo.id}-${shopItem.soldKey ?? ''}`,
      itemId: shopItem.itemId,
      name: itemInfo.name,
      kind: itemInfo.kind,
      typeName: getItemDisplayName(itemInfo),
      quality: itemInfo.rarity,
      icon: itemInfo.icon,
      description: itemInfo.description,
      price: shopItem.price,
      quantity: shopItem.quantity,
      effects,
      soldKey: shopItem.soldKey,
      enchant: shopItem.enchant ?? null,
    } as ShopDisplayItem;
  }).filter((item): item is ShopDisplayItem => item !== null);

  if (selectedCategory.value === 'all') return enriched;
  // P3.3：用 match 谓词筛选（替代旧 type === selectedCategory）
  const selectedCat = shopCats.find(c => c.id === selectedCategory.value);
  if (!selectedCat) return enriched;
  return enriched.filter(item => {
    const info = inventoryStore.getItemInfo(item.itemId);
    return info ? selectedCat.match(info) : false;
  });
});

const displaySellItems = computed<SellItemEntry[]>(() => {
  const config = shopStore.getShopConfig(currentShopId.value);
  const shopCats = config ? SHOP_CATEGORIES[config.type] : [];
  // P13-020 修复：模板查不到的物品（info=null，如后台删配置后的残留背包行）必须在
  // 两个分支统一过滤掉。原"全部"分支直接透传，渲染出图标/名称/描述全空的空白卡片，
  // 且可被选中后按 sellPrice 缺省值出售。分类分支本就已过滤，两分支口径需一致。
  const invItems = inventoryStore.inventory;
  const knownItems = invItems.filter(item => inventoryStore.getItemInfo(item.itemId) !== null);
  const filtered = selectedCategory.value === 'all'
    ? knownItems
    : knownItems.filter(item => {
        const info = inventoryStore.getItemInfo(item.itemId);
        if (!info) return false;
        const cat = shopCats.find(c => c.id === selectedCategory.value);
        return cat ? cat.match(info) : false;
      });
  return filtered.map(item => ({ item, info: inventoryStore.getItemInfo(item.itemId) }));
});

// ==================== 数据加载与生命周期 ====================

let isLoading = false;
// P10-035 修复：标记组件是否已卸载，防止异步加载期间弹窗关闭后触发 unmounted component 警告
let isUnmounted = false;

async function loadShopItems() {
  if (isLoading) return;
  isLoading = true;
  try {
    await shopStore.init();
    // P10-035 修复：每个 await 后检查组件是否已卸载
    if (isUnmounted) return;
    await inventoryStore.loadInventory();
    if (isUnmounted) return;
    // P15-502：refreshShop 已按刷新周期加载商品 —— 进店只加载，未到周期不会重新生成，
    // 避免每次进店重置限购计数（purchasedCount）与商品列表
    await shopStore.refreshShop();
    if (isUnmounted) return;
  } catch (err) {
    console.error('[ShopPopup] 加载商店数据失败:', err);
    errorHandler.report(err, '加载商店失败');
  } finally {
    isLoading = false;
  }
}

onMounted(() => {
  loadShopItems();
  // C3：附魔配置按需加载（幂等，失败不阻塞商店主流程）
  // 用 Promise.resolve 包裹，保证配置加载异常/未装配时也不会把商店主流程带崩
  Promise.resolve(enchantStore.loadConfig()).catch(err => {
    console.warn('[ShopPopup] 附魔配置加载失败:', err);
  });
});

// P10-035 修复：组件卸载时设置标记，阻止异步加载继续操作已卸载的组件
onUnmounted(() => {
  isUnmounted = true;
});

// 切换商店时刷新数据并重置选中
watch(() => shopStore.currentShopId, (newId) => {
  if (!newId) return;
  loadShopItems();
  resetSelection();
});

// 切换买卖标签时重置选中
watch(currentTab, resetSelection);
</script>

<style lang="less" scoped>
.shop-content {
  .flex-col();
  height: 100%;
  gap: 14px;
}

.header-info {
  display: flex;
  align-items: center;
  gap: @spacing-xl;
}

.shop-name {
  font-size: @font-base;
  color: #aaa;
}

.gold-display {
  font-size: @font-md;
  font-weight: @font-weight-bold;
  color: @accent-color;
  transition: color @transition-normal;
}

.gold-display.flash {
  animation: gold-flash 0.5s ease;
}

/* 买卖标签栏 */
.shop-tabs {
  display: flex;
  gap: @spacing-xl;
}

.tab-btn {
  padding: @spacing-lg @spacing-4xl;
  background: @white-10;
  border: @border-card;
  border-radius: @radius-md;
  color: @popup-text-color;
  font-size: @font-md;
  cursor: pointer;
  transition: all @transition-normal;
}

.tab-btn:hover {
  border-color: @color-dim-gray;
}

.tab-btn.active {
  background: @gold-bg-active;
  border-color: @accent-color;
  color: @accent-color;
}

/* 分类筛选栏 */
.category-tabs {
  display: flex;
  gap: @spacing-md;
  flex-wrap: wrap;
}

.cat-btn {
  padding: @spacing-sm 14px;
  background: @white-05;
  border: @border-sm;
  border-radius: @radius-sm;
  color: @color-dodge;
  font-size: @font-base;
  cursor: pointer;
  transition: all @transition-normal;
}

.cat-btn:hover {
  border-color: @color-dim-gray;
}

.cat-btn.active {
  background: rgba(0, 153, 255, 0.2);
  border-color: @skill-blue;
  color: @skill-blue;
}

/* 物品列表 */
.item-list {
  .flex-col();
  gap: @spacing-md;
  max-height: 320px;
  overflow-y: auto;
  padding: 2px;
  .custom-scrollbar();
}

/* 物品列表卡片 */
.item-card {
  background: @white-05;
  border-radius: @radius-lg;
  padding: @spacing-lg 14px;
  display: flex;
  align-items: center;
  gap: @spacing-xl;
  cursor: pointer;
  transition: all @transition-quick;
}

.item-card:hover {
  background: @white-10;
}

.item-card.selected {
  outline: 2px solid @accent-color;
  outline-offset: -2px;
  background: @gold-bg;
}

.card-info {
  flex: 1;
  min-width: 0;
}

.card-name {
  font-size: @font-md;
  color: @popup-text-color;
  font-weight: @font-weight-bold;
  margin-bottom: 2px;
}

.card-desc {
  font-size: @font-sm;
  color: @color-dodge;
}

.card-count {
  font-size: @font-sm;
  color: @accent-color;
  margin-top: 2px;
}

.card-price {
  font-size: @font-base;
  color: @accent-color;
  font-weight: @font-weight-bold;
  flex-shrink: 0;
}

.card-quantity {
  font-size: @font-sm;
  color: @heal-hp;
  margin-top: 2px;
}

/* 数量选择器 */
.quantity-selector {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  margin-right: 12px;
}

.qty-btn {
  width: 28px;
  height: 28px;
  border: @border-sm;
  border-radius: @radius-sm;
  background: @white-10;
  color: @popup-text-color;
  font-size: @font-lg;
  cursor: pointer;
  .flex-center();
  transition: all @transition-quick;
}

.qty-btn:hover:not(:disabled) {
  background: @white-20;
}

.qty-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.qty-input {
  width: 52px;
  height: 28px;
  background: @overlay-dim;
  border: @border-sm;
  border-radius: @radius-sm;
  color: @accent-color;
  font-size: @font-md;
  font-weight: @font-weight-bold;
  text-align: center;
  -moz-appearance: textfield;
}

.qty-input::-webkit-inner-spin-button,
.qty-input::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

/* 物品详情面板 */
.item-detail {
  background: @overlay-dark;
  border-radius: @radius-md;
  padding: 14px;
  border: @border-sm;
}

.detail-header {
  .flex-between();
  margin-bottom: @spacing-md;
}

.detail-header h3 {
  font-size: @font-lg;
  margin: 0;
}

.detail-header h3.common { color: @popup-text-color; }
.detail-header h3.uncommon { color: #1eff00; }
.detail-header h3.rare { color: #0070dd; }
.detail-header h3.epic { color: #a335ee; }
.detail-header h3.legendary { color: #ff8000; }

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
  margin: 0 0 @spacing-md 0;
}

.detail-info {
  display: flex;
  gap: @spacing-xl;
  margin-bottom: @spacing-md;
  flex-wrap: wrap;
}

.detail-info span {
  padding: @spacing-xs @spacing-md;
  background: @white-10;
  border-radius: @radius-sm;
  color: @color-dodge;
  font-size: @font-base;
}

.effect-info {
  margin-bottom: @spacing-lg;
}

.effect-info span {
  color: @heal-hp;
  font-size: @font-base;
}

.detail-actions {
  display: flex;
  align-items: center;
  gap: @spacing-lg;
  margin-top: @spacing-lg;
}

.action-btn {
  .action-btn-base();
  padding: @spacing-md 18px;
  border: none;
  border-radius: @radius-sm;
  font-size: @font-md;
  color: @popup-text-color;
}

.action-btn.buy {
  background: linear-gradient(135deg, @heal-hp, #45a049);
}

.action-btn.sell {
  background: linear-gradient(135deg, #ff9800, #f57c00);
}

/* C3：附魔面板 */
.enchant-tag {
  color: #d7a6e8;
  font-size: @font-sm;
}

.enchant-options {
  display: flex;
  flex-direction: column;
  gap: @spacing-sm;
  margin-top: @spacing-lg;
  max-height: 180px;
  overflow-y: auto;
}

.enchant-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: @spacing-md;
  background: rgba(155, 89, 182, 0.12);
  border: 1px solid rgba(155, 89, 182, 0.35);
  border-radius: @radius-sm;
  color: #ddd;
  cursor: pointer;
  transition: background @transition-quick;
}

.enchant-option:hover:not(:disabled) {
  background: rgba(155, 89, 182, 0.24);
}

.enchant-option.selected {
  background: rgba(155, 89, 182, 0.28);
  border-color: rgba(226, 194, 240, 0.75);
}

.enchant-submit-row {
  margin-top: @spacing-md;
}

.enchant-submit {
  width: 100%;
  padding: @spacing-sm @spacing-md;
  background: rgba(155, 89, 182, 0.35);
  border: 1px solid rgba(226, 194, 240, 0.6);
  border-radius: @radius-sm;
  color: #f0e0f8;
  font-weight: @font-weight-bold;
  cursor: pointer;
  transition: background @transition-quick;
}

.enchant-submit:hover:not(:disabled) {
  background: rgba(155, 89, 182, 0.5);
}

.enchant-submit:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.enchant-option:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.enchant-option-name {
  color: #e2c2f0;
  font-weight: @font-weight-bold;
}

.enchant-option-meta {
  font-size: @font-sm;
  color: #aaa;
}

.enchant-empty,
.enchant-warning {
  margin: 0;
  font-size: @font-sm;
  color: #e0a35c;
}

</style>
