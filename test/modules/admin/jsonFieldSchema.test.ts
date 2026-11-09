/**
 * @fileoverview jsonFieldSchema 后台 JSON 取值门禁单元测试（纯函数）
 *
 * 覆盖 P19-032：路径式枚举 / 正则校验的定位与文案。
 * 重点验证「写错即静默丢弃」的效果类型能被拦下，且路径不匹配 / 字段缺失时不误报。
 */
import { describe, it, expect } from 'vitest';
import { validateJsonEnums, validateJsonPatterns } from '@/modules/admin/jsonFieldSchema';

describe('jsonFieldSchema 后台 JSON 取值门禁', () => {
  describe('validateJsonEnums', () => {
    const schema = { 'talents[].effects[].type': ['stat_bonus', 'proc', 'active_unlock'] };

    it('全部合法时返回空串', () => {
      const parsed = { talents: [{ effects: [{ type: 'stat_bonus' }, { type: 'proc' }] }] };
      expect(validateJsonEnums(parsed, schema)).toBe('');
    });

    it('非法取值给出「定位 + 非法值 + 允许值」三段信息', () => {
      const parsed = { talents: [{ effects: [{ type: 'damage_mulitplier' }] }] };
      const msg = validateJsonEnums(parsed, schema);
      expect(msg).toContain('talents[0].effects[0].type');
      expect(msg).toContain('damage_mulitplier');
      expect(msg).toContain('stat_bonus');
    });

    it('字段缺失时跳过（必填由表单 required 负责，门禁不误报）', () => {
      const parsed = { talents: [{ id: 't1' }, { effects: [{ valuePerRank: 3 }] }] };
      expect(validateJsonEnums(parsed, schema)).toBe('');
    });

    it('路径不存在于数据时跳过', () => {
      expect(validateJsonEnums({ talents: [] }, schema)).toBe('');
      expect(validateJsonEnums({}, schema)).toBe('');
      expect(validateJsonEnums(null, schema)).toBe('');
    });

    it('取值非字符串时报错', () => {
      const parsed = { talents: [{ effects: [{ type: 123 }] }] };
      expect(validateJsonEnums(parsed, schema)).toContain('必须为字符串');
    });

    it('结构不符（effects 非数组）时跳过而不抛异常', () => {
      expect(validateJsonEnums({ talents: [{ effects: 'oops' }] }, schema)).toBe('');
    });

    it('违规超过 5 条时汇总总数', () => {
      const parsed = {
        talents: Array.from({ length: 7 }, (_, i) => ({ effects: [{ type: `bad_${i}` }] })),
      };
      const msg = validateJsonEnums(parsed, schema);
      expect(msg).toContain('等共 7 处');
    });
  });

  describe('validateJsonPatterns', () => {
    const schema = { 'talents[].effects[].stat': '^(str|dex|con|int|wis|cha|[A-Za-z]+_max)$' };

    it('Stats 键与资源上限键（xxx_max）均合法', () => {
      const parsed = {
        talents: [{ effects: [{ stat: 'str' }, { stat: 'rage_max' }, { stat: 'mana_max' }] }],
      };
      expect(validateJsonPatterns(parsed, schema)).toBe('');
    });

    it('拼错的 stat 被拦下并指认定位', () => {
      const parsed = { talents: [{ effects: [{ stat: 'strg' }] }] };
      const msg = validateJsonPatterns(parsed, schema);
      expect(msg).toContain('talents[0].effects[0].stat');
      expect(msg).toContain('strg');
    });
  });
});
