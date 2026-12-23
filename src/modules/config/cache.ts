/**
 * @fileoverview 统一配置缓存层
 * @description
 *   缓存从 IndexedDB 加载的配置数据（天赋树/被动技能/套装定义），
 *   提供 DB-backed + 内存缓存的同步查询接口。
 *
 *   解决「配置数据双源歧义」问题：原 17 个文件直接 import @/data 静态常量，
 *   绕过 DB 层导致 Admin 后台编辑后运行时仍读取旧数据。
 *   本缓存统一从 DB 加载，消除静态 import 依赖。
 *
 *   采用懒加载 + Promise 去重策略（与 UnifiedItemTemplateCache 一致），
 *   避免并发重复 DB 查询。
 *
 *   不包含：
 *   - config_mounts（A 层编译期固定配置，程序化生成，不进 DB）
 *   - config_area_events（含函数模板，不可序列化到 DB）
 *
 * @module config
 */
import { db } from '@/modules/data';
import type { TalentTree } from '@/modules/character/talents';
import type { PassiveSkill } from '@/modules/character';
import type { ItemSet } from '@/modules/equipment';

/**
 * 统一配置缓存服务
 *
 * 内部维护三类配置数据的内存索引，对外提供同步 get 方法 + 异步 load 方法。
 *
 * 生命周期：
 * 1. GameBootstrap.initialize 之前可由各 Store initialize 调用 ensureLoaded
 * 2. Admin 后台编辑配置后调用 `refresh(type)`（失效 + 回填合一，P19-004）；
 *    裸 `invalidate()` 只留给「随后立刻自行回填」的装配层（RuntimeCacheService）
 * 3. 缓存未加载时 get 方法返回空数组兜底（不阻塞 UI）
 */
class ConfigCacheService {
  // ==================== 天赋树 ====================

  /** 全量天赋树列表（null 表示未加载） */
  private _talentTrees: TalentTree[] | null = null;

  /** classId → TalentTree[] 索引 */
  private _talentTreesByClass: Map<string, TalentTree[]> = new Map();

  /** talentId → { talent, tree } 索引 */
  private _talentById: Map<string, { talent: TalentTree['talents'][number]; tree: TalentTree }> = new Map();

  /** 天赋树加载中 Promise（防止并发重复加载） */
  private _talentLoadingPromise: Promise<TalentTree[]> | null = null;

  /** P14-705 修复：天赋树缓存代际号，invalidate 时递增，用于丢弃 in-flight 加载的过时回填 */
  private _talentGeneration = 0;

  // ==================== 被动技能 ====================

  /** 全量被动技能列表（null 表示未加载） */
  private _passives: PassiveSkill[] | null = null;

  /** classId → PassiveSkill[] 索引 */
  private _passivesByClass: Map<string, PassiveSkill[]> = new Map();

  /** 被动技能加载中 Promise */
  private _passiveLoadingPromise: Promise<PassiveSkill[]> | null = null;

  /** P14-705 修复：被动技能缓存代际号（语义同 _talentGeneration） */
  private _passiveGeneration = 0;

  // ==================== 套装定义 ====================

  /** 全量套装定义列表（null 表示未加载） */
  private _setDefinitions: ItemSet[] | null = null;

  /** 套装定义加载中 Promise */
  private _setLoadingPromise: Promise<ItemSet[]> | null = null;

  /** P14-705 修复：套装定义缓存代际号（语义同 _talentGeneration） */
  private _setGeneration = 0;

  // ==================== 天赋树方法 ====================

  /**
   * 从 DB 加载天赋树数据并构建索引
   *
   * 采用 Promise 去重策略，并发调用时复用同一个 loadingPromise。
   */
  async loadTalentTrees(): Promise<TalentTree[]> {
    if (this._talentTrees) return this._talentTrees;
    if (this._talentLoadingPromise) return this._talentLoadingPromise;

    this._talentLoadingPromise = this._doLoadTalentTrees();
    return this._talentLoadingPromise;
  }

  private async _doLoadTalentTrees(): Promise<TalentTree[]> {
    // P14-705 修复：捕获发起时的代际号。加载期间若发生 invalidate（代际号递增），
    // 本次结果已过时，禁止回填缓存，避免旧数据污染 invalidate 后的空缓存
    const gen = this._talentGeneration;
    try {
      const trees = await db.config_class_talents.toArray();
      // 代际号已变化 → 不回填共享缓存，仅把本次读到的数据返回给当前调用者
      if (gen !== this._talentGeneration) return trees;
      this._talentTrees = trees;
      this._talentTreesByClass.clear();
      this._talentById.clear();
      for (const tree of trees) {
        // 按 classId 分组
        const existing = this._talentTreesByClass.get(tree.classId) ?? [];
        existing.push(tree);
        this._talentTreesByClass.set(tree.classId, existing);
        // 按 talentId 索引
        for (const talent of tree.talents) {
          this._talentById.set(talent.id, { talent, tree });
        }
      }
      return trees;
    } catch (err) {
      // P6-202 修复：加载失败时复位缓存状态，确保下次调用可重试
      // P14-705 修复：仅在未发生 invalidate 时复位，避免误清新代际状态
      if (gen === this._talentGeneration) this._talentTrees = null;
      throw err;
    } finally {
      // P14-705 修复：仅在代际号未变化时复位 loading promise，
      // 否则保留 invalidate 后新代际发起的加载 Promise
      if (gen === this._talentGeneration) this._talentLoadingPromise = null;
    }
  }

  /**
   * 同步获取指定职业的天赋树列表
   *
   * 缓存未加载时返回空数组兜底。调用方应在 Store initialize 中先 await loadTalentTrees()。
   */
  getTalentTreesByClassId(classId: string): TalentTree[] {
    return this._talentTreesByClass.get(classId) ?? [];
  }

  /**
   * 同步获取指定天赋 ID 的天赋定义及其所属树
   */
  getTalentById(talentId: string): { talent: TalentTree['talents'][number]; tree: TalentTree } | undefined {
    return this._talentById.get(talentId);
  }

  // ==================== 被动技能方法 ====================

  /**
   * 从 DB 加载被动技能数据并构建索引
   */
  async loadPassives(): Promise<PassiveSkill[]> {
    if (this._passives) return this._passives;
    if (this._passiveLoadingPromise) return this._passiveLoadingPromise;

    this._passiveLoadingPromise = this._doLoadPassives();
    return this._passiveLoadingPromise;
  }

  private async _doLoadPassives(): Promise<PassiveSkill[]> {
    // P14-705 修复：捕获发起时的代际号，加载期间 invalidate 后本次结果不再回填缓存
    const gen = this._passiveGeneration;
    try {
      const passives = await db.config_class_passives.toArray();
      // 代际号已变化 → 不回填共享缓存，仅返回本次读到的数据
      if (gen !== this._passiveGeneration) return passives;
      this._passives = passives;
      this._passivesByClass.clear();
      for (const p of passives) {
        const existing = this._passivesByClass.get(p.classId) ?? [];
        existing.push(p);
        this._passivesByClass.set(p.classId, existing);
      }
      return passives;
    } catch (err) {
      // P6-202 修复：加载失败时复位缓存状态，确保下次调用可重试
      if (gen === this._passiveGeneration) this._passives = null;
      throw err;
    } finally {
      // P14-705 修复：仅在代际号未变化时复位 loading promise
      if (gen === this._passiveGeneration) this._passiveLoadingPromise = null;
    }
  }

  /**
   * 同步获取指定职业的被动技能列表
   */
  getPassivesByClassId(classId: string): PassiveSkill[] {
    return this._passivesByClass.get(classId) ?? [];
  }

  // ==================== 套装定义方法 ====================

  /**
   * 从 DB 加载套装定义数据
   */
  async loadSetDefinitions(): Promise<ItemSet[]> {
    if (this._setDefinitions) return this._setDefinitions;
    if (this._setLoadingPromise) return this._setLoadingPromise;

    this._setLoadingPromise = this._doLoadSetDefinitions();
    return this._setLoadingPromise;
  }

  private async _doLoadSetDefinitions(): Promise<ItemSet[]> {
    // P14-705 修复：捕获发起时的代际号，加载期间 invalidate 后本次结果不再回填缓存
    const gen = this._setGeneration;
    try {
      const sets = await db.config_set_definitions.toArray();
      // 代际号已变化 → 不回填共享缓存，仅返回本次读到的数据
      if (gen !== this._setGeneration) return sets;
      this._setDefinitions = sets;
      return sets;
    } catch (err) {
      // P6-202 修复：加载失败时复位缓存状态，确保下次调用可重试
      if (gen === this._setGeneration) this._setDefinitions = null;
      throw err;
    } finally {
      // P14-705 修复：仅在代际号未变化时复位 loading promise
      if (gen === this._setGeneration) this._setLoadingPromise = null;
    }
  }

  /**
   * 同步获取全量套装定义
   */
  getSetDefinitions(): ItemSet[] {
    return this._setDefinitions ?? [];
  }

  // ==================== 通用方法 ====================

  /**
   * 并行加载所有配置数据
   *
   * 供 GameBootstrap 在 Store initialize 之前调用，确保缓存就绪。
   */
  async loadAll(): Promise<void> {
    await Promise.all([
      this.loadTalentTrees(),
      this.loadPassives(),
      this.loadSetDefinitions(),
    ]);
  }

  /**
   * 使指定类型的缓存失效
   *
   * Admin 后台编辑配置后调用，下次查询将重新从 DB 加载。
   */
  invalidate(type?: 'talents' | 'passives' | 'sets'): void {
    if (!type || type === 'talents') {
      this._talentTrees = null;
      this._talentTreesByClass.clear();
      this._talentById.clear();
      // P9-019 修复：清除进行中的加载 Promise，防止 invalidate 后仍返回旧数据
      this._talentLoadingPromise = null;
      // P14-705 修复：递增代际号，使先前发起但尚未完成的加载结果不再回填缓存
      this._talentGeneration++;
    }
    if (!type || type === 'passives') {
      this._passives = null;
      this._passivesByClass.clear();
      this._passiveLoadingPromise = null;
      // P14-705 修复：递增代际号（同 talents）
      this._passiveGeneration++;
    }
    if (!type || type === 'sets') {
      this._setDefinitions = null;
      this._setLoadingPromise = null;
      // P14-705 修复：递增代际号（同 talents）
      this._setGeneration++;
    }
  }

  /**
   * 失效并立即回填（P19-004 修复：写库后「只失效不回填」的结构性收口）
   *
   * 本缓存对外的三个查询接口（`getTalentTreesByClassId` / `getPassivesByClassId` /
   * `getSetDefinitions`）都是同步 getter，未加载时返回空集且不懒加载。因此
   * `invalidate()` 之后若不回填，已打开的天赋面板、被动加成与套装进度会直接按空集
   * 计算与渲染，不刷新页面、不切角色就不自愈——`RuntimeCacheService` 已把「回填不可省」
   * 写成硬约束，但后台写库路径（保存 / 删除 / 批量导入 / 恢复默认值）只调了 invalidate。
   *
   * 本方法把「失效 + 回填」合一，写库方按分类调用它即可，无需自己配对。
   * 回填失败会向上抛出，由调用方决定是提示用户还是仅上报（DB 写入本身已成功）。
   *
   * @param type - 需失效回填的分类，缺省为全量
   */
  async refresh(type?: 'talents' | 'passives' | 'sets'): Promise<void> {
    // 顺序固定「先失效、后回填」：先 invalidate 才能让在途的旧代加载结果被代际号丢弃
    //（P14-705 语义），回填读到的必然是写库完成后的 DB 快照
    this.invalidate(type);
    if (!type || type === 'talents') await this.loadTalentTrees();
    if (!type || type === 'passives') await this.loadPassives();
    if (!type || type === 'sets') await this.loadSetDefinitions();
  }
}

/** 统一配置缓存单例 */
export const configCache = new ConfigCacheService();
