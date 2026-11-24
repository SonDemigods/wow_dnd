/**
 * @fileoverview 套装触发效果战斗接入 Composable（P14-307 修复）
 *
 * 将 equipment 模块的 setBonusRegistry 执行器接入战斗循环：
 * - on_hit / on_kill / on_turn_start / passive 四个时机遍历已激活套装触发效果
 * - 通过 executeSetBonus 收集 SetBonusIntent，再统一应用到资源系统/修正系数
 *
 * 接入位置（与资源系统钩子同步调用）：
 * - onHit：combat/store.ts playerAction attack/skill 命中后
 * - onKill：usePlayerAction/usePlayerSkill/usePlayerItem/useInitiative 击杀路径
 * - onTurnStart：useInitiative 玩家回合开始
 * - passive（heal/crit/magic_damage 修正）：本 composable 以 getter 形式暴露，
 *   由 usePlayerSkill/critCalc 消费（见 getSetBonusModifiers）
 *
 * 设计遵循 combatContext 模式：不直接 import useEquipmentStore 于 composable，
 * 通过依赖注入接收 activeSetBonuses（SetProgress[]），保持测试隔离。
 *
 * @module combat/composables/useSetBonusHooks
 */
import { computed } from 'vue';
import { reportUnownedSetBonusKind, type SetProgress } from '@/modules/equipment';
import { executeSetBonus, type SetBonusIntent } from '@/modules/equipment';
import type { ResourceSystem } from '../resources';
import { reportUnlandableResourceGrant, type IManaGrantChannel } from './helpers/resourceGrant';

/** 套装修正系数聚合（passive 时机效果的消费接口） */
export interface SetBonusModifiers {
  /** 治疗效果加成（加性小数，0.10 = +10%） */
  readonly healBonus: number;
  /** 暴击率加成（加性小数，0.03 = +3%） */
  readonly critBonus: number;
  /** 魔法伤害加成（加性小数，0.05 = +5%，落地为管线阶段 1.5 的 `bonus_magic_damage_percent`） */
  readonly magicDamageBonus: number;
}

/** 收集指定时机的所有已激活 triggerId 对应的效果意图 */
function collectIntents(
  activeSetBonuses: ReadonlyArray<SetProgress>,
  source: 'on_hit' | 'on_kill' | 'on_turn_start' | 'passive',
): SetBonusIntent[] {
  const intents: SetBonusIntent[] = [];
  const emit = (intent: SetBonusIntent): void => { intents.push(intent); };
  for (const progress of activeSetBonuses) {
    for (const tier of progress.activeTiers) {
      for (const bonus of tier.bonuses) {
        if (bonus.kind === 'trigger') {
          executeSetBonus(bonus.triggerId, {
            characterId: '',
            piecesEquipped: progress.equippedPieces,
            source,
            emit,
          });
        } else if (bonus.kind === 'percent_stat' || bonus.kind === 'resource') {
          // P15-213 修复：战斗侧只执行 trigger，percent_stat / resource 在此同样无归属方，
          // 配置出现即静默失效 → 复用 equipment 侧按 setId+kind 的去重上报，使问题可观测
          reportUnownedSetBonusKind(progress.setId, bonus.kind);
        }
        // kind === 'stat' 由 equipment/useSetBonus 计入 bonusStats，此处不处理
      }
    }
  }
  return intents;
}

export function useSetBonusHooks(
  activeSetBonuses: () => ReadonlyArray<SetProgress>,
  resourceSystems: () => ResourceSystem[],
  /**
   * 法力授予通道（'mp' 无 ResourceSystem 实例，走 character.changeMp）
   *
   * P20-007：与被动侧 `usePassiveSkills` 注入的是同一实例，全库法力授予只有这一条通道。
   */
  manaGrant: IManaGrantChannel,
) {
  /**
   * 将资源类意图应用到资源系统
   *
   * P20-005 / P20-006：套装授予属「外部授予」语义，一律走 `grant()`，
   * 不再借用 `'passive'` / `'kill'` 来源走 `generate()`。原实现下
   * `chi` / `essence` / `soul` / `combo_point` / `holy_power` / `soul_shard` / `rune`
   * 会被各副资源系统的 `source` 白名单静默拒绝（`rune_regen_2/3` 还会被 +1 节流钳回），
   * 而 `rage` / `fury` / `energy` / `focus` / `runic_power` 因 CAPS 表放行而正常
   * ——同一份套装配置在不同职业上效果不一致。
   * 无匹配资源系统时按去重口径上报（详见 helpers/resourceGrant 的成因说明）。
   */
  function applyResourceIntents(intents: ReadonlyArray<SetBonusIntent>, rngBool: (p: number) => boolean): void {
    const systems = resourceSystems();
    for (const intent of intents) {
      switch (intent.kind) {
        case 'resource': {
          const sys = systems.find(s => s.type === intent.resource);
          if (sys) sys.grant(intent.amount);
          else reportUnlandableResourceGrant('套装', intent.resource);
          break;
        }
        case 'percent_regen': {
          // 'mp' 走法力通道（不在资源系统内）；其余按资源系统上限百分比恢复
          if (intent.resource === 'mp') {
            manaGrant.grantPercent(intent.percent);
          } else {
            const sys = systems.find(s => s.type === intent.resource);
            if (sys) sys.grant(Math.floor(sys.maxValue * intent.percent));
            else reportUnlandableResourceGrant('套装', intent.resource);
          }
          break;
        }
        case 'chance_grant': {
          // P20-006：判定成功即必产出。原实现 `generate(amount,'kill')` 被
          // SoulShardSystem 的 'skill' 白名单拒绝，随机数已消耗却零收益（有效概率为 0），
          // 概率与收益解耦是最难排查的一种失效。
          if (!rngBool(intent.chance)) break;
          const sys = systems.find(s => s.type === intent.resource);
          if (sys) sys.grant(intent.amount);
          else reportUnlandableResourceGrant('套装', intent.resource);
          break;
        }
        case 'modifier':
          // modifier 仅由 getSetBonusModifiers 消费（passive 聚合），此处不处理
          break;
      }
    }
  }

  /** on_hit：玩家攻击/技能命中后触发（与资源系统 onAttack 钩子同步） */
  function onHit(rngBool: (p: number) => boolean): void {
    const intents = collectIntents(activeSetBonuses(), 'on_hit');
    applyResourceIntents(intents, rngBool);
  }

  /** on_kill：击杀敌人后触发（与资源系统 onKill 钩子同步） */
  function onKill(rngBool: (p: number) => boolean): void {
    const intents = collectIntents(activeSetBonuses(), 'on_kill');
    applyResourceIntents(intents, rngBool);
  }

  /** on_turn_start：玩家回合开始时触发（与资源系统 onTurnStart 钩子同步） */
  function onTurnStart(): void {
    const intents = collectIntents(activeSetBonuses(), 'on_turn_start');
    applyResourceIntents(intents, () => true);
  }

  /** passive 修正系数聚合（computed 缓存，装备变更时自动重算） */
  const setBonusModifiers = computed<SetBonusModifiers>(() => {
    let healBonus = 0;
    let critBonus = 0;
    let magicDamageBonus = 0;
    for (const intent of collectIntents(activeSetBonuses(), 'passive')) {
      if (intent.kind === 'modifier') {
        if (intent.modifier === 'heal') healBonus += intent.value;
        else if (intent.modifier === 'crit') critBonus += intent.value;
        else if (intent.modifier === 'magic_damage') magicDamageBonus += intent.value;
      }
    }
    return { healBonus, critBonus, magicDamageBonus };
  });

  /**
   * 以 passive stat_modifier 口径返回修正条目（P14-307）
   *
   * - crit → `crit_chance`（0~1 小数，如 0.03 = +3% 暴击率）。×100 换算百分点由唯一
   *   消费方 critCalc.extractCritModifiers 负责，此处不得提前放大（P16-003）
   * - magic_damage → `bonus_magic_damage_percent`（加性小数，pipeline
   *   extractAttackerModifiers 的 bonusKey 口径，减伤后乘入预期伤害）
   * - heal 无 stat_modifier 管线字段，由 usePlayerSkill 直接读取 setBonusModifiers
   */
  function getPassiveStatModifiers(): Array<{ stat: string; value: number }> {
    const m = setBonusModifiers.value;
    const result: Array<{ stat: string; value: number }> = [];
    if (m.critBonus > 0) {
      // P16-003 修复：原 `m.critBonus * 100` 与 critCalc 内部的 ×100 叠加成双次放大
      // （0.03 → 300 百分点），暴击率被钳到 100% 导致每击必暴
      result.push({ stat: 'crit_chance', value: m.critBonus });
    }
    if (m.magicDamageBonus > 0) {
      result.push({ stat: 'bonus_magic_damage_percent', value: m.magicDamageBonus });
    }
    return result;
  }

  return {
    onHit,
    onKill,
    onTurnStart,
    setBonusModifiers,
    getPassiveStatModifiers,
  };
}
