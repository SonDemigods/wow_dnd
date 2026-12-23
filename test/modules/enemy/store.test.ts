/**
 * @fileoverview 敌人模块 Pinia Store 单元测试
 *
 * 覆盖 useEnemyStore 的：
 * 1. State 初始值（activeEnemyIds/enemiesCache 为空、enemies/enemiesCount 派生为空/0）
 * 2. Actions：
 *    - createEnemy（普通表命中 / 回退 Boss 表 / 均未命中返回 null / 未注入 Boss 回调）
 *    - takeDamage（扣血 / 致死 / 不存在敌人 / hp 下限 clamp 0）
 *    - getEnemyById（命中 / 未命中）
 *    - tickCooldowns（指定敌人递减 / 全量递减 / 归零移除）
 *    - getCooldownRemaining / getAvailableSkills / useSkill / calculateDamage / deleteEnemy
 *      （P15-714：clearAll 因全库零调用方已删除，批量清理由逐个 deleteEnemy 承载）
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - enemyDbService 全量 mock，避免触碰真实 IndexedDB。
 *  - enemy/service 的 createEnemyInstance / calculateEnemyDamage 全量 mock。
 *  - Boss 回退创建通过 setBossCreateFn 注入 bossCreateFnMock（阶段四：不再 mock boss/db、boss/service，
 *    enemy 模块已切断对 boss 模块的静态依赖，Boss 创建逻辑由 GameBootstrap 注入回调承载）。
 *  - skillsStore 通过 vi.hoisted 共享 getSkill spy（store 内部 useSkillStore() 获取实例）。
 *  - skillCooldowns 为 store 内部状态未导出，通过 useSkill 写入 + getCooldownRemaining 读取间接验证。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestPinia } from '../../utils/setup';
import { errorHandler } from '@/services/ErrorHandler';
import type { EnemyInstance, EnemyData } from '@/modules/enemy/types';
import type { Skill } from '@/modules/skill/types';
import type { Stats } from '@/modules/character/types';

/** mock 普通怪物 DB 层 */
vi.mock('@/modules/enemy/db', () => ({
  enemyDbService: {
    getEnemyTemplate: vi.fn(),
  },
}));

/** mock enemy service 纯函数 */
vi.mock('@/modules/enemy/service', () => ({
  createEnemyInstance: vi.fn(),
  calculateEnemyDamage: vi.fn(),
}));

/** 通过 vi.hoisted 共享 skillsStore.getSkill spy */
const skillStoreMocks = vi.hoisted(() => ({
  getSkill: vi.fn(),
}));
vi.mock('@/modules/skill/store', () => ({
  useSkillStore: vi.fn(() => ({ getSkill: skillStoreMocks.getSkill })),
}));

/**
 * Boss 创建回调 mock（阶段四：替代对 boss/db、boss/service 的直接 mock）
 *
 * enemy/store 通过 setBossCreateFn 注入的回调实现 Boss 回退创建，
 * 测试中直接注入此 mock，验证 enemy store 是否正确调用回调、处理返回值。
 * Boss 回调内部逻辑（bossDbService + createBossInstance）由 GameBootstrap 测试覆盖。
 */
const bossCreateFnMock = vi.fn();

/** 从 mock 中取出 spy 引用，便于断言 */
import { enemyDbService } from '@/modules/enemy/db';
import { ENEMY_SKILL_COEFFICIENT_DEFAULT } from '@/config/combat';
import { createEnemyInstance, calculateEnemyDamage } from '@/modules/enemy/service';
import { useEnemyStore, setBossCreateFn } from '@/modules/enemy/store';
import { ENEMY_HEAL_HP_RATIO } from '@/config/combat';

// ==================== 测试数据构造 helper ====================

function makeStats(o: Partial<Stats> = {}): Stats {
  return { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...o };
}

function makeEnemyInstance(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'enemy-1',
    dataId: 'mob-1',
    name: '哥布林',
    icon: 'game-icons:goblin',
    maxHp: 100,
    hp: 100,
    damage: [5, 10],
    xp: 20,
    gold: 10,
    dangerLevel: '普通',
    level: 1,
    stats: makeStats(),
    expReward: 20,
    goldReward: 10,
    physicalAttack: 12,
    physicalDefense: 4,
    magicAttack: 5,
    magicDefense: 3,
    ...o,
  } as EnemyInstance;
}

function makeEnemyTemplate(o: Partial<EnemyData> = {}): EnemyData {
  return {
    id: 'mob-1',
    name: '哥布林',
    icon: 'game-icons:goblin',
    maxHp: 100,
    damage: [5, 10],
    xp: 20,
    gold: 10,
    dangerLevel: '普通',
    ...o,
  } as EnemyData;
}

function makeSkill(o: Partial<Skill> = {}): Skill {
  return {
    id: 'sk-1',
    name: '猛击',
    icon: 'i',
    description: 'd',
    mpCost: 0,
    type: 'physical_damage',
    effect: { type: 'physical_damage', value: 5, coefficient: 1 },
    unlockLevel: 1,
    ...o,
  } as Skill;
}

// ==================== 测试用例 ====================

describe('useEnemyStore - 敌人 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    // 默认：Boss 创建回调返回 null（Boss 表未命中）
    bossCreateFnMock.mockResolvedValue(null);
    // 注入 Boss 创建回调（阶段四：替代 enemy → boss 静态依赖）
    setBossCreateFn(bossCreateFnMock);
  });

  afterEach(() => {
    // 清除 Boss 创建回调注入，避免泄漏到其他测试文件
    setBossCreateFn(null);
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('activeEnemyIds 初始为空数组', () => {
      const store = useEnemyStore();
      expect(store.activeEnemyIds).toEqual([]);
    });

    it('enemiesCache 初始为空对象', () => {
      const store = useEnemyStore();
      expect(store.enemiesCache).toEqual({});
    });

    it('enemies/enemiesCount 初始为空数组/0', () => {
      const store = useEnemyStore();
      expect(store.enemies).toEqual([]);
      expect(store.enemiesCount).toBe(0);
    });
  });

  // -------------------- Action: createEnemy --------------------
  describe('Action: createEnemy', () => {
    it('普通怪物表命中：调用 createEnemyInstance、加入缓存与活跃列表、返回实例', async () => {
      const template = makeEnemyTemplate();
      const enemy = makeEnemyInstance({ id: 'enemy-x' });
      vi.mocked(enemyDbService.getEnemyTemplate).mockResolvedValueOnce(template);
      vi.mocked(createEnemyInstance).mockReturnValueOnce(enemy);

      const store = useEnemyStore();
      const result = await store.createEnemy('mob-1', 3);

      expect(enemyDbService.getEnemyTemplate).toHaveBeenCalledWith('mob-1');
      expect(createEnemyInstance).toHaveBeenCalledWith(template, 3);
      // 普通表命中时不应触发 Boss 回退回调
      expect(bossCreateFnMock).not.toHaveBeenCalled();
      expect(result).toEqual(enemy);
      expect(store.activeEnemyIds).toContain('enemy-x');
      expect(store.enemiesCache['enemy-x']).toEqual(enemy);
    });

    it('普通表未命中时回退 Boss 表：通过注入的 bossCreateFn 创建并加入缓存', async () => {
      vi.mocked(enemyDbService.getEnemyTemplate).mockResolvedValueOnce(null);
      const boss = makeEnemyInstance({ id: 'boss-x', isBoss: true });
      bossCreateFnMock.mockResolvedValueOnce(boss);

      const store = useEnemyStore();
      const result = await store.createEnemy('boss-1', 5);

      // 验证 enemy store 将 (dataId, level) 透传给注入的回调
      expect(bossCreateFnMock).toHaveBeenCalledWith('boss-1', 5);
      expect(result).toEqual(boss);
      expect(store.activeEnemyIds).toContain('boss-x');
      expect(store.enemiesCache['boss-x']).toEqual(boss);
    });

    it('普通表与 Boss 表均未命中时返回 null 且不写入缓存', async () => {
      vi.mocked(enemyDbService.getEnemyTemplate).mockResolvedValueOnce(null);
      // bossCreateFnMock 默认返回 null（在 beforeEach 中设置）

      const store = useEnemyStore();
      const result = await store.createEnemy('not-exist', 1);

      expect(bossCreateFnMock).toHaveBeenCalledWith('not-exist', 1);
      expect(result).toBeNull();
      expect(store.activeEnemyIds).toEqual([]);
      expect(store.enemiesCache).toEqual({});
    });

    it('未注入 Boss 创建回调时：普通表未命中直接返回 null，不抛错', async () => {
      vi.mocked(enemyDbService.getEnemyTemplate).mockResolvedValueOnce(null);
      // 清除回调注入，覆盖 store 中 `if (bossCreateFn)` 的 false 分支
      setBossCreateFn(null);

      const store = useEnemyStore();
      const result = await store.createEnemy('not-exist', 1);

      expect(bossCreateFnMock).not.toHaveBeenCalled();
      expect(result).toBeNull();
      expect(store.activeEnemyIds).toEqual([]);
      expect(store.enemiesCache).toEqual({});
    });
  });

  // -------------------- Action: takeDamage --------------------
  describe('Action: takeDamage', () => {
    it('不存在的敌人返回 false', () => {
      const store = useEnemyStore();
      expect(store.takeDamage('no-id', 10)).toBe(false);
    });

    it('扣血未致死返回 false 并更新 hp', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { 'e1': makeEnemyInstance({ id: 'e1', hp: 100 }) } });
      expect(store.takeDamage('e1', 30)).toBe(false);
      expect(store.enemiesCache['e1'].hp).toBe(70);
    });

    it('扣血致死返回 true 且 hp 为 0', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { 'e1': makeEnemyInstance({ id: 'e1', hp: 20 }) } });
      expect(store.takeDamage('e1', 20)).toBe(true);
      expect(store.enemiesCache['e1'].hp).toBe(0);
    });

    it('伤害超过当前 hp 时 clamp 到 0 并返回 true', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { 'e1': makeEnemyInstance({ id: 'e1', hp: 10 }) } });
      expect(store.takeDamage('e1', 999)).toBe(true);
      expect(store.enemiesCache['e1'].hp).toBe(0);
    });

    // P20-001 修复：返回值语义收窄为「本次伤害造成击杀」，尸体不再被判为再次击杀
    it('对 hp≤0 的敌人造成伤害返回 false 且 hp 保持 0', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { 'e1': makeEnemyInstance({ id: 'e1', hp: 0 }) } });
      expect(store.takeDamage('e1', 30)).toBe(false);
      expect(store.enemiesCache['e1'].hp).toBe(0);
    });

    it('同一敌人连续两次致命伤害只有第一次返回 true（击杀只计一次）', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { 'e1': makeEnemyInstance({ id: 'e1', hp: 20 }) } });
      expect(store.takeDamage('e1', 20)).toBe(true);
      expect(store.takeDamage('e1', 20)).toBe(false);
      expect(store.enemiesCache['e1'].hp).toBe(0);
    });
  });

  // -------------------- Action: getEnemyById --------------------
  describe('Action: getEnemyById', () => {
    it('命中返回敌人实例', () => {
      const store = useEnemyStore();
      const enemy = makeEnemyInstance({ id: 'e1' });
      store.$patch({ enemiesCache: { e1: enemy } });
      expect(store.getEnemyById('e1')).toEqual(enemy);
    });

    it('未命中返回 null', () => {
      const store = useEnemyStore();
      expect(store.getEnemyById('no-id')).toBeNull();
    });
  });

  // -------------------- Action: tickCooldowns / getCooldownRemaining --------------------
  describe('Action: tickCooldowns / getCooldownRemaining', () => {
    it('无冷却时 getCooldownRemaining 返回 0', () => {
      const store = useEnemyStore();
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });

    it('通过 useSkill 写入冷却后递减，归零后移除（P15-400：cooldown=2 → 存 3）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(makeSkill({ id: 'sk-1', cooldown: 2 }));

      store.useSkill('e1', 'sk-1');
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(3);

      store.tickCooldowns('e1');
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(2);

      store.tickCooldowns('e1');
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(1);

      store.tickCooldowns('e1');
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });

    it('不传 enemyId 时推进所有敌人冷却（P15-400：cooldown=1 → 存 2，一次 tick 后仍封锁）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }),
          e2: makeEnemyInstance({ id: 'e2', skillPool: ['sk-2'] }),
        },
      });
      skillStoreMocks.getSkill.mockImplementation((sid: string) => makeSkill({ id: sid, cooldown: 1 }));

      store.useSkill('e1', 'sk-1');
      store.useSkill('e2', 'sk-2');
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(2);
      expect(store.getCooldownRemaining('e2', 'sk-2')).toBe(2);

      // 第一次 tick：2→1，仍封锁（被完整封锁的那 1 个自身回合）
      store.tickCooldowns();
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(1);
      expect(store.getCooldownRemaining('e2', 'sk-2')).toBe(1);

      // 第二次 tick：1→0 移除，解冻
      store.tickCooldowns();
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
      expect(store.getCooldownRemaining('e2', 'sk-2')).toBe(0);
    });

    it('P15-702：cooldown=2 施放后连续 2 个自身回合不可选，第 3 个自身回合恢复可选', () => {
      // P15-702：敌人冷却与玩家侧（P15-400）同口径——cooldown=N 完整封锁 N 个自身回合。
      // 自身回合口径与 useInitiative 一致：回合内先 tickCooldowns 再由 AI 读取 getAvailableSkills 决策。
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(makeSkill({ id: 'sk-1', cooldown: 2 }));
      /** 模拟一个敌人自身回合：先推进冷却，再取可选技能 */
      const ownTurnSkillIds = (): string[] => {
        store.tickCooldowns('e1');
        return store.getAvailableSkills('e1').map(s => s.id);
      };

      // Act：施放当回合（T0）技能可选且成功施放
      expect(store.getAvailableSkills('e1').map(s => s.id)).toContain('sk-1');
      expect(store.useSkill('e1', 'sk-1').success).toBe(true);

      // Assert：随后 2 个自身回合均不可再选该技能
      expect(ownTurnSkillIds()).not.toContain('sk-1');
      expect(ownTurnSkillIds()).not.toContain('sk-1');
      // 第 3 个自身回合冷却归零，恢复可选
      expect(ownTurnSkillIds()).toContain('sk-1');
    });

    it('tickCooldowns 对无冷却记录的敌人直接返回（行 222 true 分支）', () => {
      const store = useEnemyStore();
      // 敌人 e1 存在但无冷却记录，tickCooldowns 不应报错
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) },
      });
      expect(() => store.tickCooldowns('e1')).not.toThrow();
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });
  });

  // -------------------- Action: useSkill --------------------
  describe('Action: useSkill', () => {
    it('敌人不存在时返回失败', () => {
      const store = useEnemyStore();
      const result = store.useSkill('no-id', 'sk-1');
      expect(result).toEqual({ success: false, damage: 0, isHeal: false });
    });

    it('技能不存在时返回失败', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { e1: makeEnemyInstance({ id: 'e1' }) } });
      skillStoreMocks.getSkill.mockReturnValue(null);
      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(false);
      expect(result.damage).toBe(0);
    });

    it('攻击技能：返回正伤害并记录冷却', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', physicalAttack: 20, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'physical_damage', cooldown: 2, effect: { type: 'physical_damage', value: 5, coefficient: 1 } })
      );

      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(true);
      expect(result.isHeal).toBe(false);
      // baseDamage = round(20 * 1 + 5) = 25
      expect(result.damage).toBe(25);
      // P15-400：cooldown=2 → 内部记录 N+1=3
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(3);
    });

    /**
     * P20-033①：治疗量口径单源化——以技能配置的 `effect.value` 为权威，
     * 缺省/为 0 才回落到 `maxHp × ENEMY_HEAL_HP_RATIO`；`coefficient` 不参与治疗量。
     * 旧实现完全忽略 `effect.value`，`soul_drain` 配的 25 白配。
     */
    it('治疗技能：按技能配置的 effect.value 回血，damage 为负值（P20-033①）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', hp: 30, maxHp: 100, magicAttack: 10, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'health_restore', cooldown: 1, effect: { type: 'health_restore', value: 20, coefficient: 1 } })
      );

      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(true);
      expect(result.isHeal).toBe(true);
      // 配置 value=20 → 回 20（旧实现会回 100×15%=15，配置被忽略）
      expect(result.damage).toBe(-20);
      expect(store.enemiesCache['e1'].hp).toBe(50);
    });

    it('治疗技能：未配置 effect.value 时回落 maxHp × ENEMY_HEAL_HP_RATIO（P20-033①）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', hp: 30, maxHp: 200, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'health_restore', cooldown: 1, effect: { type: 'health_restore', value: 0 } })
      );

      const result = store.useSkill('e1', 'sk-1');

      expect(result.damage).toBe(-Math.floor(200 * ENEMY_HEAL_HP_RATIO));
      expect(store.enemiesCache['e1'].hp).toBe(30 + Math.floor(200 * ENEMY_HEAL_HP_RATIO));
    });

    it('治疗技能：治疗量不超过缺失生命（不溢出治疗，P20-033①）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', hp: 95, maxHp: 100, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'health_restore', cooldown: 1, effect: { type: 'health_restore', value: 40 } })
      );

      const result = store.useSkill('e1', 'sk-1');

      expect(result.damage).toBe(-5);
      expect(store.enemiesCache['e1'].hp).toBe(100);
    });

    it('buff 技能：返回 buffs 列表', () => {
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) } });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({
          id: 'sk-1', type: 'buff', cooldown: 1,
          buffs: [{ type: 'attack_up' as never, value: 10, turns: 3 }],
        })
      );

      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(true);
      expect(result.isBuff).toBe(true);
      expect(result.damage).toBe(0);
      expect(result.buffs).toEqual([{ type: 'attack_up', value: 10, turns: 3 }]);
    });

    it('P15-716：buff 技能无 buffs 数组时判为施法失败，不扣冷却', () => {
      // Arrange：buffs 字段未设置（undefined），技能无任何可施加效果
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) } });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'buff', cooldown: 1 })
      );

      // Act
      const result = store.useSkill('e1', 'sk-1');

      // Assert：施法失败且无 buffs 回传（调用方据此回退普攻、不记"获得增益"日志）
      expect(result.success).toBe(false);
      expect(result.isBuff).toBeUndefined();
      expect(result.buffs).toBeUndefined();
      // 冷却未记录（原实现会白扣 1 回合冷却）
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });

    it('P15-716：buffs 为空数组同样判为施法失败，不扣冷却', () => {
      // Arrange：后台把 buffs 配成空数组（原实现空数组亦 truthy → 记冷却 + 记日志）
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) } });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'debuff', cooldown: 2, buffs: [] })
      );

      // Act
      const result = store.useSkill('e1', 'sk-1');

      // Assert
      expect(result.success).toBe(false);
      expect(result.isBuff).toBeUndefined();
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });

    it('P15-710：mana_restore 技能按空操作处理，返回失败并上报（不扣冷却）', () => {
      // Arrange：敌人无 MP/资源体系，mana_restore 无可恢复目标
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', hp: 50, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'mana_restore', cooldown: 1, effect: { type: 'mana_restore', value: 20, coefficient: 1 } })
      );
      const reportSpy = vi.spyOn(errorHandler, 'report').mockImplementation(() => {});

      // Act
      const result = store.useSkill('e1', 'sk-1');

      // Assert：不治疗、不产出正数伤害、不扣冷却，且留下可观测上报
      expect(result).toEqual({ success: false, damage: 0, isHeal: false });
      expect(store.getEnemyById('e1')!.hp).toBe(50);
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      reportSpy.mockRestore();
    });

    it('魔法伤害技能：使用 magicAttack 计算伤害（行 191 magic_damage 分支）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', magicAttack: 15, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({
          id: 'sk-1',
          type: 'magic_damage',
          cooldown: 1,
          effect: { type: 'magic_damage', value: 5, coefficient: 2 },
        })
      );

      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(true);
      // baseDamage = round(15 * 2 + 5) = 35
      expect(result.damage).toBe(35);
    });

    it('攻击属性为 undefined 时回退到 10（行 191 ?? 10 分支）', () => {
      const store = useEnemyStore();
      // physicalAttack 和 magicAttack 都未设置（undefined）
      store.$patch({
        enemiesCache: {
          e1: makeEnemyInstance({ id: 'e1', physicalAttack: undefined as unknown as number, magicAttack: undefined as unknown as number, skillPool: ['sk-1'] }),
        },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({
          id: 'sk-1',
          type: 'physical_damage',
          cooldown: 0,
          effect: { type: 'physical_damage', value: 5, coefficient: 1 },
        })
      );

      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(true);
      // baseDamage = round(10 * 1 + 5) = 15（attackStat 回退到 10）
      expect(result.damage).toBe(15);
    });

    it('effect.coefficient 缺省时回退到 ENEMY_SKILL_COEFFICIENT_DEFAULT（P21-016）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', physicalAttack: 20, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({
          id: 'sk-1',
          type: 'physical_damage',
          cooldown: 0,
          // coefficient 未设置，触发缺省分支（P21-016：缺省不再是 1.0）
          effect: { type: 'physical_damage', value: 5 } as any,
        })
      );

      const result = store.useSkill('e1', 'sk-1');
      expect(result.success).toBe(true);
      // P21-016 修复：漏配系数的缺省由 1.0 改为标定带中位值（0.5）。
      // 1.0 高于 P20-034 的标定上限 0.55 近一倍，"忘配"会静默变成一倍伤害加成
      expect(ENEMY_SKILL_COEFFICIENT_DEFAULT).toBe(0.5);
      // baseDamage = round(20 × 0.5 + 5) = 15（缺省系数走配置常量，不是硬编码）
      expect(result.damage).toBe(Math.round(20 * ENEMY_SKILL_COEFFICIENT_DEFAULT + 5));
    });

    it('显式声明的 coefficient 原样生效，缺省只在漏配时兜底（P21-016）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', physicalAttack: 20, skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({
          id: 'sk-1',
          type: 'physical_damage',
          cooldown: 0,
          effect: { type: 'physical_damage', value: 5, coefficient: 0.55 },
        })
      );

      const result = store.useSkill('e1', 'sk-1');
      // baseDamage = round(20 × 0.55 + 5) = 16（声明值优先，缺省不得覆盖）
      expect(result.damage).toBe(16);
    });

    it('cooldown 为 0 时不记录冷却（行 138 false 分支）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', type: 'physical_damage', cooldown: 0, effect: { type: 'physical_damage', value: 5, coefficient: 1 } })
      );

      store.useSkill('e1', 'sk-1');
      // cooldown=0 不应记录冷却
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });

    it('同一敌人连续使用多个技能：第二次 recordCooldown 时 skillCooldowns.value[id] 已存在（行 139 false 分支）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1', 'sk-2'] }) },
      });
      // 第一次使用 sk-1（cooldown=2），创建 skillCooldowns.value['e1']
      skillStoreMocks.getSkill.mockReturnValueOnce(
        makeSkill({ id: 'sk-1', type: 'physical_damage', cooldown: 2, effect: { type: 'physical_damage', value: 5, coefficient: 1 } })
      );
      store.useSkill('e1', 'sk-1');
      // P15-400：cooldown=2 → 内部记录 N+1=3
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(3);

      // 第二次使用 sk-2（cooldown=3），skillCooldowns.value['e1'] 已存在，走 false 分支
      skillStoreMocks.getSkill.mockReturnValueOnce(
        makeSkill({ id: 'sk-2', type: 'physical_damage', cooldown: 3, effect: { type: 'physical_damage', value: 5, coefficient: 1 } })
      );
      store.useSkill('e1', 'sk-2');
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(3);
      // P15-400：cooldown=3 → 内部记录 N+1=4
      expect(store.getCooldownRemaining('e1', 'sk-2')).toBe(4);
    });
  });

  // -------------------- Action: getAvailableSkills --------------------
  describe('Action: getAvailableSkills', () => {
    it('无敌人或无 skillPool 时返回空数组', () => {
      const store = useEnemyStore();
      expect(store.getAvailableSkills('no-id')).toEqual([]);
      store.$patch({ enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: [] }) } });
      expect(store.getAvailableSkills('e1')).toEqual([]);
    });

    it('过滤冷却中的技能并映射为简化结构', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1', 'sk-2'] }) },
      });
      skillStoreMocks.getSkill.mockImplementation((sid: string) => {
        if (sid === 'sk-1') return makeSkill({ id: 'sk-1', name: '攻击', type: 'physical_damage' });
        return makeSkill({ id: 'sk-2', name: '治疗', type: 'health_restore' });
      });
      // 先让 sk-1 进入冷却
      skillStoreMocks.getSkill.mockReturnValueOnce(makeSkill({ id: 'sk-1', name: '攻击', type: 'physical_damage', cooldown: 2 }));
      store.useSkill('e1', 'sk-1');

      const available = store.getAvailableSkills('e1');
      // sk-1 在冷却中应被过滤，仅剩 sk-2
      expect(available).toEqual([{ id: 'sk-2', name: '治疗', isHeal: true, isBuff: false }]);
    });

    it('mana_restore 类型技能 isHeal 为 true（行 126 || 右侧分支）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', name: '法力恢复', type: 'mana_restore' })
      );

      const available = store.getAvailableSkills('e1');
      expect(available).toEqual([{ id: 'sk-1', name: '法力恢复', isHeal: true, isBuff: false }]);
    });

    it('debuff 类型技能 isBuff 为 true（行 127 || 右侧分支）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }) },
      });
      skillStoreMocks.getSkill.mockReturnValue(
        makeSkill({ id: 'sk-1', name: '削弱', type: 'debuff' })
      );

      const available = store.getAvailableSkills('e1');
      expect(available).toEqual([{ id: 'sk-1', name: '削弱', isHeal: false, isBuff: true }]);
    });
  });

  // -------------------- Action: calculateDamage --------------------
  describe('Action: calculateDamage', () => {
    it('委托 calculateEnemyDamage 纯函数', () => {
      vi.mocked(calculateEnemyDamage).mockReturnValue(42);
      const store = useEnemyStore();
      const enemy = makeEnemyInstance();
      // P3-169：calculateDamage 不再接受 defense 参数
      expect(store.calculateDamage(enemy)).toBe(42);
      expect(calculateEnemyDamage).toHaveBeenCalledWith(enemy);
    });
  });

  // -------------------- Action: deleteEnemy --------------------
  describe('Action: deleteEnemy', () => {
    it('从活跃列表、缓存、冷却记录中移除敌人', () => {
      const store = useEnemyStore();
      store.$patch({
        activeEnemyIds: ['e1', 'e2'],
        enemiesCache: { e1: makeEnemyInstance({ id: 'e1' }), e2: makeEnemyInstance({ id: 'e2' }) },
      });
      // 给 e1 写入冷却
      skillStoreMocks.getSkill.mockReturnValue(makeSkill({ id: 'sk-1', cooldown: 2 }));
      store.$patch({ enemiesCache: { e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }), e2: makeEnemyInstance({ id: 'e2' }) } });
      store.useSkill('e1', 'sk-1');
      // P15-400：cooldown=2 → 内部记录 N+1=3
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(3);

      store.deleteEnemy('e1');

      expect(store.activeEnemyIds).toEqual(['e2']);
      expect(store.getEnemyById('e1')).toBeNull();
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });
  });

  // -------------------- 批量清理（P15-714：clearAll 已删除，改由逐个 deleteEnemy 承载） --------------------
  describe('批量清理：逐个 deleteEnemy（P15-714）', () => {
    it('逐个删除可清空活跃列表、缓存与冷却记录', () => {
      // Arrange：clearAll 在全库零调用方，已被删除；战斗侧批量清理由 cleanup 逐个调用 deleteEnemy 完成
      const store = useEnemyStore();
      store.$patch({
        activeEnemyIds: ['e1', 'e2'],
        enemiesCache: {
          e1: makeEnemyInstance({ id: 'e1', skillPool: ['sk-1'] }),
          e2: makeEnemyInstance({ id: 'e2' }),
        },
      });
      skillStoreMocks.getSkill.mockReturnValue(makeSkill({ id: 'sk-1', cooldown: 3 }));
      store.useSkill('e1', 'sk-1');
      // P15-400：cooldown=3 → 内部记录 N+1=4
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(4);

      // Act：逐个删除（原 clearAll 的等价覆盖）
      for (const eid of [...store.activeEnemyIds]) store.deleteEnemy(eid);

      // Assert：与原 clearAll 断言口径完全一致
      expect(store.activeEnemyIds).toEqual([]);
      expect(store.enemiesCache).toEqual({});
      expect(store.enemies).toEqual([]);
      expect(store.enemiesCount).toBe(0);
      expect(store.getCooldownRemaining('e1', 'sk-1')).toBe(0);
    });

    it('P15-714：clearAll 已从 Store 移除，避免误认为存在批量清理入口', () => {
      const store = useEnemyStore();
      expect((store as unknown as Record<string, unknown>).clearAll).toBeUndefined();
    });
  });

  // -------------------- Action: registerEnemyInstance（N5 对战化身注册） --------------------
  /**
   * N5 PvP 对战化身的注册入口（设计稿 8.2）：数值完全由调用方（net/netAvatar）给定。
   *
   * 三处状态缺一处都以不同方式坏在战斗里：漏 `activeEnemyIds` → `enemies` 派生里没它，
   * 先攻序建不出来（对手永远不会行动）；漏 `skillCooldowns` 复位 → 同一对手重开一局时
   * 带着上一局的冷却进新局（开局几个回合没技能可用）。
   */
  describe('Action: registerEnemyInstance（N5 对战化身）', () => {
    /** 对战化身实例（net/netAvatar.buildAvatarEnemy 的产出形状：dataId 空、零收益） */
    function makeAvatar(o: Partial<EnemyInstance> = {}): EnemyInstance {
      return makeEnemyInstance({
        id: 'avatar:peer-1',
        dataId: '',
        name: '对手·小明',
        maxHp: 233,
        hp: 233,
        expReward: 0,
        goldReward: 0,
        ...o,
      });
    }

    it('按给定数值原样入缓存：不查配置表、不重算属性、技能全开', () => {
      const store = useEnemyStore();
      const avatar = makeAvatar({ skillPool: ['sk-1'] });

      expect(store.registerEnemyInstance(avatar)).toBe(true);

      expect(store.activeEnemyIds).toEqual(['avatar:peer-1']);
      expect(store.enemiesCount).toBe(1);
      expect(store.getEnemyById('avatar:peer-1')).toMatchObject({
        id: 'avatar:peer-1',
        dataId: '',
        name: '对手·小明',
        hp: 233,
        maxHp: 233,
        expReward: 0,
        goldReward: 0,
      });
      // 数值原样入表：既不查怪物模板，也不走按等级重算的构造器
      expect(enemyDbService.getEnemyTemplate).not.toHaveBeenCalled();
      expect(createEnemyInstance).not.toHaveBeenCalled();
      expect(bossCreateFnMock).not.toHaveBeenCalled();
      // 冷却表已初始化 → 化身开局即可用技能
      skillStoreMocks.getSkill.mockReturnValue(makeSkill({ id: 'sk-1' }));
      expect(store.getAvailableSkills('avatar:peer-1').map(s => s.id)).toEqual(['sk-1']);
    });

    it('同 ID 重复注册：覆盖实例、不重复计入活跃列表、冷却复位（重开一局）', () => {
      const store = useEnemyStore();
      const skill = makeSkill({ id: 'sk-1', cooldown: 2 });
      skillStoreMocks.getSkill.mockReturnValue(skill);
      expect(store.registerEnemyInstance(makeAvatar({ skillPool: ['sk-1'] }))).toBe(true);
      // P15-400：cooldown=2 → 内部记录 N+1=3
      store.useSkill('avatar:peer-1', 'sk-1');
      expect(store.getCooldownRemaining('avatar:peer-1', 'sk-1')).toBe(3);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const rebuilt = makeAvatar({ skillPool: ['sk-1'], hp: 120 });
      expect(store.registerEnemyInstance(rebuilt)).toBe(true);

      expect(store.activeEnemyIds).toEqual(['avatar:peer-1']);
      expect(store.enemiesCount).toBe(1);
      expect(store.getEnemyById('avatar:peer-1')?.hp).toBe(120);
      // 新一局不带旧冷却
      expect(store.getCooldownRemaining('avatar:peer-1', 'sk-1')).toBe(0);
      expect(store.getAvailableSkills('avatar:peer-1').map(s => s.id)).toEqual(['sk-1']);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('avatar:peer-1'));
      warnSpy.mockRestore();
    });

    it('缺少实例 ID 时拒绝注册（返回 false 且不污染三处状态）', () => {
      const store = useEnemyStore();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(store.registerEnemyInstance(null as unknown as EnemyInstance)).toBe(false);
      expect(store.registerEnemyInstance(makeAvatar({ id: '' }))).toBe(false);

      expect(store.activeEnemyIds).toEqual([]);
      expect(store.enemiesCache).toEqual({});
      expect(warnSpy).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
    });

    it('化身随战斗收尾回收：deleteEnemy 清掉活跃列表、缓存与冷却', () => {
      const store = useEnemyStore();
      skillStoreMocks.getSkill.mockReturnValue(makeSkill({ id: 'sk-1', cooldown: 3 }));
      store.registerEnemyInstance(makeAvatar({ skillPool: ['sk-1'] }));
      store.useSkill('avatar:peer-1', 'sk-1');

      for (const eid of [...store.activeEnemyIds]) store.deleteEnemy(eid);

      expect(store.activeEnemyIds).toEqual([]);
      expect(store.getEnemyById('avatar:peer-1')).toBeNull();
      expect(store.getCooldownRemaining('avatar:peer-1', 'sk-1')).toBe(0);
    });
  });
});
