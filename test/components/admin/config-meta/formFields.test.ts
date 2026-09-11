/**
 * @fileoverview 表单字段定义（config-meta/formFields.ts）单元测试
 *
 * 重点覆盖 P15-1031：classRestriction 在三张表下游形态不同，字段控件口径必须与之一致，
 * 否则编辑保存会破坏下游数据契约：
 * - config_class_equipment：下游为数组（checkClassRestriction 的 .includes / 数据 ['warrior']）→ multiselect
 * - config_set_definitions：下游为单职业字符串（ItemSet.classRestriction?: string）→ select
 * - config_skills：下游为单值比较（skill/db.ts `=== classId`）→ 单选文本
 *
 * 遵循 code_rule：纯函数/静态断言、AAA、不 any。
 */
import { describe, it, expect } from 'vitest';
import { formFieldsMap } from '@/components/admin/config-meta/formFields';

/** 取某表 classRestriction 字段定义 */
function classRestrictionField(table: keyof typeof formFieldsMap) {
  return formFieldsMap[table].find(f => f.key === 'classRestriction');
}

describe('classRestriction 字段控件口径（P15-1031）', () => {
  it('classEquipment.classRestriction 为 multiselect（下游为数组）', () => {
    expect(classRestrictionField('classEquipment')?.type).toBe('multiselect');
  });

  it('setDefinitions.classRestriction 为 select（下游为单职业字符串）', () => {
    expect(classRestrictionField('setDefinitions')?.type).toBe('select');
  });

  it('skills.classRestriction 为单选文本（下游为单值比较）', () => {
    expect(classRestrictionField('skills')?.type).toBe('text');
  });
});
