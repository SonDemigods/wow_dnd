/**
 * @fileoverview 自动信令客户端（本地一键信令小工具的前端一侧）
 * @description 纯静态部署没有信令通道，v1 用「连接码人工复制粘贴」绕开（设计稿 2.1）。
 *              本文件是 N4 的兜底增强：玩家自己跑一个本地中继小工具（`scripts/net-relay`），
 *              双方页面填同一个会议号，offer / answer 由中继搬运，人工粘贴退化为备选路径。
 *
 *              三条硬约束：
 *              1. **零开销**：不在任何模块顶层建连，只有玩家真的在面板里点了「用信令」才会
 *                 构造 `EventSource`；没跑中继时这条路径与不存在无异（第六章验收 1）。
 *              2. **可测**：`EventSource` 与 `fetch` 都从依赖注入点取，单测严禁触网
 *                 （code_rule 第五章红线）；URL 拼装与地址校验都是纯函数。
 *              3. **不改变协议**：中继只搬运既有的连接码，`roomStore` 的
 *                 `createInvite` / `joinRoom` / `acceptAnswer` 三步完全复用，
 *                 自动模式失败时人工模式照常可用。
 *
 *              安全说明：中继看到的是本来就打算发给对方的临时 SDP / ICE，泄露面等同人工粘贴；
 *              它不接触账号、存档与任何长期凭据。页面若跑在 https 下，http 中继会被浏览器
 *              按混合内容拦掉——局域网场景本就多用 http，文档里已写明。
 * @module net
 */
// ============================================================================
// 契约
// ============================================================================

/** 中继报文类型（与 `scripts/net-relay/relay.mjs` 的 `RELAY_KINDS` 一一对应） */
export type NetRelayKind = 'offer' | 'answer' | 'relay-error';

/** 中继链路状态 */
export type NetRelayState = 'idle' | 'opening' | 'open' | 'closed' | 'failed';

/** 中继搬运的一帧报文 */
export interface NetRelayEnvelope {
  kind: NetRelayKind;
  /** 会议号 */
  room: string;
  /** 应答方回填的「我在回答哪条邀请」；offer 侧为空串 */
  forId: string;
  /** 连接码（`relay-error` 时为空串） */
  code: string;
  /** 对端昵称 */
  nick: string;
  /** 失败文案（`relay-error` 专用） */
  message: string;
  /** 中继盖章时间 */
  at: number;
  /** 补发帧：这一步在我接入之前就已发生 */
  replayed: boolean;
}

/** 待发送的报文（`peer` 由客户端自己补） */
export interface NetRelayDraft {
  kind: NetRelayKind;
  forId?: string;
  code?: string;
  nick?: string;
  message?: string;
}

/** 本模块的结果类型：只关心「成不成 + 中文原因」，不借用协议错误码语义 */
export type NetRelayResult = { ok: true } | { ok: false; message: string };

/** 自动信令客户端句柄 */
export interface NetRelayClient {
  /** 会议号 */
  readonly room: string;
  /** 中继分配的在场令牌（开流首帧带回，发送时要带上） */
  readonly peer: string;
  /** 当前链路状态 */
  readonly state: NetRelayState;
  /** 发一帧给会议号里的其他人 */
  publish(draft: NetRelayDraft): Promise<NetRelayResult>;
  /** 关闭接入（幂等） */
  close(): void;
}

/** 只用到 `EventSource` 的事件订阅子集（测试替身只需实现这些） */
export interface NetRelayEventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: NetRelaySourceEvent) => void): void;
  close(): void;
}

/** 我们关心的事件负载（`data` 是 SSE 的 `data:` 行文本） */
export interface NetRelaySourceEvent {
  data: string;
}

/** 依赖注入点（单测在此换成替身，实现零网络） */
export interface NetRelayDeps {
  /** `EventSource` 构造器；缺省取全局 */
  createEventSource?: (url: string) => NetRelayEventSourceLike;
  /** `fetch` 实现；缺省取全局 */
  fetchImpl?: typeof globalThis.fetch;
}

// ============================================================================
// 纯函数：地址与会议号
// ============================================================================

/** 会议号长度（与中继侧一致，前端先拦一道，省一次往返） */
export const NET_RELAY_ROOM_MIN = 4;
export const NET_RELAY_ROOM_MAX = 12;

const RELAY_ROOM_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,11}$/;

/**
 * 归一化会议号
 *
 * 与中继侧同一套规则：大写、去空白，不合法返回空串。前端拿空串就能直接给中文提示，
 * 不必等中继回 400。
 */
export function normalizeNetRelayRoom(input: string): string {
  if (typeof input !== 'string') return '';
  const code = input.trim().toUpperCase().replace(/\s+/g, '');
  return RELAY_ROOM_PATTERN.test(code) ? code : '';
}

/**
 * 生成一个会议号
 *
 * 剔除 `O/0`、`I/1` 等易混字符：会议号常被口述或手抄。
 * 中继小工具里有一份同规则的实现（那边不能反向 import 前端代码，否则就不止「搬运工」了），
 * 两处都只做「取 6 位安全字符」这一件事，规则改动时请一起改。
 */
export function createNetRelayRoomCode(random: () => number = Math.random): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    const pick = Math.min(alphabet.length - 1, Math.floor(random() * alphabet.length));
    code += alphabet[pick];
  }
  return code;
}

/** 中继地址校验结果 */
export type NetRelayBaseUrlResult = { ok: true; url: string } | { ok: false; message: string };

/**
 * 校验并归一化中继地址
 *
 * 只接受 `http(s)://` 开头、不含空白的地址，并去掉末尾斜杠：后面要直接拼 `/stream`、
 * `/publish`，留个尾斜杠就会拼出 `//stream` 这种要靠服务端容错的东西。
 */
export function normalizeNetRelayBaseUrl(input: string): NetRelayBaseUrlResult {
  const text = (input ?? '').trim();
  if (!text) return { ok: false, message: '请填写中继地址，例如 http://192.168.1.10:5360' };
  if (/\s/.test(text)) return { ok: false, message: '中继地址不能包含空格' };
  if (!/^https?:\/\//i.test(text)) return { ok: false, message: '中继地址需以 http:// 或 https:// 开头' };
  return { ok: true, url: text.replace(/\/+$/, '') };
}

/** 开流地址 */
export function netRelayStreamUrl(baseUrl: string, room: string): string {
  return `${baseUrl}/stream?room=${encodeURIComponent(room)}`;
}

/** 发送地址 */
export function netRelayPublishUrl(baseUrl: string, room: string): string {
  return `${baseUrl}/publish?room=${encodeURIComponent(room)}`;
}

// ============================================================================
// 客户端
// ============================================================================

/**
 * 创建自动信令客户端
 *
 * 生命周期由调用方（`useNetRelaySignaling`）掌管：面板关掉即 `close()`，
 * 本模块不留任何全局连接与定时器。
 */
export function createNetRelayClient(
  options: {
    baseUrl: string;
    room: string;
    onEnvelope: (envelope: NetRelayEnvelope) => void;
    onState?: (state: NetRelayState, detail: string) => void;
  },
  deps: NetRelayDeps = {}
): NetRelayClient {
  const baseUrl = normalizeNetRelayBaseUrl(options.baseUrl);
  const room = normalizeNetRelayRoom(options.room);
  let state: NetRelayState = 'idle';
  let peer = '';
  let source: NetRelayEventSourceLike | null = null;
  let closed = false;

  const setState = (next: NetRelayState, detail = ''): void => {
    state = next;
    options.onState?.(next, detail);
  };

  /** SSE 帧解析：坏帧直接忽略（中继不该发坏帧，真收到也不该把页面带崩） */
  const handleFrame = (type: string, raw: string): void => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (type === 'relay') {
      if (parsed.state === 'open') {
        peer = typeof parsed.peer === 'string' ? parsed.peer : '';
        setState('open');
      }
      return;
    }
    if (type !== 'offer' && type !== 'answer' && type !== 'relay-error') return;
    const envelope: NetRelayEnvelope = {
      kind: type,
      room: typeof parsed.room === 'string' ? parsed.room : room,
      forId: typeof parsed.forId === 'string' ? parsed.forId : '',
      code: typeof parsed.code === 'string' ? parsed.code : '',
      nick: typeof parsed.nick === 'string' ? parsed.nick : '',
      message: typeof parsed.message === 'string' ? parsed.message : '',
      at: typeof parsed.at === 'number' ? parsed.at : 0,
      replayed: parsed.replayed === true
    };
    options.onEnvelope(envelope);
  };

  const open = (): void => {
    if (closed) return;
    if (!baseUrl.ok) {
      setState('failed', baseUrl.message);
      return;
    }
    if (!room) {
      setState('failed', '会议号不合法：请用 4-12 位字母、数字或连字符');
      return;
    }
    const factory = deps.createEventSource ?? defaultEventSourceFactory();
    if (!factory) {
      setState('failed', '当前浏览器不支持自动信令，请改用人工复制粘贴连接码');
      return;
    }
    setState('opening');
    let created: NetRelayEventSourceLike | null = null;
    try {
      created = factory(netRelayStreamUrl(baseUrl.url, room));
    } catch (error) {
      setState('failed', `中继接入失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!created) {
      setState('failed', '当前浏览器不支持自动信令，请改用人工复制粘贴连接码');
      return;
    }
    source = created;
    // 浏览器自己会重连（指数退避），这里只把「正在重试」这件事告诉界面，
    // 让玩家可以随时退回人工粘贴那条路，而不是干等
    source.addEventListener('error', () => setState('failed', '中继连接中断，正在自动重试；也可改用人工粘贴连接码'));
    for (const type of ['relay', 'offer', 'answer', 'relay-error']) {
      source.addEventListener(type, event => handleFrame(type, event.data));
    }
  };

  const publish = async (draft: NetRelayDraft): Promise<NetRelayResult> => {
    if (!baseUrl.ok) return { ok: false, message: baseUrl.message };
    if (!room) return { ok: false, message: '会议号不合法：请用 4-12 位字母、数字或连字符' };
    if (closed) return { ok: false, message: '本次自动信令已结束，请重新发起' };
    const doFetch = deps.fetchImpl ?? globalThis.fetch;
    if (typeof doFetch !== 'function') return { ok: false, message: '当前浏览器不支持自动信令，请改用人工粘贴连接码' };
    const body = JSON.stringify({
      peer,
      kind: draft.kind,
      forId: draft.forId ?? '',
      code: draft.code ?? '',
      nick: draft.nick ?? '',
      message: draft.message ?? ''
    });
    let response: Response;
    try {
      // 用 text/plain 发 JSON：属于 CORS 简单请求，不会触发预检，
      // 玩家把中继跑在另一个端口（= 另一个源）时也能直接用
      response = await doFetch(netRelayPublishUrl(baseUrl.url, room), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body
      });
    } catch (error) {
      return { ok: false, message: `中继不可达：${error instanceof Error ? error.message : String(error)}` };
    }
    let parsed: { ok?: boolean; error?: string; delivered?: number };
    try {
      parsed = (await response.json()) as typeof parsed;
    } catch {
      return { ok: false, message: `中继返回异常（状态码 ${response.status}）` };
    }
    if (!parsed.ok) return { ok: false, message: parsed.error || '中继拒绝了本次发送' };
    return { ok: true };
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    source?.close();
    source = null;
    setState('closed');
  };

  open();

  return {
    get room(): string {
      return room;
    },
    get peer(): string {
      return peer;
    },
    get state(): NetRelayState {
      return state;
    },
    publish,
    close
  };
}

/** 取全局 `EventSource` 构造器（无该构造器的环境返回 null，由调用方给中文提示） */
function defaultEventSourceFactory(): ((url: string) => NetRelayEventSourceLike) | null {
  const globalSource = (globalThis as { EventSource?: new (url: string) => NetRelayEventSourceLike }).EventSource;
  if (typeof globalSource !== 'function') return null;
  return url => new globalSource(url);
}
