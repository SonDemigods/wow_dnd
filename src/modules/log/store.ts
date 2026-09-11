/**
 * @fileoverview 冒险日志模块状态管理层（Store 核心架构）
 * @description Store 是日志数据的唯一持有者，Action 负责编排：
 *   调用纯函数 → 更新 Store 状态 → 调 DB 持久化 → emit 事件通知 UI
 * @module log
 */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { LogEntry, LogType } from './types';
import { formatLogMessage } from './service';
import { adventureLogDbService } from './db';
import { eventBus, GameEvents } from '@/modules/bus';
import { errorHandler } from '@/services/ErrorHandler';
import { errorReporter } from '@/utils/errorReport';
import { PAGE_SIZE, MAX_LOG_ENTRIES } from '@/config/log';
import { useGameStore } from '@/modules/game';

export const useLogStore = defineStore('log', () => {
  // ==================== 状态 ====================
  const logs = ref<LogEntry[]>([]);
  /** 未读日志计数（新增日志时递增，用户查看日志后归零） */
  const unreadCount = ref(0);
  // P3-153 扩展：currentCharacterId 收敛到 GameStore 只读 computed 代理
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);

  // ==================== 计算属性 ====================
  const logCount = computed(() => logs.value.length);

  /** 总页数（向上取整，空列表为 0 页） */
  const totalPages = computed(() => Math.max(0, Math.ceil(logs.value.length / PAGE_SIZE)));

  // ==================== 持久化 ====================
  // P6-201 修复：saveToDb 显式接收 characterId 参数，避免依赖 GameStore 全局状态
  async function saveToDb(characterId?: string): Promise<void> {
    const id = characterId ?? currentCharacterId.value;
    if (id) {
      await adventureLogDbService.saveAdventureLog(id, logs.value);
    }
  }

  // ==================== 动作 ====================

  /**
   * 初始化 —— 从数据库加载指定角色的日志
   *
   * BIZ-12：加载后若超过 MAX_LOG_ENTRIES，裁剪尾部以符合容量上限。
   * （历史数据可能在上限保护引入前已超量持久化）
   *
   * P3-112 修复：截断后需持久化，否则下次加载仍会读到超量数据，截断形同虚设。
   * P15-811 修复：持久化改为 await（失败仅上报 errorReporter 不抛出），确保截断
   * 全量写入完成后 initialize 才 resolve，消除与后续追加事务的竞态。
   *
   * P15-801 修复：初始化同时重置 unreadCount，否则切换角色后上一角色的未读数
   * 会残留在新角色的进度徽章上（跨角色串号）。
   */
  async function initialize(characterId: string): Promise<void> {
    const stored = await adventureLogDbService.getAdventureLog(characterId);
    const entries = stored?.entries || [];
    let truncated = false;
    if (entries.length > MAX_LOG_ENTRIES) {
      entries.length = MAX_LOG_ENTRIES;
      truncated = true;
    }
    logs.value = entries;
    // P15-801 修复：未读计数按角色重置（日志未读数是本角色会话内的状态）
    unreadCount.value = 0;
    // 仅在确实发生截断时持久化，避免无意义写入
    if (truncated) {
      // P15-811 修复：截断持久化改为 await —— 原 fire-and-forget 全量 put 与随后
      // addLogEntry 的增量追加事务（事务内读改写）无序，旧快照可覆盖刚追加条目
      // （内存有、DB 无）；await 确保截断全量 put 完成后 initialize 才 resolve，
      // 调用方后续的追加事务必然排在其后，消除竞态
      try {
        await saveToDb(characterId);
      } catch (err) {
        // P3-151：原 console.error 改为 errorReporter 统一上报，便于全局监测
        // P6-201 修复：传递 initialize 的 characterId 参数而非依赖 GameStore 全局状态
        errorReporter.report(err, 'manual', {
          context: '日志截断后持久化失败',
          characterId,
        });
      }
    }
  }

  /**
   * 添加日志条目
   * 步骤：格式化 → 插入头部 → 裁剪超限尾部 → 持久化 → emit 事件通知 UI
   *
   * BIZ-12：当日志总数超过 MAX_LOG_ENTRIES 时，裁剪尾部最旧条目，
   * 避免长期游戏后内存与 IndexedDB 记录无限膨胀。
   */
  async function addLogEntry(entry: LogEntry): Promise<void> {
    const formatted = formatLogMessage(entry);
    const nextLogs = [formatted, ...logs.value];
    // 超过容量上限时裁剪尾部（最旧的日志）
    if (nextLogs.length > MAX_LOG_ENTRIES) {
      nextLogs.length = MAX_LOG_ENTRIES;
    }
    logs.value = nextLogs;
    // 新增日志计入未读
    // P16-R04 复核（判定非缺陷，不改行为）：unreadCount 是"本会话内存未读数"，
    // 与 logs.value 的内存内容严格同步（归零点仅 initialize / markAllRead / clearLogs / reset），
    // 从不持久化。持久化失败造成的是"内存有、DB 无"的内容分歧，与未读徽章无关：
    // 重启后 initialize 会把未读数归零，不存在"未读数长期虚高"。
    // 反向若在 catch 里回滚 unreadCount，则会让角标与用户此刻已能在面板看到的
    // 内存日志条目数量不一致（用户看得见这条日志、角标却少 1），是更差的行为。
    unreadCount.value++;
    try {
      // P14-710 修复：单条增量追加（仅传新增条目，裁剪逻辑保留在数据层），
      // 不再每次新增都把整个内存日志快照重写进 IndexedDB
      const id = currentCharacterId.value;
      if (id) {
        await adventureLogDbService.appendAdventureLogEntry(id, formatted);
      }
    } catch (e) {
      // 持久化失败不阻断事件通知，仅记录错误（后台操作，不打扰用户）
      errorHandler.report(e);
    }
    eventBus.emit(GameEvents.LOG_ENTRY_ADDED, {
      type: formatted.type,
      message: formatted.message,
      icon: formatted.icon
    });
  }

  /** 获取所有日志 */
  function getLogs(): LogEntry[] {
    return logs.value;
  }

  /** 按类型筛选日志 */
  function getLogsByType(type: LogType): LogEntry[] {
    return logs.value.filter(log => log.type === type);
  }

  /**
   * 分页获取日志（PERF-3：避免大量日志一次性渲染导致性能下降）
   *
   * @param page - 页码，从 0 开始
   * @param pageSize - 每页条数，默认 50
   * @returns 指定页的日志条目数组
   */
  function getPaginatedLogs(page: number, pageSize: number = PAGE_SIZE): LogEntry[] {
    const start = page * pageSize;
    return logs.value.slice(start, start + pageSize);
  }

  /** 清空日志并持久化 */
  async function clearLogs(): Promise<void> {
    logs.value = [];
    unreadCount.value = 0;
    try {
      await saveToDb();
    } catch (e) {
      // 清空持久化失败仅记录错误（日志已在内存清空，不打扰用户）
      // P15-1021 标注：本方法内部吞掉持久化异常、永不向调用方抛出——
      // 调用方（如原 AdventureLogPopup.confirmClear，已随死代码删除）的
      // try/catch 与失败提示对本路径实际失效（P10-030 语义在此不成立），
      // 失败可观测性完全依赖此处 errorHandler 上报。后续如需调用方感知
      // 失败，应改为上抛或返回结果标志，并同步调整所有调用点。
      errorHandler.report(e);
    }
  }

  /** 标记全部日志已读（打开日志面板时调用），归零未读计数 */
  function markAllRead(): void {
    unreadCount.value = 0;
  }

  /**
   * 释放 Store 持有的状态（P15-801 修复）
   *
   * 由 GameBootstrap.dispose 在角色切换 / 退出角色时按初始化逆序调用：
   * 清空内存日志与未读计数，避免上一角色的日志列表与进度徽章残留到新角色会话。
   * 不写 DB —— 日志的持久化在 addLogEntry / clearLogs 时已完成，dispose 只做内存收口。
   *
   * 方法签名满足 GameBootstrap 的 Disposable 结构化接口（ARCH-8 类型校验）。
   */
  function dispose(): void {
    logs.value = [];
    unreadCount.value = 0;
  }

  return {
    // 状态
    logs,
    logCount,
    totalPages,
    unreadCount,

    // 动作
    initialize,
    addLogEntry,
    getLogs,
    getLogsByType,
    getPaginatedLogs,
    clearLogs,
    markAllRead,
    // P15-1012 修复：导出既有持久化收口函数，供角色登出流程在清空
    // currentCharacterId 之前 await 末次日志全量落库
    saveToDb,

    // 生命周期（Disposable 接口，由 GameBootstrap.dispose 统一调用）
    dispose
  };
});
