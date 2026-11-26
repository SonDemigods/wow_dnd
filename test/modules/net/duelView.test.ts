/**
 * 对战视角投影（net/duelView）单元测试
 *
 * 核心是「翻转只看 actorId、不看数组归属」，以及代名词映射只在显示层生效。
 */
import { describe, expect, it } from 'vitest';
import {
  classifyLogSide,
  duelInterruptedLogText,
  duelOutcomeForGuest,
  duelOutcomeFromCombatResult,
  duelOutcomeLogText,
  duelOutcomeTitle,
  projectDuelView,
  relocateLogMessage,
  toDuelLogView
} from '@/modules/net';
import type { NetCombatLogEntry, NetCombatSnapshot } from '@/modules/net';

const MY_ID = 'net-avatar:p2';

function makeSnapshot(over: Partial<NetCombatSnapshot> = {}): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount: 3,
    turnOwner: MY_ID,
    initiativeOrder: ['player', MY_ID],
    self: { id: 'player', name: '房主', hp: 200, maxHp: 300, mana: 40, maxMana: 100, alive: true },
    party: [],
    enemies: [
      { id: MY_ID, name: '对手·阿呆', icon: 'game-icons:duel', hp: 120, maxHp: 320, alive: true, mana: 60, maxMana: 90, level: 12 },
      { id: 'mob_boss_add', name: '召唤物', icon: 'game-icons:skull', hp: 10, maxHp: 10, alive: true }
    ],
    result: null,
    ...over
  };
}

function makeLog(over: Partial<NetCombatLogEntry> = {}): NetCombatLogEntry {
  return {
    battleLogId: 'log-1',
    turn: 1,
    type: 'combat_attack',
    message: '你对对手造成 12 点伤害',
    timestamp: 0,
    actorId: 'player',
    ...over
  };
}

describe('projectDuelView', () => {
  it('我的化身落在「我方」，房主与其余敌方实体落在「对手」', () => {
    const view = projectDuelView(makeSnapshot(), MY_ID);
    expect(view.myUnits).toHaveLength(1);
    expect(view.myUnits[0]?.id).toBe(MY_ID);
    expect(view.myUnits[0]?.mana).toBe(60);
    expect(view.myUnits[0]?.maxMana).toBe(90);
    expect(view.opponentUnits.map(u => u.id)).toEqual(['mob_boss_add', 'player']);
  });

  it('归属看 actorId 而非数组位置：我的单位被塞进 party 也归我方', () => {
    const snap = makeSnapshot({
      enemies: [{ id: 'mob_other', name: '杂兵', icon: 'x', hp: 5, maxHp: 5, alive: true }],
      party: [{ id: MY_ID, name: '对手·阿呆', hp: 1, maxHp: 2, mana: 0, maxMana: 0, alive: true }]
    });
    const view = projectDuelView(snap, MY_ID);
    expect(view.myUnits.map(u => u.id)).toEqual([MY_ID]);
    expect(view.opponentUnits.map(u => u.id)).toEqual(['mob_other', 'player']);
  });

  it('快照里没有我的单位时我方为空（渲染成等待态而非报错）', () => {
    const snap = makeSnapshot({ enemies: [] });
    const view = projectDuelView(snap, MY_ID);
    expect(view.myUnits).toEqual([]);
    expect(view.opponentUnits.map(u => u.id)).toEqual(['player']);
  });

  it('房主自身就是 myUnitId 的极端情况下不重复计入对手', () => {
    const snap = makeSnapshot({ enemies: [] });
    const view = projectDuelView(snap, 'player');
    expect(view.myUnits).toEqual([]);
    expect(view.opponentUnits).toEqual([]);
  });

  it('化身缺法力字段时按 0 渲染（不因 undefined 产生 NaN 进度条）', () => {
    const snap = makeSnapshot({
      enemies: [{ id: MY_ID, name: '我', icon: 'x', hp: 1, maxHp: 1, alive: true }]
    });
    const mine = projectDuelView(snap, MY_ID).myUnits[0];
    expect(mine?.mana).toBe(0);
    expect(mine?.maxMana).toBe(0);
  });
});

describe('classifyLogSide', () => {
  it('无行动者或 system 行动者算系统播报', () => {
    expect(classifyLogSide({}, MY_ID)).toBe('system');
    expect(classifyLogSide({ actorId: 'system' }, MY_ID)).toBe('system');
  });

  it('actorId 命中我的化身算我方，其余算对手', () => {
    expect(classifyLogSide({ actorId: MY_ID }, MY_ID)).toBe('self');
    expect(classifyLogSide({ actorId: 'player' }, MY_ID)).toBe('opponent');
  });
});

describe('relocateLogMessage', () => {
  it('把房主视角的「你」映射为「对手」', () => {
    expect(relocateLogMessage('你受到 12 点伤害')).toBe('对手受到 12 点伤害');
    expect(relocateLogMessage('你的宠物获得护盾')).toBe('对手的宠物获得护盾');
  });

  it('不含「你」的文案原样返回（引擎日志本体不被改写）', () => {
    expect(relocateLogMessage('对手·阿呆 进入防御姿态，防御力提升！')).toBe('对手·阿呆 进入防御姿态，防御力提升！');
  });

  it('toDuelLogView 同时给出侧向与映射后文案', () => {
    const view = toDuelLogView(makeLog({ actorId: MY_ID, message: '你造成 5 点伤害' }), MY_ID);
    expect(view.side).toBe('self');
    expect(view.message).toBe('对手造成 5 点伤害');
  });
});

describe('对局结果文案与视角换算', () => {
  it('房主视角结果取反即客侧结果，平局与中断不变', () => {
    expect(duelOutcomeForGuest('win')).toBe('lose');
    expect(duelOutcomeForGuest('lose')).toBe('win');
    expect(duelOutcomeForGuest('draw')).toBe('draw');
    expect(duelOutcomeForGuest('interrupted')).toBe('interrupted');
  });

  it('引擎战斗结果映射：胜利/失败/平局，其余按失败兜底', () => {
    expect(duelOutcomeFromCombatResult('victory')).toBe('win');
    expect(duelOutcomeFromCombatResult('defeat')).toBe('lose');
    expect(duelOutcomeFromCombatResult('draw')).toBe('draw');
    expect(duelOutcomeFromCombatResult('fled')).toBe('lose');
  });

  it('标题与战绩文案全中文且注明不计收益', () => {
    expect(duelOutcomeTitle('win')).toBe('对战胜利');
    expect(duelOutcomeTitle('interrupted')).toBe('对战中断');
    expect(duelOutcomeLogText('win', '阿呆')).toContain('本局不计收益');
    expect(duelOutcomeLogText('draw', '阿呆')).toContain('战平');
    expect(duelInterruptedLogText('阿呆')).toContain('中断');
  });
});
