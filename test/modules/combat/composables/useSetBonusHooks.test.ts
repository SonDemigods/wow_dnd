/**
 * @fileoverview combat/composables/useSetBonusHooks 战斗侧套装钩子单元测试
 *
 * 重点覆盖 P15-213（战斗侧）：collectIntents 在遍历已激活档位效果时，
 * 只执行 kind:'trigger' 的执行器，对 percent_stat / resource 两档"无归属方"
 * 复用 equipment/setService 的 reportUnownedSetBonusKind 去重上报；
 * kind:'stat' 由 equipment 侧计入 bonusStats，战斗侧同样不处理、不上报。
 *
 * 附带验证 trigger 意图仍被正确应用到资源系统 / 法力回调，确认新增上报未破坏既有链路。
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - 仅 stub @/utils/errorReport（捕获上报、避免写 localStorage）；
 *    setService / setBonusRegistry 均保留真实实现 —— reportUnownedSetBonusKind 的
 *    setId+kind 去重集合是模块级常驻，故各用例使用互不相同的 setId 隔离去重状态。
 *  - activeSetBonuses / resourceSystems / applyManaRegen 以依赖注入传入，无需 Pinia。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useSetBonusHooks } from '@/modules/combat/composables/useSetBonusHooks';
import type { SetProgress } from '@/modules/equipment/setService';
import type { SetBonusEffect, SetBonusTier } from '@/modules/equipment/setTypes';
import type { ResourceSystem, ResourceType } from '@/modules/combat/resources';
import type { IManaGrantChannel } from '@/modules/combat/composables/helpers/resourceGrant';

/** 法力授予通道空实现（本文件不关注法力，P20-007 后为必填注入项） */
const NO_MANA_GRANT: IManaGrantChannel = { grant: () => {}, grantPercent: () => {} };

/** errorReporter 用 stub 捕获上报，避免测试环境写 localStorage */
const mocks = vi.hoisted(() => ({
  errorReporter: {
    report: vi.fn(),
  },
}));
vi.mock('@/utils/errorReport', () => ({ errorReporter: mocks.errorReporter }));

// ==================== 测试数据 helper ====================

/** 构造单档已激活的套装进度（bonuses 为该档效果列表） */
function makeProgress(setId: string, bonuses: SetBonusEffect[], requiredPieces = 2): SetProgress {
  const tier: SetBonusTier = { requiredPieces, bonuses };
  return {
    setId,
    setName: `${setId} 套装`,
    category: 'armor_set',
    totalPieces: requiredPieces,
    equippedPieces: requiredPieces,
    activeTiers: [tier],
    nextTier: null,
    partsStatus: [],
  };
}

/** 构造资源系统 mock（仅 applyResourceIntents 用到的字段） */
function makeSystem(type: ResourceType, maxValue = 100): ResourceSystem & { generate: ReturnType<typeof vi.fn>; grant: ReturnType<typeof vi.fn> } {
  return {
    type,
    maxValue,
    generate: vi.fn(),
    grant: vi.fn(),
  } as unknown as ResourceSystem & { generate: ReturnType<typeof vi.fn>; grant: ReturnType<typeof vi.fn> };
}

describe('useSetBonusHooks 战斗侧套装钩子（P15-213）', () => {
  beforeEach(() => {
    // 清空上报调用计数；模块级去重集合常驻，故各用例 setId 互不相同
    mocks.errorReporter.report.mockReset();
  });

  it('percent_stat 奖励触发一次中文上报（P15-213 战斗侧）', () => {
    // Arrange：已激活 2 件套里含 percent_stat（战斗侧无归属方）
    const progress = makeProgress('combat_p213_percent', [
      { kind: 'percent_stat', stat: 'dex', percent: 0.03, description: '2件：敏捷提升 3%' },
    ]);
    const { onHit } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    // Act
    onHit(() => true);

    // Assert：reportUnownedSetBonusKind 经 errorReporter 上报，携带 setId / effectKind
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const [error, source, context] = mocks.errorReporter.report.mock.calls[0] as [
      Error,
      string,
      { context: string; setId: string; effectKind: string },
    ];
    expect(source).toBe('manual');
    expect(error.message).toContain('percent_stat');
    expect(context.context).toContain('无归属方');
    expect(context.setId).toBe('combat_p213_percent');
    expect(context.effectKind).toBe('percent_stat');
  });

  it('resource 奖励触发一次中文上报（P15-213 战斗侧）', () => {
    const progress = makeProgress('combat_p213_resource', [
      { kind: 'resource', resource: 'energy', perTurn: 2, description: '2件：每回合 +2 能量' },
    ]);
    const { onTurnStart } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    onTurnStart();

    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const context = mocks.errorReporter.report.mock.calls[0][2] as { setId: string; effectKind: string };
    expect(context.setId).toBe('combat_p213_resource');
    expect(context.effectKind).toBe('resource');
  });

  it('同一 setId+kind 重复触发只上报一次（模块级去重）', () => {
    const progress = makeProgress('combat_p213_dedup', [
      { kind: 'percent_stat', stat: 'str', percent: 0.05, description: '2件：力量提升 5%' },
    ]);
    const { onHit } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    // Act：同一装配连续触发两个时机（on_hit / on_kill）
    onHit(() => true);
    const firstRound = mocks.errorReporter.report.mock.calls.length;
    useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT).onKill(() => true);

    // Assert：首次上报一次，后续被模块级集合去重
    expect(firstRound).toBe(1);
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
  });

  it('percent_stat 在 passive 聚合时同样上报（computed 触发 collectIntents）', () => {
    const progress = makeProgress('combat_p213_passive_percent', [
      { kind: 'percent_stat', stat: 'int', percent: 0.04, description: '2件：智力提升 4%' },
    ]);
    const { setBonusModifiers } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    // Act：读取 passive 修正（computed 内部以 source='passive' 调 collectIntents）
    const modifiers = setBonusModifiers.value;

    // Assert：percent_stat 无 passive 修正产出，但触发一次上报
    expect(modifiers).toEqual({ healBonus: 0, critBonus: 0, magicDamageBonus: 0 });
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const context = mocks.errorReporter.report.mock.calls[0][2] as { setId: string; effectKind: string };
    expect(context.setId).toBe('combat_p213_passive_percent');
    expect(context.effectKind).toBe('percent_stat');
  });

  it('stat 与 trigger 有归属方，不上报且 trigger 仍生效（P15-213 不误报）', () => {
    // Arrange：2 件套同时含 stat（equipment 侧处理）与 trigger（战斗侧执行）
    const progress = makeProgress('combat_p213_owned', [
      { kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' },
      { kind: 'trigger', triggerId: 'rage_gen_on_hit_1', description: '2件：攻击时产生怒气' },
    ]);
    const rage = makeSystem('rage');
    const { onHit } = useSetBonusHooks(() => [progress], () => [rage], NO_MANA_GRANT);

    // Act
    onHit(() => true);

    // Assert：stat / trigger 都不上报
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
    // Assert：trigger 执行器仍下发 resource 意图，并按「外部授予」语义落到怒气系统
    // （P20-004~007 授予契约收口后口径变更：套装侧不再借 generate(amount,'passive') 下发）
    expect(rage.grant).toHaveBeenCalledTimes(1);
    expect(rage.grant).toHaveBeenCalledWith(1);
    expect(rage.generate).not.toHaveBeenCalled();
  });

  it('crit 修正以 0~1 小数下发 crit_chance，不预乘 100（P16-003）', () => {
    // Arrange：crit_bonus_3_percent 为 passive 来源，产出 crit 意图 0.03
    const progress = makeProgress('combat_p1603_crit', [
      { kind: 'trigger', triggerId: 'crit_bonus_3_percent', description: '2件：暴击率提升 3%' },
    ]);
    const { getPassiveStatModifiers } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    // Act
    const modifiers = getPassiveStatModifiers();

    // Assert：百分点换算由唯一消费方 critCalc.extractCritModifiers 的 ×100 负责，
    // 此处若预乘会双次放大（0.03 → 300 百分点）导致暴击率钳到 100%
    expect(modifiers).toEqual([{ stat: 'crit_chance', value: 0.03 }]);
  });

  it('magic_damage 修正落到 bonus_magic_damage_percent 乘区（P21-044）', () => {
    // Arrange：magic_damage_bonus_12_percent 为 passive 来源，产出 magic_damage 意图 0.12
    // （P21-044 前该意图名为 elemental_damage，名字承诺"元素伤害"、实发"全体魔法伤害"）
    const progress = makeProgress('combat_p21044_magic', [
      { kind: 'trigger', triggerId: 'magic_damage_bonus_12_percent', description: '4件：魔法伤害 +12%' },
    ]);
    const { setBonusModifiers, getPassiveStatModifiers } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    // Act
    const modifiers = getPassiveStatModifiers();

    // Assert：聚合字段与落地词条同名同口径，均为「魔法伤害」
    expect(setBonusModifiers.value.magicDamageBonus).toBe(0.12);
    expect(modifiers).toEqual([{ stat: 'bonus_magic_damage_percent', value: 0.12 }]);
  });

  it('trigger 的 percent_regen(mp) 走法力授予通道 grantPercent 且不上报', () => {
    // Arrange：mp_regen_5_percent 为 on_turn_start 触发，产出 percent_regen('mp') 意图
    const progress = makeProgress('combat_p213_mp', [
      { kind: 'trigger', triggerId: 'mp_regen_5_percent', description: '2件：每回合恢复 5% 法力' },
    ]);
    const manaGrant = vi.fn();
    const { onTurnStart } = useSetBonusHooks(
      () => [progress],
      () => [],
      { grant: () => {}, grantPercent: manaGrant },
    );

    // Act
    onTurnStart();

    // Assert：mp 不在资源系统内，交由法力通道按百分比恢复；trigger 不上报
    // （P20-004~007 授予契约收口后口径变更：原 applyManaRegen(percent) 收编为
    //  IManaGrantChannel.grantPercent(percent)，与被动侧共用同一通道实例）
    expect(manaGrant).toHaveBeenCalledTimes(1);
    expect(manaGrant).toHaveBeenCalledWith(0.05);
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
  });

  it('授予无对应资源系统时按来源去重上报（P20-005 无落点可观测）', () => {
    // Arrange：牧师套装的 rage_gen_on_hit 在无怒气系统的职业上属配置契约缺陷
    const progress = makeProgress('combat_p20_unlandable', [
      { kind: 'trigger', triggerId: 'rage_gen_on_hit_1', description: '2件：攻击时产生怒气' },
    ]);
    const { onHit } = useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT);

    // Act：连续两次触发
    onHit(() => true);
    const firstRound = mocks.errorReporter.report.mock.calls.length;
    useSetBonusHooks(() => [progress], () => [], NO_MANA_GRANT).onHit(() => true);

    // Assert：首次上报一条中文记录，第二次被「来源:资源类型」去重
    expect(firstRound).toBe(1);
    expect(mocks.errorReporter.report).toHaveBeenCalledTimes(1);
    const [error, , context] = mocks.errorReporter.report.mock.calls[0] as [
      Error,
      string,
      { context: string; grantOrigin: string; resourceType: string },
    ];
    expect(error.message).toContain('rage');
    expect(error.message).toContain('不会生效');
    expect(context.grantOrigin).toBe('套装');
    expect(context.resourceType).toBe('rage');
  });

  it('chance_grant 判定成功即必产出，判定失败不产出也不消耗落点（P20-006）', () => {
    // Arrange：术士 T1 四件套 soul_shard_on_kill_20_percent（击杀 20% 概率 +1 碎片）
    const progress = makeProgress('combat_p2006_chance', [
      { kind: 'trigger', triggerId: 'soul_shard_on_kill_20_percent', description: '击杀时 20% 概率额外产生 1 个灵魂碎片' },
    ]);
    const shard = makeSystem('soul_shard', 5);
    const { onKill } = useSetBonusHooks(() => [progress], () => [shard], NO_MANA_GRANT);

    // Act / Assert：判定成功 → 必产出 1 片（原实现走 generate(1,'kill') 被 'skill' 白名单吞掉）
    onKill(() => true);
    expect(shard.grant).toHaveBeenCalledTimes(1);
    expect(shard.grant).toHaveBeenCalledWith(1);

    // Act / Assert：判定失败 → 不落任何授予
    shard.grant.mockClear();
    onKill(() => false);
    expect(shard.grant).not.toHaveBeenCalled();
    expect(mocks.errorReporter.report).not.toHaveBeenCalled();
  });
});
