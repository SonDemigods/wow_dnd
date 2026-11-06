# 当前待修复问题

> 最近批次：2026-11-05 第十八轮 全项目玩法逻辑一致性与流程完整性复查，共 **30 项**（P1 3 项 / P2 12 项 / P3 15 项）；其中「数据落库字段丢失」4 项（P18-001 / 002 / 003 / 015）已于 2026-11-06 第一批修复归档，**剩余 26 项待修复（P2 11 项 / P3 15 项）**
> 本轮方法：五组并行深审（战斗核心 / 成长与物品 / 玩法循环 / 数据与配置 / UI 与横切）+ 主代理逐条回读源码复核；跨组独立命中同一问题（如装备 `effects` 落库缺失）视为高置信
> 定位说明：第十七轮 31 项已全部清零并归档（见文末「已修复批次」），本轮为新一轮全量审查
> 归档目录：[doc/fixed/](./)

---

## 分类索引

> 同一问题可归属多个维度（如 P18-006 同时属「状态流转/并发」与「经济/可刷取」），故各行项数之和（28）大于去重后的剩余问题总数（26）。
> 首行「数据落库字段丢失」4 项已全部修复，行与编号已移出至 [fixed_20261106085013.md](./fixed_20261106085013.md)。

| 类别 | 编号 | 项数 |
|------|------|------|
| 前后端口径与规则一致性矛盾 | P18-004 / 019 / 025 | 3 |
| 状态流转冲突与并发竞态 | P18-006 / 008 / 016 / 017 / 027 | 5 |
| 异常分支未覆盖与静默失败 | P18-009 / 010 / 020 / 021 | 4 |
| 边界条件与校验不完整 | P18-007 / 011 / 012 / 022 / 023 | 5 |
| 经济与安全（可刷取/绕过限制） | P18-005 / 006 / 022 | 3 |
| 死配置 / 死 API / 无读路径 | P18-013 / 024 / 026 / 029 | 4 |
| 交互断层与缓存/完成判定收口 | P18-014 / 018 / 028 | 3 |
| 代码规范与门禁 | P18-030 | 1 |

---

## P2（逻辑错误 / 明显体验问题，11 项）

### P18-004 天赋资源消耗减免只作用于「扣除」，不作用于「校验」与 UI —— 临界资源时技能被误判不可用

- 模块：战斗 / 职业资源
- 位置：[usePlayerSkill.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerSkill.ts#L121-L129)（前置校验省略第 3 参）与 `:172`（实际扣除传 `ctx.talent.resourceCostReduction ?? 0`）；[skillResource.ts](file:///d:/openSource/wow_dnd/src/modules/combat/resources/skillResource.ts#L24-L47)（两函数均为 `costReduction = 0` 默认值）；`combat/store.ts` 的 `canCastSkill`（:712 附近）、`useCombatUiHelpers` 的 `canCastSkill` / `getSkillCostText`
- 表现：权威施放链与扣除都按 `Math.ceil(cost * (1 - 减免))` 判定，但 `playerSkill()` 在进 `castSkill` 之前先用原价判 `hasEnoughSkillResource(...)` 并直接返回「资源不足」。设怒气上限 100、技能 `resourceCost=20`、减免 20%（折后 16）：怒气 16~19 时权威判定与扣除都允许施放，第 123 行却先拦截，回合与资源均不消耗。UI 侧按钮按原价置灰、消耗文案显示原价，而 `TalentsPanel` 向玩家承诺「消耗 -20%」。
- 影响：玩家可见。该天赋点数的实际收益被吞，技能栏显示数值与真实扣减量不一致。
- 修复建议：把减免值贯穿全部判定入口 —— `:123` 传 `ctx.talent.resourceCostReduction ?? 0`；`combat/store.ts` 的 `canCastSkill` 增加可选 `costReduction` 形参并透传；`useCombatUiHelpers` 按折后值计算与展示（可显示「原价 → 折后」）；删除 `:170` 那句与实现相反的注释「与 castSkill 校验同口径」。

### P18-005 商店被买空即触发全量重生成，重置刷新计时与限购计数

- 模块：商店
- 位置：[store.ts](file:///d:/openSource/wow_dnd/src/modules/shop/store.ts#L598-L603)（`quantity <= 0` 即 `splice` 并落库可能为空的数组）、[store.ts](file:///d:/openSource/wow_dnd/src/modules/shop/store.ts#L243-L257)（`storage.items.length > 0` 才复用，否则 `regenerateItems`）
- 表现：买空后 DB 里存下 `items: []`；下次 `openShop → loadOrGenerateItems` 因长度为 0 不成立而直接走 `regenerateItems`，既无视 `ShopConfig.refreshInterval`（BIZ-20 刷新周期），又把 `lastRefresh` 重置为 now、`purchasedCount` 归零（BIZ-21 限购失效）。杂货铺/炼金铺/奥术商店只卖 common/uncommon 消耗品（`getMaxPurchaseCount` 对其返回 `undefined` 即不限购），或商品 rarity 为 rare（限量 5 ≥ 库存上限 5）时，整店必然可被买空。
- 影响：可无限刷稀有商品的购买额度与刷新周期绕过，属经济类可刷取漏洞；同时把正常刷新计时器向后推一个完整周期。
- 修复建议：`loadOrGenerateItems` 区分「无记录」与「记录存在但 items 为空」—— `storage` 存在时即便为空也返回空列表并保留 `lastRefresh`/限购计数，仅 `storage === null` 才 `regenerateItems`；或在 `ShopItemsStorage` 增加 `exhausted` 标记，由刷新周期统一收口。

### P18-006 消耗品「先结算效果、后校验槽位并消耗」—— 并发窗口内白拿效果不扣物品

- 模块：背包 / 消耗品
- 位置：[useItemEffect.ts](file:///d:/openSource/wow_dnd/src/modules/inventory/composables/useItemEffect.ts#L126-L172)（效果结算 126-156 → P14-403 身份校验 161-164 → 消耗 166-172）
- 表现：`health_restore` / `mana_restore` / `attribute_potion` 效果在 126-156 行**先结算**（内含 `await receiveHeal`、`await changeMp`、`await applyPotionBonus` 落库），161 行才做 P14-403 槽位身份校验，`count` 或 `itemId` 变化即 `return false` —— 效果已生效且已落库，物品未消耗。`await` 窗口内任何命中同一 `itemId` 的背包写入（探索掉落 `addItem`、装备穿卸、整理背包、商店购买）都会触发该分支。P15-981 的互斥只挡同角色并发 `useItem`，挡不住其它写背包流程。
- 影响：可重复刷回复与药剂永久属性，属可刷取漏洞；同时与 P15-001「先消耗、消耗失败即 return，再进伤害管线」的既有收口口径相反（战斗侧已修，背包侧未同步）。
- 修复建议：改为消耗前置 —— 在 126 行之前完成 `count - 1`（或 `removeItem`）并落库，效果结算失败再 `+1` 回滚；若必须保持现顺序，则把身份校验前移到效果结算之前，并用 `withCharacterPersistence` + 背包写锁把 126-172 整段变为互斥事务。

### P18-007 堆叠计算对「存档 `count` > 当前 `maxStack`」无钳制 —— 同一次入包同时删除并复制物品

- 模块：背包
- 位置：[service.ts](file:///d:/openSource/wow_dnd/src/modules/inventory/service.ts#L96-L100)（`computeStackResult`）；消费方 [useInventoryItems.ts](file:///d:/openSource/wow_dnd/src/modules/inventory/composables/useInventoryItems.ts#L24-L38)
- 表现：当存档槽位 `count` 大于当前 `maxStack`（导入旧存档、后台下调 `config_items.maxStack`、恢复默认后与新值不一致）时，`available = maxStack - existing` 为负 → 返回的 `quantity` 小于 `existing` → `delta` 为负：`useInventoryItems.ts:28` 把该槽数量改小（物品凭空消失），`added` 随之为负 → `while (added < quantity)` 用 `quantity - added > quantity` 追加新槽，凭空多出物品。
- 影响：一次「获得 1 个已超堆上限的物品」即同时发生删除 + 复制；`added` 为负还会污染 `logItemAcquired` 与 `notifyItemCollected`（收集类任务收到负进度）。同族问题：`useInventoryItems.ts:199-205` 整理背包时 `splitToSlots` 需要槽位超过 `INVENTORY_SIZE`，`while` 截断后 `remaining` 连同后续条目被静默丢弃。
- 修复建议：`const available = Math.max(0, maxStack - existing)` 并保证 `quantity >= existing`；`addItem` 堆叠循环跳过 `count >= maxStack` 的槽位；`added > 0` 才 `notifyItemCollected`；在 `useInventoryState.initialize` 收口后补一次「`count > maxStack` 拆分对账」（对齐 P15-962 可自愈 + 可感知口径），顺带消除 `organizeInventory` 的静默丢弃。

### P18-008 区域切换「取消」后地图与探索进度口径分裂，且每次重进都重复弹窗

- 模块：地图 / 探索 / UI
- 位置：[MapView.vue](file:///d:/openSource/wow_dnd/src/components/MapView.vue#L309-L321)、[map/store.ts](file:///d:/openSource/wow_dnd/src/modules/map/store.ts#L220-L254)（`enterZone` 第 234 行同步改 `currentLocation` 并立即落库）、[ExplorationView.vue](file:///d:/openSource/wow_dnd/src/components/ExplorationView.vue#L467-L508)（`@cancel` 仅 `pendingSwitchAreaId = null`）
- 表现：玩家在区域 A 有未完成进度 → 地图页点区域 B 确认 → `enterZone(B)` 已把 `currentLocation` 改为 B 并写 DB → 切到探索页签 → `initExploration` 发现 `currentAreaId(A) !== B` 且进度未完成 → 弹「切换将丢弃进度」确认 → 玩家点**取消**，`enterArea` 未调用，网格仍是 A。但顶栏「区域:」、`ProgressPopup :current-area` 显示 B，探索区配色主题（取 `currentAreaId`）是 A；此后每次从地图切回探索都再弹一次同样的确认（`currentAreaId` 永不追平）。
- 影响：确认框语义是「是否放弃旧区域进度」，但「是否进入新区域」在地图页签已既成事实且已持久化 —— 取消并不能真正取消。玩家看到「区域: B」却在 A 的格子上刷进度，区域日志落点（`addItem` 记录 `currentLocation.name`）与显示错位，重复弹窗构成流程死循环。
- 修复建议：二选一。(a) 把未完成进度确认前移到 `MapView.onConfirmEnter` 内（`enterZone` 之前），取消则根本不写 `currentLocation`；(b) `@cancel` 改为调用真正的回退函数（`mapStore` 提供 `revertLocation(areaId)`，同步改内存 + `saveCurrentLocationId`），不要只用 `pendingSwitchAreaId = null` 收尾。

### P18-009 战斗内「解散宠物」失败被完全静默，按钮可点但无任何反应

- 模块：战斗 / 宠物 / UI
- 位置：[CombatPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/CombatPopup.vue#L725-L730)（`handlePetDismiss` 缺 `else` 分支）；对照同文件 `handlePetSummon`（:712-722，P15-991 已补 toast）；`combat/store.ts` 的 `dismissPet`（四条拒绝分支均带中文 `message`）；`PetSummonPopup.vue` 的 `dismiss-btn` 仅按 `hasActivePet` 渲染
- 表现：`handlePetDismiss` 只在 `result.success` 时关窗。`dismissPet` 的四种拒绝（非本回合 / 初始化中 / 正在执行行动 / 被控制）的 `message` 全部丢弃。且 `openPetSummonPopup` 只校验 `canAct = isPlayerTurn && isFighting && !isAnimating`，**不含** store 侧 `effectRegistry.getDisabledActions(...).skipTurn` 控制检查，玩家被眩晕/冰冻时按钮仍高亮可点，点击后 store 拒绝 → 既无 toast 也不关窗。
- 影响：与 P15-991 同一模式的漏项，玩家会反复点击、认为界面卡死。
- 修复建议：补 `else { useToast().show({ message: result.message || '解散宠物失败', type: 'danger' }) }` 并与 `handlePetSummon` 对称关窗；更彻底做法是给 `PetSummonPopup` 增加 `canDismiss` prop，由 CombatPopup 用含 `skipTurn` 的同口径判定驱动按钮 `disabled`。

### P18-010 技能槽满时「记忆」先遗忘旧技能并先弹成功提示，装备失败造成不可逆丢失

- 模块：技能 / UI
- 位置：[SkillsPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/SkillsPopup.vue#L232-L262)（槽满分支 :240-256）；`useSkillBar.equipSkill` 存在多条 `return false` 拒绝路径
- 表现：4 槽全满时 `findEmptySlot()` 返回 `-1` → 走替换分支：第 244 行 `await unequipSkill(skillAtSlot0)` 已把 0 号槽技能遗忘并持久化 → 第 246-252 行**无条件**弹「已记忆「新」，并替换「旧」」→ 第 253 行才 `await equipSkill(skillId, 0)`，返回 false 时第 257 行再弹「技能记忆失败」。
- 影响：一旦第 3 步被 store 拒绝（配置/等级/查重任一口径与 UI 的 `canUnlock` 不完全一致，或抛错被 catch），玩家净损失一个技能位且新技能没记住，屏幕上先后出现两条互相矛盾的提示；持久化已完成，重开弹窗也无法回滚。
- 修复建议：改为「先判定、后变更」——把 `equipSkill` 可行性预检抽成 store 纯函数 `canEquipSkill(skillId, slot)`，动 0 号槽前完成校验；或在 store 内提供原子化 `replaceSkillAtSlot(slot, skillId)`（内部先算后写、失败不留痕）。成功 toast 必须移到 `equipSkill` 返回 true 之后。

### P18-011 天赋 `initialize` 钳制越界 rank 后未同步回退 `bonusStats` —— 差额永久虚高

- 模块：角色 / 天赋
- 位置：[talents/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L186-L211)
- 表现：`initialize` 把越界 rank 钳制到 `maxRank` 后写 `allocations`，但 `bonusStats` 仍是从 DB 原样恢复的**未钳制**聚合值；按 P9-006 设计此处只对齐基线不重施加，于是 `lastAppliedStats = {...statBonuses.value}` 记录的是**钳制后**的较小值。
- 影响：`未钳制值 − 钳制值` 的差额永久留在 `bonusStats` 并被后续 `persistCharacter` 固化；此后任何 `unlearn` / `resetAllAllocations` / `reset` 只按基线扣除，差额永不可回收 → 属性永久虚高，正是 P11-108 注释声称要解决的「虚高值永不自愈」。
- 修复建议：`clamped.length > 0` 分支内按 `computeStatDiff(computeStatBonuses(savedAllocations), statBonuses.value)` 调 `characterStore.removeBonus(diff)` 并落库（与 P15-962 坐骑快照同法），再设置 `lastAppliedStats`。

### P18-012 `removeBonus` 的 0 下限截断会吞掉其他来源的加成且不自愈

- 模块：角色 / 属性口径
- 位置：[character/service.ts](file:///d:/openSource/wow_dnd/src/modules/character/service.ts#L321-L327)（`computeBonusChange` 移除分支 `Math.max(0, current - delta)`）；配合 `character/store.ts:656-662`、`useEquipmentState.ts:153-181`
- 表现：任何「扣除量 > 当前 `bonusStats[k]`」都会被 0 截断，而被截掉的那部分实际归属其他来源（装备/套装/坐骑）→ 这些来源的加成被静默吞掉。装备侧只在穿卸时才重新 `applyBonus`，不会自愈。基线错位入口客观存在：P18-011 的反向情形（DB `bonusStats` 未含天赋加成时 `unlearn` 超额扣）、旧存档无 `mountBonusApplied` 时 store.ts:991 回退为重算值、P15-200 对账只校验 HP/MP 四项不清洗 `bonusStats` 脏值。
- 影响：穿戴中装备的属性永久性丢失，玩家表现为「装备在身上但没加成」，且无法通过任何操作恢复。
- 修复建议：`removeBonus` 检测到 `bonusStats[k] < delta[k]` 时用 `errorReporter` 上报并回调 `equipmentStore.syncAppliedBonuses()` 做装备侧对账；中期方案是把 `bonusStats` 拆为按来源分账（`bonusBySource: { equipment, set, talent, mount, potion }`）后聚合，取消 0 下限。

### P18-013 `config_class_equipment` 是可编辑表却无任何运行时读路径（后台改动永不生效）

- 模块：后台管理 / 配置层
- 位置：[admin/types.ts](file:///d:/openSource/wow_dnd/src/modules/admin/types.ts#L197)（`CONFIG_TABLES` 第 13 项，声明 B 层可编辑）、[initializer.ts](file:///d:/openSource/wow_dnd/src/modules/data/initializer.ts#L438-L442)（只有 `initTable` 写入）、`config/cache.ts`（`invalidate` 仅支持 `'talents' | 'passives' | 'sets'`）、[core.ts](file:///d:/openSource/wow_dnd/src/modules/data/core.ts#L188)
- 表现：全库检索 `config_class_equipment` 的引用只有 5 类（Dexie 声明、备份/导入清单、后台默认数据与引用图、initializer 单向下种），**无任何 DbService / service / store 读取该表**；`CLASS_EQUIPMENT` 常量的引用方仅 `validate.ts` 与 `defaultData.ts`，`getClassEquipment()` 全库零调用方，即 initializer 注释所称「业务模块仍直接 import 静态常量」实际不存在。附证：该表索引声明了 `type`，但 `EquipmentItem` 无 `type` 字段（只有 `kind`/`subtype`），索引恒空，后台按 `type` 排序/筛选必然落空。
- 影响：这 13 件职业专属武器所在的 B 层表是「只写不读」镜像表，后台在「职业装备」页的所有增删改（含恢复默认、批量导入）对运行时零影响，与 `CONFIG_TABLES` 的 B 层 Hybrid 契约直接冲突。且这批装备不在 `unifiedItemTemplateCache` 合并源里（`initializer.ts:323` 只种 `EQUIPMENT_ITEMS + SET_PARTS`），而 `validate.ts:513/518` 已把它们当作合法 `itemId` 参与引用校验 —— 一旦掉落/商店/任务奖励引用其 id，校验通过但运行时查不到模板。
- 修复建议：二选一并同步文档。(a) 补读路径：`configCache` 增加 `classEquipment` 维度从 DB 读取、`invalidateConfigCache` 加对应分支（与 `talents/passives/sets` 同构），并把 `equipment/service.ts` 的 `checkClassRestriction` 数据源切到该缓存；(b) 若确认只是备份镜像，从 `CONFIG_TABLES` 移除该项（不再暴露给后台侧栏）、删掉 `core.ts:188` 的 `type` 索引，并把 `validate.ts` 的 `itemId` 全集收窄为统一缓存真实可见的 id。

### P18-014 导入备份 / 全量迁移后不失效模板缓存，也不发数据更新事件

- 模块：数据层 / 存档管理
- 位置：[ArchiveManagerPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/ArchiveManagerPopup.vue#L189-L192)（`refreshData()` 只做 `baseStore.loadAllData()` + `loadCharacterList()`）、`migrations/service.ts:121-129`；全库唯一缓存失效入口是 `admin/store.ts` 的 `invalidateConfigCache`（:297-309）
- 表现：`DATA_IMPORTED` 的唯一订阅方是 `audio/service.ts`（播音效）；`GAME_DATA_UPDATED` 仅由 `initializeData` / `reinitializeData` 发出。导入与迁移两条全量改写路径都不经过任何缓存失效入口。
- 影响：导入一份改过配置的存档（或跑完版本迁移）后，DB 已是新配置而内存仍是旧代 —— 物品/装备模板（名称、图标、`bonus`、`capabilities`）、天赋树、职业被动、套装定义继续按旧值渲染与结算；期间任何落库（如 `persistCharacter` 按旧模板算出的 `bonusStats`）都会把旧配置固化进玩家 C 层数据，只有刷新页面才一致。
- 修复建议：在 `data` 模块导出公共入口 `invalidateAllConfigCaches()`（`unifiedItemTemplateCache.invalidate()` + `configCache.invalidate()` + `inventoryStore.loadItemTemplates()`），在 `ImportService.importData` 成功后、`MigrationService.runStartupMigration` 成功后各调一次，并收口 `DATA_IMPORTED` 的订阅方，避免「只有 initializer 会通知」的分叉。

---

## P3（影响低，15 项）

### P18-016 `enterArea` / `init` 未清理挂起态，`onBattleResult` 不校验区域归属

- 模块：探索 / 战斗衔接
- 位置：[exploration/store.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L497-L506)（`enterArea` 只重置 areaId/grid/位置/visitedCells/campUsed/bossDefeated/completion/isExploring）与 `reset()`（:855-872 清全）、`onBattleResult`（:780-833）
- 表现：`enterArea` 与 `init` 都不清理 `pendingBattleCell` / `previousPosition` / `pendingEventCell` / `pendingEvents`，而 `ExplorationView.vue` 是直接调 `enterArea` 切区域、不经过 `reset()`；`onBattleResult` 仅按坐标 `grid.value[y]?.[x]` 取格，不校验坐标是否属于登记时的网格。战斗挂起期间切区域（或 init 重载网格）后，迟到的 `COMBAT_END` 会把**新区域同坐标格**误标 `completed`；若该格为 Boss 格则直接 `bossDefeated = true` → `checkCompletion` 判定完成 → `mapStore.markZoneCompleted` 回写通关态。`previousPosition` 残留还会把失败回退传送到上一区域的旧坐标。
- 修复建议：`enterArea` 起始处显式清理四项挂起态（或复用 `reset()` 的状态收口子集）；`pendingBattleCell` 增设 `areaId` 字段，`onBattleResult` 首行校验 `cellCoords.areaId === currentAreaId.value`，不匹配则丢弃并 `errorReporter.report`。

### P18-017 战斗中刷新页面丢失 `pendingBattleCell` / `previousPosition`，怪物格状态与战斗结果不一致

- 模块：探索 / 存档
- 位置：[exploration/store.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L741-L748)（移动到怪物格先推进 `playerPosition` 并 `persistState`，而挂起态为运行时态不入库）、`onBattleResult` 首行 `if (!cellCoords) return`（:781-782）
- 表现：战斗中刷新页面后，玩家恢复时**站在未击败的怪物格上**（`explored=true, completed=false`），两个挂起态双双丢失。站在怪物格上时 UI 点击当前格只放行 shop/board/rest（:724-729）→ 返回 false，必须先离开再走回来才能重新挑战，交互表现错乱；`previousPosition` 丢失使「失败回退到原位」语义失效。若战斗侧另有恢复并补发 `COMBAT_END`，`onBattleResult` 会静默丢弃结果，怪物格永不 `completed`，与战斗已发奖励不一致。
- 修复建议：怪物/Boss 格触发战斗时改为「不落库位置推进」——把 `playerPosition` 推进与 `pendingBattleCell` 一起作为运行时态，战斗结果确定后再落库最终位置；或在 storage 中持久化两者，`init` 恢复时对二者做一致性校验。

### P18-018 `revealGrid` 的死亡分支漏调 `checkCompletion()`

- 模块：探索
- 位置：[exploration/store.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L670-L677)（`shouldHandleDeath` 分支 `refreshGrid + persistState` 后直接 `return true`）；对照正常路径 :692、失败/胜利路径 :811/:828、Boss 路径 :1120
- 表现：该分支前一行已把最后一格置 `explored=true` 并递增 `visitedCells`，但完成判定被跳过。`checkCompletion` 全库仅 4 个调用点，`init` 不调用，`explorationComplete` 也不会重算 —— 玩家在「只剩最后一格未探索」时被陷阱/事件打死，若此后不再产生成功移动或就此退出，`explorationComplete` 与 `mapStore.markZoneCompleted` 均不回写，区域在大地图上停留「未完成」，下游解锁链受影响。
- 修复建议：`return true` 前补 `checkCompletion()`（与 :692/:811/:828 同口径），或把 `checkCompletion()` 上移到 `refreshGrid()` 之前统一收口。

### P18-019 商店商品生成与购买不校验角色等级，与 P17-011 掉落侧口径不一致

- 模块：商店 / 经济
- 位置：[shop/service.ts](file:///d:/openSource/wow_dnd/src/modules/shop/service.ts#L202-L234)（`generateShopItems` 只做类别匹配，不接收角色等级）、`shop/store.ts:463-517`（`buyItem` 无 `levelRequirement` 校验）；对照 P17-011 的 `buildItemPool(..., characterLevel)`
- 表现：铁匠铺/防具商行把 20 级史诗装备直接摆给 1 级角色且可购买，而探索掉落/宝箱侧已按「角色可穿戴等级」钳制。玩家可花光金币买回永久无法使用的装备，商店侧无任何提示或门禁，属金币陷阱。
- 修复建议：与掉落侧统一口径 —— `generateShopItems` 接收 `characterLevel`，装备类按 `levelRequirement ≤ characterLevel + 上浮档位` 过滤（保留适度超前购买空间）；或最低成本方案：`buyItem` / 商店 UI 增加「当前等级无法使用」二次确认提示。

### P18-020 库存扣减 best-effort 失败时把空列表写入 `currentItems`，商店面板瞬间清空

- 模块：商店
- 位置：[shop/store.ts](file:///d:/openSource/wow_dnd/src/modules/shop/store.ts#L568-L605)（生成商品路径中 `storage` 为 null 或缺该 `itemId` 时 `generated` 保持 null，购买仍放行）、`:670-673`（`currentItems.value = mergeItems([])`）
- 表现：两个失败分支（注释明示 best-effort 不回滚）之后，`currentGenerated` 为 null → 当前商品列表被置空。玩家看到商店被搬空，重新 `openShop` 后商品又全部出现（DB 未变），易诱发重复购买同一物品。
- 修复建议：失败分支不把 null 写入 `currentItems` —— `const currentGenerated = isBuyback ? await getShopItems(...) : (generated ?? await shopDbService.getShopItems(shopId, ...))`，取不到 DB 数据时保留原 `currentItems` 不动。

### P18-021 `applyPreset` 先扣费洗点后逐点 `learn` 且丢弃返回值，预设未过迁移与钳制

- 模块：角色 / 天赋
- 位置：[talents/store.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L489-L498)（扣费在 :432-441；`presets` 在 :214-215 是 `charData.talentPresets` 原样透传）
- 表现：`applyPreset` 先 `await resetAllAllocations()`（内部 `spendGold` 已扣金币、旧构筑已清空），再逐点 `learn`，布尔返回值被完全丢弃；而 `presets` 未过 `TALENT_ID_MIGRATIONS` 与 `maxRank` 钳制（`allocations` 走了，预设没走）。预设含旧 ID / 超额 rank / 已删除项时，金币已付、旧构筑已洗、新构筑只落地一部分，剩余天赋点滞留且界面无提示，玩家只能再付一次洗点费。
- 修复建议：`applyPreset` 前对 preset 复用 `initialize` 的迁移 + 钳制逻辑；`learn` 返回 false 累计计数，结束后 `spentPoints < 预设总点数` 时 `errorReporter` 上报 + toast 明确「已按可学部分应用，剩余 X 点」；更严格做法是先 dry-run 校验可完整应用再扣费。

### P18-022 卸下装备回灌背包会累加收集类任务进度 —— 可零成本穿卸刷收集

- 模块：背包 / 任务
- 位置：[useEquipmentOps.ts](file:///d:/openSource/wow_dnd/src/modules/equipment/composables/useEquipmentOps.ts#L54)（`doUnequip` 内 `cb.addItem()(id, 1)`）→ `useInventoryItems.ts:45` → `quest/store.ts:781`
- 表现：`doUnequip` 的 `addItem` 无条件触发 `notifyItemCollected` → `questStore.onItemCollected` 累加收集进度；穿戴侧 `removeItem` 不做任何回退，形成单向累加。与 `dropItem`（不调 notify）不对称。
- 影响：对任意作为收集目标的装备，玩家可「穿→卸→穿→卸」零成本无限刷收集进度（无金币、耐久、时间成本），绕过 P13-006 之外的另一条累计通道。
- 修复建议：给 `addItem` 增加可选入参 `opts?: { skipCollectNotify?: boolean }`，`doUnequip` / `equipItem` 回滚路径统一传 `skipCollectNotify: true`；只有来源为拾取 / 奖励 / 购买的入包才计入收集进度。

### P18-023 装备 / 套装部件的 `classRestriction` 数组未纳入配置校验

- 模块：配置校验
- 位置：[validate.ts](file:///d:/openSource/wow_dnd/src/data/validate.ts#L225-L257)（`validateItemSetReferences` 只查 `setId`）、`validate.ts:562-623`（`validateTalentAndClassRefs` 只查 `tree.classId` / `passive.classId` / `set.classRestriction` 标量）
- 表现：`config_set_parts.ts` 的 195 件部件与 `config_class_equipment.ts:501-503` 均以 `classRestriction: ['warrior']` 数组形态声明职业限制，并由 `equipment/service.ts` 的 `checkClassRestriction` 做成员判定，但 `validate.ts` 中 `CLASSES` 从未与该数组比对。
- 影响：职业 id 拼错或职业重命名时，对应装备对全职业 `checkClassRestriction` 返回 false → 永久不可装备，DEV 控制台零告警、后台无提示，属静默配置失效。
- 修复建议：在 `validateTalentAndClassRefs` 追加 `CLASS_EQUIPMENT` 与 `SET_PARTS` 的 `classRestriction?.every(c => classIds.has(c))` 校验，与既有 `set.classRestriction` 分支同构计入 `validCount`/`errors`（该函数已在 DEV 自执行块内，无需新增调用点）。

### P18-024 `HEAL_CRIT_MULTIPLIER` 是零消费点的死配置，其 `@see` 指向的分支实际用暴伤倍率

- 模块：配置 / 战斗
- 位置：[config/combat.ts](file:///d:/openSource/wow_dnd/src/config/combat.ts#L167)；`usePlayerSkill.ts:686/692`
- 表现：全仓检索 `HEAL_CRIT_MULTIPLIER` 仅命中定义行。其 `@see` 指向 `usePlayerSkill` 治疗分支，但该分支实际用 `rollPlayerCrit(...)` 的 `multiplier`（来源 `CRIT_DAMAGE_MULTIPLIER` + `crit_damage_multiplier` 属性修正）放大治疗量。调节该常量不改变任何行为（当前两者恰好同为 1.5 属巧合），治疗量实际被「暴伤」类词条间接放大，与配置名暗示的独立治疗暴击乘区不一致。
- 修复建议：要么治疗分支改用 `HEAL_CRIT_MULTIPLIER`（并明确是否叠加 `crit_damage_multiplier`），要么删除该常量与 `@see` 注释，避免留下不可用的调参入口。

### P18-025 玩家普攻的 `COMBAT_CRITICAL_HIT` 事件用未扣 Boss 护盾/无敌的伤害，与其余四条路径口径相反

- 模块：战斗
- 位置：[usePlayerAction.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerAction.ts#L352-L357)（`amount: finalDamage`）
- 表现：同函数内 `:331` 站位减伤 → `:333 applyBossDefenseMechanics` 得 `actualDamage`；`:343-348` 的 `COMBAT_DEAL_DAMAGE` 与 `:364` 之后的日志都用 `actualDamage`（P3-94/P3-178 已统一为「防御后实际伤害」），唯独暴击事件传未扣吸收量的 `finalDamage`。对照 `usePlayerSkill.ts:348/492/705`、`usePlayerItem.ts:180-185`、`usePetAction.ts:382-387` 全部传实际值。触发条件：普攻打处于 `damage_shield`/`invulnerable` 的 Boss 并暴击。
- 修复建议：`amount: finalDamage` → `amount: actualDamage`（同一局部变量已在 `:333` 可用），与其他四处 emitter 对齐。

### P18-026 `combatStore.consumeSkillResource` 是对外暴露的第二个资源扣除入口且不与主路径减免口径对齐

- 模块：战斗
- 位置：`combat/store.ts:722-725`（实现）与 `:798`（导出）
- 表现：`consumeSkillResourceBySystems(state.resourceSystems.value, skill)` 省略第三参等价于 `costReduction = 0`，而主路径 `usePlayerSkill.ts:172` 传入天赋减免。全库检索仅命中定义与导出两处，无调用方。即 store 对外暴露了一个「会按原价扣资源」的公共 API，一旦后续有 UI/新动作接入就会与主路径产生两套扣费口径（多扣玩家资源）。
- 修复建议：删除该实现与导出（与 `enemy/store.ts:389` 注释里「从未被调用的入口不保留」的既有处置口径一致）；若需保留则改为传入 `ctx.talent.resourceCostReduction ?? 0`，并与 P18-004 一并收口到 `skillResource.ts` 单一入口。

### P18-027 后台破坏性批量操作无防重入、无进度反馈

- 模块：后台管理 / UI
- 位置：[AdminForm.vue](file:///d:/openSource/wow_dnd/src/components/admin/AdminForm.vue#L29)（保存按钮无 `:disabled`）与 `:198-202`（Ctrl+S 同无守卫）、`useConfigCrud.ts:113-123`（`handleFormSubmit` 仅 try/catch，无 in-flight 标志）；[DashboardPanel.vue](file:///d:/openSource/wow_dnd/src/components/admin/DashboardPanel.vue#L239-L266)（`confirmResetAll` 立刻关框后 `for` 串行 `await resetTable` 15 次，期间无 loading/禁用；`:206-236` 导入导出同样无守卫）
- 表现：双击保存或连按 Ctrl+S 会并发进入两次 `saveRecord`；新建模式下第二次命中主键冲突抛错 → 被 catch 成「保存失败，请查看控制台」，而此时第一次已成功、列表已刷新，玩家看到凭空一条失败提示，无法判断是否存进去。重置全部配置执行期间再次点击「重置全部配置」→ 第二轮 `resetTable` 与第一轮并发交错（未跑完的表被再次 clear + 写入）；恢复同理可并发触发第二个导入流。
- 修复建议：`useConfigCrud` 增加 `saving = ref(false)` 并在 `handleFormSubmit` 首行守卫、`finally` 复位；透传给 `AdminForm` 新增 `submitting` prop 用于按钮 `:disabled` 与 Ctrl+S 提前 return。`DashboardPanel` 增加 `resetting` / `importing` ref 绑定 `:disabled` 并显示「重置中 (n/15)」进度（参照 `ArchiveManagerPopup.vue:204` 已有的 `busy` 模式）。

### P18-028 顶栏玩家信息区有可点击 affordance 但无任何点击行为

- 模块：UI
- 位置：[GameMain.vue](file:///d:/openSource/wow_dnd/src/components/GameMain.vue#L4-L13)（`player-info` 无 `@click`）与 `:372-384`（`cursor: pointer` + `:hover` 高亮）
- 表现：头像 + 名字 + 等级 + 金币在样式上给了标准可点击暗示，模板却未绑定任何事件，点击与悬停均无反应，而同样信息只在「角色」面板可见。
- 修复建议：补 `@click="openPopup('character')"`（复用 `useGameActions` 已有 `openPopup`，与底部导航「角色」同一路径）并保留 hover；或直接删掉 `cursor: pointer` 与 `:hover` 规则去掉虚假 affordance。建议前者。

### P18-029 `swapSkills` 只有 store 实现、UI 完全无入口，无法把技能移动到指定已占用槽

- 模块：技能 / UI
- 位置：[useSkillBar.ts](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillBar.ts#L52-L66)（实现并导出）、`skill/store.ts:64`、`skill/types.ts:245`（`@see swapSkills`）；`SkillsPopup.vue:217-230`
- 表现：全库 `swapSkills` 除定义/导出/类型注释外零调用方，技能栏模板无任何 `draggable`/`@dragstart` 绑定。目标槽为空时可「选中技能 → 点空槽 → 记忆」，但只要目标槽已被占用，点它会同时把右侧详情切到那个已装备技能、记忆按钮消失 —— 没有任何 UI 路径能把技能移动到指定已占用槽或交换两槽顺序，只能逐个遗忘再重记，且重记会落到第一个空槽（或触发 P18-010 的 0 号槽替换），顺序不可控。
- 修复建议：优先补 UI —— 点槽位后详情面板出现「移动到该槽」按钮，内部调 `skillsStore.swapSkills` / `equipSkill(skillId, index)`；若确认不做该功能，则删除 `useSkillBar.swapSkills`、`store.ts:64` 导出与 `types.ts:245` 的 `@see` 引用，避免死 API 被当作有效能力引用。

### P18-030 `config_classes.ts` 文件头累积 4 个 BOM，唯一一条 ESLint error 使 lint 门禁失败

- 模块：配置 / 代码规范
- 位置：[config_classes.ts](file:///d:/openSource/wow_dnd/src/data/config_classes.ts#L1)（首行为 4 个连续 `U+FEFF`）
- 表现：`eslint src test` 全量结果 **1 error / 105 warnings**，唯一的 error 即该文件 `1:1 Irregular whitespace not allowed (no-irregular-whitespace)`，导致 `pnpm lint` 退出码 1。单个 BOM 尚可解释为编辑器写入，出现 4 个说明每次工具/脚本改写该文件都在开头**追加**而非复用 BOM，属会持续增长的模式。
- 影响：lint 门禁无法作为「0 error」的通过判据（本轮基线只能记为「存量 1 error」）；BOM 位于模块最前，若未来有脚本按原文拼接配置或对文件做字节级校验，会带不可见字符。
- 修复建议：删除首行 4 个 BOM（保留无 BOM 的 UTF-8）；确认写入工具/脚本以无 BOM 方式落盘。`eslint --fix` 不会自动修 BOM 类的 `no-irregular-whitespace`，需手工删一次即可长期消失。

---

## 修复建议顺序

1. ~~**第一批（数据损坏，须先做）**：P18-001 → P18-015（字段级补齐，是 P18-001 在老存档上生效的前提）→ P18-002 → P18-003~~ —— **已完成**（[fixed_20261106085013.md](./fixed_20261106085013.md)）
2. **第二批（可刷取与经济）**：P18-005 → P18-006 → P18-007 → P18-022 → P18-019
3. **第三批（口径一致性）**：P18-004 → P18-011 → P18-012 → P18-013 → P18-025
4. **第四批（状态流转与交互断层）**：P18-008 → P18-016 → P18-017 → P18-014 → P18-009 → P18-010 → P18-020 → P18-021 → P18-018 → P18-028 → P18-029
5. **第五批（架构卫生）**：P18-023 → P18-024 → P18-026 → P18-027 → P18-030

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
| `eslint src test --ext .ts,.vue` | 1 error（P18-030 的 `no-irregular-whitespace`）/ 105 warnings（存量 `no-explicit-any` 等，未列入本轮清单） |
| `vitest run` | **244 文件 / 6810 用例全绿**（97.4s；第一批修复后基线，修复前为 243 文件 / 6784 用例） |
| 说明 | 第一批修复前的基线全绿而 P18-001（装备 `effects` 落库丢失）在生产路径必然失效，说明现有测试普遍直接构造运行时对象、绕过了「落库 → 读回」保真环节；第一批已成对补齐 DB 往返保真用例（P18-001 / 002）与逐表 id 集合一致性防回归（P18-003），后续批次涉及落库的修复须沿用同一口径。 |