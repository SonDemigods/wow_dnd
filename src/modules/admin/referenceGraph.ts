/**
 * @fileoverview 配置表间引用关系图
 * @description 定义哪些配置表的记录被其他表引用，删除前检查关联完整性。
 * @module admin
 */
import { adminDbService } from './db';
import { errorReporter } from '@/utils/errorReport';

/**
 * 引用关系：被引用表 → 引用方列表
 *
 * field 支持点号嵌套路径（P15-933），如 `objectives.enemyId` 表示
 * 记录数组字段 objectives 的每个元素对象中的 enemyId 字段；
 * 也支持顶层 string / string[] 字段（既有口径）。
 */
const REFERENCE_GRAPH: Record<string, Array<{ table: string; field: string }>> = {
  config_factions: [
    { table: 'config_races', field: 'factionId' },
    { table: 'config_classes', field: 'factionsIds' },
  ],
  config_races: [
    { table: 'config_classes', field: 'raceIds' },
  ],
  config_classes: [
    { table: 'config_skills', field: 'classRestriction' },
    // P18-013：移除对 config_class_equipment 的检查——该表已退出 admin 可编辑列表，
    // 保留该边会让"删除职业"被一批后台既看不到也改不动的行永久阻断。
    { table: 'config_class_passives', field: 'classId' },
    { table: 'config_class_talents', field: 'classId' },
    { table: 'config_set_definitions', field: 'classRestriction' },
  ],
  config_locations: [
    { table: 'config_quests', field: 'boardId' },
  ],
  config_set_definitions: [
    // P18-013：改指向 config_equipment_items。套装部件（SET_PARTS）与装备同表落库
    // （见 data/initializer.ts initEquipmentItems），其 setId 才是运行时
    // setService 计算套装进度真正读取的引用；原 config_class_equipment 边
    // 指向无运行时读路径的镜像表，且已不可后台编辑，删除会形成无法解开的阻断。
    { table: 'config_equipment_items', field: 'setId' },
  ],
  // -------- P15-933 补全：怪物/首领/物品/装备的删除引用检查 --------
  // 怪物被任务的击杀目标（objectives[].enemyId）、区域的遭遇列表（enemies）、
  // 首领阶段机制的召唤目标（phases[].mechanics[].params.minionId）引用（P21-020 补两条）
  config_mobs: [
    { table: 'config_quests', field: 'objectives.enemyId' },
    // P21-020②：删小怪 → 区域遭遇为空（进区打不到怪）、击杀类任务永久卡死，且无任何提示
    { table: 'config_locations', field: 'enemies' },
    // P21-020③：删被召唤的小怪 → useBossMechanics 的 `if (minion)` 静默不召唤，
    // 召唤机制整场空转（config_bosses 的亡者军团 / 亡者大军两处即依赖 mob_skeleton）
    { table: 'config_bosses', field: 'phases.mechanics.params.minionId' },
  ],
  // 首领被地点的 Boss 分布引用（config_locations.bosses: string[]，见 data/config_locations.ts）；
  // 任务击杀目标 enemyId 亦可指向首领，一并检查
  config_bosses: [
    { table: 'config_locations', field: 'bosses' },
    { table: 'config_quests', field: 'objectives.enemyId' },
  ],
  // 物品被任务的收集目标（objectives[].itemId）与物品奖励（itemRewards[].itemId）引用；
  // 怪物/首领的掉落配置 drops[].itemId 指向物品模板
  config_items: [
    { table: 'config_quests', field: 'objectives.itemId' },
    { table: 'config_quests', field: 'itemRewards.itemId' },
    { table: 'config_mobs', field: 'drops.itemId' },
    { table: 'config_bosses', field: 'drops.itemId' },
  ],
  // 装备模板同样被掉落（drops[].itemId，如 boss 掉 mithril_sword）与任务奖励引用；
  // 商店货架按物品 kind/subtype 运行时匹配（见 shop/service.ts），无显式外键字段
  // P19-012：追加套装部件边——删除某部件行后该套装进度会永久卡在 N-1（无提示、不自愈）
  config_equipment_items: [
    { table: 'config_quests', field: 'itemRewards.itemId' },
    { table: 'config_mobs', field: 'drops.itemId' },
    { table: 'config_bosses', field: 'drops.itemId' },
    { table: 'config_set_definitions', field: 'parts.itemId' },
  ],
  // -------- P19-012 补全：技能的删除引用检查（P15-933 建图时未覆盖技能类引用） --------
  // 天赋的 `active_unlock.skillId` 解锁技能、`skill_enhance.targetSkill` 强化技能，
  // 两者都落在 config_class_talents 行的 talents[].effects[] 嵌套数组里；
  // 首领 skillPool 缺失项在 enemy/store 侧被 `.filter(s => s !== null)` 静默丢弃，
  // 删除后 Boss 技能池被掏空退化为普攻，界面无任何提示，故必须在删除前阻断。
  config_skills: [
    { table: 'config_class_talents', field: 'talents.effects.skillId' },
    { table: 'config_class_talents', field: 'talents.effects.targetSkill' },
    { table: 'config_bosses', field: 'skillPool' },
    // P21-020①：小怪技能池同样在 enemy/store 侧被静默过滤，删技能会让危险档小怪
    // 退化为纯普攻（P20-036 判据⑤要求危险及以上必须配 skillPool，删完后该判据也不报错）
    { table: 'config_mobs', field: 'skillPool' },
  ],
};

/** 引用检查结果 */
export interface ReferenceCheckResult {
  /** 是否存在引用 */
  hasReferences: boolean;
  /** 引用详情 */
  details: Array<{ table: string; field: string; count: number }>;
  /**
   * 引用查询失败的表名列表（P15-935）
   *
   * 查询失败的表引用状态未知，删除门禁据此按保守拒绝处理；
   * 手工构造结果（如 UI 聚合告警）时可省略。
   */
  queryFailedTables?: string[];
}

/**
 * 沿点号路径收集记录中的字段值并判断是否命中 recordId（P15-933）
 *
 * 支持三种形态：
 * - 顶层字段值为 string：直接比较
 * - 顶层字段值为 string[]：数组包含判断（如 factionsIds、bosses）
 * - 点号嵌套路径（如 `objectives.enemyId`）：逐段下钻，途中遇到数组
 *   时对每个元素继续下钻（如 objectives 数组内每个目标的 enemyId）
 */
function pathMatches(record: Record<string, unknown>, path: string, recordId: string): boolean {
  const segments = path.split('.');

  function step(value: unknown, index: number): boolean {
    if (value === null || value === undefined) return false;
    // 到达路径末端：标量直接比较，数组做包含判断
    if (index === segments.length) {
      if (Array.isArray(value)) {
        return value.includes(recordId);
      }
      return value === recordId;
    }
    // 途中遇到数组：对每个元素继续下钻
    if (Array.isArray(value)) {
      return value.some(element => step(element, index));
    }
    if (typeof value === 'object') {
      return step((value as Record<string, unknown>)[segments[index]], index + 1);
    }
    return false;
  }

  return step(record, 0);
}

/**
 * 检查指定表的某条记录是否被其他表引用
 *
 * @param tableName - 被删除记录所属的表名
 * @param recordId - 被删除记录的 ID
 * @returns 引用检查结果
 */
export async function checkReferences(
  tableName: string,
  recordId: string,
): Promise<ReferenceCheckResult> {
  const refs = REFERENCE_GRAPH[tableName];
  if (!refs || refs.length === 0) {
    return { hasReferences: false, details: [] };
  }

  const details: Array<{ table: string; field: string; count: number }> = [];
  // P15-935 修复：查询失败的引用方表不再静默跳过——
  // 上报 errorReporter 并计入 queryFailedTables，由删除门禁按保守拒绝处理
  const queryFailedTables: string[] = [];

  for (const ref of refs) {
    try {
      const allRecords = await adminDbService.getAll<Record<string, unknown>>(ref.table as never);
      const matching = allRecords.filter(r => pathMatches(r, ref.field, recordId));
      if (matching.length > 0) {
        details.push({ table: ref.table, field: ref.field, count: matching.length });
      }
    } catch (error) {
      // 表不存在或查询失败：中文上下文上报（含表名），该表引用状态记为"未知"
      const reason = error instanceof Error ? error.message : String(error);
      errorReporter.report(
        new Error(`引用检查查询失败（表：${ref.table}）：${reason}`),
        'manual',
        { field: `admin/referenceGraph.checkReferences:${ref.table}` }
      );
      if (!queryFailedTables.includes(ref.table)) {
        queryFailedTables.push(ref.table);
      }
    }
  }

  return {
    hasReferences: details.length > 0,
    details,
    queryFailedTables,
  };
}

/** 获取表的中文名称 */
const TABLE_LABELS: Record<string, string> = {
  config_races: '种族',
  config_classes: '职业',
  config_skills: '技能',
  // P18-013：config_class_equipment 已不在引用图中（无运行时读路径的镜像表），标签随之移除
  config_class_passives: '职业被动',
  config_class_talents: '职业天赋',
  config_set_definitions: '套装定义',
  config_quests: '任务',
  // P15-933：新增引用关系涉及的表
  config_locations: '地点',
  config_mobs: '怪物',
  config_bosses: '首领',
  config_items: '物品',
  config_equipment_items: '装备',
};

/**
 * 格式化引用检查结果为可读文本
 *
 * P15-935：查询失败的引用方表补充"引用查询失败按保守拒绝"文案，
 * 即使未发现任何显式引用也会回传非空告警，供删除门禁与 UI 展示。
 */
export function formatReferenceWarning(result: ReferenceCheckResult): string {
  const failedTables = result.queryFailedTables ?? [];
  if (!result.hasReferences && failedTables.length === 0) return '';
  const parts: string[] = [];
  if (result.hasReferences) {
    const refParts = result.details.map(d => `${TABLE_LABELS[d.table] || d.table}(${d.count}条)`);
    parts.push(`该记录被以下表引用：${refParts.join('、')}。删除后这些引用将失效。`);
  }
  if (failedTables.length > 0) {
    parts.push(
      `以下引用方表查询失败：${failedTables.join('、')}，引用状态未知，引用查询失败按保守拒绝处理。`
    );
  }
  return parts.join('');
}
