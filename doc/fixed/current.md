# 当前待修复问题

> 最近批次：2026-11-07 第十九轮 全量玩法逻辑与生命周期复查，共 **33 项**（P1 1 项 / P2 11 项 / P3 21 项）；**全部待修复**
> 本轮方法：五组并行深审（战斗核心 / 成长与物品 / 玩法循环 / 数据与配置 / UI 与横切）+ 主代理逐条回读源码复核；候选 37 条，复核后剔除 4 条（无数据可达或口径本正确）
> 定位说明：第十八轮 30 项已于 2026-11-07 全部清零并归档（第五批见 [fixed_20261107105215.md](./fixed_20261107105215.md)，完整批次见文末「已修复批次」）；本文件为第十九轮新清单
> 本轮主线：第十八轮解决的是「单点算错与落库丢字段」，本轮暴露的是**「生命周期错位」与「配置变更后的不可自愈」**——注册方与注销方分属两个生命周期、单例 store 的内存态与按角色落库的数据不同步、后台改配置后运行时只失效不回填 / 不回退差额
> 归档目录：[doc/fixed/](./)

---

## 分类索引

| 类别 | 编号 | 项数 |
|------|------|------|
| 回合调度与先攻序 | P19-001 | 1 |
| 口径分叉与结算一致性 | P19-002 / 003 / 013 / 014 | 4 |
| 状态生命周期与串档 | P19-006 / 007 / 008 / 025 / 033 | 5 |
| 配置变更后的缓存与可自愈性 | P19-004 / 005 / 009 / 016 / 019 / 020 | 6 |
| 先变更后校验与在途互斥 | P19-010 / 011 / 030 / 031 | 4 |
| 配置校验与引用完整性 | P19-012 / 018 / 032 | 3 |
| 重复发奖与级联清理 | P19-023 / 024 / 029 | 3 |
| 边界与数值健壮性 | P19-017 / 021 | 2 |
| 玩法语义未落地 | P19-022 | 1 |
| 死配置 / 死 API / 文案陈旧 | P19-026 / 027 / 028 | 3 |
| UI 分类口径不一致 | P19-015 | 1 |

---

## P1（1 项）

### P19-001 先攻表重建把「本轮已行动前缀」重排进待行动区，导致同一回合敌方双倍行动

- 模块：战斗 / 先攻与回合推进
- 位置：[useInitiative.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L115-L148)（`buildInitiativeOrder` 全量重排 + 按单位 id 复位索引）、`useInitiative.ts:173-184`（`advanceTurn` 纯取模推进，`turnCount` 仅在索引回绕 0 时递增）；四个重建调用点 `combat/store.ts:72`、`:664`、`:695`、`usePlayerSkill.ts:223`
- 表现：先攻表按速度全量重排后把索引指回当前行动单位，但全库没有任何「本轮已行动」标记。本轮已行动过的单位（尤其速度高于玩家者）会被重排到当前索引之后，`advanceTurn` 于是再次轮到它，而 `turnCount` 仍认为在同一轮。同文件 `resortPendingInitiative`（`:158-167`）明确只重排 `currentIndex` 之后的待行动后缀，说明「已行动前缀不动」才是本模块的既定不变量。
- 影响：在「召唤 / 解散宠物」「Boss 召唤小怪·精英·分裂体」的那一回合，先手敌人额外行动一次，玩家凭空多承受一整轮敌方伤害，可直接改变胜负；同速下 `turnCount` 计数节奏也被推迟。
- 触发路径：开战时存在比玩家快的敌人（`[enemyA, player, enemyB]`）→ enemyA 行动 → 玩家点「召唤宠物」→ 重建后宠物按速度插入、索引复位到 player → 玩家结束回合 → enemyB 行动 → 回绕到 enemyA，enemyA 本轮第二次行动。
- 修复建议：让重建遵守「前缀不动」不变量——按 `currentIndex` 切成「已行动前缀 + 待行动后缀」，新增单位（宠物 / 召唤物）只进后缀，仅对后缀按速度排序后拼接（与 `resortPendingInitiative` 同一套语义），`currentInitiativeIndex` 保持不变。

---

## P2（11 项）

### P19-002 治疗技能返回值用未叠乘区的原始治疗量，飘字与实际加血分叉

- 模块：战斗 / UI
- 位置：[usePlayerSkill.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerSkill.ts#L695-L700)（`finalHeal` 为实际入血值）与 `:742`（返回 `heal: result.heal`）；消费方 [CombatPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L862-L872)
- 表现：实际 `receiveHeal(finalHeal)`、战斗日志与 `COMBAT_CAST_HEAL` 事件都用 `finalHeal`（含形态倍率、`healBonus`、套装 `healBonus`、治疗暴击倍率），但 `CombatActionResult.heal` 返回 `castSkill` 的裸值，飘字直接用它。
- 影响：治疗飘字系统性低于真实回血；治疗暴击时飘字、日志、暴击特效三者数字互不相符。属 P14-902（物品路径已改用实际恢复量）在技能路径的漏改。
- 修复建议：返回 `heal: isManaRestore ? result.heal : finalHeal`，并给结果补 `healType`，让 UI 不再靠 `skillType === 'mana_restore'` 反推。

### P19-003 敌人回合的控制判定位于 Boss 阶段机制与技能冷却推进之后

- 模块：战斗 / 回合调度、Boss 机制
- 位置：[useInitiative.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L561)（`applyMechanicEffect`）、`:568`（`tickCooldowns`）、`:570-585`（`getDisabledActions` 与 `skipTurn` 早退）
- 表现：`singleEnemyTurn` 顺序为「Boss 阶段机制 → 冷却推进 → 控制检查」，`skipTurn` 只拦住了 `enemyAction`。
- 影响：被眩晕 / 冰冻的 Boss 仍照常触发 `arena_hazard`（直接对玩家扣血）、`stun_player` / `silence_player` / `debuff_aura`、`summon_*` / `split`，形成「晕住了 Boss，玩家仍被打被晕」；被控回合冷却照常推进，控制不惩罚冷却。
- 修复建议：把 `getDisabledActions` 检查前移到阶段机制与 `tickCooldowns` 之前（或至少让伤害 / 控制类机制受 `skipTurn` 门控），并把「被控回合是否推进冷却」的口径写进注释与用例。

### P19-004 后台编辑天赋 / 被动 / 套装后「只失效、不回填」，运行时同步 getter 长期返回空集

- 模块：后台编辑链路 / 配置缓存
- 位置：[admin/store.ts](file:///d:/openSource/wow_dnd/src/modules/admin/store.ts#L297-L309)（三张表只 `configCache.invalidate(key)`，无回填）；[config/cache.ts](file:///d:/openSource/wow_dnd/src/modules/config/cache.ts#L132-L134)、`:184-186`（同步 getter 未加载时 `?? []`，无懒加载）；对照 [RuntimeCacheService.ts](file:///d:/openSource/wow_dnd/src/services/RuntimeCacheService.ts#L33-L42)
- 表现：同一函数内 `config_items` / `config_equipment_items` 分支是「invalidate + await loadItemTemplates」成对写，天赋 / 被动 / 套装三张表却只失效。本仓 `RuntimeCacheService` 的注释已把「回填不可省，否则已打开的天赋面板与套装进度直接空掉」写成硬约束。
- 影响：保存 / 删除 / 批量导入 / 恢复默认值四个入口全部命中；游戏内被动加成、套装进度、天赋树立刻按空集计算与渲染，不刷新页面、不切角色就不自愈。战斗中 `setService` 读到空套装表 → 套装修正静默归零。
- 修复建议：把 admin 的失效逻辑并入 `invalidateAllConfigCaches` 的分类子集（失效后立即 `configCache.loadAll()`），或让 `configCache` 对外只暴露「失效 + 回填」合一的方法，结构上禁止只调 invalidate。

### P19-005 后台写路径完全没有 `GAME_DATA_UPDATED` 通道，阵营 / 种族 / 职业改动在游戏内长期旧代

- 模块：后台编辑链路 / base 模块
- 位置：[base/store.ts](file:///d:/openSource/wow_dnd/src/modules/base/store.ts#L354-L377)（注释声称监听来自 `data/admin` 的广播）、`admin/store.ts:297-309`（无 factions / races / classes 分支）；`src/modules/admin/**` 全目录 `eventBus` 零命中
- 表现：baseStore 只在 `GAME_DATA_UPDATED` 命中 base 三实体或全量广播时重载，而后台写库（含「重置全部配置」逐表 `resetTable`）既不 emit 也不直调 `loadAllData()`，注释点名的来源实际不存在。
- 影响：后台改阵营 / 种族 / 职业的名称、图标、颜色、`primaryStat` 后，游戏内 `getClassName` / `getRaceIcon` / `getFactionColor` 全按旧对象渲染；新增的三项实体游戏内不可见，已删除的仍被引用。
- 修复建议：`invalidateConfigCache` 增加三表分支（emit `GAME_DATA_UPDATED` 或直调 `baseStore.loadAllData()`），`DashboardPanel.confirmResetAll` 收尾补一次全量广播。

### P19-006 base store 的数据变更监听被 GameBootstrap 注销后，同一会话内永不恢复

- 模块：base store / 装配层生命周期
- 位置：[base/store.ts](file:///d:/openSource/wow_dnd/src/modules/base/store.ts#L350-L394)（`initialize` 注册、`dispose` 注销并置 null）、[GameBootstrap.ts](file:///d:/openSource/wow_dnd/src/bootstrap/GameBootstrap.ts#L241-L247)（`disposables` 含 `useBaseStore()`）、App.vue:159 / :201（`baseStore.initialize()` 全仓仅这两处，均在应用启动与迁移完成）
- 表现：注册方是应用级（App.vue 一次），注销方却是每次进出游戏都跑一轮的 `GameBootstrap.dispose()`；重新进入游戏只走 `gameBootstrap.initialize()`，其中不含 `baseStore.initialize()`，监听器再无任何重建路径。
- 影响：第一次「退出到主菜单」之后，base store 对所有外部数据变更永久失聪，直到刷新页面或再跑一次数据迁移；与 P19-005 叠加后，后台改基础数据在游戏内彻底无解。
- 修复建议：让监听生命周期与注册方对齐（`dispose` 不再注销，或由 `GameBootstrap.initialize` 幂等重入 `initialize()`），并把「谁注册谁注销」的所有权写进注释。

### P19-007 宠物养成数据与 petStore 单例生命周期错位（新角色继承旧养成 / 重新挂载回退到登录快照）

- 模块：宠物 / 装配层 / 角色落库
- 位置：[pets/store.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/store.ts#L192-L197)（`reset()` 不清 `growth` / `lastParticipated`）、`:285-L294`（`importPetData` 对 falsy 入参直接 return）；[GameBootstrap.ts](file:///d:/openSource/wow_dnd/src/bootstrap/GameBootstrap.ts#L183-L184)；`character/db.ts:215`（`petData ?? character.petData` 兜底）、`db.ts:302`（`character.value.petData` 只在读档时赋值，全仓无写回点）；`character/service.ts:144`（`createInitialCharacter` 产物无 `petData`）
- 表现：两个方向同时出错。① 新角色：`importPetData(undefined)` 早退 + `reset()` 不清 growth → 上一角色的亲密度 / 经验 / `bonusLevel` 原样留在单例，且 provider 会把它写进**新角色**的存档行，污染永久化；② 同一角色未登出的重新挂载：`character.value.petData` 是本次登录起点的不可变快照，`importPetData` 又按整体覆盖写入 → 养成回退到登录时值。
- 影响：宠物等级 / 亲密度非预期变高或回退，并随第一次落库固化。
- 修复建议：`reset()` 一并清 `growth` / `lastParticipated`；`importPetData` 去掉 falsy 早退改为「空数据即重置」；`toStorageFormat` 取到 provider 结果后同步写回 `character.value.petData`，使兜底与重挂依据始终为最新值。

### P19-008 商店角色级内存态跨角色残留，可在另一角色买回他人出售的物品

- 模块：商店 / 存档生命周期
- 位置：[shop/store.ts](file:///d:/openSource/wow_dnd/src/modules/shop/store.ts#L132-L158)（`_replaceSoldItems` / `_replaceLastRefresh` 以旧 Map 为基底增量 set，从不删除他角色键）、`:359-L382`（`doInit` 按角色读 DB 但只覆盖有记录的 shopId）；`GameBootstrap.ts:241-247`（`disposables` 不含 shopStore）
- 表现：P15-513 把 DB 读写改成按角色过滤，但内存 Map 从不按角色清空，shopStore 也不在装配层的 initialize / dispose 清单里。
- 影响：角色 B 打开与 A 相同的 shopId 时，货架头部出现 A 出售的物品（`mergeItems` 把回购项排最前），B 按 A 的卖价买回并真正入包（A 的行是独立复合键、不会被清），即跨角色复制物品；`lastRefresh` 残留还让 B 继承 A 的刷新计时，下一次 `saveSoldItems` 会把污染固化进 B 的行。
- 修复建议：`doInit` 改「整体替换」语义（新建空 Map 只装本角色行 + 无归属公共行），或给 shopStore 增加按角色 `reset()` 并纳入装配层。

### P19-009 天赋失效 ID 被静默丢弃，其历史属性加成无人回退也不上报

- 模块：角色 / 天赋
- 位置：[talents/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L95-L105)（`normalizeAllocations` 第 99 行 `if (maxRank === undefined) continue;` 不产生 `clamped` 记录）、`:261-279`（P18-011 的回退闸门是 `clamped.length > 0`，且 `computeStatExcess` 两侧都只按当前配置树聚合，失效 ID 贡献 0）
- 表现：后台删除天赋条目或调整天赋树归属后，该 ID 从分配表被删、不进 `clamped`、不上报，`bonusStats` 中历史上按该 ID 写入的 `stat_bonus` 此后只按过滤后基线扣除（`lastAppliedStats` 已按新基线重建），差额永不可回收。
- 影响：角色属性永久虚高且不可自愈、不可观测；与已修的 P15-962（坐骑失效 ID 用快照全额扣除）、P18-011（越界钳制回退差额）同类，本路径是三者中唯一未闭环的。
- 修复建议：把「存在性过滤」也当作差额来源（`normalizeAllocations` 额外返回 `dropped` 及其属性聚合），或比较「存档原样聚合」与「过滤 + 钳制后聚合」的差额走 `removeBonus`；无论差额是否为 0 都要上报失效 ID。

### P19-010 天赋方案应用与洗点重置无在途互斥，可重复扣洗点费并让 learn 循环交错

- 模块：天赋面板 / 天赋 store
- 位置：[TalentsPanel.vue](file:///d:/openSource/wow_dnd/src/components/popup/panels/TalentsPanel.vue#L391-L436)（`applyPreset` 无在途标志；`confirmReset` 的 `showResetConfirm = false` 在 `await` 之后；方案芯片按钮无 `:disabled`）；[talents/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L509-L530)（`resetAllAllocations` 先 `await spendGold` 后才改 `allocations`）、`:613-646`（`applyPreset` 为「校验 → await 洗点 → learn 循环」）
- 表现：check-then-await-then-mutate，且整个在途窗口内 UI 没有任何同步可见变化，下一次点击必然再次进入执行分支。
- 影响：金币按「等级 × 10」被重复扣除；两次 `learn()` 循环对同一 `allocations` 交错读写，前置 / 满级判定被中间态污染，`droppedPoints` 与实际落点不符，toast 与结果不一致。
- 修复建议：面板侧单一 `applying` 互斥标志统一绑到方案芯片 / 重置 / 推荐加点按钮；store 侧把扣费与状态变更收进同一同步段，或在 `resetAllAllocations` 入口加在途拒绝。

### P19-011 坐骑购买「先扣金币、后置已购标记」，连点重复扣款

- 模块：角色 / 坐骑
- 位置：[character/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/store.ts#L1021-L1038)（`:1027` 幂等门禁读 `mountPurchasedTiers`，`:1029` 才 `await spendGold`，`:1032-1035` 才写标记）；`useCharacterMounts.ts:115-127`（`buyTier` 无在途标志）；`CharacterMounts.vue:42-49`（购买按钮有 `v-if` 但无 `:disabled` / pending 态）
- 表现：幂等门禁依赖的字段在 `await` 之后才变更，IndexedDB 写入窗口内第二次点击读到的仍是旧数组。
- 影响：档位价格被扣两次而 `mountPurchasedTiers` 只记一条，玩家只能从金币差额发现，无提示无回滚。
- 修复建议：把「已购标记」与扣款放进同一同步段（先占位后扣款、失败回滚），或面板侧加 `buyingTier` 互斥与按钮禁用态。

### P19-012 引用图缺 `config_skills` 的被引用边，后台删除技能 / 装备无任何门禁

- 模块：后台删除门禁
- 位置：[referenceGraph.ts](file:///d:/openSource/wow_dnd/src/modules/admin/referenceGraph.ts#L16-L68)（无 `config_skills` 键；`config_equipment_items` 仅任务奖励与两类掉落三条边）；消费方 `talents/service.ts:271-272`（`active_unlock.skillId`）、`:329-331`（`skill_enhance.targetSkill`）、`enemy/store.ts:176-182`（`skillPool` 缺失项被 `.filter(s => s !== null)` 静默丢弃）
- 表现：P15-933 建图时未覆盖技能类引用；`validate.ts` 只校验 `@/data` 静态常量，补不上 DB 行侧。
- 影响：删除被天赋或怪物引用的技能 → `checkReferences` 返回无引用、直接删除；Boss 技能池被静默掏空退化为普攻，`skill_enhance` 天赋失去效果。装备侧同形：删除某套装部件行后该套装进度永久卡在 N-1。
- 修复建议：补 `config_skills` 的四条边（天赋 targetSkill / skillId、mobs / bosses skillPool），`config_equipment_items` 追加 `config_set_definitions.parts.itemId`。

---

## P3（21 项）

### P19-013 宠物暴击不吃暴伤词条，且乘区取整与玩家侧分叉

- 模块：战斗 / 宠物
- 位置：[usePetAction.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L358-L362)（`rollCritical` 只取布尔、倍率硬取 `CRIT_DAMAGE_MULTIPLIER`）对照 `usePlayerAction.ts:298-304`（`rollPlayerCrit` 返回含 `crit_damage_multiplier` 的 `multiplier`）
- 表现与影响：宠物暴击低于配置预期；玩家两次 floor、宠物单次 floor，宠物伤害整体略高 0~1 点。属明确的乘区口径分叉。
- 修复建议：宠物暴击改走 `critCalc` 共享通道取 `multiplier`，并与玩家侧保持「先合区取整 → 乘暴击 → 再取整」。

### P19-014 Boss `healing_zone` 直改 HP 且战斗日志虚报治疗量

- 模块：战斗 / Boss 机制
- 位置：[useBossMechanics.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useBossMechanics.ts#L401-L413)
- 表现与影响：`base.hp = Math.min(maxHp, hp + healAmount)` 绕过 `enemy.receiveHeal`，日志固定写「恢复了 N 点」而非实际增量 → Boss 满血时仍播报回血，玩家据此判断节奏会误判；`receiveHeal` 侧的钩子与统计也不参与。
- 修复建议：改走 `ctx.enemy.receiveHeal` 并以实际增量写日志，增量为 0 时不写治疗日志。

### P19-015 buff / debuff 分类清单在 UI 与驱散两侧各自维护且已不一致

- 模块：UI / 战斗
- 位置：[useCombatUiHelpers.ts](file:///d:/openSource/wow_dnd/src/composables/useCombatUiHelpers.ts#L113-L119)（硬编码数组缺 `thorn` / `taunt` / `defend_stance`）对照 `combat/pets/types.ts:129-131`（`PET_BUFF_EFFECT_TYPES` 含 `thorn`、`defend_stance`）
- 表现与影响：`thorn` 数值既不加 `+` 也不加 `-`、图标走兜底；同一效果在「驱散按增益移除」与「UI 按减益展示」间语义相反。
- 修复建议：以单一分类来源（`PET_BUFF_EFFECT_TYPES` 或 effects 层新增类别表）驱动 UI 判定。

### P19-016 套装配置变更后 `syncAppliedBonuses` 只重建 diff 基线，不回退属性差额

- 模块：装备 / 套装
- 位置：[useSetBonus.ts](file:///d:/openSource/wow_dnd/src/modules/equipment/composables/useSetBonus.ts#L102-L122)（按**当前** `configCache.getSetDefinitions()` 重建基线，key 含 `value`）；`character/store.ts:434`（`bonusStats` 来自 DB 原值）
- 表现与影响：后台上调档位数值后重登，新增部分永不施加（静默失效），最终卸装按新基线扣 → 触发 `removeBonus` 下限截断吞掉其它来源同量点；下调则旧值永久残留。两个方向都不自愈，与 P18-011 同类。
- 修复建议：重建基线前先用存档侧基线算差额并 `removeBonus` 回退（对齐 `computeStatExcess` 口径）并上报；或把 `appliedSetBonuses` 随角色落库，读档以存档基线为准。

### P19-017 技能模板缺失窗口内 `skillRanks` 丢条目，模板回归后等级静默重置

- 模块：技能
- 位置：[useSkillState.ts](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillState.ts#L182-L189)、`:303`、`:305-312`
- 表现与影响：`persist` 把 `pendingSkillIds`（模板仍缺失的已学 ID）并入 `skills` 落库，但 `skillRanks` 只从 `skills.value` 构造，pending 条目的 rank 在整体覆盖写中被丢弃；读回时对缺失 rank 一律回退 1。已升到 N 级的技能经历该窗口后永久丢 `1+(N-1)×0.1` 的效果缩放，且技能点侧按 rank 计算会「退还」这些点，表现为点数变多而技能变弱。
- 修复建议：pending ID 也保留 rank（`pendingSkillRanks` 与 DB 原 rankMap 字段级合并），避免整行覆盖丢条目。

### P19-018 双手武器占双槽以 `grip` 字段判定，与权威表 `SUBTYPE_OCCUPIES` 可不一致

- 模块：装备
- 位置：[useEquipmentOps.ts](file:///d:/openSource/wow_dnd/src/modules/equipment/composables/useEquipmentOps.ts#L75)、`:95`；`equipment/db.ts:138-142`（`grip` 优先取 DB 列、仅缺失时才由 subtype 派生；而 `slots` 强制由 subtype 派生，两侧策略不对称）
- 表现与影响：后台把某双手子类型行的 `grip` 写成 `one_handed`（或历史脏列）后，装备双手武器不再清空副手、副手锁定失效 → 同时持有双手武器与副手的全部属性加成（白拿一个槽），且能正常落库、重载稳定复现。
- 修复建议：占用判定由 `SUBTYPE_OCCUPIES[subtype]` 推导（与 `slots` 一样忽略 DB 列的 grip），或读档时校验二者不一致即以上表为准并上报。

### P19-019 种族 / 职业加成的一次性快照与 baseStore 的刷新通道不对齐

- 模块：角色 × base
- 位置：[character/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/store.ts#L245-L250)、`:438-441`（`racesData` / `classesData` 快照，`raceBonus` / `classBonus` 仅在 initialize / selectCharacter / setRace / setClass 派生；全仓无 `GAME_DATA_UPDATED` 监听）
- 表现与影响：后台改种族 / 职业的 `bonus`、`primaryStat`、攻击类型后，已登录角色的属性分解层与 `primaryStat` / `classAttackType`（决定法系走魔法攻击 vs 魔法防御）仍按旧快照参与战斗计算，需重登才生效；同一份配置存在「刷新 / 不刷新」两套口径。
- 修复建议：改为直接由 `baseStore.getRaceById` / `getClassById` computed 派生并删掉模块内快照，或本 store 也订阅 `GAME_DATA_UPDATED` 重派生。

### P19-020 `addItemTemplate` 先失效缓存再写库，并发读会用写库前的快照回填统一缓存

- 模块：背包 / 模板缓存
- 位置：[useInventoryState.ts](file:///d:/openSource/wow_dnd/src/modules/inventory/composables/useInventoryState.ts#L227-L239)（第 232 行 `invalidate()` 早于第 234 行 `await saveItemTemplate`）；`item-template/cache.ts:91-107`（代际只丢弃「失效之前发起」的在途读）
- 表现与影响：失效之后、DB 提交之前发起的读会把不含新条目的旧快照回填并置 loaded，此后不再有失效点 → 新物品在下次失效前「不掉落 / 不生效」，无上报。`removeItemTemplate` 同形。
- 修复建议：`invalidate()` 移到 `await save` 之后（成功与失败分支都失效），或缓存提供写库完成后的主动 `refresh()`。

### P19-021 成长入口缺有限值校验，NaN 经验 / 金币可直接落库并永久停摆升级线

- 模块：角色
- 位置：[character/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/store.ts#L606-L611)、`:624-627`（门禁是 `amount <= 0`，而 `NaN <= 0 === false`）；`character/service.ts:220-238`、`:276`
- 表现与影响：NaN 通过门禁后 `exp` 变 NaN，升级 while 条件与满级归零分支都不进，最终 NaN 落库；此后任何正数相加仍为 NaN，升级线永久停摆、进度条失真，重载也无法恢复（`fromStorageFormat` 对 `exp` / `gold` 无净化）。
- 修复建议：`gainExp` / `gainGold` / `takeDamage` / `changeMp` 等入口统一做 `Number.isFinite` + 取整 + 非负归一并上报；`fromStorageFormat` 补一层非有限值兜底，使已污染存档可恢复。

### P19-022 隐藏房间宝箱「奖励翻倍」永不生效

- 模块：探索 / 事件格
- 位置：[events.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/events.ts#L220)（`const quantity = ctx.cell.hidden ? 2 : 1`）；`exploration/service.ts:880-883`、`:919-921`（视线把隐藏格 push 进可见集后随即 `cell.hidden = false`）
- 表现与影响：玩家能踏入之前 `hidden` 就被清除，隐藏房间与普通宝箱收益完全一致，「含更丰厚奖励」的设计承诺未落地。
- 修复建议：把「隐藏房间」身份固化成不被视线清除的字段（或生成期直接写入奖励倍率），结算侧改读该字段。

### P19-023 删除角色不清理商店两张按角色行表，孤儿数据永久残留

- 模块：存档生命周期
- 位置：[CharacterLifecycleService.ts](file:///d:/openSource/wow_dnd/src/services/CharacterLifecycleService.ts#L131-L141)（级联清单只有 skill / inventory / equipment / exploration / log / quest / map / combat 八项）；`shop/db.ts` 无按角色批量删除 API
- 表现与影响：P16-001 把商店两张表改成 `[characterId+shopId]` 复合键，但删除角色的级联清单未同步 → 商品快照与回购清单永久残留、无回收路径（不与新角色串档：新角色 id 含时间戳与随机串）。
- 修复建议：`shopDbService` 增 `deleteCharacterShopData(characterId)` 覆盖两表，并并入级联清单。

### P19-024 区域通关落库为 fire-and-forget 且无失败反馈，写库失败会导致通关奖励重复发放

- 模块：地图 × 探索
- 位置：[map/store.ts](file:///d:/openSource/wow_dnd/src/modules/map/store.ts#L297-L344)（`markZoneCompleted` 内 `void safeSaveState()`；`:92-104` 失败仅上报、无标记）、`exploration/store.ts:265-276`（`checkCompletion` 同步调用不等落库）
- 表现与影响：写 `completedZones`、发经验金币、解锁下一等级段全部即时生效，而唯一持久化调用不被 await 且失败被吞 → 下次登录该区域回到未通关，再通关时幂等守卫不再拦截，通关奖励重复发放、解锁日志重复。exploration 侧已有 P15-1022 的「进度可能未完全保存」提示，map 侧无对应处理。
- 修复建议：改「先落库成功再发奖」，或补 `persistFailed` 标记 + UI 提示并在恢复时优先补写。

### P19-025 探索 store「无存档」初始化分支与 `reset()` 清理口径不一致

- 模块：探索
- 位置：[exploration/store.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L463-L472)（init 的 else 分支重置八项，漏 `currentAreaConfig` 与 `assignedShopId`）对照 `:908-936`（`reset()` 清这两项）；`dispose()` 只做监听注销 + `clearPendingStates`
- 表现与影响：跨角色残留上一角色的区域配置与商店分配。当前 `currentAreaId === null && grid.length === 0` 时没有生产读取路径（`revealGrid` 只在格子交互时读），属状态收口不完备——任何「未经 `enterArea` 就读这两项」的新增路径会立刻变成串档。
- 修复建议：抽 `clearRuntimeState()`（含这两项）由 init else 分支、`reset()`、`dispose()` 共用，避免第三处漏改（与 P18-016 的 `clearPendingStates` 同一手法）。

### P19-026 `BALANCED_HEAL_CHANCE` 零读路径，设计文档仍按它描述行为

- 模块：配置 / 战斗 AI
- 位置：[config/combat.ts](file:///d:/openSource/wow_dnd/src/config/combat.ts#L335)；消费侧 `combat/ai/strategies.ts:159-163`（P14-018 后低血治疗不再受概率门控）；文档 `COMBAT_MODULE_DESIGN.md:669`
- 表现与影响：与 P18-024 同类——常量存在但无效，文档写「60% 概率治疗」而实际是「低血必治疗」，按文档调参的人改常量无任何效果。同组其余 `BALANCED_*` 常量均仍在用。
- 修复建议：删除常量，把「低血治疗不受概率门控」写进注释与用例断言，并同步修正文档。

### P19-027 「重置全部配置」确认文案写死 15 张，实际为 14 张

- 模块：后台管理
- 位置：[DashboardPanel.vue](file:///d:/openSource/wow_dnd/src/components/admin/DashboardPanel.vue#L104)（确认框正文与两处注释仍写 15），`:92` 按钮进度已按 `configTables.length` 取数，`admin/types.ts:193-211` 为 14 条
- 表现与影响：P18-013 把 `config_class_equipment` 退出 `CONFIG_TABLES`（15→14）时只同步了进度分母。玩家在确认框里被告知会重置一张实际不会被重置的表。
- 修复建议：文案插值 `configTables.length`，并说明 `config_class_equipment` 属备份镜像、不参与重置。

### P19-028 `adminService.clear` 无生产调用方，且绕过「失效入口唯一」口径

- 模块：后台 / 死 API
- 位置：[admin/service.ts](file:///d:/openSource/wow_dnd/src/modules/admin/service.ts#L154-L163)（全仓仅 `admin/service.test.ts` 与 `db.test.ts` 引用）
- 表现与影响：与 `resetToDefaults` 语义相近却不走 `invalidateConfigCache`，一旦被接线即成为缓存绕过点（P18-014 / P15-304 建立的唯一失效入口出现第二个口子）；同时被测试持续维护，掩盖「无入口」事实。
- 修复建议：删除该方法与其用例；若需保留则把失效下沉到 `adminService` 写方法内部，使绕过在结构上不可能。

### P19-029 备份缺 `characters` 字段时归属校验把全部角色键控记录裁光，进而清空背包 / 装备 / 技能 / 探索

- 模块：备份导入
- 位置：[importer.ts](file:///d:/openSource/wow_dnd/src/modules/data/importer.ts#L310)（`allowedIds = new Set(Object.keys(data.characters ?? {}))`，缺失时静默折成空集而非跳过校验）、`:319-353`、`:476-488`（字段存在即 `clear()` + `bulkPut`）
- 表现与影响：`char_data` 走「字段缺失即跳过」保留，而 `char_inventory` / `char_equipment` / `char_skills` / `char_exploration` / `char_quests` / `runtime_adventureLogs` 被整体清空——与 P15-900「缺字段不清库」的既定语义相反，且上报原因是误导性的「记录不属于备份内任何角色」。校验和只防意外损坏（注释已承认可被重算），手工编辑过的 JSON 能过校验与版本闸门。
- 修复建议：`allowedIds` 为空而其余角色键控字段非空时判定备份结构无效并整单拒绝；至少改为「`characters` 缺失即跳过归属校验」，不做隐式全量裁剪。

### P19-030 天赋面板 `savePreset` / `removePreset` 缺 try/catch，持久化失败零反馈

- 模块：天赋面板
- 位置：[TalentsPanel.vue](file:///d:/openSource/wow_dnd/src/components/popup/panels/TalentsPanel.vue#L382-L389)、`:409-L413`（同文件 `applyPreset` / `applyRecommended` / `confirmReset` 都有 try/catch + 中文提示，唯独这两个入口是裸 `await`）
- 表现与影响：`persistCharacter()` 抛错时变成未处理的 rejection，本地提示条不显示任何内容，而 `presets.value` 已在内存中被改 → 内存与 DB 不一致且无提示。
- 修复建议：与同文件既有模式对齐补 try/catch + 中文失败提示；预设的内存写入宜在持久化成功后再提交。

### P19-031 任务面板放弃任务：拒绝分支完全静默，且无在途互斥

- 模块：任务面板
- 位置：[QuestPanel.vue](file:///d:/openSource/wow_dnd/src/components/popup/panels/QuestPanel.vue#L135-L148)（只有 `if (success)` 分支有 toast，无 `busy` 标志，`confirmState.questId` 不随关闭清空）
- 表现与影响：`abandonQuest` 返回 false（门禁或状态已变）时界面既不刷新也无提示，玩家反复点击无反馈；残留的 `questId` 使重复点击仍带旧任务再走一次流程。
- 修复建议：补 `success === false` 的中文提示分支，并参照 `QuestBoardPopup.vue:188/219/247` 的 `busy` 模式加互斥、关闭确认时清空 `questId`。

### P19-032 后台 JSON 字段只校验「可 JSON.parse」，效果类型 / 枚举 / 引用一律无门禁

- 模块：后台表单校验 / 配置校验覆盖面
- 位置：[useFormValidation.ts](file:///d:/openSource/wow_dnd/src/components/admin/composables/useFormValidation.ts#L104-L111)（仅有 required / pattern(text) / min-max(number) / 长度 / JSON 可解析，无 enum、无跨字段、无引用存在性）；`validate.ts:685-700`（12 个校验器只吃 `@/data` 常量且是 DEV 副作用，对后台写入与「导入 JSON」两条 DB 写路径完全不覆盖）
- 表现与影响：把天赋 `talents` JSON 里的 `type` 写成 `damage_mulitplier` 或 `stat` 写成 `strg` 能保存成功；`talents/service.ts:279` 的 switch 无匹配分支 → 效果静默丢弃，非法 `stat` 又被 `:405` 白名单过滤 → 玩家点了天赋点却没有任何加成，全程无上报无提示。P18-021 的注释把 DB 行交给「admin 校验兜底」，而该兜底并不存在。
- 修复建议：给 `FormField` 增 `enum` / `refTable` 声明并在校验器落地；或把 `validate.ts` 的效果类型与引用规则抽成可传数据的纯函数，在 `adminService.saveRecord` / `bulkAdd` 落库前对单行调用。

### P19-033 选择角色无重入保护，`CHARACTER_LOGOUT` 重复广播

- 模块：App / 角色 store
- 位置：[App.vue](file:///d:/openSource/wow_dnd/src/App.vue#L180-L184)（`handleCharacterSelect` 裸 `await selectCharacter(id)`，`gameState='game'` 在 await 之后，选择界面在窗口期内仍可点击）；`character/store.ts:413-441`（两次 DB 读构成天然重入窗口，无单飞锁）
- 表现与影响：已确证部分——同一角色连点两次会重复广播 `CHARACTER_LOGOUT`（当前唯一订阅者是音频 BGM 切 `main_menu`，幂等，故暂无功能损坏）与两次 `lastPlayedTime` 落库。**待确认**：跨角色快速点两张不同卡片时，`character.value`（同步写）与 `setCurrentCharacterId`（其后 await）谁最终胜出取决于交错顺序，可能出现「点的是 A、进游戏是 B」；缺的证据是 `selectCharacter` 尾部是否还有把二者原子对齐的收尾。
- 修复建议：入口加 `selecting` 一次性标志并禁用卡片；store 侧 `selectCharacter` 加单飞（在途拒绝或复用在途 Promise）。

---

## 修复建议顺序

1. **第一批（战斗核心，含唯一 P1）**：P19-001 → P19-002 → P19-003 → P19-013 → P19-014 → P19-015
2. **第二批（存档生命周期与串档）**：P19-007 → P19-008 → P19-025 → P19-023 → P19-033
3. **第三批（配置变更后的缓存与可自愈性）**：P19-004 → P19-005 → P19-006 → P19-009 → P19-016 → P19-019 → P19-020
4. **第四批（在途互斥与静默失败）**：P19-010 → P19-011 → P19-030 → P19-031
5. **第五批（引用完整性、数值健壮与卫生）**：P19-012 → P19-018 → P19-032 → P19-017 → P19-021 → P19-022 → P19-024 → P19-026 → P19-027 → P19-028 → P19-029

长线课题（非缺陷）：商店价格曲线统一经济重平衡；后台表单的字段级 schema 化（把 `FormField` 升级为可声明枚举 / 引用 / 单位的完整契约）。

---

## 本轮已核对且判定不成立的方向（供后续轮次省去重复工作）

| 编号 | 说明 |
|------|------|
| P19-N01 | `getEffectiveSkillCost` 无口径分叉：施放链、`canCastSkill`、UI 折后文案、skill 侧判定同为 `ceil(cost × (1 - r))`。 |
| P19-N02 | `consumeSkillResource` 删除后扣除保持单点：全库 `.consume(` 仅 `skillResource.ts`（专属资源）与 `usePlayerSkill`（终结技清空副资源）两处且语义不同；施放链注入的 checker 在 `finally` 复位。 |
| P19-N03 | 伤害乘区顺序五路一致（普攻 / 单体 / AOE / 宠物 / 敌人均为「管线 → 天赋形态合区 → 暴击 → 站位 → Boss 防御」），仅 P19-013 的宠物暴伤倍率例外。 |
| P19-N04 | 「玩家攻击带 `thorn` 敌人不反伤」不可达：全库无敌人 / Boss 配置获得 `thorn`，且 `thorn` 不在 `BOSS_STEALABLE_BUFF_TYPES`，`steal_buff` 也搬不进去。 |
| P19-N05 | 「敌人 AI 的 `isHeal` 含 `mana_restore` 导致治疗落空」不可达：`src/data` 中 `mana_restore` 仅作为 4 件物品的 `effects[].type` 出现，无任何技能条目用它作 `type`，敌人 `skillPool` 无从引用。 |
| P19-N06 | 「debuff 分支漏接驱散」当前不可达：全库唯一带 `dispel` 的技能是 `priest_dispel_magic`，其 `type: 'buff'` 走已接线的 buff 分支（P17-006）。 |
| P19-N07 | 「宠物回合无控制门控」当前不可达：无任何技能 / 机制向宠物容器施加 stun / freeze，属口径缺口而非可复现缺陷。 |
| P19-N08 | 敌人 AI 资源与冷却判定无缺口：`getAvailableSkills` 按 `skillCooldowns` 过滤，沉默（`skillsDisabled`）置空技能池后自然回退普攻 / 防御。 |
| P19-N09 | 「待机惩罚」在全库无任何实现（`待机` / `idlePenalt` / `IDLE_PENALT` 零命中），不构成战斗侧缺陷。 |
| P19-N10 | 嘲讽语义方向正确：宠物嘲讽以 `target: 'enemy'` 挂到敌人容器，`selectEnemyAttackTarget` 消费 `hasEffect(container, 'taunt')`，不存在「挂到自己身上」。 |
| P19-N11 | DOT / 回复与死亡清理、`endCombat` 三结局结算与 `cleanup()` 后回填一致，二次进入战斗无资源与效果容器残留。 |
| P19-N12 | `bonusStats` 的 `clampBonus` 上界（`MAX_STAT = 999`）在当前装备 + 天赋 + 套装 + 坐骑聚合量下不可达，故加 / 扣不对称不成立。 |
| P19-N13 | 套装 diff key 中的 `tierIndex` 不构成跨档位碰撞（`activeTiers` 是 `sortedTiers` 的前缀）。 |
| P19-N14 | 天赋属性加成无第二套算式（`statBonuses` 与 `unlearn` / `reset` 扣除同源，仅以 `lastAppliedStats` 做全清全建 diff）。 |
| P19-N15 | 装备落库不丢字段（slot→itemId 白名单 + `reconcileCharacterBonusStats` 内存↔DB 对账）；技能 rank 读写两侧齐备，P19-017 只是 pending 窗口特例。 |
| P19-N16 | 坐骑加成累加 / 回退对称：扣除一律以固化快照 `mountBonusApplied` 为准，含失效方向 ID 也能全额扣除并自愈。 |
| P19-N17 | 堆叠 / 整理 / 容量异常已有闸门（超上限拆分放弃写入并上报，不静默销毁物品）；消耗品无「白拿效果」，属性药剂走独立 `potionStats` 层。 |
| P19-N18 | `completedZones` 与 `unlockedZones` 写入点各唯一，重复触发不产生增量解锁日志与重复奖励（落库失败场景另列为 P19-024）。 |
| P19-N19 | 玩法门槛与 Boss 封印三处入口同口径（`enterZone` / `isLocationUnlocked` / `getZoneStatus`；`movePlayer` / `revealGrid` / `handleCellClick`）。 |
| P19-N20 | 任务无跨角色残留（`initialize` 整体替换实例）、无重复接取与重复发奖；格子无重复触发，随机数空池与权重归一均有兜底。 |
| P19-N21 | 备份表集合完整：15 张配置表 + 6 张角色表 + 6 张运行时表与 `collectAllData` / `importData` 事务清单逐表对齐；迁移链版本戳与数据同事务，无「数据已改写而版本未升」中间态。 |
| P19-N22 | seed 与「恢复默认值」的 `isBoss` 口径差无可观察影响（未建索引、读侧硬编码 true、战斗侧按 truthiness 判定）。 |
| P19-N23 | `adminDbService.update` 为事务内 `get` + 浅合并 + `put`，不整行覆盖；`AdminForm` 只回传声明字段，json 字段 stringify / parse 双向对称。 |
| P19-N24 | eventBus 订阅与注销全量成对（`useGameActions` / `GameMain` / `App` / `MapView` / `ExplorationView` / `CombatPopup`），无 setup 外注册、无只在分支内注销；各组件定时器与 RAF 均清理。 |
| P19-N25 | 音频服务 `initialized` 幂等 + 监听表恒定，多次 `init()` 安全；`GameBootstrap.dispose()` 对 10 个 store 全覆盖并逐个 try/catch（P19-006 是生命周期所有权问题，不是漏 dispose）。 |
| P19-N26 | 商店买 / 卖有 `isBusy` 互斥与事务回滚；天赋 `learn` / `unlearn` 在 await 前同步变更 `allocations`，属性加点纯函数自带点数兜底（不受 P19-010 影响）。 |
| P19-N27 | 组件层无跨 store 直接赋值；`BasePopup` 的 Escape 有 topmost 判定，不会多层同时关闭。 |
| P19-N28 | 仓库中不存在 `src/modules/achievement/` 与 `src/modules/pet/`（成就无独立模块、宠物玩法在 `combat/pets/`、坐骑在 `character` 的 `mountChoices`），后续轮次无需再找。 |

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
| P16-R04 | `unreadCount` 为会话内存态、从不持久化，重启后 `initialize` 归零，持久化失败不影响未读徽章。 |
| P11-005 | `usePlayerItem` 已由 P15-001 改为「先消耗、消耗失败即 return，再进伤害管线」。 |
| P12-033 | `main.ts` `db.open()` 失败兜底已由 P15-1013 落地。 |
| P13-017 | CombatPopup eventBus 监听器已纳入卸载期统一注销（P15-986）。 |

---

## 设计保留项（有意保留，非待办）

| 编号 | 说明 |
|------|------|
| P2-57 | handleDeath 自动复活。 |
| P3-102 | equipSkill "装备即学习"。 |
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
| P3 BIZ-8 | QUEST_ACCEPTED / QUEST_REWARDED / SKILL_CAST 事件载荷保留完整对象；P17-029 仅瘦身清单点名的四处事件。 |
| — | 控制台命令在生产环境可用属有意设计（用于调试与开发）。 |

---

## 已修复批次

| 轮次 | 归档 | 项数 |
|------|------|------|
| 2026-11-07（第十八轮 第五批：架构卫生 5 项——`validateTalentAndClassRefs` 纳入装备 / 套装部件的 `classRestriction` 数组校验（26 件职业装备 + 195 件部件，与 `checkClassRestriction` 的「空数组=无限制」同口径）、删除零读路径的 `HEAL_CRIT_MULTIPLIER` 死配置并把「治疗暴击与伤害暴击共用倍率」写进注释与用例、删除 `combatStore.consumeSkillResource` 第二扣费入口（减免恒 0）并同步 4 份设计文档 7 处提及、后台三项破坏性批量操作补防重入与进度（`useConfigCrud.saving` + `AdminForm.submitting` + `DashboardPanel` 的 `exporting` / `importing` / `resetting` 与「重置中 (n/14)」）、按字节剥离 `config_classes.ts` 的 4 个 BOM 与扫描新发现的 `config_factions.ts` 单个 BOM（单个被 ESLint 词法层吞掉、lint 门禁对其失明）；新增 1 测试文件 3 用例 + 既有 16 用例、删除 3 用例；**本轮 30 项全部清零**） | [fixed_20261107105215.md](./fixed_20261107105215.md) | 5 |
| 2026-11-07（第十八轮 第四批：状态流转断层 / 先变更后校验 / 交互缺口 11 项——探索页取消区域切换改为真正回退 `currentLocation`（新增 `mapStore.revertLocation` + `persistCurrentLocationId` 收口落库）、挂起态清理收口为 `clearPendingStates`（`enterArea` / `reset` / `dispose` 同一子集）+ `pendingBattleCell.areaId` 区域归属守卫、P18-017 反转 P15-613 落库时机（战斗不落库，由 `onBattleResult` 收尾）、`revealGrid` 死亡分支补 `checkCompletion`、新增装配层 `RuntimeCacheService` 并把 `DATA_IMPORTED` 收口到数据层（导入 / 迁移 / 修复基础数据三路径共用）、`handlePetDismiss` 补对称失败反馈、商店 best-effort 取不到权威列表不再清空 `currentItems`、`applyPreset` 改先归一化 + dry-run 后扣费（新增 `normalizeAllocations` / `planPresetLearning` / `ApplyPresetResult`）、技能槽满改 `replaceSkillAtSlot` 原子替换（先判定后变更）、顶栏玩家信息区接上「角色」面板、`swapSkills` 补「替换/交换槽位」UI 入口；新增 2 测试文件 8 用例 + 既有 41 用例） | [fixed_20261107103726.md](./fixed_20261107103726.md) | 11 |
| 2026-11-06（第十八轮 第三批：口径一致性 5 项——天赋资源减免收口为 `getEffectiveSkillCost` 单一算式并贯穿前置校验 / `canCastSkill` / UI 折后文案、天赋 `initialize` 钳制越界 rank 后回退 `bonusStats` 差额并落库、`removeBonus` 下溢可观测化（新增 `computeSwallowedBonusRemoval` + `errorReporter` 上报）、普攻 `COMBAT_CRITICAL_HIT` 改防御后实际伤害、`config_class_equipment` 退出 `CONFIG_TABLES` 收口为备份镜像（15→14 张，同步引用图与 `validateItemRefs` 的 itemId 全集）；新增 2 测试文件 16 用例 + 既有 18 用例） | [fixed_20261106132321.md](./fixed_20261106132321.md) | 5 |
| 2026-11-06（第十八轮 第二批：可刷取与经济 / 边界校验 5 项——商店买空不再全量重生成（保留刷新计时与限购计数）、消耗品改「消耗前置」根治白拿效果、`computeStackResult` 钳制超堆上限脏数据 + `initialize` 拆分对账 + `organizeInventory` 容量守卫、`addItem` 新增 `skipCollectNotify` 根治穿卸刷收集、商店商品生成按角色可穿戴等级过滤（新增 `SHOP_LEVEL_OVERBUY_SLACK`）；新增 22 用例） | [fixed_20261106103733.md](./fixed_20261106103733.md) | 5 |
| 2026-11-06（第十八轮 第一批：数据落库字段丢失全 4 项——装备模板 `effects` 读写双侧补齐、`saveCharacterListItem` 改 Dexie 部分更新根治整行覆盖丢字段、后台「装备」恢复默认值补 `SET_PARTS` 数据源、新增 `SEED_FIELD_BACKFILL_VERSION` 驱动的既有行字段级补齐；新增 26 用例，含 4 条 DB 往返保真与 15 表 id 集合一致性防回归） | [fixed_20261106085013.md](./fixed_20261106085013.md) | 4 |
| 2026-11-05（第十七轮 尾批：P2 功能完善度 7 项 + P3 余项 8 项——技能升级线、天赋机制化重平衡、坐骑获取成本与移动玩法、宠物养成侧补全、随机事件池扩充、模块深路径收敛、测试目录镜像统一，连同前批掉落钳制/装备调平/区域解锁/任务链/站位减伤/防御动作/普攻类型/迁移预备份；新增 103 用例，第十七轮 31 项全部清零） | [fixed_20261105161200.md](./fixed_20261105161200.md) | 15 |
| 2026-11-05（第十七轮 小项清理：导入空表快照语义收口、四事件载荷瘦身、目录级值导入互指环清零（新增 @/modules/db 公共聚合入口 + 装配层迁出 services + toast 回调注入 + formFieldsMap 归位）；新增 5 用例） | [fixed_20261105101051.md](./fixed_20261105101051.md) | 3 |
| 2026-11-05（第十七轮 小项清理：删除目标选择器死代码、补齐掉落物/套装部件/天赋技能/职业/任务地点引用校验、补 console 天赋命令与 admin schema/types 测试；新增 23 用例） | [fixed_20261105083830.md](./fixed_20261105083830.md) | 3 |
| 2026-11-04（第十七轮 P3 战斗与配置缺陷：敌方回合击杀逐杀结算与即时胜利判定、Boss 召唤物参数化与主题配置、任务文案与目标对齐；新增 3 用例） | [fixed_20261104181854.md](./fixed_20261104181854.md) | 3 |
| 2026-11-04（第十七轮 P2 乘区与经济标定：天赋伤害/宠物倍率合计上限锚定（TALENT_DAMAGE_MULTIPLIER_MAX=0.5）、装备类别权重 15→30（掉率 2.25%→4.5%/杀）；新增 5 用例） | [fixed_20261104172145.md](./fixed_20261104172145.md) | 2 |
| 2026-11-04（第十七轮 P2 战斗口径与假风险修复：普攻/物品套装修正接入、宠物击杀逐杀 onKill、Skill.dispel 真实驱散落地、多选项事件代价机制；新增 15 用例） | [fixed_20261104171134.md](./fixed_20261104171134.md) | 4 |
| 2026-11-04（第十七轮 P1 玩法断点修复：高级区掉落/宝箱池等级口径统一、收集任务目标物回到本区掉落池、13 区域补齐任务目标怪；顺带修复 vue-tsc 类型错误阻断；新增 3 条可达性回归测试） | [fixed_20261104144053.md](./fixed_20261104144053.md) | 4 |
| 2026-09-11（第十六轮 往轮「暂不修复」P3 全量处置 + P16 待复核落实：角色重置天赋加成回退、Boss 狂暴倍率运行态、天赋存档钳制、弹窗 a11y 与 Escape、背包容错、商店出售钳制与脏数据过滤、Admin 查询容错与字典翻译、BGM 捕获窗口生命周期、序列化兜异常、下载 URL 延迟释放） | [fixed_20260911140243.md](./fixed_20260911140243.md) | 25 |
| 2026-09-11（第十五轮 P16 系列逐文件全量检查与修复：Shop 运行时表角色隔离复合主键、Combat 套装钩子注入与暴击口径、Inventory 伤害型物品结算契约、Equipment 能力标签兜底与后台字段、Bus 分组注销、Audio BGM 淡变复位、Console/CombatLog 加固） | [fixed_20260911121707.md](./fixed_20260911121707.md) | 9 |
| 2026-09-10（第十四轮 P15 系列全量修复：Combat/Boss、Character、Equipment、Inventory/Item、Skill、Shop/Quest、Exploration/Map、Enemy、Log/Bus/Game/Base、Data、Admin 核心与 UI、Console/Services/Utils、Audio/Animation/坐骑、弹窗、视图、Admin UI） | [fixed_20260910173134.md](./fixed_20260910173134.md) | 194 |
| 2026-09-09（第十三轮 P14 系列收尾：Combat / Character / Equipment / Inventory / Exploration / Enemy / Shop / Boss / Audio / Data / Log / Config / Utils / Components） | [fixed_20260909104045.md](./fixed_20260909104045.md) | 44 |
| 2026-08 全月（怪物 ID 规范化 / 宠物 / 商店 / 战斗系统五阶段 / 架构重构 / 第一至十二轮全量审查） | [archive_2026_08.md](./archive_2026_08.md) | 约 524 |
| 2026-07 及更早 | [archive_2026_07.md](./archive_2026_07.md) | — |

---

## 本轮基线（第十九轮开轮）

| 项 | 结果 |
|------|------|
| `vue-tsc --noEmit` | 0 错误 |
| `eslint src test --ext .ts,.vue` | **0 error** / 107 warnings（自第十八轮 P18-030 起门禁即为「0 error」，本轮直接以「0 error」作为通过判据；107 条 warning 全为存量 `no-explicit-any` / `no-unused-vars`） |
| `vitest run` | **250 文件 / 6923 用例全绿**（第十八轮第五批修复后基线，第十九轮审查开始前复测一致） |
| 取证口径 | 本轮候选 37 条、剔除 4 条，剔除原因全部是「数据不可达」或「口径本为设计意图」。固化三条判据：① 以代码可达性为前提的推断，必须先在**全量 `src/data`** 里确认存在驱动该分支的配置条目，否则只算口径缺口、计入「不成立方向」（P19-N05 / N06 / N07）；② 「异步入口无互斥」不等于重复执行，必须确认幂等门禁所依赖的字段**确实在 `await` 之后才变更**（P19-010 / 011 / 033 成立；P19-N26 因门禁字段在 await 前同步变更而不成立）；③ 生命周期类缺陷的判据是「注册方与注销方是否同一生命周期、单例内存态是否随角色重建」（P19-006 / 007 / 008），与「有没有漏 dispose」是两回事（P19-N25）。 |
