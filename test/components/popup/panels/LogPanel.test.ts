/**
 * @fileoverview LogPanel 冒险日志面板内容组件单元测试
 *
 * 覆盖 P21-024（日志面板无渲染上限）：
 * 1. 超出渲染上限只渲染最近 300 条，并给出「更早日志已折叠（N 条）」占位
 * 2. 未超上限时全量渲染且不出占位
 * 3. 裁剪只作用于展示：Store 侧 `logs` 仍保留全量（数据侧上限不动）
 *
 * 遵循 code_rule：
 *  - 不断言 CSS 样式值，仅断言节点数量、文本与 class。
 *  - 使用 mount + createStubPinia 真实渲染；mock @iconify/vue 避免真实网络加载。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import type { Pinia } from 'pinia';
import LogPanel from '@/components/popup/panels/LogPanel.vue';
import { useLogStore } from '@/modules/log';
import { eventBus } from '@/modules/bus';
import { createStubPinia } from '../../../utils/setup';

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ show: vi.fn() }),
}));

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
    loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v10z"/>' }),
  };
});

/** 造 n 条可区分的日志（id 唯一，便于验证倒序与 key） */
function makeLogs(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `log_${i}`,
    timestamp: 1_700_000_000_000 + i,
    type: 'info',
    message: `第 ${i} 条日志`,
  })) as never[];
}

function mountPanel(pinia: Pinia) {
  const wrapper = mount(LogPanel, {
    props: { visible: true, currentArea: '新手森林' },
    global: { plugins: [pinia] },
  });
  return wrapper;
}

describe('LogPanel 冒险日志渲染裁剪（P21-024）', () => {
  beforeEach(() => {
    eventBus.clearAll();
  });

  it('超出上限只渲染最近 300 条，并给出折叠条数（满日志不再堆满 DOM）', async () => {
    const pinia = createStubPinia();
    useLogStore().$patch({ logs: makeLogs(350) });

    const wrapper = mountPanel(pinia);
    await flushPromises();

    expect(wrapper.findAll('.log-entry')).toHaveLength(300);
    expect(wrapper.find('.log-collapsed').text()).toBe('更早日志已折叠（50 条）');
    // store 侧 logs 为倒序约定（`addLogEntry` 头插，头部即最新），裁剪必须取头部窗口：
    // 首条 = 头部（最新），末条 = 第 300 条，被裁掉的是尾部的更早日志
    const entries = wrapper.findAll('.log-entry');
    expect(entries[0].find('.log-message').text()).toBe('第 0 条日志');
    expect(entries[299].find('.log-message').text()).toBe('第 299 条日志');
  });

  it('未超上限时不出折叠占位，日志全量可见', async () => {
    const pinia = createStubPinia();
    useLogStore().$patch({ logs: makeLogs(12) });

    const wrapper = mountPanel(pinia);
    await flushPromises();

    expect(wrapper.findAll('.log-entry')).toHaveLength(12);
    expect(wrapper.find('.log-collapsed').exists()).toBe(false);
  });

  it('裁剪只作用于展示：Store 仍保留全量日志（数据侧上限不在本项处置）', async () => {
    const pinia = createStubPinia();
    const logStore = useLogStore();
    logStore.$patch({ logs: makeLogs(350) });

    const wrapper = mountPanel(pinia);
    await flushPromises();

    expect(wrapper.findAll('.log-entry')).toHaveLength(300);
    expect(logStore.logs).toHaveLength(350);
    expect(logStore.logs[349].message).toBe('第 349 条日志');
  });
});
