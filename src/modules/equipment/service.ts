/**
 * 装备模块纯逻辑函数
 *
 * ## 设计原则
 *
 * 本文件仅包含纯函数：不持有内部状态、不操作数据库、不发射事件、不调用 Store。
 * 所有业务逻辑通过参数传入、通过返回值输出，可独立进行单元测试。
 *
 * Store 层（store.ts）负责：
 * 1. 调用这些纯函数进行业务判断
 * 2. 管理响应式状态
 * 3. 持久化到 IndexedDB
 * 4. 协调跨 Store 通信
 *
 * ## 函数分类
 *
 * | 分类 | 导出函数 | 内部函数 | 说明 |
 * |------|---------|---------|------|
 * | 槽位定义 | `ALL_EQUIPMENT_SLOTS`, `createEmptySlotMap` | - | 所有模块公用的槽位基础设施 |
 * | 槽位校验 | `validateSlot` | `getSlotType` | 检查装备类型是否匹配槽位 |
 * | 属性加成 | `computeEquipBonus` | - | 计算装备的属性提升 |
 * | 槽位锁定 | `isSlotLockedByTwoHanded` | - | 双手武器占用副手的锁定查询 |
 * | 槽位查询 | `getEquipmentBySlot` | - | 按槽位查询已装备物品 |
 *
 * P20-032①：原「槽位占用 / 可装备性」两类（`isSlotOccupied` / `canEquipItem`）已删除，
 * 可装备性判断的唯一权威是 `equipment/store.ts` 的 `equipItem`。
 */
import type { EquipmentItem, EquipmentSlot, EquippedItem } from './types';
import type { Stats } from '@/modules/character';
import type { EnchantInstance } from '@/modules/enchant/types';
import { validateSubtypeSlot } from './slotRegistry';

// ==================== 槽位基础设施（P3.1：从 slotRegistry re-export） ====================

/**
 * 槽位基础设施 re-export
 *
 * P3.1 升级：槽位设施统一收口到 slotRegistry.ts，本文件 re-export 保持外部导入路径不变。
 * - ALL_EQUIPMENT_SLOTS：7 槽列表（weapon1/weapon2/helm/chest/gloves/legs/boots）
 * - SLOT_CONFIG：槽位展示配置（名称/图标/组别）
 * - createEmptySlotMap：空槽位映射工厂
 * - SLOT_GROUP / getSlotGroup：槽位组别查询（替代旧版 getSlotType）
 *
 * 外部模块仍可从 service.ts 导入这些符号，无需改导入路径。
 */
export {
  ALL_EQUIPMENT_SLOTS,
  SLOT_CONFIG,
  createEmptySlotMap,
  SLOT_GROUP,
  getSlotGroup
} from './slotRegistry';

// ==================== 装备槽位校验 ====================

/**
 * 校验装备是否适配指定槽位（P3.1：基于 subtype 校验）
 *
 * 替代旧版基于 `getSlotType` 前缀判断 + `slots.includes` 的双重校验。
 * 新版直接查 SUBTYPE_SLOTS 表，规则由数据派生：
 * - 单手武器可装主手或副手
 * - 副手武器只能副手
 * - 双手武器只能主手（占用副手见 SUBTYPE_OCCUPIES，P3.2 实现联动）
 * - 护甲一部位一槽（修复旧版"手套装头部"bug）
 *
 * @param itemTemplate - 装备模板（需含 subtype 字段）
 * @param slot - 目标槽位
 * @returns 槽位是否有效
 */
export function validateSlot(itemTemplate: EquipmentItem, slot: EquipmentSlot): boolean {
  return validateSubtypeSlot(itemTemplate.subtype, slot);
}

// ==================== 属性加成计算 ====================

/**
 * 六维核心属性白名单（P15-216）
 *
 * 装备 bonus 来自后台 `config_equipment_items` 的 json 字段，可被写入任意键。
 * 本常量是"哪些键允许进出 char_data.bonusStats"的单一来源，
 * 与 useEquipmentState.totalStats 的展示口径保持一致。
 */
export const EQUIPMENT_BONUS_STAT_KEYS: readonly (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** 白名单查询集合（避免逐次构造 Set） */
const EQUIPMENT_BONUS_STAT_KEY_SET: ReadonlySet<string> = new Set<string>(EQUIPMENT_BONUS_STAT_KEYS);

/**
 * 计算装备提供的属性加成
 *
 * 返回按六维白名单裁剪后的新对象，避免外部修改影响装备模板原始数据。
 * 若装备无 bonus 字段，返回空对象 `{}`。
 *
 * P15-216 修复：原实现浅拷贝整个 bonus，后台多写的非法键会被 `applyBonus` 原样累加进
 * `char_data.bonusStats`（totalStats 只按六维展示，两侧口径不一致且非法键被固化）。
 * 本函数是装备属性进出 bonusStats 的唯一入口，在入口处裁剪即可同时保护应用与移除两条路径。
 *
 * @param itemTemplate - 装备模板
 * @returns 属性加成（空对象表示无加成）
 */
export function computeEquipBonus(itemTemplate: EquipmentItem): Partial<Stats> {
  if (!itemTemplate.bonus) return {};
  const bonus: Partial<Stats> = {};
  for (const key of Object.keys(itemTemplate.bonus)) {
    if (!EQUIPMENT_BONUS_STAT_KEY_SET.has(key)) continue;
    const statKey = key as keyof Stats;
    bonus[statKey] = itemTemplate.bonus[statKey] ?? 0;
  }
  return bonus;
}

/**
 * 按六维白名单裁剪属性对象（附魔与装备共用的唯一裁剪入口）
 *
 * NFR-C3-007：附魔加成不得绕过 `computeEquipBonus` 的六维白名单口径直接写
 * `char_data.bonusStats`。任何进入 bonusStats 的属性都必须先过本函数。
 *
 * @param stats - 待裁剪的属性对象（可含非法键）
 * @returns 只含六维键的新对象
 */
export function clampToStatWhitelist(stats: Partial<Stats> | undefined | null): Partial<Stats> {
  if (!stats) return {};
  const result: Partial<Stats> = {};
  for (const key of Object.keys(stats)) {
    if (!EQUIPMENT_BONUS_STAT_KEY_SET.has(key)) continue;
    const statKey = key as keyof Stats;
    const value = stats[statKey];
    if (typeof value === 'number' && value !== 0) result[statKey] = value;
  }
  return result;
}

/**
 * 计算附魔提供的六维加成（快照值，仅白名单键）
 *
 * @param enchant - 附魔快照；null/undefined 返回空对象
 * @returns 六维加成
 */
export function computeEnchantStatBonus(enchant: EnchantInstance | null | undefined): Partial<Stats> {
  if (!enchant) return {};
  return clampToStatWhitelist(enchant.stats);
}

/**
 * 装备 + 附魔的六维加成（唯一合并口径，DD §5.3）
 *
 * 必须是"逐键相加"而非对象展开：`{...bonus, ...enchant.stats}` 会让同键被覆盖，
 * 面板与 bonusStats 两侧同时算错（REQ-004-1：基础 str:5 + 附魔 str:3 = +8）。
 *
 * @param item - 装备模板
 * @param enchant - 附魔快照（通常来自 `equipped.instance?.enchant`）
 * @returns 合并后的六维加成
 */
export function computeEquipBonusWithEnchant(
  item: EquipmentItem,
  enchant: EnchantInstance | null | undefined,
): Partial<Stats> {
  const merged: Partial<Stats> = { ...computeEquipBonus(item) };
  const extra = computeEnchantStatBonus(enchant);
  for (const key of EQUIPMENT_BONUS_STAT_KEYS) {
    const value = extra[key];
    if (typeof value === 'number' && value !== 0) {
      merged[key] = (merged[key] ?? 0) + value;
    }
  }
  // 最后再裁一次：任何路径都不可能把非六维键带进 bonusStats
  return clampToStatWhitelist(merged);
}

// ==================== 可装备性检查（P20-032① 已删除） ====================
//
// 本文件曾有 `canEquipItem(itemTemplate, equipment)`（连同只被它使用的内部
// `isSlotOccupied`），与 `slotRegistry.canEquip` / `useEquipmentOps.canEquip` 构成
// 「三套互相矛盾的装备校验」：三者对同一场景（如「所有兼容槽位已满」）给出相反答案——
// 而替换装备本就是 `equipItem` 的既有语义（旧装备自动回背包），该处返回 false 是错的。
// 三者的调用方均为零：真实链路是 `InventoryPopup` 自查 `template.slots` + `isSlotLocked`
// 后调用 `equipItem`，由 `equipItem` 逐条做职业 / 等级 / 双手 / 单手占位 / 背包装备栏门禁。
// 保留死校验只会掩盖真实门禁，故一并删除；可装备性判断的唯一权威是 equipment/store.ts
// 的 `equipItem` 校验链。

// ==================== 双手武器槽位锁定查询 ====================

/**
 * 检查指定槽位是否被双手武器锁定（P3.2 新增）
 *
 * 双手武器联动规则：当 weapon1 装备双手武器（grip === 'two_handed'）时，
 * weapon2 槽位被锁定为"被双手武器占用"状态，不可独立装备/卸下。
 * UI 据此渲染锁定遮罩，store 据此拦截装备/卸下操作。
 *
 * @param equipment - 当前装备状态
 * @param slot - 目标槽位
 * @returns 是否被双手武器锁定
 */
export function isSlotLockedByTwoHanded(
  equipment: Record<EquipmentSlot, EquippedItem | null>,
  slot: EquipmentSlot
): boolean {
  if (slot === 'weapon2') {
    return equipment.weapon1?.item.grip === 'two_handed';
  }
  return false;
}

// ==================== 槽位查询 ====================

/**
 * 获取指定槽位的装备
 *
 * 兜底处理：若槽位键不存在于 equipment 对象中（`slot` in `equipment` 返回 false），
 * `equipment[slot]` 会返回 `undefined`，此时通过 `|| null` 转为 null。
 *
 * @param equipment - 当前装备状态
 * @param slot - 目标槽位
 * @returns 已装备物品（含装备时间戳）或 null
 */
export function getEquipmentBySlot(
  equipment: Record<EquipmentSlot, EquippedItem | null>,
  slot: EquipmentSlot
): EquippedItem | null {
  return equipment[slot] || null;
}

// ==================== 职业限制校验（Phase 5.3 新增） ====================

/**
 * 检查装备的职业限制是否允许指定职业装备
 *
 * 判断逻辑：
 * 1. 装备无 classRestriction 字段或为空数组 → 无职业限制，任何职业可装备
 * 2. 装备有 classRestriction 字段 → 玩家职业 ID 必须在列表中
 *
 * @param item - 装备模板
 * @param classId - 角色 职业 ID
 * @returns 是否允许该职业装备
 */
export function checkClassRestriction(
  item: { classRestriction?: readonly string[] },
  classId: string
): boolean {
  if (!item.classRestriction || item.classRestriction.length === 0) {
    return true;
  }
  return item.classRestriction.includes(classId);
}

// ==================== 可穿戴门禁（P21-013 / 015 / 036 单源） ====================

/**
 * 可穿戴判定的玩家侧语境
 *
 * 两个维度都是可选的，**缺省即"该维度不参与判定"**（调用方不知道玩家等级/职业时的口径），
 * 而非"判定不通过"。因此调用方应把自己确知的维度都传全，否则等于放弃该维度门禁。
 */
export interface WearableContext {
  /** 角色等级；undefined = 语境未知，不做等级判定 */
  level?: number;
  /** 职业 ID；undefined = 语境未知，不做职业判定 */
  classId?: string;
}

/** 可穿戴门禁的失败原因（机器可读，中文文案由调用方组装，避免本层依赖 Store） */
export type WearableRejection =
  | { reason: 'level'; requiredLevel: number }
  | { reason: 'class' };

/**
 * 穿戴门禁的**唯一权威判定**：等级 + 职业两条（P21-013 / 015 / 036）
 *
 * 三个消费侧必须共用本函数，不得再各写一份判据，否则又是一处口径分叉：
 * - `equipment/store.equipItem`：穿戴时逐条拒绝并回传中文原因；
 * - `exploration/service.buildItemPool / buildLootPool`：取池时排除玩家用不上的装备；
 * - `combat/composables/useLootHandler`：Boss inline `drops` 与怪物 roll 的入袋前门禁。
 *
 * 只读 `levelRequirement` / `classRestriction` 两个字段，故入参用结构子集，
 * 使 `Item` 判别联合（非装备成员无这两个字段）也能直接传入而不必先按 kind 收窄。
 *
 * @param item - 物品/装备模板（只需携带门禁相关的两个字段）
 * @param ctx - 玩家侧语境（等级 / 职业）
 * @returns null = 可穿戴；否则返回首个不通过的原因
 */
export function checkEquipWearable(
  item: { levelRequirement?: number | null; classRestriction?: readonly string[] },
  ctx: WearableContext
): WearableRejection | null {
  const required = item.levelRequirement;
  if (ctx.level !== undefined && typeof required === 'number' && required > 0 && ctx.level < required) {
    return { reason: 'level', requiredLevel: required };
  }
  if (ctx.classId !== undefined && !checkClassRestriction(item, ctx.classId)) {
    return { reason: 'class' };
  }
  return null;
}

// ==================== 套装效果计算（Phase 5.3 新增） ====================
//
// P3.3b 升级：套装进度查询已迁移至 setService.ts（基于新版 ItemSet 类型）。
// 旧版 countSetPieces / getActiveSetBonuses / getSetPieceCount 已删除，
// 调用方改用 setService.getAllSetProgresses / getSetProgressById / getActiveBonusEffects。
// 套装触发效果执行器在 setBonusRegistry.ts。
