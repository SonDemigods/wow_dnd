/**
 * @fileoverview item/descriptors 单元测试
 *
 * 覆盖：
 * 1. formatStatBonus：属性加成格式化（正负/零/空/顺序）
 * 2. describeEffect：各效果类型描述 + 未注册降级
 * 3. describeSetProgress：套装进度描述（含/不含名称解析器、已激活/下一档）
 * 4. getRarityName / getStatName
 *    （P20-032③：describeItem 为零调用且泄漏内部 ID 的死 API，实现与用例均已删除）
 */
import { describe, it, expect } from 'vitest';
import {
  formatStatBonus,
  formatBonus,
  describeEffect,
  describeSetProgress,
  describeSetBonusEffect,
  getRarityName,
  getStatName,
  type ItemNameResolver
} from '@/modules/item/descriptors';
import type { SetProgress } from '@/modules/equipment/setService';
import type { SetBonusEffect } from '@/modules/equipment/setTypes';
import type { ItemEffect } from '@/modules/inventory/types';

// P20-032③：随 describeItem 删除，本文件不再需要 Item 夹具（makeConsumable /
// makeMaterial / makeEquipment）；describeEffect 等用例直接用字面量构造入参。

// ==================== formatStatBonus ====================

describe('formatStatBonus 属性加成格式化', () => {
  it('正数带 + 前缀', () => {
    expect(formatStatBonus({ str: 5, con: 3 })).toEqual(['力量 +5', '体质 +3']);
  });

  it('负数直接显示', () => {
    expect(formatStatBonus({ str: -2 })).toEqual(['力量 -2']);
  });

  it('零值属性被过滤', () => {
    expect(formatStatBonus({ str: 5, dex: 0 })).toEqual(['力量 +5']);
  });

  it('空对象返回空数组', () => {
    expect(formatStatBonus({})).toEqual([]);
  });

  it('按固定顺序输出（str/dex/con/int/wis/cha）', () => {
    const lines = formatStatBonus({ cha: 1, str: 2, int: 3 });
    expect(lines).toEqual(['力量 +2', '智力 +3', '魅力 +1']);
  });

  it('formatBonus 是 formatStatBonus 的别名', () => {
    expect(formatBonus({ str: 5 })).toEqual(formatStatBonus({ str: 5 }));
  });
});

// ==================== describeEffect ====================

describe('describeEffect 效果描述', () => {
  it('health_restore', () => {
    expect(describeEffect({ type: 'health_restore', value: 50 } as ItemEffect)).toBe('恢复 50 点生命值');
  });

  it('mana_restore', () => {
    expect(describeEffect({ type: 'mana_restore', value: 30 } as ItemEffect)).toBe('恢复 30 点法力值');
  });

  it('physical_damage', () => {
    expect(describeEffect({ type: 'physical_damage', value: 10 } as ItemEffect)).toBe('造成 10 点物理伤害');
  });

  it('magic_damage', () => {
    expect(describeEffect({ type: 'magic_damage', value: 20 } as ItemEffect)).toBe('造成 20 点法术伤害');
  });

  it('stat 多属性用顿号连接', () => {
    expect(describeEffect({ type: 'stat', value: { str: 5, con: 3 } } as ItemEffect)).toBe('力量 +5，体质 +3');
  });

  it('未注册的效果类型降级为 type: value', () => {
    expect(describeEffect({ type: 'unknown_effect', value: 7 } as unknown as ItemEffect)).toBe('unknown_effect: 7');
  });
});

// ==================== describeItem（P20-032③ 已删除） ====================
//
// 原 `describeItem 物品描述` 用例组（8 例）随死 API 一并删除：`describeItem` 生产代码
// 零调用方（各弹窗用 getRarityName / getStatName / describeEffect 自行拼装），
// 且其中两例把内部 ID 泄漏当成了契约——
//   expect(lines).toContain('职业限制：warrior、paladin')
//   expect(lines).toContain('所属套装：warrior_might')
// 即 UI 一旦接入就会显示英文职业 ID 与套装 ID。保留这类用例等于把缺陷固化为契约，
// 故随实现一起删除；描述层的其余出口（formatStatBonus / describeEffect /
// describeSetBonusEffect / describeSetProgress / getRarityName / getStatName）用例保留。

// ==================== describeSetBonusEffect ====================

describe('describeSetBonusEffect', () => {
  it('使用 description 字段', () => {
    const b: SetBonusEffect = { kind: 'stat', stat: 'str', value: 5, description: '力量 +5' };
    expect(describeSetBonusEffect(b)).toBe('力量 +5');
  });
});

// ==================== describeSetProgress ====================

describe('describeSetProgress 套装进度描述', () => {
  function makeProgress(o: Partial<SetProgress> = {}): SetProgress {
    return {
      setId: 's1',
      setName: '测试套',
      category: 'armor_set',
      totalPieces: 2,
      equippedPieces: 0,
      activeTiers: [],
      nextTier: {
        requiredPieces: 2,
        bonuses: [{ kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' }],
      },
      partsStatus: [
        { spec: { slot: 'helm', subtype: 'helm' }, equipped: false, itemId: null },
        { spec: { slot: 'chest', subtype: 'chest' }, equipped: false, itemId: null },
      ],
      ...o,
    };
  }

  it('未穿戴：首行 + 各部件 ○ + 下一档提示', () => {
    const lines = describeSetProgress(makeProgress());
    expect(lines[0]).toBe('测试套（0/2 件）');
    expect(lines).toContain('  ○ 头部');
    expect(lines).toContain('  ○ 胸部');
    expect(lines).toContain('  [还需 2 件] 2件：力量 +5');
  });

  it('已穿戴 2 件：✓ 部件 + 已激活档位，无下一档', () => {
    const progress = makeProgress({
      equippedPieces: 2,
      activeTiers: [{
        requiredPieces: 2,
        bonuses: [{ kind: 'stat', stat: 'str', value: 5, description: '2件：力量 +5' }],
      }],
      nextTier: null,
      partsStatus: [
        { spec: { slot: 'helm', subtype: 'helm' }, equipped: true, itemId: 'h1' },
        { spec: { slot: 'chest', subtype: 'chest' }, equipped: true, itemId: 'c1' },
      ],
    });
    const lines = describeSetProgress(progress);
    expect(lines[0]).toBe('测试套（2/2 件）');
    expect(lines).toContain('  ✓ 头部');
    expect(lines).toContain('  ✓ 胸部');
    expect(lines).toContain('  [已激活 2件] 2件：力量 +5');
    expect(lines.some(l => l.includes('还需'))).toBe(false);
  });

  it('提供名称解析器时部件行展示装备名', () => {
    const progress = makeProgress({
      equippedPieces: 1,
      partsStatus: [
        { spec: { slot: 'helm', subtype: 'helm' }, equipped: true, itemId: 'h1' },
        { spec: { slot: 'chest', subtype: 'chest' }, equipped: false, itemId: null },
      ],
    });
    const resolver: ItemNameResolver = (id) => (id === 'h1' ? '钢铁头盔' : undefined);
    const lines = describeSetProgress(progress, resolver);
    expect(lines).toContain('  ✓ 头部：钢铁头盔');
    // 未穿戴的部件不展示装备名
    expect(lines).toContain('  ○ 胸部');
  });

  it('未提供名称解析器时部件行仅展示槽位名', () => {
    const progress = makeProgress({
      equippedPieces: 1,
      partsStatus: [
        { spec: { slot: 'helm', subtype: 'helm' }, equipped: true, itemId: 'h1' },
      ],
    });
    const lines = describeSetProgress(progress);
    expect(lines).toContain('  ✓ 头部');
    // 不含 "：装备名"
    expect(lines.some(l => l.includes('头部：'))).toBe(false);
  });
});

// ==================== getRarityName / getStatName ====================

describe('getRarityName / getStatName', () => {
  it('getRarityName 返回稀有度中文名', () => {
    expect(getRarityName('common')).toBe('普通');
    expect(getRarityName('rare')).toBe('稀有');
    expect(getRarityName('legendary')).toBe('传说');
  });

  it('getStatName 返回属性中文名', () => {
    expect(getStatName('str')).toBe('力量');
    expect(getStatName('wis')).toBe('感知');
  });
});
