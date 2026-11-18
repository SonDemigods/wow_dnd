/**
 * @fileoverview 战斗视觉特效 Composable
 * @description
 *   从 CombatPopup.vue 抽离的全部战斗动画逻辑（QA-5 阶段四）。
 *
 *   职责：
 *   - 战斗动画状态（震动/闪避/浮动数字/屏幕闪白/VS 闪光/Boss 阶段转换）
 *   - 11 个 trigger* 触发函数（封装 anime.js 调用与 DOM 查询）
 *   - 5 种粒子配置常量（物理/法术/治疗/法力/暴击）
 *   - applyCombatDamageEffects：多目标/单体伤害视觉特效编排
 *   - 6 个事件处理函数：onCritHit / onEnemyDealDamage / onPetDealDamage / onDamageBlocked / onDodge / onBossPhase
 *
 *   设计原则：
 *   - composable 不持有 onMounted/onUnmounted，由组件统一注册
 *   - 依赖通过 options 注入：getCombatSpeed / setAnimTimer / isUnmounted
 *   - DOM 查询通过 data-* 属性精确定位（兼容多敌人场景）
 *   - 粒子容器固定为 .combat-container，确保粒子正确叠加
 *
 * @module combat/composables/useCombatAnimations
 */
import { ref, nextTick, type Ref } from 'vue';
import {
  animateShake,
  animateCritShake,
  animateDodgeBlink,
  animateFloating,
  animateScreenFlash,
  animateVsFlash,
  animateMagicPulse,
  animateHealGlow,
  animateManaGlow,
  animateCritBorderFlash,
  createParticleBurst,
  animatePhaseTransition,
} from '@/modules/animation';
import type { FloatingType, ParticleConfig, ParticleBurstController, AnimationHandle } from '@/modules/animation';

/**
 * 战斗视觉特效选项
 */
export interface UseCombatAnimationsOptions {
  /** 获取当前战斗速度（1 或 2），用于缩放动画时长 */
  getCombatSpeed: () => number;
  /** 注册动画定时器（由组件统一管理清理） */
  setAnimTimer: (fn: () => void, delay: number) => ReturnType<typeof setTimeout>;
  /** 组件是否已卸载（防止异步回调在卸载后修改状态） */
  isUnmounted: Ref<boolean>;
  /** 获取当前目标敌人 ID（用于 applyCombatDamageEffects 单体伤害定位） */
  getCurrentTargetId: () => string | undefined;
}

/**
 * 战斗视觉特效
 *
 * @param options - 注入依赖
 * @returns 动画状态、模板 refs、触发函数、事件处理、dispose 清理方法
 */
export function useCombatAnimations(options: UseCombatAnimationsOptions) {
  // ==================== 动画状态（按敌人 ID 索引） ====================
  const enemyShakes = ref<Record<string, boolean>>({});
  const enemyCritShakes = ref<Record<string, boolean>>({});
  const enemyDodgeBlinks = ref<Record<string, boolean>>({});
  const enemyFloatings = ref<Record<string, { text: string; type: FloatingType } | null>>({});

  // ==================== 全局动画状态 ====================
  const playerShake = ref(false);
  const playerCritShake = ref(false);
  const playerDodgeBlink = ref(false);
  const vsFlash = ref(false);
  const playerFloating = ref<{ text: string; type: FloatingType } | null>(null);
  const screenFlash = ref(false);
  const screenFlashType = ref<'crit' | 'dodge'>('crit');

  // ==================== Boss 阶段转换特效状态 ====================
  const showPhaseTransition = ref(false);
  const phaseTransitionEffect = ref('');
  const phaseTransitionName = ref('');

  // ==================== 模板 refs（供 anime.js 直接操作 DOM） ====================
  const screenFlashRef = ref<HTMLElement | null>(null);
  const phaseBackdropRef = ref<HTMLElement | null>(null);
  const phaseContentRef = ref<HTMLElement | null>(null);
  const vsDividerRef = ref<HTMLElement | null>(null);

  // ==================== 动画资源引用（供 dispose 卸载清理，P15-967 修复） ====================
  /**
   * 进行中的粒子爆发控制器集合。
   * createParticleBurst 返回的 cancel（P10-046）此前被丢弃，卸载时未完成动画的
   * 粒子 DOM 会泄漏。现由 dispose 统一 cancel，并在每次触发后按动画时长自动移除，避免无界增长。
   */
  const activeParticleBursts = new Set<ParticleBurstController>();
  /**
   * 最近一次 Boss 阶段转换动画句柄（P15-967：animatePhaseTransition 现已返回 cancel 句柄）。
   * 阶段转换互斥，单槽即可；dispose 时 cancel 暂停时间线。
   */
  let activePhaseHandle: AnimationHandle | null = null;

  // ==================== 粒子配置常量 ====================
  /** 物理伤害粒子配置 */
  const PHYSICAL_PARTICLES: ParticleConfig = {
    count: 7,
    colors: ['#ff6b6b', '#ff4444', '#ff8c00', '#ff9999'],
    shape: 'slash',
    radius: 40,
    sizeRange: [3, 6],
    duration: 800,
  };

  /** 法术伤害粒子配置 */
  const MAGIC_PARTICLES: ParticleConfig = {
    count: 11,
    colors: ['#a855f7', '#c084fc', '#9333ea', '#d8b4fe'],
    shape: 'circle',
    radius: 50,
    sizeRange: [4, 8],
    duration: 900,
  };

  /** 生命恢复粒子配置 */
  const HEAL_PARTICLES: ParticleConfig = {
    count: 9,
    colors: ['#4CAF50', '#81c784', '#a5d6a7', '#66bb6a'],
    shape: 'spark',
    radius: 35,
    sizeRange: [4, 7],
    duration: 1000,
  };

  /** 法力恢复粒子配置 */
  const MANA_PARTICLES: ParticleConfig = {
    count: 9,
    colors: ['#6e9bff', '#93acff', '#4d7cff', '#b3c8ff'],
    shape: 'star',
    radius: 35,
    sizeRange: [4, 7],
    duration: 1000,
  };

  /** 暴击粒子配置 */
  const CRIT_PARTICLES: ParticleConfig = {
    count: 16,
    colors: ['#ffd700', '#ffec8b', '#ffa500', '#ffe4b5', '#ffb90f'],
    shape: 'slash',
    radius: 60,
    sizeRange: [4, 9],
    duration: 1000,
  };

  // ==================== 触发函数 ====================

  /** 浮动伤害/恢复数字 */
  function showFloating(target: 'enemy' | 'player', text: string, type: FloatingType, enemyId?: string): void {
    if (target === 'enemy' && enemyId) {
      enemyFloatings.value[enemyId] = { text, type };
      nextTick(() => {
        const el = document.querySelector(`[data-enemy-float="${enemyId}"]`) as HTMLElement;
        if (el) animateFloating(el, type, options.getCombatSpeed());
      });
      options.setAnimTimer(() => {
        if (enemyFloatings.value[enemyId]) enemyFloatings.value[enemyId] = null;
      }, 2200);
    } else {
      playerFloating.value = { text, type };
      nextTick(() => {
        const el = document.querySelector('.player-side .floating-damage') as HTMLElement;
        if (el) animateFloating(el, type, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { playerFloating.value = null; }, 2200);
    }
  }

  /** 普通攻击震动 */
  function triggerShake(target: 'enemy' | 'player', enemyId?: string): void {
    if (target === 'enemy' && enemyId) {
      enemyShakes.value[enemyId] = true;
      nextTick(() => {
        const el = document.querySelector(`[data-enemy-shake="${enemyId}"]`) as HTMLElement;
        if (el) animateShake(el, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { enemyShakes.value[enemyId] = false; }, 600);
    } else {
      playerShake.value = true;
      nextTick(() => {
        const el = document.querySelector('.player-side') as HTMLElement;
        if (el) animateShake(el, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { playerShake.value = false; }, 600);
    }
  }

  /** 暴击震动（更强、更持久） */
  function triggerCritShake(target: 'enemy' | 'player', enemyId?: string): void {
    if (target === 'enemy' && enemyId) {
      enemyCritShakes.value[enemyId] = true;
      nextTick(() => {
        const el = document.querySelector(`[data-enemy-shake="${enemyId}"]`) as HTMLElement;
        if (el) animateCritShake(el, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { enemyCritShakes.value[enemyId] = false; }, 900);
    } else {
      playerCritShake.value = true;
      nextTick(() => {
        const el = document.querySelector('.player-side') as HTMLElement;
        if (el) animateCritShake(el, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { playerCritShake.value = false; }, 900);
    }
  }

  /** 闪避闪烁 */
  function triggerDodgeBlink(target: 'enemy' | 'player', enemyId?: string): void {
    if (target === 'enemy' && enemyId) {
      enemyDodgeBlinks.value[enemyId] = true;
      nextTick(() => {
        const el = document.querySelector(`[data-enemy-shake="${enemyId}"]`) as HTMLElement;
        if (el) animateDodgeBlink(el, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { enemyDodgeBlinks.value[enemyId] = false; }, 800);
    } else {
      playerDodgeBlink.value = true;
      nextTick(() => {
        const el = document.querySelector('.player-side') as HTMLElement;
        if (el) animateDodgeBlink(el, options.getCombatSpeed());
      });
      options.setAnimTimer(() => { playerDodgeBlink.value = false; }, 800);
    }
  }

  /** 屏幕闪白特效 */
  function triggerScreenFlash(type: 'crit' | 'dodge'): void {
    screenFlashType.value = type;
    screenFlash.value = true;
    nextTick(() => {
      if (screenFlashRef.value) {
        animateScreenFlash(screenFlashRef.value, type, options.getCombatSpeed());
      }
    });
    options.setAnimTimer(() => { screenFlash.value = false; }, 600);
  }

  /** 法术伤害缩放脉冲 */
  function triggerMagicPulse(target: 'enemy' | 'player', enemyId?: string): void {
    nextTick(() => {
      const selector = target === 'enemy' && enemyId
        ? `[data-enemy-shake="${enemyId}"]`
        : '.player-side';
      const el = document.querySelector(selector) as HTMLElement;
      if (el) animateMagicPulse(el, options.getCombatSpeed());
    });
  }

  /** 生命恢复绿色光晕 */
  function triggerHealGlow(): void {
    nextTick(() => {
      const el = document.querySelector('.player-side') as HTMLElement;
      if (el) animateHealGlow(el, options.getCombatSpeed());
    });
  }

  /** 法力恢复蓝色光晕 */
  function triggerManaGlow(): void {
    nextTick(() => {
      const el = document.querySelector('.player-side') as HTMLElement;
      if (el) animateManaGlow(el, options.getCombatSpeed());
    });
  }

  /** 暴击金色边框爆闪 */
  function triggerCritBorderFlash(target: 'enemy' | 'player', enemyId?: string): void {
    nextTick(() => {
      const selector = target === 'enemy' && enemyId
        ? `[data-enemy-shake="${enemyId}"]`
        : '.player-side';
      const el = document.querySelector(selector) as HTMLElement;
      if (el) animateCritBorderFlash(el, options.getCombatSpeed());
    });
  }

  /** 粒子爆发 */
  function triggerParticles(target: 'enemy' | 'player', config: ParticleConfig, enemyId?: string): void {
    nextTick(() => {
      const selector = target === 'enemy' && enemyId
        ? `[data-enemy-shake="${enemyId}"]`
        : '.player-side';
      const element = document.querySelector(selector) as HTMLElement;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const container = document.querySelector('.combat-container') as HTMLElement;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      // P15-967 修复：接收 createParticleBurst 返回的控制器并纳入 dispose 卸载清理，
      // 避免组件卸载时未完成动画的粒子 DOM 泄漏（此前 cancel 被直接丢弃）。
      const controller = createParticleBurst(container, {
        left: rect.left - containerRect.left,
        top: rect.top - containerRect.top,
        width: rect.width,
        height: rect.height,
      }, config, options.getCombatSpeed());
      activeParticleBursts.add(controller);
      // 粒子动画播放完毕（粒子自身 onComplete 已移除 DOM）后从集合移除，防止集合无界增长。
      // 以缩放后的动画时长 + 余量作为清理时机。
      const ttl = Math.round(config.duration / Math.max(0.1, options.getCombatSpeed())) + 100;
      options.setAnimTimer(() => { activeParticleBursts.delete(controller); }, ttl);
    });
  }

  /** VS 分隔线闪光（doAction / doSkill 共用） */
  function triggerVsFlash(): void {
    vsFlash.value = true;
    nextTick(() => {
      if (vsDividerRef.value) animateVsFlash(vsDividerRef.value, options.getCombatSpeed());
    });
    options.setAnimTimer(() => { vsFlash.value = false; }, 450);
  }

  /**
   * 应用战斗伤害视觉特效（多目标 / 单体），doAction / doSkill 共用
   *
   * @param result - 玩家动作结果（aoeHits 数组或 damage 单值）
   * @param damageType - 伤害类型（物理 / 法术），决定粒子样式
   */
  function applyCombatDamageEffects(
    result: { aoeHits?: { enemyId: string; damage: number }[]; damage?: number; isCrit?: boolean },
    damageType: 'physical' | 'magic' = 'physical',
  ): void {
    if (result.aoeHits && result.aoeHits.length > 0) {
      for (const hit of result.aoeHits) {
        // P20-022 修复：零伤害命中不出飘字/特效，与下方单发分支的 `damage > 0` 守卫同口径。
        // 原实现里 AOE 的 aoeHits 含被无敌/护盾完全吸收、或站位减伤 floor 到 0 的目标，
        // 特效层又无守卫 → 全体敌人飘「-0」并放粒子，玩家读作"打中了但没伤害"。
        // （归零时的「免疫 / 吸收 N」正向提示属 P20-024，本项只止损谎报。）
        if (hit.damage <= 0) continue;
        // P9-069 修复：AOE 命中暴击时也触发暴击视觉特效（暴击震动 + 金色边框 + 暴击粒子）
        if (result.isCrit) {
          triggerCritShake('enemy', hit.enemyId);
          triggerCritBorderFlash('enemy', hit.enemyId);
          showFloating('enemy', `暴击! -${hit.damage}`, 'crit', hit.enemyId);
          triggerParticles('enemy', CRIT_PARTICLES, hit.enemyId);
        } else {
          triggerShake('enemy', hit.enemyId);
          showFloating('enemy', `-${hit.damage}`, damageType, hit.enemyId);
          triggerParticles('enemy', damageType === 'magic' ? MAGIC_PARTICLES : PHYSICAL_PARTICLES, hit.enemyId);
        }
      }
    } else if (result.damage && result.damage > 0) {
      const targetId = options.getCurrentTargetId();
      // P21-002 修复：拿不到目标 ID 时必须整段跳过。showFloating / triggerShake / triggerCritShake
      // 在 `target === 'enemy' && enemyId` 不成立时会落到 else 分支——而那个 else 分支就是**玩家侧**。
      // 击杀场上最后一名敌人时存活集合已空，`currentTarget` 随之为 null（P20-001 口径），
      // 调用点又在判 combatResult 之前，于是这记致命伤害的飘字、震动、粒子全画在玩家卡上，
      // 与同时弹出的胜利遮罩自相矛盾，玩家读作「我把自己打死了」。
      // 同一形态在 onCritHit 早有 P14-205 守卫，此处补齐单发分支。
      if (!targetId) return;
      const type: FloatingType = result.isCrit ? 'crit' : damageType;
      if (result.isCrit) {
        triggerCritShake('enemy', targetId);
        triggerCritBorderFlash('enemy', targetId);
      } else {
        triggerShake('enemy', targetId);
        if (damageType === 'magic') {
          triggerMagicPulse('enemy', targetId);
        }
      }
      showFloating('enemy', `-${result.damage}`, type, targetId);
      triggerParticles(
        'enemy',
        result.isCrit ? CRIT_PARTICLES : (damageType === 'magic' ? MAGIC_PARTICLES : PHYSICAL_PARTICLES),
        targetId,
      );
    }
  }

  // ==================== 事件处理 ====================

  /** 暴击事件处理 */
  function onCritHit(data: {
    amount: number;
    damageType: string;
    targetName: string;
    actorType: 'player' | 'enemy' | 'pet';
    enemyId?: string;
  }): void {
    if (options.isUnmounted.value) return;
    // P21-022 修复：敌人暴击但承伤归零时不震动玩家卡、不飘「暴击! -0」。
    // 暴击确实发生（日志已记录），故保留屏幕闪光；零承伤的原因由 onEnemyDealDamage 给出
    if (data.actorType === 'enemy' && data.amount <= 0) {
      triggerScreenFlash('crit');
      return;
    }
    // 震动目标：玩家/宠物暴击震敌人，敌人暴击震玩家
    const shakeTarget = data.actorType === 'enemy' ? 'player' : 'enemy';
    // P14-205 修复：玩家暴击时 enemyId 为 undefined 不应 shake（无目标元素，会误震玩家方）
    if (shakeTarget === 'enemy' && !data.enemyId) {
      triggerScreenFlash('crit');
      return;
    }
    triggerCritShake(shakeTarget, data.enemyId);
    triggerScreenFlash('crit');
    // 玩家暴击时浮动文字由 applyCombatDamageEffects 处理，此处仅处理敌人暴击
    if (data.actorType === 'enemy') {
      showFloating(shakeTarget, `暴击! -${data.amount}`, 'crit', data.enemyId);
    }
  }

  /** 敌人造成伤害事件处理（敌人攻击玩家时的视觉反馈） */
  function onEnemyDealDamage(data: {
    amount: number;
    damageType: string;
    targetName: string;
    // P20-021：同一事件的 actorType 多了 'pet'，本处理器仍只认 'enemy'，
    // 宠物输出由 onPetDealDamage 负责，签名必须能收下该值
    actorType?: 'player' | 'enemy' | 'pet';
    // P21-022：本次被护盾吸收的量，供归零时给出原因
    absorbed?: number;
  }): void {
    if (options.isUnmounted.value) return;
    if (data.actorType !== 'enemy') return;
    // P21-022 修复：承伤归零（护盾全额吸收 / 形态倍率 / 被动减伤 / 天赋减伤）时
    // 既不飘「-0」也不震动玩家卡——那会被读作"我被打中了"，与零承伤自相矛盾。
    // 收口在此处（而非各攻击路径），普攻 / 技能 / 蓄力 / 多段 AOE 四条入口共用同一口径；
    // 与敌人侧 COMBAT_DAMAGE_BLOCKED（P20-024）同族：给原因，不谎报
    if (data.amount <= 0) {
      const absorbed = Number.isFinite(data.absorbed) ? (data.absorbed as number) : 0;
      showFloating('player', absorbed > 0 ? `吸收 ${absorbed}` : '免疫', 'dodge');
      return;
    }
    triggerShake('player');
    // P10-010 修复：根据伤害类型选择浮动文字样式（魔法/物理），而非固定 'physical'
    showFloating('player', `-${data.amount}`, data.damageType === 'magic' ? 'magic' : 'physical');
  }

  /**
   * 宠物造成伤害事件处理（P20-021 修复：宠物输出的视觉反馈与归因）
   *
   * 与 `applyCombatDamageEffects` 为玩家路径建立的飘字口径对齐：震动 + 浮动数字 + 粒子，
   * 且一律按载荷里的 `enemyId` 定位到具体敌人卡（宠物可打任意敌人，不能按"当前目标"定位）。
   * 暴击时改走暴击震动 / 金色边框 / 暴击粒子，文案与玩家暴击飘字同为「暴击! -N」；
   * 屏幕闪白仍由 COMBAT_CRITICAL_HIT → onCritHit 负责，两处不重复出飘字。
   *
   * 无 enemyId 时整段跳过（与 P14-205 对玩家暴击的守卫同理：无目标元素会误定位/误震玩家方）。
   */
  function onPetDealDamage(data: {
    amount: number;
    damageType: string;
    targetName: string;
    actorType?: 'player' | 'enemy' | 'pet';
    enemyId?: string;
    isCrit?: boolean;
  }): void {
    if (options.isUnmounted.value) return;
    if (data.actorType !== 'pet' || !data.enemyId) return;
    const enemyId = data.enemyId;
    const damageType: FloatingType = data.damageType === 'magic' ? 'magic' : 'physical';
    if (data.isCrit) {
      triggerCritShake('enemy', enemyId);
      triggerCritBorderFlash('enemy', enemyId);
      showFloating('enemy', `暴击! -${data.amount}`, 'crit', enemyId);
      triggerParticles('enemy', CRIT_PARTICLES, enemyId);
    } else {
      triggerShake('enemy', enemyId);
      if (damageType === 'magic') triggerMagicPulse('enemy', enemyId);
      showFloating('enemy', `-${data.amount}`, damageType, enemyId);
      triggerParticles('enemy', damageType === 'magic' ? MAGIC_PARTICLES : PHYSICAL_PARTICLES, enemyId);
    }
  }

  /**
   * 伤害被无敌/护盾格挡的事件处理（P20-024）
   *
   * 归零原本是"画面零反馈"的最坏情形：玩家点了攻击，血条不动、无飘字、无震动，
   * 只剩一行系统日志。这里把格挡事实直接画到敌人卡上——无敌出「免疫」、
   * 护盾出「吸收 N」，并给一次轻震动确认"打中了但被挡下"。
   * 与 P20-022 的零伤害静默守卫配套：特效层不再谎报「-0」，改由本处理器给正向解释。
   */
  function onDamageBlocked(data: {
    enemyId: string;
    enemyName: string;
    reason: 'immune' | 'absorb';
    amount: number;
  }): void {
    if (options.isUnmounted.value) return;
    if (!data.enemyId) return;
    showFloating(
      'enemy',
      data.reason === 'immune' ? '免疫' : `吸收 ${data.amount}`,
      'dodge',
      data.enemyId,
    );
    triggerShake('enemy', data.enemyId);
  }

  /** 闪避事件处理 */
  function onDodge(data: {
    attackerName: string;
    dodgerName: string;
    dodgerType: 'player' | 'enemy';
    enemyId?: string;
  }): void {
    if (options.isUnmounted.value) return;
    triggerDodgeBlink(data.dodgerType, data.enemyId);
    showFloating(data.dodgerType, '闪避!', 'dodge', data.enemyId);
    triggerScreenFlash('dodge');
  }

  /** Boss 阶段转换事件处理 */
  function onBossPhase(data: {
    enemyId: string;
    enemyName: string;
    phaseName: string;
    effect: string;
  }): void {
    if (options.isUnmounted.value) return;
    phaseTransitionEffect.value = data.effect;
    phaseTransitionName.value = `${data.enemyName} 进入 "${data.phaseName}" 阶段！`;
    showPhaseTransition.value = true;

    nextTick(() => {
      if (phaseBackdropRef.value && phaseContentRef.value) {
        // P15-967：animatePhaseTransition 现返回 cancel 句柄，记录以供 dispose 暂停，
        // 并先取消上一次仍在进行的时间线，避免叠加。
        activePhaseHandle?.cancel();
        activePhaseHandle = animatePhaseTransition(
          phaseBackdropRef.value,
          phaseContentRef.value,
          options.getCombatSpeed(),
        );
      }
    });

    // 2.5 秒后自动关闭（匹配动画时长）
    options.setAnimTimer(() => {
      showPhaseTransition.value = false;
    }, 2500);
  }

  /**
   * 清理资源（P15-967 修复：闭合动画卸载清理）
   *
   * 动画定时器通过 setAnimTimer 注册，由组件统一清理；此外取消进行中的
   * 粒子爆发（cancel 移除粒子 DOM）与 Boss 阶段转换时间线（cancel 暂停），
   * 避免组件卸载后动画继续访问已分离 DOM 或泄漏粒子节点。
   */
  function dispose(): void {
    for (const controller of activeParticleBursts) {
      controller.cancel();
    }
    activeParticleBursts.clear();
    activePhaseHandle?.cancel();
    activePhaseHandle = null;
  }

  return {
    // 动画状态
    enemyShakes,
    enemyCritShakes,
    enemyDodgeBlinks,
    enemyFloatings,
    playerShake,
    playerCritShake,
    playerDodgeBlink,
    vsFlash,
    playerFloating,
    screenFlash,
    screenFlashType,
    // Boss 阶段转换状态
    showPhaseTransition,
    phaseTransitionEffect,
    phaseTransitionName,
    // 模板 refs
    screenFlashRef,
    phaseBackdropRef,
    phaseContentRef,
    vsDividerRef,
    // 粒子配置（供 doSkill / useItem 使用）
    PHYSICAL_PARTICLES,
    MAGIC_PARTICLES,
    HEAL_PARTICLES,
    MANA_PARTICLES,
    CRIT_PARTICLES,
    // 触发函数
    showFloating,
    triggerShake,
    triggerCritShake,
    triggerDodgeBlink,
    triggerScreenFlash,
    triggerMagicPulse,
    triggerHealGlow,
    triggerManaGlow,
    triggerCritBorderFlash,
    triggerParticles,
    triggerVsFlash,
    // 编排函数
    applyCombatDamageEffects,
    // 事件处理
    onCritHit,
    onEnemyDealDamage,
    onPetDealDamage,
    onDamageBlocked,
    onDodge,
    onBossPhase,
    // 资源清理
    dispose,
  };
}
