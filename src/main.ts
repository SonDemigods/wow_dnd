/**
 * @fileoverview 应用入口文件
 * @description 初始化数据库、加载游戏数据、创建Vue应用并挂载到DOM，同时注册开发控制台命令
 * @module main
 */

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { MotionPlugin } from '@vueuse/motion'
import VueVirtualScroller from 'vue-virtual-scroller'
import App from './App.vue'
import { db, dataInitializer } from '@/modules/data'
import { initConsole } from '@/modules/console'
import { errorReporter } from '@/utils/errorReport'
import { useToast } from '@/composables/useToast'
import { setCharacterStoreToast } from '@/modules/character'
import { setShopStoreToast } from '@/modules/shop'
import { setQuestStoreToast } from '@/modules/quest'
import { setupRuntimeCacheInvalidation } from '@/services/RuntimeCacheService'
import './styles/popup.less'
import './styles/animations.less'
import './styles/icon-gradients.less'
import 'vue-virtual-scroller/dist/vue-virtual-scroller.css'

/**
 * 注册 window 级全局错误监听（与 Vue 应用实例无关的两层兜底）
 *
 * P15-1013 修复：原实现把这三层兜底全部放在 createApp 之后、且整体位于
 * await db.open() 与数据初始化之后才注册。数据库打开/初始化阶段发生的
 * 未捕获 Promise 拒绝或脚本错误会因监听器尚未注册而完全丢失。
 * 现将与 app 无关的两层监听拆分到此函数，在 initApp 最开头（db.open 之前）
 * 注册；errorReporter 无外部依赖，挂载前调用安全（db.open 的 catch 已在调用）。
 *
 * 兜底范围：
 * 1. 未处理的 Promise 拒绝（unhandledrejection）
 * 2. 脚本运行时错误（window.onerror）
 */
function setupWindowErrorListeners(): void {
  // 1. 未处理的 Promise 拒绝
  window.addEventListener('unhandledrejection', (event) => {
    errorReporter.report(event.reason, 'unhandledrejection');
  });

  // 2. 脚本运行时错误（忽略资源加载错误，event.error 为 null 时）
  window.addEventListener('error', (event) => {
    if (event.error) {
      errorReporter.report(event.error, 'window.onerror', {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    }
  });
}

/**
 * 注册 Vue 应用级错误捕获（app.config.errorHandler）
 *
 * P15-1013 修复：window 级监听已前移至 setupWindowErrorListeners，
 * 此处仅保留必须依赖应用实例的 Vue 组件内错误捕获，
 * 在 createApp 之后、mount 之前调用以捕获挂载过程中的错误。
 */
function setupGlobalErrorHandlers(app: ReturnType<typeof createApp>): void {
  // Vue 组件内错误
  app.config.errorHandler = (err, _instance, info) => {
    errorReporter.report(err, 'vue', { info });
  };
}

/**
 * 注入 Store 层 toast 回调（P17-018 / P17-028）
 *
 * character/shop/quest Store 的用户提示经回调注入（ARCH-2 模式）而非静态引用 useToast，
 * 切断 modules ↔ composables 目录级值导入互指环。应用入口是允许同时引用 UI 反馈层
 * 与各模块的装配点；注入函数不捕获角色态，一次性注入即可，无需随角色切换重置。
 * （audio 服务的 toast 注入随其动态 import 在 initApp 内完成，见 P3-141 口径）
 */
function setupStoreToastInjections(): void {
  setCharacterStoreToast((options) => useToast().show(options))
  setShopStoreToast((options) => useToast().show(options))
  setQuestStoreToast((options) => useToast().show(options))
}

/**
 * 以原生 DOM 展示启动失败提示（不依赖 Vue 挂载）
 *
 * P15-1013 修复：数据库打开失败会直接 throw、应用不挂载，
 * 页面上原本只剩空白 #app 容器，用户完全无感知。
 * 这里用最简 DOM 写入中文提示，引导用户刷新重试。
 */
function showStartupFailureNotice(message: string): void {
  const appEl = document.getElementById('app');
  if (!appEl) {
    return;
  }
  appEl.textContent = message;
}

/**
 * 初始化并启动应用
 *
 * 启动时序：先打开数据库，完成游戏数据初始化，再挂载 Vue 应用。
 * P3-127 修复：数据初始化移至 mount 之前完成，统一由 main.ts 负责，
 * App.vue 不再重复调用 initializeData，避免并发重复初始化。
 * 注意：数据初始化完成前不挂载应用，App 挂载后可直接初始化各模块 Store。
 */
async function initApp() {
  // P15-1013 修复：window 级错误兜底必须在任何异步初始化（db.open / 数据初始化）
  // 之前注册，否则启动阶段的未捕获异常与 Promise 拒绝会因监听器缺失而丢失
  setupWindowErrorListeners()

  // 先打开数据库（IndexedDB 打开很快），确保后续初始化与 Store 读取可用
  try {
    await db.open()
  } catch (error) {
    console.error('数据库打开失败，请刷新页面重试:', error)
    errorReporter.report(error, 'manual', { context: '数据库打开失败，应用无法启动' })
    // P15-1013 修复：应用不会挂载，用原生 DOM 给出可见的中文提示，避免空白页无感知
    showStartupFailureNotice('数据库初始化失败，请刷新页面重试')
    // 数据库是应用核心依赖，打开失败则无法正常运作，阻止后续挂载避免用户进入损坏状态
    throw error
  }

  // P3-127 修复：数据初始化移至 mount 之前完成，统一由 main.ts 负责，
  // App.vue 不再重复调用 initializeData（原 App.vue onMounted 中的调用已移除）。
  // 先完成数据初始化再挂载，确保 App 挂载时 baseStore/characterStore 可读到完整数据。
  try {
    await dataInitializer.initializeData()
  } catch (error) {
    console.error('游戏数据初始化失败，请刷新页面重试:', error)
    errorReporter.report(error, 'manual', { context: '游戏数据初始化失败' })
  }

  // 创建并挂载 Vue 应用（数据已就绪，App 挂载后可直接初始化各模块 Store）
  // P17-018：Store 层 toast 回调在应用装配点一次性注入
  setupStoreToastInjections()
  const app = createApp(App)
  const pinia = createPinia()

  app.use(pinia)
  // P18-014：装配「全量改写落库 → 运行时配置缓存失效重建」收口（导入 / 迁移 / 修复共用同一信号）。
  // 必须在 app.use(pinia) 之后：监听回调内要 useInventoryStore() 重建物品模板缓存。
  setupRuntimeCacheInvalidation()
  app.use(MotionPlugin)
  app.use(VueVirtualScroller)

  // 注册全局错误捕获（mount 前注册，捕获挂载过程中的错误）
  setupGlobalErrorHandlers(app)

  app.mount('#app')

  // 挂载开发控制台命令到 window.cmd
  initConsole()

  // P3-141：音频服务延迟到首次用户交互时动态加载
  // Tone.js（gzip 后约 50KB+）非首屏必需，AudioContext 也必须等用户交互才能启动，
  // 改为动态 import 后首屏不再下载/解析 Tone，TTI 显著提升。
  setupLazyAudioInit()
}

/**
 * 延迟初始化音频服务
 *
 * 监听首次 pointerdown / keydown 事件，动态 import 音频模块并调用 init()。
 * 使用一次性监听器（{ once: true }），避免重复加载。失败时静默降级，
 * 不影响游戏核心逻辑（音频非核心路径）。
 */
function setupLazyAudioInit(): void {
  // P9-094 修复：限制重试次数，防止初始化失败后事件监听器无限累积
  let retryCount = 0;
  const MAX_RETRIES = 3;

  const startAudio = async () => {
    try {
      // P3-141：直接动态 import service.ts，避免通过 @/modules/audio 入口
      // （入口已不再 export audioService，避免静态引用拉入 Tone.js）
      const { audioService, setAudioServiceToast } = await import('@/modules/audio/service')
      // P17-028：audio 服务层 toast 回调注入（与 setupStoreToastInjections 同口径）
      setAudioServiceToast((options) => useToast().show(options))
      await audioService.init()
    } catch (error) {
      // 音频失败不阻断游戏，仅记录
      errorReporter.report(error, 'manual', { context: '音频服务延迟初始化失败' })
      // P9-094 修复：限制重试次数，超过 MAX_RETRIES 后不再注册监听器
      if (retryCount < MAX_RETRIES) {
        retryCount++
        window.addEventListener('pointerdown', startAudio, { once: true })
        window.addEventListener('keydown', startAudio, { once: true })
      }
    }
  }

  // 浏览器 AudioContext 必须由用户手势触发，监听首次交互
  window.addEventListener('pointerdown', startAudio, { once: true })
  window.addEventListener('keydown', startAudio, { once: true })
}

initApp()
