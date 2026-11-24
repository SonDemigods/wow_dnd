/**
 * @fileoverview Boss 战斗引擎
 * @description Boss 机制执行器注册表、属性调整等核心逻辑。
 *              机制执行过程中动态注入的临时状态由 BossRuntimeState 接口定义，
 *              战斗结束后统一清除，不持久化。
 *
 * 阶段二升级：
 *   - 修复 `||` 吞 falsy 值问题（shieldAmount:0 / reflectPercent:0 等合法值被默认值覆盖）
 *   - 强化 params 类型：为每个机制定义独立 params 接口，消除 `as string` 断言
 *
 * 阶段三升级：
 *   - BossRuntimeState 接口提升至 boss/types.ts 公共类型，本文件改为导入
 *   - 3.3 子 PR：执行器入参从 EnemyInstance 迁移到组合式 BossInstance
 *     · 执行器读写 boss.runtime.xxx（运行时状态）和 boss.base.xxx（战斗属性）
 *     · executeBossMechanic 返回前调用 syncRuntimeToBase 同步 runtime 到 base 顶层
 *     · 移除 BossRuntime 别名与 `boss as BossRuntime` 断言
 */

import type { BossPhase, BossMechanic, BossMechanicType, BossInstance } from './types';
// P20-003 修复③：护盾量按 Boss 等级缩放（与 useBossMechanics.scaleBossEffectValue 同公式）、
// 护盾累计上限按本体最大生命比例。内联实现而非复用 combat 侧函数，避免 boss → combat 反向依赖
import { BOSS_EFFECT_SCALE_STEP, BOSS_SHIELD_MAX_HP_RATIO, BOSS_ENRAGE_ATTACK_MULTIPLIER_DEFAULT } from '@/config/combat';

// ============================================================================
// 机制参数强类型定义（阶段二升级）
// ============================================================================

/**
 * 狂暴机制参数
 * @property attackMultiplier - 攻击力提升倍率（默认 1.5）
 */
interface EnrageParams {
  attackMultiplier?: number;
}

/**
 * 伤害护盾机制参数
 * @property shieldAmount - 护盾数值（默认 30）
 */
interface DamageShieldParams {
  shieldAmount?: number;
}

/**
 * 反弹伤害机制参数
 * @property reflectPercent - 反弹比例 0-1（默认 0.2）
 */
interface ReflectDamageParams {
  reflectPercent?: number;
}

/**
 * 召唤小怪机制参数
 * @property count - 召唤数量（默认 1）
 */
interface SummonMinionsParams {
  count?: number;
}

/**
 * 减益光环机制参数
 * @property debuffType - 减益类型（默认 'attack_down'）
 */
interface DebuffAuraParams {
  debuffType?: string;
}

/**
 * 治疗区域机制参数
 * @property healPerTurn - 每回合回复量（默认 5）
 */
interface HealingZoneParams {
  healPerTurn?: number;
}

/**
 * 机制参数联合类型
 *
 * 汇总所有带参数机制的 params 接口，供执行器按需读取。
 * 未带参数的机制（invulnerable/revive 等）不在此联合中。
 */
type MechanicParams = Partial<
  EnrageParams &
  DamageShieldParams &
  ReflectDamageParams &
  SummonMinionsParams &
  DebuffAuraParams &
  HealingZoneParams
>;

// ============================================================================
// 机制执行器注册表
// ============================================================================

/**
 * 机制执行器函数类型
 *
 * 每个 Boss 机制对应一个执行器：从 params 提取参数（默认值兜底），
 * 将运行时状态注入到 BossInstance.runtime 上，战斗属性修改到 BossInstance.base 上。
 */
type MechanicExecutor = (boss: BossInstance, params?: MechanicParams) => void;

/**
 * P14-602 修复：将 DB 配置中的 params 值安全转为 number
 * 处理字符串数字（如 "3" → 3），非有限数返回 undefined（交由执行器默认值兜底）
 */
function toNum(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * 机制执行器注册表
 *
 * 将 BossMechanicType 映射为具体的执行函数。执行器按职责拆分为三组
 *（属性与防御、召唤与攻击、玩家效果与场景），最终合并为完整注册表。
 * 每个执行器负责：
 * 1. 从 params 中提取机制参数（使用默认值兜底）
 * 2. 将运行时状态注入到 BossRuntime 实例上
 *
 * 未在此处直接处理战斗效果的机制（如 stun_player、split 等），
 * 仅设置标记位，由 combat store 在后续流程中消费。
 *
 * 拆分说明（CODE-40 修复）：原为单一巨型 Record（17 个执行器集中声明），
 * 现按职责分组以便维护与查找。合并后的 mechanicExecutors 行为与原实现完全一致。
 */

// ---- 属性与防御类执行器：调整 Boss 自身属性或设置防御性状态 ----
type StatAndDefenseMechanic =
  | 'enrage' | 'damage_shield' | 'reflect_damage'
  | 'invulnerable' | 'revive' | 'counter_stance';

const statAndDefenseExecutors: Record<StatAndDefenseMechanic, MechanicExecutor> = {
  /** 狂暴：按 attackMultiplier 倍率提升物理与魔法攻击力（默认 1.5 倍，仅触发一次） */
  enrage: (boss, params) => {
    if (boss.runtime.enraged) return;
    // P10-015 修复：enrage 修改 base 属性前，先保存 originalBaseStats 快照
    // 防止 enrage 先于 applyPhaseStats 执行时，快照捕获到已 enrage 的值
    if (!boss.runtime.originalBaseStats) {
      boss.runtime.originalBaseStats = {
        physicalAttack: boss.base.physicalAttack,
        magicAttack: boss.base.magicAttack,
        physicalDefense: boss.base.physicalDefense,
        magicDefense: boss.base.magicDefense,
      };
    }
    // 阶段二修复：|| 会吞掉 0，改用 ?? 仅在 undefined/null 时回退
    // P21-017：缺省倍率收口到配置常量（校验器判据④按同一值计入总倍率）
    const multiplier = params?.attackMultiplier ?? BOSS_ENRAGE_ATTACK_MULTIPLIER_DEFAULT;
    // P13-008 修复：记录实际生效倍率，供 applyPhaseStats 阶段切换后按同值补回
    boss.runtime.enrageMultiplier = multiplier;
    boss.base.physicalAttack = Math.round((boss.base.physicalAttack ?? 10) * multiplier);
    // P15-006 修复：attackType='magical' 的 Boss 伤害取自 magicAttack，只乘物攻会让狂暴
    // 对纯法系 Boss（亡灵大法师、虚空领主等）完全空转，两攻需按同一倍率同步提升
    boss.base.magicAttack = Math.round((boss.base.magicAttack ?? 10) * multiplier);
    boss.runtime.enraged = true;
  },
  /**
   * 伤害护盾：叠加 shieldAmount 数值的护盾（默认 30）
   *
   * P20-003 修复③（两处语义变更）：
   * 1. **随等级缩放**：配置值是 1 级基准量，实际下发量与其余 Boss 机制同源
   *    （`floor(base × (1 + (level-1) × BOSS_EFFECT_SCALE_STEP))`，与
   *    useBossMechanics.scaleBossEffectValue 同公式，此处内联避免 boss→combat 反向依赖）。
   *    原实现完全不缩放，Lv17 Boss 的护盾与 Lv1 同量，配置语义与等级脱钩。
   * 2. **累计设上限**：累加结果钳制到 `floor(本体 maxHp × BOSS_SHIELD_MAX_HP_RATIO)`。
   *    原实现无上限、不衰减，常驻护盾阶段每 intervalTurns 稳定回盾，
   *    玩家 DPS 低于回盾速率时战斗永不收敛（boss_rock_lord 山崩阶段 80/2 回合为典型）。
   */
  damage_shield: (boss, params) => {
    // 阶段二修复：shieldAmount:0 是合法值（清空护盾），不应被默认值覆盖
    const shieldAmount = params?.shieldAmount ?? 30;
    if (shieldAmount === 0) {
      boss.runtime.shield = 0;
      return;
    }
    const level = boss.base.level;
    const scaledAmount = Math.floor(shieldAmount * (1 + (level - 1) * BOSS_EFFECT_SCALE_STEP));
    // P20-003：护盾池上限 = 本体当前等级最大生命的固定比例
    const cap = Math.floor(boss.base.maxHp * BOSS_SHIELD_MAX_HP_RATIO);
    // P8-401 修复：shieldAmount=0 时清空护盾；P12-009 修复：钳制下界为 0，防止负护盾值
    boss.runtime.shield = Math.min(cap, Math.max(0, (boss.runtime.shield ?? 0) + scaledAmount));
  },
  /** 反弹伤害：设置反弹比例（默认 20%） */
  reflect_damage: (boss, params) => {
    // 阶段二修复：reflectPercent:0 是合法值（不反弹），不应被默认值覆盖
    boss.runtime.reflectDamage = params?.reflectPercent ?? 0.2;
  },
  /**
   * 无敌：设置免疫所有伤害标记
   *
   * P15-004：该标记无参数、无回合计数，清除点固定在 processBossPhaseMechanics 入口
   *（每个 Boss 回合调用一次），因此语义为"免疫到 Boss 下次行动前"，
   * 之后由 intervalTurns 决定是否再次置位。
   */
  invulnerable: (boss) => { boss.runtime.invulnerable = true; },
  /** 复活：标记可复活一次 */
  revive: (boss) => { boss.runtime.canRevive = true; },
  /** 反击姿态：标记进入反击状态 */
  counter_stance: (boss) => { boss.runtime.counterStance = true; },
};

// ---- 召唤与攻击类执行器：召唤援军或改变攻击模式 ----
type SummonAndAttackMechanic =
  | 'summon_minions' | 'summon_elite' | 'aoe_attack' | 'charge_attack';

const summonAndAttackExecutors: Record<SummonAndAttackMechanic, MechanicExecutor> = {
  /** 召唤小怪：累加待召唤数量（由 combat store 实际创建） */
  summon_minions: (boss, params) => {
    // 阶段二修复：count:0 是合法值（不召唤），不应被默认值覆盖
    const count = params?.count ?? 1;
    boss.runtime.pendingSummons = (boss.runtime.pendingSummons ?? 0) + count;
  },
  /** 召唤精英怪：设置 runtime.pendingEliteSummons，由 useBossMechanics.applyMechanicEffect 消费 */
  summon_elite: (boss) => { boss.runtime.pendingEliteSummons = true; },
  /** 范围攻击：标记下次攻击为 AOE */
  aoe_attack: (boss) => { boss.runtime.aoeNextAttack = true; },
  /** 冲锋攻击：设置 runtime.charging，由 useEnemyAction.enemyAction 消费（下次攻击倍率放大） */
  charge_attack: (boss) => { boss.runtime.charging = true; },
};

// ---- 玩家效果与场景类执行器：影响玩家或场地，多数仅设置标记由 combat store/UI 消费 ----
// 实现说明：执行器仅置标记位（或为空），实际效果由 useBossMechanics.applyMechanicEffect
// 按机制类型分支应用（施加控制/减益效果、环境伤害、召唤分裂体、偷取增益等）。
type PlayerEffectAndSceneMechanic =
  | 'stun_player' | 'silence_player' | 'debuff_aura'
  | 'arena_hazard' | 'healing_zone' | 'split' | 'steal_buff';

const playerEffectAndSceneExecutors: Record<PlayerEffectAndSceneMechanic, MechanicExecutor> = {
  /** 眩晕玩家：效果由 applyMechanicEffect 施加 stun 效果到 playerEffects */
  stun_player: () => { /* 实际效果在 applyMechanicEffect stun_player 分支应用 */ },
  /** 沉默玩家：效果由 applyMechanicEffect 施加 silence 效果到 playerEffects */
  silence_player: () => { /* 实际效果在 applyMechanicEffect silence_player 分支应用 */ },
  /** 减益光环：效果由 applyMechanicEffect 施加减益效果到 playerEffects（参数直读 mechanic.params） */
  debuff_aura: () => { /* 实际效果在 applyMechanicEffect debuff_aura 分支应用 */ },
  /** 场地危险：效果由 applyMechanicEffect 对玩家造成环境伤害 */
  arena_hazard: () => { /* 实际效果在 applyMechanicEffect arena_hazard 分支应用 */ },
  /** 治疗区域：效果由 applyMechanicEffect 恢复 Boss 生命（参数直读 mechanic.params） */
  healing_zone: () => { /* 实际效果在 applyMechanicEffect healing_zone 分支应用 */ },
  /** 分裂：效果由 applyMechanicEffect 生成 Boss 复制体 */
  split: () => { /* 实际效果在 applyMechanicEffect split 分支应用 */ },
  /** 偷取增益：效果由 applyMechanicEffect 从玩家窃取增益并施加到 Boss */
  steal_buff: () => { /* 实际效果在 applyMechanicEffect steal_buff 分支应用 */ },
};

/**
 * 机制执行器完整注册表
 *
 * 由上述三组分类执行器合并而来，覆盖所有 BossMechanicType。
 * executeBossMechanic 通过此注册表查找并调用对应执行器。
 *
 * P15-023 说明——执行器实现现状（17 种机制，两种实现形态）：
 *   形态 A（写 runtime 标记，由 combat 层读取消费）：
 *     enrage / damage_shield / invulnerable / reflect_damage / counter_stance /
 *     summon_minions / aoe_attack / revive / summon_elite / charge_attack
 *   形态 B（执行器为空，效果与参数由 useBossMechanics.applyMechanicEffect 按
 *   mechanic.params 就地应用，不在 runtime 留痕）：
 *     stun_player / silence_player / debuff_aura / arena_hazard /
 *     healing_zone / split / steal_buff
 *   2026-11 补齐：summon_elite / charge_attack / split / arena_hazard / steal_buff
 *   五种机制的 combat 层消费方（useBossMechanics.applyMechanicEffect 与
 *   useEnemyAction.enemyAction），全部 17 种机制均已实际生效。
 *
 * P21-045 约束：形态 B 的机制**不得**再往 runtime 写字段留痕。runtime 字段无清除时机
 *（机制结束后仍驻留），一旦有实现按它做驱散 / 阶段清理 / 状态面板就会拿到过期值；
 * 唯一口径是当轮触发的 `mechanic.params` 本体（P21-046 已把参数来源收口到机制本体）。
 */
const mechanicExecutors: Record<BossMechanicType, MechanicExecutor> = {
  ...statAndDefenseExecutors,
  ...summonAndAttackExecutors,
  ...playerEffectAndSceneExecutors
};

// ============================================================================
// 公开 API
// ============================================================================

/**
 * 已告警过的未知机制类型（P21-018）
 *
 * 未知类型多来自后台裸 JSON 配置，同一场战斗每回合都会重试一遍，逐次告警会刷屏，
 * 故按类型去重（模块级集合，与注册表同为进程级生命周期）。
 */
const warnedUnknownMechanicTypes = new Set<string>();

/**
 * 执行单个 Boss 机制
 *
 * 根据机制的 intervalTurns 判断是否到达触发间隔，满足条件时调用对应执行器。
 * 执行器修改 boss.runtime.xxx 后，调用 syncRuntimeToBase 同步到 boss.base 顶层，
 * 供仍通过 EnemyInstance 顶层字段访问的 combat 层读取。
 *
 * @param boss - 组合式 Boss 实例（base 与 enemy store 同引用，runtime 为运行时状态）
 * @param mechanic - 要执行的机制配置
 * @param turnCount - 当前回合数
 * @returns 是否实际触发了该机制（未到间隔或执行器不存在时返回 false）
 */
export function executeBossMechanic(boss: BossInstance, mechanic: BossMechanic, turnCount: number): boolean {
  // 未到触发间隔，跳过
  if (mechanic.lastTriggerTurn !== undefined && turnCount - mechanic.lastTriggerTurn < mechanic.intervalTurns) {
    return false;
  }
  const executor = mechanicExecutors[mechanic.type];
  if (!executor) {
    // P21-018：未知机制类型原先完全静默——`return false` 后调用方照播「触发了机制」，
    // 玩家看不到任何效果、开发者看不到任何报错。机制类型多来自后台的裸 JSON 文本框，
    // 拼错一个字母即可整场失效，故 DEV 下按类型去重告警一次。
    if (import.meta.env.DEV && !warnedUnknownMechanicTypes.has(String(mechanic.type))) {
      warnedUnknownMechanicTypes.add(String(mechanic.type));
      console.warn(
        `[Boss机制] 未注册的机制类型 "${String(mechanic.type)}"（Boss ${boss.base.id}），` +
        `合法取值见 BOSS_MECHANIC_TYPES；该机制整场不会生效`
      );
    }
    return false;
  }
  // 阶段二升级：params 类型为 Record<string, string | number>，
  // 此处安全窄化为 MechanicParams 联合类型（所有字段均为 optional，结构兼容）
  // P14-602 修复：params 来源于可编辑 DB 配置，数值字段运行时可能是字符串，
  // 强制将已知数值字段转为 number，防止字符串拼接/NaN
  const rawParams = mechanic.params as Record<string, unknown> | undefined;
  const params: MechanicParams | undefined = rawParams
    ? {
        attackMultiplier: toNum(rawParams.attackMultiplier),
        shieldAmount: toNum(rawParams.shieldAmount),
        reflectPercent: toNum(rawParams.reflectPercent),
        count: toNum(rawParams.count),
        debuffType: typeof rawParams.debuffType === 'string' ? rawParams.debuffType : rawParams.debuffType as string | undefined,
        healPerTurn: toNum(rawParams.healPerTurn),
      }
    : undefined;
  executor(boss, params);
  // 阶段三 3.5：执行器修改 boss.runtime.xxx，combat 层通过 bossInstances Map 直接读取 runtime
  //（不再需要 syncRuntimeToBase 同步到 base 顶层）
  mechanic.lastTriggerTurn = turnCount;
  return true;
}

/**
 * 遍历阶段内所有机制并执行就绪的
 *
 * 每个 Boss 回合由 combat 层调用一次，同时承担无敌标记的周期复位职责。
 *
 * @param boss - 组合式 Boss 实例
 * @param phase - 当前阶段配置
 * @param turnCount - 当前回合数
 * @returns 本轮触发的**机制配置对象**列表（供日志/特效/参数消费）
 */
export function processBossPhaseMechanics(boss: BossInstance, phase: BossPhase, turnCount: number): BossMechanic[] {
  // P15-004 修复：invulnerable 执行器只置位，全项目原本没有任何清除点，
  // 一旦触发 Boss 永久免伤且 Boss 战禁逃跑 → 战斗卡死。
  // 本函数是每个 Boss 回合的机制结算入口，在此复位上一轮的免疫标记，
  // 使无敌只覆盖"触发后到 Boss 下次行动前"，本轮再由 intervalTurns 决定是否重新置位
  if (boss.runtime.invulnerable) {
    boss.runtime.invulnerable = false;
  }
  // P21-046 修复：回传机制对象本体而不是退化成 `BossMechanicType[]`。
  // 消费方（useBossMechanics.applyMechanicEffect）原先用
  // `phase.mechanics.find(m => m.type === mechType)` 反查参数，同阶段出现两条同类型机制时
  // 永远命中第一条 —— 第二条的参数（召唤数量、光环类型…）永久失效且无任何提示。
  // 回传本体后反查环节整体消失，同类型多条各自带自己的参数生效。
  const triggered: BossMechanic[] = [];
  for (const mechanic of phase.mechanics) {
    if (executeBossMechanic(boss, mechanic, turnCount)) {
      triggered.push(mechanic);
    }
  }
  return triggered;
}

/**
 * 应用阶段属性乘数到 Boss 实例
 *
 * 阶段切换时调用，将 statMultipliers 中的倍率应用到 Boss 的战斗属性上。
 * 写入的是 boss.base 上的可选字段（如 physicalAttack），而非 Stats（六维属性），
 * 因此无需 as any 转换。
 *
 * P20-015① 修复：**每次阶段切换都按 `originalBaseStats` 快照重算四项基础属性**，
 * 原实现在 `!phase.statMultipliers` 时直接 `return`，而所有 Boss 的基础阶段
 * （`hpThreshold: 0`）都不配 statMultipliers —— 于是"切回基础阶段"这条路径根本没进函数，
 * 上一阶段的倍率（如巨魔战王 0.4 阶段的 `physicalAttack × 1.3`）永久留在 `boss.base` 上，
 * 阶段机制从"递进难度"退化成"一次性永久增益"，玩家还能用治疗把血线抬过阈值来反复
 * 消耗阶段倍率。现改为：本阶段配了乘数就按乘数算，没配就还原为快照原值。
 *
 * @param boss - 组合式 Boss 实例（boss.base 战斗属性被原地修改）
 * @param phase - 目标阶段配置
 */
export function applyPhaseStats(boss: BossInstance, phase: BossPhase): void {
  const m = phase.statMultipliers;

  // P7-021 修复：首次调用时保存原始 base 属性快照，后续基于快照重算，防止阶段切换累积连乘
  if (!boss.runtime.originalBaseStats) {
    boss.runtime.originalBaseStats = {
      physicalAttack: boss.base.physicalAttack,
      magicAttack: boss.base.magicAttack,
      physicalDefense: boss.base.physicalDefense,
      magicDefense: boss.base.magicDefense,
    };
  }
  const orig = boss.runtime.originalBaseStats;

  // P6-006 修复：用 !== undefined 判断，允许配置乘数 0（用于清零属性）
  // P20-015①：乘数缺省时回落快照原值（而非"跳过不改"），否则回退到基础阶段清不掉上一阶段倍率
  if (m?.physicalAttack !== undefined) boss.base.physicalAttack = Math.round((orig.physicalAttack ?? 10) * m.physicalAttack);
  else boss.base.physicalAttack = orig.physicalAttack ?? 10;
  if (m?.magicAttack !== undefined) boss.base.magicAttack = Math.round((orig.magicAttack ?? 10) * m.magicAttack);
  else boss.base.magicAttack = orig.magicAttack ?? 10;
  if (m?.physicalDefense !== undefined) boss.base.physicalDefense = Math.round((orig.physicalDefense ?? 5) * m.physicalDefense);
  else boss.base.physicalDefense = orig.physicalDefense ?? 5;
  if (m?.magicDefense !== undefined) boss.base.magicDefense = Math.round((orig.magicDefense ?? 5) * m.magicDefense);
  else boss.base.magicDefense = orig.magicDefense ?? 5;

  // P12-008 修复：阶段切换后重新应用狂暴倍率，防止 applyPhaseStats 从快照重算时清除 enrage 效果
  // P15-006 修复：与 enrage 执行器保持一致，两攻同步补回倍率（法系 Boss 的狂暴只挂魔攻）
  if (boss.runtime.enraged) {
    // P13-008 修复：必须用 enrage 执行器本次实际生效的倍率（已记入 runtime），
    // 原硬编码 1.5 会使配置了非默认 attackMultiplier 的 Boss 在阶段切换后
    // 狂暴倍率被静默改写（如配 2.0 的 Boss 切阶段后变 1.5）
    const enrageMultiplier = boss.runtime.enrageMultiplier ?? BOSS_ENRAGE_ATTACK_MULTIPLIER_DEFAULT;
    boss.base.physicalAttack = Math.round((boss.base.physicalAttack ?? 10) * enrageMultiplier);
    boss.base.magicAttack = Math.round((boss.base.magicAttack ?? 10) * enrageMultiplier);
  }
}
