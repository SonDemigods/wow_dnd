/**
 * @fileoverview 联机房间 Store（房主权威状态机 + 报文收发中枢）
 * @description 承载房间阶段、成员表、邀请连接码、心跳与掉线判定，并完成信封的解析、
 *              去重、成员绑定，再分发给订阅者（`hostRuntime` / `guestRuntime`）与 EventBus。
 *
 *              拓扑与权威（设计稿 3.1 / 3.3）：
 *              - 星型：只有「房主 ↔ 队友」链路，队友之间不直连；成员表由房主广播
 *              - 房主是成员表与规则的唯一权威，队友侧按 `room_state` 覆盖本地视图
 *              - 对等身份 `peerId` 由 `hello` / `hello_ack` 报文携带并与本地链路绑定
 *
 *              零侵入：不建房 / 不加房时本 Store 只有若干 ref 初值，
 *              **不建任何链路、不起任何定时器、不加载 WebRTC 代码**（第六章验收 1）。
 * @module net
 */
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { eventBus, GameEvents } from '../bus';
import {
  NET_DEFAULT_RULES,
  NET_DEFAULT_STUN,
  NET_ERROR_MESSAGES,
  NET_HEARTBEAT_INTERVAL_MS,
  NET_AVATAR_UNIT_PREFIX,
  NET_MAX_MEMBERS,
  NET_MAX_SPECTATORS,
  NET_PVP_MAX_MEMBERS,
  NET_PEER_EVICT_MS,
  NET_PEER_TIMEOUT_MS,
  NET_PROTOCOL_VERSION,
  type NetByePayload,
  type NetChannel,
  type NetCharacterSnapshot,
  type NetChatPayload,
  type NetCombatLogEntry,
  type NetCombatSnapshot,
  type NetCellOutcomePayload,
  type NetConnectionState,
  type NetDuelResultPayload,
  type NetDuelStartPayload,
  type NetEnvelope,
  type NetEnvelopeBase,
  type NetErrorCode,
  type NetExploreDeltaPayload,
  type NetExploreIntent,
  type NetExploreStatePayload,
  type NetHelloAckPayload,
  type NetHelloPayload,
  type NetHeartbeatPayload,
  type NetIntentWire,
  type NetMemberWire,
  type NetMessageKind,
  type NetMessagePayloadMap,
  type NetResult,
  type NetRoomMode,
  type NetRoomPhase,
  type NetRoomRules,
  type NetRoomStatePayload,
  type NetSettlementPayload,
  type NetTurnConfig
} from './types';
import {
  asByeErrorCode,
  createDeduper,
  createPeerId,
  createRoomId,
  createSequencer,
  decodeConnectCode,
  encodeConnectCode,
  encodeEnvelope,
  parseEnvelope,
  validateHello,
  type NetDeduper,
  type NetSequencer
} from './protocol';
import type { NetPeerSession, NetSessionFactory, NetSessionOptions, NetSignal } from './transport';

// ============================================================================
// 对外数据结构
// ============================================================================

/** 房主侧的一条访客邀请（每个访客一条独立 offer 码，各自粘贴应答） */
export interface NetInvite {
  /** 邀请标识（房主本地生成） */
  id: string;
  /** 待复制给对方的连接码（offer） */
  code: string;
  /** 邀请状态 */
  state: 'pending' | 'connected' | 'failed';
  /** 失败原因文案（`failed` 时有值） */
  error: string | null;
  /** 创建时间戳 */
  createdAt: number;
}

/** 成员在线状态（UI 投影） */
export interface NetMember {
  peerId: string;
  nick: string;
  isHost: boolean;
  isSelf: boolean;
  connectionState: NetConnectionState;
  /** 最近一次收到该成员任意报文的时间戳（心跳超时判定的唯一依据） */
  lastSeen: number;
  /** 估算往返延迟（毫秒），-1 表示尚未测得 */
  latency: number;
  character: NetCharacterSnapshot | null;
  /**
   * 是否观战者（N6 余项）
   *
   * 只读成员：不进 `guestMembers`（战斗注入 / 开局门禁 / 结算定向都只看
   * 非观战队友），席位独立于战斗容量。缺省按 `false`（旧报文不会有该位）。
   */
  spectator?: boolean;
}

/** 联机聊天记录 */
export interface NetChatEntry {
  id: string;
  peerId: string;
  nick: string;
  text: string;
  /** 是否本机发出 */
  self: boolean;
  timestamp: number;
}

/** 面向 UI 的错误提示（文案单源来自 `NET_ERROR_MESSAGES`） */
export interface NetErrorNotice {
  code: NetErrorCode;
  message: string;
  at: number;
}

/**
 * 报文订阅回调
 *
 * net 模块**内部**通路：EventBus 载荷按项目口径只带最小信号，而运行时（房主侧要执行
 * 意图、队友侧要写镜像）必须拿到完整载荷，因此在本 Store 上开一条订阅口，
 * 不走 EventBus，避免把业务对象塞进事件载荷（P17-029 口径）。
 */
export type NetMessageHandler = (envelope: NetEnvelope, peerId: string) => void;

/** 聊天区上限（超出丢弃最早的，避免长会话内存无界增长） */
const CHAT_LIMIT = 100;

/** EventBus 分组名（dispose 一次性清空） */
const GROUP = 'net';

/** 战斗与探索类报文类型（不入 Store 状态，只透传给订阅者） */
const PASSTHROUGH_TYPES: readonly NetMessageKind[] = [
  'intent',
  'combat_log',
  'combat_snapshot',
  'combat_settlement',
  'explore_intent',
  'explore_state',
  'explore_delta',
  'explore_event',
  'duel_start',
  'duel_result'
];

// ============================================================================
// Store
// ============================================================================

export const useNetRoomStore = defineStore('net', () => {
  // ==================== 状态 ====================

  /** 本机对等标识（Store 生命周期内稳定） */
  const selfId = ref<string>(createPeerId());
  /** 昵称 */
  const nick = ref('');
  /** 房间标识（空串表示未在房间内） */
  const roomId = ref('');
  /** 房间类型 */
  const mode = ref<NetRoomMode>('coop');
  /** 房间阶段 */
  const phase = ref<NetRoomPhase>('idle');
  /** 本机角色（null 表示未在房间内） */
  const role = ref<'host' | 'guest' | null>(null);
  /** 房间规则 */
  const rules = ref<NetRoomRules>({ ...NET_DEFAULT_RULES });
  /** ICE 服务器地址列表 */
  const iceServers = ref<string[]>([NET_DEFAULT_STUN]);
  /** TURN 中继（null 表示只用 STUN 直连；由联机面板「高级」区配置） */
  const turn = ref<NetTurnConfig | null>(null);
  /** 房主侧邀请列表 */
  const invites = ref<NetInvite[]>([]);
  /** 成员表（含本机自己） */
  const members = ref<NetMember[]>([]);
  /** 聊天记录 */
  const chat = ref<NetChatEntry[]>([]);
  /** 最近一次错误 */
  const lastError = ref<NetErrorNotice | null>(null);
  /** 队友侧需回传给房主的应答码 */
  const localAnswerCode = ref('');
  /**
   * 本机以观战身份入席（N6 余项）
   *
   * 初值来自 `joinRoom` 的观战勾选（本机意图），`hello_ack` / `room_state`
   * 里自己的成员条目带权威 `spectator` 位时以房主裁决为准（房主覆盖后同步）。
   */
  const spectatorSelf = ref(false);

  // ==================== 计算属性 ====================

  /** 是否处于联机会话中 */
  const isActive = computed(() => phase.value !== 'idle');
  /** 本机是否房主 */
  const isHost = computed(() => role.value === 'host');
  /** 成员数 */
  const memberCount = computed(() => members.value.length);
  /**
   * 房间人数上限
   *
   * 对战固定 2 人：客侧玩家在房主引擎里只有一个化身单位，第三人既没有位置也没有语义。
   * 邀请生成、应答接受、握手三处门禁统一读本值，避免出现第二份硬编码上限。
   */
  const capacity = computed(() => (mode.value === 'pvp' ? NET_PVP_MAX_MEMBERS : NET_MAX_MEMBERS));
  /** 观战成员（只读席位，N6 余项） */
  const spectatorMembers = computed(() => members.value.filter(m => m.spectator === true));
  /** 选手人数（不含观战；容量行展示用，`memberCount` 是含观战的总数） */
  const playerCount = computed(() => members.value.filter(m => m.spectator !== true).length);
  /** 当前观战人数 */
  const spectatorCount = computed(() => spectatorMembers.value.length);
  /**
   * 是否还能邀请新访客（N6 余项口径修订）
   *
   * 邀请码不区分选手 / 观战（房主贴应答码时也不知道对方是谁），因此**选手席或
   * 观战席任一有余**就放行邀请；精确裁决在 `validateHello`（那里才看得到
   * hello 的 spectator 位）。
   */
  const canInvite = computed(
    () =>
      isHost.value &&
      (members.value.filter(m => m.spectator !== true).length < capacity.value ||
        spectatorCount.value < NET_MAX_SPECTATORS)
  );
  /** 观战席位上限（UI 容量行展示用） */
  const spectatorCapacity = computed(() => NET_MAX_SPECTATORS);
  /** 在线成员 */
  const onlineMembers = computed(() => members.value.filter(m => m.connectionState === 'connected'));
  /**
   * 除房主外的**选手**队友（结算下发对象）
   *
   * 观战者被过滤掉——战斗注入、开局人数门禁（对战 `length !== 1`）、逐人结算、
   * 等级带校验全部以本视图为准，观战因此「不算人」，各消费方零改动。
   */
  const guestMembers = computed(() => members.value.filter(m => !m.isHost && m.spectator !== true));
  /** 本机是否以观战身份在席（观战运行时与只读 UI 的唯一分叉判据） */
  const isSpectator = computed(() => {
    const self = members.value.find(m => m.isSelf);
    return self ? self.spectator === true : spectatorSelf.value;
  });

  // ==================== 内部非响应式资源 ====================

  const sessions = new Map<string, NetPeerSession>();
  const linkToPeer = new Map<string, string>();
  const peerToLink = new Map<string, string>();
  const inviteToLink = new Map<string, string>();
  /** 已向其发过 hello_ack 的对端 */
  const ackedPeers = new Set<string>();
  const handlers = new Set<NetMessageHandler>();

  let sendSeq: NetSequencer = createSequencer();
  let deduper: NetDeduper = createDeduper();
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** 注入的会话工厂（测试替身入口）；null 表示懒加载真实 WebRTC 实现 */
  let injectedFactory: NetSessionFactory | null = null;
  let rtcFactoryPromise: Promise<NetSessionFactory> | null = null;
  /** 自身角色快照（入房前由 runtime 注入，随 hello 上报） */
  let selfCharacter: NetCharacterSnapshot | null = null;

  // ==================== 内部：工具 ====================

  function now(): number {
    return Date.now();
  }

  function setError(code: NetErrorCode): void {
    lastError.value = { code, message: NET_ERROR_MESSAGES[code], at: now() };
    eventBus.emit(GameEvents.NET_ERROR, { code });
  }

  function failWith(code: NetErrorCode): { ok: false; code: NetErrorCode; message: string } {
    setError(code);
    return { ok: false, code, message: NET_ERROR_MESSAGES[code] };
  }

  /** 懒加载真实会话工厂：只有真正建房 / 加房才会触到 WebRTC */
  async function resolveFactory(): Promise<NetSessionFactory> {
    if (injectedFactory) return injectedFactory;
    if (!rtcFactoryPromise) {
      rtcFactoryPromise = import('./rtcTransport').then(module =>
        module.createRtcSessionFactory({
          iceServers: [...iceServers.value],
          turn: turn.value ? { ...turn.value } : null
        })
      );
    }
    return rtcFactoryPromise;
  }

  /** 队友单位 ID 口径（战斗侧与协议侧共用，避免两处各拼一次字符串） */
  function partyUnitId(peerId: string): string {
    return `party:${peerId}`;
  }

  // ==================== 内部：成员表 ====================

  function findMember(peerId: string): NetMember | undefined {
    return members.value.find(m => m.peerId === peerId);
  }

  function upsertMember(peerId: string, patch: Partial<Omit<NetMember, 'peerId'>>): NetMember {
    const existing = findMember(peerId);
    if (existing) {
      Object.assign(existing, patch);
      return existing;
    }
    const created: NetMember = {
      peerId,
      nick: patch.nick ?? '旅伴',
      isHost: patch.isHost ?? false,
      isSelf: patch.isSelf ?? false,
      connectionState: patch.connectionState ?? 'connecting',
      lastSeen: patch.lastSeen ?? now(),
      latency: patch.latency ?? -1,
      character: patch.character ?? null,
      spectator: patch.spectator ?? false
    };
    members.value = [...members.value, created];
    return created;
  }

  function dropMember(peerId: string): void {
    members.value = members.value.filter(m => m.peerId !== peerId);
  }

  function toWire(member: NetMember): NetMemberWire {
    return {
      peerId: member.peerId,
      nick: member.nick,
      isHost: member.isHost,
      character: member.character,
      connectionState: member.connectionState,
      // 观战位只在真值时输出（N6 余项）：false 省略保持线格式与旧版本一致
      ...(member.spectator === true ? { spectator: true } : {})
    };
  }

  function emitRoomState(): void {
    eventBus.emit(GameEvents.NET_ROOM_STATE, { phase: phase.value, memberCount: memberCount.value });
  }

  // ==================== 内部：发送 ====================

  /**
   * 在指定链路上发一帧
   *
   * 信封的判别联合无法在泛型下由 TS 证明（同 `protocol.ts` 的 `assembleEnvelope` 收口点），
   * 因此这里只组装「基础字段 + 类型 + 载荷」，由 `encodeEnvelope` 负责序列化。
   */
  function deliverOn(
    link: NetPeerSession,
    type: NetMessageKind,
    payload: unknown,
    channel: NetChannel
  ): boolean {
    if (!roomId.value) return false;
    const base: NetEnvelopeBase = {
      v: NET_PROTOCOL_VERSION,
      room: roomId.value,
      ch: channel,
      seq: sendSeq.next(),
      from: selfId.value
    };
    // 与 protocol.ts 同一口径：信封判别联合的类型收口集中在此，载荷由已类型化的调用方保证
    const env = { ...base, type, payload } as unknown as NetEnvelope;
    return link.send(channel, encodeEnvelope(env));
  }

  function sendTo<K extends NetMessageKind>(
    peerId: string,
    type: K,
    payload: NetMessagePayloadMap[K],
    channel: NetChannel = 'ctl'
  ): boolean {
    const linkId = peerToLink.get(peerId);
    const link = linkId ? sessions.get(linkId) : undefined;
    if (!link) return false;
    return deliverOn(link, type, payload, channel);
  }

  function broadcast<K extends NetMessageKind>(
    type: K,
    payload: NetMessagePayloadMap[K],
    exceptPeerId?: string,
    channel: NetChannel = 'ctl'
  ): void {
    for (const member of members.value) {
      if (member.isSelf || member.peerId === exceptPeerId) continue;
      sendTo(member.peerId, type, payload, channel);
    }
  }

  // ==================== 内部：链路生命周期 ====================

  function registerSession(link: NetPeerSession): void {
    sessions.set(link.linkId, link);
    link.onMessage((channel, text) => handleFrame(link.linkId, channel, text));
    link.onStateChange(state => handleLinkState(link.linkId, state));
  }

  /**
   * 发起握手
   *
   * 双端各自在链路就绪时发一次 hello：房主据此拿到访客的昵称与角色快照，
   * 队友据此把房主登记进本机成员表。回环实现与真实 DataChannel 一致——只有
   * 房主接受应答后双方才真正可收发，因此两侧 hello 必然在链路就绪后才出发。
   */
  function announce(link: NetPeerSession): void {
    deliverOn(link, 'hello', buildHelloPayload(), 'ctl');
  }

  function handleLinkState(linkId: string, state: NetConnectionState): void {
    const link = sessions.get(linkId);
    if (!link) return;
    if (state === 'connected') {
      // 链路重新就绪（抖动后恢复同样走这里）：重新握手即可，成员状态与画面补发由
      // `applyHello` 那条通路统一收口，此处不另开一条恢复分支
      announce(link);
      return;
    }
    const peerId = linkToPeer.get(linkId);
    if (!peerId) return;
    upsertMember(peerId, { connectionState: state });
    eventBus.emit(GameEvents.NET_PEER_LEFT, { peerId, reason: state });
    emitRoomState();
    // 队友侧成员灯只能跟着房主走，状态变了就得把成员表重发一遍
    broadcastRoomState();
  }

  function closeLinkByPeer(peerId: string): void {
    const linkId = peerToLink.get(peerId);
    if (!linkId) return;
    const link = sessions.get(linkId);
    peerToLink.delete(peerId);
    linkToPeer.delete(linkId);
    inviteToLink.forEach((value, key) => {
      if (value === linkId) inviteToLink.delete(key);
    });
    sessions.delete(linkId);
    ackedPeers.delete(peerId);
    if (link) {
      link.onMessage(null);
      link.onStateChange(null);
      link.close();
    }
  }

  // ==================== 内部：心跳与掉线 ====================

  /**
   * 把一名已判掉的成员拉回在线
   *
   * 静默阈值只能证明「那一段时间没收到东西」，链路本身很可能只是抖了一下（WebRTC 的
   * `disconnected` 会自己回到 `connected`）。因此一旦重新收到该对端的帧 / 链路重新就绪，
   * 就把状态改回在线并补发一次 `NET_PEER_CONNECTED`：上层运行时走的是与「新人入房」完全
   * 相同的一条补发路径（战斗快照 + 日志尾巴 / 共享网格全量帧），否则一次抖动之后队友画面
   * 会永久停在掉线态。返回是否真的发生了「掉线 → 在线」的跃迁，避免重复广播。
   *
   * 星型拓扑下队友之间没有链路（其状态一律由房主 `room_state` 权威下发），本端无链路的
   * 条目在此一律不处理——否则会把「本来就不该收到东西」的队友误判成恢复。
   */
  function resumePeer(peerId: string): boolean {
    const member = findMember(peerId);
    if (!member || member.isSelf || member.connectionState === 'connected') return false;
    if (!peerToLink.has(peerId)) return false;
    member.connectionState = 'connected';
    eventBus.emit(GameEvents.NET_PEER_CONNECTED, { peerId });
    emitRoomState();
    broadcastRoomState();
    return true;
  }

  function touch(peerId: string, type: NetMessageKind): void {
    const member = findMember(peerId);
    if (!member) return;
    member.lastSeen = now();
    // 握手报文有各自的恢复通路（`applyHello` / `applyHelloAck` 本就会发 NET_PEER_CONNECTED），
    // 这里只负责「链路事件没被观测到、但流量又回来了」这一类抖动恢复，避免同一跃迁广播两次
    if (type === 'hello' || type === 'hello_ack') return;
    resumePeer(peerId);
  }

  function startHeartbeat(): void {
    if (heartbeatTimer !== null) return;
    heartbeatTimer = setInterval(() => tickHeartbeat(), NET_HEARTBEAT_INTERVAL_MS);
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer === null) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  function tickHeartbeat(): void {
    const stamp = now();
    for (const member of [...members.value]) {
      if (member.isSelf) continue;
      // 星型拓扑：队友成员表里有、链路却没有（只连房主）。对本端无链路的条目做心跳与
      // 静默判定必然会把「压根不该收到东西」判成掉线，因此整条判定只作用于本机直连成员。
      if (!peerToLink.has(member.peerId)) continue;
      const payload: NetHeartbeatPayload = { sentAt: stamp, echoAt: member.lastSeen };
      sendTo(member.peerId, 'heartbeat', payload);
      const silent = stamp - member.lastSeen;
      if (member.connectionState === 'connected' && silent > NET_PEER_TIMEOUT_MS) {
        upsertMember(member.peerId, { connectionState: 'disconnected' });
        eventBus.emit(GameEvents.NET_PEER_LEFT, { peerId: member.peerId, reason: 'timeout' });
        broadcastRoomState();
      }
      // 只有房主有裁撤权威；队友侧成员表由 room_state 覆盖
      if (isHost.value && silent > NET_PEER_EVICT_MS) {
        closeLinkByPeer(member.peerId);
        dropMember(member.peerId);
        broadcastRoomState();
        emitRoomState();
      }
    }
  }

  function broadcastRoomState(exceptPeerId?: string): void {
    if (!isHost.value) return;
    const payload: NetRoomStatePayload = { phase: phase.value, members: members.value.map(toWire) };
    broadcast('room_state', payload, exceptPeerId);
  }

  // ==================== 内部：入站处理 ====================

  function buildHelloPayload(): NetHelloPayload {
    return {
      v: NET_PROTOCOL_VERSION,
      mode: mode.value,
      peerId: selfId.value,
      nick: nick.value,
      maxMembers: capacity.value,
      rules: { ...rules.value },
      character: selfCharacter,
      // 观战意图只在真值时输出（旧房主忽略该位 → 按普通成员收编，无静默危险路径）
      ...(spectatorSelf.value ? { spectator: true as const } : {})
    };
  }

  function dispatch(envelope: NetEnvelope, peerId: string): void {
    for (const handler of [...handlers]) handler(envelope, peerId);
  }

  function hostPeerId(): string {
    return members.value.find(m => m.isHost)?.peerId ?? selfId.value;
  }

  function markInviteConnected(linkId: string): void {
    inviteToLink.forEach((value, key) => {
      if (value !== linkId) return;
      const invite = invites.value.find(item => item.id === key);
      if (invite) invite.state = 'connected';
    });
  }

  function bindLink(linkId: string, peerId: string): void {
    linkToPeer.set(linkId, peerId);
    peerToLink.set(peerId, linkId);
  }

  function sendAck(linkPeerId: string): void {
    if (ackedPeers.has(linkPeerId)) return;
    ackedPeers.add(linkPeerId);
    const ack: NetHelloAckPayload = {
      v: NET_PROTOCOL_VERSION,
      mode: mode.value,
      peerId: selfId.value,
      nick: nick.value,
      hostPeerId: isHost.value ? selfId.value : hostPeerId(),
      rules: { ...rules.value },
      members: isHost.value ? members.value.map(toWire) : []
    };
    sendTo(linkPeerId, 'hello_ack', ack);
  }

  function applyHello(from: string, linkId: string, payload: NetHelloPayload): void {
    bindLink(linkId, from);
    const known = !!findMember(from);
    const spectator = payload.spectator === true;
    // 席位分账（N6 余项）：选手容量判定只数非观战成员，观战位另计；
    // 「不含新成员」的口径两侧一致，避免第 N 个被误拒
    const players = members.value.filter(m => m.peerId !== from && !m.isSelf && m.spectator !== true);
    const others = members.value
      .filter(m => m.peerId !== from && !m.isSelf)
      .map(m => m.peerId);
    const spectators = members.value.filter(
      m => m.peerId !== from && !m.isSelf && m.spectator === true
    );
    // 房主裁决：版本 / 类型 / 重复 / 容量（观战分支跳过类型比对并按观战席位裁决）
    if (isHost.value) {
      const check = validateHello({
        version: payload.v,
        mode: payload.mode,
        expectedMode: mode.value,
        peerId: from,
        knownPeerIds: [selfId.value, ...others],
        memberCount: players.length + 1,
        maxMembers: capacity.value,
        spectator,
        spectatorCount: spectators.length
      });
      if (!check.ok) {
        // 对战房间满员给出专用文案，队友看到的不是泛泛的「人数已满」
        const code: NetErrorCode =
          check.code === 'room_full' && mode.value === 'pvp' ? 'pvp_room_full' : check.code;
        sendTo(from, 'bye', { reason: code });
        closeLinkByPeer(from);
        setError(code);
        return;
      }
      upsertMember(from, {
        nick: payload.nick,
        connectionState: 'connected',
        lastSeen: now(),
        character: payload.character,
        spectator
      });
      markInviteConnected(linkId);
      sendAck(from);
      // 新人入房：成员表已随 `hello_ack` 一起给到它，广播时把它排除；
      // 同 peerId 的重新握手 = 链路恢复，`hello_ack` 不会重发，成员表必须连它一起补发
      broadcastRoomState(known ? undefined : from);
    } else {
      upsertMember(from, {
        nick: payload.nick,
        isHost: true,
        connectionState: 'connected',
        lastSeen: now()
      });
      sendAck(from);
    }
    eventBus.emit(GameEvents.NET_PEER_CONNECTED, { peerId: from });
    emitRoomState();
  }

  function applyHelloAck(from: string, linkId: string, payload: NetHelloAckPayload): void {
    bindLink(linkId, from);
    if (isHost.value) {
      // 房主只把 ack 当作「链路已可收发」的活性信号：成员身份与角色快照一律以访客的
      // hello 为准，否则会把访客误标成房主，导致结算 / 队友阵容漏人
      return;
    }
    upsertMember(from, {
      nick: payload.nick,
      isHost: true,
      connectionState: 'connected',
      lastSeen: now()
    });
    applyRoomMembers(payload.members);
    eventBus.emit(GameEvents.NET_PEER_CONNECTED, { peerId: from });
    emitRoomState();
  }

  /** 队友侧：以房主下发的成员表覆盖本地视图（保留自己的条目与延迟观测） */
  function applyRoomMembers(list: readonly NetMemberWire[]): void {
    if (isHost.value || list.length === 0) return;
    // 观战位在席的最终解释权属房主（N6 余项）：本机意图只是申请，成员表里
    // 自己条目的 `spectator` 才是裁决结果（旧房主无该位 → 维持本机意图语义）
    const wireSelf = list.find(wire => wire.peerId === selfId.value);
    if (wireSelf && typeof wireSelf.spectator === 'boolean') {
      spectatorSelf.value = wireSelf.spectator === true;
    }
    const merged: NetMember[] = list.map(wire => {
      const prev = findMember(wire.peerId);
      const self = wire.peerId === selfId.value;
      return {
        peerId: wire.peerId,
        nick: wire.nick,
        isHost: wire.isHost,
        isSelf: self,
        connectionState: self ? 'connected' : (wire.connectionState ?? prev?.connectionState ?? 'connected'),
        lastSeen: prev?.lastSeen ?? now(),
        latency: prev?.latency ?? -1,
        character: wire.character,
        spectator: wire.spectator === true
      };
    });
    if (!merged.some(m => m.isSelf)) {
      merged.unshift({
        peerId: selfId.value,
        nick: nick.value,
        isHost: false,
        isSelf: true,
        connectionState: 'connected',
        lastSeen: now(),
        latency: -1,
        character: selfCharacter,
        spectator: spectatorSelf.value
      });
    }
    members.value = merged;
  }

  /**
   * 收到对端离房
   *
   * `reason` 有两种：房主的协议拒绝（值就是错误码）与玩家自由填写的原因。前者意味着
   * 「本机不可能再留在这个房间里」，因此除了发 `NET_PEER_LEFT`，还要复位到未入房状态、
   * 并把 `NET_ERROR_MESSAGES` 的中文文案留在 `lastError` 上给联机面板显示——否则访客端
   * 只会看到「对方离开了」，永远不知道自己是因为「双方版本不一致」被踢的（N3 验收项）。
   */
  function applyBye(from: string, payload: NetByePayload): void {
    const code = asByeErrorCode(payload.reason);
    closeLinkByPeer(from);
    dropMember(from);
    eventBus.emit(GameEvents.NET_PEER_LEFT, { peerId: from, reason: payload.reason });
    emitRoomState();
    if (!code) return;
    // 复位到未入房之后再置错误：`leaveRoom` 会清 `lastError`（那是「主动离房后干净重来」的口径），
    // 而被拒的玩家必须看得见自己被拒的中文原因，所以文案要留在清理之后
    leaveRoom(payload.reason);
    setError(code);
  }

  function applyHeartbeat(from: string, payload: NetHeartbeatPayload): void {
    const member = findMember(from);
    if (!member) return;
    member.lastSeen = now();
    if (payload.echoAt !== null) {
      const rtt = now() - payload.echoAt;
      // 双端时钟不完全同步，只采信合理区间，避免延迟显示出现负数或荒谬值
      member.latency = rtt >= 0 && rtt < 10000 ? rtt : member.latency;
    }
  }

  function applyChat(from: string, payload: NetChatPayload): void {
    pushChat({ peerId: from, nick: payload.nick, text: payload.text, self: false });
    eventBus.emit(GameEvents.NET_CHAT, { peerId: from, nick: payload.nick });
  }

  function pushChat(entry: Omit<NetChatEntry, 'id' | 'timestamp'>): void {
    chat.value = [
      ...chat.value,
      { ...entry, id: `${entry.peerId}-${now()}-${chat.value.length}`, timestamp: now() }
    ].slice(-CHAT_LIMIT);
  }

  function handleFrame(linkId: string, _channel: NetChannel, text: string): void {
    const parsed = parseEnvelope(text);
    if (!parsed.ok) {
      setError(parsed.code);
      return;
    }
    const env = parsed.data;
    if (env.room !== roomId.value) {
      setError('room_mismatch');
      return;
    }
    // 序号去重**按通道分桶**：两条通道共用一个发送序号，但 `snap` 允许乱序，
    // 混在一个桶里会让「快照抢在日志之前到」把那条 ctl 日志当成回退帧丢弃。
    // 分桶后 ctl 仍是严格的有序可靠幂等，snap 则天然变成「只采信序号更大的那一帧」
    // ——即弱网下乱序快照自动「取最新」，无需在镜像层再加时间戳字段。
    if (!deduper.shouldProcess(`${env.from}|${env.ch}`, env.seq)) return;
    touch(env.from, env.type);

    switch (env.type) {
      case 'hello':
        applyHello(env.from, linkId, env.payload);
        return;
      case 'hello_ack':
        applyHelloAck(env.from, linkId, env.payload);
        return;
      case 'bye':
        applyBye(env.from, env.payload);
        return;
      case 'heartbeat':
        applyHeartbeat(env.from, env.payload);
        return;
      case 'chat':
        applyChat(env.from, env.payload);
        return;
      case 'intent_reject':
        setError(env.payload.code);
        eventBus.emit(GameEvents.NET_INTENT_REJECTED, { code: env.payload.code });
        return;
      case 'room_state':
        applyRoomMembers(env.payload.members);
        if (!isHost.value) phase.value = env.payload.phase;
        emitRoomState();
        return;
      default:
        if (PASSTHROUGH_TYPES.includes(env.type)) dispatch(env, env.from);
    }
  }

  // ==================== 动作：配置 ====================

  /** 注入会话工厂（测试注入回环实现；传 null 恢复真实实现） */
  function setTransportFactory(factory: NetSessionFactory | null): void {
    injectedFactory = factory;
    rtcFactoryPromise = null;
  }

  /** 设置 ICE 服务器（建房 / 加房之后调用不生效） */
  function setIceServers(servers: string[]): void {
    if (isActive.value) return;
    iceServers.value = [...servers];
    rtcFactoryPromise = null;
  }

  /**
   * 设置 TURN 中继（建房 / 加房之后调用不生效）
   *
   * 传 `null` 或地址为空即回到「只用 STUN 直连」。设计稿 2.1：TURN 由玩家自建，
   * 本模块只负责把地址与凭据交给 `RTCPeerConnection`，不含任何部署逻辑。
   */
  function setTurn(config: NetTurnConfig | null): void {
    if (isActive.value) return;
    const urls = (config?.urls ?? '').trim();
    turn.value = urls ? { urls, username: config?.username ?? '', credential: config?.credential ?? '' } : null;
    rtcFactoryPromise = null;
  }

  /** 注入自身角色快照（入房前由 runtime 调用） */
  function setSelfCharacter(snapshot: NetCharacterSnapshot | null): void {
    selfCharacter = snapshot;
    const self = findMember(selfId.value);
    if (self) self.character = snapshot;
  }

  function setPhase(next: NetRoomPhase): void {
    if (phase.value === next) return;
    phase.value = next;
    emitRoomState();
    broadcastRoomState();
  }

  // ==================== 动作：建房与加房 ====================

  function closeAllSessions(): void {
    for (const link of sessions.values()) {
      link.onMessage(null);
      link.onStateChange(null);
      link.close();
    }
    sessions.clear();
  }

  function resetLocal(): void {
    stopHeartbeat();
    closeAllSessions();
    linkToPeer.clear();
    peerToLink.clear();
    inviteToLink.clear();
    ackedPeers.clear();
    handlers.clear();
    sendSeq = createSequencer();
    deduper = createDeduper();
    invites.value = [];
    members.value = [];
    chat.value = [];
    localAnswerCode.value = '';
    spectatorSelf.value = false;
    roomId.value = '';
    role.value = null;
    phase.value = 'idle';
  }

  /** 内部实现：始终产出一条邀请记录（失败时 state='failed'） */
  async function makeInvite(): Promise<NetInvite> {
    const factory = await resolveFactory();
    const link = factory.createInitiator({ iceServers: [...iceServers.value] } satisfies NetSessionOptions);
    registerSession(link);
    const invite: NetInvite = {
      id: `inv-${link.linkId}`,
      code: '',
      state: 'pending',
      error: null,
      createdAt: now()
    };
    inviteToLink.set(invite.id, link.linkId);
    invites.value = [...invites.value, invite];

    try {
      const signal = await link.createInitiatorSignal();
      invite.code = encodeConnectCode({
        k: 'offer',
        v: NET_PROTOCOL_VERSION,
        room: roomId.value,
        mode: mode.value,
        nick: nick.value,
        peerId: selfId.value,
        sdp: signal.sdp,
        ice: signal.ice,
        rules: { ...rules.value }
      });
    } catch (error) {
      link.onMessage(null);
      link.onStateChange(null);
      link.close();
      sessions.delete(link.linkId);
      inviteToLink.delete(invite.id);
      invite.state = 'failed';
      invite.error = error instanceof Error ? error.message : String(error);
    }
    return invite;
  }

  /**
   * 创建房间（成为房主）
   *
   * 建房本身不建立任何链路：房主逐个「邀请」访客，每访客一条独立 PC 与独立 offer 码，
   * 「粘贴应答码」这一步因此不需要任何信令服务。
   */
  async function createRoom(input: {
    nick: string;
    mode?: NetRoomMode;
    rules?: Partial<NetRoomRules>;
  }): Promise<NetInvite> {
    resetLocal();
    nick.value = input.nick;
    mode.value = input.mode ?? 'coop';
    rules.value = { ...NET_DEFAULT_RULES, ...input.rules };
    roomId.value = createRoomId();
    role.value = 'host';
    phase.value = 'hosting';
    members.value = [
      {
        peerId: selfId.value,
        nick: input.nick,
        isHost: true,
        isSelf: true,
        connectionState: 'connected',
        lastSeen: now(),
        latency: 0,
        character: selfCharacter
      }
    ];
    emitRoomState();
    return makeInvite();
  }

  /** 生成一条新的访客邀请（offer 连接码） */
  async function createInvite(): Promise<NetResult<NetInvite>> {
    if (!isHost.value) return failWith('bad_payload');
    // N6 余项：邀请码不区分选手 / 观战，两类席位都满才拒发（精确裁决在 hello）
    if (!canInvite.value) {
      return failWith(mode.value === 'pvp' ? 'pvp_room_full' : 'room_full');
    }
    const invite = await makeInvite();
    if (invite.state === 'failed') return failWith('transport_closed');
    return { ok: true, data: invite };
  }

  /**
   * 接受访客应答码
   *
   * 校验顺序：连接码可解码 → 同房间 → 同类型 → 未重复入房 → 容量。
   */
  async function acceptAnswer(inviteId: string, answerCode: string): Promise<NetResult<null>> {
    if (!isHost.value) return failWith('bad_payload');
    const invite = invites.value.find(item => item.id === inviteId);
    if (!invite) return failWith('bad_payload');

    const decoded = decodeConnectCode(answerCode);
    if (!decoded.ok) {
      setError(decoded.code);
      return { ok: false, code: decoded.code, message: decoded.message };
    }
    const payload = decoded.data;
    if (payload.room !== roomId.value) return failWith('room_mismatch');
    if (payload.mode !== mode.value) return failWith('mode_mismatch');
    if (findMember(payload.peerId)) return failWith('duplicate_peer');
    // N6 余项：应答码不带观战位（在 hello 里），此门禁只保证「至少还有一类席位」，
    // 选手 / 观战的最终裁决与拒入文案都由 `validateHello` 单点负责
    if (!canInvite.value) {
      return failWith(mode.value === 'pvp' ? 'pvp_room_full' : 'room_full');
    }

    const linkId = inviteToLink.get(inviteId);
    const link = linkId ? sessions.get(linkId) : undefined;
    if (!link) return failWith('transport_closed');

    try {
      await link.acceptResponderSignal({ sdp: payload.sdp, ice: payload.ice } satisfies NetSignal);
    } catch (error) {
      invite.state = 'failed';
      invite.error = error instanceof Error ? error.message : String(error);
      return failWith('transport_closed');
    }
    // 链路先归属到对端，成员表等 hello 到达后再建，避免「有成员无链路」的中间态
    bindLink(link.linkId, payload.peerId);
    startHeartbeat();
    return { ok: true, data: null };
  }

  /**
   * 加入房间（成为队友或观战者）
   *
   * `spectator: true`（N6 余项）只登记本机意图并在 `hello` 里声明——是否被收编为
   * 观战由房主按观战席位裁决（`validateHello`），队友侧成员表回来后以房主结果为准。
   * @returns 需回传给房主的应答连接码
   */
  async function joinRoom(
    offerCode: string,
    joinerNick: string,
    options?: { spectator?: boolean }
  ): Promise<NetResult<string>> {
    const decoded = decodeConnectCode(offerCode);
    if (!decoded.ok) {
      setError(decoded.code);
      return { ok: false, code: decoded.code, message: decoded.message };
    }
    const offer = decoded.data;
    if (offer.k !== 'offer') return failWith('bad_payload');

    resetLocal();
    nick.value = joinerNick;
    mode.value = offer.mode;
    rules.value = offer.rules;
    roomId.value = offer.room;
    role.value = 'guest';
    phase.value = 'joining';
    spectatorSelf.value = options?.spectator === true;
    members.value = [
      {
        peerId: selfId.value,
        nick: joinerNick,
        isHost: false,
        isSelf: true,
        connectionState: 'connecting',
        lastSeen: now(),
        latency: -1,
        character: selfCharacter,
        spectator: spectatorSelf.value
      }
    ];

    const factory = await resolveFactory();
    const link = factory.createResponder({ iceServers: [...iceServers.value] } satisfies NetSessionOptions);
    registerSession(link);

    let signal: NetSignal;
    try {
      signal = await link.createResponderSignal({ sdp: offer.sdp, ice: offer.ice } satisfies NetSignal);
    } catch (error) {
      link.onMessage(null);
      link.onStateChange(null);
      link.close();
      resetLocal();
      const message = error instanceof Error ? error.message : String(error);
      lastError.value = { code: 'transport_closed', message, at: now() };
      eventBus.emit(GameEvents.NET_ERROR, { code: 'transport_closed' });
      return failWith('transport_closed');
    }

    const answer = encodeConnectCode({
      k: 'answer',
      v: NET_PROTOCOL_VERSION,
      room: roomId.value,
      mode: mode.value,
      nick: joinerNick,
      peerId: selfId.value,
      sdp: signal.sdp,
      ice: signal.ice,
      rules: { ...rules.value }
    });
    localAnswerCode.value = answer;
    startHeartbeat();
    emitRoomState();
    return { ok: true, data: answer };
  }

  // ==================== 动作：会话内通信 ====================

  /** 发送聊天（本机回显 + 广播） */
  function sendChat(text: string): void {
    const trimmed = text.trim();
    if (!trimmed || !isActive.value) return;
    pushChat({ peerId: selfId.value, nick: nick.value, text: trimmed, self: true });
    const payload: NetChatPayload = { nick: nick.value, text: trimmed };
    broadcast('chat', payload);
  }

  /** 队友 → 房主上报战斗意图 */
  function sendIntent(intent: NetIntentWire): boolean {
    const host = members.value.find(m => m.isHost);
    if (!host) return false;
    return sendTo(host.peerId, 'intent', intent);
  }

  /** 房主 → 指定队友回执意图被拒 */
  function sendIntentReject(peerId: string, code: NetErrorCode, seq: number): void {
    sendTo(peerId, 'intent_reject', { code, seq });
  }

  /** 房主 → 全员广播战斗日志条目（ctl 通道，保证与日志顺序一致） */
  function broadcastCombatLog(entry: NetCombatLogEntry): void {
    broadcast('combat_log', entry);
  }

  /** 房主 → 全员广播回合快照（snap 通道，允许跳序追平） */
  function broadcastSnapshot(snapshot: NetCombatSnapshot): void {
    broadcast('combat_snapshot', snapshot, undefined, 'snap');
  }

  /**
   * 房主 → 指定队友补发一帧快照
   *
   * 与广播同一通道同一报文类型，只是收点是一个人：战斗中迟入的队友按这一帧追平画面。
   */
  function sendSnapshot(peerId: string, snapshot: NetCombatSnapshot): boolean {
    return sendTo(peerId, 'combat_snapshot', snapshot, 'snap');
  }

  /** 房主 → 指定队友补发一条战斗日志（迟入者补齐日志尾巴） */
  function sendCombatLog(peerId: string, entry: NetCombatLogEntry): boolean {
    return sendTo(peerId, 'combat_log', entry);
  }

  /** 房主 → 指定队友下发结算 */
  function sendSettlement(peerId: string, payload: NetSettlementPayload): boolean {
    return sendTo(peerId, 'combat_settlement', payload);
  }

  // ==================== 动作：对战（N5） ====================

  /**
   * 某成员在房主引擎里的化身单位 ID
   *
   * 单点生成，房主侧登记远控单位、开局报文、意图校验三处必须取到同一个 id，
   * 因此不提供「自定义前缀」的入口。
   */
  function avatarUnitId(peerId: string): string {
    return `${NET_AVATAR_UNIT_PREFIX}${peerId}`;
  }

  /** 房主 → 对手下发开局通知（对战不走 ready 协商，点击即开局） */
  function sendDuelStart(peerId: string, payload: NetDuelStartPayload): boolean {
    return sendTo(peerId, 'duel_start', payload);
  }

  /** 房主 → 对手下发对局结果（对战**不走** combat_settlement，见载荷注释） */
  function sendDuelResult(peerId: string, payload: NetDuelResultPayload): boolean {
    return sendTo(peerId, 'duel_result', payload);
  }

  // ==================== 动作：探索协作（N2） ====================

  /** 队友 → 房主上报探索意图（揭示相邻格） */
  function sendExploreIntent(intent: NetExploreIntent): boolean {
    const host = members.value.find(m => m.isHost);
    if (!host) return false;
    return sendTo(host.peerId, 'explore_intent', intent);
  }

  /** 房主 → 指定成员下发共享网格全量帧（入房 / 归队追平） */
  function sendExploreState(peerId: string, payload: NetExploreStatePayload): boolean {
    return sendTo(peerId, 'explore_state', payload);
  }

  /** 房主 → 全员下发共享网格全量帧 */
  function broadcastExploreState(payload: NetExploreStatePayload, exceptPeerId?: string): void {
    broadcast('explore_state', payload, exceptPeerId);
  }

  /** 房主 → 全员下发共享网格增量帧 */
  function broadcastExploreDelta(payload: NetExploreDeltaPayload): void {
    broadcast('explore_delta', payload);
  }

  /** 房主 → 指定成员下发格子事件归属结果 */
  function sendExploreEvent(peerId: string, payload: NetCellOutcomePayload): boolean {
    return sendTo(peerId, 'explore_event', payload);
  }

  /** 通用订阅（hostRuntime / guestRuntime 的接入点），返回取消订阅函数 */
  function subscribe(handler: NetMessageHandler): () => void {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  }

  // ==================== 动作：离开与销毁 ====================

  function leaveRoom(reason: string = 'leave'): void {
    if (isActive.value) {
      const payload: NetByePayload = { reason };
      broadcast('bye', payload);
      phase.value = 'closing';
    }
    resetLocal();
    lastError.value = null;
    emitRoomState();
  }

  /** 销毁：关链路、停定时器、清事件组（幂等） */
  function dispose(): void {
    leaveRoom('dispose');
    eventBus.clearGroup(GROUP);
  }

  return {
    // 状态
    selfId,
    nick,
    roomId,
    mode,
    phase,
    role,
    rules,
    iceServers,
    turn,
    invites,
    members,
    chat,
    lastError,
    localAnswerCode,
    // 计算属性
    isActive,
    isHost,
    memberCount,
    canInvite,
    capacity,
    onlineMembers,
    guestMembers,
    // N6 余项：观战席位（只读成员的独立视图与本机身份判据）
    spectatorMembers,
    playerCount,
    spectatorCount,
    spectatorCapacity,
    isSpectator,
    // 动作
    setTransportFactory,
    setIceServers,
    setTurn,
    setSelfCharacter,
    setPhase,
    createRoom,
    createInvite,
    acceptAnswer,
    joinRoom,
    sendChat,
    sendIntent,
    sendIntentReject,
    broadcastCombatLog,
    broadcastSnapshot,
    sendSnapshot,
    sendCombatLog,
    sendSettlement,
    sendDuelStart,
    sendDuelResult,
    sendExploreIntent,
    sendExploreState,
    broadcastExploreState,
    broadcastExploreDelta,
    sendExploreEvent,
    subscribe,
    leaveRoom,
    dispose,
    // 工具
    partyUnitId,
    avatarUnitId
  };
});

/** Store 实例类型（runtime 侧引用而不必穿透 store 文件） */
export type NetRoomStoreInstance = ReturnType<typeof useNetRoomStore>;
