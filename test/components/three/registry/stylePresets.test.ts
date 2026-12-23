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
  COMBAT_STAGE_ENV,
  RENDER_QUALITY_PRESETS,
  SCENE_FILL_DIRECTION,
  SCENE_FOG_FAR,
  SCENE_FOG_NEAR,
  SCENE_LAVA_DIRECTION,
  WALL_AO_BAND,
  WALL_AO_DEPTH,
  WALL_AO_LIFT,
  WALL_TONE_FINE_JITTER,
  WALL_TONE_JITTER,
  WALL_TONE_LEVELS,
  decorCellHit,
  normalizeQuality,
  wallAoCurve,
  qualityPreset,
  resolveEnvironment,
  resolveEnvironmentByArea,
  type SceneEnvironment,
} from '@/components/three/registry/stylePresets';
import { resolveModel } from '@/components/three/registry/ModelRegistry';
import { createSceneStatics, createWallGeometry, createWallSideGeometry } from '@/components/three/primitives/sceneObjects';
import type { ModelPart } from '@/components/three/registry/model-types';
import { MAX_STAGE_GRIT } from '@/components/three/composables/useCombatStage';
import { TILE_SIZE, WALL_HEIGHT, WALL_THICKNESS } from '@/components/three/composables/useExplorationScene';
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

/** 展开配方部件树（只数顶层等于没数） */
function flattenParts(parts: ModelPart[]): ModelPart[] {
  return parts.flatMap(p => [p, ...(p.children ? flattenParts(p.children) : [])]);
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

  it('每个主题的光照三件套与曝光都不低于真机达标水位', () => {
    for (const env of THEMES) {
      expect(env.ambientIntensity, `${env.theme} 环境光`).toBeGreaterThanOrEqual(1.2);
      expect(env.directionalIntensity, `${env.theme} 主平行光`).toBeGreaterThanOrEqual(2.1);
      expect(env.hemisphereIntensity, `${env.theme} 半球光`).toBeGreaterThanOrEqual(0.55);
      expect(env.toneMappingExposure, `${env.theme} 曝光`).toBeGreaterThanOrEqual(1.3);
    }
  });

  it('总光量不低于已验证可用的最低水位（最暗的一档是 jungle）', () => {
    for (const env of THEMES) {
      expect(lightBudget(env), `${env.theme} 总光量`).toBeGreaterThanOrEqual(3.9);
    }
  });

  it('主平行光仍是主导，画面保住受光面 / 背光面的立体感', () => {
    for (const env of THEMES) {
      expect(env.directionalIntensity, `${env.theme} 主次要强于环境光`).toBeGreaterThan(env.ambientIntensity);
    }
  });

  it('地面反照率增益只准提亮，且只开放给实测过不了关的近黑反照率主题', () => {
    // 逐主题真机取证（见验收清单）：只有腐化区与火山在把光强堆到发灰之前仍不达标，
    // 才动用这个杠杆。其余主题必须保持 1 —— 否则它会变成第二个"万能调光旋钮"，
    // 把 AreaTheme 的配色语义整体洗白，而那是本模块明令禁止的第二份配色。
    for (const env of THEMES) {
      expect(env.tileAlbedoGain, `${env.theme} 反照率增益`).toBeGreaterThanOrEqual(1);
    }
    const boosted = THEMES.filter(e => e.tileAlbedoGain > 1).map(e => e.theme).sort();
    expect(boosted).toEqual(['corrupt', 'volcanic']);
  });

  /**
   * 氛围承载物钉死
   *
   * 原计划在这里钉"光量明暗次序（corrupt / hive 最暗）"，但逐主题真机取证把它**推翻了**：
   * 近黑反照率的腐化区要看得清就必须比草原给更多的光，按光量排序反而排到了最亮档，
   * 而画面看起来依然是全游戏最压抑的区域（中心窗亮度 65.6 对比平原 106.7、
   * 全画幅 30.8 对比 53.4）。决定观感明暗的是**底色、暗角、光色色相**这三样，不是光量数值，
   * 所以钉这三样才防得住"为了亮度把氛围洗掉"。
   *
   * 例外说明（2026-12-09 第四批）：火山的 `ambientColor` / `directionalColor` 从 `#d2683a`@2.9 /
   * `#ff9a4a`@5.6 改成 `#c8a48f`@2.2 / `#ffe0c0`@3.0。这不是"为了亮度刷白" —— 那条被禁的路是
   * 用光色换亮度；这里是把"氛围"与"照明"拆开：照明交给转白的主光，氛围交给一盏独立的低角度
   * 熔岩暖光（`lavaColor` / `lavaIntensity`）。真机数值：非背景红蓝差 −38%、蓝通道 +49%，
   * 而亮度与分离度**同时上升**，所以不存在拿氛围换亮度的交易。改的是分工，不是把橙删掉。
   */
  it('氛围靠底色 / 暗角 / 光色色相承载，三者逐主题钉死不得刷白', () => {
    const MOOD_BASELINE: Record<string, { background: string; ambientColor: string; directionalColor: string; vignette: number }> = {
      forest: { background: '#16241a', ambientColor: '#8fbf7a', directionalColor: '#fff2d0', vignette: 0.3 },
      coast: { background: '#0e1c26', ambientColor: '#7fb0c8', directionalColor: '#dff0ff', vignette: 0.4 },
      wasteland: { background: '#241a10', ambientColor: '#d2a878', directionalColor: '#ffd9a0', vignette: 0.4 },
      mountain: { background: '#1a1a20', ambientColor: '#a8a8b8', directionalColor: '#f0f0ff', vignette: 0.45 },
      corrupt: { background: '#140f1c', ambientColor: '#8a6aa8', directionalColor: '#c8a0ff', vignette: 0.6 },
      plains: { background: '#1c2416', ambientColor: '#b8c890', directionalColor: '#fff6d8', vignette: 0.3 },
      jungle: { background: '#0d1f12', ambientColor: '#6ab07a', directionalColor: '#e8ffd0', vignette: 0.45 },
      volcanic: { background: '#1e0d0a', ambientColor: '#c8a48f', directionalColor: '#ffe0c0', vignette: 0.7 },
      frozen: { background: '#141c26', ambientColor: '#a8c8e0', directionalColor: '#e8f4ff', vignette: 0.6 },
      hive: { background: '#1c1710', ambientColor: '#c8a86a', directionalColor: '#ffd89a', vignette: 0.65 },
      generic: { background: '#12121c', ambientColor: '#9a9ab0', directionalColor: '#f2f2ff', vignette: 0.4 },
    };
    for (const env of THEMES) {
      const base = MOOD_BASELINE[env.theme];
      expect(base, `${env.theme} 不在氛围基线表里（新增主题要连同真机取证一起补）`).toBeTruthy();
      expect(env.background, `${env.theme} 背景色`).toBe(base.background);
      expect(env.ambientColor, `${env.theme} 环境光色`).toBe(base.ambientColor);
      expect(env.directionalColor, `${env.theme} 主平行光色`).toBe(base.directionalColor);
      expect(env.vignette, `${env.theme} 暗角`).toBe(base.vignette);
    }
  });
});

/**
 * 火山主题地面 / 墙体配色分离（2026-12-09）
 *
 * 真机取证：原先三个火山区域的地面与墙体同为暗红（#3a1510 / #5a2a1a），色相相同、亮度比只有 1.8，
 * 在 3D 档糊成一片分不清哪是地哪是墙；把光强和反照率往上堆只会两者一起抬，分离度不动、
 * 过曝先超标。分离靠的是**色相 + 亮度双差**，所以把地面改成覆灰的冷灰玄武、墙体改成被熔岩照亮的暖色亮岩。
 * 真机复测（同区域 3 张独立随机图）：满图 p90−p25 从 44.7~46.4 抬到 83.4，亮度标准差从 31.9~35.5
 * 抬到 41.0~42.4，中心窗亮度 68.9~78.5 → 87.4~101.0，覆盖率 19.8~25.7 → 25.4~25.6。
 *
 * 顺带把"二维档抄了第二份配色"这件事钉住：ExplorationView.vue 的 .theme-{name} CSS 是手抄的
 * 第二份十六进制，只靠人肉对齐必然漂移（改前三处已经不一致 —— 二维把三个火山区域统一显示成
 * burning_steppes 那一套，三维则逐区域取值）。这里用"必须能在配置表里找到同值"双向卡住。
 */
describe('火山主题配色分离与二维抄本同步', () => {
  const VIEW_SRC_PATH = resolve(HERE, '../../../../src/components/ExplorationView.vue');
  const VIEW_SRC = readFileSync(VIEW_SRC_PATH, 'utf8');

  const hex = (v: string): [number, number, number] => [
    parseInt(v.slice(1, 3), 16),
    parseInt(v.slice(3, 5), 16),
    parseInt(v.slice(5, 7), 16),
  ];
  const lum = ([r, g, b]: [number, number, number]): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  /** 暖度：红减蓝。大于 0 偏暖，小于 0 偏冷 */
  const warm = (c: [number, number, number]): number => c[0] - c[2];

  const VOLCANIC_AREAS = ['burning_steppes', 'searing_gorge', 'hyjal'];

  it('火山地面偏冷、墙体偏暖且明显更亮（防再配成同色相暗红）', () => {
    for (const id of VOLCANIC_AREAS) {
      const theme = AREA_THEME_MAP[id];
      expect(theme, `${id} 必须存在`).toBeTruthy();
      expect(theme.theme, `${id} 必须属于火山主题`).toBe('volcanic');
      const surface = hex(theme.surface);
      const wall = hex(theme.wallTone);
      // 红色由灯光（熔岩辉光）给，不许画在几何体上：地面不能明显偏暖
      expect(warm(surface), `${id} 地面红蓝差`).toBeLessThanOrEqual(12);
      // 墙体要被熔岩照亮：明显偏暖
      expect(warm(wall), `${id} 墙体红蓝差`).toBeGreaterThanOrEqual(40);
      // 分离主要靠亮度差，同亮度同色相就是糊成一片
      expect(lum(wall) / lum(surface), `${id} 墙体/地面亮度比`).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('二维档 .theme-* 的底色抄本必须能在 AreaTheme 配置里找到同值（防两处各自漂移）', () => {
    const candidates = new Map<string, Set<string>>();
    for (const theme of [...Object.values(AREA_THEME_MAP), DEFAULT_AREA_THEME]) {
      if (!candidates.has(theme.theme)) candidates.set(theme.theme, new Set());
      candidates.get(theme.theme)!.add(theme.surface.toLowerCase());
      candidates.get(theme.theme)!.add(theme.wallTone.toLowerCase());
    }
    const blocks = [...VIEW_SRC.matchAll(/\.theme-([a-z]+)\s*\{[^}]*\}/g)];
    // 11 个主题一个都不能漏（漏了等于这条守卫对空集合成立）
    expect(blocks.length).toBeGreaterThanOrEqual(11);
    for (const block of blocks) {
      const themeName = block[1];
      const surface = block[0].match(/--tile-surface:\s*(#[0-9a-fA-F]{6})/)?.[1];
      const wall = block[0].match(/--wall-tone:\s*(#[0-9a-fA-F]{6})/)?.[1];
      expect(surface, `theme-${themeName} 缺 --tile-surface`).toBeTruthy();
      expect(wall, `theme-${themeName} 缺 --wall-tone`).toBeTruthy();
      const pool = candidates.get(themeName);
      expect(pool, `theme-${themeName} 在 AreaTheme 里没有任何区域`).toBeTruthy();
      expect(pool!.has(surface!.toLowerCase()), `theme-${themeName} 的 --tile-surface ${surface} 已与 AreaTheme 脱钩`).toBe(true);
      expect(pool!.has(wall!.toLowerCase()), `theme-${themeName} 的 --wall-tone ${wall} 已与 AreaTheme 脱钩`).toBe(true);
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
    // 补光与熔岩辉光两盏主题专属灯：断线就等于配了个永远不亮的旋钮
    expect(sceneVue).toMatch(/:position="SCENE_FILL_DIRECTION"/);
    expect(sceneVue).toMatch(/:color="env\.fillColor"/);
    expect(sceneVue).toMatch(/:intensity="env\.fillIntensity"/);
    expect(sceneVue).toMatch(/:position="SCENE_LAVA_DIRECTION"/);
    expect(sceneVue).toMatch(/:color="env\.lavaColor"/);
    expect(sceneVue).toMatch(/:intensity="env\.lavaIntensity"/);
    expect(sceneVue).toMatch(/import\s*\{[^}]*SCENE_FILL_DIRECTION[^}]*SCENE_LAVA_DIRECTION[^}]*\}\s*from\s*'\.\/registry\/stylePresets'/);
  });

  it('两盏主题专属灯默认关死，且只有真机量出问题的主题可以打开', () => {
    const envs = allThemeEnvironments();
    for (const env of envs) {
      expect(env.fillIntensity, `${env.theme} 补光强度`).toBeGreaterThanOrEqual(0);
      expect(env.lavaIntensity, `${env.theme} 熔岩强度`).toBeGreaterThanOrEqual(0);
    }
    // 冷色补光：目前只有火山被量出"灯光里没有蓝"
    const filled = envs.filter(e => e.fillIntensity > 0).map(e => e.theme).sort();
    expect(filled).toEqual(['volcanic']);
    // 熔岩辉光：只有火山该有暖橙掠射光
    const lavas = envs.filter(e => e.lavaIntensity > 0).map(e => e.theme).sort();
    expect(lavas).toEqual(['volcanic']);
    // 开了就必须看得出来：真机量过 lavaIntensity 2.4 在画面上**毫无作用**（截图与 0 无法区分），
    // 属于"配了等于没配"的空转旋钮 —— 与 fogDensity 同一类，禁止再次出现。
    for (const env of envs) {
      if (env.lavaIntensity > 0) expect(env.lavaIntensity, `${env.theme} 熔岩灯开了就得看得出来`).toBeGreaterThanOrEqual(4);
      if (env.fillIntensity > 0) expect(env.fillIntensity, `${env.theme} 补光同理`).toBeGreaterThanOrEqual(2);
    }
    // 打开的这两盏必须真的带颜色，否则强度给再大也是黑的
    for (const env of envs) {
      if (env.fillIntensity > 0) expect(env.fillColor, `${env.theme} 补光色`).toMatch(COLOR_RE);
      if (env.lavaIntensity > 0) expect(env.lavaColor, `${env.theme} 熔岩色`).toMatch(COLOR_RE);
    }
  });

  it('熔岩灯必须是低角度掠射（从高处打就又是一盏把一切染橙的主光）', () => {
    const [, ly] = SCENE_LAVA_DIRECTION;
    // 仰角要明显低于主平行光（模板里主光是 [10, 16, 8]），否则暖光又会盖满顶面
    expect(ly).toBeGreaterThanOrEqual(0);
    expect(ly).toBeLessThanOrEqual(3);
    // 但也不能从地下往上打，那会把地面整体染色
    const horiz = Math.hypot(SCENE_LAVA_DIRECTION[0], SCENE_LAVA_DIRECTION[2]);
    expect(horiz, '熔岩灯必须以水平分量为主').toBeGreaterThan(ly * 3);
    // 冷色补光取主光的对侧，两盏灯不能挤在同一边互相冲平
    const [fx] = SCENE_FILL_DIRECTION;
    expect(Math.sign(fx)).toBe(-Math.sign(SCENE_LAVA_DIRECTION[0]));
    expect(SCENE_FILL_DIRECTION[1]).toBeLessThanOrEqual(6);
  });

  it('暖色掠射不得正对相机可见的那对长侧面（第十一批：R 单通道削顶把墙面压成一片炽橙）', () => {
    // 沿 Z 摆放的两场用 `createWallSideGeometry`（薄轴 X、长轴 Z）⇒ 那两面长侧面的法线是 ±X，
    // 正是远景机位正对、占画面主导的那两面（面积是顶面的 6 倍）。
    // 量**建出来的几何的厚度方向**，不读源码正则 —— 第十五批就是因为源码正则把
    // `BoxGeometry(WALL_THICKNESS, WALL_HEIGHT, TILE_SIZE)` 写死，加了高度分段参数后整条线误红。
    const sideParams = createWallSideGeometry().parameters as unknown as { width: number; height: number; depth: number };
    expect(sideParams.width, '沿 Z 摆放的墙段必须是薄 X').toBe(WALL_THICKNESS);
    expect(sideParams.depth, '沿 Z 摆放的墙段必须是长 Z').toBe(TILE_SIZE);
    expect(sideParams.height, '沿 Z 摆放的墙段高度取墙体高度').toBe(WALL_HEIGHT);

    const [lx, , lz] = SCENE_LAVA_DIRECTION;
    const axial = Math.abs(lx) / Math.hypot(lx, lz);
    // 真机两条实测水位（五盏灯全开、该场单独可见）：
    //   方位系数 0.796（旧值 [8,1.1,-6]）→ ±X 两场亮度跨度只有 3.6 / 5.4，R≥245 占 2.53% / 19.4%
    //   方位系数 0.206（现值 [2,1.1,-9.5]）→ 跨度回到 25.7 / 23.3，R≥245 归零，彩度仍 151.8
    // 0.35 卡在两档之间；它同时挡住"顺手把暖光挪回正对相机的面上"这种回归。
    expect(axial, '暖光对 ±X 长侧面的入射余弦（相机正对的那两面）').toBeLessThanOrEqual(0.35);
  });

  it('上面那条跨度不许靠"把墙体压成暗棕"或"把暖光强度调没"来换（K6 两条否决线）', () => {
    // 跨度是 p90 − p10，把整体压暗也能"拉开"它 —— 所以按真机水位把墙体反照率钉住。
    // volcanic 的 wallTone 实测 #7e4a30 → 均值 82.7 / 彩度 78；"压成暗棕"作弊形如 #5a3420
    // （均值 58 / 彩度 58）会同时撞下面两条线。
    const tone = AREA_THEME_MAP.burning_steppes.wallTone;
    const [tr, tg, tb] = [1, 3, 5].map(i => parseInt(tone.slice(i, i + 2), 16));
    expect((tr + tg + tb) / 3, `${tone} 墙体反照率均值`).toBeGreaterThanOrEqual(72);
    expect(Math.max(tr, tg, tb) - Math.min(tr, tg, tb), `${tone} 墙体反照率彩度`).toBeGreaterThanOrEqual(60);

    // 强度路线是错药：真机把 lavaIntensity 从 6.5 降到 5.0 / 4.0 / 3.0 全都不达标，降到 2.0 才勉强
    // 够跨度，却把地面彩度从 33.8 洗到 25.6（牺牲氛围换跨度），且本身撞 `≥ 4` 那条既有守卫。
    const volcanic = allThemeEnvironments().find(e => e.theme === 'volcanic');
    expect(volcanic, '缺 volcanic 主题环境').toBeTruthy();
    expect(volcanic!.lavaIntensity, '暖光强度不许被当成本批跨度的调节旋钮').toBeGreaterThanOrEqual(6);
    expect(volcanic!.tileAlbedoGain, '地面反照率增益是本批"无拆东墙补西墙"检查的固定项').toBe(1.2);
  });

  it('墙段几何出厂就带墙根 AO 顶点色（面内层次的唯一来源，量真函数而不是读源码）', () => {
    // 第十一批留下的负面：一整面墙从上到下是同一个常量色，实测归一化面内梯度只有 ±0.013，
    // 且关掉五盏灯中的任意一盏它都不动 ⇒ 平面盒体 + 纯方向光的几何必然，层次必须自己画进去。
    for (const [name, geo] of [['createWallGeometry', createWallGeometry()], ['createWallSideGeometry', createWallSideGeometry()]] as const) {
      const color = geo.getAttribute('color');
      const position = geo.getAttribute('position');
      expect(color, `${name} 必须自带 color 顶点属性（wallMaterial 已开 vertexColors，缺了就渲成黑色）`).toBeTruthy();
      expect(color.count, `${name} 顶点色数量必须与顶点数一致`).toBe(position.count);

      let bottom = Infinity;
      let top = -Infinity;
      let sum = 0;
      for (let i = 0; i < position.count; i++) {
        const v = color.getX(i);
        sum += v;
        if (position.getY(i) < 0) bottom = Math.min(bottom, v);
        else top = Math.max(top, v);
      }
      // 方向：墙根必须更暗（反了就是"把墙顶刷暗冒充层次"）
      expect(bottom, `${name} 墙根必须比墙顶暗`).toBeLessThan(top);
      expect(bottom / top, `${name} 墙根/墙顶比`).toBeLessThanOrEqual(0.85);
      // 不许拿"整体变暗"换层次：顶部必须仍被提到 1 以上，且顶点色均值不得塌下去
      expect(top, `${name} 墙顶必须仍被提亮（LIFT 不许被删）`).toBeGreaterThanOrEqual(1.05);
      expect(sum / position.count, `${name} 顶点色均值（实测满图零亮度损失的对应量）`).toBeGreaterThanOrEqual(0.92);
    }
    // K5 确定性：同一工厂函数连建两次必须逐字节相同（墙色不许随重建而变）
    const a = createWallGeometry().getAttribute('color').array as Float32Array;
    const b = createWallGeometry().getAttribute('color').array as Float32Array;
    expect(Array.from(b)).toEqual(Array.from(a));
  });

  /**
   * 墙根 AO 的守卫：**必须量建出来的几何**，不能只量常量。
   *
   * 第十二~十四批那一版只断言 `WALL_AO_BAND ∈ (0, 0.5]`，而墙几何是默认分段（`heightSegments = 1`）
   * 的 `BoxGeometry` ⇒ 竖直方向只有 t=0、t=1 两排顶点，`t < BAND` 只在墙根那一排命中，**BAND 渲不出
   * 任何东西**，那条断言守的是一个死常量（尺子取的就是被守卫的量本身 —— 自证式假守卫）。真机
   * `__b15vtx` 实测：`segs [1,1,1] / vcount 24 / distinctT 2`，渲出来是一根整面高的线性斜坡 0.75→1.14。
   *
   * 现在下面这些量全部来自 `createWallGeometry()` / `createWallSideGeometry()` 真正产出的几何。
   * 变异验证（能打死才叫守卫）：把分段数改回 1 → 第 3 条红；把剖面写成全高线性 → 第 4、5 条红。
   */
  type AoGeometry = {
    getAttribute: (name: string) => { count: number; getY: (i: number) => number; array: ArrayLike<number> };
    parameters?: { heightSegments?: number };
  };
  function aoProfileOf(geometry: AoGeometry) {
    const position = geometry.getAttribute('position');
    const color = geometry.getAttribute('color');
    const half = WALL_HEIGHT / 2;
    const pts: { t: number; v: number }[] = [];
    for (let i = 0; i < position.count; i++) {
      const t = Math.min(1, Math.max(0, (position.getY(i) + half) / WALL_HEIGHT));
      pts.push({ t, v: color.array[i * 3] });
    }
    return pts;
  }

  it('墙根 AO 真的被几何表达出来（分段 + 顶点色剖面），而不是只写了三个常量', () => {
    // 参数带宽（带端来自真机扫描，见 stylePresets 注释）：BAND 过半等价于"整面墙一起压暗"，
    // 那一版 grad / colRel 全达标但画面成暗红褐、满图均值掉 25%，被 @5 截图抓住后撤掉。
    expect(WALL_AO_BAND, '受影响底部高度占比不得过半，否则不是墙根遮蔽而是整面压暗').toBeGreaterThan(0);
    expect(WALL_AO_BAND).toBeLessThanOrEqual(0.5);
    expect(WALL_AO_DEPTH, '墙根压暗比例').toBeGreaterThanOrEqual(0.1);
    expect(WALL_AO_DEPTH).toBeLessThanOrEqual(0.45);
    expect(WALL_AO_LIFT, '墙顶提亮上限（配平底部压暗、保住整体亮度）').toBeGreaterThanOrEqual(0.05);
    expect(WALL_AO_LIFT).toBeLessThanOrEqual(0.3);

    const pairs: Array<[string, AoGeometry]> = [
      ['沿 X', createWallGeometry() as unknown as AoGeometry],
      ['沿 Z', createWallSideGeometry() as unknown as AoGeometry]
    ];
    for (const [label, geometry] of pairs) {
      const pts = aoProfileOf(geometry);
      const ts = Array.from(new Set(pts.map((p) => p.t))).sort((a, b) => a - b);
      const at = (t: number) => pts.find((p) => Math.abs(p.t - t) < 1e-6)!.v;

      // 1) 几何必须沿高度分段，否则下面全是空话
      expect(geometry.parameters?.heightSegments ?? 0, `${label}墙几何必须沿高度分段`).toBeGreaterThanOrEqual(2);
      // 2) 真实存在的 t 取值必须够多（一根线性斜坡只要 2 个）
      expect(ts.length, `${label}墙几何的顶点高度档数太少，压不出"只压底部"的形状`).toBeGreaterThanOrEqual(5);
      // 3) 决定性的一条：必须存在落在 (0, BAND) **内部**的顶点，否则 BAND 渲不出来
      expect(ts.some((t) => t > 0 && t < WALL_AO_BAND), `${label}墙几何在 (0, BAND) 内没有顶点 ⇒ WALL_AO_BAND 是死常量`).toBe(true);
      // 4) 墙根顶点色 = 1 − DEPTH；BAND 以上的顶点色必须已经回到 1 之上（只随 LIFT 提亮）
      expect(at(0), `${label}墙墙根顶点色`).toBeCloseTo(1 - WALL_AO_DEPTH, 2);
      for (const p of pts) {
        if (p.t < WALL_AO_BAND) continue;
        expect(p.v, `${label}墙 BAND 以上的顶点色不该还在压暗区（t=${p.t}）`).toBeGreaterThanOrEqual(1 - 0.02);
        expect(p.v, `${label}墙 BAND 以上的顶点色超出 LIFT 上限（t=${p.t}）`).toBeLessThanOrEqual(1 + WALL_AO_LIFT + 0.02);
      }
      // 5) 底部那段必须明显比上段陡 —— 全高线性（第十二~十四批的实际状态）在这里斜率比是 1
      const tIn = Math.max(...ts.filter((t) => t > 0 && t < WALL_AO_BAND));
      const tOut = Math.min(...ts.filter((t) => t >= WALL_AO_BAND));
      const slopeBelow = (at(tIn) - at(0)) / tIn;
      const slopeAbove = (at(1) - at(tOut)) / (1 - tOut);
      expect(slopeBelow, `${label}墙底部段斜率必须明显陡于上段，否则 BAND 形同不存在（全高线性）`).toBeGreaterThanOrEqual(slopeAbove * 2);
      // 6) 单调不回头：顶点色随高度不得下降（下降就是横向条带断层）
      for (let i = 1; i < ts.length; i++) {
        expect(at(ts[i]), `${label}墙顶点色在 t=${ts[i]} 处随高度下降`).toBeGreaterThanOrEqual(at(ts[i - 1]) - 1e-6);
      }
      // 7) 暗部必须**贴地**，而不是沿 BAND 匀速回亮（第十六批新增的那一维）。
      //    在 BAND 内最低那一排顶点上，"沿 AO 量程回升的比例"必须明显低于"它在高度上的比例"；
      //    线性剖面两者**恰好相等**（回升比例 = s），所以这一条能打死"把剖面换回线性"。
      //    ⚠ 如实记：这条的判别力取决于最低那排内顶点落在 BAND 的哪个位置（s 越接近 1 余量越小），
      //    真正无条件兜住线性的是下面直接量 `wallAoCurve` 的那条。
      const sIn = tIn / WALL_AO_BAND;
      const recover = (at(tIn) - at(0)) / WALL_AO_DEPTH;
      expect(recover, `${label}墙在 t=${tIn.toFixed(4)}（BAND 内 ${(sIn * 100).toFixed(1)}%）处已回升 ${(recover * 100).toFixed(1)}%，暗部没有贴地（线性剖面在此处恰好回升 ${(sIn * 100).toFixed(1)}%）`).toBeLessThanOrEqual(0.75 * sIn);
    }

    // 接上去没人用等于没配：材质必须开 vertexColors，且两份墙几何都要过一遍 AO 上色
    const statics = codeOnly(readFileSync(join(THREE_SRC, 'primitives/sceneObjects.ts'), 'utf8'));
    expect(statics).toMatch(/wallMaterial[\s\S]*?vertexColors:\s*true/);
    expect(statics.match(/paintWallRootAO\(new THREE\.BoxGeometry/g) ?? [], '两份墙几何都要自带 AO').toHaveLength(2);
    expect(statics).toMatch(/setAttribute\('color',\s*new THREE\.BufferAttribute/);
    // 分段数必须**真的传进构造函数**：只在 stylePresets 里定义、BoxGeometry 不接这个参数，就是死常量
    expect(statics.match(/new THREE\.BoxGeometry\([^)]*WALL_AO_SEGMENTS[^)]*\)/g) ?? [], '两份墙几何都要把高度分段传进 BoxGeometry').toHaveLength(2);
    // 确定性纪律：AO 只由顶点 y 坐标算出，与地图 / 帧 / 随机数无关 —— 同一几何每次渲出的墙必须同色。
    // （`propItems` / `stageProps` 是 computed，那里用 Math.random 会让画面每帧闪，同一坑不许再踩。）
    const aoBody = statics.match(/function paintWallRootAO[\s\S]*?geometry\.setAttribute\('color'/);
    expect(aoBody, '找不到 paintWallRootAO').toBeTruthy();
    expect(aoBody![0], '墙根 AO 不得使用随机数（必须纯由顶点高度决定，否则同一张地图每次渲出的墙不一样）').not.toMatch(/Math\.random/);
    // 曲线必须**真的被调用**：只在预设表里定义、上色时不用，就是第二个死常量
    expect(statics, 'paintWallRootAO 没有消费 wallAoCurve（剖面形状改了也不会生效）').toMatch(/wallAoCurve\s*\(/);
  });

  /**
   * 墙根 AO 的**剖面形状**守卫（第十六批）
   *
   * 为什么上面那组几何断言不够：它们全是形状**类**的（分段够多、BAND 内有顶点、底部比上段陡、
   * 单调不降），把剖面从 `s²` 换回 `s` 它们**一条都不会红** —— 而这一批比出来的正是这一维：
   * 真机同会话消融里 `s²` 的四场 `grad` 比线性高 +0.022 ~ +0.037，√s 低 0.022~0.027，
   * smoothstep 低 0.003~0.004。守卫打不死的变化，等于允许下一个人把它悄悄删掉。
   */
  it('墙根 AO 的剖面是"暗部贴地"的凹形，不是匀速斜坡', () => {
    expect(wallAoCurve(0), 's=0（贴地）必须压到最深').toBe(0);
    expect(wallAoCurve(1), 's=1（BAND 顶）必须完全不压，否则 BAND 以上会出现第二道接缝').toBe(1);
    let prev = -Infinity;
    for (let i = 0; i <= 20; i++) {
      const s = i / 20;
      const v = wallAoCurve(s);
      expect(v, `wallAoCurve(${s.toFixed(2)}) 越出 [0,1]（>1 会把墙渲得比无 AO 还亮）`).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(v, `wallAoCurve 在 s=${s.toFixed(2)} 处不单调（剖面上回去就在墙上画出横向条带）`).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    // 凹形的两条硬线：走到 BAND 的一半 / 四分之一高度，沿量程最多只能回升 35% / 15%。
    // 本批扫过的四种剖面在这里全部分层：s² = 0.25 / 0.0625（过），s = 0.50 / 0.25（红），
    // √s = 0.71 / 0.50（红），smoothstep = 0.50 / 0.0625（中点红）。
    expect(wallAoCurve(0.5), '剖面在中点回升过多 ⇒ 暗部被抬离地面，渲出来是下半截 uniformly 发灰而不是接触阴影').toBeLessThanOrEqual(0.35);
    expect(wallAoCurve(0.25), '剖面在 1/4 高度就回升过多 ⇒ 最贴地那一小段的最暗值被抹平（smoothstep 当初的失败方式）').toBeLessThanOrEqual(0.15);
  });

  /**
   * 造一份够用的实例场输入（矩阵平移分量按半格错开，保证逐实例哈希的输入互不相同）。
   * 墙段中心本来就落在格子边界（±0.5）上，所以这里也用半格步长，与 `buildInstanceFields` 同口径。
   */
  function wallMatrixSet(count: number): Float32Array {
    const m = new Float32Array(Math.max(1, count) * 16);
    for (let i = 0; i < count; i++) {
      const o = i * 16;
      m[o] = 1; m[o + 5] = 1; m[o + 10] = 1; m[o + 15] = 1;
      m[o + 12] = i * 0.5;
      m[o + 13] = 0.36;
      m[o + 14] = (i % 7) * 0.5;
    }
    return m;
  }

  /** 按真机同一份参数建一次静态对象（守卫量的是"出厂就长什么样"，不是源码里写了什么） */
  function buildStaticsTwins() {
    const shared = {
      groundMatrices: wallMatrixSet(20), groundCount: 20,
      fogMatrices: wallMatrixSet(0), fogCount: 0,
      wallTopMatrices: wallMatrixSet(12), wallTopCount: 12,
      wallLeftMatrices: wallMatrixSet(13), wallLeftCount: 13,
      wallRightMatrices: wallMatrixSet(10), wallRightCount: 10,
      wallBottomMatrices: wallMatrixSet(10), wallBottomCount: 10,
      surfaceColor: '#332a33',
      fogTileColor: '#1a1a26',
      wallColor: '#7e4a30',
      tileAlbedoGain: 1.2,
      shadows: false,
    } as const;
    return [createSceneStatics({ ...shared }), createSceneStatics({ ...shared })];
  }

  it('四个墙体实例场出厂就带逐实例明暗因子（段间层次的唯一来源，量真函数而不是读源码）', () => {
    // 第十二批如实留下的负面：把每段墙的长侧面面心亮度逐个量出来，十段一排的下边界墙最亮段与最暗段
    // 只差 **0.4%**（ratio 1.004），四场归一化起伏只有 0.0013~0.0171 ⇒ 相邻段之间没有任何差别。
    // 顶点色 AO 管**面内**、灯位管**朝向之间**，段间这一层此前没有任何东西在管。
    const [statics, again] = buildStaticsTwins();
    const WALLS = [
      ['wallTop', statics.wallTop, again.wallTop],
      ['wallLeft', statics.wallLeft, again.wallLeft],
      ['wallRight', statics.wallRight, again.wallRight],
      ['wallBottom', statics.wallBottom, again.wallBottom],
    ] as const;

    for (const [name, mesh, twin] of WALLS) {
      const ic = mesh.instanceColor;
      expect(ic, `${name} 必须带 instanceColor（段间层次的唯一通道）`).toBeTruthy();
      expect(ic!.count, `${name} 逐实例色数量必须等于实例数`).toBe(mesh.count);
      const arr = ic!.array as Float32Array;
      const factors: number[] = [];
      for (let i = 0; i < mesh.count; i++) {
        const r = arr[i * 3];
        expect(arr[i * 3 + 1], `${name} 因子必须是灰度，不许偷偷改色相`).toBe(r);
        expect(arr[i * 3 + 2], `${name} 因子必须是灰度，不许偷偷改色相`).toBe(r);
        factors.push(r);
      }
      // 带端（1 ± 0.15 ± 0.02 再留余量）来自真机扫描，**不取被守卫的常量本身当尺子**：
      // 越过下界 = 开始读成"把墙压暗造层次"，越过上界 = 逐块跳色（反向对照那档棋盘就是这个观感）。
      expect(Math.min(...factors), `${name} 最暗因子（越界即拿整体压暗换段间起伏）`).toBeGreaterThanOrEqual(0.82 - 1e-4);
      expect(Math.max(...factors), `${name} 最亮因子（越界即逐块跳色）`).toBeLessThanOrEqual(1.18 + 1e-4);
      // 反向哨兵：因子若是"预乘过 material.color"的完整颜色，量级会塌到 0.03 左右 —— 上一批的页内
      // 探针正是这么把这条路线误判成"失败"的（three 会再乘一次材质色 ⇒ color² 平方压暗）。
      const distinct = new Set(factors.map((v) => v.toFixed(4)));
      expect(distinct.size, `${name} 必须真的逐块不同（全场写同一个值等于没做）`).toBeGreaterThanOrEqual(3);
      const mean = factors.reduce((a, v) => a + v, 0) / factors.length;
      expect(mean, `${name} 因子均值（起伏不许是拿整体变暗 / 变亮换来的）`).toBeGreaterThanOrEqual(0.93);
      expect(mean, `${name} 因子均值`).toBeLessThanOrEqual(1.07);
      // 确定性：同一输入连建两次逐字节相同（computed 重建、换图重进都不许换一批墙色）
      expect(Array.from(twin.instanceColor!.array as Float32Array), `${name} 连建两次的因子序列必须逐字节相同`)
        .toEqual(Array.from(arr));
    }

    // 逐实例色只准给墙：地面 / 迷雾各有材质，跟着一起抖就是第二个万能旋钮
    expect(statics.ground.instanceColor, '地面不许带逐实例色').toBeFalsy();
    expect(statics.fogTiles.instanceColor, '迷雾瓦不许带逐实例色').toBeFalsy();
  });

  it('逐实例抖动留在真机标定的带内，且只给墙、只用因子、不写随机数', () => {
    // 带端来自真机扫描（玩家尺度 CSS 像素取样）+ 合成带的可达性预检（`wow_dnd_repro/b14_guard_calib2.js`
    // 把"只换细抖哈希偏移常数"的 121 组**统计等价**实现各跑一遍取最坏值），定线原则是：等价实现不许误红、
    // 退化实现必须红。下面每一条都按这个原则重标过一遍，不再用"看着像界"的数。
    //
    // 三条带必须**自洽**：行为守卫的因子带端是 [0.82, 1.18]（= 1 ± 0.18），而最暗 / 最亮因子的理论极值是
    // 1 ∓ (JITTER + FINE)，所以 `JITTER + FINE <= 0.18` 是这三条带的公共边界。上一版把 JITTER 上界填 0.18、
    // FINE 上界填 0.04，两者相加 0.22 早就把行为带端顶破 —— 守卫自己互相打脸（变异 FINE=0.05 同时打红
    // 静态带和因子带就是证据），所以把自洽式写死在这里。
    expect(WALL_TONE_JITTER + WALL_TONE_FINE_JITTER, '两条幅度之和不得顶破行为守卫的因子带端 1±0.18')
      .toBeLessThanOrEqual(0.18);
    // JITTER 下界 0.12 与相邻对行为线对齐：0.12 是上一批真机实测的"零余量"档（四场最低中位数 0.0503），
    // 再往下合成带的 <10% 占比就破 0.45 那条线（离线实测 0.10 → 0.531、0.08 → 0.735），
    // 带上出现"静态放行、行为打红"的档位说明守卫没标定好。上界 0.16 由上面那条自洽式给出。
    expect(WALL_TONE_JITTER, '低于这个幅度相邻两段还是撞成同色，等于只拧了一下旋钮').toBeGreaterThanOrEqual(0.12);
    expect(WALL_TONE_JITTER, '高于这个幅度读起来是逐块跳色而不是石砌块感（且会顶破行为带端）').toBeLessThanOrEqual(0.16);
    // 档数只放行 3：4 档真机 wall-right 中位数 0.0421 破线、5 档掉回 0.0305~0.0551，
    // 合成带上 4 档的 <10% 占比也到 0.451（贴着行为线）。留一个已知会塌的档位等于没留守卫。
    expect(WALL_TONE_LEVELS, '只这一档真机达标：2 档是两色棋盘，4 / 5 档档间下限不足').toBe(3);
    // 细抖下界是**纯静态**约束（如实记）：0.002 与 0.02 在合成带的任何统计量上都分不出来
    // （中位数 0.1405 vs 0.1409、逐字节相同占比都为 0），所以这一维只能静态钉；行为侧只守
    // "同档相邻不得逐字节相同"那条硬线（见下一条用例的 exactRatio）。
    expect(WALL_TONE_FINE_JITTER, '档内细抖低于此值打不断同档相邻的完全同值（实测 0 ⇒ 同档并成一条无块界的带）')
      .toBeGreaterThanOrEqual(0.01);
    expect(WALL_TONE_FINE_JITTER, '档内细抖高过此值就淹掉"量化保证的档间下限"（且受自洽式约束）').toBeLessThanOrEqual(0.02);

    const statics = codeOnly(readFileSync(join(THREE_SRC, 'primitives/sceneObjects.ts'), 'utf8'));
    // 四场都要上色：少一场就是"三面有层次、一面还是整块挤出板"
    expect(statics.match(/paintWallTone\(makeField\(/g) ?? [], '四个墙体实例场都要上逐实例色').toHaveLength(4);
    // 接上去没人生效等于没接：instanceColor 必须标 needsUpdate
    expect(statics, 'instanceColor 必须标 needsUpdate，否则改了缓冲不生效').toMatch(/instanceColor[\s\S]{0,80}needsUpdate\s*=\s*true/);
    // 哈希必须是确定性的网格哈希（与 decorCellHit 同一条 Math.imul 路线），
    // 不许退化成"实例序号奇偶"那种规则棋盘 —— 反向对照证明棋盘数值上同样达标，肉眼却是机器纹。
    expect(statics, '逐实例因子必须走确定性网格哈希').toMatch(/Math\.imul/);
    // 档内细抖的哈希必须**换输入**（偏移常数）。如实记：把偏移去掉、复用定档哈希，在合成带上与真实现
    // **不可分**（中位数 0.1523 vs 0.1409，各占比与最长连段全都一样），所以这条是**形态约束**
    // —— 防的是"细抖退化成档号的函数"那一类塌法（那种写法同档相邻又逐字节相同，由行为侧的 exactRatio 抓）。
    expect(statics, '档内细抖的哈希必须用偏移过的输入，不许与定档哈希同一个输入')
      .toMatch(/wallToneHash\([^)]*[+-]\s*\d{4,}/);

    const body = statics.match(/function paintWallTone[\s\S]*?mesh\.setColorAt\(i,\s*color\);/);
    expect(body, '找不到 paintWallTone').toBeTruthy();
    const code = body![0];
    // 细抖必须**真的被调用**：写成"档号的函数"时文件里那份偏移哈希还留着（上一条正则照样绿），
    // 但同档相邻又回到逐字节相同 —— 所以形态与行为两侧都要卡（行为侧见下一条的 exactRatio）。
    expect(code, '档内细抖必须真的被调用（退化成档号的函数＝同档相邻又逐字节相同）').toMatch(/wallToneFineHash\(/);
    expect(code, '逐实例因子不得用随机数（同一张地图每次重建必须同一批墙色）').not.toMatch(/Math\.random/);
    expect(code, '因子只能是围绕 1 的灰度，不许预乘 material.color（three 会再乘一次 ⇒ color² 平方压暗）')
      .not.toMatch(/material\.color|multiplyScalar/);
  });

  it('几何相邻的两段墙必须看得出差别（全局 instRel 看不见"相邻撞同色"，第十四批的靶心）', () => {
    // 上一批的连续哈希把**全局**起伏做到了（instRel 0.037~0.043），但按世界 XZ 排好后逐对量相邻段：
    // 相对差中位数只有 0.0308~0.0445、**44%~67% 的相邻对相对差 < 4%**、最差一对 0.0003（左右两段同色），
    // 下边界墙还出现过 3 段连续同色。instRel / ratio / 满图指标对这件事全部瞎 —— 它们是全局量。
    //
    // 线的来源：`wow_dnd_repro/b14_guard_calib2.js` 离线标定。做法是把"只换细抖哈希偏移常数"的
    // 121 组**统计等价**实现各跑一遍取最坏值，再要求每条线同时满足"等价实现不误红 / 退化实现必须红"：
    //   本批实现（10 条带 123 段 / 113 对）  中位数 0.1409、<4% 占比 0.372、<10% 占比 0.372、
    //                                       逐字节相同 0、最长同色连段 4
    //   121 组等价实现的最坏值                中位数 0.1312、<4% 与 <10% 占比 ≤0.372、逐字节相同 0、连段 4
    //   退化端：因子全写 1 → 中位数 0 / 占比 1 / 连段 16；±0.15 交替 → 中位数 0.30 / 占比 0 / 连段 1；
    //           幅度 0.05 → 中位数 0.0464、<4% 0.469、<10% 0.894、连段 6；幅度 0.10 → <10% 0.531；
    //           档数 2 → 中位数 0.0261、<4% 0.549、连段 9；档数 4 → <10% 0.451；档数 5 → <10% 0.540。
    //
    // **被否掉的写法（如实记，别再改回去）**：这一条最早写的是"最长同色连段（相邻相对差 <1%）≤ 2"，
    // 贴"3 段连色就看不出那是三块"的直觉，但 121 组等价实现的 maxRun 分布是 {2:21, 3:87, 4:13} ——
    // 这条线会把 **78%~83% 的等价实现判红**，红不红纯看哈希运气（两个只换偏移常数 / 只把细抖取反的
    // 反向对照都被它打红过）。改成"<5% 记为同色"后同一批等价实现的连段恒为 4，退化端仍拉得开。
    // 一条靠运气绿的线不是守卫，是把抽样波动当成了性质。
    // 真实地图里一条墙带就是 8~16 段，所以按十条带分别统计再合计（早先只量一条 24 段时抽到过
    // 11/23 = 0.478 踩线 —— 抽样波动，不是实现变坏；把线放宽到能容它就是自证式假守卫，所以加样本）。
    const BANDS = [8, 10, 12, 14, 16, 9, 15, 13, 11, 15].map((len, i) => ({ z: i * 7 + 1, len }));
    const total = BANDS.reduce((a, b) => a + b.len, 0);
    const m = new Float32Array(total * 16);
    const ranges: Array<{ from: number; len: number }> = [];
    let w = 0;
    for (const band of BANDS) {
      ranges.push({ from: w, len: band.len });
      for (let i = 0; i < band.len; i++, w++) {
        const o = w * 16;
        m[o] = 1; m[o + 5] = 1; m[o + 10] = 1; m[o + 15] = 1;
        m[o + 12] = i; // 世界 X 每段一格 ⇒ 同一条带内相邻两点间距正好 1.0（真相邻）
        m[o + 13] = 0.36;
        m[o + 14] = band.z;
      }
    }
    const statics = createSceneStatics({
      groundMatrices: m, groundCount: 0,
      fogMatrices: m, fogCount: 0,
      wallTopMatrices: m, wallTopCount: total,
      wallLeftMatrices: m, wallLeftCount: 0,
      wallRightMatrices: m, wallRightCount: 0,
      wallBottomMatrices: m, wallBottomCount: 0,
      surfaceColor: '#332a33',
      fogTileColor: '#1a1a26',
      wallColor: '#7e4a30',
      tileAlbedoGain: 1.2,
      shadows: false,
    });
    const arr = statics.wallTop.instanceColor?.array as Float32Array | undefined;
    expect(arr, '长墙带必须带上逐实例色').toBeTruthy();
    const factorOf = (i: number) => arr![i * 3];

    const rel: number[] = [];
    let identical = 0;
    let maxRun = 1;
    for (const band of ranges) {
      let run = 1;
      for (let i = 1; i < band.len; i++) {
        const a = factorOf(band.from + i - 1);
        const b = factorOf(band.from + i);
        const d = Math.abs(a - b) / ((a + b) / 2);
        rel.push(d);
        if (a === b) identical++;
        // "同色"取相对差 < 5%：档内细抖只有 ±0.02，同档相邻两段的相对差天然落在 4% 以内，
        // 用 <1% 判同色等于只抓"逐字节相同"那一种塌法，还会把结果交给哈希运气（见上方标定）。
        run = d < 0.05 ? run + 1 : 1;
        if (run > maxRun) maxRun = run;
      }
    }
    const sorted = rel.slice().sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length / 2)];
    const below004 = rel.filter((v) => v < 0.04).length;
    const below010 = rel.filter((v) => v < 0.1).length;
    expect(rel.length, '相邻对样本数（样本太少时占比没有意义）').toBeGreaterThanOrEqual(100);
    expect(p50, '相邻两段的相对差中位数（低于此值整条墙读成一条没有块界的挤出带）').toBeGreaterThanOrEqual(0.05);
    expect(below004 / rel.length, '相对差 < 4% 的相邻对占比（同档相邻的占比上限 ≈ 1/档数）').toBeLessThanOrEqual(0.45);
    // 这一条才是"档间下限"：量化保证不同档之间必然差 2·JITTER/(档数−1)，档太密或幅度太小时
    // 掉进 4%~10% 这一段的相邻对会变多（实测 幅度 0.10 → 0.531、4 档 → 0.451、5 档 → 0.540）。
    expect(below010 / rel.length, '相对差 < 10% 的相邻对占比（档间下限塌下来的信号）').toBeLessThanOrEqual(0.45);
    // 档内细抖的硬线：同档相邻**逐字节相同**的占比。健康实现是 0（121 组等价实现全为 0），
    // 去掉细抖 / 把细抖写成档号的函数 ⇒ 这一项直接跳到 1/档数 ≈ 0.33。
    expect(identical / rel.length, '同档相邻逐字节相同的相邻对占比（档内细抖没起作用）').toBeLessThanOrEqual(0.02);
    expect(maxRun, '最长同色连段（相对差 <5% 记为同色；健康实现恒为 4，退化端 6~16）').toBeLessThanOrEqual(5);
    // 反向哨兵：整条不许退化成"两值交替"的规则棋盘 —— 棋盘在数值上更漂亮（实测中位数 0.16~0.20、
    // 连段 1），肉眼却是等间隔的机器拉链，所以这里同时卡"不得是严格二值交替"。
    const allFactors: number[] = [];
    for (let i = 0; i < total; i++) allFactors.push(factorOf(i));
    expect(new Set(allFactors.map((v) => v.toFixed(3))).size, '因子不得退化成两值交替的规则棋盘')
      .toBeGreaterThan(2);
  });

  it('反照率增益真的落在地面 / 墙体 / 迷雾瓦的材质上（透传下去没人用等于没调）', () => {
    const statics = codeOnly(readFileSync(join(THREE_SRC, 'primitives/sceneObjects.ts'), 'utf8'));
    expect(statics).toMatch(/input\.tileAlbedoGain/);
    expect(statics).toMatch(/\.multiplyScalar\(gain\)/);
    // 三类材质都要吃到，漏一个就是"地面亮了墙还是黑的"
    const gains = statics.match(/new THREE\.Color\(input\.(?:surfaceColor|fogTileColor|wallColor)\)\.multiplyScalar\(gain\)/g) ?? [];
    expect(gains).toHaveLength(3);
  });
});

/**
 * 主题装饰层（2026-12-10 火山身份批次）
 *
 * 直接教训：`lavaIntensity` 从 0 扫到 8.5，画面只是"暖砂岩 → 暖桃色砂岩"的连续变色，
 * **没有任何一处真的在发亮** —— 平行光只能给反照率染色，给不出亮部。所以
 * "橙红从岩石里透出来"这件事必须由**自发光几何体**承担，灯只负责把它周围照亮。
 *
 * 下面几条沿用 `fillIntensity` / `lavaIntensity` 那套纪律：默认关死、白名单开放、
 * 开了就必须看得出来、接上去的东西真的能发光。
 */
describe('主题装饰层（贴地自发光氛围道具）', () => {
  const ENVS = allThemeEnvironments();
  const COMPOSABLE_SRC = codeOnly(readFileSync(join(THREE_SRC, 'composables/useExplorationScene3D.ts'), 'utf8'));

  it('只有火山主题铺装饰，其余主题一律为空（不许它变成第二个万能旋钮）', () => {
    const themed = ENVS.filter(e => e.decorProp).map(e => e.theme).sort();
    expect(themed).toEqual(['volcanic']);
    for (const env of ENVS) {
      expect(env.decorDensity, `${env.theme} 密度下界`).toBeGreaterThanOrEqual(0);
      expect(env.decorDensity, `${env.theme} 密度上界`).toBeLessThanOrEqual(1);
      // 没配道具却给密度 = 配了个永远不生效的数字
      if (!env.decorProp) expect(env.decorDensity, `${env.theme} 没有装饰道具，密度必须是 0`).toBe(0);
    }
  });

  it('装饰道具必须已登记、调色板必须有 emissive 槽、且贴地到不会被误读成可交互道具', () => {
    const ids = [...new Set(ENVS.filter(e => e.decorProp).map(e => e.decorProp))];
    expect(ids.length, '装饰层一个主题都没开，下面几条会对空集合成立').toBeGreaterThanOrEqual(1);
    for (const id of ids) {
      const { entry, usedFallback } = resolveModel('prop', id);
      expect(usedFallback, `装饰道具 ${id} 未登记 —— 会在整片空格上铺灰阶占位体`).toBe(false);
      expect(entry.recipe.palette.emissive, `装饰道具 ${id} 调色板没有 emissive 槽：配方写了 emissiveIntensity 也渲不出光`).toBeTruthy();
      expect(entry.recipe.height, `装饰道具 ${id} 立得太高，玩家会误读成"这一格有东西"`).toBeLessThanOrEqual(0.35);
      const emissive = flattenParts(entry.recipe.parts).filter(p => (p.emissiveIntensity ?? 0) > 0);
      expect(emissive.length, `装饰道具 ${id} 只有 ${emissive.length} 个发光件，撑不起"从岩石里透出来"`).toBeGreaterThanOrEqual(4);
      // 发光件必须全部贴地：抬起来的发光件就是第二个营火，语义直接撞车
      for (const p of emissive) {
        expect(p.position?.[1] ?? 0, `装饰道具 ${id} 的发光件离地过高，营火才是竖起来的，岩浆口必须趴着`).toBeLessThanOrEqual(0.2);
      }
      for (const env of ENVS) {
        if (env.decorProp === id) {
          expect(env.decorDensity, `${env.theme} 装饰密度过低，铺了等于没铺`).toBeGreaterThanOrEqual(0.25);
        }
      }
    }
  });

  it('装饰层确实接进了装配层与模板（清单打了标记、装饰件不参与投影）', () => {
    expect(COMPOSABLE_SRC).toMatch(/decorCellHit\(/);
    expect(COMPOSABLE_SRC).toMatch(/decor:\s*true/);
    // 贴地的发光薄片若参与投影，会在自己脚下甩一道黑影 —— 与"在发光"直接矛盾
    const sceneVue = codeOnly(readFileSync(join(THREE_SRC, 'ExplorationScene3D.vue'), 'utf8'));
    expect(sceneVue).toMatch(/:cast-shadow="preset\.shadows && !item\.decor"/);
  });

  it('decorCellHit 是确定性的（computed 重算不许把岩浆口挪位置）', () => {
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 12; x++) {
        expect(decorCellHit(x, y, 0.3)).toBe(decorCellHit(x, y, 0.3));
      }
    }
    expect(decorCellHit(3, 7, 0)).toBe(false);
    expect(decorCellHit(3, 7, 1)).toBe(true);
  });

  it('密度真的是铺设比例：0 不铺、1 全铺、中间档随密度上升且铺得散', () => {
    const hitRate = (density: number): number => {
      let hit = 0;
      for (let y = 0; y < 20; y++) {
        for (let x = 0; x < 20; x++) {
          if (decorCellHit(x, y, density)) hit++;
        }
      }
      return hit / 400;
    };
    expect(hitRate(0)).toBe(0);
    expect(hitRate(1)).toBe(1);
    const sparse = hitRate(0.15);
    const actual = hitRate(0.3);
    expect(sparse, '密度 0.15 却一个都不铺 —— 又是一个空转旋钮').toBeGreaterThan(0);
    expect(actual, '密度加倍命中率没动 —— 哈希退化').toBeGreaterThan(sparse);
    expect(actual).toBeGreaterThanOrEqual(0.18);
    expect(actual).toBeLessThanOrEqual(0.45);
    // 四个象限都要铺到，全挤在一小块说明哈希没散开
    let quadrants = 0;
    for (const [cx, cy] of [[0, 0], [10, 0], [0, 10], [10, 10]] as const) {
      let any = false;
      for (let y = cy; y < cy + 10 && !any; y++) {
        for (let x = cx; x < cx + 10; x++) {
          if (decorCellHit(x, y, 0.3)) {
            any = true;
            break;
          }
        }
      }
      if (any) quadrants++;
    }
    expect(quadrants, '岩浆口全挤在一小块，哈希退化').toBe(4);
  });
});

// ==================== 3D 战斗舞台灯组 ====================

/** 十六进制色的三通道均值（0~255），用来判"近黑色" */
function channelMean(hex: string): number {
  return [1, 3, 5].reduce((acc, i) => acc + Number.parseInt(hex.slice(i, i + 2), 16), 0) / 3;
}

describe('3D 战斗舞台灯组（COMBAT_STAGE_ENV · 真机标定水位）', () => {
  const env = COMBAT_STAGE_ENV;

  it('灯组必须到"两军不再是剪影"的水位（旧值 ambient 0.85 / 主光 1.5 / 半球 0.4 / 曝光 1 已把台上压成黑）', () => {
    expect(env.ambientIntensity, '环境光过弱：真机满图合成亮度只有 13.8 / 255').toBeGreaterThanOrEqual(1.4);
    expect(env.keyIntensity, '主光过弱').toBeGreaterThanOrEqual(2.2);
    expect(env.hemiIntensity, '半球光过弱：地板与背光面全黑').toBeGreaterThanOrEqual(0.7);
    expect(env.toneMappingExposure, '曝光过弱：ACES 暗部会被再压一档').toBeGreaterThanOrEqual(1.2);
    // 空转旋钮纪律：补光配了就得看得出来，低于 2 在台上与不挂无差
    expect(env.fillIntensity, '冷补光强度低于 2 属于空转旋钮 —— 配了看不出来').toBeGreaterThanOrEqual(2);
    expect(env.fillIntensity, '冷补光过强会把冷色糊满全台').toBeLessThanOrEqual(4);
  });

  it('补光必须是冷色、低仰角、且在与主光相反的一侧（全站踩过的坑：灯全暖无蓝）', () => {
    for (const c of [env.ambientColor, env.keyColor, env.fillColor, env.hemiSky, env.hemiGround, env.groundColor, env.clearColor, env.fogColor]) {
      expect(c, `色值 ${c} 不是合法的六位十六进制`).toMatch(COLOR_RE);
    }
    const r = Number.parseInt(env.fillColor.slice(1, 3), 16);
    const b = Number.parseInt(env.fillColor.slice(5, 7), 16);
    expect(b, '补光不是冷色 —— 两盏暖光会把两军一起染黄').toBeGreaterThan(r);
    expect(env.fillPosition[1], '补光仰角过高会与主光抢顶面，冲平受光面与背光面').toBeLessThanOrEqual(5);
    expect(Math.sign(env.fillPosition[0]) * Math.sign(env.keyPosition[0]), '补光必须在主光的对侧').toBeLessThan(0);
  });

  it('地板必须比背景亮到能读出"有一块地台"，雾近端不得吞掉两军', () => {
    // 旧值 #23232f 在 ACES 下与 #0d0d16 背景同黑，整张画面只剩"黑 + 更黑的黑"
    expect(channelMean(env.groundColor), '地台过暗，与背景同黑，等于没有水平面').toBeGreaterThanOrEqual(55);
    expect(
      channelMean(env.groundColor) - channelMean(env.clearColor),
      '地台与背景反差过小，横版舞台读不出地平线',
    ).toBeGreaterThanOrEqual(25);
    // 相机在 z≈5.9、模型在 x=±3.4 → 距相机约 7.2；雾近端小于它就等于给两军罩一层雾
    expect(env.fogNear, '雾近端小于模型距离，两军会被雾吃掉').toBeGreaterThanOrEqual(7.5);
    expect(env.fogFar, '雾远端必须大于近端').toBeGreaterThan(env.fogNear);
  });

  it('灯组必须真的被模板消费（模板里不许再写灯的光色字面量，否则改预设等于改空气）', () => {
    const stage = codeOnly(readFileSync(join(THREE_SRC, 'CombatStage3D.vue'), 'utf8'));
    for (const binding of [
      'stageEnv.ambientIntensity',
      'stageEnv.keyIntensity',
      'stageEnv.fillIntensity',
      'stageEnv.hemiIntensity',
      'stageEnv.toneMappingExposure',
      'stageEnv.groundColor',
      'stageEnv.clearColor',
    ]) {
      expect(stage, `模板没有绑定 ${binding}`).toContain(binding);
    }
    expect(stage, '模板里仍有硬编码的灯光强度字面量').not.toMatch(/:intensity="[\d.]+"/);
    expect(stage, '模板里仍有硬编码的背景色字面量').not.toMatch(/clear-color="#/);
  });
});

// ==================== 战斗舞台身份层 ====================

/** 十六进制色的彩度（最大通道减最小通道，0 = 纯灰） */
function channelSpread(hex: string): number {
  const channels = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
  return Math.max(...channels) - Math.min(...channels);
}

/** 暖冷倾向（红蓝差，正 = 偏暖）。地台类色块只许用它判"分色靠什么" */
function warmth(hex: string): number {
  return Number.parseInt(hex.slice(1, 3), 16) - Number.parseInt(hex.slice(5, 7), 16);
}

describe('3D 战斗舞台身份层（COMBAT_STAGE_ENV · 真机标定水位）', () => {
  const env = COMBAT_STAGE_ENV;

  it('两军阵地靠色相分、不靠把一侧调亮（改前我方 / 敌方窗均值 74.2 与 74.3，红蓝差同为 −46.2）', () => {
    for (const c of [env.deckAllyColor, env.deckFoeColor, env.seamColor]) {
      expect(c, `色值 ${c} 不是合法的六位十六进制`).toMatch(COLOR_RE);
    }
    expect(warmth(env.deckAllyColor), '我方阵地不偏暖 —— 暖砂岩丢了就读不出"己方一侧"').toBeGreaterThanOrEqual(18);
    expect(warmth(env.deckFoeColor), '敌方阵地不偏冷 —— 两侧同色等于没有阵地').toBeLessThanOrEqual(-18);
    // 这一条是上一批踩坑后补的口径：当时把"分离度 +83%"当成成绩，复核发现是把墙刷亮了。
    // 方向光对水平台面的照度左右本来就相同，一旦明度差被拉大，就说明有人又开始调亮一侧。
    expect(
      Math.abs(channelMean(env.deckAllyColor) - channelMean(env.deckFoeColor)),
      '两军阵地明度差过大 —— 分离度又是靠调亮一侧买来的',
    ).toBeLessThanOrEqual(40);
  });

  it('阵地色必须留在"能读出石头、又没刷成漆"的带内（两轮真机各塌一次：卡其地毯 / 灰泥地）', () => {
    for (const [name, hex] of [
      ['我方', env.deckAllyColor],
      ['敌方', env.deckFoeColor],
    ] as const) {
      const mean = channelMean(hex);
      expect(mean, `${name}阵地过暗，与地台同黑等于没铺台`).toBeGreaterThanOrEqual(50);
      expect(mean, `${name}阵地过亮，会读成"地上刷了一块漆"`).toBeLessThanOrEqual(105);
      // #4a4136 那一轮渲成 (86,75,72)，彩度只剩 14 而地台本身是 47 —— 整半边被洗灰
      expect(
        channelSpread(hex),
        `${name}阵地彩度过低（${hex}）—— 会被渲成灰泥地，与地台糊成一片`,
      ).toBeGreaterThanOrEqual(28);
    }
  });

  it('中线接缝读成"嵌在石缝里的金属条"，不是奶黄标漆（首轮 #c08a2e@1.05 渲成 (190,167,105)）', () => {
    expect(channelMean(env.seamColor), '接缝过暗，满图里根本看不见 —— 空转旋钮').toBeGreaterThanOrEqual(75);
    // 上界同样要钉：第一轮 #c08a2e 的通道均值是 125，配上 1.05 的强度在真机上摊成
    // (190,167,105) 的奶黄宽带。只钉下界等于允许"往亮了改"，而奶黄正是从亮侧来的。
    expect(channelMean(env.seamColor), `接缝过亮（${env.seamColor}）—— 会被 ACES 压成奶黄宽带`).toBeLessThanOrEqual(115);
    expect(channelSpread(env.seamColor), '接缝彩度过低会渲成灰白带，读成地面标漆').toBeGreaterThanOrEqual(60);
    expect(env.seamIntensity, '接缝自发光低于 0.45 在满图里看不见 —— 空转旋钮').toBeGreaterThanOrEqual(0.45);
    expect(env.seamIntensity, '接缝自发光高于 1.6 会被 ACES 亮部把三通道一起压进白（奶黄）').toBeLessThanOrEqual(1.6);
  });

  it('碎石数量越过"看得出来"的下限，也不许越过散点网格的容量上限', () => {
    expect(env.gritCount, '碎石低于 4 簇在满图里与不铺无差 —— 空转旋钮').toBeGreaterThanOrEqual(4);
    expect(env.gritCount, '碎石超出散点网格容量，超出的部分永远铺不出来').toBeLessThanOrEqual(MAX_STAGE_GRIT);
  });

  it('身份层参数必须真的被模板消费（不留字面量、两块对峙台不许合并回贯通板）', () => {
    const stage = codeOnly(readFileSync(join(THREE_SRC, 'CombatStage3D.vue'), 'utf8'));
    for (const binding of [
      'stageEnv.deckAllyColor',
      'stageEnv.deckFoeColor',
      'stageEnv.seamColor',
      'stageEnv.seamIntensity',
    ]) {
      expect(stage, `模板没有绑定 ${binding} —— 改预设等于改空气`).toContain(binding);
    }
    expect(stage, '模板里仍有硬编码的接缝自发光强度').not.toMatch(/:emissive-intensity="[\d.]+"/);
    const pads = stage.match(/stageEnv\.deck(?:Ally|Foe)Color/g) ?? [];
    expect(pads.length, '两块对峙台只剩一块 —— 单边调色不叫阵地').toBe(2);
    // 贯通的半平面会画出一条比色差本身更显眼的长直边，真机截图读出来是"地上刷了两块漆"
    expect(stage, '阵营地台又被合并回贯通半平面（应为我方 / 敌方两块独立对峙台）').not.toMatch(/:args="\[11\.2/);
  });
});
