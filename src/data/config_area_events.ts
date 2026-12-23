/**
 * @fileoverview 区域专属事件模板数据（阶段四：内容丰富与平衡；P17-027 事件池扩充）
 *
 * 【数据分层归属：A 层 · 编译期固定纯配置源】
 * 不进 IndexedDB，admin 后台不可编辑。原因：事件模板为 `AreaEventTemplate` 函数形态
 * （接收 areaLevel 返回 RandomEventResult），含行为逻辑不可序列化，运行时由探索模块直接 import 调用。
 *
 * 为每个区域提供专属的随机事件模板，让"这个区域"有专属事件记忆点。
 * 事件以 `AreaEventTemplate`（接收 areaLevel 返回 `RandomEventResult`）形态存储，
 * 结算时复用 `effectHandlers` 注册表，不新增效果类型（仍为 heal/mana/exp/damage/mpLoss/gold）。
 *
 * 触发逻辑：`generateRandomEvent` 在 `areaEvents` 非空时按 `AREA_EVENT_MIX_PROBABILITY`
 * 从中选取模板并用 areaLevel 构造，否则走通用事件。`store.ts` 的 `buildAreaConfig`
 * 通过 `getAreaEventTemplates(location.id)` 查找当前区域的专属事件。
 *
 * P11-403 修复：原 AREA_EVENT_TEMPLATES 的 key 为主题名（forest/cave/ruins），
 * 但 store.ts 按 location.id 查找，导致区域专属事件永远不触发。
 * 现改为通过 AREA_THEME_MAP 将 location.id 映射到区域主题，再由主题查事件模板。
 *
 * P17-027 扩充：原结构将 10 个主题归并为 3 个事件类别（forest/cave/ruins）×2 模板，
 * 全部 46 区共享 6 条事件，且归并错位（海岸/火山/冰雪/虫巢共用"地下暗河/蝙蝠"事件）、
 * 个别文案与效果错配（文案声称扣血/扣蓝但 effect 仅为 exp/gold）。
 * 现按 10 个主题各配 3 条专属事件（共 30 条），删去类别归并层；
 * 所有文案只描述真实结算的效果，数值随 areaLevel 缩放。
 *
 * 扩展方式：在 AREA_EVENT_TEMPLATES 中按主题追加模板；新增主题时同步在
 * AREA_THEME_MAP（src/config/exploration.ts）登记并在此添加对应事件池。
 */
import { AREA_THEME_MAP } from '@/config/exploration';
import type { AreaEventTemplate } from '@/modules/exploration/types';

/**
 * 区域专属事件模板映射（按区域主题索引）
 *
 * key 为区域主题（与 `AREA_THEME_MAP` 的 theme 字段对应，10 种）；
 * value 为该主题的事件模板数组（每主题 3 条，收益/风险混搭）。
 *
 * 同一主题的所有 location.id 共享同一组事件模板。
 */
export const AREA_EVENT_TEMPLATES: Record<string, AreaEventTemplate[]> = {
  // 森林：自然主题（符文回蓝、草药回血、毒藤历练）
  forest: [
    (lv) => ({
      message: `古老的精灵符文在树干上浮现，恢复了你 ${lv * 4 + 8} 点法力`,
      icon: 'game-icons:emerald',
      effect: { type: 'mana', amount: lv * 4 + 8 },
    }),
    (lv) => ({
      message: `毒藤缠绕住你的脚踝，挣脱后对丛林的危险有了新的领悟，获得了 ${lv * 6 + 5} 点经验`,
      icon: 'game-icons:thorny-vine',
      effect: { type: 'exp', amount: lv * 6 + 5 },
    }),
    (lv) => ({
      message: `古树渗出琥珀色的树液，恢复了 ${lv * 5 + 10} 点生命值`,
      icon: 'game-icons:water-drop',
      effect: { type: 'heal', amount: lv * 5 + 10 },
    }),
  ],

  // 平原：开阔地/商路（旅人钱袋、野蜂、清泉）
  plains: [
    (lv) => ({
      message: `风滚草间散落着旅人的钱袋，获得了 ${lv * 6 + 12} 金币`,
      icon: 'game-icons:two-coins',
      effect: { type: 'gold', amount: lv * 6 + 12 },
    }),
    (lv) => ({
      message: `一群野蜂被惊动，受到 ${lv * 2 + 4} 点伤害`,
      icon: 'game-icons:caltrops',
      effect: { type: 'damage', amount: lv * 2 + 4 },
    }),
    (lv) => ({
      message: `草原上的清泉甘甜可口，恢复了 ${lv * 5 + 8} 点生命值`,
      icon: 'game-icons:water-drop',
      effect: { type: 'heal', amount: lv * 5 + 8 },
    }),
  ],

  // 丛林：湿热毒瘴（花蜜、瘴气、失落背囊）
  jungle: [
    (lv) => ({
      message: `巨大的花朵渗出晶莹花蜜，恢复了 ${lv * 5 + 10} 点生命值`,
      icon: 'game-icons:potion-ball',
      effect: { type: 'heal', amount: lv * 5 + 10 },
    }),
    (lv) => ({
      message: `潮湿的瘴气侵蚀了你的法力，损失了 ${lv * 2 + 4} 点魔法值`,
      icon: 'game-icons:magic-swirl',
      effect: { type: 'mpLoss', amount: lv * 2 + 4 },
    }),
    (lv) => ({
      message: `在藤蔓间发现了失落探险者的背囊，获得了 ${lv * 7 + 14} 金币`,
      icon: 'game-icons:treasure-map',
      effect: { type: 'gold', amount: lv * 7 + 14 },
    }),
  ],

  // 海岸：潮汐水系（搁浅补给、潮汐祭坛、湿滑礁石）
  coast: [
    (lv) => ({
      message: `退潮后的沙滩上搁浅着一只补给箱，获得了 ${lv * 6 + 13} 金币`,
      icon: 'game-icons:treasure-map',
      effect: { type: 'gold', amount: lv * 6 + 13 },
    }),
    (lv) => ({
      message: `潮汐祭坛在月光下苏醒，恢复了 ${lv * 4 + 9} 点魔法值`,
      icon: 'game-icons:emerald',
      effect: { type: 'mana', amount: lv * 4 + 9 },
    }),
    (lv) => ({
      message: `湿滑的礁石让你跌倒，受到 ${lv * 2 + 5} 点伤害`,
      icon: 'game-icons:caltrops',
      effect: { type: 'damage', amount: lv * 2 + 5 },
    }),
  ],

  // 山脉：高地/岩洞（落石、鹰巢宝石、祭坛山风）
  mountain: [
    (lv) => ({
      message: `松动的落石从山脊滚落，受到 ${lv * 3 + 5} 点伤害`,
      icon: 'game-icons:caltrops',
      effect: { type: 'damage', amount: lv * 3 + 5 },
    }),
    (lv) => ({
      message: `鹰巢中散落着过往旅人遗失的宝石，获得了 ${lv * 8 + 15} 金币`,
      icon: 'game-icons:coins',
      effect: { type: 'gold', amount: lv * 8 + 15 },
    }),
    (lv) => ({
      message: `高山祭坛的风拂过伤口，恢复了 ${lv * 5 + 10} 点生命值`,
      icon: 'game-icons:star-altar',
      effect: { type: 'heal', amount: lv * 5 + 10 },
    }),
  ],

  // 火山：熔岩热力（温泉、硫磺蒸气、火成矿石）
  volcanic: [
    (lv) => ({
      message: `火山温泉蒸腾着热气，浸泡后恢复了 ${lv * 6 + 10} 点生命值`,
      icon: 'game-icons:water-drop',
      effect: { type: 'heal', amount: lv * 6 + 10 },
    }),
    (lv) => ({
      message: `灼热的硫磺蒸气呛得你法力涣散，损失了 ${lv * 2 + 5} 点魔法值`,
      icon: 'game-icons:magic-swirl',
      effect: { type: 'mpLoss', amount: lv * 2 + 5 },
    }),
    (lv) => ({
      message: `冷却的岩浆裂隙中嵌着火成矿石，获得了 ${lv * 8 + 16} 金币`,
      icon: 'game-icons:two-coins',
      effect: { type: 'gold', amount: lv * 8 + 16 },
    }),
  ],

  // 冰雪：严寒（寒风、冰层符文、冰晶奥术）
  frozen: [
    (lv) => ({
      message: `刺骨的寒风让你寸步难行，受到 ${lv * 2 + 5} 点伤害`,
      icon: 'game-icons:caltrops',
      effect: { type: 'damage', amount: lv * 2 + 5 },
    }),
    (lv) => ({
      message: `冰层下封存着古代符文，解读后获得了 ${lv * 9 + 14} 点经验值`,
      icon: 'game-icons:spell-book',
      effect: { type: 'exp', amount: lv * 9 + 14 },
    }),
    (lv) => ({
      message: `冰晶折射出纯净的奥术光辉，恢复了 ${lv * 4 + 9} 点魔法值`,
      icon: 'game-icons:emerald',
      effect: { type: 'mana', amount: lv * 4 + 9 },
    }),
  ],

  // 虫巢：虫群（啃噬、蜜露、储水巢室）
  hive: [
    (lv) => ({
      message: `虫群从四面涌来啃噬，受到 ${lv * 3 + 4} 点伤害`,
      icon: 'game-icons:bat-wing',
      effect: { type: 'damage', amount: lv * 3 + 4 },
    }),
    (lv) => ({
      message: `蜂巢中的蜜露蕴含奇异能量，恢复了 ${lv * 4 + 8} 点魔法值`,
      icon: 'game-icons:potion-ball',
      effect: { type: 'mana', amount: lv * 4 + 8 },
    }),
    (lv) => ({
      message: `你找到了虫巢的储水巢室，恢复了 ${lv * 5 + 9} 点生命值`,
      icon: 'game-icons:water-drop',
      effect: { type: 'heal', amount: lv * 5 + 9 },
    }),
  ],

  // 荒原：干渴/拾荒（拾荒遗物、干渴酷热、古商道路标）
  wasteland: [
    (lv) => ({
      message: `拾荒者的遗物半埋在沙土中，获得了 ${lv * 7 + 13} 金币`,
      icon: 'game-icons:coins',
      effect: { type: 'gold', amount: lv * 7 + 13 },
    }),
    (lv) => ({
      message: `干渴与酷热消磨着你的意志，损失了 ${lv * 2 + 4} 点魔法值`,
      icon: 'game-icons:magic-swirl',
      effect: { type: 'mpLoss', amount: lv * 2 + 4 },
    }),
    (lv) => ({
      message: `辨认出古老商道的路标，获得了 ${lv * 8 + 12} 点经验值`,
      icon: 'game-icons:spell-book',
      effect: { type: 'exp', amount: lv * 8 + 12 },
    }),
  ],

  // 腐化：黑暗/诅咒（亡者低语、腐蚀之雾、诅咒宝箱）
  corrupt: [
    (lv) => ({
      message: `亡者的低语中夹杂着禁忌的知识，获得了 ${lv * 11 + 16} 点经验值`,
      icon: 'game-icons:spell-book',
      effect: { type: 'exp', amount: lv * 11 + 16 },
    }),
    (lv) => ({
      message: `腐蚀之雾灼伤了你的皮肤，受到 ${lv * 3 + 5} 点伤害`,
      icon: 'game-icons:thorny-vine',
      effect: { type: 'damage', amount: lv * 3 + 5 },
    }),
    (lv) => ({
      message: `被诅咒的宝箱里堆满不义之财，获得了 ${lv * 9 + 18} 金币`,
      icon: 'game-icons:treasure-map',
      effect: { type: 'gold', amount: lv * 9 + 18 },
    }),
  ],
};

/**
 * 根据 location.id 获取该区域的专属事件模板
 *
 * 查找流程：location.id → AREA_THEME_MAP 主题 → AREA_EVENT_TEMPLATES。
 * 任一环节未命中则返回空数组（走通用事件）。
 *
 * @param locationId - 区域 ID（与 config_locations.ts 的 location.id 对应）
 * @returns 该区域的专属事件模板数组；未命中时返回空数组
 */
export function getAreaEventTemplates(locationId: string): AreaEventTemplate[] {
  const theme = AREA_THEME_MAP[locationId]?.theme;
  if (!theme) return [];
  return AREA_EVENT_TEMPLATES[theme] ?? [];
}
