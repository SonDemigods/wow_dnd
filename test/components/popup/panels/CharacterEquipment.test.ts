/**
 * @fileoverview CharacterEquipment 装备面板单元测试（P15-990 补充）
 *
 * 覆盖 P15-990 修复：
 * 1. 详情随当前装备跟随：selectedSlot 仅存槽位 key，他处换装后详情从最新 equipment 派生，
 *    不再停留在选中时的旧快照。
 * 2. 卸下防抖：unequipItem 增加 inFlight，await 窗口内连点只结算一次。
 *
 * 覆盖 P21-037 修复：套装进度区块（activeSetBonuses + describeSetProgress 首次接入展示层），
 * 含「同槽位别家套装装备名不得印到本套装部件行」的防泄漏断言。
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言文本与 stub 调用。
 *  - shallowMount + createStubPinia 隔离 Store 副作用与子组件。
 *  - mock @iconify/vue 避免真实网络加载。
 *  - 镜像目录：src/components/popup/panels/CharacterEquipment.vue -> 本文件。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { shallowMount, flushPromises } from '@vue/test-utils';
import CharacterEquipment from '@/components/popup/panels/CharacterEquipment.vue';
import { useEquipmentStore, type EquipmentItem } from '@/modules/equipment';
import type { ItemSet } from '@/modules/equipment/setTypes';
import { configCache } from '@/modules/config';
import { eventBus } from '@/modules/bus';
import { createStubPinia } from '../../../utils/setup';

vi.mock('@iconify/vue', () => ({
  Icon: defineComponent({
    name: 'MockIcon',
    props: ['icon', 'width', 'height', 'color'],
    setup(props) {
      return () => h('span', { class: 'mock-icon', 'data-icon': props.icon });
    },
  }),
  loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
}));

/** 构造 helm 槽可用的装备条目（测试桩，收窄到 EquipmentItem，不新增 any） */
function makeItem(id: string, name: string, extra: { setId?: string } = {}): EquipmentItem {
  return {
    id,
    name,
    icon: '',
    description: '',
    rarity: 'common',
    value: 0,
    capabilities: [],
    kind: 'equipment',
    subtype: 'helm',
    stackable: false,
    consumable: false,
    bonus: {},
    slots: ['helm'],
    occupies: ['helm'],
    setId: extra.setId,
  } as unknown as EquipmentItem;
}

// ==================== P21-037 套装进度展示 ====================

/** 两件护甲套（2 件档属性奖励），部件用 itemId 精确约束（与现网 39 套同构） */
const TEST_SET: ItemSet = {
  id: 'test_set',
  name: '测试套装',
  category: 'armor_set',
  parts: [
    { slot: 'helm', itemId: 'set_helm' },
    { slot: 'chest', itemId: 'set_chest' },
  ],
  bonusTiers: [
    { requiredPieces: 2, bonuses: [{ kind: 'stat', stat: 'str', value: 5, description: '力量 +5' }] },
  ],
};

describe('CharacterEquipment 装备面板', () => {
  beforeEach(() => {
    eventBus.clearAll();
    vi.clearAllMocks();
  });

  // clearAllMocks 不清实现，configCache 的 spyOn 必须逐用例还原，否则桩套装会串到下个用例
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 预设 helm 槽装备并返回 store 引用 */
  function setupWithHelm(item: EquipmentItem) {
    const pinia = createStubPinia();
    const equipmentStore = useEquipmentStore(pinia);
    equipmentStore.$patch((state) => {
      state.equipment.helm = { item, equippedAt: 0 };
    });
    return { pinia, equipmentStore };
  }

  it('P15-990：选中槽位后他处换装，详情跟随最新装备而非停留旧快照', async () => {
    // Arrange：helm 槽装备"铁盔"
    const { pinia, equipmentStore } = setupWithHelm(makeItem('iron_helm', '铁盔'));
    const wrapper = shallowMount(CharacterEquipment, { global: { plugins: [pinia] } });
    await flushPromises();

    // Act：选中 helm 槽位
    await wrapper.find('[data-equip-slot="helm"]').trigger('click');
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.detail-info h4').text()).toBe('铁盔');

    // 模拟 InventoryPopup 处换装：helm 槽改为"钢盔"
    equipmentStore.$patch((state) => {
      state.equipment.helm = { item: makeItem('steel_helm', '钢盔'), equippedAt: 1 };
    });
    await wrapper.vm.$nextTick();

    // Assert：详情按 key 从当前 equipment 派生，展示换装后的"钢盔"（旧快照实现会仍显示"铁盔"）
    expect(wrapper.find('.detail-info h4').text()).toBe('钢盔');
  });

  it('P15-990：连点"卸下"按钮时 unequipItem 只被调用一次', async () => {
    // Arrange：helm 槽装备后选中，出现"卸下"按钮
    const { pinia, equipmentStore } = setupWithHelm(makeItem('iron_helm', '铁盔'));
    const wrapper = shallowMount(CharacterEquipment, { global: { plugins: [pinia] } });
    await flushPromises();
    await wrapper.find('[data-equip-slot="helm"]').trigger('click');
    await wrapper.vm.$nextTick();

    const unequipBtn = wrapper.find('.action-btn.unequip');
    expect(unequipBtn.exists()).toBe(true);

    // Act：同步连点两次（不等 first await 复位），触发 inFlight 防抖
    const first = unequipBtn.trigger('click');
    const second = unequipBtn.trigger('click');
    await Promise.all([first, second]);
    await flushPromises();

    // Assert：卸下入口只走一次
    expect(equipmentStore.unequipItem).toHaveBeenCalledTimes(1);
    expect(equipmentStore.unequipItem).toHaveBeenCalledWith('helm');
  });

  // ==================== P21-037：套装进度区块 ====================
  //
  // activeSetBonuses 是 computed（走 configCache → getAllSetProgresses），无法用
  // $patch 覆盖，故对单例方法打桩；afterEach 还原，避免污染同文件其它用例。

  /** 预设若干槽位的装备（套装区块用例用），返回 pinia 与 store 引用 */
  function setupSlots(entries: Array<[key: 'helm' | 'chest', item: EquipmentItem]>) {
    const pinia = createStubPinia();
    const equipmentStore = useEquipmentStore(pinia);
    equipmentStore.$patch((state) => {
      for (const [slot, item] of entries) {
        state.equipment[slot] = { item, equippedAt: 0 } as never;
      }
    });
    return { pinia, equipmentStore };
  }

  it('P21-037：在穿装备均无 setId 时不渲染套装区块', async () => {
    vi.spyOn(configCache, 'getSetDefinitions').mockReturnValue([TEST_SET]);
    const { pinia } = setupSlots([['helm', makeItem('iron_helm', '铁盔')]]);
    const wrapper = shallowMount(CharacterEquipment, { global: { plugins: [pinia] } });
    await flushPromises();

    expect(wrapper.find('.set-card').exists()).toBe(false);
  });

  it('P21-037：穿满 2 件时展示件数、✓ 部件名与已激活档位', async () => {
    vi.spyOn(configCache, 'getSetDefinitions').mockReturnValue([TEST_SET]);
    const { pinia } = setupSlots([
      ['helm', makeItem('set_helm', '套装头盔', { setId: 'test_set' })],
      ['chest', makeItem('set_chest', '套装胸甲', { setId: 'test_set' })],
    ]);
    const wrapper = shallowMount(CharacterEquipment, { global: { plugins: [pinia] } });
    await flushPromises();

    const card = wrapper.find('.set-card');
    expect(card.exists()).toBe(true);
    const text = card.text();
    expect(text).toContain('测试套装（2/2 件）');
    expect(text).toContain('✓ 头部：套装头盔');
    expect(text).toContain('✓ 胸部：套装胸甲');
    expect(text).toContain('[已激活 2件] 力量 +5');
    expect(text).not.toContain('还需');
  });

  it('P21-037：只穿 1 件时下一档提示「还需 1 件」，未穿部件不带装备名', async () => {
    vi.spyOn(configCache, 'getSetDefinitions').mockReturnValue([TEST_SET]);
    const { pinia } = setupSlots([['helm', makeItem('set_helm', '套装头盔', { setId: 'test_set' })]]);
    const wrapper = shallowMount(CharacterEquipment, { global: { plugins: [pinia] } });
    await flushPromises();

    const text = wrapper.find('.set-card').text();
    expect(text).toContain('测试套装（1/2 件）');
    expect(text).toContain('✓ 头部：套装头盔');
    expect(text).toContain('○ 胸部');
    expect(text).toContain('[还需 1 件] 力量 +5');
  });

  // 原述点名的接入陷阱：槽位有装备就回传该装备 id，会让本套装的部件行印上
  // 「同槽位那件别家装备」的名字，玩家据此误判「就差这件」。
  it('P21-037：同槽位穿的不是本套装部件时，部件行不得出现那件装备名', async () => {
    vi.spyOn(configCache, 'getSetDefinitions').mockReturnValue([TEST_SET]);
    const { pinia } = setupSlots([
      ['helm', makeItem('other_helm', '别家头盔', { setId: 'test_set' })],
    ]);
    const wrapper = shallowMount(CharacterEquipment, { global: { plugins: [pinia] } });
    await flushPromises();

    const text = wrapper.find('.set-card').text();
    expect(text).toContain('测试套装（0/2 件）');
    expect(text).toContain('○ 头部');
    expect(text).not.toContain('头部：');
    expect(text).not.toContain('别家头盔');
  });
});
