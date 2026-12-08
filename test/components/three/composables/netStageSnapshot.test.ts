/**
 * @fileoverview 联机镜像 → 3D 舞台适配器单测
 * @description 覆盖 `netStageSnapshot` 的三条主路径（协作 / 对战 / 观战）与两个
 *   最容易出错的责任划分：宠物必须从敌人列表摘出来并按归属归位、玩家侧 ID 不得
 *   撞上台玩家键。适配器是纯函数（不碰 Pinia、不碰 three），故可在 jsdom 下直测。
 * @test components/three/composables/netStageSnapshot
 */

import { describe, expect, it } from 'vitest';
import {
  NET_MODEL_INDEX,
  buildNameIndex,
  netStageSnapshot,
  type NetStageSource,
} from '@/components/three/composables/netStageSnapshot';
import { planStageUnits } from '@/components/three/composables/useCombatStage';
import { MOBS } from '@/data/config_mobs';
import type { NetCombatSnapshot, NetEnemyState, NetPartyMemberState } from '@/modules/net/types';

/** 成员条目构造（默认满血存活，按用例覆写差异字段） */
function member(id: string, name: string, over: Partial<NetPartyMemberState> = {}): NetPartyMemberState {
  return { id, name, hp: 100, maxHp: 100, mana: 30, maxMana: 60, alive: true, ...over };
}

/** 敌人条目构造 */
function enemy(id: string, name: string, over: Partial<NetEnemyState> = {}): NetEnemyState {
  return { id, name, icon: '', hp: 50, maxHp: 50, alive: true, ...over };
}

/** 快照构造 */
function snapshotOf(over: Partial<NetCombatSnapshot> = {}): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount: 3,
    turnOwner: 'player',
    initiativeOrder: [],
    self: member('player', '房主'),
    party: [],
    enemies: [],
    result: null,
    ...over,
  };
}

/** 镜像入参构造 */
function sourceOf(over: Partial<NetStageSource> = {}): NetStageSource {
  return { snapshot: snapshotOf(), myUnitId: '', isDuel: false, spectator: false, ...over };
}

/** 测试专用索引（与真实数据表解耦，模型映射口径在这里是确定的） */
const FIXTURE_INDEX = {
  monsters: new Map([
    ['骷髅', 'mob_skeleton'],
    ['副本领主', 'boss_lord'],
  ]),
  pets: new Map([['狼', 'pet_wolf']]),
};

describe('buildNameIndex 展示名 → 模板 id 索引', () => {
  it('唯一名收录', () => {
    const index = buildNameIndex([
      { id: 'mob_a', name: '甲' },
      { id: 'mob_b', name: '乙' },
    ]);
    expect(index.get('甲')).toBe('mob_a');
    expect(index.get('乙')).toBe('mob_b');
  });

  it('重名整条剔除（宁可占位也不猜）', () => {
    const index = buildNameIndex([
      { id: 'mob_dragon', name: '幼龙' },
      { id: 'boss_dragon', name: '幼龙' },
    ]);
    expect(index.has('幼龙')).toBe(false);
  });

  it('空名 / 空 id 不进入索引', () => {
    const index = buildNameIndex([
      { id: '', name: '无名' },
      { id: 'mob_x', name: '' },
      { id: 'mob_ok', name: '正常' },
    ]);
    expect(index.size).toBe(1);
    expect(index.get('正常')).toBe('mob_ok');
  });

  it('真实数据表：小怪名唯一命中自己的模板 id', () => {
    const pick = MOBS.find(mob => NET_MODEL_INDEX.monsters.get(mob.name) !== undefined);
    expect(pick).toBeDefined();
    expect(NET_MODEL_INDEX.monsters.get(pick!.name)).toBe(pick!.id);
  });

  it('真实数据表：小怪与 Boss 的撞名字被剔除（幼龙）', () => {
    expect(NET_MODEL_INDEX.monsters.has('幼龙')).toBe(false);
  });
});

describe('netStageSnapshot 空态', () => {
  it('未开局（快照为空）返回 null，不回落本机战斗', () => {
    expect(netStageSnapshot(sourceOf({ snapshot: null }))).toBeNull();
  });

  it('脏入参（source 为 undefined）不抛异常', () => {
    expect(netStageSnapshot(undefined as unknown as NetStageSource)).toBeNull();
  });
});

describe('netStageSnapshot 协作（队友侧）', () => {
  const coop = () =>
    snapshotOf({
      turnOwner: 'party:p2',
      initiativeOrder: ['player', 'party:p2', 'mob-1', 'net-pet:p3'],
      self: member('player', '房主'),
      party: [member('party:p2', '我的名字', { hp: 40, maxHp: 80, mana: 12, maxMana: 48 }), member('party:p3', '队友三')],
      enemies: [
        enemy('mob-1', '骷髅'),
        enemy('net-pet:p3', '狼', { pet: { ownerPeerId: 'p3' } }),
        enemy('net-pet:p2', '狼', { pet: { ownerPeerId: 'p2' } }),
      ],
    });

  it('我占玩家位，血条数值取我自己的条目而不是房主的', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.player.name).toBe('我的名字');
    expect(stage.player.hp).toBe(40);
    expect(stage.player.maxHp).toBe(80);
    expect(stage.player.resources?.[0]).toMatchObject({ type: 'mana', current: 12, max: 48 });
  });

  it('其余成员进队友位，我自己不在里面、房主的 ID 不撞台玩家键', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    const ids = (stage.partyUnits ?? []).map(unit => unit.id);
    expect(ids).toEqual(['net-unit:player', 'party:p3']);
  });

  it('法力为 0 时不产资源条', () => {
    const snap = coop();
    snap.party[0] = member('party:p2', '我', { maxMana: 0 });
    const stage = netStageSnapshot(sourceOf({ snapshot: snap, myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.player.resources).toEqual([]);
  });

  it('宠物从敌人列表摘出、全部落我方站位带，敌人只剩野怪', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.enemies.map(e => e.id)).toEqual(['mob-1']);
    expect(stage.pets?.map(p => [p.id, p.side])).toEqual([
      ['net-pet:p3', 'ally'],
      ['net-pet:p2', 'ally'],
    ]);
  });

  it('宠物模型 id 走宠物表，名字查不到时保留原名交 Registry 占位', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.pets?.[0].petId).toBe('pet_wolf');
    const snap = coop();
    snap.enemies[1] = enemy('net-pet:p3', '未知生物', { pet: { ownerPeerId: 'p3' } });
    const fallback = netStageSnapshot(sourceOf({ snapshot: snap, myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(fallback.pets?.[0].petId).toBe('未知生物');
  });

  it('怪物模型 id 由展示名映射到模板 id', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.enemies[0].dataId).toBe('mob_skeleton');
    expect(stage.enemies[0].kind).toBe('monster');
  });

  it('先攻序透传，轮到我自己时行动键换算成玩家位', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.initiativeOrder).toEqual(['player', 'party:p2', 'mob-1', 'net-pet:p3']);
    expect(stage.activeUnitId).toBe('player');
  });

  it('轮到我时行动键换算成玩家位（否则联机里「轮到我了」永远不亮）', () => {
    const snap = coop();
    snap.turnOwner = 'party:p2';
    const units = planStageUnits(netStageSnapshot(sourceOf({ snapshot: snap, myUnitId: 'party:p2' }), FIXTURE_INDEX)!);
    expect(units.find(u => u.unitId === 'player')?.acting).toBe(true);
    expect(units.filter(u => u.acting)).toHaveLength(1);
  });

  it('轮到队友 / 宠物时行动键原样透传，不打在我方玩家位', () => {
    const snap = coop();
    snap.turnOwner = 'party:p3';
    const ally = planStageUnits(netStageSnapshot(sourceOf({ snapshot: snap, myUnitId: 'party:p2' }), FIXTURE_INDEX)!);
    expect(ally.find(u => u.unitId === 'party:p3')?.acting).toBe(true);
    expect(ally.find(u => u.unitId === 'player')?.acting).toBe(false);
  });

  it('站位投影：宠物站我方、野怪站敌方，单位键不重复', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: coop(), myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    const units = planStageUnits(stage);
    const mine = units.find(u => u.unitId === 'net-pet:p2');
    expect(mine?.side).toBe('ally');
    expect(mine?.kind).toBe('pet');
    expect(units.find(u => u.unitId === 'mob-1')?.side).toBe('enemy');
    expect(new Set(units.map(u => u.unitId)).size).toBe(units.length);
  });
});

describe('netStageSnapshot 对战（客侧选手）', () => {
  const duel = () =>
    snapshotOf({
      turnOwner: 'net-avatar:p2',
      initiativeOrder: ['player', 'net-avatar:p2', 'net-pet:p2'],
      self: member('player', '房主', { hp: 70, maxHp: 120, mana: 20, maxMana: 100 }),
      party: [],
      enemies: [
        enemy('net-avatar:p2', '我的化身', { hp: 33, maxHp: 90, mana: 8, maxMana: 40 }),
        enemy('net-pet:p2', '狼', { pet: { ownerPeerId: 'p2' } }),
      ],
    });

  it('我在玩家侧、房主在敌方（视角翻转由 net 侧 projectDuelView 单点承担）', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: duel(), myUnitId: 'net-avatar:p2', isDuel: true }), FIXTURE_INDEX)!;
    expect(stage.player.name).toBe('我的化身');
    expect(stage.player.hp).toBe(33);
    expect(stage.enemies.map(e => e.name)).toEqual(['房主']);
  });

  it('房主按人形渲染（不是怪物晶体），且 ID 不撞台玩家键', () => {
    const stage = netStageSnapshot(sourceOf({ snapshot: duel(), myUnitId: 'net-avatar:p2', isDuel: true }), FIXTURE_INDEX)!;
    expect(stage.enemies[0].kind).toBe('character');
    expect(stage.enemies[0].id).toBe('net-unit:player');
    const units = planStageUnits(stage);
    expect(new Set(units.map(u => u.unitId)).size).toBe(units.length);
  });

  it('轮到我（化身 ID）时高亮打在玩家位', () => {
    const units = planStageUnits(netStageSnapshot(sourceOf({ snapshot: duel(), myUnitId: 'net-avatar:p2', isDuel: true }), FIXTURE_INDEX)!);
    expect(units.find(u => u.unitId === 'player')?.acting).toBe(true);
    expect(units.find(u => u.unitId === 'net-pet:p2')?.side).toBe('ally');
  });

  it('对手宠物即便站在敌方位也不可点选，野怪仍可点选', () => {
    const snap = snapshotOf({
      self: member('player', '房主'),
      enemies: [
        enemy('net-avatar:p9', '挑战者'),
        enemy('net-pet:p9', '战熊', { pet: { ownerPeerId: 'p9' } }),
        enemy('mob-1', '骷髅'),
      ],
    });
    const units = planStageUnits(netStageSnapshot(sourceOf({ snapshot: snap, isDuel: true, spectator: true }), FIXTURE_INDEX)!);
    const pet = units.find(u => u.unitId === 'net-pet:p9');
    expect(pet?.side).toBe('enemy');
    expect(pet?.kind).toBe('pet');
    // 这个游戏里打不到宠物（2D 侧敌方列表用 !u.pet 过滤），热区必须同源关掉
    expect(pet?.selectable).toBe(false);
    expect(units.find(u => u.unitId === 'mob-1')?.selectable).toBe(true);
    // 化身是人形敌方，属于可打目标
    expect(units.find(u => u.unitId === 'net-avatar:p9')?.selectable).toBe(true);
  });

  it('我的宠物归我方，不进可点选敌人列表', () => {    const stage = netStageSnapshot(sourceOf({ snapshot: duel(), myUnitId: 'net-avatar:p2', isDuel: true }), FIXTURE_INDEX)!;
    expect(stage.pets).toHaveLength(1);
    expect(stage.pets?.[0]).toMatchObject({ id: 'net-pet:p2', side: 'ally', petId: 'pet_wolf' });
    expect(stage.enemies.some(e => e.id === 'net-pet:p2')).toBe(false);
  });

  it('化身尚未进入快照的首帧：给我一个存活占位而不是回落本机', () => {
    const snap = duel();
    snap.enemies = [];
    const stage = netStageSnapshot(sourceOf({ snapshot: snap, myUnitId: 'net-avatar:p2', isDuel: true }), FIXTURE_INDEX)!;
    expect(stage.player).toMatchObject({ hp: 0, maxHp: 1, alive: true });
    // 对手仍在：房主自身由 projectDuelView 归入对手侧，首帧不是空舞台
    expect(stage.enemies.map(e => e.name)).toEqual(['房主']);
  });
});

describe('netStageSnapshot 观战（只读、永不翻转）', () => {
  it('对战观战：房主在我方位，挑战者及其宠物在敌方位', () => {
    const snap = snapshotOf({
      self: member('player', '房主'),
      enemies: [enemy('net-avatar:p9', '挑战者'), enemy('net-pet:p9', '狼', { pet: { ownerPeerId: 'p9' } })],
    });
    const stage = netStageSnapshot(sourceOf({ snapshot: snap, isDuel: true, spectator: true }), FIXTURE_INDEX)!;
    // 观战不翻转：房主引擎的真实布局 —— 房主在玩家位，挑战者与其宠物在敌方位
    expect(stage.player.name).toBe('房主');
    expect(stage.enemies.map(e => e.id)).toEqual(['net-avatar:p9']);
    expect(stage.enemies[0].kind).toBe('character');
    expect(stage.pets?.[0].side).toBe('enemy');
  });

  it('协作观战：队友宠物仍是我方位（没有化身即不是敌方主人）', () => {
    const snap = snapshotOf({
      self: member('player', '房主'),
      party: [member('party:p3', '队友三')],
      enemies: [enemy('mob-1', '骷髅'), enemy('net-pet:p3', '狼', { pet: { ownerPeerId: 'p3' } })],
    });
    const stage = netStageSnapshot(sourceOf({ snapshot: snap, spectator: true }), FIXTURE_INDEX)!;
    expect(stage.player.name).toBe('房主');
    expect(stage.pets?.[0].side).toBe('ally');
    expect(stage.enemies.map(e => e.id)).toEqual(['mob-1']);
  });
});

describe('netStageSnapshot 脏数据兜底', () => {
  it('maxHp 非法不给 0，避免血条除零', () => {
    const snap = snapshotOf({ enemies: [enemy('mob-1', '骷髅', { hp: 0, maxHp: 0 })] });
    const stage = netStageSnapshot(sourceOf({ snapshot: snap }), FIXTURE_INDEX)!;
    expect(stage.enemies[0].maxHp).toBe(1);
    const unit = planStageUnits(stage).find(u => u.unitId === 'mob-1');
    expect(unit?.hpPercent).toBe(0);
  });

  it('成员缺 alive 时按血量判定', () => {
    const snap = snapshotOf({ party: [member('party:p2', '我', { hp: 0, maxHp: 50, alive: undefined as unknown as boolean })] });
    const stage = netStageSnapshot(sourceOf({ snapshot: snap, myUnitId: 'party:p2' }), FIXTURE_INDEX)!;
    expect(stage.player.alive).toBe(false);
  });

  it('名字查不到模板 → 交 Registry 出显式占位体（不是崩，也不是随便挑一个模型）', () => {
    const snap = snapshotOf({ enemies: [enemy('mob-9', '压根不存在的怪')] });
    const stage = netStageSnapshot(sourceOf({ snapshot: snap }), FIXTURE_INDEX)!;
    expect(stage.enemies[0].dataId).toBeUndefined();
    const unit = planStageUnits(stage).find(u => u.unitId === 'mob-9');
    expect(unit?.entry.placeholder).toBe(true);
  });
});
