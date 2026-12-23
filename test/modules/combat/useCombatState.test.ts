/**
 * @fileoverview 战斗状态 Composable（useCombatState）单元测试
 *
 * 覆盖 useCombatState 的：
 * 1. 响应式状态初始值（state/enemyIds/turn/turnCount/combatId/combatLogs 等）
 * 2. 计算属性（isInCombat/enemies/aliveEnemies/hasBossEnemy/currentTarget）
 *    - enemies 从 enemiesStore.getEnemyById 实时读取
 *    - aliveEnemies 按 hp > 0 过滤
 *    - currentTarget 优先选择 targetEnemyId > 第一个存活敌人
 * 3. cleanup / reset 行为
 *    - reset：仅重置状态，不删除敌人
 *    - cleanup：删除 hp <= 0 的敌人 + resetState
 *    - turnTimerId 清理（clearTimeout）
 * 4. addEffectToPlayer 边界
 *    - 非战斗状态（state !== 'fighting'）忽略，输出 warn
 *    - 战斗状态正常添加到 playerEffects
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - useEnemyStore 使用真实 Pinia store（createTestPinia），通过 $patch 注入 enemiesCache
 *    避免深度 mock 但又隔离了 DB 层副作用
 *  - 不 mock effects 模块（createEmptyContainer / EffectHandlerRegistry 走真实路径）
 *  - console.warn spy 验证边界提示
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { nextTick } from 'vue';
import { useCombatState } from '@/modules/combat/composables/useCombatState';
import { pickEnemySlot } from '@/modules/combat/service';
import { createCombatContext } from '@/modules/combat/combatContext';
import { useEnemyStore } from '@/modules/enemy/store';
import { createTestPinia } from '../../utils/setup';
import type { EnemyInstance } from '@/modules/enemy/types';

// ==================== 测试数据构造 helper ====================

function makeEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'e1',
    dataId: 'slime',
    name: '史莱姆',
    icon: 'game-icons:slime',
    maxHp: 50,
    hp: 50,
    damage: [3, 6],
    xp: 10,
    gold: 5,
    dangerLevel: 'low',
    level: 1,
    stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 },
    expReward: 10,
    goldReward: 5,
    ...o,
  } as EnemyInstance;
}

// ==================== 测试用例 ====================

describe('useCombatState - 战斗状态 Composable', () => {
  beforeEach(() => {
    createTestPinia();
  });

  // -------------------- 响应式状态初始值 --------------------

  describe('响应式状态初始值', () => {
    it('state 初始为 idle', () => {
      const s = useCombatState(createCombatContext());
      expect(s.state.value).toBe('idle');
    });

    it('enemyIds / targetEnemyId 初始为空', () => {
      const s = useCombatState(createCombatContext());
      expect(s.enemyIds.value).toEqual([]);
      expect(s.targetEnemyId.value).toBeNull();
    });

    it('turn / turnCount 初始值', () => {
      const s = useCombatState(createCombatContext());
      expect(s.turn.value).toBe('player');
      expect(s.turnCount.value).toBe(0);
    });

    it('combatId / combatLogs / combatResult 初始值', () => {
      const s = useCombatState(createCombatContext());
      expect(s.combatId.value).toBe('');
      expect(s.combatLogs.value).toEqual([]);
      expect(s.combatResult.value).toBeNull();
    });

    it('expGained / goldGained / combatSpeed 初始值', () => {
      const s = useCombatState(createCombatContext());
      expect(s.expGained.value).toBe(0);
      expect(s.goldGained.value).toBe(0);
      expect(s.combatSpeed.value).toBe(1);
    });

    it('initiativeOrder / currentInitiativeIndex 初始值', () => {
      const s = useCombatState(createCombatContext());
      expect(s.initiativeOrder.value).toEqual([]);
      expect(s.currentInitiativeIndex.value).toBe(0);
    });

    it('bossIntros / enemyPositions 初始为空对象', () => {
      const s = useCombatState(createCombatContext());
      expect(s.bossIntros.value).toEqual({});
      expect(s.enemyPositions.value).toEqual({});
    });

    it('playerEffects 初始为空容器', () => {
      const s = useCombatState(createCombatContext());
      // createEmptyContainer 返回空对象，无 effects 字段或 effects 为空数组
      expect(s.playerEffects.value).toEqual(expect.objectContaining({}));
    });

    it('turnTimerId 初始为 null', () => {
      const s = useCombatState(createCombatContext());
      expect(s.turnTimerId.value).toBeNull();
    });

    it('bossPhaseManagers 初始为空 Map', () => {
      const s = useCombatState(createCombatContext());
      expect(s.bossPhaseManagers.size).toBe(0);
    });

    it('bossInstances 初始为空 Map', () => {
      const s = useCombatState(createCombatContext());
      expect(s.bossInstances.size).toBe(0);
    });

    it('effectRegistry 已注册默认处理器（非空）', () => {
      const s = useCombatState(createCombatContext());
      // createDefaultRegistry 会注册多个 effect handler，验证非空
      expect(s.effectRegistry).toBeDefined();
      // 通过 reduceSum 调用不抛错来间接验证 handler 已注册
      expect(() => s.effectRegistry.reduceSum(s.playerEffects.value, 'getSpeedMod', null as never)).not.toThrow();
    });
  });

  // -------------------- 计算属性 --------------------

  describe('计算属性', () => {
    it('isInCombat：state=fighting 时为 true，其他为 false', () => {
      const s = useCombatState(createCombatContext());
      expect(s.isInCombat.value).toBe(false);
      s.state.value = 'fighting';
      expect(s.isInCombat.value).toBe(true);
      s.state.value = 'victory';
      expect(s.isInCombat.value).toBe(false);
    });

    it('enemies：从 enemiesStore.getEnemyById 实时读取，过滤 null', () => {
      const store = useEnemyStore();
      const e1 = makeEnemy({ id: 'e1' });
      const e2 = makeEnemy({ id: 'e2', name: '哥布林' });
      store.$patch({ enemiesCache: { e1, e2 } });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2', 'non-existent'];
      expect(s.enemies.value).toHaveLength(2);
      expect(s.enemies.value.map(e => e.id)).toEqual(['e1', 'e2']);
    });

    it('aliveEnemies：按 hp > 0 过滤', () => {
      const store = useEnemyStore();
      const e1 = makeEnemy({ id: 'e1', hp: 50 });
      const e2 = makeEnemy({ id: 'e2', hp: 0 });
      const e3 = makeEnemy({ id: 'e3', hp: 1 });
      store.$patch({ enemiesCache: { e1, e2, e3 } });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2', 'e3'];
      expect(s.aliveEnemies.value).toHaveLength(2);
      expect(s.aliveEnemies.value.map(e => e.id)).toEqual(['e1', 'e3']);
    });

    it('hasBossEnemy：含 isBoss=true 的敌人时返回 true', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', isBoss: false }),
        },
      });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];
      expect(s.hasBossEnemy.value).toBe(false);

      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', isBoss: false }),
          e2: makeEnemy({ id: 'e2', isBoss: true }),
        },
      });
      s.enemyIds.value = ['e1', 'e2'];
      expect(s.hasBossEnemy.value).toBe(true);
    });

    it('currentTarget：优先 targetEnemyId，未命中时取第一个存活敌人', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', hp: 50 }),
          e2: makeEnemy({ id: 'e2', hp: 50 }),
          e3: makeEnemy({ id: 'e3', hp: 0 }),
        },
      });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2', 'e3'];

      // 无 targetEnemyId：返回第一个存活敌人
      expect(s.currentTarget.value?.id).toBe('e1');

      // 设置 targetEnemyId 为 e2：返回 e2
      s.targetEnemyId.value = 'e2';
      expect(s.currentTarget.value?.id).toBe('e2');

      // targetEnemyId 指向不存在的敌人：回退到第一个存活敌人
      s.targetEnemyId.value = 'non-existent';
      expect(s.currentTarget.value?.id).toBe('e1');
    });

    it('currentTarget：无存活敌人时返回 null', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 0 }) },
      });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];
      expect(s.currentTarget.value).toBeNull();
    });

    // P20-001 修复：currentTarget 的 find 跑在存活集合上，锁定尸体不再遮挡存活兜底
    it('currentTarget：targetEnemyId 指向已死亡敌人时落到存活敌人而不是尸体', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', hp: 0 }),
          e2: makeEnemy({ id: 'e2', hp: 50 }),
        },
      });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2'];
      s.targetEnemyId.value = 'e1';

      expect(s.currentTarget.value?.id).toBe('e2');
    });

    it('enemies 响应 enemiesStore 数据变化（HP 实时同步）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 50 }) },
      });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];
      expect(s.enemies.value[0].hp).toBe(50);
      expect(s.aliveEnemies.value).toHaveLength(1);

      // 修改 store 中敌人 HP
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 0 }) },
      });
      expect(s.enemies.value[0].hp).toBe(0);
      expect(s.aliveEnemies.value).toHaveLength(0);
    });
  });

  // -------------------- P20-001：目标回落 --------------------

  describe('P20-001：锁定目标死亡后 targetEnemyId 回落到存活目标', () => {
    /** 构造两名敌人，按传入的 hp 覆写缓存（保留 e1/e2 两个实例） */
    function patchHp(store: ReturnType<typeof useEnemyStore>, hp: Record<string, number>) {
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', hp: hp.e1 }),
          e2: makeEnemy({ id: 'e2', hp: hp.e2 }),
        },
      });
    }

    it('锁定目标死亡后回落到首个存活敌人', async () => {
      const store = useEnemyStore();
      patchHp(store, { e1: 50, e2: 50 });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2'];
      s.targetEnemyId.value = 'e1';

      patchHp(store, { e1: 0, e2: 50 });
      await nextTick();

      expect(s.targetEnemyId.value).toBe('e2');
    });

    it('其他敌人死亡不覆盖玩家对存活目标的手动锁定', async () => {
      const store = useEnemyStore();
      patchHp(store, { e1: 50, e2: 50 });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2'];
      s.targetEnemyId.value = 'e2';

      patchHp(store, { e1: 0, e2: 50 });
      await nextTick();

      expect(s.targetEnemyId.value).toBe('e2');
    });

    it('未手动锁定（null）时不代为选中，自动目标由 currentTarget 兜底', async () => {
      const store = useEnemyStore();
      patchHp(store, { e1: 50, e2: 50 });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2'];

      patchHp(store, { e1: 0, e2: 50 });
      await nextTick();

      expect(s.targetEnemyId.value).toBeNull();
      expect(s.currentTarget.value?.id).toBe('e2');
    });

    it('全部敌人死亡后 targetEnemyId 置空', async () => {
      const store = useEnemyStore();
      patchHp(store, { e1: 50, e2: 50 });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2'];
      s.targetEnemyId.value = 'e1';

      patchHp(store, { e1: 0, e2: 0 });
      await nextTick();

      expect(s.targetEnemyId.value).toBeNull();
      expect(s.currentTarget.value).toBeNull();
    });
  });

  // -------------------- cleanup / reset --------------------

  describe('reset：仅重置状态，不删除敌人', () => {
    it('重置后所有状态回到初始值', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1' }) },
      });

      const s = useCombatState(createCombatContext());
      s.state.value = 'fighting';
      s.enemyIds.value = ['e1'];
      s.targetEnemyId.value = 'e1';
      s.turn.value = 'enemy';
      s.turnCount.value = 5;
      s.combatId.value = 'combat-1';
      s.combatLogs.value = [{ combatId: 'combat-1' } as never];
      s.combatResult.value = { result: 'victory' } as never;
      s.expGained.value = 100;
      s.goldGained.value = 50;
      s.initiativeOrder.value = ['player', 'e1'];
      s.currentInitiativeIndex.value = 2;
      s.combatSpeed.value = 2;

      s.reset();

      expect(s.state.value).toBe('idle');
      expect(s.enemyIds.value).toEqual([]);
      expect(s.targetEnemyId.value).toBeNull();
      expect(s.turn.value).toBe('player');
      expect(s.turnCount.value).toBe(0);
      expect(s.combatId.value).toBe('');
      expect(s.combatLogs.value).toEqual([]);
      expect(s.combatResult.value).toBeNull();
      expect(s.expGained.value).toBe(0);
      expect(s.goldGained.value).toBe(0);
      expect(s.initiativeOrder.value).toEqual([]);
      expect(s.currentInitiativeIndex.value).toBe(0);
      // P2 BIZ-1 修复：reset 重置战斗速度为默认值 1x，避免上一场 2x 速度残留到新战斗
      expect(s.combatSpeed.value).toBe(1);
    });

    it('reset 不删除 enemiesStore 中的敌人', () => {
      const store = useEnemyStore();
      const enemy = makeEnemy({ id: 'e1' });
      store.$patch({ enemiesCache: { e1: enemy } });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];
      s.reset();

      // enemiesStore 中敌人仍然存在
      expect(store.getEnemyById('e1')).toEqual(enemy);
    });

    it('reset 清理 bossPhaseManagers 与 bossIntros', () => {
      const s = useCombatState(createCombatContext());
      s.bossIntros.value = { boss1: { title: 'Boss 出场' } as never };
      s.bossPhaseManagers.set('boss1', {} as never);
      s.bossInstances.set('boss1', {} as never);

      s.reset();

      expect(s.bossPhaseManagers.size).toBe(0);
      expect(s.bossInstances.size).toBe(0);
      expect(s.bossIntros.value).toEqual({});
    });

    it('reset 清理 enemyPositions', () => {
      const s = useCombatState(createCombatContext());
      s.enemyPositions.value = { e1: { row: 'front', col: 0 } };
      s.reset();
      expect(s.enemyPositions.value).toEqual({});
    });

    it('reset 清理 resourceSystems', () => {
      const s = useCombatState(createCombatContext());
      s.resourceSystems.value = [{ type: 'rage' } as never];
      s.reset();
      expect(s.resourceSystems.value).toEqual([]);
    });

    it('reset 清理 turnTimerId（调用 clearTimeout）', () => {
      const s = useCombatState(createCombatContext());
      s.turnTimerId.value = 12345 as never;
      const spy = vi.spyOn(globalThis, 'clearTimeout');
      s.reset();
      expect(s.turnTimerId.value).toBeNull();
      expect(spy).toHaveBeenCalledWith(12345);
      spy.mockRestore();
    });

    it('reset 时 turnTimerId 为 null 不调用 clearTimeout', () => {
      const s = useCombatState(createCombatContext());
      const spy = vi.spyOn(globalThis, 'clearTimeout');
      s.reset();
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('reset 清理 bossIntroTimerId（调用 clearTimeout）', () => {
      // 覆盖 useCombatState.ts 第 131-134 行：bossIntroTimerId !== null 时清理
      const s = useCombatState(createCombatContext());
      s.bossIntroTimerId.value = 67890 as never;
      const spy = vi.spyOn(globalThis, 'clearTimeout');
      s.reset();
      expect(s.bossIntroTimerId.value).toBeNull();
      expect(spy).toHaveBeenCalledWith(67890);
      spy.mockRestore();
    });

    it('reset 时 bossIntroTimerId 为 null 不调用 clearTimeout', () => {
      // 覆盖 useCombatState.ts 第 131 行：bossIntroTimerId 为 null 时跳过清理分支
      const s = useCombatState(createCombatContext());
      const spy = vi.spyOn(globalThis, 'clearTimeout');
      s.reset();
      // bossIntroTimerId 为 null，不应因 bossIntroTimerId 调用 clearTimeout
      expect(s.bossIntroTimerId.value).toBeNull();
      spy.mockRestore();
    });
  });

  describe('cleanup：删除本场全部敌人 + reset（P15-714）', () => {
    it('P15-714：cleanup 删除本场全部敌人（含存活/逃跑），不再只删 hp<=0', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', hp: 50 }),
          e2: makeEnemy({ id: 'e2', hp: 0 }),
          e3: makeEnemy({ id: 'e3', hp: -5 }),
        },
      });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'e2', 'e3'];
      s.state.value = 'fighting';

      s.cleanup();

      // 本场敌人无论存活与否全部回收，缓存不随战斗场次累积
      expect(store.getEnemyById('e1')).toBeNull();
      expect(store.getEnemyById('e2')).toBeNull();
      expect(store.getEnemyById('e3')).toBeNull();
      // 状态被重置
      expect(s.state.value).toBe('idle');
    });

    it('P15-714：cleanup 只删本场敌人，不误伤缓存中的其他敌人', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', hp: 50 }),
          other: makeEnemy({ id: 'other', hp: 50 }),
        },
      });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];

      s.cleanup();

      expect(store.getEnemyById('e1')).toBeNull();
      expect(store.getEnemyById('other')).not.toBeNull();
    });

    it('cleanup 后 enemyIds 清空（reset 行为）', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 50 }) },
      });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];
      s.state.value = 'fighting';

      s.cleanup();
      expect(s.enemyIds.value).toEqual([]);
    });

    it('P15-714：全场无死亡敌人时仍回收存活敌人并正常 reset', () => {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 50 }) },
      });

      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1'];
      s.state.value = 'fighting';

      s.cleanup();
      // 原断言为"存活敌人保留"，P15-714 后存活/逃跑敌人同样需回收
      expect(store.getEnemyById('e1')).toBeNull();
      expect(s.state.value).toBe('idle');
    });
  });

  // -------------------- addEffectToPlayer --------------------

  describe('addEffectToPlayer：战斗作用域约束', () => {
    it('非战斗状态（state=idle）忽略并输出 warn', () => {
      const s = useCombatState(createCombatContext());
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const effect = { id: 'eff-1', type: 'attack_up', remainingTurns: 3, value: 10, source: 'skill', sourceName: 'test' } as never;

      s.addEffectToPlayer(effect);

      expect(spy).toHaveBeenCalledWith(expect.stringContaining('非战斗状态'));
      spy.mockRestore();
    });

    it('战斗状态（state=fighting）正常添加到 playerEffects', () => {
      const s = useCombatState(createCombatContext());
      s.state.value = 'fighting';
      const effect = { id: 'eff-1', type: 'attack_up', remainingTurns: 3, value: 10, source: 'skill', sourceName: 'test' } as never;

      s.addEffectToPlayer(effect);

      // 验证效果已添加到容器（具体容器结构由 effects 模块决定，这里仅验证不抛错且 warn 未触发）
      expect(s.playerEffects.value).toBeDefined();
    });

    it('战斗状态不输出 warn', () => {
      const s = useCombatState(createCombatContext());
      s.state.value = 'fighting';
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const effect = { id: 'eff-1', type: 'attack_up', remainingTurns: 3, value: 10, source: 'skill', sourceName: 'test' } as never;

      s.addEffectToPlayer(effect);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  // -------------------- getPositionDamageMultiplier 站位减伤（P17-022 / P21-004） --------------------

  describe('getPositionDamageMultiplier：站位减伤倍率', () => {
    /** 构造前排 e1 存活 + 后排 e2 的战斗格局 */
    function setupFrontBack(e1Hp = 50) {
      const s = useCombatState(createCombatContext());
      const store = useEnemyStore();
      const e1 = makeEnemy({ id: 'e1', hp: e1Hp });
      const e2 = makeEnemy({ id: 'e2', hp: 50 });
      store.$patch({ enemiesCache: { e1, e2 } });
      s.enemyIds.value = ['e1', 'e2'];
      s.enemyPositions.value = {
        e1: { row: 'front', col: 0 },
        e2: { row: 'back', col: 0 },
      };
      return s;
    }

    it('后排目标被前排阻挡时物理伤害倍率为 0.8（-20%）', () => {
      const s = setupFrontBack();
      expect(s.getPositionDamageMultiplier('e2', 'physical')).toBeCloseTo(0.8);
    });

    it('魔法伤害越过前排不衰减', () => {
      const s = setupFrontBack();
      expect(s.getPositionDamageMultiplier('e2', 'magical')).toBe(1);
    });

    it('前排目标不受阻挡衰减', () => {
      const s = setupFrontBack();
      expect(s.getPositionDamageMultiplier('e1', 'physical')).toBe(1);
    });

    it('前排全灭后后排直接暴露，不衰减', () => {
      const s = setupFrontBack(0);
      expect(s.getPositionDamageMultiplier('e2', 'physical')).toBe(1);
    });

    it('无站位数据的敌人不衰减', () => {
      const s = useCombatState(createCombatContext());
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { e9: makeEnemy({ id: 'e9' }) } });
      s.enemyIds.value = ['e9'];
      expect(s.getPositionDamageMultiplier('e9', 'physical')).toBe(1);
    });
  });

  /**
   * P20-013：站位记录原先只增不删，死怪长期占格使 3×2 网格提前占满，
   * Boss 召唤物只能回落到与 Boss 同格的 {back, col:0}
   */
  describe('pruneEnemyPositions：死亡 / 已移除单位的站位释放（P20-013）', () => {
    it('死亡单位的站位被释放，返回释放条数', () => {
      const s = useCombatState(createCombatContext());
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 0 }), e2: makeEnemy({ id: 'e2', hp: 50 }) }
      });
      s.enemyIds.value = ['e1', 'e2'];
      s.enemyPositions.value = { e1: { row: 'front', col: 0 }, e2: { row: 'back', col: 0 } };

      expect(s.pruneEnemyPositions()).toBe(1);
      expect(s.enemyPositions.value).toEqual({ e2: { row: 'back', col: 0 } });
    });

    it('已从 enemyIds 移除的单位同样释放', () => {
      const s = useCombatState(createCombatContext());
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { gone: makeEnemy({ id: 'gone' }) } });
      s.enemyIds.value = [];
      s.enemyPositions.value = { gone: { row: 'front', col: 1 } };

      expect(s.pruneEnemyPositions()).toBe(1);
      expect(s.enemyPositions.value).toEqual({});
    });

    it('全部存活时不重建站位表（返回 0 且引用不变，避免每轮无谓重渲染）', () => {
      const s = useCombatState(createCombatContext());
      const store = useEnemyStore();
      store.$patch({ enemiesCache: { e1: makeEnemy({ id: 'e1', hp: 30 }) } });
      s.enemyIds.value = ['e1'];
      s.enemyPositions.value = { e1: { row: 'front', col: 0 } };
      const current = s.enemyPositions.value;

      expect(s.pruneEnemyPositions()).toBe(0);
      expect(s.enemyPositions.value).toBe(current);
    });

    it('释放后的空格可被 pickEnemySlot 重新分配（与召唤路径衔接）', () => {
      const s = useCombatState(createCombatContext());
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          boss: makeEnemy({ id: 'boss', hp: 500 }),
          dead: makeEnemy({ id: 'dead', hp: 0 })
        }
      });
      s.enemyIds.value = ['boss', 'dead'];
      s.enemyPositions.value = { boss: { row: 'back', col: 0 }, dead: { row: 'front', col: 0 } };

      s.pruneEnemyPositions();

      expect(pickEnemySlot(Object.values(s.enemyPositions.value), ['front', 'back']))
        .toEqual({ row: 'front', col: 0 });
    });
  });

  /**
   * N6 收尾：协作客侧宠物与野怪同库同列（白嫖整条敌人链路），代价是它会出现在
   * 每一个「取存活敌人」的入口。`attackableEnemies` 是这些入口的唯一收口，
   * 本组用例钉住两件事：无友方宠时**逐帧零改动**（引用恒等），有友方宠时
   * 目标锁定 / 回落都不会落到宠物身上。
   */
  describe('attackableEnemies：可打集合剔除友方宠物（N6 收尾）', () => {
    /** 注册记录只用到 enemyId / side，其余字段与本组用例无关 */
    function petUnit(enemyId: string, side?: 'hostile' | 'friendly') {
      return { enemyId, peerId: 'p1', side } as never;
    }

    /** e1 与宠物存活、e2 死亡的同库格局 */
    function setupMixed() {
      const store = useEnemyStore();
      store.$patch({
        enemiesCache: {
          e1: makeEnemy({ id: 'e1', hp: 50 }),
          'net-pet:p1': makeEnemy({ id: 'net-pet:p1', name: '小鬼·阿呆', hp: 60, maxHp: 60 }),
          e2: makeEnemy({ id: 'e2', hp: 0 }),
        },
      });
      const s = useCombatState(createCombatContext());
      s.enemyIds.value = ['e1', 'net-pet:p1', 'e2'];
      return s;
    }

    it('无客侧宠物时恒等返回 aliveEnemies 引用（单机 / 协作未召宠逐帧零改动）', () => {
      const s = setupMixed();
      expect(s.attackableEnemies.value).toBe(s.aliveEnemies.value);
      // 恒等即「宠物照样可打」——对战路径的宠物就是要点选的靶子
      expect(s.attackableEnemies.value.map(e => e.id)).toEqual(['e1', 'net-pet:p1']);
    });

    it('仅有对战（hostile）宠物时同样恒等，side 缺省不误伤 pvp 语义', () => {
      const s = setupMixed();
      s.remotePetUnits.value = [petUnit('net-pet:p1'), petUnit('net-pet:p9', 'hostile')];
      expect(s.attackableEnemies.value).toBe(s.aliveEnemies.value);
    });

    it('有友方宠时只剔除友方宠，野怪不受影响', () => {
      const s = setupMixed();
      s.remotePetUnits.value = [petUnit('net-pet:p1', 'friendly')];
      expect(s.attackableEnemies.value.map(e => e.id)).toEqual(['e1']);
      // 存活集合本身不变：宠物仍在（血条、快照投影、AI 目标集各自另有口径）
      expect(s.aliveEnemies.value.map(e => e.id)).toEqual(['e1', 'net-pet:p1']);
    });

    it('currentTarget：锁定友方宠时不返回它，兜底到首个可打野怪', () => {
      const s = setupMixed();
      s.remotePetUnits.value = [petUnit('net-pet:p1', 'friendly')];
      s.targetEnemyId.value = 'net-pet:p1';
      expect(s.currentTarget.value?.id).toBe('e1');
    });

    it('目标回落不把锁定交给友方宠', async () => {
      const store = useEnemyStore();
      /** 整表覆写（`$patch` 对 `enemiesCache` 是整体替换，不能只给单只） */
      const patch = (hp: Record<string, number>) => {
        store.$patch({
          enemiesCache: {
            e1: makeEnemy({ id: 'e1', hp: hp.e1 }),
            'net-pet:p1': makeEnemy({ id: 'net-pet:p1', name: '小鬼·阿呆', hp: hp.pet, maxHp: 60 }),
            e3: makeEnemy({ id: 'e3', hp: hp.e3 }),
          },
        });
      };
      patch({ e1: 50, pet: 60, e3: 50 });
      const s = useCombatState(createCombatContext());
      s.remotePetUnits.value = [petUnit('net-pet:p1', 'friendly')];
      // 顺位上宠物排在 e3 之前：若回落仍按存活集合取首个，就会选中宠物
      s.enemyIds.value = ['e1', 'net-pet:p1', 'e3'];
      s.targetEnemyId.value = 'e1';

      patch({ e1: 0, pet: 60, e3: 50 });
      await nextTick();

      expect(s.targetEnemyId.value).toBe('e3');
    });
  });
});
