/**
 * 对战化身构造（net/netAvatar）单元测试
 *
 * 重点锁三件事：零奖励的四重数据口径、面板字段透传口径（暴击/闪避不再除 100）、
 * 普攻伤害区间为定值（消除随机方差）。
 */
import { describe, expect, it } from 'vitest';
import {
  NET_AVATAR_DANGER_LEVEL,
  NET_AVATAR_ICON,
  avatarDamageRange,
  avatarMaxMana,
  buildAvatarEnemy,
  inferAvatarAttackType
} from '@/modules/net';
import type { NetCharacterSnapshot } from '@/modules/net';

function makeSnapshot(over: Partial<NetCharacterSnapshot> = {}): NetCharacterSnapshot {
  return {
    name: '旅者',
    level: 12,
    className: '战士',
    raceName: '人类',
    stats: { str: 30, int: 8, agi: 14, vit: 22, wis: 6, cha: 5 },
    attributes: {
      maxHp: 320,
      maxMana: 90,
      physicalAttack: 100,
      physicalDefense: 55,
      magicAttack: 20,
      magicDefense: 30,
      critChance: 15,
      dodgeChance: 8
    },
    skillIds: ['warrior_slam', 'warrior_cleave'],
    ...over
  };
}

describe('inferAvatarAttackType', () => {
  it('物理面板更高时走物理', () => {
    expect(inferAvatarAttackType(makeSnapshot().attributes)).toBe('physical');
  });

  it('魔法面板更高时走魔法', () => {
    const snap = makeSnapshot();
    snap.attributes.magicAttack = 180;
    expect(inferAvatarAttackType(snap.attributes)).toBe('magical');
  });

  it('两项相等时保守取物理', () => {
    const snap = makeSnapshot();
    snap.attributes.magicAttack = snap.attributes.physicalAttack;
    expect(inferAvatarAttackType(snap.attributes)).toBe('physical');
  });
});

describe('avatarDamageRange', () => {
  it('区间上下界相等（定值，消除随机方差）', () => {
    expect(avatarDamageRange(100)).toEqual([60, 60]);
    expect(avatarDamageRange(0)).toEqual([0, 0]);
    expect(avatarDamageRange(-5)).toEqual([0, 0]);
  });

  it('按 0.6 系数四舍五入', () => {
    expect(avatarDamageRange(33)).toEqual([20, 20]);
  });
});

describe('buildAvatarEnemy', () => {
  it('零奖励字段全套归零，dataId 留空使任务与图鉴侧看不见它', () => {
    const enemy = buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.dataId).toBe('');
    expect(enemy.expReward).toBe(0);
    expect(enemy.goldReward).toBe(0);
    expect(enemy.xp).toBe(0);
    expect(enemy.gold).toBe(0);
    expect(enemy.drops).toEqual([]);
    expect(enemy.origin).toBe('native');
  });

  it('展示名带昵称前缀，昵称为空时退化为「对手」', () => {
    expect(buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '阿呆' }).name).toBe('对手·阿呆');
    expect(buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '   ' }).name).toBe('对手');
  });

  it('六维与面板原值透传，暴击/闪避保持 0-100 口径', () => {
    const enemy = buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.stats).toEqual(makeSnapshot().stats);
    expect(enemy.level).toBe(12);
    expect(enemy.maxHp).toBe(320);
    expect(enemy.hp).toBe(320);
    expect(enemy.physicalAttack).toBe(100);
    expect(enemy.magicDefense).toBe(30);
    expect(enemy.critChance).toBe(15);
    expect(enemy.dodgeChance).toBe(8);
  });

  it('普攻区间取所选伤害类型的攻击面板', () => {
    const snap = makeSnapshot();
    snap.attributes.magicAttack = 200;
    const enemy = buildAvatarEnemy(snap, { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.attackType).toBe('magical');
    // 魔法攻击 200 → 200 × 0.6 = 120
    expect(enemy.damage).toEqual([120, 120]);
  });

  it('技能池复制自快照（不与快照共用同一数组引用）', () => {
    const snap = makeSnapshot();
    const enemy = buildAvatarEnemy(snap, { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.skillPool).toEqual(['warrior_slam', 'warrior_cleave']);
    enemy.skillPool?.push('extra');
    expect(snap.skillIds).toHaveLength(2);
  });

  it('非 Boss：不触发 Boss 特性初始化与出场演出', () => {
    const enemy = buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.isBoss).toBe(false);
  });

  it('不设 aiStrategy（远控判据不在数据枚举上）', () => {
    const enemy = buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.aiStrategy).toBeUndefined();
  });

  it('固定图标与危险度档位沿用现成血条样式', () => {
    const enemy = buildAvatarEnemy(makeSnapshot(), { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.icon).toBe(NET_AVATAR_ICON);
    expect(enemy.dangerLevel).toBe(NET_AVATAR_DANGER_LEVEL);
  });

  it('非法数值兜底为最小可战斗值（面板缺失不会造出 0 血单位）', () => {
    const snap = makeSnapshot();
    snap.attributes.maxHp = 0;
    snap.level = 0;
    const enemy = buildAvatarEnemy(snap, { enemyId: 'net-avatar:p1', nick: '阿呆' });
    expect(enemy.hp).toBe(1);
    expect(enemy.maxHp).toBe(1);
    expect(enemy.level).toBe(1);
  });
});

describe('avatarMaxMana', () => {
  it('取面板法力上限，缺失按 0', () => {
    expect(avatarMaxMana(makeSnapshot())).toBe(90);
    const snap = makeSnapshot();
    snap.attributes.maxMana = undefined as unknown as number;
    expect(avatarMaxMana(snap)).toBe(0);
  });
});
