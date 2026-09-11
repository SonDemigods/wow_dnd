/**
 * @fileoverview ConfigManager 配置表管理组件单元测试
 *
 * 覆盖 ConfigManager.vue 的：
 * 1. 渲染：page-title、AdminTable / AdminForm 子组件挂载
 * 2. onMounted 调用 store.loadReferenceData
 * 3. 表格事件联动 store：create → openCreateForm，edit → openEditForm
 * 4. 删除流程：delete → 弹出确认 → confirmDelete → store.deleteRecord
 * 5. 表单事件联动 store：submit → saveRecord，cancel → closeForm
 *
 * 遵循 code_rule：
 *  - 使用 shallowMount 隔离 AdminTable/AdminForm 子组件，聚焦本组件逻辑。
 *  - 使用 createStubPinia() 隔离 store 副作用，断言 stub action 被调用。
 *  - 不断言计算后 CSS 样式值。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { defineComponent } from 'vue';
import { shallowMount, mount, flushPromises } from '@vue/test-utils';
import ConfigManager from '@/components/admin/ConfigManager.vue';
import AdminTable from '@/components/admin/AdminTable.vue';
import AdminForm from '@/components/admin/AdminForm.vue';
import ImportDialog from '@/components/admin/ImportDialog.vue';
import { useAdminStore } from '@/modules/admin';
import { createStubPinia } from '../../utils/setup';
import { checkReferences, formatReferenceWarning } from '@/modules/admin/referenceGraph';

// Mock checkReferences 避免 DB 查询
vi.mock('@/modules/admin/referenceGraph', () => ({
  checkReferences: vi.fn().mockResolvedValue({ hasReferences: false, details: [] }),
  formatReferenceWarning: vi.fn().mockReturnValue(''),
}));

// Mock exportData 避免触发浏览器下载
vi.mock('@/utils/exportData', () => ({
  exportJSON: vi.fn(),
  exportCSV: vi.fn(),
}));

// Mock useToast（批量删除/导入/导出完成后的提示）避免依赖应用级 provide
// P15-1040：show 提升为 hoisted spy，便于断言导入失败明细文案
const toastShow = vi.hoisted(() => vi.fn());
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ show: toastShow }),
}));

describe('ConfigManager 配置表管理组件', () => {
  let pinia: ReturnType<typeof createStubPinia>;

  beforeEach(() => {
    pinia = createStubPinia();
  });

  describe('渲染', () => {
    it('渲染 .config-manager 与 page-title', () => {
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(wrapper.find('.config-manager').exists()).toBe(true);
      expect(wrapper.find('.page-title').exists()).toBe(true);
    });

    it('page-title 默认显示当前选中表的 label', () => {
      const store = useAdminStore(pinia);
      store.selectedConfigTable = 'factions';
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(wrapper.find('.page-title').text()).toBe('阵营');
    });

    it('挂载 AdminTable 与 AdminForm 子组件', () => {
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(wrapper.findComponent(AdminTable).exists()).toBe(true);
      expect(wrapper.findComponent(AdminForm).exists()).toBe(true);
    });

    it('AdminTable 接收 store.tableData 作为 data', () => {
      const store = useAdminStore(pinia);
      store.tableData = [{ id: 'x', name: 'y' }];
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(wrapper.findComponent(AdminTable).props('data')).toEqual([{ id: 'x', name: 'y' }]);
    });

    it('AdminForm 的 visible 跟随 store.formConfig.visible', () => {
      const store = useAdminStore(pinia);
      store.formConfig = { mode: 'create', visible: true, title: '新增' };
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(wrapper.findComponent(AdminForm).props('visible')).toBe(true);
    });
  });

  describe('onMounted 加载参考数据', () => {
    it('挂载后调用 store.loadReferenceData', () => {
      const store = useAdminStore(pinia);
      shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(store.loadReferenceData).toHaveBeenCalledTimes(1);
    });
  });

  describe('表格事件联动 store', () => {
    it('AdminTable emit create → store.openCreateForm 被调用', async () => {
      const store = useAdminStore(pinia);
      store.selectedConfigTable = 'races';
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('create');
      expect(store.openCreateForm).toHaveBeenCalledTimes(1);
      expect(store.openCreateForm).toHaveBeenCalledWith(expect.stringContaining('种族'));
    });

    it('AdminTable emit edit → store.openEditForm 携带行数据与标题', async () => {
      const store = useAdminStore(pinia);
      store.selectedConfigTable = 'factions';
      const row = { id: 'alliance', name: '光辉盟约' };
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('edit', row);
      expect(store.openEditForm).toHaveBeenCalledWith(row, expect.stringContaining('阵营'));
    });

    it('AdminTable emit refresh → store.loadTableData 被调用', async () => {
      const store = useAdminStore(pinia);
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('refresh');
      expect(store.loadTableData).toHaveBeenCalledTimes(1);
    });

    it('AdminTable emit search → store.doSearch 携带关键词', async () => {
      const store = useAdminStore(pinia);
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('search', '关键字');
      expect(store.doSearch).toHaveBeenCalledWith('关键字');
    });
  });

  // P14-926 修复：克隆按当前表元数据的主键名（省略时默认 'id'）剥离标识字段
  describe('行克隆', () => {
    it('AdminTable emit clone → 以 create 模式打开表单且克隆数据剥离主键字段', async () => {
      const store = useAdminStore(pinia);
      store.selectedConfigTable = 'factions';
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('clone', { id: 'alliance', name: '光辉盟约' });
      const openEditForm = vi.mocked(store.openEditForm);
      expect(openEditForm).toHaveBeenCalledTimes(1);
      const [cloned, title] = openEditForm.mock.calls[0];
      // 主键字段已按元数据主键名剥离，其余字段保留
      expect(cloned).not.toHaveProperty('id');
      expect(cloned).toEqual({ name: '光辉盟约' });
      expect(title).toContain('克隆');
      // 克隆必须以 create 模式保存，避免覆盖原记录
      expect(store.formConfig.mode).toBe('create');
    });
  });

  describe('删除流程', () => {
    it('AdminTable emit delete → 显示 .confirm-overlay 确认弹窗', async () => {
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      expect(wrapper.find('.confirm-overlay').exists()).toBe(false);
      await wrapper.findComponent(AdminTable).vm.$emit('delete', { id: 'del1' });
      await flushPromises();
      expect(wrapper.find('.confirm-overlay').exists()).toBe(true);
    });

    it('点击"确认删除"调用 store.deleteRecord 并关闭弹窗', async () => {
      const store = useAdminStore(pinia);
      store.selectedConfigTable = 'factions';
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('delete', { id: 'del1' });
      await flushPromises();
      await wrapper.find('.btn-danger').trigger('click');
      expect(store.deleteRecord).toHaveBeenCalledTimes(1);
      // P15-934：UI 删除确认弹窗已先行展示引用告警并经用户确认，确认后以 force=true 放行
      expect(store.deleteRecord).toHaveBeenCalledWith('config_factions', 'del1', { force: true });
      expect(wrapper.find('.confirm-overlay').exists()).toBe(false);
    });

    it('点击"取消"关闭确认弹窗且不调用 deleteRecord', async () => {
      const store = useAdminStore(pinia);
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminTable).vm.$emit('delete', { id: 'del1' });
      await flushPromises();
      await wrapper.find('.confirm-footer .btn-secondary').trigger('click');
      expect(store.deleteRecord).not.toHaveBeenCalled();
      expect(wrapper.find('.confirm-overlay').exists()).toBe(false);
    });
  });

  describe('表单事件联动 store', () => {
    it('AdminForm emit submit → store.saveRecord 携带 dbTable 与数据', async () => {
      const store = useAdminStore(pinia);
      store.selectedConfigTable = 'skills';
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      const payload = { id: 'sk1', name: '火球术' };
      await wrapper.findComponent(AdminForm).vm.$emit('submit', payload);
      expect(store.saveRecord).toHaveBeenCalledWith('config_skills', payload);
    });

    it('AdminForm emit cancel → store.closeForm 被调用', async () => {
      const store = useAdminStore(pinia);
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });
      await wrapper.findComponent(AdminForm).vm.$emit('cancel');
      expect(store.closeForm).toHaveBeenCalledTimes(1);
    });
  });

  // P15-1034 修复：批量删除前逐条 checkReferences 汇总跨表引用告警，确认后放行
  describe('批量删除（P15-1034）', () => {
    /** 自定义 AdminTable 桩：固定注入 batch-actions 插槽（含 selectedIds/clearSelection） */
    const AdminTableStub = defineComponent({
      name: 'AdminTableStub',
      setup() {
        const ids = new Set(['a', 'b']);
        const clearSelection = vi.fn();
        return { ids, clearSelection };
      },
      // 同时提供 kebab/camel 两种 slot prop 名，规避 Vue 对插槽 props 的命名规范化差异
      template: `<div class="admin-table-stub"><slot name="batch-actions" :selected-ids="ids" :selectedIds="ids" :clear-selection="clearSelection" :clearSelection="clearSelection" /></div>`,
    });

    function mountWithBatch() {
      return mount(ConfigManager, {
        global: {
          plugins: [pinia],
          stubs: { AdminForm: true, ImportDialog: true, AdminTable: AdminTableStub },
        },
      });
    }

    beforeEach(() => {
      // checkReferences 为文件级共享 mock，清空历史调用数（前面单条删除测试也会触发）
      vi.mocked(checkReferences).mockClear();
      vi.mocked(checkReferences).mockResolvedValue({
        hasReferences: true,
        details: [{ table: 'config_quests', field: 'boardId', count: 2 }],
      });
      vi.mocked(formatReferenceWarning).mockReturnValue('该记录被任务引用');
    });

    it('点击批量删除按钮：逐条 checkReferences 并汇总告警后再弹确认', async () => {
      const wrapper = mountWithBatch();
      await wrapper.find('.btn-batch-delete').trigger('click');
      await flushPromises();

      // 每个选中 id 都做一次引用检查
      expect(checkReferences).toHaveBeenCalledTimes(2);
      // 确认弹窗展示聚合后的跨表引用告警
      expect(wrapper.find('.confirm-overlay').exists()).toBe(true);
      expect(wrapper.find('.reference-warning').text()).toBe('该记录被任务引用');
      // 确认前不删除
      expect(store0().deleteRecord).not.toHaveBeenCalled();
    });

    it('确认后对每个 id 调用 deleteRecord', async () => {
      const store = useAdminStore(pinia);
      const wrapper = mountWithBatch();
      await wrapper.find('.btn-batch-delete').trigger('click');
      await flushPromises();

      await wrapper.find('.confirm-overlay .btn-danger').trigger('click');
      await flushPromises();

      expect(store.deleteRecord).toHaveBeenCalledTimes(2);
      // P15-934：批量删除确认弹窗已聚合展示引用告警并经用户确认，确认后以 force=true 放行
      expect(store.deleteRecord).toHaveBeenCalledWith(expect.any(String), 'a', { force: true });
      expect(store.deleteRecord).toHaveBeenCalledWith(expect.any(String), 'b', { force: true });
    });

    /** 仅用于取回当前测试作用域内的 store（避免在首个 it 内重复声明） */
    function store0() {
      return useAdminStore(pinia);
    }
  });

  // P15-1040 修复：导入失败时 toast 需附"第N行：原因"明细，便于定位问题行
  describe('导入失败明细展示（P15-1040）', () => {
    beforeEach(() => {
      toastShow.mockClear();
    });

    it('importRecords 返回行级 errors → toast 携带"第N行：原因"明细', async () => {
      const store = useAdminStore(pinia);
      vi.mocked(store.importRecords).mockResolvedValue({
        success: 0,
        fail: 2,
        errors: [
          { row: 2, reason: '缺少主键字段「id」' },
          { row: 5, reason: 'name 为必填' },
        ],
      });
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });

      await wrapper.findComponent(ImportDialog).vm.$emit('import', [{ id: 'a' }]);
      await flushPromises();

      expect(toastShow).toHaveBeenCalledTimes(1);
      const { message } = toastShow.mock.calls[0][0] as { message: string };
      expect(message).toContain('导入完成：成功 0 条，失败 2 条');
      expect(message).toContain('第2行：缺少主键字段「id」');
      expect(message).toContain('第5行：name 为必填');
    });

    it('errors 超过 3 条时仅展示前 3 条并附总数', async () => {
      const store = useAdminStore(pinia);
      vi.mocked(store.importRecords).mockResolvedValue({
        success: 0,
        fail: 5,
        errors: Array.from({ length: 5 }, (_, i) => ({ row: i + 1, reason: `原因${i + 1}` })),
      });
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });

      await wrapper.findComponent(ImportDialog).vm.$emit('import', []);
      await flushPromises();

      const { message } = toastShow.mock.calls[0][0] as { message: string };
      expect(message).toContain('第1行：原因1；第2行：原因2；第3行：原因3');
      expect(message).not.toContain('第4行');
      expect(message).toContain('等共 5 条');
    });

    it('整批级失败（row 0）直接展示整体原因不带行号前缀', async () => {
      const store = useAdminStore(pinia);
      vi.mocked(store.importRecords).mockResolvedValue({
        success: 0,
        fail: 3,
        errors: [{ row: 0, reason: '校验失败 1 条，整批未导入' }],
      });
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });

      await wrapper.findComponent(ImportDialog).vm.$emit('import', []);
      await flushPromises();

      const { message } = toastShow.mock.calls[0][0] as { message: string };
      expect(message).toContain('校验失败 1 条，整批未导入');
      expect(message).not.toContain('第0行');
    });

    it('全部导入成功时 toast 维持原成功文案不受影响', async () => {
      const store = useAdminStore(pinia);
      vi.mocked(store.importRecords).mockResolvedValue({ success: 5, fail: 0, errors: [] });
      const wrapper = shallowMount(ConfigManager, { global: { plugins: [pinia] } });

      await wrapper.findComponent(ImportDialog).vm.$emit('import', []);
      await flushPromises();

      expect(toastShow).toHaveBeenCalledWith(
        expect.objectContaining({ message: '成功导入 5 条记录' }),
      );
    });
  });
});
