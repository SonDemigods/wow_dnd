/**
 * @fileoverview 冒险日志模块数据层
 * @description 封装冒险日志数据的 IndexedDB 操作，提供数据持久化能力
 * @module log
 */
import { db as gameDb, dbService } from '@/modules/data';
import type { LogEntry, AdventureLogData } from './types';
import { toRawData } from '../../utils';
import { MAX_LOG_ENTRIES } from '@/config/log';

export class AdventureLogDbService {
  /**
   * 归一化日志条目时间戳（P14-709 修复）
   *
   * 保留条目原始 timestamp，仅在缺失或非有限数（历史脏数据）时回退为当前时间，
   * 避免写入时改写历史条目的原始时间。
   *
   * @param logs - 原始日志条目列表
   * @param now - 回退使用的当前时间戳
   * @returns 时间戳齐备的条目列表
   */
  private normalizeEntryTimestamps(logs: LogEntry[], now: number): LogEntry[] {
    return logs.map(entry =>
      typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
        ? entry
        : { ...entry, timestamp: now }
    );
  }

  /**
   * 保存角色的冒险日志到数据库
   * @param characterId - 角色ID
   * @param logs - 日志记录列表
   */
  async saveAdventureLog(characterId: string, logs: LogEntry[]): Promise<void> {
    // P9-012 修复：最新日志在数组头部（index 0），slice(0, MAX_LOG_ENTRIES) 保留最新条目
    const trimmedLogs = logs.length > MAX_LOG_ENTRIES
      ? logs.slice(0, MAX_LOG_ENTRIES)
      : logs;

    await dbService.withRetry(async () => {
      const now = Date.now();
      // JSON 序列化去除 Vue/Proxy 包装，避免 IndexedDB DataCloneError
      // P14-709 修复：条目原始 timestamp 原样保留，仅缺失/非法时回退为当前时间；
      // updatedAt 为记录级"最后写入时间"，语义上应取当前时间
      const cleanData = toRawData({
        characterId,
        entries: this.normalizeEntryTimestamps(trimmedLogs, now),
        updatedAt: now
      });
      await gameDb.runtime_adventureLogs.put(cleanData);
    });
  }

  /**
   * 增量追加单条日志（P14-710 修复）
   *
   * 替代 addLogEntry 路径上的"整表快照重写"：调用方仅传入新增的 1 条条目，
   * 在 Dexie 事务内读取该角色当前记录、头部插入新条目、按 MAX_LOG_ENTRIES
   * 裁剪超限尾部后写回，并保留原有容量上限裁剪逻辑。
   *
   * 说明：runtime_adventureLogs 按角色单行存储（主键 characterId，条目内嵌数组），
   * 表结构不变的前提下无法按条目独立成行；本方法将"写入单位"从整个内存快照
   * 收敛为单条增量，裁剪逻辑下沉到数据层保证 DB 永不超限。
   *
   * @param characterId - 角色ID
   * @param entry - 新增的日志条目（插入头部）
   */
  async appendAdventureLogEntry(characterId: string, entry: LogEntry): Promise<void> {
    // 去除 Vue/Proxy 包装，避免 IndexedDB DataCloneError
    const cleanEntry = toRawData(entry);
    await dbService.withRetry(async () => {
      await gameDb.transaction('rw', gameDb.runtime_adventureLogs, async () => {
        const stored = await gameDb.runtime_adventureLogs.get(characterId) as unknown as AdventureLogData | undefined;
        const now = Date.now();
        const entries = [cleanEntry, ...(stored?.entries ?? [])];
        // P14-710 修复：数据层兜底裁剪，保证 DB 记录不超过容量上限
        if (entries.length > MAX_LOG_ENTRIES) {
          entries.length = MAX_LOG_ENTRIES;
        }
        const cleanData = toRawData({
          characterId,
          entries: this.normalizeEntryTimestamps(entries, now),
          updatedAt: now
        });
        await gameDb.runtime_adventureLogs.put(cleanData);
      });
    });
  }

  /**
   * 从数据库获取指定角色的冒险日志
   * @param characterId - 角色ID
   * @returns 日志数据，不存在时返回null
   */
  async getAdventureLog(characterId: string): Promise<AdventureLogData | null> {
    return dbService.withRetry(async () => {
      const result = await gameDb.runtime_adventureLogs.get(characterId) as unknown as AdventureLogData | undefined;
      if (!result) return null;
      return result;
    });
  }

  /**
   * 从数据库删除指定角色的冒险日志
   * @param characterId - 角色ID
   */
  async deleteAdventureLog(characterId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_adventureLogs.delete(characterId);
    });
  }

  /**
   * 清除数据库中所有角色的冒险日志
   */
  async clearAllAdventureLogs(): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.runtime_adventureLogs.clear();
    });
  }
}

export const adventureLogDbService = new AdventureLogDbService();
