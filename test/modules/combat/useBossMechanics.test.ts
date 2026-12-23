/**
 * @fileoverview Boss 机制 Composable（useBossMechanics）单元测试
 *
 * 覆盖 useBossMechanics 的：
 * 1. scaleBossEffectValue：纯函数，按 Boss 等级线性缩放效果值
 *    公式：baseValue × (1 + (level-1) × 0.08)，向下取整
 * 2. initBossFeatures：初始化 Boss 阶段管理器与出场演出
 *    - 仅 isBoss && phases.length > 0 的敌人创建 BossPhaseManager
 *    - 仅 isBoss && intro 的敌人加入 bossIntros
 *    - 为 isBoss 的敌人创建 bossInstances 映射（base 与 enemy 同引用）
 * 3. applyMechanicEffect：各机制分支
 *    - stun_player：添加 stun 效果到 playerEffects + 日志
 *    - silence_player：添加 silence 效果到 playerEffects + 日志
 *    - debuff_aura：按 Boss 等级缩放后添加减益效果 + 日志
 *    - healing_zone：经 bossCtx.healEnemy 回血 + 按实际增量写日志（P19-014）
 *    - aoe_attack / default：不修改状态
 *    - summon_minions：异步召唤小怪（前排优先分配位置）
 * 4. applyBossDefenseMechanics：Boss 防御机制（阶段九迁移）
 *    - invulnerable 无敌免疫伤害
 *    - shield 吸收伤害（全额吸收 / 击破溢出）
 *    - 非 Boss 直接返回原伤害
 * 5. applyBossCounterMechanics：Boss 反击机制（阶段九迁移）
 *    - reflectDamage 反弹伤害
 *    - counterStance 反击姿态（50% 伤害，触发后清除）
 *    - actualDamage <= 0 时不触发
 * 6. checkBossRevive：Boss 复活机制（阶段九迁移）
 *    - canRevive 时恢复 50% HP
 *    - 复活后清除 canRevive 标记
 *    - 非 Boss 不复活
 *
 * Mock 策略：
 *  - S3 解耦：useBossMechanics 通过 IBossContext 接口注入外部依赖，
 *    不再 import useCharacterStore / useEnemyStore，故无需 mock 这些 Store。
 *  - bossCtx mock 模块（getPlayerName / createMinion / rebuildInitiativeOrder / applyDamageToPlayer）
 *  - state / log 构造 minimal mock（playerEffects 用真实 createEmptyContainer）
 *  - BossPhaseManager / effects 模块走真实路径
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import {
  useBossMechanics,
  type IBossContext,
} from '@/modules/combat/composables/useBossMechanics';
import { createEmptyContainer, type EffectContainer } from '@/modules/combat/effects';
import { MAX_ALIVE_BOSS_SUMMONS } from '@/config/combat';
import { wrapAsBossInstance } from '@/modules/boss/service';
import { eventBus, GameEvents } from '@/modules/bus';
import type { EnemyInstance } from '@/modules/enemy/types';
import type { BossPhase, BossIntro, BossEnemyInstance } from '@/modules/boss/types';

// ==================== 测试数据构造 helper ====================

/** 构造 minimal state mock */
function makeStateMock() {
  return {
    state: ref('fighting'),
    bossPhaseManagers: new Map<string, unknown>(),
    bossInstances: new Map(),
    bossIntros: ref<Record<string, BossIntro>>({}),
    playerEffects: ref<EffectContainer>(createEmptyContainer()),
    enemyEffects: ref<Record<string, EffectContainer>>({}),
    effectRegistry: { get: () => undefined },
    enemyPositions: ref<Record<string, { row: 'front' | 'back'; col: number }>>({}),
    enemyIds: ref<string[]>([]),
    // P20-013：spawnMinions 会按存活敌人统计召唤物名额并先释放死者占格，
    // 默认空列表（= 无存活召唤物，上限不生效），需要验证上限的用例自行覆盖
    enemies: ref<unknown[]>([]),
    pruneEnemyPositions: vi.fn(() => 0),
  } as never;
}

/** 构造 minimal log mock */
function makeLogMock() {
  return {
    addCombatLog: vi.fn(),
  } as never;
}

/** 构造 IBossContext mock（S3：替代旧 useCharacterStore / useEnemyStore mock） */
function makeBossCtxMock(overrides: Partial<IBossContext> = {}): IBossContext {
  return {
    getPlayerName: vi.fn(() => '英雄'),
    createMinion: vi.fn().mockResolvedValue(null),
    // P21-047：createMinion 的成对撤销入口（放弃入场的小怪由此从 enemy Store 摘除）
    removeMinion: vi.fn(),
    rebuildInitiativeOrder: vi.fn(),
    applyDamageToPlayer: vi.fn(),
    // P19-014：healing_zone 的回血入口（默认不改 HP，需要验证增量的用例自行覆盖）
    healEnemy: vi.fn(),
    ...overrides,
  };
}

/** 构造 BossEnemyInstance（Boss） */
function makeBossEnemy(o: Partial<BossEnemyInstance> = {}): BossEnemyInstance {
  return {
    id: 'boss-1',
    dataId: 'dragon',
    name: '黑龙',
    icon: 'dragon',
    maxHp: 1000,
    hp: 1000,
    damage: [50, 80],
    xp: 500,
    gold: 200,
    dangerLevel: 'extreme',
    level: 5,
    stats: { str: 30, dex: 20, con: 30, int: 15, wis: 15, cha: 10 },
    expReward: 500,
    goldReward: 200,
    isBoss: true,
    phases: [],
    ...o,
  };
}

/** 构造普通敌人 */
function makeNormalEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'e1',
    dataId: 'slime',
    name: '史莱姆',
    icon: 'slime',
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

function makePhase(o: Partial<BossPhase> = {}): BossPhase {
  return {
    hpThreshold: 0.5,
    name: '狂暴阶段',
    dialogue: ['怒了！'],
    aiStrategy: 'aggressive',
    mechanics: [],
    ...o,
  } as BossPhase;
}

// ==================== 测试用例 ====================

/**
 * 按类型取出夹具阶段里的机制配置（P21-046）
 *
 * `applyMechanicEffect` 的入参由「机制类型 + 阶段」改为「触发的机制本体」，
 * 夹具仍按类型定位只是测试侧的取值方式，被测函数不再做这一步反查。
 */
function mechOf(phase: BossPhase, type: string) {
  // 夹具阶段没配该机制时构造一个无参数机制：等价于修复前 `mechanic?.params || {}` 的兜底路径
  return phase.mechanics.find(m => m.type === type) ?? ({ type, intervalTurns: 1 } as never);
}

describe('useBossMechanics - Boss 机制 Composable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // -------------------- scaleBossEffectValue（纯函数） --------------------

  describe('scaleBossEffectValue：按 Boss 等级线性缩放', () => {
    it('等级 1 时无加成（baseValue × 1.0）', () => {
      const boss = useBossMechanics(makeStateMock(), makeLogMock(), makeBossCtxMock());
      expect(boss.scaleBossEffectValue(100, 1)).toBe(100);
      expect(boss.scaleBossEffectValue(50, 1)).toBe(50);
    });

    it('等级 5 时加成 32%（1 + 4×0.08 = 1.32），向下取整', () => {
      const boss = useBossMechanics(makeStateMock(), makeLogMock(), makeBossCtxMock());
      // 100 × 1.32 = 132
      expect(boss.scaleBossEffectValue(100, 5)).toBe(132);
      // 50 × 1.32 = 66
      expect(boss.scaleBossEffectValue(50, 5)).toBe(66);
    });

    it('等级 10 时加成 72%（1 + 9×0.08 = 1.72）', () => {
      const boss = useBossMechanics(makeStateMock(), makeLogMock(), makeBossCtxMock());
      // 100 × 1.72 = 172
      expect(boss.scaleBossEffectValue(100, 10)).toBe(172);
    });

    it('小数结果向下取整', () => {
      const boss = useBossMechanics(makeStateMock(), makeLogMock(), makeBossCtxMock());
      // 33 × 1.32 = 43.56 → 43
      expect(boss.scaleBossEffectValue(33, 5)).toBe(43);
    });

    it('baseValue 为 0 时返回 0', () => {
      const boss = useBossMechanics(makeStateMock(), makeLogMock(), makeBossCtxMock());
      expect(boss.scaleBossEffectValue(0, 10)).toBe(0);
    });
  });

  // -------------------- initBossFeatures --------------------

  describe('initBossFeatures：初始化 Boss 阶段管理器与出场演出', () => {
    it('为 isBoss && phases.length > 0 的敌人创建 BossPhaseManager', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      const bossWithPhases = makeBossEnemy({
        id: 'boss-phases',
        phases: [makePhase()],
      });
      const bossNoPhases = makeBossEnemy({
        id: 'boss-no-phases',
        phases: [],
      });
      const normal = makeNormalEnemy({ id: 'normal-1' });

      boss.initBossFeatures([bossWithPhases, bossNoPhases, normal]);

      // 仅 boss-phases 创建了 BossPhaseManager
      expect(state.bossPhaseManagers.size).toBe(1);
      expect(state.bossPhaseManagers.has('boss-phases')).toBe(true);
      expect(state.bossPhaseManagers.has('boss-no-phases')).toBe(false);
      expect(state.bossPhaseManagers.has('normal-1')).toBe(false);
    });

    it('为 isBoss && intro 的敌人收集 bossIntros', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      const intro: BossIntro = { effect: 'darken', lines: ['出场！'], duration: 1000 };
      const bossWithIntro = makeBossEnemy({ id: 'boss-intro', intro });
      const bossNoIntro = makeBossEnemy({ id: 'boss-no-intro', intro: undefined });
      const normal = makeNormalEnemy({ id: 'normal-1', intro: intro as never });

      boss.initBossFeatures([bossWithIntro, bossNoIntro, normal]);

      // 仅 boss-intro 收集了 intro（normal 虽有 intro 字段但 isBoss=false）
      expect(Object.keys(state.bossIntros.value)).toEqual(['boss-intro']);
      expect(state.bossIntros.value['boss-intro']).toEqual(intro);
    });

    it('再次调用 initBossFeatures 清空旧的 phaseManagers 与 intros', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      const intro: BossIntro = { effect: 'shake', lines: ['1'], duration: 500 };
      boss.initBossFeatures([makeBossEnemy({ id: 'boss-1', phases: [makePhase()], intro })]);
      expect(state.bossPhaseManagers.size).toBe(1);
      expect(Object.keys(state.bossIntros.value)).toEqual(['boss-1']);

      // 第二次调用，传入不同的 Boss
      boss.initBossFeatures([makeBossEnemy({ id: 'boss-2', phases: [makePhase()] })]);
      expect(state.bossPhaseManagers.size).toBe(1);
      expect(state.bossPhaseManagers.has('boss-2')).toBe(true);
      expect(state.bossPhaseManagers.has('boss-1')).toBe(false);
      // boss-1 的 intro 被清空
      expect(state.bossIntros.value['boss-1']).toBeUndefined();
    });

    it('空敌人列表不创建任何 phaseManager / intro', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      boss.initBossFeatures([]);

      expect(state.bossPhaseManagers.size).toBe(0);
      expect(state.bossIntros.value).toEqual({});
    });

    it('仅普通敌人（无 Boss）不创建 phaseManager / intro', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      boss.initBossFeatures([makeNormalEnemy({ id: 'n1' }), makeNormalEnemy({ id: 'n2' })]);

      expect(state.bossPhaseManagers.size).toBe(0);
      expect(state.bossIntros.value).toEqual({});
    });
    it('清理后可重新初始化（验证 clear 语义）', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      boss.initBossFeatures([makeBossEnemy({ id: 'boss-1', phases: [makePhase()] })]);
      expect(state.bossPhaseManagers.size).toBe(1);

      // 模拟 cleanup 后重新初始化
      state.bossPhaseManagers.clear();
      state.bossIntros.value = {};
      boss.initBossFeatures([makeBossEnemy({ id: 'boss-2', phases: [makePhase()] })]);

      expect(state.bossPhaseManagers.size).toBe(1);
      expect(state.bossPhaseManagers.has('boss-2')).toBe(true);
    });
  });

  // -------------------- applyMechanicEffect --------------------

  describe('applyMechanicEffect：应用 Boss 机制效果', () => {
    it('stun_player：添加 stun 效果到 playerEffects，并记录日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'stun-boss', name: '黑龙' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'stun_player', intervalTurns: 3, params: { turns: 2 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'stun_player'));

      // 验证 stun 效果已添加
      expect(state.playerEffects.value.effects).toHaveLength(1);
      expect(state.playerEffects.value.effects[0].type).toBe('stun');
      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(2);
      expect(state.playerEffects.value.effects[0].source).toBe('enemy');
      expect(state.playerEffects.value.effects[0].sourceName).toBe('黑龙');
      // 验证日志
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.eventType).toBe('combat_event');
      expect(logCall.message).toContain('眩晕');
      expect(logCall.message).toContain('黑龙');
      expect(logCall.message).toContain('2');
    });

    it('stun_player：params.turns 缺失时默认 1 回合', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ name: '黑龙' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'stun_player', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'stun_player'));

      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(1);
    });

    it('silence_player：添加 silence 效果，默认 2 回合', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ name: '法师杀手' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'silence_player', intervalTurns: 5, params: { turns: 3 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'silence_player'));

      expect(state.playerEffects.value.effects[0].type).toBe('silence');
      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(3);
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      expect(log.addCombatLog.mock.calls[0][0].message).toContain('沉默');
    });

    it('silence_player：params 缺失时默认 2 回合', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ name: '法师杀手' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'silence_player', intervalTurns: 5 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'silence_player'));

      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(2);
    });

    it('debuff_aura：按 Boss 等级缩放后添加减益效果', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ name: '光环Boss', level: 5 });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{
          type: 'debuff_aura',
          intervalTurns: 3,
          params: { debuffType: 'attack_down', value: 10, turns: 3 },
        }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'debuff_aura'));

      // baseValue=10, bossLevel=5 → 10 × 1.32 = 13.2 → 13
      expect(state.playerEffects.value.effects[0].type).toBe('attack_down');
      expect(state.playerEffects.value.effects[0].value).toBe(13);
      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(3);
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      expect(log.addCombatLog.mock.calls[0][0].message).toContain('减益光环');
    });

    it('debuff_aura：params 缺失时使用默认值（debuffType=attack_down, value=10, turns=3）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ name: 'Boss', level: 1 });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'debuff_aura', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'debuff_aura'));

      expect(state.playerEffects.value.effects[0].type).toBe('attack_down');
      // level=1 → 10 × 1.0 = 10
      expect(state.playerEffects.value.effects[0].value).toBe(10);
      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(3);
    });

    /**
     * P21-045：`debuffType` 的唯一口径是 mechanic.params 本体。
     * 原 boss/engine 执行器会把参数副本另存一份到 `runtime.debuffAura`（零读取方），
     * 本用例把「参数 → 玩家身上效果类型」钉住，删除 runtime 字段后覆盖不降级。
     */
    it('debuff_aura：debuffType 参数决定施加到玩家身上的效果类型', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '光环Boss', level: 1 }));
      const phase = makePhase({
        mechanics: [{ type: 'debuff_aura', intervalTurns: 3, params: { debuffType: 'defense_down', value: 10, turns: 2 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'debuff_aura'));

      expect(state.playerEffects.value.effects[0].type).toBe('defense_down');
      expect(state.playerEffects.value.effects[0].remainingTurns).toBe(2);
      // runtime 不再有参数副本，第二次触发换类型时也不受影响
      expect(bossInstance.runtime).not.toHaveProperty('debuffAura');
    });

    /**
     * P19-014：healing_zone 改走 bossCtx.healEnemy，并按实际增量写日志。
     * 下列用例的 healEnemy 复刻 enemyStore.receiveHeal 的钳制语义（就地改 hp、上限 maxHp）。
     */
    it('healing_zone：走 bossCtx.healEnemy 回血，并以实际增量写治疗日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const enemy = makeBossEnemy({ name: '治疗Boss', hp: 100, maxHp: 1000 });
      const healEnemy = vi.fn((id: string, amount: number) => {
        if (id !== enemy.id) return;
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + amount);
      });
      const bossCtx = makeBossCtxMock({ healEnemy });
      const boss = useBossMechanics(state, log, bossCtx);

      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'healing_zone', intervalTurns: 2, params: { healPerTurn: 50 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'healing_zone'));

      expect(healEnemy).toHaveBeenCalledWith(enemy.id, 50);
      expect(enemy.hp).toBe(150);
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.eventType).toBe('combat_heal');
      expect(logCall.message).toContain('50');
      expect(logCall.targetName).toBe('治疗Boss');
    });

    it('P19-014：healing_zone 治疗量被 maxHp 截断时，日志写实际增量而非配置值', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const enemy = makeBossEnemy({ name: '治疗Boss', hp: 980, maxHp: 1000 });
      const healEnemy = vi.fn((id: string, amount: number) => {
        if (id !== enemy.id) return;
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + amount);
      });
      const boss = useBossMechanics(state, log, makeBossCtxMock({ healEnemy }));

      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'healing_zone', intervalTurns: 2, params: { healPerTurn: 50 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'healing_zone'));

      expect(enemy.hp).toBe(1000);
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const message = log.addCombatLog.mock.calls[0][0].message as string;
      expect(message).toContain('20');
      expect(message).not.toContain('50');
    });

    it('P19-014：healing_zone 在 Boss 满血时不回血也不写治疗日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const enemy = makeBossEnemy({ name: '治疗Boss', hp: 1000, maxHp: 1000 });
      const healEnemy = vi.fn((id: string, amount: number) => {
        if (id !== enemy.id) return;
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + amount);
      });
      const boss = useBossMechanics(state, log, makeBossCtxMock({ healEnemy }));

      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'healing_zone', intervalTurns: 2, params: { healPerTurn: 50 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'healing_zone'));

      expect(healEnemy).toHaveBeenCalledWith(enemy.id, 50);
      expect(enemy.hp).toBe(1000);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('healing_zone：params.healPerTurn 缺失时默认 5', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const enemy = makeBossEnemy({ name: 'Boss', hp: 100, maxHp: 1000 });
      const healEnemy = vi.fn((id: string, amount: number) => {
        if (id !== enemy.id) return;
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + amount);
      });
      const boss = useBossMechanics(state, log, makeBossCtxMock({ healEnemy }));

      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'healing_zone', intervalTurns: 2 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'healing_zone'));

      expect(healEnemy).toHaveBeenCalledWith(enemy.id, 5);
      expect(enemy.hp).toBe(105);
    });

    /**
     * P21-045：`healPerTurn: 0` 是合法配置（该阶段不治疗），必须不被默认值 5 顶掉。
     * 原 boss/engine 执行器把参数副本写进 `runtime.healingZone`（零读取方），
     * 删除后这条 falsy 边界只能在真实生效路径上钉住。
     */
    it('healing_zone：healPerTurn 为 0 时不回血也不写治疗日志（合法值，不被默认 5 顶掉）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const enemy = makeBossEnemy({ name: 'Boss', hp: 100, maxHp: 1000 });
      const healEnemy = vi.fn((id: string, amount: number) => {
        if (id !== enemy.id) return;
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + amount);
      });
      const boss = useBossMechanics(state, log, makeBossCtxMock({ healEnemy }));

      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'healing_zone', intervalTurns: 2, params: { healPerTurn: 0 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'healing_zone'));

      expect(healEnemy).toHaveBeenCalledWith(enemy.id, 0);
      expect(enemy.hp).toBe(100);
      expect(log.addCombatLog).not.toHaveBeenCalled();
      expect(bossInstance.runtime).not.toHaveProperty('healingZone');
    });

    it('aoe_attack：不修改 playerEffects，不记录日志（标记由 engine 设置）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy();
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'aoe_attack', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'aoe_attack'));

      expect(state.playerEffects.value.effects).toHaveLength(0);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('未匹配的机制类型（default 分支）不修改状态', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy();
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [],
      });

      // reflect_damage / enrage / damage_shield 等走 default 分支
      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'reflect_damage'));
      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'enrage'));
      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'damage_shield'));

      expect(state.playerEffects.value.effects).toHaveLength(0);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('phase.mechanics 中无匹配类型时，params 为空对象（不抛错）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ name: 'Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      // phase 中没有 stun_player 机制，但 mechType 传入 stun_player
      const phase = makePhase({
        mechanics: [{ type: 'aoe_attack', intervalTurns: 3 }],
      });

      // 不应抛错，mechanic 找不到时 params 默认为 {}
      expect(() => boss.applyMechanicEffect(bossInstance, mechOf(phase, 'stun_player'))).not.toThrow();
      // stun 效果仍会添加（用默认参数）
      expect(state.playerEffects.value.effects).toHaveLength(1);
    });
  });

  // -------------------- applyMechanicEffect: summon_minions（异步召唤小怪） --------------------

  describe('applyMechanicEffect：summon_minions 异步召唤小怪', () => {
    it('pendingSummons 为 0 时不调用 createMinion / rebuildInitiativeOrder', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 0;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      expect(bossCtx.createMinion).not.toHaveBeenCalled();
      expect(bossCtx.rebuildInitiativeOrder).not.toHaveBeenCalled();
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('pendingSummons 缺失（undefined）时不调用 createMinion', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      expect(bossCtx.createMinion).not.toHaveBeenCalled();
    });

    it('成功召唤多个小怪：调用 createMinion 多次、添加到 enemyPositions/enemyIds、调用 rebuildInitiativeOrder、记录日志', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn()
          .mockResolvedValueOnce({ id: 'm1', name: '史莱姆A' })
          .mockResolvedValueOnce({ id: 'm2', name: '史莱姆B' }),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-summon', name: '召唤师', level: 3 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 2;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      // createMinion 调用 2 次，参数为 ('slime', bossLevel)
      expect(bossCtx.createMinion).toHaveBeenCalledTimes(2);
      expect(bossCtx.createMinion).toHaveBeenCalledWith('slime', 3);
      // 小怪分配到前排，列号 0 和 1
      expect(state.enemyPositions.value['m1']).toEqual({ row: 'front', col: 0 });
      expect(state.enemyPositions.value['m2']).toEqual({ row: 'front', col: 1 });
      // enemyIds 追加小怪 id
      expect(state.enemyIds.value).toEqual(['m1', 'm2']);
      // 一次性重建先攻顺序
      expect(bossCtx.rebuildInitiativeOrder).toHaveBeenCalledTimes(1);
      // 每个小怪一条日志
      expect(log.addCombatLog).toHaveBeenCalledTimes(2);
      const firstCall = log.addCombatLog.mock.calls[0][0];
      expect(firstCall.message).toContain('召唤了');
      expect(firstCall.message).toContain('史莱姆A');
      expect(firstCall.targetId).toBe('m1');
      expect(firstCall.eventType).toBe('combat_event');
      // finally 重置 pendingSummons（runtime 字段）
      expect(bossInstance.runtime.pendingSummons).toBe(0);
    });

    /**
     * P20-013：召唤物同时存活上限 + 站位与开战布阵同源
     *
     * 缺陷回顾：summon_minions 只校验 count > 0，无存活计数与上限（亡者领主每 3 回合稳定 +3），
     * 且前排满后 `backAvailableCol ?? 0` 会回落到与 Boss 同格的 {back, col:0}，
     * 使第 7 个单位渲染重叠并被误判为后排而白拿物理减伤。
     */
    describe('召唤物存活上限与站位同源（P20-013）', () => {
      /** 构造 n 个存活召唤物并登记到 runtime + state.enemies */
      function seedAliveSummons(
        state: { runtime?: unknown; enemies: { value: unknown[] } },
        runtime: { summonedEnemyIds?: string[] },
        count: number
      ): void {
        const ids = Array.from({ length: count }, (_, i) => `s${i}`);
        runtime.summonedEnemyIds = [...ids];
        state.enemies.value = ids.map(id => ({ id, hp: 10 }));
      }

      it('存活召唤物已达上限时放弃召唤，不创建小怪并写日志', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({ createMinion: vi.fn().mockResolvedValue({ id: 'm1', name: '骷髅' }) });
        const boss = useBossMechanics(state, log, bossCtx);

        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        seedAliveSummons(state, bossInstance.runtime, MAX_ALIVE_BOSS_SUMMONS);
        bossInstance.runtime.pendingSummons = 3;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        expect(bossCtx.createMinion).not.toHaveBeenCalled();
        expect(bossCtx.rebuildInitiativeOrder).not.toHaveBeenCalled();
        expect(state.enemyIds.value).toEqual([]);
        const messages = log.addCombatLog.mock.calls.map(c => (c[0] as { message: string }).message);
        expect(messages.some(m => m.includes('上限'))).toBe(true);
      });

      it('召唤物死亡后名额自动回退，死者不再占用上限', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({
          createMinion: vi.fn()
            .mockResolvedValueOnce({ id: 'm1', name: '骷髅A' })
            .mockResolvedValueOnce({ id: 'm2', name: '骷髅B' })
        });
        const boss = useBossMechanics(state, log, bossCtx);

        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        // 上限只占 2 个名额，但其中 s0 已阵亡 → 剩余名额 = 上限 - 1
        seedAliveSummons(state, bossInstance.runtime, 2);
        (state.enemies.value as Array<{ id: string; hp: number }>).find(e => e.id === 's0')!.hp = 0;
        bossInstance.runtime.pendingSummons = 2;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        expect(bossCtx.createMinion).toHaveBeenCalledTimes(2);
        // 阵亡者的名额已回收，新召唤物登记在存活者之后
        expect(bossInstance.runtime.summonedEnemyIds).toEqual(['s1', 'm1', 'm2']);
      });

      it('名额不足时只召唤可用数量，并在日志中说明实际数量', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({
          createMinion: vi.fn().mockResolvedValue({ id: 'm1', name: '骷髅' })
        });
        const boss = useBossMechanics(state, log, bossCtx);

        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        // 只剩 2 个名额（上限 4 - 存活 2），但本轮要求召唤 3 只
        seedAliveSummons(state, bossInstance.runtime, MAX_ALIVE_BOSS_SUMMONS - 2);
        bossInstance.runtime.pendingSummons = 3;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        expect(bossCtx.createMinion).toHaveBeenCalledTimes(2);
        const messages = log.addCombatLog.mock.calls.map(c => (c[0] as { message: string }).message);
        expect(messages.some(m => m.includes('2 / 3'))).toBe(true);
      });

      it('前排占满时召唤物落到后排空格，不再与 Boss 同格', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({ createMinion: vi.fn().mockResolvedValue({ id: 'm1', name: '骷髅' }) });
        const boss = useBossMechanics(state, log, bossCtx);

        // 开战格局：Boss 固定后排 0，前排 3 格已被原生小怪占满
        state.enemyPositions.value = {
          boss: { row: 'back', col: 0 },
          n0: { row: 'front', col: 0 },
          n1: { row: 'front', col: 1 },
          n2: { row: 'front', col: 2 },
        };
        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        bossInstance.runtime.pendingSummons = 1;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        // 旧实现回落到 {back, col:0}（与 Boss 同格并白拿后排减伤）
        expect(state.enemyPositions.value['m1']).toEqual({ row: 'back', col: 1 });
      });

      it('站位网格占满时放弃召唤并写日志，不产生无站位的幽灵单位', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({ createMinion: vi.fn().mockResolvedValue({ id: 'm1', name: '骷髅' }) });
        const boss = useBossMechanics(state, log, bossCtx);

        state.enemyPositions.value = {
          b0: { row: 'back', col: 0 }, b1: { row: 'back', col: 1 }, b2: { row: 'back', col: 2 },
          f0: { row: 'front', col: 0 }, f1: { row: 'front', col: 1 }, f2: { row: 'front', col: 2 },
        };
        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        bossInstance.runtime.pendingSummons = 2;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        expect(bossCtx.createMinion).not.toHaveBeenCalled();
        expect(Object.keys(state.enemyPositions.value)).toHaveLength(6);
        const messages = log.addCombatLog.mock.calls.map(c => (c[0] as { message: string }).message);
        expect(messages.some(m => m.includes('空位'))).toBe(true);
      });

      it('召唤失败时回滚本轮登记的名额，失败小怪不永久占用上限', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({
          createMinion: vi.fn()
            .mockResolvedValueOnce({ id: 'm1', name: '骷髅A' })
            .mockRejectedValueOnce(new Error('创建失败'))
        });
        const boss = useBossMechanics(state, log, bossCtx);

        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        bossInstance.runtime.pendingSummons = 2;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();
        errSpy.mockRestore();

        // m1 已被清理（不在站位表 / enemyIds），其名额也应一并回滚
        expect(state.enemyPositions.value['m1']).toBeUndefined();
        expect(state.enemyIds.value).not.toContain('m1');
        expect(bossInstance.runtime.summonedEnemyIds).toEqual([]);
        // P21-047：回滚必须同时撤销 enemy Store 的实例本体，否则它跨战斗滞留在缓存里
        expect(bossCtx.removeMinion).toHaveBeenCalledTimes(1);
        expect(bossCtx.removeMinion).toHaveBeenCalledWith('m1');
      });

      /**
       * P21-047：召唤名额是在同步阶段按当时的空格数钳制的，钳制之后仍有 `await` 间隙。
       * 双 Boss 同回合各自发起异步召唤时，后落地的一方会把空格吃光——
       * `createMinion` 已把实例登记进 enemy Store（activeEnemyIds + enemiesCache），
       * 而战斗的缓存回收只按 `state.enemyIds` 逐个删，未入场的实例永远删不到 ⇒ 孤儿。
       */
      it('钳制后空格被并发召唤吃光时，撤销已创建的小怪，不留孤儿实例', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({
          createMinion: vi.fn()
            .mockResolvedValueOnce({ id: 'm1', name: '骷髅A' })
            .mockImplementationOnce(async () => {
              // 模拟另一只 Boss 的召唤在本次 await 期间落位，占掉最后一个空格
              state.enemyPositions.value = {
                ...state.enemyPositions.value,
                other: { row: 'back', col: 2 },
              };
              return { id: 'm2', name: '骷髅B' };
            })
        });
        const boss = useBossMechanics(state, log, bossCtx);

        // 开战格局：Boss + 3 只原生小怪占满前排，剩后排 2 格（钳制时允许召唤 2 只）
        state.enemyPositions.value = {
          b0: { row: 'back', col: 0 },
          f0: { row: 'front', col: 0 },
          f1: { row: 'front', col: 1 },
          f2: { row: 'front', col: 2 },
        };
        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        bossInstance.runtime.pendingSummons = 2;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        // m1 正常入场
        expect(state.enemyPositions.value['m1']).toEqual({ row: 'back', col: 1 });
        expect(state.enemyIds.value).toContain('m1');
        // m2 无位可入：既不登记战斗，也不留在 enemy Store 里
        expect(state.enemyPositions.value['m2']).toBeUndefined();
        expect(state.enemyIds.value).not.toContain('m2');
        expect(bossInstance.runtime.summonedEnemyIds).toEqual(['m1']);
        expect(bossCtx.removeMinion).toHaveBeenCalledTimes(1);
        expect(bossCtx.removeMinion).toHaveBeenCalledWith('m2');
        expect(bossCtx.rebuildInitiativeOrder).toHaveBeenCalledTimes(1);
        const messages = log.addCombatLog.mock.calls.map(c => (c[0] as { message: string }).message);
        expect(messages.some(m => m.includes('骷髅A'))).toBe(true);
        expect(messages.some(m => m.includes('骷髅B'))).toBe(false);
      });

      it('战斗在 createMinion 期间结束时，撤销已创建的小怪再退出', async () => {
        const state = makeStateMock();
        const log = makeLogMock();
        const bossCtx = makeBossCtxMock({
          createMinion: vi.fn().mockImplementation(async () => {
            // 玩家在 createMinion 期间逃跑 / 阵亡，战斗已不在 fighting
            state.state.value = 'ended';
            return { id: 'm1', name: '骷髅' };
          })
        });
        const boss = useBossMechanics(state, log, bossCtx);

        const bossInstance = wrapAsBossInstance(makeBossEnemy({ name: '亡者领主' }));
        bossInstance.runtime.pendingSummons = 1;
        const phase = makePhase({ mechanics: [{ type: 'summon_minions', intervalTurns: 3 }] });

        boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
        await flushPromises();

        expect(bossCtx.removeMinion).toHaveBeenCalledTimes(1);
        expect(bossCtx.removeMinion).toHaveBeenCalledWith('m1');
        expect(state.enemyIds.value).toEqual([]);
        expect(state.enemyPositions.value['m1']).toBeUndefined();
        expect(bossCtx.rebuildInitiativeOrder).not.toHaveBeenCalled();
      });
    });

    it('召唤物种类走 params.minionId（P17-023）', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockResolvedValueOnce({ id: 'm1', name: '骷髅' }),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-summon', name: '亡者领主', level: 3 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 1;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3, params: { count: 1, minionId: 'mob_skeleton' } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      // P17-023：原硬编码 'slime'，召唤物种类应跟随 params.minionId
      expect(bossCtx.createMinion).toHaveBeenCalledWith('mob_skeleton', 3);
    });

    it('createMinion 返回 null 时立即停止（同 id 再试也是 null）并留一条失败日志', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'm2', name: '史莱姆B' }),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤师' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 2;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      // BUG-008：模板缺失是同 id 的确定性失败，不再空转第二次；且必须留下可观测痕迹
      expect(bossCtx.createMinion).toHaveBeenCalledTimes(1);
      expect(state.enemyIds.value).toEqual([]);
      expect(bossCtx.rebuildInitiativeOrder).not.toHaveBeenCalled();
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(vi.mocked(log.addCombatLog).mock.calls[0])).toContain('召唤仪式没有生效');
      // pendingSummons 被重置（runtime 字段）
      expect(bossInstance.runtime.pendingSummons).toBe(0);
    });

    it('所有 createMinion 都返回 null 时不重建先攻、但必须留一条失败日志（BUG-008）', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockResolvedValue(null),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤师' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 2;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      expect(bossCtx.rebuildInitiativeOrder).not.toHaveBeenCalled();
      // 旧实现是一条日志都没有（玩家只看到"召唤了"却什么都没出现）；现在至少一条失败日志
      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(vi.mocked(log.addCombatLog).mock.calls[0])).toContain('召唤仪式没有生效');
      // finally 仍重置 pendingSummons（runtime 字段）
      expect(bossInstance.runtime.pendingSummons).toBe(0);
    });

    it('createMinion 抛错时调用 console.error 并在 finally 重置 pendingSummons', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockRejectedValue(new Error('创建失败')),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤师' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 2;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      // P2-32 修复：catch 块现在使用 console.error 记录完整错误信息（包含错误对象）
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('召唤小怪失败'), expect.any(Error));
      // finally 仍重置 pendingSummons（runtime 字段）
      expect(bossInstance.runtime.pendingSummons).toBe(0);
      // 不调用 rebuildInitiativeOrder（因为异常前 newMinions 为空）
      expect(bossCtx.rebuildInitiativeOrder).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it('已有前排位置时寻找可用列（覆盖 find 命中分支）', async () => {
      const state = makeStateMock();
      // 预设前排已有 col 0 和 col 1
      state.enemyPositions.value = {
        existing1: { row: 'front', col: 0 },
        existing2: { row: 'front', col: 1 },
      };
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockResolvedValue({ id: 'm1', name: '新史莱姆' }),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤师' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 1;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      // 应该分配到 col 2（最后一个可用列）
      expect(state.enemyPositions.value['m1']).toEqual({ row: 'front', col: 2 });
    });

    it('前排位置已满（col 0/1/2 全占）时回退到 col 0（覆盖 ?? 0 分支）', async () => {
      const state = makeStateMock();
      state.enemyPositions.value = {
        e0: { row: 'front', col: 0 },
        e1: { row: 'front', col: 1 },
        e2: { row: 'front', col: 2 },
      };
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockResolvedValue({ id: 'm1', name: '新史莱姆' }),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '召唤师' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingSummons = 1;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      // P2-41 修复：前排三列全满时回退到后排 col 0
      expect(state.enemyPositions.value['m1']).toEqual({ row: 'back', col: 0 });
    });
  });

  // -------------------- 返回值结构 --------------------

  describe('返回值结构', () => {
    it('返回包含 3 个方法的对象', () => {
      const boss = useBossMechanics(makeStateMock(), makeLogMock(), makeBossCtxMock());
      expect(typeof boss.initBossFeatures).toBe('function');
      expect(typeof boss.applyMechanicEffect).toBe('function');
      expect(typeof boss.scaleBossEffectValue).toBe('function');
    });
  });

  // -------------------- 验证 bossCtx.getPlayerName 调用 --------------------

  describe('bossCtx.getPlayerName 调用', () => {
    it('applyMechanicEffect 触发时调用 bossCtx.getPlayerName 获取玩家名称', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ name: '黑龙' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'stun_player', intervalTurns: 3, params: { turns: 1 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'stun_player'));

      expect(bossCtx.getPlayerName).toHaveBeenCalled();
      // 日志中包含 getPlayerName 返回的玩家名称
      expect(log.addCombatLog.mock.calls[0][0].targetName).toBe('英雄');
    });
  });

  // -------------------- initBossFeatures：bossInstances Map 初始化 --------------------

  describe('initBossFeatures：bossInstances Map 初始化', () => {
    it('为 isBoss 的敌人创建 bossInstances 映射', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      const bossEnemy = makeBossEnemy({ id: 'boss-1' });
      const normal = makeNormalEnemy({ id: 'normal-1' });

      boss.initBossFeatures([bossEnemy, normal]);

      expect(state.bossInstances.has('boss-1')).toBe(true);
      expect(state.bossInstances.has('normal-1')).toBe(false);
    });

    it('bossInstance.base 与 enemy 保持同引用', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      const bossEnemy = makeBossEnemy({ id: 'boss-1' });
      boss.initBossFeatures([bossEnemy]);

      const bossInstance = state.bossInstances.get('boss-1');
      expect(bossInstance).toBeDefined();
      expect(bossInstance.base).toBe(bossEnemy);
    });

    it('非 Boss 敌人不创建 bossInstances', () => {
      const state = makeStateMock();
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());

      boss.initBossFeatures([makeNormalEnemy({ id: 'n1' }), makeNormalEnemy({ id: 'n2' })]);

      expect(state.bossInstances.size).toBe(0);
    });
  });

  // -------------------- applyBossDefenseMechanics --------------------

  describe('applyBossDefenseMechanics：Boss 防御机制', () => {
    it('invulnerable 无敌时伤害为 0 且 blocked=true', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', name: '无敌Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.invulnerable = true;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.applyBossDefenseMechanics(enemy, 100);

      expect(result.damage).toBe(0);
      expect(result.blocked).toBe(true);
    });

    it('invulnerable 时记录"免疫伤害"日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', name: '无敌Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.invulnerable = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossDefenseMechanics(enemy, 100);

      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('无敌');
      expect(logCall.message).toContain('免疫');
      expect(logCall.targetName).toBe('无敌Boss');
    });

    it('shield 大于伤害时吸收全部，shield 剩余', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', name: '护盾Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 50;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.applyBossDefenseMechanics(enemy, 30);

      expect(result.damage).toBe(0);
      expect(result.blocked).toBe(true);
      expect(bossInstance.runtime.shield).toBe(20);
    });

    it('shield 等于伤害时全部吸收（边界）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 30;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.applyBossDefenseMechanics(enemy, 30);

      expect(result.damage).toBe(0);
      expect(result.blocked).toBe(true);
      expect(bossInstance.runtime.shield).toBe(0);
    });

    it('shield 小于伤害时击破，返回剩余伤害', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 10;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.applyBossDefenseMechanics(enemy, 30);

      expect(result.damage).toBe(20);
      expect(result.blocked).toBe(false);
    });

    it('shield 被击破时 shield 归零', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 10;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossDefenseMechanics(enemy, 30);

      expect(bossInstance.runtime.shield).toBe(0);
    });

    it('shield 被击破时记录"护盾被击破"日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', name: '护盾Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 10;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossDefenseMechanics(enemy, 30);

      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('护盾被击破');
      expect(logCall.message).toContain('10');
      expect(logCall.targetName).toBe('护盾Boss');
    });

    it('无 shield（undefined）时直接返回原伤害', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      // runtime.shield 未设置（undefined）
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.applyBossDefenseMechanics(enemy, 50);

      expect(result.damage).toBe(50);
      expect(result.blocked).toBe(false);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('非 Boss（bossInstances 无此 id）时直接返回原伤害', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeNormalEnemy({ id: 'normal-1' });
      // bossInstances 为空，不包含 normal-1

      const result = boss.applyBossDefenseMechanics(enemy, 50);

      expect(result.damage).toBe(50);
      expect(result.blocked).toBe(false);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    // P20-024：三种格挡结果都要广播 COMBAT_DAMAGE_BLOCKED，供特效层出「免疫 / 吸收 N」飘字
    it('P20-024：无敌格挡广播 COMBAT_DAMAGE_BLOCKED（reason=immune，amount 为被免疫的原伤害）', () => {
      const state = makeStateMock();
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());
      const enemy = makeBossEnemy({ id: 'boss-1', name: '无敌Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.invulnerable = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossDefenseMechanics(enemy, 100);

      expect(emitSpy).toHaveBeenCalledWith(GameEvents.COMBAT_DAMAGE_BLOCKED, {
        enemyId: 'boss-1', enemyName: '无敌Boss', reason: 'immune', amount: 100,
      });
    });

    it('P20-024：护盾全额吸收广播 reason=absorb 且 amount 为吸收量', () => {
      const state = makeStateMock();
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());
      const enemy = makeBossEnemy({ id: 'boss-1', name: '护盾Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 50;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossDefenseMechanics(enemy, 30);

      expect(emitSpy).toHaveBeenCalledWith(GameEvents.COMBAT_DAMAGE_BLOCKED, {
        enemyId: 'boss-1', enemyName: '护盾Boss', reason: 'absorb', amount: 30,
      });
    });

    it('P20-024：护盾被击破时 amount 只报被吸收部分（不是溢出后的伤害）', () => {
      const state = makeStateMock();
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());
      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.shield = 10;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.applyBossDefenseMechanics(enemy, 30);

      expect(result.damage).toBe(20);
      expect(emitSpy).toHaveBeenCalledWith(GameEvents.COMBAT_DAMAGE_BLOCKED, {
        enemyId: 'boss-1', enemyName: '黑龙', reason: 'absorb', amount: 10,
      });
    });

    it('P20-024 回归：未格挡时不广播 COMBAT_DAMAGE_BLOCKED', () => {
      const state = makeStateMock();
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const boss = useBossMechanics(state, makeLogMock(), makeBossCtxMock());
      const enemy = makeBossEnemy({ id: 'boss-1' });
      state.bossInstances.set(enemy.id, wrapAsBossInstance(enemy));

      boss.applyBossDefenseMechanics(enemy, 50);

      const blockedEvents = emitSpy.mock.calls.filter(c => c[0] === GameEvents.COMBAT_DAMAGE_BLOCKED);
      expect(blockedEvents).toHaveLength(0);
    });
  });

  // -------------------- applyBossCounterMechanics --------------------

  describe('applyBossCounterMechanics：Boss 反击机制', () => {
    it('reflectDamage 反弹伤害给玩家', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1', name: '反弹Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.reflectDamage = 0.2;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 50);

      // reflectAmount = Math.floor(50 * 0.2) = 10
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledWith(10);
    });

    it('reflectDamage 反弹值 = Math.floor(actualDamage * reflectDamage)', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.reflectDamage = 0.33;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 100);

      // reflectAmount = Math.floor(100 * 0.33) = Math.floor(33) = 33
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledWith(33);
    });

    it('reflectDamage 反弹伤害记录日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1', name: '反弹Boss' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.reflectDamage = 0.2;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 50);

      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.eventType).toBe('combat_damage');
      expect(logCall.message).toContain('反弹');
      expect(logCall.message).toContain('10');
      expect(logCall.targetType).toBe('player');
    });

    it('counterStance 反击对玩家造成 50% 伤害', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.counterStance = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 50);

      // counterDamage = Math.floor(50 * 0.5) = 25
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledWith(25);
    });

    it('counterStance 反击伤害 = Math.floor(actualDamage * 0.5)', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.counterStance = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 55);

      // counterDamage = Math.floor(55 * 0.5) = Math.floor(27.5) = 27
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledWith(27);
    });

    it('counterStance 反击后清除标记', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.counterStance = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 50);

      expect(bossInstance.runtime.counterStance).toBe(false);
    });

    it('reflectDamage + counterStance 同时触发两次 applyDamageToPlayer', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.reflectDamage = 0.2;
      bossInstance.runtime.counterStance = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 50);

      // reflectAmount = Math.floor(50 * 0.2) = 10
      // counterDamage = Math.floor(50 * 0.5) = 25
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledTimes(2);
      expect(bossCtx.applyDamageToPlayer).toHaveBeenNthCalledWith(1, 10);
      expect(bossCtx.applyDamageToPlayer).toHaveBeenNthCalledWith(2, 25);
      // 两条日志
      expect(log.addCombatLog).toHaveBeenCalledTimes(2);
      // counterStance 被清除
      expect(bossInstance.runtime.counterStance).toBe(false);
    });

    it('actualDamage <= 0 时不触发反击', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.reflectDamage = 0.5;
      bossInstance.runtime.counterStance = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 0);

      expect(bossCtx.applyDamageToPlayer).not.toHaveBeenCalled();
      expect(log.addCombatLog).not.toHaveBeenCalled();
      // counterStance 未被清除（未进入反击逻辑）
      expect(bossInstance.runtime.counterStance).toBe(true);
    });

    it('非 Boss（bossInstances 无此 id）时不触发反击', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeNormalEnemy({ id: 'normal-1' });
      // bossInstances 为空

      boss.applyBossCounterMechanics(enemy, 50);

      expect(bossCtx.applyDamageToPlayer).not.toHaveBeenCalled();
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('reflectDamage 反弹值向下取整为 0 时不造成反伤', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-1' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.reflectDamage = 0.01;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.applyBossCounterMechanics(enemy, 50);

      // reflectAmount = Math.floor(50 * 0.01) = Math.floor(0.5) = 0
      expect(bossCtx.applyDamageToPlayer).not.toHaveBeenCalled();
    });
  });

  // -------------------- checkBossRevive --------------------

  describe('checkBossRevive：Boss 复活机制', () => {
    it('canRevive 时恢复 50% HP 并返回 true', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', maxHp: 1000, hp: 0 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.canRevive = true;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.checkBossRevive(enemy);

      expect(result).toBe(true);
      expect(enemy.hp).toBe(500);
    });

    it('HP 恢复值 = Math.floor(maxHp * 0.5) 向下取整', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', maxHp: 999, hp: 0 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.canRevive = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.checkBossRevive(enemy);

      // Math.floor(999 * 0.5) = Math.floor(499.5) = 499
      expect(enemy.hp).toBe(499);
    });

    it('canRevive 时记录复活日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', name: '黑龙', maxHp: 1000, hp: 0 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.canRevive = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.checkBossRevive(enemy);

      expect(log.addCombatLog).toHaveBeenCalledTimes(1);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('复活');
      expect(logCall.message).toContain('50%');
      expect(logCall.targetName).toBe('黑龙');
      expect(logCall.targetId).toBe('boss-1');
    });

    it('canRevive 后标记被清除（不可重复复活）', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', maxHp: 1000, hp: 0 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.canRevive = true;
      state.bossInstances.set(enemy.id, bossInstance);

      boss.checkBossRevive(enemy);

      expect(bossInstance.runtime.canRevive).toBe(false);

      // 第二次调用不复活
      enemy.hp = 0;
      const result2 = boss.checkBossRevive(enemy);
      expect(result2).toBe(false);
      expect(enemy.hp).toBe(0);
    });

    it('无 canRevive 时返回 false 且不修改 HP', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', maxHp: 1000, hp: 0 });
      const bossInstance = wrapAsBossInstance(enemy);
      // canRevive 未设置（undefined）
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.checkBossRevive(enemy);

      expect(result).toBe(false);
      expect(enemy.hp).toBe(0);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });

    it('canRevive=false 时返回 false', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeBossEnemy({ id: 'boss-1', maxHp: 1000, hp: 0 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.canRevive = false;
      state.bossInstances.set(enemy.id, bossInstance);

      const result = boss.checkBossRevive(enemy);

      expect(result).toBe(false);
      expect(enemy.hp).toBe(0);
    });

    it('非 Boss（bossInstances 无此 id）时返回 false', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const boss = useBossMechanics(state, log, makeBossCtxMock());

      const enemy = makeNormalEnemy({ id: 'normal-1', maxHp: 100, hp: 0 });
      // bossInstances 为空

      const result = boss.checkBossRevive(enemy);

      expect(result).toBe(false);
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });
  });

  // -------------------- 2026-11 补齐：summon_elite / split / arena_hazard / steal_buff --------------------

  describe('applyMechanicEffect：summon_elite 召唤精英', () => {
    it('pendingEliteSummons 置位时召唤精英怪并按 BOSS_ELITE_STAT_MULTIPLIER 强化属性', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const eliteMinion = { id: 'e1', name: '史莱姆', maxHp: 100, hp: 100, damage: [10, 20] };
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockResolvedValue(eliteMinion),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-elite', name: '召唤者', level: 5 });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingEliteSummons = true;
      const phase = makePhase({
        mechanics: [{ type: 'summon_elite', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_elite'));
      await flushPromises();

      expect(bossCtx.createMinion).toHaveBeenCalledWith('slime', 5);
      // 1.5 倍强化：maxHp 150 / hp 150 / damage [15, 30]
      expect(eliteMinion.maxHp).toBe(150);
      expect(eliteMinion.hp).toBe(150);
      expect(eliteMinion.damage).toEqual([15, 30]);
      expect(state.enemyIds.value).toEqual(['e1']);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('精英');
      expect(logCall.message).toContain('史莱姆');
      // 标记被消费
      expect(bossInstance.runtime.pendingEliteSummons).toBe(false);
    });

    it('pendingEliteSummons 未置位时不召唤', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-elite' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'summon_elite', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_elite'));
      await flushPromises();

      expect(bossCtx.createMinion).not.toHaveBeenCalled();
    });

    it('count:0 为合法值（不召唤）且不被默认值覆盖', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-elite' });
      const bossInstance = wrapAsBossInstance(enemy);
      bossInstance.runtime.pendingEliteSummons = true;
      const phase = makePhase({
        mechanics: [{ type: 'summon_elite', intervalTurns: 3, params: { count: 0 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_elite'));
      await flushPromises();

      expect(bossCtx.createMinion).not.toHaveBeenCalled();
    });
  });

  describe('applyMechanicEffect：split 分裂', () => {
    it('默认分裂 2 个复制体，生命为 Boss 上限的 30%，重命名并记录日志', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const clone1 = { id: 'c1', name: '史莱姆', maxHp: 50, hp: 50 };
      const clone2 = { id: 'c2', name: '史莱姆', maxHp: 50, hp: 50 };
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn()
          .mockResolvedValueOnce(clone1)
          .mockResolvedValueOnce(clone2),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-split', name: '母体', maxHp: 1000 });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'split', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'split'));
      await flushPromises();

      expect(bossCtx.createMinion).toHaveBeenCalledTimes(2);
      // floor(1000 × 0.3) = 300
      expect(clone1.maxHp).toBe(300);
      expect(clone1.hp).toBe(300);
      expect(clone1.name).toBe('母体的分裂体');
      expect(clone2.maxHp).toBe(300);
      expect(state.enemyIds.value).toEqual(['c1', 'c2']);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('分裂');
      expect(logCall.message).toContain('母体的分裂体');
    });

    it('params.count 指定分裂体数量', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock({
        createMinion: vi.fn().mockResolvedValue({ id: 'c1', name: '史莱姆', maxHp: 50, hp: 50 }),
      });
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-split', name: '母体', maxHp: 1000 });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'split', intervalTurns: 3, params: { count: 1 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'split'));
      await flushPromises();

      expect(bossCtx.createMinion).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * P20-014：召唤产出的 origin 来源标记
   *
   * 缺陷回顾：机制召唤物的 dataId 与区域野怪模板同 id（亡者领主召的正是 mob_skeleton），
   * 胜利结算只凭 dataId 全额发经验金币、roll 区域掉落并上报击杀任务进度，
   * 于是"拖延打召唤物"等价于刷区域内容。修复给 EnemyInstance 增加 origin 标记，
   * 三条产出路径必须分别写 summon / split，结算侧才能分流。
   */
  describe('applyMechanicEffect：召唤产出的 origin 来源标记（P20-014）', () => {
    it('summon_minions 产出的小怪由 native 改写为 summon', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const minion = { id: 'm1', name: '骷髅', origin: 'native' };
      const bossCtx = makeBossCtxMock({ createMinion: vi.fn().mockResolvedValue(minion) });
      const boss = useBossMechanics(state, log, bossCtx);
      const bossInstance = wrapAsBossInstance(makeBossEnemy({ id: 'boss-origin-1', level: 3 }));
      bossInstance.runtime.pendingSummons = 1;
      const phase = makePhase({
        mechanics: [{ type: 'summon_minions', intervalTurns: 3, params: { count: 1, minionId: 'mob_skeleton' } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_minions'));
      await flushPromises();

      expect(minion.origin).toBe('summon');
    });

    it('summon_elite 产出的精英同样标 summon（与 summon_minions 同口径）', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const elite = { id: 'e1', name: '精英骷髅', maxHp: 100, hp: 100, origin: 'native' };
      const bossCtx = makeBossCtxMock({ createMinion: vi.fn().mockResolvedValue(elite) });
      const boss = useBossMechanics(state, log, bossCtx);
      const bossInstance = wrapAsBossInstance(makeBossEnemy({ id: 'boss-origin-2', level: 3 }));
      bossInstance.runtime.pendingEliteSummons = true;
      const phase = makePhase({
        mechanics: [{ type: 'summon_elite', intervalTurns: 3, params: { count: 1, minionId: 'mob_skeleton' } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'summon_elite'));
      await flushPromises();

      expect(elite.origin).toBe('summon');
    });

    it('split 产出的分裂体标 split（与召唤物区分，但同属机制来源）', async () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const clone = { id: 'c1', name: '史莱姆', maxHp: 50, hp: 50, origin: 'native' };
      const bossCtx = makeBossCtxMock({ createMinion: vi.fn().mockResolvedValue(clone) });
      const boss = useBossMechanics(state, log, bossCtx);
      const bossInstance = wrapAsBossInstance(makeBossEnemy({ id: 'boss-origin-3', name: '母体', maxHp: 1000 }));
      const phase = makePhase({
        mechanics: [{ type: 'split', intervalTurns: 3, params: { count: 1 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'split'));
      await flushPromises();

      expect(clone.origin).toBe('split');
    });
  });

  describe('applyMechanicEffect：arena_hazard 场地危险', () => {
    it('默认基础伤害 8 按 Boss 等级缩放后对玩家生效', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-hazard', name: '灾厄', level: 5 });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'arena_hazard', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'arena_hazard'));

      // scaleBossEffectValue(8, 5) = floor(8 × 1.32) = 10
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledWith(10);
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('场地危险');
      expect(logCall.message).toContain('10');
    });

    it('params.damage 覆盖基础伤害', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-hazard', level: 1 });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'arena_hazard', intervalTurns: 3, params: { damage: 25 } }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'arena_hazard'));

      // level 1 无缩放
      expect(bossCtx.applyDamageToPlayer).toHaveBeenCalledWith(25);
    });
  });

  describe('applyMechanicEffect：steal_buff 偷取增益', () => {
    it('玩家持有可偷取增益时：从玩家移除并施加到 Boss 敌方效果容器', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      // 玩家挂一个 attack_up 增益
      state.playerEffects.value.effects.push({
        id: 'buff-1', type: 'attack_up', remainingTurns: 3, value: 10,
        source: 'player', sourceName: '英雄',
      });

      const enemy = makeBossEnemy({ id: 'boss-steal', name: '窃取者' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'steal_buff', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'steal_buff'));

      // 玩家身上增益被移除
      expect(state.playerEffects.value.effects.find(e => e.type === 'attack_up')).toBeUndefined();
      // Boss 获得同类型增益（新 id、来源为 enemy）
      const bossBuff = state.enemyEffects.value['boss-steal']?.effects.find(e => e.type === 'attack_up');
      expect(bossBuff).toBeDefined();
      expect(bossBuff!.source).toBe('enemy');
      expect(bossBuff!.sourceName).toBe('窃取者');
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('偷取');
    });

    it('玩家无可偷取增益时记录"没有可偷取的增益"日志', () => {
      const state = makeStateMock();
      const log = makeLogMock();
      const bossCtx = makeBossCtxMock();
      const boss = useBossMechanics(state, log, bossCtx);

      const enemy = makeBossEnemy({ id: 'boss-steal', name: '窃取者' });
      const bossInstance = wrapAsBossInstance(enemy);
      const phase = makePhase({
        mechanics: [{ type: 'steal_buff', intervalTurns: 3 }],
      });

      boss.applyMechanicEffect(bossInstance, mechOf(phase, 'steal_buff'));

      expect(state.enemyEffects.value['boss-steal']).toBeUndefined();
      const logCall = log.addCombatLog.mock.calls[0][0];
      expect(logCall.message).toContain('没有可偷取的增益');
    });
  });
});
