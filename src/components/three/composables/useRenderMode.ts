/**
 * @fileoverview 渲染档位决策（2D / 3D 双路径开关）
 * @description 3D 化改造 D0：把「用户设置 + 设备能力」收敛成一个最终档位，
 *   供 GameMain 决定挂载 CSS 等距网格还是 TresJS 场景。
 *
 *   红线（设计稿 §2 原则 2）：2D 路径永久保留为降级档，本模块只决定**表现层**，
 *   任何档位下业务 Store 与数值路径完全同一。
 *
 *   探测口径：three r163 起不再支持 WebGL1，因此以 **WebGL2** 作为 3D 能力的唯一判据；
 *   探测失败（jsdom、无 GPU、驱动黑名单）一律视为不支持，自动落回 2D。
 * @module components/three/composables/useRenderMode
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { useGameStore, type RenderMode } from '@/modules/game';
import { normalizeQuality } from '../registry/stylePresets';

/** 最终档位：只可能是 3D 或 2D */
export type RenderTier = '3d' | '2d';

/** 探测用的上下文工厂（测试注入桩，避免依赖 jsdom 的 canvas 实现） */
export type WebGLContextProbe = (canvas: HTMLCanvasElement, contextType: string) => unknown;

const WEBGL2_CONTEXT = 'webgl2';

/** 默认探测实现（任何异常都视为不支持，绝不因为探测而打断启动） */
const defaultProbe: WebGLContextProbe = (canvas, contextType) => {
  try {
    return canvas.getContext(contextType);
  } catch {
    return null;
  }
};

/**
 * 探测 WebGL2 支持
 *
 * 无 DOM（SSR / 纯逻辑单测）与探测抛错均返回 false；探测成功后结果被缓存，
 * 避免每次组件挂载都新建 canvas 上下文（浏览器对上下文数量有硬上限）。
 */
export function detectWebgl2Support(
  doc: Document | null = typeof document === 'undefined' ? null : document,
  probe: WebGLContextProbe = defaultProbe,
): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  try {
    const canvas = doc.createElement('canvas');
    return Boolean(probe(canvas, WEBGL2_CONTEXT));
  } catch {
    return false;
  }
}

/** 模块级探测结果（null = 尚未探测） */
let probedWebgl2: boolean | null = null;

/** 取（并按需探测）WebGL2 支持情况 */
export function probeWebgl2(force = false): boolean {
  if (probedWebgl2 === null || force) probedWebgl2 = detectWebgl2Support();
  return probedWebgl2;
}

/** 重置探测缓存（单测隔离用） */
export function resetWebgl2Probe(): void {
  probedWebgl2 = null;
}

/**
 * 档位决策（纯函数）
 *
 * - `3d`：用户强制 3D，即使探测失败也尝试（场景组件加载失败时自行回退并提示）
 * - `2d`：用户强制 2D，或自动档下设备不支持 WebGL2
 */
export function resolveRenderTier(mode: RenderMode | undefined, webgl2Supported: boolean): RenderTier {
  if (mode === '2d') return '2d';
  if (mode === '3d') return '3d';
  return webgl2Supported ? '3d' : '2d';
}

/** 渲染档位句柄 */
export interface RenderModeHandle {
  /** 最终档位 */
  tier: ComputedRef<RenderTier>;
  /** 是否走 3D */
  is3D: ComputedRef<boolean>;
  /** 是否走 2D（降级 / 人工对比） */
  is2D: ComputedRef<boolean>;
  /** 画质档（已归一化） */
  quality: ComputedRef<'high' | 'medium' | 'low'>;
  /** 用户设置的模式（原始值，供设置面板回显） */
  mode: ComputedRef<RenderMode>;
  /** 设备是否支持 WebGL2 */
  webgl2Supported: Ref<boolean>;
  /** 是否处于「强制 3D 但设备不支持」的降级提示态 */
  isForcedUnsupported: ComputedRef<boolean>;
  /** 切换模式并持久化 */
  setMode(mode: RenderMode): Promise<void>;
  /** 切换画质并持久化 */
  setQuality(quality: 'high' | 'medium' | 'low'): Promise<void>;
}

/**
 * 组合式入口
 *
 * 探测在首次调用时发生一次并缓存；`gameStore.gameSettings` 是响应式的，
 * 因此设置面板改档位后所有消费方（GameMain / 战斗舞台 / 设置弹窗）同帧更新。
 */
export function useRenderMode(): RenderModeHandle {
  const gameStore = useGameStore();
  const webgl2Supported = ref(probeWebgl2());

  const mode = computed<RenderMode>(() => gameStore.gameSettings?.renderMode ?? 'auto');
  const tier = computed<RenderTier>(() => resolveRenderTier(mode.value, webgl2Supported.value));
  const quality = computed(() => normalizeQuality(gameStore.gameSettings?.renderQuality));

  return {
    tier,
    is3D: computed(() => tier.value === '3d'),
    is2D: computed(() => tier.value === '2d'),
    quality,
    mode,
    webgl2Supported,
    isForcedUnsupported: computed(() => mode.value === '3d' && !webgl2Supported.value),
    async setMode(next: RenderMode): Promise<void> {
      await gameStore.updateGameSettings({ renderMode: next });
    },
    async setQuality(next: 'high' | 'medium' | 'low'): Promise<void> {
      await gameStore.updateGameSettings({ renderQuality: normalizeQuality(next) });
    },
  };
}
