/**
 * @fileoverview ProgressPopup 进度弹窗组件单元测试（P15-1011）
 *
 * 覆盖懒挂载首开场景（GameMain 以 v-if + visible=true 同时挂载）：
 * 1. P15-1011：visible 初始 true 且日志有未读 → 挂载即切日志段并触发 markAllRead 链路
 * 2. P15-1011：visible 初始 true 且无未读 → 挂载保持任务段
 *
 * 遵循 code_rule：
 *  - createStubPinia 隔离 store 副作用（markAllRead 为 stub action 可直接断言）。
 *  - 保留真实 LogPanel（markAllRead 由其 visible watch 触发，是本项修复的验证链路）。
 *  - mock @iconify/vue 避免真实网络加载；不断言 CSS 样式值。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ProgressPopup from '@/components/popup/ProgressPopup.vue';
import LogPanel from '@/components/popup/panels/LogPanel.vue';
import { useLogStore } from '@/modules/log';
import { eventBus } from '@/modules/bus';
import { createStubPinia } from '../../utils/setup';

vi.mock('@iconify/vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    Icon: defineComponent({
      name: 'MockIcon',
      props: ['icon', 'width', 'height', 'color'],
      setup(props) {
        return () => h('span', { class: 'mock-icon', 'data-icon': props.icon });
      },
    }),
    loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
  };
});

describe('ProgressPopup 进度弹窗（P15-1011 懒挂载首开分段切换）', () => {
  beforeEach(() => {
    eventBus.clearAll();
  });

  it('P15-1011：visible 初始 true 且有未读日志时挂载即切日志段并触发 markAllRead', () => {
    // Arrange：stub pinia 预设未读日志数（模拟"挂载即 visible=true"的懒挂载首开）
    const pinia = createStubPinia();
    const logStore = useLogStore();
    logStore.$patch({ unreadCount: 2 });

    // Act：挂载 QuestPanel 打桩，保留真实 LogPanel 以验证 markAllRead 链路
    const wrapper = mount(ProgressPopup, {
      props: { visible: true },
      global: { plugins: [pinia], stubs: { QuestPanel: true } },
    });

    // Assert：日志段按钮激活，LogPanel 接收 visible=true
    const tabs = wrapper.findAll('.progress-tab');
    expect(tabs[1].classes()).toContain('active');
    expect(tabs[0].classes()).not.toContain('active');
    expect(wrapper.findComponent(LogPanel).props('visible')).toBe(true);
    // markAllRead 链路被触发（未读角标由此清零）
    expect(logStore.markAllRead).toHaveBeenCalledTimes(1);
  });

  it('P15-1011：visible 初始 true 且无未读日志时挂载保持任务段', () => {
    // Arrange：unreadCount 默认 0
    const pinia = createStubPinia();
    const logStore = useLogStore();

    // Act
    const wrapper = mount(ProgressPopup, {
      props: { visible: true },
      global: { plugins: [pinia], stubs: { QuestPanel: true } },
    });

    // Assert：任务段激活，不触发 markAllRead
    const tabs = wrapper.findAll('.progress-tab');
    expect(tabs[0].classes()).toContain('active');
    expect(wrapper.findComponent(LogPanel).props('visible')).toBe(false);
    expect(logStore.markAllRead).not.toHaveBeenCalled();
  });
});
