/**
 * @fileoverview CharacterEquipment 装备面板单元测试（P15-990 补充）
 *
 * 覆盖 P15-990 修复：
 * 1. 详情随当前装备跟随：selectedSlot 仅存槽位 key，他处换装后详情从最新 equipment 派生，
 *    不再停留在选中时的旧快照。
 * 2. 卸下防抖：unequipItem 增加 inFlight，await 窗口内连点只结算一次。
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言文本与 stub 调用。
 *  - shallowMount + createStubPinia 隔离 Store 副作用与子组件。
 *  - mock @iconify/vue 避免真实网络加载。
 *  - 镜像目录：src/components/popup/panels/CharacterEquipment.vue -> 本文件。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { shallowMount, flushPromises } from '@vue/test-utils';
import CharacterEquipment from '@/components/popup/panels/CharacterEquipment.vue';
import { useEquipmentStore, type EquipmentItem } from '@/modules/equipment';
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
function makeItem(id: string, name: string): EquipmentItem {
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
  } as unknown as EquipmentItem;
}

describe('CharacterEquipment 装备面板', () => {
  beforeEach(() => {
    eventBus.clearAll();
    vi.clearAllMocks();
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
});
