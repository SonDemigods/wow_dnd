/**
 * 对战（N5）状态层单元测试：房间人数上限 / 化身单位 ID / 镜像视角翻转
 *
 * 只驱动 Pinia store，不建链路、不发网络、不使用真实定时器。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useNetMirrorStore, useNetRoomStore } from '@/modules/net';
import type { NetMember } from '@/modules/net/roomStore';
import type { NetCombatSnapshot, NetDuelStartPayload } from '@/modules/net';

const AVATAR = 'net-avatar:p2';

function makeMember(peerId: string): NetMember {
  return {
    peerId,
    nick: peerId,
    isHost: peerId === 'host',
    isSelf: peerId === 'host',
    connectionState: 'connected',
    lastSeen: 0,
    latency: 0,
    character: null
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
});

describe('房间人数上限与化身 ID', () => {
  it('对战房间上限为 2，协作房间沿用 4', () => {
    const room = useNetRoomStore();
    expect(room.capacity).toBe(4);
    room.$patch({ mode: 'pvp' });
    expect(room.capacity).toBe(2);
  });

  it('对战房间两人后不再允许邀请（协作房间四人后才满）', () => {
    const room = useNetRoomStore();
    room.$patch({ role: 'host', mode: 'pvp', members: [makeMember('host'), makeMember('p2')] });
    expect(room.canInvite).toBe(false);
    room.$patch({ mode: 'coop' });
    expect(room.canInvite).toBe(true);
  });

  it('化身单位 ID 由前缀 + peerId 单点生成且稳定', () => {
    const room = useNetRoomStore();
    expect(room.avatarUnitId('p2')).toBe('net-avatar:p2');
    expect(room.avatarUnitId('p2')).toBe(AVATAR);
    expect(room.partyUnitId('p2')).toBe('party:p2');
  });
});

describe('镜像对战视角', () => {
  function snapshot(over: Partial<NetCombatSnapshot> = {}): NetCombatSnapshot {
    return {
      phase: 'fighting',
      turnCount: 1,
      turnOwner: AVATAR,
      initiativeOrder: ['player', AVATAR],
      self: { id: 'player', name: '房主', hp: 100, maxHp: 300, mana: 10, maxMana: 100, alive: true },
      party: [],
      enemies: [
        { id: AVATAR, name: '对手·阿呆', icon: 'x', hp: 200, maxHp: 320, alive: true, mana: 50, maxMana: 90, level: 12 }
      ],
      result: null,
      ...over
    };
  }

  function duelStart(over: Partial<NetDuelStartPayload> = {}): NetDuelStartPayload {
    return {
      combatId: 'c1',
      myUnitId: AVATAR,
      opponentName: '房主',
      opponentLevel: 12,
      consumablesDisabled: true,
      skillIds: ['sk_hit'],
      ...over
    };
  }

  it('beginDuel 写入化身 ID，isMyTurn 零改动即正确', () => {
    const mirror = useNetMirrorStore();
    mirror.begin();
    mirror.beginDuel(duelStart());
    mirror.applySnapshot(snapshot());
    expect(mirror.isDuel).toBe(true);
    expect(mirror.myUnitId).toBe(AVATAR);
    expect(mirror.isMyTurn).toBe(true);
    expect(mirror.duelSkillIds).toEqual(['sk_hit']);
  });

  it('view 把化身翻到我方、房主翻到对手侧', () => {
    const mirror = useNetMirrorStore();
    mirror.begin();
    mirror.beginDuel(duelStart());
    mirror.applySnapshot(snapshot());
    expect(mirror.view.myUnits.map(u => u.id)).toEqual([AVATAR]);
    expect(mirror.view.opponentUnits.map(u => u.id)).toEqual(['player']);
  });

  it('未进入对战时 view 为空（协作渲染继续走 members/enemies）', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(snapshot({ turnOwner: 'player' }));
    expect(mirror.isDuel).toBe(false);
    expect(mirror.view).toEqual({ myUnits: [], opponentUnits: [], myPetUnits: [] });
    expect(mirror.members.length).toBe(1);
  });

  it('duelLogs 按 actorId 判侧向并做代名词映射', () => {
    const mirror = useNetMirrorStore();
    mirror.begin();
    mirror.beginDuel(duelStart());
    mirror.appendLog({
      battleLogId: 'l1',
      turn: 1,
      type: 'combat_attack',
      message: '你受到 12 点伤害',
      timestamp: 0,
      actorId: 'player'
    });
    mirror.appendLog({
      battleLogId: 'l2',
      turn: 1,
      type: 'combat_attack',
      message: '你对对手造成 20 点伤害',
      timestamp: 0,
      actorId: AVATAR
    });
    expect(mirror.duelLogs.map(l => l.side)).toEqual(['opponent', 'self']);
    expect(mirror.duelLogs[0]?.message).toBe('对手受到 12 点伤害');
  });

  it('begin 与 reset 一并清空对战字段（不留上一场的结果卡）', () => {
    const mirror = useNetMirrorStore();
    mirror.begin();
    mirror.beginDuel(duelStart());
    mirror.setDuelResult({ combatId: 'c1', outcome: 'win' }, true);
    expect(mirror.duelResult).not.toBeNull();
    expect(mirror.duelResultRecorded).toBe(true);
    expect(mirror.active).toBe(false);

    mirror.begin();
    expect(mirror.isDuel).toBe(false);
    expect(mirror.duelResult).toBeNull();
    expect(mirror.duelResultRecorded).toBe(false);
    expect(mirror.duelStart).toBeNull();

    mirror.beginDuel(duelStart());
    mirror.reset();
    expect(mirror.isDuel).toBe(false);
    expect(mirror.myUnitId).toBe('');
  });

  it('战绩写入标记可缺省为未记录（UI 据此不宣称已保存）', () => {
    const mirror = useNetMirrorStore();
    mirror.setDuelResult({ combatId: 'c1', outcome: 'draw' });
    expect(mirror.duelResultRecorded).toBe(false);
  });
});
