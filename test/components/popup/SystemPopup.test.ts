/**
 * @fileoverview SystemPopup 系统弹窗组件单元测试
 *
 * 覆盖 SystemPopup.vue 的：
 * 1. visible 控制 BasePopup 渲染
 * 2. 渲染"音量设置"与"返回主菜单"按钮
 * 3. 点击音量设置：emit close + open-audio，并 emit eventBus UI_CLICK({source:system_audio})
 * 4. 点击退出游戏：emit exit，并 emit eventBus UI_CLICK({source:system_exit})
 * 5. 点击关闭按钮：emit close，并 emit eventBus UI_CLICK({source:system_close})
 * 6. BasePopup close 事件透传为组件 close
 *
 * 遵循 code_rule：
 *  - eventBus 使用真实实现（纯内存无副作用），通过 eventBus.on 注册 spy 监听断言。
 *  - beforeEach 中 eventBus.clearAll() 清理状态，避免用例间污染。
 *  - 不断言计算后 CSS 样式值。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { computed, defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import SystemPopup from '@/components/popup/SystemPopup.vue';
import { eventBus, GameEvents } from '@/modules/bus';
import { DATA_VERSION, DB_SCHEMA_VERSION } from '@/config/version';

vi.mock('@iconify/vue', () => ({
  Icon: defineComponent({
    name: 'MockIcon',
    props: ['icon', 'width', 'height', 'color'],
    setup(p) {
      return () => h('span', { class: 'mock-icon', 'data-icon': p.icon, 'data-width': p.width });
    },
  }),
  loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
}));

// 3D 化改造 D4：新增的「画面渲染」区块要读 gameSettings（useRenderMode 内部 useGameStore），
// 本文件只验按钮语义与版本号，故把档位句柄整体打桩 —— 不为一个设置区块引入整套 Store
const renderState = vi.hoisted(() => ({ supported: true, mode: 'auto', quality: 'medium' }));
const setModeMock = vi.hoisted(() => vi.fn());
const setQualityMock = vi.hoisted(() => vi.fn());
vi.mock('@/components/three/composables/useRenderMode', () => ({
  useRenderMode: () => ({
    tier: computed(() => (renderState.mode === '2d' ? '2d' : '3d')),
    is3D: computed(() => renderState.mode !== '2d'),
    is2D: computed(() => renderState.mode === '2d'),
    mode: computed(() => renderState.mode),
    quality: computed(() => renderState.quality),
    webgl2Supported: computed(() => renderState.supported),
    isForcedUnsupported: computed(() => renderState.mode === '3d' && !renderState.supported),
    setMode: setModeMock,
    setQuality: setQualityMock,
  }),
}));

describe('SystemPopup 系统弹窗组件', () => {
  beforeEach(() => {
    eventBus.clearAll();
    renderState.supported = true;
    renderState.mode = 'auto';
    renderState.quality = 'medium';
    setModeMock.mockClear();
    setQualityMock.mockClear();
  });

  describe('渲染', () => {
    it('visible=true 时渲染弹窗标题"系统设置"', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      expect(wrapper.find('.popup-title').text()).toBe('系统设置');
    });

    it('渲染"音量设置"与"返回主菜单"两个按钮', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const labels = wrapper.findAll('.system-btn-label').map(el => el.text());
      expect(labels).toContain('音量设置');
      expect(labels).toContain('返回主菜单');
    });

    it('音量按钮含 audio-btn 类，退出按钮含 exit-btn 类', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      expect(wrapper.find('.system-btn.audio-btn').exists()).toBe(true);
      expect(wrapper.find('.system-btn.exit-btn').exists()).toBe(true);
    });

    it('footer 插槽渲染"关闭"按钮', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const footerBtn = wrapper.find('.popup-footer-btn');
      expect(footerBtn.exists()).toBe(true);
      expect(footerBtn.text()).toBe('关闭');
    });
  });

  describe('关于区块（版本号展示）', () => {
    it('渲染 .about-section 区块与"关于"标题', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      expect(wrapper.find('.about-section').exists()).toBe(true);
      expect(wrapper.find('.about-title').text()).toBe('版本信息');
    });

    it('展示三层版本号：应用版本、数据版本、数据库版本', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const labels = wrapper.findAll('.info-label').map(el => el.text());
      expect(labels).toContain('应用');
      expect(labels).toContain('数据');
      expect(labels).toContain('数据库');
    });

    it('应用版本值为 1.1.0（与 APP_VERSION 同步）', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const rows = wrapper.findAll('.info-row');
      const appVersionRow = rows.find(r => r.find('.info-label').text() === '应用');
      expect(appVersionRow?.find('.info-value').text()).toBe('1.1.0');
    });

    it('数据版本与数据库版本以 v 前缀展示', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const rows = wrapper.findAll('.info-row');
      const dataVersionRow = rows.find(r => r.find('.info-label').text() === '数据');
      const dbVersionRow = rows.find(r => r.find('.info-label').text() === '数据库');
      // 版本号数值由 @/config/version 唯一决定（升版不改此断言），此处只验证 v 前缀展示格式
      expect(dataVersionRow?.find('.info-value').text()).toBe(`v${DATA_VERSION}`);
      expect(dbVersionRow?.find('.info-value').text()).toBe(`v${DB_SCHEMA_VERSION}`);
    });
  });

  describe('音量设置交互', () => {
    it('点击"音量设置"触发 close 与 open-audio 事件', async () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      await wrapper.find('.audio-btn').trigger('click');
      expect(wrapper.emitted('close')).toHaveLength(1);
      expect(wrapper.emitted('open-audio')).toHaveLength(1);
    });

    it('点击"音量设置"emit eventBus UI_CLICK({source:system_audio})', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, spy);
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      await wrapper.find('.audio-btn').trigger('click');
      expect(spy).toHaveBeenCalledWith({ source: 'system_audio' });
    });
  });

  describe('退出游戏交互', () => {
    it('点击"退出游戏"触发 exit 事件，不触发 close/open-audio', async () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      await wrapper.find('.exit-btn').trigger('click');
      expect(wrapper.emitted('exit')).toHaveLength(1);
      expect(wrapper.emitted('close')).toBeUndefined();
      expect(wrapper.emitted('open-audio')).toBeUndefined();
    });

    it('点击"退出游戏"emit eventBus UI_CLICK({source:system_exit})', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, spy);
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      await wrapper.find('.exit-btn').trigger('click');
      expect(spy).toHaveBeenCalledWith({ source: 'system_exit' });
    });
  });

  describe('关闭按钮交互', () => {
    it('点击 footer"关闭"按钮触发 close 事件', async () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      await wrapper.find('.popup-footer-btn').trigger('click');
      expect(wrapper.emitted('close')).toHaveLength(1);
    });

    it('点击 footer"关闭"emit eventBus UI_CLICK({source:system_close})', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, spy);
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      await wrapper.find('.popup-footer-btn').trigger('click');
      expect(spy).toHaveBeenCalledWith({ source: 'system_close' });
    });
  });

  describe('BasePopup close 透传', () => {
    it('BasePopup emit close 时组件透传 close 事件', async () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      // 点击遮罩层（BasePopup overlay @click.self 触发 close）
      await wrapper.find('.popup-overlay').trigger('click');
      expect(wrapper.emitted('close')).toHaveLength(1);
    });
  });

  describe('showExitButton prop', () => {
    it('默认（未传 showExitButton）渲染"退出游戏"按钮', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      expect(wrapper.find('.system-btn.exit-btn').exists()).toBe(true);
    });

    it('showExitButton=true 时渲染"退出游戏"按钮', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true, showExitButton: true } });
      expect(wrapper.find('.system-btn.exit-btn').exists()).toBe(true);
    });

    it('showExitButton=false 时不渲染"退出游戏"按钮', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true, showExitButton: false } });
      expect(wrapper.find('.system-btn.exit-btn').exists()).toBe(false);
    });

    it('showExitButton=false 时仍渲染"音量设置"按钮与关于区块', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true, showExitButton: false } });
      expect(wrapper.find('.system-btn.audio-btn').exists()).toBe(true);
      expect(wrapper.find('.about-section').exists()).toBe(true);
    });
  });

  describe('画面渲染区块（3D 化改造 D4）', () => {
    it('渲染模式三个 + 画质三个共六个分段按钮', () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      expect(wrapper.find('.render-section').exists()).toBe(true);
      expect(wrapper.findAll('.render-section .seg-btn')).toHaveLength(6);
    });

    it('点击"3D"调 setMode 并广播 UI_CLICK(system_render_mode)', async () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.UI_CLICK, spy);
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const buttons = wrapper.findAll('.render-section .seg-btn');
      await buttons[2].trigger('click');
      expect(setModeMock).toHaveBeenCalledWith('3d');
      expect(spy).toHaveBeenCalledWith({ source: 'system_render_mode' });
    });

    it('点击画质"低"调 setQuality(low)', async () => {
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const buttons = wrapper.findAll('.render-section .seg-btn');
      await buttons[5].trigger('click');
      expect(setQualityMock).toHaveBeenCalledWith('low');
    });

    it('当前档位对应的按钮带 is-active', () => {
      renderState.mode = '2d';
      renderState.quality = 'high';
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      const buttons = wrapper.findAll('.render-section .seg-btn');
      expect(buttons[1].classes()).toContain('is-active');
      expect(buttons[3].classes()).toContain('is-active');
      expect(buttons[2].classes()).not.toContain('is-active');
    });

    it('设备不支持 WebGL2 时画质档禁用并给出回退提示', () => {
      renderState.supported = false;
      const wrapper = mount(SystemPopup, { props: { visible: true } });
      expect(wrapper.find('.render-hint').exists()).toBe(true);
      wrapper.findAll('.render-section .seg-btn').forEach((btn, index) => {
        // 模式三钮始终可选（强制 2D / 自动都不需要 GPU），只有画质档禁用
        expect(btn.attributes('disabled')).toBe(index < 3 ? undefined : '');
      });
    });
  });
});
