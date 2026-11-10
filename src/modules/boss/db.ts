/**
 * Boss 模块数据层
 *
 * 封装 Boss 模板数据的 IndexedDB 操作，提供数据持久化能力。
 * Boss 使用独立的 config_bosses 表（区别于普通敌人的 config_mobs），
 * 额外存储 phases（阶段配置）和 intro（出场演出）字段。
 * 所有数据以原生对象/数组存储，无需 JSON 序列化/反序列化。
 *
 * @see fromStorageBase 与 enemy/db.ts 共享的存储 → 运行时转换逻辑
 */
import { db as gameDb, dbService } from '@/modules/data';
// P3-152：从 enemy 公共入口引用 fromStorageBase，避免穿透到 @/modules/enemy/db（违反模块边界 error 规则）
import { fromStorageBase } from '@/modules/enemy';
import type { BossStorage, BossTemplate, BossPhase } from './types';

/**
 * Boss 数据层服务
 *
 * 提供 Boss 模板的 CRUD 操作，所有写操作通过 dbService.withRetry 包裹以处理
 * IndexedDB 事务冲突。读取时通过 fromStorage → fromStorageBase 链路将存储格式
 * 转换为运行时 BossTemplate。
 */
export class BossDbService {
  /**
   * 保存 Boss 模板到数据库（原生存储，不做 JSON 序列化）
   *
   * 字段转换规则：
   * - 可选数值字段（physicalAttack 等）：undefined → null（适配 IndexedDB 索引要求）
   * - skillPool / aiStrategy / phases / intro：使用 || undefined 将 falsy 值统一为 undefined
   * - isBoss：硬编码为 1（Boss 表专用，BossTemplate.isBoss 固定为 true）
   *
   * @param boss - Boss 模板数据
   */
  async saveBossTemplate(boss: BossTemplate): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_bosses.put({
        id: boss.id,
        name: boss.name,
        icon: boss.icon,
        maxHp: boss.maxHp,
        damage: boss.damage,
        xp: boss.xp,
        gold: boss.gold,
        dangerLevel: boss.dangerLevel,
        isBoss: 1,
        // undefined → null：确保 IndexedDB 索引字段存在
        physicalAttack: boss.physicalAttack ?? null,
        physicalDefense: boss.physicalDefense ?? null,
        magicAttack: boss.magicAttack ?? null,
        magicDefense: boss.magicDefense ?? null,
        critChance: boss.critChance ?? null,
        dodgeChance: boss.dodgeChance ?? null,
        // undefined 直接保留（这些字段不参与索引）
        skillPool: boss.skillPool || undefined,
        aiStrategy: boss.aiStrategy || undefined,
        attackType: boss.attackType || undefined,
        // P15-022 修复：phases 落盘前做形状校验，杜绝 admin 占位/手改的非法结构入库
        phases: this.normalizePhases(boss.phases),
        intro: boss.intro || undefined,
        drops: boss.drops || undefined,
        // P20-003 修复④：基准等级为可选字段，undefined 保留（不参与索引），
        // 落库/读库需往返透传，否则后台编辑一次就会静默丢失基准等级校验依据
        baseLevel: boss.baseLevel
      });
    });
  }

  /**
   * P15-022 修复：Boss 阶段落盘前的形状校验与容错归一化
   *
   * admin 占位示例结构与真实阶段结构不一致（缺 mechanics、hpThreshold 非法），
   * 原样入库会导致 createBossInstance 读取 phase.mechanics.map 时抛错。
   *
   * 归一化规则：
   * - 非数组 / 空数组 → undefined（视同未配置阶段）
   * - 单阶段缺少 hpThreshold 或不是有限数值 → 丢弃该阶段并记录错误（不吞异常）
   * - 单阶段 mechanics 缺失/非数组 → 补空数组容错（引擎按无机制处理）
   *
   * @param phases - 原始阶段配置（可能来自 admin 的可编辑数据，运行时结构不受类型约束）
   * @returns 归一化后的合法阶段数组，无合法阶段时返回 undefined
   */
  private normalizePhases(phases: BossPhase[] | undefined): BossPhase[] | undefined {
    // 非数组（undefined/null/对象等）视同未配置；空数组保留为 []（与原 `|| undefined` 语义一致）
    if (!Array.isArray(phases)) return undefined;
    const valid: BossPhase[] = [];
    for (const phase of phases) {
      if (!phase || typeof phase !== 'object' || !Number.isFinite(phase.hpThreshold)) {
        console.error('[BossDb] 忽略非法 Boss 阶段：hpThreshold 缺失或非数值', phase);
        continue;
      }
      valid.push({ ...phase, mechanics: Array.isArray(phase.mechanics) ? phase.mechanics : [] });
    }
    return valid;
  }

  /**
   * 获取 Boss 模板
   * @param bossId - Boss ID
   * @returns Boss 模板数据，不存在时返回 null
   */
  async getBossTemplate(bossId: string): Promise<BossTemplate | null> {
    return dbService.withRetry(async () => {
      const data = await gameDb.config_bosses.get(bossId);
      if (!data) return null;

      return this.fromStorage(data);
    });
  }

  /**
   * 获取所有 Boss 模板
   * @returns Boss 模板列表（空表时返回 []）
   */
  async getAllBossTemplates(): Promise<BossTemplate[]> {
    return dbService.withRetry(async () => {
      const items = await gameDb.config_bosses.toArray();
      return items.map(item => this.fromStorage(item));
    });
  }

  /**
   * 删除 Boss 模板
   * @param bossId - Boss ID
   */
  async deleteBossTemplate(bossId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_bosses.delete(bossId);
    });
  }

  /**
   * 将数据库存储格式转换为 BossTemplate
   *
   * 转换分两步：
   * 1. 调用 fromStorageBase（enemy/db.ts）处理 11 个共有字段（id/name/icon/maxHp/damage/xp/gold/
   *    dangerLevel/6 个可选属性/skillPool/aiStrategy），完成 null → undefined 还原和数值校验
   * 2. 叠加 Boss 独有字段：isBoss 硬编码为 true、追加 phases 和 intro、
   *    skillPool/aiStrategy 二次处理（空数组/空字符串统一为 undefined）
   *
   * @param data - 数据库存储格式的 Boss 数据
   * @returns 转换后的 BossTemplate
   */
  private fromStorage(data: BossStorage): BossTemplate {
    const base = fromStorageBase(data);
    return {
      ...base,
      isBoss: true,
      // 二次清理：fromStorageBase 可能返回空数组/空字符串，
      // 对 Boss 来说这些等同于未配置，统一转为 undefined
      skillPool: base.skillPool || undefined,
      aiStrategy: base.aiStrategy || undefined,
      phases: data.phases || undefined,
      intro: data.intro || undefined,
      // P20-003 修复④：fromStorageBase 按白名单挑字段，基准等级需在此显式透传
      baseLevel: data.baseLevel,
    };
  }
}

/**
 * Boss 数据层单例实例
 */
export const bossDbService = new BossDbService();
