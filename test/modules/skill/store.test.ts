/**
 * @fileoverview 技能模块 Pinia Store 单元测试
 *
 * 覆盖 useSkillStore 的：
 * 1. State 初始值（skills/skillBar/skillTemplates/monsterSkillTemplates/
 *    currentCharacterId/isLoading/cooldowns 均为初始值）
 * 2. Getters：
 *    - unlockedSkills / lockedSkills（按 characterStore.level 过滤）
 *    - equippedSkills（skillBar.slots → Skill 对象映射，空槽返回 null）
 *    - skillBarSlots（带 index/skillId/skill/isEmpty 详情）
 *    - skillCountByType（按 SkillType 统计，包含全部 6 个键）
 * 3. Actions：
 *    - initialize（charId 空短路 / 加载模板 + 怪物模板 + char_skills / ID 还原 / checkLevelUnlocks(false)）
 *    - learnSkill（模板不存在 / canLearnSkill 失败 / 成功学习自动装备空槽 + persist + emit + 日志）
 *    - castSkill（技能不存在 / 法力不足 / 冷却中 / physical/magic_damage / health_restore /
 *      mana_restore / buff/debuff / emit SKILL_CAST + 日志 / 冷却记录）
 *    - equipSkill（无效槽位 / 模板不存在 / 等级不足 / 已学装备 / 从模板添加并装备）
 *    - unequipSkill（未装备返回 false / 成功置 null）
 *    - swapSkills（相同槽位 / 成功交换）
 *    - 查询方法（getSkill 三级回退 / getAvailableSkills / getSkillsByType / canUseSkill 综合校验）
 *    - loadTemplatesForClass（classId 空短路 / 成功清空旧缓存并填充新 Map）
 *    - loadMonsterSkillTemplates（清空旧缓存并填充新 Map）
 *    - checkLevelUnlocks（shouldAutoEquip=false / true / 无新技能不 persist）
 *    - addSkillTemplate / removeSkillTemplate（同时更新内存缓存和 DB）
 *    - 冷却管理（tickCooldowns 减 1 到 0 删除 / isOnCooldown / getCooldownRemaining）
 *    - reset（清空全部状态 + persist）
 *    - P15-410：存档职业与实时职业漂移 → 模板按存档职业加载 + persist 拒绝并上报
 *    - P15-411：setSkillResourceChecker 注入的回调透传给 canCastSkill 的 hasEnoughResource
 *    - P15-413：技能栏不变量（重复装备拒绝 / 越界索引拒绝 / 脏数据同 ID 双槽只清首个）
 *    - P15-421：persist 无当前角色补上报 + 写入目标与 initialize 归属角色不一致上报
 *    - P15-423：castSkill 补 unlockLevel 门禁（程序路径不得越级施放）
 *    - P15-424：initialize 代际号互斥（并发读档时旧结果不回写 skillBar）
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - skillsDbService 全量 mock。
 *  - skill service 纯函数（calculateSkillDamage/calculateBuffValue/canLearnSkill/
 *    validateSkillBarSlot/canCastSkill）mock 返回可控结果。
 *  - character/log store stub；generateLogId mock。
 *  - eventBus 使用真实实现，通过 eventBus.on 注册 spy 断言 emit，beforeEach 调用 clearAll。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestPinia } from '../../utils/setup';
import { eventBus, GameEvents } from '@/modules/bus';
import type { Skill, SkillType, SkillBar, SkillSlotIndex, SkillsData } from '@/modules/skill/types';
import { SKILL_RANK_RULES } from '@/modules/skill/types';
import type { Character, Stats } from '@/modules/character/types';

// ==================== vi.hoisted：跨 store stub 持有对象 ====================
const mocks = vi.hoisted(() => ({
  characterStore: {
    level: 1,
    classId: 'warrior' as const,
    effectiveStats: {
      str: 10,
      dex: 10,
      con: 10,
      int: 10,
      wis: 10,
      cha: 10,
    } as Stats,
    getCharacterData: vi.fn(() => ({ mana: 100 }) as Partial<Character>),
    getCharacterId: vi.fn(() => 'char_1'),
    changeMp: vi.fn().mockResolvedValue(undefined),
    receiveHeal: vi.fn().mockResolvedValue(undefined),
  },
  logStore: {
    addLogEntry: vi.fn(),
  },
  // P3-153：skill currentCharacterId 改为 gameStore 只读 computed 代理，
  // 测试通过 mocks.gameStore.currentCharacterId 控制持久化触发条件
  gameStore: {
    currentCharacterId: null as string | null,
  },
  // P21-042：解锁判据要读天赋 active_unlock 清单。默认空清单与收口前真实 talentStore
  // （configCache 未加载 → effectSummary 全默认）同语义，个别用例临时改写并复位。
  talentStore: {
    effectSummary: {
      unlockedSkills: [] as string[],
      resourceCostReduction: 0,
      cooldownReduction: 0,
    },
  },
}));

// ==================== Mock：skill db ====================
vi.mock('@/modules/skill/db', () => ({
  skillsDbService: {
    saveSkillsData: vi.fn().mockResolvedValue(undefined),
    getSkillsData: vi.fn().mockResolvedValue({
      characterId: 'char_1',
      skills: [],
      skillBar: { slots: [null, null, null, null] },
      currentClass: null,
      updatedAt: 0,
    }),
    deleteSkillsData: vi.fn().mockResolvedValue(undefined),
    saveSkillTemplate: vi.fn().mockResolvedValue(undefined),
    getSkillTemplate: vi.fn().mockResolvedValue(null),
    getAllSkillTemplates: vi.fn().mockResolvedValue([]),
    getSkillTemplatesByClass: vi.fn().mockResolvedValue([]),
    getMonsterSkillTemplates: vi.fn().mockResolvedValue([]),
    deleteSkillTemplate: vi.fn().mockResolvedValue(undefined),
  },
}));

// ==================== Mock：skill service 纯函数 ====================
vi.mock('@/modules/skill/service', () => ({
  calculateSkillDamage: vi.fn(() => 50),
  calculateBuffValue: vi.fn(() => 20),
  canLearnSkill: vi.fn(() => true),
  validateSkillBarSlot: vi.fn((slot: number) => slot >= 0 && slot <= 3),
  canCastSkill: vi.fn(() => ({ canCast: true, reason: '' })),
  isSkillEquipped: vi.fn((bar: SkillBar, skillId: string) => bar.slots.includes(skillId)),
  // P21-042：解锁判据单源，桩实现与真实实现同语义（等级达标 或 天赋 active_unlock 清单命中）
  isSkillUnlocked: vi.fn((
    skill: { id: string; unlockLevel: number },
    ctx: { level: number; talentUnlockedIds: readonly string[] }
  ) => skill.unlockLevel <= ctx.level || ctx.talentUnlockedIds.includes(skill.id)),
  // P20-035②：内置冷却规则本身在 service.test.ts 用真实现覆盖，
  // 这里只保留同款形状，供 store 层断言"冷却写入是否发生 + 写入值"
  getSkillCooldown: vi.fn((skill: { cooldown?: number; type?: string }) => {
    const configured = skill.cooldown ?? 0;
    if (configured > 0) return configured;
    return skill.type === 'health_restore' ? 1 : 0;
  }),
}));

// ==================== Mock：log service ====================
vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log_test_1'),
}));

// ==================== Mock：跨 store 依赖 ====================
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => mocks.characterStore,
}));
vi.mock('@/modules/log/store', () => ({
  useLogStore: () => mocks.logStore,
}));
// P3-153：mock useGameStore，currentCharacterId 由 mocks.gameStore 控制
vi.mock('@/modules/game', () => ({
  useGameStore: () => mocks.gameStore,
}));
// P21-042：unlockedSkills / canEquipSkill / castSkill / canUseSkill 四侧统一读天赋解锁清单。
// effectSummary 以真实 `createEmptyEffectSummary()` 为底再叠加可控字段，
// 避免桩缺字段（skillEnhancements / procs 等）让 castSkill 在读到 undefined 的数组上 filter。
vi.mock('@/modules/character/talents', async () => {
  const { createEmptyEffectSummary } = await import('@/modules/character/talents/service');
  return {
    useTalentStore: () => ({
      ...mocks.talentStore,
      effectSummary: { ...createEmptyEffectSummary(), ...mocks.talentStore.effectSummary },
    }),
  };
});

// ==================== 取出 spy 引用 ====================
import { skillsDbService } from '@/modules/skill/db';
import {
  calculateSkillDamage,
  calculateBuffValue,
  canLearnSkill,
  validateSkillBarSlot,
  canCastSkill,
} from '@/modules/skill/service';
import { useSkillStore } from '@/modules/skill/store';
// P15-410：职业漂移与 persist 拒绝通过 errorReporter 上报，spy 真实单例断言上报内容
import { errorReporter } from '@/utils/errorReport';
// P15-411：战斗侧注入资源判定回调的入口（真实实现，与 store 内 casting 共享同一模块态）
import { setSkillResourceChecker } from '@/modules/skill/composables/useSkillCasting';

// ==================== 测试数据构造 helper ====================

function makeSkill(o: Partial<Skill> = {}): Skill {
  return {
    id: 'skill_001',
    name: '测试技能',
    icon: 'game-icons:sword-brandish',
    description: '测试用技能',
    mpCost: 10,
    type: 'physical_damage',
    effect: { type: 'physical_damage', value: 30 },
    unlockLevel: 1,
    cooldown: 0,
    ...o,
  };
}

function makeStats(o: Partial<Stats> = {}): Stats {
  return {
    str: 10,
    dex: 10,
    con: 10,
    int: 10,
    wis: 10,
    cha: 10,
    ...o,
  };
}

/** 构造一个全空的 SkillBar */
function emptySkillBar(): SkillBar {
  return { slots: [null, null, null, null] };
}

// ==================== 测试用例 ====================

describe('useSkillStore - 技能 Store', () => {
  beforeEach(() => {
    createTestPinia();
    vi.clearAllMocks();
    eventBus.clearAll();
    // 重置 characterStore stub 默认值
    mocks.characterStore.level = 1;
    mocks.characterStore.classId = 'warrior';
    mocks.characterStore.effectiveStats = makeStats();
    mocks.characterStore.getCharacterData.mockReturnValue({ mana: 100 } as Partial<Character>);
    mocks.characterStore.getCharacterId.mockReturnValue('char_1');
    mocks.characterStore.changeMp.mockResolvedValue(undefined);
    mocks.characterStore.receiveHeal.mockResolvedValue(undefined);
    // P3-153：重置 gameStore.currentCharacterId（默认未登录状态）
    mocks.gameStore.currentCharacterId = null;
    // 重置 db service 默认返回值（确保 once-mock 不受前次测试残留影响）
    vi.mocked(skillsDbService.saveSkillsData).mockResolvedValue(undefined);
    vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
      characterId: 'char_1',
      skills: [],
      skillBar: emptySkillBar(),
      currentClass: null,
      updatedAt: 0,
    });
    vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([]);
    vi.mocked(skillsDbService.getMonsterSkillTemplates).mockResolvedValue([]);
    vi.mocked(skillsDbService.saveSkillTemplate).mockResolvedValue(undefined);
    vi.mocked(skillsDbService.deleteSkillTemplate).mockResolvedValue(undefined);
    // 重置 service 纯函数默认返回值
    vi.mocked(calculateSkillDamage).mockReturnValue(50);
    vi.mocked(calculateBuffValue).mockReturnValue(20);
    vi.mocked(canLearnSkill).mockReturnValue(true);
    vi.mocked(validateSkillBarSlot).mockImplementation((slot: number) => slot >= 0 && slot <= 3);
    vi.mocked(canCastSkill).mockReturnValue({ canCast: true, reason: '' });
    // P15-411：清除上一个用例可能残留的资源判定注入，避免跨用例污染 canCastSkill 参数断言
    setSkillResourceChecker(null);
  });

  // -------------------- State 初始值 --------------------
  describe('State 初始值', () => {
    it('skills 初始为空数组，skillBar.slots 全为 null', () => {
      const store = useSkillStore();
      expect(store.skills).toEqual([]);
      expect(store.skillBar.slots).toEqual([null, null, null, null]);
    });

    it('skillTemplates/monsterSkillTemplates 初始为空 Map，cooldowns 初始为空对象', () => {
      const store = useSkillStore();
      expect(store.skillTemplates.size).toBe(0);
      expect(store.monsterSkillTemplates.size).toBe(0);
      expect(store.cooldowns).toEqual({});
    });

    it('currentCharacterId 初始为 null，isLoading 初始为 false', () => {
      const store = useSkillStore();
      expect(store.currentCharacterId).toBeNull();
      expect(store.isLoading).toBe(false);
    });
  });

  // -------------------- Getters --------------------
  describe('Getters', () => {
    it('unlockedSkills：返回 unlockLevel <= characterStore.level 的技能', () => {
      const store = useSkillStore();
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const s2 = makeSkill({ id: 's2', unlockLevel: 5 });
      store.$patch({ skills: [s1, s2] });
      mocks.characterStore.level = 3;
      expect(store.unlockedSkills).toEqual([s1]);
    });

    it('lockedSkills：返回 unlockLevel > characterStore.level 的技能', () => {
      const store = useSkillStore();
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const s2 = makeSkill({ id: 's2', unlockLevel: 5 });
      store.$patch({ skills: [s1, s2] });
      mocks.characterStore.level = 3;
      expect(store.lockedSkills).toEqual([s2]);
    });

    // P21-042：展示侧原先只看 unlockLevel，不认天赋 active_unlock，
    // 于是施法侧承认的技能在解锁列表里「查无此人」。两侧现共用 isSkillUnlocked，
    // 两列表由同一判据取反，恒互补。
    it('unlockedSkills / lockedSkills：天赋 active_unlock 解锁的技能不算锁定（P21-042）', () => {
      const store = useSkillStore();
      const s1 = makeSkill({ id: 's1', unlockLevel: 10 });
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 1;
      mocks.talentStore.effectSummary.unlockedSkills = ['s1'];
      try {
        expect(store.unlockedSkills).toEqual([s1]);
        expect(store.lockedSkills).toEqual([]);
      } finally {
        mocks.talentStore.effectSummary.unlockedSkills = [];
      }
    });

    it('equippedSkills：通过 skillBar.slots 映射 Skill 对象，空槽返回 null，未找到也返回 null', () => {
      const store = useSkillStore();
      const s1 = makeSkill({ id: 's1' });
      store.$patch({
        skills: [s1],
        skillBar: { slots: ['s1', null, 'unknown', null] },
      });
      expect(store.equippedSkills).toEqual([s1, null, null, null]);
    });

    it('skillBarSlots：返回带 index/skillId/skill/isEmpty 的详情数组', () => {
      const store = useSkillStore();
      const s1 = makeSkill({ id: 's1' });
      store.$patch({
        skills: [s1],
        skillBar: { slots: ['s1', null, null, null] },
      });
      const slots = store.skillBarSlots;
      expect(slots[0]).toEqual({
        index: 0,
        skillId: 's1',
        skill: s1,
        isEmpty: false,
      });
      expect(slots[1]).toEqual({
        index: 1,
        skillId: null,
        skill: null,
        isEmpty: true,
      });
    });

    it('skillCountByType：按类型统计，包含全部 6 个 SkillType 键', () => {
      const store = useSkillStore();
      store.$patch({
        skills: [
          makeSkill({ id: 's1', type: 'physical_damage' }),
          makeSkill({ id: 's2', type: 'physical_damage' }),
          makeSkill({ id: 's3', type: 'health_restore' }),
          makeSkill({ id: 's4', type: 'buff' }),
        ],
      });
      const counts = store.skillCountByType;
      expect(counts.physical_damage).toBe(2);
      expect(counts.magic_damage).toBe(0);
      expect(counts.health_restore).toBe(1);
      expect(counts.mana_restore).toBe(0);
      expect(counts.buff).toBe(1);
      expect(counts.debuff).toBe(0);
    });
  });

  // -------------------- Actions：initialize --------------------
  describe('Actions：initialize', () => {
    it('charId 为空（且 characterStore.getCharacterId 返回 null）时直接返回，不加载', async () => {
      mocks.characterStore.getCharacterId.mockReturnValue(null);
      const store = useSkillStore();
      await store.initialize();
      expect(store.isLoading).toBe(false);
      expect(skillsDbService.getSkillsData).not.toHaveBeenCalled();
    });

    it('成功初始化：加载模板 → 怪物模板 → char_skills → 还原 skills → checkLevelUnlocks(false)', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const monsterSkill = makeSkill({ id: 'm1', unlockLevel: 1 });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      vi.mocked(skillsDbService.getMonsterSkillTemplates).mockResolvedValue([monsterSkill]);
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1'],
        skillBar: { slots: ['s1', null, null, null] },
        currentClass: 'warrior',
        updatedAt: 100,
      });

      const store = useSkillStore();
      // P3-153：currentCharacterId 为 gameStore 只读 computed 代理，需在 initialize 前设置
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');

      expect(store.currentCharacterId).toBe('char_1');
      expect(store.skillTemplates.size).toBe(1);
      expect(store.skillTemplates.get('s1')).toEqual(s1);
      expect(store.monsterSkillTemplates.size).toBe(1);
      expect(store.monsterSkillTemplates.get('m1')).toEqual(monsterSkill);
      // P17-010：还原的已学技能携带 rank（无 skillRanks 记录时为 1）
      expect(store.skills).toEqual([{ ...s1, rank: 1 }]);
      expect(store.skillBar.slots).toEqual(['s1', null, null, null]);
      expect(store.isLoading).toBe(false);
    });

    it('P15-401：data.skills 中模板缺失的 ID 不再静默丢弃，保留进 pendingSkillIds', async () => {
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1', 'unknown_id'],
        skillBar: { slots: ['unknown_id', null, null, null] },
        currentClass: 'warrior',
        updatedAt: 0,
      });

      const store = useSkillStore();
      // P3-153：currentCharacterId 为 gameStore 只读 computed 代理，需在 initialize 前设置
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');

      // 已解析技能正常载入（P17-010：携带默认 rank 1）
      expect(store.skills).toEqual([{ ...s1, rank: 1 }]);
      // 模板缺失的已学 ID 保留进 pendingSkillIds，不丢失
      expect(Array.from(store.pendingSkillIds)).toEqual(['unknown_id']);
      // skillBar 中的幽灵槽作为占位保留，不被清理
      expect(store.skillBar.slots).toEqual(['unknown_id', null, null, null]);
    });

    it('P15-401：persist 时 pendingSkillIds 原样并入，模板缺失的已学技能不被写丢', async () => {
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1', 'unknown_id'],
        skillBar: emptySkillBar(),
        currentClass: 'warrior',
        updatedAt: 0,
      });

      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');

      // 触发任一 persist（learnSkill 内部会 persist）
      const s2 = makeSkill({ id: 's2', name: '新技能' });
      store.skillTemplates.set('s2', s2);
      await store.learnSkill('s2');

      // 最近一次 saveSkillsData 写入的 skills 应同时含已解析技能与仍缺失的 pendingSkillIds
      const saveCalls = vi.mocked(skillsDbService.saveSkillsData).mock.calls;
      const savedSkills = saveCalls[saveCalls.length - 1][0].skills;
      expect(savedSkills).toContain('s1');
      expect(savedSkills).toContain('s2');
      expect(savedSkills).toContain('unknown_id');
    });

    it('P19-017：pending 条目的 rank 在整行覆盖写中不丢失（与存档 rankMap 字段级合并）', async () => {
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1', 'ghost'],
        skillBar: emptySkillBar(),
        currentClass: 'warrior',
        updatedAt: 0,
        // ghost 模板缺失进入 pendingSkillIds，其 rank 3 不在 skills.value 中
        skillRanks: { s1: 1, ghost: 3 },
      });

      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');

      // 触发 persist
      const s2 = makeSkill({ id: 's2', name: '新技能' });
      store.skillTemplates.set('s2', s2);
      await store.learnSkill('s2');

      const saveCalls = vi.mocked(skillsDbService.saveSkillsData).mock.calls;
      const saved = saveCalls[saveCalls.length - 1][0];
      // pending ID 仍写回 skills，且等级表保留其原 rank 3（不被整行覆盖丢弃）
      expect(saved.skills).toContain('ghost');
      expect(saved.skillRanks).toEqual({ s1: 1, s2: 1, ghost: 3 });
    });

    it('P19-017：已学技能升级后的 rank 以内存为准覆盖存档快照（pending 合并不得回退等级）', async () => {
      mocks.characterStore.level = 5;
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1', 'ghost'],
        skillBar: emptySkillBar(),
        currentClass: 'warrior',
        updatedAt: 0,
        skillRanks: { s1: 1, ghost: 3 },
      });

      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');
      await store.upgradeSkill('s1');

      const saveCalls = vi.mocked(skillsDbService.saveSkillsData).mock.calls;
      const saved = saveCalls[saveCalls.length - 1][0];
      // 内存中 s1 已升到 2 级，存档快照只用于补 pending 条目，不回退已解析技能的等级
      expect(saved.skillRanks).toEqual({ s1: 2, ghost: 3 });
    });

    it('使用 characterStore.getCharacterId() 作为默认 charId', async () => {
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([]);
      vi.mocked(skillsDbService.getMonsterSkillTemplates).mockResolvedValue([]);
      mocks.characterStore.getCharacterId.mockReturnValue('auto_char');

      const store = useSkillStore();
      // P3-153：currentCharacterId 为 gameStore 只读 computed 代理，需在 initialize 前设置
      mocks.gameStore.currentCharacterId = 'auto_char';
      await store.initialize();

      expect(skillsDbService.getSkillsData).toHaveBeenCalledWith('auto_char');
      expect(store.currentCharacterId).toBe('auto_char');
    });
  });

  // -------------------- Actions：learnSkill --------------------
  describe('Actions：learnSkill', () => {
    it('模板不存在时返回 false，不修改 skills', async () => {
      const store = useSkillStore();
      const result = await store.learnSkill('unknown');
      expect(result).toBe(false);
      expect(store.skills).toEqual([]);
    });

    it('canLearnSkill 返回 false 时返回 false', async () => {
      vi.mocked(canLearnSkill).mockReturnValue(false);
      const store = useSkillStore();
      const s1 = makeSkill({ id: 's1' });
      store.skillTemplates.set('s1', s1);

      const result = await store.learnSkill('s1');

      expect(result).toBe(false);
      expect(store.skills).toEqual([]);
    });

    it('成功学习：添加 skills + 自动装备空槽 + persist + emit SKILL_LEARNED + 日志', async () => {
      const s1 = makeSkill({ id: 's1', name: '挥砍' });
      const spy = vi.fn();
      eventBus.on(GameEvents.SKILL_LEARNED, spy);
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);

      const result = await store.learnSkill('s1');

      expect(result).toBe(true);
      expect(store.skills).toHaveLength(1);
      // P17-010：新学技能默认 rank 1
      expect(store.skills[0]).toEqual({ ...s1, rank: 1 });
      // 自动装备到第一个空槽位
      expect(store.skillBar.slots[0]).toBe('s1');
      // persist 被调用
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
      // emit SKILL_LEARNED 事件（P17-029 载荷瘦身：只含标识与展示名称）
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({ skillId: 's1', skillName: '挥砍' });
      // 记录日志
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledTimes(1);
      const logArg = mocks.logStore.addLogEntry.mock.calls[0][0];
      expect(logArg.message).toContain('挥砍');
      expect(logArg.type).toBe('skill');
    });

    it('技能栏已满时学习成功但不装备', async () => {
      const s1 = makeSkill({ id: 's1' });
      const s2 = makeSkill({ id: 's2' });
      const s3 = makeSkill({ id: 's3' });
      const s4 = makeSkill({ id: 's4' });
      const s5 = makeSkill({ id: 's5' });
      const store = useSkillStore();
      store.$patch({
        skills: [s1, s2, s3, s4],
        skillBar: { slots: ['s1', 's2', 's3', 's4'] },
      });
      store.skillTemplates.set('s5', s5);

      const result = await store.learnSkill('s5');

      expect(result).toBe(true);
      expect(store.skills).toHaveLength(5);
      // 技能栏保持不变（无空槽）
      expect(store.skillBar.slots).toEqual(['s1', 's2', 's3', 's4']);
    });

    it('persist 调用 saveSkillsData 时传入正确的 charId 与 ID 数组', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      // P3-153：currentCharacterId 为 gameStore 只读 computed 代理，通过 mocks 设置
      mocks.gameStore.currentCharacterId = 'char_1';

      const result = await store.learnSkill('s1');

      expect(result).toBe(true);
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
      const arg = vi.mocked(skillsDbService.saveSkillsData).mock.calls[0][0];
      expect(arg.characterId).toBe('char_1');
      expect(arg.skills).toEqual(['s1']);
    });
  });

  // -------------------- Actions：upgradeSkill（P17-010 技能升级线） --------------------
  describe('Actions：upgradeSkill（P17-010）', () => {
    it('未学技能返回 false，不持久化', async () => {
      const store = useSkillStore();
      const result = await store.upgradeSkill('unknown');
      expect(result).toBe(false);
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('升级成功：rank +1、剩余技能点扣减、skillRanks 随存档写入', async () => {
      mocks.characterStore.level = 5;
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({ skills: [{ ...s1, rank: 1 }] });

      const result = await store.upgradeSkill('s1');

      expect(result).toBe(true);
      expect(store.skills[0].rank).toBe(2);
      // 总点数 5 - 已投入 1 = 剩余 4
      expect(store.availableSkillPoints).toBe(4);
      const saved = vi.mocked(skillsDbService.saveSkillsData).mock.calls.at(-1)?.[0];
      expect(saved?.skillRanks).toEqual({ s1: 2 });
    });

    it('剩余技能点不足时返回 false，rank 不变', async () => {
      // 等级 1 总点数 1，rank 2 已投入 1 → 剩余 0
      mocks.characterStore.level = 1;
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({ skills: [{ ...s1, rank: 2 }] });

      const result = await store.upgradeSkill('s1');

      expect(result).toBe(false);
      expect(store.skills[0].rank).toBe(2);
    });

    it('满级（rank = maxRank）不再升级', async () => {
      mocks.characterStore.level = 20;
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({ skills: [{ ...s1, rank: SKILL_RANK_RULES.maxRank }] });

      const result = await store.upgradeSkill('s1');

      expect(result).toBe(false);
      expect(store.skills[0].rank).toBe(SKILL_RANK_RULES.maxRank);
    });

    it('initialize 按 skillRanks 恢复等级，且不污染模板缓存', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1'],
        skillBar: emptySkillBar(),
        currentClass: 'warrior',
        updatedAt: 0,
        skillRanks: { s1: 3, ghost: 9 },
      });

      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');

      expect(store.skills[0].rank).toBe(3);
      // 浅拷贝保障：模板对象不被写入 rank
      expect(store.skillTemplates.get('s1')?.rank).toBeUndefined();
    });
  });

  // -------------------- Actions：castSkill --------------------
  describe('Actions：castSkill', () => {
    it('技能不存在时返回失败结果，不消耗资源', async () => {
      const store = useSkillStore();
      const result = await store.castSkill('unknown');
      expect(result.success).toBe(false);
      expect(result.skillId).toBe('unknown');
      expect(result.message).toBe('技能不存在');
      expect(mocks.characterStore.changeMp).not.toHaveBeenCalled();
    });

    it('canCastSkill 返回不可施放时返回失败结果', async () => {
      vi.mocked(canCastSkill).mockReturnValue({ canCast: false, reason: '法力不足' });
      const s1 = makeSkill({ id: 's1', mpCost: 50 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(false);
      expect(result.message).toBe('法力不足');
      expect(mocks.characterStore.changeMp).not.toHaveBeenCalled();
    });

    it('冷却中返回失败结果，message 包含剩余回合', async () => {
      const s1 = makeSkill({ id: 's1', cooldown: 3 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      // 手动设置冷却
      store.$patch({ cooldowns: { s1: 2 } });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(false);
      expect(result.message).toContain('2');
      expect(mocks.characterStore.changeMp).not.toHaveBeenCalled();
    });

    it('physical_damage 成功：返回 damage，调用 changeMp 消耗法力，emit SKILL_CAST', async () => {
      const s1 = makeSkill({ id: 's1', type: 'physical_damage', mpCost: 10, name: '挥砍' });
      vi.mocked(calculateSkillDamage).mockReturnValue(80);
      const spy = vi.fn();
      eventBus.on(GameEvents.SKILL_CAST, spy);
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      expect(result.damage).toBe(80);
      expect(result.type).toBe('physical_damage');
      expect(mocks.characterStore.changeMp).toHaveBeenCalledWith(-10);
      expect(mocks.characterStore.receiveHeal).not.toHaveBeenCalled();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({ skill: s1, success: true });
    });

    it('health_restore 成功：返回 heal，不调用 receiveHeal（由调用方应用 healBonus + 暴击）', async () => {
      const s1 = makeSkill({ id: 's1', type: 'health_restore', mpCost: 5, name: '治疗术' });
      vi.mocked(calculateSkillDamage).mockReturnValue(60);
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      expect(result.heal).toBe(60);
      expect(mocks.characterStore.receiveHeal).not.toHaveBeenCalled();
    });

    it('mana_restore 成功：调用 changeMp 两次（消耗 + 恢复）', async () => {
      const s1 = makeSkill({ id: 's1', type: 'mana_restore', mpCost: 5, name: '法力恢复' });
      vi.mocked(calculateSkillDamage).mockReturnValue(40);
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      expect(mocks.characterStore.changeMp).toHaveBeenCalledTimes(2);
      expect(mocks.characterStore.changeMp).toHaveBeenNthCalledWith(1, -5);
      expect(mocks.characterStore.changeMp).toHaveBeenNthCalledWith(2, 40);
    });

    it('buff 成功：返回 appliedEffects，由 calculateBuffValue 计算效果值', async () => {
      const s1 = makeSkill({
        id: 's1',
        type: 'buff',
        mpCost: 5,
        name: '攻击增益',
        buffs: [
          { type: 'attack_up', value: 10, turns: 3 },
          { type: 'shield', value: 20, turns: 2 },
        ],
      });
      vi.mocked(calculateBuffValue).mockImplementation((_be, stats) => {
        return 10 + stats.wis * 0.3;
      });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      expect(result.appliedEffects).toHaveLength(2);
      expect(result.appliedEffects![0]).toEqual({
        type: 'attack_up',
        value: 13, // 10 + 10 * 0.3 = 13
        turns: 3,
      });
      expect(calculateBuffValue).toHaveBeenCalledTimes(2);
    });

    it('skipAdventureLog=true 时不记录冒险日志', async () => {
      const s1 = makeSkill({ id: 's1', name: '挥砍' });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1', true);

      expect(mocks.logStore.addLogEntry).not.toHaveBeenCalled();
    });

    it('技能有冷却时按 N+1 记录内部冷却（P15-400：cooldown=3 → 存 4，完整封锁 3 个自身回合）', async () => {
      const s1 = makeSkill({ id: 's1', cooldown: 3 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1');

      expect(store.cooldowns.s1).toBe(4);
    });

    it('P15-400：cooldown=1 的技能经一次 tick 后仍封锁，第二次 tick 后才解冻（完整封锁 1 个自身回合）', async () => {
      const s1 = makeSkill({ id: 's1', cooldown: 1 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1');
      // 施法写入 N+1=2
      expect(store.cooldowns.s1).toBe(2);
      expect(store.isOnCooldown('s1')).toBe(true);

      // 第 1 个自身回合边界 tick：2→1，仍封锁（这就是被完整封锁的那 1 个自身回合）
      store.tickCooldowns();
      expect(store.cooldowns.s1).toBe(1);
      expect(store.isOnCooldown('s1')).toBe(true);

      // 第 2 个自身回合边界 tick：1→0 删除，解冻，可再次施法
      store.tickCooldowns();
      expect(store.cooldowns.s1).toBeUndefined();
      expect(store.isOnCooldown('s1')).toBe(false);
    });

    it('技能无冷却（cooldown=0）时不记录冷却', async () => {
      const s1 = makeSkill({ id: 's1', cooldown: 0 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1');

      expect(store.cooldowns.s1).toBeUndefined();
    });

    // P20-035②：cooldown=0 的生命恢复技能补内置冷却（P15-400 语义下写入 N+1）
    it('P20-035②：cooldown=0 的 health_restore 写入内置冷却（1+1）并在施放后进入冷却', async () => {
      const s1 = makeSkill({
        id: 's1', type: 'health_restore',
        effect: { type: 'health_restore', value: 30 }, cooldown: 0,
      });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      expect(store.cooldowns.s1).toBe(2);
      expect(store.isOnCooldown('s1')).toBe(true);
    });

    // P20-035②：内置冷却只针对生命恢复，回蓝等零冷却技能保持原语义
    it('P20-035②：cooldown=0 的 mana_restore 不写入内置冷却', async () => {
      const s1 = makeSkill({
        id: 's1', type: 'mana_restore',
        effect: { type: 'mana_restore', value: 30 }, cooldown: 0,
      });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1');

      expect(store.cooldowns.s1).toBeUndefined();
    });

    // P20-035①：tier 取值等级改由施法者当前等级决定，施放路径必须把等级传到结算侧
    it('P20-035①：castSkill 把角色当前等级作为 tier 取值等级传给 calculateSkillDamage', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      mocks.characterStore.level = 17;
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1');

      expect(calculateSkillDamage).toHaveBeenCalledWith(
        s1, mocks.characterStore.effectiveStats, undefined, 17
      );
    });
  });

  // -------------------- Actions：equipSkill / unequipSkill / swapSkills --------------------
  describe('Actions：equipSkill / unequipSkill / swapSkills', () => {
    it('equipSkill：无效槽位返回 false', async () => {
      vi.mocked(validateSkillBarSlot).mockReturnValue(false);
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);

      const result = await store.equipSkill('s1', 5 as SkillSlotIndex);

      expect(result).toBe(false);
    });

    it('equipSkill：模板不存在且未学习返回 false', async () => {
      const store = useSkillStore();
      const result = await store.equipSkill('unknown', 0);
      expect(result).toBe(false);
    });

    it('equipSkill：等级不足返回 false', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 10 });
      mocks.characterStore.level = 1;
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);

      const result = await store.equipSkill('s1', 0);

      expect(result).toBe(false);
    });

    // P21-042：修前 canEquipSkill 只看 unlockLevel，天赋 active_unlock 解锁的技能
    // 「施得出来却装不进技能栏」。装备侧现与施法侧共用 isSkillUnlocked。
    it('equipSkill：天赋 active_unlock 解锁的技能可越等级门禁装备（P21-042）', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 10 });
      mocks.characterStore.level = 1;
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      mocks.talentStore.effectSummary.unlockedSkills = ['s1'];
      try {
        expect(await store.equipSkill('s1', 0)).toBe(true);
        expect(store.skillBar.slots[0]).toBe('s1');
      } finally {
        mocks.talentStore.effectSummary.unlockedSkills = [];
      }
    });

    it('equipSkill：成功装备已学技能到指定槽位 + persist', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({ skills: [s1], skillBar: emptySkillBar() });

      const result = await store.equipSkill('s1', 2);

      expect(result).toBe(true);
      expect(store.skillBar.slots[2]).toBe('s1');
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
    });

    it('equipSkill：从模板直接装备时自动添加到 skills 列表', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      // skills 列表为空

      const result = await store.equipSkill('s1', 0);

      expect(result).toBe(true);
      expect(store.skills).toHaveLength(1);
      // P17-010：新学技能默认 rank 1
      expect(store.skills[0]).toEqual({ ...s1, rank: 1 });
      expect(store.skillBar.slots[0]).toBe('s1');
    });

    it('unequipSkill：未装备返回 false', async () => {
      const store = useSkillStore();
      store.$patch({ skillBar: emptySkillBar() });

      const result = await store.unequipSkill('s1');

      expect(result).toBe(false);
    });

    it('unequipSkill：成功卸下置 null + persist', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({
        skills: [{ ...s1, rank: 1 }],
        skillBar: { slots: ['s1', null, null, null] },
      });

      const result = await store.unequipSkill('s1');

      expect(result).toBe(true);
      expect(store.skillBar.slots[0]).toBeNull();
      // 已学技能不从列表移除
      expect(store.skills).toEqual([{ ...s1, rank: 1 }]);
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
    });

    it('swapSkills：相同槽位返回 false', async () => {
      const store = useSkillStore();
      const result = await store.swapSkills(1, 1);
      expect(result).toBe(false);
    });

    it('swapSkills：成功交换两个槽位 + persist', async () => {
      const store = useSkillStore();
      store.$patch({
        skillBar: { slots: ['s1', 's2', null, null] },
      });

      const result = await store.swapSkills(0, 1);

      expect(result).toBe(true);
      expect(store.skillBar.slots[0]).toBe('s2');
      expect(store.skillBar.slots[1]).toBe('s1');
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- Actions：查询方法 --------------------
  describe('Actions：查询方法', () => {
    it('getSkill：三级回退（skills → skillTemplates → monsterSkillTemplates）', () => {
      const s1 = makeSkill({ id: 's1' });
      const s2 = makeSkill({ id: 's2' });
      const s3 = makeSkill({ id: 's3' });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      store.skillTemplates.set('s2', s2);
      store.monsterSkillTemplates.set('s3', s3);

      expect(store.getSkill('s1')).toEqual(s1);
      expect(store.getSkill('s2')).toEqual(s2);
      expect(store.getSkill('s3')).toEqual(s3);
      expect(store.getSkill('unknown')).toBeNull();
    });

    it('getAvailableSkills：代理 unlockedSkills 计算属性', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const s2 = makeSkill({ id: 's2', unlockLevel: 10 });
      const store = useSkillStore();
      store.$patch({ skills: [s1, s2] });
      mocks.characterStore.level = 5;

      expect(store.getAvailableSkills()).toEqual([s1]);
    });

    it('getSkillsByType：按 SkillType 过滤', () => {
      const s1 = makeSkill({ id: 's1', type: 'physical_damage' });
      const s2 = makeSkill({ id: 's2', type: 'magic_damage' });
      const s3 = makeSkill({ id: 's3', type: 'physical_damage' });
      const store = useSkillStore();
      store.$patch({ skills: [s1, s2, s3] });

      expect(store.getSkillsByType('physical_damage')).toEqual([s1, s3]);
      expect(store.getSkillsByType('magic_damage')).toEqual([s2]);
      expect(store.getSkillsByType('buff')).toEqual([]);
    });

    it('canUseSkill：技能不存在返回 false', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 50 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      expect(store.canUseSkill('unknown')).toBe(false);
    });

    it('canUseSkill：等级不足返回 false', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 50 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 1;
      expect(store.canUseSkill('s1')).toBe(false);
    });

    it('canUseSkill：法力不足返回 false', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 50 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 5;
      vi.mocked(canCastSkill).mockReturnValue({ canCast: false, reason: '法力不足' });
      expect(store.canUseSkill('s1')).toBe(false);
    });

    it('canUseSkill：冷却中返回 false', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 50 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 5;
      vi.mocked(canCastSkill).mockReturnValue({ canCast: true, reason: '' });
      store.$patch({ cooldowns: { s1: 2 } });
      expect(store.canUseSkill('s1')).toBe(false);
    });

    it('canUseSkill：全满足返回 true', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 50 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 5;
      // canCastSkill 默认返回 { canCast: true }（beforeEach 设置）
      expect(store.canUseSkill('s1')).toBe(true);
    });
  });

  // -------------------- Actions：loadTemplatesForClass / loadMonsterSkillTemplates --------------------
  describe('Actions：loadTemplatesForClass / loadMonsterSkillTemplates', () => {
    it('loadTemplatesForClass：classId 为空时清空缓存且不查询 DB', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);

      await store.loadTemplatesForClass('');

      expect(store.skillTemplates.size).toBe(0);
      expect(skillsDbService.getSkillTemplatesByClass).not.toHaveBeenCalled();
    });

    it('loadTemplatesForClass：成功清空旧缓存并填充新 Map', async () => {
      const s1 = makeSkill({ id: 's1' });
      const s2 = makeSkill({ id: 's2' });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1, s2]);
      const store = useSkillStore();
      store.skillTemplates.set('old', makeSkill({ id: 'old' }));

      await store.loadTemplatesForClass('warrior');

      expect(store.skillTemplates.size).toBe(2);
      expect(store.skillTemplates.get('s1')).toEqual(s1);
      expect(store.skillTemplates.get('s2')).toEqual(s2);
      expect(store.skillTemplates.get('old')).toBeUndefined();
      expect(skillsDbService.getSkillTemplatesByClass).toHaveBeenCalledWith('warrior');
    });

    it('loadMonsterSkillTemplates：成功清空旧缓存并填充新 Map', async () => {
      const m1 = makeSkill({ id: 'm1' });
      vi.mocked(skillsDbService.getMonsterSkillTemplates).mockResolvedValue([m1]);
      const store = useSkillStore();
      store.monsterSkillTemplates.set('old', makeSkill({ id: 'old' }));

      await store.loadMonsterSkillTemplates();

      expect(store.monsterSkillTemplates.size).toBe(1);
      expect(store.monsterSkillTemplates.get('m1')).toEqual(m1);
      expect(store.monsterSkillTemplates.get('old')).toBeUndefined();
      expect(skillsDbService.getMonsterSkillTemplates).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- Actions：checkLevelUnlocks --------------------
  describe('Actions：checkLevelUnlocks', () => {
    it('shouldAutoEquip=false：解锁新技能但不自动装备', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      mocks.characterStore.level = 1;
      // skills 初始为空，s1 应被解锁

      await store.checkLevelUnlocks(false);

      expect(store.skills).toEqual([{ ...s1, rank: 1 }]);
      expect(store.skillBar.slots).toEqual([null, null, null, null]);
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
    });

    it('shouldAutoEquip=true：解锁新技能并自动装备到空槽', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1, name: '挥砍' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      mocks.characterStore.level = 1;

      await store.checkLevelUnlocks(true);

      expect(store.skills).toEqual([{ ...s1, rank: 1 }]);
      expect(store.skillBar.slots[0]).toBe('s1');
      // 触发学习事件 + 日志
      expect(mocks.logStore.addLogEntry).toHaveBeenCalledTimes(1);
    });

    it('无新技能解锁时不 persist', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      store.skillTemplates.set('s1', s1);
      mocks.characterStore.level = 1;

      await store.checkLevelUnlocks(true);

      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('等级不足的模板不被解锁', async () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 10 });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      mocks.characterStore.level = 5;

      await store.checkLevelUnlocks(true);

      expect(store.skills).toEqual([]);
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions：addSkillTemplate / removeSkillTemplate --------------------
  describe('Actions：addSkillTemplate / removeSkillTemplate', () => {
    it('addSkillTemplate：同时更新内存缓存和 DB', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();

      await store.addSkillTemplate(s1);

      expect(store.skillTemplates.get('s1')).toEqual(s1);
      expect(skillsDbService.saveSkillTemplate).toHaveBeenCalledWith(s1);
    });

    it('removeSkillTemplate：从内存缓存和 DB 同时移除', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);

      await store.removeSkillTemplate('s1');

      expect(store.skillTemplates.get('s1')).toBeUndefined();
      expect(skillsDbService.deleteSkillTemplate).toHaveBeenCalledWith('s1');
    });
  });

  // -------------------- Actions：冷却管理 --------------------
  describe('Actions：冷却管理', () => {
    it('tickCooldowns：所有冷却减 1，到 0 的条目被删除', () => {
      const store = useSkillStore();
      store.$patch({ cooldowns: { s1: 3, s2: 1, s3: 2 } });

      store.tickCooldowns();

      expect(store.cooldowns.s1).toBe(2);
      expect(store.cooldowns.s2).toBeUndefined(); // 减到 0 被删除
      expect(store.cooldowns.s3).toBe(1);
    });

    it('isOnCooldown：返回 true / false', () => {
      const store = useSkillStore();
      store.$patch({ cooldowns: { s1: 2 } });

      expect(store.isOnCooldown('s1')).toBe(true);
      expect(store.isOnCooldown('s2')).toBe(false);
    });

    it('getCooldownRemaining：返回剩余回合数（0 = 无冷却）', () => {
      const store = useSkillStore();
      store.$patch({ cooldowns: { s1: 3 } });

      expect(store.getCooldownRemaining('s1')).toBe(3);
      expect(store.getCooldownRemaining('unknown')).toBe(0);
    });

    it('resetCooldowns：清空所有冷却（战斗开始时调用）', () => {
      const store = useSkillStore();
      store.$patch({ cooldowns: { s1: 3, s2: 1, s3: 2 } });

      store.resetCooldowns();

      expect(store.cooldowns).toEqual({});
    });
  });

  // -------------------- Actions：reset --------------------
  describe('Actions：reset', () => {
    it('reset：清空全部状态（不 persist，P9-084 修复）', async () => {
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({
        skills: [s1],
        skillBar: { slots: ['s1', null, null, null] },
        cooldowns: { s1: 2 },
      });
      // P3-153：currentCharacterId 为 gameStore 只读 computed 代理，通过 mocks 设置
      mocks.gameStore.currentCharacterId = 'char_1';
      store.skillTemplates.set('s1', s1);
      store.monsterSkillTemplates.set('m1', makeSkill({ id: 'm1' }));

      await store.reset();

      expect(store.skills).toEqual([]);
      expect(store.skillBar.slots).toEqual([null, null, null, null]);
      expect(store.skillTemplates.size).toBe(0);
      expect(store.monsterSkillTemplates.size).toBe(0);
      expect(store.cooldowns).toEqual({});
      // P9-084 修复：reset 不再调用 persist，防止空数据覆盖有效存档
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });
  });

  // -------------------- Actions：getSkillTemplatesByClass（直接查询 DB） --------------------
  describe('Actions：getSkillTemplatesByClass（直接 DB 查询）', () => {
    it('直接代理到 skillsDbService.getSkillTemplatesByClass，不修改 Store 状态', async () => {
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      const store = useSkillStore();
      store.skillTemplates.set('old', makeSkill({ id: 'old' }));

      const result = await store.getSkillTemplatesByClass('mage');

      expect(result).toEqual([s1]);
      expect(skillsDbService.getSkillTemplatesByClass).toHaveBeenCalledWith('mage');
      // 不修改内存缓存
      expect(store.skillTemplates.size).toBe(1);
      expect(store.skillTemplates.get('old')).toBeDefined();
    });
  });

  // -------------------- 防御性分支补充 --------------------
  describe('防御性分支补充', () => {
    it('persist：currentCharacterId 为空时回退到 characterStore.getCharacterId()（|| 分支 line 189）', async () => {
      // 覆盖 line 189: currentCharacterId.value || characterStore.getCharacterId() 的 || 分支
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      // currentCharacterId 保持为 null（未调用 initialize）
      mocks.characterStore.getCharacterId.mockReturnValue('fallback_char');

      await store.learnSkill('s1');

      // persist 使用 getCharacterId() 的回退值
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledWith(
        expect.objectContaining({ characterId: 'fallback_char' })
      );
    });

    it('castSkill：charData.mana 为 0 时 canCastSkill 收到 0（|| 分支 line 368）', async () => {
      // 覆盖 line 368: charData?.mana || 0 的 || 分支（mana 为 0 是 falsy）
      const s1 = makeSkill({ id: 's1', type: 'physical_damage', mpCost: 10 });
      mocks.characterStore.getCharacterData.mockReturnValue({ mana: 0 } as Partial<Character>);
      vi.mocked(canCastSkill).mockReturnValue({ canCast: true, reason: '' });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      await store.castSkill('s1');

      // P9-023 修复：canCastSkill 现在接收 CanCastSkillOptions 对象而非裸 number
      expect(canCastSkill).toHaveBeenCalledWith(s1, expect.objectContaining({ currentMana: 0 }));
    });

    it('castSkill：buff 技能无 buffs 数组时 appliedEffects 保持 undefined（FALSE 分支 line 421）', async () => {
      // 覆盖 line 421: skill.buffs && skill.buffs.length > 0 的 FALSE 分支
      const s1 = makeSkill({ id: 's1', type: 'buff', mpCost: 5, name: '空增益' });
      // 不设置 buffs 字段 → skill.buffs 为 undefined
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      // buffs 为空 → appliedEffects 不被设置
      expect(result.appliedEffects).toBeUndefined();
    });

    it('castSkill：buff 技能 buffs 为空数组时 appliedEffects 保持 undefined', async () => {
      // 覆盖 line 421: skill.buffs.length > 0 的 FALSE 分支（length === 0）
      const s1 = makeSkill({ id: 's1', type: 'debuff', mpCost: 5, name: '空减益', buffs: [] });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      const result = await store.castSkill('s1');

      expect(result.success).toBe(true);
      expect(result.appliedEffects).toBeUndefined();
    });

    it('canUseSkill：charData 为 null 时直接返回 false（P1-19 修复：未加载角色不可使用技能）', () => {
      const s1 = makeSkill({ id: 's1', unlockLevel: 1, mpCost: 10 });
      mocks.characterStore.getCharacterData.mockReturnValue(null);
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 1;

      const result = store.canUseSkill('s1');

      // P1-19 修复：未加载角色时直接返回 false，不再调用 canCastSkill
      expect(result).toBe(false);
      expect(canCastSkill).not.toHaveBeenCalled();
    });

    it('checkLevelUnlocks(true)：技能栏已满时新技能解锁但不自动装备（FALSE 分支 line 722）', async () => {
      // 覆盖 line 722: if (emptySlot !== -1) 的 FALSE 分支
      const s1 = makeSkill({ id: 's1', unlockLevel: 1 });
      const store = useSkillStore();
      // 技能栏 4 个槽位全部占满
      store.$patch({
        skills: [
          makeSkill({ id: 's2' }),
          makeSkill({ id: 's3' }),
          makeSkill({ id: 's4' }),
          makeSkill({ id: 's5' }),
        ],
        skillBar: { slots: ['s2', 's3', 's4', 's5'] },
      });
      store.skillTemplates.set('s1', s1);
      mocks.characterStore.level = 1;

      await store.checkLevelUnlocks(true);

      // s1 被解锁加入 skills，但技能栏已满不自动装备
      expect(store.skills).toHaveLength(5);
      expect(store.skills.some(s => s.id === 's1')).toBe(true);
      expect(store.skillBar.slots).toEqual(['s2', 's3', 's4', 's5']);
    });

    it('tickCooldowns：冷却值为 0 或负数时被清理', () => {
      // P8-201 修复：remaining<=0 的键不再保留
      const store = useSkillStore();
      // 防御性场景：cooldowns 中存在 0 值（异常状态）
      store.$patch({ cooldowns: { s1: 0, s2: -1 } });

      store.tickCooldowns();

      // 0 和负值被清理（不再保留）
      expect(store.cooldowns.s1).toBeUndefined();
      expect(store.cooldowns.s2).toBeUndefined();
    });

    it('persist：currentCharacterId 与 getCharacterId 均为空时 early return（line 189）', async () => {
      // 覆盖 line 189: if (!charId) return 的 early return 分支
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.skillTemplates.set('s1', s1);
      // currentCharacterId 保持为 null（未调用 initialize）
      mocks.characterStore.getCharacterId.mockReturnValue(null);

      await store.learnSkill('s1');

      // persist 因 charId 为空提前返回，不调用 saveSkillsData
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });
  });

  // -------------------- P15-410：存档职业与实时职业漂移保护 --------------------
  describe('P15-410：存档职业与实时职业漂移保护', () => {
    it('存档职业与实时职业不一致：模板按存档职业加载并上报漂移', async () => {
      // Arrange：存档职业为法师，实时职业回退为默认战士（角色数据尚未加载完成的窗口）
      const mageSkill = makeSkill({ id: 'mage_bolt', name: '奥术飞弹' });
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['mage_bolt'],
        skillBar: emptySkillBar(),
        currentClass: 'mage',
        updatedAt: 0,
      });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([mageSkill]);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';

      // Act
      await store.initialize('char_1');

      // Assert：模板按存档职业 mage 加载（而非实时 warrior），并已上报漂移
      expect(skillsDbService.getSkillTemplatesByClass).toHaveBeenCalledWith('mage');
      expect(store.skillTemplates.get('mage_bolt')).toEqual(mageSkill);
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy.mock.calls[0][1]).toBe('manual');
      const initContext = reportSpy.mock.calls[0][2] as Record<string, unknown>;
      expect(initContext.persistedClass).toBe('mage');
      expect(initContext.realtimeClass).toBe('warrior');
      reportSpy.mockRestore();
    });

    it('存档职业与实时职业不一致：persist 被拒绝、不落库并上报', async () => {
      // Arrange：先以漂移状态完成 initialize，建立"存档职业 mage"的门禁基准
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1'],
        skillBar: emptySkillBar(),
        currentClass: 'mage',
        updatedAt: 0,
      });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act：装备技能会触发 persist
      const equipped = await store.equipSkill('s1', 0);

      // Assert：内存装备成功但持久化被拒，且上报携带门禁上下文
      expect(equipped).toBe(true);
      expect(store.skillBar.slots[0]).toBe('s1');
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy.mock.calls[0][1]).toBe('manual');
      const persistContext = reportSpy.mock.calls[0][2] as Record<string, unknown>;
      expect(persistContext.persistedClass).toBe('mage');
      expect(persistContext.realtimeClass).toBe('warrior');
      reportSpy.mockRestore();
    });

    it('存档职业与实时职业一致：门禁不生效，persist 正常写入', async () => {
      // Arrange：存档职业与实时职业同为 warrior
      const s1 = makeSkill({ id: 's1' });
      vi.mocked(skillsDbService.getSkillsData).mockResolvedValue({
        characterId: 'char_1',
        skills: ['s1'],
        skillBar: emptySkillBar(),
        currentClass: 'warrior',
        updatedAt: 0,
      });
      vi.mocked(skillsDbService.getSkillTemplatesByClass).mockResolvedValue([s1]);
      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act
      const equipped = await store.equipSkill('s1', 0);

      // Assert
      expect(equipped).toBe(true);
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
      expect(vi.mocked(skillsDbService.saveSkillsData).mock.calls[0][0]).toEqual(
        expect.objectContaining({ characterId: 'char_1', currentClass: 'warrior', skills: ['s1'] })
      );
      expect(reportSpy).not.toHaveBeenCalled();
      reportSpy.mockRestore();
    });
  });

  // -------------------- P15-411：注入的资源判定回调下发到 canCastSkill --------------------
  describe('P15-411：注入资源判定回调', () => {
    it('castSkill：注入的回调原样传给 canCastSkill 的 hasEnoughResource', async () => {
      // Arrange
      const checker = vi.fn(() => true);
      const s1 = makeSkill({ id: 's1', resourceType: 'rage', resourceCost: 10 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      setSkillResourceChecker(checker);

      // Act
      const result = await store.castSkill('s1');

      // Assert：注入函数本体被透传（未注入时该分支为生产死分支）
      expect(result.success).toBe(true);
      expect(canCastSkill).toHaveBeenCalledWith(s1, expect.objectContaining({ hasEnoughResource: checker }));
      setSkillResourceChecker(null);
    });

    it('canUseSkill：注入的回调同样传给 canCastSkill', () => {
      // Arrange
      const checker = vi.fn(() => true);
      const s1 = makeSkill({ id: 's1', unlockLevel: 1, resourceType: 'rage', resourceCost: 10 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 1;
      setSkillResourceChecker(checker);

      // Act
      const usable = store.canUseSkill('s1');

      // Assert
      expect(usable).toBe(true);
      expect(canCastSkill).toHaveBeenCalledWith(s1, expect.objectContaining({ hasEnoughResource: checker }));
      setSkillResourceChecker(null);
    });

    it('未注入时 hasEnoughResource 下发 undefined，保持原语义跳过资源校验', async () => {
      // Arrange
      const s1 = makeSkill({ id: 's1', resourceType: 'rage', resourceCost: 10 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });

      // Act
      const result = await store.castSkill('s1');

      // Assert
      expect(result.success).toBe(true);
      expect(canCastSkill).toHaveBeenCalledWith(s1, expect.objectContaining({ hasEnoughResource: undefined }));
    });
  });

  // -------------------- P15-413：技能栏槽位不变量 --------------------
  describe('P15-413：技能栏槽位不变量', () => {
    it('equipSkill：同一技能已装备时拒绝重复装备，槽位与持久化均不变', async () => {
      // Arrange
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({ skills: [s1], skillBar: { slots: ['s1', null, null, null] } });

      // Act
      const result = await store.equipSkill('s1', 1);

      // Assert：同一技能不得占满多个槽位
      expect(result).toBe(false);
      expect(store.skillBar.slots).toEqual(['s1', null, null, null]);
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('swapSkills：负数与越界索引返回 false，不交换且不落库', async () => {
      // Arrange：索引可能来自存档 / 网络 JSON，未校验会写出 slots[-1] 这类非法键
      const store = useSkillStore();
      store.$patch({ skillBar: { slots: ['s1', 's2', null, null] } });

      // Act
      const negativeResult = await store.swapSkills(-1 as SkillSlotIndex, 0);
      const overflowResult = await store.swapSkills(0, 9 as SkillSlotIndex);

      // Assert
      expect(negativeResult).toBe(false);
      expect(overflowResult).toBe(false);
      expect(store.skillBar.slots).toEqual(['s1', 's2', null, null]);
      expect(Object.keys(store.skillBar.slots)).not.toContain('-1');
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('unequipSkill：脏数据同 ID 占双槽时只清首个槽位', async () => {
      // Arrange：历史脏数据（查重逻辑上线前写入）同一技能占两个槽
      const s1 = makeSkill({ id: 's1' });
      const store = useSkillStore();
      store.$patch({ skills: [s1], skillBar: { slots: ['s1', 's1', null, null] } });

      // Act
      const result = await store.unequipSkill('s1');

      // Assert：仅清首个匹配槽，第二个由 UI 逐个触发再清
      expect(result).toBe(true);
      expect(store.skillBar.slots).toEqual([null, 's1', null, null]);
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- P18-010：槽位原子替换 --------------------
  describe('P18-010：replaceSkillAtSlot 先判定后变更', () => {
    it('替换成功：新技能入槽、被顶替技能保留在已学列表、落库一次', async () => {
      // Arrange：4 槽全满，待装备的 s9 已学但未装备
      const s1 = makeSkill({ id: 's1' });
      const s9 = makeSkill({ id: 's9', name: '新技能' });
      const store = useSkillStore();
      store.$patch({
        skills: [{ ...s1, rank: 1 }, { ...s9, rank: 1 }],
        skillBar: { slots: ['s1', 's2', 's3', 's4'] },
      });

      // Act
      const result = await store.replaceSkillAtSlot(0, 's9');

      // Assert
      expect(result).toBe(true);
      expect(store.skillBar.slots).toEqual(['s9', 's2', 's3', 's4']);
      expect(store.skills.map(s => s.id)).toContain('s1');
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
    });

    it('等级不足：返回 false，槽位保持原技能、不落库（不会先遗忘再失败）', async () => {
      // Arrange：s9 需要 10 级，玩家只有 1 级
      const s1 = makeSkill({ id: 's1' });
      const s9 = makeSkill({ id: 's9', unlockLevel: 10 });
      mocks.characterStore.level = 1;
      const store = useSkillStore();
      store.$patch({
        skills: [{ ...s1, rank: 1 }],
        skillBar: { slots: ['s1', 's2', 's3', 's4'] },
      });
      store.skillTemplates.set('s9', s9);

      // Act
      const result = await store.replaceSkillAtSlot(0, 's9');

      // Assert：旧实现会先 unequipSkill('s1') 并落库，玩家净损失一个技能位
      expect(result).toBe(false);
      expect(store.skillBar.slots).toEqual(['s1', 's2', 's3', 's4']);
      expect(store.skills.map(s => s.id)).toEqual(['s1']);
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('查重命中：目标槽保持不变、不落库（与 equipSkill 同口径）', async () => {
      const s2 = makeSkill({ id: 's2' });
      const store = useSkillStore();
      store.$patch({
        skills: [{ ...s2, rank: 1 }],
        skillBar: { slots: ['s1', 's2', 's3', 's4'] },
      });

      // Act：s2 已装备在 1 号槽，替换到 0 号槽会形成重复
      const result = await store.replaceSkillAtSlot(0, 's2');

      expect(result).toBe(false);
      expect(store.skillBar.slots).toEqual(['s1', 's2', 's3', 's4']);
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('非法槽位与无法解析的技能：均返回 false 且不落库', async () => {
      const store = useSkillStore();
      store.$patch({ skillBar: { slots: ['s1', null, null, null] } });

      const badSlot = await store.replaceSkillAtSlot(9 as SkillSlotIndex, 'unknown');
      const unknownSkill = await store.replaceSkillAtSlot(0, 'unknown');

      expect(badSlot).toBe(false);
      expect(unknownSkill).toBe(false);
      expect(store.skillBar.slots).toEqual(['s1', null, null, null]);
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
    });

    it('从模板直接替换：自动入列且默认 rank 1（与 equipSkill 同口径）', async () => {
      const s9 = makeSkill({ id: 's9' });
      const store = useSkillStore();
      store.skillTemplates.set('s9', s9);
      store.$patch({ skillBar: { slots: ['s1', 's2', 's3', 's4'] } });

      const result = await store.replaceSkillAtSlot(2, 's9');

      expect(result).toBe(true);
      expect(store.skills).toEqual([{ ...s9, rank: 1 }]);
      expect(store.skillBar.slots[2]).toBe('s9');
    });
  });

  // -------------------- P15-421：持久化角色归属可观测 --------------------
  describe('P15-421：persist 的角色归属可观测性', () => {
    it('无当前角色：persist 跳过写入并上报，且同一轮只上报一次', async () => {
      // Arrange：gameStore 与 characterStore 都没有角色ID
      const store = useSkillStore();
      store.$patch({ skillBar: { slots: ['s1', 's2', null, null] } });
      mocks.gameStore.currentCharacterId = null;
      mocks.characterStore.getCharacterId.mockReturnValue(null);
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act：交换槽位两次，各触发一次 persist
      await store.swapSkills(0, 1);
      await store.swapSkills(0, 1);

      // Assert：不落库（原先是静默 return），且高频 persist 只上报一次避免刷屏
      expect(skillsDbService.saveSkillsData).not.toHaveBeenCalled();
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect((reportSpy.mock.calls[0][0] as Error).message).toBe('技能数据未持久化：无当前角色');
      expect(reportSpy.mock.calls[0][1]).toBe('manual');
      reportSpy.mockRestore();
    });

    it('写入目标与 initialize 归属角色不一致：放行落库但上报漂移', async () => {
      // Arrange：以 char_1 完成 initialize 建立归属基准，随后登录态切到 char_2
      const store = useSkillStore();
      store.$patch({ skillBar: { slots: ['s1', 's2', null, null] } });
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');
      mocks.gameStore.currentCharacterId = 'char_2';
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act
      await store.swapSkills(0, 1);

      // Assert：只报不阻断（此刻无法判定哪个角色才是正确归属）
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
      expect(vi.mocked(skillsDbService.saveSkillsData).mock.calls[0][0].characterId).toBe('char_2');
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect((reportSpy.mock.calls[0][0] as Error).message).toContain('技能持久化角色不一致');
      const driftContext = reportSpy.mock.calls[0][2] as Record<string, unknown>;
      expect(driftContext.characterId).toBe('char_2');
      expect(driftContext.initializedCharacterId).toBe('char_1');
      reportSpy.mockRestore();
    });

    it('归属一致时不上报（门禁不误伤正常路径）', async () => {
      // Arrange
      const store = useSkillStore();
      store.$patch({ skillBar: { slots: ['s1', 's2', null, null] } });
      mocks.gameStore.currentCharacterId = 'char_1';
      await store.initialize('char_1');
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});

      // Act
      await store.swapSkills(0, 1);

      // Assert
      expect(skillsDbService.saveSkillsData).toHaveBeenCalledTimes(1);
      expect(reportSpy).not.toHaveBeenCalled();
      reportSpy.mockRestore();
    });
  });

  // -------------------- P15-423：castSkill 的解锁等级门禁 --------------------
  describe('P15-423：castSkill 的 unlockLevel 门禁', () => {
    it('等级不足时拒绝施放且不消耗法力（程序路径不得越级）', async () => {
      // Arrange：技能解锁等级 5，角色当前等级 1（canUseSkill 会判为不可用）
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 10 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 1;

      // Act
      const result = await store.castSkill('s1');

      // Assert
      expect(store.canUseSkill('s1')).toBe(false);
      expect(result.success).toBe(false);
      expect(result.skillId).toBe('s1');
      expect(result.type).toBe('physical_damage');
      expect(result.message).toBe('角色等级不足，需要 5 级才能施放');
      expect(mocks.characterStore.changeMp).not.toHaveBeenCalled();
    });

    it('等级达标时正常施放（门禁不误伤既有可施放路径）', async () => {
      // Arrange：同一技能，角色等级升到 5
      const s1 = makeSkill({ id: 's1', unlockLevel: 5, mpCost: 10 });
      const store = useSkillStore();
      store.$patch({ skills: [s1] });
      mocks.characterStore.level = 5;

      // Act
      const result = await store.castSkill('s1');

      // Assert
      expect(result.success).toBe(true);
      expect(mocks.characterStore.changeMp).toHaveBeenCalledWith(-10);
    });
  });

  // -------------------- P15-424：initialize 并发代际号互斥 --------------------
  describe('P15-424：initialize 代际号互斥', () => {
    it('并发两次 initialize：旧一代的读档结果不回写 skillBar', async () => {
      // Arrange：第一次读档挂起（CombatPopup 先发起但更慢），第二次读档立即返回
      const store = useSkillStore();
      mocks.gameStore.currentCharacterId = 'char_2';
      let releaseFirst: (value: SkillsData) => void = () => {};
      const firstPending = new Promise<SkillsData>(resolve => {
        releaseFirst = resolve;
      });
      vi.mocked(skillsDbService.getSkillsData)
        .mockReturnValueOnce(firstPending)
        .mockReturnValueOnce(
          Promise.resolve({
            characterId: 'char_2',
            skills: [],
            skillBar: { slots: ['new_2', null, null, null] },
            currentClass: null,
            updatedAt: 200,
          })
        );

      // Act：后发起的一轮先完成，旧一轮稍后才把结果交出
      const first = store.initialize('char_1');
      const second = store.initialize('char_2');
      releaseFirst({
        characterId: 'char_1',
        skills: [],
        skillBar: { slots: ['old_1', null, null, null] },
        currentClass: null,
        updatedAt: 100,
      });
      await Promise.all([first, second]);

      // Assert：技能栏来自最新一代，旧一代结果整体丢弃
      expect(skillsDbService.getSkillsData).toHaveBeenCalledTimes(2);
      expect(store.skillBar.slots).toEqual(['new_2', null, null, null]);
      expect(store.isLoading).toBe(false);
    });
  });
});
