/**
 * @fileoverview 程序化配方的风格一致性守卫（3D 化改造 · 模型质感批次）
 * @description 用户反馈"3D 模型太粗糙、风格不统一，尤其商店的模型"。"粗糙"是主观词，
 *   没法直接验收，所以这里把它拆成**可在 jsdom 断言的客观水位**，作用有两个：
 *   1. 钉住已经改好的部分不被改回去；
 *   2. 让后续每提升一批配方就能上调一次下限，退化会被立刻抓住。
 *
 *   口径说明：
 *   - 只覆盖**探索场景里真正会渲染出来的八个格子道具**（`resolveCellProp` 的可达集）
 *     与主题装饰层的贴地氛围道具（`resolveModel('prop', decorProp)`，目前只有火山的熔岩口）。
 *     `wall` / `rock` 两条配方虽然登记在表里，但墙体实际由 `sceneObjects` 的 InstancedMesh
 *     + `createWallGeometry()` 的单个盒子几何画出、`rock` 只挂在 `invisible` 的 `empty` 上，
 *     两者都不进画面 —— 给不可见的配方定水位是给自己做假成绩，故排除。
 *   - 水位线取的是**当前最弱配方的实测值**（本轮为 6 件 / 3 基元，由 crystal 与 chest / signpost 拉底），
 *     不是理想值。上一批的水位是 4 件 / 2 基元，每改一批就上调一次。
 *   - 同时钉**上限**：怪物格与宝箱格在一张地图上各有 20 多个实例，它们堆太狠会直接把帧率换掉
 *     （见 TODO 1.1 的"373 → 535 个网格、44.1 → 37.9fps"记录），所以高频道具要封顶。
 * @module test/components/three/styleConsistency
 */

import { describe, expect, it } from 'vitest';
import { resolveCellProp, resolveModel } from '@/components/three/registry/ModelRegistry';
import type { ModelEntry, ModelPart } from '@/components/three/registry/model-types';

/** 探索场景里真正会渲染的格子（`empty` 登记为不渲染，故排除） */
const VISIBLE_PROPS = ['monster', 'treasure', 'trap', 'event', 'rest', 'shop', 'board', 'boss', 'start'] as const;

/** 一张地图上实例数很大的高频格子 —— 件数必须封顶，否则帧率被直接换掉 */
const HIGH_FREQUENCY: ReadonlyArray<(typeof VISIBLE_PROPS)[number]> = ['monster', 'treasure'];
const HIGH_FREQUENCY_MAX_PARTS = 10;

/** 展开部件树（配方是递归结构，只数顶层等于没数） */
function flatten(parts: ModelPart[]): ModelPart[] {
  return parts.flatMap(p => [p, ...(p.children ? flatten(p.children) : [])]);
}

/** 一份配方的客观画像 */
function profile(parts: ModelPart[]) {
  const all = flatten(parts);
  const shapes = new Set(all.map(p => p.shape));
  return {
    all,
    parts: all.length,
    shapes: shapes.size,
    metal: all.filter(p => (p.metalness ?? 0) > 0).length,
    emissive: all.filter(p => (p.emissiveIntensity ?? 0) > 0).length,
    anchors: all.filter(p => (p.metalness ?? 0) > 0 || (p.emissiveIntensity ?? 0) > 0).length,
  };
}

function prop(cellType: string): ModelEntry {
  return resolveCellProp(cellType).entry;
}

describe('探索场景道具的风格水位（防止配方被改回"积木块"）', () => {
  it('八个可见道具的部件数与几何种类不得低于水位线', () => {
    for (const cellType of VISIBLE_PROPS) {
      const entry = prop(cellType);
      const p = profile(entry.recipe.parts);
      expect(p.parts, `道具 ${cellType} 部件数 ${p.parts} 低于水位线 6（只剩积木块观感）`).toBeGreaterThanOrEqual(6);
      expect(p.shapes, `道具 ${cellType} 只有 ${p.shapes} 种基元（单一基元堆不出形体语言）`).toBeGreaterThanOrEqual(3);
      expect(entry.recipe.height, `道具 ${cellType} 标称高度非正`).toBeGreaterThan(0);
    }
  });

  it('每个可见道具都至少有一个视觉锚点（金属反光或自发光），不得整件全哑光', () => {
    for (const cellType of VISIBLE_PROPS) {
      const p = profile(prop(cellType).recipe.parts);
      expect(p.anchors, `道具 ${cellType} 零金属零自发光 —— 全哑光是"看起来粗糙"的直接来源`).toBeGreaterThanOrEqual(1);
    }
  });

  it('高频格子（怪物 / 宝箱）件数封顶，不许拿帧率换精致', () => {
    for (const cellType of HIGH_FREQUENCY) {
      const p = profile(prop(cellType).recipe.parts);
      expect(p.parts, `格子 ${cellType} 一张图有 20 多个实例，${p.parts} 件会把帧率换掉（上限 ${HIGH_FREQUENCY_MAX_PARTS}）`)
        .toBeLessThanOrEqual(HIGH_FREQUENCY_MAX_PARTS);
    }
  });

  it('商店摊位必须读得出"棚 + 招牌 + 货"（部件 / 基元 / 金属 / 自发光四项同时达标）', () => {
    const entry = prop('shop');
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
    const trap = profile(prop('trap').recipe.parts);
    expect(trap.parts, '陷阱部件过少，会退化成"一块灰盘插牙签"').toBeGreaterThanOrEqual(8);
    expect(trap.metal, '陷阱零金属件 —— 铁器必须走金属语言，否则与木石同质感').toBeGreaterThanOrEqual(2);
    expect(trap.emissive, '陷阱没有警讯锚点，与一块普通地垫无异').toBeGreaterThanOrEqual(1);
  });

  it('宝箱必须有金属箍与锁孔微光，否则与一只普通货箱无异', () => {
    const chest = profile(prop('treasure').recipe.parts);
    expect(chest.metal, '宝箱金属件过少，箍与锁读不出来').toBeGreaterThanOrEqual(2);
    expect(chest.emissive, '宝箱锁孔没有微光，读不出"上了锁、里面有货"').toBeGreaterThanOrEqual(1);
  });

  it('封印水晶必须有悬浮件，否则只是几块尖石头', () => {
    const crystal = profile(prop('monster').recipe.parts);
    const floated = crystal.all.filter(p => (p.position?.[1] ?? 0) >= 1.0);
    expect(floated.length, '水晶没有悬浮在晶柱之上的碎片，"封印"语义丢失').toBeGreaterThanOrEqual(1);
    expect(crystal.emissive).toBeGreaterThanOrEqual(1);
  });

  it('路牌必须有两块以上指向牌（多方向才是路牌，单块木板谁都能画）', () => {
    const board = profile(prop('board').recipe.parts);
    const planks = board.all.filter(p => p.shape === 'box' && (p.args?.[1] ?? 1) <= 0.3);
    expect(planks.length, '指向牌不足两块，与一块竖起来的木片无异').toBeGreaterThanOrEqual(2);
  });

  it('事件神龛与 Boss 传送门必须双重可分（轮廓 + 色相），两者曾同为紫色立柱易混对', () => {
    const shrine = prop('event');
    const portal = prop('boss');
    expect(shrine.recipe.archetype).not.toBe(portal.recipe.archetype);
    expect(JSON.stringify(shrine.recipe.palette), '神龛与传送门同色 —— 只剩轮廓可分，真机上要犹豫').not.toBe(JSON.stringify(portal.recipe.palette));
    // 神龛 = 实心塔：必须有尖顶盖（cone）与两侧幡；传送门 = 空心门：必须有门体（plane）与竖环（torus）
    const shrineShapes = new Set(flatten(shrine.recipe.parts).map(p => p.shape));
    const portalShapes = new Set(flatten(portal.recipe.parts).map(p => p.shape));
    expect(shrineShapes.has('cone'), '神龛丢了尖顶盖，会与传送门的柱身混在一起').toBe(true);
    expect(portalShapes.has('plane'), '传送门丢了门体平面，会退化成"墙上贴了个圈"').toBe(true);
    expect(portalShapes.has('torus'), '传送门丢了竖环').toBe(true);
    // 尺度也要分开，否则剪影相同
    expect(portal.recipe.height - shrine.recipe.height, '神龛与传送门高度差过小，剪影无法区分').toBeGreaterThanOrEqual(0.6);
  });

  it('可见道具两两不得共用同一份「原型 + 调色板」（商店与路牌曾同色同形）', () => {
    const seen = new Map<string, string>();
    for (const cellType of VISIBLE_PROPS) {
      const entry = prop(cellType);
      const key = JSON.stringify([entry.recipe.archetype, entry.recipe.palette]);
      const dup = seen.get(key);
      expect(dup, `道具 ${cellType} 与 ${dup ?? '自身'} 的「原型 + 调色板」完全相同，画面上无法区分`).toBeUndefined();
      seen.set(key, cellType);
    }
  });

  it('商店与路牌必须分色（两者曾共用同一份 palette，真机上分不出"能买的"和"看任务的"）', () => {
    const shop = prop('shop').recipe.palette;
    const board = prop('board').recipe.palette;
    expect(JSON.stringify(shop)).not.toBe(JSON.stringify(board));
    expect(shop.emissive, '商店招牌需要自发光锚点').toBeTruthy();
  });

  it('熔岩口必须与营火严格分开（横向裂缝 vs 竖向火苗），且不得省成一块发光板', () => {
    const vent = profile(resolveModel('prop', 'lava_vent').entry.recipe.parts);
    const fire = profile(prop('rest').recipe.parts);
    // 语义撞车的判据：两者都是"地上的一团橙红"，只有朝向能把它们分开
    expect(resolveModel('prop', 'lava_vent').entry.recipe.archetype).not.toBe(prop('rest').recipe.archetype);
    const ventUp = vent.all.filter(p => (p.position?.[1] ?? 0) > 0.2);
    expect(ventUp.length, '熔岩口里出现了立起来的件，会与营火的火苗混淆').toBe(0);
    const fireUp = fire.all.filter(p => (p.position?.[1] ?? 0) > 0.4);
    expect(fireUp.length, '营火的火苗被压平了，两者反而分不开').toBeGreaterThanOrEqual(1);
    // 水位与可见道具同一档：三条裂缝 + 喷气口 + 碎岩 + 浆泡，缺一样就退化成"地上贴了块发光板"
    expect(vent.parts, `熔岩口只有 ${vent.parts} 件`).toBeGreaterThanOrEqual(12);
    expect(vent.shapes, `熔岩口只有 ${vent.shapes} 种基元`).toBeGreaterThanOrEqual(4);
    expect(vent.emissive, `熔岩口发光件 ${vent.emissive} 个，撑不起"从岩石里透出来"`).toBeGreaterThanOrEqual(4);
    // 发光件必须全部**高于底托**：第一版把裂缝埋在压扁多面体的顶面之下，真机上只剩几块黑斑
    const crustTop = Math.max(...vent.all.filter(p => p.shape === 'box' && (p.args?.[2] ?? 1) > 0.8).map(p => (p.position?.[1] ?? 0) + (p.args?.[1] ?? 0) / 2));
    const glow = vent.all.filter(p => (p.emissiveIntensity ?? 0) > 0);
    for (const p of glow) {
      expect(p.position?.[1] ?? 0, `发光件没抬到底托顶面 ${crustTop} 之上，会被埋掉`).toBeGreaterThan(crustTop);
      // 发光件的底色必须是暗色：底色再写成发光色，五盏强灯的漫反射项会把橙洗成奶黄（真机截图推翻过）
      expect(p.color, '发光件的底色写成了发光色 —— 强灯下会渲成一摊奶黄而不是岩浆').not.toBe('emissive');
      // 强度留在 ACES 的线性段：≥1.6 实测合成到 (237,202,102) 奶黄；≤0.45 在满图里根本看不见
      const ei = p.emissiveIntensity ?? 0;
      expect(ei, `发光件强度 ${ei} 过高 —— ACES 亮部会把三通道一起压进白，橙会变成奶黄`).toBeLessThanOrEqual(1.6);
      expect(ei, `发光件强度 ${ei} 过低 —— 与不铺分不出来，属于空转旋钮`).toBeGreaterThanOrEqual(0.45);
    }
    // 一张图上的空格能铺到十几个，件数同样要封顶（与怪物 / 宝箱同一帧率纪律）
    expect(vent.parts, '熔岩口实例数大，件数封顶').toBeLessThanOrEqual(16);
  });
});
