/**
 * @fileoverview 本机角色快照构造（net/snapshot.ts）单元测试
 *
 * 覆盖范围：
 * 1. `collectCombatSkillIds`：只收集伤害型技能（队友 v1 能打的动作即上报白名单）
 * 2. `buildCharacterSnapshot`：未登录返回 null；昵称优先于角色名；
 *    六维与面板属性按字段直取（联机快照与本机面板同源，房主侧不重算）
 *
 * Mock 策略：角色与技能 Store 用替身，避免触达 IndexedDB 与装备 / 增益派生链。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia } from 'pinia';
import { createTestPinia } from '../../utils/setup';
import { buildCharacterSnapshot, collectCombatSkillIds } from '@/modules/net/snapshot';

const ALL_SKILLS = [
  { id: 'skill-smite', type: 'physical_damage' },
  { id: 'skill-fireball', type: 'magic_damage' },
  { id: 'skill-heal', type: 'healing' },
  { id: 'skill-buff', type: 'buff' }
];

const skillView = { skills: [...ALL_SKILLS] };

const characterView = {
  isLoggedIn: true,
  name: '银月',
  level: 12,
  className: '法师',
  raceName: '人类',
  /** N2：陷阱减伤判据取自「是否已选坐骑档位」，替身需带上这一项 */
  character: { mountChoices: [null, null] as (string | null)[] },
  effectiveStats: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 9 },
  attributes: {
    maxHp: 60,
    maxMana: 120,
    physicalAttack: 12,
    physicalDefense: 8,
    magicAttack: 45,
    magicDefense: 20,
    critChance: 0.1,
    dodgeChance: 0.05
  }
};

vi.mock('@/modules/character', () => ({ useCharacterStore: () => characterView }));
vi.mock('@/modules/skill', () => ({ useSkillStore: () => skillView }));

beforeEach(() => {
  setActivePinia(createTestPinia());
  skillView.skills = [...ALL_SKILLS];
  characterView.isLoggedIn = true;
  characterView.character.mountChoices = [null, null];
});

describe('net/snapshot 可上报技能', () => {
  it('只收集物理与魔法伤害型技能', () => {
    expect(collectCombatSkillIds()).toEqual(['skill-smite', 'skill-fireball']);
  });

  it('没有可用技能时返回空数组', () => {
    skillView.skills = [];

    expect(collectCombatSkillIds()).toEqual([]);
  });
});

describe('net/snapshot 角色快照', () => {
  it('未登录角色不产出快照', () => {
    characterView.isLoggedIn = false;

    expect(buildCharacterSnapshot('旅伴')).toBeNull();
  });

  it('昵称优先，未填昵称时回落角色名（调用方负责先 trim）', () => {
    expect(buildCharacterSnapshot('旅伴')?.name).toBe('旅伴');
    expect(buildCharacterSnapshot('')?.name).toBe('银月');
  });

  it('六维、面板属性与可上报技能按字段直取', () => {
    const snapshot = buildCharacterSnapshot('旅伴');

    expect(snapshot).toEqual({
      name: '旅伴',
      level: 12,
      className: '法师',
      raceName: '人类',
      stats: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 9 },
      attributes: {
        maxHp: 60,
        maxMana: 120,
        physicalAttack: 12,
        physicalDefense: 8,
        magicAttack: 45,
        magicDefense: 20,
        critChance: 0.1,
        dodgeChance: 0.05
      },
      skillIds: ['skill-smite', 'skill-fireball'],
      mounted: false
    });
  });

  it('已选坐骑档位时透出 mounted，供房主替队友复刻陷阱减伤', () => {
    characterView.character.mountChoices = ['mount_wolf', null];

    expect(buildCharacterSnapshot('旅伴')?.mounted).toBe(true);

    characterView.character.mountChoices = [null, null];
    expect(buildCharacterSnapshot('旅伴')?.mounted).toBe(false);
  });
});
