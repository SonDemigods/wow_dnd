/**
 * @fileoverview MultiselectField 多选字段组件单元测试
 *
 * 重点覆盖 P15-1031：数据为数组的表（如职业装备 classRestriction）历史/导入值可能混入字符串，
 * 原实现把非数组一律当空，勾选后即丢失原有限制项并降级为单值写回。
 * 现组件把字符串按 '/' 拆条规范化，保证原值不丢失。
 *
 * 遵循 code_rule：mount 真实渲染、AAA 模式、每个 it 至少一个有意义 expect、不 any。
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import MultiselectField from '@/components/admin/fields/MultiselectField.vue';
import type { FormField } from '@/components/admin/fields/types';

const field: FormField = {
  key: 'classRestriction',
  label: '职业限制',
  type: 'multiselect',
  options: [
    { value: 'warrior', label: '战士' },
    { value: 'mage', label: '法师' },
    { value: 'priest', label: '牧师' },
  ],
};

/** 按 options 顺序取各复选框的选中态 */
function checkedStates(wrapper: ReturnType<typeof mount>): boolean[] {
  return wrapper.findAll('input[type="checkbox"]').map(i => (i.element as HTMLInputElement).checked);
}

describe('MultiselectField 多选字段组件', () => {
  it('字符串值按 "/" 拆条：warrior/mage 两项均选中（P15-1031）', () => {
    const wrapper = mount(MultiselectField, {
      props: { field, modelValue: 'warrior/mage' },
    });
    expect(checkedStates(wrapper)).toEqual([true, true, false]);
  });

  it('字符串值下勾选新项时保留原有限制项，emit 完整数组（P15-1031）', async () => {
    const wrapper = mount(MultiselectField, {
      props: { field, modelValue: 'warrior' },
    });
    // 勾选第三项 priest
    await wrapper.findAll('input[type="checkbox"]')[2].trigger('change');
    const emitted = wrapper.emitted('update:modelValue')![0][0] as string[];
    // 关键：原有 warrior 未丢失，新增 priest（修复前会被降级为 ['priest']）
    expect(emitted).toEqual(['warrior', 'priest']);
  });

  it('数组值正常渲染选中态，取消勾选项后 emit 移除', async () => {
    const wrapper = mount(MultiselectField, {
      props: { field, modelValue: ['warrior', 'mage'] },
    });
    expect(checkedStates(wrapper)).toEqual([true, true, false]);
    // 取消 warrior
    await wrapper.findAll('input[type="checkbox"]')[0].trigger('change');
    expect(wrapper.emitted('update:modelValue')![0][0]).toEqual(['mage']);
  });

  it('空字符串值不选中任何项，勾选后 emit 单项数组', async () => {
    const wrapper = mount(MultiselectField, {
      props: { field, modelValue: '' },
    });
    expect(checkedStates(wrapper)).toEqual([false, false, false]);
    await wrapper.findAll('input[type="checkbox"]')[0].trigger('change');
    expect(wrapper.emitted('update:modelValue')![0][0]).toEqual(['warrior']);
  });
});
