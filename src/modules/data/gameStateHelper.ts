/**
 * 游戏状态辅助模块
 * 
 * 统一管理 runtime_gameState 表的读写操作。
 * 所有需要读写 runtime_gameState 的模块（character、shop、audio 等）
 * 都应通过此模块操作，确保事务安全和数据一致性。
 */
import { db, type GameStateStorage } from './core';

/**
 * 获取指定键的游戏状态记录
 * @param key - 状态键名，默认为 'gameState'
 * @returns 游戏状态对象，不存在时返回 null
 */
export async function getGameState(key: string = 'gameState'): Promise<GameStateStorage | null> {
  const state = await db.runtime_gameState.get(key);
  return state ?? null;
}

/**
 * 更新游戏状态（部分字段，使用事务确保原子性读-改-写）
 * 
 * 避免与 character/shop/audio 等模块并发写入时丢失数据。
 * @param patch - 需要更新的字段（合并到现有状态中）
 * @param key - 状态键名，默认为 'gameState'
 */
export async function saveGameState(patch: Partial<GameStateStorage>, key: string = 'gameState'): Promise<void> {
  await db.transaction('rw', db.runtime_gameState, async () => {
    const existing = await db.runtime_gameState.get(key);
    await db.runtime_gameState.put({
      // P12-004 修复：id: key 移到 ...patch 之后，防止 patch.id 覆盖 key
      ...(existing ?? {}),
      ...patch,
      id: key,
    } as GameStateStorage);
  });
}

/**
 * 显式写入数据版本戳（dataVersion / appVersion）
 *
 * P15-800 修复：版本戳语义是"该存档的数据格式已等于 dataVersion"，属于迁移状态机
 * 的一部分，不是业务状态的附属字段。合法写入路径仅两条：
 * 1. 迁移服务完成迁移链后（migrations/service.ts 自行 update 版本戳）
 * 2. 全新空存档首次落库（无历史数据需要迁移，由本函数直接盖戳）
 *
 * 业务状态持久化（saveGameState 的部分字段合并）严禁顺带盖戳：
 * 否则旧存档在迁移门禁期内被任意一次角色选择/设置变更写入伪造成最新版本，
 * 重启后 versionMismatch 变为 false 直接进游戏，迁移链被永久跳过。
 *
 * @param dataVersion - 存档当前已达成的数据版本
 * @param appVersion - 写入戳时的应用版本（可选）
 * @param key - 状态键名，默认为 'gameState'
 */
export async function markDataMigrated(
  dataVersion: number,
  appVersion?: string,
  key: string = 'gameState'
): Promise<void> {
  const patch: Partial<GameStateStorage> = { dataVersion };
  if (appVersion !== undefined) {
    patch.appVersion = appVersion;
  }
  await saveGameState(patch, key);
}

/**
 * 删除指定键的游戏状态记录
 *
 * P15-921 修复：runtime_gameState 的删除操作同样收口到本模块，
 * 与 get/save 保持统一的读写入口（如初始化标志重置场景），
 * 避免业务模块直连 db.runtime_gameState.delete 绕过统一口径。
 *
 * @param key - 状态键名（必传：删除语义下不提供默认键，防误删 gameState）
 */
export async function deleteGameState(key: string): Promise<void> {
  await db.runtime_gameState.delete(key);
}
