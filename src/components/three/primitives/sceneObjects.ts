/**
 * @fileoverview 场景级 three 对象工厂（实例化瓦片场 / 墙段 / 地面）
 * @description 3D 化改造 D1：探索网格用 InstancedMesh 一次 draw call 画完，
 *   是"10×10 网格在集成显卡上也得 ≥30fps"这条性能预算的实现处。
 * @module components/three/primitives/sceneObjects
 */

import * as THREE from 'three';
import { FOG_TILE_Y, TILE_SIZE, WALL_HEIGHT, WALL_THICKNESS } from '../composables/useExplorationScene';

/** 已揭示地面瓦（薄盒，顶面可见、侧面给一点厚度感） */
export function createTileGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(TILE_SIZE * 0.94, 0.14, TILE_SIZE * 0.94);
}

/** 未揭示迷雾瓦（更扁、颜色统一，压暗以表达"未知"） */
export function createFogTileGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(TILE_SIZE * 0.98, 0.1, TILE_SIZE * 0.98);
}

/** 墙段（沿 X 方向延展的薄盒，实例矩阵负责摆放位置） */
export function createWallGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(TILE_SIZE, WALL_HEIGHT, WALL_THICKNESS);
}

/** 沿 Z 方向的墙段（左边墙用） */
export function createWallSideGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(WALL_THICKNESS, WALL_HEIGHT, TILE_SIZE);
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
  const wallMaterial = new THREE.MeshStandardMaterial({ color: new THREE.Color(input.wallColor).multiplyScalar(gain), roughness: 0.85, metalness: 0.05 });

  const ground = makeField(groundGeometry, groundMaterial, input.groundMatrices, input.groundCount);
  ground.name = 'tile-field';
  const fogTiles = makeField(fogGeometry, fogMaterial, input.fogMatrices, input.fogCount);
  fogTiles.position.y = FOG_TILE_Y;
  fogTiles.name = 'fog-field';

  const wallTop = makeField(wallTopGeometry, wallMaterial, input.wallTopMatrices, input.wallTopCount);
  wallTop.name = 'wall-top-field';
  const wallLeft = makeField(wallLeftGeometry, wallMaterial, input.wallLeftMatrices, input.wallLeftCount);
  wallLeft.name = 'wall-left-field';
  // 地图外边界墙：形状与已有墙段一致，直接复用同一份几何与材质，只多两个 draw call
  const wallRight = makeField(wallLeftGeometry, wallMaterial, input.wallRightMatrices, input.wallRightCount);
  wallRight.name = 'wall-right-field';
  const wallBottom = makeField(wallTopGeometry, wallMaterial, input.wallBottomMatrices, input.wallBottomCount);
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
