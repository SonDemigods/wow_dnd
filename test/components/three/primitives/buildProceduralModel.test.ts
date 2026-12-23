/**
 * @fileoverview 程序化低模构建器测试（3D 化改造 D0）
 * @description 覆盖「配方数据 → three 场景图」的纯 CPU 侧逻辑（不触碰 WebGL 上下文）：
 *   1. 部件树按配方展开，层级与子部件数量正确；
 *   2. 挂点节点按 `socket:` 前缀命名且不可见；
 *   3. 几何体 / 材质按签名复用（同配方第二次构建不再新增缓存）；
 *   4. 非法参数被夹取到合法区间而不是产出 NaN 几何；
 *   5. 调色板槽位解析与自发光 / 透明度的材质派生。
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  SOCKET_PREFIX,
  buildGeometry,
  buildMaterial,
  buildProceduralModel,
  clearProceduralCaches,
  detachProceduralModel,
  findSocket,
  proceduralCacheStats,
  resolvePartColor,
} from '@/components/three/primitives/buildProceduralModel';
import { resolveModel } from '@/components/three/registry/ModelRegistry';
import type { ModelPalette, ModelPart, ModelRecipe } from '@/components/three/registry/model-types';

const PALETTE: ModelPalette = { body: '#112233', secondary: '#445566', accent: '#778899', emissive: '#ff0000' };

function recipe(parts: ModelPart[], sockets?: ModelRecipe['sockets']): ModelRecipe {
  return { archetype: 'biped', palette: PALETTE, parts, height: 1.7, sockets };
}

afterEach(() => {
  clearProceduralCaches();
});

describe('resolvePartColor 调色板槽位解析', () => {
  it('槽位名映射到调色板色值', () => {
    expect(resolvePartColor('body', PALETTE)).toBe('#112233');
    expect(resolvePartColor('secondary', PALETTE)).toBe('#445566');
    expect(resolvePartColor('accent', PALETTE)).toBe('#778899');
    expect(resolvePartColor('emissive', PALETTE)).toBe('#ff0000');
  });

  it('无 emissive 的调色板下 emissive 槽位退回 accent', () => {
    const plain: ModelPalette = { body: '#111111', secondary: '#222222', accent: '#333333' };
    expect(resolvePartColor('emissive', plain)).toBe('#333333');
  });

  it('字面色值原样透传，缺省继承父色或 body', () => {
    expect(resolvePartColor('#abcdef', PALETTE)).toBe('#abcdef');
    expect(resolvePartColor(undefined, PALETTE, '#999999')).toBe('#999999');
    expect(resolvePartColor(undefined, PALETTE)).toBe('#112233');
  });
});

describe('buildGeometry 参数夹取', () => {
  it('段数为 0 / 负数 / NaN 时被夹到合法区间而不是产出空几何', () => {
    for (const bad of [0, -3, NaN, Infinity]) {
      const geometry = buildGeometry('sphere', [0.5, bad, bad]);
      const pos = geometry.getAttribute('position');
      expect(pos).toBeDefined();
      expect(pos.count).toBeGreaterThan(0);
      expect(Number.isFinite(pos.getX(0))).toBe(true);
    }
  });

  it('半径等尺寸为负时回落到缺省值', () => {
    const geometry = buildGeometry('box', [-1, -2, 0]);
    expect(geometry.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('全部形状都能构造出带顶点的几何', () => {
    for (const shape of ['box', 'sphere', 'capsule', 'cylinder', 'cone', 'icosahedron', 'torus', 'plane'] as const) {
      const geometry = buildGeometry(shape);
      expect(geometry.getAttribute('position').count, `${shape} 无顶点`).toBeGreaterThan(0);
    }
  });
});

describe('buildMaterial 材质派生', () => {
  it('透明度小于 1 时启用 transparent', () => {
    expect(buildMaterial({ color: '#ffffff', opacity: 0.4 }).transparent).toBe(true);
    expect(buildMaterial({ color: '#ffffff' }).transparent).toBe(false);
  });

  it('plane 使用双面，其余单面', () => {
    expect(buildMaterial({ color: '#ffffff', doubleSided: true }).side).toBe(THREE.DoubleSide);
    expect(buildMaterial({ color: '#ffffff' }).side).toBe(THREE.FrontSide);
  });

  it('自发光强度为 0 时不写自发光色', () => {
    expect(buildMaterial({ color: '#ffffff', emissive: '#ff0000', emissiveIntensity: 0 }).emissive.getHex()).toBe(0);
    expect(buildMaterial({ color: '#ffffff', emissive: '#ff0000', emissiveIntensity: 1 }).emissive.getHex()).not.toBe(0);
  });
});

describe('buildProceduralModel 场景图构建', () => {
  it('按配方展开部件并保留子部件层级', () => {
    const group = buildProceduralModel(
      recipe([
        { shape: 'box', args: [1, 1, 1], color: 'body', children: [{ shape: 'sphere', args: [0.1, 8, 8], color: 'accent' }] },
        { shape: 'sphere', args: [0.2, 8, 8], color: 'secondary' },
      ]),
    );
    expect(group).toBeInstanceOf(THREE.Group);
    expect(group.children).toHaveLength(2);
    expect(group.children[0].children).toHaveLength(1);
    expect(group.children[1].children).toHaveLength(0);
  });

  it('位置 / 旋转 / 缩放置入节点变换', () => {
    const group = buildProceduralModel(
      recipe([{ shape: 'box', position: [1, 2, 3], rotation: [0.1, 0.2, 0.3], scale: [1, 2, 3], color: 'body' }]),
    );
    const mesh = group.children[0] as THREE.Mesh;
    expect(mesh.position.toArray()).toEqual([1, 2, 3]);
    expect(mesh.rotation.x).toBeCloseTo(0.1);
    expect(mesh.scale.toArray()).toEqual([1, 2, 3]);
  });

  it('挂点部件不可见但可按名检索，原型挂点同样可检索', () => {
    const group = buildProceduralModel(
      recipe([{ shape: 'box', color: 'body', socket: 'chest' }], { weapon: [0.3, 0.5, 0.1] }),
    );
    const chest = findSocket(group, 'chest');
    const weapon = findSocket(group, 'weapon');
    expect(chest).not.toBeNull();
    expect(chest?.visible).toBe(false);
    expect(chest?.name).toBe(`${SOCKET_PREFIX}chest`);
    expect(weapon?.position.toArray()).toEqual([0.3, 0.5, 0.1]);
    expect(findSocket(group, 'not_exist')).toBeNull();
  });

  it('castShadow 选项只作用在可见网格上', () => {
    const group = buildProceduralModel(
      recipe([
        { shape: 'box', color: 'body' },
        { shape: 'box', color: 'body', socket: 'helm' },
      ]),
      { castShadow: true, receiveShadow: true },
    );
    const visible = group.children.filter(o => o.visible) as THREE.Mesh[];
    const hidden = group.children.filter(o => !o.visible);
    expect(visible.every(m => m.castShadow && m.receiveShadow)).toBe(true);
    expect(hidden.every(m => !m.castShadow && !m.receiveShadow)).toBe(true);
  });

  it('同配方重复构建命中缓存（不新增几何与材质）', () => {
    const entry = resolveModel('monster', 'mob_gray_wolf').entry;
    buildProceduralModel(entry.recipe);
    const first = proceduralCacheStats();
    buildProceduralModel(entry.recipe);
    expect(proceduralCacheStats()).toEqual(first);
    expect(first.geometries).toBeGreaterThan(0);
    expect(first.materials).toBeGreaterThan(0);
  });

  it('paletteOverride 换色走另一套材质缓存键', () => {
    const entry = resolveModel('monster', 'mob_boar').entry;
    buildProceduralModel(entry.recipe);
    const before = proceduralCacheStats().materials;
    buildProceduralModel(entry.recipe, { paletteOverride: { body: '#010203' } });
    expect(proceduralCacheStats().materials).toBeGreaterThan(before);
  });

  it('clearProceduralCaches 归零缓存计数', () => {
    buildProceduralModel(recipe([{ shape: 'box', color: 'body' }]));
    expect(proceduralCacheStats().geometries).toBeGreaterThan(0);
    clearProceduralCaches();
    expect(proceduralCacheStats()).toEqual({ geometries: 0, materials: 0 });
  });

  it('detachProceduralModel 只摘父节点，不销毁共享资源', () => {
    const parent = new THREE.Group();
    const group = buildProceduralModel(recipe([{ shape: 'box', color: 'body' }]));
    parent.add(group);
    const statsBefore = proceduralCacheStats();
    expect(() => detachProceduralModel(group)).not.toThrow();
    expect(parent.children).toHaveLength(0);
    expect(proceduralCacheStats()).toEqual(statsBefore);
  });
});
