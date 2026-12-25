/**
 * @fileoverview 附魔 / 分解运行时 Store（C3 / DES-010 / DES-011）
 *
 * 职责：
 * - 加载两张配置表到内存（附魔条目、分解规则）；
 * - 按**槽位**执行附魔 / 分解，保证"扣凭据 + 写附魔 + 扣金币 + 落库"原子；
 * - 同一条目操作进行中拒绝二次提交（防连点）；
 * - 只经 `inventoryStore.commitItems` 整表提交，禁止逐条 add/remove（DD §8.1）。
 *
 * 边界：本 Store 不做需求/方案判断，全部数值来自配置与 `enchant/config.ts` 参数。
 */
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useInventoryStore } from '@/modules/inventory';
import { useEquipmentStore } from '@/modules/equipment';
import { useCharacterStore } from '@/modules/character';
import { useLogStore, generateLogId } from '@/modules/log';
import { eventBus, GameEvents } from '@/modules/bus';
import { defaultRng } from '@/utils/rng';
import { errorReporter } from '@/utils/errorReport';
import { computeRaritySellPrice } from '@/config/inventory';
import { INVENTORY_SIZE, MAX_STACK, RARITY_ORDER } from '@/modules/inventory/service';
import { ALL_EQUIPMENT_SLOTS } from '@/modules/equipment';
import type { Item } from '@/modules/item';
import type { InventoryItem } from '@/modules/inventory';
import { enchantDbService } from './db';
import {
  buildEnchantInstance,
  canDeconstruct,
  canEnchant,
  computeDeconstructYield,
  ensureInstanceId,
  generateInstanceId,
  rollEnchant,
} from './service';
import { messageFor } from './messages';
import type {
  BatchDeconstructResult,
  DeconstructActionResult,
  DeconstructPreview,
  DeconstructRule,
  EnchantActionResult,
  EnchantDefinition,
  EnchantErrorCode,
  EnchantInstance,
} from './types';

/** 附魔成功的实付成本（凭据可实现售价 + 金币），用于 DQ-009 出售溢价 */
function enchantCostPaid(credential: Item | undefined, goldCost: number): number {
  const credentialValue = credential ? computeRaritySellPrice(credential.value, credential.rarity) : 0;
  return credentialValue + Math.max(0, goldCost);
}

/**
 * 把产物按堆叠规则写入背包数组（原地修改）
 *
 * @returns 是否全部装下（false 表示容量不足，调用方必须回滚）
 */
function appendYields(
  target: InventoryItem[],
  yields: ReadonlyArray<{ itemId: string; count: number }>,
  templates: ReadonlyMap<string, Item>,
): boolean {
  for (const entry of yields) {
    const template = templates.get(entry.itemId);
    const maxStack = (() => {
      const value = (template as { maxStack?: number } | undefined)?.maxStack;
      return typeof value === 'number' && value > 0 ? value : MAX_STACK;
    })();
    let remaining = entry.count;
    // 先并入已有未满堆
    for (let i = 0; i < target.length && remaining > 0; i++) {
      const slot = target[i];
      if (slot.itemId !== entry.itemId || slot.instanceId) continue;
      if (slot.count >= maxStack) continue;
      const delta = Math.min(maxStack - slot.count, remaining);
      target[i] = { ...slot, count: slot.count + delta };
      remaining -= delta;
    }
    // 再开新格
    while (remaining > 0) {
      if (target.length >= INVENTORY_SIZE) return false;
      const delta = Math.min(maxStack, remaining);
      target.push({ itemId: entry.itemId, count: delta });
      remaining -= delta;
    }
  }
  return true;
}

/** 删除指定槽位的 1 个凭据（原地修改） */
function consumeOne(target: InventoryItem[], itemId: string): boolean {
  const index = target.findIndex(entry => entry.itemId === itemId && entry.count > 0);
  if (index < 0) return false;
  const slot = target[index];
  if (slot.count > 1) {
    target[index] = { ...slot, count: slot.count - 1 };
  } else {
    target.splice(index, 1);
  }
  return true;
}

export const useEnchantStore = defineStore('enchant', () => {
  const inventoryStore = useInventoryStore();
  const equipmentStore = useEquipmentStore();
  const characterStore = useCharacterStore();

  const definitions = ref<EnchantDefinition[]>([]);
  const deconstructRules = ref<DeconstructRule[]>([]);
  const isLoaded = ref(false);
  /** 进行中的操作键（`${characterId}:${index}`），防连点 */
  const pendingKeys = ref<Set<string>>(new Set());

  const definitionMap = computed(() => new Map(definitions.value.map(def => [def.id, def])));
  const ruleMap = computed(() => new Map(deconstructRules.value.map(rule => [rule.id, rule])));

  /** 背包物品模板表 */
  const itemTemplates = computed<ReadonlyMap<string, Item>>(() => inventoryStore.itemTemplates);

  /** 已附魔装备数量（UI 角标） */
  const enchantedCount = computed(
    () => inventoryStore.inventory.filter(entry => entry.enchant).length
      + ALL_EQUIPMENT_SLOTS.filter(slot => equipmentStore.equipment[slot]?.instance?.enchant).length,
  );

  /** 附魔 / 分解配置加载（幂等） */
  async function loadConfig(): Promise<void> {
    if (isLoaded.value) return;
    const [defs, rules] = await Promise.all([
      enchantDbService.getEnchantDefinitions(),
      enchantDbService.getDeconstructRules(),
    ]);
    definitions.value = defs;
    deconstructRules.value = rules;
    isLoaded.value = true;
  }

  /** 角色内已占用的实例 ID（含背包 + 装备槽） */
  function collectInstanceIds(): Set<string> {
    const taken = new Set<string>();
    for (const entry of inventoryStore.inventory) {
      if (entry.instanceId) taken.add(entry.instanceId);
    }
    for (const slot of ALL_EQUIPMENT_SLOTS) {
      const id = equipmentStore.equipment[slot]?.instance?.instanceId;
      if (id) taken.add(id);
    }
    return taken;
  }

  /**
   * 条目是否正被穿戴（只认实例 ID，不再按 itemId 兜底）
   *
   * BUG-001：旧实现“条目无 instanceId 时退回 itemId 比对”会把老档（槽位无 instance、
   * 背包无 instance）里的同名第二件误判为已穿戴，导致附魔/分解被 E_ITEM_EQUIPPED 拒绝。
   * 穿戴链路本身是「从背包取件后移入槽位」（`equipItem` 先 `removeItem`），
   * 因此背包里剩下的同 itemId 条目必然是另一件；没有 instanceId 就无法证明是同一件，
   * 一律按“未穿戴”处理。
   */
  function isEquipped(entry: InventoryItem): boolean {
    if (!entry.instanceId) return false;
    for (const slot of ALL_EQUIPMENT_SLOTS) {
      if (equipmentStore.equipment[slot]?.instance?.instanceId === entry.instanceId) return true;
    }
    return false;
  }

  /** 背包内某物品总数 */
  function countItem(itemId: string): number {
    return inventoryStore.inventory.reduce(
      (sum, entry) => sum + (entry.itemId === itemId ? entry.count : 0),
      0,
    );
  }

  /**
   * 附魔（按背包槽位，DES-010）
   *
   * 失败也扣凭据（REQ-002-7）；金币只在成功时扣（REQ-005-4）。
   *
   * @param index - 目标装备在背包中的槽位
   * @param defId - 附魔条目 ID
   */
  async function enchantByIndex(index: number, defId: string): Promise<EnchantActionResult> {
    const characterId = characterStore.currentCharacterId ?? null;
    const entry = inventoryStore.getEntryAt(index);
    const template = entry ? itemTemplates.value.get(entry.itemId) : undefined;
    const def = definitionMap.value.get(defId) ?? null;

    if (!entry || !template) {
      return { ok: false, code: 'E_ITEM_NOT_IN_INVENTORY', message: messageFor('E_ITEM_NOT_IN_INVENTORY') };
    }
    const check = canEnchant(template, def, {
      characterId,
      isEquipped: isEquipped(entry),
      credentialCount: def ? countItem(def.credentialItemId) : 0,
      gold: characterStore.gold,
    });
    if (!check.ok || !def) {
      return { ok: false, code: check.code ?? 'E_ENCHANT_NOT_ALLOWED', message: check.message };
    }

    // 防连点键固定在背包槽位：附魔成功会现场分配 instanceId，
    // 若用实例 ID 做键，第二笔会因实例已变化而绕过守卫。
    // BUG-004：键必须以当前角色为前缀（DD §5.7、REQ-015-3），切角色后互不影响。
    const key = `${characterId}:${index}`;
    if (pendingKeys.value.has(key)) {
      return { ok: false, code: 'E_OPERATION_IN_PROGRESS', message: messageFor('E_OPERATION_IN_PROGRESS') };
    }
    pendingKeys.value.add(key);
    pendingKeys.value = new Set(pendingKeys.value);

    try {
      const success = rollEnchant(def.successRate, defaultRng);
      const credential = itemTemplates.value.get(def.credentialItemId);
      const costPaid = enchantCostPaid(credential, def.goldCost);
      const before = inventoryStore.inventory.map(item => ({ ...item }));
      const next = before.map(item => ({ ...item }));
      const target = next[index];

      let enchant: EnchantInstance | null = null;
      if (success) {
        const taken = collectInstanceIds();
        const instanceId = ensureInstanceId(target.instanceId, taken);
        enchant = buildEnchantInstance(def, costPaid, Date.now());
        next[index] = { ...target, instanceId, enchant };
      }
      if (!consumeOne(next, def.credentialItemId)) {
        return { ok: false, code: 'E_ENCHANT_MATERIAL_MISSING', message: messageFor('E_ENCHANT_MATERIAL_MISSING') };
      }

      const committed = await inventoryStore.commitItems(next);
      if (!committed) {
        return { ok: false, code: 'E_NO_CHARACTER', message: messageFor('E_NO_CHARACTER') };
      }

      if (success) {
        const paid = await characterStore.spendGold(def.goldCost);
        if (!paid) {
          // 金币校验在入口已通过，这里是并发扣款失败：整笔回滚（含凭据），不留半成品
          await inventoryStore.commitItems(before);
          await inventoryStore.flushPersist();
          return { ok: false, code: 'E_ENCHANT_GOLD_NOT_ENOUGH', message: messageFor('E_ENCHANT_GOLD_NOT_ENOUGH') };
        }
        useLogStore().addLogEntry({
          id: generateLogId(),
          timestamp: Date.now(),
          type: 'item',
          message: `附魔成功：${template.name} → ${def.name}（消耗 ${def.credentialItemId} ×1、${def.goldCost} 金币）`,
          icon: def.icon,
        });
        eventBus.emit(GameEvents.ENCHANT_COMPLETED, {
          characterId: characterId!,
          itemId: entry.itemId,
          defId: def.id,
          success: true,
          goldCost: def.goldCost,
          credentialItemId: def.credentialItemId,
        });
        return { ok: true, enchant: enchant!, cost: { credentialItemId: def.credentialItemId, gold: def.goldCost } };
      }

      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'item',
        message: `附魔失败：${template.name}（${def.name}），损失 ${def.credentialItemId} ×1`,
        icon: 'game-icons:broken-scroll',
      });
      eventBus.emit(GameEvents.ENCHANT_COMPLETED, {
        characterId: characterId!,
        itemId: entry.itemId,
        defId: def.id,
        success: false,
        goldCost: 0,
        credentialItemId: def.credentialItemId,
      });
      return {
        ok: false,
        code: 'E_ENCHANT_ROLL_FAILED',
        message: messageFor('E_ENCHANT_ROLL_FAILED'),
        loss: { credentialItemId: def.credentialItemId, count: 1 },
      };
    } catch (error) {
      errorReporter.report(error, 'manual', { context: '附魔执行异常', index, defId });
      return { ok: false, code: 'E_PERSIST_FAILED', message: messageFor('E_PERSIST_FAILED') };
    } finally {
      pendingKeys.value.delete(key);
      pendingKeys.value = new Set(pendingKeys.value);
    }
  }

  /** 分解预览（UI 二次确认用；不做任何写操作） */
  function previewDeconstructAt(index: number): DeconstructPreview | null {
    const entry = inventoryStore.getEntryAt(index);
    const template = entry ? itemTemplates.value.get(entry.itemId) : undefined;
    if (!entry || !template || template.kind !== 'equipment') return null;
    const rule = ruleMap.value.get(template.rarity) ?? null;
    if (!rule) return null;
    return computeDeconstructYield(template, rule, itemTemplates.value);
  }

  /**
   * 分解（按背包槽位，DES-011）
   *
   * 原子性：先在内存算出"移除装备 + 写入产物"的最终数组，再整表提交；
   * 容量按产物将占用的槽位（含堆叠）预检，不足直接拒绝，不留中间态。
   */
  async function deconstructByIndex(index: number): Promise<DeconstructActionResult> {
    const characterId = characterStore.currentCharacterId ?? null;
    if (!characterId) {
      return { ok: false, code: 'E_NO_CHARACTER', message: messageFor('E_NO_CHARACTER') };
    }
    const entry = inventoryStore.getEntryAt(index);
    const template = entry ? itemTemplates.value.get(entry.itemId) : undefined;
    if (!entry || !template) {
      return { ok: false, code: 'E_ITEM_NOT_IN_INVENTORY', message: messageFor('E_ITEM_NOT_IN_INVENTORY') };
    }
    const rule = ruleMap.value.get(template.rarity) ?? null;
    const check = canDeconstruct(template, rule, { isEquipped: isEquipped(entry) });
    if (!check.ok || !rule) {
      return { ok: false, code: check.code ?? 'E_DECONSTRUCT_RULE_MISSING', message: check.message };
    }
    if (template.kind !== 'equipment') {
      return { ok: false, code: 'E_DECONSTRUCT_NOT_ALLOWED', message: messageFor('E_DECONSTRUCT_NOT_ALLOWED') };
    }

    // 与附魔同口径：防连点键固定背包槽位，且以当前角色为前缀（BUG-004 / DD §5.7）
    const key = `${characterId}:${index}`;
    if (pendingKeys.value.has(key)) {
      return { ok: false, code: 'E_OPERATION_IN_PROGRESS', message: messageFor('E_OPERATION_IN_PROGRESS') };
    }
    pendingKeys.value.add(key);
    pendingKeys.value = new Set(pendingKeys.value);

    try {
      const { yields } = computeDeconstructYield(template, rule, itemTemplates.value);
      if (yields.length === 0) {
        return { ok: false, code: 'E_DECONSTRUCT_RULE_MISSING', message: messageFor('E_DECONSTRUCT_RULE_MISSING') };
      }
      const before = inventoryStore.inventory.map(item => ({ ...item }));
      const next = before.filter((_, i) => i !== index);
      if (!appendYields(next, yields, itemTemplates.value)) {
        return { ok: false, code: 'E_INVENTORY_FULL', message: messageFor('E_INVENTORY_FULL') };
      }
      const committed = await inventoryStore.commitItems(next);
      if (!committed) {
        return { ok: false, code: 'E_PERSIST_FAILED', message: messageFor('E_PERSIST_FAILED') };
      }

      const yieldText = yields
        .map(y => `${itemTemplates.value.get(y.itemId)?.name ?? y.itemId} ×${y.count}`)
        .join('、');
      useLogStore().addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'item',
        message: `分解了：${template.name}，获得 ${yieldText}`,
        icon: 'game-icons:mining',
      });
      eventBus.emit(GameEvents.DECONSTRUCT_COMPLETED, {
        characterId,
        itemId: entry.itemId,
        yields,
        lostEnchantDefId: entry.enchant?.defId,
      });
      return { ok: true, yields, lostEnchant: entry.enchant ?? null };
    } catch (error) {
      errorReporter.report(error, 'manual', { context: '分解执行异常', index });
      return { ok: false, code: 'E_PERSIST_FAILED', message: messageFor('E_PERSIST_FAILED') };
    } finally {
      pendingKeys.value.delete(key);
      pendingKeys.value = new Set(pendingKeys.value);
    }
  }

  /**
   * 批量分解（REQ-019，P2）
   *
   * 逐件结算：单件失败不影响其它件，返回成功/失败计数与逐件原因。
   * 索引按降序处理，避免删除造成的前移错位。
   */
  async function batchDeconstruct(indices: readonly number[]): Promise<BatchDeconstructResult> {
    const result: BatchDeconstructResult = {
      successCount: 0,
      failureCount: 0,
      successes: [],
      failures: [],
    };
    const ordered = [...new Set(indices)].sort((a, b) => b - a);
    for (const index of ordered) {
      const outcome = await deconstructByIndex(index);
      if (outcome.ok) {
        result.successCount += 1;
        result.successes.push(outcome.yields);
      } else {
        result.failureCount += 1;
        result.failures.push({ index, code: outcome.code, message: outcome.message });
      }
    }
    return result;
  }

  /** 可附魔的背包条目（含槽位下标，UI 列表用） */
  const enchantableEntries = computed(() => {
    return inventoryStore.inventory
      .map((entry, index) => ({ entry, index, item: itemTemplates.value.get(entry.itemId) }))
      .filter(({ item }) => item?.kind === 'equipment' && item.capabilities.includes('enchantable'))
      .map(({ entry, index, item }) => ({
        index,
        item: item!,
        enchant: entry.enchant ?? null,
        instanceId: entry.instanceId,
      }));
  });

  /** 可分解的背包条目（含槽位下标） */
  const deconstructableEntries = computed(() => {
    return inventoryStore.inventory
      .map((entry, index) => ({ entry, index, item: itemTemplates.value.get(entry.itemId) }))
      .filter(({ item }) => item?.kind === 'equipment' && item.capabilities.includes('deconstructable'))
      .map(({ entry, index, item }) => ({
        index,
        item: item!,
        enchant: entry.enchant ?? null,
        rarityRank: RARITY_ORDER[item!.rarity],
      }));
  });

  /** 当前条目可用的附魔（门槛过滤，未启用不出现） */
  function availableDefinitions(entryIndex: number): EnchantDefinition[] {
    const entry = inventoryStore.getEntryAt(entryIndex);
    const template = entry ? itemTemplates.value.get(entry.itemId) : undefined;
    if (!template || template.kind !== 'equipment') return [];
    return definitions.value.filter(def =>
      def.enabled
      && RARITY_ORDER[template.rarity] >= RARITY_ORDER[def.minRarity]
      && (template.levelRequirement ?? 0) >= (def.minLevel ?? 0),
    );
  }

  /**
   * 判断操作键是否进行中（UI 禁用按钮）
   *
   * 与执行侧同键：`${characterId}:${index}`（BUG-004 / DD §5.7）。
   */
  function isPending(index: number): boolean {
    return pendingKeys.value.has(`${characterStore.currentCharacterId}:${index}`);
  }

  return {
    definitions,
    deconstructRules,
    isLoaded,
    definitionMap,
    ruleMap,
    enchantedCount,
    enchantableEntries,
    deconstructableEntries,
    loadConfig,
    enchantByIndex,
    deconstructByIndex,
    previewDeconstructAt,
    availableDefinitions,
    batchDeconstruct,
    isPending,
    countItem,
    isEquipped,
    generateInstanceId,
  };
});

export type EnchantState = ReturnType<typeof useEnchantStore>;
export type { EnchantErrorCode };
