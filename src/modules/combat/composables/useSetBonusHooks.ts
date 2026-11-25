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
import type { SetProgress } from '@/modules/equipment';
import type { SetBonusIntent } from '@/modules/equipment';
import type { ResourceSystem } from '../resources';
import { reportUnlandableResourceGrant, type IManaGrantChannel } from './helpers/resourceGrant';
// P21-012：套装意图收集与 passive 聚合单源化，战斗内外共用同一构造函数
import {
  collectSetBonusIntents,
  setPassiveModifiers,
  setPassiveStatModifiers,
  type SetPassiveModifiers,
} from './helpers/playerStatModifiers';

/** 套装修正系数聚合（passive 时机效果的消费接口） */
export type SetBonusModifiers = SetPassiveModifiers;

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
    applyResourceIntents(collectSetBonusIntents(activeSetBonuses(), 'on_hit'), rngBool);
  }

  /** on_kill：击杀敌人后触发（与资源系统 onKill 钩子同步） */
  function onKill(rngBool: (p: number) => boolean): void {
    applyResourceIntents(collectSetBonusIntents(activeSetBonuses(), 'on_kill'), rngBool);
  }

  /** on_turn_start：玩家回合开始时触发（与资源系统 onTurnStart 钩子同步） */
  function onTurnStart(): void {
    applyResourceIntents(collectSetBonusIntents(activeSetBonuses(), 'on_turn_start'), () => true);
  }

  /** passive 修正系数聚合（computed 缓存，装备变更时自动重算） */
  const setBonusModifiers = computed<SetBonusModifiers>(() => setPassiveModifiers(activeSetBonuses()));

  /**
   * 以 passive stat_modifier 口径返回修正条目（P14-307）
   *
   * 改写字段与换算口径见 `playerStatModifiers.setPassiveStatModifiers`（P21-012 抽为共用函数，
   * 战斗外的属性面板用同一函数取同一批词条）：
   * - crit → `crit_chance`（0~1 小数，如 0.03 = +3% 暴击率）。×100 换算百分点由唯一
   *   消费方 critCalc.extractCritModifiers 负责，此处不得提前放大（P16-003）
   * - magic_damage → `bonus_magic_damage_percent`（加性小数，pipeline
   *   extractAttackerModifiers 的 bonusKey 口径，减伤后乘入预期伤害）
   * - heal 无 stat_modifier 管线字段，由 usePlayerSkill 直接读取 setBonusModifiers
   */
  function getPassiveStatModifiers(): Array<{ stat: string; value: number }> {
    return setPassiveStatModifiers(setBonusModifiers.value);
  }

  return {
    onHit,
    onKill,
    onTurnStart,
    setBonusModifiers,
    getPassiveStatModifiers,
  };
}
