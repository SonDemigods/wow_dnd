/**
 * @fileoverview P20-010 回归：护盾（消耗型效果）重放不再回补已吸收量
 *
 * 缺陷原貌：叠加策略只在「效果实例的 stackStrategy」字段上声明，而全库配置（技能 buffs /
 * 宠物效果 / 敌人技能）从未声明该字段，于是所有效果都落到 addEffectToContainer 的默认 'max'。
 * 护盾的 value 会被 shieldHandler.getDamageAbsorb 扣成「剩余吸收量」，'max' 的取值方式等价于
 * 把已吸收掉的盾量重新补满，且 remainingTurns 还独立取 max。
 *
 * 修复：消耗型效果（container.ts 的 CONSUMABLE_EFFECT_TYPES，当前仅 shield）缺省策略改为
 * 'replace'——新盾整体接管 value/remainingTurns；非消耗型（attack_up / defense_up 等）的
 * 'max' 语义必须保持不变。
 */
import { describe, it, expect } from 'vitest';
import {
  EffectHandlerRegistry,
  createDefaultRegistry,
  createEmptyContainer,
  addEffectToContainer,
  generateEffectId,
  type Effect,
  type EffectApplyResult,
  type EffectContext,
  type EffectType,
} from '@/modules/combat/effects';
import { CLASS_ABILITIES } from '@/data/config_skills';

const PLAYER_CTX: EffectContext = {
  ownerId: 'player',
  ownerType: 'player',
  baseStats: { physicalAttack: 20, physicalDefense: 10, magicAttack: 15, magicDefense: 8, speed: 10 },
  currentHp: 100,
  maxHp: 100,
};

/** 每个用例独立容器与注册表，避免用例间共享可变状态 */
function makeHarness() {
  const registry = new EffectHandlerRegistry();
  createDefaultRegistry(registry);
  const container = createEmptyContainer();
  /** 走战斗内技能 buff 的同一入口写入效果（叠加策略解析路径与实战一致） */
  const apply = (input: { type: EffectType; value: number; turns: number; stackStrategy?: Effect['stackStrategy'] }): EffectApplyResult =>
    addEffectToContainer(
      container,
      {
        id: generateEffectId(),
        type: input.type,
        remainingTurns: input.turns,
        value: input.value,
        source: 'skill',
        sourceName: '测试来源',
        ...(input.stackStrategy ? { stackStrategy: input.stackStrategy } : {}),
      },
      registry,
      PLAYER_CTX,
    );
  /** 按伤害管线阶段 3 的同一原语吸收指定伤害 */
  const absorb = (incoming: number) => registry.reduceSum(container, 'getDamageAbsorb', PLAYER_CTX, incoming);
  const ofType = (type: EffectType) => container.effects.filter(e => e.type === type);
  const only = (type: EffectType) => {
    const list = ofType(type);
    expect(list).toHaveLength(1);
    return list[0];
  };
  return { container, registry, apply, absorb, ofType, only };
}

/** 真实配置：config_skills.ts 的 warrior_shield_block（shield 25 / turns 3 / cooldown 2） */
function shieldBlockConfig() {
  const warrior = CLASS_ABILITIES.find(a => a.class_id === 'warrior');
  const skill = warrior?.skills.find(s => s.id === 'warrior_shield_block');
  const buff = skill?.buffs?.find(b => b.type === 'shield');
  if (!skill || !buff) {
    throw new Error('warrior_shield_block 的护盾配置缺失，P20-010 回归依赖该真实配置');
  }
  return { skill, buff };
}

describe('P20-010：护盾缺省叠加策略 = replace（消耗型资源）', () => {
  it('真实配置 warrior_shield_block 的护盾条目为 25/3、冷却 2', () => {
    const { skill, buff } = shieldBlockConfig();
    expect(buff.value).toBe(25);
    expect(buff.turns).toBe(3);
    expect(skill.cooldown).toBe(2);
  });

  it('吸收 20 剩 5 后重放同技能：新盾为 25、持续时间按新盾重新计，不回补已吸收量', () => {
    // 1. Arrange：施盾 → 被吸收 20 点，只剩 5
    const h = makeHarness();
    h.apply(shieldBlockConfig().buff);
    h.apply({ type: 'defense_up', value: 10, turns: 3 });
    expect(h.absorb(20)).toBe(20);
    expect(h.only('shield').value).toBe(5);
    expect(h.only('shield').remainingTurns).toBe(3);

    // 2. Act：冷却到达（cooldown 2）再施同一技能
    const result = h.apply(shieldBlockConfig().buff);

    // 3. Assert：新盾整体接管，容器仍只有一个护盾条目
    expect(result.applied).toBe(true);
    // P15-016 的 outcome 口径：消耗型缺省策略下记为 replaced
    expect(result.outcome).toBe('replaced');
    expect(h.ofType('shield')).toHaveLength(1);
    expect(h.only('shield').value).toBe(25);
    expect(h.only('shield').remainingTurns).toBe(3);
    // 未被"回补"成 25+20=45
    expect(h.only('shield').value).toBeLessThan(45);
    // 同容器的非消耗型效果不受牵连
    expect(h.ofType('defense_up')).toHaveLength(1);
  });

  it('多源同容器：更强的旧盾余量不被保留、更长的旧持续时间不被续期', () => {
    // 1. Arrange：先挂 config_skills.ts:207 的 50/5 强盾并吸收 10（剩 40）
    const h = makeHarness();
    h.apply({ type: 'shield', value: 50, turns: 5 });
    h.absorb(10);
    expect(h.only('shield').value).toBe(40);

    // 2. Act：再用 warrior_shield_block 的 25/3 重放（warlockPets owner 盾 25/3 同形）
    h.apply(shieldBlockConfig().buff);

    // 3. Assert：'max' 下会保留 40 并把持续续到 5（免伤单调不减）；
    // replace 下新盾接管——要拿满额盾必须另花一次施法与冷却，这才构成取舍
    expect(h.only('shield').value).toBe(25);
    expect(h.only('shield').remainingTurns).toBe(3);
  });

  it('显式声明 stackStrategy 的护盾不受本修正影响（多盾玩法仍可自行覆盖）', () => {
    const h = makeHarness();
    h.apply({ type: 'shield', value: 30, turns: 3, stackStrategy: 'independent' });
    h.apply({ type: 'shield', value: 20, turns: 3, stackStrategy: 'independent' });
    expect(h.ofType('shield')).toHaveLength(2);
  });

  it('非消耗型 attack_up 缺省仍为 max：同数值重放取最大、不丢条目不缩时', () => {
    const h = makeHarness();
    h.apply({ type: 'attack_up', value: 20, turns: 3 });
    const result = h.apply({ type: 'attack_up', value: 20, turns: 1 });

    const ups = h.ofType('attack_up');
    expect(ups).toHaveLength(1);
    expect(result.applied).toBe(false);
    expect(result.outcome).toBe('refreshed');
    expect(ups[0].value).toBe(20);
    expect(ups[0].remainingTurns).toBe(3);
  });

  it('非消耗型 defense_up 缺省仍为 max：更弱的重放不覆盖更强的已有效果', () => {
    const h = makeHarness();
    h.apply({ type: 'defense_up', value: 20, turns: 3 });
    h.apply({ type: 'defense_up', value: 15, turns: 5 });

    const ups = h.ofType('defense_up');
    expect(ups).toHaveLength(1);
    expect(ups[0].value).toBe(20);
    expect(ups[0].remainingTurns).toBe(5);
  });
});
