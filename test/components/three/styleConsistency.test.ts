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
 *     `slime` 原型在 `resolveEnemyModel` / `createEnemy` 两条路上都不可达（注册表无条目、`config_mobs`
 *     无模板），但它是 Boss 召唤缺省值 `minionId ?? 'slime'` 的落点。本文件末尾的专职用例直接对
 *     `ARCHETYPE_BUILDERS.slime` 钉结构水位，**不声称**它能证明"上场后好看"（它上不了场）。
 *   - 第三个 describe 覆盖**战斗舞台的身份层道具**（`planStageProps` 真正摆出来的火盆 / 残柱 / 碎石）。
 *     这一层的职责与生物不同，判据也换成对应的三件事：火盆要"在发光且是器具"（盆 + 朝上的火苗 +
 *     底色压黑的发光件）、残柱要"只做剪影"（零发光、要歪、要够高）、碎石要"贴地且不抢戏"
 *     （全部 y ≤ 0.12、零发光零金属、比地台亮一档且不偏冷）。
 *   - 第四个 describe 是**发光件的渲色纪律**，同时覆盖上述三组里真正会发光的道具：四件事一起卡 ——
 *     调色板 `emissive` 槽**双向**（彩度 ≥70 且通道均值 ≤130）、发光件**底色**必须是字面量近黑
 *     （均值 ≤40，不许复用任何槽位）、强度留在 ACES 线性段 0.45~1.6、发光件经材质层后的**粗度**
 *     不得低于 `EMISSIVE_MIN_ROUGHNESS`（自发光件上的镜面高光只把发光色洗白，见该条注释的消融证据）；
 *     再加一条"写了 `emissiveIntensity` 则调色板必须有 `emissive` 槽"（缺槽时材质层落到 #000000，配了等于没配）。
 *     粗度那条断言打在 `buildMaterial` 的产出上而非配方上 —— 配方里合法地存在低粗度结构件，
 *     且真机被推翻的正是配方给熔岩口发光件写的 0.30~0.50。
 *     角色与怪物的发光眼不在范围内：那批症状是"不发光"而非"渲成粉白"，见下方 `GLOW_PROPS` 注释。
 *   - 第五个 describe 是**非发光亮色反照率的饱和纪律**（第十批真机取证）：神龛两侧幡的 `accent` 槽
 *     双向卡（均值 110~160、彩度 ≥70），另卡一条"槽必须真的被配方用掉"。它管的是**漫反射项顶穿
 *     ACES 亮部肩线**渲成米黄，与第四个 describe 那条镜面高光是两件事 —— 同一件上把粗度提到 1.0
 *     只会让米黄更多（0.026% → 0.038%），照抄粗度下限是错药。
 *   - 水位线取的是**当前最弱配方的实测值**（本轮为 6 件 / 3 基元，由 crystal 与 chest / signpost 拉底），
 *     不是理想值。上一批的水位是 4 件 / 2 基元，每改一批就上调一次。
 *   - 同时钉**上限**：怪物格与宝箱格在一张地图上各有 20 多个实例，它们堆太狠会直接把帧率换掉
 *     （见 TODO 1.1 的"373 → 535 个网格、44.1 → 37.9fps"记录），所以高频道具要封顶。
 * @module test/components/three/styleConsistency
 */

import { describe, expect, it } from 'vitest';
import { listModelEntries, resolveCellProp, resolveEnemyModel, resolveModel } from '@/components/three/registry/ModelRegistry';
import { COMBAT_STAGE_ENV } from '@/components/three/registry/stylePresets';
import { planStageProps } from '@/components/three/composables/useCombatStage';
import { EMISSIVE_MIN_ROUGHNESS, buildMaterial, resolvePartColor } from '@/components/three/primitives/buildProceduralModel';
import { LOCATIONS } from '@/data/config_locations';
import { ARCHETYPE_BUILDERS } from '@/components/three/registry/parts';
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
    // 只数 part 上的强度是**自证式**断言 —— 缺 `emissive` 槽时材质层把发光色落到 #000000，
    // 件数照样数得出 1 而画面上一片不亮。这条守卫此前正是这样全绿而宝箱实际零发光。
    expect(prop('treasure').recipe.palette.emissive, '宝箱锁孔写了强度却缺 emissive 槽 —— 上面数出来的"微光"是假的').toBeTruthy();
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

  it('史莱姆前瞻配方：13 件 / 5 种基元 / 2 枚金属件，且不得引用 emissive 槽或近黑部件', () => {
    // 该配方当前不可达（注册表无条目、config_mobs 无模板）。这里守的是"将来若挂上去不至于
    // 退回一颗球"，因此按文档声称的件数**逐条等值**卡死，而不是宽泛的 ≥6/≥3/≥1。
    const all = flatten(ARCHETYPE_BUILDERS.slime.build());
    expect(all.length, '件数与文档不符（文档：13 件）').toBe(13);
    expect(new Set(all.map(p => p.shape)).size, '基元种类与文档不符（文档：5 种）').toBe(5);
    expect(all.filter(p => (p.metalness ?? 0) > 0).length, '金属件与文档不符（文档：2 枚）').toBe(2);

    // BUG-002：旧断言只查 'emissive' 槽，换成纯黑字面色仍能通过。这里补齐两条：
    // ① 不得引用 emissive 槽（该原型没有登记调色板，槽位语义不存在）；
    // ② 任何字面色都不得近黑（亮度 < 0.06），否则"多了一件"其实是"多了一块黑洞"。
    const hexLuma = (hex: string): number => {
      const v = hex.replace('#', '');
      const full = v.length === 3 ? v.split('').map(c => c + c).join('') : v;
      const r = parseInt(full.slice(0, 2), 16) / 255;
      const g = parseInt(full.slice(2, 4), 16) / 255;
      const b = parseInt(full.slice(4, 6), 16) / 255;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    expect(all.some(p => p.color === 'emissive'), '引用了未登记的 emissive 槽').toBe(false);
    for (const p of all) {
      if (typeof p.color === 'string' && p.color.startsWith('#')) {
        expect(hexLuma(p.color), `部件使用了近黑色 ${p.color}（等同于少一件）`).toBeGreaterThan(0.06);
      }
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

// ==================== 战斗舞台身份层道具 ====================

/** 调色板槽位取色（缺槽返回空串，交给调用方判合法性） */
function slot(entry: ModelEntry, name: 'body' | 'secondary' | 'accent' | 'emissive'): string {
  return (entry.recipe.palette[name] as string | undefined) ?? '';
}

function hexMean(hex: string): number {
  return [1, 3, 5].reduce((acc, i) => acc + Number.parseInt(hex.slice(i, i + 2), 16), 0) / 3;
}

function hexWarmth(hex: string): number {
  return Number.parseInt(hex.slice(1, 3), 16) - Number.parseInt(hex.slice(5, 7), 16);
}

/** 火盆的判别件：宽口矮筒的铁盆（口径 ≥ 0.2、筒高 ≤ 0.25） */
function bowlParts(parts: ModelPart[]): ModelPart[] {
  return parts.filter(p => p.shape === 'cylinder' && (p.args?.[0] ?? 0) >= 0.2 && (p.args?.[2] ?? 1) <= 0.25);
}

describe('战斗舞台身份层道具的水位与判别特征（火盆 / 残柱 / 碎石）', () => {
  const brazier = resolveModel('prop', 'stage_brazier').entry;
  const monolith = resolveModel('prop', 'stage_monolith').entry;
  const grit = resolveModel('prop', 'stage_grit').entry;

  it('三件都必须真的摆得出来（摆位层给得出、注册表查得到），否则水位是假成绩', () => {
    const planned = planStageProps(9);
    for (const kind of ['brazier', 'monolith', 'grit'] as const) {
      const items = planned.filter(p => p.kind === kind);
      expect(items.length, `身份层 ${kind} 一件都摆不出来`).toBeGreaterThanOrEqual(1);
      for (const item of items) {
        const entry = resolveModel('prop', item.modelId).entry;
        expect(entry.recipe.parts.length, `${item.modelId} 在注册表里查不到配方`).toBeGreaterThan(0);
      }
    }
    expect(new Set(planned.map(p => p.modelId)).size, '三层共用同一份配方，画面里没有三层').toBe(3);
  });

  it('火盆必须读得出"被人搬进场里的器具"：三爪底座 + 铁盆 + 盆沿之上的炭火与火苗', () => {
    const p = profile(brazier.recipe.parts);
    expect(p.parts, `火盆只有 ${p.parts} 件，回到"一根杆顶个碗"`).toBeGreaterThanOrEqual(10);
    expect(p.shapes, `火盆只有 ${p.shapes} 种基元`).toBeGreaterThanOrEqual(4);
    expect(p.metal, `火盆金属件 ${p.metal} 个 —— 铁器零金属就是木石质感`).toBeGreaterThanOrEqual(4);
    expect(p.emissive, `火盆发光件 ${p.emissive} 个，撑不起"这里有一团真的火"`).toBeGreaterThanOrEqual(4);
    expect(brazier.recipe.height, '火盆矮过单位身高，会被两军挡成看不见').toBeGreaterThanOrEqual(1.0);
    // 铁盆是这件道具的判别件：没有盆，三根火苗就是一束插在地上的火把
    expect(bowlParts(p.all).length, '火盆没有宽口矮筒的铁盆，与火把 / 营火分不开').toBeGreaterThanOrEqual(1);
    // 三爪底座：一件底座给不出"器具感"，放射状三条脚才读得出"被摆在这里的"
    const feet = p.all.filter(q => q.shape === 'box' && (q.args?.[2] ?? 0) >= 0.3 && (q.position?.[1] ?? 1) <= 0.06);
    expect(feet.length, '三爪底座被省成一件，读不出器具感').toBeGreaterThanOrEqual(3);
    // 炭火与火苗必须在盆沿（筒顶 ≈ 0.765）之上：埋在盆里等于没生火
    const bowl = bowlParts(p.all)[0];
    const bowlTop = (bowl.position?.[1] ?? 0) + (bowl.args?.[2] ?? 0) / 2;
    for (const glow of p.all.filter(q => (q.emissiveIntensity ?? 0) > 0)) {
      expect(glow.position?.[1] ?? 0, `发光件 ${glow.position?.[1]} 没探出盆沿 ${bowlTop}，会被盆挡掉`).toBeGreaterThan(bowlTop);
    }
  });

  it('火苗一律朝上（与熔岩口"全贴地"正相反）—— 朝向是这两件唯一能分开的语义', () => {
    const p = profile(brazier.recipe.parts);
    expect(downCones(p.all).length, '火盆里出现了倒挂的锥，与悬浮体的焰尾 / 无面者的触须撞形').toBe(0);
    const flames = p.all.filter(q => q.shape === 'cone');
    expect(flames.length, '火苗不足三根，读不出跳动的一簇火').toBeGreaterThanOrEqual(3);
    for (const flame of flames) {
      expect(flame.position?.[1] ?? 0, '火苗沉到铁盆以下，会被盆体挡成看不见').toBeGreaterThanOrEqual(0.8);
    }
    // 反向判据：熔岩口全贴地、火盆必须立起来，两者同为"地上一摊橙红"，只有朝向能分
    const vent = profile(resolveModel('prop', 'lava_vent').entry.recipe.parts);
    expect(vent.all.some(q => (q.position?.[1] ?? 0) > 0.2), '熔岩口立起来了 —— 会与火盆撞形，本批的判别前提失效').toBe(false);
    expect(bowlParts(vent.all).length, '熔岩口长出了铁盆，与火盆无法区分').toBe(0);
  });

  it('火盆发光件遵守"底色压黑 + 发光色饱和 + 强度留在线性段"（真机奶黄坑）', () => {
    const em = slot(brazier, 'emissive');
    expect(em, '火盆调色板没有 emissive 槽，配方里的 emissiveIntensity 渲不出光').toMatch(/^#[0-9a-fA-F]{6}$/);
    const channels = [1, 3, 5].map(i => Number.parseInt(em.slice(i, i + 2), 16));
    expect(
      Math.max(...channels) - Math.min(...channels),
      `火盆发光色 ${em} 过浅 —— ACES 亮部会把它渲成一颗白球`,
    ).toBeGreaterThanOrEqual(70);
    for (const glow of profile(brazier.recipe.parts).all.filter(q => (q.emissiveIntensity ?? 0) > 0)) {
      expect(glow.color, '发光件底色写成了槽位名 —— 与盆体同色会糊成一团').not.toBe('emissive');
      expect(
        hexMean(glow.color ?? '#ffffff'),
        `发光件底色 ${glow.color} 过亮 —— 强灯的漫反射项会把橙洗成奶黄`,
      ).toBeLessThanOrEqual(40);
      const ei = glow.emissiveIntensity ?? 0;
      expect(ei, `发光件强度 ${ei} 过高 —— ACES 把三通道一起压进白`).toBeLessThanOrEqual(1.6);
      expect(ei, `发光件强度 ${ei} 过低 —— 空转旋钮`).toBeGreaterThanOrEqual(0.45);
    }
  });

  it('残柱只做剪影：一件不发光、要歪、要够高，且不抢火盆的亮点', () => {
    const p = profile(monolith.recipe.parts);
    // 发光源全台只留火盆炭火与中线接缝两处；背景层再亮就是第三个抢视线的亮点
    expect(p.emissive, '残柱长出发光件 —— 背景层会抢走火盆唯一的暖味，还会被读成传送门').toBe(0);
    expect(p.parts, `残柱只有 ${p.parts} 件，读不出"断过"`).toBeGreaterThanOrEqual(6);
    expect(p.shapes, `残柱只有 ${p.shapes} 种基元`).toBeGreaterThanOrEqual(3);
    expect(monolith.recipe.height, '残柱不够高，压不出两军身后的背景层').toBeGreaterThanOrEqual(1.8);
    // 一整排笔直的柱子读成"复制粘贴的栅栏"，歪掉才读得出废墟
    const tilted = p.all.filter(q => Math.abs(q.rotation?.[2] ?? 0) >= 0.03);
    expect(tilted.length, '柱身与第二截都没有侧倾 —— 笔直指柱是神庙不是废墟').toBeGreaterThanOrEqual(2);
    expect(verticalSlits(p.all).length, '风化竖裂缝没了，柱面读不出石头的细节').toBeGreaterThanOrEqual(1);
    // 断口必须是压扁的多面体：干净的盒子顶读成"整齐地锯断了"
    expect(
      p.all.some(q => q.shape === 'icosahedron' && (q.scale?.[1] ?? 1) <= 0.6 && (q.position?.[1] ?? 0) >= 1.8),
      '断口不是压扁的多面体，崩断的轮廓立不起来',
    ).toBe(true);
  });

  it('碎石是贴地的石色纹理：全部贴地、零发光零金属、比地台亮一档且不偏冷（曾是碎冰）', () => {
    const p = profile(grit.recipe.parts);
    for (const q of p.all) {
      expect(q.position?.[1] ?? 1, `碎石有件立到 ${q.position?.[1]} —— 立起来就成了第二个残柱`).toBeLessThanOrEqual(0.12);
    }
    expect(p.emissive, '碎石发光 —— 全台会出现第三个亮点').toBe(0);
    expect(p.metal, '碎石有金属件 —— 碎石是石头不是铁渣').toBe(0);
    expect(p.parts, `碎石只有 ${p.parts} 件，补不上地面纹理`).toBeGreaterThanOrEqual(5);
    expect(p.shapes, `碎石只有 ${p.shapes} 种基元`).toBeGreaterThanOrEqual(4);
    // 石板（扁平盒）是判别件：只有碎岩的话，俯角下是一堆圆点
    expect(
      p.all.filter(q => q.shape === 'box' && (q.args?.[1] ?? 1) <= 0.08).length,
      '石板没了，碎石读成"撒了一把圆点"而不是"铺过石板、碎了一半"',
    ).toBeGreaterThanOrEqual(1);
    // 必须比地台亮一档才读得出"有东西铺在上面"，同反照率等于没铺
    const body = slot(grit, 'body');
    expect(
      hexMean(body) - hexMean(COMBAT_STAGE_ENV.groundColor),
      `碎石底色 ${body} 与地台 ${COMBAT_STAGE_ENV.groundColor} 反照率差过小，满图里读不出地面纹理`,
    ).toBeGreaterThanOrEqual(6);
    // 冷色碎石真机上读成碎冰（第一版 #4e5a66 就是这个观感），必须留在中性石色一侧
    expect(hexWarmth(body), `碎石底色 ${body} 偏冷 —— 会渲成一地碎冰`).toBeGreaterThanOrEqual(-12);
  });

  it('三层两两不得共用「原型 + 调色板」，也不得与探索侧同语义道具撞原型', () => {
    const entries: Array<[string, ModelEntry]> = [
      ['火盆', brazier],
      ['残柱', monolith],
      ['碎石', grit],
    ];
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const [na, a] = entries[i];
        const [nb, b] = entries[j];
        expect(a.recipe.archetype, `${na} 与 ${nb} 同原型`).not.toBe(b.recipe.archetype);
        expect(
          JSON.stringify(a.recipe.palette),
          `${na} 与 ${nb} 同调色板 —— 同框只能靠轮廓，而两者轮廓差本就靠件数撑着`,
        ).not.toBe(JSON.stringify(b.recipe.palette));
      }
    }
    // 火盆与营火同为"一团火"，必须走不同原型（同一批玩家会两个场景都见到）
    expect(brazier.recipe.archetype).not.toBe(resolveCellProp('rest').entry.recipe.archetype);
    expect(brazier.recipe.archetype).not.toBe(resolveModel('prop', 'lava_vent').entry.recipe.archetype);
  });
});

// ==================== 发光件的渲色纪律 ====================

/**
 * 发光槽的彩度下界（max−min）。浅发光色在 ACES 亮部会被整颗抬成白球 —— 真机证据：怨灵原本挂
 * `#8ab0c8`（彩度 62）在强度 1.25 × 曝光 1.4 下合成成白球，压深到 `#4a9ae0`（150）后模型窗
 * 彩度从 39.6 回到 43、过曝占比从 0.273% 降到 0.114%。
 */
const GLOW_MIN_CHROMA = 70;

/**
 * 发光槽的**均值上界** —— 第八批补上的另一半。
 *
 * 这条守卫原先只钉彩度，于是 `#ffe9a0`（彩度 95、均值 216）这类"又亮又浅"的槽位照样全绿，
 * 而真机上它是神龛顶上一块**白六边形**。与第七批中线接缝"只钉下界等于允许往亮了改"是同一条
 * 漏口。上界取 130 的依据是已验证的两级真机数据：`#ff6a1e`（均值 140）@1.6 → (237,202,102) 奶黄；
 * `#ff4a12`（115.7）@1.15 → (252,155,40) 饱和橙；`#e8480f`（106.3）@1.45 火盆同样成立。
 */
const GLOW_MAX_MEAN = 130;

/** 发光件**底色**的均值上界（近黑）。底色与发光色同源 = 漫反射项与自发光项同色相加 → 粉白 */
const GLOW_ALBEDO_MAX_MEAN = 40;

/** 强度上下界：越上界进 ACES 亮部肩线（三通道一起压进白），越下界是空转旋钮（与不铺分不出来） */
const GLOW_INTENSITY_MIN = 0.45;
const GLOW_INTENSITY_MAX = 1.6;

/**
 * 探索档格道具的强度上界 —— 比共享带更紧，取的是**已验收参照件**的那一档。
 *
 * 上一批逐件真机验收过的熔岩口浆池是 `#ff4a12`@1.15，4× 裁剪量到饱和橙；本批把探索侧九件
 * 格道具的发光件全部收到 1.2 以内，使它们与那个参照件同档。战斗舞台的火盆留在 1.45 —— 那是
 * 第七批逐件真机验收过的观感，且战斗档的灯光比探索档弱，同一个数不会翻白，把它压下来等于拿
 * 没验过的值去改已验收的东西，故只受上面的共享带约束。
 */
const EXPLORATION_GLOW_MAX_INTENSITY = 1.2;

function hexChroma(hex: string): number {
  const channels = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
  return Math.max(...channels) - Math.min(...channels);
}

/**
 * 探索侧与战斗舞台里**真正会渲染**的发光道具
 *
 * 覆盖范围刻意只到道具。角色与怪物身上的发光件（职业武器符文、元素核心、怨灵焰尾、无面者脓疱）
 * 已在第五、七批按同一条纪律逐件调过；而登记表里还有一大批"写了 `emissiveIntensity` 却没有
 * `emissive` 槽"的条目（`head()` 给全部 biped / quadruped 点的双眼，60 多个登记项命中），
 * 它们的症状是**眼睛根本不发光**，不是渲成粉白 —— 那是"该不该给这些怪配发光眼"的设计决定，
 * 要连带改 60 多份调色板，不属于本批顺手改的活，留作候选批次单独定性。
 */
const GLOW_PROPS: Array<{ label: string; entry: ModelEntry }> = [
  ...VISIBLE_PROPS.map(cellType => ({ label: `格子 ${cellType}`, entry: prop(cellType) })),
  { label: '熔岩口', entry: resolveModel('prop', 'lava_vent').entry },
  { label: '火盆', entry: resolveModel('prop', 'stage_brazier').entry },
];

describe('发光件的渲色纪律（真机"粉白灯泡"坑：底色压黑 + 发光色双向卡 + 强度留在线性段）', () => {
  function glowOf(entry: ModelEntry): ModelPart[] {
    return flatten(entry.recipe.parts).filter(p => (p.emissiveIntensity ?? 0) > 0);
  }

  it('写了 emissiveIntensity 就必须有 emissive 槽；配了槽也必须真的有人用它', () => {
    for (const { label, entry } of GLOW_PROPS) {
      const glow = glowOf(entry);
      const em = slot(entry, 'emissive');
      if (glow.length > 0) {
        // 材质层在缺槽时把 emissive 落到 #000000（buildProceduralModel），强度写得再高也是
        // 不发光的灰块。宝箱是这一条的既有受害者：配方给锁孔写了 1.1，调色板没这一槽，
        // 而"宝箱自发光件 ≥1"只数 part 上的强度，从不看调色板 —— 守卫全绿而实际零发光。
        expect(em, `${label}：配方写了 ${glow.length} 个发光件，调色板却没有 emissive 槽 —— 渲出来是不发光的灰块`)
          .toMatch(/^#[0-9a-fA-F]{6}$/);
      } else {
        expect(em, `${label}：配了 emissive 槽却一件发光件都没有 —— 死配置会让下一次改色改到错的地方`).toBe('');
      }
    }
  });

  it('发光槽双向卡：彩度 ≥ 70 且通道均值 ≤ 130（只钉彩度等于允许往亮了改）', () => {
    for (const { label, entry } of GLOW_PROPS) {
      const em = slot(entry, 'emissive');
      if (!em) continue;
      expect(em, `${label} 的发光槽不是合法十六进制色`).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(hexChroma(em), `${label} 发光色 ${em} 彩度不足 —— 浅发光色在 ACES 亮部会渲成一颗白球`)
        .toBeGreaterThanOrEqual(GLOW_MIN_CHROMA);
      expect(hexMean(em), `${label} 发光色 ${em} 过亮（均值 ${hexMean(em).toFixed(1)}）—— 已站进 ACES 的亮部肩线，观感是粉白而不是更亮`)
        .toBeLessThanOrEqual(GLOW_MAX_MEAN);
    }
  });

  it('发光件底色必须是专用的近黑反照率，不得复用任何调色板槽位', () => {
    for (const { label, entry } of GLOW_PROPS) {
      for (const p of glowOf(entry)) {
        // 必须是字面量近黑，而不是 'emissive' / 'secondary' 之类的槽位名：槽位是**结构件**在用的
        // 颜色，发光件跟着它走，别人把结构件调亮一档就把发光件悄悄洗回粉白 —— 第五批熔岩口
        // 第一版正是 `color: 'emissive'` 被真机推翻的。
        expect(p.color ?? '', `${label} 的发光件底色写成 ${p.color} —— 底色与发光色同源会渲成粉白灯泡`)
          .toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(hexMean(p.color ?? '#ffffff'), `${label} 发光件底色 ${p.color} 过亮 —— 强灯下的漫反射项会把发光色洗成白`)
          .toBeLessThanOrEqual(GLOW_ALBEDO_MAX_MEAN);
      }
    }
  });

  it('发光件强度全部留在 ACES 线性段 0.45 ~ 1.6', () => {
    for (const { label, entry } of GLOW_PROPS) {
      for (const p of glowOf(entry)) {
        const ei = p.emissiveIntensity ?? 0;
        expect(ei, `${label} 发光件强度 ${ei} 过高 —— ACES 把三通道一起压进白，颜色会洗成粉白`)
          .toBeLessThanOrEqual(GLOW_INTENSITY_MAX);
        expect(ei, `${label} 发光件强度 ${ei} 过低 —— 满图里与不发光分不出来，属于空转旋钮`)
          .toBeGreaterThanOrEqual(GLOW_INTENSITY_MIN);
      }
    }
  });

  it('探索档格道具的强度另卡 ≤1.2（与逐件验收过的参照件同档，比共享带更紧）', () => {
    for (const cellType of VISIBLE_PROPS) {
      for (const p of glowOf(prop(cellType))) {
        const ei = p.emissiveIntensity ?? 0;
        expect(ei, `格子 ${cellType} 发光件强度 ${ei} 越出探索档天花板 —— 与逐件验收过的熔岩口（1.15）不同档`)
          .toBeLessThanOrEqual(EXPLORATION_GLOW_MAX_INTENSITY);
      }
    }
  });

  it('陷阱的两块大金属盘不得是近白镜面（近景裁剪量到均值 173.9 / 彩度 23，满图粉白头号来源）', () => {
    const entry = prop('trap');
    const all = flatten(entry.recipe.parts);
    const discs = all.filter(p => p.shape === 'cylinder' && (p.args?.[0] ?? 0) >= 0.25);
    expect(discs.length, '底盘与触发板少了一块，陷阱读不出"一块铁盘上的夹子"').toBeGreaterThanOrEqual(2);
    for (const d of discs) {
      // 金属材质的反照率是拿去**染镜面反射**的色：近白的钢色 + 五盏强灯 = 一面粉白镜子
      const resolved = resolvePartColor(d.color, entry.recipe.palette);
      expect(hexMean(resolved), `陷阱金属盘反照率 ${d.color} → ${resolved} 过亮 —— 金属用它染色，近白就是镜子`).toBeLessThanOrEqual(170);
      expect(d.roughness ?? 0.5, `陷阱金属盘粗度 ${(d.roughness ?? 0.5).toFixed(2)} 太光滑 —— 高光会聚成一团白`).toBeGreaterThanOrEqual(0.5);
    }
    // 压镜面不能顺手把铁器语言一起抹掉：夹臂 / 齿 / 轴心这些小件仍要留高金属度做反光焦点
    expect(all.filter(p => (p.metalness ?? 0) >= 0.8).length, '小件金属度被一并抹平，陷阱不再是铁器').toBeGreaterThanOrEqual(2);
  });

  it('同一场景里的发光道具不得共用发光槽（篝火 / 熔岩口 / 火盆 / 传送门各读各的颜色）', () => {
    const seen = new Map<string, string>();
    for (const { label, entry } of GLOW_PROPS) {
      const em = slot(entry, 'emissive');
      if (!em) continue;
      const dup = seen.get(em);
      expect(dup, `${label} 与 ${dup ?? '自身'} 共用发光色 ${em} —— 同屏两团同色发光读不出语义差别`).toBeUndefined();
      seen.set(em, label);
    }
  });

  /**
   * 发光件的**镜面高光**纪律（第九批真机取证）
   *
   * 断言必须打在 `buildMaterial` 的**产出**上，不能打在配方上：配方里确实有发光件写着低粗度
   * （第七批给熔岩口写的 0.30~0.50，想做"岩浆湿亮感"），那正是被真机推翻的写法，
   * 由材质层统一钳住。若哪天有人把 `buildMaterial` 里的钳制删掉，本条会立刻红 ——
   * 这才是守卫，而不是把配方里的数字再抄一遍。
   *
   * 实测依据（神龛灯火 tight crop，逐项消融后还原）：冷补光 `#4a7fe0 @ 3.2` 在粗度 0.75 的宽
   * GGX 瓣上糊出一枚发白三角面，7.91% 的高亮像素蓝通道 ≥95（同件其余面 72）；关掉那盏灯或
   * 把粗度提到 0.85，同一扇窗 7.91% → 0.01%，而平均亮度只从 191.7 掉到 191.1（不是压暗换彩度）。
   * `envMapIntensity` 1→0 与其余四盏灯逐项消融**一字不动** —— 探索场景 `scene.environment`
   * 实测为 null，来源只有直接高光，不是环境贴图。
   */
  it('发光件经材质层后粗度不得低于下限（自发光件不吃镜面高光，否则被冷补光洗成粉白）', () => {
    // 水位线写死在测试里，**不引用** EMISSIVE_MIN_ROUGHNESS：守卫要是拿被守卫的那个常量当尺子，
    // 把 0.9 改成 0.3 就同时改掉了尺子和被量的东西，守卫全绿而粉白高光原样回来 —— 宝箱那条
    // "自发光件 ≥1" 的自证式假守卫就是这么产生的。常量单独另卡一条。
    const GLOW_MIN_ROUGHNESS = 0.9;
    expect(EMISSIVE_MIN_ROUGHNESS, `材质层下限 EMISSIVE_MIN_ROUGHNESS 被降到 ${EMISSIVE_MIN_ROUGHNESS} —— 低于真机取证的水位线 ${GLOW_MIN_ROUGHNESS}（0.85 起高光才归零）`)
      .toBeGreaterThanOrEqual(GLOW_MIN_ROUGHNESS);
    for (const { label, entry } of GLOW_PROPS) {
      const em = slot(entry, 'emissive');
      for (const p of glowOf(entry)) {
        const mat = buildMaterial({
          color: resolvePartColor(p.color, entry.recipe.palette),
          metalness: p.metalness,
          roughness: p.roughness,
          emissive: em || undefined,
          emissiveIntensity: p.emissiveIntensity,
          opacity: p.opacity,
        });
        expect(
          mat.roughness,
          `${label} 的发光件最终粗度 ${mat.roughness}（配方写 ${p.roughness ?? '缺省 0.75'}）低于水位线 ${GLOW_MIN_ROUGHNESS}` +
            ` —— 冷补光 #4a7fe0@3.2 会在光滑的发光件上糊出一枚发白面（真机：7.91% 高亮像素蓝通道 ≥95，同件其余面 72）`,
        ).toBeGreaterThanOrEqual(GLOW_MIN_ROUGHNESS);
      }
    }
  });

  it('粗度下限只管真的在发光的件（缺槽件与结构件不得被顺手钳成哑光）', () => {
    const glow = buildMaterial({ color: '#1a0508', emissive: '#e08a10', emissiveIntensity: 1.05, roughness: 0.2 });
    expect(glow.roughness, '发光件没被钳到下限，真机上那枚粉白高光会原样回来').toBeGreaterThanOrEqual(0.9);

    // 缺 emissive 槽的件（60 多条登记项的发光眼就是这种）实际不发光，钳它只是白拿一块哑光
    const dull = buildMaterial({ color: '#1a0508', emissiveIntensity: 1.05, roughness: 0.2 });
    expect(dull.emissive.getHexString(), '缺 emissive 槽时材质层仍须落到 #000000（配了等于没配）').toBe('000000');
    expect(dull.roughness, '不发光的件被顺手钳成哑光 —— 下限的作用域越界了').toBe(0.2);

    // 结构件的反光语言是**故意**光滑的，下限不许顺手把它抹平
    const structural = buildMaterial({ color: '#6e7480', metalness: 0.75, roughness: 0.3 });
    expect(structural.roughness, '结构件粗度被下限覆盖 —— 金属反光焦点没了，"看起来粗糙"会回来').toBe(0.3);
  });
});

// ==================== 非发光亮色反照率的饱和纪律（第十批真机取证） ====================

/**
 * 神龛两侧幡（`accent` 槽）反照率的均值上界 —— **不是**发光槽，上面那套发光色双向卡管不到它。
 *
 * 真机依据（火山主题默认远景机位，画布 5056×2340，逐项消融后还原）：满图"米黄/象牙白"像素
 * （亮度 ≥200 且 R ≥220 且 B ≥150）共 3039 个，隐藏神龛那 28 块 `0.05×0.42` 的薄板一次掉到 756
 * （−77%），满图最亮从 (248,230,189) 回到 (225,227,225)。旧值 `#ffd76a` 均值 192。
 *
 * **镜面解释已否证**，别照着第九批那条抄：把这件粗度从 0.75 提到 1.0，米黄占比从 0.026% 反而
 * **升**到 0.038%、metalness 归零升到 0.042%；真正的主导项是主平行光 `#ffe0c0@3.0` 的**漫反射**
 * （关掉它米黄掉到 0.002%，−92%）。所以这条守卫卡的是反照率本身，不是粗度。
 *
 * 上界取 160 的依据是候选值扫描：`#ffd76a`（192）渲成米黄、`#c8912a`（129）近景裁剪窗内米黄归零
 * 且窗内亮度只降 0.7%。留 30 的余量给"以后换个稍亮的金"，但不允许再回到 192 那一档。
 */
const BANNER_MAX_MEAN = 160;

/**
 * 均值下界 —— 反向那一半。真机扫到过 `#a87a20`（107）与 `#8a6a1a`（57）：数值上更"不过曝"，
 * 观感上从暗金滑向古铜、再滑向橄榄木片。两侧幡是神龛与 Boss 传送门的判别件之一（神龛是实心塔
 * 带两侧幡，传送门是空心门），把它压成木片等于用一个新缺陷换一个旧缺陷。
 */
const BANNER_MIN_MEAN = 110;

/** 彩度下界：均值落在带内但彩度塌掉，读出来就是一块灰木片，同样不认 */
const BANNER_MIN_CHROMA = 70;

describe('神龛金幡的反照率饱和纪律（整幅 hot 0.44% 合格、局部却成片米黄 —— 第十批分格普查抓到的那一片）', () => {
  /** 神龛配方里真正用 accent 槽的件 */
  function bannerParts() {
    const entry = prop('event');
    return flatten(entry.recipe.parts).filter(p => p.color === 'accent');
  }

  it('accent 槽必须真的被配方用掉（否则下面那条水位线是死配置）', () => {
    // 第八批宝箱那条"自发光件 ≥1"的教训：守卫只数配方里写的数字、从不看槽位是否真的被消费，
    // 结果调色板缺槽时材质层落到 #000000，守卫全绿而实际零发光。这里先钉住"有人用"。
    expect(bannerParts().length, '神龛配方不再有人用 accent 槽 —— 水位线就成了自证式死配置').toBeGreaterThanOrEqual(2);
  });

  it('accent 双向卡：均值留在 110~160 且彩度 ≥70（越上界渲成米黄、越下界压成暗棕木片）', () => {
    const hex = slot(prop('event'), 'accent');
    expect(hex, '神龛缺 accent 槽 —— 两侧幡会落到材质层缺省的 #000000').toMatch(/^#[0-9a-fA-F]{6}$/);
    const mean = hexMean(hex);
    expect(mean, `神龛幡反照率 ${hex}（均值 ${mean.toFixed(1)}）越过上界 ${BANNER_MAX_MEAN} —— 薄板法线正对主平行光 #ffe0c0@3.0，`
      + '漫反射项直接顶穿 ACES 亮部肩线，真机满图米黄像素 77% 出自这 28 块板（旧值 #ffd76a 均值 192）')
      .toBeLessThanOrEqual(BANNER_MAX_MEAN);
    expect(mean, `神龛幡反照率 ${hex}（均值 ${mean.toFixed(1)}）低于下界 ${BANNER_MIN_MEAN} —— 米黄是被压掉了，`
      + '但两侧幡是神龛与 Boss 传送门的判别件，压成暗棕木片等于拿一个新缺陷换一个旧缺陷')
      .toBeGreaterThanOrEqual(BANNER_MIN_MEAN);
    expect(hexChroma(hex), `神龛幡反照率 ${hex} 彩度不足 ${BANNER_MIN_CHROMA} —— 均值在带内也会读成灰木片，不再是金色`)
      .toBeGreaterThanOrEqual(BANNER_MIN_CHROMA);
  });

  it('两侧幡仍是"两块细长竖板"（隐藏它能让米黄归零，所以不许把它删掉来达标）', () => {
    const banners = bannerParts().filter(p => p.shape === 'box' && (p.args?.[0] ?? 1) <= 0.08 && (p.args?.[1] ?? 0) >= 0.3);
    expect(banners.length, '神龛的两块细长幡不见了 —— 用"删掉过曝的件"达标不是修，是毁判别件').toBeGreaterThanOrEqual(2);
  });
});
