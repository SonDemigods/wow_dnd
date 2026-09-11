/**
 * @fileoverview 配置表写入前的数值字段收口转换（P15-934）
 * @description admin 表单控件产出的是原始字符串，写库前按 config-meta 表单字段定义
 *              （type: 'number'）统一做 Number() 转换；转换结果为 NaN 时拒绝写入，
 *              杜绝字符串数值污染战斗计算。校验收口在 service 公共层（UI 与非 UI
 *              必经），UI 侧不重复加码。
 * @module admin
 */
import { formFieldsMap } from '@/components/admin/config-meta/formFields';
import { CONFIG_TABLES } from './types';

/** 数值字段转换结果：成功返回新对象，失败返回 null（由调用方拒绝写入） */
export type CoerceResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; reason: string };

/**
 * 收集指定 Dexie 表中声明为 number 的表单字段名
 *
 * 字段类型以 config-meta/formFields 为唯一事实来源，避免按表特判。
 * 该文件对 @/modules/admin 的导入为纯类型导入（编译期擦除），不会引入循环依赖。
 */
export function getNumericFieldNames(dbTable: string): string[] {
  const meta = CONFIG_TABLES.find(t => t.dbTable === dbTable);
  if (!meta) return [];
  return formFieldsMap[meta.key]
    .filter(field => field.type === 'number')
    .map(field => field.key);
}

/**
 * 写库前对 number 声明字段做类型转换与 NaN 门禁（P15-934）
 *
 * - 字符串值：Number() 转换，空串/非数值（NaN）拒绝写入
 * - 已是 number 的值原样保留；null/undefined 不转换（清空语义由字段自身决定）
 * - 其余类型（boolean/对象等）原样透传，不做大范围 schema 校验（最小改动）
 *
 * @param dbTable - Dexie 表名（如 config_mobs）
 * @param record - 待写入记录（返回转换后的浅拷贝，不修改入参）
 * @returns 转换结果；任一 number 字段非法时 ok=false 并附中文原因
 */
export function coerceNumberFields(
  dbTable: string,
  record: Record<string, unknown>,
): CoerceResult {
  const numericFields = getNumericFieldNames(dbTable);
  if (numericFields.length === 0) return { ok: true, record: { ...record } };

  const result: Record<string, unknown> = { ...record };
  for (const field of numericFields) {
    const value = result[field];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (trimmed === '' || Number.isNaN(parsed)) {
      return { ok: false, reason: `字段「${field}」需要数值，收到「${value}」` };
    }
    result[field] = parsed;
  }
  return { ok: true, record: result };
}
