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
import { projectDuelView, toDuelLogView } from './duelView';
import type { NetDuelLogView, NetDuelView } from './duelView';
import type {
  NetCombatLogEntry,
  NetCombatSnapshot,
  NetDuelResultPayload,
  NetDuelStartPayload,
  NetEnemyState,
  NetSettlementPayload
} from './types';

/** 日志尾巴上限（弱网下房主可能连续下发上百条，超出后丢弃最早的） */
const LOG_LIMIT = 200;

/**
 * 队友单位 ID 前缀（与房主运行时 `PARTY_PREFIX`、快照 `turnOwner` 同一口径）
 *
 * 本 Store 需要它反解「我是谁」（`myUnitId` = `party:<peerId>`），
 * 用来把协作快照里的队友宠物分成「我的」与「队友的」。
 */
const PARTY_UNIT_PREFIX = 'party:';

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

  // -------------------- 对战（N5） --------------------

  /**
   * 是否处于对战对局中
   *
   * 为真时 UI 的数据源从 `members` / `enemies` 切到 `view`（视角翻转投影）：
   * 客侧玩家在房主引擎里是**敌方侧**化身，不做翻转就会看到自己在对手位置。
   */
  const isDuel = ref(false);
  /**
   * 本机是否以观战身份观看（N6 余项）
   *
   * 观战运行时创建时置真、`reset`（离席）清除；**不随 `begin()` 重置**——
   * 观战席位是跨场的身份位，不是单场战斗状态。为真时镜像永远不做视角翻转
   * （没有「我方」），UI 以「房主侧 / 对手侧」中立分区、行动区整体不渲染。
   */
  const spectator = ref(false);
  /** 开局通知原文（含对手名 / 等级 / 禁用规则徽标 / 技能白名单） */
  const duelStart = ref<NetDuelStartPayload | null>(null);
  /** 对局结果（null 表示尚未分出胜负） */
  const duelResult = ref<NetDuelResultPayload | null>(null);
  /**
   * 战绩是否已提交写入
   *
   * 只表示「已调用写入」，不表示「已确证落库」：`addLogEntry` 返回 void 且内部吞异常，
   * 调用方无从判定。本局零收益故客侧**不调** `persistCharacter()`（没有角色数值变更，
   * 调它反而制造「已落库」的假象）。因此 UI 文案一律用「战绩已记录（本机）」，
   * 不得写成「已保存 / 已到账」。
   */
  const duelResultRecorded = ref(false);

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

  /**
   * 对战视角（仅 `isDuel` 为真时有意义）
   *
   * 由 `projectDuelView` 以 `actorId` 为锚点做翻转，返回形状与 `members`/`enemies`
   * 同构，故渲染组件只需切换数据源、不需第二套血条 / 行动条骨架。
   */
  const view = computed<NetDuelView>(() => {
    const snap = snapshot.value;
    if (!isDuel.value || !snap) return { myUnits: [], opponentUnits: [], myPetUnits: [] };
    return projectDuelView(snap, myUnitId.value);
  });
  /** 对战日志（侧向判定 + 代名词映射后的显示形态） */
  const duelLogs = computed<NetDuelLogView[]>(() =>
    logs.value.map(entry => toDuelLogView(entry, myUnitId.value))
  );
  /** 对战可用技能 ID（开局通知下发，与房主意图白名单同源） */
  const duelSkillIds = computed<string[]>(() => duelStart.value?.skillIds ?? []);

  // -------------------- 协作宠物（N6 收尾） --------------------

  /**
   * 本机的 peerId（协作）
   *
   * 协作下本端单位 ID 是 `party:<peerId>`，反解即得；对战（化身 ID）与未开战返回空串。
   */
  const selfPeerId = computed(() =>
    myUnitId.value.startsWith(PARTY_UNIT_PREFIX) ? myUnitId.value.slice(PARTY_UNIT_PREFIX.length) : ''
  );

  /**
   * 协作快照里的宠物分区
   *
   * 协作快照的敌人条目混着队友宠物（房主引擎里宠物与野怪同库同列，靠
   * `pet.ownerPeerId` 辨认）：它们既不能被 AI 打、也被房主侧守卫禁止误伤，
   * 因此镜像必须把它们从「敌方」区摘出来——我的渲染在我方宠物位并参与
   * 「场上是否已有我的宠」的召唤入口判据，队友的只做只读展示。
   *
   * 对战不走这里（由 `view` 的视角翻转承担），观战 `selfPeerId` 为空即全部归队友，
   * 恰好是「只读、不可召唤」的正确形态。
   */
  const coopPets = computed<{ mine: NetEnemyState[]; allies: NetEnemyState[] }>(() => {
    const mine: NetEnemyState[] = [];
    const allies: NetEnemyState[] = [];
    if (isDuel.value) return { mine, allies };
    const self = selfPeerId.value;
    for (const enemy of enemies.value) {
      if (!enemy.pet) continue;
      if (self && enemy.pet.ownerPeerId === self) mine.push(enemy);
      else allies.push(enemy);
    }
    return { mine, allies };
  });

  /**
   * 协作可选目标（敌方列表减去宠物）
   *
   * 与房主引擎的 `attackableEnemies` 同一口径的**展示侧**镜像：本机若把宠物当目标
   * 上报，房主会以 `illegal_intent` 拒绝（回合保留），不如一开始就不让它被点中。
   */
  const attackableEnemies = computed<NetEnemyState[]>(() => {
    if (isDuel.value) return enemies.value;
    const petIds = new Set(enemies.value.filter(entry => entry.pet).map(entry => entry.id));
    if (petIds.size === 0) return enemies.value;
    return enemies.value.filter(entry => !petIds.has(entry.id));
  });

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
    isDuel.value = false;
    duelStart.value = null;
    duelResult.value = null;
    duelResultRecorded.value = false;
  }

  /**
   * 进入对战对局（收到 `duel_start` 时调用）
   *
   * 同时完成三件事：标记对战语义、写入本端单位 ID（化身 id，使 `isMyTurn`
   * 零改动即正确）、重置上一场对局的结果与战绩状态。
   */
  function beginDuel(payload: NetDuelStartPayload): void {
    isDuel.value = true;
    duelStart.value = payload;
    duelResult.value = null;
    duelResultRecorded.value = false;
    myUnitId.value = payload.myUnitId;
    active.value = true;
  }

  /** 收到对局结果（`recorded` 表示战绩是否已提交写入，见 `duelResultRecorded` 注释） */
  function setDuelResult(payload: NetDuelResultPayload | null, recorded: boolean = false): void {
    duelResult.value = payload;
    duelResultRecorded.value = !!payload && recorded;
    if (payload) active.value = false;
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
    isDuel.value = false;
    spectator.value = false;
    duelStart.value = null;
    duelResult.value = null;
    duelResultRecorded.value = false;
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
    isDuel,
    spectator,
    duelStart,
    duelResult,
    duelResultRecorded,
    // 计算属性
    isMyTurn,
    isFinished,
    enemies,
    members,
    view,
    duelLogs,
    duelSkillIds,
    selfPeerId,
    coopPets,
    attackableEnemies,
    turnCount,
    hasContent,
    // 动作
    applySnapshot,
    appendLog,
    appendLogs,
    setMyUnitId,
    begin,
    beginDuel,
    setDuelResult,
    setSettlement,
    setTurnRemainMs,
    reset
  };
});

/** Store 实例类型 */
export type NetMirrorStoreInstance = ReturnType<typeof useNetMirrorStore>;
