/**
 * @fileoverview 德鲁伊形态系统状态管理 Store（Phase 6.3）
 * @description 管理德鲁伊形态切换状态，提供切换形态的 Action。
 *              形态效果通过 service 纯函数计算，供战斗系统和角色属性系统消费。
 * @module combat/forms
 */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { DruidForm, DruidFormType, FormState } from './types';
import {
  canSwitchForm,
  switchForm,
  tickCooldown,
  getCurrentForm,
  getFormStatModifiers,
  calculateFormSwitchHeal,
  getAvailableSkills,
  isSkillAvailableInForm,
  calculateFormStatDifference,
  createInitialFormState,
  splitFormStatDelta
} from './service';
import { getSwitchableForms, getFormByType } from './druidForms';
// P9-077 修复：移除直接 import useCharacterStore/useLogStore，改为通过 setFormContext 注入
import type { Stats } from '@/modules/character';
import type { LogEntry } from '@/modules/log';
import { generateLogId } from '@/modules/log';

// ============================================================================
// P9-077 修复：外部依赖注入（参照 enemy/store.ts setBossCreateFn 模式）
// ============================================================================

/**
 * 形态系统外部上下文接口
 *
 * 由调用方（GameBootstrap 或战斗初始化）在 Pinia 就绪后通过 setFormContext 注入，
 * 替代原先直接 import useCharacterStore/useLogStore，便于测试 mock 与依赖收口。
 */
export interface FormStoreContext {
  /**
   * 角色**基础上限**（不含形态 HP 倍率，P21-040）
   *
   * 形态切换治疗以此为基数：配置写「切换恢复 10% 生命」就应当恒为基础上限的 10%。
   * 原口径取的是含形态倍率的有效上限，熊形态（+30% HP）切走时按 1.3 倍上限算治疗
   * （配置 10% 实给 13%），且此时倍率尚未下调，随后降回 1.0 还会把一部分治疗钳掉——
   * 同一档配置的治疗量随「从哪个形态切走」漂移。
   */
  readonly baseMaxHp: number;
  /** 恢复生命值，返回实际治疗增量（P21-040：受有效上限封顶后的净值） */
  receiveHeal: (amount: number) => Promise<number>;
  /** 施加属性加成（正值 delta） */
  applyBonus: (delta: Partial<Stats>) => Promise<void>;
  /** 移除属性加成（正值 delta，表示要移除的量） */
  removeBonus: (delta: Partial<Stats>) => Promise<void>;
  /** P12-006 修复：设置形态 HP 倍率 */
  setFormHpMultiplier: (multiplier: number) => void;
  /** 添加冒险日志条目 */
  addLogEntry: (entry: LogEntry) => void;
}

/** 注入的外部上下文引用（未注入时 switchTo 会抛出错误提示） */
let formCtx: FormStoreContext | null = null;

/**
 * 注入形态系统所需的外部上下文
 *
 * 由 GameBootstrap 或战斗初始化代码在 Pinia 就绪后调用，
 * 替代原先在 store 顶层直接 `useCharacterStore()` / `useLogStore()`。
 *
 * @param ctx - 外部上下文（character/log Store 的相关方法）
 */
export function setFormContext(ctx: FormStoreContext): void {
  formCtx = ctx;
}

/**
 * 清除形态系统外部上下文引用
 *
 * P10-025 修复：角色切换或 GameBootstrap.dispose 时调用，
 * 避免旧 formCtx 引用残留导致角色切换后操作到旧 Store 实例。
 */
export function clearFormContext(): void {
  formCtx = null;
}

/**
 * 德鲁伊形态 Store
 *
 * ## 导出接口分类
 *
 * | 分类 | 成员 | 说明 |
 * |------|------|------|
 * | 响应式状态 | `currentForm`, `availableForms`, `cooldownRemaining` | 形态状态 |
 * | 计算属性 | `currentFormDef`, `statModifiers`, `switchableForms`, `hpMultiplier`, `damageMultiplier`, `defenseMultiplier`, `speedMultiplier` | 派生状态 |
 * | 生命周期 | `initialize`, `reset` | 战斗进入/退出时调用 |
 * | 操作 | `switchTo`, `tickCooldownEnd` | 形态切换/冷却 |
 * | 查询 | `canSwitch`, `isSkillAvailable`, `getAvailableSkills`, `calculateHealAmount` | 纯查询 |
 */
export const useFormStore = defineStore('druidForm', () => {
  // P9-077 修复：通过 formCtx 访问外部 Store，不再直接持有 useCharacterStore/useLogStore

  // ==================== 响应式状态 ====================

  /** 形态系统完整状态 */
  const formState = ref<FormState>(createInitialFormState());
  // P12-007 修复：防重入标志
  let isSwitching = false;

  // ==================== 计算属性 ====================

  /** 当前形态定义 */
  const currentFormDef = computed<DruidForm>(() => getCurrentForm(formState.value));

  /** 当前形态 ID */
  const currentForm = computed<DruidFormType>(() => formState.value.currentForm);

  /** 当前形态的属性修正 */
  const statModifiers = computed(() => getFormStatModifiers(formState.value.currentForm));

  /**
   * 可切换的形态列表（不含当前形态）
   *
   * P20-002：同时按 `availableForms`（已解锁形态账本）过滤，未解锁形态不进入 UI 入口，
   * 与 `canSwitchForm` 的解锁门禁保持同一口径，避免「按钮可见但点了被拒」。
   */
  const switchableForms = computed(() =>
    getSwitchableForms(formState.value.currentForm).filter(form =>
      formState.value.availableForms.includes(form.id)
    )
  );

  /** 当前形态生命上限倍率 */
  const hpMultiplier = computed(() => statModifiers.value.hpMultiplier);

  /** 当前形态伤害倍率 */
  const damageMultiplier = computed(() => statModifiers.value.damageMultiplier);

  /** 当前形态防御倍率 */
  const defenseMultiplier = computed(() => statModifiers.value.defenseMultiplier);

  /** 当前形态速度倍率 */
  const speedMultiplier = computed(() => statModifiers.value.speedMultiplier);

  // ==================== 生命周期 ====================

  /**
   * 初始化形态系统（进入战斗时调用）
   *
   * 默认重置为人形形态，冷却清零。
   * 可传入 savedState 从存档恢复。
   */
  function initialize(savedState?: Partial<FormState>): void {
    // P10-018: initialize 恢复非 humanoid 形态时不应用 stat bonus（设计保留）
    formState.value = {
      ...createInitialFormState(),
      ...savedState
    };
    // P14-207 修复：恢复非 humanoid 形态时需设置 HP 倍率，否则 HP 倍率静默为 1.0
    if (formState.value.currentForm !== 'humanoid' && formCtx) {
      const formDef = getFormByType(formState.value.currentForm);
      formCtx.setFormHpMultiplier(formDef.modifiers.hpMultiplier);
    }
  }

  /**
   * 按「旧形态 → 新形态」的属性差值同步角色属性（P20-002 修复）
   *
   * switchTo 与 reset 共用本函数，是形态加成应用/回退的**唯一**入口：
   * 差值分流统一委托 `splitFormStatDelta`，保证任意切换序列的净效果恒等于
   * 「当前形态的形态加成」，回到 humanoid 时净效果为 0（双向对称不变量）。
   *
   * @param fromForm - 差值基准形态
   * @param toForm - 目标形态
   */
  async function applyFormStatDelta(fromForm: DruidFormType, toForm: DruidFormType): Promise<void> {
    if (!formCtx || fromForm === toForm) return;
    const statDiff = calculateFormStatDifference(fromForm, toForm);
    const { positive, negative } = splitFormStatDelta(statDiff.statModifiers);
    if (Object.keys(positive).length > 0) {
      try { await formCtx.applyBonus(positive); } catch (e) { console.error('[FormsStore] applyBonus 失败:', e); }
    }
    if (Object.keys(negative).length > 0) {
      try { await formCtx.removeBonus(negative); } catch (e) { console.error('[FormsStore] removeBonus 失败:', e); }
    }
  }

  /**
   * 重置形态系统（退出战斗时调用）
   *
   * P14-202 修复：若当前处于非 humanoid 形态，需移除该形态的属性加成，
   * 否则属性膨胀持续到战斗后。
   * P20-002 修复：回退算式改与 switchTo 共用 `applyFormStatDelta`
   * （原实现只收集 `delta > 0` 并整体 removeBonus，方向与 switchTo 相反）。
   * 因加成回退是异步的，返回值改为 Promise，由 `endCombat` await；
   * 形态状态与 HP 倍率仍同步复位，保持既有同步断言语义。
   */
  function reset(): Promise<void> {
    const fromForm = formState.value.currentForm;
    formState.value = createInitialFormState();
    // P12-006 修复：退出战斗时重置形态 HP 倍率
    formCtx?.setFormHpMultiplier(1);
    return applyFormStatDelta(fromForm, 'humanoid');
  }

  // ==================== Action：形态切换 ====================

  /**
   * 切换到目标形态
   *
   * 完整流程：
   * 1. 调用 canSwitchForm 校验可切换性
   * 2. 计算治疗量并应用到角色
   * 3. 通过 switchForm 纯函数更新状态
   * 4. 记录冒险日志
   *
   * P3-96 修复：返回类型由 `Promise<boolean>` 改为 `Promise<{ success: boolean; reason?: string }>`，
   *            冷却/未解锁/同形态等失败场景携带 reason 字段，供调用方做响应式反馈（如 toast 提示）。
   *
   * @param targetForm - 目标形态
   * @returns `{ success, reason?, formName? }` — 成功返回 `{ success: true, formName }`；
   *          失败返回 `{ success: false, reason }`（reason 为中文拒绝文案，供 UI toast）
   */
  async function switchTo(targetForm: DruidFormType): Promise<{ success: boolean; reason?: string; formName?: string }> {
    // P12-007 修复：防重入
    if (isSwitching) return { success: false, reason: '正在切换形态中' };
    isSwitching = true;
    try {
    if (!formCtx) {
      // P9-077 修复：未注入外部上下文时显式报错，而非静默失败
      console.error('[FormsStore] formCtx 未注入，请先调用 setFormContext()');
      return { success: false, reason: '形态系统未初始化' };
    }

    const result = canSwitchForm(targetForm, formState.value);
    if (!result.canSwitch) {
      // P3-96 修复：返回失败原因，调用方可据 reason 给出 toast 提示
      return { success: false, reason: result.reason };
    }

    // P3-87 修复：直接调用 getFormByType，避免创建多余的临时对象
    const newForm = getFormByType(targetForm);

    // P9-071 修复：switchTo 时应用形态属性修正到角色
    // P20-002 修复：分流算式收敛到 applyFormStatDelta，与 reset 回退共用同一口径
    await applyFormStatDelta(formState.value.currentForm, targetForm);

    // 应用形态切换治疗（P21-040：基数取不含形态倍率的基础上限，与来源形态无关）
    const healAmount = calculateFormSwitchHeal(targetForm, formCtx.baseMaxHp);
    let healedAmount = 0;
    if (healAmount > 0) {
      // P1-11 修复：await receiveHeal 并添加 try-catch，避免未捕获的 Promise rejection
      try {
        healedAmount = await formCtx.receiveHeal(healAmount);
      } catch (e) {
        console.error('[FormsStore] receiveHeal 失败:', e);
      }
    }

    // 更新形态状态
    formState.value = switchForm(formState.value, targetForm);

    // P12-006 修复：应用 HP 倍率（熊形态 +30% HP 等）
    formCtx.setFormHpMultiplier(newForm.modifiers.hpMultiplier);

    // 记录冒险日志
    formCtx.addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'combat',
      // P21-040：日志按**实际到账**的治疗量写（受有效上限封顶时申请量会被削减），
      // 满血切换则不再虚报「恢复 X 点生命」
      message: healedAmount > 0
        ? `切换为${newForm.name}，恢复 ${healedAmount} 点生命`
        : `切换为${newForm.name}`,
      icon: newForm.icon
    });

      // P20-002：回传形态名称，供战斗侧写中文战斗日志与 UI 提示（调用方无需再查表）
      return { success: true, formName: newForm.name };
    } finally {
      isSwitching = false;
    }
  }

  /**
   * 回合结束时减少冷却
   */
  function tickCooldownEnd(): void {
    formState.value = tickCooldown(formState.value);
  }

  // ==================== 查询方法 ====================

  /**
   * 检查是否可以切换到目标形态
   *
   * @param targetForm - 目标形态
   * @returns 是否可切换
   */
  function canSwitch(targetForm: DruidFormType): boolean {
    return canSwitchForm(targetForm, formState.value).canSwitch;
  }

  /**
   * 检查技能在当前形态下是否可用
   *
   * @param skillId - 技能 ID
   * @returns 是否可用
   */
  function isSkillAvailable(skillId: string): boolean {
    return isSkillAvailableInForm(skillId, formState.value.currentForm);
  }

  /**
   * 获取当前形态可用的技能列表
   *
   * @returns 可用技能 ID 数组
   */
  function getSkills(): string[] {
    return getAvailableSkills(formState.value.currentForm);
  }

  /**
   * 计算切换到目标形态的治疗量
   *
   * P21-040：与 switchTo 同口径，基数为不含形态倍率的基础上限。
   *
   * @param targetForm - 目标形态
   * @returns 治疗量
   */
  function calculateHealAmount(targetForm: DruidFormType): number {
    // P9-077 修复：通过 formCtx 访问上限
    return calculateFormSwitchHeal(targetForm, formCtx?.baseMaxHp ?? 0);
  }

  return {
    // 响应式状态
    formState,
    currentForm,

    // 计算属性
    currentFormDef,
    statModifiers,
    switchableForms,
    hpMultiplier,
    damageMultiplier,
    defenseMultiplier,
    speedMultiplier,

    // 生命周期
    initialize,
    reset,

    // 操作
    switchTo,
    tickCooldownEnd,

    // 查询
    canSwitch,
    isSkillAvailable,
    getSkills,
    calculateHealAmount
  };
});
