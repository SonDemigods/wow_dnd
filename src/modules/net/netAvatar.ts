/**
 * 对战化身构造（N5 PvP，房主侧）
 *
 * 把客侧玩家上报的角色快照 `NetCharacterSnapshot` 落成房主引擎里的一个**敌方侧**
 * `EnemyInstance`（设计稿 8.2：客侧玩家「以敌方怪物同一条路径被房主攻击与结算」）。
 * 纯函数、不碰任何 store，因此可被单元测试完全钉住。
 *
 * 三条口径：
 * 1. **零奖励**：`expReward/goldReward = 0`、`drops = []`、`dataId = ''`，配合
 *    `startCombat(…, { lootPool: null, noRewards: true })` 构成四重数据口径。
 *    `dataId` 留空的理由是任务上报走 `nativeEnemies.filter(e => e.dataId)`，
 *    空值天然被排除；**绝不能填真实怪物模板 id**，否则击杀任务、怪物图鉴、
 *    区域掉落都会把「打了一场对战」误计成「杀了一只怪」。
 * 2. **数值不缩放**（中立场地）：六维与面板直接取传入快照的派生值，不做地图缩放。
 *    N6 起调用方（hostRuntime）喂进来的已是**房主复算值**（设计稿 8.3，`panelVerify`），
 *    本构造器对数据来源保持中立——它只认喂进来的面板，不认「谁报的」。
 * 3. **普攻定值伤害区间**：敌方普攻公式为
 *    `floor(攻击力 × DAMAGE_BASE_COEFFICIENT) + rng(damage)`，把 `damage` 上界取成
 *    `round(攻击力 × 0.6)` 的定值，期望输出即约等于对手面板攻击力，同时消除随机方差
 *    —— 对战里「同样面板打出不一样伤害」没有竞技意义，定值也让单测能断言确切数值。
 *
 * 不设置的字段：`aiStrategy`（远控判据在 combat 侧的远控单位集合，不是数据枚举，
 * 见 `combat/types.ts` 的 `CombatRemoteEnemyUnit` 注释）、`isBoss`（缺省 false，
 * 使 Boss 特性初始化与出场演出整体空转）。
 *
 * @module net
 */
import type { EnemyInstance } from '../enemy';
import type { NetCharacterSnapshot } from './types';

/** 化身展示图标（对战无专属美术资源，v1 用中立的「对决」图标） */
export const NET_AVATAR_ICON = 'game-icons:duel';

/** 化身普攻 `damage` 区间系数（与敌方基础系数合计约等于面板攻击力） */
export const NET_AVATAR_DAMAGE_COEFFICIENT = 0.6;

/** 化身默认危险度档位（对战对手不是「怪物」，此字段仅用于沿用现成血条样式） */
export const NET_AVATAR_DANGER_LEVEL = '普通' as const;

/**
 * 依面板高低推断普攻伤害类型
 *
 * 快照没有 `attackType` 这一位，而敌方伤害计算按它选物理/魔法攻击与对应防御，
 * 因此取「哪边攻击面板更高就走哪边」——与玩家实际输出高的那条线一致。
 * 两者相等时按物理（物理职业占多数，且这是无信息时的保守选择）。
 */
export function inferAvatarAttackType(
  attributes: NetCharacterSnapshot['attributes']
): 'physical' | 'magical' {
  return (attributes.magicAttack ?? 0) > (attributes.physicalAttack ?? 0) ? 'magical' : 'physical';
}

/**
 * 化身普攻伤害区间（定值，见文件头第 3 条口径）
 *
 * @param attack - 该化身用于普攻的攻击面板值（已由 `inferAvatarAttackType` 选定）
 */
export function avatarDamageRange(attack: number): [number, number] {
  const value = Math.max(0, Math.round((attack || 0) * NET_AVATAR_DAMAGE_COEFFICIENT));
  return [value, value];
}

/** 构造化身的入参 */
export interface NetAvatarOptions {
  /** 化身敌人实例 ID（由 `roomStore.avatarUnitId(peerId)` 单点生成） */
  enemyId: string;
  /** 对手昵称（展示名取 `对手·<昵称>`） */
  nick: string;
}

/**
 * 构造对战化身敌人实例
 *
 * @param snapshot - 客侧入房时上报的角色快照
 * @param options - 实例 ID 与昵称
 * @returns 可直接交给 `enemyStore.registerEnemyInstance` 与 `combatStore.startCombat` 的实例
 */
export function buildAvatarEnemy(
  snapshot: NetCharacterSnapshot,
  options: NetAvatarOptions
): EnemyInstance {
  const attrs = snapshot.attributes;
  const attackType = inferAvatarAttackType(attrs);
  const attackValue = attackType === 'magical' ? attrs.magicAttack : attrs.physicalAttack;
  const nick = (options.nick || '').trim();

  return {
    id: options.enemyId,
    // 空 dataId：任务 / 图鉴 / 区域掉落侧都按「有 dataId 才算杀了一只怪」判定，见文件头
    dataId: '',
    name: nick ? `对手·${nick}` : '对手',
    icon: NET_AVATAR_ICON,
    maxHp: Math.max(1, Math.round(attrs.maxHp ?? 0)),
    damage: avatarDamageRange(attackValue),
    xp: 0,
    gold: 0,
    dangerLevel: NET_AVATAR_DANGER_LEVEL,
    isBoss: false,
    level: Math.max(1, Math.round(snapshot.level ?? 1)),
    hp: Math.max(1, Math.round(attrs.maxHp ?? 0)),
    stats: { ...snapshot.stats },
    physicalAttack: attrs.physicalAttack ?? 0,
    physicalDefense: attrs.physicalDefense ?? 0,
    magicAttack: attrs.magicAttack ?? 0,
    magicDefense: attrs.magicDefense ?? 0,
    // 暴击 / 闪避保持 0-100 百分数口径：归一化已在 toCritProbability / rollDodge 内完成，
    // 这里再除一次 100 会把对手的暴击与闪避同时打成 0。
    critChance: attrs.critChance ?? 0,
    dodgeChance: attrs.dodgeChance ?? 0,
    attackType,
    skillPool: [...(snapshot.skillIds ?? [])],
    expReward: 0,
    goldReward: 0,
    drops: [],
    // 显式来源决策：`isMechanicSummon` 是 allow-list（summon/split 才免奖），
    // 因此不能靠 origin 表达零奖励，只能靠上面的 0 值 + 空 dataId 数据口径。
    origin: 'native'
  };
}

/**
 * 化身的法力初值（存在 combat 侧远控单位记录上，敌方实例本身没有 mana 字段）
 *
 * 与 HP 同口径取满值开局。
 */
export function avatarMaxMana(snapshot: NetCharacterSnapshot): number {
  return Math.max(0, Math.round(snapshot.attributes.maxMana ?? 0));
}

// ==================== 客侧宠物敌人实例（N6 余项） ====================

/** 宠物展示图标的兜底（定义表缺图标时用，与化身的「对决」图标同一 v1 思路） */
export const NET_REMOTE_PET_ICON = 'game-icons:pet';

/** 远宠展示名后缀（区分敌我宠物卡面：`<宠物名>·对手·<昵称>`） */
export function remotePetDisplayName(petName: string, nick: string): string {
  const trimmed = (nick || '').trim();
  return trimmed ? `${petName}·对手·${trimmed}` : `${petName}·对手的宠物`;
}

/**
 * 协作远宠展示名（N6 收尾：协作客侧宠物并入）
 *
 * 协作宠物是**友方**，不能带「对手」字样：`<宠物名>·<昵称>` 直接关联主人，
 * 昵称缺失时回落「队友的宠物」。
 */
export function remotePartyPetDisplayName(petName: string, nick: string): string {
  const trimmed = (nick || '').trim();
  return trimmed ? `${petName}·${trimmed}` : `${petName}·队友的宠物`;
}

/**
 * 构造客侧宠物的敌人实例入参
 *
 * 数值全部来自房主复算出的 `PetInstance`（`createPetInstance` 产出），
 * 本构造器只搬运、不再推导——与化身构造器「只认喂进来的面板」同一中立口径。
 */
export interface NetRemotePetEnemyInput {
  /** 宠物敌人实例 ID（房主运行时单点生成，与化身 ID 同构、逐 peer 稳定） */
  enemyId: string;
  /** 房主复算的宠物实例（HP / 伤害 / 防御 / 速度 / 六维的权威来源） */
  pet: {
    name: string;
    level: number;
    maxHp: number;
    damage: number;
    defense: number;
    speed: number;
    stats: Record<'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha', number>;
  };
  /** 宠物图标（定义表 `icon`，缺省兜底） */
  icon?: string;
  /** 主人昵称（展示名后缀） */
  nick: string;
  /** 宠物暴击率（0-100 百分数，`calculatePetCritChance` 口径，烘焙进实体供攻击原语取用） */
  critChance: number;
  /** 伤害类型（`getPetDamageType` 口径） */
  attackType: 'physical' | 'magical';
  /**
   * 是否友方宠（N6 收尾：协作模式客侧宠物）
   *
   * 缺省 false = 对战对手的宠（展示名带「对手」字样）。协作宠挂同一敌人 store
   * 但属于我方阵营，只差这一位展示名口径；阵营判定本身走 combat 侧
   * `CombatRemotePetUnit.side`，不在此字段承担。
   */
  friendly?: boolean;
}

/**
 * 构造客侧宠物的敌人实例
 *
 * 与化身同一「零奖励」数据口径（空 `dataId` + 0 奖励 + 空掉落），击杀宠物
 * 不计任务 / 图鉴 / 掉落。`skillPool` 留空：宠物行动不走远控技能意图
 * （房主引擎按宠物 AI 代走），留空让任何误发的技能意图在技能白名单门禁上
 * 直接显式失败。
 *
 * HP 权威自此转移到敌人实例（`PetInstance.hp` 不再参与结算），
 * 因此点选目标、AOE、快照投影、死亡清理全部免费复用敌人链路。
 */
export function buildRemotePetEnemy(input: NetRemotePetEnemyInput): EnemyInstance {
  const maxHp = Math.max(1, Math.round(input.pet.maxHp ?? 1));
  const damageValue = Math.max(0, Math.round(input.pet.damage ?? 0));
  const defense = Math.max(0, Math.round(input.pet.defense ?? 0));
  return {
    id: input.enemyId,
    dataId: '',
    name: input.friendly
      ? remotePartyPetDisplayName(input.pet.name, input.nick)
      : remotePetDisplayName(input.pet.name, input.nick),
    icon: input.icon || NET_REMOTE_PET_ICON,
    maxHp,
    // 定值伤害区间（与化身同口径）：宠物不走敌方 AI 普攻，此字段仅作
    // 被动反伤等旁路的保守兜底，留真实攻击力即可
    damage: [damageValue, damageValue],
    xp: 0,
    gold: 0,
    dangerLevel: NET_AVATAR_DANGER_LEVEL,
    isBoss: false,
    level: Math.max(1, Math.round(input.pet.level ?? 1)),
    hp: maxHp,
    stats: { ...input.pet.stats },
    physicalAttack: damageValue,
    physicalDefense: defense,
    magicAttack: damageValue,
    magicDefense: defense,
    // 0-100 百分数口径（同化身注释：归一化在 toCritProbability / rollDodge 内完成）
    critChance: Math.max(0, input.critChance ?? 0),
    // 与单机宠物一致：宠物不参与闪避判定
    dodgeChance: 0,
    attackType: input.attackType,
    skillPool: [],
    expReward: 0,
    goldReward: 0,
    drops: [],
    origin: 'native'
  };
}
