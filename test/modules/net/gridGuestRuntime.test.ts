/**
 * @fileoverview 队友侧探索协作运行时（net/gridGuestRuntime.ts）单元测试（N2 探索协作）
 *
 * 覆盖范围：
 * 1. 共享视图镜像：房主下发的全量帧整体覆盖、增量帧按坐标合并、`cleared` 帧清空；
 *    本机单位 ID 绑定为 `party:<selfId>`，`canReveal` 门禁口径（相邻 + 可达 + 未完成）
 * 2. 只认房主：非房主成员下发的 `explore_state` / `explore_delta` / `explore_event` 一律丢弃
 * 3. 归属结果落本地：`owned` 的经验金币物品写本机并 `persistCharacter`；营地按「恢复至满」；
 *    负 `hpDelta` 承伤、致死走 `handleDeath`；正 `hpDelta` 与 `manaDelta` 各自结算；
 *    背包装不下时提示未全额入包；落库失败按「未到账」口径标记播报
 * 4. 播报流：`owned` 与自己那份份额都进播报流（`persisted` 随落库结论），
 *    与己无关的载荷整帧忽略；`NET_CELL_OUTCOME` 最小信号口径
 * 5. 上行意图：门禁不通过直接返回 false；门禁通过上行 `{kind:'reveal',x,y}`；
 *    房间投递失败（无房主链路）时返回 false；销毁后不再收发
 * 6. `getActiveNetGridGuestRuntime` 单例与 `dispose` 幂等
 *
 * Mock 策略：房间 Store 用替身（本文件只验证运行时的收发口径，链路层由 `roomStore.test.ts`
 * 与 `gridHostRuntime.test.ts` 覆盖）；角色与背包用替身避免触达 IndexedDB；
 * 共享网格镜像用真实 Store。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createNetGridGuestRuntime, getActiveNetGridGuestRuntime } from '@/modules/net/gridGuestRuntime';
import { useNetGridStore, type NetGridStoreInstance } from '@/modules/net/gridStore';
import type { NetMessageHandler } from '@/modules/net/roomStore';
import { buildEnvelope } from '@/modules/net/protocol';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  type NetCellOutcomePayload,
  type NetExploreDeltaPayload,
  type NetExploreIntent,
  type NetExploreStatePayload,
  type NetMessageKind,
  type NetMessagePayloadMap
} from '@/modules/net/types';

// ============================================================================
// 替身：房间 / 角色 / 背包
// ============================================================================

const ROOM_ID = 'room-grid-guest';
const SELF_ID = 'peer-self';
const HOST_ID = 'peer-host';
const OTHER_ID = 'peer-other';
const SELF_UNIT = `party:${SELF_ID}`;
/** 队友侧事件监听统一挂在这个分组，afterEach 一次性清空 */
const GROUP = 'net-grid-guest-test';

/** 成员表条目的最小形状（运行时只读 `peerId` 与 `isHost`） */
interface FakeMember {
  peerId: string;
  isHost: boolean;
}

/** 订阅者池与上行意图池：由 `deliver` / `reveal` 驱动 */
const handlers = new Set<NetMessageHandler>();
const upIntents: NetExploreIntent[] = [];
let members: FakeMember[] = [];

const roomView = {
  selfId: SELF_ID,
  get members(): FakeMember[] {
    return members;
  },
  partyUnitId: (peerId: string): string => `party:${peerId}`,
  subscribe: vi.fn((handler: NetMessageHandler): (() => void) => {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  }),
  /** 与真实 Store 同口径：成员表里没有房主（未建房 / 链路不可用）时返回 false */
  sendExploreIntent: vi.fn((intent: NetExploreIntent): boolean => {
    if (!members.some(member => member.isHost)) return false;
    upIntents.push(intent);
    return true;
  })
};

/** 角色面板替身：`takeDamage` 会真的扣血，用于驱动致死分支 */
const characterView = reactive({
  hp: 60,
  maxHp: 100,
  mana: 20,
  maxMana: 50,
  gainExp: vi.fn((): Promise<boolean> => Promise.resolve(true)),
  gainGold: vi.fn((): Promise<boolean> => Promise.resolve(true)),
  takeDamage: vi.fn((amount: number): Promise<number> => {
    characterView.hp = Math.max(0, characterView.hp - amount);
    return Promise.resolve(amount);
  }),
  receiveHeal: vi.fn((amount: number): Promise<number> => {
    characterView.hp = Math.min(characterView.maxHp, characterView.hp + amount);
    return Promise.resolve(amount);
  }),
  changeMp: vi.fn((amount: number): Promise<number> => Promise.resolve(amount)),
  handleDeath: vi.fn((): Promise<boolean> => Promise.resolve(true)),
  persistCharacter: vi.fn((): Promise<boolean> => Promise.resolve(true))
});

const inventoryView = reactive({
  addItem: vi.fn((): number => 2)
});

vi.mock('@/modules/net/roomStore', () => ({ useNetRoomStore: () => roomView }));
vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));
vi.mock('@/modules/inventory', () => ({ useInventoryStore: () => inventoryView }));

// ============================================================================
// 夹具
// ============================================================================

/** 队友视角的共享网格全量帧：本机站在 `(1,1)`，四邻域给出四种门禁答案 */
function statePayload(overrides: Partial<NetExploreStatePayload> = {}): NetExploreStatePayload {
  return {
    areaId: 'area-crypt',
    areaName: '幽暗地穴',
    width: 4,
    height: 3,
    cells: [
      { x: 1, y: 1, type: 'start', explored: true, accessible: true, visited: true, completed: false, sealed: false },
      { x: 0, y: 1, type: 'unknown', explored: false, accessible: true, visited: false, completed: false, sealed: false },
      { x: 2, y: 1, type: 'treasure', explored: true, accessible: true, visited: false, completed: true, sealed: false },
      { x: 1, y: 0, type: 'unknown', explored: false, accessible: false, visited: false, completed: false, sealed: false },
      { x: 3, y: 1, type: 'unknown', explored: false, accessible: true, visited: false, completed: false, sealed: false }
    ],
    positions: [
      { unitId: 'player', x: 3, y: 0 },
      { unitId: SELF_UNIT, x: 1, y: 1 },
      { unitId: `party:${OTHER_ID}`, x: 0, y: 2 }
    ],
    visitedCells: 3,
    exploring: true,
    ...overrides
  };
}

/** 一格归属结果载荷（默认「队友丙踩了宝箱，我只有份额」） */
function outcome(overrides: Partial<NetCellOutcomePayload> = {}): NetCellOutcomePayload {
  return {
    triggerPeerId: OTHER_ID,
    owned: false,
    restore: false,
    x: 0,
    y: 1,
    cellType: 'treasure',
    message: '丙 打开宝箱，获得 狼牙 ×2',
    exp: 8,
    gold: 2,
    items: [],
    hpDelta: 0,
    manaDelta: 0,
    battle: false,
    ...overrides
  };
}

let seq = 0;

/** 以指定发送方身份把一帧投给全部订阅者（等价于房间 Store 的分发环节） */
function deliver<K extends NetMessageKind>(from: string, type: K, payload: NetMessagePayloadMap[K]): void {
  seq += 1;
  const env = buildEnvelope({ room: ROOM_ID, ch: 'ctl', from, seq, type, payload });
  [...handlers].forEach(handler => handler(env, from));
}

/** 让队友侧被 `void` 掉的异步落库链路跑完 */
async function flush(): Promise<void> {
  await new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

/** 建好成员表并收下房主的全量帧 */
async function createGuestInDungeon(
  overrides: Partial<NetExploreStatePayload> = {}
): Promise<NetGridStoreInstance> {
  setActivePinia(createPinia());
  createNetGridGuestRuntime();
  deliver(HOST_ID, 'explore_state', statePayload(overrides));
  await flush();
  return useNetGridStore();
}

beforeEach(() => {
  setActivePinia(createPinia());
  members = [
    { peerId: HOST_ID, isHost: true },
    { peerId: SELF_ID, isHost: false },
    { peerId: OTHER_ID, isHost: false }
  ];
  handlers.clear();
  upIntents.length = 0;
  seq = 0;
  characterView.hp = 60;
  characterView.maxHp = 100;
  characterView.mana = 20;
  characterView.maxMana = 50;
  characterView.gainExp.mockReset().mockResolvedValue(true);
  characterView.gainGold.mockReset().mockResolvedValue(true);
  characterView.takeDamage.mockReset().mockImplementation((amount: number) => {
    characterView.hp = Math.max(0, characterView.hp - amount);
    return Promise.resolve(amount);
  });
  characterView.receiveHeal.mockReset().mockImplementation((amount: number) => {
    characterView.hp = Math.min(characterView.maxHp, characterView.hp + amount);
    return Promise.resolve(amount);
  });
  characterView.changeMp.mockReset().mockResolvedValue(5);
  characterView.handleDeath.mockReset().mockResolvedValue(true);
  characterView.persistCharacter.mockReset().mockResolvedValue(true);
  inventoryView.addItem.mockReset().mockReturnValue(2);
});

afterEach(() => {
  getActiveNetGridGuestRuntime()?.dispose();
  eventBus.clearGroup(GROUP);
});

// ============================================================================
// 共享视图镜像
// ============================================================================

describe('net/gridGuestRuntime 共享视图镜像', () => {
  it('收下房主全量帧并绑定本端单位 ID，门禁按相邻 + 可达 + 未完成判定', async () => {
    const grid = await createGuestInDungeon();

    expect(grid.selfUnitId).toBe(SELF_UNIT);
    expect(grid.exploring).toBe(true);
    expect(grid.hasGrid).toBe(true);
    expect(grid.areaName).toBe('幽暗地穴');
    expect(grid.width).toBe(4);
    expect(grid.myPosition).toEqual({ x: 1, y: 1 });
    expect(grid.partyPositions.map(pos => pos.unitId)).toEqual([SELF_UNIT, `party:${OTHER_ID}`]);
    expect(grid.visitedCells).toBe(3);
    expect(grid.progressPercent).toBe(25);
    // 四邻域：可点 / 已完成 / 不可达 / 未知格，加一格非相邻
    expect(grid.canReveal(0, 1)).toBe(true);
    expect(grid.canReveal(2, 1)).toBe(false);
    expect(grid.canReveal(1, 0)).toBe(false);
    expect(grid.canReveal(1, 2)).toBe(false);
    expect(grid.canReveal(3, 1)).toBe(false);
  });

  it('增量帧按坐标合并，位置整表替换', async () => {
    const grid = await createGuestInDungeon();
    const delta: NetExploreDeltaPayload = {
      cells: [
        { x: 0, y: 1, type: 'trap', explored: true, accessible: true, visited: true, completed: true, sealed: false },
        { x: 0, y: 0, type: 'unknown', explored: false, accessible: true, visited: false, completed: false, sealed: false }
      ],
      positions: [
        { unitId: 'player', x: 1, y: 1 },
        { unitId: SELF_UNIT, x: 1, y: 1 }
      ],
      visitedCells: 4,
      cleared: false
    };

    deliver(HOST_ID, 'explore_delta', delta);
    await flush();

    expect(grid.cellAt(0, 1)).toMatchObject({ type: 'trap', explored: true, completed: true });
    expect(grid.cellAt(0, 0)).toMatchObject({ type: 'unknown', accessible: true });
    expect(grid.cellAt(3, 1)).toMatchObject({ type: 'unknown' });
    expect(grid.visitedCells).toBe(4);
    expect(grid.partyPositions.map(pos => pos.unitId)).toEqual([SELF_UNIT]);
    expect(grid.cellList.map(cell => `${cell.x},${cell.y}`)).toEqual([
      '0,0',
      '1,0',
      '0,1',
      '1,1',
      '2,1',
      '3,1'
    ]);
  });

  it('房主宣布离副本（cleared 帧）即清空本机镜像', async () => {
    const grid = await createGuestInDungeon();

    deliver(HOST_ID, 'explore_delta', { cells: [], positions: [], visitedCells: 0, cleared: true });
    await flush();

    expect(grid.exploring).toBe(false);
    expect(grid.hasGrid).toBe(false);
    expect(grid.cells).toEqual({});
    expect(grid.positions).toEqual({});
  });

  it('非房主成员下发的三类探索帧一律丢弃', async () => {
    const grid = await createGuestInDungeon(statePayload({ exploring: false }));

    deliver(OTHER_ID, 'explore_state', statePayload());
    deliver(OTHER_ID, 'explore_delta', {
      cells: [
        { x: 0, y: 0, type: 'treasure', explored: true, accessible: true, visited: true, completed: false, sealed: false }
      ],
      positions: [{ unitId: 'player', x: 3, y: 3 }],
      visitedCells: 99,
      cleared: false
    });
    deliver(OTHER_ID, 'explore_event', outcome({ owned: true, exp: 999, gold: 999 }));
    await flush();

    expect(grid.exploring).toBe(false);
    expect(grid.cells).toEqual({});
    expect(grid.visitedCells).toBe(0);
    expect(grid.feed).toEqual([]);
    expect(characterView.gainExp).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 归属结果落本地
// ============================================================================

describe('net/gridGuestRuntime 归属结果落本地', () => {
  it('本人触发的宝箱把经验金币物品写进本机并落库', async () => {
    const grid = await createGuestInDungeon();
    const applied = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_CELL_OUTCOME, applied);

    deliver(HOST_ID, 'explore_event', outcome({
      triggerPeerId: SELF_ID,
      owned: true,
      items: [
        { itemId: 'item-fang', itemName: '狼牙', count: 2 },
        { itemId: 'item-empty', itemName: '空掉落', count: 0 }
      ]
    }));
    await flush();

    expect(characterView.gainExp).toHaveBeenCalledWith(8);
    expect(characterView.gainGold).toHaveBeenCalledWith(2);
    expect(inventoryView.addItem).toHaveBeenCalledTimes(1);
    expect(inventoryView.addItem).toHaveBeenCalledWith('item-fang', 2);
    expect(characterView.persistCharacter).toHaveBeenCalledTimes(1);
    expect(grid.feed).toHaveLength(1);
    expect(grid.feed[0]).toMatchObject({ owned: true, persisted: true, cellType: 'treasure', message: '丙 打开宝箱，获得 狼牙 ×2' });
    expect(applied).toHaveBeenCalledWith({ cellType: 'treasure', owned: true });
  });

  it('背包装不下时提示未全额入包，不折现', async () => {
    await createGuestInDungeon();
    inventoryView.addItem.mockReturnValue(1);
    const partial = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_OUTCOME_PARTIAL, partial);

    deliver(HOST_ID, 'explore_event', outcome({
      triggerPeerId: SELF_ID,
      owned: true,
      exp: 0,
      gold: 0,
      items: [{ itemId: 'item-fang', itemName: '狼牙', count: 2 }]
    }));
    await flush();

    expect(partial).toHaveBeenCalledWith({ itemName: '狼牙', added: 1, expected: 2 });
    expect(characterView.gainExp).not.toHaveBeenCalled();
  });

  it('落库失败按「未到账」口径标记播报', async () => {
    const grid = await createGuestInDungeon();
    characterView.persistCharacter.mockResolvedValue(false);

    deliver(HOST_ID, 'explore_event', outcome({ triggerPeerId: SELF_ID, owned: true, gold: 0 }));
    await flush();

    expect(grid.feed[0]).toMatchObject({ owned: true, persisted: false });
  });

  it('经验写入失败同样按未到账处理', async () => {
    const grid = await createGuestInDungeon();
    characterView.gainExp.mockResolvedValue(false);

    deliver(HOST_ID, 'explore_event', outcome({ triggerPeerId: SELF_ID, owned: true, gold: 0, items: [] }));
    await flush();

    expect(grid.feed[0]?.persisted).toBe(false);
    // 经验写入失败即短路：不再执行落库，避免把「半截收益」写进存档
    expect(characterView.persistCharacter).not.toHaveBeenCalled();
  });

  it('营地格按恢复至满处理，不复用数值', async () => {
    const grid = await createGuestInDungeon();
    characterView.hp = 10;
    characterView.mana = 5;

    deliver(HOST_ID, 'explore_event', outcome({
      triggerPeerId: SELF_ID,
      owned: true,
      restore: true,
      cellType: 'rest',
      exp: 0,
      gold: 0,
      // 营地格的线格式只带 `restore`，两个 delta 恒为 0（跨机血量不同步）
      hpDelta: 0,
      manaDelta: 0,
      message: '丙 在营地休整，恢复了状态'
    }));
    await flush();

    expect(characterView.receiveHeal).toHaveBeenCalledWith(100);
    expect(characterView.changeMp).toHaveBeenCalledWith(50);
    expect(characterView.takeDamage).not.toHaveBeenCalled();
    expect(characterView.hp).toBe(100);
    expect(grid.feed[0]).toMatchObject({ restore: true, persisted: true });
  });

  it('负 hpDelta 由本机承伤，致死走 handleDeath', async () => {
    const grid = await createGuestInDungeon();
    characterView.hp = 5;

    deliver(HOST_ID, 'explore_event', outcome({
      triggerPeerId: SELF_ID,
      owned: true,
      cellType: 'trap',
      exp: 0,
      gold: 0,
      hpDelta: -8,
      message: '丙 触发陷阱，受到 8 点伤害'
    }));
    await flush();

    expect(characterView.takeDamage).toHaveBeenCalledWith(8);
    expect(characterView.handleDeath).toHaveBeenCalledTimes(1);
    expect(characterView.hp).toBe(0);
    expect(grid.feed[0]).toMatchObject({ cellType: 'trap', owned: true, hpDelta: -8, persisted: true });
  });

  it('未致死的伤害不触发死亡处理', async () => {
    const grid = await createGuestInDungeon();
    characterView.hp = 60;

    deliver(HOST_ID, 'explore_event', outcome({
      triggerPeerId: SELF_ID,
      owned: true,
      cellType: 'trap',
      exp: 0,
      gold: 0,
      hpDelta: -8
    }));
    await flush();

    expect(characterView.handleDeath).not.toHaveBeenCalled();
    expect(grid.feed[0]?.persisted).toBe(true);
  });

  it('正 hpDelta 与 manaDelta 各自结算', async () => {
    await createGuestInDungeon();
    characterView.hp = 40;

    deliver(HOST_ID, 'explore_event', outcome({
      triggerPeerId: SELF_ID,
      owned: true,
      cellType: 'event',
      exp: 0,
      gold: 0,
      hpDelta: 12,
      manaDelta: -6
    }));
    await flush();

    expect(characterView.receiveHeal).toHaveBeenCalledWith(12);
    expect(characterView.changeMp).toHaveBeenCalledWith(-6);
    expect(characterView.handleDeath).not.toHaveBeenCalled();
  });

  it('别人触发的格子只播报不落库，但我那份份额照样进播报流', async () => {
    const grid = await createGuestInDungeon();
    const applied = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_CELL_OUTCOME, applied);

    deliver(HOST_ID, 'explore_event', outcome({ owned: false, restore: false, hpDelta: -30, items: [{ itemId: 'item-fang', itemName: '狼牙', count: 2 }] }));
    await flush();

    expect(characterView.gainExp).not.toHaveBeenCalled();
    expect(inventoryView.addItem).not.toHaveBeenCalled();
    expect(characterView.takeDamage).not.toHaveBeenCalled();
    expect(characterView.persistCharacter).not.toHaveBeenCalled();
    expect(grid.feed[0]).toMatchObject({ owned: false, exp: 8, persisted: true });
    expect(applied).toHaveBeenCalledWith({ cellType: 'treasure', owned: false });
  });

  it('与己无关且无份额的载荷整帧忽略', async () => {
    const grid = await createGuestInDungeon();
    const applied = vi.fn();
    eventBus.onGroup(GROUP, GameEvents.NET_CELL_OUTCOME, applied);

    deliver(HOST_ID, 'explore_event', outcome({ triggerPeerId: OTHER_ID, owned: false, exp: 0, gold: 0 }));
    await flush();

    expect(grid.feed).toEqual([]);
    expect(applied).not.toHaveBeenCalled();
    expect(characterView.persistCharacter).not.toHaveBeenCalled();
  });

  it('房主自己触发的格子（triggerPeerId 为房主）按份额落播报', async () => {
    const grid = await createGuestInDungeon();

    deliver(HOST_ID, 'explore_event', outcome({ triggerPeerId: HOST_ID, owned: false, exp: 0, gold: 4 }));
    await flush();

    expect(grid.feed[0]).toMatchObject({ owned: false, gold: 4, persisted: true });
    expect(characterView.gainGold).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 上行揭示意图
// ============================================================================

describe('net/gridGuestRuntime 上行揭示意图', () => {
  it('门禁通过才上行揭示意图，载荷只带坐标', async () => {
    await createGuestInDungeon();
    const runtime = getActiveNetGridGuestRuntime();

    expect(runtime?.reveal(0, 1)).toBe(true);
    expect(upIntents).toEqual([{ kind: 'reveal', x: 0, y: 1 }]);
  });

  it('门禁不通过一律返回 false 且不上行', async () => {
    await createGuestInDungeon();
    const runtime = getActiveNetGridGuestRuntime();

    expect(runtime?.reveal(2, 1)).toBe(false);
    expect(runtime?.reveal(1, 0)).toBe(false);
    expect(runtime?.reveal(1, 2)).toBe(false);
    expect(runtime?.reveal(3, 1)).toBe(false);
    expect(upIntents).toEqual([]);
  });

  it('房间无法投递（无房主链路）时返回 false', async () => {
    const grid = await createGuestInDungeon();
    const runtime = getActiveNetGridGuestRuntime();
    members = members.filter(member => !member.isHost);
    roomView.sendExploreIntent.mockClear();

    expect(runtime?.reveal(0, 1)).toBe(false);
    expect(grid.canReveal(0, 1)).toBe(true);
    expect(roomView.sendExploreIntent).toHaveBeenCalledTimes(1);
    expect(upIntents).toEqual([]);
  });
});

// ============================================================================
// 单例与销毁
// ============================================================================

describe('net/gridGuestRuntime 单例与销毁', () => {
  it('运行时写入单例，销毁后清镜像并停止收发（幂等）', async () => {
    const grid = await createGuestInDungeon();
    const runtime = getActiveNetGridGuestRuntime();
    if (!runtime) throw new Error('未创建队友探索运行时');

    deliver(HOST_ID, 'explore_event', outcome({ triggerPeerId: SELF_ID, owned: true }));
    await flush();
    expect(grid.feed).toHaveLength(1);

    runtime.dispose();
    runtime.dispose();

    expect(getActiveNetGridGuestRuntime()).toBeNull();
    expect(grid.exploring).toBe(false);
    expect(grid.feed).toEqual([]);
    expect(runtime.reveal(0, 1)).toBe(false);
    expect(upIntents).toEqual([]);

    deliver(HOST_ID, 'explore_state', statePayload());
    await flush();
    expect(grid.exploring).toBe(false);
    expect(grid.cells).toEqual({});
  });

  it('新运行时顶掉旧的，旧实例销毁不动新实例', async () => {
    setActivePinia(createPinia());
    const first = createNetGridGuestRuntime();
    const second = createNetGridGuestRuntime();
    const grid = useNetGridStore();

    expect(getActiveNetGridGuestRuntime()).toBe(second);
    first.dispose();

    deliver(HOST_ID, 'explore_state', statePayload());
    await flush();
    expect(grid.exploring).toBe(true);
    expect(getActiveNetGridGuestRuntime()).toBe(second);

    second.dispose();
    expect(getActiveNetGridGuestRuntime()).toBeNull();
    expect(grid.exploring).toBe(false);
  });

  it('未收到房主全量帧时镜像保持空态，本端单位 ID 仍按 selfId 绑定', async () => {
    setActivePinia(createPinia());
    createNetGridGuestRuntime();
    const grid = useNetGridStore();

    expect(grid.selfUnitId).toBe(SELF_UNIT);
    expect(grid.exploring).toBe(false);
    expect(grid.hasGrid).toBe(false);
    expect(grid.myPosition).toBeNull();
    expect(grid.canReveal(0, 1)).toBe(false);
  });
});
