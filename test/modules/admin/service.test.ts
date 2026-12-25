/**
 * @fileoverview 后台管理模块服务层（admin/service.ts）内存级测试
 *
 * 使用 fake-indexeddb 在内存中真实执行 Dexie 操作，覆盖 AdminService 的全部方法：
 *  - getAll / getById / add（成功 / 失败）/ update（成功 / 失败）/ delete（成功 / 失败）
 *  - count / searchTable / getDashboardStats
 *  - 验证 try-catch 返回 AdminOperationResult 的 success / error 字段
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'` 注入 IndexedDB shim
 *  - 不 mock admin/db，直接使用真实的 adminService 实例
 *  - beforeEach 清空全部 CONFIG_TABLES 对应的表，确保 getDashboardStats 从干净状态开始
 *  - 失败路径：add 用重复主键触发 ConstraintError；update 用不存在 ID 触发 "记录不存在"；
 *    delete 用无效表名触发 Dexie SchemaError，验证 catch 返回 { success: false, error }
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { adminService } from '@/modules/admin/service';
import { adminDbService } from '@/modules/admin/db';
import { db, dbService } from '@/modules/data/core';
import { CONFIG_TABLES } from '@/modules/admin/types';
import type { GameDatabaseSchema } from '@/modules/data/core';
import { errorReporter } from '@/utils/errorReport';

// ==================== 测试数据类型与 helper ====================

interface MobRecord {
  id: string;
  name: string;
  dangerLevel: string;
}

function makeMob(o: Partial<MobRecord> = {}): MobRecord {
  return {
    id: 'mob-1',
    name: '哥布林',
    dangerLevel: '低',
    ...o,
  };
}

// ==================== 测试用例 ====================

describe('AdminService - 后台管理服务层（fake-indexeddb 真实 CRUD）', () => {
  beforeEach(async () => {
    // 清空所有 CONFIG_TABLES 对应的表，确保 getDashboardStats 等方法从干净状态开始
    await Promise.all(
      CONFIG_TABLES.map(t => db.table<Record<string, unknown>, string>(t.dbTable as keyof GameDatabaseSchema).clear())
    );
  });

  // -------------------- getAll --------------------

  describe('getAll', () => {
    it('空表返回空数组', async () => {
      const result = await adminService.getAll<MobRecord>('config_mobs');
      expect(result).toEqual([]);
    });

    it('返回表中全部记录', async () => {
      await adminService.add('config_mobs', makeMob({ name: 'A' }), 'm1');
      await adminService.add('config_mobs', makeMob({ name: 'B' }), 'm2');

      const result = await adminService.getAll<MobRecord>('config_mobs');
      expect(result).toHaveLength(2);
      const names = result.map(m => m.name).sort();
      expect(names).toEqual(['A', 'B']);
    });
  });

  // -------------------- getById --------------------

  describe('getById', () => {
    it('记录存在时返回完整数据', async () => {
      await adminService.add('config_mobs', makeMob({ name: '哥布林' }), 'm1');

      const result = await adminService.getById<MobRecord>('config_mobs', 'm1');
      expect(result).not.toBeNull();
      expect(result!.id).toBe('m1');
      expect(result!.name).toBe('哥布林');
    });

    it('记录不存在时返回 undefined（Dexie get 未找到返回 undefined）', async () => {
      const result = await adminService.getById<MobRecord>('config_mobs', 'non-existent');
      expect(result).toBeUndefined();
    });
  });

  // -------------------- add --------------------

  describe('add', () => {
    it('成功：返回 success=true 及主键数据', async () => {
      const result = await adminService.add('config_mobs', makeMob({ name: '兽人' }), 'orc-1');

      expect(result.success).toBe(true);
      expect(result.data).toBe('orc-1');
      // 验证确实写入数据库
      const stored = await adminService.getById<MobRecord>('config_mobs', 'orc-1');
      expect(stored).not.toBeNull();
      expect(stored!.name).toBe('兽人');
    });

    it('失败：重复主键返回 success=false 及 error 字段', async () => {
      await adminService.add('config_mobs', makeMob({ name: 'A' }), 'dup-1');

      const result = await adminService.add('config_mobs', makeMob({ name: 'B' }), 'dup-1');

      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
      expect(typeof result.error).toBe('string');
    });
  });

  // -------------------- update --------------------

  describe('update', () => {
    it('成功：返回 success=true 且数据已更新', async () => {
      await adminService.add('config_mobs', makeMob({ name: '旧名' }), 'm1');

      const result = await adminService.update<MobRecord>('config_mobs', 'm1', { name: '新名' });

      expect(result.success).toBe(true);
      const stored = await adminService.getById<MobRecord>('config_mobs', 'm1');
      expect(stored!.name).toBe('新名');
    });

    it('失败：记录不存在返回 success=false 及 error="记录不存在"', async () => {
      const result = await adminService.update<MobRecord>('config_mobs', 'non-existent', { name: 'x' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('记录不存在');
    });
  });

  // -------------------- delete --------------------

  describe('delete', () => {
    it('成功：删除后记录不可查', async () => {
      await adminService.add('config_mobs', makeMob({ name: 'A' }), 'm1');

      const result = await adminService.delete('config_mobs', 'm1');

      expect(result.success).toBe(true);
      expect(await adminService.getById<MobRecord>('config_mobs', 'm1')).toBeUndefined();
    });

    it('失败：无效表名返回 success=false 及 error 字段', async () => {
      const result = await adminService.delete('invalid_table_name', 'm1');

      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
      expect(typeof result.error).toBe('string');
    });
  });

  // -------------------- count --------------------

  describe('count', () => {
    it('空表返回 0', async () => {
      const result = await adminService.count('config_mobs');
      expect(result).toBe(0);
    });

    it('返回表中记录数量', async () => {
      await adminService.add('config_mobs', makeMob({ name: 'A' }), 'm1');
      await adminService.add('config_mobs', makeMob({ name: 'B' }), 'm2');

      const result = await adminService.count('config_mobs');
      expect(result).toBe(2);
    });
  });

  // -------------------- searchTable --------------------

  describe('searchTable', () => {
    it('按关键词搜索返回匹配记录', async () => {
      await adminService.add('config_mobs', makeMob({ id: 'goblin', name: '哥布林' }), 'goblin');
      await adminService.add('config_mobs', makeMob({ id: 'goblin-mage', name: '哥布林法师' }), 'goblin-mage');
      await adminService.add('config_mobs', makeMob({ id: 'orc', name: '兽人' }), 'orc');

      const result = await adminService.searchTable('config_mobs', '哥布林');

      expect(result).toHaveLength(2);
      const names = result.map(r => r.name).sort();
      expect(names).toEqual(['哥布林', '哥布林法师']);
    });

    it('空关键词返回空数组', async () => {
      await adminService.add('config_mobs', makeMob({ name: 'A' }), 'm1');

      const result = await adminService.searchTable('config_mobs', '');
      expect(result).toEqual([]);
    });
  });

  // -------------------- getDashboardStats --------------------

  describe('getDashboardStats', () => {
    it('空库时所有配置表计数为 0', async () => {
      const result = await adminService.getDashboardStats();

      expect(result.tableCounts).toBeDefined();
      // CONFIG_TABLES 共 15 张表，tableCounts 应包含全部表名
      expect(Object.keys(result.tableCounts)).toHaveLength(CONFIG_TABLES.length);
      for (const meta of CONFIG_TABLES) {
        expect(result.tableCounts[meta.dbTable]).toBe(0);
      }
    });

    it('写入数据后对应表计数更新', async () => {
      await adminService.add('config_mobs', makeMob({ name: 'A' }), 'm1');
      await adminService.add('config_mobs', makeMob({ name: 'B' }), 'm2');
      await adminService.add('config_items', { id: 'i1', name: '药水', type: 'consumable', rarity: 'common' }, 'i1');

      const result = await adminService.getDashboardStats();

      expect(result.tableCounts['config_mobs']).toBe(2);
      expect(result.tableCounts['config_items']).toBe(1);
      expect(result.tableCounts['config_bosses']).toBe(0);
    });
  });

  // -------------------- catch 分支：error 非 Error 实例 --------------------

  describe('catch 分支：error 非 Error 实例时返回默认错误信息', () => {
    it('add 抛出非 Error 值时返回 success=false 及 "添加失败"', async () => {
      // Arrange：spy adminDbService.add 抛出字符串（非 Error 实例）
      const spy = vi.spyOn(adminDbService, 'add').mockRejectedValueOnce('网络异常');

      // Act
      const result = await adminService.add('config_mobs', makeMob(), 'm1');

      // Assert
      expect(result.success).toBe(false);
      expect(result.error).toBe('添加失败');

      // Cleanup
      spy.mockRestore();
    });

    it('update 抛出非 Error 值时返回 success=false 及 "更新失败"', async () => {
      // Arrange
      const spy = vi.spyOn(adminDbService, 'update').mockRejectedValueOnce('超时');

      // Act
      const result = await adminService.update<MobRecord>('config_mobs', 'm1', { name: 'x' });

      // Assert
      expect(result.success).toBe(false);
      expect(result.error).toBe('更新失败');

      // Cleanup
      spy.mockRestore();
    });

    it('delete 抛出非 Error 值时返回 success=false 及 "删除失败"', async () => {
      // Arrange
      const spy = vi.spyOn(adminDbService, 'delete').mockRejectedValueOnce('锁定');

      // Act
      const result = await adminService.delete('config_mobs', 'm1');

      // Assert
      expect(result.success).toBe(false);
      expect(result.error).toBe('删除失败');

      // Cleanup
      spy.mockRestore();
    });
  });

  /**
   * P19-028 修复回归：service 层不再暴露 clear
   *
   * 原 clear() 全仓无生产调用方，且语义与 resetToDefaults 相近却不经
   * admin/store.ts 的 invalidateConfigCache 唯一缓存失效入口，一旦被接线即成为
   * 缓存绕过点，故删除该方法与其用例。此处结构性守卫防其被重新加回。
   */
  describe('清空表入口收口（P19-028）', () => {
    it('adminService 不再暴露 clear 方法', () => {
      expect((adminService as unknown as Record<string, unknown>).clear).toBeUndefined();
    });

    it('清空配置表仍可通过 resetToDefaults 达成（唯一入口未被削弱）', async () => {
      await adminService.add('config_mobs', makeMob({ id: 'tmp1', name: '临时怪物' }), 'tmp1');
      expect(await adminService.count('config_mobs')).toBe(1);

      const result = await adminService.resetToDefaults('config_mobs');

      expect(result.success).toBe(true);
      expect(await adminService.getAll('config_mobs')).not.toContainEqual(
        expect.objectContaining({ id: 'tmp1' })
      );
    });
  });

  // -------------------- resetToDefaults --------------------

  describe('resetToDefaults（P15-930 / P15-931）', () => {
    it('config_locations 重置后同时回写大陆与地点（修复仅回写大陆导致的地点丢失）', async () => {
      // Act
      const result = await adminService.resetToDefaults('config_locations');

      // Assert
      expect(result.success).toBe(true);
      const rows = await adminService.getAll<Record<string, unknown>>('config_locations');
      const types = new Set(rows.map(r => r.type));
      expect(types.has('continent')).toBe(true);
      expect(types.has('location')).toBe(true);
      // 存在具体地点行（原缺陷中全部丢失、导致 quests.boardId 悬空）
      const locationIds = rows.filter(r => r.type === 'location').map(r => r.id);
      expect(locationIds.length).toBeGreaterThan(0);
    });

    it('重置委托给原子 resetTable；其失败时返回 success=false 且不清空原数据', async () => {
      // Arrange：写入自定义数据，模拟 resetTable 整体失败
      await adminService.add('config_mobs', makeMob({ id: 'keep1', name: '保留1' }), 'keep1');
      const resetSpy = vi
        .spyOn(adminDbService, 'resetTable')
        .mockRejectedValueOnce(new Error('事务失败'));

      // Act
      const result = await adminService.resetToDefaults('config_mobs');

      // Assert
      expect(result.success).toBe(false);
      expect(resetSpy).toHaveBeenCalledTimes(1);
      expect(await adminService.count('config_mobs')).toBe(1);

      // Cleanup
      resetSpy.mockRestore();
    });

    it('非白名单表：resetToDefaults 返回 success=false（可写白名单守卫先于默认映射检查）', async () => {
      const result = await adminService.resetToDefaults('char_data');
      expect(result.success).toBe(false);
      expect(result.error).toContain('不在可写白名单');
    });
  });

  // -------------------- classEquipment 收口为备份镜像表（P18-013） --------------------

  /**
   * config_class_equipment 的 26 件职业专属装备在 src 中无任何运行时读取路径，
   * 后台编辑后不生效，故从 CONFIG_TABLES 移除。该表仍由 initializer 下种并随备份
   * 导出（走 data 模块自有清单，与 CONFIG_TABLES 无关），因此：
   * 写路径必须被可写白名单拒绝，读路径保持可用（后台只读镜像）。
   */
  describe('classEquipment 收口为备份镜像表（P18-013）', () => {
    it('CONFIG_TABLES 不再登记 classEquipment / config_class_equipment', () => {
      expect(CONFIG_TABLES.some(t => t.key === 'classEquipment')).toBe(false);
      expect(CONFIG_TABLES.some(t => t.dbTable === 'config_class_equipment')).toBe(false);
    });

    it('全部写入口（add/update/delete/bulkAdd/resetToDefaults）被白名单拒绝', async () => {
      const add = await adminService.add('config_class_equipment', { id: 'ce1', name: '战士之剑' }, 'ce1');
      const update = await adminService.update('config_class_equipment', 'ce1', { name: '改名' });
      const del = await adminService.delete('config_class_equipment', 'ce1');
      const bulk = await adminService.bulkAdd('config_class_equipment', [{ id: 'ce2', name: '法师之法杖' }]);
      const reset = await adminService.resetToDefaults('config_class_equipment');

      for (const result of [add, update, del, reset]) {
        expect(result.success).toBe(false);
        expect(result.error).toContain('不在可写白名单');
      }
      expect(bulk.success).toBe(false);
      expect(bulk.error).toContain('不在可写白名单');
    });

    it('读路径不受限：镜像表内容仍可查询', async () => {
      // Arrange：仅 DbService 直连可写入该表（后台服务层已拒绝）
      await db.config_class_equipment.clear();
      await adminDbService.add('config_class_equipment', { id: 'ce_ro', name: '只读镜像' }, 'ce_ro');

      // Act & Assert
      expect(await adminService.count('config_class_equipment')).toBe(1);
      const rows = await adminService.getAll<{ id: string; name: string }>('config_class_equipment');
      expect(rows[0].name).toBe('只读镜像');
    });
  });

  // -------------------- bulkAdd：批量事务导入（P15-932） --------------------

  describe('bulkAdd：单事务 + 覆盖更新（P15-932）', () => {
    it('含已存在 ID 的记录成功覆盖更新既有配置', async () => {
      // 1. Arrange：库中已有 m1（旧名）
      await adminService.add('config_mobs', makeMob({ id: 'm1', name: '旧名' }), 'm1');

      // 2. Act：导入含同 ID m1（新名）+ 新记录 m2
      const result = await adminService.bulkAdd('config_mobs', [
        { id: 'm1', name: '新名', dangerLevel: '低' },
        { id: 'm2', name: '骷髅', dangerLevel: '中' },
      ]);

      // 3. Assert：覆盖成功且未新增重复行（修复前 ConstraintError 计 fail）
      expect(result.success).toBe(true);
      expect(result.data!.successCount).toBe(2);
      expect(await adminService.count('config_mobs')).toBe(2);
      const stored = await adminService.getById<{ name: string }>('config_mobs', 'm1');
      expect(stored!.name).toBe('新名');
    });

    it('批量中一条坏记录时整批回滚不落库，原数据完整保留', async () => {
      // 1. Arrange：预置原始数据；mock Dexie 表 put，m2 写入持续失败触发事务中止
      await adminService.add('config_mobs', makeMob({ id: 'keep', name: '保留' }), 'keep');
      dbService.setOptions({ maxRetries: 1 });
      const table = db.table<Record<string, unknown>, string>('config_mobs');
      const originalPut = table.put.bind(table);
      const spy = vi.spyOn(table, 'put').mockImplementation((obj, key) => {
        if (obj.id === 'm2') {
          return Promise.reject(new Error('模拟写入失败'));
        }
        // m1 走真实写入，用于证明"已写入的批次记录随事务一并回滚"
        return originalPut(obj, key);
      });

      try {
        // 2. Act
        const result = await adminService.bulkAdd('config_mobs', [
          { id: 'm1', name: '哥布林', dangerLevel: '低' },
          { id: 'm2', name: '写入失败怪', dangerLevel: '低' },
        ]);

        // 3. Assert：整批失败回滚——m1 未残留、原数据未丢失（修复前 m1 已提交成脏数据）
        expect(result.success).toBe(false);
        expect(result.error).toContain('已回滚');
        expect(await adminService.getById('config_mobs', 'm1')).toBeUndefined();
        expect(await adminService.getById('config_mobs', 'm2')).toBeUndefined();
        expect(await adminService.getById('config_mobs', 'keep')).toBeDefined();
      } finally {
        spy.mockRestore();
        dbService.setOptions({ maxRetries: 3, delay: 1000, backoff: 'exponential' });
      }
    });

    it('主键缺失的行级校验失败时事务前整批拒绝，不落库', async () => {
      // 1. Act：第 2 行缺主键（P15-951 原口径：拒绝而非自动生成）
      const result = await adminService.bulkAdd('config_mobs', [
        { id: 'm1', name: '哥布林', dangerLevel: '低' },
        { name: '无名怪物', dangerLevel: '低' },
      ]);

      // 2. Assert：整批拒绝，m1 也未写入
      expect(result.success).toBe(false);
      expect(result.errors).toEqual([{ row: 2, reason: '缺少主键字段「id」' }]);
      expect(await adminService.count('config_mobs')).toBe(0);
    });

    it('number 字段非法的行在事务前拒绝，整批不落库（P15-934 联动）', async () => {
      // 1. Act：第 2 行 maxHp 为 'abc'，无法通过数值门禁
      const result = await adminService.bulkAdd('config_mobs', [
        { id: 'm1', name: '哥布林', dangerLevel: '低', maxHp: '25' },
        { id: 'm2', name: '坏数据', dangerLevel: '低', maxHp: 'abc' },
      ]);

      // 2. Assert
      expect(result.success).toBe(false);
      expect(result.errors).toHaveLength(1);
      expect(result.errors![0].row).toBe(2);
      expect(result.errors![0].reason).toContain('maxHp');
      expect(await adminService.count('config_mobs')).toBe(0);
    });

    it('非白名单表拒绝批量导入', async () => {
      const result = await adminService.bulkAdd('char_data', [{ id: 'x' }]);
      expect(result.success).toBe(false);
      expect(result.error).toContain('不在可写白名单');
    });
  });

  // -------------------- delete：引用完整性门禁（P15-934） --------------------

  describe('delete：引用完整性门禁收口（P15-934）', () => {
    /** 准备一条被任务击杀目标引用的怪物 */
    async function seedReferencedMob(): Promise<void> {
      await adminService.add('config_mobs', makeMob({ id: 'mob_ref', name: '被引用怪物' }), 'mob_ref');
      await adminService.add('config_quests', {
        id: 'q_ref',
        title: '讨伐任务',
        type: 'kill',
        objectives: [{ key: 'kill', type: 'kill', target: 1, enemyId: 'mob_ref' }],
        levelRequirement: 1,
        xpReward: 0,
        goldReward: 0,
        boardId: 'teldrassil',
      }, 'q_ref');
    }

    it('非 UI 默认路径：存在引用时删除被阻断并回传引用详情', async () => {
      // 1. Arrange
      await seedReferencedMob();

      // 2. Act：直接调用 service（脚本/控制台等非 UI 路径）
      const result = await adminService.delete('config_mobs', 'mob_ref');

      // 3. Assert：删除被阻断，记录仍在
      expect(result.success).toBe(false);
      expect(result.error).toContain('任务');
      expect(await adminService.getById('config_mobs', 'mob_ref')).toBeDefined();
    });

    it('UI 确认后 force=true 可强制删除', async () => {
      // 1. Arrange
      await seedReferencedMob();

      // 2. Act：UI 删除确认弹窗（已展示引用告警）确认后传 force
      const result = await adminService.delete('config_mobs', 'mob_ref', { force: true });

      // 3. Assert
      expect(result.success).toBe(true);
      expect(await adminService.getById('config_mobs', 'mob_ref')).toBeUndefined();
    });

    it('引用检查不误伤：无引用记录可正常删除', async () => {
      // 1. Arrange：无 quest 引用该怪物
      await adminService.add('config_mobs', makeMob({ id: 'mob_free', name: '自由怪物' }), 'mob_free');

      // 2. Act
      const result = await adminService.delete('config_mobs', 'mob_free');

      // 3. Assert
      expect(result.success).toBe(true);
      expect(await adminService.getById('config_mobs', 'mob_free')).toBeUndefined();
    });

    it('P15-935：引用方表查询失败时默认不放行删除（保守拒绝），force 可删', async () => {
      // 1. Arrange：怪物存在，但其引用方表（config_quests）查询失败、引用状态未知；
      //    静音 errorReporter 避免上报噪音（上报行为本身由 referenceGraph 测试锁定）
      await adminService.add('config_mobs', makeMob({ id: 'mob_qf', name: '查询失败怪' }), 'mob_qf');
      const getAllSpy = vi
        .spyOn(adminDbService, 'getAll')
        .mockRejectedValue(new Error('模拟引用表查询失败'));
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      try {
        // 2. Act：默认路径删除
        const blocked = await adminService.delete('config_mobs', 'mob_qf');

        // 3. Assert：查询失败按保守拒绝阻断，记录仍在
        expect(blocked.success).toBe(false);
        expect(blocked.error).toContain('引用查询失败按保守拒绝');
        expect(await adminService.getById('config_mobs', 'mob_qf')).toBeDefined();

        // 4. Act：UI 确认放行路径（force=true 跳过引用检查）
        const forced = await adminService.delete('config_mobs', 'mob_qf', { force: true });

        // 5. Assert：force 可删
        expect(forced.success).toBe(true);
        expect(await adminService.getById('config_mobs', 'mob_qf')).toBeUndefined();
      } finally {
        getAllSpy.mockRestore();
        reportSpy.mockRestore();
      }
    });
  });

  // -------------------- number 字段转换门禁（P15-934） --------------------

  describe('number 字段转换与 NaN 门禁（P15-934）', () => {
    it('add：number 字段传字符串 "12" 入库为数值 12', async () => {
      // 1. Act
      const result = await adminService.add('config_mobs', { id: 'm-num', name: '数字怪', dangerLevel: '低', maxHp: '12' }, 'm-num');

      // 2. Assert：类型被转换为 number
      expect(result.success).toBe(true);
      const stored = await adminService.getById<{ maxHp: unknown }>('config_mobs', 'm-num');
      expect(stored!.maxHp).toBe(12);
      expect(typeof stored!.maxHp).toBe('number');
    });

    it('add：number 字段传 "abc" 被拒且不落库', async () => {
      // 1. Act
      const result = await adminService.add('config_mobs', { id: 'm-bad', name: '坏数据', dangerLevel: '低', maxHp: 'abc' }, 'm-bad');

      // 2. Assert：校验错误回传且未写入
      expect(result.success).toBe(false);
      expect(result.error).toContain('maxHp');
      expect(await adminService.getById('config_mobs', 'm-bad')).toBeUndefined();
    });

    it('update：number 字段字符串 "88" 转换入库', async () => {
      // 1. Arrange
      await adminService.add('config_mobs', makeMob({ id: 'm-upd', name: '待更新' }), 'm-upd');

      // 2. Act
      const result = await adminService.update('config_mobs', 'm-upd', { xp: '88' });

      // 3. Assert
      expect(result.success).toBe(true);
      const stored = await adminService.getById<{ xp: unknown }>('config_mobs', 'm-upd');
      expect(stored!.xp).toBe(88);
    });

    it('update：number 字段 NaN 值被拒且原值保持不变', async () => {
      // 1. Arrange：xp 原值为数值 55
      await adminService.add('config_mobs', { id: 'm-keep', name: '保留值', dangerLevel: '低', xp: 55 }, 'm-keep');

      // 2. Act
      const result = await adminService.update('config_mobs', 'm-keep', { xp: 'not_a_number' });

      // 3. Assert：拒绝更新，库中 xp 仍为 55
      expect(result.success).toBe(false);
      expect(result.error).toContain('xp');
      const stored = await adminService.getById<{ xp: unknown }>('config_mobs', 'm-keep');
      expect(stored!.xp).toBe(55);
    });

    it('非 number 声明字段不受转换影响（字符串原样保留）', async () => {
      // 1. Act：name 为 text 字段，值 "12" 不应被转成数值
      const result = await adminService.add('config_mobs', { id: 'm-text', name: '12', dangerLevel: '低' }, 'm-text');

      // 2. Assert
      expect(result.success).toBe(true);
      const stored = await adminService.getById<{ name: unknown }>('config_mobs', 'm-text');
      expect(stored!.name).toBe('12');
    });
  });
});

// ==================== N-01：配置类校验拒绝写入（REQ-013-2/3） ====================

describe('AdminService - N-01 配置类校验拒绝写入', () => {
  // 本 describe 位于外层 describe 之外，需自备清理：涉及物品模板与两张 C3 配置表
  beforeEach(async () => {
    const tables = [
      'config_items',
      'config_equipment_items',
      'config_class_equipment',
      'config_enchant_definitions',
      'config_deconstruct_rules',
    ];
    await Promise.all(
      tables.map(name => db.table<Record<string, unknown>, string>(name as keyof GameDatabaseSchema).clear()),
    );
  });

  /** 校验所需的物品模板：凭据 / 合法产物 / 禁止产物 */
  async function seedValidationItems(): Promise<void> {
    const items = db.table<Record<string, unknown>, string>('config_items' as keyof GameDatabaseSchema);
    await items.bulkPut([
      { id: 'enchant_scroll_minor', name: '次级附魔卷轴', kind: 'consumable', subtype: 'scroll', rarity: 'common', value: 40, icon: 'game-icons:scroll', description: '' },
      { id: 'crystal_shard', name: '碎晶砂', kind: 'material', rarity: 'common', value: 1, icon: 'game-icons:crystal-shine', description: '' },
      { id: 'void_crystal', name: '虚空水晶', kind: 'material', rarity: 'epic', value: 100, icon: 'game-icons:crystal-cluster', description: '' },
    ]);
  }

  /** 合法附魔条目（可被子用例覆盖单字段） */
  function makeEnchantDef(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'ench_n01',
      name: 'N-01 测试附魔',
      icon: 'game-icons:sharp-smile',
      description: '',
      credentialItemId: 'enchant_scroll_minor',
      goldCost: 20,
      successRate: 90,
      minRarity: 'common',
      minLevel: 0,
      statBonuses: { str: 2 },
      combatModifiers: [],
      enabled: true,
      updatedAt: 1,
      ...overrides,
    };
  }

  /** 合法分解规则（common 档、单材料） */
  function makeRule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'common',
      returnRatio: 30,
      materials: [{ itemId: 'crystal_shard', value: 1 }],
      enabled: true,
      ...overrides,
    };
  }

  it('successRate=101 → 拒绝写入，库内不新增该行', async () => {
    await seedValidationItems();

    const result = await adminService.add('config_enchant_definitions', makeEnchantDef({ successRate: 101 }), 'ench_n01');

    expect(result.success).toBe(false);
    expect(result.error).toContain('成功率');
    expect(await adminService.getById('config_enchant_definitions', 'ench_n01')).toBeUndefined();
  });

  it("combatModifiers[].stat='crit' → 拒绝写入，库内不新增该行", async () => {
    await seedValidationItems();

    const result = await adminService.add(
      'config_enchant_definitions',
      makeEnchantDef({ combatModifiers: [{ stat: 'crit', value: 0.05 }] }),
      'ench_n01',
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('不是引擎已接线的属性键');
    expect(await adminService.getById('config_enchant_definitions', 'ench_n01')).toBeUndefined();
  });

  it('分解产物为 void_crystal → 拒绝写入，库内不新增该行', async () => {
    await seedValidationItems();

    const result = await adminService.add(
      'config_deconstruct_rules',
      makeRule({ materials: [{ itemId: 'void_crystal', value: 100 }] }),
      'common',
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('禁止清单');
    expect(await adminService.getById('config_deconstruct_rules', 'common')).toBeUndefined();
  });

  it('returnRatio=101 → 拒绝写入，库内不新增该行', async () => {
    await seedValidationItems();

    const result = await adminService.add('config_deconstruct_rules', makeRule({ returnRatio: 101 }), 'common');

    expect(result.success).toBe(false);
    expect(result.error).toContain('返还比例');
    expect(await adminService.getById('config_deconstruct_rules', 'common')).toBeUndefined();
  });

  it('update：只改 successRate=101 时按"旧值 + 补丁"整体校验并拒绝，库内保留旧值', async () => {
    await seedValidationItems();
    const added = await adminService.add('config_enchant_definitions', makeEnchantDef(), 'ench_n01');
    expect(added.success).toBe(true);

    const result = await adminService.update('config_enchant_definitions', 'ench_n01', { successRate: 101 });

    expect(result.success).toBe(false);
    expect(result.error).toContain('成功率');
    const stored = await adminService.getById<{ successRate: number }>('config_enchant_definitions', 'ench_n01');
    expect(stored!.successRate).toBe(90);
  });

  it('合法附魔条目与合法分解规则可正常写入（校验不误伤）', async () => {
    await seedValidationItems();

    const enchantResult = await adminService.add('config_enchant_definitions', makeEnchantDef(), 'ench_n01');
    const ruleResult = await adminService.add('config_deconstruct_rules', makeRule(), 'common');
    expect(enchantResult.success).toBe(true);
    expect(ruleResult.success).toBe(true);
    expect(await adminService.getById('config_enchant_definitions', 'ench_n01')).toBeTruthy();
    expect(await adminService.getById('config_deconstruct_rules', 'common')).toBeTruthy();
  });

  it('bulkAdd：非法行被逐行拒绝并整批不落库', async () => {
    await seedValidationItems();

    const result = await adminService.bulkAdd('config_enchant_definitions', [
      makeEnchantDef({ id: 'ench_ok' }),
      makeEnchantDef({ id: 'ench_bad', successRate: 101 }),
    ]);

    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toMatchObject({ row: 2 });
    expect(result.errors?.[0].reason).toContain('成功率');
    expect(await adminService.count('config_enchant_definitions')).toBe(0);
  });

  it('能力接线告警：装备声明了能力且处理器已注册时返回空列表', async () => {
    const equipment = db.table<Record<string, unknown>, string>('config_equipment_items' as keyof GameDatabaseSchema);
    await equipment.put({
      id: 'eq_n01',
      name: 'N-01 测试剑',
      kind: 'equipment',
      subtype: 'sword',
      rarity: 'common',
      capabilities: ['enchantable', 'deconstructable'],
      icon: 'broadsword',
      value: 10,
    });

    const warnings = await adminService.getCapabilityWiringWarnings();
    expect(warnings).toEqual([]);
  });
});
