/**
 * @fileoverview 战斗模块类型定义
 * @description 包含战斗状态、战斗动作、战斗结果、战斗日志等核心类型定义。
 *              本文件是 combat 模块的类型基石，所有接口和类型别名均在此集中定义。
 * @module combat
 */

// P20-002：德鲁伊形态切换动作（type='form'）的目标形态类型（纯类型导入，无运行时依赖）
import type { DruidFormType } from './forms/types';
// N6：客侧宠物单位承载宠物实例与主人派生数值（纯类型导入，不牵 pets/store 的运行时依赖）
import type { PetInstance, PetOwner, PetType } from './pets/types';

// ============================================================================
// 枚举类型
// ============================================================================

/**
 * 战斗状态枚举
 *
 * 描述一次战斗的生命周期阶段。
 * - `idle`：空闲状态，未进入战斗
 * - `fighting`：战斗中，回合循环正常运行
 * - `ended`：战斗已结束，等待结算动画完成后调用 `cleanup()` 回归 `idle`
 *
 * @see useCombatState 管理此状态的响应式读写
 */
export type CombatState = 'idle' | 'fighting' | 'ended';

/**
 * 战斗结果枚举
 *
 * 决定战斗结束后的结算逻辑分支（经验、金币、掉落、任务进度）。
 * - `victory`：胜利——奖励经验、金币、掉落
 * - `defeat`：失败——扣除经验、不给予掉落
 * - `fled`：逃跑——无奖励/惩罚
 *
 * @see store.ts endCombat 根据此值执行不同的结算分支
 */
export type CombatResult = 'victory' | 'defeat' | 'fled';

/**
 * 战斗动作类型枚举
 *
 * 玩家在回合中可执行的操作类型。
 * - `attack`：普通攻击（基于面板攻击力，可暴击/闪避）
 * - `item`：使用物品（卷轴、药水等）
 * - `flee`：逃跑（基于敏捷属性计算成功率）
 * - `skill`：使用技能（消耗法力，可附带 buff/debuff 效果）
 * - `defend`：防御姿态。P17-024 已接线玩家防御分支（store.ts playerAction →
 *   usePlayerAction.playerDefend，挂 defend_stance 减伤效果并结束回合）；
 *   敌方防御同样消费该枚举值（useEnemyAction 防御决策回传 `CombatActionResult.type='defend'`，
 *   UI 依此展示防御样式）。
 * - `form`：德鲁伊切换形态（P20-002 接线）。与 `defend` 同口径**消耗当前回合**——
 *   形态是常驻属性/倍率切换，自由切换等于免费反复取增益，与防御动作
 *   「牺牲一次输出换取生存」的定位不一致。
 *
 * @see store.ts playerAction 根据此值分发到不同的处理函数
 * @see CombatActionResult.type 此值在结果中回传，供 UI 层决策展示样式
 */
export type CombatActionType = 'attack' | 'item' | 'flee' | 'skill' | 'defend' | 'form';

/**
 * 跳过回合的结果契约（P21-023）
 *
 * 跳过回合是第五个玩家行动入口，此前 `skipTurn()` 返回 `void`，四条拒绝路径
 * （非战斗 / 非玩家回合 / 先攻初始化未完成 / 行动重入锁）全部静默无消息；
 * UI 侧先置 `isAnimating = true` 再调用，而该门禁只在 `watch(turn)` 里复位——
 * 拒绝时 turn 未变，普攻 / 技能 / 物品 / 防御 / 跳过 / 逃跑将永久禁用，只能刷新页面。
 *
 * 改为显式契约后，拒绝路径与 playerAction / 形态切换 / 技能 / 物品四处同走
 * `notifyRejectedAction` 收口，并由组件显式复位 `isAnimating`。
 */
export interface SkipTurnResult {
  success: boolean;
  /** 拒绝原因或被控提示，供 UI 直接展示 */
  message: string;
  /** 因眩晕 / 冻结等控制效果被强制结束回合（回合确实推进） */
  isControlled?: boolean;
}

/**
 * 战斗事件类型枚举
 *
 * 所有战斗日志条目的事件分类标签。用于 UI 层按类型过滤/统计战斗日志。
 * - `combat_start`：战斗开始
 * - `combat_end`：战斗结束
 * - `combat_turn_start`：回合开始
 * - `combat_turn_end`：回合结束
 * - `combat_damage`：造成伤害
 * - `combat_heal`：生命恢复
 * - `combat_skill_cast`：技能施放
 * - `combat_item`：物品使用
 * - `combat_flee`：逃跑
 * - `combat_miss`：未命中
 * - `combat_critical`：暴击
 * - `combat_event`：通用事件（Boss 阶段转换、召唤等特殊事件）
 *
 * @see CombatLog.eventType 日志条目使用此枚举值
 */
export type CombatEventType =
  | 'combat_start'
  | 'combat_end'
  | 'combat_turn_start'
  | 'combat_turn_end'
  | 'combat_damage'
  | 'combat_heal'
  | 'combat_skill_cast'
  | 'combat_item'
  | 'combat_flee'
  | 'combat_miss'
  | 'combat_critical'
  | 'combat_defend'
  | 'combat_event'
  | 'passive_trigger'
  | 'passive_effect';

// ============================================================================
// 核心数据接口
// ============================================================================

/**
 * 战斗动作接口
 *
 * UI 层提交给 Store 的动作描述对象。所有玩家操作（攻击、技能、物品、逃跑）
 * 均通过此接口封装后传入 `playerAction()`。
 *
 * @property {CombatActionType} type - 动作类型
 * @property {string} [itemId] - 物品 ID（仅 type='item' 时有效）
 * @property {number} [index] - 物品在背包中的索引（仅 type='item' 时有效，指定使用哪一组物品）
 * @property {string} [skillId] - 技能 ID（仅 type='skill' 时有效）
 * @property {DruidFormType} [formType] - 目标形态（仅 type='form' 时有效，P20-002）
 * @property {'player' | 'enemy'} [target] - 目标类型（当前版本仅支持 'enemy'）
 *
 * @see store.ts playerAction 接收此接口作为参数
 */
export interface CombatAction {
  type: CombatActionType;
  itemId?: string;
  index?: number;
  skillId?: string;
  /** P20-002：德鲁伊形态切换的目标形态（仅 type='form' 时有效） */
  formType?: DruidFormType;
  target?: 'player' | 'enemy';
}

/**
 * 多目标技能命中信息
 *
 * AOE 技能（targetType='all_enemies'）对单个敌人的命中结果快照。
 * 在一次 AOE 施放中，每个被命中的敌人各生成一条记录。
 *
 * @property {string} enemyId - 被命中的敌人 ID
 * @property {string} enemyName - 被命中的敌人名称
 * @property {number} damage - 对该敌人造成的实际伤害值
 * @property {boolean} [isCrit] - 是否暴击（当前版本 AOE 不触发暴击）
 * @property {boolean} [isDodge] - 是否被闪避
 *
 * @see CombatActionResult.aoeHits AOE 结果中汇集所有命中信息
 */
export interface AoeHitInfo {
  enemyId: string;
  enemyName: string;
  damage: number;
  isCrit?: boolean;
  isDodge?: boolean;
}

/**
 * 战斗动作结果接口
 *
 * 一次玩家动作执行后的完整返回结果。由 `playerAttack` / `playerSkill` /
 * `playerUseItem` / `playerFlee` 返回，供 UI 层展示战斗动画和日志。
 *
 * @property {boolean} success - 是否执行成功（false 时仅 message 有效）
 * @property {CombatActionType} type - 执行的动作类型
 * @property {number} [damage] - 防御结算后的实际造成伤害合计（见下方 P20-011 契约）
 * @property {number} [heal] - 生命恢复值
 * @property {boolean} [isCrit] - 是否暴击
 * @property {boolean} [isDodge] - 是否被闪避
 * @property {boolean} [isControlled] - 是否因眩晕/冰冻/沉默等控制效果导致回合被跳过
 * @property {string} message - 结果描述消息
 * @property {AoeHitInfo[]} [aoeHits] - AOE 技能的逐目标命中详情
 *
 * @see usePlayerAction.ts 玩家行动 composable 生成此结果
 * @see store.ts playerAction 通过此结果通知 UI 层
 */
export interface CombatActionResult {
  success: boolean;
  type: CombatActionType;
  /**
   * 伤害值 — 固定契约（P20-011）：**防御结算后的实际造成伤害合计**
   *
   * 即「本次行动真正从目标身上扣掉的血量合计」，必须已经过攻防修正减伤
   * （processDamagePipeline）、暴击倍率、AOE 惩罚（PLAYER_AOE_DAMAGE_PENALTY）、
   * 站位减伤（管线阶段 2.5 的 positionMultiplier，P21-004）、Boss 无敌/护盾（applyBossDefenseMechanics）。
   * AOE 技能返回 aoeHits 各目标实际伤害之和（与 aoeHits 逐条严格同源）。
   *
   * 之所以固化成契约而非各路径各自约定：本字段是吸血被动（passive.onAttack，
   * floor(伤害 × 比例)）与套装 on_hit 门禁的唯一基数，也与 UI 飘字同源。
   * 曾出现技能路径回填 castSkill 面板裸值，导致 Boss 无敌/全额护盾（实际伤害 0）时
   * 仍在回血、技能吸血系统性虚高 1.5~3 倍。
   *
   * 新增动作路径时不得回填面板/期望值；确有该需求请另设显式命名字段。
   * 未造成伤害的路径（增益/治疗/减益/闪避）应保持本字段缺省。
   */
  damage?: number;
  heal?: number;
  /** 恢复资源类型（P14-902：物品恢复飘字需区分生命/法力，缺省按 health 处理） */
  healType?: 'health' | 'mana';
  isCrit?: boolean;
  isDodge?: boolean;
  /** 是否因眩晕/冰冻/沉默等控制效果导致回合被跳过 */
  isControlled?: boolean;
  message: string;
  /** 多目标技能命中列表（仅技能 targetType='all_enemies' 时返回） */
  aoeHits?: AoeHitInfo[];
}

// ============================================================================
// 战斗日志接口
// ============================================================================

/**
 * 战斗日志接口
 *
 * 单条战斗日志条目的运行时对象。由 `useCombatLog.addCombatLog` 创建并推入
 * `combatLog` 响应式数组，同时异步持久化到 IndexedDB。
 * 不同事件类型的必填字段不同（详见各事件类型的日志构造代码）。
 *
 * 数据流向：
 * 1. 战斗逻辑层（usePlayerAction / useEnemyAction / useInitiative）调用 `addCombatLog`
 * 2. 日志被推入 `combatLog` 响应式数组（UI 实时渲染）
 * 3. 由 `endPlayerTurn` / `endCombat` 统一调用 `saveLogs()` 批量持久化到 IndexedDB
 *
 * @property {string} combatId - 所属战斗 ID（一次完整战斗共享同一 ID）
 * @property {string} battleLogId - 日志条目唯一标识
 * @property {number} timestamp - 时间戳（毫秒）
 * @property {number} turn - 所在回合数（从 1 开始）
 * @property {'player' | 'enemy' | 'system' | 'pet'} actorType - 行动者类型（系统消息如 DOT/tick 也属此类，'pet' 为召唤物）
 * @property {string} actorId - 行动者 ID
 * @property {string} actorName - 行动者显示名称
 * @property {CombatEventType} eventType - 事件类型
 * @property {'player' | 'enemy'} [targetType] - 目标类型
 * @property {string} [targetId] - 目标 ID
 * @property {string} [targetName] - 目标显示名称
 * @property {string} [skillId] - 使用的技能 ID
 * @property {string} [skillName] - 使用的技能名称
 * @property {number} [damage] - 伤害值
 * @property {number} [heal] - 生命恢复值
 * @property {boolean} isCrit - 是否暴击（默认 false）
 * @property {boolean} isDodge - 是否闪避（默认 false）
 * @property {string} message - 日志消息文本（UI 直接展示）
 *
 * @see CombatLogStorage IndexedDB 存储兼容格式
 * @see useCombatLog.addCombatLog 创建日志条目
 * @see db.ts 日志持久化实现
 */
export interface CombatLog {
  combatId: string;
  battleLogId: string;
  timestamp: number;
  turn: number;
  actorType: 'player' | 'enemy' | 'system' | 'pet';
  actorId: string;
  actorName: string;
  eventType: CombatEventType;
  targetType?: 'player' | 'enemy' | 'pet';
  targetId?: string;
  targetName?: string;
  skillId?: string;
  skillName?: string;
  damage?: number;
  heal?: number;
  isCrit?: boolean;
  isDodge?: boolean;
  message: string;
  /**
   * P15-114 新增：日志归属角色 ID。
   *
   * runtime_combatLogs 既有字段（combatId / actorId）都无法反查归属角色，
   * 导致删除角色时无法清理其历史战斗日志（actorId 对玩家日志固定为 'player'）。
   * 由 useCombatLog 从战斗上下文写入；旧日志缺省，删除时按字段等值匹配、缺省即跳过。
   * 未加 Dexie 索引（需表版本升级），删除走全表 filter，量级由 P15-025 保留策略限制在 5000 条内。
   */
  characterId?: string;
}

/**
 * 本局战利品条目（P20-027）
 *
 * 结算面板过去只有经验与金币两行，掉落唯一出口是一行战斗日志，而结果遮罩 3 秒后自动关闭、
 * 弹窗随即卸载，玩家根本来不及看掉了什么。本结构在**发奖当下**缓存每件掉落的结果，
 * 供结算面板列明细；它只是展示用的旁路记录，不参与发奖判定，也不替代战斗日志与冒险日志。
 */
export interface CombatLootEntry {
  /** 条目唯一标识（v-for key，不掺数组下标，见 P20-026 判据） */
  id: string;
  itemId: string;
  itemName: string;
  /** 来源敌人名称（同一物品可能被多个敌人掉落） */
  sourceName: string;
  /** 实际入包数量（0 表示一件都没进去） */
  amount: number;
  /** 因背包已满未入包的数量（P20-030 口径：已按物品价值折现） */
  lostAmount: number;
  /** 未入包部分折现的金币 */
  salvageGold: number;
}

// ============================================================================
// 存储/持久化接口
// ============================================================================

/**
 * 战斗日志存储格式
 *
 * `CombatLog` 的 IndexedDB 兼容版本。由于 Dexie/IndexedDB 不支持字面量联合类型，
 * 将 `actorType`、`eventType`、`targetType` 字段从字面量联合类型放宽为 `string`。
 *
 * 设计原则：
 * - 运行时写入：`db.ts` 内部自动将 `CombatLog` 转换为 `CombatLogStorage` 存储
 * - 运行时读取：`db.ts` 查询结果通过 `as unknown as CombatLogStorage[]` 桥接
 * - 类型安全：仅存储层使用此类型，业务层始终使用 `CombatLog`
 *
 * @see CombatLog 运行时日志接口（更严格的类型约束）
 * @see db.ts 持久化层使用此类型
 * @see data/service.ts 外部模块引用此类型
 */
export type CombatLogStorage = Omit<CombatLog, 'actorType' | 'eventType' | 'targetType'> & {
  actorType: string;
  eventType: string;
  targetType?: string;
};

// ============================================================================
// 联机队友单位（N1 战斗协作）
// ============================================================================

/**
 * 回合归属（`remote` 为联机新增）
 *
 * 队友单位的回合既不是玩家回合（本机输入必须禁用），也不是敌人回合（不该出敌方行动演出），
 * 因此单列一个取值。全库 UI 判定一律是 `turn === 'player'` 的正向门禁，
 * 新增取值天然落入"输入禁用"分支，无需逐处改造。
 */
export type CombatTurn = 'player' | 'enemy' | 'pet' | 'remote';

/** 队友行动意图类型（v1 支持面：普攻 / 伤害型技能 / 防御 / 跳过） */
export type CombatPartyIntentKind = 'attack' | 'skill' | 'defend' | 'skip';

/** 队友行动意图 */
export interface CombatPartyIntent {
  kind: CombatPartyIntentKind;
  /** 目标敌人实例 ID（attack / skill 必需） */
  targetId?: string;
  /** 技能 id（skill 必需） */
  skillId?: string;
}

/**
 * 联机队友战斗单位
 *
 * 由房主按队友上报的 `NetCharacterSnapshot` 构造，作为**玩家侧**单位进先攻序，
 * 而不是塞进敌人列表——敌人列表同时是"可被玩家攻击的目标集合"，混入会让房主
 * 一拳打在自己队友身上。
 *
 * v1 限制（明确写出，不做隐式兜底）：
 * - 敌方 AI 不会选中队友单位，因此队友 HP 不因受击变化；
 * - 队友只能用伤害型技能，不能用消耗品 / 治疗辅助型技能；
 * - 队友阵亡不影响房主胜负判定（胜负仍只看房主 HP 与敌人集合）。
 */
export interface CombatPartyUnit {
  /** 单位 ID，固定 `party:<peerId>` */
  id: string;
  /** 对等标识 */
  peerId: string;
  name: string;
  /** 等级（技能系数分层用） */
  level: number;
  /** 六维属性（队友侧面板产出，房主信任；技能伤害计算走 `calculateSkillDamage` 需要） */
  stats: { str: number; dex: number; con: number; int: number; wis: number; cha: number };
  hp: number;
  maxHp: number;
  mana: number;
  maxMana: number;
  physicalAttack: number;
  magicAttack: number;
  physicalDefense: number;
  magicDefense: number;
  /** 先攻速度（由队友侧 dex 面板换算） */
  speed: number;
  /** 暴击率（百分比，如 5 表示 5%） */
  critChance: number;
  /** 闪避率（百分比） */
  dodgeChance: number;
  /** 可用技能 id 白名单（房主按此裁决技能意图） */
  skillIds: string[];
  alive: boolean;
}

/**
 * 远控敌方战斗单位（N5 PvP：客侧玩家在房主引擎里的化身）
 *
 * 化身的**实体**是一个普通 `EnemyInstance`（由 `net/netAvatar.ts` 依对手面板构造，
 * 存于 enemy store 缓存），本记录只承载「它由某个对等方远程控制」这件事：
 * 先攻序轮到它时，引擎不做 AI 判定，而是发 `GameEvents.NET_ENEMY_TURN` 等远程意图。
 *
 * 为什么不把这个开关做成 `EnemyInstance` 上的字段或 `aiStrategy` 的一个取值：
 * - `aiStrategy` 是面向怪物配置表 / admin 下拉的**数据枚举**，怪物被配成 manual
 *   会让单机战斗永久挂起（没有人在网络另一端行动）；
 * - 运行时标记会随 `enemiesCache` 跨战斗残留成脏标记；
 * - 与 `partyUnits` 同构的「空集合 = 非对战」判据可保证不联机时引擎逐帧零变化。
 *
 * 法力：敌方侧没有资源体系（`EnemyInstance` 无 mana 字段），故由本记录自持，
 * 释放技能时由 `useRemoteEnemyAction` 校验并扣减。
 */
export interface CombatRemoteEnemyUnit {
  /** 化身敌人实例 ID（形如 `net-avatar:<peerId>`） */
  enemyId: string;
  /** 对等标识 */
  peerId: string;
  /** 当前法力 */
  mana: number;
  /** 法力上限 */
  maxMana: number;
}

/** 远控敌方单位的行动意图（与队友意图同形，复用同一联合，不另造第二套） */
export type CombatRemoteEnemyIntent = CombatPartyIntent;

/**
 * 客侧宠物战斗单位（N6 PvP：客侧猎人/术士宠物并入房主引擎）
 *
 * 客侧宠物的**实体**同样是一个敌方侧 `EnemyInstance`（由 net 侧按房主复算的
 * 宠物实例构造），但它不是「等远控意图」的单位：宠物在单机里就是 AI 自动单位，
 * 因此轮到它时由房主引擎按宠物 AI 代走（`useRemotePetAction`），与化身的
 * 「发 `NET_ENEMY_TURN` 等网络意图」路径不同。
 *
 * HP 的**唯一权威在敌人实例**（这样玩家点选、AOE、快照投影、死亡清理全部
 * 免费复用敌人链路）；本记录的 `instance` 只承载技能/冷却/持续这些宠物专有状态，
 * 其 `instance.hp` 不参与结算。
 *
 * 主人侧数值（攻强继承、天赋倍率）全部由房主按面板复算结果预派生存于此，
 * 执行层不再回查任何 store / talents 模块。形态倍率恒 1（宠物主人只可能是
 * 猎人/术士，没有德鲁伊形态）。
 *
 * 生命周期：召唤成功时注入、阵亡/持续耗尽时摘除；重召冷却按 `peerId`
 * 记在战斗状态的同名冷却表里（摘除记录后冷却仍需存活）。
 */
export interface CombatRemotePetUnit {
  /** 宠物敌人实例 ID（形如 `net-pet:<peerId>`，一位客侧玩家至多一只存活宠） */
  enemyId: string;
  /** 宠物主人的对等标识 */
  peerId: string;
  /** 宠物主人化身的敌人实例 ID（`owner` 类附带效果挂它的效果容器） */
  avatarEnemyId: string;
  /** 宠物类型 ID */
  petId: PetType;
  /** 宠物所有者职业（伤害类型 / 日志口径分流用） */
  owner: PetOwner;
  /** 宠物运行时实例（技能/冷却/持续；hp 以敌人实例为准，本字段 hp 不参与结算） */
  instance: PetInstance;
  /** 主人攻强继承加成（房主按复算面板预派生，`calculatePetOwnerAttackBonus` 口径） */
  attackBonus: number;
  /** 伤害类型（`getPetDamageType` 口径：hunter=physical / warlock=magical） */
  damageType: 'physical' | 'magical';
  /** 宠物天赋伤害倍率原值（执行时再钳 `TALENT_PET_DAMAGE_MULTIPLIER_MAX`） */
  petDamageMultiplier: number;
  /**
   * 阵营向（N6 收尾：协作客侧宠物并入）：`hostile` 主人是敌方侧化身（对战，缺省）、
   * `friendly` 主人是玩家侧队友（协作）。决定执行方向（打玩家侧还是打敌人）、
   * 玩家侧目标守卫与快照归属渲染；缺省 = hostile，旧构造逐字不变。
   */
  side?: 'hostile' | 'friendly';
  /** 主人昵称（协作播报名回落：协作主人不在敌库，名查不到时用此字段） */
  ownerName?: string;
}

