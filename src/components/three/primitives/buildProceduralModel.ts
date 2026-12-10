/**
 * @fileoverview 程序化低模构建器（配方数据 → three 场景图）
 * @description 3D 化改造 D0：把 `ModelRegistry` 的纯数据配方实例化为 `THREE.Group`。
 *
 *   性能与内存口径：
 *   - 几何体按「形状 + 参数」全局缓存复用（同屏 100 个宝箱共用一份 BoxGeometry）；
 *   - 材质按「颜色 + 金属度 + 粗糙度 + 自发光 + 透明度」缓存复用；
 *   - 因此 `dispose` 只负责摘除节点，**不得**释放缓存资源，缓存统一由
 *     `clearProceduralCaches()` 在场景整体卸载时回收。
 *
 *   本文件不触碰 WebGL 上下文，只构造 CPU 侧对象图，可在 jsdom 下直接单测。
 * @module components/three/primitives
 */

import * as THREE from 'three';
import { PART_DEFAULT_ARGS } from '../registry/parts';
import type { ModelPalette, ModelPart, ModelRecipe, PartShape } from '../registry/model-types';

/** 基元段数下限（防御非法参数导致 NaN / 空几何） */
const MIN_SEGMENTS = 3;
/** 基元段数上限（低模风格不需要更高，兼作参数误填的保险丝） */
const MAX_SEGMENTS = 48;

/** 几何缓存键 → 几何体 */
const geometryCache = new Map<string, THREE.BufferGeometry>();
/** 材质签名 → 材质 */
const materialCache = new Map<string, THREE.MeshStandardMaterial>();

/** 把任意数值收敛为合法段数 */
function seg(value: number | undefined, fallback: number): number {
  const raw = Number.isFinite(value) ? Math.floor((value as number)) : fallback;
  return Math.min(MAX_SEGMENTS, Math.max(MIN_SEGMENTS, raw));
}

/** 取参数（越界回落缺省值） */
function argAt(args: number[] | undefined, index: number, shape: PartShape): number {
  const defaults = PART_DEFAULT_ARGS[shape] ?? [0.2];
  const value = args?.[index] ?? defaults[index] ?? defaults[0] ?? 0.2;
  return Number.isFinite(value) && value > 0 ? value : (defaults[0] ?? 0.2);
}

/** 几何体工厂（按形状 + 量化后的参数缓存） */
export function buildGeometry(shape: PartShape, args?: number[]): THREE.BufferGeometry {
  const key = `${shape}:${(args ?? []).map(v => Math.round(v * 1000) / 1000).join(',')}`;
  const cached = geometryCache.get(key);
  if (cached) return cached;

  let geometry: THREE.BufferGeometry;
  switch (shape) {
    case 'box':
      geometry = new THREE.BoxGeometry(argAt(args, 0, shape), argAt(args, 1, shape), argAt(args, 2, shape));
      break;
    case 'sphere':
      geometry = new THREE.SphereGeometry(argAt(args, 0, shape), seg(args?.[1], 16), seg(args?.[2], 12));
      break;
    case 'capsule':
      geometry = new THREE.CapsuleGeometry(argAt(args, 0, shape), argAt(args, 1, shape), seg(args?.[2], 4), seg(args?.[3], 12));
      break;
    case 'cylinder':
      geometry = new THREE.CylinderGeometry(argAt(args, 0, shape), argAt(args, 1, shape), argAt(args, 2, shape), seg(args?.[3], 12));
      break;
    case 'cone':
      geometry = new THREE.ConeGeometry(argAt(args, 0, shape), argAt(args, 1, shape), seg(args?.[2], 12));
      break;
    case 'icosahedron':
      geometry = new THREE.IcosahedronGeometry(argAt(args, 0, shape), Math.max(0, Math.floor(args?.[1] ?? 0)));
      break;
    case 'torus':
      geometry = new THREE.TorusGeometry(argAt(args, 0, shape), argAt(args, 1, shape), seg(args?.[2], 8), seg(args?.[3], 20));
      break;
    case 'plane':
    default:
      geometry = new THREE.PlaneGeometry(argAt(args, 0, 'plane'), argAt(args, 1, 'plane'));
      break;
  }
  geometryCache.set(key, geometry);
  return geometry;
}

/** 解析部件颜色（调色板槽位名 → 色值；字面色值原样透传） */
export function resolvePartColor(color: ModelPart['color'], palette: ModelPalette, inherited?: string): string {
  if (!color) return inherited ?? palette.body;
  if (color === 'body') return palette.body;
  if (color === 'secondary') return palette.secondary;
  if (color === 'accent') return palette.accent;
  if (color === 'emissive') return palette.emissive ?? palette.accent;
  return color;
}

/** 材质签名（决定复用粒度：同签名的部件共享一个 MeshStandardMaterial） */
function materialKey(input: {
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  opacity: number;
  doubleSided: boolean;
}): string {
  return [
    input.color,
    input.metalness.toFixed(2),
    input.roughness.toFixed(2),
    input.emissive,
    input.emissiveIntensity.toFixed(2),
    input.opacity.toFixed(2),
    input.doubleSided ? 'd' : 'f',
  ].join('|');
}

/**
 * 发光件的粗度下限（第九批真机取证定的，不许调回 0.75）
 *
 * 自发光件**不该吃镜面高光**：它的观感由 `emissive` 主导（真机实测把灯火 `emissiveIntensity`
 * 归零后整件合成亮度只剩 30.5 / 255，漫反射项本就 negligible），叠加上去的镜面项不产生任何
 * "质感"，只会把发光色**洗白** —— 探索档挂着五盏强灯，其中冷色补光 `#4a7fe0 @ 3.2` 在
 * roughness 0.75 的宽 GGX 瓣上给神龛灯火糊出一枚肉眼可辨的**发白三角面**：
 * 该面蓝通道 107，同件其余面 72；整件 7.91% 的高亮像素蓝通道 ≥ 95。
 *
 * 两条互相独立的消融打的是同一个物理项，也都归零（真机 tight crop，每项测完还原）：
 *   - 关掉那盏冷补光 → 7.91% → **0.01%**，蓝通道 77 → 72；
 *   - 把这一件的粗度 0.75 → **0.85** → 7.91% → **0.01%**，平均亮度 191.7 → 191.1（没压暗）。
 * 而 `envMapIntensity` 1→0、五盏灯里其余四盏、`metalness` 0.08→0 逐项消融**一字不动** ——
 * 探索场景 `scene.environment` 实测为 null，全站没有任何环境贴图，洗白的来源只有直接高光。
 *
 * 0.85 起就已归零、1.0 相比 0.9 无额外收益，取下限 0.9 给视角变化留一档余量。
 * 同一条规则也覆盖了第七批给熔岩口发光件写的 0.30~0.50 低粗度（"岩浆湿亮感"的尝试）：
 * 真机上它糊出 2.94% 的粉白、蓝通道高达 156，提到 0.9 后 0.01% / 蓝 83，且平均亮度只降 0.4。
 */
export const EMISSIVE_MIN_ROUGHNESS = 0.9;

/** 材质工厂（缓存复用；低模统一 MeshStandardMaterial，不引入着色器债务） */
export function buildMaterial(input: {
  color: string;
  metalness?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  doubleSided?: boolean;
}): THREE.MeshStandardMaterial {
  const hasGlow = (input.emissiveIntensity ?? 0) > 0;
  const emissive = hasGlow ? input.emissive ?? '#000000' : '#000000';
  // 「真的在发光」= 写了强度 **且** 调色板给了 emissive 槽。
  // 缺槽时 emissive 落到 #000000（配了等于没配），那种件钳粗度只是白拿一块哑光，故不钳。
  const glowing = hasGlow && emissive !== '#000000';
  const roughness = input.roughness ?? 0.75;
  const normalized = {
    color: input.color,
    metalness: input.metalness ?? 0.08,
    roughness: glowing ? Math.max(roughness, EMISSIVE_MIN_ROUGHNESS) : roughness,
    emissive,
    emissiveIntensity: input.emissiveIntensity ?? 1,
    opacity: input.opacity ?? 1,
    doubleSided: input.doubleSided ?? false,
  };
  const key = materialKey(normalized);
  const cached = materialCache.get(key);
  if (cached) return cached;

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(normalized.color),
    metalness: normalized.metalness,
    roughness: normalized.roughness,
    emissive: new THREE.Color(normalized.emissive),
    emissiveIntensity: normalized.emissiveIntensity,
    transparent: normalized.opacity < 1,
    opacity: normalized.opacity,
    side: normalized.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
  materialCache.set(key, material);
  return material;
}

/** 挂点节点名前缀（供装备挂件 / 血条按名索引） */
export const SOCKET_PREFIX = 'socket:';

/** 单个部件 → Object3D（递归展开子部件） */
function buildPart(part: ModelPart, palette: ModelPalette, inheritedColor?: string): THREE.Object3D {
  const color = resolvePartColor(part.color, palette, inheritedColor);
  const mesh = new THREE.Mesh(
    buildGeometry(part.shape, part.args),
    buildMaterial({
      color,
      metalness: part.metalness,
      roughness: part.roughness,
      emissive: palette.emissive,
      emissiveIntensity: part.emissiveIntensity,
      opacity: part.opacity,
      doubleSided: part.shape === 'plane',
    }),
  );
  mesh.name = part.socket ? `${SOCKET_PREFIX}${part.socket}` : part.shape;
  if (part.position) mesh.position.set(part.position[0], part.position[1], part.position[2]);
  if (part.rotation) mesh.rotation.set(part.rotation[0], part.rotation[1], part.rotation[2]);
  if (part.scale) mesh.scale.set(part.scale[0], part.scale[1], part.scale[2]);
  // 挂点几何体不参与渲染，只保留变换（装备挂件与血条按名挂载）
  if (part.socket) {
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
  }
  if (part.children?.length) {
    for (const child of part.children) mesh.add(buildPart(child, palette, color));
  }
  return mesh;
}

/** 构建选项 */
export interface BuildOptions {
  /** 是否投影（画质档控制，低档关闭以省一次阴影渲染 pass） */
  castShadow?: boolean;
  /** 是否接收投影 */
  receiveShadow?: boolean;
  /** 覆盖调色板（例：图鉴里统一换色） */
  paletteOverride?: Partial<ModelPalette>;
}

/**
 * 配方 → 场景图
 *
 * 返回的 Group 原点在脚底中心，可直接 `position.set(worldX, 0, worldZ)` 落地。
 */
export function buildProceduralModel(recipe: ModelRecipe, options: BuildOptions = {}): THREE.Group {
  const palette: ModelPalette = { ...recipe.palette, ...(options.paletteOverride ?? {}) };
  const group = new THREE.Group();
  group.name = `model:${recipe.archetype}`;
  group.userData.modelHeight = recipe.height;

  for (const part of recipe.parts) group.add(buildPart(part, palette));

  // 原型级挂点（骨骼之外的固定对齐点，例如 weapon / helm / chest）
  if (recipe.sockets) {
    for (const [socket, position] of Object.entries(recipe.sockets)) {
      const node = new THREE.Object3D();
      node.name = `${SOCKET_PREFIX}${socket}`;
      node.position.set(position[0], position[1], position[2]);
      group.add(node);
    }
  }

  if (options.castShadow || options.receiveShadow) {
    group.traverse(obj => {
      if (obj instanceof THREE.Mesh && obj.visible) {
        obj.castShadow = options.castShadow ?? false;
        obj.receiveShadow = options.receiveShadow ?? false;
      }
    });
  }
  return group;
}

/** 按挂点名取节点（找不到返回 null，调用方据此决定是否跳过挂件） */
export function findSocket(group: THREE.Object3D, socket: string): THREE.Object3D | null {
  return group.getObjectByName(`${SOCKET_PREFIX}${socket}`) ?? null;
}

/**
 * 从父节点摘除模型
 *
 * 只断开父子关系，不 dispose 几何体 / 材质 —— 二者由缓存持有，
 * 提前释放会让后续同配方的模型拿到已释放资源。
 */
export function detachProceduralModel(group: THREE.Object3D): void {
  group.removeFromParent();
}

/** 清空缓存并真正释放 GPU 侧资源（3D 场景整体卸载 / 单测收尾时调用） */
export function clearProceduralCaches(): void {
  for (const geometry of geometryCache.values()) geometry.dispose();
  for (const material of materialCache.values()) material.dispose();
  geometryCache.clear();
  materialCache.clear();
}

/** 当前缓存占用（性能巡检 / 单测断言用） */
export function proceduralCacheStats(): { geometries: number; materials: number } {
  return { geometries: geometryCache.size, materials: materialCache.size };
}
