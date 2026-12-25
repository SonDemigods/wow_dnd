/**
 * @fileoverview 宠物行动 Composable（P3-156 修复）
 * @description 战斗循环与宠物 Store 的唯一桥接点。
 *              负责宠物回合行动（AI 选择技能 → 计算伤害 → 选取目标 → 造成伤害 → 写日志）、
 *              宠物受伤、回合推进、召唤资源消耗闭环与解散。
 *
 * 设计原则：
 * 1. 参照 useEnemyAction 的依赖注入签名（state/log/ctx），不直接 import 战斗 Store
 * 2. 持有 usePetStore 引用，作为战斗与宠物 Store 的唯一桥接点
 * 3. 宠物伤害走 processDamagePipeline，受敌人 debuff（易伤/护盾）影响，但不享受玩家 buff
 * 4. 敌人攻击宠物由 useEnemyAction 的目标选择机制处理（P0-3 嘲讽 + 概率转火）
 * @module combat/composables
 */
import type { CombatLog } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import type { ICombatContext } from '../combatContext';
import { rollDodge, rollCritical } from '../service';
import { TALENT_PET_DAMAGE_MULTIPLIER_MAX } from '@/config/combat';
// P19-013：暴击倍率改走 critCalc 共享通道（暴伤词条 + 上限钳制全库唯一算式）
import { resolveCritMultiplier } from './helpers/critCalc';
import { eventBus, GameEvents } from '../../bus';
import {
  processDamagePipeline,
  createEmptyContainer,
  applyEffect,
  removeEffectFromContainer,
  generateEffectId,
  type EffectContext,
  type EffectContainer,
  type StatModifierEntry,
  type DamageType,
  // P19-015：驱散分类与 UI 展示共用 effects 层的单一分类来源
  isBuffEffectType,
} from '../effects';
// P9-068 修复：移除直接 import usePetStore，改为通过参数注入 petStore 引用（参照 useEnemyAction 的 DI 风格）
import {
  calculatePetSkillDamage,
  getPetDefinition,
  getPetDamageType,
  calculatePetCritChance,
  calculatePetOwnerAttackBonus,
  PET_AI_TARGET_PRIORITY,
  // P21-007：范围技能每目标分摊系数（与玩家 / 敌方 AOE 同口径）
  PET_SUMMON_CONFIG,
  type PetSkill,
} from '../pets';
import type { usePetStore } from '../pets';
import type { PetInstance, PetType } from '../pets';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useBossMechanics } from './useBossMechanics';

/** 召唤资源消耗结果（供 UI 层展示提示） */
export interface PetSummonResult {
  success: boolean;
  message: string;
}

export function usePetAction(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 enemy.getEnemyById；写 enemy.takeDamage）
  ctx: ICombatContext,
  // P3-182：注入 Boss 机制层，使宠物攻击接入 Boss 防御/反击机制
  boss: ReturnType<typeof useBossMechanics>,
  // P9-068 修复：注入 petStore 引用（替代直接 import usePetStore），便于测试 mock 与依赖收口
  petStore: ReturnType<typeof usePetStore>,
  // P19-013：主人侧 stat_modifier 取值函数（被动 + 套装），让宠物暴击吃到暴伤词条。
  // 装配层的 setBonusHooks 晚于 pet 创建，故以惰性取值函数注入，仅在宠物实际造成伤害时读取；
  // 天赋修正由本层直接从 ctx.talent.statModifiers 取（与 usePlayerAction 同口径）。
  ownerStatModifiers?: (targetId?: string) => ReadonlyArray<StatModifierEntry>,
) {
  const { addCombatLog, createEnemyEffectContext, createPlayerEffectContext } = log;
  const { attackableEnemies, currentTarget, enemyEffects, playerEffects, effectRegistry } = state;

  // ============================================================
  // 内部辅助
  // ============================================================

  /**
   * 构建宠物效果上下文
   *
   * P0-1：宠物为独立战斗单位，ownerType 使用 'pet'（原借用 'player'）。
   * baseStats 用宠物属性填充，供 pipeline 的 stat_modifier 与效果计算使用。
   */
  function createPetEffectContext(pet: PetInstance): EffectContext {
    return {
      ownerId: pet.instanceId,
      ownerType: 'pet',
      baseStats: {
        physicalAttack: pet.damage,
        physicalDefense: pet.defense,
        // 宠物无魔攻/魔防区分，统一用 damage/defense
        magicAttack: pet.damage,
        magicDefense: pet.defense,
        speed: pet.speed,
      },
      currentHp: pet.hp,
      maxHp: pet.maxHp,
    };
  }

  /**
   * 选择宠物攻击目标（P0-4：接通 PET_AI_TARGET_PRIORITY）
   *
   * 按宠物 aiBehavior 对应的目标策略选择：
   * - `aggressive`（lowest_hp）：生命最低的敌人（斩杀）
   * - `defensive`（attacking_master）：最近攻击主人的敌人（护卫）
   * - `caster`（highest_hp）：生命最高的敌人（集火威胁最大者）
   * - `controller`/`support`（caster_enemy）：敌方施法者（压制）
   *
   * 策略无匹配目标时回退玩家当前目标，再回退第一个存活敌人。
   */
  function selectPetTarget(): EnemyInstance | null {
    const alive = attackableEnemies.value;
    if (alive.length === 0) return null;

    // P3-1：指令目标优先（目标存活期间持续集火）
    const commanded = petStore.commandTarget
      ? alive.find(e => e.id === petStore.commandTarget)
      : undefined;
    if (commanded) return commanded;

    // P3-1：防御姿态强制护卫策略（优先攻击最近攻击主人的敌人），其余按 aiBehavior 策略
    const behavior = petStore.activePet?.aiBehavior;
    const priority = petStore.stance === 'defensive'
      ? 'attacking_master'
      : behavior ? PET_AI_TARGET_PRIORITY[behavior] : 'lowest_hp';

    switch (priority) {
      case 'lowest_hp':
        return alive.reduce((min, e) => (e.hp < min.hp ? e : min));
      case 'highest_hp':
        return alive.reduce((max, e) => (e.hp > max.hp ? e : max));
      case 'attacking_master': {
        // 倒序扫描战斗日志，找最近对玩家造成伤害的存活敌人
        const logs = state.combatLogs.value;
        for (let i = logs.length - 1; i >= 0; i--) {
          const entry = logs[i];
          if (entry.actorType === 'enemy' && entry.targetType === 'player' && (entry.damage ?? 0) > 0) {
            const found = alive.find(e => e.id === entry.actorId);
            if (found) return found;
          }
        }
        break;
      }
      case 'caster_enemy': {
        const caster = alive.find(e => e.attackType === 'magical');
        if (caster) return caster;
        break;
      }
    }

    // 策略无匹配目标：回退玩家当前目标 → 第一个存活敌人
    const playerTarget = currentTarget.value;
    if (playerTarget && playerTarget.hp > 0) return playerTarget;
    return alive[0];
  }

  /**
   * 应用宠物技能的附带效果与驱散（P0-2）
   *
   * 效果按 target 分流：
   * - `enemy` → 敌人效果容器（enemyEffects[target.id]）
   * - `self`  → 宠物自身效果容器（pet.effects）
   * - `owner` → 主人效果容器（playerEffects）
   *
   * P21-007：`targets` 为本次命中的目标集合（范围技能为全体存活敌人，单体技能为单元素），
   * `target:'enemy'` 的附带效果逐个目标施加，`self` / `owner` 效果仍只施加一次。
   *
   * 驱散（dispel）：按 kind 分类移除目标容器中的增益/减益效果。
   * 范围技能不改变驱散语义——全库无「驱散全体」的宠物技能条目，驱散仍聚焦首个命中目标。
   */
  function applyPetSkillEffects(skill: PetSkill, pet: PetInstance, targets: readonly EnemyInstance[]): void {
    const primaryTarget = targets[0] ?? null;
    // 驱散先行（吞噬魔法等：先驱散再结算附带效果）
    if (skill.dispel) {
      const { target: dispelTarget, count, kind } = skill.dispel;
      const container: EffectContainer | null = dispelTarget === 'enemy'
        ? (primaryTarget ? (enemyEffects.value[primaryTarget.id] ??= createEmptyContainer()) : null)
        : pet.effects;
      if (container) {
        const isBuffKind = kind === 'buff';
        let removed = 0;
        for (const effect of [...container.effects]) {
          if (removed >= count) break;
          const isBuff = isBuffEffectType(effect.type);
          if (isBuff === isBuffKind) {
            removeEffectFromContainer(container, effect.type, effectRegistry, createPetEffectContext(pet));
            removed++;
          }
        }
        if (removed > 0) {
          const targetName = dispelTarget === 'enemy' ? (primaryTarget?.name ?? '敌人') : pet.name;
          addPetLog({
            eventType: 'combat_skill_cast',
            skillId: skill.id,
            skillName: skill.name,
            isCrit: false,
            isDodge: false,
            message: `${pet.name} 的 ${skill.name} 驱散了 ${targetName} 的 ${removed} 个${kind === 'buff' ? '增益' : '减益'}效果`,
          }, pet);
        }
      }
    }

    // 施加附带效果（enemy 类逐目标施加，self / owner 类与目标无关、只施加一次）
    for (const fx of skill.effects ?? []) {
      const receivers: (EnemyInstance | null)[] = fx.target === 'enemy'
        ? [...targets]
        : [primaryTarget];
      for (const receiver of receivers) {
        let container: EffectContainer | null = null;
        if (fx.target === 'enemy') {
          if (!receiver) continue;
          container = enemyEffects.value[receiver.id] ??= createEmptyContainer();
        } else if (fx.target === 'self') {
          container = pet.effects;
        } else {
          container = playerEffects.value;
        }
        if (!container) continue;

        applyEffect(effectRegistry, container, {
          id: generateEffectId(),
          type: fx.type,
          remainingTurns: fx.turns,
          value: fx.value,
          source: 'skill',
          sourceName: skill.name,
        }, fx.target === 'enemy' && receiver
          ? createEnemyEffectContext(receiver)
          : fx.target === 'self'
            ? createPetEffectContext(pet)
            : createPlayerEffectContext());
      }
    }
  }

  /**
   * 输出宠物行动日志（统一 actorType='pet'，便于 UI 区分颜色）
   */
  function addPetLog(partial: Omit<CombatLog, 'combatId' | 'battleLogId' | 'timestamp' | 'turn' | 'actorType' | 'actorId' | 'actorName'>, pet: PetInstance): void {
    addCombatLog({
      actorType: 'pet',
      actorId: pet.instanceId,
      actorName: pet.name,
      ...partial,
    });
  }

  // ============================================================
  // 宠物回合行动
  // ============================================================

  /**
   * 宠物执行一回合行动
   *
   * 流程：
   * 1. 校验宠物存活与目标存在
   * 2. 调用 petStore.petTakeAction() 获取 AI 选择的技能（自动设置冷却）
   * 3. 检查敌人闪避
   * 4. 走伤害管线计算最终伤害（受敌人 debuff/护盾影响）
   * 5. 应用伤害、写日志
   *
   * 注意：本方法不检查战斗结束（由 singlePetTurn 在调用后检查 aliveEnemies）
   */
  function petTakeTurn(): void {
    if (!petStore.hasActivePet) return;
    const pet = petStore.activePet;
    if (!pet) return;

    // P3-1：被动姿态且无任何指令时不主动行动（原地待命）
    if (petStore.stance === 'passive' && !petStore.commandTarget && !petStore.commandSkill) {
      addPetLog({
        eventType: 'combat_event',
        isCrit: false,
        isDodge: false,
        message: `${pet.name} 处于被动姿态，原地待命`,
      }, pet);
      return;
    }

    const primaryTarget = selectPetTarget();
    // P20-001 修复：门禁补 target.hp > 0（selectPetTarget 已在存活集合内选取，此处为玩家四条
    // 行动入口统一口径的兜底），目标已死亡时不发起攻击、不消耗宠物回合
    if (!primaryTarget || primaryTarget.hp <= 0) {
      addPetLog({
        eventType: 'combat_event',
        isCrit: false,
        isDodge: false,
        message: `${pet.name} 找不到攻击目标`,
      }, pet);
      return;
    }

    // 获取 AI 选择的技能（内部已设置冷却）
    const skill = petStore.petTakeAction();
    // P14-007 修复：skill 为 null 时记录日志，提供反馈
    if (!skill) {
      addPetLog({
        eventType: 'combat_event',
        isCrit: false,
        isDodge: false,
        message: `${pet.name} 无可用技能，跳过回合`,
      }, pet);
      return;
    }

    // P21-007 修复：范围技能（`aoe: true`，描述写「对所有敌人 / 全体敌人」的条目）命中全体
    // 存活敌人。原实现全程单目标——selectPetTarget 选一只 → 一次管线 → 一次 takeDamage，
    // 而图鉴与召唤窗按范围收益定价（火焰之雨 1.5×、原始凶暴 1.3×、恐惧咆哮降低全体属性），
    // 玩家按 AOE 选宠 / 选目标全部落空。单体技能仍取 selectPetTarget 的策略目标（含指令集火）。
    const targets = skill.aoe ? [...attackableEnemies.value] : [primaryTarget];

    // 检查敌人闪避（dodgeChance 是百分比，如 3 表示 3%）
    // P0-2：仅面向敌方的技能（伤害/敌方效果/驱散敌方）参与闪避判定，
    // 纯自身/主人增益不受敌人闪避影响
    const targetsEnemy = skill.damageMultiplier > 0
      || (skill.effects ?? []).some(fx => fx.target === 'enemy')
      || skill.dispel?.target === 'enemy';
    // P21-007：范围技能逐目标判定闪避，被闪避的目标单独落空（不影响其余目标）
    const hitTargets: EnemyInstance[] = [];
    for (const hit of targets) {
      if (targetsEnemy && rollDodge((hit.dodgeChance || 0) / 100)) {
        addPetLog({
          eventType: 'combat_miss',
          targetType: 'enemy',
          targetId: hit.id,
          targetName: hit.name,
          skillId: skill.id,
          skillName: skill.name,
          isCrit: false,
          isDodge: true,
          message: `${pet.name} 的 ${skill.name} 被 ${hit.name} 闪避了！`,
        }, pet);
        continue;
      }
      hitTargets.push(hit);
    }
    if (hitTargets.length === 0) return;

    // P0-2：施加技能附带效果与驱散（原"仅写日志"分支，现实际生效）
    applyPetSkillEffects(skill, pet, hitTargets);

    // 仅 damageMultiplier > 0 的技能造成伤害（attack 类技能）
    if (skill.damageMultiplier <= 0) {
      addPetLog({
        eventType: 'combat_skill_cast',
        skillId: skill.id,
        skillName: skill.name,
        isCrit: false,
        isDodge: false,
        message: `${pet.name} 使用了 ${skill.name}`,
      }, pet);
      return;
    }

    // P1-1：计算基础伤害（宠物伤害 = (pet.damage + 主人攻强继承) × skill.damageMultiplier）
    // 猎人宠物继承主人物理攻击/敏捷向加成，术士宠物继承主人魔法攻击/智力向加成
    const attackBonus = calculatePetOwnerAttackBonus(pet.owner, ctx.character.attributes);
    const singleTargetDamage = calculatePetSkillDamage(pet, skill, attackBonus);
    // P21-007：范围技能按「多目标换低单价」分摊每目标伤害，与玩家侧 PLAYER_AOE_DAMAGE_PENALTY、
    // 敌方侧 ENEMY_AOE_DAMAGE_MULTIPLIER 同口径（0.8）——否则把单体技能改成真范围命中，
    // 等于给末日守卫 / 魔暴龙凭空加上「敌人数 × 倍率」的增益，AOE 定价也就失去了意义。
    const baseDamage = skill.aoe
      ? Math.round(singleTargetDamage * PET_SUMMON_CONFIG.aoeDamageMultiplier)
      : singleTargetDamage;

    // P1-1：伤害类型按主人职业分流（猎人 physical / 术士 magical），替换原硬编码 'physical'
    const damageType = getPetDamageType(pet.owner);

    // P1-1：宠物分支天赋（hunter_beast/warlock_demon）伤害倍率 + P12-006 形态 damageMultiplier
    // 职业强关联：仅宠物专属分支的 damage_multiplier 对宠物生效，全局聚合只强化主人自身
    // P17-008：宠物天赋倍率钳制上限，与玩家侧 talentDamageMultiplier 同口径防乘区膨胀
    const petTalentDmgMult = Math.min(ctx.talent.petDamageMultiplier ?? 0, TALENT_PET_DAMAGE_MULTIPLIER_MAX);
    const formDmgMult = ctx.form.damageMultiplier;
    const combinedMult = (petTalentDmgMult > 0 ? 1 + petTalentDmgMult : 1) * formDmgMult;

    // P1-1：宠物暴击率随主人职业主属性缩放（猎人敏捷 / 术士智力）
    // P21-007：暴击率与目标无关只算一次，暴击判定本身逐目标独立掷骰（与玩家 AOE 同口径）
    const critChance = calculatePetCritChance(pet.owner, ctx.character.effectiveStats);

    // P21-007：逐目标结算。单体技能 hitTargets 只有一个元素，结算链与修复前完全一致
    for (const target of hitTargets) {
      strikePetTarget(pet, skill, target, baseDamage, damageType, combinedMult, critChance);
      // Boss 反击（反弹/反击）可能击杀宠物：范围技能不能让已阵亡的宠物继续输出
      if (!petStore.hasActivePet) break;
    }
  }

  /**
   * 宠物对单个目标结算一次技能伤害（P21-007：从 petTakeTurn 抽出，供范围技能逐目标复用）
   *
   * 结算链与抽出前完全一致：伤害管线（攻防修正 / 站位衰减）→ 天赋与形态倍率 → 暴击
   * → Boss 防御机制 → takeDamage → Boss 反击 → 特效事件与战斗日志。
   *
   * @param baseDamage - 已含范围分摊的每目标「管线前」基数
   * @param combinedMult - 宠物天赋倍率 × 形态 damageMultiplier（与目标无关，调用侧算一次）
   * @param critChance - 宠物暴击率（百分比，随主人职业主属性缩放）
   */
  function strikePetTarget(
    pet: PetInstance,
    skill: PetSkill,
    target: EnemyInstance,
    baseDamage: number,
    damageType: DamageType,
    combinedMult: number,
    critChance: number,
  ): void {
    // 走伤害管线：攻击方容器为宠物自身效果容器（P0-1），受敌人 debuff（易伤/防御降低）和护盾影响
    const pipeResult = processDamagePipeline(
      effectRegistry,
      pet.effects, // P0-1：宠物自身效果容器（attack_up 等攻击方修正生效）
      enemyEffects.value[target.id] || createEmptyContainer(),
      createPetEffectContext(pet),
      createEnemyEffectContext(target),
      damageType,
      baseDamage,
      undefined,
      undefined,
      // P21-004：站位衰减作为防御方「护盾前」修正进管线，与护盾结算同区
      { positionMultiplier: state.getPositionDamageMultiplier(target.id, damageType) },
    );

    // P19-013 修复：① 倍率不再硬取 CRIT_DAMAGE_MULTIPLIER，改走 critCalc.resolveCritMultiplier，
    // 与玩家侧同一算式（吃 crit_damage_multiplier 词条 + 4 倍上限钳制）；
    // ② 取整口径对齐玩家的「先合区取整 → 乘暴击 → 再取整」，
    // 原单次 floor 使宠物伤害整体略高 0~1 点。
    const isCrit = rollCritical(critChance / 100);
    // C3 / DD §5.3：主人被动 + 套装（ownerStatModifiers 注入）→ 天赋 → 附魔，
    // 附魔词条固定在末尾，与面板拼平顺序的末位一致
    const critStatModifiers: ReadonlyArray<StatModifierEntry> = [
      ...(ownerStatModifiers?.(target.id) ?? []),
      ...(ctx.talent.statModifiers ?? []),
      ...(ctx.equipment?.enchantModifiers ?? []),
    ];
    const critMultiplier = resolveCritMultiplier(isCrit, critStatModifiers);
    const preCritDamage = Math.floor(pipeResult.finalDamage * combinedMult);
    const finalDamage = Math.floor(preCritDamage * critMultiplier);

    if (finalDamage > 0) {
      // P17-022 站位衰减已由 P21-004 迁入管线阶段 2.5，此处不再重复衰减
      // P3-182：接入 Boss 防御机制（无敌/护盾）
      const { damage: actualPetDamage } = boss.applyBossDefenseMechanics(target, finalDamage);
      if (actualPetDamage > 0) {
        const petKill = ctx.enemy.takeDamage(target.id, actualPetDamage);
        // P9-003 修复：宠物击杀 Boss 时检查复活机制
        if (petKill) {
          boss.checkBossRevive(target);
        }
      }
      // P3-182：接入 Boss 反击机制（反弹/反击）
      // P9-010 修复：宠物攻击时反击伤害施加给宠物而非玩家
      boss.applyBossCounterMechanics(target, actualPetDamage, (amount) => petTakeDamage(amount), pet.name);

      // P20-021 修复：宠物命中统一发 COMBAT_DEAL_DAMAGE（补 enemyId + isCrit），
      // 特效层按 actorType === 'pet' 把震动/飘字/粒子定位到该敌人卡。
      // 原口径只有暴击才发 COMBAT_CRITICAL_HIT，且载荷缺 enemyId → onCritHit 遇
      // `shakeTarget === 'enemy' && !enemyId` 只闪屏即 return，宠物整条输出链零视觉反馈，
      // 敌人血条"自己下降"，玩家无从判断伤害来自谁。与 P17-025/P18-025 为玩家普攻
      // 建立的飘字口径拉平。
      // 完全被无敌/护盾吸收（actualPetDamage = 0）时不发，避免飘「-0」（与 P20-022 同口径）。
      if (actualPetDamage > 0) {
        eventBus.emit(GameEvents.COMBAT_DEAL_DAMAGE, {
          amount: actualPetDamage,
          damageType: damageType === 'magical' ? 'magic' : 'physical',
          targetName: target.name || '敌人',
          actorType: 'pet',
          enemyId: target.id,
          isCrit,
        });
      }

      // P1-1：宠物暴击广播暴击事件（与玩家/敌人侧同一事件），驱动 UI 暴击特效与音效
      if (isCrit && actualPetDamage > 0) {
        eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
          amount: actualPetDamage,
          damageType: damageType === 'magical' ? 'magic' : 'physical',
          targetName: target.name || '敌人',
          actorType: 'pet',
        });
      }

      addPetLog({
        eventType: 'combat_damage',
        targetType: 'enemy',
        targetId: target.id,
        targetName: target.name,
        skillId: skill.id,
        skillName: skill.name,
        // P3-178：日志 damage 统一为防御后实际伤害
        damage: actualPetDamage,
        // P1-1：暴击标记随日志上报（原硬编码 isCrit: false），文案与玩家/敌人侧一致标注"暴击！"
        isCrit,
        isDodge: false,
        // P20-024：归零时改「未造成伤害」（同 usePlayerAction 口径），不再写「造成 0 点伤害！」
        message: actualPetDamage <= 0
          ? `${pet.name} 的 ${skill.name} 对 ${target.name} 未造成伤害！`
          : `${pet.name} 使用 ${skill.name} 对 ${target.name} 造成 ${actualPetDamage} 点伤害！${isCrit ? ' 暴击！' : ''}`,
      }, pet);
    } else {
      // 伤害被完全吸收（护盾）
      addPetLog({
        eventType: 'combat_skill_cast',
        targetType: 'enemy',
        targetId: target.id,
        targetName: target.name,
        skillId: skill.id,
        skillName: skill.name,
        damage: 0,
        isCrit: false,
        isDodge: false,
        message: `${pet.name} 的 ${skill.name} 被 ${target.name} 的护盾完全吸收！`,
      }, pet);
    }
  }

  /**
   * 宠物受到伤害（包装 petStore.takeDamage，供敌人攻击/嘲讽机制调用）
   * @param damage - 原始伤害值（已扣除防御）
   */
  function petTakeDamage(damage: number): void {
    petStore.takeDamage(damage);
  }

  /**
   * 推进宠物回合状态（效果、冷却、持续时间、死亡清理）
   *
   * 在每轮开始时调用（与 tickAllEffects 同时机），推进宠物效果（P0-1）、
   * 技能冷却和持续时间。
   */
  function petTickTurn(): void {
    // P0-1：推进宠物自身效果（DOT 伤害/回复作用于宠物，过期清理）
    const pet = petStore.activePet;
    if (pet && pet.effects.effects.length > 0) {
      const tickResult = effectRegistry.tickAll(pet.effects, createPetEffectContext(pet));
      if (tickResult.dotDamage > 0) {
        petStore.takeDamage(tickResult.dotDamage);
      }
      if (tickResult.regenAmount > 0) {
        petStore.heal(tickResult.regenAmount);
      }
    }
    petStore.tickTurn();
  }

  // ============================================================
  // 召唤与解散（资源消耗闭环）
  // ============================================================

  /**
   * 召唤宠物（消耗灵魂碎片或集中值）
   *
   * 流程：
   * 1. 获取宠物定义，确定资源类型（soul_shard / focus）
   * 2. 查找对应的资源系统实例
   * 3. 校验资源是否足够（canSummon，用消耗前的数量校验）
   * 4. 调用 petStore.summon 创建实例（内部用消耗前数量二次校验，不消耗资源）
   * 5. 召唤成功后消耗资源
   *
   * 顺序说明：必须先 summon 再 consume。因为 petStore.summon 内部 canSummonPet
   * 会校验传入的 resourceAmount >= cost，若先 consume 则传入的是扣减后的值，可能 < cost 导致误判。
   *
   * 注意：本方法不重建先攻顺序，调用方（combatStore.summonPet）负责调用
   * initiative.buildInitiativeOrder() 让宠物加入先攻。
   *
   * @param petType - 目标宠物（术士或猎人）
   */
  function summon(petType: PetType): PetSummonResult {
    const petDef = getPetDefinition(petType);
    const resourceSys = state.resourceSystems.value.find(sys => sys.type === petDef.resourceType);

    if (!resourceSys) {
      const resourceName = petDef.resourceType === 'soul_shard' ? '灵魂碎片系统' : '集中值系统';
      return { success: false, message: `${resourceName}未初始化` };
    }

    // R-1：消耗统一为 cost 单字段（原 soulShardCost/focusCost 双字段分支与
    // P15-091 运行时一致性校验随接口合并一并移除）
    const cost = petDef.cost;

    const currentAmount = resourceSys.currentValue;

    // 校验可召唤性（解锁、资源、已有激活）
    const check = petStore.canSummon(petType, currentAmount);
    if (!check.canSummon) {
      return { success: false, message: check.reason };
    }

    // 先召唤（petStore.summon 内部用 currentAmount 校验，不消耗资源）
    const ok = petStore.summon(petType, currentAmount);
    if (!ok) {
      return { success: false, message: '召唤失败' };
    }

    // 召唤成功后消耗资源
    resourceSys.consume(cost);

    return { success: true, message: `召唤了 ${petDef.name}` };
  }

  /**
   * 解散当前宠物
   */
  function dismiss(): PetSummonResult {
    if (!petStore.activePet) {
      return { success: false, message: '当前没有激活的召唤物' };
    }
    petStore.dismiss();
    return { success: true, message: '已解散召唤物' };
  }

  return {
    /** 暴露 petStore 引用，供 useInitiative 检查 hasActivePet / activePet.speed */
    petStore,
    petTakeTurn,
    petTakeDamage,
    petTickTurn,
    summon,
    dismiss,
    selectPetTarget,
    createPetEffectContext,
  };
}

