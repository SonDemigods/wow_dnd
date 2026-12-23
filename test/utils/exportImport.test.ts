/**
 * @fileoverview exportData / importData 工具函数单元测试
 */
import { describe, it, expect, vi } from 'vitest';
import { exportJSON, exportCSV } from '@/utils/exportData';
import { parseJSON, parseCSV } from '@/utils/importData';

// Mock downloadBlob
vi.mock('@/utils/fileDownload', () => ({
  downloadBlob: vi.fn(),
}));

import { downloadBlob } from '@/utils/fileDownload';

describe('exportData 导出工具', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('exportJSON', () => {
    it('将数据序列化为 JSON 并触发下载', () => {
      const data = [{ id: '1', name: '测试' }];
      exportJSON(data, 'test');
      expect(downloadBlob).toHaveBeenCalledTimes(1);
      const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0];
      expect(filename).toBe('test.json');
      expect(blob).toBeInstanceOf(Blob);
    });
  });

  describe('exportCSV', () => {
    it('生成 CSV 表头和数据行', () => {
      const data = [{ id: '1', name: '战士', value: 100 }];
      const columns = [
        { key: 'id', label: 'ID' },
        { key: 'name', label: '名称' },
        { key: 'value', label: '价值' },
      ];
      exportCSV(data, columns, 'test');
      expect(downloadBlob).toHaveBeenCalledTimes(1);
      const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0];
      expect(filename).toBe('test.csv');
      expect(blob).toBeInstanceOf(Blob);
    });

    it('包含逗号的值用双引号包裹', () => {
      const data = [{ id: '1', name: '战,士' }];
      const columns = [{ key: 'name', label: '名称' }];
      exportCSV(data, columns, 'test');
      expect(downloadBlob).toHaveBeenCalled();
    });

    it('对象值序列化为 JSON', () => {
      const data = [{ id: '1', bonus: { str: 3 } }];
      const columns = [{ key: 'bonus', label: '加成' }];
      exportCSV(data, columns, 'test');
      expect(downloadBlob).toHaveBeenCalled();
    });

    it('表头写字段键，中文标签另写 # 注释行（P15-951）', async () => {
      const data = [{ id: 'warrior', name: '战士' }];
      const columns = [
        { key: 'id', label: 'ID' },
        { key: 'name', label: '名称' },
      ];

      exportCSV(data, columns, 'test');

      const [blob] = vi.mocked(downloadBlob).mock.calls[0];
      const lines = (await blob.text()).replace(/^\uFEFF/, '').split('\n');
      expect(lines[0]).toBe('id,name');
      expect(lines[1]).toBe('#列标签：ID | 名称');
      expect(lines[2]).toBe('warrior,战士');
    });
  });

  describe('CSV 导出再导入往返（P15-951）', () => {
    it('往返得到等价记录：键为英文字段键且保留 id', async () => {
      const data = [
        { id: 'warrior', name: '战士', primaryStat: 'str' },
        { id: 'mage', name: '法师', primaryStat: 'int' },
      ];
      const columns = [
        { key: 'id', label: 'ID' },
        { key: 'name', label: '名称' },
        { key: 'primaryStat', label: '主属性' },
      ];

      exportCSV(data, columns, 'classes');

      const [blob] = vi.mocked(downloadBlob).mock.calls[0];
      const result = parseCSV(await blob.text());
      expect(result.error).toBe('');
      expect(result.data).toEqual(data);
      expect(result.data[0].id).toBe('warrior');
    });

    it('导出空表时解析为无数据错误', async () => {
      exportCSV([], [{ key: 'id', label: 'ID' }], 'empty');

      const [blob] = vi.mocked(downloadBlob).mock.calls[0];
      const result = parseCSV(await blob.text());
      expect(result.data).toEqual([]);
      expect(result.error).toContain('至少');
    });
  });
});

describe('importData 导入工具', () => {
  describe('parseJSON', () => {
    it('合法 JSON 数组返回数据', () => {
      const result = parseJSON('[{"id":"1","name":"战士"}]');
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('1');
      expect(result.error).toBe('');
    });

    it('非数组 JSON 返回错误', () => {
      const result = parseJSON('{"id":"1"}');
      expect(result.data).toEqual([]);
      expect(result.error).toContain('数组');
    });

    it('非法 JSON 返回错误', () => {
      const result = parseJSON('{invalid}');
      expect(result.data).toEqual([]);
      expect(result.error).toContain('解析失败');
    });
  });

  describe('parseCSV', () => {
    it('解析标准 CSV', () => {
      const csv = 'id,name,value\n1,战士,100\n2,法师,200';
      const result = parseCSV(csv);
      expect(result.data).toHaveLength(2);
      expect(result.data[0].id).toBe(1);
      expect(result.data[0].name).toBe('战士');
      expect(result.error).toBe('');
    });

    it('解析带 BOM 的 CSV', () => {
      const csv = '\uFEFFid,name\n1,战士';
      const result = parseCSV(csv);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe(1);
    });

    it('值中包含逗号时用双引号包裹', () => {
      const csv = 'id,name\n1,"战,士"';
      const result = parseCSV(csv);
      expect(result.data[0].name).toBe('战,士');
    });

    it('空行被跳过', () => {
      const csv = 'id,name\n1,战士\n\n2,法师';
      const result = parseCSV(csv);
      expect(result.data).toHaveLength(2);
    });

    it('JSON 值被自动解析', () => {
      // JSON 值含双引号，CSV 中需用双引号包裹整个值
      const csv = 'id,bonus\n1,"{""str"":3}"';
      const result = parseCSV(csv);
      expect(result.data[0].bonus).toEqual({ str: 3 });
    });

    it('布尔值被自动解析', () => {
      const csv = 'id,active\n1,true\n2,false';
      const result = parseCSV(csv);
      expect(result.data[0].active).toBe(true);
      expect(result.data[1].active).toBe(false);
    });

    it('不足两行时返回错误', () => {
      const result = parseCSV('id,name');
      expect(result.data).toEqual([]);
      expect(result.error).toContain('至少');
    });

    it('表头区的 # 注释行不参与解析（P15-951）', () => {
      const csv = '\uFEFFid,name\n#列标签：ID | 名称\n1,战士';
      const result = parseCSV(csv);
      expect(result.error).toBe('');
      expect(result.data).toEqual([{ id: 1, name: '战士' }]);
    });

    it('表头之前的 # 注释行被跳过（P15-951）', () => {
      const csv = '#导出自配置表\nid,name\n1,战士';
      const result = parseCSV(csv);
      expect(result.data).toEqual([{ id: 1, name: '战士' }]);
    });

    it('数据区以 # 开头的值不被当成注释行（P15-951）', () => {
      const csv = 'id,color\n1,#FFFFFF';
      const result = parseCSV(csv);
      expect(result.data).toEqual([{ id: 1, color: '#FFFFFF' }]);
    });

    it('仅有表头与注释行时返回错误（P15-951）', () => {
      const result = parseCSV('id,name\n#列标签：ID | 名称');
      expect(result.data).toEqual([]);
      expect(result.error).toContain('至少');
    });
  });
});
