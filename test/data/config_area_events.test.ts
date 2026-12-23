/**
 * @fileoverview 区域专属事件池回归测试（P17-027 随机事件池扩充）
 *
 * 验证区域专属事件数据的完整性与文案-效果一致性，防止两类问题回归：
 * 1. 事件池过薄/主题归并错位（原 46 区归并为 3 类 ×2 模板，探索重复感强）
 * 2. 文案与效果错配（原文案声称扣血/扣蓝但 effect 仅发经验/金币）
 */
import { describe, it, expect } from 'vitest';
import { AREA_EVENT_TEMPLATES, getAreaEventTemplates } from '@/data/config_area_events';
import { AREA_THEME_MAP } from '@/config/exploration';
import type { RandomEventEffectType } from '@/modules/exploration/types';

/** 合法效果类型全集（与 effectHandlers 注册表一致） */
const VALID_EFFECT_TYPES: RandomEventEffectType[] = ['heal', 'mana', 'exp', 'damage', 'mpLoss', 'gold'];

/** 效果类型 → 文案方向关键词（P17-027 文案-效果对齐口径） */
const EFFECT_KEYWORD: Record<RandomEventEffectType, string> = {
  heal: '恢复',
  mana: '恢复',
  exp: '获得',
  gold: '获得',
  damage: '受到',
  mpLoss: '损失',
};

describe('区域专属事件池（P17-027）', () => {
  it('事件池键集合与 AREA_THEME_MAP 主题集合一致（防新增主题漏配事件）', () => {
    const themes = new Set(Object.values(AREA_THEME_MAP).map(t => t.theme));
    const poolKeys = new Set(Object.keys(AREA_EVENT_TEMPLATES));
    expect([...poolKeys].sort()).toEqual([...themes].sort());
  });

  it('每个主题至少 3 条专属事件模板且文案互不重复', () => {
    const violations: string[] = [];
    for (const [theme, templates] of Object.entries(AREA_EVENT_TEMPLATES)) {
      if (templates.length < 3) {
        violations.push(`主题 ${theme}: 模板数 ${templates.length} < 3`);
      }
      const messages = new Set(templates.map(t => t(5).message));
      if (messages.size !== templates.length) {
        violations.push(`主题 ${theme}: 存在重复文案`);
      }
    }
    expect(violations.join('\n')).toBe('');
  });

  it('每条模板效果类型合法、数值正整数且随等级缩放', () => {
    const violations: string[] = [];
    for (const [theme, templates] of Object.entries(AREA_EVENT_TEMPLATES)) {
      templates.forEach((template, i) => {
        const low = template(1);
        const high = template(20);
        if (!VALID_EFFECT_TYPES.includes(low.effect.type)) {
          violations.push(`${theme}[${i}]: 非法效果类型 ${low.effect.type}`);
        }
        if (!Number.isInteger(low.effect.amount) || low.effect.amount <= 0) {
          violations.push(`${theme}[${i}]: 数值非法 ${low.effect.amount}`);
        }
        if (high.effect.amount <= low.effect.amount) {
          violations.push(`${theme}[${i}]: 数值未随等级增长`);
        }
      });
    }
    expect(violations.join('\n')).toBe('');
  });

  it('文案与效果对齐：关键词匹配效果方向且嵌入结算数值', () => {
    const violations: string[] = [];
    for (const [theme, templates] of Object.entries(AREA_EVENT_TEMPLATES)) {
      templates.forEach((template, i) => {
        const result = template(5);
        const keyword = EFFECT_KEYWORD[result.effect.type];
        if (!result.message.includes(keyword)) {
          violations.push(`${theme}[${i}]: ${result.effect.type} 文案缺少「${keyword}」→ ${result.message}`);
        }
        if (!result.message.includes(String(result.effect.amount))) {
          violations.push(`${theme}[${i}]: 文案未嵌入结算数值 → ${result.message}`);
        }
        if (!result.icon) {
          violations.push(`${theme}[${i}]: 图标为空`);
        }
      });
    }
    expect(violations.join('\n')).toBe('');
  });

  it('AREA_THEME_MAP 中每个区域都能取到非空事件池', () => {
    const violations: string[] = [];
    for (const locationId of Object.keys(AREA_THEME_MAP)) {
      const templates = getAreaEventTemplates(locationId);
      if (templates.length === 0) {
        violations.push(`区域 ${locationId}: 事件池为空`);
      }
    }
    expect(violations.join('\n')).toBe('');
  });

  it('未知区域返回空数组（回退通用事件）', () => {
    expect(getAreaEventTemplates('not_exists_zone')).toEqual([]);
  });
});
