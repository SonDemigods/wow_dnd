/**
 * @fileoverview 本地一键信令中继的核心逻辑（纯逻辑，不触网络、不依赖任何第三方包）
 * @description 纯静态部署没有信令通道，本项目用「连接码人工复制粘贴」绕开（设计稿 2.1）。
 *              公网跨 NAT 时来回粘贴会很难受，于是给玩家一个**自选运行**的小工具：
 *              双方页面各自填同一个「会议号」，offer / answer 两条连接码由本中继代为搬运，
 *              人工粘贴退化为兜底路径。
 *
 *              本文件刻意只做「房间登记 + 报文转发 + 回放 + 过期清理」这类纯逻辑：
 *              不 import 任何 `node:` 模块、不碰 socket，因此可以直接被单元测试驱动
 *              （code_rule 第五章：单测严禁触网）。HTTP 外壳见同目录 `server.mjs`。
 *
 *              语义对齐既有联机的「一邀请一链路」模型：
 *              **一个会议号 = 一条自动配对的邀请链路**（1 房主 ↔ 1 队友）。
 *              房主每条邀请配一个会议号，队友用对应会议号即可自动完成三步握手；
 *              要给更多人就用人工邀请码，或各开一个会议号。
 *
 *              安全边界（v1，本地小工具口径）：
 *              - 只搬运临时 SDP / ICE，不承载账号、存档、任何长期凭据；
 *              - 房间数量与存活时长有上限，报文大小有上限，防手滑堆积；
 *              - 无 TLS 无鉴权：中继看到的是本来就打算发给对方的连接码，泄露面等同人工粘贴。
 * @module scripts/net-relay
 */

/** 会议号最小长度 */
export const ROOM_CODE_MIN = 4;

/** 会议号最大长度 */
export const ROOM_CODE_MAX = 12;

/** 同时保有的会议号上限（超出按最近最不活跃淘汰） */
export const MAX_ROOMS = 64;

/** 会议号空闲多久即回收（毫秒） */
export const ROOM_TTL_MS = 30 * 60 * 1000;

/** 单个会议号最多订阅者数（1 房主 + 少量队友，够但不开放） */
export const MAX_SUBSCRIBERS = 4;

/** 单条连接码最大字节数（SDP + ICE 的 base64 通常几 KB） */
export const MAX_CODE_BYTES = 64 * 1024;

/** 报文类型（与前端 `net` 模块的自动信令客户端约定一致） */
export const RELAY_KINDS = ['offer', 'answer', 'relay-error'];

/** 会议号字符集：允许字母数字与内部连字符，避免粘进来就带空格 */
const ROOM_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,11}$/;

/**
 * 生成一个人类友好的会议号
 *
 * 剔除 `O/0`、`I/1` 等易混字符：会议号常被口述或手抄，这不是可有可无的细节。
 * @param {() => number} [random] 随机源（测试注入以获得可复现结果）
 */
export function createRoomCode(random = Math.random) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    const pick = Math.floor(random() * alphabet.length) % alphabet.length;
    code += alphabet[pick];
  }
  return code;
}

/**
 * 归一化会议号
 *
 * 大小写不敏感、允许粘贴时带空格；不合法返回空串（由调用方决定怎么提示），
 * 这样「玩家手输了个奇怪的东西」在纯逻辑层就能判定，不必等到写响应头。
 * @param {unknown} input
 * @returns {string} 合法则返回大写后的会议号，否则空串
 */
export function normalizeRoomCode(input) {
  if (typeof input !== 'string') return '';
  const code = input.trim().toUpperCase().replace(/\s+/g, '');
  return ROOM_PATTERN.test(code) ? code : '';
}

/** 连接码合法性：非空、不超字节上限 */
function checkCode(code) {
  if (typeof code !== 'string' || code.length === 0) return '缺少连接码';
  if (new TextEncoder().encode(code).length > MAX_CODE_BYTES) return '连接码超出长度上限';
  return '';
}

/** 报文类型合法性 */
function checkKind(kind) {
  return RELAY_KINDS.includes(kind) ? '' : `未知报文类型：${String(kind)}`;
}

/**
 * 创建会议登记处
 *
 * 全部操作都是同步的纯状态变换：调用方（HTTP 外壳）负责把返回的报文写进各自的 SSE 流。
 * 之所以返回「待投递列表」而不是回调下去写，是为了让核心逻辑可以在单测里被直接断言。
 *
 * @param {{ now?: () => number, ttlMs?: number, maxRooms?: number, maxSubscribers?: number }} [options]
 */
export function createRelayRegistry(options = {}) {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? ROOM_TTL_MS;
  const maxRooms = options.maxRooms ?? MAX_ROOMS;
  const maxSubscribers = options.maxSubscribers ?? MAX_SUBSCRIBERS;

  /** @type {Map<string, { peers: Set<string>, lastOffer: object | null, lastAnswer: object | null, lastError: object | null, lastActive: number }>} */
  const rooms = new Map();

  function touch(room) {
    const entry = rooms.get(room);
    if (entry) entry.lastActive = now();
  }

  /** 取（必要时创建）会议号；创建时按上限做「最不活跃优先」淘汰 */
  function ensureRoom(room) {
    const existing = rooms.get(room);
    if (existing) return existing;
    if (rooms.size >= maxRooms) {
      let weakest = '';
      let weakestAt = Number.POSITIVE_INFINITY;
      for (const [name, entry] of rooms) {
        if (entry.lastActive < weakestAt) {
          weakest = name;
          weakestAt = entry.lastActive;
        }
      }
      if (weakest) rooms.delete(weakest);
    }
    const created = { peers: new Set(), lastOffer: null, lastAnswer: null, lastError: null, lastActive: now() };
    rooms.set(room, created);
    return created;
  }

  /**
   * 订阅一个会议号
   *
   * 返回该会议号已有的最新报文用于回放：队友在房主之后才打开页面、才连上中继是常态，
   * 没有回放就等于要求「双方必须同时点开界面」，那是不可用的交互。
   * @param {{ room: string, peer: string }} request
   * @returns {{ ok: boolean, error?: string, replay: object[] }}
   */
  function join(request) {
    const room = normalizeRoomCode(request.room);
    if (!room) return { ok: false, error: '会议号不合法', replay: [] };
    const entry = ensureRoom(room);
    if (entry.peers.size >= maxSubscribers) {
      return { ok: false, error: '该会议号的连接位已满', replay: [] };
    }
    entry.peers.add(request.peer);
    touch(room);
    const replay = [];
    if (entry.lastOffer) replay.push({ ...entry.lastOffer, replayed: true });
    if (entry.lastAnswer) replay.push({ ...entry.lastAnswer, replayed: true });
    if (entry.lastError) replay.push({ ...entry.lastError, replayed: true });
    return { ok: true, replay };
  }

  /** 退订（连接断开时调用）：空会议号立刻回收，避免残留在状态页上 */
  function leave(request) {
    const room = normalizeRoomCode(request.room);
    if (!room) return { ok: false, error: '会议号不合法' };
    const entry = rooms.get(room);
    if (!entry) return { ok: true };
    entry.peers.delete(request.peer);
    touch(room);
    if (entry.peers.size === 0) rooms.delete(room);
    return { ok: true };
  }

  /**
   * 转发一条报文给该会议号里的其他人
   *
   * 同时把报文记进回放槽：晚到的订阅者需要它才能补上已经发生的那一步。
   * `relay-error` 是「一方把失败原因告诉对方」的通道（例如版本不一致），
   * 中继不理解其含义，只负责搬运。
   *
   * @param {{ room: string, peer: string, kind: string, forId?: string, code?: string, nick?: string, message?: string }} request
   * @returns {{ ok: boolean, error?: string, envelope?: object, delivered: object[] }}
   */
  function publish(request) {
    const room = normalizeRoomCode(request.room);
    if (!room) return { ok: false, error: '会议号不合法', delivered: [] };
    const kindError = checkKind(request.kind);
    if (kindError) return { ok: false, error: kindError, delivered: [] };
    const codeError = request.kind === 'relay-error' ? '' : checkCode(request.code);
    if (codeError) return { ok: false, error: codeError, delivered: [] };

    const entry = ensureRoom(room);
    const envelope = {
      kind: request.kind,
      room,
      forId: typeof request.forId === 'string' ? request.forId : '',
      code: typeof request.code === 'string' ? request.code : '',
      nick: typeof request.nick === 'string' ? request.nick.slice(0, 24) : '',
      message: typeof request.message === 'string' ? request.message.slice(0, 120) : '',
      at: now()
    };
    if (request.kind === 'offer') entry.lastOffer = envelope;
    if (request.kind === 'answer') entry.lastAnswer = envelope;
    if (request.kind === 'relay-error') entry.lastError = envelope;
    touch(room);

    const delivered = [];
    for (const peer of entry.peers) {
      if (peer === request.peer) continue;
      delivered.push({ peer, envelope });
    }
    return { ok: true, envelope, delivered };
  }

  /** 回收空闲超时的会议号（由外壳定时调用，或每次请求顺手调用） */
  function sweep() {
    const deadline = now() - ttlMs;
    let dropped = 0;
    for (const [name, entry] of [...rooms]) {
      if (entry.lastActive > deadline) continue;
      for (const peer of entry.peers) entry.peers.delete(peer);
      rooms.delete(name);
      dropped += 1;
    }
    return dropped;
  }

  /** 只读快照（给状态页展示：会议号、在场人数、最近动作时间） */
  function snapshot() {
    return [...rooms].map(([room, entry]) => ({
      room,
      peers: entry.peers.size,
      hasOffer: !!entry.lastOffer,
      hasAnswer: !!entry.lastAnswer,
      lastActive: entry.lastActive
    }));
  }

  return { join, leave, publish, sweep, snapshot };
}

/**
 * 打包成一帧 SSE
 *
 * 单行保证由 `JSON.stringify` 自身给出：字符串载荷里的换行会被转义成 `\n` 两字符，
 * 不可能在帧体内留下真换行，因此不需要再手工兜一遍（兜了反而会让人以为真会漏）。
 * @param {string} event 事件名
 * @param {unknown} data 可 JSON 序列化的载荷
 */
export function formatSse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * SSE 注释帧（定期保活，防止中间代理掐掉长连接）
 *
 * 注释没有 JSON 那样的转义救命，正文里混进换行会直接伪造出一帧，所以这里必须兜掉。
 */
export function formatSseComment(text) {
  return `: ${String(text).replace(/\r?\n/g, ' ')}\n\n`;
}
