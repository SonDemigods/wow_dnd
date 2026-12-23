/**
 * 战斗模块服务层（纯函数）
 * 
 * 提供战斗相关的纯计算函数，不持有任何状态，不产生任何副作用。
 * 所有状态管理和副作用（持久化、事件通知）由 Store 层负责。
 */
import type { EnemyInstance } from '../enemy/types';
import type { CombatResult } from './types';
import type { DamageType } from './effects/types';
import { generateId } from '@/utils/db-helpers';
import { defaultRng, type Rng } from '@/utils/rng';
import { FLEE_BASE_CHANCE, FLEE_DEX_COEFFICIENT, BACK_ROW_DAMAGE_REDUCTION_PERCENT, ENEMY_GRID_COLS } from '@/config/combat';

/**
 * 暴击判定
 * @param critChance - 暴击几率（0~1 之间的小数，如 0.05 表示 5%）
 * @param rng - 随机数生成器，默认 `defaultRng`。传入确定性 RNG 可复现战斗
 * @returns 是否暴击
 */
export function rollCritical(critChance: number, rng: Rng = defaultRng): boolean {
  return rng.bool(critChance);
}

/**
 * 闪避判定
 * @param dodgeChance - 闪避几率（0~1 之间的小数，如 0.03 表示 3%）
 * @param rng - 随机数生成器，默认 `defaultRng`
 * @returns 是否闪避
 */
export function rollDodge(dodgeChance: number, rng: Rng = defaultRng): boolean {
  return rng.bool(dodgeChance);
}

/**
 * 计算逃跑成功率
 * @param dex - 敏捷值
 * @returns 逃跑成功率（0~1 之间的小数）
 */
export function calculateFleeChance(dex: number): number {
  // P8-005 修复：钳制到 [0,1]，防止 debuff 导致 dex 为负时逃跑概率为负
  return Math.max(0, Math.min(1, FLEE_BASE_CHANCE + dex * FLEE_DEX_COEFFICIENT));
}

/**
 * 逃跑成功判定
 * @param fleeChance - 逃跑成功率（0~1 之间的小数）
 * @param rng - 随机数生成器，默认 `defaultRng`
 * @returns 是否逃跑成功
 */
export function rollFleeSuccess(fleeChance: number, rng: Rng = defaultRng): boolean {
  return rng.bool(fleeChance);
}

/**
 * 生成战斗 ID
 * @returns 战斗 ID 字符串
 */
export function generateCombatId(): string {
  return generateId('combat');
}

/**
 * 生成战斗日志 ID
 * @returns 战斗日志 ID 字符串
 */
export function generateBattleLogId(): string {
  return generateId('log');
}

/**
 * 判断是否为 Boss 战
 * @param enemy - 敌人实例
 * @returns 是否为 Boss 战
 */
export function isBossCombat(enemy: EnemyInstance): boolean {
  return Boolean(enemy.isBoss);
}

/**
 * 战斗结局（P20-020）
 *
 * 从 `CombatResult` 中取出"可判定"的两态，排除人为写入的 `'fled'`。
 */
export type CombatOutcome = Extract<CombatResult, 'victory' | 'defeat'>;

/**
 * 统一胜负判定（P20-020：胜负条件单源，defeat 优先）
 *
 * 缺陷：同一语义此前在 7 处各自书写，且优先级相反 —— `startCombat` 起手检查是
 * `victory` 在前、`defeat` 在后，而回合内各路径一律 `defeat` 优先；同回合双灭时
 * 起手路径会判成"胜利"。玩家行动链（attack/skill/item）更是完全没有自身 HP 判定，
 * 玩家在己方回合被 `reflect_damage` / `counter_stance` 打到 0 只能等敌方回合才判负。
 *
 * 口径：
 * - **defeat 优先**：玩家与全场敌人同时倒下算失败。理由与回合内既有各路径一致，
 *   且"同归于终"发胜利奖励会与"玩家已死必须复活"的结算侧事实矛盾；
 * - **空敌人集合不算胜利**：`enemies.length === 0` 返回 null（开战时空敌人另有短路，
 *   此处防止回合中出现空集合被 `every` 恒真误判为胜利）；
 * - 本函数是**纯判定**，不做副作用：DOT/普攻击杀的 `onKill` 钩子、Boss 复活检查
 *   等仍须由各路径在判定前后按既有顺序执行（复活会把敌人 HP 拉回正值，
 *   因此"全场是否清空"的判定必须放在复活检查之后重新取值）。
 *
 * @param enemies - 本场敌人实例（读取实时 hp）
 * @param playerHp - 玩家实时 HP
 * @returns `'defeat'` / `'victory'`，均未满足返回 null
 *
 * @see src/modules/combat/store.ts startCombatInternal（起手检查）
 * @see src/modules/combat/composables/useInitiative.ts（回合内三处）
 * @see src/modules/combat/composables/usePlayerAction.ts 等玩家行动链三处
 */
export function resolveCombatOutcome(
  enemies: readonly Pick<EnemyInstance, 'hp'>[],
  playerHp: number,
): CombatOutcome | null {
  if (playerHp <= 0) return 'defeat';
  if (enemies.length > 0 && enemies.every(e => e.hp <= 0)) return 'victory';
  return null;
}

/**
 * 站位减伤倍率（P17-022）
 *
 * 3×2 前后排网格此前仅 UI 消费（布阵纯展示）。站位规则：
 * - 前排阻挡：后排目标在前排仍有存活敌人时，受到的物理伤害按
 *   `BACK_ROW_DAMAGE_REDUCTION_PERCENT` 衰减
 * - 魔法伤害可越过前排，不受阻挡衰减
 * - 目标在前排、前排全灭或无站位数据时倍率为 1
 *
 * 仅作用于指向性攻击（普攻/技能/物品/宠物攻击）；持续伤害与反伤
 * 为非指向性伤害，不受站位影响。
 *
 * @param targetRow - 目标所在排（undefined 表示无站位数据）
 * @param hasFrontRowBlocker - 目标同侧前排是否有存活敌人
 * @param damageType - 伤害类型
 * @returns 伤害倍率（1 或小于 1）
 */
export function computePositionDamageMultiplier(
  targetRow: 'front' | 'back' | undefined,
  hasFrontRowBlocker: boolean,
  damageType: DamageType
): number {
  if (targetRow !== 'back' || !hasFrontRowBlocker) return 1;
  if (damageType !== 'physical') return 1;
  return 1 - BACK_ROW_DAMAGE_REDUCTION_PERCENT / 100;
}

/**
 * 敌人站位格（3×2 网格中的一格）
 *
 * P20-013：原先「开战分配器」（useInitiative.assignEnemyPositions）与「召唤分配器」
 * （useBossMechanics.spawnMinions）各写一份取位逻辑且满位行为相反（前者不写位置、
 * 后者回落到 `{back, col:0}` 与 Boss 同格），故收口为下面的单一纯函数。
 */
export interface EnemySlot {
  /** 所在排 */
  row: 'front' | 'back';
  /** 列下标（0 ~ ENEMY_GRID_COLS-1） */
  col: number;
}

/**
 * 在 3×2 站位网格中挑选一个空位（P20-013）
 *
 * 开战布阵与 Boss 召唤共用此函数，两处只剩「优先填哪一排」这一个差异参数，
 * 满位行为则完全一致：**返回 null 表示无空位**，由调用方决定放弃布阵 / 放弃召唤，
 * 绝不再回落到已占用的格子（原召唤路径的 `backAvailableCol ?? 0` 会让第 7 个单位
 * 与 Boss 同格渲染，并被判定为后排而白吃 `BACK_ROW_DAMAGE_REDUCTION_PERCENT` 减伤）。
 *
 * 注意：`taken` 只应包含**存活**单位的站位——死亡单位的记录由
 * `useCombatState.pruneEnemyPositions` 在新一轮开始时释放，否则死怪会长期占格。
 *
 * @param taken - 已被占用的格子（调用方按存活单位过滤，可含 undefined 占位）
 * @param rowOrder - 行的填充优先顺序（Boss 用 `['back','front']`，小怪用 `['front','back']`）
 * @returns 空位；网格已占满时返回 null
 */
export function pickEnemySlot(
  taken: readonly (EnemySlot | undefined)[],
  rowOrder: readonly EnemySlot['row'][] = ['front', 'back']
): EnemySlot | null {
  const used = new Set(
    taken.filter((slot): slot is EnemySlot => slot !== undefined).map(slot => `${slot.row}:${slot.col}`)
  );
  for (const row of rowOrder) {
    for (let col = 0; col < ENEMY_GRID_COLS; col++) {
      if (!used.has(`${row}:${col}`)) return { row, col };
    }
  }
  return null;
}

/**
 * 统计站位网格中的空位数（P20-013）
 *
 * Boss 一次召唤多只小怪时，需要先把"最多能上几只"算清楚再开始异步创建，
 * 避免创建了实体却因无空位而丢弃（半成品状态）。口径与 `pickEnemySlot` 一致：
 * 同一格被记录多次也只算已占用。
 *
 * @param taken - 已被占用的格子（调用方按存活单位过滤）
 * @returns 剩余空格数
 */
export function countFreeEnemySlots(taken: readonly (EnemySlot | undefined)[]): number {
  const used = new Set(
    taken.filter((slot): slot is EnemySlot => slot !== undefined).map(slot => `${slot.row}:${slot.col}`)
  );
  let free = 0;
  for (const row of ['front', 'back'] as const) {
    for (let col = 0; col < ENEMY_GRID_COLS; col++) {
      if (!used.has(`${row}:${col}`)) free++;
    }
  }
  return free;
}
