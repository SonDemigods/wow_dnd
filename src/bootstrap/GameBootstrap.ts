/**
 * @fileoverview 游戏初始化编排服务
 * @description 按正确顺序统一编排各模块 Store 的初始化与清理，消除探索模块隐式初始化其他 Store
 *              的跨层调用问题（EXP-5 修复）。各模块 init 仅负责自身状态加载，假设依赖已由本服务预先初始化。
 *              P17-018：本文件是应用装配层（composition root），从 services/ 迁出到 src/bootstrap/，
 *              使 services 只保留无状态收口服务，消除 services ↔ modules 目录级值导入互指环。
 * @module bootstrap
 */
import { useLogStore } from '@/modules/log';
import { useInventoryStore, setInventoryExternalCallbacks, clearInventoryExternalCallbacks } from '@/modules/inventory';
import { useEquipmentStore, setInventoryCallbacks, clearInventoryCallbacks } from '@/modules/equipment';
import { useSkillStore } from '@/modules/skill';
import { useMapStore } from '@/modules/map';
import { useExplorationStore } from '@/modules/exploration';
import { useQuestStore, setQuestExternalCallbacks, clearQuestExternalCallbacks, initEnemyNameMap } from '@/modules/quest';
import { useCombatStore } from '@/modules/combat';
import { usePetStore, getPetOwnerByClassId } from '@/modules/combat/pets';
import type { PetType } from '@/modules/combat/pets';
import { useAudioStore } from '@/modules/audio';
import { useTalentStore } from '@/modules/character/talents';
import { useCharacterStore } from '@/modules/character';
import { configCache } from '@/modules/config';
import { setBossCreateFn } from '@/modules/enemy';
import { bossDbService, createBossInstance } from '@/modules/boss';
import type { BossEnemyInstance } from '@/modules/boss';
// P9-077 修复：引入 setFormContext 为形态系统注入外部依赖
import { setFormContext, clearFormContext } from '@/modules/combat/forms/store';
// P9-061 修复：引入 errorReporter 用于部分失败时上报
import { errorReporter } from '@/utils/errorReport';

/**
 * 可释放资源接口
 *
 * 需要释放资源（如 EventBus 监听器、定时器、回调引用）的 Store 应实现此接口。
 * GameBootstrapService.dispose() 会统一调用实现了此接口的 Store 的 dispose 方法。
 *
 * 显式声明为 Disposable 的 Store 会被加入 dispose 列表，由 TypeScript 在编译期
 * 校验 dispose 方法签名，避免运行时才发现缺失（ARCH-8 修复：替代 as unknown as 断言）。
 *
 * Pinia setup store 通过结构类型实现：只要 Store 的返回对象包含 `dispose(): void` 方法，
 * 即自动满足此接口，无需 class 继承。
 */
export interface Disposable {
  /** 释放 Store 持有的资源（监听器、定时器、回调等） */
  dispose(): void;
}

/**
 * 游戏初始化编排服务
 *
 * 负责按依赖顺序初始化各模块 Store，确保：
 * - 基础模块（日志、背包）先于依赖它们的模块（探索、任务）初始化
 * - 角色切换时按逆序清理，避免状态残留与监听器累积
 *
 * P3-128 并行化：将原本串行的 7 步初始化按依赖关系重组为 4 层并行：
 * - Layer 1：log + inventory（互不依赖）
 * - Layer 1.5：注入所有回调（同步，需在 inventory 完成后、Layer 2 前）
 * - Layer 2：equipment + skill + map（互不依赖，仅 equipment 依赖 inventory 回调）
 * - Layer 3：exploration（依赖 log + map）
 * - Layer 4：quest（依赖 inventory + exploration）
 *
 * 性能收益：原 7 次 await 串行 → 4 层 await，理论上减少约 40% 初始化耗时
 * （以各 Store 平均 50ms IO 估算，原 350ms → 约 200ms）。
 */
export class GameBootstrapService {
  /**
   * 初始化指定角色的所有模块
   *
   * 初始化分层（P3-128 并行化）：
   * Layer 1: log + inventory 并行（互不依赖）
   * Layer 1.5: 注入所有回调（同步，inventory 完成后、Layer 2 前）
   * Layer 2: equipment + skill + map 并行（互不依赖）
   * Layer 3: exploration（依赖 log + map）
   * Layer 4: quest（依赖 inventory + exploration 回调）
   *
   * 在 Layer 1.5 注入的回调：
   * - setInventoryCallbacks：装备模块通过回调操作背包（A1/G1 修复 + DB-1/DB-2 flushPersist）
   * - setInventoryExternalCallbacks / setQuestExternalCallbacks：双向回调切断 inventory ↔ quest 循环依赖（ARCH-2 修复）
   * - setBossCreateFn：Boss 创建回调切断 enemy → boss 反向依赖（阶段四 + TS-2 修复）
   * - Store 层 toast 回调（setCharacterStoreToast / setShopStoreToast）由应用入口 main.ts
   *   一次性注入（P17-018：注入函数不捕获角色态，无需随角色切换重置）
   *
   * @param characterId - 角色 ID
   */
  async initialize(characterId: string): Promise<void> {
    // P9-061 修复：添加 try-catch，部分失败时上报 errorReporter 并清理已初始化状态
    try {
    // ==================== Layer 0：预加载配置缓存 ====================
    // 从 DB 加载天赋树/被动技能/套装定义/敌人名称到内存缓存，
    // 确保后续各 Store 的同步查询（computed/getter）能命中缓存。
    await Promise.all([
      configCache.loadAll(),
      initEnemyNameMap(),
    ]);

    // ==================== Layer 1：log + inventory 并行 ====================
    // log 被探索/战斗依赖；inventory 被装备/任务依赖；两者互不依赖
    const inventoryStore = useInventoryStore();
    await Promise.all([
      useLogStore().initialize(characterId),
      inventoryStore.initialize(characterId),
    ]);

    // ==================== Layer 1.5：注入所有回调（同步） ====================
    // 注入背包回调到装备模块（A1/G1 修复：回调注入替代 equipment → inventory 静态依赖）
    // DB-1/DB-2 修复：同时注入 flushPersist，供装备 persist 失败回滚时等待背包持久化完成
    setInventoryCallbacks(
      inventoryStore.addItem,
      inventoryStore.removeItem,
      inventoryStore.flushPersist,
      // C3：附魔装备按槽位/实例取出，itemId 在实例化后不唯一
      inventoryStore.removeItemByIndex,
      inventoryStore.removeItemByInstance,
    );

    // ARCH-2 修复：注入 inventory ↔ quest 双向回调以切断循环依赖
    // - quest 模块在 acceptQuest（计算 collect 初始进度）和 _grantQuestRewards（发放物品奖励）时
    //   需要查询/操作背包数据，原直接 import useInventoryStore 形成循环依赖
    // - inventory 模块在 addItem 成功时需要通知 quest 推进 collect 任务进度
    // 通过回调注入由 GameBootstrap 统一编排，保持同步语义且消除静态依赖
    const questStore = useQuestStore();
    setInventoryExternalCallbacks({ onItemCollected: questStore.onItemCollected });
    setQuestExternalCallbacks({
      getInventoryItemCount: (itemId) => {
        return inventoryStore.inventory
          .filter(slot => slot.itemId === itemId)
          .reduce((sum, slot) => sum + slot.count, 0);
      },
      addItemToInventory: (itemId, quantity) => inventoryStore.addItem(itemId, quantity),
      // P15-504：任务交付扣除 collect 目标物品（走 removeItem，不带 quest kind 禁丢门禁）
      removeItemFromInventory: (itemId, quantity) => inventoryStore.removeItem(itemId, quantity),
      // P17-016：任务宠物解锁奖励（回调注入切断 quest → combat/pets 静态依赖）
      // P21-009：按角色职业门禁——任务板按区域开放给全职业，而单条 petUnlocks 奖励可混装
      // 两职业的宠物，非本职业条目一律拒绝（返回 false 后任务侧不再播「新的宠物加入了你的队伍！」）
      unlockPet: (petType) => usePetStore().unlockPet(petType as PetType, getPetOwnerByClassId(useCharacterStore().classId)),
    });

    // P9-077 修复：注入形态系统外部上下文（character/log Store 方法）
    // 使用局部引用，避免与 Layer 3.5 的 characterStore 重复声明
    // P20-002 修复：形态属性加成按「战斗内临时加成」注入（transient: true）——
    // applyBonus/removeBonus 内部会整表落库 bonusStats，战斗中途关页面/异常卸载时
    // 形态增益会被永久烤进存档。character 侧在 persistCharacter 时剔除该部分，
    // 内存仍生效（战斗面板与伤害管线照常吃到形态加成）。
    setFormContext({
      // P21-040：形态切换治疗改按**基础上限**（不含形态 HP 倍率）结算，
      // 并取 receiveHeal 返回的实际增量写日志
      get baseMaxHp() { return useCharacterStore().baseMaxHp; },
      receiveHeal: (amount) => useCharacterStore().receiveHeal(amount),
      applyBonus: (delta) => useCharacterStore().applyBonus(delta, { transient: true }),
      removeBonus: (delta) => useCharacterStore().removeBonus(delta, { transient: true }),
      setFormHpMultiplier: (mult) => useCharacterStore().setFormHpMultiplier(mult),
      addLogEntry: (entry) => { useLogStore().addLogEntry(entry); },
    });

    // 注入 Boss 创建回调到敌人模块（回调注入替代 enemy → boss 静态依赖）
    // TS-2 修复：createBossInstance 返回组合式 BossInstance，此处展开 base 并附加
    // phases/intro 构造扁平 BossEnemyInstance（类型层面完整声明，无需 as 断言）
    // enemy store 接收时 widened 为 EnemyInstance，wrapAsBossInstance 通过
    // isBossEnemyInstance 类型守卫收窄后读取 phases/intro
    setBossCreateFn(async (dataId, level): Promise<BossEnemyInstance | null> => {
      const template = await bossDbService.getBossTemplate(dataId);
      if (!template) return null;
      const boss = createBossInstance(template, level);
      return {
        ...boss.base,
        isBoss: true,
        phases: boss.phases,
        intro: boss.intro,
      };
    });

    // ==================== Layer 2：equipment + skill + map 并行 ====================
    // equipment 依赖 Layer 1.5 注入的背包回调；skill/map 与 inventory 无依赖
    await Promise.all([
      useEquipmentStore().initialize(characterId),
      useSkillStore().initialize(characterId),
      useMapStore().initialize(characterId),
    ]);

    // ==================== Layer 3：exploration（依赖 log + map） ====================
    await useExplorationStore().init(characterId);

    // ==================== Layer 3.5：talent（依赖 character store 已加载） ====================
    const characterStore = useCharacterStore();
    const charData = characterStore.getCharacterData();
    if (charData) {
      const talentStore = useTalentStore();
      await talentStore.initialize(charData.classId, charData.level, charData.talentAllocations);
      // P3-172：注入宠物回调，切断 talents → combat/pets 循环依赖
      const petStore = usePetStore();
      talentStore.setPetCallbacks(
        (petType: string) => petStore.unlockPet(petType as PetType),
        (petType: string) => petStore.lockPet(petType as PetType),
      );
      // P2-2：宠物数据随角色存档持久化——读档恢复（解锁/养成/最近宠物），
      // 并注入数据提供器供 persistCharacter 写档，解除对天赋重建的单依赖
      petStore.importPetData(charData.petData);
      characterStore.setPetDataProvider(() => petStore.exportPetData());
    } else {
      // P15-956 修复：角色数据缺失原先没有 else 分支也不上报，产出的会话既无天赋树
      // 也未注入宠物天赋链路（setPetCallbacks），talent 侧异常表现（宠物无法解锁/加成缺失）不可观测。
      // 仅补齐可观测性（errorReporter 上报 + 中文告警），不擅自伪造 classId 初始化，
      // 也不在此中断初始化：其余模块仍可正常加载，由上层决定是否重试进入角色。
      const message = '角色数据缺失，天赋树未初始化、宠物天赋链路未注入';
      errorReporter.report(new Error(message), 'manual', {
        context: `GameBootstrap.initialize Layer3.5 跳过天赋树初始化（characterId=${characterId}）`,
        characterId,
      });
      console.warn(`[GameBootstrap] ${message}，请检查角色是否已正确加载`);
    }

    // ==================== Layer 4：quest（依赖 inventory 回调 + exploration） ====================
    await questStore.initialize(characterId);
    } catch (error) {
      // P9-061 修复：部分失败时上报 errorReporter 并清理已初始化状态，避免半初始化残留
      errorReporter.report(error, 'manual', {
        context: 'GameBootstrap.initialize 部分初始化失败，已清理已初始化的 Store 状态',
        characterId,
      });
      this.dispose();
      throw error;
    }
  }

  /**
   * 清理所有模块（角色切换或退出时）
   *
   * 仅清理显式实现了 Disposable 接口的 Store，按初始化的逆序释放资源。
   *
   * P2-71 修复说明：initialize 初始化 7 个 Store（log/inventory/equipment/skill/map/exploration/quest），
   * 但并非所有 Store 都需要 dispose。只有持有需要显式释放的资源（EventBus 监听器、定时器、回调引用）
   * 的 Store 才实现 Disposable 接口并加入下方列表：
   *
   * 当前实现 dispose 的 Store：
   * - combatStore：清理战斗定时器（turnTimerId / bossIntroTimerId）
   * - explorationStore：清理 EventBus 监听器与 UI 回调
   * - audioStore：P3-116 后去抖定时器已移除，dispose 为空操作，保留接口供未来扩展
   * - logStore：清空内存日志与未读计数（P15-801 修复：未读数曾跨角色残留）
   *
   * P19-006 修复：baseStore 原先在本列表内，但它的数据变更监听器由 App.vue 的应用级
   * `baseStore.initialize()` 注册（全仓仅此一处 + 迁移完成一次），注销方却是每进出一趟
   * 游戏就跑一轮的本方法 → 第一次「退出到主菜单」后 baseStore 对所有外部数据变更永久
   * 失聪，直到刷新页面。注册方与注销方必须同生命周期，故本方法不再注销 baseStore；
   * 其监听器与阵营/种族/职业这类应用级基础数据同寿命，由 baseStore.dispose() 作为
   * 应用卸载 / 测试收尾的显式释放入口保留。
   *
   * 以下 initialize 的 Store 经核查无 EventBus 监听器、定时器或订阅需要清理，故不实现 dispose：
   * - inventoryStore / equipmentStore / skillStore / mapStore / questStore
   * 若未来这些 Store 新增了需释放的资源，应实现 Disposable 接口并加入 disposables 列表。
   *
   * 新增可释放 Store 时，将其加入下方 disposables 列表即可——
   * TypeScript 会在编译期校验其 dispose 方法签名。
   *（ARCH-8/CODE-50 修复：以类型安全的 Disposable 接口替代 as unknown as 断言）
   *
   * 同时清除 equipment 模块的背包回调引用（A1/G1 修复：避免回调泄漏）。
   */
  dispose(): void {
    // 按初始化逆序收集需清理的 Store
    // combat 最先清理，避免后续 dispose 触发战斗回调
    // log 最后清理（Layer 1 最先初始化）
    const disposables: Disposable[] = [
      useCombatStore(),
      useExplorationStore(),
      useAudioStore(),
      useLogStore(),
    ];
    // P14-804 修复：每个 dispose 单独 try/catch，防止单个 Store dispose 抛错跳过后续清理
    for (const disposable of disposables) {
      try {
        disposable.dispose();
      } catch (e) {
        console.error('[GameBootstrap] dispose 异常:', e);
      }
    }

    // 清除装备模块的背包回调引用（A1/G1 修复：避免角色切换后回调指向旧 Store 实例）
    clearInventoryCallbacks();

    // P15-201 修复：清理装备运行时状态（equipment + 模板 map + 套装配额）。
    // equipmentStore 无 EventBus/定时器故未实现 Disposable，但其持有角色级数据，
    // 登出/角色切换后若不在此清理，会以"新角色 + 旧装备"渲染；
    // initialize 失败路径经 catch 调用本方法同样生效。clearState 仅清内存不写库，失败场景安全。
    useEquipmentStore().clearState();

    // 清除 inventory ↔ quest 双向回调引用（ARCH-2 修复：避免角色切换后回调指向旧 Store 实例）
    clearInventoryExternalCallbacks();
    clearQuestExternalCallbacks();

    // 清除敌人模块的 Boss 创建回调引用（阶段四：避免角色切换后回调指向旧闭包）
    setBossCreateFn(null);

    // P10-025 修复：清除形态系统外部上下文引用，避免角色切换后回调指向旧闭包
    clearFormContext();

    // P10-042 修复：清除天赋模块注入的宠物回调引用，
    // 与 initialize 中的 setPetCallbacks 配对，避免闭包残留指向旧 petStore 实例
    // P15-956 核查说明：talentStore 无 EventBus 监听器与定时器，其角色级运行时状态
    // （allocations / currentClassId / lastAppliedStats）由 talentStore.reset() 清理，
    // 而 reset 内部会 await characterStore.removeBonus 回收已施加的天赋属性加成。
    // 该回收已由角色生命周期在权威时机调用（登出 / 删除角色 / 转职，见 character/store.ts），
    // dispose 亦在 GameMain 卸载（含角色未登出的临时卸载）时触发，若在此重复调用 reset，
    // 会出现"同一份 stat_bonus 被扣除两次"的负向加成，故此处只清除回调引用，不重复 reset。
    useTalentStore().clearPetCallbacks();

    // P2-2：清除宠物数据提供器，与 initialize 中的 setPetDataProvider 配对，
    // 避免角色切换后持久化读到旧 petStore 的宠物数据
    useCharacterStore().setPetDataProvider(null);
  }
}

/** 游戏初始化编排服务单例 */
export const gameBootstrap = new GameBootstrapService();
