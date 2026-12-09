/**
 * @fileoverview 3D 场景环境与画质预设测试（3D 化改造 D1/D4）
 * @description 保证区域氛围参数有确定的单一来源（2D 侧 AreaTheme），且每个主题都有 3D 环境增量；
 *   同时锁住三档画质的降级方向（低档必须是高档的子集式弱化，不能出现低档反而更重）。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RENDER_QUALITY_PRESETS,
  SCENE_FOG_FAR,
  SCENE_FOG_NEAR,
  normalizeQuality,
  qualityPreset,
  resolveEnvironment,
  resolveEnvironmentByArea,
  type SceneEnvironment,
} from '@/components/three/registry/stylePresets';
import { AREA_THEME_MAP, DEFAULT_AREA_THEME } from '@/config/exploration';

const HERE = dirname(fileURLToPath(import.meta.url));
const THREE_SRC = resolve(HERE, '../../../../src/components/three');

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** 去掉注释（守卫不能把注释里提到的字段名当成消费） */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

/** 渲染层全部源码（排除预设表自身 —— 在表里写一遍字段名不算被消费） */
function renderLayerSource(): string {
  const chunks: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|vue)$/.test(name) && !name.endsWith('stylePresets.ts')) {
        chunks.push(codeOnly(readFileSync(full, 'utf8')));
      }
    }
  };
  walk(THREE_SRC);
  return chunks.join('\n');
}

/** 全部已配置主题的 3D 环境（按主题名去重，同一主题下多个区域共用一份增量；含未配置区域的兜底主题） */
function allThemeEnvironments(): SceneEnvironment[] {
  const byTheme = new Map<string, SceneEnvironment>();
  for (const theme of [...Object.values(AREA_THEME_MAP), DEFAULT_AREA_THEME]) {
    const env = resolveEnvironment(theme);
    if (!byTheme.has(env.theme)) byTheme.set(env.theme, env);
  }
  return [...byTheme.values()];
}

/** 总光量（粗略的环境照度指标，用来比较主题之间的明暗次序） */
function lightBudget(env: SceneEnvironment): number {
  return env.ambientIntensity + env.directionalIntensity + env.hemisphereIntensity;
}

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
    expect(env.hemisphereIntensity).toBeGreaterThan(0);
    expect(env.toneMappingExposure).toBeGreaterThan(0);
  });

  it('全部已配置区域都能解析出合法环境参数', () => {
    for (const [areaId, theme] of Object.entries(AREA_THEME_MAP)) {
      const env = resolveEnvironmentByArea(areaId);
      expect(env.surfaceColor, `${areaId} 地面色`).toBe(theme.surface);
      expect(env.fogColor).toMatch(COLOR_RE);
      expect(env.ambientColor).toMatch(COLOR_RE);
      expect(env.directionalColor).toMatch(COLOR_RE);
      expect(env.toneMappingExposure).toBeGreaterThan(0);
    }
  });

  it('未知区域与空区域都落到默认主题', () => {
    expect(resolveEnvironmentByArea('no_such_area').surfaceColor).toBe(DEFAULT_AREA_THEME.surface);
    expect(resolveEnvironmentByArea(null).surfaceColor).toBe(DEFAULT_AREA_THEME.surface);
    expect(resolveEnvironmentByArea(undefined).surfaceColor).toBe(DEFAULT_AREA_THEME.surface);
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

/**
 * 光照水位与消费闭环（2026-12-09 画面偏暗整改批次）
 *
 * 用户反馈"3D 模型太粗糙"里有一半其实是"太暗"：赤岩谷满图的真机合成亮度只有 30.6/255，
 * 非背景像素 8.3%，90% 的像素压在亮度 35 以下 —— 物件全糊在底色里，配方的细节再多也看不见。
 * 下面这几条把当时量出来的水位钉住，方向是单向的：允许继续调亮，不许再调回暗处。
 */
describe('光照水位（防再次整体调暗）', () => {
  const THEMES = allThemeEnvironments();

  it('覆盖到全部主题（空集合自证：守卫不能对零个主题成立）', () => {
    expect(THEMES.length).toBeGreaterThanOrEqual(11);
  });

  it('每个主题的光照三件套与曝光都不低于可读性下限', () => {
    for (const env of THEMES) {
      expect(env.ambientIntensity, `${env.theme} 环境光`).toBeGreaterThanOrEqual(1.0);
      expect(env.directionalIntensity, `${env.theme} 主平行光`).toBeGreaterThanOrEqual(1.8);
      expect(env.hemisphereIntensity, `${env.theme} 半球光`).toBeGreaterThanOrEqual(0.45);
      expect(env.toneMappingExposure, `${env.theme} 曝光`).toBeGreaterThanOrEqual(1.3);
    }
  });

  it('总光量不低于已验证可用的最低水位（corrupt 是刻意最暗的腐化区）', () => {
    for (const env of THEMES) {
      expect(lightBudget(env), `${env.theme} 总光量`).toBeGreaterThanOrEqual(3.2);
    }
  });

  it('主平行光仍是主导，画面保住受光面 / 背光面的立体感', () => {
    for (const env of THEMES) {
      expect(env.directionalIntensity, `${env.theme} 主次要强于环境光`).toBeGreaterThan(env.ambientIntensity);
    }
  });

  it('明暗次序保住氛围：corrupt / hive 仍是最暗两档，plains / wasteland 在最亮两档', () => {
    const ranked = [...THEMES].sort((a, b) => lightBudget(a) - lightBudget(b));
    expect(ranked.slice(0, 2).map(e => e.theme).sort()).toEqual(['corrupt', 'hive']);
    expect(ranked.slice(-2).map(e => e.theme).sort()).toEqual(['plains', 'wasteland']);
  });

  it('背景色不得比上一版更亮（提亮靠光照，不靠把底色刷白 —— 那会同时吃掉对比度）', () => {
    // 底色是 clear color 也是雾色，抬它会连带抬高分辨率下限、把物件重新埋回去，
    // 所以本条钉住"这一轮没动过配色"。要改配色得先重跑真机亮度取证。
    const BASELINE_BACKGROUND: Record<string, string> = {
      forest: '#16241a',
      coast: '#0e1c26',
      wasteland: '#241a10',
      mountain: '#1a1a20',
      corrupt: '#140f1c',
      plains: '#1c2416',
      jungle: '#0d1f12',
      volcanic: '#1e0d0a',
      frozen: '#141c26',
      hive: '#1c1710',
      generic: '#12121c',
    };
    for (const env of THEMES) {
      expect(env.background, `${env.theme} 背景色`).toBe(BASELINE_BACKGROUND[env.theme]);
    }
  });
});

/**
 * 死配置守卫
 *
 * 直接教训：`SceneEnvironment.fogDensity` 写了 11 个主题的指数雾密度，但渲染层挂的是
 * `<TresFog>`（线性雾，参数是 color / near / far），density 从来没被读过一次 ——
 * 改它画面纹丝不动，却会让人以为调过了。死配置比没配置更坏，这里一次性堵掉整类。
 */
describe('环境字段消费闭环（防死配置）', () => {
  const RENDER_SOURCE = renderLayerSource();

  it('预设表里不再残留从未被消费的 fogDensity', () => {
    const presetSource = codeOnly(readFileSync(join(THREE_SRC, 'registry/stylePresets.ts'), 'utf8'));
    expect(presetSource).not.toMatch(/fogDensity/);
    // 线性雾的近远端必须是实数常量并被模板接走
    expect(SCENE_FOG_NEAR).toBeGreaterThan(0);
    expect(SCENE_FOG_FAR).toBeGreaterThan(SCENE_FOG_NEAR);
    expect(RENDER_SOURCE).toMatch(/SCENE_FOG_NEAR/);
    expect(RENDER_SOURCE).toMatch(/SCENE_FOG_FAR/);
  });

  it('SceneEnvironment 的每个字段都被渲染层真正读到（配了没人接等于没配）', () => {
    const env = resolveEnvironment(DEFAULT_AREA_THEME);
    for (const field of Object.keys(env)) {
      // theme 是显式豁免的诊断字段（真机取证与单测靠它认主题），渲染层确实不消费
      if (field === 'theme') continue;
      const hit = new RegExp(`\\.${field}\\b`).test(RENDER_SOURCE);
      expect(hit, `字段 ${field} 在渲染层无人消费`).toBe(true);
    }
  });

  it('光照与曝光参数确实接进了 TresCanvas / 灯光（模板断了线就等于回到全默认值）', () => {
    const sceneVue = codeOnly(readFileSync(join(THREE_SRC, 'ExplorationScene3D.vue'), 'utf8'));
    expect(sceneVue).toMatch(/:tone-mapping-exposure="env\.toneMappingExposure"/);
    expect(sceneVue).toMatch(/<TresHemisphereLight[^>]*env\.hemisphereIntensity/);
    expect(sceneVue).toMatch(/:intensity="env\.ambientIntensity"/);
    expect(sceneVue).toMatch(/:intensity="env\.directionalIntensity"/);
  });
});
