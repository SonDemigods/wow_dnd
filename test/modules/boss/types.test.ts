/**
 * @fileoverview boss/types.ts 单源词表测试
 *
 * 「战斗日志有英文变量」修复：机制触发日志的中文名此前是 useInitiative 的本地私有表
 * + `|| mechType` 英文兜底；收口为 `BOSS_MECHANIC_NAMES` 单源后钉住：
 * 1. 词表与 `BOSS_MECHANIC_TYPES` 枚举闸键集一致（新增机制必须同步登记中文名）；
 * 2. 中文名不得含英文；
 * 3. 未登记类型兜底「未知机制」，不回显英文原文。
 */
import { describe, it, expect } from 'vitest';
import { BOSS_MECHANIC_TYPES, BOSS_MECHANIC_NAMES, getBossMechanicName } from '@/modules/boss/types';

describe('BOSS_MECHANIC_NAMES 机制中文名单源', () => {
  it('键集与机制枚举白名单逐项一致（编译期 Record + 运行期键集双重钉）', () => {
    expect(Object.keys(BOSS_MECHANIC_NAMES).sort()).toEqual([...BOSS_MECHANIC_TYPES].sort());
  });

  it('全部机制中文名不含英文字母', () => {
    for (const [key, name] of Object.entries(BOSS_MECHANIC_NAMES)) {
      expect(/[A-Za-z]/.test(name), `${key} 的中文名「${name}」含英文`).toBe(false);
    }
  });

  it('已登记机制返回中文名；未登记类型兜底「未知机制」不回显英文', () => {
    expect(getBossMechanicName('enrage')).toBe('狂暴');
    expect(getBossMechanicName('counter_stance')).toBe('反击姿态');
    expect(getBossMechanicName('endrage')).toBe('未知机制');
  });
});
