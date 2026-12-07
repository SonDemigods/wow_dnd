/**
 * @fileoverview 战斗事件 → 动画指令调度测试（3D 化改造 D2）
 * @description 覆盖事件拆分、优先级抢占、通道互斥与队列上限。
 *   3D 战斗舞台的观感（暴击压过普攻、受击不打断召唤等）全部由这些规则决定，
 *   因此把它们从渲染层剥离成纯函数单测。
 */

import { describe, it, expect } from 'vitest';
import {
  ANIM_PROFILES,
  PLAYER_UNIT_ID,
  STAGE_UNIT_ID,
  createAnimDirector,
  enemyUnitId,
  friendlyUnitId,
  isPlayerSide,
  isVictoryResult,
  makeCommand,
  planBlockedCommands,
  planBossCommands,
  planDamageCommands,
  planDodgeCommands,
  planEndCommands,
  planHealCommands,
  planPetCommands,
} from '@/components/three/composables/useEventAnimDirector';
import type { AnimCommand } from '@/components/three/composables/useEventAnimDirector';

/** 构造一条最简指令（只关心通道与优先级时用） */
function cmd(targetId: string, action: AnimCommand['action']): AnimCommand {
  return makeCommand(targetId, action);
}

describe('单位键推导', () => {
  it('宠物与玩家同属我方', () => {
    expect(isPlayerSide('player')).toBe(true);
    expect(isPlayerSide('pet')).toBe(true);
    expect(isPlayerSide('enemy')).toBe(false);
    expect(isPlayerSide(undefined)).toBe(false);
  });

  it('敌方键优先取 enemyId，缺失时退回名字再退回 unknown', () => {
    expect(enemyUnitId('mob_gnoll', '豺狼人')).toBe('enemy:mob_gnoll');
    expect(enemyUnitId(undefined, '豺狼人')).toBe('enemy:豺狼人');
    expect(enemyUnitId(undefined, undefined)).toBe('enemy:unknown');
  });

  it('我方宠物按名字分键，玩家恒为 player', () => {
    expect(friendlyUnitId('pet', '灰狼')).toBe('pet:灰狼');
    expect(friendlyUnitId('player', '任意')).toBe(PLAYER_UNIT_ID);
    expect(friendlyUnitId(undefined, '任意')).toBe(PLAYER_UNIT_ID);
  });
});

describe('planDamageCommands 事件拆分', () => {
  it('玩家攻击拆成"我方出手 + 敌方受击"两条', () => {
    const commands = planDamageCommands({
      amount: 12,
      damageType: 'physical',
      targetName: '豺狼人',
      actorType: 'player',
      enemyId: 'mob_gnoll',
    });
    expect(commands).toHaveLength(2);
    expect(commands[0]).toMatchObject({ targetId: PLAYER_UNIT_ID, action: 'attack', channel: 'act' });
    expect(commands[1]).toMatchObject({ targetId: 'enemy:mob_gnoll', action: 'hurt', channel: 'react' });
    expect(commands[1].payload).toMatchObject({ amount: 12, tone: 'damage', damageType: 'physical' });
  });

  it('魔法伤害把出手动作换成 cast', () => {
    const [attacker] = planDamageCommands({
      amount: 30,
      damageType: 'magic',
      targetName: '豺狼人',
      actorType: 'player',
      enemyId: 'mob_gnoll',
    });
    expect(attacker.action).toBe('cast');
  });

  it('敌方攻击的受击方落到 player，出手方按 enemyId 定位', () => {
    const commands = planDamageCommands({
      amount: 8,
      damageType: 'physical',
      targetName: '勇者',
      actorType: 'enemy',
      enemyId: 'mob_ogre',
    });
    expect(commands[0].targetId).toBe('enemy:mob_ogre');
    expect(commands[1].targetId).toBe(PLAYER_UNIT_ID);
  });

  it('暴击追加顿帧与震镜两条舞台级指令', () => {
    const commands = planDamageCommands({
      amount: 40,
      damageType: 'physical',
      targetName: '豺狼人',
      actorType: 'player',
      enemyId: 'mob_gnoll',
      isCrit: true,
    });
    expect(commands).toHaveLength(4);
    expect(commands[1].action).toBe('crit_react');
    expect(commands[1].payload?.tone).toBe('crit');
    expect(commands.slice(2).map(c => c.action)).toEqual(['hit_stop', 'shake_camera']);
    expect(commands[2].targetId).toBe(STAGE_UNIT_ID);
  });

  it('宠物出手落在我方宠物键上', () => {
    const [attacker] = planDamageCommands({
      amount: 6,
      damageType: 'physical',
      targetName: '豺狼人',
      actorType: 'pet',
      enemyId: 'mob_boar',
      attackerName: '灰狼',
    });
    expect(attacker.targetId).toBe('pet:灰狼');
  });
});

describe('其余事件的指令规划', () => {
  it('治疗落在受疗方', () => {
    const [heal] = planHealCommands({ amount: 20, healType: 'health', targetName: '勇者' });
    expect(heal).toMatchObject({ targetId: PLAYER_UNIT_ID, action: 'heal' });
    expect(heal.payload).toMatchObject({ amount: 20, tone: 'heal' });
  });

  it('闪避让闪避方进 react 通道并带"闪避"飘字', () => {
    const commands = planDodgeCommands({ attackerName: '勇者', dodgerName: '豺狼人', dodgerType: 'enemy', attackerType: 'player' });
    expect(commands[0].targetId).toBe(PLAYER_UNIT_ID);
    expect(commands[1]).toMatchObject({ targetId: 'enemy:豺狼人', action: 'dodge' });
    expect(commands[1].payload?.tone).toBe('miss');
  });

  it('免疫与吸收共用 shield 动作但飘字不同', () => {
    const immune = planBlockedCommands({ enemyId: 'mob_iron_dwarf', enemyName: '铁人', reason: 'immune', amount: 9 });
    const absorb = planBlockedCommands({ enemyId: 'mob_iron_dwarf', enemyName: '铁人', reason: 'absorb', amount: 4 });
    expect(immune[0].action).toBe('shield');
    expect(immune[0].payload?.text).toBe('免疫');
    expect(absorb[0].payload?.text).toBe('吸收');
  });

  it('召唤与阵亡分别映射到 summon / die', () => {
    expect(planPetCommands('summoned', '灰狼')[0].action).toBe('summon');
    expect(planPetCommands('died', '灰狼')[0].action).toBe('die');
    expect(planPetCommands('died', '灰狼')[0].targetId).toBe('pet:灰狼');
  });

  it('Boss 登场与阶段转换都拉镜', () => {
    const intro = planBossCommands('intro', '巫妖');
    expect(intro.map(c => c.action)).toEqual(['phase', 'shake_camera']);
    expect(intro[0].payload?.text).toBe('巫妖');
    expect(planBossCommands('phase')[0].channel).toBe('stage');
  });

  it('战斗结束按结果选胜负演出', () => {
    expect(planEndCommands(true)[0].action).toBe('victory');
    expect(planEndCommands(false)[0].action).toBe('defeat');
    expect(isVictoryResult('victory')).toBe(true);
    expect(isVictoryResult('defeat')).toBe(false);
    expect(isVictoryResult(undefined)).toBe(false);
  });

  it('每条 profile 的通道与优先级都有定义（防止新增动作漏配）', () => {
    for (const action of Object.keys(ANIM_PROFILES) as AnimCommand['action'][]) {
      const command = cmd('x', action);
      expect(command.priority).toBeTypeOf('number');
      expect(['act', 'react', 'stage']).toContain(command.channel);
      expect(command.duration).toBeGreaterThan(0);
    }
  });
});

describe('createAnimDirector 调度规则', () => {
  it('同通道在播时低优先级指令被丢弃', () => {
    const director = createAnimDirector();
    const now = 1000;
    expect(director.push(cmd('u1', 'attack'), now)).toBe(true);
    expect(director.drain(now)).toHaveLength(1);
    // attack 通道被占到 now+420，idle（优先级更低）无权插队
    expect(director.push(cmd('u1', 'idle'), now + 10)).toBe(false);
  });

  it('同通道在播时高优先级指令可以抢占', () => {
    const director = createAnimDirector();
    const now = 1000;
    director.push(cmd('u1', 'attack'), now);
    director.drain(now);
    expect(director.push(cmd('u1', 'die'), now + 10)).toBe(true);
  });

  it('不同单位、不同通道互不阻塞', () => {
    const director = createAnimDirector();
    const now = 1000;
    expect(director.push(cmd('player', 'attack'), now)).toBe(true);
    expect(director.push(cmd('enemy:mob_ogre', 'hurt'), now)).toBe(true);
    expect(director.push(cmd(STAGE_UNIT_ID, 'hit_stop'), now)).toBe(true);
    expect(director.drain(now)).toHaveLength(3);
  });

  it('待播队列同键只保留优先级最高的一条', () => {
    const director = createAnimDirector();
    const now = 1000;
    director.push(cmd('u1', 'attack'), now);
    director.push(cmd('u1', 'idle'), now);
    expect(director.peek()).toHaveLength(1);
    expect(director.peek()[0].action).toBe('attack');
  });

  it('同键同优先级的重复事件在抑制窗口内被合流', () => {
    const director = createAnimDirector({ debounceMs: 80 });
    const now = 1000;
    expect(director.push(cmd('u1', 'attack'), now)).toBe(true);
    expect(director.push(cmd('u1', 'attack'), now + 20)).toBe(false);
    // 超出抑制窗口后同类事件可以再次入队（连续两次普攻不能被吞）
    expect(director.push(cmd('u1', 'attack'), now + 200)).toBe(true);
  });

  it('队列到上限时丢弃最低优先级项，满队列不接纳更低优先级', () => {
    const director = createAnimDirector({ maxQueue: 2, debounceMs: 0 });
    const now = 1000;
    expect(director.push(cmd('a', 'idle'), now)).toBe(true);
    expect(director.push(cmd('b', 'attack'), now)).toBe(true);
    expect(director.push(cmd('c', 'phase'), now)).toBe(true);
    const kept = director.peek().map(c => c.targetId);
    expect(kept).toContain('c');
    expect(kept).not.toContain('a');
    expect(director.push(cmd('d', 'idle'), now)).toBe(false);
  });

  it('complete 释放通道后同通道指令可以再次播放', () => {
    const director = createAnimDirector();
    const now = 1000;
    const command = cmd('u1', 'attack');
    director.push(command, now);
    director.drain(now);
    expect(director.isBusy('u1', 'act', now)).toBe(true);
    director.complete(command, now + 100);
    expect(director.isBusy('u1', 'act', now + 100)).toBe(false);
    expect(director.push(cmd('u1', 'attack'), now + 100)).toBe(true);
  });

  it('drain 按优先级降序、同优先级短动作先行', () => {
    const director = createAnimDirector();
    const now = 1000;
    director.push(cmd('a', 'attack'), now);
    director.push(cmd('b', 'hit_stop'), now);
    director.push(cmd('c', 'cast'), now);
    const order = director.drain(now).map(c => c.action);
    expect(order).toEqual(['hit_stop', 'cast', 'attack']);
  });

  it('reset 清空待播与在播', () => {
    const director = createAnimDirector();
    director.push(cmd('u1', 'attack'), 1000);
    director.drain(1000);
    director.reset();
    expect(director.peek()).toEqual([]);
    expect(director.isBusy('u1', 'act', 1000)).toBe(false);
  });
});
