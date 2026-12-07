/**
 * @fileoverview Vite构建工具配置文件
 * @description 配置Vue项目的构建选项，包括路径别名、插件配置和CSS预处理器设置
 * @module vite.config
 */

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
// 3D 化改造 D0：TresJS 的 `<TresXxx>` / `<primitive>` 是运行时由 catalogue 解析的自定义元素，
// 必须交给 Vue 模板编译器放行，否则会被当成未注册组件报 "Failed to resolve component"。
// 走独立子路径导入，避免把 three 本体拽进构建配置进程。
import tresTemplateOptions from '@tresjs/core/template-compiler-options'

/**
 * Vite项目配置
 * @see https://vitejs.dev/config/
 */
export default defineConfig({
  /**
   * Vite插件配置
   * @plugin vue - Vue 3单文件组件支持插件
   *   template 透传 TresJS 的 `isCustomElement`，让 `<TresXxx>` / `<primitive>` 走 catalogue 解析
   */
  plugins: [vue({ template: tresTemplateOptions.template })],

  /**
   * 模块解析配置
   */
  resolve: {
    /**
     * 路径别名配置
     * 使用'@'作为src目录的简写，方便导入模块
     */
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },

  /**
   * CSS相关配置
   */
  css: {
    /**
     * CSS预处理器配置
     */
    preprocessorOptions: {
      /**
       * Less预处理器配置
       * 自动导入全局样式变量，使每个组件都可以直接使用
       */
      less: {
        additionalData: `@import "@/styles/variables.less";\n@import "@/styles/mixins.less";`
      }
    }
  },

  /**
   * esbuild 顶层配置
   *
   * 生产构建通过 `pure` 选项标记 `console.log` / `console.debug` / `console.info`
   * 为无副作用调用，esbuild minify 阶段会自动移除这些调用，
   * 减少 88+ 处调试日志在生产环境的输出（见 DBG-1 修复）。
   * 保留 `console.error` / `console.warn` 用于错误上报。
   *
   * 注意：Vite 在生产构建（`vite build`）时启用 minify，开发模式（`vite dev`）不生效，
   * 因此开发环境仍保留所有日志输出。
   */
  esbuild: {
    pure: ['console.log', 'console.debug', 'console.info'],
    drop: ['debugger'],
  },

  /**
   * 依赖预打包（dev）
   *
   * 3D 层整条链是懒加载的（GameMain / CombatPopup 用 `defineAsyncComponent` 挂场景组件），
   * 因此 three 与 TresJS 不在静态入口图上，Vite 的依赖扫描器扫不到它们。等到浏览器真的
   * 请求 3D chunk 时才发现新依赖并触发二次预打包，此时对 `deps/@tresjs_core.js` 的在途
   * 请求直接返回 **504 Outdated Optimize Dep**，`defineAsyncComponent` 落到 errorComponent
   * → 界面显示「加载失败」。写进 include 让它们首帧就预打包好，同时覆盖 GLTF/DRACO
   * 两个运行时动态 import（useModelLoader 里走 `import('three/examples/jsm/...')`）。
   */
  optimizeDeps: {
    include: [
      'three',
      '@tresjs/core',
      'three/examples/jsm/loaders/GLTFLoader.js',
      'three/examples/jsm/loaders/DRACOLoader.js',
    ],
  },

  /**
   * 构建配置
   *
   * P3-142：新增 manualChunks 分包策略，将第三方依赖拆分为独立 vendor chunk，
   * 提升浏览器缓存命中率（业务代码改动不会让 vendor chunk 失效），
   * 并配合 P3-141 的 Tone.js 动态导入进一步降低首屏体积。
   */
  build: {
    minify: 'esbuild',
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks: {
          // Vue 核心（vue / pinia / @vueuse/motion）：框架基础，变更频率极低
          'vendor-vue': ['vue', 'pinia', '@vueuse/motion'],
          // Dexie：IndexedDB 封装，独立 chunk 避免与业务代码耦合
          'vendor-db': ['dexie'],
          // animejs：动画库，独立 chunk
          'vendor-anime': ['animejs'],
          // vue-virtual-scroller：长列表虚拟滚动，独立 chunk
          'vendor-scroller': ['vue-virtual-scroller'],
          // @iconify/vue：图标库，独立 chunk 便于按需加载
          'vendor-iconify': ['@iconify/vue'],
          // Tone.js：配合 P3-141 动态导入，独立 chunk 避免与其他 vendor 混合
          'vendor-tone': ['tone'],
          // 3D 化改造 D0：three + TresJS 体积最大（806KB / gzip 211KB），必须独立 chunk，
          // 且只在渲染档位命中 3D 时被懒加载（GameMain 用 defineAsyncComponent 挂载场景组件）
          'vendor-three': ['three', '@tresjs/core'],
        },
      },
    },
  },
})
