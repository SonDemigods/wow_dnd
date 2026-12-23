/**
 * @fileoverview P18-014 回归测试：services/RuntimeCacheService（全量改写后的运行时缓存收口）
 *
 * 背景：导入备份 / 数据迁移 / 修复基础数据都会整体重写 config 表，但运行时缓存
 * （物品与装备模板、天赋树、职业被动、套装定义）仍是旧代：DB 已是新配置而渲染与结算
 * 按旧值，期间任何落库还会把旧配置固化进角色数据。修复方式是三条路径共用
 * DATA_IMPORTED 信号，由本服务统一失效并重建缓存。
 *
 * 覆盖：
 * - 失效必须先于回填（两处缓存都带代际号，先 invalidate 才能丢弃在途旧代加载结果）
 * - 回填不可省：configCache 同步 getter 与背包 itemTemplates 失效后为空
 * - 两处回填各自失败只上报不抛出，互不阻断
 * - DATA_IMPORTED 驱动失效重建；注销函数生效后不再响应
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eventBus, GameEvents } from '@/modules/bus';
import { errorReporter } from '@/utils/errorReport';

const { mocks, calls } = vi.hoisted(() => ({
  /** 共享调用序列：用于锁「先失效、后回填」的相对位置（顺序断言） */
  calls: [] as string[],
  mocks: {
    configInvalidate: null as unknown as (() => void),
    configLoadAll: null as unknown as (() => Promise<void>),
    templateInvalidate: null as unknown as (() => void),
    loadItemTemplates: null as unknown as (() => Promise<void>),
  },
}));

const mockState = vi.hoisted(() => ({
  configLoadAllError: null as Error | null,
  loadItemTemplatesError: null as Error | null,
}));

vi.mock('@/modules/config', () => ({
  configCache: {
    invalidate: () => {
      mocks.configInvalidate();
      calls.push('configCache.invalidate');
    },
    loadAll: async () => {
      calls.push('configCache.loadAll');
      if (mockState.configLoadAllError) throw mockState.configLoadAllError;
    },
  },
}));

vi.mock('@/modules/item-template', () => ({
  unifiedItemTemplateCache: {
    invalidate: () => {
      calls.push('unifiedItemTemplateCache.invalidate');
      mocks.templateInvalidate();
    },
  },
}));

vi.mock('@/modules/inventory', () => ({
  useInventoryStore: () => ({
    loadItemTemplates: async () => {
      calls.push('inventory.loadItemTemplates');
      if (mockState.loadItemTemplatesError) throw mockState.loadItemTemplatesError;
    },
  }),
}));

const { invalidateAllConfigCaches, setupRuntimeCacheInvalidation } = await import(
  '@/services/RuntimeCacheService'
);

/** 等待事件监听内的异步失效流程跑完 */
async function flushAsync(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('P18-014 RuntimeCacheService 运行时配置缓存收口', () => {
  let reportSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    calls.length = 0;
    mockState.configLoadAllError = null;
    mockState.loadItemTemplatesError = null;
    mocks.configInvalidate = vi.fn();
    mocks.configLoadAll = vi.fn();
    mocks.templateInvalidate = vi.fn();
    mocks.loadItemTemplates = vi.fn();
    reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
  });

  afterEach(() => {
    reportSpy.mockRestore();
  });

  describe('invalidateAllConfigCaches', () => {
    it('两处缓存先失效后回填，顺序为「全部失效 → 再回填」', async () => {
      await invalidateAllConfigCaches();

      expect(calls).toEqual([
        'configCache.invalidate',
        'unifiedItemTemplateCache.invalidate',
        'configCache.loadAll',
        'inventory.loadItemTemplates',
      ]);
      expect(mocks.configInvalidate).toHaveBeenCalledTimes(1);
      expect(mocks.templateInvalidate).toHaveBeenCalledTimes(1);
      expect(reportSpy).not.toHaveBeenCalled();
    });

    it('配置缓存回填失败：上报后仍继续重建物品模板，且不向调用方抛出', async () => {
      mockState.configLoadAllError = new Error('天赋表读取失败');

      await expect(invalidateAllConfigCaches()).resolves.toBeUndefined();

      expect(calls).toContain('inventory.loadItemTemplates');
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(String(reportSpy.mock.calls[0][2]?.context)).toContain('配置缓存重建失败');
    });

    it('物品模板回填失败：上报后不影响已完成的配置重建，且不向调用方抛出', async () => {
      mockState.loadItemTemplatesError = new Error('模板表读取失败');

      await expect(invalidateAllConfigCaches()).resolves.toBeUndefined();

      expect(calls).toEqual([
        'configCache.invalidate',
        'unifiedItemTemplateCache.invalidate',
        'configCache.loadAll',
        'inventory.loadItemTemplates',
      ]);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(String(reportSpy.mock.calls[0][2]?.context)).toContain('物品模板缓存重建失败');
    });
  });

  describe('setupRuntimeCacheInvalidation（DATA_IMPORTED 收口）', () => {
    it('DATA_IMPORTED 触发一次完整失效重建', async () => {
      const teardown = setupRuntimeCacheInvalidation();

      eventBus.emit(GameEvents.DATA_IMPORTED, null);
      await flushAsync();

      expect(mocks.configInvalidate).toHaveBeenCalledTimes(1);
      expect(mocks.templateInvalidate).toHaveBeenCalledTimes(1);
      teardown();
    });

    it('注销后不再响应 DATA_IMPORTED', async () => {
      const teardown = setupRuntimeCacheInvalidation();
      teardown();

      eventBus.emit(GameEvents.DATA_IMPORTED, null);
      await flushAsync();

      expect(mocks.configInvalidate).not.toHaveBeenCalled();
      expect(mocks.templateInvalidate).not.toHaveBeenCalled();
    });
  });
});
