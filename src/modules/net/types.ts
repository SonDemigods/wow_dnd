/**
 * @fileoverview 联机模块类型定义（协议 v1）
 * @description 定义点对点联机的报文信封、连接码载荷、角色快照、战斗意图/快照/结算
 *              以及错误码。本文件是 net 模块的类型基石，被 protocol / transport /
 *              roomStore / runtime 共同引用。
 *
 *              设计口径（见 doc/plans/2026-11-25-ip-multiplayer-design.md）：
 *              - 房主权威：数值只在房主侧计算，队友只发意图、收事件流与快照
 *              - 报文与 EventBus 解耦：EventBus 载荷仍是「最小信号」，业务数据走本文件定义的报文
 *              - 全部报文带版本字段，跨版本一律显式拒绝
 * @module net
 */

// ============================================================================
// 协议常量
// ============================================================================

/** 协议版本：报文字段发生不兼容变更时必须递增，握手期双端比对 */
export const NET_PROTOCOL_VERSION = 1;

/** 单房间最大成员数（含房主），v1 固定 4 */
export const NET_MAX_MEMBERS = 4;

/** 心跳发送间隔（毫秒） */
export const NET_HEARTBEAT_INTERVAL_MS = 2000;

/** 判定成员掉线的静默时长（毫秒） */
export const NET_PEER_TIMEOUT_MS = 10000;

/** 掉线成员从成员表清除的静默时长（毫秒） */
export const NET_PEER_EVICT_MS = 30000;

/** 队友回合超时（毫秒），超时按「防御」自动代打 */
export const NET_PARTY_TURN_TIMEOUT_MS = 30000;

// ============================================================================
// 基础枚举 / 字面量联合
// ============================================================================

/**
 * 传输通道
 *
 * - `ctl`：有序可靠，承载会话控制与低频状态（握手、心跳、意图、结算）
 * - `snap`：可靠但可跳序，承载回合快照（晚到成员以最新快照追平）
 */
export type NetChannel = 'ctl' | 'snap';

/** 房间类型：协作副本 / 对战（v1 仅 coop 参与玩法，pvp 仅参与协商与拒绝路径） */
export type NetRoomMode = 'coop' | 'pvp';

/**
 * 房间状态机
 *
 * `idle → hosting | joining → lobby → dungeon → closing → idle`
 * v1 中 `dungeon` 表示「已进入联机玩法区段」（含战斗与等待战斗），网格协作归 N2。
 */
export type NetRoomPhase = 'idle' | 'hosting' | 'joining' | 'lobby' | 'dungeon' | 'closing';

/** 单条对等连接的状态（直接映射 RTCPeerConnection/回环传输的可观测子集） */
export type NetConnectionState = 'connecting' | 'connected' | 'disconnected' | 'closed';

/** 报文类型 */
export type NetMessageKind =
  | 'hello'
  | 'hello_ack'
  | 'heartbeat'
  | 'bye'
  | 'intent'
  | 'intent_reject'
  | 'chat'
  | 'combat_log'
  | 'combat_snapshot'
  | 'combat_settlement'
  | 'room_state';

/** 连接码方向：房主出offer / 访客回应答 */
export type NetConnectCodeKind = 'offer' | 'answer';

/** 战斗意图类型（v1 支持面，消耗品与治疗型技能不在 v1 队友可用范围内） */
export type NetCombatIntentKind = 'attack' | 'skill' | 'defend' | 'skip';

/** 战斗结果（与 combat 模块 CombatResult 的联机子集对齐） */
export type NetCombatOutcome = 'victory' | 'defeat' | 'draw' | 'fled';

// ============================================================================
// 错误码
// ============================================================================

/** 联机错误码 */
export type NetErrorCode =
  | 'bad_base64'
  | 'bad_json'
  | 'bad_payload'
  | 'unsupported_version'
  | 'mode_mismatch'
  | 'room_mismatch'
  | 'room_full'
  | 'duplicate_peer'
  | 'not_member'
  | 'not_your_turn'
  | 'illegal_intent'
  | 'peer_gone'
  | 'transport_closed';

/** 错误码 → 中文文案（面向玩家的唯一文案出口，禁止各处手写副本） */
export const NET_ERROR_MESSAGES: Record<NetErrorCode, string> = {
  bad_base64: '连接码格式不正确，请完整复制后重试',
  bad_json: '连接码内容已损坏，请重新生成',
  bad_payload: '连接码缺少必要字段，双方需使用相同版本',
  unsupported_version: '双方版本不一致，请统一为同一构建后再连接',
  mode_mismatch: '房间类型不匹配，本邀请不适用于当前房间',
  room_mismatch: '这不是本房间的邀请码',
  room_full: '房间人数已满',
  duplicate_peer: '该访客已在房间内，请勿重复接受',
  not_member: '对方不是本房间成员，意图已丢弃',
  not_your_turn: '现在不是该单位的行动回合，意图已丢弃',
  illegal_intent: '该行动在当前规则下不被允许',
  peer_gone: '对方连接已断开',
  transport_closed: '连接已关闭'
};

/** 判定结果：`ok` 为真时携带数据，否则携带错误码与中文文案 */
export type NetResult<T> = { ok: true; data: T } | { ok: false; code: NetErrorCode; message: string };

// ============================================================================
// 房间与角色
// ============================================================================

/** 房间规则位（房主在邀请码中声明，握手期双端确认） */
export interface NetRoomRules {
  /** 回合时限（毫秒），超时按防御代打 */
  turnTimeoutMs: number;
  /** 是否允许消耗品（v1 队友侧固定不生效，仅作为规则位透出） */
  allowConsumables: boolean;
  /** 等级带容差（推荐 ±N），0 表示不校验 */
  levelBand: number;
}

/** 房间规则默认值 */
export const NET_DEFAULT_RULES: NetRoomRules = {
  turnTimeoutMs: NET_PARTY_TURN_TIMEOUT_MS,
  allowConsumables: false,
  levelBand: 0
};

/** 六维属性（与 character 模块 Stats 的联机子集对齐） */
export interface NetStats {
  str: number;
  dex: number;
  con: number;
  int: number;
  wis: number;
  cha: number;
}

/** 面板属性（队友自行派生、房主信任并做区间校验） */
export interface NetAttributes {
  maxHp: number;
  maxMana: number;
  physicalAttack: number;
  physicalDefense: number;
  magicAttack: number;
  magicDefense: number;
  critChance: number;
  dodgeChance: number;
}

/**
 * 角色快照（入房时提交）
 *
 * 房主据此把队友实体化为战斗内的 party 单位，**不重算面板**（协作定位：信任自己角色的
 * 既有派生链产出），仅做显示区间校验。
 */
export interface NetCharacterSnapshot {
  name: string;
  level: number;
  className: string;
  raceName: string;
  stats: NetStats;
  attributes: NetAttributes;
  /** 队友可用技能 id 列表，房主按此白名单裁决技能意图 */
  skillIds: string[];
}

/** 成员在线状态（房间广播用） */
export interface NetMemberWire {
  peerId: string;
  nick: string;
  isHost: boolean;
  character: NetCharacterSnapshot | null;
}

// ============================================================================
// 连接码
// ============================================================================

/** ICE 候选的线格式 */
export interface NetIceCandidateWire {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

/** 连接码载荷（base64url(JSON) 的解码目标） */
export interface NetConnectCodePayload {
  /** 方向：房主 offer / 访客 answer */
  k: NetConnectCodeKind;
  /** 协议版本 */
  v: number;
  room: string;
  mode: NetRoomMode;
  nick: string;
  peerId: string;
  sdp: string;
  ice: NetIceCandidateWire[];
  rules: NetRoomRules;
}

// ============================================================================
// 报文载荷
// ============================================================================

/** 握手请求（访客 → 房主方向的 hello；房主的成员表由 `hello_ack` / `room_state` 透出） */
export interface NetHelloPayload {
  v: number;
  mode: NetRoomMode;
  peerId: string;
  nick: string;
  maxMembers: number;
  rules: NetRoomRules;
  /** 角色快照：N0（纯聊天/成员列表）阶段可空，进入战斗前 runtime 必须补齐 */
  character: NetCharacterSnapshot | null;
}

/** 握手确认（房主 → 新成员） */
export interface NetHelloAckPayload {
  v: number;
  mode: NetRoomMode;
  peerId: string;
  nick: string;
  hostPeerId: string;
  rules: NetRoomRules;
  members: NetMemberWire[];
}

/** 心跳 */
export interface NetHeartbeatPayload {
  /** 发送方本地时间戳，供对端估算单向延迟 */
  sentAt: number;
  /** 收到对端最近心跳的时间戳，用于往返延迟回算 */
  echoAt: number | null;
}

/** 主动离房 */
export interface NetByePayload {
  reason: string;
}

/** 战斗意图（队友 → 房主） */
export interface NetCombatIntent {
  /** 发起单位 ID，固定为 `party:<peerId>` */
  unitId: string;
  kind: NetCombatIntentKind;
  /** 目标敌人实例 ID（attack / skill 必需） */
  targetId?: string;
  /** 技能 id（skill 必需） */
  skillId?: string;
}

/** 意图拒绝回执（房主 → 队友） */
export interface NetIntentRejectPayload {
  code: NetErrorCode;
  /** 被拒的原意图序号，供发送方对齐提示 */
  seq: number;
}

/** 联机聊天 */
export interface NetChatPayload {
  nick: string;
  text: string;
}

/** 战斗日志条目（房主 → 全员，逐条流式下发） */
export interface NetCombatLogEntry {
  battleLogId: string;
  turn: number;
  /** 日志类型（线格式用字符串承载，避免与 combat 内部枚举产生协议耦合） */
  type: string;
  message: string;
  timestamp: number;
}

/** 敌人运行时投影 */
export interface NetEnemyState {
  id: string;
  name: string;
  icon: string;
  hp: number;
  maxHp: number;
  alive: boolean;
}

/** 参战成员运行时投影（含房主自身单位） */
export interface NetPartyMemberState {
  /** `player`（房主自身）或 `party:<peerId>` */
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  mana: number;
  maxMana: number;
  alive: boolean;
}

/** 回合快照（晚到/掉线归队成员以此追平） */
export interface NetCombatSnapshot {
  /** 战斗阶段 */
  phase: 'fighting' | 'ended';
  turnCount: number;
  /** 当前行动单位 ID；等待队友时即该队友的 `party:<peerId>` */
  turnOwner: string;
  /** 该快照对应的先攻序，供队友侧还原行动条 */
  initiativeOrder: string[];
  /** 房主自身单位 */
  self: NetPartyMemberState;
  /** 队友单位（含已阵亡，保留先攻位） */
  party: NetPartyMemberState[];
  enemies: NetEnemyState[];
  result: NetCombatOutcome | null;
}

/** 战利品线格式（房主序列化后随结算下发，队友侧自行入包） */
export interface NetLootWire {
  itemId: string;
  itemName: string;
  count: number;
}

/** 结算载荷（房主 → 指定队友，v1 按人数均分） */
export interface NetSettlementPayload {
  combatId: string;
  result: NetCombatOutcome;
  exp: number;
  gold: number;
  loot: NetLootWire[];
}

/** 房间状态广播 */
export interface NetRoomStatePayload {
  phase: NetRoomPhase;
  members: NetMemberWire[];
}

// ============================================================================
// 报文信封
// ============================================================================

/** 信封公共字段 */
export interface NetEnvelopeBase {
  /** 协议版本 */
  v: number;
  room: string;
  ch: NetChannel;
  /** 发送方内单调递增，用于去重 */
  seq: number;
  from: string;
}

/** 报文类型 → 载荷类型映射 */
export interface NetMessagePayloadMap {
  hello: NetHelloPayload;
  hello_ack: NetHelloAckPayload;
  heartbeat: NetHeartbeatPayload;
  bye: NetByePayload;
  intent: NetCombatIntent;
  intent_reject: NetIntentRejectPayload;
  chat: NetChatPayload;
  combat_log: NetCombatLogEntry;
  combat_snapshot: NetCombatSnapshot;
  combat_settlement: NetSettlementPayload;
  room_state: NetRoomStatePayload;
}

/** 指定类型的信封 */
export type NetTypedEnvelope<K extends NetMessageKind> = NetEnvelopeBase & {
  type: K;
  payload: NetMessagePayloadMap[K];
};

/**
 * 报文信封（判别联合）
 *
 * 判别式在 `type` 上，`payload` 随类型自动收窄，避免运行期手写断言。
 */
export type NetEnvelope = {
  [K in NetMessageKind]: NetTypedEnvelope<K>;
}[NetMessageKind];

/** 构造信封的入参（v/seq 由发送侧统一注入） */
export type NetEnvelopeInput<K extends NetMessageKind> = {
  room: string;
  ch: NetChannel;
  from: string;
  seq: number;
  type: K;
  payload: NetMessagePayloadMap[K];
};
