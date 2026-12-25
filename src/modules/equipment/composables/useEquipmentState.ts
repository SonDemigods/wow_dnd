/**
 * @fileoverview 装备模块状态层（P3-155 拆分自 store.ts）
 * @description 持有所有装备响应式状态、计算属性、持久化逻辑和初始化流程。
 *              其他 composable（setBonus/ops）通过此模块返回的 state 对象读写共享状态。
 * @module equipment/composables
 */
import { ref, computed, shallowRef, triggerRef } from 'vue';
import type { EquipmentItem, EquipmentSlot, EquippedItem, AppliedSetBonus } from '../types';
import type { Stats } from '@/modules/character';
import { equipmentDbService } from '../db';
import { useCharacterStore } from '@/modules/character';
// P15 收尾：经 character 模块公共入口取 db 服务（架构规则禁止直引其他模块 db.ts）
import { characterDbService } from '@/modules/character';
import { errorReporter } from '@/utils/errorReport';
import { useGameStore } from '@/modules/game';
import { configCache } from '@/modules/config';
import {
  createEmptySlotMap,
  SLOT_CONFIG,
  getEquipmentBySlot,
  ALL_EQUIPMENT_SLOTS,
  EQUIPMENT_BONUS_STAT_KEYS,
  computeEquipBonusWithEnchant,
} from '../service';
import { getAllSetProgresses } from '../setService';
import { extractEnchantModifiers } from '@/modules/enchant/service';
import type { StatModifierEntry } from '@/modules/combat/effects/pipeline';
import type {
  AddItemToInventoryCallback,
  RemoveItemFromInventoryCallback,
  RemoveItemByIndexFromInventoryCallback,
  RemoveItemByInstanceFromInventoryCallback,
} from './callbacks';

/** 物品入/出背包回调引用（模块级单例） */
let inventoryAddItemCallback: AddItemToInventoryCallback | null = null;
let inventoryRemoveItemCallback: RemoveItemFromInventoryCallback | null = null;
let inventoryRemoveItemByIndexCallback: RemoveItemByIndexFromInventoryCallback | null = null;
let inventoryRemoveItemByInstanceCallback: RemoveItemByInstanceFromInventoryCallback | null = null;
let inventoryFlushPersistCallback: (() => Promise<void>) | null = null;

export function setInventoryCallbacks(
  addCallback: AddItemToInventoryCallback | null,
  removeCallback: RemoveItemFromInventoryCallback | null,
  flushPersistCallback: (() => Promise<void>) | null = null,
  removeByIndexCallback: RemoveItemByIndexFromInventoryCallback | null = null,
  removeByInstanceCallback: RemoveItemByInstanceFromInventoryCallback | null = null
): void {
  inventoryAddItemCallback = addCallback;
  inventoryRemoveItemCallback = removeCallback;
  inventoryFlushPersistCallback = flushPersistCallback;
  inventoryRemoveItemByIndexCallback = removeByIndexCallback;
  inventoryRemoveItemByInstanceCallback = removeByInstanceCallback;
}

export function clearInventoryCallbacks(): void {
  inventoryAddItemCallback = null;
  inventoryRemoveItemCallback = null;
  inventoryRemoveItemByIndexCallback = null;
  inventoryRemoveItemByInstanceCallback = null;
  inventoryFlushPersistCallback = null;
}

/** 获取回调引用（供 useEquipmentOps 使用） */
export function getInventoryCallbacks() {
  return {
    addItem: () => inventoryAddItemCallback,
    removeItem: () => inventoryRemoveItemCallback,
    removeItemByIndex: () => inventoryRemoveItemByIndexCallback,
    removeItemByInstance: () => inventoryRemoveItemByInstanceCallback,
    flushPersist: () => inventoryFlushPersistCallback,
  };
}

function getDefaultEquipment(): Record<EquipmentSlot, EquippedItem | null> {
  return createEmptySlotMap<EquippedItem | null>(null);
}

/**
 * 六个核心属性键（bonusStats 一致性比较用）
 *
 * P15-216：改为复用 service 的装备加成白名单常量，使"totalStats 展示口径"与
 * "进出 char_data.bonusStats 的裁剪口径"同源，避免两侧各自维护一份清单再次分叉。
 */
const BONUS_STAT_KEYS: readonly (keyof Stats)[] = EQUIPMENT_BONUS_STAT_KEYS;

/** 六维键集合（totalStats 累加装备 bonus 时过滤非法键） */
const BONUS_STAT_KEY_SET: ReadonlySet<keyof Stats> = new Set<keyof Stats>(EQUIPMENT_BONUS_STAT_KEYS);

/**
 * 比较两份 bonusStats 在六个核心属性上是否逐项相等（缺失键视为 0）。
 * 用于装备写入后校验 DB 与内存态一致性，缺失/空对象与全 0 视为相等。
 */
function isSameBonusStats(a: Partial<Stats> | undefined, b: Partial<Stats> | undefined): boolean {
  return BONUS_STAT_KEYS.every(key => (a?.[key] || 0) === (b?.[key] || 0));
}

export function useEquipmentState() {
  // ==================== 状态 ====================
  const equipment = ref<Record<EquipmentSlot, EquippedItem | null>>(getDefaultEquipment());
  const equipmentTemplates = shallowRef<Map<string, EquipmentItem>>(new Map());
  const persistError = ref<string | null>(null);
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);
  const isLoading = ref(false);
  const appliedSetBonuses = ref<AppliedSetBonus[]>([]);
  /**
   * 本库是否已存在槽位实例字段（C3）
   *
   * 一旦写过实例，就要在卸下/换装时把空槽也写成 null，否则上一次的附魔
   * 会残留在 char_equipment.equipmentInstances 里，下次读档挂到新装备上。
   */
  const hasPersistedInstances = ref(false);
  /**
   * 本次读档是否拿到了落库的套装加成快照（P19-016）
   *
   * true  → 读档走「按快照 diff」的自愈路径（配置档位数值被改后双向回退/补齐）；
   * false → 旧存档无该字段，历史施加值无从重算，回退为 P9-006 的「只对齐基线」旧口径。
   */
  const hasSavedSetBaseline = ref(false);

  // ==================== 计算属性 ====================
  const totalStats = computed<Stats>(() => {
    const stats: Stats = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    Object.values(equipment.value).forEach(equippedItem => {
      if (!equippedItem) return;
      // C3：装备 + 附魔的唯一合并口径（DQ-003 A，逐键相加）
      const bonus = computeEquipBonusWithEnchant(equippedItem.item, equippedItem.instance?.enchant);
      Object.keys(bonus).forEach(key => {
        if (BONUS_STAT_KEY_SET.has(key as keyof Stats)) {
          const statKey = key as keyof Stats;
          stats[statKey] += bonus[statKey] || 0;
        }
      });
    });
    // P14-310 修复：累加套装 stat 加成（appliedSetBonuses），与 effectiveStats 口径一致
    appliedSetBonuses.value.forEach(b => {
      if (BONUS_STAT_KEY_SET.has(b.stat)) {
        stats[b.stat] += b.value;
      }
    });
    return stats;
  });

  /**
   * 已穿戴装备的附魔战斗词条（第四来源）
   *
   * 每个槽位按实例快照提取，非法 key 由 `extractEnchantModifiers` 裁剪；
   * 战斗侧只需把它拼到玩家词条组末尾，不得再按 itemId 反查配置。
   *
   * BUG-005 / NFR-C3-005：裁剪不得静默——每个「defId + 非法 key」只上报一次，
   * 避免 computed 重算把错误日志刷满，同时保证脏快照一定可见。
   */
  const reportedDroppedEnchantModifiers = new Set<string>();
  const equippedEnchantModifiers = computed<StatModifierEntry[]>(() => {
    const entries: StatModifierEntry[] = [];
    for (const slot of ALL_EQUIPMENT_SLOTS) {
      const enchant = equipment.value[slot]?.instance?.enchant;
      if (!enchant) continue;
      const { modifiers, dropped } = extractEnchantModifiers(enchant);
      entries.push(...modifiers);
      for (const stat of dropped) {
        const reportKey = `${slot}:${enchant.defId}:${stat}`;
        if (reportedDroppedEnchantModifiers.has(reportKey)) continue;
        reportedDroppedEnchantModifiers.add(reportKey);
        errorReporter.report(
          new Error(`附魔快照含非法战斗词条「${stat}」，已裁剪`),
          'manual',
          {
            context: '附魔词条白名单裁剪（NFR-C3-005）',
            characterId: currentCharacterId.value,
            slot,
            defId: enchant.defId,
            stat,
          },
        );
      }
    }
    return entries;
  });

  const equippedCount = computed(() => Object.values(equipment.value).filter(Boolean).length);

  const slotList = computed(() => {
    return Object.entries(SLOT_CONFIG).map(([key, config]) => ({
      id: key as EquipmentSlot, name: config.name, icon: config.icon,
      equippedItem: equipment.value[key as EquipmentSlot], isWeapon: key.startsWith('weapon')
    }));
  });

  const weaponSlots = computed(() => slotList.value.filter(slot => slot.isWeapon));
  const armorSlots = computed(() => slotList.value.filter(slot => !slot.isWeapon));

  const activeSetBonuses = computed(() => {
    return getAllSetProgresses(equipment.value, configCache.getSetDefinitions());
  });

  // ==================== 持久化 ====================
  async function persist(): Promise<void> {
    if (currentCharacterId.value) {
      const idMap = createEmptySlotMap<string | null>(null);
      // P15-215 修复：按 ALL_EQUIPMENT_SLOTS 白名单序列化，不再遍历 Object.keys(equipment)。
      // 导入存档 / 异常写入可能给 equipment 带入非法槽位键（如旧版 armor1），
      // 原实现会把这些键原样回写 char_equipment 永久固化，且 totalStats/equippedCount
      // 与落盘数据从此不一致。白名单外槽位的数据不落库（仅存在于内存，重新加载即消失）。
      for (const slot of ALL_EQUIPMENT_SLOTS) {
        idMap[slot] = equipment.value[slot]?.item.id ?? null;
      }
      // C3：实例映射随装备一起落库；空槽写 null，清除上一次的残留附魔
      const instanceMap: NonNullable<Parameters<typeof equipmentDbService.saveEquipment>[3]> = {};
      let hasInstance = false;
      for (const slot of ALL_EQUIPMENT_SLOTS) {
        const instance = equipment.value[slot]?.instance;
        instanceMap[slot] = instance ?? null;
        if (instance) hasInstance = true;
      }
      if (hasInstance || hasPersistedInstances.value) {
        await equipmentDbService.saveEquipment(
          currentCharacterId.value,
          idMap,
          appliedSetBonuses.value,
          instanceMap,
        );
        hasPersistedInstances.value = hasInstance;
      } else {
        await equipmentDbService.saveEquipment(
          currentCharacterId.value,
          idMap,
          appliedSetBonuses.value,
        );
      }
      persistError.value = null;
      // P15-200 修复：装备写入成功后校验 char_data.bonusStats 与内存 bonusStats 一致性。
      // 装备属性经 characterStore.applyBonus 内部 persistCharacter 落盘，而该方法吞掉写库异常；
      // 若那次写库失败而本次装备写入成功，char_equipment 已更新但 char_data.bonusStats 停留在旧值，
      // 下次加载时 bonusStats 缺装备加成 → 属性永久偏差。此处以内存态为准自愈并上报。
      // 用 try/catch 包裹：一致性校验/自愈本身失败不应回滚已成功的装备写入，仅需上报。
      try {
        await reconcileCharacterBonusStats();
      } catch (err) {
        errorReporter.report(err, 'manual', {
          context: '装备写入后校验 bonusStats 一致性失败',
          characterId: currentCharacterId.value,
        });
      }
    }
  }

  /**
   * P15-200 修复：校验 DB 中 char_data.bonusStats 与角色 Store 内存态是否一致。
   * 不一致说明装备属性对应的 char_data 落盘丢失（persistCharacter 吞异常），
   * 以内存装备态为准重新持久化角色数据一次（persistCharacter 内部已捕获写库异常）并上报。
   */
  async function reconcileCharacterBonusStats(): Promise<void> {
    const id = currentCharacterId.value;
    if (!id) return;
    const characterStore = useCharacterStore();
    const data = await characterDbService.getCharacterData(id);
    if (!data) return;
    if (!isSameBonusStats(data.bonusStats, characterStore.bonusStats)) {
      errorReporter.report(new Error('char_data.bonusStats 与装备内存态不一致，已以内存态重新落盘'), 'manual', {
        context: '装备写入后 bonusStats 跨表不一致，已自愈',
        characterId: id,
      });
      await characterStore.persistCharacter();
    }
  }

  // ==================== 初始化 ====================
  // P9-028 修复：try/finally 确保异常时 isLoading 不卡死
  async function initialize(characterId: string): Promise<void> {
    if (!characterId) return;
    isLoading.value = true;
    try {
      const templates = await equipmentDbService.getAllEquipmentTemplates();
      await configCache.loadSetDefinitions();
      const map = new Map<string, EquipmentItem>();
      templates.forEach(item => map.set(item.id, item));
      equipmentTemplates.value = map;

      const idMap = await equipmentDbService.getEquipment(characterId);
      // C3：槽位实例映射（老档无该字段返回 {}，按未附魔处理，不在读档时凭空生成实例）
      const savedInstances = (await equipmentDbService.getEquipmentInstances?.(characterId)) ?? {};
      hasPersistedInstances.value = Object.keys(savedInstances).length > 0;
      const resolved: Record<EquipmentSlot, EquippedItem | null> = getDefaultEquipment();
      // P15-211 修复：收集"存档有槽位记录但 config_equipment_items 模板缺失"的槽位。
      // 后台删改装备条目会让角色存档指向已不存在的 ID，原实现静默丢弃该槽位，
      // 玩家只看到"装备凭空消失"，且该装备此前经 applyBonus 写入 char_data.bonusStats
      // 的永久加成无人扣减（模板已删，无法用 computeEquipBonus 反推数值），
      // P15-200 的 reconcile 只对齐"内存 ↔ DB"两侧、不按槽位重算，故也补不了这一笔。
      const missingTemplates: Array<{ slot: EquipmentSlot; itemId: string }> = [];
      for (const slot of Object.keys(idMap) as EquipmentSlot[]) {
        const itemId = idMap[slot];
        if (!itemId) continue;
        const template = map.get(itemId);
        // P14-306：DB 仅存 itemId 不存 equippedAt，重载后回退为加载时刻。
        // 当前无功能依赖穿戴时长（equippedAt 无读取方），若未来需要持久化需扩展 DB 结构。
        // 同一槽位若仍是同一件装备（重复 initialize / 重新进游戏），沿用内存里的时间戳，
        // 否则每次初始化都会把所有槽位重盖成同一个 Date.now()，"第二次穿戴"看起来像
        // 把别的槽位的穿戴时间一起改了。
        if (template) {
          const previous = equipment.value[slot];
          // C3：只挂载已落库的实例；老档无实例时保持旧形状，
          // 实例在"首次附魔 / 首次穿戴"时惰性分配（DD §6.2），不在读档时凭空生成
          const savedInstance = savedInstances[slot];
          resolved[slot] = {
            item: template,
            equippedAt: previous?.item.id === itemId ? previous.equippedAt : Date.now(),
            ...(savedInstance ? { instance: savedInstance } : {}),
          };
        } else {
          missingTemplates.push({ slot, itemId });
        }
      }
      equipment.value = resolved;
      persistError.value = null;

      // P19-016 修复：读取上次落库的套装加成快照，作为读档 diff 的存档侧基线。
      // 读不到（旧存档 / 无装备记录）时保持 P9-006 旧口径：只按当前配置对齐基线。
      const savedSetBonuses = await equipmentDbService.getAppliedSetBonuses(characterId);
      appliedSetBonuses.value = savedSetBonuses ?? [];
      hasSavedSetBaseline.value = savedSetBonuses !== null;

      if (missingTemplates.length > 0) {
        // 上报使静默数据丢失可观测。此处刻意不把"已清空的槽位"回写 char_equipment：
        // 模板表可能因导入/同步暂时读不到条目，回写会把玩家装备记录永久清空。
        errorReporter.report(new Error(`装备模板缺失，${missingTemplates.length} 个槽位未加载`), 'manual', {
          context: '初始化装备时存档引用的装备模板缺失，槽位已按空处理（bonusStats 中的残留加成需人工核对）',
          characterId,
          missingTemplates,
        });
      }
    } catch (err) {
      // P15-201 修复：初始化失败清空装备状态（equipment + 模板 map + 套装配额），
      // 避免残留上一角色数据导致主 UI 以"新角色 + 旧装备"渲染；
      // 置错误标记供 UI 判断，并上抛交由上层（P15-1002 initError 错误态）统一处理。
      clearState();
      persistError.value = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      isLoading.value = false;
    }
  }

  /**
   * P15-201 修复：清空装备运行时状态（equipment 映射 + 模板 map + 套装配额）。
   *
   * 仅清理内存，不写 DB、不动角色 bonus —— 供初始化失败与登出/角色切换（GameBootstrap.dispose）
   * 复用，避免"新角色 + 旧装备"残留；持久化的装备数据仍归属各角色，重新登录会重新加载。
   */
  function clearState(): void {
    equipment.value = getDefaultEquipment();
    equipmentTemplates.value = new Map();
    appliedSetBonuses.value = [];
    hasSavedSetBaseline.value = false;
  }

  // ==================== 查询 ====================
  function getEquipment(): Record<EquipmentSlot, EquippedItem | null> {
    return { ...equipment.value };
  }
  function getEquippedItem(slot: EquipmentSlot): EquippedItem | null {
    const item = getEquipmentBySlot(equipment.value, slot);
    return item ? { ...item } : null;
  }
  function getEquipmentTemplate(itemId: string): EquipmentItem | null {
    return equipmentTemplates.value.get(itemId) || null;
  }

  // ==================== 模板管理 ====================
  // P15-211 修复：删除零调用方的 removeEquipmentTemplate（含 store 导出与对应测试）。
  // 装备模板的删除由后台配置管理经 config_equipment_items 表完成；
  // 运行时删除模板会让已穿戴该模板的角色槽位在下次加载时解析失败，
  // 该场景已由 initialize 的 P15-211 上报覆盖，无需保留第二条删除路径。
  function addEquipmentTemplate(item: EquipmentItem): void {
    equipmentTemplates.value.set(item.id, item);
    triggerRef(equipmentTemplates);
    equipmentDbService.saveEquipmentTemplate(item).catch(err => {
      console.error('[EquipmentStore] saveEquipmentTemplate 失败:', err);
      equipmentTemplates.value.delete(item.id);
      triggerRef(equipmentTemplates);
    });
  }

  // ==================== 重置 ====================
  // P15-214 修复：删除本层与 store.ts 分叉的第二套 reset 实现（两者全仓零生产调用方）。
  // 分叉风险：store 版经 reapplySetBonuses 移除套装加成、本层版按 appliedSetBonuses 快照直接移除，
  // 且只有本层版清空模板缓存，任一侧后续修补都会让另一侧静默带上旧行为。
  // 角色级运行时状态清理统一走 clearState（GameBootstrap.dispose 使用），
  // "卸下全部装备并落盘"的能力如确有需求，再按单一实现重新开放。

  return {
    // 状态
    equipment, equipmentTemplates, currentCharacterId, isLoading, persistError, appliedSetBonuses,
    hasSavedSetBaseline,
    // 计算属性
    totalStats, equippedCount, slotList, weaponSlots, armorSlots, activeSetBonuses,
    // C3：附魔战斗词条（第四来源）与槽位实例查询
    equippedEnchantModifiers,
    // 持久化
    persist,
    // 初始化 & 重置
    initialize, clearState,
    // 查询
    getEquipment, getEquippedItem, getEquipmentTemplate,
    // 模板管理
    addEquipmentTemplate,
    // 回调
    getInventoryCallbacks,
  };
}

export type EquipmentState = ReturnType<typeof useEquipmentState>;
