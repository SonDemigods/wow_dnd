/**
 * @fileoverview ImportDialog 导入预览预检单元测试（P15-1040）
 *
 * 覆盖 P15-1040 修复：预览阶段展示"未知列 / 缺主键行号"预检警告，
 * 仅提示不阻断导入。
 *
 * 测试策略：mock @/utils/importData 绕过 FileReader（jsdom 不实现文件读取），
 * 直接控制解析返回的行数据，再触发 file input 的 change 进入预览态。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises, VueWrapper } from '@vue/test-utils';
import ImportDialog from '@/components/admin/ImportDialog.vue';

// 解析器返回值经 hoisted 变量控制，各用例独立设置
const parsedRowsHolder = vi.hoisted(() => ({
  current: [] as Record<string, unknown>[],
}));

vi.mock('@/utils/importData', () => ({
  readFileAsText: vi.fn().mockResolvedValue('[]'),
  parseJSON: vi.fn(() => ({ data: parsedRowsHolder.current })),
  parseCSV: vi.fn(() => ({ data: parsedRowsHolder.current })),
}));

/** 触发文件选择并等待异步解析完成，使组件进入预览态 */
async function chooseFile(wrapper: VueWrapper): Promise<void> {
  const input = wrapper.find('input[type="file"]');
  const file = new File(['[]'], 'test.json', { type: 'application/json' });
  Object.defineProperty(input.element, 'files', {
    value: [file],
    configurable: true,
  });
  await input.trigger('change');
  await flushPromises();
}

describe('ImportDialog 导入预检（P15-1040）', () => {
  beforeEach(() => {
    parsedRowsHolder.current = [];
  });

  it('存在未知列时预览区展示未知列警告', async () => {
    // Arrange：当前表字段只有 id/name，文件行多出 extra 列
    parsedRowsHolder.current = [{ id: 'a', name: 'x', extra: 1 }];
    const wrapper = mount(ImportDialog, {
      props: {
        visible: true,
        tableName: '阵营',
        expectedFields: ['id', 'name'],
      },
    });

    // Act
    await chooseFile(wrapper);

    // Assert
    const warning = wrapper.find('.preview-warning');
    expect(warning.exists()).toBe(true);
    expect(warning.text()).toContain('未知列（当前表字段定义中不存在）：extra');
  });

  it('缺主键行展示 1-based 行号警告', async () => {
    // Arrange：第 2 行缺 id 字段、第 3 行 id 为空串，均应被点名
    parsedRowsHolder.current = [
      { id: 'a', name: 'ok' },
      { name: 'no-id' },
      { id: '', name: 'empty-id' },
    ];
    const wrapper = mount(ImportDialog, {
      props: { visible: true, tableName: '阵营', primaryKey: 'id' },
    });

    // Act
    await chooseFile(wrapper);

    // Assert
    const warning = wrapper.find('.preview-warning');
    expect(warning.exists()).toBe(true);
    expect(warning.text()).toContain('缺少主键「id」：第 2、3 行');
  });

  it('缺主键行超过 5 行时仅展示前 5 条并附总数', async () => {
    // Arrange：7 行全部缺主键
    parsedRowsHolder.current = Array.from({ length: 7 }, (_, i) => ({ name: `n${i}` }));
    const wrapper = mount(ImportDialog, {
      props: { visible: true, tableName: '阵营' },
    });

    // Act
    await chooseFile(wrapper);

    // Assert：行号只列前 5 条，附"等 7 行"总数
    const text = wrapper.find('.preview-warning').text();
    expect(text).toContain('第 1、2、3、4、5 等 7 行');
    expect(text).not.toContain('第 6');
  });

  it('数据合法时不渲染预检警告区', async () => {
    // Arrange：字段齐全且未传 expectedFields
    parsedRowsHolder.current = [{ id: 'a', name: 'ok' }];
    const wrapper = mount(ImportDialog, {
      props: { visible: true, tableName: '阵营' },
    });

    // Act
    await chooseFile(wrapper);

    // Assert
    expect(wrapper.find('.preview-warning').exists()).toBe(false);
  });

  it('预检警告不阻断导入：确认按钮仍可提交数据', async () => {
    // Arrange：即使存在未知列与缺主键行
    parsedRowsHolder.current = [{ extra: 1 }, { id: 'ok' }];
    const wrapper = mount(ImportDialog, {
      props: {
        visible: true,
        tableName: '阵营',
        expectedFields: ['id'],
        primaryKey: 'id',
      },
    });
    await chooseFile(wrapper);

    // Act
    await wrapper.find('.btn-primary').trigger('click');

    // Assert：仍完整 emit 原始数据，交由后端校验
    expect(wrapper.emitted('import')?.[0]).toEqual([parsedRowsHolder.current]);
  });
});
