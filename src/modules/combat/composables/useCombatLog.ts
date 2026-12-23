/**
 * 战斗日志 Composable
 *
 * 从 combat store 提取的日志记录和效果上下文创建函数。
 * 依赖 useCombatState() 返回的状态对象来访问 combatId、combatLogs、turnCount。
 *
 * ARCH-6 审计结果：本 composable 仅读取 ctx.character 的只读属性（attributes/
 * effectiveStats/hp/maxHp），不调用任何写入方法，因此 ctx 参数收窄为 ICombatQuery，
 * 在编译期保证无副作用。
 */
import type { CombatLog } from '../types';
import type { EnemyInstance } from '@/modules/enemy';
import type { EffectContext } from '../effects';
import type { ICombatQuery } from '../combatContext';
import { combatDbService } from '../db';
import { generateBattleLogId } from '../service';
import type { useCombatState } from './useCombatState';

export function useCombatLog(state: ReturnType<typeof useCombatState>, ctx: ICombatQuery) {
  /**
   * 保存中的 Promise 引用（防重入锁）
   *
   * P3 BIZ-5 修复：战斗中一次回合可能触发 3-5 次 saveLogs()，每次都保存全量日志。
   * 如果并发调用各自启动 Promise.all，会导致 IndexedDB 事务队列堆积与重复 put。
   * 通过复用同一 Promise，并发调用方等待同一持久化任务完成。
   */
  let savingPromise: Promise<void> | null = null;

  /**
   * 保存代次计数器（P20-019）
   *
   * 竞态成因：`tickAllEffects` / `singleEnemyTurn` 里的 `endCombat(result)` **不 await**，
   * 于是本场收尾的 `saveLogs(true)` 还在 IndexedDB 队列里排队时，玩家就能关弹窗、走格子、
   * 触发下一场战斗；`startCombat` 已把 `combatLogs` 清空并 `resetSaveIndex()`，
   * 而旧任务 `finally` 之前仍会执行 `lastSavedIndex = …`（**旧场的条数**），
   * 使新场开场若干条日志被判定"已保存"而永久不落库。
   *
   * 处置：`resetSaveIndex()`（即"新开一场"的唯一入口）递增代次；异步任务持有自己创建时的
   * 代次，回填指针前先比对，代次已变即说明本任务属于旧场，指针归新场所有，直接丢弃回填。
   * 同时 `savingPromise` 的可复用性也按代次判定，避免新场把旧场的在途任务当成自己的锁。
   */
  let saveGeneration = 0;

  /** 在途任务所属的代次（与 saveGeneration 不等即视为跨场遗留，不可复用其锁） */
  let savingGeneration = 0;

  /**
   * 已保存的日志索引指针（P3-174：增量保存）
   *
   * 每次 saveLogs 仅保存 combatLogs.value.slice(lastSavedIndex)，
   * 避免长战斗中每回合全量重保存导致的 O(n) 性能劣化。
   */
  let lastSavedIndex = 0;

  /**
   * 添加战斗日志（内部方法）
   * @param data - 日志数据（不含自动生成字段）
   *
   * P4-021 修复：对 message 中的名称做基本 HTML 转义，防止日志注入。
   * 虽然名称来自配置数据（非用户输入），但转义是防御性措施。
   */
  function addCombatLog(data: Omit<CombatLog, 'combatId' | 'battleLogId' | 'timestamp' | 'turn'>): void {
    const log: CombatLog = {
      combatId: state.combatId.value,
      battleLogId: generateBattleLogId(),
      timestamp: Date.now(),
      turn: state.turnCount.value,
      ...data,
      // P15-114 修复：统一标记日志归属角色（置于 ...data 之后，以战斗上下文为准，
      // 不允许调用方覆写），删除角色时据此清理 runtime_combatLogs 残留
      characterId: ctx.character.characterId ?? undefined,
      // P4-021：对 message 做 HTML 实体转义
      message: data.message
        ? data.message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        : data.message,
    };
    state.combatLogs.value.push(log);
  }

  /**
   * 持久化战斗日志（内部方法）
   *
   * P3-174 优化：增量保存。
   * - 首次调用启动持久化任务，savingPromise 被赋值
   * - 并发调用直接返回同一 Promise，避免重复保存
   * - 任务完成后清除引用，下次调用将启动新任务
   *
   * P3 BIZ-5 修复：防重入设计，避免 IndexedDB 事务队列堆积与重复 put。
   *
   * P20-018 修复：`forceAll` 的语义是**补尾**而非**从 0 重放**。
   * 原实现 `const start = forceAll ? 0 : lastSavedIndex`，于是 `endCombat` 的
   * `saveLogs(true)` 会把本场已由 `endPlayerTurn` / `singleEnemyTurn` 增量落盘过的日志
   * 逐条重复 `put` 一遍（IndexedDB 覆盖写虽幂等，但每条一次事务 + 一次全表计数）。
   * 现在两条路径共用同一指针起点，`forceAll` 只保留"快照 + 等待在途任务"这两层含义。
   *
   * @param forceAll - 是否对当前日志做独立快照并先等待在途保存任务（endCombat/flush 时传 true）
   */
  async function saveLogs(forceAll: boolean = false): Promise<void> {
    // P20-019：只有"同代"的在途任务才复用；跨场遗留的任务对新场无意义
    const inFlight = savingGeneration === saveGeneration ? savingPromise : null;
    if (inFlight) {
      // P7-008 修复：forceAll 时不能直接复用 in-flight promise（其快照可能不含最新日志）
      if (forceAll) {
        await inFlight;
        // P9-076 修复：in-flight 完成后用独立日志快照执行一次新的 forceAll 保存，
        // 确保最新日志不因竞态丢失。此时 savingPromise 已为 null，重新进入下方主逻辑。
      } else {
        return inFlight;
      }
    }
    // P9-076 修复：forceAll 时记录独立日志快照（深拷贝 slice），避免异步执行期间 combatLogs 被修改
    const logsSnapshot = forceAll ? state.combatLogs.value.slice(0) : null;
    // P20-019：任务持有创建时的代次，用于回填指针前判断"本场是否已被新场顶替"
    const generation = saveGeneration;
    savingGeneration = generation;
    savingPromise = (async () => {
      try {
        const logs = forceAll ? logsSnapshot! : state.combatLogs.value;
        // P3-174 / P20-018：增量保存，起点统一为已保存指针（forceAll 也只是补尾）
        const start = lastSavedIndex;
        const logsToSave = logs.slice(start);
        // P20-018：无新增日志时短路。原实现逐条 `map(saveCombatLog)` 对空列表天然零调用，
        // 改成批量入口后必须显式判空，否则每次收尾都会白跑一次 IndexedDB 事务与全表计数
        if (logsToSave.length > 0) {
          // P20-018：整批交给数据层（单事务 bulkPut + 一次保留策略裁剪），
          // 不再逐条 saveCombatLog —— 后者每条写入后都会跑一次全表计数
          await combatDbService.saveCombatLogs(logsToSave);
        }
        // P20-019：await 期间发生过 resetSaveIndex（新场已开始）时，本任务写的是旧场日志，
        // 指针归新场所有，此处丢弃回填；这些旧日志已落库，不会因此丢失
        if (generation !== saveGeneration) return;
        // 保存成功后推进指针。
        // P16-R05 修复：必须用"本次实际保存的快照长度"而非 await 之后的实时 length。
        // await 期间若有新日志入列，用实时长度会把未保存的新日志一并算作已保存，
        // 后续增量保存从不再覆盖它们的位置起算 → 尾部日志永久漏存。
        lastSavedIndex = start + logsToSave.length;
      } catch (e) {
        console.error('[CombatStore] 保存战斗日志失败:', e);
      } finally {
        // P20-019：旧场任务不得清掉新场任务的锁；跨场遗留的锁由代次判定天然失效
        if (generation === saveGeneration) savingPromise = null;
      }
    })();
    return savingPromise;
  }

  /**
   * 创建玩家效果上下文
   * 通过 ctx.character 读取角色属性（保持响应式）
   */
  function createPlayerEffectContext(): EffectContext {
    return {
      ownerId: 'player',
      ownerType: 'player',
      baseStats: {
        physicalAttack: ctx.character.attributes.physicalAttack,
        physicalDefense: ctx.character.attributes.physicalDefense,
        magicAttack: ctx.character.attributes.magicAttack,
        magicDefense: ctx.character.attributes.magicDefense,
        // P3-185：使用 ?? 替代 ||，避免 dex=0 时被吞掉
        speed: ctx.character.effectiveStats.dex ?? 0,
      },
      currentHp: ctx.character.hp,
      maxHp: ctx.character.maxHp,
    };
  }

  /**
   * 创建敌人效果上下文
   * @param enemy - 敌人实例
   */
  function createEnemyEffectContext(enemy: EnemyInstance): EffectContext {
    return {
      ownerId: enemy.id,
      ownerType: 'enemy',
      baseStats: {
        // P3-88 修复：使用 ?? 替代 ||，避免 0 值被吞掉
        physicalAttack: enemy.physicalAttack ?? 0,
        physicalDefense: enemy.physicalDefense ?? 0,
        magicAttack: enemy.magicAttack ?? 0,
        magicDefense: enemy.magicDefense ?? 0,
        // P1-8 修复：使用实际速度值，与 useInitiative 中先攻计算速度来源一致
        speed: enemy.stats?.dex ?? 0,
      },
      currentHp: enemy.hp,
      maxHp: enemy.maxHp,
    };
  }

  return {
    addCombatLog,
    saveLogs,
    createPlayerEffectContext,
    createEnemyEffectContext,
    /**
     * P3-174：重置增量指针（startCombat 清空日志时调用）
     *
     * P20-019：同时递增保存代次，使上一场仍在排队的落盘任务不再回填本场指针。
     */
    resetSaveIndex: () => {
      saveGeneration++;
      lastSavedIndex = 0;
    },
  };
}
