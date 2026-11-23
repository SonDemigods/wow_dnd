/**
 * @fileoverview 套装进度查询服务（新版）
 * @description
 *   物品系统升级（plan.md §3.4 §3）的套装进度查询层。提供套装穿戴进度、已激活档位、
 *   下一档待激活等查询，供 UI 装备面板展示与战斗模块判断触发（plan.md S6 解决）。
 *
 *   设计：依赖注入。本模块不直接 import 配置数据，而是由调用方传入 `sets: ItemSet[]`。
 *   调用方（如 equipment/store.ts）传入新版 `SET_DEFINITIONS`（config_set_definitions.ts 已迁移到新类型）。
 *   这样可脱离具体配置数据独立测试进度计算逻辑。
 *
 *   阶段定位：P3.3b 已完成迁移。equipment/service.ts 的旧版 `countSetPieces` /
 *   `getActiveSetBonuses` 已删除，由本文件函数替代。store.ts 的 reapplySetBonuses
 *   已切换到本服务。战斗模块的 trigger 类型效果接入待 P5 完成。
 *
 * @module equipment
 */
import type { EquipmentSlot, EquipmentState } from '@/modules/item';
import type {
  ItemSet,
  SetPartSpec,
  SetBonusTier,
  SetBonusEffect,
  SetCategory
} from './setTypes';
import { errorReporter } from '@/utils/errorReport';

// ============================================================================
// 进度类型
// ============================================================================

/**
 * 套装部件穿戴状态
 *
 * @property spec - 部件规格（来自 ItemSet.parts）
 * @property equipped - 该部件当前是否已穿戴且匹配（槽位有装备 + 子类型/ID 约束满足）
 * @property itemId - **本套装该部件**实际穿戴的装备 ID；未穿戴或该槽位穿的不是本套装
 *                    部件时为 null（P21-037：见 `isPartEquipped` 内的说明）
 */
export interface SetPartStatus {
  spec: SetPartSpec;
  equipped: boolean;
  itemId: string | null;
}

/**
 * 套装进度（供 UI 展示与战斗模块查询）
 *
 * @property setId - 套装 ID
 * @property setName - 套装显示名称
 * @property category - 套装分类
 * @property totalPieces - 套装总件数（= parts.length）
 * @property equippedPieces - 当前穿戴件数
 * @property activeTiers - 已激活的奖励档位（equippedPieces >= requiredPieces）
 * @property nextTier - 下一档未激活档位（最近一档 requiredPieces > equippedPieces），无则为 null
 * @property partsStatus - 各部件穿戴状态清单
 */
export interface SetProgress {
  setId: string;
  setName: string;
  category: SetCategory;
  totalPieces: number;
  equippedPieces: number;
  activeTiers: SetBonusTier[];
  nextTier: SetBonusTier | null;
  partsStatus: SetPartStatus[];
}

// ============================================================================
// 进度计算
// ============================================================================

/**
 * 判断某部件规格在当前装备状态下是否已穿戴匹配
 *
 * 匹配规则：
 * 1. 该槽位必须有装备
 * 2. 若 spec.subtype 指定，装备子类型必须一致
 * 3. 若 spec.itemId 指定，装备 ID 必须一致
 *
 * P21-037：`itemId` 只在**匹配**时回传。原实现只要槽位有装备就回传 `equipped.item.id`
 * （哪怕 subtype/itemId 都不满足），于是「本套装的 helm 部件」会带上同槽位那件
 * **别家套装**装备的 id；`item/descriptors.describeSetProgress` 正是拿这个 id 去解析
 * 装备名，接入面板后玩家会在本套装的部件行上看到不属于本套装的装备名，
 * 误以为「就差这件没集齐」。不匹配一律回 null，部件行据此只展示槽位名。
 */
function isPartEquipped(spec: SetPartSpec, equipment: EquipmentState): { equipped: boolean; itemId: string | null } {
  const equipped = equipment[spec.slot];
  if (!equipped) {
    return { equipped: false, itemId: null };
  }
  const subtypeMatch = !spec.subtype || equipped.item.subtype === spec.subtype;
  const itemIdMatch = !spec.itemId || equipped.item.id === spec.itemId;
  if (!subtypeMatch || !itemIdMatch) {
    return { equipped: false, itemId: null };
  }
  return { equipped: true, itemId: equipped.item.id };
}

/**
 * 计算指定套装的穿戴进度
 *
 * @param set - 套装定义（新版 ItemSet）
 * @param equipment - 当前装备状态
 * @returns 套装进度（含部件清单、已激活档位、下一档）
 */
export function getSetProgress(set: ItemSet, equipment: EquipmentState): SetProgress {
  const partsStatus: SetPartStatus[] = set.parts.map(spec => {
    const { equipped, itemId } = isPartEquipped(spec, equipment);
    return { spec, equipped, itemId };
  });

  // P15-219 修复：件数按"槽位去重"统计。parts 若误配同一槽位两条（如重复声明 helm），
  // 逐条匹配会把一件装备计成两件，导致 2 件套奖励在只穿一件时提前激活。
  // 件数的物理上限是穿戴的装备件数，同一槽位最多贡献一件。
  const equippedSlots = new Set<EquipmentSlot>();
  for (const status of partsStatus) {
    if (status.equipped) equippedSlots.add(status.spec.slot);
  }
  const equippedPieces = equippedSlots.size;

  // 按 requiredPieces 升序计算，确保 nextTier 取"最近一档"
  const sortedTiers = [...set.bonusTiers].sort(
    (a, b) => a.requiredPieces - b.requiredPieces
  );
  const activeTiers = sortedTiers.filter(t => equippedPieces >= t.requiredPieces);
  const nextTier = sortedTiers.find(t => equippedPieces < t.requiredPieces) ?? null;

  return {
    setId: set.id,
    setName: set.name,
    category: set.category,
    totalPieces: set.parts.length,
    equippedPieces,
    activeTiers,
    nextTier,
    partsStatus
  };
}

/**
 * 按套装 ID 查询进度（在提供的套装列表中查找）
 *
 * @param setId - 套装 ID
 * @param equipment - 当前装备状态
 * @param sets - 套装定义列表（由调用方注入）
 * @returns 套装进度，未找到套装定义时返回 null
 */
export function getSetProgressById(
  setId: string,
  equipment: EquipmentState,
  sets: ItemSet[]
): SetProgress | null {
  const set = sets.find(s => s.id === setId);
  return set ? getSetProgress(set, equipment) : null;
}

/**
 * 获取当前装备状态激活的所有套装进度
 *
 * 扫描装备中所有带 `setId` 的部件，去重后查询各自进度。
 *
 * @param equipment - 当前装备状态
 * @param sets - 套装定义列表（由调用方注入）
 * @returns 所有在穿套装的进度数组（未在 sets 中定义的套装 ID 被跳过）
 */
export function getAllSetProgresses(
  equipment: EquipmentState,
  sets: ItemSet[]
): SetProgress[] {
  const setIds = new Set<string>();
  Object.values(equipment).forEach(equipped => {
    if (equipped?.item.setId) {
      setIds.add(equipped.item.setId);
    }
  });
  return [...setIds]
    .map(id => getSetProgressById(id, equipment, sets))
    .filter((p): p is SetProgress => p !== null);
}

// ============================================================================
// 激活效果查询（供战斗模块 P5 接入）
// ============================================================================

/**
 * 收集进度中所有已激活档位的效果（扁平化）
 *
 * 供战斗模块遍历应用 stat/percent_stat/resource 等持续效果。
 */
export function getActiveBonusEffects(progress: SetProgress): SetBonusEffect[] {
  return progress.activeTiers.flatMap(tier => tier.bonuses);
}

/**
 * 收集进度中所有已激活的触发类效果 triggerId
 *
 * 供战斗模块在 on_hit/on_kill/on_turn_start 等时机调用 `executeSetBonus`。
 */
export function getActiveTriggers(progress: SetProgress): string[] {
  return getActiveBonusEffects(progress)
    .filter((b): b is { kind: 'trigger'; triggerId: string; description: string } => b.kind === 'trigger')
    .map(b => b.triggerId);
}

/**
 * 判断套装是否已激活任意档位
 */
export function hasActiveBonus(progress: SetProgress): boolean {
  return progress.activeTiers.length > 0;
}

// ============================================================================
// 无归属效果类型上报（P15-213）
// ============================================================================

/** 已上报过的"无归属方效果类型"（键为 `setId:kind`），保证同一配置缺陷只上报一次 */
const reportedUnownedKinds = new Set<string>();

/**
 * 上报"无归属方"的套装奖励类型（P15-213 修复）
 *
 * `SetBonusEffect` 的 `percent_stat`（百分比属性）与 `resource`（每回合资源）两档
 * 当前没有归属方实现：equipment 侧只把 `kind:'stat'` 计入 bonusStats，
 * combat 侧只执行 `kind:'trigger'` 执行器。配置里一旦出现这两类，效果会静默失效。
 *
 * 本函数按 `setId + kind` 去重上报一次，使配置错误可观测；
 * 不新建百分比/资源效果引擎（超出 P3 修复范围）。
 *
 * @param setId - 套装 ID
 * @param kind - 未识别的效果类型（percent_stat / resource）
 */
export function reportUnownedSetBonusKind(setId: string, kind: 'percent_stat' | 'resource'): void {
  const key = `${setId}:${kind}`;
  if (reportedUnownedKinds.has(key)) return;
  reportedUnownedKinds.add(key);
  errorReporter.report(
    new Error(`套装 ${setId} 配置了 ${kind} 类型奖励，当前无归属方实现，该奖励不会生效`),
    'manual',
    { context: '套装奖励类型无归属方（已忽略并上报）', setId, effectKind: kind },
  );
}
