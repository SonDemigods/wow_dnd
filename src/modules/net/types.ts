/**
 * @fileoverview 联机模块类型定义（协议 v1）
 * @description 定义点对点联机的报文信封、连接码载荷、角色快照、战斗意图/快照/结算
 *              以及错误码。本文件是 net 模块的类型基石，被 protocol / transport /
 *              roomStore / runtime 共同引用。
 *
 *              设计口径（见 doc/plans/2026-11-25-ip-multiplayer-design.md）：
 *              - 房主权威：数值只在房主侧计算，队友只发意图、收事件流与快照
 *              - 报文与 EventBus 解耦：EventBus 载荷仍是「最小信号」，业务数据走本文件定义的报文
 *              - 全部报文带版本字段，跨版本一律显式拒绝
 * @module net
 */

// ============================================================================
// 协议常量
// ============================================================================

/**
 * 协议版本：报文字段发生不兼容变更时必须递增，握手期双端比对
 *
 * v2（N6）：快照新增原始构建数据 `build`、意图新增 `surrender`、
 *           `turnTimeoutMs` 非法值兜底从 0 改为默认时限。
 */
export const NET_PROTOCOL_VERSION = 2;

/** 单房间最大成员数（含房主），v1 固定 4 */
export const NET_MAX_MEMBERS = 4;

/**
 * 对战房间最大成员数（含房主），固定 2
 *
 * 对战是「房主 + 对手」的一对一对局：客侧玩家在房主引擎里只有一个化身单位，
 * 第三人加入既没有位置也没有语义（谁打谁？），因此握手期直接拒入。
 * **观战席位另计**（`NET_MAX_SPECTATORS`，N6 余项）：观战者不占战斗容量，
 * 第三人以观战身份可入，普通身份仍按本常量拒。
 */
export const NET_PVP_MAX_MEMBERS = 2;

/**
 * 观战席位上限（N6 余项，两种房型共用）
 *
 * 观战者是只读成员：不进战斗、不算人数、不参与结算，只实时收快照与日志镜像。
 * 上限的意义是防「围观把房主的下行与 WebRTC 链路撑爆」（星型拓扑每条链路都是
 * 房主侧一份连接），不是玩法位——普通成员容量（coop 4 / pvp 2）不因它变化。
 */
export const NET_MAX_SPECTATORS = 2;

/**
 * 对战模式固定禁用消耗品（引擎敌方侧没有背包 / 物品系统，实现成本与作弊面都大）
 *
 * 宠物**不在禁用之列**：宠物是猎人 / 术士专属机制，不是人人都有的收益，
 * 因此对战不必为此削平职业差异。N6 余项起双端对称：客侧宠物经 `summon` 意图
 * 进入房主引擎（数值由房主按 `build.pet` 复算自建），与房主宠物同一 AI 口径。
 */
export const NET_PVP_CONSUMABLES_DISABLED = true;

/** 对战化身单位的敌人实例 ID 前缀（便于日志一眼识别，且不与怪物模板 id 相撞） */
export const NET_AVATAR_UNIT_PREFIX = 'net-avatar:';

/**
 * 客侧宠物敌人单位 ID 前缀（N6 余项）
 *
 * 与化身前缀同构（前缀 + peerId 确定性生成），是客侧视角判定的第二锚点：
 * 宠物日志的 `actorId` 与快照条目的 `pet.ownerPeerId` 都指向该 ID 的构造结果，
 * 因此客侧「我的宠物」归类不解析任何中文文案（与化身锚点同一设计约束）。
 */
export const NET_PET_UNIT_PREFIX = 'net-pet:';

/** 心跳发送间隔（毫秒） */
export const NET_HEARTBEAT_INTERVAL_MS = 2000;

/**
 * 判定掉线所需的连续心跳缺失次数
 *
 * 阈值按「次数 × 间隔」表达而不是写死毫秒：`ctl` 是有序可靠通道，真丢一次心跳
 * 只会延后一帧，因此单次网络抖动（几十毫秒级）绝不该被判掉线；连续 5 拍（10 秒）
 * 全静默才认为链路断了。调这个常量即可整体调灵敏度，超时与裁撤会同步跟随。
 */
export const NET_PEER_MISSED_BEATS = 5;

/** 掉线成员从成员表清除所需的连续心跳缺失次数（= 3 倍掉线阈值，留出重连窗口） */
export const NET_PEER_EVICT_BEATS = NET_PEER_MISSED_BEATS * 3;

/** 判定成员掉线的静默时长（毫秒） */
export const NET_PEER_TIMEOUT_MS = NET_HEARTBEAT_INTERVAL_MS * NET_PEER_MISSED_BEATS;

/** 掉线成员从成员表清除的静默时长（毫秒） */
export const NET_PEER_EVICT_MS = NET_HEARTBEAT_INTERVAL_MS * NET_PEER_EVICT_BEATS;

/** 默认 STUN（无任何自建中继时的公网直连兜底；玩家可在联机面板「高级」区改） */
export const NET_DEFAULT_STUN = 'stun:stun.l.google.com:19302';

/** 队友回合超时（毫秒），超时按「防御」自动代打 */
export const NET_PARTY_TURN_TIMEOUT_MS = 30000;

// ============================================================================
// 基础枚举 / 字面量联合
// ============================================================================

/**
 * 传输通道
 *
 * - `ctl`：有序可靠，承载会话控制与低频状态（握手、心跳、意图、结算）
 * - `snap`：可靠但可跳序，承载回合快照（晚到成员以最新快照追平）
 */
export type NetChannel = 'ctl' | 'snap';

/** 房间类型：协作副本 / 对战（v1 仅 coop 参与玩法，pvp 仅参与协商与拒绝路径） */
export type NetRoomMode = 'coop' | 'pvp';

/**
 * 房间状态机
 *
 * `idle → hosting | joining → lobby → dungeon → closing → idle`
 * v1 中 `dungeon` 表示「已进入联机玩法区段」（含战斗与等待战斗），网格协作归 N2。
 */
export type NetRoomPhase = 'idle' | 'hosting' | 'joining' | 'lobby' | 'dungeon' | 'closing';

/** 单条对等连接的状态（直接映射 RTCPeerConnection/回环传输的可观测子集） */
export type NetConnectionState = 'connecting' | 'connected' | 'disconnected' | 'closed';

/** 报文类型 */
export type NetMessageKind =
  | 'hello'
  | 'hello_ack'
  | 'heartbeat'
  | 'bye'
  | 'intent'
  | 'intent_reject'
  | 'chat'
  | 'combat_log'
  | 'combat_snapshot'
  | 'combat_settlement'
  | 'room_state'
  | 'explore_intent'
  | 'explore_state'
  | 'explore_delta'
  | 'explore_event'
  | 'duel_start'
  | 'duel_result';

/** 连接码方向：房主出offer / 访客回应答 */
export type NetConnectCodeKind = 'offer' | 'answer';

/**
 * 战斗意图类型（v1 支持面，消耗品与治疗型技能不在 v1 队友可用范围内）
 *
 * `summon`（N6 余项落地对战、N6 收尾放行协作）：客侧召唤职业（猎人/术士）召唤宠物，
 * 占该玩家一个回合，与单机 `summonPet` 对称；宠物随后是**房主引擎里的 AI 自动单位**，
 * 客侧不下达宠物行动意图。两种房型只差进攻方向（对战宠打房主玩家侧、
 * 协作宠打敌人），协议字段与门禁次序完全同一套。
 */
export type NetCombatIntentKind = 'attack' | 'skill' | 'defend' | 'skip' | 'summon';

/** 战斗结果（与 combat 模块 CombatResult 的联机子集对齐） */
export type NetCombatOutcome = 'victory' | 'defeat' | 'draw' | 'fled';

// ============================================================================
// 错误码
// ============================================================================

/** 联机错误码 */
export type NetErrorCode =
  | 'bad_base64'
  | 'bad_json'
  | 'bad_payload'
  | 'unsupported_version'
  | 'mode_mismatch'
  | 'room_mismatch'
  | 'room_full'
  | 'duplicate_peer'
  | 'not_member'
  | 'not_your_turn'
  | 'illegal_intent'
  | 'panel_mismatch'
  | 'not_in_dungeon'
  | 'pvp_room_full'
  | 'spectator_full'
  | 'read_only'
  | 'peer_gone'
  | 'transport_closed';

/** 错误码 → 中文文案（面向玩家的唯一文案出口，禁止各处手写副本） */
export const NET_ERROR_MESSAGES: Record<NetErrorCode, string> = {
  bad_base64: '连接码格式不正确，请完整复制后重试',
  bad_json: '连接码内容已损坏，请重新生成',
  bad_payload: '连接码缺少必要字段，双方需使用相同版本',
  unsupported_version: '双方版本不一致，请统一为同一构建后再连接',
  mode_mismatch: '房间类型不匹配，本邀请不适用于当前房间',
  room_mismatch: '这不是本房间的邀请码',
  room_full: '房间人数已满',
  duplicate_peer: '该访客已在房间内，请勿重复接受',
  not_member: '对方不是本房间成员，意图已丢弃',
  not_your_turn: '现在不是该单位的行动回合，意图已丢弃',
  illegal_intent: '该行动在当前规则下不被允许',
  panel_mismatch: '对手角色数据与本版本数据表不符，无法开始对战',
  not_in_dungeon: '房主当前不在副本中，操作已忽略',
  pvp_room_full: '对战房间只支持两人，无法再接受加入',
  spectator_full: '观战席位已满，稍后再试',
  read_only: '观战者不能参与战斗，请让位给选手',
  peer_gone: '对方连接已断开',
  transport_closed: '连接已关闭'
};

/** 判定结果：`ok` 为真时携带数据，否则携带错误码与中文文案 */
export type NetResult<T> = { ok: true; data: T } | { ok: false; code: NetErrorCode; message: string };

// ============================================================================
// 房间与角色
// ============================================================================

/** 房间规则位（房主在邀请码中声明，握手期双端确认） */
export interface NetRoomRules {
  /** 回合时限（毫秒），超时按防御代打 */
  turnTimeoutMs: number;
  /** 是否允许消耗品（v1 队友侧固定不生效，仅作为规则位透出） */
  allowConsumables: boolean;
  /** 等级带容差（推荐 ±N），0 表示不校验 */
  levelBand: number;
}

/** 房间规则默认值 */
export const NET_DEFAULT_RULES: NetRoomRules = {
  turnTimeoutMs: NET_PARTY_TURN_TIMEOUT_MS,
  allowConsumables: false,
  levelBand: 0
};

/** 六维属性（与 character 模块 Stats 的联机子集对齐） */
export interface NetStats {
  str: number;
  dex: number;
  con: number;
  int: number;
  wis: number;
  cha: number;
}

/** 面板属性（队友自行派生、房主信任并做区间校验） */
export interface NetAttributes {
  maxHp: number;
  maxMana: number;
  physicalAttack: number;
  physicalDefense: number;
  magicAttack: number;
  magicDefense: number;
  critChance: number;
  dodgeChance: number;
}

/**
 * 宠物养成线格式（N6 余项：客侧宠物并入对战）
 *
 * 只带上限能影响战斗数值的两项养成（等级与属性都由它们推导，见
 * `calculatePetAttributes` / `getPetLevel`）；经验值只驱动未来升级、不上战场，
 * 不过网。数值区间由房主校验（`bonusLevelCap` / 亲密度上下限）。
 */
export interface NetPetGrowthWire {
  petId: string;
  bonusLevel: number;
  affinity: number;
}

/**
 * 宠物构建数据（随 `NetCharacterBuild.pet` 上报，仅猎人/术士携带）
 *
 * 房主据此用纯函数 `createPetInstance` 复算宠物实例——与面板复算同一口径：
 * **只信可复算的输入，不吃客侧上报的结果数值**。
 */
export interface NetPetBuild {
  /** 已解锁宠物 id 列表（须全部归属该职业定义表，房主校验） */
  unlockedPets: string[];
  /** 养成明细（未出现的 petId 按零养成处理） */
  growth: NetPetGrowthWire[];
}

/**
 * 角色原始构建数据（N6 面板复算，设计稿 8.3）
 *
 * 对战房主要的是「可复算的输入」而非「派生的结果」：装备实例只存模板引用
 * （无随机 roll），词条数值固定在配置表里，因此房主凭同版本数据表能把面板
 * 重算一遍，封死「直接改面板数字」这条最廉价的作弊路径。
 * 协作房间同样携带（同一快照只维持一种形状），但房主只在对战开局消费。
 */
export interface NetCharacterBuild {
  raceId: string;
  classId: string;
  level: number;
  /** 药剂层（不可重置） */
  potionStats: NetStats;
  /** 升级分配层 */
  allocatedStats: NetStats;
  /** 声明的聚合加成层（装备/天赋/套装/坐骑/历史残留的合计，只能区间校验、无法逐层全等复算） */
  bonusStats: Partial<NetStats>;
  /** 装备槽位 → 模板 id 明细（空槽不列；模板不在本机配置表即拒入） */
  equipmentSlots: { slot: string; templateId: string }[];
  /** 坐骑 5 档选择（null 表示未选该档），经 `computeMountBonus` 复算坐骑层 */
  mountChoices: (string | null)[];
  /** 天赋分配：天赋 id → 已点层数 */
  talentAllocations: Record<string, number>;
  /** 宠物构建数据（N6 余项：非召唤职业省略；房主按区间校验后自建实例） */
  pet?: NetPetBuild;
}

/**
 * 角色快照（入房时提交）
 *
 * 房主据此把队友实体化为战斗内的 party 单位，**协作不重算面板**（信任自己角色的
 * 既有派生链产出），仅做显示区间校验；**对战走 `build` 复算**（设计稿 8.3）。
 */
export interface NetCharacterSnapshot {
  name: string;
  level: number;
  className: string;
  raceName: string;
  stats: NetStats;
  attributes: NetAttributes;
  /** 队友可用技能 id 列表，房主按此白名单裁决技能意图 */
  skillIds: string[];
  /**
   * 是否已选坐骑档位（N2：陷阱减伤判据）
   *
   * 房主替队友结算陷阱时要用「任一坐骑档位已选中」做减伤，而坐骑选择属角色存档字段，
   * 不整份透传，只透出这一个影响数值的布尔位。
   */
  mounted?: boolean;
  /**
   * 原始构建数据（N6 面板复算用；缺省时对战开局按「数据未就绪」拒开，协作不受影响）
   */
  build?: NetCharacterBuild;
}

/** 成员在线状态（房间广播用） */
export interface NetMemberWire {
  peerId: string;
  nick: string;
  isHost: boolean;
  character: NetCharacterSnapshot | null;
  /**
   * 房主视角的连接状态
   *
   * 星型拓扑下队友之间没有链路，队友无法自行观测队友的存活，只能靠房主下发的这一位
   * 还原成员灯；缺省（旧版本 / 缺字段）按「在线」处理，避免把队友一律显示成掉线。
   */
  connectionState?: NetConnectionState;
  /**
   * 是否为观战者（N6 余项）
   *
   * 观战席位独立于战斗容量；观战者不进队友表、不产生任何战斗语义。
   * 缺省（旧版本 / 缺字段）按 `false` 处理——旧报文不会有只读成员。
   */
  spectator?: boolean;
}

/**
 * TURN 中继配置（公网对称 NAT 打洞失败时由玩家自建 TURN 后在联机面板「高级」填入）
 *
 * 设计稿 2.1 的「静态部署红线」：本模块只搬运这几个字段，不含任何部署逻辑，
 * 服务器由玩家自行架设与运维。
 */
export interface NetTurnConfig {
  /** 形如 `turn:turn.example.org:3478`（可逗号分隔多条） */
  urls: string;
  /** TURN 用户名 */
  username: string;
  /** TURN 凭据 */
  credential: string;
}

// ============================================================================
// 连接码
// ============================================================================

/** ICE 候选的线格式 */
export interface NetIceCandidateWire {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

/** 连接码载荷（base64url(JSON) 的解码目标） */
export interface NetConnectCodePayload {
  /** 方向：房主 offer / 访客 answer */
  k: NetConnectCodeKind;
  /** 协议版本 */
  v: number;
  room: string;
  mode: NetRoomMode;
  nick: string;
  peerId: string;
  sdp: string;
  ice: NetIceCandidateWire[];
  rules: NetRoomRules;
}

// ============================================================================
// 报文载荷
// ============================================================================

/** 握手请求（访客 → 房主方向的 hello；房主的成员表由 `hello_ack` / `room_state` 透出） */
export interface NetHelloPayload {
  v: number;
  mode: NetRoomMode;
  peerId: string;
  nick: string;
  maxMembers: number;
  rules: NetRoomRules;
  /** 角色快照：N0（纯聊天/成员列表）阶段可空，进入战斗前 runtime 必须补齐 */
  character: NetCharacterSnapshot | null;
  /**
   * 以观战身份加入（N6 余项）
   *
   * 为真时房主按观战席位裁决（`NET_MAX_SPECTATORS`），并跳过房型比对——
   * 观战对两种房型都开放，且观战者没有「进错房」的概念。
   * 旧房主不认识这一位：会把观战者按普通成员收编（对战房仍被容量拒），
   * 无静默危险路径。
   */
  spectator?: true;
}

/** 握手确认（房主 → 新成员） */
export interface NetHelloAckPayload {
  v: number;
  mode: NetRoomMode;
  peerId: string;
  nick: string;
  hostPeerId: string;
  rules: NetRoomRules;
  members: NetMemberWire[];
}

/** 心跳 */
export interface NetHeartbeatPayload {
  /** 发送方本地时间戳，供对端估算单向延迟 */
  sentAt: number;
  /** 收到对端最近心跳的时间戳，用于往返延迟回算 */
  echoAt: number | null;
}

/** 主动离房 */
export interface NetByePayload {
  reason: string;
}

/** 战斗意图（队友 → 房主） */
export interface NetCombatIntent {
  /** 发起单位 ID，固定为 `party:<peerId>` */
  unitId: string;
  kind: NetCombatIntentKind;
  /** 目标敌人实例 ID（attack / skill 必需） */
  targetId?: string;
  /** 技能 id（skill 必需） */
  skillId?: string;
  /** 宠物类型 id（summon 必需；须在该成员快照声明的解锁集内，房主裁决） */
  petId?: string;
}

/**
 * 投降意图（客侧 → 房主，仅对战）
 *
 * **刻意不进 combat 层的行动语义**（引擎没有「投降」这种行动，`validateIntent`
 * 也永远见不到它）：房主在回合归属门禁**之前**拦下并直接终结对局——投降任何时刻
 * 都该被受理，包括不是自己回合的时候。对局态门禁由「本局存在对手化身」承担。
 */
export interface NetSurrenderIntent {
  /** 代投降的化身单位 ID */
  unitId: string;
  kind: 'surrender';
}

/** 意图线格式联合：`intent` 报文可承载战斗意图或投降意图 */
export type NetIntentWire = NetCombatIntent | NetSurrenderIntent;

/** 意图拒绝回执（房主 → 队友） */
export interface NetIntentRejectPayload {
  code: NetErrorCode;
  /** 被拒的原意图序号，供发送方对齐提示 */
  seq: number;
}

/** 联机聊天 */
export interface NetChatPayload {
  nick: string;
  text: string;
}

/** 战斗日志条目（房主 → 全员，逐条流式下发） */
export interface NetCombatLogEntry {
  battleLogId: string;
  turn: number;
  /** 日志类型（线格式用字符串承载，避免与 combat 内部枚举产生协议耦合） */
  type: string;
  message: string;
  timestamp: number;
  /**
   * 行动者单位 ID（N5 新增，可选）
   *
   * 有了它，「谁打的、打的是谁」就不再依赖中文文案去猜：对战客侧的视角侧向着色
   * （`duelView.classifyLogSide`）完全以此为锚点，符合设计稿 8.5「不靠改写文案达成视角中立」。
   * 老版本客户端不读该字段即可，故保持可选、不升协议版本。
   */
  actorId?: string;
  /** 目标单位 ID（可选；无目标的系统播报省略） */
  targetId?: string;
}

/** 敌人运行时投影 */
export interface NetEnemyState {
  id: string;
  name: string;
  icon: string;
  hp: number;
  maxHp: number;
  alive: boolean;
  /**
   * 以下三项仅在对战模式的「对手化身」上有值（N5）
   *
   * 普通怪物没有法力与等级展示需求，故全部可选、coop 渲染路径零影响。
   * 刻意**不加** `side` / `isAvatar` / `peerId` 这类侧向字段：视角归属由 `actorId`
   * 单点判定（见 `duelView`），把「谁在我方」变成协议责任会让双端语义从此难对齐。
   */
  mana?: number;
  maxMana?: number;
  level?: number;
  /**
   * 仅在对战模式的「客侧玩家宠物」上有值（N6 余项）
   *
   * 客侧宠物在房主引擎里是敌方侧 AI 单位，但客侧视角必须知道「这条宠物是我的」
   * 才能把它归进我方栏并按我方侧向着色——化身靠 `id === myUnitId` 就能认出，
   * 宠物没有这个锚点，只能由房主单点标注归属（同 `actorId` 口径：归属是房主
   * 权威事实，不是客侧自报）。
   */
  pet?: { ownerPeerId: string };
}

/** 参战成员运行时投影（含房主自身单位） */
export interface NetPartyMemberState {
  /** `player`（房主自身）或 `party:<peerId>` */
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  mana: number;
  maxMana: number;
  alive: boolean;
}

/** 回合快照（晚到/掉线归队成员以此追平） */
export interface NetCombatSnapshot {
  /** 战斗阶段 */
  phase: 'fighting' | 'ended';
  turnCount: number;
  /** 当前行动单位 ID；等待队友时即该队友的 `party:<peerId>` */
  turnOwner: string;
  /** 该快照对应的先攻序，供队友侧还原行动条 */
  initiativeOrder: string[];
  /** 房主自身单位 */
  self: NetPartyMemberState;
  /** 队友单位（含已阵亡，保留先攻位） */
  party: NetPartyMemberState[];
  enemies: NetEnemyState[];
  result: NetCombatOutcome | null;
}

/** 战利品线格式（房主序列化后随结算下发，队友侧自行入包） */
export interface NetLootWire {
  itemId: string;
  itemName: string;
  count: number;
}

/** 结算载荷（房主 → 指定队友，v1 按人数均分） */
export interface NetSettlementPayload {
  combatId: string;
  result: NetCombatOutcome;
  exp: number;
  gold: number;
  loot: NetLootWire[];
}

/**
 * 对战对局结果（房主视角：`win` = 房主胜；客侧渲染时经 `duelOutcomeForGuest` 取反）
 *
 * `interrupted` 表示对局未分出胜负就被打断（一方离席 / 链路裁撤），
 * 由**存活一侧本地自行判定并各自记账**，不经本协议下发（对方已经断开，发也没人收）。
 */
export type NetDuelOutcome = 'win' | 'lose' | 'draw' | 'interrupted';

/**
 * 开局通知（房主 → 客侧，N5 对战）
 *
 * v1 不做 ready 就绪协商：房主点「开始对战」即开局，本报文同时承担
 * 「对局开始」与「你的单位是哪个」两件事。
 */
export interface NetDuelStartPayload {
  combatId: string;
  /**
   * 客侧玩家在房主引擎里的化身单位 ID
   *
   * 写入 `mirrorStore.myUnitId` 后，`isMyTurn`（比对 `snapshot.turnOwner`）
   * 与按钮点亮逻辑零改动即正确 —— 对战与协作共用同一套回合归属判据。
   */
  myUnitId: string;
  /** 对手（房主）展示名 */
  opponentName: string;
  opponentLevel: number;
  consumablesDisabled: boolean;
  /** 客侧可用的技能 ID（房主按化身 skillPool 给出，与意图白名单同源） */
  skillIds: string[];
  /**
   * 发给观战者的对局开始帧（N6 余项）
   *
   * 观战者没有化身，`myUnitId` / `skillIds` 对其无意义；此帧只用于展示对局横幅与
   * 规则徽标。观战运行时据此**不**进入 duel 视角翻转（没有「我方」）。
   */
  spectator?: true;
}

/**
 * 对局结果下发（房主 → 客侧，N5 对战）
 *
 * 对战**不走** `combat_settlement`：友谊赛零奖励，若照协作路径发一条 0 收益结算，
 * 客侧 `applySettlement` 会照样跑一次 `persistCharacter()` 并把镜像置成「有结算」，
 * 等于一次无意义写档 + 一次「已到账」谎报。
 */
export interface NetDuelResultPayload {
  combatId: string;
  outcome: NetDuelOutcome;
  /** 中断原因等中文补充（可选） */
  reason?: string;
  /**
   * 发给观战者的结果帧（N6 余项）
   *
   * `outcome` 恒为**房主视角**（`win` = 房主胜）；选手帧由客侧渲染前取反，
   * 观战帧取反不得发生——观战运行时据此用「房主胜 / 客方胜 / 平局」中立词渲染。
   */
  spectator?: true;
}

/** 房间状态广播 */
export interface NetRoomStatePayload {
  phase: NetRoomPhase;
  members: NetMemberWire[];
}

// ============================================================================
// 探索协作（N2）
// ============================================================================

/**
 * 共享网格的格子类型（线格式）
 *
 * 取 exploration 模块 `CellType` 的字符串子集并额外允许 `unknown`：视野内**尚未揭示**的格子
 * 只透出「可达」不透出真实内容（隐藏房间、未踏入的事件格都不该提前过网），
 * 用 `unknown` 承载比再发一个布尔标记更省字段。
 */
export type NetCellType =
  | 'unknown'
  | 'empty'
  | 'start'
  | 'monster'
  | 'boss'
  | 'treasure'
  | 'trap'
  | 'event'
  | 'rest'
  | 'shop'
  | 'board';

/** 共享网格单格线格式（只带渲染与落点判定所需字段，墙体与隐藏内容不过网） */
export interface NetGridCellWire {
  x: number;
  y: number;
  type: NetCellType;
  /** 是否已揭示（决定格子里显示什么内容） */
  explored: boolean;
  /** 是否可达（房主视野内的可走格，队友据此判断能点哪一格） */
  accessible: boolean;
  /** 是否已被踩过（进度展示用） */
  visited: boolean;
  /** 是否已结算完成（宝箱已开、怪已清等，UI 置灰） */
  completed: boolean;
  /** Boss 是否仍封印 */
  sealed: boolean;
}

/** 共享网格上的单位位置（`player` = 房主，`party:<peerId>` = 队友） */
export interface NetGridPositionWire {
  unitId: string;
  x: number;
  y: number;
}

/** 队友上行的探索意图（v1 只有「揭示相邻格」，移动由房主代执行并回推位置） */
export interface NetExploreIntent {
  kind: 'reveal';
  x: number;
  y: number;
}

/** 共享网格全量帧（进副本、队友入房/归队时下发，接收侧整体覆盖） */
export interface NetExploreStatePayload {
  areaId: string;
  areaName: string;
  width: number;
  height: number;
  /** 仅「已揭示或视野内可达」的格子；整幅地图与隐藏格内容不外泄 */
  cells: NetGridCellWire[];
  positions: NetGridPositionWire[];
  visitedCells: number;
  /** 房主是否仍在副本中（false 时接收侧清空镜像） */
  exploring: boolean;
}

/** 共享网格增量帧（每次揭示/移动后下发，接收侧按坐标合并） */
export interface NetExploreDeltaPayload {
  /** 本帧发生变化的格子（新揭示或状态变化） */
  cells: NetGridCellWire[];
  positions: NetGridPositionWire[];
  visitedCells: number;
  /** true 表示房主已离开副本，接收侧清空镜像 */
  cleared: boolean;
}

/**
 * 格子事件的归属结果（房主 → 相关成员）
 *
 * 一份载荷按收件人逐个下发：物品与伤害只作用于触发者，经验金币按在场人数均分
 * （口径与 N1 战斗结算同构）。接收侧 `owned` 为真才写自己的档，否则只做播报；
 * 「是否真正落库」由接收侧自己 persist 后判定，不经本协议回传。
 */
export interface NetCellOutcomePayload {
  /** 触发该格的成员对等标识（房主触发时为房主自己的 peerId） */
  triggerPeerId: string;
  /** 收益归属人是否为收件人本人（false 表示「队友触发了什么」，只播报不落库） */
  owned: boolean;
  /** 营地休整：收件人按「恢复至满」处理，不复用 `hpDelta`（跨机血量不同步） */
  restore: boolean;
  x: number;
  y: number;
  cellType: NetCellType;
  /** 面向玩家的中文文案（房主侧生成，双端看同一句话） */
  message: string;
  exp: number;
  gold: number;
  items: NetLootWire[];
  /** 正为恢复、负为受伤（陷阱只扣触发者本人） */
  hpDelta: number;
  manaDelta: number;
  /** 该格是否触发战斗（队友据此知道「下一帧是战斗」） */
  battle: boolean;
}

// ============================================================================
// 报文信封
// ============================================================================

/** 信封公共字段 */
export interface NetEnvelopeBase {
  /** 协议版本 */
  v: number;
  room: string;
  ch: NetChannel;
  /** 发送方内单调递增，用于去重 */
  seq: number;
  from: string;
}

/** 报文类型 → 载荷类型映射 */
export interface NetMessagePayloadMap {
  hello: NetHelloPayload;
  hello_ack: NetHelloAckPayload;
  heartbeat: NetHeartbeatPayload;
  bye: NetByePayload;
  intent: NetIntentWire;
  intent_reject: NetIntentRejectPayload;
  chat: NetChatPayload;
  combat_log: NetCombatLogEntry;
  combat_snapshot: NetCombatSnapshot;
  combat_settlement: NetSettlementPayload;
  room_state: NetRoomStatePayload;
  explore_intent: NetExploreIntent;
  explore_state: NetExploreStatePayload;
  explore_delta: NetExploreDeltaPayload;
  explore_event: NetCellOutcomePayload;
  duel_start: NetDuelStartPayload;
  duel_result: NetDuelResultPayload;
}

/** 指定类型的信封 */
export type NetTypedEnvelope<K extends NetMessageKind> = NetEnvelopeBase & {
  type: K;
  payload: NetMessagePayloadMap[K];
};

/**
 * 报文信封（判别联合）
 *
 * 判别式在 `type` 上，`payload` 随类型自动收窄，避免运行期手写断言。
 */
export type NetEnvelope = {
  [K in NetMessageKind]: NetTypedEnvelope<K>;
}[NetMessageKind];

/** 构造信封的入参（v/seq 由发送侧统一注入） */
export type NetEnvelopeInput<K extends NetMessageKind> = {
  room: string;
  ch: NetChannel;
  from: string;
  seq: number;
  type: K;
  payload: NetMessagePayloadMap[K];
};
