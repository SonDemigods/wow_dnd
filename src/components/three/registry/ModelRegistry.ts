/**
 * @fileoverview 3D 模型单源登记表（ModelRegistry）
 * @description 3D 化改造 D0/D3：把 `raceId / classId / enemyId / petType / CellType / 装备槽位`
 *   全量映射到程序化低模配方，是 3D 表现层的**唯一**资产口径来源。
 *
 *   口径（对齐设计稿 §2 原则 3「资产即配置」与本项目「登记制 + 校验闸」文化）：
 *   - 每个业务 id 必须显式登记；未登记的 id 落到 `fallback` 灰阶占位体并计入告警，
 *     开发期由 `validateModelRegistry()` 逐条点名（沿用 `src/data/validate.ts` 同风格）。
 *   - 期望 id 集**派生自数据表本身**（RACES / CLASSES / MOBS / BOSSES / 宠物表 / 格子图标表），
 *     新增怪物或种族忘记登记时，校验闸与单测会立即失败，而不是等到运行时出现灰人。
 *   - `path` 字段为将来替换 glb 预留；当前全部为程序化配方（零二进制资产）。
 *
 * @module components/three/registry/ModelRegistry
 */

import { RACES } from '@/data/config_races';
import { CLASSES } from '@/data/config_classes';
import { MOBS } from '@/data/config_mobs';
import { BOSSES } from '@/data/config_bosses';
import { HUNTER_PETS, WARLOCK_PETS } from '@/modules/combat/pets';
import { CELL_ICONS, SLOT_ICONS } from '@/config/icons';
import { archetypeHeight, archetypeSockets, buildArchetypeParts } from './parts';
import type {
  BodyArchetype,
  ModelEntry,
  ModelKind,
  ModelPalette,
  ModelPart,
  ModelRecipe,
  ResolvedModel,
} from './model-types';

// ==================== 配方构造 ====================

/** 由原型 + 调色板展开配方（部件清单在此固化，渲染层不再重复计算） */
function makeRecipe(archetype: BodyArchetype, palette: ModelPalette, extraParts?: ModelPart[]): ModelRecipe {
  const parts = buildArchetypeParts(archetype, palette);
  return {
    archetype,
    palette,
    parts: extraParts ? [...parts, ...extraParts] : parts,
    height: archetypeHeight(archetype),
    sockets: archetypeSockets(archetype),
  };
}

/** 条目构造器（收敛 kind/id/配方的样板） */
function defineEntry(
  kind: ModelKind,
  id: string,
  archetype: BodyArchetype,
  palette: ModelPalette,
  extra: Partial<Pick<ModelEntry, 'scale' | 'offsetY' | 'placeholder' | 'invisible'>> = {},
): ModelEntry {
  return { kind, id, recipe: makeRecipe(archetype, palette), ...extra };
}

/** 紧凑调色板书写（body / secondary / accent / emissive 顺序） */
function pal(body: string, secondary: string, accent: string, emissive?: string): ModelPalette {
  return emissive ? { body, secondary, accent, emissive } : { body, secondary, accent };
}

// ==================== 角色：种族 ====================

/** 种族视觉档案（原型 + 肤色/护甲/点缀） */
const RACE_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number }> = {
  human: { archetype: 'biped', palette: pal('#c9a27a', '#46557a', '#c8c8d2') },
  dwarf: { archetype: 'biped_stocky', palette: pal('#c9a27a', '#6b4a2a', '#b8b8c0') },
  gnome: { archetype: 'biped_stocky', palette: pal('#d8b48e', '#7a5a3a', '#d2c86a') },
  night_elf: { archetype: 'biped', palette: pal('#9a7f9a', '#3a4a5a', '#7ad2e0') },
  draenei: { archetype: 'biped_tall', palette: pal('#7a6aa0', '#b8a06a', '#e0d29a') },
  worgen: { archetype: 'biped', palette: pal('#6a6a72', '#4a3a2a', '#d0d0d8') },
  pandaren: { archetype: 'biped_stocky', palette: pal('#d8d2c4', '#6a4a2a', '#c8a24a') },
  orc: { archetype: 'biped', palette: pal('#5a7a4a', '#6a4a2a', '#b04030') },
  undead: { archetype: 'undead', palette: pal('#8a9a7a', '#4a4a52', '#a0c040') },
  tauren: { archetype: 'biped_tall', palette: pal('#6a5238', '#8a6a3a', '#d2b06a') },
  troll: { archetype: 'biped_tall', palette: pal('#4a7a8a', '#6a4a3a', '#d05a3a') },
  blood_elves: { archetype: 'biped', palette: pal('#d8b48e', '#7a3a4a', '#e08a3a') },
  goblin: { archetype: 'biped_stocky', palette: pal('#7aa05a', '#5a4a3a', '#c8c840') },
  void_elf: { archetype: 'biped', palette: pal('#7a6a9a', '#2a2a4a', '#9a5ad2', '#9a5ad2') },
  lightforged_draenei: { archetype: 'biped_tall', palette: pal('#c8c0a8', '#d2b06a', '#ffe08a', '#ffe08a') },
  dark_iron_dwarf: { archetype: 'biped_stocky', palette: pal('#a08a6a', '#3a3a42', '#d2691e') },
  kul_tiran: { archetype: 'biped', palette: pal('#8ab0c8', '#2a5a7a', '#7ad2e0') },
  mecha_gnome: { archetype: 'construct', palette: pal('#b0b8c0', '#4a4a52', '#6ae0d2', '#6ae0d2'), scale: 0.72 },
  nightborne: { archetype: 'biped', palette: pal('#b0a28a', '#3a3a5a', '#7a8ad2', '#7a8ad2') },
  highmountain_tauren: { archetype: 'biped_tall', palette: pal('#d8d2c8', '#6a5a4a', '#c8a24a') },
  maghar_orc: { archetype: 'biped', palette: pal('#6a7a4a', '#5a4a3a', '#b04030') },
  zandalari: { archetype: 'biped_tall', palette: pal('#c8a24a', '#6a4a2a', '#d2b06a') },
  vulpera: { archetype: 'biped', palette: pal('#d28a4a', '#4a4a52', '#e0c8a0') },
  dracthyr: { archetype: 'dragon', palette: pal('#4a8a6a', '#2a5a4a', '#d2b06a'), scale: 0.7 },
  earthen: { archetype: 'construct', palette: pal('#8a8a92', '#5a5a64', '#6ad2b0', '#6ad2b0'), scale: 0.62 },
  harenei: { archetype: 'biped_stocky', palette: pal('#d8c8a8', '#7a8a5a', '#e0e0d0') },
};

/** 未登记种族的兜底外观（保证角色永远有身体，而不是灰胶囊） */
const DEFAULT_RACE_VISUAL: { archetype: BodyArchetype; palette: ModelPalette } = {
  archetype: 'biped',
  palette: pal('#c2a58a', '#4a4a58', '#c0c0cc'),
};

// ==================== 角色：职业 ====================

/** 职业视觉档案（决定护甲色 / 点缀色 / 是否发光 / 是否有盾） */
const CLASS_VISUALS: Record<string, { secondary: string; accent: string; emissive?: string; offhand: boolean }> = {
  warrior: { secondary: '#6a6a72', accent: '#c0392b', offhand: true },
  paladin: { secondary: '#d2c8a8', accent: '#ffe08a', emissive: '#ffe08a', offhand: true },
  hunter: { secondary: '#4a6a3a', accent: '#b04030', offhand: false },
  rogue: { secondary: '#3a3a44', accent: '#7ad2a0', offhand: false },
  priest: { secondary: '#d8d8e0', accent: '#8ad2ff', offhand: false },
  shaman: { secondary: '#6a5a3a', accent: '#4ab0d2', offhand: true },
  mage: { secondary: '#3a4a8a', accent: '#8ad2ff', emissive: '#8ad2ff', offhand: false },
  warlock: { secondary: '#4a3a5a', accent: '#8a4ad2', emissive: '#8a4ad2', offhand: false },
  monk: { secondary: '#c8b07a', accent: '#d2e040', offhand: false },
  druid: { secondary: '#5a4a2a', accent: '#7ad24a', offhand: false },
  death_knight: { secondary: '#3a4a5a', accent: '#6ae0d2', emissive: '#6ae0d2', offhand: true },
  demon_hunter: { secondary: '#4a3a52', accent: '#d24a8a', emissive: '#d24a8a', offhand: false },
  evoker: { secondary: '#6a4a3a', accent: '#e08a3a', emissive: '#e08a3a', offhand: false },
};

const DEFAULT_CLASS_VISUAL: { secondary: string; accent: string; emissive?: string; offhand: boolean } = {
  secondary: '#4a4a58',
  accent: '#c0c0cc',
  offhand: false,
};

// ==================== 怪物 / Boss ====================

/** 小怪视觉档案（48 条全量登记） */
const MOB_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number }> = {
  mob_gnoll: { archetype: 'biped', palette: pal('#a08a4a', '#6a4a2a', '#b04030') },
  mob_kobold: { archetype: 'biped_stocky', palette: pal('#8a5a3a', '#4a3a2a', '#d2a04a') },
  mob_murloc: { archetype: 'biped', palette: pal('#4a8a7a', '#2a5a5a', '#d2c84a') },
  mob_skeleton: { archetype: 'undead', palette: pal('#d8d2c0', '#a8a294', '#8a8a92') },
  mob_orc_grunt: { archetype: 'biped', palette: pal('#5a7a4a', '#6a4a2a', '#b04030') },
  mob_poison_spider: { archetype: 'insect', palette: pal('#4a3a52', '#2a2a34', '#8a4ad2', '#8a4ad2') },
  mob_shadow_bandit: { archetype: 'undead', palette: pal('#3a3a44', '#22222a', '#7a4ad2', '#7a4ad2') },
  mob_jungle_troll: { archetype: 'biped_tall', palette: pal('#4a8a6a', '#5a4a3a', '#d05a3a') },
  mob_gray_wolf: { archetype: 'quadruped', palette: pal('#8a8a92', '#5a5a64', '#d0d0d8') },
  mob_ghoul: { archetype: 'undead', palette: pal('#8a9a6a', '#4a4a3a', '#a0c040') },
  mob_iron_dwarf: { archetype: 'construct', palette: pal('#b0b8c0', '#4a4a52', '#c8c8d2') },
  mob_elemental: { archetype: 'elemental', palette: pal('#4ab0d2', '#2a5a7a', '#8ad2ff', '#4ab0d2') },
  mob_nerubian: { archetype: 'insect', palette: pal('#6a4a5a', '#3a2a34', '#b04030') },
  mob_vrykul: { archetype: 'biped_tall', palette: pal('#c8a88a', '#5a4a5a', '#c8c8d2') },
  mob_undead: { archetype: 'undead', palette: pal('#9aa88a', '#4a4a52', '#a0c040') },
  mob_brown_bear: { archetype: 'quadruped', palette: pal('#7a5230', '#4a3a20', '#d2a04a') },
  mob_boar: { archetype: 'quadruped_low', palette: pal('#6a5238', '#3a2a1a', '#c8a24a') },
  mob_centaur: { archetype: 'centaur', palette: pal('#8a6a3a', '#5a4a2a', '#b04030') },
  mob_harpy: { archetype: 'bird', palette: pal('#7a5a6a', '#4a3a44', '#d2a04a') },
  mob_naga: { archetype: 'serpent', palette: pal('#3a7a8a', '#2a4a5a', '#7ad2e0') },
  mob_ogre: { archetype: 'giant', palette: pal('#7a8a5a', '#5a4a3a', '#b04030') },
  mob_quilboar: { archetype: 'quadruped_low', palette: pal('#8a6a4a', '#4a3a24', '#c8a24a') },
  mob_scorpid: { archetype: 'insect', palette: pal('#a07a3a', '#6a4a20', '#d2a04a') },
  mob_silithid: { archetype: 'insect', palette: pal('#6a7a3a', '#3a4a20', '#c8d24a') },
  mob_tiger: { archetype: 'quadruped', palette: pal('#d2a04a', '#8a6a2a', '#f0f0e0') },
  mob_dark_iron_dwarf: { archetype: 'biped_stocky', palette: pal('#8a6a4a', '#3a3a42', '#d2691e') },
  mob_young_dragon: { archetype: 'dragon', palette: pal('#4a8a6a', '#2a5a4a', '#d2b06a'), scale: 0.55 },
  mob_imp: { archetype: 'demon', palette: pal('#b04030', '#6a2020', '#e08a3a', '#e08a3a'), scale: 0.42 },
  mob_strider: { archetype: 'bird', palette: pal('#8a6a8a', '#4a3a4a', '#e0c8a0') },
  mob_defias: { archetype: 'biped', palette: pal('#c2a58a', '#6a3a3a', '#d2d2d8') },
  mob_raptor: { archetype: 'quadruped', palette: pal('#7a8a3a', '#4a5a20', '#d2c84a') },
  mob_worgen: { archetype: 'biped', palette: pal('#5a5a62', '#3a3a42', '#d0d0d8') },
  mob_makrura: { archetype: 'insect', palette: pal('#4a7a8a', '#2a4a5a', '#7ad2e0') },
  // 怨灵的发光色从 #8ab0c8（本身已是浅蓝）压深到 #4a9ae0：真机上浅发光色在强度 1.25 × 曝光 1.4
  // 下会被 ACES 的亮部肩线直接抬成白球，丢光丢到读不出"幽蓝的鬼火"。同一条"发光色压深"纪律。
  mob_wraith: { archetype: 'orb', palette: pal('#8ab0c8', '#3a4a5a', '#bfe0f0', '#4a9ae0'), scale: 0.85 },
  // 发光色从 #9a5ad2 压深到 #7a2ac8：与怨灵同一条理由 —— 喉光与脓疱在强度 1.15 下被 ACES
  // 抬成粉白，"腐化的紫光"读成了"粉色的灯"。底色仍走 secondary，不受此改动影响。
  mob_faceless: { archetype: 'aberration', palette: pal('#5a4a6a', '#2a2a3a', '#9a5ad2', '#7a2ac8') },
  mob_dire_bear: { archetype: 'quadruped', palette: pal('#4a3a4a', '#2a2028', '#a05ad2'), scale: 1.25 },
  mob_satyr: { archetype: 'centaur', palette: pal('#7a5a3a', '#4a3a24', '#b04030') },
  mob_wyrmkin: { archetype: 'biped_tall', palette: pal('#4a8a6a', '#2a5a4a', '#d2b06a') },
  mob_basilisk: { archetype: 'serpent', palette: pal('#6a8a4a', '#3a4a24', '#c8d24a') },
  mob_void_walker: { archetype: 'orb', palette: pal('#6a4a9a', '#2a2a4a', '#b06ae0', '#b06ae0') },
  mob_demon_guard: { archetype: 'demon', palette: pal('#7a4a3a', '#3a2018', '#e08a3a', '#e08a3a') },
  mob_ice_troll: { archetype: 'biped_tall', palette: pal('#a8c8d8', '#4a5a6a', '#bfe0f0') },
  mob_plaguebearer: { archetype: 'insect', palette: pal('#7a8a5a', '#3a4a2a', '#a0c040') },
  mob_dark_caster: { archetype: 'undead', palette: pal('#4a3a5a', '#22222a', '#9a5ad2', '#9a5ad2') },
  mob_frost_serpent: { archetype: 'serpent', palette: pal('#8ac8e0', '#3a5a6a', '#bfe0f0', '#8ac8e0') },
  mob_infernal: { archetype: 'construct', palette: pal('#8a3a1a', '#3a1a10', '#ff8a3a', '#ff8a3a') },
  mob_death_knight_mob: { archetype: 'undead', palette: pal('#3a4a5a', '#22222a', '#6ae0d2', '#6ae0d2') },
  mob_ancient_protector: { archetype: 'construct', palette: pal('#5a7a4a', '#3a4a2a', '#7ad24a', '#7ad24a'), scale: 1.3 },
};

/** Boss 视觉档案（16 条全量登记，普遍放大一档） */
const BOSS_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number }> = {
  boss_dragon_whelp: { archetype: 'dragon', palette: pal('#7a4a8a', '#3a2a4a', '#e08ad2', '#e08ad2'), scale: 0.7 },
  boss_abyss_guard: { archetype: 'giant', palette: pal('#2a4a5a', '#141f28', '#4ab0d2', '#4ab0d2'), scale: 1.1 },
  boss_frost_wyrm: { archetype: 'wyrm', palette: pal('#8ac8e0', '#3a5a6a', '#bfe0f0', '#8ac8e0'), scale: 1.6 },
  boss_undead_knight: { archetype: 'undead', palette: pal('#9aa8b8', '#3a4450', '#bfe0f0'), scale: 1.15 },
  boss_lich: { archetype: 'undead', palette: pal('#a8d2e0', '#2a3a4a', '#8ad2ff', '#8ad2ff'), scale: 1.1 },
  boss_frost_giant: { archetype: 'giant', palette: pal('#a8c8e0', '#4a5a6a', '#bfe0f0', '#bfe0f0'), scale: 1.25 },
  boss_hogger: { archetype: 'giant', palette: pal('#8a5a3a', '#4a3020', '#c8a24a'), scale: 0.9 },
  boss_murloc_chieftain: { archetype: 'biped', palette: pal('#3a8a6a', '#2a5a4a', '#d2c84a'), scale: 1.15 },
  boss_troll_warlord: { archetype: 'biped_tall', palette: pal('#4a7a8a', '#5a4a3a', '#d05a3a'), scale: 1.15 },
  boss_naga_seawitch: { archetype: 'serpent', palette: pal('#3a8a9a', '#2a4a5a', '#7ad2e0', '#7ad2e0'), scale: 1.2 },
  boss_centaur_khan: { archetype: 'centaur', palette: pal('#a07a3a', '#5a4a24', '#b04030'), scale: 1.15 },
  boss_demon_lord: { archetype: 'demon', palette: pal('#8a2a2a', '#3a1010', '#ff6a3a', '#ff6a3a'), scale: 1.35 },
  boss_rock_lord: { archetype: 'construct', palette: pal('#6a6a72', '#33333a', '#c8a24a'), scale: 1.4 },
  boss_shadow_assassin: { archetype: 'undead', palette: pal('#2a2a34', '#141418', '#7a4ad2', '#7a4ad2'), scale: 1.05 },
  boss_death_lord: { archetype: 'demon', palette: pal('#3a2a3a', '#1a1420', '#6ae0d2', '#6ae0d2'), scale: 1.4 },
  boss_void_lord: { archetype: 'aberration', palette: pal('#5a2a8a', '#24103a', '#b06ae0', '#b06ae0'), scale: 1.6 },
};

/** 怪物查不到档案时的兜底（按 id 前缀区分小怪 / Boss 体量） */
const DEFAULT_MOB_VISUAL: { archetype: BodyArchetype; palette: ModelPalette; scale?: number } = { archetype: 'quadruped' as BodyArchetype, palette: pal('#7a7a82', '#4a4a52', '#b0b0b8') };
const DEFAULT_BOSS_VISUAL = { archetype: 'giant' as BodyArchetype, palette: pal('#8a5a5a', '#4a2a2a', '#d2a04a'), scale: 1.2 };

// ==================== 宠物 ====================

const PET_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number }> = {
  wolf: { archetype: 'quadruped', palette: pal('#8a8a92', '#5a5a64', '#d0d0d8'), scale: 0.9 },
  bear: { archetype: 'quadruped', palette: pal('#7a5230', '#4a3a20', '#d2a04a'), scale: 1.15 },
  cat: { archetype: 'quadruped', palette: pal('#d2a04a', '#8a6a2a', '#f0f0e0'), scale: 0.8 },
  boar: { archetype: 'quadruped_low', palette: pal('#6a5238', '#3a2a1a', '#c8a24a'), scale: 0.9 },
  devilsaur: { archetype: 'quadruped', palette: pal('#4a8a5a', '#2a5a3a', '#d2c84a'), scale: 1.1 },
  imp: { archetype: 'demon', palette: pal('#b04030', '#6a2020', '#e08a3a', '#e08a3a'), scale: 0.45 },
  voidwalker: { archetype: 'orb', palette: pal('#6a4a9a', '#2a2a4a', '#b06ae0', '#b06ae0'), scale: 1.0 },
  succubus: { archetype: 'biped', palette: pal('#b06a8a', '#5a2a3a', '#e08ad2', '#e08ad2'), scale: 0.95 },
  felhunter: { archetype: 'insect', palette: pal('#4a8a5a', '#2a4a2a', '#c8d24a', '#c8d24a'), scale: 0.9 },
  doomguard: { archetype: 'demon', palette: pal('#7a3a4a', '#331820', '#ff6a3a', '#ff6a3a'), scale: 1.25 },
};

// ==================== 探索格子道具 ====================

/**
 * 格子类型 → 道具体（`empty` 登记为不渲染，保持"全量登记"的口径完整）
 *
 * **`emissive` 槽的写法纪律（第八批）**：必须是**深色饱和色**，判据两条 —— 彩度（max−min）≥ 70
 * 且通道均值 ≤ 130，由 `styleConsistency` 双向钉住。只钉彩度是第七批中线接缝"只钉下界等于允许
 * 往亮了改"的同一条漏口：本批开工前这九条里有六条的槽均值落在 150~216，全都能通过旧守卫，
 * 真机上却是一片粉白灯泡 —— ACES 电影级色调映射在亮部把三通道一起往白里压，"更亮"的槽位
 * 观感上是"更白"。已验证的两级证据：`#ff6a1e`@1.6 → (237,202,102) 奶黄；压深到 `#ff4a12`@1.15
 * → (252,155,40)，数值上更暗、观感上反而又亮又饱和（第五批熔岩口、第七批火盆同一坑）。
 * 配套的另外两条在 `parts.ts`：发光件**底色**走发光色的近黑版本、强度留在线性段 0.45~1.6。
 */
const PROP_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number; invisible?: boolean }> = {
  monster: { archetype: 'crystal', palette: pal('#d24a4a', '#5a2020', '#ff7a6a', '#e01f30'), scale: 0.9 },
  // 宝箱原先完全没有 emissive 槽，而配方给锁孔写了 emissiveIntensity 1.1 —— 材质层的 emissive
  // 缺省是 #000000，于是"上了锁的微光"配了等于没配，渲成一块不发光的小灰粒。
  // 全仓扫下来这一条是唯一的缺槽命中，守卫现在按"写了强度就必须有槽"钉死。
  treasure: { archetype: 'chest', palette: pal('#8a6a3a', '#5a4020', '#ffd76a', '#c8780f') },
  // 陷阱补自发光槽：中央警讯宝石要真的发光（旧调色板没有 emissive，配方里写了 emissiveIntensity 也不亮）
  // accent 从 #c8c8d2（均值 202，几乎是白）压到钢灰：它是**金属**反照率，会去染镜面反射的色，
  // 近白的钢色 + 五盏强灯 = 真机上整块底盘是一面粉白镜子（近景裁剪量到该窗均值 173.9、彩度 23，
  // 是满图"高亮度低彩度"像素的头号来源）。铁器该读成中灰钢，不是白瓷。
  trap: { archetype: 'trap', palette: pal('#8a8a92', '#4a4a52', '#6e7480', '#e04a12') },
  // 神龛与 Boss 门曾同为紫色系（#8a7ad2 / #8a3ad2），真机上"深色立柱 + 亮顶"两者要靠猜。
  // 现在神龛走青石 + 暖金灯火（祭坛语义），Boss 门保留邪紫（传送门语义），轮廓 + 色相双重区分。
  //
  // **accent 是两侧幡的漫反射反照率，不是发光槽**，因此不受上面那条发光色双向卡管，得单独收口。
  // 旧值 `#ffd76a`（均值 192）太亮：28 块 `0.05×0.42` 的薄板法线正对主平行光 `#ffe0c0@3.0`，
  // 漫反射项直接顶穿 ACES 的亮部肩线，真机满图"米黄/象牙白"像素（亮度≥200 且 R≥220 且 B≥150）
  // 有 77% 出自它 —— 关掉主平行光那 3.0 的强度，这批像素一次掉掉 92%。
  // 这不是镜面高光：把粗度从 0.75 提到 1.0，米黄占比反而从 0.026% **升**到 0.038%、metalness
  // 归零升到 0.042%，所以第九批那条"发光件粗度下限"在这里是错药，别照着抄。
  // 压到 `#c8912a`（均值 129）后近景裁剪窗内米黄归零、窗内最亮从 (248,230,185) 回到 (243,198,125)，
  // 窗内亮度只降 0.7%，幡仍读成与顶灯同族的饱和金色（判别件不能压成暗棕木片，见验收档案 K5）。
  event: { archetype: 'shrine', palette: pal('#7a8a96', '#46505c', '#c8912a', '#e08a10') },
  rest: { archetype: 'campfire', palette: pal('#c87a2a', '#5a3a1a', '#ffb347', '#e8680f') },
  // 商店与路牌此前共用同一份调色板（`#8a6a4a / #4a3a2a / #d2b06a`），真机复核时两格几乎同形同色、
  // 玩家无法从画面上分辨"能买的"和"看任务的"。商店改为暖黄篷 + 深木 + 发光招牌，与路牌拉开。
  shop: { archetype: 'shop_stall', palette: pal('#6a4a32', '#3f2d20', '#e0b050', '#d99212') },
  board: { archetype: 'signpost', palette: pal('#8a6a4a', '#4a3a2a', '#d2b06a') },
  boss: { archetype: 'portal', palette: pal('#8a3ad2', '#3a1a5a', '#d24aff', '#8a1ad2') },
  start: { archetype: 'crystal', palette: pal('#d2b06a', '#5a4a2a', '#ffe08a', '#d98a10'), scale: 0.8 },
  empty: { archetype: 'rock', palette: pal('#5a5a64', '#3a3a42', '#7a7a82'), invisible: true },
  // 墙体（探索迷宫的墙段，由场景层按 walls 字段实例化）
  wall: { archetype: 'wall', palette: pal('#6a6258', '#3a3630', '#8a8278') },
};

// ==================== 主题装饰层 ====================

/**
 * 主题装饰道具（不是格子道具 —— 它们不对应任何 `CellType`、不可交互、纯氛围）
 *
 * 与格子道具同登记在 `prop` 命名空间下，由 `SceneEnvironment.decorProp` 按主题引用、
 * 场景层按 `decorDensity` 铺在**已揭示的空格**上。之所以要单独一张表而不是塞进
 * `PROP_VISUALS`：那张表的键就是格子类型，混进非格子键会让"格子 → 模型"这份契约变得
 * 说不清（校验闸正是按格子类型派生期望集的）。
 *
 * `emissive` 槽在这里是**硬性**的：`buildProceduralModel` 只在调色板有 `emissive` 时才给
 * 材质发自发光色，配方写了 `emissiveIntensity` 而调色板没这一槽，渲出来就是不发光的灰块
 * （陷阱格踩过这个坑）。守卫钉死这一条。
 */
const DECOR_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number }> = {
  // 玄武岩走冷灰偏亮一档（必须比火山地面反照率更亮，否则整块岩石会糊成黑斑看不见）。
  // 熔岩刻意取**深橙而不是亮橙**：ACES 在亮部会把三通道一起往白里压，亮橙配高强度会渲成奶黄
  // （实测 #ff6a1e@1.6 → 237,202,102；#ff4a12@1.15 → 252,155,40），红色仍由发光体给，不由岩石给
  lava_vent: { archetype: 'lava_vent', palette: pal('#3a3340', '#57494e', '#8a4a2e', '#ff4a12') },
};

// ==================== 战斗舞台身份层 ====================

/**
 * 战斗舞台的氛围道具（与格子道具、主题装饰层都不相干，由 `planStageProps` 摆放）
 *
 * 同样登记在 `prop` 命名空间、同样**单独一张表**，理由与 `DECOR_VISUALS` 一致：
 * `PROP_VISUALS` 的键就是格子类型，混进非格子键会把"格子 → 模型"那份契约说糊。
 *
 * 三条配方的调色板各管一件事，守卫按"原型 + 调色板两两不同"钉住：
 * - 火盆给暖（`emissive` 必须是**深色饱和橙**，`#ff6a1e` 那一档在 ACES 下会渲成奶黄）；
 * - 残柱走暖灰石色，必须比地台反照率亮一档 —— 它是背景剪影，压暗就与黑幕融为一体；
 * - 碎石走中性石灰，但反照率必须比地台 `#3a3f52` 亮一档（守卫钉死），否则铺了等于没铺
 *   （铺点是哈希决定的，看不见就没有第二条证据能发现它）。
 */
const STAGE_DECOR_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number }> = {
  stage_brazier: { archetype: 'stage_brazier', palette: pal('#3c3540', '#57494e', '#b8863c', '#e8480f') },
  // 残柱第一轮给的是 #7b7266，真机上六根柱子亮成一片浅灰墓碑、把两军的剪影压了下去。
  // 背景层的职责是让剪影读得开，不是自己抢画面，压暗一档仍高于地台即可
  stage_monolith: { archetype: 'stage_monolith', palette: pal('#5f584c', '#4a443c', '#736a5d') },
  // 碎石必须比地台反照率亮一档（守卫钉死），否则铺了等于没铺；第一轮给的冷蓝灰在暖砂岩
  // 那半边上读成"谁扔了一把蓝色碎冰"，换成中性偏暖的石灰，两半边都贴得住
  stage_grit: { archetype: 'stage_grit', palette: pal('#57504a', '#665e56', '#7a7268') },
};

// ==================== 装备槽位 ====================

/** 稀有度 → 金属件颜色（档位视觉：common→legendary 逐级更亮） */
export const RARITY_METAL: Record<string, string> = {
  common: '#9a9aa2',
  uncommon: '#5ad26a',
  rare: '#4a8ad2',
  epic: '#9a5ad2',
  legendary: '#e08a3a',
};

const EQUIP_VISUALS: Record<string, { archetype: BodyArchetype; palette: ModelPalette }> = {
  weapon1: { archetype: 'weapon', palette: pal('#6a5a4a', '#4a4a52', '#c8c8d2') },
  weapon2: { archetype: 'shield', palette: pal('#6a5a4a', '#4a4a52', '#b0b0b8') },
  helm: { archetype: 'helm', palette: pal('#4a4a52', '#33333a', '#b0b0b8') },
  chest: { archetype: 'plate', palette: pal('#4a4a52', '#33333a', '#a8a8b2') },
  gloves: { archetype: 'plate', palette: pal('#5a4a3a', '#3a2a20', '#a08a6a') },
  legs: { archetype: 'plate', palette: pal('#4a4a52', '#33333a', '#8a8a92') },
  boots: { archetype: 'plate', palette: pal('#5a4a3a', '#3a2a20', '#9a8a72') },
};

// ==================== 登记表构建 ====================

/** 全量登记（模块加载时一次性构造，之后只读） */
const ENTRIES = new Map<string, ModelEntry>();

/** 写入登记表（同 kind+id 覆盖并保留最后一次登记） */
function put(entry: ModelEntry): void {
  ENTRIES.set(`${entry.kind}:${entry.id}`, entry);
}

function registerVisual(
  kind: ModelKind,
  table: Record<string, { archetype: BodyArchetype; palette: ModelPalette; scale?: number; invisible?: boolean }>,
): void {
  for (const [id, visual] of Object.entries(table)) {
    put(defineEntry(kind, id, visual.archetype, visual.palette, {
      scale: visual.scale,
      invisible: visual.invisible,
    }));
  }
}

registerVisual('character', RACE_VISUALS);
registerVisual('monster', MOB_VISUALS);
registerVisual('monster', BOSS_VISUALS);
registerVisual('pet', PET_VISUALS);
registerVisual('prop', PROP_VISUALS);
registerVisual('prop', DECOR_VISUALS);
registerVisual('prop', STAGE_DECOR_VISUALS);

for (const [slot, visual] of Object.entries(EQUIP_VISUALS)) {
  put(defineEntry('equip', slot, visual.archetype, visual.palette));
}

// 装备稀有度档位（同一槽位 × 5 档稀有度 → 更亮的金属色 + 传奇微发光）
for (const slot of Object.keys(EQUIP_VISUALS)) {
  for (const [rarity, metal] of Object.entries(RARITY_METAL)) {
    const base = EQUIP_VISUALS[slot];
    const palette: ModelPalette = {
      ...base.palette,
      accent: metal,
      emissive: rarity === 'legendary' ? metal : base.palette.emissive,
    };
    put(defineEntry('equip', `${slot}:${rarity}`, base.archetype, palette, {
      scale: rarity === 'legendary' ? 1.06 : 1,
    }));
  }
}

/** 占位体（显式登记的灰阶胶囊，未命中 id 一律落到这里） */
const FALLBACK_ENTRY: ModelEntry = {
  kind: 'prop',
  id: '__fallback__',
  placeholder: true,
  recipe: makeRecipe('fallback', pal('#7a7a82', '#4a4a52', '#b0b0b8')),
};

// ==================== 查询 API ====================

/** 组合键 */
function key(kind: ModelKind, id: string): string {
  return `${kind}:${id}`;
}

/** 取登记条目（未登记返回 undefined，供调用方自行决定回退策略） */
export function getModelEntry(kind: ModelKind, id: string): ModelEntry | undefined {
  return ENTRIES.get(key(kind, id));
}

/** 解析条目：未登记时落到占位体并标记 `usedFallback` */
export function resolveModel(kind: ModelKind, id: string): ResolvedModel {
  const entry = ENTRIES.get(key(kind, id));
  if (entry) return { entry, usedFallback: false };
  return { entry: { ...FALLBACK_ENTRY, kind, id }, usedFallback: true };
}

/** 角色模型解析（种族体 + 职业护甲色 + 可选武器/头盔挂件） */
export interface CharacterModelBundle {
  /** 本体条目（含最终调色板） */
  body: ModelEntry;
  /** 武器挂件（未穿戴为 null） */
  weapon: ModelEntry | null;
  /** 盾牌挂件（职业无副手或未穿戴为 null） */
  offhand: ModelEntry | null;
  /** 头盔挂件（未穿戴为 null） */
  helm: ModelEntry | null;
  /** 本体是否走了兜底外观 */
  usedFallback: boolean;
}

/** 角色穿戴摘要（只取 3D 表现需要的字段，避免把整个 Item 结构灌进渲染层） */
export interface CharacterEquipSummary {
  weapon1?: string | null;
  weapon2?: string | null;
  helm?: string | null;
  chest?: string | null;
  gloves?: string | null;
  legs?: string | null;
  boots?: string | null;
  /** 各槽位稀有度（与上面同键；缺省按 common 档） */
  rarities?: Partial<Record<keyof Omit<CharacterEquipSummary, 'rarities'>, string>>;
}

/** 取稀有度档位的装备条目（未登记稀有度退回基础槽位条目） */
function equipEntry(slot: string, rarity?: string): ModelEntry | null {
  if (!slot) return null;
  const keyed = rarity ? getModelEntry('equip', `${slot}:${rarity}`) : undefined;
  return keyed ?? getModelEntry('equip', slot) ?? null;
}

/**
 * 解析角色模型（战斗舞台与角色面板的唯一入口）
 *
 * 职业不改变骨架，只覆写护甲色 / 点缀色 / 发光；种族缺条目回退到默认人形外观，
 * 与 `resolveModel` 的灰阶占位体区分开——角色永远不该是灰人。
 */
export function resolveCharacterModel(
  raceId: string,
  classId: string,
  equipment: CharacterEquipSummary = {},
): CharacterModelBundle {
  const raceVisual = RACE_VISUALS[raceId] ?? DEFAULT_RACE_VISUAL;
  const classVisual = CLASS_VISUALS[classId] ?? DEFAULT_CLASS_VISUAL;
  const palette: ModelPalette = {
    body: raceVisual.palette.body,
    secondary: classVisual.secondary,
    accent: classVisual.accent,
    emissive: classVisual.emissive,
  };
  const body: ModelEntry = {
    kind: 'character',
    id: `${raceId}:${classId}`,
    scale: raceVisual.scale,
    recipe: makeRecipe(raceVisual.archetype, palette),
  };
  const weapon = equipment.weapon1 ? equipEntry('weapon1', equipment.rarities?.weapon1) : null;
  const offhand = classVisual.offhand && equipment.weapon2
    ? equipEntry('weapon2', equipment.rarities?.weapon2)
    : null;
  const helm = equipment.helm ? equipEntry('helm', equipment.rarities?.helm) : null;
  return { body, weapon, offhand, helm, usedFallback: !RACE_VISUALS[raceId] };
}

/** 挂件挂载描述：一条挂件条目 + 它要挂到本体身上的哪个挂点（挂点名见配方 `sockets` 表与 `findSocket`） */
export interface ModelAttachment {
  /** 挂点名（`weapon` / `shield` / `helm`，本体原型没有该挂点时渲染层跳过这一件） */
  socket: string;
  /** 挂件条目（程序化配方，几何与材质按指纹走共享缓存） */
  entry: ModelEntry;
}

/**
 * 角色挂件 → 挂载清单（纯函数）
 *
 * 槽位与挂点的对应关系只在这里出现一次：主手武器走 `weapon`、副手盾走 `shield`（与主手镜像的
 * 另一侧手掌）、头盔走 `helm`。缺件不进清单（返回空数组而不是三个 null 占位），渲染层据此
 * 一个节点都不必挂 —— 卸下装备时预览窗里的那一件就是真的没了，不是藏起来。
 */
export function characterEquipAttachments(bundle: CharacterModelBundle): ModelAttachment[] {
  const list: ModelAttachment[] = [];
  if (bundle.weapon) list.push({ socket: 'weapon', entry: bundle.weapon });
  if (bundle.offhand) list.push({ socket: 'shield', entry: bundle.offhand });
  if (bundle.helm) list.push({ socket: 'helm', entry: bundle.helm });
  return list;
}

/** 解析怪物条目（按 id 前缀区分小怪 / Boss 的兜底体量） */
export function resolveEnemyModel(enemyId: string): ResolvedModel {
  const hit = ENTRIES.get(key('monster', enemyId));
  if (hit) return { entry: hit, usedFallback: false };
  const isBoss = enemyId.startsWith('boss_');
  const visual = isBoss ? DEFAULT_BOSS_VISUAL : DEFAULT_MOB_VISUAL;
  return {
    entry: {
      kind: 'monster',
      id: enemyId,
      placeholder: true,
      scale: visual.scale,
      recipe: makeRecipe(visual.archetype, visual.palette),
    },
    usedFallback: true,
  };
}

/** 解析宠物条目 */
export function resolvePetModel(petType: string): ResolvedModel {
  return resolveModel('pet', petType);
}

/** 解析格子道具（`empty` 等登记为不渲染的条目由调用方按 `invisible` 跳过） */
export function resolveCellProp(cellType: string): ResolvedModel {
  return resolveModel('prop', cellType);
}

// ==================== 校验闸 ====================

/** 期望 id 集（派生自数据表，新增数据忘记登记即被校验闸点名） */
export interface ExpectedIdSets {
  /** 全部种族 id */
  races: string[];
  /** 全部职业 id */
  classes: string[];
  /** 全部小怪 + Boss 模板 id */
  monsters: string[];
  /** 全部宠物类型 */
  pets: string[];
  /** 全部格子类型（含 wall） */
  props: string[];
  /** 全部装备槽位 */
  equipSlots: string[];
}

/** 取期望 id 集（纯派生，无副作用） */
export function getExpectedIdSets(): ExpectedIdSets {
  return {
    races: RACES.map(r => r.id),
    classes: CLASSES.map(c => c.id),
    monsters: [...MOBS.map(m => m.id), ...BOSSES.map(b => b.id)],
    pets: [...Object.keys(HUNTER_PETS), ...Object.keys(WARLOCK_PETS)],
    props: [...Object.keys(CELL_ICONS), 'wall'],
    equipSlots: Object.keys(SLOT_ICONS),
  };
}

/** 某个 kind 下缺失登记的 id */
export function findMissingIds(kind: ModelKind, ids: string[]): string[] {
  return ids.filter(id => !ENTRIES.has(key(kind, id)));
}

/** 校验报告 */
export interface ModelRegistryReport {
  /** 缺失登记的 id（硬性失败） */
  missing: string[];
  /** 显式占位（`placeholder: true`）的条目键 */
  placeholders: string[];
  /** 配方部件数为 0 的条目键（结构性错误） */
  emptyRecipes: string[];
  /** 已登记条目总数 */
  total: number;
  /** 是否通过（missing 与 emptyRecipes 均为空） */
  ok: boolean;
}

/** 跑一遍登记完整性校验（不产生副作用，供 DEV 闸与单测共用） */
export function inspectModelRegistry(): ModelRegistryReport {
  const expected = getExpectedIdSets();
  const missing: string[] = [
    ...findMissingIds('character', expected.races).map(id => `character:${id}`),
    ...findMissingIds('monster', expected.monsters).map(id => `monster:${id}`),
    ...findMissingIds('pet', expected.pets).map(id => `pet:${id}`),
    ...findMissingIds('prop', expected.props).map(id => `prop:${id}`),
    ...findMissingIds('equip', expected.equipSlots).map(id => `equip:${id}`),
  ];

  const placeholders: string[] = [];
  const emptyRecipes: string[] = [];
  for (const [k, entry] of ENTRIES) {
    if (entry.placeholder) placeholders.push(k);
    if (!entry.recipe.parts.length) emptyRecipes.push(k);
  }
  return {
    missing,
    placeholders,
    emptyRecipes,
    total: ENTRIES.size,
    ok: missing.length === 0 && emptyRecipes.length === 0,
  };
}

/**
 * 登记完整性校验（开发期点名）
 *
 * 口径与 `src/data/validate.ts` 一致：错误走 `console.error` 逐条列出，
 * 返回值给单测断言；生产构建时调用点被 `import.meta.env.DEV` 整段摇掉。
 */
export function validateModelRegistry(): ModelRegistryReport {
  const report = inspectModelRegistry();
  if (!report.ok) {
    if (report.missing.length) {
      console.error(`[模型校验] ${report.missing.length} 个业务 id 未登记模型，将落到灰阶占位体:`);
      report.missing.forEach(id => console.error(`  - ${id}`));
    }
    if (report.emptyRecipes.length) {
      console.error(`[模型校验] ${report.emptyRecipes.length} 个登记条目配方为空:`);
      report.emptyRecipes.forEach(id => console.error(`  - ${id}`));
    }
  }
  return report;
}

/** 已登记条目快照（只读，供调试面板与单测遍历） */
export function listModelEntries(): ModelEntry[] {
  return [...ENTRIES.values()];
}

/** 条目数（体积/覆盖度巡检用） */
export function modelEntryCount(): number {
  return ENTRIES.size;
}
