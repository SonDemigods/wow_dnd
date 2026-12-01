/**
 * @fileoverview 远程战斗只读镜像 Store（net/mirrorStore.ts）单元测试
 *
 * 覆盖范围：
 * 1. 初始状态与计算属性初值（队友未开战时镜像完全空）
 * 2. `applySnapshot`：覆盖式更新、`active` 随战斗阶段收敛、倒计时复位
 * 3. `isMyTurn` / `isFinished` / `members` / `enemies` / `turnCount` 等投影
 * 4. `appendLog`：按 `battleLogId` 去重、超出上限丢弃最早条目、`appendLogs` 批量追加
 * 5. `begin` / `reset` / `setSettlement` / `setTurnRemainMs` 的状态迁移
 *    （含 P21-052 口径：`settlementPersisted` 为 false 时不得宣称到账）
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { setActivePinia } from 'pinia';
import { createTestPinia } from '../../utils/setup';
import { useNetMirrorStore } from '@/modules/net/mirrorStore';
import type { NetCombatLogEntry, NetCombatSnapshot } from '@/modules/net/types';

const MY_UNIT = 'party:peer-me';

/** 构造一份回合快照 */
function snapshot(overrides: Partial<NetCombatSnapshot> = {}): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount: 3,
    turnOwner: MY_UNIT,
    initiativeOrder: ['player', MY_UNIT, 'enemy-1'],
    self: { id: 'player', name: '房主', hp: 80, maxHp: 100, mana: 20, maxMana: 50, alive: true },
    party: [{ id: MY_UNIT, name: '我', hp: 55, maxHp: 60, mana: 10, maxMana: 30, alive: true }],
    enemies: [{ id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 5, maxHp: 20, alive: true }],
    result: null,
    ...overrides
  };
}

/** 构造一条战斗日志 */
function log(battleLogId: string, message = `日志 ${battleLogId}`): NetCombatLogEntry {
  return { battleLogId, turn: 1, type: 'damage', message, timestamp: 1000 };
}

beforeEach(() => {
  setActivePinia(createTestPinia());
});

describe('net/mirrorStore 初始状态', () => {
  it('未开战时镜像为空且所有投影取初值', () => {
    const mirror = useNetMirrorStore();

    expect(mirror.active).toBe(false);
    expect(mirror.snapshot).toBeNull();
    expect(mirror.logs).toEqual([]);
    expect(mirror.settlement).toBeNull();
    expect(mirror.settlementPersisted).toBe(false);
    expect(mirror.myUnitId).toBe('');
    expect(mirror.turnRemainMs).toBe(-1);
    expect(mirror.isMyTurn).toBe(false);
    expect(mirror.isFinished).toBe(false);
    expect(mirror.enemies).toEqual([]);
    expect(mirror.members).toEqual([]);
    expect(mirror.turnCount).toBe(0);
    expect(mirror.hasContent).toBe(false);
  });
});

describe('net/mirrorStore 快照投影', () => {
  it('应用快照后按快照内容投影血条与行动条', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId(MY_UNIT);

    mirror.applySnapshot(snapshot());

    expect(mirror.active).toBe(true);
    expect(mirror.isMyTurn).toBe(true);
    expect(mirror.isFinished).toBe(false);
    expect(mirror.turnCount).toBe(3);
    expect(mirror.hasContent).toBe(true);
    expect(mirror.enemies.map(e => e.id)).toEqual(['enemy-1']);
    expect(mirror.members.map(m => m.id)).toEqual(['player', MY_UNIT]);
  });

  it('非本端回合时 isMyTurn 为假', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId(MY_UNIT);

    mirror.applySnapshot(snapshot({ turnOwner: 'player' }));

    expect(mirror.active).toBe(true);
    expect(mirror.isMyTurn).toBe(false);
  });

  it('战斗结束的快照收敛为已结束但保留最后一帧', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(snapshot());

    mirror.applySnapshot(snapshot({ phase: 'ended', result: 'victory' }));

    expect(mirror.isFinished).toBe(true);
    expect(mirror.active).toBe(false);
    expect(mirror.snapshot?.result).toBe('victory');
  });

  it('快照覆盖式更新，旧快照内容不残留', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(snapshot());

    mirror.applySnapshot(snapshot({ turnCount: 9, enemies: [], party: [] }));

    expect(mirror.turnCount).toBe(9);
    expect(mirror.enemies).toEqual([]);
    expect(mirror.members.map(m => m.id)).toEqual(['player']);
  });

  it('新快照会把上一轮设置的倒计时复位为无倒计时', () => {
    const mirror = useNetMirrorStore();
    mirror.setTurnRemainMs(12000);

    mirror.applySnapshot(snapshot());

    expect(mirror.turnRemainMs).toBe(-1);
  });
});

describe('net/mirrorStore 日志流', () => {
  it('增量追加日志并按 battleLogId 去重', () => {
    const mirror = useNetMirrorStore();

    expect(mirror.appendLog(log('log-1'))).toBe(true);
    expect(mirror.appendLog(log('log-2'))).toBe(true);
    expect(mirror.appendLog(log('log-1', '重复下发'))).toBe(false);

    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1', 'log-2']);
    expect(mirror.logs[0]?.message).toBe('日志 log-1');
    expect(mirror.hasContent).toBe(true);
  });

  it('批量追加同样遵循去重口径', () => {
    const mirror = useNetMirrorStore();
    mirror.appendLog(log('log-1'));

    mirror.appendLogs([log('log-1'), log('log-2'), log('log-3')]);

    expect(mirror.logs.map(item => item.battleLogId)).toEqual(['log-1', 'log-2', 'log-3']);
  });

  it('超出上限时丢弃最早的日志', () => {
    const mirror = useNetMirrorStore();

    for (let i = 1; i <= 205; i += 1) mirror.appendLog(log(`log-${i}`));

    expect(mirror.logs).toHaveLength(200);
    expect(mirror.logs[0]?.battleLogId).toBe('log-6');
    expect(mirror.logs[199]?.battleLogId).toBe('log-205');
  });
});

describe('net/mirrorStore 开战与结算', () => {
  it('begin 清空上一场的快照与日志并置为进行中', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId(MY_UNIT);
    mirror.applySnapshot(snapshot());
    mirror.appendLog(log('log-1'));
    mirror.setSettlement(
      { combatId: 'c1', result: 'victory', exp: 10, gold: 5, loot: [] },
      true
    );

    mirror.begin();

    expect(mirror.active).toBe(true);
    expect(mirror.snapshot).toBeNull();
    expect(mirror.logs).toEqual([]);
    expect(mirror.settlement).toBeNull();
    expect(mirror.settlementPersisted).toBe(false);
    expect(mirror.turnRemainMs).toBe(-1);
    expect(mirror.myUnitId).toBe(MY_UNIT);
  });

  it('收到结算后退出进行中状态，未落库时不得标记为已到账', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(snapshot());

    mirror.setSettlement({ combatId: 'c1', result: 'victory', exp: 10, gold: 5, loot: [] }, false);

    expect(mirror.active).toBe(false);
    expect(mirror.settlement?.exp).toBe(10);
    expect(mirror.settlementPersisted).toBe(false);
  });

  it('结算落库成功时标记已到账', () => {
    const mirror = useNetMirrorStore();

    mirror.setSettlement({ combatId: 'c2', result: 'defeat', exp: 0, gold: 0, loot: [] }, true);

    expect(mirror.settlementPersisted).toBe(true);
    expect(mirror.active).toBe(false);
  });

  it('清空结算不改变战斗进行状态', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(snapshot());

    mirror.setSettlement(null, false);

    expect(mirror.settlement).toBeNull();
    expect(mirror.active).toBe(true);
  });

  it('reset 清空包括本端单位 ID 在内的全部镜像状态', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId(MY_UNIT);
    mirror.applySnapshot(snapshot());
    mirror.appendLog(log('log-1'));
    mirror.setTurnRemainMs(5000);

    mirror.reset();

    expect(mirror.active).toBe(false);
    expect(mirror.snapshot).toBeNull();
    expect(mirror.logs).toEqual([]);
    expect(mirror.myUnitId).toBe('');
    expect(mirror.turnRemainMs).toBe(-1);
  });
});

/**
 * N6 收尾：协作快照里的敌人条目混着队友宠物（房主引擎里宠物与野怪同库同列）
 *
 * 镜像必须把它们从「敌方」区摘出来：我的渲染在我方宠物位并参与召唤入口判据，
 * 队友的只读展示，二者都不该被点成攻击目标。
 */
describe('net/mirrorStore 协作宠物分区（N6 收尾）', () => {
  /** 带宠物标注的敌人条目 */
  function petEntry(id: string, ownerPeerId: string) {
    return { id, name: '小鬼·阿呆', icon: 'imp', hp: 60, maxHp: 60, alive: true, pet: { ownerPeerId } };
  }

  it('按 ownerPeerId 与本机 peerId 把我宠与队友宠分开', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId(MY_UNIT);
    mirror.applySnapshot(
      snapshot({
        enemies: [
          { id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 5, maxHp: 20, alive: true },
          petEntry('net-pet:peer-me', 'peer-me'),
          petEntry('net-pet:peer-x', 'peer-x')
        ]
      })
    );

    expect(mirror.selfPeerId).toBe('peer-me');
    expect(mirror.coopPets.mine.map(e => e.id)).toEqual(['net-pet:peer-me']);
    expect(mirror.coopPets.allies.map(e => e.id)).toEqual(['net-pet:peer-x']);
    // 可选目标把两类宠物一并摘掉
    expect(mirror.attackableEnemies.map(e => e.id)).toEqual(['enemy-1']);
  });

  it('未写入本端单位 ID 时（观战席位）selfPeerId 为空，宠物全归队友——只读、不可召唤', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(snapshot({ enemies: [petEntry('net-pet:peer-a', 'peer-a')] }));

    expect(mirror.selfPeerId).toBe('');
    expect(mirror.coopPets.mine).toEqual([]);
    expect(mirror.coopPets.allies.map(e => e.id)).toEqual(['net-pet:peer-a']);
  });

  it('对战不做协作分区（视角归属由 view 的翻转承担），且敌人列表原样可打', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId('net-avatar:peer-x');
    mirror.beginDuel({
      combatId: 'c-duel',
      myUnitId: 'net-avatar:peer-x',
      opponentName: '对手',
      opponentLevel: 14,
      consumablesDisabled: true,
      skillIds: []
    });
    mirror.applySnapshot(snapshot({ enemies: [petEntry('net-pet:peer-x', 'peer-x')] }));

    expect(mirror.coopPets).toEqual({ mine: [], allies: [] });
    // 对战宠物就是要被点选的靶子，展示侧不摘（胜负与侧向另有口径）
    expect(mirror.attackableEnemies).toBe(mirror.enemies);
  });

  it('无宠物条目时 attackableEnemies 恒等返回原引用（协作零改动）', () => {
    const mirror = useNetMirrorStore();
    mirror.setMyUnitId(MY_UNIT);
    mirror.applySnapshot(snapshot());

    expect(mirror.attackableEnemies).toBe(mirror.enemies);
  });
});
