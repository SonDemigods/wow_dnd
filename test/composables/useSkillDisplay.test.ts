/**
 * @fileoverview useSkillDisplay Composable 单元测试
 *
 * 覆盖 useSkillDisplay 的 6 个纯函数：
 * 1. getSkillTypeName / getSkillTypeIcon / getTargetTypeName / getEffectTypeName
 *    名称与图标映射（含已知 / 未知 / 空值边界）
 * 2. getSkillEffectText 详细描述文本（伤害 / 恢复 / buff / debuff / 未知）
 * 3. getSkillEffectBrief 紧凑描述（含 coefficient 拼接、buff/debuff 列表）
 *
 * 设计说明：
 *  - useSkillDisplay 为纯函数集合（无副作用、无状态、无外部依赖），无需 mock 任何模块。
 *  - 使用 makeSkill 工厂构造 Skill 对象，减少重复样板。
 *  - 对超出类型契约的边界用例（null effect、未知 effect.type），
 *    通过 `{ ...makeSkill(), ... } as Skill` 展开断言绕过字面量校验，避免使用 any。
 *  - 严格遵循 AAA 模式，每个 it 至少一个有意义的 expect。
 */
import { describe, it, expect } from 'vitest';
import { useSkillDisplay } from '@/composables/useSkillDisplay';
import { calculateSkillDamage, calculateBuffValue, type Skill } from '@/modules/skill';
import { useCombatStore } from '@/modules/combat/store';
import type { ResourceSystem } from '@/modules/combat/resources/types';
import { createTestPinia } from '../utils/setup';

/** 构造测试用 Skill 对象，默认为物理伤害技能（value=50） */
function makeSkill(o: Partial<Skill> = {}): Skill {
  return {
    id: 'skill_1',
    name: '测试技能',
    icon: 'ic',
    description: 'd',
    mpCost: 10,
    type: 'physical_damage',
    effect: { type: 'physical_damage', value: 50 },
    unlockLevel: 1,
    ...o,
  } as Skill;
}

describe('useSkillDisplay - 技能展示工具函数', () => {
  describe('getSkillTypeName 技能类型中文名', () => {
    const { getSkillTypeName } = useSkillDisplay();

    it.each([
      ['physical_damage', '物理伤害'],
      ['magic_damage', '魔法伤害'],
      ['health_restore', '生命恢复'],
      ['mana_restore', '法力恢复'],
      ['buff', '增益'],
      ['debuff', '减益'],
    ])('已知类型 %s 返回 %s', (type, expected) => {
      expect(getSkillTypeName(type)).toBe(expected);
    });

    it('未知类型返回原值', () => {
      expect(getSkillTypeName('unknown')).toBe('unknown');
    });

    it('空字符串返回空字符串', () => {
      expect(getSkillTypeName('')).toBe('');
    });
  });

  describe('getSkillTypeIcon 技能类型图标', () => {
    const { getSkillTypeIcon } = useSkillDisplay();

    it.each([
      ['physical_damage', 'game-icons:sword-clash'],
      ['magic_damage', 'game-icons:magic-swirl'],
      ['health_restore', 'game-icons:health-increase'],
      ['mana_restore', 'game-icons:magic-palm'],
      ['buff', 'game-icons:upgrade'],
      ['debuff', 'game-icons:armor-downgrade'],
    ])('已知类型 %s 返回 %s', (type, expected) => {
      expect(getSkillTypeIcon(type)).toBe(expected);
    });

    it('未知类型返回默认图标 sparkles', () => {
      expect(getSkillTypeIcon('unknown')).toBe('game-icons:sparkles');
    });

    it('空字符串返回默认图标', () => {
      expect(getSkillTypeIcon('')).toBe('game-icons:sparkles');
    });
  });

  describe('getTargetTypeName 目标类型中文名', () => {
    const { getTargetTypeName } = useSkillDisplay();

    it.each([
      ['single', '单体'],
      ['all_enemies', '多目标'],
      ['self', '自身'],
      ['ally', '友方'],
    ])('已知类型 %s 返回 %s', (type, expected) => {
      expect(getTargetTypeName(type)).toBe(expected);
    });

    it('未知类型返回原值', () => {
      expect(getTargetTypeName('unknown')).toBe('unknown');
    });
  });

  describe('getEffectTypeName 效果类型中文名', () => {
    const { getEffectTypeName } = useSkillDisplay();

    it.each([
      ['poison', '中毒'],
      ['burn', '灼烧'],
      ['stun', '眩晕'],
      ['freeze', '冰冻'],
      ['silence', '沉默'],
      ['shield', '护盾'],
      ['attack_up', '加攻'],
      ['attack_down', '降攻'],
      ['defense_up', '加防'],
      ['defense_down', '降防'],
      ['speed_up', '加速'],
      ['speed_down', '减速'],
      ['regen', '回复'],
      ['vulnerable', '易伤'],
    ])('已知效果 %s 返回 %s', (type, expected) => {
      expect(getEffectTypeName(type)).toBe(expected);
    });

    it('未知效果类型返回原值', () => {
      expect(getEffectTypeName('unknown_effect')).toBe('unknown_effect');
    });
  });

  describe('getSkillEffectText 详细描述文本', () => {
    const { getSkillEffectText } = useSkillDisplay();

    it('effect 为 undefined 时返回空字符串', () => {
      const skill = makeSkill({ effect: undefined });
      expect(getSkillEffectText(skill)).toBe('');
    });

    it('effect 为 null 时返回空字符串', () => {
      const skill = { ...makeSkill(), effect: null } as Skill;
      expect(getSkillEffectText(skill)).toBe('');
    });

    it('physical_damage 返回 造成 {value} 点伤害', () => {
      const skill = makeSkill({ effect: { type: 'physical_damage', value: 50 } });
      expect(getSkillEffectText(skill)).toBe('造成 50 点伤害');
    });

    it('physical_damage 传入 stats 时显示含属性加成的预估值', () => {
      const skill = makeSkill({ effect: { type: 'physical_damage', value: 50 } });
      // unlockLevel=1 → coefficient=0.50, statKey=str
      // floor(50 + 20 * 0.50) = 60
      expect(getSkillEffectText(skill, { str: 20, dex: 10, con: 10, int: 10, wis: 10, cha: 10 })).toBe('造成 60 点伤害');
    });

    it('magic_damage 返回 造成 {value} 点伤害', () => {
      const skill = makeSkill({ effect: { type: 'magic_damage', value: 80 } });
      expect(getSkillEffectText(skill)).toBe('造成 80 点伤害');
    });

    it('health_restore 返回 恢复 {value} 点生命值', () => {
      const skill = makeSkill({ effect: { type: 'health_restore', value: 30 } });
      expect(getSkillEffectText(skill)).toBe('恢复 30 点生命值');
    });

    it('health_restore 传入 stats 时显示含属性加成的预估值', () => {
      const skill = makeSkill({ type: 'health_restore', effect: { type: 'health_restore', value: 30 } });
      // unlockLevel=1 → coefficient=0.30, statKey=wis
      // floor(30 + 20 * 0.30) = 36
      expect(getSkillEffectText(skill, { str: 10, dex: 10, con: 10, int: 10, wis: 20, cha: 10 })).toBe('恢复 36 点生命值');
    });

    it('mana_restore 返回 恢复 {value} 点法力值', () => {
      const skill = makeSkill({ effect: { type: 'mana_restore', value: 20 } });
      expect(getSkillEffectText(skill)).toBe('恢复 20 点法力值');
    });

    it('buff 单个 shield 返回 护盾 +100 (3回合)', () => {
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs: [{ type: 'shield', value: 100, turns: 3 }],
      });
      expect(getSkillEffectText(skill)).toBe('护盾 +100 (3回合)');
    });

    it('buff 多个效果用全角逗号连接', () => {
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs: [
          { type: 'shield', value: 100, turns: 3 },
          { type: 'attack_up', value: 20, turns: 2 },
        ],
      });
      expect(getSkillEffectText(skill)).toBe('护盾 +100 (3回合)，攻击 +20 (2回合)');
    });

    it('debuff 单个 poison 返回 每回合中毒伤害 20 (5回合)', () => {
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'poison', value: 20, turns: 5 }],
      });
      expect(getSkillEffectText(skill)).toBe('每回合中毒伤害 20 (5回合)');
    });

    it('debuff stun（无 value 体现）返回 眩晕 (2回合)', () => {
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'stun', value: 0, turns: 2 }],
      });
      expect(getSkillEffectText(skill)).toBe('眩晕 (2回合)');
    });

    it('buff 未知 b.type 时走 || 回退返回原类型字符串', () => {
      // 触发 line 79 的 names[b.type] || b.type 后备分支
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs: [{ type: 'unknown_buff' as any, value: 10, turns: 3 }],
      });
      expect(getSkillEffectText(skill)).toBe('unknown_buff (3回合)');
    });

    it('debuff 未知 b.type 时走 || 回退返回原类型字符串', () => {
      // 触发 line 90 的 names[b.type] || b.type 后备分支
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'unknown_debuff' as any, value: 10, turns: 3 }],
      });
      expect(getSkillEffectText(skill)).toBe('unknown_debuff (3回合)');
    });

    /**
     * P20-023：局部富文案表只覆盖了部分 EffectType，原实现对未登记的**合法**类型
     * （vulnerable / taunt / thorn / defend_stance）直接透出英文 key，玩家在技能详情里看到英文变量。
     */
    it('P20-023：debuff 表未登记的合法类型回落中文名（vulnerable）', () => {
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'vulnerable', value: 15, turns: 2 }],
      });
      expect(getSkillEffectText(skill)).toBe('易伤 -15 (2回合)');
    });

    it('P20-023：标记型减益（taunt，value 为 0）回落中文名且不带「-0」', () => {
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'taunt', value: 0, turns: 1 }],
      });
      expect(getSkillEffectText(skill)).toBe('嘲讽 (1回合)');
    });

    it('P20-023：buff 表未登记的合法类型回落中文名（thorn / defend_stance）', () => {
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs: [
          { type: 'thorn', value: 8, turns: 3 },
          { type: 'defend_stance', value: 0, turns: 2 },
        ],
      });
      expect(getSkillEffectText(skill)).toBe('反伤 +8 (3回合)，防御姿态 (2回合)');
    });

    /**
     * P21-011：增益 / 减益数值原先直接输出配置原值，而施放侧走
     * `calculateBuffValue(b, 有效属性, skill.rank)`（属性加成 + 技能等级缩放）。
     */
    it('P21-011：传入 stats 时增益数值与 calculateBuffValue 同口径（含等级缩放）', () => {
      const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 20, cha: 10 };
      const buff = { type: 'attack_up', value: 12, turns: 2 };
      const skill = makeSkill({
        type: 'buff', effect: { type: 'buff', value: 0 }, rank: 3, buffs: [buff],
      });
      // 结算侧基准：floor(12 + 20×0.30) = 18 → ×skillRankMultiplier(3)=1.2 → floor 21.6 = 21
      expect(calculateBuffValue(buff, stats as never, 3)).toBe(21);
      expect(getSkillEffectText(skill, stats as never)).toBe('攻击 +21 (2回合)');
      // 战斗外拿不到属性 → 退回配置原值（与伤害 / 恢复分支的兜底一致）
      expect(getSkillEffectText(skill)).toBe('攻击 +12 (2回合)');
    });

    it('P21-011：减益数值同样走结算口径，标记型效果不做缩放', () => {
      const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 20, cha: 10 };
      const debuff = makeSkill({
        type: 'debuff', effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'attack_down', value: 12, turns: 2 }],
      });
      // floor(12 + 20×0.30) = 18，rank 缺省 1 → 不缩放
      expect(getSkillEffectText(debuff, stats as never)).toBe('攻击 -18 (2回合)');

      // 标记型（配置 value 为 0）即便传入属性也不得凭空长出数值
      const marker = makeSkill({
        type: 'debuff', effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'taunt', value: 0, turns: 1 }],
      });
      expect(getSkillEffectText(marker, stats as never)).toBe('嘲讽 (1回合)');
    });

    it('未知 effect.type 返回 ${value}', () => {
      const skill = { ...makeSkill(), effect: { type: 'unknown', value: 99 } } as Skill;
      expect(getSkillEffectText(skill)).toBe('99');
    });
  });

  describe('getSkillEffectBrief 紧凑描述', () => {
    const { getSkillEffectBrief } = useSkillDisplay();

    it('effect 为 undefined 返回空字符串', () => {
      const skill = makeSkill({ effect: undefined });
      expect(getSkillEffectBrief(skill)).toBe('');
    });

    it('physical_damage 无 coefficient 返回 物理伤害50', () => {
      const skill = makeSkill({ effect: { type: 'physical_damage', value: 50 } });
      expect(getSkillEffectBrief(skill)).toBe('物理伤害50');
    });

    it('physical_damage 有 coefficient 返回 物理伤害50（不显示系数）', () => {
      const skill = makeSkill({ effect: { type: 'physical_damage', value: 50, coefficient: 1.5 } });
      expect(getSkillEffectBrief(skill)).toBe('物理伤害50');
    });

    it('physical_damage 传入 stats 时显示含属性加成的预估值', () => {
      const skill = makeSkill({ effect: { type: 'physical_damage', value: 50 } });
      // unlockLevel=1 → coefficient=0.50, statKey=str
      // floor(50 + 20 * 0.50) = 60
      expect(getSkillEffectBrief(skill, { str: 20, dex: 10, con: 10, int: 10, wis: 10, cha: 10 })).toBe('物理伤害60');
    });

    it('magic_damage 无 coefficient 返回 魔法伤害80', () => {
      const skill = makeSkill({ effect: { type: 'magic_damage', value: 80 } });
      expect(getSkillEffectBrief(skill)).toBe('魔法伤害80');
    });

    it('health_restore 有 coefficient 返回 生命恢复30（不显示系数）', () => {
      const skill = makeSkill({ effect: { type: 'health_restore', value: 30, coefficient: 2 } });
      expect(getSkillEffectBrief(skill)).toBe('生命恢复30');
    });

    it('health_restore 传入 stats 时显示含属性加成的预估值', () => {
      const skill = makeSkill({ type: 'health_restore', effect: { type: 'health_restore', value: 30 } });
      // unlockLevel=1 → coefficient=0.30, statKey=wis
      // floor(30 + 20 * 0.30) = 36
      expect(getSkillEffectBrief(skill, { str: 10, dex: 10, con: 10, int: 10, wis: 20, cha: 10 })).toBe('生命恢复36');
    });

    it('mana_restore 无 coefficient 返回 法力恢复20', () => {
      const skill = makeSkill({ effect: { type: 'mana_restore', value: 20 } });
      expect(getSkillEffectBrief(skill)).toBe('法力恢复20');
    });

    it('buff 有单个 buffs 返回 增益:护盾', () => {
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs: [{ type: 'shield', value: 100, turns: 3 }],
      });
      expect(getSkillEffectBrief(skill)).toBe('增益:护盾');
    });

    it('buff 有多个 buffs 返回 增益:护盾/加攻', () => {
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs: [
          { type: 'shield', value: 100, turns: 3 },
          { type: 'attack_up', value: 20, turns: 2 },
        ],
      });
      expect(getSkillEffectBrief(skill)).toBe('增益:护盾/加攻');
    });

    it('buff 无 buffs 返回 增益', () => {
      const skill = makeSkill({
        type: 'buff',
        effect: { type: 'buff', value: 0 },
      });
      expect(getSkillEffectBrief(skill)).toBe('增益');
    });

    it('debuff 有 buffs 返回 减益:中毒', () => {
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
        buffs: [{ type: 'poison', value: 20, turns: 5 }],
      });
      expect(getSkillEffectBrief(skill)).toBe('减益:中毒');
    });

    it('debuff 无 buffs 返回 减益', () => {
      const skill = makeSkill({
        type: 'debuff',
        effect: { type: 'debuff', value: 0 },
      });
      expect(getSkillEffectBrief(skill)).toBe('减益');
    });

    it('未知 effect.type 返回空字符串', () => {
      const skill = { ...makeSkill(), effect: { type: 'unknown', value: 99 } } as Skill;
      expect(getSkillEffectBrief(skill)).toBe('');
    });
  });

  // P15-987 修复：终结技展示值必须与结算公式（base × consumedAmount × 倍率）同口径
  describe('P15-987 终结技展示缩放', () => {
    /** 终结技：base = 50 + str×coefficient(2)；倍率 3，副资源 combo_point */
    function makeFinisher(): Skill {
      return makeSkill({
        effect: { type: 'physical_damage', value: 50, coefficient: 2 },
        scalingResource: 'combo_point',
        scalingMultiplier: 3,
      });
    }

    /** 预设战斗资源系统中连击点数量（只构造读取所需的 type/currentValue） */
    function setupCombatResource(currentValue: number) {
      createTestPinia();
      const combatStore = useCombatStore();
      const fakeSys = { type: 'combo_point', currentValue } as ResourceSystem;
      combatStore.$patch((s) => {
        s.resourceSystems = [fakeSys];
      });
      return combatStore;
    }

    const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };

    it('P15-987：战斗内展示值=结算公式值（给定 consumedAmount 断言放大）', () => {
      // Arrange：连击点 5 点
      setupCombatResource(5);
      const skill = makeFinisher();
      const { getSkillEffectText, getSkillEffectBrief } = useSkillDisplay();
      // 结算口径基准：base=50+10×2=70 → floor(70×5×3)=1050
      const settled = calculateSkillDamage(skill, stats, 5);
      expect(settled).toBe(1050);

      // Act & Assert：详情文本与按钮简述均按结算口径放大，而非未缩放的 70
      expect(getSkillEffectText(skill, stats)).toBe(`造成 ${settled} 点伤害`);
      expect(getSkillEffectBrief(skill, stats)).toBe(`物理伤害${settled}`);
    });

    it('P15-987：战斗外（无战斗资源）维持未缩放 base 展示', () => {
      // Arrange：全新 pinia，resourceSystems 未初始化
      createTestPinia();
      const skill = makeFinisher();
      const { getSkillEffectText } = useSkillDisplay();

      // Act & Assert：与 calculateSkillDamage 未传 consumedAmount 的现行行为一致
      expect(getSkillEffectText(skill, stats)).toBe('造成 70 点伤害');
    });

    it('P15-987：非终结技不受影响，仍为未缩放 base', () => {
      // Arrange：无 scalingResource 的普通技能，即便战斗内有连击点资源
      setupCombatResource(5);
      const skill = makeSkill({ effect: { type: 'physical_damage', value: 50, coefficient: 2 } });
      const { getSkillEffectText } = useSkillDisplay();

      // Act & Assert：base=50+10×2=70，不随副资源缩放
      expect(getSkillEffectText(skill, stats)).toBe('造成 70 点伤害');
    });
  });
});
