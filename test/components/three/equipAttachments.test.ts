/**
 * @fileoverview 已穿戴挂件的消费侧守卫（验收清单 4.2）
 * @description 清单 4.2「换装 / 卸装后预览里的武器、盾、头盔同步出现或消失」真机判过 FAIL：
 *   角色模型束 `CharacterModelBundle` 一直产出 weapon / offhand / helm 三件挂件条目，
 *   `buildProceduralModel` 也一直按配方 `sockets` 表生成挂点节点 —— 唯独**没有人消费**：
 *   预览窗与战斗舞台都只取 `.body`，`ProceduralModel` 的 props 只有一个 `entry`。
 *   结果是登记表里 `equip:weapon1:*` 等条目从来没进过画面，玩家穿什么都一样。
 *
 *   本文件钉住补齐后的三处闭环：
 *   ① 人形配方确实给出 weapon / shield / helm 三个挂点，且两只手一左一右、高度落在身体范围内；
 *   ② 站位层把已穿戴挂件随单位一起产出（怪物与空槽不给占位）；
 *   ③ 渲染层真的按挂点名把挂件挂进本体树（收下 props 却不挂 = 等于没修）。
 *
 *   项目组件测试惯例不挂 Vue（全仓无一处 `mount`，jsdom 也没有 WebGL），故 ③ 用源码守卫。
 *   仍属人工：挂件在真机上的**观感**（是否明显、有没有穿模 / 飘空）—— 见清单执行记录。
 * @test components/three/equipAttachments
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { characterEquipAttachments, resolveCharacterModel } from '@/components/three/registry/ModelRegistry';
import { planStageUnits, type CombatStageSnapshot } from '@/components/three/composables/useCombatStage';

const HERE = dirname(fileURLToPath(import.meta.url));
const THREE_SRC = resolve(HERE, '../../../src/components/three');

/** 去掉注释（守卫不能把注释里提到的 API 名当成实现） */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('人形挂点表', () => {
  const body = resolveCharacterModel('human', 'warrior').body;

  it('人形本体给出 weapon / shield / helm 三个挂点（挂件对齐的唯一依据）', () => {
    const sockets = body.recipe.sockets;
    expect(sockets).toBeTruthy();
    expect(Object.keys(sockets ?? [])).toEqual(expect.arrayContaining(['weapon', 'shield', 'helm']));
  });

  it('盾挂在与主手镜像的那一侧（两只手不能叠在一起）', () => {
    const sockets = body.recipe.sockets ?? {};
    expect(Math.sign(sockets.weapon![0])).not.toBe(Math.sign(sockets.shield![0]));
    expect(sockets.weapon![0]).not.toBe(0);
  });

  it('挂点高度都落在身体范围内，挂件既不飘天也不埋地', () => {
    const sockets = body.recipe.sockets ?? {};
    const height = body.recipe.height;
    for (const key of ['weapon', 'shield', 'helm']) {
      const point = sockets[key];
      expect(point).toBeTruthy();
      expect(point![1]).toBeGreaterThan(0);
      expect(point![1]).toBeLessThanOrEqual(height);
    }
  });
});

describe('characterEquipAttachments 挂件 → 挂载清单（渲染层侧入口）', () => {
  it('未穿戴的槽位不进清单，清单长度就是真正该挂的件数', () => {
    const bundle = resolveCharacterModel('human', 'warrior', { weapon1: null, weapon2: null, helm: null });
    expect(characterEquipAttachments(bundle)).toEqual([]);
  });

  it('武器 / 盾 / 头盔分别落到 weapon / shield / helm 挂点', () => {
    const bundle = resolveCharacterModel('human', 'warrior', {
      weapon1: 'sword_a',
      weapon2: 'shield_b',
      helm: 'helm_c',
      rarities: { weapon1: 'rare' },
    });
    expect(characterEquipAttachments(bundle).map(item => item.socket)).toEqual([
      'weapon',
      'shield',
      'helm',
    ]);
  });
});

describe('站位层把已穿戴挂件随单位一起产出', () => {
  /** 只带一个玩家的最小快照（站位层只读投影，不碰任何 Store） */
  const snapshotOf = (equipment?: CombatStageSnapshot['player']['equipment']): CombatStageSnapshot => ({
    initiativeOrder: ['player'],
    activeUnitId: 'player',
    player: { name: '甲', hp: 10, maxHp: 10, raceId: 'human', classId: 'warrior', equipment },
    enemies: [],
  });

  it('穿戴主手的角色单位带挂件清单', () => {
    const units = planStageUnits(snapshotOf({ weapon1: 'sword_a' }));
    const player = units.find(unit => unit.unitId === 'player');
    expect(player?.attachments?.map(item => item.socket)).toEqual(['weapon']);
  });

  it('怪物单位与空槽玩家都不给空数组占位', () => {
    const units = planStageUnits({
      ...snapshotOf(),
      enemies: [{ id: 'e1', dataId: 'mob_kobold', name: '狗头人', hp: 10, maxHp: 10 }],
    });
    expect(units.find(unit => unit.unitId === 'player')?.attachments).toBeUndefined();
    expect(units.find(unit => unit.unitId === 'e1')?.attachments).toBeUndefined();
  });
});

describe('渲染层真的消费挂件清单（源码守卫）', () => {
  const procedural = codeOnly(readFileSync(join(THREE_SRC, 'ProceduralModel.vue'), 'utf8'));

  it('ProceduralModel 收下清单后按挂点名把挂件挂进本体树（收下不挂等于没修）', () => {
    expect(procedural).toMatch(/attachments\?:\s*readonly ModelAttachment\[\]/);
    expect(procedural).toMatch(/findSocket\(/);
    expect(procedural).toMatch(/socket\.add\(/);
    expect(procedural).toMatch(/watch\(\s*\(\)\s*=>\s*props\.attachments/);
  });

  it('本体没有该挂点时跳过这一件（宁可少画也不把盾塞在脚边）', () => {
    expect(procedural).toMatch(/if\s*\(!socket\)\s*continue/);
  });

  it('挂件走共享加载器拿副本，不给每个角色各建一份几何', () => {
    expect(procedural).toMatch(/getSharedModelLoader\(\)\.acquire\(|loader\.acquire\(/);
  });

  it('两个宿主（角色预览窗与战斗舞台）都把清单传下去', () => {
    const viewer = codeOnly(readFileSync(join(THREE_SRC, 'ModelViewer.vue'), 'utf8'));
    const stage = codeOnly(readFileSync(join(THREE_SRC, 'CombatStage3D.vue'), 'utf8'));
    expect(viewer).toMatch(/:attachments="attachments"/);
    expect(stage).toMatch(/:attachments="view\.attachments"/);
  });

  it('本机舞台快照带上已穿戴三槽（不传就等于舞台上永远是素体）', () => {
    const stage3d = codeOnly(readFileSync(join(THREE_SRC, 'composables/useCombatStage3D.ts'), 'utf8'));
    expect(stage3d).toMatch(/useEquipmentStore/);
    expect(stage3d).toMatch(/equipment:\s*playerEquipment\.value/);
  });
});
