/**
 * @fileoverview `relay.mjs` 的类型声明
 * @description 中继小工具本体是**零构建**的原生 ES 模块（玩家终端 `node` 直接跑，不进前端构建），
 *              因此实现用 JSDoc 注释而不是 TS。本声明只服务于单元测试与 IDE：
 *              让 `test/scripts/netRelay.test.ts` 能带类型地驱动纯逻辑，不参与前端打包。
 */

/** 转发出去的一帧报文 */
export interface RelayEnvelope {
  /** 报文类型 */
  kind: 'offer' | 'answer' | 'relay-error';
  /** 会议号 */
  room: string;
  /** 应答方回填的「我在回答哪条邀请」；offer 侧为空串 */
  forId: string;
  /** 连接码（`relay-error` 时为空串） */
  code: string;
  /** 发送者昵称（可空） */
  nick: string;
  /** 错误文案（`relay-error` 专用） */
  message: string;
  /** 中继盖上的时间戳 */
  at: number;
  /** 仅回放帧带该标记：告诉前端「这是补发的那一步，不是刚刚发生的」 */
  replayed?: boolean;
}

/** 待投递给某个订阅者的一帧 */
export interface RelayDelivery {
  peer: string;
  envelope: RelayEnvelope;
}

/** 会议号只读快照 */
export interface RelayRoomSnapshot {
  room: string;
  peers: number;
  hasOffer: boolean;
  hasAnswer: boolean;
  lastActive: number;
}

export interface RelayRegistryOptions {
  now?: () => number;
  ttlMs?: number;
  maxRooms?: number;
  maxSubscribers?: number;
}

export interface RelayJoinRequest {
  room: string;
  peer: string;
}

export interface RelayJoinResult {
  ok: boolean;
  error?: string;
  replay: RelayEnvelope[];
}

export interface RelayPublishRequest {
  room: string;
  peer: string;
  kind: string;
  forId?: string;
  code?: string;
  nick?: string;
  message?: string;
}

export interface RelayPublishResult {
  ok: boolean;
  error?: string;
  envelope?: RelayEnvelope;
  delivered: RelayDelivery[];
}

export interface RelayLeaveResult {
  ok: boolean;
  error?: string;
}

export interface RelayRegistry {
  join(request: RelayJoinRequest): RelayJoinResult;
  leave(request: RelayJoinRequest): RelayLeaveResult;
  publish(request: RelayPublishRequest): RelayPublishResult;
  sweep(): number;
  snapshot(): RelayRoomSnapshot[];
}

export declare const ROOM_CODE_MIN: number;
export declare const ROOM_CODE_MAX: number;
export declare const MAX_ROOMS: number;
export declare const ROOM_TTL_MS: number;
export declare const MAX_SUBSCRIBERS: number;
export declare const MAX_CODE_BYTES: number;
export declare const RELAY_KINDS: readonly string[];

export declare function createRoomCode(random?: () => number): string;
export declare function normalizeRoomCode(input: unknown): string;
export declare function createRelayRegistry(options?: RelayRegistryOptions): RelayRegistry;
export declare function formatSse(event: string, data: unknown): string;
export declare function formatSseComment(text: string): string;
