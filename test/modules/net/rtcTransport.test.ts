/**
 * @fileoverview WebRTC 传输实现（net/rtcTransport.ts）单元测试
 *
 * 覆盖范围：
 * 1. `resolveRuntime`：无注入且环境无 `RTCPeerConnection` 时显式抛错
 * 2. `toRtcIceServers`：STUN 回落、TURN 凭据与多地址展开（N3 TURN 配置入口）
 * 2. ICE 服务器配置转换与默认值
 * 3. 发起方出码：创建 ctl / snap 两条 DataChannel、offer 与 setLocalDescription 调用序列、
 *    ICE 候选收集（含「已完成」「事件完成」「超时兜底」三条等待分支）与幂等
 * 4. 应答方出码 / 接收应答：setRemoteDescription 类型、候选追加顺序与空候选跳过
 * 5. 状态投影：两条通道全开才 connected；connectionState 的 disconnected / failed 映射
 * 6. 收发门禁：通道未开不可发，通道名未知不绑定，close 后不可收发
 *
 * 零网络：全程注入 `RtcRuntime` 替身，不触任何真实浏览器 API。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createRtcSession,
  createRtcSessionFactory,
  toRtcIceServers,
  type RtcDataChannelLike,
  type RtcPeerLike,
  type RtcRuntime
} from '@/modules/net/rtcTransport';
import type { NetConnectionState } from '@/modules/net/types';

// ============================================================================
// RTCPeerConnection / RTCDataChannel 替身
// ============================================================================

class FakeDataChannel implements RtcDataChannelLike {
  readyState = 'connecting';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  readonly sent: string[] = [];
  closeCount = 0;

  constructor(readonly label: string, readonly ordered: boolean | undefined) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCount += 1;
    this.readyState = 'closed';
  }

  /** 测试驱动：模拟通道 open 事件 */
  open(): void {
    this.readyState = 'open';
    this.onopen?.();
  }
}

/** 构造期自动登记，便于测试取回替身实例 */
let pool: FakePeerConnection[] = [];

class FakePeerConnection implements RtcPeerLike {
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  iceGatheringState = 'complete';
  connectionState = 'new';
  signalingState = 'stable';
  onicegatheringstatechange: (() => void) | null = null;
  onicecandidate: ((event: { candidate: unknown }) => void) | null = null;
  ondatachannel: ((event: { channel: RtcDataChannelLike }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  /** 调用序列（断言调用顺序用） */
  readonly calls: string[] = [];
  readonly channels: FakeDataChannel[] = [];
  readonly remoteCandidates: Array<{ candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }> = [];
  closeCount = 0;
  offerCount = 0;
  answerCount = 0;

  constructor(readonly config: { iceServers: Array<{ urls: string }> }) {
    pool.push(this);
  }

  createOffer(): Promise<{ type: 'offer'; sdp: string }> {
    this.calls.push('createOffer');
    this.offerCount += 1;
    return Promise.resolve({ type: 'offer', sdp: `OFFER-${this.offerCount}` });
  }

  createAnswer(): Promise<{ type: 'answer'; sdp: string }> {
    this.calls.push('createAnswer');
    this.answerCount += 1;
    return Promise.resolve({ type: 'answer', sdp: `ANSWER-${this.answerCount}` });
  }

  async setLocalDescription(desc: { type: string; sdp: string }): Promise<void> {
    this.calls.push(`setLocal:${desc.type}`);
    this.localDescription = { type: desc.type, sdp: desc.sdp };
  }

  async setRemoteDescription(desc: { type: string; sdp: string }): Promise<void> {
    this.calls.push(`setRemote:${desc.type}`);
    this.remoteDescription = { type: desc.type, sdp: desc.sdp };
  }

  async addIceCandidate(candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }): Promise<void> {
    this.calls.push(`addIce:${candidate.candidate}`);
    this.remoteCandidates.push(candidate);
  }

  createDataChannel(label: string, options?: { ordered?: boolean }): FakeDataChannel {
    this.calls.push(`dataChannel:${label}`);
    const channel = new FakeDataChannel(label, options?.ordered);
    this.channels.push(channel);
    return channel;
  }

  close(): void {
    this.calls.push('close');
    this.closeCount += 1;
    this.connectionState = 'closed';
  }

  /** 测试驱动：上报本地 ICE 候选 */
  emitCandidate(candidate: string | null): void {
    this.onicecandidate?.({
      candidate: candidate === null ? null : { candidate, sdpMid: '0', sdpMLineIndex: 0 }
    });
  }

  /** 测试驱动：变更 connectionState 并触发回调 */
  emitConnectionState(next: string): void {
    this.connectionState = next;
    this.onconnectionstatechange?.();
  }

  channel(label: string): FakeDataChannel {
    const found = this.channels.find(item => item.label === label);
    if (!found) throw new Error(`缺少通道：${label}`);
    return found;
  }
}

const RTC_RUNTIME: RtcRuntime = { PeerConnection: FakePeerConnection };

/** 创建一个会话并取其替身链路 */
function setup(iceServers?: string[]): { session: ReturnType<typeof createRtcSession>; pc: FakePeerConnection } {
  const session = createRtcSession({ runtime: RTC_RUNTIME, iceServers });
  const pc = pool[pool.length - 1];
  if (!pc) throw new Error('未创建替身链路');
  return { session, pc };
}

/** 收集状态变化 */
function trackState(session: ReturnType<typeof createRtcSession>): NetConnectionState[] {
  const seen: NetConnectionState[] = [];
  session.onStateChange(state => {
    seen.push(state);
  });
  return seen;
}

/** 走发起方三步，得到可收发状态 */
async function connectInitiator(session: ReturnType<typeof createRtcSession>, pc: FakePeerConnection): Promise<void> {
  await session.createInitiatorSignal();
  pc.channel('ctl').open();
  pc.channel('snap').open();
}

beforeEach(() => {
  pool = [];
});

afterEach(() => {
  vi.useRealTimers();
});

// ============================================================================
// 运行环境与配置
// ============================================================================

describe('net/rtcTransport 运行环境', () => {
  it('环境无 RTCPeerConnection 且未注入替身时显式抛错', () => {
    expect(() => createRtcSession()).toThrow(/不支持 WebRTC/);
  });

  it('ICE 地址按 urls 结构下发，缺省时使用公共 STUN', () => {
    setup(['stun:a.example.org', 'turn:b.example.org']);
    setup();

    expect(pool[0]?.config.iceServers).toEqual([
      { urls: 'stun:a.example.org' },
      { urls: 'turn:b.example.org' }
    ]);
    expect(pool[1]?.config.iceServers).toEqual([{ urls: 'stun:stun.l.google.com:19302' }]);
  });

  it('TURN 中继带用户名与凭据一起下发，多条地址逐条展开', () => {
    createRtcSession({
      runtime: RTC_RUNTIME,
      iceServers: ['stun:a.example.org'],
      turn: { urls: 'turn:a.example.org:3478,turn:b.example.org:5349', username: 'wow', credential: 'secret' }
    });

    expect(pool[0]?.config.iceServers).toEqual([
      { urls: 'stun:a.example.org' },
      { urls: 'turn:a.example.org:3478', username: 'wow', credential: 'secret' },
      { urls: 'turn:b.example.org:5349', username: 'wow', credential: 'secret' }
    ]);
  });

  it('匿名 TURN（无凭据）不带空字段，空地址与未配置等价', () => {
    expect(toRtcIceServers([], { urls: ' turn:a.example.org ', username: '', credential: '' })).toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turn:a.example.org' }
    ]);
    expect(toRtcIceServers(['stun:a'], { urls: '  ', username: 'wow', credential: 'x' })).toEqual([{ urls: 'stun:a' }]);
    expect(toRtcIceServers(['stun:a'], null)).toEqual([{ urls: 'stun:a' }]);
  });

  it('工厂透传默认配置并区分发起方 / 应答方', async () => {
    const factory = createRtcSessionFactory({ runtime: RTC_RUNTIME, iceServers: ['stun:default'] });
    const host = factory.createInitiator({ iceServers: ['stun:override'] });
    const guest = factory.createResponder();

    await host.createInitiatorSignal();
    await guest.createResponderSignal({ sdp: 'OFFER', ice: [] });

    expect(pool[0]?.config.iceServers).toEqual([{ urls: 'stun:override' }]);
    expect(pool[1]?.config.iceServers).toEqual([{ urls: 'stun:default' }]);
    expect(pool[1]?.calls).toContain('createAnswer');
  });
});

// ============================================================================
// 发起方出码
// ============================================================================

describe('net/rtcTransport 发起方出码', () => {
  it('创建两条语义通道并按 offer → setLocalDescription 顺序调用', async () => {
    const { session, pc } = setup();

    await session.createInitiatorSignal();

    expect(pc.channels.map(c => [c.label, c.ordered])).toEqual([
      ['ctl', true],
      ['snap', false]
    ]);
    expect(pc.calls).toEqual(['dataChannel:ctl', 'dataChannel:snap', 'createOffer', 'setLocal:offer']);
  });

  it('重复出码不会重复创建通道', async () => {
    const { session, pc } = setup();

    await session.createInitiatorSignal();
    await session.createInitiatorSignal();

    expect(pc.channels).toHaveLength(2);
    expect(pc.offerCount).toBe(2);
  });

  it('收集到的 ICE 候选随信令一并产出，无候选的结束事件被忽略', async () => {
    vi.useFakeTimers();
    const { session, pc } = setup();
    pc.iceGatheringState = 'incomplete';

    const pending = session.createInitiatorSignal();
    pc.emitCandidate('candidate:1 typ host');
    pc.emitCandidate(null);
    pc.emitCandidate(null);
    await vi.advanceTimersByTimeAsync(2000);

    const signal = await pending;

    expect(signal.sdp).toBe('OFFER-1');
    expect(signal.ice).toEqual([{ candidate: 'candidate:1 typ host', sdpMid: '0', sdpMLineIndex: 0 }]);
  });

  it('ICE 收集已完成时立即出码（不等待超时）', async () => {
    vi.useFakeTimers();
    const { session, pc } = setup();
    pc.iceGatheringState = 'complete';

    const signal = await session.createInitiatorSignal();

    expect(signal.sdp).toBe('OFFER-1');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ICE 收集未完成时由状态事件提前收口', async () => {
    vi.useFakeTimers();
    const { session, pc } = setup();
    pc.iceGatheringState = 'incomplete';

    const pending = session.createInitiatorSignal();
    await vi.advanceTimersByTimeAsync(1000);
    pc.iceGatheringState = 'complete';
    pc.onicegatheringstatechange?.();

    const signal = await pending;

    expect(signal.sdp).toBe('OFFER-1');
    expect(vi.getTimerCount()).toBe(0);
    expect(pc.onicegatheringstatechange).toBeNull();
  });

  it('ICE 收集中途卡死时按超时兜底出码（无 STUN 环境不致于永不出码）', async () => {
    vi.useFakeTimers();
    const { session, pc } = setup();
    pc.iceGatheringState = 'incomplete';
    pc.emitCandidate('candidate:slow typ srflx');

    const pending = session.createInitiatorSignal();
    await vi.advanceTimersByTimeAsync(1999);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const signal = await pending;

    expect(signal.sdp).toBe('OFFER-1');
    expect(signal.ice).toHaveLength(1);
  });
});

// ============================================================================
// 应答方出码与接收应答
// ============================================================================

describe('net/rtcTransport 应答方与接收应答', () => {
  it('写入发起方 offer 后产出应答，并追加对端候选', async () => {
    const { session, pc } = setup();

    const signal = await session.createResponderSignal({
      sdp: 'OFFER-REMOTE',
      ice: [
        { candidate: 'candidate:a', sdpMid: '0', sdpMLineIndex: 0 },
        { candidate: '', sdpMid: null, sdpMLineIndex: null },
        { candidate: 'candidate:b', sdpMid: '1', sdpMLineIndex: null }
      ]
    });

    expect(pc.remoteDescription).toEqual({ type: 'offer', sdp: 'OFFER-REMOTE' });
    expect(signal.sdp).toBe('ANSWER-1');
    expect(pc.calls).toEqual(['setRemote:offer', 'addIce:candidate:a', 'addIce:candidate:b', 'createAnswer', 'setLocal:answer']);
  });

  it('接收应答时以 answer 类型写入并追加其候选', async () => {
    const { session, pc } = setup();

    await session.acceptResponderSignal({
      sdp: 'ANSWER-REMOTE',
      ice: [{ candidate: 'candidate:ans', sdpMid: '2', sdpMLineIndex: 2 }]
    });

    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: 'ANSWER-REMOTE' });
    expect(pc.remoteCandidates).toEqual([{ candidate: 'candidate:ans', sdpMid: '2', sdpMLineIndex: 2 }]);
  });
});

// ============================================================================
// 通道与状态投影
// ============================================================================

describe('net/rtcTransport 通道与状态投影', () => {
  it('两条通道全部打开才判定 connected', async () => {
    const { session, pc } = setup();
    const states = trackState(session);
    await session.createInitiatorSignal();

    pc.channel('ctl').open();
    expect(session.state).toBe('connecting');
    expect(states).toEqual([]);

    pc.channel('snap').open();
    expect(session.state).toBe('connected');
    expect(states).toEqual(['connected']);
  });

  it('通道未开时不可发送，开启后按通道投递', async () => {
    const { session, pc } = setup();
    expect(session.send('ctl', '无通道')).toBe(false);

    await session.createInitiatorSignal();
    expect(session.send('snap', '通道未开')).toBe(false);

    pc.channel('ctl').open();
    expect(session.send('ctl', '控制帧')).toBe(true);
    expect(pc.channel('ctl').sent).toEqual(['控制帧']);
    expect(session.send('snap', '仍不可发')).toBe(false);
  });

  it('应答方经 ondatachannel 绑定同名通道并路由入站帧', async () => {
    const { session, pc } = setup();
    const frames: Array<[string, string]> = [];
    session.onMessage((channel, text) => {
      frames.push([channel, text]);
    });

    const ctl = new FakeDataChannel('ctl', true);
    const snap = new FakeDataChannel('snap', false);
    const unknown = new FakeDataChannel('extra', true);
    pc.ondatachannel?.({ channel: ctl });
    pc.ondatachannel?.({ channel: unknown });

    ctl.open();
    expect(session.state).toBe('connecting');
    ctl.onmessage?.({ data: '下行控制帧' });
    snap.onmessage?.({ data: '未绑定的快照帧' });

    expect(frames).toEqual([['ctl', '下行控制帧']]);

    pc.ondatachannel?.({ channel: snap });
    snap.open();
    snap.onmessage?.({ data: '下行快照帧' });

    expect(session.state).toBe('connected');
    expect(frames).toEqual([
      ['ctl', '下行控制帧'],
      ['snap', '下行快照帧']
    ]);
  });

  it('connectionState 投影：connected 需通道齐开，disconnected / failed 各自映射', async () => {
    const { session, pc } = setup();
    const states = trackState(session);
    await session.createInitiatorSignal();
    pc.channel('ctl').open();

    pc.emitConnectionState('connected');
    expect(session.state).toBe('connecting');
    expect(states).toEqual([]);

    pc.channel('snap').open();
    expect(states).toEqual(['connected']);

    pc.emitConnectionState('disconnected');
    expect(session.state).toBe('disconnected');

    pc.emitConnectionState('failed');
    expect(session.state).toBe('closed');
    expect(states).toEqual(['connected', 'disconnected', 'closed']);
  });

  it('状态去重：同一状态不重复回调', async () => {
    const { session, pc } = setup();
    const states = trackState(session);
    await connectInitiator(session, pc);

    pc.emitConnectionState('connected');
    pc.emitConnectionState('connected');

    expect(states).toEqual(['connected']);
  });
});

// ============================================================================
// 关闭
// ============================================================================

describe('net/rtcTransport 关闭', () => {
  it('关闭通道与链路并清空回调，关闭后不可收发', async () => {
    const { session, pc } = setup();
    const states = trackState(session);
    await session.createInitiatorSignal();
    const ctl = pc.channel('ctl');
    const snap = pc.channel('snap');
    ctl.open();
    snap.open();

    session.close();

    expect(ctl.closeCount).toBe(1);
    expect(snap.closeCount).toBe(1);
    expect(ctl.onopen).toBeNull();
    expect(ctl.onmessage).toBeNull();
    expect(pc.closeCount).toBe(1);
    expect(pc.onicecandidate).toBeNull();
    expect(pc.ondatachannel).toBeNull();
    expect(pc.onconnectionstatechange).toBeNull();
    expect(session.state).toBe('closed');
    expect(states).toEqual(['connected', 'closed']);
    expect(session.send('ctl', '关闭后发送')).toBe(false);

    session.close();
    expect(ctl.closeCount).toBe(1);
    expect(states).toEqual(['connected', 'closed']);
  });

  it('关闭后对端状态变化不再改变本地投影', async () => {
    const { session, pc } = setup();
    await connectInitiator(session, pc);
    session.close();
    const states = trackState(session);

    pc.emitConnectionState('disconnected');

    expect(session.state).toBe('closed');
    expect(states).toEqual([]);
  });
});
