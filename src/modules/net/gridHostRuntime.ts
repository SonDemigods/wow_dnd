/**
 * @fileoverview 房主侧探索协作运行时（N2 探索协作主战场）
 * @description 联机副本的网格只有一份，由房主持有并裁决。本文件承担四件事：
 *              1. **位置权威**：维护每个队友在共享网格上的落点（房主自己的落点仍是
 *                 exploration store 的 `playerPosition`）；
 *              2. **意图裁决**：队友的揭示意图按不可信报文处理，复用探索侧同一套
 *                 `isPassable` 判据（四邻域 + 墙体 + 未揭示隐藏格），不合法即回执；
 *              3. **增量广播**：把本机 exploration 状态换算成线格式帧，全量给新入房/归队的
 *                 成员，增量给全员，并同步写本机共享视图（双端同一数据源形状）；
 *              4. **收益归属**：借探索侧的收益代理，把陷阱伤害与宝箱物品落在**触发者**身上，
 *                 经验金币按在场人数均分（与 N1 战斗结算同构，余数归房主）。
 *
 *              网格与规则一律复用单机路径（`revealGrid` / `movePlayer`），本文件不复制
 *              任何探索规则实现——这是「联机与单人同构」（设计稿验收 3）的前提。
 * @module net
 */
import { watch } from 'vue';
import { eventBus, GameEvents } from '../bus';
import { useCharacterStore } from '../character';
import {
  isPassable,
  useExplorationStore,
  withExplorationRewardSink,
  type ExplorationRewardSink
} from '../exploration';
import type { ExplorationCell } from '../exploration';
import { useInventoryStore } from '../inventory';
import { useMapStore } from '../map';
import { NET_SELF_UNIT_ID, useNetGridStore } from './gridStore';
import { validateExploreIntent } from './protocol';
import type {
  NetCellOutcomePayload,
  NetCellType,
  NetEnvelope,
  NetExploreIntent,
  NetExploreStatePayload,
  NetGridCellWire,
  NetGridPositionWire,
  NetLootWire
} from './types';
import { useNetRoomStore } from './roomStore';

/** EventBus 分组（与战斗运行时的 `net` 组分开，销毁互不影响） */
const GROUP = 'net-grid';

/** 房主侧探索运行时句柄 */
export interface NetGridHostRuntime {
  /** 释放：取消订阅、清监听、清共享视图（幂等） */
  dispose(): void;
  /**
   * 房主本机移动 + 揭示
   *
   * 联机副本内必须经此入口，否则房主自己触发的格子会绕过「经验金币按在场人数均分」的
   * 收益代理（单机/未联机时该入口等价于直接调 `movePlayer`）。
   */
  moveAsHost(x: number, y: number): Promise<boolean>;
}

/**
 * 当前活跃的房主探索运行时
 *
 * 探索视图与其余联机 UI 一样拿不到 `useGameActions` 的局部变量，按模块级单例取用。
 */
let activeGridHostRuntime: NetGridHostRuntime | null = null;

/** 取当前活跃的房主探索运行时（未在联机会话中返回 null） */
export function getActiveNetGridHostRuntime(): NetGridHostRuntime | null {
  return activeGridHostRuntime;
}

/** 单次结算的流水账（揭示一格 → 一份账本 → 逐人下发） */
interface OutcomeLedger {
  /** 触发者名下（或房主名下，仅用于跨机播报文案）的物品 */
  items: NetLootWire[];
  /** 负为受伤、正为恢复 */
  hpDelta: number;
  manaDelta: number;
  /** 营地休整（跨机血量不同步，按「恢复至满」下发） */
  restore: boolean;
}

/** 队友未知血量时的探针值：既不会误判死亡，也让营地判定走「可恢复」分支 */
const PEER_HP_PROBE = { hp: 1, maxHp: 100, mana: 1, maxMana: 100 };

function createLedger(): OutcomeLedger {
  return { items: [], hpDelta: 0, manaDelta: 0, restore: false };
}

/**
 * 线格式格子类型
 *
 * `NetCellType` 的字面量集合就是探索侧 `CellType` 的全集再加 `unknown`，
 * 因此已揭示格直接透传原类型；未揭示格（只在视野内、尚未踏入）一律降级为 `unknown`。
 */
function toWireType(cell: ExplorationCell): NetCellType {
  return cell.explored ? (cell.type as NetCellType) : 'unknown';
}

function toWireCell(cell: ExplorationCell): NetGridCellWire {
  return {
    x: cell.x,
    y: cell.y,
    type: toWireType(cell),
    explored: cell.explored,
    accessible: cell.accessible,
    visited: cell.visited,
    completed: cell.completed === true,
    sealed: cell.sealed === true
  };
}

/** 变化判定用的签名（字段全等才认为「没变」，避免同一格反复过网） */
function signatureOf(cell: NetGridCellWire): string {
  return `${cell.type}|${cell.explored ? 1 : 0}|${cell.accessible ? 1 : 0}|${cell.visited ? 1 : 0}|${cell.completed ? 1 : 0}|${cell.sealed ? 1 : 0}`;
}

/** 创建并启动房主侧探索运行时 */
export function createNetGridHostRuntime(): NetGridHostRuntime {
  const room = useNetRoomStore();
  const exploration = useExplorationStore();
  const grid = useNetGridStore();
  const character = useCharacterStore();
  const inventory = useInventoryStore();
  const mapStore = useMapStore();

  /** 队友落点（房主权威；房主自己的落点不在此表内） */
  const peerPositions = new Map<string, { x: number; y: number }>();
  /** 已下发过的格子签名，用于增量裁剪 */
  const sentSignatures = new Map<string, string>();
  /** 最近一次随机事件的中文文案（跨机播报复用同一句话） */
  let lastEventText = '';
  let disposed = false;

  grid.setSelfUnitId(NET_SELF_UNIT_ID);

  // ==================== 共享视图换算 ====================

  function inDungeon(): boolean {
    return exploration.isExploring && exploration.grid.length > 0;
  }

  function currentPositions(): NetGridPositionWire[] {
    const list: NetGridPositionWire[] = [
      { unitId: NET_SELF_UNIT_ID, x: exploration.playerPosition.x, y: exploration.playerPosition.y }
    ];
    peerPositions.forEach((pos, peerId) => {
      list.push({ unitId: room.partyUnitId(peerId), x: pos.x, y: pos.y });
    });
    return list;
  }

  /** 公开格集合：已揭示 或 视野内可达（隐藏格的真实内容不在其中） */
  function publicCells(): NetGridCellWire[] {
    const list: NetGridCellWire[] = [];
    for (const row of exploration.grid) {
      for (const cell of row) {
        if (cell.explored || cell.accessible) list.push(toWireCell(cell));
      }
    }
    return list;
  }

  function buildState(): NetExploreStatePayload {
    if (!inDungeon()) {
      return { areaId: '', areaName: '', width: 0, height: 0, cells: [], positions: [], visitedCells: 0, exploring: false };
    }
    const cells = publicCells();
    return {
      areaId: exploration.currentAreaId ?? '',
      areaName: mapStore.getCurrentLocation?.name ?? exploration.currentAreaId ?? '',
      width: exploration.grid[0]?.length ?? 0,
      height: exploration.grid.length,
      cells,
      positions: currentPositions(),
      visitedCells: exploration.visitedCells,
      exploring: true
    };
  }

  /** 记入签名表（只有确认下发的帧才登记，未登记的格子下一帧会重发） */
  function remember(cells: readonly NetGridCellWire[]): void {
    for (const cell of cells) sentSignatures.set(`${cell.x},${cell.y}`, signatureOf(cell));
  }

  function changedCells(): NetGridCellWire[] {
    const changed: NetGridCellWire[] = [];
    for (const cell of publicCells()) {
      const key = `${cell.x},${cell.y}`;
      if (sentSignatures.get(key) === signatureOf(cell)) continue;
      changed.push(cell);
    }
    return changed;
  }

  /** 全量帧：本机共享视图 + 全员广播（进副本、队友入房/归队时） */
  function pushState(): void {
    if (disposed) return;
    const payload = buildState();
    sentSignatures.clear();
    if (payload.exploring) remember(payload.cells);
    grid.applyState(payload);
    if (room.isActive && payload.exploring) room.broadcastExploreState(payload);
  }

  /** 增量帧：只发变化格 + 全量位置（位置条数 <= 成员数，直接全带给，省一套位置去重） */
  function pushDelta(): void {
    if (disposed || !room.isActive) return;
    if (!inDungeon()) return;
    const cells = changedCells();
    remember(cells);
    const payload = {
      cells,
      positions: currentPositions(),
      visitedCells: exploration.visitedCells,
      cleared: false
    };
    grid.applyDelta(payload);
    room.broadcastExploreDelta(payload);
  }

  // ==================== 收益代理 ====================

  /**
   * 构造一次结算的收益代理
   *
   * @param ledger - 本次结算的流水账
   * @param shares - 均分后各队友应得的份额（结算结束时逐人下发）
   * @param triggerPeerId - 触发者；null 表示房主本人触发
   */
  function createSink(
    ledger: OutcomeLedger,
    shares: Map<string, { exp: number; gold: number }>,
    triggerPeerId: string | null
  ): ExplorationRewardSink {
    const guests = [...shares.keys()];
    const participants = guests.length + 1;

    /**
     * 均分一笔经验/金币
     *
     * 队友各取 `floor(总额/在场人数)`，余数归房主并**当场落本机**；没有队友在场时
     * 全额落本机（否则房主独自在联机房间里探索会静默丢收益）。
     */
    function split(amount: number, field: 'exp' | 'gold'): void {
      if (amount <= 0) return;
      if (guests.length === 0) {
        if (field === 'exp') void character.gainExp(amount);
        else void character.gainGold(amount);
        return;
      }
      const share = Math.floor(amount / participants);
      guests.forEach(peerId => {
        const entry = shares.get(peerId);
        if (!entry) return;
        if (field === 'exp') entry.exp += share;
        else entry.gold += share;
      });
      const hostShare = amount - share * guests.length;
      if (hostShare > 0) {
        if (field === 'exp') void character.gainExp(hostShare);
        else void character.gainGold(hostShare);
      }
    }

    return {
      gainExp: amount => {
        split(amount, 'exp');
      },
      gainGold: amount => {
        split(amount, 'gold');
      },
      takeDamage: amount => {
        // 房主本人触发时伤害照常落本机，但仍记进账本，跨机播报才有具体伤害数值
        ledger.hpDelta -= amount;
        if (triggerPeerId === null) return character.takeDamage(amount);
        return undefined;
      },
      receiveHeal: amount => {
        ledger.hpDelta += amount;
        if (triggerPeerId === null) return character.receiveHeal(amount);
        return undefined;
      },
      changeMp: amount => {
        ledger.manaDelta += amount;
        if (triggerPeerId === null) return character.changeMp(amount);
        return undefined;
      },
      addItem: (itemId, count) => {
        const name = inventory.getItemInfo(itemId)?.name ?? itemId;
        if (triggerPeerId === null) {
          const added = inventory.addItem(itemId, count);
          // 已入本机背包的部分仍记账，供播报文案说明「谁开出了什么」
          if (added > 0) ledger.items.push({ itemId, itemName: name, count: added });
          return added;
        }
        // v1 取舍：房主无法预知队友背包余量，按「装得下」记账，溢出的那部分由队友本机
        // 自己 addItem 时截断并提示（不折现，见设计稿偏差清单）
        ledger.items.push({ itemId, itemName: name, count });
        return count;
      },
      getItemInfo: itemId => {
        const info = inventory.getItemInfo(itemId);
        return info ? { name: info.name } : null;
      },
      get hp() {
        return triggerPeerId === null ? character.hp : PEER_HP_PROBE.hp;
      },
      get maxHp() {
        return triggerPeerId === null ? character.maxHp : PEER_HP_PROBE.maxHp;
      },
      get mana() {
        return triggerPeerId === null ? character.mana : PEER_HP_PROBE.mana;
      },
      get maxMana() {
        return triggerPeerId === null ? character.maxMana : PEER_HP_PROBE.maxMana;
      },
      get mounted() {
        if (triggerPeerId === null) {
          return (character.character?.mountChoices ?? []).some(choice => choice !== null);
        }
        return characterTriggerMount(triggerPeerId);
      }
    };
  }

  /** 队友是否已选坐骑档位（快照透出的布尔位） */
  function characterTriggerMount(peerId: string): boolean {
    return room.members.find(member => member.peerId === peerId)?.character?.mounted === true;
  }

  function nickOf(peerId: string | null): string {
    if (peerId === null) return room.nick || '房主';
    return room.members.find(member => member.peerId === peerId)?.nick ?? '队友';
  }

  function buildMessage(cellType: NetCellType, ledger: OutcomeLedger, triggerPeerId: string | null): string {
    const nick = nickOf(triggerPeerId);
    if (cellType === 'monster' || cellType === 'boss') return `${nick} 惊动了敌人，战斗开始`;
    if (cellType === 'treasure') {
      if (ledger.items.length > 0) {
        const names = ledger.items.map(item => `${item.itemName} ×${item.count}`).join('、');
        return `${nick} 打开宝箱，获得 ${names}`;
      }
      return `${nick} 打开宝箱，获得金币与经验`;
    }
    if (cellType === 'trap') return `${nick} 触发陷阱，受到 ${Math.abs(ledger.hpDelta)} 点伤害`;
    if (cellType === 'rest') return `${nick} 在营地休整，恢复了状态`;
    if (cellType === 'event') return lastEventText ? `${nick} 遭遇事件：${lastEventText}` : `${nick} 触发了一个随机事件`;
    if (cellType === 'shop') return `${nick} 发现了商店`;
    if (cellType === 'board') return `${nick} 发现了任务板`;
    return `${nick} 探索了新区域`;
  }

  /** 结算收尾：逐人下发归属结果（每人一份载荷，份额与归属各自独立） */
  function distribute(
    ledger: OutcomeLedger,
    shares: Map<string, { exp: number; gold: number }>,
    triggerPeerId: string | null,
    cellType: NetCellType,
    x: number,
    y: number
  ): void {
    const guests = room.guestMembers;
    if (guests.length === 0) return;
    const message = buildMessage(cellType, ledger, triggerPeerId);
    const battle = cellType === 'monster' || cellType === 'boss';
    // 营地：跨机血量不同步，按「恢复至满」下发，不复用具体数值
    const restore = cellType === 'rest' && (ledger.hpDelta > 0 || ledger.manaDelta > 0);

    for (const guest of guests) {
      const owned = guest.peerId === triggerPeerId;
      const share = shares.get(guest.peerId) ?? { exp: 0, gold: 0 };
      const payload: NetCellOutcomePayload = {
        triggerPeerId: triggerPeerId ?? room.selfId,
        owned,
        restore,
        x,
        y,
        cellType,
        message,
        exp: share.exp,
        gold: share.gold,
        items: owned ? ledger.items : [],
        hpDelta: owned && !restore ? ledger.hpDelta : 0,
        manaDelta: owned && !restore ? ledger.manaDelta : 0,
        battle
      };
      room.sendExploreEvent(guest.peerId, payload);
    }
  }

  // ==================== 意图裁决 ====================

  /** 越界/非整数坐标一律先收敛成 -1，避免用不可信数字去索引网格 */
  function sanitizeCoord(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return -1;
    return value;
  }

  async function handleExploreIntent(envelope: NetEnvelope, peerId: string): Promise<void> {
    if (envelope.type !== 'explore_intent') return;
    const member = room.members.find(item => item.peerId === peerId);
    if (!member) {
      room.sendIntentReject(peerId, 'not_member', envelope.seq);
      return;
    }
    // 观战只读收口（N6 余项）：观战者不在场，探索意图与战斗意图同口径显式拒绝
    if (member.spectator === true) {
      room.sendIntentReject(peerId, 'read_only', envelope.seq);
      return;
    }

    const raw = envelope.payload as Partial<NetExploreIntent> | null;
    const x = sanitizeCoord(raw?.x);
    const y = sanitizeCoord(raw?.y);
    const from = peerPositions.get(peerId) ?? null;
    const cell = x >= 0 && y >= 0 ? exploration.grid[y]?.[x] : undefined;
    const sealedBoss = cell?.type === 'boss' && cell.sealed === true && !exploration.bossSealBroken;

    const check = validateExploreIntent({
      payload: envelope.payload,
      exploring: room.isActive && inDungeon(),
      from,
      cellExists: !!cell,
      passable: !!cell && !!from && isPassable(exploration.grid, from, { x, y }),
      completed: cell?.completed === true,
      sealedBoss,
      battling: exploration.pendingBattleCell !== null
    });
    if (!check.ok) {
      room.sendIntentReject(peerId, check.code, envelope.seq);
      return;
    }

    const intent = check.data;
    // 先落点再揭示：揭示会让视野与可达格变化，落点必须先进权威表
    peerPositions.set(peerId, { x: intent.x, y: intent.y });

    const cellType = (cell?.type ?? 'empty') as NetCellType;
    const ledger = createLedger();
    const shares = new Map<string, { exp: number; gold: number }>();
    for (const guest of room.guestMembers) shares.set(guest.peerId, { exp: 0, gold: 0 });
    lastEventText = '';

    const sink = createSink(ledger, shares, peerId);
    await withExplorationRewardSink(sink, () => exploration.revealGrid(intent.x, intent.y));

    distribute(ledger, shares, peerId, cellType, intent.x, intent.y);
    pushDelta();
  }

  function handleMessage(envelope: NetEnvelope, peerId: string): void {
    if (envelope.type !== 'explore_intent') return;
    void handleExploreIntent(envelope, peerId);
  }

  // ==================== 接线 ====================

  const unsubscribe = room.subscribe(handleMessage);

  eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, ({ peerId }) => {
    // 观战者不落探索落点（N6 余项）：v1 观战是战斗观战，观战者不在共享地图上，
    // 给它落点会在队友视野里立一个不存在的「幽灵队员」
    if (room.members.find(m => m.peerId === peerId)?.spectator === true) return;
    // 新链路就绪：按房主当前位置落点（同点出发），并把整幅共享视图补发给它
    if (!peerPositions.has(peerId)) {
      peerPositions.set(peerId, { x: exploration.playerPosition.x, y: exploration.playerPosition.y });
    }
    if (!room.isActive || !inDungeon()) return;
    room.sendExploreState(peerId, buildState());
  });

  eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, ({ peerId }) => {
    if (!peerPositions.delete(peerId)) return;
    pushDelta();
  });

  eventBus.onGroup(GROUP, GameEvents.EXPLORATION_RANDOM_EVENT, ({ message }) => {
    lastEventText = message;
  });

  // 进/出副本：进入即把房间阶段推到 `dungeon` 并广播全量帧；离开则回 `lobby` 并通知清空
  const stopAreaWatch = watch(
    () => `${exploration.isExploring ? 1 : 0}|${exploration.currentAreaId ?? ''}`,
    () => {
      if (!room.isActive) return;
      if (inDungeon()) {
        peerPositions.clear();
        for (const guest of room.guestMembers) {
          peerPositions.set(guest.peerId, { x: exploration.playerPosition.x, y: exploration.playerPosition.y });
        }
        room.setPhase('dungeon');
        pushState();
        return;
      }
      if (room.phase === 'dungeon') room.setPhase('lobby');
      sentSignatures.clear();
      grid.reset();
      if (room.isActive) {
        room.broadcastExploreDelta({ cells: [], positions: currentPositions(), visitedCells: 0, cleared: true });
      }
    }
  );

  // 网格变化（揭示、视野、可达性）：`refreshGrid` 每次都换新数组，因此按引用监听即可
  const stopGridWatch = watch(() => exploration.grid, () => pushDelta());

  // 房主落点与进度：`playerPosition` 可能被原地改写，因此按坐标值监听
  const stopMoveWatch = watch(
    () => `${exploration.playerPosition.x},${exploration.playerPosition.y}|${exploration.visitedCells}`,
    () => pushDelta()
  );

  pushState();

  const runtime: NetGridHostRuntime = {
    async moveAsHost(x: number, y: number): Promise<boolean> {
      if (disposed || !room.isActive || !inDungeon()) return exploration.movePlayer(x, y);
      const ledger = createLedger();
      const shares = new Map<string, { exp: number; gold: number }>();
      for (const guest of room.guestMembers) shares.set(guest.peerId, { exp: 0, gold: 0 });
      lastEventText = '';
      const sink = createSink(ledger, shares, null);
      const moved = await withExplorationRewardSink(sink, () => exploration.movePlayer(x, y));
      const cellType = (exploration.grid[y]?.[x]?.type ?? 'empty') as NetCellType;
      distribute(ledger, shares, null, cellType, x, y);
      pushDelta();
      return moved;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      eventBus.clearGroup(GROUP);
      stopAreaWatch();
      stopGridWatch();
      stopMoveWatch();
      peerPositions.clear();
      sentSignatures.clear();
      grid.dispose();
      if (activeGridHostRuntime === runtime) activeGridHostRuntime = null;
      if (room.phase === 'dungeon') room.setPhase('lobby');
    }
  };
  activeGridHostRuntime = runtime;
  return runtime;
}
