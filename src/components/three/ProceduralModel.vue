<template>
  <primitive v-if="object" :object="object" />
</template>

<script setup lang="ts">
/**
 * @fileoverview 程序化模型挂载组件
 * @description 3D 化改造 D0：把 `ModelRegistry` 的一条登记条目挂进 TresJS 场景。
 *   模型由共享加载器给出**副本**（几何 / 材质按引用共享），因此同屏多个同类单位互不干扰；
 *   位置 / 朝向 / 缩放直接落在副本节点上，组件自己拥有这份对象图。
 * @module components/three/ProceduralModel
 */

import { shallowRef, watch } from 'vue';
import type * as THREE from 'three';
import { getSharedModelLoader } from './composables/useModelLoader';
import type { ModelEntry } from './registry/model-types';

const props = defineProps<{
  /** 模型登记条目（null 表示不渲染） */
  entry: ModelEntry | null;
  /** 世界坐标 */
  x?: number;
  y?: number;
  z?: number;
  /** 绕 Y 轴朝向（弧度） */
  rotationY?: number;
  /**
   * 绕 X 轴倒下角度（弧度，负值向后仰倒）
   *
   * 倒地只用几何量表达（角度 + 下沉 + 缩放）：材质是共享引用，动 opacity 会把
   * 同类型的所有单位一起淡掉（见文件头注释），因此淡出这条路根本不能走。
   */
  rotationX?: number;
  /** 额外缩放（叠加在条目自身 scale 之上） */
  scale?: number;
  /** 是否投影 */
  castShadow?: boolean;
}>();

const object = shallowRef<THREE.Group | null>(null);
/** 条目自带的基准缩放（复用节点时必须整体重设，累乘会在几百帧后把模型缩没） */
let baseScale = 1;
/** 阴影标记是否已经刷过（重复 traverse 只是浪费，没必要每帧走一遍模型树） */
let shadowed = false;

/** 只在"换条目"时重建节点：acquire 是 clone(true)，每帧调一次就是每帧深拷一棵模型树 */
function rebuild(): void {
  object.value?.removeFromParent();
  shadowed = false;
  if (!props.entry) {
    object.value = null;
    return;
  }
  const group = getSharedModelLoader().acquire(props.entry);
  baseScale = props.entry.scale ?? 1;
  object.value = group;
  applyTransform();
}

/** 位置 / 朝向 / 缩放 / 阴影：战斗动画每帧都在变，这里必须便宜到可以直接调 */
function applyTransform(): void {
  const group = object.value;
  if (!group) return;
  group.position.set(props.x ?? 0, props.y ?? 0, props.z ?? 0);
  group.rotation.y = props.rotationY ?? 0;
  group.rotation.x = props.rotationX ?? 0;
  group.scale.setScalar(baseScale * (props.scale ?? 1));
  if (props.castShadow && !shadowed) {
    group.traverse(node => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && mesh.visible) mesh.castShadow = true;
    });
    shadowed = true;
  }
}

// 条目变化 → 重建；其余变换属性变化 → 原地改。战斗舞台每帧都推动画位移，
// 两者混在一个 watch 里会让每次前冲 / 受击都重新深拷一棵模型树（实测掉帧主因）。
watch(() => props.entry, rebuild, { immediate: true });
watch(
  () => [props.x, props.y, props.z, props.rotationY, props.rotationX, props.scale, props.castShadow] as const,
  applyTransform,
);
</script>
