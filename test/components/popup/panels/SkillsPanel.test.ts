/**
 * @fileoverview SkillsPanel 技能面板内容组件单元测试（P15-984 补充）
 *
 * 覆盖 SkillsPanel.vue 的记忆/遗忘交互函数：
 * 1. P14-903 对齐：技能槽满时点击"记忆"给出替换 warning toast，不再静默覆盖 0 号槽
 * 2. P15-984：equipSkill 返回 false 时给出失败 danger toast，barRenderKey 不递增
 * 3. P15-984：unequipSkill 返回 false 时给出失败 danger toast
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本与 stub 调用。
 *  - 使用 mount + createStubPinia 隔离 Store 副作用。
 *  - mock @iconify/vue 避免真实网络加载。
 *  - 镜像目录：src/components/popup/panels/SkillsPanel.vue -> test/components/popup/panels/SkillsPanel.test.ts
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import SkillsPanel from '@/components/popup/panels/SkillsPanel.vue';
import { useSkillStore, type Skill } from '@/modules/skill';
import { useGameStore } from '@/modules/game';
import { useToast, disposeToast } from '@/composables/useToast';
import { eventBus } from '@/modules/bus';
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

describe('SkillsPanel 技能面板内容组件', () => {
  beforeEach(() => {
    eventBus.clearAll();
    // useToast 为模块级单例，用例间必须复位避免 toast 状态互相污染
    disposeToast();
  });

  /** 预设当前角色与技能模板列表，返回 store 引用 */
  function setupSkills(templates: Skill[]) {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue(templates);
    return { pinia, skillsStore };
  }

  it('P15-984/P14-903 对齐：技能槽满时点击"记忆"提示替换信息而非静默覆盖', async () => {
    // Arrange：仅一个待记忆技能 s2，4 个槽位全部被其他技能占用
    const { pinia, skillsStore } = setupSkills([
      {
        id: 's2', name: '治疗术', icon: 'heal', description: '恢复生命',
        mpCost: 3, type: 'health_restore',
        effect: { type: 'health_restore', value: 5 }, unlockLevel: 1,
      },
    ]);
    skillsStore.$patch((state) => {
      state.skillBar = { slots: ['x1', 'x2', 'x3', 'x4'] };
    });
    vi.mocked(skillsStore.unequipSkill).mockResolvedValue(true);
    vi.mocked(skillsStore.equipSkill).mockResolvedValue(true);

    const wrapper = mount(SkillsPanel, { global: { plugins: [pinia] } });
    await flushPromises();
    // 渲染骨架：技能栏固定 4 槽
    expect(wrapper.findAll('.bar-slot')).toHaveLength(4);

    // Act：选中 s2 并点击"记忆"
    await wrapper.find('.skill-slot').trigger('click');
    await wrapper.find('.action-btn.memorize').trigger('click');
    await flushPromises();

    // Assert：与 SkillsPopup 同款槽满提示，替换流程显式执行
    const toast = useToast();
    expect(toast.visible.value).toBe(true);
    expect(toast.message.value).toContain('技能槽已满');
    expect(toast.message.value).toContain('治疗术');
    expect(toast.type.value).toBe('warning');
    expect(skillsStore.unequipSkill).toHaveBeenCalledWith('x1');
    expect(skillsStore.equipSkill).toHaveBeenCalledWith('s2', 0);
    // 成功后技能栏重渲染 key 已递增
    expect(wrapper.vm.barRenderKey).toBe(1);
  });

  it('P15-984：equipSkill 返回 false 时给出失败 toast 且不递增 barRenderKey', async () => {
    // Arrange：空技能栏 + 单技能 s1，store 层拒绝装备
    const { pinia, skillsStore } = setupSkills([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
    ]);
    vi.mocked(skillsStore.equipSkill).mockResolvedValue(false);

    const wrapper = mount(SkillsPanel, { global: { plugins: [pinia] } });
    await flushPromises();

    // Act
    await wrapper.find('.skill-slot').trigger('click');
    await wrapper.find('.action-btn.memorize').trigger('click');
    await flushPromises();

    // Assert：失败有中文 danger toast，barRenderKey 保持 0
    const toast = useToast();
    expect(toast.message.value).toContain('技能记忆失败');
    expect(toast.type.value).toBe('danger');
    expect(wrapper.vm.barRenderKey).toBe(0);
  });

  it('P15-984：unequipSkill 返回 false 时遗忘给出失败 toast', async () => {
    // Arrange：s1 已在技能栏中，store 层拒绝卸下
    const { pinia, skillsStore } = setupSkills([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
    ]);
    skillsStore.$patch((state) => {
      state.skillBar = { slots: ['s1', null, null, null] };
    });
    vi.mocked(skillsStore.unequipSkill).mockResolvedValue(false);

    const wrapper = mount(SkillsPanel, { global: { plugins: [pinia] } });
    await flushPromises();

    // Act：选中已装备技能并点击"遗忘"
    await wrapper.find('.skill-slot.equipped').trigger('click');
    await wrapper.find('.action-btn.forget').trigger('click');
    await flushPromises();

    // Assert：失败提示且不清空选中详情、不递增 barRenderKey
    const toast = useToast();
    expect(toast.message.value).toContain('技能遗忘失败');
    expect(toast.type.value).toBe('danger');
    expect(wrapper.vm.barRenderKey).toBe(0);
    expect(wrapper.find('.action-btn.forget').exists()).toBe(true);
  });
});
