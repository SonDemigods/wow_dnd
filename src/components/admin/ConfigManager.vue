<template>
  <div class="config-manager">
    <h2 class="page-title">
      {{ store.currentTableMeta?.label || '配置管理' }}
    </h2>

    <AdminTable
      :columns="currentColumns"
      :data="store.tableData"
      :total-count="store.totalCount"
      :current-page="store.currentPage"
      :page-size="store.pageSize"
      :sort-by="store.sortBy"
      :sort-order="store.sortOrder"
      :selectable="true"
      :visible-column-keys="visibleColumnKeys"
      @create="handleCreate"
      @edit="handleEdit"
      @delete="handleDelete"
      @clone="handleClone"
      @refresh="store.loadTableData"
      @search="store.doSearch($event)"
      @sort="store.toggleSort($event)"
      @page-change="store.changePage($event)"
      @page-size-change="store.changePageSize($event)"
      @selection-change="onSelectionChange"
    >
      <!-- 批量操作 -->
      <template #batch-actions="{ selectedIds, clearSelection }">
        <button
          v-if="selectedIds.size > 0"
          class="btn btn-batch-delete"
          @click="handleBatchDelete([...selectedIds], clearSelection)"
        >
          批量删除 ({{ selectedIds.size }})
        </button>
      </template>

      <!-- 列设置 + 导出 + 导入 -->
      <template #column-settings>
        <button class="btn btn-secondary btn-column-settings" @click="showColumnSettings = !showColumnSettings">
          列设置
        </button>
        <button class="btn btn-secondary btn-export" @click="handleExport('json')">导出JSON</button>
        <button class="btn btn-secondary btn-export" @click="handleExport('csv')">导出CSV</button>
        <button class="btn btn-secondary btn-import" @click="showImportDialog = true">导入</button>
        <button class="btn btn-secondary btn-reset" @click="showResetConfirm = true">重置默认</button>
        <div v-if="showColumnSettings" class="column-settings-panel">
          <label
            v-for="col in currentColumns"
            :key="col.key"
            class="column-settings-item"
          >
            <input
              type="checkbox"
              :checked="visibleColumnKeys.includes(col.key)"
              @change="toggleColumnVisibility(col.key)"
            />
            {{ col.label }}
          </label>
        </div>
      </template>

      <!-- P15-1052 修复：删除 #row-detail 插槽。AdminTable 的行详情展开行只能由
           零调用的 toggleRowDetail 触发，本插槽内容在生产渲染中永不出现，属死代码 -->
    </AdminTable>

    <!-- 删除确认弹窗 -->
    <div v-if="showDeleteConfirm" class="confirm-overlay" @click.self="showDeleteConfirm = false">
      <div class="confirm-dialog">
        <div class="confirm-header">
          <h3>确认删除</h3>
        </div>
        <div class="confirm-body">
          <p>确定要删除此记录吗？此操作不可撤销。</p>
          <p v-if="referenceWarning" class="reference-warning">{{ referenceWarning }}</p>
        </div>
        <div class="confirm-footer">
          <button class="btn btn-secondary" @click="showDeleteConfirm = false">取消</button>
          <button class="btn btn-danger" @click="confirmDelete">确认删除</button>
        </div>
      </div>
    </div>

    <!-- 批量删除确认弹窗 -->
    <div v-if="showBatchDeleteConfirm" class="confirm-overlay" @click.self="showBatchDeleteConfirm = false">
      <div class="confirm-dialog">
        <div class="confirm-header">
          <h3>确认批量删除</h3>
        </div>
        <div class="confirm-body">
          <p>确定要删除选中的 {{ batchDeleteIds.length }} 条记录吗？此操作不可撤销。</p>
          <p v-if="batchReferenceWarning" class="reference-warning">{{ batchReferenceWarning }}</p>
        </div>
        <div class="confirm-footer">
          <button class="btn btn-secondary" @click="showBatchDeleteConfirm = false">取消</button>
          <button class="btn btn-danger" @click="confirmBatchDelete">确认删除</button>
        </div>
      </div>
    </div>

    <!-- 重置默认确认弹窗 -->
    <div v-if="showResetConfirm" class="confirm-overlay" @click.self="showResetConfirm = false">
      <div class="confirm-dialog">
        <div class="confirm-header">
          <h3>确认重置默认值</h3>
        </div>
        <div class="confirm-body">
          <p>确定要将 {{ store.currentTableMeta?.label }} 重置为默认值吗？当前表所有数据将被清空并恢复为初始配置，此操作不可撤销。</p>
        </div>
        <div class="confirm-footer">
          <button class="btn btn-secondary" @click="showResetConfirm = false">取消</button>
          <button class="btn btn-danger" @click="confirmReset">确认重置</button>
        </div>
      </div>
    </div>

    <!-- 编辑/创建/克隆表单弹窗 -->
    <AdminForm
      :key="store.selectedConfigTable"
      :visible="store.formConfig.visible"
      :title="store.formConfig.title"
      :fields="currentFormFields"
      :initial-data="store.editingRecord"
      :read-only-keys="formReadOnlyKeys"
      :submitting="saving"
      @submit="handleFormSubmit"
      @cancel="store.closeForm"
    />

    <!-- 导入弹窗 -->
    <ImportDialog
      :visible="showImportDialog"
      :table-name="store.currentTableMeta?.label || ''"
      :expected-fields="importExpectedFieldKeys"
      :primary-key="store.currentTableMeta?.primaryKey ?? 'id'"
      @import="handleImport"
      @cancel="showImportDialog = false"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 配置表管理组件
 *
 * 根据当前选中的配置表动态切换表格列定义和表单字段，
 * 实现所有 15 张配置表的统一管理。
 * 支持分页、排序、列显隐、批量删除、行克隆。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useAdminStore } from '@/modules/admin';
import type { AdminRecord } from '@/modules/admin';
import AdminTable from './AdminTable.vue';
import AdminForm from './AdminForm.vue';
import ImportDialog from './ImportDialog.vue';
import { useConfigTableMeta } from './composables/useConfigTableMeta';
import { useConfigCrud } from './composables/useConfigCrud';
import { useToast } from '@/composables/useToast';
import { checkReferences, formatReferenceWarning } from '@/modules/admin/referenceGraph';
import { exportJSON, exportCSV } from '@/utils/exportData';

const store = useAdminStore();

const { currentColumns, currentFormFields, currentDbTable } = useConfigTableMeta();
const {
  showDeleteConfirm,
  referenceWarning,
  saving,
  handleCreate,
  handleEdit,
  handleDelete,
  confirmDelete,
  handleFormSubmit,
} = useConfigCrud({ currentDbTable });

/**
 * 编辑态只读字段（主键）
 * P15-1032 修复：编辑模式下把当前表主键传给 AdminForm 禁用，避免改 ID 假成功。
 */
const formReadOnlyKeys = computed<string[]>(() =>
  store.formConfig.mode === 'edit'
    ? [store.currentTableMeta?.primaryKey ?? 'id']
    : [],
);

/**
 * 当前表表单字段 key 列表
 * P15-1040 修复：传给 ImportDialog 做导入预览阶段的未知列预检
 */
const importExpectedFieldKeys = computed<string[]>(() =>
  currentFormFields.value.map((field) => field.key),
);

// ==================== 列显隐 ====================

const showColumnSettings = ref(false);
const visibleColumnKeys = ref<string[]>([]);

/** 从 localStorage 恢复列显隐配置 */
function loadColumnConfig(tableName: string): string[] {
  try {
    const saved = localStorage.getItem(`admin_columns_${tableName}`);
    if (saved) return JSON.parse(saved);
  } catch { /* ignore */ }
  // 默认显示前 5 列
  return currentColumns.value.slice(0, 5).map(c => c.key);
}

/** 保存列显隐配置到 localStorage */
function saveColumnConfig(tableName: string, keys: string[]): void {
  try {
    localStorage.setItem(`admin_columns_${tableName}`, JSON.stringify(keys));
  } catch { /* ignore */ }
}

/** 切换列可见性 */
function toggleColumnVisibility(key: string): void {
  const idx = visibleColumnKeys.value.indexOf(key);
  if (idx >= 0) {
    visibleColumnKeys.value.splice(idx, 1);
  } else {
    visibleColumnKeys.value.push(key);
  }
  saveColumnConfig(store.selectedConfigTable, visibleColumnKeys.value);
}

// 切换表时重载列配置
watch(() => store.selectedConfigTable, (tableName) => {
  visibleColumnKeys.value = loadColumnConfig(tableName);
  showColumnSettings.value = false;
}, { immediate: true });

// ==================== 行克隆 ====================

function handleClone(row: AdminRecord): void {
  const cloned = { ...row };
  // P14-926 修复：按当前表元数据声明的主键名剥离标识字段（省略时为 'id'），
  // 而非硬编码删除 id，避免主键非 id 的配置表克隆出重复主键；
  // 剥离后提示用户输入新主键
  const primaryKey = store.currentTableMeta?.primaryKey ?? 'id';
  delete cloned[primaryKey];
  store.openEditForm(cloned, `克隆${store.currentTableMeta?.label || '记录'}`);
  // 修正为 create 模式
  store.formConfig.mode = 'create';
}

// ==================== 批量删除 ====================

const showBatchDeleteConfirm = ref(false);
const batchDeleteIds = ref<string[]>([]);
/** 批量删除跨表引用告警（P15-1034） */
const batchReferenceWarning = ref('');

function onSelectionChange(_ids: string[]): void {
  // 由 AdminTable 内部管理选中状态，这里仅记录用于批量删除
}

/**
 * 打开批量删除确认
 * P15-1034 修复：删除前逐条 checkReferences 汇总跨表引用告警，
 * 复用单条删除的告警模式，确认后放行，避免批量断链无警告。
 */
async function handleBatchDelete(ids: string[], clearSelection: () => void): Promise<void> {
  batchDeleteIds.value = ids;
  batchClearSelection = clearSelection;
  batchReferenceWarning.value = '';

  // 按 table::field 聚合各记录的引用计数
  const aggregated = new Map<string, { table: string; field: string; count: number }>();
  for (const id of ids) {
    try {
      const result = await checkReferences(currentDbTable.value, id);
      if (result.hasReferences) {
        for (const detail of result.details) {
          const key = `${detail.table}::${detail.field}`;
          const existing = aggregated.get(key);
          if (existing) {
            existing.count += detail.count;
          } else {
            aggregated.set(key, { ...detail });
          }
        }
      }
    } catch {
      // 单条引用检查失败不阻塞批量删除流程
    }
  }

  if (aggregated.size > 0) {
    batchReferenceWarning.value = formatReferenceWarning({
      hasReferences: true,
      details: [...aggregated.values()],
    });
  }

  showBatchDeleteConfirm.value = true;
}

let batchClearSelection: () => void = () => {};

async function confirmBatchDelete(): Promise<void> {
  showBatchDeleteConfirm.value = false;
  const ids = [...batchDeleteIds.value];
  batchDeleteIds.value = [];

  const results = await Promise.allSettled(
    // P15-934：确认弹窗已聚合展示跨表引用告警并经用户确认，
    // 以 force=true 保持既有"告警 + 确认放行"交互，非 UI 路径仍被 service 门禁阻断
    ids.map(id => store.deleteRecord(currentDbTable.value, id, { force: true })),
  );
  const successCount = results.filter(r => r.status === 'fulfilled' && r.value).length;
  const failCount = results.length - successCount;

  if (failCount > 0) {
    useToast().show({
      message: `批量删除完成：成功 ${successCount} 条，失败 ${failCount} 条`,
      type: 'danger',
      duration: 4000,
    });
  } else {
    useToast().show({
      message: `成功删除 ${successCount} 条记录`,
      type: 'success',
      duration: 2000,
    });
  }
  batchClearSelection();
}

// P15-1052 修复：删除 formatDetailValue —— 仅供已移除的 #row-detail 插槽使用

// ==================== 导出/导入 ====================

const showImportDialog = ref(false);
const showResetConfirm = ref(false);

/** 确认重置 */
async function confirmReset(): Promise<void> {
  showResetConfirm.value = false;
  try {
    const success = await store.resetTable();
    if (success) {
      useToast().show({ message: '已重置为默认值', type: 'success', duration: 2000 });
    } else {
      useToast().show({ message: '重置失败，请查看控制台', type: 'danger', duration: 3000 });
    }
  } catch (e) {
    console.error('[ConfigManager] 重置失败:', e);
    useToast().show({ message: '重置失败，请查看控制台', type: 'danger', duration: 3000 });
  }
}

/** 导出当前表数据 */
async function handleExport(format: 'json' | 'csv'): Promise<void> {
  try {
    // 获取全量数据（不分页，通过 adminService.getAll）
    const { adminService } = await import('@/modules/admin');
    const data = await adminService.getAll<Record<string, unknown>>(currentDbTable.value);
    const tableName = store.selectedConfigTable;

    if (format === 'json') {
      exportJSON(data, tableName);
    } else {
      exportCSV(data, currentColumns.value, tableName);
    }
    useToast().show({ message: `已导出 ${data.length} 条记录`, type: 'success', duration: 2000 });
  } catch (e) {
    console.error('[ConfigManager] 导出失败:', e);
    useToast().show({ message: '导出失败，请查看控制台', type: 'danger', duration: 3000 });
  }
}

/**
 * P15-1040 修复：把 importRecords 返回的 errors 明细格式化为可读文案。
 * row > 0 为单行校验错误（1-based 行号），row 为 0 表示整批级失败
 * （如事务回滚，原因在 reason 整体描述中），仅展示前 3 条 + 总数后缀。
 */
function formatImportErrors(errors: { row: number; reason: string }[]): string {
  const lines = errors.slice(0, 3).map((e) =>
    e.row > 0 ? `第${e.row}行：${e.reason}` : e.reason,
  );
  if (errors.length > 3) {
    lines.push(`等共 ${errors.length} 条`);
  }
  return lines.join('；');
}

/** 处理导入 */
async function handleImport(records: Record<string, unknown>[]): Promise<void> {
  showImportDialog.value = false;
  try {
    const result = await store.importRecords(currentDbTable.value, records);
    if (result.fail > 0) {
      // P15-1040 修复：附带"第N行：原因"失败明细（原仅报成败条数，
      // 整批因校验失败被拒时用户无法定位问题行）；失败需阅读时间，延长至 6000ms
      const detail = result.errors.length > 0
        ? `；${formatImportErrors(result.errors)}`
        : '';
      useToast().show({
        message: `导入完成：成功 ${result.success} 条，失败 ${result.fail} 条${detail}`,
        type: 'danger',
        duration: 6000,
      });
    } else {
      useToast().show({
        message: `成功导入 ${result.success} 条记录`,
        type: 'success',
        duration: 2000,
      });
    }
  } catch (e) {
    console.error('[ConfigManager] 导入失败:', e);
    useToast().show({ message: '导入失败，请查看控制台', type: 'danger', duration: 3000 });
  }
}

// ==================== 初始化 ====================

onMounted(async () => {
  try {
    await store.loadReferenceData();
  } catch (err) {
    console.error('[ConfigManager] loadReferenceData 失败:', err);
  }
  // C3 / REQ-013-4（G5）：能力接线告警在后台可见，不只依赖启动期 console
  try {
    const { adminService } = await import('@/modules/admin');
    const warnings = await adminService.getCapabilityWiringWarnings();
    if (warnings.length > 0) {
      console.warn('[ConfigManager] 能力接线告警：', warnings);
      useToast().show({
        message: `能力接线告警 ${warnings.length} 条：${warnings[0]}`,
        type: 'warning',
        duration: 6000,
      });
    }
  } catch (err) {
    console.warn('[ConfigManager] 能力接线告警检查失败:', err);
  }
});
</script>

<style lang="less" scoped>
@import '@/styles/variables.less';

.config-manager {
  height: 100%;
  .flex-col();
}

.page-title {
  color: @accent-color;
  font-size: 22px;
  margin: 0 0 20px;
}

.btn {
  .admin-btn-base(@spacing-4xl);

  &-secondary {
    background: transparent;
    color: @text-primary;
  }

  &-danger {
    background: @danger-color;
    color: @popup-text-color;
    border-color: @danger-color;
  }

  &-batch-delete {
    background: rgba(255, 68, 68, 0.15);
    color: @danger-color;
    border-color: @danger-color;
  }

  &-column-settings {
    font-size: @font-sm;
  }

  &-export {
    font-size: @font-sm;
  }

  &-import {
    font-size: @font-sm;
  }

  &-reset {
    font-size: @font-sm;
    color: @warning-color;
    border-color: @warning-color;
  }
}

.confirm-overlay {
  .overlay-mask(@overlay-deep; @z-combat-overlay);
}

.confirm-dialog {
  background: @secondary-bg;
  border: 2px solid @border-color;
  border-radius: @radius-xl;
  width: 400px;
}

.confirm-header {
  padding: @spacing-3xl @spacing-4xl;
  border-bottom: 1px solid @border-color;

  h3 {
    color: @danger-color;
    margin: 0;
  }
}

.confirm-body {
  padding: @spacing-4xl;
  color: @text-primary;
}

.reference-warning {
  color: @warning-color;
  font-size: @font-sm;
  margin-top: @spacing-lg;
}

.confirm-footer {
  display: flex;
  justify-content: flex-end;
  gap: @spacing-lg;
  padding: @spacing-3xl @spacing-4xl;
  border-top: 1px solid @border-color;
}

// 列设置面板
.column-settings-panel {
  position: absolute;
  right: 0;
  top: 100%;
  margin-top: @spacing-xs;
  background: @secondary-bg;
  border: 1px solid @border-color;
  border-radius: @radius-md;
  padding: @spacing-lg;
  display: flex;
  flex-direction: column;
  gap: @spacing-sm;
  z-index: @z-dropdown;
  min-width: 160px;
}

.btn-column-settings {
  position: relative;
}

.column-settings-item {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
  color: @text-secondary;
  font-size: @font-base;
  cursor: pointer;

  input[type='checkbox'] {
    accent-color: @accent-color;
    width: 14px;
    height: 14px;
  }
}

// P15-1052 修复：删除行详情样式（.detail-grid / .detail-item / .detail-label /
// .detail-value）——宿主 #row-detail 插槽已随 AdminTable 死代码一起移除
</style>
