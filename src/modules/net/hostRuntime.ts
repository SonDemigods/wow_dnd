/**
 * @fileoverview 房主侧联机运行时（N1 战斗协作主战场）
 * @description 把「队友意图」接进既有战斗引擎，再把引擎产出广播回队友：
 *              意图校验 → 引擎执行 → 日志逐条下发 → 回合快照下发 → 按人结算下发。
 *
 *              房主权威（设计稿 2.2）：本文件是**唯一**执行战斗数值的地方，队友只发意图。
 *              因此这里的所有校验都按「网络报文不可信」处理，任一不过即回执
 *              `intent_reject`，绝不静默丢弃（否则队友端按钮会莫名无响应）。
 *
 *              生命周期：随房间激活而创建、随离房而 `dispose()`；未建房时本文件
 *              不会被 import 之外的任何路径执行。
 * @module net
 */
import { watch } from 'vue';
import { eventBus, GameEvents } from '../bus';
import { useCombatStore } from '../combat';
import type { CombatPartyIntent, CombatPartyUnit, CombatRemotePetUnit } from '../combat/types';
// N6 余项：客侧宠物的纯函数复算链（实例构造 / 攻强继承 / 暴击 / 伤害类型）与数据口径
import {
  calculatePetCritChance,
  calculatePetOwnerAttackBonus,
  createPetInstance,
  getPetDamageType,
  getPetDefinition,
  type PetGrowth,
  type PetOwner,
  type PetType,
} from '../combat/pets';
import { useCharacterStore } from '../character';
import { calculateTalentEffects, getTalentStatBonuses } from '../character/talents';
import { equipmentDbService } from '../equipment';
import { useBaseStore } from '../base';
import { generateLogId, useLogStore } from '../log';
import { useEnemyStore } from '../enemy';
import { validateIntent } from './protocol';
import { createNetGridHostRuntime, type NetGridHostRuntime } from './gridHostRuntime';
import { avatarMaxMana, buildAvatarEnemy, buildRemotePetEnemy } from './netAvatar';
import { verifyDuelPanel, verifyPetBuild, type NetPanelVerifyResult, type NetVerifiedPet } from './panelVerify';
import {
  NET_DUEL_END_REASONS,
  duelOutcomeFromCombatResult,
  duelOutcomeLogText,
  duelInterruptedLogText
} from './duelView';
import {
  NET_PET_UNIT_PREFIX,
  NET_PVP_CONSUMABLES_DISABLED,
  type NetCharacterSnapshot,
  type NetCombatLogEntry,
  type NetCombatSnapshot,
  type NetCombatOutcome,
  type NetDuelOutcome,
  type NetLootWire,
  type NetEnvelope,
  type NetTypedEnvelope
} from './types';
import { useNetRoomStore, type NetMember } from './roomStore';

/** EventBus 分组（与 roomStore.dispose 的 clearGroup 同一组，一次清空） */
const GROUP = 'net';

/** 队友单位 ID 前缀（与 combat 侧 `party:` 口径一致） */
const PARTY_PREFIX = 'party:';

/**
 * 客侧宠物敌人单位 ID 前缀（N6 余项）
 *
 * 与化身 ID（`NET_AVATAR_UNIT_PREFIX` + peerId）同构：逐 peer 确定性生成。
 * v1 一人至多一只存活宠（门禁把关），固定 ID 让「重开一局同 ID 覆盖注册」
 * 复用化身同款路径；前缀只在本文件单点拼装（`petUnitId`），不对外散落。
 * 前缀常量本体在 `types.ts`（客侧视角判定也要用）。
 */

/**
 * 战斗中迟入者补发的日志尾巴条数
 *
 * 取「最近若干条」而不是整场日志：迟入者要的是看得懂当前战局的上下文，
 * 全量下发既撑爆 `snap` 通道也没有意义（镜像侧日志上限 200 条，本来就只保留尾巴）。
 */
const LOG_TAIL_LIMIT = 30;

/**
 * 对战连续超时判负阈值（N6）
 *
 * 口径与设计稿 8.4 一致：第 1 次超时 = 强制防御代打，连续第 2 次 = 直接判负。
 * 「连续」以同一行动者的回合为单位，中途正常行动一次即清零。
 */
const DUEL_TIMEOUT_STREAK_LIMIT = 2;

/** 房主运行时句柄 */
export interface NetHostRuntime {
  /** 释放：取消订阅、清监听、停定时器（幂等） */
  dispose(): void;
  /**
   * 开始一场对战（仅对战房间的房主可用，N5）
   *
   * @returns 失败时携带**中文**原因，供按钮旁直接展示（本地校验不过，不占协议错误码）
   */
  startDuel(): Promise<NetDuelStartResult>;
  /**
   * 房主本地投降（N6，联机面板按钮用）
   *
   * **不**复用 `abortDuel` 的 flee 路径——`playerFlee` 是按敏捷概率成功的，
   * 投降必须确定生效。
   *
   * @returns 是否成立（不在对局中 / 已收场时为 false，调用方据此不动 UI）
   */
  forfeitDuel(): boolean;
}

/** `startDuel` 的结果（`message` 为面向玩家的中文原因） */
export type NetDuelStartResult = { ok: true } | { ok: false; message: string };

/**
 * 由队友快照构造房主侧战斗单位
 *
 * 血量按开战快照满值起算：队友在来打这场战斗之前的HP不跨机同步（联机副本是
 * 「进洞即满状态」的协作口径），避免为同步半血而把角色存档结构牵引进协议。
 */
export function toPartyUnit(member: NetMember, unitId: string): CombatPartyUnit | null {
  const snap = member.character;
  if (!snap) return null;
  return {
    id: unitId,
    peerId: member.peerId,
    name: snap.name || member.nick,
    level: snap.level,
    stats: { ...snap.stats },
    hp: snap.attributes.maxHp,
    maxHp: snap.attributes.maxHp,
    mana: snap.attributes.maxMana,
    maxMana: snap.attributes.maxMana,
    physicalAttack: snap.attributes.physicalAttack,
    magicAttack: snap.attributes.magicAttack,
    physicalDefense: snap.attributes.physicalDefense,
    magicDefense: snap.attributes.magicDefense,
    speed: snap.stats.dex,
    critChance: snap.attributes.critChance,
    dodgeChance: snap.attributes.dodgeChance,
    skillIds: [...snap.skillIds],
    alive: true
  };
}

/**
 * 当前活动的房主运行时（同一时刻至多一个房间在被主持）
 *
 * 对战开局入口在运行时内部（`startDuel`），UI 侧通过本函数取用，
 * 与 `getActiveGuestRuntime` / 网格侧同名函数同一套路数。
 */
let activeHost: NetHostRuntime | null = null;

/** 取当前活动的房主运行时（null 表示本机未在主持房间） */
export function getActiveNetHostRuntime(): NetHostRuntime | null {
  return activeHost;
}

/** 创建并启动房主运行时 */
export function createNetHostRuntime(): NetHostRuntime {
  const room = useNetRoomStore();
  const combat = useCombatStore();
  const character = useCharacterStore();
  const enemyStore = useEnemyStore();
  const baseStore = useBaseStore();

  /**
   * 对手面板复算（N6，设计稿 8.3）：本机查表 + 装备模板批查 → 交给纯函数裁决
   *
   * 数值推导一律走 character/equipment 既有纯函数（`panelVerify`），这里只做数据装配；
   * 种族/职业表在开局前早已随游戏加载，装备模板是唯一一次异步 Dexie 批查。
   */
  async function verifyGuestPanel(snap: NetCharacterSnapshot): Promise<NetPanelVerifyResult> {
    const build = snap.build;
    if (!build) return { ok: false, reason: '对手未上报原始构建数据（双方需使用相同版本）' };
    const race = baseStore.races.find(r => r.id === build.raceId);
    const cls = baseStore.classes.find(c => c.id === build.classId);
    if (!race || !cls) {
      return { ok: false, reason: `对手的种族或职业与本版本数据表不符（${build.raceId}/${build.classId}）` };
    }
    const templates = await equipmentDbService.getAllEquipmentTemplates();
    return verifyDuelPanel(snap, build, {
      raceBonus: race.bonus || {},
      classBonus: cls.bonus || {},
      primaryStat: cls.primaryStat || 'dex',
      talentStatBonuses: getTalentStatBonuses(build.classId, build.talentAllocations),
      equipmentTemplates: templates
    });
  }

  /** 某位客侧玩家的宠物敌人单位 ID（单点生成，见 `NET_PET_UNIT_PREFIX`） */
  function petUnitId(peerId: string): string {
    return `${NET_PET_UNIT_PREFIX}${peerId}`;
  }

  /**
   * 由面板复算结果组装宠物上下文（N6 余项：`panelVerify` 第五道的房主复算链）
   *
   * 主人侧派生值（攻强继承 / 宠物暴击 / 天赋倍率）全部在开局一次性算好放进上下文：
   * 召唤落地时只做「实例化 + 拼单位」，不再回查天赋表或面板——宠物数值的复算时刻
   * 与化身面板完全同一，不给「养成/装备在对局中变动」留任何时间差口径。
   * 天赋倍率走 `calculateTalentEffects`（与本机 `ctx.talent` 同一产出函数），
   * 形态倍率不在这里出现：宠物主人只可能是猎人/术士，恒 1 由执行层保证。
   */
  function buildDuelPetContext(
    verified: Extract<NetPanelVerifyResult, { ok: true }>,
    classId: string,
    talentAllocations: Record<string, number>,
    ownerLevel: number,
    peerId: string,
    avatarEnemyId: string,
    nick: string
  ): typeof duelPetCtx {
    const pet: NetVerifiedPet | undefined = verified.pet;
    if (!pet) return null;
    return {
      peerId,
      avatarEnemyId,
      owner: pet.owner,
      unlockedPets: [...pet.unlockedPets],
      growthByPetId: { ...pet.growthByPetId },
      ownerLevel,
      attackBonus: calculatePetOwnerAttackBonus(pet.owner, verified.attributes),
      critChance: calculatePetCritChance(pet.owner, verified.stats),
      petDamageMultiplier: calculateTalentEffects(classId, talentAllocations).petDamageMultiplier ?? 0,
      nick: (nick || '').trim()
    };
  }

  /** 已下发到的日志条数（增量下发的唯一游标） */
  let sentLogCount = 0;
  /** 等待队友行动的单位 ID */
  let awaitingUnitId = '';
  /**
   * 当前对局中对手的化身单位 ID（空串表示不在对局中）
   *
   * 与 `awaitingUnitId` 分开维护：后者是「正在等谁行动」，本字段是「这局对战的
   * 对手是谁」，对局结束后才清空。
   */
  let duelEnemyId = '';
  /** 本局对手昵称（战绩文案用） */
  let duelOpponentNick = '';
  /**
   * 本局对手的宠物上下文（N6 余项：客侧宠物并入房主引擎）
   *
   * 开局**不预建实例**——宠物数值全部由「已验证面板 + 养成 + 天赋分配」确定性
   * 推导，召唤意图成立时才现场实例化（复算点与化身面板同一时刻，之后不再有
   * 任何推导）。`null` 表示对手不是召唤职业或本局不在场；随对战收场 / 离房清空。
   */
  let duelPetCtx: {
    peerId: string;
    /** 主人化身的敌人实例 ID（召唤门禁的回合归属 + `owner` 类效果落点） */
    avatarEnemyId: string;
    owner: PetOwner;
    /** 已校验的解锁集（召唤门禁的 petId 白名单） */
    unlockedPets: string[];
    /** petId → 养成（`verifyPetBuild` 归一化；缺省按零养成处理） */
    growthByPetId: Record<string, PetGrowth>;
    ownerLevel: number;
    /** 主人攻强继承加成（开局按复算面板一次性派生） */
    attackBonus: number;
    /** 宠物暴击率（0-100 百分数，烘焙进宠物敌人实体供攻击原语取用） */
    critChance: number;
    /** 宠物天赋伤害倍率原值（执行层再钳上限） */
    petDamageMultiplier: number;
    nick: string;
  } | null = null;
  /** 本局是否按「中断」收场（对手离席），据此决定战绩与是否下发结果 */
  let duelAborted = false;
  /**
   * 连续超时计数（N6：达 `DUEL_TIMEOUT_STREAK_LIMIT` 判负）
   *
   * 掉线代打防御**不**计入——那不是「不行动」，是链路没了（中断另有收场路径）。
   */
  const duelTimeoutStreak = { avatar: 0, host: 0 };
  /** 本局提前收场原因（视角中立中文，随战绩与 `duel_result.reason` 透出；空串=正常胜负） */
  let duelEndReason = '';
  /** 房主自己回合的时限定时器（仅对战房间武装；协作/单机回合永不挂它） */
  let hostTurnTimer: ReturnType<typeof setTimeout> | null = null;
  /** 房主本轮是否已被定时器代打防御（用于区分「正常行动」与「超时」决定是否清连击） */
  let hostTimedOutThisTurn = false;
  /** 回合超时代打定时器 */
  let turnTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  /** 本房间是否为对战房间（模式在建房时确定，运行期不变） */
  function isDuelRoom(): boolean {
    return room.mode === 'pvp';
  }

  // ==================== 队友阵容同步 ====================

  /** 从成员表重建房主侧队友单位（战斗中不同步，避免覆盖战斗内 HP / 法力） */
  function syncPartyUnits(): void {
    if (combat.isInCombat) return;
    // 对战模式下客侧玩家**只以敌方侧化身单位存在**：若这里照常注入，同一个人会同时
    // 出现在玩家侧队友位与敌方侧化身位，先攻序里两个顺位、两套血条。
    if (isDuelRoom()) {
      combat.setPartyUnits([]);
      return;
    }
    const units: CombatPartyUnit[] = [];
    for (const member of room.guestMembers) {
      const unit = toPartyUnit(member, room.partyUnitId(member.peerId));
      if (unit) units.push(unit);
    }
    combat.setPartyUnits(units);
  }

  // ==================== 快照与日志下发 ====================

  /** 把当前战斗状态投影成快照（字段白名单，避免整份引擎状态过网） */
  function buildSnapshot(): NetCombatSnapshot {
    // 房主自身单位取角色面板（战斗内 HP / 法力由 character store 单一权威持有）
    const self = {
      id: 'player',
      name: room.nick,
      hp: character.hp,
      maxHp: character.maxHp,
      mana: character.mana,
      maxMana: character.maxMana,
      alive: character.hp > 0
    };
    const party = combat.partyUnits.map(u => ({
      id: u.id,
      name: u.name,
      hp: u.hp,
      maxHp: u.maxHp,
      mana: u.mana,
      maxMana: u.maxMana,
      alive: u.alive && u.hp > 0
    }));
    const enemies = combat.enemies.map(e => {
      const base = {
        id: e.id,
        name: e.name,
        icon: e.icon,
        hp: e.hp,
        maxHp: e.maxHp,
        alive: e.hp > 0
      };
      // 客侧宠物投影（N6 余项）：宠物条目带归属 peerId，客侧据此把它归进「我方」；
      // 法力/等级不带——宠物不是远控单位，客侧渲染的是宠物卡而不是化身卡
      const petUnit = combat.remotePetUnits.find(u => u.enemyId === e.id);
      if (petUnit) return { ...base, pet: { ownerPeerId: petUnit.peerId } };
      // 只有对战化身需要法力与等级（客侧要把自己渲染成玩家侧单位）；
      // 普通怪物不带这两项，协作侧渲染路径零影响
      const remote = combat.remoteEnemyUnits.find(u => u.enemyId === e.id);
      if (!remote) return base;
      return { ...base, mana: remote.mana, maxMana: remote.maxMana, level: e.level };
    });
    return {
      phase: combat.combatResult ? ('ended' as const) : ('fighting' as const),
      turnCount: combat.turnCount,
      turnOwner: combat.currentTurnUnitId,
      initiativeOrder: [...combat.initiativeOrder],
      self,
      party,
      enemies,
      result: (combat.combatResult ?? null) as NetCombatOutcome | null
    };
  }

  function broadcastSnapshot(): void {
    if (!combat.isInCombat && !combat.combatResult) return;
    room.broadcastSnapshot(buildSnapshot());
  }

  /** 增量下发新产生的战斗日志（房主与队友看到同一中文日志流，设计稿验收 3） */
  /** 引擎日志 → 线格式日志条目（字段白名单，避免整条引擎日志过网） */
  function toLogEntry(index: number): NetCombatLogEntry | null {
    const item = combat.combatLogs[index];
    if (!item) return null;
    return {
      battleLogId: item.battleLogId,
      turn: item.turn,
      type: item.eventType,
      message: item.message,
      timestamp: item.timestamp,
      // N5：行动者 / 目标 ID 一起下发，客侧视角侧向着色不靠解析中文文案
      actorId: item.actorId,
      targetId: item.targetId
    };
  }

  function flushLogs(): void {
    const logs = combat.combatLogs;
    if (logs.length < sentLogCount) sentLogCount = 0;
    if (logs.length === sentLogCount) return;
    for (let i = sentLogCount; i < logs.length; i += 1) {
      const entry = toLogEntry(i);
      if (entry) room.broadcastCombatLog(entry);
    }
    sentLogCount = logs.length;
    broadcastSnapshot();
  }

  /**
   * 战斗中迟入（join-in-progress）的追平补发
   *
   * 快照给当前这一帧、日志给最近 N 条尾巴，两样都是**单点**下发给新来的那一位，
   * 不影响其他人。镜像侧是「快照覆盖 + 按 battleLogId 去重追加」，因此补发与后续
   * 正常流式下发天然幂等，不会有重复行。
   */
  function catchUpPeer(peerId: string): void {
    if (disposed) return;
    if (!combat.isInCombat && !combat.combatResult) return;
    if (!room.sendSnapshot(peerId, buildSnapshot())) return;
    const logs = combat.combatLogs;
    const from = Math.max(0, logs.length - LOG_TAIL_LIMIT);
    for (let i = from; i < logs.length; i += 1) {
      const entry = toLogEntry(i);
      if (entry) room.sendCombatLog(peerId, entry);
    }
  }

  // ==================== 队友回合 ====================

  function clearTurnTimer(): void {
    if (turnTimer === null) return;
    clearTimeout(turnTimer);
    turnTimer = null;
  }

  /** 结束等待（无论行动是否成立都要推进，否则先攻序停摆） */
  function finishPartyTurn(unitId: string, kind: 'defend' | 'skip'): void {
    clearTurnTimer();
    if (awaitingUnitId !== unitId) return;
    awaitingUnitId = '';
    combat.applyRemotePartyAction(unitId, { kind });
  }

  function beginPartyTurn(unitId: string): void {
    if (disposed) return;
    clearTurnTimer();
    awaitingUnitId = unitId;
    // 先发快照：队友端据此把 `isMyTurn` 点亮，否则要等自己发意图才有反馈
    broadcastSnapshot();
    const peerId = unitId.slice(PARTY_PREFIX.length);
    const member = room.members.find(m => m.peerId === peerId);
    if (!member || member.connectionState !== 'connected') {
      // 成员不存在或已判掉线：直接代打跳过。掉线判定本身已经静默了 10 秒，
      // 再把回合挂 30 秒等于全队干等（弱网下战斗不卡死，N3 验收项）；
      // 链路恢复后该队友会在下一轮先攻序里正常行动
      finishPartyTurn(unitId, 'skip');
      return;
    }
    turnTimer = setTimeout(() => {
      turnTimer = null;
      finishPartyTurn(unitId, 'defend');
    }, room.rules.turnTimeoutMs);
  }

  // ==================== 对战（N5） ====================

  /**
   * 轮到对手化身行动：等远程意图，超时按防御代打
   *
   * 与 `beginPartyTurn` 同构（同一套「先广播快照点亮按钮 → 定时器代打 → 意图到达即清」），
   * 差别只在等待对象是敌方侧的化身单位、代打动作走 combat 的远控敌方代打入口。
   */
  function beginDuelTurn(enemyId: string): void {
    if (disposed) return;
    clearTurnTimer();
    awaitingUnitId = enemyId;
    broadcastSnapshot();
    const unit = combat.remoteEnemyUnits.find(u => u.enemyId === enemyId);
    const member = unit ? room.members.find(m => m.peerId === unit.peerId) : undefined;
    if (!member || member.connectionState !== 'connected') {
      // 对手已判掉线：不能把回合挂在超时上干等，直接代打防御继续对局（不计超时连击）
      finishDuelTurn(enemyId, false);
      return;
    }
    turnTimer = setTimeout(() => {
      turnTimer = null;
      finishDuelTurn(enemyId, true);
    }, room.rules.turnTimeoutMs);
  }

  /**
   * 结束对对手化身的等待（意图到达的路径自行清令牌）
   *
   * `timedOut` 区分两种代打来源：**超时**计入连击（第 1 次防御、连续第 2 次判负），
   * **掉线**不计（链路没了不是「不肯行动」，离席另有中断收场路径）。
   */
  function finishDuelTurn(enemyId: string, timedOut: boolean): void {
    clearTurnTimer();
    if (awaitingUnitId !== enemyId) return;
    awaitingUnitId = '';
    if (timedOut) {
      duelTimeoutStreak.avatar += 1;
      if (duelTimeoutStreak.avatar >= DUEL_TIMEOUT_STREAK_LIMIT) {
        // 连续第二次超时：直接判客侧负，不再代打防御
        duelEndReason = NET_DUEL_END_REASONS.guestTimeout;
        void combat.endCombat('victory');
        return;
      }
    }
    combat.defendForRemoteEnemyTimeout(enemyId);
  }

  /** 清房主回合时限定时器 */
  function clearHostTurnTimer(): void {
    if (hostTurnTimer === null) return;
    clearTimeout(hostTurnTimer);
    hostTurnTimer = null;
  }

  /**
   * 武装房主自己回合的时限（仅对战房间，N6）
   *
   * 与化身同规则：第 1 次超时强制防御代打、连续第 2 次判己方负——时限只对 PvP
   * 房间生效，协作与单机游玩零影响。
   */
  function armHostTurnTimer(): void {
    clearHostTurnTimer();
    hostTimedOutThisTurn = false;
    hostTurnTimer = setTimeout(() => {
      hostTurnTimer = null;
      hostTimedOutThisTurn = true;
      duelTimeoutStreak.host += 1;
      if (duelTimeoutStreak.host >= DUEL_TIMEOUT_STREAK_LIMIT) {
        duelEndReason = NET_DUEL_END_REASONS.hostTimeout;
        void combat.endCombat('defeat');
        return;
      }
      void combat.playerAction({ type: 'defend' });
    }, room.rules.turnTimeoutMs);
  }

  /**
   * 房主回合计时器跟手（回合归属变化时调）
   *
   * 回合落到 `player` 即武装；离开 `player` 即解除——离开时若是正常行动
   * （非定时器代打）则清零连击，「连续超时」只数真正挂钟的回合。
   */
  function syncHostTurnWatch(): void {
    if (!isDuelRoom() || !duelEnemyId || duelAborted) return;
    if (combat.combatResult || !combat.isInCombat) {
      clearHostTurnTimer();
      return;
    }
    if (combat.turn === 'player') {
      armHostTurnTimer();
      return;
    }
    if (hostTurnTimer !== null) {
      clearHostTurnTimer();
      if (!hostTimedOutThisTurn) duelTimeoutStreak.host = 0;
    }
  }

  /** 记一条本机战绩（落库失败与否不可确证，见 `duelResultRecorded` 的口径说明） */
  function recordDuelResult(message: string): void {
    void useLogStore().addLogEntry({
      id: generateLogId(),
      timestamp: Date.now(),
      type: 'combat',
      message,
      icon: 'game-icons:crossed-swords'
    });
  }

  /**
   * 开始一场对战
   *
   * 顺序不可调：**先登记远控单位、再开战**——先攻序建好后若发现该单位不是远控单位，
   * 它就会按怪物 AI 自己出招（等于房主自动替对手行动）。
   */
  async function startDuel(): Promise<NetDuelStartResult> {
    if (disposed) return { ok: false, message: '联机运行时已关闭' };
    if (!room.isHost) return { ok: false, message: '只有房主能开始对战' };
    if (!isDuelRoom()) return { ok: false, message: '当前房间不是对战房间' };
    if (combat.isInCombat) return { ok: false, message: '已在战斗或对局中' };
    // 人数门禁读 `guestMembers`（选手视图，N6 余项）：观战者已被该 computed 过滤，
    // 「一个对手」的判定天然无视围观人数，观战多寡不挡开局
    const guests = room.guestMembers;
    if (guests.length !== 1) return { ok: false, message: '对战需要一名对手，当前没有已连入的对手' };
    const guest = guests[0];
    if (guest.connectionState !== 'connected') return { ok: false, message: '对手链路尚未就绪，请稍候' };
    const snap = guest.character;
    if (!snap) return { ok: false, message: '对手角色数据尚未就绪，请稍候' };
    // 等级带（N6 收口：规则位自建房起就在协商，此前从未真正挡过人；0=不校验）
    const band = room.rules.levelBand;
    if (band > 0 && Math.abs(character.level - snap.level) > band) {
      return { ok: false, message: `双方等级差超过房间规则允许的范围（±${band} 级），无法开始对战` };
    }
    // 面板复算（N6，设计稿 8.3）：对战不吃自报面板，复算不过直接拒入
    const verified = await verifyGuestPanel(snap);
    if (!verified.ok) {
      return { ok: false, message: `面板复算未通过：${verified.reason}，对手无法入场` };
    }
    // 数值采用房主复算值（8.3 第 3 条）：声明值到此作废，化身只会和复算面板一样强
    const trusted: NetCharacterSnapshot = { ...snap, stats: verified.stats, attributes: verified.attributes };

    const enemyId = room.avatarUnitId(guest.peerId);
    const avatar = buildAvatarEnemy(trusted, { enemyId, nick: guest.nick });
    if (!enemyStore.registerEnemyInstance(avatar)) {
      return { ok: false, message: '对手化身注册失败，请重新生成邀请码' };
    }
    const maxMana = avatarMaxMana(trusted);
    combat.setRemoteEnemyUnits([{ enemyId, peerId: guest.peerId, mana: maxMana, maxMana }]);
    // N6 余项：宠物状态整体重置（上一局若有残影记录/冷却，这里一并抹平），
    // 上下文按复算结果重建——`verified.pet` 缺省（非召唤职业）即本局无宠物
    combat.clearRemotePets();
    duelEnemyId = enemyId;
    duelOpponentNick = guest.nick || '对手';
    duelAborted = false;
    duelEndReason = '';
    hostTimedOutThisTurn = false;
    duelTimeoutStreak.avatar = 0;
    duelTimeoutStreak.host = 0;
    duelPetCtx = snap.build
      ? buildDuelPetContext(verified, snap.build.classId, snap.build.talentAllocations, snap.level, guest.peerId, enemyId, guest.nick)
      : null;

    // 中立场地：无区域战利品池；友谊赛零奖励（设计稿 8.4）
    await combat.startCombat([avatar], { lootPool: null, noRewards: true });
    room.setPhase('dungeon');

    const sent = room.sendDuelStart(guest.peerId, {
      combatId: combat.combatId,
      myUnitId: enemyId,
      opponentName: room.nick || '房主',
      opponentLevel: character.level,
      consumablesDisabled: NET_PVP_CONSUMABLES_DISABLED,
      skillIds: [...snap.skillIds]
    });
    if (!sent) return { ok: false, message: '开局通知发送失败，请检查对手链路' };
    // N6 余项：观战者同发开局帧（`spectator: true` → 观战运行时不进 duel 视角翻转，
    // myUnitId / skillIds 对其无意义，仅用于对局横幅与规则徽标）；
    // 尽力而为——观战链路失败不影响对局本身
    for (const watcher of room.spectatorMembers) {
      room.sendDuelStart(watcher.peerId, {
        combatId: combat.combatId,
        myUnitId: '',
        opponentName: room.nick || '房主',
        opponentLevel: character.level,
        consumablesDisabled: NET_PVP_CONSUMABLES_DISABLED,
        skillIds: [],
        spectator: true
      });
    }
    return { ok: true };
  }

  /**
   * 按「中断」收场本局对战（对手离席）
   *
   * 对手已经不在，它的化身永远等不到意图，回合会一直挂在超时上；因此由房主这侧
   * 主动结束战斗（复用现成的脱离战斗路径），并记一条中断战绩。
   * **不**下发 `duel_result`：对方已断开，发也没人收；战绩按「存活一侧各自本地判定」
   * 的口径各记各的，不做二次协商。
   */
  function abortDuel(): void {
    if (!duelEnemyId || duelAborted) return;
    duelAborted = true;
    clearTurnTimer();
    clearHostTurnTimer();
    awaitingUnitId = '';
    if (combat.isInCombat) void combat.playerAction({ type: 'flee' });
  }

  /** 房主本地投降（确定生效，不复用概率制的 flee） */
  function forfeitDuel(): boolean {
    if (disposed) return false;
    if (!isDuelRoom() || !duelEnemyId || duelAborted || !combat.isInCombat) return false;
    duelEndReason = NET_DUEL_END_REASONS.hostSurrender;
    clearHostTurnTimer();
    void combat.endCombat('defeat');
    return true;
  }

  // ==================== 意图处理 ====================

  /** 对战意图：单位是敌方侧化身，目标由房主侧单点决定，不采信客侧 targetId */
  function handleDuelIntent(envelope: NetTypedEnvelope<'intent'>, peerId: string): void {
    const enemyId = room.avatarUnitId(peerId);
    const member = room.members.find(m => m.peerId === peerId);
    if (!member) {
      room.sendIntentReject(peerId, 'not_member', envelope.seq);
      return;
    }
    // 投降走在回合归属门禁**之前**：投降任何时刻都该被受理（包括不是自己回合时），
    // 对局态门禁由「本局存在对手化身且未收场」承担
    if (envelope.payload.kind === 'surrender') {
      if (envelope.payload.unitId !== enemyId) {
        room.sendIntentReject(peerId, 'not_member', envelope.seq);
        return;
      }
      if (!duelEnemyId || duelAborted || !combat.isInCombat) {
        room.sendIntentReject(peerId, 'illegal_intent', envelope.seq);
        return;
      }
      duelEndReason = NET_DUEL_END_REASONS.guestSurrender;
      void combat.endCombat('victory');
      return;
    }
    // 幂等令牌 + 引擎回合归属双判：意图命中后先清令牌再执行，
    // 同一回合的第二条意图必然落在这道门禁上（否则一次回合打两下）
    if (awaitingUnitId !== enemyId || combat.currentTurnUnitId !== enemyId) {
      room.sendIntentReject(peerId, 'not_your_turn', envelope.seq);
      return;
    }
    const check = validateIntent({
      payload: envelope.payload,
      unitId: enemyId,
      skillIds: member.character?.skillIds ?? [],
      mode: 'pvp'
    });
    if (!check.ok) {
      room.sendIntentReject(peerId, check.code, envelope.seq);
      return;
    }
    // N6 余项：召唤意图单独成线。分流点必须在「消费回合」的动作**之前**——
    // 召唤的合法拒绝（重召冷却等）要保留回合给客侧改走防御/普攻，
    // 回合消费由 `handleDuelSummon` 在门禁全过后自行完成。
    const data = check.data;
    if (data.kind === 'summon') {
      handleDuelSummon(peerId, envelope.seq, enemyId, data.petId);
      return;
    }
    // 引擎意图只认四动作（surrender 已在最前收口、summon 刚分流走）：
    // 显式收窄后交给引擎，旧房主语义下其余 kind 一律显式回执而非静默错喂
    if (data.kind !== 'attack' && data.kind !== 'skill' && data.kind !== 'defend' && data.kind !== 'skip') {
      room.sendIntentReject(peerId, 'illegal_intent', envelope.seq);
      return;
    }
    const intent: CombatPartyIntent = { ...check.data, kind: data.kind };
    clearTurnTimer();
    awaitingUnitId = '';
    // 意图受理即视为「本回合有行动」，超时连击清零
    duelTimeoutStreak.avatar = 0;
    const result = combat.applyRemoteEnemyAction(enemyId, intent);
    if (!result.success) {
      room.sendIntentReject(peerId, 'illegal_intent', envelope.seq);
    }
  }

  /**
   * 召唤意图（N6 余项）：门禁四连 → 实例化落地 → 消费该回合
   *
   * 门禁次序（每道对应口径中的一类显式 `illegal_intent` 拒绝）：
   * 1. 本局对手带宠物上下文且该 peer 是主人（非召唤职业 / 不在对局即拒）；
   * 2. petId 落在**已验证解锁集**内（表外或跨职业在开局第五道就已被拒，
   *    这里是运行时白名单的最后一道闸）；
   * 3. 该 peer 场上无存活宠物（v1 一人一宠，不做编队/切换）；
   * 4. 重召冷却已清零（阵亡冷却期内禁止「死亡即免费满血重召」，单机同款惩罚）。
   *
   * 与普普通意图的根本差异：清定时器 / 清令牌 / 清连击放在全部门禁之后——
   * 召唤本身就是该回合的行动，成立后立刻收回回合（`finishRemoteEnemyTurn`），
   * 任一拒绝则回合原样留在客侧手里。
   */
  function handleDuelSummon(peerId: string, seq: number, enemyId: string, petId: string | undefined): void {
    const rejectSummon = (): void => {
      room.sendIntentReject(peerId, 'illegal_intent', seq);
    };
    if (!duelPetCtx || duelPetCtx.peerId !== peerId || duelPetCtx.avatarEnemyId !== enemyId) {
      rejectSummon();
      return;
    }
    if (!petId || !duelPetCtx.unlockedPets.includes(petId)) {
      rejectSummon();
      return;
    }
    if (combat.findRemotePetUnitByPeer(peerId)) {
      rejectSummon();
      return;
    }
    if (combat.getRemotePetResummonCooldown(peerId) > 0) {
      rejectSummon();
      return;
    }
    // 实例化：宠物等级 = 主人等级 + 养成附加等级（`getPetLevel` 同口径），
    // 养成三元组用 `verifyPetBuild` 归一化后的值，缺省按零养成
    const growth = duelPetCtx.growthByPetId[petId] ?? { exp: 0, bonusLevel: 0, affinity: 0 };
    const petType = petId as PetType;
    const instance = createPetInstance(petType, duelPetCtx.ownerLevel + growth.bonusLevel, growth);
    const damageType = getPetDamageType(duelPetCtx.owner);
    const petEnemyId = petUnitId(peerId);
    const enemy = buildRemotePetEnemy({
      enemyId: petEnemyId,
      pet: instance,
      icon: getPetDefinition(petType).icon,
      nick: duelPetCtx.nick,
      critChance: duelPetCtx.critChance,
      attackType: damageType
    });
    if (!enemyStore.registerEnemyInstance(enemy)) {
      rejectSummon();
      return;
    }
    const unit: CombatRemotePetUnit = {
      enemyId: petEnemyId,
      peerId,
      avatarEnemyId: duelPetCtx.avatarEnemyId,
      petId: petType,
      owner: duelPetCtx.owner,
      instance,
      attackBonus: duelPetCtx.attackBonus,
      damageType,
      petDamageMultiplier: duelPetCtx.petDamageMultiplier
    };
    const result = combat.summonRemotePet(unit);
    if (!result.success) {
      // 引擎侧拒绝（不在战斗中 / 已在场等）：回滚刚注册的实例，不给敌库留幽灵
      enemyStore.deleteEnemy(petEnemyId);
      rejectSummon();
      return;
    }
    // 召唤成立才算「本回合有行动」：清超时定时器、清幂等令牌、清连击
    clearTurnTimer();
    awaitingUnitId = '';
    duelTimeoutStreak.avatar = 0;
    // 收回该化身回合（判定 + 推进）。此刻回合归属刚被入口门禁确认，
    // 失败仅可能是竞态，召唤已成立不回滚，回合交给下一次派发/超时自然收口
    combat.finishRemoteEnemyTurn(enemyId);
  }

  /**
   * 协作召唤意图（N6 收尾：协作客侧宠物并入房主引擎）
   *
   * 与对战召唤同一套引擎原语（宠物实体挂 enemyStore + `remotePetUnits` 注册表 +
   * 房主 AI 代走 + 轮头 tick + 重召冷却），差别只在**信任模型**与**阵营**：
   * 协作队友的数值按既有口径直接采信自报快照（与队友单位同一处理，不过四道
   * 面板复算），因此这里只做第五道 `verifyPetBuild` 的结构合法性校验（职业 /
   * 解锁集归属 / 养成区间），派生值现算现用、不缓存上下文。
   *
   * 门禁次序与 `handleDuelSummon` 逐字对齐：结构 → 白名单 → 在场唯一 → 冷却，
   * 任一不过即显式回执且**保留回合**（客侧可改走普攻 / 防御 / 技能）。
   *
   * @param unitId - 该 peer 的玩家侧队友单位 ID（召唤成立即结束该回合）
   */
  function handleCoopSummon(
    peerId: string,
    seq: number,
    unitId: string,
    petId: string | undefined,
    member: NetMember
  ): void {
    const rejectSummon = (): void => {
      room.sendIntentReject(peerId, 'illegal_intent', seq);
    };
    const snap = member.character;
    const build = snap?.build;
    if (!snap || !build || !petId) {
      rejectSummon();
      return;
    }
    const verified = verifyPetBuild(build);
    const pet = verified.ok ? verified.pet : null;
    if (!pet || !pet.unlockedPets.includes(petId)) {
      rejectSummon();
      return;
    }
    if (combat.findRemotePetUnitByPeer(peerId) || combat.getRemotePetResummonCooldown(peerId) > 0) {
      rejectSummon();
      return;
    }
    const growth = pet.growthByPetId[petId] ?? { exp: 0, bonusLevel: 0, affinity: 0 };
    const petType = petId as PetType;
    const instance = createPetInstance(petType, snap.level + growth.bonusLevel, growth);
    const damageType = getPetDamageType(pet.owner);
    const petEnemyId = petUnitId(peerId);
    const nick = (member.nick || '').trim();
    const enemy = buildRemotePetEnemy({
      enemyId: petEnemyId,
      pet: instance,
      icon: getPetDefinition(petType).icon,
      nick,
      critChance: calculatePetCritChance(pet.owner, snap.stats),
      attackType: damageType,
      friendly: true
    });
    if (!enemyStore.registerEnemyInstance(enemy)) {
      rejectSummon();
      return;
    }
    const unit: CombatRemotePetUnit = {
      enemyId: petEnemyId,
      peerId,
      avatarEnemyId: unitId,
      petId: petType,
      owner: pet.owner,
      instance,
      attackBonus: calculatePetOwnerAttackBonus(pet.owner, snap.attributes),
      damageType,
      petDamageMultiplier: calculateTalentEffects(build.classId, build.talentAllocations).petDamageMultiplier ?? 0,
      side: 'friendly',
      ownerName: nick || '队友'
    };
    const result = combat.summonRemotePet(unit);
    if (!result.success) {
      enemyStore.deleteEnemy(petEnemyId);
      rejectSummon();
      return;
    }
    // 与 `handleDuelSummon` 同一时序教训：清理动作放在门禁全过、召唤已成立之后，
    // 合法拒绝的回合原样留在客侧手里
    clearTurnTimer();
    awaitingUnitId = '';
    combat.finishRemotePartyTurn(unitId);
  }

  function handleIntent(envelope: NetEnvelope, peerId: string): void {
    if (envelope.type !== 'intent') return;
    // 观战只读收口（N6 余项）：观战者没有任何单位，一切战斗意图显式拒绝
    // （`read_only`，绝不静默丢弃）；放在房型分叉之前，两种房型的判据只此一处
    if (room.members.find(m => m.peerId === peerId)?.spectator === true) {
      room.sendIntentReject(peerId, 'read_only', envelope.seq);
      return;
    }
    if (isDuelRoom()) {
      handleDuelIntent(envelope, peerId);
      return;
    }
    const unitId = room.partyUnitId(peerId);
    const member = room.members.find(m => m.peerId === peerId);
    if (!member) {
      room.sendIntentReject(peerId, 'not_member', envelope.seq);
      return;
    }
    if (combat.currentTurnUnitId !== unitId) {
      room.sendIntentReject(peerId, 'not_your_turn', envelope.seq);
      return;
    }
    const check = validateIntent({
      payload: envelope.payload,
      unitId,
      skillIds: member.character?.skillIds ?? []
    });
    if (!check.ok) {
      room.sendIntentReject(peerId, check.code, envelope.seq);
      return;
    }
    // N6 余项：协作执行面只认四动作；N6 收尾：summon 已对协作放行（客侧宠物并入），
    // 在收窄之前单独分流——合法拒绝要保留回合，回合消费由 `handleCoopSummon` 自行完成
    const coopIntent = check.data;
    if (coopIntent.kind === 'summon') {
      handleCoopSummon(peerId, envelope.seq, unitId, coopIntent.petId, member);
      return;
    }
    if (coopIntent.kind !== 'attack' && coopIntent.kind !== 'skill' && coopIntent.kind !== 'defend' && coopIntent.kind !== 'skip') {
      room.sendIntentReject(peerId, 'illegal_intent', envelope.seq);
      return;
    }
    const intent: CombatPartyIntent = { ...check.data, kind: coopIntent.kind };
    clearTurnTimer();
    awaitingUnitId = '';
    const result = combat.applyRemotePartyAction(unitId, intent);
    if (!result.success) {
      room.sendIntentReject(peerId, 'illegal_intent', envelope.seq);
    }
  }

  function handleMessage(envelope: NetEnvelope): void {
    if (envelope.type === 'intent') handleIntent(envelope, envelope.from);
  }

  // ==================== 结算下发 ====================

  /**
   * 按参与人数均分经验与金币，逐人下发
   *
   * 房主自己走既有的单机发奖链（`endCombat` 内已完成），这里**只**给队友下发，
   * 队友端各自落本地档。余数归房主（房主是发起方，也便于对账）。
   */
  function sendSettlements(result: string): void {
    const guests = room.guestMembers;
    if (guests.length === 0) return;
    const participants = guests.length + 1;
    const victory = result === 'victory';
    const exp = victory ? Math.floor(combat.expGained / participants) : 0;
    const gold = victory ? Math.floor(combat.goldGained / participants) : 0;
    const loot: NetLootWire[] = victory
      ? combat.combatLoot.map(entry => ({
          itemId: entry.itemId,
          itemName: entry.itemName,
          count: entry.amount
        }))
      : [];
    for (const guest of guests) {
      room.sendSettlement(guest.peerId, {
        combatId: combat.combatId,
        result: result as NetCombatOutcome,
        exp,
        gold,
        loot
      });
    }
  }

  // ==================== 接线 ====================

  const unsubscribe = room.subscribe(handleMessage);
  eventBus.onGroup(GROUP, GameEvents.NET_PARTY_TURN, ({ unitId }) => beginPartyTurn(unitId));
  // N5：轮到对手化身（引擎侧不做 AI，只发最小信号），在此等待远程意图或超时按防御代打
  eventBus.onGroup(GROUP, GameEvents.NET_ENEMY_TURN, ({ unitId }) => beginDuelTurn(unitId));
  // 队友链路就绪（首次入房 / 掉线后链路恢复都会走这里）：战斗中补发快照与日志尾巴。
  // 与探索侧 `NET_PEER_CONNECTED → sendExploreState` 是同一条「新人 / 归队即补全量」的路数
  eventBus.onGroup(GROUP, GameEvents.NET_PEER_CONNECTED, ({ peerId }) => catchUpPeer(peerId));
  // N5：对战中对手永久离线 → 按中断收场（否则回合永远挂在它身上）
  eventBus.onGroup(GROUP, GameEvents.NET_PEER_LEFT, ({ peerId }) => {
    // 协作（N6 收尾）：队友携宠离场 → 立刻摘掉宠物（先攻序里不能留一个
    // 永远等不到意图的顺位）。协作没有「按中断收场」的对局语义，摘宠即收口
    if (!isDuelRoom()) {
      combat.removeRemotePetForOwnerExit(peerId);
      return;
    }
    if (!duelEnemyId || duelAborted) return;
    const unit = combat.remoteEnemyUnits.find(u => u.enemyId === duelEnemyId);
    if (unit && unit.peerId === peerId) abortDuel();
  });
  eventBus.onGroup(GROUP, GameEvents.COMBAT_RESULT_FINALIZED, ({ result }) => {
    clearTurnTimer();
    clearHostTurnTimer();
    awaitingUnitId = '';
    broadcastSnapshot();
    if (duelEnemyId) {
      // 对战**不走** `sendSettlements`：友谊赛零奖励，若照协作路径发一条 0 收益结算，
      // 客侧 `applySettlement` 会照样跑一次 `persistCharacter()` 并把镜像置成「有结算」，
      // 等于一次无意义写档 + 一次「已到账」谎报。
      const opponent = duelOpponentNick || '对手';
      if (duelAborted) {
        recordDuelResult(duelInterruptedLogText(opponent));
      } else {
        const outcome = duelOutcomeFromCombatResult(result) as NetDuelOutcome;
        recordDuelResult(duelOutcomeLogText(outcome, opponent, duelEndReason || undefined));
        const guest = room.guestMembers[0];
        if (guest) {
          room.sendDuelResult(guest.peerId, {
            combatId: combat.combatId,
            outcome,
            ...(duelEndReason ? { reason: duelEndReason } : {})
          });
        }
        // N6 余项：观战者同收结果帧。`outcome` 恒为房主视角原值 + `spectator: true`
        // 标记——观战运行时以「房主胜 / 客方胜 / 平局」中立词渲染，**不得**取反
        for (const watcher of room.spectatorMembers) {
          room.sendDuelResult(watcher.peerId, {
            combatId: combat.combatId,
            outcome,
            ...(duelEndReason ? { reason: duelEndReason } : {}),
            spectator: true
          });
        }
      }
      duelEnemyId = '';
      duelOpponentNick = '';
      duelAborted = false;
      duelEndReason = '';
      duelTimeoutStreak.avatar = 0;
      duelTimeoutStreak.host = 0;
      hostTimedOutThisTurn = false;
      combat.setRemoteEnemyUnits([]);
      // N6 余项：宠物注册表/冷却与上下文随对局一并收口（宠物敌人实例本身
      // 已在 `enemyIds` 里，由 `cleanup` 逐个回收，这里不重复删）
      combat.clearRemotePets();
      duelPetCtx = null;
      return;
    }
    sendSettlements(result);
  });
  // 战斗状态机接线：
  // - 进入战斗：重置日志游标并下发初始快照（先攻序已由引擎在本轮同步建好，此刻不能改阵容）
  // - 离开战斗：按最新成员表重建队友单位，保证「战斗中途入房的队友」能在下一场进先攻序
  const stopCombatWatch = watch(
    () => combat.state,
    next => {
      if (next === 'fighting') {
        sentLogCount = 0;
        broadcastSnapshot();
        return;
      }
      syncPartyUnits();
    }
  );
  const stopLogWatch = watch(() => combat.combatLogs.length, () => flushLogs());
  const stopTurnWatch = watch(
    () => `${combat.turn}:${combat.turnCount}:${combat.currentTurnUnitId}`,
    () => {
      broadcastSnapshot();
      // N6：对战房间的房主回合时限跟手（非对战房间内部直接空转）
      syncHostTurnWatch();
    }
  );
  const stopMemberWatch = watch(
    () => room.members.map(m => `${m.peerId}|${m.nick}|${m.connectionState}`).join(','),
    () => syncPartyUnits()
  );

  syncPartyUnits();

  /**
   * N2 探索协作运行时（共享网格）
   *
   * 与战斗运行时同一生命周期、同一创建点：房主建房即同时持有「战斗裁决」与
   * 「网格裁决」两份权威，销毁房间时一起收口，避免「战斗运行时已销毁而网格仍在广播」。
   *
   * 对战房间**不创建**它：对战没有探索网格（设计稿 8.1），不创建就没人裁决探索意图，
   * 客侧即便发来 `explore_intent` 也无从改动本机探索状态 —— 比「创建了再靠开关拦」
   * 更可靠，因为拦截点少一处就可能漏一条。
   */
  const gridRuntime: NetGridHostRuntime | null = isDuelRoom() ? null : createNetGridHostRuntime();

  const selfHandle: NetHostRuntime = {
    startDuel,
    forfeitDuel,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearTurnTimer();
      clearHostTurnTimer();
      awaitingUnitId = '';
      unsubscribe();
      gridRuntime?.dispose();
      // 监听器随运行时一并清理：同一房间生命周期内若只靠 roomStore.dispose 清空本组，
      // 「运行时销毁但房间仍在」的窗口里重复创建运行时就会累积监听（回合双份代打）
      eventBus.clearGroup(GROUP);
      stopCombatWatch();
      stopLogWatch();
      stopTurnWatch();
      stopMemberWatch();
      combat.setPartyUnits([]);
      // 离房即退出对战语义：远控单位集合清空后，先攻序的远控分支与 AI 守卫同时失效，
      // 下一场战斗（可能是纯单机 PvE）不会残留任何对战痕迹
      combat.setRemoteEnemyUnits([]);
      combat.clearRemotePets();
      duelPetCtx = null;
      duelEnemyId = '';
      duelOpponentNick = '';
      duelAborted = false;
      if (activeHost === selfHandle) activeHost = null;
      sentLogCount = 0;
    }
  };
  activeHost = selfHandle;
  return selfHandle;
}
