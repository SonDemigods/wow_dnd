/**
 * @fileoverview net 模块对外入口
 * @description 显式命名导出（对齐 modules 层命名约定，禁用 `export *`）。
 *
 *              **有意不在此 re-export `rtcTransport`**：`RTCPeerConnection` 的构造路径
 *              必须由 `roomStore` 用 `await import('./rtcTransport')` 懒加载，
 *              一旦从这里透出，任何 `import { ... } from '@/modules/net'` 的 UI 组件
 *              都会把它拉进首屏 chunk，违背「不联机时零初始化」红线（设计稿第六章验收 1）。
 * @module net
 */

// ==================== 协议常量与类型 ====================
export {
  NET_DEFAULT_RULES,
  NET_DEFAULT_STUN,
  NET_ERROR_MESSAGES,
  NET_HEARTBEAT_INTERVAL_MS,
  NET_MAX_MEMBERS,
  NET_MAX_SPECTATORS,
  NET_AVATAR_UNIT_PREFIX,
  NET_PET_UNIT_PREFIX,
  NET_PVP_MAX_MEMBERS,
  NET_PVP_CONSUMABLES_DISABLED,
  NET_PARTY_TURN_TIMEOUT_MS,
  NET_PEER_EVICT_MS,
  NET_PEER_TIMEOUT_MS,
  NET_PROTOCOL_VERSION
} from './types';
export type {
  NetByePayload,
  NetCellOutcomePayload,
  NetCellType,
  NetChannel,
  NetCharacterBuild,
  NetCharacterSnapshot,
  NetChatPayload,
  NetCombatIntent,
  NetCombatIntentKind,
  NetCombatLogEntry,
  NetCombatOutcome,
  NetCombatSnapshot,
  NetConnectCodeKind,
  NetConnectCodePayload,
  NetConnectionState,
  NetDuelOutcome,
  NetDuelResultPayload,
  NetDuelStartPayload,
  NetEnemyState,
  NetEnvelope,
  NetEnvelopeBase,
  NetEnvelopeInput,
  NetErrorCode,
  NetExploreDeltaPayload,
  NetExploreIntent,
  NetExploreStatePayload,
  NetGridCellWire,
  NetGridPositionWire,
  NetHelloAckPayload,
  NetHelloPayload,
  NetHeartbeatPayload,
  NetIceCandidateWire,
  NetIntentWire,
  NetLootWire,
  NetMemberWire,
  NetMessageKind,
  NetMessagePayloadMap,
  NetPartyMemberState,
  NetResult,
  NetRoomMode,
  NetRoomPhase,
  NetRoomRules,
  NetRoomStatePayload,
  NetSettlementPayload,
  NetStats,
  NetAttributes,
  NetSurrenderIntent,
  NetTurnConfig,
  NetTypedEnvelope
} from './types';

// ==================== 协议层（纯函数） ====================
export {
  asByeErrorCode,
  buildEnvelope,
  createDeduper,
  createPeerId,
  createRoomId,
  createSequencer,
  decodeConnectCode,
  encodeConnectCode,
  encodeEnvelope,
  parseEnvelope,
  validateHello,
  validateExploreIntent,
  validateIntent
} from './protocol';
export type { NetDeduper, NetExploreCheck, NetHandshakeCheck, NetIntentCheck, NetSequencer } from './protocol';

// ==================== 传输层（契约 + 内存回环） ====================
export { createLoopbackPair, createLoopbackSessionFactory } from './transport';
export type {
  NetLoopbackOptions,
  NetLoopbackPair,
  NetPeerSession,
  NetSessionOptions,
  NetSessionFactory,
  NetSignal,
  NetTransport
} from './transport';

// ==================== 房间与镜像 ====================
export { useNetRoomStore } from './roomStore';
export type {
  NetChatEntry,
  NetErrorNotice,
  NetInvite,
  NetMember,
  NetMessageHandler,
  NetRoomStoreInstance
} from './roomStore';
export { useNetMirrorStore } from './mirrorStore';
export type { NetMirrorStoreInstance } from './mirrorStore';

// ==================== 运行时 ====================
export { createNetHostRuntime, getActiveNetHostRuntime, toPartyUnit } from './hostRuntime';
export type { NetDuelStartResult, NetHostRuntime } from './hostRuntime';
export { createNetGuestRuntime, getActiveGuestRuntime } from './guestRuntime';
export type { NetGuestRuntime } from './guestRuntime';
export { createNetSpectatorRuntime, getActiveNetSpectatorRuntime } from './spectatorRuntime';
export type { NetSpectatorRuntime } from './spectatorRuntime';

// ==================== 共享网格（N2 探索协作） ====================
export { NET_SELF_UNIT_ID, gridCellKey, useNetGridStore } from './gridStore';
export type { NetGridFeedEntry, NetGridStoreInstance } from './gridStore';
export { createNetGridHostRuntime, getActiveNetGridHostRuntime } from './gridHostRuntime';
export type { NetGridHostRuntime } from './gridHostRuntime';
export { createNetGridGuestRuntime, getActiveNetGridGuestRuntime } from './gridGuestRuntime';
export type { NetGridGuestRuntime } from './gridGuestRuntime';

// ==================== 自动信令（N4 可选：本地一键信令小工具的前端一侧） ====================
export {
  NET_RELAY_ROOM_MAX,
  NET_RELAY_ROOM_MIN,
  createNetRelayClient,
  createNetRelayRoomCode,
  netRelayPublishUrl,
  netRelayStreamUrl,
  normalizeNetRelayBaseUrl,
  normalizeNetRelayRoom
} from './relaySignal';
export type {
  NetRelayBaseUrlResult,
  NetRelayClient,
  NetRelayDeps,
  NetRelayDraft,
  NetRelayEnvelope,
  NetRelayEventSourceLike,
  NetRelayKind,
  NetRelayResult,
  NetRelaySourceEvent,
  NetRelayState
} from './relaySignal';

// ==================== 本机快照 ====================
export { buildCharacterSnapshot, collectCharacterBuild, collectCombatSkillIds } from './snapshot';

// ==================== 对战面板复算（N6：房主不吃自报面板） ====================
export { NET_PANEL_HISTORY_TOLERANCE, NET_PANEL_TOLERANCE_RATIO, verifyDuelPanel } from './panelVerify';
export type { NetPanelTables, NetPanelVerifyResult } from './panelVerify';

// ==================== 对战（N5：化身构造与视角翻转） ====================
export {
  NET_AVATAR_DANGER_LEVEL,
  NET_AVATAR_DAMAGE_COEFFICIENT,
  NET_AVATAR_ICON,
  avatarDamageRange,
  avatarMaxMana,
  buildAvatarEnemy,
  inferAvatarAttackType
} from './netAvatar';
export type { NetAvatarOptions } from './netAvatar';
export {
  NET_DUEL_END_REASONS,
  NET_DUEL_INTERRUPTED_REASON,
  classifyLogSide,
  duelInterruptedLogText,
  duelOutcomeForGuest,
  duelOutcomeFromCombatResult,
  duelOutcomeTitleForSpectator,
  duelOutcomeLogText,
  duelOutcomeTitle,
  projectDuelView,
  relocateLogMessage,
  toDuelLogView
} from './duelView';
export type { NetDuelLogView, NetDuelView, NetLogSide } from './duelView';
