/**
 * @fileoverview 宠物图鉴弹窗组件单元测试（P2-3）
 *
 * 覆盖 PetCodexPopup.vue 的：
 * 1. 渲染全部 10 种宠物（术士 5 恶魔 + 猎人 5 野兽）并按职业分组
 * 2. 收集状态徽章：unlockedIds 命中显示"已解锁"，否则"未解锁"
 * 3. 非本职业宠物卡片标记 codex-foreign 与"非本职业"角标
 * 4. 展示技能名称与 AI 行为标签
 * 5. 关闭按钮 emit close
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本与 emit 事件。
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PetCodexPopup from '@/components/popup/PetCodexPopup.vue';

function makeWrapper(unlockedIds: string[] = ['imp'], classId = 'warlock') {
  return mount(PetCodexPopup, {
    props: { visible: true, unlockedIds, classId },
  });
}

describe('PetCodexPopup 宠物图鉴弹窗（P2-3）', () => {
  it('渲染全部 10 种宠物', () => {
    const wrapper = makeWrapper();
    expect(wrapper.findAll('.codex-pet-card')).toHaveLength(10);
  });

  it('按职业分组展示（术士恶魔 / 猎人野兽）', () => {
    const wrapper = makeWrapper();
    const groupTitles = wrapper.findAll('.codex-group-title').map(t => t.text());
    expect(groupTitles).toContain('术士恶魔');
    expect(groupTitles).toContain('猎人野兽');
  });

  it('已解锁宠物显示"已解锁"徽章', () => {
    const wrapper = makeWrapper(['imp', 'wolf']);
    const unlocked = wrapper.findAll('.codex-badge').filter(b => b.text() === '已解锁');
    expect(unlocked).toHaveLength(2);
  });

  it('未解锁宠物显示"未解锁"徽章', () => {
    const wrapper = makeWrapper(['imp']);
    const locked = wrapper.findAll('.codex-badge').filter(b => b.text() === '未解锁');
    expect(locked).toHaveLength(9);
  });

  it('非本职业宠物卡片标记 codex-foreign 与角标（术士视角猎人宠物为非本职业）', () => {
    const wrapper = makeWrapper([], 'warlock');
    const foreign = wrapper.findAll('.codex-pet-card').filter(c => c.classes('codex-foreign'));
    expect(foreign).toHaveLength(5);
    expect(wrapper.findAll('.codex-foreign-tag')).toHaveLength(5);
  });

  it('本职业宠物不标记非本职业角标', () => {
    const wrapper = makeWrapper([], 'hunter');
    const hunterCards = wrapper.findAll('.codex-pet-card').filter(c => !c.classes('codex-foreign'));
    expect(hunterCards).toHaveLength(5);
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
});
