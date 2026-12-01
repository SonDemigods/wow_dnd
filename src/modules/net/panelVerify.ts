/**
 * @fileoverview 对战面板复算（N6，设计稿 8.3：房主不吃自报面板）
 * @description 客侧上报**原始构建数据**（`NetCharacterBuild`）+ 声明面板；房主用同版本
 *              数据表把面板重算一遍，封死「直接改面板数字」这条最廉价的作弊路径。
 *
 *              三条口径：
 *              1. **六维链精确相等**：`computeEffectiveStats(基础层(种族+职业表), 药剂,
 *                 升级, 声明加成)` 与声明六维逐维全等——双端同一纯函数、纯整数，
 *                 没有允许舍入差的空间。
 *              2. **面板 ±1%**：声明面板与 `computeAttributes(复算六维, 职业主属性)`
 *                 比对。锁的是 `computeAttributes` 的输出口径（词条类 stat_modifier 不进
 *                 面板、天然不参与），容差只吸收版本间舍入，不吸收数字篡改。
 *              3. **加成层只挡区间，不逐层全等**：`bonusStats` 是持久聚合值，装备/天赋/
 *                 坐骑之外还混着套装加成与历史物品（属性直加）的合法残留——从裸装备
 *                 精确重算回同一值在数学上不成立，因此按「下界 = 装备+天赋+坐骑合计
 *                 （当前穿着必须体现在自己的聚合值里）、上界 = 下界 + 历史容差」校验。
 *
 *              通过后房主**用自己的复算值**建化身（8.3 第 3 条），声明值到此作废。
 *              残余风险（v1 接受，见设计稿 8.3）：构建数据本身可填「表内合法 id 的
 *               异常组合」——友谊赛定位下不再往上堆校验器。
 *
 *              纯函数：数据表全部由调用方查好后传入（本文件不碰 Pinia/Dexie），
 *              可 100% 单测。`computeMountBonus` 读的是静态坐骑表常量，视为表数据的一部分。
 * @module net
 */
import {
  computeAttributes,
  computeEffectiveStats,
  computeInitialStats,
  computeMountBonus
} from '../character';
import type { Stats } from '../character';
import { computeEquipBonus, deriveSlots } from '../equipment';
import type { EquipmentItem, EquipmentSlot } from '../equipment';
import { PET_SUMMON_CONFIG, getPetOwnerByClassId, getPetOwnerOf } from '../combat/pets';
import type { PetGrowth, PetOwner, PetType } from '../combat/pets';
import type { NetAttributes, NetCharacterBuild, NetCharacterSnapshot, NetStats } from './types';

/**
 * 加成层历史容差（每维）
 *
 * 吸收套装加成与历史物品（属性直加）在 `bonusStats` 里的合法残留——这两类都不为它
 * 单独建复算链（套装评估器与 store 状态绞缠，为一个上限校验拆它不划算）。
 * 出现真实误伤时调这里，不改校验逻辑。
 */
export const NET_PANEL_HISTORY_TOLERANCE = 30;

/** 面板比对容差比例（±1%，只吸收版本间舍入） */
export const NET_PANEL_TOLERANCE_RATIO = 0.01;

/** 房主查表后传入的数据（缺失项由调用方保证：种族/职业不在表里根本进不到本函数也没意义） */
export interface NetPanelTables {
  raceBonus: Partial<Stats>;
  classBonus: Partial<Stats>;
  primaryStat: keyof Stats;
  /** 按 build.talentAllocations 复算出的天赋属性加成（`getTalentStatBonuses` 的产物） */
  talentStatBonuses: Partial<Stats>;
  /** 装备模板全表（id → 模板）；build 里出现的 id 不在表内即拒 */
  equipmentTemplates: EquipmentItem[];
}

/** 校验通过的宠物数据（房主召唤时据此自建实例，客侧数值声明无入口） */
export interface NetVerifiedPet {
  owner: PetOwner;
  /** 归属与存在性均已校验的解锁集（驯服/天赋解锁与装备同信任级：按构建输入采信） */
  unlockedPets: string[];
  /** petId → 养成（已区间校验；解锁集外的养成声明按声明方噪声忽略） */
  growthByPetId: Record<string, PetGrowth>;
}

/** 复算结果：通过时携带**房主复算值**（建化身只用它，声明值作废） */
export type NetPanelVerifyResult =
  | { ok: true; stats: Stats; attributes: NetAttributes; pet?: NetVerifiedPet }
  | { ok: false; reason: string };

const STAT_KEYS: (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** 面板参与比对的八个键（与 `NetAttributes` 字段一一对应） */
const ATTRIBUTE_KEYS: (keyof NetAttributes)[] = [
  'maxHp',
  'maxMana',
  'physicalAttack',
  'physicalDefense',
  'magicAttack',
  'magicDefense',
  'critChance',
  'dodgeChance'
];

/** 逐项比对（六维用精确相等）；不一致时返回中文差异描述 */
function diffStats(declared: Partial<NetStats>, computed: Stats): string | null {
  for (const key of STAT_KEYS) {
    const mine = declared[key] ?? 0;
    if (mine !== computed[key]) return `${key}：声明 ${mine}，复算 ${computed[key]}`;
  }
  return null;
}

/** 逐项比对（面板用 ±1% 容差，至少 ±1） */
function diffAttributes(declared: NetAttributes, computed: NetAttributes): string | null {
  for (const key of ATTRIBUTE_KEYS) {
    const mine = declared[key] ?? 0;
    const truth = computed[key] ?? 0;
    const tolerance = Math.max(1, Math.abs(truth) * NET_PANEL_TOLERANCE_RATIO);
    if (Math.abs(mine - truth) > tolerance) return `${key}：声明 ${mine}，复算 ${truth}`;
  }
  return null;
}

/**
 * 宠物道校验（N6 余项：客侧宠物并入；N6 收尾导出供协作召唤复用）
 *
 * 三条判定：非召唤职业不得携带宠物构建；解锁集必须全部归属该职业定义表
 * （表外/跨职业即拒）；养成两值必须落在单机同款的合法区间
 * （`bonusLevelCap` / 亲密度上下限）。解锁集本身与装备槽位同一信任级——
 * 是「构建输入」而非「结果数值」，驯服所得无法从表复算，按声明采信。
 */
export function verifyPetBuild(
  build: NetCharacterBuild
): { ok: true; pet: NetVerifiedPet | null } | { ok: false; reason: string } {
  const owner = getPetOwnerByClassId(build.classId);
  if (!build.pet) return { ok: true, pet: null };
  if (!owner) return { ok: false, reason: `非召唤职业携带了宠物构建数据（${build.classId}）` };

  const unlockedPets: string[] = [];
  for (const petId of build.pet.unlockedPets) {
    if (getPetOwnerOf(petId as PetType) !== owner) {
      return { ok: false, reason: `对手宠物不属于其职业定义表或跨职业（${petId}）` };
    }
    if (!unlockedPets.includes(petId)) unlockedPets.push(petId);
  }

  const growthByPetId: Record<string, PetGrowth> = {};
  for (const entry of build.pet.growth) {
    // 解锁集外的养成声明（如已回锁宠物的历史养成）不参与战斗数值，按噪声忽略
    if (!unlockedPets.includes(entry.petId)) continue;
    if (
      !Number.isInteger(entry.bonusLevel) ||
      entry.bonusLevel < 0 ||
      entry.bonusLevel > PET_SUMMON_CONFIG.bonusLevelCap
    ) {
      return {
        ok: false,
        reason: `对手宠物养成等级超出合法区间（${entry.petId}：${entry.bonusLevel} > ${PET_SUMMON_CONFIG.bonusLevelCap}）`
      };
    }
    if (
      !Number.isFinite(entry.affinity) ||
      entry.affinity < PET_SUMMON_CONFIG.affinityMin ||
      entry.affinity > PET_SUMMON_CONFIG.affinityMax
    ) {
      return {
        ok: false,
        reason: `对手宠物亲密度超出合法区间（${entry.petId}：${entry.affinity}）`
      };
    }
    growthByPetId[entry.petId] = {
      exp: 0,
      bonusLevel: entry.bonusLevel,
      affinity: entry.affinity
    };
  }
  return { ok: true, pet: { owner, unlockedPets, growthByPetId } };
}

/**
 * 复算并校验对手的构建数据
 *
 * @param snapshot - 对手快照（取声明的六维与面板做比对）
 * @param build - 对手原始构建数据
 * @param tables - 房主本机查好的同版本数据表
 */
export function verifyDuelPanel(
  snapshot: NetCharacterSnapshot,
  build: NetCharacterBuild,
  tables: NetPanelTables
): NetPanelVerifyResult {
  // ① 六维链：基础层(种族+职业表) + 药剂 + 升级 + 声明加成层 → 必须与声明六维全等
  const base = computeInitialStats(tables.raceBonus, tables.classBonus);
  const stats = computeEffectiveStats(base, build.potionStats, build.allocatedStats, build.bonusStats);
  const statsDiff = diffStats(snapshot.stats, stats);
  if (statsDiff) return { ok: false, reason: `对手六维与构建数据不符（${statsDiff}）` };

  // ② 面板：复算六维 → computeAttributes → 与声明面板比对（±1%）
  const full = computeAttributes(stats, tables.primaryStat);
  const attributes: NetAttributes = {
    maxHp: full.maxHp,
    maxMana: full.maxMana,
    physicalAttack: full.physicalAttack,
    physicalDefense: full.physicalDefense,
    magicAttack: full.magicAttack,
    magicDefense: full.magicDefense,
    critChance: full.critChance,
    dodgeChance: full.dodgeChance
  };
  const attrDiff = diffAttributes(snapshot.attributes, attributes);
  if (attrDiff) return { ok: false, reason: `对手面板与构建数据不符（${attrDiff}）` };

  // ③ 装备明细：模板必须在本机表内、且确实能占所报槽位（挡「表外挂装备」与槽位谎报）
  const templateById = new Map<string, EquipmentItem>();
  for (const item of tables.equipmentTemplates) templateById.set(item.id, item);
  const lower: Partial<Stats> = { ...tables.talentStatBonuses };
  for (const entry of build.equipmentSlots) {
    const template = templateById.get(entry.templateId);
    if (!template) {
      return { ok: false, reason: `对手装备存在本版本数据表中不存在的条目（${entry.templateId}）` };
    }
    if (!template.subtype || !deriveSlots(template.subtype).includes(entry.slot as EquipmentSlot)) {
      return { ok: false, reason: `对手装备槽位与装备类型不符（${entry.slot}：${entry.templateId}）` };
    }
    const bonus = computeEquipBonus(template);
    for (const key of STAT_KEYS) {
      const value = bonus[key] ?? 0;
      if (value !== 0) lower[key] = (lower[key] ?? 0) + value;
    }
  }
  const mountBonus = computeMountBonus(build.mountChoices);
  for (const key of STAT_KEYS) {
    const value = mountBonus[key] ?? 0;
    if (value !== 0) lower[key] = (lower[key] ?? 0) + value;
  }

  // ④ 加成层区间：下界 = 装备+天赋+坐骑合计（当前穿着必须体现在自己的聚合值里），
  //    上界 = 下界 + 历史容差（套装/历史物品残留走这里，见文件头第 3 条口径）
  for (const key of STAT_KEYS) {
    const declared = build.bonusStats[key] ?? 0;
    const min = lower[key] ?? 0;
    if (declared < min) {
      return {
        ok: false,
        reason: `对手加成层低于其装备/天赋/坐骑应有合计（${key}：声明 ${declared}，下限 ${min}）`
      };
    }
    const max = min + NET_PANEL_HISTORY_TOLERANCE;
    if (declared > max) {
      return {
        ok: false,
        reason: `对手加成层超出其装备/天赋/坐骑合计的允许容差（${key}：声明 ${declared}，上限 ${max}）`
      };
    }
  }

  // ⑤ 宠物道（N6 余项）：归属、定义表存在性与养成区间；通过后返回归一化数据
  //    供房主召唤时自建实例——宠物数值永远由 `createPetInstance` 在房主侧产出
  const petCheck = verifyPetBuild(build);
  if (!petCheck.ok) return { ok: false, reason: petCheck.reason };

  return { ok: true, stats, attributes, ...(petCheck.pet ? { pet: petCheck.pet } : {}) };
}
