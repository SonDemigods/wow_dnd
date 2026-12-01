/**
 * @fileoverview 联机协议层（纯函数）
 * @description 连接码编解码、报文信封编解码、握手与意图校验、序号/去重器、标识生成。
 *              本文件**不依赖 Vue / Pinia / 浏览器 API**（仅用 TextEncoder/TextDecoder
 *              与随机数），因此可 100% 单测且不含任何真实网络副作用。
 *
 *              连接码 = base64url(JSON(NetConnectCodePayload))：SDP + ICE + 版本 + 昵称
 *              + 房间规则，人工复制粘贴完成信令，全程无服务端。
 * @module net
 */
import {
  NET_PARTY_TURN_TIMEOUT_MS,
  NET_PROTOCOL_VERSION,
  NET_MAX_MEMBERS,
  NET_MAX_SPECTATORS,
  NET_ERROR_MESSAGES,
  type NetCombatIntent,
  type NetConnectCodePayload,
  type NetEnvelope,
  type NetEnvelopeBase,
  type NetEnvelopeInput,
  type NetErrorCode,
  type NetExploreIntent,
  type NetMessageKind,
  type NetResult,
  type NetRoomMode
} from './types';

// ============================================================================
// 内部：base64url（UTF-8 安全，不用 escape/btoa，中英混排无损）
// ============================================================================

/** base64url 字母表（`-`/`_` 替代 `+`/`/`，无填充位，便于粘贴到聊天窗口） */
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** 字符码 → 6bit 值的反查表（-1 表示非法字符） */
const B64_REVERSE: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) {
    table[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

/** UTF-8 解码器（fatal：非法字节序列直接判失败，不让乱码进入协议） */
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function bytesToBase64Url(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (has1) out += B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (has2) out += B64_ALPHABET[b2 & 0x3f];
  }
  return out;
}

function base64UrlToBytes(text: string): Uint8Array | null {
  const len = text.length;
  // base64 的长度模 4 为 1 在数学上不可能出现，直接判非法
  if (len % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const rem = len - i;
    const c0 = B64_REVERSE[text.charCodeAt(i)];
    const c1 = rem > 1 ? B64_REVERSE[text.charCodeAt(i + 1)] : -1;
    const c2 = rem > 2 ? B64_REVERSE[text.charCodeAt(i + 2)] : -1;
    const c3 = rem > 3 ? B64_REVERSE[text.charCodeAt(i + 3)] : -1;
    // 越界字符码（>=128，例如将中文误粘进连接码）查表得到 undefined，与 -1 同等判非法
    if (!(c0 >= 0) || !(c1 >= 0) || (rem > 2 && !(c2 >= 0)) || (rem > 3 && !(c3 >= 0))) return null;
    out[o] = (c0 << 2) | (c1 >> 4);
    o += 1;
    if (rem > 2) {
      out[o] = ((c1 & 0x0f) << 4) | (c2 >> 2);
      o += 1;
    }
    if (rem > 3) {
      out[o] = ((c2 & 0x03) << 6) | c3;
      o += 1;
    }
  }
  return out.subarray(0, o);
}

function fail(code: NetErrorCode): { ok: false; code: NetErrorCode; message: string } {
  return { ok: false, code, message: NET_ERROR_MESSAGES[code] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

// ============================================================================
// 标识生成
// ============================================================================

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 生成短随机串（优先 WebCrypto，无则回退 Math.random；仅用于非安全场景的对等标识） */
function randomToken(length: number): string {
  const bytes = new Uint8Array(length);
  const webCrypto = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < length; i += 1) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}

/** 生成房间标识（人类可读前缀 + 随机段，便于多房间并存时肉眼区分） */
export function createRoomId(): string {
  return `room-${randomToken(8)}`;
}

/** 生成对等标识 */
export function createPeerId(): string {
  return `peer-${randomToken(8)}`;
}

// ============================================================================
// 连接码编解码
// ============================================================================

/**
 * 编码连接码
 * @param payload - 连接码载荷（调用方负责填入正确的 `v`）
 * @returns base64url 文本（无填充，可直接粘贴）
 */
export function encodeConnectCode(payload: NetConnectCodePayload): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

/**
 * 解码连接码
 *
 * 逐层收窄：base64 → UTF-8 → JSON → 结构 → 版本。任一环节失败都返回**中文可解释**的
 * 错误码，绝不静默失败（设计稿验收标准 5）。
 */
export function decodeConnectCode(code: string): NetResult<NetConnectCodePayload> {
  const trimmed = code.trim();
  if (trimmed.length === 0) return fail('bad_base64');

  const bytes = base64UrlToBytes(trimmed);
  if (bytes === null) return fail('bad_base64');

  let json: string;
  try {
    json = UTF8_DECODER.decode(bytes);
  } catch {
    return fail('bad_base64');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return fail('bad_json');
  }

  if (!isRecord(raw)) return fail('bad_payload');

  const { k, v, room, mode, nick, peerId, sdp, ice, rules } = raw;
  if ((k !== 'offer' && k !== 'answer') || !isNonEmptyString(room) || !isNonEmptyString(peerId)) {
    return fail('bad_payload');
  }
  if ((mode !== 'coop' && mode !== 'pvp') || !isNonEmptyString(nick) || !isNonEmptyString(sdp)) {
    return fail('bad_payload');
  }
  if (!Array.isArray(ice) || !isRecord(rules)) return fail('bad_payload');
  if (!isFiniteNumber(v)) return fail('bad_payload');

  if (v !== NET_PROTOCOL_VERSION) return fail('unsupported_version');

  return {
    ok: true,
    data: {
      k,
      v,
      room,
      mode,
      nick,
      peerId,
      sdp,
      ice: ice.filter(isRecord).map(item => ({
        candidate: typeof item.candidate === 'string' ? item.candidate : '',
        sdpMid: typeof item.sdpMid === 'string' ? item.sdpMid : null,
        sdpMLineIndex: isFiniteNumber(item.sdpMLineIndex) ? item.sdpMLineIndex : null
      })),
      rules: {
        // 非法/缺省/非正数一律兜底为默认时限：原先兜底 0 会把队友回合挂成
        // 「立即代打防御」（setTimeout(0) 即触发），等于变相永久剥夺其行动权
        turnTimeoutMs:
          isFiniteNumber(rules.turnTimeoutMs) && rules.turnTimeoutMs > 0
            ? rules.turnTimeoutMs
            : NET_PARTY_TURN_TIMEOUT_MS,
        allowConsumables: rules.allowConsumables === true,
        levelBand: isFiniteNumber(rules.levelBand) ? rules.levelBand : 0
      }
    }
  };
}

// ============================================================================
// 信封编解码
// ============================================================================

/**
 * 已知报文类型白名单
 *
 * 以 `Record<NetMessageKind, true>` 承载而非数组：新增报文类型时漏登记会**直接编译失败**，
 * 而不是到了链路上才被当成 `bad_payload` 静默丢帧（N2 探索四类最初就是这样整条链路失效的）。
 */
const KNOWN_KIND_FLAGS: Record<NetMessageKind, true> = {
  hello: true,
  hello_ack: true,
  heartbeat: true,
  bye: true,
  intent: true,
  intent_reject: true,
  chat: true,
  combat_log: true,
  combat_snapshot: true,
  combat_settlement: true,
  room_state: true,
  explore_intent: true,
  explore_state: true,
  explore_delta: true,
  explore_event: true,
  duel_start: true,
  duel_result: true
};

const KNOWN_KINDS: readonly NetMessageKind[] = Object.keys(KNOWN_KIND_FLAGS) as NetMessageKind[];

/**
 * 组装信封的**唯一类型收口点**
 *
 * `NetEnvelope` 是按 `type` 判别的联合，TS 无法在泛型 `K` 下证明
 * `{ type: K; payload: NetMessagePayloadMap[K] }` 命中联合的某一支（既有的
 * `as unknown as` 限制，非本模块独创）。这里把断言集中在**一处**并只喂给两个入口：
 * `buildEnvelope`（类型系统已保证载荷正确）与 `parseEnvelope`（已通过信封层校验），
 * 其余代码一律拿收窄后的判别联合，不再出现裸断言。
 */
function assembleEnvelope(
  base: NetEnvelopeBase,
  type: NetMessageKind,
  payload: unknown
): NetEnvelope {
  return { ...base, type, payload } as unknown as NetEnvelope;
}

/**
 * 构造信封
 *
 * `v` 由协议层统一注入，杜绝调用方漏填或填错版本。
 */
export function buildEnvelope<K extends NetMessageKind>(input: NetEnvelopeInput<K>): NetEnvelope {
  return assembleEnvelope(
    {
      v: NET_PROTOCOL_VERSION,
      room: input.room,
      ch: input.ch,
      seq: input.seq,
      from: input.from
    },
    input.type,
    input.payload
  );
}

/** 序列化信封为待发文本（走 `ctl`/`snap` 通道的字符串帧） */
export function encodeEnvelope(env: NetEnvelope): string {
  return JSON.stringify(env);
}

/**
 * 解析信封
 *
 * 只校验**信封层**（版本 / 通道 / 类型 / 基础字段），载荷的深层校验由消费方按类型
 * 走各自的校验函数（如意图走 `validateIntent`），避免协议层与玩法层互相耦合。
 */
export function parseEnvelope(text: string): NetResult<NetEnvelope> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('bad_json');
  }
  if (!isRecord(raw)) return fail('bad_payload');
  const { v, room, ch, seq, from, type, payload } = raw;
  if (v !== NET_PROTOCOL_VERSION) return fail('unsupported_version');
  if (!isNonEmptyString(room) || !isNonEmptyString(from)) return fail('bad_payload');
  if (ch !== 'ctl' && ch !== 'snap') return fail('bad_payload');
  if (!isFiniteNumber(seq) || seq < 0) return fail('bad_payload');
  if (typeof type !== 'string' || !KNOWN_KINDS.includes(type as NetMessageKind)) {
    return fail('bad_payload');
  }
  if (!isRecord(payload)) return fail('bad_payload');

  return {
    ok: true,
    data: assembleEnvelope(
      { v: NET_PROTOCOL_VERSION, room, ch, seq, from },
      type as NetMessageKind,
      payload
    )
  };
}

// ============================================================================
// 握手与意图校验
// ============================================================================

/** 握手校验入参 */
export interface NetHandshakeCheck {
  /** 对端声明的协议版本 */
  version: number;
  /** 对端声明的房间类型 */
  mode: NetRoomMode;
  /** 本端房间类型 */
  expectedMode: NetRoomMode;
  /** 对端 peerId */
  peerId: string;
  /** 已在册成员 peerId（含房主自身） */
  knownPeerIds: readonly string[];
  /** 当前成员数（含房主自身） */
  memberCount: number;
  /** 房间容量上限 */
  maxMembers?: number;
  /**
   * 对端申请以观战身份加入（N6 余项）
   *
   * 为真时跳过房型比对（观战对两种房型都开放）并按观战席位裁决，
   * 不占用战斗容量。
   */
  spectator?: boolean;
  /** 当前观战人数（与 memberCount 分账） */
  spectatorCount?: number;
  /** 观战席位上限 */
  maxSpectators?: number;
}

/**
 * 握手校验（房主侧裁决入房）
 *
 * 判定顺序固定为「版本 → 类型 → 重复 → 容量」：版本不一致是最需要优先提示的
 * （双方需同版本），重复邀请应优先于「房间已满」给出更准确的文案。
 *
 * 观战分支（N6 余项）：观战者没有「进错房」的概念（两种房型都能看），跳过类型
 * 比对；席位与战斗容量分账（`NET_MAX_SPECTATORS`），对战房第三人以观战身份可入、
 * 普通身份仍按容量拒——两条路径的拒入文案各自准确。
 */
export function validateHello(check: NetHandshakeCheck): NetResult<null> {
  if (check.version !== NET_PROTOCOL_VERSION) return fail('unsupported_version');
  if (!check.spectator && check.mode !== check.expectedMode) return fail('mode_mismatch');
  if (check.knownPeerIds.includes(check.peerId)) return fail('duplicate_peer');
  if (check.spectator) {
    if ((check.spectatorCount ?? 0) >= (check.maxSpectators ?? NET_MAX_SPECTATORS)) {
      return fail('spectator_full');
    }
    return { ok: true, data: null };
  }
  if (check.memberCount >= (check.maxMembers ?? NET_MAX_MEMBERS)) return fail('room_full');
  return { ok: true, data: null };
}

/**
 * 把 `bye` 的 reason 还原为错误码
 *
 * `reason` 有两种来源：房主的协议拒绝（值就是 `NetErrorCode`）与玩家自由填写的离房原因
 * （如「玩家退出」）。只有前者能被 `NET_ERROR_MESSAGES` 翻成中文，后者返回 null 由 UI
 * 原样播报。判定直接查文案表本身，避免再维护一份错误码清单而与表走偏。
 */
export function asByeErrorCode(reason: string): NetErrorCode | null {
  return Object.prototype.hasOwnProperty.call(NET_ERROR_MESSAGES, reason) ? (reason as NetErrorCode) : null;
}

/** 意图校验入参 */
export interface NetIntentCheck {
  /** 原始载荷（来自网络，未信任） */
  payload: unknown;
  /** 该成员应使用的单位 ID（`party:<peerId>`） */
  unitId: string;
  /** 该成员快照声明的技能白名单 */
  skillIds: readonly string[];
  /**
   * 房间类型（缺省 `coop`，故既有调用与用例逐字不变）
   *
   * 对战模式下 `unitId` 是化身敌人实例 ID（不再是 `party:<peerId>`），
   * 且 `attack` **不要求** `targetId`：客侧可达目标（房主本体 / 房主宠物）由
   * `selectEnemyAttackTarget` 在房主侧单点决定，采信客侧传来的 targetId 只会
   * 增加作弊面。`summon` 仅对战放行（协作的客侧宠物未并入引擎）。
   */
  mode?: NetRoomMode;
}

/**
 * 校验并规整战斗意图
 *
 * 队友意图全部来自不可信网络，必须在此收口：单位归属、动作枚举、目标必填、
 * 技能白名单。v1 队友不可用治疗/辅助型技能，因此技能意图只放行伤害型技能 id
 * （由 `skillIds` 白名单体现，房主不额外猜类型）。
 *
 * 判定顺序保持「单位归属 → 枚举 → 必填 → 白名单」，新增的 `mode` 分支
 * 只在 `pvp` 下放宽 targetId 的必填要求，coop 分支返回值逐字不变。
 */
export function validateIntent(check: NetIntentCheck): NetResult<NetCombatIntent> {
  const raw = check.payload;
  if (!isRecord(raw)) return fail('bad_payload');
  if (raw.unitId !== check.unitId) return fail('not_member');

  const duel = check.mode === 'pvp';
  const kind = raw.kind;
  if (kind !== 'attack' && kind !== 'skill' && kind !== 'defend' && kind !== 'skip' && kind !== 'summon') {
    return fail('illegal_intent');
  }
  if (kind === 'defend' || kind === 'skip') {
    return { ok: true, data: { unitId: check.unitId, kind } };
  }
  if (kind === 'summon') {
    // 协作的客侧宠物没有并入房主引擎（敌方 AI 都不选队友单位），语义即非法；
    // petId 是否合法（解锁集/定义表）是玩法层裁决，本层只管形状
    if (!duel) return fail('illegal_intent');
    if (!isNonEmptyString(raw.petId)) return fail('illegal_intent');
    return { ok: true, data: { unitId: check.unitId, kind, petId: raw.petId } };
  }

  if (kind === 'attack') {
    if (duel) return { ok: true, data: { unitId: check.unitId, kind } };
    if (!isNonEmptyString(raw.targetId)) return fail('illegal_intent');
    return { ok: true, data: { unitId: check.unitId, kind, targetId: raw.targetId } };
  }

  if (!isNonEmptyString(raw.skillId)) return fail('illegal_intent');
  const skillId = raw.skillId;
  if (!check.skillIds.includes(skillId)) return fail('illegal_intent');
  if (duel) return { ok: true, data: { unitId: check.unitId, kind, skillId } };
  if (!isNonEmptyString(raw.targetId)) return fail('illegal_intent');
  return { ok: true, data: { unitId: check.unitId, kind, targetId: raw.targetId, skillId } };
}

// ============================================================================
// 探索意图校验（N2）
// ============================================================================

/** 探索意图校验入参（网格判定结果由调用方算好传入，本函数保持纯函数） */
export interface NetExploreCheck {
  /** 原始载荷（来自网络，未信任） */
  payload: unknown;
  /** 房主是否正处于副本中 */
  exploring: boolean;
  /** 该成员当前位置（房主权威维护；null 表示尚未落位） */
  from: { x: number; y: number } | null;
  /** 目标格是否存在于网格内 */
  cellExists: boolean;
  /** 目标格是否可通行（复用探索模块 `isPassable`：四邻域 + 墙体 + 未揭示隐藏格） */
  passable: boolean;
  /** 目标格是否已结算完成（不可重复交互） */
  completed: boolean;
  /** 目标格是否为仍未破封印的 Boss 格 */
  sealedBoss: boolean;
  /** 是否有挂起战斗（战斗挂起期间禁止继续揭示） */
  battling: boolean;
}

/**
 * 校验并规整探索意图
 *
 * 判定顺序按「拒绝原因的提示价值」排：先给「房主不在副本」这种全局性原因，
 * 再挑载荷毛病，最后才是格子规则（封印 / 已完成 / 不可通行都归 `illegal_intent`，
 * 因为它们对玩家而言都是「这一步现在不能这么走」）。
 */
export function validateExploreIntent(check: NetExploreCheck): NetResult<NetExploreIntent> {
  if (!check.exploring || !check.from) return fail('not_in_dungeon');

  const raw = check.payload;
  if (!isRecord(raw) || raw.kind !== 'reveal') return fail('bad_payload');
  const x = raw.x;
  const y = raw.y;
  if (typeof x !== 'number' || typeof y !== 'number') return fail('bad_payload');
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) return fail('bad_payload');

  if (!check.cellExists) return fail('illegal_intent');
  if (check.battling) return fail('illegal_intent');
  if (check.sealedBoss) return fail('illegal_intent');
  if (check.completed) return fail('illegal_intent');
  if (!check.passable) return fail('illegal_intent');

  return { ok: true, data: { kind: 'reveal', x, y } };
}

// ============================================================================
// 序号与去重
// ============================================================================

/** 发送序号发生器 */
export interface NetSequencer {
  /** 取下一个序号（从 1 开始单调递增） */
  next(): number;
  /** 当前值（不递增） */
  current(): number;
}

/** 创建发送序号发生器 */
export function createSequencer(start: number = 0): NetSequencer {
  let value = start;
  return {
    next: () => (value += 1),
    current: () => value
  };
}

/** 接收去重器 */
export interface NetDeduper {
  /** 是否应处理该报文；重复/回退的报文返回 false */
  shouldProcess(from: string, seq: number): boolean;
  /** 记录某发送方的最新序号 */
  mark(from: string, seq: number): void;
  /** 某发送方的最新序号（未见过返回 -1） */
  lastSeq(from: string): number;
  /** 清空全部记录 */
  reset(): void;
}

/**
 * 创建按发送方分桶的序号去重器
 *
 * 可靠通道内只做幂等：同一 `from` 只接受**严格递增**的 `seq`。乱序晚到的旧报文
 * 直接丢弃，不做补发（重传由传输层负责，见设计稿 3.2）。
 */
export function createDeduper(): NetDeduper {
  const lastSeqMap = new Map<string, number>();
  return {
    shouldProcess: (from, seq) => {
      const last = lastSeqMap.get(from);
      if (last !== undefined && seq <= last) return false;
      lastSeqMap.set(from, seq);
      return true;
    },
    mark: (from, seq) => {
      lastSeqMap.set(from, seq);
    },
    lastSeq: from => lastSeqMap.get(from) ?? -1,
    reset: () => lastSeqMap.clear()
  };
}
