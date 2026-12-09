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
 * 9. P20-025：普攻/技能/物品被 store 拒绝时透出原因 toast；被沉默时出原因提示并置灰技能按钮
 * 10. P20-026：日志渲染裁剪到最近 300 条 + 折叠占位（Store 仍保留全量）
 * 11. P20-027：胜利面板列本局战利品，背包已满未入包的条目标红并说明折现
 * 12. P21-033：自动关闭倒计时只挂 COMBAT_RESULT_FINALIZED（结果首次置位不启动倒计时）
 * 13. 3D 验收清单 3.10：结算面板等演出留白（盖章 + 800ms）之后才挂出，
 *     结果首次置位那一帧屏幕上还没有面板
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
import { AUTO_CLOSE_VICTORY_SEC } from '@/config/combat';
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

/**
 * 结算面板的演出留白（毫秒）
 *
 * 与 CombatPopup.vue 的 `RESULT_OVERLAY_DELAY_MS` 同源，数值本身由
 * `test/components/three/combatResultOverlayDelay.test.ts` 的源码守卫钉住。
 */
const RESULT_OVERLAY_DELAY_MS = 800;

/**
 * 走完「盖章 + 演出留白」把结算面板挂出来
 *
 * 清单 3.10 之后面板不再跟着 `combatResult` 立即渲染，凡是要读面板内部（战利品明细、
 * 确定按钮）的用例都必须先走这条链。调用前需已 `vi.useFakeTimers()`，留白靠
 * `advanceTimersByTime` 推进。
 */
async function revealResultOverlay(result: 'victory' | 'defeat' = 'victory'): Promise<void> {
  eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result });
  await flushPromises();
  vi.advanceTimersByTime(RESULT_OVERLAY_DELAY_MS);
  await flushPromises();
}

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
    // P21-023：真实 store 的 skipTurn 恒返回显式契约（SkipTurnResult），
    // 而 stub pinia 把 setup store 方法替成返回 undefined 的 spy，需给出成功结果对齐契约
    vi.mocked(combatStore.skipTurn).mockReturnValue({ success: true, message: '跳过了回合' });
    // P21-035 约定：渲染期被模板表达式直接读取的 Store 方法，在此给出与真实契约同形的默认桩，
    // 使各用例无需重复样板、也不会因"stub 返回 undefined"而把渲染正确性寄托在组件侧的兜底上。
    // 单个用例仍可就地覆盖（如 P20-024 的无敌 / 护盾用例）。
    // 注：`canCastSkill` 不在其列——它的默认值会左右"技能按钮是否置灰"的断言，
    // 由用到它的用例逐个显式给出（见 P20-025 用例），避免默认值掩盖真实判定。
    vi.mocked(combatStore.getEnemyDefenseState).mockReturnValue({ invulnerable: false, shield: 0 });
    vi.mocked(combatStore.getEnemyRowLabel).mockReturnValue(null);
    vi.mocked(combatStore.getPlayerDisabledActions).mockReturnValue({ skipTurn: false, types: [] });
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

  it('P21-001：宠物回合接回玩家回合时解除行动锁（原仅 enemy→player 复位会永久锁死战斗）', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    let resolveAction: (() => void) | undefined;
    vi.mocked(combatStore.playerAction).mockImplementation(() => {
      // 行动进行中就切到宠物回合：resolve 时的四处兜底（读 resolve 当时的 turn === 'player'）必然兜不住
      combatStore.$patch((state) => { state.turn = 'pet'; });
      return new Promise<Record<string, unknown>>((resolve) => {
        resolveAction = () => resolve({ success: true, type: 'attack', damage: 0 });
      });
    });

    const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
    await flushPromises();
    await wrapper.find('.attack-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.attack-btn').attributes('disabled')).toBeDefined();

    resolveAction?.();
    await flushPromises();
    // 仍在宠物回合，不应提前解锁
    expect(wrapper.find('.attack-btn').attributes('disabled')).toBeDefined();

    combatStore.$patch((state) => { state.turn = 'player'; });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.attack-btn').attributes('disabled')).toBeUndefined();
  });

  it('P21-001：未改动的 enemy→player 转场照常解锁（守卫放宽后不得回归）', async () => {
    const pinia = createStubPinia();
    const { combatStore } = setupFightState();
    let resolveAction: (() => void) | undefined;
    vi.mocked(combatStore.playerAction).mockImplementation(() => {
      combatStore.$patch((state) => { state.turn = 'enemy'; });
      return new Promise<Record<string, unknown>>((resolve) => {
        resolveAction = () => resolve({ success: true, type: 'attack', damage: 0 });
      });
    });

    const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
    await flushPromises();
    await wrapper.find('.attack-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.attack-btn').attributes('disabled')).toBeDefined();

    resolveAction?.();
    await flushPromises();
    combatStore.$patch((state) => { state.turn = 'player'; });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.attack-btn').attributes('disabled')).toBeUndefined();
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
    // 清单 3.10：面板不再跟着 combatResult 立即渲染，改由「盖章 + 演出留白」挂出，
    // 因此本用例必须走完那条链才拿得到 .result-close-btn
    vi.useFakeTimers();
    try {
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
      await flushPromises();

      // 结果已定但演出留白未到：面板还没盖上
      expect(wrapper.find('.result-overlay').exists()).toBe(false);

      await revealResultOverlay();
      expect(wrapper.find('.result-overlay').exists()).toBe(true);

      await wrapper.find('.result-close-btn').trigger('click');
      expect(wrapper.emitted('close')).toHaveLength(1);
      expect(wrapper.emitted('close')![0]).toEqual(['victory']);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * P21-033 修复：自动关闭倒计时只挂在「结果最终盖章」信号上。
   *
   * 原实现在 `watch(combatResult)` 里就 `scheduleAutoClose()`，而 victory 分支在
   * `gainExp/gainGold`、掉落、日志落库之前就先写过一次 `combatResult`，倒计时（仅 3 秒）
   * 于是与结算尾部赛跑；结算一慢，弹窗就在结果还没定型时 `emit('close')` 卸载。
   */
  describe('P21-033 结果弹窗自动关闭时机', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('结果首次置位不启动倒计时，盖章信号才启动并按时长关闭', async () => {
      vi.useFakeTimers();
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();

      // Act 1：结算链中段的"首次置位"
      combatStore.$patch((state) => {
        state.combatResult = 'victory';
      });
      await flushPromises();
      vi.advanceTimersByTime(AUTO_CLOSE_VICTORY_SEC * 1000 + 1000);

      // Assert 1：结果首次置位既不启动倒计时，也不立刻盖上结算面板
      // （清单 3.10：面板要等盖章后的演出留白，避免与 3D 舞台的倒地演出抢同一帧）
      expect(wrapper.find('.result-overlay').exists()).toBe(false);
      expect(wrapper.emitted('close')).toBeUndefined();

      // Act 2：收尾完成后的最终盖章
      eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result: 'victory' });
      await flushPromises();
      vi.advanceTimersByTime(RESULT_OVERLAY_DELAY_MS);
      await flushPromises();
      // 盖章 + 演出留白之后面板才挂出来，此时仍未到自动关闭时长
      expect(wrapper.find('.result-overlay').exists()).toBe(true);
      expect(wrapper.emitted('close')).toBeUndefined();

      vi.advanceTimersByTime(AUTO_CLOSE_VICTORY_SEC * 1000 - 100 - RESULT_OVERLAY_DELAY_MS);
      expect(wrapper.emitted('close')).toBeUndefined();

      vi.advanceTimersByTime(200);
      // Assert 2：盖章后满时长才关闭，且携带结果
      expect(wrapper.emitted('close')).toHaveLength(1);
      expect(wrapper.emitted('close')![0]).toEqual(['victory']);
    });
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

  // -------------------- P20-025：行动被拒原因透出 + 沉默置灰 --------------------
  describe('P20-025 玩家行动被拒反馈与沉默门禁', () => {
    /** 技能栏放一个可施放的测试技能（.skill-btn 才渲染） */
    function setupEquippedSkill() {
      // 技能卡渲染会读 effectiveStats，四层属性缺任一层都会在 computeEffectiveStats 抛错
      const ZERO = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
      useCharacterStore().$patch((state) => {
        if (!state.character) return;
        state.character.potionStats = { ...ZERO };
        state.character.allocatedStats = { ...ZERO };
      });
      const skillsStore = useSkillStore();
      skillsStore.$patch((state) => {
        state.skills = [
          {
            id: 't_smash',
            name: '测试打击',
            icon: 'fist',
            type: 'physical_damage',
            unlockLevel: 1,
            mpCost: 0,
            targetType: 'single_enemy',
            description: '',
            effects: [],
          } as never,
        ];
        state.skillBar = { slots: ['t_smash', null, null, null] };
      });
      // 置灰判定由 combat Store 供数（施放链同源），测试里放行才能点得到按钮
      vi.mocked(useCombatStore().canCastSkill).mockReturnValue(true);
      vi.mocked(useCombatStore().isSkillAllowedInForm).mockReturnValue(true);
      return skillsStore;
    }

    it('普攻被拒绝时透出原因 toast 并恢复按钮（原实现静默丢弃 message）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      vi.mocked(combatStore.playerAction).mockResolvedValue({
        success: false,
        type: 'attack',
        message: '没有可攻击的目标！',
      });
      const toast = useToast();
      toast.close();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await wrapper.find('.attack-btn').trigger('click');
      await flushPromises();

      expect(toast.message.value).toBe('没有可攻击的目标！');
      expect(toast.type.value).toBe('warning');
      // isAnimating 必须复位：仍为玩家回合时按钮不能锁死
      expect(wrapper.find('.attack-btn').attributes('disabled')).toBeUndefined();
    });

    it('Store 未给 message 时兜底提示「行动失败」', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      vi.mocked(combatStore.playerAction).mockResolvedValue({ success: false, type: 'attack', message: '' });
      const toast = useToast();
      toast.close();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await wrapper.find('.attack-btn').trigger('click');
      await flushPromises();

      expect(toast.message.value).toBe('行动失败');
      expect(toast.type.value).toBe('warning');
    });

    it('P21-023：跳过回合被拒绝时透出原因并复位门禁（原 skipTurn 返 void，拒绝即永久锁死按钮）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      vi.mocked(combatStore.skipTurn).mockReturnValue({ success: false, message: '正在执行行动中...' });
      const toast = useToast();
      toast.close();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await wrapper.find('.skip-btn').trigger('click');
      await flushPromises();

      expect(combatStore.skipTurn).toHaveBeenCalled();
      expect(toast.message.value).toBe('正在执行行动中...');
      expect(toast.type.value).toBe('warning');
      // turn 全程未变化，isAnimating 只能由拒绝路径显式复位，否则全部行动按钮永久禁用
      expect(wrapper.find('.attack-btn').attributes('disabled')).toBeUndefined();
      expect(wrapper.find('.skip-btn').attributes('disabled')).toBeUndefined();
    });

    it('P21-023：跳过成功后门禁保持到回合交接（不得提前解锁让玩家在敌人回合抢动作）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      vi.mocked(combatStore.skipTurn).mockReturnValue({ success: true, message: '跳过了回合' });

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await wrapper.find('.skip-btn').trigger('click');
      await flushPromises();

      // 成功分支不显式复位，交由 watch(turn) 在敌人回合结束后统一复位
      expect(wrapper.find('.attack-btn').attributes('disabled')).toBeDefined();
    });

    it('技能被拒绝时透出原因（被沉默不再「点了没反应」）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      setupEquippedSkill();
      vi.mocked(combatStore.playerAction).mockResolvedValue({
        success: false,
        type: 'skill',
        message: '你被沉默了，无法使用技能！',
      });
      const toast = useToast();
      toast.close();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      await wrapper.find('.skill-btn').trigger('click');
      await flushPromises();

      expect(combatStore.playerAction).toHaveBeenCalledWith({ type: 'skill', skillId: 't_smash' });
      expect(toast.message.value).toBe('你被沉默了，无法使用技能！');
      expect(toast.type.value).toBe('warning');
    });

    it('物品被拒绝时透出原因', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      setupConsumablePotion();
      vi.mocked(combatStore.playerAction).mockResolvedValue({
        success: false,
        type: 'item',
        message: '没有可攻击的目标！',
      });
      const toast = useToast();
      toast.close();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await wrapper.find('.item-btn').trigger('click');
      await flushPromises();
      await wrapper.find('.item-option').trigger('click');
      await flushPromises();

      expect(toast.message.value).toBe('没有可攻击的目标！');
      expect(toast.type.value).toBe('warning');
    });

    it('被沉默时出原因提示并置灰全部技能按钮，点击不再打到 Store', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      setupEquippedSkill();
      vi.mocked(combatStore.getPlayerDisabledActions).mockReturnValue({
        skipTurn: false,
        types: ['skill'],
      });

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();

      expect(wrapper.find('.skill-blocked-tip').text()).toBe('沉默中，无法施放技能');
      const skillBtn = wrapper.find('.skill-btn');
      expect(skillBtn.classes()).toContain('silenced');
      expect(skillBtn.attributes('disabled')).toBeDefined();

      await skillBtn.trigger('click');
      await flushPromises();
      expect(combatStore.playerAction).not.toHaveBeenCalled();
    });

    it('未被沉默时不出提示、技能按钮照常可点', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      setupEquippedSkill();
      vi.mocked(combatStore.getPlayerDisabledActions).mockReturnValue({ skipTurn: false, types: [] });

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();

      expect(wrapper.find('.skill-blocked-tip').exists()).toBe(false);
      expect(wrapper.find('.skill-btn').attributes('disabled')).toBeUndefined();
    });
  });

  // -------------------- P20-026：日志渲染上限与稳定 key --------------------
  describe('P20-026 战斗日志渲染裁剪', () => {
    /** 造 n 条可区分的日志（battleLogId 唯一，便于验证倒序与 key） */
    function makeLogs(n: number) {
      return Array.from({ length: n }, (_, i) => ({
        battleLogId: `log_${i}`,
        timestamp: 1_700_000_000_000 + i,
        turn: i + 1,
        actorType: 'player',
        actorName: '冒险者',
        message: `第 ${i} 条日志`,
        targetName: '哥布林',
        damage: 1,
        damageType: 'physical',
      })) as never[];
    }

    function fillLogs(count: number) {
      const combatStore = useCombatStore();
      combatStore.$patch((state) => {
        state.combatLogs.length = 0;
        state.combatLogs.push(...makeLogs(count));
      });
    }

    it('超出上限只渲染最近 300 条，并给出折叠条数（长战斗不再堆满 DOM）', async () => {
      const pinia = createStubPinia();
      setupFightState();
      fillLogs(401);

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();

      expect(wrapper.findAll('.log-entry')).toHaveLength(300);
      expect(wrapper.find('.log-collapsed').text()).toBe('更早日志已折叠（101 条）');
      // 倒序渲染：顶部仍是最新一条
      expect(wrapper.find('.log-entry .log-msg').text()).toBe('第 400 条日志');
    });

    it('未超上限时不出折叠占位，日志全量可见', async () => {
      const pinia = createStubPinia();
      setupFightState();
      fillLogs(12);

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();

      expect(wrapper.findAll('.log-entry')).toHaveLength(12);
      expect(wrapper.find('.log-collapsed').exists()).toBe(false);
    });

    it('裁剪只作用于展示：Store 仍保留全量日志（P20-018 增量落库指针依赖数组不缩）', async () => {
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      fillLogs(401);

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();

      expect(wrapper.findAll('.log-entry')).toHaveLength(300);
      expect(combatStore.combatLogs).toHaveLength(401);
      expect(combatStore.combatLogs[0].message).toBe('第 0 条日志');
    });
  });

  // -------------------- P20-027：结算面板战利品明细 --------------------
  describe('P20-027 结算面板战利品列表', () => {
    afterEach(() => {
      // 面板延迟挂在假定时器上（见 revealResultOverlay），每个用例跑完还原真实定时器
      vi.useRealTimers();
    });

    function setupVictoryWithLoot() {
      const { combatStore } = setupFightState();
      combatStore.$patch((state) => {
        state.combatResult = 'victory';
        state.expGained = 50;
        state.goldGained = 30;
        state.combatLoot.push(
          { id: 'loot-1', itemId: 'potion', itemName: '治疗药水', sourceName: '哥布林', amount: 2, lostAmount: 0, salvageGold: 0 },
          { id: 'loot-2', itemId: 'sword', itemName: '符纹剑', sourceName: '黑龙', amount: 0, lostAmount: 1, salvageGold: 120 },
        );
      });
      return combatStore;
    }

    it('胜利面板列出本局战利品（不再只有经验与金币）', async () => {
      vi.useFakeTimers();
      const pinia = createStubPinia();
      setupVictoryWithLoot();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      await revealResultOverlay();

      const rows = wrapper.findAll('.loot-item');
      expect(rows).toHaveLength(2);
      expect(rows[0].text()).toContain('治疗药水 x2');
      expect(rows[1].text()).toContain('符纹剑 x0');
    });

    it('背包已满未入包的条目标红并说明去向', async () => {
      vi.useFakeTimers();
      const pinia = createStubPinia();
      setupVictoryWithLoot();

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      await revealResultOverlay();

      const rows = wrapper.findAll('.loot-item');
      expect(rows[0].classes()).not.toContain('loot-lost');
      expect(rows[0].find('.loot-lost-note').exists()).toBe(false);

      expect(rows[1].classes()).toContain('loot-lost');
      expect(rows[1].find('.loot-lost-note').text()).toContain('1 件背包已满未入包');
      expect(rows[1].find('.loot-lost-note').text()).toContain('已折现 120 金币');
    });

    it('战败面板不列战利品', async () => {
      vi.useFakeTimers();
      const pinia = createStubPinia();
      const { combatStore } = setupFightState();
      combatStore.$patch((state) => {
        state.combatResult = 'defeat';
        state.combatLoot.push({
          id: 'loot-1',
          itemId: 'potion',
          itemName: '治疗药水',
          sourceName: '哥布林',
          amount: 1,
          lostAmount: 0,
          salvageGold: 0,
        });
      });

      const wrapper = mount(CombatPopup, { global: { plugins: [pinia] } });
      await flushPromises();
      // 面板已挂出，才能证明"没有战利品区"是口径而非"面板还没渲染"
      await revealResultOverlay('defeat');
      expect(wrapper.find('.result-overlay').exists()).toBe(true);

      expect(wrapper.find('.result-rewards').exists()).toBe(false);
      expect(wrapper.findAll('.loot-item')).toHaveLength(0);
    });
  });
});
