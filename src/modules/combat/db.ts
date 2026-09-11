/**
 * 战斗模块数据层
 * 
 * 封装战斗数据的 IndexedDB 操作，提供数据持久化能力
 */
import { db as gameDb, dbService } from '@/modules/data';
import type { CombatLog, CombatLogStorage } from './types';

/**
 * P15-025 修复：runtime_combatLogs 全局保留上限。
 * 落盘路径每次写入后裁剪超额的最旧日志，避免 IndexedDB 与备份体积无限增长。
 */
export const MAX_RETAINED_COMBAT_LOGS = 5000;

/**
 * 战斗数据层服务
 */
export class CombatDbService {
  /**
   * 将 IndexedDB 存储格式转换为运行时 CombatLog 格式
   *
   * P2-44 修复：使用展开运算符复制所有字段，仅对需要类型收窄的枚举字段
   * （actorType/eventType/targetType 在 Storage 中为 string，运行时为字面量联合）
   * 显式断言，避免新增字段时遗漏同步更新。
   */
  private mapStorageToLogs(logs: CombatLogStorage[]): CombatLog[] {
    return logs.map(log => ({
      ...log,
      actorType: log.actorType as CombatLog['actorType'],
      eventType: log.eventType as CombatLog['eventType'],
      targetType: log.targetType as CombatLog['targetType'],
    }));
  }

  /**
   * 保存战斗日志
   * @param log - 战斗日志
   */
  async saveCombatLog(log: CombatLog): Promise<void> {
    await dbService.withRetry(async () => {
      // P8-003 修复：使用展开写法替代手动枚举，与 mapStorageToLogs 的 ...log 保持一致，
      // 避免新增字段时遗漏同步更新
      const { actorType, eventType, targetType, ...rest } = log;
      await gameDb.runtime_combatLogs.put({
        ...rest,
        actorType,
        eventType,
        targetType,
      });
    });
    // P15-025 修复：写入后触发保留策略裁剪（独立事务，失败不阻断写入主流程）
    await this.pruneCombatLogs();
  }

  /**
   * P15-025 修复：战斗日志保留策略
   *
   * runtime_combatLogs 此前只写不清，随战斗次数无限增长，拖慢 IndexedDB 与备份导出。
   * 每次落盘后按 timestamp 升序裁剪超额的最旧日志，仅保留最近 MAX_RETAINED_COMBAT_LOGS 条。
   * 逐条删除复用 deleteCombatLog（消除其"死方法"状态，并保证单条删除语义一致）。
   *
   * @param maxLogs - 保留上限（默认 MAX_RETAINED_COMBAT_LOGS，可注入以便测试）
   */
  async pruneCombatLogs(maxLogs: number = MAX_RETAINED_COMBAT_LOGS): Promise<void> {
    const toDelete = await dbService.withRetry(async (): Promise<string[]> => {
      const total = await gameDb.runtime_combatLogs.count();
      const overflow = total - maxLogs;
      if (overflow <= 0) return [];
      // 取最旧的 overflow 条主键（timestamp 升序）
      const oldestIds = await gameDb.runtime_combatLogs
        .orderBy('timestamp')
        .primaryKeys() as string[];
      return oldestIds.slice(0, overflow);
    });
    // 逐条删除复用 deleteCombatLog（消除其"死方法"状态，并保证单条删除语义一致）
    for (const battleLogId of toDelete) {
      await this.deleteCombatLog(battleLogId);
    }
  }


  /**
   * 获取战斗日志
   * @param combatId - 战斗ID
   * @returns 战斗日志列表
   */
  async getCombatLogs(combatId: string): Promise<CombatLog[]> {
    return dbService.withRetry(async () => {
      // P2-33 修复：Dexie 表已通过 schema 类型推断为 CombatLogStorage[]，
      // 移除多余的 as 断言；若未来表类型变化，TypeScript 会在编译期报错
      const logs: CombatLogStorage[] = await gameDb.runtime_combatLogs
        .where('combatId')
        .equals(combatId)
        .sortBy('timestamp');
      return this.mapStorageToLogs(logs);
    });
  }

  /**
   * 获取所有战斗日志
   * @returns 所有战斗日志列表
   */
  async getAllCombatLogs(): Promise<CombatLog[]> {
    return dbService.withRetry(async () => {
      // P2-33 修复：toArray() 返回 Promise<CombatLogStorage[]>，无需断言
      const logs: CombatLogStorage[] = await gameDb.runtime_combatLogs.toArray();
      return this.mapStorageToLogs(logs);
    });
  }

  /**
   * 删除战斗日志
   * @param battleLogId - 日志ID
   */
  async deleteCombatLog(battleLogId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_combatLogs.delete(battleLogId);
    });
  }

  /**
   * 删除战斗的所有日志
   * @param combatId - 战斗ID
   */
  async deleteCombatLogs(combatId: string): Promise<void> {
    await dbService.withRetry(async () => {
      // P1-10 修复：使用 Dexie 批量删除 API 替代逐条 delete，避免中途失败导致部分删除
      await gameDb.runtime_combatLogs.where('combatId').equals(combatId).delete();
    });
  }

  /**
   * P15-114 修复：删除指定角色的全部战斗日志（角色级联删除用）
   *
   * runtime_combatLogs 没有 characterId 索引（主键 battleLogId，索引 combatId / timestamp），
   * 加索引需要 Dexie 表版本升级，代价高于收益；改为全表 filter 删除。
   * 表体积已由 P15-025 的保留策略限制在 MAX_RETAINED_COMBAT_LOGS 条内，全表扫描可接受。
   * 旧日志无 characterId 字段，等值比较自然不匹配，不会被误删。
   *
   * @param characterId - 角色 ID
   */
  async deleteCharacterCombatLogs(characterId: string): Promise<void> {
    await dbService.withRetry(async () => {
      // 与 deleteCombatLogs 一致使用集合级 delete，避免逐条删除中途失败留下部分残留
      await gameDb.runtime_combatLogs
        .filter(log => log.characterId === characterId)
        .delete();
    });
  }

  /**
   * 清空所有战斗日志
   */
  async clearAllCombatLogs(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_combatLogs.clear();
    });
  }
}

/**
 * 战斗数据层实例
 */
export const combatDbService = new CombatDbService();
