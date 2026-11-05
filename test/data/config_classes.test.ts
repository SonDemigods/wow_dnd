/**
 * @fileoverview 职业数据配置单元测试（P17-025）
 *
 * 覆盖 `config_classes` 的普攻伤害类型明示契约：
 * 1. 全部职业显式声明 `attackType`，值域合法（'physical' | 'magical'）
 * 2. 法系职业（牧师/萨满/法师/术士/德鲁伊/龙脉术士）声明 'magical'，
 *    其余职业声明 'physical'——普攻伤害类型口径与敌人 attackType（P3-95）一致
 *
 * 违例收集后一次性断言，便于批量调参时定位全部问题。
 */
import { describe, it, expect } from 'vitest';
import { CLASSES } from '@/data/config_classes';

/** 法系职业（普攻走魔法攻击 vs 魔法防御） */
const MAGICAL_CLASSES = ['priest', 'shaman', 'mage', 'warlock', 'druid', 'evoker'];

describe('config_classes - 职业普攻伤害类型明示（P17-025）', () => {
  it('全部职业显式声明 attackType，值域合法', () => {
    const violations = CLASSES
      .filter(c => c.attackType !== 'physical' && c.attackType !== 'magical')
      .map(c => `${c.id}: ${String(c.attackType)}`);
    expect(violations.join('\n')).toBe('');
  });

  it('法系职业声明 magical，其余职业声明 physical', () => {
    const violations = CLASSES
      .filter(c => (MAGICAL_CLASSES.includes(c.id)
        ? c.attackType !== 'magical'
        : c.attackType !== 'physical'))
      .map(c => `${c.id}: ${String(c.attackType)}`);
    expect(violations.join('\n')).toBe('');
  });
});
