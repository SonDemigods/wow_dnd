/**
 * @fileoverview InventoryPopup 背包弹窗组件单元测试
 *
 * 覆盖 InventoryPopup.vue 的：
 * 1. 渲染骨架：visible=true 时渲染标题"背包"与分类标签
 * 2. onMounted 触发 inventoryStore.initialize 与 equipmentStore.initialize
 * 3. $patch 预设 inventory 后断言物品槽渲染与堆叠数量显示
 * 4. 选中物品后点击"使用"按钮触发 inventoryStore.useItemByIndex
 * 5. 点击"丢弃"按钮弹出确认弹窗，确认后触发 inventoryStore.removeItemByIndex
 * 6. BasePopup 关闭按钮触发 close 事件
 * 7. P14-908：多组同 itemId 堆叠时，useItem 按选中堆叠的索引扣减，
 *    重载后 selectedEntry 按索引重新定位到实际操作的那一组（数量同步），
 *    被使用堆叠耗尽时清除选中详情
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本、emit 与 stub 调用。
 *  - 使用 mount + createStubPinia 真实渲染 BasePopup / ConfirmPopup 子组件。
 *  - mock @iconify/vue 避免真实网络加载。
 *  - eventBus 使用真实实现，通过 eventBus.on 注册 spy 监听断言。
 *  - 通过 store.$patch 预设 inventory 数组，并 mock getItemInfo 返回物品模板以驱动渲染。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import InventoryPopup from '@/components/popup/InventoryPopup.vue';
import { useInventoryStore } from '@/modules/inventory';
import { useGameStore } from '@/modules/game';
import { useEquipmentStore } from '@/modules/equipment';
import { eventBus, GameEvents } from '@/modules/bus';
import { useToast } from '@/composables/useToast';
import { createStubPinia } from '../../utils/setup';
import type { Item } from '@/modules/inventory';
import type { EquipmentItem, EquipResult } from '@/modules/equipment';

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

describe('InventoryPopup 背包弹窗组件', () => {
  beforeEach(() => {
    eventBus.clearAll();
  });

  it('visible=true 时渲染标题"背包"与分类标签栏', () => {
    const pinia = createStubPinia();
    const wrapper = mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    expect(wrapper.find('.popup-title').text()).toBe('背包');
    expect(wrapper.find('.category-tabs').exists()).toBe(true);
    // 默认分类包含"全部"按钮
    expect(wrapper.findAll('.tab-btn').length).toBeGreaterThan(0);
  });

  it('onMounted 调用 inventoryStore.initialize 与 equipmentStore.initialize', async () => {
    const pinia = createStubPinia();
    const inventoryStore = useInventoryStore();
    const equipmentStore = useEquipmentStore();
    // P3-116：currentCharacterId 收敛到 GameStore，需通过 GameStore.$patch 修改数据源
    useGameStore().$patch((state) => {
      state.currentCharacterId = 'char_001';
    });

    mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await flushPromises();

    expect(inventoryStore.initialize).toHaveBeenCalledWith('char_001');
    expect(equipmentStore.initialize).toHaveBeenCalledWith('char_001');
  });

  it('预设 inventory 后渲染对应数量的 .item-slot 并显示堆叠数量', () => {
    const pinia = createStubPinia();
    const inventoryStore = useInventoryStore();
    const itemMap = new Map<string, Item>([
      [
        'potion_01',
        {
          id: 'potion_01',
          name: '治疗药水',
          kind: 'consumable',
          capabilities: ['describable', 'usable', 'stackable', 'sellable'],
          subtype: 'potion',
          rarity: 'common',
          icon: 'potion',
          description: '恢复 50 点生命值',
          value: 10,
          stackable: true,
          consumable: true,
          effects: [{ type: 'health_restore', value: 50 }],
          useMode: 'instant',
        },
      ],
    ]);
    inventoryStore.$patch((state) => {
      state.inventory = [{ itemId: 'potion_01', count: 3 }];
    });
    vi.mocked(inventoryStore.getItemInfo).mockImplementation(
      (id: string) => itemMap.get(id) || null
    );

    const wrapper = mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });

    expect(wrapper.find('.item-slot').exists()).toBe(true);
    expect(wrapper.find('.item-count').text()).toBe('3');
  });

  it('选中消耗品后点击"使用"按钮触发 inventoryStore.useItemByIndex', async () => {
    const pinia = createStubPinia();
    const inventoryStore = useInventoryStore();
    const itemMap = new Map<string, Item>([
      [
        'potion_01',
        {
          id: 'potion_01',
          name: '治疗药水',
          kind: 'consumable',
          capabilities: ['describable', 'usable', 'stackable', 'sellable'],
          subtype: 'potion',
          rarity: 'common',
          icon: 'potion',
          description: '恢复 50 点生命值',
          value: 10,
          stackable: true,
          consumable: true,
          effects: [{ type: 'health_restore', value: 50 }],
          useMode: 'instant',
        },
      ],
    ]);
    inventoryStore.$patch((state) => {
      state.inventory = [{ itemId: 'potion_01', count: 2 }];
    });
    vi.mocked(inventoryStore.getItemInfo).mockImplementation(
      (id: string) => itemMap.get(id) || null
    );
    vi.mocked(inventoryStore.useItemByIndex).mockResolvedValue(true);

    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });

    // 选中物品
    await wrapper.find('.item-slot').trigger('click');
    expect(wrapper.find('.action-btn.use').exists()).toBe(true);

    // 点击使用
    await wrapper.find('.action-btn.use').trigger('click');

    expect(inventoryStore.useItemByIndex).toHaveBeenCalledWith(0);
    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'inventory_use_item' });
  });

  it('点击"丢弃"按钮弹出确认弹窗，确认后触发 inventoryStore.removeItemByIndex', async () => {
    const pinia = createStubPinia();
    const inventoryStore = useInventoryStore();
    const itemMap = new Map<string, Item>([
      [
        'potion_01',
        {
          id: 'potion_01',
          name: '治疗药水',
          kind: 'consumable',
          capabilities: ['describable', 'usable', 'stackable', 'sellable'],
          subtype: 'potion',
          rarity: 'common',
          icon: 'potion',
          description: '恢复 50 点生命值',
          value: 10,
          stackable: true,
          consumable: true,
          effects: [{ type: 'health_restore', value: 50 }],
          useMode: 'instant',
        },
      ],
    ]);
    inventoryStore.$patch((state) => {
      state.inventory = [{ itemId: 'potion_01', count: 1 }];
    });
    vi.mocked(inventoryStore.getItemInfo).mockImplementation(
      (id: string) => itemMap.get(id) || null
    );
    vi.mocked(inventoryStore.removeItemByIndex).mockReturnValue(1);

    const wrapper = mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });

    // 选中物品
    await wrapper.find('.item-slot').trigger('click');
    // 点击丢弃
    await wrapper.find('.action-btn.drop').trigger('click');

    // ConfirmPopup 渲染"确认"按钮
    const confirmBtn = wrapper.findAll('button').find((b) => b.text() === '确认');
    expect(confirmBtn).toBeTruthy();
    await confirmBtn!.trigger('click');

    expect(inventoryStore.removeItemByIndex).toHaveBeenCalledWith(0);
  });

  // P15-301 修复：quest 任务物品不得提供丢弃入口，避免任务链永久卡死
  it('选中任务物品时不渲染"丢弃"按钮并提示任务物品不可丢弃', async () => {
    const pinia = createStubPinia();
    const inventoryStore = useInventoryStore();
    const itemMap = new Map<string, Item>([
      [
        'quest_01',
        {
          id: 'quest_01',
          name: '狼王的牙齿',
          kind: 'quest',
          capabilities: ['describable'],
          rarity: 'common',
          icon: 'quest',
          description: '交给猎人营地的任务物品',
          value: 0,
          stackable: false,
          consumable: false,
          effects: [],
        },
      ],
    ]);
    inventoryStore.$patch((state) => {
      state.inventory = [{ itemId: 'quest_01', count: 1 }];
    });
    vi.mocked(inventoryStore.getItemInfo).mockImplementation(
      (id: string) => itemMap.get(id) || null
    );

    const wrapper = mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });

    // 选中任务物品
    await wrapper.find('.item-slot').trigger('click');

    expect(wrapper.find('.action-btn.drop').exists()).toBe(false);
    expect(wrapper.find('.quest-drop-tip').text()).toBe('任务物品不可丢弃');
    expect(inventoryStore.removeItemByIndex).not.toHaveBeenCalled();
  });

  it('BasePopup 关闭按钮触发 close 事件', async () => {
    const pinia = createStubPinia();
    const wrapper = mount(InventoryPopup, {
      props: { visible: true },
      global: { plugins: [pinia] },
    });
    await wrapper.find('.popup-close-btn').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  describe('P14-908 同 itemId 多组堆叠的使用定位', () => {
    /** 构造治疗药水消耗品模板 */
    function makePotion(): Item {
      return {
        id: 'potion_01',
        name: '治疗药水',
        kind: 'consumable',
        capabilities: ['describable', 'usable', 'stackable', 'sellable'],
        subtype: 'potion',
        rarity: 'common',
        icon: 'potion',
        description: '恢复 50 点生命值',
        value: 10,
        stackable: true,
        consumable: true,
        effects: [{ type: 'health_restore', value: 50 }],
        useMode: 'instant',
      };
    }

    /**
     * 预设：两组同 itemId 堆叠 + 当前角色 + initialize 重载（重建全部堆叠对象，
     * 模拟真实 initialize 从 DB 重新加载后数组对象全部重建的场景）
     */
    function setupTwoStacks(
      before: { countFirst: number; countSecond: number },
      after: { countFirst: number; countSecond?: number }
    ) {
      const pinia = createStubPinia();
      const inventoryStore = useInventoryStore();
      const potion = makePotion();
      inventoryStore.$patch((state) => {
        state.inventory = [
          { itemId: 'potion_01', count: before.countFirst },
          { itemId: 'potion_01', count: before.countSecond },
        ];
      });
      vi.mocked(inventoryStore.getItemInfo).mockImplementation(
        (id: string) => (id === 'potion_01' ? potion : null)
      );
      // P3-116：currentCharacterId 收敛到 GameStore，loadInventory 需要它才会走 initialize
      useGameStore().$patch((state) => {
        state.currentCharacterId = 'char_001';
      });
      // 模拟重载：首次为 onMounted 初始加载（保持预设数据），
      // 之后为 useItem 内的 loadInventory：返回使用后的最新数量且对象全部重建
      let initializeCalls = 0;
      vi.mocked(inventoryStore.initialize).mockImplementation(async () => {
        initializeCalls += 1;
        if (initializeCalls === 1) return;
        inventoryStore.$patch((state) => {
          const stacks: { itemId: string; count: number }[] = [
            { itemId: 'potion_01', count: after.countFirst },
          ];
          if (after.countSecond !== undefined) {
            stacks.push({ itemId: 'potion_01', count: after.countSecond });
          }
          state.inventory = stacks;
        });
      });
      vi.mocked(inventoryStore.useItemByIndex).mockResolvedValue(true);
      return { pinia, inventoryStore };
    }

    it('使用第二组堆叠后，selectedEntry 重新定位到被操作的那一组（数量与实际扣减一致）', async () => {
      const { pinia, inventoryStore } = setupTwoStacks(
        { countFirst: 5, countSecond: 2 },
        { countFirst: 5, countSecond: 1 }
      );

      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      // 选中第二组堆叠（count 2，第一组为 5；排除补齐用的空槽）
      const slots = wrapper.findAll('.item-slot:not(.empty)');
      expect(slots).toHaveLength(2);
      await slots[1].trigger('click');
      expect(wrapper.find('.action-btn.use').exists()).toBe(true);

      await wrapper.find('.action-btn.use').trigger('click');
      await flushPromises();
      await nextTick();

      // 按选中堆叠的索引（1）扣减，而不是第一组
      expect(inventoryStore.useItemByIndex).toHaveBeenCalledWith(1);
      // 重载后详情数量跟随被操作堆叠的实际扣减结果（1），而非第一组的 5
      expect(wrapper.find('.detail-info').text()).toContain('数量: 1');
      // 选中高亮同步在第二格，第一格未被误选
      const updatedSlots = wrapper.findAll('.item-slot:not(.empty)');
      expect(updatedSlots[1].classes()).toContain('selected');
      expect(updatedSlots[0].classes()).not.toContain('selected');
    });

    it('选中堆叠仅剩最后一个，使用后该组耗尽则清除选中详情', async () => {
      const { pinia, inventoryStore } = setupTwoStacks(
        { countFirst: 5, countSecond: 1 },
        // 使用后第二组整体移除，仅剩第一组
        { countFirst: 5 }
      );

      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      await wrapper.findAll('.item-slot')[1].trigger('click');
      await wrapper.find('.action-btn.use').trigger('click');
      await flushPromises();
      await nextTick();

      // 扣减的是第二组（索引 1）；其耗尽后 selectedEntry 被清除，详情回退空态
      expect(inventoryStore.useItemByIndex).toHaveBeenCalledWith(1);
      expect(wrapper.find('.item-detail').text()).toContain('点击物品查看详情');
    });
  });

  // P15-980 / P15-981 修复：确认丢弃与使用物品的连点并发防护
  describe('P15-980/981 连点并发防护', () => {
    /** 预设单堆叠治疗药水并 mock 物品模板查询 */
    function setupPotion(inventoryStore: ReturnType<typeof useInventoryStore>) {
      const potion: Item = {
        id: 'potion_01',
        name: '治疗药水',
        kind: 'consumable',
        capabilities: ['describable', 'usable', 'stackable', 'sellable'],
        subtype: 'potion',
        rarity: 'common',
        icon: 'potion',
        description: '恢复 50 点生命值',
        value: 10,
        stackable: true,
        consumable: true,
        effects: [{ type: 'health_restore', value: 50 }],
        useMode: 'instant',
      };
      inventoryStore.$patch((state) => {
        state.inventory = [{ itemId: 'potion_01', count: 3 }];
      });
      vi.mocked(inventoryStore.getItemInfo).mockImplementation(
        (id: string) => (id === 'potion_01' ? potion : null)
      );
    }

    it('P15-980：连点确认丢弃按钮只删除一堆物品', async () => {
      const pinia = createStubPinia();
      const inventoryStore = useInventoryStore();
      setupPotion(inventoryStore);
      vi.mocked(inventoryStore.removeItemByIndex).mockResolvedValue(1);

      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      // 选中物品并打开丢弃确认弹窗
      await wrapper.find('.item-slot').trigger('click');
      await wrapper.find('.action-btn.drop').trigger('click');
      const confirmBtn = wrapper.findAll('button').find((b) => b.text() === '确认');
      expect(confirmBtn).toBeTruthy();

      // 连点两次确认（第二次发生在首次结算完成之前）
      await confirmBtn!.trigger('click');
      await confirmBtn!.trigger('click');
      await flushPromises();

      // 只执行一次移除；第二次点击被 in-flight 守卫忽略
      expect(inventoryStore.removeItemByIndex).toHaveBeenCalledTimes(1);
      expect(inventoryStore.removeItemByIndex).toHaveBeenCalledWith(0);
    });

    it('P15-981：使用物品失败时展示警告 toast 而非静默返回', async () => {
      const pinia = createStubPinia();
      const inventoryStore = useInventoryStore();
      setupPotion(inventoryStore);
      // store 层互斥保护拒绝重入（或任何其他失败）时返回 false
      vi.mocked(inventoryStore.useItemByIndex).mockResolvedValue(false);
      const toast = useToast();
      toast.close();

      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      await wrapper.find('.item-slot').trigger('click');
      await wrapper.find('.action-btn.use').trigger('click');
      await flushPromises();

      expect(inventoryStore.useItemByIndex).toHaveBeenCalledWith(0);
      expect(toast.message.value).toContain('物品使用失败');
      expect(toast.type.value).toBe('warning');
      toast.close();
    });
  });

  // P15-983 修复：单可用槽位直装路径的连点防抖
  describe('P15-983 单槽直装连点防抖', () => {
    it('P15-983：连点两次"装备"按钮只触发一次 equipItem（只扣一件）', async () => {
      // Arrange：胸甲模板（仅 chest 单槽）+ 背包内 2 件同 ID 装备
      const pinia = createStubPinia();
      const inventoryStore = useInventoryStore();
      const equipmentStore = useEquipmentStore();
      const chestItem: EquipmentItem = {
        id: 'chest_01',
        name: '铁甲胸铠',
        kind: 'equipment',
        subtype: 'chest',
        capabilities: ['describable', 'equippable'],
        rarity: 'common',
        icon: 'armor',
        description: '测试用胸甲',
        value: 20,
        stackable: false,
        consumable: false,
        bonus: {},
        slots: ['chest'],
        occupies: ['chest'],
      };
      inventoryStore.$patch((state) => {
        state.inventory = [{ itemId: 'chest_01', count: 2 }];
      });
      vi.mocked(inventoryStore.getItemInfo).mockImplementation(
        (id: string) => (id === 'chest_01' ? chestItem : null)
      );
      vi.mocked(equipmentStore.getEquipmentTemplate).mockReturnValue(chestItem);
      vi.mocked(equipmentStore.isSlotLocked).mockReturnValue(false);
      // 受控挂起的 equipItem：首次调用未结算前发生第二次点击，用于验证防抖计数
      // P21-036：equipItem 已改返 EquipResult，夹具按新契约回传（true → {success:true}）
      let resolveEquip: ((v: EquipResult) => void) | null = null;
      vi.mocked(equipmentStore.equipItem).mockImplementation(
        () => new Promise<EquipResult>((resolve) => { resolveEquip = resolve; })
      );

      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      // Act：选中物品后，在首次装备未结算前连点两次"装备"
      await wrapper.find('.item-slot').trigger('click');
      const equipBtn = wrapper.find('.action-btn.equip');
      expect(equipBtn.text()).toBe('装备');
      await equipBtn.trigger('click');
      await equipBtn.trigger('click');

      // Assert：第二次点击被 in-flight 守卫忽略，equipItem 仅执行一次（只扣一件）
      expect(equipmentStore.equipItem).toHaveBeenCalledTimes(1);
      // C3：装备按槽位取件，第三个参数带背包下标与实例身份（instanceId 为随机 UUID）
      const firstCall = vi.mocked(equipmentStore.equipItem).mock.calls[0];
      expect(firstCall[0]).toBe('chest');
      expect(firstCall[1]).toBe(chestItem);
      expect(firstCall[2]).toMatchObject({ index: 0 });
      expect(firstCall[2]?.instance?.instanceId).toBeTruthy();

      // 结算首次装备，复位标志后再次点击应可正常发起（守卫不误伤后续操作）
      resolveEquip?.({ success: true });
      await flushPromises();
      await wrapper.find('.item-slot').trigger('click');
      await wrapper.find('.action-btn.equip').trigger('click');
      resolveEquip?.({ success: false, reason: '「铁甲胸铠」需要等级 10，当前等级 5' });
      await flushPromises();
      expect(equipmentStore.equipItem).toHaveBeenCalledTimes(2);
    });
  });

  // BUG-006：副手槽被锁时的提示必须按"实际被锁槽位"给话，不能一律说副手
  describe('副手槽锁定的提示文案', () => {
    it('仅副手槽的盾牌被双手武器占用时，提示点名副手槽与装备名且不发起装备', async () => {
      const pinia = createStubPinia();
      const inventoryStore = useInventoryStore();
      const equipmentStore = useEquipmentStore();
      const shield: EquipmentItem = {
        id: 'shield_01',
        name: '橡木盾',
        kind: 'equipment',
        subtype: 'shield',
        capabilities: ['describable', 'equippable'],
        rarity: 'common',
        icon: 'shield',
        description: '测试用盾牌',
        value: 10,
        stackable: false,
        consumable: false,
        bonus: {},
        slots: ['weapon2'],
        occupies: ['weapon2'],
      };
      inventoryStore.$patch((state) => {
        state.inventory = [{ itemId: 'shield_01', count: 1 }];
      });
      vi.mocked(inventoryStore.getItemInfo).mockImplementation(
        (id: string) => (id === 'shield_01' ? shield : null)
      );
      vi.mocked(equipmentStore.getEquipmentTemplate).mockReturnValue(shield);
      vi.mocked(equipmentStore.isSlotLocked).mockReturnValue(true);

      const toast = useToast();
      toast.close();
      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      await wrapper.find('.item-slot').trigger('click');
      await wrapper.find('.action-btn.equip').trigger('click');
      await flushPromises();

      expect(equipmentStore.equipItem).not.toHaveBeenCalled();
      expect(toast.type.value).toBe('warning');
      expect(toast.message.value).toContain('副手槽被双手武器占用');
      expect(toast.message.value).toContain('橡木盾');
      toast.close();
    });
  });

  // P21-036：穿戴门禁失败原因由 Store 回传，UI 直显不再猜
  describe('P21-036 装备失败原因直显', () => {
    it('穿戴被拒时 toast 直显 Store 回传的中文原因', async () => {
      const pinia = createStubPinia();
      const inventoryStore = useInventoryStore();
      const equipmentStore = useEquipmentStore();
      const chestItem: EquipmentItem = {
        id: 'mithril_sword',
        name: '秘银之剑',
        kind: 'equipment',
        subtype: 'chest',
        capabilities: ['describable', 'equippable'],
        rarity: 'rare',
        icon: 'sword',
        description: '测试用高等级装备',
        value: 200,
        stackable: false,
        consumable: false,
        bonus: {},
        slots: ['chest'],
        occupies: ['chest'],
      };
      inventoryStore.$patch((state) => {
        state.inventory = [{ itemId: 'mithril_sword', count: 1 }];
      });
      vi.mocked(inventoryStore.getItemInfo).mockImplementation(
        (id: string) => (id === 'mithril_sword' ? chestItem : null)
      );
      vi.mocked(equipmentStore.getEquipmentTemplate).mockReturnValue(chestItem);
      vi.mocked(equipmentStore.isSlotLocked).mockReturnValue(false);
      vi.mocked(equipmentStore.equipItem).mockResolvedValue({
        success: false,
        reason: '「秘银之剑」需要等级 10，当前等级 5',
      });
      const toast = useToast();
      toast.close();

      const wrapper = mount(InventoryPopup, {
        props: { visible: true },
        global: { plugins: [pinia] },
      });

      await wrapper.find('.item-slot').trigger('click');
      await wrapper.find('.action-btn.equip').trigger('click');
      await flushPromises();

      // 直显具体原因，且不再出现旧的猜测式文案
      expect(toast.message.value).toContain('需要等级 10，当前等级 5');
      expect(toast.type.value).toBe('warning');
      toast.close();
    });
  });
});
