/**
 * @fileoverview 3D 场景环境与画质预设测试（3D 化改造 D1/D4）
 * @description 保证区域氛围参数有确定的单一来源（2D 侧 AreaTheme），且每个主题都有 3D 环境增量；
 *   同时锁住三档画质的降级方向（低档必须是高档的子集式弱化，不能出现低档反而更重）。
 */

import { describe, it, expect } from 'vitest';
import {
  RENDER_QUALITY_PRESETS,
  normalizeQuality,
  qualityPreset,
  resolveEnvironment,
  resolveEnvironmentByArea,
} from '@/components/three/registry/stylePresets';
import { AREA_THEME_MAP, DEFAULT_AREA_THEME } from '@/config/exploration';

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

describe('resolveEnvironment 区域环境', () => {
  it('地面与墙体色直接沿用 AreaTheme（配色单源，不另立一份）', () => {
    const env = resolveEnvironment(DEFAULT_AREA_THEME);
    expect(env.surfaceColor).toBe(DEFAULT_AREA_THEME.surface);
    expect(env.wallColor).toBe(DEFAULT_AREA_THEME.wallTone);
    expect(env.vignette).toBe(DEFAULT_AREA_THEME.vignette);
  });

  it('未识别主题回退 generic 增量而不是产出 undefined', () => {
    const env = resolveEnvironment({ theme: 'not_a_theme', surface: '#111111', wallTone: '#222222', vignette: 0.2 });
    expect(env.theme).toBe('not_a_theme');
    expect(env.background).toMatch(COLOR_RE);
    expect(env.fogTileColor).toMatch(COLOR_RE);
    expect(env.ambientIntensity).toBeGreaterThan(0);
    expect(env.directionalIntensity).toBeGreaterThan(0);
    expect(env.fogDensity).toBeGreaterThan(0);
  });

  it('全部已配置区域都能解析出合法环境参数', () => {
    for (const [areaId, theme] of Object.entries(AREA_THEME_MAP)) {
      const env = resolveEnvironmentByArea(areaId);
      expect(env.surfaceColor, `${areaId} 地面色`).toBe(theme.surface);
      expect(env.fogColor).toMatch(COLOR_RE);
      expect(env.ambientColor).toMatch(COLOR_RE);
      expect(env.directionalColor).toMatch(COLOR_RE);
      expect(env.fogDensity).toBeGreaterThanOrEqual(0);
    }
  });

  it('未知区域与空区域都落到默认主题', () => {
    expect(resolveEnvironmentByArea('no_such_area').theme).toBe(DEFAULT_AREA_THEME.theme);
    expect(resolveEnvironmentByArea(null).theme).toBe(DEFAULT_AREA_THEME.theme);
    expect(resolveEnvironmentByArea(undefined).theme).toBe(DEFAULT_AREA_THEME.theme);
  });
});

describe('画质档位', () => {
  it('非法值归一化为 medium', () => {
    for (const bad of ['ultra', '', 'AUTO', undefined, null]) {
      expect(normalizeQuality(bad as string | null | undefined)).toBe('medium');
    }
    expect(normalizeQuality('high')).toBe('high');
    expect(normalizeQuality('low')).toBe('low');
  });

  it('取预设时非法值同样落回 medium', () => {
    expect(qualityPreset('bogus')).toBe(RENDER_QUALITY_PRESETS.medium);
    expect(qualityPreset('low')).toBe(RENDER_QUALITY_PRESETS.low);
  });

  it('降级方向单调：像素比 / 可视格子 / 特效开关逐级减弱', () => {
    const { high, medium, low } = RENDER_QUALITY_PRESETS;
    expect(high.maxPixelRatio).toBeGreaterThan(medium.maxPixelRatio);
    expect(medium.maxPixelRatio).toBeGreaterThanOrEqual(low.maxPixelRatio);
    expect(high.maxVisibleTiles).toBeGreaterThan(medium.maxVisibleTiles);
    expect(medium.maxVisibleTiles).toBeGreaterThan(low.maxVisibleTiles);
    expect(high.shadows).toBe(true);
    expect(medium.shadows).toBe(false);
    expect(low.fog).toBe(false);
    expect(low.decorations).toBe(false);
  });

  it('像素比上限不超过 2（防高倍屏把片元量推到不可接受）', () => {
    for (const preset of Object.values(RENDER_QUALITY_PRESETS)) {
      expect(preset.maxPixelRatio).toBeLessThanOrEqual(2);
      expect(preset.maxPixelRatio).toBeGreaterThanOrEqual(1);
    }
  });
});
