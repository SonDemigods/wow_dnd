/**
 * @fileoverview admin 数值字段收口转换与表元信息单元测试（P17-030）
 *
 * 覆盖：
 * 1. CONFIG_TABLES（types）—— key/dbTable 唯一性与非空
 * 2. getNumericFieldNames —— 未知表兜底、已知表返回字符串字段列表
 * 3. coerceNumberFields —— 字符串数值转换、NaN/空串拒绝、非字符串透传、入参不可变
 */
import { describe, it, expect } from 'vitest';
import { getNumericFieldNames, coerceNumberFields } from '@/modules/admin/schema';
import { CONFIG_TABLES } from '@/modules/admin/types';

describe('admin/schema - 数值字段收口转换（P17-030）', () => {
  describe('CONFIG_TABLES 表元信息', () => {
    it('key 与 dbTable 均唯一且非空', () => {
      const keys = CONFIG_TABLES.map(t => t.key);
      const tables = CONFIG_TABLES.map(t => t.dbTable);
      expect(new Set(keys).size).toBe(keys.length);
      expect(new Set(tables).size).toBe(tables.length);
      for (const meta of CONFIG_TABLES) {
        expect(meta.key.length).toBeGreaterThan(0);
        expect(meta.dbTable.length).toBeGreaterThan(0);
        expect(meta.label.length).toBeGreaterThan(0);
      }
    });
  });

  describe('getNumericFieldNames', () => {
    it('未知表返回空数组', () => {
      expect(getNumericFieldNames('nonexistent_table')).toEqual([]);
    });

    it('已知表返回字符串字段名列表', () => {
      const fields = getNumericFieldNames('config_mobs');
      expect(Array.isArray(fields)).toBe(true);
      for (const f of fields) {
        expect(typeof f).toBe('string');
      }
    });
  });

  describe('coerceNumberFields', () => {
    it('无 number 字段的表原样透传', () => {
      const record = { a: '1', b: true };
      const result = coerceNumberFields('nonexistent_table', record);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record).toEqual(record);
      }
    });

    it('字符串数值转换为数字', () => {
      const fields = getNumericFieldNames('config_mobs');
      expect(fields.length).toBeGreaterThan(0);
      const record: Record<string, unknown> = {};
      for (const f of fields) record[f] = '10';

      const result = coerceNumberFields('config_mobs', record);

      expect(result.ok).toBe(true);
      if (result.ok) {
        for (const f of fields) {
          expect(result.record[f]).toBe(10);
        }
      }
    });

    it('空串与非数值字符串拒绝写入并附中文原因', () => {
      const fields = getNumericFieldNames('config_mobs');
      expect(fields.length).toBeGreaterThan(0);

      const emptyRecord: Record<string, unknown> = { [fields[0]]: '' };
      const emptyResult = coerceNumberFields('config_mobs', emptyRecord);
      expect(emptyResult.ok).toBe(false);
      if (!emptyResult.ok) {
        expect(emptyResult.reason).toContain(fields[0]);
      }

      const badRecord: Record<string, unknown> = { [fields[0]]: 'abc' };
      const badResult = coerceNumberFields('config_mobs', badRecord);
      expect(badResult.ok).toBe(false);
    });

    it('非字符串值（number/null/boolean）原样保留', () => {
      const fields = getNumericFieldNames('config_mobs');
      expect(fields.length).toBeGreaterThan(0);
      const record: Record<string, unknown> = {
        [fields[0]]: 42,
        [fields[1] ?? fields[0]]: null,
        flag: true,
      };

      const result = coerceNumberFields('config_mobs', record);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record[fields[0]]).toBe(42);
        expect(result.record.flag).toBe(true);
      }
    });

    it('返回浅拷贝，不修改入参对象', () => {
      const fields = getNumericFieldNames('config_mobs');
      expect(fields.length).toBeGreaterThan(0);
      const record: Record<string, unknown> = { [fields[0]]: '5' };

      const result = coerceNumberFields('config_mobs', record);

      expect(record[fields[0]]).toBe('5');
      if (result.ok) {
        expect(result.record[fields[0]]).toBe(5);
        expect(result.record).not.toBe(record);
      }
    });
  });
});
