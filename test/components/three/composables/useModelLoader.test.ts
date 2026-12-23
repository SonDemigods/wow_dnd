/**
 * @fileoverview 模型加载与缓存测试（3D 化改造 D0）
 * @description 覆盖 LRU 逐出、命中统计、同配方合流与共享加载器生命周期。
 *   这些是"同屏 100 个同类怪物也只有一份 Group"的直接保证，属性能命门。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as THREE from 'three';
import {
  MODEL_CACHE_CAPACITY,
  createModelCache,
  disposeSharedModelLoader,
  getSharedModelLoader,
  recipeKey,
} from '@/components/three/composables/useModelLoader';
import { resolveModel } from '@/components/three/registry/ModelRegistry';

// BUG-006：钉住"加载失败必须可观测"。只替换 GLTFLoader 的 loadAsync 行为，DRACOLoader 仍走真实实现。
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    setDRACOLoader(): void { /* noop */ }
    loadAsync(): Promise<never> { return Promise.reject(new Error('404 Not Found')); }
  },
}));
vi.mock('@/utils/errorReport', () => ({ errorReporter: { report: vi.fn() } }));

describe('createModelCache LRU 语义', () => {
  it('超容量逐出最久未使用项并计入 evictions', () => {
    const cache = createModelCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.keys()).toEqual(['b', 'c']);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.stats().evictions).toBe(1);
  });

  it('命中会把键提到最近使用位，从而改变逐出顺序', () => {
    const cache = createModelCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a');
    cache.set('c', 3);
    expect(cache.keys()).toEqual(['a', 'c']);
    expect(cache.get('b')).toBeUndefined();
  });

  it('has 不改变 LRU 顺序（供去重判定，不污染热度）', () => {
    const cache = createModelCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.has('a');
    cache.set('c', 3);
    expect(cache.get('a')).toBeUndefined();
  });

  it('命中与未命中分别计数', () => {
    const cache = createModelCache<number>(4);
    cache.set('a', 1);
    cache.get('a');
    cache.get('miss');
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1, size: 1 });
  });

  it('重复写入同键覆盖值且不膨胀容量', () => {
    const cache = createModelCache<number>(2);
    cache.set('a', 1);
    cache.set('a', 2);
    expect(cache.get('a')).toBe(2);
    expect(cache.keys()).toEqual(['a']);
  });

  it('remove 返回被删值，clear 对每个驻留值回调 onEvict', () => {
    const evicted: string[] = [];
    const cache = createModelCache<number>(5, key => evicted.push(key));
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.remove('a')).toBe(1);
    expect(cache.remove('a')).toBeUndefined();
    cache.clear();
    expect(evicted).toEqual(['a', 'b']);
    expect(cache.stats().size).toBe(0);
  });

  it('容量小于 1 时收敛为 1（防御非法配置把缓存清空）', () => {
    const cache = createModelCache<number>(0);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.stats().size).toBe(1);
    expect(cache.get('b')).toBe(2);
  });
});

describe('recipeKey 配方指纹', () => {
  it('同原型同调色板同缩放视为同一模型', () => {
    const a = resolveModel('monster', 'mob_gray_wolf').entry;
    const b = resolveModel('monster', 'mob_gray_wolf').entry;
    expect(recipeKey(a)).toBe(recipeKey(b));
  });

  it('调色板或缩放不同即视为不同模型', () => {
    const base = resolveModel('monster', 'mob_gray_wolf').entry;
    const recolored = { ...base, recipe: { ...base.recipe, palette: { ...base.recipe.palette, body: '#010203' } } };
    const rescaled = { ...base, scale: 2 };
    expect(recipeKey(base)).not.toBe(recipeKey(recolored));
    expect(recipeKey(base)).not.toBe(recipeKey(rescaled));
  });

  it('glb 条目按路径取指纹（与程序化条目命名空间隔离）', () => {
    const entry = { ...resolveModel('monster', 'mob_boar').entry, path: '/assets/models/monsters/boar.glb' };
    expect(recipeKey(entry)).toBe('glb:/assets/models/monsters/boar.glb');
  });
});

describe('共享模型加载器', () => {
  beforeEach(() => {
    disposeSharedModelLoader();
  });

  it('同一实例（三份 Canvas 共用一份缓存）', () => {
    expect(getSharedModelLoader()).toBe(getSharedModelLoader());
  });

  it('同配方两次 acquire 得到独立副本但共享几何与材质', () => {
    const loader = getSharedModelLoader();
    const entry = resolveModel('monster', 'mob_ogre').entry;
    const first = loader.acquire(entry);
    const second = loader.acquire(entry);
    expect(first).not.toBe(second);
    expect(first.children).toHaveLength(second.children.length);
    const firstMesh = first.children[0] as THREE.Mesh;
    const secondMesh = second.children[0] as THREE.Mesh;
    expect(firstMesh.geometry).toBe(secondMesh.geometry);
    expect(firstMesh.material).toBe(secondMesh.material);
  });

  it('副本互不影响：移动其中一个不会把另一个从场景中摘走', () => {
    const loader = getSharedModelLoader();
    const entry = resolveModel('pet', 'wolf').entry;
    const hostA = new THREE.Group();
    const hostB = new THREE.Group();
    const a = loader.acquire(entry);
    const b = loader.acquire(entry);
    hostA.add(a);
    hostB.add(b);
    expect(hostA.children).toHaveLength(1);
    expect(hostB.children).toHaveLength(1);
    a.position.set(5, 0, 5);
    expect(b.position.x).toBe(0);
  });

  it('模板按配方复用（同指纹只建一次，命中计入缓存）', () => {
    const loader = getSharedModelLoader();
    const entry = resolveModel('monster', 'mob_tiger').entry;
    const first = loader.template(entry);
    expect(loader.template(entry)).toBe(first);
    expect(loader.stats().hits).toBe(1);
  });

  it('缩放条目按比例落到 Group 上', () => {
    const loader = getSharedModelLoader();
    const group = loader.acquire(resolveModel('monster', 'mob_imp').entry);
    expect(group.scale.x).toBeCloseTo(0.42);
  });

  it('preload 对程序化条目即刻完成并填充缓存', async () => {
    const loader = getSharedModelLoader();
    const entries = ['mob_gnoll', 'mob_kobold', 'boss_lich'].map(id => resolveModel('monster', id).entry);
    await loader.preload(entries);
    expect(loader.stats().size).toBeGreaterThanOrEqual(entries.length);
  });

  it('容量上限取设计预算值', () => {
    expect(MODEL_CACHE_CAPACITY).toBeGreaterThan(50);
  });

  it('dispose 后再次获取会拿到全新实例', () => {
    const first = getSharedModelLoader();
    first.acquire(resolveModel('monster', 'mob_tiger').entry);
    disposeSharedModelLoader();
    expect(getSharedModelLoader()).not.toBe(first);
  });
});


describe('预载失败的可观测性（BUG-006）', () => {
  it('glb 加载失败时上报 errorReporter、并退回程序化配方而不是抛给调用方', async () => {
    disposeSharedModelLoader();
    const { errorReporter } = await import('@/utils/errorReport');
    const loader = getSharedModelLoader();
    const entry = { ...resolveModel('monster', 'mob_not_registered').entry, path: '/models/missing.glb' };

    await expect(loader.preload([entry])).resolves.toBeUndefined();

    expect(vi.mocked(errorReporter.report)).toHaveBeenCalledTimes(1);
    const [err, source, context] = vi.mocked(errorReporter.report).mock.calls[0];
    expect(String(err)).toContain('404');
    expect(source).toBe('manual');
    expect(JSON.stringify(context)).toContain('missing.glb');
    // 退回程序化配方后仍可取到可挂载副本
    const group = loader.template(entry);
    expect(group).toBeInstanceOf(THREE.Group);
    expect(group.children.length).toBeGreaterThan(0);
    disposeSharedModelLoader();
  });
});
