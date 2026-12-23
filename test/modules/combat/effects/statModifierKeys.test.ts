/**
 * @fileoverview P21-005 回归测试：被动 `stat_modifier` 词条 key 单源登记表与各消费通道
 *
 * 缺陷原貌：被动表 32 条 `stat_modifier` 里有 15 条的 `stat` 没有任何消费方
 * （防御 / 闪避 / 治疗 / 法力四类），玩家侧表现为被动栏挂着、日志播「触发被动」，
 * 数值分毫未动。根因是消费方各自硬编码自己认识的几个 key，写了没人认识的 key
 * 既不报错也不告警。
 *
 * 本文件覆盖四件事：
 *  ① key 归一与白名单谓词（含 IndexedDB 历史别名 `physical_attack` / `physical_defense`）；
 *  ② 各通道提取函数的口径（倍率累加、百分点 ×100、非法值丢弃、按伤害类型取 key）；
 *  ③ 闪避合成 `resolvePlayerDodgeChance`（面板 + 词条单处合成、钳制 [0,1]）；
 *  ④ `validatePassiveStatKeys` 的 DEV 闸：现存数据不得有「无人消费」词条，
 *     「已登记未接线」集合必须恰好等于 { max_mana_multiplier }（新增死词条即测试失败）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  STAT_MOD_KEY,
  STAT_MOD_CONSUMER,
  STAT_MOD_UNWIRED,
  STAT_MOD_ALIAS,
  SUPPORTED_STAT_MOD_KEYS,
  normalizeStatModKey,
  isSupportedStatModKey,
  isModifierListStatModKey,
  extractDefenseStatMultiplier,
  extractDodgeChancePoints,
  extractHealBonusPoints,
  STAT_MOD_DISPLAY_NAMES,
  getStatModDisplayName,
} from '@/modules/combat/effects/statModifierKeys';
import type { StatModifierEntry } from '@/modules/combat/effects/pipeline';
import { resolvePlayerDodgeChance } from '@/modules/combat/composables/helpers/dodgeCalc';
import { validatePassiveStatKeys } from '@/data/validate';
import { CLASS_PASSIVES } from '@/data/config_class_passives';

function mods(...entries: Array<[string, number]>): StatModifierEntry[] {
  return entries.map(([stat, value]) => ({ stat, value }));
}

describe('normalizeStatModKey：历史别名归一（P21-005）', () => {
  it('存档里的旧写法归一为规范 key（被动表整行 seed 进 IndexedDB，改配置不回灌老存档）', () => {
    expect(normalizeStatModKey('physical_attack')).toBe(STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER);
    expect(normalizeStatModKey('physical_defense')).toBe(STAT_MOD_KEY.PHYSICAL_DEFENSE_MULTIPLIER);
  });

  it('规范 key / 未知 key / undefined 原样返回', () => {
    expect(normalizeStatModKey('crit_chance')).toBe('crit_chance');
    expect(normalizeStatModKey('nonsense_key')).toBe('nonsense_key');
    expect(normalizeStatModKey(undefined)).toBeUndefined();
  });

  it('别名只减不增：别名指向的规范 key 必须已在消费表内', () => {
    for (const alias of Object.keys(STAT_MOD_ALIAS)) {
      expect(STAT_MOD_CONSUMER[STAT_MOD_ALIAS[alias]]).toBeTypeOf('string');
      // 别名不得再套别名
      expect(STAT_MOD_ALIAS[STAT_MOD_ALIAS[alias]]).toBeUndefined();
    }
  });
});

describe('白名单谓词（P21-005）', () => {
  it('已登记 key 与别名均视为「已消费」，未登记 key 视为未消费', () => {
    expect(isSupportedStatModKey('dodge_chance')).toBe(true);
    expect(isSupportedStatModKey('physical_attack')).toBe(true);
    expect(isSupportedStatModKey('max_mana_multiplier')).toBe(false);
    expect(isSupportedStatModKey('max_hp')).toBe(false);
    expect(isSupportedStatModKey(undefined)).toBe(false);
  });

  it('mana_regen_percent 不进修正列表（触发时已瞬时结算），其余已登记 key 进列表', () => {
    expect(isModifierListStatModKey('mana_regen_percent')).toBe(false);
    expect(isModifierListStatModKey('physical_defense_multiplier')).toBe(true);
    expect(isModifierListStatModKey('physical_defense')).toBe(true); // 别名同权
    expect(isModifierListStatModKey('max_mana_multiplier')).toBe(false);
  });

  it('登记表键集与 SUPPORTED_STAT_MOD_KEYS 一致，且每条都写明消费方', () => {
    expect(SUPPORTED_STAT_MOD_KEYS).toEqual(Object.keys(STAT_MOD_CONSUMER));
    for (const key of SUPPORTED_STAT_MOD_KEYS) {
      expect(STAT_MOD_CONSUMER[key].length).toBeGreaterThan(0);
    }
  });
});

describe('extractDefenseStatMultiplier：防御词条按伤害类型取 key（P21-005）', () => {
  it('物理伤害只读物防词条、魔法伤害只读魔防词条', () => {
    const list = mods(['physical_defense_multiplier', 0.15], ['magic_defense_multiplier', 0.2]);
    expect(extractDefenseStatMultiplier(list, 'physical')).toBeCloseTo(1.15, 10);
    expect(extractDefenseStatMultiplier(list, 'magic')).toBeCloseTo(1.2, 10);
  });

  it('同类型多条词条累加为 1+Σvalue（多条来源共存时不互相覆盖）', () => {
    const list = mods(['physical_defense_multiplier', 0.1], ['physical_defense_multiplier', 0.15]);
    expect(extractDefenseStatMultiplier(list, 'physical')).toBeCloseTo(1.25, 10);
  });

  it('无词条 / 缺省入参 / 非正数 / 非有限值 → 中性倍率 1（受伤更多须由 vulnerable 表达）', () => {
    expect(extractDefenseStatMultiplier(undefined, 'physical')).toBe(1);
    expect(extractDefenseStatMultiplier([], 'physical')).toBe(1);
    expect(extractDefenseStatMultiplier(mods(['physical_defense_multiplier', 0]), 'physical')).toBe(1);
    expect(extractDefenseStatMultiplier(mods(['physical_defense_multiplier', -0.2]), 'physical')).toBe(1);
    expect(extractDefenseStatMultiplier(mods(['physical_defense_multiplier', Number.NaN]), 'physical')).toBe(1);
    expect(extractDefenseStatMultiplier(mods(['magic_defense_multiplier', Number.NaN]), 'physical')).toBe(1);
  });
});

describe('extractDodgeChancePoints / extractHealBonusPoints：百分点换算（P21-005）', () => {
  it('闪避词条 ×100 转百分点并与面板同口径（0.1 → 10 个百分点）', () => {
    expect(extractDodgeChancePoints(mods(['dodge_chance', 0.1]))).toBeCloseTo(10, 10);
    expect(extractDodgeChancePoints(mods(['dodge_chance', 0.1], ['dodge_chance', 0.05]))).toBeCloseTo(15, 10);
    expect(extractDodgeChancePoints(mods(['crit_chance', 0.5]))).toBe(0);
    expect(extractDodgeChancePoints(undefined)).toBe(0);
  });

  it('非有限的闪避值丢弃，不把整个加成变成 NaN', () => {
    const points = extractDodgeChancePoints(mods(['dodge_chance', Number.NaN], ['dodge_chance', 0.1]));
    expect(points).toBeCloseTo(10, 10);
  });

  it('治疗加成词条 ×100 转百分点（与套装 healBonus 同口径）', () => {
    expect(extractHealBonusPoints(mods(['heal_bonus_multiplier', 0.15]))).toBeCloseTo(15, 10);
    expect(extractHealBonusPoints(mods(['heal_bonus_multiplier', Number.NaN]))).toBe(0);
    expect(extractHealBonusPoints(undefined)).toBe(0);
  });

  it('真实配置条目能被各自通道读出（驱动条目确实接上了线）', () => {
    const fromData = (id: string): StatModifierEntry[] => {
      const p = CLASS_PASSIVES.find(x => x.id === id);
      if (!p || p.effect.type !== 'stat_modifier' || !p.effect.stat) {
        throw new Error(`被动 ${id} 不是 stat_modifier`);
      }
      return [{ stat: normalizeStatModKey(p.effect.stat)!, value: p.effect.value }];
    };
    // 盗贼闪避大师 +10% / 武僧醉拳大师 +12%
    expect(extractDodgeChancePoints(fromData('rogue_evasion'))).toBeCloseTo(10, 10);
    expect(extractDodgeChancePoints(fromData('monk_drunken_mastery'))).toBeCloseTo(12, 10);
    // 德鲁伊厚皮 +15% / 牧师暗影防护 +15%
    expect(extractDefenseStatMultiplier(fromData('druid_thick_hide'), 'physical')).toBeCloseTo(1.15, 10);
    expect(extractDefenseStatMultiplier(fromData('priest_shadow_protection'), 'magic')).toBeCloseTo(1.15, 10);
    // 牧师信仰 治疗加成 +15%
    expect(extractHealBonusPoints(fromData('priest_faith'))).toBeCloseTo(15, 10);
  });
});

describe('resolvePlayerDodgeChance：面板 + 词条单处合成（P21-005）', () => {
  it('面板百分点与词条百分点相加后转概率', () => {
    const attrs = { dodgeChance: 6 } as never;
    expect(resolvePlayerDodgeChance(attrs)).toBeCloseTo(0.06, 10);
    expect(resolvePlayerDodgeChance(attrs, mods(['dodge_chance', 0.15]))).toBeCloseTo(0.21, 10);
  });

  it('面板缺省 / NaN 时按 0 起步，不因词条缺省而崩', () => {
    expect(resolvePlayerDodgeChance({ } as never, mods(['dodge_chance', 0.1]))).toBeCloseTo(0.1, 10);
    expect(resolvePlayerDodgeChance({ dodgeChance: Number.NaN } as never)).toBe(0);
  });

  it('钳制到 [0,1]：越界不会把闪避变成必闪或从不闪', () => {
    expect(resolvePlayerDodgeChance({ dodgeChance: 95 } as never, mods(['dodge_chance', 0.5]))).toBe(1);
    expect(resolvePlayerDodgeChance({ dodgeChance: 5 } as never, mods(['dodge_chance', -0.5]))).toBe(0);
  });
});

describe('validatePassiveStatKeys：词条必须有消费方（P21-005 防回归闸）', () => {
  const spies = { error: vi.spyOn(console, 'error'), warn: vi.spyOn(console, 'warn'), log: vi.spyOn(console, 'log') };
  afterEach(() => {
    spies.error.mockClear();
    spies.warn.mockClear();
    spies.log.mockClear();
  });

  it('现存配置无任何「无人消费」词条，且已接线条数与数据实数一致', () => {
    const wired = validatePassiveStatKeys();
    expect(spies.error).not.toHaveBeenCalled();
    // 期望值直接从数据算：归一后落在消费表内的 stat_modifier 条数
    const expected = CLASS_PASSIVES.filter(p =>
      p.effect.type === 'stat_modifier'
      && isSupportedStatModKey(normalizeStatModKey(p.effect.stat))
    ).length;
    expect(wired).toBe(expected);
    expect(wired).toBeGreaterThan(0);
    // 一条 stat_modifier 都不许落到「既未接线也未登记」的空档里（那正是静默无效的形态）
    const lost = CLASS_PASSIVES.filter(p =>
      p.effect.type === 'stat_modifier'
      && !isSupportedStatModKey(normalizeStatModKey(p.effect.stat))
      && !Object.prototype.hasOwnProperty.call(STAT_MOD_UNWIRED, normalizeStatModKey(p.effect.stat) ?? '')
    ).map(p => `${p.id}:${p.effect.stat}`);
    expect(lost).toEqual([]);
  });

  it('「已登记未接线」集合恰好只有 max_mana_multiplier——新增死词条会让本用例失败', () => {
    expect(Object.keys(STAT_MOD_UNWIRED)).toEqual(['max_mana_multiplier']);
    validatePassiveStatKeys();
    const warned = spies.warn.mock.calls.map(c => String(c[0]));
    expect(warned.some(m => m.includes('1 处'))).toBe(true);
    expect(warned.some(m => m.includes('max_mana_multiplier') && m.includes('shaman_ancestral_knowledge'))).toBe(true);
  });

  it('新增一个无人认识的 key 会被判为错误（而不是静默无效）', () => {
    const fake = {
      id: 'fake_dead_key', classId: 'warrior', name: '测试词条', icon: 'x',
      description: 'x', level: 1, trigger: 'on_turn_start',
      effect: { type: 'stat_modifier', value: 0.1, stat: 'attack_power' },
    } as never;
    CLASS_PASSIVES.push(fake);
    try {
      validatePassiveStatKeys();
      expect(spies.error).toHaveBeenCalled();
      expect(String(spies.error.mock.calls.at(-1)?.[0])).toContain('attack_power');
    } finally {
      CLASS_PASSIVES.pop();
    }
  });
});

// ============================================================================
// 「战斗日志有英文变量」修复：词条中文名单源词表
// ============================================================================

describe('getStatModDisplayName 词条中文名单源', () => {
  it('中文名词表覆盖「已接线 ∪ 已登记未接线」全部 key 及 buff 词条 corruption_dot', () => {
    const requiredKeys = [
      ...Object.keys(STAT_MOD_CONSUMER),
      ...Object.keys(STAT_MOD_UNWIRED),
      'corruption_dot',
    ];
    const missing = requiredKeys.filter(k => STAT_MOD_DISPLAY_NAMES[k] === undefined);
    // 新增词条必须同步登记中文名，否则战斗日志会兜底显示「未知属性」丢可读性
    expect(missing).toEqual([]);
  });

  it('全部中文名不含英文字母（内部 key 不得借词表漏进日志）', () => {
    for (const [key, name] of Object.entries(STAT_MOD_DISPLAY_NAMES)) {
      expect(/[A-Za-z]/.test(name), `${key} 的中文名「${name}」含英文`).toBe(false);
    }
  });

  it('历史别名归一后同样取到中文名', () => {
    expect(getStatModDisplayName('physical_attack')).toBe('物理攻击');
    expect(getStatModDisplayName(STAT_MOD_KEY.PHYSICAL_ATTACK_MULTIPLIER)).toBe('物理攻击');
  });

  it('未登记 key / 缺省 stat 兜底「未知属性」，不回显英文原文', () => {
    expect(getStatModDisplayName('attack_power')).toBe('未知属性');
    expect(getStatModDisplayName(undefined)).toBe('未知属性');
  });
});
