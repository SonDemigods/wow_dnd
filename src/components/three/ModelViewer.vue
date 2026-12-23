<template>
  <div class="model-viewer" :style="{ height: `${heightPx}px` }">
    <TresCanvas
      v-if="entry"
      :camera="camera"
      :clear-color="background"
      antialias
      :dpr="1.5"
      @loop="ctx => onLoop(ctx.delta, ctx.sizes.width.value, ctx.sizes.height.value)"
    >
      <TresAmbientLight color="#ffffff" :intensity="0.9" />
      <TresDirectionalLight :position="[3, 6, 4]" color="#fff4dc" :intensity="1.6" />
      <TresHemisphereLight :args="['#9ab8ff', '#2a2a34', 0.45]" />
      <ProceduralModel :entry="entry" :attachments="attachments" :rotation-y="spin" />
      <TresMesh :position="[0, -0.01, 0]" :rotation="[-Math.PI / 2, 0, 0]">
        <TresCircleGeometry :args="[1.1, 32]" />
        <TresMeshStandardMaterial color="#22222c" :roughness="0.95" :metalness="0" />
      </TresMesh>
    </TresCanvas>
    <div v-else class="model-viewer-empty">无模型</div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 通用单模型预览窗
 * @description 3D 化改造 D3：角色面板 / 宠物图鉴 / 怪物图鉴共用的小 Canvas 预览组件。
 *   只做三件事：按条目挂一个模型、绕 Y 轴自转、给一套固定三点光。
 *
 *   资源口径：模型来自共享加载器（几何 / 材质按指纹复用），组件卸载只断引用；
 *   预览窗常驻的只有当前打开的那一个，符合"离屏即销毁"的设计约定。
 * @module components/three/ModelViewer
 */

import { computed, onScopeDispose, ref } from 'vue';
import * as THREE from 'three';
import { TresCanvas } from '@tresjs/core';
import ProceduralModel from './ProceduralModel.vue';
import { deltaToMs } from './loopDelta';
import type { ModelAttachment } from './registry/ModelRegistry';
import type { ModelEntry } from './registry/model-types';

const props = withDefaults(
  defineProps<{
    /** 要预览的模型条目 */
    entry: ModelEntry | null;
    /**
     * 挂件挂载清单（角色预览窗传已穿戴的武器 / 盾 / 头盔；宠物图鉴等无挂件宿主不传）
     *
     * 挂在本体身上随本体一起自转，条目由 `characterEquipAttachments` 产出，
     * 渲染层自己不做"哪个槽位挂哪个挂点"的判断。
     */
    attachments?: readonly ModelAttachment[] | null;
    /** 预览窗高度（像素） */
    heightPx?: number;
    /** 背景色 */
    background?: string;
    /** 每秒自转角速度（弧度）；传 0 关闭自转 */
    spinSpeed?: number;
  }>(),
  {
    heightPx: 220,
    background: '#15151f',
    spinSpeed: 0.5,
  },
);

/** 相机距离按模型高度自适应，矮个史莱姆和高个巨人一样占满画面 */
const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
const spin = ref(0);
let elapsed = 0;

const distance = computed(() => Math.max(2.2, (props.entry?.recipe.height ?? 1) * 2.1));

function onLoop(deltaSeconds: number, width: number, height: number): void {
  elapsed += deltaToMs(deltaSeconds);
  spin.value = (elapsed / 1000) * props.spinSpeed;
  if (width > 0 && height > 0) {
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  const modelHeight = props.entry?.recipe.height ?? 1;
  camera.position.set(0, modelHeight * 0.55 + 0.3, distance.value);
  camera.lookAt(0, modelHeight * 0.45, 0);
}

onScopeDispose(() => {
  camera.dispose();
});
</script>

<style scoped lang="less">
.model-viewer {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 8px;
  background: #15151f;
}

.model-viewer-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.45);
}
</style>
