# 当前待修复问题

> 最近检查：2026-08-27（第十二轮 P3 续修复完成 — 18 项已修复归档）
> tsc / eslint：零错误 | vitest：5869 通过 / 52 失败（51 项预存失败）
> 归档目录：[doc/fixed/](./)

---

## Batch 1: Combat 模块

### P2（重要逻辑错误）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-204 | pets/types.ts + pets/service.ts | **宠物 AI 目标选择未实现**：死代码，暂不修复（非 bug）。 |

### P3（次要 — 代码质量/边界情况）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-009 | useEnemyAction.ts 模块闭包 | availableSkillsCache 可变闭包变量造成隐式顺序耦合。 |
| P14-010 | combat/store.ts vs usePlayerSkill.ts | canCastSkill/consumeSkillResource 重复实现。 |
| P14-015 | combat/effects/handlers/shield.ts | 查询方法带副作用；护盾耗尽后残留至下次 tick。 |
| P14-016 | combat/ai/types.ts + strategies.ts | BattleContext.playerHasDebuff 死字段。 |
| P14-017 | combat/ai/strategies.ts AggressiveStrategy | 注释与实际行为不一致。 |
| P14-018 | combat/ai/strategies.ts BalancedStrategy | 低血治疗受概率门控。 |
| P14-021 | combat/effects/pipeline.ts | attack_multiplier 乘法与 bonus_percent 加法语义不一致。 |

---

## Batch 2: Character + Equipment + Inventory

### P3（次要 — 代码质量/边界情况）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-303 | equipment/composables/useSetBonus.ts | reapplySetBonuses apply 中途抛错时部分 apply 不被清理。 |
| P14-304 | equipment/composables/useEquipmentState.ts reset() | 死代码重复。 |
| P14-305 | character/db.ts fromStorageFormat() | defaultZeroStats 模块级常量共享引用。 |
| P14-306 | equipment/composables/useEquipmentState.ts initialize() | equippedAt 仅运行时。 |
| P14-307 | equipment/setTypes.ts + useSetBonus.ts | percent_stat/resource/trigger 套装效果被静默忽略。 |
| P14-310 | equipment/composables/useEquipmentState.ts totalStats | 不含套装 stat 加成。 |
| P14-403 | useItemEffect.ts + useInventoryItems.ts | await 后用陈旧 index 操作。 |
| P14-404 | useInventoryState.ts initialize() | 无 try-catch/errorReporter。 |
| P14-405 | inventory/db.ts mapToItem | rarity/subtype 直接 as 转换无校验。 |
| P14-406 | inventory/db.ts vs service.ts | extractLegacyEffectBonus 合并所有 stat 效果但运行时只取第一个。 |
| P14-407 | useInventoryState.ts | addItemTemplate/removeItemTemplate fire-and-forget DB 写。 |

---

## Batch 3: Exploration + Game + Map + Quest + Boss + Enemy + Shop

### P3（次要 — 代码质量/边界情况）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-603 | enemy/service.ts | 敌人六维属性推导系数硬编码。 |
| P14-604 | shop/service.ts | 商店生成魔法数字硬编码。 |
| P14-607 | shop/store.ts init() | isLoading 并发调用不等待。 |
| P14-609 | boss/phaseManager.ts | 依赖 phases 预排序，不做校验。 |

---

## Batch 4A: Audio + Data + Console + Bus + Log + Config

### P3（次要 — 代码质量/边界情况）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-704 | data/importer.ts | 注释声明 runMigrations 但从未实现。 |
| P14-705 | config/cache.ts | invalidate 与 in-flight 加载竞态。同 P11-505。 |
| P14-707 | audio/service.ts playSfx | resume 节流期内 SFX 被静默丢弃。 |
| P14-708 | audio/synth/bgmSynth.ts | 静音时 Pattern/Loop 持续运行消耗 CPU。 |
| P14-709 | log/db.ts saveAdventureLog | 每次写入强制覆盖原始时间戳。 |
| P14-710 | log/store.ts addLogEntry | 每次新增整表重写。 |

---

## Batch 4B: Services + Utils + Composables + Components

### P3（次要 — 代码质量/边界情况）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-803 | utils/importData.ts parseCSV | 纯数字字符串被 Number() 强转。 |

---

## Batch 4C: Components + Composables 补查

### P3（次要 — 代码质量/边界情况）— 未修复

| 编号 | 文件 | 说明 |
|------|------|------|
| P14-902 | popup/CombatPopup.vue useItem | heal floater 用 HP 差值计算会被敌人伤害抵消。 |
| P14-903 | popup/SkillsPopup.vue activateSkill | 满槽时静默替换已记忆技能。 |
| P14-904 | popup/ArchiveManagerPopup.vue confirmImport | DB 导入成功但 refresh 抛错时显示"导入失败"。 |
| P14-905 | popup/QuestBoardPopup.vue getBoardId | 非探索上下文用硬编码 'village'。 |
| P14-908 | popup/InventoryPopup.vue useItem | await 后 find 返回第一个剩余堆叠。 |
| P14-913 | common/BaseIcon.vue | async loadIcon 无 disposed 标志。 |
| P14-914 | ExplorationView.vue | 纯函数逐格在每次渲染时运行。 |
| P14-915 | common/ConfirmPopup.vue | 蒙层点击关闭绕过 onCancel。 |
| P14-916 | CharacterSelect.vue | 4 个二级弹窗互斥无强制。 |
| P14-923 | admin/AdminForm.vue | document.querySelector 在 v-if 弹窗首次打开时可能为 null。 |
| P14-924 | admin/AdminTable.vue | 无 id 行全部坍缩为 `row-0`。 |
| P14-926 | admin/ConfigManager.vue handleClone | 仅删 `id`，部分表用其他主键。 |
| P14-928 | admin/fields/MultiselectField.vue | 声明 emit('blur') 但从未 emit。 |
| P14-929 | admin/composables/useConfigTableMeta.ts | 多职业限制数据被静默截断。 |
| P14-930 | admin/composables/useFormValidation.ts | 两分支相同，冗余但无害。 |

---

## 待修复 P3（影响低，暂不修复）

| 编号 | 说明 |
|------|------|
| P11-005 | usePlayerItem 伤害在物品消耗前施加，需较大重构。 |
| P11-106 | castSkill fallback 到 skillTemplates。 |
| P11-108 | 天赋初始化未校验存档分配合法性。 |
| P11-505 | ConfigCache invalidate 竞态条件。 |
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
| 第十二轮续 | [fixed_20260827100000.md](./fixed_20260827100000.md) | 18 |
| 第十二轮 | [fixed_20260827083000.md](./fixed_20260827083000.md) | 47 |
| 第十一轮 | [fixed_20260812170000.md](./fixed_20260812170000.md) | 12 |
| 第十轮 | [fixed_20260812150600.md](./fixed_20260812150600.md) | 29 |
| 第九轮 | [fixed_20260812131604.md](./fixed_20260812131604.md) | 46 |
| 第八轮 | [fixed_20260810161000.md](./fixed_20260810161000.md) | 49 |
| 第七轮 P2+P3 | [fixed_20260810152700.md](./fixed_20260810152700.md) | 81 |
| 第六轮 | [fixed_20260810134000.md](./fixed_20260810134000.md) | 27 |
| 第五轮 | [fixed_20260810122430.md](./fixed_20260810122430.md) | 59 |
| 第四轮 | [fixed_20260810113526.md](./fixed_20260810113526.md) | 33 |
| 第三轮 P3 | [fixed_20260810101500.md](./fixed_20260810101500.md) | 12 |
| 第三轮 P1+P2 | [fixed_20260810100500.md](./fixed_20260810100500.md) | 18 |
| 第二轮 | [fixed_20260810092323.md](./fixed_20260810092323.md) | 31 |
| 第一轮 | [fixed_20260810083448.md](./fixed_20260810083448.md) | 25 |
| 7月及更早 | [archive_2026_07.md](./archive_2026_07.md) 及 `fixed_*.md` | — |
