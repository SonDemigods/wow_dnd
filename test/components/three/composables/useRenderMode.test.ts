/**
 * @fileoverview 渲染档位决策测试（3D 化改造 D0）
 * @description 覆盖 WebGL2 探测的失败面（无 DOM / 探测抛错 / 返回 null）与「设置 + 能力」
 *   → 最终档位的决策矩阵。双路径共存是设计稿红线，档位选错会让用户直接看不到画面。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  detectWebgl2Support,
  probeWebgl2,
  resetWebgl2Probe,
  resolveRenderTier,
  useRenderMode,
} from '@/components/three/composables/useRenderMode';
import { useGameStore } from '@/modules/game';

/** 造一个最小 Document 桩（不依赖 jsdom 的 canvas 实现） */
function fakeDoc(getter: () => unknown): Document {
  return {
    createElement: () => ({ getContext: getter }),
  } as unknown as Document;
}

beforeEach(() => {
  resetWebgl2Probe();
  setActivePinia(createPinia());
});

describe('detectWebgl2Support 探测失败面', () => {
  it('无 DOM 直接判为不支持', () => {
    expect(detectWebgl2Support(null)).toBe(false);
    expect(detectWebgl2Support({} as Document)).toBe(false);
  });

  it('上下文为 null 判为不支持', () => {
    expect(detectWebgl2Support(fakeDoc(() => null))).toBe(false);
  });

  it('getContext 抛错被判为不支持而不是打断启动', () => {
    expect(detectWebgl2Support(fakeDoc(() => {
      throw new Error('blocked by driver');
    }))).toBe(false);
  });

  it('拿到上下文判为支持', () => {
    expect(detectWebgl2Support(fakeDoc(() => ({}) as unknown))).toBe(true);
  });

  it('探测请求的是 webgl2 上下文（three r163 起不再支持 WebGL1）', () => {
    const probe = vi.fn(() => ({}));
    detectWebgl2Support(fakeDoc(() => ({})), probe);
    expect(probe).toHaveBeenCalledWith(expect.anything(), 'webgl2');
  });
});

describe('probeWebgl2 结果缓存', () => {
  it('重复调用只探测一次，force 可强制重探', () => {
    const first = probeWebgl2();
    const again = probeWebgl2();
    expect(again).toBe(first);
    expect(() => probeWebgl2(true)).not.toThrow();
  });
});

describe('resolveRenderTier 决策矩阵', () => {
  it('自动档：有能力走 3D，无能力走 2D', () => {
    expect(resolveRenderTier('auto', true)).toBe('3d');
    expect(resolveRenderTier('auto', false)).toBe('2d');
    expect(resolveRenderTier(undefined, false)).toBe('2d');
  });

  it('强制 2D 无视设备能力', () => {
    expect(resolveRenderTier('2d', true)).toBe('2d');
    expect(resolveRenderTier('2d', false)).toBe('2d');
  });

  it('强制 3D 无视探测结果（由场景组件自行回落）', () => {
    expect(resolveRenderTier('3d', false)).toBe('3d');
    expect(resolveRenderTier('3d', true)).toBe('3d');
  });
});

describe('useRenderMode 组合式行为', () => {
  it('缺省设置为自动档并与探测一致', () => {
    const handle = useRenderMode();
    expect(handle.mode.value).toBe('auto');
    expect(handle.tier.value).toBe(handle.webgl2Supported.value ? '3d' : '2d');
    expect(handle.is3D.value).toBe(!handle.is2D.value);
  });

  it('强制 2D 时走降级路径且不带"强制不支持"警告', () => {
    const store = useGameStore();
    store.gameSettings.renderMode = '2d';
    const handle = useRenderMode();
    expect(handle.mode.value).toBe('2d');
    expect(handle.is2D.value).toBe(true);
    expect(handle.isForcedUnsupported.value).toBe(false);
  });

  it('强制 3D 但设备不支持时置起降级提示', () => {
    const store = useGameStore();
    store.gameSettings.renderMode = '3d';
    const handle = useRenderMode();
    handle.webgl2Supported.value = false;
    expect(handle.tier.value).toBe('3d');
    expect(handle.isForcedUnsupported.value).toBe(true);
  });

  it('画质档非法值归一化为 medium', () => {
    const store = useGameStore();
    store.gameSettings.renderQuality = 'ultra' as 'high';
    expect(useRenderMode().quality.value).toBe('medium');
    store.gameSettings.renderQuality = 'high';
    expect(useRenderMode().quality.value).toBe('high');
  });

  it('setMode / setQuality 走 Store 持久化入口', async () => {
    const store = useGameStore();
    const spy = vi.spyOn(store, 'updateGameSettings').mockResolvedValue(undefined);
    const handle = useRenderMode();
    await handle.setMode('2d');
    await handle.setQuality('low');
    expect(spy).toHaveBeenCalledWith({ renderMode: '2d' });
    expect(spy).toHaveBeenCalledWith({ renderQuality: 'low' });
  });
});
