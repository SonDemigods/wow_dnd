<template>
  <div :ref="bindHost" class="combat-stage-3d" :class="{ 'is-ready': ready, 'is-compact': compactLabels }">
    <TresCanvas
      :camera="camera"
      :clear-color="stageEnv.clearColor"
      :antialias="preset.antialias"
      :shadows="preset.shadows"
      :dpr="preset.maxPixelRatio"
      :tone-mapping-exposure="stageEnv.toneMappingExposure"
      @loop="ctx => onLoop(ctx.delta, ctx.sizes.width.value, ctx.sizes.height.value)"
    >
      <!-- 灯组全部取自 COMBAT_STAGE_ENV（单源，数值在 ACES 下真机标定），模板里不许再写字面量 -->
      <TresAmbientLight :color="stageEnv.ambientColor" :intensity="stageEnv.ambientIntensity" />
      <TresDirectionalLight
        :position="stageEnv.keyPosition"
        :color="stageEnv.keyColor"
        :intensity="stageEnv.keyIntensity"
        :cast-shadow="preset.shadows"
      />
      <!-- 冷补光：主光的对侧低仰角，只负责把剪影劈成受光面 / 背光面 -->
      <TresDirectionalLight
        :position="stageEnv.fillPosition"
        :color="stageEnv.fillColor"
        :intensity="stageEnv.fillIntensity"
      />
      <TresHemisphereLight :args="[stageEnv.hemiSky, stageEnv.hemiGround, stageEnv.hemiIntensity]" />
      <TresFog attach="fog" :args="[stageEnv.fogColor, stageEnv.fogNear, stageEnv.fogFar]" />

      <!-- 站位地台：一条横版对峙的地板，给两军一个共同的水平面。
           深度从 14 拉到 40、中心推到 z = −13：改前地台在 z = −7 就收尾，画面上沿因此是
           一条"地板 vs 黑幕"的硬边（两个后场采样窗量到 13,13,22、覆盖率 0%），这正是
           灯够亮之后观感变成"桌面上摆了两个玩具"的来源。拉到雾远端之外让远端自己融进
           雾色，硬边消失，中段还顺带得到一条真实的雾梯度（近端均值 75 → 远端逐级压暗） -->
      <TresMesh :position="[0, -0.08, -13]" :receive-shadow="preset.shadows">
        <TresBoxGeometry :args="[26, 0.16, 40]" />
        <TresMeshStandardMaterial :color="stageEnv.groundColor" :roughness="0.92" :metalness="0.04" />
      </TresMesh>

      <!-- 阵营地台：把"一整块均匀蓝灰"劈出两军各自的阵地。改前我方窗与敌方窗的读数
           完全相同（74.2 / 74.3，红蓝差都是 −46.2），横版对峙这件事在画面里没有任何
           对应物。分色走**色相**（暖砂岩 vs 冷板岩）而不是亮度 —— 方向光对水平台面的
           照度左右本来就相同，拿亮度差去分两军等于只把一侧调亮。
           顶面只抬到 y = 0.04：再高就把模型的脚埋掉，再低就与地台顶面共面 Z-fighting。

           口径改过一次：第一轮是"左右各刷半个地板"（11.2 宽 × 14.4 深，中间一条贯通的
           直线），真机截图里读出来是"地上刷了两块漆"，那条贯通边比色差本身更显眼。
           改成两块各自独立的**对峙台**（7.0 × 9.0，压在各自站位带底下）之后，画面横向
           的层次变成"地台 / 我方台 / 接缝 / 敌方台 / 地台"五段，硬边也只剩四条短的。 -->
      <TresMesh :position="[-4.2, 0.025, -0.8]" :receive-shadow="preset.shadows">
        <TresBoxGeometry :args="[7.0, 0.03, 9.0]" />
        <TresMeshStandardMaterial :color="stageEnv.deckAllyColor" :roughness="0.9" :metalness="0.04" />
      </TresMesh>
      <!-- 敌方一侧给一点金属度：冷板岩带微微的镜面回应，与己方的哑光砂岩在材质语言上
           也分开，不只是换个色号 -->
      <TresMesh :position="[4.2, 0.025, -0.8]" :receive-shadow="preset.shadows">
        <TresBoxGeometry :args="[7.0, 0.03, 9.0]" />
        <TresMeshStandardMaterial :color="stageEnv.deckFoeColor" :roughness="0.72" :metalness="0.22" />
      </TresMesh>

      <!-- 中线接缝：两军之间那条对峙线在改前与两侧地台读数一模一样。一条微发光的黄铜条
           给画面正中一个可聚焦的锚点，也把两块阵地缝成一个场地。强度取自
           stageEnv.seamIntensity（ACES 线性段 0.45~1.6），模板里不写字面量。
           宽度 0.11：第一轮写成 0.22，在 1340 宽的画布上摊成 30px 的宽带，配上奶黄色
           直接读成"马路中心线"—— 接缝要的是嵌进石缝里的一条线，不是刷出来的标漆 -->
      <TresMesh :position="[0, 0.035, -0.8]">
        <TresBoxGeometry :args="[0.11, 0.05, 14.4]" />
        <TresMeshStandardMaterial
          :color="stageEnv.seamColor"
          :emissive="stageEnv.seamColor"
          :emissive-intensity="stageEnv.seamIntensity"
          :roughness="0.45"
          :metalness="0.6"
        />
      </TresMesh>

      <!-- 身份层氛围道具（侧翼火盆 / 后场残柱 / 贴地碎石）：位置由 `planStageProps` 一次
           算好、整场不动，与单位动画完全解耦 -->
      <ProceduralModel
        v-for="prop in stageProps"
        :key="prop.key"
        :entry="prop.entry"
        :x="prop.position[0]"
        :y="prop.position[1]"
        :z="prop.position[2]"
        :rotation-y="prop.rotationY"
        :scale="prop.scale"
        :cast-shadow="prop.castShadow"
      />

      <ProceduralModel
        v-for="view in views"
        :key="view.unitId"
        :entry="view.entry"
        :attachments="view.attachments"
        :x="view.position[0]"
        :y="view.position[1]"
        :z="view.position[2]"
        :rotation-y="view.rotationY"
        :rotation-x="view.rotationX"
        :scale="view.scale"
        :cast-shadow="preset.shadows"
      />

      <!-- 三维特效（法球 / 弧光 / 爆点 / 光柱 / 法阵）：节点由装配层持有并逐帧推进 -->
      <primitive v-for="node in effectNodes" :key="node.name" :object="node" />
    </TresCanvas>

    <!-- billboard 资源条与名字：DOM 覆盖在 Canvas 上，按世界坐标投影定位 -->
    <div
      v-for="view in views"
      :key="`hp-${view.unitId}`"
      class="unit-label"
      :class="{ 'is-acting': view.acting, 'is-dead': !view.alive, 'is-target': view.targeted }"
      :style="labelStyle(view)"
    >
      <div class="unit-name">{{ view.label }}</div>
      <div v-for="bar in view.bars" :key="bar.key" :class="['unit-bar', `bar-${bar.tone}`]">
        <span class="bar-name">{{ bar.label }}</span>
        <span class="bar-track"><i :style="{ width: `${bar.percent * 100}%` }"></i></span>
        <span class="bar-num">{{ bar.current }}/{{ bar.max }}</span>
      </div>
      <div v-if="view.float" :class="['unit-float', `tone-${view.float.tone}`]">{{ view.float.text }}</div>
    </div>

    <!-- 点选目标：用投影位置上的透明热区代替射线拾取，触屏与低帧率下同样可靠。
         `target-pickable` 由宿主关闭：观战席位是只读镜像（2D 侧同样整块隐藏选目标 UI），
         这里若继续摆出带「攻击 ×」文案与手型指针的热区，等于在只读界面上挂假按钮 -->
    <button
      v-for="view in views"
      :key="`hit-${view.unitId}`"
      v-show="view.selectable && view.screen && targetPickable"
      type="button"
      class="unit-hit"
      :class="{ 'is-target': view.targeted }"
      :style="hitStyle(view)"
      :aria-label="`攻击 ${view.label}`"
      @click="emit('select-enemy', view.unitId)"
    ></button>

    <div v-if="stageBanner" class="stage-banner">{{ stageBanner?.payload?.text ?? '阶段转换' }}</div>
    <!-- 胜负不做横幅：战斗结果文案由 CombatPopup 既有的 .result-overlay 结算面板单一来源承担 -->
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 3D 战斗舞台
 * @description 3D 化改造 D2：横版对峙舞台 —— 我方在左、敌方在右，站位由先攻序投影决定；
 *   战斗事件经 `useEventAnimDirector` 翻译成冲锋 / 受击抖动 / 暴击顿帧 / 震屏 / 胜负演出。
 *
 *   混合渲染口径：血条与名字是 DOM 覆盖层（按世界坐标投影定位），日志 / 技能栏 / 物品栏
 *   等既有 HTML 面板完全不动，符合设计稿"DOM 面板覆盖在 Canvas 之上"的推荐模式。
 *
 *   数值零漂移：本组件不订阅任何结算入口，只读 Store 投影 + 播放事件，
 *   因此同种子 RNG 下 2D / 3D 两档的战斗结果必然一致。
 * @module components/three/CombatStage3D
 */

import { TresCanvas } from '@tresjs/core';
import { COMBAT_STAGE_ENV } from './registry/stylePresets';
import { useCombatStage3D, type StageUnitView } from './composables/useCombatStage3D';

/** 舞台灯组与地板（单源常量，见 `COMBAT_STAGE_ENV` 的标定说明） */
const stageEnv = COMBAT_STAGE_ENV;
import type { NetStageSource } from './composables/netStageSnapshot';
import ProceduralModel from './ProceduralModel.vue';

/** 目标热区高度（像素）：按触屏手指可点面积取，不随模型高度缩放；宽度见 `planHitWidths` */
const HIT_HEIGHT = 132;

const props = withDefaults(
  defineProps<{
    /** 当前攻击目标 id（宿主面板持有，决定哪个敌方单位描金边） */
    targetEnemyId?: string | null;
    /**
     * 联机镜像数据源（传入即进入镜像模式，本机战斗状态一律不参与站位）
     *
     * 同一个舞台服务两种战斗：本机战斗不传，队友侧镜像传 `mirrorStore` 的四个展示字段。
     */
    net?: NetStageSource | null;
    /**
     * 是否允许点选目标（缺省 true）
     *
     * 只读席位（联机观战）必须关掉：热区带 `aria-label="攻击 ×"` 与手型指针，
     * 在点不动的界面上呈现可点样式是骗人的。舞台不自判"只读"，由宿主决定。
     */
    targetPickable?: boolean;
  }>(),
  { targetEnemyId: null, net: null, targetPickable: true },
);

const emit = defineEmits<{
  /** 点击敌方热区请求选中该单位（宿主负责校验回合与存活后写 Store） */
  (e: 'select-enemy', enemyId: string): void;
}>();

const { preset, camera, views, stageProps, hostRef, ready, compactLabels, onLoop, stageBanner, effectNodes } = useCombatStage3D({
  targetEnemyId: () => props.targetEnemyId,
  netSource: () => props.net,
});

/** 容器绑定（回调 ref）：血条投影需要容器尺寸，装配层在 onLoop 里读 hostRef */
function bindHost(el: unknown): void {
  hostRef.value = el instanceof HTMLDivElement ? el : null;
}

/**
 * 血条标签定位
 *
 * 世界坐标已投影成容器内像素，标签自身居中并上浮一点让出模型头顶；
 * `labelLift` 由装配层每帧按**实际屏幕位置 + 估算标签宽度**贪心分档
 * （`planLabelLifts`）—— 宽屏单位开得下就全部同高，窄屏挤不开才逐档抬高，
 * 且抬升上限受"头顶到舞台顶的竖直余量"约束，不会把标签顶出画面。
 */
function labelStyle(view: StageUnitView): Record<string, string> {
  if (!view.screen) return { display: 'none' };
  const y = view.screen.y - 8 - view.labelLift;
  return {
    transform: `translate(-50%, -100%) translate(${view.screen.x.toFixed(1)}px, ${y.toFixed(1)}px)`,
  };
}

/**
 * 目标热区定位
 *
 * `screen` 是模型头顶的投影点，热区要盖住整具身体，因此从头顶向下偏移半个热区高度；
 * 高度取固定值而非按模型高度换算 —— 触屏手指面积优先于像素级贴合；
 * 宽度由装配层按同帧屏幕间距算出（`view.hitWidth`），避免相邻热区互相压住。
 */
function hitStyle(view: StageUnitView): Record<string, string> {
  if (!view.screen) return { display: 'none' };
  return {
    width: `${view.hitWidth.toFixed(1)}px`,
    height: `${HIT_HEIGHT}px`,
    transform: `translate(-50%, -50%) translate(${view.screen.x.toFixed(1)}px, ${(view.screen.y + HIT_HEIGHT / 2 - 6).toFixed(1)}px)`,
  };
}
</script>

<style scoped lang="less">
.combat-stage-3d {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 200px;
  overflow: hidden;
  border-radius: 8px;
  background: #0d0d16;

  /* D4 加载过渡：首帧前 canvas 全黑，淡入替代"啪"地弹出来 */
  :deep(canvas) {
    opacity: 0;
    transition: opacity 0.28s ease;
  }

  &.is-ready :deep(canvas) {
    opacity: 1;
  }
}

.unit-label {
  position: absolute;
  top: 0;
  left: 0;
  /* 不给 min-width：标签宽度由内容决定，越窄同侧单位越不容易横向压到一起 */
  padding: 2px 6px;
  font-size: 11px;
  color: #fff;
  text-align: center;
  white-space: nowrap;
  pointer-events: none;
  text-shadow: 0 1px 2px #000;

  &.is-acting .unit-name {
    color: #ffd76a;
  }

  &.is-dead {
    opacity: 0.35;
  }
}

.unit-name {
  line-height: 1.2;
}

/* 头顶资源条：名字下面一行一条，"名称 + 条 + 数值"三段，
 * 数值必须显式出来（真机验收反馈"资源条要正确显示内容"），只靠条长读不出还剩多少 */
.unit-bar {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-top: 2px;
  font-size: 10px;
  line-height: 1.2;
}

.bar-name {
  opacity: 0.72;
}

.bar-track {
  flex: 1 1 auto;
  min-width: 34px;
  height: 5px;
  background: rgba(0, 0, 0, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 2px;
  overflow: hidden;

  i {
    display: block;
    height: 100%;
    transition: width 0.2s ease;
  }
}

.bar-hp .bar-track i {
  background: linear-gradient(to right, #d24a4a, #7ad24a);
}

.bar-mp .bar-track i {
  background: linear-gradient(to right, #2f6fd0, #6ec6ff);
}

.bar-resource .bar-track i {
  background: linear-gradient(to right, #c98a1e, #ffd76a);
}

.bar-num {
  opacity: 0.92;
  font-variant-numeric: tabular-nums;
}

/* 窄舞台（D4 移动端，见 `shouldCompactLabels`）：头顶标签是固定像素的 DOM 覆盖层，
 * 360px 宽的竖屏里"生命 120/200"这种全量写法会把相邻单位的标签横向压住。
 * 去掉条名（颜色已区分生命 / 法力 / 资源）、收窄轨道、字号降一档 —— 数值仍保留 */
.is-compact {
  .unit-label {
    padding: 1px 4px;
    font-size: 10px;
  }

  .unit-bar {
    gap: 2px;
    font-size: 9px;
  }

  .bar-name {
    display: none;
  }

  .bar-track {
    min-width: 22px;
  }
}

/* 当前攻击目标的标签描金边，替代 2D 档的 .targeted 高亮 */
.unit-label.is-target .unit-name {
  color: #ffd76a;
  text-shadow: 0 0 6px rgba(255, 215, 106, 0.9), 0 1px 2px #000;
}

.unit-float {
  position: absolute;
  left: 50%;
  top: -14px;
  font-size: 13px;
  font-weight: 700;
  animation: unit-float-rise 0.9s ease-out forwards;

  &.tone-damage { color: #ff6b6b; }
  &.tone-crit { color: #ffd166; font-size: 16px; }
  &.tone-heal { color: #7ad24a; }
  &.tone-miss { color: #b9c4d0; }
  &.tone-info { color: #9fb6ff; }
}

/* 点选目标的透明热区：DOM 覆盖层，不做射线拾取 */
.unit-hit {
  position: absolute;
  top: 0;
  left: 0;
  padding: 0;
  border: 1px dashed transparent;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  appearance: none;

  &:hover {
    border-color: rgba(255, 255, 255, 0.35);
  }

  &.is-target {
    border-color: rgba(255, 215, 106, 0.8);
    background: rgba(255, 215, 106, 0.08);
  }
}

@keyframes unit-float-rise {
  from { opacity: 1; transform: translate(-50%, 0); }
  to { opacity: 0; transform: translate(-50%, -22px); }
}

.stage-banner {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 14px;
  font-size: 13px;
  color: #ffd76a;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 215, 106, 0.4);
  border-radius: 14px;
  pointer-events: none;
}

</style>
