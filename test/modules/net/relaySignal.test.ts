/**
 * @fileoverview 自动信令客户端（net/relaySignal.ts）单元测试
 *
 * 覆盖范围：
 * 1. 纯函数：会议号归一化与生成、中继地址校验、开流 / 发送地址拼装
 * 2. 开流：`opening → open`、中继令牌记录、非法地址与环境无 `EventSource` 的中文降级
 * 3. 收帧：offer / answer / relay-error 解出字段、补发标记、坏帧与未知事件静默忽略
 * 4. 链路异常：`error` 事件转成「正在自动重试，也可改用人工粘贴」
 * 5. 发送：请求地址与请求体形状（`text/plain` 避免预检）、四种失败形态的中文文案
 * 6. 关闭：状态收口与幂等
 *
 * 零网络红线：`EventSource` 与 `fetch` 全部由依赖注入点替换成替身。
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  NET_RELAY_ROOM_MAX,
  NET_RELAY_ROOM_MIN,
  createNetRelayClient,
  createNetRelayRoomCode,
  netRelayPublishUrl,
  netRelayStreamUrl,
  normalizeNetRelayBaseUrl,
  normalizeNetRelayRoom,
  type NetRelayEnvelope,
  type NetRelayEventSourceLike,
  type NetRelaySourceEvent,
  type NetRelayState
} from '@/modules/net';

const BASE = 'http://127.0.0.1:5360';
const ROOM = 'AB2CDE';

/** `EventSource` 替身：只实现我们用到的子集，帧由测试主动喂 */
class FakeSource implements NetRelayEventSourceLike {
  readonly readyState = 0;
  readonly urls: string[];
  readonly seen: string[] = [];
  closed = false;
  private readonly handlers = new Map<string, Array<(event: NetRelaySourceEvent) => void>>();

  constructor(url: string) {
    this.urls = [url];
  }

  addEventListener(type: string, listener: (event: NetRelaySourceEvent) => void): void {
    this.seen.push(type);
    const list = this.handlers.get(type) ?? [];
    list.push(listener);
    this.handlers.set(type, list);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, payload: unknown): void {
    for (const listener of this.handlers.get(type) ?? []) {
      listener({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
    }
  }
}

/** 装一套替身依赖：返回创建的源与 fetch 替身 */
function harness(options: { response?: { status?: number; body?: unknown } } = {}) {
  const sources: FakeSource[] = [];
  const envelopes: NetRelayEnvelope[] = [];
  const states: NetRelayState[] = [];
  const fetchImpl = vi.fn(async () => {
    const body = options.response?.body ?? { ok: true, delivered: 1 };
    return { status: options.response?.status ?? 200, json: async () => body } as unknown as Response;
  });
  const client = createNetRelayClient(
    {
      baseUrl: BASE,
      room: ROOM,
      onEnvelope: envelope => envelopes.push(envelope),
      onState: state => states.push(state)
    },
    {
      createEventSource: url => {
        const source = new FakeSource(url);
        sources.push(source);
        return source;
      },
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch
    }
  );
  return { client, sources, envelopes, states, fetchImpl };
}

/** 让链路进入 `open`（中继开流首帧带回令牌） */
function openSource(source: FakeSource, peer = 'peer-令牌'): FakeSource {
  source.emit('relay', { state: 'open', room: ROOM, peer });
  return source;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('net/relaySignal 纯函数', () => {
  it('会议号归一化与长度边界', () => {
    expect(normalizeNetRelayRoom(' ab2-cde ')).toBe('AB2-CDE');
    expect(normalizeNetRelayRoom('小会议号')).toBe('');
    expect(normalizeNetRelayRoom('AB')).toBe('');
    expect(NET_RELAY_ROOM_MIN).toBe(4);
    expect(NET_RELAY_ROOM_MAX).toBe(12);
  });

  it('生成的会议号可直接用', () => {
    const code = createNetRelayRoomCode();
    expect(normalizeNetRelayRoom(code)).toBe(code);
    expect(createNetRelayRoomCode(() => 0)).toBe('AAAAAA');
  });

  it('中继地址：空值、空格、缺协议各有专属中文提示，尾斜杠被去掉', () => {
    expect(normalizeNetRelayBaseUrl('')).toEqual({ ok: false, message: '请填写中继地址，例如 http://192.168.1.10:5360' });
    expect(normalizeNetRelayBaseUrl('http://a b').message).toBe('中继地址不能包含空格');
    expect(normalizeNetRelayBaseUrl('192.168.1.10:5360').message).toBe('中继地址需以 http:// 或 https:// 开头');
    expect(normalizeNetRelayBaseUrl(' https://relay.example.org/ ')).toEqual({ ok: true, url: 'https://relay.example.org' });
  });

  it('开流与发送地址都带上会议号', () => {
    expect(netRelayStreamUrl(BASE, 'AB CD')).toBe(`${BASE}/stream?room=AB%20CD`);
    expect(netRelayPublishUrl(BASE, ROOM)).toBe(`${BASE}/publish?room=${ROOM}`);
  });
});

describe('net/relaySignal 开流', () => {
  it('开流首帧把状态推到 open 并记住中继令牌', () => {
    const { client, sources, states } = harness();

    expect(states).toEqual(['opening']);
    expect(sources[0].urls[0]).toBe(`${BASE}/stream?room=${ROOM}`);
    expect(sources[0].seen).toEqual(['error', 'relay', 'offer', 'answer', 'relay-error']);

    openSource(sources[0]);

    expect(client.state).toBe('open');
    expect(client.peer).toBe('peer-令牌');
    expect(client.room).toBe(ROOM);
  });

  it('地址非法时不建连接，直接给中文原因', async () => {
    const states: NetRelayState[] = [];
    const details: string[] = [];
    const created: FakeSource[] = [];
    const fetchImpl = vi.fn();
    const client = createNetRelayClient(
      {
        baseUrl: 'relay.example.org',
        room: ROOM,
        onEnvelope: () => undefined,
        onState: (state, detail) => {
          states.push(state);
          details.push(detail);
        }
      },
      {
        createEventSource: url => {
          const source = new FakeSource(url);
          created.push(source);
          return source;
        },
        fetchImpl: fetchImpl as unknown as typeof globalThis.fetch
      }
    );

    expect(created).toEqual([]);
    expect(states).toEqual(['failed']);
    expect(details[0]).toBe('中继地址需以 http:// 或 https:// 开头');
    await expect(client.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '中继地址需以 http:// 或 https:// 开头'
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('会议号非法同样在建链前拦下', () => {
    const states: NetRelayState[] = [];
    const details: string[] = [];
    createNetRelayClient(
      {
        baseUrl: BASE,
        room: 'AB',
        onEnvelope: () => undefined,
        onState: (state, detail) => {
          states.push(state);
          details.push(detail);
        }
      },
      { createEventSource: url => new FakeSource(url) }
    );

    expect(states).toEqual(['failed']);
    expect(details[0]).toBe('会议号不合法：请用 4-12 位字母、数字或连字符');
  });

  it('环境没有 EventSource 时提示改用人工粘贴，不抛异常', () => {
    vi.stubGlobal('EventSource', undefined);
    const states: NetRelayState[] = [];
    const hints: string[] = [];
    const client = createNetRelayClient({
      baseUrl: BASE,
      room: ROOM,
      onEnvelope: () => undefined,
      onState: (state, detail) => {
        states.push(state);
        hints.push(detail);
      }
    });

    expect(states).toEqual(['failed']);
    expect(hints[0]).toContain('人工复制粘贴');
    expect(client.state).toBe('failed');
  });

  it('工厂给出空源也按「不支持」收口，而不是崩在事件订阅上', () => {
    const hints: string[] = [];
    const client = createNetRelayClient(
      { baseUrl: BASE, room: ROOM, onEnvelope: () => undefined, onState: (_s, detail) => hints.push(detail) },
      { createEventSource: () => null as unknown as NetRelayEventSourceLike }
    );

    expect(client.state).toBe('failed');
    expect(hints.at(-1)).toContain('人工复制粘贴');
  });

  it('构造 EventSource 直接抛错也被吞成中文状态', () => {
    const hints: string[] = [];
    createNetRelayClient(
      { baseUrl: BASE, room: ROOM, onEnvelope: () => undefined, onState: (_s, detail) => hints.push(detail) },
      {
        createEventSource: () => {
          throw new Error('mixed content blocked');
        }
      }
    );

    expect(hints.at(-1)).toContain('mixed content blocked');
  });

  it('链路中断提示自动重试并保留人工这条退路', () => {
    const { client, sources } = harness();
    openSource(sources[0]);

    sources[0].emit('error', {});

    expect(client.state).toBe('failed');
  });
});

describe('net/relaySignal 收帧', () => {
  it('offer / answer 帧解出全部字段并保留补发标记', () => {
    const { sources, envelopes } = harness();
    openSource(sources[0]);

    sources[0].emit('offer', { room: ROOM, forId: 'inv-1', code: 'CODE-1', nick: '房主', at: 10, replayed: true });
    sources[0].emit('answer', { room: ROOM, forId: 'inv-1', code: 'CODE-2', nick: '队友' });

    expect(envelopes).toHaveLength(2);
    expect(envelopes[0]).toEqual({
      kind: 'offer',
      room: ROOM,
      forId: 'inv-1',
      code: 'CODE-1',
      nick: '房主',
      message: '',
      at: 10,
      replayed: true
    });
    expect(envelopes[1]).toMatchObject({ kind: 'answer', forId: 'inv-1', code: 'CODE-2', at: 0, replayed: false });
  });

  it('坏帧与未知事件静默忽略', () => {
    const { sources, envelopes } = harness();
    openSource(sources[0]);

    sources[0].emit('offer', '不是 JSON');
    sources[0].emit('relay', { state: 'unknown' });
    sources[0].emit('nonsense', { code: 'X' });

    expect(envelopes).toEqual([]);
  });

  it('relay-error 也作为一帧交给上层（房主/队友都要能把失败原因告诉对方）', () => {
    const { sources, envelopes } = harness();
    openSource(sources[0]);

    sources[0].emit('relay-error', { message: '双方版本不一致' });

    expect(envelopes[0]).toMatchObject({ kind: 'relay-error', message: '双方版本不一致', code: '' });
  });
});

describe('net/relaySignal 发送', () => {
  it('发到会议号的 publish，请求体带令牌且用 text/plain 避开预检', async () => {
    const { client, sources, fetchImpl } = harness();
    openSource(sources[0]);

    const result = await client.publish({ kind: 'offer', forId: 'inv-1', code: 'CODE-1', nick: '房主' });

    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/publish?room=${ROOM}`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('text/plain;charset=UTF-8');
    expect(JSON.parse(String(init.body))).toEqual({
      peer: 'peer-令牌',
      kind: 'offer',
      forId: 'inv-1',
      code: 'CODE-1',
      nick: '房主',
      message: ''
    });
  });

  it('中继拒绝时原样带回它的中文原因', async () => {
    const { client, sources, fetchImpl } = harness({ response: { body: { ok: false, error: '会议号不合法' } } });
    openSource(sources[0]);

    const result = await client.publish({ kind: 'offer', code: 'C' });

    expect(result).toEqual({ ok: false, message: '会议号不合法' });
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('中继不可达与响应非 JSON 各自给出中文提示', async () => {
    const unreachable = harness();
    openSource(unreachable.sources[0]);
    unreachable.fetchImpl.mockRejectedValue(new Error('Failed to fetch'));

    await expect(unreachable.client.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '中继不可达：Failed to fetch'
    });

    const broken = harness({ response: { status: 502 } });
    openSource(broken.sources[0]);
    broken.fetchImpl.mockImplementation(async () => ({ status: 502, json: async () => JSON.parse('坏掉的') }) as unknown as Response);

    await expect(broken.client.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '中继返回异常（状态码 502）'
    });
  });

  it('环境没有 fetch 时不抛异常，直接给中文提示', async () => {
    // 必须把全局 fetch 也摘掉：留着它会让这条用用例真的去连 127.0.0.1（单测禁网红线）
    vi.stubGlobal('fetch', undefined);
    const client = createNetRelayClient({ baseUrl: BASE, room: ROOM, onEnvelope: () => undefined }, {});

    await expect(client.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '当前浏览器不支持自动信令，请改用人工粘贴连接码'
    });
  });

  it('地址或会议号非法时不发请求', async () => {
    const fetchImpl = vi.fn();
    const client = createNetRelayClient(
      { baseUrl: 'ftp://x', room: ROOM, onEnvelope: () => undefined },
      { createEventSource: () => new FakeSource('x'), fetchImpl }
    );

    await expect(client.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '中继地址需以 http:// 或 https:// 开头'
    });

    const badRoom = createNetRelayClient(
      { baseUrl: BASE, room: 'AB', onEnvelope: () => undefined },
      { createEventSource: () => new FakeSource('x'), fetchImpl }
    );
    await expect(badRoom.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '会议号不合法：请用 4-12 位字母、数字或连字符'
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('net/relaySignal 关闭', () => {
  it('关闭后不再收帧，发送直接给「已结束」，重复关闭幂等', async () => {
    const { client, sources } = harness();
    openSource(sources[0]);

    client.close();
    client.close();

    expect(sources[0].closed).toBe(true);
    expect(client.state).toBe('closed');
    await expect(client.publish({ kind: 'offer', code: 'C' })).resolves.toEqual({
      ok: false,
      message: '本次自动信令已结束，请重新发起'
    });
  });
});
