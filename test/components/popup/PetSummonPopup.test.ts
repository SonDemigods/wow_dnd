/**
 * @fileoverview 宠物召唤选择弹窗单元测试（P3-156 / P21-038）
 *
 * 覆盖 PetSummonPopup.vue 的：
 * 1. P21-038：阵亡后的重召冷却在窗内可见且选项预先标灰，点击不再发出召唤
 * 2. 无冷却时资源充足的选项可点并发出 summon
 * 3. 已有激活宠物时不可召唤（回归）
 * 4. 资源不足的选项标灰且价格徽章显示不足
 *
 * 遵循 code_rule：不断言计算后 CSS 样式值（红线），仅断言 class、文本与 emit 事件。
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PetSummonPopup from '@/components/popup/PetSummonPopup.vue';
import { getAllPetDefinitions } from '@/modules/combat/pets';
import { createStubPinia } from '../../utils/setup';

const pets = getAllPetDefinitions('warlock');
/** 足够召唤任意宠物的资源量 */
const RICH_RESOURCE = 999;

function makeWrapper(props: Record<string, unknown> = {}) {
  // 子组件 PetCodexPopup（D3）经 useRenderMode 读 gameSettings 决定 3D 预览档，
  // 挂载需激活 Pinia；jsdom 无 WebGL2 → 落回 2D，预览窗（懒加载的 ModelViewer）不渲染。
  return mount(PetSummonPopup, {
    props: {
      unlockedPets: pets,
      currentResource: RICH_RESOURCE,
      maxResource: 10,
      resourceName: '灵魂碎片',
      hasActivePet: false,
      activePetId: null,
      classId: 'warlock',
      ...props,
    },
    global: { plugins: [createStubPinia()] },
  });
}

describe('PetSummonPopup 宠物召唤弹窗（P21-038）', () => {
  it('无冷却时资源充足的选项可点并发出 summon', () => {
    const wrapper = makeWrapper();
    expect(wrapper.find('.resummon-cooldown').exists()).toBe(false);
    const first = wrapper.findAll('.pet-option')[0];
    expect(first.classes()).not.toContain('disabled');
    first.trigger('click');
    expect(wrapper.emitted('summon')).toEqual([[pets[0].id]]);
  });

  it('重召冷却内提示剩余回合且所有选项标灰', () => {
    const wrapper = makeWrapper({ resummonCooldown: 2 });
    const hint = wrapper.find('.resummon-cooldown');
    expect(hint.exists()).toBe(true);
    expect(hint.text()).toContain('2 回合后可重新召唤');
    for (const option of wrapper.findAll('.pet-option')) {
      expect(option.classes()).toContain('disabled');
    }
  });

  it('重召冷却内点击选项不发出 summon', () => {
    const wrapper = makeWrapper({ resummonCooldown: 3 });
    wrapper.findAll('.pet-option')[0].trigger('click');
    expect(wrapper.emitted('summon')).toBeUndefined();
  });

  it('冷却结束（0 回合）恢复可召唤且不再显示提示', () => {
    const wrapper = makeWrapper({ resummonCooldown: 0 });
    expect(wrapper.find('.resummon-cooldown').exists()).toBe(false);
    expect(wrapper.findAll('.pet-option')[0].classes()).not.toContain('disabled');
  });

  it('已有激活宠物时不可召唤（回归）', () => {
    const wrapper = makeWrapper({ hasActivePet: true, activePetId: pets[0].id });
    const first = wrapper.findAll('.pet-option')[0];
    expect(first.classes()).toContain('disabled');
    first.trigger('click');
    expect(wrapper.emitted('summon')).toBeUndefined();
    expect(wrapper.find('.dismiss-btn').exists()).toBe(true);
  });

  it('资源不足的选项标灰且价格徽章标记不足', () => {
    const cheapest = Math.min(...pets.map(p => p.cost));
    const wrapper = makeWrapper({ currentResource: Math.max(0, cheapest - 1) });
    const first = wrapper.findAll('.pet-option')[0];
    expect(first.classes()).toContain('disabled');
    expect(first.find('.cost-badge').classes()).toContain('insufficient');
  });
});
