/**
 * @fileoverview GameMain 游戏主界面组件单元测试
 *
 * 覆盖 GameMain.vue 的：
 * 1. 渲染骨架：.game-main 根元素、header/content/footer 三大区、6 个底部导航按钮、地图/探索标签页
 * 2. onMounted：注册探索 UI 回调、currentCharacterId 存在时调用 gameBootstrap.initialize 与 mapStore.getCurrentTab、CHARACTER_LEVEL_UP 监听
 * 3. onUnmounted：调用 gameBootstrap.dispose 清理
 * 4. $patch 预设 character/currentLocation 后断言玩家信息与区域信息渲染
 * 5. 关键交互：标签页切换、底部按钮打开弹窗、MapView emit enter-zone 切换视图、SystemPopup emit exit 透传
 *
 * 遵循 code_rule：
 *  - shallowMount + createStubPinia 隔离子组件与 store 副作用。
 *  - mock @/bootstrap/GameBootstrap 避免真实初始化连锁调用其他 Store。
 *  - mock @iconify/vue 避免 BaseIcon 真实加载图标。
 *  - eventBus 真实实现，beforeEach 中 clearAll；vi.clearAllMocks 重置 mock 调用记录。
 *  - 不断言计算后 CSS 样式值，仅断言 class、文本、props、emit、action 调用。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { shallowMount, flushPromises } from '@vue/test-utils';
import GameMain from '@/components/GameMain.vue';
import MapView from '@/components/MapView.vue';
import ExplorationView from '@/components/ExplorationView.vue';
import CharacterInfoPopup from '@/components/popup/CharacterInfoPopup.vue';
import SystemPopup from '@/components/popup/SystemPopup.vue';
import { useCharacterStore } from '@/modules/character';
import { useMapStore } from '@/modules/map';
import { useExplorationStore } from '@/modules/exploration';
import { useGameStore } from '@/modules/game';
import { eventBus, GameEvents } from '@/modules/bus';
import { gameBootstrap } from '@/bootstrap/GameBootstrap';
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

vi.mock('@/bootstrap/GameBootstrap', () => ({
  gameBootstrap: {
    initialize: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn(),
  },
}));

// mock Tone.js 依赖的 audio service 模块，避免 jsdom 下 new Tone.Filter() 报错
// （GameMain 间接通过 AudioSettingsPopup → useAudioStore → audioService 引入）
vi.mock('@/modules/audio/service', () => ({
  audioService: {},
}));

/** 构造测试用地点数据 */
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

describe('GameMain 游戏主界面组件', () => {
  let pinia: ReturnType<typeof createStubPinia>;

  beforeEach(() => {
    pinia = createStubPinia();
    eventBus.clearAll();
    vi.clearAllMocks();
  });

  describe('渲染骨架', () => {
    it('渲染 .game-main 根元素及 header/content/footer 三大区域', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.find('.game-main').exists()).toBe(true);
      expect(wrapper.find('.game-header').exists()).toBe(true);
      expect(wrapper.find('.game-content').exists()).toBe(true);
      expect(wrapper.find('.game-footer').exists()).toBe(true);
    });

    it('底部渲染 5 个 .footer-btn 导航按钮', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.findAll('.footer-btn')).toHaveLength(5);
    });

    it('底部按钮文本含角色/背包/构筑/进度/系统', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const texts = wrapper.findAll('.footer-btn').map(b => b.text());
      expect(texts.some(t => t.includes('角色'))).toBe(true);
      expect(texts.some(t => t.includes('背包'))).toBe(true);
      expect(texts.some(t => t.includes('构筑'))).toBe(true);
      expect(texts.some(t => t.includes('进度'))).toBe(true);
      expect(texts.some(t => t.includes('系统'))).toBe(true);
    });

    it('渲染 .content-tabs 含"地图"与"探索"两个标签', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const tabs = wrapper.findAll('.content-tab');
      expect(tabs).toHaveLength(2);
      expect(tabs[0].text()).toContain('地图');
      expect(tabs[1].text()).toContain('探索');
    });

    it('默认渲染 MapView 而非 ExplorationView', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.findComponent(MapView).exists()).toBe(true);
      expect(wrapper.findComponent(ExplorationView).exists()).toBe(false);
    });
  });

  describe('onMounted 初始化', () => {
    it('挂载后调用 explorationStore.registerUICallbacks', async () => {
      const explorationStore = useExplorationStore(pinia);
      shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(explorationStore.registerUICallbacks).toHaveBeenCalledTimes(1);
    });

    it('currentCharacterId 存在时调用 gameBootstrap.initialize(cid)', async () => {
      // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
      useGameStore(pinia).$patch((state) => {
        state.currentCharacterId = 'char-1';
      });
      shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(gameBootstrap.initialize).toHaveBeenCalledWith('char-1');
    });

    it('无 currentCharacterId 时不调用 gameBootstrap.initialize', async () => {
      shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(gameBootstrap.initialize).not.toHaveBeenCalled();
    });

    it('currentCharacterId 存在时调用 mapStore.getCurrentTab', async () => {
      // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
      useGameStore(pinia).$patch((state) => {
        state.currentCharacterId = 'char-1';
      });
      const mapStore = useMapStore(pinia);
      shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(mapStore.getCurrentTab).toHaveBeenCalled();
    });

    it('CHARACTER_LEVEL_UP 事件触发后 .player-level 含 level-up class', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel: 1, newLevel: 2 });
      await wrapper.vm.$nextTick();
      expect(wrapper.find('.player-level').classes()).toContain('level-up');
    });
  });

  describe('P15-1002 初始化失败错误态', () => {
    it('gameBootstrap.initialize 抛错时渲染错误提示且不渲染可交互地图', async () => {
      useGameStore(pinia).$patch((state) => {
        state.currentCharacterId = 'char-1';
      });
      vi.mocked(gameBootstrap.initialize).mockRejectedValueOnce(new Error('初始化失败'));

      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();

      // 初始化失败：渲染 .content-error 出口，不渲染地图（避免"假活"界面）
      expect(wrapper.find('.content-error').exists()).toBe(true);
      expect(wrapper.findComponent(MapView).exists()).toBe(false);
      // 提供返回主菜单入口
      expect(wrapper.find('.content-error-btn').exists()).toBe(true);
    });
  });

  describe('onUnmounted 清理', () => {
    it('卸载后调用 gameBootstrap.dispose', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      wrapper.unmount();
      expect(gameBootstrap.dispose).toHaveBeenCalledTimes(1);
    });
  });

  describe('$patch 预设状态后断言渲染', () => {
    it('预设 character 后 .player-name 显示角色名', async () => {
      const characterStore = useCharacterStore(pinia);
      characterStore.$patch((state) => {
        state.character = {
          name: '亚瑟', level: 5, hp: 100, maxHp: 100,
          mana: 50, maxMana: 50, exp: 0, expToNextLevel: 100, gold: 200,
        } as any;
      });
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.find('.player-name').text()).toBe('亚瑟');
    });

    it('预设 character 后 .player-level 显示 Lv.级别', async () => {
      const characterStore = useCharacterStore(pinia);
      characterStore.$patch((state) => {
        state.character = {
          name: '亚瑟', level: 5, hp: 100, maxHp: 100,
          mana: 50, maxMana: 50, exp: 0, expToNextLevel: 100, gold: 200,
        } as any;
      });
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.find('.player-level').text()).toContain('Lv.5');
    });

    it('预设 currentLocation 后 .area-info 显示区域名', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation('area1', '艾尔文森林') as any;
      });
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.find('.area-info').text()).toContain('艾尔文森林');
    });

    it('未预设 currentLocation 时 .area-info 显示"未知区域"', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      expect(wrapper.find('.area-info').text()).toContain('未知区域');
    });
  });

  describe('标签页与导航交互', () => {
    it('点击"地图"标签调用 mapStore.saveCurrentTab("map")', async () => {
      const mapStore = useMapStore(pinia);
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const mapTab = wrapper.findAll('.content-tab').find(t => t.text().includes('地图'));
      await mapTab!.trigger('click');
      expect(mapStore.saveCurrentTab).toHaveBeenCalledWith('map');
    });

    it('点击"地图"标签 emit UI_CLICK({source:"tab_map"})', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, spy);
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const mapTab = wrapper.findAll('.content-tab').find(t => t.text().includes('地图'));
      await mapTab!.trigger('click');
      expect(spy).toHaveBeenCalledWith({ source: 'tab_map' });
    });

    it('无 currentLocation 时点击"探索"标签不调用 saveCurrentTab', async () => {
      const mapStore = useMapStore(pinia);
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const exploreTab = wrapper.findAll('.content-tab').find(t => t.text().includes('探索'));
      await exploreTab!.trigger('click');
      expect(mapStore.saveCurrentTab).not.toHaveBeenCalled();
    });

    it('有 currentLocation 时点击"探索"标签调用 saveCurrentTab("explore")', async () => {
      const mapStore = useMapStore(pinia);
      mapStore.$patch((state) => {
        state.currentLocation = makeLocation() as any;
      });
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const exploreTab = wrapper.findAll('.content-tab').find(t => t.text().includes('探索'));
      await exploreTab!.trigger('click');
      expect(mapStore.saveCurrentTab).toHaveBeenCalledWith('explore');
    });

    it('点击"角色"底部按钮后 CharacterInfoPopup visible 变为 true', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const charBtn = wrapper.findAll('.footer-btn').find(b => b.text().includes('角色'));
      await charBtn!.trigger('click');
      await flushPromises();
      // B1/B2：异步组件 + v-if 延迟挂载，检查内部状态而非 stub props
      expect(wrapper.vm.showCharacterInfo).toBe(true);
      expect(wrapper.vm.popupMounted.characterInfo).toBe(true);
      expect(wrapper.findComponent(CharacterInfoPopup).exists()).toBe(true);
    });

    it('点击"角色"按钮 emit UI_CLICK({source:"nav_character_info"})', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, spy);
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const charBtn = wrapper.findAll('.footer-btn').find(b => b.text().includes('角色'));
      await charBtn!.trigger('click');
      expect(spy).toHaveBeenCalledWith({ source: 'nav_character_info' });
    });

    // P18-028 修复：顶栏玩家信息区原本只有 cursor:pointer + hover 的可点击暗示，
    // 模板未绑定事件，点击无任何反应。现接上与底部导航「角色」同一路径。
    it('P18-028：点击顶栏玩家信息区打开角色面板并发出面板打开事件', async () => {
      const clickSpy = vi.fn();
      const openSpy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, clickSpy);
      eventBus.on(GameEvents.UI_PANEL_OPENED, openSpy);

      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      await wrapper.find('.player-info').trigger('click');
      await flushPromises();

      expect(wrapper.vm.showCharacterInfo).toBe(true);
      expect(wrapper.vm.popupMounted.characterInfo).toBe(true);
      expect(wrapper.findComponent(CharacterInfoPopup).exists()).toBe(true);
      expect(clickSpy).toHaveBeenCalledWith({ source: 'nav_character_info' });
      expect(openSpy).toHaveBeenCalledWith({ panel: 'character_info' });
    });
  });

  describe('子组件 emit 透传', () => {
    it('MapView emit enter-zone 后切换到 ExplorationView', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      const mapView = wrapper.findComponent(MapView);
      expect(mapView.exists()).toBe(true);
      mapView.vm.$emit('enter-zone');
      await flushPromises();
      // 异步组件切换后需 flushPromises 等待 stub 渲染（B1/B2）
      expect(wrapper.findComponent(ExplorationView).exists()).toBe(true);
      expect(wrapper.findComponent(MapView).exists()).toBe(false);
    });

    it('SystemPopup emit exit 时组件透传 exit 事件', async () => {
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      // SystemPopup 由 v-if="popupMounted.system" 延迟挂载，需先触发系统按钮（B1/B2）
      const sysBtn = wrapper.findAll('.footer-btn').find(b => b.text().includes('系统'));
      await sysBtn!.trigger('click');
      await flushPromises();
      const systemPopup = wrapper.findComponent(SystemPopup);
      expect(systemPopup.exists()).toBe(true);
      systemPopup.vm.$emit('exit');
      await wrapper.vm.$nextTick();
      expect(wrapper.emitted('exit')).toHaveLength(1);
    });

    it('P15-1023：角色面板 emit open-inventory 跳转背包时补发 UI_PANEL_CLOSED(character_info)', async () => {
      // P15-1023 回归：跳转直接改状态关闭角色面板，需补发面板关闭事件使开关成对
      const closeSpy = vi.fn();
      eventBus.on(GameEvents.UI_PANEL_CLOSED, closeSpy);
      const wrapper = shallowMount(GameMain, { global: { plugins: [pinia] } });
      await flushPromises();
      // 先打开角色面板使 CharacterInfoPopup 挂载
      const charBtn = wrapper.findAll('.footer-btn').find(b => b.text().includes('角色'));
      await charBtn!.trigger('click');
      await flushPromises();
      closeSpy.mockClear();
      const charPopup = wrapper.findComponent(CharacterInfoPopup);
      expect(charPopup.exists()).toBe(true);
      // Act：角色面板装备段点击"前往背包"
      charPopup.vm.$emit('open-inventory');
      await flushPromises();
      // Assert：关闭事件成对补发，且背包面板被打开
      expect(closeSpy).toHaveBeenCalledWith({ panel: 'character_info' });
      expect(wrapper.vm.showInventory).toBe(true);
      expect(wrapper.vm.popupMounted.inventory).toBe(true);
    });
  });
});
