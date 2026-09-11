# 当前待修复问题

> 最近批次：2026-09-11 第十五轮 P16 系列**全部修复完成并归档**（9 项：P0×1、P1×1、P2×3、P3×2、待复核落实×2；明细见归档文件）
> 修复后基线：vue-tsc 0 错误 | eslint 0 错误 / 110 警告 | vitest：234 文件 / 6490 用例全绿
> 当前待办仅剩：下表所列往轮"暂不修复"P3、待复核 3 项、验证后排除项、设计保留项
> 归档目录：[doc/fixed/](./)

---

## 待复核（无法构造确定触发路径，留待下轮确认）

| 编号 | 位置 | 疑点 |
|------|------|------|
| P16-R01 | `audio/service.ts` `setBgmScene` 未就绪分支 | 两个场景并发入队 `pendingBgmScene` 且 `tryResume()` 乱序完成时可能留下旧场景。 |
| P16-R02 | `audio/service.ts` `flushPreInitBgm` | `preInitBgmCaptureActive` 置 false 后不随 `destroy()` 重激活，二次 init 不再受保护。 |
| P16-R04 | `log/store.ts` `addLogEntry` | 持久化失败仅 `errorHandler.report`，`unreadCount++` 不回滚，未读数与内容长期不一致。 |

---


## 待修复 P3（影响低，暂不修复）

| 编号 | 说明 |
|------|------|
| P11-005 | usePlayerItem 伤害在物品消耗前施加，需较大重构。 |
| P11-106 | castSkill fallback 到 skillTemplates。 |
| P11-108 | 天赋初始化未校验存档分配合法性。 |
| P12-023 | InventoryPopup isEquipped 同 itemId 副本判定。 |
| P12-024 | BasePopup 缺少 Escape 键关闭与 a11y。 |
| P12-032 | AdminForm 空数字字段 Number('') 变 0。 |
| P12-033 | main.ts db.open() 失败白屏。 |
| P12-034 | GameMain handleOpenInventoryFromCharacter 绕过面板事件。 |
| P12-035 | GameMain popupMounted 与 @close 逻辑矛盾。 |
| P12-037 | useConfigTableMeta classEquipment type 列缺字典翻译。 |
| P13-005 | characterStore.reset() 未清除装备和天赋加成。 |
| P13-006 | 任务 collect 进度不随物品消耗/丢弃同步。 |
| P13-008 | Boss enrage 重新应用使用硬编码倍率。 |
| P13-010 | 敌人技能冷却直接修改 ref 嵌套属性。 |
| P13-016 | InventoryPopup confirmDrop/doOrganize/doEquip/useItem 缺 try/catch。 |
| P13-017 | CombatPopup onMounted async eventBus 监听器泄漏。 |
| P13-018 | ExplorationView onTouchMove 阈值逻辑不一致。 |
| P13-019 | useShopTransactions incSellQty 缺上界钳制。 |
| P13-020 | ShopPopup displaySellItems 不过滤 info=null。 |
| P13-021 | fileDownload revokeObjectURL 在 click() 后立即释放。 |
| P13-022 | AdminQueryService queryItemTemplate 用 Promise.all。 |
| P13-023 | db-helpers toRawData JSON 回退路径未 catch。 |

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

---

## 已修复批次

| 轮次 | 归档 | 项数 |
|------|------|------|
| 2026-09-11（第十五轮 P16 系列逐文件全量检查与修复：Shop 运行时表角色隔离复合主键、Combat 套装钩子注入与暴击口径、Inventory 伤害型物品结算契约、Equipment 能力标签兜底与后台字段、Bus 分组注销、Audio BGM 淡变复位、Console/CombatLog 加固） | [fixed_20260911121707.md](./fixed_20260911121707.md) | 9 |
| 2026-09-10（第十四轮 P15 系列全量修复：Combat/Boss、Character、Equipment、Inventory/Item、Skill、Shop/Quest、Exploration/Map、Enemy、Log/Bus/Game/Base、Data、Admin 核心与 UI、Console/Services/Utils、Audio/Animation/坐骑、弹窗、视图、Admin UI） | [fixed_20260910173134.md](./fixed_20260910173134.md) | 194 |
| 2026-09-09（第十三轮 P14 系列收尾：Combat / Character / Equipment / Inventory / Exploration / Enemy / Shop / Boss / Audio / Data / Log / Config / Utils / Components） | [fixed_20260909104045.md](./fixed_20260909104045.md) | 44 |
| 2026-08 全月（怪物 ID 规范化 / 宠物 / 商店 / 战斗系统五阶段 / 架构重构 / 第一至十二轮全量审查） | [archive_2026_08.md](./archive_2026_08.md) | 约 524 |
| 2026-07 及更早 | [archive_2026_07.md](./archive_2026_07.md) | — |
