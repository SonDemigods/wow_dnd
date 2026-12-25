/**
 * @fileoverview 后台管理模块 Pinia Store 单元测试
 *
 * 覆盖 useAdminStore 的：
 * 1. State 初始值（视图/选中表/表格数据/加载态/仪表盘统计/表单配置/编辑记录/搜索词/参考数据）
 * 2. Getter：currentTableMeta（命中 / 未命中）
 * 3. Actions：
 *    - switchView（切换视图 + 进入 dashboard 触发 loadDashboardStats）
 *    - selectConfigTable（切换表 + 重置搜索词 + 加载数据）
 *    - loadDashboardStats（成功 / 失败 / isLoading 过程）
 *    - loadTableData（成功填充 / 失败 / 带搜索词走 searchTable）
 *    - openCreateForm / openEditForm / closeForm（表单状态切换）
 *    - saveRecord（创建成功 / 编辑成功 / 失败）
 *    - deleteRecord（成功 / 失败）
 *    - importRecords（主键透传 / 主键缺失拒绝 / 写入失败原因回传）
 *    - doSearch（设置关键词并重新加载）
 *    - loadReferenceData（4 表并行加载 + 大陆筛选）
 *    - P15-304：saveRecord/deleteRecord/importRecords/resetTable 改动物品/装备模板时，
 *      失效 unifiedItemTemplateCache 并刷新背包模板（非物品表不触发）
 *    - P19-004：天赋 / 被动 / 套装三表写库后走 configCache.refresh（失效 + 回填合一），
 *      回填失败只上报不抛出（DB 写入已成功，不得让上层误判为保存失败）
 *    - P19-005：阵营 / 种族 / 职业三表写库后广播 GAME_DATA_UPDATED，让 baseStore 重载
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - adminService 全量 mock，断言调用与参数，不触碰真实 IndexedDB。
 *  - configCache / errorReporter stub 隔离（P19-004 起 admin 写库会触发缓存回填）。
 *  - eventBus 用真实实现 + emit spy：bus 是纯内存模块，spy 断言载荷即可。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useAdminStore } from '@/modules/admin/store';
import { createTestPinia } from '../../utils/setup';
import { CONFIG_TABLES } from '@/modules/admin/types';
import { eventBus, GameEvents } from '@/modules/bus';

/** mock 后台管理服务层，避免触碰真实 IndexedDB */
vi.mock('@/modules/admin/service', () => ({
  adminService: {
    getAll: vi.fn().mockResolvedValue([]),
    getById: vi.fn().mockResolvedValue(null),
    add: vi.fn().mockResolvedValue({ success: true, data: 'new-id' }),
    update: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    count: vi.fn().mockResolvedValue(0),
    searchTable: vi.fn().mockResolvedValue([]),
    // P15-932：批量导入下沉 service.bulkAdd（单事务 + 覆盖写），默认实现回显成功条数
    bulkAdd: vi.fn(async (_table: string, records: Record<string, unknown>[]) => ({
      success: true,
      data: { successCount: records.length },
      errors: [],
    })),
    getDashboardStats: vi.fn().mockResolvedValue({ tableCounts: {} }),
    getPagedData: vi.fn().mockResolvedValue({ data: [], total: 0 }),
    resetToDefaults: vi.fn().mockResolvedValue({ success: true }),
  },
}));

/** P15-304：admin store 新增依赖统一物品模板缓存与背包 store，stub 隔离避免触碰真实 IndexedDB */
const runtimeMocks = vi.hoisted(() => ({
  templateCacheInvalidate: vi.fn(),
  loadItemTemplates: vi.fn().mockResolvedValue(undefined),
  // P19-004：configCache 的失效 / 「失效 + 回填」合一方法
  configCacheInvalidate: vi.fn(),
  configCacheRefresh: vi.fn().mockResolvedValue(undefined),
  errorReport: vi.fn(),
}));

vi.mock('@/modules/item-template', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/item-template')>()),
  unifiedItemTemplateCache: { invalidate: runtimeMocks.templateCacheInvalidate },
}));
vi.mock('@/modules/inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/inventory')>()),
  useInventoryStore: () => ({ loadItemTemplates: runtimeMocks.loadItemTemplates }),
}));
// P19-004：写库后的配置缓存回填不得触达真实 IndexedDB
vi.mock('@/modules/config', () => ({
  configCache: {
    invalidate: runtimeMocks.configCacheInvalidate,
    refresh: runtimeMocks.configCacheRefresh,
  },
}));
vi.mock('@/utils/errorReport', () => ({ errorReporter: { report: runtimeMocks.errorReport } }));

/** 从 mock 中取出 spy 引用，便于断言 */
import { adminService } from '@/modules/admin/service';

describe('useAdminStore - 后台管理 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('currentView 初始为 dashboard', () => {
      const store = useAdminStore();
      expect(store.currentView).toBe('dashboard');
    });

    it('selectedConfigTable 初始为 mobs', () => {
      const store = useAdminStore();
      expect(store.selectedConfigTable).toBe('mobs');
    });

    it('tableData 初始为空数组', () => {
      const store = useAdminStore();
      expect(store.tableData).toEqual([]);
    });

    it('isLoading 初始为 false', () => {
      const store = useAdminStore();
      expect(store.isLoading).toBe(false);
    });

    it('dashboardStats 初始为空 tableCounts', () => {
      const store = useAdminStore();
      expect(store.dashboardStats).toEqual({ tableCounts: {} });
    });

    it('formConfig 初始为 create/隐藏/空标题', () => {
      const store = useAdminStore();
      expect(store.formConfig).toEqual({ mode: 'create', visible: false, title: '' });
    });

    it('editingRecord 初始为 null', () => {
      const store = useAdminStore();
      expect(store.editingRecord).toBeNull();
    });

    it('searchKeyword 初始为空字符串', () => {
      const store = useAdminStore();
      expect(store.searchKeyword).toBe('');
    });

    it('参考数据初始均为空数组', () => {
      const store = useAdminStore();
      expect(store.referenceFactions).toEqual([]);
      expect(store.referenceRaces).toEqual([]);
      expect(store.referenceClasses).toEqual([]);
      expect(store.referenceLocations).toEqual([]);
      expect(store.referenceContinents).toEqual([]);
    });
  });

  // -------------------- Getter: currentTableMeta --------------------
  describe('Getter: currentTableMeta', () => {
    it('默认选中 mobs 时返回 mobs 元信息', () => {
      const store = useAdminStore();
      const mobsMeta = CONFIG_TABLES.find(t => t.key === 'mobs');
      expect(store.currentTableMeta).toEqual(mobsMeta);
    });

    it('切换 selectedConfigTable 后返回对应表元信息', () => {
      const store = useAdminStore();
      store.$patch({ selectedConfigTable: 'quests' });
      const questsMeta = CONFIG_TABLES.find(t => t.key === 'quests');
      expect(store.currentTableMeta).toEqual(questsMeta);
    });
  });

  // -------------------- Actions: switchView / selectConfigTable --------------------
  describe('Actions: switchView / selectConfigTable', () => {
    it('switchView 切换到 config 不触发 loadDashboardStats', () => {
      const store = useAdminStore();
      store.switchView('config');
      expect(store.currentView).toBe('config');
      expect(adminService.getDashboardStats).not.toHaveBeenCalled();
    });

    it('switchView 切换到 dashboard 触发 loadDashboardStats', async () => {
      const store = useAdminStore();
      const stats = { tableCounts: { config_mobs: 5 } };
      vi.mocked(adminService.getDashboardStats).mockResolvedValueOnce(stats);
      store.switchView('dashboard');
      // loadDashboardStats 是异步的，等待微任务完成
      await Promise.resolve();
      await Promise.resolve();
      expect(store.currentView).toBe('dashboard');
      expect(adminService.getDashboardStats).toHaveBeenCalledTimes(1);
      expect(store.dashboardStats).toEqual(stats);
    });

    it('selectConfigTable 切换表、重置搜索词并加载数据', async () => {
      const data = [{ id: 'q1', name: '任务1' }];
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data, total: 1 });
      const store = useAdminStore();
      store.$patch({ searchKeyword: '旧词' });

      store.selectConfigTable('quests');

      expect(store.selectedConfigTable).toBe('quests');
      expect(store.searchKeyword).toBe('');
      // loadTableData 异步执行
      await Promise.resolve();
      await Promise.resolve();
      expect(adminService.getPagedData).toHaveBeenCalledWith(
        'config_quests', 1, 20,
        expect.objectContaining({ keyword: '' }),
      );
      expect(store.tableData).toEqual(data);
    });
  });

  // -------------------- Actions: loadDashboardStats --------------------
  describe('Actions: loadDashboardStats', () => {
    it('成功加载并填充 dashboardStats，isLoading 最终为 false', async () => {
      const stats = { tableCounts: { config_mobs: 3, config_quests: 7 } };
      vi.mocked(adminService.getDashboardStats).mockResolvedValueOnce(stats);

      const store = useAdminStore();
      await store.loadDashboardStats();

      expect(store.dashboardStats).toEqual(stats);
      expect(store.isLoading).toBe(false);
      expect(adminService.getDashboardStats).toHaveBeenCalledTimes(1);
    });

    it('加载过程中 isLoading 为 true，完成后为 false', async () => {
      let resolveStats!: (v: { tableCounts: Record<string, number> }) => void;
      vi.mocked(adminService.getDashboardStats).mockReturnValueOnce(
        new Promise(resolve => {
          resolveStats = resolve;
        })
      );

      const store = useAdminStore();
      const p = store.loadDashboardStats();
      expect(store.isLoading).toBe(true);
      resolveStats({ tableCounts: {} });
      await p;
      expect(store.isLoading).toBe(false);
    });

    it('失败时 isLoading 仍回落为 false（finally 保证）', async () => {
      vi.mocked(adminService.getDashboardStats).mockRejectedValueOnce(new Error('db error'));

      const store = useAdminStore();
      await expect(store.loadDashboardStats()).rejects.toThrow('db error');
      expect(store.isLoading).toBe(false);
    });
  });

  // -------------------- Actions: loadTableData --------------------
  describe('Actions: loadTableData', () => {
    it('无搜索词时走 getPagedData 并填充 tableData', async () => {
      const data = [{ id: 'm1', name: '哥布林' }];
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data, total: 1 });

      const store = useAdminStore();
      await store.loadTableData();

      expect(adminService.getPagedData).toHaveBeenCalledWith(
        'config_mobs', 1, 20,
        expect.objectContaining({ keyword: '' }),
      );
      expect(store.tableData).toEqual(data);
      expect(store.totalCount).toBe(1);
      expect(store.isLoading).toBe(false);
    });

    it('有搜索词时走 getPagedData 带 keyword', async () => {
      const result = [{ id: 'm1', name: '哥布林' }];
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: result, total: 1 });

      const store = useAdminStore();
      store.$patch({ searchKeyword: '哥布林' });
      await store.loadTableData();

      expect(adminService.getPagedData).toHaveBeenCalledWith(
        'config_mobs', 1, 20,
        expect.objectContaining({ keyword: '哥布林' }),
      );
      expect(store.tableData).toEqual(result);
    });

    it('失败时 isLoading 回落 false 且不填充数据', async () => {
      vi.mocked(adminService.getPagedData).mockRejectedValueOnce(new Error('db error'));
      const store = useAdminStore();
      store.$patch({ tableData: [{ id: 'old' }] });

      await expect(store.loadTableData()).rejects.toThrow('db error');
      expect(store.isLoading).toBe(false);
      // 旧数据未被覆盖（异常抛出前未赋值）
      expect(store.tableData).toEqual([{ id: 'old' }]);
    });

    it('currentTableMeta 为空时直接返回不加载（防御性早退）', async () => {
      const store = useAdminStore();
      store.$patch({ selectedConfigTable: 'non_existent_table' as any });

      await store.loadTableData();

      expect(adminService.getPagedData).not.toHaveBeenCalled();
      expect(store.isLoading).toBe(false);
    });
  });

  // -------------------- Actions: openCreateForm / openEditForm / closeForm --------------------
  describe('Actions: 表单状态', () => {
    it('openCreateForm 设置 create 模式、显示、标题并清空 editingRecord', () => {
      const store = useAdminStore();
      store.$patch({ editingRecord: { id: 'old' } });

      store.openCreateForm('新建阵营');

      expect(store.formConfig).toEqual({ mode: 'create', visible: true, title: '新建阵营' });
      expect(store.editingRecord).toBeNull();
    });

    it('openEditForm 设置 edit 模式、显示、标题并拷贝 editingRecord', () => {
      const store = useAdminStore();
      const record = { id: 'r1', name: '旧记录' };

      store.openEditForm(record, '编辑阵营');

      expect(store.formConfig).toEqual({ mode: 'edit', visible: true, title: '编辑阵营' });
      expect(store.editingRecord).toEqual(record);
      // 应为副本，修改不影响原对象
      expect(store.editingRecord).not.toBe(record);
    });

    it('closeForm 隐藏表单并清空 editingRecord', () => {
      const store = useAdminStore();
      store.$patch({
        formConfig: { mode: 'edit', visible: true, title: '编辑' },
        editingRecord: { id: 'r1' },
      });

      store.closeForm();

      expect(store.formConfig.visible).toBe(false);
      expect(store.editingRecord).toBeNull();
    });
  });

  // -------------------- Actions: saveRecord --------------------
  describe('Actions: saveRecord', () => {
    it('create 模式成功：调用 add、关闭表单、重新加载、返回 true', async () => {
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 'new-id' });
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: [{ id: 'new-id' }], total: 1 });

      const store = useAdminStore();
      store.openCreateForm('新建');

      const result = await store.saveRecord('config_mobs', { name: '哥布林' });

      expect(result).toBe(true);
      expect(adminService.add).toHaveBeenCalledWith('config_mobs', { name: '哥布林' });
      expect(store.formConfig.visible).toBe(false);
      expect(adminService.getPagedData).toHaveBeenCalled();
    });

    it('edit 模式成功：调用 update（携带 editingRecord.id）、关闭表单、返回 true', async () => {
      vi.mocked(adminService.update).mockResolvedValueOnce({ success: true });
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: [], total: 0 });

      const store = useAdminStore();
      store.openEditForm({ id: 'r1', name: '旧' }, '编辑');

      const result = await store.saveRecord('config_mobs', { name: '新' });

      expect(result).toBe(true);
      expect(adminService.update).toHaveBeenCalledWith('config_mobs', 'r1', { name: '新' });
      expect(store.formConfig.visible).toBe(false);
    });

    // P15-1032 修复：编辑态忽略表单提交的主键字段，以 editingRecord.id 为准，
    // 杜绝"改 ID 提交假成功、仍写回旧 ID"。
    it('edit 模式：提交数据携带被篡改的主键时，update 仍用 editingRecord.id 且剥离主键字段', async () => {
      vi.mocked(adminService.update).mockResolvedValueOnce({ success: true });
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: [], total: 0 });

      const store = useAdminStore();
      store.openEditForm({ id: 'r1', name: '旧' }, '编辑');

      // 表单里主键被改成 ATTACKER，应被忽略
      const result = await store.saveRecord('config_mobs', { id: 'ATTACKER', name: '新' });

      expect(result).toBe(true);
      // 目标 id 仍是 editingRecord 的 r1，且 payload 中不含 id
      expect(adminService.update).toHaveBeenCalledWith('config_mobs', 'r1', { name: '新' });
      const updatePayload = vi.mocked(adminService.update).mock.calls[0][2] as Record<string, unknown>;
      expect(updatePayload).not.toHaveProperty('id');
    });

    it('create 模式失败：返回 false 且不关闭表单', async () => {
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: false, error: '重复' });

      const store = useAdminStore();
      store.openCreateForm('新建');

      const result = await store.saveRecord('config_mobs', { name: 'x' });

      expect(result).toBe(false);
      expect(store.formConfig.visible).toBe(true);
    });

    it('edit 模式失败：返回 false 且不关闭表单', async () => {
      vi.mocked(adminService.update).mockResolvedValueOnce({ success: false, error: '不存在' });

      const store = useAdminStore();
      store.openEditForm({ id: 'r1' }, '编辑');

      const result = await store.saveRecord('config_mobs', { name: 'x' });

      expect(result).toBe(false);
      expect(store.formConfig.visible).toBe(true);
    });

    // N-01：配置类校验的中文原因必须留给 UI，不能只返回 false
    it('N-01：校验失败时 lastSaveError 保存中文原因，成功时清空', async () => {
      vi.mocked(adminService.add).mockResolvedValueOnce({
        success: false,
        error: '附魔条目校验未通过，已拒绝写入：成功率必须是 0~100 的整数',
      });

      const store = useAdminStore();
      store.openCreateForm('新建');

      expect(await store.saveRecord('config_enchant_definitions', { id: 'ench_x' })).toBe(false);
      expect(store.lastSaveError).toContain('成功率必须是 0~100 的整数');

      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 'ench_ok' });
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: [], total: 0 });
      expect(await store.saveRecord('config_enchant_definitions', { id: 'ench_ok' })).toBe(true);
      expect(store.lastSaveError).toBeNull();
    });
  });

  // -------------------- Actions: deleteRecord --------------------
  describe('Actions: deleteRecord', () => {
    it('成功：调用 delete、重新加载、返回 true', async () => {
      vi.mocked(adminService.delete).mockResolvedValueOnce({ success: true });
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: [], total: 0 });

      const store = useAdminStore();
      const result = await store.deleteRecord('config_mobs', 'm1');

      expect(result).toBe(true);
      // P15-934：store.deleteRecord 增加可选 options（非 UI 默认 undefined，交由 service 门禁阻断）
      expect(adminService.delete).toHaveBeenCalledWith('config_mobs', 'm1', undefined);
      expect(adminService.getPagedData).toHaveBeenCalled();
    });

    it('失败：返回 false', async () => {
      vi.mocked(adminService.delete).mockResolvedValueOnce({ success: false, error: '不存在' });

      const store = useAdminStore();
      const result = await store.deleteRecord('config_mobs', 'm1');

      expect(result).toBe(false);
    });
  });

  // -------------------- Actions: importRecords --------------------
  /**
   * P15-932 修复后口径：主键校验、数值转换与整批事务写入已下沉 adminService.bulkAdd
   * （行级校验/事务语义在 test/admin/service.test.ts 覆盖），
   * store 仅负责委派调用与 { success, fail, errors } 结果映射。
   */
  describe('Actions: importRecords', () => {
    it('整批委派 service.bulkAdd 并回传成功条数（P15-932）', async () => {
      // Arrange
      const records = [
        { id: 'm1', name: '哥布林' },
        { id: 'm2', name: '骷髅' },
      ];
      const store = useAdminStore();

      // Act
      const result = await store.importRecords('config_mobs', records);

      // Assert
      expect(result).toEqual({ success: 2, fail: 0, errors: [] });
      expect(adminService.bulkAdd).toHaveBeenCalledTimes(1);
      expect(adminService.bulkAdd).toHaveBeenCalledWith('config_mobs', records);
    });

    it('事务前行级校验错误映射为行号错误，整批计失败（P15-951/P15-932）', async () => {
      // Arrange：第 2 行缺主键，service 整批拒绝并回传行级原因
      vi.mocked(adminService.bulkAdd).mockResolvedValueOnce({
        success: false,
        errors: [{ row: 2, reason: '缺少主键字段「id」' }],
        error: '校验失败 1 条，整批未导入',
      });
      const store = useAdminStore();

      // Act
      const result = await store.importRecords('config_mobs', [
        { id: 'm1', name: '哥布林' },
        { name: '无名怪物' },
        { id: 'm3', name: '骷髅' },
      ]);

      // Assert：整批回滚语义下 fail = 提交条数
      expect(result.success).toBe(0);
      expect(result.fail).toBe(3);
      expect(result.errors).toEqual([{ row: 2, reason: '缺少主键字段「id」' }]);
    });

    it('事务整体失败时回传整体回滚原因（P15-932）', async () => {
      // Arrange：无行级错误，写入阶段事务失败（已回滚）
      vi.mocked(adminService.bulkAdd).mockResolvedValueOnce({
        success: false,
        errors: [],
        error: '整批写入失败，已回滚：模拟写入失败',
      });
      const store = useAdminStore();

      // Act
      const result = await store.importRecords('config_mobs', [{ id: 'm1', name: '哥布林' }]);

      // Assert
      expect(result.success).toBe(0);
      expect(result.fail).toBe(1);
      expect(result.errors[0].reason).toContain('已回滚');
    });

    it('整批失败时不失效运行时缓存，但仍刷新列表数据（P15-932）', async () => {
      // Arrange：物品表导入失败
      vi.mocked(adminService.bulkAdd).mockResolvedValueOnce({
        success: false,
        errors: [{ row: 1, reason: '字段「value」需要数值，收到「abc」' }],
        error: '校验失败 1 条，整批未导入',
      });
      const store = useAdminStore();

      // Act
      const result = await store.importRecords('config_items', [{ id: 'i1', name: '药水', value: 'abc' }]);

      // Assert：数据未变更 → 不触发模板缓存失效；列表仍重新加载
      expect(result.fail).toBe(1);
      expect(runtimeMocks.templateCacheInvalidate).not.toHaveBeenCalled();
      expect(runtimeMocks.loadItemTemplates).not.toHaveBeenCalled();
      expect(adminService.getPagedData).toHaveBeenCalled();
    });
  });

  // -------------------- Actions: P15-304 物品/装备模板变更的运行时缓存联动 --------------------
  describe('Actions: P15-304 物品/装备模板变更联动统一模板缓存与背包模板', () => {
    it('saveRecord 保存 config_items：失效统一模板缓存并刷新背包模板', async () => {
      // Arrange
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 'i1' });
      const store = useAdminStore();
      store.openCreateForm('新建物品');

      // Act
      const result = await store.saveRecord('config_items', { id: 'i1', name: '生命药水' });

      // Assert
      expect(result).toBe(true);
      expect(runtimeMocks.templateCacheInvalidate).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.loadItemTemplates).toHaveBeenCalledTimes(1);
    });

    it('saveRecord 保存 config_equipment_items：同样触发两处失效', async () => {
      // Arrange
      vi.mocked(adminService.update).mockResolvedValueOnce({ success: true });
      const store = useAdminStore();
      store.openEditForm({ id: 'e1', name: '铁剑' }, '编辑装备');

      // Act
      await store.saveRecord('config_equipment_items', { name: '精钢剑' });

      // Assert
      expect(runtimeMocks.templateCacheInvalidate).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.loadItemTemplates).toHaveBeenCalledTimes(1);
    });

    it('deleteRecord 删除 config_items：失效口径与保存一致', async () => {
      // Arrange
      vi.mocked(adminService.delete).mockResolvedValueOnce({ success: true });

      // Act
      const store = useAdminStore();
      const result = await store.deleteRecord('config_items', 'i1');

      // Assert
      expect(result).toBe(true);
      expect(runtimeMocks.templateCacheInvalidate).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.loadItemTemplates).toHaveBeenCalledTimes(1);
    });

    it('resetTable 重置 items 表：按 dbTable（config_items）触发失效', async () => {
      // Arrange
      vi.mocked(adminService.resetToDefaults).mockResolvedValueOnce({ success: true });

      // Act
      const store = useAdminStore();
      const result = await store.resetTable('items');

      // Assert
      expect(result).toBe(true);
      expect(adminService.resetToDefaults).toHaveBeenCalledWith('config_items');
      expect(runtimeMocks.templateCacheInvalidate).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.loadItemTemplates).toHaveBeenCalledTimes(1);
    });

    it('importRecords 批量导入物品：导入完成后触发失效', async () => {
      // Arrange
      const records = [{ id: 'i1', name: '生命药水' }, { id: 'i2', name: ' mana 药水' }];

      // Act
      const store = useAdminStore();
      const result = await store.importRecords('config_items', records);

      // Assert
      expect(result.success).toBe(2);
      expect(runtimeMocks.templateCacheInvalidate).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.loadItemTemplates).toHaveBeenCalledTimes(1);
    });

    it('非物品表（config_mobs）：两处模板失效均不触发', async () => {
      // Arrange
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 'm1' });

      // Act
      const store = useAdminStore();
      store.openCreateForm('新建怪物');
      await store.saveRecord('config_mobs', { id: 'm1', name: '哥布林' });

      // Assert
      expect(runtimeMocks.templateCacheInvalidate).not.toHaveBeenCalled();
      expect(runtimeMocks.loadItemTemplates).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions: P19-004 配置缓存「失效 + 回填」合一 --------------------
  describe('Actions: P19-004 天赋/被动/套装写库后失效并回填配置缓存', () => {
    it.each([
      ['config_class_talents', 'talents'],
      ['config_class_passives', 'passives'],
      ['config_set_definitions', 'sets'],
    ] as const)('保存 %s：按分类走 refresh（内含 invalidate），不得只失效不回填', async (dbTable, category) => {
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 'x1' });
      const store = useAdminStore();
      store.openCreateForm('新建');

      const result = await store.saveRecord(dbTable, { id: 'x1' });

      expect(result).toBe(true);
      expect(runtimeMocks.configCacheRefresh).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.configCacheRefresh).toHaveBeenCalledWith(category);
      // 回填合一由 configCache.refresh 内部完成，store 侧不再单独调 invalidate
      expect(runtimeMocks.configCacheInvalidate).not.toHaveBeenCalled();
    });

    it('回填抛错：保存仍返回 true，只中文上报（DB 写入已成功）', async () => {
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 't1' });
      runtimeMocks.configCacheRefresh.mockRejectedValueOnce(new Error('回填失败'));
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const store = useAdminStore();
      store.openCreateForm('新建天赋');

      const result = await store.saveRecord('config_class_talents', { id: 't1' });

      expect(result).toBe(true);
      expect(runtimeMocks.errorReport).toHaveBeenCalledTimes(1);
      const context = (runtimeMocks.errorReport.mock.calls[0][2] as { context: string }).context;
      expect(context).toContain('配置缓存回填失败');
      errSpy.mockRestore();
    });

    it('删除 / 重置 / 批量导入三类写库入口同样走 refresh（口径收口在 invalidateConfigCache）', async () => {
      vi.mocked(adminService.delete).mockResolvedValueOnce({ success: true });
      vi.mocked(adminService.resetToDefaults).mockResolvedValueOnce({ success: true });
      const store = useAdminStore();

      await store.deleteRecord('config_set_definitions', 's1');
      expect(runtimeMocks.configCacheRefresh).toHaveBeenLastCalledWith('sets');

      await store.resetTable('setDefinitions');
      expect(runtimeMocks.configCacheRefresh).toHaveBeenLastCalledWith('sets');

      await store.importRecords('config_class_passives', [{ id: 'p1' }]);
      expect(runtimeMocks.configCacheRefresh).toHaveBeenLastCalledWith('passives');
      expect(runtimeMocks.configCacheRefresh).toHaveBeenCalledTimes(3);
    });
  });

  // -------------------- Actions: P19-005 基础数据写库后广播 GAME_DATA_UPDATED --------------------
  describe('Actions: P19-005 阵营/种族/职业写库后广播基础数据变更', () => {
    it.each([
      ['config_factions', 'faction'],
      ['config_races', 'race'],
      ['config_classes', 'class'],
    ] as const)('保存 %s：广播 type=%s 的全量变更，让 baseStore 重载本地缓存', async (dbTable, entityType) => {
      vi.mocked(adminService.add).mockResolvedValueOnce({ success: true, data: 'b1' });
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const store = useAdminStore();
      store.openCreateForm('新建');

      await store.saveRecord(dbTable, { id: 'b1', name: '新实体' });

      const call = emitSpy.mock.calls.find(([evt]) => evt === GameEvents.GAME_DATA_UPDATED);
      expect(call).toBeTruthy();
      expect(call?.[1]).toEqual({ type: entityType, action: 'bulk', id: '*' });
      emitSpy.mockRestore();
    });

    it('resetTable 重置 races 表：同样广播种族全量变更', async () => {
      vi.mocked(adminService.resetToDefaults).mockResolvedValueOnce({ success: true });
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const store = useAdminStore();

      await store.resetTable('races');

      const call = emitSpy.mock.calls.find(([evt]) => evt === GameEvents.GAME_DATA_UPDATED);
      expect(call?.[1]).toEqual({ type: 'race', action: 'bulk', id: '*' });
      emitSpy.mockRestore();
    });

    it('其它表（config_mobs / config_items）不广播基础数据变更', async () => {
      vi.mocked(adminService.add).mockResolvedValue({ success: true, data: 'm1' });
      const emitSpy = vi.spyOn(eventBus, 'emit');
      const store = useAdminStore();
      store.openCreateForm('新建');

      await store.saveRecord('config_mobs', { id: 'm1' });
      await store.saveRecord('config_items', { id: 'i1' });

      expect(emitSpy.mock.calls.every(([evt]) => evt !== GameEvents.GAME_DATA_UPDATED)).toBe(true);
      emitSpy.mockRestore();
    });
  });

  // -------------------- Actions: doSearch --------------------
  describe('Actions: doSearch', () => {
    it('设置 searchKeyword 并触发 getPagedData 加载', async () => {
      const result = [{ id: 'm1', name: '哥布林' }];
      vi.mocked(adminService.getPagedData).mockResolvedValueOnce({ data: result, total: 1 });

      const store = useAdminStore();
      await store.doSearch('哥布林');

      expect(store.searchKeyword).toBe('哥布林');
      expect(adminService.getPagedData).toHaveBeenCalledWith(
        'config_mobs', 1, 20,
        expect.objectContaining({ keyword: '哥布林' }),
      );
      expect(store.tableData).toEqual(result);
    });
  });

  // -------------------- Actions: loadReferenceData --------------------
  describe('Actions: loadReferenceData', () => {
    it('并行加载 4 张参考表并转换为下拉选项，大陆按 type 过滤', async () => {
      vi.mocked(adminService.getAll).mockImplementation(async () => {
        // 默认实现返回 []，这里用 mockResolvedValueOnce 逐表覆盖
        return [];
      });
      const factions = [{ id: 'alliance', name: '联盟' }];
      const races = [{ id: 'human', name: '人类' }];
      const classes = [{ id: 'warrior', name: '战士' }];
      const locations = [
        { id: 'east', name: '东部大陆', type: 'continent' },
        { id: 'stormwind', name: '暴风城', type: 'city' },
        { id: 'west', name: '西部大陆', type: 'continent' },
      ];
      vi.mocked(adminService.getAll)
        .mockResolvedValueOnce(factions)
        .mockResolvedValueOnce(races)
        .mockResolvedValueOnce(classes)
        .mockResolvedValueOnce(locations);

      const store = useAdminStore();
      await store.loadReferenceData();

      expect(store.referenceFactions).toEqual([{ value: 'alliance', label: '联盟' }]);
      expect(store.referenceRaces).toEqual([{ value: 'human', label: '人类' }]);
      expect(store.referenceClasses).toEqual([{ value: 'warrior', label: '战士' }]);
      expect(store.referenceLocations).toEqual([
        { value: 'east', label: '东部大陆' },
        { value: 'stormwind', label: '暴风城' },
        { value: 'west', label: '西部大陆' },
      ]);
      // referenceContinents 仅包含 type==='continent' 的项
      expect(store.referenceContinents).toEqual([
        { value: 'east', label: '东部大陆' },
        { value: 'west', label: '西部大陆' },
      ]);
    });
  });
});
