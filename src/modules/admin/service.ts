/**
 * 后台管理模块服务层
 *
 * 提供配置数据表的 CRUD 业务逻辑
 *
 * 设计说明（DISC-1）：
 * 本项目为单机游戏，admin 模块为内嵌的配置管理后台，访问控制由 UI 路由层
 * （开发者菜单/管理入口）负责。service 层不做权限校验是单机场景下的设计意图，
 * 避免在无多用户/联机需求的场景下引入不必要的复杂度。
 * 若未来扩展为联机或多用户场景，应在 service 层之上补充权限中间件。
 */
import { adminDbService } from './db';
import type { AdminOperationResult } from './types';
import type { GameDatabaseSchema } from '@/modules/data';
import { CONFIG_TABLES } from './types';
import { errorHandler } from '@/services';
import { DEFAULT_DATA_MAP } from './defaultData';
import { checkReferences, formatReferenceWarning } from './referenceGraph';
import { coerceNumberFields } from './schema';
import {
  auditCapabilityWiring,
  validateDeconstructRule,
  validateEnchantDefinition,
} from '@/modules/enchant/service';
import { CAPABILITY_REGISTRY } from '@/modules/item/capabilityRegistry';
import type { Item } from '@/modules/item/types';

/**
 * P4-002 修复：admin 可写表白名单
 *
 * 仅允许对 CONFIG_TABLES 中定义的配置表执行写操作（add/update/delete/bulkAdd/resetToDefaults），
 * 拒绝对 char_xxx / runtime_xxx 等业务表写入，避免绕过各模块 Store 的业务校验。
 * 读操作（getAll/getById/search/count）不受限。
 *
 * P19-028：原 `clear(tableName)` 已删除 —— 全仓无生产调用方，且语义与
 * `resetToDefaults` 相近却不经 `admin/store.ts` 的 `invalidateConfigCache`
 * 唯一失效入口，一旦被接线即成为缓存绕过点。清空配置表请走 `resetToDefaults`。
 */
const WRITABLE_TABLES = new Set(CONFIG_TABLES.map(t => t.dbTable));

function assertWritable(tableName: string): void {
  if (!WRITABLE_TABLES.has(tableName)) {
    throw new Error(`[AdminService] 表 "${tableName}" 不在可写白名单中，仅配置表（config_*）允许写操作`);
  }
}

/**
 * 将泛型记录收窄为 `Record<string, unknown>`，供 number 字段转换使用。
 * admin 记录本就是动态字段结构（AdminRecord = Record<string, unknown>），
 * 此处仅做类型收敛，无运行时开销，避免 `as any`。
 */
function toRecord<T>(data: T): Record<string, unknown> {
  return data as Record<string, unknown>;
}

// ==================== 配置类业务校验（N-01 / REQ-013-2/3） ====================

/** 附魔条目配置表（按 dbTable 分派校验） */
const ENCHANT_DEFINITION_TABLE = 'config_enchant_definitions';

/** 分解规则配置表（按 dbTable 分派校验） */
const DECONSTRUCT_RULE_TABLE = 'config_deconstruct_rules';

/** 需要"拒绝写入"级校验的配置表集合 */
const VALIDATED_TABLES = new Set([ENCHANT_DEFINITION_TABLE, DECONSTRUCT_RULE_TABLE]);

/**
 * 校验用物品模板表
 *
 * 与启动校验器同口径（`config_items` + `config_equipment_items`，后者含套装部件），
 * 只取库内实时数据——后台刚改过物品时校验必须按新数据判定。
 */
async function loadValidationItemMap(): Promise<Map<string, Item>> {
  const [items, equipment] = await Promise.all([
    adminDbService.getAll<Item>('config_items'),
    adminDbService.getAll<Item>('config_equipment_items'),
  ]);
  const map = new Map<string, Item>();
  for (const row of [...items, ...equipment]) {
    if (row && typeof (row as { id?: unknown }).id === 'string') {
      map.set((row as { id: string }).id, row);
    }
  }
  return map;
}

/**
 * 保存前业务校验（N-01）
 *
 * `config_enchant_definitions` → `validateEnchantDefinition`；
 * `config_deconstruct_rules` → `validateDeconstructRule`；
 * 其余表不经过本层（返回空数组）。
 *
 * @param tableName - Dexie 表名
 * @param record - 待写入的完整记录（更新时须传入"库内旧值 + 补丁"的合并结果）
 * @param presetItems - 可选的物品表（批量导入时复用一次查询结果）
 * @returns 中文错误列表，空数组 = 通过
 */
async function validateConfigRecord(
  tableName: string,
  record: Record<string, unknown>,
  presetItems?: ReadonlyMap<string, Item>,
): Promise<string[]> {
  if (!VALIDATED_TABLES.has(tableName)) return [];
  const items = presetItems ?? await loadValidationItemMap();
  if (tableName === ENCHANT_DEFINITION_TABLE) {
    return validateEnchantDefinition(record, items);
  }
  return validateDeconstructRule(record, items);
}

/** 校验失败原因（中文、可直接展示给运营） */
function formatValidationReason(tableName: string, errors: readonly string[]): string {
  const label = tableName === ENCHANT_DEFINITION_TABLE ? '附魔条目' : '分解规则';
  return `${label}校验未通过，已拒绝写入：${errors.join('；')}`;
}

/**
 * 删除选项（P15-934）
 *
 * 默认（force 缺省/false）启用引用完整性门禁：记录被其他表引用时阻断删除。
 * UI 删除确认弹窗已先行展示引用告警并由用户确认，确认后以 force=true 调用
 * 保持"告警 + 确认放行"的既有交互；脚本/控制台等非 UI 路径走默认值即被阻断。
 */
export interface AdminDeleteOptions {
  force?: boolean;
}

/**
 * 批量导入的行级校验错误（P15-932）
 *
 * @property row - 记录在提交数组中的序号（从 1 开始）
 * @property reason - 失败原因（可直接展示给运营）
 */
export interface AdminBulkAddRowError {
  row: number;
  reason: string;
}

/**
 * 批量导入结果（P15-932）
 *
 * 事务性语义：整批在单个 Dexie 事务内以覆盖更新（put）写入，
 * 任一条失败则整批回滚；此时 success=0、fail=records.length，
 * errors 仅含事务前的行级校验错误（事务失败原因见 error）。
 */
export interface AdminBulkAddResult {
  success: boolean;
  data?: { successCount: number };
  /** 事务前逐条校验失败的行（行号从 1 开始） */
  errors?: AdminBulkAddRowError[];
  /** 整批失败原因（回滚） */
  error?: string;
}

/**
 * 管理后台服务类
 */
export class AdminService {
  // ==================== 通用 CRUD 封装 ====================

  async getAll<T>(tableName: string): Promise<T[]> {
    return await adminDbService.getAll<T>(tableName as keyof GameDatabaseSchema);
  }

  async getById<T>(tableName: string, id: string): Promise<T | null> {
    return await adminDbService.getById<T>(tableName as keyof GameDatabaseSchema, id);
  }

  async add<T>(tableName: string, data: T, key?: string): Promise<AdminOperationResult<string>> {
    try {
      assertWritable(tableName);
      // P15-934 修复：写库前按表单字段定义做 number 转换 + NaN 拒绝，校验失败不落库
      const coerced = coerceNumberFields(tableName, toRecord(data));
      if (!coerced.ok) {
        return { success: false, error: coerced.reason };
      }
      // N-01：配置类业务校验（附魔条目 / 分解规则），不通过即拒绝写入
      const errors = await validateConfigRecord(tableName, coerced.record);
      if (errors.length > 0) {
        return { success: false, error: formatValidationReason(tableName, errors) };
      }
      const id = await adminDbService.add(tableName as keyof GameDatabaseSchema, coerced.record, key);
      return { success: true, data: id };
    } catch (error) {
      errorHandler.report(error, `admin add(${tableName}) 失败`);
      return { success: false, error: error instanceof Error ? error.message : '添加失败' };
    }
  }

  async update<T>(tableName: string, id: string, data: Partial<T>): Promise<AdminOperationResult> {
    try {
      assertWritable(tableName);
      // P15-934 修复：更新值同样经过 number 转换门禁，杜绝字符串数值入库
      const coerced = coerceNumberFields(tableName, toRecord(data));
      if (!coerced.ok) {
        return { success: false, error: coerced.reason };
      }
      // N-01：更新是增量补丁，必须与库内旧值合并成"写入后的完整行"再校验，
      // 否则只改 successRate 的行会因缺 id/凭据等字段被误判
      if (VALIDATED_TABLES.has(tableName)) {
        const existing = await adminDbService.getById<Record<string, unknown>>(
          tableName as keyof GameDatabaseSchema,
          id,
        );
        const merged: Record<string, unknown> = { ...(existing ?? {}), ...coerced.record, id };
        const errors = await validateConfigRecord(tableName, merged);
        if (errors.length > 0) {
          return { success: false, error: formatValidationReason(tableName, errors) };
        }
      }
      await adminDbService.update(tableName as keyof GameDatabaseSchema, id, coerced.record);
      return { success: true };
    } catch (error) {
      errorHandler.report(error, `admin update(${tableName}) 失败`);
      return { success: false, error: error instanceof Error ? error.message : '更新失败' };
    }
  }

  /**
   * 删除一条记录
   *
   * P15-934 修复：引用完整性门禁收口到 service 公共层（UI 与非 UI 必经），
   * 存在跨表引用时默认阻断删除并回传引用详情文本；UI 确认后以 force=true 放行。
   * P15-935 修复：引用方表查询失败（queryFailedTables 非空）时引用状态未知，
   * 同样默认阻断（保守拒绝），force=true 仍可放行。
   */
  async delete(tableName: string, id: string, options?: AdminDeleteOptions): Promise<AdminOperationResult> {
    try {
      assertWritable(tableName);
      if (!options?.force) {
        const refs = await checkReferences(tableName, id);
        if (refs.hasReferences || (refs.queryFailedTables?.length ?? 0) > 0) {
          return { success: false, error: formatReferenceWarning(refs) };
        }
      }
      await adminDbService.delete(tableName as keyof GameDatabaseSchema, id);
      return { success: true };
    } catch (error) {
      errorHandler.report(error, `admin delete(${tableName}) 失败`);
      return { success: false, error: error instanceof Error ? error.message : '删除失败' };
    }
  }

  async count(tableName: string): Promise<number> {
    return await adminDbService.count(tableName as keyof GameDatabaseSchema);
  }

  // ==================== 搜索 ====================

  /**
   * 搜索数据表（使用 Dexie 索引查询 name/id 字段）
   */
  async searchTable(tableName: string, keyword: string): Promise<Record<string, unknown>[]> {
    return await adminDbService.search(tableName as keyof GameDatabaseSchema, keyword);
  }

  // ==================== 分页查询 ====================

  /**
   * 分页查询数据表（支持排序 + 搜索）
   */
  async getPagedData(
    tableName: string,
    page: number,
    pageSize: number,
    options?: {
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
      keyword?: string;
    },
  ): Promise<{ data: Record<string, unknown>[]; total: number }> {
    return await adminDbService.getPaged(tableName as keyof GameDatabaseSchema, page, pageSize, options);
  }

  // ==================== 仪表盘 ====================

  async getDashboardStats(): Promise<{
    tableCounts: Record<string, number>;
  }> {
    // P4-024 说明：使用 Promise.all 并行 count 所有配置表，非串行。
    // 随数据量增长可考虑懒加载或缓存 count 结果，当前数据量下性能可接受。
    const tableNames = CONFIG_TABLES.map(t => t.dbTable);

    const counts: Record<string, number> = {};
    await Promise.all(
      tableNames.map(async (name) => {
        counts[name] = await adminDbService.count(name as keyof GameDatabaseSchema);
      })
    );

    return { tableCounts: counts };
  }

  // ==================== 能力接线告警（REQ-013-4 / G5） ====================

  /**
   * 扫描库内装备模板的"配置了不生效"
   *
   * 声明了 `enchantable` / `deconstructable` 却没有对应处理器时返回中文告警，
   * 供后台在进入配置管理时展示（toast / 控制台），不只依赖启动期的 console 输出。
   */
  async getCapabilityWiringWarnings(): Promise<string[]> {
    const [equipment, classEquipment] = await Promise.all([
      adminDbService.getAll<Item>('config_equipment_items'),
      adminDbService.getAll<Item>('config_class_equipment'),
    ]);
    return auditCapabilityWiring([...equipment, ...classEquipment], CAPABILITY_REGISTRY);
  }

  // ==================== 重置默认值 ====================

  /**
   * 将指定表重置为源码默认值
   *
   * 清空表数据后，从 config_*.ts 静态常量重新写入。
   */
  async resetToDefaults(tableName: string): Promise<AdminOperationResult> {
    try {
      assertWritable(tableName);
      const getDefaultData = DEFAULT_DATA_MAP[tableName];
      if (!getDefaultData) {
        return { success: false, error: `表 "${tableName}" 没有默认数据映射` };
      }
      const defaultData = getDefaultData();
      // P15-931 修复：clear + bulkPut 收拢到 adminDbService.resetTable 的同一事务内原子执行，
      // 避免"clear 已提交、bulkPut 失败"导致的空表中间态。
      await adminDbService.resetTable(tableName as keyof GameDatabaseSchema, defaultData);
      return { success: true };
    } catch (error) {
      errorHandler.report(error, `admin resetToDefaults(${tableName}) 失败`);
      return { success: false, error: error instanceof Error ? error.message : '重置失败' };
    }
  }

  // ==================== 批量导入 ====================

  /**
   * 批量导入记录（P15-932）
   *
   * 修复要点：
   * 1. 事务性：整批写入收敛到单个 Dexie 事务（adminDbService.runInTransaction），
   *    任一条写入抛错即整批回滚，杜绝逐条 add 部分成功的脏数据；
   * 2. 覆盖更新：写入语义由 add 改为 put——携带已存在主键的记录直接覆盖既有配置，
   *    不再抛 ConstraintError 计为失败；
   * 3. 主键策略：经现有代码确认，导入链路对"缺主键"的实际行为是 P15-951 的行级拒绝
   *    （防"导出再导入"复制重复行，"缺 id 生成"仅存在于 db.add 无 key 分支、导入
   *    从未触达），此处原样保留该拒绝语义，校验错误在事务前全部收集；
   * 4. 数值门禁：逐条经过 coerceNumberFields（P15-934），非法行在事务前全部收集，
   *    有任一校验错误则整批拒绝、不落库。
   *
   * @param tableName - Dexie 表名（须在可写白名单内）
   * @param records - 待导入记录数组
   * @returns 批量结果：成功含 successCount；失败含行级校验 errors 与整体 error
   */
  async bulkAdd(
    tableName: string,
    records: Record<string, unknown>[],
  ): Promise<AdminBulkAddResult> {
    try {
      assertWritable(tableName);
      const primaryKey = CONFIG_TABLES.find(t => t.dbTable === tableName)?.primaryKey ?? 'id';

      // 阶段一：事务前逐条校验并归一化，收集全部行级错误（行号从 1 开始）
      const errors: AdminBulkAddRowError[] = [];
      const normalized: Record<string, unknown>[] = [];
      // N-01：配置类表逐行走业务校验；物品表只查一次，避免逐行重复读库
      const validationItems = VALIDATED_TABLES.has(tableName)
        ? await loadValidationItemMap()
        : undefined;
      for (let index = 0; index < records.length; index++) {
        const rawKey = records[index][primaryKey];
        const key = typeof rawKey === 'number'
          ? String(rawKey)
          : typeof rawKey === 'string'
            ? rawKey.trim()
            : '';
        const record: Record<string, unknown> = { ...records[index] };
        if (key === '') {
          // P15-951 原口径保留：主键缺失/空串计为行级失败，事务前整批拒绝、不落库
          errors.push({ row: index + 1, reason: `缺少主键字段「${primaryKey}」` });
          continue;
        }
        record[primaryKey] = key;
        // P15-934：数值字段转换 + NaN 拒绝，非法行计入行级错误
        const coerced = coerceNumberFields(tableName, record);
        if (!coerced.ok) {
          errors.push({ row: index + 1, reason: coerced.reason });
          continue;
        }
        // N-01：配置类业务校验，越界行整批拒绝、不落库
        const rowErrors = await validateConfigRecord(tableName, coerced.record, validationItems);
        if (rowErrors.length > 0) {
          errors.push({ row: index + 1, reason: formatValidationReason(tableName, rowErrors) });
          continue;
        }
        normalized.push(coerced.record);
      }
      if (errors.length > 0) {
        return { success: false, errors, error: `校验失败 ${errors.length} 条，整批未导入` };
      }

      // 阶段二：单事务内逐条 put（覆盖语义），任一条失败由 Dexie 整体回滚
      await adminDbService.runInTransaction(
        [tableName as keyof GameDatabaseSchema],
        async () => {
          for (const record of normalized) {
            await adminDbService.put(tableName as keyof GameDatabaseSchema, record, String(record[primaryKey]));
          }
        },
      );
      return { success: true, data: { successCount: normalized.length } };
    } catch (error) {
      errorHandler.report(error, `admin bulkAdd(${tableName}) 失败`);
      return {
        success: false,
        errors: [],
        error: `整批写入失败，已回滚：${error instanceof Error ? error.message : '批量导入失败'}`,
      };
    }
  }
}

export const adminService = new AdminService();
