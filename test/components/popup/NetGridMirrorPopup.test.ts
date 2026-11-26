/**
 * @fileoverview NetGridMirrorPopup 队友侧共享地图单元测试
 *
 * 覆盖 NetGridMirrorPopup.vue 的：
 * 1. 空态：`hasGrid` 为假时只渲染提示文案，标题回退「未进入副本」
 * 2. 方格矩阵：数量 = 宽 × 高、缺格补成 `gm-cell-void` 不缺角（按下标即坐标校验）
 * 3. 格子 class 与字形：已揭示（`gm-cell-explored` + `gm-type-<type>` + 中文字形）、
 *    仅可达（`gm-cell-open`）、已完成（`gm-cell-done`）、本机所在格（`gm-cell-mine`）
 * 4. 可点击格：`gm-cell-target` 只落在「相邻 + 可达 + 未完成」的格上，
 *    点击上行 `reveal(x, y)` 且坐标正确
 * 5. 房主身份：不给任何格加 target class，点击也不上行意图
 * 6. 昵称角标：取成员表昵称（不把 `party:xxx` 漏到界面）、查不到对端回退「队友」、
 *    同格多人用「、」连接
 * 7. 概览标签行：区域名 / `宽 × 高` / `已探索 N 格（P%）` / `我的位置 x,y` / 身份标签
 * 8. 播报流：`owned` 加 `own`、`owned && !persisted` 提示「未到账」、非归属只播报、空态文案
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线）：只断言 class 名、文本、调用参数。
 *  - 网格数据一律由测试直接写入 `useNetGridStore`（真实 Store），组件保持只读渲染 + 意图上行。
 *  - `getActiveNetGridGuestRuntime` 用替身，避免牵入传输层与真实链路。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import NetGridMirrorPopup from '@/components/popup/NetGridMirrorPopup.vue';
import {
  useNetGridStore,
  useNetRoomStore,
  type NetExploreStatePayload,
  type NetGridCellWire,
  type NetGridFeedEntry,
  type NetGridPositionWire,
  type NetMember
} from '@/modules/net';

/** 队友探索运行时替身：只断言「是否调对了方法 + 参数」，不触任何链路 */
const fakeRuntime = vi.hoisted(() => ({
  reveal: vi.fn((_x: number, _y: number): boolean => true)
}));

vi.mock('@/modules/net', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/net')>();
  return { ...actual, getActiveNetGridGuestRuntime: () => fakeRuntime };
});

/** 本端单位标识（与 `gridGuestRuntime` 的 `room.partyUnitId(selfId)` 同口径） */
const SELF_UNIT = 'party:p2';

let pinia: Pinia;

/** 构造一格线格式 */
function cell(x: number, y: number, overrides: Partial<NetGridCellWire> = {}): NetGridCellWire {
  return {
    x,
    y,
    type: 'empty',
    explored: true,
    accessible: false,
    visited: true,
    completed: false,
    sealed: false,
    ...overrides
  };
}

/** 构造成员表条目 */
function member(peerId: string, nick: string, extra: Partial<NetMember> = {}): NetMember {
  return {
    peerId,
    nick,
    isHost: false,
    isSelf: false,
    connectionState: 'connected',
    lastSeen: 0,
    latency: 30,
    character: null,
    ...extra
  };
}

/**
 * 3 × 2 的共享网格夹具
 *
 * 已写入的格子刻意留一个缺口（0,0），用于验证方格矩阵不缺角：
 * | (0,0) 缺 | (1,0) 怪·可达 | (2,0) 店·可达不相邻 |
 * | (0,1) 可达未揭示 | (1,1) 起点·我在 | (2,1) 宝·已完成可达 |
 */
function fillGrid(overrides: Partial<NetExploreStatePayload> = {}): void {
  const grid = useNetGridStore();
  // 队友侧由 `gridGuestRuntime` 写入本端单位标识，测试按同一口径设置
  grid.setSelfUnitId(SELF_UNIT);
  const defaultPositions: NetGridPositionWire[] = [
    { unitId: 'player', x: 1, y: 0 },
    { unitId: SELF_UNIT, x: 1, y: 1 },
    { unitId: 'party:p9', x: 1, y: 0 }
  ];
  grid.applyState({
    areaId: 'area-mine',
    areaName: '幽暗矿道',
    width: 3,
    height: 2,
    cells: [
      cell(1, 0, { type: 'monster', accessible: true }),
      cell(2, 0, { type: 'shop', explored: false, accessible: true }),
      cell(0, 1, { type: 'empty', explored: false, accessible: true }),
      cell(1, 1, { type: 'start' }),
      cell(2, 1, { type: 'treasure', accessible: true, completed: true })
    ],
    positions: defaultPositions,
    visitedCells: 2,
    exploring: true,
    ...overrides
  });
}

/** 构造一条播报 */
function outcome(overrides: Partial<NetGridFeedEntry> = {}): void {
  const grid = useNetGridStore();
  grid.pushOutcome({
    triggerPeerId: 'p2',
    owned: true,
    restore: false,
    x: 1,
    y: 0,
    cellType: 'monster',
    message: '你击败了一只哥布林',
    exp: 20,
    gold: 5,
    items: [],
    hpDelta: -8,
    manaDelta: 0,
    battle: false,
    persisted: true,
    ...overrides
  });
}

function mountMirror() {
  return mount(NetGridMirrorPopup, { props: { visible: true }, global: { plugins: [pinia] } });
}

/** 按下标取格（下标 = y × 宽 + x） */
function cellAt(wrapper: ReturnType<typeof mountMirror>, index: number) {
  return wrapper.findAll('.gm-cell')[index];
}

describe('NetGridMirrorPopup 队友侧共享地图', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pinia = createPinia();
    setActivePinia(pinia);
    useNetRoomStore().$patch({
      role: 'guest',
      members: [
        member('host-1', '房主勇者', { isHost: true }),
        member('p2', '我自己的昵称', { isSelf: true }),
        member('p9', '盗贼小李')
      ]
    });
    fillGrid();
  });

  afterEach(() => {
    useNetGridStore().dispose();
  });

  it('房主不在副本中时只渲染空态提示', () => {
    fillGrid({ exploring: false });
    const wrapper = mountMirror();

    expect(wrapper.find('.gm-body').exists()).toBe(false);
    expect(wrapper.find('.gm-empty').text()).toContain('房主当前不在副本中');
    expect(wrapper.find('.popup-title').text()).toBe('共享地图 · 未进入副本');
  });

  it('标题与标签行取区域名，区域名缺失时回退区域标识', async () => {
    const wrapper = mountMirror();
    expect(wrapper.find('.popup-title').text()).toBe('共享地图 · 幽暗矿道');

    fillGrid({ areaName: '' });
    await nextTick();
    expect(wrapper.find('.popup-title').text()).toBe('共享地图 · area-mine');
    expect(wrapper.findAll('.gm-tag')[0].text()).toBe('area-mine');
  });

  it('铺满宽 × 高的方格，缺失格补成不可见格不缺角', () => {
    const wrapper = mountMirror();
    const cells = wrapper.findAll('.gm-cell');

    expect(cells).toHaveLength(6);
    expect(cellAt(wrapper, 0).classes()).toContain('gm-cell-void');
    expect(cellAt(wrapper, 1).classes()).not.toContain('gm-cell-void');
    expect(cellAt(wrapper, 2).classes()).not.toContain('gm-cell-void');
    expect(cellAt(wrapper, 3).classes()).not.toContain('gm-cell-void');
    expect(cellAt(wrapper, 4).classes()).not.toContain('gm-cell-void');
    expect(cellAt(wrapper, 5).classes()).not.toContain('gm-cell-void');
    expect(cellAt(wrapper, 0).find('.gm-glyph').text()).toBe('');
  });

  it('已揭示格带类型 class 与中文字形', () => {
    const wrapper = mountMirror();

    const monster = cellAt(wrapper, 1);
    expect(monster.classes()).toContain('gm-cell-explored');
    expect(monster.classes()).toContain('gm-type-monster');
    expect(monster.find('.gm-glyph').text()).toBe('怪');

    expect(cellAt(wrapper, 4).classes()).toContain('gm-type-start');
    expect(cellAt(wrapper, 4).find('.gm-glyph').text()).toBe('起');
    expect(cellAt(wrapper, 5).find('.gm-glyph').text()).toBe('宝');
  });

  it('仅可达的格渲染为绿色可达格而非已揭示格', () => {
    const wrapper = mountMirror();

    const open = cellAt(wrapper, 2);
    expect(open.classes()).toContain('gm-cell-open');
    expect(open.classes()).not.toContain('gm-cell-explored');
    expect(open.classes()).not.toContain('gm-cell-void');
    expect(cellAt(wrapper, 3).classes()).toContain('gm-cell-open');
  });

  it('已完成的格带置灰标记，未完成的已揭示格不带', () => {
    const wrapper = mountMirror();

    expect(cellAt(wrapper, 5).classes()).toContain('gm-cell-done');
    expect(cellAt(wrapper, 1).classes()).not.toContain('gm-cell-done');
    expect(wrapper.findAll('.gm-cell-done')).toHaveLength(1);
  });

  it('只在本机所在格带「我的位置」描边标记', () => {
    const wrapper = mountMirror();

    expect(cellAt(wrapper, 4).classes()).toContain('gm-cell-mine');
    expect(wrapper.findAll('.gm-cell-mine')).toHaveLength(1);
  });

  it('相邻且可达未完成的格才可点击，点击上行揭示意图与坐标', async () => {
    const wrapper = mountMirror();

    expect(cellAt(wrapper, 1).classes()).toContain('gm-cell-target');
    expect(cellAt(wrapper, 3).classes()).toContain('gm-cell-target');
    // (2,0) 可达但不相邻、(2,1) 相邻可达但已完成、(0,0) 无格、(1,1) 是脚下
    expect(cellAt(wrapper, 2).classes()).not.toContain('gm-cell-target');
    expect(cellAt(wrapper, 5).classes()).not.toContain('gm-cell-target');
    expect(cellAt(wrapper, 0).classes()).not.toContain('gm-cell-target');
    expect(cellAt(wrapper, 4).classes()).not.toContain('gm-cell-target');
    expect(wrapper.findAll('.gm-cell-target')).toHaveLength(2);

    await cellAt(wrapper, 3).trigger('click');
    expect(fakeRuntime.reveal).toHaveBeenCalledTimes(1);
    expect(fakeRuntime.reveal).toHaveBeenCalledWith(0, 1);

    await cellAt(wrapper, 1).trigger('click');
    expect(fakeRuntime.reveal).toHaveBeenLastCalledWith(1, 0);
  });

  it('房主身份不给格子加可点击标记，点击也不上行意图', async () => {
    useNetRoomStore().$patch({ role: 'host' });
    const wrapper = mountMirror();

    expect(wrapper.findAll('.gm-cell-target')).toHaveLength(0);
    expect(wrapper.find('.gm-tag-self').text()).toBe('房主');

    await cellAt(wrapper, 1).trigger('click');
    await cellAt(wrapper, 3).trigger('click');
    expect(fakeRuntime.reveal).not.toHaveBeenCalled();
  });

  it('队友身份显示「队友」标签', () => {
    const wrapper = mountMirror();
    expect(wrapper.find('.gm-tag-self').text()).toBe('队友');
  });

  it('昵称角标取成员表昵称，不泄漏内部单位标识', () => {
    const wrapper = mountMirror();

    expect(cellAt(wrapper, 1).find('.gm-who').text()).toBe('盗贼小李');
    expect(wrapper.text()).not.toContain('party:');
  });

  it('成员表查不到的对端回退为「队友」', () => {
    fillGrid({
      positions: [
        { unitId: SELF_UNIT, x: 1, y: 1 },
        { unitId: 'party:unknown', x: 2, y: 0 }
      ]
    });
    const wrapper = mountMirror();

    expect(cellAt(wrapper, 2).find('.gm-who').text()).toBe('队友');
  });

  it('同格多名队友的角标用顿号连接', () => {
    fillGrid({
      positions: [
        { unitId: SELF_UNIT, x: 1, y: 1 },
        { unitId: 'party:p9', x: 2, y: 0 },
        { unitId: 'party:p3', x: 2, y: 0 }
      ]
    });
    useNetRoomStore().$patch({ members: [member('p9', '盗贼小李'), member('p3', '法师小王')] });
    const wrapper = mountMirror();

    expect(cellAt(wrapper, 2).find('.gm-who').text()).toBe('盗贼小李、法师小王');
  });

  it('概览标签行给出尺寸、探索进度、我的位置与身份', () => {
    const wrapper = mountMirror();

    expect(wrapper.findAll('.gm-tag').map(item => item.text())).toEqual([
      '幽暗矿道',
      '3 × 2',
      '已探索 2 格（33%）',
      '我的位置 1,1',
      '队友'
    ]);
  });

  it('本机没有位置时不渲染「我的位置」标签', () => {
    fillGrid({ positions: [{ unitId: 'player', x: 0, y: 0 }] });
    const wrapper = mountMirror();

    expect(wrapper.findAll('.gm-tag').map(item => item.text())).toEqual([
      '幽暗矿道',
      '3 × 2',
      '已探索 2 格（33%）',
      '队友'
    ]);
    expect(wrapper.text()).not.toContain('我的位置');
  });

  it('渲染播报正文，归属自己的动态高亮且不提示未到账', () => {
    outcome({ message: '你击败了一只哥布林', owned: true, persisted: true });
    const wrapper = mountMirror();

    const items = wrapper.findAll('.gm-feed-item');
    expect(items).toHaveLength(1);
    expect(items[0].classes()).toContain('own');
    expect(items[0].find('.gm-feed-text').text()).toBe('你击败了一只哥布林');
    expect(items[0].find('.gm-error').exists()).toBe(false);
  });

  it('归属自己但未落库时按「未到账」口径提示', () => {
    outcome({ message: '你打开了宝箱', owned: true, persisted: false });
    const wrapper = mountMirror();

    const item = wrapper.findAll('.gm-feed-item')[0];
    expect(item.classes()).toContain('own');
    expect(item.find('.gm-error').text()).toContain('未到账');
  });

  it('队友触发的动态只播报不高亮也不提示未到账', () => {
    outcome({ message: '盗贼小李 踩中了陷阱', owned: false, persisted: false, triggerPeerId: 'p9' });
    const wrapper = mountMirror();

    const item = wrapper.findAll('.gm-feed-item')[0];
    expect(item.classes()).not.toContain('own');
    expect(item.find('.gm-feed-text').text()).toBe('盗贼小李 踩中了陷阱');
    expect(item.find('.gm-error').exists()).toBe(false);
  });

  it('没有动态时给出占位文案', () => {
    const wrapper = mountMirror();

    expect(wrapper.findAll('.gm-feed-item')).toHaveLength(0);
    expect(wrapper.find('.gm-section').text()).toContain('还没有动态。');
  });
});
