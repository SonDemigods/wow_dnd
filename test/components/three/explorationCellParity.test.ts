/**
 * @fileoverview 十类格子事件的「两档一致」自动化收口（验收清单 2.4）
 * @description 清单 2.4 的原判据是「十类格子事件在 3D 档逐个触发一次，结果与 2D 档同种子一致」，
 *   取证方法原为「走 UI 点击格子推进」。本文件收口其中**可自动化**的部分，拆成两条可判定的性质：
 *
 *   1. **两档共用唯一入口**（源码守卫）：格子事件在两个渲染档位下不存在两套实现 ——
 *      3D 场景与 2D 视图都只把点击意图交给 `useExplorationMove.moveTo`，3D 侧既不 import
 *      结算入口也不直接改探索状态。这是"结果一致"的结构性保证，也是设计稿验收标准 1
 *      （两档跑同一剧本逐字节一致）最容易破的地方：一旦有人把结算逻辑抄进 3D 场景，
 *      两条路径就会各自演化出不同的门禁与收益。
 *   2. **结算与档位无关且同种子可复现**（行为）：同一种子下 `dispatchCellEvent` 跑两遍，
 *      返回值、RNG 消耗序列、副作用调用序列逐字节一致；不进注册表的六类格子
 *      （`monster/boss/shop/board/start/empty`）零结算、零随机消耗（它们走 store 的专用路径）。
 *
 *   仍需人工的部分（清单里保留为人工项）：真机点格子看**该类格子的交互 UI 是否被弹出来**，
 *   那是画面表现，不是数值结果。
 *
 *   Mock 策略沿用 `test/modules/exploration/events.test.ts`（已验证可跑的最小面），
 *   差别只有一处：`generate*` 系列改为**真正消费传入的 rng**，否则同种子对照是空断言。
 * @test components/three/explorationCellParity
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { eventBus } from '@/modules/bus';
import { createSeededRng, type Rng } from '@/utils/rng';
import type { AreaConfig, CellType, ExplorationCell } from '@/modules/exploration/types';
import {
  cellEventHandlers,
  dispatchCellEvent,
  type CellEventContext,
} from '@/modules/exploration/events';

// ==================== vi.hoisted：跨 store stub 与可观测记录 ====================
const mocks = vi.hoisted(() => ({
  characterStore: {
    receiveHeal: vi.fn<(amount: number) => Promise<void>>().mockResolvedValue(undefined),
    takeDamage: vi.fn<(amount: number) => Promise<void>>().mockResolvedValue(undefined),
    changeMp: vi.fn<(amount: number) => Promise<void>>().mockResolvedValue(undefined),
    gainExp: vi.fn<(amount: number) => Promise<void>>().mockResolvedValue(undefined),
    gainGold: vi.fn<(amount: number) => Promise<void>>().mockResolvedValue(undefined),
    hp: 100,
    maxHp: 150,
    mana: 50,
    maxMana: 150,
    character: { mountChoices: [null, null, null] },
  },
  inventoryStore: {
    getItemInfo: vi.fn<(itemId: string) => { id: string; name: string } | null>().mockReturnValue({ id: 'x', name: '测试物品' }),
    addItem: vi.fn<(itemId: string, quantity: number) => number>().mockReturnValue(1),
  },
  logStore: { addLogEntry: vi.fn() },
}));

/**
 * 随机数驱动的 service 替身
 *
 * 关键点：`generateItemForCell` / `generateTrapDamage` / `generateRandomEvent` /
 * `generateMultiOptionEvent` 都**真实消费** ctx 传下来的 rng。若像既有单测那样返回常量，
 * "同种子两档一致"就成了空断言 —— 换成常量后两档当然一致，什么也测不出来。
 */
vi.mock('@/modules/exploration/service', () => ({
  generateItemForCell: vi.fn((pool: string[], rng?: Rng) => {
    if (!pool || pool.length === 0) return '';
    const v = rng ? rng.pick(pool) : pool[0];
    return v;
  }),
  generateTrapDamage: vi.fn((level: number, rng?: Rng) => (rng ? rng.int(1, 40) + level : 25)),
  generateCampHeal: vi.fn((level: number) => ({ hp: 20 + level, mana: 10 + level })),
  generateRandomEvent: vi.fn((level: number, rng?: Rng) => ({
    message: `随机事件 ${level}`,
    icon: 'game-icons:dungeon-gate',
    effect: rng && rng.bool(0.5)
      ? { type: 'exp', amount: rng.int(5, 30) }
      : { type: 'heal', amount: 15 },
  })),
  generateMultiOptionEvent: vi.fn((level: number, rng?: Rng) => ({
    message: `祭坛 ${level}`,
    icon: 'game-icons:star-altar',
    choices: rng
      ? [
        { label: '触碰', effect: { type: 'exp', amount: rng.int(10, 40) } },
        { label: '离开', effect: { type: 'heal', amount: 5 } },
      ]
      : [],
  })),
}));

vi.mock('@/modules/log/service', () => ({ generateLogId: vi.fn(() => 'log_parity_1') }));
vi.mock('@/modules/character/store', () => ({ useCharacterStore: () => mocks.characterStore }));
vi.mock('@/modules/inventory/store', () => ({ useInventoryStore: () => mocks.inventoryStore }));
vi.mock('@/modules/log/store', () => ({ useLogStore: () => mocks.logStore }));

// ==================== 夹具 ====================
/** 十类格子（与 `CellType` 联合类型一一对应） */
const ALL_CELL_TYPES: CellType[] = ['monster', 'treasure', 'trap', 'event', 'rest', 'shop', 'board', 'boss', 'start', 'empty'];
/** 由注册表立即结算的四类 */
const SETTLED_TYPES: CellType[] = ['treasure', 'trap', 'event', 'rest'];
/** 走 store 专用路径（触发战斗 / 打开交互面板 / 无操作）的六类 */
const ROUTED_TYPES: CellType[] = ['monster', 'boss', 'shop', 'board', 'start', 'empty'];

/** 对照用的固定种子（同种子两遍必须逐字节一致） */
const SEED = 20261208;

function makeAreaConfig(): AreaConfig {
  return {
    areaId: 'forest',
    name: '森林',
    level: 5,
    eventProbability: { monster: 20, item: 25, trap: 15, event: 15, empty: 25 },
    monsterPool: ['goblin'],
    bossPool: ['dragon'],
    itemPool: ['small_health_potion', 'medium_health_potion', 'iron_sword'],
  };
}

function makeCell(type: CellType): ExplorationCell {
  return { x: 1, y: 1, type, explored: false, accessible: true, visited: false, completed: false };
}

/**
 * 单一 `next` 流的可记录 RNG
 *
 * 底数取产品侧的 `createSeededRng`（mulberry32），保证"同种子"与真实回放同源；
 * 其余方法一律由本文件的 `next` 派生，这样每次消耗都进 `draws`，
 * 两遍的随机消耗序列才能直接 `toEqual` 比较。
 */
function makeRng(seed: number, fixedValue?: number): { rng: Rng; draws: number[] } {
  const base = createSeededRng(seed);
  const draws: number[] = [];
  const next = (): number => {
    const value = fixedValue === undefined ? base.next() : fixedValue;
    draws.push(value);
    return value;
  };
  const rng: Rng = {
    next,
    int: (min, max) => {
      const lo = Math.min(min, max);
      const hi = Math.max(min, max);
      return Math.floor(next() * (hi - lo + 1)) + lo;
    },
    bool: probability => next() < probability,
    pick: arr => {
      if (arr.length === 0) throw new Error('pick 收到空数组');
      return arr[Math.floor(next() * arr.length)];
    },
    shuffle: arr => {
      const copy = [...arr];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
  };
  return { rng, draws };
}

/** 一次结算的完整可观测面：返回值 + 随机消耗 + 副作用序列 + 事件总线上线 */
interface RunTrace {
  result: unknown;
  draws: number[];
  effects: Record<string, unknown[]>;
  emits: Array<[string, unknown]>;
}

/**
 * 抹掉墙钟字段
 *
 * `timestamp` / `createdAt` / `updatedAt` 是日志与事件的落地元数据，不是格子结算结果；
 * 留在逐字节对照里就是一个纯随机失败源 —— 全量跑时两遍之间差 1ms 即判不等，
 * 单文件隔离跑又常常落在同一毫秒里侥幸通过（本文件第一版就是这么栽的）。
 * 只按这三个键名剔除，其余字段仍逐字节对照。
 */
function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'timestamp' || key === 'createdAt' || key === 'updatedAt') continue;
      out[key] = stripVolatile(inner);
    }
    return out;
  }
  return value;
}

/** 深拷贝 + 去墙钟，得到可安全 `toEqual` 的快照 */
function snapshot(value: unknown): unknown {
  return stripVolatile(JSON.parse(JSON.stringify(value ?? null)));
}

/** 跑一遍结算并采集可观测面（每次调用前清空 mock，保证两遍互不污染） */
async function runOnce(type: CellType, seed: number, fixedValue?: number): Promise<RunTrace> {
  vi.clearAllMocks();
  const emits: Array<[string, unknown]> = [];
  const emitSpy = vi.spyOn(eventBus, 'emit').mockImplementation((event: string, payload?: unknown) => {
    emits.push([String(event), payload === undefined ? null : JSON.parse(JSON.stringify(payload))]);
    return true;
  });
  const multiOption: unknown[] = [];
  const { rng, draws } = makeRng(seed, fixedValue);
  const ctx = {
    characterStore: mocks.characterStore,
    inventoryStore: mocks.inventoryStore,
    areaConfig: makeAreaConfig(),
    characterId: 'char_parity',
    cell: makeCell(type),
    rng,
    uiCallbacks: { onMultiOptionEvent: (payload: unknown) => { multiOption.push(JSON.parse(JSON.stringify(payload))); } },
  } as unknown as CellEventContext;

  const result = await dispatchCellEvent(type, ctx);
  emitSpy.mockRestore();
  return {
    result: snapshot(result),
    draws,
    effects: {
      receiveHeal: mocks.characterStore.receiveHeal.mock.calls.map(c => snapshot(c[0])),
      takeDamage: mocks.characterStore.takeDamage.mock.calls.map(c => snapshot(c[0])),
      changeMp: mocks.characterStore.changeMp.mock.calls.map(c => snapshot(c[0])),
      gainExp: mocks.characterStore.gainExp.mock.calls.map(c => snapshot(c[0])),
      gainGold: mocks.characterStore.gainGold.mock.calls.map(c => snapshot(c[0])),
      addItem: mocks.inventoryStore.addItem.mock.calls.map(c => snapshot([c[0], c[1]])),
      addLogEntry: mocks.logStore.addLogEntry.mock.calls.map(c => snapshot(c[0] ?? null)),
      multiOption: multiOption.map(snapshot),
    },
    emits: emits.map(([name, payload]) => [name, snapshot(payload)]),
  };
}

/** 读源码文本（守卫用）：相对本文件定位，避免依赖 cwd */
function readSource(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), 'utf8');
}

// ==================== 一、两档唯一入口守卫 ====================
describe('格子事件的两档唯一入口（源码守卫）', () => {
  const scene3D = readSource('../../../src/components/three/composables/useExplorationScene3D.ts');
  const scene3DView = readSource('../../../src/components/three/ExplorationScene3D.vue');
  const view2D = readSource('../../../src/components/ExplorationView.vue');

  it('两档都从同一个 `useExplorationMove` 取移动入口', () => {
    const shared = '@/composables/useExplorationMove';
    expect(scene3D).toContain(`from '${shared}'`);
    expect(view2D).toContain(`from '${shared}'`);
    expect(scene3D).toContain('moveTo(');
    expect(view2D).toContain('moveTo(');
  });

  it('3D 场景不含任何格子事件结算逻辑，只转交意图', () => {
    // 出现这些即说明有人把结算抄进了渲染层：两档会各自演化出不同的门禁与收益
    for (const forbidden of ['dispatchCellEvent', 'cellEventHandlers', 'applyEventEffect', 'revealGrid(', 'movePlayer(']) {
      expect(scene3D, `3D 场景不应出现 ${forbidden}`).not.toContain(forbidden);
      expect(scene3DView, `3D 场景不应出现 ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('2D 视图同样不自己结算格子事件（与 3D 同口径）', () => {
    for (const forbidden of ['dispatchCellEvent', 'cellEventHandlers', 'applyEventEffect(']) {
      expect(view2D, `2D 视图不应出现 ${forbidden}`).not.toContain(forbidden);
    }
  });
});

// ==================== 二、十类格子事件：同种子逐字节一致 ====================
describe('十类格子事件的同种子可复现', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventBus.clearAll();
  });

  it('十类格子被"注册表立即结算 + store 专用路径"两条路完整覆盖，无遗漏无重叠', () => {
    const registered = Object.keys(cellEventHandlers).sort();
    const covered = [...SETTLED_TYPES, ...ROUTED_TYPES].sort();
    expect(covered).toEqual([...ALL_CELL_TYPES].sort());
    // 注册表恰好是这四类：其余六类若被误注册，store 的专用路径与注册表会重复结算
    expect(registered).toEqual([...SETTLED_TYPES].sort());
  });

  describe.each(SETTLED_TYPES)('%s 格：同种子两遍逐字节一致', type => {
    it('返回值、随机消耗序列、副作用序列三者全部相同', async () => {
      const a = await runOnce(type, SEED);
      const b = await runOnce(type, SEED);
      expect(b.result).toEqual(a.result);
      expect(b.draws).toEqual(a.draws);
      expect(b.effects).toEqual(a.effects);
      expect(b.emits).toEqual(a.emits);
    });

    it('确实产生了结算副作用（否则上面的对照是空断言）', async () => {
      const run = await runOnce(type, SEED);
      const touched = Object.values(run.effects).some(list => list.length > 0) || run.emits.length > 0;
      expect(touched).toBe(true);
      // 营地恢复按区域等级派生（`generateCampHeal(level)` 不接 rng），因此它零消耗是对的；
      // 其余三类必须真的消耗随机数 —— 否则"同种子一致"退化成"常量一致"，什么也测不出来
      if (type === 'rest') expect(run.draws).toEqual([]);
      else expect(run.draws.length).toBeGreaterThan(0);
    });
  });

  it('同种子换成别的种子会得到不同结果（证明结果真的由种子决定）', async () => {
    const first = await runOnce('trap', SEED);
    const second = await runOnce('trap', SEED + 1);
    expect(JSON.stringify(second.effects)).not.toBe(JSON.stringify(first.effects));
  });

  it('事件格的两条分支（多选项 / 普通随机事件）都能被驱动', async () => {
    const multi = await runOnce('event', SEED, 0);
    const normal = await runOnce('event', SEED, 0.99);
    // 0 < 0.3 → 走多选项分支（只通知 UI，效果等玩家选择）；0.99 → 走普通随机事件分支
    expect(multi.effects.multiOption).toHaveLength(1);
    expect(normal.effects.multiOption).toHaveLength(0);
    expect(normal.effects.receiveHeal.length + normal.effects.gainExp.length).toBeGreaterThan(0);
  });

  describe.each(ROUTED_TYPES)('%s 格：不进注册表，零结算零随机消耗', type => {
    it('返回空结果且不产生任何状态变更', async () => {
      const run = await runOnce(type, SEED);
      expect(run.result).toEqual({ completed: false });
      expect(run.draws).toEqual([]);
      expect(run.emits).toEqual([]);
      for (const [name, list] of Object.entries(run.effects)) {
        expect(list, `${name} 不应被调用`).toEqual([]);
      }
    });
  });
});
