/**
 * @fileoverview CrossModuleQuery 跨模块查询服务单元测试
 *
 * 覆盖 5 个委托方法：
 * 1. getLocationData：委托 mapDbService
 * 2. getAllItemTemplates：委托 itemTemplateCache
 * 3. getQuestDefinitionsByBoard：委托 questDbService
 * 4. getAllShopConfigs：委托 shopDbService
 * 5. getAllEquipmentTemplates：委托 equipmentDbService
 *
 * Mock 策略：
 * - 全量 mock 5 个依赖服务，断言委托调用与参数透传
 *
 * P15-955 补充覆盖：查询异常自动重试一次、重试仍失败才降级并上报、
 * strict 选项抛 CrossModuleQueryError 以区分"查询失败"与"真无数据"。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { crossModuleQuery, CrossModuleQueryError } from '@/services/CrossModuleQuery';
import { errorReporter } from '@/utils/errorReport';

/** mock 5 个依赖服务（使用 vi.hoisted 避免 hoisting 问题） */
const mocks = vi.hoisted(() => ({
  getLocationDataMock: vi.fn(),
  getQuestDefinitionsByBoardMock: vi.fn(),
  getAllShopConfigsMock: vi.fn(),
  getAllEquipmentTemplatesMock: vi.fn(),
  itemCacheGetAllMock: vi.fn(),
}));

vi.mock('@/modules/map/db', () => ({
  mapDbService: { getLocationData: mocks.getLocationDataMock },
}));

vi.mock('@/modules/quest/db', () => ({
  questDbService: { getQuestDefinitionsByBoard: mocks.getQuestDefinitionsByBoardMock },
}));

vi.mock('@/modules/shop/db', () => ({
  shopDbService: { getAllShopConfigs: mocks.getAllShopConfigsMock },
}));

vi.mock('@/modules/equipment/db', () => ({
  equipmentDbService: { getAllEquipmentTemplates: mocks.getAllEquipmentTemplatesMock },
}));

vi.mock('@/modules/item-template', () => ({
  unifiedItemTemplateCache: { getAll: mocks.itemCacheGetAllMock },
}));

const {
  getLocationDataMock,
  getQuestDefinitionsByBoardMock,
  getAllShopConfigsMock,
  getAllEquipmentTemplatesMock,
  itemCacheGetAllMock,
} = mocks;

describe('CrossModuleQuery 跨模块查询服务', () => {
  beforeEach(() => {
    [
      getLocationDataMock,
      getQuestDefinitionsByBoardMock,
      getAllShopConfigsMock,
      getAllEquipmentTemplatesMock,
      itemCacheGetAllMock,
    ].forEach(m => m.mockReset());
  });

  it('getLocationData 委托 mapDbService 并透传 areaId', async () => {
    // Arrange
    const areaId = 'area_1';
    const locationData = { id: areaId, name: '森林' };
    getLocationDataMock.mockResolvedValue(locationData);

    // Act
    const result = await crossModuleQuery.getLocationData(areaId);

    // Assert
    expect(result).toEqual(locationData);
    expect(getLocationDataMock).toHaveBeenCalledWith('area_1');
  });

  it('getLocationData 查询不存在时返回 null', async () => {
    // Arrange
    getLocationDataMock.mockResolvedValue(null);

    // Act
    const result = await crossModuleQuery.getLocationData('unknown');

    // Assert
    expect(result).toBeNull();
  });

  it('getAllItemTemplates 委托 unifiedItemTemplateCache.getAll', async () => {
    // Arrange
    const items = [{ id: 'i1' }, { id: 'i2' }];
    itemCacheGetAllMock.mockResolvedValue(items);

    // Act
    const result = await crossModuleQuery.getAllItemTemplates();

    // Assert
    expect(result).toEqual(items);
    expect(itemCacheGetAllMock).toHaveBeenCalledTimes(1);
  });

  it('getQuestDefinitionsByBoard 委托 questDbService 并透传 areaId', async () => {
    // Arrange
    const quests = [{ id: 'q1', title: '任务1' }];
    getQuestDefinitionsByBoardMock.mockResolvedValue(quests);

    // Act
    const result = await crossModuleQuery.getQuestDefinitionsByBoard('area_1');

    // Assert
    expect(result).toEqual(quests);
    expect(getQuestDefinitionsByBoardMock).toHaveBeenCalledWith('area_1');
  });

  it('getAllShopConfigs 委托 shopDbService.getAllShopConfigs', async () => {
    // Arrange
    const configs = [{ id: 'shop_1', name: '商店1' }];
    getAllShopConfigsMock.mockResolvedValue(configs);

    // Act
    const result = await crossModuleQuery.getAllShopConfigs();

    // Assert
    expect(result).toEqual(configs);
    expect(getAllShopConfigsMock).toHaveBeenCalledTimes(1);
  });

  it('getAllEquipmentTemplates 委托 equipmentDbService.getAllEquipmentTemplates', async () => {
    // Arrange
    const templates = [{ id: 'e1', name: '装备1' }];
    getAllEquipmentTemplatesMock.mockResolvedValue(templates);

    // Act
    const result = await crossModuleQuery.getAllEquipmentTemplates();

    // Assert
    expect(result).toEqual(templates);
    expect(getAllEquipmentTemplatesMock).toHaveBeenCalledTimes(1);
  });

  // ==================== P15-955：查询异常重试 + 失败与真无数据可区分 ====================
  describe('P15-955 重试与严格模式', () => {
    it('P15-955：首次异常二次成功时返回真实数据（自动重试一次，不上报）', async () => {
      // Arrange：模拟 IndexedDB 瞬时 IO 抖动
      const items = [{ id: 'i1' }];
      itemCacheGetAllMock
        .mockRejectedValueOnce(new Error('瞬时 IO 抖动'))
        .mockResolvedValueOnce(items);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act
      const result = await crossModuleQuery.getAllItemTemplates();

      // Assert：重试恢复后返回真实数据，不上报（避免瞬时抖动噪声进上报通道）
      expect(result).toEqual(items);
      expect(itemCacheGetAllMock).toHaveBeenCalledTimes(2);
      expect(reportSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
      reportSpy.mockRestore();
    });

    it('P15-955：重试后仍异常时降级返回空数组并上报一次', async () => {
      // Arrange：持续失败
      itemCacheGetAllMock.mockRejectedValue(new Error('DB 不可用'));
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act
      const result = await crossModuleQuery.getAllItemTemplates();

      // Assert：保留既有降级语义（空数组），仅上报一次（两次尝试合并为一次失败上报）
      expect(result).toEqual([]);
      expect(itemCacheGetAllMock).toHaveBeenCalledTimes(2);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy.mock.calls[0][1]).toBe('manual');
      warnSpy.mockRestore();
      reportSpy.mockRestore();
    });

    it('P15-955：strict 模式下持续异常抛 CrossModuleQueryError，不降级也不在此上报', async () => {
      // Arrange
      getAllShopConfigsMock.mockRejectedValue(new Error('DB 不可用'));
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act & Assert：抛错而非返回空数组，让调用方（exploration enterArea）能区分"失败"与"真无商店"
      await expect(crossModuleQuery.getAllShopConfigs({ strict: true }))
        .rejects.toBeInstanceOf(CrossModuleQueryError);
      expect(getAllShopConfigsMock).toHaveBeenCalledTimes(2);
      // 严格模式由调用方统一上报，服务内不重复上报
      expect(reportSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
      reportSpy.mockRestore();
    });

    it('P15-955：getLocationData 严格模式抛错、非严格仍降级返回 null', async () => {
      // Arrange
      getLocationDataMock.mockRejectedValue(new Error('DB 不可用'));
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act & Assert：严格模式抛错
      await expect(crossModuleQuery.getLocationData('area_1', { strict: true }))
        .rejects.toBeInstanceOf(CrossModuleQueryError);
      // Act：非严格模式保持既有降级语义
      const result = await crossModuleQuery.getLocationData('area_1');

      // Assert
      expect(result).toBeNull();
      expect(getLocationDataMock).toHaveBeenCalledTimes(4);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      warnSpy.mockRestore();
      reportSpy.mockRestore();
    });

    it('P15-955：getQuestDefinitionsByBoard 首次异常二次成功时正常返回任务定义', async () => {
      // Arrange
      const quests = [{ id: 'q1', title: '任务1' }];
      getQuestDefinitionsByBoardMock
        .mockRejectedValueOnce(new Error('瞬时 IO 抖动'))
        .mockResolvedValueOnce(quests);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      // Act
      const result = await crossModuleQuery.getQuestDefinitionsByBoard('area_1', { strict: true });

      // Assert：strict 下重试成功不应抛错
      expect(result).toEqual(quests);
      expect(getQuestDefinitionsByBoardMock).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
    });
  });
});
