/**
 * @fileoverview ExplorationView 探索视图组件单元测试
 *
 * 覆盖 ExplorationView.vue 的：
 * 1. 渲染骨架：.exploration-view 根元素、未选区域提示、网格容器、底部进度
 * 2. onMounted：currentCharacterId 存在时调用 explorationStore.init；有 currentLocation 且区域不匹配时调用 enterArea
 * 3. $patch 预设 grid 数据后断言单元格渲染（revealed/accessible/hidden class、探索进度百分比）
 * 4. 单元格点击（mousedown + mouseup 未拖动）触发 explorationStore.revealGrid
 * 5. 已 completed 单元格不触发 revealGrid；拖动超过阈值后释放不触发 revealGrid
 * 6. P14-914 cellRenderData computed 缓存：格子 class 同时含状态 class 与墙线 class，
 *    style 为等距定位键（不断言具体值），grid 数据变化后 class 响应式更新；
 *    地图外边界（最右列 / 最下行）补 wall-right / wall-bottom 墙线 class
 * 7. 前沿门禁（与 3D 档同口径）：未揭示且非前沿的格子整块不进 DOM，
 *    前沿未知格仍渲染且可点击，已揭示 / 已发现格呈现不变
 *
 * 遵循 code_rule：
 *  - shallowMount + createStubPinia 隔离子组件与 store 副作用。
 *  - 不断言计算后 CSS 样式值，仅断言 class、文本、dataset、action 调用。
 *  - mock @iconify/vue 避免 BaseIcon 真实加载图标。
 *  - eventBus 真实实现，beforeEach 中 clearAll。
 *  - ExplorationView 无 defineEmits/defineProps/onUnmounted，跳过相关用例。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { shallowMount, flushPromises } from '@vue/test-utils';
import ExplorationView from '@/components/ExplorationView.vue';
import ConfirmPopup from '@/components/common/ConfirmPopup.vue';
import { useExplorationStore } from '@/modules/exploration';
import { useGameStore } from '@/modules/game';
import { useMapStore } from '@/modules/map';
import { useToast } from '@/composables/useToast';
import { eventBus } from '@/modules/bus';
import { createStubPinia } from '../utils/setup';

vi.mock('@iconify/vue', () => ({
  Icon: defineComponent({
    name: 'MockIcon',
    props: ['icon', 'width', 'height', 'color'],
    setup(p) {
      return () => h('span', { class: 'mock-icon', 'data-icon': p.icon });
    },
  }),
  loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
}));

/** 构造测试用地点数据（满足 LocationData 结构） */
function makeLocation(id = 'area1', name = '艾尔文森林') {
  return {
    id,
    name,
    icon: 'treasure-map',
    description: '',
    continent: 'c1',
    enemies: [],
    bosses: [],
    quests: [],
    levelRange: [1, 5] as [number, number],
    color: '#fff',
    mapX: 0,
    mapY: 0,
    type: 'location' as const,
  };
}

/** 构造测试用探索单元格 */
function makeCell(overrides: Partial<{
  x: number; y: number; type: any; explored: boolean; discovered?: boolean; accessible: boolean; visited: boolean; completed?: boolean; monsterId?: string;
}>) {
  return {
    x: 0,
    y: 0,
    type: 'empty',
    explored: false,
    accessible: false,
    visited: false,
    ...overrides,
  };
}

describe('ExplorationView 探索视图组件', () => {
  let pinia: ReturnType<typeof createStubPinia>;

  beforeEach(() => {
    pinia = createStubPinia();
    eventBus.clearAll();
  });

  describe('渲染骨架', () => {
    it('渲染 .exploration-view 根元素', () => {
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      expect(wrapper.find('.exploration-view').exists()).toBe(true);
    });

    it('未选择区域时渲染 .no-location-hint 与提示文本', () => {
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      expect(wrapper.find('.no-location-hint').exists()).toBe(true);
      expect(wrapper.find('.hint-text').text()).toBe('请先在地图上选择一个区域');
    });

    it('未选择区域时不渲染 .exploration-grid-container', () => {
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      expect(wrapper.find('.exploration-grid-container').exists()).toBe(false);
    });

    it('预设 currentLocation 后渲染 .exploration-grid-container 并隐藏提示', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      expect(wrapper.find('.exploration-grid-container').exists()).toBe(true);
      expect(wrapper.find('.no-location-hint').exists()).toBe(false);
    });

    it('预设 currentLocation 后渲染 .exploration-footer 与进度文本', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      expect(wrapper.find('.exploration-footer').exists()).toBe(true);
      expect(wrapper.find('.exploration-progress').text()).toContain('探索进度');
    });
  });

  describe('onMounted 初始化', () => {
    it('currentCharacterId 存在时调用 explorationStore.init(characterId)', async () => {
      // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
      useGameStore(pinia).$patch((state) => {
        state.currentCharacterId = 'char-1';
      });
      const explorationStore = useExplorationStore(pinia);
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(explorationStore.init).toHaveBeenCalledWith('char-1');
    });

    it('无 currentCharacterId 时不调用 explorationStore.init', async () => {
      const explorationStore = useExplorationStore(pinia);
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(explorationStore.init).not.toHaveBeenCalled();
    });

    it('有 currentLocation 且 currentAreaId 不匹配时调用 enterArea(areaId)', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation('zone-7', '北郡') as any;
      });
      const explorationStore = useExplorationStore(pinia);
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(explorationStore.enterArea).toHaveBeenCalledWith('zone-7');
    });

    it('currentAreaId 与目标区域一致时不调用 enterArea', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation('zone-7') as any;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.currentAreaId = 'zone-7';
      });
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(explorationStore.enterArea).not.toHaveBeenCalled();
    });

    it('无 currentLocation 时不调用 enterArea', async () => {
      const explorationStore = useExplorationStore(pinia);
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(explorationStore.enterArea).not.toHaveBeenCalled();
    });
  });

  // P15-1022：init 从 DB 重载会回滚未落库的内存进度，标记存在时需提示玩家
  describe('P15-1022 持久化失败回滚提示', () => {
    it('persistFailed 标记存在时 init 后提示"探索进度可能未完全保存"并清除标记', async () => {
      // Arrange：存在当前角色 + 上一次持久化失败标记
      const toast = useToast();
      toast.close();
      useGameStore(pinia).$patch((state) => {
        state.currentCharacterId = 'char-1';
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.persistFailed = true;
      });

      // Act
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();

      // Assert：init 照常执行，触发警示 toast 并清除标记
      expect(explorationStore.init).toHaveBeenCalledWith('char-1');
      expect(toast.message.value).toBe('探索进度可能未完全保存');
      expect(toast.type.value).toBe('warning');
      expect(explorationStore.clearPersistError).toHaveBeenCalledTimes(1);
    });

    it('persistFailed 标记不存在时 init 后不提示、不清除', async () => {
      // Arrange：存在当前角色，但无失败标记（默认 false）
      const toast = useToast();
      toast.close();
      useGameStore(pinia).$patch((state) => {
        state.currentCharacterId = 'char-1';
      });
      const explorationStore = useExplorationStore(pinia);

      // Act
      shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await flushPromises();

      // Assert
      expect(explorationStore.init).toHaveBeenCalledWith('char-1');
      // 未触发新的 toast（Toast 为模块单例，message 会残留上一条，故断言 visible 未翻真）
      expect(toast.visible.value).toBe(false);
      expect(explorationStore.clearPersistError).not.toHaveBeenCalled();
    });
  });

  describe('网格单元格渲染', () => {
    /**
     * 预设 2×5 网格（三层可见性 + 前沿门禁一次覆盖全）
     *
     * 第 0 行：empty已探索 / monster已探索未完成 / accessible未探索（前沿）/
     *           未探索不可访问（前沿：右邻是 discovered）/ discovered
     * 第 1 行：(0,1)(1,1) 四邻含已探索格 → 前沿；(2,1)(3,1) 四邻全未知 → 非前沿整块不渲染；
     *           (4,1) 四邻含 (4,0) discovered → 前沿
     *
     * 于是应进 DOM 的格子 = 第 0 行 5 格 + (0,1)(1,1)(4,1) = 8 格。
     */
    function setupGrid() {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        // 测试桩数据仅覆盖渲染所需字段，用 as unknown as 收窄到 store 状态类型（不新增 any）
        state.currentLocation = makeLocation() as unknown as typeof state.currentLocation;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.grid = [
          [
            makeCell({ x: 0, y: 0, type: 'empty', explored: true, accessible: false, visited: true }),
            makeCell({ x: 1, y: 0, type: 'monster', explored: true, accessible: false, visited: true, monsterId: 'goblin' }),
            makeCell({ x: 2, y: 0, type: 'empty', explored: false, accessible: true, visited: false }),
            makeCell({ x: 3, y: 0, type: 'empty', explored: false, accessible: false, visited: false }),
            makeCell({ x: 4, y: 0, type: 'empty', explored: false, discovered: true, accessible: false, visited: false }),
          ],
          [0, 1, 2, 3, 4].map((x) => makeCell({ x, y: 1, explored: false, accessible: false, visited: false })),
        ];
      });
      return explorationStore;
    }

    it('已揭示格与前沿未知格进 DOM，未揭示且非前沿的格子整块不渲染', async () => {
      setupGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      // 与 3D 档同口径：(2,1)(3,1) 四邻全未知，连菱形都不画，不再泄露整张地图轮廓
      expect(wrapper.findAll('.cell')).toHaveLength(8);
      expect(wrapper.find('[data-x="2"][data-y="1"]').exists()).toBe(false);
      expect(wrapper.find('[data-x="3"][data-y="1"]').exists()).toBe(false);
      // 前沿未知格照常渲染
      expect(wrapper.find('[data-x="0"][data-y="1"]').exists()).toBe(true);
      expect(wrapper.find('[data-x="1"][data-y="1"]').exists()).toBe(true);
      expect(wrapper.find('[data-x="4"][data-y="1"]').exists()).toBe(true);
    });

    it('已探索的 empty 格子含 revealed class、不含 empty type class', async () => {
      setupGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      const cell = wrapper.find('[data-x="0"][data-y="0"]');
      expect(cell.classes()).toContain('revealed');
      expect(cell.classes()).not.toContain('empty');
    });

    it('已探索未完成的非 empty 格子含 revealed 与 type class', async () => {
      setupGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      const cell = wrapper.find('[data-x="1"][data-y="0"]');
      expect(cell.classes()).toContain('revealed');
      expect(cell.classes()).toContain('monster');
    });

    it('未探索可访问格子含 accessible class', async () => {
      setupGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      const cell = wrapper.find('[data-x="2"][data-y="0"]');
      expect(cell.classes()).toContain('accessible');
    });

    it('前沿未知格（不可访问）仍渲染并含 hidden class，玩家能点它往前走', async () => {
      setupGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      // (3,0) 自身未知且不可访问，但四邻含 (4,0) discovered → 前沿格照常呈现
      const cell = wrapper.find('[data-x="3"][data-y="0"]');
      expect(cell.exists()).toBe(true);
      expect(cell.classes()).toContain('hidden');
      const surface = cell.find('.cell-surface');
      expect(surface.exists()).toBe(true);
      // 未知格给出未知图标（而不是空白格）
      expect(surface.element.children.length).toBeGreaterThan(0);
    });

    it('discovered 格呈现不变（模糊图标 + discovered class）', async () => {
      setupGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      const cell = wrapper.find('[data-x="4"][data-y="0"]');
      expect(cell.classes()).toContain('discovered');
      expect(cell.find('.discovered-icon').exists()).toBe(true);
    });

    it('explorationProgress 显示已探索百分比', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.grid = [
          [
            makeCell({ x: 0, y: 0, explored: true }),
            makeCell({ x: 1, y: 0, explored: true }),
          ],
          [
            makeCell({ x: 0, y: 1, explored: false, accessible: true }),
            makeCell({ x: 1, y: 1, explored: false }),
          ],
        ];
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();
      // 2/4 = 50%
      expect(wrapper.find('.exploration-progress').text()).toContain('50');
    });
  });

  describe('P14-914 cellRenderData 缓存渲染', () => {
    /** 预设 1×2 网格：(0,0) 已探索且带 top/left 墙；(1,0) 未探索无墙 */
    function setupWallGrid() {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        // 测试桩数据仅覆盖渲染所需字段，用 as unknown as 收窄到 store 状态类型（不新增 any）
        state.currentLocation = makeLocation() as unknown as typeof state.currentLocation;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.grid = [
          [
            {
              ...makeCell({ x: 0, y: 0, type: 'empty', explored: true, accessible: false, visited: true }),
              walls: { top: true, right: false, bottom: false, left: true },
            },
            makeCell({ x: 1, y: 0, type: 'empty', explored: false, accessible: false, visited: false }),
          ],
        ];
      });
      return explorationStore;
    }

    it('格子 class 同时包含单元格状态 class 与墙线 class（wall-top / wall-left）', async () => {
      setupWallGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      const cell = wrapper.find('[data-x="0"][data-y="0"]');
      // getCellClasses 产出的状态 class 与 getWallClasses 产出的墙线 class 合并渲染
      expect(cell.classes()).toContain('revealed');
      expect(cell.classes()).toContain('wall-top');
      expect(cell.classes()).toContain('wall-left');
      // 无 walls 字段的格子不应出现墙线 class
      const plainCell = wrapper.find('[data-x="1"][data-y="0"]');
      expect(plainCell.classes()).not.toContain('wall-top');
      expect(plainCell.classes()).not.toContain('wall-left');
    });

    it('地图外边界补墙：最右列 wall-right、最下行 wall-bottom，内部格不补', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as unknown as typeof state.currentLocation;
      });
      const explorationStore = useExplorationStore(pinia);
      // 2×2 全已探索且不带 walls 字段：只考察边界墙 class，排除内部墙干扰
      explorationStore.$patch((state) => {
        state.grid = [0, 1].map((y) => [0, 1].map((x) => makeCell({ x, y, explored: true, visited: true })));
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      const inner = wrapper.find('[data-x="0"][data-y="0"]');
      expect(inner.classes()).not.toContain('wall-right');
      expect(inner.classes()).not.toContain('wall-bottom');
      const rightCol = wrapper.find('[data-x="1"][data-y="0"]');
      expect(rightCol.classes()).toContain('wall-right');
      expect(rightCol.classes()).not.toContain('wall-bottom');
      const bottomRow = wrapper.find('[data-x="0"][data-y="1"]');
      expect(bottomRow.classes()).toContain('wall-bottom');
      expect(bottomRow.classes()).not.toContain('wall-right');
      const corner = wrapper.find('[data-x="1"][data-y="1"]');
      expect(corner.classes()).toContain('wall-right');
      expect(corner.classes()).toContain('wall-bottom');
    });

    it('格子 style 含等距定位键（position/left/top，仅断言键存在不断言具体值）', async () => {
      setupWallGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      const style = wrapper.find('[data-x="0"][data-y="0"]').attributes('style') ?? '';
      // 断言 getIsoStyle 输出的键存在（红线：不断言具体 CSS 值）
      expect(style).toMatch(/position\s*:/);
      expect(style).toMatch(/left\s*:/);
      expect(style).toMatch(/top\s*:/);
    });

    it('grid 数据变化后格子 class 正确更新（cellRenderData 保持响应式）', async () => {
      const explorationStore = setupWallGrid();
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      // 初始：(1,0) 未探索不可达 → hidden，且无墙线
      expect(wrapper.find('[data-x="1"][data-y="0"]').classes()).toContain('hidden');

      // 将 (1,0) 改为已探索 monster 格并新增左侧墙
      explorationStore.$patch((state) => {
        state.grid = [
          [
            state.grid[0][0],
            {
              ...state.grid[0][1],
              explored: true,
              visited: true,
              type: 'monster',
              walls: { top: false, right: false, bottom: false, left: true },
            },
          ],
        ];
      });
      await wrapper.vm.$nextTick();

      // 缓存随 grid 依赖失效重算：状态 class 与墙线 class 均更新
      const updated = wrapper.find('[data-x="1"][data-y="0"]');
      expect(updated.classes()).toContain('revealed');
      expect(updated.classes()).not.toContain('hidden');
      expect(updated.classes()).toContain('wall-left');
      expect(updated.classes()).not.toContain('wall-top');
    });
  });

  describe('单元格点击交互', () => {
    it('点击 accessible 单元格触发 explorationStore.movePlayer(x, y)', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.grid = [
          [
            makeCell({ x: 0, y: 0, type: 'empty', explored: true, accessible: false, visited: true }),
            makeCell({ x: 1, y: 0, type: 'monster', explored: false, accessible: true, visited: false, monsterId: 'goblin' }),
          ],
        ];
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      const cell = wrapper.find('[data-x="1"][data-y="0"]');
      await cell.trigger('mousedown', { clientX: 100, clientY: 100 });
      await cell.trigger('mouseup');

      // 阶段二：handleCellClick 改调 movePlayer（移动式交互），不再直接调 revealGrid
      expect(explorationStore.movePlayer).toHaveBeenCalledWith(1, 0);
    });

    it('点击已 completed 单元格经 movePlayer 处理（不直接调 revealGrid）', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.grid = [
          [
            makeCell({
              x: 0, y: 0, type: 'monster',
              explored: true, accessible: false, visited: true,
              completed: true, monsterId: 'goblin',
            }),
          ],
        ];
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      const cell = wrapper.find('[data-x="0"][data-y="0"]');
      await cell.trigger('mousedown', { clientX: 100, clientY: 100 });
      await cell.trigger('mouseup');

      // 阶段二：点击统一走 movePlayer 入口；completed 拒绝逻辑由 movePlayer 内部处理
      expect(explorationStore.movePlayer).toHaveBeenCalledWith(0, 0);
      expect(explorationStore.revealGrid).not.toHaveBeenCalled();
    });

    it('未揭示非前沿格不在 DOM：点击空白处拿不到 .cell，不触发 movePlayer 也不报错', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        // 测试桩数据仅覆盖渲染所需字段，用 as unknown as 收窄到 store 状态类型（不新增 any）
        state.currentLocation = makeLocation() as unknown as typeof state.currentLocation;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        state.grid = [
          [
            makeCell({ x: 0, y: 0, type: 'empty', explored: true, accessible: false, visited: true }),
            makeCell({ x: 1, y: 0, type: 'monster', explored: false, accessible: true, visited: false, monsterId: 'goblin' }),
            makeCell({ x: 2, y: 0, type: 'monster', explored: false, accessible: false, visited: false, monsterId: 'goblin' }),
          ],
        ];
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      // (1,0) 邻接已探索格 → 前沿，可点；(2,0) 四邻全未知 → 整块不渲染
      expect(wrapper.find('[data-x="1"][data-y="0"]').exists()).toBe(true);
      expect(wrapper.find('[data-x="2"][data-y="0"]').exists()).toBe(false);

      // 事件起点落在容器上（相当于点到未渲染格所在的空白区）：closest('.cell') 拿不到节点，
      // endDrag / onTouchEnd 的判空分支必须安全返回而不是炸在 dataset 上
      const container = wrapper.find('.exploration-grid-container');
      await container.trigger('mousedown', { clientX: 10, clientY: 10 });
      await container.trigger('mouseup');
      expect(explorationStore.movePlayer).not.toHaveBeenCalled();

      // 前沿未知格仍可点击（走同一个 movePlayer 入口）
      const frontier = wrapper.find('[data-x="1"][data-y="0"]');
      await frontier.trigger('mousedown', { clientX: 100, clientY: 100 });
      await frontier.trigger('mouseup');
      expect(explorationStore.movePlayer).toHaveBeenCalledWith(1, 0);
    });

    // P15-601：进入不同区域前若有未完成进度需先确认，防止 enterArea 直接覆盖
    describe('区域切换覆盖确认（P15-601）', () => {
      /** 预设：当前探索停在 zone-7（有未探索格、目标未达成），地图已指向 zone-9 */
      function setupStaleProgress() {
        const mapStore = useMapStore(pinia);
        mapStore.$patch((state) => {
          state.currentLocation = makeLocation('zone-9', '暴风城') as any;
        });
        const explorationStore = useExplorationStore(pinia);
        explorationStore.$patch((state) => {
          state.currentAreaId = 'zone-7';
          state.explorationComplete = false;
          state.grid = [
            [
              makeCell({ x: 0, y: 0, explored: true }),
              makeCell({ x: 1, y: 0, explored: false }),
            ],
          ];
        });
        return explorationStore;
      }

      it('有未完成进度且区域不匹配时弹出确认且不立即 enterArea', async () => {
        const explorationStore = setupStaleProgress();
        const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
        await flushPromises();

        // 未确认前不得覆盖旧区域进度
        expect(explorationStore.enterArea).not.toHaveBeenCalled();
        const popup = wrapper.findComponent(ConfirmPopup);
        expect(popup.exists()).toBe(true);
        expect(popup.props('visible')).toBe(true);
      });

      it('确认后调用 enterArea 切换到目标区域并关闭弹窗', async () => {
        const explorationStore = setupStaleProgress();
        const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
        await flushPromises();

        const popup = wrapper.findComponent(ConfirmPopup);
        popup.vm.$emit('confirm');
        await flushPromises();

        expect(explorationStore.enterArea).toHaveBeenCalledTimes(1);
        expect(explorationStore.enterArea).toHaveBeenCalledWith('zone-9');
        expect(popup.props('visible')).toBe(false);
      });

      it('取消后不切换区域，旧区域进度保留', async () => {
        const explorationStore = setupStaleProgress();
        const mapStore = useMapStore(pinia);
        vi.mocked(mapStore.revertLocation).mockReturnValue(true);
        const toast = useToast();
        toast.close();
        const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
        await flushPromises();

        const popup = wrapper.findComponent(ConfirmPopup);
        popup.vm.$emit('cancel');
        await flushPromises();

        expect(explorationStore.enterArea).not.toHaveBeenCalled();
        expect(popup.props('visible')).toBe(false);
        // 旧区域进度未被清除
        expect(explorationStore.currentAreaId).toBe('zone-7');
        // P18-008：取消需把地图侧 currentLocation 回退到仍在探索的 zone-7，否则口径分裂
        expect(mapStore.revertLocation).toHaveBeenCalledWith('zone-7');
        expect(toast.visible.value).toBe(false);
      });

      it('P18-008 回退失败时提示玩家重新进入该区域', async () => {
        setupStaleProgress();
        const mapStore = useMapStore(pinia);
        vi.mocked(mapStore.revertLocation).mockReturnValue(false);
        const toast = useToast();
        toast.close();
        const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
        await flushPromises();

        wrapper.findComponent(ConfirmPopup).vm.$emit('cancel');
        await flushPromises();

        expect(mapStore.revertLocation).toHaveBeenCalledWith('zone-7');
        expect(toast.message.value).toBe('区域回退失败，请重新进入该区域');
        expect(toast.type.value).toBe('warning');
      });

      it('进度已完成且无未探索格时直接 enterArea 不打扰用户', async () => {
        const mapStore = useMapStore(pinia);
        mapStore.$patch((state) => {
          state.currentLocation = makeLocation('zone-9') as any;
        });
        const explorationStore = useExplorationStore(pinia);
        explorationStore.$patch((state) => {
          state.currentAreaId = 'zone-7';
          state.explorationComplete = true;
          state.grid = [
            [makeCell({ x: 0, y: 0, explored: true })],
          ];
        });
        const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
        await flushPromises();

        expect(explorationStore.enterArea).toHaveBeenCalledWith('zone-9');
        expect(wrapper.findComponent(ConfirmPopup).props('visible')).toBe(false);
      });
    });

    it('拖动超过阈值后释放不触发 movePlayer', async () => {
      vi.useFakeTimers();
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const explorationStore = useExplorationStore(pinia);
      explorationStore.$patch((state) => {
        // (0,0) 已探索作为参照，(1,0) 是邻接它的未知前沿格（非前沿未知格根本不进 DOM，无从拖起）
        state.grid = [
          [
            makeCell({ x: 0, y: 0, type: 'empty', explored: true, accessible: false, visited: true }),
            makeCell({ x: 1, y: 0, type: 'monster', explored: false, accessible: true, visited: false, monsterId: 'goblin' }),
          ],
        ];
      });
      const wrapper = shallowMount(ExplorationView, { global: { plugins: [pinia] } });
      await wrapper.vm.$nextTick();

      const cell = wrapper.find('[data-x="1"][data-y="0"]');
      const container = wrapper.find('.exploration-grid-container');
      await cell.trigger('mousedown', { clientX: 100, clientY: 100 });
      // 移动 30px 超过 DRAG_THRESHOLD(5)，标记为拖动
      await container.trigger('mousemove', { clientX: 130, clientY: 100 });
      // 刷新 rAF 回调，使 hasDragged 被正确设置
      vi.runAllTimers();
      await container.trigger('mouseup');

      // 阶段二：拖动不触发 movePlayer（移动入口）
      expect(explorationStore.movePlayer).not.toHaveBeenCalled();
      vi.useRealTimers();
    });
  });
});
