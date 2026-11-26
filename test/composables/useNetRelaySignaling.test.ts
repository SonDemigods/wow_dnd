/**
 * @fileoverview 自动信令编排（composables/useNetRelaySignaling.ts）单元测试
 *
 * 覆盖范围：
 * 1. 校验与持久化：地址 / 会议号非法各自的中文提示、合法后归一化并落盘、载入本地配置
 * 2. 房主侧：未建房、无待应答邀请、投码成功、应答到达后接回既有 `acceptAnswer`（真回环链路端到端）、
 *    非本邀请的应答被忽略、接受失败的文案
 * 3. 队友侧：缺昵称、已在房内、取码加入并回投应答码
 * 4. 对端失败原因（`relay-error`）透传成中文提示
 * 5. 中继连不上：超时后明确失败并断开，不挂在自动重连上
 * 6. 生命周期：`stop()` 收口、进行中重复点击被 `busy` 吃掉
 *
 * 零网络红线：中继客户端由注入的替身提供；房间侧则用真实 Store + 内存回环链路，
 * 用来证明「自动信令只是搬运连接码」，握手本身仍走既有协议。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useNetRelaySignaling, type NetRelaySignalingHandle } from '@/composables/useNetRelaySignaling';
import {
  createLoopbackSessionFactory,
  useNetRoomStore,
  type NetCharacterSnapshot,
  type NetRelayClient,
  type NetRelayDraft,
  type NetRelayEnvelope,
  type NetRelayState
} from '@/modules/net';

const STORAGE_KEY = 'wow_dnd_net_relay';
const BASE = 'http://127.0.0.1:5360';
const ROOM = 'AB2CDE';

const SNAPSHOT: NetCharacterSnapshot = {
  name: '铁匠',
  level: 7,
  className: '战士',
  raceName: '人类',
  stats: { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 9 },
  attributes: {
    maxHp: 100,
    maxMana: 30,
    physicalAttack: 22,
    physicalDefense: 15,
    magicAttack: 4,
    magicDefense: 6,
    critChance: 5,
    dodgeChance: 8
  },
  skillIds: ['skill-smite']
};

/** 一帧报文的公共底（测试只覆盖关心的字段） */
const ENVELOPE_BASE: Omit<NetRelayEnvelope, 'kind'> = {
  room: ROOM,
  forId: '',
  code: '',
  nick: '',
  message: '',
  at: 0,
  replayed: false
};

/** 中继客户端替身：记录发送，收帧与开流由测试主动喂 */
interface FakeRelay {
  client: NetRelayClient;
  published: NetRelayDraft[];
  /** 喂一帧给上层 */
  feed: (envelope: Partial<NetRelayEnvelope> & { kind: NetRelayEnvelope['kind'] }) => void;
  /** 主动把状态推到 open */
  open: () => void;
  closeCount: () => number;
}

/**
 * 装一套「替身工厂」
 *
 * @param autoOpen 是否在接入时立刻回执 `open`（关掉它即可测中继连不上的分支）
 */
function harness(autoOpen = true) {
  const relays: FakeRelay[] = [];
  const factory = (options: {
    baseUrl: string;
    room: string;
    onEnvelope: (envelope: NetRelayEnvelope) => void;
    onState?: (state: NetRelayState, detail: string) => void;
  }): NetRelayClient => {
    const published: NetRelayDraft[] = [];
    let closes = 0;
    const relay: FakeRelay = {
      published,
      feed: envelope => options.onEnvelope({ ...ENVELOPE_BASE, ...envelope }),
      open: () => options.onState?.('open', ''),
      closeCount: () => closes,
      client: {
        room: options.room,
        peer: 'peer-令牌',
        get state(): NetRelayState {
          return 'open';
        },
        async publish(draft: NetRelayDraft) {
          published.push(draft);
          return { ok: true };
        },
        close() {
          closes += 1;
        }
      }
    };
    relays.push(relay);
    if (autoOpen) relay.open();
    return relay.client;
  };
  return { relays, factory };
}

/** 在一块独立 pinia 上取房间 Store（房主与队友各持一份成员表；链路要成对必须共用同一份工厂） */
function newRoom(factory: ReturnType<typeof createLoopbackSessionFactory>) {
  setActivePinia(createPinia());
  const store = useNetRoomStore();
  store.setTransportFactory(factory);
  store.setSelfCharacter(SNAPSHOT);
  return store;
}

/** 单方房间（自带一份回环工厂，用于不需要两端配对的用例） */
function newSoloRoom() {
  return newRoom(createLoopbackSessionFactory());
}

/** 把句柄填成可用的中继配置 */
function fill(handle: NetRelaySignalingHandle): void {
  handle.form.baseUrl = BASE;
  handle.form.room = ROOM;
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

afterEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

describe('useNetRelaySignaling 校验与持久化', () => {
  it('地址非法时给中文提示且不落盘', () => {
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    handle.form.baseUrl = 'relay.example.org';
    handle.form.room = ROOM;

    expect(handle.save()).toBe('中继地址需以 http:// 或 https:// 开头');
    expect(handle.hint.value).toBe('中继地址需以 http:// 或 https:// 开头');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(handle.ready.value).toBe(false);
  });

  it('会议号非法时给中文提示', () => {
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);
    handle.form.room = 'AB';

    expect(handle.save()).toBe('会议号不合法：请用 4-12 位字母、数字或连字符');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('合法配置归一化后落盘，并可被重新载入', () => {
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    handle.form.baseUrl = ' http://127.0.0.1:5360/ ';
    handle.form.room = ' ab2-cde ';

    expect(handle.save()).toBeNull();
    expect(handle.form.baseUrl).toBe(BASE);
    expect(handle.form.room).toBe('AB2-CDE');
    expect(handle.ready.value).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ baseUrl: BASE, room: 'AB2-CDE' });

    const reloaded = useNetRelaySignaling({ clientFactory: factory });
    reloaded.restore();
    expect(reloaded.form.baseUrl).toBe(BASE);
    expect(reloaded.form.room).toBe('AB2-CDE');
  });

  it('本地存储损坏时按未配置处理', () => {
    localStorage.setItem(STORAGE_KEY, '不是 JSON');
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });

    handle.restore();

    expect(handle.form).toEqual({ baseUrl: '', room: '' });
  });
});

describe('useNetRelaySignaling 房主侧', () => {
  it('未建房时拒绝投码', async () => {
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);

    await handle.hostPendingInvite();

    expect(handle.hint.value).toBe('只有房主能用信令送达邀请，请先创建房间');
  });

  it('没有待应答邀请时拒绝投码', async () => {
    const room = newSoloRoom();
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    room.$patch({ invites: [] });
    fill(handle);

    await handle.hostPendingInvite();

    expect(handle.hint.value).toBe('没有待应答的邀请码，请先点「新建邀请码」');
  });

  it('把待应答邀请投进会议号，队友的应答码回来后用既有握手完成入房', async () => {
    const links = createLoopbackSessionFactory();
    const room = newRoom(links);
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    const invite = room.invites[0];
    // 另起一个队友 Store，用真回环链路把「应答码」算出来：证明中继搬运的就是那两条码
    const guest = newRoom(links);
    const joined = await guest.joinRoom(invite.code, '队友');
    expect(joined.ok).toBe(true);
    fill(handle);

    await handle.hostPendingInvite();

    expect(relays).toHaveLength(1);
    expect(relays[0].published).toEqual([{ kind: 'offer', forId: invite.id, code: invite.code, nick: '房主' }]);
    expect(handle.hint.value).toContain('等队友点「用信令加入」');
    expect(handle.state.value).toBe('open');

    relays[0].feed({ kind: 'answer', forId: invite.id, code: guest.localAnswerCode, nick: '队友' });
    await flushPromises();

    expect(room.members).toHaveLength(2);
    expect(room.members[1]?.nick).toBe('队友');
    expect(handle.hint.value).toBe('队友已接入');
    // 配对完成后自动断开中继，不留长连接
    expect(relays[0].closeCount()).toBe(1);
    expect(handle.state.value).toBe('idle');
  });

  it('不是本邀请的应答被忽略，不会误接受', async () => {
    const room = newSoloRoom();
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    fill(handle);
    await handle.hostPendingInvite();

    relays[0].feed({ kind: 'answer', forId: 'inv-别人的', code: 'CODE' });
    await flushPromises();

    expect(room.members).toHaveLength(1);
    expect(handle.hint.value).toContain('等队友点「用信令加入」');
  });

  it('应答码非法时把接受失败的中文原因留在提示里', async () => {
    const room = newSoloRoom();
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    const invite = room.invites[0];
    fill(handle);
    await handle.hostPendingInvite();

    relays[0].feed({ kind: 'answer', forId: invite.id, code: '这不是连接码' });
    await flushPromises();

    expect(handle.hint.value).toContain('接受应答失败');
    expect(room.members).toHaveLength(1);
  });

  it('队友转来的失败原因原样播报', async () => {
    const room = newSoloRoom();
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    fill(handle);
    await handle.hostPendingInvite();

    relays[0].feed({ kind: 'relay-error', message: '双方版本不一致' });

    expect(handle.hint.value).toBe('对方中继报错：双方版本不一致');
  });
});

describe('useNetRelaySignaling 队友侧', () => {
  it('缺昵称时不接入', async () => {
    newSoloRoom();
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);

    await handle.joinFromRelay('   ');

    expect(handle.hint.value).toBe('请先填昵称');
  });

  it('已在房内时不重复加入', async () => {
    const room = newSoloRoom();
    const { factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    fill(handle);

    await handle.joinFromRelay('队友');

    expect(handle.hint.value).toBe('已在房间里，无需再用信令加入');
  });

  it('取房主的码加入并把本机应答码投回同一个会议号', async () => {
    // 房主只负责产出连接码，本用例不装房主侧的自动信令
    const links = createLoopbackSessionFactory();
    const host = newRoom(links);
    await host.createRoom({ nick: '房主' });
    const offer = host.invites[0].code;

    const guest = newRoom(links);
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);

    await handle.joinFromRelay('队友');

    expect(handle.hint.value).toBe('已接入，等房主出码…');
    expect(relays).toHaveLength(1);

    relays[0].feed({ kind: 'offer', forId: 'inv-1', code: offer, nick: '房主' });
    await flushPromises();

    expect(guest.phase).toBe('joining');
    expect(guest.localAnswerCode.length).toBeGreaterThan(0);
    expect(relays[0].published).toEqual([{ kind: 'answer', forId: 'inv-1', code: guest.localAnswerCode, nick: '队友' }]);
    expect(handle.hint.value).toBe('应答码已回投，等房主接受');
  });

  it('连接码坏了就把加入失败的中文原因留在提示里', async () => {
    newSoloRoom();
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);
    await handle.joinFromRelay('队友');

    relays[0].feed({ kind: 'offer', code: '不是连接码' });
    await flushPromises();

    expect(handle.hint.value).toContain('加入失败');
    expect(relays[0].published).toEqual([]);
  });

  it('房主转来的失败原因原样播报', async () => {
    newSoloRoom();
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);
    await handle.joinFromRelay('队友');

    relays[0].feed({ kind: 'relay-error', message: '房间人数已满' });

    expect(handle.hint.value).toBe('房主中继报错：房间人数已满');
  });
});

describe('useNetRelaySignaling 生命周期', () => {
  it('中继连不上时超时明确失败并断开，不挂在自动重连上', async () => {
    vi.useFakeTimers();
    const room = newSoloRoom();
    const { relays, factory } = harness(false);
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    fill(handle);

    const running = handle.hostPendingInvite();
    await vi.advanceTimersByTimeAsync(5000);
    await running;
    vi.useRealTimers();

    expect(handle.hint.value).toContain('连不上中继');
    expect(relays[0].published).toEqual([]);
    expect(relays[0].closeCount()).toBe(1);
    expect(handle.state.value).toBe('idle');
  });

  it('stop 之后状态收口，重复 stop 幂等', () => {
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    fill(handle);
    handle.save();

    handle.stop();
    handle.stop();

    expect(handle.state.value).toBe('idle');
    expect(handle.hint.value).toBe('');
    expect(relays).toHaveLength(0);
  });

  it('进行中重复点击被吃掉，不会投出两份码', async () => {
    const room = newSoloRoom();
    const { relays, factory } = harness();
    const handle = useNetRelaySignaling({ clientFactory: factory });
    await room.createRoom({ nick: '房主' });
    fill(handle);

    const first = handle.hostPendingInvite();
    const second = handle.hostPendingInvite();
    await Promise.all([first, second]);

    expect(relays).toHaveLength(1);
    expect(relays[0].published).toHaveLength(1);
  });
});
