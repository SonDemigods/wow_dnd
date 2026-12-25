/**
 * @fileoverview 3D 依赖隔离的自动化收口（验收清单 6.4）
 * @description 清单 6.4 的原判据有两句：three + TresJS 独立 chunk；**任何 2D 侧文件不得
 *   import `@/components/three` 桶文件或场景 `.vue`**（LQ-24）。这两句都能静态判定，因此这里
 *   不读 `dist/`（构建产物不进仓库、也不该让单测依赖构建时序），而是把判据落到源码 + 构建配置：
 *
 *   1. **桶文件红线**：全仓库（含 3D 侧自身）都不得 import `components/three` 的 `index.ts`，
 *      连 `import type` 也不算 —— 桶文件一旦被人依赖，"只取一个函数"就会把整个 three 链拖进宿主
 *      chunk，LQ-24 立论消失。
 *   2. **场景 `.vue` 只能动态引入**：2D 侧解析到 `src/components/three/**` 下的 `.vue` 必须是
 *      `import()`（懒加载），出现静态 `from` 即失败。这条是"首屏新增 0KB"的可执行表达。
 *   3. **2D 侧静态 import 白名单**：只允许 `composables/useRenderMode`（档位决策）与
 *      `registry/ModelRegistry`（名字→模板解析）两个值入口，其余一律拒绝。
 *   4. **业务层零渲染层依赖**：`src/modules/**` 连白名单都不许用（渲染层读 Store，不反向）。
 *   5. **裸包红线**：2D 侧任何文件（含动态 import）不得出现 `three` / `three/*` / `@tresjs/*`。
 *   6. **白名单闭包不含 three**：白名单两个入口沿静态 import 链可达的全部文件里，不得有任何文件
 *      再 import three 系包，也不得出现 `.vue`（防止日后有人往 registry 里塞一个 three import，
 *      把 2D chunk 重新污染而单文件守卫看不出来）。
 *   7. **分包配置在位**：`vite.config.ts` 的 manualChunks 必须仍把 `three` + `@tresjs/core`
 *      单独打成 `vendor-three`；根 `index.html` 不得预加载 three 相关资源。
 *
 *   每条守卫都先断言"扫描集合非空 / 预期引用确实存在"，避免扫了个空集合自证通过。
 * @test components/three/renderIsolation
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(HERE, '../../../src');
const REPO_ROOT = resolve(HERE, '../../../');
const THREE_ROOT = join(SRC_ROOT, 'components', 'three');

/** 引用形态：静态 from / 动态 import() / 纯类型 from / 副作用 import */
type SpecKind = 'static' | 'dynamic' | 'type' | 'sideEffect';
interface Spec {
  spec: string;
  kind: SpecKind;
}

/** 粗粒度去注释：`@module components/three/...` 这类注释里出现的目录名不能被当成引用 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\n)\s*\/\/[^\n]*/g, '$1');
}

/** 抽取一个文件里的全部模块引用（静态 from / export-from / 动态 import / 副作用 import） */
function extractSpecifiers(text: string): Spec[] {
  const code = stripComments(text);
  const out: Spec[] = [];
  const reFrom = /(?:^|\n)[ \t]*(import|export)\s+([^;]*?)\s*from[ \t]*['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = reFrom.exec(code))) {
    const clause = (m[2] ?? '').trim();
    // `import type { X } from` / `export type { X } from` 编译期擦除，不产生运行时依赖；
    // 混合写法（`import { type A, B }`）按最严的 static 处理
    out.push({ spec: m[3] as string, kind: /^type[\s{]/.test(clause) ? 'type' : 'static' });
  }
  const reDynamic = /\bimport[ \t]*\([ \t]*['"]([^'"]+)['"][ \t]*\)/g;
  while ((m = reDynamic.exec(code))) {
    out.push({ spec: m[1] as string, kind: 'dynamic' });
  }
  const reSideEffect = /(?:^|\n)[ \t]*import[ \t]*['"]([^'"]+)['"]/g;
  while ((m = reSideEffect.exec(code))) {
    out.push({ spec: m[1] as string, kind: 'sideEffect' });
  }
  return out;
}

/** 递归列出目录下的 .ts / .vue（跳过声明文件与测试脚手架） */
function listSources(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSources(child));
    else if (/\.(ts|vue)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) out.push(child);
  }
  return out.sort();
}

const ALL_SOURCES = listSources(SRC_ROOT);
const isUnder = (file: string, root: string): boolean => {
  const rel = relative(root, file);
  return rel.length > 0 && !rel.startsWith('..') && !rel.startsWith(sep);
};
const THREE_SOURCES = ALL_SOURCES.filter(p => isUnder(p, THREE_ROOT));
/** 「2D 侧」= 渲染层之外的全部源码 */
const NON_3D_SOURCES = ALL_SOURCES.filter(p => !isUnder(p, THREE_ROOT));

const read = (file: string): string => readFileSync(file, 'utf8');
/** 相对仓库根的短路径，失败信息里定位用 */
const rel = (file: string): string => relative(REPO_ROOT, file).split(sep).join('/');

/** 把 import 说明符解析为仓库内绝对路径；裸包 / 解析不到返回 null */
function resolveLocal(spec: string, fromFile: string): string | null {
  const bare = spec.startsWith('@/')
    ? join(SRC_ROOT, spec.slice(2))
    : spec.startsWith('.')
      ? resolve(dirname(fromFile), spec)
      : null;
  if (!bare) return null;
  for (const candidate of [bare, `${bare}.ts`, `${bare}.vue`, join(bare, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** three 系裸包判定（含 GLTFLoader / DRACOLoader 这些 examples 子路径） */
const isThreePackage = (spec: string): boolean =>
  spec === 'three' || spec.startsWith('three/') || spec.startsWith('@tresjs');

/** 2D 侧允许的值导入入口（新增需同步更新清单 6.4 与本章说明） */
const ALLOWED_3D_IMPORTS = [
  join(THREE_ROOT, 'composables', 'useRenderMode.ts'),
  join(THREE_ROOT, 'registry', 'ModelRegistry.ts'),
];
/** 渲染层场景入口（宿主必须动态引入，同时用于「引用确实存在」的自证） */
const SCENE_ENTRIES = ['CombatStage3D.vue', 'ExplorationScene3D.vue', 'ModelViewer.vue'];

/** 一条违规记录：谁、以什么形态、引了什么 */
interface Violation {
  file: string;
  spec: string;
  kind: SpecKind;
}

/** 收集 2D 侧对渲染层的全部静态引用（含白名单，由调用方按 allowed 过滤） */
function collectStaticThreeRefs(files: string[]): Array<Violation & { target: string }> {
  const out: Array<Violation & { target: string }> = [];
  for (const file of files) {
    for (const item of extractSpecifiers(read(file))) {
      if (item.kind === 'dynamic' || item.kind === 'type') continue;
      const target = resolveLocal(item.spec, file);
      if (!target || !isUnder(target, THREE_ROOT)) continue;
      out.push({ file, spec: item.spec, kind: item.kind, target });
    }
  }
  return out;
}

describe('3D 依赖隔离：2D 侧不依赖渲染层（清单 6.4）', () => {
  // 全仓库源码扫描是 IO + 逐文件解析，随源码文件增长已逼近默认 5s 上限，
  // 这里给扫描类用例统一放宽（纯超时阈值，不放宽任何断言）
  const SCAN_TIMEOUT = 30_000;

  it('扫描集合非空（守卫不能扫一个空集合自证通过）', () => {
    expect(THREE_SOURCES.length).toBeGreaterThan(10);
    expect(NON_3D_SOURCES.length).toBeGreaterThan(100);
    expect(existsSync(join(THREE_ROOT, 'index.ts'))).toBe(true);
  });

  it('全仓库没有任何文件 import 渲染层桶文件（含 3D 侧自身）', () => {
    const offenders: string[] = [];
    for (const file of ALL_SOURCES) {
      for (const item of extractSpecifiers(read(file))) {
        const target = resolveLocal(item.spec, file);
        if (target && resolve(target) === resolve(THREE_ROOT, 'index.ts')) {
          offenders.push(`${rel(file)} → ${item.spec} (${item.kind})`);
        }
      }
    }
    expect(offenders).toEqual([]);
  }, SCAN_TIMEOUT);

  it('2D 侧对渲染层的静态 import 只在两个白名单入口内', () => {
    const refs = collectStaticThreeRefs(NON_3D_SOURCES);
    // 先自证白名单确实被人用着，否则本条会因为"没人引用任何东西"而空转
    const used = new Set(refs.map(v => v.target));
    for (const allowed of ALLOWED_3D_IMPORTS) {
      expect(used.has(allowed), `白名单入口 ${rel(allowed)} 应至少被一处使用`).toBe(true);
    }
    const outside = refs
      .filter(v => !ALLOWED_3D_IMPORTS.includes(v.target))
      .map(v => `${rel(v.file)} → ${v.spec} (${v.kind})`);
    expect(outside).toEqual([]);
  }, SCAN_TIMEOUT);

  it('渲染层场景 .vue 在 2D 侧只以动态 import 出现（首屏新增 0KB 的静态判据）', () => {
    const staticSceneRefs: string[] = [];
    const dynamicSceneRefs = new Set<string>();
    for (const file of NON_3D_SOURCES) {
      for (const item of extractSpecifiers(read(file))) {
        const target = resolveLocal(item.spec, file);
        if (!target || !isUnder(target, THREE_ROOT) || !target.endsWith('.vue')) continue;
        const name = target.split(sep).pop() as string;
        if (item.kind === 'dynamic') dynamicSceneRefs.add(name);
        else staticSceneRefs.push(`${rel(file)} → ${item.spec} (${item.kind})`);
      }
    }
    expect(staticSceneRefs).toEqual([]);
    for (const entry of SCENE_ENTRIES) {
      expect(dynamicSceneRefs.has(entry), `场景入口 ${entry} 应至少被一处动态引入`).toBe(true);
    }
  }, SCAN_TIMEOUT);

  it('业务层（src/modules/**）对渲染层零依赖', () => {
    const moduleFiles = NON_3D_SOURCES.filter(p => isUnder(p, join(SRC_ROOT, 'modules')));
    expect(moduleFiles.length).toBeGreaterThan(20);
    expect(collectStaticThreeRefs(moduleFiles).map(v => `${rel(v.file)} → ${v.spec}`)).toEqual([]);
    for (const file of moduleFiles) {
      for (const item of extractSpecifiers(read(file))) {
        expect(
          isUnder(resolveLocal(item.spec, file) ?? '', THREE_ROOT),
          `${rel(file)} 不得引用渲染层：${item.spec}`,
        ).toBe(false);
      }
    }
  }, SCAN_TIMEOUT);

  it('2D 侧任何文件都不得直接引入 three / @tresjs（含动态 import）', () => {
    const offenders: string[] = [];
    for (const file of NON_3D_SOURCES) {
      for (const item of extractSpecifiers(read(file))) {
        if (isThreePackage(item.spec)) offenders.push(`${rel(file)} → ${item.spec} (${item.kind})`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('3D 依赖隔离：白名单入口的静态闭包干净（清单 6.4）', () => {
  /** 沿静态 from 链（不含动态 import）遍历白名单入口可达的全部仓库内文件 */
  function closureOf(entries: string[]): { files: Set<string>; bare: Set<string> } {
    const files = new Set<string>();
    const bare = new Set<string>();
    const queue = [...entries];
    while (queue.length) {
      const file = queue.pop() as string;
      if (files.has(file)) continue;
      files.add(file);
      for (const item of extractSpecifiers(read(file))) {
        if (item.kind === 'dynamic' || item.kind === 'type') continue;
        const target = resolveLocal(item.spec, file);
        if (!target) {
          if (!item.spec.startsWith('@/') && !item.spec.startsWith('.')) bare.add(item.spec);
          continue;
        }
        queue.push(target);
      }
    }
    return { files, bare };
  }

  const closure = closureOf(ALLOWED_3D_IMPORTS);

  it('闭包确实展开到了预期文件（遍历没断在上游）', () => {
    const names = [...closure.files].map(p => p.split(sep).pop() as string);
    for (const expected of ['ModelRegistry.ts', 'parts.ts', 'stylePresets.ts', 'useRenderMode.ts']) {
      expect(names, `闭包应包含 ${expected}`).toContain(expected);
    }
    expect(names.some(n => n === 'index.ts')).toBe(true);
  });

  it('闭包内没有任何文件引入 three 系包', () => {
    expect([...closure.bare].filter(isThreePackage)).toEqual([]);
    const offenders: string[] = [];
    for (const file of closure.files) {
      for (const item of extractSpecifiers(read(file))) {
        if (isThreePackage(item.spec)) offenders.push(`${rel(file)} → ${item.spec} (${item.kind})`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('闭包内不含任何 .vue（档位决策与模型解析都是纯逻辑）', () => {
    expect([...closure.files].filter(p => p.endsWith('.vue')).map(rel)).toEqual([]);
  });
});

describe('3D 依赖隔离：分包与预加载配置在位（清单 6.4 / 6.3）', () => {
  const viteConfig = read(join(REPO_ROOT, 'vite.config.ts'));
  const entryHtml = read(join(REPO_ROOT, 'index.html'));

  it('manualChunks 仍把 three + TresJS 单独打成 vendor-three', () => {
    expect(viteConfig).toContain("'vendor-three': ['three', '@tresjs/core']");
  });

  it('根 index.html 不预加载任何 3D 资源（3D 链全部懒加载）', () => {
    expect(entryHtml).not.toMatch(/three|tresjs|draco/i);
  });
});
