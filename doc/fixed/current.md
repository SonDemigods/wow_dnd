# 当前待修复问题

> 最近批次：2026-09-11 第十六轮 往轮「暂不修复」P3 全量处置 + P16 待复核落实，共 25 项
> —— 已修复 16 项、取证确认已被前轮修复 3 项、复核判定非缺陷／设计保留 6 项（明细见归档文件）
> 修复后基线：vue-tsc 0 错误 | eslint 0 错误 / 110 警告 | vitest：234 文件 / 6490 用例全绿
> **当前待修复清单已清空**：无待修复 P3、无待复核项；下方仅剩「验证后排除项」与「设计保留项」两类非待办清单
> 归档目录：[doc/fixed/](./)

---

## 待复核（无法构造确定触发路径，留待下轮确认）

无。P16-R01 / P16-R02 / P16-R04 已于第十六轮落实（前两项修复、第三项判定非缺陷并留证）。

---


## 待修复 P3（影响低，暂不修复）

无。原 22 项已于第十六轮全部处置完毕（14 项修复 / 3 项取证确认已被前轮修复 / 5 项判定非缺陷或设计保留）。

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
| 2026-09-11（第十六轮 往轮「暂不修复」P3 全量处置 + P16 待复核落实：角色重置天赋加成回退、Boss 狂暴倍率运行态、天赋存档钳制、弹窗 a11y 与 Escape、背包容错、商店出售钳制与脏数据过滤、Admin 查询容错与字典翻译、BGM 捕获窗口生命周期、序列化兜异常、下载 URL 延迟释放） | [fixed_20260911140243.md](./fixed_20260911140243.md) | 25 |
| 2026-09-11（第十五轮 P16 系列逐文件全量检查与修复：Shop 运行时表角色隔离复合主键、Combat 套装钩子注入与暴击口径、Inventory 伤害型物品结算契约、Equipment 能力标签兜底与后台字段、Bus 分组注销、Audio BGM 淡变复位、Console/CombatLog 加固） | [fixed_20260911121707.md](./fixed_20260911121707.md) | 9 |
| 2026-09-10（第十四轮 P15 系列全量修复：Combat/Boss、Character、Equipment、Inventory/Item、Skill、Shop/Quest、Exploration/Map、Enemy、Log/Bus/Game/Base、Data、Admin 核心与 UI、Console/Services/Utils、Audio/Animation/坐骑、弹窗、视图、Admin UI） | [fixed_20260910173134.md](./fixed_20260910173134.md) | 194 |
| 2026-09-09（第十三轮 P14 系列收尾：Combat / Character / Equipment / Inventory / Exploration / Enemy / Shop / Boss / Audio / Data / Log / Config / Utils / Components） | [fixed_20260909104045.md](./fixed_20260909104045.md) | 44 |
| 2026-08 全月（怪物 ID 规范化 / 宠物 / 商店 / 战斗系统五阶段 / 架构重构 / 第一至十二轮全量审查） | [archive_2026_08.md](./archive_2026_08.md) | 约 524 |
| 2026-07 及更早 | [archive_2026_07.md](./archive_2026_07.md) | — |
