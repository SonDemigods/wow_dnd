# 当前待修复问题

> 最近批次：**第二十一轮 全量玩法逻辑深审（十一组并行取证 + 主代理逐条回读复核）**，共 **58 项**（P1 2 项 / P2 27 项 / P3 29 项）；另有**当前不可达的潜在缺陷 7 项**单列末节登记表，不计入本轮修复项
> 修复进度：**尚未开工**，本文件为待修复全量清单
> 本轮方法：**十一组并行只读深审**（回合调度与状态机 / 伤害管线与效果系统 / 玩家动作与职业资源 / 敌方 AI 与 Boss 机制 / 宠物与德鲁伊形态 / 角色属性天赋与展示口径 / 装备套装物品背包 / 数据层标定与引用完整性 / 战斗外围奖励与经济循环 / 展示层与战斗入口 / **存档与持久化链路（历轮首次专项）**）+ 主代理逐条回读源码复核 + 在 `src/data` 定位驱动条目
> 取证口径：**P1 两项与 P2 二十七项已由主代理逐行回读源码确认**（含 `CombatPopup.vue:1123-1128`、`useCombatAnimations.ts:152-170 / 345-362`、`useCombatState.ts:150-152`、`usePlayerAction.ts:317`、`useEnemyAction.ts:348`、`usePlayerSkill.ts:205 + 230-245`、`usePetAction.ts:538`、`config_skills.ts:709`、`config_skills.ts:2981`、`validate.ts:969`、`exploration/store.ts:300-309`、`useLootHandler.ts:226-237`、`usePassiveSkills.ts:151-185`、`useSkillDisplay.ts:126-157`、`icons.ts:53-70`、`PetCodexPopup.vue:92-101`、`quest/store.ts:1053-1065`、`map/store.ts:98-110`、`console/commands/combat.ts:70` 等）；P3 二十九项为审查组给出、主代理抽样确认的展示层 / 口径 / 卫生类问题，其中**标定三项（P21-055 ~ 057）沿用第 / 五批登记的遗留量化口径**
> 往轮定位：第二十轮 37 项已于 2026-11-16 全部清零并归档（七批，最新 [fixed_20261116114407.md](./fixed_20261116114407.md)），本文件不再保留其待修复条目；历轮「已核对且判定不成立的方向」（P19-N\*、P20-N\*）随各批归档留存，本轮新增的 N 表见文末
> 本轮主线：第二十轮收口的是「契约漂移」与「玩法未接线」。本轮暴露的是**「UI 侧的状态机盲区」与「事实到了引擎里但没到玩家眼前」的对称面——以及一块从未被审过的地：持久化链路**。三处最值得注意：① 回合门禁的复位条件把 `'pet'` 这个第三态漏掉了（P21-001 直接把战斗锁死）；② 伤害特效层在「目标已不存在」时回落到玩家卡（P21-002，击杀最后一击飘在玩家自己身上）；③ 发奖与落库的先后口径在**探索 / 任务 / 地图 / 播种 / 角色分节**五处各自为政，通关 latch 甚至先置位再落库，失败后永久无重试入口（P21-021、P21-026、P21-028）
> 归档目录：[doc/fixed/](./)

---

## 分类索引

| 类别 | 编号 | 项数 |
|------|------|------|
| 战斗状态机与 UI 门禁（卡死 / 谎报） | P21-001 / 002 / 022 / 023 / 029 | 5 |
| 伤害管线与效果系统（结算顺序 / 写入丢失） | P21-003 / 004 / 032 | 3 |
| 被动与职业资源接线 | P21-005 / 006 / 010 / 049 / 050 | 5 |
| 宠物与德鲁伊形态 | P21-007 / 008 / 009 / 030 / 038 / 039 / 040 | 7 |
| 面板显示与结算口径分叉 | P21-011 / 012 / 037 / 041 / 042 | 5 |
| 掉落与经济约束（含用户 TODO 第 1 行） | P21-013 / 014 / 015 / 036 / 051 | 5 |
| 配置校验与引用完整性 | P21-016 ~ 020 / 043 / 046 / 048 | 8 |
| 奖励结算与持久化链路（落库口径 / 原子性 / 串写） | P21-021 / 024 ~ 028 / 052 / 053 / 054 / 058 | 10 |
| 展示层与渲染卫生 | P21-031 / 033 / 034 / 035 | 4 |
| Boss 与套装口径 | P21-044 / 045 / 047 | 3 |
| 数值标定遗留（第 / 五批顺延） | P21-055 / 056 / 057 | 3 |
| **合计** | P21-001 ~ 058（编号连续） | **58** |

---

## P1（2 项）

### P21-001 宠物回合接回玩家回合时 UI 行动门禁永不复位，战斗被锁死

- **根因**：`src/components/popup/CombatPopup.vue:1123-1128` 的 `watch(turn)` 复位条件写死为 `newTurn === 'player' && oldTurn === 'enemy'`，而下发方 `src/modules/combat/composables/useInitiative.ts:263` 会产出第三态 `'pet'`。`canAct`（`CombatPopup.vue:589`）由 `isAnimating` 一票否决；四处「resolve 后立即复位」的兜底（`:929-931 / 968 / 1025-1027 / 1108-1110`）读的是 **resolve 那一刻**的 `turn`，那时早已切到 `enemy`/`pet`，兜不到。
- **触发路径**：猎人 / 术士带活跃宠物，宠物是先攻末位、玩家紧随其后（`warlockPets.ts:86` / `hunterPets.ts:86` `baseSpeed: 6`；敌人 dex 由 `enemy/service.ts:74` 推导普遍 ≥6；玩家 dex 含装备加成）→ 先攻降序 → 玩家 → …… → 宠物 → 回绕玩家，`oldTurn === 'pet'`。
- **玩家可观察后果**：普攻 / 技能 / 物品 / 防御 / 跳过 / 逃跑全部 `disabled`，`enemy-turn-overlay` 因 `isPlayerTurn` 为真也不显示，回合停摆，只能刷新页面。
- **修复方向**：守卫改为「`newTurn === 'player'` 且 `oldTurn !== 'player'`」（不要枚举旧态）。

### P21-002 击杀最后一击的伤害飘到玩家自己卡上，与胜利遮罩同时出现

- **根因**：`CombatPopup.vue:923` 在判 `combatResult` **之前**先调 `applyCombatDamageEffects(result)`；此时末位敌人 `hp <= 0` → `aliveEnemies` 空 → `currentTarget` 为 `null`（`useCombatState.ts:150-152`）→ `getCurrentTargetId: () => currentTarget.value?.id`（`CombatPopup.vue:504`）返回 `undefined` → `useCombatAnimations.ts:345-362` 单发分支带着 `targetId = undefined` 调 `showFloating('enemy', ...)`，而 `showFloating:152-170` 与 `triggerShake:173-189` 的 `else` 分支**就是玩家侧**。`onCritHit:380` 对同一形态早有 P14-205 守卫，单发分支漏配。
- **触发路径**：任意单体普攻 / 单体技能 / 伤害型物品击杀场上最后一名敌人（`CombatPopup.vue:1090` 的 `useItem` 同形）。
- **玩家可观察后果**：玩家卡飘红「-40」+ 玩家卡震动 + 玩家卡粒子爆，与同时弹出的胜利遮罩自相矛盾，玩家读作「我把自己打死了」。
- **修复方向**：`applyCombatDamageEffects` 单发分支首行 `if (!targetId) return;`，并在注释里点名 P14-205 同源。

---

## P2（27 项）

### P21-003 天赋 proc 写进被丢弃的临时容器，敌人侧 DOT / 减益静默丢失

- **根因**：`usePlayerAction.ts:317`、`usePlayerSkill.ts:342 / :491`、`useEnemyAction.ts:348` 把 `enemyEffects.value[id] || createEmptyContainer()` 当**写入**容器传给 `triggerTalentProcs`；而真正的写入方（`usePlayerAction.ts:89-92`、`usePassiveSkills.ts:347-350`）用「先建 Map 条目再写」。`enemyEffects` 起手是 `{}`（`useCombatState.ts:207`），条目只在施效果时懒建 → 首次挂效果的敌人拿到的是游离容器，写入随对象一起被 GC。
- **驱动条目**：`config_class_talents.ts:743 / :884 / :1175`（法师 / 猎人 / 德鲁伊 `on_hit` 20~25% 挂 burn / poison，`target:'enemy'`，经 `helpers/talentProc.ts:53-62` 写入）。
- **后果**：日志写「天赋触发：灼烧」但敌人身上无 DOT、回合开始无扣血；AOE 路径连日志都无。首次命中即触发时永久丢失。
- **修复方向**：四处统一为 `enemyEffects.value[id] ??= createEmptyContainer()`（读路径的 `||` 保持不变）。

### P21-004 形态与被动减伤排在护盾结算之后，护盾按未减伤伤害被消耗

- **根因**：`effects/pipeline.ts:180-185` 的护盾在阶段 3 按 `actualDamage` 结算，而德鲁伊形态 `defenseMultiplier` 与被动 `damage_reduction` 在**管线外、护盾后**才应用（`useEnemyAction.ts:331-338`）。同类减伤不同结算点：容器内 `defense_up` 在阶段 2（护盾前），这两项在护盾后。
- **驱动条目**：`druidForms.ts:78`（熊形态 1.3）、`config_class_talents.ts:101`（战士 `damage_reduction`）、`config_skills.ts:207`（shield 50）、`:1456`（shield 25）。
- **后果**：护盾被多消耗 5%~23%；日志「护盾吸收 N」+「造成 M 点伤害」之和大于原始伤害，数值不守恒、玩家无法核对。镜像方向同成立：玩家打后排带盾敌人时站位减伤（`useCombatState.ts:276-283`）也在护盾后，敌人盾被多扣 20%。
- **修复方向**：把形态 / 被动 / 站位三类减伤一并前移到护盾结算之前，与容器 `defense_up` 同区。
- **与 P20-N14 的区别**：N14 核对的是**攻击方**乘区顺序一致，未覆盖**防御方**减伤与护盾的先后。

### P21-005 被动 `stat_modifier` 半数词条无消费方，被动数值完全无效

- **根因**：`usePassiveSkills.ts:482-492` 原样吐出配置里的 `stat` 键；全库仅两处消费：`effects/pipeline.ts:111-112`（只认 `physical/magic_attack_multiplier`、`bonus_physical/magic_damage_percent`）与 `helpers/critCalc.ts:59-62`（只认 `crit_chance`、`crit_damage_multiplier`）。玩家闪避只读面板（`useEnemyAction.ts:516 / 623 / 721` 用 `attributes.dodgeChance`，不含被动）。文件内注释（`:196`）却宣称「已接入伤害管线与暴击判定」。
- **驱动条目**（`config_class_passives.ts`）：`:402-411` 盗贼闪避大师、`:313-322` 猎人生存本能、`:69-78` 战士重甲精通、`:98-107` 战士斩杀本能、`:357-366` 猎人猎杀本能、`:445-454` 盗贼刺客大师、`:561-570` 德鲁伊厚皮、`:631-640` 牧师信仰、`:129-138` 法师法力涌动。
- **后果**：这些被动在被动栏挂着、日志也播报「触发被动」，实际伤害 / 防御 / 闪避 / 治疗量 / 法力一点没变。
- **修复方向**：消费侧补齐防御 / 闪避 / 治疗 / 法力通道；或加载时按已支持 key 白名单在 DEV 上报无效条目（与 P20-036 单源判据一致）。

### P21-006 低血量状态型被动每回合 + 每次受击重复播报，战斗日志刷屏

- **根因**：`usePassiveSkills.ts:151-159` 的 `checkLowHpPassives` 无去重，`onTurnStart`（`:110`）与 `onDamaged`（`:136`）双入口都会调它；`applyPassive:177-185` 无条件写「触发被动：X」，`:288-318` 对 `stat_modifier` / `damage_reduction` 再写第二条。
- **触发路径**：HP < `LOW_HP_PASSIVE_THRESHOLD` 的持久战——每个敌人每次命中（`useEnemyAction.ts:358`）+ 每个玩家回合（`useInitiative.ts:243`）各产 2 条同文案日志，并经 P20-018 的增量落库写进 IndexedDB。
- **后果**：日志被「触发被动：钢铁意志 / 减伤生效：受到伤害 -20%」刷屏，淹没有效信息；与 P20-026 的降噪方向相反。
- **修复方向**：状态型（`damage_reduction` / `stat_modifier`）被动不进 `applyPassive` 日志，或仅在状态翻转（进入 / 脱离低血）时各记一次。

### P21-007 宠物「对所有敌人 / 全体」技能实现为单体

- **根因**：`usePetAction.ts:270-457` 全程单目标（`selectPetTarget` → 一次 pipeline → 一次 `takeDamage`），`applyPetSkillEffects:200-223` 也只挂该 `target`。
- **驱动条目**：`warlockPets.ts:250-258` `rain_of_fire`「对所有敌人」、`hunterPets.ts:260-277` `primal_ferocity`「对所有敌人」/ `terrifying_roar`「全体敌人」，且 priority 最高被 AI 首选。
- **后果**：图鉴与召唤窗描述写范围，实际只命中一只；玩家按 AOE 定价选宠 / 选目标全部落空。
- **修复方向**：补 AOE 分支，或把文案与倍率收口为单体口径（二者择一，不可只改文案）。

### P21-008 宠物图鉴不按职业过滤，收集进度分母恒为 10（`TODO.md` 第 7 行）

- **根因**：`src/components/popup/PetCodexPopup.vue:92-95` 的 `groups` 硬编码「术士恶魔 + 猎人野兽」两组全量返回，`:101` 的 `total` 恒为 `WARLOCK_PETS + HUNTER_PETS` 之和；组件已收到 `classId`（`:98` 的 `currentOwner`）却没用于过滤。
- **后果**：术士 / 猎人各见 10 只，收集进度上限恒 5/10；非本职业宠物只打角标仍整卡展示。
- **修复方向**：`groups` 与 `total` 都按 `currentOwner` 收口（用户 TODO 原话：术士只展示术士的宠物，猎人只展示猎人的宠物）。

### P21-009 任务宠物解锁奖励无职业门禁，跨职业宠物写入存档后又被丢弃

- **根因**：`src/modules/quest/store.ts:1053-1060` 遍历 `definition.petUnlocks` 直调 `unlockPetCallback`，`pets/store.ts:381-383` 的 `unlockPet` 无 owner / 存在性校验。
- **驱动条目**：`src/data/config_quests.ts:623` `['felhunter','cat']`、`:922` `['boar','succubus']`——两条奖励各混装两职业，任务板按区域开放给全职业。
- **后果**：任意职业都收到两条「新的宠物加入了你的队伍！」日志并写进 `petData`；术士侧的 `cat` 在下一场 `initialize`（`pets/store.ts:181`）被丢弃，奖励日志与召唤窗不符。
- **修复方向**：解锁侧用 `getPetOwnerOf` 收口（非本职业拒绝并写明原因），任务侧按职业筛奖励。

### P21-010 召唤宠物双重扣集中值，日志金额与实扣不符

- **根因**：`usePlayerSkill.ts:205` 先按 `skill.resourceCost` 扣一次，`:230-245` 才进 `specialAction`，`usePetAction.ts:538` 召唤成功后**再扣** `petDef.cost`。
- **驱动条目**：`config_skills.ts:705-715` `hunter_summon_pet`：`resourceCost: 10`，而 `description` 明写「集中值消耗依宠物类型而定」。
- **后果**：召狼实扣 40 集中值（10 + 30），日志只写 30；技能描述与实际不符。
- **修复方向**：召唤 / 解散类 `specialAction` 技能的 `resourceCost` 归 0（由宠物表 `cost` 单源决定），并补一条 DEV 校验「`specialAction` 技能的 `resourceCost` 必须为 0」。

### P21-011 技能面板的 buff / debuff 数值显示配置原值，结算走 `calculateBuffValue`

- **根因**：`src/composables/useSkillDisplay.ts:126-157` 的 buff / debuff 分支直接输出 `b.value`；结算侧 `skill/composables/useSkillCasting.ts:151` 用 `calculateBuffValue(be, effectiveStats, skill.rank)`（`skill/service.ts:236-240 + 253-266`：WIS/AGI×0.30 加成 + `1+0.03×(rank-1)` 等级缩放）。P15-987 只把 damage / heal / mana 三分支改为传实测值，buff / debuff 漏改。
- **触发路径**：`SkillsPanel.vue:155` / `SkillsPopup.vue:179` / `CombatPopup.vue:237` → `warrior_battle_shout`（`config_skills.ts:46-57`，`attack_up value:12`）升到 rank ≥ 2。
- **后果**：面板永远显示「攻击 +12」，实际是 `floor(12×倍率) + floor(属性×0.3)`；玩家按面板数值比较技能收益会系统性低估增益技能。
- **修复方向**：buff / debuff 分支同样改用 `calculateBuffValue(b, stats, rank ?? 1)`。

### P21-012 面板暴击率不含天赋 / 被动 / 套装来源，与战斗结算不同源

- **根因**：`src/components/popup/panels/CharacterOverview.vue:56` 只显示 `attributes.critChance = calculateCritChance(effectiveStats)`（`character/service.ts:424`）；结算 `combat/service.ts:639-648` 走 `rollPlayerCrit(attributes, undefined, statModifiers)`，额外叠加 `combatStore.statModifiers`。
- **驱动条目**：`config_class_talents.ts:317`（猎手暴击 +3%/级×2）、`:1304`（恶魔猎手 +3%×2）、`config_class_passives.ts:152 / 294 / 981`。
- **后果**：面板「暴击率 18%」实际按 24% 结算；玩家认为天赋 / 被动没生效，构筑决策失真。与「按来源分账 `bonusStats`」长线课题无关（`stat_modifier` 本就不落 `bonusStats`）。
- **修复方向**：面板暴击率复用 `rollPlayerCrit` 的入参合成函数，保证一条链路。

### P21-013 Boss 的 inline `drops` 完全不吃等级约束，Lv1 区掉出 Lv10 武器（`TODO.md` 第 1 行）

- **根因**：`combat/composables/useLootHandler.ts:226-237` 的 `handleEnemyDrops` 逐条按 `dropRate` 掷骰后直接 `addItemToInventory`，全程不读 `levelRequirement`（P17-011 的钳制只加在区域池侧 `exploration/service.ts:159`）。
- **驱动条目**：`config_bosses.ts:24` `boss_dragon_whelp`（无 `baseLevel`，见 P21-055）出现在 `levelRange:[1,5]` 的区域（`config_locations.ts:203 / 217 / 343 / 418`），其 `config_bosses.ts:48` 的 `mithril_sword` `dropRate:0.15`，而 `config_equipment_items.ts:95-103` 该件 `levelRequirement:10`。
- **后果**：Lv1 玩家每场 15% 拿到需 Lv10 的武器——占一个不可堆叠背包格、点穿戴被拒，只能低价卖掉。
- **修复方向**：把穿戴等级判据同样应用到 Boss inline `drops`（在 `handleEnemyDrops` 侧按 `levelRequirement` 过滤，或降级为折现）。

### P21-014 区域掉落池的角色等级钳制只在进区 / 读档时求值，练级过程中快照固化

- **根因**：`exploration/store.ts:354-356` 用 `useCharacterStore().level` 求值 `buildLootPool`，而 `loadAreaConfig` 仅由 `enterArea`（`:526`）与 `initialize`（`:488`）调用，升级不触发重建。
- **触发路径**：以 Lv5 进入 `levelRange:[5,10]` 区域（`config_locations.ts:105`）打到 Lv10，`equipmentByRarity` 仍锁 `itemLevel ≤ 5`。
- **后果**：同区连续练级时装备等级上限冻结在进入时刻，越练越不出新装备，必须离开再回来才刷新。
- **修复方向**：取池时刻按**当前**等级即时过滤，或在升级事件里重建 `currentAreaConfig.lootPool`。

### P21-015 掉落选取不过滤 `classRestriction`，非本职业玩家捡到永久穿不上的部件

- **根因**：`exploration/service.ts:220-232` 只按 `kind` / `rarity` 分组，无职业维度。
- **驱动条目**：`config_set_parts.ts:55-65` `warrior_helm_t1`（`rare`、`levelRequirement:8`、`classRestriction:['warrior']`）随 `SET_PARTS` 一并 seed 进 `config_equipment_items`（`data/initializer.ts:78 / :456`）故进入掉落池；Lv8 猎人在 `[5,10]` 区（bracket `mid`，rare 权重 20，`config/loot.ts:41`）即可掉出。
- **后果**：背包里出现永远无法穿戴的其他职业套装件，挤占格位并干扰套装收集判断。
- **修复方向**：`buildLootPool` 增传 `classId`，装备分支跳过 `classRestriction` 不含本职业的条目。

### P21-016 敌方技能 `death_grip` 漏收口，`coefficient` 缺省按 1.0 结算

- **根因**：`config_skills.ts:2975-2983` 只写 `effect: { type:'magic_damage', value:22 }` 无 `coefficient`；消费侧 `enemy/store.ts:285` 用 `?? 1` 兜底。
- **触发路径**：`config_bosses.ts:129`（亡灵骑士）、`:473`（亡者领主）、`config_mobs.ts:833`（死亡骑士）的 `skillPool` 施放。
- **后果**：伤害 = 魔攻 × **1.0** + 22，是 P20-034 收口上限 0.55 的 1.8 倍，这三只整场可用。
- **修复方向**：补 `coefficient: 0.5`，并加校验「敌方伤害技能必须显式声明 `coefficient`」（与 P20-036 零数值闸同族）。

### P21-017 判据④漏算 `enrage` 倍率，2.0 总倍率上限可被运行时击穿

- **根因**：`src/data/validate.ts:968-970` 判据④只乘 `phases[i].statMultipliers`，而 `boss/engine.ts:149-155 + 392-398` 两处再把 `attackMultiplier`（默认 1.5）乘到 base 两攻上。
- **量化**：`config_bosses.ts:477` 魔攻 ×1.5 阶段倍率 + enrage + `death_grip`（coefficient 缺省 1.0，见 P21-016）→ 校验器算得 1.5 ≤ 2.0 放行，运行时实得 2.25 > `ENEMY_SKILL_PHASE_MULTIPLIER_MAX = 2.0`（`config/combat.ts:729`）。其余 enrage 档最高 1.24 未越界。
- **后果**：单一 Boss 战的一记技能可超设计上限 12.5%，「阶段 × 技能」总倍率闸形同虚设。
- **修复方向**：判据④乘入 `attackMultiplier ?? 1.5`（并与 enrage 触发条件取交），修完回归 246 条扫描。

### P21-018 `mechanics[].type` 无枚举门禁，拼错即整场静默失效

- **根因**：`validate.ts` 仅 `:751` 读 types 做组合告警，无枚举校验；`boss/engine.ts:295-318` 查不到执行器即 `return false`（无上报）；`admin/formFields.ts:140` 的 `phases` 是裸 JSON，无 schema 注册。
- **后果**：后台把 `enrage` 拼成 `endrage` → 狂暴整场不发生、日志照播「触发了机制」、无任何报错。
- **修复方向**：以机制执行器键集为单源做枚举校验（同 P20-036 把 `validateSkillBuffs` 收口到 `isEffectType` 的做法）。

### P21-019 后台 `phases` 字段 placeholder 提示了不存在的字段

- **根因**：`admin/formFields.ts:140` 提示 `[{"name","hpThreshold","skills"}]`，而 `boss/types.ts:148-154` 的 `BossPhase` 无 `skills` 字段，真实字段是 `mechanics` / `statMultipliers`。
- **后果**：照提示配出的阶段只剩换 AI，玩家看不到任何阶段机制，且校验不报错。
- **修复方向**：placeholder 换成合法样例，并给 `phases` 配 JSON 结构门禁（长线课题「后台表单字段级 schema 化」的一小步）。

### P21-020 引用图缺三条高危删除边

- **根因**：`admin/referenceGraph.ts:38-42` 的 `config_mobs` 只有 `objectives.enemyId` 一条边；`:65-70` 只覆盖 `bosses.skillPool`。缺口：① `config_mobs.skillPool → config_skills`；② `config_locations.enemies → config_mobs`；③ `phases.mechanics.params.minionId → config_mobs`。
- **后果**：①删技能 → 小怪技能池静默掏空退化为纯普攻；②删小怪 → 区域遭遇为空、击杀类任务卡死；③删 `mob_skeleton` → `useBossMechanics.ts:200-203` 的 `if (minion)` 静默不召唤，`config_bosses.ts:131 / :475` 两处召唤机制空转。
- **修复方向**：补三条边并让删除前检查跑在删接口上。

### P21-021 探索通关 latch 先置位再落库，`markZoneCompleted` 失败后永久无重试入口

- **根因**：`exploration/store.ts:300` 的早退门禁 `if (explorationComplete.value) return` 与 `:304` 的置位发生在 `:309 void markZoneCompleted()` **之前**，而 `explorationComplete` 随探索存档落库（`exploration/db.ts:35`）；map 侧回滚半径只含 `completedZones`（`map/store.ts:314 / :324`）。全库仅 `:309` 一处调用 `markZoneCompleted`。
- **触发路径**：任一区域击败 Boss 或探全格 → `saveMapState` 抛错 → map 侧回滚；但同一调用栈里紧随的 `persistState()`（`:785-786`）已把 `explorationComplete = true` 写入 DB。
- **后果**：`computeZoneCompletionRewards` 的通关奖励与下一等级段解锁**永久不发**，日志却写「请稍后重试」；重载后 latch 恢复，早退永久生效，唯一绕行是重打一张全新随机网格。
- **修复方向**：改为 `await` 结果后再置 latch，或落库失败时同步回滚 `explorationComplete` 并登记待重试区域。

### P21-022 玩家承伤归零仍飘「-0」并震动（P20-022 的玩家侧镜像，第七批遗留第 5 项）

- **根因**：`useEnemyAction.ts:363` **无条件** `emit COMBAT_DEAL_DAMAGE({ amount: finalDamage })`，`useCombatAnimations.ts:393-406` 的 `onEnemyDealDamage` 无 `amount > 0` 守卫；`:373` 暴击分支同样带 0 进 `onCritHit`。归零路径清单：护盾全额吸收（`pipeResult.finalDamage = 0 / absorbed > 0`）、被动 `getDamageReduction`（`:335-338`）、形态 `defenseMultiplier`（`:331-334`）、天赋 `damage_reduction`；入口覆盖普攻（`:640`）、技能（`:740`）、蓄力（`:848`）、多段 AOE（`:525`）。
- **后果**：玩家卡飘「-0」/「暴击! -0」并震动，而日志同时写「护盾吸收 N」——既谎报又不给原因，正是第七批判据 2 定义的「半修」。
- **修复方向**：`onEnemyDealDamage` 加 `amount <= 0` 跳过，并在这些归零路径补「吸收 N / 免疫」正向表达（与 `COMBAT_DAMAGE_BLOCKED` 同族口径）。

### P21-023 跳过回合是第五个行动入口，既无失败透出也能把按钮永久锁死

- **根因**：`CombatPopup.vue:1040` 先置 `isAnimating = true`，而 `store.ts:687-694` 的 `skipTurn()` 返回 `void` 且有 4 条**静默** `return`（非战斗 / 非玩家回合 / `combatInitializing` / `playerActing` 重入锁），全无 `message`；组件 `:1043-1049` 只 `try/catch` 异常。P20-025 的 `notifyRejectedAction` 收口只覆盖了四处。
- **后果**：拒绝时 `turn` 不变 → `watch(turn)`（`:1123`）永不复位 → `canAct` 恒 false，整排行动按钮永久禁用（与 P21-001 同形）；即便不锁死，玩家也读不到任何原因。
- **修复方向**：`skipTurn` 改返 `{ success, message }` 并走 `notifyRejectedAction`，所有拒绝路径显式复位 `isAnimating`。

### P21-024 冒险日志面板无渲染上限，已实现的分页能力零消费

- **根因**：`src/components/.../LogPanel.vue:9` 全量 `v-for="log in logs"`；数据侧上限 `MAX_LOG_ENTRIES = 1000`（`config/log.ts:22`），而 `PAGE_SIZE = 50`（`:12`）、`log/store.ts:31 totalPages`、`:145 getPaginatedLogs` 在 `src/components` 内零引用。
- **后果**：满日志时一次铺约 1000 个 `.log-entry`（每条约 4 个子节点 + 1 个 `BaseIcon` 组件）。P20-026 的「渲染裁剪与数据裁剪分离」只做了战斗日志。
- **修复方向**：按 `getPaginatedLogs` 分页，或渲染裁到固定条数 + 折叠占位（同 P20-026 口径，不得动数据侧）。

### P21-025 地图状态保存无角色身份守卫，切角色窗口期可跨角色覆盖写

- **根因**：`map/db.ts:27-34` 的 `saveMapState` 对 `unlockedZones` / `completedZones` 是**整字段覆盖**（`state.unlockedZones ?? []`），而 `map/store.ts:98-110` 的 `safeSaveState` 落库时取的是「当下的 `currentCharacterId` + 当下的 `state.value`」，没有校验二者仍属同一角色（对照 P15-995 / P17-028 的 generation 口径）。`game/composables/useGameActions.ts:368-370` 显示 `setCurrentCharacterId` 先于 `gameBootstrap.initialize(cid)`，故 bootstrap 多层 `await` 期间 id 已指向新角色而 `state.value` 仍是旧角色；此间任一 `safeSaveState()` 入口（`map/store.ts:467` 点大陆即触发）都会落库。
- **后果**：新角色的解锁 / 通关集合被旧角色整表覆盖，覆盖写不可回滚（串档）。**若该窗口经实测可交互则应升 P1。**
- **修复方向**：落库前校验 `currentCharacterId` 与状态快照同代（保存代次隔离，同 P20-019 判据），并改整表覆盖为合并写。

### P21-026 播种部分失败仍写「已播种」标志，该模块永久空表

- **根因**：`data/initializer.ts:172-210` 用「成功播种的模块数」当版本代理（`seeded++` 仅在 `.then` 中递增），`writeInitFlag` 把该计数写入 `seedDataVersion`；`needsReseed` 判据是 `seeded < CURRENT_DATA_VERSION`（`:109-118`），即**任一模块成功即视为 v1 播种完毕**；catch 分支（`:176-181`）只记日志、不重试也不阻断写标志。
- **触发路径**：首次启动 `initializeData()` → 写事务失败（配额 / 隐私模式）命中 `initLocations` / `initAllConfigTables` / `initRuneTemplates` 任一 catch → `seeded` 仍为 1 → 写标志。
- **后果**：该模块空表永久固化，玩家表现为物品 / 符文 / 地点模板全缺，重进与重启都不自愈（v1 是基线，不注册回灌）。
- **修复方向**：标志只在全模块成功时写，或按模块名逐个记账并支持单模块补种。

### P21-027 `runtime_gameState` 读-改-写无事务，同键并发丢写

- **根因**：`data/gameStateHelper.ts:31-39` 的 `saveGameState` 为 get → merge → put 且无事务；`map/db.ts:50-61` 的 `saveCurrentLocationId` / `saveCurrentTab` 与 `gameStateHelper.ts:50-67` 的 `mergeGameSettings` 写的是同一行同一 key。
- **触发路径**：同一 tick 内两个不同字段并发保存（切标签页 / 切地图同时改设置或存档）。
- **后果**：先到的补丁被后到的旧快照整行覆盖，表现为设置项或「最近地图 / 标签页」静默回退。
- **修复方向**：包进单个 `db.transaction('rw', ...)`，或改 Dexie `modify` 就地合并。

### P21-028 角色分节写入无跨节事务，单玩法事件可留半套档

- **根因**：`character/db.ts:303-416` 提供 12 个各自独立事务的分节写入函数（基本信息 / 属性 / 成长 / 阵营 / 金币 / 专精 / 雕文 / 装备 / 解锁 / 召唤 / 符文 / 种族变更），无跨节事务与补偿；调用方（升级 / 换装 / 领奖）连调多节且不逐节检查返回值。
- **后果**：其中一节抛错即产生「等级新、装备旧」这类跨节不一致，且已成功节不回滚；读档后数值自相矛盾、不可自愈。
- **修复方向**：同一玩法事件的多节写入包进一个 rw 事务（或引入「事件级快照 + 失败整节回退」）。

### P21-029 控制台 `spawn` 开战不打开战斗遮罩，形成「无 UI 的战斗」

- **根因**：`showCombat` 的唯一置位点是探索入口 `composables/useGameActions.ts:222`；`console/commands/combat.ts:70` 直调 `startCombat([enemy])` 后无人开遮罩（`GameMain.vue:122` `v-if="showCombat"`），`COMBAT_START` 全库仅 `audio/service.ts:479` 一个消费者。该入口还**不传 `lootPool`、不写 `pendingBattleCell`**。
- **与 P20-N35 的区别**：N35 只核对过「控制台不绕过状态机」（战斗中拒绝、`await endCombat`），未覆盖「遮罩开启与传参同源」。
- **后果**：敌方回合照常自动扣血，但无战斗界面 / 无日志 / 无操作入口，只能靠控制台 `win`/`flee` 脱身；因无 `lootPool`，胜利面板恒零战利品（同入口传参不同源）。
- **修复方向**：控制台开战后经统一入口请求展示战斗遮罩，并复用探索侧的传参装配。

## P3（29 项）

### 展示层与渲染卫生

- **P21-030 狩猎指令的宠物撕咬不发 `COMBAT_DEAL_DAMAGE`**：`usePlayerSkill.ts:586-611` 只 `addCombatLog`，P20-021 的收口只落在 `usePetAction.ts:397-404`。驱动 `config_skills.ts:850`（`requiresActivePet: true`）。后果：敌人血条下降但敌人卡无飘字 / 震动 / 粒子，玩家看不出这一击来自谁。修复：同 `usePetAction.ts:404` 补发（`actorType:'pet'` + `enemyId`）。
- **P21-031 `EFFECT_ICONS` 缺 `taunt`**：`config/icons.ts:53-70` 16 键 vs `effect-type.ts:29-34` 的 17 个 `EFFECT_TYPE_VALUES`，仅图标表漏 `taunt`（中文名表 / 分类表均已登记）。后果：嘲讽徽章走 `EFFECT_ICON_FALLBACK` 星花，与其他控制效果视觉无区分。修复：补图标 + 加 DEV 断言比对键集（P20-036 单源判据）。
- **P21-032 重建先攻会把已死亡并移除的敌人重新插回**：`useInitiative.ts:134-136` 的 `units` 取自 `state.enemies.value`（`useCombatState.ts:133-135` 不筛 `hp`），而 `singleEnemyTurn:496` 只过滤 `initiativeOrder`，尸体在 `cleanup()` 前不离 `enemyIds`。后果：每具尸体重占一个顺位，`turn` 被切到 `'enemy'` 空转一次 500ms 定时器再跳回；并把 P21-001 的 `pet→player` 偶发改为 `pet→尸体→player`，使卡死更难复现。修复：构建 `units` 时按 `hp > 0` 过滤。
- **P21-033 结果遮罩 3 秒自动关闭的计时起点早于结算完成**：`store.ts:201`（victory 分支，位于 `await gainExp/gainGold` 之前）即写 `combatResult`，`CombatPopup.vue:1131-1134` 立刻 `scheduleAutoClose()`，而结算尾部（`store.ts:229-259 / :312-320`）在其后。后果：收尾链路耗时超阈值时遮罩在结算未完就 `emit('close')` 卸载组件，玩家看不到经验 / 金币 / P20-027 战利品明细。修复：首次排程点后移到 `cleanup()` 之后那次 `combatResult` 赋值。
- **P21-034 `v-for` key 仍掺下标（13 处）**：`SkillsPopup.vue:10`、`SkillsPanel.vue:8`（技能栏可装备 / 卸载 / 重排，最致命）、`TalentsPanel.vue:48 / :89 / :126`、`InventoryPopup.vue:93`、`ShopPopup.vue:89 / :127`、`CharacterMounts.vue:68`、`ImportDialog.vue:40`、`JsonField.vue:29`、`MultiOptionEventPopup.vue:10`、`AdminTable.vue:61`（`getRowKey` 下标回退，配分页 / 排序错位）、`CombatPopup.vue:12`（一次性演出）与 `:120`。修复：一律换稳定 id（P20-026 / 027 判据 6）。
- **P21-035 渲染期 Store 方法 `getEnemyDefenseState` 无兜底且无测试 mock**：`createStubPinia` 即 `createTestingPinia({stubActions:true})`（`test/utils/setup.ts:77-82`），setup store 方法被替成返回 `undefined`。`CombatPopup.vue:580` 直取 `.invulnerable`，全库无 `mockReturnValue` → 有用例覆盖 Boss 敌人卡即抛 `TypeError`，该徽章零回归保护；`useCombatUiHelpers.ts:65` 的两个渲染期 Store 调用仅在 `CombatPopup.test.ts:690-691` 一处 mock，其余用例技能按钮恒置灰、禁用态断言失真。修复：补组件测试约定（第七批判据 9）+ 组件侧 `?? { invulnerable:false, shield:0 }`。
- **P21-036 穿戴被拒的四条门禁合并成一句猜测式文案**：`equipment/composables/useEquipmentOps.ts:72-79` 的四条拒绝（槽位子类型 / 双手锁定 / 等级 / 职业）一律 `return false` 无原因，`InventoryPopup.vue:567-570` 固定提示「装备失败，可能等级不足或槽位不匹配」。驱动：P21-013 的 `mithril_sword`、P21-015 的 `warrior_helm_t1`。后果：玩家按错误提示去「升等级 / 换槽位」，定位不到真实原因（P20-025 判据 3 同族）。修复：`equipItem` 改返 `{success, reason}`，UI 直显。

### 口径分叉与死配置

- **P21-037 套装进度展示层零接入，`setService` 的 UI 出口成建制死 API**：`describeSetProgress`（`item/descriptors.ts:162-189`）、`describeSetBonusEffect`（`:149`）、`getSetProgressById`、`SetProgress.nextTier` / `partsStatus` 在 `src` 生产代码零调用方。驱动：穿满 `warrior_t1` 2 件（`config_set_definitions.ts:43-51`，str+5）后 UI 无任何套装区块。修复：装备面板接入 `activeSetBonuses` + `describeSetProgress`（接入前注意 `setService.ts:86-89` 的 `partsStatus.itemId` 在未匹配时回传的是同槽位**另一件**在穿装备的 id）。
- **P21-038 召唤窗不反映重召冷却**：`PetSummonPopup.vue:124-126` 只判资源 + 已有激活，冷却门禁只在 `pets/service.ts:307-312`。后果：宠物阵亡后 3 回合内列表全亮，点击才 toast 拒绝。修复：把 `resummonCooldown` 传入并标灰 + 显示剩余回合。
- **P21-039 猎豹 `speed_up` 对宠物先攻完全无效**：`useInitiative.ts:92 / :129` 读 `activePet.speed` 原值，不读宠物效果容器。驱动：`pets/hunterPets.ts:159-162` `frenzy` 自挂 `speed_up 20`（全库宠物侧唯一 speed 条目）。**该项推翻 P20-N06 的「全库无路径给宠物挂 speed」前提**，故从口径缺口升为可观察缺陷。修复：宠物先攻 / 重排一并吃容器 speed 修正。
- **P21-040 形态切换治疗量基数漂移且日志虚高**：`forms/store.ts:241` 用 `formCtx.maxHp`（= 基础上限 × **当前**形态 `hpMultiplier`，`character/store.ts:225`）算 `healPercent`，而倍率在 `:255` 才切换。后果：熊 → 其他形态按 1.3 倍上限回血（13% 对配置 10%），`:262` 的冒险日志按虚高值写「恢复 X 点生命」，随后倍率下调还会钳掉部分。修复：按基础上限结算、日志用实际增量。
- **P21-041 天赋 tooltip 泄漏内部英文 id（第四批遗留「逐族审计」的具体泄漏点）**：`character/talents/service.ts:327` `已解锁技能 ${effect.skillId}`（例：`paladin_light_of_dawn`，条目 `paladin_ret_t5`，`config_class_talents.ts:226-231`）、`:332` `「${effect.targetSkill}」伤害提升`（`skill_enhance` 条目 `:143 / :223 / :328 / :441 / :998`）、`:323` `${effect.stat.replace(/_max$/,'')}上限` → `rage上限` / `soul_shard上限`（`:42 / :410 / :848 / :965`）、`:356` `labels[effect.type] ?? effect.type` 兜底外泄裸枚举。经 `TalentsPanel.vue:207 / :214 / :218 / :223` 渲染。修复：为 skillId 与资源 key 建中文名字典，兜底不得回落裸枚举。
- **P21-042 天赋 `active_unlock` 仅结算侧承认，展示与装备侧不认**：`skill/composables/useSkillState.ts:70-73`（`unlockedSkills` 只按 `unlockLevel`）与 `useSkillBar.ts:33`（`canEquipSkill` 只按 `unlockLevel`）未纳入 `effectSummary.unlockedSkills`，而 `useSkillCasting.ts:79 / :190` 已纳入。驱动：`paladin_ret_t5` + `paladin_light_of_dawn`（`config_skills.ts:655`，`unlockLevel:10`）。修复：`unlockedSkills` 并入天赋 `effectSummary`，与施法侧同源（修复前先确认 `TALENT_TIER_CONFIG` tier5 的 minLevel 以定影响面）。
- **P21-043 `validateTalentData` 自带第二份效果类型清单**：`validate.ts:324-329` 硬编码 12 项 `validEffectTypes`，与 `character/talents/types.ts:50-63` 的 `TALENT_EFFECT_TYPES` 重复（当前两份一致，属 P20-023 / 036 同族分叉风险）。修复：改 `new Set(TALENT_EFFECT_TYPES)` 派生。
- **P21-044 萨满「元素伤害」套装被实现为全体魔法伤害加成**：`equipment/setBonusRegistry.ts:279-288` 以 `applyModifier(ctx,'elemental_damage',…)` 下发，消费侧 `useSetBonusHooks.ts:174-175` 映射为 `bonus_magic_damage_percent`。驱动：`config_set_definitions.ts` 萨满 T1/T2/T3。后果：描述写「元素伤害 +5%」，实际所有魔法伤害都吃加成。修复：按元素伤害类型分流，或把配置 `description` 与套装名改为「魔法伤害」（择一，不可只改文案）。
- **P21-045 `BossRuntimeState` 两字段有写无读（幽灵状态）**：`boss/engine.ts:237`（`runtime.debuffAura`）、`:244`（`runtime.healingZone`），声明见 `boss/types.ts:334 / :336`；全库 grep 仅 2 处声明 + 2 处写入 + 1 处注释，**零读取方**。真实生效路径 `useBossMechanics.ts:322-343` 直读 `params`，runtime 字段写后即废。后果：任何按 runtime 做驱散 / 阶段清理 / 状态面板的实现会静默拿到 `undefined`。修复：删除两字段，或让 `applyMechanicEffect` 改读 runtime 作唯一口径。
- **P21-046 机制身份在 `triggered` 列表里退化，同阶段重复类型时第二条参数永久失效**：`boss/engine.ts:339-344` 只回传 `BossMechanicType[]`，`useBossMechanics.ts:276` 用 `phase.mechanics.find(m => m.type === mechType)` 反查参数，永远命中同类型第一条。现网 6 种有数据机制无同阶段重复（**当前不可达**），但 `validate.ts:744 validateBossMechanicCombos` 只查 stun+shield、不查重复。修复：`triggered` 回传 mechanic 对象本体 + 补「同阶段机制类型唯一」判据。
- **P21-047 召唤物已创建但未登记战斗的孤儿实例缺口**：`useBossMechanics.ts:200-211`——`createMinion` 已写入 enemy Store（cache + activeEnemyIds），随后 `pickEnemySlot` 返回 null 时直接 `break`，实例既不入 `state.enemyIds` 也无站位。`allowedCount` 已按空格数钳制 → 单 Boss 不可达；双 Boss 同回合各自异步召唤交错时可耗尽空格（驱动：`config_bosses.ts:475` 亡者大军 count 3 + `:131` 亡者军团 count 2，`assignEnemyPositions` 在 `useInitiative.ts:57-64` 支持多 Boss 同场）。修复：`break` 前对已创建实例做回滚（复用 `:237-249` 清理逻辑）。
- **P21-048 初相位 `statMultipliers` 永不应用**：`useInitiative.ts:555-556` 仅在 `result.changed` 时调 `applyPhaseStats`，而首次定位 `changed` 恒为 false（`phaseManager.ts:84`，P15-005 有意为之）。现网全部 Boss「正常」阶段未配乘数（`config_bosses.ts:73 / :103 / :132 / :164`）→ **当前不可达**。修复：补判据「阈值 0 的基础阶段不得配 `statMultipliers`」。
- **P21-049 物品伤害路径不触发资源 `onAttack`、`on_attack` 被动与套装 `on_hit`**：`combat/store.ts:659-661` 的 `case 'item'` 直接返回，未复用 `attack`（`:612-621`）/ `skill`（`:627-656`）那段 `dealt > 0` 门禁钩子块。驱动：`config_items.ts:439 / :452 / :465`、`config_equipment_items.ts:864-981`。后果：同一次伤害走技能能拿怒气 / 连击点 / 吸血，走物品什么都没有。修复：抽出共享「命中后钩子」块供 item 分支复用（副资源 flat +1 仍按技能专属排除）。
- **P21-050 猎人「集中值掌控」开局 30 集中值是死配置**：`resources/FocusSystem.ts:32-33` 起手上限即满（100/100），`BaseResourceSystem.ts:84-100` 的 `grant → applyGeneration` 被 `maxValue` 钳成 0 且不可观测。驱动：`config_class_passives.ts:328-338`（`on_combat_start` / `resource_gen` / focus 30）。后果：被动承诺开局 30 集中值，实际条纹丝不动，与战士「怒气掌控」（起手 0）行为不一致。修复：降猎人起手集中值，或把该被动换到非满值起手的资源类型。

### 外围奖励与任务落库口径

- **P21-051 `_consumeCollectObjectives` 扣除不足时静默放行，P15-504 闸门失效**：`quest/store.ts:947-956` 仅 `errorReporter`，不回退完成 / 发奖，也无玩家可见提示。驱动：`config_quests.ts:1797` `elwynn_collect_bread`（bread×5，xp 80 / gold 40）——接单后按「累计收集」累加（P13-006），途中吃掉 / 卖掉 4 个，获得第 5 个触发完成 → 只扣到 1 个 → 白拿 40 金 + 80 经验；同族 `:1769 / :1811 / :1825 / :1839`。修复：扣除不足时拒绝完成或按缺口折算，并给中文提示。
- **P21-052 发奖 / 接取 / 领奖三处不检查落库与回调结果即宣称成功**（同族三点一并处置）：① `map/store.ts:340-359` 通关奖励 `void gainExp/gainGold` + `:361-367` 无条件写「获得 X 经验、Y 金币」（P20-029 遗留表已声明「本项只收解锁段」，发奖段仍是三件套）；② `quest/store.ts:708` 的 `await _persistInstance` 结果未消费即 emit `QUEST_ACCEPTED` + 「接受了任务」日志（`:711-718`），`:865` 丢弃 `_updateAndPersistInstance` 结果仍 emit `QUEST_REWARDED` + 「提交了任务」日志（`:868 / :875-881`）；③ `:1060-1064` 不消费 `unlockPetCallback` 返回值即写「新的宠物加入了你的队伍！」且不计入 `result.allSucceeded`。后果：写库失败 + 重载后所得蒸发，而冒险日志永久宣称已获得；任务状态回退后可重复宣称提交。**与 P20-N28（奖励不重复）不同面。** 修复：`await` 结果，失败即回滚内存态、不发事件与日志，或改「暂未到账」口径。
- **P21-053 P20-028 回滚后 `movePlayer` 二次落库把玩家写在未探索格上**：`exploration/store.ts:852-855`——`revealGrid` 因落库失败返回 false 后，`movePlayer` 仍 `persistState()`，把 `:845` 已推进的 `playerPosition` 写到刚回滚成未探索的格上。后果：DB 出现「玩家站在未探索格上」；该格非驻留格时 `:817-821` 直接 return false，P20-028 的「请稍后重试」提示不可执行，须先走开再走回。修复：`revealed === false` 且位置落在未落库格上时一并回滚位置。
- **P21-054 地图解锁 / 通关落库静默失败、无暴露面**：`map/store.ts:372-382`（`markZoneCompleted`）、`:284 / :297`（`addUnlockedZone`）、`:396`（`unlockNextTierZones`）全部 `void safeSaveState()`，失败既不重试也不像背包那样暴露 `persistError`（P19-012 口径）。后果：读档回退为未通关（通关奖励由探索 latch 防重，不会重复领），表现为 UI 与进度不一致。修复：统一走带 `persistError` + 失败重试的保存包装。

### 数值标定遗留（第 / 五批顺延）

- **P21-055 5 个散布型 Boss 缺 `baseLevel`**：16 个 Boss 仅 11 个声明（`:54 / :84 / :143 / :177 / :208 / :238 / :298 / :329 / :390 / :457 / :489`），缺 `boss_dragon_whelp:24`、`boss_undead_knight:113`、`boss_troll_warlord:268`、`boss_demon_lord:359`、`boss_shadow_assassin:425`；`validate.ts:713` 对缺项直接 `continue`。补充事实：`baseLevel` 在 `src` 无属性缩放读路径（等级取 `levelRange[0]`，`map/service.ts:28`），故**无运行时后果**，只是越级硬校验漏覆盖——幼龙同一面板跨 Lv1/5/7/11/13/14/17 七档。修复：补声明 + 测试断言「声明数 = Boss 数」。
- **P21-056 `boss_dragon_whelp` Lv1 区 TTK=22 偏难**：面板 `maxHp:180 / 物攻:35`（`config_bosses.ts:27-33`）挂 Lv1-5 区（`config_locations.ts:203-204`），是 246 条扫描的最差值（`fixed_20261110091942.md:51`），距阈值 30 仅 8 回合；测试玩家侧只算普攻，实际含技能后更紧。修复：降面板或给 Lv1 区换非 Boss 首遇。
- **P21-057 「tier 按施法者等级取」的 +68%~96% 技能放大无 TTK 回归**：`skill/service.ts:102-103 / :170` 使伤害系数从 0.50 涨到 0.98，而 `config_skills.ts` 玩家技能全部未声明 `coefficient`（`coefficient` 仅见于 2854 行之后的敌方段），故玩家技能伤害 100% 由 tier 表驱动；`balance-invariants.test.ts:176-184 / :194-197` 双方均只算普攻（注释「技能不计入」）→ 放大无正向确认，也无「战斗过扁」的反向下限。修复：加 tier 端点断言（tier1 与最高 tier 各一条含技能伤害的 TTK 用例）。

### 持久化契约

- **P21-058 迁移链缺少「必须 bump 版本戳」的契约校验**：`data/migrations/service.ts:143-146` 仅在迁移返回值自带新 `dataVersion` 时才推进游标，否则沿用旧值；全链结束后无人强制写入 `CURRENT_DATA_VERSION`，也无幂等约束。当前 `DATA_VERSION = 1`、`MIGRATIONS` 为空（`config/version.ts:33`、`migrations/index.ts:29`），属**潜伏**：注册一个忘记 bump 版本戳的迁移 → 每次启动重跑，非幂等迁移即逐次破坏数据。修复：`runMigrations` 末尾强制把 `dataVersion` 置为 `CURRENT_DATA_VERSION`，并加「迁移必须幂等」的单测口径。

---

## 潜在缺陷（当前不可达，登记不修）

| # | 位置 | 说明 |
|---|------|------|
| N1 | `effects/handlers/index.ts:28-55` | `thorn` 有枚举 / 中文名 / 图标 / 增益分类但未注册 handler，仅靠 `pipeline.ts:232-241` 旁路生效；`src/data` 无任何条目产出 `type:'thorn'`（`druid_thorns` 是直伤技能）。属已登记长线课题。 |
| N2 | `effects/pipeline.ts:90` | `Math.max(1, ...)` 抬零需 `rawDamage = 0`，玩家 / 敌人攻击力与技能系数经 P20-036 零数值闸后无 0 值来源。 |
| N3 | `effects/container.ts:127-131` | additive 满层用弱值覆盖强值且 `outcome` 仍报 `ignored`；全库除 `useEnemyAction.ts:968` 的 `replace` 外无 `stackStrategy` 配置。 |
| N4 | `effects/handler.ts:223` | `types` 中的 `attack` / `flee` 无消费方（`store.ts:597 / :602` 只取 `skipTurn` 与 `'skill'`），现网无「只禁 flee / 只禁 attack」的效果值（P20-N15 已覆盖）。 |
| N5 | `combat/resources/skillResource.ts:44 / :60` | `resourceType` 缺失对应系统时免费施放；数据侧无错配条目。 |
| N6 | `usePlayerItem.ts:257` | 物品击杀后重读 `currentTarget` 传给 `checkBossRevive`，死者已被换掉（对比 `usePlayerAction.ts:401`、`usePlayerSkill.ts:618` 用的是进入函数时捕获的 target）。`canRevive` 唯一写入点 `boss/engine.ts:198`，`src/data` 无 `revive` 机制条目 → 不可达。 |
| N7 | `pets/store.ts:328-331` | `importPetData` 直投存档 id，未过 `filterPetIdsByOwner`；`pets/service.ts:38-44` 未知 id 落到 `HUNTER_PETS[id]` 得 `undefined`，召唤窗渲染 `pet.name` 即崩。现网天赋 / 任务均为合法 id。 |

---

## 修复建议顺序

1. **第一批（两项 P1，先止卡死与谎报）**：P21-001（回合门禁第三态）→ P21-002（末击杀伤害归位）。两项都是单点守卫改动，回归面小、体感收益最大。
2. **第二批（结算与写入正确性）**：P21-003（proc 容器 `??=`）→ P21-004（减伤前移到护盾前，需与 P20-N14 的乘区一致性表同步更新）→ P21-022（玩家侧归零不谎报 + 给原因）→ P21-023（`skipTurn` 契约化，顺带成为第五个 `notifyRejectedAction` 调用点）→ P21-049（命中后钩子共享块）。
3. **第三批（职业资源与被动接线）**：P21-005 → P21-006 → P21-010 → P21-050 → P21-012 → P21-011（面板与结算同源，与 P21-012 同批可共用一次「入参合成函数」重构）。
4. **第四批（宠物与形态）**：P21-007 → P21-008（用户 TODO）→ P21-009 → P21-030 → P21-038 → P21-039 → P21-040。
5. **第五批（掉落与经济，含用户 TODO 第 1 行）**：P21-013 → P21-014 → P21-015 → P21-036 → P21-051。掉落三项应在同一次改动里收口为「取池时按当前等级 + 职业过滤」，避免区域池与 Boss inline drops 再次分叉。
6. **第六批（配置校验与标定，先落判据再调平）**：P21-016 → P21-017 → P21-018 → P21-019 → P21-020 → P21-043 → P21-046 → P21-048 → P21-055 → P21-056 → P21-057。
7. **第七批（持久化与落库口径）**：P21-021 → P21-025 → P21-026 → P21-027 → P21-028 → P21-052 → P21-053 → P21-054 → P21-058。
8. **第八批（展示层与渲染卫生）**：P21-024 → P21-029 → P21-031 → P21-032 → P21-033 → P21-034 → P21-035 → P21-037 → P21-041 → P21-042 → P21-044 → P21-045 → P21-047。

---

## 长线课题（非缺陷，勿在本轮处置）

商店价格曲线统一经济重平衡；后台表单字段级 schema 化（`FormField` 升级为可声明枚举 / 引用 / 单位的完整契约，P21-019 只是其中一步）；按来源分账的 `bonusStats`（替代当前 0 下限截断 + 可观测化）；`src/data` 无 `thorn` 与 10 种无数据 Boss 机制的「补数据 or 明确保留」决策；战斗日志**内存**数组的分段摘走（需同时给 P20-018 的 `lastSavedIndex` 换非下标坐标系，第七批遗留第 1 项，本轮经量化仍不处置）；结算面板 3 秒自动倒计时与战利品条数的关系（产品决策，第七批遗留第 2 项）。

---

## 本轮已核对且判定不成立的方向（供后续轮次省去重复工作）

| 编号 | 说明 |
|------|------|
| P21-N01 | Boss 异步召唤**不会**塌缩「已行动前缀」：`buildInitiativeOrder` 的 `prefixEnd = previousOrder.indexOf(previousUnitId)` 恒等于 `currentInitiativeIndex`（id 唯一、`previousUnitId` 由该索引取出），而「索引 ≤ 当前」正是本回合不再行动的不变量本身。末位 Boss 召唤后索引回绕为 0 时 `turnCount++` 已开启新一轮，全体重排再行动属正确语义，非双倍行动。 |
| P21-N02 | 召唤倍率钳制成立：`useBossMechanics.ts:172-193` 的 `allowedCount = min(count, MAX_ALIVE_BOSS_SUMMONS - 存活, 空格数)` 三重钳制，且失败分支（`:237-253`）回滚站位 / `enemyIds` / `summonedEnemyIds` 三项，不残留名额占用。 |
| P21-N03 | `useInitiative.ts` 的死亡 / 解散移除双向钳制与 P20-N01 一致，`singlePetTurn:407-425` 与 `singleEnemyTurn:489-509` 结构对称，无跳过或重复。 |
| P21-N04 | 被控 Boss 的机制不被误触发：`useInitiative.ts:533-544` 在阶段机制处理**之前**提前 `return`（P19-003 完整），冷却照常推进的口径与玩家侧对称。 |
| P21-N05 | `origin` 三口径齐备：exp/gold 折算、`useLootHandler.ts:259` 掉落守卫、`store.ts:194` `nativeEnemies` 击杀任务与驯服候选，P20-014 无漏消费点。 |
| P21-N06 | 敌方 AI 侧无新缺陷：`isDebuff` 标记确有写入（`useEnemyAction.ts:877-883`）、施法失败有 `enemyBasicAttack` 兜底（`:990`）、全场 AOE 复用单体结算（`:532` 天赋 / 资源 / 被动钩子同源）、宠物不闪避为刻意口径（`:609` 注释）、`soul_drain` 治疗量走 `effect.value` 权威且照常扣冷却（`enemy/store.ts:299-306`）、`damage_shield` 四处配置均带 `shieldAmount`。 |
| P21-N07 | 买卖与折现无套利：`calculatePrice` 买价 = `round(value×mult)`，卖价再乘 `RARITY_SELL_DISCOUNT`（`config/inventory.ts:26-43`，全档 <1），买→卖与买→满包折现（`useLootHandler.ts:168` 按 `value`）均亏损；回购价 = 出售价（`shop/store.ts:840`），卖后买回净值 0。 |
| P21-N08 | 任务无刷取循环：`quest/service.ts:131` 超额进度已 `Math.min` 钳制；重接仅允许 `abandoned`（`:250-252`），`turned_in` 不可重接；`explore` 类目标最大 target=12 而网格预置 4 格 `explored` 不报进度，可完成性不受影响。 |
| P21-N09 | 金币无负数 / 溢出：`toNonNegativeAmount` + `applyGoldChange` 的 `Math.max(0,…)`（`character/service.ts:275-276`）单源。 |
| P21-N10 | `useItem` 不会双弹 toast：背包侧 `useItemEffect.ts:51-202` 全程只返回 boolean、无 toast；战斗侧 `CombatPopup.vue:1074-1078` 仅在 `success === false` 时弹一条。第七批遗留第 8 项结案。（残留观察：`combatContext.ts:359-362` 未传 `logMessage:false`，`INVENTORY_ITEM_USED` 仍会 emit，若将来有监听器弹提示才会叠加。） |
| P21-N11 | Store 返回块裸属性转发的静态检查**可行且零告警**：`eslint.config.js` 非类型感知但无需类型信息——在 `files: ['src/modules/**/store.ts']` 下用 `no-restricted-syntax` 匹配 `ReturnStatement > ObjectExpression > Property > MemberExpression[object.name=/[sS]tore$/]` 与 `[property.name=value]` 两条 esquery。全库扫描预计新增命中 0（现有 20 处 `*Store.x` 命中均为函数 / computed 转发或落库快照）。第四批遗留结案。 |
| P21-N12 | 战斗日志面板无性能问题：`.combat-log` 是 `max-height:160px` 滚动窗（`CombatPopup.vue:1422`），渲染上限 300 条 + 折叠占位，computed 重算 O(300) 可忽略。第七批遗留第 4 项结案。 |
| P21-N13 | 面向玩家的英文枚举逐族审计已跑完：`EffectType`（第四批单源）、`ItemEffectType`（`EFFECT_DESCRIBERS` 覆盖全 7 值）、稀有度 / 六属性 / 站位 / 目标类型均有中文表；剩余仅 `item/descriptors.ts:107 / :150` 的脏配置兜底位与 class 名插值。宠物名 / 技能名 / 描述 / 形态名 / 姿态与指令日志均取自数据表中文名。第四批遗留结案，具体泄漏点另列为 P21-041。 |
| P21-N14 | 效果徽章「数值空串残留多余空格」不构成缺陷：仅 `CombatPopup.vue:71 / :157` 两处，且被 HTML 空白折叠吞掉。第四批遗留结案。 |
| P21-N15 | 天赋成长侧无缺口：`describeTalentEffects` 下一级取 `rank+1` 累计值与当前行同口径；`learn()` 无 in-flight 互斥但 `allocations` 在任何 `await` 前同步更新（P19-N26 一致）；`resetAllocatedStats` 全额退还（`costPerPoint = 1`）；`getExpToNextLevel` 已 `Math.round` 单源（P17-022）；满级 `Infinity` 语义闭环（P20-N31）。 |
| P21-N16 | 装备 / 套装侧无新缺口：部件全部 `itemId` 精确匹配且件数按槽位去重（`setService.ts:108-112`）；39 个 triggerId（13 去重）在 `SET_BONUS_EXECUTORS` 全有注册项；`grip` 由 subtype 单源派生（P19-018）；`ItemEffectType` 由 `SkillType \| 'stat'` 单源派生，无第五批同族分叉；`SET_PARTS` 195 件确实 seed 进 `config_equipment_items`，套装奖励实机可达。 |
| P21-N17 | 持久化既有收口未复现新缺陷：`saveCombatLogs` 浅拷贝无 reactive Proxy（`CombatLog` 全原始字段）；迁移失败不写版本戳（`migrations/service.ts:146-148 / :192-195`）；快照失败继续迁移（`:110-117`）；导入缺表逐表跳过（`importer.ts:540 / :545 / :570`）；`bulkPutIfPresent` 始终在调用方事务内；`mapStore.clearUIState()` 全库无生产调用点；旧版本备份导入已被 P20-012 拒绝。 |
| P21-N18 | `markZoneCompleted` 落库失败**不会**导致重复领通关奖励（探索侧 latch 防重）——但 latch 本身因此变成永久阻塞，另列为 P21-021。 |
| P21-N19 | 探索战斗入口无重复开战：`useGameActions.ts:205-228` 三条失败路径均收口 `pendingBattleCell`；控制台 `spawn` 战斗中拒绝（P20-N35）。控制台侧的新问题是「遮罩不开」（P21-029），不是重入。 |
| P21-N20 | 眩晕 / 冻结未进 `canAct` 仍不构成缺陷（P20-N15 + 第七批决策 3 裁定不变）；`silence` 只禁技能的门禁位与按钮集合对应关系无新增错位。 |
