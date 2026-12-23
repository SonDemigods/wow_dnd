/**
 * @fileoverview 程序化低模部件库（骨架原型 → 基元清单）
 * @description 3D 化改造 D0/D3：以 three 内置基元拼装人形 / 四足 / 龙形 / 元素 / 道具等低模。
 *
 *   为什么程序化而不是下载 glb：
 *   1. 无人工美术验收环节，程序化基元能保证全局风格统一（同一套哑光低模语言）；
 *   2. 零二进制资产 → 包体不增、无 Draco 解码器运行依赖、CI 体积闸天然满足；
 *   3. 配方是纯数据，可被单测全量遍历（glb 内容无法在 jsdom 断言）。
 *   `ModelEntry.path` 字段保留，未来逐条替换为 glb 即可无缝过渡。
 *
 *   坐标约定：Y 轴向上、模型面朝 +Z、脚底在 y=0，`height` 为标称身高（世界单位）。
 * @module components/three/registry/parts
 */

import type { BodyArchetype, ModelPalette, ModelPart, PaletteKey } from './model-types';

/** 基元缺省参数（配方未显式给 args 时兜底，保证 builder 永不越界取参） */
export const PART_DEFAULT_ARGS: Record<string, number[]> = {
  box: [0.2, 0.2, 0.2],
  sphere: [0.15, 16, 12],
  capsule: [0.08, 0.4, 4, 12],
  cylinder: [0.1, 0.1, 0.4, 12],
  cone: [0.12, 0.3, 12],
  icosahedron: [0.16, 0],
  torus: [0.3, 0.05, 8, 20],
  plane: [0.5, 0.5],
};

/** 缺省调色板（原型独立调用时兜底） */
export const NEUTRAL_PALETTE: ModelPalette = {
  body: '#8a8a92',
  secondary: '#5a5a64',
  accent: '#c8a24a',
};

/** 部件构造器（收敛对象字面量噪音） */
function part(shape: ModelPart['shape'], opts: Partial<ModelPart> = {}): ModelPart {
  return { shape, ...opts };
}

/** 四肢（沿 Y 轴的胶囊，总高 = length + 2×radius） */
function limb(radius: number, length: number, x: number, y: number, z: number, color: PaletteKey): ModelPart {
  return part('capsule', { args: [radius, length, 4, 10], position: [x, y, z], color });
}

/** 双腿（左右对称，脚底落在 y=0） */
function legs(radius: number, length: number, spread: number, color: PaletteKey): ModelPart[] {
  const y = (length + radius * 2) / 2;
  return [
    limb(radius, length, -spread, y, 0, color),
    limb(radius, length, spread, y, 0, color),
  ];
}

/** 单条手臂（可绕 X 轴前摆） */
function armSide(x: number, radius: number, length: number, y: number, color: PaletteKey, tiltX = 0): ModelPart {
  const node = limb(radius, length, x, y, 0, color);
  if (tiltX !== 0) node.rotation = [tiltX, 0, 0];
  return node;
}

/** 角（左右对称锥体） */
function horns(color: PaletteKey, spread: number, y: number, size: number): ModelPart[] {
  return ([-1, 1] as const).map(side =>
    part('cone', { args: [size, size * 3.2, 6], position: [side * spread, y, 0], rotation: [-0.4, 0, side * -0.4], color }),
  );
}

/** 尾巴（向 -Z 后方斜伸的胶囊） */
function tail(radius: number, length: number, y: number, color: PaletteKey): ModelPart {
  return part('capsule', {
    args: [radius, length, 4, 8],
    position: [0, y, -(length / 2 + radius)],
    rotation: [Math.PI / 2.35, 0, 0],
    color,
  });
}

/** 蝠翼（左右对称压扁锥体） */
function batWings(color: PaletteKey, y: number, span: number): ModelPart[] {
  return ([-1, 1] as const).map(side =>
    part('cone', {
      args: [span * 0.42, span, 4],
      position: [side * (span * 0.5 + 0.12), y, -0.16],
      rotation: [0.25, 0, side * -Math.PI / 2.1],
      scale: [1, 1, 0.18],
      color,
    }),
  );
}

/** 鸟翼（左右对称压扁盒） */
function birdWings(color: PaletteKey, y: number, span: number): ModelPart[] {
  return ([-1, 1] as const).map(side =>
    part('box', {
      args: [span, 0.06, span * 0.72],
      position: [side * (span * 0.5 + 0.08), y, -0.02],
      rotation: [0, 0, side * 0.35],
      color,
    }),
  );
}

/** 四足兽腿组（前后各一对） */
function fourLegs(
  radius: number,
  length: number,
  sideSpread: number,
  frontZ: number,
  backZ: number,
  color: PaletteKey,
): ModelPart[] {
  const y = (length + radius * 2) / 2;
  return [
    limb(radius, length, -sideSpread, y, frontZ, color),
    limb(radius, length, sideSpread, y, frontZ, color),
    limb(radius, length, -sideSpread, y, backZ, color),
    limb(radius, length, sideSpread, y, backZ, color),
  ];
}

/** 躯干盒（可选俯仰角，用于佝偻 / 前倾） */
function torso(w: number, h: number, d: number, y: number, color: PaletteKey, tiltX = 0): ModelPart {
  const node = part('box', { args: [w, h, d], position: [0, y, 0], color });
  if (tiltX !== 0) node.rotation = [tiltX, 0, 0];
  return node;
}

/** 头部（球体 + 双眼点缀），可覆盖落点 */
function head(radius: number, position: [number, number, number], color: PaletteKey, eyeColor: PaletteKey = 'accent'): ModelPart {
  return part('sphere', {
    args: [radius, 14, 10],
    position,
    color,
    children: [
      part('sphere', { args: [radius * 0.2, 6, 6], position: [-radius * 0.42, radius * 0.15, radius * 0.82], color: eyeColor, emissiveIntensity: 0.6 }),
      part('sphere', { args: [radius * 0.2, 6, 6], position: [radius * 0.42, radius * 0.15, radius * 0.82], color: eyeColor, emissiveIntensity: 0.6 }),
    ],
  });
}

/** 标准人形部件组（身高参数化） */
function humanoid(opts: {
  height: number;
  bulk: number;
  lean?: number;
  headColor?: PaletteKey;
  limbColor?: PaletteKey;
  bodyColor?: PaletteKey;
}): ModelPart[] {
  const { height, bulk, lean = 0 } = opts;
  const bodyColor = opts.bodyColor ?? 'secondary';
  const limbColor = opts.limbColor ?? 'secondary';
  const headColor = opts.headColor ?? 'body';
  const legLen = height * 0.44;
  const torsoH = height * 0.36;
  const halfW = 0.19 * bulk;
  const shoulderY = legLen + torsoH * 0.86;
  return [
    torso(halfW * 2.3, torsoH, halfW * 1.5, legLen + torsoH / 2, bodyColor, lean),
    head(height * 0.098, [0, legLen + torsoH + height * 0.09, 0], headColor),
    armSide(-halfW * 1.35, 0.072 * bulk, height * 0.34, shoulderY - height * 0.17, limbColor, lean * 1.4),
    armSide(halfW * 1.35, 0.072 * bulk, height * 0.34, shoulderY - height * 0.17, limbColor, lean * 1.4),
    ...legs(0.095 * bulk, legLen, halfW * 0.62, limbColor),
    part('box', { args: [halfW * 2.4, height * 0.055, halfW * 1.6], position: [0, legLen + torsoH * 0.06, 0], color: 'accent' }),
  ];
}

/** 人形通用挂点 */
function humanoidSockets(height: number): Record<string, [number, number, number]> {
  return {
    helm: [0, height * 0.93, 0],
    weapon: [-0.36, height * 0.55, 0.16],
    // 盾挂另一侧手掌（与 weapon 的 x 镜像、y 略低，盾面本来就压在手腕一线）
    shield: [0.36, height * 0.52, 0.16],
    chest: [0, height * 0.66, 0.14],
  };
}

/** 四足兽躯干组（含四肢与尾，供 quadruped / centaur / dragon 复用） */
function quadrupedBase(opts: { height: number; bulk: number; headAt: [number, number, number]; headRadius: number }): ModelPart[] {
  const { height, bulk } = opts;
  const bodyLen = height * 1.15 * bulk;
  const bodyH = height * 0.42;
  const legLen = height * 0.45;
  const bodyY = legLen + bodyH / 2;
  const sideSpread = 0.14 * bulk;
  return [
    part('box', { args: [0.3 * bulk, bodyH, bodyLen], position: [0, bodyY, 0], color: 'body' }),
    ...fourLegs(0.075 * bulk, legLen, sideSpread, bodyLen * 0.32, -bodyLen * 0.32, 'body'),
    tail(0.055 * bulk, height * 0.4, bodyY + bodyH * 0.2, 'body'),
    head(opts.headRadius, opts.headAt, 'body'),
  ];
}

/** 长身节段（龙尾 / 蛇身共用：沿 -Z 递减的球体串） */
function segments(count: number, startRadius: number, step: number, y: number, spacing: number, color: PaletteKey): ModelPart[] {
  const out: ModelPart[] = [];
  for (let i = 0; i < count; i++) {
    out.push(part('sphere', { args: [Math.max(0.03, startRadius - i * step), 10, 8], position: [0, y, -(i + 1) * spacing], color }));
  }
  return out;
}

/** 环绕核心分布的碎块（元素 / 触须共用） */
function ring(count: number, radius: number, shape: ModelPart['shape'], size: number, y: number, color: PaletteKey): ModelPart[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2;
    return part(shape, {
      args: shape === 'cone' ? [size, size * 4, 5] : [size, 0],
      position: [Math.cos(angle) * radius, y, Math.sin(angle) * radius],
      color,
    });
  });
}

/**
 * 熔岩件的**反照率**（不是发光色 —— 发光色走调色板的 emissive 槽）
 *
 * 真机截图连推两版才定下来，两条都得记下，否则一定会有人把它调回"看着更亮"的那一档：
 *
 *   1. **底色必须是暗色**。第一版发光件写 `color: 'emissive'`，底色也等于熔岩橙，而
 *      `MeshStandardMaterial` 的最终出色是「漫反射 × 光强 + emissive」。火山档挂着五盏灯
 *      （环境 2.2 + 主光 3.0 + 半球 1.2 + 冷补光 3.2 + 熔岩 6.5），漫反射那一项本身就已把橙
 *      顶到接近饱和，再叠 emissive 就把绿、蓝通道一起推上去。
 *   2. **强度不能靠堆**。渲染层走 ACES 电影级色调映射（TresJS 默认）× 曝光 1.45，它在亮部
 *      是一条把三通道一起往白里压的曲线：`#ff6a1e` 在强度 1.6 时合成到 (237, 202, 102) ——
 *      数值上"更亮"，观感上是**一摊奶黄**。同一份几何体把色换成更深的 `#ff4a12`、强度压到
 *      1.15，合成约 (252, 155, 40)，反而又亮又饱和。
 *
 * 所以发光件的正确调法是"**底色压黑 + 发光色压深 + 强度留在线性段**"，不是把 intensity 调大。
 * 上下限由 `styleConsistency` 守卫钉住（0.45 ~ 1.6），越界即失败。
 */
const SCORCHED_ROCK = '#2b0c04';

/**
 * 其余三族发光件的**反照率** —— 同一条纪律，只是按各自发光色的色相各配一档近黑
 * （均值都压在 15 上下，守卫按 ≤40 钉住，越亮即失败）。
 *
 * 第八批把这条纪律从"火山那一件"推广到探索侧全部发光道具。真机近景截图上那一片
 * **粉白灯泡**（篝火是淡粉白尖锥、水晶是粉白圆球、神龛顶是白六边形、Boss 门是发白的粉紫
 * 椭圆）不是灯不够亮 —— 同一张图底部的熔岩口颜色是对的，差别只在配方写法：这些道具的
 * 发光件底色写成 `color: 'emissive'`（= 底色就是发光色本身），漫反射项与自发光项同源，
 * 五盏强灯下三通道一起顶到饱和，ACES 再把它们压进白。
 *
 * 色相跟着各自的发光色走，是为了让"底色 = 发光色的暗版本"这件事在代码里自证；
 * 它们实际上都在黑附近，观感上由 `emissive` 槽说了算。
 */
const SHADOWED_GARNET = '#1a0508';
const SHADOWED_AMBER = '#171103';
const SHADOWED_AMETHYST = '#0e0418';

/** 骨架原型规格 */
export interface ArchetypeSpec {
  /** 部件工厂（按调色板展开部件树） */
  build: (palette: ModelPalette) => ModelPart[];
  /** 标称高度（世界单位，脚底到头顶） */
  height: number;
  /** 挂点表（socket 名 → 局部坐标） */
  sockets?: Record<string, [number, number, number]>;
}

const HUMAN_H = 1.72;
const STOCKY_H = 1.28;
const TALL_H = 2.15;

/** 原型总表（新增原型必须在此登记，否则 `Record<BodyArchetype,…>` 会被 tsc 拦下） */
export const ARCHETYPE_BUILDERS: Record<BodyArchetype, ArchetypeSpec> = {
  // ==================== 人形系 ====================
  biped: {
    height: HUMAN_H,
    sockets: humanoidSockets(HUMAN_H),
    build: () => humanoid({ height: HUMAN_H, bulk: 1 }),
  },
  biped_stocky: {
    height: STOCKY_H,
    sockets: humanoidSockets(STOCKY_H),
    build: () => humanoid({ height: STOCKY_H, bulk: 1.25 }),
  },
  biped_tall: {
    height: TALL_H,
    sockets: humanoidSockets(TALL_H),
    build: () => humanoid({ height: TALL_H, bulk: 1.12 }),
  },
  undead: {
    height: 1.66,
    sockets: humanoidSockets(1.66),
    build: () => [
      ...humanoid({ height: 1.66, bulk: 0.86, lean: 0.28, headColor: 'body', limbColor: 'body' }),
      part('box', { args: [0.5, 0.03, 0.3], position: [0, 1.02, 0.15], color: 'accent', opacity: 0.85 }),
    ],
  },
  demon: {
    height: 2.0,
    sockets: humanoidSockets(2.0),
    build: () => [
      ...humanoid({ height: 2.0, bulk: 1.18, headColor: 'body', limbColor: 'body' }),
      ...horns('accent', 0.11, 1.92, 0.07),
      tail(0.06, 0.7, 0.78, 'body'),
      ...batWings('secondary', 1.25, 0.95),
    ],
  },
  giant: {
    height: 3.1,
    sockets: humanoidSockets(3.1),
    build: () => [
      ...humanoid({ height: 3.1, bulk: 1.45, limbColor: 'body' }),
      part('box', { args: [0.9, 0.16, 0.42], position: [0, 2.35, 0.18], color: 'accent' }),
    ],
  },
  // ==================== 兽形系 ====================
  quadruped: {
    height: 0.95,
    build: () => [
      ...quadrupedBase({ height: 0.95, bulk: 1, headAt: [0, 0.78, 0.52], headRadius: 0.14 }),
      part('cylinder', { args: [0.07, 0.09, 0.28, 8], position: [0, 0.66, 0.42], rotation: [0.55, 0, 0], color: 'body' }),
    ],
  },
  quadruped_low: {
    height: 0.6,
    build: () => quadrupedBase({ height: 0.6, bulk: 1.05, headAt: [0, 0.42, 0.46], headRadius: 0.13 }),
  },
  centaur: {
    height: 2.3,
    sockets: humanoidSockets(2.3),
    build: () => [
      ...quadrupedBase({ height: 0.78, bulk: 1.15, headAt: [0, 0.62, 0.5], headRadius: 0.12 }),
      torso(0.46, 0.62, 0.3, 1.32, 'secondary', -0.08),
      head(0.17, [0, 1.78, 0], 'body'),
      armSide(-0.3, 0.075, 0.46, 1.36, 'body', 0.2),
      armSide(0.3, 0.075, 0.46, 1.36, 'body', 0.2),
    ],
  },
  bird: {
    height: 1.15,
    build: () => [
      part('sphere', { args: [0.26, 14, 10], position: [0, 0.62, 0], scale: [1, 1.15, 1.3], color: 'body' }),
      head(0.15, [0, 0.98, 0], 'body'),
      part('cone', { args: [0.07, 0.24, 6], position: [0, 0.96, 0.24], rotation: [Math.PI / 2, 0, 0], color: 'accent' }),
      ...birdWings('secondary', 0.62, 0.5),
      limb(0.035, 0.36, -0.09, 0.21, 0, 'accent'),
      limb(0.035, 0.36, 0.09, 0.21, 0, 'accent'),
      part('box', { args: [0.12, 0.3, 0.05], position: [0, 0.62, -0.3], rotation: [0.5, 0, 0], color: 'secondary' }),
    ],
  },
  insect: {
    height: 0.55,
    build: () => [
      part('sphere', { args: [0.19, 12, 8], position: [0, 0.26, 0.24], color: 'body' }),
      part('sphere', { args: [0.22, 12, 8], position: [0, 0.26, 0], color: 'body' }),
      part('sphere', { args: [0.26, 12, 8], position: [0, 0.26, -0.3], color: 'secondary' }),
      ...[0.16, 0, -0.18].flatMap(z =>
        ([-1, 1] as const).map(side =>
          part('cylinder', { args: [0.022, 0.016, 0.42, 5], position: [side * 0.24, 0.14, z], rotation: [0, 0, side * 0.75], color: 'secondary' }),
        ),
      ),
      ...horns('accent', 0.09, 0.4, 0.03),
    ],
  },
  serpent: {
    height: 0.8,
    build: () => [
      part('torus', { args: [0.3, 0.09, 8, 18], position: [0, 0.1, -0.05], rotation: [Math.PI / 2, 0, 0], color: 'body' }),
      part('torus', { args: [0.2, 0.08, 8, 16], position: [0, 0.26, -0.02], rotation: [Math.PI / 2.2, 0, 0], color: 'body' }),
      ...segments(3, 0.09, 0.015, 0.44, 0.16, 'body'),
      head(0.13, [0, 0.62, 0.06], 'body'),
      part('cone', { args: [0.05, 0.2, 5], position: [0, 0.6, 0.22], rotation: [Math.PI / 2, 0, 0], color: 'accent' }),
    ],
  },
  // ==================== 龙形系 ====================
  dragon: {
    height: 1.9,
    build: () => [
      part('box', { args: [0.5, 0.5, 1.0], position: [0, 0.82, 0], color: 'body' }),
      ...fourLegs(0.11, 0.5, 0.24, 0.3, -0.32, 'body'),
      part('cylinder', { args: [0.12, 0.16, 0.6, 8], position: [0, 1.18, 0.42], rotation: [0.75, 0, 0], color: 'body' }),
      head(0.19, [0, 1.42, 0.52], 'body'),
      part('cone', { args: [0.08, 0.26, 5], position: [0, 1.4, 0.72], rotation: [Math.PI / 2, 0, 0], color: 'secondary' }),
      ...horns('accent', 0.13, 1.58, 0.07),
      ...segments(5, 0.16, 0.025, 0.78, 0.24, 'body'),
      tail(0.09, 0.7, 0.62, 'body'),
      ...batWings('secondary', 1.18, 1.25),
    ],
  },
  wyrm: {
    height: 1.3,
    build: () => [
      ...segments(8, 0.2, 0.018, 0.28, 0.26, 'body'),
      part('cylinder', { args: [0.13, 0.17, 0.5, 8], position: [0, 0.7, 0.12], rotation: [0.6, 0, 0], color: 'body' }),
      head(0.19, [0, 0.98, 0.24], 'body'),
      ...horns('accent', 0.12, 1.12, 0.06),
      ...[0.2, -0.2].flatMap(z =>
        ([-1, 1] as const).map(side =>
          part('cone', { args: [0.06, 0.3, 4], position: [side * 0.2, 0.16, z], rotation: [0, 0, side * -0.5], color: 'secondary' }),
        ),
      ),
    ],
  },
  // ==================== 元素 / 构造 ====================
  /**
   * 史莱姆（**当前不可达**：无注册表条目、无敌人模板）
   *
   * 事实更正（BUG-001，2026-12-23 测试核验）：
   * - `resolveEnemyModel('slime')` 命不中注册表，回退 `DEFAULT_MOB_VISUAL`（`quadruped` 灰色占位），
   *   根本走不到这份配方；
   * - `createEnemy('slime')` 因 `config_mobs` 无该模板而返回 `null`，真实后果是**召唤物不出现**，
   *   不是"黑块上场"；
   * - 旧配方里 `color: 'emissive'` 经 `resolvePartColor` 解析为 `palette.emissive ?? palette.accent`，
   *   即回退到强调色（如 `#c8a24a`），也不会是纯黑。
   *
   * 那为什么保留重写后的版本：这是**给将来真实史莱姆怪准备的前瞻配方**，不是缺陷修复。
   * 回退会把一份已通过结构守卫的配方换回"一颗球 + 两只眼"的占位体，而真正让召唤物
   * 不出现的是"缺省 id 无模板"（已由 `useBossMechanics` 的失败上报 + 战斗日志显式化），
   * 与配方无关。配方本身零运行时成本（不可达 ⇒ 不会被构建）。
   *
   * 结构水位由 `styleConsistency` 的专职用例按本文件实际件数逐条钉住：
   * 13 件 / 5 种基元 / 2 枚金属件，且不得引用未登记调色板的 `emissive` 槽、不得出现近黑部件。
   */
  slime: {
    height: 0.62,
    build: () => [
      // 贴地盘：俯角下给半透明主体一个落点，否则像悬在地上的一张胶皮
      part('cylinder', { args: [0.34, 0.38, 0.02, 14], position: [0, 0.012, 0], color: 'secondary', opacity: 0.35, roughness: 0.95 }),
      // 胶体主体：横向摊开的椭球（史莱姆的剪影就是"扁"）
      part('sphere', { args: [0.32, 18, 14], position: [0, 0.26, 0], scale: [1.18, 0.78, 1.18], color: 'body', opacity: 0.8, roughness: 0.35 }),
      // 体内悬浮核与三粒气泡：accent / secondary 两档，透出胶体形成层次
      part('icosahedron', { args: [0.13, 0], position: [0, 0.27, 0], color: 'accent', opacity: 0.9, roughness: 0.5 }),
      part('sphere', { args: [0.045, 8, 6], position: [-0.14, 0.34, 0.16], color: 'secondary', opacity: 0.7 }),
      part('sphere', { args: [0.035, 8, 6], position: [0.1, 0.19, -0.2], color: 'secondary', opacity: 0.7 }),
      part('sphere', { args: [0.028, 8, 6], position: [0.19, 0.3, 0.08], color: 'secondary', opacity: 0.7 }),
      // 三滴下垂黏液：锥尖朝下、贴地外撇，读得出"边沿在淌"
      ...Array.from({ length: 3 }, (_, i) => {
        const a = (i / 3) * Math.PI * 2 + 0.3;
        return part('cone', {
          args: [0.07, 0.2, 6],
          position: [Math.cos(a) * 0.31, 0.1, Math.sin(a) * 0.31],
          rotation: [Math.PI + Math.sin(a) * 0.18, 0, -Math.cos(a) * 0.18],
          color: 'body',
          opacity: 0.72,
        });
      }),
      // 吞进去的战利品：两枚金属碎件，透过胶体读材质层次（本条配方的金属锚点）
      part('box', { args: [0.11, 0.05, 0.07], position: [-0.16, 0.16, -0.1], rotation: [0.2, 0.6, 0.35], color: 'accent', metalness: 0.8, roughness: 0.35 }),
      part('icosahedron', { args: [0.06, 0], position: [0.17, 0.2, 0.13], color: 'accent', metalness: 0.8, roughness: 0.4 }),
      // 两眼：贴在前表面（+Z），比旧版更靠外，侧向也能读出朝向
      part('sphere', { args: [0.05, 8, 8], position: [-0.12, 0.37, 0.27], color: 'accent' }),
      part('sphere', { args: [0.05, 8, 8], position: [0.12, 0.37, 0.27], color: 'accent' }),
    ],
  },
  elemental: {
    height: 1.35,
    build: () => [
      part('sphere', { args: [0.24, 16, 12], position: [0, 0.72, 0], color: 'emissive', emissiveIntensity: 1.1 }),
      ...ring(6, 0.44, 'icosahedron', 0.11, 0.55, 'body'),
      ...ring(4, 0.3, 'icosahedron', 0.08, 1.0, 'body'),
      part('torus', { args: [0.4, 0.03, 6, 20], position: [0, 0.72, 0], rotation: [Math.PI / 2, 0, 0], color: 'accent', opacity: 0.7 }),
    ],
  },
  construct: {
    height: 1.8,
    build: () => [
      part('box', { args: [0.62, 0.7, 0.44], position: [0, 1.05, 0], color: 'secondary' }),
      part('box', { args: [0.4, 0.34, 0.34], position: [0, 1.58, 0], color: 'body' }),
      part('box', { args: [0.24, 0.6, 0.24], position: [-0.46, 1.05, 0], color: 'secondary' }),
      part('box', { args: [0.24, 0.6, 0.24], position: [0.46, 1.05, 0], color: 'secondary' }),
      part('box', { args: [0.26, 0.7, 0.26], position: [-0.2, 0.35, 0], color: 'secondary' }),
      part('box', { args: [0.26, 0.7, 0.26], position: [0.2, 0.35, 0], color: 'secondary' }),
      part('sphere', { args: [0.07, 8, 8], position: [0, 1.6, 0.18], color: 'emissive', emissiveIntensity: 1.2 }),
    ],
  },
  /**
   * 悬浮能量体（怨灵 / 虚空行者 / 虚空行者宠物）
   *
   * 旧的是"一个发光球 + 一道环 + 一根倒锥"，只有 3 件：俯角下就是画面里的一颗灯泡，
   * 与 `elemental`（同样是一团发光球加碎片环）几乎无法区分 —— 而怨灵与元素怪在同一张
   * 怪物池里（`config_locations` 的多处 `enemies` 同时列出两者）。
   *
   * 判别特征定在**"离地悬浮"**这一条：
   *   - 底部三根朝下的焰尾 + 一圈贴地雾池 —— 说明它是飘着的，不是站着的；
   *     `elemental` 没有这两样，它是一团从地面长起来的碎块。
   *   - 双环交叉（主环 + 斜切副环）而不是单环，配合 5 枚环绕碎片形成"轨道"语言。
   *   - 半透明能量膜包在外层，让核心的光有个"被包住"的层次，而不是一颗裸露的灯泡。
   *
   * 发光件一律**底色走 secondary（调色板里的暗色槽）+ 发光色走 emissive**，
   * 理由与熔岩口同一条：`color: 'emissive'` 会让漫反射项与自发光项同色相加，
   * 经 ACES 亮部曲线一起压进白 —— 真机上渲成"粉白灯泡"。强度留在线性段（≤1.6）。
   */
  orb: {
    height: 1.1,
    build: () => [
      // 贴地雾池：给一个不接地的东西补"下面有东西"的落点，否则俯角下像贴在地图上的一张纸片
      part('cylinder', { args: [0.3, 0.36, 0.02, 12], position: [0, 0.02, 0], color: 'secondary', opacity: 0.32, roughness: 0.95 }),
      // 三根垂坠焰尾（尖端朝下）—— 悬浮语义的主要载体
      part('cone', { args: [0.13, 0.34, 6], position: [0, 0.4, 0], rotation: [Math.PI, 0, 0], color: 'secondary', opacity: 0.62 }),
      part('cone', { args: [0.07, 0.2, 5], position: [0.13, 0.5, -0.05], rotation: [Math.PI, 0, 0.26], color: 'secondary', opacity: 0.45 }),
      part('cone', { args: [0.07, 0.2, 5], position: [-0.13, 0.5, 0.05], rotation: [Math.PI, 0, -0.26], color: 'secondary', opacity: 0.45 }),
      // 核心与能量膜：底色压暗、发光色单独一档，膜给光一个被包裹的边界
      part('sphere', { args: [0.3, 18, 14], position: [0, 0.78, 0], color: 'secondary', emissiveIntensity: 1.25 }),
      part('sphere', { args: [0.38, 14, 10], position: [0, 0.78, 0], color: 'body', opacity: 0.26, roughness: 0.95 }),
      part('sphere', { args: [0.1, 10, 8], position: [0, 0.78, 0.22], color: 'accent', emissiveIntensity: 0.9 }),
      // 双环交叉 + 环绕碎片：轨道语言，与 `elemental` 的"两圈碎块"区分开
      part('torus', { args: [0.44, 0.03, 6, 22], position: [0, 0.78, 0], rotation: [Math.PI / 2.4, 0.3, 0], color: 'accent', opacity: 0.85 }),
      part('torus', { args: [0.34, 0.022, 6, 18], position: [0, 0.78, 0], rotation: [Math.PI / 1.7, -0.5, 0.4], color: 'secondary', opacity: 0.6 }),
      ...Array.from({ length: 5 }, (_, i) => {
        const a = (i / 5) * Math.PI * 2;
        return part('icosahedron', {
          args: [0.05, 0],
          position: [Math.cos(a) * 0.5, 0.78 + Math.sin(a * 2) * 0.09, Math.sin(a) * 0.5],
          color: 'secondary',
          emissiveIntensity: 0.55,
        });
      }),
    ],
  },
  /**
   * 无面者（无面者小怪 / 虚空领主）
   *
   * 旧的是"一个立起来的球 + 一颗亮斑 + 八根朝上插的锥子"：亮斑读不出是嘴还是眼睛，
   * 锥子因为没翻转（锥尖朝上）变成一圈戳进身体里的钉子，整体看就是一颗长刺的球。
   *
   * 判别特征定在**"没有脸"**这一条 —— 这是无面者与全场其它怪最本质的差别：
   *   - 头罩是一颗压扁的次色球，**没有眼睛**（有眼就不再是"无面者"）；
   *   - 脸上只有一道**竖向口缝**（细长盒）+ 口内的喉光（自发光多面体），
   *     竖向而非横裂是它区别于所有"两张眼点的怪"的轮廓特征；
   *   - 触须必须**尖端朝下**垂到地面（外圈 7 根长的、内圈 4 根短的），
   *     配合压半透明的膜裙形成"垂落"的轮廓，与 `orb` 的"悬浮"正好相反。
   *
   * 与 `orb` 的区分是硬需求：`config_locations` 里有两处怪物池同时列出无面者与虚空行者，
   * 而两者调色板同属紫色系。所以只靠轮廓区分 —— 一个落地垂落、一个离地悬浮。
   */
  aberration: {
    height: 1.0,
    build: () => [
      // 黏液底池：把"它站在地上"这件事写实，也为俯角下的深色身体补一圈轮廓
      part('cylinder', { args: [0.36, 0.42, 0.03, 12], position: [0, 0.015, 0], color: 'secondary', opacity: 0.45, roughness: 0.95 }),
      // 垂落膜裙：必须**尖朝下**（宽口在上、尖端点地）。第一版没翻转，真机截图里它是一根
      // 插在地上、从肚子底下戳出来的黑色尖桩 —— 与"垂落"完全相反，也正是旧配方触须的同一个错。
      part('cone', { args: [0.4, 0.55, 9], position: [0, 0.3, 0], rotation: [Math.PI, 0, 0], color: 'secondary', opacity: 0.42, roughness: 0.9 }),
      part('sphere', { args: [0.34, 16, 12], position: [0, 0.58, 0], scale: [1, 1.15, 0.95], color: 'body', roughness: 0.85 }),
      // 无脸头罩：压扁的次色球，刻意不给眼睛
      part('sphere', { args: [0.24, 14, 10], position: [0, 0.9, 0], scale: [1, 0.62, 1], color: 'secondary', roughness: 0.9 }),
      // 触须冠（外圈 7 根垂到地面、内圈 4 根只到胸口），锥尖一律朝下并微微外撇。
      // 外圈取 body、内圈取 secondary：战斗舞台的地板是蓝灰面，两圈都写 secondary（最暗槽）时
      // 触须会在真机上整圈融进地板里 —— 轮廓件要给到读得出剪影的那一档亮度。
      ...Array.from({ length: 7 }, (_, i) => {
        const a = (i / 7) * Math.PI * 2;
        return part('cone', {
          args: [0.055, 0.42, 5],
          position: [Math.cos(a) * 0.3, 0.24, Math.sin(a) * 0.3],
          rotation: [Math.PI + Math.sin(a) * 0.24, 0, -Math.cos(a) * 0.24],
          color: 'body',
        });
      }),
      ...Array.from({ length: 4 }, (_, i) => {
        const a = (i / 4) * Math.PI * 2 + 0.4;
        return part('cone', {
          args: [0.04, 0.24, 5],
          position: [Math.cos(a) * 0.19, 0.44, Math.sin(a) * 0.19],
          rotation: [Math.PI + Math.sin(a) * 0.32, 0, -Math.cos(a) * 0.32],
          color: 'secondary',
        });
      }),
      // 竖向口缝 + 口内喉光：无面者脸上唯一的器官。
      // 喉光必须**探出体表**（真机横版舞台上敌人一律侧对镜头，长在脸内的器官只会变成一条边）：
      // 半径 0.08 让光球顶出球面 0.06，从侧面也读得出"那张嘴在发光"。
      part('box', { args: [0.08, 0.32, 0.06], position: [0, 0.62, 0.3], color: 'secondary', roughness: 0.6 }),
      part('icosahedron', { args: [0.08, 0], position: [0, 0.62, 0.3], color: 'secondary', emissiveIntensity: 1.15 }),
      // 体表三枚脓疱：腐化语义 + 全身唯一的散布式发光锚点
      ...[[0.17, 0.72, 0.23], [-0.2, 0.6, 0.15], [0.05, 0.44, -0.3]].map(([x, y, z]) =>
        part('icosahedron', { args: [0.045, 0], position: [x, y, z], color: 'secondary', emissiveIntensity: 0.6 }),
      ),
    ],
  },
  // ==================== 场景道具 ====================
  wall: {
    height: 0.9,
    build: () => [
      part('box', { args: [1, 0.78, 0.16], position: [0, 0.39, 0], color: 'body' }),
      part('box', { args: [1.04, 0.1, 0.22], position: [0, 0.82, 0], color: 'secondary' }),
      part('box', { args: [0.92, 0.06, 0.18], position: [0, 0.3, 0], color: 'secondary', opacity: 0.5 }),
    ],
  },
  /**
   * 宝箱（ treasure 格，地图上数量与怪物格并列最多，件数要克制）
   *
   * 旧的是"一个盒 + 一根卷盖 + 一块锁 + 一条箍"，四条边全是同一种木色，
   * 远看与任意一只木箱无异。现在补前后两道金属箍、底部木台与锁孔微光 ——
   * 金属箍与锁孔发光是"上了锁的宝箱"而不是"货箱"的判别特征。
   */
  chest: {
    height: 0.52,
    build: () => [
      part('box', { args: [0.6, 0.05, 0.4], position: [0, 0.025, 0], color: 'secondary', roughness: 0.9 }),
      part('box', { args: [0.56, 0.28, 0.36], position: [0, 0.16, 0], color: 'body' }),
      part('cylinder', { args: [0.18, 0.18, 0.56, 10], position: [0, 0.33, 0], rotation: [0, 0, Math.PI / 2], color: 'body' }),
      part('box', { args: [0.06, 0.32, 0.4], position: [-0.18, 0.18, 0], color: 'accent', metalness: 0.75, roughness: 0.3 }),
      part('box', { args: [0.06, 0.32, 0.4], position: [0.18, 0.18, 0], color: 'accent', metalness: 0.75, roughness: 0.3 }),
      part('box', { args: [0.1, 0.14, 0.06], position: [0, 0.24, 0.19], color: 'accent', metalness: 0.85, roughness: 0.25 }),
      // 锁孔微光：底色给暖金的暗版本而不是锁扣本身 —— 见 SHADOWED_AMBER
      part('icosahedron', { args: [0.028, 0], position: [0, 0.24, 0.23], color: SHADOWED_AMBER, emissiveIntensity: 1.1 }),
    ],
  },
  campfire: {
    height: 0.6,
    build: () => [
      ...[0, 1, 2, 3].map(i => {
        const angle = (i / 4) * Math.PI;
        return part('cylinder', {
          args: [0.045, 0.045, 0.5, 6],
          position: [Math.cos(angle) * 0.12, 0.07, Math.sin(angle) * 0.12],
          rotation: [Math.PI / 2.4, angle, 0],
          color: 'secondary',
        });
      }),
      // 火苗内外两档：底色一律走烧焦近黑（理由见 `SCORCHED_ROCK`），只靠强度分层。
      // 旧写法是外苗 `color: 'emissive'` + 强度顶到上界 1.6、内苗走 accent —— 底色与火色同源，
      // 漫反射项与自发光项一起把绿蓝通道顶上去，改前基线的真机近景里是一簇**淡粉白的尖锥**。
      //
      // 现在的值是量出来的：4× 裁剪里 R>200 的像素均值 (250,163,66)、最亮面 (255,186,98)，
      // 与上一批逐件验收过的熔岩口浆池 (252,155,40) 同档，才敢说它是"橙红的火"而不是白炽灯。
      // 粗度**刻意不写**（继承 `buildMaterial` 的 0.75）：本批试过 0.3 / 0.45 / 0.7 三档，
      // 同一件量到的均值是 (251,162,63) → (250,163,66) —— 差别在噪声里，写了等于没写。
      part('cone', { args: [0.19, 0.46, 7], position: [0, 0.28, 0], color: SCORCHED_ROCK, emissiveIntensity: 1.15 }),
      part('cone', { args: [0.1, 0.26, 6], position: [0, 0.42, 0], color: SCORCHED_ROCK, emissiveIntensity: 0.95 }),
      ...ring(6, 0.34, 'icosahedron', 0.06, 0.04, 'secondary'),
      // 灰烬盘 / 火星 / 烤架 / 原木：把这坨"粉色火苗"变成一个可辨认的营地
      part('cylinder', { args: [0.4, 0.42, 0.03, 12], position: [0, 0.015, 0], color: 'secondary', opacity: 0.85 }),
      // 火星：旧值 1.8 直接站进 ACES 的亮部肩线，白点一片；与火苗同档留到 1.15
      part('sphere', { args: [0.025, 6, 6], position: [0.08, 0.66, 0.03], color: SCORCHED_ROCK, emissiveIntensity: 1.15 }),
      part('sphere', { args: [0.02, 6, 6], position: [-0.06, 0.74, -0.02], color: SCORCHED_ROCK, emissiveIntensity: 1.15 }),
      part('box', { args: [0.5, 0.03, 0.04], position: [0, 0.34, 0], color: 'secondary', metalness: 0.6, roughness: 0.4 }),
      part('cylinder', { args: [0.09, 0.1, 0.46, 7], position: [0.42, 0.09, 0.22], rotation: [0, 0, Math.PI / 2], color: 'body' }),
    ],
  },
  /**
   * 任务路牌
   *
   * 旧的只有"一根柱 + 一块板 + 两条文字线"，远看就是一块竖起来的木片，
   * 且曾与商店格共用调色板（现已分色）。现在补土堆、双指向牌、顶部横担与吊挂小牌 ——
   * "多个方向 + 吊牌"是路牌区别于普通木牌的轮廓语言。
   */
  signpost: {
    height: 1.2,
    build: () => [
      part('cylinder', { args: [0.045, 0.05, 1.1, 6], position: [0, 0.55, 0], color: 'secondary' }),
      part('cylinder', { args: [0.16, 0.2, 0.06, 8], position: [0, 0.03, 0], color: 'secondary' }),
      part('box', { args: [0.54, 0.28, 0.05], position: [0, 0.94, 0.03], color: 'body' }),
      part('box', { args: [0.4, 0.04, 0.02], position: [0, 0.99, 0.06], color: 'accent' }),
      part('box', { args: [0.3, 0.04, 0.02], position: [-0.05, 0.9, 0.06], color: 'accent' }),
      part('box', { args: [0.44, 0.22, 0.05], position: [0.02, 0.68, -0.02], rotation: [0, 0.18, 0], color: 'body' }),
      part('box', { args: [0.3, 0.035, 0.02], position: [0.05, 0.71, 0.02], color: 'accent' }),
      part('box', { args: [0.62, 0.05, 0.07], position: [0, 1.11, 0.02], color: 'secondary' }),
      part('box', { args: [0.16, 0.12, 0.03], position: [0.2, 1.02, 0.02], color: 'accent' }),
      ...[-1, 1].map((sx) =>
        part('sphere', { args: [0.028, 6, 6], position: [sx * 0.2, sx > 0 ? 0.68 : 0.94, 0.06], color: 'secondary', metalness: 0.7, roughness: 0.35 }),
      ),
    ],
  },
  /**
   * 陷阱格（捕兽夹）
   *
   * 旧配方只有"一块灰盘 + 六根等长细锥"，真机截图里就是一堆插在地上的白米粒，完全读不出是什么；
   * 而且它是铁器却一件金属件都没有（`metalness` 全站只给武器盾甲用），
   * 这正是"材质语言不按物质类别、只按谁顺手写了"的统一性缺口。
   * 现在补铁底盘 + 内嵌触发板 + 两半夹臂 + 八齿交错长短 + 中央警讯宝石，夹臂与齿给金属度。
   */
  trap: {
    height: 0.34,
    build: () => [
      // 底盘与触发板是两件**大面积**金属：这两件的镜面反射就是真机上那面粉白镜子的来源
      // （近景裁剪量到均值 173.9 / 彩度 23）。所以只有这两件把金属度让到 0.5 上下、粗度抬到 0.6，
      // 把高光摊开；夹臂与齿这些**小件**仍留高金属度做反光焦点（守卫要的铁器语言由它们提供）。
      part('cylinder', { args: [0.36, 0.38, 0.05, 14], position: [0, 0.025, 0], color: 'secondary', metalness: 0.5, roughness: 0.62 }),
      part('cylinder', { args: [0.26, 0.27, 0.07, 14], position: [0, 0.06, 0], color: 'accent', metalness: 0.55, roughness: 0.6 }),
      // 两半夹臂（半圆环竖起来对咬，是捕兽夹最标志性的轮廓）
      ...[-1, 1].map((sx) =>
        part('torus', {
          args: [0.3, 0.028, 6, 16, Math.PI],
          position: [0, 0.1, 0],
          rotation: [Math.PI / 2, 0, sx * Math.PI / 2],
          color: 'accent',
          metalness: 0.85,
          roughness: 0.3,
        }),
      ),
      // 咬合齿：六齿、长短交错（等长细锥看着像米粒，交错才读得出"会咬人"；
      // 齿数从 8 降到 6 是**视觉无损的帧率回收** —— 陷阱一张图上有 16 个，每个都进阴影 pass）
      ...Array.from({ length: 6 }, (_, i) => {
        const a = (i / 6) * Math.PI * 2;
        const long = i % 2 === 0;
        return part('cone', {
          args: [0.05, long ? 0.15 : 0.09, 5],
          position: [Math.cos(a) * 0.2, long ? 0.16 : 0.13, Math.sin(a) * 0.2],
          color: long ? 'accent' : 'secondary',
          metalness: 0.8,
          roughness: 0.3,
        });
      }),
      // 警讯宝石：底色走烧焦近黑（与熔岩同族），夹子的铁底盘负责亮部，宝石只负责"在报警"
      part('icosahedron', { args: [0.06, 0], position: [0, 0.12, 0], color: SCORCHED_ROCK, emissiveIntensity: 1.1 }),
      ...[-1, 1].map((sx) =>
        part('sphere', { args: [0.04, 8, 6], position: [sx * 0.32, 0.07, 0], color: 'secondary', metalness: 0.85, roughness: 0.3 }),
      ),
    ],
  },
  /**
   * 事件神龛
   *
   * 与 Boss 传送门是一对易混对（都是"深色立柱 + 亮顶"，真机上要犹豫一下才分得出）。
   * 区分靠**轮廓**而不是颜色：神龛是"台阶 + 柱 + 供台 + 尖顶盖 + 两侧幡 + 供品"的**实心塔状**轮廓，
   * 传送门是"双柱 + 竖环 + 半透门体"的**空心门状**轮廓（见 portal）。尖顶盖与两侧幡是这里的判别件。
   */
  shrine: {
    height: 1.32,
    build: () => [
      part('cylinder', { args: [0.4, 0.46, 0.12, 8], position: [0, 0.06, 0], color: 'secondary' }),
      part('cylinder', { args: [0.32, 0.37, 0.1, 8], position: [0, 0.17, 0], color: 'secondary' }),
      part('cylinder', { args: [0.2, 0.24, 0.52, 8], position: [0, 0.48, 0], color: 'body' }),
      part('box', { args: [0.46, 0.08, 0.46], position: [0, 0.78, 0], color: 'secondary' }),
      part('cone', { args: [0.3, 0.22, 6], position: [0, 0.93, 0], color: 'secondary' }),
      // 顶上的灯火：旧写法底色 = 发光色（暖金 #ffe9a0，均值 216），真机上是一枚**白六边形**。
      // 底色压到暖金的暗版本 + 发光色压深（#ffe9a0 → #e08a10，彩度 95 → 208）后，灯火主体
      // 已读成饱和琥珀金（真机 tight crop 99.5% 的像素是同一个 (239,186,62)）。
      // 第八批记的"最亮面 (249,230,178) 象牙金"经第九批复查**不在这件上**：隐藏同组其余件与
      // 场景其它对象后，这件从上到下只有一个颜色；14 座神龛逐个近景量到的 R>200 均值全部落在
      // (236~241, 167~190, 71~80)。那个量级的读数出自**取景窗窗外的墙面**（把宝箱金属箍隐藏、
      // 锁的强度归零后读数一字不动），属探针口径问题，见 TODO 第九批。
      // 灯火上真正剩下的缺陷是一枚被冷补光 #4a7fe0@3.2 洗白的镜面高光面（蓝通道比同件其余面
      // 高 35~66），由材质层的发光件粗度下限收口 —— 不要在这里给发光件补 `roughness`，
      // 钳制在 `buildMaterial` 里统一做，写在这儿反而会把纪律藏起来。
      part('icosahedron', { args: [0.13, 0], position: [0, 1.15, 0], color: SHADOWED_AMBER, emissiveIntensity: 1.05 }),
      ...[-1, 1].map((sx) =>
        part('box', { args: [0.05, 0.42, 0.03], position: [sx * 0.3, 0.62, 0], color: 'accent' }),
      ),
      part('sphere', { args: [0.07, 8, 6], position: [0, 0.86, 0.1], color: 'accent', roughness: 0.6 }),
    ],
  },
  /**
   * 商店摊位（探索场景里唯一"必须一眼认出功能"的道具）
   *
   * 旧配方只有 9 件 / 3 种基元 / 0 金属件：柜台 + 台面 + 四根柱 + 一块平板顶 + 两颗货，
   * 真机截图复核的结果是"一副球门" —— 没有篷、没有货、没有招牌，与路牌格几乎无法区分。
   *
   * 现按十组结构装配：地垫 / 后挡板 / 柜台 / 立柱带底座 / 前伸展示台 / 条纹遮阳篷带波浪下沿 /
   * 屋顶招牌 / 篷前吊牌 / 台面货物 / 地上货箱木桶。木质走高 roughness、招牌压条与箍铁走金属度，
   * 使摊位在同一片哑光低模里有一个可读的金属反光点。
   *
   * **前伸展示台与屋顶招牌不是装饰，是俯角可读性的必要补偿**：主相机在玩家斜上方约 26° 俯角，
   * 真机第一轮复验发现篷面（z≈0.5 前缘）把柜台正上方的货物与篷下招牌整个遮住 —— 静态看配方
   * 件件都在，落到画面里等于没画。故货物一律摊到篷前缘之外（z ≥ 0.55），标识牌立到篷顶之上。
   */
  shop_stall: {
    height: 2.0,
    build: () => [
      // 地垫：让摊位落在地上，而不是贴在地面之上
      part('box', { args: [1.5, 0.04, 1.12], position: [0, 0.02, 0.06], color: 'secondary', roughness: 0.95 }),
      // 后挡板：给柜台一个背景，正面货物才有明暗对比
      part('box', { args: [1.22, 1.0, 0.1], position: [0, 0.62, -0.32], color: 'body' }),
      part('box', { args: [1.22, 0.09, 0.14], position: [0, 1.12, -0.32], color: 'secondary' }),
      // 柜台：柜体 + 出檐台面 + 腰线
      part('box', { args: [1.08, 0.5, 0.48], position: [0, 0.27, 0.06], color: 'body' }),
      part('box', { args: [1.18, 0.08, 0.58], position: [0, 0.56, 0.06], color: 'secondary', roughness: 0.6 }),
      part('box', { args: [1.1, 0.05, 0.04], position: [0, 0.36, 0.3], color: 'accent' }),
      // 前侧两根立柱（带底座，读得出"搭起来的棚"而不是悬空的板）
      ...[-1, 1].flatMap((sx) => [
        part('cylinder', { args: [0.05, 0.06, 1.3, 6], position: [sx * 0.54, 0.73, 0.3], color: 'secondary' }),
        part('box', { args: [0.16, 0.06, 0.16], position: [sx * 0.54, 0.05, 0.3], color: 'secondary' }),
      ]),
      // 遮阳篷：前低后高的篷面 + 交替条纹 + 波浪下沿（三件合起来才读得出"篷"）
      part('box', { args: [1.44, 0.05, 1.06], position: [0, 1.46, 0.04], rotation: [0.24, 0, 0], color: 'accent', roughness: 0.92 }),
      ...[-2, -1, 0, 1, 2].map((i) =>
        part('box', { args: [0.17, 0.06, 1.06], position: [i * 0.28, 1.5, 0.04], rotation: [0.24, 0, 0], color: 'body', roughness: 0.92 }),
      ),
      ...[-2, -1, 0, 1, 2].map((i) =>
        part('sphere', { args: [0.075, 8, 6], position: [i * 0.28, 1.35, 0.53], scale: [1, 0.6, 1], color: 'accent' }),
      ),
      // 前伸展示台：把货摊到篷外（主相机约 26° 俯角，篷面会把柜台正上方的货整个遮住）
      part('box', { args: [0.94, 0.06, 0.5], position: [0, 0.62, 0.5], color: 'secondary', roughness: 0.6 }),
      ...[-1, 1].map((sx) =>
        part('box', { args: [0.07, 0.36, 0.44], position: [sx * 0.34, 0.42, 0.5], color: 'secondary' }),
      ),
      // 屋顶招牌：立牌 + 压条 + 金币徽记 + 发光符文 + 两条支撑腿（俯角下唯一不被篷面挡住的标识）
      ...[-1, 1].map((sx) =>
        part('box', { args: [0.05, 0.22, 0.05], position: [sx * 0.26, 1.6, 0.06], color: 'secondary' }),
      ),
      part('box', { args: [0.74, 0.36, 0.06], position: [0, 1.8, 0.06], color: 'body', roughness: 0.8 }),
      part('box', { args: [0.78, 0.06, 0.1], position: [0, 1.99, 0.06], color: 'secondary', metalness: 0.7, roughness: 0.3 }),
      part('torus', { args: [0.105, 0.03, 6, 16], position: [0, 1.8, 0.1], color: 'accent', metalness: 0.9, roughness: 0.22 }),
      // 招牌符文：底色走暖金的暗版本 —— 底色写成发光色时，金币徽记旁是一团白，读不出符文
      part('icosahedron', { args: [0.055, 0], position: [0, 1.8, 0.12], color: SHADOWED_AMBER, emissiveIntensity: 1.15 }),
      // 篷前垂下的吊牌：平视时补一个"在售"信号
      ...[-1, 1].map((sx) =>
        part('cylinder', { args: [0.014, 0.014, 0.2, 4], position: [sx * 0.18, 1.32, 0.52], color: 'secondary', metalness: 0.5 }),
      ),
      part('box', { args: [0.44, 0.24, 0.05], position: [0, 1.14, 0.52], color: 'body', roughness: 0.8 }),
      part('box', { args: [0.1, 0.06, 0.05], position: [0, 1.14, 0.55], color: SHADOWED_AMBER, emissiveIntensity: 1.0 }),
      // 展示台上的货物（罐 / 盒 / 宝石 / 布卷 / 钱袋，读得出"有得卖"）
      part('cylinder', { args: [0.075, 0.09, 0.15, 8], position: [-0.3, 0.73, 0.58], color: 'secondary', roughness: 0.5 }),
      part('sphere', { args: [0.072, 10, 8], position: [-0.3, 0.83, 0.58], color: 'body' }),
      part('box', { args: [0.16, 0.1, 0.12], position: [-0.06, 0.7, 0.66], color: 'accent' }),
      part('sphere', { args: [0.055, 8, 6], position: [0.14, 0.69, 0.56], color: SHADOWED_AMBER, emissiveIntensity: 1.0 }),
      part('capsule', { args: [0.05, 0.16, 4, 8], position: [0.32, 0.7, 0.64], rotation: [Math.PI / 2, 0, 0], color: 'secondary' }),
      part('sphere', { args: [0.085, 10, 8], position: [0.16, 0.72, 0.72], scale: [1, 0.85, 1], color: 'body', roughness: 0.9 }),
      // 地上的货箱与箍铁木桶
      part('box', { args: [0.26, 0.22, 0.24], position: [-0.72, 0.11, 0.32], rotation: [0, 0.3, 0], color: 'body' }),
      part('cylinder', { args: [0.13, 0.14, 0.3, 9], position: [0.72, 0.15, 0.3], color: 'secondary' }),
      part('torus', { args: [0.13, 0.02, 5, 14], position: [0.72, 0.26, 0.3], color: 'accent', metalness: 0.7 }),
    ],
  },
  /**
   * Boss 传送门
   *
   * 旧配方只有"一个环 + 两块基座 + 一张平面"，环内那张贴图式的平面让它看起来像"墙上贴了个圈"。
   * 与事件神龛是一对易混对，这里靠**空心门状轮廓**区分（神龛是实心塔，见 shrine）：
   * 双柱撑起竖环、环内有漩涡核心与上升焰、门前两道地脉引导线。
   */
  portal: {
    height: 2.3,
    build: () => [
      ...[-1, 1].map((sx) => part('box', { args: [0.26, 0.4, 0.26], position: [sx * 0.82, 0.2, 0], color: 'secondary' })),
      ...[-1, 1].map((sx) => part('cylinder', { args: [0.09, 0.11, 0.9, 7], position: [sx * 0.82, 0.85, 0], color: 'body' })),
      part('torus', { args: [0.85, 0.1, 10, 28], position: [0, 1.1, 0], color: 'secondary', metalness: 0.5 }),
      part('torus', { args: [0.68, 0.045, 6, 24], position: [0, 1.1, 0], color: 'accent', metalness: 0.8, roughness: 0.3 }),
      // 门体 / 漩涡核心 / 上升焰：底色一律走邪紫的暗版本（见 SHADOWED_AMETHYST）。
      // 旧写法三件的底色都等于发光色 #d24aff（均值 180），叠加强度 1.7 的核心，真机上是一枚
      // **发白的粉紫椭圆** —— "邪能传送门"读成了"一盏粉灯"。邪紫的蓝通道本来就高（B = 210），
      // 在 ACES 亮部最先被抬成浅紫，所以这里的强度比橙红一族再压一档，全部 ≤1.2。
      part('plane', { args: [1.6, 1.6], position: [0, 1.1, -0.02], color: SHADOWED_AMETHYST, emissiveIntensity: 1.2, opacity: 0.8 }),
      part('sphere', { args: [0.28, 14, 12], position: [0, 1.1, 0], color: SHADOWED_AMETHYST, emissiveIntensity: 1.2, opacity: 0.75 }),
      part('cone', { args: [0.16, 0.4, 5], position: [0, 1.55, 0], color: SHADOWED_AMETHYST, emissiveIntensity: 1.0, opacity: 0.7 }),
      part('box', { args: [0.5, 0.18, 0.24], position: [0, 1.98, 0], color: 'secondary' }),
      // 门楣两侧浮石：强度 0.4 在满图里与不发光分不出来（空转旋钮），抬到 0.5 并把底色压黑
      part('icosahedron', { args: [0.1, 0], position: [-0.6, 1.78, 0.05], color: SHADOWED_AMETHYST, emissiveIntensity: 0.5 }),
      part('icosahedron', { args: [0.08, 0], position: [0.62, 1.72, -0.04], color: SHADOWED_AMETHYST, emissiveIntensity: 0.5 }),
      ...[-1, 1].map((sx) =>
        part('box', { args: [0.42, 0.05, 0.34], position: [sx * 0.6, 0.025, 0.12], color: 'accent', opacity: 0.55 }),
      ),
    ],
  },
  /**
   * 封印水晶（怪物格与起点格共用这一形态，但配色不同）
   *
   * 旧的是"一根锥 + 两根小锥 + 一个圆盘"，与任意一块尖石头无法区分。
   * 现在补碎石台、悬浮碎片与环绕符文环 —— 悬浮件与符文环才是"被封印"而不是"一块晶石"的语言。
   */
  crystal: {
    height: 1.15,
    build: () => [
      part('cylinder', { args: [0.3, 0.34, 0.09, 8], position: [0, 0.045, 0], color: 'secondary' }),
      // 晶柱 / 两枚侧晶 / 悬浮碎片：底色一律走深红黑的玻璃底（见 SHADOWED_GARNET）。
      // 旧写法主柱与顶片 `color: 'emissive'`、侧晶 `color: 'body'` —— 四条底色全部与发光色同源，
      // 真机上怪物格是一颗**粉白圆球**、起点格是一团奶黄，完全读不出"通透的红晶 / 金晶"。
      // 怪物格与起点格同为暖色发光，共用这一档近黑底不影响观感 —— 颜色由各自 `emissive` 槽给。
      part('cone', { args: [0.2, 0.92, 6], position: [0, 0.5, 0], color: SHADOWED_GARNET, emissiveIntensity: 1.2, opacity: 0.92 }),
      part('cone', { args: [0.11, 0.46, 5], position: [0.22, 0.24, 0.1], rotation: [0, 0, -0.35], color: SHADOWED_GARNET, emissiveIntensity: 0.75 }),
      part('cone', { args: [0.09, 0.38, 5], position: [-0.2, 0.2, -0.08], rotation: [0, 0, 0.4], color: SHADOWED_GARNET, emissiveIntensity: 0.75 }),
      part('icosahedron', { args: [0.075, 0], position: [0.02, 1.08, 0.02], color: SHADOWED_GARNET, emissiveIntensity: 1.2 }),
      part('torus', { args: [0.26, 0.022, 5, 16], position: [0, 0.52, 0], rotation: [1.35, 0, 0], color: 'accent', opacity: 0.8 }),
    ],
  },
  pillar: {
    height: 1.7,
    build: () => [
      part('box', { args: [0.5, 0.14, 0.5], position: [0, 0.07, 0], color: 'secondary' }),
      part('cylinder', { args: [0.19, 0.21, 1.4, 8], position: [0, 0.84, 0], color: 'body' }),
      part('box', { args: [0.46, 0.14, 0.46], position: [0, 1.61, 0], color: 'secondary' }),
    ],
  },
  rock: {
    height: 0.55,
    build: () => [
      part('icosahedron', { args: [0.3, 0], position: [0, 0.22, 0], scale: [1.3, 0.85, 1.1], color: 'body' }),
      part('icosahedron', { args: [0.14, 0], position: [0.28, 0.11, 0.16], color: 'secondary' }),
    ],
  },
  tree: {
    height: 2.4,
    build: () => [
      part('cylinder', { args: [0.12, 0.17, 1.1, 7], position: [0, 0.55, 0], color: 'secondary' }),
      part('icosahedron', { args: [0.52, 0], position: [0, 1.55, 0], scale: [1, 1.15, 1], color: 'body' }),
      part('icosahedron', { args: [0.34, 0], position: [0.34, 1.24, 0.1], color: 'body' }),
      part('icosahedron', { args: [0.3, 0], position: [-0.3, 1.34, -0.12], color: 'body' }),
    ],
  },
  /**
   * 熔岩口（火山主题的**主题装饰层**专用，不是格子道具）
   *
   * 为什么要有它：火山的"橙红从岩石里透出来"这件事，方向光做不出来。真机扫过
   * `lavaIntensity` 0 → 8.5，画面上只是"暖砂岩 → 暖桃色砂岩"的连续变色，没有任何一处真的在亮 ——
   * 平行光只能给反照率染色，给不出亮部。辉光必须由**自发光几何体**给，画面里得有一个
   * 真在发光的物体，`lavaColor` 那盏低角度暖光只负责把它周围照亮。
   *
   * 与营火（`campfire`）的区分是**朝向**：营火是竖起来的火苗锥（顶到 0.74），
   * 这里是全部压在 y ≤ 0.16 的横向熔岩池与放射裂缝 —— 读出来是"地面裂开、下面有浆"，
   * 不是"地上着了堆柴"。标称高度刻意压在 0.3 以下，玩家不会误读成障碍格。
   *
   * 第一版被真机截图推翻的坑：裂缝埋在玄武岩地壳**底下** —— 压扁多面体的顶面在 y ≈ 0.10，
   * 而裂缝中心只有 y ≈ 0.07，整条发光缝被盖得严严实实，画面上只剩几块黑斑，
   * 七个的净贡献是满图亮度 +0.19、彩度 +0.26，属于"配了等于没配"那一类。现在的口径：
   * 地壳只做**底托**（顶面 y = 0.04），所有发光件一律抬到它之上，熔岩池单独占住格子中心。
   */
  lava_vent: {
    height: 0.25,
    build: () => [
      // 底托：一整块压扁的玄武板，让熔岩"从岩石里"冒出来而不是浮在地面上。
      // 顶面压在 y = 0.04 且低于所有发光件 —— 高于它们就等于把发光件埋了。
      part('box', { args: [0.92, 0.05, 0.86], position: [0, 0.015, 0], color: 'body', roughness: 0.95 }),
      // 熔岩池：格子里最亮的一块，也是"这一片底下有浆"的唯一判据。
      // 底色给烧焦的近黑而不是熔岩橙 —— 理由见 `SCORCHED_ROCK`。
      // 形状用压扁的多面体而不是圆柱：正圆筒在俯角下是个干净椭圆，读出来是"地上扣了个橙盘子"；
      // 多面体的轮廓本来就不规则，才读得出"地壳破开个洞、浆从洞里冒出来"。
      part('icosahedron', { args: [0.32, 0], position: [-0.04, 0.06, 0.02], scale: [1.12, 0.22, 0.9], color: SCORCHED_ROCK, emissiveIntensity: 1.15, roughness: 0.35 }),
      // 外圈岩壳：五块压扁碎岩围住池子，读得出"池子是地壳里破出来的洞"
      ...[0, 1, 2, 3, 4].map(i => {
        const a = (i / 5) * Math.PI * 2 + 0.5;
        return part('icosahedron', {
          args: [0.13, 0],
          position: [Math.cos(a) * 0.4 - 0.04, 0.05, Math.sin(a) * 0.38 + 0.02],
          scale: [1.15, 0.55, 0.95],
          color: 'secondary',
          roughness: 0.95,
        });
      }),
      // 三条放射裂缝：从池子往外爬、长短不一，全部躺在底托之上
      part('box', { args: [0.34, 0.05, 0.14], position: [0.34, 0.062, -0.05], rotation: [0, 0.12, 0], color: SCORCHED_ROCK, emissiveIntensity: 0.8, roughness: 0.45 }),
      part('box', { args: [0.28, 0.046, 0.115], position: [-0.06, 0.058, 0.36], rotation: [0, 1.3, 0], color: SCORCHED_ROCK, emissiveIntensity: 0.75, roughness: 0.45 }),
      part('box', { args: [0.24, 0.042, 0.1], position: [-0.33, 0.054, -0.24], rotation: [0, 0.75, 0], color: SCORCHED_ROCK, emissiveIntensity: 0.65, roughness: 0.5 }),
      // 喷气口：矮岩台 + 口内熔浆，"口"是这件道具区别于"一摊岩浆"的判别件
      part('cylinder', { args: [0.13, 0.17, 0.13, 8], position: [0.28, 0.085, 0.29], color: 'secondary', roughness: 0.9 }),
      part('cylinder', { args: [0.085, 0.105, 0.05, 8], position: [0.28, 0.155, 0.29], color: SCORCHED_ROCK, emissiveIntensity: 1.3, roughness: 0.35 }),
      // 熔岩泡：池面上两粒最亮的浆泡，说清"底下是液体"而不是"嵌了块橙色塑料"
      part('sphere', { args: [0.045, 8, 6], position: [-0.1, 0.145, 0.06], color: SCORCHED_ROCK, emissiveIntensity: 1.5, roughness: 0.3 }),
      part('sphere', { args: [0.032, 6, 6], position: [0.02, 0.138, -0.04], color: SCORCHED_ROCK, emissiveIntensity: 1.5, roughness: 0.3 }),
    ],
  },
  // ==================== 战斗舞台身份层 ====================
  /**
   * 侧翼火盆（两军外侧各一只）
   *
   * 为什么是火盆而不是"再挂一盏暖光"：真机量过满图的暖蓝差是 **−33.9**（R 47.8 / B 81.7），
   * 地面六个采样窗的红蓝差清一色 −46 ~ −47 —— 整个舞台上**没有任何一处是暖的**。
   * 而上一批的结论同样适用于这里：平行光只能给反照率染色，给不出"真的在亮"的那一块，
   * 暖味必须由**自发光几何体**承担。
   *
   * 为什么不是"地上的一摊火"：那与探索侧的熔岩口 / 营火同形。火盆的判别件是**竖起来**的
   * 三件套 —— 铁盆（宽口矮筒）+ 盆内炭火 + 盆口之上的三根火苗；三爪底座与两道铁箍
   * 负责"这是被人搬进场里的器具"，而不是"地里长出来的石头"。
   *
   * 火苗一律**朝上**（锥尖不翻转），与熔岩口"全贴地"的写法正相反 —— 朝向是这两件
   * 唯一能分开的语义，守卫按 `position.y` 钉住。
   */
  stage_brazier: {
    height: 1.16,
    build: () => [
      // 三爪底座：三条 120° 放射的铁脚。一件底座给不出"器具感"，三条脚才读得出"被摆在这里的"
      ...[0, 1, 2].map(i => {
        const a = (i / 3) * Math.PI * 2 + 0.4;
        return part('box', {
          args: [0.1, 0.05, 0.36],
          position: [Math.cos(a) * 0.17, 0.03, Math.sin(a) * 0.17],
          rotation: [0, -a, 0],
          color: 'secondary',
          metalness: 0.6,
          roughness: 0.55,
        });
      }),
      // 立柱：下粗上细的锥台，读得出车削出来的铁杆而不是一根方木
      part('cylinder', { args: [0.06, 0.1, 0.58, 8], position: [0, 0.34, 0], color: 'accent', metalness: 0.72, roughness: 0.42 }),
      part('torus', { args: [0.09, 0.022, 6, 14], position: [0, 0.44, 0], rotation: [Math.PI / 2, 0, 0], color: 'secondary', metalness: 0.8, roughness: 0.35 }),
      // 铁盆：宽口矮筒，是这件道具的判别件（没有盆，三根火苗就是一束插在地上的火把）
      part('cylinder', { args: [0.26, 0.14, 0.17, 10], position: [0, 0.68, 0], color: 'body', metalness: 0.55, roughness: 0.5 }),
      part('torus', { args: [0.26, 0.028, 6, 16], position: [0, 0.755, 0], rotation: [Math.PI / 2, 0, 0], color: 'accent', metalness: 0.85, roughness: 0.3 }),
      // 炭火堆：必须**探出盆沿**（盆顶 0.765）之上，埋在盆里就等于没生火
      part('icosahedron', { args: [0.17, 0], position: [0, 0.79, 0], scale: [1.15, 0.5, 1.05], color: SCORCHED_ROCK, emissiveIntensity: 1.25, roughness: 0.4 }),
      // 三根火苗：一大两小、两根带侧倾。底色仍给烧焦近黑而不是火色 —— 理由见 `SCORCHED_ROCK`
      part('cone', { args: [0.13, 0.36, 6], position: [0, 0.95, 0], color: SCORCHED_ROCK, emissiveIntensity: 1.45, roughness: 0.3 }),
      part('cone', { args: [0.075, 0.22, 5], position: [0.1, 0.9, 0.05], rotation: [0, 0, -0.3], color: SCORCHED_ROCK, emissiveIntensity: 1.1, roughness: 0.32 }),
      part('cone', { args: [0.055, 0.16, 5], position: [-0.09, 0.87, -0.04], rotation: [0, 0, 0.36], color: SCORCHED_ROCK, emissiveIntensity: 0.95, roughness: 0.32 }),
    ],
  },
  /**
   * 后场残柱（背景层）
   *
   * 真机证据：画面上沿的可见地面只到 z ≈ +2.5、横向只有 ±3.6，而地台深 14、宽 26 ——
   * 画面下沿那一整片是地台的**远端硬边**（z = −7 那条直线），再往上就是纯背景色
   * （两个后场窗量到 13,13,22、覆盖率 0%）。也就是说镜头里的世界是"黑幕前面一块
   * 均匀的蓝灰桌面，桌上摆了两个玩具"。
   *
   * 残柱干的就是把那条硬边变成"场地"：柱顶抬到 y ≈ 2.1，高出原先到处的地平线，
   * 让两军的剪影身后终于有一层可读的东西。断口用压扁的多面体（不是干净的盒子顶），
   * 错缝的第二截带 0.05 的侧倾 —— 歪掉才读得出"残"，笔直指柱是神庙而不是废墟。
   *
   * **一件发光件都不给**：画面里的发光源已经有火盆炭火与中线接缝两处，背景层再亮就
   * 变成三个抢视线的亮点，而且发光石柱会被读成"传送门"。背景层的职责是剪影与遮挡。
   */
  stage_monolith: {
    height: 2.3,
    build: () => [
      part('box', { args: [0.78, 0.14, 0.7], position: [0, 0.07, 0], color: 'body', roughness: 0.95 }),
      // 柱身带 0.035 的侧倾与 0.18 的偏航：一整排笔直的柱子会读成"复制粘贴的栅栏"
      part('box', { args: [0.52, 1.36, 0.48], position: [0, 0.82, 0], rotation: [0, 0.18, 0.035], color: 'body', roughness: 0.9 }),
      // 第二截与柱身错缝反方向倾斜，读得出"断过又搭上去"
      part('box', { args: [0.44, 0.5, 0.42], position: [0.03, 1.72, 0.02], rotation: [0, -0.22, -0.05], color: 'secondary', roughness: 0.92 }),
      // 断口：压在第二截之上的扁多面体，轮廓不规则才读得出崩断的石头
      part('icosahedron', { args: [0.26, 0], position: [0.03, 2.06, 0.02], scale: [1.1, 0.5, 0.95], color: 'secondary', roughness: 0.95 }),
      // 风化竖裂缝：细长盒，高是宽的八倍以上
      part('box', { args: [0.07, 0.62, 0.05], position: [-0.12, 0.98, 0.26], rotation: [0, 0.18, 0.03], color: 'accent', roughness: 0.8 }),
      // 崩落的石块斜靠在柱脚，把"柱脚与地面是一条硬线"糊掉
      part('icosahedron', { args: [0.19, 0], position: [0.36, 0.16, 0.22], scale: [1, 0.75, 1.15], rotation: [0.3, 0.4, 0], color: 'secondary', roughness: 0.95 }),
      // 半埋断桩：给柱脚一圈矮东西，柱身不至于像贴在背景上的一张纸片
      part('cylinder', { args: [0.13, 0.16, 0.26, 7], position: [0.3, 0.13, -0.3], rotation: [0.12, 0, 0.1], color: 'secondary', roughness: 0.92 }),
    ],
  },
  /**
   * 贴地碎石簇（地面纹理层）
   *
   * 真机证据：地台上六个采样窗（近端 / 我方 / 敌方 / 中线 / 两块碎石位）的**色桶数清一色
   * 为 1**，均值亮度 72~75、红蓝差 −46 —— 整块地台渲出来就是一个纯色盒子。
   * 灯够亮之后观感变成"桌面上摆了两个玩具"，缺的正是地面这一层纹理。
   *
   * 与熔岩口同一族纪律：**全部贴地**（所有件 y ≤ 0.12）、**一件不发光**。
   * 碎石若立起来就成了第二个残柱 / 火把，若发光就成了第三个亮点。
   * 石板（扁平盒）是判别件：只有碎岩的话，俯角下是一堆圆点，读不出"地面铺过石板、
   * 碎了一半"。
   */
  stage_grit: {
    height: 0.16,
    build: () => [
      part('box', { args: [0.3, 0.05, 0.22], position: [0, 0.028, 0], rotation: [0, 0.4, 0.02], color: 'body', roughness: 0.95 }),
      part('icosahedron', { args: [0.11, 0], position: [0.16, 0.06, 0.06], scale: [1.1, 0.7, 1], color: 'secondary', roughness: 0.95 }),
      part('icosahedron', { args: [0.075, 0], position: [-0.13, 0.045, 0.1], scale: [1.2, 0.65, 0.9], color: 'body', roughness: 0.95 }),
      part('cylinder', { args: [0.055, 0.07, 0.12, 6], position: [-0.05, 0.06, -0.06], rotation: [0, 0, 0.18], color: 'secondary', roughness: 0.92 }),
      part('sphere', { args: [0.035, 6, 5], position: [0.24, 0.03, -0.1], color: 'accent', roughness: 0.9 }),
    ],
  },
  // ==================== 装备挂件 ====================
  weapon: {
    height: 0.9,
    sockets: { grip: [0, 0.12, 0] },
    build: () => [
      part('box', { args: [0.07, 0.62, 0.025], position: [0, 0.56, 0], color: 'accent', metalness: 0.85, roughness: 0.22 }),
      part('cone', { args: [0.045, 0.12, 4], position: [0, 0.92, 0], color: 'accent', metalness: 0.85, roughness: 0.22 }),
      part('box', { args: [0.26, 0.05, 0.06], position: [0, 0.24, 0], color: 'secondary', metalness: 0.6 }),
      part('cylinder', { args: [0.032, 0.032, 0.2, 6], position: [0, 0.12, 0], color: 'body' }),
      part('sphere', { args: [0.045, 8, 8], position: [0, 0.02, 0], color: 'secondary' }),
    ],
  },
  shield: {
    height: 0.7,
    build: () => [
      part('cylinder', { args: [0.3, 0.24, 0.06, 8], position: [0, 0.36, 0], rotation: [Math.PI / 2, 0, 0], color: 'accent', metalness: 0.6, roughness: 0.35 }),
      part('cone', { args: [0.12, 0.2, 6], position: [0, 0.36, 0.08], rotation: [Math.PI / 2, 0, 0], color: 'secondary', metalness: 0.7 }),
      part('torus', { args: [0.29, 0.03, 6, 18], position: [0, 0.36, 0], color: 'secondary', metalness: 0.5 }),
    ],
  },
  plate: {
    height: 0.36,
    build: () => [
      part('box', { args: [0.34, 0.26, 0.14], position: [0, 0.16, 0], color: 'accent', metalness: 0.65, roughness: 0.35 }),
      part('box', { args: [0.38, 0.05, 0.18], position: [0, 0.3, 0], color: 'secondary', metalness: 0.6 }),
      part('sphere', { args: [0.04, 8, 8], position: [0, 0.2, 0.09], color: 'secondary', metalness: 0.8 }),
    ],
  },
  helm: {
    height: 0.34,
    build: () => [
      part('sphere', { args: [0.2, 14, 10], position: [0, 0.12, 0], scale: [1, 0.85, 1], color: 'accent', metalness: 0.7, roughness: 0.3 }),
      part('box', { args: [0.06, 0.2, 0.26], position: [0, 0.28, -0.02], color: 'secondary' }),
      part('box', { args: [0.34, 0.05, 0.06], position: [0, 0.16, 0.18], color: 'secondary' }),
    ],
  },
  // ==================== 显式占位 ====================
  fallback: {
    height: 1.0,
    build: () => [
      part('capsule', { args: [0.22, 0.5, 4, 12], position: [0, 0.47, 0], color: 'secondary' }),
      head(0.17, [0, 0.94, 0], 'body', 'body'),
      part('torus', { args: [0.3, 0.03, 6, 16], position: [0, 0.03, 0], rotation: [Math.PI / 2, 0, 0], color: 'accent', opacity: 0.6 }),
    ],
  },
};

/** 原型名合法性判定（对外提供，避免调用方直接索引表） */
export function isKnownArchetype(name: string): name is BodyArchetype {
  return Object.prototype.hasOwnProperty.call(ARCHETYPE_BUILDERS, name);
}

/** 原型名 → 部件清单（非法原型名回退占位体而不是抛错） */
export function buildArchetypeParts(archetype: BodyArchetype, palette: ModelPalette): ModelPart[] {
  const spec = ARCHETYPE_BUILDERS[archetype] ?? ARCHETYPE_BUILDERS.fallback;
  return spec.build(palette ?? NEUTRAL_PALETTE);
}

/** 原型标称高度（非法原型名回退占位体高度） */
export function archetypeHeight(archetype: BodyArchetype): number {
  return (ARCHETYPE_BUILDERS[archetype] ?? ARCHETYPE_BUILDERS.fallback).height;
}

/** 原型挂点表 */
export function archetypeSockets(archetype: BodyArchetype): Record<string, [number, number, number]> | undefined {
  return (ARCHETYPE_BUILDERS[archetype] ?? ARCHETYPE_BUILDERS.fallback).sockets;
}
