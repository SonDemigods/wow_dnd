/**
 * @fileoverview 技能施放 Composable（P3-155 拆分自 store.ts）
 * @description 提供技能施放逻辑和可用性检查。
 * @module skill/composables
 */
import { useCharacterStore } from '@/modules/character';
import { useTalentStore } from '@/modules/character/talents';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
import { eventBus, GameEvents } from '@/modules/bus';
// P21-042：解锁判据单源（施法 / UI 可用性 / 列表展示 / 技能栏装备四侧共用）
import { canCastSkill, isSkillUnlocked } from '../service';
import { calculateSkillDamage, calculateBuffValue, getSkillCooldown } from '../service';
import type { SkillState } from './useSkillState';
import type { SkillUseResult, AppliedEffectInfo, SkillResourceChecker } from '../types';

/**
 * P15-411：战斗侧注入的资源可用性判定回调
 *
 * `canCastSkill` 的 resourceCost / scalingResource 两道校验需要资源现状，而资源系统
 * 只存在于战斗模块（skill 模块不应反向依赖 combat）。施放前由战斗侧注入、施放后清除，
 * 未注入时（如后台/脚本调用）保持原有语义跳过资源校验。
 */
let resourceChecker: SkillResourceChecker | null = null;

/**
 * 注入/清除技能资源判定回调（P15-411）
 *
 * @param checker - 资源判定回调；传 null 清除（战斗侧应在施放结束后清除，避免跨场景残留）
 */
export function setSkillResourceChecker(checker: SkillResourceChecker | null): void {
  resourceChecker = checker;
}

export function useSkillCasting(state: SkillState) {
  const { skills, skillTemplates, cooldowns, isOnCooldown, getCooldownRemaining } = state;

  async function castSkill(
    skillId: string,
    skipAdventureLog: boolean = false,
    consumedAmount?: number
  ): Promise<SkillUseResult> {
    const characterStore = useCharacterStore();
    const charData = characterStore.getCharacterData();
    // P11-106 说明（保留模板兜底，加可观测性）：兜底到 skillTemplates 允许
    // "未列入已学清单"的技能被施放。已核实其危害被两道闸门限制在窄区间：
    // ① skillTemplates 由 loadTemplatesForClass 按当前职业加载
    //    （getSkillTemplatesByClass），跨职业技能取不到；
    // ② 下方 P15-423 的 unlockLevel 门禁与 canUseSkill 同口径。
    // 残余风险仅为"同职业、已达等级但需天赋/其它途径解锁"的技能被直接调用
    //（技能栏只渲染已装备技能，正常 UI 路径不会命中兜底）。
    // 去掉兜底会同时打断依赖它的调用面，故改为兜底命中时发 DEV 警告，
    // 便于后续出现越权施放时第一时间定位到调用方。
    const learned = skills.value.find(s => s.id === skillId);
    const skill = learned || skillTemplates.value.get(skillId);

    if (!skill) {
      return { success: false, skillId, type: 'physical_damage', message: '技能不存在' };
    }

    if (!learned && import.meta.env.DEV) {
      console.warn(
        `[SkillStore] castSkill(${skillId}) 未在已学技能中命中，已回退到职业模板。` +
        '请确认调用方是否应改用已学技能列表（技能栏/装备入口）。'
      );
    }

    if (!charData) {
      return { success: false, skillId, type: 'physical_damage', message: '未加载角色，无法施放技能' };
    }

    // T1-3：天赋冷却缩减/资源消耗减免聚合（冷却与消耗折减、解锁技能放行共用）
    const talentStore = useTalentStore();
    const { cooldownReduction, resourceCostReduction, unlockedSkills } = talentStore.effectSummary;

    // P15-423 修复：补 unlockLevel 门禁，判断口径与 canUseSkill 完全一致。
    // 原实现只在 UI 侧 canUseSkill 校验解锁等级，直接调用 castSkill 的程序路径
    // （战斗层 / 控制台命令 / 脚本）可越级施放尚未解锁的技能。
    // T1-3：active_unlock 天赋解锁的技能绕过等级门禁（天赋解锁即视为可施放）。
    // P21-042：门禁表达式换成 `service.isSkillUnlocked` 单源判据（行为不变），
    // 展示与装备侧改由同判据驱动，四侧不再分叉。
    if (!isSkillUnlocked(skill, { level: characterStore.level, talentUnlockedIds: unlockedSkills })) {
      return {
        success: false, skillId, type: skill.type,
        message: `角色等级不足，需要 ${skill.unlockLevel} 级才能施放`
      };
    }

    // P9-023 修复：构造完整 CanCastSkillOptions，传入冷却状态
    // 沉默校验由 combat store 的 playerAction 在调用 castSkill 前完成（defense-in-depth），
    // 此处传入 currentCooldown 使 canCastSkill 校验冷却，避免直接调用时跳过
    // P15-411 修复：接入注入的资源判定，使 resourceCost / scalingResource 校验在生产路径生效
    const castCheck = canCastSkill(skill, {
      currentMana: charData.mana,
      currentCooldown: getCooldownRemaining(skillId),
      hasEnoughResource: resourceChecker ?? undefined,
      mpCostReduction: resourceCostReduction,
    });
    if (!castCheck.canCast) {
      return { success: false, skillId, type: skill.type, message: castCheck.reason };
    }

    if (isOnCooldown(skillId)) {
      return {
        success: false, skillId, type: skill.type,
        message: `技能冷却中（剩余 ${getCooldownRemaining(skillId)} 回合）`
      };
    }

    // T1-3：资源消耗减免折减 MP 消耗（与 canCastSkill 校验同口径，ceil 保证不为负溢利）
    const mpCost = Math.ceil((skill.mpCost ?? 0) * (1 - resourceCostReduction));
    if (mpCost > 0) {
      await characterStore.changeMp(-mpCost);
    }

    // P20-035①：传入施法者当前等级，让 tier 按等级取（原按 unlockLevel 冻结在解锁当回合）
    const damageValue = calculateSkillDamage(skill, characterStore.effectiveStats, consumedAmount, characterStore.level);

    let damage: number | undefined;
    let heal: number | undefined;
    let appliedEffects: AppliedEffectInfo[] | undefined;

    switch (skill.type) {
      case 'physical_damage':
      case 'magic_damage': {
        const enhanceValue = talentStore.effectSummary.skillEnhancements
          .filter(e => e.skillId === skill.id)
          .reduce((sum, e) => sum + e.value, 0);
        damage = enhanceValue > 0
          ? Math.floor(damageValue * (1 + enhanceValue))
          : damageValue;
        break;
      }
      case 'health_restore': {
        const healingMultiplier = talentStore.effectSummary.healingMultiplier;
        heal = healingMultiplier > 0
          ? Math.floor(damageValue * (1 + healingMultiplier))
          : damageValue;
        break;
      }
      case 'mana_restore':
        await characterStore.changeMp(damageValue);
        // P9-078 修复：mana_restore 仍需设置 heal 字段以进入 usePlayerSkill 的 heal 分支并结束回合，
        // 但通过 type='mana_restore' 标记使 pipeline 跳过 receiveHeal（P8-007 已实现 isManaRestore 守卫）。
        // 此处保持 heal=damageValue 供 pipeline 显示 MP+ 蓝字，不会触发回血。
        heal = damageValue;
        break;
      case 'buff':
      case 'debuff':
        if (skill.buffs && skill.buffs.length > 0) {
          appliedEffects = skill.buffs.map(be => ({
            type: be.type,
            // P17-010：增益效果随技能等级缩放（控制类在 calculateBuffValue 内排除）
            value: calculateBuffValue(be, characterStore.effectiveStats, skill.rank ?? 1),
            turns: be.turns
          }));
        }
        break;
    }

    eventBus.emit(GameEvents.SKILL_CAST, { skill, success: true });

    if (!skipAdventureLog) {
      useLogStore().addLogEntry({
        id: generateLogId(), timestamp: Date.now(), type: 'skill',
        message: `施放了技能：${skill.name}`, icon: 'game-icons:lightning-storm'
      });
    }

    // P15-400 修复：cooldown=N 语义为"施法后完整封锁 N 个自身回合"。
    // tickCooldowns 在玩家自身回合开始时（endPlayerTurn → advanceToNextUnit 到 player）递减，
    // 施法当回合的回合结束也会先递减一次，故写入 N+1 才能实际封锁 N 个完整自身回合。
    // 敌人侧（enemy recordCooldown）采用同一 +1 补偿，两侧冷却语义一致。
    // P20-035②：冷却回合数改走 getSkillCooldown —— 配置 cooldown 为 0 的生命恢复技能
    // 补内置冷却，避免"每回合奶一次"把治疗当成无代价的回合替代（详见该函数注释）。
    const cooldownTurns = getSkillCooldown(skill);
    if (cooldownTurns > 0) {
      // T1-3：天赋冷却缩减折减封锁回合数（四舍五入取整，至少保留 1 个完整封锁回合）
      const reducedCooldown = Math.max(1, Math.round(cooldownTurns * (1 - cooldownReduction)));
      cooldowns.value[skillId] = reducedCooldown + 1;
    }

    return { success: true, skillId, type: skill.type, damage, heal, appliedEffects, message: `使用了 ${skill.name}` };
  }

  function canUseSkill(skillId: string): boolean {
    const skill = state.getSkill(skillId);
    if (!skill) return false;

    const characterStore = useCharacterStore();
    // T1-3：active_unlock 天赋解锁的技能绕过等级门禁（与 castSkill 同口径）
    // P21-042：同走 isSkillUnlocked 单源判据
    const { resourceCostReduction, unlockedSkills } = useTalentStore().effectSummary;
    if (!isSkillUnlocked(skill, { level: characterStore.level, talentUnlockedIds: unlockedSkills })) return false;

    const charData = characterStore.getCharacterData();
    if (!charData) return false;
    // P10-024 修复：传入冷却状态，与 castSkill 中的校验保持一致
    // P15-411 修复：同步传入资源判定，避免 UI 可用性与实际可施放状态不一致
    // T1-3：同步资源消耗减免，避免 UI 可用性与实际消耗口径不一致
    if (!canCastSkill(skill, {
      currentMana: charData.mana,
      currentCooldown: getCooldownRemaining(skillId),
      hasEnoughResource: resourceChecker ?? undefined,
      mpCostReduction: resourceCostReduction,
    }).canCast) return false;

    return !isOnCooldown(skillId);
  }

  return { castSkill, canUseSkill };
}
