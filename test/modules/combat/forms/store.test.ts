/**
 * @fileoverview 德鲁伊形态系统 Pinia Store 单元测试
 *
 * 覆盖 useFormStore 的：
 * 1. 生命周期：initialize（默认/带 savedState）、reset
 * 2. 计算属性：currentForm、switchableForms、statModifiers、各项 multiplier
 * 3. 查询：canSwitch、isSkillAvailable、getSkills、calculateHealAmount
 * 4. 操作：switchTo（成功/失败/冷却阻断）、tickCooldownEnd
 *
 * Mock 策略：
 *  - useCharacterStore 和 useLogStore 通过 vi.hoisted 进行 stub。
 *  - generateLogId 被 mock 为固定值。
 *  - forms/service 中的纯函数使用真实实现，以验证 store 与 service 的集成。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestPinia } from '../../../utils/setup';
import { useFormStore, setFormContext } from '@/modules/combat/forms/store';
import { FORM_SWITCH_CONFIG } from '@/modules/combat/forms/types';
import type { Stats } from '@/modules/character/types';

// ==================== vi.hoisted：跨 store stub 持有对象 ====================
const mocks = vi.hoisted(() => ({
  characterStore: {
    maxHp: 100,
    // P21-040：receiveHeal 回传「实际治疗增量」（夹具按全额落地语义返回申请量）
    receiveHeal: vi.fn((amount: number) => Promise.resolve(amount)),
    // P9-077 修复：测试更新 — 补充 applyBonus/removeBonus 供 setFormContext 注入
    applyBonus: vi.fn().mockResolvedValue(undefined),
    removeBonus: vi.fn().mockResolvedValue(undefined),
  },
  logStore: {
    addLogEntry: vi.fn(),
  },
}));

// ==================== Mock：跨 store 依赖 ====================
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => mocks.characterStore,
}));

vi.mock('@/modules/log/store', () => ({
  useLogStore: () => mocks.logStore,
}));

vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log_test_001'),
}));

// ==================== 测试用例 ====================
describe('德鲁伊形态系统 Store', () => {
  let store: ReturnType<typeof useFormStore>;

  beforeEach(() => {
    createTestPinia();
    store = useFormStore();

    mocks.characterStore.receiveHeal.mockClear();
    mocks.logStore.addLogEntry.mockClear();
    mocks.characterStore.applyBonus.mockClear();
    mocks.characterStore.removeBonus.mockClear();
    mocks.characterStore.maxHp = 100;

    // P9-077 修复：测试更新 — 通过 setFormContext 注入外部依赖，替代直接 import useCharacterStore/useLogStore
    setFormContext({
      // P21-040：治疗基数改为不含形态倍率的基础上限（夹具里形态倍率不参与，与 maxHp 同值）
      get baseMaxHp() { return mocks.characterStore.maxHp; },
      receiveHeal: mocks.characterStore.receiveHeal,
      applyBonus: mocks.characterStore.applyBonus,
      removeBonus: mocks.characterStore.removeBonus,
      // P12-006 修复：测试更新 — 补充 setFormHpMultiplier
      setFormHpMultiplier: vi.fn(),
      addLogEntry: mocks.logStore.addLogEntry,
    });
  });

  // ============================================================
  // 生命周期：initialize / reset
  // ============================================================

  describe('生命周期', () => {
    it('initialize: 无参数时重置为默认状态', () => {
      store.initialize();
      expect(store.currentForm).toBe('humanoid');
      expect(store.formState.availableForms).toEqual(['humanoid', 'bear', 'cat', 'moonkin']);
      expect(store.formState.cooldownRemaining).toBe(0);
    });

    it('initialize: 传入 savedState 时正确合并状态', () => {
      store.initialize({ currentForm: 'bear', cooldownRemaining: 1 });
      expect(store.currentForm).toBe('bear');
      expect(store.formState.cooldownRemaining).toBe(1);
    });

    it('reset: 将状态重置为人形形态且冷却清零', async () => {
      store.formState.currentForm = 'cat';
      store.formState.cooldownRemaining = 5;
      // P20-002：reset 返回值改为 Promise（属性回退是异步的），需 await
      await store.reset();
      expect(store.currentForm).toBe('humanoid');
      expect(store.formState.cooldownRemaining).toBe(0);
    });
  });

  // ============================================================
  // 计算属性
  // ============================================================

  describe('计算属性', () => {
    it('currentForm: 初始值为 humanoid', () => {
      expect(store.currentForm).toBe('humanoid');
    });

    it('switchableForms: 返回不含当前形态的 3 个形态', () => {
      const switchable = store.switchableForms;
      expect(switchable).toHaveLength(3);
      expect(switchable.map(f => f.id)).not.toContain('humanoid');
    });

    it('statModifiers: 人形形态返回所有 1.0 倍率且无属性修正', () => {
      const mods = store.statModifiers;
      expect(mods.hpMultiplier).toBe(1.0);
      expect(mods.damageMultiplier).toBe(1.0);
      expect(mods.defenseMultiplier).toBe(1.0);
      expect(mods.speedMultiplier).toBe(1.0);
      expect(mods.statModifiers).toEqual({});
    });

    it('计算属性: 切换到 bear 形态后各项倍率正确反映', () => {
      store.formState.currentForm = 'bear';
      expect(store.hpMultiplier).toBe(1.3);
      expect(store.damageMultiplier).toBe(0.9);
      expect(store.defenseMultiplier).toBe(1.3);
      expect(store.speedMultiplier).toBe(0.8);
    });

    it('计算属性: 切换到 cat 形态后各项倍率正确反映', () => {
      store.formState.currentForm = 'cat';
      expect(store.hpMultiplier).toBe(0.9);
      expect(store.damageMultiplier).toBe(1.2);
      expect(store.defenseMultiplier).toBe(0.9);
      expect(store.speedMultiplier).toBe(1.3);
    });

    it('计算属性: 切换到 moonkin 形态后各项倍率正确反映', () => {
      store.formState.currentForm = 'moonkin';
      expect(store.hpMultiplier).toBe(1.1);
      expect(store.damageMultiplier).toBe(1.15);
      expect(store.defenseMultiplier).toBe(1.1);
      expect(store.speedMultiplier).toBe(0.9);
    });

    it('currentFormDef: 返回当前形态定义对象', () => {
      const def = store.currentFormDef;
      expect(def.id).toBe('humanoid');
      expect(def.name).toBe('人形形态');
    });
  });

  // ============================================================
  // 查询方法
  // ============================================================

  describe('查询方法', () => {
    it('canSwitch: 相同形态返回 false', () => {
      expect(store.canSwitch('humanoid')).toBe(false);
    });

    it('canSwitch: 冷却中返回 false', () => {
      store.formState.cooldownRemaining = 2;
      expect(store.canSwitch('bear')).toBe(false);
    });

    it('canSwitch: 不同形态且无冷却返回 true', () => {
      expect(store.canSwitch('bear')).toBe(true);
    });

    // P20-002：技能池改引技能表真实德鲁伊技能 id
    it('isSkillAvailable: 当前形态技能返回 true，其他形态技能返回 false', () => {
      // humanoid skills: druid_wrath / druid_moonfire / druid_thorns / druid_rejuvenation ...
      expect(store.isSkillAvailable('druid_rejuvenation')).toBe(true);
      expect(store.isSkillAvailable('druid_barkskin')).toBe(false); // bear skill
    });

    it('getSkills: 初始返回人形形态技能列表', () => {
      const skills = store.getSkills();
      expect(skills).toEqual(
        expect.arrayContaining(['druid_wrath', 'druid_moonfire', 'druid_rejuvenation', 'druid_lifebloom'])
      );
    });

    it('getSkills: 切换到 bear 后返回熊形态技能', () => {
      store.formState.currentForm = 'bear';
      const skills = store.getSkills();
      expect(skills).toEqual(
        expect.arrayContaining(['druid_feral_charge', 'druid_barkskin', 'druid_berserking_regeneration'])
      );
    });

    it('calculateHealAmount: 返回 ceil(maxHp * 0.10)', () => {
      expect(store.calculateHealAmount('bear')).toBe(10); // ceil(100 * 0.10) = 10
      mocks.characterStore.maxHp = 105;
      expect(store.calculateHealAmount('cat')).toBe(11); // ceil(105 * 0.10) = 11
    });
  });

  // ============================================================
  // 操作：switchTo / tickCooldownEnd
  // ============================================================

  describe('switchTo', () => {
    it('成功切换形态并调用 receiveHeal', async () => {
      const result = await store.switchTo('bear');
      expect(result.success).toBe(true);
      // P20-002：成功返回值携带形态中文名，供战斗日志与 UI 提示
      expect(result.formName).toBe('熊形态');
      expect(store.currentForm).toBe('bear');
      expect(store.formState.cooldownRemaining).toBe(FORM_SWITCH_CONFIG.cooldownTurns);
      expect(mocks.characterStore.receiveHeal).toHaveBeenCalledWith(10);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalled();
    });

    // P21-040：治疗基数为不含形态 HP 倍率的基础上限（原用有效上限，熊形态切走按 1.3 倍算）
    it('治疗量只由基础上限决定，与形态 HP 倍率无关（连续切换每档恒为基础上限的 10%）', async () => {
      mocks.characterStore.maxHp = 100;
      expect((await store.switchTo('bear')).success).toBe(true);
      expect(mocks.characterStore.receiveHeal).toHaveBeenLastCalledWith(10);
      // 熊形态 +30% HP 生效中再切走：仍是基础上限的 10%，不随来源形态上浮
      store.tickCooldownEnd();
      store.tickCooldownEnd();
      expect((await store.switchTo('cat')).success).toBe(true);
      expect(mocks.characterStore.receiveHeal).toHaveBeenLastCalledWith(10);
    });

    it('P21-040：日志按实际到账的治疗量写（封顶削减时不再虚报申请量）', async () => {
      // 申请 10 点，实际只落地 4 点（受有效上限/血量封顶）
      mocks.characterStore.receiveHeal.mockResolvedValueOnce(4);
      expect((await store.switchTo('bear')).success).toBe(true);
      expect(mocks.characterStore.receiveHeal).toHaveBeenCalledWith(10);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: '切换为熊形态，恢复 4 点生命' })
      );
    });

    it('P21-040：满血切换（实际治疗 0）不再写「恢复 0 点生命」', async () => {
      mocks.characterStore.receiveHeal.mockResolvedValueOnce(0);
      expect((await store.switchTo('bear')).success).toBe(true);
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({ message: '切换为熊形态' })
      );
    });

    it('切换为相同形态返回失败及原因', async () => {
      const result = await store.switchTo('humanoid');
      expect(result.success).toBe(false);
      expect(result.reason).toContain('已处于该形态');
    });

    it('冷却中切换返回失败及原因', async () => {
      store.formState.cooldownRemaining = 2;
      const result = await store.switchTo('bear');
      expect(result.success).toBe(false);
      expect(result.reason).toContain('冷却中');
    });

    it('receiveHeal 失败时不阻断切换流程', async () => {
      mocks.characterStore.receiveHeal.mockRejectedValueOnce(new Error('DB error'));
      const result = await store.switchTo('cat');
      expect(result.success).toBe(true);
      expect(result.formName).toBe('猎豹形态');
      expect(store.currentForm).toBe('cat');
    });

    // P20-002 核心防线：冷却 0→2 堵住「熊↔猎豹来回切换每回合白拿 10% 治疗」的刷治疗漏洞
    it('防刷治疗：切换成功后立即再切换被冷却拒绝且不产生治疗', async () => {
      const first = await store.switchTo('bear');
      expect(first.success).toBe(true);
      expect(mocks.characterStore.receiveHeal).toHaveBeenCalledTimes(1);

      // 冷却期内（2 玩家回合）熊→猎豹必须被拒绝：不产生治疗、形态不变
      const second = await store.switchTo('cat');
      expect(second.success).toBe(false);
      expect(second.reason).toContain('冷却中');
      expect(mocks.characterStore.receiveHeal).toHaveBeenCalledTimes(1);
      expect(store.currentForm).toBe('bear');

      // 冷却以玩家回合为计时单位：tick 2 次后恢复可切换
      store.tickCooldownEnd();
      store.tickCooldownEnd();
      expect(store.formState.cooldownRemaining).toBe(0);
      const third = await store.switchTo('cat');
      expect(third.success).toBe(true);
      expect(mocks.characterStore.receiveHeal).toHaveBeenCalledTimes(2);
    });
  });

  describe('tickCooldownEnd', () => {
    it('冷却大于 0 时减少 1', () => {
      store.formState.cooldownRemaining = 2;
      store.tickCooldownEnd();
      expect(store.formState.cooldownRemaining).toBe(1);
    });

    it('冷却为 0 时保持不变', () => {
      store.formState.cooldownRemaining = 0;
      store.tickCooldownEnd();
      expect(store.formState.cooldownRemaining).toBe(0);
    });
  });

  // ============================================================
  // P20-002：加成应用/回退双向对称与复位闭环
  // switchTo 与 reset 共用 applyFormStatDelta（splitFormStatDelta 分流），
  // 任意切换序列的净效果恒等于「当前形态的形态加成」，回 humanoid 必为 0。
  // ============================================================

  describe('P20-002：加成双向对称与复位闭环', () => {
    /** 账本型 formCtx：applyBonus/removeBonus 真实加减六维（模拟 character store 的真实账本行为） */
    function createLedgerCtx() {
      const ledger: Record<string, number> = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
      const ctx = {
        baseMaxHp: 100,
        // P21-040：返回实际治疗增量（全额落地）
        receiveHeal: vi.fn((amount: number) => Promise.resolve(amount)),
        applyBonus: vi.fn(async (delta: Partial<Stats>) => {
          for (const k of Object.keys(delta) as Array<keyof Stats>) ledger[k] += delta[k] || 0;
        }),
        removeBonus: vi.fn(async (delta: Partial<Stats>) => {
          for (const k of Object.keys(delta) as Array<keyof Stats>) ledger[k] -= delta[k] || 0;
        }),
        setFormHpMultiplier: vi.fn(),
        addLogEntry: vi.fn(),
      };
      return { ctx, ledger };
    }

    /** 清掉 2 回合切换冷却（模拟两个玩家回合推进，冷却以玩家回合为计时单位） */
    function clearFormCooldown() {
      store.tickCooldownEnd();
      store.tickCooldownEnd();
    }

    it('humanoid→熊→猎豹→枭兽→humanoid 后账本六维逐项回原值（连续切换不漂移）', async () => {
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);

      // 熊形态加成：str+5 con+8 dex-3 int-5 wis-3（含负项，正是原 reset 漏处理的一侧）
      expect((await store.switchTo('bear')).success).toBe(true);
      expect(ledger).toMatchObject({ str: 5, con: 8, dex: -3, int: -5, wis: -3 });
      clearFormCooldown();
      // 净效果切换为猎豹加成：str+3 dex+8 con-2 int-5 wis-3
      expect((await store.switchTo('cat')).success).toBe(true);
      expect(ledger).toMatchObject({ str: 3, dex: 8, con: -2, int: -5, wis: -3 });
      clearFormCooldown();
      expect((await store.switchTo('moonkin')).success).toBe(true);
      clearFormCooldown();
      expect((await store.switchTo('humanoid')).success).toBe(true);

      for (const key of Object.keys(ledger)) {
        expect(ledger[key]).toBe(0);
      }
    });

    it('熊形态直接 reset：负项一侧同步回零（原 reset 漏处理该侧，本用例在旧实现下必失败）', async () => {
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);

      expect((await store.switchTo('bear')).success).toBe(true);
      expect(ledger).toMatchObject({ str: 5, con: 8, dex: -3, int: -5, wis: -3 });

      await store.reset();

      expect(store.currentForm).toBe('humanoid');
      expect(ctx.setFormHpMultiplier).toHaveBeenLastCalledWith(1);
      // 旧实现只回退正差值一侧：str/con 残留 +5/+8、dex/int/wis 反被多扣至 -6/-10/-6
      for (const key of Object.keys(ledger)) {
        expect(ledger[key]).toBe(0);
      }
    });

    it('枭兽形态 reset：HP 倍率回 1.0 且属性无残留', async () => {
      const { ctx, ledger } = createLedgerCtx();
      setFormContext(ctx);

      expect((await store.switchTo('moonkin')).success).toBe(true);
      await store.reset();

      expect(store.hpMultiplier).toBe(1.0);
      expect(ctx.setFormHpMultiplier).toHaveBeenLastCalledWith(1);
      for (const key of Object.keys(ledger)) {
        expect(ledger[key]).toBe(0);
      }
    });
  });
});
