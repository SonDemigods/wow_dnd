/**
 * @fileoverview 程序化配方的风格一致性守卫（3D 化改造 · 模型质感批次）
 * @description 用户反馈"3D 模型太粗糙、风格不统一，尤其商店的模型"。"粗糙"是主观词，
 *   没法直接验收，所以这里把它拆成**可在 jsdom 断言的客观水位**，作用有两个：
 *   1. 钉住已经改好的部分（商店摊位、陷阱）不被改回去；
 *   2. 给后续逐条提升配方留一个可回归的下限。
 *
 *   口径说明：
 *   - 只覆盖**探索场景里真正会渲染出来的八个格子道具**（`resolveCellProp` 的可达集）。
 *     `wall` / `rock` 两条配方虽然登记在表里，但墙体实际由 `sceneObjects` 的 InstancedMesh
 *     + `createWallGeometry()` 的单个盒子几何画出、`rock` 只挂在 `invisible` 的 `empty` 上，
 *     两者都不进画面 —— 给不可见的配方定水位是给自己做假成绩，故排除。
 *   - `parts` / `shapes` 的下限是**当前最弱配方的水位**（chest / shrine / crystal / signpost /
 *     portal 都是 4 件 / 2 种），不是理想值。理想值（每个道具都能"一眼认出是什么"）
 *     记在 TODO 1.1，逐条提升后同步上调这里的下限。
 * @module test/components/three/styleConsistency
 */

import { describe, expect, it } from 'vitest';
import { resolveCellProp } from '@/components/three/registry/ModelRegistry';
import type { ModelPart } from '@/components/three/registry/model-types';

/** 探索场景里真正会渲染的格子（`empty` 登记为不渲染，故排除） */
const VISIBLE_PROPS = ['monster', 'treasure', 'trap', 'event', 'rest', 'shop', 'board', 'boss', 'start'] as const;

/** 展开部件树（配方是递归结构，只数顶层等于没数） */
function flatten(parts: ModelPart[]): ModelPart[] {
  return parts.flatMap(p => [p, ...(p.children ? flatten(p.children) : [])]);
}

/** 一份配方的客观画像 */
function profile(parts: ModelPart[]) {
  const all = flatten(parts);
  const shapes = new Set(all.map(p => p.shape));
  return {
    parts: all.length,
    shapes: shapes.size,
    metal: all.filter(p => (p.metalness ?? 0) > 0).length,
    emissive: all.filter(p => (p.emissiveIntensity ?? 0) > 0).length,
  };
}

describe('探索场景道具的风格水位（防止配方被改回"积木块"）', () => {
  it('八个可见道具的部件数与几何种类不得低于水位线', () => {
    for (const cellType of VISIBLE_PROPS) {
      const entry = resolveCellProp(cellType).entry;
      const p = profile(entry.recipe.parts);
      expect(p.parts, `道具 ${cellType} 部件数 ${p.parts} 低于水位线 4（只剩积木块观感）`).toBeGreaterThanOrEqual(4);
      expect(p.shapes, `道具 ${cellType} 只有 ${p.shapes} 种基元（单一基元堆不出形体语言）`).toBeGreaterThanOrEqual(2);
      expect(entry.recipe.height, `道具 ${cellType} 标称高度非正`).toBeGreaterThan(0);
    }
  });

  it('商店摊位必须读得出"棚 + 招牌 + 货"（部件 / 基元 / 金属 / 自发光四项同时达标）', () => {
    const entry = resolveCellProp('shop').entry;
    expect(entry.recipe.archetype).toBe('shop_stall');
    const p = profile(entry.recipe.parts);
    // 棚面 + 条纹 + 波浪下沿 + 立柱 + 柜台 + 展示台 + 招牌 + 货物 + 货箱，缺一不可认成摊位
    expect(p.parts, `摊位只有 ${p.parts} 件，回到"两根柱一块板"的球门形态`).toBeGreaterThanOrEqual(20);
    expect(p.shapes, `摊位只有 ${p.shapes} 种基元`).toBeGreaterThanOrEqual(5);
    expect(p.metal, `摊位金属件 ${p.metal} 个：招牌压条与箍铁必须有反光焦点`).toBeGreaterThanOrEqual(3);
    expect(p.emissive, `摊位自发光件 ${p.emissive} 个：招牌符文与宝石是全摊唯一的视觉锚点`).toBeGreaterThanOrEqual(2);
    // 主相机约 26° 俯角，篷面会把柜台正上方整个遮住 —— 标识必须立到篷顶之上
    expect(entry.recipe.height, '摊位屋顶招牌被压回篷面高度，俯角下会被篷遮住').toBeGreaterThanOrEqual(1.95);
  });

  it('陷阱是铁器：金属件不得为零（材质语言按物质类别统一，不是只有武器才给金属度）', () => {
    const trap = profile(resolveCellProp('trap').entry.recipe.parts);
    expect(trap.parts, '陷阱部件过少，会退化成"一块灰盘插牙签"').toBeGreaterThanOrEqual(8);
    expect(trap.metal, '陷阱零金属件 —— 铁器必须走金属语言，否则与木石同质感').toBeGreaterThanOrEqual(2);
    expect(trap.emissive, '陷阱没有警讯锚点，与一块普通地垫无异').toBeGreaterThanOrEqual(1);
  });

  it('可见道具两两不得共用同一份调色板（商店与路牌曾同色同形）', () => {
    const seen = new Map<string, string>();
    for (const cellType of VISIBLE_PROPS) {
      const entry = resolveCellProp(cellType).entry;
      const key = JSON.stringify([entry.recipe.archetype, entry.recipe.palette]);
      const dup = seen.get(key);
      expect(dup, `道具 ${cellType} 与 ${dup ?? '自身'} 的「原型 + 调色板」完全相同，画面上无法区分`).toBeUndefined();
      seen.set(key, cellType);
    }
  });

  it('商店与路牌必须分色（两者曾共用同一份 palette，真机上分不出"能买的"和"看任务的"）', () => {
    const shop = resolveCellProp('shop').entry.recipe.palette;
    const board = resolveCellProp('board').entry.recipe.palette;
    expect(JSON.stringify(shop)).not.toBe(JSON.stringify(board));
    expect(shop.emissive, '商店招牌需要自发光锚点').toBeTruthy();
  });
});
