/**
 * @fileoverview 事件总线模块类型定义
 * @description 定义游戏事件系统的所有类型、接口和枚举。
 *              本文件是 bus 模块的类型基石，GameEvents 枚举和 GameEventPayloadMap 接口
 *              共同构成事件总线的类型安全防线。
 * @module bus
 */

import type { QuestDefinition } from '../quest/types';
import type { Skill } from '../skill/types';
import type { AreaLootPool } from '../exploration/types';
import type { AudioSettings } from '../audio/types';

// ============================================================================
// 基础类型
// ============================================================================

/**
 * 事件回调函数类型
 *
 * 内部存储使用的通用回调签名，采用 `unknown[]` 以保证异构回调数组的灵活兼容，
 * 同时保留类型安全（访问参数时需 typeof 收窄）。公共 API 层（`on` / `off` /
 * `once` 等）通过泛型提供更精确的类型约束，此处仅作为内部容器的存储单元。
 *
 * @see EventBus.on 注册监听器时使用具体的事件载荷类型
 * @see EventBus.emit 触发事件时通过 GameEventPayloadMap 确保类型匹配
 */
export type EventCallback = (...args: unknown[]) => void;

// ============================================================================
// 枚举类型
// ============================================================================

/**
 * 游戏事件枚举
 *
 * 定义所有游戏事件名称常量，按功能模块分组管理。
 * 每个枚举值均为 `keyof GameEventPayloadMap` 的必要组成部分，
 * 确保 emit/on 双方使用同一套事件名。
 *
 * 分组说明：
 * - 角色：角色创建、删除、登出、升级、死亡、复活
 * - 战斗：战斗起止、回合切换、伤害/治疗/暴击/闪避
 * - 探索：探索启停、格子触发、战斗/营地/物品/陷阱/随机事件
 * - 商店：商店开关、交易记录
 * - 任务：任务面板、接受、完成、奖励
 * - 技能：技能学习、技能施放
 * - UI：面板开关、点击事件、确认弹窗
 * - 物品：物品掉落
 * - 音频：音频设置变更通知
 * - 存档：数据导出、数据导入
 * - 联机：对等上下线、房间状态、远程快照与结算
 *
 * @see GameEventPayloadMap 每个事件的载荷类型定义
 * @see EventBus.emit 触发事件时以此枚举值为 key 索引载荷类型
 */
export enum GameEvents {
  // ==================== 角色 ====================
  CHARACTER_CREATED = 'character_created',
  CHARACTER_DELETED = 'character_deleted',
  CHARACTER_LOGOUT = 'character_logout',
  CHARACTER_LEVEL_UP = 'character_level_up',
  CHARACTER_DEATH = 'character_death',
  CHARACTER_RESURRECTED = 'character_resurrected',

  // ==================== 战斗 ====================
  COMBAT_START = 'combat_start',
  COMBAT_END = 'combat_end',
  /**
   * 战斗结果最终盖章（P21-033）
   *
   * 与 `COMBAT_END` 的区别：`COMBAT_END` 在结算链中段发出（exploration / audio 等下游
   * 需要尽早回写格子与切 BGM），而 `combatResult` 自首次置位起还会经历
   * `cleanup()` 清空 → 结果与经验/金币/战利品回填两次变化。展示侧的**排程类副作用**
   * （结果弹窗自动关闭倒计时）必须挂在"结果已最终定型"这个信号上，而不是挂在
   * `combatResult` 的首次置位上：否则倒计时在奖励入账、掉落、落库尚未完成时就开始跑，
   * 慢设备上弹窗会在结算尾部还没写完时就自行关闭。
   */
  COMBAT_RESULT_FINALIZED = 'combat_result_finalized',
  COMBAT_PLAYER_TURN = 'combat_player_turn',
  COMBAT_ENEMY_TURN = 'combat_enemy_turn',
  COMBAT_DEAL_DAMAGE = 'combat_deal_damage',
  COMBAT_CAST_HEAL = 'combat_cast_heal',
  COMBAT_CRITICAL_HIT = 'combat_critical_hit',
  COMBAT_DODGE = 'combat_dodge',
  // P20-024：伤害被无敌/护盾完全归零（或护盾吃掉一部分）的信号，供特效层出「免疫 / 吸收 N」飘字。
  // 单一发射点是 useBossMechanics.applyBossDefenseMechanics，天然覆盖普攻/技能/AOE/物品/宠物五条路径。
  COMBAT_DAMAGE_BLOCKED = 'combat_damage_blocked',

  // ==================== 宠物（P3-3 演出反馈） ====================
  PET_SUMMONED = 'pet_summoned',
  PET_DIED = 'pet_died',
  PET_RESUMMON_READY = 'pet_resummon_ready',

  // ==================== 探索 ====================
  EXPLORATION_START = 'exploration_start',
  EXPLORATION_END = 'exploration_end',
  EXPLORATION_CELL_EXPLORED = 'exploration_cell_explored',
  EXPLORATION_BATTLE_TRIGGERED = 'exploration_battle_triggered',
  EXPLORATION_CAMP_USED = 'exploration_camp_used',
  EXPLORATION_ITEM_FOUND = 'exploration_item_found',
  EXPLORATION_TRAP_TRIGGERED = 'exploration_trap_triggered',
  EXPLORATION_RANDOM_EVENT = 'exploration_random_event',

  // ==================== 区域 ====================
  ZONE_ENTERED = 'zone_entered',

  // ==================== 商店 ====================
  SHOP_OPENED = 'shop_opened',
  SHOP_TRANSACTION = 'shop_transaction',
  SHOP_CLOSED = 'shop_closed',

  // ==================== 任务 ====================
  QUEST_BOARD_OPENED = 'quest_board_opened',
  QUEST_ACCEPTED = 'quest_accepted',
  QUEST_COMPLETED = 'quest_completed',
  QUEST_REWARDED = 'quest_rewarded',

  // ==================== 技能 ====================
  SKILL_LEARNED = 'skill_learned',
  SKILL_CAST = 'skill_cast',

  // ==================== 游戏数据 ====================
  GAME_DATA_UPDATED = 'game_data_updated',

  // ==================== 日志 ====================
  LOG_ENTRY_ADDED = 'log_entry_added',

  // ==================== UI ====================
  UI_PANEL_OPENED = 'ui_panel_opened',
  UI_PANEL_CLOSED = 'ui_panel_closed',
  UI_CLICK = 'ui_click',
  /**
   * 请求打开战斗遮罩（P21-029）
   *
   * 战斗遮罩（`showCombat`）的唯一权威持有者是 `useGameActions`（GameMain 侧），
   * 探索触发走的是它的 UI 回调，因此此前没有任何入口能让「别的入口开起来的战斗」
   * 显示出来。控制台 `spawn` 直接调 `combatStore.startCombat()` 便落入这个盲区：
   * 战斗状态机已进入 `fighting`、敌人回合定时器照常跑，屏幕上却没有战斗界面，
   * 玩家只能靠 `win` / `flee` 盲打收尾。本事件把「请展示战斗界面」这一 UI 意图
   * 收成一个公开入口，任何绕过探索流程的开战路径都必须 emit 它。
   */
  UI_REQUEST_COMBAT_OVERLAY = 'ui_request_combat_overlay',
  CONFIRM_CONFIRMED = 'confirm_confirmed',
  CONFIRM_CANCELED = 'confirm_canceled',

  // ==================== 物品 ====================
  ITEM_DROPPED = 'item_dropped',
  /** C3：附魔完成（成功/失败均已扣凭据，payload 标明） */
  ENCHANT_COMPLETED = 'enchant_completed',
  /** C3：分解完成 */
  DECONSTRUCT_COMPLETED = 'deconstruct_completed',
  /**
   * 背包已满提示（P2-42：替代 Store/Composable 中直接调用 useToast 的副作用）
   * 由战斗掉落、商店购买等场景发射，UI 层监听后显示 toast 提示
   */
  INVENTORY_FULL = 'inventory_full',

  // ==================== 战斗补充 ====================
  COMBAT_SKIP_TURN = 'combat_skip_turn',
  COMBAT_BOSS_INTRO = 'combat_boss_intro',
  COMBAT_BOSS_PHASE = 'combat_boss_phase',

  // ==================== 联机（N0 骨架 / N1 战斗协作） ====================
  /**
   * 对端上线（首次收到该成员的握手确认并完成建链）
   * 载荷最小信号：成员详情由 UI 自行查 `roomStore.members`
   */
  NET_PEER_CONNECTED = 'net_peer_connected',
  /** 对端离线（主动离房或心跳超时） */
  NET_PEER_LEFT = 'net_peer_left',
  /** 房间状态机变化（阶段 / 人数），UI 据此刷新联机面板 */
  NET_ROOM_STATE = 'net_room_state',
  /** 收到队友聊天消息（文本本体在 mirrorStore / roomStore 的聊天区，不进载荷） */
  NET_CHAT = 'net_chat',
  /** 意图被房主拒绝（回合归属 / 规则 / 成员校验不通过） */
  NET_INTENT_REJECTED = 'net_intent_rejected',
  /** 远程战斗快照刷新（队友侧只读镜像有新数据） */
  NET_COMBAT_SNAPSHOT = 'net_combat_snapshot',
  /** 队友侧收到战斗结算并已尝试落本地账（结果与是否到账由 store 透出） */
  NET_SETTLEMENT_APPLIED = 'net_settlement_applied',
  /** 队友侧收到共享网格的格子归属结果（是否本人触发由载荷给出，明细走 store） */
  NET_CELL_OUTCOME = 'net_cell_outcome',
  /** 队友侧战利品未全额入包（背包余量不足，未入包部分 v1 不折现） */
  NET_OUTCOME_PARTIAL = 'net_outcome_partial',
  /** 联机层错误（连接码无效 / 版本不符 / 链路断开），载荷仅带错误码，文案走 net 模块单源表 */
  NET_ERROR = 'net_error',
  /**
   * 轮到联机队友行动（房主侧战斗引擎 → net 房主运行时）
   *
   * 与其余 NET_* 不同，本事件方向是 **combat → net**：战斗模块不能反向依赖 net
   * （依赖方向上→下），因此按 code_rule「跨模块业务通知例外」只发最小信号
   * `{ unitId }`，意图收集与回合超时代打全部由 net 侧自行完成。
   */
  NET_PARTY_TURN = 'net_party_turn',
  /**
   * 轮到「远控敌方单位」行动（房主侧战斗引擎 → net 房主运行时，N5 PvP）
   *
   * 方向与 NET_PARTY_TURN 同为 **combat → net**：对战模式下客侧玩家在房主引擎里
   * 是一个敌方侧化身单位，轮到它时引擎不做 AI 判定，只发本最小信号 `{ unitId }`，
   * 由 net 侧收集远程意图 / 回合超时按防御代打后回执推进。
   */
  NET_ENEMY_TURN = 'net_enemy_turn',

  // ==================== 音频 ====================
  /**
   * 音频设置变更（P15-960）
   * 由 audioStore.updateSettings 在 gameSettings 写入后发布，
   * audioService 监听后立即应用音量，无需刷新页面
   */
  AUDIO_SETTINGS_CHANGED = 'audio_settings_changed',

  // ==================== 存档 ====================
  DATA_EXPORTED = 'data_exported',
  DATA_IMPORTED = 'data_imported'
}

// ============================================================================
// 核心映射接口
// ============================================================================

/**
 * 事件参数类型映射接口
 *
 * 为每个 GameEvents 枚举值定义对应的 payload 类型，是事件总线类型安全的核心。
 * emit/on 双方通过 `K extends keyof GameEventPayloadMap` 泛型约束，
 * 确保事件名与载荷类型在编译期严格匹配。
 *
 * 约定：
 * - 无需载荷的事件使用 `null`（如 COMBAT_PLAYER_TURN）
 * - 载荷遵循"最小信号"口径（P17-029）：只携带标识与展示用原始值
 *   （如 `{ enemyId, enemyName }`），不携带完整业务对象；
 *   存量的 `QuestDefinition`/`Skill` 对象载荷为审计保留（P3 BIZ-8），新增事件勿效仿
 * - 可选字段使用 `?` 标记（如 `goldGained?`）
 *
 * @see EventBus.emit 泛型参数 `K` 约束源
 * @see EventBus.on 泛型参数 `K` 约束源
 */
export interface GameEventPayloadMap {
  [GameEvents.CHARACTER_CREATED]: { characterId: string; name: string };
  [GameEvents.CHARACTER_DELETED]: { characterId: string };
  [GameEvents.CHARACTER_LOGOUT]: null;
  [GameEvents.CHARACTER_LEVEL_UP]: { oldLevel: number; newLevel: number };
  [GameEvents.CHARACTER_DEATH]: { cause: string };
  [GameEvents.CHARACTER_RESURRECTED]: { newHp: number; newMp: number };
  // P17-029：载荷瘦身——原 { enemy: EnemyInstance } 完整业务对象超出最小信号口径，
  // 消费方仅音频（不读载荷），只保留首敌标识与展示名称
  [GameEvents.COMBAT_START]: { enemyId: string; enemyName: string };
  // P3-177：精简为最小信号 { result }，跨界模块业务通知仅含必要信息
  [GameEvents.COMBAT_END]: { result: string };
  /** 战斗结果最终盖章（P21-033），载荷与 COMBAT_END 同为最小信号 */
  [GameEvents.COMBAT_RESULT_FINALIZED]: { result: string };
  [GameEvents.COMBAT_PLAYER_TURN]: null;
  [GameEvents.COMBAT_ENEMY_TURN]: null;
  // P20-021：actorType 增补 'pet' 并加 enemyId / isCrit —— 宠物造成的伤害需要与玩家/敌人同口径
  // 把震动、飘字、粒子定位到具体敌人卡（此前宠物非暴击不发任何事件，暴击事件又缺 enemyId）
  // P21-022：absorbed 为本次被护盾吸收的量（仅敌人→玩家路径下发），
  // 供特效层在 amount 归零时给出「吸收 N / 免疫」原因，而不是飘「-0」
  [GameEvents.COMBAT_DEAL_DAMAGE]: { amount: number; damageType: 'physical' | 'magic'; targetName: string; actorType?: 'player' | 'enemy' | 'pet'; enemyId?: string; isCrit?: boolean; absorbed?: number };
  [GameEvents.COMBAT_CAST_HEAL]: { amount: number; healType: 'health' | 'mana' | 'buff' | 'debuff'; targetName: string };
  [GameEvents.COMBAT_CRITICAL_HIT]: { amount: number; damageType: 'physical' | 'magic'; targetName: string; actorType: 'player' | 'enemy' | 'pet' };
  // P3-3：宠物演出反馈信号（召唤/阵亡/可重新召唤）
  [GameEvents.PET_SUMMONED]: { name: string };
  [GameEvents.PET_DIED]: { name: string };
  [GameEvents.PET_RESUMMON_READY]: null;
  [GameEvents.COMBAT_DODGE]: { attackerName: string; dodgerName: string; dodgerType: 'player' | 'enemy' };
  // P20-024：reason='immune' 表示无敌完全免疫（amount 为被免疫的原伤害），
  // reason='absorb' 表示护盾吸收（amount 为被吸收的量，可能只是原伤害的一部分）。
  [GameEvents.COMBAT_DAMAGE_BLOCKED]: { enemyId: string; enemyName: string; reason: 'immune' | 'absorb'; amount: number };
  [GameEvents.EXPLORATION_START]: { characterId: string | null; areaId?: string };
  [GameEvents.EXPLORATION_END]: { characterId: string | null };
  [GameEvents.EXPLORATION_CELL_EXPLORED]: { characterId: string | null; x: number; y: number; cellType?: string; interactionId?: string };
  [GameEvents.EXPLORATION_BATTLE_TRIGGERED]: { characterId: string | null; eventData: { monsterId: string; areaLevel: number; lootPool?: AreaLootPool | null } };
  [GameEvents.EXPLORATION_CAMP_USED]: { characterId: string | null };
  [GameEvents.EXPLORATION_ITEM_FOUND]: { characterId: string | null; itemId: string; count: number; itemName?: string };
  [GameEvents.EXPLORATION_TRAP_TRIGGERED]: { characterId: string | null; damage: number; trapType?: string };
  [GameEvents.EXPLORATION_RANDOM_EVENT]: { characterId: string | null; message: string; icon: string };
  // P17-029：载荷瘦身——原 { locationId, location: LocationData } 不再携带完整
  // 地点对象（P3 BIZ-7 预留的"区域名称提示"改由 locationName 最小信号承载）
  [GameEvents.ZONE_ENTERED]: { locationId: string; locationName: string };
  [GameEvents.SHOP_OPENED]: { characterId?: string; shopId: string };
  [GameEvents.SHOP_CLOSED]: { shopId?: string };
  [GameEvents.SHOP_TRANSACTION]: { shopId?: string; itemId: string; quantity?: number; totalPrice?: number; sellPrice?: number };
  [GameEvents.QUEST_BOARD_OPENED]: { characterId?: string; boardId: string };
  [GameEvents.QUEST_ACCEPTED]: { questId: string; definition: QuestDefinition };
  // P17-029：载荷瘦身——完成事件只保留标识与展示标题；ACCEPTED/REWARDED 的
  // 完整定义对象按 P3 BIZ-8 审计决定保留
  [GameEvents.QUEST_COMPLETED]: { questId: string; questTitle: string };
  [GameEvents.QUEST_REWARDED]: { questId: string; definition: QuestDefinition };
  // P17-029：载荷瘦身——原 { skill: Skill } 只保留标识与展示名称（SKILL_CAST 保留对象载荷）
  [GameEvents.SKILL_LEARNED]: { skillId: string; skillName: string };
  [GameEvents.SKILL_CAST]: { skill: Skill; success: boolean };
  [GameEvents.GAME_DATA_UPDATED]: { type: string; action: string; id: string };
  [GameEvents.LOG_ENTRY_ADDED]: { type: string; message: string; icon?: string };
  [GameEvents.UI_PANEL_OPENED]: { panel: string };
  [GameEvents.UI_PANEL_CLOSED]: { panel: string };
  [GameEvents.CONFIRM_CONFIRMED]: { action: string };
  [GameEvents.CONFIRM_CANCELED]: { action: string };
  [GameEvents.ITEM_DROPPED]: { itemId: string };
  [GameEvents.ENCHANT_COMPLETED]: {
    characterId: string;
    itemId: string;
    defId: string;
    success: boolean;
    goldCost: number;
    credentialItemId: string;
  };
  [GameEvents.DECONSTRUCT_COMPLETED]: {
    characterId: string;
    itemId: string;
    yields: Array<{ itemId: string; count: number }>;
    lostEnchantDefId?: string;
  };
  /**
   * 背包已满提示（P2-42）
   * - itemName：物品名称（用于 toast 显示）
   * - actualAmount：实际获得数量
   * - expectedAmount：预期获得数量
   */
  [GameEvents.INVENTORY_FULL]: { itemName: string; actualAmount: number; expectedAmount: number };
  [GameEvents.COMBAT_SKIP_TURN]: null;
  [GameEvents.COMBAT_BOSS_INTRO]: { enemyId: string; enemyName: string; icon: string; effect: string; lines: string[]; duration: number };
  [GameEvents.COMBAT_BOSS_PHASE]: { enemyId: string; enemyName: string; phaseName: string; effect: string };
  // ==================== 联机（全部最小信号，详情由 UI 查 net store） ====================
  [GameEvents.NET_PEER_CONNECTED]: { peerId: string };
  [GameEvents.NET_PEER_LEFT]: { peerId: string; reason: string };
  [GameEvents.NET_ROOM_STATE]: { phase: string; memberCount: number };
  [GameEvents.NET_CHAT]: { peerId: string; nick: string };
  [GameEvents.NET_INTENT_REJECTED]: { code: string };
  [GameEvents.NET_COMBAT_SNAPSHOT]: { turnCount: number };
  [GameEvents.NET_SETTLEMENT_APPLIED]: { result: string; persisted: boolean };
  [GameEvents.NET_CELL_OUTCOME]: { cellType: string; owned: boolean };
  [GameEvents.NET_OUTCOME_PARTIAL]: { itemName: string; added: number; expected: number };
  [GameEvents.NET_ERROR]: { code: string };
  [GameEvents.NET_PARTY_TURN]: { unitId: string };
  [GameEvents.NET_ENEMY_TURN]: { unitId: string };
  /**
   * 音频设置变更（P15-960）
   * - patch：本次变更的音频设置片段（音量服务以 store 最新值为准，patch 供订阅方参考/断言）
   */
  [GameEvents.AUDIO_SETTINGS_CHANGED]: { patch: Partial<AudioSettings> };
  [GameEvents.DATA_EXPORTED]: null;
  [GameEvents.DATA_IMPORTED]: null;
  [GameEvents.UI_CLICK]: { source: string };
  /** 请求打开战斗遮罩：source 记录开战入口（console_spawn 等），便于埋点与排障（P21-029） */
  [GameEvents.UI_REQUEST_COMBAT_OVERLAY]: { source: string };
}

// ============================================================================
// 事件总线接口
// ============================================================================

/**
 * 事件总线接口
 *
 * 定义了事件总线的完整公共契约，所有订阅/发布操作均通过此接口约束。
 * EventBus 类实现此接口，eventBus 单例以此接口类型对外暴露。
 *
 * 类型安全设计：
 * - 所有事件操作（on / off / emit / once / onGroup）通过 `K extends keyof GameEventPayloadMap`
 *   泛型约束，确保事件名与载荷类型在编译期严格匹配
 * - `clearGroup` / `clearAll` / `removeEvent` 为无泛型的批量操作
 *
 * @see EventBus 实现类
 * @see eventBus 全局单例实例
 */
export interface IEventBus {
  /** 注册事件监听器 */
  on<K extends keyof GameEventPayloadMap>(event: K, callback: (data: GameEventPayloadMap[K]) => void): void;

  /** 取消事件监听器 */
  off<K extends keyof GameEventPayloadMap>(event: K, callback: (data: GameEventPayloadMap[K]) => void): void;

  /** 触发事件 */
  emit<K extends keyof GameEventPayloadMap>(event: K, data: GameEventPayloadMap[K]): void;

  /** 注册一次性事件监听器（触发后自动取消） */
  once<K extends keyof GameEventPayloadMap>(event: K, callback: (data: GameEventPayloadMap[K]) => void): void;

  /** 按分组注册事件监听器 */
  onGroup<K extends keyof GameEventPayloadMap>(groupName: string, event: K, callback: (data: GameEventPayloadMap[K]) => void): void;

  /** 清除指定分组的所有事件监听器 */
  clearGroup(groupName: string): void;

  /** 清除所有事件监听器 */
  clearAll(): void;

  /** 移除指定事件的所有监听器 */
  removeEvent(event: string): void;
}

// ============================================================================
// 内部存储接口
// ============================================================================

/**
 * 事件监听器映射接口
 *
 * EventBus 内部存储结构，以事件名为 key 索引回调函数数组。
 * key 为 `string` 而非 `keyof GameEventPayloadMap`，是因为公共 API 层已提供编译期约束，
 * 内部存储使用宽泛类型可保持代码简洁，避免大量类型断言。
 *
 * @property {string} event - 事件名称（对应 GameEvents 枚举值或其字符串形式）
 * @property {EventCallback[]} callbacks - 该事件的所有回调函数数组
 *
 * @see EventBus.listeners 使用此接口存储运行时监听器
 */
export interface EventListeners {
  [event: string]: EventCallback[];
}

/**
 * 事件监听器分组记录接口
 *
 * EventBus 内部分组管理结构，以分组名为 key 索引该组内注册的所有 {事件, 回调} 对。
 * 通过 `onGroup` 注册、`clearGroup` 批量清理，便于模块级的生命周期管理。
 *
 * @property {string} groupName - 分组名称（如 store 名称）
 * @property {Array} entries - 该分组下的所有 {event, callback} 记录
 * @property {string} entries.event - 事件名称
 * @property {EventCallback} entries.callback - 回调函数引用（与 listeners 中的引用一致）
 *
 * @see EventBus.groups 使用此接口存储分组记录
 * @see EventBus.onGroup 向分组注册监听器
 * @see EventBus.clearGroup 批量清除分组监听器
 */
export interface GroupListeners {
  [groupName: string]: Array<{ event: string; callback: EventCallback }>;
}
