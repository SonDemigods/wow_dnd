/**
 * @fileoverview 职业被动技能 Composable（usePassiveSkills）单元测试
 *
 * 覆盖 usePassiveSkills 的：
 * 1. loadPassives：从 getPassivesByClassId 加载当前职业被动
 * 2. onCombatStart / onTurnStart / onAttack / onDamaged / onKill：
 *    按 trigger 过滤并执行对应被动
 * 3. checkLowHpPassives：hp/maxHp < 0.3 时触发 on_low_hp 被动
 * 4. applyHeal：
 *    - on_attack 触发：按 damage × value 吸血
 *    - 其他触发：按 maxHp × value 百分比治疗
 * 5. applyResourceGen：调用 resourceSystems 中匹配类型系统的 grant（外部授予语义）
 * 6. getDamageReduction：多个 damage_reduction 取最大值，condition 过滤
 * 7. getStatModifiers：返回满足条件的 stat_modifier 列表
 * 8. evaluateCondition：支持 hp < 0.3 等条件表达式
 *
 * Mock 策略：
 *  - useCharacterStore mock 模块（classId/hp/maxHp/name/receiveHeal）
 *  - getPassivesByClassId mock 模块（返回测试被动列表）
 *  - state / log 构造 minimal mock
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { usePassiveSkills } from '@/modules/combat/composables/usePassiveSkills';
import { createRngFromFn } from '@/utils/rng';
// 加载失败路径通过 errorReporter 上报，spy 真实单例断言上报行为
import { errorReporter } from '@/utils/errorReport';
import type { PassiveSkill, PassiveEffect } from '@/modules/character/types';
import type { ICombatContext } from '@/modules/combat/combatContext';
// P21-012：面板侧共用的构造函数（用于断言战斗内外两条路径产出同一份词条列表）
import { evaluatePassiveCondition, passiveStatModifiers } from '@/modules/combat/composables/helpers/playerStatModifiers';

// mock characterStore
const characterMock = {
  classId: 'warrior' as never,
  name: '英雄',
  hp: 100,
  maxHp: 100,
  receiveHeal: vi.fn(),
};
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: vi.fn(() => characterMock),
}));

// mock configCache（替代原 @/data/config_class_passives）
const getPassivesByClassIdMock = vi.fn<(classId: string) => PassiveSkill[]>();
const loadPassivesMock = vi.fn<() => Promise<void>>(() => Promise.resolve());
vi.mock('@/modules/config', () => ({
  configCache: {
    getPassivesByClassId: (classId: string) => getPassivesByClassIdMock(classId),
    loadPassives: () => loadPassivesMock(),
    loadAll: vi.fn(() => Promise.resolve()),
  },
}));

// ==================== 测试数据构造 helper ====================

function makePassive(o: Partial<PassiveSkill> & { effect?: Partial<PassiveEffect> } = {}): PassiveSkill {
  const { effect: effectOverride, ...rest } = o;
  return {
    id: 'p1',
    name: '被动1',
    description: '描述',
    icon: 'icon',
    classId: 'warrior' as never,
    trigger: 'on_combat_start',
    effect: {
      type: 'stat_modifier',
      target: 'self',
      stat: 'crit_damage_multiplier',
      value: 0.2,
      ...effectOverride,
    },
    ...rest,
  } as PassiveSkill;
}

function makeStateMock() {
  return {
    resourceSystems: ref<unknown[]>([]),
    bossInstances: new Map(),
  } as never;
}

function makeLogMock() {
  return {
    addCombatLog: vi.fn(),
  } as never;
}

/**
 * 构造 ICombatContext mock
 *
 * character 域的 name/classId/hp/maxHp 通过 getter 动态读取 characterMock，
 * 保证测试中修改 characterMock.hp/classId 后 ctx.character 能实时反映；
 * receiveHeal 指向 characterMock.receiveHeal 同一实例，便于断言调用。
 */
function makeMockCtx(overrides: Partial<ICombatContext> = {}): ICombatContext {
  return {
    character: {
      get name() { return characterMock.name; },
      get classId() { return characterMock.classId; },
      get hp() { return characterMock.hp; },
      get maxHp() { return characterMock.maxHp; },
      receiveHeal: characterMock.receiveHeal,
      attributes: {} as never,
      effectiveStats: {} as never,
      takeDamage: vi.fn(),
      gainExp: vi.fn(),
      gainGold: vi.fn(),
      handleDeath: vi.fn(),
      changeMp: vi.fn(),
    },
    skill: {
      castSkill: vi.fn(),
      getSkill: vi.fn(),
      tickCooldowns: vi.fn(),
      resetCooldowns: vi.fn(),
    },
    enemy: {
      getEnemyById: vi.fn(),
      deleteEnemy: vi.fn(),
      takeDamage: vi.fn(),
      createEnemy: vi.fn(),
      getAvailableSkills: vi.fn(),
      useSkill: vi.fn(),
      calculateDamage: vi.fn(),
      tickCooldowns: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: vi.fn() },
    inventory: { useItem: vi.fn(), getItemInfo: vi.fn(), addItem: vi.fn() },
    ...overrides,
  } as unknown as ICombatContext;
}

// ==================== 测试用例 ====================

describe('usePassiveSkills - 职业被动技能 Composable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    characterMock.hp = 100;
    characterMock.maxHp = 100;
    characterMock.classId = 'warrior' as never;
    getPassivesByClassIdMock.mockReturnValue([]);
  });

  // -------------------- loadPassives --------------------

  describe('loadPassives：加载当前职业被动', () => {
    it('调用 getPassivesByClassId 传入 characterStore.classId', async () => {
      const passives = [makePassive({ id: 'p1' })];
      getPassivesByClassIdMock.mockReturnValue(passives);

      const passive = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await passive.loadPassives();

      expect(getPassivesByClassIdMock).toHaveBeenCalledWith('warrior');
      expect(passive.getPassives()).toEqual(passives);
    });

    it('未调用 loadPassives 时 getPassives 返回空数组', async () => {
      const passive = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      expect(passive.getPassives()).toEqual([]);
    });

    it('不同职业加载不同被动', async () => {
      const warriorPassives = [makePassive({ id: 'w1', classId: 'warrior' as never })];
      const magePassives = [makePassive({ id: 'm1', classId: 'mage' as never })];
      getPassivesByClassIdMock.mockReturnValueOnce(warriorPassives).mockReturnValueOnce(magePassives);

      const passive = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      characterMock.classId = 'warrior' as never;
      await passive.loadPassives();
      expect(passive.getPassives()).toEqual(warriorPassives);

      characterMock.classId = 'mage' as never;
      await passive.loadPassives();
      expect(passive.getPassives()).toEqual(magePassives);
    });

    // P15-414 修复：加载失败不得沿用上一场/上一职业的残留被动
    it('loadPassives 失败时清空被动列表并上报，不向上抛出', async () => {
      // Arrange：先正常加载一场被动
      getPassivesByClassIdMock.mockReturnValue([makePassive({ id: 'stale' })]);
      const passive = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await passive.loadPassives();
      expect(passive.getPassives()).toHaveLength(1);

      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      loadPassivesMock.mockRejectedValueOnce(new Error('被动配置加载失败'));

      // Act & Assert：异常被吞掉（调用方仅记日志即可继续开局），但被动被清空
      await expect(passive.loadPassives()).resolves.toBeUndefined();
      expect(passive.getPassives()).toEqual([]);
      expect(passive.getDamageReduction()).toBe(0);
      expect(passive.getStatModifiers()).toEqual([]);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(String(reportSpy.mock.calls[0][0])).toContain('被动配置加载失败');
      reportSpy.mockRestore();
    });
  });

  // -------------------- 触发时机 --------------------

  describe('onCombatStart：战斗开始触发', () => {
    it('仅执行 trigger=on_combat_start 的被动', async () => {
      const combatPassive = makePassive({ id: 'cs', name: '战斗开始被动', trigger: 'on_combat_start' });
      const turnPassive = makePassive({ id: 'ts', name: '回合开始被动', trigger: 'on_turn_start' });
      getPassivesByClassIdMock.mockReturnValue([combatPassive, turnPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      passive.onCombatStart();

      // 仅 combatPassive 触发，记录 1 条 passive_trigger 日志
      const triggerLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_trigger');
      expect(triggerLogs).toHaveLength(1);
      expect(triggerLogs[0][0].message).toContain('战斗开始被动');
    });

    it('无对应 trigger 被动时不记录日志', async () => {
      getPassivesByClassIdMock.mockReturnValue([makePassive({ trigger: 'on_turn_start' })]);
      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();

      passive.onCombatStart();
      expect(log.addCombatLog).not.toHaveBeenCalled();
    });
  });

  describe('onTurnStart：回合开始触发', () => {
    it('执行 trigger=on_turn_start 的被动，并检查 on_low_hp', async () => {
      const turnPassive = makePassive({ id: 'ts', name: '回合被动', trigger: 'on_turn_start' });
      const lowHpPassive = makePassive({
        id: 'lhp',
        name: '低血被动',
        trigger: 'on_low_hp',
        effect: { type: 'heal', target: 'self', value: 0.1 },
      });
      getPassivesByClassIdMock.mockReturnValue([turnPassive, lowHpPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();

      // hp=100/100，不触发 lowHp
      characterMock.hp = 100;
      characterMock.maxHp = 100;
      log.addCombatLog.mockClear();
      passive.onTurnStart();

      // 仅 turnPassive 触发
      const triggerLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_trigger');
      expect(triggerLogs).toHaveLength(1);
      expect(triggerLogs[0][0].message).toContain('回合被动');
    });

    it('hp < 30% 时触发 on_low_hp 被动', async () => {
      const lowHpPassive = makePassive({
        id: 'lhp',
        name: '低血被动',
        trigger: 'on_low_hp',
        effect: { type: 'heal', target: 'self', value: 0.1 },
      });
      getPassivesByClassIdMock.mockReturnValue([lowHpPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();

      characterMock.hp = 20;
      characterMock.maxHp = 100;
      log.addCombatLog.mockClear();
      passive.onTurnStart();

      // lowHpPassive 触发：1 条 passive_trigger + 1 条 combat_heal（治疗 10 点）
      const triggerLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_trigger');
      expect(triggerLogs).toHaveLength(1);
      expect(triggerLogs[0][0].message).toContain('低血被动');
    });
  });

  describe('onAttack：玩家攻击命中触发', () => {
    it('执行 trigger=on_attack 的被动，传入 damage 用于吸血计算', async () => {
      const attackPassive = makePassive({
        id: 'ap',
        name: '吸血',
        trigger: 'on_attack',
        effect: { type: 'heal', target: 'self', value: 0.2 }, // 20% 吸血
      });
      getPassivesByClassIdMock.mockReturnValue([attackPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      passive.onAttack(50);

      // 吸血量 = floor(50 × 0.2) = 10
      expect(characterMock.receiveHeal).toHaveBeenCalledWith(10);
      const healLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'combat_heal');
      expect(healLogs).toHaveLength(1);
      expect(healLogs[0][0].heal).toBe(10);
    });

    it('damage=0 时进入 else 分支按 maxHp 百分比治疗（源码当前行为，非 bug 修复范围）', async () => {
      const attackPassive = makePassive({
        id: 'ap',
        trigger: 'on_attack',
        effect: { type: 'heal', target: 'self', value: 0.2 },
      });
      getPassivesByClassIdMock.mockReturnValue([attackPassive]);

      const passive = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await passive.loadPassives();

      characterMock.maxHp = 100;
      passive.onAttack(0);
      // 源码 applyHeal：context.damage=0 时走 else 分支，按 maxHp × value 治疗
      // floor(100 × 0.2) = 20
      expect(characterMock.receiveHeal).toHaveBeenCalledWith(20);
    });
  });

  describe('onDamaged：玩家受伤触发', () => {
    it('执行 trigger=on_damaged 的被动，并检查 on_low_hp', async () => {
      const damagedPassive = makePassive({
        id: 'dp',
        name: '受伤被动',
        trigger: 'on_damaged',
        effect: { type: 'damage_reduction', target: 'self', value: 0.2 },
      });
      getPassivesByClassIdMock.mockReturnValue([damagedPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      characterMock.hp = 100;
      characterMock.maxHp = 100;
      passive.onDamaged(30);

      // 仅 damagedPassive 触发（hp=70/100 仍 ≥ 30%，lowHp 不触发）
      const triggerLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_trigger');
      expect(triggerLogs).toHaveLength(1);
      expect(triggerLogs[0][0].message).toContain('受伤被动');
    });

    it('受伤后 hp < 30% 时额外触发 on_low_hp', async () => {
      const damagedPassive = makePassive({
        id: 'dp',
        name: '受伤被动',
        trigger: 'on_damaged',
        effect: { type: 'damage_reduction', target: 'self', value: 0.2 },
      });
      const lowHpPassive = makePassive({
        id: 'lhp',
        name: '低血被动',
        trigger: 'on_low_hp',
        effect: { type: 'heal', target: 'self', value: 0.1 },
      });
      getPassivesByClassIdMock.mockReturnValue([damagedPassive, lowHpPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      characterMock.hp = 20;
      characterMock.maxHp = 100;
      passive.onDamaged(10);

      // damagedPassive + lowHpPassive 均触发
      const triggerLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_trigger');
      expect(triggerLogs).toHaveLength(2);
    });
  });

  describe('onKill：击杀敌人触发', () => {
    it('执行 trigger=on_kill 的被动', async () => {
      const killPassive = makePassive({ id: 'kp', name: '击杀被动', trigger: 'on_kill' });
      getPassivesByClassIdMock.mockReturnValue([killPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      passive.onKill();

      const triggerLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_trigger');
      expect(triggerLogs).toHaveLength(1);
      expect(triggerLogs[0][0].message).toContain('击杀被动');
    });
  });

  // -------------------- applyHeal --------------------

  describe('applyHeal：治疗效果', () => {
    it('on_attack 触发：按 damage × value 吸血（向下取整）', async () => {
      const passive = makePassive({
        trigger: 'on_attack',
        effect: { type: 'heal', target: 'self', value: 0.15 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onAttack(33);
      // floor(33 × 0.15) = floor(4.95) = 4
      expect(characterMock.receiveHeal).toHaveBeenCalledWith(4);
    });

    it('on_turn_start 触发：按 maxHp × value 百分比治疗', async () => {
      const passive = makePassive({
        trigger: 'on_turn_start',
        effect: { type: 'heal', target: 'self', value: 0.05 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 50;
      characterMock.maxHp = 200;
      p.onTurnStart();
      // floor(200 × 0.05) = 10
      expect(characterMock.receiveHeal).toHaveBeenCalledWith(10);
    });

    it('value=0 时不治疗', async () => {
      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'heal', target: 'self', value: 0 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      expect(characterMock.receiveHeal).not.toHaveBeenCalled();
    });
  });

  // -------------------- applyResourceGen --------------------

  describe('applyResourceGen：资源生成', () => {
    it('匹配资源类型时调用 grant', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 30 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      // P20-004~007 授予契约收口后口径变更：被动授予属「外部授予」语义，
      // 走 grant(amount) 而非 generate(amount,'passive')（后者被副资源 source 白名单吞掉）
      expect(grant).toHaveBeenCalledWith(30);
    });

    it('resourceType 缺失时不调用 grant', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'resource_gen', target: 'self', stat: undefined, value: 30 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      expect(grant).not.toHaveBeenCalled();
    });

    it('amount <= 0 时不调用 grant', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 0 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      expect(grant).not.toHaveBeenCalled();
    });

    it('无匹配资源类型系统时不调用 grant，并按来源去重上报（P20-004~007）', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'mana', grant } as never];
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 30 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      expect(grant).not.toHaveBeenCalled();
      // 无落点属配置契约缺陷，需可观测（上限钳制导致的 grant 返回 0 不在此列，见 helper 口径）
      expect(reportSpy).toHaveBeenCalledTimes(1);
      const context = reportSpy.mock.calls[0][2] as { grantOrigin: string; resourceType: string };
      expect(context.grantOrigin).toBe('被动');
      expect(context.resourceType).toBe('rage');
    });
  });

  // -------------------- probability（概率触发） --------------------

  describe('probability：概率触发', () => {
    it('probability 未设置时必定触发', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 30 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      expect(grant).toHaveBeenCalledWith(30);
    });

    it('probability=0.3 且 rng.next() < 0.3 时触发', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_damaged',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 5, probability: 0.3 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx(), undefined, createRngFromFn(() => 0.2));
      await p.loadPassives();

      p.onDamaged(10);
      expect(grant).toHaveBeenCalledWith(5);
    });

    it('probability=0.3 且 rng.next() >= 0.3 时不触发', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_damaged',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 5, probability: 0.3 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx(), undefined, createRngFromFn(() => 0.5));
      await p.loadPassives();

      p.onDamaged(10);
      expect(grant).not.toHaveBeenCalled();
    });

    it('probability=0 时永不触发', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_damaged',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 5, probability: 0 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx(), undefined, createRngFromFn(() => 0));
      await p.loadPassives();

      p.onDamaged(10);
      expect(grant).not.toHaveBeenCalled();
    });

    it('probability=1 时必定触发（跳过随机检查）', async () => {
      const grant = vi.fn();
      const state = makeStateMock();
      state.resourceSystems.value = [{ type: 'rage', grant } as never];

      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'resource_gen', target: 'self', stat: 'rage', value: 30, probability: 1 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(state, makeLogMock(), makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();
      expect(grant).toHaveBeenCalledWith(30);
    });
  });

  // -------------------- getDamageReduction --------------------

  describe('applyBuff：附加效果（仅记录日志）', () => {
    it('buff 效果触发时记录 passive_effect 日志', async () => {
      const buffPassive = makePassive({
        id: 'bp',
        name: '附加效果被动',
        trigger: 'on_combat_start',
        effect: { type: 'buff', target: 'self', stat: 'corruption_dot', value: 0.3 },
      });
      getPassivesByClassIdMock.mockReturnValue([buffPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      passive.onCombatStart();

      const effectLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_effect');
      expect(effectLogs).toHaveLength(1);
      expect(effectLogs[0][0].message).toContain('附加效果');
      // 「战斗日志有英文变量」修复：词条 key 必须显示登记的中文名，不回显英文原文
      expect(effectLogs[0][0].message).toContain('腐蚀');
      expect(effectLogs[0][0].message).not.toContain('corruption_dot');
    });

    it('buff 效果 stat 缺失时日志显示未知', async () => {
      const buffPassive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'buff', target: 'self', stat: undefined, value: 0.3 },
      });
      getPassivesByClassIdMock.mockReturnValue([buffPassive]);

      const log = makeLogMock();
      const passive = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await passive.loadPassives();
      log.addCombatLog.mockClear();

      passive.onCombatStart();

      const effectLogs = log.addCombatLog.mock.calls.filter(c => c[0].eventType === 'passive_effect');
      expect(effectLogs).toHaveLength(1);
      expect(effectLogs[0][0].message).toContain('未知');
    });
  });

  describe('getDamageReduction：减伤比例（取最大值）', () => {
    it('无 damage_reduction 被动时返回 0', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({ effect: { type: 'stat_modifier', target: 'self', value: 0.2 } }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      expect(p.getDamageReduction()).toBe(0);
    });

    it('单个 damage_reduction 被动返回其 value', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({ effect: { type: 'damage_reduction', target: 'self', value: 0.2 } }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      expect(p.getDamageReduction()).toBe(0.2);
    });

    it('多个 damage_reduction 被动取最大值（不叠加）', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({ id: 'd1', effect: { type: 'damage_reduction', target: 'self', value: 0.15 } }),
        makePassive({ id: 'd2', effect: { type: 'damage_reduction', target: 'self', value: 0.3 } }),
        makePassive({ id: 'd3', effect: { type: 'damage_reduction', target: 'self', value: 0.1 } }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      expect(p.getDamageReduction()).toBe(0.3);
    });

    it('condition 不满足时跳过该被动', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp < 0.3' },
        }),
        makePassive({
          id: 'd2',
          effect: { type: 'damage_reduction', target: 'self', value: 0.1 },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // hp=100/100，d1 的 condition 不满足，仅 d2 生效
      characterMock.hp = 100;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.1);

      // hp=20/100，d1 的 condition 满足，取 max(0.3, 0.1) = 0.3
      characterMock.hp = 20;
      expect(p.getDamageReduction()).toBe(0.3);
    });
  });

  // -------------------- getStatModifiers --------------------

  describe('getStatModifiers：属性修正列表', () => {
    it('无 stat_modifier 被动时返回空数组', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({ effect: { type: 'damage_reduction', target: 'self', value: 0.2 } }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      expect(p.getStatModifiers()).toEqual([]);
    });

    it('返回所有满足条件的 stat_modifier 被动', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({ id: 's1', effect: { type: 'stat_modifier', target: 'self', stat: 'crit_damage_multiplier', value: 0.5 } }),
        makePassive({ id: 's2', effect: { type: 'stat_modifier', target: 'self', stat: 'crit_chance', value: 0.1 } }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      const mods = p.getStatModifiers();
      expect(mods).toHaveLength(2);
      expect(mods).toContainEqual({ stat: 'crit_damage_multiplier', value: 0.5 });
      expect(mods).toContainEqual({ stat: 'crit_chance', value: 0.1 });
    });

    it('condition 不满足时跳过该被动', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'crit_damage_multiplier', value: 0.5, condition: 'hp < 0.3' },
        }),
        makePassive({
          id: 's2',
          effect: { type: 'stat_modifier', target: 'self', stat: 'crit_chance', value: 0.1 },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 100;
      characterMock.maxHp = 100;
      const modsHigh = p.getStatModifiers();
      expect(modsHigh).toHaveLength(1);
      expect(modsHigh[0].stat).toBe('crit_chance');

      characterMock.hp = 20;
      const modsLow = p.getStatModifiers();
      expect(modsLow).toHaveLength(2);
    });

    it('stat 缺失的被动不加入结果', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: undefined, value: 0.5 },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      expect(p.getStatModifiers()).toEqual([]);
    });

    it('target_hp 条件：传 targetId 且目标低血时满足', async () => {
      const enemyMock = { id: 'e1', hp: 10, maxHp: 100, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: {
          getEnemyById: vi.fn(() => enemyMock),
          deleteEnemy: vi.fn(),
          takeDamage: vi.fn(),
          createEnemy: vi.fn(),
          getAvailableSkills: vi.fn(),
          useSkill: vi.fn(),
          calculateDamage: vi.fn(),
          tickCooldowns: vi.fn(),
        },
      });

      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();

      // 目标 hp=10/100=0.1 < 0.2，条件满足
      // P21-005：夹具沿用存档里的历史别名 `physical_attack`，断言列表下发的是**规范 key**
      // （即别名归一确实发生），约束力强于原先「原样回显」的断言
      const mods = p.getStatModifiers('e1');
      expect(mods).toHaveLength(1);
      expect(mods[0]).toEqual({ stat: 'physical_attack_multiplier', value: 0.15 });
    });

    it('target_hp 条件：目标高血时不满足', async () => {
      const enemyMock = { id: 'e1', hp: 50, maxHp: 100, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: {
          getEnemyById: vi.fn(() => enemyMock),
          deleteEnemy: vi.fn(),
          takeDamage: vi.fn(),
          createEnemy: vi.fn(),
          getAvailableSkills: vi.fn(),
          useSkill: vi.fn(),
          calculateDamage: vi.fn(),
          tickCooldowns: vi.fn(),
        },
      });

      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();

      // 目标 hp=50/100=0.5 >= 0.2，条件不满足
      const mods = p.getStatModifiers('e1');
      expect(mods).toEqual([]);
    });

    it('target_hp 条件：不传 targetId 时返回 false', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // 不传 targetId，target_hp 条件返回 false
      const mods = p.getStatModifiers();
      expect(mods).toEqual([]);
    });

    // P3-187：target_hp 完整边界测试
    it('target_hp 条件：目标 hp=0 时比值为 0，满足 < 0.2', async () => {
      const enemyMock = { id: 'e1', hp: 0, maxHp: 100, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: { getEnemyById: vi.fn(() => enemyMock) } as never,
      });
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();
      const mods = p.getStatModifiers('e1');
      expect(mods).toHaveLength(1);
    });

    it('target_hp 条件：目标满血时比值为 1.0，不满足 < 0.2', async () => {
      const enemyMock = { id: 'e1', hp: 100, maxHp: 100, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: { getEnemyById: vi.fn(() => enemyMock) } as never,
      });
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();
      const mods = p.getStatModifiers('e1');
      expect(mods).toEqual([]);
    });

    it('target_hp 条件：精确等于阈值 0.2 时 < 运算符不满足', async () => {
      const enemyMock = { id: 'e1', hp: 20, maxHp: 100, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: { getEnemyById: vi.fn(() => enemyMock) } as never,
      });
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();
      const mods = p.getStatModifiers('e1');
      expect(mods).toEqual([]);
    });

    it('target_hp 条件：精确等于阈值 0.2 时 <= 运算符满足', async () => {
      const enemyMock = { id: 'e1', hp: 20, maxHp: 100, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: { getEnemyById: vi.fn(() => enemyMock) } as never,
      });
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp <= 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();
      const mods = p.getStatModifiers('e1');
      expect(mods).toHaveLength(1);
    });

    it('target_hp 条件：目标 maxHp=0 时返回 false（除零防护）', async () => {
      const enemyMock = { id: 'e1', hp: 0, maxHp: 0, name: '敌人' };
      const ctx = makeMockCtx({
        enemy: { getEnemyById: vi.fn(() => enemyMock) } as never,
      });
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 's1',
          effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack', value: 0.15, condition: 'target_hp < 0.2' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), ctx);
      await p.loadPassives();
      const mods = p.getStatModifiers('e1');
      expect(mods).toEqual([]);
    });
  });

  // -------------------- evaluateCondition（通过 getDamageReduction 间接测试） --------------------

  describe('evaluateCondition：条件表达式运算符', () => {
    it('`<=` 运算符：hpRatio <= 阈值时满足', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp <= 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // hp=30/100=0.3，0.3 <= 0.3 为 true → 减伤 0.3
      characterMock.hp = 30;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);

      // hp=50/100=0.5，0.5 <= 0.3 为 false → 减伤 0
      characterMock.hp = 50;
      expect(p.getDamageReduction()).toBe(0);
    });

    it('`>` 运算符：hpRatio > 阈值时满足', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp > 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // hp=50/100=0.5，0.5 > 0.3 为 true → 减伤 0.3
      characterMock.hp = 50;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);

      // hp=20/100=0.2，0.2 > 0.3 为 false → 减伤 0
      characterMock.hp = 20;
      expect(p.getDamageReduction()).toBe(0);
    });

    it('`>=` 运算符：hpRatio >= 阈值时满足', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp >= 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // hp=30/100=0.3，0.3 >= 0.3 为 true → 减伤 0.3
      characterMock.hp = 30;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);

      // hp=20/100=0.2，0.2 >= 0.3 为 false → 减伤 0
      characterMock.hp = 20;
      expect(p.getDamageReduction()).toBe(0);
    });

    it('`==` 运算符：hpRatio == 阈值时满足', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp == 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // hp=30/100=0.3，0.3 == 0.3 为 true → 减伤 0.3
      characterMock.hp = 30;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);

      // hp=50/100=0.5，0.5 == 0.3 为 false → 减伤 0
      characterMock.hp = 50;
      expect(p.getDamageReduction()).toBe(0);
    });

    it('`!=` 运算符：hpRatio != 阈值时满足', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp != 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // hp=50/100=0.5，0.5 != 0.3 为 true → 减伤 0.3
      characterMock.hp = 50;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);

      // hp=30/100=0.3，0.3 != 0.3 为 false → 减伤 0
      characterMock.hp = 30;
      expect(p.getDamageReduction()).toBe(0);
    });

    it('未知运算符走 default 分支返回 true（条件恒满足）', async () => {
      // `<>` 匹配正则的 ([<>=!]+) 但不在 switch 已知 case 中
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp <> 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // default 返回 true，无论 hp 如何均满足
      characterMock.hp = 100;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);

      characterMock.hp = 20;
      expect(p.getDamageReduction()).toBe(0.3);
    });

    it('条件不匹配正则时返回 true（条件恒满足）', async () => {
      // 无运算符的纯文本条件，不匹配 /(\w+)\s*([<>=!]+)\s*([\d.]+)/
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'always' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 100;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);
    });

    it('非 hp 的 stat 名时 currentValue 保持 0', async () => {
      // stat='mp' 不匹配 'hp'，currentValue 保持 0
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'd1',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'mp < 0.3' },
        }),
      ]);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // currentValue=0, 0 < 0.3 为 true → 减伤 0.3
      characterMock.hp = 100;
      characterMock.maxHp = 100;
      expect(p.getDamageReduction()).toBe(0.3);
    });
  });

  // -------------------- 边界分支补充：healAmount=0 与 stat 缺失 --------------------

  describe('边界分支补充：applyHeal 与 applyStatModifier falsy 路径', () => {
    it('on_attack 吸血计算结果为 0 时不治疗', async () => {
      // 覆盖 usePassiveSkills.ts 第 193 行：if (healAmount > 0) falsy 分支
      // damage × value 向下取整为 0
      const passive = makePassive({
        trigger: 'on_attack',
        effect: { type: 'heal', target: 'self', value: 0.1 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // damage=5, value=0.1 → floor(0.5)=0，不治疗
      p.onAttack(5);
      expect(characterMock.receiveHeal).not.toHaveBeenCalled();
    });

    it('on_turn_start 百分比治疗计算结果为 0 时不治疗', async () => {
      // 覆盖 usePassiveSkills.ts 第 193 行：if (healAmount > 0) falsy 分支（else 路径）
      const passive = makePassive({
        trigger: 'on_turn_start',
        effect: { type: 'heal', target: 'self', value: 0.001 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 50;
      characterMock.maxHp = 50;
      // maxHp × value = 50 × 0.001 = 0.05 → floor=0，不治疗
      p.onTurnStart();
      expect(characterMock.receiveHeal).not.toHaveBeenCalled();
    });

    it('stat_modifier 被动 stat 缺失时不记录日志', async () => {
      // 覆盖 usePassiveSkills.ts 第 215 行：if (effect.stat) falsy 分支
      const passive = makePassive({
        trigger: 'on_combat_start',
        effect: { type: 'stat_modifier', target: 'self', stat: undefined, value: 0.2 },
      });
      getPassivesByClassIdMock.mockReturnValue([passive]);

      const log = makeLogMock();
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await p.loadPassives();

      p.onCombatStart();

      // stat 缺失，不记录 passive_effect 日志
      const statModCalls = vi.mocked(log.addCombatLog).mock.calls.filter(
        call => call[0] && typeof call[0] === 'object' && 'eventType' in call[0] && (call[0] as { eventType: string }).eventType === 'passive_effect' && typeof (call[0] as { message: string }).message === 'string' && (call[0] as { message: string }).message.startsWith('属性修正')
      );
      expect(statModCalls.length).toBe(0);
    });
  });

  // -------------------- P21-006：状态型被动日志降噪 --------------------

  describe('P21-006：低血状态型被动只在状态翻转时播报', () => {
    /** 低血型减伤被动（战士钢铁意志同款配置） */
    function ironWill(): PassiveSkill {
      return makePassive({
        id: 'warrior_iron_will',
        name: '钢铁意志',
        trigger: 'on_low_hp',
        effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp < 0.3' },
      });
    }

    /** 取全部日志文案 */
    function messagesOf(log: { addCombatLog: ReturnType<typeof vi.fn> }): string[] {
      return log.addCombatLog.mock.calls.map(c => String(c[0]?.message ?? ''));
    }

    it('低血期间反复触发只播一次，数值仍照常生效', async () => {
      getPassivesByClassIdMock.mockReturnValue([ironWill()]);
      const log = makeLogMock();
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 20; // 20/100 < 0.3
      p.onDamaged(5);        // 第一次进入低血 → 播报
      // 持久战：后续每次受击与每个玩家回合都会再检查一次（修复前每轮各产 2 条同文案日志）
      p.onDamaged(3);
      p.onDamaged(2);
      p.onTurnStart();
      p.onTurnStart();

      const msgs = messagesOf(log);
      expect(msgs.filter(m => m === '触发被动：钢铁意志')).toHaveLength(1);
      expect(msgs.filter(m => m === '减伤生效：受到伤害 -30%')).toHaveLength(1);
      // 降噪不等于降数值：减伤仍按条件实时可取
      expect(p.getDamageReduction()).toBe(0.3);
    });

    it('脱离低血补一条结束日志，再次掉进低血时重新播报', async () => {
      getPassivesByClassIdMock.mockReturnValue([ironWill()]);
      const log = makeLogMock();
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 20;
      p.onTurnStart();                       // 进入低血：播 1 次
      characterMock.hp = 80;
      p.onTurnStart();                       // 脱离低血：结束日志
      expect(messagesOf(log).filter(m => m.includes('脱离低血状态：钢铁意志'))).toHaveLength(1);

      characterMock.hp = 10;
      p.onTurnStart();                       // 再进低血：重新播报
      p.onTurnStart();
      expect(messagesOf(log).filter(m => m === '触发被动：钢铁意志')).toHaveLength(2);
    });

    it('低血型 stat_modifier 词条同样只播一次', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'hunter_survival_instinct',
          name: '生存本能',
          trigger: 'on_low_hp',
          effect: { type: 'stat_modifier', target: 'self', stat: 'dodge_chance', value: 0.15, condition: 'hp < 0.3' },
        }),
      ]);
      const log = makeLogMock();
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 20;
      p.onDamaged(4);
      p.onDamaged(4);
      p.onTurnStart();

      expect(messagesOf(log).filter(m => m === '触发被动：生存本能')).toHaveLength(1);
      expect(messagesOf(log).filter(m => m.startsWith('属性修正：'))).toHaveLength(1);
      // 词条本身照常下发给消费方
      expect(p.getStatModifiers()).toEqual([{ stat: 'dodge_chance', value: 0.15 }]);
    });

    it('瞬时型效果不受降噪影响：每次触发都结算并播报', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'death_knight_vampiric_blood',
          name: '吸血之血',
          trigger: 'on_low_hp',
          effect: { type: 'heal', target: 'self', value: 0.08, condition: 'hp < 0.3' },
        }),
        makePassive({
          id: 'mage_mana_surge',
          name: '法力涌动',
          trigger: 'on_turn_start',
          effect: { type: 'stat_modifier', target: 'self', stat: 'mana_regen_percent', value: 0.05 },
        }),
      ]);
      const log = makeLogMock();
      const manaGrant = { grantFlat: vi.fn(), grantPercent: vi.fn() };
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx(), manaGrant as never);
      await p.loadPassives();

      characterMock.hp = 20;
      p.onDamaged(5);
      p.onDamaged(5);
      p.onTurnStart();

      // 治疗型低血被动每次都真回血（本批只降噪日志，未改其结算口径），故日志也必须每次都播
      expect(characterMock.receiveHeal).toHaveBeenCalledTimes(3);
      expect(messagesOf(log).filter(m => m === '触发被动：吸血之血')).toHaveLength(3);
      // 回蓝词条每回合一次结算 + 一次播报
      expect(manaGrant.grantPercent).toHaveBeenCalledTimes(1);
      expect(messagesOf(log).filter(m => m === '触发被动：法力涌动')).toHaveLength(1);
    });

    it('条件不成立时不再谎报「触发被动 / 减伤生效」（数值侧本就被条件过滤）', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'warrior_iron_will',
          name: '钢铁意志',
          trigger: 'on_damaged',
          effect: { type: 'damage_reduction', target: 'self', value: 0.3, condition: 'hp < 0.3' },
        }),
      ]);
      const log = makeLogMock();
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 90; // 条件不成立
      p.onDamaged(5);

      expect(messagesOf(log)).toEqual([]);
      expect(p.getDamageReduction()).toBe(0);
    });

    it('换场重新 loadPassives 后播报状态重置', async () => {
      getPassivesByClassIdMock.mockReturnValue([ironWill()]);
      const log = makeLogMock();
      const p = usePassiveSkills(makeStateMock(), log, makeMockCtx());
      await p.loadPassives();

      characterMock.hp = 20;
      p.onTurnStart();
      await p.loadPassives(); // 新一场战斗
      p.onTurnStart();

      expect(messagesOf(log).filter(m => m === '触发被动：钢铁意志')).toHaveLength(2);
    });
  });

  // -------------------- P21-005：词条通道接线 --------------------

  describe('P21-005：mana_regen_percent 词条触发即入账', () => {
    it('on_turn_start 经法力授予通道按最大法力百分比回蓝（法师法力涌动 / 牧师神圣冥想）', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          id: 'mage_mana_surge',
          trigger: 'on_turn_start',
          effect: { type: 'stat_modifier', target: 'self', stat: 'mana_regen_percent', value: 0.05 },
        }),
      ]);
      const manaGrant = { grantFlat: vi.fn(), grantPercent: vi.fn() };

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx(), manaGrant as never);
      await p.loadPassives();
      p.onTurnStart();

      // 修复前：stat_modifier 分支只写日志，5% 回蓝从未入账
      expect(manaGrant.grantPercent).toHaveBeenCalledTimes(1);
      expect(manaGrant.grantPercent).toHaveBeenCalledWith(0.05);
      expect(manaGrant.grantFlat).not.toHaveBeenCalled();
    });

    it('未注入法力授予通道时经 errorReporter 上报，不静默丢弃', async () => {
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          trigger: 'on_turn_start',
          effect: { type: 'stat_modifier', target: 'self', stat: 'mana_regen_percent', value: 0.05 },
        }),
      ]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();
      p.onTurnStart();

      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(String(reportSpy.mock.calls[0][0])).toContain('mana_regen_percent');
      reportSpy.mockRestore();
    });

    it('非法回蓝比例（0 / 负数 / NaN）不入账也不上报', async () => {
      const manaGrant = { grantFlat: vi.fn(), grantPercent: vi.fn() };
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      getPassivesByClassIdMock.mockReturnValue([
        makePassive({
          trigger: 'on_turn_start',
          effect: { type: 'stat_modifier', target: 'self', stat: 'mana_regen_percent', value: 0 },
        }),
      ]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx(), manaGrant as never);
      await p.loadPassives();
      p.onTurnStart();

      expect(manaGrant.grantPercent).not.toHaveBeenCalled();
      expect(reportSpy).not.toHaveBeenCalled();
      reportSpy.mockRestore();
    });
  });

  describe('P21-005：getStatModifiers 按登记表过滤并归一 key', () => {
    it('已登记词条以规范 key 下发，历史别名归一，未登记 / 瞬时型词条不进列表', async () => {
      getPassivesByClassIdMock.mockReturnValue([
        // 存档里的旧写法 → 应归一为规范 key 后下发（否则老存档词条依旧无效）
        makePassive({ id: 'legacy', effect: { type: 'stat_modifier', target: 'self', stat: 'physical_defense', value: 0.1 } }),
        makePassive({ id: 'dodge', effect: { type: 'stat_modifier', target: 'self', stat: 'dodge_chance', value: 0.1 } }),
        makePassive({ id: 'heal', effect: { type: 'stat_modifier', target: 'self', stat: 'heal_bonus_multiplier', value: 0.15 } }),
        // 瞬时型：触发时已结算，不应出现在修正列表里
        makePassive({ id: 'regen', effect: { type: 'stat_modifier', target: 'self', stat: 'mana_regen_percent', value: 0.05 } }),
        // 未登记 key：无消费方，不进列表（由 DEV 校验点名，而非静默混入）
        makePassive({ id: 'dead', effect: { type: 'stat_modifier', target: 'self', stat: 'max_mana_multiplier', value: 0.1 } }),
      ]);

      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      expect(p.getStatModifiers()).toEqual([
        { stat: 'physical_defense_multiplier', value: 0.1 },
        { stat: 'dodge_chance', value: 0.1 },
        { stat: 'heal_bonus_multiplier', value: 0.15 },
      ]);
    });
  });

  // -------------------- P21-012：战斗内外共用构造函数 --------------------

  describe('P21-012：getStatModifiers 与战斗外面板侧共用 passiveStatModifiers', () => {
    /** 面板侧调用（无目标、血量取 characterMock，与面板 computed 逐字同式） */
    const panelSide = (list: PassiveSkill[]) => passiveStatModifiers(
      list,
      condition => evaluatePassiveCondition(condition, {
        hpRatio: characterMock.hp / characterMock.maxHp,
        mpRatio: 1,
      }),
    );

    it('同一份被动、同一血量下，两侧列表逐条相等（含满血与低血两档）', async () => {
      const list = [
        makePassive({ id: 'crit', effect: { type: 'stat_modifier', target: 'self', stat: 'crit_chance', value: 0.08 } }),
        makePassive({ id: 'dodge', effect: { type: 'stat_modifier', target: 'self', stat: 'dodge_chance', value: 0.15, condition: 'hp < 0.3' } }),
        makePassive({ id: 'exec', effect: { type: 'stat_modifier', target: 'self', stat: 'physical_attack_multiplier', value: 0.15, condition: 'target_hp < 0.2' } }),
      ];
      getPassivesByClassIdMock.mockReturnValue(list);
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      await p.loadPassives();

      // 满血且无目标：低血与斩杀两档都不进列表，两侧同为只剩常驻暴击
      expect(p.getStatModifiers()).toEqual([{ stat: 'crit_chance', value: 0.08 }]);
      expect(p.getStatModifiers()).toEqual(panelSide(list));

      // 低血：低血闪避词条进两侧（斩杀档仍不进——战斗外没有目标）
      characterMock.hp = 20;
      expect(p.getStatModifiers()).toEqual(panelSide(list));
      expect(p.getStatModifiers()).toEqual([
        { stat: 'crit_chance', value: 0.08 },
        { stat: 'dodge_chance', value: 0.15 },
      ]);
    });
  });

  // -------------------- 返回值结构 --------------------

  describe('返回值结构', () => {
    it('返回包含 9 个方法的对象', () => {
      const p = usePassiveSkills(makeStateMock(), makeLogMock(), makeMockCtx());
      expect(typeof p.loadPassives).toBe('function');
      expect(typeof p.onCombatStart).toBe('function');
      expect(typeof p.onTurnStart).toBe('function');
      expect(typeof p.onAttack).toBe('function');
      expect(typeof p.onDamaged).toBe('function');
      expect(typeof p.onKill).toBe('function');
      expect(typeof p.getPassives).toBe('function');
      expect(typeof p.getDamageReduction).toBe('function');
      expect(typeof p.getStatModifiers).toBe('function');
    });
  });
});
