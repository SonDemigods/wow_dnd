/**
 * @fileoverview 结算面板的演出留白接线守卫（3D 验收清单 3.10 第二个子判据）
 * @description 清单要求「胜负演出后才切结算面板」。真机取证：单位从舞台消失与
 *   `.result-overlay` 盖上都在 548ms —— 同一帧，因为面板是 `v-if="combatStore.combatResult"`，
 *   而 `combatResult` 在 `endCombat` 内同步赋值。
 *
 *   修复后的口径是：`combatResult` 只管"结果已定"，面板挂出来还要多等一个演出留白
 *   （锚点是既有的 `COMBAT_RESULT_FINALIZED` 最终盖章信号，不用 `combatResult` 首次置位 ——
 *   它会被写两次，第一次时奖励还没入账）。这些是接线与结构，按 3D 侧组件测试惯例
 *   （不挂 Vue）用源码守卫钉住，写法同 `scene3dStatus.test.ts`：
 *   面板条件、延迟锚点、入场动画的触发时机、复位与卸载清理、与舞台保留窗的配套关系。
 *
 *   行为侧（面板真的晚 800ms 才出现、确定按钮仍携带结果）由
 *   `test/components/popup/CombatPopup.test.ts` 的 mount 用例覆盖。
 * @test components/popup/combatResultOverlayDelay
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGE_END_HOLD_MS } from '@/components/three/composables/useCombatStage3D';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../../src');
const POPUP = readFileSync(join(SRC, 'components/popup/CombatPopup.vue'), 'utf8');

/** 去掉块注释、行注释与模板注释：守卫不能把注释里提到的名字当成实现 */
const CODE = POPUP
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !line.trim().startsWith('//'))
  .join('\n');

/** 模板段（结算面板只在这里） */
const TEMPLATE = CODE.slice(CODE.indexOf('<template>'), CODE.lastIndexOf('</template>'));

/**
 * 取一段实现体（按"顶格的闭合括号"截断，避免跨函数误匹配）
 * @param pattern 必须带一个捕获组括住实现体
 */
function bodyOf(pattern: RegExp): string {
  return CODE.match(pattern)?.[1] ?? '';
}

const FINALIZED_BODY = bodyOf(/function onCombatResultFinalized\(\): void \{([\s\S]*?)\n\}/);
const RESULT_WATCH_BODY = bodyOf(/watch\(\(\) => combatStore\.combatResult, \(result\) => \{([\s\S]*?)\n\}\);/);
const VISIBLE_WATCH_BODY = bodyOf(/watch\(resultOverlayVisible, \(visible\) => \{([\s\S]*?)\n\}\);/);
const PLAY_BODY = bodyOf(/function playResultAnimation\(\): void \{([\s\S]*?)\n\}/);
const UNMOUNTED_BODY = bodyOf(/onUnmounted\(\(\) => \{([\s\S]*?)\n\}\);/);

describe('结算面板的渲染条件', () => {
  it('守卫真的取到了每段实现体（不能扫空串自证通过）', () => {
    expect(TEMPLATE.length).toBeGreaterThan(200);
    for (const body of [FINALIZED_BODY, RESULT_WATCH_BODY, VISIBLE_WATCH_BODY, PLAY_BODY, UNMOUNTED_BODY]) {
      expect(body.trim().length).toBeGreaterThan(0);
    }
  });


  it('面板要同时满足"结果已定"与"演出留白已过"', () => {
    expect(TEMPLATE).toMatch(
      /<div[^>]*v-if="combatStore\.combatResult && resultOverlayVisible"[^>]*class="result-overlay"/,
    );
    // 可见位是 ref(false)：结果先置位时屏幕上必须还没有面板
    expect(CODE).toMatch(/const resultOverlayVisible = ref\(false\);/);
  });

  it('入场动画由可见位翻真驱动，不再跟着 combatResult 首次置位起播', () => {
    expect(VISIBLE_WATCH_BODY).toMatch(/if \(!visible\) return;/);
    expect(VISIBLE_WATCH_BODY).toMatch(/nextTick\(\(\) => playResultAnimation\(\)\);/);
    expect(PLAY_BODY).toMatch(/animateResultPopup\(resultPopupRef\.value, resultIconRef\.value, resultTextRef\.value, rewardEls, combatSpeed\.value\);/);
    // 反向证据：结果 watch 里既没有动画也没有 nextTick（refs 那时还是 null，会静默丢动画）
    expect(RESULT_WATCH_BODY).not.toMatch(/animateResultPopup|playResultAnimation|nextTick/);
    // isAnimating 复位仍留在结果 watch 里（行动锁不依赖面板可见性）
    expect(RESULT_WATCH_BODY).toMatch(/isAnimating\.value = false;/);
  });

  it('结果清空（新一场战斗）时面板退回未盖上并撤掉待触发的延迟', () => {
    expect(RESULT_WATCH_BODY).toMatch(/cancelAnimTimer\(resultOverlayTimer\);/);
    expect(RESULT_WATCH_BODY).toMatch(/resultOverlayTimer = null;/);
    expect(RESULT_WATCH_BODY).toMatch(/resultOverlayVisible\.value = false;/);
  });
});

describe('延迟的锚点与配套', () => {
  it('延迟挂在 COMBAT_RESULT_FINALIZED 的处理链上，并保留自动关闭排程', () => {
    expect(CODE).toMatch(/eventBus\.on\(GameEvents\.COMBAT_RESULT_FINALIZED, onCombatResultFinalized\);/);
    expect(FINALIZED_BODY).toMatch(/scheduleAutoClose\(\);/);
    expect(FINALIZED_BODY).toMatch(/cancelAnimTimer\(resultOverlayTimer\);/);
    expect(FINALIZED_BODY).toMatch(/resultOverlayTimer = setAnimTimer\(\(\) => \{[\s\S]*?resultOverlayVisible\.value = true;[\s\S]*?\}, RESULT_OVERLAY_DELAY_MS\);/);
  });

  it('结果首次置位的链路上没有任何延迟或面板翻转', () => {
    expect(RESULT_WATCH_BODY).not.toMatch(/resultOverlayVisible\.value = true/);
    expect(RESULT_WATCH_BODY).not.toMatch(/RESULT_OVERLAY_DELAY_MS/);
  });

  it('演出留白取 800ms，且严格小于舞台保留窗（面板先于清空盖上）', () => {
    const declared = CODE.match(/const RESULT_OVERLAY_DELAY_MS = (\d+);/);
    expect(declared, '演出留白常量缺失').not.toBeNull();
    const delay = Number(declared?.[1]);
    expect(delay).toBe(800);
    expect(delay).toBeLessThan(STAGE_END_HOLD_MS);
  });

  it('延迟定时器纳入卸载清理（沿用 clearAllAnimationTimers 的成对清理惯例）', () => {
    expect(UNMOUNTED_BODY).toMatch(/clearAllAnimationTimers\(\);/);
    expect(UNMOUNTED_BODY).toMatch(/resultOverlayTimer = null;/);
    // 走 setAnimTimer 注册才真的在池子里，卸载时才真被清
    expect(FINALIZED_BODY).toMatch(/setAnimTimer\(/);
  });

  it('门禁前提在位：结果已定后行动按钮本就置灰，延迟不留"点了没反应"的窗口', () => {
    expect(CODE).toMatch(/const isFighting = computed\(\(\) => !combatStore\.combatResult\);/);
    expect(CODE).toMatch(/const canAct = computed\(\(\) => isPlayerTurn\.value && isFighting\.value && !isAnimating\.value\);/);
  });
});
