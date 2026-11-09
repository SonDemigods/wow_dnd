/**
 * @fileoverview TalentsPanel 天赋面板内容组件单元测试
 *
 * 覆盖 TalentsPanel.vue 的"重置天赋"确认流程（P15-985 语义，
 * 随 TalentPopup.vue 死代码删除自 TalentPopup.test.ts 迁移而来）：
 * 1. P15-985：resetAllAllocations 失败（reject）时不得提示"已重置"，
 *    需给出中文失败提示（避免假成功 + unhandled rejection）
 * 2. P15-985：resetAllAllocations 成功后才提示"已重置所有天赋分配"
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言文本与 stub 调用。
 *  - 使用 mount + createStubPinia 隔离 Store 副作用。
 *  - mock @iconify/vue 避免真实网络加载。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import TalentsPanel from '@/components/popup/panels/TalentsPanel.vue';
import { useTalentStore } from '@/modules/character/talents';
import { createStubPinia } from '../../../utils/setup';

vi.mock('@iconify/vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    Icon: defineComponent({
      name: 'MockIcon',
      props: ['icon', 'width', 'height', 'color'],
      setup(props) {
        return () =>
          h('span', {
            class: 'mock-icon',
            'data-icon': props.icon,
          });
      },
    }),
    loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
  };
});

describe('TalentsPanel 天赋面板内容组件', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  /** 预设：当前职业 + 已投入 1 点（重置按钮可点击），返回 store 引用 */
  function setupAllocated() {
    const pinia = createStubPinia();
    const talentStore = useTalentStore();
    talentStore.$patch({
      currentClassId: 'warrior',
      allocations: { talent_a: 1 },
    });
    return { pinia, talentStore };
  }

  // P15-985 修复：重置为 async，失败不得假报"已重置"
  describe('重置天赋 await 化（P15-985）', () => {
    it('resetAllAllocations 拒绝时不提示"已重置"，给出失败提示', async () => {
      // Arrange：重置操作模拟持久化失败
      const { pinia, talentStore } = setupAllocated();
      vi.mocked(talentStore.resetAllAllocations).mockRejectedValue(new Error('模拟持久化失败'));

      const wrapper = mount(TalentsPanel, {
        global: { plugins: [pinia] },
      });

      // Act：两次点击"重置天赋"（第一次进入确认态，第二次真正执行）
      const resetBtn = wrapper.find('.reset-btn');
      expect(resetBtn.exists()).toBe(true);
      await resetBtn.trigger('click');
      await resetBtn.trigger('click');
      await flushPromises();

      // Assert：只见失败提示（T3-3：展示具体失败原因），不见"已重置"；重置操作确实被发起一次
      const toast = wrapper.find('.talent-toast');
      expect(toast.exists()).toBe(true);
      expect(toast.text()).toContain('模拟持久化失败');
      expect(toast.text()).not.toContain('已重置');
      expect(talentStore.resetAllAllocations).toHaveBeenCalledTimes(1);
    });

    it('resetAllAllocations 成功后才提示"已重置所有天赋分配"', async () => {
      // Arrange：重置操作成功
      const { pinia, talentStore } = setupAllocated();
      vi.mocked(talentStore.resetAllAllocations).mockResolvedValue(undefined);

      const wrapper = mount(TalentsPanel, {
        global: { plugins: [pinia] },
      });

      // Act
      const resetBtn = wrapper.find('.reset-btn');
      await resetBtn.trigger('click');
      await resetBtn.trigger('click');
      await flushPromises();

      // Assert
      expect(talentStore.resetAllAllocations).toHaveBeenCalledTimes(1);
      expect(wrapper.find('.talent-toast').text()).toBe('已重置所有天赋分配');
    });
  });

  // P19-010 修复：洗点类操作在途窗口内不得再次进入执行分支（重复扣洗点费 / learn 循环交错）
  describe('洗点在途互斥（P19-010）', () => {
    it('重置在途期间重复点击不再触发第二次重置', async () => {
      // Arrange：重置挂起，模拟 IndexedDB 写入窗口
      const { pinia, talentStore } = setupAllocated();
      let release: () => void = () => {};
      vi.mocked(talentStore.resetAllAllocations).mockImplementation(
        () => new Promise<void>(res => { release = res; })
      );

      const wrapper = mount(TalentsPanel, { global: { plugins: [pinia] } });

      // Act：确认 → 执行 → 在途期间继续点击
      const resetBtn = wrapper.find('.reset-btn');
      await resetBtn.trigger('click');
      await resetBtn.trigger('click');
      await flushPromises();
      await resetBtn.trigger('click');
      await resetBtn.trigger('click');

      // Assert：只发起一次
      expect(talentStore.resetAllAllocations).toHaveBeenCalledTimes(1);

      release();
      await flushPromises();
      expect(talentStore.resetAllAllocations).toHaveBeenCalledTimes(1);
    });

    it('应用方案在途期间重复点击方案芯片不再触发第二次应用', async () => {
      const pinia = createStubPinia();
      const talentStore = useTalentStore();
      talentStore.$patch({ currentClassId: 'warrior', presets: [{ talent_a: 1 }] });
      let release: () => void = () => {};
      vi.mocked(talentStore.applyPreset).mockImplementation(
        () => new Promise<never>(() => { release = () => {}; })
      );

      const wrapper = mount(TalentsPanel, { global: { plugins: [pinia] } });
      const chip = wrapper.find('.preset-chip');
      expect(chip.exists()).toBe(true);

      await chip.trigger('click');
      await chip.trigger('click');
      await chip.trigger('click');

      expect(talentStore.applyPreset).toHaveBeenCalledTimes(1);
      // 释放挂起的 Promise 引用，避免用例结束后仍持有闭包
      release();
    });

    it('在途期间重置 / 推荐加点按钮进入禁用态', async () => {
      const { pinia, talentStore } = setupAllocated();
      let release: () => void = () => {};
      vi.mocked(talentStore.resetAllAllocations).mockImplementation(
        () => new Promise<void>(res => { release = res; })
      );

      const wrapper = mount(TalentsPanel, { global: { plugins: [pinia] } });
      const resetBtn = wrapper.find('.reset-btn');
      await resetBtn.trigger('click');
      await resetBtn.trigger('click');
      await flushPromises();

      expect(resetBtn.attributes('disabled')).toBeDefined();
      expect(wrapper.find('.recommend-btn').attributes('disabled')).toBeDefined();

      release();
      await flushPromises();
    });
  });

  // P19-030 修复：预设读写缺少 try/catch，落库失败会 silently 变成未处理 rejection
  describe('预设持久化失败反馈（P19-030）', () => {
    it('savePreset 落库失败时给出中文提示', async () => {
      const pinia = createStubPinia();
      const talentStore = useTalentStore();
      talentStore.$patch({ currentClassId: 'warrior', allocations: { talent_a: 1 } });
      vi.mocked(talentStore.savePreset).mockRejectedValue(new Error('模拟写库失败'));

      const wrapper = mount(TalentsPanel, { global: { plugins: [pinia] } });
      await wrapper.find('.save-preset-btn').trigger('click');
      await flushPromises();

      const toast = wrapper.find('.talent-toast');
      expect(toast.text()).toBe('保存方案失败，请重试');
    });

    it('removePreset 落库失败时给出中文提示', async () => {
      const pinia = createStubPinia();
      const talentStore = useTalentStore();
      talentStore.$patch({ currentClassId: 'warrior', presets: [{ talent_a: 1 }] });
      vi.mocked(talentStore.removePreset).mockRejectedValue(new Error('模拟写库失败'));

      const wrapper = mount(TalentsPanel, { global: { plugins: [pinia] } });
      await wrapper.find('.preset-chip').trigger('contextmenu');
      await flushPromises();

      expect(wrapper.find('.talent-toast').text()).toBe('删除方案失败，请重试');
    });
  });
});
