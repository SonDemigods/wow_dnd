/**
 * @fileoverview AdminForm 通用表单弹窗组件单元测试
 *
 * 覆盖 AdminForm.vue 的：
 * 1. visible 控制渲染
 * 2. title 渲染在 .form-header h3
 * 3. 字段类型动态渲染：text/number/textarea/select/switch/multiselect/color
 * 4. watch initialData（immediate）初始化表单数据与默认值
 * 5. emit cancel（取消按钮 / 关闭按钮 / overlay click.self）
 * 6. emit submit：点击保存触发，number 字段转数字，json 字段解析
 * 7. json 字段单字段失焦校验（P15-1052）：JsonField 真实 emit blur 后错误即时展示
 *
 * 遵循 code_rule：
 *  - 不依赖 Pinia（无 store），使用 mount 真实渲染。
 *  - AAA 模式，每个 it 至少一个有意义的 expect。
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import AdminForm from '@/components/admin/AdminForm.vue';
import type { FormField } from '@/components/admin/fields/types';

const baseFields: FormField[] = [
  { key: 'name', label: '名称', type: 'text', placeholder: '输入名称' },
  { key: 'age', label: '年龄', type: 'number' },
  { key: 'desc', label: '描述', type: 'textarea' },
];

describe('AdminForm 通用表单弹窗组件', () => {
  describe('visible 与标题', () => {
    it('visible=false 时不渲染 .form-overlay', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: false, title: '标题', fields: baseFields },
      });
      expect(wrapper.find('.form-overlay').exists()).toBe(false);
    });

    it('visible=true 时渲染 .form-overlay', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: '标题', fields: baseFields },
      });
      expect(wrapper.find('.form-overlay').exists()).toBe(true);
    });

    it('title 渲染在 .form-header h3', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: '编辑阵营', fields: baseFields },
      });
      expect(wrapper.find('.form-header h3').text()).toBe('编辑阵营');
    });
  });

  describe('字段类型动态渲染', () => {
    it('text/number 字段渲染 input（type 对应）', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      const nameInput = wrapper.find('#field-name');
      const ageInput = wrapper.find('#field-age');
      expect(nameInput.element.tagName).toBe('INPUT');
      expect((nameInput.element as HTMLInputElement).type).toBe('text');
      expect((ageInput.element as HTMLInputElement).type).toBe('number');
    });

    it('textarea 字段渲染 .form-textarea', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      expect(wrapper.find('.form-textarea').exists()).toBe(true);
    });

    it('select 字段渲染 .form-select 与 option 列表', () => {
      const fields: FormField[] = [
        {
          key: 'stat', label: '主属性', type: 'select',
          options: [
            { value: 'str', label: '力量' },
            { value: 'int', label: '智力' },
          ],
        },
      ];
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields },
      });
      const select = wrapper.find('.form-select');
      expect(select.exists()).toBe(true);
      // 占位项 + 2 个选项 = 3
      expect(select.findAll('option')).toHaveLength(3);
    });

    it('switch 字段渲染 .switch-container 并展示默认"否"', () => {
      const fields: FormField[] = [{ key: 'stackable', label: '可堆叠', type: 'switch' }];
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields },
      });
      expect(wrapper.find('.switch-container').exists()).toBe(true);
      expect(wrapper.find('.switch-label-text').text()).toBe('否');
    });

    it('multiselect 字段渲染各选项 label.multiselect-item', () => {
      const fields: FormField[] = [
        {
          key: 'slots', label: '槽位', type: 'multiselect',
          options: [
            { value: 'weapon1', label: '主手' },
            { value: 'helm', label: '头部' },
          ],
        },
      ];
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields },
      });
      expect(wrapper.findAll('.multiselect-item')).toHaveLength(2);
    });

    it('color 字段渲染 input[type=color].form-color', () => {
      const fields: FormField[] = [{ key: 'color', label: '颜色', type: 'color' }];
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields },
      });
      const color = wrapper.find('.form-color');
      expect(color.exists()).toBe(true);
      expect((color.element as HTMLInputElement).type).toBe('color');
    });

    it('disabled 字段渲染禁用 input', () => {
      const fields: FormField[] = [
        { key: 'id', label: 'ID', type: 'text', disabled: true },
      ];
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields },
      });
      expect((wrapper.find('#field-id').element as HTMLInputElement).disabled).toBe(true);
    });

    it('custom-fields 插槽渲染在 .form-body 内', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
        slots: { 'custom-fields': '<div class="custom-slot">自定义</div>' },
      });
      expect(wrapper.find('.form-body .custom-slot').exists()).toBe(true);
    });
  });

  describe('watch initialData 初始化', () => {
    it('传入 initialData 时表单字段被填充', () => {
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: 't', fields: baseFields,
          initialData: { name: '人类', age: 30, desc: '描述文本' },
        },
      });
      expect((wrapper.find('#field-name').element as HTMLInputElement).value).toBe('人类');
      expect((wrapper.find('#field-age').element as HTMLInputElement).value).toBe('30');
    });

    it('未传 initialData 时为字段填充默认值（number=0，其余空）', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      expect((wrapper.find('#field-age').element as HTMLInputElement).value).toBe('0');
      expect((wrapper.find('#field-name').element as HTMLInputElement).value).toBe('');
    });
  });

  // P14-923 修复：模板 ref + nextTick + 空值守卫，杜绝 v-if 首开时的 null 聚焦
  describe('自动聚焦首个输入框', () => {
    it('初始挂载即 visible=true 时首个输入框获得焦点', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
        attachTo: host,
      });
      await wrapper.vm.$nextTick();
      expect(document.activeElement).toBe(wrapper.find('#field-name').element);
      wrapper.unmount();
      host.remove();
    });

    it('visible 从 false 切到 true（v-if 首次渲染）后首个输入框同样获得焦点', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const wrapper = mount(AdminForm, {
        props: { visible: false, title: 't', fields: baseFields },
        attachTo: host,
      });
      await wrapper.setProps({ visible: true });
      await wrapper.vm.$nextTick();
      expect(document.activeElement).toBe(wrapper.find('#field-name').element);
      wrapper.unmount();
      host.remove();
    });
  });

  describe('emit cancel', () => {
    it('点击"取消"按钮触发 cancel', async () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      // .form-footer 中第一个按钮为"取消"
      await wrapper.find('.form-footer .btn-secondary').trigger('click');
      expect(wrapper.emitted('cancel')).toHaveLength(1);
    });

    it('点击右上角关闭按钮触发 cancel', async () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      await wrapper.find('.close-btn').trigger('click');
      expect(wrapper.emitted('cancel')).toHaveLength(1);
    });

    it('点击 .form-overlay（@click.self）触发 cancel', async () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      await wrapper.find('.form-overlay').trigger('click');
      expect(wrapper.emitted('cancel')).toHaveLength(1);
    });
  });

  describe('emit submit', () => {
    it('点击"保存"触发 submit 并携带表单数据', async () => {
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: 't', fields: baseFields,
          initialData: { name: '战士', age: 20, desc: 'd' },
        },
      });
      await wrapper.find('.form-footer .btn-primary').trigger('click');
      expect(wrapper.emitted('submit')).toHaveLength(1);
      expect(wrapper.emitted('submit')![0][0]).toEqual({ name: '战士', age: 20, desc: 'd' });
    });

    it('number 字段在 submit 时转换为数字类型', async () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: 't', fields: baseFields },
      });
      // 用户在 number 输入框键入字符串值
      await wrapper.find('#field-age').setValue('42');
      await wrapper.find('.form-footer .btn-primary').trigger('click');
      const submitted = wrapper.emitted('submit')![0][0] as Record<string, unknown>;
      expect(submitted.age).toBe(42);
      expect(typeof submitted.age).toBe('number');
    });

    it('json 字段在 submit 时解析为对象', async () => {
      const fields: FormField[] = [
        { key: 'bonus', label: '加成', type: 'json' },
      ];
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: 't', fields,
          initialData: { bonus: '{"str": 3, "con": 1}' },
        },
      });
      await wrapper.find('.form-footer .btn-primary').trigger('click');
      const submitted = wrapper.emitted('submit')![0][0] as Record<string, unknown>;
      expect(submitted.bonus).toEqual({ str: 3, con: 1 });
    });

    // P15-1042 修复：json 字段留空白（纯空格/空串）提交时应归一为 null，
    // 不再把 '' 当有效数据入库（回读时既非合法 JSON 值也非 null）
    it('json 字段为空白时 submit 归一为 null（不以空串入库）', async () => {
      const fields: FormField[] = [
        { key: 'bonus', label: '加成', type: 'json' },
      ];
      // Arrange：json 字段填入纯空格
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: 't', fields,
          initialData: { bonus: '   ' },
        },
      });

      // Act：点击保存
      await wrapper.find('.form-footer .btn-primary').trigger('click');

      // Assert：提交 payload 中该字段为 null 而非 ''
      expect(wrapper.emitted('submit')).toHaveLength(1);
      const submitted = wrapper.emitted('submit')![0][0] as Record<string, unknown>;
      expect(submitted.bonus).toBeNull();
    });
  });

  // P15-1032 修复：编辑态把主键列入 readOnlyKeys → 渲染为禁用输入框并附说明文案，
  // 避免"改 ID 提交假成功、实际仍写回旧 ID"。
  describe('编辑态主键只读（readOnlyKeys，P15-1032）', () => {
    const editFields: FormField[] = [
      { key: 'id', label: 'ID', type: 'text', required: true },
      { key: 'name', label: '名称', type: 'text', required: true },
    ];

    it('readOnlyKeys 命中的字段渲染为禁用输入框', () => {
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: '编辑', fields: editFields,
          initialData: { id: 'warrior', name: '战士' },
          readOnlyKeys: ['id'],
        },
      });
      const idInput = wrapper.find('#field-id').element as HTMLInputElement;
      expect(idInput.disabled).toBe(true);
      // 非只读字段仍可编辑
      const nameInput = wrapper.find('#field-name').element as HTMLInputElement;
      expect(nameInput.disabled).toBe(false);
    });

    it('只读字段展示"主键不可修改"说明文案', () => {
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: '编辑', fields: editFields,
          initialData: { id: 'warrior', name: '战士' },
          readOnlyKeys: ['id'],
        },
      });
      expect(wrapper.find('.field-hint').text()).toBe('主键不可修改');
    });

    it('未传 readOnlyKeys 时主键字段不禁用、不显示说明（创建态）', () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: '新建', fields: editFields },
      });
      const idInput = wrapper.find('#field-id').element as HTMLInputElement;
      expect(idInput.disabled).toBe(false);
      expect(wrapper.find('.field-hint').exists()).toBe(false);
    });
  });

  /**
   * P15-1052：AdminForm 用 @blur 做单字段失焦校验，但 json 字段组件只声明 blur
   * 却从不 emit，导致失焦后错误提示始终不出现。JsonField 修复后应即时报错。
   */
  describe('json 字段失焦校验（P15-1052）', () => {
    const jsonFields: FormField[] = [
      { key: 'bonus', label: '加成', type: 'json' },
    ];

    it('json 内容非法时失焦立即展示字段错误', async () => {
      // Arrange
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: '编辑', fields: jsonFields,
          initialData: { bonus: '{ 非法 JSON' },
        },
      });
      expect(wrapper.find('.field-error').exists()).toBe(false);

      // Act
      await wrapper.find('textarea').trigger('blur');

      // Assert
      expect(wrapper.find('.field-error').text()).toBe('JSON 格式不正确');
    });

    it('json 内容合法时失焦不报错', async () => {
      // Arrange
      const wrapper = mount(AdminForm, {
        props: {
          visible: true, title: '编辑', fields: jsonFields,
          initialData: { bonus: '{"a": 1}' },
        },
      });

      // Act
      await wrapper.find('textarea').trigger('blur');

      // Assert
      expect(wrapper.find('.field-error').exists()).toBe(false);
    });
  });

  /**
   * P18-027：保存按钮此前无 :disabled、Ctrl+S 无守卫，双击或连按快捷键会并发进入
   * 两次 saveRecord（新建模式第二次撞主键 → 凭空一条「保存失败」提示）。
   * 现由父级透传 submitting 关闭这两条重入路径。
   */
  describe('保存中防重入（submitting，P18-027）', () => {
    it('submitting 时保存按钮禁用且文案切到「保存中…」', () => {
      // Arrange & Act
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: '新建', fields: baseFields, submitting: true },
      });

      // Assert
      const btn = wrapper.find('.form-footer .btn-primary');
      expect((btn.element as HTMLButtonElement).disabled).toBe(true);
      expect(btn.text()).toContain('保存中');
    });

    it('submitting 时点击保存不再 emit submit', async () => {
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: '新建', fields: baseFields, submitting: true },
      });

      await wrapper.find('.form-footer .btn-primary').trigger('click');

      expect(wrapper.emitted('submit')).toBeUndefined();
    });

    it('submitting 时 Ctrl+S 提前返回，未提交时仍可正常保存', async () => {
      // Arrange：保存中
      const wrapper = mount(AdminForm, {
        props: { visible: true, title: '新建', fields: baseFields, submitting: true },
      });

      // Act：连按 Ctrl+S
      await wrapper.find('.form-dialog').trigger('keydown', { ctrlKey: true, key: 's' });

      // Assert：快捷键路径同样被拦截
      expect(wrapper.emitted('submit')).toBeUndefined();

      // 复位后（父级 saving 归 false）同一实例仍可正常提交
      await wrapper.setProps({ submitting: false });
      await wrapper.find('.form-dialog').trigger('keydown', { ctrlKey: true, key: 's' });
      expect(wrapper.emitted('submit')).toHaveLength(1);
    });
  });
});
