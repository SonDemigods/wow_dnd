/**
 * @fileoverview 弱网端到端联机行为（net 模块，N3 验收）
 *
 * 弱网形状（设计稿 3.2 / 第七章）：单向延迟 300ms、`snap` 通道 2% 丢帧、`ctl` 不丢
 * （真实链路上控制通道由 SCTP 重传保证，只有 `ordered:false` 的快照通道会乱序与缺失）。
 *
 * 与 `hostRuntime.test.ts` 的弱网用例分工：那份文件在**战斗运行时**层验「不卡死 / 不双算」，
 * 本文件在**房间层**验「心跳不被误判、控制通道不丢帧、握手能走完」。两侧都是真实 Store
 * （各自独立 pinia，避免同进程共用一份成员表）+ 同一份弱网回环工厂，中间没有任何人工代打。
 *
 * 时间全部走假定时器；丢包由注入的确定性随机源决定（每 50 帧丢 1 帧 = 恰好 2%）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { eventBus, GameEvents } from '@/modules/bus';
import {
  NET_DEFAULT_RULES,
  NET_HEARTBEAT_INTERVAL_MS,
  NET_PEER_TIMEOUT_MS,
  createLoopbackSessionFactory,
  useNetRoomStore,
  type NetCharacterSnapshot,
  type NetCombatSnapshot,
  type NetRoomRules
} from '@/modules/net';
import type { NetSessionFactory } from '@/modules/net/transport';

/** 弱网链路参数：300ms 单向延迟 + 快照通道恰好 2% 丢帧，控制通道不受影响 */
const WEAK = {
  latencyMs: 300,
  snapDropRate: 0.02,
  /** 确定性随机源：每 50 次调用命中一次丢帧（0.01 < 0.02），其余全部放行 */
  rng: (() => {
    let ticks = 0;
    return () => {
      ticks += 1;
      return ticks % 50 === 0 ? 0.01 : 0.99;
    };
  })()
};

/** 房间 Store 实例类型（两端各持一份，避免同进程共用成员表） */
type NetRoom = ReturnType<typeof useNetRoomStore>;

const RULES: NetRoomRules = { ...NET_DEFAULT_RULES };

function character(name: string): NetCharacterSnapshot {
  return {
    name,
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
}

function snapshot(turnCount: number): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount,
    turnOwner: 'player',
    initiativeOrder: ['player'],
    self: { id: 'player', name: '房主', hp: 10, maxHp: 10, mana: 1, maxMana: 1, alive: true },
    party: [],
    enemies: [],
    result: null
  };
}

/** 在一块独立 pinia 上取房间 Store（房主与队友必须各持一份成员表，链路则共用同一份工厂） */
function newRoomStore(factory: NetSessionFactory): NetRoom {
  setActivePinia(createPinia());
  const store = useNetRoomStore();
  store.setTransportFactory(factory);
  return store;
}

/**
 * 推进假定时器并让微任务跑完
 *
 * 延迟链路的投递本身挂在定时器上，握手又是「出码 → 应答 → 接受 → hello → ack」多跳，
 * 每跳都要等一个带延迟的往返才能走到下一步，故按小步长交替推进。
 */
async function pump(ms: number, step = 50): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    vi.advanceTimersByTime(step);
    await flushPromises();
  }
}

/** 双端真实房间：同一份弱网回环工厂，两端各自独立 Store */
async function createWeakPair() {
  const factory = createLoopbackSessionFactory(WEAK);
  const host = newRoomStore(factory);
  host.setSelfCharacter(character('房主'));
  const invite = await host.createRoom({ nick: '房主', mode: 'coop', rules: RULES });
  if (invite.state === 'failed') throw new Error(`建房失败：${invite.error}`);
  await pump(1000);

  const guest = newRoomStore(factory);
  guest.setSelfCharacter(character('队友'));

  /** 队友在弱网下走完整握手 */
  async function handshake(): Promise<void> {
    const joined = await guest.joinRoom(invite.code, '队友');
    if (!joined.ok) throw new Error(`加房失败：${joined.message}`);
    const accepted = await host.acceptAnswer(invite.id, joined.data);
    if (!accepted.ok) throw new Error(`接受应答失败：${accepted.message}`);
    await pump(3000);
  }

  return { host, guest, handshake };
}

/** 取成员（不存在则抛错，避免断言被 `undefined` 糊过去） */
function memberOf(store: NetRoom, nick: string) {
  const member = store.members.find(item => item.nick === nick);
  if (!member) throw new Error(`${store.nick || '房间'} 里没有成员「${nick}」`);
  return member;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  eventBus.clearGroup('net-test');
  setActivePinia(createPinia());
  vi.useRealTimers();
});

describe('net 弱网：300ms 延迟 + 快照通道 2% 丢包', () => {
  it('握手虽慢但能走完，双方成员表收敛为 2 人', async () => {
    const { host, guest, handshake } = await createWeakPair();

    await handshake();

    expect(host.members).toHaveLength(2);
    expect(guest.members).toHaveLength(2);
    expect(memberOf(host, '队友').connectionState).toBe('connected');
    expect(memberOf(guest, '房主').connectionState).toBe('connected');
  });

  it('连续跑 30 秒（3 倍掉线阈值）也不会把对方误判掉线', async () => {
    const { host, guest, handshake } = await createWeakPair();
    await handshake();

    const left = vi.fn();
    eventBus.onGroup('net-test', GameEvents.NET_PEER_LEFT, left);

    // 这 30 秒里既有几十轮带 300ms 延迟的心跳，也穿插着快照通道的随机丢帧
    await pump(NET_PEER_TIMEOUT_MS * 3);

    expect(left).not.toHaveBeenCalled();
    expect(memberOf(host, '队友').connectionState).toBe('connected');
    expect(memberOf(guest, '房主').connectionState).toBe('connected');
  });

  it('控制通道一帧不丢：聊天按发送顺序完整到达队友侧', async () => {
    const { host, guest, handshake } = await createWeakPair();
    await handshake();

    const texts = ['集合进本', '我开怪', '奶我一口', '打完了吗'];
    texts.forEach(text => host.sendChat(text));
    await pump(2000);

    expect(guest.chat.map(entry => entry.text)).toEqual(texts);
    expect(guest.chat.every(entry => !entry.self)).toBe(true);
  });

  it('快照通道丢帧只是跳过，不会把序号水位卡回去', async () => {
    const { host, guest, handshake } = await createWeakPair();
    await handshake();

    const snaps: NetCombatSnapshot[] = [];
    guest.subscribe(env => {
      if (env.type === 'combat_snapshot') snaps.push(env.payload);
    });

    for (let turn = 1; turn <= 60; turn += 1) {
      host.broadcastSnapshot(snapshot(turn));
    }
    host.sendChat('还在打');
    await pump(2000);

    const turns = snaps.map(item => item.turnCount);
    // 弱网下确实丢了几帧，但收到的帧严格递增且最后一帧追到了最新战局
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.length).toBeLessThan(60);
    expect(turns).toEqual([...turns].sort((a, b) => a - b));
    expect(turns[turns.length - 1]).toBe(60);
    expect(guest.chat.map(entry => entry.text)).toEqual(['还在打']);
  });

  it('心跳往返持续推前最近收信时间（延迟不吃掉存活判定）', async () => {
    const { host, handshake } = await createWeakPair();
    await handshake();

    const before = memberOf(host, '队友').lastSeen;
    await pump(NET_HEARTBEAT_INTERVAL_MS * 5);

    expect(memberOf(host, '队友').lastSeen).toBeGreaterThan(before);
    expect(memberOf(host, '队友').connectionState).toBe('connected');
  });
});
