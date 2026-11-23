/**
 * 角色模块状态管理（Store 核心架构）
 * 
 * Store 是角色数据的唯一持有者，所有响应式状态集中管理。
 * Action 负责编排：调用 Service 纯函数 → 更新 Store 状态 → 调用 DB 持久化 → 通知其他模块。
 */
import { defineStore } from 'pinia';
import { ref, computed, shallowRef } from 'vue';
import type { Character, CharacterListItem, CharacterPetData, Stats, Attributes, FactionType, RaceType, ClassType, FactionData, RaceData, ClassData, CreateCharacterParams, StatSource } from './types';
import { characterDbService } from './db';
import { eventBus, GameEvents } from '@/modules/bus';
import { useBaseStore } from '@/modules/base';
import { useGameStore } from '@/modules/game';
// CHR-4 修复：角色创建/删除的跨模块持久化逻辑收口到 CharacterLifecycleService，
// Store 层不再直接依赖其他模块的 DbService，遵循五层架构原则。
import { characterLifecycleService } from '@/services';
import {
  generateCharacterId,
  createInitialCharacter,
  computeEffectiveStats,
  computeAttributes,
  applyHpChange,
  applyMpChange,
  applyExpGain,
  applyGoldChange,
  canAffordGold,
  computeBonusChange,
  // P20-002：落库前剔除战斗内临时加成
  subtractBonusStats,
  computeSwallowedBonusRemoval,
  computeInitialStats,
  recalculateHpMp,
  computeResurrection,
  isClassFactionCompatible,
  isRaceFactionCompatible,
  isClassRaceCompatible,
  // 四层属性纯函数（as 重命名避免与下方 Action 同名冲突）
  allocateStat as allocateStatPure,
  resetAllocatedStats as resetAllocatedStatsPure,
  applyPotionBonus as applyPotionBonusPure,
  // 坐骑配置纯函数
  computeMountBonus,
  isTierUnlocked
} from './service';
import { getMountOptionById, MOUNT_TIERS } from '@/data/config_mounts';
// P20-008：HP/MP 重算门禁改由公式系数派生的属性清单承载（原 `con || int || wis` 漏 cha）
import { getExpForLevel, affectsHpMp, HP_MP_AFFECTING_STATS } from '@/utils/calculations';
import { BASE_STAT_VALUE, MAX_STAT } from '@/config/character';
import { errorReporter } from '@/utils/errorReport';
// P15-962：坐骑配置失效自愈时的用户提示（与 shop store 出售失败提示同模式）
// P17-018 修复：Store 层不再静态引用 composables/useToast（会与 composables → character
// 方向构成目录级值导入互指环），改用类型导入 + 回调注入（ARCH-2 模式，
// 由 GameBootstrap 装配层注入，未注入时静默跳过，不影响业务流程）
import type { ToastOptions } from '@/composables/useToast';
import { backupService, importService, dataInitializer } from '../data';
import type { ImportResult, ValidationResult } from '../data';

/** Store 层 toast 回调（P17-018：由 GameBootstrap 装配层注入） */
let storeToast: ((options: ToastOptions) => void) | null = null;

/** 注入 Store 层 toast 回调（GameBootstrap 初始化时调用，传 null 清除） */
export function setCharacterStoreToast(show: ((options: ToastOptions) => void) | null): void {
  storeToast = show;
}

/**
 * P19-021：变更入口的入参净化 —— 收敛为有限整数（保留符号）
 *
 * 各变更入口的门禁写作 `amount <= 0`，而 `NaN <= 0`、`Infinity <= 0` 均为 false，
 * 脏入参会原样穿过门禁写进角色数据并落库：
 * - NaN 让 applyExpGain 的升级 while 条件与满级归零分支双双失配，经验线永久停摆
 *   （此后任何正数相加仍为 NaN，重载也不能恢复）；
 * - Infinity 直接落库，此后 `Math.min(Infinity, 上限)` 恒为上限，资源系统被永久钳死。
 * 统一在此收敛：非有限值（NaN / ±Infinity）按 0 处理（等于该次变更不发生）并中文告警，
 * 有限值取整（截断小数），使脏数据在结构上无法进入状态与存档。
 *
 * @param amount - 原始入参
 * @param label - 中文入口名（用于告警文案定位调用方）
 * @returns 有限整数
 */
function toFiniteAmount(amount: number, label: string): number {
  if (!Number.isFinite(amount)) {
    console.warn(`[角色] ${label}入参不是有限数值（${String(amount)}），已按 0 处理`);
    return 0;
  }
  return Math.trunc(amount);
}

/**
 * P19-021：非负变更入口的入参净化（在 toFiniteAmount 之上再夹到非负）
 *
 * 适用于"金额/伤害/治疗"这类语义上恒为正的入参：负数与 0 同样按"该次变更不发生"处理，
 * 与既有 `amount <= 0` 早退门禁同口径。
 */
function toNonNegativeAmount(amount: number, label: string): number {
  return Math.max(0, toFiniteAmount(amount, label));
}

export const useCharacterStore = defineStore('character', () => {
  // ==================== 响应式状态（Store 是唯一数据源） ====================
  // P3-116 修复：currentCharacterId 收敛到 GameStore，characterStore 通过只读 computed 代理访问。
  // 所有修改必须通过 gameStore.setCurrentCharacterId() 完成（触发持久化），
  // 不能直接赋值 currentCharacterId.value（只读 computed 会触发 Vue 警告且不生效）。
  const gameStore = useGameStore();
  const currentCharacterId = computed<string | null>(() => gameStore.currentCharacterId);
  const character = ref<Character | null>(null);
  const characterList = ref<CharacterListItem[]>([]);
  const bonusStats = ref<Partial<Stats>>({});
  /**
   * P20-002 修复：战斗内临时加成（德鲁伊形态等），已包含在 `bonusStats` 内但**不参与落库**
   *
   * 缺陷背景：形态加成走 `applyBonus`，而 `applyBonus` 内部 `await persistCharacter()`
   * 会把 `bonusStats` 整体写进 IndexedDB。战斗中途关页面 / 组件异常卸载时，
   * `+5 力量 +8 体质` 之类的形态增益会被永久烤进存档，且下次登录还会与装备/天赋
   * 加成重复叠加（这些来源按各自的 `lastAppliedStats` 基线重新 apply，不会自我修正）。
   * 采用「落库时剔除」而非「施加时不落库」：战斗内任何其他 `persistCharacter`
   * （经验、金币、法力等）同样会写出 `bonusStats`，只在 apply 处跳过持久化挡不住这些路径。
   * 口径：内存含临时加成（战斗面板/伤害管线照常吃到形态增益），落库一律剔除；
   * HP/MP 上限不受临时加成影响（形态血量由 `formHpMultiplier` 单独承载，避免双重计入）。
   */
  const transientBonusStats = ref<Partial<Stats>>({});
  const raceBonus = ref<Partial<Stats>>({});
  const classBonus = ref<Partial<Stats>>({});

  // 缓存的基础数据
  const factionsData = ref<Record<string, FactionData>>({});
  const racesData = ref<Record<string, RaceData>>({});
  const classesData = ref<Record<string, ClassData>>({});

  // ==================== 计算属性 ====================
  // 所有百分比均为 [0, 100] 范围整数，用于 UI 进度条展示

  const isLoggedIn = computed(() => currentCharacterId.value !== null);

  const effectiveStats = computed<Stats>(() => {
    if (!character.value) return { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    return computeEffectiveStats(
      character.value.stats,
      character.value.potionStats,
      character.value.allocatedStats,
      bonusStats.value
    );
  });

  /**
   * 属性来源明细（plan.md §阶段四）
   *
   * 将每个核心属性按四层模型拆解为来源明细，供 UI 组件 hover tooltip 展示，
   * 提升属性构成透明度，辅助玩家做出分配决策。
   *
   * 各层来源与 effectiveStats 的关系：
   *   effectiveStats[key] = clamp(sum(breakdown[key].value), [1, MAX_STAT])
   *
   * 各层来源说明：
   * - `base`：基础值 BASE_STAT_VALUE（固定 10）
   * - `race`：种族加成（raceBonus，固定）
   * - `class`：职业加成（classBonus，固定）
   * - `potion`：药剂层（potionStats，不可重置）
   * - `allocated`：升级层（allocatedStats，可重置）
   * - `bonus`：装备/天赋层（bonusStats 中扣除坐骑部分，避免与 mount 层重复计算）
   * - `mount`：坐骑层（computeMountBonus(mountChoices) 计算的加成，P1 增强）
   *
   * bonus 与 mount 的拆分说明：
   *   坐骑 bonus 通过 setMountChoice 写入 bonusStats，与装备/天赋 bonus 共享同一存储。
   *   statsBreakdown 中将 bonusStats 拆分为"装备/天赋"（bonusStats - mountBonus）和"坐骑"（mountBonus）两层，
   *   两者之和等于原 bonusStats，保证 effectiveStats 计算不变，同时让玩家能清晰看到坐骑贡献。
   *
   * UI 渲染建议：value 为 0 的层显示为灰色或隐藏；负值（如职业调整 -1）需正确展示。
   *
   * 响应式依赖：character.value（含 stats/potionStats/allocatedStats/mountChoices）、
   *              raceBonus、classBonus、bonusStats 任一变化时自动重算。
   */
  const statsBreakdown = computed<Record<keyof Stats, StatSource[]>>(() => {
    const empty: Stats = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    const char = character.value;
    const potion = char?.potionStats ?? empty;
    const allocated = char?.allocatedStats ?? empty;
    const bonus = bonusStats.value;
    const race = raceBonus.value;
    const cls = classBonus.value;
    // P1 增强：从 bonusStats 中拆分出坐骑贡献，单独展示为 mount 层
    // 防御 char.mountChoices 缺失（旧存档迁移前或测试 mock 不完整时可能为 undefined）
    // P15-962：优先取上次实际固化的快照 mountBonusApplied 作为坐骑层数值，
    // 使含失效方向 ID 的历史加成也能如实展示（bonusStats 中确实含有该部分）；
    // 旧存档无此字段时回退为按当前选择重算
    const mountBonus = char?.mountBonusApplied
      ?? (char?.mountChoices ? computeMountBonus(char.mountChoices) : {});

    const keys: (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
    const result = {} as Record<keyof Stats, StatSource[]>;
    keys.forEach(key => {
      const mountValue = mountBonus[key] || 0;
      // 装备/天赋层 = bonusStats - 坐骑部分（避免重复计算）
      const equipmentValue = (bonus[key] || 0) - mountValue;
      result[key] = [
        { label: '基础', value: BASE_STAT_VALUE, layer: 'base' },
        { label: '种族', value: race[key] || 0, layer: 'race' },
        { label: '职业', value: cls[key] || 0, layer: 'class' },
        { label: '药剂', value: potion[key], layer: 'potion' },
        { label: '升级', value: allocated[key], layer: 'allocated' },
        { label: '装备/天赋', value: equipmentValue, layer: 'bonus' },
        { label: '坐骑', value: mountValue, layer: 'mount' }
      ];
    });
    return result;
  });

  const attributes = computed<Attributes>(() => {
    const cls = classesData.value[classId.value];
    const primaryStat = cls?.primaryStat ?? 'dex';
    return computeAttributes(effectiveStats.value, primaryStat);
  });

  const level = computed(() => character.value?.level || 1);
  const exp = computed(() => character.value?.exp || 0);
  const expToNextLevel = computed(() => character.value?.expToNextLevel || 100);
  const expPercentage = computed(() => {
    // expToNextLevel 已通过 || 100 兜底保证非 0，无需额外除零防御
    return Math.min(100, Math.round((exp.value / expToNextLevel.value) * 100));
  });

  const hp = computed(() => character.value?.hp || 0);
  // P12-006 修复：形态 HP 倍率（德鲁伊变形时设置，非持久化，角色切换/退出战斗时重置）
  const formHpMultiplier = ref(1);
  // P21-040：不含形态倍率的**基础上限**（= 角色属性表算出的 maxHp）。有效上限 maxHp 会随形态
  // 上下浮动，凡需要「与形态无关」口径的消费方（如形态切换治疗）都必须取这一项，
  // 否则同一档配置的治疗量会随「从哪个形态切走」漂移。
  const baseMaxHp = computed(() => character.value?.maxHp || 100);
  const maxHp = computed(() => Math.floor(baseMaxHp.value * formHpMultiplier.value));
  const hpPercentage = computed(() => {
    // maxHp 已通过 || 100 兜底保证非 0，无需额外除零防御
    return Math.min(100, Math.round((hp.value / maxHp.value) * 100));
  });

  const mana = computed(() => character.value?.mana || 0);
  const maxMana = computed(() => character.value?.maxMana || 50);
  const manaPercentage = computed(() => {
    // maxMana 已通过 || 50 兜底保证非 0，无需额外除零防御
    return Math.min(100, Math.round((mana.value / maxMana.value) * 100));
  });

  const gold = computed(() => character.value?.gold || 0);
  const name = computed(() => character.value?.name || '');
  const factionId = computed<FactionType>(() => character.value?.factionId || 'neutral');
  const raceId = computed<RaceType>(() => character.value?.raceId || 'human');
  const classId = computed<ClassType>(() => character.value?.classId || 'warrior');

  const factionName = computed(() => factionsData.value[factionId.value]?.name || '未知阵营');
  const raceName = computed(() => racesData.value[raceId.value]?.name || '未知种族');
  const className = computed(() => classesData.value[classId.value]?.name || '未知职业');
  const raceIcon = computed(() => racesData.value[raceId.value]?.icon || 'game-icons:person');
  const factionIcon = computed(() => factionsData.value[factionId.value]?.icon || 'game-icons:checked-shield');
  const classIcon = computed(() => classesData.value[classId.value]?.icon || 'game-icons:broadsword');
  const factionColor = computed(() => factionsData.value[factionId.value]?.color || '#9d9d9d');
  const classColor = computed(() => classesData.value[classId.value]?.color || '#9d9d9d');
  // P17-025：职业普攻伤害类型（法系走魔法攻击 vs 魔法防御），未配置默认物理
  const classAttackType = computed<'physical' | 'magical'>(
    () => classesData.value[classId.value]?.attackType || 'physical'
  );

  // ==================== 持久化辅助方法 ====================

  /**
   * 宠物数据提供器（P2-2：由 GameBootstrap 注入 combat/pets 的导出函数）
   *
   * 避免 character → combat 反向依赖；未注入时回退 character.petData（读档往返兜底）。
   */
  const petDataProvider = shallowRef<(() => CharacterPetData | null) | null>(null);

  /** 注入宠物数据提供器（GameBootstrap 初始化时调用，dispose 时传 null 清理） */
  function setPetDataProvider(fn: (() => CharacterPetData | null) | null): void {
    petDataProvider.value = fn;
  }

  /**
   * 保存角色数据到数据库（saveCharacterData 已包含列表字段，无需单独更新列表项）
   *
   * P21-028 修复：回传"是否已确认落库"。原实现内部 catch 后只上报不抛（P3-108 的
   * fire-and-forget 口径），调用方即使 `await` + `try/catch` 也感知不到写库失败——
   * 第八批把任务领奖 / 地图通关发奖改成「await 后才宣称到账」时正踩在这个盲点上：
   * 被调方自带 catch 时，异常永远到不了调用方的 catch 分支，日志照写"已获得 X 经验"，
   * 重载后所得蒸发。现以返回值承载结果：`true` = 已落库，`false` = 未落库
   * （未登录的空操作也算未落库，调用方不得据此宣称到账）。
   *
   * 仍不抛异常：绝大多数调用点是 UI 侧的 fire-and-forget（改 HP / 换装 / 加点），
   * 让它们逐个包 try/catch 会把 IndexedDB 异常灌进玩法主流程，与 P3-108 的初衷相悖。
   * 只有需要"宣称所得"的路径才消费这个返回值。
   *
   * @returns true 表示本次已确认写入 DB；false 表示未写入（无角色 / 无变更 / 写库异常）
   */
  async function persistCharacter(): Promise<boolean> {
    if (!currentCharacterId.value || !character.value) return false;
    // P3-108 修复：添加 try-catch，持久化失败时上报错误但不抛出异常（fire-and-forget 模式）
    // 避免 IndexedDB 异常中断业务流程，参考 inventory/store.ts 的 persistInventory 实现
    try {
      const petData = petDataProvider.value?.() ?? undefined;
      // P19-007：把本次导出的宠物数据同步回内存快照。
      // `character.petData` 原本只在读档时赋值，是「本次登录起点」的不可变快照：
      // ① provider 被 dispose 置空后（角色切换窗口），`toStorageFormat` 会回退到这个陈旧快照，
      //    把养成写回登录时的值；② 同一角色重新挂载时 `GameBootstrap` 又按该快照 `importPetData`，
      //    养成回退。二者都源于「兜底依据不再最新」，故每次落库都刷新它。
      if (petData && character.value) {
        character.value.petData = petData;
      }
      // P20-002：落库前剔除战斗内临时加成，异常退出（关页面/崩溃）不会污染存档
      const storage = characterDbService.toStorageFormat(
        currentCharacterId.value,
        character.value,
        subtractBonusStats(bonusStats.value, transientBonusStats.value),
        petData
      );
      await characterDbService.saveCharacterData(storage);
      return true;
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: '角色数据持久化失败，UI 与 DB 状态可能不一致',
        characterId: currentCharacterId.value,
      });
      return false;
    }
  }

  // ==================== Action：初始化 ====================

  /**
   * base 数据变更监听器引用（P19-019）
   *
   * 归属应用级生命周期：注册方是本 store 的 `initialize()`（App.vue 启动 / 数据迁移完成
   * 各一次），与 baseStore 的监听器同一注册方，故不由 GameBootstrap.dispose 注销
   * —— 会话级注销会让本通道在第一次退出主菜单后永久失聪（P19-006 同因）。
   */
  let baseDataHandler: ((payload: { type: string; action: string; id: string }) => void) | null = null;

  /**
   * 从 baseStore 重新派生基础数据快照
   *
   * P19-019 修复：`factionsData` / `racesData` / `classesData` 原先只在 initialize /
   * selectCharacter / setRace / setClass 时取一次快照，全仓没有刷新通道，后台改种族的
   * `bonus`、职业的 `primaryStat` / `attackType` 后，已登录角色的属性分解层与
   * 「法系走魔法攻击 vs 魔法防御」的判定仍按旧快照参与战斗计算，必须重登才生效。
   * 现由 initialize 与 GAME_DATA_UPDATED 监听共用本函数重派生：
   * 名称 / 图标 / 颜色 / primaryStat / attackType 都是按快照查表的 computed，换掉快照即自愈；
   * `raceBonus` / `classBonus` 是 ref，需按当前角色显式重取。
   *
   * 注：`character.maxHp / maxMana` 归属「stat 变更后由业务路径重算」的既有口径，
   * 本函数不主动改档（纯配置广播不应静默改写角色血量）。
   */
  function refreshBaseSnapshots(): void {
    const baseStore = useBaseStore();
    factionsData.value = Object.fromEntries(baseStore.factions.map(f => [f.id, f]));
    racesData.value = Object.fromEntries(baseStore.races.map(r => [r.id, r]));
    classesData.value = Object.fromEntries(baseStore.classes.map(c => [c.id, c]));

    const char = character.value;
    if (char) {
      raceBonus.value = racesData.value[char.raceId]?.bonus || {};
      classBonus.value = classesData.value[char.classId]?.bonus || {};
    }
  }

  async function initialize(): Promise<void> {
    // 从 baseStore 获取基础数据
    refreshBaseSnapshots();

    // P19-019 修复：订阅基础数据变更，后台改阵营/种族/职业后无需重登。
    // 过滤口径与 baseStore 自身的监听器一致（命中三类实体或任一全量广播才刷新），
    // 并排除 type==='base' 的就绪信号避免自激。
    if (baseDataHandler === null) {
      baseDataHandler = (payload) => {
        if (payload.type === 'base') return;
        const isBaseEntity = payload.type === 'faction' || payload.type === 'race' || payload.type === 'class';
        const isBulkBroadcast = payload.action === 'bulk' || payload.id === '*';
        if (isBaseEntity || isBulkBroadcast) refreshBaseSnapshots();
      };
      eventBus.on(GameEvents.GAME_DATA_UPDATED, baseDataHandler);
    }

    // P3-116 修复：从 GameStore 读取 currentCharacterId（GameStore 已在 App.vue 中先初始化）
    const currentId = gameStore.getCurrentCharacterId();
    if (currentId) {
      await selectCharacter(currentId, false);
    }
    await loadCharacterList();
  }

  // ==================== Action：角色列表 ====================

  async function loadCharacterList(): Promise<void> {
    characterList.value = await characterDbService.getAllCharacterListItems();
  }

  /**
   * P15-110 修复：等级等列表字段变更后同步刷新内存列表中对应条目。
   *
   * characterList 只在 initialize / 增删角色 / setName 时整体重载，
   * 升级与重置角色后 DB 已落盘新等级，但内存列表仍是旧值，
   * 角色选择界面等消费方会读到过期等级（缓存一致性隐患）。
   * 这里只就地更新受影响的列表字段（level），不额外发起 DB 读；
   * 列表尚未加载（条目不存在）时静默跳过，重载入口已覆盖该场景。
   *
   * @param level - 变更后的等级
   */
  function syncCharacterListLevel(level: number): void {
    const id = currentCharacterId.value;
    if (!id) return;
    const index = characterList.value.findIndex(item => item.id === id);
    if (index < 0) return;
    characterList.value[index] = { ...characterList.value[index], level };
  }

  /**
   * P15-118 修复：角色首次持久化失败后的回滚。
   *
   * 删除 saveCharacterListItem 写入的硬编码占位记录，并清空本次写入的内存状态，
   * 避免失败的半截角色出现在角色列表中被再次选中。
   * 清理自身失败时不再抛出（不掩盖原始保存异常），单独上报以便运维定位残留记录。
   *
   * @param id - 创建失败的角色 ID
   * @param cause - 触发回滚的原始异常
   */
  async function rollbackFailedCharacterCreation(id: string, cause: unknown): Promise<void> {
    try {
      await characterDbService.deleteCharacterData(id);
    } catch (cleanupErr) {
      errorReporter.report(cleanupErr, 'manual', {
        context: '角色首存失败后占位记录清理失败，DB 可能残留占位角色',
        characterId: id,
      });
    }
    character.value = null;
    raceBonus.value = {};
    classBonus.value = {};
    await gameStore.setCurrentCharacterId(null);
    errorReporter.report(cause, 'manual', {
      context: '角色创建首次持久化失败，已回滚占位数据',
      characterId: id,
    });
  }

  // ==================== Action：创建角色 ====================
  // 编排流程：Service 纯函数 → Store 状态更新 → 技能初始化 → DB 持久化 → 事件通知

  async function createCharacter(
    name: string,
    factionIdParam: FactionType,
    raceIdParam: RaceType,
    classIdParam: ClassType
  ): Promise<string> {
    // P11-107 修复：校验角色名称非空
    if (!name || !name.trim()) throw new Error('角色名称不能为空');
    const id = generateCharacterId();
    const race = racesData.value[raceIdParam];
    const cls = classesData.value[classIdParam];

    // P8-014 修复：race/cls 为 undefined 时抛出明确错误，避免跳过兼容性校验
    if (!race) throw new Error('无效的种族');
    if (!cls) throw new Error('无效的职业');

    // 校验职业与阵营兼容性（如 death_knight 不对 neutral 开放、evoker 仅对 neutral 开放）
    if (cls && !isClassFactionCompatible(cls, factionIdParam)) {
      throw new Error(`职业「${cls.name}」不支持阵营「${factionIdParam}」`);
    }
    // P5-009 修复：补齐种族↔阵营、种族↔职业兼容性校验（与 setRace/setClass 对齐）
    if (race && !isRaceFactionCompatible(race, factionIdParam)) {
      throw new Error(`种族「${raceIdParam}」不支持阵营「${factionIdParam}」`);
    }
    if (cls && !isClassRaceCompatible(cls, raceIdParam)) {
      throw new Error(`职业「${cls.name}」不支持种族「${raceIdParam}」`);
    }

    const params: CreateCharacterParams = {
      name,
      factionId: factionIdParam,
      raceId: raceIdParam,
      classId: classIdParam
    };

    // 1. 调用纯函数创建角色数据
    const newChar = createInitialCharacter(params, race, cls);

    // 2. 更新 Store 状态
    character.value = newChar;
    // P3-116 修复：通过 GameStore 设置 currentCharacterId（触发持久化）
    await gameStore.setCurrentCharacterId(id);
    raceBonus.value = race?.bonus || {};
    classBonus.value = cls?.bonus || {};

    // P2-51 修复：调整持久化与技能初始化的顺序
    // 原顺序：先 initializeCharacterSkills（跨模块），再持久化基础数据。
    // 若 initializeCharacterSkills 抛异常，角色已在 store 中但未持久化，重启后丢失。
    // 新顺序：先持久化基础数据，再 initializeCharacterSkills。
    // 若 initializeCharacterSkills 失败，角色已落盘，技能可后续重新初始化（可恢复状态）。

    // 3. 持久化基础数据到数据库（先落盘，确保角色不丢失）
    const listItem: CharacterListItem = {
      id,
      name,
      raceId: raceIdParam,
      classId: classIdParam,
      factionId: factionIdParam,
      level: 1,
      createdTime: Date.now(),
      lastPlayedTime: Date.now()
    };
    // P15-118 修复：首存失败不再静默。
    // saveCharacterListItem 写入的是硬编码占位记录（HP/MP=100/50、expToNextLevel=100 等默认值），
    // 真实数据紧随其后的 saveCharacterData 才会覆盖。原实现走 persistCharacter，
    // 其内部 catch 后仅上报不抛（P3-108 fire-and-forget），首存失败时占位值即成 DB 终值，
    // 玩家看到的却是"创建成功"，重启后角色以错误数值复活。
    // 修复：显式落盘完整数据并捕获异常，失败时删除占位记录 + 回滚内存状态 + 抛中文错误，
    // 调用方 useCharacterCreation.doCreate 已 try/catch 并弹出错误提示，可优雅承接。
    try {
      await characterDbService.saveCharacterListItem(listItem);
      await characterDbService.saveCharacterData(
        characterDbService.toStorageFormat(id, newChar, bonusStats.value)
      );
    } catch (err) {
      await rollbackFailedCharacterCreation(id, err);
      throw new Error('角色数据保存失败，请稍后重试');
    }

    // 4. 初始化技能数据（CHR-4 修复：通过 CharacterLifecycleService 收口跨模块持久化）
    await characterLifecycleService.initializeCharacterSkills(id, classIdParam);

    // 5. 通知 UI
    eventBus.emit(GameEvents.CHARACTER_CREATED, { characterId: id, name });
    await loadCharacterList();

    return id;
  }

  // ==================== Action：选择角色 ====================

  /**
   * 选择角色的单飞锁（P19-033）
   *
   * `selectCharacter` 内含「两次 DB 读 + 一次 lastPlayedTime 落库 + 一次 setCurrentCharacterId 落库」，
   * 多个 await 构成天然重入窗口：连点两张卡片时 `character.value`（同步写）与
   * `setCurrentCharacterId`（其后 await）谁最终胜出取决于 Promise 交错顺序，
   * 可能出现「点的是 A、进游戏是 B」，并重复广播 `CHARACTER_LOGOUT`、重复落库游玩时间。
   * 与 shopStore `initPromise`、audio `service` 的 P14-607 / P14-702 去重口径一致，采用**复用在途 Promise**。
   */
  let selectInFlight: Promise<boolean> | null = null;

  /**
   * 选择角色并加载完整数据
   * @param characterId - 角色ID
   * @param emitEvent - 是否发送切换事件，initialize 中调用时传 false 避免无意义的 UI 重绘
   */
  async function selectCharacter(characterId: string, emitEvent: boolean = true): Promise<boolean> {
    // P19-033：在途选择未落地前，后续调用直接复用同一结果（配合 App 侧 selectingCharacter 守卫）
    if (selectInFlight) return selectInFlight;
    const promise = doSelectCharacter(characterId, emitEvent).finally(() => {
      selectInFlight = null;
    });
    selectInFlight = promise;
    return promise;
  }

  /** selectCharacter 的实际选择逻辑（由 selectCharacter 通过 in-flight Promise 去重调用） */
  async function doSelectCharacter(characterId: string, emitEvent: boolean): Promise<boolean> {
    const listItem = await characterDbService.getCharacterListItem(characterId);
    const data = await characterDbService.getCharacterData(characterId);

    if (!listItem || !data) return false;

    // 更新最后游玩时间
    // P3-98 修复：浅拷贝 listItem 后修改，避免直接 mutate 持久化层返回的对象引用
    const updatedListItem = { ...listItem, lastPlayedTime: Date.now() };
    await characterDbService.saveCharacterListItem(updatedListItem);

    // P9-080 修复：先 emit CHARACTER_LOGOUT 再变更 currentCharacterId，
    // 确保 LOGOUT 事件触发时 currentCharacterId 仍为旧值，语义正确（登出旧角色 UI 状态）
    // 注意：initialize 中直接调用时不发送事件，避免启动时多余的 UI 重绘
    if (emitEvent) {
      eventBus.emit(GameEvents.CHARACTER_LOGOUT, null);
    }

    // P11-105 修复：先设置 character/bonusStats/raceBonus/classBonus，再 await setCurrentCharacterId，
    // 避免 await 期间 watcher 读到新 ID 配旧角色（与 createCharacter 顺序对齐）
    character.value = characterDbService.fromStorageFormat(data);
    bonusStats.value = data.bonusStats || {};
    // P20-002：读档以 DB 值为唯一事实来源，临时加成基线随之清零（DB 侧本就不含它）
    transientBonusStats.value = {};
    // P12-006 修复：切换角色时重置形态 HP 倍率
    resetFormHpMultiplier();

    const race = racesData.value[data.raceId];
    const cls = classesData.value[data.classId];
    raceBonus.value = race?.bonus || {};
    classBonus.value = cls?.bonus || {};

    // P3-116 修复：通过 GameStore 设置并持久化 currentCharacterId
    await gameStore.setCurrentCharacterId(characterId);

    return true;
  }

  // ==================== Action：删除角色 ====================

  /**
   * 删除角色及其所有关联数据
   *
   * P2-52 修复：删除流程采用"主数据先行 + 级联失败不阻断"策略：
   * 1. 先删除角色本模块数据（characterDbService）
   * 2. 再级联删除其他模块数据（CharacterLifecycleService）
   *
   * 级联删除内部使用 Promise.allSettled 确保所有模块删除操作都完成，
   * 任一模块失败时汇总错误上报到 errorReporter，但不抛出异常阻断流程。
   * 这样设计的理由：
   * - 角色主数据已删，若此时回滚（重新保存）会导致角色"复活"但关联数据状态不一致
   * - 残留的孤儿数据可通过后续维护脚本清理，比"角色复活但数据残缺"更可控
   * - 失败信息已上报到 errorReporter，运维可感知并介入
   *
   * @param characterId - 角色 ID
   * @returns 是否删除成功（主数据删除成功即视为 true）
   */
  async function deleteCharacter(characterId: string): Promise<boolean> {
    const listItem = await characterDbService.getCharacterListItem(characterId);
    if (!listItem) return false;

    // 删除角色本模块数据
    await characterDbService.deleteCharacterData(characterId);
    // CHR-4 修复：级联删除其他模块数据收口到 CharacterLifecycleService
    // P2-52 修复：级联失败不阻断主流程，错误上报到 errorReporter
    try {
      await characterLifecycleService.cascadeDeleteCharacter(characterId);
    } catch (err) {
      // 级联删除部分失败：主数据已删，记录错误但继续清理 Store 状态
      // 孤儿数据可通过运维脚本清理，比回滚角色主数据更可控
      errorReporter.report(err, 'manual', {
        context: '角色级联删除部分失败，可能产生孤儿数据',
        characterId,
      });
    }

    // 清理 Store 状态
    if (currentCharacterId.value === characterId) {
      // P3-116 修复：通过 GameStore 清空 currentCharacterId（触发持久化）
      await gameStore.setCurrentCharacterId(null);
      character.value = null;
      bonusStats.value = {};
      // P20-002：角色不再持有内存加成，临时加成基线同步清零
      transientBonusStats.value = {};
      raceBonus.value = {};
      classBonus.value = {};
      // P15-102 修复：删除当前角色时重置天赋模块，回收 unlock_pet 宠物解锁与 lastAppliedStats 基线。
      // 置于 character 清空之后执行，talentStore.reset 内的 removeBonus 会因角色已空而跳过持久化，
      // 从而只清理运行时状态（宠物回锁、分配、基线），不污染已删除角色的 DB 记录。
      const { useTalentStore } = await import('./talents/store');
      await useTalentStore().reset();
    }

    // 通知 UI
    eventBus.emit(GameEvents.CHARACTER_DELETED, { characterId });
    await loadCharacterList();

    return true;
  }

  // ==================== Action：登出 ====================

  async function logout(): Promise<void> {
    // P15-1012 修复：清空 currentCharacterId 之前先完成运行态收尾持久化。
    // exploration/character/log 的持久化入口都依赖 currentCharacterId，原实现先清
    // cid，GameMain 卸载收尾期的写库因 cid=null 被静默跳过且无提示，末次进度丢失。
    // 此处趁角色状态未清、cid 仍有效，按序 await 各模块既有 persist/save 收口函数，
    // 再清 cid、再返回（App.vue 随后卸载 GameMain，dispose 语义不变）。

    // 探索：有区域进度（本次会话已加载或进入过区域）时持久化末次状态；
    // 无进度时跳过，避免以空状态覆盖 DB 既有记录
    const { useExplorationStore } = await import('@/modules/exploration/store');
    const explorationStore = useExplorationStore();
    if (explorationStore.hasStartedExploration) {
      await explorationStore.persistState();
    }

    // 角色：persistCharacter 内部对 cid/character 均有守卫，未登录时为空操作
    await persistCharacter();

    // 日志：全量快照落库（覆盖 addLogEntry 增量追加失败的条目）；
    // 失败不阻断登出流程，上报后继续
    const { useLogStore } = await import('@/modules/log/store');
    try {
      await useLogStore().saveToDb();
    } catch (err) {
      errorReporter.report(err, 'manual', {
        context: 'P15-1012：登出时日志收尾持久化失败',
        characterId: currentCharacterId.value,
      });
    }

    // P3-116 修复：通过 GameStore 清空 currentCharacterId（触发持久化）
    await gameStore.setCurrentCharacterId(null);
    character.value = null;
    bonusStats.value = {};
    // P20-002：登出会走 persistCharacter（已剔除临时加成），内存基线同样清零
    transientBonusStats.value = {};
    raceBonus.value = {};
    classBonus.value = {};
    // P15-102 修复：登出时重置天赋模块，回收 unlock_pet 已解锁宠物（本轮会话宠物状态无其他回收点）
    // 与 lastAppliedStats 基线。置于角色清空后，reset 内 removeBonus 跳过持久化，仅清运行时状态。
    const { useTalentStore } = await import('./talents/store');
    await useTalentStore().reset();
    eventBus.emit(GameEvents.CHARACTER_LOGOUT, null);
  }

  // ==================== Action：生命值变更 ====================

  /** 受到伤害（供其他模块直接调用，BIZ-9：仅扣血，死亡处理由调用方触发） */
  async function takeDamage(amount: number): Promise<void> {
    // P19-021：入参先净化——NaN / Infinity 都能穿过 `amount <= 0` 门禁把 hp 写成脏值并落库
    const damage = toNonNegativeAmount(amount, '受到伤害');
    if (!character.value || damage <= 0) return;
    // P15-101 修复：applyHpChange 以存储的原始 character.maxHp 封顶，
    // 形态倍率 >1（如熊 1.3）时当前 hp 可能高于原始 maxHp，直接用原始值封顶会把
    // 形态额外生命池在受伤时错误削平。以有效 maxHp（乘倍率后）参与封顶，再还原原始上限。
    const originalMaxHp = character.value.maxHp;
    const updated = applyHpChange({ ...character.value, maxHp: maxHp.value }, -damage);
    character.value = { ...updated, maxHp: originalMaxHp };
    await persistCharacter();
  }

  /**
   * 获得生命恢复（供其他模块直接调用）
   *
   * P21-040：返回**实际**治疗增量（按有效 maxHp 封顶后的净值）。此前返回 void，
   * 调用方只能按申请量写日志——申请 13 点而只落地 5 点时，日志虚报「恢复 13 点生命」。
   * 无角色 / 非法入参时为 0。
   */
  async function receiveHeal(amount: number): Promise<number> {
    // P19-021：同 takeDamage，脏入参会把 hp 写成脏值并落库
    const healAmount = toNonNegativeAmount(amount, '获得治疗');
    if (!character.value || healAmount <= 0) return 0;
    // P15-101 修复：同 takeDamage，以有效 maxHp（乘形态倍率后）封顶，
    // 否则形态额外生命池治疗无法回满（applyHpChange 会卡在原始 maxHp）。
    const originalMaxHp = character.value.maxHp;
    const hpBefore = character.value.hp;
    const healed = applyHpChange({ ...character.value, maxHp: maxHp.value }, healAmount);
    character.value = { ...healed, maxHp: originalMaxHp };
    await persistCharacter();
    return Math.max(0, character.value.hp - hpBefore);
  }

  /** 直接设置生命值 */
  async function setHp(value: number): Promise<void> {
    if (!character.value) return;
    // P15-101 修复：封顶统一用有效 maxHp（乘形态倍率后），而非原始 character.maxHp
    character.value = { ...character.value, hp: Math.min(maxHp.value, Math.max(0, value)) };
    await persistCharacter();
  }

  // ==================== Action：法力值变更 ====================

  /** 获得/消耗法力值（供其他模块直接调用） */
  async function changeMp(amount: number): Promise<void> {
    if (!character.value) return;
    // P19-021 修复：法力变更允许负值（法力损失），故只净化为有限整数。
    // 原实现无任何校验，changeMp(+Infinity) 会把 currentMp 写成 Infinity 落库，
    // 重载后 applyMpChange 的 Math.min(Infinity, maxMana) 恒为上限，MP 系统被永久破坏。
    const mpDelta = toFiniteAmount(amount, '法力变更');
    character.value = applyMpChange(character.value, mpDelta);
    await persistCharacter();
  }

  /** 直接设置法力值 */
  async function setMp(value: number): Promise<void> {
    if (!character.value) return;
    character.value = { ...character.value, mana: Math.min(character.value.maxMana, Math.max(0, value)) };
    await persistCharacter();
  }

  // ==================== Action：经验值变更 ====================

  /**
   * 获得经验值（供其他模块直接调用）
   *
   * P21-028：回传"是否已确认落库"，供需要宣称所得的调用方（地图通关、任务领奖）消费。
   * `false` 含三种情形：未登录、入参非正数（本次没有经验可到账）、写库失败。
   * 内存变更不回退——与既有 P3-108 口径一致（UI 立即看到经验条变化），
   * 调用方据返回值决定"怎么说"，而不是"要不要给"。
   *
   * @param amount - 经验值
   * @returns true 表示经验已确认落库
   */
  async function gainExp(amount: number): Promise<boolean> {
    // P19-021 修复：NaN 会让 applyExpGain 的升级 while 条件与满级归零分支双双失配，
    // NaN 落库后经验线永久停摆；Infinity 同样直接污染 exp 并被持久化。
    const expAmount = toNonNegativeAmount(amount, '获得经验');
    if (!character.value || expAmount <= 0) return false;

    const { character: updated, leveledUp } = applyExpGain(character.value, expAmount);
    const oldLevel = character.value.level;
    character.value = updated;
    const persisted = await persistCharacter();

    if (leveledUp) {
      // P15-110 修复：等级已落盘，同步刷新内存列表中该角色条目，避免角色列表读到旧等级
      syncCharacterListLevel(updated.level);
      eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel, newLevel: updated.level });
    }
    return persisted;
  }

  // ==================== Action：金币变更 ====================

  /**
   * 获得金币（供其他模块直接调用）
   *
   * P21-028：回传口径同 `gainExp`（true = 已确认落库）。
   *
   * @param amount - 金币数
   * @returns true 表示金币已确认落库
   */
  async function gainGold(amount: number): Promise<boolean> {
    // P19-021：同 gainExp，脏入参会把 gold 写成脏值并落库
    const goldAmount = toNonNegativeAmount(amount, '获得金币');
    if (!character.value || goldAmount <= 0) return false;
    character.value = applyGoldChange(character.value, goldAmount);
    return await persistCharacter();
  }

  /**
   * 花费金币
   *
   * 注意返回值语义与 `gainExp` / `gainGold` 不同：这里表示"**余额足够且已扣款**"，
   * 不表示落库已确认（落库失败仍返回 true，见 L-P21-028b 遗留：扣款失败该回滚金币
   * 还是回滚已到手商品，需与购买流程一起定策，不在本批单改）。
   */
  async function spendGold(amount: number): Promise<boolean> {
    // P19-021：净化后再判定，避免 NaN / Infinity 进入 canAffordGold 与金币变更
    const cost = toNonNegativeAmount(amount, '花费金币');
    if (!character.value || !canAffordGold(character.value, cost)) return false;
    character.value = applyGoldChange(character.value, -cost);
    await persistCharacter();
    return true;
  }

  // ==================== Action：属性加成 ====================

  /**
   * 应用属性加成（装备等，供其他模块直接调用）
   *
   * @param delta - 加成量
   * @param options - `transient: true` 表示战斗内临时加成（P20-002）：
   *                  计入内存 `bonusStats` 供战斗口径消费，但不重算 HP/MP、不落库，
   *                  且落库时会被 `subtractBonusStats` 剔除
   */
  async function applyBonus(delta: Partial<Stats>, options?: { transient?: boolean }): Promise<void> {
    if (!character.value) return;
    bonusStats.value = computeBonusChange(bonusStats.value, delta, true);
    if (options?.transient) {
      transientBonusStats.value = computeBonusChange(transientBonusStats.value, delta, true);
      return;
    }
    // P20-008 修复：原门禁写为 `delta.con || delta.int || delta.wis` 并注释「cha 不影响」，
    // 但 calculateMaxMana 含 `+ cha × MP_CHA_COEFFICIENT`（系数 2）——注释与公式矛盾，
    // 门禁为假阴性。改由公式系数派生的清单判据 affectsHpMp 承载，四个调用点同源。
    if (affectsHpMp(delta)) {
      const effStats = computeEffectiveStats(
        character.value.stats,
        character.value.potionStats,
        character.value.allocatedStats,
        bonusStats.value
      );
      character.value = recalculateHpMp(character.value, effStats);
    }
    await persistCharacter();
  }

  /**
   * 移除属性加成（装备卸下等，供其他模块直接调用）
   *
   * @param delta - 移除量（正值）
   * @param options - `transient: true` 表示回退战斗内临时加成（P20-002），口径同 `applyBonus`
   */
  async function removeBonus(delta: Partial<Stats>, options?: { transient?: boolean }): Promise<void> {
    if (!character.value) return;
    if (options?.transient) {
      bonusStats.value = computeBonusChange(bonusStats.value, delta, false);
      transientBonusStats.value = computeBonusChange(transientBonusStats.value, delta, false);
      return;
    }
    // P18-012：扣除量 > 当前 bonusStats 时，computeBonusChange 的 0 下限会把归属其他来源
    // （装备/套装/坐骑/天赋/药剂）的加成静默截掉，且装备侧只在穿卸时重新 applyBonus、
    // 不会自愈。此处不改算式（按来源分账为中期方案），先把被吞的量上报出来使其可观测。
    const swallowed = computeSwallowedBonusRemoval(bonusStats.value, delta);
    if (Object.keys(swallowed).length > 0) {
      const detail = (Object.keys(swallowed) as (keyof Stats)[])
        .map(k => `${k} 多扣 ${swallowed[k]}（当前 ${bonusStats.value[k] ?? 0}，请求 ${delta[k]}）`)
        .join('、');
      errorReporter.report(
        new Error(`bonusStats 移除下溢，已按 0 下限截断：${detail}`),
        'manual',
        {
          context: '属性加成移除量超过当前聚合值，其他来源加成可能被吞',
          characterId: currentCharacterId.value ?? undefined,
        },
      );
    }
    bonusStats.value = computeBonusChange(bonusStats.value, delta, false);
    // P20-008：与 applyBonus 同源判据（含 cha），对称性由同一函数保证而非注释约定
    if (affectsHpMp(delta)) {
      const effStats = computeEffectiveStats(
        character.value.stats,
        character.value.potionStats,
        character.value.allocatedStats,
        bonusStats.value
      );
      character.value = recalculateHpMp(character.value, effStats);
    }
    await persistCharacter();
  }

  // P12-006 修复：形态 HP 倍率控制（德鲁伊变形用）
  /** 设置形态 HP 倍率并钳制当前 HP */
  async function setFormHpMultiplier(multiplier: number): Promise<void> {
    formHpMultiplier.value = multiplier;
    // 倍率降低时钳制当前 HP 不超过新上限
    if (character.value && character.value.hp > maxHp.value) {
      character.value = { ...character.value, hp: maxHp.value };
      // P15-101 修复：钳制后的 hp 必须落盘，否则退出重进会以 DB 中未钳制的高值复活形态掉血
      await persistCharacter();
    }
  }

  /** 重置形态 HP 倍率为 1.0（退出战斗/角色切换时调用） */
  function resetFormHpMultiplier(): void {
    formHpMultiplier.value = 1;
  }

  // ==================== Action：四层属性（药剂层 / 升级层） ====================
  // 三个 Action 均委托 service.ts 中的纯函数（已 as 重命名为 *Pure）。
  // HP/MP 上限变更统一由本段 Action 调用 recalculateHpMp 处理，
  // 遵循"纯函数只更新对应层级字段，Store 统一重算"的分层约定（见 service.ts §四层属性注释）。

  /**
   * P15-119 修复：升级层属性变更的战斗态门禁。
   *
   * allocatedStats 会即时重算 maxHp / 战斗属性，战斗中允许调整等于每场战斗免费重配一次属性。
   * 采用动态 import 取 combatStore（与 logout 中 exploration/log 的取法一致），
   * 避免 character 与 combat 模块在静态导入上互相依赖。
   *
   * @returns 处于战斗中返回 true（调用方应直接拒绝本次变更）
   */
  async function isStatMutationBlockedByCombat(): Promise<boolean> {
    const { useCombatStore } = await import('@/modules/combat/store');
    return useCombatStore().isInCombat;
  }

  /**
   * 永久叠加药剂属性到药剂层（不可重置）
   *
   * 四层属性模型（见 plan.md §3.5）：
   * - 属性药剂的 `bonus` 通过 inventory.useItem 识别后调用本 Action
   * - 永久叠加到 `potionStats`，不提供对应的 remove 接口（不可逆设计）
   * - 与升级层 `allocatedStats` 隔离，`resetAllocatedStats` 不影响药剂层
   *
   * HP/MP 重算规则：当 `delta` 含 con/int/wis 时触发（HP←con，MP←int/wis）。
   * 当前 HP/MP 不超新上限；上限提升时不自动回满（避免"喝药剂=免费回血"的 exploit）。
   *
   * @param delta - 药剂提供的属性加成（如 { str: 1 }）
   */
  async function applyPotionBonus(delta: Partial<Stats>): Promise<void> {
    if (!character.value) return;
    character.value = applyPotionBonusPure(character.value, delta);
    // P20-008：与 applyBonus 同源判据（属性药剂含 cha 时同样需重算 maxMana）
    if (affectsHpMp(delta)) {
      const effStats = computeEffectiveStats(
        character.value.stats,
        character.value.potionStats,
        character.value.allocatedStats,
        bonusStats.value
      );
      character.value = recalculateHpMp(character.value, effStats);
    }
    await persistCharacter();
  }

  /**
   * 分配 1 点升级点数到指定属性
   *
   * 四层属性模型（见 plan.md §3.6）：
   * - `unallocatedPoints > 0` 时 `allocatedStats[stat]++`，`unallocatedPoints--`
   * - 影响 con/int/wis 时重算 HP/MP 上限
   * - 当前 HP/MP 不自动回满：分配 con 增加 maxHp 时当前 hp 不变（避免 exploit）
   *
   * P15-119 修复：战斗中拒绝分配。属性分配会即时改变 maxHp/命中/伤害等战斗参数，
   * 若战斗中可达则相当于"逐场免费调整属性"。当前 UI（CombatPopup 未挂载属性面板）虽不可达，
   * 仍按纵深防御在 Action 层加门禁，与项目内 `useCombatStore().isInCombat` 守卫口径一致。
   *
   * @param stat - 目标属性键（str/dex/con/int/wis/cha）
   * @returns 是否分配成功（点数不足、未登录或战斗中返回 false）
   */
  async function allocateStat(stat: keyof Stats): Promise<boolean> {
    if (!character.value || character.value.unallocatedPoints <= 0) return false;
    // P15-119 修复：战斗中禁止调整升级层属性（动态 import 避免 character ↔ combat 模块循环依赖）
    if (await isStatMutationBlockedByCombat()) return false;
    // P4-003 修复：属性已达 MAX_STAT 时拒绝分配，避免白耗点数
    // P6-057 修复：上限判定基于 effectiveStats（含 potionStats/bonusStats 的聚合值），
    // 避免属性已通过药剂/装备达到上限但仍消耗升级点
    if (effectiveStats.value[stat] >= MAX_STAT) return false;
    const newChar = allocateStatPure(character.value, stat);
    // P20-008 修复：原判据 `stat === 'con' || 'int' || 'wis'` 同样漏 cha（公式含 cha×2 法力），
    // 改为查 HP_MP_AFFECTING_STATS 清单，与 applyBonus/removeBonus/applyPotionBonus 同源
    const needsRecalc = HP_MP_AFFECTING_STATS.includes(stat);
    character.value = needsRecalc
      ? recalculateHpMp(
          newChar,
          computeEffectiveStats(newChar.stats, newChar.potionStats, newChar.allocatedStats, bonusStats.value)
        )
      : newChar;
    await persistCharacter();
    return true;
  }

  /**
   * 重置升级层已分配点数（完全免费）
   *
   * 四层属性模型（见 plan.md §3.6）：
   * - 将 `allocatedStats` 全部归零，已分配总量回收至 `unallocatedPoints`
   * - 不影响药剂层 `potionStats`（不可重置）
   * - 统一重算 HP/MP：玩家可能已分配 con/int/wis，重置后这些属性归零，maxHp/maxMana 可能降低
   *   当前 HP/MP 按原 `recalculateHpMp` 规则截断到新上限
   *
   * P15-119 修复：与 allocateStat 同样加战斗态门禁（免费洗点风险更高）；
   * 返回值由 void 放宽为 boolean 以便调用方/测试判定被拒，现有调用方忽略返回值，行为不变。
   *
   * @returns 是否重置成功（未登录或战斗中返回 false）
   */
  async function resetAllocatedStats(): Promise<boolean> {
    if (!character.value) return false;
    // P15-119 修复：战斗中禁止免费洗点
    if (await isStatMutationBlockedByCombat()) return false;
    const newChar = resetAllocatedStatsPure(character.value);
    // 重置必然可能影响 con/int/wis（玩家可能点了这些属性），统一重算
    character.value = recalculateHpMp(
      newChar,
      computeEffectiveStats(newChar.stats, newChar.potionStats, newChar.allocatedStats, bonusStats.value)
    );
    await persistCharacter();
    return true;
  }

  // ==================== Action：种族/职业变更 ====================
  // setRace/setClass 共用模式：校验兼容性 → 更新内部 bonus → 重算基础属性 → 重算衍生属性 → 持久化
  // P3-100 修复：与 createCharacter 中已有的 isClassFactionCompatible 校验对齐，
  //              补全 setRace/setClass 缺失的兼容性校验，防止绕过 UI 直接调用 store 导致非法组合。

  /** 设置种族 */
  async function setRace(race: RaceType): Promise<void> {
    if (!character.value) return;
    const raceData = racesData.value[race];
    if (!raceData) return;
    // P3-100 修复：校验种族与当前角色阵营兼容（如 alliance 角色不可切到 horde 种族 orc）
    if (!isRaceFactionCompatible(raceData, character.value.factionId)) {
      throw new Error(`种族「${raceData.name}」不支持阵营「${character.value.factionId}」`);
    }
    // P11-100 修复：校验种族与当前角色职业兼容（与 setClass 对齐）
    const cls = classesData.value[character.value.classId];
    if (cls && !isClassRaceCompatible(cls, race)) {
      throw new Error(`种族「${raceData.name}」不支持职业「${cls.name}」`);
    }
    raceBonus.value = raceData?.bonus || {};
    character.value = {
      ...character.value,
      raceId: race,
      stats: computeInitialStats(raceBonus.value, classBonus.value)
    };
    const effStats = computeEffectiveStats(
      character.value.stats,
      character.value.potionStats,
      character.value.allocatedStats,
      bonusStats.value
    );
    character.value = recalculateHpMp(character.value, effStats);
    await persistCharacter();
  }

  /** 设置职业 */
  async function setClass(classIdParam: ClassType): Promise<void> {
    if (!character.value) return;
    const classData = classesData.value[classIdParam];
    if (!classData) return;
    // P3-100 修复：校验职业与当前角色阵营和种族均兼容
    if (!isClassFactionCompatible(classData, character.value.factionId)) {
      throw new Error(`职业「${classData.name}」不支持阵营「${character.value.factionId}」`);
    }
    if (!isClassRaceCompatible(classData, character.value.raceId)) {
      throw new Error(`职业「${classData.name}」不支持种族「${character.value.raceId}」`);
    }

    // P14-302 修复：转职时清除旧职业天赋加成和分配
    if (character.value.classId !== classIdParam) {
      const { useTalentStore } = await import('./talents/store');
      const talentStore = useTalentStore();
      // reset 内部调用 removeStatBonusesFromCharacter 清除旧职业 stat_bonus
      // P15-103 修复：reset 改为 async，await 确保 stat_bonus 移除与宠物回锁串行完成后再改职业
      await talentStore.reset();
      // 清除角色数据中的旧天赋分配
      character.value = { ...character.value, talentAllocations: {} };
      // P15-116 修复：reset 会把 currentClassId 置空且无重建路径，转职后天赋界面读不到新职业树
      // （可用点数恒为 0、learn 全部被拒）。与 GameBootstrap 的加载路径对齐，按新职业重新初始化。
      // 新职业从 0 点起步，故不传 savedAllocations（上方已清空 talentAllocations）。
      await talentStore.initialize(classIdParam, character.value.level);
    }

    classBonus.value = classData?.bonus || {};
    character.value = {
      ...character.value,
      classId: classIdParam,
      stats: computeInitialStats(raceBonus.value, classBonus.value)
    };
    const effStats = computeEffectiveStats(
      character.value.stats,
      character.value.potionStats,
      character.value.allocatedStats,
      bonusStats.value
    );
    character.value = recalculateHpMp(character.value, effStats);
    await persistCharacter();
  }

  /** 设置角色名称 */
  async function setName(nameStr: string): Promise<void> {
    if (!character.value) return;
    // P14-309 修复：与 createCharacter 一致，校验名称非空
    if (!nameStr || !nameStr.trim()) return;
    const id = currentCharacterId.value;
    if (!id) return;
    const trimmedName = nameStr.trim();
    character.value = { ...character.value, name: trimmedName };
    // 通过主键精确更新角色列表项（浅拷贝 DB 返回对象，避免直接 mutate 持久化层引用）
    const item = await characterDbService.getCharacterListItem(id);
    if (item) {
      const updatedItem = { ...item, name: trimmedName };
      await characterDbService.saveCharacterListItem(updatedItem);
    }
    await persistCharacter();
    // P1-22 修复：刷新 characterList，确保 UI 显示最新名称
    await loadCharacterList();
  }

  /** 重置角色 */
  async function reset(): Promise<void> {
    if (!character.value) return;
    // plan §5.3：reset 一并清空 mountChoices，需先从 bonusStats 扣除当前坐骑 bonus
    // 直接操作 bonusStats 避免多次 recalculateHpMp/persist，最终由本 Action 统一 recalc + persist
    // P15-962：扣除以上次实际固化的加成快照为准（失效方向 ID 同样能全额扣除并上报）
    const oldMountBonus = getMountBonusDeduction(character.value);
    if (Object.keys(oldMountBonus).length > 0) {
      bonusStats.value = computeBonusChange(bonusStats.value, oldMountBonus, false);
    }

    // P13-005 修复：天赋 stat_bonus 是以 applyBonus 固化进 bonusStats 的聚合值，
    // 原 reset 只清 character.talentAllocations，已固化的加成不回退 → 重置后属性永久虚高。
    // 与转职路径（P14-302）同法：动态 import 规避 store 循环依赖；talentStore.reset()
    // 内部按 lastAppliedStats 基线全额扣除 stat_bonus 并回锁天赋来源宠物。
    // 装备加成按设计保留：装备仍穿在身上，其加成由装备系统持有，卸下时自然回退。
    const { useTalentStore } = await import('./talents/store');
    await useTalentStore().reset();

    const race = racesData.value[character.value.raceId];
    const cls = classesData.value[character.value.classId];
    raceBonus.value = race?.bonus || {};
    classBonus.value = cls?.bonus || {};
    character.value = {
      ...character.value,
      level: 1,
      exp: 0,
      expToNextLevel: getExpForLevel(2),
      stats: computeInitialStats(raceBonus.value, classBonus.value),
      // 四层属性：重置到 1 级角色状态（药剂层保留，因不可重置；升级层清零）
      // 注：potionStats 不清零，遵循"药剂层不可重置"设计原则
      allocatedStats: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
      unallocatedPoints: 0,
      // 坐骑配置：一并清空（plan §5.3）；bonus 已在上方扣除
      // P15-962：固化加成快照同步清空（bonus 已全额扣除，快照归零）
      mountChoices: [null, null, null, null, null],
      mountBonusApplied: {},
      // P9-081 修复：重置时清除天赋分配，回到 1 级角色状态（无天赋点）
      talentAllocations: {},
    };
    const effStats = computeEffectiveStats(
      character.value.stats,
      character.value.potionStats,
      character.value.allocatedStats,
      bonusStats.value
    );
    character.value = recalculateHpMp(character.value, effStats);
    // 重置后回满 HP/MP（更新 maxHp/maxMpa 后同步当前值到上限）
    character.value = { ...character.value, hp: character.value.maxHp, mana: character.value.maxMana };
    await persistCharacter();
    // P15-110 修复：等级已重置为 1 并落盘，同步刷新内存列表条目
    syncCharacterListLevel(1);
  }

  // ==================== Action：坐骑配置 ====================
  // plan §5.1/§5.2：setMountChoice/resetMountChoices 通过 applyBonus/removeBonus 机制应用坐骑 bonus。
  // 战斗中校验已省略：CharacterInfoPopup 在战斗界面不展示，UI 层天然无法修改坐骑（用户确认）。
  // 优化：直接操作 bonusStats.value 并统一 recalculateHpMp + persistCharacter，
  //       避免调用 applyBonus/removeBonus 触发两次 persist。

  /**
   * P15-962 修复：计算本次需从 bonusStats 扣除的坐骑加成（三处扣除路径统一入口）。
   *
   * 扣除基准 = 上一次实际固化的加成快照 character.mountBonusApplied
   *（setMountChoice 应用加成时写入的实际值），而非重算后的 computeMountBonus 结果。
   * 原因：computeMountBonus 对失效方向 ID（配置版本变更/后台删除）静默跳过，
   * 若扣除也用重算结果，失效 ID 已固化进 bonusStats 的加成将永远扣不掉，
   * 属性永久虚高且 UI 坐骑层显示 0；改以固化快照为准后可全额扣除并自愈。
   * 旧存档无此字段（undefined）时回退为按当前选择重算（best-effort，无法恢复未知值）。
   *
   * 副作用：检测到失效方向 ID 时，通过 errorReporter 上报中文上下文，
   * 并以 toast 提示用户属性加成已自动修正。
   */
  function getMountBonusDeduction(char: Character): Partial<Stats> {
    const invalidIds = (char.mountChoices ?? []).filter(
      (id): id is string => !!id && !getMountOptionById(id),
    );
    if (invalidIds.length > 0) {
      // P15-962：遇失效 ID 按上次固化值全额扣除并自愈，先上报与提示
      errorReporter.report(new Error(`坐骑方向配置已失效: ${invalidIds.join(', ')}`), 'manual', {
        context: '坐骑方向 ID 已从配置中移除（版本变更或后台删除），本次扣除按上次固化的加成值全额执行，属性加成已自动修正',
        characterId: currentCharacterId.value ?? undefined,
        invalidOptionIds: invalidIds,
      });
      storeToast?.({
        message: '坐骑配置已失效，属性加成已自动修正',
        type: 'warning',
        duration: 3000,
      });
    }
    return char.mountBonusApplied ?? computeMountBonus(char.mountChoices ?? []);
  }

  /**
   * 购买坐骑档位（P17-014：坐骑获取成本）
   *
   * 门禁：档位索引合法、等级已解锁、未购买过、金币足够（经 spendGold 扣款）。
   * 成功后写入 mountPurchasedTiers 并持久化；重复购买/金币不足返回 false（不重复扣款）。
   *
   * @param tierIndex - 档位索引（0-4，对应 common/uncommon/rare/epic/legendary）
   * @returns 是否购买成功
   */
  async function buyMountTier(tierIndex: number): Promise<boolean> {
    if (!character.value) return false;
    if (tierIndex < 0 || tierIndex >= MOUNT_TIERS.length) return false;
    const tierMeta = MOUNT_TIERS[tierIndex];
    if (!isTierUnlocked(tierIndex, character.value.level)) return false;
    const purchased = character.value.mountPurchasedTiers ?? [];
    if (purchased.includes(tierIndex)) return false;

    // P19-011 修复：「已购标记」与扣款收进同一同步段——先占位再 `await spendGold`。
    // 原实现先扣款、await 之后才写标记，IndexedDB 写入窗口内的第二次点击读到的仍是
    // 旧数组，幂等门禁失效 → 档位价格被扣两次而标记只记一条，且无提示无回滚。
    // 扣款失败（金币不足 / 落库异常）时回滚占位，标记与金币保持一致。
    character.value = { ...character.value, mountPurchasedTiers: [...purchased, tierIndex] };
    let paid: boolean;
    try {
      paid = await spendGold(tierMeta.price);
    } catch (err) {
      character.value = { ...character.value, mountPurchasedTiers: purchased };
      throw err;
    }
    if (!paid) {
      character.value = { ...character.value, mountPurchasedTiers: purchased };
      return false;
    }
    await persistCharacter();
    return true;
  }

  /**
   * 设置某档坐骑方向
   *
   * 流程：
   * 1. 校验档位索引合法性、档位解锁、optionId 合法性、tier 匹配
   * 2. 计算旧总 bonus 并从 bonusStats 扣除
   * 3. 更新 mountChoices[tierIndex]
   * 4. 计算新总 bonus 并叠加到 bonusStats
   * 5. 重算 HP/MP（坐骑 bonus 可能含 con/int/wis）并持久化
   *
   * @param tierIndex - 档位索引（0-4，对应 common/uncommon/rare/epic/legendary）
   * @param optionId - 方向 ID（如 `common_str`），传 null 表示取消该档选择
   * @throws 档位索引越界、档位未解锁、optionId 无效、tier 不匹配时抛错
   */
async function setMountChoice(tierIndex: number, optionId: string | null): Promise<void> {
    if (!character.value) return;

    // 校验档位索引合法性
    if (tierIndex < 0 || tierIndex >= MOUNT_TIERS.length) {
      throw new Error(`无效档位索引: ${tierIndex}`);
    }
    const tierMeta = MOUNT_TIERS[tierIndex];

    // 校验档位解锁
    if (!isTierUnlocked(tierIndex, character.value.level)) {
      throw new Error(`档位 ${tierMeta.label} 未解锁（需 ${tierMeta.unlockLevel} 级）`);
    }

    // P17-014：档位购买门禁——未购买的档位不可选用（取消选择不受限）
    if (optionId !== null && !(character.value.mountPurchasedTiers ?? []).includes(tierIndex)) {
      throw new Error(`档位 ${tierMeta.label} 坐骑尚未购买（需 ${tierMeta.price} 金币）`);
    }

    // 校验方向合法性（optionId 为 null 表示取消选择，跳过此校验）
    if (optionId !== null) {
      const option = getMountOptionById(optionId);
      if (!option) {
        throw new Error(`无效坐骑方向: ${optionId}`);
      }
      if (option.tier !== tierMeta.tier) {
        throw new Error(`方向 ${option.name}（${optionId}）不属于档位 ${tierMeta.label}`);
      }
    }

    // P15-962：扣除基准为上次实际固化的加成快照（检测失效方向 ID 时上报并 toast）
    const oldBonus = getMountBonusDeduction(character.value);
    if (Object.keys(oldBonus).length > 0) {
      bonusStats.value = computeBonusChange(bonusStats.value, oldBonus, false);
    }

    // 更新选择
    const newChoices = [...character.value.mountChoices];
    // 长度兜底：旧存档迁移或异常数据可能导致 mountChoices 长度不足 5
    while (newChoices.length < MOUNT_TIERS.length) newChoices.push(null);
    newChoices[tierIndex] = optionId;
    // P15-962：自愈 —— 同步清理其他档位中已从配置移除的失效方向 ID，
    // 避免其 UI 仍显示已选中但对应加成已被扣除的不一致状态
    for (let i = 0; i < newChoices.length; i++) {
      const choiceId = newChoices[i];
      if (choiceId && !getMountOptionById(choiceId)) newChoices[i] = null;
    }

    // 计算新总 bonus 并叠加
    const newBonus = computeMountBonus(newChoices);
    // P15-962：将本次实际叠加进 bonusStats 的加成固化为快照，作为下次扣除基准
    character.value = { ...character.value, mountChoices: newChoices, mountBonusApplied: newBonus };
    if (Object.keys(newBonus).length > 0) {
      bonusStats.value = computeBonusChange(bonusStats.value, newBonus, true);
    }

    // 重算 HP/MP（坐骑 bonus 可能含 con/int/wis）
    const effStats = computeEffectiveStats(
      character.value.stats,
      character.value.potionStats,
      character.value.allocatedStats,
      bonusStats.value
    );
    character.value = recalculateHpMp(character.value, effStats);

    await persistCharacter();
  }

  /**
   * 重置所有坐骑选择
   *
   * 非战斗中随时可调用，无需消耗资源（plan §5.3）。
   * 流程：扣除当前总 bonus → 清空 mountChoices → 重算 HP/MP → 持久化。
   */
  async function resetMountChoices(): Promise<void> {
    if (!character.value) return;

    // P15-962：扣除基准为上次实际固化的加成快照（检测失效方向 ID 时上报并 toast）
    const oldBonus = getMountBonusDeduction(character.value);
    if (Object.keys(oldBonus).length > 0) {
      bonusStats.value = computeBonusChange(bonusStats.value, oldBonus, false);
    }

    // 清空选择（P15-962：固化加成快照同步清空，bonus 已全额扣除）
    character.value = {
      ...character.value,
      mountChoices: [null, null, null, null, null],
      mountBonusApplied: {},
    };

    // 重算 HP/MP
    const effStats = computeEffectiveStats(
      character.value.stats,
      character.value.potionStats,
      character.value.allocatedStats,
      bonusStats.value
    );
    character.value = recalculateHpMp(character.value, effStats);

    await persistCharacter();
  }

  // ==================== Action：死亡与复活 ====================

  /**
   * 处理角色死亡
   *
   * P2-57 设计说明：角色死亡后自动复活（由 computeResurrection 统一处理经验惩罚等状态重置）。
   * 这是有意设计：死亡惩罚为损失部分本级经验 + 半血复活，而非永久死亡。
   * 若未来需要"永久死亡"模式，可在 config 中添加配置项控制此行为。
   */
  async function handleDeath(): Promise<void> {
    if (!character.value) return;

    eventBus.emit(GameEvents.CHARACTER_DEATH, { cause: 'death' });

    // P11-101 修复：移除复活前的 persistCharacter() 调用，避免 hp=0 落盘后崩溃导致角色永久卡死。
    // resurrect() 内部已调用 persistCharacter() 持久化复活后的状态。
    // 自动复活（由 computeResurrection 统一处理经验清零等状态重置）
    await resurrect();
  }

  /** 复活角色 */
  async function resurrect(): Promise<void> {
    if (!character.value) return;
    character.value = computeResurrection(character.value);
    eventBus.emit(GameEvents.CHARACTER_RESURRECTED, {
      newHp: character.value.hp,
      newMp: character.value.mana
    });
    await persistCharacter();
  }

  // ==================== Action：获取数据 ====================

  function getCharacterId(): string | null {
    return currentCharacterId.value;
  }

  function getCharacterData(): Character | null {
    return character.value;
  }

  // ==================== Action：导出/导入存档 ====================
  // 这些方法仅为薄委托，将调用转发给 data 模块的专业 Service
  // 放在 character store 中是为了方便 UI 组件通过单一 Store 入口访问

  /** 导出存档：委托给 BackupService 导出 JSON 文件 */
  async function exportBackup(): Promise<void> {
    await backupService.exportBackup();
  }

  /** 验证导入存档文件：委托给 ImportService */
  async function validateImportBackup(file: File): Promise<ValidationResult> {
    return importService.validateBackup(file);
  }

  /** 导入存档：委托给 ImportService 执行数据导入 */
  async function importBackup(file: File): Promise<ImportResult> {
    return importService.importBackup(file);
  }

  /** 修复基础数据：清空所有 config 表并重新导入默认数据 */
  async function repairBaseData(): Promise<void> {
    await dataInitializer.reinitializeData();
  }

  return {
    // 状态
    currentCharacterId,
    character,
    characterList,
    bonusStats,
    raceBonus,
    classBonus,
    factionsData,
    racesData,
    classesData,

    // 计算属性
    isLoggedIn,
    effectiveStats,
    statsBreakdown,
    attributes,
    level, exp, expToNextLevel, expPercentage,
    hp, maxHp, baseMaxHp, hpPercentage,
    formHpMultiplier, setFormHpMultiplier, resetFormHpMultiplier,
    mana, maxMana, manaPercentage,
    gold, name,
    factionId, raceId, classId,
    factionName, raceName, className,
    raceIcon, factionIcon, classIcon,
    factionColor, classColor, classAttackType,

    // Action
    initialize,
    loadCharacterList,
    createCharacter,
    selectCharacter,
    deleteCharacter,
    logout,
    takeDamage,
    receiveHeal,
    setHp,
    changeMp,
    setMp,
    gainExp,
    gainGold,
    spendGold,
    applyBonus,
    removeBonus,
    // P20-002：战斗内临时加成账本（供测试与诊断断言，不落库）
    transientBonusStats,
    persistCharacter,
    setPetDataProvider,
    // 四层属性 Action
    applyPotionBonus,
    allocateStat,
    resetAllocatedStats,
    // 坐骑配置 Action
    setMountChoice,
    resetMountChoices,
    buyMountTier,
    setRace,
    setClass,
    setName,
    reset,
    handleDeath,
    resurrect,
    getCharacterId,
    getCharacterData,
    exportBackup,
    validateImportBackup,
    importBackup,
    repairBaseData
  };
});
