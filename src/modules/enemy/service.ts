/**
 * 敌人模块纯逻辑函数
 *
 * 提供敌人属性推导、伤害计算、实例创建等纯函数，不含状态和副作用
 */
import type { EnemyInstance, EnemyDrop, EnemyData } from './types';
import type { Stats } from '@/modules/character';
import { generateId } from '@/utils/db-helpers';
import { defaultRng, type Rng } from '@/utils/rng';
import {
  DAMAGE_BASE_COEFFICIENT,
  ENEMY_LEVEL_SCALE_COEFFICIENT,
  ENEMY_DAMAGE_RANGE_SCALE_COEFFICIENT,
  ENEMY_STAT_STR_COEFFICIENT,
  ENEMY_STAT_DEX_COEFFICIENT,
  ENEMY_STAT_CON_COEFFICIENT,
  ENEMY_STAT_INT_COEFFICIENT,
  ENEMY_STAT_WIS_COEFFICIENT,
  ENEMY_STAT_CHA_FIXED,
  BOSS_SUMMON_REWARD_RATIO
} from '@/config/combat';

/**
 * 根据模板和等级推导敌人属性统计（含等级缩放）
 * @param template - 敌人模板数据
 * @param level - 敌人等级
 * @param panelScale - 面板锚定修正系数，默认 1（普通怪恒为 1）。
 *   Boss 由 `resolveBossPanelScale` 传入：面板按 `baseLevel` 标定，出现在更高/更低
 *   等级的区域时按同一条等级曲线等比修正（见 `@/config/combat` 的 BOSS_PANEL_SCALE_*）。
 *   HP/攻防/六维乘 `levelScale × panelScale`；**普攻区间例外**，乘
 *   `(1 + (L-1) × 0.03) × panelScale`（与普通怪的降权口径一致）。
 *   非有限值或 ≤ 0 一律按 1 处理，防止 NaN 污染属性表。
 *   **经验/金币不参与本修正**：它们仍只按 levelScale 增长，避免难度校准顺带改动经济。
 * @returns 推导的属性统计与缩放后的生命值、奖励、战斗属性
 */
export function generateEnemyStats(
  template: EnemyData,
  level: number,
  panelScale = 1
): {
  stats: Stats;
  hp: number;
  maxHp: number;
  expReward: number;
  goldReward: number;
  physicalAttack: number;
  physicalDefense: number;
  magicAttack: number;
  magicDefense: number;
  damage: [number, number];
} {
  // 等级缩放系数：每级 +6%，level=1 时为 1.0，level=20 时为 2.14
  const levelScale = 1 + (level - 1) * ENEMY_LEVEL_SCALE_COEFFICIENT;
  // N13：Boss 面板锚定修正（普通怪 panelScale=1，完全等价于原口径）。
  // 只作用于战斗属性，不作用于 exp/gold（见函数注释）。
  // BUG-010 兜底：非有限/非正系数一律按 1 处理，避免 NaN 污染整份属性表
  const safePanelScale = Number.isFinite(panelScale) && panelScale > 0 ? panelScale : 1;
  const effectiveScale = levelScale * safePanelScale;

  // 战斗属性随等级缩放
  const scaledPhysicalAttack = Math.floor((template.physicalAttack ?? 10) * effectiveScale);
  const scaledPhysicalDefense = Math.floor((template.physicalDefense ?? 5) * effectiveScale);
  const scaledMagicAttack = Math.floor((template.magicAttack ?? 5) * effectiveScale);
  const scaledMagicDefense = Math.floor((template.magicDefense ?? 5) * effectiveScale);
  // P20-003 修复②：damage 区间与其余战斗属性**故意不同权**。
  // 敌人普攻 = floor(攻击力 × DAMAGE_BASE_COEFFICIENT) + random(damage 区间)，
  // 区间与攻击力是相加关系；两者同按 levelScale(0.06/级) 全额缩放等于把同一份
  // 等级收益计费两次（Lv17 Boss 区间 [22,40] → [43,78]，单发期望多 30 点）。
  // 因此区间只按 ENEMY_DAMAGE_RANGE_SCALE_COEFFICIENT(0.03/级) 降权缩放，
  // 保留"高等级敌人更疼"的成长曲线但消除双份膨胀；HP / 攻防走等级曲线
  // （N13：Boss 另乘 panelScale），经验金币只用 levelScale。
  const damageScale = (1 + (level - 1) * ENEMY_DAMAGE_RANGE_SCALE_COEFFICIENT) * safePanelScale;
  const scaledDamage: [number, number] = [
    Math.floor(template.damage[0] * damageScale),
    Math.floor(template.damage[1] * damageScale)
  ];

  // 六维属性由缩放后的战斗属性推导（P14-603 修复：推导系数提取至 @/config/combat）：
  // - str（力量）：物理攻击 × ENEMY_STAT_STR_COEFFICIENT
  // - dex（敏捷）：闪避率 × 等级缩放 × ENEMY_STAT_DEX_COEFFICIENT
  // - con（体质）：最大生命 × 等级缩放 × ENEMY_STAT_CON_COEFFICIENT
  // - int（智力）：魔法攻击 × ENEMY_STAT_INT_COEFFICIENT
  // - wis（智慧）：魔法防御 × ENEMY_STAT_WIS_COEFFICIENT
  // - cha（魅力）：固定为 ENEMY_STAT_CHA_FIXED（敌人不使用魅力属性）
  // P7-018 修复：dex 改为用等级缩放后的 dodgeChance，与其他属性口径一致
  // N13：以上六维统一走 effectiveScale（等级曲线 × Boss 面板锚定修正）
  const stats: Stats = {
    str: Math.floor(scaledPhysicalAttack * ENEMY_STAT_STR_COEFFICIENT),
    dex: Math.floor((template.dodgeChance ?? 5) * effectiveScale * ENEMY_STAT_DEX_COEFFICIENT),
    con: Math.floor(template.maxHp * effectiveScale * ENEMY_STAT_CON_COEFFICIENT),
    int: Math.floor(scaledMagicAttack * ENEMY_STAT_INT_COEFFICIENT),
    wis: Math.floor(scaledMagicDefense * ENEMY_STAT_WIS_COEFFICIENT),
    cha: ENEMY_STAT_CHA_FIXED
  };

  const scaledHp = Math.floor(template.maxHp * effectiveScale);
  // 奖励口径不变（N13）：只按 levelScale，不吃 Boss 面板锚定修正
  const expReward = Math.floor(template.xp * levelScale);
  const goldReward = Math.floor(template.gold * levelScale);

  return {
    stats,
    hp: scaledHp,
    maxHp: scaledHp,
    expReward,
    goldReward,
    physicalAttack: scaledPhysicalAttack,
    physicalDefense: scaledPhysicalDefense,
    magicAttack: scaledMagicAttack,
    magicDefense: scaledMagicDefense,
    damage: scaledDamage
  };
}

/**
 * 计算敌人对玩家造成的伤害
 *
 * 伤害公式：
 *   rawDamage = (攻击力 + 伤害范围随机值) × 0.5
 *   最终伤害 = floor(rawDamage)
 *
 * 即攻击力与伤害范围各占 50% 权重。
 *
 * P3-169 修复：移除函数内部的防御减免计算，防御统一由 processDamagePipeline
 * 的 applyDefenseReduction 处理，避免双重减防。
 *
 * P3-95 修复：根据 `enemy.attackType` 选择使用物理攻击力或魔法攻击力。
 * - `attackType === 'magical'`：使用 `magicAttack`（法系敌人普攻走魔法）
 * - 其他情况（含未配置）：使用 `physicalAttack`（默认物理）
 *
 * @param enemy - 敌人实例
 * @param rng - 随机数生成器，默认 `defaultRng`（基于 Math.random）。
 *   传入 `createSeededRng(seed)` 或 `createRngFromFn(() => 0)` 可注入确定性随机源，
 *   便于测试断言与战斗回放（避免 mock 全局 Math.random 的副作用）。
 *   生产环境调用无需传参，使用默认值即可。
 * @returns 计算后的伤害值（向下取整，最小为 1）
 */
export function calculateEnemyDamage(
  enemy: EnemyInstance,
  rng: Rng = defaultRng
): number {
  const isMagical = enemy.attackType === 'magical';
  const baseDamage = isMagical
    ? (enemy.magicAttack ?? 5)
    : (enemy.physicalAttack ?? 10);
  const damageRange = enemy.damage;
  const randomFactor = damageRange[0] + rng.next() * (damageRange[1] - damageRange[0]);
  // B-001 修复：原公式 (baseDamage + randomFactor) × 0.5 导致敌人普攻伤害过低，
  // 被玩家防御完全压制。改用与玩家普攻对齐的公式：attackStat × 0.4 + damage 随机值。
  const rawDamage = Math.floor(baseDamage * DAMAGE_BASE_COEFFICIENT) + randomFactor;
  // P3-169：移除防御减免，防御由 processDamagePipeline 统一处理
  // P5-021 修复：与注释一致，最小为 1
  return Math.max(1, Math.floor(rawDamage));
}

/**
 * 创建完整的敌人实例（纯函数，不涉及 DB 和状态存储）
 * @param template - 敌人模板数据
 * @param level - 敌人等级
 * @param rng - 随机数生成器，默认 `defaultRng`。传入确定性 RNG 可生成可复现的 ID
 * @returns 完整的敌人实例
 */
export function createEnemyInstance(template: EnemyData, level: number, rng: Rng = defaultRng): EnemyInstance {
  const id = generateId('enemy', rng);
  const derived = generateEnemyStats(template, level);

  const enemy: EnemyInstance = {
    ...template,
    id,
    dataId: template.id,
    level,
    hp: derived.hp,
    maxHp: derived.maxHp,
    stats: derived.stats,
    expReward: derived.expReward,
    goldReward: derived.goldReward,
    // 覆盖模板原始值，使用等级缩放后的战斗属性
    physicalAttack: derived.physicalAttack,
    physicalDefense: derived.physicalDefense,
    magicAttack: derived.magicAttack,
    magicDefense: derived.magicDefense,
    damage: derived.damage,
    // P15-712 判定：drops 对普通怪物是"透传但不参与结算"的死字段 ——
    // useLootHandler.handleLoot 只在 `e.isBoss` 分支消费 drops，
    // 非 Boss 一律走区域 lootPool roll，即使模板配了 drops 也永不掉落。
    // 此处保留透传是为了给后台预留扩展位（未来可支持"额外固定掉落"），
    // 删除它反而会破坏 config_mobs 中已有数据的读取一致性。
    drops: template.drops,
    // P20-014：由模板直接创建的敌人即"探索内容本体"，来源固定为 native；
    // Boss 机制召唤/分裂走 useBossMechanics.spawnMinions，另标 summon / split
    origin: 'native',
  };

  return enemy;
}

/**
 * 是否为 Boss 机制产出的敌人（P20-014：奖励与任务口径的统一判定入口）
 *
 * 覆盖 `summon_minions` / `summon_elite` 召唤物与 `split` 分裂体。判定用 allow-list
 * （只认 `'summon' | 'split'`）而非"非 native 即召唤物"，这样历史数据/测试夹具里
 * 未标 `origin` 的实例一律按原生怪处理，不会因缺字段而静默扣发奖励。
 *
 * 三处消费口径（缺一不可，改一处就要改齐）：
 * 1. exp/gold 按 `BOSS_SUMMON_REWARD_RATIO` 折算 —— 见 `calculateVictoryRewards`
 * 2. 不掉区域掉落 —— 见 `useLootHandler.handleLoot`
 * 3. 不上报击杀类任务进度与猎人驯服候选 —— 见 `combat/store.ts` 胜利分支
 *
 * @see BOSS_SUMMON_REWARD_RATIO
 */
export function isMechanicSummon(enemy: EnemyInstance): boolean {
  return enemy.origin === 'summon' || enemy.origin === 'split';
}

/**
 * 汇总一场战斗胜利的经验/金币奖励（P20-014）
 *
 * 原生怪全额、机制召唤物按 `BOSS_SUMMON_REWARD_RATIO` 折算（各自向下取整，
 * 避免"多只召唤物的小数累加"凭空多出 1 点奖励）。
 *
 * @param enemies - 本场战斗的敌人实例（胜利时全部已被击败）
 * @returns 折算后的经验与金币总量
 */
export function calculateVictoryRewards(enemies: readonly EnemyInstance[]): { exp: number; gold: number } {
  let exp = 0;
  let gold = 0;
  for (const e of enemies) {
    const ratio = isMechanicSummon(e) ? BOSS_SUMMON_REWARD_RATIO : 1;
    exp += Math.floor((e.expReward || 0) * ratio);
    gold += Math.floor((e.goldReward || 0) * ratio);
  }
  return { exp, gold };
}

/**
 * Boss 通用掉落表（由 boss/service.ts 引用，避免硬编码重复）
 */
export const BOSS_DROP_TABLE: EnemyDrop[] = [
  { itemId: 'large_health_potion', minAmount: 1, maxAmount: 2, dropRate: 0.6 },
  { itemId: 'large_mana_potion', minAmount: 1, maxAmount: 1, dropRate: 0.4 },
  { itemId: 'strength_potion', minAmount: 1, maxAmount: 1, dropRate: 0.15 },
  { itemId: 'agility_potion', minAmount: 1, maxAmount: 1, dropRate: 0.15 },
  { itemId: 'constitution_potion', minAmount: 1, maxAmount: 1, dropRate: 0.15 },
  { itemId: 'intelligence_potion', minAmount: 1, maxAmount: 1, dropRate: 0.15 },
  { itemId: 'wisdom_potion', minAmount: 1, maxAmount: 1, dropRate: 0.15 },
  { itemId: 'charisma_potion', minAmount: 1, maxAmount: 1, dropRate: 0.15 }
];
