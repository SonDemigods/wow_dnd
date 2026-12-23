/**
 * Boss 机制 Composable
 * 
 * 从 combat store 提取的 Boss 专属机制函数。
 * 负责初始化 Boss 阶段管理器、缩放效果值，以及将阶段机制效果应用到玩家或敌人。
 * 
 * S3 解耦：通过 IBossContext 接口注入外部依赖，不再直接 import
 * useCharacterStore / useEnemyStore，使 Boss 机制可独立测试与复用。
 */
import type { EnemyInstance, EnemyOrigin } from '@/modules/enemy';
import type { BossIntro, BossMechanic, BossInstance } from '@/modules/boss';
import { wrapAsBossInstance, isBossEnemyInstance } from '@/modules/boss';
import { BossPhaseManager } from '@/modules/boss';
import {
  generateEffectId,
  addEffectToContainer,
  removeEffectFromContainer,
  createEmptyContainer,
  type Effect,
  type EffectType,
} from '../effects';
import type { useCombatState } from './useCombatState';
import type { useCombatLog } from './useCombatLog';
import { eventBus, GameEvents } from '@/modules/bus';
import { errorReporter } from '@/utils/errorReport';
import { pickEnemySlot, countFreeEnemySlots } from '../service';
import {
  BOSS_COUNTER_DAMAGE_RATIO,
  BOSS_REVIVE_HP_RATIO,
  BOSS_EFFECT_SCALE_STEP,
  BOSS_ELITE_STAT_MULTIPLIER,
  BOSS_SPLIT_HP_RATIO,
  BOSS_ARENA_HAZARD_BASE_DAMAGE,
  BOSS_STEALABLE_BUFF_TYPES,
  MAX_ALIVE_BOSS_SUMMONS,
} from '@/config/combat';

/**
 * Boss 机制上下文接口
 *
 * combat Store 实现此接口并注入 useBossMechanics，消除 Boss 机制逻辑对
 * combat Store / 外部 Store 的直接依赖。
 *
 * 设计原则：
 * - 接口最小化：仅暴露 useBossMechanics 实际需要、且无法通过 state/log
 *   参数获得的外部能力（玩家名称、创建小怪、重建先攻）
 * - 延迟绑定：rebuildInitiativeOrder 通过闭包延迟引用 initiative，
 *   避免构造期循环依赖（useInitiative 依赖 useBossMechanics，反之亦然）
 */
export interface IBossContext {
  /** 获取玩家名称（用于日志显示） */
  getPlayerName(): string;
  /** 创建小怪（Boss 召唤机制） */
  createMinion(dataId: string, level: number): Promise<EnemyInstance | null>;
  /**
   * 回收小怪实例（P21-047：与 `createMinion` 成对的撤销入口）
   *
   * `createMinion` 一落地就把实例登记进 enemy Store 的 `activeEnemyIds` 与 `enemiesCache`，
   * 而战斗侧的缓存回收（useCombatState.cleanup）只按 `state.enemyIds` 逐个删除。
   * 因此"创建成功但放弃入场"的分支必须显式撤销，否则实例会跨战斗滞留在 enemy Store。
   */
  removeMinion(id: string): void;
  /** 重建先攻顺序（召唤小怪后调用，通过闭包延迟绑定 initiative） */
  rebuildInitiativeOrder(): void;
  /** 对玩家造成伤害（Boss 反弹/反击机制） */
  applyDamageToPlayer(amount: number): void;
  /**
   * 治疗敌人（P19-014：healing_zone 走敌人 Store 的回血入口）
   *
   * 原实现 `base.hp = Math.min(...)` 直改 HP，绕过了 `enemy.receiveHeal` 的钳制与
   * 后续钩子扩展点，且日志固定写「恢复了 N 点」而非实际增量（Boss 满血时仍播报回血）。
   */
  healEnemy(id: string, amount: number): void;
}

export function useBossMechanics(
  state: ReturnType<typeof useCombatState>,
  log: ReturnType<typeof useCombatLog>,
  bossCtx: IBossContext,
) {
  /**
   * 初始化 Boss 专属功能（阶段管理器、出场演出、Boss 实例映射）
   *
   * 阶段三 3.5 升级：
   *   - 新增 bossInstances Map 初始化，收口 Boss 运行时状态
   *   - BossInstance.base 与 enemy 同引用，combat 层可通过 bossInstances.get(id) 获取 runtime
   *
   * 阶段四升级：
   *   - EnemyData 已移除 phases/intro 字段定义，EnemyInstance 类型层面不再携带这些字段
   *   - 先创建 BossInstance（wrapAsBossInstance 内部通过类型断言读取附加属性恢复 phases/intro）
   *   - 后续通过 bossInstance.phases/intro 访问，不再通过 e.phases/e.intro
   *
   * TS-2 修复：
   *   - 定义 BossEnemyInstance extends EnemyInstance，phases/intro 在类型层面声明
   *   - isBossEnemyInstance 类型守卫替代 if (e.isBoss) 简单判断，收窄为 BossEnemyInstance
   *   - wrapAsBossInstance 入参改为 BossEnemyInstance，消除 as 断言
   *
   * @param enemiesData - 敌人数据数组（Boss 元素携带 phases/intro 字段）
   */
  function initBossFeatures(enemiesData: EnemyInstance[]): void {
    state.bossPhaseManagers.clear();
    state.bossInstances.clear();
    const intros: Record<string, BossIntro> = {};
    for (const e of enemiesData) {
      // TS-2 修复：用 isBossEnemyInstance 类型守卫收窄为 BossEnemyInstance
      // 替代原先 if (e.isBoss) + wrapAsBossInstance 内部 as 断言
      if (isBossEnemyInstance(e)) {
        // 创建组合式 BossInstance，base 与 enemy 同引用
        const bossInstance = wrapAsBossInstance(e);
        state.bossInstances.set(e.id, bossInstance);
        if (bossInstance.phases.length > 0) {
          state.bossPhaseManagers.set(e.id, new BossPhaseManager());
        }
        if (bossInstance.intro) {
          intros[e.id] = bossInstance.intro;
        }
      }
    }
    state.bossIntros.value = intros;
  }

  /**
   * 按 Boss 等级缩放效果值（线性增长，公式：baseValue × (1 + (level-1) × 0.08)）
   * @param baseValue - 配置中的基础效果值
   * @param bossLevel - Boss 等级
   * @returns 缩放后的效果值
   */
  function scaleBossEffectValue(baseValue: number, bossLevel: number): number {
    // P6-004 修复：魔法数字 0.08 抽取到 config/combat.ts BOSS_EFFECT_SCALE_STEP
    return Math.floor(baseValue * (1 + (bossLevel - 1) * BOSS_EFFECT_SCALE_STEP));
  }

  /**
   * 异步批量召唤小怪并登记到战斗状态（summon_minions / summon_elite / split 共用）
   *
   * P1-6 约定：调用方需在调用前同步清零待召唤标记，避免异步执行期间下一回合重复召唤。
   * P2-32 约定：失败时清理已创建的小怪并记录错误（优雅降级，不向上抛出）。
   * P3-173 约定：异步间隙战斗结束（逃跑/死亡）时中止写入，防止污染已清理的状态。
   *
   * P20-013 修复（两处）：
   * 1. **同时存活上限**：原实现只校验 `count <= 0`，既无存活计数也无上限，按
   *    `intervalTurns` 无限重复召唤（亡者领主每 3 回合 +3），敌方单位数无界增长、
   *    先攻序被无限稀释。现按 `runtime.summonedEnemyIds` 统计存活召唤物（死亡自动回退名额），
   *    受 `MAX_ALIVE_BOSS_SUMMONS` 约束；满位放弃召唤并写日志，部分放行时日志说明只上几只。
   * 2. **站位与开战布阵同源**：原先在此手写取位，前排满后 `backAvailableCol ?? 0` 会回落到
   *    `{back, col:0}`——与 Boss 固定位同格（渲染重叠），且被判为后排而白拿
   *    `BACK_ROW_DAMAGE_REDUCTION_PERCENT` 物理减伤。现改与 `assignEnemyPositions` 共用
   *    `pickEnemySlot`，满位一律不上场（与 `useInitiative` 口径一致），并在取位前先
   *    `pruneEnemyPositions` 释放死者占格。
   *
   * @param boss - Boss 实例（召唤等级取 base.level）
   * @param opts.count - 召唤数量
   * @param opts.minionId - 小怪模板 ID
   * @param opts.label - 失败日志中的机制名称（如"小怪"/"精英"/"分裂体"）
   * @param opts.message - 每个小怪的召唤成功日志文案
   * @param opts.origin - 来源标记（P20-014：`summon_minions` / `summon_elite` 传 `'summon'`、
   *   `split` 传 `'split'`）；胜利结算据此折算经验金币、跳过区域掉落、不上报击杀任务进度
   * @param opts.enhance - 小怪创建后的属性调整回调（精英强化 / 分裂体生命覆盖）
   */
  function spawnMinions(
    boss: BossInstance,
    opts: {
      count: number;
      minionId: string;
      label: string;
      message: (minionName: string) => string;
      origin: EnemyOrigin;
      enhance?: (minion: EnemyInstance) => void;
    },
  ): void {
    const { base, runtime } = boss;
    const { count, minionId, label, message, origin, enhance } = opts;
    if (count <= 0) return;

    // P20-013①：先回收死者占格，再按「存活召唤物数」算剩余名额
    state.pruneEnemyPositions();
    const aliveSummonIds = (runtime.summonedEnemyIds ?? []).filter(id =>
      state.enemies.value.some(e => e.id === id && e.hp > 0)
    );
    runtime.summonedEnemyIds = aliveSummonIds;
    const summonCapacity = Math.max(0, MAX_ALIVE_BOSS_SUMMONS - aliveSummonIds.length);
    const slotCapacity = countFreeEnemySlots(Object.values(state.enemyPositions.value));
    const allowedCount = Math.min(count, summonCapacity, slotCapacity);
    if (allowedCount <= 0) {
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: base.id,
        targetName: base.name, isCrit: false, isDodge: false,
        message: summonCapacity <= 0
          ? `${base.name} 试图召唤${label}，但它的召唤物已达同时存活上限（${MAX_ALIVE_BOSS_SUMMONS}）！`
          : `战场已经没有空位，${base.name} 召唤的${label}无法入场！`
      });
      return;
    }
    if (allowedCount < count) {
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: base.id,
        targetName: base.name, isCrit: false, isDodge: false,
        message: `${base.name} 的召唤仪式受到压制，只召唤出 ${allowedCount} / ${count} 只${label}。`
      });
    }

    /**
     * 撤销一只小怪（P21-047）
     *
     * `createMinion` 已经把实例登记进 enemy Store，而战斗的缓存回收只按 `state.enemyIds`
     * 逐个删——未入场的实例永远不会被回收。故放弃入场时必须四处一并回滚：站位、
     * `enemyIds`、本轮召唤名额、以及 enemy Store 的实例本体。
     * 四处删除均按 id 幂等，未登记的分支调用等同只删 Store。
     */
    const discardMinion = (minionId: string): void => {
      if (state.enemyPositions.value[minionId]) {
        const newPos = { ...state.enemyPositions.value };
        delete newPos[minionId];
        state.enemyPositions.value = newPos;
      }
      const idx = state.enemyIds.value.indexOf(minionId);
      if (idx >= 0) {
        const newIds = [...state.enemyIds.value];
        newIds.splice(idx, 1);
        state.enemyIds.value = newIds;
      }
      runtime.summonedEnemyIds = (runtime.summonedEnemyIds ?? []).filter(id => id !== minionId);
      bossCtx.removeMinion(minionId);
    };

    // 异步批量创建小怪，一次性重建先攻顺序
    (async () => {
      const newMinions: { id: string; name: string }[] = [];
      try {
        for (let i = 0; i < allowedCount; i++) {
          const minion = await bossCtx.createMinion(minionId, base.level);
          // P3-173：战斗在 createMinion 期间可能已结束（玩家逃跑/死亡），guard 防止写入已清理的状态
          // P21-047：guard 命中时实例已在 enemy Store 落地，须撤销后再退出
          if (state.state.value !== 'fighting') {
            if (minion) discardMinion(minion.id);
            return;
          }
          if (!minion) {
            // BUG-008：模板缺失时 createMinion 返回 null，旧代码静默跳过 —— 玩家只看到
            // "召唤了" 的台词却没有任何小怪。这里把失败显式化（上报 + 一条战斗日志）。
            errorReporter.report(new Error(`召唤物模板不存在: ${minionId}`), 'manual', {
              context: `Boss「${base.name}」召唤失败：createEnemy('${minionId}') 返回 null（模板缺失或等级非法）`,
            });
            log.addCombatLog({
              actorType: 'system', actorId: 'system', actorName: '系统',
              eventType: 'combat_event', targetType: 'enemy', targetId: minionId,
              targetName: minionId, isCrit: false, isDodge: false,
              message: `${base.name} 的召唤仪式没有生效……`,
            });
            break;
          }
          // P20-014：`createMinion` 走 enemy Store 的通用创建口，默认标 native；
          // 此处改写为机制来源，胜利结算据此折算 exp/gold、跳过区域掉落、
          // 不上报击杀任务进度（见 enemy/service.ts isMechanicSummon 的三处消费口径）
          minion.origin = origin;
          enhance?.(minion);
          // P20-013②：与开战布阵共用 pickEnemySlot（小怪优先前排），名额已预先按空格数钳制
          // P21-047：钳制之后仍有 await 间隙，双 Boss 同回合交错召唤可把空格吃光，
          // 此时已创建实例必须撤销，否则成为"在 enemy Store 里、不在战斗里"的孤儿
          const slot = pickEnemySlot(Object.values(state.enemyPositions.value), ['front', 'back']);
          if (!slot) {
            discardMinion(minion.id);
            break;
          }
          state.enemyPositions.value = {
            ...state.enemyPositions.value,
            [minion.id]: slot
          };
          state.enemyIds.value.push(minion.id);
          runtime.summonedEnemyIds = [...(runtime.summonedEnemyIds ?? []), minion.id];
          newMinions.push({ id: minion.id, name: minion.name });
        }
        // 所有小怪创建完成后，一次性重建先攻顺序
        if (newMinions.length > 0) {
          bossCtx.rebuildInitiativeOrder();
          for (const m of newMinions) {
            log.addCombatLog({
              actorType: 'system', actorId: 'system', actorName: '系统',
              eventType: 'combat_event', targetType: 'enemy', targetId: m.id,
              targetName: m.name, isCrit: false, isDodge: false,
              message: message(m.name)
            });
          }
        }
      } catch (err) {
        // P2-32 修复：优雅降级 —— 清理已创建的小怪避免半成品状态污染战斗，
        // 并通过战斗日志和错误上报记录失败原因（替代原仅 console.warn 的吞异常行为）
        console.error(`[BossMechanics] ${base.name} 召唤${label}失败，清理已创建的 ${newMinions.length} 个小怪:`, err);
        // P20-013①：回滚本轮登记的召唤物名额，避免失败的小怪永久占用上限；
        // P21-047：同一处回滚顺带撤销 enemy Store 的实例本体（原实现只摘站位与 enemyIds，
        // 实例仍留在缓存与 activeEnemyIds 里，而战斗结束按 enemyIds 回收，永远删不到它）
        for (const m of newMinions) discardMinion(m.id);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'enemy', targetId: base.id,
          targetName: base.name, isCrit: false, isDodge: false,
          message: `${base.name} 的召唤仪式被打断！`
        });
      }
    })();
  }

  /**
   * 应用 Boss 机制的实际效果到玩家或敌人
   *
   * 阶段三 3.5 升级：入参从 EnemyInstance 改为组合式 BossInstance
   *   - 战斗属性（name/level/hp/maxHp/id）通过 boss.base 访问
   *   - 运行时状态（pendingSummons 等）通过 boss.runtime 访问
   *
   * @param boss - 组合式 Boss 实例
   * @param mechanic - 本轮触发的机制配置对象本体（P21-046：不再按类型反查）
   */
  function applyMechanicEffect(boss: BossInstance, mechanic: BossMechanic): void {
    // P21-046 修复：原入参是 mechType + phase，内部用
    // `phase.mechanics.find(m => m.type === mechType)` 反查参数，同阶段两条同类型机制时
    // 永远命中第一条，第二条的参数（召唤数量 / 光环类型 / 治疗量…）永久失效且无提示。
    const mechType = mechanic.type;
    const params = mechanic.params || {};
    const playerName = bossCtx.getPlayerName();
    const { base, runtime } = boss;

    switch (mechType) {
      case 'stun_player': {
        // P3-90 修复说明：turns=0 无实际意义（眩晕 0 回合等于无效），使用 || 提供默认值 1
        const turns = Number(params?.turns) || 1;
        const stunEffect: Effect = {
          id: generateEffectId(),
          type: 'stun',
          remainingTurns: turns,
          value: 1,
          source: 'enemy',
          sourceName: base.name
        };
        addEffectToContainer(state.playerEffects.value, stunEffect, state.effectRegistry);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'player', targetId: 'player',
          targetName: playerName, isCrit: false, isDodge: false,
          message: `${playerName} 被 ${base.name} 眩晕了 ${stunEffect.remainingTurns} 回合！`
        });
        break;
      }
      case 'silence_player': {
        // P3-90 修复说明：turns=0 无实际意义（沉默 0 回合等于无效），使用 || 提供默认值 2
        const turns = Number(params?.turns) || 2;
        const silenceEffect: Effect = {
          id: generateEffectId(),
          type: 'silence',
          remainingTurns: turns,
          value: 1,
          source: 'enemy',
          sourceName: base.name
        };
        addEffectToContainer(state.playerEffects.value, silenceEffect, state.effectRegistry);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'player', targetId: 'player',
          targetName: playerName, isCrit: false, isDodge: false,
          message: `${playerName} 被 ${base.name} 沉默了 ${silenceEffect.remainingTurns} 回合！`
        });
        break;
      }
      case 'debuff_aura': {
        const debuffType = String(params?.debuffType ?? 'attack_down');
        const baseValue = Number(params?.value) || 10;
        // P3-90 修复说明：turns=0 无实际意义（减益持续 0 回合等于无效），使用 || 提供默认值 3
        const turns = Number(params?.turns) || 3;
        const scaledValue = scaleBossEffectValue(baseValue, base.level);
        const debuffEffect: Effect = {
          id: generateEffectId(),
          type: debuffType as EffectType,
          remainingTurns: turns,
          value: scaledValue,
          source: 'enemy',
          sourceName: base.name
        };
        addEffectToContainer(state.playerEffects.value, debuffEffect, state.effectRegistry);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'player', targetId: 'player',
          targetName: playerName, isCrit: false, isDodge: false,
          message: `${playerName} 受到 ${base.name} 的减益光环影响！`
        });
        break;
      }
      case 'aoe_attack': {
        // aoe_attack 标记已由 engine 设置在 runtime.aoeNextAttack，在 enemyAction 中通过 bossInstances 读取
        // 这里记录日志即可
        break;
      }
      case 'summon_minions': {
        // summon_minions 标记已由 engine 设置在 runtime.pendingSummons，需要实际创建小怪
        const count = runtime.pendingSummons || 0;
        if (count > 0) {
          // P1-6 修复：同步清零 pendingSummons，避免异步执行期间下一回合重复召唤
          runtime.pendingSummons = 0;
          spawnMinions(boss, {
            count,
            // P17-023 修复：召唤物种类走 params.minionId（与 summon_elite 同口径），
            // 原硬编码 'slime' 导致亡灵/恶魔/虚空 Boss 的召唤物永远是史莱姆
            minionId: String(params?.minionId ?? 'slime'),
            origin: 'summon',
            label: '小怪',
            message: (minionName) => `${base.name} 召唤了 ${minionName}！`,
          });
        }
        break;
      }
      case 'summon_elite': {
        // summon_elite 标记已由 engine 设置在 runtime.pendingEliteSummons
        if (runtime.pendingEliteSummons) {
          runtime.pendingEliteSummons = false;
          // P14-602 口径：params 可能为字符串数字；count:0 合法（不召唤），不被默认值覆盖
          const parsedCount = Number(params?.count);
          const count = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.floor(parsedCount) : 1;
          spawnMinions(boss, {
            count,
            minionId: String(params?.minionId ?? 'slime'),
            origin: 'summon',
            label: '精英',
            message: (minionName) => `${base.name} 召唤了精英 ${minionName}！`,
            enhance: (minion) => {
              // 精英强化：生命与伤害按 BOSS_ELITE_STAT_MULTIPLIER 放大
              minion.maxHp = Math.max(1, Math.round(minion.maxHp * BOSS_ELITE_STAT_MULTIPLIER));
              minion.hp = minion.maxHp;
              minion.damage = [
                Math.round(minion.damage[0] * BOSS_ELITE_STAT_MULTIPLIER),
                Math.round(minion.damage[1] * BOSS_ELITE_STAT_MULTIPLIER),
              ];
            },
          });
        }
        break;
      }
      case 'split': {
        // 分裂：生成 Boss 复制体（生命为 Boss 上限的 BOSS_SPLIT_HP_RATIO），不消耗 Boss 生命
        // minionId 默认 'slime'：避免用 Boss 模板 id 召唤触发 enemyStore 的 bossCreateFn
        // 回退生成完整 Boss 实例（携带 phases/isBoss）造成战斗状态污染，可经 params.minionId 覆盖
        const parsedCount = Number(params?.count);
        const count = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.floor(parsedCount) : 2;
        spawnMinions(boss, {
          count,
          minionId: String(params?.minionId ?? 'slime'),
          origin: 'split',
          label: '分裂体',
          message: (minionName) => `${base.name} 分裂出了 ${minionName}！`,
          enhance: (minion) => {
            const splitHp = Math.max(1, Math.floor(base.maxHp * BOSS_SPLIT_HP_RATIO));
            minion.maxHp = splitHp;
            minion.hp = splitHp;
            minion.name = `${base.name}的分裂体`;
          },
        });
        break;
      }
      case 'arena_hazard': {
        // 场地危险：对玩家造成环境伤害（基础值按 Boss 等级缩放）
        const raw = params?.damage;
        const baseDamage = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : BOSS_ARENA_HAZARD_BASE_DAMAGE;
        const hazardDamage = scaleBossEffectValue(baseDamage, base.level);
        bossCtx.applyDamageToPlayer(hazardDamage);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_damage', targetType: 'player', targetId: 'player',
          targetName: playerName, damage: hazardDamage, isCrit: false, isDodge: false,
          message: `场地危险！${playerName} 受到 ${hazardDamage} 点环境伤害！`
        });
        break;
      }
      case 'steal_buff': {
        // 偷取增益：移除玩家一个正面增益并以 Boss 为来源重新施加到 Boss 自身
        const stealable = BOSS_STEALABLE_BUFF_TYPES as readonly EffectType[];
        const playerContainer = state.playerEffects.value;
        const stolen = playerContainer.effects.find(e => stealable.includes(e.type));
        if (stolen) {
          removeEffectFromContainer(playerContainer, stolen.type, state.effectRegistry);
          const bossContainer = state.enemyEffects.value[base.id] ?? createEmptyContainer();
          state.enemyEffects.value[base.id] = bossContainer;
          addEffectToContainer(bossContainer, {
            ...stolen,
            id: generateEffectId(),
            source: 'enemy',
            sourceName: base.name,
          }, state.effectRegistry);
          log.addCombatLog({
            actorType: 'system', actorId: 'system', actorName: '系统',
            eventType: 'combat_event', targetType: 'player', targetId: 'player',
            targetName: playerName, isCrit: false, isDodge: false,
            message: `${base.name} 偷取了 ${playerName} 的增益并据为己有！`
          });
        } else {
          log.addCombatLog({
            actorType: 'system', actorId: 'system', actorName: '系统',
            eventType: 'combat_event', targetType: 'enemy', targetId: base.id,
            targetName: base.name, isCrit: false, isDodge: false,
            message: `${base.name} 试图偷取增益，但 ${playerName} 身上没有可偷取的增益！`
          });
        }
        break;
      }
      case 'healing_zone': {
        // P5-007 修复：使用 ?? 替代 || 避免 0 值被吞；Number() 对 undefined 返回 NaN 故先判空
        const rawHeal = params?.healPerTurn;
        const healAmount = rawHeal != null && Number.isFinite(Number(rawHeal)) ? Number(rawHeal) : 5;
        // P19-014 修复：改走敌人 Store 的 receiveHeal（与 P3-184 的敌方 regen 同入口），
        // 并按「回血前后的实际增量」写日志。原实现直改 base.hp 且固定播报 healAmount，
        // Boss 满血时仍写「恢复了 N 点生命值」，玩家据此判断血量会误判。
        const hpBefore = base.hp;
        bossCtx.healEnemy(base.id, healAmount);
        const healed = base.hp - hpBefore;
        if (healed > 0) {
          log.addCombatLog({
            actorType: 'system', actorId: 'system', actorName: '系统',
            eventType: 'combat_heal', targetType: 'enemy', targetId: base.id,
            targetName: base.name, isCrit: false, isDodge: false,
            message: `${base.name} 从生命恢复区域恢复了 ${healed} 点生命值！`
          });
        }
        break;
      }
      default:
        // 其他机制（enrage, damage_shield, reflect_damage 等）已在 engine 中处理
        break;
    }
  }

  /**
   * 应用 Boss 防御机制（无敌/护盾吸收）
   *
   * 阶段九迁移：从 usePlayerAction.ts 迁入，收口 Boss 防御机制到单一 composable。
   * 在玩家造成伤害前调用，根据 Boss 运行时状态（invulnerable/shield）调整最终伤害。
   *
   * @param target - 受击的敌人实例（须为 Boss）
   * @param rawDamage - 原始伤害值
   * @returns 调整后的伤害与是否被完全格挡
   *
   * P20-024：三种格挡结果都会广播 `COMBAT_DAMAGE_BLOCKED`，让特效层在敌人卡上出
   * 「免疫 / 吸收 N」飘字。此前归零只在日志里留一行系统消息，画面零反馈——
   * 玩家点了攻击却看不到任何反应，只能靠翻日志猜"是不是打到无敌阶段了"。
   * 发射点收在此处（而非各攻击路径），普攻 / 技能 / AOE / 物品 / 宠物五条路径共用同一口径。
   */
  function applyBossDefenseMechanics(target: EnemyInstance, rawDamage: number): { damage: number; blocked: boolean } {
    const boss = state.bossInstances.get(target.id);
    if (!boss) {
      return { damage: rawDamage, blocked: false };
    }
    const { runtime } = boss;
    if (runtime.invulnerable) {
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: target.id,
        targetName: target.name, isCrit: false, isDodge: false,
        message: `${target.name} 处于无敌状态，免疫伤害！`
      });
      eventBus.emit(GameEvents.COMBAT_DAMAGE_BLOCKED, {
        enemyId: target.id, enemyName: target.name, reason: 'immune', amount: rawDamage,
      });
      return { damage: 0, blocked: true };
    }
    if (runtime.shield && runtime.shield > 0) {
      if (rawDamage <= runtime.shield) {
        runtime.shield -= rawDamage;
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'enemy', targetId: target.id,
          targetName: target.name, isCrit: false, isDodge: false,
          message: `${target.name} 的护盾吸收了 ${rawDamage} 点伤害！`
        });
        eventBus.emit(GameEvents.COMBAT_DAMAGE_BLOCKED, {
          enemyId: target.id, enemyName: target.name, reason: 'absorb', amount: rawDamage,
        });
        return { damage: 0, blocked: true };
      } else {
        const remaining = rawDamage - runtime.shield;
        const absorbed = runtime.shield;
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_event', targetType: 'enemy', targetId: target.id,
          targetName: target.name, isCrit: false, isDodge: false,
          message: `${target.name} 的护盾被击破！吸收了 ${absorbed} 点伤害。`
        });
        eventBus.emit(GameEvents.COMBAT_DAMAGE_BLOCKED, {
          enemyId: target.id, enemyName: target.name, reason: 'absorb', amount: absorbed,
        });
        runtime.shield = 0;
        return { damage: remaining, blocked: false };
      }
    }
    return { damage: rawDamage, blocked: false };
  }

  /**
   * 应用 Boss 反击机制（反弹伤害/反击姿态）
   *
   * 阶段九迁移：从 usePlayerAction.ts 迁入。
   * 在玩家造成实际伤害后调用，根据 Boss 运行时状态（reflectDamage/counterStance）
   * 对目标造成反击伤害。通过 bossCtx.applyDamageToPlayer 注入玩家伤害，
   * 保持 S3 解耦原则。
   *
   * P9-010 修复：新增 onDamage + damageTargetName 可选参数，用于宠物攻击场景
   * 将反击伤害施加给宠物而非玩家。
   *
   * @param target - 受击的敌人实例（须为 Boss）
   * @param actualDamage - 玩家实际造成的伤害
   * @param onDamage - 可选的伤害回调（默认施加给玩家 owner；宠物场景传 petTakeDamage）
   * @param damageTargetName - 可选的受击方名称（默认玩家名；宠物场景传宠物名）
   */
  function applyBossCounterMechanics(
    target: EnemyInstance,
    actualDamage: number,
    onDamage?: (amount: number) => void,
    damageTargetName?: string,
  ): void {
    if (actualDamage <= 0) return;
    const boss = state.bossInstances.get(target.id);
    if (!boss) return;
    const { runtime } = boss;
    const playerName = bossCtx.getPlayerName();
    const damageFn = onDamage ?? bossCtx.applyDamageToPlayer;
    const receiverName = damageTargetName ?? playerName;

    if (runtime.reflectDamage && runtime.reflectDamage > 0) {
      const reflectAmount = Math.floor(actualDamage * runtime.reflectDamage);
      if (reflectAmount > 0) {
        damageFn(reflectAmount);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_damage', targetType: 'player', targetId: 'player',
          targetName: receiverName, damage: reflectAmount,
          isCrit: false, isDodge: false,
          message: `${target.name} 反弹了 ${reflectAmount} 点伤害！`
        });
      }
    }

    if (runtime.counterStance) {
      const counterDamage = Math.floor(actualDamage * BOSS_COUNTER_DAMAGE_RATIO);
      if (counterDamage > 0) {
        damageFn(counterDamage);
        log.addCombatLog({
          actorType: 'system', actorId: 'system', actorName: '系统',
          eventType: 'combat_damage', targetType: 'player', targetId: 'player',
          targetName: receiverName, damage: counterDamage,
          isCrit: false, isDodge: false,
          message: `${target.name} 反击对 ${receiverName} 造成 ${counterDamage} 点伤害！`
        });
      }
      runtime.counterStance = false;
    }
  }

  /**
   * 检查 Boss 复活机制
   *
   * 阶段九迁移：从 usePlayerAction.ts 迁入。
   * 在玩家击杀 Boss 后调用，若 Boss 携带 canRevive 标记则恢复 50% 生命值。
   * boss.base 与 target 同引用，直接修改 target.hp 即同步到 boss.base.hp。
   *
   * @param target - 被击杀的敌人实例（须为 Boss）
   * @returns 是否触发了复活
   */
  function checkBossRevive(target: EnemyInstance): boolean {
    const boss = state.bossInstances.get(target.id);
    if (!boss) return false;
    if (boss.runtime.canRevive) {
      target.hp = Math.floor(target.maxHp * BOSS_REVIVE_HP_RATIO);
      boss.runtime.canRevive = false;
      log.addCombatLog({
        actorType: 'system', actorId: 'system', actorName: '系统',
        eventType: 'combat_event', targetType: 'enemy', targetId: target.id,
        targetName: target.name, isCrit: false, isDodge: false,
        message: `${target.name} 复活了！恢复 50% 生命值！`
      });
      return true;
    }
    return false;
  }

  return {
    initBossFeatures,
    applyMechanicEffect,
    scaleBossEffectValue,
    applyBossDefenseMechanics,
    applyBossCounterMechanics,
    checkBossRevive
  };
}
