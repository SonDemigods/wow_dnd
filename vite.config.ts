/**
 * @fileoverview Vite构建工具配置文件
 * @description 配置Vue项目的构建选项，包括路径别名、插件配置和CSS预处理器设置
 * @module vite.config
 */

import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { createReadStream, readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { createRequire } from 'node:module'
// 3D 化改造 D0：TresJS 的 `<TresXxx>` / `<primitive>` 是运行时由 catalogue 解析的自定义元素，
// 必须交给 Vue 模板编译器放行，否则会被当成未注册组件报 "Failed to resolve component"。
// 走独立子路径导入，避免把 three 本体拽进构建配置进程。
import tresTemplateOptions from '@tresjs/core/template-compiler-options'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))

/**
 * Draco 解码器随包下发插件
 *
 * `DRACOLoader.setDecoderPath('/assets/draco/')` 只接受**目录**，且按固定文件名请求
 * `draco_wasm_wrapper.js` + `draco_decoder.wasm`。这两个文件不能走 Vite 的 `?url`
 * （会带 hash），也不能依赖 CDN（静态部署红线：断网即玩）。因此从 `three` 包里原样
 * 拷到 `assets/draco/`：dev 走中间件直出，build 走 `emitFile` 落进 dist。
 *
 * 之前这条路径只是占位（`public/` 下没有这些文件），任何 Draco 压缩的 glb 都会解码失败，
 * 并被 `useModelLoader` 的 catch 静默退回程序化配方 —— 资产"放进去却不生效"。
 */
function dracoDecoderAssets(): Plugin {
  const FILES = ['draco_wasm_wrapper.js', 'draco_decoder.wasm'] as const

  /** 依次尝试「工程内 node_modules」与「three 包真实安装位置」，都找不到就抛错并列出尝试路径 */
  function resolveSourceDir(): string {
    const candidates = [resolve(projectRoot, 'node_modules/three/examples/jsm/libs/draco/gltf')]
    try {
      const threePkg = createRequire(import.meta.url).resolve('three/package.json')
      candidates.push(resolve(dirname(threePkg), 'examples/jsm/libs/draco/gltf'))
    } catch {
      // three 未安装：保留第一条候选，交给下方存在性检查报错
    }
    for (const dir of candidates) {
      if (FILES.every(f => existsSync(resolve(dir, f)))) return dir
    }
    throw new Error(
      `[draco] 找不到 Draco 解码器文件（需要 ${FILES.join(' / ')}）。已尝试：\n` +
        candidates.map(d => `  - ${d}`).join('\n') +
        '\n请确认 `three` 依赖已安装，或改用 `three/examples/jsm/libs/draco/gltf` 的可用版本。',
    )
  }

  let sourceDir = ''

  return {
    name: 'wow-dnd:draco-decoder-assets',
    configResolved() {
      // BUG-007：提前校验，构建阶段直接失败，而不是等到运行时由浏览器拿 404/HTML
      sourceDir = resolveSourceDir()
    },
    configureServer(server) {
      server.middlewares.use('/assets/draco', (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '').split('?')[0].replace(/^\//, ''))
        if (!FILES.includes(name as (typeof FILES)[number])) {
          // BUG-007：该前缀归本插件所有，未知名字也要显式 404，不能落进 SPA 兜底返回 200 text/html
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end(`[draco] 未知的解码器资源: ${name}（可用: ${FILES.join(' / ')}）`)
          return
        }
        const file = resolve(sourceDir, name)
        if (!existsSync(file)) {
          // BUG-007：缺文件时不能落进 SPA 兜底返回 200 text/html —— 那会让
          // DRACOLoader 把 HTML 当 JS/WASM 解析，报错信息完全对不上根因
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end(`[draco] 解码器文件缺失: ${file}`)
          return
        }
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'application/javascript')
        createReadStream(file)
          .on('error', next)
          .pipe(res)
      })
    },
    generateBundle() {
      for (const name of FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/draco/${name}`,
          source: readFileSync(resolve(sourceDir, name)),
        })
      }
    },
  }
}

/**
 * Vite项目配置
 * @see https://vitejs.dev/config/
 */
export default defineConfig({
  /**
   * Vite插件配置
   * @plugin vue - Vue 3单文件组件支持插件
   *   template 透传 TresJS 的 `isCustomElement`，让 `<TresXxx>` / `<primitive>` 走 catalogue 解析
   * @plugin dracoDecoderAssets - 把 three 自带的 Draco 解码器随包下发到 /assets/draco/
   */
  plugins: [vue({ template: tresTemplateOptions.template }), dracoDecoderAssets()],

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
