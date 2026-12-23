/**
 * @fileoverview 场景级 three 对象工厂（实例化瓦片场 / 墙段 / 地面）
 * @description 3D 化改造 D1：探索网格用 InstancedMesh 一次 draw call 画完，
 *   是"10×10 网格在集成显卡上也得 ≥30fps"这条性能预算的实现处。
 * @module components/three/primitives/sceneObjects
 */

import * as THREE from 'three';
import { FOG_TILE_Y, TILE_SIZE, WALL_HEIGHT, WALL_THICKNESS } from '../composables/useExplorationScene';
import { WALL_AO_BAND, WALL_AO_DEPTH, WALL_AO_LIFT, WALL_AO_SEGMENTS, WALL_TONE_FINE_JITTER, WALL_TONE_JITTER, WALL_TONE_LEVELS, wallAoCurve } from '../registry/stylePresets';

/** 已揭示地面瓦（薄盒，顶面可见、侧面给一点厚度感） */
export function createTileGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(TILE_SIZE * 0.94, 0.14, TILE_SIZE * 0.94);
}

/** 未揭示迷雾瓦（更扁、颜色统一，压暗以表达"未知"） */
export function createFogTileGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(TILE_SIZE * 0.98, 0.1, TILE_SIZE * 0.98);
}

/**
 * 给墙段几何写"墙根环境遮蔽"顶点色（第十二批引入，第十五批才真正生效）
 *
 * 真机实测（五盏灯全开、逐场单独可见）：相机正对的长侧面**面内**亮度梯度 `grad` 只有
 * −0.013 ~ +0.012（归一化到窗口均值），即一整面墙从上到下是**同一个常量色**。逐灯消融
 * 证明这跟光照无关 —— 关掉五盏中的任意一盏，`grad` 纹丝不动。原因是几何层面的必然：
 * 墙段是平面盒体，同朝向所有顶点法线相同，纯方向光下必然渲成同一个值。
 *
 * 所以层次只能自己画进去。形状是**只在底部 `WALL_AO_BAND` 高度内**把顶点色从
 * `1 − WALL_AO_DEPTH` 沿 `wallAoCurve` 抬到 1，其余高度只随高度最多提亮 `WALL_AO_LIFT`：
 * - 只压底部，是为了避开第一版 smoothstep 全高压暗 —— 那一版 grad / colRel 全部达标，
 *   画面却被乘成**暗红褐**、满图均值掉 25%（数值每项都能变好而画面更糟，被 @5 截图抓住）。
 * - 顶部对称提亮，是为了让均值近似守恒，不是拿整体变暗换"层次"。
 *
 * ⚠ 这个形状**依赖几何沿高度有分段**：`t` 只能取在真实存在的顶点上，`BoxGeometry` 默认
 * `heightSegments = 1` 时全 24 个顶点里只有 t=0、t=1 两排，`t < WALL_AO_BAND` 只在墙根那一排
 * 命中，下面这段 `if` 等于没写 —— 渲出来是一根整面高的线性斜坡，`BAND` 是死常量（第十二~十四批
 * 就是这个状态，注释里的"只压底部"当时并不成立）。分段由 `WALL_AO_SEGMENTS` 提供，
 * 守卫直接量**建出来的几何**里真实存在的 t 取值，不再只读常量。
 */
function paintWallRootAO<T extends THREE.BufferGeometry>(geometry: T): T {
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const half = WALL_HEIGHT / 2;
  for (let i = 0; i < position.count; i++) {
    // 局部 y ∈ [−half, +half] → t ∈ [0, 1]，t = 0 是墙根
    const t = Math.min(1, Math.max(0, (position.getY(i) + half) / WALL_HEIGHT));
    let v = 1 + WALL_AO_LIFT * t;
    // 压暗区内的形状走 `wallAoCurve`（第十六批起是 s²，不是匀速直线）：让最暗的部分留在贴地处，
    // 而不是从墙根就匀速往回亮 —— 后者渲出来是"下半截 uniformly 发灰"，不是接触阴影。
    if (t < WALL_AO_BAND) v *= (1 - WALL_AO_DEPTH) + WALL_AO_DEPTH * wallAoCurve(t / WALL_AO_BAND);
    colors[i * 3] = v;
    colors[i * 3 + 1] = v;
    colors[i * 3 + 2] = v;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** 墙段（沿 X 方向延展的薄盒，实例矩阵负责摆放位置） */
export function createWallGeometry(): THREE.BufferGeometry {
  return paintWallRootAO(new THREE.BoxGeometry(TILE_SIZE, WALL_HEIGHT, WALL_THICKNESS, 1, WALL_AO_SEGMENTS, 1));
}

/** 沿 Z 方向的墙段（左边墙用） */
export function createWallSideGeometry(): THREE.BufferGeometry {
  return paintWallRootAO(new THREE.BoxGeometry(WALL_THICKNESS, WALL_HEIGHT, TILE_SIZE, 1, WALL_AO_SEGMENTS, 1));
}

/**
 * 墙体逐实例明暗抖动的确定性哈希（与 `decorCellHit` 同一条 `Math.imul` 网格哈希）
 *
 * 必须确定性：`createSceneStatics` 会随网格状态变化重建缓冲，用 `Math.random()` 等于同一张地图
 * 每次重建都换一批墙色、画面每帧闪（`propItems` / `planStageProps` 是同一坑的先例）。
 * 输入用**半格整数格**（世界坐标 × 2 再取整）：墙段中心落在格子边界上，即 `±0.5`，
 * 直接 `Math.round(-0.5)` 在 JS 里塌成 `-0`，会把对称两侧的墙段并成同一个值。
 */
function wallToneHash(kx: number, kz: number): number {
  let h = (Math.imul(kx | 0, 374761393) + Math.imul(kz | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 档内细抖的第二个哈希：**必须与定档哈希换输入**（偏移常数 7919 / 104729），且必须**真的被调用**。
 *
 * 第十四批：量化成有限档之后，"同档的相邻两段"会得到**逐字节相同**的因子（去掉这一项，合成带上
 * 同档相邻对里 0.37 完全相同），连起来就是一条没有块界的带。档内再叠一个独立哈希的 ±0.02 抖。
 *
 * 为什么单开一个偏移输入而不是复用 `wallToneHash`：细抖不能是**档号的函数** —— 那种写法同档邻居照样
 * 逐字节相同，等于没有这一维。如实记：只是"复用同一个哈希"（不偏移）在数值上与真实现**分不出来**
 * （合成带中位数 0.1523 vs 0.1409，各占比与最长连段全一样），所以偏移这条是形态约束；能真正卡住
 * 退化的是行为守卫里"同档相邻逐字节相同 ≤2%"那条线。
 */
function wallToneFineHash(kx: number, kz: number): number {
  return wallToneHash(kx + 7919, kz - 104729);
}

/**
 * 给一个墙体实例场写逐实例反照率因子（第十三批引入，第十四批改为"量化定档 + 档内细抖"）
 *
 * 真机实测：十段一排的下边界墙，最亮段与最暗段只差 0.4%，四场归一化起伏只有 0.0013~0.0171
 * ⇒ 相邻段之间没有任何差别。顶点色 AO 只管**面内**（上亮下暗），光照只管**朝向之间**，
 * 段间这一层此前没有任何东西在管。
 *
 * 第十四批补的是**局部**这一层：上一批的连续哈希把全局起伏做出来了，但几何相邻的两段会撞上几乎
 * 相同的值 —— 实测 44%~67% 的相邻对相对差 < 4%、最差一对 0.0003（左右两段同色）。`instRel` 这类
 * 全局指标看不见它（一条墙上两段同色照样报 0.04），所以这里改成**量化定档**（不同档必然差
 * `2·JITTER/(LEVELS−1)`）＋**档内细抖**（打断同档相邻的完全同值）。
 *
 * **只写抖动因子本身**（围绕 1 的灰度），不许预乘 `material.color`：three 的
 * `color_fragment` 是 `diffuseColor *= vColor`，而 `instanceColor` 进 `vColor` 之后渲染时还会
 * 再乘一次材质色。上一批的页内探针预乘了一遍，实际得到 `color²` 的平方压暗（满图均值 110 → 70），
 * 据此判"逐实例抖动路线失败"是不成立的 —— 本批用正确的因子重测，该路线成立并被采用。
 *
 * 与 `paintWallRootAO` 是乘法叠加，互不干扰：一个管竖直方向，一个管段与段之间。
 */
function paintWallTone<T extends THREE.InstancedMesh>(mesh: T): T {
  if (mesh.count <= 0) return mesh;
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    const kx = Math.round(matrix.elements[12] * 2);
    const kz = Math.round(matrix.elements[14] * 2);
    const slot = Math.min(WALL_TONE_LEVELS - 1, Math.floor(wallToneHash(kx, kz) * WALL_TONE_LEVELS));
    const level = 1 - WALL_TONE_JITTER + (2 * WALL_TONE_JITTER * slot) / (WALL_TONE_LEVELS - 1);
    color.setScalar(level + (wallToneFineHash(kx, kz) - 0.5) * 2 * WALL_TONE_FINE_JITTER);
    mesh.setColorAt(i, color);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

/** 场景静态对象（创建即缓存，不随帧重建） */
export interface SceneStaticObjects {
  /** 已揭示地面实例场 */
  ground: THREE.InstancedMesh;
  /** 未揭示迷雾实例场 */
  fogTiles: THREE.InstancedMesh;
  /** 上边墙实例场 */
  wallTop: THREE.InstancedMesh;
  /** 左边墙实例场 */
  wallLeft: THREE.InstancedMesh;
  /** 地图右外边界墙实例场（复用沿 Z 的墙几何） */
  wallRight: THREE.InstancedMesh;
  /** 地图下外边界墙实例场（复用沿 X 的墙几何） */
  wallBottom: THREE.InstancedMesh;
  /** 需要释放的几何体 */
  geometries: THREE.BufferGeometry[];
  /** 需要释放的材质 */
  materials: THREE.Material[];
}

/** 构造一个实例场（count 为 0 时 three 仍要求合法实例数，这里直接隐藏而不是提交空缓冲） */
function makeField(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  matrices: Float32Array,
  count: number,
): THREE.InstancedMesh {
  const capacity = Math.max(1, count);
  const buffer = new Float32Array(capacity * 16);
  buffer.set(matrices.subarray(0, Math.min(matrices.length, capacity * 16)));
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix = new THREE.InstancedBufferAttribute(buffer, 16);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.count = count;
  mesh.visible = count > 0;
  mesh.frustumCulled = false;
  mesh.name = 'instanced-field';
  return mesh;
}

/**
 * 组装整张地图的实例场
 *
 * 六类实例（地面 / 迷雾 / 上墙 / 左墙 / 右边界墙 / 下边界墙）各一个 draw call；
 * 每次网格状态变化时重建缓冲，但几何与材质复用同一份（由调用方持有并负责 dispose）：
 * 右边界墙复用左墙那份沿 Z 的几何，下边界墙复用上墙那份沿 X 的几何，故几何清单仍是四份。
 */
export function createSceneStatics(input: {
  groundMatrices: Float32Array;
  groundCount: number;
  fogMatrices: Float32Array;
  fogCount: number;
  wallTopMatrices: Float32Array;
  wallTopCount: number;
  wallLeftMatrices: Float32Array;
  wallLeftCount: number;
  wallRightMatrices: Float32Array;
  wallRightCount: number;
  wallBottomMatrices: Float32Array;
  wallBottomCount: number;
  surfaceColor: string;
  fogTileColor: string;
  wallColor: string;
  /** 地面 / 墙体 / 迷雾瓦的反照率增益（≥ 1，见 `SceneEnvironment.tileAlbedoGain` 的来由） */
  tileAlbedoGain: number;
  shadows: boolean;
}): SceneStaticObjects {
  const groundGeometry = createTileGeometry();
  const fogGeometry = createFogTileGeometry();
  const wallTopGeometry = createWallGeometry();
  const wallLeftGeometry = createWallSideGeometry();

  // 增益在**线性色空间**上乘（THREE.Color 构造时已按 ColorManagement 把 sRGB 转成工作色空间），
  // 与"把灯光调亮"不同，它只作用于地面 / 墙体 / 迷雾瓦，道具的亮度与过曝分毫不动。
  const gain = Math.max(1, input.tileAlbedoGain);
  const groundMaterial = new THREE.MeshStandardMaterial({ color: new THREE.Color(input.surfaceColor).multiplyScalar(gain), roughness: 0.9, metalness: 0.02 });
  const fogMaterial = new THREE.MeshStandardMaterial({ color: new THREE.Color(input.fogTileColor).multiplyScalar(gain), roughness: 1, metalness: 0 });
  // vertexColors 打开的是两份墙几何出厂自带的"墙根 AO"顶点色（见 paintWallRootAO）；
  // 段与段之间的差别走下面的 instanceColor（见 paintWallTone）—— three 把材质色、顶点色、
  // 逐实例色三者相乘，所以两条层次是乘法叠加，各自只管一个方向。
  // 地面 / 迷雾用的是各自材质，没有 color 属性、也不上逐实例色，不受影响。
  const wallMaterial = new THREE.MeshStandardMaterial({ color: new THREE.Color(input.wallColor).multiplyScalar(gain), roughness: 0.85, metalness: 0.05, vertexColors: true });

  const ground = makeField(groundGeometry, groundMaterial, input.groundMatrices, input.groundCount);
  ground.name = 'tile-field';
  const fogTiles = makeField(fogGeometry, fogMaterial, input.fogMatrices, input.fogCount);
  fogTiles.position.y = FOG_TILE_Y;
  fogTiles.name = 'fog-field';

  const wallTop = paintWallTone(makeField(wallTopGeometry, wallMaterial, input.wallTopMatrices, input.wallTopCount));
  wallTop.name = 'wall-top-field';
  const wallLeft = paintWallTone(makeField(wallLeftGeometry, wallMaterial, input.wallLeftMatrices, input.wallLeftCount));
  wallLeft.name = 'wall-left-field';
  // 地图外边界墙：形状与已有墙段一致，直接复用同一份几何与材质，只多两个 draw call
  const wallRight = paintWallTone(makeField(wallLeftGeometry, wallMaterial, input.wallRightMatrices, input.wallRightCount));
  wallRight.name = 'wall-right-field';
  const wallBottom = paintWallTone(makeField(wallTopGeometry, wallMaterial, input.wallBottomMatrices, input.wallBottomCount));
  wallBottom.name = 'wall-bottom-field';

  if (input.shadows) {
    for (const mesh of [ground, fogTiles, wallTop, wallLeft, wallRight, wallBottom]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  }

  return {
    ground,
    fogTiles,
    wallTop,
    wallLeft,
    wallRight,
    wallBottom,
    geometries: [groundGeometry, fogGeometry, wallTopGeometry, wallLeftGeometry],
    materials: [groundMaterial, fogMaterial, wallMaterial],
  };
}

/** 释放场景静态对象（组件卸载时调用，避免多次进出 3D 场景累积 GPU 资源） */
export function disposeSceneStatics(objects: SceneStaticObjects | null): void {
  if (!objects) return;
  for (const mesh of [
    objects.ground,
    objects.fogTiles,
    objects.wallTop,
    objects.wallLeft,
    objects.wallRight,
    objects.wallBottom,
  ]) {
    mesh.removeFromParent();
    mesh.dispose();
  }
  for (const geometry of objects.geometries) geometry.dispose();
  for (const material of objects.materials) material.dispose();
}

/** 射线拾取实例场（返回 instanceId，未命中返回 null） */
export function pickInstanceId(
  raycaster: THREE.Raycaster,
  field: THREE.InstancedMesh | null,
): number | null {
  if (!field || !field.visible) return null;
  const hits = raycaster.intersectObject(field, false);
  const first = hits[0];
  return first && typeof first.instanceId === 'number' ? first.instanceId : null;
}
