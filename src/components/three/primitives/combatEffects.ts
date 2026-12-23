/**
 * @fileoverview 战斗舞台特效的 three 对象工厂
 * @description 3D 化改造 D2 补漏：把 `stageEffects` 算出的纯数据变成 Canvas 里看得见的东西
 *   —— 加色混合的薄壳几何（球 / 环 / 弧 / 柱），每个特效实例自带材质（opacity 要逐帧改），
 *   几何体按种类共享（同屏十几个特效只有一份顶点数据）。
 *
 *   口径：特效**不参与任何数值与判定**，只读 `StageEffect` 的坐标与时长；到期由装配层
 *   调 `dispose()` 归还，避免进出战斗累积 GPU 资源（与 `sceneObjects` 同一套释放纪律）。
 * @module components/three/primitives/combatEffects
 */

import * as THREE from 'three';
import { effectProgress, effectTransform, type StageEffect, type StageEffectKind, type StageEffectTone } from '../composables/stageEffects';

/** 色系 → 双色（内核亮、外晕饱和，加色混合下叠出"发光"观感） */
const TONE_COLORS: Record<StageEffectTone, { core: string; halo: string }> = {
  physical: { core: '#fff0d0', halo: '#ff9a3c' },
  magic: { core: '#ddd0ff', halo: '#7b5cff' },
  heal: { core: '#dcffd4', halo: '#49d47a' },
  shield: { core: '#d3ecff', halo: '#3f8ef0' },
  crit: { core: '#fff4bd', halo: '#ffb300' },
  shadow: { core: '#cfd0da', halo: '#6b7280' },
};

/** 几何体缓存键 = 种类（同类特效共用一份顶点，材质各自持有） */
const geometryCache = new Map<string, THREE.BufferGeometry>();

/** 取（并缓存）一份几何体 */
function sharedGeometry(key: string, factory: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const cached = geometryCache.get(key);
  if (cached) return cached;
  const created = factory();
  geometryCache.set(key, created);
  return created;
}

/** 水平放置的环（贴地法阵 / 扬尘 / 阶段波纹） */
function flatRing(inner: number, outer: number): THREE.BufferGeometry {
  return sharedGeometry(`ring-${inner}-${outer}`, () => {
    const geometry = new THREE.RingGeometry(inner, outer, 28);
    geometry.rotateX(-Math.PI / 2);
    return geometry;
  });
}

/** 竖直放置的环（命中爆点 / 护盾圈，正对相机一侧） */
function uprightRing(inner: number, outer: number, arc?: number): THREE.BufferGeometry {
  return sharedGeometry(`uring-${inner}-${outer}-${arc ?? 0}`, () =>
    new THREE.TorusGeometry(inner, (outer - inner) / 2, 8, 24, arc ?? Math.PI * 2),
  );
}

/** 一层加色壳子 */
function glowMesh(geometry: THREE.BufferGeometry, color: string, opacity: number): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.baseOpacity = opacity;
  mesh.renderOrder = 5;
  return mesh;
}

/** 按种类装配一件特效的节点树（每个实例独立材质，opacity 逐帧可改） */
function buildEffectGroup(effect: StageEffect): THREE.Group {
  const group = new THREE.Group();
  const palette = TONE_COLORS[effect.tone] ?? TONE_COLORS.physical;
  const kind: StageEffectKind = effect.kind;

  switch (kind) {
    case 'projectile': {
      group.add(glowMesh(sharedGeometry('orb', () => new THREE.SphereGeometry(0.16, 12, 10)), palette.core, 1));
      group.add(glowMesh(sharedGeometry('orb-halo', () => new THREE.SphereGeometry(0.32, 12, 10)), palette.halo, 0.42));
      break;
    }
    case 'slash': {
      group.add(glowMesh(uprightRing(0.5, 0.62, Math.PI * 0.95), palette.core, 0.95));
      group.add(glowMesh(uprightRing(0.42, 0.5, Math.PI * 0.8), palette.halo, 0.5));
      break;
    }
    case 'impact': {
      group.add(glowMesh(uprightRing(0.42, 0.54), palette.core, 0.9));
      group.add(glowMesh(sharedGeometry('spark', () => new THREE.OctahedronGeometry(0.2, 0)), palette.halo, 0.6));
      break;
    }
    case 'crit_burst': {
      group.add(glowMesh(uprightRing(0.55, 0.72), palette.core, 1));
      group.add(glowMesh(uprightRing(0.35, 0.46), palette.core, 0.7));
      group.add(glowMesh(sharedGeometry('burst', () => new THREE.OctahedronGeometry(0.34, 0)), palette.halo, 0.75));
      break;
    }
    case 'heal': {
      const column = glowMesh(
        sharedGeometry('column', () => new THREE.CylinderGeometry(0.34, 0.42, 1.5, 14, 1, true)),
        palette.halo,
        0.42,
      );
      column.position.y = 0.55;
      group.add(column);
      group.add(glowMesh(flatRing(0.2, 0.42), palette.core, 0.8));
      break;
    }
    case 'shield': {
      group.add(glowMesh(uprightRing(0.52, 0.62), palette.core, 0.85));
      group.add(glowMesh(flatRing(0.3, 0.46), palette.halo, 0.5));
      break;
    }
    case 'dust':
    case 'rune':
    case 'stage_ring': {
      group.add(glowMesh(flatRing(0.34, 0.5), palette.core, 0.85));
      group.add(glowMesh(flatRing(0.18, 0.3), palette.halo, 0.45));
      break;
    }
    default:
      group.add(glowMesh(sharedGeometry('orb', () => new THREE.SphereGeometry(0.16, 12, 10)), palette.core, 0.8));
      break;
  }

  group.name = `fx-${kind}-${effect.id}`;
  return group;
}

/** 一件舞台特效的渲染句柄 */
export interface CombatEffectHandle {
  /** 挂进场景的节点 */
  group: THREE.Group;
  /** 释放本实例独占的材质（几何体是共享的，不在此释放） */
  dispose(): void;
}

/** 创建一件特效的渲染对象 */
export function createCombatEffect(effect: StageEffect): CombatEffectHandle {
  const group = buildEffectGroup(effect);
  return {
    group,
    dispose() {
      group.removeFromParent();
      group.traverse(node => {
        const mesh = node as THREE.Mesh;
        if (mesh.isMesh && mesh.material) {
          const material = mesh.material as THREE.Material;
          material.dispose();
        }
      });
      group.clear();
    },
  };
}

/**
 * 把某一帧的可视变换写进 three 对象
 *
 * 数字全部来自纯函数 `effectTransform`（本文件不做任何计算），因此单测覆盖纯函数即可
 * 覆盖运动曲线；这里只负责"写进去"，写坏也只影响一帧的观感，不会污染业务状态。
 */
export function applyCombatEffect(handle: CombatEffectHandle, effect: StageEffect): void {
  const frame = effectTransform(effect, effectProgress(effect));
  handle.group.position.set(frame.position[0], frame.position[1], frame.position[2]);
  handle.group.rotation.z = frame.rotation;
  const scale = Number.isFinite(frame.scale) && frame.scale > 0 ? frame.scale : 0.001;
  handle.group.scale.setScalar(scale);
  handle.group.visible = frame.opacity > 0.01;
  handle.group.traverse(node => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const material = mesh.material as THREE.MeshBasicMaterial;
    const base = typeof mesh.userData.baseOpacity === 'number' ? mesh.userData.baseOpacity : 1;
    material.opacity = Math.min(1, Math.max(0, base * frame.opacity));
  });
}

/** 清空几何缓存（单测收尾 / 共享加载器释放时调用，避免跨测试实例复用已 dispose 的几何） */
export function clearCombatEffectCaches(): void {
  for (const geometry of geometryCache.values()) geometry.dispose();
  geometryCache.clear();
}
