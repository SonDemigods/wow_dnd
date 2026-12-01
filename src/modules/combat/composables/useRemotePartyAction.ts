/**
 * 联机队友行动执行层（N1 战斗协作，房主侧）
 *
 * 房主是数值唯一权威：队友只上报意图，实际执行发生在房主浏览器的战斗引擎里。
 * 本 composable 是「队友意图 → 既有伤害管线」的**唯一**入口，刻意不复用
 * `usePlayerAction`（那条链绑定的是本机角色的被动 / 套装 / 资源系统 / 法力池，
 * 套到远程单位身上会错误触发房主的被动与扣费），而是只借用同一套
 * **伤害管线**（`processDamagePipeline` + 暴击 / 闪避 + Boss 防御机制），
 * 保证队友造成的伤害与房主同一条公式。
 *
 * v1 支持面（明确边界，超出即拒绝并出中文日志）：
 * - 普攻、伤害型技能（`physical_damage` / `magic_damage`）、防御、跳过
 * - 不支持消耗品、治疗 / 增益型技能（那需要先解决"效果挂到谁的容器"的归属问题）
 *
 * @module combat
 */
import { CRIT_DAMAGE_MULTIPLIER, DEFEND_DEFENSE_BONUS, DEFEND_DURATION_TURNS } from '@/config/combat';
import { calculateSkillDamage, type Skill } from '@/modules/skill';
import { eventBus, GameEvents } from '@/modules/bus';
import type { CombatPartyIntent, CombatPartyUnit, CombatResult } from '../types';
import type { ICombatContext } from '../combatContext';
import type { Effect, EffectContext, DamageType } from '../effects';
import { createEmptyContainer } from '../effects';
import { rollCritical, rollDodge, resolveCombatOutcome } from '../service';
import { processDamagePipeline } from '../effects';
import { addEffectToContainer } from '../effects';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useBossMechanics } from './useBossMechanics';

/** 队友行动执行结果（`success=false` 时不消耗回合，由调用方回执拒绝原因） */
export interface RemotePartyActionResult {
  success: boolean;
  /** 面向 UI / 网络的中文说明 */
  message: string;
  /** 实际造成的伤害（命中时才有） */
  damage?: number;
}

/** 拒绝结果快捷构造 */
function reject(message: string): RemotePartyActionResult {
  return { success: false, message };
}

export function useRemotePartyAction(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6 口径：需要读敌人实例并写入其 HP，因此用完整上下文
  ctx: ICombatContext,
  boss: ReturnType<typeof useBossMechanics>,
  endCombat: (result: CombatResult) => void,
  /** 回合推进入口（由 store 注入 `initiative.advanceToNextUnit`，避免与本层互相 import） */
  advance: () => void
) {
  /**
   * 构造队友单位的效果上下文
   *
   * `ownerType` 取 `'player'`：队友属玩家侧，`EffectContext` 的 ownerType 枚举没有、
   * 也不需要第四个取值（v1 没有任何效果会挂到队友容器上，这里只作为减伤公式的入参）。
   */
  function createUnitContext(unit: CombatPartyUnit): EffectContext {
    return {
      ownerId: unit.id,
      ownerType: 'player',
      baseStats: {
        physicalAttack: unit.physicalAttack,
        physicalDefense: unit.physicalDefense,
        magicAttack: unit.magicAttack,
        magicDefense: unit.magicDefense,
        speed: unit.speed
      },
      currentHp: unit.hp,
      maxHp: unit.maxHp
    };
  }

  /**
   * 行动结束后判定胜负并推进回合
   *
   * 顺序不能反：`endCombat` 内部会 `cleanup()` 清空先攻序，此时再 `advance()`
   * 会拿到空数组（虽不崩，但白跑一次）。因此先判 outcome，仍在战斗中才推进。
   */
  function settleTurn(): void {
    const outcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
    if (outcome) {
      endCombat(outcome);
      return;
    }
    if (state.state.value === 'fighting') advance();
  }

  /** 伤害落账（含 Boss 防御机制与反击机制，与房主普攻同一条链路） */
  function dealDamageToEnemy(
    unit: CombatPartyUnit,
    targetId: string,
    rawDamage: number,
    isCrit: boolean,
    damageType: DamageType,
    skillName?: string
  ): RemotePartyActionResult {
    const target = state.enemies.value.find(e => e.id === targetId);
    if (!target || target.hp <= 0) return reject('目标不存在或已被击败');

    // N6 收尾：协作队友的宠物与野怪同库同列（为的是复用整条敌人链路），
    // 而客侧 targetId 不可信 → 房主侧必须有权威守卫。命中友宠即拒，
    // 且 `reject` 不推进回合（回合留在该队友手里），客侧收到 `illegal_intent`
    // 后可改选真目标，不会被一次误点白白耗掉回合。
    if (state.remotePetUnits.value.some(u => u.side === 'friendly' && u.enemyId === targetId)) {
      return reject('不能攻击友方宠物');
    }

    // 闪避由被攻击方判定，与房主普攻同口径（dodgeChance 是百分比整数）
    if (rollDodge((target.dodgeChance || 0) / 100)) {
      log.addCombatLog({
        actorType: 'player',
        actorId: unit.id,
        actorName: unit.name,
        eventType: 'combat_miss',
        targetType: 'enemy',
        targetId: target.id,
        targetName: target.name,
        isCrit: false,
        isDodge: true,
        message: `${unit.name} 的攻击被 ${target.name} 闪避了！`
      });
      eventBus.emit(GameEvents.COMBAT_DODGE, {
        attackerName: unit.name,
        dodgerName: target.name,
        dodgerType: 'enemy'
      });
      settleTurn();
      return { success: true, message: `${target.name} 闪避了攻击`, damage: 0 };
    }

    const defenderContainer = state.enemyEffects.value[target.id] ?? createEmptyContainer();
    const pipe = processDamagePipeline(
      state.effectRegistry,
      createEmptyContainer(),
      defenderContainer,
      createUnitContext(unit),
      log.createEnemyEffectContext(target),
      damageType,
      rawDamage,
      undefined,
      undefined,
      { positionMultiplier: state.getPositionDamageMultiplier(target.id, damageType) }
    );

    const withCrit = Math.floor(pipe.finalDamage * (isCrit ? CRIT_DAMAGE_MULTIPLIER : 1));
    const { damage } = boss.applyBossDefenseMechanics(target, withCrit);
    let isDead = false;
    if (damage > 0) isDead = ctx.enemy.takeDamage(target.id, damage);
    boss.applyBossCounterMechanics(target, damage);

    const actionLabel = skillName ? `技能「${skillName}」` : '攻击';
    log.addCombatLog({
      actorType: 'player',
      actorId: unit.id,
      actorName: unit.name,
      eventType: 'combat_damage',
      targetType: 'enemy',
      targetId: target.id,
      targetName: target.name,
      skillName,
      damage,
      isCrit,
      isDodge: false,
      message: `${unit.name} 的${actionLabel}对 ${target.name} 造成 ${damage} 点${damageType === 'magical' ? '魔法' : '物理'}伤害${isCrit ? '（暴击）' : ''}！`
    });

    eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
      amount: damage,
      damageType: damageType === 'magical' ? 'magic' : 'physical',
      targetName: target.name || '敌人',
      actorType: 'player',
      enemyId: target.id,
      isCrit
    });

    if (isDead) {
      log.addCombatLog({
        actorType: 'system',
        actorId: 'system',
        actorName: '系统',
        eventType: 'combat_event',
        targetType: 'enemy',
        targetId: target.id,
        targetName: target.name,
        isCrit: false,
        isDodge: false,
        message: `${target.name} 被 ${unit.name} 击败了！`
      });
    }

    settleTurn();
    return { success: true, message: `造成 ${damage} 点伤害`, damage };
  }

  // ==================== 四类行动 ====================

  function runAttack(unit: CombatPartyUnit, targetId: string | undefined): RemotePartyActionResult {
    if (!targetId) return reject('未指定攻击目标');
    return dealDamageToEnemy(unit, targetId, unit.physicalAttack, rollCritical(unit.critChance / 100), 'physical');
  }

  function runSkill(
    unit: CombatPartyUnit,
    skillId: string | undefined,
    targetId: string | undefined
  ): RemotePartyActionResult {
    if (!skillId) return reject('未指定技能');
    if (!targetId) return reject('未指定技能目标');
    if (!unit.skillIds.includes(skillId)) return reject('该技能不在队友的技能列表内');

    const skill: Skill | null = ctx.skill.getSkill(skillId);
    if (!skill) return reject('技能不存在');
    // v1 队友只能打伤害：治疗 / 增益 / 减益需要先解决"效果容器归属"，否则会把 buff 挂到无人读取的容器上
    if (skill.type !== 'physical_damage' && skill.type !== 'magic_damage') {
      return reject('队友暂时只能使用伤害型技能');
    }

    const cost = skill.mpCost ?? 0;
    if (unit.mana < cost) return reject(`${unit.name} 的法力不足`);

    const base = calculateSkillDamage(skill, unit.stats, undefined, unit.level);
    const damageType: DamageType = skill.type === 'magic_damage' ? 'magical' : 'physical';
    const result = dealDamageToEnemy(
      unit,
      targetId,
      Math.max(1, base),
      rollCritical(unit.critChance / 100),
      damageType,
      skill.name
    );
    // 法力只在行动真正成立时扣除：被拒绝（目标已死等）不应白扣蓝
    if (result.success) unit.mana = Math.max(0, unit.mana - cost);
    return result;
  }

  function runDefend(unit: CombatPartyUnit): RemotePartyActionResult {
    const effect: Effect = {
      id: `defend_stance_${unit.id}`,
      type: 'defend_stance',
      remainingTurns: DEFEND_DURATION_TURNS,
      value: DEFEND_DEFENSE_BONUS,
      source: 'player',
      sourceName: unit.name,
      stackStrategy: 'replace'
    };
    // v1 敌方 AI 不会选中队友，因此这个减伤效果当前只随快照透出、不参与承伤结算；
    // 写入 enemyEffects 容器是为了与玩家 / 宠物同构，等敌方目标集合扩到队友时无需再改此处。
    addEffectToContainer(
      (state.enemyEffects.value[unit.id] ??= createEmptyContainer()),
      effect,
      state.effectRegistry
    );
    log.addCombatLog({
      actorType: 'player',
      actorId: unit.id,
      actorName: unit.name,
      eventType: 'combat_defend',
      isCrit: false,
      isDodge: false,
      message: `${unit.name} 进入防御姿态！`
    });
    settleTurn();
    return { success: true, message: '进入防御姿态' };
  }

  function runSkip(unit: CombatPartyUnit): RemotePartyActionResult {
    log.addCombatLog({
      actorType: 'system',
      actorId: 'system',
      actorName: '系统',
      eventType: 'combat_event',
      isCrit: false,
      isDodge: false,
      message: `${unit.name} 没有采取行动`
    });
    settleTurn();
    return { success: true, message: '已跳过回合' };
  }

  /**
   * 执行一条远程队友意图
   *
   * 回合归属校验在本层兜底（net 运行时也会先校验一次）：先攻序才是回合归属的唯一权威，
   * 网络报文可能迟到，两层都认同一个判据才不会双算。
   */
  function applyRemotePartyAction(
    unitId: string,
    intent: CombatPartyIntent
  ): RemotePartyActionResult {
    if (state.state.value !== 'fighting') return reject('当前不在战斗中');
    const unit = state.findPartyUnit(unitId);
    if (!unit) return reject('队友单位不存在');
    if (!unit.alive || unit.hp <= 0) return reject('该队友已阵亡');
    const currentUnit = state.initiativeOrder.value[state.currentInitiativeIndex.value];
    if (currentUnit !== unitId) return reject('现在不是该队友的行动回合');

    switch (intent.kind) {
      case 'attack':
        return runAttack(unit, intent.targetId);
      case 'skill':
        return runSkill(unit, intent.skillId, intent.targetId);
      case 'defend':
        return runDefend(unit);
      case 'skip':
        return runSkip(unit);
      default:
        return reject('未知的行动类型');
    }
  }

  /**
   * 召唤成立后的队友回合收口（N6 收尾：协作客侧宠物「召唤 = 本回合行动」）
   *
   * 对位对战的 `finishRemoteEnemyTurn`：校验回合归属后直接走 `settleTurn`
   * （判胜负 + 推进），**不写**「没有采取行动」日志——召唤不是跳过，
   * 召唤播报由 `summonRemotePet` 单点发出。归属校验与 `applyRemotePartyAction`
   * 同款：先攻序才是回合归属的唯一权威；不校验存活（召唤者可能在等待窗口内阵亡，
   * 宠物既已成立就照常收回合，与对战口径一致）。
   */
  function finishUnitTurn(unitId: string): RemotePartyActionResult {
    if (state.state.value !== 'fighting') return reject('当前不在战斗中');
    const unit = state.findPartyUnit(unitId);
    if (!unit) return reject('队友单位不存在');
    const currentUnit = state.initiativeOrder.value[state.currentInitiativeIndex.value];
    if (currentUnit !== unitId) return reject('现在不是该队友的行动回合');
    settleTurn();
    return { success: true, message: '召唤已作为该队友的本回合行动' };
  }

  /** 队友是否已阵亡（供 net 运行时同步快照里的 alive 标记） */
  function isPartyUnitAlive(unitId: string): boolean {
    const unit = state.findPartyUnit(unitId);
    return !!unit && unit.alive && unit.hp > 0;
  }

  /**
   * 轮到某队友行动
   *
   * 战斗模块不 import net（依赖方向：net 在上、combat 在下），因此这里按 code_rule
   * 的「跨模块业务通知例外」发一个最小信号事件，由 net 的房主运行时监听并负责
   * 收集远程意图 / 回合超时按防御代打。
   */
  function runUnitTurn(unitId: string): void {
    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId });
  }

  return {
    applyRemotePartyAction,
    finishUnitTurn,
    isPartyUnitAlive,
    runUnitTurn
  };
}
