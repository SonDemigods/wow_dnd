<template>
  <!-- P15-1052 修复：根节点用 @blur.capture 真实 emit blur。
       blur 事件不冒泡，普通 @blur 只在自身失焦时触发，挂在根 div 上收不到子输入框失焦；
       捕获阶段能收到任意后代（textarea / 键值对 input）的 blur，
       两种编辑模式下的失焦都会冒泡式地转成组件 blur，使 AdminForm 单字段失焦校验生效 -->
  <div class="form-group" @blur.capture="$emit('blur')">
    <div class="json-editor">
      <div class="json-toolbar">
        <span class="json-label">{{ field.label }}<span v-if="field.required" class="required-mark">*</span></span>
        <button type="button" class="btn-json-mode" @click="toggleJsonMode">
          {{ jsonMode ? '键值对' : '文本' }}
        </button>
      </div>

      <!-- 文本模式 -->
      <textarea
        v-if="!jsonMode"
        :id="'field-' + field.key"
        :value="modelValue as string"
        :placeholder="field.placeholder"
        :disabled="field.disabled"
        class="form-input form-textarea form-json"
        rows="5"
        @input="$emit('update:modelValue', getTextValue($event))"
      />

      <!-- 键值对模式 -->
      <div v-else class="json-kv-editor">
        <div v-for="(item, idx) in jsonEntries" :key="idx" class="json-kv-row">
          <input
            v-model="item.key"
            type="text"
            class="form-input json-kv-key"
            placeholder="键"
            @input="syncJsonKv"
          />
          <input
            v-model="item.value"
            type="text"
            class="form-input json-kv-value"
            placeholder="值"
            @input="syncJsonKv"
          />
          <button type="button" class="btn-kv-remove" @click="removeJsonEntry(idx)">×</button>
        </div>
        <button type="button" class="btn-kv-add" @click="addJsonEntry">+ 添加属性</button>
      </div>

      <!-- 嵌套值不支持键值对模式的提示 -->
      <p v-if="kvNestedError" class="json-error">键值对模式仅支持数字/布尔/字符串等简单值，检测到对象或数组，请改用文本模式编辑</p>

      <!-- JSON 解析错误提示（文本/键值对模式通用） -->
      <p v-if="parseError || submitError" class="json-error">JSON 解析失败，请检查格式</p>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * JSON 字段编辑器组件
 *
 * 支持两种编辑模式：
 * - 文本模式：直接编辑 JSON 字符串
 * - 键值对模式：通过 key-value 输入对编辑简单对象
 *
 * 内部管理 jsonMode / jsonEntries / parseError 状态。
 * submitError 由父组件（AdminForm）在提交时设置。
 */
import { ref, watch } from 'vue';
import type { FormField, FormFieldValue } from './types';

const props = defineProps<{
  field: FormField;
  modelValue: FormFieldValue;
  /** 提交时解析失败的标记（由 AdminForm 设置） */
  submitError?: boolean;
}>();

// P15-1052 修复：blur 原先只声明不 emit，AdminForm 的单字段失焦校验对 json 字段永不生效；
// 现由根节点 @blur.capture 真实触发（见模板注释）。
// 口径对齐 fields/MultiselectField.vue（P14-928 已删除其从不 emit 的 blur 声明）。
const emit = defineEmits<{
  'update:modelValue': [value: string];
  blur: [];
}>();

/** JSON 编辑器模式（true=键值对, false=文本） */
const jsonMode = ref(false);
/** JSON 解析错误标记（切换模式时解析失败） */
const parseError = ref(false);
/** 键值对模式不支持嵌套值的标记（检测到对象/数组时置真并保持文本模式） */
const kvNestedError = ref(false);

/** 键值对支持的原始 JSON 值类型（P15-1033：类型保真，杜绝 [object Object]/数字变字符串） */
type KvValueType = 'string' | 'number' | 'boolean' | 'null';
/** 键值对条目：记录原始类型以便写回时还原 */
interface KvEntry {
  key: string;
  value: string;
  type: KvValueType;
}

/** JSON 键值对缓存 */
const jsonEntries = ref<KvEntry[]>([]);

/** 从输入事件中安全提取文本值 */
function getTextValue(e: Event): string {
  const target = e.target;
  if (target instanceof HTMLTextAreaElement) return target.value;
  return '';
}

/** 推断原始 JSON 值的类型标签 */
function inferType(v: unknown): KvValueType {
  if (v === null) return 'null';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

/** 判断值是否为对象/数组（键值对模式不支持） */
function isNested(v: unknown): boolean {
  return typeof v === 'object' && v !== null;
}

/** 按记录的类型将文本值还原为原始 JSON 类型 */
function restoreValue(entry: KvEntry): unknown {
  switch (entry.type) {
    case 'number': {
      const n = Number(entry.value);
      // 用户输入非数字时回退为字符串，避免写入 NaN
      return Number.isNaN(n) ? entry.value : n;
    }
    case 'boolean':
      return entry.value === 'true';
    case 'null':
      return null;
    default:
      return entry.value;
  }
}

/** 由键值对条目构建对象（保留各值的原始类型） */
function buildObjectFromEntries(): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  jsonEntries.value.forEach(e => {
    if (e.key) obj[e.key] = restoreValue(e);
  });
  return obj;
}

/** 切换 JSON 编辑模式 */
function toggleJsonMode(): void {
  if (jsonMode.value) {
    // 键值对 → 文本：按原始类型序列化，数字/布尔不会被 String 化
    jsonMode.value = false;
    emit('update:modelValue', JSON.stringify(buildObjectFromEntries(), null, 2));
  } else {
    // 文本 → 键值对
    try {
      const raw = props.modelValue;
      if (raw && typeof raw === 'string' && raw.trim()) {
        const obj = JSON.parse(raw);
        if (typeof obj === 'object' && !Array.isArray(obj)) {
          // P15-1033：存在对象/数组值时拒绝进入键值对模式，避免 [object Object]/"1,2"
          const entries = Object.entries(obj as Record<string, unknown>);
          if (entries.some(([, v]) => isNested(v))) {
            kvNestedError.value = true;
            return;
          }
          kvNestedError.value = false;
          jsonEntries.value = entries.map(([k, v]) => ({ key: k, value: String(v), type: inferType(v) }));
          parseError.value = false;
          jsonMode.value = true;
          return;
        }
      }
      parseError.value = true;
    } catch (e) {
      console.error(e);
      parseError.value = true;
    }
  }
}

/** 同步键值对到 modelValue */
// P14-922 修复：标记内部更新，防止 watch modelValue 时重置 KV 编辑器状态
let internalUpdate = false;
function syncJsonKv(): void {
  internalUpdate = true;
  // 保留原始类型序列化，杜绝数值/布尔被写成字符串
  emit('update:modelValue', JSON.stringify(buildObjectFromEntries(), null, 2));
  parseError.value = false;
}

/** 添加键值对条目 */
function addJsonEntry(): void {
  jsonEntries.value.push({ key: '', value: '', type: 'string' });
}

/** 删除键值对条目 */
function removeJsonEntry(index: number): void {
  jsonEntries.value.splice(index, 1);
  syncJsonKv();
}

// 当 modelValue 变化（切换记录时），重置内部状态
// P14-922 修复：内部 emit 引起的 modelValue 变化不重置 KV 编辑器状态
watch(
  () => props.modelValue,
  () => {
    if (internalUpdate) {
      internalUpdate = false;
      return;
    }
    jsonMode.value = false;
    parseError.value = false;
    kvNestedError.value = false;
    jsonEntries.value = [];
  }
);
</script>

<style lang="less" scoped>
@import '@/styles/variables.less';

.form-group {
  margin-bottom: 16px;
}

.json-editor {
  .json-toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
      .json-label { color: @text-secondary; font-size: @font-base; }
    }

    .required-mark {
      color: @danger-color;
      margin-left: 2px;
    }
  .btn-json-mode {
    font-size: @font-xs;
    padding: 2px 8px;
    background: @white-08;
    border: 1px solid @border-color;
    border-radius: @radius-sm;
    color: @text-secondary;
    cursor: pointer;
    &:hover { background: @white-15; }
  }
}

.form-textarea {
  width: 100%;
  padding: @spacing-md @spacing-xl;
  background: @white-05;
  border: 1px solid @border-color;
  border-radius: @radius-md;
  color: @text-primary;
  font-size: @font-md;
  outline: none;
  box-sizing: border-box;
  resize: vertical;

  &:focus {
    border-color: @accent-color;
  }

  &:disabled {
    opacity: @opacity-dimmed;
    cursor: not-allowed;
    background: rgba(255, 255, 255, 0.02);
  }
}

.form-json {
  font-family: 'Courier New', monospace;
  font-size: @font-sm;
}

.json-kv-editor {
  display: flex;
  flex-direction: column;
  gap: @spacing-sm;
}

.json-kv-row {
  display: flex;
  gap: @spacing-sm;
  align-items: center;
}

.json-kv-key {
  flex: 1;
  width: 40% !important;
}

.json-kv-value {
  flex: 1;
  width: 40% !important;
}

.form-input {
  padding: @spacing-md @spacing-xl;
  background: @white-05;
  border: 1px solid @border-color;
  border-radius: @radius-md;
  color: @text-primary;
  font-size: @font-md;
  outline: none;
  box-sizing: border-box;

  &:focus {
    border-color: @accent-color;
  }
}

.btn-kv-remove {
  width: 24px;
  height: 24px;
  background: rgba(255, 68, 68, 0.2);
  border: none;
  border-radius: @radius-sm;
  color: @danger-color;
  cursor: pointer;
  font-size: @font-md;
  line-height: 1;
  &:hover { background: rgba(255, 68, 68, 0.4); }
}

.btn-kv-add {
  font-size: @font-sm;
  padding: @spacing-xs @spacing-xl;
  background: @white-05;
  border: 1px dashed @border-color;
  border-radius: @radius-sm;
  color: @text-secondary;
  cursor: pointer;
  &:hover { background: @white-10; }
}

.json-error {
  color: @danger-color;
  font-size: @font-sm;
  margin: 4px 0 0;
}
</style>
