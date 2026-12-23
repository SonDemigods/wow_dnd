/**
 * @fileoverview 套装奖励计算 Composable（P3-155 拆分自 store.ts）
 * @description 提供套装效果的 diff 应用/移除逻辑。
 * @module equipment/composables
 */
import { useCharacterStore } from '@/modules/character';
import { configCache } from '@/modules/config';
import { errorReporter } from '@/utils/errorReport';
import { getAllSetProgresses, reportUnownedSetBonusKind } from '../setService';
import type { Stats } from '@/modules/character';
import type { AppliedSetBonus } from '../types';
import type { EquipmentState } from './useEquipmentState';

export function useSetBonus(state: EquipmentState) {
  const { equipment, appliedSetBonuses, hasSavedSetBaseline } = state;

  /** 按当前装备 + 当前套装配置算出「应有」的 stat 加成条目 */
  function collectCurrentStatBonuses(): AppliedSetBonus[] {
    const progresses = getAllSetProgresses(equipment.value, configCache.getSetDefinitions());
    const currentStats: AppliedSetBonus[] = [];
    for (const progress of progresses) {
      for (const [tierIndex, tier] of progress.activeTiers.entries()) {
        for (const effect of tier.bonuses) {
          if (effect.kind === 'stat') {
            currentStats.push({ setId: progress.setId, stat: effect.stat, value: effect.value, requiredPieces: tier.requiredPieces, tierIndex });
          }
        }
      }
    }
    return currentStats;
  }

  async function reapplySetBonuses(): Promise<void> {
    const characterStore = useCharacterStore();
    const progresses = getAllSetProgresses(equipment.value, configCache.getSetDefinitions());

    // P9-030 修复：遍历 activeTiers 而非 getActiveBonusEffects，携带 requiredPieces 到 key
    // 避免不同档位的同 stat 同类值碰撞（如 2件套 str+5 与 4件套 str+5 被视为同一 bonus）
    // P10-011 修复：在 key 中加入 tierIndex（档位在 activeTiers 中的索引）作为 tier 标识，
    // 进一步确保不同 tier 不会因 requiredPieces 缺失或重复而碰撞
    const currentStats: AppliedSetBonus[] = [];
    for (const progress of progresses) {
      for (const [tierIndex, tier] of progress.activeTiers.entries()) {
        for (const effect of tier.bonuses) {
          if (effect.kind === 'stat') {
            currentStats.push({ setId: progress.setId, stat: effect.stat, value: effect.value, requiredPieces: tier.requiredPieces, tierIndex });
          } else if (effect.kind === 'percent_stat' || effect.kind === 'resource') {
            // P15-213 修复：percent_stat / resource 两档当前无归属方（bonusStats 只承载六维固定加成，
            // 战斗侧只执行 trigger），配置出现即静默失效 → 按 setId+kind 去重上报一次使其可观测
            reportUnownedSetBonusKind(progress.setId, effect.kind);
          }
          // kind === 'trigger' 由 combat/composables/useSetBonusHooks 消费，此处不处理
        }
      }
    }

    const buildKey = (s: { setId: string; stat: keyof Stats; value: number; requiredPieces?: number; tierIndex?: number }) =>
      `${s.setId}:${s.stat}:${s.value}:${s.requiredPieces ?? 0}:${s.tierIndex ?? 0}`;
    const currentKeys = new Set(currentStats.map(s => buildKey(s)));
    const appliedKeys = new Set(appliedSetBonuses.value.map(b => buildKey(b)));

    // P5-024 修复：先收集需移除/需应用的项目，任一步失败时回滚已应用的部分并重建状态，
    // 避免出现部分 bonus 增减却 appliedSetBonuses 未同步导致的重复累计错误。
    // P11-102 修复：若下方 applyBonus/removeBonus 抛出异常，错误直接传播，
    // appliedSetBonuses 保持旧值不变（不到达下方赋值行），让调用方回滚装备后
    // 重新触发完整的 reapplySetBonuses 重建正确基线。
    // P15-210 修复：移除循环补上与 P14-303 对称的防御 —— 半途失败时把本次已减除的套装 stat
    // 原数加回（不改变 appliedSetBonuses 基线），否则"已减除但基线未更新"的条目会在调用方
    // 重试时被再次减除，造成 bonusStats 重复扣减。失败即中止并上报后上抛，保持 P11-102 语义。
    const removedThisRound: Array<{ stat: keyof Stats; value: number }> = [];
    try {
      for (const b of appliedSetBonuses.value) {
        if (!currentKeys.has(buildKey(b))) {
          await characterStore.removeBonus({ [b.stat]: b.value } as Partial<Stats>);
          removedThisRound.push({ stat: b.stat, value: b.value });
        }
      }
    } catch (err) {
      // 回滚本次已减除的（加回等量），再向上抛出保持 P11-102 的错误传播语义
      for (const removed of removedThisRound) {
        try {
          await characterStore.applyBonus({ [removed.stat]: removed.value } as Partial<Stats>);
        } catch (rollbackErr) {
          console.error('[EquipmentStore] reapplySetBonuses 回滚已移除套装 bonus 失败:', rollbackErr);
        }
      }
      errorReporter.report(err, 'manual', {
        context: '套装 bonus 移除失败，已回滚本次减除并保持 appliedSetBonuses 基线不变',
      });
      throw err;
    }

    // P14-303 修复：apply 循环中途抛错时回滚本次已新应用的套装 stat，
    // 防止其永久残留在 bonusStats（appliedSetBonuses 不记录它们，后续 reapply 无法感知）。
    const appliedThisRound: Array<{ stat: keyof Stats; value: number }> = [];
    try {
      for (const s of currentStats) {
        const key = buildKey(s);
        if (!appliedKeys.has(key)) {
          await characterStore.applyBonus({ [s.stat]: s.value } as Partial<Stats>);
          appliedThisRound.push({ stat: s.stat, value: s.value });
        }
      }
    } catch (err) {
      // 回滚本次已应用的（移除等量），再向上抛出保持 P11-102 的错误传播语义
      for (const applied of appliedThisRound) {
        try {
          await characterStore.removeBonus({ [applied.stat]: applied.value } as Partial<Stats>);
        } catch (rollbackErr) {
          console.error('[EquipmentStore] reapplySetBonuses 回滚新应用套装 bonus 失败:', rollbackErr);
        }
      }
      throw err;
    }

    appliedSetBonuses.value = currentStats;
  }

  /**
   * 对齐 diff 基线（P9-006 修复）
   *
   * 角色加载时 bonusStats 已从 DB 恢复（含已持久化的套装 bonus），
   * 此方法仅将 appliedSetBonuses 同步为当前装备状态，不调用 applyBonus/removeBonus，
   * 避免套装 bonus 被重复施加。后续 equip/unequip 走 reapplySetBonuses 做 diff。
   *
   * 仅用于「拿不到存档侧快照」的旧存档回退路径，正常读档走 `restoreAppliedBonuses`。
   */
  function syncAppliedBonuses(): void {
    appliedSetBonuses.value = collectCurrentStatBonuses();
  }

  /**
   * 读档恢复套装加成基线（P19-016 修复）
   *
   * 原口径只 sync 不回退：存档 bonusStats 含「按旧配置档位数值」施加的套装加成，
   * 而基线按当前配置重建，于是后台上调档位后新增部分永不施加（静默失效）、下调部分
   * 永久残留，且最终卸装按新基线扣除会撞上 removeBonus 的 0 下限截断、连带吞掉其它
   * 来源的同量点。两个方向都不自愈。
   *
   * 快照（`appliedSetBonuses`）现已随装备落库，读档时直接走 `reapplySetBonuses` 的
   * 键级 diff：`value` 参与条目 key，配置改数值后旧条目判为「需移除」、新条目判为
   * 「需施加」，双向一次到位；配置未变时 diff 为空，不会重复施加（P9-006 语义保持）。
   * 无快照的旧存档无从重算历史施加值，按原口径只对齐基线。
   */
  async function restoreAppliedBonuses(): Promise<void> {
    if (!hasSavedSetBaseline.value) {
      syncAppliedBonuses();
      return;
    }

    const savedSnapshot = JSON.stringify(appliedSetBonuses.value);
    await reapplySetBonuses();
    // diff 生效后必须把新快照落库：否则下次登录仍以旧快照为基线再 diff 一次，
    // 会对同一档加成做「扣旧 + 加新」的重复结算，把 bonusStats 推向 2×新值 − 旧值
    if (JSON.stringify(appliedSetBonuses.value) !== savedSnapshot) {
      await state.persist();
    }
  }

  return { reapplySetBonuses, syncAppliedBonuses, restoreAppliedBonuses };
}
