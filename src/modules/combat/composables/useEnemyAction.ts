/**
 * 敌人行动 Composable
 * 
 * 从 combat store 提取的敌人 AI 策略、伤害施加、攻击和行动决策逻辑。
 * 依赖 useCombatState() 和 useCombatLog() 返回的状态对象。
 */
import type { CombatActionResult } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import type { BattleContext, IAiStrategy } from '../ai/types';
import type { AiStrategyType } from '@/modules/enemy';
import type { ICombatContext } from '../combatContext';
import { triggerTalentProcs } from './helpers/talentProc';
// P21-005：闪避率合成（面板 + dodge_chance 词条）与防御词条倍率
import { resolvePlayerDodgeChance } from './helpers/dodgeCalc';
import { eventBus, GameEvents } from '../../bus';
import { rollCritical, rollDodge } from '../service';
import { AggressiveStrategy, DefensiveStrategy, BalancedStrategy, BossPhaseStrategy } from '../ai/strategies';
import { CRIT_DAMAGE_MULTIPLIER, ENEMY_AOE_DAMAGE_MULTIPLIER, DEFEND_DEFENSE_BONUS, DEFEND_DURATION_TURNS, BOSS_CHARGE_ATTACK_MULTIPLIER } from '@/config/combat';
import { defaultRng, type Rng } from '@/utils/rng';
import {
  createEmptyContainer,
  applyEffect,
  computeThornReflect,
  generateEffectId,
  processDamagePipeline,
  hasEffect,
  isEffectType,
  extractDefenseStatMultiplier,
  type Effect,
  type DamageType,
  type StatModifierEntry,
} from '../effects';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { usePassiveSkills } from './usePassiveSkills';
import type { PetInstance } from '../pets';
import { ENEMY_ATTACK_PET_CHANCE } from '@/config/combat';
// P15-033：未知 buff/debuff 效果类型中文上报
import { errorReporter } from '@/utils/errorReport';

/**
 * P0-3：敌人攻击宠物所需的最小宠物接口（由 usePetAction 注入）
 *
 * 仅依赖目标选择与承伤所需的三个成员，避免 useEnemyAction 反向依赖宠物 Store。
 */
export interface EnemyPetTarget {
  petStore: {
    hasActivePet: boolean;
    activePet: PetInstance | null;
  };
  createPetEffectContext(pet: PetInstance): import('../effects').EffectContext;
  petTakeDamage(damage: number): void;
}

/**
 * 根据敌人技能 type 字段映射到伤害类型
 * @param skillType - 技能类型（physical_damage/magic_damage 等），未提供时默认物理
 * @returns 伤害类型：魔法技能返回 'magical'，其他返回 'physical'
 */
function mapSkillTypeToDamageType(skillType?: string): DamageType {
  if (skillType === 'magic_damage') return 'magical';
  return 'physical';
}

/**
 * 敌人暴击率归一化（P15-701 修复）
 *
 * EnemyData.critChance 与玩家侧 attrs.critChance 同为百分数口径（配置数据实际值域 3~20），
 * 而 rollCritical 接收 0~1 概率值，故此处统一除以 100 并钳制 [0,100]，
 * 与玩家侧 rollPlayerCrit 的钳制口径一致；未配置或非法值（NaN/Infinity）视为 0。
 *
 * @param critChance - 敌人暴击率（百分数，可能未配置）
 * @returns 0~1 的暴击概率
 */
function toCritProbability(critChance?: number): number {
  const raw = critChance ?? 0;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, raw)) / 100;
}

// P3-85 修复：AI 策略实例无闭包依赖（不引用 state/log/ctx），提取为模块级常量共享，
// 避免每次调用 useEnemyAction 都重新创建一份策略注册表。
/** AI 策略注册表（模块级共享单例） */
const strategyRegistry: Record<AiStrategyType, IAiStrategy> = {
  aggressive: new AggressiveStrategy(),
  defensive: new DefensiveStrategy(),
  balanced: new BalancedStrategy(),
  boss_phase: new BossPhaseStrategy(),
};

/**
 * 敌人行动判定 RNG（P15-701 修复）
 *
 * 敌人暴击判定使用的随机源，默认 defaultRng，与战斗内其他判定共用同一 Rng 抽象，
 * 不引入新的随机源。通过 injectAiRng 注入 createSeededRng(seed) 后，
 * 同一场敌人行动的决策与暴击结果可完整复现（确定性回放）。
 */
let enemyRollRng: Rng = defaultRng;

/**
 * P9-107 修复：注入确定性 RNG 到 AI 策略注册表
 *
 * 替换模块级 strategyRegistry 中的策略实例为使用指定 rng 的实例。
 * P15-701 扩展：同时收口敌人暴击判定所用 rng，保持单一注入通道。
 * 供测试与回放使用，生产环境无需调用（默认使用 defaultRng）。
 */
export function injectAiRng(rng: Rng): void {
  enemyRollRng = rng;
  strategyRegistry.aggressive = new AggressiveStrategy(rng);
  strategyRegistry.defensive = new DefensiveStrategy(rng);
  strategyRegistry.balanced = new BalancedStrategy(rng);
  strategyRegistry.boss_phase = new BossPhaseStrategy(rng);
}

export function useEnemyAction(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 character.name/attributes/hp/maxHp、enemy.calculateDamage/getAvailableSkills/getEnemyById、skill.getSkill；写 character.takeDamage、enemy.takeDamage/useSkill）
  ctx: ICombatContext,
  passive?: ReturnType<typeof usePassiveSkills>,
  // P0-3：注入宠物接口（可选），供目标选择与宠物承伤使用
  pet?: EnemyPetTarget
) {
  const { addCombatLog, createPlayerEffectContext, createEnemyEffectContext } = log;
  const { playerEffects, enemyEffects, effectRegistry, resourceSystems } = state;

  /**
   * 玩家侧 `stat_modifier` 词条列表（P21-005）
   *
   * 闪避与防御词条都要读同一份列表，收成一个入口，避免三条攻击路径各写一遍取值口径。
   * 被注入方为可选（`passive?`），缺省时返回空列表 = 无词条加成，与修复前行为一致。
   *
   * @param targetEnemyId - 触发词条评估的目标敌人 ID（`target_hp` 条件词条需要）
   */
  function getPlayerStatModifiers(targetEnemyId?: string): ReadonlyArray<StatModifierEntry> {
    return passive?.getStatModifiers(targetEnemyId) ?? [];
  }

  /**
   * 玩家本次受击的闪避概率（P21-005）
   *
   * 修复前三个受击入口各自 `attributes.dodgeChance / 100` 直接判定，被动闪避词条零消费方。
   * 现统一走 `resolvePlayerDodgeChance`，与暴击侧「面板 + 词条单处合成」对称。
   */
  function getPlayerDodgeChance(targetEnemyId?: string): number {
    return resolvePlayerDodgeChance(ctx.character.attributes, getPlayerStatModifiers(targetEnemyId));
  }

  // ==================== AI 策略 ====================

  /**
   * 根据策略类型获取 AI 策略实例
   */
  function getStrategy(type: AiStrategyType): IAiStrategy {
    return strategyRegistry[type] || strategyRegistry.balanced;
  }

  // ==================== 敌人行动 ====================

  /**
   * 敌人恢复生命值的统一处理（P4-008 修复：消除 heal/skill 分支的重复代码）
   *
   * @param e - 执行治疗的敌人
   * @param result - enemyStore.useSkill 的返回值（result.damage 为治疗量）
   * @param decisionSkillId - AI 决策选中的技能ID
   * @returns CombatActionResult
   */
  /**
   * 敌人使用治疗技能的统一处理
   *
   * @param e - 执行治疗的敌人
   * @param result - enemyStore.useSkill 的返回值
   * @param decisionSkillId - AI 决策选中的技能ID
   * @param availableSkills - 该敌人当前可用技能列表（P14-009 修复：显式传参替代闭包缓存）
   * @returns CombatActionResult
   */
  function handleEnemyHeal(
    e: EnemyInstance,
    result: { success: boolean; damage: number; isHeal: boolean },
    decisionSkillId: string,
    availableSkills: Array<{ id: string; name: string; isHeal?: boolean; isBuff?: boolean }>,
  ): CombatActionResult {
    const updatedEnemy = ctx.enemy.getEnemyById(e.id);
    if (!updatedEnemy) {
      return { success: false, type: 'skill', message: '找不到敌人数据' };
    }

    const healSkillData = availableSkills.find(s => s.id === decisionSkillId);
    // 兜底不回显技能 ID（英文内部键不得进玩家日志）
    const healSkillName = healSkillData?.name || '未知技能';

    // P9-042 修复：result.damage 为负值（enemy store 返回 -healAmount），clamp 为非负治疗量
    const heal = Math.max(0, -result.damage);

    addCombatLog({
      actorType: 'enemy',
      actorId: updatedEnemy.id,
      actorName: updatedEnemy.name,
      eventType: 'combat_heal',
      skillId: decisionSkillId,
      skillName: healSkillName,
      heal,
      isCrit: false,
      isDodge: false,
      message: `${updatedEnemy.name} 恢复生命值 (+${heal})！`
    });

    return {
      success: true,
      type: 'skill',
      heal,
      message: `${e.name} 恢复了生命值 (+${heal})！`
    };
  }

  /**
   * 敌人使用 buff/debuff 技能的统一处理（P4-008 修复：消除 buff 分支的重复代码）
   *
   * @param e - 执行 buff 的敌人
   * @param result - enemyStore.useSkill 的返回值
   * @param decisionSkillId - AI 决策选中的技能ID
   * @returns CombatActionResult
   */
  function handleEnemyBuff(
    e: EnemyInstance,
    result: { success: boolean; isBuff?: boolean; buffs?: Array<{ type: string; value: number; turns: number }> },
    decisionSkillId: string,
    availableSkills: Array<{ id: string; name: string; isHeal?: boolean; isBuff?: boolean }>,
  ): CombatActionResult {
    const skillData = availableSkills.find(s => s.id === decisionSkillId);
    // 兜底不回显技能 ID（英文内部键不得进玩家日志）
    const skillName = skillData?.name || '未知技能';
    const fullSkill = ctx.skill.getSkill(decisionSkillId);
    const isDebuff = fullSkill?.type === 'debuff';

    if (isDebuff) {
      // 减益技能：效果施加到玩家身上
      // P5-019 修复：自防御判空，避免未来新增调用点未先判断导致 TypeError
      if (!result.buffs) {
        return { success: false, type: 'skill', message: `${e.name} 的 ${skillName} 未产生效果！` };
      }
      const playerCtx = createPlayerEffectContext();
      for (const b of result.buffs) {
        // P15-033 修复：未知的 debuff 类型不再静默降级为 attack_down（会错误地给玩家施加减益），
        // 改为以中文上下文（技能 id + 非法 type）上报并跳过该效果项，该技能按无此 buff 效果处理。
        if (!isEffectType(b.type)) {
          errorReporter.report(
            new Error(`敌人 debuff 技能产生了未在 EffectType 注册的效果类型：${String(b.type)}`),
            'manual',
            { 场景: '敌人减益技能效果施加', 技能ID: decisionSkillId, 技能名称: skillName, 非法效果类型: String(b.type) },
          );
          continue;
        }
        const debuffEffect: Effect = {
          id: generateEffectId(),
          type: b.type,
          remainingTurns: b.turns,
          value: b.value,
          source: 'enemy',
          sourceName: e.name
        };
        // P15-016：改走 applyEffect，仅当效果实际入容器时才触发 onApply（避免幽灵效果副作用）
        applyEffect(effectRegistry, playerEffects.value, debuffEffect, playerCtx);
      }

      addCombatLog({
        actorType: 'enemy', actorId: e.id, actorName: e.name,
        eventType: 'combat_skill_cast', skillId: decisionSkillId, skillName,
        isCrit: false, isDodge: false,
        message: `${e.name} 使用了 ${skillName}，对 ${ctx.character.name} 施加了减益效果！`
      });

      return { success: true, type: 'skill', message: `${e.name} 使用了 ${skillName}！` };
    }

    // 增益技能：效果施加到敌人自身
    // P5-019 修复：自防御判空
    if (!result.buffs) {
      return { success: false, type: 'skill', message: `${e.name} 的 ${skillName} 未产生效果！` };
    }
    if (!enemyEffects.value[e.id]) {
      enemyEffects.value[e.id] = createEmptyContainer();
    }
    const container = enemyEffects.value[e.id]!;
    const enemyCtx = createEnemyEffectContext(e);

    for (const b of result.buffs) {
      // P15-033 修复：未知的 buff 类型不再静默降级为 attack_up（会错误地给敌人施加增益），
      // 改为以中文上下文（技能 id + 非法 type）上报并跳过该效果项，该技能按无此 buff 效果处理。
      if (!isEffectType(b.type)) {
        errorReporter.report(
          new Error(`敌人 buff 技能产生了未在 EffectType 注册的效果类型：${String(b.type)}`),
          'manual',
          { 场景: '敌人增益技能效果施加', 技能ID: decisionSkillId, 技能名称: skillName, 非法效果类型: String(b.type) },
        );
        continue;
      }
      const effect: Effect = {
        id: generateEffectId(),
        type: b.type,
        remainingTurns: b.turns,
        value: b.value,
        source: 'enemy',
        sourceName: e.name
      };
      // P15-016：改走 applyEffect，仅当效果实际入容器时才触发 onApply（避免幽灵效果副作用）
      applyEffect(effectRegistry, container, effect, enemyCtx);
    }

    addCombatLog({
      actorType: 'enemy', actorId: e.id, actorName: e.name,
      eventType: 'combat_skill_cast', skillId: decisionSkillId, skillName,
      isCrit: false, isDodge: false,
      message: `${e.name} 使用了 ${skillName}，获得增益效果！`
    });

    return { success: true, type: 'skill', message: `${e.name} 使用了 ${skillName}！` };
  }

  // P14-009 修复：移除 availableSkillsCache 闭包变量，改为显式传参（消除隐式顺序耦合）

  /**
   * 对玩家造成敌人伤害（公共逻辑：管线计算 → 暴击 → 扣血 → 事件 → 日志）
   * 使用 processDamagePipeline 统一处理伤害和护盾。
   * @param damageType - 伤害类型（默认 'physical'，魔法技能应传入 'magical'）
   * @param isCrit - 本次攻击是否暴击（P15-701：由调用方判定后传入，倍率在本函数内统一应用）
   * @returns actualDamage 和 shieldAbsorbed，供调用方补充返回值
   */
  function applyEnemyDamageToPlayer(
    e: EnemyInstance,
    rawDamage: number,
    skill?: { id: string; name: string },
    damageType: DamageType = 'physical',
    isCrit = false
  ): { actualDamage: number; shieldAbsorbed: number } {
    const attackerCtx = createEnemyEffectContext(e);
    const defenderCtx = createPlayerEffectContext();

    // P21-004：形态 defenseMultiplier（德鲁伊变形）与被动 damage_reduction（如战士钢铁意志）
    // 迁入管线阶段 2.5，与容器内 defense_up 同区、同在护盾之前结算。
    // 迁移前二者在管线外、护盾之后应用 → 护盾按未减伤伤害被消耗，
    // 日志「护盾吸收 N」+「造成 M」之和大于原始伤害。
    // 天赋 damage_reduction 仍由 combatContext.takeDamage 应用（见本批遗留说明）
    // P21-005：被动「物理 / 魔法防御力 +N%」词条同样在此接入（按本次伤害类型取对应 key），
    // 修复前该词条在全库零消费方
    const pipeResult = processDamagePipeline(
      effectRegistry,
      enemyEffects.value[e.id] || createEmptyContainer(),
      playerEffects.value,
      attackerCtx,
      defenderCtx,
      damageType,
      rawDamage,
      undefined,
      undefined,
      {
        formDefenseMultiplier: ctx.form.defenseMultiplier,
        statDefenseMultiplier: extractDefenseStatMultiplier(getPlayerStatModifiers(e.id), damageType),
        damageReduction: passive?.getDamageReduction() || 0,
      },
    );

    // P15-701 修复：暴击倍率在攻防/护盾结算之后、扣血结算之前应用，
    // 与玩家侧（rollPlayerCrit → floor(结算伤害 × CRIT_DAMAGE_MULTIPLIER)）同一倍率与取整口径
    const finalDamage = isCrit
      ? Math.floor(pipeResult.finalDamage * CRIT_DAMAGE_MULTIPLIER)
      : pipeResult.finalDamage;
    const shieldAbsorbed = pipeResult.absorbed;

    // 扣血
    ctx.character.takeDamage(finalDamage);

    // T1-3：天赋 proc 触发（玩家受击后按概率施加，如受击护体/反制）
    const procs = ctx.talent.procs ?? [];
    if (procs.length > 0 && finalDamage > 0) {
      const procContainers = {
        self: { container: playerEffects.value, ctx: defenderCtx },
        // P21-003：受击反击类 proc 写入需落回 Map 条目，游离容器会随对象丢弃
        enemy: { container: enemyEffects.value[e.id] ??= createEmptyContainer(), ctx: attackerCtx },
      };
      triggerTalentProcs(effectRegistry, procs, 'on_damaged', procContainers);
    }

    // 玩家受伤时触发资源系统 onDamaged 钩子（如战士怒气获取）
    // P5-022 修复：用 finalDamage（含被动减伤后）而非 actualDamage，避免伤害降为 0 仍触发受伤反馈
    if (finalDamage > 0) {
      resourceSystems.value.forEach(sys => sys.onDamaged?.(finalDamage));
      // 触发被动技能 onDamaged 钩子（如影刃猎手复仇：受伤恢复生命）
      passive?.onDamaged(finalDamage);
    }

    // 伤害事件
    // P3-178：amount 统一为防御后实际伤害 finalDamage
    // P21-022：一并下发 absorbed，让特效层在 amount 归零时给出原因而非飘「-0」
    eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
      amount: finalDamage,
      damageType: damageType === 'magical' ? 'magic' : 'physical',
      targetName: ctx.character.name,
      actorType: 'enemy',
      absorbed: shieldAbsorbed,
    });

    // P15-701 修复：敌人暴击同样广播暴击事件，驱动 UI 暴击特效与音效
    // （onCritHit 已支持 actorType='enemy'：震动玩家方 + "暴击! -N" 浮动文字）
    // P21-022：归零的暴击仍广播（暴击确实发生，日志已记录），由 onCritHit 侧决定不谎报冲击感
    if (isCrit) {
      eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
        amount: finalDamage,
        damageType: damageType === 'magical' ? 'magic' : 'physical',
        targetName: ctx.character.name,
        actorType: 'enemy'
      });
    }

    // 战斗日志
    // P15-701 修复：暴击标记随日志上报（原硬编码 isCrit:false），文案与玩家侧一致标注"暴击！"；
    // 普攻暴击改用 combat_critical 事件类型（与 playerAttack 口径一致），技能暴击仍保留技能类型
    const critTag = isCrit ? ' 暴击！' : '';
    const shieldTag = shieldAbsorbed > 0 ? `（护盾吸收 ${shieldAbsorbed}）` : '';
    addCombatLog({
      actorType: 'enemy',
      actorId: e.id,
      actorName: e.name,
      eventType: skill ? 'combat_skill_cast' : (isCrit ? 'combat_critical' : 'combat_damage'),
      targetType: 'player',
      targetId: 'player',
      targetName: ctx.character.name,
      ...(skill ? { skillId: skill.id, skillName: skill.name } : {}),
      damage: finalDamage,
      isCrit,
      isDodge: false,
      message: `${e.name}${skill ? ' 使用 ' + skill.name : ''}${critTag}对 ${ctx.character.name} 造成 ${finalDamage} 点伤害${shieldTag}！`
    });

    // P15-024 修复：受击结算后的反伤（thorn）阶段。
    // 玩家持有 thorn 效果时，本次承受的实际伤害按 value% 反弹给攻击者（敌人）。
    // 简化直伤：不暴击、不参与攻防/护盾修正、不触发连锁反伤；可致死则正常死亡判定。
    if (finalDamage > 0) {
      const thornDamage = computeThornReflect(playerEffects.value, finalDamage);
      if (thornDamage > 0) {
        ctx.enemy.takeDamage(e.id, thornDamage);
        eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
          amount: thornDamage,
          damageType: 'physical',
          targetName: e.name,
          actorType: 'player',
        });
        addCombatLog({
          actorType: 'player',
          actorId: 'player',
          actorName: ctx.character.name,
          eventType: 'combat_damage',
          targetType: 'enemy',
          targetId: e.id,
          targetName: e.name,
          damage: thornDamage,
          isCrit: false,
          isDodge: false,
          message: `荆棘反伤对 ${e.name} 造成 ${thornDamage} 点伤害！`,
        });
      }
    }

    return { actualDamage: finalDamage, shieldAbsorbed };
  }

  // ==================== P0-3：嘲讽与宠物承伤 ====================

  /**
   * 玩家方参战单位标识（P20-016② / P20-033②）
   *
   * 玩家方只有两种单位：玩家本体与唯一出战宠物（宠物系统同时只允许一只出战）。
   */
  type PlayerSideUnit = 'player' | 'pet';

  /**
   * 玩家方参战单位集合 —— 单一口径（P20-016② / P20-033② 修复）
   *
   * 缺陷：敌方"范围/蓄力/全场"类攻击原先在本文件里各自手写"打谁"——
   * `aoeNextAttack`（Boss `aoe_attack` 机制）、`charging`（`charge_attack` 机制）两条分支
   * 直接 `applyEnemyDamageToPlayer`，既绕过单体路径的目标选择器（宠物 `taunt` 在最疼的一回合
   * 完全失效），也永不命中宠物；`targetType:'all_enemies'` 的敌方技能同样只结算玩家单体。
   * 而玩家侧 AOE 是会命中宠物的，敌我口径不对称。
   *
   * "玩家方有谁"原先散落 4 处各写一遍，现统一由本函数给出：存活出战宠物存在时
   * 玩家方 = 玩家 + 宠物。单体（`selectEnemyAttackTarget`）在集合内挑一个，
   * 范围（`applyEnemyAoeToPlayerSide`）对集合全体各结算一次。
   */
  function getPlayerSideUnits(): PlayerSideUnit[] {
    return pet?.petStore.hasActivePet && pet.petStore.activePet ? ['player', 'pet'] : ['player'];
  }

  /** 玩家方承伤单位的日志称呼（同一份集合渲染成文案，避免每条日志各写一遍） */
  function describePlayerSideUnits(units: readonly PlayerSideUnit[]): string {
    return units.includes('pet') ? `${ctx.character.name} 与其宠物` : ctx.character.name;
  }

  /**
   * 选择敌人攻击目标（P0-3；P20-016② 收口到玩家方单位集合）
   *
   * 规则：
   * 1. 未注入宠物系统或宠物不在场 → 'player'（集合里只有玩家）
   * 2. 敌人效果容器带 `taunt`（嘲讽）且宠物存活 → 'pet'（强制）
   * 3. 无嘲讽时按 ENEMY_ATTACK_PET_CHANCE 概率转火宠物
   */
  function selectEnemyAttackTarget(e: EnemyInstance): PlayerSideUnit {
    if (!getPlayerSideUnits().includes('pet')) return 'player';
    const container = enemyEffects.value[e.id];
    if (container && hasEffect(container, 'taunt')) return 'pet';
    return enemyRollRng.bool(ENEMY_ATTACK_PET_CHANCE) ? 'pet' : 'player';
  }

  /**
   * 敌方范围伤害对玩家方全体单位各结算一次（P20-016② / P20-033② 修复）
   *
   * 每个单位各自过一次判定并复用既有承伤管线，不在此重复实现任何结算规则：
   * - 玩家：按「面板 `dodgeChance` + 被动闪避词条」判闪避（P21-005），命中走
   *   `applyEnemyDamageToPlayer`
   *   （站位减伤、被动/形态减伤、护盾吸收、死亡结算都在管线内）
   * - 宠物：与单体路径同口径——**宠物不参与闪避判定**，直接走 `applyEnemyDamageToPet`
   *
   * @param e - 施放的敌人
   * @param perUnitDamage - 单个单位承伤基数（范围倍率由调用方在此之前乘好）
   * @param damageType - 伤害类型（物理 / 魔法）
   * @param options.skill - 技能来源（技能类范围攻击传，普攻变体不传）
   * @param options.label - 日志中的攻击名称（如"范围攻击"/"蓄力重击"）
   * @returns 汇总：总伤害、任一单位暴击、命中单位数、玩家方单位总数、是否被全体闪避
   */
  function applyEnemyAoeToPlayerSide(
    e: EnemyInstance,
    perUnitDamage: number,
    damageType: DamageType,
    options: { skill?: { id: string; name: string }; label: string },
  ): { totalDamage: number; anyCrit: boolean; hitCount: number; unitCount: number; allDodged: boolean } {
    const { skill, label } = options;
    const units = getPlayerSideUnits();
    let totalDamage = 0;
    let anyCrit = false;
    let hitCount = 0;

    for (const unit of units) {
      if (unit === 'pet') {
        const petCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
        const { actualDamage } = applyEnemyDamageToPet(e, perUnitDamage, skill, damageType, petCrit);
        totalDamage += actualDamage;
        anyCrit = anyCrit || petCrit;
        hitCount++;
        continue;
      }

      const isDodge = rollDodge(getPlayerDodgeChance(e.id));
      if (isDodge) {
        addCombatLog({
          actorType: 'enemy', actorId: e.id, actorName: e.name,
          eventType: 'combat_miss', targetType: 'player', targetId: 'player',
          targetName: ctx.character.name, skillId: skill?.id, skillName: skill?.name,
          isCrit: false, isDodge: true,
          message: `${e.name} 的${label}被 ${ctx.character.name} 闪避了！`
        });
        eventBus.emit(GameEvents.COMBAT_DODGE, {
          attackerName: e.name, dodgerName: ctx.character.name, dodgerType: 'player'
        });
        continue;
      }

      const isCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
      const { actualDamage } = applyEnemyDamageToPlayer(e, perUnitDamage, skill, damageType, isCrit);
      totalDamage += actualDamage;
      anyCrit = anyCrit || isCrit;
      hitCount++;
    }

    return {
      totalDamage, anyCrit, hitCount, unitCount: units.length,
      allDodged: hitCount === 0
    };
  }

  /**
   * 对宠物造成伤害（P0-3）
   *
   * 走 processDamagePipeline（宠物为 defender，含防御/护盾/易伤修正），
   * 不吃玩家被动减伤/形态减伤（那是玩家专属），暴击倍率与玩家侧同口径。
   */
  function applyEnemyDamageToPet(
    e: EnemyInstance,
    rawDamage: number,
    skill?: { id: string; name: string },
    damageType: DamageType = 'physical',
    isCrit = false
  ): { actualDamage: number; shieldAbsorbed: number } {
    const activePet = pet?.petStore.activePet;
    if (!pet || !activePet) return { actualDamage: 0, shieldAbsorbed: 0 };

    const attackerCtx = createEnemyEffectContext(e);
    const defenderCtx = pet.createPetEffectContext(activePet);

    const pipeResult = processDamagePipeline(
      effectRegistry,
      enemyEffects.value[e.id] || createEmptyContainer(),
      activePet.effects,
      attackerCtx,
      defenderCtx,
      damageType,
      rawDamage
    );

    const actualDamage = isCrit
      ? Math.floor(pipeResult.finalDamage * CRIT_DAMAGE_MULTIPLIER)
      : pipeResult.finalDamage;

    pet.petTakeDamage(actualDamage);

    addCombatLog({
      actorType: 'enemy',
      actorId: e.id,
      actorName: e.name,
      eventType: skill ? 'combat_skill_cast' : 'combat_damage',
      targetType: 'pet',
      targetId: activePet.instanceId,
      targetName: activePet.name,
      ...(skill ? { skillId: skill.id, skillName: skill.name } : {}),
      damage: actualDamage,
      isCrit,
      isDodge: false,
      message: `${e.name}${skill ? ' 使用 ' + skill.name : ''}${isCrit ? ' 暴击！' : ''}对 ${activePet.name} 造成 ${actualDamage} 点伤害！`
    });

    return { actualDamage, shieldAbsorbed: pipeResult.absorbed };
  }

  /**
   * 敌人普通攻击（内部方法）
   *
   * P3-169 修复：calculateDamage 仅计算原始伤害，防御由 pipeline 统一处理。
   * 根据 `e.attackType` 传入正确的 damageType 让 pipeline 选择对应防御属性。
   * @param e - 执行攻击的敌人
   */
  function enemyBasicAttack(e: EnemyInstance): CombatActionResult {
    // P3-169：calculateDamage 不再接受 defense 参数，防御由 pipeline 处理
    const damage = ctx.enemy.calculateDamage(e);
    const damageType: DamageType = e.attackType === 'magical' ? 'magical' : 'physical';

    // P0-3：嘲讽/概率目标选择，宠物目标走宠物承伤管线（宠物不参与闪避判定）
    if (selectEnemyAttackTarget(e) === 'pet') {
      const isPetCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
      const { actualDamage } = applyEnemyDamageToPet(e, damage, undefined, damageType, isPetCrit);
      return {
        success: true,
        type: 'attack',
        damage: actualDamage,
        isCrit: isPetCrit,
        message: `${e.name} 对你的宠物造成 ${actualDamage} 点伤害！`
      };
    }

    // 检查玩家闪避（P21-005：面板 + 被动 dodge_chance 词条单处合成）
    const isDodge = rollDodge(getPlayerDodgeChance(e.id));

    if (isDodge) {
      addCombatLog({
        actorType: 'enemy',
        actorId: e.id,
        actorName: e.name,
        eventType: 'combat_miss',
        targetType: 'player',
        targetId: 'player',
        targetName: ctx.character.name,
        isCrit: false,
        isDodge: true,
        message: `${e.name} 的攻击被 ${ctx.character.name} 闪避了！`
      });

      eventBus.emit(GameEvents.COMBAT_DODGE, {
        attackerName: e.name,
        dodgerName: ctx.character.name,
        dodgerType: 'player'
      });

      return {
        success: true,
        type: 'attack',
        isDodge: true,
        message: '你闪避了敌人的攻击！'
      };
    }

    // P15-701 修复：普攻读取敌人 critChance 做暴击判定（闪避未成立才判定，与玩家侧一致），
    // 命中暴击时由 applyEnemyDamageToPlayer 统一应用倍率并记录 isCrit
    const isCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
    const { actualDamage } = applyEnemyDamageToPlayer(e, damage, undefined, damageType, isCrit);

    return {
      success: true,
      type: 'attack',
      damage: actualDamage,
      isCrit,
      message: isCrit
        ? `暴击！${e.name} 对你造成 ${actualDamage} 点伤害！`
        : `${e.name} 对你造成 ${actualDamage} 点伤害！`
    };
  }

  /**
   * 敌人使用技能攻击（内部方法）
   * @param damage - 技能伤害值
   * @param skill - 技能信息（含可选 type 字段，用于决定伤害类型；
   *   含可选 targetType 字段，'all_enemies' 走玩家方全体结算）
   * @param e - 执行攻击的敌人
   */
  function enemyAttackWithSkill(
    damage: number,
    skill: { id: string; name: string; type?: string; targetType?: 'single' | 'all_enemies' | 'self' | 'ally' },
    e: EnemyInstance
  ): CombatActionResult {
    // P20-033② 修复：`targetType === 'all_enemies'` 的敌方技能（`dragon_breath` / `whirlwind`
    // / `soul_shatter` / `shadow_aos` 等 10 个）原先与单体技能走同一条结算路径，
    // 既不识别 targetType，也不吃 `ENEMY_AOE_DAMAGE_MULTIPLIER`（而敌方普攻变体的范围攻击会吃），
    // 于是玩家带宠物时敌方全场技能只造成约 50% 的"应有的总输出"，玩家侧多单位反而占便宜。
    // 现按玩家方单位集合全体结算，并补上与普攻变体同一范围倍率口径。
    if (skill.targetType === 'all_enemies') {
      const damageType = mapSkillTypeToDamageType(skill.type);
      const aoePerUnit = Math.round(damage * ENEMY_AOE_DAMAGE_MULTIPLIER);
      const aoe = applyEnemyAoeToPlayerSide(e, aoePerUnit, damageType, { skill, label: skill.name });
      const targets = describePlayerSideUnits(getPlayerSideUnits());
      addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', isCrit: aoe.anyCrit, isDodge: aoe.allDodged,
        message: aoe.allDodged
          ? `${e.name} 的 ${skill.name} 被${targets}全部闪避！`
          : `${e.name} 的 ${skill.name} 命中 ${aoe.hitCount}/${aoe.unitCount} 个玩家方单位，共造成 ${aoe.totalDamage} 点伤害！`
      });
      return {
        success: true, type: 'skill', damage: aoe.totalDamage, isCrit: aoe.anyCrit,
        isDodge: aoe.allDodged || undefined,
        message: aoe.allDodged ? `你闪避了敌人的 ${skill.name}！` : `${e.name} 使用 ${skill.name}！`
      };
    }

    // P0-3：嘲讽/概率目标选择，技能攻击同样尊重宠物目标
    if (selectEnemyAttackTarget(e) === 'pet') {
      const damageType = mapSkillTypeToDamageType(skill.type);
      const isPetCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
      const { actualDamage } = applyEnemyDamageToPet(e, damage, skill, damageType, isPetCrit);
      return {
        success: true,
        type: 'skill',
        damage: actualDamage,
        isCrit: isPetCrit,
        message: `${e.name} 使用 ${skill.name}，对你的宠物造成 ${actualDamage} 点伤害！`
      };
    }

    // 检查玩家闪避（P21-005：面板 + 被动 dodge_chance 词条单处合成）
    const isDodge = rollDodge(getPlayerDodgeChance(e.id));

    if (isDodge) {
      addCombatLog({
        actorType: 'enemy',
        actorId: e.id,
        actorName: e.name,
        eventType: 'combat_miss',
        targetType: 'player',
        targetId: 'player',
        targetName: ctx.character.name,
        skillId: skill.id,
        skillName: skill.name,
        isCrit: false,
        isDodge: true,
        message: `${e.name} 的 ${skill.name} 被 ${ctx.character.name} 闪避了！`
      });

      eventBus.emit(GameEvents.COMBAT_DODGE, {
        attackerName: e.name,
        dodgerName: ctx.character.name,
        dodgerType: 'player'
      });

      return {
        success: true,
        type: 'skill',
        isDodge: true,
        message: '你闪避了敌人的技能！'
      };
    }

    // 通过管线计算实际伤害（管线统一处理攻防修正、护盾）
    // 根据技能类型动态决定伤害类型（魔法技能走魔法防御减免）
    const damageType = mapSkillTypeToDamageType(skill.type);
    // P15-701 修复：技能伤害同样读取敌人 critChance 判定暴击（普攻与技能共用同一判定口径）
    const isCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
    const { actualDamage } = applyEnemyDamageToPlayer(e, damage, skill, damageType, isCrit);

    return {
      success: true,
      type: 'skill',
      damage: actualDamage,
      isCrit,
      message: isCrit
        ? `暴击！${e.name} 使用 ${skill.name}，对你造成 ${actualDamage} 点伤害！`
        : `${e.name} 使用 ${skill.name}，对你造成 ${actualDamage} 点伤害！`
    };
  }

  /**
   * 敌方防御姿态（P3-162：非技能行为，不消耗冷却）
   *
   * N5 起对外导出：AI 决策的 defend 分支与 PvP 远控敌方单位的防御意图共用这同一条
   * 路径，避免第二处重复书写 `defend_stance_<id>` 效果 id 与常量而出现口径漂移。
   *
   * P15-018 修复：改用独立效果类型 defend_stance + replace 策略。
   * 原实现用 defense_up（max 策略），每轮重挂把 value/duration 各自取 max
   * 无限续期成永久减伤，且与 buff 技能的 defense_up 抢同一单例槽互污 value。
   * replace 保证同一时刻只有一个姿态实例，按其自身时长自然过期，不再叠加。
   */
  function applyEnemyDefend(e: EnemyInstance): CombatActionResult {
    if (!enemyEffects.value[e.id]) {
      enemyEffects.value[e.id] = createEmptyContainer();
    }
    const container = enemyEffects.value[e.id]!;
    const enemyCtx = createEnemyEffectContext(e);
    const effect: Effect = {
      id: `defend_stance_${e.id}`,
      type: 'defend_stance',
      remainingTurns: DEFEND_DURATION_TURNS,
      value: DEFEND_DEFENSE_BONUS,
      source: 'enemy',
      sourceName: e.name,
      stackStrategy: 'replace',
    };
    // P15-031 相关：改走 applyEffect，传入 registry 使旧姿态 onRemove 与新姿态 onApply 正确执行
    applyEffect(effectRegistry, container, effect, enemyCtx);

    addCombatLog({
      actorType: 'enemy', actorId: e.id, actorName: e.name,
      eventType: 'combat_defend', isCrit: false, isDodge: false,
      message: `${e.name} 进入防御姿态，防御力提升！`,
    });

    return {
      success: true, type: 'defend',
      message: `${e.name} 进入防御姿态！`,
    };
  }

  /**
   * 敌人行动（内部方法，使用 AI 策略模式决定行动）
   * @param e - 执行行动的敌人
   * @param options.skillsDisabled - P15-008：敌人被沉默时不向其提供技能，
   *   AI 决策只能落到普攻/防御（与玩家侧 skill 禁用口径一致）
   */
  function enemyAction(e: EnemyInstance, options?: { skillsDisabled?: boolean }): CombatActionResult {
    if (state.state.value !== 'fighting') {
      return { success: false, type: 'attack', message: '战斗已结束' };
    }

    // N5 兜底守卫：远控敌方单位（PvP 对手化身）不该被 AI 决策。
    // 正常情况下先攻序的远控分支已在单点分流、根本走不到这里（见 useInitiative），
    // 一旦出现说明将来有人重构了回合调度——此时必须显形而不是静默替对手出招，
    // 那会直接、不可见地改变对局结果。用可选调用读该判据：战斗 state 由多处手写构造，
    // 非可选调用会在缺字段的构造点上抛 TypeError。
    if (state.isRemoteEnemyUnit?.(e.id)) {
      console.warn('[Combat] 远控敌方单位被送入 AI 决策，已拒绝自动行动:', e.id);
      return { success: false, type: 'attack', message: `${e.name} 等待远程指令，未采取行动` };
    }

    // 检查 Boss 多目标攻击标记（阶段三 3.5：从 bossInstances Map 获取 runtime 状态）
    const bossInstance = state.bossInstances.get(e.id);
    const isAoeAttack = bossInstance?.runtime.aoeNextAttack === true;
    if (isAoeAttack && bossInstance) {
      bossInstance.runtime.aoeNextAttack = false;
      // P3-169：calculateDamage 不再接受 defense 参数，防御由 pipeline 处理
      const rawDamage = ctx.enemy.calculateDamage(e);
      // P3-147：敌方 AOE 倍率从 1.3（反向加强）改为 0.8（与玩家 0.7 对齐，略高保留 Boss 威胁感）
      const aoeDamage = Math.round(rawDamage * ENEMY_AOE_DAMAGE_MULTIPLIER);
      // P3-169：根据敌人攻击类型传入正确的 damageType
      const aoeDamageType: DamageType = e.attackType === 'magical' ? 'magical' : 'physical';

      // P20-016② 修复：原实现只 `applyEnemyDamageToPlayer` 打玩家单体，"范围攻击"名不副实
      // ——既不命中宠物（玩家侧 AOE 却会打宠物，敌我对称性被破坏），也让宠物的 `taunt`
      // 在 Boss 最疼的一回合完全失效。现按玩家方单位集合全体结算。
      const aoe = applyEnemyAoeToPlayerSide(e, aoeDamage, aoeDamageType, { label: '范围攻击' });
      const aoeTargets = describePlayerSideUnits(getPlayerSideUnits());

      // 补充 AOE 特殊日志
      addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', isCrit: aoe.anyCrit, isDodge: aoe.allDodged,
        message: aoe.allDodged
          ? `${e.name} 发动范围攻击，被${aoeTargets}全部闪避！`
          : `${e.name} 发动范围攻击${aoe.anyCrit ? '（暴击）' : ''}，命中 ${aoe.hitCount}/${aoe.unitCount} 个玩家方单位，共造成 ${aoe.totalDamage} 点伤害！`
      });

      return {
        success: true, type: 'attack', damage: aoe.totalDamage, isCrit: aoe.anyCrit,
        isDodge: aoe.allDodged || undefined,
        message: aoe.allDodged ? '你闪避了敌人的范围攻击！' : `${e.name} 发动了范围攻击！`
      };
    }

    // charge_attack 蓄力攻击消费（2026-11 补齐）：机制触发时置 runtime.charging 标记，
    // 本次攻击按 BOSS_CHARGE_ATTACK_MULTIPLIER 放大原始伤害并消耗标记（与 aoeNextAttack 同一消费模式）
    const isChargeAttack = bossInstance?.runtime.charging === true;
    if (isChargeAttack && bossInstance) {
      bossInstance.runtime.charging = false;
      const rawDamage = Math.round(ctx.enemy.calculateDamage(e) * BOSS_CHARGE_ATTACK_MULTIPLIER);
      // P3-169：根据敌人攻击类型传入正确的 damageType
      const chargeDamageType: DamageType = e.attackType === 'magical' ? 'magical' : 'physical';

      // P20-016② 修复：蓄力攻击是"单体重击"而非范围攻击，但仍原先绕过目标选择器直接打玩家，
      // 使宠物嘲讽在最需要挡刀的一回合失效。现与普攻同一口径走 selectEnemyAttackTarget。
      if (selectEnemyAttackTarget(e) === 'pet') {
        const petCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
        const { actualDamage: petDamage } = applyEnemyDamageToPet(e, rawDamage, undefined, chargeDamageType, petCrit);
        return {
          success: true, type: 'attack', damage: petDamage, isCrit: petCrit,
          message: `${e.name} 的蓄力攻击命中你的宠物，造成 ${petDamage} 点伤害！`
        };
      }

      // 检查玩家闪避（P21-005：与普攻 / 技能 / 范围攻击同一合成口径）
      const isDodge = rollDodge(getPlayerDodgeChance(e.id));

      if (isDodge) {
        addCombatLog({
          actorType: 'enemy', actorId: e.id, actorName: e.name,
          eventType: 'combat_miss', targetType: 'player', targetId: 'player',
          targetName: ctx.character.name, isCrit: false, isDodge: true,
          message: `${e.name} 的蓄力攻击被 ${ctx.character.name} 闪避了！`
        });
        eventBus.emit(GameEvents.COMBAT_DODGE, {
          attackerName: e.name, dodgerName: ctx.character.name, dodgerType: 'player'
        });
        return { success: true, type: 'attack', isDodge: true, message: '你闪避了敌人的蓄力攻击！' };
      }

      // 与普攻同一暴击判定口径（P15-701）
      const isChargeCrit = rollCritical(toCritProbability(e.critChance), enemyRollRng);
      const { actualDamage } = applyEnemyDamageToPlayer(e, rawDamage, undefined, chargeDamageType, isChargeCrit);

      addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'player', targetId: 'player',
        targetName: ctx.character.name, damage: actualDamage,
        isCrit: isChargeCrit, isDodge: false,
        message: `${e.name} 发动蓄力攻击${isChargeCrit ? '（暴击）' : ''}，对 ${ctx.character.name} 造成 ${actualDamage} 点伤害！`
      });

      return {
        success: true, type: 'attack', damage: actualDamage, isCrit: isChargeCrit,
        message: `${e.name} 发动了蓄力攻击！`
      };
    }

    // 获取敌人可用技能
    // P15-008 修复：被沉默的敌人不获得技能列表，AI 各策略的技能分支均以"技能非空"为前置，
    // 因此会自然回退到普攻/防御
    // P15-017 修复：为每个技能补充 isDebuff 标记（type==='debuff' 即施加给玩家的减益），
    // 供 AI 策略按目标分流门控——减益不受 enemyHasBuff 约束
    const availableSkills: BattleContext['availableSkills'] = (options?.skillsDisabled
      ? []
      : ctx.enemy.getAvailableSkills(e.id)
    ).map(s => ({
      ...s,
      isDebuff: ctx.skill.getSkill(s.id)?.type === 'debuff',
    }));

    // 构建战斗上下文
    const enemyEffectContainer = enemyEffects.value[e.id] || createEmptyContainer();
    const context: BattleContext = {
      playerHp: ctx.character.hp,
      playerMaxHp: ctx.character.maxHp,
      enemyHp: e.hp,
      enemyMaxHp: e.maxHp,
      availableSkills,
      turnCount: state.turnCount.value,
      enemyHasBuff: hasEffect(enemyEffectContainer, 'attack_up')
                  || hasEffect(enemyEffectContainer, 'defense_up')
                  || hasEffect(enemyEffectContainer, 'shield'),
      // P14-016: playerHasDebuff 死字段已移除
    };

    // 根据敌人 AI 策略类型选择策略
    const strategy = getStrategy(e.aiStrategy || 'balanced');
    const decision = strategy.decideAction(e, context);

    switch (decision.type) {
      case 'skill': {
        const result = ctx.enemy.useSkill(e.id, decision.skillId);
        if (result.success) {
          const cachedFullSkill = ctx.skill.getSkill(decision.skillId);
          if (result.isHeal) {
            // P4-008：统一调用 handleEnemyHeal
            return handleEnemyHeal(e, result, decision.skillId, availableSkills);
          } else if (result.isBuff && result.buffs) {
            // P4-008：统一调用 handleEnemyBuff
            return handleEnemyBuff(e, result, decision.skillId, availableSkills);
          } else {
            // 敌人使用攻击技能
            const skillData = availableSkills.find(s => s.id === decision.skillId);
            return enemyAttackWithSkill(
              result.damage,
              {
                id: decision.skillId,
                name: skillData?.name || '未知技能',
                type: cachedFullSkill?.type,
                // P20-033②：透传 targetType，'all_enemies' 技能改走玩家方全体结算
                targetType: cachedFullSkill?.targetType,
              },
              e
            );
          }
        }
        break;
      }
      case 'heal': {
        const result = ctx.enemy.useSkill(e.id, decision.skillId);
        if (result.success) {
          // P4-008：统一调用 handleEnemyHeal
          return handleEnemyHeal(e, result, decision.skillId, availableSkills);
        }
        break;
      }
      case 'buff': {
        // P3-162：主动施放 buff/debuff 技能
        const result = ctx.enemy.useSkill(e.id, decision.skillId);
        if (result.success && result.isBuff && result.buffs) {
          // P4-008：统一调用 handleEnemyBuff
          return handleEnemyBuff(e, result, decision.skillId, availableSkills);
        }
        break;
      }
      case 'defend':
        return applyEnemyDefend(e);
      case 'basic_attack':
      default:
        return enemyBasicAttack(e);
    }

    // 所有分支失败时的兜底
    return enemyBasicAttack(e);
  }

  return {
    applyEnemyDamageToPlayer,
    applyEnemyDamageToPet,
    selectEnemyAttackTarget,
    enemyBasicAttack,
    enemyAttackWithSkill,
    applyEnemyDefend,
    enemyAction,
    getStrategy,
  };
}
