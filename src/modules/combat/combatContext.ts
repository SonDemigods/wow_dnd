/**
 * @fileoverview 战斗上下文接口与工厂（S2 解耦核心 / A2 读写分离）
 *
 * 将 combat 模块对 character / skill / quest / log / enemy / inventory 六个外部
 * Store 的依赖收口为单一接口。combat 内部所有 composable 仅依赖此接口，不再直接
 * import 具体 Store，实现模块间静态解耦与可独立测试。
 *
 * ## A2 读写分离
 *
 * `ICombatContext` 进一步拆分为 `ICombatQuery`（只读）与 `ICombatCommand`（写入）：
 * - `ICombatQuery`：属性读取 + 纯查询方法，供只读消费者使用（如未来战斗回放）
 * - `ICombatCommand`：状态变更方法，供写入消费者使用
 * - `ICombatContext = ICombatQuery & ICombatCommand`：完整上下文，向后兼容
 *
 * composable 可按需声明读/写意图：
 * - 只读 composable 接收 `ICombatQuery`（编译期保证无副作用）
 * - 需要写入的 composable 接收 `ICombatContext` 或 `ICombatCommand`
 *
 * 设计原则：
 * 1. 接口最小化：仅暴露 combat 模块实际使用的方法（已逐文件核对调用点）
 * 2. 保持响应式：Store 计算属性通过 getter 代理，避免值拷贝丢失响应式追踪
 * 3. 集中引用：createCombatContext 是 combat 模块内唯一引用外部 Store 的位置
 *
 * @module combat/combatContext
 */
import { useCharacterStore, type Stats, type Attributes } from '@/modules/character';
import { useSkillStore, type Skill, type SkillUseResult } from '@/modules/skill';
import { useTalentStore } from '@/modules/character/talents';
import { useEnemyStore, type EnemyInstance } from '@/modules/enemy';
import type { AiStrategyType } from '@/modules/enemy/types';
import { useQuestStore } from '@/modules/quest';
import { useLogStore, type LogEntry } from '@/modules/log';
import { useInventoryStore, type Item } from '@/modules/inventory';
import { useFormStore } from '@/modules/combat/forms';
// P20-002：形态接线（切换/冷却/技能池门禁）需要的形态类型
import type { DruidFormType } from '@/modules/combat/forms';
import type { DruidForm } from '@/modules/combat/forms';
// P14-307：套装触发效果接入（读取 activeSetBonuses，SetProgress[]）
import { useEquipmentStore } from '@/modules/equipment';
import type { SetProgress } from '@/modules/equipment/setService';
import type { DamageType } from '@/modules/combat/effects/types';
import type { StatModifierEntry } from '@/modules/combat/effects/pipeline';
import { TALENT_DAMAGE_MULTIPLIER_MAX } from '@/config/combat';
import type { ProcEffect } from '@/modules/character/talents/types';

/**
 * 战斗只读查询接口（A2 拆分）
 *
 * 聚合 combat 模块对外部 Store 的只读访问：属性读取 + 纯查询方法。
 * 只读 composable（如未来战斗回放）可仅依赖此接口，编译期保证无副作用。
 *
 * ARCH-6 审计结果（2026-07-30）：
 * - useCombatLog 已收窄为 ICombatQuery（仅读取 character 属性构建 EffectContext）
 * - 其他 composable（useCombatState/usePassiveSkills/useInitiative/useEnemyAction/
 *   usePlayerAction/usePlayerSkill/usePlayerItem/useLootHandler）均同时需要读+写，
 *   保持 ICombatContext；store.ts 作为聚合入口亦保持 ICombatContext
 * - 拆分接口供未来新 composable 或战斗回放系统使用，符合硬约束
 */
export interface ICombatQuery {
  /** 角色域（只读）：来自 useCharacterStore 的属性读取 */
  character: {
    readonly name: string;
    readonly classId: string;
    readonly level: number;
    readonly hp: number;
    readonly maxHp: number;
    readonly mana: number;
    readonly maxMana: number;
    readonly attributes: Attributes;
    readonly effectiveStats: Stats;
    /**
     * P15-114 新增：当前角色 ID（战斗日志归属用）。
     * 可选属性，既有 mock 上下文无需同步补齐。
     */
    readonly characterId?: string | null;
    /**
     * P17-025：职业普攻伤害类型（来自职业配置 attackType 明示）。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? 'physical' 兜底）。
     */
    readonly attackType?: DamageType;
  };

  /** 技能域（只读）：来自 useSkillStore 的查询方法 */
  skill: {
    getSkill(skillId: string): Skill | null;
  };

  /** 敌人域（只读）：来自 useEnemyStore 的查询方法 */
  enemy: {
    getEnemyById(id: string): EnemyInstance | null;
    getAvailableSkills(id: string): { id: string; name: string; isHeal?: boolean; isBuff?: boolean }[];
    calculateDamage(enemy: EnemyInstance): number;
  };

  /** 背包域（只读）：来自 useInventoryStore 的查询方法 */
  inventory: {
    getItemInfo(itemId: string): Item | null;
  };

  /** 天赋域（只读）：来自 useTalentStore 的效果聚合 */
  talent: {
    /** 全类型伤害倍率（damage_multiplier 未限定 damageType 的全类型池） */
    readonly damageMultiplier: number;
    /**
     * T1-1：物理伤害分型池（damage_multiplier 限定 damageType: 'physical'）。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? 0 兜底）。
     */
    readonly physicalDamageMultiplier?: number;
    /**
     * T1-1：魔法伤害分型池（damage_multiplier 限定 damageType: 'magical'）。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? 0 兜底）。
     */
    readonly magicalDamageMultiplier?: number;
    /**
     * P1-1：宠物分支伤害倍率（hunter_beast/warlock_demon 分支的 damage_multiplier 之和）。
     * 可选属性，既有 mock 上下文无需同步补齐（宠物侧按 ?? 0 兜底）。
     */
    readonly petDamageMultiplier?: number;
    readonly damageReduction: number;
    /**
     * T1-2：天赋战斗属性修正（stat_modifier 聚合，与被动 getStatModifiers 同构）。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? [] 兜底）。
     */
    readonly statModifiers?: ReadonlyArray<{ stat: string; value: number }>;
    /**
     * T1-3：技能冷却缩减（cooldown_reduction 聚合，0~1 小数）。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? 0 兜底）。
     */
    readonly cooldownReduction?: number;
    /**
     * T1-3：资源消耗减免（resource_cost_reduction 聚合，0~1 小数）。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? 0 兜底）。
     */
    readonly resourceCostReduction?: number;
    /**
     * T1-3：天赋触发效果列表（proc），命中/暴击/受击时按概率施加。
     * 可选属性，既有 mock 上下文无需同步补齐（消费侧按 ?? [] 兜底）。
     */
    readonly procs?: ReadonlyArray<ProcEffect>;
    readonly resourceBonuses: Record<string, number>;
    readonly skillEnhancements: Array<{ skillId: string; value: number }>;
    /** P3-172：已解锁宠物列表（替代 store.ts 直接 import useTalentStore） */
    readonly unlockedPets: string[];
  };

  /**
   * 形态域：来自 useFormStore 的倍率（P12-006 修复）与形态生命周期/查询入口（P20-002 接线）
   *
   * 新增成员一律声明为**可选**（与 T1-3 的 `cooldownReduction?` 同一手法）：
   * 既有测试与 mock 上下文只需提供三个倍率，消费侧统一用 `?.` 兜底，
   * 避免接线动作废全部战斗测试的 mock。
   */
  form: {
    readonly damageMultiplier: number;
    readonly defenseMultiplier: number;
    readonly speedMultiplier: number;
    /** 当前形态（非德鲁伊恒为 humanoid） */
    readonly currentForm?: DruidFormType;
    /** 可切换形态列表（不含当前形态） */
    readonly switchableForms?: DruidForm[];
    /** 形态切换冷却剩余回合数 */
    readonly cooldownRemaining?: number;
    /** 进入战斗时初始化形态系统（默认复位为 humanoid，冷却清零） */
    initialize?(): void;
    /** 退出战斗时复位形态系统并回退形态属性加成 */
    reset?(): Promise<void>;
    /** 玩家回合推进形态切换冷却 */
    tickCooldown?(): void;
    /** 切换到目标形态（成功时回传形态名称，供战斗日志/提示消费） */
    switchTo?(targetForm: DruidFormType): Promise<{ success: boolean; reason?: string; formName?: string }>;
    /** 查询是否可切换到目标形态（含冷却/解锁门禁） */
    canSwitch?(targetForm: DruidFormType): boolean;
    /** 查询技能是否在当前形态的技能池内 */
    isSkillAvailable?(skillId: string): boolean;
  };

  /** 装备域（只读）：P14-307 套装触发效果接入，激活套装进度列表 */
  equipment: {
    /** 当前激活的套装进度（含 activeTiers 触发效果） */
    readonly activeSetBonuses: SetProgress[];
    /** C3：已穿戴装备的附魔战斗词条（第四来源） */
    readonly enchantModifiers: StatModifierEntry[];
  };
}

/**
 * 战斗写入命令接口（A2 拆分）
 *
 * 聚合 combat 模块对外部 Store 的状态变更操作。
 * 需要修改外部状态的 composable 依赖此接口。
 *
 * ARCH-6 审计决策（2026-07-31）：
 * - 当前状态：预留接口，源代码中无实际使用方
 * - 审计结论：8 个需写入的 composable 均同时需要读取（如读 character.name 后写 character.takeDamage），
 *   不存在"纯写入"场景，故所有写入 composable 仍使用 ICombatContext
 * - 保留原因：符合项目硬约束"combat context 必须分为只读 ICombatQuery 和只写 ICombatCommand 接口"，
 *   供未来战斗回放系统、批量命令执行器或纯写入场景使用
 * - 使用方：useCombatLog 已收窄为 ICombatQuery（只读）；ICombatCommand 待未来新 composable 启用
 */
export interface ICombatCommand {
  /** 角色域（写入）：来自 useCharacterStore 的状态变更方法 */
  character: {
    takeDamage(amount: number): Promise<void>;
    /** P21-028：回传"是否已确认落库"（战斗胜利结算目前未消费，见 store.ts 的胜利发奖段） */
    gainExp(amount: number): Promise<boolean>;
    gainGold(amount: number): Promise<boolean>;
    handleDeath(): Promise<void>;
    receiveHeal(amount: number): Promise<void>;
    changeMp(amount: number): Promise<void>;
  };

  /** 技能域（写入）：来自 useSkillStore 的状态变更方法 */
  skill: {
    castSkill(skillId: string, skipAdventureLog?: boolean, consumedAmount?: number): Promise<SkillUseResult>;
    tickCooldowns(): void;
    resetCooldowns(): void;
  };

  /** 敌人域（写入）：来自 useEnemyStore 的状态变更方法 */
  enemy: {
    deleteEnemy(id: string): void;
    takeDamage(id: string, damage: number): boolean;
    /** P3-184：敌人恢复生命值（替代 takeDamage(负值)） */
    receiveHeal(id: string, amount: number): void;
    createEnemy(dataId: string, level: number): Promise<EnemyInstance | null>;
    useSkill(id: string, skillId: string): {
      success: boolean;
      damage: number;
      isHeal: boolean;
      isBuff?: boolean;
      buffs?: Array<{ type: string; value: number; turns: number }>;
    };
    tickCooldowns(enemyId?: string): void;
    /** P3-175：设置敌人 AI 策略（替代直接修改 e.aiStrategy） */
    setAiStrategy(enemyId: string, strategy: AiStrategyType): void;
  };

  /** 任务域（写入）：来自 useQuestStore */
  quest: {
    onEnemyKilled(enemyId: string): Promise<void>;
  };

  /** 日志域（写入）：来自 useLogStore（冒险日志，区别于 useCombatLog 的战斗日志） */
  log: {
    addLogEntry(entry: LogEntry): Promise<void>;
  };

  /** 背包域（写入）：来自 useInventoryStore 的状态变更方法 */
  inventory: {
    /**
     * 使用物品（按 itemId）。
     * P16-004：战斗侧由本上下文结算伤害型效果，故固定以 `settleDamage: true` 调用背包侧。
     * P20-017：`extraHealBonus` 下发战斗侧的套装治疗加成（百分点），
     * 使背包侧入血量与战斗侧事件飘字/返回值同口径。
     */
    useItem(itemId: string, extraHealBonus?: number): Promise<boolean>;
    /** P10-029 修复：按索引使用指定物品组（P20-017：同样携带套装治疗加成） */
    useItemByIndex(index: number, extraHealBonus?: number): Promise<boolean>;
    addItem(itemId: string, quantity: number): number;
  };
}

/**
 * 战斗上下文接口（完整 = 只读 + 写入）
 *
 * `ICombatQuery & ICombatCommand` 的交集类型，向后兼容所有现有 composable。
 * combat 内部 composable 通过此接口访问外部数据，不直接 import Store。
 *
 * ARCH-6 审计结论（2026-07-31）：
 * - 当前所有需写入的 composable（8 个）与 store.ts 聚合入口均使用 ICombatContext
 * - 仅 useCombatLog 收窄为 ICombatQuery（纯读取场景）
 * - 新代码建议按需使用 `ICombatQuery`（只读）或 `ICombatCommand`（写入）以显式声明意图
 */
export type ICombatContext = ICombatQuery & ICombatCommand;

/**
 * 创建战斗上下文（完整：只读 + 写入）
 *
 * 在 combat Store 初始化时调用，将六个外部 Store 聚合为 ICombatContext。
 * combat 内部所有 composable 通过此上下文访问外部数据，不再直接 import Store。
 *
 * 注意：Store 计算属性（如 name/hp/attributes）通过 getter 代理，
 * 确保 composable 中使用 computed(() => ctx.character.hp) 时响应式追踪不丢失。
 */
export function createCombatContext(): ICombatContext {
  const characterStore = useCharacterStore();
  const skillStore = useSkillStore();
  const enemyStore = useEnemyStore();
  const questStore = useQuestStore();
  const logStore = useLogStore();
  const inventoryStore = useInventoryStore();
  // P8-006 修复：一次性获取 talentStore，所有 getter 和 takeDamage 内复用，避免重复调用 useTalentStore()
  const talentStore = useTalentStore();
  // P12-006 修复：获取 formStore 读取形态倍率
  const formStore = useFormStore();
  // P14-307：惰性获取 equipmentStore——首次访问 activeSetBonuses 时才创建，
  // 避免测试环境（未注册装备 store 的 mock 场景）在 createCombatContext 时即崩溃
  let equipmentStoreRef: ReturnType<typeof useEquipmentStore> | null = null;

  return {
    character: {
      get name() { return characterStore.name; },
      get classId() { return characterStore.classId; },
      get level() { return characterStore.level; },
      get hp() { return characterStore.hp; },
      get maxHp() { return characterStore.maxHp; },
      get mana() { return characterStore.mana; },
      get maxMana() { return characterStore.maxMana; },
      get attributes() { return characterStore.attributes; },
      get effectiveStats() { return characterStore.effectiveStats; },
      // P15-114 新增：暴露当前角色 ID，供 useCombatLog 标记日志归属（删除角色时按此清理）
      get characterId() { return characterStore.currentCharacterId; },
      // P17-025：职业普攻伤害类型（法系走魔法攻击 vs 魔法防御），未配置默认物理
      get attackType() { return characterStore.classAttackType; },
      takeDamage: (amount) => {
        // P4-016 文档说明：三层减伤设计（非双重计算）
        // 层级1 — 管线 defenderMod：处理 EffectContainer 中的 buff/debuff（如 defense_up/vulnerable）
        // 层级2 — 被动 getDamageReduction()：处理角色被动技能减伤（如战士钢铁意志），在 useEnemyAction.applyEnemyDamageToPlayer 中应用
        // 层级3 — 天赋 damageReduction（此处）：处理天赋树 damage_reduction 效果
        // 三层各自独立，来源不同，不会叠加计算同一来源的减伤
        const reduction = talentStore.effectSummary.damageReduction;
        const finalAmount = reduction > 0
          ? Math.max(0, Math.floor(amount * (1 - Math.min(0.95, reduction))))
          : amount;
        return characterStore.takeDamage(finalAmount);
      },
      gainExp: (amount) => characterStore.gainExp(amount),
      gainGold: (amount) => characterStore.gainGold(amount),
      handleDeath: () => characterStore.handleDeath(),
      // P21-040：character store 的 receiveHeal 改为回传「实际治疗增量」，
      // 本接口的签名仍是 Promise<void>（战斗侧无消费方），在此收口丢弃返回值
      receiveHeal: async (amount) => { await characterStore.receiveHeal(amount); },
      changeMp: (amount) => characterStore.changeMp(amount),
    },
    skill: {
      castSkill: (skillId, skipAdventureLog, consumedAmount) => skillStore.castSkill(skillId, skipAdventureLog, consumedAmount),
      getSkill: (skillId) => skillStore.getSkill(skillId),
      tickCooldowns: () => skillStore.tickCooldowns(),
      resetCooldowns: () => skillStore.resetCooldowns(),
    },
    enemy: {
      getEnemyById: (id) => enemyStore.getEnemyById(id),
      deleteEnemy: (id) => enemyStore.deleteEnemy(id),
      takeDamage: (id, damage) => enemyStore.takeDamage(id, damage),
      receiveHeal: (id, amount) => enemyStore.receiveHeal(id, amount),
      createEnemy: (dataId, level) => enemyStore.createEnemy(dataId, level),
      getAvailableSkills: (id) => enemyStore.getAvailableSkills(id),
      useSkill: (id, skillId) => enemyStore.useSkill(id, skillId),
      calculateDamage: (enemy) => enemyStore.calculateDamage(enemy),
      tickCooldowns: (enemyId) => enemyStore.tickCooldowns(enemyId),
      setAiStrategy: (enemyId, strategy) => enemyStore.setAiStrategy(enemyId, strategy),
    },
    quest: {
      onEnemyKilled: (enemyId) => questStore.onEnemyKilled(enemyId),
    },
    log: {
      addLogEntry: (entry) => logStore.addLogEntry(entry),
    },
    inventory: {
      // P16-004 修复：战斗侧会自行结算 physical_damage / magic_damage（usePlayerItem），
      // 必须显式声明 settleDamage，背包侧才允许消耗伤害型物品；
      // 背包 UI 等非战斗入口不带该声明，攻击卷轴不再被白耗。
      // P20-017 修复：转发战斗侧套装治疗加成（百分点），否则背包侧入血量不含 `heal_bonus_*`，
      // 与战斗侧事件飘字形成两套口径且套装治疗加成对药水永久失效。
      useItem: (itemId, extraHealBonus) =>
        inventoryStore.useItem(itemId, { settleDamage: true, extraHealBonus }),
      useItemByIndex: (index, extraHealBonus) =>
        inventoryStore.useItemByIndex(index, { settleDamage: true, extraHealBonus }),
      getItemInfo: (itemId) => inventoryStore.getItemInfo(itemId),
      addItem: (itemId, quantity) => inventoryStore.addItem(itemId, quantity),
    },
    talent: {
      // P8-006 修复：所有 getter 复用顶部已创建的 talentStore，避免重复调用 useTalentStore()
      get damageMultiplier() { return talentStore.effectSummary.damageMultiplier; },
      // T1-1：伤害倍率分型池（physical/magical）
      get physicalDamageMultiplier() { return talentStore.effectSummary.physicalDamageMultiplier; },
      get magicalDamageMultiplier() { return talentStore.effectSummary.magicalDamageMultiplier; },
      // P1-1：宠物分支伤害倍率（hunter_beast/warlock_demon）
      get petDamageMultiplier() { return talentStore.effectSummary.petDamageMultiplier; },
      get damageReduction() { return talentStore.effectSummary.damageReduction; },
      // T1-2：天赋战斗属性修正（并入伤害管线/暴击判定的 statModifiers 通道）
      get statModifiers() { return talentStore.effectSummary.statModifiers; },
      // T1-3：冷却缩减与资源消耗减免
      get cooldownReduction() { return talentStore.effectSummary.cooldownReduction; },
      get resourceCostReduction() { return talentStore.effectSummary.resourceCostReduction; },
      // T1-3：天赋触发效果（proc）
      get procs() { return talentStore.effectSummary.procs; },
      get resourceBonuses() { return talentStore.effectSummary.resourceBonuses; },
      get skillEnhancements() { return talentStore.effectSummary.skillEnhancements; },
      get unlockedPets() { return talentStore.effectSummary.unlockedPets; },
    },
    form: {
      get damageMultiplier() { return formStore.damageMultiplier; },
      get defenseMultiplier() { return formStore.defenseMultiplier; },
      get speedMultiplier() { return formStore.speedMultiplier; },
      // P20-002 修复：形态系统首次接入战斗生命周期，暴露初始化/冷却/复位/切换/查询入口
      get currentForm() { return formStore.currentForm; },
      get switchableForms() { return formStore.switchableForms; },
      get cooldownRemaining() { return formStore.formState.cooldownRemaining; },
      initialize: () => formStore.initialize(),
      reset: () => formStore.reset(),
      tickCooldown: () => formStore.tickCooldownEnd(),
      switchTo: (targetForm) => formStore.switchTo(targetForm),
      canSwitch: (targetForm) => formStore.canSwitch(targetForm),
      isSkillAvailable: (skillId) => formStore.isSkillAvailable(skillId),
    },
    equipment: {
      // P14-307：暴露激活套装进度（SetProgress[] 含 activeTiers）。
      // 防御式降级：store 未就绪/套装定义未加载时返回空数组，战斗主流程不受影响
      get activeSetBonuses() {
        try {
          equipmentStoreRef ??= useEquipmentStore();
          return equipmentStoreRef.activeSetBonuses;
        } catch (err) {
          console.warn('[CombatContext] equipment store 不可用，套装触发效果降级为空:', err);
          return [];
        }
      },
      // C3：附魔词条第四来源。store/附魔未就绪时降级为空，不影响战斗主流程
      get enchantModifiers() {
        try {
          equipmentStoreRef ??= useEquipmentStore();
          return equipmentStoreRef.equippedEnchantModifiers;
        } catch (err) {
          console.warn('[CombatContext] equipment store 不可用，附魔词条降级为空:', err);
          return [];
        }
      },
    },
  };
}

/**
 * 形态技能池门禁（P20-002）
 *
 * 德鲁伊只能施放当前形态 `availableSkills` 内的技能；**其他职业不受形态限制**——
 * 非德鲁伊形态恒为 humanoid，而 humanoid 技能池只含德鲁伊技能，若不按职业收口
 * 会把全职业的技能全部过滤掉（这正是接线最容易踩的坑）。
 * 施放链（usePlayerSkill）、`combatStore.isSkillAllowedInForm`（技能面板）共用本函数，
 * 保证「看得见」与「打得出去」口径一致。
 *
 * @param ctx - 战斗上下文
 * @param skillId - 技能 ID
 * @returns 当前形态下是否可施放该技能
 */
export function isSkillAllowedByForm(ctx: ICombatContext, skillId: string): boolean {
  if (ctx.character.classId !== 'druid') return true;
  return ctx.form.isSkillAvailable?.(skillId) ?? true;
}

/**
 * 计算天赋对指定伤害类型的总伤害倍率（T1-1）
 *
 * 语义：全类型池（damageMultiplier）+ 该伤害类型分型池。
 * mock 上下文未提供分型池时按 0 兜底，行为与细分前一致。
 *
 * P17-008：合计值钳制在 TALENT_DAMAGE_MULTIPLIER_MAX 内，防止加性叠加导致伤害乘区膨胀。
 *
 * @param talent - 天赋域（ICombatQuery['talent'] 或等价 mock）
 * @param damageType - 伤害类型
 * @returns 总伤害倍率加成（如 0.12 = +12%）
 */
export function talentDamageMultiplier(
  talent: Pick<ICombatQuery['talent'], 'damageMultiplier' | 'physicalDamageMultiplier' | 'magicalDamageMultiplier'>,
  damageType: DamageType
): number {
  const typed = damageType === 'physical'
    ? (talent.physicalDamageMultiplier ?? 0)
    : (talent.magicalDamageMultiplier ?? 0);
  return Math.min(talent.damageMultiplier + typed, TALENT_DAMAGE_MULTIPLIER_MAX);
}
