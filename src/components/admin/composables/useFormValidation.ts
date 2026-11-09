/**
 * @fileoverview AdminForm 表单校验引擎
 *
 * 提供基于 FormField 定义的客户端校验：
 * - required：非空校验
 * - pattern：正则校验
 * - min/max：数值范围校验
 * - minLength/maxLength：文本长度校验
 * - json：JSON 格式校验 + P19-032 的取值门禁（jsonEnums / jsonPatterns）
 *
 * 使用方式：
 * ```ts
 * const { errors, validate, validateField } = useFormValidation(fields, formData);
 * if (validate()) { // 提交 }
 * ```
 */
import { reactive } from 'vue';
import type { FormField, FormFieldValue } from '@/components/admin/fields/types';
import { validateJsonEnums, validateJsonPatterns } from '@/modules/admin/jsonFieldSchema';

/** 字段错误信息映射 */
export type FieldErrors = Record<string, string>;

/**
 * 表单字段来源：静态数组，或返回当前字段的 getter/Ref 取值函数。
 *
 * P15-1030 修复：切换配置表时 AdminForm 不重建，setup 一次性捕获的数组引用会停留在首挂载表；
 * 传入 getter 让 validate 每次读取实时 fields，避免用旧表字段集校验新表 formData。
 */
export type FormFieldsSource = FormField[] | (() => FormField[]);

/**
 * 表单校验 composable
 *
 * @param fields - 表单字段定义列表，或返回当前字段列表的 getter
 * @param formData - 表单数据（reactive 对象）
 * @returns errors 响应式错误映射 + validate 全量校验 + validateField 单字段校验
 */
export function useFormValidation(
  fields: FormFieldsSource,
  formData: Record<string, FormFieldValue>,
) {
  /** 响应式错误信息 */
  const errors = reactive<FieldErrors>({});

  /** 解析实时字段列表：getter 每次调用取当前值，静态数组直接返回（向后兼容） */
  const resolveFields = (): FormField[] =>
    typeof fields === 'function' ? fields() : fields;

  /**
   * 校验单个字段
   * @param field - 字段定义
   * @returns 错误信息（空字符串表示通过）
   */
  function validateField(field: FormField): string {
    const value = formData[field.key];

    // required 校验
    if (field.required) {
      if (value === null || value === undefined || value === '') {
        return '此字段为必填';
      }
      if (Array.isArray(value) && value.length === 0) {
        return '此字段为必填';
      }
    }

    // 非必填字段且值为空时跳过后续校验
    const isEmpty = value === null || value === undefined || value === '';
    if (isEmpty && !field.required) return '';

    // pattern 校验（仅对 text/textarea 类型）
    if (field.pattern && (field.type === 'text' || field.type === 'textarea')) {
      const regex = new RegExp(field.pattern);
      if (!regex.test(String(value))) {
        return field.patternMessage || '格式不正确';
      }
    }

    // min/max 校验（仅对 number 类型）
    if (field.type === 'number') {
      // P14-930 修复：原三元两分支均为 Number(value) 完全相同，合并为单一表达式，校验行为不变
      const numValue = Number(value);
      if (!isNaN(numValue)) {
        if (field.min !== undefined && numValue < field.min) {
          return `不能小于 ${field.min}`;
        }
        if (field.max !== undefined && numValue > field.max) {
          return `不能大于 ${field.max}`;
        }
      }
    }

    // minLength/maxLength 校验（仅对 text/textarea 类型）
    if (field.minLength !== undefined || field.maxLength !== undefined) {
      const strValue = String(value);
      if (field.minLength !== undefined && strValue.length < field.minLength) {
        return `至少 ${field.minLength} 个字符`;
      }
      if (field.maxLength !== undefined && strValue.length > field.maxLength) {
        return `最多 ${field.maxLength} 个字符`;
      }
    }

    // json 校验
    if (field.type === 'json') {
      const rawText = typeof value === 'string' ? value : null;
      if (rawText !== null && !rawText.trim()) return '';
      let parsed: unknown;
      if (rawText !== null) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return 'JSON 格式不正确';
        }
      } else if (typeof value === 'object') {
        // 对象模式（JsonField 结构化编辑）：本身已是合法结构，直接进入取值门禁
        parsed = value;
      } else {
        return '';
      }

      // P19-032 修复：仅「可 JSON.parse」不构成门禁——效果类型写成 `damage_mulitplier`、
      // stat 写成 `strg` 也能保存，运行时 switch 无匹配分支即静默丢弃效果，
      // 玩家点了天赋点却没有任何加成，全程无上报无提示。
      // 校验根包成 `{ [字段名]: 值 }`，使声明路径与 `admin/referenceGraph` 一致
      // （`talents[].effects[].type` 直接读得懂，不必写成 `[].effects[].type`）。
      const rooted = { [field.key]: parsed };
      if (field.jsonEnums) {
        const enumError = validateJsonEnums(rooted, field.jsonEnums);
        if (enumError) return enumError;
      }
      if (field.jsonPatterns) {
        const patternError = validateJsonPatterns(rooted, field.jsonPatterns);
        if (patternError) return patternError;
      }
    }

    return '';
  }

  /**
   * 校验单个字段并更新 errors
   * @param fieldKey - 字段 key
   */
  function validateFieldAndUpdate(fieldKey: string): void {
    const field = resolveFields().find(f => f.key === fieldKey);
    if (!field) return;
    const error = validateField(field);
    if (error) {
      errors[fieldKey] = error;
    } else {
      delete errors[fieldKey];
    }
  }

  /**
   * 全量校验
   * @returns true 表示全部通过
   */
  function validate(): boolean {
    let hasError = false;
    for (const field of resolveFields()) {
      const error = validateField(field);
      if (error) {
        errors[field.key] = error;
        hasError = true;
      } else {
        delete errors[field.key];
      }
    }
    return !hasError;
  }

  /** 清空所有错误 */
  function clearErrors(): void {
    Object.keys(errors).forEach(key => delete errors[key]);
  }

  return {
    errors,
    validate,
    validateField: validateFieldAndUpdate,
    clearErrors,
  };
}
