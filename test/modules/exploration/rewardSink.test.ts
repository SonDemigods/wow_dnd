/**
 * @fileoverview 探索收益归属代理层（exploration/rewardSink.ts）单元测试
 *
 * 覆盖范围：
 * 1. 单机路径零回归：不设代理时 `resolveExplorationRewardStores` **原样返回入参对象**
 *    （同一对象引用，探索处理器拿到的仍是真实 Store）
 * 2. `getExplorationRewardSink` 在作用域内 / 作用域外 / 嵌套内层的取值
 * 3. `withExplorationRewardSink` 的代理复位：正常返回、嵌套恢复外层、`run` 抛异常也复位
 * 4. 代理视图对 `events.ts` 实际用到的每个成员的转发与参数口径
 *    （`gainExp` / `gainGold` / `takeDamage` / `receiveHeal` / `changeMp` / `addItem` / `getItemInfo`）
 * 5. 只读探针 `hp` / `maxHp` / `mana` / `maxMana` 取值随代理走
 * 6. `mounted` 布尔位还原成 `character.mountChoices` 形状（事件侧用 `.some(c => c !== null)` 判定）
 * 7. `addItem` 实际入包件数透传、`getItemInfo` 的 null 透传（不得伪造成 `{ name }`）
 *
 * 无外部依赖：代理层不 import 运行时 Store 实现（只有类型引用），因此无需 Pinia 与数据库替身。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  getExplorationRewardSink,
  resolveExplorationRewardStores,
  withExplorationRewardSink
} from '@/modules/exploration/rewardSink';
import type { ExplorationRewardSink } from '@/modules/exploration/rewardSink';
import type { useCharacterStore } from '@/modules/character';
import type { useInventoryStore } from '@/modules/inventory';

type CharacterStore = ReturnType<typeof useCharacterStore>;
type InventoryStore = ReturnType<typeof useInventoryStore>;

/** 代理层用到的 Store 面由测试只提供占位对象：本文件只验证「转发与恒等」，不验证真实 Store 行为 */
function makeBaseStores(): { characterStore: CharacterStore; inventoryStore: InventoryStore } {
  return {
    characterStore: { label: '真实角色面板' } as unknown as CharacterStore,
    inventoryStore: { label: '真实背包' } as unknown as InventoryStore
  };
}

/** 收益代理替身：返回 sink 与其 spy 集合，便于断言「调对了方法 + 参数」 */
function makeSink(overrides: Partial<ExplorationRewardSink> = {}) {
  const spies = {
    gainExp: vi.fn((_amount: number): void => undefined),
    gainGold: vi.fn((_amount: number): void => undefined),
    takeDamage: vi.fn((_amount: number): void => undefined),
    receiveHeal: vi.fn((_amount: number): void => undefined),
    changeMp: vi.fn((_amount: number): void => undefined),
    addItem: vi.fn((_itemId: string, count: number): number => count),
    getItemInfo: vi.fn((itemId: string): { name: string } | null => ({ name: `物品-${itemId}` }))
  };
  const sink: ExplorationRewardSink = {
    ...spies,
    hp: 30,
    maxHp: 50,
    mana: 10,
    maxMana: 80,
    mounted: false,
    ...overrides
  };
  return { sink, spies };
}

describe('exploration/rewardSink 单机路径', () => {
  it('没有代理时原样返回入参对象（同一引用）', () => {
    const base = makeBaseStores();

    const resolved = resolveExplorationRewardStores(base);

    expect(resolved).toBe(base);
    expect(resolved.characterStore).toBe(base.characterStore);
    expect(resolved.inventoryStore).toBe(base.inventoryStore);
  });

  it('没有代理时读取代理为空', () => {
    expect(getExplorationRewardSink()).toBeNull();
  });

  it('作用域结束后再解析 Store 又回到真实 Store', async () => {
    const base = makeBaseStores();
    const { sink } = makeSink();
    const inside = await withExplorationRewardSink(sink, async () => resolveExplorationRewardStores(base));
    expect(inside).not.toBe(base);

    const after = resolveExplorationRewardStores(base);

    expect(after).toBe(base);
    expect(getExplorationRewardSink()).toBeNull();
  });
});

describe('exploration/rewardSink 作用域', () => {
  it('作用域内读到当前代理，结束后复位为无代理', async () => {
    const { sink } = makeSink();
    const seen: Array<ExplorationRewardSink | null> = [];

    const result = await withExplorationRewardSink(sink, async () => {
      seen.push(getExplorationRewardSink());
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(seen).toEqual([sink]);
    expect(getExplorationRewardSink()).toBeNull();
  });

  it('嵌套作用域结束后恢复外层代理而非清空', async () => {
    const outer = makeSink();
    const inner = makeSink();
    const seen: Array<ExplorationRewardSink | null> = [];

    await withExplorationRewardSink(outer.sink, async () => {
      seen.push(getExplorationRewardSink());
      await withExplorationRewardSink(inner.sink, async () => {
        seen.push(getExplorationRewardSink());
      });
      seen.push(getExplorationRewardSink());
    });

    expect(seen).toEqual([outer.sink, inner.sink, outer.sink]);
    expect(getExplorationRewardSink()).toBeNull();
  });

  it('结算抛异常时代理同样复位且不吞异常', async () => {
    const { sink, spies } = makeSink();

    await expect(
      withExplorationRewardSink(sink, async () => {
        await spies.gainExp(50);
        throw new Error('探索落库失败');
      })
    ).rejects.toThrow('探索落库失败');

    expect(getExplorationRewardSink()).toBeNull();
  });

  it('嵌套内层抛异常时恢复外层代理', async () => {
    const outer = makeSink();
    const inner = makeSink();

    await withExplorationRewardSink(outer.sink, async () => {
      await expect(
        withExplorationRewardSink(inner.sink, async () => {
          throw new Error('内层失败');
        })
      ).rejects.toThrow('内层失败');

      expect(getExplorationRewardSink()).toBe(outer.sink);
    });

    expect(getExplorationRewardSink()).toBeNull();
  });
});

describe('exploration/rewardSink 角色面板代理', () => {
  it('五个收益方法逐个转发给代理并带上原始数值', async () => {
    const { sink, spies } = makeSink();
    const base = makeBaseStores();

    const view = await withExplorationRewardSink(sink, async () => {
      const stores = resolveExplorationRewardStores(base);
      await stores.characterStore.gainExp(120);
      await stores.characterStore.gainGold(45);
      await stores.characterStore.takeDamage(18);
      await stores.characterStore.receiveHeal(25);
      await stores.characterStore.changeMp(10);
      return stores;
    });

    expect(view.characterStore).not.toBe(base.characterStore);
    expect(spies.gainExp).toHaveBeenCalledTimes(1);
    expect(spies.gainExp).toHaveBeenCalledWith(120);
    expect(spies.gainGold).toHaveBeenCalledWith(45);
    expect(spies.takeDamage).toHaveBeenCalledWith(18);
    expect(spies.receiveHeal).toHaveBeenCalledWith(25);
    expect(spies.changeMp).toHaveBeenCalledWith(10);
  });

  it('代理方法返回 Promise 时视图仍可被 await（处理器一律 await）', async () => {
    const gainExp = vi.fn(async (): Promise<boolean> => true);
    const { sink } = makeSink({ gainExp });
    const base = makeBaseStores();

    const resolved = await withExplorationRewardSink(sink, async () => {
      const { characterStore } = resolveExplorationRewardStores(base);
      return characterStore.gainExp(1);
    });

    expect(gainExp).toHaveBeenCalledWith(1);
    expect(resolved).toBe(true);
  });

  it('血蓝探针取代理记录的数值', async () => {
    const { sink } = makeSink({ hp: 7, maxHp: 91, mana: 3, maxMana: 44 });
    const base = makeBaseStores();

    const probes = await withExplorationRewardSink(sink, async () => {
      const { characterStore } = resolveExplorationRewardStores(base);
      return {
        hp: characterStore.hp,
        maxHp: characterStore.maxHp,
        mana: characterStore.mana,
        maxMana: characterStore.maxMana
      };
    });

    expect(probes).toEqual({ hp: 7, maxHp: 91, mana: 3, maxMana: 44 });
  });

  it('血蓝探针按读取时取值，代理数值变化后立刻可见', async () => {
    const { sink } = makeSink({ hp: 40 });
    const base = makeBaseStores();

    const view = await withExplorationRewardSink(sink, async () => resolveExplorationRewardStores(base).characterStore);
    const before = view.hp;
    sink.hp = 12;
    const after = view.hp;

    expect(before).toBe(40);
    expect(after).toBe(12);
  });

  it('已选坐骑时还原为非空 mountChoices（事件侧据此判定减伤）', async () => {
    const { sink } = makeSink({ mounted: true });
    const base = makeBaseStores();

    const choices = await withExplorationRewardSink(sink, async () => {
      const { characterStore } = resolveExplorationRewardStores(base);
      return characterStore.character?.mountChoices ?? [];
    });

    expect(choices.length).toBeGreaterThan(0);
    expect(choices.some(c => c !== null)).toBe(true);
  });

  it('未选坐骑时还原为空 mountChoices', async () => {
    const { sink } = makeSink({ mounted: false });
    const base = makeBaseStores();

    const choices = await withExplorationRewardSink(sink, async () => {
      const { characterStore } = resolveExplorationRewardStores(base);
      return characterStore.character?.mountChoices ?? [];
    });

    expect(choices).toEqual([]);
    expect(choices.some(c => c !== null)).toBe(false);
  });
});

describe('exploration/rewardSink 背包代理', () => {
  it('addItem 转发物品与数量并透传实际入包件数', async () => {
    const { sink, spies } = makeSink();
    spies.addItem.mockReturnValue(2);
    const base = makeBaseStores();

    const added = await withExplorationRewardSink(sink, async () => {
      const { inventoryStore } = resolveExplorationRewardStores(base);
      return inventoryStore.addItem('potion', 5);
    });

    expect(spies.addItem).toHaveBeenCalledWith('potion', 5);
    expect(added).toBe(2);
  });

  it('getItemInfo 转发查询并透出名称', async () => {
    const { sink, spies } = makeSink();
    const base = makeBaseStores();

    const info = await withExplorationRewardSink(sink, async () => {
      const { inventoryStore } = resolveExplorationRewardStores(base);
      return inventoryStore.getItemInfo('sword');
    });

    expect(spies.getItemInfo).toHaveBeenCalledWith('sword');
    expect(info?.name).toBe('物品-sword');
  });

  it('代理查不到物品时返回 null 而不是空对象', async () => {
    const { sink, spies } = makeSink();
    spies.getItemInfo.mockReturnValue(null);
    const base = makeBaseStores();

    const info = await withExplorationRewardSink(sink, async () => {
      const { inventoryStore } = resolveExplorationRewardStores(base);
      return inventoryStore.getItemInfo('missing-item');
    });

    expect(info).toBeNull();
  });

  it('背包视图只暴露代理面，不共享真实 Store 引用', async () => {
    const { sink } = makeSink();
    const base = makeBaseStores();

    const resolved = await withExplorationRewardSink(sink, async () => resolveExplorationRewardStores(base));

    expect(resolved).not.toBe(base);
    expect(resolved.inventoryStore).not.toBe(base.inventoryStore);
    expect(resolved.characterStore).not.toBe(base.characterStore);
  });
});
