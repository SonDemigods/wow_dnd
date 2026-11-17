/**
 * @fileoverview PetHpBar 宠物血条组件单元测试（P20-021 新增）
 *
 * 覆盖：
 * 1. 基本渲染：名称 / 等级 / HP 文本 / 死亡灰化类
 * 2. P20-021 飘字：hp 下降飘红色 `-N`（.pet-floating.damage）、回升飘绿色 `+N`
 *    （.pet-floating.heal）、hp 不变不飘、飘字在定时器后消失
 *
 * 遵循 code_rule：不断言计算后的 CSS 样式值，只断言 class、文本与元素存在性。
 * 依赖 BaseIcon，需 mock @iconify/vue 避免真实网络加载。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import PetHpBar from '@/components/common/PetHpBar.vue';
import { createEmptyContainer } from '@/modules/combat/effects';
import type { PetInstance, WarlockPetType } from '@/modules/combat/pets';

vi.mock('@iconify/vue', () => ({
  Icon: defineComponent({
    name: 'MockIcon',
    props: ['icon', 'width', 'height', 'color'],
    setup(props) {
      return () => ({ tag: 'span', attrs: { class: 'mock-icon', 'data-icon': props.icon } });
    },
  }),
  loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
}));

function makePet(overrides: Partial<PetInstance> = {}): PetInstance {
  return {
    instanceId: 'pet_001',
    petId: 'imp' as WarlockPetType,
    name: '小鬼',
    level: 5,
    hp: 30,
    maxHp: 30,
    damage: 15,
    defense: 2,
    speed: 12,
    stats: { str: 3, dex: 8, con: 4, int: 12, wis: 8, cha: 6 },
    skills: [],
    aiBehavior: 'caster',
    durationRemaining: 0,
    skillCooldowns: {},
    effects: createEmptyContainer(),
    owner: 'warlock',
    ...overrides,
  } as PetInstance;
}

function mountBar(pet: PetInstance) {
  return mount(PetHpBar, {
    props: { pet },
    global: { plugins: [createPinia()] },
  });
}

describe('PetHpBar 宠物血条组件', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('基本渲染', () => {
    it('渲染名称、等级与 HP 文本', () => {
      const wrapper = mountBar(makePet());
      expect(wrapper.find('.pet-name').text()).toContain('小鬼');
      expect(wrapper.find('.pet-level').text()).toBe('Lv.5');
      expect(wrapper.find('.pet-hp-text').text()).toBe('30/30');
    });

    it('hp 归零时根节点加 pet-dead 类', () => {
      const wrapper = mountBar(makePet({ hp: 0 }));
      expect(wrapper.find('.pet-hp-bar').classes()).toContain('pet-dead');
    });
  });

  describe('P20-021：血量变化的飘字反馈', () => {
    it('初始不渲染飘字', () => {
      const wrapper = mountBar(makePet());
      expect(wrapper.find('.pet-floating').exists()).toBe(false);
    });

    it('hp 下降时飘出红色伤害数字 -12', async () => {
      const wrapper = mountBar(makePet());
      await wrapper.setProps({ pet: makePet({ hp: 18 }) });
      await nextTick();

      const floating = wrapper.find('.pet-floating');
      expect(floating.exists()).toBe(true);
      expect(floating.classes()).toContain('damage');
      expect(floating.text()).toBe('-12');
    });

    it('hp 回升时飘出绿色回复数字 +6', async () => {
      const wrapper = mountBar(makePet({ hp: 10 }));
      await wrapper.setProps({ pet: makePet({ hp: 16 }) });
      await nextTick();

      const floating = wrapper.find('.pet-floating');
      expect(floating.classes()).toContain('heal');
      expect(floating.text()).toBe('+6');
    });

    it('hp 不变时不飘字', async () => {
      const wrapper = mountBar(makePet());
      await wrapper.setProps({ pet: makePet() });
      await nextTick();
      expect(wrapper.find('.pet-floating').exists()).toBe(false);
    });

    it('飘字在动画时长后自动消失', async () => {
      const wrapper = mountBar(makePet());
      await wrapper.setProps({ pet: makePet({ hp: 25 }) });
      await nextTick();
      expect(wrapper.find('.pet-floating').exists()).toBe(true);

      vi.advanceTimersByTime(900);
      await nextTick();
      expect(wrapper.find('.pet-floating').exists()).toBe(false);
    });

    it('连续两次掉血时第二次仍显示新的伤害数字（飘字元素随 key 重建以重放动画）', async () => {
      const wrapper = mountBar(makePet());
      await wrapper.setProps({ pet: makePet({ hp: 20 }) });
      await nextTick();
      expect(wrapper.find('.pet-floating').text()).toBe('-10');

      await wrapper.setProps({ pet: makePet({ hp: 10 }) });
      await nextTick();
      const second = wrapper.find('.pet-floating');
      expect(second.exists()).toBe(true);
      expect(second.classes()).toContain('damage');
      expect(second.text()).toBe('-10');
    });
  });
});
