/**
 * @fileoverview CharacterOverview 角色概览面板组件单元测试（P21-012）
 *
 * 覆盖 P21-012 的展示侧接线：暴击率不再直接显示 `attributes.critChance`，而是走
 * `resolvePlayerCritChance(面板属性, 战斗外三源词条)`——即战斗结算用的同一个函数。
 * 本文件是这条链路唯一的「组件级」证据：单元层只证明函数同源，这里证明面板**读对了 store**
 * （被动来自 configCache、天赋来自 talentStore、套装来自 equipmentStore）并渲染出合计值。
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - `@/modules/config`：组件测试环境无 IndexedDB，真实 `configCache.loadPassives()` 必然
 *    reject。用 `Object.create` 派生一份缓存对象（原型链上保留全部真实方法，
 *    装备侧 `getSetDefinitions()` 等不受影响），只替换面板用到的两个入口；
 *  - `@/services/ErrorHandler`：降级路径会上报，stub 掉避免写 localStorage；
 *  - Pinia 用 `createStubPinia`（action 全部 stub，getter 保持真实），
 *    因此 `talentStore.effectSummary` / `equipmentStore.activeSetBonuses` 是真实 getter
 *    在未装配状态下的空值——正是「无天赋无套装」这一档的真实形态。
 *  - 不断言 CSS 样式值（红线），只断言文本与 title 属性。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import CharacterOverview from '@/components/popup/panels/CharacterOverview.vue';
import { useCharacterStore } from '@/modules/character';
import { createStubPinia } from '../../../utils/setup';
import type { Character } from '@/modules/character/types';

/** 可在用例间调整的被动配置替身 */
const passiveHolder = vi.hoisted(() => ({
  passives: [] as unknown[],
  fail: false,
}));

vi.mock('@/modules/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/config')>();
  // 派生而非展开：展开只复制自有属性，会把类原型上的方法全丢掉
  const cache = Object.create(actual.configCache) as typeof actual.configCache & {
    loadPassives: () => Promise<unknown>;
    getPassivesByClassId: (classId: string) => unknown[];
  };
  cache.loadPassives = () => (passiveHolder.fail ? Promise.reject(new Error('IndexedDB 不可用')) : Promise.resolve([]));
  cache.getPassivesByClassId = (classId: string) => (classId === 'warrior' ? passiveHolder.passives : []);
  return { ...actual, configCache: cache };
});

vi.mock('@/services/ErrorHandler', () => ({
  errorHandler: { report: vi.fn() },
}));

/** 战士角色（主属性 str，用来派生面板基础暴击率） */
function buildCharacter(): Character {
  return {
    name: '测试勇者',
    factionId: 'alliance',
    raceId: 'human',
    classId: 'warrior',
    level: 5,
    exp: 50,
    expToNextLevel: 100,
    hp: 100,
    maxHp: 100,
    mana: 30,
    maxMana: 50,
    stats: { str: 15, dex: 12, con: 14, int: 8, wis: 10, cha: 10 },
    potionStats: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
    allocatedStats: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
    unallocatedPoints: 0,
    gold: 0,
    mountChoices: [null, null, null, null, null],
  };
}

/** 一条常驻暴击词条（与 config_class_passives.ts 的法师/猎手/恶魔猎手同形态） */
function critPassive(value: number) {
  return {
    id: 'test_crit_passive',
    name: '测试暴击被动',
    description: '',
    icon: 'icon',
    classId: 'warrior',
    trigger: 'passive',
    effect: { type: 'stat_modifier', target: 'self', stat: 'crit_chance', value },
  };
}

/** 挂载面板并返回渲染出的暴击率文本节点 */
async function mountPanel() {
  const pinia = createStubPinia();
  const characterStore = useCharacterStore();
  characterStore.$patch((state) => {
    state.character = buildCharacter();
  });
  const wrapper = mount(CharacterOverview, { global: { plugins: [pinia] } });
  await flushPromises();
  return { wrapper, characterStore };
}

describe('CharacterOverview 概览面板暴击率同源（P21-012）', () => {
  beforeEach(() => {
    passiveHolder.passives = [];
    passiveHolder.fail = false;
  });

  it('被动词条计入面板：显示值 = 面板基础值 + 被动贡献，tooltip 标出来源', async () => {
    passiveHolder.passives = [critPassive(0.05)];
    const { wrapper, characterStore } = await mountPanel();

    const base = characterStore.attributes.critChance;
    const cell = wrapper.find('.secondary-item.crit .secondary-value');
    expect(cell.text()).toBe(`${base + 5}%`);

    const tooltip = wrapper.find('.secondary-item.crit').attributes('title');
    expect(tooltip).toContain('与战斗结算同源');
    expect(tooltip).toContain(`基础 ${base}%`);
    expect(tooltip).toContain('被动 +5%');
    // 无天赋无套装时不列该两档（equipmentStore/talentStore 均为未装配的空 getter）
    expect(tooltip).not.toContain('天赋');
    expect(tooltip).not.toContain('套装');
  });

  it('被动配置加载失败时按基础值降级且不崩（宁缺勿谎，不沿用上次词条）', async () => {
    passiveHolder.passives = [critPassive(0.05)];
    passiveHolder.fail = true;
    const { wrapper, characterStore } = await mountPanel();

    expect(wrapper.find('.secondary-item.crit .secondary-value').text())
      .toBe(`${characterStore.attributes.critChance}%`);
  });

  it('无被动词条时面板值与基础属性一致（未装配构筑时不多算）', async () => {
    const { wrapper, characterStore } = await mountPanel();
    expect(wrapper.find('.secondary-item.crit .secondary-value').text())
      .toBe(`${characterStore.attributes.critChance}%`);
  });
});
