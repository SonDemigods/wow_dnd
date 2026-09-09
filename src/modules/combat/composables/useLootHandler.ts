/**
 * @fileoverview 战利品处理 Composable（QA-9 拆分自 usePlayerAction.ts）
 *
 * 承载 handleLoot 函数的掉落判定与背包入袋逻辑：
 *   - Boss 敌人使用自身 inline drops（独立掉落池）
 *   - 普通怪物使用区域掉落池（AreaLootPool）按稀有度权重随机掉落
 *   - DB-4：通过注入 Rng 支持确定性 RNG（用于测试与回放）
 *   - P2-4：校验 maxAmount >= minAmount，防止配置错误产生负数掉落数量
 *   - P2-2：检查 addItem 返回值，背包满时通过 EventBus 发射 INVENTORY_FULL 事件
 *   - BIZ-11：使用物品名称而非 itemId，与冒险日志保持一致
 *
 * 仅依赖 log（战斗日志）与 ctx（背包/冒险日志），无需 state/initiative/endCombat。
 */
import type { EnemyInstance } from '@/modules/enemy';
import type { ICombatContext } from '../combatContext';
import type { AreaLootPool } from '@/modules/exploration/types';
import type { ItemRarity } from '@/modules/item/types';
import { eventBus, GameEvents } from '@/modules/bus';
import { generateLogId } from '@/modules/log';
import { defaultRng, type Rng } from '@/utils/rng';
import type { useCombatLog } from './useCombatLog';
import {
  MONSTER_DROP_CHANCE,
  DROP_CATEGORY_WEIGHTS,
  RARITY_WEIGHTS_BY_BRACKET,
  getRarityBracket,
  CONSUMABLE_DROP_AMOUNT,
  MATERIAL_DROP_AMOUNT,
} from '@/config/loot';

/** 加权随机选择辅助函数 */
function weightedPick<T>(items: Array<{ value: T; weight: number }>, rng: Rng): T {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let r = rng.next() * total;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item.value;
  }
  return items[items.length - 1].value;
}

/**
 * 普通怪物掉落 roll：从区域掉落池中按稀有度权重随机选取
 * @returns 掉落结果，或 null 表示本次不掉落
 */
function rollMonsterDrop(
  pool: AreaLootPool,
  rng: Rng,
): { itemId: string; amount: number } | null {
  if (!rng.bool(MONSTER_DROP_CHANCE)) return null;

  // 收集可用类别
  const available: Array<{ value: string; weight: number }> = [];
  if (pool.consumables.length > 0)
    available.push({ value: 'consumable', weight: DROP_CATEGORY_WEIGHTS.consumable });
  if (pool.materials.length > 0)
    available.push({ value: 'material', weight: DROP_CATEGORY_WEIGHTS.material });

  const allEquip = Object.values(pool.equipmentByRarity).flatMap(v => v ?? []);
  if (allEquip.length > 0)
    available.push({ value: 'equipment', weight: DROP_CATEGORY_WEIGHTS.equipment });

  if (available.length === 0) return null;

  const category = weightedPick(available, rng);

  if (category === 'consumable') {
    const itemId = rng.pick(pool.consumables);
    const amount = rng.int(CONSUMABLE_DROP_AMOUNT.min, CONSUMABLE_DROP_AMOUNT.max);
    return { itemId, amount };
  }

  if (category === 'material') {
    const itemId = rng.pick(pool.materials);
    const amount = rng.int(MATERIAL_DROP_AMOUNT.min, MATERIAL_DROP_AMOUNT.max);
    return { itemId, amount };
  }

  // equipment: 按稀有度权重选择
  const bracket = getRarityBracket(pool.areaLevel);
  // P14-206 修复：未知 bracket 时 RARITY_WEIGHTS_BY_BRACKET[bracket] 为 undefined，Object.entries(undefined) 崩溃
  const rarityWeights = RARITY_WEIGHTS_BY_BRACKET[bracket];
  if (!rarityWeights) {
    const itemId = rng.pick(allEquip);
    return { itemId, amount: 1 };
  }

  const availableRarities = Object.entries(rarityWeights)
    .filter(([rarity, weight]) => weight! > 0 && (pool.equipmentByRarity[rarity]?.length ?? 0) > 0)
    .map(([rarity, weight]) => ({ value: rarity as ItemRarity, weight: weight! }));

  if (availableRarities.length === 0) {
    // 回退：从所有可用装备中随机选
    const itemId = rng.pick(allEquip);
    return { itemId, amount: 1 };
  }

  const rarity = weightedPick(availableRarities, rng);
  const itemId = rng.pick(pool.equipmentByRarity[rarity]!);
  return { itemId, amount: 1 };
}

export function useLootHandler(
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 inventory.getItemInfo；写 inventory.addItem、log.addLogEntry）
  ctx: ICombatContext,
) {
  const { addCombatLog } = log;

  /**
   * 将物品入袋并记录日志（Boss drops 和怪物 roll 共用）
   */
  function addItemToInventory(e: EnemyInstance, itemId: string, amount: number): void {
    const itemInfo = ctx.inventory.getItemInfo(itemId);
    if (itemInfo) {
      // P2-2：检查 addItem 返回值，背包满时提示玩家
      const actualAmount = ctx.inventory.addItem(itemId, amount);
      if (actualAmount < amount) {
        eventBus.emit(GameEvents.INVENTORY_FULL, {
          itemName: itemInfo.name,
          actualAmount,
          expectedAmount: amount,
        });
      }

      // BIZ-11：使用物品名称而非 itemId，与冒险日志保持一致
      const itemName = itemInfo.name || itemId;
      addCombatLog({
        actorType: 'system',
        actorId: 'system',
        actorName: '系统',
        eventType: 'combat_item',
        isCrit: false,
        isDodge: false,
        message: `获得物品 ${itemName} x${actualAmount}！`
      });

      ctx.log.addLogEntry({
        id: generateLogId(),
        timestamp: Date.now(),
        type: 'item',
        message: `从 ${e.name} 获得 ${itemName} x${actualAmount}`,
        icon: 'game-icons:backpack'
      });
    } else {
      // P8-104 修复：掉落物品模板缺失时记录告警，避免静默丢弃
      addCombatLog({
        actorType: 'system',
        actorId: 'system',
        actorName: '系统',
        eventType: 'combat_item',
        isCrit: false,
        isDodge: false,
        message: `掉落物品模板缺失：${itemId}`,
      });
    }
  }

  /**
   * 处理 Boss / 静态 drops 的掉落（逐项概率判定）
   */
  function handleEnemyDrops(e: EnemyInstance, rng: Rng): void {
    e.drops?.forEach(drop => {
      if (rng.bool(drop.dropRate)) {
        // P2-4：校验 maxAmount >= minAmount，防止配置错误产生负数掉落数量
        const span = Math.max(0, drop.maxAmount - drop.minAmount);
        const amount = rng.int(drop.minAmount, drop.minAmount + span);
        if (amount <= 0) return;

        addItemToInventory(e, drop.itemId, amount);
      }
    });
  }

  /**
   * 处理掉落
   *
   * Boss 敌人使用自身 drops（独立掉落池），普通怪物使用区域掉落池 roll。
   *
   * @param e - 敌人数据
   * @param lootPool - 区域掉落池（普通怪物用），为 null 时非 Boss 不掉落
   * @param rng - 随机数生成器，默认使用 defaultRng（DB-4 修复：支持注入确定性 RNG 用于测试与回放）
   */
  function handleLoot(
    e: EnemyInstance,
    lootPool: AreaLootPool | null = null,
    rng: Rng = defaultRng,
  ): void {
    if (e.isBoss) {
      // Boss: 使用敌人自身的 drops 掉落池
      handleEnemyDrops(e, rng);
    } else if (lootPool) {
      // 普通怪物: 从区域掉落池 roll
      const drop = rollMonsterDrop(lootPool, rng);
      if (!drop) return;
      addItemToInventory(e, drop.itemId, drop.amount);
    }
    // 无 lootPool 且非 Boss（如控制台 spawn）：不掉落
  }

  return { handleLoot };
}
