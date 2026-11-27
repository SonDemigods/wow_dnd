/**
 * 对战视角投影（N5 PvP，客侧渲染用）
 *
 * 对战在房主引擎里的真实布局是「房主在玩家侧、客侧玩家是敌方侧的一个化身单位」。
 * 客侧玩家看自己当然希望相反：**我在玩家侧、对手在敌方侧**。本模块做这个翻转投影，
 * 纯函数、不碰 store，客侧镜像 store 只做一次 computed 转发。
 *
 * 三个设计约束（对应设计稿 8.5 / 8.6）：
 * 1. **以 `actorId` 为唯一锚点**，不看数据在快照数组里的归属，也不引入 `side` 这类
 *    侧向协议字段——「谁在我方」一旦变成协议责任，双端语义就开始各自漂移。
 * 2. **不复制快照类型**：投影结果复用 `NetPartyMemberState` / `NetEnemyState`，
 *    客侧渲染组件因此与协作模式共用同一套血条 / 行动条渲染骨架。
 * 3. **不靠改写文案达成视角中立**：血条、归属徽标、谁在行动全部由 `actorId` 判定；
 *    文案侧只做一条代名词显示映射（引擎在房主侧产出的中文日志里的「你」指房主本人）。
 *
 * @module net
 */
import type { NetCombatLogEntry, NetCombatSnapshot, NetDuelOutcome, NetEnemyState, NetPartyMemberState } from './types';

/** 翻转后的对局视角 */
export interface NetDuelView {
  /** 我方单位（对战 v1 恒为「我这一个化身」；查不到时为空数组，渲染成等待态） */
  myUnits: NetPartyMemberState[];
  /** 对手单位（房主自身 + 其余敌方侧实体） */
  opponentUnits: NetEnemyState[];
}

/** 日志侧向 */
export type NetLogSide = 'self' | 'opponent' | 'system';

/** 日志条目的显示形态（侧向着色 + 代名词映射后的文案） */
export interface NetDuelLogView {
  side: NetLogSide;
  message: string;
}

/**
 * 把快照翻转投影成客侧视角
 *
 * 规则（全部按单位 ID 判定，不看数组归属）：
 * - `myUnitId` 命中的那个敌方单位（我的化身）→ 我方；
 * - 其余敌方单位 + `snapshot.self`（房主，锚点 `id === 'player'`）→ 对手侧；
 * - `snapshot.party` 在对战下应当为空；万一非空，按 ID 归类并显形（说明房主侧
 *   `syncPartyUnits` 没按对战语义空转）。
 */
export function projectDuelView(snapshot: NetCombatSnapshot, myUnitId: string): NetDuelView {
  const myUnits: NetPartyMemberState[] = [];
  const opponentUnits: NetEnemyState[] = [];

  for (const enemy of snapshot.enemies) {
    if (enemy.id === myUnitId) {
      myUnits.push({
        id: enemy.id,
        name: enemy.name,
        hp: enemy.hp,
        maxHp: enemy.maxHp,
        mana: enemy.mana ?? 0,
        maxMana: enemy.maxMana ?? 0,
        alive: enemy.alive
      });
      continue;
    }
    opponentUnits.push(enemy);
  }

  if (snapshot.self && snapshot.self.id !== myUnitId) {
    opponentUnits.push({
      id: snapshot.self.id,
      name: snapshot.self.name,
      icon: '',
      hp: snapshot.self.hp,
      maxHp: snapshot.self.maxHp,
      alive: snapshot.self.alive,
      mana: snapshot.self.mana,
      maxMana: snapshot.self.maxMana
    });
  }

  for (const member of snapshot.party) {
    if (member.id === myUnitId) {
      myUnits.push(member);
    } else {
      console.warn('[Net] 对战快照里出现了多余的队友单位，按对手侧渲染:', member.id);
      opponentUnits.push({
        id: member.id,
        name: member.name,
        icon: '',
        hp: member.hp,
        maxHp: member.maxHp,
        alive: member.alive,
        mana: member.mana,
        maxMana: member.maxMana
      });
    }
  }

  return { myUnits, opponentUnits };
}

/**
 * 判定一条日志属于哪一侧
 *
 * 只认 `actorId`：没有行动者的（系统播报、回合开始/结束）算 `system`，
 * 这样「谁在行动」的高亮完全不依赖中文文案内容。
 */
export function classifyLogSide(entry: Pick<NetCombatLogEntry, 'actorId'>, myUnitId: string): NetLogSide {
  const actorId = entry.actorId;
  if (!actorId || actorId === 'system') return 'system';
  if (actorId === myUnitId) return 'self';
  return 'opponent';
}

/**
 * 代名词显示映射（**仅显示层**，不改引擎产出的日志本身）
 *
 * 引擎日志是在房主侧生成的，其中的「你」指房主本人；对战客侧读到时应理解为「对手」。
 * 映射只有一条：`你 → 对手`。刻意不整句重写文案 —— 那需要把敌方行动链里的几十条
 * 中文模板改成中立视角，会同时波及 PvE 观感与既有断言，收益却只是文案口味。
 */
export function relocateLogMessage(message: string): string {
  return message.replace(/你/g, '对手');
}

/** 把一条日志整理成客侧显示形态 */
export function toDuelLogView(entry: NetCombatLogEntry, myUnitId: string): NetDuelLogView {
  return {
    side: classifyLogSide(entry, myUnitId),
    message: relocateLogMessage(entry.message)
  };
}

/** 对局结果 → 中文标题（面向玩家，双端共用；`win` 由房主视角取，客侧传入前应已取反） */
export function duelOutcomeTitle(outcome: NetDuelOutcome): string {
  if (outcome === 'win') return '对战胜利';
  if (outcome === 'lose') return '对战失败';
  if (outcome === 'interrupted') return '对战中断';
  return '对战平局';
}

/**
 * 对局结果 → 冒险日志文案（战绩条目，双端各记各的）
 *
 * 末尾固定注明「本局不计收益」：对战是友谊赛，不发放经验 / 金币 / 掉落，
 * 这条说明也是「日志里为什么没有收益行」的自解释。
 */
export function duelOutcomeLogText(outcome: NetDuelOutcome, opponentName: string, reason?: string): string {
  const title = outcome === 'win' ? `战胜了 ${opponentName}` : outcome === 'lose' ? `负于 ${opponentName}` : `与 ${opponentName} 战平`;
  const note = reason ? `${reason}，本局不计收益` : '本局不计收益';
  return `对战${title}（${note}）`;
}

/** 对局中断（对方离席 / 本机离房）的冒险日志文案 */
export function duelInterruptedLogText(opponentName: string): string {
  return `与 ${opponentName} 的对战因对方离开而中断（本局不计收益）`;
}

/**
 * 房主视角的战斗结果 → 对局结果
 *
 * `fled` 在对战下由「对手离席 → 房主主动结束对局」这条路径产生，对局结果本身
 * 不会被采用（该路径改记中断战绩），保留 `lose` 兜底只为让本函数对任意输入都有确定输出。
 */
export function duelOutcomeFromCombatResult(result: string): NetDuelOutcome {
  if (result === 'victory') return 'win';
  if (result === 'defeat') return 'lose';
  if (result === 'draw') return 'draw';
  return 'lose';
}

/**
 * 房主视角的对局结果 → 客侧视角
 *
 * `duel_result` 只有一个权威口径（房主视角：`win` = 房主胜），客侧渲染前必须取反，
 * 否则两个人看到的是同一句相反的结论。
 */
export function duelOutcomeForGuest(outcome: NetDuelOutcome): NetDuelOutcome {
  if (outcome === 'win') return 'lose';
  if (outcome === 'lose') return 'win';
  return outcome;
}

/** 对战中断原因（房主离席 / 本机离房等，统一一句中文） */
export const NET_DUEL_INTERRUPTED_REASON = '对方已离开，本局中断';

/**
 * 对局结束原因（提前于正常胜负判定收场时随 `duel_result.reason` 下发）
 *
 * 用「房主 / 客方」这对**视角中立**的角色词而不是「我方 / 对手」：战绩与结果横幅
 * 双端各记各的，同一句话两边都要读得通，取反责任不该落在文案上。
 */
export const NET_DUEL_END_REASONS = {
  guestSurrender: '客方投降',
  hostSurrender: '房主投降',
  guestTimeout: '客方连续两次回合超时判负',
  hostTimeout: '房主连续两次回合超时判负'
} as const;

