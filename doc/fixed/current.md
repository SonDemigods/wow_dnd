# 当前待修复问题

> 最近批次：2026-11-04 第十七轮 玩法·战斗逻辑·功能完善度专项检查，共 31 项
> —— P1 玩法断点 3 项、P2 战斗口径与假风险 4 项、P2 乘区与经济标定 2 项已当日修复归档（[fixed_20261104144053.md](./fixed_20261104144053.md)、[fixed_20261104171134.md](./fixed_20261104171134.md)、[fixed_20261104172145.md](./fixed_20261104172145.md)）；**当前待修复 22 项（P2 10 / P3 12）**
> 修复后基线：vue-tsc 0 错误 | eslint 0 错误 | vitest **237 文件 / 6679 用例全绿**（累计新增 26 条回归用例）
> 定位说明：前十六轮以缺陷清零为目标（见下方历史），本轮转向玩法深度与系统完善度维度
> 归档目录：[doc/fixed/](./)

---

## 模块功能完善度总览

| 维度 | 子系统 | 评级 | 要点 |
|------|--------|------|------|
| 战斗 | 先攻/回合调度、战斗结算/日志时序 | 完善 | 防重入、失败/逃跑收口、日志增量保存均正确 |
| 战斗 | 伤害管线/暴击/乘区 | 完善 | 4 阶段管线分层清晰，无重复计算；套装接入缺口已补齐（P17-004 已修复） |
| 战斗 | 职业资源（12 种） | 完善 | 生成/消耗/终结技缩放全部真实接线 |
| 战斗 | Boss 机制/阶段、德鲁伊形态 | 完善 | 17 种机制、阶段联动属性/AI/演出 |
| 战斗 | 效果系统、敌方 AI、宠物战斗 | 完善～基本可用 | 玩家驱散已落地（P17-006 已修复）；宠物击杀钩子已补（P17-005）；控制无递减；AI 目标选择器死代码 |
| 玩法 | 探索网格（迷宫/视线/隐藏房/陷阱线索） | 完善 | 概率归一化严谨 |
| 玩法 | 战斗衔接（触发/挂起/胜负回退） | 完善 | 链路贯通 |
| 玩法 | 任务系统 | 基本可用 | 引用完整性好；目标可达性断点已修复（P17-002/003）；仍无任务链（P17-026） |
| 玩法 | 掉落与经济 | 基本可用 | P1 空转断点与装备掉率标定已修复（P17-001/009）；商店价格曲线统一标定待经济重平衡 |
| 玩法 | 随机事件/营地/陷阱、地图推进、商店 | 基本可用 | 事件池浅（P17-027）；假风险已修复（P17-007）；区域完成无反馈 |
| 成长 | 升级、天赋（T0-T4 方案基本落地） | 完善～基本可用 | 天赋 10 条问题已修 7 条；乘区上限已锚定（P17-008）；剩长线目标与数值重平衡 |
| 成长 | 技能、装备/套装、宠物、商店经济 | 基本可用 | 技能无升级线；宠物战斗闭环但养成侧薄 |
| 成长 | 坐骑 | **半成品** | 纯属性载体，无移动玩法 |
| 数据 | 配置引用完整性 | 完善 | 407 物品/234 技能交叉核查 0 悬空；validate.ts 有遗漏项（P17-017） |
| 数据 | 存档迁移/备份 | 基本可用 | 单事务+预备份+版本戳原子推进；空表残留风险（P17-019） |
| 质量 | 测试覆盖 | 完善 | 22 个 service、combat composables 18/18 全覆盖，仅 3 处小缺口 |

**核心循环结论**：探索→遇敌→战斗→掉落→任务→升级→解锁新区域全链路代码贯通，闭环成立；原"掉落"环节中后期断裂（P17-001～003）与战斗口径/假风险问题（P17-004～007）已于 2026-11-04 修复（见归档），并新增可达性/口径回归测试防再发。剩余裂纹："解锁新区域"与任务零耦合（P17-015），循环缺少目标牵引。战斗为构筑驱动的数值对砍 + 少量时机决策，驱散已补上减益反制；仍缺防御动作与站位规则。

---

## P1 玩法断点（3 项）→ 已全部修复

P17-001（高级区掉落/宝箱物品池空转）、P17-002（收集任务目标物不可达）、P17-003（击杀任务目标怪不在本区怪物池）已于 2026-11-04 修复，明细见 [fixed_20261104144053.md](./fixed_20261104144053.md)；回归防线见 [test/data/config_locations.test.ts](../../test/data/config_locations.test.ts)。

## P2 战斗与经济（6 项）→ 已全部修复

P17-004（普攻/物品漏套装修正）、P17-005（宠物击杀漏 onKill）、P17-006（牧师驱散名不副实）、P17-007（多选项事件假风险）已于 2026-11-04 修复（[fixed_20261104171134.md](./fixed_20261104171134.md)）；P17-008（天赋乘区无上限）、P17-009（装备掉率标定）已于同日修复（[fixed_20261104172145.md](./fixed_20261104172145.md)）。

## P2 功能完善度（7 项）

| 编号 | 位置 | 表现 | 影响 |
|------|------|------|------|
| P17-010 | [useSkillLearning.ts:14-62](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillLearning.ts#L14-L62) | 技能仅按等级一次性解锁，无技能等级/升级/技能点 | 技能无成长线，养成深度缺一大块 |
| P17-011 | [exploration/service.ts:183-184](file:///d:/openSource/wow_dnd/src/modules/exploration/service.ts#L183-L184)、[config_locations.ts:288](file:///d:/openSource/wow_dnd/src/data/config_locations.ts#L288) | 掉落锚定区域等级而非角色等级，宽段区域（[15,20]）+2 容差可掉超当前 5 级的装备 | TODO「装备掉落不合理」残留体感：拿到穿不上的装备 |
| P17-012 | [config_class_talents.ts](file:///d:/openSource/wow_dnd/src/data/config_class_talents.ts)（全文件） | 天赋 329 效果中数值型占 78%（原 88%），`cooldown_reduction`/`active_unlock` 各仅 1 处；13 棵树 6×3 同构 | 构筑仍偏数值堆叠，职业差异停留在数值层（机制差异仅猎/术/德/骑） |
| P17-013 | [config_equipment_items.ts:139-158](file:///d:/openSource/wow_dnd/src/data/config_equipment_items.ts#L139-L158) | 同为 levelReq 20 的传说装备 str 45 vs 65（差 44%） | 品质内属性跳变，同级装备价值失真 |
| P17-014 | [config_mounts.ts](file:///d:/openSource/wow_dnd/src/data/config_mounts.ts)、[useCharacterMounts.ts](file:///d:/openSource/wow_dnd/src/composables/useCharacterMounts.ts) | 坐骑仅 5 档多选一属性包（满级白送 +40 点），无移速/移动玩法，获取成本为零 | 半成品系统，且与装备/天赋的获取成本不对齐 |
| P17-015 | [map/service.ts:21-43](file:///d:/openSource/wow_dnd/src/modules/map/service.ts#L21-L43) | 区域解锁纯等级门槛；区域完成仅置标记、无奖励；任务/通关不解锁任何内容 | "任务→解锁新区域"弱耦合，通关成就感缺失，循环缺目标牵引 |
| P17-016 | [pets/service.ts:647-650](file:///d:/openSource/wow_dnd/src/modules/combat/pets/service.ts#L647-L650)、[hunterPets.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/hunterPets.ts)、[warlockPets.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/warlockPets.ts) | TODO「宠物系统需要完善」残留：获取仅默认+天赋两源（任务/道具/驯服未实现）、宠物技能固定数值不可升级 | 宠物战斗闭环已完整，养成侧与长线目标缺失 |

## P2 架构与数据（3 项）

| 编号 | 位置 | 表现 | 影响 |
|------|------|------|------|
| P17-017 | [validate.ts:84-114](file:///d:/openSource/wow_dnd/src/data/validate.ts#L84-L114) 及全文 | 校验遗漏：Boss drops（48 条）、套装 parts.itemId、天赋 skill_enhance.targetSkill / active_unlock.skillId（27 处）、explore.locationId、天赋/被动/套装的职业引用均无存在性校验（实测当前 0 悬空，属预防性缺口） | 悬空引用只能人工发现 |
| P17-018 | [useInventoryState.ts:10](file:///d:/openSource/wow_dnd/src/modules/inventory/composables/useInventoryState.ts#L10) ↔ [item-template/db.ts:15](file:///d:/openSource/wow_dnd/src/modules/item-template/db.ts#L15) 等 | 目录级值导入互指环共 36 个（services↔character/skill、composables↔combat、components↔admin 等），靠函数级调用规避 | ESM 初始化顺序隐患，重构易触发 TDZ/undefined |
| P17-019 | [importer.ts:462-491](file:///d:/openSource/wow_dnd/src/modules/data/importer.ts#L462-L491) | 导入/迁移仅当备份表非空才 clear+bulkPut，空表不清目标表 | 迁移链若清空某表会残留旧数据成混合态（当前迁移链未删表，风险潜伏） |

## P3（影响低，12 项）

| 编号 | 位置 | 表现 |
|------|------|------|
| P17-020 | [useEnemyAction.ts:405-427](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L405-L427)、[useInitiative.ts:591-596](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L591-L596) | 荆棘反伤击杀敌人后不触发 onKill 也无胜利判定，拖到下轮 tickAllEffects 兜底；空目标窗口内普攻返回"没有目标"不结束回合 |
| P17-021 | [ai/targetSelection.ts:5-9](file:///d:/openSource/wow_dnd/src/modules/combat/ai/targetSelection.ts#L5-L9) | 三种目标选择器生产环境无调用点（文件头自认），死代码 |
| P17-022 | [useInitiative.ts:46-73](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L46-L73) | 3×2 前后排站位仅 UI 消费，无命中/减伤/阻挡规则，布阵纯展示 |
| P17-023 | [useBossMechanics.ts:302](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useBossMechanics.ts#L302) | summon_minions 的 minionId 硬编码 'slime'（summon_elite/split 均走 params），Boss 召唤物永远是史莱姆 |
| P17-024 | [combat/types.ts:44-51](file:///d:/openSource/wow_dnd/src/modules/combat/types.ts#L44-L51) | 'defend' 在行动枚举中但 playerAction 无该分支，玩家无防御动作（敌方有 defend_stance） |
| P17-025 | [usePlayerAction.ts:224](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerAction.ts#L224) | 玩家普攻恒为 physical，法系职业普攻弱于设计预期（若为有意设计建议明示） |
| P17-026 | [config_quests.ts:1419-1429](file:///d:/openSource/wow_dnd/src/data/config_quests.ts#L1419-L1429) 及全量 | 110 任务无一使用 prerequisiteQuests（任务链机制已实现）；10 个 explore 任务无 locationId 任意区域可完成；《世界之门的恶魔》文案打恶魔目标却是 mob_orc_grunt |
| P17-027 | [exploration/service.ts:290-354](file:///d:/openSource/wow_dnd/src/modules/exploration/service.ts#L290-L354)、[config_area_events.ts](file:///d:/openSource/wow_dnd/src/data/config_area_events.ts) | 事件池薄：通用事件 6 种、多选项 4 模板、46 区专属事件归并为 3 类×2 模板，探索重复感强 |
| P17-028 | [character/store.ts:16](file:///d:/openSource/wow_dnd/src/modules/character/store.ts#L16)、[data/importer.ts:17](file:///d:/openSource/wow_dnd/src/modules/data/importer.ts#L17)、[boss/service.ts:12](file:///d:/openSource/wow_dnd/src/modules/boss/service.ts#L12) 等 | 模块跨层深路径直连 @/services、@/composables 与他模块内部文件，未走 modules/index.ts 聚合入口（多为类型或小工具） |
| P17-029 | [combat/store.ts:475](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L475)、[quest/store.ts:501](file:///d:/openSource/wow_dnd/src/modules/quest/store.ts#L501)、[useSkillState.ts:195](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillState.ts#L195)、[exploration/store.ts:521](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L521) | 事件载荷携带完整业务对象，超出"最小信号"口径（当前消费方仅 UI/音频，监听均有 off/dispose 配对） |
| P17-030 | [console/commands/talent.ts](file:///d:/openSource/wow_dnd/src/modules/console/commands/talent.ts)、[admin/schema.ts](file:///d:/openSource/wow_dnd/src/modules/admin/schema.ts)、[admin/types.ts](file:///d:/openSource/wow_dnd/src/modules/admin/types.ts)、test/ 目录布局 | 测试小缺口：console talent 命令无专属测试（唯一）、admin schema/types 无测试；test 目录"扁平化"与"严格镜像"两种布局并存 |
| P17-031 | [migrations/service.ts:77-89](file:///d:/openSource/wow_dnd/src/modules/data/migrations/service.ts#L77-L89) | 迁移预备份依赖 downloadBlob，无下载能力环境迁移永久中止（设计为中止保安全，不丢档） |

---

## 修复建议顺序

1. **P17-010～016（完善度与数值）**：技能升级线 → 坐骑/宠物养成 → 天赋数值重平衡 → 区域解锁联动。
2. **P17-017～031**：随版本节奏处理。

---

## 待复核（无法构造确定触发路径，留待下轮确认）

无。P16-R01 / P16-R02 / P16-R04 已于第十六轮落实（前两项修复、第三项判定非缺陷并留证）。

---

## 待修复 P3（影响低，暂不修复）

无（历史项）。第十七轮新增 P3 见上方清单。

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

---

## 已修复批次

| 轮次 | 归档 | 项数 |
|------|------|------|
| 2026-11-04（第十七轮 P2 乘区与经济标定：天赋伤害/宠物倍率合计上限锚定（TALENT_DAMAGE_MULTIPLIER_MAX=0.5）、装备类别权重 15→30（掉率 2.25%→4.5%/杀）；新增 5 用例） | [fixed_20261104172145.md](./fixed_20261104172145.md) | 2 |
| 2026-11-04（第十七轮 P2 战斗口径与假风险修复：普攻/物品套装修正接入、宠物击杀逐杀 onKill、Skill.dispel 真实驱散落地、多选项事件代价机制；新增 15 用例） | [fixed_20261104171134.md](./fixed_20261104171134.md) | 4 |
| 2026-11-04（第十七轮 P1 玩法断点修复：高级区掉落/宝箱池等级口径统一、收集任务目标物回到本区掉落池、13 区域补齐任务目标怪；顺带修复 vue-tsc 类型错误阻断；新增 3 条可达性回归测试） | [fixed_20261104144053.md](./fixed_20261104144053.md) | 4 |
| 2026-09-11（第十六轮 往轮「暂不修复」P3 全量处置 + P16 待复核落实：角色重置天赋加成回退、Boss 狂暴倍率运行态、天赋存档钳制、弹窗 a11y 与 Escape、背包容错、商店出售钳制与脏数据过滤、Admin 查询容错与字典翻译、BGM 捕获窗口生命周期、序列化兜异常、下载 URL 延迟释放） | [fixed_20260911140243.md](./fixed_20260911140243.md) | 25 |
| 2026-09-11（第十五轮 P16 系列逐文件全量检查与修复：Shop 运行时表角色隔离复合主键、Combat 套装钩子注入与暴击口径、Inventory 伤害型物品结算契约、Equipment 能力标签兜底与后台字段、Bus 分组注销、Audio BGM 淡变复位、Console/CombatLog 加固） | [fixed_20260911121707.md](./fixed_20260911121707.md) | 9 |
| 2026-09-10（第十四轮 P15 系列全量修复：Combat/Boss、Character、Equipment、Inventory/Item、Skill、Shop/Quest、Exploration/Map、Enemy、Log/Bus/Game/Base、Data、Admin 核心与 UI、Console/Services/Utils、Audio/Animation/坐骑、弹窗、视图、Admin UI） | [fixed_20260910173134.md](./fixed_20260910173134.md) | 194 |
| 2026-09-09（第十三轮 P14 系列收尾：Combat / Character / Equipment / Inventory / Exploration / Enemy / Shop / Boss / Audio / Data / Log / Config / Utils / Components） | [fixed_20260909104045.md](./fixed_20260909104045.md) | 44 |
| 2026-08 全月（怪物 ID 规范化 / 宠物 / 商店 / 战斗系统五阶段 / 架构重构 / 第一至十二轮全量审查） | [archive_2026_08.md](./archive_2026_08.md) | 约 524 |
| 2026-07 及更早 | [archive_2026_07.md](./archive_2026_07.md) | — |
