/**
 * @fileoverview 德鲁伊变形系统模块导出（Phase 6.3）
 * @description 集中导出形态系统的类型、数据、服务函数和 Store
 * @module combat/forms
 */
export type {
  DruidFormType,
  FormStatModifiers,
  DruidForm,
  FormState
} from './types';

export { FORM_SWITCH_CONFIG } from './types';

export {
  DRUID_FORMS,
  DEFAULT_FORM,
  getFormByType,
  getAllForms,
  getSwitchableForms,
  // P20-002：形态技能池防悬空校验（DEV 自动执行，亦可由单测直接断言）
  validateDruidFormSkillRefs
} from './druidForms';

export {
  canSwitchForm,
  getFormStatModifiers,
  getFormHpMultiplier,
  getFormDamageMultiplier,
  getFormDefenseMultiplier,
  calculateFormSwitchHeal,
  getAvailableSkills,
  isSkillAvailableInForm,
  filterSkillsByForm,
  createInitialFormState,
  switchForm,
  tickCooldown,
  getCurrentForm,
  calculateFormStatDifference,
  // P20-002：switchTo / reset 共用的正负差值分流
  splitFormStatDelta
} from './service';

export type { FormStatDeltaSplit } from './service';

export { useFormStore } from './store';
