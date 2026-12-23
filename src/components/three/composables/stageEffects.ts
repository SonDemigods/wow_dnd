/**
 * @fileoverview 3D 战斗舞台特效投影（纯数据层）
 * @description 3D 化改造 D2 补漏：真机验收反馈"3D 档沿用的还是 2D 的窗口抖动，没有 3D 的
 *   法术效果"。本文件把动画导演的指令翻译成**舞台里的三维特效**（法球飞行、挥击弧光、
 *   命中爆点、暴击爆裂、治疗光柱、护盾法阵、扬尘、召唤法阵、阶段波纹），抖动退居配角。
 *
 *   与导演的分工：导演只管"谁在什么时候做什么动作"（互斥通道 / 优先级），本层管
 *   "这个动作在空间里长什么样"。因此本层不 import three、不碰 DOM，全部是可 jsdom 单测的
 *   纯函数；`primitives/combatEffects.ts` 只负责把这里算出的数字写进 three 对象。
 *
 *   起点 / 终点怎么来：一次伤害会同时给出"攻击方出手"和"受击方受击"两条指令，
 *   所以同批指令里把出手指令当作起点、离它最远的受击锚点当作终点，天然得到一条攻→受
 *   的飞行轨迹；找不到对面锚点（比如只收到受击事件）时退化成原地特效，绝不猜坐标。
 * @module components/three/composables/stageEffects
 */

/** 特效种类（渲染层按种类决定几何与运动方式） */
export type StageEffectKind =
  | 'projectile'
  | 'slash'
  | 'impact'
  | 'crit_burst'
  | 'heal'
  | 'shield'
  | 'dust'
  | 'rune'
  | 'stage_ring';

/** 特效色系（由伤害类型 / 语义决定，渲染层查表上色） */
export type StageEffectTone = 'physical' | 'magic' | 'heal' | 'shield' | 'crit' | 'shadow';

/** 一个可挂特效的锚点（模型世界坐标与身高） */
export interface StageAnchor {
  x: number;
  y: number;
  z: number;
  height: number;
}

/** 舞台里一个正在播放的特效 */
export interface StageEffect {
  /** 稳定键（v-for 与释放清单用） */
  id: number;
  kind: StageEffectKind;
  tone: StageEffectTone;
  /** 起点（世界坐标） */
  from: [number, number, number];
  /** 终点（世界坐标）；原地特效与起点重合 */
  to: [number, number, number];
  /** 总时长（毫秒） */
  duration: number;
  /** 已播时长（毫秒，由装配层每帧累加） */
  elapsed: number;
  /** 规模系数（暴击 / Boss 会放大） */
  scale: number;
}

/** 导演指令在本层需要的最小形状（避免为了类型反向依赖导演的 composable） */
export interface StageEffectCommand {
  targetId: string;
  action: string;
  payload?: { damageType?: 'physical' | 'magic'; amount?: number; tone?: string };
}

/** 特效时长表（毫秒，单源，避免各处魔法数字） */
export const EFFECT_DURATIONS: Record<StageEffectKind, number> = {
  projectile: 320,
  slash: 260,
  impact: 420,
  crit_burst: 620,
  heal: 900,
  shield: 640,
  dust: 520,
  rune: 900,
  stage_ring: 1200,
};

/** 受击类指令（它们的位置就是特效的落点） */
const REACT_ACTIONS = new Set(['hurt', 'crit_react', 'dodge', 'shield', 'die', 'dot', 'heal', 'summon']);
/** 出手类指令（它们的位置是飞行物的起点） */
const ACT_ACTIONS = new Set(['attack', 'cast']);

/** 夹取到 0~1 */
export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** 缓出（用于扩散类特效：起步快、收尾慢，读起来像"炸开"） */
export function easeOutCubic(t: number): number {
  const x = clampUnit(t);
  return 1 - Math.pow(1 - x, 3);
}

/** 缓入缓出（用于飞行物：两头慢中间快） */
export function easeInOutQuad(t: number): number {
  const x = clampUnit(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

/** 两点线性插值 */
export function lerpPoint(a: readonly [number, number, number], b: readonly [number, number, number], t: number): [number, number, number] {
  const k = clampUnit(t);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** 特效播放进度（0~1），到期停在 1 由装配层负责回收 */
export function effectProgress(effect: StageEffect): number {
  if (!Number.isFinite(effect.duration) || effect.duration <= 0) return 1;
  return clampUnit(effect.elapsed / effect.duration);
}

/** 特效单帧的可视变换（渲染层照此写 three 对象，不做任何业务判断） */
export interface StageEffectTransform {
  position: [number, number, number];
  scale: number;
  opacity: number;
  /** 绕视轴的旋转（弧度，弧光 / 法阵用） */
  rotation: number;
}

/**
 * 某一帧的可视变换（纯函数）
 *
 * 约定：所有扩散类特效用 `easeOutCubic` 放大并线性淡出；飞行物走 `easeInOutQuad` 轨迹；
 * 治疗光柱沿 Y 轴上升。数值都过 `Number.isFinite` 保护，脏数据只会退化成"看不见"，
 * 不会把 NaN 写进 three 的矩阵（那会让整个舞台消失且极难排查）。
 */
export function effectTransform(effect: StageEffect, t: number): StageEffectTransform {
  const p = clampUnit(t);
  const grow = easeOutCubic(p);
  const fade = 1 - p;
  const base = Number.isFinite(effect.scale) && effect.scale > 0 ? effect.scale : 1;
  const midpoint = lerpPoint(effect.from, effect.to, 0.5);

  switch (effect.kind) {
    case 'projectile': {
      const pos = lerpPoint(effect.from, effect.to, easeInOutQuad(p));
      const tail = clampUnit(Math.sin(p * Math.PI));
      return { position: pos, scale: base * (0.55 + 0.45 * tail), opacity: p > 0.92 ? fade * 8 : 1, rotation: 0 };
    }
    case 'slash':
      return { position: [...effect.from] as [number, number, number], scale: base * (0.5 + 1.1 * grow), opacity: fade, rotation: p * Math.PI * 0.9 };
    case 'impact':
      return { position: [...effect.from] as [number, number, number], scale: base * (0.35 + 1.45 * grow), opacity: fade, rotation: p * 0.6 };
    case 'crit_burst':
      return { position: [...effect.from] as [number, number, number], scale: base * (0.5 + 2.1 * grow), opacity: fade, rotation: p * 1.6 };
    case 'heal': {
      const rise = 0.15 + 0.75 * p;
      const from = effect.from;
      return {
        position: [from[0], from[1] + rise, from[2]],
        scale: base * (0.8 + 0.35 * Math.sin(p * Math.PI)),
        opacity: Math.sin(p * Math.PI),
        rotation: p * 1.2,
      };
    }
    case 'shield':
      return { position: [...effect.from] as [number, number, number], scale: base * (0.85 + 0.3 * Math.sin(p * Math.PI)), opacity: fade, rotation: p * 2.2 };
    case 'dust':
      return { position: [midpoint[0], 0.06, midpoint[2]], scale: base * (0.4 + 1.1 * grow), opacity: fade, rotation: p * 0.8 };
    case 'rune':
      return { position: [effect.from[0], 0.05, effect.from[2]], scale: base * (0.25 + 1.55 * grow), opacity: fade, rotation: p * 2.4 };
    case 'stage_ring':
      return { position: [midpoint[0], 0.04, midpoint[2]], scale: base * (0.6 + 4.2 * grow), opacity: fade, rotation: p * 1.1 };
    default:
      return { position: [...effect.from] as [number, number, number], scale: base, opacity: fade, rotation: 0 };
  }
}

/** 出手点：胸口偏上（法球从这里飞出去） */
function handOf(anchor: StageAnchor): [number, number, number] {
  const height = Number.isFinite(anchor.height) && anchor.height > 0 ? anchor.height : 1.7;
  return [anchor.x, anchor.y + height * 0.72, anchor.z];
}

/** 受击点：胸口偏下（爆点炸在这里最像打在身上） */
function chestOf(anchor: StageAnchor): [number, number, number] {
  const height = Number.isFinite(anchor.height) && anchor.height > 0 ? anchor.height : 1.7;
  return [anchor.x, anchor.y + height * 0.52, anchor.z];
}

/** 脚底点（法阵 / 扬尘贴地） */
function groundOf(anchor: StageAnchor): [number, number, number] {
  return [anchor.x, 0.05, anchor.z];
}

/** 从同批受击锚点里挑离出手点最远的一个当终点（对峙构图里对面就是最远的那个） */
function pickOpposite(from: StageAnchor, candidates: readonly StageAnchor[]): StageAnchor | null {
  let best: StageAnchor | null = null;
  let bestGap = 0.6;
  for (const candidate of candidates) {
    const gap = Math.abs(candidate.x - from.x);
    if (gap > bestGap) {
      bestGap = gap;
      best = candidate;
    }
  }
  return best;
}

/** 指令是否带实际伤害量（0 伤害是"吸收 / 免疫"，不该再炸一朵火花） */
function hasAmount(command: StageEffectCommand): boolean {
  return typeof command.payload?.amount === 'number' && command.payload.amount > 0;
}

/**
 * 同批指令 → 舞台特效清单（纯函数）
 *
 * @param commands - 导演这一帧交出的指令（出手与受击成对出现）
 * @param locate - 指令键 → 锚点（装配层用站位投影建索引，命中不了就返回 null）
 * @param nextId - 取稳定 id 的函数（装配层持有计数器，本层不持状态）
 */
export function planStageEffects(
  commands: readonly StageEffectCommand[],
  locate: (targetId: string) => StageAnchor | null,
  nextId: () => number,
): StageEffect[] {
  const effects: StageEffect[] = [];
  const emit = (
    kind: StageEffectKind,
    tone: StageEffectTone,
    from: [number, number, number],
    to: [number, number, number],
    scale = 1,
  ): void => {
    effects.push({ id: nextId(), kind, tone, from, to, duration: EFFECT_DURATIONS[kind], elapsed: 0, scale });
  };

  const anchors: StageAnchor[] = [];
  for (const command of commands) {
    const anchor = locate(command.targetId);
    if (anchor && !anchors.includes(anchor)) anchors.push(anchor);
  }

  for (const command of commands) {
    const anchor = locate(command.targetId);
    if (!anchor) continue;
    const magic = command.payload?.damageType === 'magic';

    if (ACT_ACTIONS.has(command.action)) {
      const opposite = pickOpposite(anchor, anchors);
      if (command.action === 'cast') {
        if (opposite) emit('projectile', 'magic', handOf(anchor), chestOf(opposite), 1);
        else emit('rune', 'magic', groundOf(anchor), groundOf(anchor), 1);
      } else {
        emit('slash', 'physical', handOf(anchor), handOf(anchor), opposite ? 1.1 : 0.9);
      }
      continue;
    }

    if (!REACT_ACTIONS.has(command.action)) continue;

    switch (command.action) {
      case 'hurt':
        if (hasAmount(command) || command.payload?.amount === undefined) {
          emit('impact', magic ? 'magic' : 'physical', chestOf(anchor), chestOf(anchor), 1);
        } else {
          emit('shield', 'shield', chestOf(anchor), chestOf(anchor), 0.9);
        }
        break;
      case 'crit_react':
        emit('crit_burst', 'crit', chestOf(anchor), chestOf(anchor), 1.3);
        break;
      case 'dot':
        emit('impact', 'magic', chestOf(anchor), chestOf(anchor), 0.7);
        break;
      case 'heal':
        emit('heal', 'heal', groundOf(anchor), groundOf(anchor), 1);
        break;
      case 'shield':
        emit('shield', 'shield', chestOf(anchor), chestOf(anchor), 1.05);
        break;
      case 'dodge':
        emit('dust', 'shadow', groundOf(anchor), groundOf(anchor), 0.85);
        break;
      case 'die':
        emit('dust', 'shadow', groundOf(anchor), groundOf(anchor), 1.25);
        break;
      case 'summon':
        emit('rune', 'magic', groundOf(anchor), groundOf(anchor), 1.15);
        break;
      default:
        break;
    }
  }

  if (commands.some(command => command.action === 'phase')) {
    const first = anchors[0];
    const origin: [number, number, number] = first ? groundOf(first) : [0, 0.04, 0];
    emit('stage_ring', 'crit', origin, origin, 1);
  }

  return effects;
}
