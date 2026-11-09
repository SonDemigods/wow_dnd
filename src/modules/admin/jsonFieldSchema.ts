/**
 * @fileoverview 后台 JSON 字段的取值门禁（纯函数，无 Vue / DB 依赖）
 *
 * P19-032：后台 JSON 字段原先只校验「可 JSON.parse」，把天赋 `effects[].type` 写成
 * `damage_mulitplier`、`stat` 写成 `strg` 也能保存成功——`talents/service.ts` 的 switch
 * 无匹配分支即静默丢弃效果，非法 `stat` 又被白名单过滤掉，玩家点了天赋点却没有任何加成，
 * 全程无上报无提示。P18-021 的注释把 DB 行交给「admin 校验兜底」，而该兜底并不存在。
 *
 * 本模块提供**路径式**取值校验，路径语法与 `admin/referenceGraph` 的点号路径同风格，
 * 另以 `[]` 后缀表示「遍历该数组的每个元素」：
 * - `talents[].effects[].type`：talents 数组 → 每个 talent 的 effects 数组 → 每个 effect 的 type
 * - `bonus[].kind`：bonus 对象上的 kind 字段
 *
 * 只做「已写出来的值是否合法」，不校验必填（必填仍由表单 required / validate.ts 负责）。
 *
 * @module admin
 */

/** 路径 → 允许的取值集合 */
export type JsonEnumSchema = Record<string, readonly string[]>;

/** 路径 → 值需匹配的正则（用于「多形态合法值」，如 `str` 与 `rage_max` 同为合法 stat 键） */
export type JsonPatternSchema = Record<string, string>;

/** 带定位信息的取值 */
interface LocatedValue {
  /** 可读定位（如 `talents[0].effects[1].type`），供错误文案直接指认 */
  at: string;
  value: unknown;
}

/** 最多展示的违规条数，避免长 JSON 把提示条刷屏 */
const MAX_REPORTED = 5;

/**
 * 沿路径收集所有叶子取值
 *
 * `[]` 后缀段表示「取该字段后遍历数组元素」；途中遇到 null / undefined / 非对象
 * 即停止下钻（结构不符不在此处报错，交给枚举 / 正则检查按缺省跳过）。
 */
function collectAt(
  value: unknown,
  segments: string[],
  index: number,
  trail: string,
  out: LocatedValue[]
): void {
  if (value === null || value === undefined) return;
  if (index === segments.length) {
    out.push({ at: trail, value });
    return;
  }

  const segment = segments[index];
  const isListStep = segment.endsWith('[]');
  const key = isListStep ? segment.slice(0, -2) : segment;

  if (typeof value !== 'object') return;

  if (key === '') {
    // 纯 `[]` 段：对当前数组的每个元素继续（保留索引定位）
    if (Array.isArray(value)) {
      value.forEach((element, i) => collectAt(element, segments, index + 1, `${trail}[${i}]`, out));
    }
    return;
  }

  const child = (value as Record<string, unknown>)[key];
  if (child === null || child === undefined) return;
  const childTrail = trail ? `${trail}.${key}` : key;

  if (isListStep) {
    if (!Array.isArray(child)) return;
    child.forEach((element, i) => collectAt(element, segments, index + 1, `${childTrail}[${i}]`, out));
    return;
  }
  collectAt(child, segments, index + 1, childTrail, out);
}

/** 收集路径上的取值并拼成 `定位=值` 片段（非法值才收集） */
function collectViolations(
  parsed: unknown,
  schema: Record<string, readonly string[] | string>,
  isPattern: boolean
): string[] {
  const violations: string[] = [];
  for (const [path, rule] of Object.entries(schema)) {
    const found: LocatedValue[] = [];
    collectAt(parsed, path.split('.'), 0, '', found);
    const allowed = isPattern ? null : (rule as readonly string[]);
    const regex = isPattern ? new RegExp(rule as string) : null;
    for (const { at, value } of found) {
      if (typeof value === 'string') {
        if (allowed && !allowed.includes(value)) {
          violations.push(`${at}="${value}" 不是允许值（允许：${allowed.join(' / ')}）`);
        } else if (regex && !regex.test(value)) {
          violations.push(`${at}="${value}" 格式非法`);
        }
      } else if (allowed) {
        violations.push(`${at} 必须为字符串（允许：${allowed.join(' / ')}）`);
      }
    }
  }
  return violations;
}

/**
 * 按枚举白名单校验已解析的 JSON 值
 *
 * @param parsed - `JSON.parse` 的结果
 * @param schema - 路径 → 允许取值集合
 * @returns 中文错误信息（全部合法时为空字符串）
 */
export function validateJsonEnums(parsed: unknown, schema: JsonEnumSchema): string {
  const violations = collectViolations(parsed, schema, false);
  if (violations.length === 0) return '';
  const shown = violations.slice(0, MAX_REPORTED).join('；');
  const more = violations.length > MAX_REPORTED ? ` 等共 ${violations.length} 处` : '';
  return `取值非法：${shown}${more}`;
}

/**
 * 按正则校验已解析的 JSON 值（用于「多形态合法值」的字段）
 *
 * @param parsed - `JSON.parse` 的结果
 * @param schema - 路径 → 正则
 * @returns 中文错误信息（全部合法时为空字符串）
 */
export function validateJsonPatterns(parsed: unknown, schema: JsonPatternSchema): string {
  const violations = collectViolations(parsed, schema, true);
  if (violations.length === 0) return '';
  const shown = violations.slice(0, MAX_REPORTED).join('；');
  const more = violations.length > MAX_REPORTED ? ` 等共 ${violations.length} 处` : '';
  return `格式非法：${shown}${more}`;
}
