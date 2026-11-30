/**
 * @fileoverview 队友侧联机运行时（N1 战斗协作）
 * @description 队友不跑引擎：上行只发意图，下行写只读镜像，结算写自己的本地档。
 *
 *              三条硬口径：
 *              1. **数值不落地计算**：本机 `combatStore` 在联机战斗期间保持 `idle`，
 *                 所有血条 / 日志来自 `mirrorStore`；
 *              2. **收益落本地**：收到结算后写自己的 character / inventory 并
 *                 `await persistCharacter()`，返回 false 即按 P21-052 口径显示「未到账」，
 *                 绝不宣称成功；
 *              3. **意图门禁与房主同判据**：本机也只在 `isMyTurn` 时发意图（省一次往返），
 *                 但房主侧仍会独立校验——本机门禁只是体验优化，不是安全边界。
 * @module net
 */
import { watch } from 'vue';
import { eventBus, GameEvents } from '../bus';
import { useCharacterStore } from '../character';
import { useInventoryStore } from '../inventory';
import { generateLogId, useLogStore } from '../log';
import { useNetMirrorStore } from './mirrorStore';
import { createNetGridGuestRuntime, type NetGridGuestRuntime } from './gridGuestRuntime';
import { duelInterruptedLogText, duelOutcomeForGuest, duelOutcomeLogText, NET_DUEL_INTERRUPTED_REASON } from './duelView';
import { useNetRoomStore } from './roomStore';
import type {
  NetCombatIntentKind,
  NetDuelResultPayload,
  NetEnvelope,
  NetSettlementPayload
} from './types';

/** 队友运行时句柄 */
export interface NetGuestRuntime {
  /** 释放：取消订阅、清镜像（幂等） */
  dispose(): void;
  /** 上普通攻击（对战无需目标：房主侧只有一个可达目标，由房主单点决定） */
  attack(targetId?: string): boolean;
  /** 上伤害型技能（同上，对战下 `targetId` 可不传） */
  castSkill(skillId: string, targetId?: string): boolean;
  /** 上防御姿态 */
  defend(): boolean;
  /** 上跳过回合 */
  skip(): boolean;
  /**
   * 投降（N6，仅对战）：房主在回合门禁**之前**受理，不受 `isMyTurn` 限制
   *
   * 只负责把意图发出去——判定与收场全在房主侧（房主权威），本机等 `duel_result` 下行。
   */
  surrender(): boolean;
  /**
   * 召唤宠物（N6 余项，仅对战且猎人/术士）：占本回合行动，门禁与房主四连对齐
   *
   * 本机门禁只做「是我方回合」这一层（省一次往返）；解锁集 / 存活宠物 / 重召冷却
   * 由房主按已验证面板裁决，被拒时按 `intent_reject` 回执提示，回合仍在我方手里。
   */
  summon(petId: string): boolean;
}

/**
 * 当前活跃的队友运行时
 *
 * 同一时刻只可能有一个联机会话，因此用模块级单例承载，让战斗镜像弹窗不必
 * 一路 props 接到运行时实例（组件也拿不到 useGameActions 的局部变量）。
 * 由 `createNetGuestRuntime` 写入、`dispose()` 清空，不对外暴露 setter。
 */
let activeGuestRuntime: NetGuestRuntime | null = null;

/** 取当前活跃的队友运行时（未在联机战斗客户端返回 null） */
export function getActiveGuestRuntime(): NetGuestRuntime | null {
  return activeGuestRuntime;
}

/** 创建并启动队友运行时 */
export function createNetGuestRuntime(): NetGuestRuntime {
  const room = useNetRoomStore();
  const mirror = useNetMirrorStore();
  const character = useCharacterStore();
  const inventory = useInventoryStore();

  let disposed = false;

  // ==================== 结算落本地 ====================

  /**
   * 把房主下发的收益写进本机存档
   *
   * `persisted` 取「三项写入是否都确认落库」：任一层返回 false 都不能显示成功
   * （P21-052 口径）。背包溢出单独提示但不否定经验金币——与单机掉落的处理一致。
   */
  async function applySettlement(payload: NetSettlementPayload): Promise<void> {
    const expOk = payload.exp > 0 ? await character.gainExp(payload.exp) : true;
    const goldOk = payload.gold > 0 ? await character.gainGold(payload.gold) : true;
    for (const entry of payload.loot) {
      if (entry.count <= 0) continue;
      inventory.addItem(entry.itemId, entry.count);
    }
    const persisted = await character.persistCharacter();
    const settled = expOk && goldOk && persisted;
    mirror.setSettlement(payload, settled);
    eventBus.emit(GameEvents.NET_SETTLEMENT_APPLIED, {
      result: payload.result,
      persisted: settled
    });
  }

  // ==================== 下行分发 ====================

  /**
   * 记一条战绩并点亮结算卡
   *
   * 房主下发的 `outcome` 是**房主视角**，先取反成本机视角再落文案与 UI。
   * 本局零收益，故**不调** `persistCharacter()`：没有角色数值变更，调它反而制造
   * 「已落库」的假象；`addLogEntry` 内部吞异常、调用方无从确证，因此 UI 文案一律用
   * 「战绩已记录（本机）」，`duelResultRecorded` 只表示「已提交写入」。
   */
  function recordDuelResult(payload: NetDuelResultPayload): void {
    // 已经记过账（例如房主离线时本机已按中断自记）就不再改写：一局一份战绩，
    // 重复下发或迟到结果不得覆盖已成立的本机判定
    if (mirror.duelResult) return;
    const mine = duelOutcomeForGuest(payload.outcome);
    const opponent = mirror.duelStart?.opponentName || '对手';
    void useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'combat',
      message: duelOutcomeLogText(mine, opponent, payload.reason),
      icon: 'game-icons:crossed-swords'
    });
    mirror.setDuelResult({ ...payload, outcome: mine }, true);
  }

  /**
   * 对手（房主）离线：本局按中断收场
   *
   * 中断**没有**下行可依赖（对方已经断开），因此由本机自己判定并记账，
   * 与房主侧各自记各的，不做二次协商（设计稿 8.4）。
   */
  function abortDuelLocally(): void {
    if (disposed || !mirror.isDuel || mirror.duelResult) return;
    const opponent = mirror.duelStart?.opponentName || '对手';
    void useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'combat',
      message: duelInterruptedLogText(opponent),
      icon: 'game-icons:crossed-swords'
    });
    mirror.setDuelResult(
      {
        combatId: mirror.duelStart?.combatId ?? '',
        outcome: 'interrupted',
        reason: NET_DUEL_INTERRUPTED_REASON
      },
      true
    );
  }

  function handleMessage(envelope: NetEnvelope, peerId: string): void {
    switch (envelope.type) {
      case 'combat_log':
        mirror.appendLog(envelope.payload);
        return;
      case 'combat_snapshot': {
        // 只在「本机从未收到任何下行」时重置镜像。不能再用「没有快照」当判据：
        // 战斗中迟入时房主先发快照、再补日志尾巴，两条通道各自独立，尾巴完全可能先落地，
        // 那时 begin() 会把刚补到的尾巴清空，迟入者反而少看了几行日志
        if (!mirror.hasContent) mirror.begin();
        mirror.setMyUnitId(room.partyUnitId(room.selfId));
        mirror.applySnapshot(envelope.payload);
        eventBus.emit(GameEvents.NET_COMBAT_SNAPSHOT, { turnCount: envelope.payload.turnCount });
        return;
      }
      case 'combat_settlement':
        // 只接受房主下发的结算：任何队友都没有发结算的权威
        if (!room.members.find(m => m.peerId === peerId)?.isHost) return;
        void applySettlement(envelope.payload);
        return;
      case 'duel_start': {
        if (!room.members.find(m => m.peerId === peerId)?.isHost) return;
        // 与快照同一套路：只在「本机从未收到任何下行」时重置，避免抹掉先落地的日志尾巴
        if (!mirror.hasContent) mirror.begin();
        mirror.beginDuel(envelope.payload);
        return;
      }
      case 'duel_result': {
        if (!room.members.find(m => m.peerId === peerId)?.isHost) return;
        recordDuelResult(envelope.payload);
        return;
      }
      default:
        // 房主侧报文（intent_reject 已在 roomStore 处理）与非战斗报文不在此层职责内
    }
  }

  const unsubscribe = room.subscribe(handleMessage);

  /**
   * 房主链路断开即按中断收场
   *
   * 房主是对战唯一的数值权威，链路一断本机连意图都发不出去，对局不可能继续。
   * 这里用 watch 成员状态而不是监听 `NET_PEER_LEFT`：本运行时目前不占 EventBus 分组，
   * 再挂一个 `onGroup('net')` 监听就得在 dispose 里清整组，反会把 roomStore 的监听带走。
   */
  const stopHostWatch = watch(
    () => room.members.find(m => m.isHost)?.connectionState ?? '',
    state => {
      if (state === 'disconnected') abortDuelLocally();
    }
  );

  /**
   * 我方回合的倒计时（N6，本地起算）
   *
   * 时限值取握手已协商的 `rules.turnTimeoutMs`（与房主代打定时器同源），倒计时
   * 从「快照把回合翻到我头上」那一刻本地起算——`snap` 通道可丢帧，靠网络逐秒同步
   * 反而会抖；房主侧代打的权威时刻不受本机显示影响。
   */
  let turnCountdown: ReturnType<typeof setInterval> | null = null;
  function stopTurnCountdown(): void {
    if (turnCountdown === null) return;
    clearInterval(turnCountdown);
    turnCountdown = null;
  }
  const stopTurnCountdownWatch = watch(
    () => `${mirror.active}|${mirror.isMyTurn}|${mirror.snapshot?.turnCount ?? 0}`,
    () => {
      stopTurnCountdown();
      const total = room.rules.turnTimeoutMs;
      if (!mirror.isMyTurn || !(total > 0)) {
        mirror.setTurnRemainMs(-1);
        return;
      }
      const deadline = Date.now() + total;
      mirror.setTurnRemainMs(total);
      turnCountdown = setInterval(() => {
        const left = deadline - Date.now();
        if (left <= 0) {
          mirror.setTurnRemainMs(0);
          stopTurnCountdown();
          return;
        }
        mirror.setTurnRemainMs(left);
      }, 1000);
    }
  );

  // N2：共享网格运行时与战斗运行时同生命周期（入房即两份镜像同时开始接收）
  const gridRuntime: NetGridGuestRuntime = createNetGridGuestRuntime();

  // ==================== 上行意图 ====================

  function sendIntent(kind: NetCombatIntentKind, extra?: { targetId?: string; skillId?: string; petId?: string }): boolean {
    if (disposed || !mirror.isMyTurn) return false;
    return room.sendIntent({ unitId: mirror.myUnitId, kind, ...extra });
  }

  const runtime: NetGuestRuntime = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      stopHostWatch();
      stopTurnCountdownWatch();
      stopTurnCountdown();
      gridRuntime.dispose();
      mirror.reset();
      if (activeGuestRuntime === runtime) activeGuestRuntime = null;
    },
    attack: targetId => sendIntent('attack', { targetId }),
    castSkill: (skillId, targetId) => sendIntent('skill', { skillId, targetId }),
    defend: () => sendIntent('defend'),
    skip: () => sendIntent('skip'),
    // N6 余项：召唤与普通意图同门禁（我方回合才可发）；被拒后回合仍在，可改走其他行动
    summon: petId => sendIntent('summon', { petId }),
    // 投降不受 `isMyTurn` 限制（房主侧同样在回合门禁前受理），但必须是对局中且未分胜负
    surrender(): boolean {
      if (disposed || !mirror.isDuel || mirror.duelResult) return false;
      return room.sendIntent({ unitId: mirror.myUnitId, kind: 'surrender' });
    }
  };
  activeGuestRuntime = runtime;
  return runtime;
}
