/**
 * @fileoverview QuestPanel 任务面板内容组件单元测试
 *
 * 覆盖 P19-031 修复（放弃任务的静默失败与在途互斥）：
 * 1. abandonQuest 返回 false（门禁拒绝 / 状态已变）时给出中文提示并重载列表，
 *    原实现只有 success 分支有 toast，拒绝分支完全静默
 * 2. 放弃在途期间的重复「确认」只发起一次请求（busy 互斥）
 * 3. 关闭确认框（取消）清空残留 questId，后续确认不会带旧任务再走一次流程
 *
 * 遵循 code_rule：
 *  - 不断言 CSS 样式值，仅断言文本、class 与 stub 调用。
 *  - 使用 mount + createStubPinia 隔离 Store 副作用；useToast / @iconify/vue mock 注入。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import QuestPanel from '@/components/popup/panels/QuestPanel.vue';
import ConfirmPopup from '@/components/common/ConfirmPopup.vue';
import { useQuestStore } from '@/modules/quest';
import { createStubPinia } from '../../../utils/setup';

const { toastShow } = vi.hoisted(() => ({ toastShow: vi.fn() }));

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ show: toastShow }),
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

/** 预设一个进行中的任务，并让 store 的取数方法从预设 Map 读取 */
function setupQuest(questId = 'q1') {
  const pinia = createStubPinia();
  const questStore = useQuestStore();
  const defMap = new Map([
    [questId, {
      id: questId, title: '击杀蜘蛛', description: '清除蜘蛛威胁',
      type: 'kill',
      objectives: [{ key: 'k', type: 'kill', target: 3, enemyId: 'spider' }],
      levelRequirement: 1, xpReward: 50, goldReward: 10, boardId: 'village',
    }],
  ]);
  const instMap = new Map([
    [questId, {
      questId, status: 'in_progress',
      progress: [{ objectiveKey: 'k', current: 0, target: 3 }],
      acceptedAt: 0,
    }],
  ]);
  questStore.$patch((state) => {
    state.questDefinitions = defMap as never;
    state.questInstances = instMap as never;
  });
  vi.mocked(questStore.getQuestDefinition).mockImplementation((id) => defMap.get(id) || null);
  vi.mocked(questStore.getQuestInstance).mockImplementation((id) => instMap.get(id) || null);
  return { pinia, questStore };
}

describe('QuestPanel 任务面板内容组件', () => {
  beforeEach(() => {
    toastShow.mockClear();
  });

  it('放弃成功：提示「已放弃任务」并重载任务列表', async () => {
    const { pinia, questStore } = setupQuest();
    vi.mocked(questStore.abandonQuest).mockResolvedValue(true as never);

    const wrapper = mount(QuestPanel, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await wrapper.find('.abandon-btn').trigger('click');
    await wrapper.findComponent(ConfirmPopup).vm.$emit('confirm');
    await flushPromises();

    expect(questStore.abandonQuest).toHaveBeenCalledWith('q1');
    expect(toastShow.mock.calls.some(c => c[0]?.message === '已放弃任务')).toBe(true);
  });

  it('P19-031：abandonQuest 返回 false 时给出中文失败提示（不再完全静默）', async () => {
    const { pinia, questStore } = setupQuest();
    vi.mocked(questStore.abandonQuest).mockResolvedValue(false as never);

    const wrapper = mount(QuestPanel, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await wrapper.find('.abandon-btn').trigger('click');
    await wrapper.findComponent(ConfirmPopup).vm.$emit('confirm');
    await flushPromises();

    expect(toastShow.mock.calls.some(c => String(c[0]?.message).includes('放弃失败'))).toBe(true);
    // 状态已变 → 需重载列表让界面与 store 对齐
    expect(questStore.init).toHaveBeenCalled();
  });

  it('P19-031：放弃在途期间的重复确认只发起一次请求', async () => {
    const { pinia, questStore } = setupQuest();
    let release: () => void = () => {};
    vi.mocked(questStore.abandonQuest).mockImplementation(
      () => new Promise<boolean>(res => { release = () => { res(true); }; })
    );

    const wrapper = mount(QuestPanel, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await wrapper.find('.abandon-btn').trigger('click');
    const confirm = wrapper.findComponent(ConfirmPopup);
    await confirm.vm.$emit('confirm');
    await confirm.vm.$emit('confirm');
    await flushPromises();

    expect(questStore.abandonQuest).toHaveBeenCalledTimes(1);

    release();
    await flushPromises();
    expect(questStore.abandonQuest).toHaveBeenCalledTimes(1);
  });

  it('P19-031：取消关闭确认框后清空残留 questId，后续确认不再带旧任务', async () => {
    const { pinia, questStore } = setupQuest();

    const wrapper = mount(QuestPanel, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await wrapper.find('.abandon-btn').trigger('click');
    await wrapper.findComponent(ConfirmPopup).vm.$emit('cancel');
    await flushPromises();

    // 取消本身不发起放弃
    expect(questStore.abandonQuest).not.toHaveBeenCalled();

    // 确认框已关闭但组件仍在：此时迟到的 confirm 不应带旧任务再走一次流程
    await wrapper.findComponent(ConfirmPopup).vm.$emit('confirm');
    await flushPromises();
    expect(questStore.abandonQuest).not.toHaveBeenCalled();
  });
});
