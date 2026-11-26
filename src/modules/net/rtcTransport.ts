/**
 * @fileoverview WebRTC 传输实现（RTCPeerConnection 封装）
 * @description 把 `NetPeerSession` 契约落到原生 `RTCPeerConnection` 上：
 *              每对端一条 PC、两条 DataChannel（`ctl` 有序可靠 / `snap` 可跳序），
 *              ICE 收集完成后一次性出信令，供连接码承载。
 *
 *              为什么单独成文件（相对设计稿第四章文件清单的唯一偏差）：
 *              设计稿把 WebRTC 封装写在 `transport.ts`，但那样 roomStore 只要
 *              `import { ... } from './transport'` 就会连带把 `RTCPeerConnection` 的
 *              构造路径拉进首屏依赖，违背「不联机时零初始化」红线（第六章验收 1）。
 *              拆开后可由 roomStore 用 `await import('./rtcTransport')` 懒加载，
 *              `transport.ts` 退化为纯契约 + 测试替身，单测完全不触浏览器 API。
 *
 *              本文件不在单元测试中触网：测试注入 `RTCPeerConnection` 替身，
 *              只断言调用序列与状态投影。
 * @module net
 */
import { NET_DEFAULT_STUN } from './types';
import type { NetChannel, NetConnectionState, NetIceCandidateWire, NetTurnConfig } from './types';
import type {
  NetPeerSession,
  NetSessionOptions,
  NetSessionFactory,
  NetSignal
} from './transport';

/** 控制通道名（双端约定，改名即破坏协议兼容） */
const CHANNEL_CTL = 'ctl';
/** 快照通道名 */
const CHANNEL_SNAP = 'snap';
/** ICE 收集等待上限：超时后用已收集到的候选出码，避免无 STUN 环境把出码卡死 */
const ICE_GATHER_TIMEOUT_MS = 2000;

/** 浏览器 RTCPeerConnection 的最小可测子集（便于测试注入替身，也便于收窄依赖面） */
export interface RtcPeerLike {
  localDescription: { type: string; sdp: string } | null;
  remoteDescription: { type: string; sdp: string } | null;
  iceGatheringState: string;
  connectionState: string;
  signalingState: string;
  onicegatheringstatechange: (() => void) | null;
  createOffer(): Promise<{ type: RTPOfferAnswerType; sdp: string }>;
  createAnswer(): Promise<{ type: RTPOfferAnswerType; sdp: string }>;
  setLocalDescription(desc: { type: RTPOfferAnswerType; sdp: string }): Promise<void>;
  setRemoteDescription(desc: { type: RTPOfferAnswerType; sdp: string }): Promise<void>;
  addIceCandidate(candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }): Promise<void>;
  createDataChannel(label: string, options?: { ordered?: boolean }): RtcDataChannelLike;
  close(): void;
  onicecandidate: ((event: { candidate: unknown }) => void) | null;
  ondatachannel: ((event: { channel: RtcDataChannelLike }) => void) | null;
  onconnectionstatechange: (() => void) | null;
}

/** 浏览器 RTCDataChannel 的最小可测子集 */
export interface RtcDataChannelLike {
  label: string;
  readyState: string;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
}

/** `RTPOfferAnswerType` 的字面量兜底（无 DOM lib 环境也能编译） */
type RTPOfferAnswerType = 'offer' | 'answer' | 'pranswer' | 'rollback';

/** 传给 `RTCPeerConnection` 的一条 ICE 服务器（TURN 需额外带用户名与凭据） */
export interface RtcIceServerLike {
  urls: string;
  username?: string;
  credential?: string;
}

/** 运行时构造器注入点（默认取全局，测试可替换） */
export interface RtcRuntime {
  PeerConnection: new (config: { iceServers: RtcIceServerLike[] }) => RtcPeerLike;
}

/**
 * 组装 `RTCPeerConnection` 的 iceServers
 *
 * TURN 只在 `urls` 非空时追加，且用户名/凭据任一为空就不附加对应字段：
 * 匿名 TURN（允许空用户名）与「只填了地址还没填凭据」的半成品配置都能按原样交给浏览器，
 * 由浏览器给出真实的 ICE 失败，而不是在本模块里悄悄丢弃。
 */
export function toRtcIceServers(urls: readonly string[], turn?: NetTurnConfig | null): RtcIceServerLike[] {
  const list: RtcIceServerLike[] = (urls.length > 0 ? urls : [NET_DEFAULT_STUN]).map(url => ({ urls: url }));
  const turnUrls = (turn?.urls ?? '').trim();
  if (!turnUrls) return list;
  for (const url of turnUrls.split(',').map(item => item.trim()).filter(item => item.length > 0)) {
    const username = turn?.username ?? '';
    const credential = turn?.credential ?? '';
    list.push({ urls: url, ...(username ? { username } : {}), ...(credential ? { credential } : {}) });
  }
  return list;
}

function resolveRuntime(injected?: RtcRuntime): RtcRuntime {
  if (injected) return injected;
  const Ctor = (globalThis as { RTCPeerConnection?: RtcRuntime['PeerConnection'] }).RTCPeerConnection;
  if (!Ctor) {
    throw new Error('当前环境不支持 WebRTC，无法建立联机链路');
  }
  return { PeerConnection: Ctor };
}

/** 等待 ICE 收集完成（带超时兜底） */
function waitForIceGathering(pc: RtcPeerLike, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.onicegatheringstatechange = null;
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
  });
}

/** 通道名 → 逻辑通道 */
function toChannel(label: string): NetChannel | null {
  if (label === CHANNEL_CTL) return 'ctl';
  if (label === CHANNEL_SNAP) return 'snap';
  return null;
}

/**
 * 创建一条 WebRTC 会话
 *
 * 两条 DataChannel 均由发起方预先创建（`ordered` 区分语义），应答方经
 * `ondatachannel` 拿到同名通道，避免双向协商竞态。
 */
export function createRtcSession(options: NetSessionOptions & { runtime?: RtcRuntime } = {}): NetPeerSession {
  const runtime = resolveRuntime(options.runtime);
  const pc = new runtime.PeerConnection({
    iceServers: toRtcIceServers(options.iceServers ?? [], options.turn)
  });

  const linkId = `rtc-${Math.random().toString(36).slice(2, 10)}`;
  const channels = new Map<NetChannel, RtcDataChannelLike>();
  const openChannels = new Set<NetChannel>();
  const localCandidates: NetIceCandidateWire[] = [];

  let state: NetConnectionState = 'connecting';
  let closed = false;
  let messageHandler: ((channel: NetChannel, text: string) => void) | null = null;
  let stateHandler: ((next: NetConnectionState) => void) | null = null;

  const emitState = (next: NetConnectionState): void => {
    if (state === next) return;
    state = next;
    stateHandler?.(next);
  };

  pc.onicecandidate = event => {
    const candidate = event.candidate as { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null;
    if (!candidate || typeof candidate.candidate !== 'string') return;
    localCandidates.push({
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid ?? null,
      sdpMLineIndex: candidate.sdpMLineIndex ?? null
    });
  };

  const bindChannel = (channel: NetChannel, raw: RtcDataChannelLike): void => {
    channels.set(channel, raw);
    raw.onopen = () => {
      openChannels.add(channel);
      if (openChannels.size === 2) emitState('connected');
    };
    raw.onmessage = event => messageHandler?.(channel, event.data);
  };

  const ensureChannels = (): void => {
    if (channels.has('ctl')) return;
    bindChannel('ctl', pc.createDataChannel(CHANNEL_CTL, { ordered: true }));
    bindChannel('snap', pc.createDataChannel(CHANNEL_SNAP, { ordered: false }));
  };

  pc.ondatachannel = event => {
    const channel = toChannel(event.channel.label);
    if (channel) bindChannel(channel, event.channel);
  };

  pc.onconnectionstatechange = () => {
    if (closed) return;
    const raw = pc.connectionState;
    if (raw === 'connected') {
      if (openChannels.size === 2) emitState('connected');
    } else if (raw === 'disconnected') {
      emitState('disconnected');
    } else if (raw === 'failed' || raw === 'closed') {
      emitState('closed');
    }
  };

  const localSignal = (): NetSignal => ({
    sdp: pc.localDescription?.sdp ?? '',
    ice: [...localCandidates]
  });

  /**
   * 应答方：写入发起方 offer 并追加其 ICE 候选
   *
   * 连接码里的 `sdp` 恒为发起方 offer，故类型固定；候选只是追加，不涉及描述类型切换。
   */
  const applySignal = async (signal: NetSignal): Promise<void> => {
    await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
    for (const item of signal.ice) {
      if (!item.candidate) continue;
      await pc.addIceCandidate({
        candidate: item.candidate,
        sdpMid: item.sdpMid,
        sdpMLineIndex: item.sdpMLineIndex
      });
    }
  };

  return {
    linkId,
    get state(): NetConnectionState {
      return closed ? 'closed' : state;
    },
    send(channel: NetChannel, text: string): boolean {
      if (closed) return false;
      const raw = channels.get(channel);
      if (!raw || raw.readyState !== 'open') return false;
      raw.send(text);
      return true;
    },
    close(): void {
      if (closed) return;
      closed = true;
      for (const raw of channels.values()) {
        raw.onopen = null;
        raw.onmessage = null;
        raw.close();
      }
      channels.clear();
      openChannels.clear();
      pc.onicecandidate = null;
      pc.ondatachannel = null;
      pc.onconnectionstatechange = null;
      pc.close();
      emitState('closed');
    },
    onMessage(handler): void {
      messageHandler = handler;
    },
    onStateChange(handler): void {
      stateHandler = handler;
    },
    async createInitiatorSignal(): Promise<NetSignal> {
      ensureChannels();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc, ICE_GATHER_TIMEOUT_MS);
      return localSignal();
    },
    async createResponderSignal(initiator: NetSignal): Promise<NetSignal> {
      await applySignal(initiator);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, ICE_GATHER_TIMEOUT_MS);
      return localSignal();
    },
    async acceptResponderSignal(responder: NetSignal): Promise<void> {
      await pc.setRemoteDescription({ type: 'answer', sdp: responder.sdp });
      for (const item of responder.ice) {
        if (!item.candidate) continue;
        await pc.addIceCandidate({
          candidate: item.candidate,
          sdpMid: item.sdpMid,
          sdpMLineIndex: item.sdpMLineIndex
        });
      }
    }
  };
}

/** 创建 WebRTC 会话工厂（roomStore 懒加载的默认实现） */
export function createRtcSessionFactory(
  defaults: NetSessionOptions & { runtime?: RtcRuntime } = {}
): NetSessionFactory {
  return {
    createInitiator: (options?: NetSessionOptions) => createRtcSession({ ...defaults, ...options }),
    createResponder: (options?: NetSessionOptions) => createRtcSession({ ...defaults, ...options })
  };
}
