/**
 * @fileoverview 战斗相关配置常量
 * @description 集中管理伤害计算、逃跑判定、Boss 出场等战斗公式中的可调参数。
 *              将原本散落在 pipeline.ts / service.ts / store.ts 中的魔法数字提取至此，
 *              便于统一调整与维护，避免数值散落各处导致口径不一致。
 */

// ==================== 敌人等级缩放参数 ====================

/**
 * 敌人属性等级缩放系数
 *
 * levelScale = 1 + (level - 1) × 该系数。
 * 每级提升该比例的 HP/攻击/防御/经验/金币。
 *
 * B-100 修复：原值 0.1（10%/级）导致高等级 Boss HP 爆表
 * （虚空领主 Lv16: 380×2.5=950 HP，需 70+ 回合击杀）。
 * 降至 6%/级后 Lv16 缩放 1.9×，虚空领主 HP 722，约 15 回合可击杀。
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_LEVEL_SCALE_COEFFICIENT = 0.06;

// ==================== 敌人六维属性推导参数 ====================

// P14-603 修复：generateEnemyStats 中六维属性推导系数从硬编码提取为配置常量，
// 便于统一调整推导口径，避免数值散落在 enemy/service.ts 公式中。

/**
 * 力量（str）推导系数：str = floor(缩放后物理攻击 × 该系数)
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_STAT_STR_COEFFICIENT = 0.8;

/**
 * 敏捷（dex）推导系数：dex = floor(闪避率 × 等级缩放 × 该系数)
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_STAT_DEX_COEFFICIENT = 1.5;

/**
 * 体质（con）推导系数：con = floor(最大生命 × 等级缩放 × 该系数)
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_STAT_CON_COEFFICIENT = 0.3;

/**
 * 智力（int）推导系数：int = floor(缩放后魔法攻击 × 该系数)
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_STAT_INT_COEFFICIENT = 0.8;

/**
 * 智慧（wis）推导系数：wis = floor(缩放后魔法防御 × 该系数)
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_STAT_WIS_COEFFICIENT = 1.2;

/**
 * 魅力（cha）固定值：敌人不使用魅力属性，统一取该固定值
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_STAT_CHA_FIXED = 5;

// ==================== 控制效果参数 ====================

/**
 * 冰冻（freeze）效果的速度修正值
 *
 * freeze 的 getSpeedMod 返回该值，表示冰冻状态下速度大幅降低。
 *
 * P10-038 修复：从 control.ts 硬编码 -10 提取为配置常量。
 *
 * @see src/modules/combat/effects/handlers/control.ts freezeHandler.getSpeedMod
 */
export const FREEZE_SPEED_MOD = -10;

// ==================== 伤害计算参数 ====================

/**
 * 基础伤害系数
 *
 * 基础伤害 = floor(攻击属性 * 该系数) + floor(random * 伤害随机范围)。
 * 表示攻击属性转化为基础伤害的比例（0~1 之间的小数）。
 *
 * @see src/modules/combat/effects/pipeline.ts calcAttackDamage
 */
export const DAMAGE_BASE_COEFFICIENT = 0.4;

/**
 * 伤害随机范围
 *
 * 基础伤害的随机浮动上限（整数，floor 后加到基础伤害上），模拟伤害的轻微随机性。
 *
 * @see src/modules/combat/effects/pipeline.ts calcAttackDamage
 */
export const DAMAGE_RANDOM_RANGE = 10;

/**
 * 物理减伤保底系数
 *
 * 物理减伤量 = max(floor(伤害 × 该系数), physicalDefense)。
 * 防御可全额生效，该系数为最低保底减免比例（0~1 之间的小数）。
 *
 * @see src/modules/combat/effects/pipeline.ts applyDefenseReduction
 */
export const PHYSICAL_DEFENSE_REDUCTION_COEFFICIENT = 0.3;

/**
 * 魔法减伤保底系数
 *
 * 魔法减伤量 = max(floor(伤害 × 该系数), min(magicDefense, floor(伤害 × 上限系数)))。
 * 防御可生效但不超过伤害的 上限系数，该系数为最低保底减免比例（0~1 之间的小数）。
 *
 * @see src/modules/combat/effects/pipeline.ts applyDefenseReduction
 */
export const MAGICAL_DEFENSE_REDUCTION_COEFFICIENT = 0.3;

/**
 * 防御减伤上限比例
 *
 * 防御减伤量最多为伤害的该比例，防止高防御完全压制低伤害攻击。
 * 0.7 表示防御最多减伤 70%，攻击方至少造成 30% 伤害。
 *
 * B-002 修复：原公式 max(floor(dmg×0.3), defense) 在低伤害区间导致减伤=defense
 * （可能远超伤害本身），现限制防御减伤不超过伤害的 70%。
 *
 * @see src/modules/combat/effects/pipeline.ts applyDefenseReduction
 */
export const DEFENSE_REDUCTION_MAX_RATIO = 0.7;

/**
 * 治疗加成换算除数
 *
 * 最终治疗量 = floor(原始治疗 × (1 + healBonus / 该值))。
 * healBonus 为感知/魅力驱动的衍生值，除以该常数转换为百分比增量。
 *
 * @see src/modules/combat/composables/usePlayerSkill.ts 治疗分支
 */
export const HEAL_BONUS_DIVISOR = 100;

// ==================== 暴击参数 ====================

/**
 * 暴击伤害倍率
 *
 * 暴击时最终伤害 = floor(管线最终伤害 × 该倍率)。
 *
 * @see src/modules/combat/composables/helpers/critCalc.ts rollPlayerCrit
 */
export const CRIT_DAMAGE_MULTIPLIER = 1.5;

/**
 * 治疗暴击倍率
 *
 * 治疗暴击时最终治疗量 = floor(基础治疗 × 该倍率)。
 * P4-017 修复：从 CRIT_DAMAGE_MULTIPLIER 独立出来，便于单独调整治疗暴击强度。
 *
 * @see src/modules/combat/composables/usePlayerSkill.ts 治疗分支
 */
export const HEAL_CRIT_MULTIPLIER = 1.5;

/**
 * 灼烧（burn）伤害倍率
 *
 * burn 的每回合 DOT 伤害 = floor(value × 该倍率)，比 poison 更强。
 *
 * P11-006 修复：从 dot.ts 硬编码 1.5 提取为配置常量。
 *
 * @see src/modules/combat/effects/handlers/dot.ts burnHandler.onTick
 */
export const BURN_DAMAGE_MULTIPLIER = 1.5;

/**
 * 防御修正参数
 *
 * P4-014 修复：承伤倍率上限与易伤系数提取为配置常量
 */

/**
 * 承伤倍率上限（defense_down/vulnerable 的 getDefenderDamageMod 结果不超过此值）
 *
 * 防止极端减益叠加导致承伤倍率无限放大。
 *
 * @see src/modules/combat/effects/handlers/defenseMod.ts
 */
export const DAMAGE_TAKEN_MOD_MAX = 3.0;

/**
 * 承伤倍率下限（defense_up 的 getDefenderDamageMod 累乘结果不低于此值）
 *
 * P14-005 修复：多个 defense_up 效果乘法累乘后可趋近 0（5层 v=100 → 0.05^5 ≈ 3e-7），
 * 近乎免疫。设置全局下限防止过度减伤。
 *
 * @see src/modules/combat/effects/handler.ts reduceMultiplier
 */
export const DAMAGE_TAKEN_MOD_MIN = 0.1;

/**
 * 易伤（vulnerable）额外承伤系数
 *
 * vulnerable 的承伤倍率 = 1 + value * 该系数 / 100
 * 该系数 > 1 表示易伤比降防更严重（原硬编码 1.5）。
 *
 * @see src/modules/combat/effects/handlers/defenseMod.ts vulnerableHandler
 */
export const VULNERABLE_DAMAGE_COEFFICIENT = 1.5;

// ==================== 天赋乘区上限（P17-008） ====================

/**
 * 玩家天赋伤害倍率合计上限（全类型池 + 伤害类型分型池）
 *
 * P17-008：天赋伤害倍率为加性叠加且原无上限——单列多个节点（0.08~0.15/级 ×2 级）
 * 可叠出 +67%，跨列构筑近 +100%，伤害乘区膨胀。设置合计上限锚定乘区；
 * 本常量为可调标定旋钮，P17-012 数值重平衡时统一调标。
 *
 * @see src/modules/combat/combatContext.ts talentDamageMultiplier
 */
export const TALENT_DAMAGE_MULTIPLIER_MAX = 0.5;

/**
 * 宠物天赋伤害倍率上限（hunter_beast / warlock_demon 专属分支）
 *
 * P17-008：与玩家侧同口径锚定，防宠物乘区膨胀。
 *
 * @see src/modules/combat/composables/usePetAction.ts
 */
export const TALENT_PET_DAMAGE_MULTIPLIER_MAX = 0.5;

// ==================== AOE 伤害参数 ====================

/**
 * 玩家 AOE 技能每目标伤害占面板伤害的比例
 *
 * AOE 技能对每个目标造成的伤害 = floor(单体伤害 × 该比例)。
 * 小于 1 表示 AOE 每目标伤害低于单体技能，符合"多目标换低单价"的常规设计。
 *
 * P3-147：与敌方 AOE 倍率保持口径一致（玩家 0.8 / 敌方 0.8），避免"敌方 AOE 比普攻还猛"的设计 bug。
 *
 * @see src/modules/combat/composables/usePlayerSkill.ts applySkillDamage
 */
export const PLAYER_AOE_DAMAGE_PENALTY = 0.8;

/**
 * 敌方 AOE 攻击每目标伤害占面板伤害的比例
 *
 * P3-147 修复：原值为 1.3（敌方 AOE 比普攻猛 30%，导致 Boss 一发 AOE 团灭的挫败感）。
 * 现改为 0.8，与玩家 0.8 保持口径一致，避免"敌方 AOE 比普攻还猛"的设计 bug。
 *
 * @see src/modules/combat/composables/useEnemyAction.ts enemyAction
 */
export const ENEMY_AOE_DAMAGE_MULTIPLIER = 0.8;

// ==================== 逃跑判定参数 ====================

/**
 * 逃跑基础成功率
 *
 * 逃跑成功率 = 该基础值 + 敏捷 * 敏捷系数。
 * 表示敏捷为 0 时的初始逃跑成功率（0~1 之间的小数）。
 *
 * @see src/modules/combat/service.ts calculateFleeChance
 */
export const FLEE_BASE_CHANCE = 0.5;

/**
 * 敏捷对逃跑成功率的影响系数
 *
 * 每点敏捷为逃跑成功率增加的数值（0~1 之间的小数，0.01 表示每点敏捷 +1%）。
 *
 * @see src/modules/combat/service.ts calculateFleeChance
 */
export const FLEE_DEX_COEFFICIENT = 0.01;

// ==================== Boss 出场参数 ====================

/**
 * Boss 出场事件触发延迟（毫秒）
 *
 * 战斗开始后，Boss 出场动画/事件在战斗 UI 就绪后的延迟触发时间。
 * 设置延迟是为了避免与战斗开始事件的 UI 渲染冲突。
 *
 * 注意：startCombat 中设置该定时器后，会在 endCombat 中 clearTimeout，
 * 以防止战斗在延迟期间结束仍触发 Boss 出场事件（CODE-62 修复）。
 *
 * @see src/modules/combat/store.ts startCombat / endCombat
 */
export const BOSS_INTRO_DELAY = 300;

// ==================== AI 策略参数 ====================

/**
 * 玩家残血阈值（低于此值敌人会优先攻击终结，0~1 之间的小数）
 *
 * P11-007 修复：从 strategies.ts 模块级常量提取为配置常量。
 *
 * @see src/modules/combat/ai/strategies.ts
 */
export const PLAYER_LOW_HP_THRESHOLD = 0.25;

/**
 * 激进型策略使用技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts AggressiveStrategy
 */
export const AGGRESSIVE_SKILL_CHANCE = 0.5;

/**
 * 防御型策略 HP 低于该阈值时优先生命恢复（0~1 之间的小数）
 *
 * @see src/modules/combat/ai/strategies.ts DefensiveStrategy
 */
export const DEFENSIVE_HEAL_HP_THRESHOLD = 0.4;

/**
 * 防御型策略使用技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts DefensiveStrategy
 */
export const DEFENSIVE_SKILL_CHANCE = 0.2;

/**
 * 均衡型策略 HP 低于该阈值时考虑生命恢复（0~1 之间的小数）
 *
 * @see src/modules/combat/ai/strategies.ts BalancedStrategy
 */
export const BALANCED_HEAL_HP_THRESHOLD = 0.5;

/**
 * 均衡型策略生命恢复触发概率
 *
 * @see src/modules/combat/ai/strategies.ts BalancedStrategy
 */
export const BALANCED_HEAL_CHANCE = 0.6;

/**
 * 均衡型策略使用技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts BalancedStrategy
 */
export const BALANCED_SKILL_CHANCE = 0.3;

/**
 * Boss 狂暴阶段 HP 阈值（低于此值必定使用技能）
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_ENRAGE_HP_THRESHOLD = 0.2;

/**
 * Boss 半血阶段 HP 阈值（低于此值进入半血激进模式）
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_HALF_HP_THRESHOLD = 0.5;

/**
 * Boss 半血阶段生命恢复概率
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_HALF_HEAL_CHANCE = 0.2;

/**
 * Boss 半血阶段使用技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_HALF_SKILL_CHANCE = 0.6;

/**
 * Boss 正常血量阶段使用技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_NORMAL_SKILL_CHANCE = 0.3;

// ==================== P3-162 新增 AI 参数 ====================

/**
 * 激进型策略使用 buff 技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts AggressiveStrategy
 */
export const AGGRESSIVE_BUFF_CHANCE = 0.10;

/**
 * 防御型策略使用 buff 技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts DefensiveStrategy
 */
export const DEFENSIVE_BUFF_CHANCE = 0.25;

/**
 * 防御型策略进入防御姿态的 HP 阈值（高于此值时考虑防御）
 *
 * @see src/modules/combat/ai/strategies.ts DefensiveStrategy
 */
export const DEFENSIVE_DEFEND_HP_THRESHOLD = 0.60;

/**
 * 防御型策略高血量时防御概率
 *
 * @see src/modules/combat/ai/strategies.ts DefensiveStrategy
 */
export const DEFENSIVE_DEFEND_CHANCE = 0.20;

/**
 * 防御型策略中血量时防御概率
 *
 * @see src/modules/combat/ai/strategies.ts DefensiveStrategy
 */
export const DEFENSIVE_DEFEND_CHANCE_LOW_HP = 0.25;

/**
 * 均衡型策略使用 buff 技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts BalancedStrategy
 */
export const BALANCED_BUFF_CHANCE = 0.15;

/**
 * 均衡型策略防御概率
 *
 * @see src/modules/combat/ai/strategies.ts BalancedStrategy
 */
export const BALANCED_DEFEND_CHANCE = 0.10;

/**
 * Boss 正常阶段使用 buff 技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_BUFF_CHANCE = 0.15;

/**
 * Boss 半血阶段使用 buff 技能的概率
 *
 * @see src/modules/combat/ai/strategies.ts BossPhaseStrategy
 */
export const BOSS_HALF_BUFF_CHANCE = 0.20;

/**
 * 防御姿态提供的防御加成
 *
 * @see src/modules/combat/composables/useEnemyAction.ts defend case
 */
export const DEFEND_DEFENSE_BONUS = 10;

/**
 * 防御姿态持续回合数
 *
 * @see src/modules/combat/composables/useEnemyAction.ts defend case
 */
export const DEFEND_DURATION_TURNS = 2;

/**
 * 站位规则：后排受物理伤害衰减百分比（P17-022）
 *
 * 3×2 前后排网格此前仅 UI 消费（布阵纯展示）。站位规则：
 * 后排目标在前排仍有存活敌人时，受到的物理伤害按本值衰减
 * （前排阻挡）；魔法伤害可越过前排不受影响，前排目标亦不受影响。
 *
 * @see src/modules/combat/service.ts computePositionDamageMultiplier
 */
export const BACK_ROW_DAMAGE_REDUCTION_PERCENT = 20;

// ==================== Boss 机制参数 ====================

/**
 * Boss 反击伤害倍率（相对于玩家造成的伤害）
 *
 * @see src/modules/combat/composables/useBossMechanics.ts applyBossCounterMechanics
 */
export const BOSS_COUNTER_DAMAGE_RATIO = 0.5;

/**
 * Boss 复活时恢复的生命值比例
 *
 * @see src/modules/combat/composables/useBossMechanics.ts checkBossRevive
 */
export const BOSS_REVIVE_HP_RATIO = 0.5;

/**
 * Boss 效果缩放步进系数（按等级线性增长）
 *
 * 效果值 = floor(baseValue × (1 + (level-1) × 该系数))
 *
 * @see src/modules/combat/composables/useBossMechanics.ts scaleBossEffectValue
 */
export const BOSS_EFFECT_SCALE_STEP = 0.08;

/**
 * Boss 蓄力攻击伤害倍率（charge_attack 机制）
 *
 * 蓄力标记置位后，Boss 下一次攻击按此倍率放大原始伤害。
 *
 * @see src/modules/combat/composables/useEnemyAction.ts enemyAction 蓄力分支
 */
export const BOSS_CHARGE_ATTACK_MULTIPLIER = 2.0;

/**
 * Boss 精英召唤物属性倍率（summon_elite 机制）
 *
 * 精英小怪创建后按此倍率放大 maxHp / hp / damage。
 *
 * @see src/modules/combat/composables/useBossMechanics.ts applyMechanicEffect summon_elite 分支
 */
export const BOSS_ELITE_STAT_MULTIPLIER = 1.5;

/**
 * Boss 分裂体生命比例（split 机制）
 *
 * 分裂出的复制体 maxHp = floor(Boss maxHp × 该比例)。
 *
 * @see src/modules/combat/composables/useBossMechanics.ts applyMechanicEffect split 分支
 */
export const BOSS_SPLIT_HP_RATIO = 0.3;

/**
 * Boss 场地危险基础伤害（arena_hazard 机制）
 *
 * 实际伤害经 scaleBossEffectValue 按 Boss 等级缩放。
 *
 * @see src/modules/combat/composables/useBossMechanics.ts applyMechanicEffect arena_hazard 分支
 */
export const BOSS_ARENA_HAZARD_BASE_DAMAGE = 8;

/**
 * Boss 偷取增益可窃取的效果类型（steal_buff 机制）
 *
 * 仅窃取玩家持有的正面增益，按此列表顺序优先级查找。
 *
 * @see src/modules/combat/composables/useBossMechanics.ts applyMechanicEffect steal_buff 分支
 */
export const BOSS_STEALABLE_BUFF_TYPES = [
  'attack_up', 'defense_up', 'shield', 'regen', 'speed_up',
] as const;

// ==================== 被动技能参数 ====================

/**
 * 低血量被动触发阈值（生命百分比低于此值时触发 on_low_hp 被动）
 *
 * P9-070 修复：从 usePassiveSkills.checkLowHpPassives 硬编码 0.3 提取为配置常量。
 *
 * @see src/modules/combat/composables/usePassiveSkills.ts checkLowHpPassives
 */
export const LOW_HP_PASSIVE_THRESHOLD = 0.3;

// ==================== 敌人治疗参数 ====================

/**
 * 敌人治疗技能恢复量占最大生命值的比例
 *
 * P9-088 修复：敌人 useSkill 治疗量原基于物理攻击力，改为基于最大生命值比例，
 * 使治疗量与敌人生命池匹配，避免低攻击力敌人治疗效果微乎其微。
 *
 * @see src/modules/enemy/store.ts useSkill 治疗分支
 */
export const ENEMY_HEAL_HP_RATIO = 0.15;

// ==================== 先攻排序参数 ====================

/**
 * 先攻排序中敌人速度缺失时的默认值
 *
 * P7-007 修复：统一玩家与敌人的默认速度基准，避免不一致。
 *
 * @see src/modules/combat/composables/useInitiative.ts buildInitiativeOrder
 */
export const INITIATIVE_DEFAULT_SPEED = 5;

// ==================== 控制台命令参数 ====================

/**
 * kill 命令造成的伤害值
 *
 * 控制台 kill 命令对当前敌人造成的伤害量，设置为足够大的值以确保一击必杀。
 *
 * P8-301 修复：从 combat.ts 硬编码 99999 提取为配置常量。
 *
 * @see src/modules/console/commands/combat.ts kill 命令
 */
export const CONSOLE_KILL_DAMAGE = 99999;

// ==================== P10-008 新增动画/数值参数 ====================

/**
 * 宠物致命撕咬伤害倍率
 *
 * 狩猎指令/召唤宠物联动时，宠物撕咬伤害基数 = floor(pet.damage × 该比值)。
 *
 * @see src/modules/combat/composables/usePlayerSkill.ts 狩猎指令宠物联动
 */
export const PET_CHOMP_RATIO = 1.5;

/**
 * 敌人攻击宠物的基础概率（P0-3）
 *
 * 无嘲讽时敌人以此概率转火宠物；带嘲讽（taunt）效果时强制攻击宠物。
 */
export const ENEMY_ATTACK_PET_CHANCE = 0.3;

/**
 * 战斗胜利后弹窗自动关闭延迟（秒）
 *
 * 战斗结果为 victory 时延迟该秒数后自动关闭结果弹窗。
 *
 * @see src/modules/combat/composables/useCombatAutoClose.ts scheduleAutoClose
 */
export const AUTO_CLOSE_VICTORY_SEC = 3;

/**
 * 战斗失败/逃跑后弹窗自动关闭延迟（秒）
 *
 * 战斗结果为 defeat/fled 时延迟该秒数后自动关闭结果弹窗。
 *
 * @see src/modules/combat/composables/useCombatAutoClose.ts scheduleAutoClose
 */
export const AUTO_CLOSE_DEFEAT_SEC = 2;

/**
 * Boss 出场演出最短基础时长（毫秒）
 *
 * 演出时长 = max(data.duration, 该值 + 台词数 × 每行时长)，保证有多行台词时演出完整播放。
 *
 * @see src/modules/combat/composables/useBossIntroOverlay.ts onBossIntro
 */
export const BOSS_INTRO_BASE_MS = 1000;

/**
 * Boss 出场演出每行台词额外时长（毫秒）
 *
 * 每行台词在最短时长基础上追加的播放时间。
 *
 * @see src/modules/combat/composables/useBossIntroOverlay.ts onBossIntro
 */
export const BOSS_INTRO_PER_LINE_MS = 900;

/**
 * Boss 出场演出结束后淡出缓冲时长（毫秒）
 *
 * 自动关闭定时器在演出实际时长基础上追加该缓冲，为淡出动画留出时间。
 *
 * @see src/modules/combat/composables/useBossIntroOverlay.ts onBossIntro
 */
export const BOSS_INTRO_FADE_BUFFER_MS = 300;
