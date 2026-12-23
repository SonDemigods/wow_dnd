/**
 * @fileoverview 房主侧探索协作运行时（net/gridHostRuntime.ts）单元测试（N2 探索协作）
 *
 * 覆盖范围：
 * 1. 共享视图帧：进副本即推 `dungeon` 阶段并广播全量帧、本机镜像同步；未揭示格只透出
 *    `unknown`，隐藏格与视野外格不过网（隐藏内容不外泄守卫）；增量帧只带签名变化过的格子、
 *    位置每帧全量带；离副本回 `lobby` 并下行 `cleared` 帧
 * 2. 落点权威：队友首次入房 / 中途入房落点取房主当前位置并补发全量帧，
 *    `NET_PEER_LEFT` 移除落点并广播增量
 * 3. 意图裁决：非成员 / 房主不在副本 / 脏载荷 / 越界 / 非相邻 / 墙体 / 未揭示隐藏格 /
 *    已完成格 / 封印 Boss / 挂起战斗，逐条回执 `intent_reject` 且不落点、不揭示、不下发
 * 4. 收益口径：经验金币按在场人数 floor 均分、余数当场落房主的档；物品与伤害只记触发者；
 *    营地按「恢复至满」下发；逐人一份 `explore_event`（`owned` 区分归属与播报）；
 *    随机事件跨机复用同一条中文文案
 * 5. 房主本机移动经 `moveAsHost` 同样均分，物品留房主本机；未建房时等价于直接移动
 * 6. `dispose`：退订、清监听、镜像与播报清空、阶段回退（幂等）与模块级单例口径
 *
 * Mock 策略：探索 Store 用 `reactive` 替身（驱动运行时按引用监听 `grid`、按值监听位置与进度），
 * `isPassable` / `updateAccessibleCells` / 收益代理保持真实实现；角色、背包、地图用替身；
 * 房间走真实 Store + 内存回环链路，时间走假定时器，严禁真实网络与真实等待。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nextTick, reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createNetGridHostRuntime, getActiveNetGridHostRuntime } from '@/modules/net/gridHostRuntime';
import { useNetGridStore, type NetGridStoreInstance } from '@/modules/net/gridStore';
import { useNetRoomStore, type NetRoomStoreInstance } from '@/modules/net/roomStore';
import {
  createLoopbackPair,
  type NetLoopbackPair,
  type NetPeerSession,
  type NetSessionFactory
} from '@/modules/net/transport';
import { buildEnvelope, encodeConnectCode, encodeEnvelope } from '@/modules/net/protocol';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  NET_DEFAULT_RULES,
  NET_MAX_MEMBERS,
  NET_PROTOCOL_VERSION,
  type NetCellOutcomePayload,
  type NetCharacterSnapshot,
  type NetEnvelope,
  type NetExploreDeltaPayload,
  type NetExploreIntent,
  type NetExploreStatePayload,
  type NetHelloPayload,
  type NetMessageKind,
  type NetMessagePayloadMap
} from '@/modules/net/types';
import {
  getExplorationRewardSink,
  isPassable,
  updateAccessibleCells,
  type CellType,
  type ExplorationCell,
  type ExplorationRewardSink
} from '@/modules/exploration';
import type { WallSet } from '@/modules/exploration/types';

// ============================================================================
// 探索 Store 替身（必须响应式，否则驱动不了运行时里的 watch）
// ============================================================================

const GRID_W = 4;
const GRID_H = 3;
const AREA_ID = 'area-crypt';
const AREA_NAME = '幽暗地穴';
const HOST_NICK = '房主';
const TREASURE_ITEM = 'item-wolf-fang';
const TREASURE_ITEM_NAME = '狼牙';
/** 与真实宝箱格同量级的一格收益：25 经验 / 7 金币 / 物品 ×2（25、7 除 2 与 3 均不可整除，用于验余数归房主） */
const TREASURE_EXP = 25;
const TREASURE_GOLD = 7;
const TRAP_DAMAGE = 8;
const TRAP_DAMAGE_MOUNTED = 4;
const CAMP_HEAL = 40;
const CAMP_MANA = 20;

/** 运行时用到的探索 Store 面（字段与真实 Store 同名，动作换成可控替身） */
interface FakeExplorationStore {
  isExploring: boolean;
  currentAreaId: string | null;
  grid: ExplorationCell[][];
  playerPosition: { x: number; y: number };
  visitedCells: number;
  pendingBattleCell: { x: number; y: number; areaId: string | null } | null;
  bossSealBroken: boolean;
  revealGrid(x: number, y: number): Promise<boolean>;
  movePlayer(x: number, y: number): Promise<boolean>;
}

/** 角色面板替身（含收益代理会用到的只读探针） */
const characterView = reactive({
  hp: 60,
  maxHp: 100,
  mana: 20,
  maxMana: 50,
  character: { mountChoices: [null] as unknown[] },
  gainExp: vi.fn((_amount: number): Promise<boolean> => Promise.resolve(true)),
  gainGold: vi.fn((_amount: number): Promise<boolean> => Promise.resolve(true)),
  takeDamage: vi.fn((_amount: number): Promise<number> => Promise.resolve(0)),
  receiveHeal: vi.fn((_amount: number): Promise<number> => Promise.resolve(0)),
  changeMp: vi.fn((_amount: number): Promise<number> => Promise.resolve(0))
});

/** 背包替身：只认识宝箱里那件物品，其余查不到名字（复现 `getItemInfo` 落空回落 id） */
const inventoryView = reactive({
  addItem: vi.fn((_itemId: string, _count: number): number => 2),
  getItemInfo: vi.fn((itemId: string): { name: string } | null =>
    itemId === TREASURE_ITEM ? { name: TREASURE_ITEM_NAME } : null
  )
});

/** 地图替身：房主全量帧的区域名取自当前位置 */
const mapView = reactive({
  getCurrentLocation: { name: AREA_NAME } as { name: string } | null
});

/** 单机（结算窗口之外）的收益去向：直接落本机替身 */
const localRewardSink: ExplorationRewardSink = {
  gainExp: amount => void characterView.gainExp(amount),
  gainGold: amount => void characterView.gainGold(amount),
  takeDamage: amount => void characterView.takeDamage(amount),
  receiveHeal: amount => void characterView.receiveHeal(amount),
  changeMp: amount => void characterView.changeMp(amount),
  addItem: (itemId, count) => inventoryView.addItem(itemId, count),
  getItemInfo: itemId => inventoryView.getItemInfo(itemId),
  get hp(): number {
    return characterView.hp;
  },
  get maxHp(): number {
    return characterView.maxHp;
  },
  get mana(): number {
    return characterView.mana;
  },
  get maxMana(): number {
    return characterView.maxMana;
  },
  get mounted(): boolean {
    return characterView.character.mountChoices.some(choice => choice !== null);
  }
};

/** 随机事件播报文案（置空即复现「无播报文案」兜底分支） */
let randomEventMessage = '在石壁上发现古老壁画';

/** 本次结算的收益去向：联机结算窗口内是运行时的记账代理，否则落本机 */
function rewardSink(): ExplorationRewardSink {
  return getExplorationRewardSink() ?? localRewardSink;
}

/** 造一张墙位表（只覆盖关心的方向，其余开放） */
function wallSet(overrides: Partial<WallSet>): WallSet {
  return { top: false, right: false, bottom: false, left: false, ...overrides };
}

/** 自定义格子：类型 + 影响裁决的标记；`eastWall` 表示本格东侧封墙（含邻格同步） */
interface CellSpec {
  type?: CellType;
  completed?: boolean;
  sealed?: boolean;
  hidden?: boolean;
  eastWall?: boolean;
}

/**
 * 造一张 `4×3` 小图
 *
 * 起点 `(0,0)` 已揭示且已踩过，因此初始公开格只有 `(0,0)`（已揭示）与它的四邻域
 * `(1,0)`、`(0,1)`（可达未揭示）；视野外的格子既不可达也不该过网。
 */
function buildGrid(specs: Record<string, CellSpec> = {}): ExplorationCell[][] {
  const rows: ExplorationCell[][] = [];
  for (let y = 0; y < GRID_H; y += 1) {
    const row: ExplorationCell[] = [];
    for (let x = 0; x < GRID_W; x += 1) {
      const spec = specs[`${x},${y}`] ?? {};
      const cell: ExplorationCell = {
        x,
        y,
        type: spec.type ?? 'empty',
        explored: false,
        accessible: false,
        visited: false,
        completed: spec.completed ?? false,
        sealed: spec.sealed ?? false,
        hidden: spec.hidden ?? false
      };
      if (spec.eastWall) cell.walls = wallSet({ right: true });
      row.push(cell);
    }
    rows.push(row);
  }
  // 墙位四方向冗余存储：东侧封墙要同步给右邻格的西侧
  for (let y = 0; y < GRID_H; y += 1) {
    for (let x = 0; x < GRID_W - 1; x += 1) {
      const current = rows[y][x];
      const right = rows[y][x + 1];
      if (current?.walls?.right && right) right.walls = { ...(right.walls ?? wallSet({})), left: true };
    }
  }
  const start = rows[0][0];
  if (start) {
    start.type = 'start';
    start.explored = true;
    start.visited = true;
    start.accessible = true;
  }
  return updateAccessibleCells(rows);
}

/** 揭示一格的结算面：按格子类型把收益打进当前生效的收益代理 */
function settleCell(target: ExplorationCell): void {
  const sink = rewardSink();
  if (target.type === 'treasure') {
    sink.gainExp(TREASURE_EXP);
    sink.gainGold(TREASURE_GOLD);
    sink.addItem(TREASURE_ITEM, 2);
    target.completed = true;
    return;
  }
  if (target.type === 'trap') {
    // 与探索侧同口径：已选坐骑档位则陷阱减伤，`mounted` 在队友侧取自角色快照布尔位
    sink.takeDamage(sink.mounted ? TRAP_DAMAGE_MOUNTED : TRAP_DAMAGE);
    target.completed = true;
    return;
  }
  if (target.type === 'rest') {
    // 与探索侧同口径：该项已满则不结算（营地跨机按「恢复至满」下发）
    if (sink.hp < sink.maxHp) sink.receiveHeal(CAMP_HEAL);
    if (sink.mana < sink.maxMana) sink.changeMp(CAMP_MANA);
    return;
  }
  if (target.type === 'event') {
    sink.gainExp(9);
    if (randomEventMessage) {
      eventBus.emit(GameEvents.EXPLORATION_RANDOM_EVENT, {
        characterId: null,
        message: randomEventMessage,
        icon: 'scroll'
      });
    }
  }
}

/**
 * 替身的 `revealGrid`：入口门禁与真实实现同口径（可达或已揭示、未完成），
 * 结算后换一批新数组以驱动运行时「按引用监听 `grid`」
 */
async function revealCore(x: number, y: number): Promise<boolean> {
  const grid = explorationView.grid;
  const target = grid[y]?.[x];
  if (!target || (!target.accessible && !target.explored) || target.completed) return false;
  if (target.type === 'monster' || target.type === 'boss') {
    if (target.type === 'boss' && target.sealed && !explorationView.bossSealBroken) return false;
    explorationView.pendingBattleCell = { x, y, areaId: explorationView.currentAreaId };
    return true;
  }
  if (target.type === 'shop' || target.type === 'board') {
    target.explored = true;
    target.visited = true;
    explorationView.grid = updateAccessibleCells(grid);
    return true;
  }
  const firstVisit = !target.visited;
  target.explored = true;
  target.visited = true;
  if (firstVisit) explorationView.visitedCells += 1;
  settleCell(target);
  explorationView.grid = updateAccessibleCells(grid);
  return true;
}

/** 替身的 `movePlayer`：门禁与真实实现同口径（战斗挂起 / 四邻域 + 墙 + 隐藏格 / Boss 封印） */
async function moveCore(x: number, y: number): Promise<boolean> {
  const grid = explorationView.grid;
  const target = grid[y]?.[x];
  if (!target || explorationView.pendingBattleCell) return false;
  if (x === explorationView.playerPosition.x && y === explorationView.playerPosition.y) {
    return target.type === 'shop' || target.type === 'board' || target.type === 'rest'
      ? revealCore(x, y)
      : false;
  }
  if (!isPassable(grid, explorationView.playerPosition, { x, y })) return false;
  if (target.type === 'boss' && target.sealed && !explorationView.bossSealBroken) return false;
  explorationView.playerPosition = { x, y };
  target.accessible = true;
  await revealCore(x, y);
  return true;
}

const explorationView = reactive<FakeExplorationStore>({
  isExploring: false,
  currentAreaId: null,
  grid: [],
  playerPosition: { x: 0, y: 0 },
  visitedCells: 0,
  pendingBattleCell: null,
  bossSealBroken: false,
  revealGrid: (x: number, y: number) => revealCore(x, y),
  movePlayer: (x: number, y: number) => moveCore(x, y)
});

vi.mock('@/modules/exploration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/exploration')>();
  return { ...actual, useExplorationStore: () => explorationView };
});
vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));
vi.mock('@/modules/inventory', () => ({ useInventoryStore: () => inventoryView }));
vi.mock('@/modules/map', () => ({ useMapStore: () => mapView }));

// ============================================================================
// 夹具：真实房间 Store + 内存回环，队友由测试直接持有回环端点扮演
// ============================================================================

const EPOCH = 1_700_000_000_000;

/** 构造角色快照（`mounted` 是 N2 陷阱减伤的唯一透出布尔位） */
function snapshot(nick: string, mounted = false): NetCharacterSnapshot {
  return {
    name: nick,
    level: 12,
    className: '法师',
    raceName: '人类',
    stats: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 9 },
    attributes: {
      maxHp: 100,
      maxMana: 50,
      physicalAttack: 12,
      physicalDefense: 8,
      magicAttack: 45,
      magicDefense: 20,
      critChance: 0.1,
      dodgeChance: 0.05
    },
    skillIds: ['skill-fireball'],
    mounted
  };
}

/** 房主下行的一帧（带收件人：逐人下发的帧必须按收件人区分） */
interface DownFrame {
  peerId: string;
  env: NetEnvelope;
}

/** 让 Vue 的 watcher 与运行时里 `void` 掉的异步链路都落地 */
async function settle(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** 进副本：换上新网格并把 `isExploring` / `currentAreaId` 一起翻真 */
function enterDungeon(specs: Record<string, CellSpec> = {}): void {
  explorationView.grid = buildGrid(specs);
  explorationView.currentAreaId = AREA_ID;
  explorationView.isExploring = true;
  explorationView.visitedCells = 1;
}

/** 离副本 */
function leaveDungeon(): void {
  explorationView.isExploring = false;
  explorationView.currentAreaId = null;
  explorationView.grid = [];
  explorationView.visitedCells = 0;
}

/**
 * 手工解析对端收到的帧（不走生产 `parseEnvelope`）
 *
 * 夹具刻意用另一套解码读帧：断言的是运行时**实际产出**的帧内容，用与被测链路相同的
 * 解析器自证会让「帧形状对不对」这件事失去独立性。信封形状本身由 `encodeEnvelope`
 * 保证，并有「协议白名单守卫」用例专门锁定四类 N2 报文可被生产解析器受理。
 */
function decodeFrame(text: string): NetEnvelope | null {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null) return null;
  return raw as NetEnvelope;
}

/** 已建房、可逐个接入队友的房主夹具 */interface HostHarness {
  room: NetRoomStoreInstance;
  admitPeer(
    peerId: string,
    nick: string,
    options?: { hello?: boolean; mounted?: boolean }
  ): Promise<NetLoopbackPair>;
  sendUp<K extends NetMessageKind>(
    pair: NetLoopbackPair,
    peerId: string,
    type: K,
    payload: NetMessagePayloadMap[K]
  ): number;
  sendIntent(peerId: string, payload: unknown): number;
  framesTo<K extends NetMessageKind>(peerId: string, type: K): Array<Extract<NetEnvelope, { type: K }>>;
  frameAt<K extends NetMessageKind>(
    peerId: string,
    type: K,
    index: number
  ): Extract<NetEnvelope, { type: K }>;
  countFrames(peerId: string, type: NetMessageKind): number;
  rejectCodes(peerId: string): string[];
  eventsOf(peerId: string): NetCellOutcomePayload[];
}

/**
 * 建房夹具
 *
 * `admitPeer` 走「出邀请码 → 粘回应答码 → 对端 `hello`」三步，成员表随之收敛；
 * `hello: false` 只建链不入册，用来复现「有链路无成员」的裁决分支。
 * 对端下行帧统一收进 `down`，测试按收件人与类型取用。
 */
async function createHostHarness(hostNick: string = HOST_NICK): Promise<HostHarness> {
  setActivePinia(createPinia());
  const room = useNetRoomStore();
  const pairs: NetLoopbackPair[] = [];
  const spawnPair = (): NetLoopbackPair => {
    const created = createLoopbackPair();
    pairs.push(created);
    return created;
  };
  const first = spawnPair();
  const queuedInitiators: NetPeerSession[] = [first.initiator];
  const factory: NetSessionFactory = {
    createInitiator: () => queuedInitiators.shift() ?? spawnPair().initiator,
    createResponder: () => first.responder
  };
  room.setTransportFactory(factory);
  room.setSelfCharacter(snapshot(hostNick));
  const invite = await room.createRoom({ nick: hostNick });

  const down: DownFrame[] = [];
  const links = new Map<string, NetLoopbackPair>();
  const seqOf = new Map<string, number>();
  let usedFirstInvite = false;

  function sendUp<K extends NetMessageKind>(
    pair: NetLoopbackPair,
    peerId: string,
    type: K,
    payload: NetMessagePayloadMap[K]
  ): number {
    const next = (seqOf.get(peerId) ?? 0) + 1;
    seqOf.set(peerId, next);
    pair.responder.send(
      'ctl',
      encodeEnvelope(buildEnvelope({ room: room.roomId, ch: 'ctl', from: peerId, seq: next, type, payload }))
    );
    return next;
  }

  async function admitPeer(
    peerId: string,
    nick: string,
    options: { hello?: boolean; mounted?: boolean } = {}
  ): Promise<NetLoopbackPair> {
    let inviteId: string;
    let pair: NetLoopbackPair;
    if (!usedFirstInvite) {
      usedFirstInvite = true;
      inviteId = invite.id;
      pair = first;
    } else {
      const created = await room.createInvite();
      if (!created.ok) throw new Error(`出邀请码失败：${created.message}`);
      inviteId = created.data.id;
      pair = pairs[pairs.length - 1] as NetLoopbackPair;
    }
    links.set(peerId, pair);
    pair.responder.onMessage((_channel, text) => {
      const env = decodeFrame(text);
      if (env) down.push({ peerId, env });
    });
    const signal = await pair.responder.createResponderSignal({ sdp: 'answer-sdp', ice: [] });
    const accepted = await room.acceptAnswer(
      inviteId,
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
    if (options.hello !== false) {
      const payload: NetHelloPayload = {
        v: NET_PROTOCOL_VERSION,
        mode: 'coop',
        peerId,
        nick,
        maxMembers: NET_MAX_MEMBERS,
        rules: { ...NET_DEFAULT_RULES },
        character: snapshot(nick, options.mounted === true)
      };
      sendUp(pair, peerId, 'hello', payload);
    }
    return pair;
  }

  function framesTo<K extends NetMessageKind>(peerId: string, type: K): Array<Extract<NetEnvelope, { type: K }>> {
    const list: Array<Extract<NetEnvelope, { type: K }>> = [];
    for (const item of down) {
      if (item.peerId !== peerId || item.env.type !== type) continue;
      list.push(item.env as Extract<NetEnvelope, { type: K }>);
    }
    return list;
  }

  return {
    room,
    admitPeer,
    sendUp,
    sendIntent: (peerId, payload) => {
      const pair = links.get(peerId);
      if (!pair) throw new Error(`队友 ${peerId} 尚未接入链路`);
      return sendUp(pair, peerId, 'explore_intent', payload as NetExploreIntent);
    },
    framesTo,
    frameAt: (peerId, type, index) => {
      const found = framesTo(peerId, type)[index];
      if (!found) throw new Error(`未捕获到发往 ${peerId} 的第 ${index + 1} 帧 ${type}`);
      return found;
    },
    countFrames: (peerId, type) => framesTo(peerId, type).length,
    rejectCodes: peerId =>
      down
        .filter(item => item.peerId === peerId && item.env.type === 'intent_reject')
        .map(item => (item.env.payload as { code: string }).code),
    eventsOf: peerId => framesTo(peerId, 'explore_event').map(frame => frame.payload)
  };
}

/** 已建房 + 已接入一个队友 + 已在副本中的现成夹具 */
async function createInDungeonHarness(
  specs: Record<string, CellSpec> = {},
  peerNick = '队友'
): Promise<HostHarness & { peerId: string; grid: NetGridStoreInstance }> {
  const harness = await createHostHarness();
  const peerId = 'peer-guest-1';
  await harness.admitPeer(peerId, peerNick);
  createNetGridHostRuntime();
  enterDungeon(specs);
  await settle();
  return Object.assign(harness, { peerId, grid: useNetGridStore() });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EPOCH);
  randomEventMessage = '在石壁上发现古老壁画';
  characterView.hp = 60;
  characterView.maxHp = 100;
  characterView.mana = 20;
  characterView.maxMana = 50;
  characterView.character.mountChoices = [null];
  characterView.gainExp.mockReset().mockResolvedValue(true);
  characterView.gainGold.mockReset().mockResolvedValue(true);
  characterView.takeDamage.mockReset().mockResolvedValue(0);
  characterView.receiveHeal.mockReset().mockResolvedValue(0);
  characterView.changeMp.mockReset().mockResolvedValue(0);
  inventoryView.addItem.mockReset().mockReturnValue(2);
  inventoryView.getItemInfo.mockReset().mockImplementation((itemId: string) =>
    itemId === TREASURE_ITEM ? { name: TREASURE_ITEM_NAME } : null
  );
  mapView.getCurrentLocation = { name: AREA_NAME };
  explorationView.isExploring = false;
  explorationView.currentAreaId = null;
  explorationView.grid = [];
  explorationView.playerPosition = { x: 0, y: 0 };
  explorationView.visitedCells = 0;
  explorationView.pendingBattleCell = null;
  explorationView.bossSealBroken = false;
});

afterEach(() => {
  getActiveNetGridHostRuntime()?.dispose();
  eventBus.clearGroup('net-grid');
  vi.useRealTimers();
});

// ============================================================================
// 共享视图帧
// ============================================================================

describe('net/gridHostRuntime 协议白名单守卫', () => {
  it('N2 四类探索帧可被信封解析器受理（漏登记会整条链路静默失效）', async () => {
    /** 取未经任何替身的真实协议实现，绕开本文件其余替身 */
    const real = await vi.importActual<typeof import('@/modules/net/protocol')>('@/modules/net/protocol');
    const state: NetExploreStatePayload = {
      areaId: AREA_ID,
      areaName: AREA_NAME,
      width: GRID_W,
      height: GRID_H,
      cells: [],
      positions: [],
      visitedCells: 0,
      exploring: true
    };
    const delta: NetExploreDeltaPayload = { cells: [], positions: [], visitedCells: 0, cleared: false };
    const intent: NetExploreIntent = { kind: 'reveal', x: 1, y: 0 };
    const event: NetCellOutcomePayload = {
      triggerPeerId: 'peer-x',
      owned: true,
      restore: false,
      x: 1,
      y: 0,
      cellType: 'treasure',
      message: '队友 打开宝箱',
      exp: 0,
      gold: 0,
      items: [],
      hpDelta: 0,
      manaDelta: 0,
      battle: false
    };
    const wire = <K extends NetMessageKind>(type: K, payload: NetMessagePayloadMap[K]): string =>
      real.encodeEnvelope(
        real.buildEnvelope({ room: 'room-x', ch: 'ctl', from: 'peer-x', seq: 1, type, payload })
      );
    const frames = [
      wire('explore_intent', intent),
      wire('explore_state', state),
      wire('explore_delta', delta),
      wire('explore_event', event)
    ];

    // 四类都必须受理：`KNOWN_KINDS` 由 `Record<NetMessageKind, true>` 派生，
    // 新增类型漏登记会先编译失败，本用例是链路层的第二道守卫
    expect(frames.map(text => (real.parseEnvelope(text).ok ? 'ok' : 'bad_payload'))).toEqual([
      'ok',
      'ok',
      'ok',
      'ok'
    ]);
    // 未知类型仍要拒绝，白名单不是来者不拒
    const junk = JSON.stringify({ v: NET_PROTOCOL_VERSION, room: 'r', ch: 'ctl', seq: 1, from: 'p', type: 'teleport', payload: {} });
    expect(real.parseEnvelope(junk).ok).toBe(false);
  });
});

describe('net/gridHostRuntime 共享视图帧', () => {
  it('进副本即推 dungeon 阶段并广播全量帧，本机镜像同步', async () => {
    const { room, peerId, frameAt, grid } = await createInDungeonHarness();

    const state = frameAt(peerId, 'explore_state', 0).payload;
    expect(room.phase).toBe('dungeon');
    expect(state).toMatchObject({
      areaId: AREA_ID,
      areaName: AREA_NAME,
      width: GRID_W,
      height: GRID_H,
      visitedCells: 1,
      exploring: true
    });
    expect(state.cells.map(cell => `${cell.x},${cell.y}`)).toEqual(['0,0', '1,0', '0,1']);
    expect(state.positions).toEqual([
      { unitId: 'player', x: 0, y: 0 },
      { unitId: `party:${peerId}`, x: 0, y: 0 }
    ]);
    expect(grid.exploring).toBe(true);
    expect(grid.hasGrid).toBe(true);
    expect(grid.cellAt(0, 0)).toMatchObject({ type: 'start', explored: true });
    expect(grid.myPosition).toEqual({ x: 0, y: 0 });
    expect(grid.partyPositions).toEqual([{ unitId: `party:${peerId}`, x: 0, y: 0 }]);
  });

  it('未揭示但可达的格子只透出 unknown，隐藏格与视野外格不过网', async () => {
    const { peerId, frameAt, grid } = await createInDungeonHarness({
      '1,0': { type: 'treasure', hidden: true },
      '0,1': { type: 'rest' },
      '1,1': { type: 'trap' }
    });

    const cells = frameAt(peerId, 'explore_state', 0).payload.cells;
    expect(cells.map(cell => `${cell.x},${cell.y}`)).toEqual(['0,0', '0,1']);
    expect(cells.filter(cell => !cell.explored).every(cell => cell.type === 'unknown')).toBe(true);
    // `(1,0)` 是未揭示的隐藏房间、`(1,1)` 在视野外：真实内容一概不过网也不落本机镜像
    expect(grid.cellAt(1, 0)).toBeNull();
    expect(grid.cellAt(1, 1)).toBeNull();
  });

  it('增量帧只带签名变化过的格子，位置每帧全量带', async () => {
    const { peerId, framesTo, frameAt, countFrames, sendIntent } = await createInDungeonHarness({
      '1,0': { type: 'treasure' }
    });
    const mark = countFrames(peerId, 'explore_delta');

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    const delta = frameAt(peerId, 'explore_delta', mark);
    // `(0,0)` 签名未变不重发，`(1,0)` 揭示 + `(2,0)`/`(1,1)` 新入视野才是本帧内容
    expect(delta.payload.cells.map(cell => `${cell.x},${cell.y}`)).toEqual(['1,0', '2,0', '1,1']);
    expect(delta.payload.cells[0]).toMatchObject({ x: 1, y: 0, type: 'treasure', explored: true });
    expect(delta.payload.positions).toEqual([
      { unitId: 'player', x: 0, y: 0 },
      { unitId: `party:${peerId}`, x: 1, y: 0 }
    ]);
    // 揭示后的视野刷新已随上一帧全部登记，这一帧只剩位置
    expect(framesTo(peerId, 'explore_delta')[mark + 1]?.payload.cells).toEqual([]);
  });

  it('离副本回到 lobby 并下行 cleared 帧，本机镜像复位', async () => {
    const { room, peerId, framesTo, grid } = await createInDungeonHarness({ '1,0': { type: 'treasure' } });

    leaveDungeon();
    await settle();

    const cleared = framesTo(peerId, 'explore_delta').find(frame => frame.payload.cleared);
    expect(cleared?.payload).toMatchObject({ cells: [], visitedCells: 0, cleared: true });
    expect(room.phase).toBe('lobby');
    expect(grid.exploring).toBe(false);
    expect(grid.hasGrid).toBe(false);
    expect(grid.cells).toEqual({});
  });
});

// ============================================================================
// 落点权威
// ============================================================================

describe('net/gridHostRuntime 落点权威', () => {
  it('中途入房的队友落点取房主当前位置并补收全量帧', async () => {
    const harness = await createHostHarness();
    createNetGridHostRuntime();
    enterDungeon();
    await settle();

    const latePeer = 'peer-late';
    await harness.admitPeer(latePeer, '晚到队友');
    await settle();

    const state = harness.frameAt(latePeer, 'explore_state', 0).payload;
    expect(state.exploring).toBe(true);
    expect(state.positions).toEqual([
      { unitId: 'player', x: 0, y: 0 },
      { unitId: `party:${latePeer}`, x: 0, y: 0 }
    ]);
  });

  it('队友离房移除其落点并广播一次增量', async () => {
    const harness = await createHostHarness();
    const left = 'peer-left';
    const stay = 'peer-stay';
    const leftPair = await harness.admitPeer(left, '先走队友');
    await harness.admitPeer(stay, '留下队友');
    createNetGridHostRuntime();
    enterDungeon();
    await settle();
    const mark = harness.countFrames(stay, 'explore_delta');

    harness.sendUp(leftPair, left, 'bye', { reason: '退出副本' });
    await settle();

    const delta = harness.frameAt(stay, 'explore_delta', mark);
    expect(delta.payload.positions.map(pos => pos.unitId)).toEqual(['player', `party:${stay}`]);
    expect(useNetGridStore().partyPositions.map(pos => pos.unitId)).toEqual([`party:${stay}`]);
  });

  it('未建房时 moveAsHost 等价于直接移动，收益直接落本机', async () => {
    setActivePinia(createPinia());
    enterDungeon({ '1,0': { type: 'treasure' } });
    const runtime = createNetGridHostRuntime();

    await expect(runtime.moveAsHost(1, 0)).resolves.toBe(true);
    await settle();

    expect(explorationView.playerPosition).toEqual({ x: 1, y: 0 });
    expect(inventoryView.addItem).toHaveBeenCalledWith(TREASURE_ITEM, 2);
    expect(characterView.gainExp).toHaveBeenCalledWith(TREASURE_EXP);
    expect(characterView.gainGold).toHaveBeenCalledWith(TREASURE_GOLD);
  });
});

// ============================================================================
// 意图裁决
// ============================================================================

describe('net/gridHostRuntime 意图裁决', () => {
  it('链路已建但成员表未收敛时回执 not_member', async () => {
    const harness = await createHostHarness();
    const ghost = 'peer-ghost';
    const pair = await harness.admitPeer(ghost, '未握手队友', { hello: false });
    createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'treasure' } });
    await settle();

    const seq = harness.sendUp(pair, ghost, 'explore_intent', { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(harness.frameAt(ghost, 'intent_reject', 0).payload).toEqual({ code: 'not_member', seq });
    expect(explorationView.grid[0][1]?.explored).toBe(false);
  });

  it('房主不在副本中时回执 not_in_dungeon', async () => {
    const harness = await createHostHarness();
    const peerId = 'peer-idle';
    await harness.admitPeer(peerId, '队友');
    createNetGridHostRuntime();
    await settle();

    const seq = harness.sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(harness.frameAt(peerId, 'intent_reject', 0).payload).toEqual({ code: 'not_in_dungeon', seq });
  });

  it('脏载荷一律回执 bad_payload 且不触达揭示', async () => {
    const { peerId, sendIntent, countFrames, rejectCodes } = await createInDungeonHarness({
      '1,0': { type: 'treasure' }
    });
    const mark = countFrames(peerId, 'explore_delta');

    [
      { kind: 'move', x: 1, y: 0 },
      { kind: 'reveal', x: -1, y: 0 },
      { kind: 'reveal', x: 1.5, y: 0 },
      { kind: 'reveal', x: '1', y: 0 }
    ].forEach(payload => {
      sendIntent(peerId, payload);
    });
    await settle();

    expect(rejectCodes(peerId)).toEqual(['bad_payload', 'bad_payload', 'bad_payload', 'bad_payload']);
    expect(countFrames(peerId, 'explore_delta')).toBe(mark);
    expect(explorationView.grid[0][1]?.explored).toBe(false);
  });

  it('越界 / 非相邻 / 隐藏格 / 封印 Boss 均回执 illegal_intent', async () => {
    const harness = await createHostHarness();
    const peerId = 'peer-illegal';
    await harness.admitPeer(peerId, '队友');
    createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'boss', sealed: true }, '0,1': { type: 'treasure', hidden: true } });
    await settle();
    const mark = harness.countFrames(peerId, 'explore_delta');

    [
      { kind: 'reveal', x: 9, y: 0 },
      { kind: 'reveal', x: 1, y: 1 },
      { kind: 'reveal', x: 0, y: 1 },
      { kind: 'reveal', x: 1, y: 0 }
    ].forEach(payload => {
      harness.sendIntent(peerId, payload);
    });
    await settle();

    expect(harness.rejectCodes(peerId)).toEqual([
      'illegal_intent',
      'illegal_intent',
      'illegal_intent',
      'illegal_intent'
    ]);
    expect(explorationView.pendingBattleCell).toBeNull();
    expect(harness.countFrames(peerId, 'explore_delta')).toBe(mark);
    expect(harness.eventsOf(peerId)).toEqual([]);
  });

  it('墙封住的相邻格既不过网视野，揭示也回执 illegal_intent', async () => {
    const { peerId, sendIntent, frameAt, rejectCodes, grid } = await createInDungeonHarness({
      '0,0': { eastWall: true },
      '1,0': { type: 'treasure' }
    });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(rejectCodes(peerId)).toEqual(['illegal_intent']);
    expect(frameAt(peerId, 'explore_state', 0).payload.cells.map(cell => `${cell.x},${cell.y}`)).toEqual([
      '0,0',
      '0,1'
    ]);
    expect(grid.cellAt(1, 0)).toBeNull();
  });

  it('已完成格回执 illegal_intent，但仍在共享视图里透出置灰标记', async () => {
    const { peerId, sendIntent, frameAt, rejectCodes } = await createInDungeonHarness({
      '1,0': { type: 'treasure', completed: true }
    });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(rejectCodes(peerId)).toEqual(['illegal_intent']);
    expect(frameAt(peerId, 'explore_state', 0).payload.cells[1]).toMatchObject({
      x: 1,
      y: 0,
      completed: true
    });
  });

  it('挂起战斗期间的揭示意图回执 illegal_intent', async () => {
    const { peerId, sendIntent, frameAt } = await createInDungeonHarness({ '1,0': { type: 'monster' } });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();
    expect(frameAt(peerId, 'explore_event', 0).payload).toMatchObject({
      cellType: 'monster',
      battle: true,
      message: '队友 惊动了敌人，战斗开始'
    });

    const second = sendIntent(peerId, { kind: 'reveal', x: 0, y: 1 });
    await settle();

    expect(frameAt(peerId, 'intent_reject', 0).payload).toEqual({ code: 'illegal_intent', seq: second });
    expect(explorationView.grid[1][0]?.explored).toBe(false);
  });
});

// ============================================================================
// 收益归属与均分
// ============================================================================

describe('net/gridHostRuntime 收益归属与均分', () => {
  it('队友开宝箱：经验金币均分余数归房主，物品只记触发者', async () => {
    const { peerId, sendIntent, frameAt, grid } = await createInDungeonHarness({
      '1,0': { type: 'treasure' }
    });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    const outcome = frameAt(peerId, 'explore_event', 0).payload;
    expect(outcome).toMatchObject({
      triggerPeerId: peerId,
      owned: true,
      restore: false,
      battle: false,
      x: 1,
      y: 0,
      cellType: 'treasure',
      exp: 12,
      gold: 3,
      hpDelta: 0,
      manaDelta: 0,
      message: `队友 打开宝箱，获得 ${TREASURE_ITEM_NAME} ×2`
    });
    expect(outcome.items).toEqual([{ itemId: TREASURE_ITEM, itemName: TREASURE_ITEM_NAME, count: 2 }]);
    // 房主那份当场落本机：25-12=13、7-3=4
    expect(characterView.gainExp).toHaveBeenCalledWith(TREASURE_EXP - 12);
    expect(characterView.gainGold).toHaveBeenCalledWith(TREASURE_GOLD - 3);
    // 队友背包余量房主不可知：只记账不入房主包
    expect(inventoryView.addItem).not.toHaveBeenCalled();
    expect(grid.visitedCells).toBe(2);
    expect(grid.progressPercent).toBe(17);
  });

  it('两名队友在场时按三人均分，余数仍归房主', async () => {
    const harness = await createHostHarness();
    const first = 'peer-a';
    const second = 'peer-b';
    await harness.admitPeer(first, '甲');
    await harness.admitPeer(second, '乙');
    createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'treasure' } });
    await settle();

    harness.sendIntent(first, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(harness.frameAt(first, 'explore_event', 0).payload).toMatchObject({
      owned: true,
      exp: 8,
      gold: 2,
      message: `甲 打开宝箱，获得 ${TREASURE_ITEM_NAME} ×2`
    });
    expect(harness.frameAt(second, 'explore_event', 0).payload).toMatchObject({
      owned: false,
      exp: 8,
      gold: 2,
      items: [],
      message: `甲 打开宝箱，获得 ${TREASURE_ITEM_NAME} ×2`
    });
    // 25 - 8×2 = 9、7 - 2×2 = 3 归房主
    expect(characterView.gainExp).toHaveBeenCalledWith(9);
    expect(characterView.gainGold).toHaveBeenCalledWith(3);
  });

  it('队友踩陷阱：伤害只扣触发者，坐骑减伤按角色快照布尔位生效', async () => {
    const harness = await createHostHarness();
    const bare = 'peer-bare';
    const rider = 'peer-rider';
    await harness.admitPeer(bare, '裸装队友');
    await harness.admitPeer(rider, '骑马队友', { mounted: true });
    createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'trap' }, '0,1': { type: 'trap' } });
    await settle();

    harness.sendIntent(bare, { kind: 'reveal', x: 1, y: 0 });
    await settle();
    harness.sendIntent(rider, { kind: 'reveal', x: 0, y: 1 });
    await settle();

    expect(harness.frameAt(bare, 'explore_event', 0).payload).toMatchObject({
      owned: true,
      hpDelta: -TRAP_DAMAGE,
      message: `裸装队友 触发陷阱，受到 ${TRAP_DAMAGE} 点伤害`
    });
    // 逐个成员一份载荷：骑马队友那份「自己踩的」在第二帧（第一帧是裸装队友触发的播报）
    expect(harness.frameAt(rider, 'explore_event', 1).payload).toMatchObject({
      owned: true,
      hpDelta: -TRAP_DAMAGE_MOUNTED,
      message: `骑马队友 触发陷阱，受到 ${TRAP_DAMAGE_MOUNTED} 点伤害`
    });
    // 房主本机不沾队友的伤害，也不替队友落物品
    expect(characterView.takeDamage).not.toHaveBeenCalled();
    expect(inventoryView.addItem).not.toHaveBeenCalled();
  });

  it('营地格按恢复至满下发，不复用具体数值', async () => {
    const { peerId, sendIntent, frameAt } = await createInDungeonHarness({ '1,0': { type: 'rest' } });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(frameAt(peerId, 'explore_event', 0).payload).toMatchObject({
      owned: true,
      restore: true,
      hpDelta: 0,
      manaDelta: 0,
      cellType: 'rest',
      exp: 0,
      gold: 0,
      message: '队友 在营地休整，恢复了状态'
    });
    expect(characterView.receiveHeal).not.toHaveBeenCalled();
  });

  it('随机事件跨机复用同一条中文播报', async () => {
    const { peerId, sendIntent, frameAt } = await createInDungeonHarness({ '1,0': { type: 'event' } });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(frameAt(peerId, 'explore_event', 0).payload.message).toBe(`队友 遭遇事件：${randomEventMessage}`);
  });

  it('随机事件无播报文案时走兜底口径', async () => {
    randomEventMessage = '';
    const { peerId, sendIntent, frameAt } = await createInDungeonHarness({ '1,0': { type: 'event' } });

    sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(frameAt(peerId, 'explore_event', 0).payload).toMatchObject({
      cellType: 'event',
      exp: 4,
      message: '队友 触发了一个随机事件'
    });
  });

  it('商店 / 空格 / 任务板各有播报，查不到名字的装备回落 id', async () => {
    const harness = await createHostHarness();
    const peerId = 'peer-walk';
    await harness.admitPeer(peerId, '队友');
    createNetGridHostRuntime();
    enterDungeon({
      '1,0': { type: 'shop' },
      '3,0': { type: 'board' },
      '3,1': { type: 'treasure' }
    });
    await settle();
    inventoryView.getItemInfo.mockReturnValue(null);

    harness.sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();
    expect(harness.frameAt(peerId, 'explore_event', 0).payload.message).toBe('队友 发现了商店');

    harness.sendIntent(peerId, { kind: 'reveal', x: 2, y: 0 });
    await settle();
    expect(harness.frameAt(peerId, 'explore_event', 1).payload.message).toBe('队友 探索了新区域');

    harness.sendIntent(peerId, { kind: 'reveal', x: 3, y: 0 });
    await settle();
    expect(harness.frameAt(peerId, 'explore_event', 2).payload.message).toBe('队友 发现了任务板');

    harness.sendIntent(peerId, { kind: 'reveal', x: 3, y: 1 });
    await settle();
    const treasure = harness.frameAt(peerId, 'explore_event', 3).payload;
    expect(treasure.items).toEqual([{ itemId: TREASURE_ITEM, itemName: TREASURE_ITEM, count: 2 }]);
    expect(treasure.message).toBe(`队友 打开宝箱，获得 ${TREASURE_ITEM} ×2`);
  });
});

// ============================================================================
// 房主本机移动
// ============================================================================

describe('net/gridHostRuntime 房主本机移动', () => {
  it('moveAsHost 同样均分，物品留房主本机且队友只收播报', async () => {
    const { peerId, frameAt, grid } = await createInDungeonHarness({ '1,0': { type: 'treasure' } });
    const runtime = getActiveNetGridHostRuntime();

    await expect(runtime?.moveAsHost(1, 0)).resolves.toBe(true);
    await settle();

    expect(inventoryView.addItem).toHaveBeenCalledWith(TREASURE_ITEM, 2);
    expect(characterView.gainExp).toHaveBeenCalledWith(TREASURE_EXP - 12);
    const outcome = frameAt(peerId, 'explore_event', 0).payload;
    expect(outcome).toMatchObject({
      owned: false,
      exp: 12,
      gold: 3,
      // 物品归触发者（房主），队友那份只带自己的份额，不带物品清单
      items: [],
      hpDelta: 0,
      manaDelta: 0,
      // 房主开出的物品已进本机背包，同时记进账本，跨机播报因此能报出具体物品名
      message: `${HOST_NICK} 打开宝箱，获得 ${TREASURE_ITEM_NAME} ×2`
    });
    expect(outcome.triggerPeerId).not.toBe(peerId);
    expect(grid.myPosition).toEqual({ x: 1, y: 0 });
    expect(grid.visitedCells).toBe(2);
  });

  it('房主满状态走营地不结算，队友那份 restore 为假', async () => {
    const { peerId, frameAt } = await createInDungeonHarness({ '1,0': { type: 'rest' } });
    characterView.hp = 100;
    characterView.mana = 50;
    const runtime = getActiveNetGridHostRuntime();

    await expect(runtime?.moveAsHost(1, 0)).resolves.toBe(true);
    await settle();

    expect(characterView.receiveHeal).not.toHaveBeenCalled();
    expect(characterView.changeMp).not.toHaveBeenCalled();
    expect(frameAt(peerId, 'explore_event', 0).payload).toMatchObject({
      owned: false,
      restore: false,
      hpDelta: 0,
      manaDelta: 0,
      message: `${HOST_NICK} 在营地休整，恢复了状态`
    });
  });

  it('房主踩陷阱由本机承伤，队友那份伤害归零', async () => {
    const { peerId, frameAt } = await createInDungeonHarness({ '1,0': { type: 'trap' } });
    const runtime = getActiveNetGridHostRuntime();

    await expect(runtime?.moveAsHost(1, 0)).resolves.toBe(true);
    await settle();

    expect(characterView.takeDamage).toHaveBeenCalledWith(TRAP_DAMAGE);
    // 房主本人的伤害由本机真实 Store 承接，同时记进账本，跨机播报能报出真实伤害数值；
    // 但 `hpDelta` 只作用于触发者，队友那份仍归零
    expect(frameAt(peerId, 'explore_event', 0).payload).toMatchObject({
      owned: false,
      hpDelta: 0,
      message: `${HOST_NICK} 触发陷阱，受到 ${TRAP_DAMAGE} 点伤害`
    });
  });

  it('已建房但无队友时，经验金币全额落房主本机', async () => {
    const harness = await createHostHarness();
    createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'treasure' } });
    await settle();
    const runtime = getActiveNetGridHostRuntime();

    await expect(runtime?.moveAsHost(1, 0)).resolves.toBe(true);
    await settle();

    // 没有队友在场就不存在均分对象，收益必须全额落房主本机
    //（曾按「在场人数 <= 1」只记进无人消费的账本，导致房主独自在房间里探索丢收益）
    expect(inventoryView.addItem).toHaveBeenCalledWith(TREASURE_ITEM, 2);
    expect(characterView.gainExp).toHaveBeenCalledWith(TREASURE_EXP);
    expect(characterView.gainGold).toHaveBeenCalledWith(TREASURE_GOLD);
    expect(harness.room.guestMembers).toEqual([]);
  });
});

// ============================================================================
// 单例与销毁
// ============================================================================

describe('net/gridHostRuntime 单例与销毁', () => {
  it('运行时写入单例，重复销毁只回退一次阶段', async () => {
    const harness = await createHostHarness();
    await harness.admitPeer('peer-1', '队友');
    const runtime = createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'treasure' } });
    await settle();

    expect(getActiveNetGridHostRuntime()).toBe(runtime);
    expect(harness.room.phase).toBe('dungeon');

    runtime.dispose();
    runtime.dispose();
    await settle();

    expect(getActiveNetGridHostRuntime()).toBeNull();
    expect(harness.room.phase).toBe('lobby');
    expect(useNetGridStore().exploring).toBe(false);
    expect(useNetGridStore().feed).toEqual([]);
  });

  it('销毁后不再裁决意图，旧实例销毁不动新运行时', async () => {
    const harness = await createHostHarness();
    const peerId = 'peer-after-dispose';
    await harness.admitPeer(peerId, '队友');
    const first = createNetGridHostRuntime();
    first.dispose();
    const second = createNetGridHostRuntime();
    enterDungeon({ '1,0': { type: 'treasure' } });
    await settle();
    const mark = harness.countFrames(peerId, 'explore_event');

    harness.sendIntent(peerId, { kind: 'reveal', x: 1, y: 0 });
    await settle();

    expect(getActiveNetGridHostRuntime()).toBe(second);
    expect(harness.countFrames(peerId, 'explore_event')).toBe(mark + 1);
    // 旧实例重复销毁不得波及新运行时的共享视图
    first.dispose();
    expect(getActiveNetGridHostRuntime()).toBe(second);
    expect(second).toBeDefined();
    expect(useNetGridStore().exploring).toBe(true);

    second.dispose();
    expect(getActiveNetGridHostRuntime()).toBeNull();
    expect(useNetGridStore().exploring).toBe(false);
  });
});
