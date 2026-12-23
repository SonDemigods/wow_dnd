/**
 * @fileoverview 模型加载与缓存
 * @description 3D 化改造 D0：为 3D 层提供「同配方去重 + LRU 逐出 + 同路径并发合流」的模型获取入口。
 *
 *   两类来源共用同一套缓存语义：
 *   - 程序化配方（当前全部条目）：命中即复用已构建的 `THREE.Group`，未命中现搭；
 *   - glb 资产（`ModelEntry.path` 预留位）：同一路径的并发请求合流为一次网络 + 一次解析，
 *     避免同屏多个同类怪物各发一次请求。
 *
 *   `createModelCache` 是纯数据结构，可脱离 three 与 DOM 直接单测。
 * @module components/three/composables/useModelLoader
 */

import { onScopeDispose } from 'vue';
import * as THREE from 'three';
import { buildProceduralModel, clearProceduralCaches } from '../primitives/buildProceduralModel';
import { errorReporter } from '@/utils/errorReport';
import type { ModelEntry } from '../registry/model-types';

/** LRU 缓存运行指标 */
export interface ModelCacheStats {
  /** 命中次数 */
  hits: number;
  /** 未命中次数 */
  misses: number;
  /** 因容量上限被逐出的条目数 */
  evictions: number;
  /** 当前驻留条目数 */
  size: number;
}

/** LRU 缓存句柄 */
export interface ModelCache<T> {
  /** 取值（命中会把该键提到最近使用位） */
  get(key: string): T | undefined;
  /** 写入（超容量逐出最久未使用项） */
  set(key: string, value: T): void;
  /** 是否存在（不影响 LRU 顺序，供去重判定） */
  has(key: string): boolean;
  /** 删除并返回被删值 */
  remove(key: string): T | undefined;
  /** 清空（`onEvict` 会对每个驻留值回调一次） */
  clear(): void;
  /** 当前键序列（按最近使用排序，末尾最新） */
  keys(): string[];
  /** 指标快照 */
  stats(): ModelCacheStats;
}

/**
 * 创建 LRU 缓存
 *
 * 用 Map 的插入顺序充当访问顺序：命中时先 delete 再 set，把键顶到队尾，
 * 容量满时 `keys()[0]` 即最久未使用项。比手写双向链表更省，且足够快。
 */
export function createModelCache<T>(capacity: number, onEvict?: (key: string, value: T) => void): ModelCache<T> {
  const store = new Map<string, T>();
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  const limit = Math.max(1, Math.floor(capacity));

  return {
    get(key) {
      if (!store.has(key)) {
        misses++;
        return undefined;
      }
      const value = store.get(key) as T;
      store.delete(key);
      store.set(key, value);
      hits++;
      return value;
    },
    set(key, value) {
      if (store.has(key)) store.delete(key);
      store.set(key, value);
      while (store.size > limit) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        const removed = store.get(oldest) as T;
        store.delete(oldest);
        evictions++;
        onEvict?.(oldest, removed);
      }
    },
    has(key) {
      return store.has(key);
    },
    remove(key) {
      if (!store.has(key)) return undefined;
      const value = store.get(key) as T;
      store.delete(key);
      // 显式移除同样要触发释放回调，否则调用方以为"删掉了"却漏了资源回收
      onEvict?.(key, value);
      return value;
    },
    clear() {
      for (const [key, value] of store) onEvict?.(key, value);
      store.clear();
    },
    keys() {
      return [...store.keys()];
    },
    stats() {
      return { hits, misses, evictions, size: store.size };
    },
  };
}

/** 配方指纹：同原型 + 同调色板 + 同缩放视为同一模型（跨角色复用同一份 Group） */
export function recipeKey(entry: ModelEntry): string {
  if (entry.path) return `glb:${entry.path}`;
  const p = entry.recipe.palette;
  return [
    'proc',
    entry.recipe.archetype,
    p.body,
    p.secondary,
    p.accent,
    p.emissive ?? '-',
    entry.scale ?? 1,
  ].join('|');
}

/** glb 加载器缓存（仅在有 path 条目时才会被动态引入，零静态成本） */
let gltfLoaderPromise: Promise<THREE.Loader<unknown>> | null = null;

/** 懒加载 GLTF 解析器（Draco 解码器随包本地化，禁 CDN 运行依赖） */
async function loadGltfLoader(dracoDecoderPath: string): Promise<THREE.Loader<unknown>> {
  if (!gltfLoaderPromise) {
    gltfLoaderPromise = import('three/examples/jsm/loaders/GLTFLoader.js').then(({ GLTFLoader }) => {
      const loader = new GLTFLoader();
      return import('three/examples/jsm/loaders/DRACOLoader.js').then(({ DRACOLoader }) => {
        const draco = new DRACOLoader();
        draco.setDecoderPath(dracoDecoderPath);
        loader.setDRACOLoader(draco);
        return loader as unknown as THREE.Loader<unknown>;
      });
    }).catch(err => {
      gltfLoaderPromise = null;
      throw err;
    });
  }
  return gltfLoaderPromise;
}

/** 默认 LRU 容量（同屏同类模型共享一条，200 足够覆盖 10×10 网格 + 战斗舞台） */
export const MODEL_CACHE_CAPACITY = 200;

/** Draco 解码器随包路径（`vite.config` 的 dracoDecoderAssets 在 dev/build 两侧下发真实文件） */
export const DRACO_DECODER_PATH = '/assets/draco/';

/** 模型加载器句柄 */
export interface ModelLoaderHandle {
  /** 取一个可挂载的场景图（返回**副本**：几何与材质仍共享，但节点独立，可安全并挂多处） */
  acquire(entry: ModelEntry): THREE.Group;
  /** 取共享模板（用于测量高度 / 预编译，禁止直接挂进场景） */
  template(entry: ModelEntry): THREE.Group;
  /** 预载（glb 条目走网络并合流，程序化条目立即 resolve） */
  preload(entries: readonly ModelEntry[]): Promise<void>;
  /** 指标快照 */
  stats(): ModelCacheStats;
  /** 释放全部缓存与 three 侧共享资源 */
  dispose(): void;
}

/**
 * 模块级共享加载器
 *
 * 探索场景、战斗舞台、图鉴预览窗共用一份模型缓存，避免同一怪物在三个 Canvas 里
 * 各建一份 Group。因此生命周期不绑组件，由 `disposeSharedModelLoader()` 统一回收
 * （App 卸载 / 单测收尾）。
 */
let sharedHandle: ModelLoaderHandle | null = null;

/** 取（并按需创建）共享加载器 */
export function getSharedModelLoader(): ModelLoaderHandle {
  if (sharedHandle) return sharedHandle;

  const inflight = new Map<string, Promise<void>>();
  const cache = createModelCache<THREE.Group>(MODEL_CACHE_CAPACITY);

  function build(entry: ModelEntry): THREE.Group {
    const group = buildProceduralModel(entry.recipe);
    if (entry.scale && entry.scale !== 1) group.scale.setScalar(entry.scale);
    if (entry.offsetY) group.position.y = entry.offsetY;
    return group;
  }

  function template(entry: ModelEntry): THREE.Group {
    const key = recipeKey(entry);
    const cached = cache.get(key);
    if (cached) return cached;
    const group = build(entry);
    cache.set(key, group);
    return group;
  }

  /**
   * 取可挂载副本
   *
   * three 的 Object3D 只能有一个父节点，同屏两只同种怪若共享同一 Group 会互相摘来摘去。
   * 因此这里返回 `clone()`：节点各自独立，而几何体与材质按引用共享（clone 不解拷 GPU 资源），
   * 所以"100 个实例只有一份几何/材质"的性能预算依然成立。
   */
  function acquire(entry: ModelEntry): THREE.Group {
    return template(entry).clone(true);
  }

  async function preloadOne(entry: ModelEntry): Promise<void> {
    const key = recipeKey(entry);
    if (cache.has(key)) return;
    if (!entry.path) {
      cache.set(key, build(entry));
      return;
    }
    const pending = inflight.get(key);
    if (pending) return pending;
    const task = (async () => {
      try {
        const loader = await loadGltfLoader(DRACO_DECODER_PATH);
        const result = await (loader as unknown as { loadAsync(url: string): Promise<{ scene: THREE.Group }> }).loadAsync(entry.path as string);
        const group = result.scene;
        if (entry.scale && entry.scale !== 1) group.scale.setScalar(entry.scale);
        cache.set(key, group);
      } catch (err) {
        // 资产缺失/解析失败退回程序化占位体，保证表现层不因单条资产挂掉；
        // 但必须可观测：静默回落会让"资产放进去了却不生效"永远查不到（Draco 解码器
        // 目录缺失时正是这条路径）。上报走统一 errorReporter，dev 下同时打红。
        console.error(`[3D] 模型 ${entry.path ?? entry.id} 加载失败，已退回程序化配方`, err);
        errorReporter.report(err, 'manual', {
          context: '3D 模型资产加载失败，已退回程序化配方（检查 glb 路径与 /assets/draco/ 解码器）',
          modelId: entry.id,
          path: entry.path,
        });
        cache.set(key, build(entry));
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, task);
    return task;
  }

  sharedHandle = {
    acquire,
    template,
    async preload(entries) {
      await Promise.all(entries.map(preloadOne));
    },
    stats: () => cache.stats(),
    dispose() {
      cache.clear();
      inflight.clear();
      clearProceduralCaches();
      sharedHandle = null;
    },
  };
  return sharedHandle;
}

/** 释放共享加载器（App 卸载与单测收尾调用；下次 `getSharedModelLoader()` 会重建） */
export function disposeSharedModelLoader(): void {
  sharedHandle?.dispose();
  sharedHandle = null;
}

/** 组合式入口（作用域销毁时不释放共享缓存——三份 Canvas 共用，仅统计供调试） */
export function useModelLoader(): ModelLoaderHandle {
  const handle = getSharedModelLoader();
  onScopeDispose(() => {
    // 组件卸载只断引用，共享缓存留给其他 Canvas；全量释放在 App 卸载时统一做
    void handle.stats();
  });
  return handle;
}
