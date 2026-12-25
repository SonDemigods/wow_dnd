/**
 * 装备模块数据层
 *
 * ## 设计说明
 *
 * 封装装备数据的 IndexedDB 操作，提供数据持久化能力。
 * 采用 ID 引用 + 模板分离的存储策略：
 *
 * ```
 * char_equipment 表          config_equipment_items 表
 * ┌─────────────────┐       ┌──────────────────────────┐
 * │ characterId (PK)│       │ id (PK)                   │
 * │ equipment: {    │       │ name, type, rarity, ...   │
 * │   weapon1: "sw1"│  ───→ │ subtype, grip, slots, ... │
 * │   weapon2: null │       │ occupies, bonus, value    │
 * │   helm: "ar2"   │       │ effects?, consumable?     │
 * │   ... (7 槽)    │       └──────────────────────────┘
 * │ }               │
 * │ updatedAt       │
 * │ appliedSetBo... │  ← 上次施加进 char_data.bonusStats 的套装加成快照（P19-016）
 * └─────────────────┘
 * ```
 *
 * char_equipment 仅存装备 ID 映射（7 槽：weapon1/weapon2/helm/chest/gloves/legs/boots），
 * 完整属性从 config_equipment_items 模板表获取。
 * 好处：装备属性变更只需更新模板表，无需遍历所有角色数据。
 *
 * ## 方法分类
 *
 * | 分类 | 方法 | 操作的表 |
 * |------|------|---------|
 * | 装备状态读写 | `saveEquipment`, `getEquipment`, `deleteEquipment` | char_equipment |
 * | 装备模板管理 | `saveEquipmentTemplate`, `getEquipmentTemplate`, `getAllEquipmentTemplates`, `deleteEquipmentTemplate` | config_equipment_items |
 * | 内部工具 | `mapTemplateToEquipmentItem`, `getDefaultEquipment` | - |
 */
import { db as gameDb, dbService } from '@/modules/data';
import type { EquipmentTemplateStorage, EquipmentItem, EquipmentSlot, AppliedSetBonus, EquipmentStorage } from './types';
import type { EquipmentSubtype, WeaponGrip, ArmorSubtype } from '@/modules/item';
import { createEmptySlotMap } from './service';
import { deriveSlots, deriveGrip, SUBTYPE_OCCUPIES, isWeaponSubtype } from './slotRegistry';
import { errorReporter } from '@/utils/errorReport';
import { toRawData } from '@/utils/db-helpers';

// ============================================================================
// P3.1：旧 DB 数据兜底推导
// ============================================================================

/**
 * 旧版 6 槽护甲槽位 → 新版护甲子类型映射
 *
 * 旧 DB 数据的 slots 字段可能仍为 'armor1'-'armor4'（已废弃的旧槽位），
 * 此映射用于在缺失 subtype 列时反推护甲子类型。
 *
 * 映射关系（与 config_equipment_items.ts 旧版数据约定一致）：
 * - armor1 → helm（头部）
 * - armor2 → chest（胸部）
 * - armor3 → legs（腿部）
 * - armor4 → boots（鞋子）
 */
const LEGACY_ARMOR_SLOT_TO_SUBTYPE: Record<string, ArmorSubtype> = {
  armor1: 'helm',
  armor2: 'chest',
  armor3: 'legs',
  armor4: 'boots'
};

/**
 * 由旧版 DB 数据（无 subtype 列）反推装备子类型
 *
 * 兜底规则：
 * - weapon + slots 仅含 weapon2 → shield（副手盾牌）
 * - weapon + 其他情况 → sword（默认单手武器）
 * - armor + slots 含 armor1-4 → 对应护甲子类型
 * - armor + 无法识别 → chest（默认胸甲）
 *
 * 此函数仅在 data.subtype 缺失时调用，新数据（含 subtype 列）不会走到这里。
 *
 * @param data - 旧版 DB 存储格式（无 subtype 字段）
 * @returns 推导出的装备子类型
 */
function deriveSubtypeFromLegacy(data: EquipmentTemplateStorage): EquipmentSubtype {
  const legacySlots = (Array.isArray(data.slots) ? data.slots : []) as string[];

  if (data.type === 'weapon') {
    // 副手专用（仅 weapon2）→ 盾牌
    if (legacySlots.includes('weapon2') && !legacySlots.includes('weapon1')) {
      return 'shield';
    }
    // 默认单手武器
    return 'sword';
  }

  // 护甲：按旧 armor1-4 槽位反推部位
  for (const legacySlot of legacySlots) {
    const mapped = LEGACY_ARMOR_SLOT_TO_SUBTYPE[legacySlot];
    if (mapped) return mapped;
  }
  // 兜底：胸部
  return 'chest';
}

/** 已上报过的「DB grip 列与子类型不一致」条目（id + DB 值），避免每次加载模板都重复上报 */
const reportedGripDrift = new Set<string>();

/**
 * P19-018：DB 中残留的 grip 列与 `subtype` 权威表不一致时上报一次
 *
 * 运行时一律以 subtype 派生值为准（见 `mapTemplateToEquipmentItem`），此处只负责让
 * 「后台写脏列 / 历史脏数据」可观测，便于人工回到后台修正该行，不影响本次读取结果。
 */
function reportGripDrift(
  id: string,
  subtype: EquipmentSubtype,
  dbGrip: string,
  derivedGrip: WeaponGrip | undefined
): void {
  const key = `${id}|${dbGrip}`;
  if (reportedGripDrift.has(key)) return;
  reportedGripDrift.add(key);
  errorReporter.report(
    new Error(`装备模板 grip 列与子类型不一致，已按子类型 ${subtype} 派生为 ${String(derivedGrip)}（DB 值 ${dbGrip}）`),
    'manual',
    { context: `P19-018 装备握持权威口径：${id}` },
  );
}

/** 已上报过的「DB occupies 列与子类型派生值不一致」条目（id + DB 值指纹），避免每次加载模板都重复上报 */
const reportedOccupiesDrift = new Set<string>();

/** 槽位集合是否等价（occupies 是集合语义，顺序不参与比较） */
function isSameSlotSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every(slot => set.has(slot));
}

/**
 * P20-032②：DB 中残留的 occupies 列与 `subtype` 派生值不一致时上报一次
 *
 * 运行时一律以派生值为准（见 `mapTemplateToEquipmentItem`），此处只让「后台把 occupies
 * 写成别的值」可观测。原实现让 DB 列直接覆盖派生值，而实际占用判定走 `grip`
 * （`isSlotLockedByTwoHanded`），于是 occupies 成了「看起来可配、改了不生效也不报错」
 * 的死字段——后台误改后既不生效也无从发现。
 */
function reportOccupiesDrift(
  id: string,
  subtype: EquipmentSubtype,
  dbOccupies: readonly string[],
  derivedOccupies: readonly EquipmentSlot[]
): void {
  const key = `${id}|${[...dbOccupies].sort().join(',')}`;
  if (reportedOccupiesDrift.has(key)) return;
  reportedOccupiesDrift.add(key);
  errorReporter.report(
    new Error(`装备模板 occupies 列与子类型不一致，已按子类型 ${subtype} 派生为 ${derivedOccupies.join('/')}（DB 值 ${dbOccupies.join('/')}）`),
    'manual',
    { context: `P20-032 装备占用槽位权威口径：${id}` },
  );
}

/**
 * 装备数据层服务
 *
 * 所有 DB 操作均包裹 `dbService.withRetry`，确保并发写入时的健壮性。
 */
export class EquipmentDbService {
  /**
   * 将数据库存储格式的装备模板转换为运行时 EquipmentItem 格式
   *
   * 桥接了两种类型体系：
   * - DB 层：EquipmentTemplateStorage（字段类型更宽，适配 IndexedDB）
   * - 运行时：EquipmentItem（字段类型精确，供业务逻辑使用）
   *
   * 转换过程中处理：
   * - type/rarity → 通过 as 断言收紧类型
   * - bonus → Record<string, number> 转为 Partial<Stats>
   * - 可选字段 → 提供默认值（levelRequirement=undefined, stackable=false）
   *
   * P3.1 升级：subtype / grip / occupies / classRestriction / setId 字段处理
   * - subtype：优先用 DB 值；缺失时由 `deriveSubtypeFromLegacy` 兜底推导（旧 DB 数据无此列）
   * - grip：优先用 DB 值；缺失时由 subtype 经 `deriveGrip` 派生（护甲返回 undefined）
   * - slots：始终由 subtype 经 `deriveSlots` 派生（忽略 DB 中的旧 armor1-4 格式 slots）
   * - occupies：始终由 subtype 经 `SUBTYPE_OCCUPIES`（缺失时回落 slots）派生（P20-032②）
   * - classRestriction / setId：直传（可选字段，undefined 表示无限制/无套装）
   *
   * P3 TS-10 审计决策（2026-07-31）：
   * - type/rarity/bonus 的 `as` 断言保留，属于"边界层信任 DB 数据"策略
   * - 数据合法性由数据写入路径保证（admin 后台表单校验 + 初始化器使用静态常量）
   * - 旧存档迁移问题应由迁移脚本统一处理，而非在每个读取点做运行时校验
   * - 双重断言 `as unknown as` 已消除（见 getEquipment/getEquipmentTemplate/getAllEquipmentTemplates）
   *
   * @param data - 数据库原始存储格式
   * @returns 运行时 EquipmentItem 格式
   */
  private mapTemplateToEquipmentItem(data: EquipmentTemplateStorage): EquipmentItem {
    // P3.1：subtype 兜底推导（旧 DB 数据无此列时由 type+slots 反推）
    const subtype: EquipmentSubtype =
      (data.subtype as EquipmentSubtype | undefined) ?? deriveSubtypeFromLegacy(data);
    // P19-018 修复：grip 与 slots 一样**一律由 subtype 派生**，忽略 DB 列。
    // 原实现「grip 优先取 DB 列」而 slots 强制派生，两侧策略不对称：后台把某双手子类型
    // 行的 grip 写成 one_handed（或历史脏列）后，装备双手武器不再清空副手、副手锁定失效
    // （`isSlotLockedByTwoHanded` 读 item.grip），玩家同时持有双手武器与副手的全部加成
    // （白拿一个槽），且能正常落库、重载稳定复现。
    // P20-032②：occupies 同样改为「派生为准 + 脏列上报」（原先「DB 列优先」是死字段陷阱）。
    // 不一致的 grip / occupies 均上报一次，使脏列可观测。
    const grip: WeaponGrip | undefined = deriveGrip(subtype);
    if (data.grip && data.grip !== grip) {
      reportGripDrift(data.id, subtype, String(data.grip), grip);
    }
    // slots：始终由 subtype 派生（忽略 data.slots，可能是旧 armor1-4 格式）
    const slots = deriveSlots(subtype);
    // P20-032② 修复：occupies 与 slots / grip 一样**一律由 subtype 派生**，忽略 DB 列。
    // 原实现「occupies 优先取 DB 列」让这一列看起来可配，但实际占用判定只读 grip
    // （`isSlotLockedByTwoHanded`），后台改成任何值都不生效、也不报错，属死字段；
    // 现改为派生 + 脏列上报，口径与 slots / grip 完全一致。
    // 语义说明：单手武器 SUBTYPE_OCCUPIES 未列出 → 回落 slots（「可装位置」即「可能占用集合」），
    // 「装哪占哪」由 grip 决定的副手锁定表达，不在模板级 occupies 上体现。
    // P12-013 修复保留：空数组 occupies 为 falsy 陷阱，判空需检查 length > 0
    const occupies: EquipmentSlot[] = [...(SUBTYPE_OCCUPIES[subtype] ?? slots)];
    if (Array.isArray(data.occupies) && data.occupies.length > 0 && !isSameSlotSet(data.occupies, occupies)) {
      reportOccupiesDrift(data.id, subtype, data.occupies as string[], occupies);
    }

    return {
      id: data.id,
      name: data.name,
      // P3.3：判别联合字面量（装备恒为 kind='equipment'，不可堆叠，非消耗品）
      kind: 'equipment' as const,
      rarity: data.rarity as EquipmentItem['rarity'],
      icon: data.icon,
      description: data.description,
      bonus: (data.bonus ?? {}) as Partial<EquipmentItem['bonus']>,
      value: data.value,
      subtype,
      grip,
      stackable: false as const,
      consumable: false as const,
      slots,
      occupies,
      levelRequirement: data.levelRequirement ?? undefined,
      template: data.template || undefined,
      // P3.1 新增可选字段直传（undefined 表示无限制/无套装）
      classRestriction: data.classRestriction,
      setId: data.setId,
      // P18-001 修复：effects 透传。原读侧清单不含该字段，运行时装备模板恒无
      // 主动技能，usePlayerItem / descriptors / CombatPopup 三条消费链全部落空。
      // 保持 undefined 语义（不一律兜底 []），缺列行由 P18-015 字段补齐回填。
      effects: data.effects,
      // plan.md §3.4：能力标签集合透传（配置层显式声明，不做 subtype 派生兜底）。
      // P16-005 修复：缺列时补空数组，与 inventory/db.ts 的 P6-052 口径一致。
      // 原直传 undefined 会让 hasCapability/getCapability 读 `undefined.includes` 抛
      // TypeError（后台新建 config_equipment_items 行必然缺该列），
      // 崩溃点含 shop/store 出售判定、item/descriptors、usePlayerItem。
      capabilities: data.capabilities ?? []
    };
  }

  // ==================== char_equipment 表操作 ====================

  /**
   * 保存装备数据到数据库（仅存装备 ID 映射 + 套装加成快照）
   *
   * P19-016 修复：`appliedSetBonuses` 随装备一起落库。它是「上次实际施加进
   * char_data.bonusStats 的套装 stat 加成」的唯一记录，只存在于运行时内存时，
   * 重登后无法与当前配置比对出差额 —— 后台改档位数值后，上调部分永不施加、
   * 下调部分永久残留。落库后读档可按存档快照做双向 diff 自愈。
   *
   * @param characterId - 角色 ID
   * @param equipment - 装备 ID 映射（Record<槽位, 装备ID | null>）
   * @param appliedSetBonuses - 当前已施加的套装加成快照（缺省不落该字段）
   * @param equipmentInstances - 槽位实例映射（C3，缺省不落该字段，老档保持无字段）
   */
  async saveEquipment(
    characterId: string,
    equipment: Record<EquipmentSlot, string | null>,
    appliedSetBonuses?: AppliedSetBonus[],
    equipmentInstances?: EquipmentStorage['equipmentInstances']
  ): Promise<void> {
    await dbService.withRetry(async () => {
      // 写库前必须剥掉 Vue 响应式包装：本方法是 Dexie 直调，不走 `BaseDbService.save`
      // 那条已带 `toRawData` 的通路。P19-016 起随装备一起落的 `appliedSetBonuses` 来自
      // Store 的 `appliedSetBonuses.value`，是一个 reactive 代理数组，直传 Dexie 会得到
      // `Failed to execute 'put' on 'IDBObjectStore': [object Array] could not be cloned`
      // —— 而它被 `equipItem` 末尾的 `await persist()` 捕获后走"进度未能保存"回滚分支，
      // 表现为**刚穿的装备被清空、物品退回背包、刷新必丢**（穿戴只在内存里成立）。
      await gameDb.char_equipment.put(toRawData({
        characterId,
        equipment,
        updatedAt: Date.now(),
        ...(appliedSetBonuses ? { appliedSetBonuses } : {}),
        // C3：有实例数据才落字段，未附魔老档不新增空对象
        ...(equipmentInstances ? { equipmentInstances } : {})
      }));
    });
  }

  /**
   * 读取槽位实例映射（C3 / DES-002）
   *
   * @param characterId - 角色 ID
   * @returns 槽位 → 实例（无记录/老档缺字段返回空对象，调用方按"全部未附魔"处理）
   */
  async getEquipmentInstances(
    characterId: string
  ): Promise<NonNullable<EquipmentStorage['equipmentInstances']>> {
    return dbService.withRetry(async () => {
      const data = await gameDb.char_equipment.get(characterId);
      const instances = data?.equipmentInstances;
      if (!instances || typeof instances !== 'object') return {};
      return toRawData(instances) as NonNullable<EquipmentStorage['equipmentInstances']>;
    });
  }

  /**
   * 读取角色上次落库的套装加成快照（P19-016）
   *
   * @param characterId - 角色 ID
   * @returns 快照数组；旧存档（本字段引入前落的装备记录）与无记录一律返回 null，
   *          调用方据此回退为「按当前配置对齐基线」的旧口径
   */
  async getAppliedSetBonuses(characterId: string): Promise<AppliedSetBonus[] | null> {
    return dbService.withRetry(async () => {
      const data = await gameDb.char_equipment.get(characterId);
      const snapshot = data?.appliedSetBonuses;
      return Array.isArray(snapshot) ? snapshot as AppliedSetBonus[] : null;
    });
  }

  /**
   * 获取装备数据（返回装备 ID 映射）
   *
   * 若角色无装备记录或数据损坏，返回默认全空映射。
   *
   * P3 TS-10 修复：Dexie 表已用 `Table<EquipmentStorage, string>` 泛型化，
   * `get()` 返回 `Promise<EquipmentStorage | undefined>`，无需双重断言。
   * 字段访问使用 `typeof` 守卫确保 equipment 为对象类型。
   *
   * @param characterId - 角色 ID
   * @returns 装备 ID 映射（全 null 表示无装备）
   */
  async getEquipment(
    characterId: string
  ): Promise<Record<EquipmentSlot, string | null>> {
    return dbService.withRetry(async () => {
      const data = await gameDb.char_equipment.get(characterId);
      if (!data) {
        return this.getDefaultEquipment();
      }

      // 类型守卫：确保 equipment 字段存在且为对象
      if (data.equipment && typeof data.equipment === 'object') {
        return data.equipment;
      }

      return this.getDefaultEquipment();
    });
  }

  /**
   * 获取默认装备状态（全部槽位为 null）
   *
   * 复用 service 层的 createEmptySlotMap，与 Store 层保持一致。
   */
  private getDefaultEquipment(): Record<EquipmentSlot, string | null> {
    return createEmptySlotMap<string | null>(null);
  }

  /**
   * 删除角色的装备数据
   *
   * @param characterId - 角色 ID
   */
  async deleteEquipment(characterId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.char_equipment.delete(characterId);
    });
  }

  // ==================== config_equipment_items 表操作 ====================

  /**
   * 保存装备模板到数据库
   *
   * 将运行时 EquipmentItem 格式转为 DB 层 EquipmentTemplateStorage 格式后存储。
   * 可选字段提供默认值（bonus={}, levelRequirement=null, stackable=false, template=''）。
   *
   * P3.1 升级：写入 subtype / grip / occupies / classRestriction / setId 新字段，
   * 确保新数据落库后包含完整派生信息，读取时无需重复推导。
   *
   * P18-001 升级：补写 effects（装备主动技能），与 `mapTemplateToEquipmentItem`
   * 读侧成对，杜绝"本方法写回即丢字段"。
   *
   * @param item - 装备数据（运行时格式）
   */
  async saveEquipmentTemplate(item: EquipmentItem): Promise<void> {
    await dbService.withRetry(async () => {
      // 同 saveEquipment：本方法同样是 Dexie 直调，而 `item` 完全可能是从 Store 的
      // reactive 状态里取出来的（`slots` / `occupies` / `effects` / `capabilities` 都是
      // 代理数组），直传同样触发 DataCloneError。写库前统一清洗一次。
      await gameDb.config_equipment_items.put(toRawData({
        id: item.id,
        name: item.name,
        // P3.3：DB 旧 type 列由 subtype 反推（weapon/armor），运行时 EquipmentItem 无 type 字段
        type: isWeaponSubtype(item.subtype) ? 'weapon' : 'armor',
        rarity: item.rarity,
        icon: item.icon,
        description: item.description,
        bonus: item.bonus || {},
        value: item.value,
        // P3.1 新增字段
        subtype: item.subtype,
        grip: item.grip,
        slots: item.slots,
        occupies: item.occupies,
        levelRequirement: item.levelRequirement || null,
        stackable: item.stackable,
        template: item.template || '',
        // P3.1 新增可选字段（undefined 不会写入 IndexedDB，读取时按 undefined 处理）
        classRestriction: item.classRestriction,
        setId: item.setId,
        // P18-001 修复：effects 落库。原 put 清单不含该字段，法杖等可用品的主动技能
        // 一旦被本方法写回即从 DB 行永久抹除（配置源常量本身带 effects，由补种原样写入）
        effects: item.effects,
        // plan.md §3.4：能力标签集合落库（必填字段，配置层显式声明）
        capabilities: item.capabilities
      }));
    });
  }

  /**
   * 获取单个装备模板
   *
   * P3 TS-10 修复：Dexie 表已用 `Table<EquipmentTemplateStorage, string>` 泛型化，
   * `get()` 返回 `Promise<EquipmentTemplateStorage | undefined>`，无需双重断言。
   *
   * @param itemId - 装备 ID
   * @returns 装备数据（运行时格式），不存在则返回 null
   */
  async getEquipmentTemplate(itemId: string): Promise<EquipmentItem | null> {
    return dbService.withRetry(async () => {
      const data = await gameDb.config_equipment_items.get(itemId);
      if (!data) return null;
      return this.mapTemplateToEquipmentItem(data);
    });
  }

  /**
   * 获取所有装备模板
   *
   * 通常在 initialize 时调用，一次性加载全部模板到内存。
   *
   * P3 TS-10 修复：Dexie 表已泛型化，`toArray()` 返回 `Promise<EquipmentTemplateStorage[]>`，无需断言。
   *
   * @returns 全部装备模板列表（运行时格式）
   */
  async getAllEquipmentTemplates(): Promise<EquipmentItem[]> {
    return dbService.withRetry(async () => {
      const items = await gameDb.config_equipment_items.toArray();
      return items.map(data => this.mapTemplateToEquipmentItem(data));
    });
  }

  /**
   * 删除装备模板
   *
   * @param itemId - 装备 ID
   */
  async deleteEquipmentTemplate(itemId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.config_equipment_items.delete(itemId);
    });
  }
}

/**
 * 装备数据层单例
 *
 * 全局唯一实例，所有模块通过此常量访问装备 DB 操作。
 */
export const equipmentDbService = new EquipmentDbService();
