/**
 * @fileoverview CombatPopup 战斗弹窗组件单元测试
 *
 * 覆盖 CombatPopup.vue 的：
 * 1. 渲染骨架：.combat-overlay 与 .combat-title（遭遇战斗！）
 * 2. $patch combatStore.state='fighting', turnCount=1 后渲染 .combat-turn "第 1 回合"
 * 3. 点击 .attack-btn 触发 combatStore.playerAction({type:"attack"})
 * 4. 点击 .skip-btn 触发 combatStore.skipTurn
 * 5. 点击 .speed-toggle 触发 combatStore.toggleCombatSpeed
 * 6. combatResult="victory" 时点击 .result-close-btn 触发 close 事件并携带结果
 * 7. P14-902：物品恢复飘字改用 playerAction 返回值的 heal + healType
 *    （'mana' → MP+n / heal-mp，否则 +n / heal-hp，无 heal → 无恢复飘字）
 * 8. P18-009：「解散当前宠物」被 store 拒绝时透出 message 并关闭召唤窗（成功时静默关窗）
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本、emit 与 stub 调用。
 *  - 使用 mount + createStubPinia 真实渲染。
 *  - mock @iconify/vue 与 @/modules/animation 避免真实网络/DOM 动画。
 *  - mock @/composables/useSkillDisplay 避免依赖扩散。
 *  - eventBus 使用真实实现，通过 eventBus.on 注册 spy 监听断言。
 *  - 通过 store.$patch 预设 state / character 测试渲染与交互分支。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import CombatPopup from '@/components/popup/CombatPopup.vue';
import PetSummonPopup from '@/components/popup/PetSummonPopup.vue';
import { useToast } from '@/composables/useToast';
import { useCombatStore } from '@/modules/combat/store';
import { useCharacterStore } from '@/modules/character';
import { useEquipmentStore } from '@/modules/equipment';
import { useInventoryStore } from '@/modules/inventory';
import { useSkillStore } from '@/modules/skill';
import { useGameStore } from '@/modules/game';
import { eventBus, GameEvents } from '@/modules/bus';
import { createStubPinia } from '../../utils/setup';
import type { Character } from '@/modules/character/types';
import type { EquipmentItem, EquippedItem } from '@/modules/item/types';
import type { Item } from '@/modules/inventory';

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

// mock 动画模块：anime.js 依赖真实 DOM API，在 jsdom 中可能报错，全部空操作
vi.mock('@/modules/animation', () => ({
  animateShake: vi.fn(),
  animateCritShake: vi.fn(),
  animateDodgeBlink: vi.fn(),
  animateFloating: vi.fn(),
  animateScreenFlash: vi.fn(),
  animateVsFlash: vi.fn(),
  animateBossIntro: vi.fn(),
  animatePhaseTransition: vi.fn(),
  animateResultPopup: vi.fn(),
  animateMagicPulse: vi.fn(),
  animateHealGlow: vi.fn(),
  animateManaGlow: vi.fn(),
  animateCritBorderFlash: vi.fn(),
  createParticleBurst: vi.fn(),
}));

// mock 技能展示 composable，避免依赖扩散
vi.mock('@/composables/useSkillDisplay', () => ({
  useSkillDisplay: () => ({
    getSkillEffectBrief: () => '伤害',
    getTargetTypeName: () => '单体',
  }),
}));

describe('CombatPopup 战斗弹窗组件', () => {
  beforeEach(() => {
    eventBus.clearAll();
  });

  afterEach(() => {
    // 还原 vi.spyOn（如 P15-986 的 eventBus.on 间谍），避免污染其他用例
    vi.restoreAllMocks();
  });

  /** 构造完整 Character 对象，用于 $patch characterStore.character */
  function buildCharacter(classId: string = 'warrior'): Character {
    return {
      name: '测试勇者',
      factionId: 'alliance',
      raceId: 'human',
      classId,
      level: 5,
      exp: 50,
      expToNextLevel: 100,
      hp: 80,
      maxHp: 100,
      mana: 30,
      maxMana: 50,
      stats: { str: 15, dex: 12, con: 14, int: 8, wis: 10, cha: 10 },
      gold: 500,
    };
  }

  /** 预设 character + combatStore 为玩家可行动状态 */
  function setupFightState(classId: string = 'warrior') {
    const characterStore = useCharacterStore();
    const combatStore = useCombatStore();
    characterStore.$patch((state) => {
      state.character = buildCharacter(classId);
    });
    combatStore.$patch((state) => {
      state.state = 'fighting';
      state.turn = 'player';
      state.turnCount = 1;
      state.combatResult = null;
    });
    return { characterStore, combatStore };
  }

  it('渲染 .combat-overlay 与 .combat-title（遭遇战斗！）', () => {
    const pinia = createStubPinia();
    const characterStore = useCharacterStore();
    characterStore.$patch((state) => {
      state.character = buildCharacter();
    });
    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });
    expect(wrapper.find('.combat-overlay').exists()).toBe(true);
    expect(wrapper.find('.combat-title').text()).toBe('遭遇战斗！');
  });

  it('$patch combatStore 后渲染 .combat-turn "第 1 回合"', () => {
    const pinia = createStubPinia();
    setupFightState();
    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });
    expect(wrapper.find('.combat-turn').text()).toContain('第 1 回合');
  });

  it('点击 .attack-btn 触发 combatStore.playerAction({type:"attack"})', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    // stub 默认返回 undefined，mock 为成功结果避免 result.success 抛 TypeError
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'attack',
      message: '攻击命中',
    });

    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    await wrapper.find('.attack-btn').trigger('click');
    await flushPromises();

    expect(combatStore.playerAction).toHaveBeenCalledWith({ type: 'attack' });
    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'combat_attack' });
  });

  it('点击 .defend-btn 触发 combatStore.playerAction({type:"defend"})（P17-024）', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'defend',
      message: '进入防御姿态！',
    });

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    await wrapper.find('.defend-btn').trigger('click');
    await flushPromises();

    expect(combatStore.playerAction).toHaveBeenCalledWith({ type: 'defend' });
  });

  // P20-002：德鲁伊形态切换入口的职业门禁（口径同「宠物仅猎人/术士」）
  it('P20-002：非德鲁伊职业不渲染形态切换按钮行', () => {
    const pinia = createStubPinia();
    setupFightState('warrior');
    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });
    expect(wrapper.find('.form-actions').exists()).toBe(false);
    expect(wrapper.find('.form-btn').exists()).toBe(false);
  });

  // P20-002：德鲁伊渲染 3 个可切换形态（当前 humanoid 之外的熊/猎豹/枭兽）
  it('P20-002：德鲁伊渲染形态切换按钮且点击走 playerAction("form") 分发链', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState('druid');
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'form',
      message: '切换为熊形态！',
    });

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    const formBtns = wrapper.findAll('.form-btn');
    expect(formBtns).toHaveLength(3);
    expect(formBtns[0].text()).toContain('熊形态');

    await formBtns[0].trigger('click');
    await flushPromises();

    // 不在组件内直调形态 Store，必须走 combatStore.playerAction 分发链
    expect(combatStore.playerAction).toHaveBeenCalledWith({ type: 'form', formType: 'bear' });
  });

  it('点击 .skip-btn 触发 combatStore.skipTurn', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();

    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    await wrapper.find('.skip-btn').trigger('click');

    expect(combatStore.skipTurn).toHaveBeenCalled();
    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'combat_skip' });
  });

  it('点击 .speed-toggle 触发 combatStore.toggleCombatSpeed', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();

    const uiClickSpy = vi.fn();
    eventBus.on(GameEvents.UI_CLICK, uiClickSpy);

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    await wrapper.find('.speed-toggle').trigger('click');

    expect(combatStore.toggleCombatSpeed).toHaveBeenCalled();
    expect(uiClickSpy).toHaveBeenCalledWith({ source: 'combat_speed_toggle' });
  });

  it('combatResult="victory" 时点击 .result-close-btn 触发 close 事件并携带结果', async () => {
    const pinia = createStubPinia();
    const characterStore = useCharacterStore();
    const combatStore = useCombatStore();
    characterStore.$patch((state) => {
      state.character = buildCharacter();
    });
    // mount 前 $patch，避免 watch 触发 scheduleAutoClose 设置定时器
    combatStore.$patch((state) => {
      state.state = 'ended';
      state.combatResult = 'victory';
    });

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    expect(wrapper.find('.result-overlay').exists()).toBe(true);
    await wrapper.find('.result-close-btn').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(wrapper.emitted('close')![0]).toEqual(['victory']);
  });

  // ==================== C3：复合物品（已装备魔法武器主动技能）====================

  /** 构造法杖 EquipmentItem（equippable + usable 复合物品，双手武器） */
  function buildStaff(): EquipmentItem {
    return {
      id: 'oak_staff',
      name: '橡木法杖',
      icon: 'game-icons:crystal-wand',
      description: '由月辉林地千年橡木削成的法杖',
      rarity: 'common',
      value: 10,
      kind: 'equipment',
      subtype: 'staff',
      grip: 'two_handed',
      stackable: false,
      consumable: false,
      bonus: { int: 10 },
      slots: ['weapon1'],
      occupies: ['weapon1', 'weapon2'],
      capabilities: ['describable', 'equippable', 'usable', 'sellable', 'enchantable'],
      effects: [{ type: 'magic_damage', value: 15 }],
      levelRequirement: 1,
      template: 'oak_staff',
    };
  }

  /** 构造普通剑 EquipmentItem（仅 equippable，无 usable） */
  function buildSword(): EquipmentItem {
    return {
      id: 'iron_sword',
      name: '铁剑',
      icon: 'game-icons:broadsword',
      description: '标准长剑',
      rarity: 'common',
      value: 10,
      kind: 'equipment',
      subtype: 'sword',
      grip: 'one_handed',
      stackable: false,
      consumable: false,
      bonus: { str: 8 },
      slots: ['weapon1', 'weapon2'],
      occupies: [],
      capabilities: ['describable', 'equippable', 'sellable', 'enchantable'],
      levelRequirement: 1,
      template: 'iron_sword',
    };
  }

  it('C3 装备法杖后物品菜单展示"装备技能"分区', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    const equipmentStore = useEquipmentStore();

    // 法杖装备到主手槽位
    const staff = buildStaff();
    const equipped: EquippedItem = { item: staff, equippedAt: Date.now() };
    equipmentStore.$patch((state) => {
      state.equipment.weapon1 = equipped;
    });
    // mock playerAction 返回成功结果避免 result.success 报错
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'item',
      message: '施放主动技能',
    });

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    // 物品按钮应可用（hasConsumables 因装备技能而 true）
    const itemBtn = wrapper.find('.item-btn');
    expect(itemBtn.attributes('disabled')).toBeUndefined();

    // 点击打开物品菜单
    await itemBtn.trigger('click');
    await flushPromises();

    // 装备技能分区应出现
    expect(wrapper.find('.item-section-label').text()).toBe('装备技能');
    // 法杖条目应展示名称与"已装备"标记
    const equippedOption = wrapper.find('.item-option-equipped');
    expect(equippedOption.exists()).toBe(true);
    expect(equippedOption.find('.item-name').text()).toBe('橡木法杖');
    expect(equippedOption.find('.item-count-equipped').text()).toBe('已装备');
  });

  it('C3 装备普通武器（无 usable 能力）时物品菜单不展示"装备技能"分区', async () => {
    const pinia = createStubPinia();
    setupFightState();
    const equipmentStore = useEquipmentStore();

    // 普通铁剑装备到主手（无 usable 能力）
    const sword = buildSword();
    const equipped: EquippedItem = { item: sword, equippedAt: Date.now() };
    equipmentStore.$patch((state) => {
      state.equipment.weapon1 = equipped;
    });

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    // 物品按钮应禁用（无消耗品也无装备技能）
    const itemBtn = wrapper.find('.item-btn');
    expect(itemBtn.attributes('disabled')).toBeDefined();
  });

  it('C3 点击装备技能条目触发 playerAction({type:"item", itemId})', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    const equipmentStore = useEquipmentStore();

    const staff = buildStaff();
    const equipped: EquippedItem = { item: staff, equippedAt: Date.now() };
    equipmentStore.$patch((state) => {
      state.equipment.weapon1 = equipped;
    });
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'item',
      damage: 15,
      message: '造成 15 点伤害',
    });

    const wrapper = mount(CombatPopup, {
      global: { plugins: [pinia] },
    });

    // 打开物品菜单
    await wrapper.find('.item-btn').trigger('click');
    await flushPromises();

    // 点击法杖条目
    await wrapper.find('.item-option-equipped').trigger('click');
    await flushPromises();

    // 应以法杖 ID 调用 playerAction；P10-029 后按索引使用，装备来源固定传 index=-1
    expect(combatStore.playerAction).toHaveBeenCalledWith({ type: 'item', itemId: 'oak_staff', index: -1 });
  });

  // ==================== P14-902：物品恢复飘字取返回值 heal/healType ====================

  /** 预设背包含一组治疗药水消耗品（驱动物品菜单与 useItem 流程） */
  function setupConsumablePotion() {
    const inventoryStore = useInventoryStore();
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
      state.inventory = [{ itemId: 'potion_01', count: 2 }];
    });
    vi.mocked(inventoryStore.getItemInfo).mockImplementation(
      (id: string) => (id === 'potion_01' ? potion : null)
    );
    return inventoryStore;
  }

  it('P14-902 物品返回 heal=50（healType=health）时出现 +50 生命恢复飘字', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    setupConsumablePotion();
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'item',
      heal: 50,
      healType: 'health',
      message: '恢复 50 点生命值',
    });

    const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });

    // 打开物品菜单并点击消耗品条目
    await wrapper.find('.item-btn').trigger('click');
    await flushPromises();
    await wrapper.find('.item-option').trigger('click');
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(combatStore.playerAction).toHaveBeenCalledWith({ type: 'item', itemId: 'potion_01', index: 0 });
    const floating = wrapper.find('.player-side .floating-damage');
    expect(floating.text()).toBe('+50');
    expect(floating.classes()).toContain('heal-hp');
    expect(floating.classes()).not.toContain('heal-mp');
  });

  it('P14-902 物品返回 healType=mana 时出现 MP+ 前缀的法力恢复飘字', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    setupConsumablePotion();
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'item',
      heal: 30,
      healType: 'mana',
      message: '恢复 30 点法力值',
    });

    const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });

    await wrapper.find('.item-btn').trigger('click');
    await flushPromises();
    await wrapper.find('.item-option').trigger('click');
    await flushPromises();
    await wrapper.vm.$nextTick();

    const floating = wrapper.find('.player-side .floating-damage');
    expect(floating.text()).toBe('MP+30');
    expect(floating.classes()).toContain('heal-mp');
    expect(floating.classes()).not.toContain('heal-hp');
  });

  it('P14-902 物品返回无 heal 时不出现恢复飘字', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    setupConsumablePotion();
    vi.mocked(combatStore.playerAction).mockResolvedValue({
      success: true,
      type: 'item',
      message: '使用了物品但无恢复量',
    });

    const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });

    await wrapper.find('.item-btn').trigger('click');
    await flushPromises();
    await wrapper.find('.item-option').trigger('click');
    await flushPromises();
    await wrapper.vm.$nextTick();

    // 防御性回归：playerAction 已被调用（流程走完），但飘字文本保持为空
    expect(combatStore.playerAction).toHaveBeenCalled();
    expect(wrapper.find('.player-side .floating-damage').text()).toBe('');
  });

  // P15-986 修复：eventBus.on 注册必须先于 await skillsStore.initialize，
  // 否则初始化窗口期（首战读 IndexedDB）内 emit 的事件全部丢失
  it('P15-986：事件监听在 initialize 完成前已注册并对 emit 生效', async () => {
    // Arrange：currentCharacterId 有值；initialize 返回受控挂起 Promise，
    // 并在其开始执行的瞬间记录 COMBAT_CRITICAL_HIT 已注册的监听数量
    const pinia = createStubPinia();
    setupFightState();
    useGameStore().$patch((state) => {
      state.currentCharacterId = 'char1';
    });
    const skillsStore = useSkillStore();
    let resolveInit: ((v: void) => void) | null = null;
    let critRegistrationsAtInitStart = -1;
    const onSpy = vi.spyOn(eventBus, 'on');
    vi.mocked(skillsStore.initialize).mockImplementation(() => {
      critRegistrationsAtInitStart = onSpy.mock.calls.filter(
        (call) => call[0] === GameEvents.COMBAT_CRITICAL_HIT
      ).length;
      return new Promise<void>((resolve) => { resolveInit = resolve; });
    });

    // Act：挂载后 initialize 尚未结算，此窗口期 emit 暴击事件（原实现会静默丢失）
    mount(CombatPopup, { global: { plugins: [pinia] } });
    const externalSpy = vi.fn();
    eventBus.on(GameEvents.COMBAT_CRITICAL_HIT, externalSpy);
    eventBus.emit(GameEvents.COMBAT_CRITICAL_HIT, {
      amount: 30, damageType: 'physical', targetName: '训练用木桩', actorType: 'player',
    });

    // Assert：initialize 已开始执行但尚未 resolve；此时组件的暴击监听已注册
    // （注册数=1 证明 eventBus.on 早于 initialize；旧实现此处应为 0）
    expect(skillsStore.initialize).toHaveBeenCalledWith('char1');
    expect(critRegistrationsAtInitStart).toBe(1);
    // 窗口期事件总线路径畅通，组件内部 handler 与外部 spy 同时收到
    expect(externalSpy).toHaveBeenCalledTimes(1);

    // 收尾：结算 initialize，保证卸载时成对注销逻辑正常执行
    resolveInit?.();
    await flushPromises();
  });

  // -------------------- P18-009：宠物解散失败反馈 --------------------
  describe('P18-009「解散当前宠物」失败反馈', () => {
    /** 术士 + 玩家回合可行动（宠物按钮才渲染） */
    function setupPetClassState() {
      const characterStore = useCharacterStore();
      const combatStore = useCombatStore();
      characterStore.$patch((state) => {
        state.character = { ...buildCharacter(), classId: 'warlock' };
      });
      combatStore.$patch((state) => {
        state.state = 'fighting';
        state.turn = 'player';
        state.turnCount = 1;
        state.combatResult = null;
      });
      return { characterStore, combatStore };
    }

    /** 打开宠物召唤弹窗 */
    async function openPetModal(wrapper: ReturnType<typeof mount>) {
      await wrapper.find('.pet-btn').trigger('click');
      await flushPromises();
      expect(wrapper.findComponent(PetSummonPopup).exists()).toBe(true);
    }

    it('store 拒绝解散时透出原因并关闭召唤窗（原实现静默无反应）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupPetClassState();
      vi.mocked(combatStore.dismissPet).mockReturnValue({
        success: false,
        message: '你被控制了，无法解散宠物！',
      });
      const toast = useToast();
      toast.close();
      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      await openPetModal(wrapper);

      wrapper.findComponent(PetSummonPopup).vm.$emit('dismiss');
      await flushPromises();

      expect(combatStore.dismissPet).toHaveBeenCalledTimes(1);
      expect(toast.message.value).toBe('你被控制了，无法解散宠物！');
      expect(toast.type.value).toBe('danger');
      expect(wrapper.findComponent(PetSummonPopup).exists()).toBe(false);
    });

    it('store 未给 message 时兜底提示「解散宠物失败」', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupPetClassState();
      vi.mocked(combatStore.dismissPet).mockReturnValue({ success: false, message: '' });
      const toast = useToast();
      toast.close();
      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      await openPetModal(wrapper);

      wrapper.findComponent(PetSummonPopup).vm.$emit('dismiss');
      await flushPromises();

      expect(toast.message.value).toBe('解散宠物失败');
      expect(toast.type.value).toBe('danger');
    });

    it('解散成功时关闭召唤窗且不出失败提示（与召唤侧对称）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupPetClassState();
      vi.mocked(combatStore.dismissPet).mockReturnValue({ success: true, message: '宠物已解散' });
      const toast = useToast();
      toast.close();
      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      await openPetModal(wrapper);

      wrapper.findComponent(PetSummonPopup).vm.$emit('dismiss');
      await flushPromises();

      expect(wrapper.findComponent(PetSummonPopup).exists()).toBe(false);
      expect(toast.visible.value).toBe(false);
    });
  });
});
