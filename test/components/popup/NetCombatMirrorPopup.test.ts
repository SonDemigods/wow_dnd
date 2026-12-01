/**
 * @fileoverview NetCombatMirrorPopup 队友侧远程战斗镜像单元测试
 *
 * 覆盖 NetCombatMirrorPopup.vue 的：
 * 1. 快照投影：回合标题、我方血/蓝条文本、敌人血条文本
 * 2. 徽章：本端「我」、「行动中」、「阵亡」/敌方「已击败」
 * 3. 非本机回合收起行动条，按 `turnOwner` 给出等待文案
 * 4. 轮到本机：行动条可用，普攻上行目标为当前选中敌人
 * 5. 技能下拉只列伤害型技能，选中后按钮转「施放」并上行 skillId
 * 6. 防御 / 跳过上行走 runtime
 * 7. 目标被击败后自动换目标；全灭时攻击按钮禁用且不上行
 * 8. 结算文案与 P21-052 口径的「未到账」提示
 * 9. 日志流渲染
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线）：血条只断言数值文本与 class，不断言 width。
 *  - 战斗数值一律由测试直接写入 `mirrorStore`（真实 Store），组件保持只读渲染。
 *  - `getActiveGuestRuntime` 与 `useSkillStore` 用替身，避免牵入传输层与配置缓存。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import NetCombatMirrorPopup from '@/components/popup/NetCombatMirrorPopup.vue';
import { useNetMirrorStore, type NetCombatSnapshot, type NetSettlementPayload } from '@/modules/net';

/** 队友运行时替身：只断言「是否调对了方法 + 参数」，不触任何链路 */
const fakeRuntime = vi.hoisted(() => ({
  attack: vi.fn(),
  castSkill: vi.fn(),
  defend: vi.fn(),
  skip: vi.fn(),
  summon: vi.fn(),
  dispose: vi.fn()
}));

vi.mock('@/modules/net', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/net')>();
  return { ...actual, getActiveGuestRuntime: () => fakeRuntime };
});

/**
 * 角色职业 / 宠物解锁集（N6 收尾：协作也开召唤入口）
 *
 * 默认是「非召唤职业 + 零解锁」，让原有用例的行动条按钮集合零改动；
 * 需要召唤入口的用例在自身内部改写这两个字段。
 */
const petMock = vi.hoisted(() => ({
  classId: '',
  unlockedPets: [] as { id: string; name: string }[]
}));

vi.mock('@/modules/character', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/character')>();
  return { ...actual, useCharacterStore: () => ({ character: { classId: petMock.classId } }) };
});

vi.mock('@/modules/combat/pets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/combat/pets')>();
  return { ...actual, usePetStore: () => ({ unlockedPets: petMock.unlockedPets }) };
});

/** 技能列表替身：组件只用到 id / name / type，治疗型用于验证被过滤掉 */
vi.mock('@/modules/skill', () => ({
  useSkillStore: () => ({
    skills: [
      { id: 'smite', name: '惩戒', type: 'physical_damage' },
      { id: 'fireball', name: '火球术', type: 'magic_damage' },
      { id: 'heal', name: '治疗术', type: 'healing' }
    ]
  })
}));

/** 本端单位 ID 口径与 guestRuntime 一致 */
const MY_UNIT_ID = 'party:p2';

let pinia: Pinia;

function makeSnapshot(overrides: Partial<NetCombatSnapshot> = {}): NetCombatSnapshot {
  return {
    phase: 'fighting',
    turnCount: 3,
    turnOwner: 'enemy-1',
    initiativeOrder: ['player', MY_UNIT_ID, 'enemy-1'],
    self: { id: 'player', name: '房主勇者', hp: 80, maxHp: 100, mana: 20, maxMana: 50, alive: true },
    party: [{ id: MY_UNIT_ID, name: '队友法师', hp: 40, maxHp: 60, mana: 10, maxMana: 80, alive: true }],
    enemies: [
      { id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 10, maxHp: 30, alive: true },
      { id: 'enemy-2', name: '狼人', icon: 'wolf', hp: 25, maxHp: 25, alive: true }
    ],
    result: null,
    ...overrides
  };
}

function mountMirror() {
  return mount(NetCombatMirrorPopup, { props: { visible: true }, global: { plugins: [pinia] } });
}

/** 行动条内的三个按钮（普攻 / 防御 / 跳过） */
function actionButtons(wrapper: ReturnType<typeof mountMirror>) {
  return wrapper.findAll('.rm-actions button');
}

describe('NetCombatMirrorPopup 队友侧远程战斗镜像', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    petMock.classId = '';
    petMock.unlockedPets = [];
    pinia = createPinia();
    setActivePinia(pinia);
    const mirror = useNetMirrorStore();
    mirror.begin();
    mirror.setMyUnitId(MY_UNIT_ID);
  });

  afterEach(() => {
    useNetMirrorStore().reset();
  });

  it('按快照渲染回合标题与血蓝条数值', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot());
    const wrapper = mountMirror();

    expect(wrapper.find('.popup-title').text()).toBe('远程战斗 · 第 3 回合');

    const units = wrapper.findAll('.rm-unit');
    expect(units).toHaveLength(2);
    expect(units[0].text()).toContain('房主勇者');
    expect(units[0].findAll('.rm-bar-text').map(item => item.text())).toEqual(['80 / 100', '20 / 50']);
    expect(units[1].findAll('.rm-bar-text').map(item => item.text())).toEqual(['40 / 60', '10 / 80']);

    const enemies = wrapper.findAll('.rm-enemy');
    expect(enemies).toHaveLength(2);
    expect(enemies[0].findAll('.rm-bar-text')[0].text()).toBe('10 / 30');
    expect(enemies[1].text()).toContain('狼人');
  });

  it('无蓝条的单位不渲染法力条，阵亡成员标「阵亡」', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(
      makeSnapshot({
        self: { id: 'player', name: '蛮子', hp: 0, maxHp: 90, mana: 0, maxMana: 0, alive: false },
        party: [{ id: MY_UNIT_ID, name: '队友法师', hp: 40, maxHp: 60, mana: 5, maxMana: 80, alive: true }]
      })
    );
    const wrapper = mountMirror();

    const host = wrapper.findAll('.rm-unit')[0];
    expect(host.find('.rm-bar-mana').exists()).toBe(false);
    expect(host.find('.rm-badge-dead').text()).toBe('阵亡');
    expect(wrapper.findAll('.rm-unit')[1].find('.rm-bar-mana').exists()).toBe(true);
  });

  it('本端与当前行动单位分别标「我」「行动中」', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: MY_UNIT_ID }));
    const wrapper = mountMirror();

    const me = wrapper.findAll('.rm-unit')[1];
    expect(me.findAll('.rm-badge').map(item => item.text())).toEqual(['我', '行动中']);
    expect(wrapper.findAll('.rm-unit')[0].find('.rm-badge').exists()).toBe(false);
  });

  it('敌方行动时收起行动条并给出等待文案', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: 'enemy-1' }));
    const wrapper = mountMirror();

    expect(wrapper.find('.rm-actions').exists()).toBe(false);
    expect(wrapper.find('.rm-wait').text()).toBe('等待敌方行动…');
  });

  it('等待房主与等待具名队友的文案分别取单位名', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: 'player' }));
    const wrapper = mountMirror();
    expect(wrapper.find('.rm-wait').text()).toBe('等待房主行动…');

    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: 'party:p3',
        party: [
          { id: MY_UNIT_ID, name: '队友法师', hp: 40, maxHp: 60, mana: 10, maxMana: 80, alive: true },
          { id: 'party:p3', name: '盗贼小李', hp: 30, maxHp: 55, mana: 0, maxMana: 0, alive: true }
        ]
      })
    );
    await flushPromises();
    expect(wrapper.find('.rm-wait').text()).toBe('等待 盗贼小李 行动…');
  });

  it('还没收到快照时提示等待房主开始战斗', () => {
    const wrapper = mountMirror();
    expect(wrapper.find('.rm-actions').exists()).toBe(false);
    expect(wrapper.find('.rm-wait').text()).toBe('等待房主开始战斗…');
  });

  it('轮到本机：默认选中首个存活敌人并上行普攻', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: MY_UNIT_ID }));
    const wrapper = mountMirror();

    const attack = actionButtons(wrapper)[0];
    expect(attack.text()).toBe('攻击');
    expect(attack.attributes('disabled')).toBeUndefined();

    await attack.trigger('click');
    expect(fakeRuntime.attack).toHaveBeenCalledTimes(1);
    expect(fakeRuntime.attack).toHaveBeenCalledWith('enemy-1');
  });

  it('点击敌人切换目标，死亡目标标记「已击败」', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: MY_UNIT_ID }));
    const wrapper = mountMirror();

    expect(wrapper.findAll('.rm-enemy')[1].classes()).not.toContain('picked');
    await wrapper.findAll('.rm-enemy')[1].trigger('click');
    expect(wrapper.findAll('.rm-enemy')[1].classes()).toContain('picked');

    await actionButtons(wrapper)[0].trigger('click');
    expect(fakeRuntime.attack).toHaveBeenCalledWith('enemy-2');

    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: MY_UNIT_ID,
        enemies: [
          { id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 0, maxHp: 30, alive: false },
          { id: 'enemy-2', name: '狼人', icon: 'wolf', hp: 25, maxHp: 25, alive: true }
        ]
      })
    );
    await flushPromises();
    expect(wrapper.findAll('.rm-enemy')[0].classes()).toContain('dead');
    expect(wrapper.findAll('.rm-enemy')[0].text()).toContain('已击败');
  });

  it('目标全灭时攻击按钮禁用且不上行意图', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: MY_UNIT_ID,
        enemies: [
          { id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 0, maxHp: 30, alive: false },
          { id: 'enemy-2', name: '狼人', icon: 'wolf', hp: 0, maxHp: 25, alive: false }
        ]
      })
    );
    const wrapper = mountMirror();

    const attack = actionButtons(wrapper)[0];
    expect(attack.attributes('disabled')).toBeDefined();
    await attack.trigger('click');
    expect(fakeRuntime.attack).not.toHaveBeenCalled();
  });

  it('技能下拉只列伤害型技能，选中后上行 skillId 与目标', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: MY_UNIT_ID }));
    const wrapper = mountMirror();

    const options = wrapper.findAll('.rm-select option').map(item => item.text());
    expect(options).toEqual(['普通攻击', '惩戒', '火球术']);

    await wrapper.find('.rm-select').setValue('fireball');
    const cast = actionButtons(wrapper)[0];
    expect(cast.text()).toBe('施放');
    await cast.trigger('click');
    expect(fakeRuntime.castSkill).toHaveBeenCalledWith('fireball', 'enemy-1');
    expect(fakeRuntime.attack).not.toHaveBeenCalled();
  });

  it('防御与跳过分别上行对应意图', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: MY_UNIT_ID }));
    const wrapper = mountMirror();

    const buttons = actionButtons(wrapper);
    expect(buttons.map(item => item.text())).toEqual(['攻击', '防御', '跳过']);
    await buttons[1].trigger('click');
    await buttons[2].trigger('click');

    expect(fakeRuntime.defend).toHaveBeenCalledTimes(1);
    expect(fakeRuntime.skip).toHaveBeenCalledTimes(1);
  });

  it('渲染日志流（回合号 + 正文）', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot());
    mirror.appendLogs([
      { battleLogId: 'log-1', turn: 2, type: 'damage', message: '哥布林 对你造成 8 点伤害', timestamp: 1 },
      { battleLogId: 'log-2', turn: 3, type: 'damage', message: '你 对 哥布林 造成 12 点伤害', timestamp: 2 }
    ]);
    const wrapper = mountMirror();

    const logs = wrapper.findAll('.rm-log');
    expect(logs).toHaveLength(2);
    expect(logs[0].find('.rm-log-turn').text()).toBe('2');
    expect(logs[1].text()).toContain('你 对 哥布林 造成 12 点伤害');
  });

  it('结算到账时展示收益与战利品，不提示未到账', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ phase: 'ended', result: 'victory' }));
    const payload: NetSettlementPayload = {
      combatId: 'combat-1',
      result: 'victory',
      exp: 120,
      gold: 45,
      loot: [
        { itemId: 'sword', itemName: '铜剑', count: 1 },
        { itemId: 'bag', itemName: '金币袋', count: 2 }
      ]
    };
    mirror.setSettlement(payload, true);
    const wrapper = mountMirror();

    expect(wrapper.find('.rm-actions').exists()).toBe(false);
    expect(wrapper.find('.rm-wait').exists()).toBe(false);
    const lines = wrapper.findAll('.rm-settle-line').map(item => item.text());
    expect(lines[0]).toBe('经验 +120 / 金币 +45');
    expect(lines[1]).toBe('战利品：铜剑 ×1、金币袋 ×2');
    expect(wrapper.find('.rm-error').exists()).toBe(false);
    expect(wrapper.text()).toContain('战斗胜利');
  });

  it('结算未落库时按「未到账」口径提示', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ phase: 'ended', result: 'fled' }));
    mirror.setSettlement({ combatId: 'combat-2', result: 'fled', exp: 0, gold: 0, loot: [] }, false);
    const wrapper = mountMirror();

    expect(wrapper.find('.rm-error').text()).toContain('未到账');
    expect(wrapper.text()).toContain('已撤离');
    expect(wrapper.findAll('.rm-settle-line').map(item => item.text())).toEqual(['经验 +0 / 金币 +0']);
  });
});

/**
 * N6 收尾：协作快照的敌人条目混着队友宠物（房主引擎里宠物与野怪同库同列）
 *
 * 镜像必须把它们从「敌方」区摘出来：我的渲染在我方区并占用我的召唤位判据，
 * 队友的只读展示，二者都不可被点成攻击目标。
 */
describe('NetCombatMirrorPopup 协作宠物（N6 收尾）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    petMock.classId = '';
    petMock.unlockedPets = [];
    pinia = createPinia();
    setActivePinia(pinia);
    const mirror = useNetMirrorStore();
    mirror.begin();
    mirror.setMyUnitId(MY_UNIT_ID);
  });

  afterEach(() => {
    useNetMirrorStore().reset();
  });

  /** 宠物条目（`MY_UNIT_ID` = `party:p2`，故 owner `p2` 是我的、`p3` 是队友的） */
  function petEntry(id: string, ownerPeerId: string, name: string) {
    return { id, name, icon: 'imp', hp: 60, maxHp: 60, alive: true, pet: { ownerPeerId } };
  }

  it('我的宠与队友宠渲染在我方区并带徽标，敌方区不含宠物', () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(
      makeSnapshot({
        enemies: [
          petEntry('net-pet:p2', 'p2', '霜狼'),
          petEntry('net-pet:p3', 'p3', '小鬼'),
          { id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 10, maxHp: 30, alive: true }
        ]
      })
    );
    const wrapper = mountMirror();

    const units = wrapper.findAll('.rm-unit');
    expect(units).toHaveLength(4);
    expect(units[2].text()).toContain('霜狼');
    expect(units[2].findAll('.rm-badge').map(item => item.text())).toEqual(['宠物']);
    expect(units[3].text()).toContain('小鬼');
    expect(units[3].findAll('.rm-badge').map(item => item.text())).toEqual(['队友宠物']);

    const enemies = wrapper.findAll('.rm-enemy');
    expect(enemies).toHaveLength(1);
    expect(enemies[0].text()).toContain('哥布林');
  });

  it('默认目标与点击都只落在野怪上（宠物不可被点成目标）', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: MY_UNIT_ID,
        enemies: [
          petEntry('net-pet:p3', 'p3', '小鬼'),
          { id: 'enemy-1', name: '哥布林', icon: 'goblin', hp: 10, maxHp: 30, alive: true }
        ]
      })
    );
    const wrapper = mountMirror();

    // 顺位上宠物排在敌人之前，回落集合已把它摘掉
    await actionButtons(wrapper)[0].trigger('click');
    expect(fakeRuntime.attack).toHaveBeenCalledWith('enemy-1');
  });

  it('召唤入口对协作同样开放，成立即上行 petId', async () => {
    petMock.classId = 'hunter';
    petMock.unlockedPets = [{ id: 'wolf', name: '霜狼' }];
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(makeSnapshot({ turnOwner: MY_UNIT_ID }));
    const wrapper = mountMirror();

    const buttons = actionButtons(wrapper);
    expect(buttons.map(item => item.text())).toEqual(['攻击', '防御', '跳过', '召唤宠物']);
    await buttons[3].trigger('click');
    expect(fakeRuntime.summon).toHaveBeenCalledWith('wolf');
  });

  it('场上已有我的宠时收起召唤入口；队友宠不占我的召唤位', async () => {
    petMock.classId = 'hunter';
    petMock.unlockedPets = [{ id: 'wolf', name: '霜狼' }];
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(
      makeSnapshot({ turnOwner: MY_UNIT_ID, enemies: [petEntry('net-pet:p3', 'p3', '小鬼')] })
    );
    const wrapper = mountMirror();
    expect(actionButtons(wrapper).map(item => item.text())).toContain('召唤宠物');

    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: MY_UNIT_ID,
        enemies: [
          petEntry('net-pet:p2', 'p2', '霜狼'),
          petEntry('net-pet:p3', 'p3', '小鬼')
        ]
      })
    );
    await flushPromises();
    expect(actionButtons(wrapper).map(item => item.text())).toEqual(['攻击', '防御', '跳过']);
  });

  it('宠物顺位的等待文案区分我的 / 队友的', async () => {
    const mirror = useNetMirrorStore();
    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: 'net-pet:p2',
        enemies: [petEntry('net-pet:p2', 'p2', '霜狼'), petEntry('net-pet:p3', 'p3', '小鬼')]
      })
    );
    const wrapper = mountMirror();
    expect(wrapper.find('.rm-wait').text()).toBe('我的宠物行动中…');

    mirror.applySnapshot(
      makeSnapshot({
        turnOwner: 'net-pet:p3',
        enemies: [petEntry('net-pet:p2', 'p2', '霜狼'), petEntry('net-pet:p3', 'p3', '小鬼')]
      })
    );
    await flushPromises();
    expect(wrapper.find('.rm-wait').text()).toBe('队友的宠物行动中…');
  });
});
