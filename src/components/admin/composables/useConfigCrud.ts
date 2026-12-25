/**
 * @fileoverview ConfigManager CRUD 操作 composable
 *
 * 封装配置表的创建、编辑、删除、表单提交等交互逻辑：
 * - handleCreate / handleEdit：调用 store 打开对应模式的表单
 * - handleDelete / confirmDelete：删除确认弹窗 + 关联完整性检查
 * - handleFormSubmit：表单提交后写入数据库
 */
import { ref } from 'vue';
import { useAdminStore } from '@/modules/admin';
import type { AdminRecord } from '@/modules/admin';
import type { ComputedRef } from 'vue';
import { useToast } from '@/composables/useToast';
import { checkReferences, formatReferenceWarning } from '@/modules/admin/referenceGraph';

/** useConfigCrud 依赖的元信息（来自 useConfigTableMeta） */
export interface UseConfigCrudDeps {
  /** 当前表对应的 Dexie 表名 */
  currentDbTable: ComputedRef<string>;
}

/** useConfigCrud 返回值结构 */
export interface UseConfigCrudReturn {
  /** 是否显示删除确认弹窗 */
  showDeleteConfirm: ReturnType<typeof ref<boolean>>;
  /** 引用完整性警告文本（删除确认弹窗中展示） */
  referenceWarning: ReturnType<typeof ref<string>>;
  /** P18-027：保存是否在途（供表单按钮禁用与 Ctrl+S 守卫，杜绝双击并发写入） */
  saving: ReturnType<typeof ref<boolean>>;
  /** 打开创建表单 */
  handleCreate: () => void;
  /** 打开编辑表单 */
  handleEdit: (row: AdminRecord) => void;
  /** 打开删除确认弹窗（含关联检查） */
  handleDelete: (row: AdminRecord) => void;
  /** 确认删除（执行 store.deleteRecord 并关闭弹窗） */
  confirmDelete: () => Promise<void>;
  /** 提交表单（执行 store.saveRecord） */
  handleFormSubmit: (data: AdminRecord) => Promise<void>;
}

/**
 * ConfigManager CRUD 操作 composable
 */
export function useConfigCrud(deps: UseConfigCrudDeps): UseConfigCrudReturn {
  const store = useAdminStore();

  /** 是否显示删除确认 */
  const showDeleteConfirm = ref(false);
  /** 待删除的记录 */
  const pendingDeleteRecord = ref<AdminRecord | null>(null);
  /** 引用完整性警告文本 */
  const referenceWarning = ref('');
  /**
   * P18-027：保存是否在途。双击保存或连按 Ctrl+S 会并发进入两次 saveRecord，
   * 新建模式下第二次命中主键冲突被 catch 成「保存失败」，而第一次其实已成功 ——
   * 玩家看到凭空一条失败提示，无法判断是否存进去。故在 in-flight 期间直接拒绝二次提交。
   */
  const saving = ref(false);

  /** 打开创建表单 */
  function handleCreate(): void {
    store.openCreateForm(`新增${store.currentTableMeta?.label || '记录'}`);
  }

  /** 打开编辑表单 */
  function handleEdit(row: AdminRecord): void {
    store.openEditForm(row, `编辑${store.currentTableMeta?.label || '记录'}`);
  }

  /** 打开删除确认（含关联检查） */
  async function handleDelete(row: AdminRecord): Promise<void> {
    pendingDeleteRecord.value = row;
    referenceWarning.value = '';

    // 关联完整性检查
    const id = row.id ?? row.characterId;
    if (id) {
      try {
        const result = await checkReferences(deps.currentDbTable.value, String(id));
        if (result.hasReferences) {
          referenceWarning.value = formatReferenceWarning(result);
        }
      } catch {
        // 检查失败不阻塞删除流程
      }
    }

    showDeleteConfirm.value = true;
  }

  /** 确认删除 */
  async function confirmDelete(): Promise<void> {
    if (!pendingDeleteRecord.value) return;
    const record = pendingDeleteRecord.value;
    const id = record.id ?? record.characterId;
    if (!id || (typeof id === 'string' && id.trim() === '')) {
      useToast().show({ message: '记录主键为空，无法删除', type: 'danger', duration: 3000 });
      showDeleteConfirm.value = false;
      pendingDeleteRecord.value = null;
      return;
    }
    try {
      // P15-934：引用门禁已收口 store/service；UI 侧 handleDelete 已先行展示
      // 引用告警并由用户点击确认，故以 force=true 保持"告警 + 确认放行"的既有交互
      const success = await store.deleteRecord(deps.currentDbTable.value, String(id), { force: true });
      if (!success) {
        useToast().show({ message: '删除失败，请查看控制台', type: 'danger', duration: 3000 });
      }
    } catch (e) {
      console.error('[useConfigCrud] 删除记录失败:', e);
      useToast().show({ message: '删除失败，请查看控制台', type: 'danger', duration: 3000 });
    } finally {
      showDeleteConfirm.value = false;
      pendingDeleteRecord.value = null;
      referenceWarning.value = '';
    }
  }

  /** 提交表单 */
  async function handleFormSubmit(data: AdminRecord): Promise<void> {
    // P18-027：in-flight 守卫 —— 二次提交直接丢弃（首次提交仍在写，不做排队以免
    // 把两次不同的表单数据都写进同一主键）
    if (saving.value) return;
    saving.value = true;
    try {
      const success = await store.saveRecord(deps.currentDbTable.value, data);
      if (!success) {
        // N-01：配置类校验会回传可直接展示的中文原因，优先展示它
        useToast().show({
          message: store.lastSaveError || '保存失败，请检查数据',
          type: 'danger',
          duration: 5000,
        });
      }
    } catch (e) {
      console.error('[useConfigCrud] 保存记录失败:', e);
      useToast().show({ message: '保存失败，请查看控制台', type: 'danger', duration: 3000 });
    } finally {
      saving.value = false;
    }
  }

  return {
    showDeleteConfirm,
    referenceWarning,
    saving,
    handleCreate,
    handleEdit,
    handleDelete,
    confirmDelete,
    handleFormSubmit,
  };
}
