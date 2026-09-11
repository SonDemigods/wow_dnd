/**
 * 普通怪物数据层
 * 
 * 封装普通怪物模板数据的 IndexedDB 操作，提供数据持久化能力
 * （Boss 数据已拆分至 ../boss/db.ts）
 */
import { db as gameDb, dbService } from '@/modules/data/core';
import { errorReporter } from '@/utils/errorReport';
import type { EnemyStorage, EnemyData, EnemyDrop, AiStrategyType } from './types';

/**
 * 普通怪物数据层服务
 */
export class EnemyDbService {
  /**
   * 保存怪物模板到数据库
   *
   * 可选字段为 `undefined` 时写入 `null`，以适配 IndexedDB 的索引存储要求。
   *
   * @param enemy - 怪物数据
   */
  async saveEnemyTemplate(enemy: EnemyData): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_mobs.put({
        id: enemy.id,
        name: enemy.name,
        icon: enemy.icon,
        maxHp: enemy.maxHp,
        damage: enemy.damage,
        xp: enemy.xp,
        gold: enemy.gold,
        dangerLevel: enemy.dangerLevel,
        physicalAttack: enemy.physicalAttack ?? null,
        physicalDefense: enemy.physicalDefense ?? null,
        magicAttack: enemy.magicAttack ?? null,
        magicDefense: enemy.magicDefense ?? null,
        critChance: enemy.critChance ?? null,
        dodgeChance: enemy.dodgeChance ?? null,
        skillPool: enemy.skillPool ?? undefined,
        aiStrategy: enemy.aiStrategy ?? undefined,
        attackType: enemy.attackType ?? undefined,
        drops: enemy.drops ?? undefined
      });
    });
  }

  /**
   * 获取怪物模板
   * @param enemyId - 怪物 ID
   * @returns 怪物数据或 null
   */
  async getEnemyTemplate(enemyId: string): Promise<EnemyData | null> {
    return dbService.withRetry(async () => {
      const data = await gameDb.config_mobs.get(enemyId);
      if (!data) return null;

      return this.fromStorage(data);
    });
  }

  /**
   * 获取所有怪物模板
   * @returns 怪物模板列表
   */
  async getAllEnemyTemplates(): Promise<EnemyData[]> {
    return dbService.withRetry(async () => {
      const items = await gameDb.config_mobs.toArray();
      return items.map(item => this.fromStorage(item));
    });
  }

  /**
   * 删除怪物模板
   * @param enemyId - 怪物 ID
   */
  async deleteEnemyTemplate(enemyId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_mobs.delete(enemyId);
    });
  }

  /**
   * 将数据库存储格式转换为 EnemyData
   */
  private fromStorage(data: EnemyStorage): EnemyData {
    return fromStorageBase(data);
  }
}

/** 存储格式中 enemy 与 boss 共有的字段 */
interface EnemyStorageBase {
  id: string;
  name: string;
  icon: string;
  maxHp: number;
  damage: [number, number];
  xp: number;
  gold: number;
  dangerLevel: string;
  physicalAttack?: number | null;
  physicalDefense?: number | null;
  magicAttack?: number | null;
  magicDefense?: number | null;
  critChance?: number | null;
  dodgeChance?: number | null;
  skillPool?: string[];
  aiStrategy?: string;
  attackType?: string;
  drops?: EnemyDrop[];
}

// ============================================================================
// 数值字段解析（P15-711 / P15-715）
// ============================================================================

/**
 * 已上报过的脏字段集合（键为 `${记录ID}.${字段标识}`）
 *
 * `getAllEnemyTemplates` 会让同一条脏数据每次批量读取都被重新解析，
 * 不去重会持续产生错误记录并刷屏，因此同一记录同一字段只上报一次。
 */
const reportedDirtyFields = new Set<string>();

/**
 * 上报脏字段（按记录 + 字段去重）
 *
 * 脏值会被默认值悄悄掩盖，配置错误（如后台填入 `'12px'`、`0` 血）在运行时
 * 表现为"数值莫名不对"却查不到来源，因此必须留下可观测记录。
 */
function reportDirtyField(dedupKey: string, message: string): void {
  if (reportedDirtyFields.has(dedupKey)) return;
  reportedDirtyFields.add(dedupKey);
  errorReporter.report(new Error(message), 'manual', { field: dedupKey });
}

/**
 * 将任意原始值解析为有限数值，无法解析时返回 `null`
 *
 * 与 `Number(raw)` 的差异：空串 / 空白串 / null / undefined / NaN / Infinity
 * 一律判为脏值，而不是像 `Number('')` 那样静默转成 0。
 */
function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 数值字段解析参数 */
interface NumFieldSpec {
  /** 记录 ID，用于脏值上报定位与去重 */
  id: string;
  /** 字段名，用于上报文案 */
  label: string;
  /** 是否要求正数（如 maxHp：0 与负数同样视为脏值走默认值） */
  requirePositive?: boolean;
}

/**
 * 解析必填数值字段：脏值回退默认值并上报（P15-711）
 *
 * 原实现在各字段上散落着 `Number(x) || 默认值`，口径互不一致：
 * `maxHp || 10` 会把配置成 0 的血量悄悄抬成 10（P15-715），
 * `xp || 0` 又让空串经 `Number('')` 变成合法的 0。现统一走此入口。
 */
function parseNumOr(raw: unknown, fallback: number, spec: NumFieldSpec): number {
  const parsed = toFiniteNumber(raw);
  if (parsed === null) {
    reportDirtyField(
      `${spec.id}.${spec.label}`,
      `怪物配置字段 ${spec.label} 非法（${JSON.stringify(raw)}），已回退为默认值 ${fallback}`,
    );
    return fallback;
  }
  if (spec.requirePositive && parsed <= 0) {
    reportDirtyField(
      `${spec.id}.${spec.label}:nonPositive`,
      `怪物配置字段 ${spec.label} 为非正数（${parsed}），已回退为默认值 ${fallback}`,
    );
    return fallback;
  }
  return parsed;
}

/**
 * 解析可选数值字段：`null`/`undefined` 视为未配置，脏值按未配置处理并上报（P15-711）
 *
 * 原实现 `data.x != null ? Number(data.x) : undefined` 会把 `'abc'` 转成 `NaN`
 * 直接写进 EnemyData，NaN 沿战斗公式扩散后表现为整场战斗伤害全为 NaN。
 */
function parseOptionalNumOr(raw: unknown, spec: NumFieldSpec): number | undefined {
  if (raw == null) return undefined;
  const parsed = toFiniteNumber(raw);
  if (parsed === null) {
    reportDirtyField(
      `${spec.id}.${spec.label}`,
      `怪物配置字段 ${spec.label} 非法（${JSON.stringify(raw)}），已按未配置处理`,
    );
    return undefined;
  }
  return parsed;
}

/**
 * 解析伤害区间：脏值回退默认值，且保证下限不大于上限（P15-715）
 *
 * 原实现 `[Number(raw[0]) || 1, Number(raw[1]) || 3]` 对 `[5, 0]` 会算出
 * `[5, 3]`（0 被 `|| 3` 抬成 3），min > max 使随机伤害区间反向，
 * 下游 `randInt(min, max)` 可能返回负偏移。现解析完成后交换并上报。
 */
function parseDamageRange(raw: unknown, id: string): [number, number] {
  if (!Array.isArray(raw) || raw.length < 2) return [1, 3];

  const min = parseNumOr(raw[0], 1, { id, label: 'damage[0]' });
  const max = parseNumOr(raw[1], 3, { id, label: 'damage[1]' });
  if (min > max) {
    reportDirtyField(
      `${id}.damage:reversed`,
      `怪物配置 damage 区间上下限颠倒（[${min}, ${max}]），已自动交换为 [${max}, ${min}]`,
    );
    return [max, min];
  }
  return [min, max];
}

/**
 * 将数据库存储格式转换为 EnemyData 的公共基础逻辑
 *
 * 转换规则：
 * - `null` 还原为 `undefined`（与 EnemyData 的可选字段语义一致）
 * - 数值字段统一经 `parseNumOr` / `parseOptionalNumOr` 解析：脏值（NaN、空串、
 *   Infinity、非数字字符串）回退默认值或按未配置处理，并去重上报（P15-711）
 * - `maxHp` 要求正数，配置成 0 视为脏值回退 10 并上报（P15-715）
 * - `damage` 校验数组长度，不合法时回退为 `[1, 3]`；上下限颠倒时交换并上报（P15-715）
 * - `aiStrategy` 由 `string` 断言为 `AiStrategyType`（数据源受控）
 * - `attackType` 仅在值为 `'physical'` 或 `'magical'` 时透传，其他值（含 undefined）忽略（P3-95）
 *
 * @param data - 数据库存储格式（enemy 或 boss 共有字段）
 * @returns 转换后的基础 EnemyData
 */
export function fromStorageBase(data: EnemyStorageBase): EnemyData {
  const damage: [number, number] = parseDamageRange(data.damage, data.id);

  // P3-95：attackType 仅允许 'physical' | 'magical'，非法值视为未配置（默认 physical）
  const rawAttackType = data.attackType;
  const attackType: EnemyData['attackType'] =
    rawAttackType === 'physical' || rawAttackType === 'magical' ? rawAttackType : undefined;

  return {
    id: data.id,
    name: data.name,
    icon: data.icon,
    maxHp: parseNumOr(data.maxHp, 10, { id: data.id, label: 'maxHp', requirePositive: true }),
    damage,
    xp: parseNumOr(data.xp, 0, { id: data.id, label: 'xp' }),
    gold: parseNumOr(data.gold, 0, { id: data.id, label: 'gold' }),
    dangerLevel: data.dangerLevel as EnemyData['dangerLevel'] || '普通',
    physicalAttack: parseOptionalNumOr(data.physicalAttack, { id: data.id, label: 'physicalAttack' }),
    physicalDefense: parseOptionalNumOr(data.physicalDefense, { id: data.id, label: 'physicalDefense' }),
    magicAttack: parseOptionalNumOr(data.magicAttack, { id: data.id, label: 'magicAttack' }),
    magicDefense: parseOptionalNumOr(data.magicDefense, { id: data.id, label: 'magicDefense' }),
    critChance: parseOptionalNumOr(data.critChance, { id: data.id, label: 'critChance' }),
    dodgeChance: parseOptionalNumOr(data.dodgeChance, { id: data.id, label: 'dodgeChance' }),
    skillPool: data.skillPool,
    aiStrategy: data.aiStrategy as AiStrategyType | undefined,
    attackType,
    drops: data.drops,
  };
}

/**
 * 普通怪物数据层实例
 */
export const enemyDbService = new EnemyDbService();
