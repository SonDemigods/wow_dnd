/**
 * @fileoverview 联机镜像 → 3D 战斗舞台快照适配器
 * @description 3D 化改造 D2 余项：把房主下发的只读镜像（`NetCombatSnapshot`）投影成
 *   与本机战斗同一形状的 `CombatStageSnapshot`，让 `CombatStage3D` 一个组件同时服务
 *   本机战斗与联机战斗（设计稿风险表「与联机镜像渲染耦合」一条的落地）。
 *
 *   方向口径（设计稿第八章）：**渲染层读 Store**，`src/modules/net/**` 一律不得反向
 *   import 三层类型。因此本文件单向依赖 net 的类型与 `projectDuelView` 纯函数，
 *   镜像 Store 由宿主面板以**结构化最小入参**（`NetStageSource`）传进来 ——
 *   适配器不碰 Pinia，可在 jsdom 下直接单测。
 *
 *   三条最容易踩的坑，逐条有对应处理：
 *   1. **宠物不是敌人**：房主引擎里所有宠物都是敌人实体（靠 `pet.ownerPeerId` 认主人）。
 *      照搬进 `enemies` 会把队友宠 / 对手宠送到对面站位带，还渲染成可点选的进攻目标。
 *      这里按归属拆进 `pets` 并带上 `side`。
 *   2. **对战视角要翻转**：客侧玩家在房主引擎里挂在敌人列表里，不翻转会看到自己站在
 *      对面。翻转复用 net 侧的 `projectDuelView`（唯一锚点是单位 ID），观战不翻转。
 *   3. **房主下发的是实例 ID**：`NetEnemyState.id` 是 `enemy:<随机>` 运行时 ID，
 *      对不上 ModelRegistry 的模板 id。怪物模型按**展示名唯一命中数据表**回落，
 *      名字有歧义（小怪与 Boss 重名）时不猜，交 Registry 走显式占位。
 * @module components/three/composables/netStageSnapshot
 */

import {
  NET_AVATAR_UNIT_PREFIX,
  projectDuelView,
  type NetCombatSnapshot,
  type NetEnemyState,
  type NetPartyMemberState,
} from '@/modules/net';
import { RESOURCE_TYPE_NAMES } from '@/modules/combat/resources';
import { MOBS } from '@/data/config_mobs';
import { BOSSES } from '@/data/config_bosses';
import { HUNTER_PETS, WARLOCK_PETS } from '@/modules/combat/pets';
import type { CombatStageSnapshot, StagePetEntry, StageResource } from './useCombatStage';

/** 队友单位 ID 前缀（与房主运行时、镜像 Store 同一口径） */
const PARTY_UNIT_PREFIX = 'party:';
/** 房主自身单位 ID（协议里 `NetPartyMemberState.id` 的两个取值之一） */
const HOST_UNIT_ID = 'player';

/**
 * 适配器需要的镜像切片（结构化最小入参）
 *
 * 刻意不直接接 `NetMirrorStoreInstance`：一是让本文件与 Pinia 解耦、可在 jsdom 下
 * 当纯函数测；二是宿主面板只把这四个字段透传给懒加载的 3D 组件，
 * 2D 侧只留一个 `import type`，不会把 three 拉进弹窗 chunk。
 */
export interface NetStageSource {
  /** 最新回合快照（未开局为 null） */
  snapshot: NetCombatSnapshot | null;
  /** 本端单位 ID（协作 `party:<peer>` / 对战 `net-avatar:<peer>` / 观战空串） */
  myUnitId: string;
  /** 是否对战对局 */
  isDuel: boolean;
  /** 是否观战席位 */
  spectator: boolean;
}

/** 展示名 → 模板 id 的索引（构造时已剔除歧义名） */
export interface NetModelIndex {
  /** 小怪 + Boss（名字唯一命中才收录） */
  readonly monsters: ReadonlyMap<string, string>;
  /** 猎人宠 + 术士宠 */
  readonly pets: ReadonlyMap<string, string>;
}

/** 有名字与 id 的数据表条目（本适配器只需要这两列） */
interface NamedEntry {
  id: string;
  name: string;
}

/**
 * 由数据表构造「展示名 → 模板 id」索引（纯函数）
 *
 * 歧义名**整条剔除**而不是保留第一个：重名时猜错会把一个 Boss 渲染成同名的矮小怪
 * （`幼龙` 同时是小怪与 Boss 的名字），比老老实实走显式占位更糟 —— 占位至少不撒谎。
 */
export function buildNameIndex(entries: readonly NamedEntry[]): Map<string, string> {
  const seen = new Map<string, string | null>();
  for (const entry of entries) {
    if (!entry || !entry.name || !entry.id) continue;
    seen.set(entry.name, seen.has(entry.name) ? null : entry.id);
  }
  const index = new Map<string, string>();
  for (const [name, id] of seen) {
    if (id) index.set(name, id);
  }
  return index;
}

/** 数据表是静态的，索引建一次即可（模块级常量，避免每次投影重扫 60+ 条配置） */
export const NET_MODEL_INDEX: NetModelIndex = {
  monsters: buildNameIndex([...MOBS, ...BOSSES].map(item => ({ id: item.id, name: item.name }))),
  pets: buildNameIndex([...Object.values(HUNTER_PETS), ...Object.values(WARLOCK_PETS)].map(item => ({ id: item.id, name: item.name }))),
};

/** 怪物模型 id：名字唯一命中的模板 id，否则 undefined（交 Registry 显式占位） */
function monsterDataId(name: string, index: NetModelIndex): string | undefined {
  return index.monsters.get(name);
}

/** 宠物模型 id（同上，走宠物表） */
function petModelId(name: string, index: NetModelIndex): string {
  return index.pets.get(name) ?? name;
}

/** 敌人数值净化：`maxHp` 非法时给 1，避免血条除零 */
function safeMax(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * 镜像的回合归属 → 舞台的行动单位键
 *
 * 轮到自己时要把高亮打在**玩家位**上，而玩家位的单位键恒为 `player`（见 `planStageUnits`），
 * 镜像给的却是 `party:<peer>`（协作）/ `net-avatar:<peer>`（对战）。不在这里换算，
 * 「轮到我了」这条最重要的反馈在联机战斗里就永远不亮 —— 真机取证第一轮就是这么发现的。
 * 其余单位（队友、宠物、敌人）的站位键就是镜像 ID，原样透传即可。
 */
function activeKeyOf(turnOwner: string | undefined, myUnitId: string): string | null {
  if (!turnOwner) return null;
  return turnOwner === myUnitId ? 'player' : turnOwner;
}

/** 舞台保留的单位键：玩家位与本机出战宠位，镜像条目一律不能占用 */
const RESERVED_STAGE_KEYS = new Set(['player', 'pet']);

/**
 * 镜像条目 → 舞台单位键
 *
 * 房主自身单位的协议 ID 就是 `player`（见 `NetPartyMemberState.id`），与舞台的**玩家位**
 * 同名。直接沿用会让一个舞台里出现两个 `player`：血条、行动高亮、v-for 键一起错乱。
 * 撞名时换 `net-unit:` 前缀 —— 这只影响站位与动画键，不影响任何上报用的 ID：
 * 会撞名的只有房主自身与对战里的对手化身，两者都不是本方可点选上报的目标
 * （协作可打的是野怪实例 ID，对战目标由房主单点决定）。
 */
function stageKey(id: string): string {
  return RESERVED_STAGE_KEYS.has(id) ? `net-unit:${id}` : id;
}

/** 成员 → 玩家位（法力是镜像里唯一过网的资源，取一条即够头顶展示） */
function memberToPlayer(member: NetPartyMemberState): CombatStageSnapshot['player'] {
  const resources: StageResource[] =
    Number.isFinite(member.maxMana) && member.maxMana > 0
      ? [{ type: 'mana', label: RESOURCE_TYPE_NAMES.mana, current: member.mana ?? 0, max: member.maxMana }]
      : [];
  return {
    name: member.name || '勇者',
    hp: member.hp ?? 0,
    maxHp: safeMax(member.maxHp),
    alive: member.alive ?? (member.hp ?? 0) > 0,
    resources,
  };
}

/** 成员 → 队友位（外观字段不过网，统一走默认人形，与本机路径同一口径） */
function memberToPartyUnit(member: NetPartyMemberState) {
  return {
    id: stageKey(member.id),
    name: member.name || '队友',
    hp: member.hp ?? 0,
    maxHp: safeMax(member.maxHp),
    alive: member.alive ?? (member.hp ?? 0) > 0,
  };
}

/**
 * 该 ID 是否是「玩家侧形状」的单位
 *
 * 协议里玩家侧 ID 只有这三种确定性构造（房主自身 / 队友 / 客侧化身）。
 * 对战时我的化身已被 `projectDuelView` 翻回我方，剩下的 `net-avatar:` 只可能是
 * 镜像异常或多人对局扩展后的对手化身 —— 一并按人形渲染，别把玩家画成红色晶体。
 */
function isPlayerShapedId(id: string): boolean {
  return id === HOST_UNIT_ID || id.startsWith(PARTY_UNIT_PREFIX) || id.startsWith(NET_AVATAR_UNIT_PREFIX);
}

/** 敌人条目 → 舞台敌人（宠物条目由调用方先摘走，不进来） */
function toStageEnemy(entry: NetEnemyState, index: NetModelIndex) {
  return {
    // 玩家侧 ID 撞上台玩家键（对战里房主自身就是 `player`）时换个键，
    // 否则一个舞台里会出现两个 `player`，血条与热区一起错乱
    id: stageKey(entry.id),
    dataId: monsterDataId(entry.name, index),
    name: entry.name,
    hp: entry.hp ?? 0,
    maxHp: safeMax(entry.maxHp),
    alive: entry.alive ?? (entry.hp ?? 0) > 0,
    kind: isPlayerShapedId(entry.id) ? ('character' as const) : ('monster' as const),
  };
}

/** 宠物条目 → 舞台宠物 */
function toStagePet(entry: NetEnemyState, side: 'ally' | 'enemy', index: NetModelIndex): StagePetEntry {
  return {
    id: stageKey(entry.id),
    petId: petModelId(entry.name, index),
    name: entry.name,
    hp: entry.hp ?? 0,
    maxHp: safeMax(entry.maxHp),
    alive: entry.alive ?? (entry.hp ?? 0) > 0,
    side,
  };
}

/**
 * 中性布局（协作与观战）：按房主引擎的真实布局分区，不做视角翻转
 *
 * 观战没有「我方」，翻转反而会编造一个不存在的我方；协作下我就是队友之一，
 * 只有 `myUnitId` 命中的那条才配占玩家位（头顶资源条、行动高亮都挂在那里）。
 */
function neutralLayout(
  snapshot: NetCombatSnapshot,
  myUnitId: string,
  index: NetModelIndex,
): CombatStageSnapshot {
  const all: NetPartyMemberState[] = [snapshot.self, ...snapshot.party].filter(Boolean);
  const mine = all.find(member => member.id === myUnitId);
  const anchor = mine ?? snapshot.self;
  const pets = snapshot.enemies.filter(entry => entry.pet);
  // 宠物归属：主人是敌人列表里的某个化身 → 敌方侧；否则按队友/房主的宠物处理。
  // 这个判据同时管住两种房型 —— 协作里队友宠是友方，对战观战里挑战者的宠是敌方。
  const hostileOwners = new Set(
    pets
      .filter(entry => entry.pet && snapshot.enemies.some(other => other.id === `${NET_AVATAR_UNIT_PREFIX}${entry.pet?.ownerPeerId}`))
      .map(entry => entry.pet?.ownerPeerId),
  );
  return {
    initiativeOrder: [...(snapshot.initiativeOrder ?? [])],
    activeUnitId: activeKeyOf(snapshot.turnOwner, myUnitId),
    player: memberToPlayer(anchor),
    partyUnits: all.filter(member => member.id !== anchor.id).map(memberToPartyUnit),
    pets: pets.map(entry => toStagePet(entry, hostileOwners.has(entry.pet?.ownerPeerId) ? 'enemy' : 'ally', index)),
    enemies: snapshot.enemies.filter(entry => !entry.pet).map(entry => toStageEnemy(entry, index)),
  };
}

/**
 * 对战布局（客侧选手）：复用 net 侧 `projectDuelView` 做视角翻转
 *
 * 翻转以单位 ID 为唯一锚点（不解析任何中文文案），因此这里不必也不该再判一次侧向。
 * 对手的宠物在房主引擎里同样是敌人实体，翻转后仍留在 `opponentUnits` 里，
 * 要按 `pet` 字段摘出来送回敌方站位带 —— 它不是「可被攻击的野怪」。
 */
function duelLayout(snapshot: NetCombatSnapshot, myUnitId: string, index: NetModelIndex): CombatStageSnapshot {
  const view = projectDuelView(snapshot, myUnitId);
  const me = view.myUnits[0];
  const pets: StagePetEntry[] = [
    ...view.myPetUnits.map(entry => toStagePet(entry, 'ally', index)),
    ...view.opponentUnits.filter(entry => entry.pet).map(entry => toStagePet(entry, 'enemy', index)),
  ];
  if (!me) {
    // 化身还没出现在快照里（开局首帧前的空窗）：给一个存活的我，站位与血条都有确定形状，
    // 不做「等待开局」的特殊态 —— 那需要再引入一套舞台状态机，收益不值
    return {
      initiativeOrder: [...(snapshot.initiativeOrder ?? [])],
      activeUnitId: activeKeyOf(snapshot.turnOwner, myUnitId),
      player: { name: '我', hp: 0, maxHp: 1, alive: true },
      partyUnits: [],
      pets,
      enemies: view.opponentUnits.filter(entry => !entry.pet).map(entry => toStageEnemy(entry, index)),
    };
  }
  return {
    initiativeOrder: [...(snapshot.initiativeOrder ?? [])],
    activeUnitId: activeKeyOf(snapshot.turnOwner, myUnitId),
    player: memberToPlayer(me),
    partyUnits: view.myUnits.slice(1).map(memberToPartyUnit),
    pets,
    enemies: view.opponentUnits.filter(entry => !entry.pet).map(entry => toStageEnemy(entry, index)),
  };
}

/**
 * 镜像快照 → 舞台快照（纯函数）
 *
 * @param source - 镜像的四个展示字段（宿主面板注入）
 * @param index - 名字 → 模板 id 索引，测试可传自建索引以脱离数据表
 * @returns 未开局（`snapshot` 为空）返回 `null`，由装配层渲染成空舞台而不是
 *   误把本机战斗的单位摆进来
 */
export function netStageSnapshot(source: NetStageSource, index: NetModelIndex = NET_MODEL_INDEX): CombatStageSnapshot | null {
  const snapshot = source?.snapshot;
  if (!snapshot) return null;
  const myUnitId = source.myUnitId ?? '';
  // 观战即便身处对战也不翻转：没有「我方」，翻转就是编造阵营
  if (source.isDuel && !source.spectator) return duelLayout(snapshot, myUnitId, index);
  return neutralLayout(snapshot, myUnitId, index);
}
