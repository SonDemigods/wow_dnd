/**
 * @fileoverview 各配置表的表单字段定义
 * @description 定义 14 张配置表在 AdminForm 中编辑时的字段列表。
 * @module admin/formFields
 */
// P17-018 修复：formFieldsMap 是 modules/admin/schema.ts 的运行时依赖，
// 原放于 components/admin/config-meta 会构成 modules/admin ↔ components/admin
// 目录级值导入互指环，现归位到 modules/admin（组件层单向引用本模块）。
// FormField 为纯类型导入（编译期擦除），不构成运行时依赖。
import type { ConfigTableName } from './types';
import type { FormField } from '@/components/admin/fields/types';
import { TALENT_EFFECT_TYPES } from '@/modules/character/talents';
import { BOSS_MECHANIC_TYPES } from '@/modules/boss/types';

/** 各配置表的表单字段定义 */
export const formFieldsMap: Record<ConfigTableName, FormField[]> = {
  factions: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识，如 alliance' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '阵营名称' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标，如 🦁' },
    { key: 'color', label: '颜色', type: 'color' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '阵营描述' },
  ],
  races: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '种族名称' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'factionId', label: '阵营ID', type: 'text', placeholder: 'alliance / horde / neutral' },
    { key: 'bonus', label: '属性加成', type: 'json', placeholder: '{"str": 2, "con": 1}' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '种族描述' },
  ],
  classes: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '职业名称' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'primaryStat', label: '主属性', type: 'select', options: [
      { value: 'str', label: '力量 (str)' },
      { value: 'dex', label: '敏捷 (dex)' },
      { value: 'con', label: '体质 (con)' },
      { value: 'int', label: '智力 (int)' },
      { value: 'wis', label: '感知 (wis)' },
      { value: 'cha', label: '魅力 (cha)' },
    ] },
    { key: 'factionsIds', label: '可选阵营', type: 'multiselect' },
    { key: 'raceIds', label: '可选种族', type: 'multiselect' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '职业描述' },
    { key: 'color', label: '颜色', type: 'color' },
    { key: 'bonus', label: '属性加成', type: 'json', placeholder: '{"str": 1, "int": 2}' },
  ],
  items: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '物品名称' },
    { key: 'subtype', label: '子类型', type: 'select', options: [
      { value: 'potion', label: '药水 (potion)' },
      { value: 'scroll', label: '卷轴 (scroll)' },
      { value: 'food', label: '食物 (food)' },
      { value: 'material', label: '材料 (material)' },
      { value: 'quest', label: '任务物品 (quest)' },
      { value: 'misc', label: '杂项 (misc)' },
    ] },
    { key: 'rarity', label: '稀有度', type: 'text', placeholder: 'common/uncommon/rare/epic/legendary' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '物品描述' },
    { key: 'effects', label: '效果列表', type: 'json', placeholder: '[{"type":"heal","value":50}]' },
    // P16-005：能力标签由配置层显式声明（plan.md §3.4），后台新建行必须一并填写，
    // 否则物品能力判定（可用/可堆叠/可出售）会落空
    { key: 'capabilities', label: '能力标签', type: 'json', placeholder: '["describable","usable","stackable","sellable"]' },
    { key: 'value', label: '价值', type: 'number', min: 0 },
    { key: 'level', label: '物品等级', type: 'number' },
    { key: 'template', label: '模板', type: 'text', placeholder: '物品模板标识' },
  ],
  equipmentItems: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '装备名称' },
    { key: 'type', label: '类型', type: 'select', options: [
      { value: 'weapon', label: '武器 (weapon)' },
      { value: 'armor', label: '护甲 (armor)' },
    ] },
    { key: 'rarity', label: '稀有度', type: 'text', placeholder: 'common/uncommon/rare/epic/legendary' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '装备描述' },
    { key: 'bonus', label: '属性加成', type: 'json', placeholder: '{"str": 3}' },
    // P16-005：同 items，装备能力需显式声明；缺该列的行读库后能力判定全部落空
    { key: 'capabilities', label: '能力标签', type: 'json', placeholder: '["describable","equippable","sellable","enchantable"]' },
    { key: 'value', label: '价值', type: 'number', min: 0 },
    { key: 'slots', label: '适用槽位', type: 'multiselect' },
    { key: 'levelRequirement', label: '等级需求', type: 'number' },
    { key: 'template', label: '模板', type: 'text', placeholder: '装备模板标识' },
  ],
  mobs: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '怪物名称' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'maxHp', label: '最大生命值', type: 'number', required: true, min: 1 },
    { key: 'damage', label: '伤害范围', type: 'json', placeholder: '[5, 15]' },
    { key: 'xp', label: '经验值', type: 'number' },
    { key: 'gold', label: '金币', type: 'number' },
    { key: 'dangerLevel', label: '危险等级', type: 'select', options: [
      { value: '普通', label: '普通' },
      { value: '困难', label: '困难' },
      { value: '危险', label: '危险' },
      { value: '极危险', label: '极危险' },
      { value: '致命', label: '致命' },
    ] },
    { key: 'physicalAttack', label: '物理强度', type: 'number' },
    { key: 'physicalDefense', label: '物理韧性', type: 'number' },
    { key: 'magicAttack', label: '魔法强度', type: 'number' },
    { key: 'magicDefense', label: '魔法韧性', type: 'number' },
    { key: 'critChance', label: '暴击率', type: 'number' },
    { key: 'dodgeChance', label: '闪避率', type: 'number' },
  ],
  bosses: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: 'Boss名称' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'maxHp', label: '最大生命值', type: 'number', required: true, min: 1 },
    { key: 'damage', label: '伤害范围', type: 'json', placeholder: '[5, 15]' },
    { key: 'xp', label: '经验值', type: 'number' },
    { key: 'gold', label: '金币', type: 'number' },
    { key: 'dangerLevel', label: '危险等级', type: 'select', options: [
      { value: '普通', label: '普通' },
      { value: '困难', label: '困难' },
      { value: '危险', label: '危险' },
      { value: '极危险', label: '极危险' },
      { value: '致命', label: '致命' },
    ] },
    { key: 'physicalAttack', label: '物理强度', type: 'number' },
    { key: 'physicalDefense', label: '物理韧性', type: 'number' },
    { key: 'magicAttack', label: '魔法强度', type: 'number' },
    { key: 'magicDefense', label: '魔法韧性', type: 'number' },
    { key: 'critChance', label: '暴击率', type: 'number' },
    { key: 'dodgeChance', label: '闪避率', type: 'number' },
    { key: 'skillPool', label: '技能池', type: 'json', placeholder: '["skill_id_1", "skill_id_2"]' },
    { key: 'aiStrategy', label: 'AI策略', type: 'select', options: [
      { value: 'aggressive', label: '激进 (aggressive)' },
      { value: 'defensive', label: '防御 (defensive)' },
      { value: 'balanced', label: '均衡 (balanced)' },
      { value: 'boss_phase', label: 'Boss阶段 (boss_phase)' },
    ] },
    { key: 'isBoss', label: 'Boss标记', type: 'switch' },
    // P21-019：placeholder 原先提示了 `[{"name","hpThreshold","skills"}]`，而 `BossPhase`
    // 根本没有 `skills` 字段（真实字段是 `mechanics` / `statMultipliers`）——照提示配出的
    // 阶段只剩换 AI，玩家看不到任何阶段机制且校验不报错。样例改为合法结构，
    // 并给 `mechanics[].type` 挂上枚举门禁（白名单与引擎执行器同源，见 BOSS_MECHANIC_TYPES）。
    {
      key: 'phases',
      label: '阶段配置',
      type: 'json',
      placeholder: '[{"name":"狂暴","hpThreshold":0.3,"aiStrategy":"aggressive","mechanics":[{"type":"enrage","intervalTurns":1,"params":{"attackMultiplier":1.5}}],"statMultipliers":{"physicalAttack":1.3,"magicAttack":1.3},"dialogue":["Boss 进入狂暴！"]}]',
      jsonEnums: { 'phases[].mechanics[].type': BOSS_MECHANIC_TYPES },
    },
    // P21-019 同族修正：`BossIntro` 的真实字段是 `effect` / `lines` / `duration`
    { key: 'intro', label: '出场演出', type: 'json', placeholder: '{"effect":"lightning","lines":["Boss出现了！"],"duration":2800}' },
  ],
  quests: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'title', label: '标题', type: 'text', required: true, placeholder: '任务标题' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '任务描述' },
    { key: 'type', label: '类型', type: 'text', placeholder: 'kill/collect/explore' },
    { key: 'objectives', label: '目标', type: 'json', placeholder: '[{"key":"enemy","type":"kill","description":"击杀","target":5}]' },
    { key: 'levelRequirement', label: '等级需求', type: 'number' },
    { key: 'xpReward', label: '经验奖励', type: 'number' },
    { key: 'goldReward', label: '金币奖励', type: 'number' },
    { key: 'boardId', label: '区域ID', type: 'select' },
  ],
  skills: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '技能名称' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '技能描述' },
    { key: 'mpCost', label: '法力消耗', type: 'number' },
    { key: 'type', label: '类型', type: 'select', options: [
      { value: 'physical_damage', label: '物理伤害 (physical_damage)' },
      { value: 'magic_damage', label: '魔法伤害 (magic_damage)' },
      { value: 'health_restore', label: '生命恢复 (health_restore)' },
      { value: 'mana_restore', label: '法力恢复 (mana_restore)' },
      { value: 'buff', label: '增益 (buff)' },
      { value: 'debuff', label: '减益 (debuff)' },
    ] },
    { key: 'effect', label: '效果', type: 'json', placeholder: '{"type":"damage","value":20}' },
    { key: 'unlockLevel', label: '解锁等级', type: 'number' },
    // P15-1031 口径：skills.classRestriction 下游为单值比较（skill/db.ts `=== classId`），
    // 存储为单职业字符串或 null，故用单选（useConfigTableMeta 注入 classOptions 后渲染 select）。
    { key: 'classRestriction', label: '职业限制', type: 'text', placeholder: 'warrior/mage 等，空为无限制' },
    { key: 'cooldown', label: '冷却回合', type: 'number', placeholder: '冷却回合数，0=无冷却' },
    { key: 'targetType', label: '目标类型', type: 'select', options: [
      { value: 'single', label: '单体 (single)' },
      { value: 'all_enemies', label: '全体敌人 (all_enemies)' },
      { value: 'self', label: '自身 (self)' },
      { value: 'ally', label: '友方 (ally)' },
    ] },
    { key: 'usableBy', label: '可用角色', type: 'select', options: [
      { value: 'player', label: '仅玩家 (player)' },
      { value: 'enemy', label: '仅敌人 (enemy)' },
      { value: 'both', label: '玩家和敌人 (both)' },
    ] },
    { key: 'buffs', label: '增益/减益', type: 'json', placeholder: '[{"stat":"str","value":5,"duration":3}]' },
  ],
  locations: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '地点/大陆名称' },
    { key: 'type', label: '类型', type: 'select', options: [
      { value: 'location', label: '地点 (location)' },
      { value: 'continent', label: '大陆 (continent)' },
    ] },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '地点描述' },
    { key: 'continent', label: '所属大陆', type: 'select' },
    { key: 'levelRange', label: '等级范围', type: 'json', placeholder: '[1, 10]' },
    { key: 'color', label: '颜色', type: 'color' },
    { key: 'mapX', label: '地图坐标X', type: 'number' },
    { key: 'mapY', label: '地图坐标Y', type: 'number' },
    { key: 'position', label: '大陆方位', type: 'text', placeholder: 'north/south/east/west' },
    { key: 'enemies', label: '怪物分布', type: 'json', placeholder: '[{"id":"wolf","weight":5}]' },
    { key: 'bosses', label: 'Boss分布', type: 'json', placeholder: '[{"id":"dragon_boss","weight":1}]' },
  ],
  shops: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '商店名称' },
    { key: 'type', label: '类型', type: 'text', placeholder: 'general/potion/equipment 等' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 图标' },
    { key: 'refreshInterval', label: '刷新间隔', type: 'number', placeholder: '刷新间隔（秒）' },
  ],
  // -------- DATA-4 职业扩展系统 --------
  // P18-013：classEquipment 表单字段随该表退出 admin 可编辑列表一并移除
  // （config_class_equipment 无运行时读路径，详见 ./types.ts 说明）
  classPassives: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '被动技能名称' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '被动技能描述' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 或 Iconify 标识' },
    { key: 'classId', label: '职业', type: 'select' },
    { key: 'trigger', label: '触发时机', type: 'text', placeholder: 'on_attack/on_hit/on_crit 等' },
    { key: 'effect', label: '效果配置', type: 'json', placeholder: '{"type":"stat","stat":"str","value":5}' },
  ],
  classTalents: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识，如 warrior_arms' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '天赋树名称，如 武器' },
    { key: 'classId', label: '职业', type: 'select' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'emoji 或 Iconify 标识' },
    { key: 'description', label: '描述', type: 'textarea', placeholder: '天赋树描述' },
    // P19-032：天赋效果是「写错即静默丢弃」的高危 JSON 字段，加取值门禁：
    // - effects[].type 必须落在 TALENT_EFFECT_TYPES（service.ts 的 switch 无匹配分支即丢效果）
    // - effects[].stat：stat_bonus / stat_modifier 用 Stats 键，resource_bonus 用 `xxx_max` 资源上限键
    {
      key: 'talents',
      label: '天赋节点列表',
      type: 'json',
      placeholder: '[{"id":"t1","name":"剑专精","tier":1,"maxRank":5}]',
      jsonEnums: { 'talents[].effects[].type': TALENT_EFFECT_TYPES },
      jsonPatterns: { 'talents[].effects[].stat': '^(str|dex|con|int|wis|cha|[A-Za-z]+_max)$' },
    },
  ],
  setDefinitions: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识，如 warrior_might' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '套装名称' },
    { key: 'category', label: '分类', type: 'select', options: [
      { value: 'weapon_set', label: '武器套 (weapon_set)' },
      { value: 'armor_set', label: '护甲套 (armor_set)' },
      { value: 'mixed_set', label: '混合套 (mixed_set)' },
      { value: 'accessory_set', label: '饰品套 (accessory_set)' },
    ] },
    // P15-1031 口径：setDefinitions.classRestriction 下游为单职业字符串（ItemSet.classRestriction?: string，
    // config 数据均为 'warrior' 等单值），故用单选 select；勿改为 multiselect 否则写回数组破坏下游。
    { key: 'classRestriction', label: '职业限制', type: 'select' },
    { key: 'parts', label: '部件清单', type: 'json', placeholder: '[{"slot":"helm","subtype":"cloth_helm"}]' },
    { key: 'bonusTiers', label: '奖励档位', type: 'json', placeholder: '[{"requiredPieces":2,"bonuses":[...]}]' },
  ],
  // C3：附魔条目（DES-009）。数值全部为待定档参数，后台可直接调，无需改代码。
  enchantDefinitions: [
    { key: 'id', label: 'ID', type: 'text', required: true, placeholder: '唯一标识，如 ench_sharp_1' },
    { key: 'name', label: '名称', type: 'text', required: true, placeholder: '如 锋锐 I' },
    { key: 'icon', label: '图标', type: 'text', placeholder: 'game-icons:xxx' },
    { key: 'description', label: '描述', type: 'textarea' },
    { key: 'credentialItemId', label: '凭据物品ID', type: 'text', required: true, placeholder: '如 enchant_scroll_minor' },
    { key: 'goldCost', label: '金币消耗', type: 'number' },
    { key: 'successRate', label: '成功率(%)', type: 'number' },
    { key: 'minRarity', label: '稀有度门槛', type: 'select', options: [
      { value: 'common', label: '普通 (common)' },
      { value: 'uncommon', label: '优秀 (uncommon)' },
      { value: 'rare', label: '稀有 (rare)' },
      { value: 'epic', label: '史诗 (epic)' },
      { value: 'legendary', label: '传说 (legendary)' },
    ] },
    { key: 'minLevel', label: '等级门槛', type: 'number' },
    { key: 'statBonuses', label: '六维加成', type: 'json', placeholder: '{"str":2}' },
    // 战斗词条只能用引擎已接线的 key，保存前由 validateEnchantDefinition 二次校验
    { key: 'combatModifiers', label: '战斗词条', type: 'json', placeholder: '[{"stat":"crit_chance","value":0.02}]' },
    { key: 'enabled', label: '启用', type: 'switch' },
    { key: 'updatedAt', label: '版本戳', type: 'number' },
  ],
  // C3：分解规则（CR-002）。materials[].value 是材料可实现售价，校验器会对齐实时价格。
  deconstructRules: [
    { key: 'id', label: '稀有度', type: 'select', required: true, options: [
      { value: 'common', label: '普通 (common)' },
      { value: 'uncommon', label: '优秀 (uncommon)' },
      { value: 'rare', label: '稀有 (rare)' },
      { value: 'epic', label: '史诗 (epic)' },
      { value: 'legendary', label: '传说 (legendary)' },
    ] },
    { key: 'returnRatio', label: '返还比例(%)', type: 'number' },
    { key: 'materials', label: '产物映射', type: 'json', placeholder: '[{"itemId":"crystal_shard","value":1}]' },
    { key: 'enabled', label: '启用', type: 'switch' },
  ],
};
