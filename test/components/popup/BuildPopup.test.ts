/**
 * @fileoverview BuildPopup 构筑弹窗组件单元测试（P15-1011）
 *
 * 覆盖懒挂载首开场景（GameMain 以 v-if + visible=true 同时挂载）：
 * 1. P15-1011：visible 初始 true 且有未分配天赋点 → 挂载即切天赋段
 * 2. P15-1011：visible 初始 true 且无天赋点 → 挂载保持技能段
 *
 * 遵循 code_rule：
 *  - createStubPinia 隔离 store 副作用，仅预设天赋等级驱动 availablePoints 计算。
 *  - SkillsPanel/TalentsPanel 打桩，聚焦分段切换逻辑。
 *  - mock @iconify/vue 避免真实网络加载；不断言 CSS 样式值。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import BuildPopup from '@/components/popup/BuildPopup.vue';
import { useTalentStore } from '@/modules/character/talents';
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

describe('BuildPopup 构筑弹窗（P15-1011 懒挂载首开分段切换）', () => {
  beforeEach(() => {
    eventBus.clearAll();
  });

  it('P15-1011：visible 初始 true 且有未分配天赋点时挂载即切天赋段', () => {
    // Arrange：12 级无分配 → availablePoints = (12-10+1)*2 = 6 > 0
    const pinia = createStubPinia();
    const talentStore = useTalentStore();
    talentStore.$patch({ currentLevel: 12, allocations: [] });
    expect(talentStore.availablePoints).toBeGreaterThan(0);

    // Act：模拟懒挂载首开（挂载即 visible=true）
    const wrapper = mount(BuildPopup, {
      props: { visible: true },
      global: { plugins: [pinia], stubs: { SkillsPanel: true, TalentsPanel: true } },
    });

    // Assert：天赋段按钮激活（原实现缺 immediate 时首开永远停留在技能段）
    const tabs = wrapper.findAll('.build-tab');
    expect(tabs[1].classes()).toContain('active');
    expect(tabs[0].classes()).not.toContain('active');
  });

  it('P15-1011：visible 初始 true 且无天赋点时挂载保持技能段', () => {
    // Arrange：默认等级（低于天赋起始级）→ availablePoints = 0
    const pinia = createStubPinia();
    const talentStore = useTalentStore();
    expect(talentStore.availablePoints).toBe(0);

    // Act
    const wrapper = mount(BuildPopup, {
      props: { visible: true },
      global: { plugins: [pinia], stubs: { SkillsPanel: true, TalentsPanel: true } },
    });

    // Assert：技能段激活
    const tabs = wrapper.findAll('.build-tab');
    expect(tabs[0].classes()).toContain('active');
    expect(tabs[1].classes()).not.toContain('active');
  });
});
