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
11. 对局规则（N6）：双方回合时限同规则（1 次超时强制防御、连续 2 次判负、正常行动清零）、
    投降（客侧意图任意时刻受理、房主本地投降确定生效）、等级带拒入、结束原因随结果透出
 *
 * Mock 策略：战斗引擎与角色面板用替身（`reactive` 承载以驱动 watch），网络走内存回环，
 * 时间走假定时器；严禁真实网络与真实等待。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createNetHostRuntime, getActiveNetHostRuntime, toPartyUnit } from '@/modules/net/hostRuntime';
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
// 对战战绩落库走真实 log store（用例内 spy 掉 addLogEntry，只断言中文文案）
import { useLogStore } from '@/modules/log/store';
import {
  NET_AVATAR_UNIT_PREFIX,
  NET_DEFAULT_RULES,
  NET_PROTOCOL_VERSION,
  type NetCharacterSnapshot,
  type NetEnvelope,
  type NetMessageKind,
  type NetMessagePayloadMap,
  type NetRoomMode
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
  applyRemotePartyAction: vi.fn(),
  startCombat: vi.fn(async () => {
    combatView.state = 'fighting';
  }),
  // N6：投降 / 连续超时判负的最自然接入点（重入保护与 COMBAT_RESULT_FINALIZED 由真引擎负责，
  // 替身只记录调用，用例随后手动补发终局事件走房主收口链）
  endCombat: vi.fn(async (_result: string) => {}),
  playerAction: vi.fn().mockResolvedValue(undefined),
  // N5：对战相关视图位（协作用例全部为空/未调用，仅为补齐真实 store 的字段形状）
  remoteEnemyUnits: [] as { enemyId: string; peerId: string; mana: number; maxMana: number }[],
  setRemoteEnemyUnits: vi.fn(),
  isRemoteEnemyUnit: vi.fn(() => false),
  applyRemoteEnemyAction: vi.fn(() => ({ success: true, message: '' })),
  defendForRemoteEnemyTimeout: vi.fn(),
  isRemoteEnemyAlive: vi.fn(() => true),
  // N6 余项：客侧宠物注册表与召唤入口（协作 / 无宠物对战用例全部为空或未被调用）
  remotePetUnits: [] as Array<{ enemyId: string; peerId: string }>,
  clearRemotePets: vi.fn(),
  findRemotePetUnitByPeer: vi.fn((): { enemyId: string; peerId: string } | undefined => undefined),
  getRemotePetResummonCooldown: vi.fn(() => 0),
  summonRemotePet: vi.fn(() => ({ success: true, message: '召唤成功' })),
  finishRemoteEnemyTurn: vi.fn(() => ({ success: true, message: '' })),
  // N6 收尾：协作召唤成立时收掉队友回合；离房摘宠（归属 `useRemotePetAction`）
  finishRemotePartyTurn: vi.fn(() => ({ success: true, message: '' })),
  removeRemotePetForOwnerExit: vi.fn(() => true)
});

const characterView = reactive({ hp: 90, maxHp: 100, mana: 30, maxMana: 50, level: 20 });
const enemyStoreView = { registerEnemyInstance: vi.fn(() => true), deleteEnemy: vi.fn() };

// N6 面板复算的数据装配替身：种族/职业表与装备模板批查（复算公式本体的单测在 panelVerify.test）
const baseView = reactive({
  races: [{ id: 'human', bonus: {} }],
  // warlock 供宠物用例的召唤职业判定（其余用例的 mage 路径不受多余表项影响）
  classes: [{ id: 'mage', bonus: {}, primaryStat: 'int' }, { id: 'warlock', bonus: {}, primaryStat: 'int' }]
});
const equipmentDbView = { getAllEquipmentTemplates: vi.fn(async () => []) };
/** 面板复算器替身：默认放行并透传声明值（复算数值本身另有专测），用例可改判拒/改判数值 */
const panelVerifyView = {
  verifyDuelPanel: vi.fn((snapshot: { stats: unknown; attributes: unknown }) => ({
    ok: true as const,
    stats: snapshot.stats,
    attributes: snapshot.attributes
  })),
  /**
   * 宠物道结构校验替身（N6 收尾：协作召唤直接调它，对战由 `verifyDuelPanel` 内联）
   *
   * 默认「构建合法且不带宠物」，宠物用例改成 `{ ok: true, pet: {...} }`；
   * 公式本体（解锁集归属 / 养成区间）在 panelVerify.test 钉死，不在这里重复。
   */
  verifyPetBuild: vi.fn(() => ({ ok: true as const, pet: null }))
};

vi.mock('@/modules/combat', () => ({ useCombatStore: () => combatView }));
vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));
// 对战化身实例的注册入口（协作用例不会调用；打桩避免把真实 enemy store 及其配置缓存拉进来）
vi.mock('@/modules/enemy', () => ({ useEnemyStore: () => enemyStoreView }));
// N6：面板复算的数据装配面（基础表 / 装备模板批查 / 天赋纯函数）全部替身。
// 工厂体内只放「调用时才解引用」的闭包：vi.mock 会被提升到常量声明之前
vi.mock('@/modules/base', () => ({ useBaseStore: () => baseView }));
vi.mock('@/modules/equipment', () => ({
  equipmentDbService: {
    getAllEquipmentTemplates: () => equipmentDbView.getAllEquipmentTemplates()
  }
}));
vi.mock('@/modules/character/talents', () => ({
  getTalentStatBonuses: () => ({}),
  // N6 余项：宠物天赋倍率复算的替身（复算链本体在 talents 侧，本文件只喂一个非零倍率）
  calculateTalentEffects: () => ({ petDamageMultiplier: 0.25 })
}));
// N6 余项：宠物纯函数替身（最小实例形状只覆盖敌人实例构造器读取的字段；
// 数值公式与召唤生命周期的本体在 combat/pets 侧既有套件钉死，不在这里重复）
vi.mock('@/modules/combat/pets', () => ({
  createPetInstance: (petType: string, level: number) => ({
    instanceId: `pet-${petType}-${level}`,
    petId: petType,
    name: `宠物·${petType}`,
    level,
    hp: 66,
    maxHp: 66,
    damage: 12,
    defense: 5,
    speed: 9,
    stats: { str: 10, dex: 12, con: 10, int: 8, wis: 8, cha: 6 },
    skills: [],
    aiBehavior: 'aggressive',
    durationRemaining: 0,
    skillCooldowns: {},
    owner: 'warlock',
    effects: { effects: [] }
  }),
  getPetDefinition: () => ({ icon: 'game-icons:imp' }),
  getPetDamageType: () => 'magical',
  calculatePetOwnerAttackBonus: () => 20,
  calculatePetCritChance: () => 10
}));
vi.mock('@/modules/net/panelVerify', () => ({
  NET_PANEL_HISTORY_TOLERANCE: 30,
  NET_PANEL_TOLERANCE_RATIO: 0.01,
  verifyDuelPanel: (
    snapshot: { stats: unknown; attributes: unknown },
    build: unknown,
    tables: unknown
  ) => panelVerifyView.verifyDuelPanel(snapshot, build, tables),
  verifyPetBuild: (build: unknown) => panelVerifyView.verifyPetBuild(build)
}));

// ============================================================================
// 夹具
// ============================================================================

const EPOCH = 1_700_000_000_000;
const PEER_ID = 'peer-guest-1';
const PEER_UNIT = `party:${PEER_ID}`;
const HOST_NICK = '房主';
/** 房主侧房间心跳之外的定时器基线（回环链路无定时器，故销毁后为 0） */
const TURN_TIMEOUT_MS = 1000;

/** 对手构建数据基准（beforeEach 用它复位 build；宠物用例基于它改写召唤职业形状） */
const PEER_BUILD_BASE: NonNullable<NetCharacterSnapshot['build']> = {
  raceId: 'human',
  classId: 'mage',
  level: 12,
  potionStats: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
  allocatedStats: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
  bonusStats: {},
  equipmentSlots: [],
  mountChoices: [null, null],
  talentAllocations: {}
};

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
  skillIds: ['skill-fireball'],
  // N6：对战开局要过面板复算；复算器在本文件被替身接管，build 内容只需形状合法
  build: PEER_BUILD_BASE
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
async function createHostHarness(
  linkOptions: NetLoopbackOptions = {},
  mode: NetRoomMode = 'coop'
) {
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

  const invite = await room.createRoom({ nick: HOST_NICK, mode, rules: { turnTimeoutMs: TURN_TIMEOUT_MS } });
  const signal = await pair.responder.createResponderSignal({ sdp: 'offer-sdp', ice: [] });
  const accepted = await room.acceptAnswer(
    invite.id,
    encodeConnectCode({
      k: 'answer',
      v: NET_PROTOCOL_VERSION,
      room: room.roomId,
      mode,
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
    mode,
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
  async function addPeer(peerId: string, nick: string, spectator = false): Promise<NetEnvelope[]> {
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
        mode,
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
            mode,
            peerId,
            nick,
            maxMembers: 4,
            rules: { ...NET_DEFAULT_RULES },
            character: { ...PEER_CHARACTER, name: nick },
            ...(spectator ? { spectator: true as const } : {})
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
  combatView.remoteEnemyUnits = [];
  // N6 余项：build 基准复位（宠物用例会就地改写召唤职业形状，不得跨用例残留）
  PEER_CHARACTER.build = { ...PEER_BUILD_BASE };
  combatView.remotePetUnits = [];
  combatView.clearRemotePets.mockReset();
  combatView.findRemotePetUnitByPeer.mockReset();
  combatView.findRemotePetUnitByPeer.mockImplementation(() => undefined);
  combatView.getRemotePetResummonCooldown.mockReset();
  combatView.getRemotePetResummonCooldown.mockImplementation(() => 0);
  combatView.summonRemotePet.mockReset();
  combatView.summonRemotePet.mockImplementation(() => ({ success: true, message: '召唤成功' }));
  combatView.finishRemoteEnemyTurn.mockReset();
  combatView.finishRemoteEnemyTurn.mockImplementation(() => ({ success: true, message: '' }));
  // N6 收尾：协作召唤成立时收队友回合 / 离房摘宠
  combatView.finishRemotePartyTurn.mockReset();
  combatView.finishRemotePartyTurn.mockImplementation(() => ({ success: true, message: '' }));
  combatView.removeRemotePetForOwnerExit.mockReset();
  combatView.removeRemotePetForOwnerExit.mockImplementation(() => true);

  combatView.setPartyUnits.mockReset();
  combatView.setPartyUnits.mockImplementation((units: CombatPartyUnit[]) => {
    combatView.partyUnits = units;
  });
  combatView.applyRemotePartyAction.mockReset();
  combatView.applyRemotePartyAction.mockImplementation(() => ({ success: true, messages: [] as string[] }));
  // N5：远控集合的写入要真正落到视图上，`beginDuelTurn` / `NET_PEER_LEFT` 都按它反查对手
  combatView.setRemoteEnemyUnits.mockReset();
  combatView.setRemoteEnemyUnits.mockImplementation(
    (units: { enemyId: string; peerId: string; mana: number; maxMana: number }[]) => {
      combatView.remoteEnemyUnits = units;
    }
  );
  combatView.applyRemoteEnemyAction.mockReset();
  combatView.applyRemoteEnemyAction.mockImplementation(() => ({ success: true, message: '' }));
  combatView.defendForRemoteEnemyTimeout.mockReset();
  combatView.startCombat.mockReset();
  combatView.startCombat.mockImplementation(async () => {
    combatView.state = 'fighting';
  });
  combatView.playerAction.mockReset();
  // N6：投降 / 判负入口（调用记录不跨用例残留）
  combatView.endCombat.mockReset();
  combatView.endCombat.mockImplementation(async () => {});
  // N6：面板复算器复位为「放行并透传声明值」
  panelVerifyView.verifyDuelPanel.mockReset();
  panelVerifyView.verifyDuelPanel.mockImplementation(
    (snapshot: { stats: unknown; attributes: unknown }) => ({
      ok: true as const,
      stats: snapshot.stats,
      attributes: snapshot.attributes
    })
  );
  enemyStoreView.registerEnemyInstance.mockReset();
  enemyStoreView.registerEnemyInstance.mockImplementation(() => true);
});

afterEach(() => {
  // 收掉本用例创建的运行时：留活的 watch/定时器会渗进下一个用例的微任务窗口
  // （N6 的房主回合时限让泄漏从「多发一帧快照」升级为「多挂一个代打定时器」）
  getActiveNetHostRuntime()?.dispose();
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

    // N5：线格式新增 actorId / targetId，供对战客侧按行动者判视角侧向（不解析文案）
    expect(framesOf('combat_log').map(entry => entry.payload)).toEqual([
      {
        battleLogId: 'log-1',
        turn: 1,
        type: 'damage',
        message: '造成 10 点伤害',
        timestamp: EPOCH,
        actorId: PEER_UNIT,
        targetId: undefined
      },
      {
        battleLogId: 'log-2',
        turn: 1,
        type: 'damage',
        message: '治疗 5 点',
        timestamp: EPOCH,
        actorId: PEER_UNIT,
        targetId: undefined
      }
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

// ============================================================================
// 对战（N5）
// ============================================================================

/** 对手在房主引擎里的化身单位 ID（与 `roomStore.avatarUnitId` 同一单源） */
const AVATAR_UNIT = `${NET_AVATAR_UNIT_PREFIX}${PEER_ID}`;

describe('net/hostRuntime 对战（N5）', () => {
  /** 对战房夹具（pvp 模式建房，容量 2，一名对手即满员）+ 战绩落库 spy */
  async function createDuelHarness() {
    const harness = await createHostHarness({}, 'pvp');
    // 战绩走真实 log store，本组用例只关心「记了哪条中文文案」，不落库
    const recordSpy = vi
      .spyOn(useLogStore(), 'addLogEntry')
      .mockImplementation(() => Promise.resolve());
    return { ...harness, recordSpy };
  }

  it('开局链：注册化身 → 先登记远控单位再开战 → 下发 duel_start（零奖励、空战利品池）', async () => {
    const { lastOf } = await createDuelHarness();
    const order: string[] = [];
    enemyStoreView.registerEnemyInstance.mockImplementation(() => {
      order.push('register');
      return true;
    });
    combatView.setRemoteEnemyUnits.mockImplementation(units => {
      order.push('remote');
      combatView.remoteEnemyUnits = units;
    });
    combatView.startCombat.mockImplementation(async () => {
      order.push('start');
      combatView.state = 'fighting';
    });
    const runtime = createNetHostRuntime();

    const result = await runtime.startDuel();

    expect(result.ok).toBe(true);
    const avatar = enemyStoreView.registerEnemyInstance.mock.calls[0]?.[0];
    expect(avatar).toMatchObject({
      id: AVATAR_UNIT,
      name: '对手·队友',
      dataId: '',
      level: 12,
      hp: 60,
      maxHp: 60,
      expReward: 0,
      goldReward: 0,
      attackType: 'magical',
      skillPool: ['skill-fireball']
    });
    expect(combatView.setRemoteEnemyUnits).toHaveBeenCalledWith([
      { enemyId: AVATAR_UNIT, peerId: PEER_ID, mana: 120, maxMana: 120 }
    ]);
    // 顺序不可调：先攻序建好后才发现该单位不是远控单位，它就会按怪物 AI 自己出招
    expect(order).toEqual(['register', 'remote', 'start']);
    expect(combatView.startCombat).toHaveBeenCalledWith([avatar], { lootPool: null, noRewards: true });
    expect(lastOf('duel_start')?.payload).toMatchObject({
      combatId: 'combat-1',
      myUnitId: AVATAR_UNIT,
      opponentName: HOST_NICK,
      opponentLevel: 20,
      consumablesDisabled: true,
      skillIds: ['skill-fireball']
    });
  });

  it('开局门禁：协作房点「开始对战」中文拒绝且不开战', async () => {
    await createHostHarness();
    const runtime = createNetHostRuntime();

    const result = await runtime.startDuel();

    expect(result).toEqual({ ok: false, message: '当前房间不是对战房间' });
    expect(combatView.startCombat).not.toHaveBeenCalled();
  });

  it('对战房间里客侧只以敌方化身存在：队友位恒空', async () => {
    await createDuelHarness();

    createNetHostRuntime();

    expect(combatView.setPartyUnits).toHaveBeenCalledWith([]);
    expect(combatView.partyUnits).toEqual([]);
  });

  it('轮到化身：等待远程意图，超时按防御代打', async () => {
    const { room } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = AVATAR_UNIT;

    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });

    expect(combatView.defendForRemoteEnemyTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledWith(AVATAR_UNIT);
  });

  it('化身意图命中：交给远控执行层且不再代打，客侧 targetId 被丢弃', async () => {
    const { room, sendUp } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = AVATAR_UNIT;
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'attack', targetId: '伪目标' } as never);
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);

    // 目标由房主侧单点决定，不采信客侧 targetId（否则等于给对手一个作弊位）
    expect(combatView.applyRemoteEnemyAction).toHaveBeenCalledWith(AVATAR_UNIT, {
      unitId: AVATAR_UNIT,
      kind: 'attack'
    });
    expect(combatView.applyRemoteEnemyAction).toHaveBeenCalledTimes(1);
    expect(combatView.defendForRemoteEnemyTimeout).not.toHaveBeenCalled();
  });

  it('不是化身的回合时回执 not_your_turn，引擎一次也不执行', async () => {
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = 'player';

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'defend' });

    expect(combatView.applyRemoteEnemyAction).not.toHaveBeenCalled();
    expect(lastOf('intent_reject')?.payload.code).toBe('not_your_turn');
  });

  it('v1 禁用消耗品：item 意图回执 illegal_intent', async () => {
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = AVATAR_UNIT;
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'item', itemId: 'potion' } as never);

    expect(combatView.applyRemoteEnemyAction).not.toHaveBeenCalled();
    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
  });

  it('对手已判掉线：轮到化身立即代打防御，不挂满回合时限', async () => {
    const { room } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    const peer = room.members.find(m => m.peerId === PEER_ID);
    if (!peer) throw new Error('缺少对手条目');
    peer.connectionState = 'disconnected';
    const beatsBefore = vi.getTimerCount();

    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });

    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledWith(AVATAR_UNIT);
    expect(vi.getTimerCount()).toBe(beatsBefore);
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(1);
  });

  it('对局结束：零收益结算一帧不发，改发 duel_result 并记战绩、清远控集合', async () => {
    const { framesOf, recordSpy } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.combatResult = 'victory';

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    // 锁死用例：对战绝不走 `combat_settlement`。照协作路径发一条 0 收益结算，
    // 客侧会照跑一次 persistCharacter 并把镜像置成「有结算」→ 无意义写档 + 「已到账」谎报
    expect(framesOf('combat_settlement')).toHaveLength(0);
    expect(framesOf('duel_result').map(frame => frame.payload)).toEqual([{ combatId: 'combat-1', outcome: 'win' }]);
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: '对战战胜了 队友（本局不计收益）' })
    );
    expect(combatView.setRemoteEnemyUnits).toHaveBeenLastCalledWith([]);
    // 对局标记已复位：同一运行时可干净地再开一局（不会沿用上一局的对手与中断标记）
    combatView.state = 'idle';
    expect(await runtime.startDuel()).toEqual({ ok: true });
  });

  it('对手离席：按中断收场（脱离战斗、不下发结果、记中断战绩）', async () => {
    const { framesOf, recordSpy } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();

    eventBus.emit(GameEvents.NET_PEER_LEFT, { peerId: PEER_ID });
    combatView.combatResult = 'fled';
    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'fled' });

    expect(combatView.playerAction).toHaveBeenCalledWith({ type: 'flee' });
    expect(framesOf('duel_result')).toHaveLength(0);
    expect(framesOf('combat_settlement')).toHaveLength(0);
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: '与 队友 的对战因对方离开而中断（本局不计收益）' })
    );
  });

  // ==================== 对局规则（N6：时限判负 / 投降 / 等级带） ====================

  /** 把替身引擎的回合归属挪到指定一侧并推进先攻轮次（驱动 hostRuntime 的回合 watch） */
  async function moveTurn(to: 'player' | 'foe'): Promise<void> {
    combatView.turn = to === 'player' ? 'player' : 'remote';
    combatView.currentTurnUnitId = to === 'player' ? 'player' : AVATAR_UNIT;
    combatView.turnCount += 1;
    await flushPromises();
  }

  it('化身连续第 2 次超时：直接判客侧负（不再代打），结束原因随结果与战绩透出', async () => {
    const { room, lastOf, recordSpy } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = AVATAR_UNIT;

    // 第 1 次超时：强制防御代打
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(1);
    expect(combatView.endCombat).not.toHaveBeenCalled();

    // 第 2 次连续超时：判负收场，不再防御
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(1);
    expect(combatView.endCombat).toHaveBeenCalledWith('victory');

    combatView.combatResult = 'victory';
    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });
    expect(lastOf('duel_result')?.payload).toMatchObject({
      combatId: 'combat-1',
      outcome: 'win',
      reason: '客方连续两次回合超时判负'
    });
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: '对战战胜了 队友（客方连续两次回合超时判负，本局不计收益）'
      })
    );
  });

  it('化身中途正常行动清零连击：下一次超时仍是防御代打而非判负', async () => {
    const { room, sendUp } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = AVATAR_UNIT;

    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(1);

    // 正常行动一回（意图受理即清零连击）
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'defend' });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(1);

    // 再超时：连击从 0 起算 → 仍是防御，不判负
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(2);
    expect(combatView.endCombat).not.toHaveBeenCalled();
  });

  it('掉线代打防御不计超时连击', async () => {
    const { room } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    const peer = room.members.find(m => m.peerId === PEER_ID);
    if (!peer) throw new Error('缺少对手条目');
    combatView.currentTurnUnitId = AVATAR_UNIT;

    peer.connectionState = 'disconnected';
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    peer.connectionState = 'connected';
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);

    // 掉线代打一次 + 超时一次 = 连击只数到 1 → 防御而非判负
    expect(combatView.defendForRemoteEnemyTimeout).toHaveBeenCalledTimes(2);
    expect(combatView.endCombat).not.toHaveBeenCalled();
  });

  it('房主自己回合同受时限：第 1 次强制防御、连续第 2 次判己方负', async () => {
    const { room, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();

    // 回合落到房主 → 武装时限
    await moveTurn('player');
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.playerAction).toHaveBeenCalledWith({ type: 'defend' });
    expect(combatView.endCombat).not.toHaveBeenCalled();

    // 回合去对手侧再回来 → 重新武装；第 2 次连续超时 → 判己方负
    await moveTurn('foe');
    await moveTurn('player');
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.playerAction).toHaveBeenCalledTimes(1);
    expect(combatView.endCombat).toHaveBeenCalledWith('defeat');

    combatView.combatResult = 'defeat';
    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'defeat' });
    expect(lastOf('duel_result')?.payload).toMatchObject({
      outcome: 'lose',
      reason: '房主连续两次回合超时判负'
    });
  });

  it('房主在时限内正常行动清零连击：下一次超时仍是强制防御而非判负', async () => {
    const { room } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();

    await moveTurn('player');
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.playerAction).toHaveBeenCalledTimes(1);

    // 回合去对手侧（强制防御后引擎推进轮次，连击保留），再回来重新武装，
    // 然后在时限内正常行动离开房主回合 → 连击清零
    await moveTurn('foe');
    await moveTurn('player');
    await moveTurn('foe');
    await moveTurn('player');
    vi.advanceTimersByTime(room.rules.turnTimeoutMs);
    expect(combatView.playerAction).toHaveBeenCalledTimes(2);
    expect(combatView.endCombat).not.toHaveBeenCalled();
  });

  it('协作房间的房主回合永不挂时限（单机协作零侵入）', async () => {
    const { room } = await createHostHarness();
    createNetHostRuntime();
    combatView.state = 'fighting';
    const beatsBefore = vi.getTimerCount();

    await moveTurn('player');
    expect(vi.getTimerCount()).toBe(beatsBefore);
    vi.advanceTimersByTime(room.rules.turnTimeoutMs * 3);
    expect(combatView.playerAction).not.toHaveBeenCalled();
    expect(combatView.endCombat).not.toHaveBeenCalled();
  });

  it('客侧投降：非自己回合也受理，房主视角判胜并带原因下发', async () => {
    const { sendUp, lastOf, recordSpy } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.currentTurnUnitId = 'player'; // 刻意停在房主回合：投降不受回合门禁限制

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'surrender' });

    expect(lastOf('intent_reject')).toBeUndefined();
    expect(combatView.endCombat).toHaveBeenCalledWith('victory');
    expect(combatView.applyRemoteEnemyAction).not.toHaveBeenCalled();

    combatView.combatResult = 'victory';
    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });
    expect(lastOf('duel_result')?.payload).toMatchObject({ outcome: 'win', reason: '客方投降' });
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: '对战战胜了 队友（客方投降，本局不计收益）' })
    );
  });

  it('投降门禁：unitId 冒充他人拒 not_member、不在对局中拒 illegal_intent', async () => {
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();

    // 运行时在、对局不在（尚未开局）：无对局态 → illegal_intent
    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'surrender' });
    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');

    await runtime.startDuel();
    sendUp('intent', { unitId: 'party:伪单位', kind: 'surrender' });
    expect(lastOf('intent_reject')?.payload.code).toBe('not_member');
    expect(combatView.endCombat).not.toHaveBeenCalled();
  });

  it('房主本地投降：确定生效走 endCombat 而非概率制 flee', async () => {
    const { lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();

    // 未开局 → 不成立，按钮侧不该有任何动作
    expect(runtime.forfeitDuel()).toBe(false);
    expect(combatView.endCombat).not.toHaveBeenCalled();

    await runtime.startDuel();
    expect(runtime.forfeitDuel()).toBe(true);
    expect(combatView.endCombat).toHaveBeenCalledWith('defeat');
    // 绝不复用 flee（那是按敏捷概率成功的，投降必须确定生效）
    expect(combatView.playerAction).not.toHaveBeenCalled();

    combatView.combatResult = 'defeat';
    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'defeat' });
    expect(lastOf('duel_result')?.payload).toMatchObject({ outcome: 'lose', reason: '房主投降' });
    // 收场后不可重复投降
    expect(runtime.forfeitDuel()).toBe(false);
  });

  it('等级带拒入：超过规则位 ±N 不开战（0=不校验照常放行）', async () => {
    const { room } = await createDuelHarness();
    room.rules.levelBand = 3; // 房主 20 级 vs 对手 12 级，差 8 > 3
    const runtime = createNetHostRuntime();

    const result = await runtime.startDuel();

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('±3');
    expect(combatView.startCombat).not.toHaveBeenCalled();
    expect(enemyStoreView.registerEnemyInstance).not.toHaveBeenCalled();
  });

  // ==================== 面板复算（N6） ====================

  it('面板复算：未上报构建数据 → 中文拒开且不开战', async () => {
    const { room } = await createDuelHarness();
    const peer = room.members.find(m => m.peerId === PEER_ID);
    if (!peer) throw new Error('缺少对手条目');
    peer.character = { ...PEER_CHARACTER, build: undefined };
    const runtime = createNetHostRuntime();

    const result = await runtime.startDuel();

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('原始构建数据');
    expect(combatView.startCombat).not.toHaveBeenCalled();
    // 数据都没带，复算器根本不该被调用
    expect(panelVerifyView.verifyDuelPanel).not.toHaveBeenCalled();
  });

  it('面板复算：校验不过 → 中文原因透到按钮旁，不开战不注册化身', async () => {
    await createDuelHarness();
    panelVerifyView.verifyDuelPanel.mockImplementationOnce(() => ({
      ok: false as const,
      reason: '对手六维与构建数据不符（int：声明 99，复算 18）'
    }));
    const runtime = createNetHostRuntime();

    const result = await runtime.startDuel();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('面板复算未通过');
      expect(result.message).toContain('声明 99');
    }
    expect(enemyStoreView.registerEnemyInstance).not.toHaveBeenCalled();
    expect(combatView.startCombat).not.toHaveBeenCalled();
  });

  it('面板复算：通过后化身数值采用房主复算值（声明值作废，8.3 第 3 条）', async () => {
    await createDuelHarness();
    panelVerifyView.verifyDuelPanel.mockImplementationOnce(() => ({
      ok: true as const,
      stats: { ...PEER_CHARACTER.stats, int: 10 },
      attributes: { ...PEER_CHARACTER.attributes, maxHp: 77, magicAttack: 60 }
    }));
    const runtime = createNetHostRuntime();

    const result = await runtime.startDuel();

    expect(result.ok).toBe(true);
    const avatar = enemyStoreView.registerEnemyInstance.mock.calls[0]?.[0];
    // 60 是声明值、77 是复算值：喂进化身的必须是后者
    expect(avatar).toMatchObject({ hp: 77, maxHp: 77, magicAttack: 60, attackType: 'magical' });
  });

  it('销毁时清空远控集合与对局标记（下一场 PvE 不残留对战痕迹）', async () => {
    await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.setRemoteEnemyUnits.mockClear();

    runtime.dispose();
    runtime.dispose();

    expect(combatView.setRemoteEnemyUnits).toHaveBeenCalledTimes(1);
    expect(combatView.remoteEnemyUnits).toEqual([]);
    // N6 余项：宠物注册表/冷却同批收口
    expect(combatView.clearRemotePets).toHaveBeenCalled();
  });
});

// ============================================================================
// 客侧宠物召唤（N6 余项：客侧宠物并入房主引擎）
// ============================================================================

/** 客侧宠物的敌人单位 ID（与 hostRuntime.petUnitId 同一单源口径） */
const PET_UNIT = `net-pet:${PEER_ID}`;

describe('net/hostRuntime 客侧宠物召唤（N6 余项）', () => {
  /** 对战房夹具 + 战绩落库 spy（与 N5 组同一套路，describe 作用域独立故就地重建） */
  async function createDuelHarness() {
    const harness = await createHostHarness({}, 'pvp');
    const recordSpy = vi
      .spyOn(useLogStore(), 'addLogEntry')
      .mockImplementation(() => Promise.resolve());
    return { ...harness, recordSpy };
  }

  /**
   * 武装术士宠物对局：声明构建带宠物 + 复算器输出第五道归一化数据
   *
   * 必须在 `createDuelHarness` **之前**调用——hello 报文在夹具内即序列化，
   * 夹具建好之后再改 `PEER_CHARACTER.build` 就来不及了。
   */
  function armWarlockPet(): void {
    PEER_CHARACTER.build = {
      ...PEER_BUILD_BASE,
      classId: 'warlock',
      pet: { unlockedPets: ['imp'], growth: [{ petId: 'imp', bonusLevel: 2, affinity: 50 }] }
    };
    panelVerifyView.verifyDuelPanel.mockImplementation(
      (snapshot: { stats: unknown; attributes: unknown }) => ({
        ok: true as const,
        stats: snapshot.stats,
        attributes: snapshot.attributes,
        pet: {
          owner: 'warlock',
          unlockedPets: ['imp'],
          growthByPetId: { imp: { exp: 0, bonusLevel: 2, affinity: 50 } }
        }
      })
    );
  }

  /** 开局进入「轮到化身」态（召唤门禁的回合归属前提） */
  async function duelToFoeTurn(runtime: ReturnType<typeof createNetHostRuntime>): Promise<void> {
    await runtime.startDuel();
    combatView.currentTurnUnitId = AVATAR_UNIT;
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });
  }

  it('召唤成立链：现场实例化（等级=主人+养成）→ 注册敌人实例 → 引擎落地 → 收回合', async () => {
    armWarlockPet();
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    expect(await runtime.startDuel()).toEqual({ ok: true });
    // 开局即整体重置宠物状态（上一局残影不带入）
    expect(combatView.clearRemotePets).toHaveBeenCalled();
    combatView.currentTurnUnitId = AVATAR_UNIT;
    eventBus.emit(GameEvents.NET_ENEMY_TURN, { unitId: AVATAR_UNIT });

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'imp' } as never);

    // 化身先注册、宠物随后：第二个注册实例就是宠物实体
    const petEnemy = enemyStoreView.registerEnemyInstance.mock.calls[1]?.[0];
    expect(petEnemy).toMatchObject({
      id: PET_UNIT,
      name: '宠物·imp·对手·队友',
      dataId: '',
      icon: 'game-icons:imp',
      level: 14, // 主人 12 + 养成 bonusLevel 2（召唤时现场推导，不预建）
      hp: 66,
      maxHp: 66,
      expReward: 0,
      goldReward: 0,
      skillPool: [],
      dodgeChance: 0,
      attackType: 'magical',
      critChance: 10
    });
    expect(combatView.summonRemotePet).toHaveBeenCalledWith(
      expect.objectContaining({
        enemyId: PET_UNIT,
        peerId: PEER_ID,
        avatarEnemyId: AVATAR_UNIT,
        petId: 'imp',
        owner: 'warlock',
        attackBonus: 20,
        damageType: 'magical',
        petDamageMultiplier: 0.25
      })
    );
    // 召唤占回合：收掉化身回合（判定+推进），且不再挂超时代打
    expect(combatView.finishRemoteEnemyTurn).toHaveBeenCalledWith(AVATAR_UNIT);
    expect(lastOf('intent_reject')).toBeUndefined();
    vi.advanceTimersByTime(10_000);
    expect(combatView.defendForRemoteEnemyTimeout).not.toHaveBeenCalled();
    // 幂等令牌已清：同一回合的第二条意图按 not_your_turn 拒（召唤就是本回合的行动）
    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'defend' });
    expect(lastOf('intent_reject')?.payload.code).toBe('not_your_turn');
  });

  it('门禁②petId 不在解锁集：illegal_intent 且回合保留（可改走防御）', async () => {
    armWarlockPet();
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await duelToFoeTurn(runtime);

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'voidwalker' } as never);

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(combatView.summonRemotePet).not.toHaveBeenCalled();
    // 注册数不变：门禁在实例化之前，非法召唤连敌库都不该碰
    expect(enemyStoreView.registerEnemyInstance).toHaveBeenCalledTimes(1);
    // 合法拒绝保留回合：防御仍能正常受理（对比普意图「先消费回合再执行」的差异点）
    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'defend' });
    expect(combatView.applyRemoteEnemyAction).toHaveBeenCalledTimes(1);
  });

  it('门禁③已有存活宠物：拒且不动引擎', async () => {
    armWarlockPet();
    combatView.findRemotePetUnitByPeer.mockImplementation(() => ({ enemyId: PET_UNIT, peerId: PEER_ID }));
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await duelToFoeTurn(runtime);

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(combatView.summonRemotePet).not.toHaveBeenCalled();
    expect(combatView.finishRemoteEnemyTurn).not.toHaveBeenCalled();
  });

  it('门禁④重召冷却未清：拒且回合保留', async () => {
    armWarlockPet();
    combatView.getRemotePetResummonCooldown.mockImplementation(() => 2);
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await duelToFoeTurn(runtime);

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(combatView.summonRemotePet).not.toHaveBeenCalled();
    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'attack' });
    expect(combatView.applyRemoteEnemyAction).toHaveBeenCalledTimes(1);
  });

  it('门禁①非召唤职业（无宠物上下文）：summon 直接拒', async () => {
    // 不调 armWarlockPet：默认 mage 构建、复算器不带 pet 通道
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await duelToFoeTurn(runtime);

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(enemyStoreView.registerEnemyInstance).toHaveBeenCalledTimes(1);
  });

  it('引擎拒绝落地：回滚刚注册的宠物实例，不给敌库留幽灵', async () => {
    armWarlockPet();
    combatView.summonRemotePet.mockImplementation(() => ({ success: false, message: '当前不在战斗中' }));
    const { sendUp, lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await duelToFoeTurn(runtime);

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(enemyStoreView.deleteEnemy).toHaveBeenCalledWith(PET_UNIT);
    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(combatView.finishRemoteEnemyTurn).not.toHaveBeenCalled();
  });

  it('对局收场清空宠物注册表与冷却（离局不留残影）', async () => {
    armWarlockPet();
    const { sendUp } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await duelToFoeTurn(runtime);
    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'summon', petId: 'imp' } as never);
    expect(combatView.summonRemotePet).toHaveBeenCalledTimes(1);
    combatView.clearRemotePets.mockClear();

    combatView.combatResult = 'victory';
    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    expect(combatView.clearRemotePets).toHaveBeenCalledTimes(1);
  });

  it('快照投影：宠物条目带 ownerPeerId，化身仍走 mana/level 通道（客侧归类锚点）', async () => {
    armWarlockPet();
    const { lastOf } = await createDuelHarness();
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    combatView.remotePetUnits = [{ enemyId: PET_UNIT, peerId: PEER_ID }];
    combatView.enemies = [
      { id: AVATAR_UNIT, name: '对手·队友', icon: 'game-icons:duel', hp: 40, maxHp: 60 },
      { id: PET_UNIT, name: '小鬼·对手·队友', icon: 'game-icons:imp', hp: 30, maxHp: 66 }
    ] as never;

    // 迟入追平同款单点补发：直接拿到当前帧快照
    eventBus.emit(GameEvents.NET_PEER_CONNECTED, { peerId: PEER_ID });

    const snap = lastOf('combat_snapshot');
    const petState = snap?.payload.enemies.find(entry => entry.id === PET_UNIT);
    expect(petState?.pet).toEqual({ ownerPeerId: PEER_ID });
    expect(petState?.alive).toBe(true);
    const avatarState = snap?.payload.enemies.find(entry => entry.id === AVATAR_UNIT);
    expect(avatarState?.mana).toBeDefined();
    expect(avatarState?.pet).toBeUndefined();
  });
});

// ============================================================================
// 观战席位（N6 余项：只读、不算人、结果按房主视角下发）
// ============================================================================

describe('net/hostRuntime 协作客侧宠物（N6 收尾）', () => {
  /**
   * 武装协作术士宠物：构建声明 + 第五道结构校验放行
   *
   * 与对战的 `armWarlockPet` 同一形状，差别在协作路径直接调 `verifyPetBuild`
   * （不做四道面板复算，队友数值按自报采信），因此这里只改宠物道替身。
   * 必须在 `createHostHarness` **之前**调用——hello 报文在夹具内即序列化。
   */
  function armCoopPet(): void {
    PEER_CHARACTER.build = {
      ...PEER_BUILD_BASE,
      classId: 'warlock',
      pet: { unlockedPets: ['imp'], growth: [{ petId: 'imp', bonusLevel: 2, affinity: 50 }] }
    };
    panelVerifyView.verifyPetBuild.mockImplementation(() => ({
      ok: true as const,
      pet: {
        owner: 'warlock',
        unlockedPets: ['imp'],
        growthByPetId: { imp: { exp: 0, bonusLevel: 2, affinity: 50 } }
      }
    }));
  }

  it('召唤成立链：派生自报面板 → 注册友方实例（名称不带「对手」）→ 引擎落地 → 收队友回合', async () => {
    armCoopPet();
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;
    // 替身代真实引擎收口回合：召唤成立即把先攻推进到下一位（协作没有对战那条
    // `awaitingUnitId` 幂等闸，回合归属的唯一权威就是 `currentTurnUnitId`）
    combatView.finishRemotePartyTurn.mockImplementationOnce(() => {
      combatView.currentTurnUnitId = 'player';
      return { success: true, message: '' };
    });

    sendUp('intent', { unitId: PEER_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(enemyStoreView.registerEnemyInstance).toHaveBeenCalledTimes(1);
    expect(enemyStoreView.registerEnemyInstance.mock.calls[0]?.[0]).toMatchObject({
      id: PET_UNIT,
      name: '宠物·imp·队友',
      dataId: '',
      level: 14, // 自报等级 12 + 养成 bonusLevel 2
      attackType: 'magical',
      critChance: 10,
      expReward: 0,
      drops: []
    });
    expect(combatView.summonRemotePet).toHaveBeenCalledWith(
      expect.objectContaining({
        enemyId: PET_UNIT,
        peerId: PEER_ID,
        avatarEnemyId: PEER_UNIT, // 主人是玩家侧队友单位（对战此处是化身 ID）
        petId: 'imp',
        owner: 'warlock',
        attackBonus: 20,
        damageType: 'magical',
        petDamageMultiplier: 0.25,
        side: 'friendly',
        ownerName: '队友'
      })
    );
    // 召唤占队友回合：收掉该顺位（无 skip 日志），且同一回合的第二条意图按 not_your_turn 拒
    expect(combatView.finishRemotePartyTurn).toHaveBeenCalledWith(PEER_UNIT);
    expect(lastOf('intent_reject')).toBeUndefined();
    sendUp('intent', { unitId: PEER_UNIT, kind: 'defend' });
    expect(lastOf('intent_reject')?.payload.code).toBe('not_your_turn');
    expect(combatView.applyRemotePartyAction).not.toHaveBeenCalled();
  });

  it('第五道不过（非召唤职业带宠 / 跨职业）：拒且回合保留', async () => {
    armCoopPet();
    panelVerifyView.verifyPetBuild.mockImplementation(() => ({ ok: false as const, reason: '跨职业' }));
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;

    sendUp('intent', { unitId: PEER_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(enemyStoreView.registerEnemyInstance).not.toHaveBeenCalled();
    expect(combatView.finishRemotePartyTurn).not.toHaveBeenCalled();
    // 合法拒绝保留回合：防御仍能受理
    sendUp('intent', { unitId: PEER_UNIT, kind: 'defend' });
    expect(combatView.applyRemotePartyAction).toHaveBeenCalledTimes(1);
  });

  it('petId 不在解锁集：拒且不碰敌库，回合保留', async () => {
    armCoopPet();
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;

    sendUp('intent', { unitId: PEER_UNIT, kind: 'summon', petId: 'voidwalker' } as never);

    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(enemyStoreView.registerEnemyInstance).not.toHaveBeenCalled();
    expect(combatView.summonRemotePet).not.toHaveBeenCalled();
  });

  it('构建缺失 / 非召唤职业（pet 为 null）/ 已有存活宠 / 冷却未清：逐个拒', async () => {
    /** 每轮各建一套夹具并即时释放运行时（成员表与回合态互不污染） */
    async function rejectOnce(prepare: () => void): Promise<void> {
      prepare();
      const { sendUp, lastOf } = await createHostHarness();
      const runtime = createNetHostRuntime();
      combatView.currentTurnUnitId = PEER_UNIT;

      sendUp('intent', { unitId: PEER_UNIT, kind: 'summon', petId: 'imp' } as never);

      expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
      expect(combatView.summonRemotePet).not.toHaveBeenCalled();
      runtime.dispose();
    }

    // 构建缺失（队友未上报原始构建数据）
    await rejectOnce(() => { PEER_CHARACTER.build = undefined; });
    // 第五道放行但无宠物：非召唤职业
    await rejectOnce(() => {
      armCoopPet();
      panelVerifyView.verifyPetBuild.mockImplementation(() => ({ ok: true as const, pet: null }));
    });
    // 已有存活宠（v1 一人一宠）
    await rejectOnce(() => {
      armCoopPet();
      combatView.findRemotePetUnitByPeer.mockImplementationOnce(() => ({ enemyId: PET_UNIT, peerId: PEER_ID }));
    });
    // 重召冷却未清
    await rejectOnce(() => {
      armCoopPet();
      combatView.getRemotePetResummonCooldown.mockImplementationOnce(() => 2);
    });
  });

  it('引擎侧拒绝（不在战斗中等）：回滚刚注册的敌人实例', async () => {
    armCoopPet();
    combatView.summonRemotePet.mockImplementationOnce(() => ({ success: false, message: '当前不在战斗中' }));
    const { sendUp, lastOf } = await createHostHarness();
    createNetHostRuntime();
    combatView.currentTurnUnitId = PEER_UNIT;

    sendUp('intent', { unitId: PEER_UNIT, kind: 'summon', petId: 'imp' } as never);

    expect(enemyStoreView.deleteEnemy).toHaveBeenCalledWith(PET_UNIT);
    expect(lastOf('intent_reject')?.payload.code).toBe('illegal_intent');
    expect(combatView.finishRemotePartyTurn).not.toHaveBeenCalled();
  });

  it('队友携宠离房：摘宠收口（无冷却、无对局语义）', async () => {
    await createHostHarness();
    const runtime = createNetHostRuntime();
    combatView.removeRemotePetForOwnerExit.mockClear();

    eventBus.emit(GameEvents.NET_PEER_LEFT, { peerId: PEER_ID });

    expect(combatView.removeRemotePetForOwnerExit).toHaveBeenCalledWith(PEER_ID);
    runtime.dispose();
  });
});

describe('net/hostRuntime 观战席位（N6 余项）', () => {
  it('观战者的战斗意图显式拒 read_only，引擎一次也不执行（协作）', async () => {
    const { sendUp, lastOf, addPeer } = await createHostHarness();
    createNetHostRuntime();
    await addPeer('peer-spec', '观战甲', true);
    combatView.state = 'fighting';

    sendUp('intent', { unitId: 'party:peer-spec', kind: 'defend' }, 'peer-spec');

    expect(lastOf('intent_reject')?.payload.code).toBe('read_only');
    expect(combatView.applyRemotePartyAction).not.toHaveBeenCalled();
  });

  it('对战房里观战意图同样拒 read_only，而不是误导性的 not_your_turn', async () => {
    const { sendUp, lastOf, addPeer } = await createHostHarness({}, 'pvp');
    const runtime = createNetHostRuntime();
    await runtime.startDuel();
    await addPeer('peer-spec', '观战甲', true);
    combatView.currentTurnUnitId = 'player';

    sendUp('intent', { unitId: AVATAR_UNIT, kind: 'defend' }, 'peer-spec');

    expect(lastOf('intent_reject')?.payload.code).toBe('read_only');
    expect(combatView.applyRemoteEnemyAction).not.toHaveBeenCalled();
  });

  it('观战者不算人：在场时对战开局门禁与选手容量语义不变', async () => {
    const { room, addPeer } = await createHostHarness({}, 'pvp');
    const runtime = createNetHostRuntime();
    await addPeer('peer-spec', '观战甲', true);

    const result = await runtime.startDuel();

    // guestMembers 过滤观战 → 开局人数门禁仍视为「恰好 1 名对手」
    expect(result.ok).toBe(true);
    expect(room.spectatorCount).toBe(1);
    expect(room.guestMembers.map(m => m.peerId)).toEqual([PEER_ID]);
  });

  it('开局对观战者也发一帧 duel_start：空 myUnitId、空白名单、显式 spectator 位', async () => {
    const { framesOf, addPeer } = await createHostHarness({}, 'pvp');
    const runtime = createNetHostRuntime();
    await addPeer('peer-spec', '观战甲', true);

    await runtime.startDuel();

    const frames = framesOf('duel_start').map(frame => frame.payload);
    expect(frames).toHaveLength(2);
    // 两条链路的帧到达顺序不保证，按 spectator 位归位而不是按下标
    const spec = frames.find(frame => frame.spectator === true);
    const player = frames.find(frame => frame.spectator === undefined);
    expect(spec).toMatchObject({ combatId: 'combat-1', myUnitId: '', skillIds: [], opponentName: HOST_NICK });
    expect(player).toMatchObject({ myUnitId: AVATAR_UNIT, skillIds: ['skill-fireball'] });
  });

  it('对局结果同批下发观战帧：outcome 按房主视角原值，不取反', async () => {
    const { framesOf, addPeer } = await createHostHarness({}, 'pvp');
    vi.spyOn(useLogStore(), 'addLogEntry').mockImplementation(() => Promise.resolve());
    const runtime = createNetHostRuntime();
    await addPeer('peer-spec', '观战甲', true);
    await runtime.startDuel();
    combatView.combatResult = 'victory';

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });

    const results = framesOf('duel_result').map(frame => frame.payload);
    expect(results).toHaveLength(2);
    // 观战帧与选手帧同为房主视角（win=房主胜）：取反只发生在客侧选手运行时，观战端不得跟随
    expect(results.find(item => item.spectator === true)).toMatchObject({ combatId: 'combat-1', outcome: 'win' });
    expect(results.find(item => item.spectator === undefined)).toMatchObject({ outcome: 'win' });
  });

  it('逐人结算不发给观战：观战链路上一帧 combat_settlement 都没有（协作）', async () => {
    const { addPeer } = await createHostHarness();
    createNetHostRuntime();
    const specFrames = await addPeer('peer-spec', '观战甲', true);
    combatView.state = 'fighting';
    combatView.combatResult = 'victory';
    await flushPromises();

    eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });
    await flushPromises();

    expect(specFrames.filter(frame => frame.type === 'combat_settlement')).toHaveLength(0);
  });
});
