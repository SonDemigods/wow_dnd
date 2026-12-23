/**
 * @fileoverview 观战侧运行时（N6 余项）
 * @description 观战者是**只读席位**：不进 `guestMembers`、不参与战斗注入 / 开局门禁 /
 *              结算（房主侧全部自动绕开），本机也不产生任何上行。本运行时只做三件事：
 *              喂只读镜像（快照 + 日志）、收观战口径的对局横幅与结果、房主断链收口。
 *
 *              与队友运行时的三点关键差异：
 *              1. **不 `beginDuel`、不设 `myUnitId`**：观战没有「我方」，
 *                 `isMyTurn` 恒假、`view` 不翻转，UI 以「房主侧 / 对手侧」中立分区；
 *              2. **结果不取反**：观战帧 `outcome` 恒房主视角（载荷带 `spectator: true`
 *                 显式标记），渲染走 `duelOutcomeTitleForSpectator` 中立词；
 *              3. **无战绩、无结算、无倒计时**：观战不落任何本机账目。
 * @module net
 */
import { watch } from 'vue';
import { eventBus, GameEvents } from '../bus';
import { useNetMirrorStore } from './mirrorStore';
import { NET_DUEL_INTERRUPTED_REASON } from './duelView';
import { useNetRoomStore } from './roomStore';
import type { NetEnvelope } from './types';

/** 观战运行时句柄（观战无任何上行动作，只有生命周期） */
export interface NetSpectatorRuntime {
  /** 释放：取消订阅、清镜像（幂等） */
  dispose(): void;
}

/**
 * 当前活跃的观战运行时
 *
 * 与队友运行时同一单例套路：同一时刻只可能有一个联机会话，组件侧
 * （战斗镜像弹窗）不必经 props 拿实例。由 `createNetSpectatorRuntime`
 * 写入、`dispose()` 清空。
 */
let activeSpectatorRuntime: NetSpectatorRuntime | null = null;

/** 取当前活跃的观战运行时（未在观战时返回 null） */
export function getActiveNetSpectatorRuntime(): NetSpectatorRuntime | null {
  return activeSpectatorRuntime;
}

/** 创建并启动观战运行时 */
export function createNetSpectatorRuntime(): NetSpectatorRuntime {
  const room = useNetRoomStore();
  const mirror = useNetMirrorStore();

  let disposed = false;
  // 观战身份位：跨场的席位属性，reset（离席）才清，见 mirrorStore.spectator 注释
  mirror.spectator = true;

  function handleMessage(envelope: NetEnvelope, peerId: string): void {
    switch (envelope.type) {
      case 'combat_log':
        mirror.appendLog(envelope.payload);
        return;
      case 'combat_snapshot': {
        // 与队友侧同一套路：只在「本机从未收到任何下行」时重置镜像，
        // 避免迟入追平时抹掉先落地的日志尾巴
        if (!mirror.hasContent) mirror.begin();
        // 刻意不调 setMyUnitId：观战没有「我方单位」，isMyTurn 恒假
        mirror.applySnapshot(envelope.payload);
        eventBus.emit(GameEvents.NET_COMBAT_SNAPSHOT, { turnCount: envelope.payload.turnCount });
        return;
      }
      case 'duel_start': {
        // 只接受房主下发的**观战帧**：选手帧的 myUnitId 语义与观战无关，保守忽略
        if (!room.members.find(m => m.peerId === peerId)?.isHost) return;
        if (envelope.payload.spectator !== true) return;
        if (!mirror.hasContent) mirror.begin();
        // 只存横幅原文（对手名 / 等级 / 禁用规则徽标），不走 beginDuel：
        // 不置 isDuel、不设 myUnitId，镜像永远不做视角翻转
        mirror.duelStart = envelope.payload;
        return;
      }
      case 'duel_result': {
        if (!room.members.find(m => m.peerId === peerId)?.isHost) return;
        if (envelope.payload.spectator !== true) return;
        // 一局一份结果：迟到 / 重复下发不得覆盖已成立的判定
        if (mirror.duelResult) return;
        // outcome 保持房主视角原值，UI 经 duelOutcomeTitleForSpectator 渲染中立词；
        // recorded 恒假——观战不记战绩
        mirror.setDuelResult({ ...envelope.payload, spectator: true }, false);
        return;
      }
      default:
        // 结算定向不含观战（房主侧不向观战发 settlement），聊天/成员表由 roomStore 处理
    }
  }

  const unsubscribe = room.subscribe(handleMessage);

  /**
   * 房主链路断开即按中断收场（只收横幅，不记任何本机账目）
   *
   * 与队友侧同一动机：房主离线没有下行可依赖，本机自己判定；差别在观战
   * 无战绩可记，只需让结果横幅从中立口径出现。
   */
  function abortLocally(): void {
    if (disposed || !mirror.duelStart || mirror.duelResult) return;
    mirror.setDuelResult(
      {
        combatId: mirror.duelStart.combatId ?? '',
        outcome: 'interrupted',
        reason: NET_DUEL_INTERRUPTED_REASON,
        spectator: true
      },
      false
    );
  }

  const stopHostWatch = watch(
    () => room.members.find(m => m.isHost)?.connectionState ?? '',
    state => {
      if (state === 'disconnected') abortLocally();
    }
  );

  const runtime: NetSpectatorRuntime = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      stopHostWatch();
      mirror.reset();
      if (activeSpectatorRuntime === runtime) activeSpectatorRuntime = null;
    }
  };
  activeSpectatorRuntime = runtime;
  return runtime;
}
