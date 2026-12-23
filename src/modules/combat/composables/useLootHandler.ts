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
 *   - P20-014：Boss 机制召唤物 / 分裂体不参与任何掉落结算
 *   - P20-030：满包差额按物品价值折现为金币，且不再对玩家谎报「获得物品 x0！」
 *   - P20-027：入袋结果同步记入 `state.combatLoot`（结算面板列战利品明细）
 *   - P21-013 / P21-015：入袋前统一走可穿戴门禁（等级 + 职业），穿不上的装备不进背包
 *
 * 依赖 log（战斗日志）、ctx（背包/冒险日志）与可选的 `combatLoot` 收集器，
 * 无需 initiative/endCombat。
 */
import type { EnemyInstance } from '@/modules/enemy';
import { isMechanicSummon } from '@/modules/enemy';
import type { ICombatContext } from '../combatContext';
import type { AreaLootPool } from '@/modules/exploration';
import type { ItemRarity } from '@/modules/item';
import { eventBus, GameEvents } from '@/modules/bus';
import { checkEquipWearable } from '@/modules/equipment';
import { generateLogId } from '@/modules/log';
import { defaultRng, type Rng } from '@/utils/rng';
import type { useCombatLog } from './useCombatLog';
import type { useCombatState } from './useCombatState';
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
 * 普通怪物掉落 roll：从区域掉落池按稀有度权重随机选取
 *
 * P21-013 / 015：`canReceive` 为入袋前门禁（等级 + 职业），取池时即剔除玩家用不上的条目。
 * 区域池在进区 / 读档时求值，战斗内的等级变化只能在此刻兜住，避免"取池口径"与
 * "穿戴口径"分叉（与 Boss inline drops 共用同一个 `canReceive`）。
 *
 * @returns 掉落结果，或 null 表示本次不掉落
 */
function rollMonsterDrop(
  pool: AreaLootPool,
  rng: Rng,
  canReceive: (itemId: string) => boolean,
): { itemId: string; amount: number } | null {
  if (!rng.bool(MONSTER_DROP_CHANCE)) return null;

  // P21-013 / 015：先按门禁过滤出本次可入袋的候选集，再做类别 / 稀有度加权，
  // 使权重天然按剩余候选归一化（不会因某稀有度全被过滤而空转到"不掉落"）
  const consumables = pool.consumables.filter(canReceive);
  const materials = pool.materials.filter(canReceive);
  const equipmentByRarity: Record<string, string[]> = {};
  for (const [rarity, ids] of Object.entries(pool.equipmentByRarity)) {
    const kept = (ids ?? []).filter(canReceive);
    if (kept.length > 0) equipmentByRarity[rarity] = kept;
  }

  // 收集可用类别
  const available: Array<{ value: string; weight: number }> = [];
  if (consumables.length > 0)
    available.push({ value: 'consumable', weight: DROP_CATEGORY_WEIGHTS.consumable });
  if (materials.length > 0)
    available.push({ value: 'material', weight: DROP_CATEGORY_WEIGHTS.material });

  const allEquip = Object.values(equipmentByRarity).flatMap(v => v ?? []);
  if (allEquip.length > 0)
    available.push({ value: 'equipment', weight: DROP_CATEGORY_WEIGHTS.equipment });

  if (available.length === 0) return null;

  const category = weightedPick(available, rng);

  if (category === 'consumable') {
    const itemId = rng.pick(consumables);
    const amount = rng.int(CONSUMABLE_DROP_AMOUNT.min, CONSUMABLE_DROP_AMOUNT.max);
    return { itemId, amount };
  }

  if (category === 'material') {
    const itemId = rng.pick(materials);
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
    .filter(([rarity, weight]) => weight! > 0 && (equipmentByRarity[rarity]?.length ?? 0) > 0)
    .map(([rarity, weight]) => ({ value: rarity as ItemRarity, weight: weight! }));

  if (availableRarities.length === 0) {
    // 回退：从所有可用装备中随机选
    const itemId = rng.pick(allEquip);
    return { itemId, amount: 1 };
  }

  const rarity = weightedPick(availableRarities, rng);
  const itemId = rng.pick(equipmentByRarity[rarity]!);
  return { itemId, amount: 1 };
}

export function useLootHandler(
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 inventory.getItemInfo；写 inventory.addItem、log.addLogEntry）
  ctx: ICombatContext,
  /**
   * P20-027：本局战利品明细收集器（结算面板用）。
   * 只取 `combatLoot` 一个字段，避免把整个战斗状态灌进本 composable；
   * 省略时不记录（战斗外的掉落结算与既有单测口径）。
   */
  state?: Pick<ReturnType<typeof useCombatState>, 'combatLoot'>,
) {
  const { addCombatLog } = log;

  /**
   * 将物品入袋并记录日志（Boss drops 和怪物 roll 共用）
   *
   * P20-030 修复：满包不再"蒸发 + 谎报"。
   * - 旧口径无论实际入包多少都写「获得物品 X x{actualAmount}！」，`actualAmount = 0`
   *   时等于对玩家谎报；且未入包部分无任何补偿，稀有 Boss 件（如 `rune_carved_sword`，
   *   dropRate 0.15）撞满包即永久消失。
   * - 新口径：① 只在 `actualAmount > 0` 时记「获得物品」日志（数量按实收）；
   *   ② 差额按物品价值折现为金币（与探索宝箱 `grantFallbackReward` 的"折现兜底"同法），
   *   并记一条「背包已满」日志，玩家可从冒险日志追损；
   *   ③ `INVENTORY_FULL` 仍按原口径发射（toast 显示 x/y）。
   *
   * 折现金币走 `ctx.character.gainGold`：该 Action 先同步改内存再 `await persistCharacter()`，
   * 故此处 `void` 调用不会丢账（与 `endCombat` 对 handleDeath 的既有处理一致）。
   */
  function addItemToInventory(e: EnemyInstance, itemId: string, amount: number): void {
    const itemInfo = ctx.inventory.getItemInfo(itemId);
    if (itemInfo) {
      // P2-2：检查 addItem 返回值，背包满时提示玩家
      const actualAmount = ctx.inventory.addItem(itemId, amount);
      // 兜底不回显物品 ID（英文内部键不得进玩家日志）
      const itemName = itemInfo.name || '未知物品';

      // BIZ-11：使用物品名称而非 itemId，与冒险日志保持一致
      // P20-030：一件也没入包时不再写「获得物品 x0！」
      if (actualAmount > 0) {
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
      }

      const lostAmount = amount - actualAmount;
      // P20-030：未入包部分按物品价值折现，避免掉落永久蒸发
      const salvageGold = lostAmount > 0 ? Math.max(0, (itemInfo.value || 0) * lostAmount) : 0;
      if (lostAmount > 0) {
        eventBus.emit(GameEvents.INVENTORY_FULL, {
          itemName,
          actualAmount,
          expectedAmount: amount,
        });

        if (salvageGold > 0) void ctx.character.gainGold(salvageGold);
        const salvageText = salvageGold > 0 ? `，已折现为 ${salvageGold} 金币` : '';

        addCombatLog({
          actorType: 'system',
          actorId: 'system',
          actorName: '系统',
          eventType: 'combat_item',
          isCrit: false,
          isDodge: false,
          message: `背包已满，${itemName} x${lostAmount} 未能入包${salvageText}`
        });

        ctx.log.addLogEntry({
          id: generateLogId(),
          timestamp: Date.now(),
          type: 'item',
          message: `${e.name} 掉落的 ${itemName} x${lostAmount} 因背包已满未能入包${salvageText}`,
          icon: 'game-icons:backpack'
        });
      }

      // P20-027：入袋结果同步记入本局战利品明细，供结算面板列条目
      // （模板缺失分支不记录：那是配置缺陷，已在战斗日志告警，列给玩家只会是「未知物品」）
      state?.combatLoot.value.push({
        id: generateLogId(),
        itemId,
        itemName,
        sourceName: e.name,
        amount: actualAmount,
        lostAmount,
        salvageGold,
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
   * P21-013 / 015：入袋前门禁 —— 本职业永久穿不上的装备不进背包
   *
   * 判据走 `equipment.checkEquipWearable` 单源，与穿戴门禁、区域取池三处同口径。
   *
   * 口径（2026-11-25 决策）：**掉落等级只跟地图等级绑定，与角色等级无关**，
   * 故本门禁刻意只判职业、不传 `level`。玩家越级挑战高级区域时掉到高出自己穿戴
   * 等级的装备是越级收益（留着等升级或卖店），穿戴侧仍会逐条拒绝并回传中文原因。
   * 保留的部分：职业限制（全库 221 件带 `classRestriction`）——猎人拿战士套装件
   * 在任何等级都穿不上，属纯垃圾而非收益。
   *
   * 门禁在**掷骰之后**生效：被挡下的掉落不产生任何玩家可见声明（与 P20-030
   * 「不谎报」一致），同时保持既有 RNG 调用序列不变，不打乱确定性回放与既有单测。
   */
  function canPlayerReceive(itemId: string): boolean {
    const info = ctx.inventory.getItemInfo(itemId);
    // 模板缺失不在此判定：addItemToInventory 已有「掉落物品模板缺失」告警分支
    if (!info) return true;
    return checkEquipWearable(info, { classId: ctx.character.classId }) === null;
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
        // P21-013：按穿戴等级 / 职业门禁挡掉玩家用不上的掉落（挡下即不发放，不谎报）
        if (!canPlayerReceive(drop.itemId)) return;

        addItemToInventory(e, drop.itemId, amount);
      }
    });
  }

  /**
   * 处理掉落
   *
   * Boss 敌人使用自身 drops（独立掉落池），普通怪物使用区域掉落池 roll。
   *
   * P20-014：Boss 机制召唤物 / 分裂体一律不掉任何掉落。它们的 `dataId` 与区域野怪模板
   * 同 id（如 `boss_undead_knight` 召的正是 `mob_skeleton`），若照常 roll 区域掉落池，
   * "拖延打召唤物"就等价于反复刷区域掉落，与"召唤物是 Boss 战的额外难度而非额外内容"矛盾。
   * 掉落守卫放在此处（而非胜利结算的调用循环），使所有 handleLoot 调用方共用同一口径。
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
    // P20-014：机制召唤物 / 分裂体不掉掉落
    if (isMechanicSummon(e)) return;

    if (e.isBoss) {
      // Boss: 使用敌人自身的 drops 掉落池
      handleEnemyDrops(e, rng);
    } else if (lootPool) {
      // 普通怪物: 从区域掉落池 roll（P21-015：候选集先过入袋门禁）
      const drop = rollMonsterDrop(lootPool, rng, canPlayerReceive);
      if (!drop) return;
      addItemToInventory(e, drop.itemId, drop.amount);
    }
    // 无 lootPool 且非 Boss（如控制台 spawn）：不掉落
  }

  return { handleLoot };
}
