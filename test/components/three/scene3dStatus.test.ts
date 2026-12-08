/**
 * @fileoverview 3D 分块加载占位与失败出口的自动化收口（验收清单 5.5 / 5.6 / 4.5）
 * @description 清单里这三条原来的取证方法是"弱网 / 断网下截图"，而弱网在自动化里造不出来。
 *   但真正会坏的东西其实是**结构与接线**，都可以静态钉住：占位组件退化成裸文本（既没旋转指示
 *   也没尺寸，300px 高的舞台里塌成一行字）、失败态没有重试出口（用户只能刷新整页）、
 *   某个宿主面板悄悄退回裸"加载中…"、或者占位组件被人顺手 import 了 three 把懒加载打穿
 *   （`Scene3DStatus` 是 2D 宿主面板**静态**引用的，一旦带上 three，three + TresJS 立刻进
 *   2D chunk，D0 的分包前功尽弃）。
 *
 *   项目的组件测试惯例不挂 Vue 组件（全仓无一处 `mount`），因此这里沿用源码守卫的写法：
 *   判据落在模板结构、事件接线、样式下限与挂载点上，而不是渲染快照。
 *
 *   仍然要人工做的部分：弱网下占位出现的**时机观感**（是否及时、有没有闪一下白屏），
 *   以及断网时真实网络错误的表现。
 * @test components/three/scene3dStatus
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../../src');
const STATUS_FILE = join(SRC, 'components/common/Scene3DStatus.vue');
const status = readFileSync(STATUS_FILE, 'utf8');

/** 只取模板段（内含 `<template v-if>` / `v-else` 的闭合标签，必须取最后一个） */
const TEMPLATE = status.slice(status.indexOf('<template>'), status.lastIndexOf('</template>'));
/** 只取样式段 */
const STYLE = status.slice(status.indexOf('<style'), status.length);
/** 去掉注释后的代码行（守卫不能把注释里提到的 API 名当成实现） */
const CODE = status
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !line.trim().startsWith('//'))
  .join('\n');

describe('加载态占位（清单 5.5）', () => {
  it('加载态有旋转指示且对读屏隐藏，文案走可配置 label', () => {
    expect(TEMPLATE).toMatch(/class="status-ring"/);
    expect(TEMPLATE).toMatch(/aria-hidden="true"/);
    expect(TEMPLATE).toMatch(/\{\{\s*label\s*\}\}/);
  });

  it('缺省文案说清"在装什么"，不是裸一句"加载中…"', () => {
    const match = CODE.match(/label:\s*'([^']+)'/);
    expect(match).not.toBeNull();
    const label = match?.[1] ?? '';
    expect(label.length).toBeGreaterThanOrEqual(6);
    expect(label).toMatch(/3D/);
    expect(label).not.toBe('加载中...');
    expect(label).not.toBe('加载中…');
  });

  it('占位不塌陷：铺满宿主给的宽高并带最小高度下限', () => {
    expect(STYLE).toMatch(/width:\s*100%/);
    expect(STYLE).toMatch(/height:\s*100%/);
    expect(STYLE).toMatch(/min-height:\s*\d+px/);
  });

  it('旋转动画真的接在指示元素上（不是只写了一份没人用的 keyframes）', () => {
    const keyframe = STYLE.match(/@keyframes\s+([a-z0-9-]+)\s*\{/i)?.[1];
    expect(keyframe).toBeTruthy();
    expect(STYLE).toContain(`animation: ${keyframe}`);
  });
});

describe('失败态出口（清单 5.6）', () => {
  it('失败态给出可点的重试按钮，点击真的调 retry', () => {
    expect(TEMPLATE).toMatch(/class="status-retry"/);
    expect(TEMPLATE).toMatch(/@click="onRetry"/);
    expect(TEMPLATE).toContain('重新加载');
    expect(CODE).toMatch(/function onRetry\(\)[\s\S]*props\.retry\?\.\(\)/);
  });

  it('重试按钮挂在 canRetry 门禁上：宿主没给 retry 就不摆假按钮', () => {
    expect(TEMPLATE).toMatch(/v-if="canRetry"/);
    expect(CODE).toMatch(/canRetry[\s\S]*typeof props\.retry === 'function'/);
  });

  it('失败态给出"切回 2D"的降级指引，而不是一句死文案', () => {
    expect(TEMPLATE).toContain('系统设置');
    expect(TEMPLATE).toContain('2D');
    // 顺带钉住"不影响玩法与数值"这个承诺口径，免得日后写成吓人的措辞
    expect(TEMPLATE).toMatch(/数值/);
  });

  it('失败态与加载态互斥（有 error 就不该还在转圈）', () => {
    const errorBranch = TEMPLATE.slice(TEMPLATE.indexOf('v-if="error"'), TEMPLATE.indexOf('<template v-else>'));
    const loadingBranch = TEMPLATE.slice(TEMPLATE.indexOf('<template v-else>'));
    expect(errorBranch).toContain('status-retry');
    expect(errorBranch).not.toContain('status-ring');
    expect(loadingBranch).toContain('status-ring');
    expect(loadingBranch).not.toContain('status-retry');
  });
});

describe('懒加载不被打穿（清单 4.5）', () => {
  it('占位组件零 three / TresJS 依赖（它是 2D 宿主的静态依赖）', () => {
    expect(CODE).not.toMatch(/from\s+['"]three/);
    expect(CODE).not.toMatch(/@tresjs/);
    expect(CODE).not.toMatch(/@\/components\/three/);
  });

  it('三处懒加载宿主都把占位组件同时挂成 loading 与 error 出口', () => {
    const hosts = [
      'components/GameMain.vue',
      'components/popup/CombatPopup.vue',
      'components/popup/NetCombatMirrorPopup.vue',
    ];
    let mounted = 0;
    for (const host of hosts) {
      const text = readFileSync(join(SRC, host), 'utf8');
      expect(text, `${host} 必须挂 3D 专用占位`).toMatch(/loadingComponent:\s*Scene3DStatus/);
      expect(text, `${host} 必须挂 3D 专用失败出口`).toMatch(/errorComponent:\s*Scene3DStatus/);
      mounted += 1;
    }
    expect(mounted).toBe(3);
  });

  it('图鉴预览窗也走同一套占位（不另写一套裸文本）', () => {
    const viewers = [
      'components/popup/PetCodexPopup.vue',
      'components/popup/panels/CharacterOverview.vue',
    ];
    for (const file of viewers) {
      const text = readFileSync(join(SRC, file), 'utf8');
      expect(text, `${file} 必须懒加载 ModelViewer`).toMatch(/import\(['"]@\/components\/three\/ModelViewer\.vue['"]\)/);
      expect(text, `${file} 必须挂 3D 专用占位`).toMatch(/loadingComponent:\s*Scene3DStatus/);
    }
  });
});
