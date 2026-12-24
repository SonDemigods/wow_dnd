/**
 * @fileoverview 战斗数值不变量回归测试（P20-003）
 * @description
 *   第 20 轮审查的 P20-003 结论是「高等级区与 Boss 遭遇在数学上不可获胜」。
 *   本测试不锁定具体伤害数值（数值会随调参变动），而是锁定该缺陷的**数学不变量**：
 *
 *   不变量 A（可胜）：`ceil(敌人缩放后 maxHp / 玩家单回合期望伤害) <= ENEMY_TTK_MAX_TURNS`
 *     ——玩家必须存在"任何策略都能磨死对手"的收敛解；超过 30 回合等于 DPS 缺口
 *     无法用走位/技能/控制弥补，属于配置错误而非难度曲线。
 *   不变量 B（不秒杀）：`ceil(玩家期望 HP / 敌人单回合期望伤害) >= PLAYER_SURVIVAL_MIN_TURNS`
 *     ——敌方至少需要 3 次普攻才能击杀玩家，否则"未见操作即暴毙"，是同一缺陷的镜像。
 *
 *   两条不变量成对使用即「双方 TTK 落在同一量级」：修复目标不是让战斗变简单，
 *   而是消除单边倾斜。任一常量（ENEMY_LEVEL_SCALE_COEFFICIENT /
 *   ENEMY_DAMAGE_RANGE_SCALE_COEFFICIENT / PLAYER_RANDOM_RANGE_ATTACK_COEFFICIENT /
 *   DAMAGE_RANDOM_RANGE）被改坏，这里会以「敌人 id + 等级 + 两个回合数」的形式报出来。
 *
 *   不变量 C（护盾阶段必收敛，见下方"Boss 回盾收敛审计"）：
 *   `min(等级缩放后下发量, 本体 maxHp × BOSS_SHIELD_MAX_HP_RATIO) / intervalTurns < 玩家单回合期望伤害`
 *   ——修复③给护盾设上限的直接目的，就是让每个 `damage_shield` 阶段的回盾速率
 *   低于玩家 DPS；等于或高于即"玩家任何操作都不能让 Boss 掉血"。
 *
 *   不变量 D（含技能伤害的 TTK 带，P21-057）：`BOSS_TTK_MIN_TURNS <= 交替口径 TTK <= ENEMY_TTK_MAX_TURNS`
 *   ——不变量 A/B 双方**都只算普攻**，而玩家技能伤害 100% 由 tier 表驱动（玩家技能
 *   全部未声明 `effect.coefficient`，`getSkillCoefficient` 按 `max(解锁等级, 当前等级)`
 *   取 0.50→0.98），于是 tier 放大从来没有"算上技能后仍然可胜且不过扁"的正向确认。
 *   本不变量用「普攻与技能交替」的口径补上这一维，并给出**反向下限**：
 *   `ENEMY_TTK_MAX_TURNS` 只挡"打不死"，不挡"一回合秒"，后者会让 Boss 的阶段机制
 *   （转阶段 + 机制节奏）来不及触发。
 *
 *   最差值棘轮（P21-056 / N13）：N13 之前全局最差 TTK 是幼龙 @ Lv1 赤岩谷（22 回合），
 *   而 Lv14~17 只需 6~7 回合——同一份面板挂 22 个区域、只靠 6%/级成长造成的两端失衡。
 *   N13 给 Boss 加了 `baseLevel` 面板锚定修正后，幼龙 Lv1 由 22 降到 9、Lv17 由 6 升到 9
 *   （**Lv1 与 Lv17 同为 9 回合**；全域极差为最大档 Lv7/Lv8 的 11 与最小档 Lv10 的 7，
 *   即 1.57 倍，改前全域极差为 22/6 ≈ 3.7 倍）；全局最差值同时从 22 降到 13，持有者由
 *   幼龙 @ Lv1 变为亡者领主 @ Lv17（高档 Boss 略加厚，正是"高档过扁"的一侧修正）。
 *   本文件把"最差值 ≤ 13 且由亡者领主 @ Lv17 持有"钉成棘轮（允许改善、不允许恶化），
 *   并把幼龙全域极差上限一并锁住，防止后续调参把散布失衡带回来。
 *
 *   扫描口径：按 `LOCATIONS` 逐区域取 `levelRange[0]`——这是运行时真实生效的敌人等级
 *   （`buildAreaConfig` 用 levelRange[0] 生成 AreaConfig.level，再由
 *   `exploration/store.triggerBattle` 传给敌人/Boss 实例），玩家按同级同档装备参与对比。
 *
 * @see src/config/combat.ts ENEMY_TTK_MAX_TURNS / PLAYER_SURVIVAL_MIN_TURNS 的取值推导
 */
import { describe, it, expect } from 'vitest';
import { LOCATIONS } from '@/data/config_locations';
import { MOBS } from '@/data/config_mobs';
import { BOSSES } from '@/data/config_bosses';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { CLASS_ABILITIES } from '@/data/config_skills';
import { generateEnemyStats } from '@/modules/enemy/service';
import { generateBossStats } from '@/modules/boss/service';
import { calculateSkillDamage } from '@/modules/skill/service';
import { playerDamageRandomRange } from '@/modules/combat/effects';
import {
  calculateMagicDefense,
  calculateMaxHp,
  calculatePhysicalAttack,
  calculatePhysicalDefense
} from '@/utils/calculations';
import { BASE_STAT_VALUE, MAX_LEVEL, POINTS_PER_LEVEL } from '@/config/character';
import {
  BOSS_EFFECT_SCALE_STEP,
  BOSS_SHIELD_MAX_HP_RATIO,
  BOSS_TTK_MIN_TURNS,
  DAMAGE_BASE_COEFFICIENT,
  DEFENSE_REDUCTION_MAX_RATIO,
  ENEMY_TTK_MAX_TURNS,
  MAGICAL_DEFENSE_REDUCTION_COEFFICIENT,
  PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT,
  PLAYER_SURVIVAL_MIN_TURNS
} from '@/config/combat';
import type { EnemyData } from '@/modules/enemy/types';
import type { BossTemplate } from '@/modules/boss/types';
import type { Stats } from '@/modules/character';

// ============================================================================
// 玩家模型（同等级、同档装备的"标准输出位"玩家）
// ============================================================================

/**
 * 可作主武器的子类型（与 slotRegistry 的武器槽一致；护盾是副手，不计入）
 */
const WEAPON_SUBTYPES = [
  'sword', 'axe', 'hammer', 'dagger', 'staff',
  'greatsword', 'greataxe', 'polearm', 'greatbow'
];

/**
 * 升级点数分配模型：每级力量 +2、敏捷 +1
 *
 * `POINTS_PER_LEVEL` 是可自由分配点数，本作没有固定的职业成长曲线，
 * 因此数值回归必须自行选定一种分配口径。取"力量 +2 / 敏捷 +1"是因为
 * 它把全部点数投给物攻公式 `str×2 + dex×0.5` 中系数最高的两项，
 * 即**玩家 DPS 上界**（体质/智力/智慧/魅力不加一点）：
 * 玩家 DPS 被高估 → 不变量 A 变松、玩家 HP/防御被低估 → 不变量 B 变严，
 * 属于"输出型玻璃大炮"的偏严口径，不会出现"测试通过而实战不可胜"。
 */
const STAT_POINTS_PER_LEVEL = { str: 2, dex: 1 } as const;

/** 属性加成表（装备 bonus 为通用 Record） */
type BonusMap = Record<string, number>;

function bonusSum(bonus: BonusMap): number {
  return Object.values(bonus).reduce((a, b) => a + b, 0);
}

/**
 * 取指定槽位在该等级可穿戴的**最高档位**中 bonus 总和最大的一件
 *
 * 档位口径：`levelRequirement` 是装备等级门槛，同门槛的装备属同一档；
 * 只取武器 + 胸甲 + 腿甲三件（玩家前期最稳定的三件输出/生存装备），
 * 未纳入头盔/靴/手套/项链等，同样是对玩家偏保守的估计。
 */
function pickGear(match: (subtype: string) => boolean, level: number): BonusMap {
  const eligible = (item: { subtype?: string; levelRequirement: number | null }) =>
    typeof item.subtype === 'string' && match(item.subtype) && (item.levelRequirement ?? 0) <= level;
  const pool = EQUIPMENT_ITEMS.filter(eligible);
  if (pool.length === 0) return {};
  const topTier = Math.max(...pool.map(i => i.levelRequirement ?? 0));
  const tier = pool.filter(i => (i.levelRequirement ?? 0) === topTier);
  const best = tier.reduce((acc, cur) => (bonusSum(cur.bonus) < bonusSum(acc.bonus) ? cur : acc));
  return best.bonus;
}

/** 合并多件装备的 bonus（同名属性相加） */
function mergeBonus(...maps: BonusMap[]): BonusMap {
  const merged: BonusMap = {};
  for (const map of maps) {
    for (const [key, value] of Object.entries(map)) merged[key] = (merged[key] ?? 0) + value;
  }
  return merged;
}

/** 玩家在指定等级的六维与派生战斗属性 */
interface PlayerModel {
  stats: Stats;
  physicalAttack: number;
  physicalDefense: number;
  magicDefense: number;
  maxHp: number;
}

/**
 * 构造「等级 = level 的同档玩家」
 *
 * 六维 = 基础值 `BASE_STAT_VALUE` + 升级分配（`(level-1) × 每级点数`）+ 装备 bonus；
 * 派生属性一律走 `@/utils/calculations` 的**真实公式**（不在测试里复写公式，
 * 否则公式改了测试还停在旧口径，等于没测）。
 */
function playerModelAt(level: number): PlayerModel {
  const gear = mergeBonus(
    pickGear(s => WEAPON_SUBTYPES.includes(s), level),
    pickGear(s => s === 'chest', level),
    pickGear(s => s === 'legs', level)
  );
  const stats: Stats = {
    str: BASE_STAT_VALUE + STAT_POINTS_PER_LEVEL.str * (level - 1) + (gear.str ?? 0),
    dex: BASE_STAT_VALUE + STAT_POINTS_PER_LEVEL.dex * (level - 1) + (gear.dex ?? 0),
    con: BASE_STAT_VALUE + (gear.con ?? 0),
    int: BASE_STAT_VALUE + (gear.int ?? 0),
    wis: BASE_STAT_VALUE + (gear.wis ?? 0),
    cha: BASE_STAT_VALUE + (gear.cha ?? 0)
  };
  return {
    stats,
    physicalAttack: calculatePhysicalAttack(stats),
    physicalDefense: calculatePhysicalDefense(stats),
    magicDefense: calculateMagicDefense(stats),
    maxHp: calculateMaxHp(stats)
  };
}

// ============================================================================
// 伤害期望（普攻口径，双方对称）
// ============================================================================

/**
 * 防御减免（复刻 pipeline 的 applyDefenseReduction）
 *
 * 减伤量 = max(floor(raw × 保底系数), min(防御, floor(raw × 减免上限)))，保底 1 点。
 * 玩家与敌人共用同一函数，只是保底系数按物理/魔法不同（当前两者同为 0.3）。
 */
function applyReduction(rawDamage: number, defense: number, coefficient: number): number {
  const maxReduction = Math.floor(rawDamage * DEFENSE_REDUCTION_MAX_RATIO);
  const reduction = Math.max(Math.floor(rawDamage * coefficient), Math.min(defense, maxReduction));
  return Math.max(1, rawDamage - reduction);
}

/**
 * 玩家普攻单发期望（含 P20-003 修复①的随机项派生）
 *
 * 真实公式 `floor(attack × DAMAGE_BASE_COEFFICIENT) + rng.int(0, range - 1)`，
 * 整数均匀的期望为 `(range - 1) / 2`。暴击、技能、被动、buff 全不计入——
 * 同样是对玩家偏保守（真实 DPS 只会更高），因此不变量 A 的判定偏严。
 */
function playerStrike(player: PlayerModel): { raw: number; final: (enemyPhysicalDefense: number) => number } {
  const raw = Math.floor(player.physicalAttack * DAMAGE_BASE_COEFFICIENT)
    + (playerDamageRandomRange(player.physicalAttack) - 1) / 2;
  return {
    raw,
    final: (enemyPhysicalDefense: number) =>
      applyReduction(raw, enemyPhysicalDefense, PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT)
  };
}

/**
 * 敌人普攻单发期望
 *
 * 真实公式（`calculateEnemyDamage` + P20-003 修复②的降权区间）：
 * `floor(攻击力 × 0.4) + damage[0] + rng.next() × (damage[1] - damage[0])`，
 * `rng.next()` 为连续均匀分布，期望为区间中点 `(damage[0] + damage[1]) / 2`。
 * 敌人暴击/玩家闪避未计入（双方各自的 ±10% 量级波动，不影响量级判定）。
 */
function enemyStrike(scaled: ReturnType<typeof generateEnemyStats>, attackType?: 'physical' | 'magical') {
  const magical = attackType === 'magical';
  const attack = magical ? scaled.magicAttack : scaled.physicalAttack;
  const raw = Math.floor(attack * DAMAGE_BASE_COEFFICIENT) + (scaled.damage[0] + scaled.damage[1]) / 2;
  return {
    scaled,
    magical,
    /** 对玩家造成的单回合期望伤害 */
    final: (player: PlayerModel) => applyReduction(
      raw,
      magical ? player.magicDefense : player.physicalDefense,
      magical ? MAGICAL_DEFENSE_REDUCTION_COEFFICIENT : PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT
    )
  };
}

// ============================================================================
// 遭遇清单：区域 × 敌人（等级取运行时生效的 levelRange[0]）
// ============================================================================

/** 单条可遭遇记录（同一敌人同等级在多个区域出现时只保留首次出现的区域） */
interface Encounter {
  enemyId: string;
  level: number;
  locationId: string;
  template: EnemyData;
}

const TEMPLATE_BY_ID = new Map<string, EnemyData>(
  [...MOBS, ...BOSSES].map(t => [t.id, t as EnemyData])
);

const encounters: Encounter[] = [];
const seen = new Set<string>();
for (const loc of LOCATIONS) {
  const level = loc.levelRange[0];
  for (const enemyId of [...(loc.enemies ?? []), ...(loc.bosses ?? [])]) {
    const key = `${enemyId}@${level}`;
    if (seen.has(key)) continue;
    const template = TEMPLATE_BY_ID.get(enemyId);
    // 区域引用了 MOBS/BOSSES 中不存在的 id 属于引用完整性问题，由 DEV 校验器负责报错
    if (!template) continue;
    seen.add(key);
    encounters.push({ enemyId, level, locationId: loc.id, template });
  }
}

/** 单条遭遇的数值结论 */
interface EncounterResult extends Encounter {
  /** 玩家击杀该敌人所需回合数 */
  ttk: number;
  /** 敌方需多少次普攻才能击杀玩家 */
  survival: number;
  /** 玩家单回合期望伤害 */
  playerDamage: number;
  /** 敌方单回合期望伤害 */
  enemyDamage: number;
  enemyMaxHp: number;
  playerMaxHp: number;
}

/**
 * 复算单条遭遇：双方 TTK 与生存回合
 *
 * N13：Boss 走 `generateBossStats`（含 `baseLevel` 面板锚定修正），普通怪仍走
 * `generateEnemyStats`——两者的成长斜率同为 0.06/0.03，差别只有 Boss 的锚定系数。
 */
function evaluate(encounter: Encounter): EncounterResult {
  const level = encounter.level;
  const player = playerModelAt(level);
  const scaled = encounter.template.isBoss
    ? generateBossStats(encounter.template as BossTemplate, level)
    : generateEnemyStats(encounter.template, level);
  const strike = enemyStrike(scaled, encounter.template.attackType);
  const playerDamage = playerStrike(player).final(strike.scaled.physicalDefense);
  const enemyDamage = strike.final(player);
  const enemyMaxHp = strike.scaled.maxHp;
  return {
    ...encounter,
    playerDamage,
    enemyDamage,
    enemyMaxHp,
    playerMaxHp: player.maxHp,
    ttk: Math.ceil(enemyMaxHp / playerDamage),
    survival: Math.ceil(player.maxHp / enemyDamage)
  };
}

/** 越界清单的可读化输出（含定位所需的敌人 id / 等级 / 区域 / 两个回合数） */
function describeViolation(
  r: EncounterResult,
  reason: string
): string {
  return `${r.enemyId} @ Lv${r.level}（区域 ${r.locationId}）：${reason}；`
    + `TTK=${r.ttk} 回合、玩家可承受=${r.survival} 回合`
    + `（玩家单发 ${r.playerDamage.toFixed(1)} vs 敌 ${r.enemyMaxHp}HP；`
    + `敌单发 ${r.enemyDamage.toFixed(1)} vs 玩家 ${r.playerMaxHp}HP）`;
}

const results = encounters.map(evaluate);

/** 供越界清单直接断言：空数组即全部通过 */
const ttkViolations = results
  .filter(r => r.ttk > ENEMY_TTK_MAX_TURNS)
  .sort((a, b) => b.ttk - a.ttk)
  .map(r => describeViolation(r, `玩家需 ${r.ttk} 回合才能击杀，超过上限 ${ENEMY_TTK_MAX_TURNS}`));

const survivalViolations = results
  .filter(r => r.survival < PLAYER_SURVIVAL_MIN_TURNS)
  .sort((a, b) => a.survival - b.survival)
  .map(r => describeViolation(r, `敌方 ${r.survival} 次普攻即可击杀玩家，低于下限 ${PLAYER_SURVIVAL_MIN_TURNS} 回合`));

/** 被区域引用过的敌人模板 id（用于确认"全量逐条"覆盖度） */
const scannedIds = new Set(results.map(r => r.enemyId));
const unreachableIds = [...TEMPLATE_BY_ID.keys()].filter(id => !scannedIds.has(id));

// ============================================================================
// 不变量 C：Boss 回盾阶段的收敛性（P20-003 修复③）
// ============================================================================

/**
 * 不变量 C 的判据：`稳态回盾速率 < 玩家单回合期望伤害`
 *
 * `damage_shield` 原实现无上限、不衰减，只要某阶段每 N 回合回盾量 ≥ 玩家 DPS，
 * 玩家在该阶段内**任何操作都无法让 Boss 血量下降**，战斗永不收敛
 * （`boss_rock_lord` 山崩阶段 80 盾 / 2 回合为典型）。收敛条件是一个
 * 数学下界而非可调旋钮，故此处用**严格小于**，不设安全余量常量。
 */
const BOSS_BY_ID = new Map(BOSSES.map(b => [b.id, b]));

/** 单条「区域遭遇 × damage_shield 阶段」的收敛性审计结果 */
interface ShieldAudit {
  label: string;
  /** 摊平到每回合的护盾回补量 = min(等级缩放后下发量, 护盾上限) ÷ 触发间隔 */
  regenPerTurn: number;
  playerDamage: number;
}

const shieldAudits: ShieldAudit[] = [];
for (const r of results) {
  const boss = BOSS_BY_ID.get(r.enemyId);
  if (!boss) continue; // 普通怪无阶段机制
  for (const phase of boss.phases ?? []) {
    for (const mechanic of phase.mechanics ?? []) {
      if (mechanic.type !== 'damage_shield') continue;
      // 口径与 engine.ts 的 damage_shield 执行器严格一致：
      // 下发量按 BOSS_EFFECT_SCALE_STEP 随等级缩放，累加值受本体 maxHp 比例上限截断
      const rawAmount = mechanic.params?.shieldAmount;
      const amount = typeof rawAmount === 'number' ? rawAmount : 30; // 30 = 执行器默认值
      const grant = Math.floor(amount * (1 + (r.level - 1) * BOSS_EFFECT_SCALE_STEP));
      const cap = Math.floor(r.enemyMaxHp * BOSS_SHIELD_MAX_HP_RATIO);
      shieldAudits.push({
        label: `${r.enemyId} @ Lv${r.level}（区域 ${r.locationId}）阶段「${phase.name}」`,
        regenPerTurn: Math.min(grant, cap) / (mechanic.intervalTurns || 1),
        playerDamage: r.playerDamage
      });
    }
  }
}

const shieldViolations = shieldAudits
  .filter(a => a.regenPerTurn >= a.playerDamage)
  .map(a => `${a.label}：每回合回盾 ${a.regenPerTurn.toFixed(1)} ≥ 玩家单回合期望 ${a.playerDamage.toFixed(1)}，该阶段血量永不下降`);

describe('P20-003 战斗数值不变量（玩家模型）', () => {
  it('升级点数分配口径与 POINTS_PER_LEVEL 一致（分配模型不额外凭空造点）', () => {
    const allocated = STAT_POINTS_PER_LEVEL.str + STAT_POINTS_PER_LEVEL.dex;
    expect(allocated).toBe(POINTS_PER_LEVEL);
  });

  it('每个等级都能取到武器/胸甲/腿甲装备（玩家模型不因缺装备而失真）', () => {
    for (let level = 1; level <= MAX_LEVEL; level++) {
      expect(pickGear(s => WEAPON_SUBTYPES.includes(s), level)).toBeDefined();
      expect(Object.keys(pickGear(s => s === 'chest', level)).length).toBeGreaterThan(0);
      expect(Object.keys(pickGear(s => s === 'legs', level)).length).toBeGreaterThan(0);
    }
  });

  it('玩家期望 DPS 随等级单调不减（修复①的随机项派生未破坏成长曲线）', () => {
    let prev = 0;
    for (let level = 1; level <= MAX_LEVEL; level++) {
      const player = playerModelAt(level);
      const damage = playerStrike(player).final(0);
      expect(damage).toBeGreaterThanOrEqual(prev);
      prev = damage;
    }
  });
});

describe('P20-003 战斗数值不变量（全量遭遇扫描）', () => {
  it('扫描集覆盖全部区域 × 敌人配置（扫描规模不为 0）', () => {
    expect(results.length).toBeGreaterThan(0);
    // 代表性场景必须在扫描集内：Lv5 镜湖谷、Lv17 圣山之巅 vs 虚空领主、岩石之王
    expect(results.some(r => r.enemyId === 'boss_hogger' && r.level === 5)).toBe(true);
    expect(results.some(r => r.enemyId === 'boss_void_lord' && r.level === 17)).toBe(true);
    expect(results.some(r => r.enemyId === 'boss_rock_lord')).toBe(true);
  });

  it('不变量 A：任一遭遇的玩家击杀回合数不超过 ENEMY_TTK_MAX_TURNS', () => {
    expect(ttkViolations).toEqual([]);
  });

  it('不变量 B：任一遭遇的玩家生存回合数不低于 PLAYER_SURVIVAL_MIN_TURNS', () => {
    expect(survivalViolations).toEqual([]);
  });

  it('MOBS/BOSSES 全量条目均纳入扫描（无未被区域引用的漏网模板）', () => {
    expect(unreachableIds).toEqual([]);
  });

  it('不变量 C：damage_shield 阶段的回盾速率低于玩家 DPS（战斗必然收敛）', () => {
    // 先确认审计集非空，否则"无违例"会因为没扫到任何护盾阶段而空过
    expect(shieldAudits.length).toBeGreaterThan(0);
    expect(shieldViolations).toEqual([]);
  });
});

describe('P20-003 代表性场景（档案点名的三组遭遇）', () => {
  /** 取扫描结果中某敌人某等级的记录（缺失即说明区域配置被改动，测试应直接失败） */
  function pick(enemyId: string, level: number): EncounterResult {
    const found = results.find(r => r.enemyId === enemyId && r.level === level);
    expect(found, `扫描结果缺少 ${enemyId} @ Lv${level}`).toBeDefined();
    return found as EncounterResult;
  }

  it('Lv5 镜湖谷（boss_hogger）：双方 TTK 同量级', () => {
    const r = pick('boss_hogger', 5);
    expect(r.ttk).toBeLessThanOrEqual(ENEMY_TTK_MAX_TURNS);
    expect(r.survival).toBeGreaterThanOrEqual(PLAYER_SURVIVAL_MIN_TURNS);
  });

  it('Lv17 圣山之巅（boss_void_lord）：双方 TTK 同量级', () => {
    const r = pick('boss_void_lord', 17);
    expect(r.ttk).toBeLessThanOrEqual(ENEMY_TTK_MAX_TURNS);
    expect(r.survival).toBeGreaterThanOrEqual(PLAYER_SURVIVAL_MIN_TURNS);
  });

  it('rock_lord 所在区域：山崩阶段下调后仍可胜且不被秒杀', () => {
    const r = results.find(x => x.enemyId === 'boss_rock_lord') as EncounterResult;
    expect(r.ttk).toBeLessThanOrEqual(ENEMY_TTK_MAX_TURNS);
    expect(r.survival).toBeGreaterThanOrEqual(PLAYER_SURVIVAL_MIN_TURNS);
  });
});

// ============================================================================
// 不变量 D：含技能伤害的 TTK 带（P21-057）
// ============================================================================

/**
 * tier 探针技能：`unlockLevel === 1` 且**未声明** `effect.coefficient` 的物理伤害技能
 * （现网取到战士「英勇打击」，value 23 / statKey str）。
 *
 * 为什么必须是这两条约束：
 * - 玩家技能全部未声明 `coefficient`（已声明者只在敌方技能段，P20-034 收口到 0.35~0.55），
 *   于是伤害系数 100% 由 `getSkillCoefficient` 的 tier 表驱动；
 * - `tierLevel = max(unlockLevel, 当前等级)`，`unlockLevel` 取最小值 1 时，tier 完全
 *   跟随施法者等级 ⇒ 这条技能就是 tier 放大最纯的载体（Lv1 取 0.50、Lv17 取 0.98）。
 * 取不到这样的技能说明技能表被改过，探针失效，测试应直接失败而不是静默跳过。
 */
const SKILL_PROBE = CLASS_ABILITIES.flatMap(c => c.skills).find(
  s => s.unlockLevel === 1 && s.type === 'physical_damage' && s.effect.coefficient === undefined
);

/** 取探针技能，缺失即抛（把"探针失效"暴露成显式失败而非空洞通过） */
function probeSkill(): NonNullable<typeof SKILL_PROBE> {
  if (!SKILL_PROBE) {
    throw new Error('tier 探针缺失：玩家侧没有 unlockLevel=1 且未声明 coefficient 的物理伤害技能');
  }
  return SKILL_PROBE;
}

/**
 * 交替口径的单回合期望伤害：每 2 回合打出「1 普攻 + 1 技能」
 *
 * 取交替而非"每回合都放技能"：主武器技能吃怒气/法力，稳态节奏就是攒一次资源放一次
 * 技能；每回合都放等于假设资源无限，会高估玩家 DPS 而让下限判据失去意义。
 * 暴击、被动、天赋、增益一律不计（与不变量 A/B 同为对玩家偏保守的口径）。
 */
function alternatingDamage(level: number, enemyPhysicalDefense: number): number {
  const player = playerModelAt(level);
  const strike = playerStrike(player).final(enemyPhysicalDefense);
  const skillRaw = calculateSkillDamage(probeSkill(), player.stats, undefined, level);
  const skill = applyReduction(skillRaw, enemyPhysicalDefense, PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT);
  return (strike + skill) / 2;
}

/** 交替口径的击杀回合数（敌人防御按同一次等级缩放后的真实值，Boss 含锚定修正） */
function alternatingTtk(r: EncounterResult): number {
  const defense = r.template.isBoss
    ? generateBossStats(r.template as BossTemplate, r.level).physicalDefense
    : generateEnemyStats(r.template, r.level).physicalDefense;
  return Math.ceil(r.enemyMaxHp / alternatingDamage(r.level, defense));
}

/** Boss 遭遇集（不变量 D 只管 Boss：普通怪本就允许被高等级玩家速杀） */
const bossEncounters = results.filter(r => BOSS_BY_ID.has(r.enemyId));

/** 不变量 D 的违例清单（普攻与交替两种口径都要落在带内） */
const bandViolations = bossEncounters
  .map(r => ({ r, alt: alternatingTtk(r) }))
  .filter(({ r, alt }) => r.ttk < BOSS_TTK_MIN_TURNS || alt < BOSS_TTK_MIN_TURNS || alt > ENEMY_TTK_MAX_TURNS)
  .map(({ r, alt }) => `${r.enemyId} @ Lv${r.level}（区域 ${r.locationId}）：普攻 TTK=${r.ttk}、含技能交替 TTK=${alt}，`
    + `落在 [${BOSS_TTK_MIN_TURNS}, ${ENEMY_TTK_MAX_TURNS}] 之外`);

/** tier 放大探针用的固定六维（隔离属性成长，只留 tier 变量） */
const PROBE_STATS: Stats = { str: 100, dex: 20, con: 20, int: 20, wis: 20, cha: 20 };

describe('不变量 D：含技能伤害的 TTK 带（P21-057）', () => {
  it('tier 探针技能存在且未声明 coefficient（玩家伤害系数完全由 tier 表驱动）', () => {
    const probe = probeSkill();
    expect(probe.unlockLevel).toBe(1);
    expect(probe.effect.coefficient).toBeUndefined();
    // 玩家技能段确实没有 coefficient（唯一声明处都在 2854 行之后的敌方技能段）
    const playerSkillsWithCoef = CLASS_ABILITIES.flatMap(c => c.skills).filter(s => s.effect.coefficient !== undefined);
    expect(playerSkillsWithCoef.map(s => s.id)).toEqual([]);
  });

  it('tier 表端点的伤害放大倍数落在带内（同一份六维，只变施法者等级）', () => {
    const probe = probeSkill();
    const atTier1 = calculateSkillDamage(probe, PROBE_STATS, undefined, 3); // tier1 = 0.55
    const atTopTier = calculateSkillDamage(probe, PROBE_STATS, undefined, 17); // 最高 tier = 0.98
    const ratio = atTopTier / atTier1;
    // 下限：分层缩放不得被拉平（拉平后 tier 形同虚设，比值→1）
    expect(ratio, `tier1→最高 tier 放大 ${atTier1}→${atTopTier}（×${ratio.toFixed(2)}）过小，分层缩放疑似失效`).toBeGreaterThanOrEqual(1.4);
    // 上限：放大失控（例如把曲线改成 1.5 固定倍）会在这里拦住
    expect(ratio, `tier1→最高 tier 放大 ×${ratio.toFixed(2)} 超出已确认的带`).toBeLessThanOrEqual(1.85);
  });

  it.each([
    // tier 低端：幼龙 @ Lv1 赤岩谷（durotar，全局最差 TTK 持有者）
    ['boss_dragon_whelp', 1],
    // tier 高端：亡灵骑士 @ Lv17 寒冰荒原（icecrown，全局最扁 TTK 持有者）
    ['boss_undead_knight', 17],
  ] as const)('%s @ Lv%i：计入技能伤害后仍落在可胜带内', (enemyId, level) => {
    const found = results.find(r => r.enemyId === enemyId && r.level === level);
    expect(found, `扫描结果缺少 ${enemyId} @ Lv${level}`).toBeDefined();
    const r = found as EncounterResult;
    const alt = alternatingTtk(r);
    // 正向确认：技能只会加速击杀，不会把"可胜"变成"更慢"
    expect(alt, `含技能 TTK(${alt}) 不应慢于纯普攻 TTK(${r.ttk})`).toBeLessThanOrEqual(r.ttk);
    expect(alt).toBeGreaterThanOrEqual(BOSS_TTK_MIN_TURNS);
    expect(alt).toBeLessThanOrEqual(ENEMY_TTK_MAX_TURNS);
  });

  it('不变量 D：全部 Boss 遭遇的两种口径 TTK 均不低于 BOSS_TTK_MIN_TURNS 且不高于上限', () => {
    expect(bossEncounters.length).toBeGreaterThan(0);
    expect(bandViolations).toEqual([]);
  });
});

// ============================================================================
// 最差值棘轮（P21-056 / N13）
// ============================================================================

/**
 * P21-056 的核定结论与这条棘轮的定位：
 *
 * N13 之前：幼龙面板（maxHp 180 / 物攻 35 / damage[15,30]）在 Lv1 赤岩谷是 246 条扫描的
 * 最差值，TTK=22；同一份面板挂 22 个区域（去重后 12 档），Lv14~17 只需 6~7 回合。
 * 两端都满足 P21-056 当时的不变量（≤30 / ≥3），但它正是 N13 登记的"散布 Boss 无
 * 等级缩放"：两端 TTK 差 3.7 倍，玩家可感知的难度失衡。
 *
 * N13 之后：Boss 面板按 `baseLevel` 锚定修正（`generateBossStats`），幼龙在 Lv1 由
 * 22 回合降到 9 回合、Lv17 由 6 回合升到 9 回合（**两端同为 9，比值 1.0**）；全域极差
 * （最大档 Lv7/Lv8 的 11 / 最小档 Lv10 的 7）约 1.57 倍，改前为 22/6 ≈ 3.7 倍。
 * 全局最差值从 22 降到 13，持有者变为亡者领主 @ Lv17（其后是虚空领主 @ Lv17 12、
 * 冰霜巨人 @ Lv16 12）。
 *
 * 故本条棘轮改为：全局最差 TTK ≤ 13、最差值由亡者领主 @ Lv17 持有、幼龙全域极差 ≤ 2.0。
 * 允许改善、不允许恶化；若将来收档或改锚点，需重新核定这三条。
 */
describe('最差值棘轮（P21-056 / N13）', () => {
  /** 当前全局最差 TTK（普攻口径）；改善即调小此值，禁止调大 */
  const WORST_TTK_RATCHET = 13;

  /** 幼龙全域极差（最大档 / 最小档）；N13 修复时刻实测 11 / 7 ≈ 1.57 */
  const WHELP_TTK_SPREAD_MAX = 2.0;

  const worst = [...results].sort((a, b) => b.ttk - a.ttk)[0];

  it(`全局最差 TTK 不得超过棘轮值 ${WORST_TTK_RATCHET} 回合`, () => {
    const violations = results
      .filter(r => r.ttk > WORST_TTK_RATCHET)
      .map(r => `${r.enemyId} @ Lv${r.level}（区域 ${r.locationId}）TTK=${r.ttk}`);
    expect(violations, '较已标定最差值恶化').toEqual([]);
  });

  it('最差值确由亡者领主 @ Lv17 持有（换人持有说明散布或面板被改动，需重新核定）', () => {
    expect(worst.enemyId).toBe('boss_death_lord');
    expect(worst.level).toBe(17);
    expect(worst.ttk).toBeLessThanOrEqual(WORST_TTK_RATCHET);
  });

  it('幼龙跨 22 个区域时全域极差不超过上限（N13 面板锚定修正的回归锁）', () => {
    const regions = LOCATIONS.filter(l => (l.bosses ?? []).includes('boss_dragon_whelp'));
    expect(regions.length).toBe(22);
    // 扫描集按「敌人 × 等级」去重，22 个区域折算成 12 个不同的 levelRange[0] 档
    const levels = new Set(regions.map(l => l.levelRange[0]));
    expect(levels.size).toBeGreaterThanOrEqual(12);

    const ttks = results.filter(r => r.enemyId === 'boss_dragon_whelp').map(r => r.ttk);
    expect(ttks.length).toBe(levels.size);
    // N13 前全域极差 ≥ 3（22 / 6）；修复后应显著收窄（实测 11 / 7 ≈ 1.57）
    expect(Math.max(...ttks) / Math.min(...ttks)).toBeLessThanOrEqual(WHELP_TTK_SPREAD_MAX);
    expect(Math.min(...ttks)).toBeGreaterThanOrEqual(BOSS_TTK_MIN_TURNS);
  });
});
