/**
 * @fileoverview MultiOptionEventPopup 多选项事件弹窗组件单元测试
 *
 * 聚焦 P15-982 修复：父组件（useGameActions.handleEventChoice）在
 * applyEventChoice 完成后才关闭弹窗，await 期间弹窗仍可见且选项按钮可点，
 * 连点会重复 emit select 导致奖励/伤害重复结算。组件层防护：
 *  - 首个点击后所有选项按钮进入禁用态（:disabled）
 *  - 重复点击直接忽略，select 只 emit 一次
 *  - 新事件到达 / 弹窗关闭（event 置空）时复位禁用态
 *
 * 隔离策略（遵循 code_rule）：
 *  - mock @iconify/vue 避免真实网络加载（与 InventoryPopup 测试样板一致）。
 *  - 不断言 CSS 样式值，仅断言文本、disabled 属性与 emit。
 */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import MultiOptionEventPopup from '@/components/popup/MultiOptionEventPopup.vue';
import type { MultiOptionEventResult } from '@/modules/exploration';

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

/** 构造测试用多选项事件 */
function makeEvent(message = '发现一座古老祭坛'): MultiOptionEventResult {
  return {
    message,
    icon: 'game-icons:star-altar',
    choices: [
      { label: '触碰祭坛', icon: 'game-icons:bleeding-heart', effect: { type: 'exp', amount: 30 } },
      { label: '安全离开', effect: { type: 'heal', amount: 0 } },
    ],
  };
}

function mountPopup(event: MultiOptionEventResult | null = makeEvent()) {
  return mount(MultiOptionEventPopup, {
    props: { visible: true, event },
  });
}

describe('MultiOptionEventPopup 多选项事件弹窗组件', () => {
  it('visible=true 时渲染事件描述与全部选项按钮', () => {
    const wrapper = mountPopup();
    expect(wrapper.find('.event-message').text()).toBe('发现一座古老祭坛');
    expect(wrapper.findAll('.event-choice-btn')).toHaveLength(2);
  });

  // P15-982 修复：弹窗关闭前的连点只允许结算一次
  it('连点选项按钮只 emit 一次 select 且全部按钮进入禁用态', async () => {
    const wrapper = mountPopup();
    const buttons = wrapper.findAll('.event-choice-btn');

    // 连点第一个选项两次（模拟 applyEventChoice await 期间的二次点击）
    await buttons[0].trigger('click');
    await buttons[0].trigger('click');

    expect(wrapper.emitted('select')).toHaveLength(1);
    // 结算中所有选项按钮均禁用（含未点击的其他选项，避免改选其他效果）
    for (const btn of wrapper.findAll('.event-choice-btn')) {
      expect(btn.attributes('disabled')).toBeDefined();
    }
  });

  it('新事件到达时复位禁用态，可再次选择', async () => {
    const wrapper = mountPopup();
    await wrapper.findAll('.event-choice-btn')[0].trigger('click');
    expect(wrapper.emitted('select')).toHaveLength(1);

    // 父组件结算完成关闭弹窗后再次弹出新事件
    await wrapper.setProps({ event: null });
    await wrapper.setProps({ event: makeEvent('宝箱守卫挡住了去路') });

    const buttons = wrapper.findAll('.event-choice-btn');
    for (const btn of buttons) {
      expect(btn.attributes('disabled')).toBeUndefined();
    }
    await buttons[1].trigger('click');
    expect(wrapper.emitted('select')).toHaveLength(2);
  });
});
