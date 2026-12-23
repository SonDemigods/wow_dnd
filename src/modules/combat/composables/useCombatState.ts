/**
 * 战斗状态 Composable
 * 
 * 从 combat store 提取的响应式状态、计算属性和基础状态操作函数。
 * 作为战斗模块的单一状态持有者，供其他 composable 和 store 使用。
 */
import { ref, computed, shallowRef, watch } from 'vue';
import type { CombatState, CombatResult, CombatLog, CombatLootEntry, CombatPartyUnit, CombatRemoteEnemyUnit, CombatRemotePetUnit, CombatTurn } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import type { BossIntro, BossInstance } from '@/modules/boss';
import type { Effect, EffectContainer, DamageType } from '../effects';
import type { ResourceSystem } from '../resources';
import type { ICombatContext } from '../combatContext';
import type { AreaLootPool } from '@/modules/exploration/types';
import { isBossCombat, computePositionDamageMultiplier, type EnemySlot } from '../service';
import {
  createEmptyContainer,
  createDefaultRegistry,
  EffectHandlerRegistry,
  addEffectToContainer
} from '../effects';
import { BossPhaseManager } from '@/modules/boss';

// ARCH-6：需完整上下文（读 enemy.getEnemyById；写 enemy.deleteEnemy）
export function useCombatState(ctx: ICombatContext) {
  // ==================== 响应式状态 ====================

  /** 当前战斗状态 */
  const state = ref<CombatState>('idle');

  /** 当前敌人 ID 列表（数据存在 enemiesStore 缓存中） */
  const enemyIds = ref<string[]>([]);

  /** 当前目标敌人 ID */
  const targetEnemyId = ref<string | null>(null);

  /** Boss 阶段管理器（按敌人 ID 索引） */
  const bossPhaseManagers = new Map<string, BossPhaseManager>();
  /**
   * Boss 实例映射（按敌人 ID 索引，阶段三 3.5 新增）
   *
   * 收口 Boss 运行时状态（shield/invulnerable/reflectDamage 等 12 个字段）。
   * combat 模块通过此 Map 获取 BossInstance，访问 runtime 状态，
   * 替代原先散落在 EnemyInstance 顶层的运行时字段。
   */
  const bossInstances = new Map<string, BossInstance>();
  /** Boss 出场演出数据（按敌人 ID 索引，战斗开始后立即清空） */
  const bossIntros = ref<Record<string, BossIntro>>({});
  /** 敌人位置映射（enemyId -> { row: 'front'|'back', col: 0-2 }），3×2 网格布局 */
  const enemyPositions = ref<Record<string, EnemySlot>>({});

  /** 当前回合（'pet' 为召唤物回合，玩家不可操作；'remote' 为联机队友回合） */
  const turn = ref<CombatTurn>('player');

  /** 当前回合数 */
  const turnCount = ref(0);

  /** 当前战斗 ID */
  const combatId = ref('');

  /** 战斗日志 */
  const combatLogs = ref<CombatLog[]>([]);

  /** 战斗结果（供 UI 结果弹窗展示） */
  const combatResult = ref<CombatResult | null>(null);

  /** 获得经验值（供 UI 结果弹窗展示） */
  const expGained = ref(0);

  /** 获得金币（供 UI 结果弹窗展示） */
  const goldGained = ref(0);

  /**
   * 本局不发放任何收益（N5 PvP 对战）
   *
   * 由 startCombat 的 options 写入、随 resetState 清空。友谊赛零奖励是设计稿 8.4 的
   * 明确口径（避免「自报结算刷收益」的 exploit），因此胜利路径必须整体跳过
   * 经验/金币入账、掉落与击杀类任务上报——即使数值本身是 0，`gainExp(0)` 仍会
   * 触发一次角色写档，结算面板也会出现「获得 0 经验值」这种误导性文案。
   */
  const noRewards = ref(false);

  /**
   * 本局战利品明细（P20-027，供结算面板展示）
   *
   * 由 `useLootHandler.addItemToInventory` 在入袋当下写入，`resetCombatState` 随其他
   * 结算字段一并清空。只用于展示，不参与发奖判定。
   */
  const combatLoot = ref<CombatLootEntry[]>([]);

  /** 行动顺序（按速度排序的单位ID列表） */
  const initiativeOrder = ref<string[]>([]);

  /** 当前行动序号索引 */
  const currentInitiativeIndex = ref(0);

  /** 战斗速度倍率 */
  const combatSpeed = ref<1 | 2>(1);

  /** 玩家当前效果容器（Buff/Debuff） */
  const playerEffects = ref<EffectContainer>(createEmptyContainer());

  /** 敌人效果容器映射（敌人ID -> 效果容器，用于护盾等临时效果） */
  const enemyEffects = ref<Record<string, EffectContainer>>({});

  /** 效果系统注册表（单例，注册全部 14 种处理器） */
  const effectRegistry = new EffectHandlerRegistry();
  createDefaultRegistry(effectRegistry);

  /** 敌人回合延迟定时器 ID（ref，确保 resetState 和 useInitiative 操作同一引用） */
  const turnTimerId = ref<number | null>(null);

  /**
   * Boss 介绍延迟定时器 ID（ref，确保 startCombat 和 resetState/endCombat 操作同一引用）
   *
   * startCombat 中通过 setTimeout 延迟 300ms 触发 COMBAT_BOSS_INTRO 事件，
   * 若战斗在 300ms 内结束（如玩家立即逃跑），需在 resetState 中清理该定时器，
   * 否则会向已结束的战斗 UI 推送 Boss 介绍数据。
   */
  const bossIntroTimerId = ref<number | null>(null);

  /**
   * 玩家资源系统列表（按职业创建，空数组表示使用默认 MP 系统）
   * 使用 shallowRef 避免对 ResourceSystem 实例做深度响应式追踪
   */
  const resourceSystems = shallowRef<ResourceSystem[]>([]);

  /**
   * 当前战斗的区域掉落池（普通怪物掉落用）
   * 由 startCombat 从探索模块传入，Boss 不使用此池
   */
  const lootPool = shallowRef<AreaLootPool | null>(null);

  /**
   * 联机队友单位（N1 战斗协作，房主侧）
   *
   * 空数组是本字段唯一的"单人模式"判据：先攻序、速度、回合推进三处的队友分支
   * 全部由它守卫，因此不联机时战斗引擎行为与改造前逐帧一致。
   *
   * 生命周期归属「房间」而非「单场战斗」：由 net 模块按队友快照经 `setPartyUnits`
   * 注入，成员变化时同步、离房时清空，`resetState` 不动它（理由见该处注释）。
   */
  const partyUnits = ref<CombatPartyUnit[]>([]);

  /**
   * 远控敌方单位（N5 PvP 对战，房主侧）
   *
   * 与 `partyUnits` 完全同构：**空集合是本字段唯一的「非对战模式」判据**，
   * 先攻序的敌方分流与敌人 AI 的兜底守卫都由它把关，因此不打 PvP 时
   * 战斗引擎行为与改造前逐帧一致。
   *
   * 生命周期同样归属「房间」而非单场战斗：由 net 模块在开局前注入、离房时清空，
   * `resetState` 不动它（理由同 `partyUnits`，见上方注释）。
   */
  const remoteEnemyUnits = ref<CombatRemoteEnemyUnit[]>([]);

  /**
   * 客侧宠物单位（N6 PvP 对战，房主侧）
   *
   * 与 `remoteEnemyUnits` 同构：**空集合是本字段唯一的「无客侧宠物」判据**，
   * 先攻序的宠物分支、目标归类、胜负口径三处的宠物分流都由它把关，
   * 因此不并入客侧宠物时（单机 / 协作 / 无宠物对战）引擎行为逐帧不变。
   *
   * 生命周期：召唤成立时由 net 运行时注入、阵亡 / 持续耗尽时摘除；
   * 离房 / dispose 时整体清空。与 `remoteEnemyUnits` 一样**不随 `resetState` 清空**
   * （归属「房间」而非单场战斗），由 net 侧收口。
   *
   * 注意：宠物敌人实例本身在 `enemyIds` / enemy store 里（这才让点选目标、AOE、
   * 快照投影零改动复用），本数组只是「它是某位客侧玩家的宠物」的平行标记。
   */
  const remotePetUnits = ref<CombatRemotePetUnit[]>([]);

  /**
   * 客侧宠物的重召冷却（peerId → 剩余回合）
   *
   * 不能记在 `CombatRemotePetUnit` 上：宠物阵亡后记录就被摘除了，而冷却必须活到那时之后。
   * 与单机 petStore 的 `resummonCooldown` 同口径（阵亡才给、持续耗尽离场不给）。
   */
  const remotePetResummonCooldowns = ref<Record<string, number>>({});

  // ==================== 计算属性 ====================

  /** 是否正在战斗中 */
  const isInCombat = computed(() => state.value === 'fighting');

  /**
   * 敌人列表（从 enemiesStore 缓存实时读取，自动响应 HP 变化）
   * 不再维护本地副本，数据源唯一
   */
  const enemies = computed<EnemyInstance[]>(() =>
    enemyIds.value.map(id => ctx.enemy.getEnemyById(id)).filter((e): e is EnemyInstance => e !== null && e !== undefined)
  );

  /** 存活敌人列表 */
  const aliveEnemies = computed(() => enemies.value.filter(e => e.hp > 0));

  /**
   * 「我方」可攻击的存活敌人集合（N6 收尾：协作客侧宠物并入房主引擎）
   *
   * 协作模式下队友的宠物与野怪同库同列（为的是白嫖点选 / AOE / 快照投影 / 死亡清理
   * 整条敌人链路），代价是它会出现在**每一个**「取存活敌人」的入口：锁定目标、
   * 目标回落、技能 AOE 全体、本机宠物的策略目标与范围技能。本 computed 是这些
   * 入口的唯一收口：只剔 `side === 'friendly'` 的宠物，其余逐帧不变。
   *
   * 与 `outcomeEnemies` 的分工：那个管「胜负看谁」，本 computed 管「谁能被打」。
   *
   * 无友方宠（单机 / 对战 / 协作尚未召宠）时**恒等返回原引用**——既省一次数组拷贝，
   * 也让测试能直接断言 `attackableEnemies === aliveEnemies` 钉住「零改动」。
   */
  const attackableEnemies = computed<EnemyInstance[]>(() => {
    if (!remotePetUnits.value.some(u => u.side === 'friendly')) return aliveEnemies.value;
    const friendlyIds = new Set(
      remotePetUnits.value.filter(u => u.side === 'friendly').map(u => u.enemyId)
    );
    return aliveEnemies.value.filter(e => !friendlyIds.has(e.id));
  });

  /**
   * 胜负判定用的敌人集合（N6：客侧宠物不参与「全敌死亡」的胜负口径）
   *
   * 对战语义：胜负只看**化身**生死。客侧宠物是敌方侧实体、可被点选与集火，
   * 但它不是「对手」——化身已死而宠物还活着时，对局必须正常收场（客侧胜），
   * 不能任由一只宠物拖着对局不走。
   *
   * `remotePetUnits` 为空（单机 / 协作 / 无宠物对战）时本 computed 恒等返回
   * `enemies`，胜负路径逐帧不变；判定点全部改用它，收场口径只此一处。
   */
  const outcomeEnemies = computed<EnemyInstance[]>(() => {
    if (remotePetUnits.value.length === 0) return enemies.value;
    const petIds = new Set(remotePetUnits.value.map(u => u.enemyId));
    return enemies.value.filter(e => !petIds.has(e.id));
  });

  /** 存活队友单位（进先攻序的集合） */
  const alivePartyUnits = computed(() => partyUnits.value.filter(u => u.alive && u.hp > 0));

  /** 是否存在 Boss 敌人 */
  const hasBossEnemy = computed(() => enemies.value.some(e => isBossCombat(e)));

  /**
   * 当前攻击目标（存活集合内：优先选择的目标 > 第一个存活敌人）
   *
   * P20-001 修复：`find` 必须跑在 aliveEnemies 上。原实现跑在全量 enemies（含 hp≤0 的尸体），
   * 只要 targetEnemyId 仍指向刚死的敌人就永远命中尸体，末尾的 `|| aliveEnemies[0]` 兜底形同虚设，
   * 玩家连点「普通攻击」时伤害全打在灰化尸体上、本回合白耗。
   */
  const currentTarget = computed(
    () => attackableEnemies.value.find(e => e.id === targetEnemyId.value) || attackableEnemies.value[0] || null
  );

  // ==================== 内部：目标回落 ====================

  /**
   * 锁定目标已不存活时把 targetEnemyId 回落到首个存活敌人（无存活敌人则置空）
   *
   * P20-001 修复：击杀来源有玩家普攻/技能/AOE/物品/宠物撕咬/DOT/荆棘反伤/调试命令等多条路径，
   * 在每个死亡点各写一遍回落逻辑必然漂移，故本函数是全库唯一的「目标回落」写入点，
   * 统一由下方 watch(attackableEnemies) 触发（敌人实例删除、Boss 复活后再死也都会触发）。
   *
   * 只在「当前锁定的目标已不存活」时回落：targetEnemyId 为 null 表示玩家尚未手动锁定，
   * 自动目标由 currentTarget 的 `|| attackableEnemies[0]` 兜底提供，此处不代为选中，
   * 以免每次存活集合变化就覆盖玩家的手动选择。
   *
   * N6 收尾：判据同样跑在 `attackableEnemies` 上——协作宠物也在 `aliveEnemies` 里，
   * 若仍按存活集合判定，锁定过宠物的玩家会「回落」到一只打不得的友方宠身上。
   */
  function retargetIfDead(): void {
    const lockedId = targetEnemyId.value;
    if (lockedId === null) return;
    if (attackableEnemies.value.some(e => e.id === lockedId)) return;
    targetEnemyId.value = attackableEnemies.value[0]?.id ?? null;
  }

  // P20-001：存活集合变化（任意来源的死亡 / 实例删除 / Boss 复活后再死亡）即回落锁定目标
  // N6 收尾：源换成 `attackableEnemies`（无友方宠时与 `aliveEnemies` 恒等同一引用），
  // 友方宠的召入 / 离场因此也能触发一次回落校正
  watch(attackableEnemies, retargetIfDead);

  // ==================== 内部：重置核心状态 ====================

  /**
   * 重置所有战斗状态到初始值（公共底层逻辑，供 cleanup() 和 reset() 复用）
   */
  function resetState(): void {
    if (turnTimerId.value !== null) {
      clearTimeout(turnTimerId.value);
      turnTimerId.value = null;
    }
    if (bossIntroTimerId.value !== null) {
      clearTimeout(bossIntroTimerId.value);
      bossIntroTimerId.value = null;
    }

    state.value = 'idle';
    enemyIds.value = [];
    targetEnemyId.value = null;
    turn.value = 'player';
    turnCount.value = 0;
    combatId.value = '';
    combatLogs.value = [];
    combatResult.value = null;
    expGained.value = 0;
    goldGained.value = 0;
    noRewards.value = false;
    combatLoot.value = [];
    // 重置先攻顺序与索引（修复：原 resetState 漏重置，导致 cleanup 后残留旧行动顺序）
    initiativeOrder.value = [];
    currentInitiativeIndex.value = 0;
    playerEffects.value = createEmptyContainer();
    enemyEffects.value = {};
    bossPhaseManagers.clear();
    bossInstances.clear();
    bossIntros.value = {};
    enemyPositions.value = {};
    // 清理资源系统（释放引用，便于 GC）
    resourceSystems.value = [];
    lootPool.value = null;
    // 注意：**不清空 partyUnits**。队友集合的生命周期属「房间」而非「单场战斗」，
    // 由 net 模块在成员变化时同步、在离房 / dispose 时清空。
    // 若在此清空，探索触发的下一场战斗会在 net 来得及重同步之前以纯单人阵容开局。
    // P2 BIZ-1 修复：重置战斗速度，避免上一场 2x 速度残留到新战斗
    combatSpeed.value = 1;
  }

  // ==================== Action：清理 & 重置 ====================

  /**
   * 清理战斗状态（含删除本场全部敌人实例）
   *
   * P15-714 修复：原实现只删 `hp <= 0` 的敌人，逃跑/存活敌人连同其 skillCooldowns
   * 跨战斗滞留在 enemy store 缓存里，且 enemy store 的批量清理入口零调用，
   * 缓存随战斗场次无界增长。现按 enemyIds 快照逐个删除本场敌人，
   * 缓存回收不再依赖敌人是否死亡。
   *
   * 前置约束：调用方（combat/store.endCombat）的经验/金币/掉落/任务结算
   * 均在 cleanup 之前完成，此处删除实例不影响结算。
   */
  function cleanup(): void {
    // 快照 enemyIds：deleteEnemy 会改动 enemy store 状态，遍历 computed 的实时视图不安全
    for (const enemyId of [...enemyIds.value]) {
      ctx.enemy.deleteEnemy(enemyId);
    }
    resetState();
  }

  /**
   * 重置战斗状态（公开方法，不删除敌人数据）
   */
  function reset(): void {
    resetState();
  }

  // ==================== Action：效果操作 ====================

  /**
   * 为玩家添加效果（供外部模块直接调用）
   * @param effect - 效果实例
   */
  function addEffectToPlayer(effect: Effect): void {
    // 战斗作用域约束：效果仅在战斗期间生效
    if (state.value !== 'fighting') {
      console.warn('[Combat] 非战斗状态，忽略效果施加');
      return;
    }
    // P9-039 修复：传入 effectRegistry 使 addEffectToContainer 能调用旧 effect 的 onRemove 回调
    addEffectToContainer(playerEffects.value, effect, effectRegistry);
  }

  /**
   * 站位伤害倍率（P17-022 / P21-004）
   *
   * 后排目标在前排仍有存活敌人时，受到的物理伤害按
   * `BACK_ROW_DAMAGE_REDUCTION_PERCENT` 衰减（前排阻挡）；
   * 魔法伤害 / 前排目标 / 无站位数据返回 1。
   *
   * P21-004 改造：原先是 `applyPositionRules(targetId, type, damage)` 直接改伤害，
   * 且各攻击路径在**管线之外、护盾之后**调用，使敌方护盾按未减伤伤害被消耗。
   * 现改为只**返回倍率**，由各指向性攻击路径（普攻/技能/物品/宠物攻击）作为
   * 防御方「护盾前」修正传入 `processDamagePipeline`，与形态 / 被动减伤同区结算。
   *
   * @param targetId - 目标敌人 ID
   * @param damageType - 伤害类型
   * @returns 站位倍率（1 表示无衰减）
   */
  function getPositionDamageMultiplier(targetId: string, damageType: DamageType): number {
    const targetRow = enemyPositions.value[targetId]?.row;
    const hasFrontRowBlocker = enemies.value.some(
      e => e.hp > 0 && enemyPositions.value[e.id]?.row === 'front'
    );
    return computePositionDamageMultiplier(targetRow, hasFrontRowBlocker, damageType);
  }

  /**
   * 释放已死亡 / 已移除敌人的站位记录（P20-013）
   *
   * `enemyPositions` 原先只增不删：死怪长期占格，使 3×2 网格提前占满，
   * Boss 召唤物只能回落到与 Boss 同格的 `{back, col:0}`（详见 `pickEnemySlot` 注释）。
   * 站位记录的唯一职责是「渲染 + 站位减伤」，二者都只针对存活单位
   * （`getPositionDamageMultiplier` 的前排阻挡已按 `hp > 0` 过滤），故死亡即释放不影响任何结算。
   *
   * @returns 被释放的记录数（供调用方按需判断/断言）
   */
  function pruneEnemyPositions(): number {
    const aliveIds = new Set(aliveEnemies.value.map(e => e.id));
    const entries = Object.keys(enemyPositions.value);
    const stale = entries.filter(id => !aliveIds.has(id));
    if (stale.length === 0) return 0;
    const next = { ...enemyPositions.value };
    for (const id of stale) delete next[id];
    enemyPositions.value = next;
    return stale.length;
  }

  // ==================== Action：联机队友 ====================

  /**
   * 注入队友单位（开战前由 net 模块调用）
   *
   * 深拷贝入参：调用方（net）持有的数组会随成员上下线变化，战斗内的队友必须是
   * 开战那一刻的快照，否则成员中途掉线会把先攻序里的单位连带抽掉。
   */
  function setPartyUnits(units: readonly CombatPartyUnit[]): void {
    partyUnits.value = units.map(u => ({ ...u, skillIds: [...u.skillIds] }));
  }

  /** 按单位 ID 取队友（含已阵亡，先攻位保留） */
  function findPartyUnit(unitId: string): CombatPartyUnit | undefined {
    return partyUnits.value.find(u => u.id === unitId);
  }

  // ==================== Action：远控敌方单位（N5 PvP） ====================

  /**
   * 注入远控敌方单位（开局前由 net 模块调用，必须早于 startCombat）
   *
   * 传空数组即退出对战语义（离房时调用）。与 `setPartyUnits` 一样做深拷贝，
   * 避免 net 侧的成员数组变动把正在进行的对局的单位抽掉。
   */
  function setRemoteEnemyUnits(units: readonly CombatRemoteEnemyUnit[]): void {
    remoteEnemyUnits.value = units.map(u => ({ ...u }));
  }

  /** 按敌人实例 ID 取远控单位（含已阵亡，先攻位保留） */
  function findRemoteEnemyUnit(enemyId: string): CombatRemoteEnemyUnit | undefined {
    return remoteEnemyUnits.value.find(u => u.enemyId === enemyId);
  }

  /** 该敌人实例是否由对等方远程控制 */
  function isRemoteEnemyUnit(enemyId: string): boolean {
    return remoteEnemyUnits.value.some(u => u.enemyId === enemyId);
  }

  /**
   * 扣减远控单位法力（供 useRemoteEnemyAction 在技能行动成立后调用）
   *
   * 与队友侧同口径：**行动真正成立才扣费**，因此这里不做「是否够扣」的判断，
   * 校验由调用方完成；单位不存在时静默返回 false，便于上层判错。
   */
  function spendRemoteEnemyMana(enemyId: string, cost: number): boolean {
    const unit = findRemoteEnemyUnit(enemyId);
    if (!unit || unit.mana < cost) return false;
    unit.mana = Math.max(0, unit.mana - cost);
    return true;
  }

  // ==================== Action：客侧宠物单位（N6 PvP） ====================

  /**
   * 整体替换客侧宠物记录（离房 / dispose 清空传空数组）
   *
   * 召唤 / 摘除走下方细粒度入口，本函数只承担「房间级整体重置」，
   * 与 `setRemoteEnemyUnits` 的角色划分一致。
   */
  function setRemotePetUnits(units: readonly CombatRemotePetUnit[]): void {
    remotePetUnits.value = units.map(u => ({ ...u }));
  }

  /** 召唤成立时注入宠物记录（敌人实例的注册与入 `enemyIds` 由调用方先行完成） */
  function addRemotePetUnit(unit: CombatRemotePetUnit): void {
    remotePetUnits.value = [...remotePetUnits.value, { ...unit }];
  }

  /**
   * 摘除宠物记录（阵亡 / 持续耗尽 / 清理幽灵记录）并返回被摘除的记录
   *
   * 只动注册表：敌人实例、先攻顺位、效果容器、日志与冷却的清理归 `useRemotePetAction`
   * 的离场路径统一完成，本函数是其唯一的注册表写入点之一。
   */
  function removeRemotePetUnit(enemyId: string): CombatRemotePetUnit | undefined {
    const unit = findRemotePetUnit(enemyId);
    if (!unit) return undefined;
    remotePetUnits.value = remotePetUnits.value.filter(u => u.enemyId !== enemyId);
    return unit;
  }

  /** 按宠物敌人实例 ID 取记录 */
  function findRemotePetUnit(enemyId: string): CombatRemotePetUnit | undefined {
    return remotePetUnits.value.find(u => u.enemyId === enemyId);
  }

  /** 该敌人实例是否为某位客侧玩家的宠物 */
  function isRemotePetUnit(enemyId: string): boolean {
    return remotePetUnits.value.some(u => u.enemyId === enemyId);
  }

  /** 按主人 peerId 取该客侧玩家当前存活的宠物（v1 一人至多一只，无则 undefined） */
  function findRemotePetUnitByPeer(peerId: string): CombatRemotePetUnit | undefined {
    return remotePetUnits.value.find(u => u.peerId === peerId);
  }

  /** 设定某位客侧玩家的重召冷却（阵亡时写；传 0 即解除） */
  function setRemotePetResummonCooldown(peerId: string, turns: number): void {
    remotePetResummonCooldowns.value = {
      ...remotePetResummonCooldowns.value,
      [peerId]: Math.max(0, turns),
    };
  }

  /** 查询某位客侧玩家的重召冷却剩余回合（无记录为 0） */
  function getRemotePetResummonCooldown(peerId: string): number {
    return remotePetResummonCooldowns.value[peerId] ?? 0;
  }

  /** 每轮开始推进所有重召冷却（不减到负数；归零条目保留，门禁按 >0 判定） */
  function tickRemotePetResummonCooldowns(): void {
    const current = remotePetResummonCooldowns.value;
    const keys = Object.keys(current);
    if (keys.length === 0) return;
    const next: Record<string, number> = {};
    for (const peerId of keys) next[peerId] = Math.max(0, (current[peerId] ?? 0) - 1);
    remotePetResummonCooldowns.value = next;
  }

  /** 清空全部客侧宠物状态（注册表 + 冷却；敌人实例的清理由 net 侧 dispose 负责） */
  function clearRemotePets(): void {
    remotePetUnits.value = [];
    remotePetResummonCooldowns.value = {};
  }

  return {
    // 响应式状态
    state,
    enemyIds,
    targetEnemyId,
    bossIntros,
    enemyPositions,
    turn,
    turnCount,
    combatId,
    combatLogs,
    combatResult,
    expGained,
    goldGained,
    noRewards,
    combatLoot,
    initiativeOrder,
    currentInitiativeIndex,
    combatSpeed,
    playerEffects,
    enemyEffects,
    resourceSystems,
    lootPool,
    partyUnits,
    remoteEnemyUnits,
    remotePetUnits,
    remotePetResummonCooldowns,

    // 普通变量
    bossPhaseManagers,
    bossInstances,
    effectRegistry,
    turnTimerId,
    bossIntroTimerId,

    // 计算属性
    isInCombat,
    enemies,
    aliveEnemies,
    attackableEnemies,
    alivePartyUnits,
    outcomeEnemies,
    hasBossEnemy,
    currentTarget,

    // 函数
    cleanup,
    reset,
    addEffectToPlayer,
    getPositionDamageMultiplier,
    pruneEnemyPositions,
    setPartyUnits,
    findPartyUnit,
    setRemoteEnemyUnits,
    findRemoteEnemyUnit,
    isRemoteEnemyUnit,
    spendRemoteEnemyMana,
    setRemotePetUnits,
    addRemotePetUnit,
    removeRemotePetUnit,
    findRemotePetUnit,
    isRemotePetUnit,
    findRemotePetUnitByPeer,
    setRemotePetResummonCooldown,
    getRemotePetResummonCooldown,
    tickRemotePetResummonCooldowns,
    clearRemotePets,
  };
}
