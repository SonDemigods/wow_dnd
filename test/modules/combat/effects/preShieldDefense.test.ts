/**
 * @fileoverview P21-004 回归测试：形态 / 被动 / 站位减伤必须在护盾结算之前
 *
 * 缺陷原貌：德鲁伊形态 `defenseMultiplier`、被动 `damage_reduction`、站位减伤三类
 * 防御方修正在 `processDamagePipeline` **之外**应用，而护盾在管线阶段 3 内结算，
 * 于是护盾按**未减伤**的伤害被消耗：
 *   修复前：护盾吸收 50 + 造成 12 = 62 ≠ 进入结算的 70，护盾被多吞 8 点；
 *   修复后：护盾吸收 42 + 造成 0 = 42 === 进入结算的 42。
 *
 * 本文件覆盖三层：
 *  ① `applyDefenderPreShieldModifiers` 纯函数（各来源逐步取整 + 非法值兜底）；
 *  ② 管线守恒不变量 `absorbed + finalDamage === actualDamage`；
 *  ③ 修复前后对照的定量断言（护盾不再按未减伤伤害被消耗）。
 */
import { describe, it, expect } from 'vitest';
import {
  processDamagePipeline,
  applyDefenderPreShieldModifiers,
} from '@/modules/combat/effects/pipeline';
import { createDefaultRegistry } from '@/modules/combat/effects/handlers';
import { EffectHandlerRegistry } from '@/modules/combat/effects/handler';
import { createEmptyContainer } from '@/modules/combat/effects/container';
import type { EffectContainer, EffectContext, EffectType } from '@/modules/combat/effects/types';

function makeCtx(overrides: Partial<EffectContext> = {}): EffectContext {
  return {
    ownerId: 'attacker',
    ownerType: 'player',
    baseStats: { physicalAttack: 50, physicalDefense: 0, magicAttack: 40, magicDefense: 0, speed: 15 },
    currentHp: 100,
    maxHp: 100,
    ...overrides,
  };
}

/** 零防御敌人上下文：让阶段 1 的减伤固定为 floor(raw × 0.3)，便于手算 */
function makeDefenderCtx(): EffectContext {
  return makeCtx({ ownerId: 'e1', ownerType: 'enemy' });
}

function shieldContainer(value: number): EffectContainer {
  const c = createEmptyContainer();
  c.effects.push({
    id: 'shield-1', type: 'shield' as EffectType, remainingTurns: 3, value,
    source: 'skill', sourceName: '护盾技能',
  });
  return c;
}

/**
 * 固定算式（本文件全部用例共用）
 *
 * rawDamage 100 → 阶段 1 减伤 floor(100×0.3)=30 → 70
 * 阶段 2 无容器修正 → 70
 * 阶段 2.5 形态 1.3 → floor(70/1.3)=53；被动 20% → floor(53×0.8)=42
 */
const RAW = 100;
const NO_MODS = 70;
const FORM_THEN_PASSIVE = 42;

/** 预注册全部内置处理器的注册表（createDefaultRegistry 为就地注册、无返回值） */
function makeRegistry(): EffectHandlerRegistry {
  const registry = new EffectHandlerRegistry();
  createDefaultRegistry(registry);
  return registry;
}

function run(defender: EffectContainer, mods?: Parameters<typeof processDamagePipeline>[9]) {
  return processDamagePipeline(
    makeRegistry(),
    createEmptyContainer(),
    defender,
    makeCtx(),
    makeDefenderCtx(),
    'physical',
    RAW,
    undefined,
    undefined,
    mods,
  );
}

describe('applyDefenderPreShieldModifiers：护盾前减伤纯函数（P21-004）', () => {
  it('无修正项 / 缺省入参时原样返回（未接入的调用点行为不变）', () => {
    expect(applyDefenderPreShieldModifiers(70)).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, {})).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, { formDefenseMultiplier: 1, damageReduction: 0, positionMultiplier: 1 })).toBe(70);
  });

  it('形态倍率按除法口径逐步取整（熊形态 1.3 / 猎豹 0.9）', () => {
    expect(applyDefenderPreShieldModifiers(70, { formDefenseMultiplier: 1.3 })).toBe(53);
    expect(applyDefenderPreShieldModifiers(70, { formDefenseMultiplier: 0.9 })).toBe(77);
  });

  it('被动百分比减伤按 (1 - 比例) 取整，并按 0.95 上限钳制', () => {
    expect(applyDefenderPreShieldModifiers(70, { damageReduction: 0.2 })).toBe(56);
    expect(applyDefenderPreShieldModifiers(70, { damageReduction: 1.5 })).toBe(3);
  });

  it('站位倍率衰减物理伤害，0 倍率归零', () => {
    expect(applyDefenderPreShieldModifiers(70, { positionMultiplier: 0.8 })).toBe(56);
    expect(applyDefenderPreShieldModifiers(70, { positionMultiplier: 0 })).toBe(0);
  });

  // ===== P21-005：防御词条倍率（physical/magic_defense_multiplier）接入同一阶段 =====

  it('防御词条倍率按除法口径逐步取整（防御力 +15% → floor(70/1.15)）', () => {
    expect(applyDefenderPreShieldModifiers(70, { statDefenseMultiplier: 1.15 })).toBe(60);
    expect(applyDefenderPreShieldModifiers(70, { statDefenseMultiplier: 1 })).toBe(70);
  });

  it('四类修正按「形态 → 防御词条 → 被动减伤 → 站位」逐步取整', () => {
    // floor(70/1.3)=53 → floor(53/1.15)=46 → floor(46×0.8)=36 → floor(36×0.8)=28
    expect(applyDefenderPreShieldModifiers(70, {
      formDefenseMultiplier: 1.3, statDefenseMultiplier: 1.15, damageReduction: 0.2, positionMultiplier: 0.8,
    })).toBe(28);
  });

  it('非法防御词条倍率（0 / 负数 / NaN / Infinity）兜底为无修正', () => {
    expect(applyDefenderPreShieldModifiers(70, { statDefenseMultiplier: 0 })).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, { statDefenseMultiplier: -1.15 })).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, { statDefenseMultiplier: Number.NaN })).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, { statDefenseMultiplier: Number.POSITIVE_INFINITY })).toBe(70);
  });

  it('三类修正按「形态 → 被动 → 站位」逐步取整，不合并取整', () => {
    // floor(70/1.3)=53 → floor(53×0.8)=42 → floor(42×0.8)=33
    expect(applyDefenderPreShieldModifiers(70, {
      formDefenseMultiplier: 1.3, damageReduction: 0.2, positionMultiplier: 0.8,
    })).toBe(33);
  });

  it('非法形态倍率（0 / 负数 / NaN / Infinity）与非法减伤一律兜底为无修正', () => {
    const bad = { formDefenseMultiplier: 0, damageReduction: Number.NaN, positionMultiplier: Number.NaN };
    expect(applyDefenderPreShieldModifiers(70, bad)).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, { formDefenseMultiplier: Number.POSITIVE_INFINITY })).toBe(70);
    expect(applyDefenderPreShieldModifiers(70, { formDefenseMultiplier: -1.3 })).toBe(70);
  });

  it('伤害已为 0 时不再进入修正', () => {
    expect(applyDefenderPreShieldModifiers(0, { positionMultiplier: 0.8 })).toBe(0);
  });
});

describe('processDamagePipeline 阶段 2.5：护盾按减伤后的伤害结算（P21-004）', () => {
  it('无护盾前修正时保持既有算式（70 进盾 → 吸收 50 + 造成 20）', () => {
    const defender = shieldContainer(50);
    const r = run(defender);
    expect(r.actualDamage).toBe(NO_MODS);
    expect(r.absorbed).toBe(50);
    expect(r.finalDamage).toBe(20);
  });

  it('形态 + 被动减伤后仅 42 进入护盾：护盾只被扣 42，玩家归零承伤', () => {
    const defender = shieldContainer(50);
    const r = run(defender, { formDefenseMultiplier: 1.3, damageReduction: 0.2 });

    expect(r.actualDamage).toBe(FORM_THEN_PASSIVE);
    // 修复前此处为 absorbed=50 / finalDamage=20，护盾被多吞 8 点后玩家再被减伤到 12
    expect(r.absorbed).toBe(42);
    expect(r.finalDamage).toBe(0);
  });

  it('护盾吸收量恰好小于护盾值时，剩余护盾不被无谓消耗（50 盾只吞 42 → 剩 8）', () => {
    const defender = shieldContainer(50);
    run(defender, { formDefenseMultiplier: 1.3, damageReduction: 0.2 });
    expect(defender.effects[0]?.value).toBe(8);
  });

  it('站位减伤同样先于护盾：后排被阻挡时敌方护盾按衰减后伤害扣除', () => {
    const defender = shieldContainer(50);
    const r = run(defender, { positionMultiplier: 0.8 });
    // floor(70×0.8)=56 → 吸收 50 + 造成 6
    expect(r.actualDamage).toBe(56);
    expect(r.absorbed).toBe(50);
    expect(r.finalDamage).toBe(6);
  });

  it('P21-005 防御词条同样先于护盾：+15% 防御使进入盾结算的伤害降到 60', () => {
    const defender = shieldContainer(50);
    const r = run(defender, { statDefenseMultiplier: 1.15 });
    // floor(70/1.15)=60 → 吸收 50 + 造成 10（修复前该词条无任何消费方，仍是吸收 50 + 造成 20）
    expect(r.actualDamage).toBe(60);
    expect(r.absorbed).toBe(50);
    expect(r.finalDamage).toBe(10);
    expect(defender.effects[0]?.value).toBe(0);
  });

  it('守恒不变量：任意修正组合下 吸收 + 最终 === 进入护盾结算的伤害', () => {
    const combos = [
      undefined,
      { formDefenseMultiplier: 1.3 },
      { damageReduction: 0.2 },
      { positionMultiplier: 0.8 },
      { statDefenseMultiplier: 1.15 },
      { formDefenseMultiplier: 1.3, statDefenseMultiplier: 1.15, damageReduction: 0.2 },
      { formDefenseMultiplier: 1.3, damageReduction: 0.2, positionMultiplier: 0.8 },
      { formDefenseMultiplier: 0.9, damageReduction: 0.95 },
    ] as const;
    for (const mods of combos) {
      for (const shieldValue of [0, 5, 40, 120]) {
        const r = run(shieldContainer(shieldValue), mods);
        expect(r.absorbed + r.finalDamage).toBe(r.actualDamage);
        expect(r.finalDamage).toBeGreaterThanOrEqual(0);
        expect(r.absorbed).toBeLessThanOrEqual(r.actualDamage);
      }
    }
  });
});
