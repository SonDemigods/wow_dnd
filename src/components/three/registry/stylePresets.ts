/**
 * @fileoverview 3D 场景环境与画质预设
 * @description 3D 化改造 D1/D4：把既有的区域主题（`@/config/exploration` 的 AreaTheme）
 *   翻译成 3D 场景的光照 / 雾 / 地面色，并定义三档画质参数。
 *
 *   口径：区域色调的**唯一事实来源仍是 2D 侧的 AreaTheme**，本表只补充 3D 独有能力
 *   （光色、雾密度、背景色），避免同一区域出现两份会漂移的配色。
 * @module components/three/registry/stylePresets
 */

import { AREA_THEME_MAP, DEFAULT_AREA_THEME, type AreaTheme } from '@/config/exploration';
import type { RenderQuality } from '@/modules/game';

/** 场景环境参数（一次解析，供相机 / 雾 / 灯光 / 地面材质共用） */
export interface SceneEnvironment {
  /** 主题标识（AreaTheme.theme） */
  theme: string;
  /** 画布背景色（同时作为远端雾色，形成无限远消融） */
  background: string;
  /** 雾色 */
  fogColor: string;
  /** 指数雾密度（0 表示关雾） */
  fogDensity: number;
  /** 环境光颜色 */
  ambientColor: string;
  /** 环境光强度 */
  ambientIntensity: number;
  /** 主平行光颜色 */
  directionalColor: string;
  /** 主平行光强度 */
  directionalIntensity: number;
  /** 已揭示瓦片底色（来自 AreaTheme.surface） */
  surfaceColor: string;
  /** 墙体色调（来自 AreaTheme.wallTone） */
  wallColor: string;
  /** 未揭示迷雾瓦颜色 */
  fogTileColor: string;
  /** 暗角强度 0~1（驱动覆盖层渐变，来自 AreaTheme.vignette） */
  vignette: number;
}

/** 主题 → 3D 环境增量（未列出的主题走 DEFAULT_ENVIRONMENT_EXTRA） */
const THEME_ENVIRONMENT_EXTRA: Record<string, Partial<SceneEnvironment>> = {
  forest: { background: '#16241a', ambientColor: '#8fbf7a', ambientIntensity: 0.75, directionalColor: '#fff2d0', directionalIntensity: 1.5, fogDensity: 0.035, fogTileColor: '#1d2c20' },
  coast: { background: '#0e1c26', ambientColor: '#7fb0c8', ambientIntensity: 0.8, directionalColor: '#dff0ff', directionalIntensity: 1.35, fogDensity: 0.05, fogTileColor: '#15242e' },
  wasteland: { background: '#241a10', ambientColor: '#d2a878', ambientIntensity: 0.85, directionalColor: '#ffd9a0', directionalIntensity: 1.7, fogDensity: 0.045, fogTileColor: '#2a2016' },
  mountain: { background: '#1a1a20', ambientColor: '#a8a8b8', ambientIntensity: 0.7, directionalColor: '#f0f0ff', directionalIntensity: 1.4, fogDensity: 0.04, fogTileColor: '#22222a' },
  corrupt: { background: '#140f1c', ambientColor: '#8a6aa8', ambientIntensity: 0.6, directionalColor: '#c8a0ff', directionalIntensity: 1.1, fogDensity: 0.065, fogTileColor: '#1a1424' },
  plains: { background: '#1c2416', ambientColor: '#b8c890', ambientIntensity: 0.85, directionalColor: '#fff6d8', directionalIntensity: 1.6, fogDensity: 0.03, fogTileColor: '#222a1c' },
  jungle: { background: '#0d1f12', ambientColor: '#6ab07a', ambientIntensity: 0.7, directionalColor: '#e8ffd0', directionalIntensity: 1.3, fogDensity: 0.055, fogTileColor: '#132a18' },
  volcanic: { background: '#1e0d0a', ambientColor: '#d2683a', ambientIntensity: 0.7, directionalColor: '#ff9a4a', directionalIntensity: 1.5, fogDensity: 0.06, fogTileColor: '#2a1210' },
  frozen: { background: '#141c26', ambientColor: '#a8c8e0', ambientIntensity: 0.85, directionalColor: '#e8f4ff', directionalIntensity: 1.45, fogDensity: 0.05, fogTileColor: '#1e2833' },
  hive: { background: '#1c1710', ambientColor: '#c8a86a', ambientIntensity: 0.65, directionalColor: '#ffd89a', directionalIntensity: 1.2, fogDensity: 0.055, fogTileColor: '#241d14' },
  generic: { background: '#12121c', ambientColor: '#9a9ab0', ambientIntensity: 0.7, directionalColor: '#f2f2ff', directionalIntensity: 1.4, fogDensity: 0.04, fogTileColor: '#1a1a26' },
};

const DEFAULT_ENVIRONMENT_EXTRA: Partial<SceneEnvironment> = THEME_ENVIRONMENT_EXTRA.generic;

/** 由 AreaTheme 解析场景环境（纯函数，无副作用，可直接单测） */
export function resolveEnvironment(theme: AreaTheme): SceneEnvironment {
  const extra = THEME_ENVIRONMENT_EXTRA[theme.theme] ?? DEFAULT_ENVIRONMENT_EXTRA;
  return {
    theme: theme.theme,
    background: extra.background ?? '#12121c',
    fogColor: extra.background ?? '#12121c',
    fogDensity: extra.fogDensity ?? 0.04,
    ambientColor: extra.ambientColor ?? '#9a9ab0',
    ambientIntensity: extra.ambientIntensity ?? 0.7,
    directionalColor: extra.directionalColor ?? '#f2f2ff',
    directionalIntensity: extra.directionalIntensity ?? 1.4,
    surfaceColor: theme.surface,
    wallColor: theme.wallTone,
    fogTileColor: extra.fogTileColor ?? '#1a1a26',
    vignette: theme.vignette,
  };
}

/** 按区域 id 解析场景环境（未配置区域回退默认主题，与 2D 侧同口径） */
export function resolveEnvironmentByArea(areaId: string | null | undefined): SceneEnvironment {
  const theme = AREA_THEME_MAP[areaId ?? ''] ?? DEFAULT_AREA_THEME;
  return resolveEnvironment(theme);
}

/** 画质档位参数 */
export interface QualityPreset {
  /** 设备像素比上限（低档压到 1，直接减少 4 倍片元） */
  maxPixelRatio: number;
  /** 是否启用平行光投影 */
  shadows: boolean;
  /** 是否启用指数雾（低档关闭可省每帧雾计算） */
  fog: boolean;
  /** 可视格子上限（超出按到玩家距离裁剪，实例化渲染的硬保险丝） */
  maxVisibleTiles: number;
  /** 是否渲染装饰物（树木 / 岩石），低档关闭 */
  decorations: boolean;
  /** 抗锯齿（低档关闭） */
  antialias: boolean;
}

/** 三档画质预设（设计稿 §3.5：阴影 / 雾 / 像素比 dpr 上限） */
export const RENDER_QUALITY_PRESETS: Record<RenderQuality, QualityPreset> = {
  high: { maxPixelRatio: 2, shadows: true, fog: true, maxVisibleTiles: 400, decorations: true, antialias: true },
  medium: { maxPixelRatio: 1.5, shadows: false, fog: true, maxVisibleTiles: 256, decorations: true, antialias: true },
  low: { maxPixelRatio: 1, shadows: false, fog: false, maxVisibleTiles: 160, decorations: false, antialias: false },
};

/** 画质档位归一化（非法值退回 medium，避免脏存档把渲染层打进未知分支） */
export function normalizeQuality(input: string | null | undefined): RenderQuality {
  return input === 'high' || input === 'low' || input === 'medium' ? input : 'medium';
}

/** 取画质预设（非法值走 medium） */
export function qualityPreset(input: string | null | undefined): QualityPreset {
  return RENDER_QUALITY_PRESETS[normalizeQuality(input)];
}
