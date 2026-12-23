/**
 * @fileoverview 3D 渲染层公开入口
 * @description 3D 化改造：`src/components/three/**` 对外的唯一桶文件。
 *   业务侧（GameMain / 弹窗 / 图鉴）只允许从这里导入，保证"渲染层只读 Store、
 *   业务层不反向 import 3D 细节"的依赖方向可被审计（对齐 doc/project/DEPENDENCY_GRAPH.md）。
 *
 *   不使用 `export *`（项目 ESLint 红线），逐项显式导出。
 * @module components/three
 */

// 场景组件
export { default as ExplorationScene3D } from './ExplorationScene3D.vue';
export { default as CombatStage3D } from './CombatStage3D.vue';
export { default as ModelViewer } from './ModelViewer.vue';
export { default as ProceduralModel } from './ProceduralModel.vue';

// 帧间隔单位换算（TresCanvas 的 delta 是秒，本层调参常量是毫秒）
export { deltaToMs } from './loopDelta';

// 渲染档位
export {
  detectWebgl2Support,
  probeWebgl2,
  resetWebgl2Probe,
  resolveRenderTier,
  useRenderMode,
} from './composables/useRenderMode';
export type { RenderTier, WebGLContextProbe, RenderModeHandle } from './composables/useRenderMode';

// 模型体系
export {
  findMissingIds,
  getExpectedIdSets,
  inspectModelRegistry,
  listModelEntries,
  modelEntryCount,
  resolveCellProp,
  resolveCharacterModel,
  resolveEnemyModel,
  resolveModel,
  resolvePetModel,
  validateModelRegistry,
} from './registry/ModelRegistry';
export type {
  CharacterModelBundle,
  ExpectedIdSets,
  ModelAttachment,
  ModelRegistryReport,
} from './registry/ModelRegistry';
export { characterEquipAttachments } from './registry/ModelRegistry';export {
  RENDER_QUALITY_PRESETS,
  normalizeQuality,
  qualityPreset,
  resolveEnvironment,
  resolveEnvironmentByArea,
} from './registry/stylePresets';
export type { QualityPreset, SceneEnvironment } from './registry/stylePresets';
export type {
  BodyArchetype,
  ModelEntry,
  ModelKind,
  ModelPalette,
  ModelPart,
  ModelRecipe,
  PartShape,
  PaletteKey,
  ResolvedModel,
} from './registry/model-types';

// 加载与动画调度
export {
  createModelCache,
  disposeSharedModelLoader,
  getSharedModelLoader,
  useModelLoader,
} from './composables/useModelLoader';
export type { ModelCache, ModelCacheStats } from './composables/useModelLoader';
export {
  ANIM_PROFILES,
  createAnimDirector,
  useEventAnimDirector,
} from './composables/useEventAnimDirector';
export type {
  AnimActionKind,
  AnimChannel,
  AnimCommand,
  AnimPayload,
  EventAnimDirectorHandle,
} from './composables/useEventAnimDirector';
