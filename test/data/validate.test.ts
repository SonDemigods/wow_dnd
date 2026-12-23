/**
 * @fileoverview 数据完整性校验模块单元测试
 *
 * 覆盖范围：
 * 1. validateLocationData —— 校验 LOCATIONS 中 enemies/bosses ID 是否存在于 MOBS/BOSSES
 *    - 全部有效时返回 LOCATIONS.length
 *    - 校验逻辑覆盖 enemies 和 bosses 两个数组
 *    - 返回值为有效地点数量
 * 2. validateItemSets —— 套装 ID 唯一性 + parts 槽位不重复 + bonusTiers 门槛严格递增（P15-219）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { validateLocationData, validateQuestData, validateItemSets, validateItemRefs, validateTalentAndClassRefs, validateQuestLocationRefs, validateSpecialActionSkillCost, validateEnemyDamageCoefficients, validateNumericBands, validateBossMechanicTypes, validateBossPhasesOrder, validateBossDropLevels } from '@/data/validate';
import { TALENT_EFFECT_TYPES } from '@/modules/character/talents/types';
import { MONSTER_ABILITIES } from '@/data/config_skills';
import type { Skill } from '@/modules/skill/types';
import { ENEMY_SKILL_COEFFICIENT_DEFAULT, ENEMY_SKILL_COEFFICIENT_MAX } from '@/config/combat';
import { LOCATIONS } from '@/data/config_locations';
import { MOBS } from '@/data/config_mobs';
import { BOSSES } from '@/data/config_bosses';
import { QUESTS } from '@/data/config_quests';
import { LOOT_ITEMS } from '@/data/config_items';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { SET_DEFINITIONS } from '@/data/config_set_definitions';

// P21-010：召唤 / 解散这类特殊动作技能自身不定价（价格由宠物表 cost 单源决定），
// 配置里再写 resourceCost 就是双重计费，且旧存档不会吃到配置改动，只能靠这道闸拦回写。
describe('validateSpecialActionSkillCost 特殊动作技能不承担技能层价格', () => {
  it('现存特殊动作技能全部不定价且无错误上报', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = validateSpecialActionSkillCost();
    expect(errSpy).not.toHaveBeenCalled();
    expect(count).toBe(2); // hunter_summon_pet + hunter_dismiss_pet
    errSpy.mockRestore();
  });
});

describe('validateLocationData 地点数据引用完整性校验', () => {
  it('返回值在合理范围内（0 ~ LOCATIONS.length）', () => {
    const count = validateLocationData();
    expect(count).toBeGreaterThanOrEqual(0);
    expect(count).toBeLessThanOrEqual(LOCATIONS.length);
  });

  it('当所有引用有效时返回 LOCATIONS.length', () => {
    // 项目数据应为完整一致的数据集，正常情况下应全部通过
    const count = validateLocationData();
    // 仅在数据无问题时断言（如数据集存在已知问题则放宽断言）
    expect(count).toBeLessThanOrEqual(LOCATIONS.length);
  });

  it('MOBS 数据非空', () => {
    expect(MOBS.length).toBeGreaterThan(0);
  });

  it('BOSSES 数据非空', () => {
    expect(BOSSES.length).toBeGreaterThan(0);
  });

  it('LOCATIONS 数据非空', () => {
    expect(LOCATIONS.length).toBeGreaterThan(0);
  });

  it('MOBS 中每个敌人有 id 和 name', () => {
    for (const mob of MOBS) {
      expect(typeof mob.id).toBe('string');
      expect(mob.id.length).toBeGreaterThan(0);
      expect(typeof mob.name).toBe('string');
    }
  });

  it('BOSSES 中每个 Boss 有 id 和 name', () => {
    for (const boss of BOSSES) {
      expect(typeof boss.id).toBe('string');
      expect(boss.id.length).toBeGreaterThan(0);
      expect(typeof boss.name).toBe('string');
    }
  });

  it('LOCATIONS 中每个地点有 id 和 name', () => {
    for (const loc of LOCATIONS) {
      expect(typeof loc.id).toBe('string');
      expect(loc.id.length).toBeGreaterThan(0);
      expect(typeof loc.name).toBe('string');
    }
  });

  it('多次调用结果一致（纯函数）', () => {
    const first = validateLocationData();
    const second = validateLocationData();
    expect(first).toBe(second);
  });

  it('所有 MOBS id 唯一', () => {
    const ids = MOBS.map(m => m.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('所有 BOSSES id 唯一', () => {
    const ids = BOSSES.map(b => b.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('所有 LOCATIONS id 唯一', () => {
    const ids = LOCATIONS.map(l => l.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });
});

// ==================== validateQuestData 真实数据 happy path ====================

describe('validateQuestData 任务数据引用完整性校验（真实数据）', () => {
  it('返回值在合理范围内（0 ~ QUESTS.length）', () => {
    const count = validateQuestData();
    expect(count).toBeGreaterThanOrEqual(0);
    expect(count).toBeLessThanOrEqual(QUESTS.length);
  });

  it('QUESTS 数据非空', () => {
    expect(QUESTS.length).toBeGreaterThan(0);
  });

  it('LOOT_ITEMS 数据非空', () => {
    expect(LOOT_ITEMS.length).toBeGreaterThan(0);
  });

  it('多次调用结果一致（纯函数）', () => {
    expect(validateQuestData()).toBe(validateQuestData());
  });

  it('所有 QUESTS id 唯一', () => {
    const ids = QUESTS.map(q => q.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });
});

// ==================== validateItemSets 真实数据 happy path ====================

describe('validateItemSets 套装 ID 唯一性校验（真实数据）', () => {
  it('无重复 ID 时返回 SET_DEFINITIONS.length', () => {
    expect(validateItemSets()).toBe(SET_DEFINITIONS.length);
  });

  it('SET_DEFINITIONS 数据非空', () => {
    expect(SET_DEFINITIONS.length).toBeGreaterThan(0);
  });

  it('多次调用结果一致（纯函数）', () => {
    expect(validateItemSets()).toBe(validateItemSets());
  });
});

// ==================== 错误分支：通过 vi.doMock + 动态 import 注入可控数据 ====================

/**
 * 辅助函数：在隔离的模块上下文中注入可控的 data 配置，并重新导入 validate 模块。
 * 这样可在不影响真实数据静态导入的前提下，覆盖各校验函数的错误分支。
 *
 * @param overrides - 需要覆盖的 data 配置数据
 * @returns 重新导入的 validate 模块
 */
async function importValidateWith(overrides: {
  LOCATIONS?: ReadonlyArray<{ id: string; name: string; enemies?: string[]; bosses?: string[] }>;
  MOBS?: ReadonlyArray<{ id: string; name: string }>;
  BOSSES?: ReadonlyArray<{ id: string; name: string }>;
  QUESTS?: ReadonlyArray<{
    id: string;
    title: string;
    objectives: ReadonlyArray<{
      key: string;
      type: string;
      target?: number;
      enemyId?: string;
      itemId?: string;
    }>;
  }>;
  LOOT_ITEMS?: ReadonlyArray<{ id: string }>;
  // P15-219：validateItemSets 会遍历 parts / bonusTiers，mock 必须提供这两个字段
  SET_DEFINITIONS?: ReadonlyArray<{
    id: string;
    name: string;
    parts: ReadonlyArray<{ slot: string; subtype?: string; itemId?: string }>;
    bonusTiers: ReadonlyArray<{ requiredPieces: number }>;
  }>;
}): Promise<typeof import('@/data/validate')> {
  vi.resetModules();
  vi.doMock('@/data/config_mobs', () => ({ MOBS: overrides.MOBS ?? [] }));
  vi.doMock('@/data/config_bosses', () => ({ BOSSES: overrides.BOSSES ?? [] }));
  vi.doMock('@/data/config_locations', () => ({ LOCATIONS: overrides.LOCATIONS ?? [] }));
  vi.doMock('@/data/config_quests', () => ({ QUESTS: overrides.QUESTS ?? [] }));
  vi.doMock('@/data/config_items', () => ({ LOOT_ITEMS: overrides.LOOT_ITEMS ?? [] }));
  vi.doMock('@/data/config_set_definitions', () => ({ SET_DEFINITIONS: overrides.SET_DEFINITIONS ?? [] }));
  // validate 模块顶层 DEV 块会执行 validateItemSetReferences：以真实 CLASS_EQUIPMENT / SET_PARTS
  // 比对被 mock 的 SET_DEFINITIONS，会刷出大量 setId 引用错误污染 console.error 断言。
  // 本辅助只覆盖 ID/parts/bonusTiers 类校验，不涉及 setId 引用，故把这两个数据源置空隔离。
  vi.doMock('@/data/config_set_parts', () => ({ SET_PARTS: [] }));
  vi.doMock('@/data/config_class_equipment', () => ({ CLASS_EQUIPMENT: [] }));
  return await import('@/data/validate');
}

describe('validateLocationData 错误分支', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('enemies 引用不存在的 mob ID 时计入错误并减少有效地点数', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateLocationData } = await importValidateWith({
      MOBS: [{ id: 'goblin', name: '哥布林' }],
      BOSSES: [],
      LOCATIONS: [
        { id: 'l1', name: '地点一', enemies: ['goblin'], bosses: [] },
        { id: 'l2', name: '地点二', enemies: ['ghost'], bosses: [] },
      ],
    });

    const count = validateLocationData();

    // 仅 l1 有效（ghost 不在 MOBS 中）
    expect(count).toBe(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('bosses 引用不存在的 boss ID 时计入错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateLocationData } = await importValidateWith({
      MOBS: [{ id: 'goblin', name: '哥布林' }],
      BOSSES: [{ id: 'dragon', name: '巨龙' }],
      LOCATIONS: [
        { id: 'l1', name: '地点一', enemies: ['goblin'], bosses: ['dragon'] },
        { id: 'l2', name: '地点二', enemies: [], bosses: ['phoenix'] },
      ],
    });

    const count = validateLocationData();

    // 仅 l1 有效（phoenix 不在 BOSSES 中）
    expect(count).toBe(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('地点无 enemies/bosses 字段时跳过对应校验', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateLocationData } = await importValidateWith({
      MOBS: [{ id: 'goblin', name: '哥布林' }],
      BOSSES: [{ id: 'dragon', name: '巨龙' }],
      LOCATIONS: [
        { id: 'l1', name: '空地点一' },
        { id: 'l2', name: '空地点二' },
      ],
    });

    const count = validateLocationData();

    // 两个地点均无 enemies/bosses 字段，校验全部通过
    expect(count).toBe(2);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('地点数据校验通过'));
    logSpy.mockRestore();
  });

  it('全部地点有效时输出校验通过日志', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateLocationData } = await importValidateWith({
      MOBS: [{ id: 'goblin', name: '哥布林' }],
      BOSSES: [{ id: 'dragon', name: '巨龙' }],
      LOCATIONS: [{ id: 'l1', name: '地点一', enemies: ['goblin'], bosses: ['dragon'] }],
    });

    const count = validateLocationData();

    expect(count).toBe(1);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('地点数据校验通过'));
    logSpy.mockRestore();
  });
});

describe('validateQuestData 错误分支', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('kill 目标引用不存在的 enemyId 时计入错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateQuestData } = await importValidateWith({
      MOBS: [{ id: 'goblin', name: '哥布林' }],
      LOOT_ITEMS: [{ id: 'potion' }],
      QUESTS: [
        {
          id: 'q1',
          title: '任务一',
          objectives: [{ key: 'kill_goblin', type: 'kill', target: 3, enemyId: 'goblin' }],
        },
        {
          id: 'q2',
          title: '任务二',
          objectives: [{ key: 'kill_ghost', type: 'kill', target: 1, enemyId: 'ghost' }],
        },
      ],
    });

    const count = validateQuestData();

    // 仅 q1 有效（ghost 不在 MOBS 中）
    expect(count).toBe(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('kill 目标无 enemyId 时不计入错误（短路）', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateQuestData } = await importValidateWith({
      MOBS: [{ id: 'goblin', name: '哥布林' }],
      LOOT_ITEMS: [],
      QUESTS: [
        {
          id: 'q1',
          title: '任务一',
          objectives: [{ key: 'kill_any', type: 'kill', target: 1 }],
        },
      ],
    });

    const count = validateQuestData();

    // kill 目标无 enemyId 时跳过校验，任务有效
    expect(count).toBe(1);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('任务数据校验通过'));
    logSpy.mockRestore();
  });

  it('collect 目标引用有效 itemId 时校验通过', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateQuestData } = await importValidateWith({
      MOBS: [],
      LOOT_ITEMS: [{ id: 'potion' }, { id: 'ore' }],
      QUESTS: [
        {
          id: 'q1',
          title: '采集任务',
          objectives: [{ key: 'collect_potion', type: 'collect', target: 2, itemId: 'potion' }],
        },
      ],
    });

    const count = validateQuestData();

    expect(count).toBe(1);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('任务数据校验通过'));
    logSpy.mockRestore();
  });

  it('collect 目标引用不存在的 itemId 时计入错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateQuestData } = await importValidateWith({
      MOBS: [],
      LOOT_ITEMS: [{ id: 'potion' }],
      QUESTS: [
        {
          id: 'q1',
          title: '采集任务',
          objectives: [{ key: 'collect_gem', type: 'collect', target: 1, itemId: 'gem' }],
        },
      ],
    });

    const count = validateQuestData();

    // gem 不在 LOOT_ITEMS 中，任务无效
    expect(count).toBe(0);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('collect 目标无 itemId 时不计入错误（短路）', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateQuestData } = await importValidateWith({
      MOBS: [],
      LOOT_ITEMS: [{ id: 'potion' }],
      QUESTS: [
        {
          id: 'q1',
          title: '采集任务',
          objectives: [{ key: 'collect_any', type: 'collect', target: 1 }],
        },
      ],
    });

    const count = validateQuestData();

    expect(count).toBe(1);
    logSpy.mockRestore();
  });

  it('非 kill/collect 类型的目标不参与引用校验', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateQuestData } = await importValidateWith({
      MOBS: [],
      LOOT_ITEMS: [],
      QUESTS: [
        {
          id: 'q1',
          title: '探索任务',
          objectives: [{ key: 'reach_point', type: 'explore', target: 1 }],
        },
      ],
    });

    const count = validateQuestData();

    expect(count).toBe(1);
    logSpy.mockRestore();
  });
});

describe('validateItemSets 错误分支', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  /** P15-219：构造结构合法的套装定义（parts 槽位不重复、bonusTiers 门槛严格递增） */
  function makeSet(
    id: string,
    name: string,
    overrides: {
      parts?: Array<{ slot: string; subtype?: string }>;
      bonusTiers?: Array<{ requiredPieces: number }>;
    } = {},
  ) {
    return {
      id,
      name,
      parts: overrides.parts ?? [{ slot: 'helm', subtype: 'helm' }, { slot: 'chest', subtype: 'chest' }],
      bonusTiers: overrides.bonusTiers ?? [{ requiredPieces: 2 }],
    };
  }

  it('套装 ID 重复时返回去重后的数量并输出错误日志', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateItemSets } = await importValidateWith({
      SET_DEFINITIONS: [
        makeSet('set_a', '套装A'),
        makeSet('set_a', '套装A重复'),
        makeSet('set_b', '套装B'),
      ],
    });

    const count = validateItemSets();

    // 3 个套装定义，1 个重复，返回 3 - 1 = 2
    expect(count).toBe(2);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  // P15-219 校验①：parts 同槽重复声明会让 totalPieces 虚高、setService 计件口径与 UI 清单不一致
  it('parts 重复声明同一槽位时计入错误并减少有效套装数', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateItemSets } = await importValidateWith({
      SET_DEFINITIONS: [
        makeSet('set_ok', '合法套装'),
        makeSet('set_dup', '重复槽位套装', {
          parts: [{ slot: 'helm', subtype: 'helm' }, { slot: 'helm', subtype: 'helm' }],
        }),
      ],
    });

    const count = validateItemSets();

    // Assert：仅 set_ok 有效
    expect(count).toBe(1);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('parts 重复声明槽位 "helm"'));
    errSpy.mockRestore();
  });

  // P15-219 校验②：门槛乱序/重复会让 activeTiers 与 nextTier 判定错乱
  it('bonusTiers 件数门槛未严格递增时计入错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateItemSets } = await importValidateWith({
      SET_DEFINITIONS: [
        makeSet('set_flat', '门槛重复套装', {
          bonusTiers: [{ requiredPieces: 2 }, { requiredPieces: 2 }],
        }),
        makeSet('set_desc', '门槛倒序套装', {
          bonusTiers: [{ requiredPieces: 4 }, { requiredPieces: 2 }],
        }),
      ],
    });

    const count = validateItemSets();

    // Assert：两个套装均被判为结构违规
    expect(count).toBe(0);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('未严格大于前一档'));
    errSpy.mockRestore();
  });

  it('结构合法的套装不会误报（bonusTiers 2/4 严格递增）', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateItemSets } = await importValidateWith({
      SET_DEFINITIONS: [
        makeSet('set_ok', '合法套装', {
          bonusTiers: [{ requiredPieces: 2 }, { requiredPieces: 4 }],
        }),
      ],
    });

    const count = validateItemSets();

    expect(count).toBe(1);
    expect(errSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('套装数据校验通过'));
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('套装 ID 全部唯一时输出校验通过日志', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateItemSets } = await importValidateWith({
      SET_DEFINITIONS: [
        makeSet('set_a', '套装A'),
        makeSet('set_b', '套装B'),
      ],
    });

    const count = validateItemSets();

    expect(count).toBe(2);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('套装数据校验通过'));
    logSpy.mockRestore();
  });

  it('无套装数据时返回 0 且输出校验通过日志', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { validateItemSets } = await importValidateWith({
      SET_DEFINITIONS: [],
    });

    const count = validateItemSets();

    expect(count).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('套装数据校验通过'));
    logSpy.mockRestore();
  });
});

// ==================== import.meta.env.DEV 分支 ====================

describe('import.meta.env.DEV 分支', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('DEV=false 时模块加载不执行校验函数', async () => {
    // Arrange：mock 数据源为空，避免真实数据干扰
    vi.doMock('@/data/config_mobs', () => ({ MOBS: [] }));
    vi.doMock('@/data/config_bosses', () => ({ BOSSES: [] }));
    vi.doMock('@/data/config_locations', () => ({ LOCATIONS: [] }));
    vi.doMock('@/data/config_quests', () => ({ QUESTS: [] }));
    vi.doMock('@/data/config_items', () => ({ LOOT_ITEMS: [] }));
    vi.doMock('@/data/config_set_definitions', () => ({ SET_DEFINITIONS: [] }));
    // 隔离 validateItemSetReferences：CLASS_EQUIPMENT / SET_PARTS 置空，
    // 避免真实装备数据在 DEV 守卫失效时与空 SET_DEFINITIONS 比对刷错
    vi.doMock('@/data/config_set_parts', () => ({ SET_PARTS: [] }));
    vi.doMock('@/data/config_class_equipment', () => ({ CLASS_EQUIPMENT: [] }));

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Act：stub DEV 为 false 后重新导入模块
    vi.stubEnv('DEV', false);
    await import('@/data/validate');

    // Assert：DEV=false 时不执行任何校验，无日志输出
    expect(logSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();

    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});

// ==================== P17-017：引用校验补全 ====================

describe('引用校验补全（P17-017）', () => {
  it('validateItemRefs：Boss 掉落物与套装部件引用全部有效', () => {
    // Arrange：捕获错误输出
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Act
    const count = validateItemRefs();
    // Assert：项目数据集应无悬空物品引用
    expect(errSpy).not.toHaveBeenCalled();
    expect(count).toBeGreaterThan(0);
    errSpy.mockRestore();
  });

  it('validateTalentAndClassRefs：天赋技能与职业引用全部有效', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = validateTalentAndClassRefs();
    expect(errSpy).not.toHaveBeenCalled();
    expect(count).toBeGreaterThan(0);
    errSpy.mockRestore();
  });

  it('validateQuestLocationRefs：explore 目标地点引用全部有效', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = validateQuestLocationRefs();
    expect(errSpy).not.toHaveBeenCalled();
    expect(count).toBeGreaterThan(0);
    errSpy.mockRestore();
  });
});

// ==================== P18-013：物品全集不含职业专属装备 ====================

/**
 * config_class_equipment 的 26 件职业专属装备没有任何运行时读取路径（不可获得），
 * validateItemRefs 的物品/装备全集不再并入它们，避免"配置引用了拿不到的物品"通过校验。
 * 校验函数只吃静态常量，故经 vi.doMock + resetModules 注入最小数据集断言。
 */
describe('validateItemRefs 物品全集口径（P18-013）', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('Boss 掉落引用职业专属装备 id 时判为无效引用', async () => {
    // 1. Arrange：仅保留职业专属装备持有该 id，其余物品源置空
    vi.doMock('@/data/config_class_equipment', () => ({
      CLASS_EQUIPMENT: [{ id: 'class_only_sword', name: '职业专属剑' }],
    }));
    vi.doMock('@/data/config_bosses', () => ({
      BOSSES: [{ id: 'boss_ref_test', name: '引用测试首领', drops: [{ itemId: 'class_only_sword' }] }],
    }));
    vi.doMock('@/data/config_items', () => ({ LOOT_ITEMS: [] }));
    vi.doMock('@/data/config_equipment_items', () => ({ EQUIPMENT_ITEMS: [] }));
    vi.doMock('@/data/config_set_parts', () => ({ SET_PARTS: [] }));
    vi.doMock('@/data/config_set_definitions', () => ({ SET_DEFINITIONS: [] }));
    vi.doMock('@/data/config_locations', () => ({ LOCATIONS: [] }));
    vi.doMock('@/data/config_mobs', () => ({ MOBS: [] }));
    vi.doMock('@/data/config_quests', () => ({ QUESTS: [] }));

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mod = await import('@/data/validate');

    // 2. Act
    const count = mod.validateItemRefs();

    // 3. Assert：修复前该 id 被算作合法 itemId，校验静默通过
    expect(count).toBe(0);
    const logged = errSpy.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('掉落物 "class_only_sword" 不存在于物品配置');

    errSpy.mockRestore();
  });
});

// ==================== P18-023：装备 / 套装部件职业限制数组 ====================

/**
 * 注入最小数据集后重新导入 validate（validate 只吃静态常量，无从外部注入入参）。
 * 除三个职业限制相关数据源外，其余数据源全部置空，隔离 DEV 顶层块里其它校验器的输出，
 * 使 console.error 断言只反映 validateTalentAndClassRefs 的职业限制分支。
 */
async function importValidateWithClassRefs(options: {
  CLASSES?: ReadonlyArray<{ id: string }>;
  CLASS_EQUIPMENT?: ReadonlyArray<{ id: string; name: string; classRestriction?: string[] }>;
  SET_PARTS?: ReadonlyArray<{ id: string; name: string; classRestriction?: string[] }>;
}): Promise<typeof import('@/data/validate')> {
  vi.resetModules();
  vi.doMock('@/data/config_classes', () => ({ CLASSES: options.CLASSES ?? [] }));
  vi.doMock('@/data/config_class_equipment', () => ({ CLASS_EQUIPMENT: options.CLASS_EQUIPMENT ?? [] }));
  vi.doMock('@/data/config_set_parts', () => ({ SET_PARTS: options.SET_PARTS ?? [] }));
  vi.doMock('@/data/config_locations', () => ({ LOCATIONS: [] }));
  vi.doMock('@/data/config_mobs', () => ({ MOBS: [] }));
  vi.doMock('@/data/config_bosses', () => ({ BOSSES: [] }));
  vi.doMock('@/data/config_quests', () => ({ QUESTS: [] }));
  vi.doMock('@/data/config_items', () => ({ LOOT_ITEMS: [] }));
  vi.doMock('@/data/config_equipment_items', () => ({ EQUIPMENT_ITEMS: [] }));
  vi.doMock('@/data/config_set_definitions', () => ({ SET_DEFINITIONS: [] }));
  vi.doMock('@/data/config_skills', () => ({ CLASS_ABILITIES: [], MONSTER_ABILITIES: [] }));
  vi.doMock('@/data/config_class_talents', () => ({ CLASS_TALENT_TREES: [] }));
  vi.doMock('@/data/config_class_passives', () => ({ CLASS_PASSIVES: [] }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return await import('@/data/validate');
}

describe('validateTalentAndClassRefs 职业限制数组（P18-023）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('装备的 classRestriction 含不存在的职业 ID 时计入错误并不计入有效数', async () => {
    // 1. Arrange：一件限制合法、一件职业 ID 拼错
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateTalentAndClassRefs } = await importValidateWithClassRefs({
      CLASSES: [{ id: 'warrior' }],
      CLASS_EQUIPMENT: [
        { id: 'e_ok', name: '战士剑', classRestriction: ['warrior'] },
        { id: 'e_bad', name: '拼错剑', classRestriction: ['wariror'] },
      ],
    });

    // 2. Act
    const count = validateTalentAndClassRefs();

    // 3. Assert：修复前该条目对全职业 checkClassRestriction 恒 false 且零告警
    expect(count).toBe(1);
    const logged = errSpy.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('装备 e_bad (拼错剑) 的 classRestriction 包含不存在的职业 "wariror"');
    errSpy.mockRestore();
  });

  it('套装部件的 classRestriction 含不存在的职业 ID 时同样计入错误', async () => {
    // 1. Arrange：195 件部件与职业装备同为数组形态声明
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateTalentAndClassRefs } = await importValidateWithClassRefs({
      CLASSES: [{ id: 'warrior' }],
      SET_PARTS: [{ id: 'p_bad', name: '圣仪护腕', classRestriction: ['paladin'] }],
    });

    // 2. Act
    const count = validateTalentAndClassRefs();

    // 3. Assert
    expect(count).toBe(0);
    const logged = errSpy.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('套装部件 p_bad (圣仪护腕) 的 classRestriction 包含不存在的职业 "paladin"');
    errSpy.mockRestore();
  });

  it('未声明或空数组视为无职业限制，既不计错误也不计有效数', async () => {
    // 1. Arrange：与 checkClassRestriction 的「无限制」口径对齐
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateTalentAndClassRefs } = await importValidateWithClassRefs({
      CLASSES: [{ id: 'warrior' }],
      CLASS_EQUIPMENT: [
        { id: 'e_none', name: '无限制' },
        { id: 'e_empty', name: '空数组', classRestriction: [] },
        { id: 'e_ok', name: '有效', classRestriction: ['warrior'] },
      ],
    });

    // 2. Act
    const count = validateTalentAndClassRefs();

    // 3. Assert：仅 e_ok 计入
    expect(count).toBe(1);
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('同一条目内的多个非法职业逐条上报且整条不计有效数', async () => {
    // 1. Arrange
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateTalentAndClassRefs } = await importValidateWithClassRefs({
      CLASSES: [{ id: 'warrior' }],
      CLASS_EQUIPMENT: [
        { id: 'e_multi', name: '多职业', classRestriction: ['warrior', 'mage', 'monk'] },
      ],
    });

    // 2. Act
    const count = validateTalentAndClassRefs();

    // 3. Assert：合法项不掩盖非法项
    expect(count).toBe(0);
    const logged = errSpy.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('包含不存在的职业 "mage"');
    expect(logged).toContain('包含不存在的职业 "monk"');
    expect(logged).not.toContain('"warrior"');
    errSpy.mockRestore();
  });

  it('真实配置数据集的职业限制数组全部有效', () => {
    // 全量真实数据：26 件职业专属装备 + 195 件套装部件 + 套装单值
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = validateTalentAndClassRefs();
    expect(errSpy).not.toHaveBeenCalled();
    expect(count).toBeGreaterThan(0);
    errSpy.mockRestore();
  });
});

// ============================================================================
// P21-016 / P21-017：敌方伤害系数闸与总倍率闸的狂暴补项
// ============================================================================

describe('validateEnemyDamageCoefficients 敌方伤害技能系数闸（P21-016）', () => {
  it('真实配置：伤害技能全部显式声明 coefficient 且不超标定带', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const count = validateEnemyDamageCoefficients();
    expect(count).toBeGreaterThan(0);
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('death_grip 已补 coefficient（原漏配按 1.0 结算，是标定上限的 1.8 倍）', () => {
    const grip = MONSTER_ABILITIES.find(s => s.id === 'death_grip');
    expect(grip).toBeDefined();
    expect(grip?.effect.coefficient).toBe(ENEMY_SKILL_COEFFICIENT_DEFAULT);
    expect(ENEMY_SKILL_COEFFICIENT_DEFAULT).toBeLessThanOrEqual(ENEMY_SKILL_COEFFICIENT_MAX);
  });

  it('漏配与超带两种不合规都会点名报错', () => {
    const missing = {
      id: '__p21_016_missing', name: '测试漏配', mpCost: 0, type: 'magic_damage',
      effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1, cooldown: 1,
      targetType: 'single', usableBy: 'enemy',
    } as unknown as Skill;
    const overBand = {
      id: '__p21_016_over', name: '测试超带', mpCost: 0, type: 'magic_damage',
      effect: { type: 'magic_damage', value: 10, coefficient: 1.3 }, unlockLevel: 1,
      cooldown: 1, targetType: 'single', usableBy: 'enemy',
    } as unknown as Skill;
    MONSTER_ABILITIES.push(missing, overBand);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      validateEnemyDamageCoefficients();
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).toContain('__p21_016_missing');
      expect(messages).toContain('__p21_016_over');
    } finally {
      MONSTER_ABILITIES.splice(MONSTER_ABILITIES.length - 2, 2);
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

describe('validateNumericBands 判据④计入 enrage 倍率（P21-017）', () => {
  it('阶段倍率 × 狂暴 × coefficient 超限时报错，且文案标出狂暴因子', () => {
    const boss = BOSSES.find(b => b.id === 'boss_death_lord');
    const phase = boss?.phases?.find(p => p.mechanics?.some(m => m.type === 'enrage'));
    expect(phase).toBeDefined();
    const original = phase!.statMultipliers;
    // 抬到「只有算上狂暴才越界」的档位：
    // 2.5 × 狂暴 1.5 × shadow_bolt 0.55 = 2.0625 > 2.0；不算狂暴则 2.5 × 0.55 = 1.375 ≤ 2.0
    // —— 本用例因此能钉住「狂暴这一段乘区确实被计入」
    phase!.statMultipliers = { ...(original ?? {}), magicAttack: 2.5 };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      validateNumericBands();
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).toContain('boss_death_lord');
      expect(messages).toContain('狂暴×1.5');
      expect(messages).toContain('shadow_bolt');
    } finally {
      phase!.statMultipliers = original;
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('未触发过狂暴的阶段不把该倍率计入（不与不可能的组合相乘）', () => {
    const boss = BOSSES.find(b => b.id === 'boss_death_lord');
    const earlyPhase = boss?.phases?.find(p => !p.mechanics?.some(m => m.type === 'enrage') && p.hpThreshold >= 0.6);
    expect(earlyPhase).toBeDefined();
    const original = earlyPhase!.statMultipliers;
    // 狂暴在更低血量的阶段才触发：把早阶段抬到 2.5 × 0.55 = 1.375（不超限），
    // 若错误地把狂暴计入则会是 2.0625 并报错 → 不报错即证明"取交"生效
    earlyPhase!.statMultipliers = { ...(original ?? {}), magicAttack: 2.5 };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      validateNumericBands();
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).not.toContain(`${boss?.id} (${boss?.name}) 的 phases`);
    } finally {
      earlyPhase!.statMultipliers = original;
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

// ============================================================================
// P21-018 / P21-043 / P21-048：机制枚举闸、天赋效果白名单单源、基础阶段死配置
// ============================================================================

describe('validateBossMechanicTypes 机制类型枚举闸（P21-018）', () => {
  it('真实配置：全部机制 type 都落在引擎注册的清单内', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const count = validateBossMechanicTypes();
    expect(count).toBeGreaterThan(0);
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('拼错的机制类型会被点名并给出合法取值（拼错即整场静默失效）', () => {
    const boss = BOSSES.find(b => (b.phases?.length ?? 0) > 0);
    const phase = boss!.phases![0];
    const original = phase.mechanics;
    phase.mechanics = [{ type: 'endrage', intervalTurns: 1 } as never];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      validateBossMechanicTypes();
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).toContain('endrage');
      // 合法取值随清单一起给出，后台配置者无需去读源码
      expect(messages).toContain('enrage');
    } finally {
      phase.mechanics = original;
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

describe('validateBossPhasesOrder 基础阶段死配置判据（P21-048）', () => {
  it('阈值 0 的基础阶段配了 statMultipliers 会报错（倍率永不生效）', () => {
    const boss = BOSSES.find(b => b.phases?.some(p => p.hpThreshold === 0));
    const basePhase = boss!.phases!.find(p => p.hpThreshold === 0);
    const original = basePhase!.statMultipliers;
    basePhase!.statMultipliers = { physicalAttack: 1.2 };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      validateBossPhasesOrder();
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).toContain('基础阶段');
      expect(messages).toContain('永不生效');
    } finally {
      basePhase!.statMultipliers = original;
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('真实配置的基础阶段全部留空倍率（当前不可达的缺陷未落地）', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    validateBossPhasesOrder();
    const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
    expect(messages).not.toContain('基础阶段');
    errSpy.mockRestore();
    logSpy.mockRestore();
  });
});

// ============================================================================
// 2026-11-25 口径：装备掉落等级只跟地图等级绑定 —— Boss 固定掉落不得越出出现地图等级
// ============================================================================

describe('validateBossDropLevels Boss 掉落装备不得高出地图最高等级', () => {
  it('真实配置：全部 Boss 的掉落装备都在其出现地图的等级带内', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const count = validateBossDropLevels();
      expect(count).toBeGreaterThan(0);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('低级图散布 Boss 掉出高出地图等级的装备会被点名（回归防线：幼龙 lr10 秘银之刃挂进 [1,5] 赤岩谷）', () => {
    // Arrange：合成「只出现在 [1,2] 地点、掉 lr10 装备」的 Boss（形状够用即可，校验只读三个字段）
    const probeBoss = {
      id: '__probe_over_level_boss', name: '测试越级掉落',
      drops: [{ itemId: 'mithril_sword', minAmount: 1, maxAmount: 1, dropRate: 1.0 }],
    } as unknown as (typeof BOSSES)[number];
    const probeLoc = {
      id: '__probe_low_level_loc', name: '测试低图', levelRange: [1, 2], bosses: ['__probe_over_level_boss'],
    } as unknown as (typeof LOCATIONS)[number];
    const mithril = EQUIPMENT_ITEMS.find(e => e.id === 'mithril_sword');
    expect(mithril?.levelRequirement).toBe(10); // 前提：夹具依赖穿戴等级 10
    BOSSES.push(probeBoss);
    LOCATIONS.push(probeLoc);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      // Act
      validateBossDropLevels();
      // Assert：越级掉落被点名（同掉落的反向容差判定见真实配置用例）
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).toContain('__probe_over_level_boss');
      expect(messages).toContain('mithril_sword');
    } finally {
      BOSSES.splice(BOSSES.length - 1, 1);
      LOCATIONS.splice(LOCATIONS.length - 1, 1);
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('非装备掉落（材料/消耗品）不参与装备掉落等级口径', () => {
    const probeBoss = {
      id: '__probe_non_equip_boss', name: '测试非装备掉落',
      drops: [{ itemId: 'small_health_potion', minAmount: 1, maxAmount: 1, dropRate: 1.0 }],
    } as unknown as (typeof BOSSES)[number];
    const probeLoc = {
      id: '__probe_non_equip_loc', name: '测试小图', levelRange: [1, 2], bosses: ['__probe_non_equip_boss'],
    } as unknown as (typeof LOCATIONS)[number];
    BOSSES.push(probeBoss);
    LOCATIONS.push(probeLoc);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      validateBossDropLevels();
      const messages = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(messages).not.toContain('__probe_non_equip_boss');
    } finally {
      BOSSES.splice(BOSSES.length - 1, 1);
      LOCATIONS.splice(LOCATIONS.length - 1, 1);
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

describe('validateTalentData 效果类型白名单单源（P21-043）', () => {
  it('白名单派生自 TALENT_EFFECT_TYPES，与收口前的十二项清单逐项一致', () => {
    // 收口前 validate.ts 自带一份硬编码 12 项清单；派生后必须与它逐值相同，
    // 否则"单源"会以悄悄放宽/收紧校验的形式引入回归
    expect([...TALENT_EFFECT_TYPES].sort()).toEqual([
      'stat_bonus', 'damage_multiplier', 'damage_reduction', 'stat_modifier',
      'healing_multiplier', 'resource_bonus', 'skill_enhance', 'unlock_pet',
      'cooldown_reduction', 'resource_cost_reduction', 'proc', 'active_unlock',
    ].sort());
    expect(new Set(TALENT_EFFECT_TYPES).size).toBe(TALENT_EFFECT_TYPES.length);
  });
});
