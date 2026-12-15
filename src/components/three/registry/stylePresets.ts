/**
 * @fileoverview 3D 场景环境与画质预设
 * @description 3D 化改造 D1/D4：把既有的区域主题（`@/config/exploration` 的 AreaTheme）
 *   翻译成 3D 场景的光照 / 雾 / 地面色，并定义三档画质参数。
 *
 *   口径：区域色调的**唯一事实来源仍是 2D 侧的 AreaTheme**，本表只补充 3D 独有能力
 *   （光色、光强、曝光、雾色、背景色），避免同一区域出现两份会漂移的配色。
 *   本表里写出来的每一个字段都必须被渲染层真正消费 —— 消费不到的字段是死配置，
 *   由 `test/components/three/registry/stylePresets.test.ts` 的源码守卫拦下。
 * @module components/three/registry/stylePresets
 */

import { AREA_THEME_MAP, DEFAULT_AREA_THEME, type AreaTheme } from '@/config/exploration';
import type { RenderQuality } from '@/modules/game';

/** 场景环境参数（一次解析，供相机 / 雾 / 灯光 / 地面材质共用） */
export interface SceneEnvironment {
  /** 主题标识（AreaTheme.theme） */
  theme: string;
  /** 画布背景色（同时作为远端雾色，形成无限远消融） */
  background: string;
  /** 雾色 */
  fogColor: string;
  /** 环境光颜色 */
  ambientColor: string;
  /** 环境光强度 */
  ambientIntensity: number;
  /** 主平行光颜色 */
  directionalColor: string;
  /** 主平行光强度 */
  directionalIntensity: number;
  /** 半球光强度（天空色取主平行光色、地面色取瓦片底色，负责"地面反弹光"这一项） */
  hemisphereIntensity: number;
  /**
   * 补光颜色（冷色，用来破"整片单色"）
   *
   * 为什么需要第二盏方向光：主平行光与环境光**同为暖色**的主题（目前只有火山），画面里
   * 没有任何蓝光源，真机量到满图的彩度与红蓝差几乎相等（53.52 vs 53.42）—— 蓝通道处处是
   * 最小通道，也就是"整片高饱和红"。这种偏色不是配色能治的：把地面反照率调成中性灰，
   * 在全暖的灯光下渲染出来仍是橙色。补光只**新增第五盏灯**，不去改 `ambientColor` /
   * `directionalColor` 那两项被守卫钉死的氛围锚点 —— 熔岩辉光的红本身是对的，缺的是一盏冷光。
   */
  fillColor: string;
  /**
   * 补光强度（≥ 0，**默认 0 等于不挂**）
   *
   * 与 `tileAlbedoGain` 同一套纪律：默认关死，只开放给真机量出"画面缺蓝"的主题，
   * 由守卫钉死白名单，否则它会变成第二个万能调光旋钮，把所有主题的对比度一起洗平。
   */
  fillIntensity: number;
  /**
   * 熔岩辉光色（暖橙，**只负责氛围**，不负责把物件照亮）
   *
   * 火山区的橙红必须由**一盏独立的低角度暖光**给，而不是让主平行光整个染成橙色。
   * 真机对照（同一片地图，只切墙体可见性）：墙体只占内容像素的 8.8%，却把非背景均值红通道
   * 抬了 +41、红蓝差抬了 +43 —— 整片的橙全是墙。而把墙的反照率从红蓝比 3.87:1 去饱和到
   * 1.80:1，渲染出来的墙**纹丝不动**，证明那个橙来自光色而不是几何体；把主光与环境光降温后，
   * 非背景红蓝差立刻 −38%、蓝通道 +49%，亮度与分离度还同时上升。
   * 所以结论是：主光管"看得清材质"，这盏暖光管"是火山"。原先两者混在一盏 5.6 强度的
   * `#ff9a4a` 上，等于把整个区域泡在橙汁里。
   */
  lavaColor: string;
  /** 熔岩辉光强度（≥ 0，**默认 0 等于不挂**，与 `fillIntensity` 同一条白名单纪律） */
  lavaIntensity: number;
  /**
   * 相机曝光（renderer.toneMappingExposure）
   *
   * 渲染层走 ACES 电影级色调映射（TresJS 默认），它在暗部是一条压得很狠的曲线：
   * 同样的光强在 ACES 下比线性映射暗一档，本表的光强数值是**按 ACES 标定**的，
   * 换掉色调映射必须同时重标本表，否则画面会整体发灰。
   */
  toneMappingExposure: number;
  /** 已揭示瓦片底色（来自 AreaTheme.surface） */
  surfaceColor: string;
  /** 墙体色调（来自 AreaTheme.wallTone） */
  wallColor: string;
  /** 未揭示迷雾瓦颜色 */
  fogTileColor: string;
  /**
   * 地面 / 墙体 / 迷雾瓦的**反照率增益**（≥ 1，只准提亮不准压暗）
   *
   * 为什么需要它：`AreaTheme.surface` / `wallTone` 是给 2D CSS 网格配的，那里的格子落在
   * 一层浅色的界面底上，肉眼够用；搬进 3D 后同一份颜色要扛 ACES 暗部曲线 + 高光化的
   * `MeshStandardMaterial`（roughness 0.9、无环境贴图），腐化区 / 火山 / 虫巢这种近黑反照率
   * 直接被压成一片糊。真机对照过两条出路（见验收清单执行记录）：
   *   - 只堆光强：corrupt 要 ×2.5、volcanic 要 ×2.5 才达标，截图上紫雾发乳白、墙面受光面
   *     与背光面被冲平，正是用户抱怨的"粗糙 / 发灰"；
   *   - 抬地面反照率：corrupt ×1.6 反照率 + ×2.0 光强即达标，道具亮度分毫不动、
   *     过曝占比不变，墙面明暗关系保住。
   * 所以地面走反照率、道具走光照，两条腿分开。**这不是第二份配色** —— 颜色仍取自
   * `AreaTheme`，这里只有一个标量增益，且由守卫钉住不得小于 1（不许反向压暗）。
   */
  tileAlbedoGain: number;
  /**
   * 主题装饰道具 id（`prop` 命名空间，**空串 = 不铺装饰**）
   *
   * 为什么非要有实体道具：火山的"橙红从岩石里透出来"用灯做不出来。真机把
   * `lavaIntensity` 从 0 扫到 8.5，画面只是"暖砂岩 → 暖桃色砂岩"的连续变色，没有一处真的在亮 ——
   * 平行光只能给反照率染色，给不出亮部。辉光必须由**自发光几何体**承担，画面里得有一个
   * 真在发光的物体，`lavaColor` 那盏低角度暖光只负责把它周围照亮。
   *
   * 为什么铺在空格上：`cellType === 'empty'` 的格子在画面里是一整片没有任何特征的暗地面
   * （真机量过：满图只有约四分之一是内容），它是"画面平、空"的主要来源。按主题在这些格子上
   * 铺低矮的贴地熔岩口，同时补上主题身份与内容密度，且不碰任何玩法语义 —— 装饰层不可交互。
   */
  decorProp: string;
  /**
   * 装饰道具落在空格上的概率（0~1，**默认 0 等于不铺**）
   *
   * 与 `fillIntensity` / `lavaIntensity` 同一套纪律：默认关死，只开放给真机取证过的主题，
   * 由守卫钉死白名单；开了就必须过"看得出来"的下限，否则又是一个空转旋钮。
   * 铺设位置由 `decorCellHit` 的格子哈希决定 —— 同一张地图上位置稳定，不随每次重算抖动。
   */
  decorDensity: number;
  /** 暗角强度 0~1（驱动覆盖层渐变，来自 AreaTheme.vignette） */
  vignette: number;
}

/**
 * 主题 → 3D 环境增量（未列出的主题走 DEFAULT_ENVIRONMENT_EXTRA）
 *
 * 光强口径（2026-12-09 真机标定）：本表的 `ambientIntensity` / `directionalIntensity` /
 * `hemisphereIntensity` / `toneMappingExposure` 是**在 ACES 色调映射下量出来的可读性数值**，
 * 不是随手填的氛围值。上一版整体偏暗（赤岩谷满图合成亮度 30.6 / 255，非背景像素仅 8.3%），
 * 整片沉在暗红棕里，用户反馈"3D 模型太粗糙"有一半其实是这个造成的。
 *
 * 标定过程（见 `doc/project/3D_MANUAL_ACCEPTANCE.md` 执行记录）：以赤岩谷（wasteland）为 A/B 基准，
 * 固定机位逐档扫光强与曝光，取"亮度可辨而墙面明暗面尚未被冲平"的那一档 ——
 * 环境光 ×1.76、主平行光 ×1.65、半球光 ×2.0、曝光 1.0 → 1.5 时合成亮度 42.6 / 非背景像素 28.1%。
 *
 * 其余十个主题**逐个上真机重标**（2026-12-09 第二批），结论是"同一倍率平移"这个假设**站不住**：
 * 近黑反照率的腐化区 / 火山 / 虫巢按同一倍率抬完仍然不达标，而继续堆光强会把画面堆成发灰的糊。
 * 于是每个主题各留一组实测达标值（含 `tileAlbedoGain`），达标判据事先定死：中心 386 设备像素窗
 * 均值亮度 ≥ 65、全画幅非背景覆盖率 ≥ 20%、全画幅过曝 < 0.5%、色桶数不得低于改造前。
 */
const THEME_ENVIRONMENT_EXTRA: Record<string, Partial<SceneEnvironment>> = {
  forest: { background: '#16241a', ambientColor: '#8fbf7a', ambientIntensity: 1.32, directionalColor: '#fff2d0', directionalIntensity: 2.5, hemisphereIntensity: 0.65, toneMappingExposure: 1.5, fogTileColor: '#1d2c20' },
  coast: { background: '#0e1c26', ambientColor: '#7fb0c8', ambientIntensity: 1.4, directionalColor: '#dff0ff', directionalIntensity: 2.25, hemisphereIntensity: 0.7, toneMappingExposure: 1.5, fogTileColor: '#15242e' },
  wasteland: { background: '#241a10', ambientColor: '#d2a878', ambientIntensity: 1.5, directionalColor: '#ffd9a0', directionalIntensity: 2.8, hemisphereIntensity: 0.7, toneMappingExposure: 1.5, fogTileColor: '#2a2016' },
  mountain: { background: '#1a1a20', ambientColor: '#a8a8b8', ambientIntensity: 1.5, directionalColor: '#f0f0ff', directionalIntensity: 2.76, hemisphereIntensity: 0.72, toneMappingExposure: 1.5, fogTileColor: '#22222a' },
  corrupt: { background: '#140f1c', ambientColor: '#8a6aa8', ambientIntensity: 2.1, directionalColor: '#c8a0ff', directionalIntensity: 3.7, hemisphereIntensity: 1.0, toneMappingExposure: 1.6, fogTileColor: '#1a1424', tileAlbedoGain: 1.6 },
  plains: { background: '#1c2416', ambientColor: '#b8c890', ambientIntensity: 1.5, directionalColor: '#fff6d8', directionalIntensity: 2.65, hemisphereIntensity: 0.75, toneMappingExposure: 1.5, fogTileColor: '#222a1c' },
  jungle: { background: '#0d1f12', ambientColor: '#6ab07a', ambientIntensity: 1.25, directionalColor: '#e8ffd0', directionalIntensity: 2.15, hemisphereIntensity: 0.6, toneMappingExposure: 1.5, fogTileColor: '#132a18' },
  volcanic: { background: '#1e0d0a', ambientColor: '#c8a48f', ambientIntensity: 2.2, directionalColor: '#ffe0c0', directionalIntensity: 3.0, hemisphereIntensity: 1.2, toneMappingExposure: 1.45, fogTileColor: '#2a1611', tileAlbedoGain: 1.2, fillColor: '#4a7fe0', fillIntensity: 3.2, lavaColor: '#ff5a1e', lavaIntensity: 6.5, decorProp: 'lava_vent', decorDensity: 0.55 },
  frozen: { background: '#141c26', ambientColor: '#a8c8e0', ambientIntensity: 1.55, directionalColor: '#e8f4ff', directionalIntensity: 2.4, hemisphereIntensity: 0.8, toneMappingExposure: 1.4, fogTileColor: '#1e2833' },
  hive: { background: '#1c1710', ambientColor: '#c8a86a', ambientIntensity: 2.2, directionalColor: '#ffd89a', directionalIntensity: 3.9, hemisphereIntensity: 1.0, toneMappingExposure: 1.6, fogTileColor: '#241d14' },
  generic: { background: '#12121c', ambientColor: '#9a9ab0', ambientIntensity: 1.5, directionalColor: '#f2f2ff', directionalIntensity: 2.76, hemisphereIntensity: 0.72, toneMappingExposure: 1.5, fogTileColor: '#1a1a26' },
};

const DEFAULT_ENVIRONMENT_EXTRA: Partial<SceneEnvironment> = THEME_ENVIRONMENT_EXTRA.generic;

/**
 * 线性雾的近/远端（世界单位）
 *
 * 原表挂的是 `fogDensity`，但渲染层用的是 `<TresFog>`（线性雾，参数是 color/near/far），
 * 指数密度从来没被消费过 —— 死配置比没配置更坏，因为改它看不出差别还会以为生效了。
 * 改成常量把口径说清楚：远景消融由 near/far 控制，低画质档整体关雾走 `QualityPreset.fog`。
 */
export const SCENE_FOG_NEAR = 18;
export const SCENE_FOG_FAR = 64;

/**
 * 补光的方向（世界坐标，同 `TresDirectionalLight` 的 position 口径）
 *
 * 取**主平行光的对侧 + 低仰角**：主光在 `[10, 16, 8]`，补光走 `[-9, 3, -7]`。
 * 低仰角是关键 —— 补光若也从高處打，瓦片顶面本来就已被主光打满，多给一份只是整体提亮、
 * 把墙面受光面与背光面一起冲平；压在接近水平，顶面几乎不受光（法线点乘很小），
 * 抬起来的正是主光照不到的那一面墙。
 */
export const SCENE_FILL_DIRECTION: [number, number, number] = [-9, 3, -7];

/**
 * 熔岩辉光的方向（世界坐标，同 `TresDirectionalLight` 的 position 口径）
 *
 * **压在接近水平的高度**（y = 1.1）是这盏灯的全部要点：暖光若也从高处打，就又是一盏"把一切染橙"
 * 的主光，等于把老问题换个名字搬回来。低角度掠射只打竖直面（墙基、道具侧面），顶面几乎不受光，
 * 于是橙红出现在贴近地面的那一圈 —— 那是"被岩浆照亮"的样子，而不是"被刷了橙漆"。
 *
 * 水平方位在 2026-12-11 第十一批从 `[8, 1.1, -6]` 改成 `[2, 1.1, -9.5]`（**只改方位，强度和仰角都不动**）。
 * 起因是上一批如实留下的负面：相机正对的那对长侧面（`wall-left` / `wall-right`，法线 ±X）单独可见时
 * 亮度跨度只有 3.6 / 5.4，彩度却高到 168~171，且 R 通道削顶 2.53% / 19.4% —— 渲成一整片炽橙、
 * 受光面与背光面无明暗差。逐灯消融显示**只有**关掉这盏灯能把两者抬到 34.3 / 31.0 并把削顶归零，
 * 其余四盏最多抬到 23.5，于是它被定为压平元凶。物理对得上：旧方位的水平分量 (0.79, 0.11, −0.59) 让
 * 长侧面吃到 `N·L ≈ 0.79 × 6.5 = 5.1`，顶面只吃 `0.11 × 6.5 = 0.72` 但另有主光 2.22，两者被推到
 * 同一个饱和档，R 顶死后没有余量再表达明暗差。
 *
 * 新方位让暖光沿那对长侧面的**切向**掠射（正对的那面是看不见的背面），跨度回到 25.7 / 23.3、削顶归零，
 * 而另一对长侧面（法线 ±Z）保持 46.2 / 44.5、地面跨度反而从 5.4 涨到 18.1 且彩度略升 —— 不是拆东墙补西墙。
 *
 * 两条别照着抄的教训：
 * - **不是强度问题**。`lavaIntensity` 从 6.5 一路降到 2.0 也能把跨度做到 20.6，但 WR 只有 16.8 仍不达标，
 *   还把地面彩度从 33.8 洗到 25.6（牺牲氛围换跨度），且会撞既有守卫"`lavaIntensity > 0` 时必须 ≥ 4"。
 *   把仰角单独从 1.1 抬到 2.5 也无效（跨度只有 7.0）。
 * - **面内仍然是平的**。墙体是平面盒体 + 纯方向光，同朝向所有面片法线相同 ⇒ 同一常量色，改灯位只改善
 *   **朝向之间**的对比。要出面内层次得靠逐实例反照率抖动或墙基顶点 AO，属后续批次。
 */
export const SCENE_LAVA_DIRECTION: [number, number, number] = [2, 1.1, -9.5];

/**
 * 墙根环境遮蔽的四个参数（顶点色，落点在 `sceneObjects.paintWallRootAO`）
 *
 * 第十二批的立项依据是上一批如实留下的负面：**一整面墙从上到下是同一个常量色**。真机实测
 * 归一化面内梯度 `grad` 只有 −0.013 ~ +0.012，且**关掉五盏灯中的任意一盏它都纹丝不动** ——
 * 说明这与光照无关，是"平面盒体 + 纯方向光 ⇒ 同朝向所有顶点同值"的几何必然，光照路线到
 * 此已尽（上一批改灯位改善的是**朝向之间**的对比，改不了面内）。
 *
 * 形状是**只在底部 `BAND` 高度内压暗、上方随高度提亮 `LIFT`**，而不是整面墙套一条 smoothstep：
 * 第一版就是后者（floor 0.60），grad / colRel 两项指标全部达标，画面却被乘成**暗红褐**、满图
 * 均值掉 25% —— 单向数值指标每项都能变好而画面更糟，这一版是被 @5 墙角截图当场抓住后撤掉的。
 *
 * ⚠ 第十五批纠正：第十二~十四批这段注释写的"只压底部 30%、上方一律不动"**在渲染结果里一条都没
 * 成立**。墙几何是 `new THREE.BoxGeometry(w, h, d)`，竖直方向**没有分段** ⇒ 全 24 个顶点里只有
 * t=0、t=1 两排（真机 `__b15vtx` 实测 `segs [1,1,1] / vcount 24 / distinctT 2`），`t < BAND`
 * 只在墙根那一排命中，渲出来自始至终是**一根整面高的线性斜坡 0.75→1.14**，`BAND` 是个死常量。
 * 页内实验直接证明：把顶点色写成"只压底部 30%"与写成"全高线性"，四场 `grad` 读到 0.071~0.089 与
 * 0.081~0.103，**分不出来** —— 因为没有中间顶点，两种剖面渲出来是同一根直线。
 * 真正的修复是补上高度分段（`SEGMENTS`），`BAND` 才有东西可管。
 *
 * 四个量各自的意义：
 * - `SEGMENTS` 沿高度的分段数。**必须有落在 (0, BAND) 内的顶点，`BAND` 才表达得出来**：
 *   分段数为 3 时顶点 t = 0/0.333/0.667/1，仍然没有任何顶点落在 (0, 0.30) 内 ⇒ 与 1 同样无效；
 *   取 6 让 t = 0.1667 与 0.333 一里一外夹住 BAND=0.30。顶点数 24 → 64（真机实测，仍是一次性
 *   build 期写色，无每帧开销）。
 * - `BAND` 受影响的底部高度占比（0.30 ⇒ 只有下沿 30% 参与压暗，上方只随 `LIFT` 提亮）
 * - `DEPTH` 墙根最深处的压暗比例（0.35 ⇒ 墙根顶点色 0.65，在 `BAND` 内线性抬到 1）
 * - `LIFT` 墙顶的提亮上限（0.10 ⇒ 顶部顶点色 1.10，用来配平底部压暗、保住整体亮度）
 *
 * 第十五批把 DEPTH 0.25→0.35、LIFT 0.14→0.10 的理由（**不是**为了让数值好看）：只补分段、常量
 * 不动的那一版（DEPTH 0.25 / LIFT 0.14）逐实例 `grad` 只从出厂的 0.081~0.103 抬到 0.093~0.120
 * （+15%~21%），两块不同裁剪的 1:1 真机截图自看仍然"偏平"。DEPTH 0.35 / LIFT 0.10 在同样两块
 * 1:1 截图上墙根接触带明确可读、墙顶仍保住亮度，且满图 `mean 32.00 → 32.19`、
 * `chroma 33.15 → 33.29`、`hot 0.223 → 0.226` —— 没有拿整体变暗换层次。
 * 反向对照（DEPTH 0.45 / LIFT 0）的 `grad` 最高（0.137~0.174）、满图均值只掉 0.5%，**数值上全过**，
 * 但 1:1 自看是六个候选里最灰最闷的一版，被"亲自看"这一条否掉 —— 又一次单向数值指标刷分现场。
 */
export const WALL_AO_SEGMENTS = 6;
export const WALL_AO_BAND = 0.30;
export const WALL_AO_DEPTH = 0.35;
export const WALL_AO_LIFT = 0.10;

/**
 * 墙根压暗区内的**剖面曲线**（第十六批新增这一维；入参 `s` = 面高内归一化的墙根距离，
 * `s = t / BAND ∈ [0,1]`，返回 0 = 压到最深、1 = 完全不压）
 *
 * 前四批把 `BAND` / `DEPTH` / `LIFT` / `SEGMENTS` 四个量都标定过了，但它们在受影响的区间内
 * **始终是同一条直线** —— 也就是"从墙根到 `BAND` 顶匀速变亮"。本批单独扫这一维（四个量全部
 * 钉死不动，只换 `s → 返回值` 的形状），真机同会话、同 fixture、同一次消融里比五种剖面：
 *
 * | 剖面 | 四场 `grad` 相对出厂 | 判定 |
 * |---|---|---|
 * | `s`（线性，前四批） | 0（基线） | 对照 |
 * | **`s²`（本批采用）** | **+0.022 ~ +0.037** | 胜出 |
 * | `√s` | −0.022 ~ −0.027 | 否（暗部被抬离地面） |
 * | `3s²−2s³`（smoothstep） | −0.003 ~ −0.004 | 否（贴地那一小段被抹平） |
 *
 * 机位是**拉近到限位再判**的（`pose.distance` 7 = `minDistance`、俯仰 30.1° = `minPitch`，
 * 标定"1 世界单位 = 203 CSS 像素"）：默认机位（15 / 48°）只有 70 px/单位，墙面在屏上约 63 px 高，
 * 底部 30% 的剖面差异压在十几个像素里，肉眼判不动 —— 玩家能用滚轮 / 拖拽拉到这个机位，
 * 所以它是有效观感证据，且缩放走的是应用自己的 `wheel` / `pointer` 事件，不是我去改 pose。
 *
 * 两条"看着像但其实不是"的候选，证伪方式写在档案里（`b16_numbers.md` §6）：
 * - **不是"再压深一点"**：把 `DEPTH` 从 0.35 降到 0.30 的线性对照，`grad` 反而 **−0.016 ~ −0.019**。
 * - **不是"把暗区加宽"**：`BAND` 0.30→0.42 的线性对照也能把 `grad` 推到 +0.013 ~ +0.024，
 *   看着同样"过线"。但放大差分图（候选 vs 出厂，逐像素亮度差 ×24）显示它暗化了 **66413** 个像素、
 *   满图均差 −0.624，比 `s²` 的 **41617** 个 / −0.427 **多得多**，红区沿墙面向上爬、`mi` 中段被拉低
 *   —— 那是"把半面墙糊暗"，不是接触阴影。**暗化像素更多而 `grad` 更低**，这一条同时证伪了
 *   "曲率只是深度/宽度的代理"：如果它只是代理，暗化多的那个应当 grad 更高。
 * - `smoothstep` 的失败方式值得记：它在 `s=0` 处导数为 0，等于把**最贴地那一小段的最暗值抹平**，
 *   而接触阴影的全部信息就在那一小段里，所以数值与观感一起退回。
 *
 * `s²` 的代价如实记：满图 `mean 32.21 → 32.16`、`chroma 33.31 → 33.27`、`r245 0.457 → 0.455`
 * （都 <0.2%，在事先写下的 1% 不伤害线内），中段 `mi` 与顶段 `hi` 读数**逐位不变** —— 因为
 * `BAND = 0.30` 以下才有改动，而 `mi` 取的是 t∈[0.40,0.62]。
 */
export function wallAoCurve(s: number): number {
  return s * s;
}

/**
 * 墙体逐实例反照率的三件套（第十三批引入，第十四批改造）
 *
 * 立项依据（第十四批）：上一批只做完了"全局有没有起伏"，没做"相邻两段有没有差别"。把**几何相邻**
 * 的两段逐个配对量（玩家尺度取样、按世界 XZ 排序、只算间距 ≤1.3 的真相邻对）后，±0.12 连续哈希下
 * 相邻对的相对差中位数只有 0.0308 ~ 0.0445，**44% ~ 67% 的相邻对相对差 < 4%**，最差的一对是
 * **0.0003**（左右两段实际同色、块界消失），下边界墙还出现过 3 段连续同色。
 * `instRel` / `ratio` / 满图指标对这件事全部看不见 —— 它们是全局量，一条墙上左右两段同色照样能报 0.04。
 *
 * 尺子两端都标过才敢定线（同一机位、玩家尺度 CSS 像素）：
 * - 零端：四场因子全写 1 ⇒ 相邻相对差中位数 0.0010 ~ 0.0048、相对差 <4% 的相邻对**占满 100%**、
 *   同色连段最长 **4 ~ 10 段**（整条墙糊成一条挤出带）；
 * - 真值端：已知 ±0.15 交替 ⇒ 中位数 0.1463 ~ 0.1847、相对差 <4% 归零、同色连段 1。
 *
 * 三个量各自的意义与为什么是这个形状：
 * - `LEVELS` 反照率档数。连续哈希下"相邻两段撞上几乎相同的值"是概率事件、压不下去；**量化成有限档**
 *   才能让"不同档"必然差 `2·JITTER/(LEVELS−1)`。取 3 是实测最优：3 档相邻差下限 0.15，
 *   4 档只有 0.10（`wall-right` 的中位数掉到 0.0421，破 0.050 的线）。
 * - `JITTER` 量化前后的总幅度（0.15 ⇒ 三档落在 0.85 / 1.00 / 1.15）。0.12 那一档四场最低中位数
 *   只有 0.0503、对 0.050 的达标线**零余量**（地图一大就可能破线），故取 0.15（最低 0.0634、余量 26%）。
 * - `FINE_JITTER` 档内细抖。量化单独用会有新毛病：同档的相邻两段**逐字节同值**，连起来就是没有块界的
 *   一条带，档内再叠一个**换常数**的哈希抖 ±0.02 专门打断它。
 *   如实记：当初立项用的证据是"`LEVELS=3` 时同色连段 3 段"，而这条统计量本身**靠哈希运气**——离线把
 *   "只换细抖偏移常数"的 121 组等价实现各跑一遍，连段（判同色的阈取相邻相对差 <1%）分布是
 *   `{2:21, 3:87, 4:13}`，取 ≤2 当线会把 78% 的等价实现判红。细抖真正的硬理由是**同档相邻不许逐字节
 *   相同**（去掉细抖这一项从 0 跳到 0.37），不是连段长度；±0.02 的观感由玩家尺度自看图放行。
 *
 * 守卫带（`test/.../stylePresets.test.ts` 写死，不从本表反推）：`LEVELS` 只放行 3、`JITTER` ∈ [0.12, 0.16]、
 * `FINE_JITTER` ∈ [0.01, 0.02]，并额外钉一条自洽式 `JITTER + FINE ≤ 0.18` —— 因子的理论极值是
 * `1 ∓ (JITTER + FINE)`，而行为守卫的因子带端是 `1 ± 0.18`；上一版把上界分别填成 0.18 / 0.04（和 0.22），
 * 两条守卫自己互相打脸，变异 `FINE = 0.05` 同时打红静态带与因子带就是证据。
 *
 * 实测（真实构建，玩家尺度，两轮复测取包络）：四场相邻相对差中位数 **0.0606 ~ 0.0805**、相对差
 * <4% 的相邻对 4/9 ~ 8/20、同色连段（<1% 判同色）全部 ≤2 —— 这个 2 是运气值，分布见上面
 * `FINE_JITTER` 那条、守卫里已换成"<5% 判同色 ≤5"；`instRel` 0.0576 ~ 0.0718、`ratio` 1.19 ~ 1.25；
 * 满图（全画幅 CSS 像素分母）`mean 32.02 → 31.99~32.00`、`chroma 33.18 → 33.14~33.16`、
 * `R≥245 0.451% → 0.450%`、`hot 0.223 → 0.221~0.223` —— 零亮度损失。逐场面心均值两轮差 ≤0.15/255。
 * **如实记**：最差的那一对相邻段仍有 `min` 0.0005 ~ 0.0019（同档相邻只被细抖拉开 ≤4%），
 * 判据里没有 `min` 那条线 —— 这是接受的设计（同档相邻的概率本身就是 1/档数），不是漏测。
 *
 * 三条别照着抄的教训：
 * - **数值最漂亮的候选往往是棋盘**：反向对照"两值交替 ±0.16"拿到相邻中位数 0.1568 ~ 0.1974、
 *   `<4%` 归零、连段 1，四场全项碾压本批选定的配置，肉眼看却是**等间隔的机器拉链**；"奇偶强制分半"
 *   那一版同样被自看否掉（而且它因奇偶分半只取到 2 档，`wall-right` 的 `instRel` 自己塌到 0.033）。
 *   幅度与档数必须由**玩家尺度的自看截图**定，不能只看数。
 * - **自看图不能比玩家视角小**：上一批"远景几乎不可辨""0.16 逐块跳色风险抬头"两个判断，都是在查看器
 *   把 5056×2340 整体缩到 ~1.2M 像素的图上做的 —— 那比玩家实际看到的 2528×1170 还小 2.4 倍，方向是反的。
 * - **档数不是越多越好**：档越多相邻差下限越小，`LEVELS=5` 时中位数掉回 0.0305 ~ 0.0551，
 *   比 3 档差一档；但档越少"同档相邻"的概率越高（≈1/LEVELS），所以要靠 `FINE_JITTER` 补。
 */
export const WALL_TONE_LEVELS = 3;
export const WALL_TONE_JITTER = 0.15;
export const WALL_TONE_FINE_JITTER = 0.02;

/**
 * 3D 战斗舞台的灯组与地板（单源常量，守卫可直接断言）
 *
 * 2026-12-10 真机重标的起因：给无面者 / 怨灵补模型水位后第一次真机截图，量到满图合成亮度
 * **13.8 / 255**、非背景覆盖率 **1.2%**、模型屏幕窗内 p95 只有 **46**。也就是说台上两军
 * 几乎全是剪影 —— 用户反馈的"3D 模型太粗糙"，在战斗这一侧**根本不是配方问题，是灯没开够**。
 * 旧灯组是 ambient 0.85 + 主光 1.5 + 半球 0.4 + 曝光 1，恰好是探索场景（ambient 1.5 /
 * 主光 2.76 / 曝光 1.5）的一半，而探索场景当年同一套判据下也是"整片沉在暗色里"被整改过的。
 *
 * 口径与 `THEME_ENVIRONMENT_EXTRA` 完全一致：**这些数值是在 ACES 色调映射下量出来的可读性数值**，
 * 不是氛围值。判据（真机截图自看 + 数值）：满图均值亮度 ≥ 45、模型屏幕窗 p95 ≥ 90、
 * 过曝 < 0.5%、色桶数不得低于改前。改灯必须重新真机标定，不许只改数字。
 *
 * 补光（`fillColor` / `fillIntensity`）走冷色且压在低仰角，与探索场景同一条理由：
 * 台上一蓝一暖两盏侧光才能让"剪影"变成"有受光面和背光面的体块"。全暖会把两军一起染黄。
 */
export interface CombatStageEnvironment {
  /** 环境光颜色 */
  ambientColor: string;
  /** 环境光强度 */
  ambientIntensity: number;
  /** 主平行光颜色（暖） */
  keyColor: string;
  /** 主平行光强度 */
  keyIntensity: number;
  /** 主平行光位置（同 `TresDirectionalLight` 的 position 口径） */
  keyPosition: [number, number, number];
  /** 冷补光颜色 */
  fillColor: string;
  /** 冷补光强度（≥ 2 才算真的挂了灯，低于这个值在台上看不出来 —— 空转旋钮纪律） */
  fillIntensity: number;
  /** 冷补光位置（低仰角，只打侧面不打顶面） */
  fillPosition: [number, number, number];
  /** 半球光天空色 */
  hemiSky: string;
  /** 半球光地面色（地板反照） */
  hemiGround: string;
  /** 半球光强度 */
  hemiIntensity: number;
  /** 站位地台颜色（旧值 #23232f 在 ACES 下与背景同黑，地台等于不存在） */
  groundColor: string;
  /** 画布背景色 */
  clearColor: string;
  /** 雾色（与背景同色，形成无限远消融） */
  fogColor: string;
  /** 线性雾近端（相机在 z≈5.9，模型距相机约 7.2，近端必须大于它才不误伤两军） */
  fogNear: number;
  /** 线性雾远端 */
  fogFar: number;
  /** 相机曝光（renderer.toneMappingExposure，按 ACES 标定） */
  toneMappingExposure: number;
  /**
   * 我方半区地台嵌入色（暖砂岩）
   *
   * 为什么要有两块嵌入石板：改前地台是一整块 26×14 的均匀蓝灰盒，六个地面采样窗的
   * 色桶数**清一色为 1**、我方窗与敌方窗的红蓝差一模一样（都是 −46.2）。横版对峙构图
   * 里"两军各自的阵地"这件事在画面中完全没有对应物。
   *
   * 分色必须由**色相**给而不是亮度：平行光是无衰减的方向光，水平台面在左右两半收到的
   * 照度本来就相同（真机量过：改前我方 / 敌方窗均值 74.2 与 74.3，只差 0.1），
   * 拿亮度差去区分两军等于只把一侧调亮 —— 那是上一批被自己推翻过的刷分方式。
   */
  deckAllyColor: string;
  /** 敌方半区地台嵌入色（冷板岩，与暖砂岩必须在红蓝差的两侧，守卫钉死） */
  deckFoeColor: string;
  /**
   * 中线接缝色（黄铜，兼作自发光色）
   *
   * 两军之间那条对峙线在改前什么也不是 —— 中线窗与两侧地台窗读数完全相同。
   * 一条微发光的接缝同时干两件事：给画面正中一个可聚焦的锚点，以及把"两块阵地"
   * 缝成一个场地。底色与发光色同一个值是有意的：接缝要读成"嵌在地台里的金属条"，
   * 不是"地台上贴了一条橙色胶带"，所以强度必须留在线性段（见 `seamIntensity`）。
   */
  seamColor: string;
  /**
   * 中线接缝自发光强度
   *
   * 与配方发光件同一条纪律：0.45 以下在满图里根本看不见（空转旋钮），
   * 1.6 以上会被 ACES 亮部把三通道一起压进白（`#ff6a1e`@1.6 实测渲成奶黄）。
   */
  seamIntensity: number;
  /**
   * 地面碎石簇的数量（0 = 不铺，上限由 `MAX_STAGE_GRIT` 封顶）
   *
   * 铺点位置由 `stageCellHash01` 决定 —— 同一场战斗里碎石绝不许挪位置。
   * 数量下限由守卫钉死：低于 4 簇在画面里与不铺无差，属于空转旋钮。
   */
  gritCount: number;
}

/** 战斗舞台灯组（改一个数就得重新真机截图取证） */
export const COMBAT_STAGE_ENV: CombatStageEnvironment = {
  ambientColor: '#a8a8c0',
  ambientIntensity: 1.7,
  keyColor: '#fff2d8',
  keyIntensity: 2.6,
  keyPosition: [6, 12, 8],
  fillColor: '#4a7fe0',
  fillIntensity: 2.6,
  fillPosition: [-7, 3.2, 6],
  hemiSky: '#8ab0ff',
  hemiGround: '#3a3a48',
  hemiIntensity: 0.95,
  groundColor: '#3a3f52',
  clearColor: '#0d0d16',
  fogColor: '#0d0d16',
  fogNear: 13,
  fogFar: 34,
  toneMappingExposure: 1.4,
  // 我方暖砂岩 / 敌方冷板岩：两者的红蓝差必须一正一负（守卫按 ±18 钉死），
  // 明度则刻意压在彼此附近 —— 区分靠色相，不靠把哪一侧调亮。
  // 两轮真机才定下这两个色：第一轮 #6b5a42 渲成 (132,112,93) 的卡其地毯，比地台亮 55%，
  // "两军阵地"变成"左半边刷了黄漆"；第二轮压到 #4a4136 又过头，渲成 (86,75,72) 的灰泥地，
  // 彩度只剩 14（地台本身是 47），等于把左半边洗灰。取中间值让彩度回到 50 一档。
  deckAllyColor: '#5b462c',
  deckFoeColor: '#3a4658',
  // 接缝第一轮是 #c08a2e @1.05，渲成 (190,167,105) 的奶黄宽带 —— 与探索侧熔岩口
  // 当年"亮橙高强度渲成奶黄"是同一条 ACES 亮部曲线。压深 + 降强度后回到饱和黄铜。
  seamColor: '#a06a18',
  seamIntensity: 0.8,
  gritCount: 9,
};

/** 由 AreaTheme 解析场景环境（纯函数，无副作用，可直接单测） */
export function resolveEnvironment(theme: AreaTheme): SceneEnvironment {
  const extra = THEME_ENVIRONMENT_EXTRA[theme.theme] ?? DEFAULT_ENVIRONMENT_EXTRA;
  return {
    theme: theme.theme,
    background: extra.background ?? '#12121c',
    fogColor: extra.background ?? '#12121c',
    ambientColor: extra.ambientColor ?? '#9a9ab0',
    ambientIntensity: extra.ambientIntensity ?? 1.5,
    directionalColor: extra.directionalColor ?? '#f2f2ff',
    directionalIntensity: extra.directionalIntensity ?? 2.76,
    hemisphereIntensity: extra.hemisphereIntensity ?? 0.72,
    fillColor: extra.fillColor ?? '#8fa8c8',
    fillIntensity: Math.max(0, extra.fillIntensity ?? 0),
    lavaColor: extra.lavaColor ?? '#ff6a2a',
    lavaIntensity: Math.max(0, extra.lavaIntensity ?? 0),
    toneMappingExposure: extra.toneMappingExposure ?? 1.5,
    surfaceColor: theme.surface,
    wallColor: theme.wallTone,
    fogTileColor: extra.fogTileColor ?? '#1a1a26',
    tileAlbedoGain: Math.max(1, extra.tileAlbedoGain ?? 1),
    decorProp: extra.decorProp ?? '',
    decorDensity: Math.min(1, Math.max(0, extra.decorDensity ?? 0)),
    vignette: theme.vignette,
  };
}

/**
 * 某个格子是否落中主题装饰道具（纯函数，同坐标必得同结果）
 *
 * 必须是**确定性**的：`propItems` 是个 computed，格子状态一变就整表重算。若用
 * `Math.random()`，每次重算都会把岩浆口挪一遍位置，画面会闪；用格子坐标做哈希，
 * 则同一张地图上位置恒定，换区域才换一批。
 *
 * 只用 (x, y) 而不用地图种子：装饰是地面纹理的一部分，玩家在同一区域里来回走、
 * 反复揭示同一格时不该看到它凭空出现或消失。
 */
export function decorCellHit(x: number, y: number, density: number): boolean {
  if (density <= 0) return false;
  if (density >= 1) return true;
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296 < density;
}

/** 按区域 id 解析场景环境（未配置区域回退默认主题，与 2D 侧同口径） */
export function resolveEnvironmentByArea(areaId: string | null | undefined): SceneEnvironment {
  const theme = AREA_THEME_MAP[areaId ?? ''] ?? DEFAULT_AREA_THEME;
  return resolveEnvironment(theme);
}

/** 画质档位参数 */
export interface QualityPreset {
  /** 设备像素比上限（低档压到 1，直接减少 4 倍片元） */
  maxPixelRatio: number;
  /** 是否启用平行光投影 */
  shadows: boolean;
  /** 是否启用指数雾（低档关闭可省每帧雾计算） */
  fog: boolean;
  /** 可视格子上限（超出按到玩家距离裁剪，实例化渲染的硬保险丝） */
  maxVisibleTiles: number;
  /** 是否渲染装饰物（树木 / 岩石），低档关闭 */
  decorations: boolean;
  /** 抗锯齿（低档关闭） */
  antialias: boolean;
}

/** 三档画质预设（设计稿 §3.5：阴影 / 雾 / 像素比 dpr 上限） */
export const RENDER_QUALITY_PRESETS: Record<RenderQuality, QualityPreset> = {
  high: { maxPixelRatio: 2, shadows: true, fog: true, maxVisibleTiles: 400, decorations: true, antialias: true },
  medium: { maxPixelRatio: 1.5, shadows: false, fog: true, maxVisibleTiles: 256, decorations: true, antialias: true },
  low: { maxPixelRatio: 1, shadows: false, fog: false, maxVisibleTiles: 160, decorations: false, antialias: false },
};

/** 画质档位归一化（非法值退回 medium，避免脏存档把渲染层打进未知分支） */
export function normalizeQuality(input: string | null | undefined): RenderQuality {
  return input === 'high' || input === 'low' || input === 'medium' ? input : 'medium';
}

/** 取画质预设（非法值走 medium） */
export function qualityPreset(input: string | null | undefined): QualityPreset {
  return RENDER_QUALITY_PRESETS[normalizeQuality(input)];
}
