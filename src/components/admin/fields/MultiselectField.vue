<template>
  <div class="form-group">
    <label>{{ field.label }}<span v-if="field.required" class="required-mark">*</span></label>
    <div class="multiselect-group">
      <label
        v-for="opt in field.options"
        :key="opt.value"
        class="multiselect-item"
        :class="{ checked: isSelected(opt.value) }"
      >
        <input
          type="checkbox"
          :value="opt.value"
          :checked="isSelected(opt.value)"
          :disabled="field.disabled"
          @change="toggleValue(opt.value)"
        />
        {{ opt.label }}
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 多选字段组件 */
import { computed } from 'vue';
import type { FormField, FormFieldValue } from './types';

const props = defineProps<{
  field: FormField;
  modelValue: FormFieldValue;
}>();

// P14-928 修复：删除从未 emit 的 blur 声明（复选框组无失焦校验语义），
// 避免误导调用方以为该组件会触发 blur 事件
// P15-1052 复核：确认本组件既无 blur 声明也无 blur emit，AdminForm 的 @blur 监听
// 对 multiselect 无副作用（复选框逐格勾选/取消即时生效，无"失焦才校验"语义），
// 维持 P14-928 的"删除声明"口径，不补 emit
const emit = defineEmits<{
  'update:modelValue': [value: string[]];
}>();

/**
 * 规范化当前值为字符串数组
 * P15-1031 修复：数据为数组的表（如职业装备 classRestriction）若混入字符串值，
 * 原实现把非数组一律当空，勾选后即丢失原值并降级为单值写回。此处把字符串按
 * '/' 拆条（与 AdminForm 初始化口径一致），保证原有限制项不丢失。
 */
const currentList = computed<string[]>(() => {
  const arr = props.modelValue;
  if (Array.isArray(arr)) return arr.map(v => String(v));
  if (arr === null || arr === undefined || arr === '') return [];
  return String(arr).split('/').map(s => s.trim()).filter(Boolean);
});

/** 判断是否选中 */
function isSelected(value: string): boolean {
  return currentList.value.includes(value);
}

/** 切换选中状态 */
function toggleValue(value: string): void {
  const current = [...currentList.value];
  const idx = current.indexOf(value);
  if (idx >= 0) {
    current.splice(idx, 1);
  } else {
    current.push(value);
  }
  emit('update:modelValue', current);
}
</script>

<style lang="less" scoped>
@import '@/styles/variables.less';

.form-group {
  margin-bottom: 16px;

  label {
    display: block;
    color: @text-secondary;
    font-size: @font-base;
    margin-bottom: 5px;
  }
}

.required-mark {
  color: @danger-color;
  margin-left: 2px;
}

.multiselect-group {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: @spacing-sm;
  max-height: 240px;
  overflow-y: auto;
  padding: @spacing-md;
  background: @white-03;
  border: 1px solid @border-color;
  border-radius: @radius-md;
}

.multiselect-item {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
  color: @text-secondary;
  font-size: @font-base;
  cursor: pointer;
  padding: @spacing-xs @spacing-sm;
  border-radius: @radius-sm;
  transition: background 0.15s;

  &:hover {
    background: @white-05;
  }

  &.checked {
    color: @accent-color;
    background: rgba(0, 200, 150, 0.08);
  }

  input[type='checkbox'] {
    accent-color: @accent-color;
    width: 14px;
    height: 14px;
    margin: 0;
    cursor: pointer;
  }
}
</style>
