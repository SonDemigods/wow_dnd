/**
 * 敌人模块状态管理（Store 核心架构）
 *
 * Store 是敌人数据的唯一持有者，Action 负责编排：
 *   调纯函数 → 更新 Store 状态 →（敌人仅内存，不调 DB）
 *
 * 阶段四升级：切断 enemy → boss 反向依赖
 *   原 createEnemy 直接导入 bossDbService/createBossInstance 实现 Boss 回退，
 *   现改为通过 setBossCreateFn 注入回调，enemy 模块不再静态依赖 boss 模块。
 *   boss 模块在初始化时（GameBootstrap）调用 setBossCreateFn 注入创建函数。
 *   此模式与 inventory 模块的 setInventoryCallbacks 一致。
 */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { EnemyInstance, AiStrategyType } from './types';
import type { Skill } from '@/modules/skill';
import { createEnemyInstance, calculateEnemyDamage } from './service';
import { enemyDbService } from './db';
import { useSkillStore } from '@/modules/skill';
import { errorHandler } from '@/services';
import { ENEMY_HEAL_HP_RATIO, ENEMY_SKILL_COEFFICIENT_DEFAULT } from '@/config/combat';

// ============================================================================
// Boss 创建回调注入（阶段四：切断 enemy → boss 反向依赖）
// ============================================================================

/**
 * Boss 创建函数类型
 *
 * 由 boss 模块在初始化时注入，enemy store 通过此回调实现 Boss 回退创建，
 * 避免静态依赖 boss 模块。
 */
type BossCreateFn = (dataId: string, level: number) => Promise<EnemyInstance | null>;

/** Boss 创建函数（由 boss 模块注入，未注入时 createEnemy 跳过 Boss 回退） */
let bossCreateFn: BossCreateFn | null = null;

/**
 * 注入 Boss 创建函数（由 boss 模块初始化时调用）
 * @param fn - Boss 创建函数，接收 (dataId, level)，返回 EnemyInstance 或 null
 */
export function setBossCreateFn(fn: BossCreateFn | null): void {
  bossCreateFn = fn;
}

/**
 * 敌人状态存储
 */
export const useEnemyStore = defineStore('enemies', () => {
  // ==================== 状态 ====================
  /** 当前活跃敌人 ID 列表 */
  const activeEnemyIds = ref<string[]>([]);

  /** 敌人实例缓存（key 为敌人 ID） */
  const enemiesCache = ref<Record<string, EnemyInstance>>({});

  /** 敌人技能冷却追踪（enemyId → { skillId: 剩余冷却回合数 }） */
  const skillCooldowns = ref<Record<string, Record<string, number>>>({});

  // ==================== 计算属性 ====================
  /** 所有活跃敌人 */
  const enemies = computed(() => Object.values(enemiesCache.value));

  /** 活跃敌人数量 */
  const enemiesCount = computed(() => activeEnemyIds.value.length);

  // ==================== 动作 ====================

  /**
   * 创建敌人实例
   *
   * 查找顺序：优先从普通怪物表（enemyDbService）查找，未命中时通过注入的
   * bossCreateFn 回退到 Boss 表（阶段四：不再静态依赖 boss 模块）。
   * 命中后将实例存入缓存并加入活跃列表；均未命中或创建失败时返回 null。
   *
   * @param dataId - 敌人数据 ID
   * @param level - 敌人等级，默认 1
   * @returns 创建的敌人实例，失败时返回 null
   */
  async function createEnemy(dataId: string, level: number = 1): Promise<EnemyInstance | null> {
    try {
      // 优先从普通怪物表查找
      let template = await enemyDbService.getEnemyTemplate(dataId);
      if (template) {
        const enemy = createEnemyInstance(template, level);
        activeEnemyIds.value.push(enemy.id);
        // P9-035 修复：返回缓存引用而非原始对象，确保后续 takeDamage 等修改同步可见
        const cached = { ...enemy };
        enemiesCache.value[enemy.id] = cached;
        return cached;
      }

      // 回退到 Boss 表查找（通过注入的回调，避免静态依赖 boss 模块）
      if (bossCreateFn) {
        const boss = await bossCreateFn(dataId, level);
        if (boss) {
          activeEnemyIds.value.push(boss.id);
          // P9-035 修复：返回缓存引用
          const cachedBoss = { ...boss };
          enemiesCache.value[boss.id] = cachedBoss;
          return cachedBoss;
        }
      }

      // P10-016 修复：不再 throw，改为 console.warn + return null
      // throw 会被外层 catch 捕获并上报 errorHandler，污染错误监控
      console.warn(`Enemy data not found: ${dataId}`);
      return null;
    } catch (e) {
      errorHandler.report(e, '创建敌人失败');
      return null;
    }
  }

  /**
   * 对敌人造成伤害
   *
   * P15-700 修复：写操作就地修改缓存对象，不再用 `{ ...enemy }` 整体替换。
   * Boss 侧 wrapAsBossInstance 的 `base` 与 enemy store 缓存是同引用契约，
   * boss/engine 与 useBossMechanics 通过 base.* 写入阶段倍率、狂暴与恢复量；
   * 一旦替换缓存对象，这些写入会落到脱离缓存的孤儿对象上而静默失效。
   *
   * @param id - 敌人实例 ID
   * @param damage - 伤害值
   * @returns 本次伤害是否造成击杀（敌人由存活变为 hp <= 0）
   */
  function takeDamage(id: string, damage: number): boolean {
    const enemy = enemiesCache.value[id];
    if (!enemy) return false;

    // P20-001 修复：已死敌人（hp<=0）直接返回 false。原实现对尸体执行 Math.max(0, 0 - damage)
    // 后 `return enemy.hp <= 0` 仍为 true，使「已死」与「本次击杀」无法区分——上层把"打尸体"
    // 判为"再次击杀"，资源系统 onKill、被动/套装 on_kill 特效与击杀类奖励可被反复刷取。
    // 调用方（普攻/技能/AOE/物品/宠物/DOT/反伤/调试命令）均只把返回值用作"本次击杀"，
    // 无任何路径依赖"对已死敌人返回 true"，故收窄语义安全。
    if (enemy.hp <= 0) return false;

    enemy.hp = Math.max(0, enemy.hp - damage);
    return enemy.hp <= 0;
  }

  /**
   * 敌人恢复生命值（P3-184：替代 takeDamage(负值) 实现回血）
   *
   * 语义清晰，避免未来 takeDamage 增加"受伤时触发"逻辑时误触发。
   * @param id - 敌人实例 ID
   * @param amount - 恢复量
   */
  function receiveHeal(id: string, amount: number): void {
    const enemy = enemiesCache.value[id];
    if (!enemy) return;
    // P15-700 修复：就地修改保持缓存对象引用稳定（见 takeDamage 说明）
    enemy.hp = Math.min(enemy.maxHp, enemy.hp + amount);
  }

  /**
   * 根据 ID 获取敌人
   * @param id - 敌人实例 ID
   * @returns 敌人实例，不存在时返回 null
   */
  function getEnemyById(id: string): EnemyInstance | null {
    return enemiesCache.value[id] || null;
  }

  /**
   * 获取敌人可用技能列表（从 skillPool 读取技能ID，通过 skillsStore 获取真实技能数据）
   *
   * 过滤掉冷却中的技能，仅返回当前可施放的技能。
   *
   * @param id - 敌人实例 ID
   * @returns 可用技能列表：
   *   - `id`：技能 ID
   *   - `name`：技能名称
   *   - `isHeal`：是否为治疗技能
   *   - `isBuff`：是否为 buff/debuff 技能
   *
   * P15-710 口径说明：mana_restore 与 health_restore 一并归入 `isHeal`（两者同属"恢复类"，
   * AI 据此进入治疗决策），但 useSkill 侧不会给它算恢复量——敌人无资源体系，
   * 施放时按安全空操作返回失败并回退普攻（见 useSkill 的 P15-710 分支）。
   */
  function getAvailableSkills(id: string): { id: string; name: string; isHeal?: boolean; isBuff?: boolean }[] {
    const enemy = enemiesCache.value[id];
    if (!enemy || !enemy.skillPool || enemy.skillPool.length === 0) return [];

    const skillsStore = useSkillStore();
    return enemy.skillPool
      .filter(skillId => !skillCooldowns.value[id]?.[skillId])
      .map(skillId => skillsStore.getSkill(skillId))
      .filter((s): s is Skill => s !== null)
      .map(s => ({
        id: s.id,
        name: s.name,
        isHeal: s.type === 'health_restore' || s.type === 'mana_restore',
        isBuff: s.type === 'buff' || s.type === 'debuff'
      }));
  }

  /**
   * 记录技能冷却（统一冷却逻辑，避免分支遗漏）
   * @param id - 敌人实例 ID
   * @param skillId - 技能 ID
   * @param cooldown - 冷却回合数
   */
  function recordCooldown(id: string, skillId: string, cooldown?: number): void {
    if (cooldown && cooldown > 0) {
      if (!skillCooldowns.value[id]) skillCooldowns.value[id] = {};
      // P15-400 修复：与玩家侧（useSkillCasting）同一语义——cooldown=N 需完整封锁 N 个自身回合。
      // tickSingleEnemyCooldowns 在敌人自身回合开始（enemyAction 前）递减，施法当回合的回合结束
      // 也已递减一次，故写入 N+1 才能实际封锁 N 个完整自身回合。
      // P15-702 复核：与玩家侧 P15-400 采用同一 +1 补偿口径（等价于"决策前不 tick"），
      // 前提是每个自身回合恰好 tick 一次，见 useInitiative.singleEnemyTurn 的测试约束。
      skillCooldowns.value[id][skillId] = cooldown + 1;
    }
  }

  /**
   * 敌人使用技能（通过 skillsStore 获取真实技能数据，基于敌人属性计算伤害/生命恢复量）
   *
   * 根据技能类型分三条分支处理：
   * - buff/debuff：记录冷却，返回 buff 数据供调用方处理；buffs 为空视为施法失败（不扣冷却）
   * - 治疗：记录冷却，恢复敌人 HP，damage 为负值表示恢复量
   * - 攻击：记录冷却，返回伤害值，由 combat 模块进一步计算防御减免
   *
   * mana_restore 类技能对敌人无意义（无资源体系），按安全空操作处理并上报，返回失败。
   *
   * @param id - 敌人实例 ID
   * @param skillId - 技能 ID
   * @returns 技能使用结果：
   *   - `success`：是否成功施放
   *   - `damage`：伤害值（正值）或恢复量（负值）
   *   - `isHeal`：是否为治疗技能
   *   - `isBuff`：是否为 buff/debuff 技能
   *   - `buffs`：buff 数据列表（仅 buff 分支返回）
   */
  function useSkill(id: string, skillId: string): { success: boolean; damage: number; isHeal: boolean; isBuff?: boolean; buffs?: Array<{ type: string; value: number; turns: number }> } {
    const enemy = enemiesCache.value[id];
    if (!enemy) {
      return { success: false, damage: 0, isHeal: false };
    }

    // 通过 skillsStore 获取真实技能数据
    const skillsStore = useSkillStore();
    const skill = skillsStore.getSkill(skillId);
    if (!skill) {
      return { success: false, damage: 0, isHeal: false };
    }

    // P8-402 修复：mana_restore 不应治疗敌人 HP（敌人无 MP 概念），仅 health_restore 走治疗分支
    const isHeal = skill.type === 'health_restore';
    const isBuff = skill.type === 'buff' || skill.type === 'debuff';

    // P15-710 修复：mana_restore 在 getAvailableSkills 中按"恢复类"归入 isHeal（口径未变），
    // 但敌人没有 MP/资源体系，恢复目标不存在。原实现让它落到攻击分支算出正数 damage，
    // 调用方 handleEnemyHeal 用 Math.max(0, -damage) 归零 → 冷却白扣、整回合空转。
    // 现按"安全空操作 + 上报"收口：不扣冷却、返回 success:false，
    // 调用方（useEnemyAction 的 skill/heal 分支）按施法失败回退普攻，回合不空转。
    if (skill.type === 'mana_restore') {
      errorHandler.report(
        new Error(`敌人技能 ${skillId} 为 mana_restore，敌人无资源体系可恢复，已按空操作处理`),
      );
      return { success: false, damage: 0, isHeal: false };
    }

    // buff/debuff 技能：不造成伤害，将 buff 数据传回调用方处理
    if (isBuff) {
      // P15-716 修复：buffs 为空（未配置/配置丢失）时技能无任何可施加效果，
      // 原实现仍返回 success:true + buffs:[]，调用方判 `result.buffs` truthy（空数组亦 truthy）
      // → 扣冷却并记"获得增益"日志，实际零效果入容器。
      // 现返回施法失败且不记录冷却，调用方按失败回退普攻。
      if (!skill.buffs || skill.buffs.length === 0) {
        return { success: false, damage: 0, isHeal: false };
      }
      // 记录技能冷却
      recordCooldown(id, skillId, skill.cooldown);
      return {
        success: true, damage: 0, isHeal: false, isBuff: true,
        buffs: skill.buffs.map(b => ({ type: b.type, value: b.value, turns: b.turns }))
      };
    }

    // 根据技能伤害类型选择对应的攻击属性
    const attackStat = (skill.type === 'magic_damage'
      ? enemy.magicAttack
      : enemy.physicalAttack) ?? 10;
    // P21-016：缺省不再是 1.0。1.0 高于 P20-034 的标定带上限（0.55）近一倍，
    // 「忘配 coefficient」会静默变成一倍伤害加成（death_grip 即是），且旧存档里
    // 已存在漏配行（技能表整行 seed、补种跳过已存在行），故缺省走标定带中位值。
    const coefficient = skill.effect.coefficient ?? ENEMY_SKILL_COEFFICIENT_DEFAULT;
    // P14-608 修复：effect.value 缺少 ?? 0 兜底，DB 数据损坏时 NaN 伤害进入 takeDamage
    const baseDamage = Math.round(attackStat * coefficient + (skill.effect.value ?? 0));

    if (isHeal) {
      // 生命恢复技能：恢复敌人生命值
      // P9-088 修复：治疗量不再基于物理攻击力（低攻击力的敌人治疗量近乎为 0），
      // 改为与生命池相关的口径。
      // P20-033① 修复：**治疗量以技能配置的 `effect.value` 为权威**，未配置（缺省或 0）
      // 时才回落到 `maxHp × ENEMY_HEAL_HP_RATIO`。原实现完全忽略 `effect.value`，
      // 于是 `soul_drain`（灵魂汲取，配置 `value: 25`）实际回的是"最大生命 15%"——
      // 配置读起来是一回事、跑起来是另一回事，后台调这一列毫无反馈。
      // 口径固化和自检见 `src/data/validate.ts` 的 `validateEnemyHealSkills`。
      // 说明：`coefficient`（攻击力系数）不参与治疗量，治疗不与攻击力挂钩。
      recordCooldown(id, skillId, skill.cooldown);
      const configuredHeal = skill.effect.value ?? 0;
      const healTarget = configuredHeal > 0
        ? configuredHeal
        : Math.floor(enemy.maxHp * ENEMY_HEAL_HP_RATIO);
      const healAmount = Math.min(healTarget, enemy.maxHp - enemy.hp);
      enemy.hp = enemy.hp + healAmount;
      return { success: true, damage: -healAmount, isHeal: true };
    }

    // 攻击技能：对玩家造成伤害（伤害值由 combat 模块的防御计算进一步处理）
    // 记录技能冷却（敌人也需要遵循冷却机制）
    recordCooldown(id, skillId, skill.cooldown);
    return { success: true, damage: baseDamage, isHeal: false };
  }

  /**
   * 推进指定敌人的技能冷却
   *
   * 将该敌人所有技能的剩余冷却回合数减 1，冷却归零后移除记录；
   * 若该敌人无任何冷却中的技能，则清理其冷却记录条目。
   *
   * @param eid - 敌人实例 ID
   */
  function tickSingleEnemyCooldowns(eid: string): void {
    const cd = skillCooldowns.value[eid];
    if (!cd) return;
    for (const sid of Object.keys(cd)) {
      cd[sid]--;
      if (cd[sid] <= 0) delete cd[sid];
    }
    if (Object.keys(cd).length === 0) delete skillCooldowns.value[eid];
  }

  /**
   * 推进敌人技能冷却（每回合调用）
   * @param enemyId - 可选，指定敌人 ID；不传则推进所有敌人的冷却
   */
  function tickCooldowns(enemyId?: string): void {
    if (enemyId) {
      tickSingleEnemyCooldowns(enemyId);
    } else {
      for (const eid of Object.keys(skillCooldowns.value)) {
        tickSingleEnemyCooldowns(eid);
      }
    }
  }

  /**
   * 获取敌人技能剩余冷却回合数
   * @param enemyId - 敌人 ID
   * @param skillId - 技能 ID
   * @returns 剩余冷却回合数
   */
  function getCooldownRemaining(enemyId: string, skillId: string): number {
    return skillCooldowns.value[enemyId]?.[skillId] || 0;
  }

  /**
   * 计算敌人对玩家造成的伤害（委托纯函数 calculateEnemyDamage）
   *
   * 薄封装的目的：避免 combat 层直接依赖 enemy/service.ts，通过 Store 统一对外暴露。
   * P3-169：移除 defense 参数，防御统一由 pipeline 处理，此处仅计算原始伤害。
   *
   * @param enemy - 敌人实例
   * @returns 计算后的原始伤害值
   */
  function calculateDamage(enemy: EnemyInstance): number {
    return calculateEnemyDamage(enemy);
  }

  /**
   * 设置敌人 AI 策略（P3-175：替代直接修改 e.aiStrategy）
   *
   * 通过 Store action 修改 enemy.aiStrategy，确保 Vue 响应式追踪。
   * 用于 Boss 阶段切换时同步 AI 策略。
   *
   * @param enemyId - 敌人 ID
   * @param strategy - 新的 AI 策略
   */
  function setAiStrategy(enemyId: string, strategy: AiStrategyType): void {
    const enemy = enemiesCache.value[enemyId];
    if (enemy) {
      // P15-700 修复：就地赋值保持缓存对象引用稳定（见 takeDamage 说明），
      // 响应式追踪不受影响——enemiesCache 为深层 ref，属性写入同样触发更新
      enemy.aiStrategy = strategy;
    }
  }

  /**
   * 删除敌人实例（战斗模块的实例清理入口，等价于 removeEnemyInstance 语义）
   *
   * 同时清理活跃 ID 列表、实例缓存和技能冷却记录，避免内存泄漏。
   * P15-714：战斗结束（combat/useCombatState.cleanup）会对**本场全部**敌人调用本函数，
   * 存活/逃跑敌人不再跨战斗滞留缓存——这是缓存唯一的回收点，勿在别处省略。
   *
   * @param id - 敌人实例 ID
   */
  function deleteEnemy(id: string): void {
    activeEnemyIds.value = activeEnemyIds.value.filter(eid => eid !== id);
    delete enemiesCache.value[id];
    delete skillCooldowns.value[id];
  }

  // P15-714 修复：删除全库零调用方的 clearAll()。
  // 原"整体清空"入口从未被调用（缓存回收只发生在 deleteEnemy），保留它只会让人
  // 误以为存在批量清理路径；战斗侧的批量清理由 cleanup 逐个调用 deleteEnemy 完成。

  /**
   * 注册一个外部构造好的敌人实例（N5 PvP：客侧玩家在房主引擎里的化身）
   *
   * 与 createEnemy 的区别：不查配置表、不按等级重算属性——数值完全由调用方给定
   * （对战化身的数值来源是「对手角色的派生面板」，见 net/netAvatar.ts）。
   *
   * 为什么提供本函数而不是让调用方直接写 enemiesCache：
   * 1. 直接写会漏掉 activeEnemyIds 与 skillCooldowns 的初始化（getAvailableSkills 读后者）；
   * 2. 破坏「缓存写入点只在 store 内」这条既有不变量（P9-035 返回缓存引用、
   *    P15-700 就地写保引用，两处注释即其成文依据）；
   * 3. 会让上层依赖 enemiesCache 的响应式细节，测试成本更高。
   *
   * 回收：本函数不配对 unregister —— deleteEnemy 是缓存唯一回收点，
   * 战斗结束的 cleanup 会对本场全部 enemyIds 调用它，化身随之回收。
   *
   * @param instance - 已构造完整的敌人实例（id 必须非空且唯一）
   * @returns 注册是否成功
   */
  function registerEnemyInstance(instance: EnemyInstance): boolean {
    if (!instance || typeof instance.id !== 'string' || instance.id.length === 0) {
      console.warn('[Enemy] 注册敌人实例失败：缺少实例 ID');
      return false;
    }
    if (enemiesCache.value[instance.id]) {
      // 同 ID 重复注册（同一对手重开一局）：覆盖实例并重置冷却，不重复计入活跃列表
      console.warn(`[Enemy] 敌人实例已存在，覆盖注册: ${instance.id}`);
    } else {
      activeEnemyIds.value.push(instance.id);
    }
    enemiesCache.value[instance.id] = instance;
    skillCooldowns.value[instance.id] = {};
    return true;
  }

  return {
    // 状态
    activeEnemyIds,
    enemiesCache,

    // 计算属性
    enemies,
    enemiesCount,

    // 动作
    createEnemy,
    takeDamage,
    receiveHeal,
    getEnemyById,
    getAvailableSkills,
    useSkill,
    tickCooldowns,
    getCooldownRemaining,
    calculateDamage,
    setAiStrategy,
    deleteEnemy,
    registerEnemyInstance
  };
});
