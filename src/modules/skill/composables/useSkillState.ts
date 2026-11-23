/**
 * @fileoverview 技能模块状态层（P3-155 拆分自 store.ts）
 * @description 持有所有技能相关的响应式状态、计算属性、持久化逻辑和初始化流程。
 *              其他 composable（learning/casting/bar）通过此模块返回的 state 对象读写共享状态。
 * @module skill/composables
 */
import { ref, computed, shallowRef, triggerRef } from 'vue';
import type { Skill, SkillBar, SkillType, SkillSlotIndex } from '../types';
import { calculateTotalSkillPoints, calculateSpentSkillPoints, SKILL_RANK_RULES } from '../types';
import { skillsDbService } from '../db';
import { errorReporter } from '@/utils/errorReport';
import { eventBus, GameEvents } from '@/modules/bus';
import { useCharacterStore } from '@/modules/character';
// P21-042：解锁判据与施法侧同源，需要天赋 active_unlock 清单
import { useTalentStore } from '@/modules/character/talents';
import { isSkillUnlocked } from '../service';
import { useLogStore } from '@/modules/log';
import { generateLogId } from '@/modules/log';
import { useGameStore } from '@/modules/game';

/** 技能类型 → 中文名称映射表 */
const SKILL_TYPE_NAMES: Record<SkillType, string> = {
  physical_damage: '物理伤害',
  magic_damage: '魔法伤害',
  health_restore: '生命恢复',
  mana_restore: '法力恢复',
  buff: '增益',
  debuff: '减益'
};

export function useSkillState() {
  // ==================== 响应式状态 ====================

  const skills = ref<Skill[]>([]);
  const skillBar = ref<SkillBar>({ slots: [null, null, null, null] });
  const skillTemplates = shallowRef<Map<string, Skill>>(new Map());
  const monsterSkillTemplates = shallowRef<Map<string, Skill>>(new Map());
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);
  const isLoading = ref(false);
  const cooldowns = ref<Record<string, number>>({});
  /**
   * P15-401：模板缺失的已学技能 ID 集合（待解析）。
   *
   * 初始化时，char_skills 记录的已学 skillId 若在模板缓存中查不到
   * （职业模板缺失、数据损坏、模板被删等），不再静默丢弃，而是保留于此，
   * persist 时原样写回，避免"模板缺失场景下已学技能永久消失"。
   * 待模板补齐后，下一次 initialize 会将其解析为正常 Skill 并从本集合移除。
   */
  const pendingSkillIds = ref<string[]>([]);

  /**
   * P19-017：本次 initialize 读到的存档等级表（skillId → rank）原样快照。
   *
   * persist 的 skillRanks 只能从 `skills.value` 构造，而 pendingSkillIds 中的技能
   * （模板仍缺失）不在 `skills.value` 里 —— 整行覆盖写会把这些 ID 的等级一并丢掉，
   * 模板回归后按默认 1 恢复，`1+(N-1)×0.1` 的效果缩放与按 rank 计算的技能点双双回退。
   * 保留原快照供 persist 做字段级合并（pending ID 沿用存档原值）。
   */
  let persistedSkillRanks: Record<string, number> = {};

  /**
   * P15-410：本次 initialize 读到的存档职业（char_skills.currentClass）。
   *
   * 门禁依据：与实时 `characterStore.classId` 不一致时（角色数据尚未加载完成，classId
   * 会回退成默认 warrior；或数据漂移），persist 一律拒绝，避免把存档职业反写成默认职业
   * 并连带触发"技能被清空"的丢档链。null = 存档无职业记录（新角色/旧数据），不设门禁。
   */
  const persistedClass = ref<string | null>(null);

  // ==================== 计算属性 ====================

  /**
   * P21-042：解锁判据收口到 `service.isSkillUnlocked`（等级达标 **或** 天赋 active_unlock）。
   *
   * 修前这里只看 `unlockLevel`，而施法侧（`castSkill` / `canUseSkill`）早已承认天赋解锁，
   * 于是同一个技能会「施得出来，却进不了已解锁列表、也装不上技能栏」。
   * 天赋清单与施法侧同取 `talentStore.effectSummary.unlockedSkills`。
   */
  function unlockContext() {
    return {
      level: useCharacterStore().level,
      talentUnlockedIds: useTalentStore().effectSummary.unlockedSkills,
    };
  }

  const unlockedSkills = computed(() =>
    skills.value.filter(s => isSkillUnlocked(s, unlockContext()))
  );

  // 与 unlockedSkills 用同一判据取反，两列表恒互补（不会出现既不在解锁也不在锁定的技能）
  const lockedSkills = computed(() =>
    skills.value.filter(s => !isSkillUnlocked(s, unlockContext()))
  );

  const equippedSkills = computed(() => {
    return skillBar.value.slots.map(skillId => {
      if (!skillId) return null;
      return skills.value.find(s => s.id === skillId) || null;
    });
  });

  const skillBarSlots = computed(() => {
    return skillBar.value.slots.map((skillId, index) => {
      const skill = skillId ? skills.value.find(s => s.id === skillId) : null;
      return { index: index as SkillSlotIndex, skillId, skill, isEmpty: !skillId };
    });
  });

  const skillCountByType = computed(() => {
    const counts: Record<SkillType, number> = {
      physical_damage: 0, magic_damage: 0, health_restore: 0,
      mana_restore: 0, buff: 0, debuff: 0
    };
    skills.value.forEach(skill => { counts[skill.type]++; });
    return counts;
  });

  /**
   * P17-010：剩余技能点 = 角色等级派生的总点数 - 已投入（各技能 rank-1 之和）。
   * 与天赋点同口径（calculateTotalTalentPoints - calculateSpentPoints），点数不单独持久化。
   */
  const availableSkillPoints = computed(() => {
    const characterStore = useCharacterStore();
    return calculateTotalSkillPoints(characterStore.level) - calculateSpentSkillPoints(skills.value);
  });

  // ==================== 持久化 ====================

  /**
   * P15-421：本次 initialize 归属的角色 ID（写入目标的校验基准）
   *
   * persist 的写入目标取自 `gameStore.currentCharacterId`（回退 characterStore），
   * 与 initialize 的入参原先没有任何一致性校验；角色切换或加载失败的窗口里，
   * 上一角色的内存状态可能被写进新角色的存档。null = 尚未 initialize（不设门禁）。
   */
  let initializedCharacterId: string | null = null;

  /**
   * P15-421：两类角色归属异常各只上报一次
   *
   * persist 由装备/学习/冷却等多处高频触发，不去重会在异常持续存在时刷屏。
   */
  let noCharacterReported = false;
  let ownerDriftReported = false;

  /**
   * P15-424：initialize 的代际号（写法同 config/cache.ts、item-template/cache.ts 的缓存代际号）
   *
   * CombatPopup 与 SkillsPopup 会并发调用 initialize，两条链各自 await DB 后回写，
   * 后完成的旧结果会覆盖先完成的新结果（技能栏退回旧存档）。每次启动 initialize 时自增，
   * await 之后发现代际号已变即说明本次读的是失效前的旧快照 → 丢弃本次全部回写。
   */
  let initGeneration = 0;

  async function persist(): Promise<void> {
    const characterStore = useCharacterStore();
    const charId = currentCharacterId.value || characterStore.getCharacterId();
    if (!charId) {
      // P15-421 修复：无当前角色时原先静默 return，UI 与 DB 无声脱节、事后无从排查。
      if (!noCharacterReported) {
        noCharacterReported = true;
        errorReporter.report(new Error('技能数据未持久化：无当前角色'), 'manual', {
          context: 'persist 无当前角色，已跳过写入（内存与 DB 状态可能不一致）',
          skillCount: skills.value.length,
        });
      }
      return;
    }

    // P15-421 修复：写入目标与 initialize 归属角色不一致时上报。
    // 只报不阻断 —— 此刻无法判定哪个角色才是正确归属，阻断会连带丢掉正常更新。
    if (initializedCharacterId !== null && charId !== initializedCharacterId) {
      if (!ownerDriftReported) {
        ownerDriftReported = true;
        errorReporter.report(
          new Error(`技能持久化角色不一致：写入目标 ${charId}，initialize 归属 ${initializedCharacterId}`),
          'manual',
          {
            context: 'persist 写入目标与 initialize 归属角色不一致，已放行但记录上报',
            characterId: charId,
            initializedCharacterId,
          },
        );
      }
    }

    // P15-410 修复：存档职业与实时职业不一致时拒绝持久化并上报。
    // 角色数据加载失败的窗口里 characterStore.classId 会回退成默认 warrior，
    // 若照常写入会把存档职业反写成 warrior，下一次加载按 warrior 解析技能 → 技能"消失"。
    if (persistedClass.value !== null && persistedClass.value !== characterStore.classId) {
      errorReporter.report(
        new Error(`技能持久化被拒绝：存档职业 ${persistedClass.value} 与当前职业 ${characterStore.classId} 不一致`),
        'manual',
        {
          context: 'persist 在职业不一致时被拒绝（避免反写存档职业导致技能丢失）',
          characterId: charId,
          persistedClass: persistedClass.value,
          realtimeClass: characterStore.classId,
        },
      );
      return;
    }

    try {
      // P15-401 修复：以"内存现状"覆盖 DB 前，必须并入 pendingSkillIds（模板仍缺失的已学 ID），
      // 否则模板缺失场景下这些已学技能会被静默写丢、永久消失。Set 去重避免与已解析技能重复。
      const skillIds = Array.from(
        new Set([...skills.value.map(s => s.id), ...pendingSkillIds.value])
      );
      // P17-010：技能等级随存档持久化（skillId → rank；rank 1 也显式写入，语义完整）
      const skillRanks: Record<string, number> = {};
      for (const s of skills.value) {
        skillRanks[s.id] = s.rank ?? 1;
      }
      // P19-017 修复：pending 条目（模板仍缺失的已学 ID）不在 skills.value 中，
      // 若只从 skills 构造等级表，整行覆盖写会把它们的 rank 一并丢弃（模板回归后等级
      // 静默重置为 1）。与 initialize 读到的存档等级表做字段级合并，pending ID 沿用原值。
      for (const pendingId of pendingSkillIds.value) {
        if (skillRanks[pendingId] === undefined && persistedSkillRanks[pendingId] !== undefined) {
          skillRanks[pendingId] = persistedSkillRanks[pendingId];
        }
      }
      await skillsDbService.saveSkillsData({
        characterId: charId,
        skills: skillIds,
        skillBar: skillBar.value,
        currentClass: characterStore.classId,
        updatedAt: Date.now(),
        skillRanks
      });
      // P15-410：写入成功后同步门禁基准，后续 persist 基于最新存档职业判定
      persistedClass.value = characterStore.classId;
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: '技能数据持久化失败，UI 与 DB 状态可能不一致',
        characterId: charId, skillCount: skills.value.length,
      });
    }
  }

  // ==================== 日志辅助 ====================

  function logSkillLearned(skill: Skill): void {
    // P17-029：载荷瘦身——只发标识与展示名称，不再携带完整 Skill
    eventBus.emit(GameEvents.SKILL_LEARNED, { skillId: skill.id, skillName: skill.name });
    useLogStore().addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'skill',
      message: `学会了新技能：${skill.name}！`, icon: 'game-icons:spell-book'
    });
  }

  // ==================== 模板加载 ====================

  async function loadTemplatesTo(
    templateMap: typeof skillTemplates,
    fetcher: () => Promise<Skill[]>
  ): Promise<void> {
    const templates = await fetcher();
    const newMap = new Map<string, Skill>();
    templates.forEach(skill => newMap.set(skill.id, skill));
    templateMap.value = newMap;
  }

  async function loadTemplatesForClass(classId: string): Promise<void> {
    if (!classId) {
      skillTemplates.value = new Map();
      return;
    }
    await loadTemplatesTo(skillTemplates, () => skillsDbService.getSkillTemplatesByClass(classId));
  }

  async function loadMonsterSkillTemplates(): Promise<void> {
    await loadTemplatesTo(monsterSkillTemplates, () => skillsDbService.getMonsterSkillTemplates());
  }

  // ==================== 初始化 ====================

  async function initialize(characterId?: string): Promise<void> {
    // P15-424：启动即占据新一代际，早于本次发起的在途 initialize 完成后会被判定为过期
    const generation = ++initGeneration;
    isLoading.value = true;
    try {
      const characterStore = useCharacterStore();
      const charId = characterId || characterStore.getCharacterId();
      if (!charId) {
        return;
      }

      // P15-421 修复：记录本次加载归属的角色，persist 用它校验写入目标是否仍属于同一角色；
      // 同时给新的一轮加载发放一次上报额度（去重仅在同一轮内生效）。
      initializedCharacterId = charId;
      noCharacterReported = false;
      ownerDriftReported = false;

      // P15-410 修复：先读存档技能数据，再决定用哪个职业加载模板。
      // 原实现先按实时 classId 加载模板（角色未加载完时默认 warrior），
      // 存档职业为其他职业时会加载到错误职业的模板。
      const data = await skillsDbService.getSkillsData(charId);
      // P15-424 修复：await 期间已有新的 initialize 启动 → 本次读到的属于失效前的旧快照，
      // 丢弃全部回写（含 persistedClass 门禁基准），由最新那一次负责写回内存。
      if (generation !== initGeneration) return;
      const classFromSave = data.currentClass ?? null;
      persistedClass.value = classFromSave;

      const realtimeClassId = characterStore.classId;
      const isClassDrift = classFromSave !== null && classFromSave !== realtimeClassId;
      if (isClassDrift) {
        // 模板按存档职业加载（只读展示），persist 门禁同时生效，避免用默认职业反写存档
        errorReporter.report(
          new Error(`技能职业不一致：存档 ${classFromSave} 与当前 ${realtimeClassId}`),
          'manual',
          {
            context: 'initialize 检测到存档职业与当前职业不一致，模板按存档职业加载且持久化已封锁',
            characterId: charId,
            persistedClass: classFromSave,
            realtimeClass: realtimeClassId,
          },
        );
      }
      await loadTemplatesForClass(isClassDrift ? classFromSave : realtimeClassId);
      await loadMonsterSkillTemplates();

      // P15-424 修复：模板加载也跨 await，过期快照不得覆盖最新一次的读档结果
      if (generation !== initGeneration) return;

      skillBar.value = data.skillBar;

      // P15-401 修复：模板缺失的已学 skillId 不得静默丢弃。
      // 解析成功的进入 skills；解析失败的保留进 pendingSkillIds（persist 原样写回，模板补齐后自愈）。
      // skillBar 中对 pendingSkillIds 的引用作为占位槽保留，不清理，待模板回归后自然恢复。
      const resolved = data.skills
        .map(id => skillTemplates.value.get(id))
        .filter((s): s is Skill => s !== undefined);
      const resolvedIds = new Set(resolved.map(s => s.id));
      const missing = data.skills.filter(id => !resolvedIds.has(id));
      pendingSkillIds.value = missing;
      // P17-010：恢复技能等级。必须浅拷贝模板对象——直接引用模板并写 rank 会污染模板缓存
      const rankMap = data.skillRanks ?? {};
      // P19-017：留存存档等级表快照，供 persist 为 pending 条目回填原等级
      persistedSkillRanks = { ...rankMap };
      skills.value = resolved.map(s => {
        const raw = rankMap[s.id];
        const rank = typeof raw === 'number' && Number.isFinite(raw)
          ? Math.min(SKILL_RANK_RULES.maxRank, Math.max(1, Math.floor(raw)))
          : 1;
        return { ...s, rank };
      });

      if (missing.length > 0) {
        errorReporter.report(
          new Error(`技能模板缺失：${missing.join(', ')}`),
          'manual',
          { context: '已学技能模板缺失，已保留 ID 待解析但未载为可施放技能', characterId: charId, missingSkillIds: missing },
        );
      }
    } finally {
      // P8-202 修复：无论 DB 读取成功或失败，finally 确保 isLoading 复位，避免永久 loading
      // P15-424：只有最新一代负责复位，过期分支不得提前清掉在途加载的 loading 态
      if (generation === initGeneration) isLoading.value = false;
    }
  }

  // ==================== 查询 ====================

  function getSkill(skillId: string): Skill | null {
    return skills.value.find(s => s.id === skillId)
      || skillTemplates.value.get(skillId)
      || monsterSkillTemplates.value.get(skillId)
      || null;
  }

  function getAvailableSkills(): Skill[] {
    return unlockedSkills.value;
  }

  function getSkillsByType(type: SkillType): Skill[] {
    return skills.value.filter(s => s.type === type);
  }

  // ==================== 模板管理 ====================

  async function addSkillTemplate(skill: Skill): Promise<void> {
    skillTemplates.value.set(skill.id, skill);
    triggerRef(skillTemplates);
    // P8-203 修复：捕获 DB 写入失败，记录错误但不回滚内存（保持简单）
    try {
      await skillsDbService.saveSkillTemplate(skill);
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: 'addSkillTemplate DB 写入失败，UI 与 DB 状态可能不一致',
        skillId: skill.id,
      });
    }
  }

  async function removeSkillTemplate(skillId: string): Promise<void> {
    skillTemplates.value.delete(skillId);
    triggerRef(skillTemplates);
    // P8-203 修复：捕获 DB 写入失败，记录错误但不回滚内存（保持简单）
    try {
      await skillsDbService.deleteSkillTemplate(skillId);
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: 'removeSkillTemplate DB 写入失败，UI 与 DB 状态可能不一致',
        skillId,
      });
    }
  }

  async function getSkillTemplatesByClass(classId: string): Promise<Skill[]> {
    return await skillsDbService.getSkillTemplatesByClass(classId);
  }

  // ==================== 重置 ====================

  async function reset(): Promise<void> {
    skills.value = [];
    skillBar.value = { slots: [null, null, null, null] };
    skillTemplates.value = new Map();
    monsterSkillTemplates.value = new Map();
    cooldowns.value = {};
    // P19-017：清空存档等级表快照，避免把上一角色的 pending 等级合并进新角色存档
    persistedSkillRanks = {};
    // P15-410：清空职业门禁基准，避免残留上一次角色的判定结果
    persistedClass.value = null;
    // P15-421：清空归属基准与去重标记，避免残留上一次角色的判定结果
    initializedCharacterId = null;
    noCharacterReported = false;
    ownerDriftReported = false;
    // P15-424：递增代际号（同缓存 invalidate 语义），使 reset 前发起的在途 initialize
    // 完成后判定为过期，不再把已清空的内存状态重新填回去
    initGeneration++;
    // P9-084 修复：reset 不持久化空数据，避免覆盖有效存档
    // reset 仅清空内存状态，下次 initialize 时从 DB 重新加载
  }

  // ==================== 冷却管理 ====================

  function tickCooldowns(): void {
    // P15-400 语义说明：cooldowns 存储的是"施法时写入的 N+1 内部值"，本函数在玩家自身回合
    // 开始时递减，归零即删除。配合施法侧写入 N+1，恰好完整封锁 N 个自身回合（见 useSkillCasting）。
    const newCooldowns: Record<string, number> = {};
    for (const key of Object.keys(cooldowns.value)) {
      const remaining = cooldowns.value[key];
      if (remaining > 0) {
        const next = remaining - 1;
        // P8-201 修复：仅保留 next>0 的键写回，删除 else 分支（不再保留 remaining<=0 的键）
        if (next > 0) newCooldowns[key] = next;
      }
    }
    cooldowns.value = newCooldowns;
  }

  function resetCooldowns(): void {
    cooldowns.value = {};
  }

  function isOnCooldown(skillId: string): boolean {
    return (cooldowns.value[skillId] || 0) > 0;
  }

  function getCooldownRemaining(skillId: string): number {
    return cooldowns.value[skillId] || 0;
  }

  return {
    // 状态
    skills, skillBar, skillTemplates, monsterSkillTemplates,
    currentCharacterId, isLoading, cooldowns, pendingSkillIds,
    // 计算属性
    unlockedSkills, lockedSkills, equippedSkills, skillBarSlots, skillCountByType,
    // P17-010：剩余技能点
    availableSkillPoints,
    // 持久化 & 日志
    persist, logSkillLearned,
    // 模板加载
    loadTemplatesForClass, loadMonsterSkillTemplates, getSkillTemplatesByClass,
    addSkillTemplate, removeSkillTemplate,
    // 初始化 & 重置
    initialize, reset,
    // 查询
    getSkill, getAvailableSkills, getSkillsByType,
    // 冷却
    tickCooldowns, resetCooldowns, isOnCooldown, getCooldownRemaining,
    // 常量
    SKILL_TYPE_NAMES,
  };
}

export type SkillState = ReturnType<typeof useSkillState>;
