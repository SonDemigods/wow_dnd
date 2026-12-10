<template>
  <div :ref="bindHost" class="exploration-scene-3d" :class="{ 'is-ready': ready }">
    <TresCanvas
      :camera="camera"
      :clear-color="env.background"
      :antialias="preset.antialias"
      :shadows="preset.shadows"
      :dpr="preset.maxPixelRatio"
      :tone-mapping-exposure="env.toneMappingExposure"
      @loop="ctx => onLoop(ctx.delta, ctx.sizes.width.value, ctx.sizes.height.value)"
    >
      <TresAmbientLight :color="env.ambientColor" :intensity="env.ambientIntensity" />
      <TresDirectionalLight
        :position="[10, 16, 8]"
        :color="env.directionalColor"
        :intensity="env.directionalIntensity"
        :cast-shadow="preset.shadows"
      />
      <TresHemisphereLight :args="[env.directionalColor, env.surfaceColor, env.hemisphereIntensity]" />
      <!-- 冷色补光：抬主光照不到的那面墙、破"整片单色"。默认强度 0 等于不挂，只有真机量出缺蓝的主题才给非零 -->
      <TresDirectionalLight
        :position="SCENE_FILL_DIRECTION"
        :color="env.fillColor"
        :intensity="env.fillIntensity"
      />
      <!-- 熔岩辉光：低角度掠射，只负责氛围。暖橙不放进主光，否则整个区域泡在橙里、材质全读不出来 -->
      <TresDirectionalLight
        :position="SCENE_LAVA_DIRECTION"
        :color="env.lavaColor"
        :intensity="env.lavaIntensity"
      />
      <TresFog v-if="preset.fog" attach="fog" :args="[env.fogColor, SCENE_FOG_NEAR, SCENE_FOG_FAR]" />

      <!-- 六类实例场：地面 / 迷雾 / 上墙 / 左墙 / 右边界墙 / 下边界墙，各一次 draw call -->
      <primitive v-if="statics" :object="statics.ground" />
      <primitive v-if="statics" :object="statics.fogTiles" />
      <primitive v-if="statics" :object="statics.wallTop" />
      <primitive v-if="statics" :object="statics.wallLeft" />
      <primitive v-if="statics" :object="statics.wallRight" />
      <primitive v-if="statics" :object="statics.wallBottom" />

      <!-- 已揭示格子的道具体（宝箱 / 篝火 / 陷阱 / 封印门…）与主题装饰层（火山的贴地岩浆口） -->
      <ProceduralModel
        v-for="item in propItems"
        :key="item.key"
        :entry="item.entry"
        :x="item.x"
        :z="item.z"
        :rotation-y="item.rotationY"
        :cast-shadow="preset.shadows && !item.decor"
      />

      <!-- 玩家棋子 -->
      <ProceduralModel
        v-if="playerEntry"
        :entry="playerEntry"
        :x="playerWorld[0]"
        :z="playerWorld[1]"
        :rotation-y="Math.PI"
        :cast-shadow="preset.shadows"
      />
    </TresCanvas>

    <div class="scene-vignette" :style="{ opacity: env.vignette }"></div>

    <div class="scene-hud">
      <span class="scene-progress">探索进度: {{ progress }}%</span>
      <span v-if="complete" class="scene-complete">区域已探明</span>
      <span class="scene-hint">{{ hint }}</span>
    </div>

    <!-- P15-601：与 2D 档同一条区域切换进度覆盖确认（会话逻辑共用，弹窗两档各自挂载） -->
    <ConfirmPopup
      :visible="showAreaSwitchConfirm"
      title="切换区域"
      message="切换到其他区域将丢弃当前未完成的探索进度，确定继续？"
      type="danger"
      action="switch_area"
      @confirm="confirmAreaSwitch"
      @cancel="cancelAreaSwitch"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 3D 探索场景
 * @description 3D 化改造 D1：把 CSS 等距网格换成实时 3D 场景（实例化瓦片 + 程序化低模道具 +
 *   自建轨道相机 + 射线拾取）。
 *
 *   与 2D 路径的关系（设计稿红线）：本组件**只读** Store 投影，点击意图经由
 *   `useExplorationMove`（与 `ExplorationView.vue` 共用的唯一入口）转交业务层；
 *   2D 组件在本阶段全程保留，通过渲染档位开关切换，删除红线在 D4 之前不解除。
 *
 *   装配逻辑全部在 `useExplorationScene3D` 里，组件只留模板与一行装配调用。
 * @module components/three/ExplorationScene3D
 */

import { TresCanvas } from '@tresjs/core';
import ConfirmPopup from '@/components/common/ConfirmPopup.vue';
import { useExplorationScene3D } from './composables/useExplorationScene3D';
import { SCENE_FILL_DIRECTION, SCENE_FOG_NEAR, SCENE_FOG_FAR, SCENE_LAVA_DIRECTION } from './registry/stylePresets';
import ProceduralModel from './ProceduralModel.vue';

const {
  env,
  preset,
  camera,
  statics,
  propItems,
  playerEntry,
  playerWorld,
  progress,
  hostRef,
  hint,
  ready,
  onLoop,
  complete,
  showAreaSwitchConfirm,
  confirmAreaSwitch,
  cancelAreaSwitch,
} = useExplorationScene3D();

/**
 * 容器绑定（回调 ref）
 *
 * 装配层需要真实 DOM 才能绑手势与射线拾取，而模板 ref 只在挂载后才有值；
 * 用回调 ref 显式写回，装配层内部的 `watch(hostRef)` 会在容器出现时绑一次事件。
 */
function bindHost(el: unknown): void {
  hostRef.value = el instanceof HTMLDivElement ? el : null;
}
</script>

<style scoped lang="less">
.exploration-scene-3d {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
  touch-action: none;
  border-radius: 8px;
  background: #10101a;

  /* D4 加载过渡：首帧前 canvas 是纯黑的，直接露出来像"卡住了"。
   * 只淡入 canvas 本身（不动容器），HUD 与就地渲染的确认弹窗不受影响。
   * canvas 由子组件 TresCanvas 渲染，scoped 属性选择器够不到，必须 :deep() */
  :deep(canvas) {
    opacity: 0;
    transition: opacity 0.28s ease;
  }

  &.is-ready :deep(canvas) {
    opacity: 1;
  }
}

.scene-vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(ellipse at center, transparent 45%, #000 130%);
  transition: opacity 0.3s ease;
}

.scene-hud {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 10px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.78);
  background: linear-gradient(to top, rgba(0, 0, 0, 0.55), transparent);
  pointer-events: none;
}

.scene-complete {
  color: #ffd76a;
}

.scene-hint {
  margin-left: auto;
  opacity: 0.55;
}
</style>
