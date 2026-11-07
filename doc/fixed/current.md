# 当前待修复问题

> 最近批次：2026-11-05 第十八轮 全项目玩法逻辑一致性与流程完整性复查，共 **30 项**（P1 3 项 / P2 12 项 / P3 15 项）；已分五批修复归档并**全部清零** —— 第一批「数据落库字段丢失」4 项（P18-001 / 002 / 003 / 015）、第二批「可刷取与经济 / 边界校验」5 项（P18-005 / 006 / 007 / 019 / 022）、第三批「口径一致性 / 边界钳制 / 无读路径配置」5 项（P18-004 / 011 / 012 / 013 / 025）、第四批「状态流转断层 / 先变更后校验 / 交互缺口」11 项（P18-008 / 009 / 010 / 014 / 016 / 017 / 018 / 020 / 021 / 028 / 029）、第五批「架构卫生」5 项（P18-023 / 024 / 026 / 027 / 030），**剩余 0 项**
> 本轮方法：五组并行深审（战斗核心 / 成长与物品 / 玩法循环 / 数据与配置 / UI 与横切）+ 主代理逐条回读源码复核；跨组独立命中同一问题（如装备 `effects` 落库缺失）视为高置信
> 定位说明：第十七轮 31 项与第十八轮 30 项均已全部清零并归档（见文末「已修复批次」）；下一轮为新一轮全量审查，本文件将重新填充
> 归档目录：[doc/fixed/](./)

---

## 分类索引

> 五批条目行已全部移出：
> 第一批见 [fixed_20261106085013.md](./fixed_20261106085013.md)、第二批见 [fixed_20261106103733.md](./fixed_20261106103733.md)、
> 第三批见 [fixed_20261106132321.md](./fixed_20261106132321.md)、第四批见 [fixed_20261107103726.md](./fixed_20261107103726.md)、
> 第五批见 [fixed_20261107105215.md](./fixed_20261107105215.md)。
> **第十八轮 30 项已全部清零，故本文件不再有分类索引与条目正文**；下方保留「修复建议顺序」「验证后排除项」「设计保留项」与本轮基线，供下一轮审查沿用。

---

## 修复建议顺序

1. ~~**第一批（数据损坏，须先做）**：P18-001 → P18-015（字段级补齐，是 P18-001 在老存档上生效的前提）→ P18-002 → P18-003~~ —— **已完成**（[fixed_20261106085013.md](./fixed_20261106085013.md)）
2. ~~**第二批（可刷取与经济）**：P18-005 → P18-006 → P18-007 → P18-022 → P18-019~~ —— **已完成**（[fixed_20261106103733.md](./fixed_20261106103733.md)）
3. ~~**第三批（口径一致性）**：P18-004 → P18-011 → P18-012 → P18-013 → P18-025~~ —— **已完成**（[fixed_20261106132321.md](./fixed_20261106132321.md)）
4. ~~**第四批（状态流转与交互断层）**：P18-008 → P18-016 → P18-017 → P18-014 → P18-009 → P18-010 → P18-020 → P18-021 → P18-018 → P18-028 → P18-029~~ —— **已完成**（[fixed_20261107103726.md](./fixed_20261107103726.md)）
5. ~~**第五批（架构卫生）**：P18-023 → P18-024 → P18-026 → P18-027 → P18-030~~ —— **已完成**（[fixed_20261107105215.md](./fixed_20261107105215.md)），本轮 30 项清零

长线课题（非缺陷）：商店价格曲线统一经济重平衡。

---

## 本轮已核对且判定不成立的方向（供后续轮次省去重复工作）

| 编号 | 说明 |
|------|------|
| P18-N01 | Boss 机制 `lastTriggerTurn` 跨场污染：`boss/service.ts:72-75` 已深拷贝 phases/mechanics。 |
| P18-N02 | Boss 召唤物未分配站位：`useBossMechanics.ts:152-163` 已在创建后写入 `enemyPositions` 并重建先攻。 |
| P18-N03 | `defend_stance` 未接线：`effects/handlers/defenseMod.ts:54-59` 已在 `handlers/index.ts:49` 注册。 |
| P18-N04 | 全场清空 `every` 空数组假真：`useInitiative.ts:367-368`、`:444-445` 均有 `length > 0` 前置。 |
| P18-N05 | 效果无限叠加：`effects/container.ts:99-117` 有 `maxStacks ?? 5` 刷新语义。 |
| P18-N06 | 悬空资源字段：`scalingResource` / `scalingMultiplier` / `generatesResource` 均有真实消费方；`PassiveEffect.probability` 由 `usePassiveSkills` 消费；`school` / `dispel` / `prerequisite` 全库无定义亦无读取。 |
| P18-N07 | `item-template/cache.ts` 的 `getAll`/`getById` 返回契约（[]/null 而非抛异常）与加载 promise 的 `finally` 重置均正确。 |
| P18-N08 | 战斗侧物品消耗与结算顺序自洽（P15-302 拒收背包装备副本 + P15-001 先消耗后结算 + P14-902 百分比口径 + P17-004 套装修正）。 |
| P18-N09 | 任务/配置引用完整性：46 个 `boardId` 全部命中 location（三个父级大陆无任务板属正常）；任务 `enemyId`、collect 与奖励 `itemId` 全部存在；`prerequisiteQuests` 为线性链无环。 |
| P18-N10 | `AREA_THEME_MAP` 的 10 个主题与 `AREA_EVENT_TEMPLATES` 的 10 个事件池一一对应，无静默落空；`config_shops` 无 locationId（商店随机分配），不存在可达性问题。 |
| P18-N11 | `placeFixedEvents`（exploration/service.ts:1307-1349）对 start/board/rest/shop 四格同时置 `explored:true`，与 `DEFAULT_VISITED_CELLS = 4` 口径一致，`visitedCells` 无虚高、Boss 封印门槛未被提前解除。 |
| P18-N12 | `useCamp()` 与 `clearPendingEventCell()` 无生产调用方属既定决策（P15-611），不计缺陷。 |
| P18-N13 | 卖价/回购无套利、`buyItem` 部分成功退款自洽、`sellItem` 回滚对称、`quest` 串行链与发奖收口无缺口。 |
| P18-N14 | `main.ts` 懒音频初始化的 `once:true` 双监听（`audioService.init()` 有 `initialized` 幂等守卫）。 |
| P18-N15 | `GameMain` 各弹窗 `popupMounted` 懒挂载与监听注销、`AdminTable`/`TalentsPanel`/`PetHpBar` 定时器卸载清理均已具备；各 store 的 `currentCharacterId` 均为 `gameStore` 只读 computed 代理，未发现绕过 `gameStore.setXxx()` 的直接写入。 |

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

## 本轮基线

| 项 | 结果 |
|------|------|
| `vue-tsc --noEmit` | 0 错误 |
| `eslint src test --ext .ts,.vue` | **0 error** / 107 warnings（第十八轮开场唯一的 error —— `config_classes.ts:1:1 no-irregular-whitespace`（首行 4 个 BOM）已由 P18-030 消除，门禁自本批起可作为「0 error」通过判据；107 条 warning 为存量 `no-explicit-any` / `no-unused-vars` 等，未列入本轮清单） |
| `vitest run` | **250 文件 / 6923 用例全绿**（第五批修复后基线；第四批后为 249 文件 / 6907 用例，第三批后为 247 文件 / 6865 用例，第二批后为 245 文件 / 6832 用例，第一批后为 244 文件 / 6810 用例，第十八轮修复前为 243 文件 / 6784 用例） |
| 说明 | 第一批修复前的基线全绿而 P18-001（装备 `effects` 落库丢失）在生产路径必然失效，说明现有测试普遍直接构造运行时对象、绕过了「落库 → 读回」保真环节；第一批已成对补齐 DB 往返保真用例（P18-001 / 002）与逐表 id 集合一致性防回归（P18-003），第二批的 P18-005 沿用同一口径（fake-indexeddb 真实买空 → 读回）。第二批另一类教训：P18-006 这类「校验与变更的相对位置」缺陷，只能用**顺序断言**（共享调用数组）而非结果断言来锁住。第三批的教训是**口径类缺陷要收口成单一算式**：P18-004 不是把减免值补进第 123 行就完事，而是让校验与扣除共用 `getEffectiveSkillCost` 并把折后口径继续传到 `canCastSkill` 与 UI 文案，否则下一个入口还会再漏；P18-013 则说明「表能编辑」不等于「有读路径」，收口时连引用图的边（否则删除被不可编辑表永久阻断）与 `validate.ts` 的 itemId 全集一起改，才真正闭环。第四批的教训有两条：一是**「先判定后变更」要在 store 内原子化**，只在 UI 调整 toast 与调用的先后顺序挡不住不可逆落库 —— P18-010 与 P18-021 都靠把校验抽成纯函数（`canEquipSkill` / `normalizeAllocations` + `planPresetLearning`）后与变更共用同一实现才真正闭环，回归断言要落在「拒绝时状态不变 + 不落库」而不是「提示语正确」；二是**清理与通知的收口点要唯一**，挂起态（P18-016 的 `clearPendingStates`）、数据变更信号（P18-014 的 `DATA_IMPORTED` 由数据层单点发出）一旦由各调用点各写一份子集，漏的那一处就是 bug；反之把收口点放错层（`data` 模块反向依赖 `config` / `inventory`）会制造互指环，应放装配层。第五批的教训是**「存在但无效」只能按读路径判定，不能按定义判定**：P18-024 的常量与 P18-026 的 store 方法都有实现、有导出、有文档引用，唯一可靠判据是「有无真实读路径 + 语义是否与主路径同源」，故处置是删除并把口径写进注释与用例，而非留着「以后可能用」；P18-023 反过来提醒，判定方的口径（`checkClassRestriction` 把空数组当「无限制」）必须原样搬进校验方，否则校验会把合法配置报成错误；P18-030 说明**门禁本身也有盲区**（单个前导 BOM 被 ESLint 词法层吞掉，4 个才报警），要固化「源码无 BOM」只能靠自己的用例扫源码，不能只信 lint。 |
