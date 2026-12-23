/**
 * @fileoverview 术士召唤系统 Pinia Store（Phase 6.4）
 * @description 集中管理召唤物状态、灵魂碎片消耗和回合推进。
 *              纯函数逻辑位于 service.ts，本文件只负责状态管理和副作用。
 * @module combat/pets
 */
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
// P3-3：演出反馈信号（召唤/阵亡/可重新召唤）
import { eventBus, GameEvents } from '@/modules/bus';
import type { PetInstance, PetSkill, PetSystemState, Pet, PetType, PetOwner, PetGrowthMap, PetStance } from './types';
// P2-2：角色存档宠物数据（结构性类型，character 模块定义，仅类型导入无运行时依赖）
import type { CharacterPetData } from '@/modules/character';
import { PET_SUMMON_CONFIG } from './types';
import {
  canSummonPet,
  canDismissPet,
  createInitialPetState,
  damagePet,
  healPet,
  dismissPet,
  getActivePetDefinition,
  getActivePetSoulShardCost,
  isPetDead,
  isSkillReady,
  selectPetAction,
  setSkillCooldown,
  summonPet,
  tickPetTurn,
  petDied,
  unlockPet as unlockPetFn,
  lockPet as lockPetFn,
  getPetDefinition,
  filterPetIdsByOwner,
  getPetOwnerOf,
  getSummonablePetDefinitions,
  getGrowth,
  getPetLevel,
  gainPetExp,
  changePetAffinity,
  rollTamePet,
} from './service';
import { WARLOCK_PETS } from './warlockPets';
import { HUNTER_PETS } from './hunterPets';

/**
 * 默认所有者职业（宠物系统无人物归属时的兜底值）
 *
 * P20-009：只有 `resetForCharacter`（换一整套养成）会把它写回状态；
 * 战斗级 `reset()` 属于「一场战斗结束」，owner 是角色级数据，不得用该兜底值覆盖。
 */
const DEFAULT_PET_OWNER: PetOwner = 'warlock';

/**
 * 术士召唤系统 Store
 *
 * 使用方式：
 * 1. 战斗开始时调用 `initialize(level)` 初始化状态
 * 2. 玩家召唤时调用 `summon(petType, soulShardSystem)` 并传入灵魂碎片系统
 * 3. 召唤物行动时调用 `petTakeAction()` 获取选择的技能
 * 4. 召唤物受伤时调用 `takeDamage(amount)`
 * 5. 回合结束时调用 `tickTurn()` 推进状态
 * 6. 战斗结束时调用 `reset()`
 */
export const usePetStore = defineStore('warlock-pets', () => {
  // ============================================================
  // 状态
  // ============================================================

  const state = ref<PetSystemState>(createInitialPetState());
  /** 当前主人等级（用于创建宠物实例） */
  const currentLevel = ref<number>(1);
  /** 当前所有者职业（决定加载哪套宠物数据） */
  const currentOwner = ref<PetOwner>(DEFAULT_PET_OWNER);
  /**
   * 宠物养成数据（P2-1：经验/额外等级/亲密度，长线数据）
   *
   * 战斗结束（reset）不清空；P2-2 随角色存档持久化。
   */
  const growth = ref<PetGrowthMap>({});
  /** 本场战斗参战过的宠物（P2-1：不参战衰减判定） */
  const lastParticipated = ref<PetType | null>(null);
  /**
   * 宠物姿态（P3-1：指令面板）
   *
   * active=按 AI 策略行动，defensive=护卫主人，passive=仅指令驱动。
   * 每场战斗开始（initialize）重置为主动。
   */
  const stance = ref<PetStance>('active');
  /** 指令攻击目标（P3-1：敌人 ID，目标存活期间持续集火） */
  const commandTarget = ref<string | null>(null);
  /** 指令技能（P3-1：技能 ID，就绪后立即使用并清除指令） */
  const commandSkill = ref<string | null>(null);
  /** 战斗日志回调（由战斗 Store 注入） */
  // P1-12 修复：函数引用不需要深度响应式，改用 shallowRef 避免不必要的响应式追踪
  const logCallback = shallowRef<((message: string) => void) | null>(null);

  // ============================================================
  // 计算属性
  // ============================================================

  /** 当前激活的宠物实例 */
  const activePet = computed<PetInstance | null>(() => state.value.activePet);

  /** 当前宠物是否存活 */
  const hasActivePet = computed<boolean>(() => {
    const pet = state.value.activePet;
    return pet !== null && !isPetDead(pet);
  });

  /** 已解锁的宠物列表（通用，术士返回 WarlockPet[]，猎人返回 HunterPet[]） */
  const unlockedPets = computed<Pet[]>(() =>
    state.value.unlockedPets.map(id => getPetDefinition(id))
  );

  /** 全部宠物定义（根据当前所有者职业返回对应数据） */
  const allPets = computed<Pet[]>(() =>
    currentOwner.value === 'warlock' ? Object.values(WARLOCK_PETS) : Object.values(HUNTER_PETS)
  );

  /** 当前激活宠物的定义 */
  const activePetDefinition = computed<Pet | null>(() =>
    getActivePetDefinition(state.value)
  );

  /** 当前激活召唤物的灵魂碎片消耗 */
  const activePetSoulShardCost = computed<number>(() =>
    getActivePetSoulShardCost(state.value)
  );

  // ============================================================
  // 内部辅助
  // ============================================================

  /**
   * 输出战斗日志（如果已注入回调）
   */
  function log(message: string): void {
    logCallback.value?.(message);
  }

  /**
   * 直接更新状态（用于不可变更新）
   */
  function updateState(newState: PetSystemState): void {
    state.value = newState;
  }

  /**
   * 直接更新激活的召唤物实例
   */
  function updateActivePet(pet: PetInstance | null): void {
    state.value = { ...state.value, activePet: pet };
  }

  // ============================================================
  // Actions
  // ============================================================

  /**
   * 初始化宠物系统（一场战斗开始）
   *
   * 根据主人职业加载对应的宠物数据（术士/猎人）。
   *
   * P14-203 修复：保留已解锁宠物，不覆盖为默认值。
   * P20-009 修复：解锁列表属角色级长线数据（exportPetData 落库），此处按「本职业默认列表
   * ∪ 既有解锁中属于本职业的部分」重建，不再以 `previousOwner === owner` 作为保留前提——
   * 一旦 owner 与解锁列表短暂不一致（如角色切换未走 resetForCharacter、存档含历史脏数据），
   * 旧实现会把整份既有解锁直接丢弃，天赋解锁与驯服所得（boar / cat）逐场丢失。
   * 跨职业时按 owner 过滤，既保留本职业已有解锁，也不把上一职业的解锁写进本角色存档。
   *
   * @param level - 主人等级
   * @param logFn - 战斗日志回调（可选）
   * @param owner - 所有者职业（默认 'warlock'，猎人传 'hunter'）
   */
  function initialize(level: number, logFn?: (message: string) => void, owner: PetOwner = DEFAULT_PET_OWNER): void {
    const previousUnlocked = state.value.unlockedPets;
    currentOwner.value = owner;
    state.value = createInitialPetState(owner);
    // P20-009：按定义表归属过滤，属于本 owner 的既有解锁（天赋解锁 / 驯服所得）无条件保留，
    // 不属于本 owner 的一律丢弃（顺带清理历史存档里的跨职业脏数据）
    for (const petId of filterPetIdsByOwner(previousUnlocked, owner)) {
      if (!state.value.unlockedPets.includes(petId)) {
        state.value = unlockPetFn(state.value, petId);
      }
    }
    currentLevel.value = level;
    lastParticipated.value = null;
    // P3-1：每场战斗重置姿态与指令
    stance.value = 'active';
    commandTarget.value = null;
    commandSkill.value = null;
    if (logFn) logCallback.value = logFn;
  }

  /**
   * 重置宠物系统（一场战斗结束时调用）
   *
   * P20-009 修复：只清「本场态」（激活宠物、重召冷却、主人等级、日志回调），
   * owner 与已解锁列表属角色级数据，原实现在此硬编码 `currentOwner='warlock'` 并按术士
   * 默认列表重建解锁列表，导致：
   * 1. 猎人每打完一场 owner 被改成 warlock，下一场 initialize 判为「跨职业」不再恢复旧解锁，
   *    天赋解锁与驯服所得（boar / cat）逐场丢失；
   * 2. 战斗结束到下一次 importPetData 之间的任一 persistCharacter，会经 exportPetData
   *    把术士默认解锁列表写进猎人存档并固化。
   * owner 与解锁列表的归属变更只发生在 initialize（进场）与 resetForCharacter（换角色）。
   */
  function reset(): void {
    state.value = { ...state.value, activePet: null, resummonCooldown: 0 };
    currentLevel.value = 1;
    logCallback.value = null;
  }

  /**
   * 角色级重置（P19-007：装配层 dispose / 角色切换时调用）
   *
   * 与 `reset()` 的分工：`reset()` 是「一场战斗结束」的重置，**必须保留**角色级数据
   * （`growth` / `lastParticipated` / `currentOwner` / 已解锁列表），否则战斗结束到下一次
   * `importPetData` 之间的任何 `persistCharacter` 都会把空养成、术士默认解锁写回当前角色存档。
   *
   * 角色切换属于「换了一整套养成」，角色级数据必须一并清空——否则 `petStore` 单例把上一角色
   * 的亲密度 / 经验 / `bonusLevel` / 解锁列表原样带给新角色，并经 provider 写进新角色的存档行，
   * 污染永久化。解锁列表清空而非回填默认值：新角色的默认列表由其职业在 `initialize` 时给出，
   * 天赋解锁与驯服所得由 `importPetData` 恢复。
   */
  function resetForCharacter(): void {
    clear();
    currentOwner.value = DEFAULT_PET_OWNER;
    growth.value = {};
    lastParticipated.value = null;
  }

  /**
   * 清空宠物状态（P1-2：非宠物职业门禁）
   *
   * 非猎人/术士职业战斗开始时不初始化宠物系统、不生成任何宠物状态
   * （无默认解锁列表），仅清空残留状态，防止角色切换后上一职业的宠物
   * 残留并进入先攻顺序。宠物职业请使用 initialize。
   */
  function clear(): void {
    state.value = { activePet: null, unlockedPets: [], resummonCooldown: 0 };
    currentLevel.value = 1;
    logCallback.value = null;
  }

  /**
   * 设置战斗日志回调
   */
  function setLogCallback(logFn: (message: string) => void): void {
    logCallback.value = logFn;
  }

  /**
   * 更新术士等级
   */
  function updateLevel(level: number): void {
    currentLevel.value = level;
  }

  /**
   * 加载宠物养成数据（P2-2：随角色存档恢复）
   */
  function setGrowth(data: PetGrowthMap): void {
    growth.value = { ...data };
  }

  /**
   * 切换宠物姿态（P3-1：指令面板）
   */
  function setStance(next: PetStance): void {
    stance.value = next;
    const names: Record<PetStance, string> = { active: '主动', defensive: '防御', passive: '被动' };
    log(`宠物姿态切换为${names[next]}`);
  }

  /**
   * 设置指令攻击目标（P3-1：目标存活期间持续集火；传 null 取消指令）
   */
  function setCommandTarget(enemyId: string | null): void {
    commandTarget.value = enemyId;
    log(enemyId ? '宠物指令：锁定攻击目标' : '宠物指令：取消锁定目标');
  }

  /**
   * 设置指令技能（P3-1：技能就绪后立即使用并自动清除指令；传 null 取消）
   */
  function setCommandSkill(skillId: string | null): void {
    commandSkill.value = skillId;
    if (skillId) {
      const pet = state.value.activePet;
      const skill = pet?.skills.find(s => s.id === skillId);
      log(`宠物指令：准备使用${skill?.name ?? '未知技能'}`);
    } else {
      log('宠物指令：取消技能指令');
    }
  }

  /**
   * 导出宠物数据供角色存档持久化（P2-2）
   *
   * 由 GameBootstrap 注入到 characterStore.setPetDataProvider，
   * 随 persistCharacter 一并写入 CharacterDataStorage.petData。
   */
  function exportPetData(): CharacterPetData {
    return {
      unlockedPets: [...state.value.unlockedPets],
      growth: JSON.parse(JSON.stringify(growth.value)) as PetGrowthMap,
      lastPetType: lastParticipated.value,
    };
  }

  /**
   * 从角色存档恢复宠物数据（P2-2：解除对天赋重建的单依赖）
   *
   * 解锁列表与养成数据直接来自存档；天赋 unlock_pet 仍在战斗开始时补充同步。
   *
   * @param data - 存档宠物数据（缺失即视为「该角色尚无宠物数据」，养成数据一并清空）
   */
  function importPetData(data?: CharacterPetData | null): void {
    // P19-007 修复：去掉 `if (!data) return` 早退。原实现在新角色（`petData` 为 undefined）
    // 时完全不改动状态，把上一角色的养成原样留在单例里，并经 provider 写进新角色存档行。
    // 现改「空数据即重置」：解锁列表仍由天赋链路在战斗开始时同步，故此处只重置养成侧。
    if (!data) {
      growth.value = {};
      lastParticipated.value = null;
      return;
    }
    growth.value = { ...(data.growth ?? {}) };
    for (const petType of data.unlockedPets ?? []) {
      if (!state.value.unlockedPets.includes(petType as PetType)) {
        state.value = unlockPetFn(state.value, petType as PetType);
      }
    }
    lastParticipated.value = (data.lastPetType as PetType | null) ?? null;
  }

  /**
   * 战斗结算钩子（P2-1：养成结算）
   *
   * - 胜利且宠物参战：获得战斗经验 × expGainRatio，亲密度 +affinityGainPerWin
   * - 未参战的已解锁宠物：亲密度 -affinityDecayUnused（不参战衰减）
   * - P17-016：猎人战胜可驯服敌人时按概率驯服新宠物（rollTamePet）
   *
   * @param battleExp - 本场战斗获得的经验总量
   * @param won - 是否战斗胜利
   * @param defeatedEnemyIds - 本场战斗击败的敌人 ID 列表（P17-016 驯服判定用，可缺省）
   */
  function onCombatEnd(battleExp: number, won: boolean, defeatedEnemyIds?: string[]): void {
    const active = state.value.activePet;
    const participated = active?.petId ?? lastParticipated.value;

    if (won && active) {
      const expGain = Math.floor(battleExp * PET_SUMMON_CONFIG.expGainRatio);
      growth.value = gainPetExp(growth.value, active.petId, expGain, currentLevel.value);
      growth.value = changePetAffinity(
        growth.value, active.petId, PET_SUMMON_CONFIG.affinityGainPerWin
      );
      log(`${active.name} 获得 ${expGain} 点经验，亲密度 +${PET_SUMMON_CONFIG.affinityGainPerWin}`);
    }

    // 不参战衰减：已解锁但本场未参战（含阵亡后离场）的宠物亲密度下降
    for (const petType of state.value.unlockedPets) {
      if (petType === participated) continue;
      growth.value = changePetAffinity(
        growth.value, petType, -PET_SUMMON_CONFIG.affinityDecayUnused
      );
    }

    // P17-016：猎人驯服——战胜可驯服敌人有概率将其驯为宠物（每场至多一只）
    if (won && defeatedEnemyIds && defeatedEnemyIds.length > 0) {
      const tamed = rollTamePet(defeatedEnemyIds, state.value.unlockedPets, currentOwner.value);
      if (tamed) {
        state.value = unlockPetFn(state.value, tamed);
        log(`驯服成功！${getPetDefinition(tamed).name} 加入了你的队伍`);
      }
    }
  }

  /**
   * 解锁新宠物（P21-009：补存在性与职业门禁）
   *
   * 解锁有三条入口且都在本入口汇合：任务奖励（`quest/store`）、天赋 `unlock_pet` 效果、
   * 战斗初始化时同步天赋解锁列表。任务奖励按区域开放给全职业，而配置里单条奖励可混装
   * 两职业的宠物（`config_quests.ts` 的 `['felhunter','cat']` / `['boar','succubus']`），
   * 修复前无条件写入：任意职业都收到「新的宠物加入了你的队伍！」日志并落库，而下一场
   * 战斗的 `initialize` 又按 owner 把这些跨职业条目丢弃（P20-009）——奖励日志与召唤窗不符。
   *
   * 职业判据由调用方传入而不是读 `currentOwner`：后者只在战斗 `initialize` 时赋值，
   * 任务 / 天赋解锁都发生在战斗外，此时它还是上一场战斗（或默认术士）的值。
   *
   * @param petType - 宠物类型 ID
   * @param owner - 期望的宠物所有者职业；`null` 表示当前角色没有宠物系统（一律拒绝）；
   *   省略表示调用方自行保证归属（天赋链路按职业树解锁），仅校验 ID 存在性
   * @returns 是否真的写入了解锁列表
   */
  function unlockPet(petType: PetType, owner?: PetOwner | null): boolean {
    const petOwner = getPetOwnerOf(petType);
    if (petOwner === null) {
      // 玩家侧只回中文；宠物类型 ID 是英文内部键，挪到 DEV 告警供排障
      log('解锁失败：不存在的宠物类型');
      if (import.meta.env.DEV) console.warn(`[宠物解锁] 不存在的宠物类型 ${petType}`);
      return false;
    }
    if (owner !== undefined && owner !== petOwner) {
      const ownerLabel = owner === 'hunter' ? '猎人' : owner === 'warlock' ? '术士' : '当前职业';
      log(`解锁失败：${getPetDefinition(petType).name} 不是${ownerLabel}可拥有的宠物`);
      // 战斗外的 log 回调为空，跨职业解锁在战斗外原本完全静默，开发期补一条可见告警
      if (import.meta.env.DEV) {
        console.warn(`[宠物解锁] 拒绝 ${petType}：归属 ${petOwner}，解锁方职业为 ${owner ?? '无宠物职业'}`);
      }
      return false;
    }
    updateState(unlockPetFn(state.value, petType));
    return true;
  }

  /** 锁定（移除解锁）宠物，天赋 unlearn 时回退 */
  function lockPet(petType: PetType): void {
    updateState(lockPetFn(state.value, petType));
  }

  /**
   * 检查是否可以召唤
   */
  function canSummon(petType: PetType, resourceAmount: number) {
    return canSummonPet(petType, state.value, resourceAmount);
  }

  /**
   * 召唤宠物
   *
   * 此方法不直接消耗资源，由调用方负责扣除资源。
   * 调用方应先调用 `canSummon` 检查可召唤性。
   *
   * @param petType - 目标宠物
   * @param resourceAmount - 当前资源数量（灵魂碎片或集中值，用于校验）
   * @returns 是否召唤成功
   */
  function summon(petType: PetType, resourceAmount: number): boolean {
    const check = canSummonPet(petType, state.value, resourceAmount);
    if (!check.canSummon) {
      log(`召唤失败：${check.reason}`);
      return false;
    }

    const petDef = getPetDefinition(petType);
    // P2-1：宠物等级 = 主人等级 + 额外养成等级，属性含亲密度系数
    const petLevel = getPetLevel(growth.value, petType, currentLevel.value);
    const newState = summonPet(state.value, petType, petLevel, getGrowth(growth.value, petType));
    updateState(newState);
    lastParticipated.value = petType;

    const resourceName = petDef.resourceType === 'soul_shard' ? '灵魂碎片' : '集中值';
    const cost = petDef.cost;
    // P14-208 修复：日志改为"需消耗"而非"消耗"，因为资源扣除由调用方负责
    log(`召唤了 ${petDef.name}（Lv.${petLevel}）！需消耗 ${cost} 个${resourceName}`);
    // P3-3：召唤演出反馈信号
    eventBus.emit(GameEvents.PET_SUMMONED, { name: petDef.name });
    return true;
  }

  /**
   * 解散当前召唤物
   */
  function dismiss(): void {
    const check = canDismissPet(state.value);
    if (!check.canDismiss) {
      log(`解散失败：${check.reason}`);
      return;
    }

    const petName = state.value.activePet?.name ?? '';
    updateState(dismissPet(state.value));
    log(`解散了 ${petName}`);
  }

  /**
   * 召唤物受到伤害
   *
   * @param damage - 原始伤害值
   */
  function takeDamage(damage: number): void {
    if (state.value.activePet === null) return;
    const pet = state.value.activePet;
    const newPet = damagePet(pet, damage);
    updateActivePet(newPet);

    log(`${pet.name} 受到 ${damage} 点伤害`);

    // 检查死亡（P1-3：死亡进入重召冷却，禁止死亡即免费满血重召）
    if (isPetDead(newPet)) {
      updateState(petDied(state.value));
      // P2-1：阵亡衰减亲密度（死亡惩罚的养成侧补充）
      growth.value = changePetAffinity(
        growth.value, pet.petId, -PET_SUMMON_CONFIG.affinityLossOnDeath
      );
      log(`${pet.name} 死亡！${PET_SUMMON_CONFIG.resummonCooldownTurns} 回合后可重新召唤（亲密度 -${PET_SUMMON_CONFIG.affinityLossOnDeath}）`);
      // P3-3：阵亡演出反馈信号
      eventBus.emit(GameEvents.PET_DIED, { name: pet.name });
    }
  }

  /**
   * 宠物恢复生命（P0-1：regen 等回复效果作用于宠物）
   *
   * @param amount - 治疗量
   */
  function heal(amount: number): void {
    if (state.value.activePet === null) return;
    const pet = state.value.activePet;
    updateActivePet(healPet(pet, amount));
  }

  /**
   * 召唤物行动
   *
   * 返回召唤物选择的技能，并自动设置技能冷却。
   * 调用方负责实际应用技能效果（造成伤害、施加减益等）。
   *
   * @returns 选择的技能（包含 id、name、damageMultiplier 等）
   */
  function petTakeAction(): PetSkill | null {
    if (state.value.activePet === null) return null;
    const pet = state.value.activePet;

    // P3-1：指令技能优先——就绪时立即使用并自动清除指令；
    // 未就绪（冷却中）时保持指令并按 AI 正常行动
    const commanded = commandSkill.value
      ? pet.skills.find(s => s.id === commandSkill.value)
      : undefined;
    let skill: PetSkill;
    if (commanded && isSkillReady(pet, commanded.id)) {
      skill = commanded;
      commandSkill.value = null;
    } else {
      skill = selectPetAction(pet);
    }

    // 设置技能冷却（如果是真实技能，非默认攻击）
    if (skill.id !== 'basic_attack') {
      updateActivePet(setSkillCooldown(pet, skill.id));
    }

    log(`${pet.name} 使用了 ${skill.name}`);
    return skill;
  }

  /**
   * 回合结束时推进状态
   *
   * 1. 减少技能冷却
   * 2. 减少持续时间
   * 3. 清理死亡或过期的召唤物
   */
  function tickTurn(): void {
    const oldPet = state.value.activePet;
    const prevCooldown = state.value.resummonCooldown;
    updateState(tickPetTurn(state.value));

    // 检测召唤物是否因持续到期而被清理
    const newPet = state.value.activePet;
    if (oldPet !== null && newPet === null) {
      // 仅在 tickPetTurn 未触发死亡日志时记录（死亡已在 takeDamage 中记录）
      if (oldPet.hp > 0 && oldPet.durationRemaining <= 1) {
        log(`${oldPet.name} 的召唤时间结束，返回了扭曲虚空`);
      }
    }

    // P1-3：重召冷却归零时提示可重新召唤（复活/重召反馈）
    if (prevCooldown > 0 && state.value.resummonCooldown === 0) {
      log('宠物已可以重新召唤');
      // P3-3：可重新召唤演出反馈信号
      eventBus.emit(GameEvents.PET_RESUMMON_READY, null);
    }
  }

  /**
   * 获取可召唤的宠物列表（根据当前资源数量，R-1 统一查询）
   */
  function getSummonable(resourceAmount: number): Pet[] {
    return getSummonablePetDefinitions(currentOwner.value, resourceAmount).filter(pet =>
      state.value.unlockedPets.includes(pet.id)
    );
  }

  return {
    // 状态
    state,
    currentLevel,
    currentOwner,
    growth,
    stance,
    commandTarget,
    commandSkill,
    // 计算属性
    activePet,
    hasActivePet,
    unlockedPets,
    allPets,
    activePetDefinition,
    activePetSoulShardCost,
    // Actions
    initialize,
    reset,
    resetForCharacter,
    clear,
    setLogCallback,
    updateLevel,
    setGrowth,
    exportPetData,
    importPetData,
    onCombatEnd,
    setStance,
    setCommandTarget,
    setCommandSkill,
    unlockPet,
    lockPet,
    canSummon,
    summon,
    dismiss,
    takeDamage,
    heal,
    petTakeAction,
    tickTurn,
    getSummonable,
  };
});
