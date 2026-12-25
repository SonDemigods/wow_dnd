/**
 * 后台管理模块状态管理
 *
 * 使用 Pinia 管理后台视图状态、当前选中表、CRUD 操作状态
 */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { adminService } from './service';
import type { AdminDeleteOptions } from './service';
import type { AdminView, ConfigTableName, FormConfig, ReferenceOption } from './types';
import { CONFIG_TABLES } from './types';
import { configCache } from '@/modules/config';
// P15-304 修复：物品/装备模板变更需同时失效统一模板缓存并刷新背包模板
import { unifiedItemTemplateCache } from '@/modules/item-template';
import { useInventoryStore } from '@/modules/inventory';
// P19-005 修复：阵营/种族/职业写库后广播 GAME_DATA_UPDATED 让 baseStore 重载
import { eventBus, GameEvents } from '@/modules/bus';
import { errorReporter } from '@/utils/errorReport';

/**
 * 走 `configCache` 的配置表 → 缓存分类（P19-004）
 *
 * 表名与 `configCache.refresh(type)` 的分类一一对应，写库后必须「失效 + 回填」合一执行。
 */
const CONFIG_CACHE_CATEGORY: Record<string, 'talents' | 'passives' | 'sets'> = {
  config_class_talents: 'talents',
  config_class_passives: 'passives',
  config_set_definitions: 'sets',
};

/**
 * 走 `baseStore` 的配置表 → 广播实体类型（P19-005）
 *
 * 载荷 type 与 baseStore 自身 CRUD 广播的 `faction` / `race` / `class` 保持同一取值域，
 * 其监听器据此重载本地基础数据缓存。
 */
const BASE_ENTITY_TABLE: Record<string, 'faction' | 'race' | 'class'> = {
  config_factions: 'faction',
  config_races: 'race',
  config_classes: 'class',
};

/**
 * 批量导入的行级失败原因（P15-951）
 *
 * @property {number} row - 记录在提交数组中的序号（从 1 开始，不含表头/标签行）
 * @property {string} reason - 失败原因（可直接展示给运营）
 */
export interface ImportRowError {
  row: number;
  reason: string;
}

/**
 * 后台管理状态存储
 */
export const useAdminStore = defineStore('admin', () => {
  // ==================== 状态 ====================

  /** 当前视图 */
  const currentView = ref<AdminView>('dashboard');

  /** 当前选中的配置表 */
  const selectedConfigTable = ref<ConfigTableName>('mobs');

  /** 表格数据缓存 */
  const tableData = ref<Record<string, unknown>[]>([]);

  /** 是否正在加载 */
  const isLoading = ref(false);

  /** 仪表盘统计数据 */
  const dashboardStats = ref<{
    tableCounts: Record<string, number>;
  }>({ tableCounts: {} });

  /** 表单配置 */
  const formConfig = ref<FormConfig>({
    mode: 'create',
    visible: false,
    title: '',
  });

  /** 当前编辑的记录 */
  const editingRecord = ref<Record<string, unknown> | null>(null);

  /**
   * 最近一次保存失败的中文原因（N-01）
   *
   * 配置类校验（附魔条目 / 分解规则）会返回可直接展示的原因，
   * UI 据此提示具体缺项，不再回落成"保存失败，请检查数据"。
   */
  const lastSaveError = ref<string | null>(null);

  /** 搜索关键词 */
  const searchKeyword = ref('');

  /** 分页状态 */
  const currentPage = ref(1);
  const pageSize = ref(20);
  const totalCount = ref(0);

  /** 排序状态 */
  const sortBy = ref<string>('');
  const sortOrder = ref<'asc' | 'desc'>('asc');

  /** 参考数据：阵营下拉选项 */
  const referenceFactions = ref<ReferenceOption[]>([]);
  /** 参考数据：种族下拉选项 */
  const referenceRaces = ref<ReferenceOption[]>([]);
  /** 参考数据：职业下拉选项 */
  const referenceClasses = ref<ReferenceOption[]>([]);
  /** 参考数据：地点下拉选项 */
  const referenceLocations = ref<ReferenceOption[]>([]);
  /** 参考数据：大陆下拉选项（从 locations 中筛选 type='continent'） */
  const referenceContinents = ref<ReferenceOption[]>([]);

  // ==================== 计算属性 ====================

  /** 当前选中表的元信息 */
  const currentTableMeta = computed(() => {
    return CONFIG_TABLES.find(t => t.key === selectedConfigTable.value);
  });

  // ==================== 方法 ====================

  /**
   * 切换视图
   */
  function switchView(view: AdminView) {
    currentView.value = view;
    if (view === 'dashboard') {
      loadDashboardStats();
    }
  }

  /**
   * 选择配置表（重置分页和排序）
   */
  function selectConfigTable(table: ConfigTableName) {
    selectedConfigTable.value = table;
    searchKeyword.value = '';
    currentPage.value = 1;
    sortBy.value = '';
    sortOrder.value = 'asc';
    loadTableData();
  }

  /**
   * 加载仪表盘统计
   * P14-801 修复：try/finally 改为 try/catch/finally，Dexie 失败时 toast 提示
   */
  async function loadDashboardStats() {
    isLoading.value = true;
    try {
      dashboardStats.value = await adminService.getDashboardStats();
    } catch (e) {
      // P14-801 修复：记录错误后重新抛出，保持调用方可捕获
      console.error('[AdminStore] loadDashboardStats 失败:', e);
      throw e;
    } finally {
      isLoading.value = false;
    }
  }

  /**
   * 加载当前选中表的数据（分页 + 排序 + 搜索）
   */
  async function loadTableData() {
    const meta = currentTableMeta.value;
    if (!meta) return;

    isLoading.value = true;
    try {
      const result = await adminService.getPagedData(
        meta.dbTable,
        currentPage.value,
        pageSize.value,
        {
          sortBy: sortBy.value || undefined,
          sortOrder: sortOrder.value,
          keyword: searchKeyword.value,
        },
      );
      tableData.value = result.data;
      totalCount.value = result.total;
    } catch (e) {
      // P14-801 修复：记录错误后重新抛出，保持调用方可捕获
      console.error('[AdminStore] loadTableData 失败:', e);
      throw e;
    } finally {
      isLoading.value = false;
    }
  }

  /**
   * 打开创建表单
   */
  function openCreateForm(title: string) {
    editingRecord.value = null;
    formConfig.value = { mode: 'create', visible: true, title };
  }

  /**
   * 打开编辑表单
   */
  function openEditForm(record: Record<string, unknown>, title: string) {
    editingRecord.value = { ...record };
    formConfig.value = { mode: 'edit', visible: true, title };
  }

  /**
   * 关闭表单
   */
  function closeForm() {
    formConfig.value.visible = false;
    editingRecord.value = null;
  }

  /**
   * 保存记录（创建或更新）
   */
  async function saveRecord(tableName: string, data: Record<string, unknown>): Promise<boolean> {
    const isEdit = formConfig.value.mode === 'edit';
    let result: { success: boolean; error?: string };
    lastSaveError.value = null;

    if (isEdit) {
      // P7-023 修复：运行时校验 id 非空非空字符串，避免误写
      const id = editingRecord.value?.id as string | undefined;
      if (!id || (typeof id === 'string' && id.trim() === '')) {
        return false;
      }
      // P15-1032 修复：编辑态忽略表单提交的主键字段（以 editingRecord.id 为准），
      // 与 AdminForm 编辑态禁用主键输入框配合，杜绝"改 ID 提交假成功、仍写回旧 ID"。
      const primaryKey = CONFIG_TABLES.find(t => t.dbTable === tableName)?.primaryKey ?? 'id';
      const payload: Record<string, unknown> = { ...data };
      delete payload[primaryKey];
      result = await adminService.update(tableName, id, payload);
    } else {
      result = await adminService.add(tableName, data);
    }

    if (result.success) {
      // P11-501 修复：按表名精准失效缓存；P15-304：统一走 invalidateConfigCache，避免多处重复实现
      await invalidateConfigCache(tableName);
      closeForm();
      await loadTableData();
      return true;
    }
    // N-01：把校验器给出的中文原因留给 UI 展示
    lastSaveError.value = result.error ?? null;
    return false;
  }

  /**
   * 删除记录
   *
   * P15-934 修复：引用完整性门禁已收口到 adminService.delete（UI 与非 UI 必经层），
   * 存在跨表引用时默认阻断并返回 false。UI 删除确认弹窗已先行展示引用告警并由用户
   * 确认，确认后传 force=true 保持"告警 + 确认放行"的既有交互。
   */
  async function deleteRecord(
    tableName: string,
    id: string,
    options?: AdminDeleteOptions,
  ): Promise<boolean> {
    const result = await adminService.delete(tableName, id, options);
    if (result.success) {
      // P11-501 修复：按表名精准失效缓存；P15-304：统一走 invalidateConfigCache
      await invalidateConfigCache(tableName);
      await loadTableData();
      return true;
    }
    return false;
  }

  /** 执行搜索并重新加载数据（重置到第1页） */
  async function doSearch(keyword: string) {
    searchKeyword.value = keyword;
    currentPage.value = 1;
    await loadTableData();
  }

  /**
   * 批量导入记录
   *
   * P15-951 修复：主键缺失的记录计为失败并回传行号与原因（校验已随写入下沉 service）。
   * P15-932 修复：逐条 add 无事务、同主键抛 ConstraintError 无法覆盖更新的问题——
   * 整批改由 adminService.bulkAdd 在单个 Dexie 事务内以 put 覆盖语义写入，
   * 任一条失败整批回滚；返回结构 { success, fail, errors } 保持兼容。
   */
  async function importRecords(
    tableName: string,
    records: Record<string, unknown>[],
  ): Promise<{ success: number; fail: number; errors: ImportRowError[] }> {
    let success = 0;
    let fail = 0;
    const errors: ImportRowError[] = [];

    const result = await adminService.bulkAdd(tableName, records);
    if (result.success) {
      success = result.data?.successCount ?? records.length;
    } else {
      fail = records.length;
      // 事务前逐条校验失败：回传行号级错误（P15-951 口径）
      for (const rowError of result.errors ?? []) {
        errors.push({ row: rowError.row, reason: rowError.reason });
      }
      if (errors.length === 0 && result.error) {
        // 事务整体失败（已回滚）：无行号可归因，回传整体原因
        errors.push({ row: 0, reason: result.error });
      }
    }

    if (result.success) {
      await invalidateConfigCache(tableName);
    }
    await loadTableData();
    return { success, fail, errors };
  }

  /**
   * 按表名失效对应的运行时缓存
   *
   * P15-936 复核：saveRecord/deleteRecord/importRecords/resetTable 四处写库入口
   * 均已统一调用本函数，失效逻辑收口 invalidateConfigCache 单一入口，无复制逻辑残留。
   *
   * P11-501 修复：按表名精准失效 ConfigCache 对应缓存。
   * P15-304 修复：物品/装备模板还额外失效 unifiedItemTemplateCache 并刷新背包模板，
   * 与 inventory store 侧（P14-401 addItemTemplate/removeItemTemplate）保持一致的失效口径，
   * 后台改物品后运行时无需刷新页面即可生效。
   *
   * P19-004 修复：天赋 / 被动 / 套装三张表原先只 `configCache.invalidate(key)` 不回填，
   * 而同函数内 `config_items` / `config_equipment_items` 分支是「invalidate + load」成对写。
   * configCache 的同步 getter 未加载时返回空集且不懒加载，只失效会让游戏内的天赋树、
   * 被动加成与套装进度立刻按空集计算（战斗中套装修正静默归零），不刷新页面不自愈。
   * 现改走 `configCache.refresh(type)`，结构上禁止「只失效」。
   *
   * P19-005 修复：阵营 / 种族 / 职业三张表原先无任何失效通道，而 baseStore 的监听器
   * 注释声称来源就是本模块。现补 `GAME_DATA_UPDATED` 广播（载荷与 baseStore 自身的
   * CRUD 广播同形，命中其 isBaseEntity / isBulkBroadcast 过滤），后台改基础数据后
   * 游戏内的 getClassName / getRaceIcon / getFactionColor 即刻按新对象渲染。
   *
   * 回填 / 广播失败只上报不抛出：DB 写入已成功，抛错会让上层把「保存成功」误报成失败。
   */
  async function invalidateConfigCache(tableName: string): Promise<void> {
    const configType = CONFIG_CACHE_CATEGORY[tableName];
    if (configType) {
      try {
        await configCache.refresh(configType);
      } catch (err) {
        console.error('[AdminStore] 配置缓存回填失败:', tableName, err);
        errorReporter.report(err, 'manual', {
          context: `后台写入 ${tableName} 后配置缓存回填失败，游戏内天赋/被动/套装界面可能显示为空`,
        });
      }
      return;
    }

    if (tableName === 'config_items' || tableName === 'config_equipment_items') {
      // 先失效统一缓存，再让背包 store 重新拉取模板（否则 inventory.itemTemplates 仍是旧值）
      unifiedItemTemplateCache.invalidate();
      await useInventoryStore().loadItemTemplates();
      return;
    }

    const baseEntityType = BASE_ENTITY_TABLE[tableName];
    if (baseEntityType) {
      eventBus.emit(GameEvents.GAME_DATA_UPDATED, {
        type: baseEntityType,
        action: 'bulk',
        id: '*',
      });
    }
  }

  /** 重置表为默认值（不传 table 则重置当前选中表） */
  async function resetTable(table?: ConfigTableName): Promise<boolean> {
    const meta = table
      ? CONFIG_TABLES.find(t => t.key === table)
      : currentTableMeta.value;
    if (!meta) return false;
    const result = await adminService.resetToDefaults(meta.dbTable);
    if (result.success) {
      await invalidateConfigCache(meta.dbTable);
      if (!table || table === selectedConfigTable.value) {
        currentPage.value = 1;
        await loadTableData();
      }
      return true;
    }
    return false;
  }

  /** 切换排序字段（点击同一列切换方向，点击新列重置为 asc） */
  async function toggleSort(columnKey: string) {
    if (sortBy.value === columnKey) {
      sortOrder.value = sortOrder.value === 'asc' ? 'desc' : 'asc';
    } else {
      sortBy.value = columnKey;
      sortOrder.value = 'asc';
    }
    currentPage.value = 1;
    await loadTableData();
  }

  /** 切换每页条数 */
  async function changePageSize(size: number) {
    pageSize.value = size;
    currentPage.value = 1;
    await loadTableData();
  }

  /** 跳转到指定页 */
  async function changePage(page: number) {
    currentPage.value = page;
    await loadTableData();
  }

  /**
   * 加载参考数据（阵营、种族、职业、地点列表）
   * 用于配置管理页面中的下拉选项
   */
  async function loadReferenceData(): Promise<void> {
    const [factions, races, classes, locations] = await Promise.all([
      adminService.getAll<Record<string, unknown>>('config_factions'),
      adminService.getAll<Record<string, unknown>>('config_races'),
      adminService.getAll<Record<string, unknown>>('config_classes'),
      adminService.getAll<Record<string, unknown>>('config_locations'),
    ]);
    referenceFactions.value = factions.map((f) => ({ value: f.id as string, label: f.name as string }));
    referenceRaces.value = races.map((r) => ({ value: r.id as string, label: r.name as string }));
    referenceClasses.value = classes.map((c) => ({ value: c.id as string, label: c.name as string }));
    referenceLocations.value = locations.map((l) => ({ value: l.id as string, label: l.name as string }));
    referenceContinents.value = locations
      .filter((l) => l.type === 'continent')
      .map((l) => ({ value: l.id as string, label: l.name as string }));
  }

  return {
    // 状态
    currentView,
    selectedConfigTable,
    tableData,
    isLoading,
    dashboardStats,
    formConfig,
    editingRecord,
    searchKeyword,
    currentPage,
    pageSize,
    totalCount,
    sortBy,
    sortOrder,
    referenceFactions,
    referenceRaces,
    referenceClasses,
    referenceLocations,
    referenceContinents,

    // 最近一次保存失败原因（N-01）
    lastSaveError,

    // 计算属性
    currentTableMeta,

    // 方法
    switchView,
    selectConfigTable,
    loadDashboardStats,
    loadTableData,
    doSearch,
    toggleSort,
    changePageSize,
    changePage,
    openCreateForm,
    openEditForm,
    closeForm,
    saveRecord,
    deleteRecord,
    importRecords,
    resetTable,
    loadReferenceData,
  };
});
