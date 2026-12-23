/**
 * @fileoverview 宠物图鉴弹窗组件单元测试（P2-3 / P21-008）
 *
 * 覆盖 PetCodexPopup.vue 的：
 * 1. P21-008：图鉴按当前角色职业收口——术士只见术士恶魔、猎人只见猎人野兽，
 *    收集进度分母同为本职业宠物数（修复前两职业各看 10 只、分母恒为 10）
 * 2. 收集状态徽章：unlockedIds 命中显示"已解锁"，否则"未解锁"
 * 3. 非宠物职业（战士）不展示任何宠物并给出空态
 * 4. 展示技能名称与 AI 行为标签
 * 5. 关闭按钮 emit close
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本与 emit 事件。
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PetCodexPopup from '@/components/popup/PetCodexPopup.vue';
import { WARLOCK_PETS, HUNTER_PETS } from '@/modules/combat/pets';
import { createStubPinia } from '../../utils/setup';

function makeWrapper(unlockedIds: string[] = ['imp'], classId = 'warlock') {
  // D3：组件经 useRenderMode 读 gameSettings 决定 3D 预览档，挂载需激活 Pinia。
  // jsdom 无 WebGL2 → 档位落回 2D → 预览窗（懒加载的 ModelViewer）不渲染，卡片保持 2D 原样。
  return mount(PetCodexPopup, {
    props: { visible: true, unlockedIds, classId },
    global: { plugins: [createStubPinia()] },
  });
}

/** 各职业定义的宠物名（用于断言"看不到另一职业"） */
const warlockNames = Object.values(WARLOCK_PETS).map(p => p.name);
const hunterNames = Object.values(HUNTER_PETS).map(p => p.name);

/** 取出当前渲染出的全部宠物名 */
function renderedNames(wrapper: ReturnType<typeof makeWrapper>): string[] {
  return wrapper.findAll('.codex-pet-name').map(n => n.text().replace(/已解锁|未解锁/g, '').trim());
}

describe('PetCodexPopup 宠物图鉴弹窗（P2-3 / P21-008）', () => {
  it('术士只展示术士恶魔，进度分母为术士宠物数', () => {
    const wrapper = makeWrapper([], 'warlock');
    const cards = wrapper.findAll('.codex-pet-card');
    expect(cards).toHaveLength(warlockNames.length);
    expect(wrapper.findAll('.codex-group-title').map(t => t.text())).toEqual(['术士恶魔']);
    expect(wrapper.find('.pet-codex-progress').text()).toBe(`已收集 0 / ${warlockNames.length}`);
    for (const name of hunterNames) {
      expect(renderedNames(wrapper)).not.toContain(name);
    }
  });

  it('猎人只展示猎人野兽，进度分母为猎人宠物数', () => {
    const wrapper = makeWrapper(['wolf'], 'hunter');
    const cards = wrapper.findAll('.codex-pet-card');
    expect(cards).toHaveLength(hunterNames.length);
    expect(wrapper.findAll('.codex-group-title').map(t => t.text())).toEqual(['猎人野兽']);
    expect(wrapper.find('.pet-codex-progress').text()).toBe(`已收集 1 / ${hunterNames.length}`);
    for (const name of warlockNames) {
      expect(renderedNames(wrapper)).not.toContain(name);
    }
  });

  it('已解锁宠物显示"已解锁"徽章', () => {
    const wrapper = makeWrapper(['imp', 'felhunter'], 'warlock');
    const unlocked = wrapper.findAll('.codex-badge').filter(b => b.text() === '已解锁');
    expect(unlocked).toHaveLength(2);
  });

  it('未解锁徽章以本职业宠物数为分母', () => {
    const wrapper = makeWrapper(['imp'], 'warlock');
    const locked = wrapper.findAll('.codex-badge').filter(b => b.text() === '未解锁');
    expect(locked).toHaveLength(warlockNames.length - 1);
  });

  it('另一职业的解锁项不计入本职业收集进度（分母不被撑大）', () => {
    // 猎人视角传入术士的解锁 ID：既不渲染术士卡，也不增加计数
    const wrapper = makeWrapper(['imp', 'voidwalker', 'succubus', 'felhunter', 'doomguard'], 'hunter');
    expect(wrapper.find('.pet-codex-progress').text()).toBe(`已收集 0 / ${hunterNames.length}`);
    expect(wrapper.findAll('.codex-badge').filter(b => b.text() === '已解锁')).toHaveLength(0);
  });

  it('非宠物职业不展示宠物并给出空态', () => {
    const wrapper = makeWrapper([], 'warrior');
    expect(wrapper.findAll('.codex-pet-card')).toHaveLength(0);
    expect(wrapper.find('.codex-empty').exists()).toBe(true);
    expect(wrapper.find('.pet-codex-progress').text()).toBe('已收集 0 / 0');
  });

  it('展示技能名称与 AI 行为标签', () => {
    const wrapper = makeWrapper();
    const card = wrapper.find('.codex-pet-card');
    expect(card.find('.codex-skill-tag').exists()).toBe(true);
    expect(card.find('.codex-ai-tag').exists()).toBe(true);
  });

  it('点击关闭按钮 emit close', async () => {
    const wrapper = makeWrapper();
    await wrapper.find('.codex-close').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('点选宠物卡片进入选中态，再次点击取消（2D 档下不渲染预览窗但选中逻辑照常）', async () => {
    const wrapper = makeWrapper([], 'warlock');
    const card = wrapper.find('.codex-pet-card');
    expect(card.classes()).not.toContain('is-selected');
    // jsdom 无 WebGL2 → previewIn3D 为 false → 详情预览窗不挂载（懒加载的 ModelViewer 不触发）
    expect(wrapper.find('.codex-pet-preview').exists()).toBe(false);

    await card.trigger('click');
    expect(wrapper.find('.codex-pet-card').classes()).toContain('is-selected');

    await wrapper.find('.codex-pet-card').trigger('click');
    expect(wrapper.find('.codex-pet-card').classes()).not.toContain('is-selected');
  });
});
