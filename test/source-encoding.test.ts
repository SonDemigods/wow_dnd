/**
 * @fileoverview 源码文件编码守卫（P18-030）
 *
 * 背景：src/data/config_classes.ts 首行曾累积 **4 个** U+FEFF（BOM）—— 单个可解释为编辑器
 * 一次性写入，累积 4 个说明每次工具/脚本改写该文件都在开头**追加**而非复用 BOM，属会持续增长
 * 的模式。后果有二：`eslint src test` 唯一的 error（1:1 no-irregular-whitespace）使 lint
 * 门禁无法作为「0 error」判据；BOM 位于模块最前，任何按原文拼接配置或做字节级校验的脚本
 * 都会带上不可见字符。
 *
 * 这里把「源码一律无 BOM」固化成用例（读源码用 node:fs，与 test/main.test.ts 同法），
 * 让回归在测试阶段就被拦下，而不必等 lint 门禁 —— 扫描时发现 config_factions.ts 也带
 * 1 个前导 BOM：单个 BOM 被 ESLint 的词法层吞掉（故 4 个才报 error、1 个静默通过），
 * lint 门禁对这类文件其实是瞎的，只有本用例能稳定拦下。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';

/** U+FEFF：用转义写死，避免测试文件自身带上不可见字符 */
const BOM = '\uFEFF';
const SRC_ROOT = resolve(process.cwd(), 'src');

/** 递归收集 src 下所有 .ts / .vue 源文件（返回相对 src 的路径，便于失败信息定位） */
function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectSourceFiles(full, acc);
    } else if (extname(entry) === '.ts' || extname(entry) === '.vue') {
      acc.push(full.slice(SRC_ROOT.length + 1).replace(/\\/g, '/'));
    }
  }
  return acc;
}

describe('源码文件不得含 BOM（P18-030）', () => {
  const files = collectSourceFiles(SRC_ROOT);

  it('src 下源文件非空', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('全部源文件以无 BOM 的 UTF-8 落盘', () => {
    const offenders = files.filter(rel => readFileSync(resolve(SRC_ROOT, rel), 'utf-8').includes(BOM));
    expect(offenders).toEqual([]);
  });

  it('曾带 BOM 的配置数据文件首行以文件注释起始，不含任何不可见字符', () => {
    for (const rel of ['data/config_classes.ts', 'data/config_factions.ts']) {
      expect(readFileSync(resolve(SRC_ROOT, rel), 'utf-8').startsWith('/**'), rel).toBe(true);
    }
  });
});
