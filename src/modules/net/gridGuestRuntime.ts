/**
 * @fileoverview 队友侧探索协作运行时（N2）
 * @description 队友不持有网格、不裁决规则：本机只渲染房主下发的共享视图帧，点击相邻格
 *              上行揭示意图，并把自己那份收益写进**自己的**存档。
 *
 *              三条硬口径：
 *              1. **只认房主**：`explore_*` 帧只接受房主下发的，任何队友都没有广播权威；
 *              2. **收益落本地**：`owned` 的归属结果写自己的 character / inventory 并
 *                 `await persistCharacter()`，未落库即按 P21-052 口径标「未到账」；
 *              3. **不落 `char_exploration`**：共享副本是临时态，队友本机不产生探索存档
 *                 （个人经验金币物品已各自落档，副本结束即弃）。
 * @module net
 */
import { eventBus, GameEvents } from '../bus';
import { useCharacterStore } from '../character';
import { useInventoryStore } from '../inventory';
import { useNetGridStore } from './gridStore';
import { useNetRoomStore } from './roomStore';
import type { NetCellOutcomePayload, NetEnvelope } from './types';

/** 队友侧探索运行时句柄 */
export interface NetGridGuestRuntime {
  /** 释放：取消订阅、清共享视图（幂等） */
  dispose(): void;
  /** 上行「揭示相邻格」意图；本机门禁不通过（非相邻/已完成）时直接返回 false */
  reveal(x: number, y: number): boolean;
}

/**
 * 当前活跃的队友探索运行时
 *
 * 与战斗运行时同样的模块级单例口径：镜像弹窗拿不到 `useGameActions` 的局部变量。
 */
let activeGridGuestRuntime: NetGridGuestRuntime | null = null;

/** 取当前活跃的队友探索运行时（未在联机会话中返回 null） */
export function getActiveNetGridGuestRuntime(): NetGridGuestRuntime | null {
  return activeGridGuestRuntime;
}

/** 创建并启动队友侧探索运行时 */
export function createNetGridGuestRuntime(): NetGridGuestRuntime {
  const room = useNetRoomStore();
  const grid = useNetGridStore();
  const character = useCharacterStore();
  const inventory = useInventoryStore();

  let disposed = false;
  grid.setSelfUnitId(room.partyUnitId(room.selfId));

  // ==================== 归属结果落本地 ====================

  /**
   * 应用一份归属结果
   *
   * `owned=false` 只播报不落库（那是别人踩到的格子）；`owned=true` 时经验金币物品
   * 与伤害/恢复都作用于本机，探索中的致死与单机同口径由本机 `handleDeath` 收口。
   */
  async function applyOutcome(payload: NetCellOutcomePayload): Promise<void> {
    let persisted = true;
    if (payload.owned) {
      const expOk = payload.exp > 0 ? await character.gainExp(payload.exp) : true;
      const goldOk = payload.gold > 0 ? await character.gainGold(payload.gold) : true;
      for (const item of payload.items) {
        if (item.count <= 0) continue;
        // v1 取舍：队友背包满时装不下的部分由本机截断并提示，不折现（房主侧无法预知余量）
        const added = inventory.addItem(item.itemId, item.count);
        if (added < item.count) {
          eventBus.emit(GameEvents.NET_OUTCOME_PARTIAL, { itemName: item.itemName, added, expected: item.count });
        }
      }
      if (payload.restore) {
        await character.receiveHeal(character.maxHp);
        await character.changeMp(character.maxMana);
      } else if (payload.hpDelta < 0) {
        await character.takeDamage(-payload.hpDelta);
        if (character.hp <= 0) await character.handleDeath();
      } else if (payload.hpDelta > 0) {
        await character.receiveHeal(payload.hpDelta);
      }
      if (payload.manaDelta !== 0) await character.changeMp(payload.manaDelta);
      persisted = expOk && goldOk && (await character.persistCharacter());
    }
    grid.pushOutcome({ ...payload, persisted });
    eventBus.emit(GameEvents.NET_CELL_OUTCOME, { cellType: payload.cellType, owned: payload.owned });
  }

  // ==================== 下行分发 ====================

  function handleMessage(envelope: NetEnvelope, peerId: string): void {
    if (envelope.type !== 'explore_state' && envelope.type !== 'explore_delta' && envelope.type !== 'explore_event') {
      return;
    }
    // 共享网格的唯一权威是房主：队友转发的帧一律丢弃（星型拓扑本不该出现，防御性收口）
    if (!room.members.find(member => member.peerId === peerId)?.isHost) return;

    if (envelope.type === 'explore_state') {
      grid.applyState(envelope.payload);
      return;
    }
    if (envelope.type === 'explore_delta') {
      grid.applyDelta(envelope.payload);
      return;
    }
    // 归属结果按收件人逐个下发：不是发给我的（triggerPeerId 与份额都与我无关）就不处理
    if (envelope.payload.triggerPeerId !== room.selfId && !isShareForSelf(envelope.payload)) return;
    void applyOutcome(envelope.payload);
  }

  /**
   * 份额判定：均分口径下每个在场成员都会收到一份载荷，
   * 判定「这份是否该我落库」看是否带了属于我的份额或归属标记。
   */
  function isShareForSelf(payload: NetCellOutcomePayload): boolean {
    return payload.owned || payload.exp > 0 || payload.gold > 0;
  }

  const unsubscribe = room.subscribe(handleMessage);

  const runtime: NetGridGuestRuntime = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      grid.dispose();
      if (activeGridGuestRuntime === runtime) activeGridGuestRuntime = null;
    },
    reveal: (x, y) => {
      if (disposed || !grid.canReveal(x, y)) return false;
      return room.sendExploreIntent({ kind: 'reveal', x, y });
    }
  };
  activeGridGuestRuntime = runtime;
  return runtime;
}
