/**
 * @fileoverview 远程战斗只读镜像 Store（队友侧）
 * @description 队友不跑战斗引擎，本机 `combatStore` 在联机战斗期间保持 `idle`。
 *              本 Store 承载房主下发的**回合快照 + 日志流**，作为队友侧战斗 UI 的
 *              唯一数据源（设计稿 1.2 问题 2：战斗 UI 与本机 combatStore 深绑定）。
 *
 *              口径：
 *              - 只读镜像：本 Store 不接受 UI 写入，只有 guestRuntime 会写；
 *              - 快照覆盖式更新（晚到成员以最新快照追平），日志**增量追加**并按
 *                `battleLogId` 去重（`snap` 通道可跳序，日志与快照到达顺序不保证一致）；
 *              - 战斗结束不清空：保留最后一帧供结算面板展示，下一次战斗开始时才重置。
 * @module net
 */
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { NetCombatLogEntry, NetCombatSnapshot, NetSettlementPayload } from './types';

/** 日志尾巴上限（弱网下房主可能连续下发上百条，超出后丢弃最早的） */
const LOG_LIMIT = 200;

export const useNetMirrorStore = defineStore('netMirror', () => {
  // ==================== 状态 ====================

  /** 是否处于远程战斗中（UI 据此切换数据源：本机 combatStore ↔ 本镜像） */
  const active = ref(false);
  /** 最新回合快照（覆盖式） */
  const snapshot = ref<NetCombatSnapshot | null>(null);
  /** 日志流（增量追加） */
  const logs = ref<NetCombatLogEntry[]>([]);
  /** 本机收到的结算（到账成功后保留，供结算面板展示） */
  const settlement = ref<NetSettlementPayload | null>(null);
  /** 结算是否已确认落库（P21-052 口径：false 时 UI 必须显示「未到账」而非成功） */
  const settlementPersisted = ref(false);
  /** 本端单位 ID（`party:<selfId>`，由 guestRuntime 在开战时写入） */
  const myUnitId = ref('');
  /** 回合剩余毫秒（房主下发的超时倒计时，-1 表示房主未下发） */
  const turnRemainMs = ref(-1);

  // ==================== 计算属性 ====================

  /** 是否轮到本机行动 */
  const isMyTurn = computed(
    () => active.value && !!snapshot.value && snapshot.value.turnOwner === myUnitId.value
  );
  /** 战斗是否已出结果 */
  const isFinished = computed(() => snapshot.value?.phase === 'ended');
  /** 敌人列表（存活优先展示，保持房主下发的原始顺序） */
  const enemies = computed(() => snapshot.value?.enemies ?? []);
  /** 参战成员（含房主与已阵亡队友，供血条条渲染） */
  const members = computed<NetCombatSnapshot['party']>(() => {
    const snap = snapshot.value;
    if (!snap) return [];
    return [snap.self, ...snap.party];
  });
  /** 回合数 */
  const turnCount = computed(() => snapshot.value?.turnCount ?? 0);
  /** 是否有任何可展示内容 */
  const hasContent = computed(() => snapshot.value !== null || logs.value.length > 0);

  // ==================== 动作 ====================

  /** 应用一帧快照（覆盖） */
  function applySnapshot(next: NetCombatSnapshot): void {
    snapshot.value = next;
    active.value = next.phase !== 'ended';
    turnRemainMs.value = -1;
  }

  /**
   * 追加一条日志
   * @returns 是否实际写入（重复下发返回 false）
   */
  function appendLog(entry: NetCombatLogEntry): boolean {
    if (logs.value.some(item => item.battleLogId === entry.battleLogId)) return false;
    logs.value = [...logs.value, entry].slice(-LOG_LIMIT);
    return true;
  }

  /** 批量追加日志 */
  function appendLogs(entries: readonly NetCombatLogEntry[]): void {
    for (const entry of entries) appendLog(entry);
  }

  /** 设置本端单位 ID */
  function setMyUnitId(unitId: string): void {
    myUnitId.value = unitId;
  }

  /** 标记进入远程战斗（新一场开始时调用，清空上一场的日志与快照） */
  function begin(): void {
    active.value = true;
    snapshot.value = null;
    logs.value = [];
    settlement.value = null;
    settlementPersisted.value = false;
    turnRemainMs.value = -1;
  }

  /** 收到结算 */
  function setSettlement(payload: NetSettlementPayload | null, persisted: boolean): void {
    settlement.value = payload;
    settlementPersisted.value = persisted;
    if (payload) active.value = false;
  }

  /** 设置回合倒计时（-1 表示无） */
  function setTurnRemainMs(value: number): void {
    turnRemainMs.value = value;
  }

  /** 结束远程战斗并清空镜像（离房 / 主动关闭结算面板时调用） */
  function reset(): void {
    active.value = false;
    snapshot.value = null;
    logs.value = [];
    settlement.value = null;
    settlementPersisted.value = false;
    myUnitId.value = '';
    turnRemainMs.value = -1;
  }

  return {
    // 状态
    active,
    snapshot,
    logs,
    settlement,
    settlementPersisted,
    myUnitId,
    turnRemainMs,
    // 计算属性
    isMyTurn,
    isFinished,
    enemies,
    members,
    turnCount,
    hasContent,
    // 动作
    applySnapshot,
    appendLog,
    appendLogs,
    setMyUnitId,
    begin,
    setSettlement,
    setTurnRemainMs,
    reset
  };
});

/** Store 实例类型 */
export type NetMirrorStoreInstance = ReturnType<typeof useNetMirrorStore>;
