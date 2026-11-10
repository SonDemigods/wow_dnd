/**
 * @fileoverview 资源系统「外部授予」契约（grant）单元测试 —— P20-004~007
 *
 * 覆盖三件事：
 * ① 逐子系统 grant(n) 后余额确实 +n，且受 maxValue（含天赋派生上限）钳制不溢出；
 * ② 回归不变量：rage/fury/energy/focus/runic_power 这五个走 `*_CAPS[source]` 表的资源，
 *    grant(n) 的授予量必须与改造前的 `generate(n,'passive')` **逐项相同**
 *    （本次重构的核心不变量，防止把本来正常的一侧改坏）；
 * ⑤ grant 不绕过上限、也不跨战斗残留（与既有 reset() 口径一致）。
 *
 * 纯类级测试，无 Pinia / Dexie 依赖。
 *
 * @module test/modules/combat/resources
 */
import { describe, it, expect } from 'vitest';
import { ComboPointSystem } from '@/modules/combat/resources/ComboPointSystem';
import { HolyPowerSystem } from '@/modules/combat/resources/HolyPowerSystem';
import { SoulShardSystem } from '@/modules/combat/resources/SoulShardSystem';
import { ChiSystem } from '@/modules/combat/resources/ChiSystem';
import { SoulSystem } from '@/modules/combat/resources/SoulSystem';
import { EssenceSystem } from '@/modules/combat/resources/EssenceSystem';
import { RuneSystem } from '@/modules/combat/resources/RuneSystem';
import { RageSystem } from '@/modules/combat/resources/RageSystem';
import { FurySystem } from '@/modules/combat/resources/FurySystem';
import { EnergySystem } from '@/modules/combat/resources/EnergySystem';
import { FocusSystem } from '@/modules/combat/resources/FocusSystem';
import { RunicPowerSystem } from '@/modules/combat/resources/RunicPowerSystem';
import type { ResourceSystem } from '@/modules/combat/resources';

/** 受 source 白名单保护、改造前被动授予恒为 0 的副资源（P20-004 的受害者清单） */
const SECONDARY_SYSTEM_FACTORIES: Array<{
  label: string;
  maxValue: number;
  create: (initial: number) => ResourceSystem;
}> = [
  { label: 'combo_point', maxValue: 6, create: (i) => new ComboPointSystem(i) },
  { label: 'holy_power', maxValue: 4, create: (i) => new HolyPowerSystem(i) },
  { label: 'soul_shard', maxValue: 5, create: (i) => new SoulShardSystem(i) },
  { label: 'chi', maxValue: 3, create: (i) => new ChiSystem(i) },
  { label: 'soul', maxValue: 3, create: (i) => new SoulSystem(i) },
  { label: 'essence', maxValue: 3, create: (i) => new EssenceSystem(i) },
  { label: 'rune', maxValue: 6, create: (i) => new RuneSystem(i) },
];

/**
 * 走 `*_CAPS[source] ?? amount` 表、改造前就正常工作的资源。
 * initial 取非满值，避免上限钳制掩盖真实授予量。
 */
const CAPS_SYSTEM_FACTORIES: Array<{
  label: string;
  create: () => ResourceSystem;
}> = [
  { label: 'rage', create: () => new RageSystem(0) },
  { label: 'fury', create: () => new FurySystem(0) },
  { label: 'energy', create: () => new EnergySystem(50) },
  { label: 'focus', create: () => new FocusSystem(50) },
  { label: 'runic_power', create: () => new RunicPowerSystem(0) },
];

describe('ResourceSystem.grant —— 外部授予契约（P20-004~007）', () => {
  // ==================== ① 逐子系统授予生效 + 上限钳制 ====================

  describe('① 副资源逐子系统授予生效', () => {
    it.each(SECONDARY_SYSTEM_FACTORIES)('$label：grant(1) 使余额 +1', ({ create }) => {
      // Arrange
      const sys = create(0);

      // Act
      const granted = sys.grant(1);

      // Assert：改造前这些系统的 generate(1,'passive') 直接 return，余额恒为 0
      expect(granted).toBe(1);
      expect(sys.currentValue).toBe(1);
    });

    it.each(SECONDARY_SYSTEM_FACTORIES)('$label：grant(n) 使余额 +n', ({ create }) => {
      const sys = create(0);
      expect(sys.grant(2)).toBe(2);
      expect(sys.currentValue).toBe(2);
    });

    it.each(SECONDARY_SYSTEM_FACTORIES)('$label：grant 超出上限时钳到 maxValue 且回报实际增量', ({ maxValue, create }) => {
      // Arrange
      const sys = create(0);

      // Act
      const granted = sys.grant(maxValue + 10);

      // Assert：授予量被钳制到剩余额度，余额不超过上限
      expect(sys.currentValue).toBe(maxValue);
      expect(granted).toBe(maxValue);
    });

    it('各副资源的 grant 不改变 generate(amount,\'skill\') 的原有技能积攒行为', () => {
      // Arrange：新增 grant 入口后，'skill' 通道必须原样保留
      const sys = new ComboPointSystem(0);

      // Act
      sys.generate(1, 'skill');

      // Assert
      expect(sys.currentValue).toBe(1);
    });
  });

  describe('① RuneSystem 显式绕过「每来源 +1」节流', () => {
    it('grant(3) 叠加 3 符文（套装「每回合额外恢复 3 点符文」口径）', () => {
      // Arrange
      const rune = new RuneSystem(0);

      // Act
      const granted = rune.grant(3);

      // Assert：generate(3,'turn') 会被 Math.min(amount,1) 钳回 1，grant 不受该节流约束
      expect(granted).toBe(3);
      expect(rune.currentValue).toBe(3);
    });

    it('generate(3,\'turn\') 仍被钳制为 +1（原生回合节奏不变）', () => {
      const rune = new RuneSystem(0);
      rune.generate(3, 'turn');
      expect(rune.currentValue).toBe(1);
    });

    it('原生 onTurnStart 与套装 grant 叠加：一回合合计 +4（原生 1 + 套装 T3 3）', () => {
      // Arrange：满值重置后从 0 起算，避免上限掩盖叠加结果
      const rune = new RuneSystem(0);

      // Act
      rune.onTurnStart();
      rune.grant(3);

      // Assert
      expect(rune.currentValue).toBe(4);
    });
  });

  // ==================== ② CAPS 型资源的修复前后不变量 ====================

  describe('② rage/fury/energy/focus/runic_power 授予量不变量', () => {
    // 档案 P20-004 点名的真实被动数值：怒气掌控 30 / 怒火爆发 5 / 集中值掌控 30 /
    // 恶魔猎手 soul 1 / 亡灵骑士符能 3，外加套装侧 rage_gen_on_hit_1..3、energy_regen_2..4
    const REAL_AMOUNTS = [1, 2, 3, 4, 5, 10, 20, 30];

    it.each(CAPS_SYSTEM_FACTORIES)('$label：grant(n) 与改造前 generate(n,\'passive\') 增量逐项相同', ({ create }) => {
      for (const amount of REAL_AMOUNTS) {
        // Arrange：两个同初始状态的实例，分别走新入口与旧通道
        const afterGrant = create();
        const afterGenerate = create();
        const baseGrant = afterGrant.currentValue;
        const baseGenerate = afterGenerate.currentValue;

        // Act
        const granted = afterGrant.grant(amount);
        afterGenerate.generate(amount, 'passive');

        // Assert：余额与回报增量都与旧口径一致（CAPS 表 passive=Infinity 本就全额放行）
        expect(afterGrant.currentValue).toBe(afterGenerate.currentValue);
        expect(granted).toBe(afterGenerate.currentValue - baseGenerate);
        expect(afterGrant.currentValue - baseGrant).toBe(granted);
      }
    });

    it('真实被动数值逐条对账：rage 30 / focus 30 / runic_power 3 / fury 5', () => {
      // Arrange / Act / Assert —— 数值取自 config_class_passives.ts 的 resource_gen 条目
      const rage = new RageSystem(0);
      expect(rage.grant(30)).toBe(30);
      expect(rage.currentValue).toBe(30);

      const focus = new FocusSystem(100);
      expect(focus.grant(30)).toBe(0); // 满值时只补差额（本例差额为 0），钳制口径不变
      const focus2 = new FocusSystem(50);
      expect(focus2.grant(30)).toBe(30);
      expect(focus2.currentValue).toBe(80);

      const runic = new RunicPowerSystem(0);
      expect(runic.grant(3)).toBe(3);
      expect(runic.currentValue).toBe(3);

      const fury = new FurySystem(0);
      expect(fury.grant(5)).toBe(5);
      expect(fury.currentValue).toBe(5);
    });
  });

  // ==================== ⑤ 上限与跨战斗残留 ====================

  describe('⑤ grant 不绕过上限、不跨战斗残留', () => {
    it('grant 受天赋 addMaxBonus 派生上限钳制', () => {
      // Arrange：真气基础上限 3，天赋再 +2 → 上限 5
      const chi = new ChiSystem(0);
      chi.addMaxBonus(2);
      expect(chi.maxValue).toBe(5);

      // Act
      expect(chi.grant(10)).toBe(5);

      // Assert
      expect(chi.currentValue).toBe(5);
    });

    it('grant 后 reset 回到战斗初始值，上限不残留天赋加成', () => {
      // Arrange：工厂按 classId 缓存实例，reset 必须把授予值与上限一并归零
      const shard = new SoulShardSystem(0);
      shard.addMaxBonus(3);
      shard.grant(4);
      expect(shard.currentValue).toBe(4);

      // Act
      shard.reset();

      // Assert：与 P15-007 既有 reset 口径一致（上限以 baseMaxValue 为基准重算）
      expect(shard.currentValue).toBe(0);
      expect(shard.maxValue).toBe(5);
    });

    it('grant 非法入参（0 / 负数 / NaN / Infinity）不改变余额且回报 0', () => {
      const sys = new HolyPowerSystem(0);
      for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(sys.grant(bad)).toBe(0);
      }
      expect(sys.currentValue).toBe(0);
    });

    it('整数型资源的小数授予向下取整，不产生小数余额', () => {
      // Arrange：连击点是整数资源
      const cp = new ComboPointSystem(0);

      // Act
      const granted = cp.grant(1.9);

      // Assert
      expect(granted).toBe(1);
      expect(cp.currentValue).toBe(1);
    });
  });
});
