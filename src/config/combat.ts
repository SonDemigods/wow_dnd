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

/**
 * Boss 面板锚定修正的下限（N13）
 *
 * 散布 Boss 的模板面板是"一份面板挂多个等级档"，运行时等级取区域 `levelRange[0]`。
 * 仅靠 `ENEMY_LEVEL_SCALE_COEFFICIENT`（6%/级）成长时，低等级档的 Boss 相对玩家
 * 强度过高（Lv1 幼龙要 22 回合），高等级档又过扁（Lv14~17 只需 6~7 回合）。
 *
 * 修正口径（与普通怪同源，不新增第二条成长曲线）：
 *   levelScale(L) = 1 + (L - 1) × ENEMY_LEVEL_SCALE_COEFFICIENT
 *   k(L) = clamp(levelScale(L) / levelScale(baseLevel), 下限, 上限)
 *   HP / 攻防 / 六维 = 模板值 × levelScale(L) × k
 *   普攻区间 damage  = 模板值 × (1 + (L-1) × ENEMY_DAMAGE_RANGE_SCALE_COEFFICIENT) × k
 *                      （0.03/级 的降权曲线，与普通怪同一条，不随本修正改成 0.06）
 * 其中 baseLevel 是 Boss 面板的标定等级（`BossTemplate.baseLevel`，取该 Boss
 * 出现等级档区间的中点）。k 只表达"这次遭遇比设计等级高/低多少"，成长斜率仍是
 * 普通怪那一条，故低等级不会被削成杂兵、高等级也不会被抬成必败。
 *
 * 下限 0.5：出现在远低于标定等级的区域时，面板不得低于其标定值的一半——
 * 再低会让 Boss 的阶段机制（转阶段 + 机制节奏）失去意义，等同普通怪。
 *
 * @see BOSS_PANEL_SCALE_MAX
 * @see src/modules/boss/service.ts resolveBossPanelScale
 */
export const BOSS_PANEL_SCALE_MIN = 0.5;

/**
 * Boss 面板锚定修正的上限（N13）
 *
 * 出现在高于标定等级的区域时最多放大到标定面板的 1.5 倍。
 * 现网最高值为幼龙 Lv17（k≈1.32）、亡灵骑士 Lv17（k≈1.23），远未触顶；
 * 上限的作用是拦住"后续把 Boss 散布到远超标定等级的区域"这类配置漂移——
 * 超过 1.5 倍时单发技能与普攻会突破 `ENEMY_TTK_MAX_TURNS` / 生存下限周边带。
 *
 * @see BOSS_PANEL_SCALE_MIN
 */
export const BOSS_PANEL_SCALE_MAX = 1.5;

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
 * 玩家伤害随机项的攻击力派生系数（P20-003 修复①）
 *
 * 缺陷：`calcAttackDamage` 为敌我共用，随机项恒为 `rng.int(0, DAMAGE_RANDOM_RANGE-1)`（0~9）。
 * 敌人侧的 `damage` 区间按等级缩放后随等级增长（Lv17 Boss 区间宽 35），而玩家随机项
 * 恒为 9，导致「等级越高，敌人的伤害期望与方差优势单调放大」的单边倾斜。
 *
 * 修正口径：玩家随机范围 = DAMAGE_RANDOM_RANGE + floor(攻击力 × 本系数)，
 * 敌人侧不使用本常量（敌方随机性由其 `damage` 区间承载，见 ENEMY_DAMAGE_RANGE_SCALE_*）。
 *
 * 数值推导（攻击力取"同档装备面板"，见 test/data/balance-invariants.test.ts 的玩家模型）：
 *   玩家单发期望 = floor(attack×0.4) + (随机范围-1)/2
 *   Lv5  pAtk=79  → 基础项 floor(31.6)=31；旧随机均值 +4.5（占 14%）
 *                 → 新范围 10+floor(7.9)=17 → 均值 +8（占 26%）
 *   Lv17 pAtk=212 → 基础项 floor(84.8)=84；旧随机均值 +4.5（占 5%）
 *                 → 新范围 10+floor(21.2)=31 → 均值 +15（占 18%）
 *   敌人侧同区间（Lv17 Boss damage[22,40] 降权后 [32,59]）随机带宽 27，
 *   玩家 Lv17 带宽 30 —— 修复前玩家带宽 9、敌人 35，带宽比从 0.26 拉升到 1.11，
 *   不再随等级单调向敌人倾斜。取 0.1 是"带宽占比不失控"的上界：
 *   Lv20 pAtk=319 → 范围 41（基础项 127 的 32%），再高会让伤害波动盖过面板差异，
 *   把"可预测的策略战斗"变成"掷骰子"，故取 0.1 而非档案示例的 `10 + 等级×2`
 *   （后者 Lv20 恒定给 50 带宽，与面板无关，低装备/高装备玩家收益失衡）。
 *
 * @see src/modules/combat/effects/pipeline.ts playerDamageRandomRange
 */
export const PLAYER_RANDOM_RANGE_ATTACK_COEFFICIENT = 0.1;

/**
 * 敌人伤害区间专用的等级缩放系数（P20-003 修复②）
 *
 * 缺陷：`generateEnemyStats` 用同一个 `levelScale`（系数 0.06）**全额**缩放
 * `physicalAttack`/`magicAttack` 与 `damage[0..1]`，而敌人普攻公式为
 * `floor(attack×0.4) + random(damage[0..1])` —— 伤害区间与攻击力是**相加**关系，
 * 双份全额缩放等于把普攻伤害按 1.9² 级别放大（Lv17 区间 [22,40] → [43,78]）。
 *
 * 修正口径：`damage` 区间改走本系数（等效 `1 + (level-1) × 0.03`），
 * HP / 防御 / 攻击力仍走 `ENEMY_LEVEL_SCALE_COEFFICIENT`，两者**故意不同权**：
 * - 攻击力是"成长主线"，全额缩放表达等级压制；
 * - 伤害区间只是攻击力之上的浮动项，全额缩放等于重复计费同一份等级收益。
 *
 * 数值对照（`boss_void_lord` Lv17，damage[22,40]）：
 *   旧：levelScale=1.96 → [43,78]，区间中值 60.5，普攻 raw≈39+60.5=99.5
 *   新：scale=1.48 → [32,59]，区间中值 45.5，普攻 raw≈39+45.5=84.5（-15%）
 * `boss_frost_giant` Lv5，damage[20,38]：旧 [24,47]（中值 35.5）→ 新 [22,42]（中值 32）。
 * 对玩家的实测影响（同档装备玩家，回合数取期望伤害后的向上取整，
 * 口径与 `test/data/balance-invariants.test.ts` 的玩家模型完全一致）：
 *   （下表只取本常量单独生效的影响——玩家侧击杀回合的变化来自修复①的随机项派生）
 *   圣山之巅 Lv17 vs 虚空领主：玩家可承受回合 11 → 14
 *   镜湖谷 Lv5 vs 冰霜巨人（修复④前该 Boss 挂在此 Lv5 区域）：玩家可承受回合 21 → 23
 *
 * @see src/modules/enemy/service.ts generateEnemyStats
 */
export const ENEMY_DAMAGE_RANGE_SCALE_COEFFICIENT = 0.03;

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

/**
 * 零冷却生命恢复技能的内置冷却回合数（P20-035②）
 *
 * 缺陷：`cooldown: 0` 的治疗技能（如 `paladin_holy_light`）可以每个自身回合连续施放，
 * 而 `cha` 同时抬高治疗量与 `maxMana`（`MP_CHA_COEFFICIENT` 每点 +2），使法力池不是约束。
 * Lv16 圣骑士 `cha≈55` 时治疗吞吐持续高于同区敌人减伤后的普攻（11~16/回合），
 * 结果是「玩家永不濒死、又打不死 Boss」的空转局。
 *
 * 口径：本值是**下限**而非替换——配置 `cooldown > 0` 的治疗技能仍按配置走；
 * 天赋冷却缩减按 `Math.max(1, ...)` 折减，故无法把内置冷却折到 0（治疗必须让出输出回合）。
 * 语义与 P15-400 一致：`N` 表示施法后完整封锁 `N` 个自身回合，即最快每 `N+1` 回合奶一次。
 *
 * @see src/modules/skill/service.ts getSkillCooldown
 */
export const HEAL_RESTORE_MIN_COOLDOWN = 1;

// ==================== 暴击参数 ====================

/**
 * 暴击伤害倍率
 *
 * 暴击时最终伤害 = floor(管线最终伤害 × 该倍率)。
 *
 * P18-024：治疗暴击与伤害暴击共用本倍率（见 critCalc.rollPlayerCrit 的 multiplier），
 * 原 P4-017 引入的 `HEAL_CRIT_MULTIPLIER` 从未被任何读路径消费，已删除。治疗侧要单独
 * 调强度请改走 healing_multiplier 专乘区，不要再增设独立治疗暴击常量。
 *
 * @see src/modules/combat/composables/helpers/critCalc.ts rollPlayerCrit
 */
export const CRIT_DAMAGE_MULTIPLIER = 1.5;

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
 * P19-026：低于该阈值时**必定**治疗，不存在治疗触发概率常量（原
 * `BALANCED_HEAL_CHANCE`=0.6 自 P14-018 起零读路径，已删除）。
 *
 * @see src/modules/combat/ai/strategies.ts BalancedStrategy
 */
export const BALANCED_HEAL_HP_THRESHOLD = 0.5;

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

/**
 * 敌人站位网格每排的格数（P20-013）
 *
 * UI 布阵为「前排 3 格 + 后排 3 格」共 6 格，站位分配器与 UI 必须共用该常量，
 * 否则任一侧改动格子数都会让另一侧出现「分配得到但渲染不出」的单位。
 *
 * @see src/modules/combat/service.ts pickEnemySlot
 * @see src/components/popup/CombatPopup.vue 敌人网格
 */
export const ENEMY_GRID_COLS = 3;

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

/**
 * Boss 护盾累计上限占本体最大生命的比例（P20-003 修复③）
 *
 * 缺陷：`damage_shield` 执行器为 `runtime.shield = max(0, shield + shieldAmount)`
 * —— 无上限、不衰减。只要阶段常驻就每 `intervalTurns` 稳定回盾，玩家 DPS 低于回盾速率
 * 时战斗永不收敛（`boss_rock_lord` 山崩阶段 shieldAmount 80 / intervalTurns 2 为典型案例）。
 *
 * 修正口径：累加后的护盾值钳制到 `floor(本体当前等级 maxHp × 本比例)`。
 * 取档案建议区间（20%~30%）的下沿 0.2，判据是"稳态回盾速率必须低于玩家 DPS"：
 *   稳态回盾速率 = min(等级缩放后下发量, cap) ÷ intervalTurns，玩家 DPS 取同档装备口径
 *   （两者均由 `test/data/balance-invariants.test.ts` 不变量 C 全量复算并锁死为 < 1）。
 *   取 0.2 时的实测：`boss_rock_lord` Lv12 cap=66、回盾 18.7 对玩家 DPS 33 = 0.57；
 *   `boss_void_lord` Lv17 cap=121、回盾 40.3 对玩家 DPS 56 = 0.72；
 *   全量 31 处「区域 × 护盾阶段」最高 0.80（`boss_shadow_assassin` Lv7），无一 ≥ 1。
 *   上限取 0.3 时同一阶段可多吸收 50% 本体血量，仍落在"偏难→无解"灰区，故取 0.2。
 *
 * 仅设上限不足以收敛，故同批下调数据：`boss_rock_lord` 山崩阶段若保留 80 盾 / 2 回合，
 * Lv12 下发量 floor(80×1.88)=150 会被 cap 截为 66 → 每 2 回合回盾 33 == 玩家 DPS 33
 * → 血量永不下降；而不设上限的旧实现每 2 回合回盾 80（40/回合）为 DPS 的 1.21 倍，
 * 同样永不收敛。因此 shieldAmount 80→30 / intervalTurns 2→3（推导见 config_bosses.ts
 * 该阶段注释），并由 DEV 校验器对同阶段 `stun_player + damage_shield` 组合告警。
 *
 * @see src/modules/boss/engine.ts damage_shield 执行器
 */
export const BOSS_SHIELD_MAX_HP_RATIO = 0.2;

/**
 * Boss 机制召唤物同时存活上限（P20-013）
 *
 * 缺陷：`summon_minions` 只校验 `count > 0`，既无存活计数也无上限，按 `intervalTurns`
 * 无限重复（`boss_undead_knight` 每 3 回合 +2、`boss_death_lord` 每 3 回合 +3），拖延战术下
 * 敌方单位数无界增长，先攻序被无限稀释、玩家回合占比骤降。
 *
 * 取值口径：站位网格共 `ENEMY_GRID_COLS × 2 = 6` 格，Boss 本体固定占 1 格，
 * 再为遭遇原生小怪留 1 格余量 → 机制召唤物同时存活上限取 4。
 * 满位时后续召唤直接放弃并写战斗日志（见 useBossMechanics.spawnMinions），
 * 计数在召唤物死亡后自动回退，故玩家清场即可让 Boss 重新召唤。
 *
 * @see src/modules/combat/composables/useBossMechanics.ts spawnMinions
 */
export const MAX_ALIVE_BOSS_SUMMONS = 4;

/**
 * 机制召唤物的奖励折算比例（P20-014）
 *
 * 缺陷：`summon_minions` / `summon_elite` / `split` 产出的敌人 `dataId` 与区域野怪模板
 * **同 id**（`boss_undead_knight` 召的正是 `mob_skeleton`），胜利结算按 `state.enemies`
 * 全量发放 exp/gold 并逐个上报击杀任务进度，于是"拖延打召唤物"收益高于推进战斗：
 * 亡者领主拖 15 回合即多约 15 只骷髅，等于把一场 Boss 战变成一轮区域刷取。
 *
 * 取值口径：召唤物是 Boss 战的**额外难度**而非**额外内容**，奖励只需补偿玩家为清场
 * 多花的回合。以 Lv15 的 `mob_skeleton`（模板 xp 20 / gold 8，等级缩放后约 36 / 14）为例，
 * 折算后约 9 经验 / 3 金币，约为同区域原生怪的 1/4，低于"推进战斗拿 Boss 全额奖励"；
 * 同时机制召唤物不掉区域掉落（见 useLootHandler.handleLoot）、不计击杀类任务进度
 * （见 combat/store.ts 胜利分支），三条一起构成"召唤物不是刷取对象"的口径。
 *
 * @see src/modules/enemy/service.ts calculateVictoryRewards
 */
export const BOSS_SUMMON_REWARD_RATIO = 0.25;

// ==================== 数值不变量标定 ====================

/**
 * 玩家击杀单个敌人的回合数上限（P20-003 标定旋钮，仅供 DEV 数值回归测试使用）
 *
 * 判据来源：P20-003 的结论是「高等级区数学上不可获胜」——修复目标不是"变简单"，
 * 而是让双方 TTK 落在同一量级。30 回合 = 一场 Boss 战约 3~5 分钟的可接受上限，
 * 超过它即认为存在"玩家没有任何策略可弥补 DPS 缺口"的不可胜遭遇。
 *
 * @see test/data/balance-invariants.test.ts
 */
export const ENEMY_TTK_MAX_TURNS = 30;

/**
 * 玩家承受敌方普攻的最少回合数下限（P20-003 标定旋钮，仅供 DEV 数值回归测试使用）
 *
 * 与 `ENEMY_TTK_MAX_TURNS` 配成"同量级"判据：玩家能在 30 回合内击杀敌人，
 * 则自身至少要能吃下敌方 3 个回合的普攻（低于 3 回合等于"未见操作即暴毙"，
 * 与"不可胜"是同一缺陷的镜像）。
 *
 * @see test/data/balance-invariants.test.ts
 */
export const PLAYER_SURVIVAL_MIN_TURNS = 3;

/**
 * Boss 遭遇的玩家击杀回合数下限（P21-057 标定旋钮，仅供 DEV 数值回归测试使用）
 *
 * `ENEMY_TTK_MAX_TURNS` 只挡"打不死"，不挡"一回合秒"。两者必须成对：
 * Boss 的价值在于阶段机制（`hpThreshold` 转阶段 + `intervalTurns` 机制节奏），
 * 一场 2~3 回合结束的战斗根本来不及经历任何一次转阶段与机制触发，等于把 Boss
 * 降级成血厚的普通怪。现网 Boss 遭遇的最扁记录是 4 回合（亡灵骑士 @ Lv17 寒冰荒原，
 * 含技能交替口径），故下限取 3——低于 3 即说明面板被削到阶段机制失效的量级。
 *
 * 与 P21-056 / N13 的关系：幼龙面板由 22 个区域共用，N13 之前 Lv1 区是它的最差档
 * （普攻 22 回合），而 Lv10~Lv17 的 8 档只有 6~7 回合。为让 Lv1 区"更轻松"而下调面板，
 * 会把这些高档继续推向本下限之下——本常量就是那条反向约束的载体。N13（2026-12-24）
 * 已改为按 `baseLevel` 锚定修正面板（见 BOSS_PANEL_SCALE_MIN），全域极差收窄后本常量
 * 仍是"任何散布/改锚都不得把 Boss 压成 3 回合内速杀"的闸门。
 *
 * @see test/data/balance-invariants.test.ts 不变量 D
 */
export const BOSS_TTK_MIN_TURNS = 3;

/**
 * 「阶段属性倍率 × 敌方技能 coefficient」的总倍率上限（P20-034）
 *
 * 缺陷：敌方技能伤害 = `round(攻击属性 × coefficient + value)`（`src/modules/enemy/store.ts`），
 * 而 Boss 阶段 `statMultipliers` 在 `applyPhaseStats` 里把 `magicAttack` /
 * `physicalAttack` 整体放大后再喂给同一条公式 —— 两者**叠乘且无上限**。
 * 玩家同档技能只吃 0.50~0.98 的 tier 系数，于是首领单发技能达到其普攻的 6 倍量级
 * （`boss_lich` / `boss_void_lord` 的 `shadow_bolt`：coefficient 1.3 + 阶段 magicAttack×1.4
 * → Lv17 单发减伤后约 147 = 玩家 HP 的 73%），阶段切换后没有反制窗口。
 *
 * 取值口径 2.0：
 * - 下界不能低于 1.0，否则阶段倍率本身就被削平，`statMultipliers` 失去表达「阶段变强」的能力；
 * - 上界取 2.0 是把「阶段增益」与「技能倍率」两段收益之和限制在"一次技能不超过普攻 2 倍"，
 *   与 `BOSS_CHARGE_ATTACK_MULTIPLIER`=2.0（蓄力机制）同一量级，保持"最重的一击"彼此可比；
 * - 调平后的数据（coefficient 收口到 0.35~0.55、阶段倍率实测最高 1.5）总倍率最高约 0.83，
 *   远低于上限 —— 本常量是**防止后续调参回潮的闸门**，不是当前数值的实际约束。
 *
 * 实现形态是**纯配置校验闸**（`validateNumericBands` 判据④），刻意**不在运行时钳制**：
 * 钳制点在 `enemy/store.ts` 的技能伤害处，而那里只能看到"已经被阶段倍率放大过的攻击属性"
 * —— 阶段倍率本身写在 `BossInstance.base` 上，而 `enemy/store.ts` 的 `createEnemy` 用
 * `{ ...boss }` 缓存副本（P9-035），把倍率透传过去要么改缓存语义、要么新增跨 Store 字段，
 * 两条路都为"当前数据根本触发不了的场景"服务。配置层拦住的代价远低于运行时改链路的代价。
 *
 * @see src/data/validate.ts validateNumericBands 判据④
 * @see src/modules/boss/engine.ts applyPhaseStats
 * @see src/modules/enemy/store.ts useSkill 技能伤害分支
 */
export const ENEMY_SKILL_PHASE_MULTIPLIER_MAX = 2.0;

/**
 * 敌方伤害技能未声明 `effect.coefficient` 时的缺省系数（P21-016）
 *
 * 原缺省是 **1.0**（`enemy/store.ts` 的 `skill.effect.coefficient ?? 1`），而 P20-034 已把
 * 全部敌方伤害技能的 coefficient 标定到 0.35~0.55 —— 于是「忘配 coefficient」不是回到中性，
 * 而是悄悄拿到标定上限 1.8 倍的伤害。`death_grip`（死亡之握）正是这条漏网的：三只亡灵系
 * 敌人（亡灵骑士 / 亡者领主 / 死亡骑士）整场可用，实伤 = 魔攻 × **1.0** + 22。
 *
 * 缺省取 0.5 而不是 0：
 * - 0 会把漏配变成"只打固定值"，同样是配错却静默改变玩法，且 `value: 22` 读起来完全不像
 *   一个纯固定伤害技能；
 * - 0.5 落在标定带中位，与同带内所有 `value` 20~25 的技能同量级，漏配的伤害等于标定值；
 * - 真正的防线是 DEV 配置闸 `validateEnemyDamageCoefficients`（漏配即报错），
 *   本常量只兜住**已经带着漏配落进 IndexedDB 的旧存档**——技能表整行 seed、补种跳过已存在行，
 *   只改配置表触不到老档（P21-005 别名同源的理由）。
 *
 * 本常量同时被校验器判据④引用，保证「校验用的系数」与「运行时用的系数」是同一个值。
 *
 * @see src/data/validate.ts validateEnemyDamageCoefficients
 * @see src/modules/enemy/store.ts useSkill 技能伤害分支
 */
export const ENEMY_SKILL_COEFFICIENT_DEFAULT = 0.5;

/**
 * 敌方伤害技能 `effect.coefficient` 的标定带上限（P21-016 校验闸用）
 *
 * P20-034 把全部敌方伤害技能的 coefficient 标定到 0.35~0.55，但这一契约此前**没有任何闸**：
 * 判据④只覆盖 Boss 战（阶段倍率 × coefficient），小怪在普通遭遇里配 1.3 也不会报错。
 * 本常量把带上限固定下来，与缺省值一样单源在配置层，供 `validateEnemyDamageCoefficients` 判定。
 */
export const ENEMY_SKILL_COEFFICIENT_MAX = 0.55;

/**
 * `enrage`（狂暴）机制未配置 `params.attackMultiplier` 时的缺省倍率（P21-017）
 *
 * 狂暴把 Boss 的基础两攻整体再乘一次（`boss/engine.ts` 的 enrage 执行器），
 * 且 P12-008 后每次 `applyPhaseStats` 都会用 `runtime.enraged` 把这个倍率补回来
 * —— 它是叠在「阶段属性倍率」之上的**第三段乘区**。此前 1.5 这个值在引擎里
 * 硬编码了两处、校验器完全看不见，导致 P20-034 的总倍率闸可以被打穿：
 * 亡者领主「死亡挣扎」阶段魔攻 ×1.5 × 狂暴 1.5 × 技能系数 = 2.25 倍，
 * 而校验器只按 ×1.5 算得 1.5 ≤ 2.0 放行。
 *
 * 本常量三处共用（enrage 执行器、applyPhaseStats 补回、判据④），单一来源。
 *
 * @see src/modules/boss/engine.ts enrage 执行器 / applyPhaseStats
 * @see src/data/validate.ts validateNumericBands 判据④
 */
export const BOSS_ENRAGE_ATTACK_MULTIPLIER_DEFAULT = 1.5;

/**
 * 仅靠 Boss 掉落获取的收集任务目标物，凑满目标量所需的最大 Boss 场次数（P20-036 判据③）
 *
 * 判据来源：collect 任务的 `target` 与目标物的可获取速率是**两个互不引用的配置列**
 * （`config_quests.ts` 只写数量，`config_bosses.ts` 只写 `dropRate`/`minAmount`/`maxAmount`），
 * 配错任一列都不会报错，只会让玩家"永远交不齐"。区域掉落池的速率是运行时按稀有度权重
 * 随机决定的，配置层无法静态量化，故本判据只覆盖**唯一来源是 Boss 掉落**的情形 ——
 * 那一列的期望是可直接算的：`每场期望 = avg(minAmount, maxAmount) × dropRate`。
 *
 * 取 8 场：一场 Boss 战约 1~3 分钟，8 场已是"专程反复刷同一 Boss"的下限体验；
 * 再高就等于把收集任务变成刷本任务，应当回头调 target 或补掉落来源。
 * 现网 10 条 collect 任务的目标物全部落在区域掉落池内（P20-N29 已核对），
 * 故本判据当前不参与真实数据，只作为"后续新增任务"的回归闸。
 *
 * @see src/data/validate.ts validateNumericBands
 */
export const COLLECT_TARGET_MAX_BOSS_BATTLES = 8;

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
 * 敌人治疗技能恢复量占最大生命值的比例（**兜底口径**）
 *
 * P9-088 修复：敌人 useSkill 治疗量原基于物理攻击力，改为与生命池相关，
 * 使治疗量与敌人生命池匹配，避免低攻击力敌人治疗效果微乎其微。
 *
 * P20-033① 固化口径：敌方 `health_restore` 技能的治疗量**以技能配置的
 * `effect.value` 为权威**，仅在其缺省或为 0 时才回落到本比例。
 * 原实现无条件按本比例计算，导致 `soul_drain` 配置的 `value: 25` 被完全忽略
 * （配了不生效、改了没反馈的死配置）。
 *
 * @see src/modules/enemy/store.ts useSkill 治疗分支
 * @see src/data/validate.ts validateEnemyHealSkills（配置自检）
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
