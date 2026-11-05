/**
 * @fileoverview services 层公共聚合入口（P17-028 跨层深路径收敛）
 * @description 统一 re-export services 层的三个共享基础设施单例，
 *              模块层消费方一律经 `@/services` 引用，不再直连内部文件。
 *
 * ## 依赖形态（延续 P17-018 口径）
 *
 * - 方向严格单向：模块层 → 本入口 → services 单例 → @/modules/db 叶子 / @/utils；
 * - services 各文件之间的内部引用、以及 services 依赖闭包下游（data 模块）对本层的
 *   引用保持叶路径（如 `@/services/ErrorHandler`），防止经本入口聚合后与
 *   CharacterLifecycleService → @/modules/db → 各模块 db → data 形成文件级运行时环。
 *
 * @module services
 */
export { errorHandler } from './ErrorHandler';
export { characterLifecycleService } from './CharacterLifecycleService';
export { crossModuleQuery } from './CrossModuleQuery';
