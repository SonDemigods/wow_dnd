/**
 * @fileoverview 玩家技能施放 Composable（QA-9 拆分自 usePlayerAction.ts）
 *
 * 承载 playerSkill 函数的完整分支逻辑：
 *   - 伤害技能（AOE / single / self 拒绝）
 *   - buff/debuff 技能（自身增益 / 敌人减益 / 全体敌人减益）
 *   - heal 技能（生命/法力恢复）
 *
 * 依赖注入保持与 usePlayerAction 一致：
 *   - state/log/ctx/initiative/endCombat/boss 五大上下文
 *   - applySkillBuffs/applyDebuffToEnemy 通过 helpers 参数注入（仍由 usePlayerAction 持有）
 *
 * 暴击判定统一使用 helpers/critCalc.ts（QA-12）。
 */
import type { CombatActionResult, AoeHitInfo, CombatResult } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import { talentDamageMultiplier, isSkillAllowedByForm, type ICombatContext } from '../combatContext';
import { triggerTalentProcs } from './helpers/talentProc';
import { resolveCombatOutcome } from '../service';
import { eventBus, GameEvents } from '@/modules/bus';
import { PLAYER_AOE_DAMAGE_PENALTY, HEAL_BONUS_DIVISOR, PET_CHOMP_RATIO } from '@/config/combat';
import {
  processDamagePipeline,
  createEmptyContainer,
  generateEffectId,
  addEffectToContainer,
  type Effect,
  type EffectType,
  type DamageType,
  // P20-023：战斗日志面向玩家，效果类型必须渲染成中文名，不得直插英文枚举
  getEffectTypeName,
} from '../effects';
import { rollPlayerCrit } from './helpers/critCalc';
// P21-005：被动治疗加成词条（heal_bonus_multiplier）并入治疗乘区
// P21-059：三项合计（面板 + 套装 + 词条）改走与属性面板同一个共用函数
import { resolvePlayerHealBonusPercent } from './helpers/playerStatModifiers';
// P14-010 修复：使用共享资源检查/消耗辅助函数，消除与 combat/store.ts 的重复实现
import { hasEnoughSkillResource, consumeSkillResourceBySystems } from '../resources';
// P15-411 修复：施放前向 skill 层注入资源判定，使 canCastSkill 的资源校验不再是生产死分支
import { setSkillResourceChecker, type SkillUseResult } from '@/modules/skill';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useInitiative } from './useInitiative';
import type { usePassiveSkills } from './usePassiveSkills';
import type { useBossMechanics } from './useBossMechanics';
import type { usePetAction } from './usePetAction';
// P14-307：套装触发效果钩子（on_kill + passive 修正）
import type { useSetBonusHooks } from './useSetBonusHooks';
import { defaultRng } from '@/utils/rng';

/** P3-1：AOE 技能对每个目标造成的伤害占面板值的比例（设计文档：AOE 每目标 70% 基础伤害）
 * P3-147：常量已抽离至 @/config/combat，此处仅保留导入。 */


/**
 * applySkillBuffs / applyDebuffToEnemy 注入接口
 *
 * 这两个函数由 usePlayerAction 持有并暴露为公共 API（保持向后兼容），
 * usePlayerSkill 通过此接口复用，避免逻辑重复。
 */
export interface SkillHelpers {
  /** 施加技能附带 buff（自身增益 / 敌人减益分发） */
  applySkillBuffs: (
    skill: { name: string; buffs?: Array<{ type: string; value: number; turns: number }>; dispel?: { kind: 'buff' | 'debuff'; count: number } },
    targetType: string,
  ) => void;
  /** 对单个敌人施加减益效果 */
  applyDebuffToEnemy: (
    e: EnemyInstance,
    effects: Array<{ type: string; value: number; turns: number }>,
    sourceName: string,
  ) => void;
  /** P17-006：施放技能时执行驱散，返回实际驱散个数 */
  applySkillDispel: (
    skill: { name: string; dispel?: { kind: 'buff' | 'debuff'; count: number } },
    targetType: string,
  ) => number;
}

export function usePlayerSkill(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 skill.getSkill、character.name/attributes、enemy.getEnemyById；写 skill.castSkill、enemy.takeDamage、character.takeDamage）
  ctx: ICombatContext,
  initiative: ReturnType<typeof useInitiative>,
  endCombat: (result: CombatResult) => void,
  boss: ReturnType<typeof useBossMechanics>,
  helpers: SkillHelpers,
  // P3-146：注入被动技能，用于读取 stat_modifier 接入伤害管线与暴击判定
  passive: ReturnType<typeof usePassiveSkills>,
  // P3-156 M4-4：注入宠物行动层，用于狩猎指令宠物联动与召唤/解散技能
  pet: ReturnType<typeof usePetAction>,
  // P14-307：套装触发效果钩子（可选，on_kill + 治疗加成/暴击/魔法伤害修正）
  setBonusHooks?: ReturnType<typeof useSetBonusHooks>,
) {
  const { addCombatLog, createPlayerEffectContext, createEnemyEffectContext } = log;
  const { attackableEnemies, currentTarget, playerEffects, enemyEffects, effectRegistry, resourceSystems } = state;
  const { applySkillBuffs, applyDebuffToEnemy, applySkillDispel } = helpers;

  /**
   * 当前资源下可召唤的宠物清单（P21-010）
   *
   * P9-011：宠物系统 owner 决定资源类型（术士灵魂碎片 / 猎人集中值），不硬编码 focus。
   * 可召唤与否只看宠物表 `cost`（`petStore.getSummonable` 按 cost ≤ 当前资源筛），
   * 施放前的可行性判定与施放后的取用必须同一个口径，否则会出现
   * 「判定放行、取用落空」或「判定拦人、实际付得起」。
   */
  function getSummonableByPetCost() {
    const owner = pet.petStore.currentOwner;
    const resourceType = owner === 'warlock' ? 'soul_shard' : 'focus';
    const currentAmount = resourceSystems.value.find(sys => sys.type === resourceType)?.currentValue ?? 0;
    return pet.petStore.getSummonable(currentAmount);
  }

  /**
   * 玩家使用技能
   * @param skillId - 技能 ID
   */
  async function playerSkill(skillId: string): Promise<CombatActionResult> {
    const skill = ctx.skill.getSkill(skillId);
    // P18-004：天赋资源消耗减免的唯一起点，前置校验与实际扣除共用同一取值
    const costReduction = ctx.talent.resourceCostReduction ?? 0;

    /**
     * P21-010：特殊动作技能（召唤 / 解散）不承担技能层价格
     *
     * 召唤的实际花费由宠物表 `cost` 单源决定（`usePetAction.summon` 成功后按 `petDef.cost` 扣），
     * 解散则分文不取（价格已在召唤时付掉）。修复前 `hunter_summon_pet` 还额外写着
     * `resourceCost: 10`，于是召狼实扣 40 集中值（10 + 30）而日志只写 30，
     * 与技能描述「集中值消耗依宠物类型而定」直接矛盾。
     *
     * 数据表已把这两条 `resourceCost` 归 0，但技能模板整行 seed 进 IndexedDB、
     * 补种是「存在即跳过」的幂等语义，改配置不回灌既有存档 —— 规则必须由引擎自己守住。
     */
    const isSpecialAction = skill?.specialAction !== undefined;

    // P3-156 M4-4：需要激活宠物才能施放的技能（如 hunter_kill_command）
    // 无激活宠物时直接拒绝，不消耗资源与回合
    if (skill?.requiresActivePet && !pet.petStore.hasActivePet) {
      return {
        success: false,
        type: 'skill',
        message: '需要激活的宠物才能施放此技能！'
      };
    }

    // P3-156 M4-4：特殊动作前置校验（在 castSkill 之前，避免浪费冷却）
    // - summon_pet：已有激活宠物时拒绝
    // - dismiss_pet：无激活宠物时拒绝
    if (skill?.specialAction === 'summon_pet' && pet.petStore.hasActivePet) {
      return { success: false, type: 'skill', message: '已有激活的召唤物！' };
    }
    if (skill?.specialAction === 'dismiss_pet' && !pet.petStore.hasActivePet) {
      return { success: false, type: 'skill', message: '当前没有激活的召唤物！' };
    }

    // P21-010：召唤的花费既然全部来自宠物表，「资源够不够召唤」就只能按宠物表的 cost 判，
    // 且必须在 castSkill 之前判 —— 否则冷却白扣、回合白废
    //（P3-179「资源已消耗，结束回合作为惩罚」的前提在技能层归 0 后不再成立）。
    if (skill?.specialAction === 'summon_pet' && getSummonableByPetCost().length === 0) {
      return { success: false, type: 'skill', message: '没有可召唤的宠物（资源不足或未解锁）！' };
    }

    // P20-001 修复：指向敌人的单体伤害技能，施放前（未扣资源/冷却、未消耗回合）先校验目标存活，
    // 与 playerAttack / playerUseItem 同一入口门禁。原实现只在 castSkill 之后判 !target，
    // 目标已死亡时 MP 与冷却照扣且「结束回合作为惩罚」。
    // AOE 无单体目标（按存活集合逐个结算）不适用本门禁；self/ally 目标由下方 P3-179 分支按既有口径处理。
    if (
      skill
      && (skill.type === 'physical_damage' || skill.type === 'magic_damage')
      && skill.targetType !== 'all_enemies'
      && skill.targetType !== 'self'
      && skill.targetType !== 'ally'
      && (!currentTarget.value || currentTarget.value.hp <= 0)
    ) {
      return { success: false, type: 'skill', message: '没有可攻击的目标！' };
    }

    // P20-002 修复：德鲁伊形态技能池门禁（与 combatStore.isSkillAllowedInForm 同一口径）。
    // 放在资源/冷却扣除之前：形态不符属于玩家操作错误，未扣资源、未消耗回合，
    // 直接返回中文拒绝文案供 UI toast（原实现完全无形态过滤，切形态不改技能可用性）。
    if (!isSkillAllowedByForm(ctx, skillId)) {
      return {
        success: false,
        type: 'skill',
        message: '当前形态无法使用该技能！'
      };
    }

    // BIZ-10：检查专属资源（怒气/能量/连击点等）是否足够（MP 由 castSkill 内部检查）
    // P14-010 修复：委托共享辅助函数，消除与 combat/store.ts 的重复实现
    // P18-004 修复：必须与下方扣除、castSkill 内部校验同按天赋减免后的折后消耗判定；
    // 此前省略第 3 参等价按原价判定，导致「折后刚好够用」的临界资源被误判资源不足而拦截。
    if (skill && !isSpecialAction && !hasEnoughSkillResource(resourceSystems.value, skill, costReduction)) {
      return {
        success: false,
        type: 'skill',
        message: '资源不足'
      };
    }

    // 终结技校验：scalingResource 技能至少需要 1 点副资源
    let consumedAmount: number | undefined;
    if (skill?.scalingResource) {
      const scalingSys = resourceSystems.value.find(sys => sys.type === skill.scalingResource);
      if (!scalingSys || scalingSys.currentValue < 1) {
        return {
          success: false,
          type: 'skill',
          message: '副资源不足'
        };
      }
      // 读取当前副资源数量，用于 castSkill 中的伤害缩放
      consumedAmount = scalingSys.currentValue;
    }

    // P15-411 修复：施放前把战斗内资源判定注入 skill 层，使 castSkill 内部 canCastSkill 的
    // resourceCost / scalingResource 校验真正生效（原为生产死分支）；施放结束后立即清除，
    // 避免战斗外的施放路径沿用到已销毁的资源系统。
    setSkillResourceChecker((resourceType, cost) => {
      // P21-010：特殊动作技能不承担技能层价格（旧存档模板可能仍写着 resourceCost）
      if (isSpecialAction) return true;
      const sys = resourceSystems.value.find(s => s.type === resourceType);
      return sys ? sys.hasEnough(cost) : true;
    });
    let result: SkillUseResult;
    try {
      result = await ctx.skill.castSkill(skillId, true, consumedAmount);
    } finally {
      setSkillResourceChecker(null);
    }

    if (!result.success) {
      return {
        success: false,
        type: 'skill',
        message: result.message
      };
    }

    // BIZ-10：消耗专属资源（MP 已由 castSkill 内部消耗）
    // P14-010 修复：委托共享辅助函数
    // T1-3：按天赋资源消耗减免折减
    // P21-010：特殊动作技能不在此扣资源（召唤的花费由宠物表 cost 在 usePetAction.summon 内扣，
    // 在此再扣一次就是双重计费）
    if (skill && !isSpecialAction) {
      consumeSkillResourceBySystems(resourceSystems.value, skill, costReduction);
    }

    // 终结技：消耗全部副资源（castSkill 已用 consumedAmount 计算缩放伤害）
    if (skill?.scalingResource && consumedAmount !== undefined) {
      const scalingSys = resourceSystems.value.find(sys => sys.type === skill.scalingResource);
      if (scalingSys) {
        scalingSys.consume(consumedAmount);
      }
    }

    // 生成器：施放成功后生成副资源（paladin/warlock/evoker 的 MP 技能）
    // P10-049 确认：generate() 以 source='skill' 调用，ComboPointSystem/ChiSystem
    // 的 source !== 'skill' 守卫正确放行生成器技能的资源生成
    if (skill?.generatesResource) {
      // P3-185：提取局部变量维持窄化，消除非空断言
      const gen = skill.generatesResource;
      const genSys = resourceSystems.value.find(sys => sys.type === gen.type);
      if (genSys) {
        genSys.generate(gen.amount, 'skill');
      }
    }

    // P3-156 M4-4：特殊动作技能（召唤/解散宠物）
    // 此类技能不走伤害/buff/heal 分支，独立处理后直接结束回合
    if (skill?.specialAction === 'summon_pet') {
      // P21-010：清单与施放前的可召唤判定同一个口径（价格单源＝宠物表 cost）
      const summonable = getSummonableByPetCost();
      if (summonable.length === 0) {
        // P3-179：MP 已消耗，结束回合作为惩罚
        initiative.endPlayerTurn();
        return { success: false, type: 'skill', message: '没有可召唤的宠物（资源不足或未解锁）！' };
      }
      // M4 阶段：直接召唤第一个可召唤宠物
      // 阶段 3 将改为发射 COMBAT_OPEN_PET_SUMMON 事件弹出 PetSummonPopup 供玩家选择
      // P8-011 修复：summonable[0].id 已是 PetType（WarlockPetType|HunterPetType），移除冗余 as 强转
      const summonResult = pet.summon(summonable[0].id);
      if (!summonResult.success) {
        // P3-179：MP 已消耗，结束回合作为惩罚
        initiative.endPlayerTurn();
        return { success: false, type: 'skill', message: summonResult.message };
      }
      // 召唤后重建先攻顺序，让宠物加入回合调度
      initiative.buildInitiativeOrder();
      addCombatLog({
        actorType: 'player', actorId: 'player', actorName: ctx.character.name,
        eventType: 'combat_skill_cast', skillId, skillName: skill?.name || '',
        isCrit: false, isDodge: false,
        message: `${ctx.character.name} 使用了 ${skill?.name || '技能'}，${summonResult.message}！`
      });
      initiative.endPlayerTurn();
      return { success: true, type: 'skill', message: summonResult.message };
    }

    if (skill?.specialAction === 'dismiss_pet') {
      const dismissResult = pet.dismiss();
      if (!dismissResult.success) {
        // P3-179：MP 已消耗，结束回合作为惩罚
        initiative.endPlayerTurn();
        return { success: false, type: 'skill', message: dismissResult.message };
      }
      // 解散后重建先攻顺序，移除宠物
      initiative.buildInitiativeOrder();
      addCombatLog({
        actorType: 'player', actorId: 'player', actorName: ctx.character.name,
        eventType: 'combat_skill_cast', skillId, skillName: skill?.name || '',
        isCrit: false, isDodge: false,
        message: `${ctx.character.name} 使用了 ${skill?.name || '技能'}，${dismissResult.message}！`
      });
      initiative.endPlayerTurn();
      return { success: true, type: 'skill', message: dismissResult.message };
    }

    // 读取技能目标类型，默认单目标
    const targetType = skill?.targetType || 'single';

    // 添加技能施放日志
    addCombatLog({
      actorType: 'player',
      actorId: 'player',
      actorName: ctx.character.name,
      eventType: 'combat_skill_cast',
      skillId,
      skillName: skill?.name || '',
      isCrit: false,
      isDodge: false,
      message: `${ctx.character.name} 使用了 ${skill?.name || '技能'}！`
    });

    // 如果是伤害技能，根据目标类型决定影响范围
    if (result.damage && (result.type === 'physical_damage' || result.type === 'magic_damage')) {
      if (targetType === 'all_enemies') {
        // AOE：对所有活着的敌人使用管线计算伤害（每个敌人独立计算攻防修正效果）
        const livingEnemies = attackableEnemies.value;
        const damageType: DamageType = result.type === 'magic_damage' ? 'magical' : 'physical';
        const aoeHits: AoeHitInfo[] = [];

        for (const e of livingEnemies) {
          // P3-146：读取 stat_modifier 类被动，按目标独立评估含 target_hp 条件的被动（如斩杀本能）
          // P14-307：融合套装 passive 修正（crit_chance / bonus_magic_damage_percent）
          // T1-2：并入天赋 stat_modifier（暴击率/暴击伤害等，与被动同口径）
          // C3 / DD §5.3：附魔词条固定在末尾（套装之后），顺序与面板一致
          const statModifiers = [
            ...passive.getStatModifiers(e.id),
            ...(ctx.talent.statModifiers ?? []),
            ...setBonusHooks?.getPassiveStatModifiers() ?? [],
            ...(ctx.equipment?.enchantModifiers ?? []),
          ];
          // AOE 惩罚在管线前应用，与攻防修正独立计算
          const aoeBaseDamage = Math.round(result.damage * PLAYER_AOE_DAMAGE_PENALTY);
          const pipeResult = processDamagePipeline(
            effectRegistry,
            playerEffects.value,
            enemyEffects.value[e.id] || createEmptyContainer(),
            createPlayerEffectContext(),
            createEnemyEffectContext(e),
            damageType,
            aoeBaseDamage,
            undefined,
            statModifiers,
            // P21-004：站位衰减作为防御方「护盾前」修正进管线，与护盾结算同区
            { positionMultiplier: state.getPositionDamageMultiplier(e.id, damageType) },
          );
          // BIZ-4：暴击判定（每个敌人独立判定，与 playerAttack 保持一致）
          // P3-146：传入 statModifiers 让 crit_chance / crit_damage_multiplier 生效
          const { isCrit, multiplier: critMultiplier } = rollPlayerCrit(ctx.character.attributes, undefined, statModifiers);
          // T1-1：天赋伤害倍率按伤害类型取值（AOE 按技能 damageType）+ P12-006 形态 damageMultiplier
          const talentDmgMult = talentDamageMultiplier(ctx.talent, damageType);
          const formDmgMult = ctx.form.damageMultiplier;
          const combinedMult = (talentDmgMult > 0 ? 1 + talentDmgMult : 1) * formDmgMult;
          const preCritDmg = Math.floor(pipeResult.finalDamage * combinedMult);
          const aoeDamage = Math.floor(preCritDmg * critMultiplier);
          // T1-3：天赋 proc 触发（AOE 逐目标判定 on_hit/on_crit，触发日志从简避免刷屏）
          const procs = ctx.talent.procs ?? [];
          if (procs.length > 0) {
            const procContainers = {
              self: { container: playerEffects.value, ctx: createPlayerEffectContext() },
              // P21-003：AOE 逐目标写入需落回 Map 条目，游离容器会随对象丢弃
              enemy: { container: enemyEffects.value[e.id] ??= createEmptyContainer(), ctx: createEnemyEffectContext(e) },
            };
            triggerTalentProcs(effectRegistry, procs, 'on_hit', procContainers);
            if (isCrit) {
              triggerTalentProcs(effectRegistry, procs, 'on_crit', procContainers);
            }
          }
          // P17-022 站位衰减已由 P21-004 迁入管线阶段 2.5，此处不再重复衰减
          // BIZ-6：应用 BOSS 防御机制（无敌/护盾）
          const { damage: actualAoeDamage } = boss.applyBossDefenseMechanics(e, aoeDamage);
          if (actualAoeDamage > 0) {
            const aoeKill = ctx.enemy.takeDamage(e.id, actualAoeDamage);
            // P9-002 修复：AOE 击杀 Boss 时检查复活机制
            // P13-003 修复：AOE 击杀时统一触发 onKill（非 Boss 复活）
            if (aoeKill && !boss.checkBossRevive(e)) {
              state.resourceSystems.value.forEach(sys => sys.onKill?.());
              passive.onKill();
              // P14-307：套装 on_kill 触发效果
              setBonusHooks?.onKill((p) => defaultRng.bool(p));
            }
          }

          // BIZ-6：应用 BOSS 反击机制（反弹/反击）
          boss.applyBossCounterMechanics(e, actualAoeDamage);

          // P3-93 修复：补充 isCrit 字段，让 AOE 逐目标命中信息完整（供 UI 展示暴击特效/日志）
          aoeHits.push({ enemyId: e.id, enemyName: e.name, damage: actualAoeDamage, isCrit });

          // P3-178：事件/日志 amount 统一为防御后实际伤害 actualAoeDamage
          eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
            amount: actualAoeDamage,
            damageType: damageType === 'magical' ? 'magic' : 'physical',
            targetName: e.name || '敌人',
            actorType: 'player'
          });

          // BIZ-4：暴击事件
          if (isCrit) {
            eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
              amount: actualAoeDamage,
              damageType: damageType === 'magical' ? 'magic' : 'physical',
              targetName: e.name || '敌人',
              actorType: 'player'
            });
          }

          addCombatLog({
            actorType: 'player',
            actorId: 'player',
            actorName: ctx.character.name,
            eventType: result.type === 'magic_damage' ? 'combat_skill_cast' : 'combat_damage',
            targetType: 'enemy',
            targetId: e.id,
            targetName: e.name || '',
            skillId,
            skillName: skill?.name || '',
            damage: actualAoeDamage,
            isCrit,
            isDodge: false,
            message: isCrit
              ? `${skill?.name || '技能'} 暴击！对 ${e.name} 造成 ${actualAoeDamage} 点${damageType === 'magical' ? '魔法' : '物理'}伤害！`
              : `${skill?.name || '技能'} 对 ${e.name} 造成 ${actualAoeDamage} 点${damageType === 'magical' ? '魔法' : '物理'}伤害！`
          });
        }

        // P20-011：实际伤害合计（吸血/套装 on_hit 门禁的唯一基数，与 aoeHits 严格同源）
        const aoeTotalDamage = aoeHits.reduce((sum, h) => sum + h.damage, 0);

        // AOE 技能可能附带 buff/debuff 效果
        if (skill?.buffs && skill.buffs.length > 0) {
          applySkillBuffs(skill, targetType);
        }

        // 检查战斗是否结束（P20-020：AOE 击杀同样走统一判定，defeat 优先）
        const aoeOutcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
        if (aoeOutcome) {
          endCombat(aoeOutcome);
        } else {
          initiative.endPlayerTurn();
        }
        // P2 BIZ-4 修复：移除重复 saveLogs，endPlayerTurn/endCombat 内部已调用

        return {
          success: true,
          type: 'skill',
          // P20-011 修复：返回逐目标实际结算伤害之和（原返回 result.damage 面板裸值——
          // 未过减伤管线、未乘暴击、未乘 AOE 惩罚、未扣站位减伤与 Boss 无敌/护盾，
          // 且与 aoeHits 的逐目标伤害毫无对应）。本字段是吸血被动与 on_hit 门禁的唯一基数。
          damage: aoeTotalDamage,
          aoeHits,
          message: `${skill?.name || '技能'} 对所有敌人造成了范围伤害！`
        };
      } else if (targetType === 'self') {
        // 自伤技能在当前设计中不合理，返回错误
        // P3-179：MP 已消耗，结束回合作为惩罚
        initiative.endPlayerTurn();
        return {
          success: false,
          type: 'skill',
          message: '不能对自己使用伤害技能！'
        };
      } else {
        // 单目标（默认）：使用伤害管线计算
        const target = currentTarget.value;
        if (!target) {
          // P3-179：MP 已消耗，结束回合作为惩罚
          initiative.endPlayerTurn();
          return { success: false, type: 'skill', message: '没有可攻击的目标！' };
        }

        const damageType: DamageType = result.type === 'magic_damage' ? 'magical' : 'physical';

        // P3-146：读取 stat_modifier 类被动（传 target.id 支持 target_hp 条件评估）
        // P14-307：融合套装 passive 修正（crit_chance / bonus_magic_damage_percent）
        // T1-2：并入天赋 stat_modifier（暴击率/暴击伤害等，与被动同口径）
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
          result.damage,  // baseDamageOverride：技能基础伤害直接传入
          undefined,
          statModifiers,
          // P21-004：站位衰减作为防御方「护盾前」修正进管线，与护盾结算同区
          { positionMultiplier: state.getPositionDamageMultiplier(target.id, damageType) },
        );

        // BIZ-4：暴击判定（与 playerAttack 保持一致）
        // P3-146：传入 statModifiers 让 crit_chance / crit_damage_multiplier 生效
        const { isCrit, multiplier: critMultiplier } = rollPlayerCrit(ctx.character.attributes, undefined, statModifiers);
        // T1-1：天赋伤害倍率按伤害类型取值（单体按技能 damageType）+ P12-006 形态 damageMultiplier
        const talentDmgMult = talentDamageMultiplier(ctx.talent, damageType);
        const formDmgMult = ctx.form.damageMultiplier;
        const combinedMult = (talentDmgMult > 0 ? 1 + talentDmgMult : 1) * formDmgMult;
        const preCritDmg = Math.floor(pipeResult.finalDamage * combinedMult);
        const skillDamage = Math.floor(preCritDmg * critMultiplier);

        // T1-3：天赋 proc 触发（单体技能命中后按概率施加，暴击额外判定 on_crit）
        const procs = ctx.talent.procs ?? [];
        if (procs.length > 0) {
          const procContainers = {
            self: { container: playerEffects.value, ctx: createPlayerEffectContext() },
            // P21-003：单体技能写入需落回 Map 条目，游离容器会随对象丢弃
            enemy: { container: enemyEffects.value[target.id] ??= createEmptyContainer(), ctx: createEnemyEffectContext(target) },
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
        // P17-022 站位衰减已由 P21-004 迁入管线阶段 2.5，此处不再重复衰减
        // BIZ-6：应用 BOSS 防御机制（无敌/护盾）
        const { damage: actualSkillDamage } = boss.applyBossDefenseMechanics(target, skillDamage);
        let isDead = false;
        if (actualSkillDamage > 0) {
          isDead = ctx.enemy.takeDamage(target.id, actualSkillDamage);
        }
        const updatedTarget = ctx.enemy.getEnemyById(target.id);

        // BIZ-6：应用 BOSS 反击机制（反弹/反击）
        boss.applyBossCounterMechanics(target, actualSkillDamage);

        // 伤害类型音效事件
        eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
          amount: actualSkillDamage,
          damageType: damageType === 'magical' ? 'magic' : 'physical',
          targetName: updatedTarget?.name || '敌人',
          actorType: 'player'
        });

        // BIZ-4：暴击事件
        // P3-178：amount 统一为防御后实际伤害 actualSkillDamage
        if (isCrit) {
          eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
            amount: actualSkillDamage,
            damageType: damageType === 'magical' ? 'magic' : 'physical',
            targetName: updatedTarget?.name || '敌人',
            actorType: 'player'
          });
        }

        addCombatLog({
          actorType: 'player',
          actorId: 'player',
          actorName: ctx.character.name,
          eventType: result.type === 'magic_damage' ? 'combat_skill_cast' : 'combat_damage',
          targetType: 'enemy',
          targetId: updatedTarget?.id || '',
          targetName: updatedTarget?.name || '',
          skillId,
          skillName: skill?.name || '',
          // P3-178：日志 damage 统一为防御后实际伤害 actualSkillDamage
          damage: actualSkillDamage,
          isCrit,
          isDodge: false,
          // P20-024：归零时改「未造成伤害」，与同行动的系统格挡日志不再互相矛盾（同 usePlayerAction 口径）
          message: actualSkillDamage <= 0
            ? `${skill?.name || '技能'} 对 ${updatedTarget?.name} 未造成伤害！`
            : isCrit
              ? `${skill?.name || '技能'} 暴击！对 ${updatedTarget?.name} 造成 ${actualSkillDamage} 点${result.type === 'magic_damage' ? '魔法' : '物理'}伤害！`
              : `${skill?.name || '技能'} 对 ${updatedTarget?.name} 造成 ${actualSkillDamage} 点${result.type === 'magic_damage' ? '魔法' : '物理'}伤害！`
        });

        // 附带 buff/debuff 效果（在 endCombat/endPlayerTurn 之前施加，防止效果添加到已清空的容器）
        if (skill?.buffs && skill.buffs.length > 0) {
          applySkillBuffs(skill, targetType);
        }

        // P3-156 M4-4：狩猎指令宠物联动 —— 需要宠物的技能施放后，宠物额外发动一次撕咬
        // 仅当目标未被玩家技能击杀时触发，避免攻击尸体
        if (skill?.requiresActivePet && !isDead && updatedTarget && updatedTarget.hp > 0) {
          const petInst = pet.petStore.activePet;
          if (petInst) {
            // 宠物撕咬伤害基数 = pet.damage × PET_CHOMP_RATIO（致命撕咬倍率）
            const petBaseDamage = Math.floor(petInst.damage * PET_CHOMP_RATIO);
            const petPipeResult = processDamagePipeline(
              effectRegistry,
              createEmptyContainer(),
              enemyEffects.value[updatedTarget.id] || createEmptyContainer(),
              pet.createPetEffectContext(petInst),
              createEnemyEffectContext(updatedTarget),
              'physical',
              petBaseDamage,
              undefined,
              undefined,
              // P21-004：站位衰减作为防御方「护盾前」修正进管线，与护盾结算同区
              { positionMultiplier: state.getPositionDamageMultiplier(updatedTarget.id, 'physical') },
            );
            const petDamage = petPipeResult.finalDamage;
            if (petDamage > 0) {
              // P9-004 修复：宠物伤害也需经过 Boss 防御/反击机制
              // P17-022 站位衰减已由 P21-004 迁入管线阶段 2.5，此处不再重复衰减
              const { damage: actualPetDamage } = boss.applyBossDefenseMechanics(updatedTarget, petDamage);
              if (actualPetDamage > 0) {
                const petKill = ctx.enemy.takeDamage(updatedTarget.id, actualPetDamage);
                boss.applyBossCounterMechanics(updatedTarget, actualPetDamage);
                // P21-030：撕咬与宠物自身技能（usePetAction.strikePetTarget）统一发
                // COMBAT_DEAL_DAMAGE 并带 enemyId。原口径整条撕咬只有日志、没有特效事件，
                // 特效层按 actorType==='pet' + enemyId 定位敌人卡，缺失时敌人血条"自己下降"，
                // 玩家看不出这是宠物打的（P20-021 只补了宠物技能回合那条链路）。
                eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
                  amount: actualPetDamage,
                  damageType: 'physical',
                  targetName: updatedTarget.name || '敌人',
                  actorType: 'pet',
                  enemyId: updatedTarget.id,
                  isCrit: false,
                });
                addCombatLog({
                  actorType: 'pet',
                  actorId: petInst.instanceId,
                  actorName: petInst.name,
                  eventType: 'combat_damage',
                  targetType: 'enemy',
                  targetId: updatedTarget.id,
                  targetName: updatedTarget.name,
                  skillId,
                  skillName: `${skill?.name || ''}（宠物撕咬）`,
                  damage: actualPetDamage,
                  isCrit: false,
                  isDodge: false,
                  message: `${petInst.name} 受狩猎指令激发，对 ${updatedTarget.name} 额外造成 ${actualPetDamage} 点撕咬伤害！`,
                });
                if (petKill) isDead = true;
              }
            }
          }
        }

        // P10-001 修复：与 playerAttack（P6-001）逻辑对齐
        // 先判 Boss 复活，再判全场是否清空，避免 isDead=true 时对非 Boss 误判 endCombat('victory')
        // P13-003 修复：直接击杀时统一触发 onKill
        if (isDead && boss.checkBossRevive(target)) {
          initiative.endPlayerTurn();
        } else {
          if (isDead) {
            state.resourceSystems.value.forEach(sys => sys.onKill?.());
            passive.onKill();
            // P14-307：套装 on_kill 触发效果
            setBonusHooks?.onKill((p) => defaultRng.bool(p));
          }
          // P20-020：胜负判定收口到 resolveCombatOutcome（defeat 优先）
          const singleOutcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
          if (singleOutcome) {
            endCombat(singleOutcome);
          } else {
            initiative.endPlayerTurn();
          }
        }
        // P11-001 修复：添加 return 防止落入末尾 P9-005 兜底重复调用 endPlayerTurn
        // P20-011 修复：damage 返回防御结算后的实际伤害 actualSkillDamage（原返回 result.damage
        // 面板裸值，未过减伤管线/暴击/站位减伤/Boss 无敌与护盾），与 P3-178 的日志口径、
        // playerAttack 的 actualDamage 口径（P18-025）统一。狩猎指令的宠物撕咬属宠物伤害，
        // 不计入玩家本次命中的吸血基数（与 playerAttack 不含宠物攻击同口径）。
        return { success: true, type: 'skill', damage: actualSkillDamage, message: result.message };
      }
    } else if (result.appliedEffects && result.appliedEffects.length > 0) {
      // buff/debuff 技能：将效果应用到目标
      const effectSourceName = skill?.name || '技能';

      if (result.type === 'buff') {
        // P17-006：驱散先行（净化自身/友方负面状态），再施加增益（与宠物技能同序）
        const removedCount = skill ? applySkillDispel(skill, targetType) : 0;
        const buffMessage = removedCount > 0
          ? `${ctx.character.name} 使用了 ${effectSourceName}，驱散了 ${removedCount} 个${skill?.dispel?.kind === 'buff' ? '增益' : '减益'}效果！`
          : `${ctx.character.name} 使用了 ${effectSourceName}，获得增益效果！`;

        // 增益技能：对玩家自身施加效果
        const playerCtx = createPlayerEffectContext();
        for (const be of result.appliedEffects) {
          const effect: Effect = {
            id: generateEffectId(),
            type: be.type,
            remainingTurns: be.turns,
            value: be.value,
            source: 'skill',
            sourceName: effectSourceName
          };
          addEffectToContainer(playerEffects.value, effect, effectRegistry);
          // 调用 handler.onApply 触发效果施加回调
          effectRegistry.get(effect.type as EffectType)?.onApply?.(effect, playerCtx);
        }

        // P14-006 修复：buff 分支不应 emit COMBAT_CAST_HEAL（误导音频播放治疗音效），
        // 改为仅记录战斗日志
        addCombatLog({
          actorType: 'player', actorId: 'player', actorName: ctx.character.name,
          eventType: 'combat_skill_cast', skillId, skillName: effectSourceName,
          isCrit: false, isDodge: false,
          message: buffMessage
        });

        initiative.endPlayerTurn();
        // P11-001 修复：添加 return 防止落入末尾 P9-005 兜底重复调用 endPlayerTurn
        return { success: true, type: 'skill', message: buffMessage };
      } else if (result.type === 'debuff') {
        // 减益技能：对敌人施加效果
        if (targetType === 'all_enemies') {
          // 对全体敌人施加
          const livingEnemies = attackableEnemies.value;
          for (const e of livingEnemies) {
            applyDebuffToEnemy(e, result.appliedEffects, effectSourceName);
          }
          addCombatLog({
            actorType: 'player', actorId: 'player', actorName: ctx.character.name,
            eventType: 'combat_skill_cast', skillId, skillName: effectSourceName,
            isCrit: false, isDodge: false,
            message: `${ctx.character.name} 使用了 ${effectSourceName}，对所有敌人施加减益效果！`
          });
          initiative.endPlayerTurn();
          // P11-001 修复：添加 return 防止落入末尾 P9-005 兜底重复调用 endPlayerTurn
          return { success: true, type: 'skill', message: `${ctx.character.name} 使用了 ${effectSourceName}！` };
        } else {
          // 单目标：对当前目标施加
          const target = currentTarget.value;
          if (!target) {
            // P3-179：MP 已消耗，结束回合作为惩罚
            initiative.endPlayerTurn();
            return { success: false, type: 'skill', message: '没有可攻击的目标！' };
          }
          applyDebuffToEnemy(target, result.appliedEffects, effectSourceName);
          addCombatLog({
            actorType: 'player', actorId: 'player', actorName: ctx.character.name,
            eventType: 'combat_skill_cast', targetType: 'enemy',
            targetId: target.id, targetName: target.name,
            skillId, skillName: effectSourceName,
            isCrit: false, isDodge: false,
            message: `${ctx.character.name} 对 ${target.name} 使用了 ${effectSourceName}！`
          });
          initiative.endPlayerTurn();
          // P11-001 修复：添加 return 防止落入末尾 P9-005 兜底重复调用 endPlayerTurn
          return { success: true, type: 'skill', message: `${ctx.character.name} 使用了 ${effectSourceName}！` };
        }
      }
    } else if (result.heal) {
      // 生命恢复：castSkill 已计算基础治疗量（含天赋加成），此处应用 healBonus + 暴击
      // P5-006 修复：治疗暴击使用 rollPlayerCrit 返回的 multiplier（含被动 crit_damage_multiplier 加成）
      // P18-024：该乘区与伤害暴击同源（CRIT_DAMAGE_MULTIPLIER + 暴伤词条），治疗侧无独立常量
      // P5-001 修复：mana_restore 也设置 heal 字段以进入此分支并结束回合
      const isManaRestore = result.type === 'mana_restore';
      // P14-307：治疗判定融合套装 passive 修正（crit_chance）
      // T1-2：并入天赋 stat_modifier（暴击率/暴击伤害等，与被动同口径）
      // C3 / DD §5.3：附魔词条固定在末尾（套装之后），顺序与面板一致
      const statModifiers = [
        ...passive.getStatModifiers(),
        ...(ctx.talent.statModifiers ?? []),
        ...setBonusHooks?.getPassiveStatModifiers() ?? [],
        ...(ctx.equipment?.enchantModifiers ?? []),
      ];
      // P14-307 / P21-005 / P21-059：治疗乘区三源合计（面板 healBonus + 套装 heal
      // 加性小数 + heal_bonus_multiplier 词条），式子收在 resolvePlayerHealBonusPercent
      // 单点，属性面板显示的就是这里的返回值，不再有第二份写法
      const healBonusPercent = resolvePlayerHealBonusPercent(
        ctx.character.attributes,
        statModifiers,
        setBonusHooks?.setBonusModifiers.value.healBonus ?? 0,
      );
      const { isCrit: healCrit, multiplier: healCritMultiplier } = rollPlayerCrit(ctx.character.attributes, undefined, statModifiers);
      // T1-1（升级方案）：回退 P4-017 —— 治疗不再吃天赋伤害倍率，
      // 治疗加成走 healing_multiplier 专乘区（castSkill 的 health_restore 分支已应用）；
      // P12-006：形态 damageMultiplier 仍对治疗生效（德鲁伊树形态）
      const formDmgMult = ctx.form.damageMultiplier;
      const preHeal = Math.floor(result.heal * formDmgMult);
      const finalHeal = Math.floor(preHeal * (1 + healBonusPercent / HEAL_BONUS_DIVISOR) * healCritMultiplier);
      // mana_restore 的 MP 已在 castSkill 中恢复，此处仅对 health_restore 调用 receiveHeal
      if (!isManaRestore) {
        ctx.character.receiveHeal(finalHeal);
      }

      eventBus.emit(GameEvents.COMBAT_CAST_HEAL, {
        amount: isManaRestore ? result.heal : finalHeal,
        healType: isManaRestore ? 'mana' : 'health',
        targetName: ctx.character.name
      });

      if (healCrit && !isManaRestore) {
        eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
          amount: finalHeal,
          damageType: 'physical',
          targetName: ctx.character.name,
          actorType: 'player'
        });
      }

      addCombatLog({
        actorType: 'player',
        actorId: 'player',
        actorName: ctx.character.name,
        eventType: 'combat_heal',
        skillId,
        skillName: skill?.name || '',
        heal: isManaRestore ? result.heal : finalHeal,
        isCrit: isManaRestore ? false : healCrit,
        isDodge: false,
        message: isManaRestore
          ? `${skill?.name || '技能'} 恢复了 ${result.heal} 点法力值！`
          : (healCrit
            ? `${skill?.name || '技能'} 暴击！恢复了 ${finalHeal} 点生命值！`
            : `${skill?.name || '技能'} 恢复了 ${finalHeal} 点生命值！`)
      });

      // P3-184：治疗技能可能附带 buff（如"治疗+增益"），在结束回合前应用
      if (skill?.buffs && skill.buffs.length > 0) {
        applySkillBuffs(skill, 'self');
      }

      initiative.endPlayerTurn();
      // P11-001 修复：添加 return 防止落入末尾 P9-005 兜底重复调用 endPlayerTurn
      // P19-002 修复：返回实际入血量（原返回 castSkill 的裸治疗量，未含形态倍率、
      // healBonus / 套装 healBonus / 治疗暴击倍率，导致飘字与日志、暴击特效三者分叉，
      // 玩家看到的加血少于实际加血量）。healType 与 P14-902 的物品侧口径一致，
      // UI 不再需要按 skillType 反推恢复类型。
      return {
        success: true,
        type: 'skill',
        heal: isManaRestore ? result.heal : finalHeal,
        healType: isManaRestore ? 'mana' : 'health',
        message: result.message,
      };
    }
    // P2 BIZ-4 修复：移除重复 saveLogs，endPlayerTurn/endCombat 内部已调用

    // P9-005 修复：兜底——未匹配任何已知分支时结束回合，防止玩家卡死
    initiative.endPlayerTurn();

    return {
      success: true,
      type: 'skill',
      // P20-011：此兜底分支未走任何伤害结算（伤害分支已在上方各自 return），
      // 按 damage 契约（防御后实际伤害）不得回填 castSkill 的面板值，故不返回 damage。
      heal: result.heal,
      message: result.message
    };
  }

  return { playerSkill };
}
