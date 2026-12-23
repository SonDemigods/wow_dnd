/**
 * @fileoverview 传输层抽象与内存回环实现
 * @description 定义 net 模块的传输契约（`NetTransport` / `NetPeerSession` /
 *              `NetSessionFactory`），并提供**零网络**的内存回环实现。
 *
 *              为什么要抽象一层：
 *              1. 真实实现是 `RTCPeerConnection`（浏览器 API），单元测试严禁触网
 *                 （code_rule.md 第五章红线），必须有可注入的替身；
 *              2. 房间状态机与运行时只依赖本契约，回环实现即「两个端点跑在同一进程」，
 *                 可以让 roomStore / hostRuntime / guestRuntime 的分录用真对象测。
 *
 *              真实实现见 `rtcTransport.ts`，由 roomStore 懒加载（不联机时零开销）。
 * @module net
 */
import type { NetChannel, NetConnectionState, NetIceCandidateWire, NetTurnConfig } from './types';

// ============================================================================
// 契约
// ============================================================================

/**
 * 信令片段
 *
 * 连接码的传输相关部分（SDP + 已收集 ICE）。回环实现里是不透明的占位文本，
 * 真实实现里是 SDP 全文——协议层只负责搬运，不理解内容。
 */
export interface NetSignal {
  sdp: string;
  ice: NetIceCandidateWire[];
}

/**
 * 传输端点
 *
 * 一条到单个对端的链路。`linkId` 由本地生成、只用于本端路由（对等身份 `peerId`
 * 属协议层，由 `hello` / `hello_ack` 报文携带并绑定），因为建链初期尚未拿到对端身份。
 */
export interface NetTransport {
  /** 本地链路标识 */
  readonly linkId: string;
  /** 当前连接状态 */
  readonly state: NetConnectionState;
  /**
   * 发送一帧文本
   * @returns 是否已提交到发送队列（链路未就绪返回 false，由上层决定重试或丢弃）
   */
  send(channel: NetChannel, text: string): boolean;
  /** 关闭链路（幂等） */
  close(): void;
  /** 注册收到帧的回调（传 null 取消；后注册者覆盖） */
  onMessage(handler: ((channel: NetChannel, text: string) => void) | null): void;
  /** 注册连接状态变化的回调（传 null 取消；后注册者覆盖） */
  onStateChange(handler: ((state: NetConnectionState) => void) | null): void;
}

/**
 * 可完成信令交换的传输会话
 *
 * 三步握手（人工复制粘贴，无服务端）：
 * 1. 发起方 `createInitiatorSignal()` → 复制成连接码给对方；
 * 2. 应答方 `createResponderSignal(发起方信令)` → 复制应答码回传；
 * 3. 发起方 `acceptResponderSignal(应答信令)` → 双方进入 `connected`。
 */
export interface NetPeerSession extends NetTransport {
  /** 第 1 步：产出发起方信令（等 ICE 收集完成后一次性出码） */
  createInitiatorSignal(): Promise<NetSignal>;
  /** 第 2 步：应答方消费发起方信令并产出应答信令 */
  createResponderSignal(initiator: NetSignal): Promise<NetSignal>;
  /** 第 3 步：发起方接收应答信令完成建链 */
  acceptResponderSignal(responder: NetSignal): Promise<void>;
}

/** 会话创建参数 */
export interface NetSessionOptions {
  /** ICE 服务器地址列表（回环实现忽略，真实实现转成 RTCIceServer[]） */
  iceServers?: string[];
  /** TURN 中继（仅真实实现使用；回环实现忽略） */
  turn?: NetTurnConfig | null;
}

/**
 * 会话工厂
 *
 * roomStore 只认这个接口：房主侧取 `createInitiator()`，访客侧取 `createResponder()`。
 * 默认走 `rtcTransport` 的真实实现，测试注入回环实现。
 */
export interface NetSessionFactory {
  createInitiator(options?: NetSessionOptions): NetPeerSession;
  createResponder(options?: NetSessionOptions): NetPeerSession;
}

// ============================================================================
// 内存回环实现
// ============================================================================

/** 回环链路选项（用于模拟弱网） */
export interface NetLoopbackOptions {
  /** 单向延迟（毫秒），默认 0 表示同帧投递（测试无需假定时器） */
  latencyMs?: number;
  /** 丢包率（0~1），默认 0 */
  dropRate?: number;
  /**
   * 仅作用于 `snap` 通道的丢包率（0~1）
   *
   * 真实链路上 `ctl` 是有序可靠通道（丢帧由 SCTP 重传），只有 `snap` 会乱序 / 缺失，
   * 因此弱网用例用本项还原真实形状；未设置时退化为 `dropRate`（两通道同等丢包）。
   */
  snapDropRate?: number;
  /** 随机源（注入后丢包可复现），默认 Math.random */
  rng?: () => number;
}

let loopbackSeq = 0;

/**
 * 内存回环端点
 *
 * 语义对齐 `RTCPeerConnection` 的可观测子集：未建链时 `send` 返回 false；
 * 三步信令交换完成后双方各自进入 `connected`；本端 `close` 会把对端推入 `disconnected`。
 */
class LoopbackSession implements NetPeerSession {
  readonly linkId: string;
  private peer: LoopbackSession | null = null;
  private localReady = false;
  private remoteReady = false;
  /** 对端已关闭本端链路的标记：使 `state` 读值与 `disconnected` 状态回调保持一致 */
  private remoteGone = false;
  private closed = false;
  private messageHandler: ((channel: NetChannel, text: string) => void) | null = null;
  private stateHandler: ((state: NetConnectionState) => void) | null = null;
  private readonly latencyMs: number;
  private readonly dropRate: number;
  private readonly snapDropRate: number;
  private readonly rng: () => number;

  constructor(role: 'init' | 'resp', options: NetLoopbackOptions) {
    loopbackSeq += 1;
    this.linkId = `loop-${role}-${loopbackSeq}`;
    this.latencyMs = options.latencyMs ?? 0;
    this.dropRate = options.dropRate ?? 0;
    this.snapDropRate = options.snapDropRate ?? this.dropRate;
    this.rng = options.rng ?? Math.random;
  }

  get state(): NetConnectionState {
    if (this.closed) return 'closed';
    if (this.localReady && this.remoteReady) return 'connected';
    if (this.remoteGone) return 'disconnected';
    return 'connecting';
  }

  /** 与对端互相绑定（仅由本模块的工厂函数调用） */
  bind(peer: LoopbackSession): void {
    this.peer = peer;
  }

  onMessage(handler: ((channel: NetChannel, text: string) => void) | null): void {
    this.messageHandler = handler;
  }

  onStateChange(handler: ((state: NetConnectionState) => void) | null): void {
    this.stateHandler = handler;
  }

  send(channel: NetChannel, text: string): boolean {
    const peer = this.peer;
    if (this.state !== 'connected' || peer === null) return false;
    const rate = channel === 'snap' ? this.snapDropRate : this.dropRate;
    // 丢包按「已成功入队」处理：链路正常但帧丢失，与真实弱网一致（上层靠 seq 幂等兜底）
    if (rate > 0 && this.rng() < rate) return true;
    if (this.latencyMs > 0) {
      setTimeout(() => peer.push(channel, text), this.latencyMs);
    } else {
      peer.push(channel, text);
    }
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const peer = this.peer;
    this.localReady = false;
    this.emitState('closed');
    peer?.remoteClosed();
  }

  /** 对端关闭时的本地投影（对应 iceConnectionState 离开 connected） */
  remoteClosed(): void {
    if (this.closed) return;
    this.remoteReady = false;
    this.remoteGone = true;
    this.emitState('disconnected');
  }

  createInitiatorSignal(): Promise<NetSignal> {
    this.localReady = true;
    this.syncState();
    return Promise.resolve({ sdp: `sdp-${this.linkId}`, ice: [] });
  }

  createResponderSignal(initiator: NetSignal): Promise<NetSignal> {
    // 只表示「本端就绪」：真实链路上应答方在房主拿到应答码之前发不出任何数据
    // （DTLS 需双方描述齐备），故此处不置 remoteReady，避免比生产实现更早地放行发送
    this.localReady = initiator.sdp.length > 0;
    this.syncState();
    return Promise.resolve({ sdp: `sdp-${this.linkId}`, ice: [] });
  }

  acceptResponderSignal(responder: NetSignal): Promise<void> {
    const accepted = responder.sdp.length > 0;
    this.remoteReady = accepted;
    this.syncState();
    // 房主接受应答后对端才真正可收发：握手顺序（谁先 hello）与生产实现保持一致
    this.peer?.peerAccepted(accepted);
    return Promise.resolve();
  }

  /** 房主已接受应答：通知本端「对端现在收得到数据了」 */
  peerAccepted(accepted: boolean): void {
    if (this.closed || !accepted) return;
    this.remoteReady = true;
    this.syncState();
  }

  /** 状态由「未就绪」变为「就绪」时补发一次 connected */
  private syncState(): void {
    if (!this.closed && this.localReady && this.remoteReady) this.emitState('connected');
  }

  private emitState(state: NetConnectionState): void {
    this.stateHandler?.(state);
  }

  private push(channel: NetChannel, text: string): void {
    if (this.closed) return;
    this.messageHandler?.(channel, text);
  }
}

/** 回环链路两端 */
export interface NetLoopbackPair {
  initiator: NetPeerSession;
  responder: NetPeerSession;
}

/**
 * 创建一条内存回环链路（两端已互相绑定）
 *
 * 建链仍需走完三步信令交换，因此能真实驱动 roomStore 的状态机分支。
 */
export function createLoopbackPair(options: NetLoopbackOptions = {}): NetLoopbackPair {
  const initiator = new LoopbackSession('init', options);
  const responder = new LoopbackSession('resp', options);
  initiator.bind(responder);
  responder.bind(initiator);
  return { initiator, responder };
}

/**
 * 创建回环会话工厂
 *
 * 同一工厂内取的发起方/应答方端点会自动两两配对，与真实链路时序一致，
 * 差别只在于「SDP 不经网络、直接在同一进程内传递」。
 */
export function createLoopbackSessionFactory(options: NetLoopbackOptions = {}): NetSessionFactory {
  const idleInitiators: LoopbackSession[] = [];
  const idleResponders: LoopbackSession[] = [];

  const pairUp = (): void => {
    while (idleInitiators.length > 0 && idleResponders.length > 0) {
      const a = idleInitiators.shift() as LoopbackSession;
      const b = idleResponders.shift() as LoopbackSession;
      a.bind(b);
      b.bind(a);
    }
  };

  return {
    createInitiator(): NetPeerSession {
      const session = new LoopbackSession('init', options);
      idleInitiators.push(session);
      pairUp();
      return session;
    },
    createResponder(): NetPeerSession {
      const session = new LoopbackSession('resp', options);
      idleResponders.push(session);
      pairUp();
      return session;
    }
  };
}
