# N6 第一阶段：PvP「对局规则 + 面板复算 + 化身样式」实施计划

## Context（为什么做、做到哪）

N5 对战骨架已入库（`69d65c0`/`0f23451`/`19b968b`/`d065db8`），跨机能完整打完一局 1v1。TODO.md 登记的 N6 五候选项中，用户已拍板本轮做三项：

1. **回合时限与投降**（设计稿 8.4：1 次超时=强制防御、连续 2 次超时=判负、`intent: surrender`）；
2. **面板复算**（设计稿 8.3：客侧传原始构建数据，房主本地重算比对，偏差超容差拒入，敌方数值采用房主计算值）；
3. **化身专属 UI 样式**（现在化身与普通怪物卡完全同貌）。

**本轮明确不做**：客侧宠物并入房主引擎（宠物是 petStore 单例 + 先攻序 `'pet'` 字面量硬编码 + 敌方 AI 目标集 `['player','pet']` 硬编码，属引擎级重构，单独一轮）、观战模式（零基础且本地两人场景需第三台设备）、消耗品放行。

## 摸底结论（决定方案的三条事实）

- **装备实例无随机 roll**：`EquippedItem = 模板引用 + equippedAt`（[item/types.ts#L383-L385](file:///d:/openSource/wow_dnd/src/modules/item/types.ts#L383-L385)），bonus 固定在配置表模板 → 房主凭同版本配置表可复算词条数值。
- **`bonusStats` 是持久聚合值**：装备/天赋/套装/坐骑/历史物品残留（[useItemEffect.ts#L187](file:///d:/openSource/wow_dnd/src/modules/inventory/composables/useItemEffect.ts#L187) 属性直加）全都进它，**无法从裸装备精确重算回同一值** → 复算只能「六维链严格复算 + 加成层区间校验」，不能逐层全等。
- **判负/投降的最自然接入点是现成 `combat.endCombat(result)`**（[store.ts#L158-L183](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L158-L183)，带重入保护、内部 emit `COMBAT_RESULT_FINALIZED`，N5 战绩/下发链零改动）。**绝不复用 `abortDuel` 的 flee 路径**（`playerFlee` 是按敏捷概率成功，投降必须确定生效）。

---

## 三条架构裁决

**A. 复算器放 `net/panelVerify.ts` 纯函数，数据装配在 hostRuntime。**
纯函数吃「build + 配置表字典」吐校验结果，可脱离 Pinia/Dexie 全量单测；Dexie 异步读（装备模板按需批查、种族职业表房主本机已有）收在 hostRuntime 一个 async 装配函数里。数值推导一律调 character/equipment 模块**既有纯函数**（`computeInitialStats`/`computeEffectiveStats`/`computeAttributes`/`computeEquipBonus`/`computeMountBonus`），**绝不在 net 里重写公式**——单源红线。

**B. `surrender` 只扩 net 层意图枚举，不进 combat 层。**
combat 的 `CombatRemoteEnemyIntent` 无投降语义；房主在 `handleDuelIntent` **回合门禁之前**拦下 surrender（投降任何时刻都该被受理，包括非自己回合），直接终结对局。`validateIntent` 一字不改——surrender 永远到不了它，协作房间收到该 kind 会按现有枚举校验自然被拒（`illegal_intent`）。

**C. 倒计时客侧本地起算，不发明「剩余秒数」报文。**
`mirrorStore.turnRemainMs` 是零调用的预留位（[mirrorStore.ts#L45](file:///d:/openSource/wow_dnd/src/modules/net/mirrorStore.ts#L45)），回合时限 `rules.turnTimeoutMs` 已随握手双端确认——客侧收到快照 `turnOwner` 翻到自己时按同一时限本地起算即可，`snap` 通道可丢帧，靠网络逐秒同步反而抖。

---

## 一、对局规则（时限 · 投降 · 判负 · 等级带）

### 1. `net/hostRuntime.ts`
- **双计时器改造**：现有单一 `turnTimer` 继续用，但 PvP 下**房主自己的回合也挂时限**（`turnOwner === 'player'` 时武装；协作/单机零影响，判据 `isDuelRoom()`）。
- **连击计数**：`duelTimeoutStreak: { avatar: 0, host: 0 }`。
  - 化身超时 → 现成代打防御 + `avatar++`；意图命中路径（`handleDuelIntent` 成功分支）`avatar = 0`；
  - 房主超时 → `combat.playerAction({ type: 'defend' })` + `host++`；房主在时限内正常行动（回合离开 player 且非本方定时器触发）→ `host = 0`；
  - 任一计数达 **2** → `combat.endCombat(对方获胜结果)`，战绩与下发文案带原因（「对手连续超时判负」/「我方连续超时判负」）。
  - 对局结束/新开时对局清零（挂在现成 `COMBAT_RESULT_FINALIZED` 与 `startDuel`）。
- **surrender 分支**（在 `awaitingUnitId` 门禁**之前**）：`payload.kind === 'surrender' && payload.unitId === avatarUnitId(peerId)` → `endCombat('victory')`（房主视角胜）+ reason「对手投降」；身份不符按 `not_member` 拒。新增房主本地投降出口 `forfeitDuel()`：`endCombat('defeat')` + reason「我方投降」，经 `NetHostRuntime` 句柄透出给联机面板。
- **reason 透出**：`NetDuelResultPayload.reason` 已是可选中文字段（[types.ts#L481-L486](file:///d:/openSource/wow_dnd/src/modules/net/types.ts#L481-L486)），在 `COMBAT_RESULT_FINALIZED` 收口处按「本局结束原因」变量填充；`duelView.ts` 文案函数接受可选 reason 优先展示。
- **等级带拒入**（rules.levelBand 早已协商但从未生效）：`startDuel` 校验 `|房主等级 - 客侧等级| <= levelBand`（0=不校验），不过则返回中文原因。中立场地本来就无缩放，等级带是房间卡承诺的规则位，收掉。

### 2. `net/types.ts` + `protocol.ts`
- `NetCombatIntentKind` 扩 `'surrender'`（仅 net 层；`NetMessageKind` 不动，复用 `intent` 报文）。
- `NET_PROTOCOL_VERSION` 递增（快照形状 + 意图枚举都变了，旧版连接码必须被版本握手挡下）。
- **隐患修复**：`validateHello` 对非法 `turnTimeoutMs` 兜底为 **0**（[protocol.ts#L207](file:///d:/openSource/wow_dnd/src/modules/net/protocol.ts#L207)）→ 改为兜底 `NET_PARTY_TURN_TIMEOUT_MS`（0 会把队友回合挂成「立即代打防御」）。

### 3. UI
- **客侧** [NetCombatMirrorPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/NetCombatMirrorPopup.vue)：行动条加「投降」按钮（两步确认：首点变「确认投降?」，再点发出；倒计时归零不自动投降）+ 我方回合剩余秒数展示。
- **房主侧** [NetRoomPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/NetRoomPopup.vue) 对战区：我方回合倒计时（本地计时器，组件卸载即停）+ 同款两步确认投降按钮（调 `getActiveNetHostRuntime().forfeitDuel()`）。
- 倒计时逻辑 ≤50 行收进 `src/composables/useNetDuel.ts` 扩展（房主/客侧共用一个「剩余秒数」composable），组件不堆逻辑。

## 二、面板复算（设计稿 8.3）

### 1. 协议形状（`net/types.ts`）
`NetCharacterSnapshot` 增可选 `build?: NetCharacterBuild`（协作房间也带上，但房主只在 PvP 开局消费——避免同一快照两种形状）：

```ts
interface NetCharacterBuild {
  raceId: string; classId: string; level: number;
  potionStats: NetStats; allocatedStats: NetStats;
  bonusStats: Partial<NetStats>;          // 声明的聚合加成层
  equipmentSlots: { slot: string; templateId: string }[];
  mountChoices: (string | null)[];
  talentAllocations: Record<string, number>;
}
```

### 2. 客侧组装（`net/snapshot.ts`）
`buildCharacterSnapshot` 追加 build 装配：全部字段取自 `character.character` 既有存档字段 + 装备 store 的槽位→模板 ID 明细（取不到装备数据时省略 build → 房主 PvP 开局按「数据未就绪」拒开，协作不受影响）。技能白名单维持 `skillIds` 自报口径不变（本轮不动技能合法性）。

### 3. 房主校验器（新建 `net/panelVerify.ts`，纯函数）
`verifyDuelPanel(build, tables)` 依序四道，任一不过返回**中文原因**：
1. **模板合法性**：种族/职业模板存在；每个槽位 templateId 在本机配置表存在且槽位类型相符（未知 ID = 拒，直接挡「表外挂装备」）；
2. **六维链全等**：`computeEffectiveStats(computeInitialStats(种族,职业), potion, allocated, bonus)` 与声明 `stats` 逐维**精确相等**（同一纯函数、整数无舍入，全等成立）；
3. **面板 ±1%**：`computeAttributes(复算六维, 职业 primaryStat)` 与声明 `attributes` 逐项比对，容差 `max(1, 1% |声明值|)`（锁定 `computeAttributes` 输出口径，词条类 stat_modifier 不进面板，天然不参与比对）；
4. **加成层区间**：装备 Σ（`computeEquipBonus` 逐槽）+ 坐骑 Σ（`computeMountBonus`，静态表）为**下界**（当前穿着必须在聚合值里）；上界 = 下界 + 天赋 Σ + `NET_PANEL_HISTORY_TOLERANCE`（每维常量容差 30，吸收历史物品/控制台残留的合法加成；套装加成并入历史容差处理，不为它单独建复算链——套装评估器与 store 状态绞缠，为一个上限校验拆它不划算）。天赋 Σ：若天赋模块存在纯表函数则直接复用，若无则从 store 现逻辑抽一个纯函数导出（实现时先查，二选一，绝不在 net 重写）。
- **通过后数值采用房主复算值**（8.3 第 3 条）：`startDuel` 用复算出的 stats/attributes 覆盖快照值再喂 `buildAvatarEnemy`（化身构造器零改动，只是喂进去的数据换了来源）。
- 校验失败：`startDuel` 返回 `{ ok:false, message:'面板复算未通过：<原因>，对手无法入场' }`（房主按钮旁展示）；新增错误码 `panel_mismatch`（中文文案「对手角色数据与本版本数据表不符，无法开始对战」）经 `intent_reject` 之外的现成回执通道不需要——v1 只房主可见即可，客侧无感。

### 4. 数据装配（`hostRuntime.ts` 内一个 async 函数）
种族/职业：房主本机 baseStore 已加载；装备模板：按 build 里的 ID 集合走 equipment 既有 service 批查（一次 Dexie 读）；坐骑/天赋：静态表 / 已加载配置。开局前一次性装配完喂纯函数。

## 三、化身专属 UI 样式

- [CombatPopup.vue](file:///d:/openSource/wow_dnd/src/components/combat/CombatPopup.vue) 敌方卡：`combatStore.isRemoteEnemyUnit(enemy.id)` 判据（现成 API，[store.ts#L1114](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L1114)）→ 仿现成 `boss-badge` 加「玩家」徽章 + 卡片专属描边色（与首领色区分）；**受击演出保留**（它是行动反馈不是怪物语义）。
- 判定与色值常量收在 netAvatar 或组件内联样式，不新增数据字段（`NET_AVATAR_DANGER_LEVEL` 不动）。
- 客侧镜像已经是玩家侧视角渲染（`projectDuelView` 翻转），无需动。

## 四、测试（全中文用例名）

| 文件 | 新增 |
|---|---|
| `test/modules/net/panelVerify.test.ts`（新建） | 干净 build 通过 / 改面板一项 → 拒 / 改六维一项 → 拒 / 表外 templateId → 拒 / 加成层低于下界 → 拒 / 超上界 → 拒 / ±1% 边界内通过 |
| `test/modules/net/snapshot.test.ts`（扩写） | build 装配字段齐全、无装备数据时省略 build |
| `test/modules/net/hostRuntime.test.ts`（扩写） | 化身第 1 次超时=防御、第 2 次=判负且不再代打；中途正常行动重置计数；房主超时同规则；surrender 任意回合受理、非成员拒绝、协作房间收到被拒；房主 forfeit 路径；等级带拒入；reason 随 duel_result 下发 |
| `test/modules/net/protocol.test.ts`（扩写） | hello 非法 turnTimeoutMs 兜底 30s；版本位递增断言；surrender kind 通过 net 层类型 |
| `test/modules/net/duelView.test.ts`（扩写） | reason 优先于默认胜负文案 |
| 镜像倒计时（mirrorStore/guestRuntime 测试扩写） | turnOwner 翻到自己 → turnRemainMs 起算；翻走 → 复位 |

## 五、风险与对策

| 风险 | 对策 |
|---|---|
| 双端配置表版本不一致 → 复算必炸 | 协议版本递增已挡「不同构建」；同构建但后台改表（admin 热改）场景 v1 明示为已知限制，失败信息带「请双方使用相同数据表版本」 |
| `bonusStats` 历史残留超容差被误拒 | 容差常量集中一处、错误文案带具体维度和差值，出现误伤可调常量而非改逻辑 |
| 房主自己挂后台导致自己被判负 | 时限仅 PvP 房间生效；房主侧 UI 明示倒计时与「2 次超时判负」规则；投降/判负都走 `endCombat` 单一路径不双算 |
| surrender 与「同一回合第二条意图」门禁打架 | surrender 刻意放行在回合门禁**之前**（对局终止优先于回合公平），由 `duelEnemyId` 存在性做对局态门禁 |
| 新增快照字段撑爆 hello 报文 | build 只有槽位 ID + 几个数值表，远小于连接码里的 SDP；`ctl` 通道可靠有序 |

## 六、执行顺序

1. 协议/类型增量 + hello 兜底修复 + 版本递增（含 protocol 测试）
2. 对局规则：hostRuntime 双计时 + 连击判负 + surrender/forfeit + 等级带（含测试）
3. 复算：snapshot build 装配 → panelVerify 纯函数 → hostRuntime 装配接线（含测试）
4. UI：倒计时 composable + 双端投降按钮 + 化身徽章样式
5. 全量四件套：vitest → --coverage → vue-tsc → eslint 收口；TODO.md 与设计稿状态口径更新
6. **提交等用户明确要求再做**
