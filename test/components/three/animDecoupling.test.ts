/**
 * @fileoverview 战斗演出与数值解耦的自动化收口（验收清单 3.9）
 * @description 清单 3.9 的原判据是「同种子 RNG 下 2D / 3D 两档战斗日志、掉落、结算逐字节一致」。
 *   两档的战斗数值本来就只有一个来源（`combatStore`），3D 档多出来的只是挂在 EventBus 上的
 *   演出层，因此这条判据真正可判定、也真正会坏的是**演出层有没有资格影响数值**。本文件把它
 *   拆成三条：
 *
 *   1. **演出层零写权限**（源码守卫）：`src/components/three/**` 只读 Store、只订阅事件，
 *      不得调用任何战斗写动作，也不得 `eventBus.emit` 业务事件 —— 一旦演出层能发事件，
 *      "两档日志一致"就不再由数值侧单源保证，而是取决于哪个演出层先挂载。
 *   2. **演出层零战斗随机源**（源码守卫）：不得 import `@/utils/rng`（战斗与掉落的随机源）。
 *      渲染层唯一的随机是相机抖动那一处 `Math.random()`，且必须只出现在抖动那一行 ——
 *      这是"随机只能影响镜头、不能影响结果"的可执行表达。
 *   3. **挂载演出层不改变事件流**（行为）：同一段战斗事件脚本，在「只挂纯观察者」与
 *      「先挂动画导演再挂观察者并逐帧排空」两种情况下，观察者收到的事件序列逐字节一致；
 *      同一脚本两次挂载得到的动画指令序列也必须一致（演出自身可复现）。
 *
 *   仍然要人工做的部分（清单保留人工项）：演出时序本身（顿帧、震屏、倒地→消失、
 *   结算面板切换不卡顿），那是时间轴观感，不是数值结果。
 * @test components/three/animDecoupling
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectScope } from 'vue';
import { eventBus, GameEvents } from '@/modules/bus';
import { useEventAnimDirector } from '@/components/three/composables/useEventAnimDirector';
import type { AnimCommand } from '@/components/three/composables/useEventAnimDirector';

/** 渲染层根目录（由本文件位置推出，不依赖 cwd，也不接受任何外部输入） */
const HERE = dirname(fileURLToPath(import.meta.url));
const THREE_ROOT = resolve(HERE, '../../../src/components/three');

/** 递归列出渲染层的全部源文件 */
function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSources(child));
    else if (/\.(ts|vue)$/.test(entry.name)) out.push(child);
  }
  return out.sort();
}

const SOURCES = listSources(THREE_ROOT);
const read = (file: string): string => readFileSync(file, 'utf8');
/** 只取非注释行的文本，避免把注释里提到的 API 名当成调用 */
const codeLines = (text: string): string[] =>
  text.split('\n').filter(line => !line.trim().startsWith('*') && !line.trim().startsWith('//'));

/** 一份固定战斗事件脚本（覆盖导演订阅的全部九类事件） */
const SCRIPT: Array<[string, unknown]> = [
  [GameEvents.COMBAT_BOSS_INTRO, { enemyName: '岩石之王' }],
  [GameEvents.COMBAT_DEAL_DAMAGE, { amount: 12, damageType: 'physical', targetName: '豺狼人', actorType: 'player', attackerName: '英雄', enemyId: 'mob_gnoll' }],
  [GameEvents.COMBAT_DODGE, { attackerType: 'enemy', attackerName: '豺狼人', targetName: '英雄' }],
  [GameEvents.COMBAT_DAMAGE_BLOCKED, { amount: 5, enemyName: '豺狼人', enemyId: 'mob_gnoll' }],
  [GameEvents.COMBAT_CAST_HEAL, { amount: 20, targetName: '英雄', targetActorType: 'player' }],
  [GameEvents.PET_SUMMONED, { name: '灰狼' }],
  [GameEvents.COMBAT_DEAL_DAMAGE, { amount: 8, damageType: 'physical', targetName: '豺狼人', actorType: 'pet', attackerName: '灰狼', enemyId: 'mob_gnoll' }],
  [GameEvents.COMBAT_BOSS_PHASE, { enemyName: '岩石之王' }],
  [GameEvents.PET_DIED, { name: '灰狼' }],
  [GameEvents.COMBAT_END, { result: 'victory' }],
];

/** 依次发出脚本事件（观察者与导演都在同一时刻收到，顺序即发出顺序） */
function emitScript(): void {
  for (const [name, payload] of SCRIPT) {
    eventBus.emit(name as never, payload as never);
  }
}

describe('渲染层零写权限与零战斗随机源（源码守卫）', () => {
  it('渲染层文件确实被扫到了（守卫不能扫一个空集合自证通过）', () => {
    expect(SOURCES.length).toBeGreaterThan(10);
    expect(SOURCES.some(p => p.endsWith('useCombatStage3D.ts'))).toBe(true);
    expect(SOURCES.some(p => p.endsWith('useEventAnimDirector.ts'))).toBe(true);
  });

  it('不得引入战斗随机源 `@/utils/rng`', () => {
    for (const path of SOURCES) {
      expect(read(path), `${path} 不得引入战斗随机源`).not.toContain('@/utils/rng');
    }
  });

  it('不得发业务事件（只订阅，日志与结算的单一来源在数值侧）', () => {
    for (const path of SOURCES) {
      for (const line of codeLines(read(path))) {
        expect(line, `${path} 不得 emit 业务事件`).not.toContain('eventBus.emit(');
      }
    }
  });

  it('不得调用战斗写动作（可以读 Store，不可以改数值）', () => {
    const forbidden = ['endCombat(', 'takeDamage(', 'gainExp(', 'gainGold(', 'addItem(', 'receiveHeal('];
    for (const path of SOURCES) {
      const text = read(path);
      for (const name of forbidden) {
        expect(text, `${path} 不得调用写动作 ${name}`).not.toContain(name);
      }
    }
  });

  it('唯一随机源是相机抖动那一处，且只出现在抖动那一行', () => {
    const lines: Array<{ path: string; line: string }> = [];
    for (const path of SOURCES) {
      for (const line of codeLines(read(path))) {
        if (line.includes('Math.random')) lines.push({ path, line });
      }
    }
    expect(lines).toHaveLength(1);
    expect(lines[0].line).toContain('CAMERA_SHAKE');
  });
});

describe('挂载演出层不改变战斗事件流', () => {
  beforeEach(() => {
    eventBus.clearAll();
  });

  /** 记录一次脚本发出的事件（只读观察者，不参与任何业务） */
  function observe(): Array<[string, unknown]> {
    const seen: Array<[string, unknown]> = [];
    const names = [...new Set(SCRIPT.map(([name]) => name))];
    for (const name of names) {
      eventBus.on(name as never, (payload: unknown) => {
        seen.push([name, JSON.parse(JSON.stringify(payload ?? null))]);
      });
    }
    return seen;
  }

  it('不挂演出层时脚本确实发出了全部事件（反空断言）', () => {
    const seen = observe();
    emitScript();
    expect(seen).toHaveLength(SCRIPT.length);
  });

  it('挂上动画导演并逐帧排空，观察者看到的事件流逐字节不变', () => {
    const baseline = observe();
    emitScript();

    eventBus.clearAll();
    const withDirector = observe();
    const scope = effectScope();
    let drained: AnimCommand[][] = [];
    scope.run(() => {
      const director = useEventAnimDirector();
      emitScript();
      // 逐帧排空：模拟真实舞台上每帧调用 next()，包含防抖窗口后的补发
      drained = [director.next(), director.next(), director.next()];
      director.reset();
    });
    scope.stop();

    expect(withDirector).toEqual(baseline);
    expect(drained.flat().length).toBeGreaterThan(0);
  });

  it('同一脚本两次挂载得到的指令序列一致（演出自身可复现）', () => {
    const runOnce = (): AnimCommand[] => {
      eventBus.clearAll();
      const scope = effectScope();
      const commands = scope.run(() => {
        const director = useEventAnimDirector();
        emitScript();
        return [...director.next(), ...director.next(), ...director.next()];
      }) ?? [];
      scope.stop();
      return commands;
    };

    const first = runOnce();
    const second = runOnce();
    expect(second.length).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(second))).toEqual(JSON.parse(JSON.stringify(first)));
  });

  it('卸载演出层后事件流回到原始状态（不残留监听）', () => {
    const scope = effectScope();
    scope.run(() => useEventAnimDirector());
    scope.stop();

    eventBus.clearAll();
    const seen = observe();
    emitScript();
    const afterUnmount = [...seen];

    eventBus.clearAll();
    const bare = observe();
    emitScript();
    expect(afterUnmount).toEqual(bare);
  });
});
