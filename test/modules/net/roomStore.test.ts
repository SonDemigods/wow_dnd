/**
 * @fileoverview 联机房间 Store（net/roomStore.ts）单元测试
 *
 * 两套夹具并存，各自负责不同层次：
 * 1. **双 Store 集成夹具**：房主与队友各持一个真实 Store，共享同一条内存回环会话工厂，
 *    跑完整的「建房 → 出邀请码 → 加房 → 粘回应答码 → 成员表收敛」链路，验证成员身份、
 *    角色快照、聊天、阶段广播与意图上行的端到端行为。
 * 2. **可控对端夹具**：只有房主是真实 Store，对端由测试直接持有回环端点并手工投递原始报文，
 *    用来精确驱动握手校验、去重、心跳计时、超时与裁撤等时间与异常分支。
 *
 * 时间：统一使用假定时器（心跳 2s / 超时 10s / 裁撤 30s），严禁真实等待与真实网络。
 *
 * N3 追加覆盖：链路抖动后的恢复（流量回来 / 链路事件回来 / 重新握手三条路）、星型拓扑下
 * 无链路队友条目不被误判掉线、成员表连接状态的权威与还原、`bye` 携带协议拒绝时的中文文案
 * 与状态复位、序号去重按通道分桶（snap 抢跑不吞 ctl 帧、旧快照乱序自动取最新）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useNetRoomStore, type NetMember, type NetRoomStoreInstance } from '@/modules/net/roomStore';
import {
  createLoopbackPair,
  createLoopbackSessionFactory,
  type NetPeerSession,
  type NetSessionFactory
} from '@/modules/net/transport';
import {
  buildEnvelope,
  decodeConnectCode,
  encodeConnectCode,
  encodeEnvelope,
  parseEnvelope
} from '@/modules/net/protocol';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  NET_DEFAULT_RULES,
  NET_ERROR_MESSAGES,
  NET_HEARTBEAT_INTERVAL_MS,
  NET_MAX_MEMBERS,
  NET_MAX_SPECTATORS,
  NET_PEER_EVICT_MS,
  NET_PEER_TIMEOUT_MS,
  NET_PROTOCOL_VERSION,
  type NetCharacterSnapshot,
  type NetCombatSnapshot,
  type NetConnectionState,
  type NetEnvelope,
  type NetHelloPayload,
  type NetMessageKind,
  type NetMessagePayloadMap,
  type NetRoomMode
} from '@/modules/net/types';

// ============================================================================
// 夹具与工具
// ============================================================================

const EPOCH = 1_700_000_000_000;
const PEER_ID = 'peer-guest-1';
/** 测试内事件监听统一挂在这个分组，afterEach 一次性清空 */
const GROUP = 'net-room-test';

/** 构造角色快照（只填联机链路关心的字段） */
function character(name: string): NetCharacterSnapshot {
  return {
    name,
    level: 12,
    className: '法师',
    raceName: '人类',
    stats: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 9 },
    attributes: {
      maxHp: 60,
      maxMana: 120,
      physicalAttack: 12,
      physicalDefense: 8,
      magicAttack: 45,
      magicDefense: 20,
      critChance: 0.1,
      dodgeChance: 0.05
    },
    skillIds: ['skill-fireball']
  };
}

/** 构造成员表条目（用于把房间填到容量上限等场景） */
function member(peerId: string, overrides: Partial<NetMember> = {}): NetMember {
  return {
    peerId,
    nick: peerId,
    isHost: false,
    isSelf: false,
    connectionState: 'connected',
    lastSeen: EPOCH,
    latency: -1,
    character: null,
    ...overrides
  };
}

/**
 * 在一个独立 Pinia 上创建房间 Store
 *
 * 默认注入独立的内存回环工厂（绝不触真实 WebRTC）；需要两端配对的用例传入共享工厂，
 * 手工夹具可在拿到 Store 后再 `setTransportFactory` 覆盖成可控端点。
 */
function newStore(factory: NetSessionFactory = createLoopbackSessionFactory()): NetRoomStoreInstance {
  setActivePinia(createPinia());
  const room = useNetRoomStore();
  room.setTransportFactory(factory);
  return room;
}

/** 委托包装：只覆盖关心的方法，其余原样转发（用于注入失败分支） */
function delegate(
  target: NetPeerSession,
  overrides: Partial<Pick<NetPeerSession, 'createInitiatorSignal' | 'createResponderSignal' | 'acceptResponderSignal'>>
): NetPeerSession {
  return {
    linkId: target.linkId,
    get state(): NetPeerSession['state'] {
      return target.state;
    },
    send: (channel, text) => target.send(channel, text),
    close: () => target.close(),
    onMessage: handler => target.onMessage(handler),
    onStateChange: handler => target.onStateChange(handler),
    createInitiatorSignal: () => target.createInitiatorSignal(),
    createResponderSignal: signal => target.createResponderSignal(signal),
    acceptResponderSignal: signal => target.acceptResponderSignal(signal),
    ...overrides
  };
}

/** 双 Store 集成夹具：房主与队友已完成入房握手 */
async function createPairedRoom() {
  const factory = createLoopbackSessionFactory();
  const host = newStore();
  host.setTransportFactory(factory);
  host.setSelfCharacter(character('房主'));
  const invite = await host.createRoom({ nick: '房主' });

  const guest = newStore();
  guest.setTransportFactory(factory);
  guest.setSelfCharacter(character('队友'));
  const answer = await guest.joinRoom(invite.code, '队友');
  if (!answer.ok) throw new Error(`加房失败：${answer.message}`);
  const accepted = await host.acceptAnswer(invite.id, answer.data);
  if (!accepted.ok) throw new Error(`接受应答失败：${accepted.message}`);
  return { host, guest, invite };
}

/** 可控对端夹具：房主为真实 Store，对端报文由测试手工投递 */
async function createHostWithPeer(mode: NetRoomMode = 'coop', wrap?: (link: NetPeerSession) => NetPeerSession) {
  const pair = createLoopbackPair();
  const initiator = wrap ? wrap(pair.initiator) : pair.initiator;
  const host = newStore();
  host.setTransportFactory({
    createInitiator: () => initiator,
    createResponder: () => pair.responder
  });
  host.setSelfCharacter(character('房主'));
  const invite = await host.createRoom({ nick: '房主', mode });

  /** 房主下行帧（已解析） */
  const down: NetEnvelope[] = [];
  pair.responder.onMessage((_channel, text) => {
    const parsed = parseEnvelope(text);
    if (parsed.ok) down.push(parsed.data);
  });

  const signal = await pair.responder.createResponderSignal({ sdp: 'offer-sdp-from-code', ice: [] });
  const answerCode = encodeConnectCode({
    k: 'answer',
    v: NET_PROTOCOL_VERSION,
    room: host.roomId,
    mode,
    nick: '手工队友',
    peerId: PEER_ID,
    sdp: signal.sdp,
    ice: [],
    rules: { ...NET_DEFAULT_RULES }
  });
  const accepted = await host.acceptAnswer(invite.id, answerCode);
  if (!accepted.ok) throw new Error(`接受应答失败：${accepted.message}`);

  let seq = 0;
  const sendRaw = (env: NetEnvelope): boolean => pair.responder.send('ctl', encodeEnvelope(env));
  /** 对端上行一帧（seq 单调递增，可显式指定以复现重复报文） */
  const sendUp = <K extends NetMessageKind>(
    type: K,
    payload: NetMessagePayloadMap[K],
    options: { from?: string; room?: string; seq?: number } = {}
  ): boolean => {
    seq += 1;
    return sendRaw(
      buildEnvelope({
        room: options.room ?? host.roomId,
        ch: 'ctl',
        from: options.from ?? PEER_ID,
        seq: options.seq ?? seq,
        type,
        payload
      })
    );
  };
  const helloPayload = (overrides: Partial<NetHelloPayload> = {}): NetHelloPayload => ({
    v: NET_PROTOCOL_VERSION,
    mode,
    peerId: PEER_ID,
    nick: '手工队友',
    maxMembers: NET_MAX_MEMBERS,
    rules: { ...NET_DEFAULT_RULES },
    character: character('手工队友'),
    ...overrides
  });
  /** 对端发起入房握手 */
  const admit = (overrides: Partial<NetHelloPayload> = {}, options: { seq?: number } = {}) =>
    sendUp('hello', helloPayload(overrides), options);

  return { host, pair, invite, down, sendRaw, sendUp, helloPayload, admit };
}

/** 取下行帧中指定类型的最后一帧 */
function lastFrame<K extends NetMessageKind>(down: NetEnvelope[], type: K) {
  const matched = down.filter((env): env is Extract<NetEnvelope, { type: K }> => env.type === type);
  return matched[matched.length - 1];
}

/**
 * 可手动驱动链路状态的委托
 *
 * 真实 WebRTC 的 `connectionState` 会自己从 `disconnected` 回到 `connected`（抖动），
 * 内存回环没有这个能力，因此把状态回调截下来由测试直接触发，用来复现「抖一下又回来」。
 */
function controllable(target: NetPeerSession) {
  let stateHandler: ((state: NetConnectionState) => void) | null = null;
  const session: NetPeerSession = {
    linkId: target.linkId,
    get state(): NetPeerSession['state'] {
      return target.state;
    },
    send: (channel, text) => target.send(channel, text),
    close: () => target.close(),
    onMessage: handler => target.onMessage(handler),
    onStateChange: handler => {
      stateHandler = handler;
      target.onStateChange(handler);
    },
    createInitiatorSignal: () => target.createInitiatorSignal(),
    createResponderSignal: signal => target.createResponderSignal(signal),
    acceptResponderSignal: signal => target.acceptResponderSignal(signal)
  };
  return { session, flap: (state: NetConnectionState) => stateHandler?.(state) };
}

/** 队友侧夹具：真实 Store + 手工扮演的房主链路（可直接下行 bye 等报文） */
async function createGuestWithManualHost(reasonRoom = 'room-guest-side') {
  const pair = createLoopbackPair();
  const guest = newStore();
  guest.setTransportFactory({
    createInitiator: () => pair.initiator,
    createResponder: () => pair.responder
  });
  guest.setSelfCharacter(character('队友'));
  const offer = encodeConnectCode({
    k: 'offer',
    v: NET_PROTOCOL_VERSION,
    room: reasonRoom,
    mode: 'coop',
    nick: '手工房主',
    peerId: 'peer-host-manual',
    sdp: 'sdp-host-manual',
    ice: [],
    rules: { ...NET_DEFAULT_RULES }
  });
  const joined = await guest.joinRoom(offer, '队友');
  if (!joined.ok) throw new Error(`加房失败：${joined.message}`);
  await pair.initiator.createInitiatorSignal();
  const answer = decodeConnectCode(joined.data);
  if (!answer.ok) throw new Error('应答码无法解码');
  await pair.initiator.acceptResponderSignal({ sdp: answer.data.sdp, ice: [] });

  let seq = 0;
  /** 手工房主下行一帧（通道与序号由用例指定，便于复现乱序） */
  const sendDown = <K extends NetMessageKind>(
    type: K,
    payload: NetMessagePayloadMap[K],
    options: { from?: string; seq?: number; ch?: 'ctl' | 'snap' } = {}
  ): void => {
    seq += 1;
    pair.initiator.send(
      options.ch ?? 'ctl',
      encodeEnvelope(
        buildEnvelope({
          room: reasonRoom,
          ch: options.ch ?? 'ctl',
          from: options.from ?? 'peer-host-manual',
          seq: options.seq ?? seq,
          type,
          payload
        })
      )
    );
  };

  return { guest, pair, sendDown };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EPOCH);
});

afterEach(() => {
  eventBus.clearGroup(GROUP);
  vi.useRealTimers();
});

// ============================================================================
// 初始状态与配置
// ============================================================================

describe('net/roomStore 初始状态与配置', () => {
  it('未建房时只有若干初值，不建链路也不起定时器', () => {
    const room = newStore();

    expect(room.selfId).toMatch(/^peer-/);
    expect(room.roomId).toBe('');
    expect(room.phase).toBe('idle');
    expect(room.role).toBeNull();
    expect(room.members).toEqual([]);
    expect(room.invites).toEqual([]);
    expect(room.chat).toEqual([]);
    expect(room.lastError).toBeNull();
    expect(room.localAnswerCode).toBe('');
    expect(room.isActive).toBe(false);
    expect(room.isHost).toBe(false);
    expect(room.memberCount).toBe(0);
    expect(room.canInvite).toBe(false);
    expect(room.onlineMembers).toEqual([]);
    expect(room.guestMembers).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('队友单位 ID 口径为 party:<peerId>', () => {
    expect(newStore().partyUnitId(PEER_ID)).toBe(`party:${PEER_ID}`);
  });

  it('ICE 服务器仅在未入房时可改', () => {
    const room = newStore();

    room.setIceServers(['stun:custom.example.org']);
    expect(room.iceServers).toEqual(['stun:custom.example.org']);

    room.setPhase('lobby');
    room.setIceServers(['stun:late.example.org']);
    expect(room.iceServers).toEqual(['stun:custom.example.org']);
  });

  it('setSelfCharacter 在未入房时只暂存快照，入房后同步到自身条目', async () => {
    const room = newStore(createLoopbackSessionFactory());
    room.setSelfCharacter(character('先设快照'));

    const invite = await room.createRoom({ nick: '房主' });

    expect(room.members[0]?.character?.name).toBe('先设快照');
    room.setSelfCharacter(character('改后快照'));
    expect(room.members[0]?.character?.name).toBe('改后快照');
    expect(invite.state).toBe('pending');
  });
});

// ============================================================================
// 建房与邀请
// ============================================================================

describe('net/roomStore 建房与邀请', () => {
  it('建房后本机成为房主并产出可解码的 offer 邀请码', async () => {
    const room = newStore();

    const invite = await room.createRoom({ nick: '房主', rules: { levelBand: 5 } });

    expect(room.role).toBe('host');
    expect(room.phase).toBe('hosting');
    expect(room.isActive).toBe(true);
    expect(room.isHost).toBe(true);
    expect(room.canInvite).toBe(true);
    expect(room.roomId).toMatch(/^room-/);
    expect(room.rules).toEqual({ ...NET_DEFAULT_RULES, levelBand: 5 });
    expect(room.members).toHaveLength(1);
    expect(room.members[0]).toMatchObject({ peerId: room.selfId, isHost: true, isSelf: true, connectionState: 'connected' });
    expect(invite.state).toBe('pending');

    const decoded = decodeConnectCodeOrThrow(invite.code);
    expect(decoded.k).toBe('offer');
    expect(decoded.room).toBe(room.roomId);
    expect(decoded.peerId).toBe(room.selfId);
    expect(decoded.nick).toBe('房主');
    expect(decoded.mode).toBe('coop');
    expect(decoded.sdp).toMatch(/^sdp-/);
  });

  it('房主可继续追加邀请，队友侧不可出码', async () => {
    const host = newStore();
    await host.createRoom({ nick: '房主' });
    const guest = newStore();

    const second = await host.createInvite();
    const notHost = await guest.createInvite();

    expect(second.ok).toBe(true);
    expect(host.invites).toHaveLength(2);
    if (!notHost.ok) expect(notHost.code).toBe('bad_payload');
    expect(guest.lastError?.code).toBe('bad_payload');
  });

  it('选手席满但观战席有余时仍可出码（N6 余项：精确裁决在 hello）', async () => {
    const host = newStore();
    await host.createRoom({ nick: '房主' });
    host.members.push(member('peer-2'), member('peer-3'), member('peer-4'));

    const result = await host.createInvite();

    // 邀请码不区分选手 / 观战：任一类席位有余就出码，第三人能否进来由 hello 裁决
    expect(result.ok).toBe(true);
  });

  it('选手席与观战席全满后不再出码', async () => {
    const host = newStore();
    await host.createRoom({ nick: '房主' });
    host.members.push(
      member('peer-2'),
      member('peer-3'),
      member('peer-4'),
      member('spec-1', { spectator: true }),
      member('spec-2', { spectator: true })
    );

    const result = await host.createInvite();

    if (!result.ok) expect(result.code).toBe('room_full');
    expect(result.ok).toBe(false);
  });

  it('出码失败时邀请标记失败并回执 transport_closed', async () => {
    const host = newStore();
    const pair = createLoopbackPair();
    host.setTransportFactory({
      createInitiator: () => delegate(pair.initiator, { createInitiatorSignal: () => Promise.reject(new Error('ICE 收集失败')) }),
      createResponder: () => pair.responder
    });

    const invite = await host.createRoom({ nick: '房主' });
    const retry = await host.createInvite();

    expect(invite.state).toBe('failed');
    expect(invite.error).toBe('ICE 收集失败');
    if (!retry.ok) expect(retry.code).toBe('transport_closed');
  });
});

// ============================================================================
// 接受应答码（校验链）
// ============================================================================

describe('net/roomStore 接受应答码', () => {
  it.each([
    ['应答码不是 base64url', '不合法的连接码', 'bad_base64'],
    ['应答码不是 JSON', 'bm90IGpzb24', 'bad_json']
  ] as const)('%s 时原样回执错误码', async (_label, code, expected) => {
    const host = newStore();
    const invite = await host.createRoom({ nick: '房主' });

    const result = await host.acceptAnswer(invite.id, code);

    if (!result.ok) expect(result.code).toBe(expected);
    expect(host.lastError?.code).toBe(expected);
  });

  it('未知邀请直接拒绝', async () => {
    const host = newStore();
    await host.createRoom({ nick: '房主' });

    const result = await host.acceptAnswer('inv-不存在', answerCodeFor('任意房间', 'coop'));

    if (!result.ok) expect(result.code).toBe('bad_payload');
  });

  it('非房主不可接受应答', async () => {
    const guest = newStore();

    const result = await guest.acceptAnswer('inv-1', answerCodeFor('room-x', 'coop'));

    if (!result.ok) expect(result.code).toBe('bad_payload');
  });

  it('房间号不符判为 room_mismatch', async () => {
    const host = newStore();
    const invite = await host.createRoom({ nick: '房主' });

    const result = await host.acceptAnswer(invite.id, answerCodeFor('room-别人家', 'coop'));

    if (!result.ok) expect(result.code).toBe('room_mismatch');
  });

  it('房间类型不符判为 mode_mismatch', async () => {
    const host = newStore();
    const invite = await host.createRoom({ nick: '房主', mode: 'coop' });

    const result = await host.acceptAnswer(invite.id, answerCodeFor(host.roomId, 'pvp'));

    if (!result.ok) expect(result.code).toBe('mode_mismatch');
  });

  it('已在册访客判为 duplicate_peer', async () => {
    const host = newStore();
    const invite = await host.createRoom({ nick: '房主' });
    host.members.push(member(PEER_ID));

    const result = await host.acceptAnswer(invite.id, answerCodeFor(host.roomId, 'coop'));

    if (!result.ok) expect(result.code).toBe('duplicate_peer');
  });

  it('满员判为 room_full', async () => {
    const host = newStore();
    const invite = await host.createRoom({ nick: '房主' });
    host.members.push(member('peer-2'), member('peer-3'), member('peer-4'));

    const result = await host.acceptAnswer(invite.id, answerCodeFor(host.roomId, 'coop'));

    if (!result.ok) expect(result.code).toBe('room_full');
  });

  it('信令交换失败时邀请转为失败并回执 transport_closed', async () => {
    const host = newStore();
    const pair = createLoopbackPair();
    host.setTransportFactory({
      createInitiator: () =>
        delegate(pair.initiator, { acceptResponderSignal: () => Promise.reject(new Error('应答码已过期')) }),
      createResponder: () => pair.responder
    });
    const invite = await host.createRoom({ nick: '房主' });

    const result = await host.acceptAnswer(invite.id, answerCodeFor(host.roomId, 'coop'));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('transport_closed');
    expect(invite.state).toBe('failed');
    expect(invite.error).toBe('应答码已过期');
    expect(host.lastError?.code).toBe('transport_closed');
  });
});

// ============================================================================
// 入房握手（可控对端）
// ============================================================================

describe('net/roomStore 入房握手', () => {
  it('房主链路就绪后本机 hello 透出身份与角色快照', async () => {
    const { down } = await createHostWithPeer();

    const hello = lastFrame(down, 'hello');

    expect(hello).toBeDefined();
    expect(hello?.payload.nick).toBe('房主');
    expect(hello?.payload.character?.name).toBe('房主');
  });

  it('访客 hello 通过后入册、回执 hello_ack 并置邀请为已连接', async () => {
    const { host, invite, down, admit } = await createHostWithPeer();
    const connected = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, connected);

    admit();

    expect(host.members).toHaveLength(2);
    expect(host.members[1]).toMatchObject({
      peerId: PEER_ID,
      nick: '手工队友',
      isHost: false,
      isSelf: false,
      connectionState: 'connected'
    });
    expect(host.members[1]?.character?.name).toBe('手工队友');
    expect(invite.state).toBe('connected');
    expect(connected).toHaveBeenCalledWith({ peerId: PEER_ID });

    const ack = lastFrame(down, 'hello_ack');
    expect(ack?.payload.hostPeerId).toBe(host.selfId);
    expect(ack?.payload.members.map(m => m.peerId)).toEqual([host.selfId, PEER_ID]);
    expect(ack?.payload.members[1]?.character?.name).toBe('手工队友');
  });

  it('访客 hello 的昵称缺省不影响入册，重复报文被去重', async () => {
    const { host, down, admit } = await createHostWithPeer();

    admit({ nick: '第一位' }, { seq: 10 });
    const frames = down.length;
    admit({ nick: '重复投递' }, { seq: 10 });

    expect(host.members).toHaveLength(2);
    expect(host.members[1]?.nick).toBe('第一位');
    expect(down).toHaveLength(frames);
  });

  it.each([
    ['类型不符', { mode: 'pvp' } as Partial<NetHelloPayload>, 'mode_mismatch'],
    ['版本不符', { v: NET_PROTOCOL_VERSION + 1 } as Partial<NetHelloPayload>, 'unsupported_version']
  ] as const)('握手校验不过时回执 bye 并断链：%s', async (_label, patch, expected) => {
    const { host, pair, down, admit } = await createHostWithPeer();

    admit(patch);

    const bye = lastFrame(down, 'bye');
    expect(bye?.payload.reason).toBe(expected);
    expect(host.lastError?.code).toBe(expected);
    expect(host.members).toHaveLength(1);
    expect(pair.responder.state).toBe('disconnected');
  });

  it('容量满时对新的 hello 回执 room_full', async () => {
    const { host, down, admit } = await createHostWithPeer();
    host.members.push(member('peer-2'), member('peer-3'), member('peer-4'));

    admit();

    expect(lastFrame(down, 'bye')?.payload.reason).toBe('room_full');
    expect(host.lastError?.code).toBe('room_full');
    expect(host.members).toHaveLength(4);
  });

  it('观战 hello 通过后按观战身份入册，不占选手容量', async () => {
    const { host, admit } = await createHostWithPeer();

    admit({ spectator: true });

    expect(host.members).toHaveLength(2);
    expect(host.members[1]).toMatchObject({ nick: '手工队友', spectator: true });
    expect(host.spectatorCount).toBe(1);
    expect(host.playerCount).toBe(1);
    expect(host.guestMembers).toHaveLength(0);
    expect(host.spectatorMembers).toHaveLength(1);
  });

  it('对战房选手满员后观战 hello 仍放行，ack 成员表带 spectator 位', async () => {
    const { host, down, sendUp, helloPayload, admit } = await createHostWithPeer('pvp');

    admit();
    // 选手席已满（pvp 上限 2），观战身份仍放行（换一个 peerId，避免 duplicate_peer）
    sendUp('hello', helloPayload({ mode: 'pvp', spectator: true }), { from: 'peer-spec' });
    const ack = lastFrame(down, 'hello_ack');

    expect(host.members).toHaveLength(3);
    expect(host.spectatorCount).toBe(1);
    expect(host.playerCount).toBe(2);
    expect(ack?.payload.members[2]?.spectator).toBe(true);
  });

  it('对战房选手满员后普通第三人仍被拒 pvp_room_full', async () => {
    const { host, down, sendUp, helloPayload, admit } = await createHostWithPeer('pvp');

    admit();
    // 换 peerId 避免 duplicate_peer 抢先；被拒后链路断开，故本用例到此为止
    sendUp('hello', helloPayload({ mode: 'pvp' }), { from: 'peer-extra' });

    expect(lastFrame(down, 'bye')?.payload.reason).toBe('pvp_room_full');
    expect(host.members).toHaveLength(2);
  });

  it('观战席位满时对观战 hello 回执 spectator_full', async () => {
    const { host, down, sendUp, helloPayload } = await createHostWithPeer();

    sendUp('hello', helloPayload({ spectator: true }), { from: 'peer-s1' });
    sendUp('hello', helloPayload({ spectator: true }), { from: 'peer-s2' });
    sendUp('hello', helloPayload({ spectator: true }), { from: 'peer-s3' });

    expect(host.spectatorCount).toBe(NET_MAX_SPECTATORS);
    expect(lastFrame(down, 'bye')?.payload.reason).toBe('spectator_full');
    expect(host.members).toHaveLength(1 + NET_MAX_SPECTATORS);
  });

  it('非本房间的报文直接丢弃并提示 room_mismatch', async () => {
    const { host, sendUp, helloPayload } = await createHostWithPeer();

    sendUp('hello', helloPayload(), { room: 'room-别人家' });

    expect(host.lastError?.code).toBe('room_mismatch');
    expect(host.members).toHaveLength(1);
  });

  it('无法解析的帧与字段非法的信封分别给出可解释错误', async () => {
    const { host, pair, sendRaw } = await createHostWithPeer();

    pair.responder.send('ctl', '这不是 JSON');
    expect(host.lastError?.code).toBe('bad_json');

    const broken = {
      ...buildEnvelope({
        room: host.roomId,
        ch: 'ctl',
        from: PEER_ID,
        seq: 1,
        type: 'chat',
        payload: { nick: '队友', text: 'hi' }
      }),
      ch: 'oops'
    } as unknown as NetEnvelope;
    sendRaw(broken);

    expect(host.lastError?.code).toBe('bad_payload');
  });
});

// ============================================================================
// 心跳、超时与裁撤
// ============================================================================

describe('net/roomStore 心跳与掉线', () => {
  it('心跳按间隔下行并回带最近收信时间戳', async () => {
    const { host, down, admit } = await createHostWithPeer();
    admit();

    vi.advanceTimersByTime(NET_HEARTBEAT_INTERVAL_MS);

    const beat = lastFrame(down, 'heartbeat');
    expect(beat?.from).toBe(host.selfId);
    expect(beat?.payload.sentAt).toBe(EPOCH + NET_HEARTBEAT_INTERVAL_MS);
    expect(beat?.payload.echoAt).toBe(EPOCH);
  });

  it('对端心跳的 echoAt 用于估算往返延迟，荒谬值不采信', async () => {
    const { host, sendUp, admit } = await createHostWithPeer();
    admit();

    vi.advanceTimersByTime(250);
    sendUp('heartbeat', { sentAt: EPOCH + 250, echoAt: EPOCH });
    expect(host.members[1]?.latency).toBe(250);

    sendUp('heartbeat', { sentAt: EPOCH + 251, echoAt: EPOCH + 9_999_999 });
    expect(host.members[1]?.latency).toBe(250);
  });

  it('静默超过判定阈值时标记掉线并发出最小信号', async () => {
    const { host, admit } = await createHostWithPeer();
    const left = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, left);
    admit();

    vi.advanceTimersByTime(NET_PEER_TIMEOUT_MS + NET_HEARTBEAT_INTERVAL_MS);

    expect(host.members[1]?.connectionState).toBe('disconnected');
    expect(left).toHaveBeenCalledWith({ peerId: PEER_ID, reason: 'timeout' });
  });

  it('静默超过裁撤阈值时房主清除成员、关闭链路并停止心跳', async () => {
    const { host, pair, down, admit } = await createHostWithPeer();
    admit();

    vi.advanceTimersByTime(NET_PEER_EVICT_MS + NET_HEARTBEAT_INTERVAL_MS);

    expect(host.members).toHaveLength(1);
    expect(pair.responder.state).toBe('disconnected');

    const beats = down.filter(env => env.type === 'heartbeat').length;
    vi.advanceTimersByTime(NET_HEARTBEAT_INTERVAL_MS * 2);
    expect(down.filter(env => env.type === 'heartbeat')).toHaveLength(beats);
  });

  it('链路自行断开时成员状态同步为断开', async () => {
    const { host, pair, admit } = await createHostWithPeer();
    const left = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, left);
    admit();

    pair.responder.close();

    expect(host.members[1]?.connectionState).toBe('disconnected');
    expect(left).toHaveBeenCalledWith({ peerId: PEER_ID, reason: 'disconnected' });
  });
});

// ============================================================================
// 链路恢复与星型拓扑（N3）
// ============================================================================

describe('net/roomStore 链路恢复', () => {
  it('静默判掉线后重新收到该对端报文即恢复在线并补发连接信号', async () => {
    const { host, sendUp, admit } = await createHostWithPeer();
    const connected = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, connected);
    admit();
    connected.mockClear();

    vi.advanceTimersByTime(NET_PEER_TIMEOUT_MS + NET_HEARTBEAT_INTERVAL_MS);
    expect(host.members[1]?.connectionState).toBe('disconnected');

    sendUp('heartbeat', { sentAt: EPOCH + NET_PEER_TIMEOUT_MS, echoAt: null });

    expect(host.members[1]?.connectionState).toBe('connected');
    // 上层运行时靠这一次信号决定「给归队的人补发快照 / 全量网格」
    expect(connected).toHaveBeenCalledTimes(1);
    expect(connected).toHaveBeenCalledWith({ peerId: PEER_ID });
  });

  it('链路抖一下又回来时重新握手，成员状态恢复且成员表连它一起补发', async () => {
    let flap: ((state: NetConnectionState) => void) | null = null;
    const { host, down, admit } = await createHostWithPeer('coop', link => {
      const box = controllable(link);
      flap = box.flap;
      return box.session;
    });
    const connected = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, connected);
    admit();
    connected.mockClear();

    flap?.('disconnected');
    expect(host.members[1]?.connectionState).toBe('disconnected');

    // 链路自己回到 connected：房主重新发起握手，访客回 hello 即完成归队
    flap?.('connected');
    admit({ seq: 99 });

    expect(host.members[1]?.connectionState).toBe('connected');
    expect(connected).toHaveBeenCalledTimes(1);
    // 新人只从 hello_ack 拿成员表（广播时排除它），归队者没有 ack，必须能在广播里收到
    expect(lastFrame(down, 'room_state')).toBeDefined();
  });

  it('同一时刻既恢复链路又恢复流量也只广播一次连接信号', async () => {
    let flap: ((state: NetConnectionState) => void) | null = null;
    const { host, sendUp, admit } = await createHostWithPeer('coop', link => {
      const box = controllable(link);
      flap = box.flap;
      return box.session;
    });
    const connected = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, connected);
    admit();
    connected.mockClear();
    flap?.('disconnected');

    flap?.('connected');
    sendUp('heartbeat', { sentAt: EPOCH, echoAt: null });

    expect(host.members[1]?.connectionState).toBe('connected');
    expect(connected).toHaveBeenCalledTimes(1);
  });

  it('星型拓扑下无链路的队友条目不会被误判掉线', async () => {
    const { host, admit } = await createHostWithPeer();
    const left = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, left);
    admit();
    // 队友之间不直连：这条目只可能由房主的 room_state 带出来，本端压根没有链路
    host.members.push(member('peer-三'));
    left.mockClear();

    vi.advanceTimersByTime(NET_PEER_TIMEOUT_MS + NET_HEARTBEAT_INTERVAL_MS);

    expect(host.members.find(m => m.peerId === 'peer-三')?.connectionState).toBe('connected');
    expect(left).not.toHaveBeenCalledWith({ peerId: 'peer-三', reason: 'timeout' });
    // 有链路的那位仍按静默阈值正常判掉线
    expect(host.members.find(m => m.peerId === PEER_ID)?.connectionState).toBe('disconnected');
  });
});

// ============================================================================
// 成员表连接状态的权威与还原（N3）
// ============================================================================

describe('net/roomStore 成员表连接状态', () => {
  it('无链路的队友条目：成员灯跟着房主下发的状态走', async () => {
    const { guest, sendDown } = await createGuestWithManualHost();

    // 星型拓扑：队友之间不直连，它的在线与否只能照抄房主下发的这一位
    sendDown('room_state', {
      phase: 'dungeon',
      rules: { ...NET_DEFAULT_RULES },
      members: [
        { peerId: 'peer-host-manual', nick: '手工房主', isHost: true, character: null, connectionState: 'disconnected' },
        { peerId: guest.selfId, nick: '队友', isHost: false, character: null, connectionState: 'connected' }
      ]
    });

    expect(guest.members.find(m => m.peerId === 'peer-host-manual')?.connectionState).toBe('disconnected');
    expect(guest.members.find(m => m.peerId === guest.selfId)?.connectionState).toBe('connected');
  });

  it('静默判掉线时把成员表重发一遍，队友侧成员灯才会跟着变', async () => {
    const { host, down, admit } = await createHostWithPeer();
    admit();

    vi.advanceTimersByTime(NET_PEER_TIMEOUT_MS + NET_HEARTBEAT_INTERVAL_MS);

    const states = lastFrame(down, 'room_state')?.payload.members.map(m => [m.peerId, m.connectionState]);
    expect(states).toEqual([
      [host.selfId, 'connected'],
      [PEER_ID, 'disconnected']
    ]);
  });

  it('成员表下行缺少连接状态时按在线处理（不因旧版本一律显示掉线）', async () => {
    const { guest, sendDown } = await createGuestWithManualHost();

    sendDown('room_state', {
      phase: 'lobby',
      rules: { ...NET_DEFAULT_RULES },
      members: [{ peerId: 'peer-old', nick: '老版本队友', isHost: false, character: null }]
    });

    expect(guest.members.find(m => m.peerId === 'peer-old')?.connectionState).toBe('connected');
  });
});

describe('net/roomStore 收到 bye', () => {
  it.each([
    ['双方版本不一致', 'unsupported_version'],
    ['邀请不属于本房间', 'room_mismatch'],
    ['房间类型不匹配', 'mode_mismatch'],
    ['房间人数已满', 'room_full'],
    ['重复入房', 'duplicate_peer']
  ] as const)('%s：复位到未入房并留下中文错误文案', async (_label, reason) => {
    const { guest, sendDown } = await createGuestWithManualHost();
    const left = vi.fn();
    const errored = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, left);
    eventBus.onGroup(GROUP, GameEvents.NET_ERROR, errored);

    sendDown('bye', { reason });

    expect(errored).toHaveBeenCalledTimes(1);
    expect(errored).toHaveBeenCalledWith({ code: reason });
    expect(left).toHaveBeenCalledWith({ peerId: 'peer-host-manual', reason });
    expect(guest.isActive).toBe(false);
    expect(guest.members).toEqual([]);
    // 关键验收项：访客端看得见「为什么被拒」，而不是只看见「对方离开了」
    expect(guest.lastError?.code).toBe(reason);
    expect(guest.lastError?.message).toBe(NET_ERROR_MESSAGES[reason]);
  });

  it('自由文案的离房原因不当作错误，只移除成员', async () => {
    const { guest, sendDown } = await createGuestWithManualHost();

    sendDown('bye', { reason: '房主关闭房间' });

    expect(guest.lastError).toBeNull();
    expect(guest.members.map(m => m.nick)).toEqual(['队友']);
    expect(guest.isActive).toBe(true);
  });
});

// ============================================================================
// 序号去重按通道分桶（N3 弱网）
// ============================================================================

describe('net/roomStore 跨通道序号', () => {
  it('快照抢在日志之前到达时不会把 ctl 日志判成回退帧丢弃', async () => {
    const { host, pair, admit } = await createHostWithPeer();
    const seen: NetMessageKind[] = [];
    host.subscribe(env => {
      seen.push(env.type);
    });
    admit();

    // snap 通道允许乱序：它可能比 ctl 上更早发出的那条日志先落地
    pair.responder.send(
      'snap',
      encodeEnvelope(
        buildEnvelope({
          room: host.roomId,
          ch: 'snap',
          from: PEER_ID,
          seq: 11,
          type: 'combat_snapshot',
          payload: combatSnapshot()
        })
      )
    );
    pair.responder.send(
      'ctl',
      encodeEnvelope(
        buildEnvelope({
          room: host.roomId,
          ch: 'ctl',
          from: PEER_ID,
          seq: 10,
          type: 'combat_log',
          payload: { battleLogId: 'log-1', turn: 1, type: 'damage', message: '造成 10 点伤害', timestamp: EPOCH }
        })
      )
    );

    expect(seen).toEqual(['combat_snapshot', 'combat_log']);
  });

  it('snap 通道里序号更小的旧快照被丢弃（乱序即取最新）', async () => {
    const { host, pair, admit } = await createHostWithPeer();
    const turns: number[] = [];
    host.subscribe(env => {
      if (env.type === 'combat_snapshot') turns.push(env.payload.turnCount);
    });
    admit();

    const pushSnap = (seq: number, turnCount: number): void => {
      pair.responder.send(
        'snap',
        encodeEnvelope(
          buildEnvelope({
            room: host.roomId,
            ch: 'snap',
            from: PEER_ID,
            seq,
            type: 'combat_snapshot',
            payload: { ...combatSnapshot(), turnCount }
          })
        )
      );
    };
    pushSnap(21, 5);
    pushSnap(20, 4);

    expect(turns).toEqual([5]);
  });
});

// ============================================================================
// 会话内通信
// ============================================================================

describe('net/roomStore 会话内通信', () => {
  it('聊天本机回显并广播，空文本与未入房时被忽略', async () => {
    const { host, down, admit } = await createHostWithPeer();
    admit();

    host.sendChat('  集合进洞  ');
    host.sendChat('   ');

    expect(host.chat).toHaveLength(1);
    expect(host.chat[0]).toMatchObject({ self: true, text: '集合进洞' });
    expect(lastFrame(down, 'chat')?.payload).toEqual({ nick: '房主', text: '集合进洞' });

    const idle = newStore();
    idle.sendChat('未入房');
    expect(idle.chat).toEqual([]);
  });

  it('收到对端聊天时入聊天记录并发出最小信号', async () => {
    const { host, sendUp, admit } = await createHostWithPeer();
    const chatSpy = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_CHAT, chatSpy);
    admit();

    sendUp('chat', { nick: '手工队友', text: '我先手' });

    expect(host.chat[0]).toMatchObject({ self: false, nick: '手工队友', text: '我先手' });
    expect(chatSpy).toHaveBeenCalledWith({ peerId: PEER_ID, nick: '手工队友' });
  });

  it('战斗报文只透传给订阅者，不入 Store 状态', async () => {
    const { host, sendUp, admit } = await createHostWithPeer();
    const seen: Array<{ type: NetMessageKind; from: string }> = [];
    const unsubscribe = host.subscribe((env, from) => {
      seen.push({ type: env.type, from });
    });
    admit();

    sendUp('intent', { unitId: `party:${PEER_ID}`, kind: 'attack', targetId: 'enemy-1' });
    sendUp('combat_log', { battleLogId: 'log-1', turn: 1, type: 'damage', message: '造成 10 点伤害', timestamp: EPOCH });

    expect(seen).toEqual([
      { type: 'intent', from: PEER_ID },
      { type: 'combat_log', from: PEER_ID }
    ]);
    expect(host.chat).toEqual([]);

    unsubscribe();
    sendUp('intent', { unitId: `party:${PEER_ID}`, kind: 'skip' });
    expect(seen).toHaveLength(2);
  });

  it('意图被拒时回执落到错误位并发出信号', async () => {
    const { host, sendUp, admit } = await createHostWithPeer();
    const rejected = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_INTENT_REJECTED, rejected);
    admit();

    sendUp('intent_reject', { code: 'not_your_turn', seq: 3 });

    expect(host.lastError?.code).toBe('not_your_turn');
    expect(rejected).toHaveBeenCalledWith({ code: 'not_your_turn' });
  });

  it('房主阶段变更与成员变更都会广播成员表', async () => {
    const { host, down, admit } = await createHostWithPeer();
    admit();

    host.setPhase('dungeon');

    const state = lastFrame(down, 'room_state');
    expect(state?.payload.phase).toBe('dungeon');
    expect(state?.payload.members.map(m => m.peerId)).toEqual([host.selfId, PEER_ID]);
  });

  it('房主下行日志、快照与结算可抵达队友订阅侧', async () => {
    const { host, guest } = await createPairedRoom();
    const seen: NetEnvelope['type'][] = [];
    guest.subscribe(env => {
      seen.push(env.type);
    });

    host.broadcastCombatLog({ battleLogId: 'log-9', turn: 2, type: 'heal', message: '治疗 5 点', timestamp: EPOCH });
    host.broadcastSnapshot(combatSnapshot());
    expect(host.sendSettlement(guest.selfId, { combatId: 'c1', result: 'victory', exp: 10, gold: 5, loot: [] })).toBe(true);
    expect(host.sendSettlement('peer-不存在', { combatId: 'c1', result: 'victory', exp: 0, gold: 0, loot: [] })).toBe(false);

    expect(seen).toEqual(['combat_log', 'combat_snapshot', 'combat_settlement']);
  });
});

// ============================================================================
// 加房（队友侧）
// ============================================================================

describe('net/roomStore 加房', () => {
  it('应答码不可解码时原样回执', async () => {
    const guest = newStore();

    const result = await guest.joinRoom('坏码', '队友');

    if (!result.ok) expect(result.code).toBe('bad_base64');
  });

  it('拿到的是应答码（方向不对）时判为 bad_payload', async () => {
    const guest = newStore();
    const code = encodeConnectCode({
      k: 'answer',
      v: NET_PROTOCOL_VERSION,
      room: 'room-1',
      mode: 'coop',
      nick: '谁',
      peerId: 'peer-1',
      sdp: 'sdp',
      ice: [],
      rules: { ...NET_DEFAULT_RULES }
    });

    const result = await guest.joinRoom(code, '队友');

    if (!result.ok) expect(result.code).toBe('bad_payload');
  });

  it('建链失败时回滚到未入房状态', async () => {
    const guest = newStore();
    const pair = createLoopbackPair();
    guest.setTransportFactory({
      createInitiator: () => pair.initiator,
      createResponder: () =>
        delegate(pair.responder, { createResponderSignal: () => Promise.reject(new Error('浏览器拒绝建链')) })
    });
    const code = encodeConnectCode({
      k: 'offer',
      v: NET_PROTOCOL_VERSION,
      room: 'room-fail',
      mode: 'coop',
      nick: '房主',
      peerId: 'peer-host',
      sdp: 'offer-sdp',
      ice: [],
      rules: { ...NET_DEFAULT_RULES }
    });

    const result = await guest.joinRoom(code, '队友');

    if (!result.ok) expect(result.code).toBe('transport_closed');
    expect(guest.isActive).toBe(false);
    expect(guest.phase).toBe('idle');
    expect(guest.members).toEqual([]);
    expect(guest.lastError?.code).toBe('transport_closed');
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ============================================================================
// 端到端集成：房主 ↔ 队友
// ============================================================================

describe('net/roomStore 房主与队友端到端', () => {
  it('握手完成后双方成员表一致且各自只把对方当访客', async () => {
    const { host, guest, invite } = await createPairedRoom();

    expect(host.roomId).toBe(guest.roomId);
    expect(host.members.map(m => m.nick).sort()).toEqual(['房主', '队友']);
    expect(guest.members.map(m => m.nick).sort()).toEqual(['房主', '队友']);

    const hostSideGuest = host.members.find(m => m.peerId === guest.selfId);
    expect(hostSideGuest).toMatchObject({ isHost: false, connectionState: 'connected' });
    expect(hostSideGuest?.character?.name).toBe('队友');

    const guestSideHost = guest.members.find(m => m.peerId === host.selfId);
    expect(guestSideHost).toMatchObject({ isHost: true, connectionState: 'connected' });

    expect(host.invites[0]?.state).toBe('connected');
    expect(invite.state).toBe('connected');
    expect(guest.localAnswerCode).not.toBe('');
    expect(host.guestMembers.map(m => m.peerId)).toEqual([guest.selfId]);
    expect(guest.memberCount).toBe(2);
    expect(host.isActive).toBe(true);
  });

  it('队友上行意图、房主下行快照，双端各走自己的通路', async () => {
    const { host, guest } = await createPairedRoom();
    const hostSeen: Array<{ type: NetEnvelope['type']; from: string }> = [];
    const guestSeen: NetEnvelope['type'][] = [];
    host.subscribe((env, from) => {
      hostSeen.push({ type: env.type, from });
    });
    guest.subscribe(env => {
      guestSeen.push(env.type);
    });

    expect(guest.sendIntent({ unitId: guest.partyUnitId(guest.selfId), kind: 'attack', targetId: 'enemy-1' })).toBe(true);
    host.broadcastSnapshot(combatSnapshot());

    expect(hostSeen).toEqual([{ type: 'intent', from: guest.selfId }]);
    expect(guestSeen).toEqual(['combat_snapshot']);
  });

  it('没有房主条目时队友无法上报意图', async () => {
    const guest = newStore();

    expect(guest.sendIntent({ unitId: 'party:me', kind: 'skip' })).toBe(false);
  });

  it('聊天双向互通且各自回显', async () => {
    const { host, guest } = await createPairedRoom();

    host.sendChat('集合');
    guest.sendChat('来了');

    expect(host.chat.map(item => item.text)).toEqual(['集合', '来了']);
    expect(host.chat[0]?.self).toBe(true);
    expect(host.chat[1]?.self).toBe(false);
    expect(guest.chat.map(item => item.text)).toEqual(['集合', '来了']);
    expect(guest.chat[0]?.self).toBe(false);
  });

  it('房主阶段变更同步到队友并带齐成员表', async () => {
    const { host, guest } = await createPairedRoom();

    host.setPhase('lobby');

    expect(guest.phase).toBe('lobby');
    expect(guest.members.map(m => m.nick).sort()).toEqual(['房主', '队友']);
    expect(guest.members.find(m => m.isSelf)?.isHost).toBe(false);
  });

  it('新队友入房时老队友收到成员表广播', async () => {
    const factory = createLoopbackSessionFactory();
    const host = newStore();
    host.setTransportFactory(factory);
    host.setSelfCharacter(character('房主'));
    const firstInvite = await host.createRoom({ nick: '房主' });

    const guest1 = newStore();
    guest1.setTransportFactory(factory);
    guest1.setSelfCharacter(character('队友一'));
    const answer1 = await guest1.joinRoom(firstInvite.code, '队友一');
    if (!answer1.ok) throw new Error(answer1.message);
    await host.acceptAnswer(firstInvite.id, answer1.data);

    const secondInvite = await host.createInvite();
    if (!secondInvite.ok) throw new Error(secondInvite.message);
    const guest2 = newStore();
    guest2.setTransportFactory(factory);
    guest2.setSelfCharacter(character('队友二'));
    const answer2 = await guest2.joinRoom(secondInvite.data.code, '队友二');
    if (!answer2.ok) throw new Error(answer2.message);
    await host.acceptAnswer(secondInvite.data.id, answer2.data);

    expect(host.members).toHaveLength(3);
    expect(guest2.members).toHaveLength(3);
    expect(guest1.members.map(m => m.nick).sort()).toEqual(['房主', '队友一', '队友二']);
    expect(guest1.members.find(m => m.nick === '队友二')?.character?.name).toBe('队友二');
  });

  it('队友主动离房时房主移除成员并收到 bye', async () => {
    const { host, guest } = await createPairedRoom();
    const left = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, left);

    guest.leaveRoom('玩家退出');

    expect(host.members.map(m => m.nick)).toEqual(['房主']);
    expect(left).toHaveBeenCalledWith({ peerId: guest.selfId, reason: '玩家退出' });
    expect(guest.isActive).toBe(false);
    expect(guest.phase).toBe('idle');
    expect(guest.chat).toEqual([]);
  });

  it('房主离房时广播 bye 并彻底复位本机房间状态', async () => {
    const { host, guest } = await createPairedRoom();
    const left = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, left);

    host.leaveRoom('房主关闭房间');

    expect(host.members).toEqual([]);
    expect(host.roomId).toBe('');
    expect(host.role).toBeNull();
    expect(host.lastError).toBeNull();
    // 房主侧心跳已停，只剩队友那一侧的心跳定时器
    expect(vi.getTimerCount()).toBe(1);
    expect(left).toHaveBeenCalledWith({ peerId: host.selfId, reason: '房主关闭房间' });
    expect(guest.members.map(m => m.nick)).toEqual(['队友']);
  });

  it('销毁时停表、关链路并清空事件分组', async () => {
    const { host, guest } = await createPairedRoom();

    host.dispose();
    host.dispose();

    expect(host.isActive).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    guest.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ============================================================================
// 内部：应答码构造（校验链用例共用）
// ============================================================================

/** 构造一份可被房主解码的应答码 */
function answerCodeFor(room: string, mode: NetRoomMode): string {
  return encodeConnectCode({
    k: 'answer',
    v: NET_PROTOCOL_VERSION,
    room,
    mode,
    nick: '手工队友',
    peerId: PEER_ID,
    sdp: 'answer-sdp',
    ice: [],
    rules: { ...NET_DEFAULT_RULES }
  });
}

/** 解码连接码（失败即抛，用于断言前置条件） */
function decodeConnectCodeOrThrow(code: string) {
  const parsed = decodeConnectCode(code);
  if (!parsed.ok) throw new Error(`连接码无法解码：${parsed.message}`);
  return parsed.data;
}

/** 回合快照样本 */
function combatSnapshot(): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount: 1,
    turnOwner: 'player',
    initiativeOrder: ['player', `party:${PEER_ID}`],
    self: { id: 'player', name: '房主', hp: 90, maxHp: 100, mana: 30, maxMana: 50, alive: true },
    party: [{ id: `party:${PEER_ID}`, name: '队友', hp: 60, maxHp: 60, mana: 20, maxMana: 20, alive: true }],
    enemies: [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 0, maxHp: 20, alive: false }],
    result: null
  };
}
