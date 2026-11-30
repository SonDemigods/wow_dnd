/**
 * 远控敌方单位行动执行层（N5 PvP 对战，房主侧）
 *
 * 对战模式下客侧玩家在房主引擎里是一个**敌方侧**化身单位（`net/netAvatar.ts` 构造的
 * `EnemyInstance`）。轮到它时引擎不做 AI 判定（见 `useInitiative` 的远控分支），
 * 而是发 `GameEvents.NET_ENEMY_TURN` 等网络另一端的意图。本层就是那条意图的落地入口，
 * 与 `useRemotePartyAction`（协作模式：客侧是**玩家侧**单位）互为对偶。
 *
 * 三条设计约束：
 * 1. **零复制伤害公式**：普攻走 `enemyBasicAttack`、技能结算走 `enemyAttackWithSkill`
 *    （内部含闪避 / 暴击 / 防御管线 / AOE / 宠物目标），本层只做校验、扣费与回合推进。
 * 2. **双方伤害口径一致**：技能伤害用玩家侧的 `calculateSkillDamage`（与房主同一公式），
 *    而**不是**敌方 AI 的 `ENEMY_SKILL_COEFFICIENT` 折算 —— 对战是玩家对玩家，
 *    两侧用两套技能伤害公式会让对手的输出系统性偏高或偏低。
 *    冷却登记与技能合法性仍交由 `ctx.enemy.useSkill` 裁决（与 PvE 同一处门禁）。
 * 3. **回合归属双重校验**：net 运行时先校验一次，本层再按先攻序校验一次；
 *    网络报文可能迟到，两层认同同一判据才不会双算。
 *
 * v1 支持面（与协作模式同界，超出即拒绝并出中文日志）：普攻、伤害型技能、防御、跳过。
 * 不支持消耗品（敌方侧没有背包 / 物品系统），不支持治疗与增益型技能
 * （`handleEnemyHeal` / `handleEnemyBuff` 的效果容器归属在对战语义下尚未验证，留下一轮）。
 *
 * @module combat
 */
import { eventBus, GameEvents } from '@/modules/bus';
import { calculateSkillDamage, type Skill } from '@/modules/skill';
import type { CombatRemoteEnemyIntent, CombatResult } from '../types';
import type { ICombatContext } from '../combatContext';
import { resolveCombatOutcome } from '../service';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useEnemyAction } from './useEnemyAction';
import type { EnemyInstance } from '@/modules/enemy';

/** 远控敌方单位行动结果（`success=false` 时不消耗回合，由调用方回执拒绝原因） */
export interface RemoteEnemyActionResult {
  success: boolean;
  /** 面向 UI / 网络的中文说明 */
  message: string;
  /** 实际造成的伤害（命中时才有） */
  damage?: number;
}

/** 拒绝结果快捷构造 */
function reject(message: string): RemoteEnemyActionResult {
  return { success: false, message };
}

export function useRemoteEnemyAction(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6 口径：需要读写敌人实例与玩家侧 HP，因此用完整上下文
  ctx: ICombatContext,
  /** 敌方行动执行件（普攻 / 技能结算 / 防御姿态的现成实现） */
  enemy: ReturnType<typeof useEnemyAction>,
  endCombat: (result: CombatResult) => void,
  /** 回合推进入口（由 store 注入 `initiative.advanceToNextUnit`，避免与本层互相 import） */
  advance: () => void,
  /** 空顺位清理（由 store 注入 `initiative.removeUnitFromOrderAndAdvance`） */
  removeDeadUnit: (enemyId: string) => void
) {
  /**
   * 行动结束后判定胜负并推进回合
   *
   * 顺序不能反：`endCombat` 内部会 `cleanup()` 清空先攻序，此时再 `advance()`
   * 拿到的是空数组（虽不崩，但白跑一次）。因此先判 outcome，仍在战斗中才推进。
   *
   * 对战语义天然成立：化身在 `state.enemies` 里，它 hp≤0 即 `victory`（房主胜），
   * 房主 hp≤0 即 `defeat`（房主负），双方同时倒下为 `draw`。
   * N6 起判定集合改用 `outcomeEnemies`：客侧宠物已并入敌方集合，但它不参与胜负——
   * 化身已死而宠物尚存时同样立即收场（空集合不算胜利，`victory` 只在化身死亡时成立；
   * 该口径对无宠物对战为恒等变换，行为不变）。
   */
  function settleTurn(): void {
    const outcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
    if (outcome) {
      endCombat(outcome);
      return;
    }
    if (state.state.value === 'fighting') advance();
  }

  /** 轮到某远控单位行动：播报回合开始并把信号发给 net，本层不推进回合 */
  function runUnitTurn(enemyId: string): void {
    const e = ctx.enemy.getEnemyById(enemyId);
    if (!e || e.hp <= 0) {
      // 顺位还在、实体却已死（AOE / DOT 提前击杀）：必须清理并继续推进，
      // 否则这个空顺位会永久卡住对局（reject 只能拒绝意图，不能推进回合）。
      removeDeadUnit(enemyId);
      return;
    }
    log.addCombatLog({
      actorType: 'system',
      actorId: 'system',
      actorName: '系统',
      eventType: 'combat_turn_start',
      isCrit: false,
      isDodge: false,
      message: `${e.name} 的回合`
    });
    // combat 不 import net（依赖方向上→下），按 code_rule「跨模块业务通知例外」
    // 只发最小信号，意图收集与回合代打由 net 房主运行时完成。
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: enemyId });
  }

  function runEnemyAttack(e: EnemyInstance): RemoteEnemyActionResult {
    const result = enemy.enemyBasicAttack(e);
    if (!result.success) return reject(result.message || '普攻未能执行');
    settleTurn();
    return { success: true, message: result.message, damage: result.damage };
  }

  function runEnemySkill(e: EnemyInstance, skillId: string | undefined): RemoteEnemyActionResult {
    if (!skillId) return reject('未指定技能');

    const unit = state.findRemoteEnemyUnit(e.id);
    if (!unit) return reject('该单位不是远控单位');
    // 技能白名单以化身实例的 skillPool 为准（由房主按对手面板构造，非客侧自报清单）
    if (!(e.skillPool ?? []).includes(skillId)) return reject('该技能不在对手的技能列表内');

    const available = ctx.enemy.getAvailableSkills(e.id);
    if (!available.some(s => s.id === skillId)) return reject('该技能尚未就绪（可能仍在冷却）');

    const skill: Skill | null = ctx.skill.getSkill(skillId);
    if (!skill) return reject('技能不存在');
    if (skill.type !== 'physical_damage' && skill.type !== 'magic_damage') {
      return reject('对战模式暂时只能使用伤害型技能');
    }

    const cost = skill.mpCost ?? 0;
    if (unit.mana < cost) return reject(`${e.name} 的法力不足`);

    // 冷却登记与合法性由 enemy store 的 useSkill 负责（与 PvE 同一处门禁）；
    // 其返回的 damage 是敌方 AI 折算值，本层不采用，改用玩家侧同一公式重算。
    const cast = ctx.enemy.useSkill(e.id, skillId);
    if (!cast.success) return reject('技能施放失败');

    const base = calculateSkillDamage(skill, e.stats, undefined, e.level);
    // 伤害类型由 enemyAttackWithSkill 依据 skill.type 自行判定（魔法技能走魔法防御减免）
    const result = enemy.enemyAttackWithSkill(
      Math.max(1, base),
      { id: skill.id, name: skill.name, type: skill.type, targetType: skill.targetType },
      e
    );
    if (!result.success) return reject(result.message || '技能未能命中');

    // 法力只在行动真正成立时扣除：被拒绝（未就绪 / 施法失败等）不应白扣蓝
    state.spendRemoteEnemyMana(e.id, cost);
    settleTurn();
    return { success: true, message: result.message, damage: result.damage };
  }

  function runEnemyDefend(e: EnemyInstance): RemoteEnemyActionResult {
    const result = enemy.applyEnemyDefend(e);
    settleTurn();
    return { success: result.success, message: result.message };
  }

  function runSkip(e: EnemyInstance): RemoteEnemyActionResult {
    log.addCombatLog({
      actorType: 'system',
      actorId: 'system',
      actorName: '系统',
      eventType: 'combat_event',
      isCrit: false,
      isDodge: false,
      message: `${e.name} 没有采取行动`
    });
    settleTurn();
    return { success: true, message: '已跳过回合' };
  }

  /**
   * 执行一条远控意图
   *
   * 门禁次序与 `applyRemotePartyAction` 一致：战斗中 → 单位存在 → 存活 →
   * 先攻序当前顺位就是它。第四道是防迟到报文的关键，网络层再校验也替代不了。
   */
  function applyRemoteEnemyAction(
    enemyId: string,
    intent: CombatRemoteEnemyIntent
  ): RemoteEnemyActionResult {
    if (state.state.value !== 'fighting') return reject('当前不在战斗中');
    if (!state.isRemoteEnemyUnit(enemyId)) return reject('该单位不是远控单位');
    const e = ctx.enemy.getEnemyById(enemyId);
    if (!e) return reject('对手单位不存在');
    if (e.hp <= 0) return reject('该单位已阵亡');
    const currentUnit = state.initiativeOrder.value[state.currentInitiativeIndex.value];
    if (currentUnit !== enemyId) return reject('现在不是该单位的行动回合');

    switch (intent.kind) {
      case 'attack':
        // 对战模式下房主侧只有玩家一个可攻击目标（宠物 v1 禁用），
        // 目标由 selectEnemyAttackTarget 单点决定，不采信客侧传来的 targetId。
        return runEnemyAttack(e);
      case 'skill':
        return runEnemySkill(e, intent.skillId);
      case 'defend':
        return runEnemyDefend(e);
      case 'skip':
        return runSkip(e);
      default:
        return reject('未知的行动类型');
    }
  }

  /**
   * 回合超时代打：按防御处理并推进回合
   *
   * 与协作模式口径一致（超时不判负、不判跳过回合，按防御代打），
   * 使「对手掉线 / 不操作」不会把对局拖成无限等待。
   */
  function defendForTimeout(enemyId: string): void {
    if (state.state.value !== 'fighting') return;
    if (!state.isRemoteEnemyUnit(enemyId)) return;
    const currentUnit = state.initiativeOrder.value[state.currentInitiativeIndex.value];
    if (currentUnit !== enemyId) return;
    const e = ctx.enemy.getEnemyById(enemyId);
    if (!e) {
      removeDeadUnit(enemyId);
      return;
    }
    if (e.hp <= 0) {
      removeDeadUnit(enemyId);
      return;
    }
    log.addCombatLog({
      actorType: 'system',
      actorId: 'system',
      actorName: '系统',
      eventType: 'combat_event',
      isCrit: false,
      isDodge: false,
      message: `${e.name} 行动超时，自动进入防御姿态`
    });
    runEnemyDefend(e);
  }

  /** 远控单位是否已阵亡（供 net 运行时同步快照里的 alive 标记） */
  function isRemoteEnemyAlive(enemyId: string): boolean {
    const e = ctx.enemy.getEnemyById(enemyId);
    return !!e && e.hp > 0;
  }

  /**
   * 结束某远控单位当前的回合（不追加行动日志）
   *
   * N6 余项供「召唤宠物占回合」使用：召唤意图本身就是该回合的行动，
   * 引擎落地召唤后由 net 侧调用本入口收掉回合（判定 + 推进），
   * 门禁与 `applyRemoteEnemyAction` 的第四道完全一致（防迟到报文）。
   * 与 `runSkip` 的区别只有日志：召唤已有自己的播报，不再补「没有采取行动」。
   */
  function finishUnitTurn(enemyId: string): RemoteEnemyActionResult {
    if (state.state.value !== 'fighting') return reject('当前不在战斗中');
    if (!state.isRemoteEnemyUnit(enemyId)) return reject('该单位不是远控单位');
    const currentUnit = state.initiativeOrder.value[state.currentInitiativeIndex.value];
    if (currentUnit !== enemyId) return reject('现在不是该单位的行动回合');
    settleTurn();
    return { success: true, message: '回合已结束' };
  }

  return {
    applyRemoteEnemyAction,
    defendForTimeout,
    isRemoteEnemyAlive,
    runUnitTurn,
    finishUnitTurn
  };
}
