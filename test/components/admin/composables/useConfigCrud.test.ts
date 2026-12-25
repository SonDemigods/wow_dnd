/**
 * @fileoverview useConfigCrud composable 单元测试
 *
 * 覆盖：
 * 1. handleCreate：调用 store.openCreateForm，标题含 currentTableMeta.label
 * 2. handleEdit：调用 store.openEditForm，携带行数据与标题
 * 3. handleDelete：设置 showDeleteConfirm=true 并暂存记录
 * 4. confirmDelete：调用 store.deleteRecord 并清理状态、关闭弹窗
 * 5. handleFormSubmit：调用 store.saveRecord，传入 currentDbTable 与数据
 *
 * 使用 createStubPinia 隔离 store 副作用，断言 stub action 被调用。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { computed } from 'vue';
import { createStubPinia } from '../../../utils/setup';
import { useAdminStore } from '@/modules/admin';
import { useConfigCrud } from '@/components/admin/composables/useConfigCrud';
import { useToast } from '@/composables/useToast';

// Mock checkReferences 避免 DB 查询
vi.mock('@/modules/admin/referenceGraph', () => ({
  checkReferences: vi.fn().mockResolvedValue({ hasReferences: false, details: [] }),
  formatReferenceWarning: vi.fn().mockReturnValue(''),
}));

describe('useConfigCrud 配置表 CRUD composable', () => {
  beforeEach(() => {
    createStubPinia();
  });

  describe('handleCreate', () => {
    it('调用 store.openCreateForm，标题包含当前表 label', () => {
      const store = useAdminStore();
      store.selectedConfigTable = 'races';
      // currentTableMeta 由 store 内部 computed 计算，races 对应"种族"
      const { handleCreate } = useConfigCrud({ currentDbTable: computed(() => 'config_races') });

      handleCreate();

      expect(store.openCreateForm).toHaveBeenCalledTimes(1);
      expect(store.openCreateForm).toHaveBeenCalledWith(expect.stringContaining('种族'));
    });

    it('currentTableMeta 为 undefined 时回退为"记录"', () => {
      const store = useAdminStore();
      // 选用一个合法的表名，但通过 mock 让 currentTableMeta 返回 undefined
      // 这里直接验证 label 不存在时的回退路径
      store.selectedConfigTable = 'factions';
      // 通过 stub 让 currentTableMeta 返回 undefined
      vi.spyOn(store, 'currentTableMeta', 'get').mockReturnValue(undefined);
      const { handleCreate } = useConfigCrud({ currentDbTable: computed(() => 'config_factions') });

      handleCreate();

      expect(store.openCreateForm).toHaveBeenCalledWith(expect.stringContaining('记录'));
    });
  });

  describe('handleEdit', () => {
    it('调用 store.openEditForm，携带行数据与标题', () => {
      const store = useAdminStore();
      store.selectedConfigTable = 'factions';
      const { handleEdit } = useConfigCrud({ currentDbTable: computed(() => 'config_factions') });
      const row = { id: 'alliance', name: '光辉盟约' };

      handleEdit(row);

      expect(store.openEditForm).toHaveBeenCalledTimes(1);
      expect(store.openEditForm).toHaveBeenCalledWith(row, expect.stringContaining('阵营'));
    });
  });

  describe('handleDelete', () => {
    it('设置 showDeleteConfirm 为 true', async () => {
      const { showDeleteConfirm, handleDelete } = useConfigCrud({
        currentDbTable: computed(() => 'config_factions'),
      });
      expect(showDeleteConfirm.value).toBe(false);

      await handleDelete({ id: 'del1' });

      expect(showDeleteConfirm.value).toBe(true);
    });
  });

  describe('confirmDelete', () => {
    it('调用 store.deleteRecord，传入 currentDbTable 与 id 字符串', async () => {
      const store = useAdminStore();
      const { handleDelete, confirmDelete } = useConfigCrud({
        currentDbTable: computed(() => 'config_factions'),
      });
      await handleDelete({ id: 'del1' });

      await confirmDelete();

      expect(store.deleteRecord).toHaveBeenCalledTimes(1);
      // P15-934：UI 确认弹窗已先行告警并经用户确认，composable 传 force=true 保持既有交互
      expect(store.deleteRecord).toHaveBeenCalledWith('config_factions', 'del1', { force: true });
    });

    it('pendingDeleteRecord 为空时直接返回不调用 deleteRecord', async () => {
      const store = useAdminStore();
      const { confirmDelete, showDeleteConfirm } = useConfigCrud({
        currentDbTable: computed(() => 'config_factions'),
      });
      // 不调用 handleDelete，pendingDeleteRecord 为 null
      expect(showDeleteConfirm.value).toBe(false);

      await confirmDelete();

      expect(store.deleteRecord).not.toHaveBeenCalled();
    });

    it('删除成功后关闭弹窗', async () => {
      const { handleDelete, confirmDelete, showDeleteConfirm } = useConfigCrud({
        currentDbTable: computed(() => 'config_factions'),
      });
      await handleDelete({ id: 'del1' });
      expect(showDeleteConfirm.value).toBe(true);

      await confirmDelete();

      expect(showDeleteConfirm.value).toBe(false);
    });

    it('优先使用 characterId 字段（id 缺失时）', async () => {
      const store = useAdminStore();
      const { handleDelete, confirmDelete } = useConfigCrud({
        currentDbTable: computed(() => 'char_data'),
      });
      await handleDelete({ characterId: 'char_99' });

      await confirmDelete();

      // P15-934：UI 删除确认后统一携带 force=true（引用告警已在弹窗环节展示并经确认）
      expect(store.deleteRecord).toHaveBeenCalledWith('char_data', 'char_99', { force: true });
    });
  });

  describe('handleFormSubmit', () => {
    it('调用 store.saveRecord，传入 currentDbTable 与数据', async () => {
      const store = useAdminStore();
      const { handleFormSubmit } = useConfigCrud({ currentDbTable: computed(() => 'config_skills') });
      const payload = { id: 'sk1', name: '火球术' };

      await handleFormSubmit(payload);

      expect(store.saveRecord).toHaveBeenCalledTimes(1);
      expect(store.saveRecord).toHaveBeenCalledWith('config_skills', payload);
    });

    // N-01：配置类校验的中文原因要出现在 toast 里，而不是通用兜底文案
    it('保存失败时优先展示 store.lastSaveError 的中文原因', async () => {
      const store = useAdminStore();
      const toast = useToast();
      const { handleFormSubmit } = useConfigCrud({ currentDbTable: computed(() => 'config_enchant_definitions') });
      vi.mocked(store.saveRecord).mockResolvedValueOnce(false);
      store.lastSaveError = '附魔条目校验未通过，已拒绝写入：成功率必须是 0~100 的整数';

      await handleFormSubmit({ id: 'ench_x' });

      expect(toast.message.value).toContain('成功率必须是 0~100 的整数');
    });

    it('currentDbTable 变化时使用最新值', async () => {
      const store = useAdminStore();
      const dynamicDbTable = computed(() => `config_${store.selectedConfigTable}`);
      const { handleFormSubmit } = useConfigCrud({ currentDbTable: dynamicDbTable });

      store.selectedConfigTable = 'shops';
      await handleFormSubmit({ id: 'shop_1' });
      expect(store.saveRecord).toHaveBeenCalledWith('config_shops', { id: 'shop_1' });

      store.selectedConfigTable = 'quests';
      await handleFormSubmit({ id: 'quest_1' });
      expect(store.saveRecord).toHaveBeenCalledWith('config_quests', { id: 'quest_1' });
    });

    // P18-027：双击保存 / 连按 Ctrl+S 会并发进入两次 saveRecord，新建模式下第二次
    // 命中主键冲突被 catch 成「保存失败」，而第一次其实已成功 —— 玩家无从判断是否存进去。
    it('保存途中再次提交被丢弃，saveRecord 只调用一次', async () => {
      // 1. Arrange：saveRecord 挂起，等待手动放行
      const store = useAdminStore();
      let release: () => void = () => {};
      const pending = new Promise<boolean>(resolve => {
        release = () => resolve(true);
      });
      vi.mocked(store.saveRecord).mockReturnValueOnce(pending);
      const { handleFormSubmit, saving } = useConfigCrud({ currentDbTable: computed(() => 'config_skills') });

      // 2. Act：连发两次提交（模拟双击保存）
      const first = handleFormSubmit({ id: 'sk1' });
      expect(saving.value).toBe(true);
      await handleFormSubmit({ id: 'sk1' });

      // 3. Assert：第二次被守卫丢弃；首次写完后标志复位，可再次提交
      expect(store.saveRecord).toHaveBeenCalledTimes(1);
      release();
      await first;
      expect(saving.value).toBe(false);
    });

    it('saveRecord 抛错后 saving 复位，表单不会被永久锁死', async () => {
      // 1. Arrange：首次写入抛错
      const store = useAdminStore();
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(store.saveRecord).mockRejectedValueOnce(new Error('写入失败'));
      const { handleFormSubmit, saving } = useConfigCrud({ currentDbTable: computed(() => 'config_skills') });

      // 2. Act & Assert：finally 复位
      await handleFormSubmit({ id: 'sk1' });
      expect(saving.value).toBe(false);

      // 复位后仍可再次提交
      await handleFormSubmit({ id: 'sk1' });
      expect(store.saveRecord).toHaveBeenCalledTimes(2);
      errSpy.mockRestore();
    });
  });
});
