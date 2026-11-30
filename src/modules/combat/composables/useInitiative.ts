/**
 * 先攻排序和回合推进 Composable
 * 
 * 从 combat store 提取的先攻排序、回合切换和敌人回合调度逻辑。
 * 依赖 useCombatState（状态持有）、useCombatLog（日志记录）、
 * useEnemyAction（敌人行动）和 useBossMechanics（Boss 机制效果）。
 */
import type { CombatResult } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import type { ICombatContext } from '../combatContext';
import { eventBus, GameEvents } from '../../bus';
import { processBossPhaseMechanics, applyPhaseStats } from '@/modules/boss';
import { getBossMechanicName } from '@/modules/boss/types';
import { INITIATIVE_DEFAULT_SPEED } from '@/config/combat';
import { pickEnemySlot, resolveCombatOutcome, type EnemySlot } from '../service';
import { createEmptyContainer } from '../effects';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import type { useEnemyAction } from './useEnemyAction';
import type { useBossMechanics } from './useBossMechanics';
import type { usePassiveSkills } from './usePassiveSkills';
import type { usePetAction } from './usePetAction';
// P14-307：套装触发效果钩子（on_turn_start/on_kill）
import type { useSetBonusHooks } from './useSetBonusHooks';
import { defaultRng } from '@/utils/rng';

export function useInitiative(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  // ARCH-6：需完整上下文（读 character.effectiveStats/name/hp、enemy.getEnemyById；写 character.takeDamage/receiveHeal、enemy.takeDamage/tickCooldowns、skill.tickCooldowns）
  ctx: ICombatContext,
  enemyAction: ReturnType<typeof useEnemyAction>,
  boss: ReturnType<typeof useBossMechanics>,
  endCombat: (result: CombatResult) => void,
  passive?: ReturnType<typeof usePassiveSkills>,
  // P3-156：宠物行动层（可选，术士/猎人战斗中注入）
  pet?: ReturnType<typeof usePetAction>,
  // P14-307：套装触发效果钩子（可选，装备套装后激活）
  setBonusHooks?: ReturnType<typeof useSetBonusHooks>,
  // N1：联机队友回合执行器（可选，仅房主侧且房间内注入）。
  // 收 holder 而非直接对象：队友执行层要用本层的 advanceToNextUnit 推进回合，
  // 二者互相引用，与 initiativeHolder / playerHolder 同一手法延迟绑定。
  remoteParty?: { current: { runUnitTurn: (unitId: string) => void } | null },
  // N5：远控敌方单位（PvP 对手化身）回合执行器（可选，仅对战模式注入）。
  // 同样收 holder 而非直接对象：执行器要用本层 advanceToNextUnit 推进回合，互相引用，
  // 与 remoteParty / initiativeHolder 同一延迟绑定手法。
  remoteEnemy?: { current: { runUnitTurn: (enemyId: string) => void } | null },
  // N6：客侧宠物回合执行器（可选，仅对战模式且有客侧宠物时生效）。
  // 除 runUnitTurn 外还承担每轮开始的宠物 tick（冷却/持续/阵亡检测），
  // 与房主宠物的 petTickTurn 同一时机，延迟绑定手法同上。
  remotePet?: { current: { runUnitTurn: (enemyId: string) => void; tickUnits: () => void } | null },
) {
  // ==================== 内部辅助：先攻排序 ====================

  /**
   * 分配敌人位置到 3×2 网格（前排 3 格 + 后排 3 格）
   * Boss 优先放在后排左侧（首位），普通敌人优先填满前排
   *
   * P20-013 修复：取位逻辑收口到 `pickEnemySlot`，与 Boss 召唤路径共用同一实现。
   * 原实现在此手写 `frontSlots.shift() / backSlots.shift()`，满位时**不写入任何位置**，
   * 而召唤路径满位时回落到 `{row:'back', col:0}` 与 Boss 同格——两处同名职责行为相反。
   * 现两处只剩「优先填哪一排」这一个差异参数，满位一律返回 null（不写入重叠格子）。
   *
   * @param enemiesData - 敌人数据数组
   */
  function assignEnemyPositions(enemiesData: EnemyInstance[]): void {
    const positions: Record<string, EnemySlot> = {};

    // 分离 Boss 和普通敌人
    const bosses = enemiesData.filter(e => e.isBoss);
    const normals = enemiesData.filter(e => !e.isBoss);

    // Boss 优先占后排（左侧起），普通敌人优先填满前排再溢到后排
    for (const bossEnemy of bosses) {
      const slot = pickEnemySlot(Object.values(positions), ['back', 'front']);
      if (slot) positions[bossEnemy.id] = slot;
    }
    for (const enemy of normals) {
      const slot = pickEnemySlot(Object.values(positions), ['front', 'back']);
      if (slot) positions[enemy.id] = slot;
    }

    state.enemyPositions.value = positions;
  }

  /**
   * 计算单个单位的当前有效速度（玩家 / 宠物 / 敌人统一入口）
   *
   * P2-1：玩家与敌人速度均通过 effectRegistry.reduceSum 应用 getSpeedMod 效果修正，
   * 使减速/冰冻效果能正确影响先攻顺序。
   * P21-039：宠物速度同走该口径（宠物自身的 speed_up 与敌方对其施加的减速都生效）。
   * 单位已不存在于战斗（如死亡后被移除的敌人）时回退为 0，由回合调度按死亡流程清理。
   *
   * @param unitId - 单位 ID（'player' / 'pet' / 敌人实例 ID）
   */
  function getUnitSpeed(unitId: string): number {
    if (unitId === 'player') {
      const playerCtx = log.createPlayerEffectContext();
      const speedMod = state.effectRegistry.reduceSum(state.playerEffects.value, 'getSpeedMod', playerCtx);
      // P2-45 修复：统一使用 ?? 操作符，避免 dex=0 时被 || 吞掉
      // P12-006 修复：叠加形态 speedMultiplier（德鲁伊变形）
      const baseSpeed = (ctx.character.effectiveStats.dex ?? 0) + speedMod;
      return Math.floor(baseSpeed * ctx.form.speedMultiplier);
    }
    if (unitId === 'pet') {
      const petInstance = pet?.petStore.activePet;
      if (!petInstance || !pet) return 0;
      // P21-039 修复：宠物速度同样要吃 getSpeedMod 效果修正。猎豹的 speed_up(+30) 与敌方
      // 对其施加的 speed_down/freeze 都挂在 `petInstance.effects` 上，而原实现返回裸
      // `activePet.speed`，这些效果在先攻序里永远不体现——「疾奔：移动速度 +30%」形同空词条。
      const petSpeedMod = state.effectRegistry.reduceSum(
        petInstance.effects,
        'getSpeedMod',
        pet.createPetEffectContext(petInstance)
      );
      return petInstance.speed + petSpeedMod;
    }
    // N1：联机队友单位速度取开战快照的 speed（由队友侧 dex 面板换算）。
    // 不吃敌方减速：v1 敌方 AI 不会选中队友单位，也就没有对队友施加减速的路径。
    if (unitId.startsWith('party:')) {
      return state.findPartyUnit(unitId)?.speed ?? 0;
    }
    const enemy = state.enemies.value.find(e => e.id === unitId);
    if (!enemy) return 0;    const enemyCtx = log.createEnemyEffectContext(enemy);
    const enemySpeedMod = state.effectRegistry.reduceSum(
      state.enemyEffects.value[enemy.id] || createEmptyContainer(),
      'getSpeedMod',
      enemyCtx
    );
    return (enemy.stats?.dex ?? INITIATIVE_DEFAULT_SPEED) + enemySpeedMod;
  }

  /**
   * 构建先攻顺序（玩家 + 宠物 + 所有敌人，按速度降序排列）
   *
   * 玩家速度与敌人速度均通过 effectRegistry.reduceSum 应用 getSpeedMod 效果修正，
   * 使减速/冰冻效果能正确影响先攻顺序（P2-1）。
   *
   * P3-156：若宠物行动层已注入且有激活的召唤物，将 'pet' 插入先攻序列。
   *
   * P19-001：重建只对待行动后缀排序，已行动前缀原样保留（同一回合不出现二次行动）。
   */
  function buildInitiativeOrder(): void {
    // P15-021 修复：战斗中重建（Boss 召唤小怪 / 召唤/解散宠物）时保留当前行动单位，
    // 排序后按单位 id 重新定位索引；Boss 回合内的异步召唤完成后仍由 Boss 正常结束回合，
    // 不再回拨到玩家位导致回合序错乱/跳回合。首次构建（序列为空）时回退玩家位置。
    const previousOrder = state.initiativeOrder.value;
    const previousUnitId = previousOrder[state.currentInitiativeIndex.value];

    const units: { id: string; speed: number }[] = [];
    units.push({ id: 'player', speed: getUnitSpeed('player') });

    // P3-156：宠物先攻（仅当有激活的召唤物时插入）
    // P21-039：速度走 getUnitSpeed('pet')，与玩家 / 敌人同一口径（含 getSpeedMod 修正）
    if (pet?.petStore.hasActivePet) {
      if (pet.petStore.activePet) {
        units.push({ id: 'pet', speed: getUnitSpeed('pet') });
      }
    }

    // 所有敌人速度（P2-1：与玩家侧一致，应用 getSpeedMod 效果修正，使减速/冰冻影响先攻顺序）
    // P21-032 修复：只取存活敌人。原实现走全量 `state.enemies`（不筛 hp），而 corpses 只在
    // 「轮到自己行动」时才被 singleEnemyTurn 顺手移除，于是任何一次重建（Boss 召唤小怪、
    // 召唤/解散宠物）都会把场上的尸体重新塞回待行动后缀：既让已死的敌人重新占一个顺位、
    // 拖慢存活敌人的行动，又因这些空转顺位参与 `advanceTurn` 的取模推进而提前触发
    // `turnCount++`（新一轮判定），使回合数虚增。先攻序的语义本就是「本轮将要行动的单位」，
    // 与 P20-001 的 currentTarget 同一口径——身份判定一律走 aliveEnemies。
    for (const e of state.aliveEnemies.value) {
      units.push({ id: e.id, speed: getUnitSpeed(e.id) });
    }

    // N1：联机队友单位（玩家侧）。`partyUnits` 为空时本循环零次迭代——单人路径逐帧不变。
    for (const unit of state.alivePartyUnits.value) {
      units.push({ id: unit.id, speed: getUnitSpeed(unit.id) });
    }

    // P19-001 修复：先攻序的不变量是「索引 ≤ currentInitiativeIndex 的单位本轮不再行动」
    // （`resortPendingInitiative` 就以此为前提只重排待行动后缀）。原实现按速度全量重排，
    // 本轮已行动过的单位（尤其速度高于玩家的先手敌人）会被排到当前索引之后，
    // `advanceTurn` 的纯取模推进于是让它同一回合再行动一次，而 turnCount 仍认为在同一轮 ——
    // 玩家凭空多承受一整轮敌方伤害。故重建同样保留已行动前缀，
    // 只有「新增单位（召唤物）+ 待行动后缀」参与速度排序（sort 稳定，同速保持原相对顺序）。
    const prefixEnd = previousUnitId ? previousOrder.indexOf(previousUnitId) : -1;
    const aliveUnitIds = new Set(units.map(u => u.id));
    const actedPrefix = prefixEnd >= 0
      ? previousOrder.slice(0, prefixEnd + 1).filter(id => aliveUnitIds.has(id))
      : [];
    const inPrefix = new Set(actedPrefix);
    const pending = units.filter(u => !inPrefix.has(u.id)).sort((a, b) => b.speed - a.speed);

    state.initiativeOrder.value = [...actedPrefix, ...pending.map(u => u.id)];

    // P15-021：优先定位重建前的当前行动单位；单位已消失（如已死亡）时回退玩家位置，
    // 玩家也不存在时回退 0，确保 advanceTurn 能正确推进到下一个单位
    let index = previousUnitId ? state.initiativeOrder.value.indexOf(previousUnitId) : -1;
    if (index < 0) {
      index = state.initiativeOrder.value.indexOf('player');
    }
    state.currentInitiativeIndex.value = index >= 0 ? index : 0;
  }

  /**
   * P15-020 修复：按当前有效速度对"本轮尚未行动"的单位重新排序
   *
   * 先攻表仅在开战/召唤等事件时整体重建，导致 speed_up/speed_down/freeze 在
   * 战斗中途几乎不影响行动顺序。回合切换时仅重排当前索引之后的未行动后缀，
   * 已行动前缀与当前行动单位保持原位（不改变 currentInitiativeIndex），
   * 既让速度修改在下个待行动顺位生效，又避免每 tick 整体重建引发抖动/死循环。
   */
  function resortPendingInitiative(): void {
    const order = state.initiativeOrder.value;
    const currentIndex = state.currentInitiativeIndex.value;
    if (order.length <= 1 || currentIndex >= order.length - 1) return;
    const pending = order.slice(currentIndex + 1);
    if (pending.length <= 1) return;
    // 速度降序（Array.sort 稳定，同速单位保持原有相对顺序）
    pending.sort((a, b) => getUnitSpeed(b) - getUnitSpeed(a));
    state.initiativeOrder.value = [...order.slice(0, currentIndex + 1), ...pending];
  }

  /**
   * 推进到下一个行动者
   * @returns 下一个行动者的 ID 和是否为玩家
   */
  function advanceTurn(): { unitId: string; isPlayer: boolean } {
    // P3-8：空先攻数组防御，防止取模得 NaN 导致 advanceToNextUnit 无限递归栈溢出
    if (state.initiativeOrder.value.length === 0) {
      return { unitId: '', isPlayer: false };
    }
    state.currentInitiativeIndex.value = (state.currentInitiativeIndex.value + 1) % state.initiativeOrder.value.length;
    if (state.currentInitiativeIndex.value === 0) {
      state.turnCount.value++;
    }
    const unitId = state.initiativeOrder.value[state.currentInitiativeIndex.value];
    return { unitId, isPlayer: unitId === 'player' };
  }

  /**
   * 切换战斗速度（1x / 2x）
   */
  function toggleCombatSpeed(): void {
    state.combatSpeed.value = state.combatSpeed.value === 1 ? 2 : 1;
  }

  /**
   * 推进到先攻序列中的下一个行动者
   * 如果是玩家则设置玩家回合；'pet' 走宠物回合；否则延迟调用敌人回合。
   * 当先攻索引回绕到 0（新一轮开始）时，对所有效果执行一次 tick。
   *
   * P3-156：新增 'pet' 分支，调用 singlePetTurn 执行宠物行动。
   */
  function advanceToNextUnit(): void {
    if (state.state.value !== 'fighting') return;
    // P15-020 修复：回合切换（上一个单位行动结束）时，按当前有效速度重排未行动单位，
    // 使战斗中途施加的 speed_up/speed_down/freeze 在剩余顺位上生效
    resortPendingInitiative();
    const next = advanceTurn();

    // P3-186：空先攻数组防御，advanceTurn 返回空 unitId 时直接中止，防止无限递归
    if (!next.unitId) return;

    // 新一轮开始时，对所有效果执行一次 tick（不再每个敌人回合 tick）
    if (state.currentInitiativeIndex.value === 0) {
      // P20-013：每轮开始释放一次死者站位记录（原 enemyPositions 只增不删，
      // 死怪长期占格会让 3×2 网格提前占满，Boss 召唤物只能与 Boss 同格）
      state.pruneEnemyPositions();
      tickAllEffects();
      // P3-170：tickAllEffects 可能因 DOT 击杀触发 endCombat，需在继续前检查战斗状态
      if (state.state.value !== 'fighting') return;
      // P3-156：宠物状态推进（技能冷却、持续时间、死亡清理），与效果 tick 同步
      pet?.petTickTurn();
      // N6：客侧宠物 tick（技能冷却 / 持续耗尽离场 / 阵亡检测 / 重召冷却推进），
      // 与房主宠物同一时机；无客侧宠物时 tickUnits 为空转，单机路径零开销
      remotePet?.current?.tickUnits();
      // 轮头 tick 可能把刚推进到的顺位单位整个摘出先攻序（客侧宠物阵亡 / 持续到期
      // 离场时同步移除空顺位），此时必须按当前索引重新取行动单位：
      // 若仍按 tick 前的 next.unitId 派发，执行层的「顺位无实体」清理会再推进一次，
      // 等于凭空吞掉下一个单位的回合。判据只在远宠执行器在场时生效，单机零影响。
      if (remotePet?.current) {
        const unitIdAfterTick = state.initiativeOrder.value[state.currentInitiativeIndex.value] ?? '';
        if (unitIdAfterTick !== next.unitId) {
          next.unitId = unitIdAfterTick;
          next.isPlayer = unitIdAfterTick === 'player';
        }
        if (!next.unitId) return;
      }
    }

    if (next.unitId === 'player') {
      state.turn.value = 'player';
      ctx.skill.tickCooldowns();
      // P20-002 修复：形态切换冷却与技能冷却同一处按玩家回合推进（原 tickCooldownEnd 无调用方）
      ctx.form.tickCooldown?.();
      // 玩家回合开始时触发资源系统 onTurnStart 钩子（如怒气/能量回复）
      state.resourceSystems.value.forEach(sys => sys.onTurnStart?.());
      // 触发被动技能 onTurnStart 钩子（如法师法力涌动、德鲁伊自然治愈、牧师神圣冥想）
      passive?.onTurnStart();
      // P14-307：套装 on_turn_start 触发效果（如能量/真气/符文/精华/法力百分比恢复）
      setBonusHooks?.onTurnStart();
      // P15-015 修复：玩家被眩晕/冻结（skipTurn）时自动结束回合，与敌人侧 P15-008 口径一致。
      // 修复前需玩家主动点击行动才触发 endPlayerTurn，界面停留则先攻循环停摆。
      // 回合开始钩子（冷却/资源/被动恢复）仍正常执行；'player' 在先攻序列仅出现一次，
      // endPlayerTurn → advanceToNextUnit 单层递归后即推进到其他单位，无停摆/死循环风险。
      if (state.effectRegistry.getDisabledActions(state.playerEffects.value).skipTurn) {
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'player', targetId: 'player',
          targetName: ctx.character.name, isCrit: false, isDodge: false,
          message: `${ctx.character.name} 无法行动！`,
        });
        endPlayerTurn();
        return;
      }
      eventBus.emit(GameEvents.COMBAT_PLAYER_TURN, null);
    } else if (next.unitId.startsWith('party:')) {
      // N1：联机队友回合。既不是玩家回合（本机输入必须禁用），也不是敌人回合
      // （不该播敌方行动演出），故单列 `'remote'`；实际执行交由房主侧 net 运行时
      // （收集远程意图 / 回合超时按防御代打），执行完成后由该运行时推进到下一顺位。
      state.turn.value = 'remote';
      const runner = remoteParty?.current;
      if (runner) {
        runner.runUnitTurn(next.unitId);
      } else {
        // 队友单位存在于先攻序却没有人执行它（运行时未注入）会永久卡住回合，
        // 这里显式跳过该顺位；正常情况下不会出现，出现即说明接线漏了。
        console.warn('[Combat] 队友回合无执行器，跳过顺位:', next.unitId);
        advanceToNextUnit();
      }
    } else if (next.unitId === 'pet') {
      // P3-156：宠物回合
      state.turn.value = 'pet';
      state.turnTimerId.value = window.setTimeout(() => {
        state.turnTimerId.value = null;
        singlePetTurn();
      }, Math.round(500 / Math.max(0.1, state.combatSpeed.value)));
    } else if (remoteEnemy && state.isRemoteEnemyUnit?.(next.unitId)) {
      // N5：PvP 对手化身回合。它是敌方侧实体，但行动权在网络另一端——
      // 绝不能落到下面的 AI 分支（那等于替对手出招，直接且不可见地改变对局结果）。
      // 判据写成 `?.()` 可选调用：战斗 state 在多处被手写构造（含既有测试），
      // 非可选调用会在缺该判据的构造点上抛 TypeError。
      state.turn.value = 'remote';
      const duelRunner = remoteEnemy.current;
      if (duelRunner) {
        duelRunner.runUnitTurn(next.unitId);
      } else {
        // 防御代打本身也要执行器才能落效果，故无执行器时只能跳过该顺位并显形。
        console.warn('[Combat] 远控敌方单位回合无执行器，跳过顺位:', next.unitId);
        advanceToNextUnit();
      }
    } else if (remotePet && state.isRemotePetUnit?.(next.unitId)) {
      // N6：客侧宠物回合。它是敌方侧实体，但行动既不走 AI 怪物口径、也不等网络意图——
      // 宠物在单机里就是 AI 自动单位，房主引擎按宠物 AI（selectPetAction 决策）代走，
      // 执行件为 `useRemotePetAction`。同样绝不能落到下面的敌人 AI 分支。
      // 判据写成 `?.()` 可选调用，理由与远控化身分支同（构造点兼容）。
      state.turn.value = 'pet';
      const remotePetRunner = remotePet.current;
      if (remotePetRunner) {
        remotePetRunner.runUnitTurn(next.unitId);
      } else {
        console.warn('[Combat] 客侧宠物回合无执行器，跳过顺位:', next.unitId);
        advanceToNextUnit();
      }
    } else {
      state.turn.value = 'enemy';
      state.turnTimerId.value = window.setTimeout(() => {
        state.turnTimerId.value = null;
        singleEnemyTurn(next.unitId);
      }, Math.round(500 / Math.max(0.1, state.combatSpeed.value)));
    }
  }

  /**
   * 对所有效果执行一次 tick（每回合一次，在新一轮开始时调用）
   * 处理玩家和所有敌人的持续伤害、生命恢复效果。
   */
  function tickAllEffects(): void {
    // ===== 阶段 1：收集所有效果的 tick 结果 =====
    const playerTickResult = state.effectRegistry.tickAll(
      state.playerEffects.value,
      log.createPlayerEffectContext()
    );

    const enemyTickResults: Map<string, { dotDamage: number; regenAmount: number }> = new Map();
    const deadEnemyIds: string[] = [];
    for (const [eId, container] of Object.entries(state.enemyEffects.value)) {
      const enemy = ctx.enemy.getEnemyById(eId);
      if (!enemy || enemy.hp <= 0) {
        deadEnemyIds.push(eId);
        continue;
      }
      enemyTickResults.set(eId, state.effectRegistry.tickAll(container, log.createEnemyEffectContext(enemy)));
    }

    // ===== 阶段 2：统一应用伤害/恢复 =====
    // P15-019 修复：同轮内先结算 regen（receiveHeal 内部按 maxHp 钳制），再结算 DOT。
    // 原顺序先扣血后回血，使致死 DOT 被同轮 regen 救回（毒不死带恢复的单位）。
    // 调整后 DOT 最后作用，末尾统一死亡判定即可正确判定致死。
    // 玩家
    if (playerTickResult.regenAmount > 0) {
      ctx.character.receiveHeal(playerTickResult.regenAmount);
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_heal', targetType: 'player', targetId: 'player',
        targetName: ctx.character.name, heal: playerTickResult.regenAmount,
        isCrit: false, isDodge: false,
        message: `生命恢复为 ${ctx.character.name} 恢复了 ${playerTickResult.regenAmount} 点生命值！`
      });
    }
    if (playerTickResult.dotDamage > 0) {
      ctx.character.takeDamage(playerTickResult.dotDamage);
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_damage', targetType: 'player', targetId: 'player',
        targetName: ctx.character.name, damage: playerTickResult.dotDamage,
        isCrit: false, isDodge: false,
        message: `持续伤害对 ${ctx.character.name} 造成 ${playerTickResult.dotDamage} 点伤害！`
      });
    }
    // 敌人
    for (const [eId, tickRes] of enemyTickResults) {
      if (tickRes.regenAmount > 0) {
        const enemy = ctx.enemy.getEnemyById(eId);
        if (enemy) {
          // P3-184：使用 receiveHeal 替代 takeDamage(负值)，语义清晰且避免误触发"受伤时"逻辑
          ctx.enemy.receiveHeal(eId, tickRes.regenAmount);
          log.addCombatLog({
            actorType: 'system', actorId: 'system', actorName: '系统',
            eventType: 'combat_heal', targetType: 'enemy', targetId: eId,
            targetName: enemy.name, heal: tickRes.regenAmount,
            isCrit: false, isDodge: false,
            message: `生命恢复为 ${enemy.name} 恢复了 ${tickRes.regenAmount} 点生命值！`
          });
        }
      }
      if (tickRes.dotDamage > 0) {
        ctx.enemy.takeDamage(eId, tickRes.dotDamage);
        const enemy = ctx.enemy.getEnemyById(eId);
        if (enemy) {
          log.addCombatLog({
            actorType: 'system', actorId: 'system', actorName: '系统',
            eventType: 'combat_damage', targetType: 'enemy', targetId: eId,
            targetName: enemy.name, damage: tickRes.dotDamage,
            isCrit: false, isDodge: false,
            message: `持续伤害对 ${enemy.name} 造成 ${tickRes.dotDamage} 点伤害！`
          });
        }
      }
    }

    // 清理已死亡敌人的效果容器
    for (const deadId of deadEnemyIds) {
      delete state.enemyEffects.value[deadId];
    }

    // ===== 阶段 3：统一检查死亡 =====
    // P20-020：胜负条件收口到 resolveCombatOutcome。此处只消费 defeat 分支——
    // DOT 击杀的 onKill 钩子与 Boss 复活检查必须继续执行，victory 分支留到复活检查之后重新取值
    if (resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp) === 'defeat') {
      endCombat('defeat');
      // P2-37 修复：移除重复的 saveLogs 调用，endCombat 内部已调用 log.saveLogs()
      return;
    }
    // 检查敌人是否全部死亡（DOT 杀敌触发胜利判定，BIZ-4 修复）
    // P9-008 修复：DOT 击杀 Boss 时检查复活机制
    for (const eId of enemyTickResults.keys()) {
      const tickRes = enemyTickResults.get(eId);
      if (tickRes?.dotDamage && tickRes.dotDamage > 0) {
        const enemy = ctx.enemy.getEnemyById(eId);
        if (enemy && enemy.hp <= 0) {
          // P11-003 修复：Boss 复活时不触发 onKill，避免资源系统误获击杀奖励
          if (!boss.checkBossRevive(enemy)) {
            // P9-075 修复：DOT 击杀敌人时触发资源系统 onKill 钩子（含 RuneSystem 等），与 endCombat 统一
            // P13-002 修复：同时触发被动技能 onKill（与直接击杀路径一致）
            state.resourceSystems.value.forEach(sys => sys.onKill?.());
            passive?.onKill();
            // P14-307：套装 on_kill 触发效果（如术士灵魂碎片概率生成）
            setBonusHooks?.onKill((p) => defaultRng.bool(p));
          }
        }
      }
    }
    // P20-020：在 Boss 复活检查之后重新取值判胜利（复活会把敌人 HP 拉回正值，过早判胜会吞掉复活）
    if (resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp) === 'victory') {
      endCombat('victory');
      // P2-37 修复：移除重复的 saveLogs 调用，endCombat 内部已调用 log.saveLogs()
      return;
    }
  }

  /**
   * 宠物回合（P3-156 新增）
   *
   * 执行该宠物的行动，然后推进到下一个行动者。
   * 结构参照 singleEnemyTurn 但简化（无 Boss 阶段、无 AI 策略注册表）。
   *
   * 宠物死亡/被解散时从先攻序列移除并推进，与敌人死亡清理逻辑一致。
   */
  function singlePetTurn(): void {
    if (state.state.value !== 'fighting') return;

    // 宠物已死亡或被解散，从先攻序列移除
    if (!pet?.petStore.hasActivePet) {
      const removedIndex = state.initiativeOrder.value.indexOf('pet');
      if (removedIndex !== -1) {
        state.initiativeOrder.value = state.initiativeOrder.value.filter(id => id !== 'pet');
        // P3-11：若移除位置在当前索引之前，递减当前索引防止跳过下一个单位回合
        // P12-010 修复：removedIndex === currentInitiativeIndex 时也需递减
        if (removedIndex <= state.currentInitiativeIndex.value) {
          state.currentInitiativeIndex.value--;
        }
        if (state.currentInitiativeIndex.value < 0) {
          state.currentInitiativeIndex.value = 0;
        }
        if (state.currentInitiativeIndex.value >= state.initiativeOrder.value.length) {
          state.currentInitiativeIndex.value = 0;
        }
      }
      advanceToNextUnit();
      return;
    }

    const petInstance = pet.petStore.activePet;
    if (!petInstance) {
      advanceToNextUnit();
      return;
    }

    // 记录宠物回合开始
    log.addCombatLog({
      actorType: 'system',
      actorId: 'system',
      actorName: '系统',
      eventType: 'combat_turn_start',
      isCrit: false,
      isDodge: false,
      message: `${petInstance.name} 的回合`,
    });

    // P17-005 修复：宠物逐杀触发 onKill（资源/被动/套装）。
    // 原实现仅全场清空时触发一次，击杀单个非末位敌人漏怒气/灵魂碎片/被动/套装收益，
    // 与玩家侧 4 条逐杀路径口径不一致。宠物击杀的 Boss 复活判定已在 usePetAction 内处理，
    // 复活后 hp > 0 不会进入下方死亡分支。
    const aliveBefore = new Set(
      state.enemies.value.filter(e => e.hp > 0).map(e => e.id)
    );

    // 执行宠物行动
    pet.petTakeTurn();

    for (const e of state.enemies.value) {
      if (e.hp > 0 || !aliveBefore.has(e.id)) continue;
      state.resourceSystems.value.forEach(sys => sys.onKill?.());
      passive?.onKill();
      // P14-307：套装 on_kill 触发效果
      setBonusHooks?.onKill((p) => defaultRng.bool(p));
    }

    // 检查战斗是否结束（P20-020：宠物击杀走统一判定，defeat 优先）
    const petTurnOutcome = resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp);
    if (petTurnOutcome) {
      endCombat(petTurnOutcome);
      return;
    }

    // 推进到下一个行动者
    advanceToNextUnit();
    // 与 singleEnemyTurn 保持一致：仅在仍在战斗中时保存日志
    if (state.state.value === 'fighting') {
      log.saveLogs();
    }
  }

  /**
   * 把某敌人/单位从先攻序中摘除并清理其效果容器（内部公共段，口径收口于此）
   *
   * 从 `singleEnemyTurn` 的「单位已死或不存在」分支原样抽出（口径逐字不变），
   * N5 起同时供远控敌方单位执行器复用：AOE / DOT 可能在「化身的回合还没到」时
   * 就把它打死，若执行器只会 reject 而不推进，对局就停摆在这个空顺位上。
   * 摘除后是否推进回合由两个公开入口（下方 Only / AndAdvance）决定。
   *
   * P12-011 修复：无论单位是否存在都执行过滤，防止 enemyId 残留在 initiativeOrder 导致无限循环
   * P3-11：记录被移除元素的索引，若在当前索引之前则递减当前索引，防止跳过下一个单位回合
   * P12-010 修复：removedIndex === currentInitiativeIndex 时也需递减，
   * 否则 advanceTurn 递增后会跳过移除后移动到当前位置的下一个单位
   */
  function removeUnitFromOrder(enemyId: string): void {
    const removedIndex = state.initiativeOrder.value.indexOf(enemyId);
    state.initiativeOrder.value = state.initiativeOrder.value.filter(id => id !== enemyId);
    delete state.enemyEffects.value[enemyId];
    if (removedIndex !== -1 && removedIndex <= state.currentInitiativeIndex.value) {
      state.currentInitiativeIndex.value--;
    }
    // 修正当前索引，防止因移除元素导致索引越界
    if (state.currentInitiativeIndex.value < 0) {
      state.currentInitiativeIndex.value = 0;
    }
    if (state.currentInitiativeIndex.value >= state.initiativeOrder.value.length) {
      state.currentInitiativeIndex.value = 0;
    }
  }

  /**
   * 摘除顺位但**不**推进回合（N6：客侧宠物阵亡 / 持续耗尽离场用）
   *
   * 与 `removeUnitFromOrderAndAdvance` 的唯一区别是不 `advanceToNextUnit()`：
   * 宠物离场发生在轮头 tick 或他人行动的中途，此刻没有任何单位的回合「已被消费」，
   * 推进一次就等于吞掉下一个单位的顺位。离场路径必须走本入口。
   */
  function removeUnitFromOrderOnly(enemyId: string): void {
    removeUnitFromOrder(enemyId);
  }

  function removeUnitFromOrderAndAdvance(enemyId: string): void {
    removeUnitFromOrder(enemyId);
    advanceToNextUnit();
  }

  /**
   * 单个敌人回合（速度制先攻调度用）
   * 执行该敌人的行动，然后推进到下一个行动者。
   * 如果下一个仍是敌人则继续链式调用，直到回合回到玩家。
   * 效果 tick 已提升到 advanceToNextUnit 中新轮开始时统一执行。
   * @param enemyId - 敌人 ID
   */
  function singleEnemyTurn(enemyId: string): void {
    if (state.state.value !== 'fighting') return;

    const e = state.enemies.value.find(en => en.id === enemyId);
    if (!e || e.hp <= 0) {
      // 敌人已死亡或不存在，从先攻序列中移除并清理效果容器（口径见 removeUnitFromOrderAndAdvance）
      removeUnitFromOrderAndAdvance(enemyId);
      return;
    }

    // 记录敌人行动开始
    log.addCombatLog({
      actorType: 'system',
      actorId: 'system',
      actorName: '系统',
      eventType: 'combat_turn_start',
      isCrit: false,
      isDodge: false,
      message: `${e.name} 的回合`
    });

    // P3-168：检查敌人是否被控制（stun/freeze 导致跳过回合）
    // P19-003 修复：控制判定必须前置到本回合所有副作用之前。原顺序是「Boss 阶段机制 →
    // 技能冷却 → 控制检查 → 行动」，skipTurn 只拦住了最后的行动，于是被眩晕 / 冰冻的 Boss
    // 仍会照常触发 arena_hazard（直接对玩家扣血）、stun_player / silence_player / debuff_aura、
    // 召唤与分裂，玩家看到「Boss 被控制无法行动」的日志却又挨了一下。
    // 冷却口径：被控只是失去行动，回合照样过去，故冷却照常推进（与玩家被沉默 / 眩晕时对称），
    // 推进放在判定之后、由「被控」与「可行动」两条分支共用这一次调用。
    const enemyContainer = state.enemyEffects.value[e.id] || createEmptyContainer();
    const disableResult = state.effectRegistry.getDisabledActions(enemyContainer);
    ctx.enemy.tickCooldowns(e.id);
    if (disableResult.skipTurn) {
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: e.id,
        targetName: e.name, isCrit: false, isDodge: false,
        message: `${e.name} 被控制，无法行动！`
      });
      advanceToNextUnit();
      if (state.state.value === 'fighting') {
        log.saveLogs();
      }
      return;
    }

    // 处理 Boss 阶段转换和机制
    // 阶段四：EnemyData 已移除 phases 字段，通过 bossInstance.phases 访问
    if (e.isBoss) {
      const phaseManager = state.bossPhaseManagers.get(e.id);
      const bossInstance = state.bossInstances.get(e.id);
      if (phaseManager && bossInstance && bossInstance.phases.length > 0) {
        const result = phaseManager.getCurrentPhase(bossInstance.phases, e.hp, e.maxHp);
        const currentPhase = result.phase;
        if (result.changed && currentPhase) {
          applyPhaseStats(bossInstance, currentPhase);
          // 同步更新 AI 策略为当前阶段的策略
          if (currentPhase.aiStrategy) {
            // P3-175：通过 Store action 修改，替代直接修改 e.aiStrategy
            ctx.enemy.setAiStrategy(e.id, currentPhase.aiStrategy);
          }
          // P20-015② 修复：同一阶段的转换演出只播一次。
          // 阶段索引按当前血量比实时定位，`BOSS_HALF_HEAL_CHANCE` 半血治疗与 `regenerate`
          // 技能会把血线抬回阈值之上，于是同一阶段被反复判为"刚进入"，【阶段转换】日志、
          // 阶段台词与 transitionEffect 特效反复重播（玩家侧观感是 Boss 无限重申阶段台词）。
          // 属性倍率与 AI 策略仍随当前阶段同步（那是状态对齐，不是一次性演出）。
          const phaseIndex = phaseManager.currentPhaseIndex.value;
          const playedPhases = bossInstance.runtime.triggeredPhaseIndexes ?? [];
          if (!playedPhases.includes(phaseIndex)) {
            bossInstance.runtime.triggeredPhaseIndexes = [...playedPhases, phaseIndex];
            log.addCombatLog({
              actorType: 'system', actorId: 'system', actorName: '系统',
              eventType: 'combat_event', targetType: 'enemy', targetId: e.id,
              targetName: e.name, isCrit: false, isDodge: false,
              message: `【阶段转换】${e.name} 进入 "${currentPhase.name}" 阶段！`
            });
            // 发射阶段转换事件（UI 特效）
            eventBus.emit(GameEvents.COMBAT_BOSS_PHASE, {
              enemyId: e.id,
              enemyName: e.name,
              phaseName: currentPhase.name,
              effect: currentPhase.transitionEffect || 'darken'
            });
            if (currentPhase.dialogue && currentPhase.dialogue.length > 0) {
              for (const line of currentPhase.dialogue) {
                log.addCombatLog({
                  actorType: 'system', actorId: 'system', actorName: e.name,
                  eventType: 'combat_event', targetType: 'enemy', targetId: e.id,
                  targetName: e.name, isCrit: false, isDodge: false,
                  message: `"${line}"`
                });
              }
            }
          }
        }
        if (currentPhase) {
          const triggered = processBossPhaseMechanics(bossInstance, currentPhase, state.turnCount.value);
          for (const mechanic of triggered) {
            log.addCombatLog({
              actorType: 'system', actorId: 'system', actorName: '系统',
              eventType: 'combat_event', targetType: 'enemy', targetId: e.id,
              targetName: e.name, isCrit: false, isDodge: false,
              message: `${e.name} 触发了【${getBossMechanicName(mechanic.type)}】机制！`
            });

            // 实际应用机制效果（P21-046：直接传触发的机制本体，参数不再按类型反查）
            boss.applyMechanicEffect(bossInstance, mechanic);
          }
        }
      }
    }

    // P15-008 修复：与玩家侧 playerAction 口径一致，被沉默（types 含 'skill'）的敌人
    // 本回合不得施放技能。可用技能对其置空后，AI 决策自然回退为普攻/防御
    // （控制判定与冷却推进已在回合开始处前移，见上方 P19-003）
    const skillsDisabled = disableResult.types.includes('skill');
    if (skillsDisabled) {
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: e.id,
        targetName: e.name, isCrit: false, isDodge: false,
        message: `${e.name} 被沉默，无法使用技能！`
      });
    }

    // 执行敌人行动
    // P17-020：行动前快照存活敌人，用于识别敌方回合内的击杀来源（荆棘反伤等）
    const aliveBefore = new Set(state.enemies.value.filter(en => en.hp > 0).map(en => en.id));
    enemyAction.enemyAction(e, { skillsDisabled });

    // 检查玩家是否死亡（P20-020：条件收口，defeat 优先；victory 待复活检查后重新取值判定）
    if (resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp) === 'defeat') {
      endCombat('defeat');
      // P2 BIZ-3 修复：移除重复的 saveLogs 调用，endCombat 内部已调用 log.saveLogs()
      return;
    }

    // P17-020 修复：敌方回合内的击杀来源（荆棘反伤等）逐杀触发 onKill 并即时胜利判定。
    // 原实现仅由下一轮 tickAllEffects 兜底，击杀收益丢失、胜利确认滞后
    for (const en of state.enemies.value) {
      if (en.hp > 0 || !aliveBefore.has(en.id)) continue;
      // BIZ-6：Boss 复活机制优先，复活成功不触发击杀收益
      if (boss.checkBossRevive(en)) continue;
      state.resourceSystems.value.forEach(sys => sys.onKill?.());
      passive?.onKill();
      // P14-307：套装 on_kill 触发效果
      setBonusHooks?.onKill((p) => defaultRng.bool(p));
    }
    if (resolveCombatOutcome(state.outcomeEnemies.value, ctx.character.hp) === 'victory') {
      endCombat('victory');
      return;
    }

    // 推进到下一个行动者
    advanceToNextUnit();
    // P2 BIZ-3 修复：仅在仍在战斗中时保存日志，避免与 endCombat 内部的 saveLogs 重复
    if (state.state.value === 'fighting') {
      log.saveLogs();
    }
  }

  /**
   * 结束玩家回合
   * 推进到先攻序列中的下一个行动者后持久化日志。
   */
  function endPlayerTurn(): void {
    advanceToNextUnit();
    // P2 BIZ-2 修复：先推进回合再保存日志，确保 tickAllEffects 产生的新日志（DOT/恢复）被保存
    // 若 advanceToNextUnit 触发了 endCombat，则 endCombat 内部已调用 saveLogs，此处跳过避免重复
    if (state.state.value === 'fighting') {
      log.saveLogs();
    }
  }

  return {
    assignEnemyPositions,
    buildInitiativeOrder,
    advanceTurn,
    toggleCombatSpeed,
    advanceToNextUnit,
    singlePetTurn,
    singleEnemyTurn,
    removeUnitFromOrderOnly,
    removeUnitFromOrderAndAdvance,
    endPlayerTurn,
  };
}
