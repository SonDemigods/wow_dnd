/**
 * @fileoverview 观战侧运行时（net/spectatorRuntime.ts）单元测试
 *
 * 覆盖范围（N6 余项口径）：
 * 1. 只读镜像：快照首帧自动 `begin` 但**永不绑定 myUnitId**、日志照常去重；
 * 2. 视角中立：观战帧 `duel_start` 只存横幅、不置 `isDuel`；选手帧与非房主帧忽略；
 * 3. 结果不取反：观战帧 `duel_result` 原样落横幅且**不记战绩**（recorded 恒假）；
 * 4. 零上行 / 零结算：观测不到任何 intent 帧，结算帧即使误发也不采信；
 * 5. 房主断链收口：对局中断链按「对战中断」出横幅，已有结果不覆盖；
 * 6. 单例与销毁：`getActiveNetSpectatorRuntime` 写入 / 清空、销毁幂等且清观战位。
 *
 * Mock 策略：与队友测试一致——角色面板与背包替身（避免触达 IndexedDB），
 * 房间与镜像走真实 Store，网络走内存回环、时间走假定时器。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createNetSpectatorRuntime, getActiveNetSpectatorRuntime } from '@/modules/net/spectatorRuntime';
import { useNetRoomStore } from '@/modules/net/roomStore';
import { useNetMirrorStore } from '@/modules/net/mirrorStore';
import { NET_DUEL_INTERRUPTED_REASON } from '@/modules/net/duelView';
import { createLoopbackPair, type NetSessionFactory } from '@/modules/net/transport';
import { buildEnvelope, decodeConnectCode, encodeConnectCode, encodeEnvelope, parseEnvelope } from '@/modules/net/protocol';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  NET_DEFAULT_RULES,
  NET_PROTOCOL_VERSION,
  type NetCombatSnapshot,
  type NetDuelStartPayload,
  type NetEnvelope,
  type NetMessageKind,
  type NetMessagePayloadMap
} from '@/modules/net/types';

// ============================================================================
// 角色面板与背包替身（观战本不该触达，替身同时防真实 Store 被误引入）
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
const ROOM_ID = 'room-spec-test';

/** 构造房主视角的回合快照（与队友测试同款骨架） */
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

/** 房主下发给观战者的开局帧口径 */
function spectatorDuelStart(overrides: Partial<NetDuelStartPayload> = {}): NetDuelStartPayload {
  return {
    combatId: 'c-spec-1',
    myUnitId: '',
    opponentName: '挑战者',
    opponentLevel: 12,
    consumablesDisabled: true,
    skillIds: [],
    spectator: true,
    ...overrides
  };
}

/**
 * 观战夹具：真实 roomStore + mirrorStore，「房主」由测试直接持有回环端点扮演
 *
 * 与队友夹具的唯一差别：`joinRoom` 带 `{ spectator: true }`、hello_ack 成员表
 * 自己的条目带 spectator 位（房主裁决后的权威回写形态）。
 */
async function createSpectatorHarness() {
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
    mode: 'pvp',
    nick: '房主',
    peerId: HOST_ID,
    sdp: 'sdp-host-initiator',
    ice: [],
    rules: { ...NET_DEFAULT_RULES }
  });
  const joined = await room.joinRoom(offer, '观战甲', { spectator: true });
  if (!joined.ok) throw new Error(`观战加房失败：${joined.message}`);

  await pair.initiator.createInitiatorSignal();
  const answer = decodeConnectCode(joined.data);
  if (!answer.ok) throw new Error('应答码无法解码');
  await pair.initiator.acceptResponderSignal({ sdp: answer.data.sdp, ice: [] });

  /** 观战上行帧（已解析）——观战协议上应恒为 0 帧 */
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

  sendDown('hello_ack', {
    v: NET_PROTOCOL_VERSION,
    mode: 'pvp',
    peerId: HOST_ID,
    nick: '房主',
    hostPeerId: HOST_ID,
    rules: { ...NET_DEFAULT_RULES },
    members: [
      { peerId: HOST_ID, nick: '房主', isHost: true, character: null },
      { peerId: room.selfId, nick: '观战甲', isHost: false, character: null, spectator: true }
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
  getActiveNetSpectatorRuntime()?.dispose();
  eventBus.clearGroup('net-spectator-test');
  vi.useRealTimers();
});

// ============================================================================
// 只读镜像
// ============================================================================

describe('net/spectatorRuntime 只读镜像', () => {
  it('创建即置观战位；快照首帧开战但永不绑定 myUnitId、无上行', async () => {
    const { room, mirror, sendDown, framesOf } = await createSpectatorHarness();
    const runtime = createNetSpectatorRuntime();
    const applied = vi.fn();
    eventBus.onGroup('net-spectator-test', GameEvents.NET_COMBAT_SNAPSHOT, applied);

    expect(mirror.spectator).toBe(true);
    expect(room.isSpectator).toBe(true);

    sendDown('combat_snapshot', snapshot());

    expect(mirror.active).toBe(true);
    // 观战没有「我方单位」：myUnitId 恒空 → isMyTurn 恒假 → UI 无行动区
    expect(mirror.myUnitId).toBe('');
    expect(mirror.isMyTurn).toBe(false);
    expect(applied).toHaveBeenCalledWith({ turnCount: 2 });
    // 观战协议上零上行（连 hello 之外的帧都不该有）
    expect(framesOf('intent')).toHaveLength(0);
    expect(runtime).toBeDefined();
  });

  it('日志照常去重写入；后续快照不吞已到达的日志', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();
    const first = { battleLogId: 'log-1', turn: 1, type: 'damage' as const, message: '造成 10 点伤害', timestamp: EPOCH };

    sendDown('combat_log', first);
    sendDown('combat_log', first);
    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1']);

    sendDown('combat_snapshot', snapshot({ turnCount: 3 }));
    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1']);
    expect(mirror.snapshot?.turnCount).toBe(3);
  });

  it('误收结算帧不采信：不落结算、不进任何本机账目', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();

    sendDown('combat_settlement', { combatId: 'c-x', result: 'victory', exp: 99, gold: 99, loot: [] });
    await vi.advanceTimersByTimeAsync(5);

    expect(mirror.settlement).toBeNull();
    expect(mirror.settlementPersisted).toBe(false);
    expect(characterView.gainExp).not.toHaveBeenCalled();
    expect(characterView.gainGold).not.toHaveBeenCalled();
    expect(characterView.persistCharacter).not.toHaveBeenCalled();
    expect(inventoryView.addItem).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 对局横幅与结果（视角中立）
// ============================================================================

describe('net/spectatorRuntime 对局横幅与结果', () => {
  it('观战帧 duel_start 只存横幅：不置 isDuel、不设 myUnitId', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();

    sendDown('duel_start', spectatorDuelStart());

    expect(mirror.duelStart).toMatchObject({ combatId: 'c-spec-1', opponentName: '挑战者' });
    // 观战永远不走对战翻转通道：isDuel 恒假、无本端单位
    expect(mirror.isDuel).toBe(false);
    expect(mirror.myUnitId).toBe('');
    expect(mirror.active).toBe(true);
  });

  it('非房主下发与选手口径（无 spectator 位）的 duel_start 一律忽略', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();

    sendDown('duel_start', spectatorDuelStart(), 'peer-别人');
    sendDown('duel_start', {
      combatId: 'c-player',
      myUnitId: 'net-avatar:x',
      opponentName: '房主',
      opponentLevel: 20,
      consumablesDisabled: true,
      skillIds: ['skill-fireball']
    });

    expect(mirror.duelStart).toBeNull();
    expect(mirror.isDuel).toBe(false);
  });

  it('观战帧 duel_result：outcome 按房主视角原值落横幅，且不记战绩', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();
    sendDown('duel_start', spectatorDuelStart());

    sendDown('duel_result', { combatId: 'c-spec-1', outcome: 'win', spectator: true });

    // win = 房主胜（UI 走 duelOutcomeTitleForSpectator 中立词）；观战端不得取反
    expect(mirror.duelResult).toMatchObject({ combatId: 'c-spec-1', outcome: 'win', spectator: true });
    expect(mirror.duelResultRecorded).toBe(false);
  });

  it('一局一份结果：迟到 / 重复的结果帧不覆盖已成立的判定', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();
    sendDown('duel_start', spectatorDuelStart());
    sendDown('duel_result', { combatId: 'c-spec-1', outcome: 'win', spectator: true });

    sendDown('duel_result', { combatId: 'c-spec-1', outcome: 'draw', spectator: true });

    expect(mirror.duelResult?.outcome).toBe('win');
  });

  it('非房主与选手口径的结果帧一律忽略', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();
    sendDown('duel_start', spectatorDuelStart());

    sendDown('duel_result', { combatId: 'c-spec-1', outcome: 'lose', spectator: true }, 'peer-别人');
    sendDown('duel_result', { combatId: 'c-spec-1', outcome: 'lose' });

    expect(mirror.duelResult).toBeNull();
  });
});

// ============================================================================
// 房主断链收口
// ============================================================================

describe('net/spectatorRuntime 房主断链收口', () => {
  /** 把房主成员条目的链路状态拨到断开（真实链路由 transport 事件驱动，测试直接改状态） */
  async function disconnectHost(room: ReturnType<typeof useNetRoomStore>): Promise<void> {
    const host = room.members.find(m => m.isHost);
    if (!host) throw new Error('缺少房主条目');
    host.connectionState = 'disconnected';
    await flushPromises();
  }

  it('对局中断链：横幅按「对战中断」收场，不记战绩', async () => {
    const { room, mirror, sendDown } = await createSpectatorHarness();
    createNetSpectatorRuntime();
    sendDown('duel_start', spectatorDuelStart());

    await disconnectHost(room);

    expect(mirror.duelResult).toMatchObject({
      combatId: 'c-spec-1',
      outcome: 'interrupted',
      reason: NET_DUEL_INTERRUPTED_REASON,
      spectator: true
    });
    expect(mirror.duelResultRecorded).toBe(false);
  });

  it('已有结果后断链不覆盖；未开局断链不造结果', async () => {
    const { room, mirror, sendDown } = await createSpectatorHarness();
    const runtime = createNetSpectatorRuntime();
    sendDown('duel_start', spectatorDuelStart());
    sendDown('duel_result', { combatId: 'c-spec-1', outcome: 'win', spectator: true });

    await disconnectHost(room);
    expect(mirror.duelResult?.outcome).toBe('win');

    // 离席销毁即清空横幅；新会话无开局横幅时断链也不该凭空造出对战结果
    runtime.dispose();
    expect(mirror.duelResult).toBeNull();
    const fresh = createNetSpectatorRuntime();
    await disconnectHost(room);

    expect(fresh).toBeDefined();
    expect(mirror.duelResult).toBeNull();
  });
});

// ============================================================================
// 单例与销毁
// ============================================================================

describe('net/spectatorRuntime 单例与销毁', () => {
  it('运行时写入单例；销毁幂等、清空镜像与观战位', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    const runtime = createNetSpectatorRuntime();

    expect(getActiveNetSpectatorRuntime()).toBe(runtime);
    sendDown('combat_snapshot', snapshot());
    expect(mirror.active).toBe(true);

    runtime.dispose();
    runtime.dispose();

    expect(getActiveNetSpectatorRuntime()).toBeNull();
    expect(mirror.active).toBe(false);
    expect(mirror.snapshot).toBeNull();
    // 离席即清除观战身份位（下次以选手身份建房不受污染）
    expect(mirror.spectator).toBe(false);
  });

  it('销毁后不再消费下行', async () => {
    const { mirror, sendDown } = await createSpectatorHarness();
    const runtime = createNetSpectatorRuntime();
    sendDown('combat_snapshot', snapshot());
    runtime.dispose();

    sendDown('combat_log', { battleLogId: 'log-late', turn: 9, type: 'damage', message: '迟到的日志', timestamp: EPOCH });

    expect(mirror.logs).toEqual([]);
    expect(mirror.spectator).toBe(false);
  });
});
