/**
 * @fileoverview 玩家物品使用 Composable（QA-9 拆分自 usePlayerAction.ts）
 *
 * 承载 playerUseItem 函数的完整分支逻辑：
 *   - 伤害型物品（physical_damage / magic_damage）：走伤害管线 + Boss 防御/反击/复活
 *   - 恢复型物品（health_restore / mana_restore）：发射 COMBAT_CAST_HEAL 事件
 *   - 通用：调用 inventory.useItem 扣减数量
 *
 * 依赖注入保持与 usePlayerAction 一致。
 * 暴击判定统一使用 helpers/critCalc.ts（QA-12）。
 */
import type { CombatActionResult, CombatResult } from '../types';
import { talentDamageMultiplier, type ICombatContext } from '../combatContext';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  processDamagePipeline,
  createEmptyContainer,
  type DamageType,
} from '../effects';
// P21-005：被动治疗加成词条并入治疗乘区；P21-059 起三源合计改走与属性面板同一个共用函数
import { resolvePlayerHealBonusPercent } from './helpers/playerStatModifiers';
import { rollPlayerCrit } from './helpers/critCalc';
import { resolveCombatOutcome } from '../service';
import { hasCapability } from '@/modules/item/capabilityRegistry';
// P20-017 修复：恢复量公式收口到 utils/calculations，与背包侧施加同函数（原 HEAL_BONUS_DIVISOR 随本地公式一并移除）
import { computeItemHeal, computeItemManaRestore } from '@/utils/calculations';
import { defaultRng } from '@/utils/rng';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useInitiative } from './useInitiative';
import type { usePassiveSkills } from './usePassiveSkills';
import type { useBossMechanics } from './useBossMechanics';
import type { useSetBonusHooks } from './useSetBonusHooks';

export function usePlayerItem(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 inventory.getItemInfo、character.name/attributes、enemy.getEnemyById；写 enemy.takeDamage、character.takeDamage、inventory.useItem）
  ctx: ICombatContext,
  initiative: ReturnType<typeof useInitiative>,
  endCombat: (result: CombatResult) => void,
  boss: ReturnType<typeof useBossMechanics>,
  // P3-146：注入被动技能，用于读取 stat_modifier 接入伤害管线与暴击判定
  passive: ReturnType<typeof usePassiveSkills>,
  // P16-002：套装触发效果钩子（可选，击杀时机接入）
  setBonusHooks?: ReturnType<typeof useSetBonusHooks>,
) {
  const { addCombatLog, createPlayerEffectContext, createEnemyEffectContext } = log;
  // P20-020：胜负判定改走 resolveCombatOutcome(state.enemies, hp)，不再单独取 aliveEnemies
  const { currentTarget, playerEffects, enemyEffects, effectRegistry } = state;

  /**
   * 玩家使用物品
   * @param itemId - 物品 ID
   * @param index - 物品在背包中的索引（P10-029 修复：不再忽略此参数，供后续按索引使用指定物品组）
   */
  async function playerUseItem(itemId: string, index?: number): Promise<CombatActionResult> {
    // 先获取物品信息，判断是否为伤害型物品
    const itemInfo = ctx.inventory.getItemInfo(itemId);
    let damageResult: { damage: number; isCrit: boolean } | null = null;
    let itemKilledEnemy = false;

    // P15-302 修复：背包索引指向的装备副本一律拒绝使用。
    // 原实现只按 usable 能力分发，背包内与已装备同 ID 的装备会被 useItem 整槽销毁，伤害却照常结算。
    // 装备主动技能（持杖施法）由 UI 以 index=-1 的"装备来源"发起，不经背包消耗通道，行为保持不变。
    if (itemInfo && itemInfo.kind === 'equipment' && index !== undefined && index >= 0) {
      console.error(
        `[Combat] 拒绝对背包内装备副本使用物品：${itemId}（槽位 ${index}），` +
        '装备效果应以装备来源（index=-1）施放。'
      );
      return {
        success: false,
        type: 'item',
        message: `${itemInfo.name} 是装备，请通过装备技能施放！`
      };
    }

    // P3.3：从 effects[] 提取伤害型和恢复型效果（替代旧 item.effect 单效果）
    // C2：按能力查询分发效果提取（替代旧 item.kind 判断，与 describeItem 分发轴保持一致）
    // usable 能力（消耗品）→ effects 必填；equippable 能力（装备）→ effects 可选（被动效果）
    // kind 收窄用于访问 effects 等专有字段，分发轴本身已是能力，不泄漏到调用方
    const isConsumable = !!itemInfo && hasCapability(itemInfo, 'usable') && itemInfo.kind === 'consumable';
    const itemEffects = (itemInfo && hasCapability(itemInfo, 'usable') && itemInfo.kind === 'consumable') ? itemInfo.effects
                      : (itemInfo && hasCapability(itemInfo, 'equippable') && itemInfo.kind === 'equipment') ? (itemInfo.effects ?? [])
                      : [];
    const damageEffect = itemEffects.find(e =>
      (e.type === 'magic_damage' || e.type === 'physical_damage') && typeof e.value === 'number' && e.value > 0
    );
    // P14-902 修复：仅带 percentValue 的百分比恢复也计入（与 inventory useItemEffect 生效口径一致）
    const restoreEffect = itemEffects.find(e =>
      (e.type === 'health_restore' || e.type === 'mana_restore')
      && ((typeof e.value === 'number' && e.value > 0) || (typeof e.percentValue === 'number' && e.percentValue > 0))
    );

    // P15-001 修复：伤害型效果必须先确认存在可攻击目标再消耗物品，避免无目标时白扣物品
    // P20-001 修复：门禁补 target.hp > 0，与普攻/技能/宠物攻击同口径——锁定目标已死亡时
    // 直接拒绝，既不消耗物品也不消耗回合（原先伤害会打在尸体上并被判为"再次击杀"）
    if (damageEffect && (!currentTarget.value || currentTarget.value.hp <= 0)) {
      return { success: false, type: 'item', message: '没有可攻击的目标！' };
    }

    // 调用 inventoryStore 使用物品（扣减数量 + 应用恢复/属性效果）
    // P10-029 修复：有有效索引时按索引使用指定物品组，否则按 itemId 使用（装备来源 index=-1）
    // P15-001 修复：消耗结果决定后续效果是否施加——消耗品消耗失败时不得造成伤害/恢复，
    // 与 UI 侧 useItem 行为对齐（原实现先施加伤害再无条件消耗，导致伤害卷轴伤害白落、物品不扣）
    // P14-002：装备类（法杖主动技能等）useItem 返回 false 是设计意图，不阻塞效果施加
    // P20-017 修复：套装治疗加成（加性小数 0.10 = +10%，转百分点与面板 healBonus 同口径，
    // 取值口径照抄 usePlayerSkill 的 `setHealBonus`）随调用下发给背包侧，
    // 使「实际入血量」与本地事件量/返回值同源；否则背包侧算不出同一套公式。
    // P21-059：治疗乘区三源合计（面板 + 套装 + 词条）走单源函数，与 usePlayerSkill
    // 治疗分支、属性面板同一个式。不传 targetId——恢复型物品不构成指向性命中，
    // 含 target_hp 条件的词条本就不该在此生效
    const healBonusPercent = resolvePlayerHealBonusPercent(
      ctx.character.attributes,
      passive.getStatModifiers(),
      setBonusHooks?.setBonusModifiers.value.healBonus ?? 0,
    );
    let consumed: boolean;
    if (index !== undefined && index >= 0) {
      consumed = await ctx.inventory.useItemByIndex(index, healBonusPercent);
    } else {
      consumed = await ctx.inventory.useItem(itemId, healBonusPercent);
    }
    if (isConsumable && !consumed) {
      return { success: false, type: 'item', message: `无法使用 ${itemInfo?.name || '物品'}！` };
    }

    if (damageEffect) {
      const { type, value } = damageEffect;

      if ((type === 'magic_damage' || type === 'physical_damage') && typeof value === 'number' && value > 0) {
        // 伤害型物品：对当前目标造成伤害（消耗为异步，此处重新读取当前目标）
        // P20-001：异步消耗期间目标可能已死亡，重新读取后同样按 hp > 0 门禁放行
        const target = currentTarget.value;
        if (!target || target.hp <= 0) {
          return { success: false, type: 'item', message: '没有可攻击的目标！' };
        }

        const damageType: DamageType = type === 'magic_damage' ? 'magical' : 'physical';

        // P3-146：读取 stat_modifier 类被动（传 target.id 支持 target_hp 条件评估）
        // T1-2：并入天赋 stat_modifier（暴击率/暴击伤害等，与被动同口径）
        // P17-004 修复：并入套装被动修正（crit_chance / bonus_magic_damage_percent），
        // 与技能/普攻口径一致，物品伤害不再漏套装暴击/元素加成
        // C3 / DD §5.3：附魔词条固定在末尾（套装之后），顺序与面板一致
        const statModifiers = [
          ...passive.getStatModifiers(target.id),
          ...(ctx.talent.statModifiers ?? []),
          ...setBonusHooks?.getPassiveStatModifiers() ?? [],
          ...(ctx.equipment?.enchantModifiers ?? []),
        ];

        const pipeResult = processDamagePipeline(
          effectRegistry,
          playerEffects.value,
          enemyEffects.value[target.id] || createEmptyContainer(),
          createPlayerEffectContext(),
          createEnemyEffectContext(target),
          damageType,
          value,  // baseDamageOverride：物品基础伤害直接传入
          undefined,
          statModifiers,
          // P21-004：站位衰减作为防御方「护盾前」修正进管线，与护盾结算同区
          { positionMultiplier: state.getPositionDamageMultiplier(target.id, damageType) },
        );

        // 暴击判定
        // P3-146：传入 statModifiers 让 crit_chance / crit_damage_multiplier 生效
        const { isCrit, multiplier: critMultiplier } = rollPlayerCrit(ctx.character.attributes, undefined, statModifiers);
        // T1-1：天赋伤害倍率按伤害类型取值（物品按 damageType）+ P12-006 形态 damageMultiplier
        const talentDmgMult = talentDamageMultiplier(ctx.talent, damageType);
        const formDmgMult = ctx.form.damageMultiplier;
        const combinedMult = (talentDmgMult > 0 ? 1 + talentDmgMult : 1) * formDmgMult;
        const preCritDmg = Math.floor(pipeResult.finalDamage * combinedMult);
        const finalDamage = Math.floor(preCritDmg * critMultiplier);

        // P17-022 站位衰减已由 P21-004 迁入管线阶段 2.5，此处不再重复衰减
        // BIZ-2：应用 BOSS 防御机制（无敌/护盾）
        const { damage: actualItemDamage } = boss.applyBossDefenseMechanics(target, finalDamage);
        let isDead = false;
        if (actualItemDamage > 0) {
          isDead = ctx.enemy.takeDamage(target.id, actualItemDamage);
        }
        itemKilledEnemy = isDead;

        damageResult = { damage: actualItemDamage, isCrit };

        // BIZ-2：应用 BOSS 反击机制（反弹/反击）
        boss.applyBossCounterMechanics(target, actualItemDamage);

        // P3-178：事件 amount 统一为防御后实际伤害 actualItemDamage
        eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
          amount: actualItemDamage,
          damageType: type === 'magic_damage' ? 'magic' : 'physical',
          targetName: target.name || '敌人',
          actorType: 'player'
        });

        // 暴击事件
        if (isCrit) {
          eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
            amount: actualItemDamage,
            damageType: type === 'magic_damage' ? 'magic' : 'physical',
            targetName: target.name || '敌人',
            actorType: 'player'
          });
        }
      }
    }

    // 生命/法力恢复音效事件
    // P20-017 修复：事件量与返回值统一由 `computeItemHeal` / `computeItemManaRestore` 计算，
    // 与背包侧施加的入血量三者同源。原实现产出两套互不相容的量——
    // 事件量 `floor(value × (1 + healBonus/DIVISOR))` 漏 percentValue，
    // 返回值 `value + percentHeal` 漏 healBonus，飘字与日志虚报且与 P8-102 结论相悖。
    let restoreAmount: number | undefined;
    let restoreHealType: 'health' | 'mana' | undefined;
    if (restoreEffect) {
      const { type, value, percentValue } = restoreEffect;
      const numValue = typeof value === 'number' ? value : 0;
      if (type === 'health_restore') {
        const amount = computeItemHeal(numValue, percentValue, ctx.character.maxHp, healBonusPercent);
        restoreAmount = amount;
        restoreHealType = 'health';
        eventBus.emit(GameEvents.COMBAT_CAST_HEAL, { amount, healType: 'health', targetName: ctx.character.name });
      } else if (type === 'mana_restore') {
        const amount = computeItemManaRestore(numValue, percentValue, ctx.character.maxMana);
        restoreAmount = amount;
        restoreHealType = 'mana';
        eventBus.emit(GameEvents.COMBAT_CAST_HEAL, { amount, healType: 'mana', targetName: ctx.character.name });
      }
    }

    // 战斗日志
    if (damageResult) {
      const target = currentTarget.value;
      const updatedTarget = target ? ctx.enemy.getEnemyById(target.id) : null;
      addCombatLog({
        actorType: 'player',
        actorId: 'player',
        actorName: ctx.character.name,
        eventType: damageResult.isCrit ? 'combat_critical' : 'combat_skill_cast',
        targetType: 'enemy',
        targetId: updatedTarget?.id || '',
        targetName: updatedTarget?.name || '',
        damage: damageResult.damage,
        isCrit: damageResult.isCrit,
        isDodge: false,
        message: damageResult.isCrit
          ? `${ctx.character.name} 使用 ${itemInfo?.name || '卷轴'}，暴击！对 ${updatedTarget?.name} 造成 ${damageResult.damage} 点伤害！`
          : `${ctx.character.name} 使用 ${itemInfo?.name || '卷轴'}，对 ${updatedTarget?.name} 造成 ${damageResult.damage} 点伤害！`
      });
    } else {
      addCombatLog({
        actorType: 'player',
        actorId: 'player',
        actorName: ctx.character.name,
        eventType: 'combat_item',
        isCrit: false,
        isDodge: false,
        message: `${ctx.character.name} 使用了 ${itemInfo?.name || '物品'}！`
      });
    }

    // P11-002 修复：先检查 Boss 复活，再检查全场是否清空，与 playerAttack/playerSkill 对齐
    // P13-003 修复：物品击杀时统一触发 onKill
    const target = currentTarget.value;
    if (itemKilledEnemy && target && boss.checkBossRevive(target)) {
      initiative.endPlayerTurn();
    } else {
      if (itemKilledEnemy && damageResult) {
        state.resourceSystems.value.forEach(sys => sys.onKill?.());
        passive.onKill();
        // P16-002：物品击杀同样触发套装 on_kill（原缺失，灵魂碎片类击杀回资源套装在此路径失效）
        setBonusHooks?.onKill((p) => defaultRng.bool(p));
      }
      // P20-020：胜负判定收口到 resolveCombatOutcome（defeat 优先），与 playerAttack 同口径
      const outcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
      if (outcome) {
        endCombat(outcome);
      } else {
        initiative.endPlayerTurn();
      }
    }
    // P2 BIZ-4 修复：移除重复 saveLogs，endPlayerTurn/endCombat 内部已调用

    return {
      success: true,
      type: 'item',
      damage: damageResult?.damage,
      isCrit: damageResult?.isCrit,
      // P14-902 修复：返回实际恢复量与资源类型，UI 恢复飘字不再用前后 HP/MP 差值推算
      heal: restoreAmount,
      healType: restoreHealType,
      message: damageResult
        ? `使用 ${itemInfo?.name || '卷轴'} 造成 ${damageResult.damage} 点伤害！`
        : '使用了物品！'
    };
  }

  return { playerUseItem };
}
