/**
 * 玩家行动 Composable（编排层）
 *
 * QA-9 重构后职责：
 *   - 持有 playerAttack / playerFlee（直接实现）
 *   - 持有 applySkillBuffs / applyDebuffToEnemy（被 usePlayerSkill 通过注入复用）
 *   - 编排 usePlayerSkill / usePlayerItem / useLootHandler 三个子 composable
 *
 * 公共 API 保持向后兼容：仍导出 7 个方法
 *   playerAttack / playerSkill / playerUseItem / playerFlee /
 *   handleLoot / applySkillBuffs / applyDebuffToEnemy
 *
 * 依赖 useCombatState()、useCombatLog() 和 useInitiative() 返回的状态对象。
 * 暴击判定统一使用 helpers/critCalc.ts（QA-12）。
 */
import type { CombatActionResult, CombatResult } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import { talentDamageMultiplier, type ICombatContext } from '../combatContext';
import { triggerTalentProcs } from './helpers/talentProc';
import { eventBus, GameEvents } from '@/modules/bus';
import { DEFEND_DEFENSE_BONUS, DEFEND_DURATION_TURNS } from '@/config/combat';
import {
  rollDodge,
  calculateFleeChance,
  rollFleeSuccess,
  resolveCombatOutcome,
} from '../service';
import {
  processDamagePipeline,
  createEmptyContainer,
  generateEffectId,
  addEffectToContainer,
  removeEffectFromContainer,
  applyEffect,
  type DamageType,
  type Effect,
  type EffectContainer,
  type EffectContext,
  type EffectType,
  // P19-015：驱散的增益/减益分类与 UI 展示共用 effects 层的单一分类来源
  isBuffEffectType,
  // P20-023：战斗日志面向玩家，效果类型必须渲染成中文名，不得直插英文枚举
  getEffectTypeName,
} from '../effects';
import { rollPlayerCrit } from './helpers/critCalc';
import { usePlayerSkill } from './usePlayerSkill';
import { usePlayerItem } from './usePlayerItem';
import { useLootHandler } from './useLootHandler';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useInitiative } from './useInitiative';
import type { usePassiveSkills } from './usePassiveSkills';
import type { useBossMechanics } from './useBossMechanics';
import type { usePetAction } from './usePetAction';
// P14-307：套装触发效果钩子
import type { useSetBonusHooks } from './useSetBonusHooks';
import { defaultRng } from '@/utils/rng';

export function usePlayerAction(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 character.name/attributes/effectiveStats、enemy.getEnemyById；写 enemy.takeDamage、character.takeDamage）
  ctx: ICombatContext,
  initiative: ReturnType<typeof useInitiative>,
  endCombat: (result: CombatResult) => void,
  passive: ReturnType<typeof usePassiveSkills>,
  boss: ReturnType<typeof useBossMechanics>,
  // P3-156 M4-4：注入宠物行动层，传递给 usePlayerSkill 用于狩猎指令联动与召唤/解散技能
  pet: ReturnType<typeof usePetAction>,
  // P14-307：套装触发效果钩子（可选，on_kill 接入）
  setBonusHooks?: ReturnType<typeof useSetBonusHooks>,
) {
  // P3-146：passive.getStatModifiers() 用于将 stat_modifier 类被动接入伤害管线与暴击判定。
  // P3-82 修复说明：passive 参数原本为预留扩展点，现已用于 stat_modifier 接入。
  // onAttack/onKill 等触发钩子仍由 store.ts 在玩家行动完成后调用。
  const { addCombatLog, createPlayerEffectContext, createEnemyEffectContext } = log;
  const { attackableEnemies, currentTarget, playerEffects, enemyEffects, effectRegistry, hasBossEnemy } = state;

  // ==================== 内部辅助：效果施加 ====================

  /**
   * 对单个敌人施加减益效果
   * @param e - 敌人实例
   * @param effects - 要施加的效果列表
   * @param sourceName - 技能名称（来源）
   */
  function applyDebuffToEnemy(e: EnemyInstance, effects: Array<{ type: string; value: number; turns: number }>, sourceName: string): void {
    // 确保该敌人有效果容器
    if (!enemyEffects.value[e.id]) {
      enemyEffects.value[e.id] = createEmptyContainer();
    }
    const container = enemyEffects.value[e.id]!;
    // P1-7 修复：重命名为 effectCtx，避免遮蔽外层 usePlayerAction 参数 ctx: ICombatContext
    const effectCtx = createEnemyEffectContext(e);

    for (const be of effects) {
      const effect: Effect = {
        id: generateEffectId(),
        type: be.type as EffectType,
        remainingTurns: be.turns,
        value: be.value,
        source: 'skill',
        sourceName
      };
      addEffectToContainer(container, effect, effectRegistry);
      // 调用 handler.onApply 触发效果施加回调
      effectRegistry.get(effect.type)?.onApply?.(effect, effectCtx);
    }
  }

  /**
   * 施放技能时执行驱散（P17-006）
   *
   * 与宠物技能 `skill.dispel` 同口径：按 kind 分类移除目标容器中的增益/减益效果。
   * 目标分流：'self'/'ally' → 玩家自身容器；'all_enemies' → 全体敌人容器；其余 → 当前目标容器。
   *
   * @param skill - 技能数据（含可选 dispel 配置）
   * @param targetType - 技能目标类型
   * @returns 实际驱散的效果个数（按效果类型计）
   */
  function applySkillDispel(
    skill: { name: string; dispel?: { kind: 'buff' | 'debuff'; count: number } },
    targetType: string
  ): number {
    if (!skill.dispel) return 0;
    const { kind, count } = skill.dispel;
    const isBuffKind = kind === 'buff';
    let removed = 0;

    const dispelFrom = (container: EffectContainer, effectCtx: EffectContext): void => {
      for (const effect of [...container.effects]) {
        if (removed >= count) break;
        const isBuff = isBuffEffectType(effect.type);
        if (isBuff === isBuffKind) {
          removeEffectFromContainer(container, effect.type, effectRegistry, effectCtx);
          removed++;
        }
      }
    };

    if (targetType === 'self' || targetType === 'ally') {
      dispelFrom(playerEffects.value, createPlayerEffectContext());
    } else if (targetType === 'all_enemies') {
      for (const e of attackableEnemies.value) {
        dispelFrom(enemyEffects.value[e.id] ??= createEmptyContainer(), createEnemyEffectContext(e));
      }
    } else {
      const target = currentTarget.value;
      if (target) {
        dispelFrom(enemyEffects.value[target.id] ??= createEmptyContainer(), createEnemyEffectContext(target));
      }
    }
    return removed;
  }

  /**
   * 根据技能 buffs 配置和目标类型施加效果（用于附带效果的伤害技能）
   * @param skill - 技能数据
   * @param targetType - 目标类型
   */
  function applySkillBuffs(
    skill: { name: string; buffs?: Array<{ type: string; value: number; turns: number }>; dispel?: { kind: 'buff' | 'debuff'; count: number } },
    targetType: string
  ): void {
    if (!skill.buffs || skill.buffs.length === 0) return;

    // P17-006：驱散先行（与宠物技能同序：先驱散再施加附带效果）
    applySkillDispel(skill, targetType);

    const sourceName = skill.name;
    // P6-003 修复：按单个 buff.type 逐条判断目标（self vs enemy），
    // 而非整段技能级二选一。混合 buff+debuff 技能应同时施加自身增益和敌方减益。
    const selfBuffTypes = ['attack_up', 'defense_up', 'speed_up', 'regen', 'shield'];
    const hasSelfBuffs = skill.buffs.some(b => selfBuffTypes.includes(b.type));
    const enemyBuffs = skill.buffs.filter(b => !selfBuffTypes.includes(b.type));

    // 施加自身增益
    if (hasSelfBuffs || targetType === 'self') {
      const playerCtx = createPlayerEffectContext();
      for (const be of skill.buffs) {
        if (selfBuffTypes.includes(be.type)) {
          const effect: Effect = {
            id: generateEffectId(),
            type: be.type as EffectType,
            remainingTurns: be.turns,
            value: be.value,
            source: 'skill',
            sourceName
          };
          addEffectToContainer(playerEffects.value, effect, effectRegistry);
          effectRegistry.get(effect.type)?.onApply?.(effect, playerCtx);
        }
      }
    }

    // 施加敌方减益（不 return，混合技能的 debuff 也需生效）
    // P7-009 修复：移除 targetType !== 'self' 限制，自施放型混合技能的敌方减益也需生效
    if (enemyBuffs.length > 0) {
      if (targetType === 'all_enemies') {
        const livingEnemies = attackableEnemies.value;
        for (const e of livingEnemies) {
          applyDebuffToEnemy(e, enemyBuffs, sourceName);
        }
      } else {
        const target = currentTarget.value;
        if (target) {
          applyDebuffToEnemy(target, enemyBuffs, sourceName);
        }
      }
    }
  }

  // ==================== 玩家行动：直接实现 ====================
  // 阶段九：Boss 防御/反击/复活机制已迁移到 useBossMechanics，通过 boss 参数调用：
  //   boss.boss.applyBossDefenseMechanics(target, rawDamage)
  //   boss.boss.applyBossCounterMechanics(target, actualDamage)
  //   boss.boss.checkBossRevive(target)

  /**
   * 玩家普通攻击
   */
  function playerAttack(): CombatActionResult {
    const target = currentTarget.value;
    // P20-001 修复：入口门禁补 target.hp > 0（与技能/物品/宠物攻击同口径）。
    // 原只判 !target，一旦 currentTarget 命中尸体（历史实现如此），伤害打在尸体上、
    // 本回合白耗且 takeDamage 仍回报"击杀"。此处拒绝且不消耗回合。
    if (!target || target.hp <= 0) {
      return { success: false, type: 'attack', message: '没有可攻击的目标！' };
    }

    // 检查敌人闪避（dodgeChance 是百分比，如 3 表示 3%）
    const enemyDodgeChance = (target.dodgeChance || 0) / 100;
    const isDodge = rollDodge(enemyDodgeChance);

    if (isDodge) {
      addCombatLog({
        actorType: 'player',
        actorId: 'player',
        actorName: ctx.character.name,
        eventType: 'combat_miss',
        targetType: 'enemy',
        targetId: target.id,
        targetName: target.name,
        isCrit: false,
        isDodge: true,
        message: `${ctx.character.name} 攻击被 ${target.name} 闪避了！`
      });

      // 发射闪避事件（音效 + 视觉特效）
      eventBus.emit(GameEvents.COMBAT_DODGE, {
        attackerName: ctx.character.name,
        dodgerName: target.name,
        dodgerType: 'enemy'
      });

      initiative.endPlayerTurn();
      // P2 BIZ-4 修复：移除重复 saveLogs，endPlayerTurn 内部已调用（若仍战斗中）

      return {
        success: true,
        type: 'attack',
        isDodge: true,
        message: `${target.name} 闪避了你的攻击！`
      };
    }

    // 构建效果上下文（统一使用工厂函数）
    const attackerCtx = createPlayerEffectContext();
    const defenderCtx = createEnemyEffectContext(target);

    // P3-146：读取 stat_modifier 类被动（如法师奥术精通 +10% 魔攻、猎手精准 +8% 暴击率）
    // 传 target.id 支持 target_hp 条件评估（如战士斩杀本能：目标低血时增伤）
    // T1-2：并入天赋 stat_modifier（暴击率/暴击伤害等，与被动同口径）
    // P17-004 修复：并入套装被动修正（crit_chance / bonus_magic_damage_percent），
    // 与 usePlayerSkill 三条技能路径口径一致，普攻不再漏套装暴击/元素加成
    // C3 / DD §5.3：附魔词条固定在末尾（套装之后），顺序与面板一致
    const statModifiers = [
      ...passive.getStatModifiers(target.id),
      ...(ctx.talent.statModifiers ?? []),
      ...setBonusHooks?.getPassiveStatModifiers() ?? [],
      ...(ctx.equipment?.enchantModifiers ?? []),
    ];

    // P17-025：普攻伤害类型按职业明示（法系 magical / 其余 physical），
    // 与敌人 attackType（P3-95）同口径；mock 上下文缺省按 'physical' 兜底
    const attackType: DamageType = ctx.character.attackType ?? 'physical';
    // 日志/事件用标签：'magic' 为事件载荷枚举（useCombatAnimations 口径）
    const damageTypeLabel = attackType === 'magical' ? '魔法' : '物理';
    const eventDamageType = attackType === 'magical' ? 'magic' : 'physical';

    // 使用新管线计算伤害
    // P21-004：站位衰减作为防御方「护盾前」修正进管线，与护盾结算同区（原先在管线外、护盾之后）
    const pipeResult = processDamagePipeline(
      effectRegistry,
      playerEffects.value,
      enemyEffects.value[target.id] || createEmptyContainer(),
      attackerCtx,
      defenderCtx,
      attackType,
      undefined,
      undefined,
      statModifiers,
      { positionMultiplier: state.getPositionDamageMultiplier(target.id, attackType) },
    );

    // 暴击判定（在管线之后应用）
    // P3-146：传入 statModifiers 让 crit_chance / crit_damage_multiplier 生效
    const { isCrit, multiplier: critMultiplier } = rollPlayerCrit(ctx.character.attributes, undefined, statModifiers);
    // T1-1：天赋伤害倍率按伤害类型取值（普攻按职业 attackType 分流）+ P12-006 形态 damageMultiplier（德鲁伊变形）
    const talentDmgMult = talentDamageMultiplier(ctx.talent, attackType);
    const formDmgMult = ctx.form.damageMultiplier;
    const combinedMult = (talentDmgMult > 0 ? 1 + talentDmgMult : 1) * formDmgMult;
    const preCritDamage = Math.floor(pipeResult.finalDamage * combinedMult);
    const finalDamage = Math.floor(preCritDamage * critMultiplier);

    // T1-3：天赋 proc 触发（普攻命中后按概率施加，暴击额外判定 on_crit）
    const procs = ctx.talent.procs ?? [];
    if (procs.length > 0) {
      const procContainers = {
        self: { container: playerEffects.value, ctx: attackerCtx },
        // P21-003：写入方必须落回 Map 条目，`||` 生成的游离容器会被丢弃（首次挂效果的敌人 DOT 静默丢失）
        enemy: { container: enemyEffects.value[target.id] ??= createEmptyContainer(), ctx: defenderCtx },
      };
      const triggeredProcs = triggerTalentProcs(effectRegistry, procs, 'on_hit', procContainers);
      if (isCrit) {
        triggeredProcs.push(...triggerTalentProcs(effectRegistry, procs, 'on_crit', procContainers));
      }
      for (const p of triggeredProcs) {
        addCombatLog({
          actorType: 'player', actorId: 'player', actorName: ctx.character.name,
          eventType: 'passive_effect', isCrit: false, isDodge: false,
          targetType: p.target === 'enemy' ? 'enemy' : 'player',
          targetId: p.target === 'enemy' ? target.id : 'player',
          targetName: p.target === 'enemy' ? target.name : ctx.character.name,
          message: `天赋触发：${getEffectTypeName(p.effectType)}`,
        });
      }
    }

    // 造成伤害
    // P17-022 站位衰减已由 P21-004 迁入管线阶段 2.5，此处不再重复衰减
    // BIZ-6：应用 BOSS 防御机制（无敌/护盾）
    const { damage: actualDamage } = boss.applyBossDefenseMechanics(target, finalDamage);
    let isDead = false;
    if (actualDamage > 0) {
      isDead = ctx.enemy.takeDamage(target.id, actualDamage);
    }

    // BIZ-6：应用 BOSS 反击机制（反弹/反击）
    boss.applyBossCounterMechanics(target, actualDamage);

    // 普攻伤害音效事件（P17-025：事件按职业伤害类型分流物理/魔法特效）
    eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
      amount: actualDamage,
      damageType: eventDamageType,
      targetName: target.name || '敌人',
      actorType: 'player'
    });

    // 暴击事件（视觉特效 + 暴击音效）
    if (isCrit) {
      // P18-025 修复：与 COMBAT_DEAL_DAMAGE / 日志同口径传「防御后实际伤害」。
      // 原传 finalDamage（未扣站位减伤与 Boss 护盾/无敌），暴击飘字会大于真实扣血量，
      // 与 usePlayerSkill / usePlayerItem / usePetAction 四条路径的口径相反。
      eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
        amount: actualDamage,
        damageType: eventDamageType,
        targetName: target.name || '敌人',
        actorType: 'player'
      });
    }

    // 更新敌人状态
    const updatedTarget = ctx.enemy.getEnemyById(target.id);

    // 添加日志
    // P3-94 修复：damage 字段与 message 文本统一使用 actualDamage（实际扣血量，已扣 BOSS 护盾/无敌），
    // 避免日志记录的 finalDamage（暴击后未扣护盾）与实际造成的伤害不一致。
    addCombatLog({
      actorType: 'player',
      actorId: 'player',
      actorName: ctx.character.name,
      eventType: isCrit ? 'combat_critical' : 'combat_damage',
      targetType: 'enemy',
      targetId: updatedTarget?.id || '',
      targetName: updatedTarget?.name || '',
      damage: actualDamage,
      isCrit,
      isDodge: false,
      // P20-024：归零时不再写「造成 0 点伤害！」。被无敌/护盾挡下时同一行动里已有一条
      // 系统日志写明原因（`applyBossDefenseMechanics`），本条再写"造成 0 点伤害"等于
      // 一边说免疫伤害、一边说打掉了 0 点，两条互相矛盾且都无信息量。
      message: actualDamage <= 0
        ? `${ctx.character.name} 对 ${updatedTarget?.name} 的攻击未造成伤害！`
        : isCrit
          ? `${ctx.character.name} 暴击！对 ${updatedTarget?.name} 造成 ${actualDamage} 点${damageTypeLabel}伤害！`
          : `${ctx.character.name} 对 ${updatedTarget?.name} 造成 ${actualDamage} 点${damageTypeLabel}伤害！`
    });

    // 检查战斗是否结束
    // P6-001 修复：胜利条件改为仅当所有敌人均已死亡（aliveEnemies.length === 0），
    // isDead 仅表示当前目标被击杀，不意味着整场战斗胜利（多敌场景下其他敌人可能仍存活）
    // BIZ-6：先检查 BOSS 复活机制（复活后 aliveEnemies 不再为空，不会误判胜利）
    // P13-003 修复：直接击杀时统一触发 onKill（与 endCombat 移除的 onKill 对应）
    if (isDead && boss.checkBossRevive(target)) {
      initiative.endPlayerTurn();
    } else {
      if (isDead) {
        state.resourceSystems.value.forEach(sys => sys.onKill?.());
        passive.onKill();
        // P14-307：套装 on_kill 触发效果
        setBonusHooks?.onKill((p) => defaultRng.bool(p));
      }
      // P20-020：胜负判定收口到 resolveCombatOutcome（defeat 优先）。
      // 原实现只看 aliveEnemies，玩家在己方回合被 reflect_damage / counter_stance
      // 打到 0 时不会判负，只能等敌方回合才结算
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
      type: 'attack',
      // P6-007 修复：返回值统一使用 actualDamage（实际扣血量），与日志一致
      damage: actualDamage,
      isCrit,
      message: isCrit
        ? `暴击！造成 ${actualDamage} 点${damageTypeLabel}伤害！`
        : `造成 ${actualDamage} 点${damageTypeLabel}伤害！`
    };
  }

  /**
   * 玩家逃跑
   */
  function playerFlee(): CombatActionResult {
    if (hasBossEnemy.value) {
      return { success: false, type: 'flee', message: '无法从Boss战中逃跑！' };
    }

    // 使用纯函数计算逃跑成功率
    const stats = ctx.character.effectiveStats;
    const fleeChance = calculateFleeChance(stats.dex);
    const success = rollFleeSuccess(fleeChance);

    if (success) {
      addCombatLog({
        actorType: 'player',
        actorId: 'player',
        actorName: ctx.character.name,
        eventType: 'combat_flee',
        isCrit: false,
        isDodge: false,
        message: `${ctx.character.name} 成功逃离了战斗！`
      });

      endCombat('fled');
      // P2 BIZ-4 修复：移除重复 saveLogs，endCombat 内部已调用

      return {
        success: true,
        type: 'flee',
        message: '成功逃离了战斗！'
      };
    } else {
      addCombatLog({
        actorType: 'player',
        actorId: 'player',
        actorName: ctx.character.name,
        eventType: 'combat_miss',
        isCrit: false,
        isDodge: false,
        message: `${ctx.character.name} 逃跑失败！`
      });

      initiative.endPlayerTurn();
      // P2 BIZ-4 修复：移除重复 saveLogs，endPlayerTurn 内部已调用（若仍战斗中）

      return {
        success: false,
        type: 'flee',
        message: '逃跑失败！'
      };
    }
  }

  /**
   * 玩家防御姿态（P17-024）
   *
   * 与敌方 defend（useEnemyAction）同口径：挂载 `defend_stance` 减伤效果
   * （replace 策略、DEFEND_DEFENSE_BONUS% 减伤、DEFEND_DURATION_TURNS 回合），
   * 随后结束回合。原先 'defend' 仅在行动枚举中、玩家无任何分支可走，
   * 战斗缺少防御决策项。
   */
  function playerDefend(): CombatActionResult {
    const effect: Effect = {
      id: 'defend_stance_player',
      type: 'defend_stance',
      remainingTurns: DEFEND_DURATION_TURNS,
      value: DEFEND_DEFENSE_BONUS,
      source: 'player',
      sourceName: ctx.character.name,
      stackStrategy: 'replace',
    };
    applyEffect(effectRegistry, playerEffects.value, effect, createPlayerEffectContext());

    addCombatLog({
      actorType: 'player',
      actorId: 'player',
      actorName: ctx.character.name,
      eventType: 'combat_defend',
      isCrit: false,
      isDodge: false,
      message: `${ctx.character.name} 进入防御姿态，防御力提升！`
    });

    initiative.endPlayerTurn();

    return {
      success: true,
      type: 'defend',
      message: '进入防御姿态！'
    };
  }

  // ==================== 玩家行动：委托子 composable ====================

  // P16-002 修复：P14-307 的 setBonusHooks 必须逐层透传到技能/物品子 composable。
  // 原实现在此断链，子 composable 的 `setBonusHooks?.` 全部静默空转，
  // 导致套装 on_kill（技能/AOE/物品击杀）、passive（治疗加成/暴击/魔法伤害）整体失效。
  const skillComposable = usePlayerSkill(
    state,
    log,
    ctx,
    initiative,
    endCombat,
    boss,
    { applySkillBuffs, applyDebuffToEnemy, applySkillDispel },
    passive,
    pet,
    setBonusHooks,
  );

  const itemComposable = usePlayerItem(
    state,
    log,
    ctx,
    initiative,
    endCombat,
    boss,
    passive,
    setBonusHooks,
  );

  // P20-027：掉落同步写入 state.combatLoot，结算面板据此列「战利品」明细
  const lootComposable = useLootHandler(log, ctx, state);

  return {
    playerAttack,
    playerSkill: skillComposable.playerSkill,
    playerUseItem: itemComposable.playerUseItem,
    playerFlee,
    playerDefend,
    handleLoot: lootComposable.handleLoot,
    applySkillBuffs,
    applyDebuffToEnemy,
    applySkillDispel,
  };
}
