/**
 * @fileoverview TalentPopup 天赋弹窗组件单元测试（P15-985 补充）
 *
 * 覆盖 TalentPopup.vue 的"重置天赋"确认流程：
 * 1. P15-985：resetAllAllocations 失败（reject）时不得提示"已重置"，
 *    需给出中文失败提示（原实现未 await 假成功 + unhandled rejection）
 * 2. P15-985：resetAllAllocations 成功后才提示"已重置所有天赋分配"
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言文本与 stub 调用。
 *  - 使用 mount + createStubPinia 隔离 Store 副作用。
 *  - mock @iconify/vue 避免真实网络加载。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import TalentPopup from '@/components/popup/TalentPopup.vue';
import { useTalentStore } from '@/modules/character/talents';
import { createStubPinia } from '../../utils/setup';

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

describe('TalentPopup 天赋弹窗组件', () => {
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
  describe('P15-985 重置天赋 await 化', () => {
    it('P15-985：resetAllAllocations 拒绝时不提示"已重置"，给出失败提示', async () => {
      // Arrange：重置操作模拟持久化失败
      const { pinia, talentStore } = setupAllocated();
      vi.mocked(talentStore.resetAllAllocations).mockRejectedValue(new Error('模拟持久化失败'));

      const wrapper = mount(TalentPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      // Act：两次点击"重置天赋"（第一次进入确认态，第二次真正执行）
      const resetBtn = wrapper.find('.reset-btn');
      expect(resetBtn.exists()).toBe(true);
      await resetBtn.trigger('click');
      await resetBtn.trigger('click');
      await flushPromises();

      // Assert：只见失败提示，不见"已重置"；重置操作确实被发起一次
      const toast = wrapper.find('.talent-toast');
      expect(toast.exists()).toBe(true);
      expect(toast.text()).toContain('重置天赋失败');
      expect(toast.text()).not.toContain('已重置');
      expect(talentStore.resetAllAllocations).toHaveBeenCalledTimes(1);
    });

    it('P15-985：resetAllAllocations 成功后才提示"已重置所有天赋分配"', async () => {
      // Arrange：重置操作成功
      const { pinia, talentStore } = setupAllocated();
      vi.mocked(talentStore.resetAllAllocations).mockResolvedValue(undefined);

      const wrapper = mount(TalentPopup, {
        props: { visible: true },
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
});
