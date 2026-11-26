/**
 * @fileoverview 探索收益归属代理层（N2 探索协作）
 * @description 联机副本里「谁踩的格子」与「谁执行结算」不是同一个人：网格与规则在房主侧，
 *              陷阱伤害与宝箱物品必须落在触发者的档上。本文件提供一个**作用域内替换**
 *              收益去向的收口点：`withExplorationRewardSink` 包住一次结算，
 *              期间 `events.ts` 通过上下文拿到的 `characterStore` / `inventoryStore`
 *              变成记录代理，产出交给调用方（net 侧）决定落到谁身上。
 *
 *              设计取舍：
 *              - **零侵入单机路径**：不设代理时 `resolveExplorationRewardStores` 原样返回
 *                真实 Store，单人探索的行为与数值一字不变；
 *              - **只代理发奖面**：代理只实现 `events.ts` 实际用到的成员，死亡处理
 *                （`handleDeath`）、落库等仍走真实 Store —— 队友在探索中被打死由队友本机处理。
 * @module exploration
 */
import type { useCharacterStore } from '@/modules/character';
import type { useInventoryStore } from '@/modules/inventory';

/** 收益记录代理需要实现的成员（即 `events.ts` 实际用到的全部面） */
export interface ExplorationRewardSink {
  // 处理器一律 `await` 这些调用，因此允许返回任意被 await 后丢弃的值
  // （真实 Store 的 `receiveHeal` 返回恢复量，代理不必复刻返回口径）
  gainExp(amount: number): void | Promise<unknown>;
  gainGold(amount: number): void | Promise<unknown>;
  takeDamage(amount: number): void | Promise<unknown>;
  receiveHeal(amount: number): void | Promise<unknown>;
  changeMp(amount: number): void | Promise<unknown>;
  /** 与 `inventoryStore.addItem` 同语义：返回实际入包件数 */
  addItem(itemId: string, count: number): number;
  /** 与 `inventoryStore.getItemInfo` 同语义（处理器只用得到 name） */
  getItemInfo(itemId: string): { name: string } | null;
  /** 只读探针：营地「已满则不结算」与陷阱减伤判据用 */
  hp: number;
  maxHp: number;
  mana: number;
  maxMana: number;
  /** 是否已选坐骑档位（陷阱减伤） */
  mounted: boolean;
}

type CharacterStore = ReturnType<typeof useCharacterStore>;
type InventoryStore = ReturnType<typeof useInventoryStore>;

/** 当前生效的收益代理（null = 走真实 Store，即单机路径） */
let activeSink: ExplorationRewardSink | null = null;

/** 取当前生效的收益代理（net 侧在结算窗口外读取账本时用） */
export function getExplorationRewardSink(): ExplorationRewardSink | null {
  return activeSink;
}

/**
 * 在指定收益代理的作用域内执行一次结算
 *
 * 用 `try/finally` 语义保证异常路径也会复位代理（嵌套时恢复外层代理，
 * 不吞异常：探索侧的落库失败等异常按原语义向上抛）。
 */
export async function withExplorationRewardSink<T>(
  sink: ExplorationRewardSink,
  run: () => Promise<T>
): Promise<T> {
  const previous = activeSink;
  activeSink = sink;
  try {
    return await run();
  } finally {
    activeSink = previous;
  }
}

/**
 * 构造事件上下文用的 Store 视图
 *
 * 代理只需实现 `events.ts` 用到的成员，因此这里做一次**受控的**结构断言：
 * 断言点集中在此文件，探索处理器内部保持对真实 Store 的正常类型使用。
 */
export function resolveExplorationRewardStores(base: {
  characterStore: CharacterStore;
  inventoryStore: InventoryStore;
}): { characterStore: CharacterStore; inventoryStore: InventoryStore } {
  const sink = activeSink;
  if (!sink) return base;

  const characterView = {
    get hp() {
      return sink.hp;
    },
    get maxHp() {
      return sink.maxHp;
    },
    get mana() {
      return sink.mana;
    },
    get maxMana() {
      return sink.maxMana;
    },
    // 陷阱减伤只读这一项：把坐骑布尔位还原成「已选档位」的形状
    get character() {
      return { mountChoices: sink.mounted ? (['mount'] as unknown as never[]) : [] };
    },
    gainExp: (amount: number) => Promise.resolve(sink.gainExp(amount)),
    gainGold: (amount: number) => Promise.resolve(sink.gainGold(amount)),
    takeDamage: (amount: number) => Promise.resolve(sink.takeDamage(amount)),
    receiveHeal: (amount: number) => Promise.resolve(sink.receiveHeal(amount)),
    changeMp: (amount: number) => Promise.resolve(sink.changeMp(amount))
  } as unknown as CharacterStore;

  const inventoryView = {
    addItem: (itemId: string, count: number) => sink.addItem(itemId, count),
    getItemInfo: (itemId: string) => sink.getItemInfo(itemId)
  } as unknown as InventoryStore;

  return { characterStore: characterView, inventoryStore: inventoryView };
}
