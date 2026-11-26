/**
 * @fileoverview 房主侧联机运行时（N1 战斗协作主战场）
 * @description 把「队友意图」接进既有战斗引擎，再把引擎产出广播回队友：
 *              意图校验 → 引擎执行 → 日志逐条下发 → 回合快照下发 → 按人结算下发。
 *
 *              房主权威（设计稿 2.2）：本文件是**唯一**执行战斗数值的地方，队友只发意图。
 *              因此这里的所有校验都按「网络报文不可信」处理，任一不过即回执
 *              `intent_reject`，绝不静默丢弃（否则队友端按钮会莫名无响应）。
 *
 *              生命周期：随房间激活而创建、随离房而 `dispose()`；未建房时本文件
 *              不会被 import 之外的任何路径执行。
 * @module net
 */
import { watch } from 'vue';
import { eventBus, GameEvents } from '../bus';
import { useCombatStore } from '../combat';
import type { CombatPartyUnit } from '../combat/types';
import { useCharacterStore } from '../character';
import { validateIntent } from './protocol';
import { createNetGridHostRuntime, type NetGridHostRuntime } from './gridHostRuntime';
import type {
  NetCombatLogEntry,
  NetCombatSnapshot,
  NetCombatOutcome,
  NetLootWire,
  NetEnvelope
} from './types';
import { useNetRoomStore, type NetMember } from './roomStore';

/** EventBus 分组（与 roomStore.dispose 的 clearGroup 同一组，一次清空） */
const GROUP = 'net';

/** 队友单位 ID 前缀（与 combat 侧 `party:` 口径一致） */
const PARTY_PREFIX = 'party:';

/**
 * 战斗中迟入者补发的日志尾巴条数
 *
 * 取「最近若干条」而不是整场日志：迟入者要的是看得懂当前战局的上下文，
 * 全量下发既撑爆 `snap` 通道也没有意义（镜像侧日志上限 200 条，本来就只保留尾巴）。
 */
const LOG_TAIL_LIMIT = 30;

/** 房主运行时句柄 */
export interface NetHostRuntime {
  /** 释放：取消订阅、清监听、停定时器（幂等） */
  dispose(): void;
}

/**
 * 由队友快照构造房主侧战斗单位
 *
 * 血量按开战快照满值起算：队友在来打这场战斗之前的HP不跨机同步（联机副本是
 * 「进洞即满状态」的协作口径），避免为同步半血而把角色存档结构牵引进协议。
 */
export function toPartyUnit(member: NetMember, unitId: string): CombatPartyUnit | null {
  const snap = member.character;
  if (!snap) return null;
  return {
    id: unitId,
    peerId: member.peerId,
    name: snap.name || member.nick,
    level: snap.level,
    stats: { ...snap.stats },
    hp: snap.attributes.maxHp,
    maxHp: snap.attributes.maxHp,
    mana: snap.attributes.maxMana,
    maxMana: snap.attributes.maxMana,
    physicalAttack: snap.attributes.physicalAttack,
    magicAttack: snap.attributes.magicAttack,
    physicalDefense: snap.attributes.physicalDefense,
    magicDefense: snap.attributes.magicDefense,
    speed: snap.stats.dex,
    critChance: snap.attributes.critChance,
    dodgeChance: snap.attributes.dodgeChance,
    skillIds: [...snap.skillIds],
    alive: true
  };
}

/** 创建并启动房主运行时 */
export function createNetHostRuntime(): NetHostRuntime {
  const room = useNetRoomStore();
  const combat = useCombatStore();
  const character = useCharacterStore();

  /** 已下发到的日志条数（增量下发的唯一游标） */
  let sentLogCount = 0;
  /** 等待队友行动的单位 ID */
  let awaitingUnitId = '';
  /** 回合超时代打定时器 */
  let turnTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  // ==================== 队友阵容同步 ====================

  /** 从成员表重建房主侧队友单位（战斗中不同步，避免覆盖战斗内 HP / 法力） */
  function syncPartyUnits(): void {
    if (combat.isInCombat) return;
    const units: CombatPartyUnit[] = [];
    for (const member of room.guestMembers) {
      const unit = toPartyUnit(member, room.partyUnitId(member.peerId));
      if (unit) units.push(unit);
    }
    combat.setPartyUnits(units);
  }

  // ==================== 快照与日志下发 ====================

  /** 把当前战斗状态投影成快照（字段白名单，避免整份引擎状态过网） */
  function buildSnapshot(): NetCombatSnapshot {
    // 房主自身单位取角色面板（战斗内 HP / 法力由 character store 单一权威持有）
    const self = {
      id: 'player',
      name: room.nick,
      hp: character.hp,
      maxHp: character.maxHp,
      mana: character.mana,
      maxMana: character.maxMana,
      alive: character.hp > 0
    };
    const party = combat.partyUnits.map(u => ({
      id: u.id,
      name: u.name,
      hp: u.hp,
      maxHp: u.maxHp,
      mana: u.mana,
      maxMana: u.maxMana,
      alive: u.alive && u.hp > 0
    }));
    const enemies = combat.enemies.map(e => ({
      id: e.id,
      name: e.name,
      icon: e.icon,
      hp: e.hp,
      maxHp: e.maxHp,
      alive: e.hp > 0
    }));
    return {
      phase: combat.combatResult ? ('ended' as const) : ('fighting' as const),
      turnCount: combat.turnCount,
      turnOwner: combat.currentTurnUnitId,
      initiativeOrder: [...combat.initiativeOrder],
      self,
      party,
      enemies,
      result: (combat.combatResult ?? null) as NetCombatOutcome | null
    };
  }

  function broadcastSnapshot(): void {
    if (!combat.isInCombat && !combat.combatResult) return;
    room.broadcastSnapshot(buildSnapshot());
  }

  /** 增量下发新产生的战斗日志（房主与队友看到同一中文日志流，设计稿验收 3） */
  /** 引擎日志 → 线格式日志条目（字段白名单，避免整条引擎日志过网） */
  function toLogEntry(index: number): NetCombatLogEntry | null {
    const item = combat.combatLogs[index];
    if (!item) return null;
    return {
      battleLogId: item.battleLogId,
      turn: item.turn,
      type: item.eventType,
      message: item.message,
      timestamp: item.timestamp
    };
  }

  function flushLogs(): void {
    const logs = combat.combatLogs;
    if (logs.length < sentLogCount) sentLogCount = 0;
    if (logs.length === sentLogCount) return;
    for (let i = sentLogCount; i < logs.length; i += 1) {
      const entry = toLogEntry(i);
      if (entry) room.broadcastCombatLog(entry);
    }
    sentLogCount = logs.length;
    broadcastSnapshot();
  }

  /**
   * 战斗中迟入（join-in-progress）的追平补发
   *
   * 快照给当前这一帧、日志给最近 N 条尾巴，两样都是**单点**下发给新来的那一位，
   * 不影响其他人。镜像侧是「快照覆盖 + 按 battleLogId 去重追加」，因此补发与后续
   * 正常流式下发天然幂等，不会有重复行。
   */
  function catchUpPeer(peerId: string): void {
    if (disposed) return;
    if (!combat.isInCombat && !combat.combatResult) return;
    if (!room.sendSnapshot(peerId, buildSnapshot())) return;
    const logs = combat.combatLogs;
    const from = Math.max(0, logs.length - LOG_TAIL_LIMIT);
    for (let i = from; i < logs.length; i += 1) {
      const entry = toLogEntry(i);
      if (entry) room.sendCombatLog(peerId, entry);
    }
  }

  // ==================== 队友回合 ====================

  function clearTurnTimer(): void {
    if (turnTimer === null) return;
    clearTimeout(turnTimer);
    turnTimer = null;
  }

  /** 结束等待（无论行动是否成立都要推进，否则先攻序停摆） */
  function finishPartyTurn(unitId: string, kind: 'defend' | 'skip'): void {
    clearTurnTimer();
    if (awaitingUnitId !== unitId) return;
    awaitingUnitId = '';
    combat.applyRemotePartyAction(unitId, { kind });
  }

  function beginPartyTurn(unitId: string): void {
    if (disposed) return;
    clearTurnTimer();
    awaitingUnitId = unitId;
    // 先发快照：队友端据此把 `isMyTurn` 点亮，否则要等自己发意图才有反馈
    broadcastSnapshot();
    const peerId = unitId.slice(PARTY_PREFIX.length);
    const member = room.members.find(m => m.peerId === peerId);
    if (!member || member.connectionState !== 'connected') {
      // 成员不存在或已判掉线：直接代打跳过。掉线判定本身已经静默了 10 秒，
      // 再把回合挂 30 秒等于全队干等（弱网下战斗不卡死，N3 验收项）；
      // 链路恢复后该队友会在下一轮先攻序里正常行动
      finishPartyTurn(unitId, 'skip');
      return;
    }
    turnTimer = setTimeout(() => {
      turnTimer = null;
      finishPartyTurn(unitId, 'defend');
    }, room.rules.turnTimeoutMs);
  }

  // ==================== 意图处理 ====================

  function handleIntent(envelope: NetEnvelope, peerId: string): void {
    if (envelope.type !== 'intent') return;
    const unitId = room.partyUnitId(peerId);
    const member = room.members.find(m => m.peerId === peerId);
    if (!member) {
      room.sendIntentReject(peerId, 'not_member', envelope.seq);
      return;
    }
    if (combat.currentTurnUnitId !== unitId) {
      room.sendIntentReject(peerId, 'not_your_turn', envelope.seq);
      return;
    }
    const check = validateIntent({
      payload: envelope.payload,
      unitId,
      skillIds: member.character?.skillIds ?? []
    });
    if (!check.ok) {
      room.sendIntentReject(peerId, check.code, envelope.seq);
      return;
    }
    clearTurnTimer();
    awaitingUnitId = '';
    const result = combat.applyRemotePartyAction(unitId, check.data);
    if (!result.success) {
      room.sendIntentReject(peerId, 'illegal_intent', envelope.seq);
    }
  }

  function handleMessage(envelope: NetEnvelope): void {
    if (envelope.type === 'intent') handleIntent(envelope, envelope.from);
  }

  // ==================== 结算下发 ====================

  /**
   * 按参与人数均分经验与金币，逐人下发
   *
   * 房主自己走既有的单机发奖链（`endCombat` 内已完成），这里**只**给队友下发，
   * 队友端各自落本地档。余数归房主（房主是发起方，也便于对账）。
   */
  function sendSettlements(result: string): void {
    const guests = room.guestMembers;
    if (guests.length === 0) return;
    const participants = guests.length + 1;
    const victory = result === 'victory';
    const exp = victory ? Math.floor(combat.expGained / participants) : 0;
    const gold = victory ? Math.floor(combat.goldGained / participants) : 0;
    const loot: NetLootWire[] = victory
      ? combat.combatLoot.map(entry => ({
          itemId: entry.itemId,
          itemName: entry.itemName,
          count: entry.amount
        }))
      : [];
    for (const guest of guests) {
      room.sendSettlement(guest.peerId, {
        combatId: combat.combatId,
        result: result as NetCombatOutcome,
        exp,
        gold,
        loot
      });
    }
  }

  // ==================== 接线 ====================

  const unsubscribe = room.subscribe(handleMessage);
  eventBus.onGroup(GROUP, GameEvents.NET_PARTY_TURN, ({ unitId }) => beginPartyTurn(unitId));
  // 队友链路就绪（首次入房 / 掉线后链路恢复都会走这里）：战斗中补发快照与日志尾巴。
  // 与探索侧 `NET_PEER_CONNECTED → sendExploreState` 是同一条「新人 / 归队即补全量」的路数
  eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, ({ peerId }) => catchUpPeer(peerId));
  eventBus.onGroup(GROUP, GameEvents.COMBAT_RESULT_FINALIZED, ({ result }) => {
    clearTurnTimer();
    awaitingUnitId = '';
    broadcastSnapshot();
    sendSettlements(result);
  });
  // 战斗状态机接线：
  // - 进入战斗：重置日志游标并下发初始快照（先攻序已由引擎在本轮同步建好，此刻不能改阵容）
  // - 离开战斗：按最新成员表重建队友单位，保证「战斗中途入房的队友」能在下一场进先攻序
  const stopCombatWatch = watch(
    () => combat.state,
    next => {
      if (next === 'fighting') {
        sentLogCount = 0;
        broadcastSnapshot();
        return;
      }
      syncPartyUnits();
    }
  );
  const stopLogWatch = watch(() => combat.combatLogs.length, () => flushLogs());
  const stopTurnWatch = watch(
    () => `${combat.turn}:${combat.turnCount}:${combat.currentTurnUnitId}`,
    () => {
      broadcastSnapshot();
    }
  );
  const stopMemberWatch = watch(
    () => room.members.map(m => `${m.peerId}|${m.nick}|${m.connectionState}`).join(','),
    () => syncPartyUnits()
  );

  syncPartyUnits();

  /**
   * N2 探索协作运行时（共享网格）
   *
   * 与战斗运行时同一生命周期、同一创建点：房主建房即同时持有「战斗裁决」与
   * 「网格裁决」两份权威，销毁房间时一起收口，避免「战斗运行时已销毁而网格仍在广播」。
   */
  const gridRuntime: NetGridHostRuntime = createNetGridHostRuntime();

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearTurnTimer();
      awaitingUnitId = '';
      unsubscribe();
      gridRuntime.dispose();
      // 监听器随运行时一并清理：同一房间生命周期内若只靠 roomStore.dispose 清空本组，
      // 「运行时销毁但房间仍在」的窗口里重复创建运行时就会累积监听（回合双份代打）
      eventBus.clearGroup(GROUP);
      stopCombatWatch();
      stopLogWatch();
      stopTurnWatch();
      stopMemberWatch();
      combat.setPartyUnits([]);
      sentLogCount = 0;
    }
  };
}
