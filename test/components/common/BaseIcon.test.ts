/**
 * @fileoverview BaseIcon 图标组件单元测试
 *
 * 覆盖 BaseIcon.vue 的：
 * 1. finalIcon 计算：空值回退 fallback、无冒号补前缀、含冒号原样
 * 2. size 默认 24，传入时应用到 Icon 的 width
 * 3. gradient 模式：初始渲染 Icon（loadIcon 异步），flushPromises 后渲染 svg；loadIcon 失败回退 Icon
 * 4. P14-913 卸载守卫：loadIcon 挂起时卸载，随后 resolve/reject 均被 disposed 守卫拦截，
 *    不写状态、DOM 保持卸载前形态、不产生 Vue 警告或未捕获异常
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、data-* 属性与元素存在性。
 *  - 使用 @vue/test-utils 的 mount 配合 mock @iconify/vue 进行真实渲染。
 *
 * Mock 说明：
 *  - 任务原始 mock 的 render 返回 `{ tag, attrs }` 纯对象，在 Vue3 中并非合法 VNode，
 *    无法渲染出 DOM。这里改用 `h('span', {...})` 生成真实 VNode，class 与 data-*
 *    属性保持一致，断言方式不受影响。
 *  - vi.mock 工厂通过 `await import('vue')` 动态获取 h/defineComponent，避免提升作用域问题。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';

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
            'data-width': props.width,
          });
      },
    }),
    loadIcon: vi.fn().mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' }),
  };
});

import BaseIcon from '@/components/common/BaseIcon.vue';
import { loadIcon } from '@iconify/vue';

describe('BaseIcon 图标组件', () => {
  beforeEach(() => {
    vi.mocked(loadIcon).mockReset();
    vi.mocked(loadIcon).mockResolvedValue({ body: '<path d="M0 0h512v512H0z"/>' });
  });

  describe('finalIcon 计算', () => {
    it('name 未传时回退为 fallback 图标（含 uncertainty）', () => {
      const wrapper = mount(BaseIcon);
      expect(wrapper.find('.mock-icon').attributes('data-icon')).toContain('uncertainty');
    });

    it('name 为空字符串时回退为 fallback 图标', () => {
      const wrapper = mount(BaseIcon, { props: { name: '' } });
      expect(wrapper.find('.mock-icon').attributes('data-icon')).toContain('uncertainty');
    });

    it('name 不含冒号时补 game-icons: 前缀', () => {
      const wrapper = mount(BaseIcon, { props: { name: 'sword' } });
      expect(wrapper.find('.mock-icon').attributes('data-icon')).toBe('game-icons:sword');
    });

    it('name 含冒号时原样使用', () => {
      const wrapper = mount(BaseIcon, { props: { name: 'game-icons:sword' } });
      expect(wrapper.find('.mock-icon').attributes('data-icon')).toBe('game-icons:sword');
    });
  });

  describe('size', () => {
    it('size 默认 24 应用到 Icon 的 width', () => {
      const wrapper = mount(BaseIcon, { props: { name: 'sword' } });
      expect(wrapper.find('.mock-icon').attributes('data-width')).toBe('24');
    });

    it('size 传入 32 时应用到 Icon 的 width', () => {
      const wrapper = mount(BaseIcon, { props: { name: 'sword', size: 32 } });
      expect(wrapper.find('.mock-icon').attributes('data-width')).toBe('32');
    });
  });

  describe('gradient 渐变模式', () => {
    it('有 gradient 时初始渲染 Icon，flushPromises 后渲染 svg 且 loadIcon 被调用', async () => {
      const wrapper = mount(BaseIcon, {
        props: { name: 'sword', gradient: 'warrior' },
      });

      // loadIcon 为异步，初始 gradientSvgBody 仍为空，渲染 Icon 回退
      expect(wrapper.find('.mock-icon').exists()).toBe(true);

      await flushPromises();
      await nextTick();

      // loadIcon 成功后 gradientSvgBody 被赋值，渲染 svg
      expect(wrapper.find('svg').exists()).toBe(true);
      expect(loadIcon).toHaveBeenCalled();
      expect(loadIcon).toHaveBeenCalledWith('game-icons:sword');
    });

    it('loadIcon 失败（reject）时回退渲染 Icon，不渲染 svg', async () => {
      vi.mocked(loadIcon).mockRejectedValueOnce(new Error('load failed'));

      const wrapper = mount(BaseIcon, {
        props: { name: 'sword', gradient: 'warrior' },
      });

      await flushPromises();
      await nextTick();

      expect(wrapper.find('svg').exists()).toBe(false);
      expect(wrapper.find('.mock-icon').exists()).toBe(true);
    });
  });

  describe('P14-913 卸载守卫', () => {
    /** 构造可控的 deferred，用于模拟尚未完成的 loadIcon 请求 */
    function createDeferred(): {
      promise: Promise<{ body: string }>;
      resolve: (value: { body: string }) => void;
      reject: (reason: Error) => void;
    } {
      let resolve!: (value: { body: string }) => void;
      let reject!: (reason: Error) => void;
      const promise = new Promise<{ body: string }>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    it('loadIcon resolve 前卸载：resolve 后不写状态、DOM 保持卸载前形态且无 Vue 警告', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const deferred = createDeferred();
      vi.mocked(loadIcon).mockImplementationOnce(() => deferred.promise);

      const wrapper = mount(BaseIcon, {
        props: { name: 'sword', gradient: 'warrior' },
      });

      // loadIcon 挂起中：gradientSvgBody 为空，渲染 Icon 回退
      expect(wrapper.find('.mock-icon').exists()).toBe(true);

      // 在请求未返回时卸载组件（onUnmounted 将 disposed 置 true）
      wrapper.unmount();

      // 迟到的 resolve 到达：disposed 守卫应提前 return，不写入任何响应式状态
      deferred.resolve({ body: '<path d="M0 0h512v512H0z"/>' });
      await flushPromises();
      await nextTick();

      // 断言：无异常/无 Vue 警告；DOM 仍保持卸载前形态（未注入渐变 svg）
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(loadIcon).toHaveBeenCalledTimes(1);
      expect(wrapper.find('svg').exists()).toBe(false);
      expect(wrapper.find('.mock-icon').exists()).toBe(true);

      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });

    it('loadIcon reject 前卸载：reject 后 catch 分支同样被守卫，无未捕获异常与警告', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const deferred = createDeferred();
      vi.mocked(loadIcon).mockImplementationOnce(() => deferred.promise);

      const wrapper = mount(BaseIcon, {
        props: { name: 'sword', gradient: 'warrior' },
      });

      wrapper.unmount();

      // 迟到的 reject 到达：catch 分支的 disposed 守卫应提前 return（不写回退状态）
      deferred.reject(new Error('load failed after unmount'));
      await flushPromises();
      await nextTick();

      // 断言：无未捕获异常（flushPromises 未抛出）、无 Vue 警告、DOM 未被改写
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(wrapper.find('svg').exists()).toBe(false);
      expect(wrapper.find('.mock-icon').exists()).toBe(true);

      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });
  });
});
