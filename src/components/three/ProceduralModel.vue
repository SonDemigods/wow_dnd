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
  /** 额外缩放（叠加在条目自身 scale 之上） */
  scale?: number;
  /** 是否投影 */
  castShadow?: boolean;
}>();

const object = shallowRef<THREE.Group | null>(null);

function sync(): void {
  if (!props.entry) {
    object.value?.removeFromParent();
    object.value = null;
    return;
  }
  const group = getSharedModelLoader().acquire(props.entry);
  group.position.set(props.x ?? 0, props.y ?? 0, props.z ?? 0);
  group.rotation.y = props.rotationY ?? 0;
  if (props.scale !== undefined && props.scale !== 1) group.scale.multiplyScalar(props.scale);
  if (props.castShadow) {
    group.traverse(node => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && mesh.visible) mesh.castShadow = true;
    });
  }
  object.value = group;
}

watch(
  () => [props.entry, props.x, props.y, props.z, props.rotationY, props.scale, props.castShadow] as const,
  sync,
  { immediate: true },
);
</script>
