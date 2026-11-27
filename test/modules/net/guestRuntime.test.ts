/**
 * @fileoverview 队友侧联机运行时（net/guestRuntime.ts）单元测试
 *
 * 覆盖范围：
 * 1. 下行快照：首帧自动 `begin` 并绑定本端单位 ID，后续快照不清日志
 * 2. 下行日志：写入只读镜像并按 battleLogId 去重；快照不吞已到达的日志
 * 3. 快照乱序（N3）：`snap` 通道旧帧晚到时镜像仍停在最新一帧
 * 3. 下行结算：经验 / 金币 / 战利品落本机，`persistCharacter` 为 false 时按「未到账」口径处理；
 *    非房主下发的结算一律不采信
 * 4. 上行意图：只在轮到自己时发，四种动作的载荷口径
 * 5. 运行时单例与销毁：`getActiveGuestRuntime` 的写入 / 清空、销毁后不再收发
 *
 * Mock 策略：角色面板与背包替身（避免触达 IndexedDB），房间与镜像走真实 Store，
 * 网络走内存回环、时间走假定时器。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createNetGuestRuntime, getActiveGuestRuntime } from '@/modules/net/guestRuntime';
import { useNetRoomStore } from '@/modules/net/roomStore';
import { useNetMirrorStore } from '@/modules/net/mirrorStore';
import { createLoopbackPair, type NetLoopbackPair, type NetSessionFactory } from '@/modules/net/transport';
import { buildEnvelope, decodeConnectCode, encodeConnectCode, encodeEnvelope, parseEnvelope } from '@/modules/net/protocol';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  NET_DEFAULT_RULES,
  NET_PROTOCOL_VERSION,
  type NetCombatSnapshot,
  type NetEnvelope,
  type NetMessageKind,
  type NetMessagePayloadMap
} from '@/modules/net/types';

// ============================================================================
// 角色面板与背包替身
// ============================================================================

const characterView = {
  gainExp: vi.fn(() => Promise.resolve(true)),
  gainGold: vi.fn(() => Promise.resolve(true)),
  persistCharacter: vi.fn(() => Promise.resolve(true))
};

const inventoryView = { addItem: vi.fn() };

vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));
vi.mock('@/modules/inventory', () => ({ useInventoryStore: () => inventoryView }));

// ============================================================================
// 夹具
// ============================================================================

const EPOCH = 1_700_000_000_000;
const HOST_ID = 'peer-host-1';
const ROOM_ID = 'room-guest-test';

/** 构造队友视角的回合快照 */
function snapshot(overrides: Partial<NetCombatSnapshot> = {}): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount: 2,
    turnOwner: 'player',
    initiativeOrder: ['player'],
    self: { id: 'player', name: '房主', hp: 90, maxHp: 100, mana: 30, maxMana: 50, alive: true },
    party: [],
    enemies: [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 20, maxHp: 20, alive: true }],
    result: null,
    ...overrides
  };
}

/**
 * 队友夹具：真实 roomStore + mirrorStore，「房主」由测试直接持有回环端点扮演
 *
 * 完成加房与 hello_ack 后，成员表里有一个 `isHost` 的房主条目，
 * 测试可直接向队友下行战斗报文并读取队友上行的意图帧。
 */
async function createGuestHarness() {
  const pair = createLoopbackPair();
  const factory: NetSessionFactory = {
    createInitiator: () => pair.initiator,
    createResponder: () => pair.responder
  };
  setActivePinia(createPinia());
  const room = useNetRoomStore();
  const mirror = useNetMirrorStore();
  room.setTransportFactory(factory);

  const offer = encodeConnectCode({
    k: 'offer',
    v: NET_PROTOCOL_VERSION,
    room: ROOM_ID,
    mode: 'coop',
    nick: '房主',
    peerId: HOST_ID,
    sdp: 'sdp-host-initiator',
    ice: [],
    rules: { ...NET_DEFAULT_RULES }
  });
  const joined = await room.joinRoom(offer, '队友');
  if (!joined.ok) throw new Error(`加房失败：${joined.message}`);

  // 手工扮演发起方走完剩余握手，使双方链路都可收发
  await pair.initiator.createInitiatorSignal();
  const answer = decodeConnectCode(joined.data);
  if (!answer.ok) throw new Error('应答码无法解码');
  await pair.initiator.acceptResponderSignal({ sdp: answer.data.sdp, ice: [] });

  /** 队友上行帧（已解析） */
  const up: NetEnvelope[] = [];
  pair.initiator.onMessage((_channel, text) => {
    const parsed = parseEnvelope(text);
    if (parsed.ok) up.push(parsed.data);
  });

  let seq = 0;
  const sendDown = <K extends NetMessageKind>(
    type: K,
    payload: NetMessagePayloadMap[K],
    from: string = HOST_ID
  ): void => {
    seq += 1;
    pair.initiator.send(
      'ctl',
      encodeEnvelope(buildEnvelope({ room: ROOM_ID, ch: 'ctl', from, seq, type, payload }))
    );
  };

  // 房主回执 hello_ack：队友据此登记房主并拿到成员表
  sendDown('hello_ack', {
    v: NET_PROTOCOL_VERSION,
    mode: 'coop',
    peerId: HOST_ID,
    nick: '房主',
    hostPeerId: HOST_ID,
    rules: { ...NET_DEFAULT_RULES },
    members: [
      { peerId: HOST_ID, nick: '房主', isHost: true, character: null },
      { peerId: room.selfId, nick: '队友', isHost: false, character: null }
    ]
  });

  const framesOf = <K extends NetMessageKind>(type: K): Array<Extract<NetEnvelope, { type: K }>> =>
    up.filter((env): env is Extract<NetEnvelope, { type: K }> => env.type === type);

  return { room, mirror, sendDown, framesOf, pair };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EPOCH);
  characterView.gainExp.mockReset().mockResolvedValue(true);
  characterView.gainGold.mockReset().mockResolvedValue(true);
  characterView.persistCharacter.mockReset().mockResolvedValue(true);
  inventoryView.addItem.mockReset();
});

afterEach(() => {
  getActiveGuestRuntime()?.dispose();
  eventBus.clearGroup('net-guest-test');
  vi.useRealTimers();
});

// ============================================================================
// 下行镜像
// ============================================================================

describe('net/guestRuntime 下行镜像', () => {
  it('快照首帧自动开战并绑定本端单位 ID', async () => {
    const { room, mirror, sendDown } = await createGuestHarness();
    const runtime = createNetGuestRuntime();
    const applied = vi.fn();
    eventBus.onGroup('net-guest-test', GameEvents.NET_COMBAT_SNAPSHOT, applied);

    sendDown('combat_snapshot', snapshot({ party: [{ id: `party:${room.selfId}`, name: '队友', hp: 60, maxHp: 60, mana: 20, maxMana: 20, alive: true }] }));

    expect(mirror.active).toBe(true);
    expect(mirror.myUnitId).toBe(`party:${room.selfId}`);
    expect(mirror.snapshot?.turnCount).toBe(2);
    expect(mirror.members.map(m => m.id)).toEqual(['player', `party:${room.selfId}`]);
    expect(applied).toHaveBeenCalledWith({ turnCount: 2 });
    expect(runtime).toBeDefined();
  });

  it('日志按 battleLogId 去重；快照不吞已到达的日志，后续快照只覆盖状态', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    createNetGuestRuntime();
    const first = { battleLogId: 'log-1', turn: 1, type: 'damage' as const, message: '造成 10 点伤害', timestamp: EPOCH };

    sendDown('combat_log', first);
    sendDown('combat_log', first);
    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1']);

    // 快照与日志走两条通道，迟入补发的尾巴完全可能比快照先落地；
    // 此时快照只负责覆盖战局，不能把刚补到的日志清空（N3：迟入者追平画面）
    sendDown('combat_snapshot', snapshot({ turnCount: 3 }));
    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1']);
    expect(mirror.active).toBe(true);

    sendDown('combat_log', { battleLogId: 'log-2', turn: 3, type: 'heal', message: '治疗 5 点', timestamp: EPOCH });
    sendDown('combat_snapshot', snapshot({ turnCount: 4 }));

    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1', 'log-2']);
    expect(mirror.snapshot?.turnCount).toBe(4);
  });

  it('未收到快照时镜像保持空态', async () => {
    const { mirror } = await createGuestHarness();
    createNetGuestRuntime();

    expect(mirror.active).toBe(false);
    expect(mirror.hasContent).toBe(false);
  });
});

// ============================================================================
// 快照乱序（N3 弱网）
// ============================================================================

describe('net/guestRuntime 快照乱序', () => {
  /** 以 `snap` 通道下行一帧快照（该通道允许乱序 / 缺失，序号由用例控制） */
  function sendSnap(pair: NetLoopbackPair, seq: number, turnCount: number): void {
    pair.initiator.send(
      'snap',
      encodeEnvelope(
        buildEnvelope({
          room: ROOM_ID,
          ch: 'snap',
          from: HOST_ID,
          seq,
          type: 'combat_snapshot',
          payload: snapshot({ turnCount })
        })
      )
    );
  }

  it('旧快照晚到时不覆盖新快照（乱序即取最新）', async () => {
    const { mirror, pair } = await createGuestHarness();
    createNetGuestRuntime();

    sendSnap(pair, 51, 6);
    expect(mirror.snapshot?.turnCount).toBe(6);

    // 序号更小 = 更早发出 = 更旧的战局，晚到也只能被丢弃
    sendSnap(pair, 50, 5);
    expect(mirror.snapshot?.turnCount).toBe(6);

    sendSnap(pair, 52, 7);
    expect(mirror.snapshot?.turnCount).toBe(7);
  });
});

// ============================================================================
// 下行结算
// ============================================================================

describe('net/guestRuntime 下行结算', () => {
  /** 等待结算的异步落库链路跑完 */
  async function untilApplied(expectPersisted: boolean): Promise<void> {
    await vi.waitFor(() => {
      expect(getActiveGuestRuntime()).not.toBeNull();
      expect(characterView.persistCharacter).toHaveBeenCalled();
    });
    const mirror = useNetMirrorStore();
    expect(mirror.settlementPersisted).toBe(expectPersisted);
  }

  it('经验金币与战利品落本机并标记已到账', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    createNetGuestRuntime();
    const settled = vi.fn();
    eventBus.onGroup('net-guest-test', GameEvents.NET_SETTLEMENT_APPLIED, settled);

    sendDown('combat_settlement', {
      combatId: 'combat-1',
      result: 'victory',
      exp: 10,
      gold: 5,
      loot: [
        { itemId: 'item-1', itemName: '狼牙', count: 2 },
        { itemId: 'item-2', itemName: '空掉落', count: 0 }
      ]
    });
    await untilApplied(true);

    expect(characterView.gainExp).toHaveBeenCalledWith(10);
    expect(characterView.gainGold).toHaveBeenCalledWith(5);
    expect(inventoryView.addItem).toHaveBeenCalledTimes(1);
    expect(inventoryView.addItem).toHaveBeenCalledWith('item-1', 2);
    expect(mirror.settlement?.exp).toBe(10);
    expect(mirror.active).toBe(false);
    expect(settled).toHaveBeenCalledWith({ result: 'victory', persisted: true });
  });

  it('零收益不写经验金币', async () => {
    const { sendDown } = await createGuestHarness();
    createNetGuestRuntime();

    sendDown('combat_settlement', { combatId: 'combat-2', result: 'defeat', exp: 0, gold: 0, loot: [] });
    await untilApplied(true);

    expect(characterView.gainExp).not.toHaveBeenCalled();
    expect(characterView.gainGold).not.toHaveBeenCalled();
  });

  it('落库失败时不得宣称到账', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    createNetGuestRuntime();
    characterView.persistCharacter.mockResolvedValue(false);
    const settled = vi.fn();
    eventBus.onGroup('net-guest-test', GameEvents.NET_SETTLEMENT_APPLIED, settled);

    sendDown('combat_settlement', { combatId: 'combat-3', result: 'victory', exp: 10, gold: 0, loot: [] });
    await untilApplied(false);

    expect(mirror.settlement?.exp).toBe(10);
    expect(mirror.settlementPersisted).toBe(false);
    expect(settled).toHaveBeenCalledWith({ result: 'victory', persisted: false });
  });

  it('经验写入失败同样按未到账处理', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    createNetGuestRuntime();
    characterView.gainExp.mockResolvedValue(false);

    sendDown('combat_settlement', { combatId: 'combat-4', result: 'victory', exp: 10, gold: 5, loot: [] });
    await untilApplied(false);

    expect(mirror.settlementPersisted).toBe(false);
  });

  it('非房主下发的结算一律不采信', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    createNetGuestRuntime();

    sendDown('combat_settlement', { combatId: 'combat-5', result: 'victory', exp: 99, gold: 99, loot: [] }, 'peer-别人');
    await vi.advanceTimersByTimeAsync(5);

    expect(mirror.settlement).toBeNull();
    expect(characterView.gainExp).not.toHaveBeenCalled();
    expect(characterView.persistCharacter).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 上行意图
// ============================================================================

describe('net/guestRuntime 上行意图', () => {
  it('未轮到自己时四种动作一律不发意图', async () => {
    const { room, sendDown, framesOf } = await createGuestHarness();
    const runtime = createNetGuestRuntime();
    sendDown('combat_snapshot', snapshot({ turnOwner: 'player', party: [{ id: `party:${room.selfId}`, name: '队友', hp: 60, maxHp: 60, mana: 20, maxMana: 20, alive: true }] }));
    const beats = framesOf('intent').length;

    expect(runtime.attack('enemy-1')).toBe(false);
    expect(runtime.castSkill('skill-1', 'enemy-1')).toBe(false);
    expect(runtime.defend()).toBe(false);
    expect(runtime.skip()).toBe(false);

    expect(framesOf('intent')).toHaveLength(beats);
  });

  it('轮到自己时按动作口径上行，unitId 固定为本端单位', async () => {
    const { room, sendDown, framesOf } = await createGuestHarness();
    const runtime = createNetGuestRuntime();
    const myUnit = `party:${room.selfId}`;
    sendDown('combat_snapshot', snapshot({ turnOwner: myUnit, party: [{ id: myUnit, name: '队友', hp: 60, maxHp: 60, mana: 20, maxMana: 20, alive: true }] }));

    expect(runtime.attack('enemy-1')).toBe(true);
    expect(runtime.castSkill('skill-fireball', 'enemy-1')).toBe(true);
    expect(runtime.defend()).toBe(true);
    expect(runtime.skip()).toBe(true);

    expect(framesOf('intent').map(env => env.payload)).toEqual([
      { unitId: myUnit, kind: 'attack', targetId: 'enemy-1' },
      { unitId: myUnit, kind: 'skill', skillId: 'skill-fireball', targetId: 'enemy-1' },
      { unitId: myUnit, kind: 'defend' },
      { unitId: myUnit, kind: 'skip' }
    ]);
  });
});

// ============================================================================
// 单例与销毁
// ============================================================================

describe('net/guestRuntime 单例与销毁', () => {
  it('运行时写入单例，销毁后清空并复位镜像', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    const runtime = createNetGuestRuntime();

    expect(getActiveGuestRuntime()).toBe(runtime);
    sendDown('combat_snapshot', snapshot());
    expect(mirror.active).toBe(true);

    runtime.dispose();
    runtime.dispose();

    expect(getActiveGuestRuntime()).toBeNull();
    expect(mirror.active).toBe(false);
    expect(mirror.snapshot).toBeNull();
  });

  it('销毁后不再收下行、也不发上行', async () => {
    const { room, mirror, sendDown, framesOf } = await createGuestHarness();
    const runtime = createNetGuestRuntime();
    const myUnit = `party:${room.selfId}`;
    sendDown('combat_snapshot', snapshot({ turnOwner: myUnit }));
    runtime.dispose();
    const beats = framesOf('intent').length;

    sendDown('combat_log', { battleLogId: 'log-late', turn: 9, type: 'damage', message: '迟到的日志', timestamp: EPOCH });

    expect(mirror.logs).toEqual([]);
    expect(runtime.defend()).toBe(false);
    expect(framesOf('intent')).toHaveLength(beats);
  });

  it('新运行时会顶掉旧的，旧实例销毁不动新实例', async () => {
    const { mirror, sendDown } = await createGuestHarness();
    const first = createNetGuestRuntime();
    const second = createNetGuestRuntime();

    expect(getActiveGuestRuntime()).toBe(second);
    first.dispose();

    expect(getActiveGuestRuntime()).toBe(second);
    sendDown('combat_snapshot', snapshot());
    expect(mirror.active).toBe(true);

    second.dispose();
    expect(getActiveGuestRuntime()).toBeNull();
  });
});

// ============================================================================
// 投降与回合倒计时（N6）
// ============================================================================

describe('net/guestRuntime 投降（N6）', () => {
  /** 对局中客侧化身单位 ID（beginDuel 写入 mirror.myUnitId，投降即以此为单位） */
  const AVATAR = 'net-avatar:guest';

  it('对局中任意时刻可发投降（不受回合门禁限制），上行 surrender 意图', async () => {
    const { sendDown, framesOf } = await createGuestHarness();
    const runtime = createNetGuestRuntime();
    // 刻意停在房主回合：投降不该等自己的回合
    sendDown('combat_snapshot', snapshot({ turnOwner: 'player' }));
    sendDown('duel_start', {
      combatId: 'c-duel-1',
      myUnitId: AVATAR,
      opponentName: '房主',
      opponentLevel: 20,
      consumablesDisabled: true,
      skillIds: []
    });

    expect(runtime.surrender()).toBe(true);

    const last = framesOf('intent').at(-1);
    expect(last?.payload).toEqual({ unitId: AVATAR, kind: 'surrender' });
  });

  it('非对局态与已分胜负后投降一律不成立', async () => {
    const { sendDown } = await createGuestHarness();
    const runtime = createNetGuestRuntime();

    // 未开局：协作镜像里发不出投降
    expect(runtime.surrender()).toBe(false);

    sendDown('duel_start', {
      combatId: 'c-duel-1',
      myUnitId: AVATAR,
      opponentName: '房主',
      opponentLevel: 20,
      consumablesDisabled: true,
      skillIds: []
    });
    expect(runtime.surrender()).toBe(true);

    sendDown('duel_result', { combatId: 'c-duel-1', outcome: 'win' });
    expect(runtime.surrender()).toBe(false);
  });
});

describe('net/guestRuntime 回合倒计时（N6）', () => {
  it('回合翻到自己即本地起算，翻走即复位；逐秒递减', async () => {
    const { room, mirror, sendDown } = await createGuestHarness();
    createNetGuestRuntime();
    const myUnit = `party:${room.selfId}`;

    sendDown('combat_snapshot', snapshot({ turnOwner: 'player' }));
    await flushPromises();
    expect(mirror.turnRemainMs).toBe(-1);

    sendDown('combat_snapshot', snapshot({ turnOwner: myUnit, turnCount: 3 }));
    await flushPromises();
    expect(mirror.turnRemainMs).toBe(NET_DEFAULT_RULES.turnTimeoutMs);

    vi.advanceTimersByTime(1000);
    expect(mirror.turnRemainMs).toBe(NET_DEFAULT_RULES.turnTimeoutMs - 1000);

    sendDown('combat_snapshot', snapshot({ turnOwner: 'player', turnCount: 4 }));
    await flushPromises();
    expect(mirror.turnRemainMs).toBe(-1);
  });
});
