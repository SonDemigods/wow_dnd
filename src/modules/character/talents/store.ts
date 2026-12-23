/**
 * @fileoverview 天赋系统状态管理 Store（Phase 6.2）
 * @description 管理天赋点数分配状态，提供学习/重置天赋的 Action。
 *              天赋效果通过 service.calculateTalentEffects 计算并暴露为计算属性，
 *              供战斗系统和角色属性系统消费。
 * @module character/talents
 */
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { TalentAllocation } from './types';
import { calculateTotalTalentPoints, RECOMMENDED_COLUMNS, TALENT_ID_MIGRATIONS } from './types';
import {
  canLearnTalent,
  learnTalent,
  unlearnTalent,
  calculateTalentEffects,
  calculateSpentPoints,
  resetAllocations,
  getTalentStatBonuses,
  getColSpentPoints,
  isTierUnlocked,
  meetsRequirements,
  type TalentEffectSummary
} from './service';
import { configCache } from '@/modules/config';
import { errorReporter } from '@/utils/errorReport';
import { useCharacterStore } from '@/modules/character/store';
import type { Stats } from '@/modules/character/types';

/** 参与天赋加成的基础属性键（与 applyStatBonusesToCharacter 的口径一致） */
const STAT_KEYS: (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/**
 * 计算「变更前聚合 − 变更后聚合」的正差部分（P18-011）
 *
 * 只输出需要**扣除**的属性（变更前 > 变更后的键），变更后更大的键被忽略——
 * 天赋初始化不做重新施加，正向差额由 `applyStatBonusesToCharacter` 的 diff 机制处理。
 *
 * @param before - 变更前（存档原样、未钳制）的属性聚合
 * @param after - 变更后（钳制后）的属性聚合
 * @returns 需从角色 bonusStats 扣除的差额（无差额时为空对象）
 */
function computeStatExcess(before: Partial<Stats>, after: Partial<Stats>): Partial<Stats> {
  const excess: Partial<Stats> = {};
  for (const key of STAT_KEYS) {
    const diff = (before[key] ?? 0) - (after[key] ?? 0);
    if (diff > 0) excess[key] = diff;
  }
  return excess;
}

/**
 * 合并两份属性加成（同名键相加）
 *
 * P19-009：把失效 ID 可重算的历史属性贡献并入「存档侧聚合」，
 * 使其成为 `computeStatExcess` 的差额来源之一。
 */
function mergeStatBonuses(a: Partial<Stats>, b: Partial<Stats>): Partial<Stats> {
  const merged: Partial<Stats> = { ...a };
  for (const key of STAT_KEYS) {
    const total = (a[key] ?? 0) + (b[key] ?? 0);
    if (total !== 0) merged[key] = total;
  }
  return merged;
}

/** 存档 / 构筑预设天赋分配的归一化结果（P18-021：initialize 与 applyPreset 共用同一口径） */
interface NormalizedAllocations {
  /** 仅做 ID 迁移、未过滤未钳制的分配（P18-011 计算属性差额时用） */
  migrated: TalentAllocation;
  /** 迁移 + 存在性过滤 + maxRank 钳制后的可学分配 */
  allocations: TalentAllocation;
  /** 发生迁移的条目（`旧ID→新ID`） */
  migratedKeys: string[];
  /** 被钳制的条目（`id(原值→钳制值)`） */
  clamped: string[];
  /**
   * 被存在性过滤丢弃的条目（`id(rank)`）—— P19-009
   *
   * 后台删除天赋条目或把天赋调整到别的职业树后，该 ID 不再属于当前职业树。
   */
  dropped: string[];
  /**
   * 被丢弃条目在历史配置下的属性聚合（P19-009）
   *
   * 按全局 talentId 索引（跨职业树）取 `stat_bonus` 效果还原，作为 bonusStats 差额来源；
   * 配置条目被彻底删除时全局索引也查不到，该部分历史贡献无法重算，只能随 `dropped` 上报。
   */
  droppedStats: Partial<Stats>;
}

/**
 * 归一化一份天赋分配（纯函数，不上报、不改状态）
 *
 * 步骤与 P11-108 / T4-1 在 `initialize` 内确立的口径完全一致：
 * 旧 ID 按 `TALENT_ID_MIGRATIONS` 合并 → 丢弃当前职业树不存在的 ID → 按 `maxRank` 钳制并去掉 0 级。
 *
 * P18-021：`allocations` 走这套口径，但 `talentPresets` 原样透传就直接进 `applyPreset`，
 * 预设里的旧 ID / 超额 rank / 已删除项要等金币已扣、旧构筑已洗之后才被 `learn` 悄悄拒绝，
 * 故把口径收成一个函数，两条路径共用，不再各算各的。
 *
 * @param classId - 职业 ID
 * @param raw - 待归一化的原始分配（存档或预设）
 */
function normalizeAllocations(classId: string, raw: TalentAllocation): NormalizedAllocations {
  const migrated: TalentAllocation = {};
  const migratedKeys: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const targetId = TALENT_ID_MIGRATIONS[key] ?? key;
    if (targetId !== key) migratedKeys.push(`${key}→${targetId}`);
    migrated[targetId] = (migrated[targetId] || 0) + value;
  }

  const maxRankMap = new Map<string, number>();
  // 配置树尚未加载（或后台清空）时按空树处理：归一化结果为空 → 调用方拒绝变更，
  // 而不是在遍历时抛 TypeError（applyPreset 的这条路径必须在扣费前安全退出）
  for (const tree of configCache.getTalentTreesByClassId(classId) ?? []) {
    for (const talent of tree.talents) {
      maxRankMap.set(talent.id, talent.maxRank);
    }
  }

  const allocations: TalentAllocation = {};
  const clamped: string[] = [];
  const dropped: string[] = [];
  const droppedStats: Partial<Stats> = {};
  for (const [key, value] of Object.entries(migrated)) {
    const maxRank = maxRankMap.get(key);
    if (maxRank === undefined) {
      // P19-009 修复：「存在性过滤」也是一等差额来源。原实现直接 continue，失效 ID
      // 既不进 clamped 也不上报，而它历史上经 stat_bonus 写进 bonusStats 的加成此后
      // 只按过滤后的基线扣除，差额永不可回收（P15-962 坐骑 / P18-011 越界同类问题的
      // 第三条同类路径）。现收集失效 ID 与其可重算的属性聚合，交给调用方回退 + 上报。
      const safeRank = Math.max(0, Math.floor(value) || 0);
      dropped.push(`${key}(${safeRank})`);
      if (safeRank > 0) {
        // 按全局 talentId 索引还原：天赋被挪到别的职业树时仍能命中，按其 stat_bonus
        // 效果 × 存档 rank 算出历史贡献；条目被后台删除时索引也查不到，该部分属性
        // 无从重算，只能随 dropped 一并上报由人工核对
        const historical = configCache.getTalentById(key);
        for (const effect of historical?.talent.effects ?? []) {
          if (effect.type === 'stat_bonus') {
            droppedStats[effect.stat] = (droppedStats[effect.stat] ?? 0) + effect.valuePerRank * safeRank;
          }
        }
      }
      continue;
    }
    const safeRank = Math.min(Math.max(0, Math.floor(value) || 0), maxRank);
    if (safeRank !== value) clamped.push(`${key}(${value}→${safeRank})`);
    if (safeRank > 0) allocations[key] = safeRank;
  }

  return { migrated, allocations, migratedKeys, clamped, dropped, droppedStats };
}

/** `applyPreset` 的应用结果（P18-021：让调用方能提示「已按可学部分应用，剩余 X 点」） */
export interface ApplyPresetResult {
  /** 预设归一化后请求投入的总点数 */
  wantedPoints: number;
  /** 实际投入的点数 */
  appliedPoints: number;
  /** 未能投入的点数（前置不满足 / 点数不足等） */
  droppedPoints: number;
}

/**
 * 天赋 Store
 *
 * ## 导出接口分类
 *
 * | 分类 | 成员 | 说明 |
 * |------|------|------|
 * | 响应式状态 | `allocations`, `currentClassId` | 天赋分配状态 |
 * | 计算属性 | `availablePoints`, `totalPoints`, `spentPoints`, `effectSummary`, `statBonuses`, `talentTrees` | 派生状态 |
 * | 生命周期 | `initialize`, `reset` | 角色进入/退出时调用 |
 * | 操作 | `learn`, `resetAllocations` | 天赋学习/重置 |
 * | 查询 | `canLearn`, `getTalentRank`, `getTreeSpentPoints` | 纯查询 |
 */
export const useTalentStore = defineStore('talent', () => {
  // ==================== 回调注入（P3-172：消除 talents → combat/pets 循环依赖） ====================

  /**
   * 宠物解锁/锁定回调（由 GameBootstrap 注入）
   *
   * P3-172：talents → combat/pets 的反向依赖改为回调注入，
   * 参照 inventory↔quest 模式。GameBootstrap 在启动时设置回调，
   * talents store 不再直接 import usePetStore。
   */
  let onPetUnlock: ((petType: string) => void) | null = null;
  let onPetLock: ((petType: string) => void) | null = null;

  /**
   * 设置宠物回调（由 GameBootstrap 调用）
   */
  function setPetCallbacks(unlock: (petType: string) => void, lock: (petType: string) => void): void {
    onPetUnlock = unlock;
    onPetLock = lock;
  }

  /**
   * 清除宠物回调引用（由 GameBootstrap dispose 调用）
   *
   * P10-042 修复：角色切换/退出时清空回调，避免闭包残留指向旧 petStore 实例。
   * setPetCallbacks 常与 clearPetCallbacks 配对使用（initialize 设置 → dispose 清除）。
   */
  function clearPetCallbacks(): void {
    onPetUnlock = null;
    onPetLock = null;
  }

  // ==================== 响应式状态 ====================

  /** 天赋分配状态：key 为天赋 ID，value 为当前等级 */
  const allocations = ref<TalentAllocation>({});

  /** 当前角色职业 ID */
  const currentClassId = ref<string>('');

  /** 角色等级缓存（用于计算总点数） */
  const currentLevel = ref<number>(1);

  /** 构筑预设列表（T3-2b：随角色存档持久化） */
  const presets = ref<TalentAllocation[]>([]);

  /** 预设数量上限（防存档膨胀） */
  const MAX_PRESETS = 5;

  // ==================== 计算属性 ====================

  /** 已使用的总点数 */
  const spentPoints = computed(() => calculateSpentPoints(allocations.value));

  /** 总天赋点数（基于等级计算） */
  // 使用 calculateTotalTalentPoints 与 service.ts/types.ts 保持一致（10 级起每级 2 点）
  const totalPoints = computed(() => calculateTotalTalentPoints(currentLevel.value));

  /** 剩余可用点数 */
  const availablePoints = computed(() =>
    Math.max(0, totalPoints.value - spentPoints.value)
  );

  /** 当前职业的天赋树列表 */
  const talentTrees = computed(() => {
    if (!currentClassId.value) return [];
    return configCache.getTalentTreesByClassId(currentClassId.value);
  });

  /** 天赋效果聚合（供战斗系统消费） */
  const effectSummary = computed<TalentEffectSummary>(() => {
    if (!currentClassId.value) {
      return {
        statBonuses: {},
        damageMultiplier: 0,
        // T1-1：伤害倍率分型池
        physicalDamageMultiplier: 0,
        magicalDamageMultiplier: 0,
        petDamageMultiplier: 0,
        damageReduction: 0,
        statModifiers: [],
        resourceBonuses: {},
        healingMultiplier: 0,
        // P9-083 修复：hpMultiplier 字段移除（死代码）
        // T0-2 清理：specialEffects 字段移除（special 效果类型为死代码）
        skillEnhancements: [],
        unlockedPets: [],
        // T1-3：机制型效果聚合字段
        cooldownReduction: 0,
        resourceCostReduction: 0,
        procs: [],
        unlockedSkills: []
      };
    }
    return calculateTalentEffects(currentClassId.value, allocations.value);
  });

  /** 天赋提供的基础属性加成（可直接应用给角色） */
  const statBonuses = computed(() => {
    if (!currentClassId.value) return {};
    return getTalentStatBonuses(currentClassId.value, allocations.value);
  });

  // ==================== 生命周期 ====================

  /**
   * 初始化天赋系统（进入角色时调用）
   *
   * @param classId - 角色 职业 ID
   * @param level - 角色 等级
   * @param savedAllocations - 可选，从存档恢复的天赋分配
   */
  async function initialize(classId: string, level: number, savedAllocations?: TalentAllocation): Promise<void> {
    // 确保天赋树缓存已从 DB 加载（供 talentTrees computed 同步查询）
    await configCache.loadTalentTrees();
    currentClassId.value = classId;
    currentLevel.value = level;
    // 过滤无效 key（旧存档中可能存在当前树不存在的天赋 ID）
    // P11-108 修复：同趟遍历顺带收集 maxRank 并钳制已存档等级。
    // 原只校验 ID 存在性：后台把某天赋 maxRank 下调（或改配置树）后，存档里的
    // 超档等级会原样进入 statBonuses → stat_bonus 按超档算进 bonusStats，
    // 而 P9-006 之后 initialize 只对齐 diff 基线不重施加加成，虚高值永不自愈。
    if (savedAllocations) {
      // T4-1：配置版本化迁移 + P11-108 越界钳制（口径收口在 normalizeAllocations，
      // 与 P18-021 的 applyPreset 共用同一实现）
      const { migrated, allocations: filtered, migratedKeys, clamped, dropped, droppedStats } =
        normalizeAllocations(classId, savedAllocations);
      if (migratedKeys.length > 0) {
        console.warn(`[TalentStore] 存档天赋 ID 已按迁移映射转换：${migratedKeys.join(', ')}`);
      }
      allocations.value = filtered;

      // P18-011 + P19-009：校正后必须回退 bonusStats 的差额并落库。
      // DB 的 bonusStats 是按「存档原样」聚合出来的历史值，而 P9-006 之后 initialize
      // 只对齐 diff 基线、不重施加加成，于是差额会永久留在 bonusStats 里被后续
      // persistCharacter 固化；此后 unlearn / resetAllAllocations / reset 只按校正后的
      // 基线扣除，差额永不可回收（正是 P11-108 声称要解决的「虚高永不自愈」）。
      // 差额来源有两类：① maxRank 越界钳制；② 当前职业树已不存在的失效 ID。
      if (clamped.length > 0 || dropped.length > 0) {
        const reasons: string[] = [];
        if (clamped.length > 0) reasons.push(`等级超出当前配置上限，已钳制：${clamped.join(', ')}`);
        // 与 P15-962 坐骑失效 ID 同口径：可自愈但需可感知，避免静默改档。
        // 失效 ID 一律上报，即使其属性差额为 0（配置条目已彻底删除时历史属性无从重算，
        // 差额算不出来，但「分配表被改档」这件事必须可观测）
        if (dropped.length > 0) reasons.push(`配置中已不存在，已丢弃：${dropped.join(', ')}`);
        console.warn(`[TalentStore] 存档天赋已按当前配置校正（${reasons.join('；')}）`);
        errorReporter.report(new Error(`天赋存档与当前配置不一致，已自动校正（${reasons.join('；')}）`), 'manual', {
          context: `TalentStore.initialize(${classId}) 天赋分配合法性校验`,
        });

        // 存档侧聚合 = 「按当前配置可解释的原样 rank」+「失效 ID 可重算的历史贡献」；
        // 后者对已删除条目恒为 0（无从重算），此时差额退化为纯钳制差额
        const archivedStats = mergeStatBonuses(getTalentStatBonuses(classId, migrated), droppedStats);
        const excess = computeStatExcess(archivedStats, statBonuses.value);
        if (Object.keys(excess).length > 0) {
          await useCharacterStore().removeBonus(excess);
        }
      }
    } else {
      allocations.value = {};
    }

    // P9-006 修复：角色加载时 bonusStats 已从 DB 恢复（含已持久化的天赋 stat_bonus），
    // 此处仅对齐 diff 基线，不调用 applyBonus/removeBonus，避免重复施加。
    // P9-007 修复：重置 lastAppliedStats 避免上一角色的基线残留影响 delta 计算。
    lastAppliedStats = {};
    lastAppliedStats = { ...statBonuses.value };

    // T3-2b：从存档恢复构筑预设（角色数据已由 DB 加载，此处读取运行时字段）
    const charData = useCharacterStore().getCharacterData();
    presets.value = charData?.talentPresets ? [...charData.talentPresets] : [];
  }

  /**
   * 重置天赋系统状态（退出角色时调用）
   *
   * P15-102/P15-103 修复：
   * - 改为 async 并 await removeBonus，消除未处理 Promise 拒绝、让调用方可感知失败。
   * - 与 P15-100 协同：清空分配前收集 unlock_pet 宠物类型并逐一回锁，
   *   避免 petStore 已解锁宠物在本轮会话内无人回收（petStore 默认解锁列表不受影响）。
   */
  async function reset(): Promise<void> {
    // 回锁天赋来源的宠物解锁（须在清空 allocations 前收集）
    const lostPetTypes = collectAllocatedPetTypes(allocations.value);
    // 移除已应用的 stat_bonus 并回收 lastAppliedStats 基线（await 保证串行落盘）
    await removeStatBonusesFromCharacter();
    for (const petType of lostPetTypes) {
      // pets/service.lockPet 会在该宠物正召唤出战时一并解散，故立即回锁是安全的
      onPetLock?.(petType);
    }
    allocations.value = {};
    currentClassId.value = '';
    currentLevel.value = 1;
    // T3-2b：退出角色时清空构筑预设，避免残留到下一角色
    presets.value = [];
  }

  /**
   * 更新角色等级（升级时调用，重新计算可用点数）
   *
   * @param level - 新等级
   */
  function updateLevel(level: number): void {
    currentLevel.value = level;
  }

  // ==================== Action：学习天赋 ====================

  /**
   * 学习一级天赋
   *
   * 完整流程：
   * 1. 调用 canLearnTalent 校验可学习性
   * 2. 通过 learnTalent 纯函数更新分配状态
   * 3. 返回操作结果
   *
   * 注意：此方法不直接持久化到 DB，由调用方（如角色 Store）统一持久化。
   *
   * @param talentId - 要学习的天赋 ID
   * @returns 是否学习成功
   */
  async function learn(talentId: string): Promise<boolean> {
    if (!currentClassId.value) return false;

    const result = canLearnTalent(
      talentId,
      currentClassId.value,
      allocations.value,
      availablePoints.value
    );

    if (!result.canLearn) {
      return false;
    }

    allocations.value = learnTalent(allocations.value, talentId);

    // P3-156 M4-2：学习含 unlock_pet 效果的天赋时，即时调用 petStore.unlockPet
    applyUnlockPetEffects(talentId);

    // P14-301/P13-009 修复：await 确保串行持久化，防止并发 persistCharacter 写入乱序
    // 应用 stat_bonus 变化到角色
    await applyStatBonusesToCharacter();
    await syncAllocationsToCharacter();

    return true;
  }

  /**
   * 检查并应用天赋的 unlock_pet 效果
   *
   * P3-156 M4-2 新增：学习含 unlock_pet 效果的天赋时，调用 petStore.unlockPet 解锁对应宠物。
   *
   * 设计说明：
   * - 此处的即时调用用于战斗中学习天赋的即时反馈
   * - 非战斗时 petStore 可能未初始化（owner 默认 'warlock'），unlockPet 仍会执行但
   *   添加的猎人宠物不会影响当前 owner 的可用列表
   * - 战斗开始时 petStore.initialize 会重置状态，combat/store.ts 会从
   *   effectSummary.unlockedPets 重新同步，确保状态一致
   *
   * @param talentId - 刚学习的天赋 ID
   */
  function applyUnlockPetEffects(talentId: string): void {
    for (const petType of getUnlockPetTypes(talentId)) {
      // P3-172：通过回调注入替代直接 import usePetStore
      onPetUnlock?.(petType);
    }
  }

  /**
   * 取出指定天赋定义中所有 unlock_pet 效果声明的宠物类型
   *
   * @param talentId - 天赋 ID
   * @returns 宠物类型列表（天赋不存在或无该效果时为空数组）
   */
  function getUnlockPetTypes(talentId: string): string[] {
    const found = configCache.getTalentById(talentId);
    if (!found) return [];

    const petTypes: string[] = [];
    for (const effect of found.talent.effects) {
      if (effect.type === 'unlock_pet') {
        petTypes.push(effect.petType);
      }
    }
    return petTypes;
  }

  /**
   * 收集一组天赋分配中由 unlock_pet 效果解锁的宠物类型（去重）
   *
   * P15-100 修复：洗点前据此确定"本次会失去的宠物解锁"，
   * 只回锁天赋来源的宠物，不会误伤宠物系统默认解锁列表（小鬼/虚空行者等）。
   *
   * @param target - 待解析的天赋分配
   * @returns 去重后的宠物类型列表
   */
  function collectAllocatedPetTypes(target: TalentAllocation): string[] {
    const petTypes = new Set<string>();
    for (const [talentId, rank] of Object.entries(target)) {
      if (rank <= 0) continue;
      for (const petType of getUnlockPetTypes(talentId)) {
        petTypes.add(petType);
      }
    }
    return [...petTypes];
  }

  // ==================== stat_bonus 属性接入 ====================

  /** 上次应用到角色的 stat_bonus 快照（用于计算 delta） */
  let lastAppliedStats: Partial<Stats> = {};

  /**
   * 将当前天赋 stat_bonus 应用到角色
   *
   * 计算 delta（当前 - 上次），正数部分 applyBonus，负数部分 removeBonus。
   * P14-301/P13-009 修复：改为 async，await removeBonus/applyBonus 确保串行持久化。
   */
  async function applyStatBonusesToCharacter(): Promise<void> {
    const current = statBonuses.value;
    const delta: Partial<Stats> = {};
    const removeDelta: Partial<Stats> = {};
    const keys: (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
    for (const key of keys) {
      const newVal = current[key] || 0;
      const oldVal = lastAppliedStats[key] || 0;
      const diff = newVal - oldVal;
      if (diff > 0) delta[key] = diff;
      else if (diff < 0) removeDelta[key] = -diff;
    }
    const characterStore = useCharacterStore();
    if (Object.keys(removeDelta).length > 0) {
      await characterStore.removeBonus(removeDelta);
    }
    if (Object.keys(delta).length > 0) {
      await characterStore.applyBonus(delta);
    }
    lastAppliedStats = { ...current };
  }

  /**
   * 移除所有已应用的天赋 stat_bonus
   *
   * 在 reset 时调用，将天赋 bonus 从角色 bonusStats 中扣除。
   * P15-103 修复：改为 async 并 await removeBonus，消除调用方无法感知的未处理 Promise 拒绝。
   */
  async function removeStatBonusesFromCharacter(): Promise<void> {
    if (Object.keys(lastAppliedStats).length === 0) return;
    const characterStore = useCharacterStore();
    await characterStore.removeBonus(lastAppliedStats);
    lastAppliedStats = {};
  }

  /**
   * 同步天赋分配到角色数据（持久化用）
   *
   * talentStore.allocations 是运行时数据源，
   * character.talentAllocations 用于持久化到 IndexedDB。
   *
   * P9-026 修复：同步后调用 persistCharacter 确保落盘，
   * 避免非 stat_bonus 天赋（如 unlock_pet）学习后分配丢失。
   */
  async function syncAllocationsToCharacter(): Promise<void> {
    const characterStore = useCharacterStore();
    const char = characterStore.getCharacterData();
    if (char) {
      characterStore.character = { ...char, talentAllocations: { ...allocations.value } };
      await characterStore.persistCharacter();
    }
  }

  /**
   * 洗点成本（T3-3）：随等级递增（等级 × 10 金，20 级满级 200 金）
   *
   * @returns 重置天赋所需金币
   */
  function getResetCost(): number {
    return currentLevel.value * 10;
  }

  /**
   * 洗点 / 方案应用的在途互斥标志（P19-010）
   *
   * 洗点链路是「check → await 扣费 → 变更状态」：`spendGold` 落库期间界面没有
   * 任何同步可见变化，`allocations` 也未被改写，因此第二次点击必然再次通过门禁，
   * 结果是洗点费按「等级 × 10」被重复扣除、两次 `learn()` 循环对同一 `allocations`
   * 交错读写（前置 / 满级判定被中间态污染，`droppedPoints` 与实际落点不符）。
   *
   * `resetAllAllocations` 与 `applyPreset` 共用同一把锁（后者内部调用前者，
   * 故走 `resetAllAllocationsInner` 以避免自锁）。
   */
  let washInFlight = false;

  /**
   * 重置所有天赋分配（无锁内部实现，供 `applyPreset` 复用）
   */
  async function resetAllAllocationsInner(): Promise<void> {
    // T3-3：洗点成本校验（金币不足直接拒绝，不改动任何状态）
    const cost = getResetCost();
    if (cost > 0) {
      const characterStore = useCharacterStore();
      const spent = await characterStore.spendGold(cost);
      if (!spent) {
        throw new Error(`金币不足，洗点需要 ${cost} 金币`);
      }
    }
    // P15-100 修复：洗点前收集本次会失去的 unlock_pet 宠物解锁，清空后逐一回锁。
    // petStore.initialize 刻意保留已解锁列表、startCombat 只做 unlock 不做回锁，
    // 少了这一步猎豹/魔暴龙等天赋宠物将永久留在已解锁列表中收不回。
    const lostPetTypes = collectAllocatedPetTypes(allocations.value);
    allocations.value = resetAllocations();
    for (const petType of lostPetTypes) {
      // pets/service.lockPet 会在该宠物正召唤出战时一并解散，故立即回锁是安全的
      onPetLock?.(petType);
    }
    await applyStatBonusesToCharacter();
    await syncAllocationsToCharacter();
  }

  /**
   * 重置所有天赋分配
   *
   * 清空所有已学习天赋，返还所有点数。
   * T3-3：洗点消耗金币（随等级递增，见 getResetCost），余额不足抛错拒绝。
   * P19-010：入口加在途拒绝，重复点击不再重复扣费。
   */
  async function resetAllAllocations(): Promise<void> {
    if (washInFlight) throw new Error('上一次洗点尚未完成，请稍候');
    washInFlight = true;
    try {
      await resetAllAllocationsInner();
    } finally {
      washInFlight = false;
    }
  }

  // ==================== Action：构筑预设（T3-2b） ====================

  /**
   * 同步构筑预设到角色数据（持久化）
   *
   * P19-030：允许传入「待落库的列表」，使调用方可在持久化成功后才提交内存态。
   */
  async function syncPresetsToCharacter(list: TalentAllocation[] = presets.value): Promise<void> {
    const characterStore = useCharacterStore();
    const char = characterStore.getCharacterData();
    if (char) {
      characterStore.character = { ...char, talentPresets: list.map(p => ({ ...p })) };
      await characterStore.persistCharacter();
    }
  }

  /**
   * 保存当前分配为构筑预设（T3-2b）
   *
   * P19-030：先落库、成功后再提交 `presets`，避免写库失败时内存有、DB 无。
   *
   * @returns 保存后的预设数量；当前无分配或已达上限（MAX_PRESETS）时返回 -1
   */
  async function savePreset(): Promise<number> {
    if (spentPoints.value <= 0 || presets.value.length >= MAX_PRESETS) return -1;
    const next = [...presets.value, { ...allocations.value }];
    await syncPresetsToCharacter(next);
    presets.value = next;
    return next.length;
  }

  /**
   * 模拟「洗点后从空分配重排」的可学习顺序（P18-021 dry-run）
   *
   * 谓词与 `learn` 完全同源（`canLearnTalent`），不另立一套判定，因此规划出来的点数
   * 就是洗点后注定能落地的点数。前置依赖要求低层先点，故多轮扫描直至本轮无进展
   * （与 applyRecommendedBuild 同法）。
   *
   * @param target - 归一化后的目标分配
   * @returns 逐点学习顺序（天赋 ID 序列）
   */
  function planPresetLearning(target: TalentAllocation): string[] {
    const classId = currentClassId.value;
    if (!classId) return [];

    const left = new Map<string, number>(Object.entries(target));
    const totalWanted = [...left.values()].reduce((sum, rank) => sum + rank, 0);
    let simulated: TalentAllocation = {};
    // 洗点后全部点数可用（resetAllAllocations 会清空 allocations）
    let points = totalPoints.value;
    const plan: string[] = [];

    for (let pass = 0; pass <= totalWanted && points > 0; pass++) {
      let progressed = false;
      for (const [talentId, want] of [...left]) {
        let remain = want;
        while (remain > 0 && points > 0) {
          if (!canLearnTalent(talentId, classId, simulated, points).canLearn) break;
          simulated = learnTalent(simulated, talentId);
          points--;
          remain--;
          plan.push(talentId);
          progressed = true;
        }
        left.set(talentId, remain);
      }
      if (!progressed) break;
    }
    return plan;
  }

  /**
   * 应用构筑预设（T3-2b）：洗点后按预设逐点重排
   *
   * 复用洗点收费（resetAllAllocations，金币不足抛错）。
   *
   * P18-021 修复（改为「先判定、后变更」）：
   * 1. 预设先过 `normalizeAllocations`（旧 ID 迁移 + 存在性过滤 + maxRank 钳制），
   *    与 `initialize` 同口径；归一化有变化时写回预设并落库（自愈，避免每次应用重复上报）；
   * 2. 扣费前用 `learn` 同款谓词做 dry-run 规划，一点都学不了时直接抛错中止 ——
   *    原实现先 `resetAllAllocations`（金币已扣、旧构筑已洗）再逐点 `learn` 且丢弃返回值，
   *    玩家付了洗点费却可能只剩空构筑，剩余天赋点滞留且界面无提示。
   *
   * P19-010：整条链路（归一化 → 洗点 → learn 循环）持同一把在途锁，
   * 在途期间的重复调用直接拒绝，不再重复扣洗点费、不再交错读写 `allocations`。
   *
   * @param index - 预设下标
   * @returns 应用结果（请求 / 实际 / 未落地点数），供调用方提示「已按可学部分应用，剩余 X 点」
   */
  async function applyPreset(index: number): Promise<ApplyPresetResult> {
    if (washInFlight) throw new Error('上一次洗点尚未完成，请稍候');
    const preset = presets.value[index];
    if (!preset) throw new Error('构筑预设不存在');
    if (!currentClassId.value) throw new Error('天赋系统未初始化');

    washInFlight = true;
    try {
      const { allocations: normalized, clamped, migratedKeys } =
        normalizeAllocations(currentClassId.value, preset);
      if (clamped.length > 0 || migratedKeys.length > 0) {
        const detail = [...migratedKeys, ...clamped].join(', ');
        console.warn(`[TalentStore] 构筑预设 #${index + 1} 含失效天赋条目，已归一化：${detail}`);
        errorReporter.report(new Error(`构筑预设含失效天赋条目：${detail}`), 'manual', {
          context: `applyPreset(#${index + 1}) 预设合法性归一化`,
        });
        presets.value = presets.value.map((p, i) => (i === index ? { ...normalized } : p));
        await syncPresetsToCharacter();
      }

      const wantedPoints = Object.values(normalized).reduce((sum, rank) => sum + rank, 0);
      if (wantedPoints <= 0) {
        throw new Error('该预设没有可学习的天赋（配置已变更），未消耗洗点费用');
      }

      const plan = planPresetLearning(normalized);
      if (plan.length === 0) {
        errorReporter.report(new Error(`构筑预设 #${index + 1} dry-run 无可学习天赋`), 'manual', {
          context: 'applyPreset 扣费前校验：预设当前一点都学不了，已中止且不扣洗点费',
          wantedPoints,
          classId: currentClassId.value ?? undefined,
          totalPoints: totalPoints.value,
        });
        throw new Error('该预设当前无可应用的天赋（前置等级或职业配置已变更），未消耗洗点费用');
      }

      await resetAllAllocationsInner();
      let appliedPoints = 0;
      for (const talentId of plan) {
        if (await learn(talentId)) appliedPoints++;
      }

      const droppedPoints = wantedPoints - appliedPoints;
      if (droppedPoints > 0) {
        errorReporter.report(
          new Error(`构筑预设应用不完整：请求 ${wantedPoints} 点，实际 ${appliedPoints} 点`),
          'manual',
          {
            context: 'applyPreset 有天赋点未能投入（剩余点数滞留）',
            wantedPoints,
            appliedPoints,
            droppedPoints,
          },
        );
      }
      return { wantedPoints, appliedPoints, droppedPoints };
    } finally {
      washInFlight = false;
    }
  }

  /**
   * 删除构筑预设（T3-2b）
   *
   * P19-030：先落库、成功后再提交 `presets`，避免写库失败时内存与 DB 不一致。
   *
   * @param index - 预设下标
   */
  async function removePreset(index: number): Promise<void> {
    if (!presets.value[index]) return;
    const next = presets.value.filter((_, i) => i !== index);
    await syncPresetsToCharacter(next);
    presets.value = next;
  }

  // ==================== Action：推荐加点（T3-2） ====================

  /**
   * 一键应用推荐加点（T3-2）
   *
   * 在现有分配基础上，将剩余点数按职业推荐列（RECOMMENDED_COLUMNS）逐点投入：
   * 按 tier 升序逐点尝试学习（learn 内部完成前置/层级/点数校验），
   * 多轮扫描直至点数耗尽或本轮无任何新投入。
   *
   * @returns 本次实际投入的点数
   */
  async function applyRecommendedBuild(): Promise<number> {
    if (!currentClassId.value) return 0;
    const cols = RECOMMENDED_COLUMNS[currentClassId.value as keyof typeof RECOMMENDED_COLUMNS];
    if (!cols) return 0;

    let applied = 0;
    // 外层轮次：低层点满后高层才可学，多轮扫描逐层推进；
    // 一轮内无任何新投入即终止，防止死循环
    for (let pass = 0; pass < 12 && availablePoints.value > 0; pass++) {
      let learnedThisPass = false;
      for (const col of cols) {
        for (const tree of talentTrees.value) {
          const candidates = tree.talents
            .filter(t => (t.col || 1) === col)
            .sort((a, b) => a.tier - b.tier);
          for (const talent of candidates) {
            if (availablePoints.value <= 0) break;
            if (await learn(talent.id)) {
              applied++;
              learnedThisPass = true;
            }
          }
        }
      }
      if (!learnedThisPass) break;
    }
    return applied;
  }

  // ==================== Action：取消学习天赋 ====================

  /**
   * 取消学习一级天赋（减点）
   *
   * 完整流程：
   * 1. 校验天赋当前等级 > 0
   * 2. 通过 unlearnTalent 纯函数更新分配状态
   * 3. 如果是 unlock_pet 效果且等级降到 0，需要回退宠物解锁
   *
   * @param talentId - 要取消的天赋 ID
   * @returns 是否取消成功
   */
  async function unlearn(talentId: string): Promise<boolean> {
    if (!currentClassId.value) return false;
    const currentRank = allocations.value[talentId] || 0;
    if (currentRank <= 0) return false;

    // P8-012 修复：取消前检查是否会导致后续行解锁降级
    if (!canUnlearn(talentId)) return false;

    allocations.value = unlearnTalent(allocations.value, talentId);

    // 如果 rank 降到 0 且天赋含 unlock_pet 效果，回退宠物解锁
    if ((allocations.value[talentId] || 0) === 0) {
      rollbackUnlockPetEffects(talentId);
    }

    // P14-301 修复：await 确保串行持久化
    await applyStatBonusesToCharacter();
    await syncAllocationsToCharacter();

    return true;
  }

  /**
   * 回退天赋的 unlock_pet 效果
   *
   * 当含 unlock_pet 效果的天赋等级降到 0 时，需要从宠物解锁列表中移除。
   * 实际宠物状态由战斗开始时从 effectSummary.unlockedPets 重新同步，
   * 此处仅影响非战斗状态下的即时反馈。
   *
   * @param talentId - 被取消的天赋 ID
   */
  function rollbackUnlockPetEffects(talentId: string): void {
    for (const petType of getUnlockPetTypes(talentId)) {
      // P3-172：通过回调注入替代直接 import usePetStore
      onPetLock?.(petType);
    }
  }

  // ==================== 查询方法 ====================

  /**
   * 检查天赋是否可以学习
   *
   * @param talentId - 天赋 ID
   * @returns 是否可学习
   */
  function canLearn(talentId: string): boolean {
    if (!currentClassId.value) return false;
    return canLearnTalent(
      talentId,
      currentClassId.value,
      allocations.value,
      availablePoints.value
    ).canLearn;
  }

  /**
   * 获取天赋不可学习的具体原因（T3-1：UI 锁定原因提示）
   *
   * @param talentId - 天赋 ID
   * @returns 可学习时为空字符串，否则为中文原因（如"没有可用的天赋点数"）
   */
  function getLearnReason(talentId: string): string {
    if (!currentClassId.value) return '请先选择角色';
    return canLearnTalent(
      talentId,
      currentClassId.value,
      allocations.value,
      availablePoints.value
    ).reason;
  }

  /**
   * 获取指定天赋的当前等级
   *
   * @param talentId - 天赋 ID
   * @returns 当前等级（0 表示未学习）
   */
  function getTalentRank(talentId: string): number {
    return allocations.value[talentId] || 0;
  }

  /**
   * 获取指定天赋树已投入的点数
   *
   * @param treeId - 天赋树 ID
   * @returns 已投入点数
   */
  function getTreeSpentPoints(treeId: string): number {
    const tree = talentTrees.value.find(t => t.id === treeId);
    if (!tree) return 0;
    return tree.talents.reduce(
      (sum, talent) => sum + (allocations.value[talent.id] || 0),
      0
    );
  }

  /**
   * 获取指定列（系）已投入的点数
   *
   * 合并为 1 棵树后，UI 仍需展示单系投入。按 talent.col 过滤统计。
   *
   * @param col - 列号（1/2/3）
   * @returns 该列已投入的总点数
   */
  function getColPoints(col: number): number {
    const tree = talentTrees.value[0];
    if (!tree) return 0;
    return getColSpentPoints(tree, col, allocations.value);
  }

  /**
   * 检查天赋是否可以取消学习
   *
   * @param talentId - 天赋 ID
   * @returns 是否可取消
   */
  function canUnlearn(talentId: string): boolean {
    if (!currentClassId.value) return false;
    if ((allocations.value[talentId] || 0) <= 0) return false;

    // P8-012 修复：检查取消后是否会导致后续行解锁降级
    // 模拟取消后状态，遍历所有已学习天赋，确认其所在行仍满足解锁要求
    const simulated = unlearnTalent(allocations.value, talentId);
    for (const tree of talentTrees.value) {
      for (const talent of tree.talents) {
        if ((simulated[talent.id] || 0) > 0 && !isTierUnlocked(talent, tree, simulated)) {
          return false;
        }
        // P10-004 修复：检查取消后是否导致其他已学天赋失去前置依赖
        if ((simulated[talent.id] || 0) > 0 && !meetsRequirements(talent, simulated)) {
          return false;
        }
      }
    }
    return true;
  }

  return {
    // 响应式状态
    allocations,
    currentClassId,
    currentLevel,
    // T3-2b：构筑预设
    presets,

    // 计算属性
    spentPoints,
    totalPoints,
    availablePoints,
    talentTrees,
    effectSummary,
    statBonuses,

    // 生命周期
    initialize,
    reset,
    updateLevel,

    // P3-172：宠物回调注入（GameBootstrap 调用）
    setPetCallbacks,
    // P10-042 修复：宠物回调清除（GameBootstrap dispose 调用）
    clearPetCallbacks,

    // 操作
    learn,
    unlearn,
    resetAllAllocations,
    // T3-3：洗点成本查询
    getResetCost,
    // T3-2：推荐加点
    applyRecommendedBuild,
    // T3-2b：构筑预设
    savePreset,
    applyPreset,
    removePreset,

    // 查询
    canLearn,
    getLearnReason,
    canUnlearn,
    getTalentRank,
    getTreeSpentPoints,
    getColPoints
  };
});
