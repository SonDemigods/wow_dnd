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
import { eventBus, GameEvents } from '../bus';
import { useCharacterStore } from '../character';
import { useInventoryStore } from '../inventory';
import { useNetMirrorStore } from './mirrorStore';
import { createNetGridGuestRuntime, type NetGridGuestRuntime } from './gridGuestRuntime';
import { useNetRoomStore } from './roomStore';
import type {
  NetCombatIntentKind,
  NetEnvelope,
  NetSettlementPayload
} from './types';

/** 队友运行时句柄 */
export interface NetGuestRuntime {
  /** 释放：取消订阅、清镜像（幂等） */
  dispose(): void;
  /** 上普通攻击 */
  attack(targetId: string): boolean;
  /** 上伤害型技能 */
  castSkill(skillId: string, targetId: string): boolean;
  /** 上防御姿态 */
  defend(): boolean;
  /** 上跳过回合 */
  skip(): boolean;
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
      default:
        // 房主侧报文（intent_reject 已在 roomStore 处理）与非战斗报文不在此层职责内
    }
  }

  const unsubscribe = room.subscribe(handleMessage);

  // N2：共享网格运行时与战斗运行时同生命周期（入房即两份镜像同时开始接收）
  const gridRuntime: NetGridGuestRuntime = createNetGridGuestRuntime();

  // ==================== 上行意图 ====================

  function sendIntent(kind: NetCombatIntentKind, extra?: { targetId?: string; skillId?: string }): boolean {
    if (disposed || !mirror.isMyTurn) return false;
    return room.sendIntent({ unitId: mirror.myUnitId, kind, ...extra });
  }

  const runtime: NetGuestRuntime = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      gridRuntime.dispose();
      mirror.reset();
      if (activeGuestRuntime === runtime) activeGuestRuntime = null;
    },
    attack: targetId => sendIntent('attack', { targetId }),
    castSkill: (skillId, targetId) => sendIntent('skill', { skillId, targetId }),
    defend: () => sendIntent('defend'),
    skip: () => sendIntent('skip')
  };
  activeGuestRuntime = runtime;
  return runtime;
}
