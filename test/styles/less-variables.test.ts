/**
 * @fileoverview 组件样式 Less 变量守卫
 *
 * 背景：`vite.config.ts` 的 `css.preprocessorOptions.less.additionalData` 只把
 * `variables.less` 与 `mixins.less` 注入每个 SFC 样式块，因此**只有这两个文件里的
 * 变量**能在组件里裸用。历史上 `@font-small`（NetGridMirrorPopup / NetCombatMirrorPopup /
 * NetRoomPopup 共 18 处）与 `@font-tiny`（三个联机弹窗 + ExplorationView 共 5 处）从未在
 * 任何 Less 源里定义过 —— 它们不是笔误的"近似名"就是凭感觉造的 token。
 *
 * 这类缺陷的代价与它的隐蔽程度完全不成比例：Less 编译期直接抛
 * `variable @font-tiny is undefined`，被引该样式的 SFC **整块编译失败**，dev 下表现为
 * 异步组件加载失败（界面显示"加载失败"），而 `pnpm test` 与 `pnpm lint` 全都看不见 ——
 * 单测走 jsdom 不跑预处理器，ESLint 不解析 Less 语义，只有 `vite build` 才会撞上。
 *
 * 这里把"组件样式里引用的每个 Less 变量都有定义"固化成用例（读源码用 node:fs，
 * 与 test/source-encoding.test.ts 同法），让它在测试阶段就被拦下。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';

const SRC_ROOT = resolve(process.cwd(), 'src');
/** 唯一被注入的全局样式源，与 vite.config.ts 的 additionalData 保持一致 */
const GLOBAL_STYLE_FILES = ['styles/variables.less', 'styles/mixins.less'];

/**
 * Less / CSS 的 `@` 前缀关键字与 at-rule：它们不是变量，扫描时整体排除。
 * 注释里的 JSDoc 标签（@fileoverview 等）由"先剥注释"处理，不走这张表。
 */
const AT_RULE_TOKENS = new Set([
  'media', 'keyframes', 'import', 'font-face', 'supports', 'charset', 'page',
  'viewport', 'counter-style', 'property', 'container', 'layer', 'namespace',
]);

/** Less `each(@list, { ... })` 的隐式循环参数名，用到 each 时按存在处理 */
const EACH_IMPLICIT_TOKENS = ['v', 'k', 'index', 'key', 'value', 'i'];

/** 匹配 `@name` 变量引用：名字允许字母数字与 -_，排除 `@123` 这类非标识符 */
const VAR_REF_RE = /@([A-Za-z][A-Za-z0-9_-]*)/g;
/** 匹配 `@name:` 形式的变量定义（含缩进） */
const VAR_DEF_RE = /^\s*@([A-Za-z0-9_-]+)\s*:/gm;
/** 匹配 mixin 定义的形参：`.name(@a, @b: 1)` / `#ns.name(@a)` */
const MIXIN_PARAM_RE = /[.#]?[\w-]+\s*\(([^)]*)\)\s*\{/g;

/** 去掉块注释与行注释，避免注释里的 @media / @fileoverview 造成误报 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** 递归收集 src 下所有 .vue 组件（返回相对 src 的路径，便于失败信息定位） */
function collectVueFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectVueFiles(full, acc);
    else if (extname(entry) === '.vue') acc.push(full.slice(SRC_ROOT.length + 1).replace(/\\/g, '/'));
  }
  return acc;
}

/** 读取全局变量集合（两个注入源里的 `@name:` 定义） */
function collectGlobalDefs(): Set<string> {
  const defs = new Set<string>();
  for (const rel of GLOBAL_STYLE_FILES) {
    const txt = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
    for (const m of txt.matchAll(VAR_DEF_RE)) defs.add(m[1]);
  }
  return defs;
}

/** 收集单个样式块内的局部定义：本块变量与 mixin 形参 */
function collectLocalDefs(block: string): Set<string> {
  const local = new Set<string>();
  for (const m of block.matchAll(VAR_DEF_RE)) local.add(m[1]);
  for (const m of block.matchAll(MIXIN_PARAM_RE)) {
    for (const part of m[1].split(',')) {
      const pm = part.trim().match(/^@([A-Za-z0-9_-]+)/);
      if (pm) local.add(pm[1]);
    }
  }
  // 用了 each 才放开隐式循环参数名，避免把拼错的普通变量一并放过
  if (/\beach\s*\(/.test(block)) for (const t of EACH_IMPLICIT_TOKENS) local.add(t);
  return local;
}

/** 找出一个组件里引用了但未定义的 Less 变量，返回 `路径:行号 @名称` 列表 */
function findUndefinedVars(relPath: string, raw: string, globals: Set<string>): string[] {
  const offenders: string[] = [];
  const seen = new Set<string>();
  for (const blockMatch of raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    const content = blockMatch[1];
    const blockStart = blockMatch.index ?? 0;
    const clean = stripComments(content);
    const local = collectLocalDefs(clean);
    // 用剥离注释后的文本重扫，索引即对齐 clean 自身，行号按「块起始行 + 块内行」还原
    const blockStartLine = raw.slice(0, blockStart).split('\n').length - 1;
    for (const m of clean.matchAll(VAR_REF_RE)) {
      const name = m[1];
      if (AT_RULE_TOKENS.has(name) || globals.has(name) || local.has(name)) continue;
      const key = `${relPath}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const line = blockStartLine + clean.slice(0, m.index).split('\n').length;
      offenders.push(`${relPath}:${line} @${name}`);
    }
  }
  return offenders;
}

describe('组件样式不得引用未定义的 Less 变量', () => {
  const globals = collectGlobalDefs();
  const files = collectVueFiles(SRC_ROOT);

  it('注入源存在且确实定义了变量（防止 additionalData 路径写错导致门禁空转）', () => {
    expect(globals.size).toBeGreaterThan(50);
    // 抽几个必然存在的锚点，确认读取的就是那份 token 表
    for (const anchor of ['font-sm', 'font-2xs', 'spacing-lg', 'accent-color', 'primary-bg']) {
      expect(globals.has(anchor), `缺少锚点变量 @${anchor}`).toBe(true);
    }
  });

  it('src 下组件文件被真正扫到', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('所有 <style> 块引用的 Less 变量都在注入源或本块内有定义', () => {
    const offenders: string[] = [];
    for (const rel of files) {
      const raw = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
      offenders.push(...findUndefinedVars(rel, raw, globals));
    }
    // 失败信息直接给出「文件:行 @变量」，不必再去复现构建
    expect(offenders, `未定义的 Less 变量：\n${offenders.join('\n')}`).toEqual([]);
  });
});
