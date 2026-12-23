/**
 * @fileoverview 战斗事件 → 3D 动画指令调度
 * @description 3D 化改造 D2：把 EventBus 上既有的战斗事件翻译成带优先级 / 互斥通道的动画指令队列，
 *   供 3D 战斗舞台按序播放。3D 层只**播放**事件，不参与任何数值结算。
 *
 *   为什么需要"导演"而不是直接监听事件做动画：
 *   1. 一条事件往往要驱动两个单位（攻击方冲锋 + 受击方抖动），需要拆分；
 *   2. 同一单位同一时刻只能有一个主动作（冲锋中不能同时施法），需要互斥通道；
 *   3. 暴击 / 阶段转换这类高冲击演出必须压过正在播放的普通动作，需要优先级抢占；
 *   4. animejs 只保留在 DOM 面板，3D 舞台内的动画时序统一归本导演，避免两套系统打架。
 *
 *   `planCommands` / `createAnimDirector` 为纯逻辑，可直接在 jsdom 下单测。
 * @module components/three/composables/useEventAnimDirector
 */

import { computed, onScopeDispose, ref, type ComputedRef } from 'vue';
import { eventBus, GameEvents } from '@/modules/bus';

/** 动画动作类型（渲染层按类型实现具体补间，未识别的类型按 idle 处理） */
export type AnimActionKind =
  | 'idle'
  | 'attack'
  | 'cast'
  | 'heal'
  | 'hurt'
  | 'crit_react'
  | 'dodge'
  | 'shield'
  | 'dot'
  | 'stun'
  | 'die'
  | 'summon'
  | 'phase'
  | 'victory'
  | 'defeat'
  | 'hit_stop'
  | 'shake_camera';

/** 互斥通道：同一 `targetId` 在同一通道内同时只允许一条指令在播 */
export type AnimChannel = 'act' | 'react' | 'stage';

/** 动画指令（渲染层的唯一输入，纯数据可序列化便于排查时序） */
export interface AnimCommand {
  /** 目标单位键：`player` / `pet:<名字>` / `enemy:<enemyId>` / `stage` */
  targetId: string;
  /** 动作类型 */
  action: AnimActionKind;
  /** 互斥通道 */
  channel: AnimChannel;
  /** 优先级（数值越大越优先抢占同通道在播指令） */
  priority: number;
  /** 建议播放时长（毫秒，渲染层可再夹取） */
  duration: number;
  /** 展示负载（飘字 / 血条刷新等） */
  payload?: AnimPayload;
}

/** 指令负载（飘字与血条所需的展示数据，均为已结算完的结果） */
export interface AnimPayload {
  amount?: number;
  text?: string;
  /** 飘字配色语义（damage / heal / crit / miss） */
  tone?: 'damage' | 'heal' | 'crit' | 'miss' | 'info';
  /** 伤害类型（决定受击特效色系） */
  damageType?: 'physical' | 'magic';
}

/** 动作基础参数表（时长与优先级单源，避免各处魔法数字） */
export const ANIM_PROFILES: Record<AnimActionKind, { duration: number; priority: number; channel: AnimChannel }> = {
  idle: { duration: 400, priority: 0, channel: 'act' },
  attack: { duration: 420, priority: 20, channel: 'act' },
  cast: { duration: 620, priority: 22, channel: 'act' },
  heal: { duration: 620, priority: 24, channel: 'act' },
  shield: { duration: 520, priority: 22, channel: 'act' },
  dot: { duration: 700, priority: 18, channel: 'act' },
  stun: { duration: 700, priority: 26, channel: 'react' },
  hurt: { duration: 360, priority: 40, channel: 'react' },
  crit_react: { duration: 520, priority: 52, channel: 'react' },
  dodge: { duration: 420, priority: 44, channel: 'react' },
  summon: { duration: 700, priority: 30, channel: 'act' },
  die: { duration: 900, priority: 70, channel: 'react' },
  phase: { duration: 1200, priority: 90, channel: 'stage' },
  victory: { duration: 1400, priority: 95, channel: 'stage' },
  defeat: { duration: 1400, priority: 95, channel: 'stage' },
  hit_stop: { duration: 140, priority: 98, channel: 'stage' },
  shake_camera: { duration: 320, priority: 96, channel: 'stage' },
};

/** 玩家侧单位键 */
export const PLAYER_UNIT_ID = 'player';
/** 舞台级单位键（相机 / 全局滤镜类指令） */
export const STAGE_UNIT_ID = 'stage';

/** 玩家侧阵营判定（宠物与玩家同属我方） */
export function isPlayerSide(actorType: string | undefined): boolean {
  return actorType === 'player' || actorType === 'pet';
}

/** 敌方单位键 */
export function enemyUnitId(enemyId: string | undefined, enemyName: string | undefined): string {
  return `enemy:${enemyId || enemyName || 'unknown'}`;
}

/** 我方单位键（按 actorType 与名字还原，与战斗舞台的站位投影使用同一套键） */
export function friendlyUnitId(actorType: string | undefined, name: string | undefined): string {
  if (actorType === 'pet') return `pet:${name || 'pet'}`;
  return PLAYER_UNIT_ID;
}

/** 构造指令（补齐 profile 缺省值） */
export function makeCommand(
  targetId: string,
  action: AnimActionKind,
  payload?: AnimPayload,
  overrides: Partial<Pick<AnimCommand, 'priority' | 'duration' | 'channel'>> = {},
): AnimCommand {
  const profile = ANIM_PROFILES[action];
  return {
    targetId,
    action,
    channel: overrides.channel ?? profile.channel,
    priority: overrides.priority ?? profile.priority,
    duration: overrides.duration ?? profile.duration,
    payload,
  };
}

/** 伤害事件入参（对齐 `GameEvents.COMBAT_DEAL_DAMAGE` 的负载） */
export interface DealDamagePayload {
  amount: number;
  damageType: 'physical' | 'magic';
  targetName: string;
  actorType?: 'player' | 'enemy' | 'pet';
  enemyId?: string;
  isCrit?: boolean;
  /** 本次被护盾吸收的量（仅敌人→玩家路径下发，P21-022） */
  absorbed?: number;
  attackerName?: string;
}

/** 治疗事件入参 */
export interface CastHealPayload {
  amount: number;
  healType: 'health' | 'mana' | 'buff' | 'debuff';
  targetName: string;
  targetActorType?: 'player' | 'enemy' | 'pet';
}

/** 闪避事件入参 */
export interface DodgePayload {
  attackerName: string;
  dodgerName: string;
  dodgerType: 'player' | 'enemy';
  attackerType?: 'player' | 'enemy' | 'pet';
}

/** 抵挡事件入参 */
export interface BlockedPayload {
  enemyId?: string;
  enemyName: string;
  reason: 'immune' | 'absorb';
  amount?: number;
}

/**
 * 伤害事件 → 指令序列（纯函数）
 *
 * 口径：攻击方"出手"与我方/敌方"受击"是两条独立指令，分属 act / react 通道，
 * 因此同一单位的受击可以打断自己的出手动作，而不同单位互不干扰。
 */
export function planDamageCommands(payload: DealDamagePayload): AnimCommand[] {
  const attackerFromPlayerSide = isPlayerSide(payload.actorType);
  const attackerId = attackerFromPlayerSide
    ? friendlyUnitId(payload.actorType, payload.attackerName)
    : enemyUnitId(payload.enemyId, payload.attackerName);
  const targetId = attackerFromPlayerSide
    ? enemyUnitId(payload.enemyId, payload.targetName)
    : PLAYER_UNIT_ID;
  const action: AnimActionKind = payload.damageType === 'magic' ? 'cast' : 'attack';
  // 实际伤害归零时飘「吸收 N / 免疫」，避免飘「-0」（P21-022 的 absorbed 语义）
  const floatText = payload.amount > 0
    ? undefined
    : (payload.absorbed ?? 0) > 0 ? `吸收 ${payload.absorbed}` : '免疫';
  const commands: AnimCommand[] = [
    makeCommand(attackerId, action, { damageType: payload.damageType }),
    makeCommand(targetId, payload.isCrit ? 'crit_react' : 'hurt', {
      amount: payload.amount,
      tone: payload.isCrit ? 'crit' : 'damage',
      damageType: payload.damageType,
      text: floatText,
    }),
  ];
  if (payload.isCrit) {
    commands.push(makeCommand(STAGE_UNIT_ID, 'hit_stop'));
    commands.push(makeCommand(STAGE_UNIT_ID, 'shake_camera'));
  }
  return commands;
}

/** 治疗事件 → 指令序列 */
export function planHealCommands(payload: CastHealPayload): AnimCommand[] {
  const targetId = payload.targetActorType === 'enemy'
    ? enemyUnitId(undefined, payload.targetName)
    : friendlyUnitId(payload.targetActorType, payload.targetName);
  return [
    makeCommand(targetId, 'heal', { amount: payload.amount, tone: 'heal' }),
  ];
}

/** 闪避事件 → 指令序列 */
export function planDodgeCommands(payload: DodgePayload): AnimCommand[] {
  const attackerId = isPlayerSide(payload.attackerType)
    ? friendlyUnitId(payload.attackerType, payload.attackerName)
    : enemyUnitId(undefined, payload.attackerName);
  const dodgerId = payload.dodgerType === 'player' ? PLAYER_UNIT_ID : enemyUnitId(undefined, payload.dodgerName);
  return [
    makeCommand(attackerId, 'attack'),
    makeCommand(dodgerId, 'dodge', { text: '闪避', tone: 'miss' }),
  ];
}

/** 抵挡 / 免疫事件 → 指令序列 */
export function planBlockedCommands(payload: BlockedPayload): AnimCommand[] {
  return [
    makeCommand(enemyUnitId(payload.enemyId, payload.enemyName), 'shield', {
      amount: payload.amount,
      text: payload.reason === 'immune' ? '免疫' : '吸收',
      tone: 'info',
    }),
  ];
}

/** 召唤 / 阵亡事件 → 指令序列 */
export function planPetCommands(kind: 'summoned' | 'died', name: string): AnimCommand[] {
  const petId = `pet:${name}`;
  return [makeCommand(petId, kind === 'summoned' ? 'summon' : 'die', { text: name, tone: 'info' })];
}

/** Boss 阶段 / 登场事件 → 指令序列（拉镜 + 阶段滤镜，沿用既有 transitionEffect 语义） */
export function planBossCommands(kind: 'intro' | 'phase', enemyName?: string): AnimCommand[] {
  return [
    makeCommand(STAGE_UNIT_ID, 'phase', { text: enemyName, tone: 'info' }),
    // 登场是首次拉镜，舞台占用给长一点；阶段转换只是同镜抖动
    makeCommand(STAGE_UNIT_ID, 'shake_camera', undefined, {
      duration: kind === 'intro' ? 520 : ANIM_PROFILES.shake_camera.duration,
    }),
  ];
}

/** 战斗结束 → 指令序列 */
export function planEndCommands(victory: boolean): AnimCommand[] {
  return [makeCommand(STAGE_UNIT_ID, victory ? 'victory' : 'defeat')];
}

// ==================== 导演 ====================

/** 导演配置 */
export interface AnimDirectorOptions {
  /** 队列上限（超出丢弃最低优先级项，防御事件风暴把队列撑爆） */
  maxQueue?: number;
  /** 同一目标同一通道的最小重播间隔（毫秒），抑制同帧重复事件 */
  debounceMs?: number;
}

/** 导演句柄 */
export interface AnimDirector {
  /** 入队（按通道互斥与优先级抢占规则收敛） */
  push(command: AnimCommand, now?: number): boolean;
  /** 取出当前可播放指令（同时登记为在播，占用其通道） */
  drain(now?: number): AnimCommand[];
  /** 通知指令播放完毕（释放通道） */
  complete(command: AnimCommand, now?: number): void;
  /** 通道是否被占用 */
  isBusy(targetId: string, channel: AnimChannel, now?: number): boolean;
  /** 清空队列与在播状态 */
  reset(): void;
  /** 队列快照（调试 / 单测断言） */
  peek(): AnimCommand[];
}

/** 队列缺省上限（一场战斗的事件量远小于此，超出即视为事件风暴） */
const DEFAULT_MAX_QUEUE = 64;
/** 同通道重播抑制窗口 */
const DEFAULT_DEBOUNCE_MS = 60;

/**
 * 创建动画导演（纯逻辑，不依赖 Vue 与 three）
 *
 * 入队规则：
 * - 同 `targetId + channel` 已有在播指令时，新指令优先级**更高**才允许入队（否则丢弃），
 *   保证高冲击演出能抢占普通动作，而普通动作不会互相踩踏；
 * - 同键的待播指令只保留优先级最高的一条（后到同优先级者替换先到者，保持新鲜）；
 * - 队列超上限时丢弃优先级最低的一条。
 */
export function createAnimDirector(options: AnimDirectorOptions = {}): AnimDirector {
  const maxQueue = options.maxQueue ?? DEFAULT_MAX_QUEUE;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  /** 待播：键 = `targetId|channel` */
  const pending = new Map<string, { command: AnimCommand; queuedAt: number }>();
  /** 在播：键 = `targetId|channel` */
  const playing = new Map<string, { until: number; priority: number }>();

  const slotKey = (targetId: string, channel: AnimChannel) => `${targetId}|${channel}`;

  function isBusy(targetId: string, channel: AnimChannel, now = Date.now()): boolean {
    const slot = playing.get(slotKey(targetId, channel));
    return slot !== undefined && slot.until > now;
  }

  function push(command: AnimCommand, now = Date.now()): boolean {
    const key = slotKey(command.targetId, command.channel);
    const busy = playing.get(key);
    if (busy && busy.until > now && command.priority <= busy.priority) return false;

    const queued = pending.get(key);
    if (queued) {
      // 已有更高优先级的待播指令：后来者无权替换
      if (queued.command.priority > command.priority) return false;
      // 同优先级的重复事件（一次普攻可能同时派发 damage 与 critical）在抑制窗口内只保留一条
      if (queued.command.priority === command.priority && now - queued.queuedAt < debounceMs) return false;
    }

    if (pending.size >= maxQueue) {
      let lowestKey: string | null = null;
      let lowest = Number.POSITIVE_INFINITY;
      for (const [k, slot] of pending) {
        if (slot.command.priority < lowest) {
          lowest = slot.command.priority;
          lowestKey = k;
        }
      }
      if (lowestKey !== null && lowest < command.priority) pending.delete(lowestKey);
      else return false;
    }

    pending.set(key, { command, queuedAt: now });
    return true;
  }

  function drain(now = Date.now()): AnimCommand[] {
    const ready: AnimCommand[] = [];
    for (const [key, slot] of pending) {
      if (isBusy(slot.command.targetId, slot.command.channel, now)) continue;
      pending.delete(key);
      playing.set(key, { until: now + slot.command.duration, priority: slot.command.priority });
      ready.push(slot.command);
    }
    // 高优先级先播；同优先级短动作先播，让飘字更跟手
    ready.sort((a, b) => (b.priority - a.priority) || (a.duration - b.duration));
    return ready;
  }

  function complete(command: AnimCommand, now = Date.now()): void {
    playing.set(slotKey(command.targetId, command.channel), { until: now, priority: command.priority });
  }

  function reset(): void {
    pending.clear();
    playing.clear();
  }

  return { push, drain, complete, isBusy, reset, peek: () => [...pending.values()].map(slot => slot.command) };
}

/** 战斗结果事件载荷（对齐 `GameEvents.COMBAT_END` 的最小信号） */
export interface CombatEndPayload {
  result: string;
}

/** 判定战斗结果是否为胜利（`result` 的口径来自战斗引擎，非胜利一律按败北演出） */
export function isVictoryResult(result: string | undefined): boolean {
  return result === 'victory';
}

/**
 * 战斗动画导演（订阅 EventBus，向 3D 舞台供指令）
 *
 * 监听统一登记在 `'three'` 组，作用域销毁时 `clearGroup('three')` —— 与项目
 * "EventBus 监听必须在卸载时清理"的红线一致。
 */
export interface EventAnimDirectorHandle {
  /** 当前可播指令（渲染层每帧调用） */
  next(): AnimCommand[];
  /** 通知播放完成 */
  complete: AnimDirector['complete'];
  /** 手动注入指令（单测与调试面板用） */
  inject: AnimDirector['push'];
  /** 重置 */
  reset(): void;
  /** 最近一条舞台级阶段指令（供覆盖层显示阶段横幅） */
  stageBanner: ComputedRef<AnimCommand | null>;
}

/** 订阅的事件组名（卸载时按组清理） */
const ANIM_EVENT_GROUP = 'three';

/** 挂载战斗事件订阅 */
export function useEventAnimDirector(): EventAnimDirectorHandle {
  const director = createAnimDirector();
  const stageBanner = ref<AnimCommand | null>(null);

  const pushAll = (commands: AnimCommand[]): void => {
    for (const command of commands) director.push(command);
  };

  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_DEAL_DAMAGE, payload => pushAll(planDamageCommands(payload)));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_CAST_HEAL, payload => pushAll(planHealCommands({ ...payload })));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_DODGE, payload => pushAll(planDodgeCommands(payload)));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_DAMAGE_BLOCKED, payload => pushAll(planBlockedCommands(payload)));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.PET_SUMMONED, payload => pushAll(planPetCommands('summoned', payload?.name ?? '宠物')));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.PET_DIED, payload => pushAll(planPetCommands('died', payload?.name ?? '宠物')));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_BOSS_INTRO, payload => pushAll(planBossCommands('intro', payload?.enemyName)));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_BOSS_PHASE, payload => pushAll(planBossCommands('phase', payload?.enemyName)));
  eventBus.onGroup(ANIM_EVENT_GROUP, GameEvents.COMBAT_END, payload => pushAll(planEndCommands(isVictoryResult(payload?.result))));

  onScopeDispose(() => {
    eventBus.clearGroup(ANIM_EVENT_GROUP);
    director.reset();
    stageBanner.value = null;
  });

  return {
    next: () => {
      const ready = director.drain();
      const stage = ready.find(cmd => cmd.channel === 'stage' && cmd.action === 'phase');
      if (stage) stageBanner.value = stage;
      return ready;
    },
    complete: (command, now) => director.complete(command, now),
    inject: (command, now) => director.push(command, now),
    reset: () => {
      director.reset();
      stageBanner.value = null;
    },
    // 用 computed 暴露只读视图：模板里可以直接 stageBanner.payload 自动解包
    stageBanner: computed(() => stageBanner.value),
  };
}
