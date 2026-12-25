/**
 * @fileoverview 后台管理模块类型定义
 * @description 定义管理后台通用的类型、接口和常量，包括配置表元信息、表单状态、
 *              视图切换和下拉选项等核心数据结构。本文件是 admin 模块的类型基石，
 *              所有类型和常量均在此集中定义，通过 index.ts 的 export * 对外暴露。
 * @module admin
 */

// ============================================================================
// 共享类型导入
// ============================================================================

/**
 * 管理后台操作结果类型
 *
 * 从 data 模块重导出通用的 `OperationResult` 接口并赋以更具语义化的别名，
 * 供 admin 模块的 service 层统一使用。
 *
 * @see OperationResult data 模块的通用操作结果接口
 */
export type { OperationResult as AdminOperationResult } from '@/modules/data';

// ============================================================================
// 通用接口
// ============================================================================

/**
 * 参考数据下拉选项接口
 *
 * 统一管理后台配置页面中所有下拉选择器的选项数据格式。
 * 阵营、种族、职业、地点、大陆等参考数据均使用此接口规范。
 *
 * @property {string} value - 选项值（通常为配置数据的 ID）
 * @property {string} label - 选项显示文本（通常为配置数据的 name 字段）
 *
 * @see useAdminStore.loadReferenceData 加载参考数据并转换为 ReferenceOption[]
 */
export interface ReferenceOption {
  value: string;
  label: string;
}

/**
 * 管理后台通用记录类型
 *
 * 后台管理模块操作任意配置表，记录结构动态变化（字段名/类型因表而异）。
 * 使用 `unknown` 而非 `any` 保留类型安全，访问具体字段时通过 `typeof` 收窄。
 *
 * @see ConfigManager.vue handleEdit/handleDelete/handleFormSubmit 使用此类型
 * @see AdminForm.vue initialData/submit/formData 使用此类型
 */
export type AdminRecord = Record<string, unknown>;

// ============================================================================
// 视图与表单类型
// ============================================================================

/**
 * 管理后台视图状态
 *
 * 定义后台管理界面的两种视图模式。
 * - `dashboard`：仪表盘视图，展示各表数据统计概览
 * - `config`：配置管理视图，允许对选中表进行 CRUD 操作
 *
 * @see AdminLayout.vue 根据此状态切换显示的组件
 */
export type AdminView = 'dashboard' | 'config';

/**
 * 配置表名称联合类型
 *
 * 定义后台管理可操作的全部 14 张配置表的后缀标识（B1 定义型 4 张 + B2 调参型 10 张）。
 * 注意：此为短名称（key），对应完整的 Dexie 表名需拼接 `config_` 前缀
 * （如 `factions` → `config_factions`）。
 *
 * 数据分层归属：本联合类型列举的表均属 B 层 Hybrid（源码默认值 + DB 可变副本，admin 可编辑）。
 * DATA-4 新增的 3 张表（classPassives / classTalents / setDefinitions）
 * 于 2026-08-06 补入，使 admin 通用 CRUD 覆盖运行时可读的 B 层表。
 *
 * P18-013：`classEquipment`（config_class_equipment）已从本联合类型与 CONFIG_TABLES 移除。
 * 该表的 26 件职业专属装备在整个 src 中无任何读取路径（无掉落、商店、任务、
 * 统一模板缓存引用），后台编辑后对游戏运行零影响，属于"可编辑但改了不生效"的误导入口。
 * 该表保留 Dexie schema 与 initializer 下种，仅作为存档/备份的镜像数据
 * （见 modules/data/backup.ts 的 classEquipment 字段，与 CONFIG_TABLES 无关），
 * 待职业装备接入运行时读路径后再重新登记。移除后 adminService 的 WRITABLE_TABLES
 * （由 CONFIG_TABLES 派生）会自动拒绝该表的写操作。
 *
 * @see CONFIG_TABLES key 字段使用此类型，dbTable 字段存储完整表名
 */
export type ConfigTableName =
  | 'factions'
  | 'races'
  | 'classes'
  | 'items'
  | 'equipmentItems'
  | 'mobs'
  | 'bosses'
  | 'quests'
  | 'skills'
  | 'locations'
  | 'shops'
  | 'classPassives'
  | 'classTalents'
  | 'setDefinitions'
  // C3：附魔条目 / 分解规则（DES-009，数值未定档，必须可后台调参）
  | 'enchantDefinitions'
  | 'deconstructRules';

/**
 * 配置表元信息接口
 *
 * 描述一张配置表的完整元数据，将短名称（key）与完整 Dexie 表名（dbTable）
 * 关联起来，并提供面向用户的显示标签和说明文本。
 *
 * @property {ConfigTableName} key - 表标识（短名称，用于内部引用和路由）
 * @property {string} label - 中文显示名称（用于 UI 侧边栏和面包屑）
 * @property {string} description - 表说明（用于提示和帮助文本）
 * @property {string} dbTable - 对应的 Dexie 表全名（如 `config_factions`），
 *   传递给 AdminDbService 进行数据库操作
 * @property {string} [primaryKey] - 该表的主键字段名（P14-926 新增），供行克隆等
 *   需要按主键名剥离标识字段的操作使用；省略时为 'id'（与 Dexie schema 中
 *   config_* 表的 keyPath 一致）。表的主键不是 id 时必须显式声明。
 *
 * @see CONFIG_TABLES 所有表的元信息列表
 * @see AdminDbService 使用 dbTable 字段作为 tableName 参数访问 Dexie 表
 */
export interface ConfigTableMeta {
  key: ConfigTableName;
  label: string;
  description: string;
  dbTable: string;
  /** 主键字段名，省略时为 'id'（P14-926：主键非 id 的表必须显式声明） */
  primaryKey?: string;
}

// ============================================================================
// 表单状态类型
// ============================================================================

/**
 * 表单模式
 *
 * 区分管理后台的数据编辑表单是新建记录还是编辑已有记录。
 * 影响表单标题、初始值填充和保存逻辑（add vs update）。
 *
 * @see FormConfig.mode 表单配置中使用此类型
 * @see useAdminStore.saveRecord 根据 mode 决定调用 add 或 update
 */
export type FormMode = 'create' | 'edit';

/**
 * 表单配置接口
 *
 * 管理后台编辑表单的完整状态描述，由 Pinia store 管理，
 * 控制表单的显示/隐藏、标题和操作模式。
 *
 * @property {FormMode} mode - 表单操作模式（新建 / 编辑）
 * @property {boolean} visible - 表单弹窗是否可见
 * @property {string} title - 表单标题（如"新建阵营"、"编辑种族"）
 *
 * @see useAdminStore.formConfig 表单状态的 Pinia 存储
 * @see useAdminStore.openCreateForm 创建模式下的表单打开逻辑
 * @see useAdminStore.openEditForm 编辑模式下的表单打开逻辑
 */
export interface FormConfig {
  mode: FormMode;
  visible: boolean;
  title: string;
}

// ============================================================================
// 配置表常量
// ============================================================================

/**
 * 所有配置表元信息列表
 *
 * 模块内配置表的唯一事实来源。包含全部 14 张配置表的元数据
 * （B1 定义型 4 张 + B2 调参型 10 张，其中 3 张 DATA-4 表于 2026-08-06 补入），
 * 用于动态生成侧边栏导航、仪表盘统计和表名映射。
 *
 * 数据分层归属：所有表均属 B 层 Hybrid（源码默认值 + DB 可变副本，admin 可编辑）。
 *
 * P18-013：`classEquipment` 已移出本列表（详见 `ConfigTableName` 上的说明）。
 * 本列表同时是 `AdminService.WRITABLE_TABLES` 的唯一来源，移除后后台对该表的
 * add/update/delete/clear 一律被白名单拒绝，仅保留 initializer 下种与备份镜像。
 *
 * 使用场景：
 * 1. `AdminLayout.vue` 使用此列表渲染侧边栏表选择器
 * 2. `ConfigManager.vue` 通过 `key` 获取当前选中表的元信息
 * 3. `AdminService.getDashboardStats` 通过 `CONFIG_TABLES.map(t => t.dbTable)` 动态获取所有表名
 *
 * @see AdminService.getDashboardStats 使用此常量派生表名列表
 * @see useAdminStore.currentTableMeta 通过 key 从中查找当前选中表的元信息
 */
export const CONFIG_TABLES: ConfigTableMeta[] = [
  // -------- B1 定义型（低频变更，发版才改） --------
  { key: 'factions', label: '阵营', description: '阵营模板', dbTable: 'config_factions' },
  { key: 'races', label: '种族', description: '种族模板', dbTable: 'config_races' },
  { key: 'classes', label: '职业', description: '职业模板', dbTable: 'config_classes' },
  { key: 'locations', label: '地点', description: '大陆/地点数据', dbTable: 'config_locations' },
  // -------- B2 调参型（高频变更，平衡性调整，admin 优先） --------
  { key: 'items', label: '物品', description: '消耗品/材料模板', dbTable: 'config_items' },
  { key: 'equipmentItems', label: '装备', description: '武器装备模板', dbTable: 'config_equipment_items' },
  { key: 'mobs', label: '怪物', description: '普通怪物模板', dbTable: 'config_mobs' },
  { key: 'bosses', label: '首领', description: '首领模板', dbTable: 'config_bosses' },
  { key: 'quests', label: '任务', description: '任务模板', dbTable: 'config_quests' },
  { key: 'skills', label: '技能', description: '职业技能模板', dbTable: 'config_skills' },
  { key: 'shops', label: '商店', description: '商店配置', dbTable: 'config_shops' },
  // -------- DATA-4 职业扩展系统（2026-08-06 补入 admin 可编辑列表） --------
  // P18-013：classEquipment（config_class_equipment）已移出，理由见 ConfigTableName 说明
  { key: 'classPassives', label: '职业被动', description: '职业被动技能配置', dbTable: 'config_class_passives' },
  { key: 'classTalents', label: '职业天赋', description: '职业天赋树配置', dbTable: 'config_class_talents' },
  { key: 'setDefinitions', label: '职业套装', description: '套装规则配置', dbTable: 'config_set_definitions' },
  // -------- C3 附魔 / 分解（2026-12-25 补入，数值待定档） --------
  { key: 'enchantDefinitions', label: '附魔条目', description: '附魔成功率/费用/加成/凭据（DES-009 数值待定档）', dbTable: 'config_enchant_definitions' },
  { key: 'deconstructRules', label: '分解规则', description: '按稀有度的分解返还比例与产物映射（CR-002）', dbTable: 'config_deconstruct_rules' },
];
