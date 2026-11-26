/**
 * @fileoverview 房主侧联机运行时（net/hostRuntime.ts）单元测试
 *
 * 覆盖范围：
 * 1. `toPartyUnit`：把成员角色快照实体化为战斗内队友单位（开战满状态、速度取敏捷）
 * 2. 队友阵容同步：成员表变化与开战时把队友写入战斗 Store，战斗中不覆盖战斗内状态
 * 3. 意图门禁：非成员、非该单位回合、技能不在白名单、引擎执行失败均回执 `intent_reject`
 * 4. 意图执行：门禁通过时以规整后的意图（丢弃脏字段）驱动战斗引擎
 * 5. 回合归属：`NET_PARTY_TURN` 下发快照点亮队友按钮，超时按防御代打，成员缺失直接跳过
 * 6. 结算下发：按参与人数 floor 均分经验金币、战利品逐份下发
 * 7. 日志流式下发（含日志被清空时的游标复位）与快照字段白名单
 * 8. 战斗中迟入（N3）：链路就绪即单点补发当前快照 + 最近 30 条日志尾巴；
 *    链路恢复重新握手同样补发；已判掉线的成员轮到回合立即代打，不挂满时限
 * 9. 弱网（N3，300ms 单向延迟 + 快照通道 2% 丢包）：回合不卡死、迟到意图不双算
 * 10. `dispose`：退订、停表、清空队友阵容（幂等）
 *
 * Mock 策略：战斗引擎与角色面板用替身（`reactive` 承载以驱动 watch），网络走内存回环，
 * 时间走假定时器；严禁真实网络与真实等待。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createNetHostRuntime, toPartyUnit } from '@/modules/net/hostRuntime';
import { useNetRoomStore, type NetMember } from '@/modules/net/roomStore';
import {
  createLoopbackPair,
  type NetLoopbackOptions,
  type NetLoopbackPair,
  type NetPeerSession,
  type NetSessionFactory
} from '@/modules/net/transport';
import { buildEnvelope, encodeConnectCode, encodeEnvelope, parseEnvelope } from '@/modules/net/protocol';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  NET_DEFAULT_RULES,
  NET_PROTOCOL_VERSION,
  type NetCharacterSnapshot,
  type NetEnvelope,
  type NetMessageKind,
  type NetMessagePayloadMap
} from '@/modules/net/types';
import type { CombatLog, CombatPartyUnit } from '@/modules/combat/types';

// ============================================================================
// 战斗引擎与角色面板替身
// ============================================================================

/** 战斗 Store 替身：状态字段 + 动作全部挂在一个 reactive 上，保证 hostRuntime 的 watch 可观测 */
const combatView = reactive({
  state: 'idle' as string,
  turn: 'player' as string,
  turnCount: 1,
  /** 与真实 Store 同口径：isInCombat 由 state 派生（`computed` 的等价读法） */
  get isInCombat(): boolean {
    return combatView.state === 'fighting';
  },
  combatId: 'combat-1',
  currentTurnUnitId: 'player',
  initiativeOrder: ['player'] as string[],
  combatResult: null as string | null,
  partyUnits: [] as CombatPartyUnit[],
  enemies: [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 20, maxHp: 20 }] as Array<{
    id: string;
    name: string;
    icon: string;
    hp: number;
    maxHp: number;
  }>,
  combatLogs: [] as CombatLog[],
  expGained: 21,
  goldGained: 10,
  combatLoot: [{ itemId: 'item-1', itemName: '狼牙', amount: 2 }] as Array<{
    itemId: string;
    itemName: string;
    amount: number;
  }>,
  setPartyUnits: vi.fn(),
  applyRemotePartyAction: vi.fn()
});

const characterView = reactive({ hp: 90, maxHp: 100, mana: 30, maxMana: 50 });

vi.mock('@/modules/combat', () => ({ useCombatStore: () => combatView }));
vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));

// ============================================================================
// 夹具
// ============================================================================

const EPOCH = 1_700_000_000_000;
const PEER_ID = 'peer-guest-1';
const PEER_UNIT = `party:${PEER_ID}`;
const HOST_NICK = '房主';
/** 房主侧房间心跳之外的定时器基线（回环链路无定时器，故销毁后为 0） */
const TURN_TIMEOUT_MS = 1000;

const PEER_CHARACTER: NetCharacterSnapshot = {
  name: '队友',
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

/** 构造战斗日志 */
function combatLog(battleLogId: string, message: string): CombatLog {
  return {
    combatId: 'combat-1',
    battleLogId,
    timestamp: EPOCH,
    turn: 1,
    actorType: 'player',
    actorId: PEER_UNIT,
    actorName: '队友',
    eventType: 'damage',
    message
  };
}

/** 构造成员条目 */
function peerMember(peerId: string, nick: string, character: NetCharacterSnapshot | null = PEER_CHARACTER): NetMember {
  return {
    peerId,
    nick,
    isHost: false,
    isSelf: false,
    connectionState: 'connected',
    lastSeen: EPOCH,
    latency: -1,
    character
  };
}

/**
 * 房主夹具：真实 roomStore + 可控对端
 *
 * 对端已完成入房握手（hello → hello_ack），成员表里因此有一个带角色快照的队友；
 * 测试可直接从对端投递意图，并读取房主的下行帧。
 * 传入 `linkOptions` 可把这条链路配成弱网形状（延迟 / 只丢快照通道）。
 */
async function createHostHarness(linkOptions: NetLoopbackOptions = {}) {
  /** 回环链路池：房主每出一个邀请码就多一条链路，`addPeer` 取最近 spawn 的那条 */
  const pairs: NetLoopbackPair[] = [];
  const spawnPair = (): NetLoopbackPair => {
    const created = createLoopbackPair(linkOptions);
    pairs.push(created);
    return created;
  };
  const first = spawnPair();
  const pendingInitiators: NetPeerSession[] = [first.initiator];
  const factory: NetSessionFactory = {
    createInitiator: () => pendingInitiators.shift() ?? spawnPair().initiator,
    createResponder: () => first.responder
  };
  const pair = first;
  setActivePinia(createPinia());
  const room = useNetRoomStore();
  room.setTransportFactory(factory);
  room.setSelfCharacter({ ...PEER_CHARACTER, name: HOST_NICK });

  /** 房主下行帧（已解析） */
  const down: NetEnvelope[] = [];
  pair.responder.onMessage((_channel, text) => {
    const parsed = parseEnvelope(text);
    if (parsed.ok) down.push(parsed.data);
  });

  const invite = await room.createRoom({ nick: HOST_NICK, rules: { turnTimeoutMs: TURN_TIMEOUT_MS } });
  const signal = await pair.responder.createResponderSignal({ sdp: 'offer-sdp', ice: [] });
  const accepted = await room.acceptAnswer(
    invite.id,
    encodeConnectCode({
      k: 'answer',
      v: NET_PROTOCOL_VERSION,
      room: room.roomId,
      mode: 'coop',
      nick: '队友',
      peerId: PEER_ID,
      sdp: signal.sdp,
      ice: [],
      rules: { ...NET_DEFAULT_RULES }
    })
  );
  if (!accepted.ok) throw new Error(`接受应答失败：${accepted.message}`);

  let seq = 0;
  /** 对端上行一帧（默认以已入房队友身份） */
  const sendUp = <K extends NetMessageKind>(
    type: K,
    payload: NetMessagePayloadMap[K],
    from: string = PEER_ID
  ): void => {
    seq += 1;
    pair.responder.send(
      'ctl',
      encodeEnvelope(buildEnvelope({ room: room.roomId, ch: 'ctl', from, seq, type, payload }))
    );
  };

  sendUp('hello', {
    v: NET_PROTOCOL_VERSION,
    mode: 'coop',
    peerId: PEER_ID,
    nick: '队友',
    maxMembers: 4,
    rules: { ...NET_DEFAULT_RULES },
    character: PEER_CHARACTER
  });

  const framesOf = <K extends NetMessageKind>(type: K): Array<Extract<NetEnvelope, { type: K }>> =>
    down.filter((env): env is Extract<NetEnvelope, { type: K }> => env.type === type);
  const lastOf = <K extends NetMessageKind>(type: K) => {
    const list = framesOf(type);
    return list[list.length - 1];
  };

  /**
   * 追加一条已握手的真实队友链路
   *
   * 用于验证按人数均分等「多位队友」场景；返回该队友**独享**的下行帧，
   * 便于断言「只发给某一个人」的补发帧（战斗中迟入追平）。
   */
  async function addPeer(peerId: string, nick: string): Promise<NetEnvelope[]> {
    const invite = await room.createInvite();
    if (!invite.ok) throw new Error(`出邀请码失败：${invite.message}`);
    const extra = pairs[pairs.length - 1];
    if (!extra) throw new Error('未创建对端链路');
    const frames: NetEnvelope[] = [];
    extra.responder.onMessage((_channel, text) => {
      const parsed = parseEnvelope(text);
      if (!parsed.ok) return;
      frames.push(parsed.data);
      down.push(parsed.data);
    });
    const signal = await extra.responder.createResponderSignal({ sdp: 'offer-sdp', ice: [] });
    const accepted = await room.acceptAnswer(
      invite.data.id,
      encodeConnectCode({
        k: 'answer',
        v: NET_PROTOCOL_VERSION,
        room: room.roomId,
        mode: 'coop',
        nick,
        peerId,
        sdp: signal.sdp,
        ice: [],
        rules: { ...NET_DEFAULT_RULES }
      })
    );
    if (!accepted.ok) throw new Error(`接受应答失败：${accepted.message}`);
    extra.responder.send(
      'ctl',
      encodeEnvelope(
        buildEnvelope({
          room: room.roomId,
          ch: 'ctl',
          from: peerId,
          seq: 1,
          type: 'hello',
          payload: {
            v: NET_PROTOCOL_VERSION,
            mode: 'coop',
            peerId,
            nick,
            maxMembers: 4,
            rules: { ...NET_DEFAULT_RULES },
            character: { ...PEER_CHARACTER, name: nick }
          }
        })
      )
    );
    return frames;
  }

  return { room, pair, down, sendUp, framesOf, lastOf, addPeer };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EPOCH);
  combatView.state = 'idle';
  combatView.turn = 'player';
  combatView.turnCount = 1;
  combatView.state = 'idle';
  combatView.currentTurnUnitId = 'player';
  combatView.initiativeOrder = ['player'];
  combatView.combatResult = null;
  combatView.partyUnits = [];
  combatView.enemies = [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 20, maxHp: 20 }];
  combatView.combatLogs = [];
  combatView.expGained = 21;
  combatView.goldGained = 10;
  combatView.combatLoot = [{ itemId: 'item-1', itemName: '狼牙', amount: 2 }];
  characterView.hp = 90;

  combatView.setPartyUnits.mockReset();
  combatView.setPartyUnits.mockImplementation((units: CombatPartyUnit[]) => {
    combatView.partyUnits = units;
  });
  combatView.applyRemotePartyAction.mockReset();
  combatView.applyRemotePartyAction.mockImplementation(() => ({ success: true, messages: [] as string[] }));
});

afterEach(() => {
  vi.useRealTimers();
  eventBus.clearGroup('net');
});

// ============================================================================
// 队友单位实体化
// ============================================================================

describe('net/hostRuntime 队友单位实体化', () => {
  it('按开战满状态实体化，速度取敏捷、技能取白名单副本', () => {
    const unit = toPartyUnit(peerMember(PEER_ID, '队友'), PEER_UNIT);

    expect(unit).toMatchObject({
      id: PEER_UNIT,
      peerId: PEER_ID,
      name: '队友',
      level: 12,
      hp: 60,
      maxHp: 60,
      mana: 120,
      maxMana: 120,
      speed: 14,
      physicalAttack: 12,
      magicAttack: 45,
      critChance: 0.1,
      dodgeChance: 0.05,
      alive: true
    });
    expect(unit?.skillIds).toEqual(['skill-fireball']);
    expect(unit?.skillIds).not.toBe(PEER_CHARACTER.skillIds);
  });

  it('缺角色快照时不实体化，快照无名时回落昵称', () => {
    const anonymous = toPartyUnit(peerMember(PEER_ID, '匿名队友', null), PEER_UNIT);
    const noName = toPartyUnit(peerMember(PEER_ID, '匿名队友', { ...PEER_CHARACTER, name: '' }), PEER_UNIT);

    expect(anonymous).toBeNull();
    expect(noName?.name).toBe('匿名队友');
  });
});

// ============================================================================
// 队友阵容同步
// ============================================================================

describe('net/hostRuntime 队友阵容同步', () => {
  it('创建时把已入房的队友写入战斗 Store', async () => {
    const { room } = await createHostHarness();

    createNetHostRuntime();

    expect(combatView.setPartyUnits).toHaveBeenCalledTimes(1);
    expect(combatView.partyUnits.map(u => u.id)).toEqual([PEER_UNIT]);
    expect(room.guestMembers.map(m => m.peerId)).toEqual([PEER_ID]);
  });

  it('战斗中不覆盖战斗内状态，战斗结束后的成员变化才重新同步', async () => {
    const { room } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.setPartyUnits.mockClear();

    room.members.push(peerMember('peer-2', '队友二'));
    await flushPromises();

    expect(combatView.setPartyUnits).not.toHaveBeenCalled();

    combatView.state = 'idle';
    room.members.push(peerMember('peer-3', '队友三'));
    await flushPromises();

    expect(combatView.partyUnits.map(u => u.id).sort()).toEqual(
      [PEER_UNIT, 'party:peer-2', 'party:peer-3'].sort()
    );
  });

  it('进入战斗时只重置日志游标并下发初始快照，不动队友阵容', async () => {
    const { framesOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.setPartyUnits.mockClear();

    combatView.state = 'fighting';
    await flushPromises();

    expect(combatView.setPartyUnits).not.toHaveBeenCalled();
    expect(framesOf('combat_snapshot').length).toBeGreaterThan(0);
  });

  it('离开战斗时按最新成员表重建队友，中途入房的队友下一场可进先攻序', async () => {
    const { room } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    await flushPromises();
    combatView.setPartyUnits.mockClear();

    room.members.push(peerMember('peer-late', '中途入房'));
    combatView.state = 'idle';
    await flushPromises();

    expect(combatView.partyUnits.map(u => u.id)).toEqual([PEER_UNIT, 'party:peer-late']);
  });

  it('销毁时清空队友阵容且幂等', async () => {
    await createHostHarness();
    const runtime = createNetHostRuntime();

    runtime.dispose();
    runtime.dispose();

    expect(combatView.setPartyUnits).toHaveBeenCalledTimes(2);
    expect(combatView.partyUnits).toEqual([]);
  });
});

// ============================================================================
// 意图门禁与执行
// ============================================================================

describe('net/hostRuntime 意图门禁与执行', () => {
  it('轮到该队友时意图被规整后交给引擎', async () => {
    const { sendUp } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;

    sendUp('intent', { unitId: PEER_UNIT, kind: 'attack', targetId: 'enemy-1', junk: '脏字段' } as never);

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith(PEER_UNIT, {
      unitId: PEER_UNIT,
      kind: 'attack',
      targetId: 'enemy-1'
    });
  });

  it('非本房间成员的意图被丢弃（无处回执）', async () => {
    const { sendUp, framesOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;

    sendUp('intent', { unitId: 'party:peer-x', kind: 'skip' }, 'peer-陌生人');

    expect(combatView.applyRemotePartyAction).not.toHaveBeenCalled();
    expect(framesOf('intent_reject')).toHaveLength(0);
  });

  it('不是该单位的回合时回执 not_your_turn', async () => {
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = 'player';

    sendUp('intent', { unitId: PEER_UNIT, kind: 'defend' });

    expect(combatView.applyRemotePartyAction).not.toHaveBeenCalled();
    expect(lastOf('intent_reject')?.payload.code).toBe('not_your_turn');
  });

  it('技能不在队友白名单时回执 illegal_intent', async () => {
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;

    sendUp('intent', { unitId: PEER_UNIT, kind: 'skill', targetId: 'enemy-1', skillId: 'skill-heal' });

    expect(combatView.applyRemotePartyAction).not.toHaveBeenCalled();
    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
  });

  it('引擎执行失败时回执 illegal_intent', async () => {
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;
    combatView.applyRemotePartyAction.mockImplementation(() => ({ success: false, messages: ['目标已死亡'] }));

    sendUp('intent', { unitId: PEER_UNIT, kind: 'attack', targetId: 'enemy-dead' });

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
  });
});

// ============================================================================
// 队友回合与日志下发
// ============================================================================

describe('net/hostRuntime 队友回合与日志下发', () => {
  it('轮到队友时先下发快照点亮队友按钮', async () => {
    const { lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.currentTurnUnitId = PEER_UNIT;

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });

    const snap = lastOf('combat_snapshot');
    expect(snap?.payload.turnOwner).toBe(PEER_UNIT);
    expect(snap?.payload.party.map(u => u.id)).toEqual([PEER_UNIT]);
    expect(snap?.payload.self.id).toBe('player');
  });

  it('回合超时按防御代打', async () => {
    const { room } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith(PEER_UNIT, { kind: 'defend' });
  });

  it('队友在时限内上报意图后不再代打', async () => {
    const { room, sendUp } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.currentTurnUnitId = PEER_UNIT;
    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });
    combatView.applyRemotePartyAction.mockClear();

    sendUp('intent', { unitId: PEER_UNIT, kind: 'skip' });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith(PEER_UNIT, { unitId: PEER_UNIT, kind: 'skip' });
  });

  it('回合归属单位不在成员表时直接跳过且不留定时器', async () => {
    const { room } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    const beatsBefore = vi.getTimerCount();

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: 'party:peer-已掉线' });

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith('party:peer-已掉线', { kind: 'skip' });
    expect(vi.getTimerCount()).toBe(beatsBefore);
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
  });

  it('战斗日志逐条流式下发并附带快照', async () => {
    const { framesOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';

    combatView.combatLogs = [combatLog('log-1', '造成 10 点伤害')];
    await flushPromises();
    combatView.combatLogs = [...combatView.combatLogs, combatLog('log-2', '治疗 5 点')];
    await flushPromises();

    expect(framesOf('combat_log').map(entry => entry.payload)).toEqual([
      { battleLogId: 'log-1', turn: 1, type: 'damage', message: '造成 10 点伤害', timestamp: EPOCH },
      { battleLogId: 'log-2', turn: 1, type: 'damage', message: '治疗 5 点', timestamp: EPOCH }
    ]);
    expect(framesOf('combat_snapshot').length).toBeGreaterThanOrEqual(2);
  });

  it('日志被清空（开新一场）时游标复位，不漏发不重复', async () => {
    const { framesOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.combatLogs = [combatLog('log-1', '第一轮'), combatLog('log-2', '第二轮')];
    await flushPromises();

    combatView.combatLogs = [combatLog('log-3', '新一场')];
    await flushPromises();

    expect(framesOf('combat_log').map(entry => entry.payload.battleLogId)).toEqual(['log-1', 'log-2', 'log-3']);
  });

  it('销毁后回合超时不再代打', async () => {
    const { room, sendUp } = await createHostHarness();
    const runtime = createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.currentTurnUnitId = PEER_UNIT;
    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });

    runtime.dispose();
    sendUp('intent', { unitId: PEER_UNIT, kind: 'defend' });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs * 2);

    expect(combatView.applyRemotePartyAction).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 结算下发
// ============================================================================

describe('net/hostRuntime 结算下发', () => {
  it('胜利时按人数 floor 均分经验金币并逐份下发战利品', async () => {
    const { lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.combatResult = 'victory';

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    expect(lastOf('combat_settlement')?.payload).toEqual({
      combatId: 'combat-1',
      result: 'victory',
      exp: 10,
      gold: 5,
      loot: [{ itemId: 'item-1', itemName: '狼牙', count: 2 }]
    });
  });

  it('失败时不下发收益，但仍下发结束快照', async () => {
    const { lastOf, framesOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.combatResult = 'defeat';

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'defeat' });

    expect(lastOf('combat_settlement')?.payload).toEqual({
      combatId: 'combat-1',
      result: 'defeat',
      exp: 0,
      gold: 0,
      loot: []
    });
    expect(framesOf('combat_snapshot').pop()?.payload.result).toBe('defeat');
  });

  it('两位队友时按三人均分（余数归房主）', async () => {
    const { addPeer, framesOf } = await createHostHarness();
    createNetHostRuntime();
    await addPeer('peer-2', '队友二');
    combatView.state = 'fighting';
    combatView.combatResult = 'victory';
    await flushPromises();

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    const settlements = framesOf('combat_settlement');
    expect(settlements).toHaveLength(2);
    expect(settlements.map(item => item.payload.exp)).toEqual([7, 7]);
    expect(settlements.map(item => item.payload.gold)).toEqual([3, 3]);
  });

  it('没有队友时不下发结算', async () => {
    const { room, framesOf } = await createHostHarness();
    createNetHostRuntime();
    room.members = room.members.filter(m => m.isSelf);
    await flushPromises();

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    expect(framesOf('combat_settlement')).toHaveLength(0);
  });

  it('销毁后不再补发结算', async () => {
    const { framesOf } = await createHostHarness();
    const runtime = createNetHostRuntime();
    runtime.dispose();

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    expect(framesOf('combat_settlement')).toHaveLength(0);
  });
});

// ============================================================================
// 战斗中迟入（join-in-progress）与掉线回合处理（N3）
// ============================================================================

describe('net/hostRuntime 战斗中迟入补发', () => {
  /** 造 N 条连续战斗日志 */
  function manyLogs(count: number): CombatLog[] {
    return Array.from({ length: count }, (_unused, index) => combatLog(`log-${index + 1}`, `第 ${index + 1} 条`));
  }

  it('战斗中入房的队友只收到当前快照 + 最近 30 条日志尾巴', async () => {
    const { addPeer } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.turnCount = 7;
    combatView.combatLogs = manyLogs(35);
    await flushPromises();

    const late = await addPeer('peer-late', '迟入队友');

    const snapshots = late.filter(env => env.type === 'combat_snapshot');
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.payload.turnCount).toBe(7);
    // 尾巴取最近 30 条（35 条里砍掉最早的 5 条），既不撑爆通道也够看清战局
    expect(late.filter(env => env.type === 'combat_log').map(env => env.payload.battleLogId)).toEqual(
      Array.from({ length: 30 }, (_unused, index) => `log-${index + 6}`)
    );
  });

  it('未在战斗中入房不补发任何战斗报文', async () => {
    const { addPeer } = await createHostHarness();
    createNetHostRuntime();
    combatView.combatLogs = manyLogs(3);

    const late = await addPeer('peer-late', '迟入队友');

    expect(late.filter(env => env.type === 'combat_snapshot')).toHaveLength(0);
    expect(late.filter(env => env.type === 'combat_log')).toHaveLength(0);
  });

  it('日志不足尾巴上限时全量补发', async () => {
    const { addPeer } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.combatLogs = manyLogs(4);
    await flushPromises();

    const late = await addPeer('peer-late', '迟入队友');

    expect(late.filter(env => env.type === 'combat_log').map(env => env.payload.battleLogId)).toEqual([
      'log-1',
      'log-2',
      'log-3',
      'log-4'
    ]);
  });

  it('链路恢复再次发 NET_PEER_CONNECTED 时重新补发（画面不停在掉线态）', async () => {
    const { down } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.turnCount = 9;
    combatView.combatLogs = [combatLog('log-9', '掉线前最后一条')];
    await flushPromises();
    const before = down.length;

    eventBus.emit(GameEvents.NET_PEER_CONNECTED, { peerId: PEER_ID });

    const added = down.slice(before);
    expect(added.filter(env => env.type === 'combat_snapshot').pop()?.payload.turnCount).toBe(9);
    expect(added.filter(env => env.type === 'combat_log').map(env => env.payload.battleLogId)).toEqual(['log-9']);
  });

  it('已判掉线的成员轮到回合时立即代打跳过，不挂满回合时限', async () => {
    const { room } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    const peer = room.members.find(m => m.peerId === PEER_ID);
    if (!peer) throw new Error('缺少队友条目');
    peer.connectionState = 'disconnected';
    const beatsBefore = vi.getTimerCount();

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith(PEER_UNIT, { kind: 'skip' });
    expect(vi.getTimerCount()).toBe(beatsBefore);
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// 弱网（N3 验收：300ms 单向延迟 + 快照通道 2% 丢包）
// ============================================================================

describe('net/hostRuntime 弱网', () => {
  /** 只丢快照通道（`rng` 恒大于阈值 → 本组用例里 ctl 一帧不丢，与真实 SCTP 可靠通道一致） */
  const WEAK: NetLoopbackOptions = { latencyMs: 300, snapDropRate: 0.02, rng: () => 0.99 };

  it('迟入者在一个往返内收到快照与完整日志尾巴（ctl 不受快照丢包影响）', async () => {
    const { addPeer } = await createHostHarness(WEAK);
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.turnCount = 3;
    await flushPromises();
    combatView.combatLogs = [combatLog('log-1', '造成 10 点伤害'), combatLog('log-2', '哥布林反击')];
    await flushPromises();

    const late = await addPeer('peer-weak', '弱网队友');
    vi.advanceTimersByTime(600);

    expect(late.filter(env => env.type === 'combat_snapshot')).toHaveLength(1);
    expect(late.filter(env => env.type === 'combat_log').map(env => env.payload.battleLogId)).toEqual(['log-1', 'log-2']);
  });

  it('回合时限先到时按防御代打，迟到的意图不再二次行动', async () => {
    const { room, pair, lastOf } = await createHostHarness(WEAK);
    createNetHostRuntime();
    vi.advanceTimersByTime(600);
    combatView.state = 'fighting';
    combatView.currentTurnUnitId = PEER_UNIT;
    // 时限压到一个 RTT 以下，才能复现「代打先落地、意图后到」这一弱网最坏情形
    room.rules.turnTimeoutMs = 100;
    // 真实引擎在代打后会推进先攻序，替身必须同样收口，否则「迟到的意图」这条路径根本走不到
    combatView.applyRemotePartyAction.mockImplementation(() => {
      combatView.currentTurnUnitId = 'player';
      return { success: true, messages: [] as string[] };
    });

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });
    const intent = buildEnvelope({
      room: room.roomId,
      ch: 'ctl',
      from: PEER_ID,
      seq: 9001,
      type: 'intent',
      payload: { unitId: PEER_UNIT, kind: 'attack', targetId: 'enemy-1' }
    });
    pair.responder.send('ctl', encodeEnvelope(intent));
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith(PEER_UNIT, { kind: 'defend' });

    // 意图此刻才落地：回合已被代打，只能收到 `not_your_turn`，不能二次结算
    vi.advanceTimersByTime(600);

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
    expect(lastOf('intent_reject')?.payload.code).toBe('not_your_turn');
  });

  it('同一序号的意图重复投递只执行一次', async () => {
    const { room, pair } = await createHostHarness(WEAK);
    createNetHostRuntime();
    vi.advanceTimersByTime(600);
    combatView.state = 'fighting';
    combatView.currentTurnUnitId = PEER_UNIT;

    const frame = buildEnvelope({
      room: room.roomId,
      ch: 'ctl',
      from: PEER_ID,
      seq: 9100,
      type: 'intent',
      payload: { unitId: PEER_UNIT, kind: 'defend' }
    });
    const text = encodeEnvelope(frame);
    pair.responder.send('ctl', text);
    pair.responder.send('ctl', text);
    vi.advanceTimersByTime(600);

    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
    expect(combatView.applyRemotePartyAction).toHaveBeenCalledWith(PEER_UNIT, { unitId: PEER_UNIT, kind: 'defend' });
  });
});

// ============================================================================
// 快照投影
// ============================================================================

describe('net/hostRuntime 快照投影', () => {
  it('快照只透出白名单字段（血条 / 法力 / 先攻 / 结果）', async () => {
    const { lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    combatView.turnCount = 4;
    combatView.currentTurnUnitId = PEER_UNIT;
    combatView.initiativeOrder = ['player', PEER_UNIT];
    combatView.partyUnits = [toPartyUnit(peerMember(PEER_ID, '队友'), PEER_UNIT) as CombatPartyUnit];
    combatView.enemies = [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 0, maxHp: 20 }];

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });

    expect(lastOf('combat_snapshot')?.payload).toMatchObject({
      phase: 'fighting',
      turnCount: 4,
      turnOwner: PEER_UNIT,
      initiativeOrder: ['player', PEER_UNIT],
      self: { id: 'player', name: HOST_NICK, hp: 90, maxHp: 100, mana: 30, maxMana: 50, alive: true },
      party: [{ id: PEER_UNIT, name: '队友', hp: 60, maxHp: 60, mana: 120, maxMana: 120, alive: true }],
      enemies: [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 0, maxHp: 20, alive: false }]
    });
  });

  it('房主自身血量归零时在快照里体现为阵亡', async () => {
    const { lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    characterView.hp = 0;

    eventBus.emit(GameEvents.NET_PARTY_TURN, { unitId: PEER_UNIT });

    expect(lastOf('combat_snapshot')?.payload.self.alive).toBe(false);
  });

  it('未在战斗中且无战斗结果时不下发快照', async () => {
    const { framesOf } = await createHostHarness();
    createNetHostRuntime();

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'fled' });

    expect(framesOf('combat_snapshot')).toHaveLength(0);
  });
});
