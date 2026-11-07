/**
 * @fileoverview SkillsPopup 技能面板弹窗组件单元测试
 *
 * 覆盖 SkillsPopup.vue 的：
 * 1. onMounted（characterStore.currentCharacterId 有值）调用 skillsStore.initialize
 * 2. 渲染技能栏 4 个槽位 .bar-slot
 * 3. mock getSkillTemplatesByClass 返回技能数组时渲染对应数量 .skill-slot
 * 4. $patch skillBar.slots 让某技能已装备时渲染 .skill-slot.equipped
 * 5. 点击 .skill-slot 触发 UI_CLICK({source:'skill_select'})
 * 6. 点击"记忆"按钮触发 skillsStore.equipSkill 与 UI_CLICK({source:'skill_memorize'})
 * 7. 点击"遗忘"按钮触发 skillsStore.unequipSkill 与 UI_CLICK({source:'skill_forget'})
 * 8. BasePopup 关闭按钮触发 close 事件
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本、emit 与 stub 调用。
 *  - 使用 mount + createStubPinia 真实渲染 BasePopup / SkillTags 子组件。
 *  - mock @iconify/vue 避免真实网络加载。
 *  - 由于 createStubPinia 会 stub 所有 actions（含 getSkillTemplatesByClass），
 *    使用 vi.mocked(...).mockResolvedValue 预设返回值以驱动 loadClassSkills 渲染。
 *  - eventBus 使用真实实现，通过 eventBus.on 注册 spy 监听断言。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import SkillsPopup from '@/components/popup/SkillsPopup.vue';
import { useSkillStore } from '@/modules/skill';
import { useGameStore } from '@/modules/game';
import { useToast, disposeToast } from '@/composables/useToast';
import { eventBus, GameEvents } from '@/modules/bus';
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

describe('SkillsPopup 技能面板弹窗组件', () => {
  beforeEach(() => {
    eventBus.clearAll();
    // P14-903：useToast 为模块级单例，用例间必须复位避免 toast 状态互相污染
    disposeToast();
  });

  it('characterStore.currentCharacterId 有值时 onMounted 调用 skillsStore.initialize', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([]);

    mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();

    expect(skillsStore.initialize).toHaveBeenCalledWith('char1');
  });

  it('渲染技能栏 4 个 .bar-slot 槽位', () => {
    const pinia = createStubPinia();
    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    expect(wrapper.findAll('.bar-slot')).toHaveLength(4);
  });

  it('mock getSkillTemplatesByClass 返回 2 个技能时渲染 2 个 .skill-slot', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
      {
        id: 's2', name: '治疗术', icon: 'heal', description: '恢复生命',
        mpCost: 3, type: 'health_restore',
        effect: { type: 'health_restore', value: 5 }, unlockLevel: 2,
      },
    ]);

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();

    expect(wrapper.findAll('.skill-slot')).toHaveLength(2);
  });

  it('$patch skillBar.slots 让技能已装备时渲染 .skill-slot.equipped', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
    ]);
    skillsStore.$patch((state) => {
      state.skillBar = { slots: ['s1', null, null, null] };
    });

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();

    expect(wrapper.find('.skill-slot.equipped').exists()).toBe(true);
  });

  it('点击 .skill-slot 触发 UI_CLICK({source:"skill_select"})', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
    ]);
    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();
    await wrapper.find('.skill-slot').trigger('click');

    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'skill_select' });
  });

  it('选中未装备技能后点击"记忆"触发 skillsStore.equipSkill 与 UI_CLICK({source:"skill_memorize"})', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
    ]);
    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();
    await wrapper.find('.skill-slot').trigger('click');
    await wrapper.find('.action-btn.memorize').trigger('click');

    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'skill_memorize' });
    expect(skillsStore.equipSkill).toHaveBeenCalled();
  });

  it('选中已装备技能后点击"遗忘"触发 skillsStore.unequipSkill 与 UI_CLICK({source:"skill_forget"})', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
        mpCost: 5, type: 'magic_damage',
        effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
      },
    ]);
    skillsStore.$patch((state) => {
      state.skillBar = { slots: ['s1', null, null, null] };
    });
    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();
    await wrapper.find('.skill-slot.equipped').trigger('click');
    await wrapper.find('.action-btn.forget').trigger('click');

    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'skill_forget' });
    expect(skillsStore.unequipSkill).toHaveBeenCalledWith('s1');
  });

  // P14-903 修复：技能槽满时不再静默替换 0 号槽技能，需给出明确 toast 反馈
  it('P14-903：技能槽满时点击"记忆"提示替换信息而非静默覆盖', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's2', name: '治疗术', icon: 'heal', description: '恢复生命',
        mpCost: 3, type: 'health_restore',
        effect: { type: 'health_restore', value: 5 }, unlockLevel: 1,
      },
    ]);
    // 4 个槽位全部被占，且都不是待记忆技能 s2
    skillsStore.$patch((state) => {
      state.skillBar = { slots: ['x1', 'x2', 'x3', 'x4'] };
    });
    // P15-984：改为 await 按返回值反馈后，需预设成功返回值，
    // 否则 stub 默认 undefined 会触发失败 toast 覆盖槽满 warning
    // P18-010：替换改走 store 原子入口 replaceSkillAtSlot，不再单独调 unequipSkill
    vi.mocked(skillsStore.replaceSkillAtSlot).mockResolvedValue(true);

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();
    await wrapper.find('.skill-slot').trigger('click');
    await wrapper.find('.action-btn.memorize').trigger('click');
    await flushPromises();

    const toast = useToast();
    expect(toast.visible.value).toBe(true);
    expect(toast.message.value).toContain('技能槽已满');
    expect(toast.message.value).toContain('治疗术');
    expect(toast.type.value).toBe('warning');
    // P18-010：单次原子替换（不再先遗忘、先弹成功）
    expect(skillsStore.replaceSkillAtSlot).toHaveBeenCalledWith(0, 's2');
    expect(skillsStore.unequipSkill).not.toHaveBeenCalled();
    expect(skillsStore.equipSkill).not.toHaveBeenCalled();
  });

  // P18-010 修复：槽满替换必须先判定后变更，store 拒绝时不得先遗忘旧技能、不得弹成功
  it('P18-010：槽满替换被 store 拒绝时只弹失败提示，且不遗忘旧技能', async () => {
    const pinia = createStubPinia();
    const gameStore = useGameStore();
    const skillsStore = useSkillStore();
    gameStore.$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
      {
        id: 's2', name: '治疗术', icon: 'heal', description: '恢复生命',
        mpCost: 3, type: 'health_restore',
        effect: { type: 'health_restore', value: 5 }, unlockLevel: 1,
      },
    ]);
    skillsStore.$patch((state) => {
      state.skillBar = { slots: ['x1', 'x2', 'x3', 'x4'] };
    });
    vi.mocked(skillsStore.replaceSkillAtSlot).mockResolvedValue(false);

    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();
    await wrapper.find('.skill-slot').trigger('click');
    await wrapper.find('.action-btn.memorize').trigger('click');
    await flushPromises();

    const toast = useToast();
    // 只有失败提示，不再出现互相矛盾的"已记忆并替换"成功文案
    expect(toast.message.value).toContain('技能记忆失败');
    expect(toast.type.value).toBe('danger');
    // 旧技能没有被提前遗忘（原实现先 unequipSkill 落库，重开弹窗也无法回滚）
    expect(skillsStore.unequipSkill).not.toHaveBeenCalled();
    expect(skillsStore.equipSkill).not.toHaveBeenCalled();
    expect(wrapper.vm.barRenderKey).toBe(0);
  });

  it('BasePopup 关闭按钮触发 close 事件', async () => {
    const pinia = createStubPinia();
    const wrapper = mount(SkillsPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await wrapper.find('.popup-close-btn').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  // P15-984 修复：装备/卸下 await 化后的失败反馈与 barRenderKey 时序
  describe('P15-984 技能记忆 await 化与重渲染时序', () => {
    /** 预设单技能 s1（空技能栏），返回 store 引用 */
    function setupOneSkill() {
      const pinia = createStubPinia();
      const gameStore = useGameStore();
      const skillsStore = useSkillStore();
      gameStore.$patch((state) => {
        state.currentCharacterId = 'char1';
      });
      vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue([
        {
          id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
          mpCost: 5, type: 'magic_damage',
          effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
        },
      ]);
      return { pinia, skillsStore };
    }

    it('P15-984：equipSkill 返回 false 时给出失败 toast 且不递增 barRenderKey', async () => {
      // Arrange：store 层拒绝装备（如查重命中/等级不足）
      const { pinia, skillsStore } = setupOneSkill();
      vi.mocked(skillsStore.equipSkill).mockResolvedValue(false);

      const wrapper = mount(SkillsPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });
      await flushPromises();

      // Act：选中技能后点击"记忆"
      await wrapper.find('.skill-slot').trigger('click');
      await wrapper.find('.action-btn.memorize').trigger('click');
      await flushPromises();

      // Assert：失败不再静默，有中文 danger toast；barRenderKey 未递增
      const toast = useToast();
      expect(toast.message.value).toContain('技能记忆失败');
      expect(toast.type.value).toBe('danger');
      expect(wrapper.vm.barRenderKey).toBe(0);
    });

    it('P15-984：barRenderKey 仅在 equipSkill 成功 resolve 之后递增（时序）', async () => {
      // Arrange：受控挂起的 equipSkill，点击后先行断言，再手动 resolve true
      const { pinia, skillsStore } = setupOneSkill();
      let resolveEquip: ((v: boolean) => void) | null = null;
      vi.mocked(skillsStore.equipSkill).mockImplementation(
        () => new Promise<boolean>((resolve) => { resolveEquip = resolve; })
      );

      const wrapper = mount(SkillsPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });
      await flushPromises();

      // Act：点击"记忆"，此时 equipSkill 尚未结算
      await wrapper.find('.skill-slot').trigger('click');
      await wrapper.find('.action-btn.memorize').trigger('click');

      // Assert：await 之前 barRenderKey 不变（原实现在调用后立即 ++）
      expect(skillsStore.equipSkill).toHaveBeenCalledWith('s1', 0);
      expect(wrapper.vm.barRenderKey).toBe(0);

      // 结算成功后才递增重渲染 key
      resolveEquip?.(true);
      await flushPromises();
      expect(wrapper.vm.barRenderKey).toBe(1);
    });
  });

  // -------------------- P18-029：已占用槽的移动/交换入口 --------------------
  describe('P18-029：技能移动到已占用槽', () => {
    /** 构造技能模板（默认单技能 s1） */
    function setupTemplates(templates: Array<Record<string, unknown>>) {
      const pinia = createStubPinia();
      const gameStore = useGameStore();
      const skillsStore = useSkillStore();
      gameStore.$patch((state) => {
        state.currentCharacterId = 'char1';
      });
      vi.mocked(skillsStore.getSkillTemplatesByClass).mockResolvedValue(templates as never);
      return { pinia, skillsStore };
    }

    const TEMPLATE_S1 = {
      id: 's1', name: '火球术', icon: 'fire', description: '发射火球',
      mpCost: 5, type: 'magic_damage',
      effect: { type: 'magic_damage', value: 10 }, unlockLevel: 1,
    };
    const TEMPLATE_S9 = {
      id: 's9', name: '寒冰箭', icon: 'ice', description: '发射寒冰箭',
      mpCost: 6, type: 'magic_damage',
      effect: { type: 'magic_damage', value: 12 }, unlockLevel: 1,
    };

    it('选中未装备技能后点已占用槽 → 出现「替换槽位 N」，点击走原子替换并提示', async () => {
      const { pinia, skillsStore } = setupTemplates([TEMPLATE_S1]);
      skillsStore.$patch((state) => {
        state.skillBar = { slots: ['x1', 'x2', 'x3', 'x4'] };
      });
      vi.mocked(skillsStore.replaceSkillAtSlot).mockResolvedValue(true);
      const uiClickSpy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

      const wrapper = mount(SkillsPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });
      await flushPromises();
      await wrapper.find('.skill-slot').trigger('click');
      await wrapper.findAll('.bar-slot')[2].trigger('click');

      const moveBtn = wrapper.find('.action-btn.move');
      expect(moveBtn.exists()).toBe(true);
      expect(moveBtn.text()).toContain('替换槽位 3');

      await moveBtn.trigger('click');
      await flushPromises();

      expect(skillsStore.replaceSkillAtSlot).toHaveBeenCalledWith(2, 's1');
      expect(uiClickSpy).toHaveBeenCalledWith({ source: 'skill_move' });
      const toast = useToast();
      expect(toast.message.value).toContain('火球术');
      expect(toast.type.value).toBe('warning');
      expect(wrapper.vm.barRenderKey).toBe(1);
    });

    it('选中已装备技能后点另一已占用槽 → 「与槽位 N 交换」调 swapSkills 并提示成功', async () => {
      const { pinia, skillsStore } = setupTemplates([TEMPLATE_S1]);
      skillsStore.$patch((state) => {
        state.skillBar = { slots: ['s1', 'x2', 'x3', 'x4'] };
      });
      vi.mocked(skillsStore.swapSkills).mockResolvedValue(true);

      const wrapper = mount(SkillsPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });
      await flushPromises();
      await wrapper.find('.skill-slot.equipped').trigger('click');
      await wrapper.findAll('.bar-slot')[2].trigger('click');

      const moveBtn = wrapper.find('.action-btn.move');
      expect(moveBtn.exists()).toBe(true);
      expect(moveBtn.text()).toContain('与槽位 3 交换');

      await moveBtn.trigger('click');
      await flushPromises();

      expect(skillsStore.swapSkills).toHaveBeenCalledWith(0, 2);
      const toast = useToast();
      expect(toast.message.value).toContain('已交换');
      expect(toast.type.value).toBe('success');
    });

    it('swapSkills 被拒时给失败提示且不递增 barRenderKey', async () => {
      const { pinia, skillsStore } = setupTemplates([TEMPLATE_S1]);
      skillsStore.$patch((state) => {
        state.skillBar = { slots: ['s1', 'x2', 'x3', 'x4'] };
      });
      vi.mocked(skillsStore.swapSkills).mockResolvedValue(false);

      const wrapper = mount(SkillsPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });
      await flushPromises();
      await wrapper.find('.skill-slot.equipped').trigger('click');
      await wrapper.findAll('.bar-slot')[2].trigger('click');
      await wrapper.find('.action-btn.move').trigger('click');
      await flushPromises();

      const toast = useToast();
      expect(toast.message.value).toContain('技能槽调整失败');
      expect(toast.type.value).toBe('danger');
      expect(wrapper.vm.barRenderKey).toBe(0);
    });

    it('点已占用槽不再劫持详情面板；点空槽不出现移动按钮（由「记忆」承接）', async () => {
      const { pinia, skillsStore } = setupTemplates([TEMPLATE_S1, TEMPLATE_S9]);
      // s9 已学并装备在 0 号槽，s1 未装备
      skillsStore.$patch((state) => {
        state.skills = [{ ...TEMPLATE_S9, rank: 1 } as never];
        state.skillBar = { slots: ['s9', null, null, null] };
      });

      const wrapper = mount(SkillsPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });
      await flushPromises();

      // 选中未装备的 s1（网格按 unlockLevel 升序，同级保持原序 → 第 1 个）
      await wrapper.findAll('.skill-slot')[0].trigger('click');
      expect(wrapper.find('.detail-info h3').text()).toBe('火球术');

      // 点已占用的 0 号槽：详情仍为 s1，出现替换入口
      await wrapper.findAll('.bar-slot')[0].trigger('click');
      expect(wrapper.find('.detail-info h3').text()).toBe('火球术');
      expect(wrapper.find('.action-btn.move').text()).toContain('替换槽位 1');

      // 点空槽：不出现移动按钮，详情保持不变，仍可用「记忆」装备到该空槽
      await wrapper.findAll('.bar-slot')[1].trigger('click');
      expect(wrapper.find('.action-btn.move').exists()).toBe(false);
      expect(wrapper.find('.detail-info h3').text()).toBe('火球术');
      expect(wrapper.find('.action-btn.memorize').exists()).toBe(true);
    });
  });
});
