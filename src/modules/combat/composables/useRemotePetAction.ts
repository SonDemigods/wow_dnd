/**
 * 客侧宠物行动执行层（N6 PvP 对战 + N6 收尾协作，房主侧）
 *
 * 客侧猎人 / 术士的宠物在房主引擎里是一个**敌方侧** `EnemyInstance`（net 侧按房主
 * 复算的宠物实例构造），外加 `state.remotePetUnits` 里的一条平行注册记录
 * （技能 / 冷却 / 持续等宠物专有状态）。轮到它时引擎**不等网络意图**：宠物在单机里
 * 就是 AI 自动单位，房主引擎按同一套宠物 AI（`selectPetAction`）代走，这正是设计稿
 * 8.4「宠物随主人进入对战、客侧不开放操作位」的落地形态。
 *
 * 两个方向由 `CombatRemotePetUnit.side` 分叉（共用回合执行、tick、冷却与离场收口）：
 * - `hostile`（缺省，对战）：主人是敌方侧化身，宠物打**房主玩家侧**，整套借
 *   `enemy.enemyAttackWithSkill` 原语（下文第 1 条约束）；
 * - `friendly`（N6 收尾，协作）：主人是玩家侧队友，宠物打**敌人**，
 *   照单机 `usePetAction.petTakeTurn` 自己写结算（`executeFriendlyPetTurn`）。
 *
 * 三条设计约束：
 * 1. **零复制结算公式**：伤害把 `calculatePetSkillDamage`（含主人攻强继承）× 宠物天赋
 *    倍率的基数交给 `enemy.enemyAttackWithSkill` 原语——闪避 / 暴击 / 防御管线 / 站位 /
 *    玩家侧 AOE 分摊（`ENEMY_AOE_DAMAGE_MULTIPLIER`，与 `PET_SUMMON_CONFIG.aoeDamageMultiplier`
 *    同为 0.8 的三侧统一口径，因此这里**不再乘**宠物侧分摊系数，避免双重衰减）/
 *    嘲讽与概率转火房主宠物，全部复用敌人攻击的既有路径。
 *    与单机 `usePetAction` 的既有偏差仅剩两处 v1 口径（均在代码内注释标位）：
 *    天赋倍率烘焙进管线前的基数（单机是管线后）、附带效果的落点按单位侧别映射。
 * 2. **HP 权威在敌人实例**：`unit.instance.hp` 不参与结算；宠物承伤 / DOT / 护盾全部
 *    走敌人实例与 `enemyEffects[宠物id]`，点选目标、快照投影、死亡清理零改动复用。
 * 3. **胜负只看化身**：结算统一用 `state.outcomeEnemies`（已剔除宠物），化身死亡即收场，
 *    宠物存活不拖局。
 *
 * 生命周期分工：召唤注入门禁与实例构造在 net 房主运行时（阶段 4）；本层负责
 * 回合执行、每轮开始的 tick（冷却 / 持续耗尽离场 / 阵亡检测 / 重召冷却推进）
 * 与离场收口。
 *
 * @module combat
 */
import { calculatePetSkillDamage, PET_SUMMON_CONFIG, selectPetAction, setSkillCooldown, tickSkillCooldowns, type PetSkill } from '../pets';
import { CRIT_DAMAGE_MULTIPLIER, TALENT_PET_DAMAGE_MULTIPLIER_MAX } from '@/config/combat';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  applyEffect,
  removeEffectFromContainer,
  generateEffectId,
  createEmptyContainer,
  isBuffEffectType,
  processDamagePipeline,
  type DamageType,
  type EffectContainer,
  type EffectContext,
} from '../effects';
import type { CombatLog, CombatPartyUnit, CombatRemotePetUnit, CombatResult } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import type { ICombatContext } from '../combatContext';
import { rollCritical, rollDodge, resolveCombatOutcome } from '../service';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useEnemyAction } from './useEnemyAction';
import type { useBossMechanics } from './useBossMechanics';

export function useRemotePetAction(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  ctx: ICombatContext,
  /** 敌方行动执行件（普攻 / 技能结算原语的现成实现，同 useRemoteEnemyAction 的注入） */
  enemy: ReturnType<typeof useEnemyAction>,
  /**
   * Boss 机制件（N6 收尾：友方宠打敌人要过 Boss 防御 / 反击 / 复活）
   *
   * 对战路径不需要它（宠物的攻击原语 `enemyAttackWithSkill` 内部不含 Boss 反击给
   * 攻击者的分支），协作友方宠是**自己写结算**，必须显式接上，否则打 Boss 会绕过
   * 无敌 / 护盾并丢掉反击。
   */
  boss: ReturnType<typeof useBossMechanics>,
  endCombat: (result: CombatResult) => void,
  /** 回合推进入口（store 注入 `initiative.advanceToNextUnit`，避免互相 import） */
  advance: () => void,
  /** 空顺位清理并推进（store 注入 `initiative.removeUnitFromOrderAndAdvance`） */
  removeDeadUnit: (enemyId: string) => void,
  /** 空顺位清理但**不**推进（轮头 tick / 他人回合中途离场专用，吞顺位风险见该函数注释） */
  removeUnitFromOrderOnly: (enemyId: string) => void,
) {
  const { addCombatLog, createEnemyEffectContext, createPlayerEffectContext } = log;

  /** 宠物日志统一口径：actorType='pet'、actorId=宠物敌人实例 ID（客侧镜像按 ID 归类着色） */
  function addPetLog(
    unit: CombatRemotePetUnit,
    partial: Omit<CombatLog, 'combatId' | 'battleLogId' | 'timestamp' | 'turn' | 'actorType' | 'actorId' | 'actorName'>,
  ): void {
    addCombatLog({
      actorType: 'pet',
      actorId: unit.enemyId,
      actorName: unit.instance.name,
      ...partial,
    });
  }

  /**
   * 宠物离场（阵亡 / 持续耗尽 / 幽灵记录清理）
   *
   * 动作集合：摘注册表 → 删敌人实例 → 摘先攻顺位（含效果容器，不推进回合）→
   * 阵亡时写重召冷却（与单机 `tickPetTurn` 的死亡惩罚口径一致：**持续耗尽离场不给冷却**）。
   *
   * 调用方负责回合推进：轮到它时它自己已死的路径（`runUnitTurn`）离场后调 `advance()`；
   * 轮头 tick 与他人回合中途离场不推进（此刻没有任何单位的回合被消费）。
   */
  function departPet(enemyId: string, died: boolean): void {
    const unit = state.removeRemotePetUnit(enemyId);
    if (!unit) return;
    const e = ctx.enemy.getEnemyById(enemyId);
    const name = e?.name ?? unit.instance.name;
    if (e) ctx.enemy.deleteEnemy(enemyId);
    removeUnitFromOrderOnly(enemyId);
    if (died) {
      state.setRemotePetResummonCooldown(unit.peerId, PET_SUMMON_CONFIG.resummonCooldownTurns);
      addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: enemyId,
        targetName: name, isCrit: false, isDodge: false,
        message: `${name} 阵亡！${PET_SUMMON_CONFIG.resummonCooldownTurns} 回合后可重新召唤`,
      });
    } else {
      addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: enemyId,
        targetName: name, isCrit: false, isDodge: false,
        message: `${name} 持续时间结束，回到了主人身边`,
      });
    }
  }

  /**
   * 施加宠物技能的附带效果与驱散（与单机 `usePetAction.applyPetSkillEffects` 同结构）
   *
   * 效果容器按「客侧宠物视角的侧别」映射（v1 口径，与单机的差异均已显式声明）：
   * - `enemy`（单机打敌方怪）→ 房主玩家效果容器 `playerEffects`。玩家侧 AOE 的逐目标
   *   spread 只有房主玩家一个落点（房主宠物不吃敌方技能的敌方附加效果，与单机
   *   「敌方 AOE 不带敌宠 debuff」同一简化）；
   * - `self` → `enemyEffects[宠物id]`（宠物实体自身的容器，tick / 减速 / 攻 buff 全复用）；
   * - `owner` → `enemyEffects[化身id]`（主人化身的敌人容器；化身实体已不在场时跳过）。
   */
  function applyPetSkillEffects(unit: CombatRemotePetUnit, e: EnemyInstance, skill: PetSkill): void {
    const petCtx = createEnemyEffectContext(e);

    // 驱散先行（吞噬魔法等：先驱散再结算附带效果，与单机顺序一致）
    if (skill.dispel) {
      const { target: dispelTarget, count, kind } = skill.dispel;
      const container: EffectContainer = dispelTarget === 'enemy'
        ? state.playerEffects.value
        : (state.enemyEffects.value[unit.enemyId] ??= createEmptyContainer());
      const targetName = dispelTarget === 'enemy' ? ctx.character.name : e.name;
      const isBuffKind = kind === 'buff';
      let removed = 0;
      for (const effect of [...container.effects]) {
        if (removed >= count) break;
        if (isBuffEffectType(effect.type) === isBuffKind) {
          removeEffectFromContainer(container, effect.type, state.effectRegistry, petCtx);
          removed++;
        }
      }
      if (removed > 0) {
        addPetLog(unit, {
          eventType: 'combat_skill_cast',
          skillId: skill.id,
          skillName: skill.name,
          isCrit: false,
          isDodge: false,
          message: `${e.name} 的 ${skill.name} 驱散了 ${targetName} 的 ${removed} 个${kind === 'buff' ? '增益' : '减益'}效果`,
        });
      }
    }

    for (const fx of skill.effects ?? []) {
      let container: EffectContainer | null = null;
      let effectCtx = petCtx;
      if (fx.target === 'enemy') {
        container = state.playerEffects.value;
        effectCtx = createPlayerEffectContext();
      } else if (fx.target === 'self') {
        container = state.enemyEffects.value[unit.enemyId] ??= createEmptyContainer();
      } else {
        const avatar = ctx.enemy.getEnemyById(unit.avatarEnemyId);
        // 主人化身实体已不在场（离场清理后 owner 增益无承载单位）：静默跳过，
        // 不为它新建孤儿容器（那会随 enemyEffects 泄漏一个永不 tick 的键）
        if (!avatar) continue;
        container = state.enemyEffects.value[unit.avatarEnemyId] ??= createEmptyContainer();
        effectCtx = createEnemyEffectContext(avatar);
      }
      applyEffect(state.effectRegistry, container, {
        id: generateEffectId(),
        type: fx.type,
        remainingTurns: fx.turns,
        value: fx.value,
        source: 'skill',
        sourceName: skill.name,
      }, effectCtx);
    }
  }

  /**
   * 友方宠（协作队友宠物）的效果容器
   *
   * 与对战路径同一落点：宠物是敌人库里的实体，承伤 / DOT / buff 一律寄存在
   * `enemyEffects[宠物id]`（`PetInstance.effects` 不参与结算，见文件头第 2 条口径），
   * 因此轮头 `tickAllEffects` 对它的 tick 零改动生效。
   */
  function friendlyPetContainer(unit: CombatRemotePetUnit): EffectContainer {
    return (state.enemyEffects.value[unit.enemyId] ??= createEmptyContainer());
  }

  /**
   * 主人（玩家侧队友）的效果容器与上下文（友方宠 `owner` 类附带效果的落点）
   *
   * 落点 `enemyEffects['party:<peer>']` 与 `useRemotePartyAction.runDefend` 同一处：
   * 队友的效果也寄存在敌人键控表里（v1 敌方 AI 不选队友，效果先随快照透出）。
   * `ownerType: 'player'` 同样沿用该处口径——队友属玩家侧，枚举不需要第四取值。
   *
   * @returns 队友单位已不在场（离房收口后）时返回 null，调用方跳过施加，
   *          不给一个不存在的单位建孤儿容器
   */
  function ownerPartyContext(unitId: string): { container: EffectContainer; effectCtx: EffectContext } | null {
    const party: CombatPartyUnit | undefined = state.findPartyUnit(unitId);
    if (!party) return null;
    return {
      container: state.enemyEffects.value[party.id] ??= createEmptyContainer(),
      effectCtx: {
        ownerId: party.id,
        ownerType: 'player',
        baseStats: {
          physicalAttack: party.physicalAttack,
          physicalDefense: party.physicalDefense,
          magicAttack: party.magicAttack,
          magicDefense: party.magicDefense,
          speed: party.speed,
        },
        currentHp: party.hp,
        maxHp: party.maxHp,
      },
    };
  }

  /**
   * 友方宠的附带效果与驱散（`applyPetSkillEffects` 的方向反转版）
   *
   * 落点映射回到单机 `usePetAction.applyPetSkillEffects` 的语义（宠打敌人）：
   * `enemy` → 逐个命中目标的敌人容器；`self` → 宠物容器；`owner` → 主人的队友容器。
   * `enemy` 类逐目标施加、`self` / `owner` 只施加一次，也与单机 P21-007 口径一致。
   */
  function applyFriendlyPetEffects(
    unit: CombatRemotePetUnit,
    petEntity: EnemyInstance,
    skill: PetSkill,
    targets: readonly EnemyInstance[],
  ): void {
    const petContainer = friendlyPetContainer(unit);
    const petCtx = createEnemyEffectContext(petEntity);
    const primaryTarget = targets[0] ?? null;

    // 驱散先行（先驱散再结算附带效果，与单机顺序一致）
    if (skill.dispel) {
      const { target: dispelTarget, count, kind } = skill.dispel;
      const container: EffectContainer | null = dispelTarget === 'enemy'
        ? (primaryTarget ? (state.enemyEffects.value[primaryTarget.id] ??= createEmptyContainer()) : null)
        : petContainer;
      if (container) {
        const isBuffKind = kind === 'buff';
        let removed = 0;
        for (const effect of [...container.effects]) {
          if (removed >= count) break;
          if (isBuffEffectType(effect.type) === isBuffKind) {
            removeEffectFromContainer(
              container,
              effect.type,
              state.effectRegistry,
              dispelTarget === 'enemy' && primaryTarget ? createEnemyEffectContext(primaryTarget) : petCtx,
            );
            removed++;
          }
        }
        if (removed > 0) {
          const targetName = dispelTarget === 'enemy' ? (primaryTarget?.name ?? '敌人') : petEntity.name;
          addPetLog(unit, {
            eventType: 'combat_skill_cast',
            skillId: skill.id,
            skillName: skill.name,
            isCrit: false,
            isDodge: false,
            message: `${petEntity.name} 的 ${skill.name} 驱散了 ${targetName} 的 ${removed} 个${kind === 'buff' ? '增益' : '减益'}效果`,
          });
        }
      }
    }

    for (const fx of skill.effects ?? []) {
      const isEnemyEffect = fx.target === 'enemy';
      const receivers: (EnemyInstance | null)[] = isEnemyEffect ? [...targets] : [primaryTarget];
      for (const receiver of receivers) {
        let container: EffectContainer | null = null;
        let effectCtx: EffectContext = petCtx;
        if (isEnemyEffect) {
          if (!receiver) continue;
          container = state.enemyEffects.value[receiver.id] ??= createEmptyContainer();
          effectCtx = createEnemyEffectContext(receiver);
        } else if (fx.target === 'self') {
          container = petContainer;
        } else {
          const owner = ownerPartyContext(unit.avatarEnemyId);
          if (!owner) continue;
          container = owner.container;
          effectCtx = owner.effectCtx;
        }
        applyEffect(state.effectRegistry, container, {
          id: generateEffectId(),
          type: fx.type,
          remainingTurns: fx.turns,
          value: fx.value,
          source: 'skill',
          sourceName: skill.name,
        }, effectCtx);
      }
    }
  }

  /**
   * 友方宠对单个目标结算一次技能伤害
   *
   * 结算链与单机 `usePetAction.strikePetTarget` 同序：伤害管线（攻方容器 = 宠物容器、
   * 含站位衰减）→ 天赋倍率（钳上限）→ 逐目标暴击 → Boss 防御机制 → takeDamage →
   * Boss 反击 → 事件与日志。两处有意的偏差：
   * 1. 暴击倍率取定值 `CRIT_DAMAGE_MULTIPLIER`：队友宠物没有房主的暴击词条 /
   *    天赋 / 套装可吃（那些属于房主自己），与 `useRemotePartyAction` 同一保守口径；
   * 2. Boss 反击 / 反伤用回调落到**宠物实体**（单机 P9-010 同款）：这是友方宠
   *    唯一允许掉血的来源，宠被打死后由下一次轮头 tick 或它自己回合的 `hp<=0`
   *    分支按阵亡收口并写入重召冷却。
   */
  function strikeFriendlyPetTarget(
    unit: CombatRemotePetUnit,
    petEntity: EnemyInstance,
    skill: PetSkill,
    target: EnemyInstance,
    baseDamage: number,
    damageType: DamageType,
    combinedMult: number,
    critChance: number,
  ): void {
    const pipe = processDamagePipeline(
      state.effectRegistry,
      friendlyPetContainer(unit),
      state.enemyEffects.value[target.id] ?? createEmptyContainer(),
      createEnemyEffectContext(petEntity),
      createEnemyEffectContext(target),
      damageType,
      baseDamage,
      undefined,
      undefined,
      { positionMultiplier: state.getPositionDamageMultiplier(target.id, damageType) },
    );

    const isCrit = rollCritical(critChance / 100);
    // 取整口径同单机 P19-013：先合区取整 → 乘暴击 → 再取整
    const preCrit = Math.floor(pipe.finalDamage * combinedMult);
    const finalDamage = Math.floor(preCrit * (isCrit ? CRIT_DAMAGE_MULTIPLIER : 1));

    if (finalDamage <= 0) {
      addPetLog(unit, {
        eventType: 'combat_skill_cast',
        targetType: 'enemy',
        targetId: target.id,
        targetName: target.name,
        skillId: skill.id,
        skillName: skill.name,
        damage: 0,
        isCrit: false,
        isDodge: false,
        message: `${petEntity.name} 的 ${skill.name} 被 ${target.name} 的护盾完全吸收！`,
      });
      return;
    }

    const { damage } = boss.applyBossDefenseMechanics(target, finalDamage);
    let killed = false;
    if (damage > 0) {
      killed = ctx.enemy.takeDamage(target.id, damage);
      if (killed) boss.checkBossRevive(target);
    }
    boss.applyBossCounterMechanics(
      target,
      damage,
      (amount) => { ctx.enemy.takeDamage(unit.enemyId, amount); },
      petEntity.name,
    );

    if (damage > 0) {
      eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
        amount: damage,
        damageType: damageType === 'magical' ? 'magic' : 'physical',
        targetName: target.name || '敌人',
        actorType: 'pet',
        enemyId: target.id,
        isCrit,
      });
      if (isCrit) {
        eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
          amount: damage,
          damageType: damageType === 'magical' ? 'magic' : 'physical',
          targetName: target.name || '敌人',
          actorType: 'pet',
        });
      }
    }

    addPetLog(unit, {
      eventType: 'combat_damage',
      targetType: 'enemy',
      targetId: target.id,
      targetName: target.name,
      skillId: skill.id,
      skillName: skill.name,
      damage,
      isCrit,
      isDodge: false,
      message: damage <= 0
        ? `${petEntity.name} 的 ${skill.name} 对 ${target.name} 未造成伤害！`
        : `${petEntity.name} 使用 ${skill.name} 对 ${target.name} 造成 ${damage} 点伤害！${isCrit ? ' 暴击！' : ''}`,
    });
  }

  /**
   * 友方宠行动（N6 收尾：协作客侧宠物并入房主引擎）
   *
   * 与对战宠物**方向相反**：对战宠打房主玩家侧（整套复用 `enemy.enemyAttackWithSkill`
   * 原语），协作宠打**敌人**，因此这里照单机 `usePetAction.petTakeTurn` 自己写结算：
   * 目标集 `attackableEnemies`（不含友宠自己）、单体取房主当前目标、AOE 全体逐目标闪避、
   * 每目标 ×`PET_SUMMON_CONFIG.aoeDamageMultiplier` 分摊。
   *
   * v1 口径：目标由房主侧决定（当前锁定目标），客侧不开放宠物技能与目标选择——
   * 与「宠物随主人进场、由房主 AI 代走」的对战口径同源，只是主人换成了队友。
   */
  function executeFriendlyPetTurn(unit: CombatRemotePetUnit, e: EnemyInstance): void {
    const skill = selectPetAction(unit.instance);
    unit.instance = setSkillCooldown(unit.instance, skill.id);

    const primary = state.currentTarget.value;
    const targets: EnemyInstance[] = skill.aoe
      ? [...state.attackableEnemies.value]
      : primary
        ? [primary]
        : [];
    if (targets.length === 0) {
      addPetLog(unit, {
        eventType: 'combat_event',
        isCrit: false,
        isDodge: false,
        message: `${e.name} 找不到攻击目标`,
      });
      return;
    }

    // 闪避逐目标判定：被闪避的目标单独落空（单机 P21-007 口径）
    const targetsEnemy = skill.damageMultiplier > 0
      || (skill.effects ?? []).some(fx => fx.target === 'enemy')
      || skill.dispel?.target === 'enemy';
    const hitTargets: EnemyInstance[] = [];
    for (const hit of targets) {
      if (targetsEnemy && rollDodge((hit.dodgeChance || 0) / 100)) {
        addPetLog(unit, {
          eventType: 'combat_miss',
          targetType: 'enemy',
          targetId: hit.id,
          targetName: hit.name,
          skillId: skill.id,
          skillName: skill.name,
          isCrit: false,
          isDodge: true,
          message: `${e.name} 的 ${skill.name} 被 ${hit.name} 闪避了！`,
        });
        continue;
      }
      hitTargets.push(hit);
    }
    if (hitTargets.length === 0) return;

    applyFriendlyPetEffects(unit, e, skill, hitTargets);

    if (skill.damageMultiplier <= 0) {
      addPetLog(unit, {
        eventType: 'combat_skill_cast',
        skillId: skill.id,
        skillName: skill.name,
        isCrit: false,
        isDodge: false,
        message: `${e.name} 使用了 ${skill.name}`,
      });
      return;
    }

    // 每目标基数：宠物伤害 + 主人攻强继承（`unit.attackBonus`，召唤时按自报面板派生）。
    // 范围分摊必须**显式**乘：本路径不走敌方攻击原语，没有 `ENEMY_AOE_DAMAGE_MULTIPLIER`
    // 代劳（与对战路径的这条差异是本函数与 `executePetTurn` 唯一容易搞反的地方）
    const perTarget = calculatePetSkillDamage(unit.instance, skill, unit.attackBonus);
    const baseDamage = skill.aoe
      ? Math.round(perTarget * PET_SUMMON_CONFIG.aoeDamageMultiplier)
      : perTarget;
    const talentMult = Math.min(unit.petDamageMultiplier, TALENT_PET_DAMAGE_MULTIPLIER_MAX);
    const combinedMult = talentMult > 0 ? 1 + talentMult : 1;
    // 暴击率取宠物实体上烘焙的值（`buildRemotePetEnemy` 按 `calculatePetCritChance` 写入）
    const critChance = e.critChance ?? 0;

    for (const target of hitTargets) {
      strikeFriendlyPetTarget(unit, e, skill, target, baseDamage, unit.damageType, combinedMult, critChance);
      // Boss 反击可能当场打死宠物：已阵亡的宠不能再继续输出（单机同口径 break）
      const self = ctx.enemy.getEnemyById(unit.enemyId);
      if (!self || self.hp <= 0) break;
    }
  }

  /** 执行一次宠物行动（技能决策 → 伤害 / 附带效果），不负责回合推进与胜负判定 */
  function executePetTurn(unit: CombatRemotePetUnit, e: EnemyInstance): void {
    // N6 收尾：协作宠与对战宠只差进攻方向，先分叉再各自结算（回合推进与胜负判定共用）
    if (unit.side === 'friendly') {
      executeFriendlyPetTurn(unit, e);
      return;
    }
    const skill = selectPetAction(unit.instance);
    // 冷却登记与单机 petStore.petTakeAction 同一行为：回退普攻（'basic_attack'）
    // 不在技能表内，setSkillCooldown 自然空转，无需特判
    unit.instance = setSkillCooldown(unit.instance, skill.id);

    if (skill.damageMultiplier > 0) {
      // 主人攻强继承与天赋倍率都在召唤时由房主复算预烘焙（unit.attackBonus /
      // unit.petDamageMultiplier），本层不回查任何 store / talents。
      // 形态倍率恒 1：宠物主人只可能是猎人 / 术士，没有德鲁伊形态。
      const perTarget = calculatePetSkillDamage(unit.instance, skill, unit.attackBonus);
      const capped = Math.min(unit.petDamageMultiplier, TALENT_PET_DAMAGE_MULTIPLIER_MAX);
      const combinedMult = capped > 0 ? 1 + capped : 1;
      // v1 口径：倍率烘焙进管线前基数（单机是管线后再乘），对战可接受、已在文件头声明。
      // 范围技能不再乘宠物侧 0.8 分摊——原语对 'all_enemies' 内部按同值的
      // ENEMY_AOE_DAMAGE_MULTIPLIER 分摊，双乘等于双倍衰减。
      const damage = Math.max(1, Math.round(perTarget * combinedMult));
      const result = enemy.enemyAttackWithSkill(
        damage,
        {
          id: skill.id,
          name: skill.name,
          // 原语按 skill.type 选物理 / 魔法防御减免；宠物伤害类型即主人职业口径
          type: unit.damageType === 'magical' ? 'magic_damage' : 'physical_damage',
          targetType: skill.aoe ? 'all_enemies' : 'single',
        },
        e,
      );
      // 攻击未成立（异常路径）：不结算附带效果，与单机「命中才附带」的顺序一致
      if (!result.success) return;
    } else {
      // 纯功能技能（增益 / 控制 / 驱散）：与单机同文案风格播报，随后结算附带效果
      addPetLog(unit, {
        eventType: 'combat_skill_cast',
        skillId: skill.id,
        skillName: skill.name,
        isCrit: false,
        isDodge: false,
        message: `${e.name} 使用了 ${skill.name}`,
      });
    }

    applyPetSkillEffects(unit, e, skill);
  }

  /** 行动结束后判定胜负并推进回合（口径同 useRemoteEnemyAction.settleTurn） */
  function settleTurn(): void {
    const outcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
    if (outcome) {
      endCombat(outcome);
      return;
    }
    if (state.state.value === 'fighting') advance();
  }

  /** 轮到某客侧宠物行动：实体检查 → 回合播报 → 执行 → 收口推进 */
  function runUnitTurn(enemyId: string): void {
    if (state.state.value !== 'fighting') return;
    const unit = state.findRemotePetUnit(enemyId);
    if (!unit) {
      // 注册表已被摘（本轮早前已离场）而顺位残留：清顺位并推进，不能停在空位
      removeDeadUnit(enemyId);
      return;
    }
    const e = ctx.enemy.getEnemyById(enemyId);
    if (!e) {
      // 敌人实例先没了（战斗清理 / 外部删除）：连记录一起收口，避免幽灵宠物
      state.removeRemotePetUnit(enemyId);
      removeDeadUnit(enemyId);
      return;
    }
    if (e.hp <= 0) {
      // AOE / DOT 提前击杀：阵亡离场（含重召冷却）+ 推进（顺位索引已由离场修正）
      departPet(enemyId, true);
      advance();
      return;
    }
    addCombatLog({
      actorType: 'system', actorId: 'system', actorName: '系统',
      eventType: 'combat_turn_start', isCrit: false, isDodge: false,
      message: `${e.name} 的回合`,
    });
    executePetTurn(unit, e);
    settleTurn();
  }

  /**
   * 每轮开始的宠物 tick（与房主宠物 `petTickTurn` 同一时机，由 useInitiative 轮头调用）
   *
   * 顺序：逐个宠物 → 幽灵记录清理 → 阵亡检测（重召冷却）→ 技能冷却 -1 →
   * 持续 -1（耗尽离场，不给冷却）；最后统一推进各位客侧玩家的重召冷却。
   * 与单机 `tickPetTurn` 的差集：单机在有宠时不动冷却（冷却只在无宠期倒数），
   * 这里同口径——冷却条目只在宠物离场后存在，有宠在场时其主人的条目本就不存在。
   */
  function tickUnits(): void {
    if (state.state.value !== 'fighting') return;
    for (const unit of [...state.remotePetUnits.value]) {
      const e = ctx.enemy.getEnemyById(unit.enemyId);
      if (!e) {
        state.removeRemotePetUnit(unit.enemyId);
        continue;
      }
      if (e.hp <= 0) {
        departPet(unit.enemyId, true);
        continue;
      }
      let next = tickSkillCooldowns(unit.instance);
      if (next.durationRemaining > 0) {
        next = { ...next, durationRemaining: next.durationRemaining - 1 };
        unit.instance = next;
        if (next.durationRemaining <= 0) {
          departPet(unit.enemyId, false);
          continue;
        }
      } else {
        unit.instance = next;
      }
    }
    state.tickRemotePetResummonCooldowns();
  }

  /**
   * 主人离房时的宠物收口（N6 收尾：协作队友携宠离场）
   *
   * 与 `departPet` 的差别只在**语义**：人没了不是宠打不动了，因此既不写重召冷却
   * （没有「再召」的主体）也不播报（协作网格 v1 不显示远端宠，日志里凭空多一条
   * 宠物离场反而让在场的人对不上号）。顺位必须摘：否则先攻序里留一个由房主代走
   * 的宠物，替一个已经不在房间的人输出。
   *
   * @returns 是否真的摘掉了宠物（该 peer 无宠时为 false，调用方可据此不做额外动作）
   */
  function removePetForOwnerExit(peerId: string): boolean {
    const unit = state.findRemotePetUnitByPeer(peerId);
    if (!unit) return false;
    state.removeRemotePetUnit(unit.enemyId);
    if (ctx.enemy.getEnemyById(unit.enemyId)) ctx.enemy.deleteEnemy(unit.enemyId);
    removeUnitFromOrderOnly(unit.enemyId);
    return true;
  }

  return {
    runUnitTurn,
    tickUnits,
    removePetForOwnerExit,
  };
}
