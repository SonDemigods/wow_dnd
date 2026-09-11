/**
 * @fileoverview JsonField JSON 编辑器组件单元测试
 *
 * 重点覆盖 P15-1033：键值对（K-V）模式类型保真。
 * - 数字/布尔按原类型写回，不再被 String 化为 "3"/"true"；
 * - 对象/数组等嵌套值禁止进入 K-V 模式（给出明确提示），杜绝 [object Object]。
 *
 * 遵循 code_rule：mount 真实渲染、AAA、每个 it 至少一个有意义 expect、不 any。
 *
 * P15-1052 追加：失焦必须真实 emit blur（文本模式与键值对模式），
 * 否则 AdminForm 监听 @blur 的单字段失焦校验对 json 字段永不生效。
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import JsonField from '@/components/admin/fields/JsonField.vue';
import type { FormField } from '@/components/admin/fields/types';

const field: FormField = { key: 'bonus', label: '加成', type: 'json' };

/** 取最后一次 emit 的字符串值并解析 */
function lastEmittedObject(wrapper: ReturnType<typeof mount>): Record<string, unknown> {
  const events = wrapper.emitted('update:modelValue');
  expect(events && events.length).toBeGreaterThan(0);
  const raw = events![events!.length - 1][0] as string;
  return JSON.parse(raw) as Record<string, unknown>;
}

describe('JsonField K-V 模式类型保真（P15-1033）', () => {
  it('K-V 往返后数字/布尔保持原类型（不被字符串化）', async () => {
    const wrapper = mount(JsonField, {
      props: { field, modelValue: '{\n  "str": 3,\n  "ok": true\n}' },
    });
    // 文本 → K-V
    await wrapper.find('.btn-json-mode').trigger('click');
    expect(wrapper.find('.json-kv-editor').exists()).toBe(true);
    // K-V → 文本（按原类型序列化）
    await wrapper.find('.btn-json-mode').trigger('click');

    const parsed = lastEmittedObject(wrapper);
    expect(parsed.str).toBe(3);
    expect(typeof parsed.str).toBe('number');
    expect(parsed.ok).toBe(true);
    expect(typeof parsed.ok).toBe('boolean');
  });

  it('K-V 模式编辑数字值仍写回 number 类型', async () => {
    const wrapper = mount(JsonField, {
      props: { field, modelValue: '{\n  "count": 5\n}' },
    });
    await wrapper.find('.btn-json-mode').trigger('click');
    expect(wrapper.find('.json-kv-editor').exists()).toBe(true);
    await wrapper.findAll('.json-kv-value')[0].setValue('9');

    const parsed = lastEmittedObject(wrapper);
    expect(parsed.count).toBe(9);
    expect(typeof parsed.count).toBe('number');
  });

  it('存在对象值时拒绝进入 K-V 模式并给出提示（保持文本模式）', async () => {
    const wrapper = mount(JsonField, {
      props: { field, modelValue: '{\n  "a": { "b": 1 }\n}' },
    });
    await wrapper.find('.btn-json-mode').trigger('click');

    // 仍停留在文本模式：textarea 存在、K-V 编辑器不存在
    expect(wrapper.find('.json-kv-editor').exists()).toBe(false);
    expect(wrapper.find('.form-textarea').exists()).toBe(true);
    // 明确提示不支持嵌套值
    const errText = wrapper.findAll('.json-error').map(e => e.text()).join(' ');
    expect(errText).toContain('键值对模式仅支持');
  });

  it('存在数组值时同样拒绝进入 K-V 模式', async () => {
    const wrapper = mount(JsonField, {
      props: { field, modelValue: '{\n  "list": [1, 2]\n}' },
    });
    await wrapper.find('.btn-json-mode').trigger('click');
    expect(wrapper.find('.json-kv-editor').exists()).toBe(false);
  });
});

/**
 * P15-1052：blur 原先只声明不 emit，AdminForm 监听 @blur 的单字段失焦校验
 * 对 json 字段永不触发。现由根节点 @blur.capture 真实 emit，两种编辑模式都要覆盖。
 */
describe('JsonField 失焦 emit blur（P15-1052）', () => {
  it('文本模式 textarea 失焦时 emit blur', async () => {
    // Arrange
    const wrapper = mount(JsonField, { props: { field, modelValue: '{"a": 1}' } });

    // Act
    await wrapper.find('textarea').trigger('blur');

    // Assert
    expect(wrapper.emitted('blur')).toHaveLength(1);
  });

  it('键值对模式内层输入框失焦同样 emit blur', async () => {
    // Arrange
    const wrapper = mount(JsonField, { props: { field, modelValue: '{\n  "count": 5\n}' } });
    await wrapper.find('.btn-json-mode').trigger('click');
    expect(wrapper.find('.json-kv-editor').exists()).toBe(true);

    // Act
    await wrapper.findAll('.json-kv-value')[0].trigger('blur');

    // Assert
    expect(wrapper.emitted('blur')).toHaveLength(1);
  });

  it('输入过程不误报失焦：仅 update:modelValue，无 blur', async () => {
    // Arrange
    const wrapper = mount(JsonField, { props: { field, modelValue: '' } });

    // Act
    await wrapper.find('textarea').setValue('{"a": 1}');

    // Assert
    expect(wrapper.emitted('blur')).toBeUndefined();
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
  });
});
