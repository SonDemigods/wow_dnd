/**
 * 角色模块数据层
 *
 * 封装角色数据的 IndexedDB 操作，提供数据持久化能力
 *
 * P3-116 修复：GameState 操作（getGameState/saveGameState）已迁移到 GameStore，
 * 本模块不再直接访问 runtime_gameState 表。
 */
import { db as gameDb, dbService } from '@/modules/data';
import type { CharacterDataStorage } from './types';
import type { Character, CharacterListItem, CharacterPetData, Stats, RaceType, ClassType, FactionType } from './types';
import { toRawData } from '../../utils';
import { POINTS_PER_LEVEL } from '@/config/character';
import { getExpForLevel } from '@/utils/calculations';
import { computeEffectiveStats, recalculateHpMp } from './service';
import { errorReporter } from '@/utils/errorReport';

/**
 * P19-021：读取侧的数值字段净化
 *
 * 写入侧（`character/store.ts` 的 `gainExp` / `gainGold` / `takeDamage` / `changeMp` 等入口）
 * 已统一收口为「非有限值按 0 处理」，但那只能阻止**新**污染：修复上线前已落库的
 * NaN / Infinity 仍会让升级线永久停摆（NaN 相加永远是 NaN）、MP 永久锁死在上限，
 * 重载也不恢复。故读档时再做一次兜底，使已污染存档可自愈，并把来源上报以便排查。
 */
const sanitizedFields = new Set<string>();

function sanitizeNumeric(
  roleId: string,
  field: string,
  value: number | undefined | null,
  fallback: number
): number {
  if (Number.isFinite(value as number)) return value as number;
  const key = `${roleId}|${field}`;
  if (!sanitizedFields.has(key)) {
    sanitizedFields.add(key);
    errorReporter.report(
      new Error(`角色存档 ${field} 为非有限值（${String(value)}），读档时已按 ${fallback} 净化`),
      'manual',
      { context: `P19-021 存档数值净化：${roleId}.${field}` },
    );
  }
  return fallback;
}

/**
 * 当前值兜底：非有限 → 上限（`sanitizeNumeric` 负责上报），再夹进 [0, 上限]
 * 避免净化后反而出现负值 / 超上限
 */
function sanitizeCurrent(
  roleId: string,
  field: string,
  value: number | undefined | null,
  max: number
): number {
  const raw = sanitizeNumeric(roleId, field, value, max);
  return Math.min(Math.max(raw, 0), max);
}

/**
 * 角色数据层服务
 */
export class CharacterDbService {
  /**
   * 保存角色列表项（写入 char_data，仅更新列表字段）
   *
   * P18-002 修复：既有行改走 Dexie 部分更新（`table.update`），只写本方法拥有的
   * 7 个列表字段 + updatedAt，其余字段由 IndexedDB 原地保留。
   *
   * 原实现是"读出整行 → 逐字段显式构造 → put 整行覆盖"，保留清单必须与
   * `CharacterDataStorage` 手工同步，已三次漏改（P15-962 mountBonusApplied、
   * P17-014 mountPurchasedTiers、本项 petData / mountPurchasedTiers）：
   * 每次切角色与启动自动恢复都会整行覆盖，把未列入清单的字段静默清零，
   * 且在下次完整落库前关页面即永久丢失。部分更新从结构上消除该漏改类别。
   *
   * P3-107 的"显式构造以剔除脏字段"顾虑在此不成立：部分更新只覆盖调用方本就
   * 拥有的字段，比白名单重建更少丢数据；残留的无读路径历史列本身无害。
   *
   * 新建角色场景（行尚不存在）保留原占位写入语义：P15-118 依赖该占位行存在，
   * 首存失败时按它做回滚删除，紧随其后的 saveCharacterData 会写入完整数据。
   *
   * @param character - 角色列表项
   */
  async saveCharacterListItem(character: CharacterListItem): Promise<void> {
    await dbService.withRetry(async () => {
      const modified = await gameDb.char_data.update(character.id, {
        name: character.name,
        factionId: character.factionId,
        raceId: character.raceId,
        classId: character.classId,
        level: character.level,
        createdTime: character.createdTime,
        lastPlayedTime: character.lastPlayedTime,
        updatedAt: Date.now()
      });
      if (modified > 0) return;

      // 行不存在 → 新建角色的占位记录（随后 persistCharacter 写入完整数据覆盖）。
      // 新建场景下无任何既有字段需要保留，全部使用合理默认值占位。
      const defaultStats: Stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
      // P14-305 修复：工厂函数替代单一常量，避免共享引用
      const createZeroStats = (): Stats => ({ str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 });
      await gameDb.char_data.put({
        characterId: character.id,
        name: character.name,
        factionId: character.factionId,
        raceId: character.raceId,
        classId: character.classId,
        level: character.level,
        exp: 0,
        // P15-115：新建占位用 100，满级 null 语义只在既有行上才可能承载
        expToNextLevel: 100,
        gold: 0,
        baseStats: defaultStats,
        potionStats: createZeroStats(),
        allocatedStats: createZeroStats(),
        unallocatedPoints: 0,
        currentHp: 100,
        maxHp: 100,
        currentMp: 50,
        maxMp: 50,
        bonusStats: {},
        mountChoices: [null, null, null, null, null],
        mountBonusApplied: {},
        talentAllocations: {},
        talentPresets: [],
        createdTime: character.createdTime,
        lastPlayedTime: character.lastPlayedTime,
        updatedAt: Date.now()
      } as CharacterDataStorage);
    });
  }

  /**
   * 获取所有角色列表项
   * 从 char_data 全表中提取列表展示字段，按需做类型转换（IndexedDB 存储为 string）
   * @returns 角色列表项数组
   */
  async getAllCharacterListItems(): Promise<CharacterListItem[]> {
    return dbService.withRetry(async () => {
      const items = await gameDb.char_data.toArray() as CharacterDataStorage[];
      return items.map(item => ({
        id: item.characterId,
        name: item.name,
        raceId: item.raceId as RaceType,
        classId: item.classId as ClassType,
        factionId: item.factionId as FactionType,
        level: item.level,
        createdTime: item.createdTime,
        lastPlayedTime: item.lastPlayedTime
      }));
    });
  }

  /**
   * 获取单个角色列表项
   * @param characterId - 角色ID
   * @returns 角色列表项或null
   */
  async getCharacterListItem(characterId: string): Promise<CharacterListItem | null> {
    return dbService.withRetry(async () => {
      const item = await gameDb.char_data.get(characterId) as CharacterDataStorage | undefined;
      if (!item) return null;
      return {
        id: item.characterId,
        name: item.name,
        raceId: item.raceId as RaceType,
        classId: item.classId as ClassType,
        factionId: item.factionId as FactionType,
        level: item.level,
        createdTime: item.createdTime,
        lastPlayedTime: item.lastPlayedTime
      };
    });
  }

  /**
   * 保存角色详细数据
   * @param data - 角色详细数据
   */
  async saveCharacterData(data: CharacterDataStorage): Promise<void> {
    await dbService.withRetry(async () => {
      // JSON 序列化去除 Vue/Proxy 包装，避免 IndexedDB DataCloneError
      const cleanData = toRawData(data);
      await gameDb.char_data.put(cleanData);
    });
  }

  /**
   * 获取角色详细数据
   * 返回 IndexedDB 原始存储格式，由调用方（store）通过 fromStorageFormat 转换为 Character
   * @param characterId - 角色ID
   * @returns 角色详细数据或null
   */
  async getCharacterData(characterId: string): Promise<CharacterDataStorage | null> {
    return dbService.withRetry(async () => {
      return await gameDb.char_data.get(characterId) as CharacterDataStorage | null;
    });
  }

  /**
   * 删除角色详细数据
   * @param characterId - 角色ID
   */
  async deleteCharacterData(characterId: string): Promise<void> {
    await dbService.withRetry(async () => {
      await gameDb.char_data.delete(characterId);
    });
  }

  /**
   * 将角色数据转换为存储格式
   * createdTime 在首次创建时可能为空（Character.createdTime 为可选），兜底使用当前时间
   * @param characterId - 角色ID
   * @param character - 角色数据
   * @param bonusStats - 属性加成
   * @returns 存储格式数据
   */
  toStorageFormat(
    characterId: string,
    character: Character,
    bonusStats: Partial<Stats>,
    petData?: CharacterPetData
  ): CharacterDataStorage {
    return {
      characterId,
      name: character.name,
      factionId: character.factionId,
      raceId: character.raceId,
      classId: character.classId,
      level: character.level,
      exp: character.exp,
      // P15-115 修复：满级时 expToNextLevel 为 Infinity，JSON 序列化（备份导出/结构化克隆兜底）
      // 会失真为 null，导致导入后满级语义丢失。写库前统一以 null 表达"已满级"，
      // 读取侧由 fromStorageFormat 按等级还原为 getExpForLevel(level + 1)
      expToNextLevel: Number.isFinite(character.expToNextLevel) ? character.expToNextLevel : null,
      gold: character.gold,
      baseStats: character.stats,
      // 四层属性：药剂层、升级层、未分配点数
      potionStats: character.potionStats,
      allocatedStats: character.allocatedStats,
      unallocatedPoints: character.unallocatedPoints,
      currentHp: character.hp,
      maxHp: character.maxHp,
      currentMp: character.mana,
      maxMp: character.maxMana,
      bonusStats,
      // 坐骑配置：直接写入（Character.mountChoices 必有值，由 createInitialCharacter/fromStorageFormat 保证）
      mountChoices: character.mountChoices,
      // P17-014：已购买坐骑档位随档位选择一并持久化
      mountPurchasedTiers: character.mountPurchasedTiers ?? [],
      // P15-962：上次实际固化的坐骑加成快照，重算/卸下时以此为扣除基准（缺失时 store 回退重算）
      mountBonusApplied: character.mountBonusApplied ?? {},
      talentAllocations: character.talentAllocations ?? {},
      // T3-2b：天赋构筑预设（旧存档缺失时迁移为空列表）
      talentPresets: character.talentPresets ?? [],
      // P2-2：宠物数据（提供器 > 运行时角色数据 > 空默认），旧存档无字段时由读取侧迁移
      petData: petData ?? character.petData ?? { unlockedPets: [], growth: {} },
      createdTime: character.createdTime ?? Date.now(), // 兜底：createdTime 为可选字段
      lastPlayedTime: Date.now(),
      updatedAt: Date.now()
    };
  }

  /**
   * 将存储格式转换为角色数据
   * 字段名映射：currentHp→hp、currentMp→mana、baseStats→stats（IndexedDB 命名 → UI 命名）
   *
   * 旧存档迁移（见 plan.md §7.1）：
   * 当 storage.potionStats 缺失时判定为旧存档，执行一次性迁移：
   * - baseStats：反推剥离等级加成 newBaseStats[key] = clamp(oldBaseStats[key] - (level - 1), 1)
   *   （旧 applyLevelUp 每级全属性 +1，等级 N 时已加 N-1 次）
   * - potionStats/allocatedStats：初始化全 0（旧存档未使用过药剂/升级分配）
   * - unallocatedPoints：补发 (level - 1) * POINTS_PER_LEVEL（玩家可重新分配）
   *
   * 迁移说明：
   * - 反推规则基于"每级全属性 +1"历史。若旧角色曾通过 setRace/setClass 重置 baseStats，
   *   反推会过度扣减，但补发的 unallocatedPoints 可由玩家重新分配修正（plan §8 风险对策）。
   * - 迁移后 effectiveStats 可能与旧存档不同（玩家可重新分配），这是预期行为。
   * - 新存档（含 potionStats）不做反推，直接使用存储值。
   *
   * @param storage - 存储格式数据
   * @returns 角色数据
   */
  fromStorageFormat(storage: CharacterDataStorage): Character {
    // P14-305 修复：工厂函数替代单一常量，避免 potionStats/allocatedStats 共享同一对象引用
    const createZeroStats = (): Stats => ({ str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 });
    const isOldSave = storage.potionStats === undefined;

    // P19-021：数值字段兜底净化（详见文件头 sanitizeNumeric / sanitizeCurrent 的说明）。
    // 上限被污染时以「当前值」兜底而非直接归零，避免净化本身把角色打成 0 血 / 0 蓝。
    const saveKey = storage.name ?? '未知角色';
    const level = sanitizeNumeric(saveKey, 'level', storage.level, 1);
    const exp = sanitizeNumeric(saveKey, 'exp', storage.exp, 0);
    const gold = sanitizeNumeric(saveKey, 'gold', storage.gold, 0);
    // 未分配点数保留「字段缺失」语义（旧存档迁移分支要靠 undefined 补发点数）
    const unallocatedPointsSave = storage.unallocatedPoints === undefined
      ? undefined
      : sanitizeNumeric(saveKey, 'unallocatedPoints', storage.unallocatedPoints, 0);
    const maxHpSave = sanitizeNumeric(
      saveKey, 'maxHp', storage.maxHp,
      Number.isFinite(storage.currentHp) ? storage.currentHp : 0
    );
    const maxManaSave = sanitizeNumeric(
      saveKey, 'maxMp', storage.maxMp,
      Number.isFinite(storage.currentMp) ? storage.currentMp : 0
    );
    const hpSave = sanitizeCurrent(saveKey, 'currentHp', storage.currentHp, maxHpSave);
    const manaSave = sanitizeCurrent(saveKey, 'currentMp', storage.currentMp, maxManaSave);

    // 旧存档反推 baseStats：剥离 (level - 1) 的等级加成
    const levelBonus = level - 1;
    const migratedBaseStats: Stats = isOldSave
      ? {
          str: Math.max(1, storage.baseStats.str - levelBonus),
          dex: Math.max(1, storage.baseStats.dex - levelBonus),
          con: Math.max(1, storage.baseStats.con - levelBonus),
          int: Math.max(1, storage.baseStats.int - levelBonus),
          wis: Math.max(1, storage.baseStats.wis - levelBonus),
          cha: Math.max(1, storage.baseStats.cha - levelBonus)
        }
      : storage.baseStats;

    const character: Character = {
      name: storage.name,
      factionId: storage.factionId as FactionType,
      raceId: storage.raceId as RaceType,
      classId: storage.classId as ClassType,
      level,
      exp,
      // P15-115 修复：满级以 null 落盘（Infinity 无法 JSON 序列化），读取侧按等级还原
      // getExpForLevel(level + 1)：满级得到 Infinity（满级语义），异常缺失值也回到正确档位
      expToNextLevel: storage.expToNextLevel ?? getExpForLevel(level + 1),
      hp: hpSave,
      maxHp: maxHpSave,
      mana: manaSave,
      maxMana: maxManaSave,
      stats: migratedBaseStats,
      // 四层属性：旧存档迁移为默认值，新存档直接使用
      potionStats: storage.potionStats ?? createZeroStats(),
      allocatedStats: storage.allocatedStats ?? createZeroStats(),
      // P15-113 修复：旧存档补发点数与存档已有值取较大者。曾转职（setRace/setClass 会重置
      // baseStats）或已部分迁移过的旧档，其 baseStats 并不含等级加成，上方的反推剥离会过度扣减属性；
      // 此时若直接以补发值覆盖 unallocatedPoints，玩家已持有的点数会被一并剥离（二次损失）。
      // 取 max(补发值, 存档已有值) 保证迁移"只补不扣"。新存档（含 potionStats）保持原语义。
      unallocatedPoints: isOldSave
        ? Math.max(unallocatedPointsSave ?? 0, levelBonus * POINTS_PER_LEVEL)
        : unallocatedPointsSave ?? levelBonus * POINTS_PER_LEVEL,
      gold,
      // 坐骑配置：旧存档缺失时迁移为全 null（5 档未选）；新存档直接使用
      // 旧存档即使有 mountChoices 也无需重算 bonus（store 加载时由 selectCharacter 重建 bonusStats）
      mountChoices: storage.mountChoices ?? [null, null, null, null, null],
      // P17-014：旧存档缺失购买记录时，按已选档位迁移为已购买（老玩家已享有的配置不回退）
      mountPurchasedTiers: storage.mountPurchasedTiers
        ?? (storage.mountChoices ?? [])
          .map((c, i) => (c ? i : -1))
          .filter(i => i >= 0),
      // P15-962：固化加成快照直接透传；旧存档缺失时保持 undefined，
      // store 扣除路径回退为按当前选择重算（见 getMountBonusDeduction）
      mountBonusApplied: storage.mountBonusApplied,
      // 天赋分配：旧存档缺失时迁移为空对象
      talentAllocations: storage.talentAllocations ?? {},
      // T3-2b：天赋构筑预设（可选，旧存档缺失时迁移为空列表）
      talentPresets: storage.talentPresets ?? [],
      // P2-2：宠物数据（可选，旧存档缺失时迁移为空养成/无解锁）
      petData: storage.petData ?? { unlockedPets: [], growth: {} },
      // P1-16 修复：保留 createdTime，避免重新加载角色时被 Date.now() 覆盖
      createdTime: storage.createdTime
    };

    // 旧存档迁移后 baseStats 变化，存储的 maxHp/maxMana 基于旧 con/int 已失效，需重算
    // 重算后当前 HP/MP 按原 recalculateHpMp 规则截断到新上限（plan §7.2）
    if (isOldSave) {
      const effStats = computeEffectiveStats(
        character.stats,
        character.potionStats,
        character.allocatedStats,
        storage.bonusStats
      );
      return recalculateHpMp(character, effStats);
    }

    return character;
  }
}

/**
 * 角色数据层实例
 */
export const characterDbService = new CharacterDbService();
