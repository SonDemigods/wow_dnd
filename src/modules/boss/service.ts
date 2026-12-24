/**
 * Boss 模块纯逻辑函数
 *
 * 提供 Boss 实例创建等纯函数，不含 DB 操作和副作用。
 * 复用 enemy/service.ts 的等级缩放（generateEnemyStats）和通用掉落表（BOSS_DROP_TABLE）。
 *
 * BossInstance 扁平化到 EnemyInstance 的逻辑由 GameBootstrap 的 bossCreateFn 回调内联处理，
 * combat state 通过 wrapAsBossInstance 包装回组合式 BossInstance（保持 base 同引用）。
 */
import type { BossInstance, BossTemplate, BossRuntimeState, BossEnemyInstance } from './types';
import type { EnemyInstance, EnemyDrop } from '@/modules/enemy';
import { generateEnemyStats, BOSS_DROP_TABLE } from '@/modules/enemy';
import { BOSS_PANEL_SCALE_MAX, BOSS_PANEL_SCALE_MIN, ENEMY_LEVEL_SCALE_COEFFICIENT } from '@/config/combat';
import { generateId } from '@/utils/db-helpers';
import { defaultRng, type Rng } from '@/utils/rng';

/**
 * Boss 面板锚定修正系数（N13）
 *
 * 散布 Boss 的模板面板只有一份，却按区域等级（运行时取 `levelRange[0]`）出现在
 * 多个等级档。仅靠 `ENEMY_LEVEL_SCALE_COEFFICIENT`（6%/级）成长时，同一份面板在
 * 低等级档相对玩家过强（Lv1 幼龙要 22 回合）、高等级档过扁（Lv14~17 只需 6~7 回合）。
 *
 * 公式（成长斜率与普通怪同源，只加一个"相对标定等级"的修正）：
 *   levelScale(L) = 1 + (L - 1) × ENEMY_LEVEL_SCALE_COEFFICIENT
 *   k(L, baseLevel) = clamp(levelScale(L) / levelScale(baseLevel), MIN, MAX)
 * 最终属性 = `generateEnemyStats(template, level)` 的常规结果 × k。
 * **例外（BUG-011）**：普攻随机区间走的是降权曲线 `0.03/级`，因此
 * `damage = floor(模板 damage × (1 + (L-1) × 0.03) × k)`，而不是 0.06 那条。
 *
 * 语义：`baseLevel` 是面板的标定等级（`BossTemplate.baseLevel`，取该 Boss 出现等级档
 * 区间的中点）。L 低于标定等级 → k < 1（按同一曲线等比下调）；高于 → k > 1。
 * `baseLevel` 缺省时返回 1，保持旧存档/测试夹具的原有口径。
 *
 * 非法输入（BUG-010）：`baseLevel` 非有限数 / 非整数 / < 1（含 `NaN`、`null`、`0`、负数），
 * 或 `level` 非有限数 / < 1 时，一律返回 **1（不做锚定修正）**——既不会把 `NaN` 污染进
 * 全属性，也不会把非法锚点当成 1 级而让高档 Boss 吃满 1.5 倍上限。配置侧由
 * `validateBossLevelRanges` 拦住非法值，这里只做运行时的最后一道兜底。
 *
 * @param level - 本次遭遇的运行时等级（区域 `levelRange[0]`）
 * @param baseLevel - Boss 面板的标定等级
 * @returns 面板锚定修正系数，落在 [BOSS_PANEL_SCALE_MIN, BOSS_PANEL_SCALE_MAX]
 *
 * @see BOSS_PANEL_SCALE_MIN
 * @see BOSS_PANEL_SCALE_MAX
 */
export function resolveBossPanelScale(level: number, baseLevel?: number): number {
  if (
    typeof baseLevel !== 'number'
    || !Number.isFinite(baseLevel)
    || !Number.isInteger(baseLevel)
    || baseLevel < 1
  ) {
    return 1;
  }
  if (typeof level !== 'number' || !Number.isFinite(level) || level < 1) {
    return 1;
  }
  const levelScale = 1 + (level - 1) * ENEMY_LEVEL_SCALE_COEFFICIENT;
  const anchorScale = 1 + (baseLevel - 1) * ENEMY_LEVEL_SCALE_COEFFICIENT;
  const raw = levelScale / anchorScale;
  return Math.min(BOSS_PANEL_SCALE_MAX, Math.max(BOSS_PANEL_SCALE_MIN, raw));
}

/**
 * 按 Boss 模板与等级推导战斗属性（含面板锚定修正，N13）
 *
 * 与普通怪共用 `generateEnemyStats`（同一套 0.06/0.03 系数），只额外传入
 * `resolveBossPanelScale` 的结果。`BossTemplate.baseLevel` 是唯一锚点来源。
 *
 * @param template - Boss 模板
 * @param level - 运行时等级（区域 `levelRange[0]`）
 * @returns 与 `generateEnemyStats` 同形的属性结果
 */
export function generateBossStats(template: BossTemplate, level: number) {
  return generateEnemyStats(template, level, resolveBossPanelScale(level, template.baseLevel));
}

/**
 * 创建完整的 Boss 实例（纯函数，不涉及 DB 和状态存储）
 *
 * 创建流程：
 * 1. 生成唯一 ID（时间戳 + 随机数，复用 generateId 工具函数）
 * 2. 调用 generateBossStats 进行等级缩放（含 N13 的 baseLevel 面板锚定修正）
 *    获取战斗属性（hp/stats/攻击/防御/奖励）
 * 3. 注入 BOSS_DROP_TABLE 通用掉落（8 种药水，概率 15%-60%）
 * 4. 构造组合式 BossInstance：base（EnemyInstance）+ runtime（空）+ phases + intro
 *
 * @param template - Boss 模板数据
 * @param level - Boss 等级（影响属性缩放和奖励计算）
 * @param rng - 随机数生成器，默认 `defaultRng`。传入 `createSeededRng(seed)` 可生成确定性 ID
 * @returns 组合式 Boss 实例（base + runtime + phases + intro）
 */
export function createBossInstance(template: BossTemplate, level: number, rng: Rng = defaultRng): BossInstance {
  // 生成唯一实例 ID（阶段十二：收敛到 generateId，支持注入确定性 RNG）
  const id = generateId('boss', rng);
  // 等级缩放：计算当前等级下的 HP、战斗属性、经验/金币奖励
  // N13：Boss 额外按 baseLevel 做面板锚定修正（普通怪口径不变）
  const derived = generateBossStats(template, level);

  // Boss 掉落：模板配置的 drops + 通用掉落表（药水等）
  const drops: EnemyDrop[] = [
    ...(template.drops ?? []),
    ...BOSS_DROP_TABLE,
  ];

  // 组合式 base：EnemyInstance（扁平战斗属性）
  const base: EnemyInstance = {
    ...template,
    id,
    dataId: template.id,
    level,
    // 战斗运行时状态
    hp: derived.hp,
    maxHp: derived.maxHp,
    stats: derived.stats,
    // 等级缩放后的奖励
    expReward: derived.expReward,
    goldReward: derived.goldReward,
    // 覆盖模板原始值，使用等级缩放后的战斗属性
    physicalAttack: derived.physicalAttack,
    physicalDefense: derived.physicalDefense,
    magicAttack: derived.magicAttack,
    magicDefense: derived.magicDefense,
    damage: derived.damage,
    drops,
    // P20-014：Boss 本体是遭遇的内容本体，来源固定为 native
    // （其机制召唤物另标 summon / split，见 useBossMechanics.spawnMinions）
    origin: 'native',
  };

  // 组合式 runtime：初始为空对象，由 engine 执行器在战斗中注入
  const runtime: BossRuntimeState = {};

  return {
    base,
    isBoss: true,
    // P9-031 修复：深拷贝 phases 及 mechanics，防止 engine 修改 lastTriggerTurn 污染模板
    // P15-022 修复：mechanics 缺失/非数组时补空数组容错，避免旧数据/手改数据 phase.mechanics.map 抛错
    phases: template.phases?.map(phase => ({
      ...phase,
      mechanics: (Array.isArray(phase.mechanics) ? phase.mechanics : []).map(m => ({ ...m })),
    })) ?? [],
    intro: template.intro,
    runtime,
  };
}

// ============================================================================
// 类型守卫
// ============================================================================

/**
 * 类型守卫：判断 EnemyInstance 是否为 BossEnemyInstance
 *
 * TS-2 修复：替代 `wrapAsBossInstance` 内的 `as EnemyInstance & { phases?: ...; intro?: ... }` 断言。
 *
 * 判定依据：`isBoss === true`。由 `bossCreateFn` 构造不变量保证：所有 `isBoss: true` 的
 * 敌人实例均携带 `phases`（可能为空数组）与 `intro`（可能为 undefined）字段。
 *
 * 使用场景：
 * - `useBossMechanics.initBossFeatures` 遍历 `enemiesData: EnemyInstance[]` 时，
 *   用此守卫收窄为 `BossEnemyInstance` 后传给 `wrapAsBossInstance`
 *
 * @param enemy - 待判断的敌人实例
 * @returns 是否为 Boss 敌人实例（携带 phases/intro 字段）
 */
export function isBossEnemyInstance(enemy: EnemyInstance): enemy is BossEnemyInstance {
  return enemy.isBoss === true;
}

// ============================================================================
// 组合式 BossInstance 包装函数
// ============================================================================

/**
 * 将扁平 BossEnemyInstance 包装为组合式 BossInstance（保持 base 同引用）
 *
 * 用途：combat state 的 initBossFeatures 在战斗开始时，对 enemy store 中的 Boss
 * 敌人包装为组合式 BossInstance，存入 state.bossInstances Map。
 *
 * 同引用的意义：
 * - engine 修改 `boss.base.physicalAttack` 会立即反映到 `enemy.physicalAttack`
 * - combat 层持有 EnemyInstance，无需感知 BossInstance 即可读到 engine 写入的战斗属性
 *
 * phases/intro 配置的传递（TS-2 修复后）：
 * - enemy store 持有 Boss 的扁平数据，类型为 `EnemyInstance`（widened）
 * - 调用方通过 `isBossEnemyInstance` 类型守卫收窄为 `BossEnemyInstance` 后传入
 * - `phases`/`intro` 作为 `BossEnemyInstance` 的类型字段直接读取，无需断言
 * - 避免了原先 `as EnemyInstance & { phases?: ...; intro?: ... }` 的类型断层
 *
 * 阶段五升级：
 *   - 保留 wrapAsBossInstance：它是 combat state 包装 enemy store 数据的必要函数
 *
 * 使用场景：
 * - combat state 的 bossInstances Map 初始化时包装 BossEnemyInstance
 * - boss/store.ts 的 initBossCombat 接受 BossEnemyInstance 时内部包装
 *
 * @param enemy - 扁平 BossEnemyInstance（isBoss=true，携带 phases/intro 字段）
 * @returns 组合式 BossInstance（base 与 enemy 同引用，runtime 初始为空）
 */
export function wrapAsBossInstance(enemy: BossEnemyInstance): BossInstance {
  return {
    base: enemy,
    isBoss: true,
    phases: enemy.phases ?? [],
    intro: enemy.intro,
    runtime: {},
  };
}
