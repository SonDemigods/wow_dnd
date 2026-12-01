/**
 * 战斗模块状态管理层（Store 核心架构 — 组合入口）
 * 
 * Store 是战斗数据的唯一持有者，所有响应式状态集中管理。
 * 重构后，Store ~170 行，具体逻辑按职责拆分到 composables/ 子目录。
 * 
 * S2/S3 解耦：所有外部 Store 依赖通过 ICombatContext 单一接口收口，
 * combat ↔ boss 结构性耦合通过 IBossContext 接口注入，Store 是唯一引用
 * 外部 Store 的位置（createCombatContext 内部）。
 * 
 * EventBus 仅保留 UI/音效事件：
 * COMBAT_START, COMBAT_END, COMBAT_PLAYER_TURN, COMBAT_ENEMY_TURN,
 * COMBAT_DEAL_DAMAGE, COMBAT_CAST_HEAL, COMBAT_CRITICAL_HIT, COMBAT_DODGE,
 * COMBAT_SKIP_TURN
 */
import { defineStore } from 'pinia';
// P20-002：形态只读视图的计算属性
import { computed } from 'vue';
import type { CombatAction, CombatActionResult, CombatRemotePetUnit, CombatResult, SkipTurnResult } from './types';
import type { EnemyInstance } from '@/modules/enemy';
// P20-014：胜利结算的来源分流（机制召唤物折算奖励 / 不计任务进度）
import { calculateVictoryRewards, isMechanicSummon } from '@/modules/enemy';
import type { Skill } from '@/modules/skill';
import { eventBus, GameEvents } from '@/modules/bus';
import { generateLogId } from '@/modules/log';
import { generateCombatId, resolveCombatOutcome } from './service';
import { createEmptyContainer, type ActionType } from './effects';
import { ResourceSystemFactory, hasEnoughSkillResource } from './resources';

import { createCombatContext, isSkillAllowedByForm, type ICombatContext } from './combatContext';
import { useCombatState } from './composables/useCombatState';
import { useCombatLog } from './composables/useCombatLog';
import { useBossMechanics, type IBossContext } from './composables/useBossMechanics';
import { useEnemyAction } from './composables/useEnemyAction';
import { BOSS_INTRO_DELAY } from '@/config/combat';
import type { Rng } from '@/utils/rng';
// P14-307：套装 on_hit/on_kill 概率判定（chance_grant）使用
import { defaultRng } from '@/utils/rng';
import type { AreaLootPool } from '@/modules/exploration';
import { useInitiative } from './composables/useInitiative';
import { usePlayerAction } from './composables/usePlayerAction';
// N1：联机队友行动执行层
import { useRemotePartyAction } from './composables/useRemotePartyAction';
import { useRemoteEnemyAction } from './composables/useRemoteEnemyAction';
// N6：客侧宠物（PvP）行动执行层
import { useRemotePetAction } from './composables/useRemotePetAction';
import { usePassiveSkills } from './composables/usePassiveSkills';
import { usePetAction, type PetSummonResult } from './composables/usePetAction';
import { useSetBonusHooks } from './composables/useSetBonusHooks';
import type { IManaGrantChannel } from './composables/helpers/resourceGrant';
import { usePetStore, getPetOwnerByClassId } from './pets';
import type { PetType } from './pets';
// P20-002：德鲁伊形态切换动作（type='form'）
import type { DruidFormType } from './forms/types';

/**
 * 战斗状态存储
 */
export const useCombatStore = defineStore('combat', () => {
  // ==================== 组合所有模块 ====================

  // 0. 上下文层（S2：集中所有外部 Store 引用，combat 模块唯一引用外部 Store 的位置）
  const ctx: ICombatContext = createCombatContext();

  // P20-002：德鲁伊形态只读视图（供 UI 形态入口渲染；非德鲁伊恒为人形/空列表）
  const currentForm = computed(() => ctx.form.currentForm ?? 'humanoid');
  const switchableForms = computed(() => ctx.form.switchableForms ?? []);
  const formCooldownRemaining = computed(() => ctx.form.cooldownRemaining ?? 0);

  // P2-35 修复：延迟绑定容器（替代 let + null hack）
  // 结构性循环依赖：useInitiative 依赖 useBossMechanics（通过 boss 参数），
  // 而 bossCtx.rebuildInitiativeOrder 需要调用 initiative.buildInitiativeOrder。
  // 使用 holder 对象承载延迟绑定的引用，语义比 let + null 更清晰：
  // - holder.current 显式表达"延迟赋值"意图
  // - 避免裸 let 变量被误用为可变状态
  // - 调用方通过 holder.current?.fn() 安全访问
  const initiativeHolder: { current: { buildInitiativeOrder: () => void } | null } = { current: null };

  // N1：联机队友回合执行器的延迟绑定容器
  // 结构性循环依赖：useInitiative 需要在轮到队友时把回合交给队友执行层，
  // 而队友执行层又要用 useInitiative 的 advanceToNextUnit 推进下一顺位。
  // 与 initiativeHolder / playerHolder 同一手法，避免 let + null。
  const remotePartyHolder: { current: { runUnitTurn: (unitId: string) => void } | null } = { current: null };

  // N5：远控敌方单位（PvP 对手化身）回合执行器的延迟绑定容器，手法同上：
  // useInitiative 轮到该单位时把回合交给执行层，执行层再用 advanceToNextUnit 推进。
  const remoteEnemyHolder: { current: { runUnitTurn: (enemyId: string) => void } | null } = { current: null };

  // N6：客侧宠物回合执行器的延迟绑定容器（runUnitTurn 之外还带轮头 tickUnits），
  // 延迟绑定手法同上；执行器需要本层的 advance / remove 入口，互相引用。
  const remotePetHolder: { current: { runUnitTurn: (enemyId: string) => void; tickUnits: () => void } | null } = { current: null };

  // 1. 状态层（ref/conputed/生命周期）
  const state = useCombatState(ctx);

  // 2. 日志层（addCombatLog / saveLogs / EffectContext 工厂）
  const log = useCombatLog(state, ctx);

  // 3. Boss 上下文（S3：实现 IBossContext，注入 useBossMechanics）
  const bossCtx: IBossContext = {
    getPlayerName: () => ctx.character.name,
    createMinion: (dataId, level) => ctx.enemy.createEnemy(dataId, level),
    // P21-047：与 createMinion 成对的撤销入口（放弃入场的小怪不得滞留在 enemy Store）
    removeMinion: (id) => ctx.enemy.deleteEnemy(id),
    rebuildInitiativeOrder: () => initiativeHolder.current?.buildInitiativeOrder(),
    applyDamageToPlayer: (amount) => ctx.character.takeDamage(amount),
    // P19-014：healing_zone 改走敌人 Store 的回血入口，不再直改 Boss HP
    healEnemy: (id, amount) => ctx.enemy.receiveHeal(id, amount),
  };

  // 4. Boss 机制层（通过 bossCtx 接口访问玩家名称、创建小怪、重建先攻）
  const boss = useBossMechanics(state, log, bossCtx);

  // 5. 被动技能层（需在 enemy 之前创建以便注入）
  // P20-007：法力授予通道单点创建。mage/priest/shaman/druid 在 ResourceSystemFactory
  // 里返回空数组（法力走 character.maxMana 而非 ResourceSystem），此前只有套装侧有回调、
  // 被动侧漏接，stat:'mana' 型被动（法师「奥术专注」击杀回 15 法力等）静默失效。
  // 套装钩子与被动技能注入的是同一实例，法力授予全库只有这一条通道。
  const manaGrant: IManaGrantChannel = {
    grant: (amount) => { void ctx.character.changeMp(amount); },
    grantPercent: (percent) => { void ctx.character.changeMp(Math.floor(ctx.character.maxMana * percent)); },
  };
  const passive = usePassiveSkills(state, log, ctx, manaGrant);

  // P3-156：宠物行动层（术士/猎人战斗循环接入，作为战斗与宠物 Store 的唯一桥接点）
  // P3-182：注入 boss，使宠物攻击接入 Boss 防御/反击机制
  // P9-068 修复：注入 petStore 引用，替代 usePetAction 内部直接 import usePetStore
  const petStore = usePetStore();
  // P19-013：宠物暴击需吃主人侧的暴伤词条（被动 + 套装）。setBonusHooks 晚于 pet 创建，
  // 故用 holder 延迟绑定（与下方 playerHolder 同一手法），仅在宠物实际造成伤害时取值。
  const setBonusHooksHolder: { current: ReturnType<typeof useSetBonusHooks> | null } = { current: null };
  const pet = usePetAction(state, log, ctx, boss, petStore, (targetId) => [
    ...passive.getStatModifiers(targetId),
    ...(setBonusHooksHolder.current?.getPassiveStatModifiers() ?? []),
  ]);

  // 6. 敌人行动层（注入 passive 以便在玩家受伤时触发 onDamaged 被动）
  // P0-3：注入宠物接口（嘲讽目标选择 + 宠物承伤）
  const enemy = useEnemyAction(state, log, ctx, passive, pet);

  // P14-307：套装触发效果钩子层（on_hit/on_kill/on_turn_start/passive 四时机接入）
  // 依赖 ctx.equipment.activeSetBonuses 与 state.resourceSystems，均为惰性读取
  const setBonusHooks = useSetBonusHooks(
    () => ctx.equipment.activeSetBonuses,
    () => state.resourceSystems.value,
    // P20-007：mp percent_regen 复用与被动侧同一实例的法力授予通道
    manaGrant,
  );
  // P19-013：套装钩子层已就位，绑定到 holder 供宠物侧暴伤词条取值（延迟绑定，见上方 setBonusHooksHolder）
  setBonusHooksHolder.current = setBonusHooks;

  // P2-36 修复：player 延迟绑定容器
  // 结构性循环依赖：endCombat 调用 player.handleLoot，而 player 又依赖 endCombat（用于 playerFlee 等）。
  // 使用 holder 对象避免 TDZ 风险（player 是 const，定义在 endCombat 之后），
  // 同时显式表达"延迟绑定"意图，避免阅读 endCombat 时困惑 player 的来源。
  const playerHolder: { current: { handleLoot: (e: EnemyInstance, lootPool?: AreaLootPool | null, rng?: Rng) => void } | null } = { current: null };

  // ==================== endCombat ====================

  /**
   * 结束战斗
   * @param result - 战斗结果
   */
  async function endCombat(result: CombatResult): Promise<void> {
    // 防止重入：已在结算中或战斗已结束时直接忽略
    if (state.state.value === 'ended' || state.state.value === 'idle') return;

    if (state.enemies.value.length === 0) {
      // P14-003 修复：空敌人时不能直接 return，需走完整清理路径（emit COMBAT_END、cleanup、petStore.reset）
      // 否则 UI 状态不一致、宠物系统不重置
      // P15-012 修复：与正常分支统一终态（await 前置 'ended' 防重入，cleanup 后停留 'idle'，
      // 不再强制回 'ended'），并补充 saveLogs(true) 落盘剩余日志
      state.state.value = 'ended';
      state.playerEffects.value = createEmptyContainer();
      state.enemyEffects.value = {};
      state.combatResult.value = result;
      state.expGained.value = 0;
      state.goldGained.value = 0;
      await log.saveLogs(true);
      eventBus.emit(GameEvents.COMBAT_END, { result });
      state.cleanup();
      // cleanup 会重置所有状态（含 combatResult），需在 cleanup 后重新设置结果供 UI 弹窗展示
      state.combatResult.value = result;
      // P21-033：结果已最终定型，通知展示侧启动排程类副作用（自动关闭倒计时）
      eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result });
      pet.petStore.reset();
      // P20-002 修复：形态系统同样需要在无敌人早退分支复位，否则形态加成/倍率残留到战斗外
      try { await ctx.form.reset?.(); } catch (e) { console.error('[CombatStore] 形态系统复位失败:', e); }
      return;
    }

    // 清空效果容器
    state.playerEffects.value = createEmptyContainer();
    state.enemyEffects.value = {};

    // P15-013 修复：totalExp/totalGold/rewardsCredited 声明在 try 外，
    // 供 catch 分支按实际入账情况如实回填弹窗数值
    let totalExp = 0;
    let totalGold = 0;
    let rewardsCredited = false;

    try {
      // 双日志职责说明（CMB-3）：
      // - ctx.log（useLogStore）：冒险日志，记录战斗结果的摘要（击败/获得经验/逃跑等），面向玩家回顾
      // - log（useCombatLog）：战斗日志，记录详细的逐回合战斗事件，面向战斗回放与调试
      // 两者独立写入，互不干扰，避免职责混乱
      state.state.value = 'ended';

      // N6 收尾：文案与奖励口径统一走 `outcomeEnemies`（已剔除客侧宠物）——
      // 宠物不是「被打败的对手」，协作队友的宠物更不该出现在「击败 XXX」里
      const enemyNames = state.outcomeEnemies.value.map(e => e.name).join('、');

      // P20-014：按来源分流。机制召唤物/分裂体的 dataId 与区域野怪模板同 id
      // （boss_undead_knight 召的正是 mob_skeleton），只凭 dataId 无从区分，
      // 于是"拖延打召唤物"可全额刷经验金币、刷区域掉落、刷击杀类任务进度。
      // 口径三条：① exp/gold 按 BOSS_SUMMON_REWARD_RATIO 折算（calculateVictoryRewards）
      // ② 不掉任何掉落（useLootHandler.handleLoot 内守卫）③ 不上报击杀任务进度与
      // 猎人驯服候选（本文件用 nativeEnemies 过滤）。
      const nativeEnemies = state.enemies.value.filter(e => !isMechanicSummon(e));

      if (result === 'victory') {
        // N5 PvP 对战：友谊赛零奖励（设计稿 8.4）。胜利只记胜负，不入账经验金币、
        // 不掉任何东西、不上报击杀类任务——即便化身数值本就是 0，`gainExp(0)` 仍会
        // 触发一次角色写档，结算面板还会出现「获得 0 经验值」这种误导性文案。
        const duel = state.noRewards.value;
        const rewards = calculateVictoryRewards(state.outcomeEnemies.value);
        // 对战显式归零（不只是靠化身零数值）：P15-013 的既定口径是「弹窗展示值 == 实际入账值」，
        // 而本分支下面向实际入账被跳过（见下方 gainExp/gainGold），展示值若仍按数据累加，
        // 一旦化身数值被改出非零收益（复用化身构造函数等），弹窗就会谎报一笔从未到账的经验金币。
        totalExp = duel ? 0 : rewards.exp;
        totalGold = duel ? 0 : rewards.gold;

        state.combatResult.value = result;
        state.expGained.value = totalExp;
        state.goldGained.value = totalGold;

        ctx.log.addLogEntry({
          id: generateLogId(), timestamp: Date.now(), type: 'combat',
          message: duel ? `战胜了 ${enemyNames}！` : `击败 ${enemyNames}！`, icon: 'game-icons:laurel-crown'
        });

        if (!duel && totalExp > 0) {
          ctx.log.addLogEntry({
            id: generateLogId(), timestamp: Date.now(), type: 'combat',
            message: `获得 ${totalExp} 点经验值`, icon: 'game-icons:star-formation'
          });
        }
        if (!duel && totalGold > 0) {
          ctx.log.addLogEntry({
            id: generateLogId(), timestamp: Date.now(), type: 'combat',
            message: `获得 ${totalGold} 金币`, icon: 'game-icons:two-coins'
          });
        }

        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_end', isCrit: false, isDodge: false,
          message: duel
            ? `对战胜利！你战胜了 ${enemyNames}！（本局不计经验、金币与掉落）`
            : `战斗胜利！获得 ${totalExp} 经验值和 ${totalGold} 金币！`
        });

        if (!duel) {
          await Promise.all([
            ctx.character.gainExp(totalExp),
            ctx.character.gainGold(totalGold)
          ]);
          // P15-013 修复：奖励已实际入账，后续步骤异常时弹窗仍显示真实入账值
          rewardsCredited = true;
        }

        // P13-002/P13-003 修复：onKill 已移动到各击杀路径（playerAttack/playerSkill/playerUseItem/
        // tickAllEffects DOT/singlePetTurn）在敌人死亡时统一触发一次。
        // 此处不再调用，避免与 DOT 击杀（tickAllEffects）重复触发导致资源翻倍。

        // 处理掉落
        // P15-712 校正：原注释"所有敌人均可配置 drops，普通怪物与 Boss 统一处理"与实际不符。
        // handleLoot 内部分两条互斥路径：Boss 消费自身 drops，普通怪物只 roll 区域 lootPool，
        // 普通怪物模板上的 drops 不参与结算（详见 useLootHandler.handleLoot）。
        // P2-36 修复：通过 playerHolder 延迟引用 player，避免 TDZ 风险
        // N6 收尾：掉落循环同样只认 `outcomeEnemies`。`handleLoot` 对普通怪是
        // **逐个 roll 区域 lootPool**（不看死亡与否、不看 drops），一只活着的协作宠物
        // 会凭空多 roll 一份区域掉落——幻影战利品必须由口径本身挡住。
        if (!duel) {
          for (const e of state.outcomeEnemies.value) {
            playerHolder.current?.handleLoot(e, state.lootPool.value);
          }
        }

        // 更新击杀进度
        // P7-002 修复：await + catch 防止 unhandled rejection 和竞态
        // P15-501 修复：并发上报安全 —— questStore.onEnemyKilled 内部按角色串行排队，
        // 链内读取最新实例并复核状态，故此处 Promise.all 可保留
        // P20-014：只上报原生怪，机制召唤物不计击杀类任务进度
        // （否则 westfall_skeletons 这类任务可以不打任何野生骷髅、只刷单场 Boss 召唤物完成）
        if (!duel) {
          await Promise.all(
            nativeEnemies
              .filter(e => e.dataId)
              .map(e => ctx.quest.onEnemyKilled(e.dataId!))
          ).catch(err => console.error('[CombatStore] onEnemyKilled 失败:', err));
        }
      } else if (result === 'defeat') {
        state.combatResult.value = result;
        state.expGained.value = 0;
        state.goldGained.value = 0;

        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_end', isCrit: false, isDodge: false,
          message: state.noRewards.value ? `对战失败！你被 ${enemyNames} 击败了！` : '战斗失败！'
        });

        ctx.log.addLogEntry({
          id: generateLogId(), timestamp: Date.now(), type: 'combat',
          message: `被 ${enemyNames} 击败！`, icon: 'game-icons:death-zone'
        });

        // P3 BIZ-13 审计决策（2026-07-31）：
        // - handleDeath 内部执行 persistCharacter + resurrect（修改角色 HP/MP/经验）
        // - 不 await 的原因：state.cleanup() 仅重置 combat 状态（enemies/combatLogs/initiativeOrder 等），
        //   不涉及 character 模块；resurrect 修改的是 character.value，与 combat 清理无竞态
        // - 性能权衡：await 会增加 ~50ms IO 时间（两次 persistCharacter），影响战斗结束动画响应
        // - 与 exploration/store.ts:416 的对比：exploration 在死亡后立即持久化探索状态，
        //   需要保证探索状态在 character 死亡前完成；combat 场景无此依赖
        // - 风险评估：若 resurrect 在 state.cleanup 之前完成，character.value 已被替换为新对象，
        //   但 cleanup 不读取 character，故无影响
        // P9-043 修复：await handleDeath 确保 character 状态在 cleanup 前完成更新
        // 使用 Promise.resolve 包裹以兼容 mock 返回非 Promise 的情况
        await Promise.resolve(ctx.character.handleDeath()).catch(err => {
          console.error('[CombatStore] handleDeath 异步执行失败:', err);
        });
      } else if (result === 'fled') {
        state.combatResult.value = result;
        state.expGained.value = 0;
        state.goldGained.value = 0;

        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_end', isCrit: false, isDodge: false,
          message: '战斗以逃跑结束'
        });

        ctx.log.addLogEntry({
          id: generateLogId(), timestamp: Date.now(), type: 'combat',
          message: `从 ${enemyNames} 面前逃跑`, icon: 'game-icons:run'
        });
      }

      // P2-1：宠物养成结算（胜利获得经验/亲密度，未参战宠物亲密度衰减）。
      // 放在 cleanup/reset 之前，此时 activePet 与 unlockedPets 仍在
      // P17-016：传入本场击败敌人的模板 ID（dataId），供猎人驯服判定
      // P20-014：驯服候选同样只认原生怪——驯服是"探索遇到野兽并驯服"的收益，
      // 不应由 Boss 机制召唤物供给（现网召唤物 id 与可驯服 id 无交集，属防御性收口）
      pet.petStore.onCombatEnd(
        result === 'victory' ? totalExp : 0,
        result === 'victory',
        nativeEnemies.map(e => e.dataId)
      );

      // P2-46 修复：await saveLogs，避免 dispose/角色切换时日志写入丢失
      // P3-174：forceAll=true 保存全部剩余日志
      await log.saveLogs(true);

      // P21-033：cleanup 前的战利品快照（cleanup → resetState 会清空 combatLoot，
      // 而结果弹窗要在收尾之后继续列明细），与 expGained/goldGained 的回填同一处置
      const lootSnapshot = [...state.combatLoot.value];

      // P3-177：精简 COMBAT_END 事件载荷为最小信号 { result }
      // 消费者（exploration/store.ts、audio/service.ts）仅读取 data.result，
      // 其余字段由监听方自行查询 store 状态。遵循 code_rule.md 跨模块通知最小化原则。
      eventBus.emit(GameEvents.COMBAT_END, { result });

      state.cleanup();
      // cleanup 会重置所有状态（含 combatResult），需在 cleanup 后重新设置结果，
      // 供 UI 结果弹窗展示（v-if="combatStore.combatResult"）及自动关闭逻辑使用
      state.combatResult.value = result;
      state.expGained.value = result === 'victory' ? totalExp : 0;
      state.goldGained.value = result === 'victory' ? totalGold : 0;
      // P21-033 修复：战利品明细同样要跨过 cleanup 回填。`resetState()` 会清空
      // `combatLoot`，而结算面板（P20-027）要在结果停留的数秒内列出「战利品」明细——
      // 掉落是在本 try 中段（handleLoot）写入的，cleanup 一跑就把它们抹掉，
      // 玩家看到的是「战利品闪一下随即消失」，实际永远看不到本局掉落明细。
      state.combatLoot.value = lootSnapshot;
      // P21-033：结果与展示数据均已定型 → 发出最终盖章信号，展示侧据此启动自动关闭倒计时
      eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result });
    } catch (e) {
      console.error('[CombatStore] 结束战斗异常:', e);
      // P15-013 修复：结算异常也需落盘剩余战斗日志（best-effort，二次异常仅记录不吞原异常语义）
      try {
        await log.saveLogs(true);
      } catch (saveErr) {
        console.error('[CombatStore] 结算异常后保存战斗日志失败:', saveErr);
      }
      // P21-033：与正常分支一致，cleanup 前快照已收集的战利品明细，异常路径也如实展示
      const catchLootSnapshot = [...state.combatLoot.value];
      state.cleanup();
      // P8-001 修复：异常时仍设置结果并通知下游，避免战斗状态机不一致
      state.combatResult.value = result;
      // P15-013 修复：异常发生在 gainExp/gainGold 之后时奖励已实际入账，
      // 按入账标记回填真实值，未入账才归零，避免弹窗显示 0 奖励
      state.expGained.value = rewardsCredited ? totalExp : 0;
      state.goldGained.value = rewardsCredited ? totalGold : 0;
      state.combatLoot.value = catchLootSnapshot;
      eventBus.emit(GameEvents.COMBAT_END, { result });
      // P21-033：异常路径同样盖章，否则结果弹窗不会自动关闭（需玩家手点）
      eventBus.emit(GameEvents.COMBAT_RESULT_FINALIZED, { result });
    } finally {
      // P3-156：无论战斗结果如何，都重置宠物系统（清理激活的召唤物、冷却、日志回调）
      pet.petStore.reset();
      // P20-002 修复：无论战斗结果如何（含结算异常），都复位形态系统——
      // 回退形态属性加成、HP 倍率与切换冷却，避免形态增益溢出到战斗外
      try { await ctx.form.reset?.(); } catch (e) { console.error('[CombatStore] 形态系统复位失败:', e); }
    }
  }

  // 7. 先攻/调度层（依赖 endCombat）
  // P16-002 修复：注入 setBonusHooks，否则 on_turn_start（回合开始回资源）与
  // DOT/宠物击杀路径上的套装触发效果全部静默失效
  const initiative = useInitiative(state, log, ctx, enemy, boss, endCombat, passive, pet, setBonusHooks, remotePartyHolder, remoteEnemyHolder, remotePetHolder);

  // P2-35 修复：initiative 已就位，绑定到 initiativeHolder 供 bossCtx.rebuildInitiativeOrder 使用
  initiativeHolder.current = initiative;

  // N1：联机队友行动执行层（房主侧）。
  // `partyUnits` 为空时本层没有任何调用方（先攻序里不会出现 `party:` 顺位），单人路径零开销。
  const remoteParty = useRemotePartyAction(
    state,
    log,
    ctx,
    boss,
    endCombat,
    () => initiative.advanceToNextUnit()
  );
  remotePartyHolder.current = remoteParty;

  // N5：远控敌方单位（PvP 对手化身）行动执行层（房主侧）。
  // `remoteEnemyUnits` 为空时本层没有任何调用方（先攻序里不会出现远控顺位），
  // 单人 / 协作路径零开销。
  const remoteEnemy = useRemoteEnemyAction(
    state,
    log,
    ctx,
    enemy,
    endCombat,
    () => initiative.advanceToNextUnit(),
    (enemyId: string) => initiative.removeUnitFromOrderAndAdvance(enemyId)
  );
  remoteEnemyHolder.current = remoteEnemy;

  // N6：客侧宠物行动执行层（房主侧）。`remotePetUnits` 为空时本层没有任何调用方
  // （先攻序里不会出现宠物顺位、轮头 tick 空转），单人 / 协作 / 无宠物对战零开销。
  const remotePet = useRemotePetAction(
    state,
    log,
    ctx,
    enemy,
    boss,
    endCombat,
    () => initiative.advanceToNextUnit(),
    (enemyId: string) => initiative.removeUnitFromOrderAndAdvance(enemyId),
    (enemyId: string) => initiative.removeUnitFromOrderOnly(enemyId)
  );
  remotePetHolder.current = remotePet;

  /**
   * 客侧宠物召唤落地（N6，net 房主运行时的唯一引擎入口）
   *
   * 门禁（回合归属 / 无存活宠物 / 重召冷却 / petId 白名单）由 net 侧按**已验证面板**
   * 裁决；本函数只负责引擎侧落地：宠物敌人实例入列 → 注册表注入 → 播报 →
   * 重建先攻（与 Boss 召唤小怪同一「战斗中加入敌人 + 重建先攻」先例，
   * `buildInitiativeOrder` 的已行动前缀保留机制保证召唤者本回合不重复行动）。
   *
   * 宠物敌人实例由调用方先行 `enemyStore.registerEnemyInstance` 注册（与对战化身
   * 同一注册路径），这里只做「存在且未入列」的一致性校验。
   */
  function summonRemotePet(unit: CombatRemotePetUnit): { success: boolean; message: string } {
    if (state.state.value !== 'fighting') return { success: false, message: '当前不在战斗中' };
    if (!ctx.enemy.getEnemyById(unit.enemyId)) return { success: false, message: '宠物实例未注册' };
    if (state.enemyIds.value.includes(unit.enemyId)) return { success: false, message: '该宠物已在场' };
    if (state.findRemotePetUnitByPeer(unit.peerId)) return { success: false, message: '该玩家已有存活宠物' };
    state.enemyIds.value.push(unit.enemyId);
    state.addRemotePetUnit(unit);
    // 主人名三档回落（N6 收尾）：对战主人是敌人化身（查实例名）→ 协作主人是
    // 队友单位（不在敌库，用 net 侧传入的昵称）→ 都没有才兜「对手」
    const avatarName =
      ctx.enemy.getEnemyById(unit.avatarEnemyId)?.name ?? unit.ownerName ?? '对手';
    log.addCombatLog({
      actorType: 'system', actorId: 'system', actorName: '系统',
      eventType: 'combat_event', isCrit: false, isDodge: false,
      message: `${avatarName} 召唤了 ${unit.instance.name}`,
    });
    initiative.buildInitiativeOrder();
    return { success: true, message: `召唤了 ${unit.instance.name}` };
  }

  // P14-001 修复：玩家行动重入锁，防止 await 期间快速双击导致双倍消耗/伤害
  // P15-003 修复：skipTurn / summonPet / dismissPet 同样持有此锁，避免 await 窗口内二次结束回合
  let playerActing = false;

  // P15-010 修复：startCombat 初始化门态。置 fighting 后至先攻构建完成前存在 await 窗口，
  // 期间先攻数组为空，玩家行动即使成功也不推进回合（advanceToNextUnit 空数组直接 return）。
  // 未就绪时与 playerActing 锁并列拒绝所有玩家行动入口。
  let combatInitializing = false;

  // 8. 玩家行动层（注入 endCombat 和 passive，消除 (state as any) 依赖）
  // BIZ-5：注入 passive 以便在伤害计算中应用 stat_modifier 和 buff 效果
  // 阶段九：注入 boss 以便调用 Boss 防御/反击/复活机制（已从 usePlayerAction 迁出到 useBossMechanics）
  // P3-156 M4-4：注入 pet 以便 usePlayerSkill 处理狩猎指令宠物联动与召唤/解散技能
  // P16-002 修复：注入 setBonusHooks，否则套装 on_kill（普攻/技能/AOE/物品）与
  // passive（治疗加成/暴击加成/魔法伤害加成）在整条玩家行动链路上静默失效
  const player = usePlayerAction(state, log, ctx, initiative, endCombat, passive, boss, pet, setBonusHooks);

  // P2-36 修复：player 已就位，绑定到 playerHolder 供 endCombat.handleLoot 使用
  playerHolder.current = player;

  // ==================== Action：开始战斗 ====================

  /**
   * 开始战斗（P15-010 修复：增加"初始化中"门态收口）
   *
   * 空敌人列表直接拒绝开战（P15-012：按 P6-008 既定设计，无敌人分支不 emit COMBAT_END，
   * 终态与正常战斗结束一致停留 'idle'）；初始化全程持有门态，未就绪时玩家行动入口拒绝。
   */
  async function startCombat(enemiesData: EnemyInstance[], options?: { lootPool?: AreaLootPool | null; noRewards?: boolean }): Promise<void> {
    // P3-1：防御性重置，防止上一场战斗未正常 endCombat（组件异常卸载等）时
    // 旧的 turnTimerId/bossIntroTimerId 残留并向新战斗 UI 推送过期数据
    state.reset();

    // P15-012 修复：开战前校验敌人列表，空敌人属于非法请求，不开战、不 emit COMBAT_END
    if (enemiesData.length === 0) {
      console.warn('[CombatStore] startCombat 拒绝执行：敌人列表为空');
      return;
    }

    combatInitializing = true;
    try {
      await startCombatInternal(enemiesData, options);
    } finally {
      // P15-010：无论初始化成功或异常，都必须释放门态，避免战斗永久拒绝玩家行动
      combatInitializing = false;
    }
  }

  /**
   * startCombat 的初始化主体（由 startCombat 在门态保护下调用）
   */
  async function startCombatInternal(enemiesData: EnemyInstance[], options?: { lootPool?: AreaLootPool | null; noRewards?: boolean }): Promise<void> {
    state.combatId.value = generateCombatId();
    state.state.value = 'fighting';
    state.enemyIds.value = enemiesData.map(e => e.id);
    state.targetEnemyId.value = null;
    state.turn.value = 'player';
    state.turnCount.value = 1;
    state.combatLogs.value = [];
    // P3-174：重置增量保存指针
    log.resetSaveIndex();
    state.combatResult.value = null;
    state.expGained.value = 0;
    state.goldGained.value = 0;
    // P20-027：新一场战斗不得继承上一场的战利品明细（结算面板会列出已消失的掉落）
    state.combatLoot.value = [];
    state.playerEffects.value = createEmptyContainer();
    state.enemyEffects.value = {};
    state.lootPool.value = options?.lootPool ?? null;
    // N5 PvP 对战：零奖励位随每场战斗显式写入（缺省 false，单机 / 协作路径不变）
    state.noRewards.value = options?.noRewards === true;

    // P2-3：重置技能冷却，防止跨战斗冷却残留
    ctx.skill.resetCooldowns();

    // 初始化玩家资源系统（根据职业创建，空数组表示使用默认 MP 系统）
    state.resourceSystems.value = ResourceSystemFactory.create(ctx.character.classId);
    // 战斗开始钩子：重置资源到初始值
    state.resourceSystems.value.forEach(sys => sys.reset());
    // 天赋 resource_bonus：叠加非 mana 类资源上限（rage_max/energy_max/soul_shard_max/chi_max 等）
    {
      const rb = ctx.talent.resourceBonuses;
      const rbKeys = Object.keys(rb) as string[];
      if (rbKeys.length > 0) {
        for (const sys of state.resourceSystems.value) {
          const maxKey = `${sys.type}_max`;
          const bonus = rb[maxKey];
          if (bonus !== undefined && bonus > 0) {
            // P3-175：使用公共方法替代 as unknown as 直接访问 _maxValue
            sys.addMaxBonus(bonus);
          }
        }
      }
    }

    // 加载当前职业的被动技能并触发战斗开始钩子（Phase 5.2）
    // P3-176：包裹 try/catch，失败时降级为空 passives，避免 state 已 fighting 但 passives 未加载
    try {
      await passive.loadPassives();
    } catch (err) {
      console.error('[CombatStore] loadPassives 失败，降级为空 passives:', err);
    }
    passive.onCombatStart();

    // P3-156：初始化宠物系统（术士/猎人战斗循环接入）
    // P1-2：宠物职业门禁收紧——宠物系统为猎人/术士专属，非宠物职业不初始化宠物系统、
    // 不生成任何宠物状态（替换原 classId==='hunter'?'hunter':'warlock' 的 'warlock' 兜底），
    // 仅清空残留状态，防止角色切换后上一职业的宠物残留并进入先攻顺序
    // P21-008：classId → owner 的映射收口到 pets 层 getPetOwnerByClassId，与宠物图鉴同一口径
    const petOwner = getPetOwnerByClassId(ctx.character.classId);
    if (petOwner) {
      // petStore.initialize 的 logCallback 签名为 (message: string) => void，
      // 而 addCombatLog 接收完整 CombatLog 对象，此处包装为系统日志写入
      pet.petStore.initialize(
        ctx.character.level,
        (msg: string) => log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', isCrit: false, isDodge: false,
          message: msg,
        }),
        petOwner,
      );

      // P3-156 M4-2：从天赋系统同步宠物解锁状态
      // hunter_beast T4-T6 天赋通过 unlock_pet 效果解锁猎豹/野猪/魔暴龙，
      // 此处在战斗开始时从 effectSummary.unlockedPets 重新同步，确保状态一致
      // （天赋可能在非战斗时学习，petStore.initialize 会重置状态，需重新应用）
      // P3-172：通过 ctx.talent.unlockedPets 访问，替代直接 import useTalentStore
      const talentStore = ctx.talent;
      for (const petType of talentStore.unlockedPets) {
        pet.petStore.unlockPet(petType as PetType);
      }
    } else {
      pet.petStore.clear();
    }

    // P20-002 修复：德鲁伊形态系统生命周期接线（与上方宠物职业门禁同一口径，按 classId 收口在 Store 层）
    // - 德鲁伊：initialize() 复位为 humanoid 并清零冷却，形态从人形开始
    // - 非德鲁伊：走 reset()，防止角色切换后上一职业的形态状态/倍率残留进本场战斗
    //   （reset 在 humanoid 形态下不产生属性副作用）
    if (ctx.character.classId === 'druid') {
      ctx.form.initialize?.();
    } else {
      void ctx.form.reset?.();
    }

    boss.initBossFeatures(enemiesData);
    initiative.assignEnemyPositions(enemiesData);

    initiative.buildInitiativeOrder();

    // P15-011 修复：初始化 await 窗口内敌人全部异常死亡 / 玩家死亡时，常规结算路径
    // （玩家行动、敌人回合、效果 tick）皆不命中，补一次胜/负条件检查，走同一 endCombat 收口
    // P20-020 修复：判定条件收口到 resolveCombatOutcome。原写法是 `victory` 在前、
    // `defeat` 在后，与回合内各路径的 defeat 优先相反——同回合双灭时这里会判成胜利并发奖，
    // 而玩家已死必须走复活流程，两侧口径互斥。
    const openingOutcome = resolveCombatOutcome(state.enemies.value, ctx.character.hp);
    if (openingOutcome) {
      await endCombat(openingOutcome);
      return;
    }

    const enemyNames = enemiesData.map(e => e.name).join('、');
    const duel = options?.noRewards === true;

    log.addCombatLog({
      actorType: 'system', actorId: 'system', actorName: '系统',
      eventType: 'combat_start',
      message: duel ? `对战开始！你与 ${enemyNames} 展开对决！` : `战斗开始！你遭遇了 ${enemyNames}！`
    });

    ctx.log.addLogEntry({
      id: generateLogId(), timestamp: Date.now(), type: 'combat',
      message: duel ? `与 ${enemyNames} 开始对战！` : `遭遇 ${enemyNames}！`, icon: 'game-icons:crossed-swords'
    });

    // P17-029：载荷瘦身——只发首敌标识与展示名称，不再携带完整 EnemyInstance
    eventBus.emit(GameEvents.COMBAT_START, { enemyId: enemiesData[0].id, enemyName: enemiesData[0].name });

    const bossIntroEntries = Object.entries(state.bossIntros.value);
    if (bossIntroEntries.length > 0) {
      const [bossId, intro] = bossIntroEntries[0];
      const bossEnemy = enemiesData.find(e => e.id === bossId);
      if (bossEnemy) {
        // 保存定时器 ID 到 state，战斗提前结束时由 resetState/cleanup 清理，
        // 避免向已结束的战斗 UI 推送 Boss 介绍数据
        state.bossIntroTimerId.value = window.setTimeout(() => {
          state.bossIntroTimerId.value = null;
          eventBus.emit(GameEvents.COMBAT_BOSS_INTRO, {
            enemyId: bossId, enemyName: bossEnemy.name, icon: bossEnemy.icon,
            effect: intro.effect, lines: intro.lines, duration: intro.duration
          });
        }, BOSS_INTRO_DELAY);
      }
    }

    eventBus.emit(GameEvents.COMBAT_PLAYER_TURN, null);
    // P2-46 修复：startCombat 为同步函数，使用 .catch 显式处理 saveLogs 错误，避免 unhandled rejection
    log.saveLogs().catch(err => console.error('[CombatStore] startCombat 保存日志失败:', err));
  }

  // ==================== Action：玩家行动 ====================

  /**
   * P15-003 修复：玩家被眩晕/冻结（skipTurn 类控制效果）时的统一处理
   *
   * 记录"无法行动"日志并结束回合，供 playerAction 与 skipTurn 复用，避免两处行为漂移。
   */
  function endTurnWhenControlled(): void {
    log.addCombatLog({
      actorType: 'player', actorId: 'player', actorName: ctx.character.name,
      eventType: 'combat_event', isCrit: false, isDodge: false,
      message: `${ctx.character.name} 无法行动！`
    });
    initiative.endPlayerTurn();
  }

  /**
   * 命中后钩子的统一结算块（P21-049）
   *
   * 「命中 = 有伤害结算」这一门禁（P20-012）此前在 attack / skill 两个分支各写一遍，
   * 而 `case 'item'` 直接 `return await playerUseItem(...)`，于是伤害型物品
   * （火焰卷轴、投掷物、装备主动特效等）命中后：
   *  - 资源系统的 `onAttack`（如战士攻击生成怒气）不触发；
   *  - `on_attack` 被动（吸血、标记、挂 DOT）不触发；
   *  - 套装 `on_hit`（如战士 T2「攻击时产生怒气」）不触发。
   * 玩家表现为「同一件装备，用技能触发、用卷轴不触发」。
   *
   * 抽成单一函数后三条伤害路径共用同一门禁与同一顺序，新增伤害入口不会再次漏接。
   * 技能专属的副资源「+1/击」积攒不在此处（那是技能侧节流通道，见 skill 分支说明）。
   *
   * @param result - 行动结果，用 success / isDodge / damage 三项判定是否构成一次有效命中
   */
  function applyPostHitHooks(result: CombatActionResult): void {
    if (!result.success || result.isDodge || state.combatResult.value) return;
    state.resourceSystems.value.forEach(sys => sys.onAttack?.());
    // P20-011 / P20-012：damage 已是「防御结算后的实际伤害」，全额吸收/无敌时为 0，
    // 吸血被动与套装 on_hit 同门槛，零伤害命中不得白拿资源或回血
    const dealt = result.damage ?? 0;
    if (dealt <= 0) return;
    passive.onAttack(dealt, state.currentTarget.value?.id);
    // P14-307：套装 on_hit 触发效果（概率判定 chance_grant）
    setBonusHooks.onHit((p) => defaultRng.bool(p));
  }

  async function playerAction(action: CombatAction): Promise<CombatActionResult> {
    if (state.state.value !== 'fighting' || state.turn.value !== 'player') {
      return { success: false, type: action.type, message: '不是你的回合！' };
    }

    // P15-010 修复：初始化未完成时先攻数组为空，行动即使成功也不推进回合，统一拒绝
    if (combatInitializing) {
      return { success: false, type: action.type, message: '战斗初始化中，请稍候...' };
    }

    // P14-001 修复：重入锁，防止 await 期间快速双击技能/物品按钮导致双倍消耗/伤害
    if (playerActing) {
      return { success: false, type: action.type, message: '正在执行行动中...' };
    }
    playerActing = true;

    // 控制效果检查
    const disableResult = state.effectRegistry.getDisabledActions(state.playerEffects.value);
    if (disableResult.skipTurn) {
      playerActing = false;
      endTurnWhenControlled();
      return { success: false, type: action.type, isControlled: true, message: '你被控制了，无法行动！' };
    }
    if (action.type === 'skill' && disableResult.types.includes('skill')) {
      playerActing = false;
      return { success: false, type: 'skill', isControlled: true, message: '你被沉默了，无法使用技能！' };
    }

    try {
      let result: CombatActionResult;
      switch (action.type) {
        case 'attack':
          result = player.playerAttack();
          // P21-049：命中后钩子收口到 applyPostHitHooks（门禁与顺序原样保留，见该函数说明）
          applyPostHitHooks(result);
          return result;
        case 'skill': {
          if (!action.skillId) return { success: false, type: 'skill', message: '未指定技能！' };
          result = await player.playerSkill(action.skillId);
          // P15-014 修复：副资源"+1/击"仅保留给普通技能。
          // 生成器技能（generatesResource）已由 usePlayerSkill 按配置数额生成，此处再生成会双重产出；
          // 终结技（scalingResource）已 consume 清零，此处补 1 会导致副资源永远无法全清。
          // P21-049：该 +1 属技能专属的「技能积攒」语义，不并入命中后共享块，
          // 避免普攻 / 物品也按次白攒副资源。
          // P20-004 归位说明：这处 +1 保持 generate(1,'skill')。
          // 它由「施放一次普通技能」这一动作驱动、按次累积，与 usePlayerSkill 的
          // 生成器技能同属技能侧节流通道（副资源 generate 只认 'skill'、
          // 主资源受 *_CAPS.skill 截断）；若误改为 grant()，会绕过这套节流，
          // 让副资源在任意来源下无节制累加。外部授予（被动/套装）才走 grant()。
          if (result.success && !result.isDodge && !state.combatResult.value) {
            const skillDef = ctx.skill.getSkill(action.skillId);
            const allowFlatGenerate = !skillDef?.generatesResource && !skillDef?.scalingResource;
            if (allowFlatGenerate) {
              state.resourceSystems.value.forEach(sys => {
                if (sys.isSecondary) sys.generate(1, 'skill');
              });
            }
          }
          applyPostHitHooks(result);
          return result;
        }
        case 'item': {
          if (!action.itemId) return { success: false, type: 'item', message: '未指定物品！' };
          result = await player.playerUseItem(action.itemId, action.index);
          // P21-049 修复：伤害型物品此前直接 return，命中后三类钩子（资源 onAttack、
          // on_attack 被动、套装 on_hit）全部不触发。现与普攻 / 技能共用同一结算块。
          // 只对伤害型物品接入：纯恢复 / 增益物品的 damage 缺省（见 CombatActionResult 契约），
          // 它们不构成"命中"，若一并接入会让「攻击时产生怒气」这类资源被喝药动作白拿
          if (result.damage !== undefined) applyPostHitHooks(result);
          return result;
        }
        case 'defend':
          // P17-024：玩家防御姿态（挂 defend_stance 减伤 + 结束回合）
          return player.playerDefend();
        case 'form':
          // P20-002：德鲁伊形态切换（成功即消耗回合，与 defend 同口径）
          if (!action.formType) return { success: false, type: 'form', message: '未指定目标形态！' };
          return await playerSwitchForm(action.formType);
        case 'flee':
          return player.playerFlee();
        default:
          return { success: false, type: action.type, message: '未知行动类型！' };
      }
    } catch (e) {
      console.error('[CombatStore] 玩家行动异常:', e);
      if (state.state.value === 'fighting' && state.turn.value === 'player') {
        initiative.endPlayerTurn();
      }
      return { success: false, type: action.type, message: '行动执行失败' };
    } finally {
      playerActing = false;
    }
  }

  // ==================== Action：跳过回合 ====================

  function skipTurn(): SkipTurnResult {
    // P21-023 修复：四条拒绝路径由静默 return 改为显式契约（含原因），
    // 组件侧据此提示并复位 isAnimating（此前 turn 未变化 → 门禁永不复位 → 全按钮锁死）
    if (state.state.value !== 'fighting') return { success: false, message: '当前不在战斗中' };
    if (state.turn.value !== 'player') return { success: false, message: '不是你的回合，无法跳过' };
    // P15-010 修复：初始化未完成时先攻数组为空，跳过回合不推进，统一拒绝
    if (combatInitializing) return { success: false, message: '战斗初始化中，请稍候...' };

    // P15-003 修复：纳入与 playerAction 相同的重入锁——异步行动 await 期间跳过回合
    // 会与本行动各自调用一次 endPlayerTurn，导致同一回合二次推进先攻、跳过其他单位回合
    if (playerActing) return { success: false, message: '正在执行行动中...' };
    playerActing = true;
    try {
      // P15-003 修复：补齐控制效果检查，被眩晕/冻结时按"无法行动"处理（与 playerAction 一致）
      if (state.effectRegistry.getDisabledActions(state.playerEffects.value).skipTurn) {
        endTurnWhenControlled();
        // 回合确实被强制推进（endTurnWhenControlled 内结束玩家回合），故 turn 会变化、门禁照常复位
        return { success: false, isControlled: true, message: '你被控制了，无法行动！' };
      }

      log.addCombatLog({
        actorType: 'player', actorId: 'player', actorName: ctx.character.name,
        eventType: 'combat_turn_end', message: `${ctx.character.name} 跳过了回合`,
        isCrit: false, isDodge: false
      });
      eventBus.emit(GameEvents.COMBAT_SKIP_TURN, null);
      initiative.endPlayerTurn();
      return { success: true, message: `${ctx.character.name} 跳过了回合` };
    } finally {
      playerActing = false;
    }
  }

  // ==================== Action：德鲁伊形态切换（P20-002） ====================

  /**
   * 玩家切换德鲁伊形态
   *
   * 由 `playerAction` 的 `'form'` 分支调用（与 attack/skill/item/defend/flee 并列），
   * 回合态、初始化门态、重入锁与控制效果检查均由 `playerAction` 统一完成，
   * 本函数不重复取锁（否则会撞上 playerAction 已持有的 playerActing 锁）。
   *
   * 设计决策（P20-002）：切换成功即**消耗当前回合**，与 `playerDefend` / `summonPet` 同口径。
   * 形态是常驻属性/倍率切换，若自由切换等于每回合免费反复取增益，
   * 也与防御动作「牺牲一次输出换取生存」的定位不一致。
   * 失败不消耗回合，`message` 供 UI 做失败 toast（项目口径「失败必 toast」）。
   *
   * @param targetForm - 目标形态
   * @returns 战斗动作结果（`type='form'`）
   */
  async function playerSwitchForm(targetForm: DruidFormType): Promise<CombatActionResult> {
    // 职业门禁：形态为德鲁伊专属机制（口径同宠物仅猎人/术士，收口在 Store 层）
    if (ctx.character.classId !== 'druid') {
      return { success: false, type: 'form', message: '只有德鲁伊能切换形态！' };
    }

    const result = await ctx.form.switchTo?.(targetForm);
    if (!result?.success) {
      return { success: false, type: 'form', message: result?.reason || '形态切换失败！' };
    }

    const formName = result.formName || '新形态';
    log.addCombatLog({
      actorType: 'player', actorId: 'player', actorName: ctx.character.name,
      eventType: 'combat_event', isCrit: false, isDodge: false,
      message: `${ctx.character.name} 切换为${formName}，形态属性生效`
    });
    initiative.endPlayerTurn();

    return { success: true, type: 'form', message: `切换为${formName}！` };
  }

  /**
   * 形态技能池门禁（P20-002）
   *
   * 德鲁伊只能施放当前形态 `availableSkills` 内的技能；**其他职业不受形态限制**——
   * 形态永久停在 humanoid，而 humanoid 技能池只含德鲁伊技能，若不按职业收口
   * 会把全职业的技能全部过滤掉。施放链（usePlayerSkill）与技能面板
   * （useCombatUiHelpers.canCastSkill）共用本口径，保证「看得见」与「打得出去」一致。
   *
   * @param skillId - 技能 ID
   * @returns 当前形态下是否可施放
   */
  function isSkillAllowedInForm(skillId: string): boolean {
    return isSkillAllowedByForm(ctx, skillId);
  }

  // ==================== Action：宠物召唤/解散（P3-156） ====================

  /**
   * 召唤宠物（消耗灵魂碎片或集中值，术士/猎人战斗循环接入）
   *
   * 调用 usePetAction.summon 完成资源校验、消耗与实例创建，
   * 召唤成功后重建先攻顺序让宠物加入回合调度。
   *
   * @param petType - 目标宠物（术士或猎人）
   * @returns 召唤结果（含成功标志与提示消息）
   */
  function summonPet(petType: PetType): PetSummonResult {
    if (state.state.value !== 'fighting' || state.turn.value !== 'player') {
      return { success: false, message: '不是你的回合，无法召唤' };
    }
    // P15-010 修复：初始化未完成时拒绝召唤（先攻尚未构建）
    if (combatInitializing) return { success: false, message: '战斗初始化中，请稍候...' };
    // P15-003 修复：纳入与 playerAction 相同的重入锁与控制效果检查
    if (playerActing) return { success: false, message: '正在执行行动中...' };
    if (state.effectRegistry.getDisabledActions(state.playerEffects.value).skipTurn) {
      return { success: false, message: '你被控制了，无法召唤宠物！' };
    }
    playerActing = true;
    try {
      const result = pet.summon(petType);
      if (result.success) {
        // 召唤成功后重建先攻顺序，让宠物加入回合调度
        initiative.buildInitiativeOrder();
        // 召唤消耗回合（与 hunter_summon_pet 技能行为一致）
        initiative.endPlayerTurn();
      }
      return result;
    } finally {
      playerActing = false;
    }
  }

  /**
   * 解散当前宠物
   *
   * 解散后重建先攻顺序，将宠物从回合调度中移除。
   * @returns 解散结果
   */
  function dismissPet(): PetSummonResult {
    if (state.state.value !== 'fighting' || state.turn.value !== 'player') {
      return { success: false, message: '不是你的回合，无法解散' };
    }
    // P15-010 修复：初始化未完成时拒绝解散（先攻尚未构建）
    if (combatInitializing) return { success: false, message: '战斗初始化中，请稍候...' };
    // P15-003 修复：纳入与 playerAction 相同的重入锁与控制效果检查
    if (playerActing) return { success: false, message: '正在执行行动中...' };
    if (state.effectRegistry.getDisabledActions(state.playerEffects.value).skipTurn) {
      return { success: false, message: '你被控制了，无法解散宠物！' };
    }
    playerActing = true;
    try {
      const result = pet.dismiss();
      if (result.success) {
        initiative.buildInitiativeOrder();
        // 解散消耗回合（与 hunter_dismiss_pet 技能行为一致）
        initiative.endPlayerTurn();
      }
      return result;
    } finally {
      playerActing = false;
    }
  }

  // ==================== 资源系统辅助方法 ====================

  /**
   * 检查技能资源是否足够（MP 仍由 skillsStore.castSkill 内部检查，此方法仅检查专属资源）
   * @param skill - 技能数据（含可选 resourceType/resourceCost 字段）
   * @param costReduction - P18-004：天赋资源消耗减免比例（0~1 小数），须与施放侧同口径传入；
   *                        省略等价于按原价判定，会让「折后刚好够用」的技能被误判不可用
   * @returns 是否有足够资源施放
   */
  function canCastSkill(skill: Skill, costReduction = 0): boolean {
    // P14-010 修复：委托共享辅助函数，消除与 usePlayerSkill 的重复实现
    return hasEnoughSkillResource(state.resourceSystems.value, skill, costReduction);
  }

  /**
   * P20-024：读取敌人当前的 Boss 防御状态（无敌 / 剩余护盾），供敌人卡只读徽章渲染。
   *
   * Boss 的 `runtime.invulnerable` / `runtime.shield` 是引擎运行时字段，不进效果容器，
   * 因此不会出现在 `getEnemyEffects` 的增益/减益徽章里。玩家打到无敌阶段或厚盾 Boss 时，
   * 卡面上没有任何"为什么打不动"的线索。此方法把这两个只读事实暴露给 UI；
   * 非 Boss 或无运行时的敌人返回 false / 0（不渲染徽章）。
   *
   * `bossInstances` 是普通 Map（非响应式）：任何防御机制生效都会同批写一条系统日志，
   * 弹窗必然因此重渲染，而渲染函数是即时读取该 Map 的，徽章与实际运行时状态之间
   * 没有可感知滞后。
   */
  function getEnemyDefenseState(enemyId: string): { invulnerable: boolean; shield: number } {
    const runtime = state.bossInstances.get(enemyId)?.runtime;
    if (!runtime) return { invulnerable: false, shield: 0 };
    return {
      invulnerable: runtime.invulnerable === true,
      shield: typeof runtime.shield === 'number' && runtime.shield > 0 ? runtime.shield : 0,
    };
  }

  /**
   * P20-024：敌人站位标签（前排 / 后排），供敌人卡标注站位减伤来源。
   * 无站位数据时返回 null（不渲染标签）。
   */
  function getEnemyRowLabel(enemyId: string): 'front' | 'back' | null {
    const row = state.enemyPositions.value[enemyId]?.row;
    return row === 'front' || row === 'back' ? row : null;
  }

  /**
   * P20-025：玩家当前被效果禁用的行动类型，供 UI 与施放门禁共用同一判定。
   *
   * 「沉默禁用技能」的判定权一直在效果注册表（`handlers/control.ts` 的 `getDisabledActions`），
   * `playerAction` 也正是用这个方法拒绝施放。原 UI 拿不到该结果，只能自己猜哪些按钮该置灰，
   * 结果是玩家被沉默后 4 个技能按钮全亮、点击零反馈。此方法把同一份事实暴露给 UI，
   * UI 不再另立「哪些效果算沉默」的清单，避免与施放链漂移。
   */
  function getPlayerDisabledActions(): { skipTurn: boolean; types: ActionType[] } {
    return state.effectRegistry.getDisabledActions(state.playerEffects.value);
  }

  // P18-026：原 consumeSkillResource（专属资源扣除）已删除。扣除的唯一入口是施放链
  // usePlayerSkill 直调 consumeSkillResourceBySystems 并传入天赋减免，本 Store 不再提供
  // 第二个「按原价扣费」的公共 API（与 enemy/store 的「从未被调用的入口不保留」口径一致）。

  // ==================== 资源释放 ====================

  /**
   * 释放 Store 持有的资源（角色切换时由 GameBootstrap.dispose 调用）
   *
   * 调用 cleanup 清理战斗定时器（turnTimerId / bossIntroTimerId），
   * 避免角色切换时战斗仍在进行导致定时器回调指向已销毁的 Store 实例。
   * cleanup 同时会删除已死亡敌人数据并重置全部战斗状态。
   */
  function dispose(): void {
    state.cleanup();
    // P3-183：重置宠物系统，避免角色切换时 petStore 状态残留
    // P19-007：角色切换需连养成数据（growth / lastParticipated）一并清空，
    // 战斗结束用的是 pet.reset()（保留养成），二者不可混用
    pet.petStore.resetForCharacter();
    // P20-002 修复：角色切换/应用释放时同样强制复位形态系统，回退形态属性加成与倍率，
    // 避免上一角色的形态增益残留到新角色会话
    void ctx.form.reset?.();
  }

  // ==================== 导出 ====================

  /**
   * P15-991：设置当前攻击目标。
   *
   * 原 CombatPopup.selectTarget 直接写 `combatStore.targetEnemyId = id`，绕过 action
   * 直改 store 状态，目标变更分散且无法在 action 层统一校验/收口。收敛为公开 action，
   * UI 经此设置目标（存活等前置校验仍由调用方按交互语义负责）。
   *
   * @param enemyId - 目标敌人 ID；传 null 清除目标
   */
  function setTargetEnemy(enemyId: string | null): void {
    state.targetEnemyId.value = enemyId;
  }

  return {
    // 状态
    state: state.state,
    enemies: state.enemies,
    targetEnemyId: state.targetEnemyId,
    turn: state.turn,
    turnCount: state.turnCount,
    combatId: state.combatId,
    combatLogs: state.combatLogs,
    combatResult: state.combatResult,
    expGained: state.expGained,
    goldGained: state.goldGained,
    // P20-027：本局战利品明细（结算面板列条目，含背包已满未入包的部分）
    combatLoot: state.combatLoot,
    initiativeOrder: state.initiativeOrder,
    currentInitiativeIndex: state.currentInitiativeIndex,
    combatSpeed: state.combatSpeed,
    playerEffects: state.playerEffects,
    enemyEffects: state.enemyEffects,
    enemyPositions: state.enemyPositions,
    resourceSystems: state.resourceSystems,

    // 计算属性
    isInCombat: state.isInCombat,
    aliveEnemies: state.aliveEnemies,
    hasBossEnemy: state.hasBossEnemy,
    bossIntros: state.bossIntros,
    currentTarget: state.currentTarget,
    // P3-156：宠物系统状态（术士/猎人战斗循环）
    // P20-037 修复：三项必须用 `computed` 转发，不能直接取属性值。
    // `pet.petStore` 是 Pinia Store 代理，读一次 `.hasActivePet` 拿到的是**已解包的当前值**
    // （computed 已被代理拆成 boolean），写进本 Store 后就固化成构造时快照（false / null / 初始解锁数组）；
    // Pinia 只做一次 `assign(store, setupStore)`，之后 petStore 再怎么变都不会回流。
    // 后果是战斗弹窗的宠物卡（`CombatPopup.vue` 的 `PetHpBar` 渲染条件）永不出现、
    // 召唤按钮文案恒为「召唤」、召唤弹窗解锁列表恒为建店初值——即「召唤宠物看不到宠物」。
    // 同一 return 块里 `state.*` 与上方 `currentForm` 之所以安全，是因为它们传的是 ref/computed 本身。
    hasActivePet: computed(() => pet.petStore.hasActivePet),
    activePet: computed(() => pet.petStore.activePet),
    unlockedPets: computed(() => pet.petStore.unlockedPets),
    // P21-038：阵亡后的重召冷却剩余回合，供召唤窗把「点了才被拒」的选项预先标灰
    petResummonCooldown: computed(() => pet.petStore.state.resummonCooldown),
    // P20-002：德鲁伊形态系统状态（仅德鲁伊消费，供战斗行动栏形态入口渲染）
    currentForm,
    switchableForms,
    formCooldownRemaining,

    // Action
    startCombat,
    playerAction,
    skipTurn,
    endCombat,
    reset: state.reset,
    // P20-032④：`advanceTurn` 不再作为战斗 Store 的公共 API 暴露（全仓零调用方）。
    // 推进回合的唯一入口是玩家行动 / 结束回合链路里的 `initiative.advanceToNextUnit()`，
    // 单独暴露一个"跳过当前单位一格"的入口会绕过 playerActing 锁与回合结束门禁。
    toggleCombatSpeed: initiative.toggleCombatSpeed,
    addEffectToPlayer: state.addEffectToPlayer,
    // 资源系统辅助方法
    canCastSkill,
    // P20-024：敌人卡只读状态徽章（Boss 无敌/护盾 + 站位前后排）
    getEnemyDefenseState,
    getEnemyRowLabel,
    // P20-025：玩家行动禁用位（沉默 → 技能按钮置灰），与 playerAction 的施放门禁同源
    getPlayerDisabledActions,
    // P20-002：形态技能池门禁（施放链与技能面板共用同一口径）
    isSkillAllowedInForm,
    // P18-026：consumeSkillResource 已删除（第二个按原价扣费的入口）
    // P3-156：宠物召唤/解散
    summonPet,
    dismissPet,
    // P15-991：设置攻击目标（供 UI 经公开 action 修改，替代直写 targetEnemyId）
    setTargetEnemy,
    // ==================== N1 联机队友 ====================
    // 队友单位集合与注入口（net 模块在开战前按成员快照注入；空数组即单人模式）
    partyUnits: state.partyUnits,
    alivePartyUnits: state.alivePartyUnits,
    setPartyUnits: state.setPartyUnits,
    /** 执行一条远程队友意图（net 房主运行时唯一入口） */
    applyRemotePartyAction: remoteParty.applyRemotePartyAction,
    /** 结束队友单位当前回合（协作召唤占回合：行动已另行落地、只差收回合） */
    finishRemotePartyTurn: remoteParty.finishUnitTurn,
    // N5：远控敌方单位（PvP 对手化身）集合与注入口
    // 空数组即「非对战模式」，先攻序的远控分支与敌人 AI 守卫都由它把关
    remoteEnemyUnits: state.remoteEnemyUnits,
    setRemoteEnemyUnits: state.setRemoteEnemyUnits,
    isRemoteEnemyUnit: state.isRemoteEnemyUnit,
    /** 执行一条远控敌方意图（net 房主运行时唯一入口） */
    applyRemoteEnemyAction: remoteEnemy.applyRemoteEnemyAction,
    /** 远控单位回合超时代打（按防御），net 运行时定时器到点调用 */
    defendForRemoteEnemyTimeout: remoteEnemy.defendForTimeout,
    /** 远控单位是否存活（net 快照同步 alive 标记用） */
    isRemoteEnemyAlive: remoteEnemy.isRemoteEnemyAlive,
    /** 结束远控单位当前回合（召唤占回合等「行动已另行落地、只差收回合」的场景） */
    finishRemoteEnemyTurn: remoteEnemy.finishUnitTurn,
    // N6：客侧宠物（PvP）注册表与召唤入口
    // 空集合即「无客侧宠物」，先攻序宠物分支 / 轮头 tick / 胜负口径的宠物分流都由它把关
    remotePetUnits: state.remotePetUnits,
    /** 整体替换 / 清空宠物记录（开局重置与离房清理，召唤走 summonRemotePet） */
    setRemotePetUnits: state.setRemotePetUnits,
    /** 清空宠物注册表与重召冷却（离房 / dispose；敌人实例随 cleanup 回收） */
    clearRemotePets: state.clearRemotePets,
    isRemotePetUnit: state.isRemotePetUnit,
    findRemotePetUnit: state.findRemotePetUnit,
    /** 某位客侧玩家当前存活的宠物（召唤门禁与快照投影用，v1 一人至多一只） */
    findRemotePetUnitByPeer: state.findRemotePetUnitByPeer,
    /** 某位客侧玩家的重召冷却剩余回合（召唤门禁第四连：阵亡冷却期拒） */
    getRemotePetResummonCooldown: state.getRemotePetResummonCooldown,
    /** 宠物召唤落地（net 房主运行时唯一入口；门禁在 net 侧，见函数注释） */
    summonRemotePet,
    /** 主人离房即摘宠（协作队友携宠离场；无冷却无播报，见该函数注释） */
    removeRemotePetForOwnerExit: remotePet.removePetForOwnerExit,
    /** 当前顺位的行动单位 ID（net 运行时校验回合归属用） */
    currentTurnUnitId: computed(
      () => state.initiativeOrder.value[state.currentInitiativeIndex.value] ?? ''
    ),
    // 资源释放
    dispose,
  };
});
