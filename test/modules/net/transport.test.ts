/**
 * @fileoverview 传输层抽象与内存回环实现（net/transport.ts）单元测试
 *
 * 覆盖范围：
 * 1. 建链三步：发起方出码 → 应答方出应答 → 发起方接收应答，双方状态各自投影正确
 * 2. 未就绪时 `send` 返回 false，就绪后按通道投递
 * 3. 回调注册与取消（`onMessage(null)` / `onStateChange(null)`）
 * 4. 关闭语义：本端 closed、对端 disconnected、关闭后不可收发、幂等
 * 5. 弱网模拟：单向延迟（假定时器）与按注入随机源的丢包
 * 6. 回环会话工厂：发起方 / 应答方自动两两配对
 *
 * 零网络：全部走内存回环，不触任何浏览器 API。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createLoopbackPair, createLoopbackSessionFactory } from '@/modules/net/transport';
import type { NetLoopbackPair } from '@/modules/net/transport';
import type { NetConnectionState } from '@/modules/net/types';

/** 走完三步信令交换，使双方进入 connected */
async function handshake(pair: NetLoopbackPair): Promise<void> {
  const offer = await pair.initiator.createInitiatorSignal();
  const answer = await pair.responder.createResponderSignal(offer);
  await pair.initiator.acceptResponderSignal(answer);
}

/** 收集链路状态变化序列 */
function trackState(session: { onStateChange: (h: ((s: NetConnectionState) => void) | null) => void }): NetConnectionState[] {
  const seen: NetConnectionState[] = [];
  session.onStateChange(state => {
    seen.push(state);
  });
  return seen;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('net/transport 回环链路建链', () => {
  it('初始为 connecting 且未建链时发送失败', async () => {
    const pair = createLoopbackPair();

    expect(pair.initiator.linkId).toMatch(/^loop-init-/);
    expect(pair.responder.linkId).toMatch(/^loop-resp-/);
    expect(pair.initiator.state).toBe('connecting');
    expect(pair.responder.state).toBe('connecting');
    expect(pair.initiator.send('ctl', '过早发送')).toBe(false);
    expect(pair.responder.send('snap', '过早发送')).toBe(false);
  });

  it('应答方在房主接受应答前不可发送，确认后才双方就绪', async () => {
    const pair = createLoopbackPair();
    const offer = await pair.initiator.createInitiatorSignal();
    expect(offer.sdp).toContain(pair.initiator.linkId);
    expect(pair.initiator.state).toBe('connecting');

    const answer = await pair.responder.createResponderSignal(offer);
    // 真实链路上应答方在房主拿到应答码之前发不出数据，回环实现同样不提前放行
    expect(pair.responder.state).toBe('connecting');
    expect(pair.responder.send('ctl', '过早发送')).toBe(false);

    await pair.initiator.acceptResponderSignal(answer);
    expect(pair.initiator.state).toBe('connected');
    expect(pair.responder.state).toBe('connected');
  });

  it('建链过程各自补发一次 connected', async () => {
    const pair = createLoopbackPair();
    const initiatorStates = trackState(pair.initiator);
    const responderStates = trackState(pair.responder);

    await handshake(pair);

    expect(initiatorStates).toEqual(['connected']);
    expect(responderStates).toEqual(['connected']);
  });

  it('应答信令缺 sdp 时不进入就绪（视为无效信令）', async () => {
    const pair = createLoopbackPair();
    await pair.initiator.createInitiatorSignal();

    await pair.responder.createResponderSignal({ sdp: '', ice: [] });
    expect(pair.responder.state).toBe('connecting');

    await pair.initiator.acceptResponderSignal({ sdp: '', ice: [] });
    expect(pair.initiator.state).toBe('connecting');
  });
});

describe('net/transport 回环链路收发', () => {
  it('就绪后按通道原样投递文本帧（双向）', async () => {
    const pair = createLoopbackPair();
    await handshake(pair);
    const onResponderFrame = vi.fn();
    const onInitiatorFrame = vi.fn();
    pair.responder.onMessage(onResponderFrame);
    pair.initiator.onMessage(onInitiatorFrame);

    expect(pair.initiator.send('ctl', '{"a":1}')).toBe(true);
    expect(pair.initiator.send('snap', '快照帧')).toBe(true);
    expect(pair.responder.send('ctl', '反向帧')).toBe(true);

    expect(onResponderFrame.mock.calls).toEqual([
      ['ctl', '{"a":1}'],
      ['snap', '快照帧']
    ]);
    expect(onInitiatorFrame.mock.calls).toEqual([['ctl', '反向帧']]);
  });

  it('传 null 可取消收发回调', async () => {
    const pair = createLoopbackPair();
    await handshake(pair);
    const onFrame = vi.fn();
    pair.responder.onMessage(onFrame);
    const states = trackState(pair.responder);

    pair.responder.onMessage(null);
    pair.initiator.send('ctl', '不应送达');
    pair.initiator.close();

    expect(onFrame).not.toHaveBeenCalled();
    expect(states).toEqual(['disconnected']);
  });

  it('注入单向延迟后帧在延迟到点才投递', async () => {
    vi.useFakeTimers();
    const pair = createLoopbackPair({ latencyMs: 120 });
    await handshake(pair);
    const onFrame = vi.fn();
    pair.responder.onMessage(onFrame);

    expect(pair.initiator.send('ctl', '延迟帧')).toBe(true);
    expect(onFrame).not.toHaveBeenCalled();

    vi.advanceTimersByTime(119);
    expect(onFrame).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFrame).toHaveBeenCalledWith('ctl', '延迟帧');
  });

  it('丢包按注入随机源判定：命中丢包阈值时发送成功但帧不送达', async () => {
    const dropPair = createLoopbackPair({ dropRate: 0.5, rng: () => 0.1 });
    await handshake(dropPair);
    const onDrop = vi.fn();
    dropPair.responder.onMessage(onDrop);

    expect(dropPair.initiator.send('ctl', '被丢弃')).toBe(true);
    expect(onDrop).not.toHaveBeenCalled();

    const passPair = createLoopbackPair({ dropRate: 0.5, rng: () => 0.9 });
    await handshake(passPair);
    const onPass = vi.fn();
    passPair.responder.onMessage(onPass);

    expect(passPair.initiator.send('ctl', '正常送达')).toBe(true);
    expect(onPass).toHaveBeenCalledWith('ctl', '正常送达');
  });

  it('snapDropRate 只丢快照通道，控制通道同等随机数下照常送达', async () => {
    const pair = createLoopbackPair({ snapDropRate: 0.5, rng: () => 0.1 });
    await handshake(pair);
    const onFrame = vi.fn();
    pair.responder.onMessage(onFrame);

    // 真实链路上 ctl 由 SCTP 重传保证可靠，弱网用例必须能表达「只有 snap 会丢」这一形状
    expect(pair.initiator.send('ctl', '控制帧')).toBe(true);
    expect(pair.initiator.send('snap', '快照帧')).toBe(true);
    expect(onFrame.mock.calls).toEqual([['ctl', '控制帧']]);
  });

  it('未设 snapDropRate 时快照通道沿用 dropRate（保持原有语义）', async () => {
    const pair = createLoopbackPair({ dropRate: 0.5, rng: () => 0.1 });
    await handshake(pair);
    const onFrame = vi.fn();
    pair.responder.onMessage(onFrame);

    pair.initiator.send('snap', '快照帧');

    expect(onFrame).not.toHaveBeenCalled();
  });
});

describe('net/transport 回环链路关闭', () => {
  it('本端关闭进入 closed，对端投影为 disconnected', async () => {
    const pair = createLoopbackPair();
    await handshake(pair);
    const initiatorStates = trackState(pair.initiator);
    const responderStates = trackState(pair.responder);

    pair.initiator.close();

    expect(pair.initiator.state).toBe('closed');
    expect(pair.responder.state).toBe('disconnected');
    expect(initiatorStates).toEqual(['closed']);
    expect(responderStates).toEqual(['disconnected']);
  });

  it('关闭后不再收发，且重复关闭不再触发状态回调', async () => {
    const pair = createLoopbackPair();
    await handshake(pair);
    const responderFrames = vi.fn();
    pair.responder.onMessage(responderFrames);
    const responderStates = trackState(pair.responder);

    pair.responder.close();
    pair.responder.close();

    expect(responderStates).toEqual(['closed']);
    expect(pair.responder.send('ctl', '关闭后发送')).toBe(false);

    // 对端已投影为 disconnected，发送直接失败
    expect(pair.initiator.state).toBe('disconnected');
    pair.initiator.onMessage(() => undefined);
    expect(pair.initiator.send('ctl', '不应送达')).toBe(false);
    expect(responderFrames).not.toHaveBeenCalled();
  });

  it('未建链时关闭同样把对端投影为断开', async () => {
    const pair = createLoopbackPair();
    const responderStates = trackState(pair.responder);

    pair.initiator.close();

    expect(pair.initiator.state).toBe('closed');
    expect(responderStates).toEqual(['disconnected']);
  });
});

describe('net/transport 回环会话工厂', () => {
  it('同一工厂内取的发起方与应答方自动配对，可完成建链与收发', async () => {
    const factory = createLoopbackSessionFactory();
    const host = factory.createInitiator({ iceServers: ['stun:example.org'] });
    const guest = factory.createResponder();

    const offer = await host.createInitiatorSignal();
    const answer = await guest.createResponderSignal(offer);
    await host.acceptResponderSignal(answer);

    const received: string[] = [];
    host.onMessage((_channel, text) => {
      received.push(text);
    });
    expect(guest.send('ctl', '队友上线')).toBe(true);

    expect(host.state).toBe('connected');
    expect(guest.state).toBe('connected');
    expect(received).toEqual(['队友上线']);
  });

  it('先到先配对：多余的发起方等待后续应答方', async () => {
    const factory = createLoopbackSessionFactory();
    const first = factory.createInitiator();
    const second = factory.createInitiator();
    const responder = factory.createResponder();

    expect(first.linkId).toBeDefined();
    // 第二个发起方尚无应答方可配，链路独立存在（未绑定对端时发送必然失败）
    await first.createInitiatorSignal();
    await responder.createResponderSignal({ sdp: 'sdp-first', ice: [] });
    await first.acceptResponderSignal({ sdp: 'sdp-second', ice: [] });

    expect(first.state).toBe('connected');
    expect(second.state).toBe('connecting');
    expect(second.send('ctl', '无人应答')).toBe(false);
  });

  it('工厂级弱网参数对每条链路生效', async () => {
    vi.useFakeTimers();
    const factory = createLoopbackSessionFactory({ latencyMs: 60 });
    const host = factory.createInitiator();
    const guest = factory.createResponder();
    await handshake({ initiator: host, responder: guest });
    const onFrame = vi.fn();
    guest.onMessage(onFrame);

    host.send('ctl', '工厂级延迟');
    expect(onFrame).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(onFrame).toHaveBeenCalledWith('ctl', '工厂级延迟');
  });
});
