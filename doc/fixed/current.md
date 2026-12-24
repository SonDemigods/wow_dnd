# 当前待修复问题

> 最近批次：**第二十一轮 全量玩法逻辑深审（十一组并行取证 + 主代理逐条回读复核）**，原登记 **58 项**（P1 2 项 / P2 27 项 / P3 29 项）；另有**当前不可达的潜在缺陷 7 项**单列末节登记表，不计入本轮修复项（该表随历批复核持续追加，现已至 N13）。**第十四批收口 P21-012 时在同族面板上发现 1 项未修缺口，新登记 P21-059**，故本轮编号止于 P21-059；**原登记的 58 项（P21-001 ~ 058）与第十四批新登记的 P21-059 已于第十五批全部清零，本轮在册 0 项**
> 修复进度：**已清零 58 项**（第一批 P21-001 / 002 两项 P1 + 第二批 P21-003 / 004 / 022 / 023 / 049 + 第三批 P21-005 / 006 / 010 / 050 / 011 + 第四批 P21-007 / 008 / 009 / 030 / 038 / 039 / 040 + 第五批 P21-016 / 017 / 018 / 019 / 020 / 043 / 046 / 048 + 第六批 P21-013 / 014 / 015 / 036 / 051 + 第七批 P21-021 / 025 / 053 + 第八批 P21-052 / 054 + 第九批 P21-026 / 027 / 028 / 058 + 第十批 P21-024 / 029 / 031 / 032 / 033 / 034 / 035 + 第十一批 P21-037 / 041 / 042 + 第十二批 P21-044 / 045 / 047 + 第十三批 P21-055 / 056 / 057 + 第十四批 P21-012 + 第十五批 P21-059），**原登记 58 项与第十四批新登记的 P21-059 共 59 项全部清零，本文件剩余待修复 0 项**；已修前七项见 [fixed_20261118090335.md](./fixed_20261118090335.md)，第三批五项（被动词条消费方接线、日志边沿播报、召唤单源扣费、集中值起手缺口、增益减益展示口径）见 [fixed_20261119084654.md](./fixed_20261119084654.md)，第四批七项（宠物范围技能与职业归属门禁、撕咬特效事件、重召冷却可见性、宠物先攻速度口径、形态切换治疗基数）见 [fixed_20261119134607.md](./fixed_20261119134607.md)，第五批八项（敌方技能系数缺省与标定带闸、总倍率闸补狂暴乘区、机制类型枚举门禁、后台字段合法样例与枚举校验、引用图三条高危删除边、天赋效果白名单单源、机制参数回传、基础阶段死配置判据）见 [fixed_20261119162300.md](./fixed_20261119162300.md)，第六批五项（可穿戴门禁单源化（等级 + 职业，穿戴 / 取池 / 入袋三侧共用）、战利品池升级即时重建、穿戴失败原因直显、任务交付前置预检）见 [fixed_20261123085648.md](./fixed_20261123085648.md)，第七批三项（探索通关 latch 与 map 落库同生共死、地图写库同代校验防跨角色覆盖、探索位置回退与格子回滚同口径）见 [fixed_20261123090802.md](./fixed_20261123090802.md)，第八批两项（任务与通关发奖「未确认不落账」、地图持久化失败暴露面）见 [fixed_20261123091653.md](./fixed_20261123091653.md)，第九批四项（版本闸门的盖章归属与落库结果的可消费性）见 [fixed_20261123095128.md](./fixed_20261123095128.md)，第十批七项（冒险日志渲染上限、旁路开战的遮罩入口、效果图标表补漏、先攻重建的尸体过滤、结果遮罩自动关闭时点、`v-for` key 身份、渲染期 Store 兜底）见 [fixed_20261123111236.md](./fixed_20261123111236.md)，第十一批三项（套装进度接入装备面板并修 `partsStatus.itemId` 的错标语义、天赋 tooltip 三处英文 id 泄漏与两份资源中文名表分叉、技能解锁判据四侧单源化）见 [fixed_20261123161905.md](./fixed_20261123161905.md)，第十二批三项（萨满套装「元素伤害」口径统一为魔法伤害并把修正种类收成联合、`BossRuntimeState` 两个有写无读的幽灵字段删除、Boss 召唤放弃入场时的孤儿实例四处一并回滚）见 [fixed_20261124135119.md](./fixed_20261124135119.md)，第十三批三项（数值标定遗留的 `baseLevel` 豁免集三闸、幼龙最差 TTK 棘轮与「不改面板」的核定、含技能伤害的不变量 D 与 `BOSS_TTK_MIN_TURNS` 反向下限）见 [fixed_20261124153404.md](./fixed_20261124153404.md)，第十四批一项（**推翻第三批「战斗外一份词条列表都拿不到」的判定**：被动 / 天赋 / 套装三源在战斗外全部可达，故建 `playerStatModifiers` 三源共用构造层并把面板暴击率接到结算同一个函数 `resolvePlayerCritChance`，附来源分解 tooltip）见 [fixed_20261125093539.md](./fixed_20261125093539.md)，第十五批一项（面板闪避率 / 治疗增效接同源：闪避新增百分点出口 `resolvePlayerDodgeChancePoints`、治疗把两处结算各写一份的三项式收成 `resolvePlayerHealBonusPercent` 单点；**本轮清单就此清零**）见 [fixed_20261125130903.md](./fixed_20261125130903.md)
> 本轮方法：**十一组并行只读深审**（回合调度与状态机 / 伤害管线与效果系统 / 玩家动作与职业资源 / 敌方 AI 与 Boss 机制 / 宠物与德鲁伊形态 / 角色属性天赋与展示口径 / 装备套装物品背包 / 数据层标定与引用完整性 / 战斗外围奖励与经济循环 / 展示层与战斗入口 / **存档与持久化链路（历轮首次专项）**）+ 主代理逐条回读源码复核 + 在 `src/data` 定位驱动条目
> 取证口径：**P1 两项与 P2 二十七项已由主代理逐行回读源码确认**（含 `CombatPopup.vue:1123-1128`、`useCombatAnimations.ts:152-170 / 345-362`、`useCombatState.ts:150-152`、`usePlayerAction.ts:317`、`useEnemyAction.ts:348`、`usePlayerSkill.ts:205 + 230-245`、`usePetAction.ts:538`、`config_skills.ts:709`、`config_skills.ts:2981`、`validate.ts:969`、`exploration/store.ts:300-309`、`useLootHandler.ts:226-237`、`usePassiveSkills.ts:151-185`、`useSkillDisplay.ts:126-157`、`icons.ts:53-70`、`PetCodexPopup.vue:92-101`、`quest/store.ts:1053-1065`、`map/store.ts:98-110`、`console/commands/combat.ts:70` 等）；P3 二十九项为审查组给出、主代理抽样确认的展示层 / 口径 / 卫生类问题，其中**标定三项（P21-055 ~ 057）沿用第 / 五批登记的遗留量化口径**
> 往轮定位：第二十轮 37 项已于 2026-11-16 全部清零并归档（七批，最新 [fixed_20261116114407.md](./fixed_20261116114407.md)），本文件不再保留其待修复条目；历轮「已核对且判定不成立的方向」（P19-N\*、P20-N\*）随各批归档留存，本轮新增的 N 表见文末
> 本轮主线：第二十轮收口的是「契约漂移」与「玩法未接线」。本轮暴露的是**「UI 侧的状态机盲区」与「事实到了引擎里但没到玩家眼前」的对称面——以及一块从未被审过的地：持久化链路**。三处最值得注意：① 回合门禁的复位条件把 `'pet'` 这个第三态漏掉了（P21-001 直接把战斗锁死）；② 伤害特效层在「目标已不存在」时回落到玩家卡（P21-002，击杀最后一击飘在玩家自己身上）；③ 发奖与落库的先后口径在**探索 / 任务 / 地图 / 播种 / 角色分节**五处各自为政，通关 latch 甚至先置位再落库，失败后永久无重试入口（P21-021、P21-026、P21-028）
> 归档目录：[doc/fixed/](./)

---

## 分类索引

> 已修条目（第一批 P21-001 / 002、第二批 P21-003 / 004 / 022 / 023 / 049、第三批 P21-005 / 006 / 010 / 011 / 050、第四批 P21-007 / 008 / 009 / 030 / 038 / 039 / 040、第五批 P21-016 / 017 / 018 / 019 / 020 / 043 / 046 / 048、第六批 P21-013 / 014 / 015 / 036 / 051、第七批 P21-021 / 025 / 053、第八批 P21-052 / 054、第九批 P21-026 / 027 / 028 / 058、第十批 P21-024 / 029 / 031 / 032 / 033 / 034 / 035、第十一批 P21-037 / 041 / 042、第十二批 P21-044 / 045 / 047、第十三批 P21-055 / 056 / 057、第十四批 P21-012、第十五批 P21-059）已随批移出本文件；**本轮在册 0 项**（P21-059 为第十四批新登记，不在原 58 项之列）

| 类别 | 编号 | 项数 |
|------|------|------|
| —（全部已清零） | 原登记 P21-001 ~ 058 + 新登记 P21-059 共 59 项已随十五批全部交付 | **0** |

---

## P1（已清零）

第一批的两项 P1 **P21-001**（宠物回合接回玩家回合时 UI 行动门禁永不复位，战斗被锁死）与 **P21-002**（击杀最后一击的伤害飘到玩家自己卡上）已于 2026-11-18 修复并归档，明细见 [fixed_20261118090335.md](./fixed_20261118090335.md)。本轮**不再有 P1 待修复项**。

---

## P2（已清零）

P2 唯一在册项 **P21-059**（面板闪避率 / 治疗增效不含被动与套装来源，第十四批修 P21-012 时新登记）已于 2026-11-25 由第十五批修复并归档，明细见 [fixed_20261125130903.md](./fixed_20261125130903.md)。交付要点：闪避导出百分点出口 `resolvePlayerDodgeChancePoints`（概率出口改为复用，等价），治疗把 `usePlayerSkill` 与 `usePlayerItem` **各写一份**的三项式收成 `resolvePlayerHealBonusPercent` 单点、三处改调用，面板三项（暴击 / 闪避 / 治疗）全部走同源函数并各带来源分解提示。

核定与原登记的两处出入（详见归档第二节）：其一，治疗套是 **2 个套装 × 3 档 = 6 条**（登记时记成 3 档）；其二，「接线成本一行」不成立——对概率做 `× 100` 反算会掉精度（`0.29 × 100 = 28.999999999999996`），且治疗三项式已有两份副本。

**口径边界（勿再按同族登记）**：面板四项强度 / 韧性显示的是六维派生值，而 `physical_attack_multiplier`、`physical_defense_multiplier` 一类词条作用于伤害管线乘区而非属性表，二者无量纲对应关系，不进面板是设计口径；战斗外无目标 ⇒ `target_hp` 类条件词条不计入，与战斗内同口径。两条均见 [fixed_20261125130903.md](./fixed_20261125130903.md) 第二 / 五节。

## P3（已清零）

P3 共 29 项，已随第一至第十三批全部移出本文件。最后一批（**第十三批** P21-055 / 056 / 057，第 / 五批顺延的数值标定遗留）的核定结论是「**三项原述的修复方向均不采纳，现网无可修的数值缺陷**」：`baseLevel` 补声明会把五个散布 Boss 的其余区域全部判越级、幼龙面板由 22 个区域共用而下调面板会制造反向失衡、tier 放大经实测确认落在可胜带内。交付为 `BOSS_TTK_MIN_TURNS = 3` 反向下限、不变量 D（含技能伤害的 TTK 带）、全局最差值棘轮、`baseLevel` 豁免集三闸，明细见 [fixed_20261124153404.md](./fixed_20261124153404.md)。

**原登记的 58 项（P21-001 ~ 058）已于第十四批全部清零，第十四批新登记的 P21-059 已于第十五批清零**；本文件**在册 0 项**，第二十一轮十五批全部交付完毕。


---

## 潜在缺陷（当前不可达，登记不修）

> **N13 已于 2026-12-24 修复**（`baseLevel` 面板锚定 + 存档字段回填），明细见
> [fixed_20261224092420.md](./fixed_20261224092420.md)；本表其余项仍为不可达登记。

| # | 位置 | 说明 |
|---|------|------|
| N1 | `effects/handlers/index.ts:28-55` | `thorn` 有枚举 / 中文名 / 图标 / 增益分类但未注册 handler，仅靠 `pipeline.ts:232-241` 旁路生效；`src/data` 无任何条目产出 `type:'thorn'`（`druid_thorns` 是直伤技能）。属已登记长线课题。 |
| N2 | `effects/pipeline.ts:90` | `Math.max(1, ...)` 抬零需 `rawDamage = 0`，玩家 / 敌人攻击力与技能系数经 P20-036 零数值闸后无 0 值来源。 |
| N3 | `effects/container.ts:127-131` | additive 满层用弱值覆盖强值且 `outcome` 仍报 `ignored`；全库除 `useEnemyAction.ts:968` 的 `replace` 外无 `stackStrategy` 配置。 |
| N4 | `effects/handler.ts:223` | `types` 中的 `attack` / `flee` 无消费方（`store.ts:597 / :602` 只取 `skipTurn` 与 `'skill'`），现网无「只禁 flee / 只禁 attack」的效果值（P20-N15 已覆盖）。 |
| N5 | `combat/resources/skillResource.ts:44 / :60` | `resourceType` 缺失对应系统时免费施放；数据侧无错配条目。 |
| N6 | `usePlayerItem.ts:257` | 物品击杀后重读 `currentTarget` 传给 `checkBossRevive`，死者已被换掉（对比 `usePlayerAction.ts:401`、`usePlayerSkill.ts:618` 用的是进入函数时捕获的 target）。`canRevive` 唯一写入点 `boss/engine.ts:198`，`src/data` 无 `revive` 机制条目 → 不可达。 |
| N7 | `pets/store.ts:328-331` | `importPetData` 直投存档 id，未过 `filterPetIdsByOwner`；`pets/service.ts:38-44` 未知 id 落到 `HUNTER_PETS[id]` 得 `undefined`，召唤窗渲染 `pet.name` 即崩。现网天赋 / 任务均为合法 id。 |
| N8 | `skill/service.ts:318 canLearnSkill` | 仍只看 `unlockLevel`，未并入第十一批的 `isSkillUnlocked` 单源判据：`active_unlock` 语义是「解锁即可用」，学习要消耗技能点并提升 rank，不是同一判定；且唯一一条 `active_unlock` 的等级前置（≥20 级）远晚于目标技能 `unlockLevel: 10`，「学不了」侧现网同样不可达。第十一批归档第二节。 |
| N9 | `item/descriptors.ts:31`、`character/talents/service.ts STAT_LABELS`、`TalentsPanel.vue:217` | 六属性中文名仍有 3 份同义表，其中天赋面板那份带 `?? k` 裸键兜底但不可达（`effectSummary.statBonuses` 的键受 `TalentEffect.stat: keyof Stats` 与 P21-043 白名单闸双重约束）。合并需让 character 模块依赖 item 模块的 UI 描述层，收益不抵耦合，留作长线。 |
| N10 | `item/descriptors.ts describeSetProgress` | 部件行槽位名取 `SLOT_CONFIG`（「主手」「副手」），装备面板槽位网格自持「主手武器」「副手武器」。现网 39 套全为 `armor_set`（5 件护甲），两侧护甲槽名一致，武器套尚不存在 ⇒ 不构成现网缺陷。 |
| N11 | `effects/handlers/dot.ts:12-32` | DOT `onTick` 直接返回 `effect.value × BURN_DAMAGE_MULTIPLIER`，不进伤害管线 ⇒ 一切加成型词条（`bonus_*_percent` / 攻击倍率 / 套装 passive 修正）对 `poison` / `burn` 跳伤害一律无效。就第十二批 P21-044 而言，萨满「烈焰震击」的 `burn`（`config_skills.ts:1830-1840`）拿不到「魔法伤害 +12%」，改文案后描述对 DOT 仍是过度承诺。修它要先定「DOT 是否该吃加成」的全局数值口径（牵制全部 13 职业），属长线。第十二批归档第五节。 |
| N12 | `useBossMechanics.ts:325` | `debuff_aura` 的 `String(params?.debuffType ?? 'attack_down')` 对 `debuffType: ''` 会把空串直接当 `EffectType` 用（原 engine 侧写入点是 `||`，空串回落默认；该差异随第十二批删除写入点后只剩这一处）。现网 `config_bosses.ts` 4 处 `debuff_aura` 全为 `'attack_down'` ⇒ 不可达；要收口应并入 P21-043 那类参数白名单闸，第十二批不另加。 |
| N13 | `map/service.ts:86` + `enemy/service.ts generateEnemyStats` | **已修（N13，2026-12-24，见 [fixed_20261224092420.md](./fixed_20261224092420.md)）**：原登记为散布 Boss 无等级缩放——同一份模板面板被多个区域共用，运行时敌人等级只取区域 `levelRange[0]`。实测幼龙（22 区 / Lv1~20，一份 `maxHp:180 / 物攻:35`）在 Lv1 赤岩谷要玩家打 22 回合、在 Lv14~Lv17 只有 6~7 回合，两端差 3.7 倍；亡灵骑士 / 巨魔战王 / 恶魔领主 / 暗影刺客同构（跨度 10~19 级）。`baseLevel` 本可用于按基准等级重标定面板，但它在 `src` 无属性缩放读路径。根治需给散布 Boss 加「按区域等级重标定」或改分档多份模板，牵制 `generateEnemyStats` 缩放系数与全部区域配置，属引擎级长线。P21-055 / 056 的「不采纳」结论均以此为前提，第十三批已用棘轮 + 事实钉定把它变成可见约束。第十三批归档第五节。 |

---

## 修复建议顺序

1. **已完成（2026-11-18，见 [fixed_20261118090335.md](./fixed_20261118090335.md)）** —— **第一批（两项 P1，先止卡死与谎报，已交付）**：交付 P21-001（回合门禁第三态）→ P21-002（末击杀伤害归位）。两项都是单点守卫改动，回归面小、体感收益最大。
2. **已完成（2026-11-18，见 [fixed_20261118090335.md](./fixed_20261118090335.md)）** —— **第二批（结算与写入正确性，五项已全部交付）**：交付 P21-003（proc 容器 `??=`）→ P21-004（减伤前移到护盾前，需与 P20-N14 的乘区一致性表同步更新）→ P21-022（玩家侧归零不谎报 + 给原因）→ P21-023（`skipTurn` 契约化，顺带成为第五个 `notifyRejectedAction` 调用点）→ P21-049（命中后钩子共享块）。
3. **第三批（配置词条消费方与展示口径）✅ 已于 2026-11-19 交付**：P21-005 → P21-006 → P21-010 → P21-050 → P21-011 共五项，归档见 [fixed_20261119084654.md](./fixed_20261119084654.md)。**P21-012 经复核不在本批做**——原列的「与 P21-012 共用一次入参合成函数重构」不成立（战斗外拿不到词条列表），已在该条目内写明前置，挪入面板口径批。**第十四批（2026-11-25）推翻了本条补记的核心判断**——「战斗外面板一份都拿不到」不成立：被动读的是 `configCache` 配置缓存、天赋那句 `ctx.talent.statModifiers` 本身只是 `talentStore.effectSummary.statModifiers` 的透传、套装钩子只依赖 `equipmentStore.activeSetBonuses`，三者战斗外全部可达，缺的只是与战斗内同式的构造函数。P21-012 已按「三源共用构造 + 面板同源」交付，见第 9 条与 [fixed_20261125093539.md](./fixed_20261125093539.md)；本条补记中「反向并入 `attributes` 会二次计入五条路径」的判断仍然成立，该方向至今未采纳。
4. **第四批（宠物与形态）✅ 已于 2026-11-19 交付**：P21-007（宠物范围技能补 AOE 分支 + 每目标 0.8 分摊）→ P21-008（用户 TODO：图鉴与进度分母按职业收口，职业映射收口到 `getPetOwnerByClassId`）→ P21-009（解锁侧职业与存在性双闸，被拒不播奖励日志）→ P21-030（撕咬补发 `COMBAT_DEAL_DAMAGE`）→ P21-038（重召冷却在召唤窗可见并预先标灰）→ P21-039（宠物先攻吃 `getSpeedMod`）→ P21-040（形态切换治疗按基础上限结算、日志用实际增量），归档见 [fixed_20261119134607.md](./fixed_20261119134607.md)。
5. **第五批（掉落与经济，含用户 TODO 第 1 行）✅ 已于 2026-11-23 作为执行的「第六批」提前交付**：P21-013 → P21-014 → P21-015 → P21-036 → P21-051 共五项，归档见 [fixed_20261123085648.md](./fixed_20261123085648.md)。提前的原因：用户 TODO 第 1 行（装备掉落不合理）落在本批，且第六批的「数值标定三项」需要本批掉落门禁先落判据；掉落三项已在同一次改动里收口为「穿戴 / 取池 / 入袋三侧共用 `equipment/service.checkEquipWearable` 单源判据」，区域池与 Boss inline drops 的分叉面已消除。
6. **第六批（配置校验与标定，先落判据再调平）——其中的配置校验八项 ✅ 已作为执行的「第五批」于 2026-11-19 提前交付**：P21-016（`death_grip` 补 coefficient，缺省改为标定带中位值并加校验闸）→ P21-017（判据④补 `enrage` 乘区）→ P21-018（`BOSS_MECHANIC_TYPES` 枚举门禁 + 引擎兜底告警）→ P21-019（后台合法样例 + `jsonEnums` 枚举校验）→ P21-020（引用图三条高危删除边）→ P21-043（天赋效果白名单单源）→ P21-046（机制参数回传本体）→ P21-048（基础阶段死配置判据），归档见 [fixed_20261119162300.md](./fixed_20261119162300.md)。提前的原因：原第三批遗留的「面板口径」需要「战斗外玩家词条来源」的前置设计、无法与本批并行，故先落配置层闸口；**数值标定三项（P21-055 / 056 / 057）仍在册**，等这批判据全部落地后再统一调平。**续批（执行的第十三批）✅ 已于 2026-11-24 交付**：三项原述的修复方向经逐条回读**均不采纳**，本批**零数值改动**——① P21-055 的「补声明」会把五个散布 Boss 的其余区域全部判越级（幼龙 22 区 / Lv1~20、亡灵骑士 7 区 / Lv4~20、巨魔战王 8 区 / Lv4~17、恶魔领主 7 区 / Lv10~20、暗影刺客 4 区 / Lv7~17），且 `baseLevel` 在 `src` 无属性缩放读路径 ⇒ 补声明不改变任何数值，`continue` 是 P20-003④ 已文档化的缺省语义而非漏覆盖；真残余是**豁免集无人守**，交付三道闸（未声明者恰等白名单五 id / 豁免者必须真跨 ≥2 个等级档起点 / 声明者 54 处配对全部被区域覆盖）。② P21-056 的 TTK=22 **未违反任何不变量**（上限 30、玩家可扛 26 发），且计入技能后降到 16、余量更大；「降幼龙面板」会把共用的 Lv10~Lv17 的 8 档（TTK 已 6~7）推向速杀，「换非 Boss 首遇」只让一个新手区少个 Boss 而不解结构性问题 ⇒ 交付最差值棘轮（允许改善禁止恶化）+ 持有者归属钉定 + 「同面板跨 12 档」事实钉定。③ P21-057 三项事实全部成立 ⇒ 新增 `BOSS_TTK_MIN_TURNS = 3` 反向下限与**不变量 D**（tier 探针存在性、tier 端点放大倍数落带、两端点遭遇含技能 TTK 落带、全量 Boss 遭遇两种口径落带；交替口径 = 每 2 回合「1 普攻 + 1 技能」），共 15 条新用例，归档见 [fixed_20261124153404.md](./fixed_20261124153404.md)。**数值标定线就此收口**，散布 Boss 的等级缩放登记为 N13。
7. **第七批（持久化与落库口径）——其中的持久化原子性三项 ✅ 已于 2026-11-23 交付**：P21-021（探索通关 latch 改 `await` 并回读 map 侧 `completedZones` 区分「幂等拦截」与「落库已回滚」，5 处调用点全部收口）→ P21-025（map 三个写库入口统一 `stateOwnerCharacterId` 同代校验；清单的「改整表覆盖为合并写」经复核**不采纳**，理由见归档第一节）→ P21-053（`movePlayer` 按「本次是否新产生落库失败」区分 `revealGrid` 的双义 false 并一并回退位置），归档见 [fixed_20261123090802.md](./fixed_20261123090802.md)。**续批（执行的第八批）✅ 已于 2026-11-23 交付**：P21-052（任务接取 / 提交 / 放弃三处状态写入与地图通关发奖逐项 `await`，未确认落库与到账即不宣称成功，其中的宠物解锁段已由第四批 P21-009 收口）→ P21-054（按第七批重述的残余缺口交付：四个未接线视图方法改 `await` 并回传结果，地图新增 `persistFailed` + `clearPersistError` 并由 `MapView.vue` 提示一次；原述的 `addUnlockedZone` 不存在、通关与解锁两段已被 P19-024 / P20-029 收口），归档见 [fixed_20261123091653.md](./fixed_20261123091653.md)。**续批（执行的第九批）✅ 已于 2026-11-23 交付**：P21-026 → P21-027 → P21-028 → P21-058 连同第三批遗留 `L-P21-005b`「配置表改动不回灌既有存档」合批交付。四项原述经逐行回读**三项已过时**（播种早已整事务且标志同事务写入、`saveGameState` 的读-改-写早在 rw 事务内且地图写的是 `runtime_mapState` 另一张表、角色档早已单行整写而 P15-118 有回滚），本批按真缺陷交付：① `writeInitFlag` 代盖 `seedFieldBackfillVersion` 使 P18-015 字段回灌对「无 `seedDataVersion` 的老存档」从未执行（正是 L-P21-005b 的闸门漏洞，盖章权已收归 `backfillSeedFields` 独占，并在 `config/version.ts` 写死三条回灌通道对号入座表）；② `persistCharacter` 内部 catch 吞掉写库失败，使第八批的「await + try/catch 后才宣称到账」实际咬合不上——改回传布尔并由地图通关发奖 / 任务领奖消费；③ 迁移注册表补 `validateMigrationChain` 结构门禁（死循环 / 越界 / 重复起点）与「`DATA_VERSION` 每 +1 必须有且仅有一条该步迁移」的版本闸门测试；④ P21-027 / 028 原述以三条并发门禁测试永久钉死。归档见 [fixed_20261123095128.md](./fixed_20261123095128.md)。**持久化与落库口径线本批收口，无在册待修**。
8. **第八批（展示层与渲染卫生）——前段 ✅ 已作为执行的「第十批」于 2026-11-23 交付**：P21-024（冒险日志面板渲染裁到固定条数 + 折叠占位，数据侧上限与分页游标一律不动）→ P21-029（新增 `UI_REQUEST_COMBAT_OVERLAY`，控制台 `spawn` 与探索入口共用 `showCombat` 的唯一写入点，并显式传 `{ lootPool: null }`）→ P21-031（`EFFECT_ICONS` 补 `taunt` + 与 `EffectType` 全集的双向键集断言）→ P21-032（先攻重建改读 `aliveEnemies`，尸体不再重占顺位）→ P21-033（新增 `COMBAT_RESULT_FINALIZED`，自动关闭倒计时改挂最终盖章，并补 `combatLoot` 跨 `cleanup` 回填）→ P21-034（13 处点名中 5 处换语义身份，其余 8 处 index 即身份，逐处判据见归档第三节）→ P21-035（组件侧 `??` 兜底 + 渲染期 Store 方法的同形默认桩 + Store 返回契约测试），归档见 [fixed_20261123111236.md](./fixed_20261123111236.md)。**续批（执行的第十一批）✅ 已于 2026-11-23 交付**：P21-037（套装进度区块接入装备面板，文本走 `describeSetProgress` 单出口；并修 `setService.isPartEquipped` 在部件不匹配时仍回传同槽位别家装备 id 的错标语义——现网 39 套的 195 个 `parts` 全部声明 `itemId`，走的正是这条路径）→ P21-041（资源中文名收成 `Record<ResourceType, string>` 单源表，原 `useCombatUiHelpers` 自持表**缺 `rune` 键**且把 `runic_power` 错标为「符文」；技能名改由 `SkillNameResolver` 注入，解析不到回落中文短语而非裸 id；`labels` 改 `satisfies` 全键表、`STAT_LABELS` 收成 `Record<keyof Stats, string>`，两处裸枚举兜底一并根治）→ P21-042（新增 `skill/service.isSkillUnlocked` 解锁判据，施法 / UI 可用性 / 列表展示 / 技能栏装备四侧共用；原述后果经量化**现网不可达**——唯一一条 `active_unlock` 需树上 ≥21 点即等级 ≥20，远晚于目标技能 `unlockLevel: 10`），归档见 [fixed_20261123161905.md](./fixed_20261123161905.md)。**本批仍在册的续项**：P21-044 → P21-045 → P21-047（Boss 与套装口径族）；P21-012 见第 3 条的前置说明，不并入本批。**续批（执行的第十二批）✅ 已于 2026-11-24 交付**：P21-044（原述的「按元素伤害类型分流」经回读**判为不可行**——`DamageType` 只有 `physical | magical`，全库 `element` 在 combat 模块只命中本条套装自身的标识符，管线阶段 1.5 只能二选一；且套装受 `classRestriction:'shaman'` 限定，萨满 9 条 `magic_damage` 技能全是元素主题，现网无可观测偏差 ⇒ 按「口径统一」交付：配置描述 + triggerId + modifier + 聚合字段四侧改为「魔法伤害」，并把 `SetBonusIntent['modifier']` 由 `string` 收成 `SetBonusModifier` 联合根治「未命中即静默丢弃」；套装名不改，理由见归档第二节）→ P21-045（两字段与其写入点删除；「改读 runtime」经复核**不采纳**——runtime 字段无清除时机，把它捧成唯一口径等于把过期值升级为权威值）→ P21-047（同类孤儿路径实为**三条**：`!slot` 分支、`!== 'fighting'` 早退、以及原 `catch` 回滚从不 `deleteEnemy`；后果由「场内半成品」升格为**跨战斗泄漏**，因为缓存回收只按 `state.enemyIds` 逐个删。交付 `IBossContext.removeMinion` 撤销入口 + `discardMinion` 四处一并回滚），归档见 [fixed_20261124135119.md](./fixed_20261124135119.md)。**展示层与渲染卫生线就此收口**，本轮在册仅剩 P21-012（前置见第 3 条；已于第十四批交付，并在该批新登记同族的 P21-059）。
9. **第十四批（面板与结算同源，原清单收尾）✅ 已于 2026-11-25 交付**：P21-012 单项，归档见 [fixed_20261125093539.md](./fixed_20261125093539.md)。交付四件：① 新增 `combat/composables/helpers/playerStatModifiers.ts` 纯函数层，把「被动条件求值 + 被动词条过滤 + 套装 passive 意图收集与聚合 + 三源合成」收成战斗内外共用的**唯一构造函数**（只 import `equipment` 深路径，不经桶文件）；② `usePassiveSkills.evaluateCondition / getStatModifiers` 与 `useSetBonusHooks` 的 `collectIntents / setBonusModifiers / getPassiveStatModifiers` 全部改委托（行为等价，`SetBonusModifiers` 收敛为别名，P15-213 的 passive 时机上报随函数迁移保持）；③ `critCalc` 导出 `extractCritChancePoints` 与 `resolvePlayerCritChance`（钳制与非有限值归 0 单点），`rollPlayerCrit` 改为调用它；④ `CharacterOverview.vue` 暴击率改读 `resolvePlayerCritChance(面板属性, 战斗外三源词条)` 并加 `:title` 来源分解（基础 / 被动 / 天赋 / 套装）。**零战斗数值改动**：结算侧五条路径一行未动，变化只在展示侧向结算对齐。核定要点：三条暴击被动全部无 `condition`，全库带条件的 `stat_modifier` 只有 `hp < 0.3`（猎手闪避）与 `target_hp < 0.2`（战士 / 盗贼物攻）两类、无一挂暴击 ⇒ 面板修复后与结算是**精确等值**而非近似。新增 20 例（含「面板值 ÷100 逐位等于 `rollPlayerCrit` 递给 RNG 的概率」这条同源回归闸）与 3 例组件级断言，既有断言零放宽。**同族新登记 P21-059**（面板闪避率 / 治疗增效仍只显示基础值，接线成本一行；已于第十五批交付）。
10. **第十五批（面板三项同源收口，本轮最后一批）✅ 已于 2026-11-25 交付**：P21-059 单项，归档见 [fixed_20261125130903.md](./fixed_20261125130903.md)。交付三件：① `dodgeCalc` 新增百分点出口 `resolvePlayerDodgeChancePoints`（钳制 [0,100]、基础值非有限归 0），概率出口改为「百分点 ÷ 100」等价复用——面板若对概率做 `× 100` 反算会掉精度（`0.29 × 100 = 28.999999999999996`，`Math.floor` 少一个百分点），该事实由测试钉住；② 治疗乘区的三项式（面板 `healBonus` + 套装加性小数 ×100 + `extractHealBonusPoints(词条)`）此前在 `usePlayerSkill.ts:787-792` 与 `usePlayerItem.ts:109-115` **各写一份**，收成 `resolvePlayerHealBonusPercent` 单点并三处改调用（等价重构，两处既有用例一字未改即通过；不做上限钳制，`HEAL_BONUS_DIVISOR` 的除法留在调用方）；③ 面板闪避率 / 治疗增效改绑同源函数，三项提示共用 `sourceTooltip`（只列非零来源、不写合计行以免在展示侧复制算式），展示取整统一 `floor → round`（对整数输入等价，暴击率断言无回归）。核定出入两处：治疗套实为 **2 套 × 3 档 = 6 条**（登记时记成 3 档）、「接线成本一行」不成立。**并钉定口径边界**：`physical_attack_multiplier` 一类乘区词条与面板四项强度 / 韧性无量纲对应关系，不进面板是设计口径，后续勿再按同族登记。**本轮清单在册 0 项**。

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
