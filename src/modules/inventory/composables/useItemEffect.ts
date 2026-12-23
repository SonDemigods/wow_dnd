/**
 * @fileoverview 物品使用效果 Composable（P3-155 拆分自 store.ts）
 * @description 提供消耗品使用逻辑，包括效果应用和物品消耗。
 * @module inventory/composables
 */
import { useCharacterStore } from '@/modules/character';
import { errorReporter } from '@/utils/errorReport';
import { findItemIndex, computeStatBonus } from '../service';
import { hasCapability } from '@/modules/item';
import { computeItemHeal, computeItemManaRestore } from '@/utils/calculations';
import type { InventoryState } from './useInventoryState';

/**
 * 物品使用调用方声明（P16-004）
 *
 * 伤害型效果（physical_damage / magic_damage）不在背包侧结算，
 * 而由调用方负责施加（战斗侧 usePlayerItem）。因此"是否允许消耗伤害型物品"
 * 必须由调用方显式声明，不能对所有入口一律放行。
 */
export interface UseItemOptions {
  /**
   * 调用方是否会自行结算伤害型效果。
   * 仅战斗侧（combat 的 usePlayerItem）为 true；
   * 背包 UI 等非战斗入口保持缺省 false —— 否则攻击卷轴会被扣除
   * 却不产生任何伤害，还提示使用成功。
   */
  settleDamage?: boolean;
  /**
   * 调用方追加的治疗加成（百分点，P20-017）
   *
   * 面板 `healBonus` 由角色侧派生，背包侧本就能读到；但**套装治疗加成**
   * （`heal_bonus_*`，如圣骑士/德鲁伊 T1/T2/T3）只存在于战斗侧的
   * `setBonusHooks.setBonusModifiers`，背包侧无来源。
   * 原实现因此在战斗内喝药时套装治疗加成永久失效。现由战斗适配器显式下发，公式仍由
   * `computeItemHeal` 单点定义，避免战斗侧另算一套导致飘字与入血不符。
   */
  extraHealBonus?: number;
}

export function useItemEffect(state: InventoryState) {
  const { inventory, itemTemplates, currentCharacterId, persistInventory, logItemUsed } = state;

  /**
   * P15-981 修复：同角色使用物品 in-flight 标志（useItemAt 互斥保护）
   * useItemByIndex 连点两次均能通过前置校验，receiveHeal/changeMp 结算两次，
   * 而物品因 P14-403 身份校验只扣一件 → 白拿双倍回复。
   * 同角色使用物品串行化：结算期间重入直接拒绝（返回 false，由 UI 提示重试）。
   */
  let useInFlight = false;

  async function useItem(itemId: string, options?: UseItemOptions): Promise<boolean> {
    if (!currentCharacterId.value) return false;

    const idx = findItemIndex(inventory.value, itemId);
    if (idx === -1) return false;

    return useItemAt(idx, options);
  }

  /**
   * 使用指定槽位索引的堆叠（useItem / useItemByIndex 的共同核心逻辑）
   * P14-908 修复：useItemByIndex 原实现按索引取 itemId 后再查找第一个同 ID 堆叠，
   * 多组同 ID 堆叠时实际扣减与指定索引（用户点击项）错位，现直接按索引定位
   */
  async function useItemAt(index: number, options?: UseItemOptions): Promise<boolean> {
    // P15-981 修复：结算进行中的重入调用直接拒绝
    if (useInFlight) return false;
    useInFlight = true;
    try {
      return await applyItemAt(index, options);
    } finally {
      useInFlight = false;
    }
  }

  /** useItemAt 的无守卫内部实现（P15-981 拆出，仅由 useItemAt 守卫包装调用） */
  async function applyItemAt(index: number, options?: UseItemOptions): Promise<boolean> {
    if (!currentCharacterId.value) return false;

    const invItem = inventory.value[index];
    if (!invItem) return false;

    const itemTemplate = itemTemplates.value.get(invItem.itemId);
    if (!itemTemplate || !hasCapability(itemTemplate, 'usable')) return false;

    // P15-302 修复：装备类模板即便配置了 usable 能力（法杖主动技能等）也不得走"使用即消耗"通道，
    // 与 UI 侧仅对 kind==='consumable' 开放使用按钮的门控对齐；否则背包内的装备副本会被整槽销毁。
    // 装备的主动效果由战斗侧按"装备来源（index=-1）"施加，不经过背包消耗流程。
    if (itemTemplate.kind === 'equipment') {
      const reason = `装备类物品不可使用（会销毁物品）：${itemTemplate.id}`;
      errorReporter.report(new Error(reason), 'manual', {
        context: 'useItemAt 拒绝对 kind=equipment 的物品执行使用/消耗',
        itemId: itemTemplate.id, itemName: itemTemplate.name,
      });
      return false;
    }

    const characterStore = useCharacterStore();

    if (itemTemplate.levelRequirement && characterStore.level < itemTemplate.levelRequirement) {
      return false;
    }

    // P9-046 修复：遍历处理所有非 stat 效果（此前仅处理首个非 stat 效果）
    // P14-402 修复：先验证所有非 stat 效果是否可处理，再统一应用，避免部分效果应用后 return false 导致物品未消耗
    // P16-004：伤害型效果是否可由本次调用消耗，取决于调用方是否声明会自行结算
    const settleDamage = options?.settleDamage === true;
    const nonStatEffects = itemTemplate.kind === 'consumable'
      ? itemTemplate.effects.filter(e => e.type !== 'stat')
      : [];

    // 预校验：所有非 stat 效果必须为可处理的类型（同步，不产生任何 await）
    for (const effect of nonStatEffects) {
      const { type, value, percentValue } = effect;
      const isDamageType = type === 'physical_damage' || type === 'magic_damage';
      const isSupported =
        (type === 'health_restore' && typeof value === 'number' && (value > 0 || (percentValue && percentValue > 0))) ||
        (type === 'mana_restore' && typeof value === 'number' && (value > 0 || (percentValue && percentValue > 0))) ||
        // P15-001 修复：伤害型效果由调用方（战斗侧 usePlayerItem）结算施加，背包侧只负责消耗，
        // 预校验需放行，否则 P14-402 后攻击卷轴在任何入口都不可用。
        // P16-004 修复：放行必须限定调用方声明 settleDamage。原实现对所有入口无条件放行，
        // 战斗外在背包使用攻击卷轴会扣除物品、不结算任何伤害，还提示使用成功。
        (isDamageType && settleDamage);
      if (!isSupported) {
        if (import.meta.env.DEV) {
          console.warn(
            isDamageType
              // P16-004：伤害型效果只有在调用方声明会自行结算时才允许消耗
              ? `[InventoryStore] 消耗品 ${itemTemplate.id} (${itemTemplate.name}) 的效果类型 ${type} 需由调用方结算，` +
                '本次调用未声明 settleDamage，已阻止消耗（伤害型物品仅限战斗内使用）。'
              : `[InventoryStore] 消耗品 ${itemTemplate.id} (${itemTemplate.name}) 的效果类型 ${type} 未被处理，已阻止消耗。`
          );
        }
        return false;
      }
    }

    // P18-006 修复：消耗前置 —— 上述前置校验全部为同步操作（无任何 await），
    // 因此从这里到扣减落库之间不存在 P14-403 所防范的「槽位身份漂移」窗口，
    // 原消耗前的身份重校验已由「结构性保证」取代（等价恒真，故删除）。
    // 原实现把消耗放在所有效果结算（含 receiveHeal / changeMp / applyPotionBonus 多次 await）之后，
    // 身份校验不通过即 return false，但效果已生效且已落库、物品未扣，
    // await 窗口内任何命中同一 itemId 的背包写入（探索掉落、穿卸装备、整理背包、商店购买）
    // 都构成「白拿效果不扣物品」的可刷取漏洞，且与战斗侧 P15-001
    // 「先消耗、消耗失败即 return，再进结算管线」的收口口径相反。
    if (invItem.count > 1) {
      inventory.value = inventory.value.map((item, i) =>
        i === index ? { ...item, count: item.count - 1 } : item
      );
    } else {
      inventory.value = inventory.value.filter((_, i) => i !== index);
    }
    // 先落库再结算效果：即便效果结算被打断，也不会留下「效果已得、物品未扣」的状态
    await persistInventory();

    // 全部通过校验并完成消耗后统一应用效果
    // P20-017 修复：恢复量改由 `computeItemHeal` / `computeItemManaRestore` 单点计算。
    // 原实现只算「固定值 + 按上限百分比」而漏掉 healBonus，与战斗侧 usePlayerItem 的
    // 事件飘字（含 healBonus、漏 percentValue）互为两套口径，导致飘字虚报、
    // 面板治疗加成与套装 `heal_bonus_*` 对药水完全无效。
    const healBonusPercent = (characterStore.attributes.healBonus ?? 0) + (options?.extraHealBonus ?? 0);
    for (const effect of nonStatEffects) {
      const { type, value, percentValue } = effect;
      const numValue = typeof value === 'number' ? value : 0;
      if (type === 'health_restore') {
        await characterStore.receiveHeal(
          computeItemHeal(numValue, percentValue, characterStore.maxHp, healBonusPercent)
        );
      } else if (type === 'mana_restore') {
        await characterStore.changeMp(
          computeItemManaRestore(numValue, percentValue, characterStore.maxMana)
        );
      }
    }

    const statBonus = computeStatBonus(itemTemplate);
    if (statBonus && Object.keys(statBonus).length > 0) {
      if (hasCapability(itemTemplate, 'attribute_potion')) {
        await characterStore.applyPotionBonus(statBonus);
      } else {
        if (import.meta.env.DEV) {
          console.warn(
            `[InventoryStore] 消耗品 ${itemTemplate.id} (${itemTemplate.name}) 配置了 stat 效果，` +
            `使用时将永久叠加到 bonusStats。建议改为 buff 系统实现临时增益。`
          );
        }
        await characterStore.applyBonus(statBonus);
      }
    }

    // P9-054 修复：await 异步日志写入，避免 fire-and-forget
    await logItemUsed(itemTemplate.name);
    return true;
  }

  async function useItemByIndex(index: number, options?: UseItemOptions): Promise<boolean> {
    if (index < 0 || index >= inventory.value.length) return false;
    // P14-908 修复：直接对指定索引的堆叠执行使用逻辑，不再转 itemId 后回退到第一个同 ID 堆叠
    return useItemAt(index, options);
  }

  return { useItem, useItemByIndex };
}
