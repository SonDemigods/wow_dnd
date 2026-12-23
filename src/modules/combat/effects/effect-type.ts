/**
 * @fileoverview EffectType 独立类型定义
 * @description 从 effects/types.ts 拆出，供 skill 等外部模块引用，
 *              消除 skill ↔ combat 模块间类型循环依赖（P3-164）。
 *              本文件无任何 import，不产生模块间依赖。
 */

/** 效果类型 */
export type EffectType =
  | 'poison'       // 中毒：每回合扣血
  | 'burn'         // 灼烧：每回合扣血（比毒强）
  | 'stun'         // 眩晕：跳过回合
  | 'freeze'       // 冰冻：跳过回合+减速
  | 'silence'      // 沉默：无法使用技能
  | 'shield'       // 护盾：吸收伤害
  | 'attack_up'    // 攻击上升
  | 'attack_down'  // 攻击下降
  | 'defense_up'   // 防御上升
  | 'defense_down' // 防御下降
  | 'speed_up'     // 速度上升
  | 'speed_down'   // 速度下降
  | 'regen'        // 恢复：每回合回血
  | 'vulnerable'   // 易伤：受到的伤害增加
  | 'thorn'        // 反伤：反弹受到的伤害
  | 'taunt'        // 嘲讽：强制敌人攻击嘲讽来源的宠物（P0-3）
  | 'defend_stance'; // P15-018：敌方防御姿态（独立于 buff 的 defense_up，避免抢单例槽互污 value）

/** P4-022 修复：EffectType 值集合，供运行时校验使用 */
const EFFECT_TYPE_VALUES: ReadonlySet<string> = new Set([
  'poison', 'burn', 'stun', 'freeze', 'silence', 'shield',
  'attack_up', 'attack_down', 'defense_up', 'defense_down',
  'speed_up', 'speed_down', 'regen', 'vulnerable', 'thorn', 'taunt',
  'defend_stance',
]);

/**
 * 增益类效果类型集合（P19-015：全库唯一的 buff / debuff 分类来源）
 *
 * 消费方共三类，必须共用本表，否则同一效果在不同入口语义相反：
 * 1. 驱散分类（`usePlayerAction` / `usePetAction` 的「先驱散再施加」）
 * 2. 战斗弹窗效果条（`+/−` 前缀、图标渐变、badge 类名）
 * 3. 宠物状态条（`PetHpBar` 的 isBuff 标记）
 *
 * 口径说明：
 * - `thorn`（反伤）、`defend_stance`（防御姿态）属增益：它们强化持有者自身；
 * - `taunt`（嘲讽）以 `target: 'enemy'` 施加到**敌人**容器上、限制其目标选择，
 *   对持有者（敌人）而言是减益，故归减益侧（P19-N10 已确认挂载方向正确）。
 */
export const BUFF_EFFECT_TYPES: ReadonlySet<EffectType> = new Set<EffectType>([
  'shield', 'attack_up', 'defense_up', 'speed_up', 'regen', 'thorn', 'defend_stance',
]);

/**
 * 减益类效果类型集合（= EffectType 全集 − BUFF_EFFECT_TYPES，P19-015）
 *
 * 显式列出而非取补集，便于审阅；新增 EffectType 时须同时归类到本表或增益表，
 * 顶层 DEV 断言会兜住漏归类的情况。
 */
export const DEBUFF_EFFECT_TYPES: ReadonlySet<EffectType> = new Set<EffectType>([
  'poison', 'burn', 'stun', 'freeze', 'silence', 'attack_down', 'defense_down',
  'speed_down', 'vulnerable', 'taunt',
]);

/** 是否增益效果（接受任意字符串，未知类型归 false，供 UI 直接传 `Effect['type']` 之外的来源） */
export function isBuffEffectType(type: string): boolean {
  return BUFF_EFFECT_TYPES.has(type as EffectType);
}

/** 是否减益效果（未知类型归 false，UI 侧「既非增益亦非减益」按中性展示） */
export function isDebuffEffectType(type: string): boolean {
  return DEBUFF_EFFECT_TYPES.has(type as EffectType);
}

/**
 * 效果类型中文名表（P20-023：全库唯一来源）
 *
 * 口径：**任何面向玩家的文案**只能取本表，不得再建私有名称表。此前同一效果有三份名字：
 * `CombatPopup.vue` 的组件私有 `effectLabels`（缺 `taunt`，敌人徽章直接渲染成 `taunt -0`）、
 * `useSkillDisplay.ts` 的 `effectTypeNames`（措辞不同），宠物状态条又走后者 → 同一效果两处不一致。
 *
 * 类型写成 `Record<EffectType, string>`，新增效果类型时编译期即强制补名字；
 * 下方 DEV 断言再兜「值集合与本表键集不一致」这类漏项。
 */
export const EFFECT_TYPE_NAMES: Record<EffectType, string> = {
  poison: '中毒', burn: '灼烧', stun: '眩晕', freeze: '冰冻',
  silence: '沉默', shield: '护盾', attack_up: '加攻', attack_down: '降攻',
  defense_up: '加防', defense_down: '降防', speed_up: '加速', speed_down: '减速',
  regen: '回复', vulnerable: '易伤', thorn: '反伤', taunt: '嘲讽',
  defend_stance: '防御姿态',
};

/** 效果类型中文名（接受任意字符串，未知类型原样返回，供 UI 传 `Effect['type']` 之外的来源） */
export function getEffectTypeName(type: string): string {
  const name = EFFECT_TYPE_NAMES[type as EffectType];
  if (name === undefined && import.meta.env.DEV) {
    console.warn(`[效果名称] 未登记中文名的效果类型：${type}`);
  }
  return name ?? type;
}

// P19-015：开发期断言两张分类表覆盖全部 EffectType 且互不重叠，防新增类型漏归类
// P20-023：同一断言扩展到中文名表——漏登记中文名就是玩家看到英文 key 的唯一成因
if (import.meta.env.DEV) {
  const uncovered = [...EFFECT_TYPE_VALUES].filter(
    t => !BUFF_EFFECT_TYPES.has(t as EffectType) && !DEBUFF_EFFECT_TYPES.has(t as EffectType)
  );
  const overlapped = [...BUFF_EFFECT_TYPES].filter(t => DEBUFF_EFFECT_TYPES.has(t));
  const unnamed = [...EFFECT_TYPE_VALUES].filter(t => !(t in EFFECT_TYPE_NAMES));
  if (uncovered.length > 0 || overlapped.length > 0 || unnamed.length > 0) {
    console.error(
      `[效果分类校验] 分类表不完整：未覆盖 ${uncovered.join(', ') || '无'}` +
      `；同时归入增益与减益 ${overlapped.join(', ') || '无'}` +
      `；缺中文名 ${unnamed.join(', ') || '无'}`
    );
  }
}

/**
 * 类型守卫：验证字符串是否为合法的 EffectType
 * 替代裸 `as EffectType` 断言，提供运行时安全保障。
 */
export function isEffectType(value: string): value is EffectType {
  return EFFECT_TYPE_VALUES.has(value);
}
