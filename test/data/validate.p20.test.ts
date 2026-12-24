/**
 * @fileoverview P20 轮新增数据校验器的单元测试
 * @description
 *   覆盖 `src/data/validate.ts` 中随 P20 修复新增的校验器：
 *   - `validateBossLevelRanges()`：Boss 的 `baseLevel` 必须声明且等于其出现等级档中点（N13 口径）
 *   - `validateBossMechanicCombos()`：同一阶段同时配 `stun_player` + `damage_shield` 时告警
 *   - `validateEnemyHealSkills()`：敌方治疗量以 `effect.value` 为权威（P20-033①）
 *   - `validateNumericBands()`：collect 可完成性 / 阶段×技能总倍率 / 高危小怪技能池（P20-036）
 *   - `validateSkillBuffs()`：buffs 合法集合收口到 `isEffectType`（P20-036）
 *
 *   各校验器直接读取模块级导入的 `LOCATIONS` / `BOSSES` 等数据集，因此本文件用 `vi.doMock`
 *   注入**构造的内存数据集**后重新 import 校验模块，直接测函数本体——
 *   不依赖"真实 src/data 恰好不含违例"（真实数据的正确性由
 *   `test/data/balance-invariants.test.ts` 与 DEV 期自动校验保证）。
 *
 * @see src/data/validate.ts
 * @see test/data/balance-invariants.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

/** 区域夹具（字段取 validate.ts 实际读取的子集） */
interface LocFixture {
  id: string;
  name: string;
  levelRange: [number, number];
  enemies: string[];
  bosses: string[];
}

/** Boss 夹具（含 baseLevel 与阶段机制，其余字段给足 validate.ts 其它校验器读取的必填项） */
interface BossFixture {
  id: string;
  name: string;
  maxHp: number;
  damage: [number, number];
  xp: number;
  gold: number;
  dangerLevel: string;
  isBoss: true;
  baseLevel?: number;
  skillPool?: string[];
  drops?: Array<{ itemId: string; minAmount: number; maxAmount: number; dropRate: number }>;
  phases?: Array<{
    hpThreshold: number;
    name: string;
    statMultipliers?: Record<string, number>;
    mechanics: Array<{ type: string; intervalTurns: number; params?: Record<string, number> }>;
  }>;
}

/** 生成一个合规 Boss 夹具 */
function makeBoss(id: string, extra: Partial<BossFixture> = {}): BossFixture {
  return {
    id,
    name: `测试Boss-${id}`,
    maxHp: 100,
    damage: [10, 20],
    xp: 10,
    gold: 5,
    dangerLevel: '普通',
    isBoss: true,
    ...extra
  };
}

/** 生成一个合规区域夹具 */
function makeLocation(id: string, levelRange: [number, number], bosses: string[]): LocFixture {
  return { id, name: `测试区域-${id}`, levelRange, enemies: [], bosses };
}

/**
 * 注入夹具并重新加载校验模块
 *
 * `vi.resetModules()` + `vi.doMock` + 动态 import：让 validate.ts 在**本次调用**的
 * 夹具数据集下重新求值（其模块级 `import.meta.env.DEV` 自动校验块也会重跑，
 * 输出由测试内的 console 桩吞掉）。
 *
 * @param locations - LOCATIONS 夹具
 * @param bosses - BOSSES 夹具
 * @param skills - MONSTER_ABILITIES 夹具（缺省注入空数组）
 * @param extra - P20-036 新增判据所需的数据集：任务 / 掉落物 / 小怪 / 职业技能
 */
async function loadValidate(
  locations: LocFixture[],
  bosses: BossFixture[],
  skills?: unknown[],
  extra: {
    quests?: unknown[];
    lootItems?: unknown[];
    mobs?: unknown[];
    classSkills?: unknown[];
  } = {}
) {
  vi.resetModules();
  vi.doMock('@/data/config_locations', () => ({ LOCATIONS: locations }));
  vi.doMock('@/data/config_bosses', () => ({ BOSSES: bosses }));
  // P20-033①：敌方治疗口径校验器读 MONSTER_ABILITIES，注入夹具时一并替换
  // P20-036：CLASS_ABILITIES 也需可控（validateSkillBuffs 的 buffs 合法集合用例）
  // 其余未注入的校验器只会打日志，不影响本用例断言
  if (skills || extra.classSkills) {
    vi.doMock('@/data/config_skills', () => ({
      MONSTER_ABILITIES: skills ?? [],
      CLASS_ABILITIES: extra.classSkills ?? []
    }));
  }
  // P20-036：数值区间判据读 QUESTS / LOOT_ITEMS / MOBS
  if (extra.quests) vi.doMock('@/data/config_quests', () => ({ QUESTS: extra.quests }));
  if (extra.lootItems) vi.doMock('@/data/config_items', () => ({ LOOT_ITEMS: extra.lootItems }));
  if (extra.mobs) vi.doMock('@/data/config_mobs', () => ({ MOBS: extra.mobs }));
  return await import('@/data/validate');
}

/** 取出某 spy 的全部文本参数拼接结果，便于按内容断言（DEV 块里其它校验器也会打日志） */
function loggedText(spy: MockInstance): string {
  return spy.mock.calls.map(call => call.map(arg => String(arg)).join(' ')).join('\n');
}

/** console.warn / console.error 的 spy，测试内按内容断言；console.log 仅静音（DEV 校验块会打通过日志） */
let warnSpy: MockInstance;
let errorSpy: MockInstance;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.doUnmock('@/data/config_locations');
  vi.doUnmock('@/data/config_bosses');
  vi.doUnmock('@/data/config_skills');
  vi.doUnmock('@/data/config_quests');
  vi.doUnmock('@/data/config_items');
  vi.doUnmock('@/data/config_mobs');
  vi.resetModules();
  vi.restoreAllMocks();
});

describe('validateBossLevelRanges（Boss 面板标定等级，N13 口径）', () => {
  it('baseLevel 等于出现等级档中点时计数且不报错', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [makeLocation('loc_mid', [10, 14], ['boss_mid'])],
      [makeBoss('boss_mid', { baseLevel: 10 })]
    );

    expect(validateBossLevelRanges()).toBe(1);
    expect(loggedText(errorSpy)).not.toContain('baseLevel');
  });

  it('跨多个等级档时按「最小档 + 最大档」的中点校验，两个区域各计 1 对', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [
        makeLocation('loc_low', [5, 10], ['boss_spread']),
        makeLocation('loc_high', [15, 20], ['boss_spread'])
      ],
      [makeBoss('boss_spread', { baseLevel: 10 })]
    );

    expect(validateBossLevelRanges()).toBe(2);
    expect(loggedText(errorSpy)).not.toContain('baseLevel');
  });

  it('baseLevel 与出现档中点不一致时报错且不计入通过数', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [
        makeLocation('loc_low', [1, 5], ['boss_stale']),
        makeLocation('loc_high', [17, 20], ['boss_stale'])
      ],
      // 档位 1 与 17 → 中点 9；声明 17 会把低等级区削得过狠（或反过来把高档抬得过高）
      [makeBoss('boss_stale', { baseLevel: 17 })]
    );

    expect(validateBossLevelRanges()).toBe(0);
    const errorText = loggedText(errorSpy);
    expect(errorText).toContain('boss_stale');
    expect(errorText).toContain('baseLevel 17');
    expect(errorText).toContain('中点 9');
  });

  it('出现在区域里的 Boss 缺声明 baseLevel 时报错（N13 要消灭的静默不缩放缺口）', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [makeLocation('loc_any', [1, 5], ['boss_unspecified'])],
      [makeBoss('boss_unspecified')]
    );

    expect(validateBossLevelRanges()).toBe(0);
    expect(loggedText(errorSpy)).toContain('未声明 baseLevel');
  });

  it('baseLevel 不是正整数时报错', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [makeLocation('loc_mid', [10, 14], ['boss_bad'])],
      [makeBoss('boss_bad', { baseLevel: 10.5 })]
    );

    expect(validateBossLevelRanges()).toBe(0);
    expect(loggedText(errorSpy)).toContain('不是正整数');
  });

  it('未被任何区域引用的 Boss 不参与本校验（交给引用完整性校验）', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [makeLocation('loc_mid', [10, 14], ['boss_used'])],
      [makeBoss('boss_used', { baseLevel: 10 }), makeBoss('boss_unused')]
    );

    expect(validateBossLevelRanges()).toBe(1);
    expect(loggedText(errorSpy)).not.toContain('boss_unused');
  });
});

describe('validateBossMechanicCombos（同阶段眩晕 + 回盾组合告警）', () => {
  it('同一阶段同时配 stun_player + damage_shield 时告警且不计入通过数', async () => {
    const { validateBossMechanicCombos } = await loadValidate([], [
      makeBoss('boss_combo', {
        phases: [
          {
            hpThreshold: 0.5,
            name: '山崩',
            mechanics: [
              { type: 'damage_shield', intervalTurns: 3, params: { shieldAmount: 30 } },
              { type: 'stun_player', intervalTurns: 4 }
            ]
          },
          { hpThreshold: 0, name: '正常', mechanics: [] }
        ]
      })
    ]);

    expect(validateBossMechanicCombos()).toBe(0);
    const warnText = loggedText(warnSpy);
    expect(warnText).toContain('boss_combo');
    expect(warnText).toContain('stun_player + damage_shield');
    expect(warnText).toContain('山崩');
  });

  it('两类机制分处不同阶段时不告警（阶段隔离是合法配置）', async () => {
    const { validateBossMechanicCombos } = await loadValidate([], [
      makeBoss('boss_split', {
        phases: [
          { hpThreshold: 0.5, name: '护盾', mechanics: [{ type: 'damage_shield', intervalTurns: 3 }] },
          { hpThreshold: 0.2, name: '眩晕', mechanics: [{ type: 'stun_player', intervalTurns: 4 }] }
        ]
      })
    ]);

    expect(validateBossMechanicCombos()).toBe(1);
    expect(loggedText(warnSpy)).not.toContain('stun_player + damage_shield');
  });

  it('组合命中只告警不抛错（后台可调参，不能因灰区配置阻断启动）', async () => {
    const { validateBossMechanicCombos } = await loadValidate([], [
      makeBoss('boss_combo_2', {
        phases: [{
          hpThreshold: 0,
          name: '常驻',
          mechanics: [
            { type: 'stun_player', intervalTurns: 3 },
            { type: 'damage_shield', intervalTurns: 2 }
          ]
        }]
      })
    ]);

    expect(() => validateBossMechanicCombos()).not.toThrow();
  });

  it('无 phases 的 Boss 计入通过数', async () => {
    const { validateBossMechanicCombos } = await loadValidate([], [
      makeBoss('boss_plain'),
      makeBoss('boss_plain_2', { phases: [] })
    ]);

    expect(validateBossMechanicCombos()).toBe(2);
  });
});

/**
 * P20-033①：敌方治疗技能的治疗量以 `effect.value` 为权威（缺省才回落 maxHp 比例），
 * `coefficient` 不参与治疗量。本校验器把该口径固定在配置层，避免再出现
 * "配了不生效、后台改了没反馈"的死配置（`soul_drain` 配的 value 曾被完全忽略）。
 */
describe('validateEnemyHealSkills（敌方治疗技能配置 vs 治疗口径）', () => {
  /** 生成一个敌方技能夹具（字段取本校验器实际读取的子集） */
  function makeMonsterSkill(o: Record<string, unknown> = {}) {
    return {
      id: 'sk_heal', name: '治疗', type: 'health_restore',
      effect: { type: 'health_restore', value: 25 },
      ...o
    };
  }

  it('health_restore 未配 coefficient 时计入通过数且不报错', async () => {
    const { validateEnemyHealSkills } = await loadValidate([], [], [
      makeMonsterSkill(),
      makeMonsterSkill({ id: 'sk_heal_2', effect: { type: 'health_restore', value: 0 } })
    ]);

    expect(validateEnemyHealSkills()).toBe(2);
    expect(loggedText(errorSpy)).not.toContain('治疗量不与攻击力挂钩');
  });

  it('health_restore 配了 coefficient 时报错且不计数（配置不生效需被看见）', async () => {
    const { validateEnemyHealSkills } = await loadValidate([], [], [
      makeMonsterSkill(),
      makeMonsterSkill({ id: 'sk_bad', name: '错误治疗', effect: { type: 'health_restore', value: 20, coefficient: 1.2 } })
    ]);

    expect(validateEnemyHealSkills()).toBe(1);
    expect(loggedText(errorSpy)).toContain('sk_bad');
    expect(loggedText(errorSpy)).toContain('治疗量不与攻击力挂钩');
  });

  it('非治疗类技能不参与本校验', async () => {
    const { validateEnemyHealSkills } = await loadValidate([], [], [
      makeMonsterSkill({ id: 'sk_atk', type: 'magic_damage', effect: { type: 'magic_damage', value: 30, coefficient: 0.5 } })
    ]);

    expect(validateEnemyHealSkills()).toBe(0);
    expect(loggedText(errorSpy)).not.toContain('sk_atk');
  });
});

// ============================================================================
// P20-036：validateNumericBands 三条数值判据
// ============================================================================

/**
 * validateNumericBands 专用装载器
 *
 * `validateNumericBands` 同时读 QUESTS / LOOT_ITEMS / MOBS / LOCATIONS / BOSSES /
 * MONSTER_ABILITIES，且返回值是"通过的断言条目数"。若某一路数据集不注入夹具而落到
 * **真实配置**，真实数据也会往通过数里累加，计数断言就失去意义，故本装载器
 * 把六路数据集**全部**显式注入（未指定的按空数组），让每个用例的计数只来自夹具本身。
 */
async function loadNumeric(over: {
  locations?: LocFixture[];
  bosses?: BossFixture[];
  skills?: unknown[];
  quests?: unknown[];
  lootItems?: unknown[];
  mobs?: unknown[];
  classSkills?: unknown[];
} = {}) {
  return loadValidate(over.locations ?? [], over.bosses ?? [], over.skills ?? [], {
    quests: over.quests ?? [],
    lootItems: over.lootItems ?? [],
    mobs: over.mobs ?? [],
    classSkills: over.classSkills ?? []
  });
}

/** 生成一个 collect 任务夹具（字段取 validateNumericBands 实际读取的子集） */
function makeCollectQuest(
  id: string,
  boardId: string,
  objective: Record<string, unknown>
): unknown {
  return {
    id,
    title: `测试任务-${id}`,
    type: 'collect',
    boardId,
    levelRequirement: 1,
    xpReward: 0,
    goldReward: 0,
    objectives: [{ key: 'obj', type: 'collect', target: 1, ...objective }]
  };
}

/** 生成一个掉落物夹具（collect 目标物恒为消耗品/材料，装备不参与本判据） */
function makeLootItem(id: string, level: number): unknown {
  return { id, name: `测试物品-${id}`, kind: 'material', rarity: 'rare', level, value: 10 };
}

/** 生成一个小怪夹具 */
function makeMob(id: string, dangerLevel: string, skillPool?: string[]): unknown {
  return { id, name: `测试小怪-${id}`, dangerLevel, ...(skillPool ? { skillPool } : {}) };
}

/** 生成一个敌方伤害技能夹具 */
function makeDamageSkill(id: string, type: 'magic_damage' | 'physical_damage', coefficient: number): unknown {
  return { id, name: `测试技能-${id}`, type, effect: { type, value: 20, coefficient } };
}

/** 生成一个带掉落的 Boss 夹具（③ 的"唯一来源是 Boss 掉落"场景） */
function makeBossWithDrop(id: string, itemId: string, minAmount: number, maxAmount: number, dropRate: number) {
  return makeBoss(id, { drops: [{ itemId, minAmount, maxAmount, dropRate }] });
}

describe('validateNumericBands ③（collect 任务目标量的可完成性）', () => {
  it('collect 目标未声明 itemId 时报错且不计数（引用缺失同样不可完成）', async () => {
    const { validateNumericBands } = await loadNumeric({
      quests: [makeCollectQuest('q1', 'loc_a', { target: 3 })]
    });

    expect(validateNumericBands()).toBe(0);
    expect(loggedText(errorSpy)).toContain('未声明 itemId');
  });

  it('target 小于 1 时报错（永远无法完成的收集目标）', async () => {
    const { validateNumericBands } = await loadNumeric({
      quests: [makeCollectQuest('q_zero', 'loc_a', { target: 0, itemId: 'gem' })],
      lootItems: [makeLootItem('gem', 1)]
    });

    expect(validateNumericBands()).toBe(0);
    const text = loggedText(errorSpy);
    expect(text).toContain('q_zero');
    expect(text).toContain('小于 1');
  });

  it('目标物既无区域掉落池可达也无 Boss 掉落时报错（配置两列互不引用的典型后果）', async () => {
    const { validateNumericBands } = await loadNumeric({
      locations: [makeLocation('loc_a', [1, 5], [])],
      quests: [makeCollectQuest('q_orphan', 'loc_a', { target: 5, itemId: 'gem_high' })],
      lootItems: [makeLootItem('gem_high', 99)]
    });

    expect(validateNumericBands()).toBe(0);
    const text = loggedText(errorSpy);
    expect(text).toContain('gem_high');
    expect(text).toContain('无任何获取来源');
  });

  it('唯一来源是 Boss 掉落且所需场次超上限时报错', async () => {
    const { validateNumericBands } = await loadNumeric({
      locations: [makeLocation('loc_a', [1, 5], ['boss_g'])],
      bosses: [makeBossWithDrop('boss_g', 'gem_high', 1, 2, 1.0)],
      quests: [makeCollectQuest('q_farm', 'loc_a', { target: 100, itemId: 'gem_high' })],
      lootItems: [makeLootItem('gem_high', 99)]
    });

    expect(validateNumericBands()).toBe(0);
    const text = loggedText(errorSpy);
    expect(text).toContain('q_farm');
    expect(text).toContain('超过上限 8 场');
  });

  it('唯一来源是 Boss 掉落但所需场次在上限内时计入通过数', async () => {
    const { validateNumericBands } = await loadNumeric({
      locations: [makeLocation('loc_a', [1, 5], ['boss_g'])],
      bosses: [makeBossWithDrop('boss_g', 'gem_high', 1, 2, 1.0)],
      // 单场期望 1.5 → 3 个目标需 2 场，落在 8 场以内
      quests: [makeCollectQuest('q_ok', 'loc_a', { target: 3, itemId: 'gem_high' })],
      lootItems: [makeLootItem('gem_high', 99)]
    });

    expect(validateNumericBands()).toBe(1);
    expect(loggedText(errorSpy)).not.toContain('q_ok');
  });

  it('目标物在板面区域内拿不到时只告警、仍计入通过数（跨区域刷取是灰区而非非法）', async () => {
    const { validateNumericBands } = await loadNumeric({
      locations: [makeLocation('loc_board', [1, 5], []), makeLocation('loc_far', [10, 20], [])],
      quests: [makeCollectQuest('q_cross', 'loc_board', { target: 5, itemId: 'gem_mid' })],
      lootItems: [makeLootItem('gem_mid', 10)]
    });

    expect(validateNumericBands()).toBe(1);
    const warnText = loggedText(warnSpy);
    expect(warnText).toContain('q_cross');
    expect(warnText).toContain('跨区域刷取');
    expect(loggedText(errorSpy)).not.toContain('q_cross');
  });

  it('目标物在板面区域内可直接掉落时不告警', async () => {
    const { validateNumericBands } = await loadNumeric({
      locations: [makeLocation('loc_board', [1, 5], [])],
      quests: [makeCollectQuest('q_local', 'loc_board', { target: 5, itemId: 'gem_low' })],
      lootItems: [makeLootItem('gem_low', 1)]
    });

    expect(validateNumericBands()).toBe(1);
    expect(loggedText(warnSpy)).not.toContain('跨区域刷取');
  });
});

describe('validateNumericBands ④（阶段倍率 × 技能 coefficient 总上限）', () => {
  it('叠乘总倍率超上限时报错（P20-034 的收口不回潮）', async () => {
    const { validateNumericBands } = await loadNumeric({
      bosses: [makeBoss('boss_over', {
        skillPool: ['sk_bolt'],
        phases: [{ hpThreshold: 0.5, name: '狂怒', statMultipliers: { magicAttack: 1.5 }, mechanics: [] }]
      })],
      skills: [makeDamageSkill('sk_bolt', 'magic_damage', 1.4)]
    });

    expect(validateNumericBands()).toBe(0);
    const text = loggedText(errorSpy);
    expect(text).toContain('boss_over');
    expect(text).toContain('sk_bolt');
    expect(text).toContain('超过总倍率上限 2');
  });

  it('叠乘总倍率在上限内时逐个「阶段 × 技能」配对计入通过数', async () => {
    const { validateNumericBands } = await loadNumeric({
      bosses: [makeBoss('boss_ok', {
        skillPool: ['sk_bolt'],
        phases: [
          { hpThreshold: 0.5, name: '狂怒', statMultipliers: { magicAttack: 1.5 }, mechanics: [] },
          { hpThreshold: 0, name: '基础', mechanics: [] }
        ]
      })],
      skills: [makeDamageSkill('sk_bolt', 'magic_damage', 0.5)]
    });

    // 两个阶段各一条断言：1.5×0.5 与 1（未配乘数）×0.5
    expect(validateNumericBands()).toBe(2);
    expect(loggedText(errorSpy)).not.toContain('超过总倍率上限');
  });

  it('伤害类技能按技能类型取对应攻击属性的乘数（物理技能不受 magicAttack 倍率影响）', async () => {
    const { validateNumericBands } = await loadNumeric({
      bosses: [makeBoss('boss_phys', {
        skillPool: ['sk_slam'],
        phases: [{
          hpThreshold: 0.5,
          name: '狂暴',
          statMultipliers: { magicAttack: 1.5, physicalAttack: 1.2 },
          mechanics: []
        }]
      })],
      skills: [makeDamageSkill('sk_slam', 'physical_damage', 1.5)]
    });

    // 1.2 × 1.5 = 1.8 ≤ 2.0；若错取 magicAttack（1.5 × 1.5 = 2.25）则会报错
    expect(validateNumericBands()).toBe(1);
    expect(loggedText(errorSpy)).not.toContain('boss_phys');
  });

  it('非伤害类技能不参与总倍率判据（治疗 / buff / debuff 各有自定口径）', async () => {
    const { validateNumericBands } = await loadNumeric({
      bosses: [makeBoss('boss_buff', {
        skillPool: ['sk_cry', 'sk_heal'],
        phases: [{ hpThreshold: 0.5, name: '狂怒', statMultipliers: { magicAttack: 1.5 }, mechanics: [] }]
      })],
      skills: [
        { id: 'sk_cry', name: '战吼', type: 'buff', effect: { type: 'buff', value: 10 } },
        { id: 'sk_heal', name: '治疗', type: 'health_restore', effect: { type: 'health_restore', value: 25 } }
      ]
    });

    expect(validateNumericBands()).toBe(0);
    expect(loggedText(errorSpy)).not.toContain('boss_buff');
  });

  it('无阶段或无 skillPool 的 Boss 不产生断言条目', async () => {
    const { validateNumericBands } = await loadNumeric({
      bosses: [
        makeBoss('boss_nophase', { skillPool: ['sk_bolt'] }),
        makeBoss('boss_nopool', {
          phases: [{ hpThreshold: 0, name: '基础', statMultipliers: { magicAttack: 1.5 }, mechanics: [] }]
        })
      ],
      skills: [makeDamageSkill('sk_bolt', 'magic_damage', 1.4)]
    });

    expect(validateNumericBands()).toBe(0);
    expect(loggedText(errorSpy)).not.toContain('超过总倍率上限');
  });
});

describe('validateNumericBands ⑤（危险及以上的小怪必须有 skillPool）', () => {
  it('dangerLevel 为「危险」且无 skillPool 的小怪报错', async () => {
    const { validateNumericBands } = await loadNumeric({ mobs: [makeMob('mob_wraith', '危险')] });

    expect(validateNumericBands()).toBe(0);
    const text = loggedText(errorSpy);
    expect(text).toContain('mob_wraith');
    expect(text).toContain('未配置 skillPool');
  });

  it('「普通」/「困难」的小怪保持纯普攻是合法设计，既不计错误也不计通过数', async () => {
    const { validateNumericBands } = await loadNumeric({
      mobs: [makeMob('mob_gnoll', '普通'), makeMob('mob_ogre', '困难')]
    });

    expect(validateNumericBands()).toBe(0);
    expect(loggedText(errorSpy)).not.toContain('未配置 skillPool');
  });

  it('高危档小怪配了 skillPool 时计入通过数', async () => {
    const { validateNumericBands } = await loadNumeric({
      mobs: [
        makeMob('mob_ghoul', '危险', ['cleave']),
        makeMob('mob_wraith', '致命', ['shadow_strike'])
      ]
    });

    expect(validateNumericBands()).toBe(2);
    expect(loggedText(errorSpy)).not.toContain('未配置 skillPool');
  });
});

/**
 * 真实数据集上的"无违例"回归锁。
 *
 * 上面所有用例都用夹具证明**断言会触发**，本用例证明**现网数据满足断言**——
 * 两者缺一，校验器就只是装饰：只有夹具测试无法发现"判据写错到永不触发"，
 * 只有真实数据测试无法发现"判据被改松"。本批的调平（15 个敌方技能系数收口、
 * 23 只危险档小怪补技能池）正是靠这条用例兜住的。
 */
describe('validateNumericBands（真实 src/data 数据集无违例）', () => {
  it('现网数据的三条数值判据全部成立', async () => {
    vi.resetModules();
    const { validateNumericBands } = await import('@/data/validate');

    const passed = validateNumericBands();
    expect(passed).toBeGreaterThan(0);
    expect(loggedText(errorSpy)).not.toContain('数值区间存在');
    expect(loggedText(warnSpy)).not.toContain('跨区域刷取');
  });
});

/**
 * P20-036：`validateSkillBuffs` 原在校验器内另立一份 15 项硬编码清单，
 * 而 `EffectType` 已含 `taunt` / `defend_stance` 共 17 项 —— 配了这两个类型的技能
 * 会被误报非法。现改走 `isEffectType` 单一来源。
 */
describe('validateSkillBuffs（buffs 合法集合收口到 isEffectType）', () => {
  function makeClassSkill(id: string, buffType: string): unknown {
    return {
      class_id: 'warrior',
      skills: [{ id, name: `技能-${id}`, buffs: [{ type: buffType, value: 10, turns: 2 }] }]
    };
  }

  it('taunt / defend_stance 不再被误报为非法效果类型', async () => {
    const { validateSkillBuffs } = await loadNumeric({
      classSkills: [makeClassSkill('s_taunt', 'taunt'), makeClassSkill('s_defend', 'defend_stance')]
    });

    expect(validateSkillBuffs()).toBe(2);
    expect(loggedText(errorSpy)).not.toContain('不在 EffectType 联合中');
  });

  it('真正的非法类型仍然报错（收口不等于放宽）', async () => {
    const { validateSkillBuffs } = await loadNumeric({
      classSkills: [makeClassSkill('s_bad', 'not_an_effect')]
    });

    expect(validateSkillBuffs()).toBe(0);
    expect(loggedText(errorSpy)).toContain('不在 EffectType 联合中');
    expect(loggedText(errorSpy)).toContain('not_an_effect');
  });
});
