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
 *   - 第二个 describe 覆盖**战斗舞台上真正会渲染的生物原型**（`resolveEnemyModel` 的可达集）。
 *     生物不看格子道具的水位，看的是"同框能不能一眼分得开"：判据落在判别特征上
 *     （触须朝下 vs 焰尾、有无能量环、有无竖向口缝、头上有没有发光眼），而不是只数件数 ——
 *     单向的件数指标会被"塞八个同色球"刷过去。
 *     `slime` 原型**刻意不覆盖**：`MOBS` / `BOSSES` / 宠物表里没有一条登记在它身上（P17-023
 *     之后 Boss 召唤物全部改成按主题配置的真实怪 id），它渲染不出来，定水位同样是做假成绩。
 *   - 水位线取的是**当前最弱配方的实测值**（本轮为 6 件 / 3 基元，由 crystal 与 chest / signpost 拉底），
 *     不是理想值。上一批的水位是 4 件 / 2 基元，每改一批就上调一次。
 *   - 同时钉**上限**：怪物格与宝箱格在一张地图上各有 20 多个实例，它们堆太狠会直接把帧率换掉
 *     （见 TODO 1.1 的"373 → 535 个网格、44.1 → 37.9fps"记录），所以高频道具要封顶。
 * @module test/components/three/styleConsistency
 */

import { describe, expect, it } from 'vitest';
import { listModelEntries, resolveCellProp, resolveEnemyModel, resolveModel } from '@/components/three/registry/ModelRegistry';
import { LOCATIONS } from '@/data/config_locations';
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

// ==================== 战斗舞台上的生物原型 ====================

/** 尖端朝下的锥（触须 / 焰尾）—— 旋转 X 超过 90° 即视为倒挂 */
function downCones(parts: ModelPart[]): ModelPart[] {
  return parts.filter(p => p.shape === 'cone' && Math.abs(p.rotation?.[0] ?? 0) > Math.PI / 2);
}

/** 竖向细长盒（口缝 / 裂缝）—— 高至少是宽的三倍，横着放就不算 */
function verticalSlits(parts: ModelPart[]): ModelPart[] {
  return parts.filter(p => p.shape === 'box' && (p.args?.[1] ?? 0) >= (p.args?.[0] ?? 1) * 3);
}

/** 该原型在所有怪物登记里的落点数量（0 个 = 配方根本渲染不出来，不该定水位） */
function mobsUsing(archetype: string): string[] {
  return listModelEntries()
    .filter(e => e.kind === 'monster' && e.recipe.archetype === archetype)
    .map(e => e.id);
}

describe('战斗舞台生物原型的水位与判别特征（怨灵 / 虚空行者 / 无面者）', () => {
  it('悬浮能量体（orb）必须读得出"离地悬浮"：焰尾 + 双环 + 环绕碎片，缺一样就与元素怪撞脸', () => {
    // 先确认这条配方真的有人用（mob_wraith / mob_void_walker / 虚空行者宠物），否则水位是假成绩
    expect(mobsUsing('orb').length, '没有任何怪物登记在 orb 原型上，水位守卫需要一并撤掉').toBeGreaterThanOrEqual(2);
    const orb = profile(resolveEnemyModel('mob_wraith').entry.recipe.parts);
    expect(orb.parts, `悬浮能量体只有 ${orb.parts} 件，回到"一颗灯泡加一道环"`).toBeGreaterThanOrEqual(12);
    expect(orb.shapes, `悬浮能量体只有 ${orb.shapes} 种基元`).toBeGreaterThanOrEqual(5);
    expect(orb.emissive, `悬浮能量体发光件 ${orb.emissive} 个`).toBeGreaterThanOrEqual(5);
    // 双环：单环是 `elemental` 的写法，两者在同一张怪物池里出现过
    expect(orb.all.filter(p => p.shape === 'torus').length, '能量环不足两道，轨道语言立不起来').toBeGreaterThanOrEqual(2);
    // 焰尾：2~4 根朝下的锥。0 根就没有"飘着"的证据；再多就与无面者的触须冠同形
    const tails = downCones(orb.all).length;
    expect(tails, '没有朝下的焰尾，俯角下与一坨站在地上的怪分不开').toBeGreaterThanOrEqual(2);
    expect(tails, '焰尾多到成了触须裙，会与无面者撞形').toBeLessThanOrEqual(4);
    // 核心必须悬在半空，且底下要有贴地的雾池补落点
    const core = orb.all.filter(p => (p.emissiveIntensity ?? 0) > 0);
    expect(Math.max(...core.map(p => p.position?.[1] ?? 0)), '核心发光件没悬到半空').toBeGreaterThanOrEqual(0.6);
    expect(orb.all.some(p => (p.position?.[1] ?? 1) <= 0.05), '少了贴地雾池，悬浮体在俯角下像贴在地图上的一张纸片').toBe(true);
    // 能量体不该有盒子件（那是道具与构造体的语言）
    expect(orb.all.filter(p => p.shape === 'box').length, '能量体里混进了盒子件').toBe(0);
  });

  it('无面者（aberration）必须读得出"没有脸"：无眼头罩 + 竖向口缝 + 垂到地面的触须冠', () => {
    expect(mobsUsing('aberration').length, '没有任何怪物登记在 aberration 原型上').toBeGreaterThanOrEqual(1);
    const entry = resolveEnemyModel('mob_faceless').entry;
    const f = profile(entry.recipe.parts);
    expect(f.parts, `无面者只有 ${f.parts} 件`).toBeGreaterThanOrEqual(16);
    expect(f.shapes, `无面者只有 ${f.shapes} 种基元`).toBeGreaterThanOrEqual(5);
    expect(f.emissive, `无面者发光件 ${f.emissive} 个`).toBeGreaterThanOrEqual(3);
    // 触须必须倒挂（旧配方漏了翻转，八根锥变成戳进身体里的钉子），且数量要压过焰尾
    expect(downCones(f.all).length, '触须冠的锥没有倒挂，读不出"垂落"').toBeGreaterThanOrEqual(10);
    // 没有环：环是悬浮能量体的语言，出现在这里两者就分不开了
    expect(f.all.filter(p => p.shape === 'torus').length, '无面者长出了能量环，会与虚空行者混认').toBe(0);
    // 膜裙（最大的一根锥）也必须倒挂：第一版它没翻转，真机上是一根从肚子底下戳出来的黑色尖桩
    const skirt = f.all.filter(p => p.shape === 'cone' && (p.args?.[0] ?? 0) >= 0.35);
    expect(skirt.length, '垂落膜裙被删了，触须根部直接裸露').toBe(1);
    expect(Math.abs(skirt[0].rotation?.[0] ?? 0), '膜裙锥尖朝上 —— 读成插在地上的一根尖桩，与"垂落"相反').toBeGreaterThan(Math.PI / 2);
    // 竖向口缝是无面者脸上唯一的器官
    expect(verticalSlits(f.all).length, '竖立的口缝没了，脸上读不出任何东西').toBeGreaterThanOrEqual(1);
    // "无面"的硬判据：头罩高度（y ≥ 0.82）上不得出现任何发光件 —— 补一双发光眼就不再是无面者
    const headGlow = f.all.filter(p => (p.position?.[1] ?? 0) >= 0.82 && (p.emissiveIntensity ?? 0) > 0);
    expect(headGlow.length, '头部高度出现了发光件 —— 无面者不该有眼睛').toBe(0);
    // 战斗舞台同屏最多六七个单位，件数同样要封顶（与高频格子同一帧率纪律）
    expect(f.parts, '无面者件数封顶').toBeLessThanOrEqual(26);
    expect(entry.recipe.height, '无面者标称高度非正').toBeGreaterThan(0);
  });

  it('两者必须靠轮廓正面对抗（垂落 vs 悬浮），因为同池时两者同属紫色系', () => {
    // `config_locations` 里至少一处怪物池同时列出无面者与虚空行者，两者调色板同为紫色系，
    // 只剩轮廓能分：一个触须垂到地面、一个核心悬在半空。
    const f = profile(resolveEnemyModel('mob_faceless').entry.recipe.parts);
    const o = profile(resolveEnemyModel('mob_void_walker').entry.recipe.parts);
    expect(downCones(f.all).length - downCones(o.all).length, '触须数量差过小，垂落与悬浮两种轮廓分不开').toBeGreaterThanOrEqual(5);
    expect(
      Math.min(...f.all.filter(p => (p.emissiveIntensity ?? 0) > 0).map(p => p.position?.[1] ?? 0)),
      '无面者的发光件抬得过高，与悬浮核心同一个高度就分不开了',
    ).toBeLessThan(0.7);
  });

  it('发光件一律"底色压暗 + 发光色单独一档"，强度留在 ACES 线性段', () => {
    for (const id of ['mob_wraith', 'mob_void_walker', 'mob_faceless', 'boss_void_lord']) {
      const glow = flatten(resolveEnemyModel(id).entry.recipe.parts).filter(p => (p.emissiveIntensity ?? 0) > 0);
      expect(glow.length, `${id} 一个发光件都没有`).toBeGreaterThanOrEqual(1);
      for (const p of glow) {
        const ei = p.emissiveIntensity ?? 0;
        expect(p.color, `${id} 的发光件底色写成了发光色 —— 亮部会被一起压进白，渲成粉白灯泡`).not.toBe('emissive');
        expect(ei, `${id} 发光件强度 ${ei} 过高`).toBeLessThanOrEqual(1.6);
        expect(ei, `${id} 发光件强度 ${ei} 过低，属于空转旋钮`).toBeGreaterThanOrEqual(0.45);
      }
    }
  });

  it('这几条紫色系的发光槽必须有足够饱和度（浅发光色在 ACES 亮部会被洗成白球）', () => {
    for (const id of ['mob_wraith', 'mob_void_walker', 'mob_faceless', 'boss_void_lord']) {
      const em = resolveEnemyModel(id).entry.recipe.palette.emissive ?? '';
      expect(em, `${id} 调色板没有 emissive 槽，配方里的 emissiveIntensity 渲不出光`).toMatch(/^#[0-9a-fA-F]{6}$/);
      const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(em.slice(i, i + 2), 16));
      // 真机证据：怨灵原本挂 #8ab0c8（max−min = 62），在强度 1.25 × 曝光 1.4 下合成成白球，
      // 压深到 #4a9ae0（150）之后模型窗的色度从 39.6 回到 43、过曝占比从 0.273% 降到 0.114%
      expect(Math.max(r, g, b) - Math.min(r, g, b), `${id} 发光色 ${em} 过浅 —— 真机上会渲成一颗白球`).toBeGreaterThanOrEqual(70);
    }
  });

  it('同一怪物池里不得有两个怪共用同一份「原型 + 调色板」（同框要一眼分得开）', () => {
    for (const location of LOCATIONS) {
      const seen = new Map<string, string>();
      for (const id of location.enemies ?? []) {
        const entry = resolveEnemyModel(id).entry;
        const key = JSON.stringify([entry.recipe.archetype, entry.recipe.palette]);
        const dup = seen.get(key);
        expect(dup, `${location.name} 的 ${id} 与 ${dup ?? '自身'} 同原型同配色，同框无法区分`).toBeUndefined();
        seen.set(key, id);
      }
    }
  });
});
