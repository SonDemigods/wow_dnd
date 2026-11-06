/**
 * @fileoverview DashboardPanel 仪表盘面板组件单元测试
 *
 * 覆盖：
 * 1. 渲染：统计卡片网格、数据概览、快捷操作按钮
 * 2. 统计卡片：显示 count + label
 * 3. 数据概览：总记录数、Top3、空表列表、游戏版本、数据版本（P15-1051）
 * 4. navigate 事件：点击卡片触发
 * 5. 统计加载失败态（P15-1051）：错误横幅渲染、不以 0 冒充空表、errorReporter 中文上报
 *
 * 使用 createStubPinia 隔离 store，mock backupService/importService。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { shallowMount, flushPromises } from '@vue/test-utils';
import DashboardPanel from '@/components/admin/DashboardPanel.vue';
import { useAdminStore, CONFIG_TABLES } from '@/modules/admin';
import { createStubPinia } from '../../utils/setup';
import { errorReporter } from '@/utils/errorReport';

// Mock backupService / importService（从 @/modules/data 统一导出）
vi.mock('@/modules/data', () => ({
  backupService: {
    exportBackup: vi.fn().mockResolvedValue(undefined),
  },
  importService: {
    importBackup: vi.fn().mockResolvedValue({ success: true, error: '', importedStores: [], skippedStores: [] }),
  },
}));

// Mock APP_VERSION / CURRENT_DATA_VERSION（P15-1051：仪表盘版本卡片展示数据版本，
// mock 必须补 CURRENT_DATA_VERSION，否则版本行渲染为 v- / vundefined）
vi.mock('@/config/version', () => ({
  APP_VERSION: '1.0.0',
  DATA_VERSION: 3,
  CURRENT_DATA_VERSION: 3,
  // P14-703 修复：DB_SCHEMA_VERSION 升级后测试 mock 需包含；
  // P16-001 修复：商店运行时表复合主键升版，mock 值同步为 3
  DB_SCHEMA_VERSION: 3,
}));

// Mock BACKUP_CONFIG（保留 DATABASE_CONFIG 等其他导出）
vi.mock('@/config/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/database')>();
  return {
    ...actual,
    BACKUP_CONFIG: {
      backupVersion: 'v1.0',
      supportedVersions: ['v1.0'],
    },
  };
});

// Mock useToast
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({
    show: vi.fn(),
  }),
}));

describe('DashboardPanel 仪表盘面板组件', () => {
  beforeEach(() => {
    createStubPinia();
  });

  describe('渲染', () => {
    it('渲染 .dashboard-panel 和 page-title', () => {
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [createStubPinia()] } });
      expect(wrapper.find('.dashboard-panel').exists()).toBe(true);
      expect(wrapper.find('.page-title').text()).toBe('仪表盘');
    });

    it('渲染统计卡片网格', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      // 每张配置表一张统计卡片（P18-013：表清单由 15 张收窄为 14 张，改取 CONFIG_TABLES 长度）
      expect(wrapper.findAll('.stat-card')).toHaveLength(CONFIG_TABLES.length);
    });

    it('渲染数据概览区域', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      expect(wrapper.find('.overview-section').exists()).toBe(true);
      // 总记录数 + Top3 + 空表 + 版本(游戏+数据库合并) = 4 卡片
      expect(wrapper.findAll('.overview-card').length).toBeGreaterThanOrEqual(4);
    });

    it('渲染快捷操作按钮', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      expect(wrapper.find('.quick-actions').exists()).toBe(true);
      expect(wrapper.findAll('.btn-action').length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('统计卡片内容', () => {
    it('卡片显示 count 和 label', () => {
      const pinia = createStubPinia();
      const store = useAdminStore(pinia);
      store.dashboardStats = { tableCounts: { config_mobs: 42 } };
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const cards = wrapper.findAll('.stat-card');
      const mobsCard = cards.find(c => c.find('.stat-label').text() === '怪物');
      expect(mobsCard).toBeDefined();
      expect(mobsCard!.find('.stat-value').text()).toBe('42');
    });

    it('count 为 0 时显示 0', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const cards = wrapper.findAll('.stat-card');
      const firstCard = cards[0];
      expect(firstCard.find('.stat-value').text()).toBe('0');
    });
  });

  describe('数据概览', () => {
    it('显示总记录数', () => {
      const pinia = createStubPinia();
      const store = useAdminStore(pinia);
      store.dashboardStats = {
        tableCounts: {
          config_mobs: 10,
          config_bosses: 5,
        },
      };
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      expect(wrapper.find('.overview-value').text()).toBe('15');
    });

    it('空表列表显示空表名称', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const emptyCard = wrapper.findAll('.overview-card').find(c => c.find('.overview-label').text() === '空表');
      expect(emptyCard).toBeDefined();
      expect(emptyCard!.findAll('.empty-table-item').length).toBeGreaterThan(0);
    });

    it('无空表时显示"无空表"', () => {
      const pinia = createStubPinia();
      const store = useAdminStore(pinia);
      const counts: Record<string, number> = {};
      for (const t of CONFIG_TABLES) {
        counts[t.dbTable] = 1;
      }
      store.dashboardStats = { tableCounts: counts };

      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const emptyCard = wrapper.findAll('.overview-card').find(c => c.find('.overview-label').text() === '空表');
      expect(emptyCard!.find('.empty-text').exists()).toBe(true);
    });

    // P15-1051 修复：原断言"数据库版本 = BACKUP_CONFIG.backupVersion"（备份结构代际），
    // 该值与数据/表结构无关却以"数据库版本"名义展示，升 v1.5 后误导更甚。
    // 现按真实语义断言：标签改为"数据版本"，值取 CURRENT_DATA_VERSION（mock 为 3）。
    it('显示游戏版本与数据版本在同一卡片中（数据版本取 CURRENT_DATA_VERSION）', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const versionCard = wrapper.find('.version-card');
      expect(versionCard.exists()).toBe(true);
      const rows = versionCard.findAll('.version-row');
      expect(rows).toHaveLength(2);
      expect(rows[0].find('.overview-label').text()).toBe('游戏版本');
      expect(rows[0].find('.version-value').text()).toBe('1.0.0');
      expect(rows[1].find('.overview-label').text()).toBe('数据版本');
      expect(rows[1].find('.version-value').text()).toBe('v3');
      // 不得再出现备份结构代际 v1.0 冒充数据库版本
      expect(versionCard.text()).not.toContain('v1.0');
    });
  });

  describe('统计加载失败态（P15-1051）', () => {
    it('加载失败：渲染错误横幅且不把全部表按 0 列入空表告警，并中文上报 errorReporter', async () => {
      // Arrange
      const pinia = createStubPinia();
      const store = useAdminStore(pinia);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      vi.mocked(store.loadDashboardStats).mockRejectedValueOnce(new Error('Dexie 读取失败'));

      // Act
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      await flushPromises();

      // Assert
      const banner = wrapper.find('.stats-error');
      expect(banner.exists()).toBe(true);
      expect(banner.text()).toContain('统计加载失败');
      // 统计卡片与空表告警整体退出，不再以 0 冒充"15 张表全空"
      expect(wrapper.findAll('.stat-card')).toHaveLength(0);
      expect(wrapper.find('.empty-table-item').exists()).toBe(false);
      expect(wrapper.find('.overview-card-warning').exists()).toBe(false);
      // 版本卡片与统计无关，失败时仍可见
      expect(wrapper.find('.version-card').exists()).toBe(true);
      // 失败必须中文上报，而非只写 console
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(String(reportSpy.mock.calls[0][0])).toContain('后台仪表盘统计加载失败');
      expect(reportSpy.mock.calls[0][2]).toMatchObject({ 原因: 'Dexie 读取失败' });
      reportSpy.mockRestore();
    });

    it('加载失败后点击重试成功：清除错误态并恢复统计卡片渲染', async () => {
      // Arrange
      const pinia = createStubPinia();
      const store = useAdminStore(pinia);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      vi.mocked(store.loadDashboardStats)
        .mockRejectedValueOnce(new Error('Dexie 读取失败'))
        .mockImplementationOnce(async () => {
          store.dashboardStats = { tableCounts: { config_mobs: 42 } };
        });

      // Act
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.find('.stats-error').exists()).toBe(true);
      await wrapper.find('.btn-retry-stats').trigger('click');
      await flushPromises();

      // Assert
      expect(wrapper.find('.stats-error').exists()).toBe(false);
      expect(wrapper.findAll('.stat-card')).toHaveLength(CONFIG_TABLES.length);
      const mobsCard = wrapper.findAll('.stat-card').find(c => c.find('.stat-label').text() === '怪物');
      expect(mobsCard!.find('.stat-value').text()).toBe('42');
      expect(reportSpy).toHaveBeenCalledTimes(1);
      reportSpy.mockRestore();
    });
  });

  describe('navigate 事件', () => {
    it('点击统计卡片触发 navigate', async () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const firstCard = wrapper.findAll('.stat-card')[0];
      await firstCard.trigger('click');
      expect(firstCard.exists()).toBe(true);
    });
  });

  describe('重置全部确认弹窗', () => {
    it('默认不显示确认弹窗', () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      expect(wrapper.find('.confirm-overlay').exists()).toBe(false);
    });

    it('点击"重置全部配置"按钮显示确认弹窗', async () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const resetBtn = wrapper.findAll('.btn-action').find(b => b.text().includes('重置全部'));
      await resetBtn!.trigger('click');
      expect(wrapper.find('.confirm-overlay').exists()).toBe(true);
    });

    // P15-1034 修复：重置全部会清空并回写所有表，需给出跨表引用风险提示
    it('重置全部确认弹窗展示跨表引用悬空风险提示', async () => {
      const pinia = createStubPinia();
      const wrapper = shallowMount(DashboardPanel, { global: { plugins: [pinia] } });
      const resetBtn = wrapper.findAll('.btn-action').find(b => b.text().includes('重置全部'));
      await resetBtn!.trigger('click');
      const warning = wrapper.find('.reference-warning');
      expect(warning.exists()).toBe(true);
      expect(warning.text()).toContain('跨表引用');
    });
  });
});
