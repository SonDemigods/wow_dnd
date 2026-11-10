# 当前待修复问题

> 最近批次：2026-11-09 第二十轮 以战斗为绝对核心的全量玩法逻辑深审，共 **36 项**（P1 3 项 / P2 16 项 / P3 17 项）
> 修复进度：**第一批（3 项 P1）已于 2026-11-10 归档**（见 [fixed_20261110091942.md](./fixed_20261110091942.md)）；**第二批「契约漂移与结算一致性」9 项 P2（P20-004 ~ 008 / 010 ~ 012 / 017）已于 2026-11-10 归档**（见 [fixed_20261110093840.md](./fixed_20261110093840.md)），**本文件剩余 24 项待修复**（P2 7 项 / P3 17 项）
> 本轮方法：**十组并行深审**（战斗回合调度与状态机 / 伤害管线与效果系统 / 玩家动作与职业资源 / 敌方 AI 与 Boss 机制 / 宠物与德鲁伊形态 / 角色属性与天赋成长 / 装备套装与物品 / 配置数值标定与引用完整性 / 战斗外围奖励经济循环 / 战斗展示层与入口）+ 主代理逐条回读源码复核
> 取证口径：**36 项中 P20-001 / 002 / 004~017 / 018 / 019 与 P20-028 已由主代理逐行回读源码 + 在 `src/data` 定位驱动配置条目确认**；P20-003（数值标定）的公式口径已核实并在第一批修复中经 246 条「区域 × 敌人」全量扫描回归（详见归档）；P20-020~027 / 029~035 为审查组给出、主代理抽样确认的展示层与卫生类问题
> 往轮定位：第十九轮 33 项已于 2026-11-09 全部清零并归档（见 [fixed_20261109103135.md](./fixed_20261109103135.md)），本文件不再保留其待修复条目
> 本轮主线：第十九轮解决的是「生命周期错位」与「配置变更后不可自愈」。本轮暴露的是**「契约漂移」与「玩法未接线」**——同一语义在两个调用点各说各话（资源 `source` 契约、命中门禁、护盾剩余量、站位分配器、治疗量口径、日志保存指针），以及**成建制的死配置**（德鲁伊形态技能池 id 全部悬空、10 种 Boss 机制无任何数据驱动、46 只小怪无 `skillPool`/`aiStrategy`、三套互相矛盾的装备校验全无用调用方）
> 归档目录：[doc/fixed/](./)

---

## 分类索引

| 类别 | 编号 | 项数 |
|------|------|------|
| 战斗核心正确性（状态机 / 竞态） | P20-018 / 019 / 020 | 3 |
| ~~契约漂移与结算一致性（资源来源 / 命中门禁 / 护盾 / 吸血 / 治疗）~~ | ~~P20-004 ~ 008 / 010 ~ 012 / 017~~ | 0（第二批已归档） |
| 玩法未接线（宠物 / Boss 召唤与阶段 / 敌方 AI） | P20-009 / 013 / 015 / 016 / 033 | 5 |
| 数值标定与遭遇可胜性 | P20-034 / 035 | 2 |
| 奖励结算口径（召唤物发奖 / 落库时机 / 满包） | P20-014 / 028 ~ 031 | 5 |
| 展示层数值与状态可读性 | P20-021 ~ 027 | 7 |
| 死 API / 死配置 / 校验器缺口 | P20-032 / 036 | 2 |
| **合计** | 余 P20-009 / 013 ~ 016 / 018 ~ 036 | **24** |
| ~~已修（第一批归档）~~ | ~~P20-001 / 002 / 003~~ | 0 |
| ~~已修（第二批归档）~~ | ~~P20-004 / 005 / 006 / 007 / 008 / 010 / 011 / 012 / 017~~ | 0 |

---

## P1（0 项）

> 本批原 3 项 P1 已于 2026-11-10 修复完成并归档：P20-001 目标锁尸体 / P20-002 德鲁伊形态整体未接线 / P20-003 遭遇可胜性数值。修复内容、验证数字与本批新增判据见 [fixed_20261110091942.md](./fixed_20261110091942.md)。
---

## P2（7 项）

> 本批原 16 项 P2 中的 9 项（P20-004 / 005 / 006 / 007 / 008 / 010 / 011 / 012 / 017，即「契约漂移与结算一致性」全类）已于 2026-11-10 修复完成并归档，修复内容与新增判据见 [fixed_20261110093840.md](./fixed_20261110093840.md)。以下 7 项为玩法接线（009 / 013 / 015 / 016）、奖励口径（014）与数值标定（034 / 035）。

### P20-009 宠物 `reset()` 硬编码 `warlock`：猎人解锁列表逐场丢失并被污染落库

- **位置**：[pets/store.ts#L163-L183](file:///d:/openSource/wow_dnd/src/modules/combat/pets/store.ts#L163-L183)、[pets/store.ts#L192-L197](file:///d:/openSource/wow_dnd/src/modules/combat/pets/store.ts#L192-L197)
- **表现**：

  ```ts
  function reset(): void {
    currentOwner.value = 'warlock';
    state.value = createInitialPetState('warlock');
    ...
  }
  ```

  而 `initialize` 仅在 `previousOwner === owner` 时恢复旧解锁列表。猎人链路：战斗结束 `reset()` → `currentOwner='warlock'`、解锁列表被换成术士默认 → 下一场 `initialize(level, log, 'hunter')` 判 `previousOwner !== owner` → **旧解锁不恢复**，只剩 `wolf`/`bear` + 天赋解锁。
- **可达性**：任何猎人宠物职业的战斗结束即触发；此窗口内任一 `persistCharacter` 会经 `exportPetData` 把**术士的默认解锁列表写入猎人存档**并固化。驯服所得宠物（`mob_boar` / `mob_raptor` → `boar`/`cat`）逐场丢失。
- **建议**：`reset()` 不改写 `currentOwner`（战斗级重置只清"本场态"，owner 属角色级，由 `initialize`/`resetForCharacter` 管）；`initialize` 改为无条件保留同 owner 的解锁列表、跨 owner 时按 owner 过滤而不是直接采用新 owner 的默认值。

### P20-013 Boss 召唤物无上限，且站位分配存在两套相反口径

- **位置**：[useBossMechanics.ts#L147-L171](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useBossMechanics.ts#L147-L171)、[useInitiative.ts#L46-L73](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L46-L73)
- **表现**：`summon_minions` 只校验 `count <= 0`，**无存活召唤物计数、无召唤上限**；槽位分配 `backAvailableCol ?? 0` 在 3×2 六格占满后回落到 `{row:'back', col:0}`——与 Boss 的固定位同格。而 `useInitiative` 的开战分配器在满位时是**不写入任何位置**，两处同名职责行为相反；`enemyPositions` 只增不删，死怪长期占格使冲突提前。
- **可达性**：`config_bosses.ts:452`（亡者领主 `summon_minions, intervalTurns:3, count:3, minionId:'mob_skeleton'`）、`:124`（亡灵骑士 `count:2`）。开战仅 Boss 占 `{back,0}`，第 1 轮召 3 只占满 front，第 2 轮 `backAvailableCol === undefined` → 与 Boss 同格（总计 7 单位 > 6 格）。
- **影响**：每 3 回合稳定 +3 敌，先攻序被无限稀释、玩家回合占比骤降；第 7 个单位起与 Boss 同格渲染重叠，且被判为 `back` 排而吃到 `BACK_ROW_DAMAGE_REDUCTION_PERCENT`（20%）物理减伤——**不该吃减伤的单位白拿减伤**。
- **建议**：① 抽 `assignEnemySlot(positions)` 单一函数供开战与召唤共用，无空位时显式落 `"overflow"`（不参与站位减伤，UI 换行渲染）；② 单位死亡/移除时删除其位置记录；③ 加 `MAX_ALIVE_SUMMONS` 与存活计数（死亡时回退），满位时放弃召唤并写日志。

### P20-014 胜利结算对机制召唤物全额发奖，并计入击杀类任务进度

- **位置**：[combat/store.ts 胜利分支](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts)（对 `state.enemies` 全量结算处）、[useBossMechanics.ts#L122-L140](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useBossMechanics.ts#L122-L140)
- **表现**：胜利时对 `state.enemies` 中**每个**敌人发经验/金币/掉落并逐个 `onEnemyKilled(e.dataId)`，机制召唤物与原生怪同等享受；召唤机制按 `intervalTurns` 无限重复、`pendingSummons` 无上限。召唤物 `dataId` 与区域野怪模板**同 id**，任务侧无从区分。
- **可达性**：`config_mobs.ts:65-71` `mob_skeleton` xp 20 / gold 8；`config_bosses.ts:124/452` 召 `mob_skeleton`；`config_quests.ts:181-197` `westfall_skeletons`（target 3）× `config_locations.ts:427` westfall `bosses` 含 `boss_undead_knight`；同族还有 `duskwood_skeletons` / `silverpine_skeletons` / `plaguelands_skeletons` / `felwood_demons`（`boss_demon_lord` 召 `mob_imp`）等。
- **影响**：① 拖延战术收益更高——Boss 战拖 15 回合即多 8 只骷髅 = +160 经验、+64 金、外加 8 次区域掉落 roll；② 击杀类任务可完全不打野生目标怪、只刷单场 Boss 召唤物完成，「探索换进度」语义被架空。
- **建议**：给 `EnemyInstance` 增加 `origin: 'native' | 'summon' | 'split'` 来源标记；胜利结算时召唤物跳过掉落（`lootPool` 置空）、xp/gold 按比例缩减或设单场总上限；`onEnemyKilled` 按 `origin === 'native'` 过滤，或明确文档化为设计意图并在任务面板说明。

### P20-015 Boss 阶段 `statMultipliers` 不回退，且回血跨阈值可重复触发同一阶段

- **位置**：[boss/engine.ts#L337-L357](file:///d:/openSource/wow_dnd/src/modules/boss/engine.ts#L337-L357)、[combat.ts#L359](file:///d:/openSource/wow_dnd/src/config/combat.ts#L359)
- **表现**：`applyPhaseStats` 首行 `if (!phase.statMultipliers) return;`——切到**无倍率的阶段**（即所有 Boss 的 `hpThreshold: 0` 基础阶段）时直接返回，上一阶段的属性倍率与狂暴补回**留在 `boss.base` 上**。倍率本身基于 `runtime.originalBaseStats` 快照重算（这点正确，无连乘污染），但"回退到基础阶段"这条路径根本没进函数。此外 `phaseIndex` 按当前血量比实时计算，回血跨回阈值会让同一阶段重复触发。
- **可达性**：`config_bosses.ts:271` 巨魔战王 `statMultipliers: { physicalAttack: 1.3 }` 挂在 0.4 阶段，`:258` maxHp 140；`BOSS_HALF_HEAL_CHANCE = 0.2` 半血治疗 + `regenerate` 技能可把血线从 39% 抬回 54%，跨回 0.4 阈值 → 阶段台词与`【阶段转换】`日志反复重播、`aiStrategy` 在 aggressive/balanced 抖动。
- **影响**："正常"阶段的 Boss 永久保留 1.3×物攻 + 狂暴倍率；玩家可用治疗反复消耗 Boss 阶段倍率，阶段机制从"递进难度"退化为"一次性永久增益"。
- **建议**：① `applyPhaseStats` 在 `!phase.statMultipliers` 时**按 `originalBaseStats` 还原四项基础属性**（只额外补回 enrage），不要提前 return；② `runtime.triggeredPhaseIndexes: Set<number>` 保证同一 `phaseIndex` 只触发一次转换日志与一次性效果。

### P20-016 Boss 范围/蓄力攻击不吃嘲讽、不结算宠物，「范围」语义只打玩家

- **位置**：[useEnemyAction.ts#L662-L692](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L662-L692)、[useEnemyAction.ts#L707-L735](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L707-L735)、对照 [useEnemyAction.ts#L516](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L516)、[:584](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L584)
- **表现**：单体普攻（`:516`）与单体技能（`:584`）都走 `selectEnemyAttackTarget`（内含 `taunt` 优先与 `hasActivePet` 判定），但 `aoeNextAttack`（`:662-692`）与 `charging`（`:707-735`）两条分支**直接 `applyEnemyDamageToPlayer`**，绕过目标选择器。
- **可达性**：`config_bosses.ts:96/185/333/393/486` 等 10+ 阶段配 `aoe_attack`（`intervalTurns:2~5`）；嘲讽来源为猎人/术士宠物技能（`hunterPets.ts` / `warlockPets.ts` 施加 `taunt`）。
- **影响**：宠物嘲讽在 Boss 最疼的一回合完全失效（保命手段精准失灵）；"范围攻击"实际只命中玩家且永不命中宠物，敌我 AOE 口径不对称（玩家 AOE 会打宠物）。
- **建议**：两条分支统一走目标选择器，并把"玩家方单位集合"抽象为 `getPlayerSideUnits()`（玩家 + 存活宠物），玩家侧与敌方侧 AOE 共用同一集合分摊。

### P20-034 敌方技能倍率与阶段倍率相乘无总上限：首领单发技能为其普攻 6 倍

- **位置**：[enemy/store.ts#L278-L280](file:///d:/openSource/wow_dnd/src/modules/enemy/store.ts#L278-L280)（`coefficient` 缺省 1）、[skill/service.ts#L146-L157](file:///d:/openSource/wow_dnd/src/modules/skill/service.ts#L146-L157)、[boss/engine.ts#L353-L356](file:///d:/openSource/wow_dnd/src/modules/boss/engine.ts#L353-L356)
- **表现**：敌人技能伤害 ≈ `attack × coefficient + value`（`coefficient` 缺省 1），而玩家同档技能只用 0.50~0.98 的 tier 系数；`applyPhaseStats` 又把 `magicAttack` 整体乘以阶段倍率，与技能 `coefficient` **叠乘无上限**。
- **可达性**：`config_skills.ts:2989 shadow_bolt`（`coefficient 1.3 / value 30`）被 `boss_lich`（`config_bosses.ts:135-154`）与 `boss_void_lord` 引用；`config_bosses.ts:485` 虚空领主「空间裂变」阶段 `magicAttack × 1.4`。Lv17 `mAtk` 98 → 阶段后 137 → `round(137×1.3+30)=209` → 减伤后约 147 = Lv17 玩家 HP 的 73%（单发）。
- **影响**：首领单发技能是其普攻的 6 倍量级，跨 3~6 倍；阶段切换后近乎秒杀，玩家没有任何反制窗口。
- **建议**：敌方技能系数收口到 0.35~0.55 区间，`value` 部分改按 `× (1 + 0.06(L-1))` 随等级缩放；对「阶段倍率 × 技能 coefficient」设总上限（如 2.0）并在 `validate.ts` 断言。

### P20-035 零冷却治疗技能 + 魅力同时放大治疗量与法力池：玩家永不濒死

- **位置**：[skill/service.ts#L150-L157](file:///d:/openSource/wow_dnd/src/modules/skill/service.ts#L150-L157)、[config_skills.ts#L448-L459](file:///d:/openSource/wow_dnd/src/data/config_skills.ts#L448-L459)、[config/character.ts#L114-L117](file:///d:/openSource/wow_dnd/src/config/character.ts#L114-L117)
- **表现**：技能等级 tier **只按 `unlockLevel` 取值**（不按当前角色等级），`paladin_holy_light` 为 `value 38 / cooldown 0 / mpCost 12 / statKey cha / unlockLevel 1` → 治疗量恒 `38 + cha × 0.30` 不随等级成长；而 `cha` 同时把 `maxMana` 每点 +2，即**同一个属性同时提高奶量与奶池**。
- **可达性**：Lv16 圣骑士 `cha≈55` → 治疗 ≈54/回合，`maxMana = 50 + 50×2 + 110 ≈ 240` → 可奶 20 发共 1080 治疗；同区敌人减伤后普攻仅 11~16/回合。
- **影响**：玩家永不濒死，战斗只能靠约 16/回合的输出拖满 14+ 回合（与 P20-003 的"打不死 Boss"叠加成**永不失败也永不结束**的空转局）；6 维中 `cha`/`wis` 对多数职业无有效输出收益，属性点预算实质退化为 3~4 维内卷。
- **建议**：治疗/伤害 tier 按 `max(unlockLevel, 当前等级)` 取；零冷却治疗技能补内置冷却 1；把 `cha` 的低系数改为可进位量级（或按 10 分制累加后统一取整，当前 `floor(wis×0.2 + cha×0.1)` 让 wis 需 5 点才 +1 治疗）。

---

## P3（17 项）

### P20-018 战斗日志 `forceAll` 全量重放，且每条写入后跑一次全表计数

- **位置**：[useCombatLog.ts#L86-L98](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatLog.ts#L86-L98)、[combat/db.ts#L39-L79](file:///d:/openSource/wow_dnd/src/modules/combat/db.ts#L39-L79)
- **表现**：`const start = forceAll ? 0 : lastSavedIndex` —— `endCombat` 的 `saveLogs(true)` 从 0 全量重放，本场已由 `endPlayerTurn`/`singleEnemyTurn` 增量落盘过的日志逐条重复 `put`；`saveCombatLog` 每条写入后都 `await this.pruneCombatLogs()`（内含 `count()`，满 5000 条后还要 `orderBy('timestamp').primaryKeys()` 全索引扫描）。
- **可达性**：每场战斗结束必达。→ 每场额外 N 次重复 put + 2N 次表计数；长战斗收尾明显卡顿。
- **建议**：`forceAll` 的真实语义是「补尾」而非「重放」，改为只保存 `[lastSavedIndex, n)`；`pruneCombatLogs` 每场战斗结束调用一次，移出单条写入路径。

### P20-019 跨战斗竞态：上一场日志任务的收尾用旧场长度回填新战斗的保存指针

- **位置**：[useCombatLog.ts#L86-L98](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatLog.ts#L86-L98)、[combat/store.ts#L388-L390](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L388-L390)
- **表现**：`tickAllEffects`/`singleEnemyTurn` 里 `endCombat(result)` **不 await** → `saveLogs(true)` 在 IndexedDB 排队；玩家关弹窗、走格、触发新战斗 → `startCombat` 已执行 `combatLogs = []` + `resetSaveIndex()` → 旧任务 `finally` 前执行 `lastSavedIndex = logs.length`（**旧场条数**）。
- **影响**：新战斗开场 N 条日志被判定"已保存"而永久不落库（回放/审计缺头）。窗口窄但机制确定。
- **建议**：`saveLogs` 携带创建时的 `combatId`，回填指针前比对 `state.combatId.value`；或 `resetSaveIndex()` 递增 `saveGeneration`，旧任务的回填按 generation 丢弃。

### P20-020 同回合双灭的胜负优先级两处相反，且玩家己方回合不判自身死亡（当前不可达）

- **位置**：[combat/store.ts#L469-L476](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L469-L476)、对照 [useInitiative.ts#L358-L388](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L358-L388)、[usePlayerAction.ts#L393-L398](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerAction.ts#L393-L398)
- **表现**：起手检查是 `victory` 在前（`enemies.every(hp<=0)`）→ `defeat` 在后；回合内三处一律 `defeat` 优先。玩家行动链（attack/skill/item）**完全没有 `ctx.character.hp` 判定**，玩家在己方回合被打到 0 只能等敌方回合才判负。
- **可达性**：**当前不可达**——玩家在己方回合掉血的唯一入口是 `applyBossCounterMechanics` 的 `reflect_damage` / `counter_stance`，而 `src/data/config_bosses.ts` 全部阶段只配了 `enrage / damage_shield / aoe_attack / summon_minions / stun_player / debuff_aura` 六种机制（与 P19-N04 同类）。属口径缺口。
- **建议**：胜负判定收为单一 `resolveCombatOutcome()`（固定 `defeat` 优先），起手与回合内各路径共用；玩家行动链成功分支末尾补 `ctx.character.hp <= 0 → endCombat('defeat')`。

### P20-021 宠物造成的伤害完全无飘字与归因，宠物输出不可见

- **位置**：[usePetAction.ts#L396-L403](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L396-L403)、[useCombatAnimations.ts#L375-L378](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatAnimations.ts#L375-L378)
- **表现**：宠物非暴击不发任何伤害事件；暴击发的 `COMBAT_CRITICAL_HIT` 缺 `enemyId`，`onCritHit` 遇 `shakeTarget === 'enemy' && !enemyId` 只闪屏即 `return`；`applyCombatDamageEffects` 仅在玩家 `doAction/doSkill` 路径调用。
- **可达性**：猎人/术士召唤宠物 → 宠物回合自动攻击 → 敌人血条自己下降，无任何飘字与归因提示。
- **建议**：宠物命中/暴击统一发 `COMBAT_DEAL_DAMAGE`（补 `enemyId`），特效层按 `actorType === 'pet'` 渲染到该敌人；宠物承伤侧给 `PetHpBar` 补飘字。与 P17-025/P18-025 为普攻建立的飘字口径拉平。

### P20-022 AOE 零伤害命中仍飘「-0」并放特效

- **位置**：[usePlayerSkill.ts#L324](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerSkill.ts#L324)、[L340](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerSkill.ts#L340)、[useCombatAnimations.ts#L326-L339](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatAnimations.ts#L326-L339)
- **表现**：AOE 的 `aoeHits.push` 在 `if (actualAoeDamage > 0)` **之外**，特效层对每个 hit 也无 `damage > 0` 守卫；而单发分支（`:340`）反而有守卫——两条路径口径相反。
- **可达性**：Boss 机制置 `runtime.invulnerable` 或护盾未击破 → 法师 AOE 施放 → 全体敌人飘「-0」；站位减伤 floor 到 0 同理。
- **建议**：`aoeHits` 仅 push `damage > 0` 的命中，或特效层按 `hit.damage > 0` 才出飘字（与单发分支同口径），归零时改出「免疫/吸收」类提示（见 P20-024）。

### P20-023 敌人效果徽章名走组件私有表，标记型效果渲染成「taunt -0」

- **位置**：[CombatPopup.vue#L71](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L71) + `:739-744`、[useCombatUiHelpers.ts#L126-L131](file:///d:/openSource/wow_dnd/src/composables/useCombatUiHelpers.ts#L126-L131)、[effect-type.ts#L59-L62](file:///d:/openSource/wow_dnd/src/modules/combat/effects/effect-type.ts#L59-L62)
- **表现**：敌人徽章名用组件内私有 `effectLabels` 表（缺 `taunt`）→ 直接显示英文 key；`taunt` 归减益且 `value: 0`，`formatEffectValue` 强加负号 → 渲染成 `taunt -0 2回合`。宠物状态条走 `getEffectTypeName` 显示「嘲讽」——**同一效果两处不一致**。
- **可达性**：召唤带嘲讽技能的宠物（虚空行者/猎人熊）→ 宠物施放嘲讽 → 敌人卡出现 `taunt -0`。P19-015 只收口了「分类」，名称表仍分叉。
- **建议**：徽章名统一用 `getEffectTypeName`（删组件私有表）；`formatEffectValue` 对 `value === 0` 返回空串（标记型效果不显示数值）。

### P20-024 站位减伤与 Boss 无敌/护盾在 UI 上零表达，玩家无法解释伤害突变

- **位置**：[useCombatState.ts#L236-L243](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatState.ts#L236-L243)、[useBossMechanics.ts#L450-L479](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useBossMechanics.ts#L450-L479)、[CombatPopup.vue#L41-L86](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L41-L86)
- **表现**：① 站位减伤（`BACK_ROW_DAMAGE_REDUCTION_PERCENT = 20`）既无日志也无 UI 标识，网格渲染两行却无「前排/后排」标签；② Boss 的 `runtime.invulnerable` / `runtime.shield` 不进效果容器，敌人卡无状态徽章，伤害归零时特效层整段跳过（无飘字、无震动、无闪白），只剩一行系统日志，日志正文还写「造成 0 点伤害」。
- **可达性**：3 敌战斗直点后排敌人普攻 → 伤害低于同属性预期且无说明；Boss 进入无敌阶段 → 点攻击 → 画面零反馈。
- **建议**：敌人卡标注前/后排；`applyPositionRules` 生效时写系统日志或在飘字后缀标「前排阻挡」；无敌/护盾以只读状态徽章渲染，归零时出「免疫 / 吸收 N」飘字，日志不再输出 0 点伤害句式。

### P20-025 玩家行动被拒的四类原因 UI 全部丢弃，沉默不禁技能按钮

- **位置**：[CombatPopup.vue#L809-L812](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L809-L812)、`:847-850`、`:930-933`、[combat/store.ts#L552-L556](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L552-L556)
- **表现**：`playerAction` 的拒绝文案（`你被沉默了…` / `正在执行行动中…` / `没有可攻击的目标`）被 UI 整段丢弃，既不 toast 也不写日志；`canAct` 集合不含沉默判定 → 4 个技能按钮全部可点。
- **可达性**：`silence` 现网仅 `warlock_unstable_affliction`（`config_skills.ts:1202`）→ 玩家被沉默后技能按钮全亮、点击零反馈需反复点。与 `CombatPopup.vue:717-735`（P15-991/P18-009 已确立「失败必 toast」）口径相反。
- **建议**：`canAct` 纳入 `getDisabledActions` 的 `skill` 位；`!result.success` 统一 `useToast().show(result.message)`。

### P20-026 战斗日志无容量上限，且列表 key 掺索引导致每次新增整表重建

- **位置**：[useCombatLog.ts#L59](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatLog.ts#L59)、[CombatPopup.vue#L156](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L156) + `:477-481`
- **表现**：`addCombatLog` 只 `push`，无条数/回合上限，响应式数组、DOM 节点与 IndexedDB 逐条无界增长；`v-for` 的 key 掺入索引 `i`，倒序列表每新增一条全部 key 变化 → O(N) 整表节点重建。
- **可达性**：找高防敌人或反复点「跳过」（`doSkip` 无次数限制）挂几百回合。日志面板仅 CSS `max-height:160px` 滚动，无截断策略。
- **建议**：`addCombatLog` 环形裁剪（如保留最近 300 条 + 「更早日志已折叠」占位，注意与 P20-018 的落库范围保持"落全量、显示裁剪"分离）；key 改用 `battleLogId`。

### P20-027 胜利结算面板不含战利品，且 3 秒自动关闭后无处回看本局掉落

- **位置**：[CombatPopup.vue#L226-L229](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L226-L229)、[useLootHandler.ts#L128-L136](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useLootHandler.ts#L128-L136)、[useCombatAutoClose.ts#L70-L89](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatAutoClose.ts#L70-L89)
- **表现**：结算面板只有经验与金币；掉落唯一出口是战斗日志一行，而结果遮罩 + 3 秒自动关闭会直接卸载弹窗。
- **影响**：玩家不知道掉了什么；配合 P20-030（满包蒸发）时更无从察觉损失。
- **建议**：结算面板增「战利品」条目列表（结算时缓存本局 `addItemToInventory` 结果），背包满导致写入失败的条目标红。

### P20-028 探索即时结算格先发放奖励、后落库 `explored`，同一格奖励可二次获取

- **位置**：[exploration/store.ts#L700](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L700)、[exploration/store.ts#L750](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L750)
- **表现**：`dispatchCellEvent(cell.type, …)` 在 700 行已完成 `gainGold/gainExp/addItem`，`persistState()` 到 750 才执行。写库失败 → 重载后该格 `explored = false`，奖励可再领一次。
- **可达性**：宝箱 / 草药 / 祭坛 / 陷阱 / 营地五类即时结算格。属 P19-024 同族缺口但未覆盖探索侧，与项目既定「**先落库成功再发奖**」口径相反。
- **建议**：instantSettle 路径改为「先 `await safeSaveState()` 成功，再 `dispatchCellEvent`」；失败则回滚 `explored` 并给中文提示（与 P19-024 的 `markZoneCompleted` 同法）。

### P20-029 区域解锁「内存先改、落库 fire-and-forget」，失败不回滚也不提示

- **位置**：[map/store.ts#L383-L391](file:///d:/openSource/wow_dnd/src/modules/map/store.ts#L383-L391)、[quest/store.ts#L602-L613](file:///d:/openSource/wow_dnd/src/modules/quest/store.ts#L602-L613)
- **表现**：`unlockNextTierZones` 立即写 `unlockedZones` + 解锁日志，落库用 `void safeSaveState()`，失败仅 `errorReporter`。
- **影响**：重载后解锁静默回退，但冒险日志已宣称解锁，玩家被硬阻断在下一区域入口。`markZoneCompleted` 已在 P19-024 收口，这个写入点被漏掉。
- **建议**：与 `markZoneCompleted` 同口径：`const saved = await safeSaveState(); if (!saved) { 回退 unlockedZones + 撤回日志 + 中文提示 }`。

### P20-030 战斗掉落在满包时永久蒸发，且仍写「获得物品 X x0！」日志

- **位置**：[useLootHandler.ts#L113-L144](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useLootHandler.ts#L113-L144)
- **表现**：`addItem` 返回实际入包量，满包返回 0 → 仅一条 `INVENTORY_FULL` toast，物品**永久消失无补偿**；同段 135/142 行仍用 `actualAmount` 写「获得物品 X x0！」的战斗日志与冒险日志。
- **可达性**：背包 60 格写满 → Boss 战胜利 → `drops` 中 `rune_carved_sword`（`config_bosses.ts:130`，dropRate 0.15）。四类写入入口口径不一致：探索宝箱有折现兜底（`events.ts` treasure 分支）、商店按比例退款（`shop/store.ts:447-470`）、任务奖励只翻状态、**战斗掉落直接蒸发**。
- **影响**：稀有 Boss 件一旦撞满包不可追回，且日志谎报「获得物品」。
- **建议**：战斗稀有掉落写不下的部分转「临时寄存 / 折现」兜底（与探索宝箱同法）；`actualAmount === 0` 时不落「获得物品」日志，改落「背包已满，掉落遗失」并计入 P20-027 的战利品面板标红。

### P20-031 隐藏房间双倍奖励部分入包时静默缩水，连 `INVENTORY_FULL` 都不发

- **位置**：[exploration/events.ts#L210-L240](file:///d:/openSource/wow_dnd/src/modules/exploration/events.ts#L210-L240)
- **表现**：兜底只在 `actualAmount === 0` 时触发。背包仅剩 1 格而掉率为不可堆叠装备时，`addItem` 返回 1 → 既不折现兜底、也不发 `INVENTORY_FULL`（该事件仅 `useLootHandler` 发）。
- **可达性**：隐藏房间双倍奖励（`quantity = 2`，P19-022 修复后新生效的玩法）撞背包边界。
- **影响**：双倍奖励静默缩水，玩家无从感知；与 P6-103「兜底折现」口径不一致。
- **建议**：判定条件改 `actualAmount < quantity`，差额走同一折现兜底并补发 `INVENTORY_FULL`。

### P20-032 三套「能否装备」校验并行且结论互相矛盾，四组死 API / 死配置字段

- **位置**：[slotRegistry.ts#L277-L310](file:///d:/openSource/wow_dnd/src/modules/equipment/slotRegistry.ts#L277-L310)、[equipment/service.ts#L145-L168](file:///d:/openSource/wow_dnd/src/modules/equipment/service.ts#L145-L168)、[useEquipmentOps.ts#L296-L306](file:///d:/openSource/wow_dnd/src/modules/equipment/composables/useEquipmentOps.ts#L296-L306)、[equipment/db.ts#L178-L182](file:///d:/openSource/wow_dnd/src/modules/equipment/db.ts#L178-L182)、[descriptors.ts#L144-L180](file:///d:/openSource/wow_dnd/src/modules/item/descriptors.ts#L144-L180)、[combat/store.ts#L801](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L801)
- **表现**（四个同族卫生问题，一并处置）：
  1. **三套装备校验互相矛盾且全部无用**：`slotRegistry.canEquip` 仅被同文件 `getAvailableSlots` 使用，而 `getAvailableSlots` / `getOccupiedSlots` 全库零调用方；`service.canEquipItem` 仅被 `useEquipmentOps.canEquip` 使用，后者经 store 导出后组件层零引用。真实穿装链路是 `InventoryPopup.vue:513-535`（`template.slots` + `isSlotLocked` 自实现）+ `equipItem` 内部门控。其中 `service.ts:163-165` 的「所有可用槽位已被占用 → `canEquip:false`」与 `equipItem` 的**替换式穿装语义相反**——一旦被 UI 接入即禁止换装（P15-217 注释已承认两套 API 结论相反）。
  2. **`EquipmentItem.occupies` 只写不读**：读侧 `mapTemplateToEquipmentItem` 仍保留「DB 列优先 + `SUBTYPE_OCCUPIES` 兜底」，但运行时占用判定实际走 `isSlotLockedByTwoHanded`（读 `grip`）。后台把 `occupies` 写成错误值不报错也不生效——"看起来可配、实际是死字段"的陷阱，而 P19-018 关于 `grip` 的一致性解释反而掩盖了它。
  3. **`describeItem` 零生产调用方**：组件层只 import `describeEffect` 自行拼文案；`describeItem` 内部还把 `classRestriction.join('、')`、`setId` 原样输出为英文内部键（`warrior` / `warrior_t1`），一旦被接入玩家会看到内部 ID。
  4. **`advanceTurn` 原样导出为 store 公共 API**：它只推进 `currentInitiativeIndex` / `turnCount`，不含效果 tick、冷却推进、回合派发与控制门控。当前全库零调用点，但任何接线都会造成"回合数涨了但没人行动、DOT 与冷却漏推进"。
- **建议**：① 删除无调用方的 `slotRegistry.canEquip` / `getAvailableSlots` / `getOccupiedSlots` 与 `useEquipmentOps.canEquip`，或改造为「按目标槽位 + 允许替换」的**唯一**校验并被 `InventoryPopup` 复用；② `occupies` 与 `grip` 一样由 `SUBTYPE_OCCUPIES` 强制派生（或直接删字段）；③ 删 `describeItem` 与 `describable` 占位链路，或把职业名/套装名翻译后接入并让 UI 复用；④ `advanceTurn` 从 store return 中移除（内部专用），确需外部推进则导出 `advanceToNextUnit`。

### P20-033 敌方治疗量忽略技能配置值、敌方「全场」技能只打单体

- **位置**：[enemy/store.ts#L283-L288](file:///d:/openSource/wow_dnd/src/modules/enemy/store.ts#L283-L288)、[useEnemyAction.ts#L584-L636](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L584-L636)、[combat.ts#L253](file:///d:/openSource/wow_dnd/src/config/combat.ts#L253)
- **表现**：① 敌方治疗量恒为 `maxHp × ENEMY_HEAL_HP_RATIO(0.15)`，**完全忽略技能配置的 `effect.value`**；`type:'health_restore'` 的技能不产生任何伤害。② 敌方技能按 `damageType` 走单体结算，既不识别 `targetType:'all_enemies'`，也不吃 `ENEMY_AOE_DAMAGE_MULTIPLIER(0.8)`。
- **可达性**：`config_skills.ts:3068 soul_drain`（`value 25`、文案「吸取目标生命力并转化为自身生命」）被 `config_bosses.ts:122/152/271/450/481` 引用 → 虚空领主 Lv20 一次 `soul_drain` **回 99 HP 而对玩家造成 0 伤害**，配置值 25 形同虚设，"被吸取"完全读不到；`dragon_breath`(`:2857`) / `frost_breath`(`:2913`) / `blizzard`(`:2926`) / `giant_stomp`(`:3012`) / `inferno`(`:3103`) / `rock_barrage`(`:3118`) / `plague_cloud`(`:3133`) / `tidal_wave`(`:3042`) 等 10 条 `targetType:'all_enemies'` 全部只打单体。
- **影响**：技能文案与实现不符；技能版 AOE 无 0.8 惩罚（比 `aoe_attack` 机制更"疼"的名义值）却只打单体、不打宠物，与 P20-016 同根。
- **建议**：治疗量取 `effect.value` 与 maxHp 比例中的确定一项并在配置注释与 `validate.ts` 固化口径；`soul_drain` 类拆为「对目标伤害 + 自疗」两段效果；敌方侧按 `targetType` 分流，`all_enemies` 时对玩家方单位集合各结算一次并乘 AOE 倍率（与 P20-016 共用 `getPlayerSideUnits()`）。

### P20-036 12 个 DEV 校验全为引用/顺序校验，零数值不变量

- **位置**：[data/validate.ts](file:///d:/openSource/wow_dnd/src/data/validate.ts)（`:35 / :86 / :130 / :183 / :225 / :270 / :320 / :439 / :472 / :513 / :569 / :660`）
- **表现**：现有校验覆盖套装、职业技能、Boss `skillPool`、天赋、任务地点等**引用与顺序**类不变量；P20-003 / 013 / 015 / 033 / 034 / 035 全都没有任何自动回归，同类数值缺陷会反复复发（第十七、十八轮已各修过一批调平问题）。另有 10 种 Boss 机制（`charge_attack / split / arena_hazard / steal_buff / healing_zone / invulnerable / revive / reflect_damage / counter_stance / summon_elite`）与 `BOSS_ELITE_STAT_MULTIPLIER` / `BOSS_REVIVE_HP_RATIO` / `BOSS_CHARGE_ATTACK_MULTIPLIER` 三常量**零数据驱动**，回归测试覆盖不到；46 只小怪**一律没有 `skillPool` 与 `aiStrategy`**（`config_mobs.ts` 检索零命中），全部落到 `balanced` 回退，敌方技能系统与策略差异在 100% 小怪战斗中为空转。
- **建议**：新增 `validateNumericBands`（DEV 块，运行时零开销）断言：① 区域 `levelRange` vs 敌人基准 HP/伤害的 TTK 区间；② Boss 基准等级不得越出所在区域 `levelRange`；③ `collect` 任务目标量 vs 目标物掉落率的可完成期望；④ 阶段倍率 × 技能 coefficient 总上限；⑤ `dangerLevel ≥ 危险` 的小怪必须有 `skillPool`。并给 10 种无数据机制补最小验证配置或后台模板，使其消费方可被测试覆盖（或按「设计保留」显式记录）。

---

## 修复建议顺序

1. ~~**第一批（三项 P1）**：P20-001（目标锁尸体）/ P20-002（德鲁伊形态：接线 + 数据 + 回退对称 + 存档污染，原列第三批）/ P20-003（遭遇可胜性：随机项派生 + damage 降权 + 护盾上限 + Boss 越级校验，原列第四批）~~ **已于 2026-11-10 完成并归档**
2. ~~**第二批（资源与结算契约收口，收益面最大）**：P20-004 → P20-005 → P20-006 → P20-007（四条同源，统一 `grant` / `generate` 契约后一次修完）→ P20-011（`damage` 契约）→ P20-012（命中门禁，依赖 011）→ P20-010（护盾剩余量）→ P20-017（治疗量单源，含套装 `heal_bonus`）→ P20-008（`cha` 门禁）。沿用第一批新增判据：**契约枚举必须逐值比对「下发方」与「守卫方」的放行集合**。~~ **已于 2026-11-10 完成并归档**（9 项一次修完，实际落地顺序与计划一致；新增判据见归档「本批新增的审查判据」5 条）
3. **第三批（玩法接线）**：P20-009（宠物 owner）→ P20-013（召唤上限 + 站位单源）→ P20-015（阶段回退）→ P20-016 + P20-033（玩家方单位集合单源）→ P20-032（死 API 清理）
4. **第四批（数值标定，先落地校验器再调平）**：P20-036（补齐 `validateNumericBands`；第一批已落地的 `validateBossLevelRanges` / `validateBossMechanicCombos` / `balance-invariants` 三条可直接复用扩展）→ P20-034 → P20-035；顺带收口第一批遗留的「5 个散布型 Boss 补 `baseLevel`」「`boss_dragon_whelp` Lv1 区 TTK=22 偏难」
5. **第五批（奖励口径与展示层）**：P20-014 → P20-018（日志全量重放）→ P20-019（跨场指针竞态）→ P20-020（胜负判定单源化，顺带为未来反伤/反击机制解锁安全）→ P20-028 → P20-029 → P20-030 → P20-031 → P20-021 → P20-022 → P20-023 → P20-024 → P20-025 → P20-026 → P20-027

长线课题（非缺陷，勿在本轮处置）：商店价格曲线统一经济重平衡；后台表单字段级 schema 化（`FormField` 升级为可声明枚举/引用/单位的完整契约）；按来源分账的 `bonusStats`（替代当前 0 下限截断 + 可观测化）；`src/data` 无 `thorn` 与 10 种无数据 Boss 机制的"补数据 or 明确保留"决策。

---

## 本轮已核对且判定不成立的方向（供后续轮次省去重复工作）

| 编号 | 说明 |
|------|------|
| P20-N01 | 死亡单位移除后的先攻索引钳制不漏行动也不重复行动：`useInitiative.ts:493-502`（敌人）与 `:408-416`（宠物）的 `removedIndex <= currentIndex` 递减配合 `advanceTurn` 的 `+1` 恰好落在顺延单位上；取模回绕后每个周期覆盖全部单位各一次，无双倍行动。 |
| P20-N02 | `buildInitiativeOrder` 的 `previousOrder[currentInitiativeIndex]`（`useInitiative.ts:122`）恒在界内：唯一整体替换点的 index 与其同批写入，两处死亡移除都有双向钳制。「索引越界 → 前缀不变量崩塌」不成立。 |
| P20-N03 | 重建/重排不造成 tick 重复或漏判：`resortPendingInitiative` 只排 `currentIndex+1` 之后的后缀，`buildInitiativeOrder` 的新 index 必为 `actedPrefix.length-1`；冷却推进与 DOT 结算各自恰好每回合一次。 |
| P20-N04 | `endCombat` 重入门禁成立：`state='ended'` 在首个 `await` 前同步落定，三结局互斥、`cleanup()` 后统一回填，`catch`/`finally` 不重复发奖；`playerAction/skipTurn/summonPet/dismissPet` 共用 `playerActing`，门禁字段均在 `await` 前置位（符合 P19 判据②）。 |
| P20-N05 | `INITIATIVE_DEFAULT_SPEED` 兜底永不命中（`enemy/service.ts:63-70` 构造 `stats` 时 `dex` 恒有值）；它与 `createEnemyEffectContext` 的 `?? 0` 虽是两套兜底，但当前无可观察差异。 |
| P20-N06 | 「宠物先攻不吃 `getSpeedMod`」与「宠物回合无控制门控」同根因（宠物无效果容器、全库无路径给宠物挂 speed/控制），属口径缺口，与 P19-N07 一致。 |
| P20-N07 | `endCombat` 的空敌人分支（`store.ts:129`）不可达：`startCombat` 已拒绝空列表且全库仅 `cleanup()` 调 `deleteEnemy`，仅作 P14-003 防御兜底。 |
| P20-N08 | 施放链无口径分叉：`hasEnoughSkillResource` / `consumeSkillResourceBySystems` / `canCastSkill` / `castSkill` 的 MP 与专属资源扣除同为 `ceil(cost×(1-r))` 单源；`setSkillResourceChecker` 成对出现在 `try/finally`，异常路径亦复位。 |
| P20-N09 | 冷却推进与回滚无缺口：冷却在 `castSkill` 成功路径末尾单次写入（N+1 与 `tickCooldowns` 自洽）；`targetType:'self'` 失败分支不重复推进（P3-179 已明确「已消耗即惩罚」）；`isOnCooldown` 兜底分支因 `canCastSkill` 同源先行返回而不可达。 |
| P20-N10 | 终结技「全部消耗」与上限钳制成立：先校验 `≥1` 再整池 `consume`，副资源无残留；`allowFlatGenerate` 已排除生成器/终结技，杜绝双重产出；`reset()` 同时复位 `_value` 与 `_maxValue`，天赋 `addMaxBonus` 不跨场累加。 |
| P20-N11 | `probability` / `condition` 安全降级成立：`probability === undefined \|\| >= 1` 放行、`< 1` 走 `rng.bool`，配置实测落在 0.15~0.30 无越界；`evaluateCondition` 对 `target_hp` 缺 `targetId` 或目标消失返回 `false`（不误触发），三条伤害路径均传 `target.id`。 |
| P20-N12 | `defaultRng` 五方法均为 `Math.random()` 属性访问，`vi.spyOn` 生效。 |
| P20-N13 | 物品管线口径正确：消耗品「先消耗后生效」+ 失败即 `return`（P15-001）；装备副本 `index>=0` 拒绝、装备来源 `index=-1` 不消耗（P15-302）；伤害型物品与技能共用 `processDamagePipeline` + 站位减伤 + Boss 防御。 |
| P20-N14 | 乘区顺序五路仍一致（普攻/单体/AOE/物品/宠物/敌方均为「管线 → 天赋形态合区 → 暴击 → 站位 → Boss 防御」），暴击统一作用于**护盾吸收后**的余量，敌我同口径；AOE 惩罚都在管线前作用于基础值，对称。 |
| P20-N15 | 控制门控齐备：玩家 `skipTurn` + `types.includes('skill')`，敌方沉默清空技能池回退普攻；`stun/freeze` 三禁、`silence` 只禁技能；`taunt` 方向与 P19-N10 一致。玩家回合不会在被控态呈现按钮（回合开始即自动结束回合，P15-015）。 |
| P20-N16 | 词条单位无混用：`attackMod`/`defenseMod`/`speedMod` 按「百分点/平坦值」解释 `value`，与配置实取（15/20/25/30）一致；`stat_modifier` 侧统一 0~1 小数，与 `healBonus`（百分点）之间由 `HEAL_BONUS_DIVISOR=100` 显式换算。 |
| P20-N17 | 「套装 `percent_stat` / `resource` 无归属方」当前不可达（`config_set_definitions.ts` 39 个 trigger 全为 `kind:'trigger'` + `kind:'stat'`），且已有 `reportUnownedSetBonusKind` 双向上报；`activeTiers` 前缀假设被所有消费方遵守。 |
| P20-N18 | 战斗侧属性出口唯一：`ctx.character.attributes = computeAttributes(effectiveStats)`，普攻/技能/物品/宠物/敌方命中闪避/先攻/逃跑全部同源，**未发现任何绕过 `computeEffectiveStats` 直读 `character.stats` 的战斗路径**。 |
| P20-N19 | 坐骑层加/扣对称（三处扣除一律取快照 `mountBonusApplied` 且无条件 recalc，不受 P20-008 影响）；`reconcileCharacterBonusStats` 只做内存↔DB 对齐，不会吞天赋/药剂/坐骑加成；`bonusStats` 上界 999 仍不可达。 |
| P20-N20 | 天赋点预算自洽：20 级 22 点、`maxPointsPerTalent=2`、`rowUnlockRequirements` 与「单列点满 11 点、终极需全树 15 点」互不矛盾；`canUnlearn` 前置/降层双检覆盖 P8-012/P10-004；`learn/unlearn` 在 `await` 前同步改 `allocations`。 |
| P20-N21 | 宠物侧核心口径成立：伤害类型按职业分流、攻强继承取对属性、暴走走 `resolveCritMultiplier`、天赋宠物倍率有独立上限未见重复计入；嘲讽挂载方向与消费链一致；`resetForCharacter` / `importPetData` 符合 P19-007 两级口径。 |
| P20-N22 | AI 决策与实际施放同源：`getAvailableSkills` 过滤即 `useSkill` 可用集；策略优先级「治疗 > 增益 > 攻击 > 防御」互斥成立（沿用 P8-004）；单 Boss 回合恒 1 次行动；无可用技能时普攻兜底必有目标；无 `enemyHasBuff` 空转（现网敌方 buff 技能恰为 `attack_up/defense_up/shield` 三类，门控暂不漏，但已记为口径风险）。 |
| P20-N23 | Boss 模板/实例隔离成立：`createBossInstance` 深拷贝 `phases`，`initBossFeatures` 每次 `clear` 两个 Map，`runtime` 全新；阶段倍率基于 `originalBaseStats` 快照重算，无连乘污染（P20-015 是"不回退"，不是"会累积"）。 |
| P20-N24 | 「Boss 双层护盾被无敌阶段白吃」不可达：`pipeline.ts:156-159` 已消费容器盾，`useBossMechanics` 随后才按 `runtime.invulnerable/shield` 归零；「同一 Boss 同时配 `damage_shield` 机制 + `ice_shield` 技能」未证实，只算两层吸收并存的口径缺口。 |
| P20-N25 | 驱散计数当前等价正确：唯一两处 `stackStrategy:'replace'` 使每类型恒单例，`usePetAction` 按类型整类移除 +1 计数无偏差；启用 `additive/independent` 叠层后才会成为缺陷（当前不可达）。 |
| P20-N26 | 「通关判定早于 Boss 结算」为设计保留：`allCellsExplored` 在 Boss 格前置 `explored=true` 时即成立，但 P15-612 已按 FR-EXP-010 明确为「击败 Boss **或** 全格探索」OR 语义。 |
| P20-N27 | 存活召唤物不会被漏结算：全部胜利入口均为 `every(hp <= 0)`；`handleLoot` 仅在 `endCombat` 胜利分支调用，逐杀路径只触发 `onKill` 不掉落。 |
| P20-N28 | `claimReward` 无重复领取：`_updateAndPersistInstance` 在 `await` 前同步 `Map.set` 翻状态（符合 P19 判据②），且奖励已在完成时发放；`claimReward` 未纳入 `_runExclusive` 但无窗口。 |
| P20-N29 | 收集类任务目标物无新缺口：10 条 collect 任务目标物均为 lv1~7 的 consumable/material，`isItemInAreaWindow` 对非装备按 `maxLevel+2` 设上限，对照 10 个板面区域 `levelRange` 全部命中（数量层面的可完成性另列为 P20-036 校验缺口，不是掉落池悬空）。 |
| P20-N30 | 战斗中打开商店/任务板不可达（入口为走到对应格触发，与战斗格互斥，另有 `isInCombat` 兜底）；`COMBAT_END` 监听未 await 也无竞态（`pendingBattleCell` 到 `onBattleResult` 末尾才清，期间 `movePlayer` 直接 return false）。 |
| P20-N31 | 满级语义闭环：`expToNextLevel = Infinity` 与 `applyExpGain` 的 `newLevel < MAX_LEVEL` 短路，`expPercentage` 归 0，无除零/溢出。 |
| P20-N32 | 战斗展示层无二次计算：普攻与 AOE 的事件/日志/返回值均用防御后 `actualDamage`；血条与资源条均有 `max <= 0` 与 0~100 夹取，无负数/NaN；玩家护盾吸收有 `shieldTag` 文字表达；敌人打宠物走独立分支不误飘到玩家。 |
| P20-N33 | 战斗 UI 生命周期闭合：8 个 eventBus 订阅成对注册/注销，宠物动效定时器、`setAnimTimer` 集合、粒子与阶段动画 `dispose` 均在卸载清理；倍速切换不残留旧定时器（在等的那一次仍按旧倍速，属可接受表现）。 |
| P20-N34 | 「不存在自动战斗功能」：全库无 `autoCombat`/`自动战斗` 标识，战斗入口仅探索 `BATTLE_TRIGGERED` 与控制台 `spawn`，手动/自动互斥问题无从发生。 |
| P20-N35 | 控制台战斗命令不绕过状态机：`spawn` 战斗中拒绝、`win/flee` `await endCombat`（P15-953）、`battle` 有战斗中门禁；命令名小写注册与查找由 `framework.ts` 收口。`character.ts` 的 `hp` 命令可越 `maxHp` 属既有「控制台生产可用」设计保留项。 |
| P20-N36 | 装备/套装既有收口未复现新缺陷：档位 diff key 与读档自愈、`sortedTiers` 前缀、加/扣双向回滚、模板缺失槽位不回写并上报、`enchantable` 占位、同 ID 副本归属歧义、职业专属 26 件退出 `CONFIG_TABLES`（P18-013 已结案为后续接入课题）均按往轮口径不重复报告；`CharacterEquipment.vue` 槽位名与 `SLOT_CONFIG` 分叉为纯展示层文案三份来源，未单列为缺陷。 |

---

## 往轮已核对且不成立的方向（第十九轮 P19-N01~N28，仍然有效，勿重复报告）

| 编号 | 说明 |
|------|------|
| P19-N01 | `getEffectiveSkillCost` 无口径分叉：施放链、`canCastSkill`、UI 折后文案、skill 侧判定同为 `ceil(cost × (1 - r))`。 |
| P19-N02 | `consumeSkillResource` 删除后扣除保持单点：全库 `.consume(` 仅 `skillResource.ts` 与 `usePlayerSkill` 两处且语义不同。 |
| P19-N03 | 伤害乘区顺序五路一致（管线 → 天赋形态合区 → 暴击 → 站位 → Boss 防御），仅宠物暴伤倍率例外（已修）。 |
| P19-N04 | 「玩家攻击带 `thorn` 敌人不反伤」不可达：全库无敌人/Boss 配置获得 `thorn`，`steal_buff` 也搬不进去。 |
| P19-N05 | 「敌人 AI 的 `isHeal` 含 `mana_restore` 导致治疗落空」不可达：`mana_restore` 仅作 4 件物品的 `effects[].type` 出现，敌人 `skillPool` 无从引用。 |
| P19-N06 | 「debuff 分支漏接驱散」不可达：唯一带 `dispel` 的 `priest_dispel_magic` 其 `type: 'buff'` 走已接线分支。 |
| P19-N07 | 「宠物回合无控制门控」不可达：无任何技能/机制向宠物容器施加 stun/freeze，属口径缺口。 |
| P19-N08 | 敌人 AI 资源与冷却判定无缺口：`getAvailableSkills` 按 `skillCooldowns` 过滤，沉默置空技能池后自然回退。 |
| P19-N09 | 「待机惩罚」全库无实现（`待机`/`idlePenalt`/`IDLE_PENALT` 零命中），不构成战斗侧缺陷。 |
| P19-N10 | 嘲讽语义方向正确：宠物嘲讽以 `target:'enemy'` 挂到敌人容器，`selectEnemyAttackTarget` 消费，不存在"挂到自己身上"。 |
| P19-N11 | DOT/回复与死亡清理、`endCombat` 三结局结算与 `cleanup()` 后回填一致，二次进入战斗无资源与效果容器残留。 |
| P19-N12 | `bonusStats` 的 `clampBonus` 上界（`MAX_STAT = 999`）在当前装备+天赋+套装+坐骑聚合量下不可达，加/扣不对称不成立。 |
| P19-N13 | 套装 diff key 中的 `tierIndex` 不构成跨档位碰撞（`activeTiers` 是 `sortedTiers` 的前缀）。 |
| P19-N14 | 天赋属性加成无第二套算式（`statBonuses` 与 `unlearn`/`reset` 扣除同源，仅以 `lastAppliedStats` 做全清全建 diff）。 |
| P19-N15 | 装备落库不丢字段（slot→itemId 白名单 + `reconcileCharacterBonusStats` 对账）；技能 rank 读写两侧齐备。 |
| P19-N16 | 坐骑加成累加/回退对称：扣除一律以固化快照 `mountBonusApplied` 为准，含失效方向 ID 也能全额扣除并自愈。 |
| P19-N17 | 堆叠/整理/容量异常已有闸门（超上限拆分放弃写入并上报，不静默销毁物品）；消耗品无"白拿效果"，属性药剂走独立 `potionStats` 层。 |
| P19-N18 | `completedZones` 与 `unlockedZones` 写入点各唯一，重复触发不产生增量解锁日志与重复奖励。 |
| P19-N19 | 玩法门槛与 Boss 封印三处入口同口径（`enterZone`/`isLocationUnlocked`/`getZoneStatus`；`movePlayer`/`revealGrid`/`handleCellClick`）。 |
| P19-N20 | 任务无跨角色残留（`initialize` 整体替换实例）、无重复接取与重复发奖；格子无重复触发，随机数空池与权重归一均有兜底。 |
| P19-N21 | 备份表集合完整：15 配置表 + 6 角色表 + 6 运行时表与 `collectAllData`/`importData` 事务清单逐表对齐；迁移链版本戳与数据同事务。 |
| P19-N22 | seed 与「恢复默认值」的 `isBoss` 口径差无可观察影响（未建索引、读侧硬编码 true、战斗侧按 truthiness 判定）。 |
| P19-N23 | `adminDbService.update` 为事务内 `get` + 浅合并 + `put`，不整行覆盖；`AdminForm` 只回传声明字段，json 字段双向对称。 |
| P19-N24 | eventBus 订阅与注销全量成对（`useGameActions`/`GameMain`/`App`/`MapView`/`ExplorationView`/`CombatPopup`），无 setup 外注册、无只在分支内注销。 |
| P19-N25 | 音频服务 `initialized` 幂等 + 监听表恒定，多次 `init()` 安全；`GameBootstrap.dispose()` 对 10 个 store 全覆盖并逐个 try/catch。 |
| P19-N26 | 商店买/卖有 `isBusy` 互斥与事务回滚；天赋 `learn`/`unlearn` 在 await 前同步变更 `allocations`，属性加点纯函数自带点数兜底。 |
| P19-N27 | 组件层无跨 store 直接赋值；`BasePopup` 的 Escape 有 topmost 判定，不会多层同时关闭。 |
| P19-N28 | 仓库中不存在 `src/modules/achievement/` 与 `src/modules/pet/`（成就无独立模块、宠物玩法在 `combat/pets/`、坐骑在 `character` 的 `mountChoices`）。 |

---

## 验证后排除项（非问题，勿重复报告）

| 编号 | 说明 |
|------|------|
| P6-002 | `enemies` 是从 `enemyIds` 派生的 computed。 |
| P6-008 | 空敌人分支不 emit COMBAT_END，设计如此。 |
| P6-103 | 兜底发放金币/经验替代物品。 |
| P6-104 | `CAMP_HEAL_HP = Number.MAX_SAFE_INTEGER`。 |
| P6-156 | BaseIcon 已有完善 SVG 净化。 |
| P6-157 | 所有 querySelector 调用已有守卫。 |
| P7-EX-01 | Quest 模块无 daily/elite/chain。 |
| P7-EX-02 | computeEventProbability 舍入偏差——P6-102 已修复。 |
| P8-004 | AI 策略 isHeal/isBuff 互斥正确。 |
| P8-018 | collectAllData adventureLog 按 characterId 覆盖正确。 |
| P8-019 | withRetry 末尾 throw 不可达但满足 TS 返回类型推断。 |
| P9-020 | `runtime_combatLogs` 表无 `characterId` 索引。 |
| P9-090 | organVoice 为 BGM 合成器，独立路由。 |
| P10-018 | 变形 initialize 不调用 applyBonus 是设计意图。 |
| P11-200 | unlockedZones/completedZones 为预留字段。 |
| P11-201 | boardId=location.id 为设计约定。 |
| P11-216 | 任务奖励物品添加失败仍标记完成是审计决策。 |
| P13-EX-01 | Forms switchTo 中 receiveHeal 在 setFormHpMultiplier 之前调用——内部已钳制。 |
| P14-204 | 宠物 AI 目标选择为预留死代码，非缺陷。 |
| P12-032 | AdminForm 数字字段空值等价 0，P15-1042 已明确为既定口径。 |
| P13-010 | `skillCooldowns` 为普通 `ref`（深层响应式），直改嵌套属性会触发更新。 |
| P16-R04 | `unreadCount` 为会话内存态、从不持久化，重启后 `initialize` 归零。 |
| P11-005 | `usePlayerItem` 已由 P15-001 改为「先消耗、消耗失败即 return，再进伤害管线」。 |
| P12-033 | `main.ts` `db.open()` 失败兜底已由 P15-1013 落地。 |
| P13-017 | CombatPopup eventBus 监听器已纳入卸载期统一注销（P15-986）。 |

---

## 设计保留项（有意保留，非待办）

| 编号 | 说明 |
|------|------|
| P2-57 | handleDeath 自动复活。 |
| P3-102 | equipSkill「装备即学习」。 |
| P4-D1 | applyExpGain 满级后经验直接丢弃。 |
| P5-005 | 无 attribute_potion 的 stat 消耗品走 applyBonus 路径。 |
| P5-008 | mana_restore 先扣 MP 再恢复。 |
| P5-028 | useResponsiveGrid itemSize 含 gap。 |
| P6-056 | capabilityRegistry 占位处理器。 |
| P6-158 | CharacterInfoPopup 超 50 行。 |
| P6-159 | refreshData await 已有 try-catch。 |
| P6-161 | INVENTORY_FULL 内联文案。 |
| P12-023 | InventoryPopup 同 itemId 装备副本归属歧义为数据模型固有（需引入装备实例 uid 才能解）。 |
| P12-035 | 弹窗懒卸载抑制 `.popup-leave-active` 出场动画；修复需改 BasePopup 卸载时机 + 全部弹窗事件透传。 |
| P13-006 | 任务 collect 按「累计收集」计进度，物品被消耗／丢弃不回退进度（设计语义）。 |
| P15-612 | 区域通关为「击败 Boss **或** 全格探索」OR 语义（FR-EXP-010）。 |
| P3 BIZ-8 | QUEST_ACCEPTED / QUEST_REWARDED / SKILL_CAST 事件载荷保留完整对象。 |
| — | 控制台命令在生产环境可用属有意设计（用于调试与开发）。 |

---

## 已修复批次

> 完整批次明细见各归档文件，本表只留索引。

| 轮次 | 主题 | 归档 | 项数 |
|------|------|------|------|
| 2026-11-10 | 第二十轮 第一批（三项 P1）：目标锁尸体与 `takeDamage` 击杀语义收窄、德鲁伊形态全链路接线（含 `cooldownTurns` 0→2 堵治疗刷取、形态加成不入存档）、遭遇可胜性数值调平（随机项派生 / damage 降权 / 护盾上限 / Boss 越级校验） | [fixed_20261110091942.md](./fixed_20261110091942.md) | 3 |
| 2026-11-09 | 第十九轮 第四+五批：在途互斥 / 引用完整性 / 数值健壮 / 卫生（本轮 33 项清零） | [fixed_20261109103135.md](./fixed_20261109103135.md) | 15 |
| 2026-11-07 | 第十九轮 第三批：配置变更后的缓存失效与回填、监听生命周期所有权、加成差额回退 | [fixed_20261107161931.md](./fixed_20261107161931.md) | 7 |
| 2026-11-07 | 第十九轮 第二批：单例 store 的按角色清理（宠物养成两级口径、商店整体替换、级联删除、挂起态收口、选择单飞锁） | [fixed_20261107155809.md](./fixed_20261107155809.md) | 5 |
| 2026-11-07 | 第十九轮 第一批：战斗核心（先攻表"已行动前缀不动"、治疗 `finalHeal`+`healType`、被控 Boss 阶段门控前移、宠物暴击共享通道、Boss 治疗区按实际增量、buff/debuff 分类单源） | [fixed_20261107151739.md](./fixed_20261107151739.md) | 6 |
| 2026-11-07 | 第十八轮 第五批：架构卫生（天赋/被动引用校验、死配置删除、第二扣费入口删除、后台批量操作防重入、BOM 剥离）——**本轮 30 项清零** | [fixed_20261107105215.md](./fixed_20261107105215.md) | 5 |
| 2026-11-07 | 第十八轮 第四批：状态流转断层 / 先变更后校验 / 交互缺口（探索取消切换真回退、挂起态收口、战斗落库时机反转、槽位原子替换等） | [fixed_20261107103726.md](./fixed_20261107103726.md) | 11 |
| 2026-11-06 | 第十八轮 第三批：口径一致性（天赋资源减免单源、rank 钳制回退、`removeBonus` 下溢可观测、普攻暴击事件用防御后伤害、`config_class_equipment` 退出 CONFIG_TABLES） | [fixed_20261106132321.md](./fixed_20261106132321.md) | 5 |
| 2026-11-06 | 第十八轮 第二批：可刷取与经济 / 边界校验（商店买空、消耗前置、堆叠钳制、穿卸刷收集根治、商店等级过滤） | [fixed_20261106103733.md](./fixed_20261106103733.md) | 5 |
| 2026-11-06 | 第十八轮 第一批：数据落库字段丢失全 4 项（装备 `effects` 双侧、`saveCharacterListItem` 部分更新、恢复默认值数据源、字段级补齐版本戳） | [fixed_20261106085013.md](./fixed_20261106085013.md) | 4 |
| 2026-11-05 | 第十七轮 尾批：P2 功能完善度 7 项 + P3 余项 8 项（技能升级线、天赋机制化、坐骑成本、宠物养成、事件池、深路径收敛、测试目录镜像）——**本轮 31 项清零** | [fixed_20261105161200.md](./fixed_20261105161200.md) | 15 |
| 2026-11-05 | 第十七轮 小项清理：空表快照语义、四事件载荷瘦身、目录级值导入互指环清零 | [fixed_20261105101051.md](./fixed_20261105101051.md) | 3 |
| 2026-11-05 | 第十七轮 小项清理：目标选择器死代码、五类引用校验、天赋命令与 admin schema 测试 | [fixed_20261105083830.md](./fixed_20261105083830.md) | 3 |
| 2026-11-04 | 第十七轮 尾批：敌方回合击杀逐杀结算与即时胜利、Boss 召唤物参数化、任务文案对齐 | [fixed_20261104181854.md](./fixed_20261104181854.md) | 3 |
| 2026-11-04 | 第十七轮 乘区与经济标定：天赋伤害/宠物倍率合计上限锚定、装备类别权重调平 | [fixed_20261104172145.md](./fixed_20261104172145.md) | 2 |
| 2026-11-04 | 第十七轮 战斗口径与假风险：普攻/物品套装修正接入、宠物击杀逐杀 onKill、`Skill.dispel` 落地、多选项事件代价 | [fixed_20261104171134.md](./fixed_20261104171134.md) | 4 |
| 2026-11-04 | 第十七轮 P1 玩法断点：高级区掉落/宝箱池等级口径统一、收集目标物回到本区掉落池、13 区域补齐任务目标怪 | [fixed_20261104144053.md](./fixed_20261104144053.md) | 4 |
| 2026-09-11 | 第十六轮 往轮「暂不修复」P3 全量处置 + P16 待复核落实 | [fixed_20260911140243.md](./fixed_20260911140243.md) | 25 |
| 2026-09-11 | 第十五轮 P16 系列逐文件全量检查与修复 | [fixed_20260911121707.md](./fixed_20260911121707.md) | 9 |
| 2026-09-10 | 第十四轮 P15 系列全量修复（Combat/Boss、Character、Equipment、Inventory/Item、Skill、Shop/Quest、Exploration/Map、Enemy、Log/Bus/Game/Base、Data、Admin、UI、Console、Audio） | [fixed_20260910173134.md](./fixed_20260910173134.md) | 194 |
| 2026-09-09 | 第十三轮 P14 系列收尾 | [fixed_20260909104045.md](./fixed_20260909104045.md) | 44 |
| 2026-08 全月 | 怪物 ID 规范化 / 宠物 / 商店 / 战斗系统五阶段 / 架构重构 / 第一至十二轮全量审查 | [archive_2026_08.md](./archive_2026_08.md) | 约 524 |
| 2026-07 及更早 | — | [archive_2026_07.md](./archive_2026_07.md) | — |

---

## 本轮基线（第二十轮开轮）

| 项 | 结果 |
|------|------|
| `vitest run` | **255 文件 / 7056 用例全绿**（2026-11-09 本轮审查开始前实测复现，耗时约 127s） |
| 第一批修复后基线 | **258 文件 / 7125 用例全绿**（2026-11-10 主代理亲自复跑：`vue-tsc --noEmit` 退出码 0、`eslint src test` 0 error / 107 warning 与开轮同量）；后续批次以此为参照，**只增不减** |
| 工作区 | `dev` 分支，HEAD `1b10c12 docs(文档): 归档第十九轮第四五批并清零待修复清单`；仅 `TODO.md` 与工具缓存目录未跟踪 |
| 审查覆盖 | 十组并行深审覆盖 `src/modules/combat/*`（含 ai / effects / forms / pets / resources / composables）、`character`、`equipment`、`item` / `item-template`、`inventory`、`skill`、`enemy`、`boss`、`shop`、`quest`、`exploration`、`map`、`log`、`base`、`console`、战斗相关组件与 `src/config` / `src/data` 数值配置 |
| 判据沿用 | 沿用第十九轮三条判据：① 代码可达性推断必须先在**全量 `src/data`** 找到驱动条目（P20-020 / P20-N24 / P20-N25 据此计入「不成立」）；② 「异步入口无互斥」不等于重复执行，须确认幂等门禁字段确在 `await` 之后变更（P20-019 成立因指针在 await 后被旧任务改写；P20-N28 据此不成立）；③ 生命周期类缺陷判据是「注册与注销是否同一生命周期、单例内存态是否随角色重建」（P20-009 属后者）。**本轮新增第四判据**：`source` / `kind` / `target` 这类**契约枚举**在"下发方"与"守卫方"各自成文时，必须逐枚举值比对放行集合——本轮 P20-004~006 三条同源缺陷全部源于此。 |
