/**
 * @fileoverview 统一配置缓存层（config/cache.ts）单元测试
 *
 * 覆盖：
 * 1. loadTalentTrees：加载回填、二次调用命中缓存不再查库、并发 Promise 去重
 * 2. P14-705：invalidate 与 in-flight 加载竞态 —— invalidate 后先前发起但
 *    尚未完成的加载结果不得回填缓存，下次 load 必须重新查库
 * 3. setDefinitions 同类竞态回归
 *
 * Mock 策略：
 *  - mock '@/modules/data' 的 db 单例，toArray 返回受控 Promise
 *  - configCache 为模块级单例，beforeEach 调用 invalidate() 复位全部缓存状态
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/modules/data', () => ({
  db: {
    config_class_talents: { toArray: vi.fn() },
    config_class_passives: { toArray: vi.fn() },
    config_set_definitions: { toArray: vi.fn() },
  },
}));

import { db } from '@/modules/data';
import { configCache } from '@/modules/config/cache';
import type { TalentTree } from '@/modules/character/talents/types';
import type { PassiveSkill } from '@/modules/character/types';
import type { ItemSet } from '@/modules/equipment/setTypes';

// ==================== 测试数据构造 helper ====================

function makeTree(classId: string): TalentTree {
  return { classId, talents: [] } as unknown as TalentTree;
}

// ==================== 测试用例 ====================

describe('configCache - 统一配置缓存（P14-705 竞态回归）', () => {
  beforeEach(() => {
    // 复位缓存状态（三类全部失效），避免用例间共享单例状态
    configCache.invalidate();
    vi.clearAllMocks();
    vi.mocked(db.config_class_talents.toArray).mockResolvedValue([]);
    vi.mocked(db.config_class_passives.toArray).mockResolvedValue([]);
    vi.mocked(db.config_set_definitions.toArray).mockResolvedValue([]);
  });

  describe('loadTalentTrees 基础行为', () => {
    it('加载后回填缓存，二次调用不再查库', async () => {
      // Arrange
      vi.mocked(db.config_class_talents.toArray).mockResolvedValueOnce([makeTree('warrior')]);

      // Act
      const trees = await configCache.loadTalentTrees();
      const cached = await configCache.loadTalentTrees();

      // Assert
      expect(trees).toHaveLength(1);
      expect(cached).toBe(trees);
      expect(db.config_class_talents.toArray).toHaveBeenCalledTimes(1);
      expect(configCache.getTalentTreesByClassId('warrior')).toHaveLength(1);
    });

    it('并发调用复用同一加载 Promise', async () => {
      // Act：不 await 首个调用，直接并发发起第二个
      const first = configCache.loadTalentTrees();
      const second = configCache.loadTalentTrees();
      const [a, b] = await Promise.all([first, second]);

      // Assert
      expect(db.config_class_talents.toArray).toHaveBeenCalledTimes(1);
      expect(a).toEqual(b);
    });
  });

  describe('P14-705：invalidate 与 in-flight 加载竞态', () => {
    it('加载期间 invalidate 后，旧的加载结果不得回填缓存', async () => {
      // Arrange：受控 Promise 让加载保持 in-flight
      const freshTrees = [makeTree('mage')];
      let resolveLoad: ((value: TalentTree[]) => void) | null = null;
      vi.mocked(db.config_class_talents.toArray).mockImplementationOnce(
        () => new Promise<TalentTree[]>(resolve => { resolveLoad = resolve; })
      );

      // Act：发起加载（in-flight）→ 立即 invalidate
      const loading = configCache.loadTalentTrees();
      configCache.invalidate('talents');
      // 加载随后才完成（携带 invalidate 前读到的数据）
      if (resolveLoad) resolveLoad([]);
      // 再排入一次正常结果供断言"旧数据"场景：此处直接用空数组即可，
      // 关键是加载完成时机晚于 invalidate
      await loading;

      // Assert：缓存未被回填（get 返回空兜底），且 in-flight 结束后未污染缓存
      expect(configCache.getTalentTreesByClassId('mage')).toEqual([]);

      // 重新加载应从 DB 取新数据（in-flight Promise 未被旧代际错误复位）
      vi.mocked(db.config_class_talents.toArray).mockResolvedValueOnce(freshTrees);
      const reloaded = await configCache.loadTalentTrees();
      expect(db.config_class_talents.toArray).toHaveBeenCalledTimes(2);
      expect(reloaded).toHaveLength(1);
      expect(configCache.getTalentTreesByClassId('mage')).toHaveLength(1);
    });

    it('加载成功后 invalidate，同步查询立即返回空兜底', async () => {
      // Arrange
      vi.mocked(db.config_class_talents.toArray).mockResolvedValueOnce([makeTree('priest')]);
      await configCache.loadTalentTrees();
      expect(configCache.getTalentTreesByClassId('priest')).toHaveLength(1);

      // Act
      configCache.invalidate('talents');

      // Assert
      expect(configCache.getTalentTreesByClassId('priest')).toEqual([]);
    });

    it('invalidate 不传类型时三类缓存全部失效', async () => {
      // Arrange
      vi.mocked(db.config_class_passives.toArray).mockResolvedValueOnce([{ classId: 'warrior' }] as never);
      vi.mocked(db.config_set_definitions.toArray).mockResolvedValueOnce([{ id: 'set1' }] as unknown as ItemSet[]);
      await configCache.loadPassives();
      await configCache.loadSetDefinitions();

      // Act
      configCache.invalidate();

      // Assert
      expect(configCache.getPassivesByClassId('warrior')).toEqual([]);
      expect(configCache.getSetDefinitions()).toEqual([]);
    });

    it('套装定义加载期间 invalidate，旧结果同样不回填（同类竞态回归）', async () => {
      // Arrange
      let resolveLoad: ((value: ItemSet[]) => void) | null = null;
      vi.mocked(db.config_set_definitions.toArray).mockImplementationOnce(
        () => new Promise<ItemSet[]>(resolve => { resolveLoad = resolve; })
      );

      // Act
      const loading = configCache.loadSetDefinitions();
      configCache.invalidate('sets');
      if (resolveLoad) resolveLoad([{ id: 'stale' } as unknown as ItemSet]);
      await loading;

      // Assert：invalidate 后的旧结果未回填
      expect(configCache.getSetDefinitions()).toEqual([]);
    });
  });
});
