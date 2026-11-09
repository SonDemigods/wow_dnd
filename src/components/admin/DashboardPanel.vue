<template>
  <div class="dashboard-panel">
    <h2 class="page-title">仪表盘</h2>

    <!-- P15-1051 修复：统计加载失败时显示错误横幅与重试入口，不再以 0 冒充空表 -->
    <div v-if="statsError" class="stats-error">
      <span class="stats-error-text">统计加载失败，请重试或检查数据库状态</span>
      <button class="btn btn-secondary btn-retry-stats" @click="refreshStats">重试</button>
    </div>

    <!-- 统计卡片网格 -->
    <div v-else class="stats-grid">
      <div
        v-for="table in configTables"
        :key="table.key"
        class="stat-card stat-card-small"
        @click="$emit('navigate', table.key)"
      >
        <div class="stat-value">
          {{ store.dashboardStats.tableCounts[table.dbTable] || 0 }}
        </div>
        <div class="stat-label">{{ table.label }}</div>
      </div>
    </div>

    <!-- 数据概览 -->
    <div class="overview-section">
      <h3 class="section-title">数据概览</h3>
      <div class="overview-grid">
        <!-- P15-1051 修复：统计加载失败时，总记录数/Top3/空表均无可信数据，
             整组隐藏（原实现全部按 0 渲染并把 15 张表全列入"空表"告警）；
             版本卡片与统计无关，保持常驻可见 -->
        <template v-if="!statsError">
          <div class="overview-card">
            <div class="overview-label">总记录数</div>
            <div class="overview-value">{{ totalRecords }}</div>
          </div>
          <div class="overview-card">
            <div class="overview-label">最活跃的表</div>
            <div class="overview-value-small">
              <div v-for="item in topTables" :key="item.key" class="top-table-item">
                <span class="top-table-name">{{ item.label }}</span>
                <span class="top-table-count">{{ item.count }}</span>
              </div>
            </div>
          </div>
          <div class="overview-card" :class="{ 'overview-card-warning': emptyTables.length > 0 }">
            <div class="overview-label">空表</div>
            <div class="overview-value-small">
              <span v-if="emptyTables.length === 0" class="empty-text">无空表</span>
              <span v-for="item in emptyTables" :key="item.key" class="empty-table-item">
                {{ item.label }}
              </span>
            </div>
          </div>
        </template>
        <div class="overview-card version-card">
          <div class="version-row">
            <span class="overview-label">游戏版本</span>
            <span class="version-value">{{ appVersion }}</span>
          </div>
          <div class="version-row">
            <span class="overview-label">数据版本</span>
            <span class="version-value">{{ dataVersion }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 快捷操作 -->
    <div class="quick-actions-section">
      <h3 class="section-title">快捷操作</h3>
      <div class="quick-actions">
        <button class="btn btn-action" :disabled="exporting" @click="handleExportBackup">
          {{ exporting ? '备份中…' : '全局备份' }}
        </button>
        <label class="btn btn-action" :class="{ 'btn-busy': importing }">
          {{ importing ? '恢复中…' : '全局恢复' }}
          <input
            type="file"
            accept=".json"
            class="hidden-file-input"
            :disabled="importing"
            @change="handleImportBackup"
          />
        </label>
        <button
          class="btn btn-action btn-danger"
          :disabled="resetting"
          @click="showResetAllConfirm = true"
        >
          {{ resetting ? `重置中 (${resetDone}/${configTables.length})` : '重置全部配置' }}
        </button>
      </div>
    </div>

    <!-- 重置全部确认弹窗 -->
    <div v-if="showResetAllConfirm" class="confirm-overlay" @click.self="showResetAllConfirm = false">
      <div class="confirm-dialog">
        <div class="confirm-header">
          <h3>确认重置全部配置</h3>
        </div>
        <div class="confirm-body">
          <p>
            此操作将清空并重置全部 {{ configTables.length }} 张配置表为默认值。<strong>当前所有配置数据将丢失！</strong>
            「职业专属装备」（config_class_equipment）属全局备份的镜像表，不参与重置，其数据不受影响。
          </p>
          <p class="warning-text">建议先执行"全局备份"。</p>
          <p class="reference-warning">
            重置会清空并回写全部配置表，自定义记录中被其他表引用的主键将随之消失，
            可能造成跨表引用悬空（如任务区域、职业技能限制、套装归属等）。
          </p>
        </div>
        <div class="confirm-footer">
          <button class="btn btn-secondary" @click="showResetAllConfirm = false">取消</button>
          <button class="btn btn-danger" @click="confirmResetAll">确认重置全部</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 仪表盘面板组件
 *
 * 展示：
 * - 各表统计卡片
 * - 数据概览（总记录数 / Top3 / 空表 / 游戏版本 / 数据版本）
 * - 快捷操作（全局备份 / 恢复 / 重置全部配置）
 *
 * P15-1051：仪表盘统计的加载职责由本组件承担（AdminLayout 不再重复加载），
 * 加载失败时中文上报 errorReporter 并渲染错误态，避免以 0 冒充空表。
 */
import { computed, onMounted, ref } from 'vue';
import { useAdminStore } from '@/modules/admin';
import { CONFIG_TABLES } from '@/modules/admin';
import type { ConfigTableName } from '@/modules/admin';
import { backupService, importService } from '@/modules/data';
import { APP_VERSION, CURRENT_DATA_VERSION } from '@/config/version';
import { useToast } from '@/composables/useToast';
import { errorReporter } from '@/utils/errorReport';

const store = useAdminStore();
const configTables = CONFIG_TABLES;
const appVersion = APP_VERSION;
/**
 * P15-1051 修复：原展示 BACKUP_CONFIG.backupVersion 并标为"数据库版本"。
 * backupVersion 是备份文件结构代际（升 v1.5 时与数据字段、Dexie 表结构均无关），
 * 用它充当数据库版本会误导运营判断迁移状态。改为展示当前代码期望的数据版本
 * CURRENT_DATA_VERSION（迁移门禁与导入比较都用这个口径），并按语义把标签改为"数据版本"。
 */
const dataVersion = `v${CURRENT_DATA_VERSION}`;

defineEmits<{
  navigate: [table: ConfigTableName];
}>();

const showResetAllConfirm = ref(false);

// ==================== 统计数据 ====================

/**
 * 统计加载失败标记（P15-1051）
 *
 * 失败时 dashboardStats 仍是初始空对象，所有表计数会被算成 0 并整列进"空表"告警，
 * 用户看到的是一个"看起来很正常但全空"的仪表盘。用该标记切到错误态渲染。
 */
const statsError = ref(false);

/**
 * 加载仪表盘统计（P15-1051）
 *
 * 失败时中文上报 errorReporter（原实现只有 AdminLayout 的一句 console.error，
 * 用户侧无任何提示），并置错误态；成功后清除错误态。
 */
async function refreshStats(): Promise<void> {
  try {
    await store.loadDashboardStats();
    statsError.value = false;
  } catch (e) {
    statsError.value = true;
    errorReporter.report(
      new Error('后台仪表盘统计加载失败'),
      'manual',
      { 场景: '后台管理仪表盘', 原因: e instanceof Error ? e.message : String(e) },
    );
  }
}

onMounted(refreshStats);

/** 总记录数 */
const totalRecords = computed(() => {
  const counts = store.dashboardStats.tableCounts;
  return configTables.reduce((sum, t) => sum + (counts[t.dbTable] || 0), 0);
});

/** 记录数 Top 3 */
const topTables = computed(() => {
  const counts = store.dashboardStats.tableCounts;
  return configTables
    .map(t => ({ key: t.key, label: t.label, count: counts[t.dbTable] || 0 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);
});

/** 空表列表 */
const emptyTables = computed(() => {
  const counts = store.dashboardStats.tableCounts;
  return configTables
    .filter(t => (counts[t.dbTable] || 0) === 0)
    .map(t => ({ key: t.key, label: t.label }));
});

// ==================== 快捷操作 ====================

/**
 * P18-027：三项快捷操作都是「不可中途干预」的批量写入，此前无任何 in-flight 守卫：
 * - 重置全部：确认框立刻关闭后 for 串行 await resetTable 全部配置表各一次（表数取
 *   configTables.length），期间再点一次会让第二轮 resetTable 与第一轮并发交错
 *   （未跑完的表被再次 clear + 写入）；
 * - 全局恢复：文件选择框可再次打开，第二个导入流可与第一个交错；
 * - 全局备份：连点会并发导出两份文件。
 * 三个标志同时充当按钮禁用态与进度文案来源（参照 ArchiveManagerPopup 的 busy 模式）。
 */
const exporting = ref(false);
const importing = ref(false);
const resetting = ref(false);
/** 重置进度：已完成表数（按钮文案显示「重置中 (n/configTables.length)」） */
const resetDone = ref(0);

/** 全局备份 */
async function handleExportBackup(): Promise<void> {
  if (exporting.value) return;
  exporting.value = true;
  try {
    await backupService.exportBackup();
    useToast().show({ message: '全局备份已下载', type: 'success', duration: 2000 });
  } catch (e) {
    console.error('[DashboardPanel] 全局备份失败:', e);
    useToast().show({ message: '备份失败，请查看控制台', type: 'danger', duration: 3000 });
  } finally {
    exporting.value = false;
  }
}

/** 全局恢复 */
async function handleImportBackup(e: Event): Promise<void> {
  if (importing.value) return;
  const target = e.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;
  target.value = '';
  importing.value = true;

  try {
    const result = await importService.importBackup(file);
    if (result.success) {
      useToast().show({ message: '恢复成功，正在刷新数据...', type: 'success', duration: 2000 });
      // P15-1051：走带错误态的 refreshStats，刷新失败不再抛成未处理的 Promise 异常
      await refreshStats();
    } else {
      useToast().show({ message: result.error || '恢复失败', type: 'danger', duration: 3000 });
    }
  } catch (e) {
    console.error('[DashboardPanel] 全局恢复失败:', e);
    useToast().show({ message: '恢复失败，请查看控制台', type: 'danger', duration: 3000 });
  } finally {
    importing.value = false;
  }
}

/** 确认重置全部配置 */
async function confirmResetAll(): Promise<void> {
  if (resetting.value) return;
  showResetAllConfirm.value = false;
  resetting.value = true;
  resetDone.value = 0;
  let success = 0;
  let fail = 0;

  try {
    for (let i = 0; i < configTables.length; i++) {
      try {
        const result = await store.resetTable(configTables[i].key);
        if (result) success++;
        else fail++;
      } catch {
        fail++;
      }
      resetDone.value = i + 1;
    }

    if (fail > 0) {
      useToast().show({
        message: `重置完成：成功 ${success} 表，失败 ${fail} 表`,
        type: 'danger',
        duration: 4000,
      });
    } else {
      useToast().show({
        message: `已重置全部 ${success} 张配置表`,
        type: 'success',
        duration: 2000,
      });
    }

    await refreshStats();
  } finally {
    resetting.value = false;
  }
}
</script>

<style lang="less" scoped>
@import '@/styles/variables.less';

.dashboard-panel {
  flex: 1;
  overflow-y: auto;
}

.page-title {
  color: @accent-color;
  font-size: @font-4xl;
  margin: 0 0 24px;
}

// ==================== 统计加载失败态（P15-1051） ====================
.stats-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: @spacing-lg;
  margin-bottom: 32px;
  padding: @spacing-3xl @spacing-4xl;
  background: rgba(255, 68, 68, 0.08);
  border: 1px solid @danger-color;
  border-radius: @radius-lg;

  .stats-error-text {
    color: @danger-color;
    font-size: @font-base;
  }
}

// ==================== 统计卡片 ====================
.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 16px;
  margin-bottom: 32px;
}

.stat-card {
  background: @secondary-bg;
  border: 1px solid @border-color;
  border-radius: @radius-lg;
  padding: @spacing-4xl;
  text-align: center;
  cursor: default;

  .stat-value {
    font-size: @font-4xl;
    font-weight: @font-weight-bold;
    color: @accent-color;
  }

  .stat-label {
    font-size: @font-base;
    color: @text-secondary;
    margin-top: 6px;
  }

  &-small {
    cursor: pointer;
    transition: border-color @transition-quick;

    &:hover {
      border-color: @accent-color;
    }
  }
}

// ==================== 数据概览 ====================
.overview-section {
  margin-bottom: 32px;
}

.section-title {
  color: @text-primary;
  font-size: @font-xl;
  margin: 0 0 @spacing-4xl;
}

.overview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 16px;
}

.overview-card {
  background: @secondary-bg;
  border: 1px solid @border-color;
  border-radius: @radius-lg;
  padding: @spacing-4xl;

  &-warning {
    border-color: @danger-color;
  }
}

.version-card {
  .flex-col();
  gap: @spacing-lg;
}

.version-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.version-value {
  font-size: @font-md;
  font-weight: @font-weight-semibold;
  color: @accent-color;
}

.overview-label {
  font-size: @font-sm;
  color: @text-secondary;
  margin-bottom: @spacing-lg;
}

.overview-value {
  font-size: @font-5xl;
  font-weight: @font-weight-bold;
  color: @accent-color;
}

.overview-value-small {
  font-size: @font-md;
  color: @text-primary;
  .flex-col();
  gap: @spacing-sm;
}

.top-table-item {
  display: flex;
  justify-content: space-between;
  align-items: center;

  .top-table-name { color: @text-secondary; }
  .top-table-count { color: @accent-color; font-weight: @font-weight-bold; }
}

.empty-text {
  color: @text-secondary;
  font-size: @font-sm;
}

.empty-table-item {
  color: @danger-color;
  font-size: @font-sm;

  &::after {
    content: '、';
  }

  &:last-child::after {
    content: '';
  }
}

// ==================== 快捷操作 ====================
.quick-actions-section {
  margin-bottom: 32px;
}

.quick-actions {
  display: flex;
  gap: @spacing-lg;
  flex-wrap: wrap;
}

.btn {
  .admin-btn-base(@spacing-4xl);
  position: relative;

  &-action {
    background: @white-05;
    color: @text-primary;

    &:hover {
      background: @white-10;
    }
  }

  &-secondary {
    background: transparent;
    color: @text-primary;
  }

  &-danger {
    background: rgba(255, 68, 68, 0.15);
    color: @danger-color;
    border-color: @danger-color;

    &:hover {
      background: rgba(255, 68, 68, 0.25);
    }
  }

  // P18-027：批量操作在途期间的禁用态（label 无法用 :disabled，故用 .btn-busy）
  &:disabled,
  &-busy {
    opacity: 0.5;
    cursor: not-allowed;

    &:hover {
      opacity: 0.5;
    }
  }
}

.hidden-file-input {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  cursor: pointer;
}

// ==================== 确认弹窗 ====================
.confirm-overlay {
  .overlay-mask(@overlay-deep; @z-combat-overlay);
}

.confirm-dialog {
  background: @secondary-bg;
  border: 2px solid @border-color;
  border-radius: @radius-xl;
  width: 450px;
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

  .warning-text {
    color: @warning-color;
    font-size: @font-sm;
    margin-top: @spacing-lg;
  }

  .reference-warning {
    color: @danger-color;
    font-size: @font-sm;
    margin-top: @spacing-lg;
  }
}

.confirm-footer {
  display: flex;
  justify-content: flex-end;
  gap: @spacing-lg;
  padding: @spacing-3xl @spacing-4xl;
  border-top: 1px solid @border-color;
}
</style>
