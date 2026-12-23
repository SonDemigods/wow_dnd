/**
 * 客侧宠物行动执行层（combat/useRemotePetAction）单元测试（N6 余项）
 *
 * 锁五条引擎侧核心行为：
 * 1. 轮到宠物：播报回合 → `selectPetAction` 决策 → 伤害走 `enemyAttackWithSkill`
 *    原语（倍率烘焙进基数、AOE 由原语内部分摊不再双乘）→ 冷却登记 → 恰好推进一格；
 * 2. 非伤害技能不碰攻击原语，只播报并落效果容器（self → `enemyEffects[宠物id]`）；
 * 3. 轮头 tick：技能冷却 -1、持续耗尽离场（不给重召冷却）、阵亡离场（给冷却）、
 *    幽灵记录清理、重召冷却统一推进；
 * 4. 离场一律走「不推进」的顺位摘除（`removeUnitFromOrderOnly`），唯独「轮到它时
 *    它已死」用 `advance` 收掉该顺位；
 * 5. 胜负判定吃 `outcomeEnemies`（宠物不参与全敌死亡），成立即收场不再推进。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useRemotePetAction } from '@/modules/combat/composables/useRemotePetAction';
import { PET_SUMMON_CONFIG } from '@/modules/combat/pets';
import { resolveCombatOutcome, rollCritical, rollDodge } from '@/modules/combat/service';
import type { CombatRemotePetUnit } from '@/modules/combat/types';
import type { PetInstance, PetSkill } from '@/modules/combat/pets';
import type { EnemyInstance } from '@/modules/enemy';
import type { ICombatContext } from '@/modules/combat/combatContext';

vi.mock('@/modules/combat/service', () => ({
  resolveCombatOutcome: vi.fn(() => null),
  // N6 收尾：友方宠执行体用闪避 / 暴击判定，夹具给可控返回值
  rollDodge: vi.fn(() => false),
  rollCritical: vi.fn(() => false)
}));

const PET_ID = 'net-pet:p2';
const AVATAR_ID = 'net-avatar:p2';
const PEER = 'p2';

function makeSkill(over: Partial<PetSkill> = {}): PetSkill {
  return {
    id: 'bite',
    name: '啃咬',
    damageMultiplier: 1.8,
    cooldown: 3,
    priority: 5,
    ...over
  } as PetSkill;
}

function makePet(skills: PetSkill[]): PetInstance {
  return {
    instanceId: 'pet-imp-1',
    petId: 'imp',
    name: '小鬼',
    level: 14,
    hp: 66,
    maxHp: 66,
    damage: 20,
    defense: 5,
    speed: 9,
    stats: { str: 10, dex: 12, con: 10, int: 8, wis: 8, cha: 6 },
    skills,
    aiBehavior: 'aggressive',
    durationRemaining: 0,
    skillCooldowns: {},
    owner: 'warlock',
    effects: { effects: [] }
  } as PetInstance;
}

function makePetEnemy(over: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: PET_ID,
    dataId: '',
    name: '小鬼·对手·阿呆',
    icon: 'game-icons:imp',
    maxHp: 66,
    hp: 66,
    damage: [20, 20],
    xp: 0,
    gold: 0,
    dangerLevel: '普通',
    isBoss: false,
    level: 14,
    stats: { str: 10, dex: 12, con: 10, int: 8, wis: 8, cha: 6 },
    physicalAttack: 20,
    physicalDefense: 5,
    magicAttack: 20,
    magicDefense: 5,
    critChance: 10,
    dodgeChance: 0,
    attackType: 'magical',
    skillPool: [],
    expReward: 0,
    goldReward: 0,
    drops: [],
    origin: 'native',
    ...over
  } as EnemyInstance;
}

interface Harness {
  state: any;
  log: any;
  ctx: any;
  enemy: any;
  boss: any;
  endCombat: any;
  advance: any;
  removeDeadUnit: any;
  removeUnitFromOrderOnly: any;
  runner: ReturnType<typeof useRemotePetAction>;
  messages: () => string[];
}

function makeHarness(opts: {
  skills?: PetSkill[];
  petEnemy?: EnemyInstance;
  outcome?: string | null;
  cooldowns?: Record<string, number>;
  /** N6 收尾：协作友方宠（主人是玩家侧队友，进攻方向反转） */
  friendly?: boolean;
  /** 友方宠的敌方目标集合（仅 `friendly` 用） */
  foes?: EnemyInstance[];
} = {}): Harness {
  const skills = opts.skills ?? [makeSkill()];
  const petEnemy = opts.petEnemy ?? makePetEnemy();
  const avatar = makePetEnemy({ id: AVATAR_ID, name: '对手·阿呆' });
  /** 协作队友单位（友方宠的主人；`owner` 类附带效果的落点） */
  const partyUnit = {
    id: 'party:p2',
    name: '阿呆',
    hp: 120,
    maxHp: 120,
    physicalAttack: 40,
    physicalDefense: 12,
    magicAttack: 10,
    magicDefense: 10,
    speed: 11,
    alive: true
  };
  /** 友方宠的可打目标：防御归零，让管线成为恒等通道，数值断言只反映宠物侧公式 */
  const foes = opts.foes ?? [makePetEnemy({ id: 'e1', name: '骷髅', hp: 200, maxHp: 200, critChance: 0, physicalDefense: 0, magicDefense: 0 })];
  const unit: CombatRemotePetUnit = {
    enemyId: PET_ID,
    peerId: PEER,
    avatarEnemyId: opts.friendly ? partyUnit.id : AVATAR_ID,
    petId: 'imp',
    owner: 'warlock',
    instance: makePet(skills),
    attackBonus: 10,
    damageType: 'magical',
    petDamageMultiplier: 0.25,
    ...(opts.friendly ? { side: 'friendly' as const, ownerName: '阿呆' } : {})
  };
  const state = {
    state: ref('fighting'),
    remotePetUnits: ref([unit]),
    // 胜负判定集合：本套件按真实 store 口径给引用（宠物已剔除）
    outcomeEnemies: ref(opts.friendly ? foes : [avatar]),
    // N6 收尾：友方宠执行体的目标集合与当前目标（单体技能打房主锁定的目标）
    attackableEnemies: ref(opts.friendly ? foes : [avatar]),
    enemies: ref(opts.friendly ? foes : [avatar, petEnemy]),
    currentTarget: ref(opts.friendly ? (foes[0] ?? null) : avatar),
    findPartyUnit: vi.fn((id: string) => (id === partyUnit.id ? partyUnit : undefined)),
    getPositionDamageMultiplier: vi.fn(() => 1),
    playerEffects: ref({ effects: [] }),
    enemyEffects: ref<Record<string, any>>({}),
    // 效果注册表用中性替身：无注册类型（`get` → undefined，附带效果只验容器落位），
    // 管线三项聚合按「无修正」返回（友方宠路径跑真实管线，数值才可比）
    effectRegistry: {
      get: vi.fn(() => undefined),
      reduceMultiplier: vi.fn(() => 1),
      reduceSum: vi.fn(() => 0)
    },
    findRemotePetUnit: vi.fn((id: string) => (id === PET_ID ? unit : undefined)),
    findRemotePetUnitByPeer: vi.fn((peerId: string) => (peerId === PEER ? unit : undefined)),
    removeRemotePetUnit: vi.fn((id: string) => {
      if (id !== PET_ID) return undefined;
      state.remotePetUnits.value = [];
      return unit;
    }),
    setRemotePetResummonCooldown: vi.fn(),
    tickRemotePetResummonCooldowns: vi.fn()
  };
  const log = {
    addCombatLog: vi.fn((_entry: { message: string }) => undefined),
    // 与真实 `useCombatLog.createEnemyEffectContext` 同形状：友方宠路径跑真实管线，
    // 需要 `baseStats` 参与防御减免（对战路径由攻击原语内部自理，不吃这里）
    createEnemyEffectContext: vi.fn((enemy: EnemyInstance) => ({
      ownerId: enemy.id,
      ownerType: 'enemy',
      baseStats: {
        physicalAttack: enemy.physicalAttack ?? 0,
        physicalDefense: enemy.physicalDefense ?? 0,
        magicAttack: enemy.magicAttack ?? 0,
        magicDefense: enemy.magicDefense ?? 0,
        speed: enemy.stats?.dex ?? 0
      },
      currentHp: enemy.hp,
      maxHp: enemy.maxHp
    })),
    createPlayerEffectContext: vi.fn(() => ({}))
  };
  const ctx = {
    character: { hp: 200, name: '房主' },
    enemy: {
      getEnemyById: vi.fn((id: string) => (
        id === petEnemy.id ? petEnemy
          : id === AVATAR_ID ? avatar
            : foes.find(foe => foe.id === id)
      )),
      deleteEnemy: vi.fn(),
      // 友方宠路径承伤 / 击杀都走这里（返回「是否致死」）
      takeDamage: vi.fn(() => false)
    }
  };
  const enemy = {
    enemyAttackWithSkill: vi.fn(() => ({ success: true, type: 'skill', message: '命中', damage: 60 }))
  };
  const boss = {
    // 夹具默认无 Boss 机制：防御不减伤、反击不触发（Boss 分支在 store 层用例覆盖）
    applyBossDefenseMechanics: vi.fn((_target: EnemyInstance, damage: number) => ({ damage })),
    applyBossCounterMechanics: vi.fn(),
    checkBossRevive: vi.fn()
  };
  const endCombat = vi.fn();
  const advance = vi.fn();
  const removeDeadUnit = vi.fn();
  const removeUnitFromOrderOnly = vi.fn();
  vi.mocked(resolveCombatOutcome).mockReturnValue(opts.outcome as never);
  const runner = useRemotePetAction(
    state,
    log,
    ctx as unknown as ICombatContext,
    enemy,
    boss,
    endCombat,
    advance,
    removeDeadUnit,
    removeUnitFromOrderOnly
  );
  return {
    state,
    log,
    ctx,
    enemy,
    boss,
    endCombat,
    advance,
    removeDeadUnit,
    removeUnitFromOrderOnly,
    runner,
    messages: () => log.addCombatLog.mock.calls.map(call => call[0].message as string)
  };
}

beforeEach(() => {
  vi.mocked(resolveCombatOutcome).mockClear();
  vi.mocked(resolveCombatOutcome).mockReturnValue(null);
  // 友方宠路径的闪避 / 暴击默认全不成立（闪避用例按需改写）
  vi.mocked(rollDodge).mockReset();
  vi.mocked(rollDodge).mockReturnValue(false);
  vi.mocked(rollCritical).mockReset();
  vi.mocked(rollCritical).mockReturnValue(false);
});

describe('useRemotePetAction.runUnitTurn：行动执行', () => {
  it('伤害技能：回合播报 → 原语结算（倍率烘焙基数、type 按职业口径）→ 冷却登记 → 恰好推进一格', () => {
    const h = makeHarness();

    h.runner.runUnitTurn(PET_ID);

    // 播报回合（与房主宠物同文案风格，行动者高亮由客侧按 actorId 归类）
    expect(h.messages()[0]).toBe('小鬼·对手·阿呆 的回合');
    // (20 伤害 + 10 继承) × 1.8 = 54 → ×(1+0.25)=67.5 → round 68；
    // AOE 分摊不在这里乘（原语对 all_enemies 内部分摊），单体原样传入
    expect(h.enemy.enemyAttackWithSkill).toHaveBeenCalledWith(
      68,
      { id: 'bite', name: '啃咬', type: 'magic_damage', targetType: 'single' },
      expect.objectContaining({ id: PET_ID })
    );
    // 冷却登记（下轮 tick 前不能再被 selectPetAction 选中）
    const unit = h.state.remotePetUnits.value[0];
    expect(unit.instance.skillCooldowns.bite).toBe(3);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.endCombat).not.toHaveBeenCalled();
  });

  it('AOE 伤害技能：descriptor 走 all_enemies，由原语内部做玩家侧 0.8 分摊（不再双乘）', () => {
    const h = makeHarness({ skills: [makeSkill({ id: 'blast', damageMultiplier: 1.2, aoe: true })] });

    h.runner.runUnitTurn(PET_ID);

    // (20+10)×1.2=36 → ×1.25=45；若本层再乘 0.8 会得到 36 —— 双衰减正是本用例要挡住的
    expect(h.enemy.enemyAttackWithSkill).toHaveBeenCalledWith(
      45,
      expect.objectContaining({ id: 'blast', targetType: 'all_enemies' }),
      expect.anything()
    );
  });

  it('非伤害技能：不碰攻击原语，只播报并把 self 效果落到宠物自己的敌人容器', () => {
    const h = makeHarness({
      skills: [
        makeSkill({
          id: 'buff_self',
          damageMultiplier: 0,
          cooldown: 2,
          effects: [{ type: 'speed_up', target: 'self', turns: 2, value: 5 } as never]
        })
      ]
    });

    h.runner.runUnitTurn(PET_ID);

    expect(h.enemy.enemyAttackWithSkill).not.toHaveBeenCalled();
    expect(h.messages()).toContain('小鬼·对手·阿呆 使用了 啃咬');
    // self 效果的容器 = enemyEffects[宠物敌人id]（tick / 减速 / 攻 buff 全走敌人通道）
    expect(h.state.enemyEffects.value[PET_ID]).toBeDefined();
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('攻击原语失败：不结算附带效果也不报错，仍正常收掉回合', () => {
    const h = makeHarness();
    h.enemy.enemyAttackWithSkill.mockReturnValueOnce({ success: false, message: '没有可攻击的目标' });

    h.runner.runUnitTurn(PET_ID);

    expect(h.enemy.enemyAttackWithSkill.mock.results[0]?.value.success).toBe(false);
    expect(h.state.enemyEffects.value[PET_ID]).toBeUndefined();
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('轮到它时实体已死：阵亡离场（冷却 + 删实例 + 摘顺位不推进）后 advance 收顺位', () => {
    const h = makeHarness({ petEnemy: makePetEnemy({ hp: 0 }) });

    h.runner.runUnitTurn(PET_ID);

    expect(h.enemy.enemyAttackWithSkill).not.toHaveBeenCalled();
    expect(h.ctx.enemy.deleteEnemy).toHaveBeenCalledWith(PET_ID);
    expect(h.state.setRemotePetResummonCooldown).toHaveBeenCalledWith(PEER, PET_SUMMON_CONFIG.resummonCooldownTurns);
    // 离场摘顺位「不推进」，顺位本身由 advance 收掉——两段合计只推进一次
    expect(h.removeUnitFromOrderOnly).toHaveBeenCalledWith(PET_ID);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.removeDeadUnit).not.toHaveBeenCalled();
    expect(h.messages().join('\n')).toContain('阵亡');
  });

  it('注册表已无记录（早前已离场）而顺位残留：清顺位并推进', () => {
    const h = makeHarness();
    h.state.findRemotePetUnit.mockReturnValue(undefined);

    h.runner.runUnitTurn(PET_ID);

    expect(h.removeDeadUnit).toHaveBeenCalledWith(PET_ID);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.enemy.enemyAttackWithSkill).not.toHaveBeenCalled();
  });

  it('敌人实例消失但记录还在：连记录一起收口，不给对战留幽灵宠物', () => {
    const h = makeHarness();
    h.ctx.enemy.getEnemyById.mockImplementation((id: string) => (id === PET_ID ? undefined : undefined));

    h.runner.runUnitTurn(PET_ID);

    expect(h.state.remotePetUnits.value).toEqual([]);
    expect(h.removeDeadUnit).toHaveBeenCalledWith(PET_ID);
  });

  it('胜负判定吃 outcomeEnemies（宠物不参与全敌死亡），成立即收场不再推进', () => {
    const h = makeHarness({ outcome: 'victory' });

    h.runner.runUnitTurn(PET_ID);

    expect(vi.mocked(resolveCombatOutcome).mock.calls[0]?.[0]).toBe(h.state.outcomeEnemies.value);
    expect(h.endCombat).toHaveBeenCalledWith('victory');
    expect(h.advance).not.toHaveBeenCalled();
  });
});

describe('useRemotePetAction.tickUnits：每轮开始的宠物 tick', () => {
  it('技能冷却 -1；重召冷却统一推进', () => {
    const h = makeHarness();
    const unit = h.state.remotePetUnits.value[0];
    unit.instance = { ...unit.instance, skillCooldowns: { bite: 2 } };

    h.runner.tickUnits();

    expect(unit.instance.skillCooldowns.bite).toBe(1);
    expect(h.state.tickRemotePetResummonCooldowns).toHaveBeenCalledTimes(1);
    // 在场宠物不该被误摘
    expect(h.state.remotePetUnits.value).toHaveLength(1);
  });

  it('持续时间耗尽：离场但**不给**重召冷却（与单机到期离场口径一致）', () => {
    const h = makeHarness();
    const unit = h.state.remotePetUnits.value[0];
    unit.instance = { ...unit.instance, durationRemaining: 1 };

    h.runner.tickUnits();

    expect(h.state.remotePetUnits.value).toEqual([]);
    expect(h.ctx.enemy.deleteEnemy).toHaveBeenCalledWith(PET_ID);
    expect(h.removeUnitFromOrderOnly).toHaveBeenCalledWith(PET_ID);
    expect(h.state.setRemotePetResummonCooldown).not.toHaveBeenCalled();
    expect(h.messages().join('\n')).toContain('持续时间结束');
  });

  it('轮头发现血量归零：阵亡离场并写重召冷却', () => {
    const h = makeHarness({ petEnemy: makePetEnemy({ hp: 0 }) });

    h.runner.tickUnits();

    expect(h.state.remotePetUnits.value).toEqual([]);
    expect(h.state.setRemotePetResummonCooldown).toHaveBeenCalledWith(PEER, PET_SUMMON_CONFIG.resummonCooldownTurns);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.removeDeadUnit).not.toHaveBeenCalled();
  });

  it('幽灵记录（敌人实例已不在）：只摘注册表，不碰冷却也不写日志', () => {
    const h = makeHarness();
    h.ctx.enemy.getEnemyById.mockImplementation(() => undefined);

    h.runner.tickUnits();

    expect(h.state.remotePetUnits.value).toEqual([]);
    expect(h.state.setRemotePetResummonCooldown).not.toHaveBeenCalled();
    expect(h.state.removeRemotePetUnit).toHaveBeenCalledWith(PET_ID);
  });

  it('不在战斗中：整体空转', () => {
    const h = makeHarness();
    h.state.state.value = 'ended';

    h.runner.tickUnits();

    expect(h.state.tickRemotePetResummonCooldowns).not.toHaveBeenCalled();
  });
});

describe('useRemotePetAction：协作友方宠（N6 收尾，进攻方向反转）', () => {
  /** 取本次执行对某目标落账的伤害（`enemy.takeDamage` 的第二参） */
  function hitOn(h: Harness, enemyId: string): number {
    const call = h.ctx.enemy.takeDamage.mock.calls.find(item => item[0] === enemyId);
    return (call?.[1] as number) ?? 0;
  }

  it('单体技能打敌人实体（不碰房主玩家侧），逐目标暴击 / 事件 / 日志齐全，回合推进一格', () => {
    const h = makeHarness({ friendly: true });

    h.runner.runUnitTurn(PET_ID);

    // 对战原语一次都不该被调用（那是「宠打玩家侧」的路径）
    expect(h.enemy.enemyAttackWithSkill).not.toHaveBeenCalled();
    const damage = hitOn(h, 'e1');
    // (20 伤害 + 10 继承) × 1.8 = 54 基数进管线，天赋 ×1.25（管线自身的攻防减免不在此断言）
    expect(damage).toBeGreaterThan(0);
    expect(h.boss.applyBossDefenseMechanics).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'e1' }),
      damage
    );
    const messages = h.messages().join('\n');
    expect(messages).toContain('小鬼·对手·阿呆 的回合');
    expect(messages).toContain(`对 骷髅 造成 ${damage} 点伤害`);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('范围技能：逐目标结算且每目标吃 0.8 分摊（单价低于单体，不是「敌人数 × 倍率」）', () => {
    const foes = [
      makePetEnemy({ id: 'e1', name: '骷髅', hp: 200, maxHp: 200, physicalDefense: 0, magicDefense: 0 }),
      makePetEnemy({ id: 'e2', name: '僵尸', hp: 200, maxHp: 200, physicalDefense: 0, magicDefense: 0 })
    ];
    const single = makeHarness({ friendly: true, foes: [...foes] });
    single.runner.runUnitTurn(PET_ID);
    const singleDamage = hitOn(single, 'e1');

    const h = makeHarness({ friendly: true, foes, skills: [makeSkill({ id: 'rain', name: '火焰之雨', aoe: true })] });
    h.runner.runUnitTurn(PET_ID);

    expect(h.ctx.enemy.takeDamage.mock.calls.map(call => call[0])).toEqual(['e1', 'e2']);
    const aoe = hitOn(h, 'e1');
    expect(hitOn(h, 'e2')).toBe(aoe);
    // 分摊系数 0.8 的两处取整之间允许 1 点误差
    expect(aoe).toBeGreaterThanOrEqual(Math.floor(singleDamage * 0.8) - 1);
    expect(aoe).toBeLessThan(singleDamage);
  });

  it('闪避逐目标判定：被闪避的目标单独落空，其余照常结算', () => {
    const foes = [
      makePetEnemy({ id: 'e1', name: '骷髅', hp: 200, maxHp: 200, dodgeChance: 100, physicalDefense: 0, magicDefense: 0 }),
      makePetEnemy({ id: 'e2', name: '僵尸', hp: 200, maxHp: 200, physicalDefense: 0, magicDefense: 0 })
    ];
    const h = makeHarness({ friendly: true, foes, skills: [makeSkill({ id: 'rain', name: '火焰之雨', aoe: true })] });
    // 闪避概率传的是小数（0-1），夹具按「满闪避」判定，逐目标各判一次
    vi.mocked(rollDodge).mockImplementation(prob => prob >= 1);

    h.runner.runUnitTurn(PET_ID);

    expect(h.ctx.enemy.takeDamage.mock.calls.map(call => call[0])).toEqual(['e2']);
    expect(h.messages().join('\n')).toContain('被 骷髅 闪避了');
  });

  it('无敌方可打目标：只播报「找不到攻击目标」，不碰敌人也不碰原语', () => {
    const h = makeHarness({ friendly: true, foes: [] });

    h.runner.runUnitTurn(PET_ID);

    expect(h.messages()).toContain('小鬼·对手·阿呆 找不到攻击目标');
    expect(h.ctx.enemy.takeDamage).not.toHaveBeenCalled();
    expect(h.enemy.enemyAttackWithSkill).not.toHaveBeenCalled();
  });

  it('附带效果落点：enemy → 目标容器、self → 宠物容器、owner → 队友容器', () => {
    const h = makeHarness({
      friendly: true,
      skills: [makeSkill({
        id: 'combo',
        name: '魔血契约',
        damageMultiplier: 0,
        effects: [
          { target: 'enemy', type: 'defense_down', value: 5, turns: 2 },
          { target: 'self', type: 'attack_up', value: 5, turns: 2 },
          { target: 'owner', type: 'attack_up', value: 7, turns: 2 }
        ]
      })]
    });

    h.runner.runUnitTurn(PET_ID);

    const containers = h.state.enemyEffects.value;
    expect(containers['e1']?.effects.map((e: { type: string }) => e.type)).toContain('defense_down');
    expect(containers[PET_ID]?.effects.map((e: { type: string }) => e.type)).toContain('attack_up');
    // 主人是玩家侧队友：落 `party:<peer>` 容器（与 `useRemotePartyAction.runDefend` 同一落点）
    expect(containers['party:p2']?.effects).toHaveLength(1);
  });

  it('主人（队友）已不在场：owner 类效果跳过，不留孤儿容器', () => {
    const h = makeHarness({
      friendly: true,
      skills: [makeSkill({
        id: 'buff',
        name: '主人增益',
        damageMultiplier: 0,
        effects: [{ target: 'owner', type: 'attack_up', value: 7, turns: 2 }]
      })]
    });
    h.state.findPartyUnit.mockImplementation(() => undefined);

    h.runner.runUnitTurn(PET_ID);

    expect(h.state.enemyEffects.value['party:p2']).toBeUndefined();
  });

  it('Boss 反击回调落到宠物实体（友方宠唯一掉血来源）', () => {
    const h = makeHarness({ friendly: true });
    h.boss.applyBossCounterMechanics.mockImplementation(
      (_target: EnemyInstance, _damage: number, onDamage?: (amount: number) => void) => {
        onDamage?.(15);
      }
    );

    h.runner.runUnitTurn(PET_ID);

    expect(h.ctx.enemy.takeDamage).toHaveBeenCalledWith(PET_ID, 15);
    // 反击名播报按宠物名（不是房主名）
    expect(h.boss.applyBossCounterMechanics).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'e1' }),
      expect.any(Number),
      expect.any(Function),
      '小鬼·对手·阿呆'
    );
  });

  it('范围技能中途被反击打死：已阵亡的宠不再对后续目标输出（单机同口径 break）', () => {
    const foes = [
      makePetEnemy({ id: 'e1', name: '骷髅', hp: 200, maxHp: 200, physicalDefense: 0, magicDefense: 0 }),
      makePetEnemy({ id: 'e2', name: '僵尸', hp: 200, maxHp: 200, physicalDefense: 0, magicDefense: 0 })
    ];
    const petEnemy = makePetEnemy();
    const h = makeHarness({ friendly: true, foes, petEnemy, skills: [makeSkill({ id: 'rain', name: '火焰之雨', aoe: true })] });
    h.boss.applyBossCounterMechanics.mockImplementation(
      (_target: EnemyInstance, _damage: number, onDamage?: (amount: number) => void) => {
        petEnemy.hp = 0;
        onDamage?.(999);
      }
    );

    h.runner.runUnitTurn(PET_ID);

    expect(h.ctx.enemy.takeDamage.mock.calls.map(call => call[0])).toEqual(['e1', PET_ID]);
  });

  it('击杀目标后检查 Boss 复活', () => {
    const h = makeHarness({ friendly: true });
    h.ctx.enemy.takeDamage.mockReturnValue(true);

    h.runner.runUnitTurn(PET_ID);

    expect(h.boss.checkBossRevive).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1' }));
  });

  it('无存活敌人不改变胜负口径：结算吃 outcomeEnemies 后仍推进', () => {
    const h = makeHarness({ friendly: true, outcome: 'victory' });

    h.runner.runUnitTurn(PET_ID);

    expect(h.endCombat).toHaveBeenCalledWith('victory');
    expect(h.advance).not.toHaveBeenCalled();
  });
});

describe('useRemotePetAction.removePetForOwnerExit：主人离房收口', () => {
  it('摘注册表 + 删实例 + 摘顺位，不写重召冷却也不播报', () => {
    const h = makeHarness({ friendly: true });

    expect(h.runner.removePetForOwnerExit(PEER)).toBe(true);

    expect(h.state.remotePetUnits.value).toEqual([]);
    expect(h.ctx.enemy.deleteEnemy).toHaveBeenCalledWith(PET_ID);
    expect(h.removeUnitFromOrderOnly).toHaveBeenCalledWith(PET_ID);
    expect(h.state.setRemotePetResummonCooldown).not.toHaveBeenCalled();
    expect(h.log.addCombatLog).not.toHaveBeenCalled();
    expect(h.removeDeadUnit).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('该 peer 无宠：返回 false 且不碰任何清理', () => {
    const h = makeHarness({ friendly: true });

    expect(h.runner.removePetForOwnerExit('peer-别人')).toBe(false);

    expect(h.state.remotePetUnits.value).toHaveLength(1);
    expect(h.ctx.enemy.deleteEnemy).not.toHaveBeenCalled();
    expect(h.removeUnitFromOrderOnly).not.toHaveBeenCalled();
  });
});
