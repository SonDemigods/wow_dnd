/**
 * @fileoverview 3D 场景环境与画质预设
 * @description 3D 化改造 D1/D4：把既有的区域主题（`@/config/exploration` 的 AreaTheme）
 *   翻译成 3D 场景的光照 / 雾 / 地面色，并定义三档画质参数。
 *
 *   口径：区域色调的**唯一事实来源仍是 2D 侧的 AreaTheme**，本表只补充 3D 独有能力
 *   （光色、光强、曝光、雾色、背景色），避免同一区域出现两份会漂移的配色。
 *   本表里写出来的每一个字段都必须被渲染层真正消费 —— 消费不到的字段是死配置，
 *   由 `test/components/three/registry/stylePresets.test.ts` 的源码守卫拦下。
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
  /** 环境光颜色 */
  ambientColor: string;
  /** 环境光强度 */
  ambientIntensity: number;
  /** 主平行光颜色 */
  directionalColor: string;
  /** 主平行光强度 */
  directionalIntensity: number;
  /** 半球光强度（天空色取主平行光色、地面色取瓦片底色，负责"地面反弹光"这一项） */
  hemisphereIntensity: number;
  /**
   * 相机曝光（renderer.toneMappingExposure）
   *
   * 渲染层走 ACES 电影级色调映射（TresJS 默认），它在暗部是一条压得很狠的曲线：
   * 同样的光强在 ACES 下比线性映射暗一档，本表的光强数值是**按 ACES 标定**的，
   * 换掉色调映射必须同时重标本表，否则画面会整体发灰。
   */
  toneMappingExposure: number;
  /** 已揭示瓦片底色（来自 AreaTheme.surface） */
  surfaceColor: string;
  /** 墙体色调（来自 AreaTheme.wallTone） */
  wallColor: string;
  /** 未揭示迷雾瓦颜色 */
  fogTileColor: string;
  /**
   * 地面 / 墙体 / 迷雾瓦的**反照率增益**（≥ 1，只准提亮不准压暗）
   *
   * 为什么需要它：`AreaTheme.surface` / `wallTone` 是给 2D CSS 网格配的，那里的格子落在
   * 一层浅色的界面底上，肉眼够用；搬进 3D 后同一份颜色要扛 ACES 暗部曲线 + 高光化的
   * `MeshStandardMaterial`（roughness 0.9、无环境贴图），腐化区 / 火山 / 虫巢这种近黑反照率
   * 直接被压成一片糊。真机对照过两条出路（见验收清单执行记录）：
   *   - 只堆光强：corrupt 要 ×2.5、volcanic 要 ×2.5 才达标，截图上紫雾发乳白、墙面受光面
   *     与背光面被冲平，正是用户抱怨的"粗糙 / 发灰"；
   *   - 抬地面反照率：corrupt ×1.6 反照率 + ×2.0 光强即达标，道具亮度分毫不动、
   *     过曝占比不变，墙面明暗关系保住。
   * 所以地面走反照率、道具走光照，两条腿分开。**这不是第二份配色** —— 颜色仍取自
   * `AreaTheme`，这里只有一个标量增益，且由守卫钉住不得小于 1（不许反向压暗）。
   */
  tileAlbedoGain: number;
  /** 暗角强度 0~1（驱动覆盖层渐变，来自 AreaTheme.vignette） */
  vignette: number;
}

/**
 * 主题 → 3D 环境增量（未列出的主题走 DEFAULT_ENVIRONMENT_EXTRA）
 *
 * 光强口径（2026-12-09 真机标定）：本表的 `ambientIntensity` / `directionalIntensity` /
 * `hemisphereIntensity` / `toneMappingExposure` 是**在 ACES 色调映射下量出来的可读性数值**，
 * 不是随手填的氛围值。上一版整体偏暗（赤岩谷满图合成亮度 30.6 / 255，非背景像素仅 8.3%），
 * 整片沉在暗红棕里，用户反馈"3D 模型太粗糙"有一半其实是这个造成的。
 *
 * 标定过程（见 `doc/project/3D_MANUAL_ACCEPTANCE.md` 执行记录）：以赤岩谷（wasteland）为 A/B 基准，
 * 固定机位逐档扫光强与曝光，取"亮度可辨而墙面明暗面尚未被冲平"的那一档 ——
 * 环境光 ×1.76、主平行光 ×1.65、半球光 ×2.0、曝光 1.0 → 1.5 时合成亮度 42.6 / 非背景像素 28.1%。
 *
 * 其余十个主题**逐个上真机重标**（2026-12-09 第二批），结论是"同一倍率平移"这个假设**站不住**：
 * 近黑反照率的腐化区 / 火山 / 虫巢按同一倍率抬完仍然不达标，而继续堆光强会把画面堆成发灰的糊。
 * 于是每个主题各留一组实测达标值（含 `tileAlbedoGain`），达标判据事先定死：中心 386 设备像素窗
 * 均值亮度 ≥ 65、全画幅非背景覆盖率 ≥ 20%、全画幅过曝 < 0.5%、色桶数不得低于改造前。
 */
const THEME_ENVIRONMENT_EXTRA: Record<string, Partial<SceneEnvironment>> = {
  forest: { background: '#16241a', ambientColor: '#8fbf7a', ambientIntensity: 1.32, directionalColor: '#fff2d0', directionalIntensity: 2.5, hemisphereIntensity: 0.65, toneMappingExposure: 1.5, fogTileColor: '#1d2c20' },
  coast: { background: '#0e1c26', ambientColor: '#7fb0c8', ambientIntensity: 1.4, directionalColor: '#dff0ff', directionalIntensity: 2.25, hemisphereIntensity: 0.7, toneMappingExposure: 1.5, fogTileColor: '#15242e' },
  wasteland: { background: '#241a10', ambientColor: '#d2a878', ambientIntensity: 1.5, directionalColor: '#ffd9a0', directionalIntensity: 2.8, hemisphereIntensity: 0.7, toneMappingExposure: 1.5, fogTileColor: '#2a2016' },
  mountain: { background: '#1a1a20', ambientColor: '#a8a8b8', ambientIntensity: 1.5, directionalColor: '#f0f0ff', directionalIntensity: 2.76, hemisphereIntensity: 0.72, toneMappingExposure: 1.5, fogTileColor: '#22222a' },
  corrupt: { background: '#140f1c', ambientColor: '#8a6aa8', ambientIntensity: 2.1, directionalColor: '#c8a0ff', directionalIntensity: 3.7, hemisphereIntensity: 1.0, toneMappingExposure: 1.6, fogTileColor: '#1a1424', tileAlbedoGain: 1.6 },
  plains: { background: '#1c2416', ambientColor: '#b8c890', ambientIntensity: 1.5, directionalColor: '#fff6d8', directionalIntensity: 2.65, hemisphereIntensity: 0.75, toneMappingExposure: 1.5, fogTileColor: '#222a1c' },
  jungle: { background: '#0d1f12', ambientColor: '#6ab07a', ambientIntensity: 1.25, directionalColor: '#e8ffd0', directionalIntensity: 2.15, hemisphereIntensity: 0.6, toneMappingExposure: 1.5, fogTileColor: '#132a18' },
  volcanic: { background: '#1e0d0a', ambientColor: '#d2683a', ambientIntensity: 2.9, directionalColor: '#ff9a4a', directionalIntensity: 5.6, hemisphereIntensity: 1.5, toneMappingExposure: 1.45, fogTileColor: '#241c1a', tileAlbedoGain: 1.6 },
  frozen: { background: '#141c26', ambientColor: '#a8c8e0', ambientIntensity: 1.55, directionalColor: '#e8f4ff', directionalIntensity: 2.4, hemisphereIntensity: 0.8, toneMappingExposure: 1.4, fogTileColor: '#1e2833' },
  hive: { background: '#1c1710', ambientColor: '#c8a86a', ambientIntensity: 2.2, directionalColor: '#ffd89a', directionalIntensity: 3.9, hemisphereIntensity: 1.0, toneMappingExposure: 1.6, fogTileColor: '#241d14' },
  generic: { background: '#12121c', ambientColor: '#9a9ab0', ambientIntensity: 1.5, directionalColor: '#f2f2ff', directionalIntensity: 2.76, hemisphereIntensity: 0.72, toneMappingExposure: 1.5, fogTileColor: '#1a1a26' },
};

const DEFAULT_ENVIRONMENT_EXTRA: Partial<SceneEnvironment> = THEME_ENVIRONMENT_EXTRA.generic;

/**
 * 线性雾的近/远端（世界单位）
 *
 * 原表挂的是 `fogDensity`，但渲染层用的是 `<TresFog>`（线性雾，参数是 color/near/far），
 * 指数密度从来没被消费过 —— 死配置比没配置更坏，因为改它看不出差别还会以为生效了。
 * 改成常量把口径说清楚：远景消融由 near/far 控制，低画质档整体关雾走 `QualityPreset.fog`。
 */
export const SCENE_FOG_NEAR = 18;
export const SCENE_FOG_FAR = 64;

/** 由 AreaTheme 解析场景环境（纯函数，无副作用，可直接单测） */
export function resolveEnvironment(theme: AreaTheme): SceneEnvironment {
  const extra = THEME_ENVIRONMENT_EXTRA[theme.theme] ?? DEFAULT_ENVIRONMENT_EXTRA;
  return {
    theme: theme.theme,
    background: extra.background ?? '#12121c',
    fogColor: extra.background ?? '#12121c',
    ambientColor: extra.ambientColor ?? '#9a9ab0',
    ambientIntensity: extra.ambientIntensity ?? 1.5,
    directionalColor: extra.directionalColor ?? '#f2f2ff',
    directionalIntensity: extra.directionalIntensity ?? 2.76,
    hemisphereIntensity: extra.hemisphereIntensity ?? 0.72,
    toneMappingExposure: extra.toneMappingExposure ?? 1.5,
    surfaceColor: theme.surface,
    wallColor: theme.wallTone,
    fogTileColor: extra.fogTileColor ?? '#1a1a26',
    tileAlbedoGain: Math.max(1, extra.tileAlbedoGain ?? 1),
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
