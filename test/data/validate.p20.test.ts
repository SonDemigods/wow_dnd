/**
 * @fileoverview P20-003 新增的两个 Boss 数据校验器单元测试
 * @description
 *   覆盖 `src/data/validate.ts` 中随 P20-003 修复④新增的：
 *   - `validateBossLevelRanges()`：Boss 的 `baseLevel` 必须被其出现区域的 `levelRange` 覆盖
 *   - `validateBossMechanicCombos()`：同一阶段同时配 `stun_player` + `damage_shield` 时告警
 *
 *   两个校验器直接读取模块级导入的 `LOCATIONS` / `BOSSES`，因此本文件用 `vi.doMock`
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
  phases?: Array<{
    hpThreshold: number;
    name: string;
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
 */
async function loadValidate(locations: LocFixture[], bosses: BossFixture[]) {
  vi.resetModules();
  vi.doMock('@/data/config_locations', () => ({ LOCATIONS: locations }));
  vi.doMock('@/data/config_bosses', () => ({ BOSSES: bosses }));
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
  vi.resetModules();
  vi.restoreAllMocks();
});

describe('validateBossLevelRanges（Boss 基准等级 vs 区域等级段）', () => {
  it('baseLevel 落在区域 levelRange 内时计数且不报错', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [makeLocation('loc_mid', [10, 14], ['boss_mid'])],
      [makeBoss('boss_mid', { baseLevel: 12 })]
    );

    expect(validateBossLevelRanges()).toBe(1);
    expect(loggedText(errorSpy)).not.toContain('基准等级');
  });

  it('baseLevel 等于 levelRange 两端（边界值）均视为覆盖', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [
        makeLocation('loc_low_edge', [10, 14], ['boss_at_min']),
        makeLocation('loc_high_edge', [10, 14], ['boss_at_max'])
      ],
      [makeBoss('boss_at_min', { baseLevel: 10 }), makeBoss('boss_at_max', { baseLevel: 14 })]
    );

    expect(validateBossLevelRanges()).toBe(2);
    expect(loggedText(errorSpy)).not.toContain('基准等级');
  });

  it('Boss 越级出现在低级区域时报错且不计入通过数（P20-003 修复④的回归锁）', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      // 冰霜巨人式配置：基准 16 级的 Boss 挂进 Lv5-10 区域
      [makeLocation('loc_low', [5, 10], ['boss_strong'])],
      [makeBoss('boss_strong', { baseLevel: 16 })]
    );

    expect(validateBossLevelRanges()).toBe(0);
    const errorText = loggedText(errorSpy);
    expect(errorText).toContain('boss_strong');
    expect(errorText).toContain('基准等级 16');
    expect(errorText).toContain('loc_low');
    expect(errorText).toContain('[5, 10]');
  });

  it('同一 Boss 出现在多个区域时逐个配对校验（一处越级即报错）', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [
        makeLocation('loc_home', [15, 20], ['boss_multi']),
        makeLocation('loc_intruder', [1, 5], ['boss_multi'])
      ],
      [makeBoss('boss_multi', { baseLevel: 17 })]
    );

    // 通过数只统计合规配对：loc_home 覆盖 17，loc_intruder 不覆盖
    expect(validateBossLevelRanges()).toBe(1);
    expect(loggedText(errorSpy)).toContain('loc_intruder');
  });

  it('未声明 baseLevel 的 Boss 不参与校验、也不计入通过数（缺省语义）', async () => {
    const { validateBossLevelRanges } = await loadValidate(
      [makeLocation('loc_any', [1, 5], ['boss_unspecified'])],
      [makeBoss('boss_unspecified')]
    );

    expect(validateBossLevelRanges()).toBe(0);
    expect(loggedText(errorSpy)).not.toContain('基准等级');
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
