/**
 * @fileoverview 3D 模型体系的类型契约
 * @description 3D 化改造 D0：定义「单源模型登记表 + 程序化模型配方」的数据形状。
 *
 *   设计口径（对齐设计稿 §3.1「资产即配置」）：
 *   - 每个 id 必须显式登记 `ModelEntry`；未登记的 id 由 `resolveModel` 回退占位体并计数告警。
 *   - `path` 为未来替换为真实 glb 资产预留的字段；为空时走 `recipe`（程序化基元拼装），
 *     因此当前实现零二进制资产、包体不增，且配方是纯数据可被单测遍历。
 *   - 配方是**纯数据**（不 import three），使 jsdom 环境可直接断言部件结构；
 *     three 对象只在 `primitives/buildProceduralModel.ts` 里由数据实例化。
 * @module components/three/registry
 */

/** 模型类别（决定查表命名空间与挂点语义） */
export type ModelKind = 'character' | 'monster' | 'pet' | 'prop' | 'equip';

/** 基元形状（映射到 three 的内置几何体） */
export type PartShape =
  | 'box'
  | 'sphere'
  | 'capsule'
  | 'cylinder'
  | 'cone'
  | 'icosahedron'
  | 'torus'
  | 'plane';

/** 调色板槽位名（部件用槽位名引用颜色，使同一配方换色即换角色） */
export type PaletteKey = 'body' | 'secondary' | 'accent' | 'emissive';

/** 模型调色板（四个槽位足够支撑低模风格；缺 emissive 表示不发光） */
export interface ModelPalette {
  /** 主体色（皮肤 / 皮毛 / 木质） */
  body: string;
  /** 次要色（护甲 / 四肢 / 衣袍） */
  secondary: string;
  /** 点缀色（武器 / 眼 / 魔法纹路） */
  accent: string;
  /** 自发光色（省略即不参与发光） */
  emissive?: string;
}

/** 单个基元部件（递归树，子部件坐标相对父部件） */
export interface ModelPart {
  /** 基元形状 */
  shape: PartShape;
  /**
   * 基元构造参数（按 shape 自解释，省略由 `PART_DEFAULT_ARGS` 兜底）
   *
   * box=[w,h,d] / sphere=[r,ws,hs] / capsule=[r,h,rs,hs] / cylinder=[rt,rb,h,rs]
   * / cone=[r,h,rs] / icosahedron=[r,detail] / torus=[r,tube,rs,ts] / plane=[w,h]
   */
  args?: number[];
  /** 相对父节点位置（缺省 [0,0,0]） */
  position?: [number, number, number];
  /** 欧拉角（弧度，缺省 [0,0,0]） */
  rotation?: [number, number, number];
  /** 非等比缩放（缺省 [1,1,1]） */
  scale?: [number, number, number];
  /** 颜色：调色板槽位名或字面色值；省略表示继承父部件颜色 */
  color?: PaletteKey | string;
  /** 金属度 0~1（缺省按形状给低值） */
  metalness?: number;
  /** 粗糙度 0~1（缺省 0.75，低模统一偏哑光） */
  roughness?: number;
  /** 自发光强度（>0 且调色板有 emissive 时生效） */
  emissiveIntensity?: number;
  /** 透明度 0~1（省略为不透明；用于迷雾 / 幽灵 / 元素体） */
  opacity?: number;
  /** 挂点名：登记为不可见空节点，供装备挂件与血条对齐 */
  socket?: string;
  /** 子部件 */
  children?: ModelPart[];
}

/** 骨架原型（决定部件清单的生成方式，同时是统计与回退的分类标签） */
export type BodyArchetype =
  // —— 人形系 ——
  | 'biped'
  | 'biped_stocky'
  | 'biped_tall'
  | 'undead'
  | 'demon'
  | 'giant'
  // —— 兽形系 ——
  | 'quadruped'
  | 'quadruped_low'
  | 'centaur'
  | 'bird'
  | 'insect'
  | 'serpent'
  // —— 龙形系 ——
  | 'dragon'
  | 'wyrm'
  // —— 元素 / 构造 ——
  | 'slime'
  | 'elemental'
  | 'construct'
  | 'orb'
  | 'aberration'
  // —— 场景道具 ——
  | 'wall'
  | 'chest'
  | 'campfire'
  | 'signpost'
  | 'trap'
  | 'shrine'
  | 'shop_stall'
  | 'portal'
  | 'crystal'
  | 'pillar'
  | 'rock'
  | 'tree'
  /** 主题装饰层专用：贴地自发光熔岩口（非格子道具，由 SceneEnvironment.decorProp 按主题铺） */
  | 'lava_vent'
  /** 战斗舞台身份层：侧翼火盆（立杆 + 铁盆 + 竖立火苗），由 `planStageProps` 摆在两军外侧 */
  | 'stage_brazier'
  /** 战斗舞台身份层：后场残柱（断裂石柱），给两军剪影一个可读得开的背景层 */
  | 'stage_monolith'
  /** 战斗舞台身份层：贴地碎石簇，给一整片均匀的地台补地面纹理 */
  | 'stage_grit'
  // —— 装备挂件 ——
  | 'weapon'
  | 'shield'
  | 'helm'
  | 'plate'
  // —— 显式占位（未登记 id 的回退体）——
  | 'fallback';

/** 程序化模型配方 */
export interface ModelRecipe {
  /** 骨架原型 */
  archetype: BodyArchetype;
  /** 调色板 */
  palette: ModelPalette;
  /** 展开后的部件清单 */
  parts: ModelPart[];
  /** 模型标称高度（世界单位，脚底到头顶），供血条偏移与相机取景 */
  height: number;
  /** 挂点局部坐标表（socket 名 → 坐标），供装备挂件对齐 */
  sockets?: Record<string, [number, number, number]>;
}

/** 模型登记条目 */
export interface ModelEntry {
  /** 模型类别 */
  kind: ModelKind;
  /** 业务 id（raceId / enemyId / petType / CellType / 装备槽位等） */
  id: string;
  /**
   * glb 资产路径（当前全部为程序化模型，故一律省略）。
   * 填入后 `useModelLoader` 走 GLTF 加载，`recipe` 仅作为加载失败的兜底。
   */
  path?: string;
  /** Draco 压缩标记（配合 path 使用） */
  draco?: boolean;
  /** 剪辑名（glb 才需要，程序化模型用统一待机动画） */
  clipNames?: string[];
  /** 整体缩放（叠加在程序化尺寸之上，缺省 1） */
  scale?: number;
  /** 落地偏移（缺省 0，负值让模型沉入地面少许以贴合地形） */
  offsetY?: number;
  /** 程序化配方 */
  recipe: ModelRecipe;
  /** 是否显式声明为占位体（校验闸据此区分「真登记」与「显式回退」） */
  placeholder?: boolean;
  /** 登记但刻意不渲染（如 `empty` 空格：只有地面，不应出现道具体） */
  invisible?: boolean;
}

/** 解析结果：命中的登记条目 + 是否走了回退 */
export interface ResolvedModel {
  entry: ModelEntry;
  /** true 表示该 id 未登记，落到 `fallback` 占位体 */
  usedFallback: boolean;
}
