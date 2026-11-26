# N5 第一阶段：PvP 对战「对局骨架」实施计划

## Context（为什么做、做到哪）

设计稿 [2026-11-25-ip-multiplayer-design.md](file:///d:/openSource/wow_dnd/doc/plans/2026-11-25-ip-multiplayer-design.md) 第八章把 PvP 定为 N5。N0~N4 已完成（连接码握手、战斗协作、探索协作、弱网健壮性、本地信令小工具），但全库检索确认：`mode==='pvp'` 只有协商与拒绝路径，**没有建房入口、没有两人上限、没有玩家→敌方战斗实体的任何代码、`AiStrategyType` 没有远控取值、镜像没有任何「视角」概念**。

完整 N5 实际是四块（对局骨架 / 面板复算 / 对局规则（时限·投降·判负·等级带）/ 观战）。用户已拍板**本轮只做第一块「对局骨架」**，目标口径是设计稿 8.1 与第五章 N5 验收的第一半：**跨机能完整打完一局 1v1，双方画面一致**。

本轮另两项已定裁决：
- **不给 `AiStrategyType` 加 `'manual'`**——那是面向怪物配置表/admin 下拉的数据枚举，怪物被配成 manual 会把单机战斗永久挂起。
- **v1 禁用对手消耗品**（引擎敌方侧无背包/物品系统）。宠物**不设禁用位**（决策修订 2026-11-26，覆盖设计稿 8.2 原文）：宠物是猎人/术士专属，禁用等于白削这两个职业一半战斗循环；v1 的实际形状是「客侧化身没有宠物位 → 只有房主自己的宠物能上场」。

本轮**明确不做**（下轮）：面板复算（继续信任自报快照）、回合时限/投降/连续超时判负、等级带拒入、观战模式、对手技能冷却逐条透出。

---

## 三条架构裁决

**A. 远控判据 = combat state 里的「远控敌方单位集合」**，不用 `origin` 扩值、不给 `EnemyInstance` 加运行时标记。
与既有 `partyUnits`（[useCombatState.ts#L133](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useCombatState.ts#L133)，注释已写明「空数组是单人模式唯一判据」）完全同构：新增 `remoteEnemyUnits`，空集合 ⇒ 单机/PvE 逐帧零变化。零奖励另用**数据口径**解决，不与「谁执行回合」这件正交的事焊死。

**B. 分流点只在 `advanceToNextUnit`，`singleEnemyTurn` 一行不改。**
化身永远喂不进 [singleEnemyTurn](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L530-L704)，因此其 L674 `enemyAction`、L677-697 胜负判定、L700/702 推进存日志全不受影响。

**C. 不拆 `hostRuntime.ts`。** 快照/日志/迟入追平/意图分发对 PvP 完全通用，只差「等谁」和「怎么结算」。在 hostRuntime 内加 `isDuel = room.mode === 'pvp'`，于 `beginPartyTurn` / `handleIntent` / `COMBAT_RESULT_FINALIZED` 三处分流到新的**纯函数模块**，不新增第 4 个 runtime 生命周期。

---

## 一、引擎侧（combat 绝不 import net）

### 1. `useCombatState.ts`
紧挨 L133 `partyUnits` 加 `remoteEnemyUnits: { enemyId, peerId, mana }[]` 与 `setRemoteEnemyUnits / findRemoteEnemyUnit / isRemoteEnemyUnit`，照 L333/L338 `setPartyUnits`/`findPartyUnit` 形状。生命周期归房间（`resetState` 不清，由 net 离房清），口径同 `partyUnits` L130-131。

### 2. `useInitiative.ts`（唯一改动点）
- 在 [L313 敌方 `else` 之前](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L292-L319) 插入分支：`remoteEnemy && state.isRemoteEnemyUnit?.(next.unitId)` → `state.turn='remote'`（复用现成 turn 值，房主面板自动走「等待远程行动」态）→ `remoteEnemy.current.runUnitTurn(id)`；无执行器时**按防御代打，不能像 party 分支 L300-305 那样跳顺位**（PvP 只有两个行动者，跳对手顺位＝对局永不结束）。
- holder 参数照 L43 `remoteParty` 的延迟绑定手法，避免与 store 互 import。
- **必须写可选调用 `state.isRemoteEnemyUnit?.()`**：`useInitiative.test.ts`(88 例) 用手写 state 对象，缺该字段时非可选调用会 TypeError 集体掀桌。这是本计划最大的机械性风险点，实现后第一件事就是跑该文件。
- 抽 `removeUnitFromOrderAndAdvance(enemyId)`（把 L534-555「单位不存在/已死 → 清先攻序 + 删效果容器 + 索引回退 + 继续推进」收成函数），`singleEnemyTurn` 改调用它，并挂给执行器复用——否则 AOE/DOT 杀死「尚未行动的下一顺位化身」后会 reject-不推进 → 对局停摆。协作路径的同类问题**本轮不动**（避免改既有断言）。
- `getUnitSpeed` L115-122 走敌方分支读 `stats.dex`，无需改。

### 3. 新建 `useRemoteEnemyAction.ts`（仿 [useRemotePartyAction.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useRemotePartyAction.ts)，零复制伤害公式）

| 函数 | 复用的现成件 |
|---|---|
| `applyRemoteEnemyAction(enemyId, intent)` | 四道门禁照 [L282-291](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useRemotePartyAction.ts#L282-L305) 次序：fighting → 实例存在 → hp>0 → `initiativeOrder[currentIndex]===enemyId` |
| `runEnemyAttack(e)` | `enemyBasicAttack`（[useEnemyAction.ts#L639](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts#L639)） |
| `runEnemySkill(e, skillId)` | `ctx.enemy.useSkill` + `enemyAttackWithSkill`（L711）；**本层自扣 mana**（敌方无资源体系，mana 存在 `remoteEnemyUnits` 项上），口径照 `runSkill` L214-228「行动真正成立才扣费」 |
| `runEnemyDefend(e)` | `useEnemyAction` **新增导出** `applyEnemyDefend(e)`——把 L982-1015 防御姿态整段搬过去，`case 'defend'` 改为调用它（行为零变化，AI 与远控共用一份，不再第二处写 `defend_stance_` id） |
| `settleTurn()` | `resolveCombatOutcome`；次序照 L78-90（先判胜负再推进，否则 cleanup 清空先攻序白跑） |
| `runUnitTurn(id)` | 已死/不存在 → `removeUnitFromOrderAndAdvance`；否则 `emit NET_ENEMY_TURN`（combat→net 最小信号，照 L317-322 注释同款） |
| `defendForTimeout(id)` / `isRemoteEnemyAlive(id)` | 复用 `runEnemyDefend`+`settleTurn` / 照 L308-311 |

- v1 放行面＝普攻 / **伤害型**技能 / 防御 / 跳过。治疗与增益型技能本轮拒绝并出中文日志（`handleEnemyHeal`/`handleEnemyBuff` 未导出，「效果挂谁容器」在 PvP 语义下未验证，留下轮）。
- 兜底守卫：`enemyAction` 入口（L933 之前）加 3 行 `if (state.isRemoteEnemyUnit?.(e.id)) { console.warn(中文); return 不行动 }`，防未来调度重构把化身喂进 AI。默认路径 `remoteEnemyUnits` 空 → 零成本，80 例不受影响。

### 4. 回合推进与迟到意图（三道权威）
1. net 权威：`handleIntent` PvP 下 `currentTurnUnitId !== 化身id` → `not_your_turn`（照 [hostRuntime.ts#L248-251](file:///d:/openSource/wow_dnd/src/modules/net/hostRuntime.ts#L240-L267)）。
2. 幂等令牌：`beginDuelTurn` 记 `awaitingEnemyUnitId`；意图命中后**先清令牌再执行**（照 L261-262 次序）→ 同回合第二条意图必然被拒。
3. 引擎权威：`applyRemoteEnemyAction` 第 4 道门禁再校验先攻序（报文可迟到，两层同判据才不双算）。
4. `COMBAT_RESULT_FINALIZED`（L313-318）清令牌与定时器（现成位置加一行）。

---

## 二、化身构造

### 新建 `net/netAvatar.ts`（纯函数，100% 单测）
`buildAvatarEnemy(snapshot, { enemyId, nick }) → EnemyInstance`，关键字段（已核实）：

| 字段 | 取值 | 理由 |
|---|---|---|
| `id` | `net-avatar:<peerId>`（`room.avatarUnitId(peerId)`） | 不与 `mob_*`/`boss_*` 撞，日志一眼可辨 |
| `dataId` | **空串** | `endCombat` 的任务上报是 `nativeEnemies.filter(e => e.dataId)`（[store.ts#L267-270](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L267-L271)）→ 图鉴/任务/区域掉落天然看不见它 |
| `name` | `对手·<nick>` | 房主 `CombatPopup` **零改动**即得对战语义 |
| `level` / `stats` | 快照原值（不缩放） | 设计稿 8.1 中立场地 |
| `physicalAttack/magicAttack/physicalDefense/magicDefense/critChance/dodgeChance` | `attributes.*` 原值 | `critChance/dodgeChance` 保持 0-100 口径，**不要再除 100**（归一已在 `toCritProbability`/`rollDodge` 内） |
| `attackType` | `inferAvatarAttackType(attrs)`：`mAtk > pAtk ? 'magical' : 'physical'` | [calculateEnemyDamage#L126-129](file:///d:/openSource/wow_dnd/src/modules/enemy/service.ts#L122-L138) 按它选 pAtk/mAtk |
| `damage` | `[round(atk*0.6), round(atk*0.6)]` 定值区间 | 公式实测为 `floor(atk*0.4) + rng(damage)`（`DAMAGE_BASE_COEFFICIENT=0.4`）→ 定值让化身普攻期望≈玩家面板值且**消除随机方差**（公平性＋单测可断言确切值） |
| `skillPool` | `[...snapshot.skillIds]` | `getAvailableSkills` 读它 |
| `expReward/goldReward` `drops` | `0/0` `[]` | 零奖励 |
| `mana/maxMana` | `attributes.maxMana` | 敌方侧无 mana 字段 → 存在 `remoteEnemyUnits` 项上，**不给 EnemyInstance 加字段** |
| `origin` | `'native'`（显式决策） | `isMechanicSummon` 是 allow-list，扩值不当零奖励判据；零奖励靠「0 值 + 空 dataId + lootPool null + noRewards」四重数据口径 |
| `isBoss` | 缺省 false | `initBossFeatures` 走类型守卫 → 无 phases 即空转；`assignEnemyPositions` 单只非 Boss 取 `{front,col:0}`，不干扰 |
| `aiStrategy` | 不设 | 见裁决 |

### enemy store 新增公共 API
`registerEnemyInstance(instance): boolean`（幂等 + `activeEnemyIds.push` + `skillCooldowns[id]={}`），显式命名导出。
**为什么不直接写 `enemiesCache`**：会漏 `activeEnemyIds`/`skillCooldowns` 初始化（`getAvailableSkills` 读后者），且破坏「缓存写入点只在 store 内」（P9-035 返回缓存引用、P15-700 就地写保引用两处成文不变量）。
**不需要 unregister**：`delete`（store.ts L392-402）是唯一回收点，`useCombatState.cleanup` 对全场 `enemyIds` 调用 → 化身随 `endCombat` 自动回收（要加用例锁死，防将来 cleanup 改成只清 native）。

### 房主开局链
「开始对战」（2 人在房 + 客侧快照到位）→ `registerEnemyInstance(buildAvatarEnemy(...))` → `setRemoteEnemyUnits([{enemyId,peerId}])`（**必须先于** startCombat）→ `startCombat([avatar], { lootPool: null, noRewards: true })` → 广播 `duel_start`。phase 复用 `'dungeon'`（不新增状态机相位，UI 按 mode 显示「对战中」）。
`syncPartyUnits`（hostRuntime L98-106）PvP 下必须空转并 `setPartyUnits([])`——不能让客侧同时是玩家侧队友单位 + 敌方化身。

---

## 三、协议层增量

**新增 2 种 `NetMessageKind`**（types.ts L78-93，同步 `NetMessagePayloadMap` L528-544 与 `roomStore.PASSTHROUGH_TYPES` L138-147，否则报文进不了 `subscribe`）：
- `duel_start`（房主→客）：`{ combatId, myUnitId, opponentName, opponentLevel, consumablesDisabled }`
- `duel_result`（房主→客）：`{ combatId, outcome: 'win'|'lose'|'draw'|'interrupted', reason? }`

不新增 `duel_reject`（复用 `intent_reject`）、不加 phase 枚举、不做 ready 协商。

**意图语义**：PvP 下 `unitId` ＝化身 enemyId（客侧 `mirrorStore.myUnitId` 在 `duel_start` 写成它 → [isMyTurn#L42-44](file:///d:/openSource/wow_dnd/src/modules/net/mirrorStore.ts#L42-L44) **零改动即正确**，按钮点亮仍走现成 `snapshot.turnOwner === myUnitId`）。`targetId` **房主权威固定、不采信客侧**（`selectEnemyAttackTarget` L506 自己选；客侧化身在房主引擎里没有宠物位，可达目标只有玩家一个，采信客侧只增作弊面），故客侧 UI 不显示目标选择器。`skillId` 白名单取化身 `skillPool` 且要求伤害型。

**`validateIntent` 分模式**（protocol.ts L384-408）：`NetIntentCheck` 加 `mode?: NetRoomMode`（缺省 `'coop'` → 现有调用与用例逐字不变），判定顺序保持「单位归属 → 枚举 → 必填 → 白名单」，coop 分支返回值不变。

**`NetEnemyState`**（types.ts L344-351，现仅 id/name/icon/hp/maxHp/alive）补**可选** `mana?/maxMana?/level?`。
**不加** `side`/`isAvatar`/`peerId` 侧向字段——视角判定以 `actorId` 为锚点（设计稿 8.6），加侧向字段等于把「谁在我方」变成协议责任。
`NetCombatLogEntry` 补可选 `actorId?/targetId?`（引擎日志本就有，`toLogEntry` L158-168 顺手带上）。

**`NetRoomRules` 不加 PvP 位**：消耗品复用既有 `allowConsumables`（默认 false）；宠物不设位（见 Context 的决策修订）。不参与协商的开关进 rules 会制造「可协商」假象，还要改 offer/hello/hello_ack 三处确认，是无收益的协议面扩张。

**错误码新增 1 个** `pvp_room_full`（**必须同步 `NET_ERROR_MESSAGES` 单源表 L126-141**，`asByeErrorCode` protocol.ts L363 靠该表判定）。人数上限改法：roomStore 加 `capacity = mode==='pvp' ? NET_PVP_MAX_MEMBERS(2) : NET_MAX_MEMBERS`，替换 L194 `canInvite` / L867 `createInvite` / L892 `acceptAnswer` 三处；`validateHello` 纯函数**不改**（L352 已支持 `maxMembers` 入参），由 roomStore 传 capacity。

**bus**：`GameEvents.NET_ENEMY_TURN`（[bus/types.ts#L187-191](file:///d:/openSource/wow_dnd/src/modules/bus/types.ts#L187-L191) `NET_PARTY_TURN` 旁，注释同款「combat → net」）+ `GameEventPayloadMap` 加 `{ unitId: string }`。

---

## 四、视角翻转（mirror 层，不复制快照类型）

新建 `net/duelView.ts`（纯函数）：
- `projectDuelView(snapshot, myUnitId) → { myUnits: NetPartyMemberState[]; opponentUnits: NetEnemyState[] }`，**全部以 actorId 为锚点、不看数组归属**：`enemies.find(e => e.id === myUnitId)` 映射进 `myUnits`（复用 `NetPartyMemberState` 类型，不新造）；`enemies` 其余 + `snapshot.self`（房主，锚点 `id==='player'`）归 `opponentUnits`；`snapshot.party` 非空时按 actorId 归类并 warn。
- `classifyLogSide(entry, myUnitId) → 'self'|'opponent'|'system'`（靠新 `actorId`，不靠文案）。
- `relocateLogMessage(message, { opponentName })`：仅一条白名单 `你 → 对手·<nick>`，**不改引擎产出的中文日志本身**（单机/协作文案零变化）。

> 诚实取舍：本轮不做「引擎产出中立视角文案」——那要重写 `useEnemyAction` 里几十条 `${e.name} 对你造成…`，波及 80 例与 PvE 观感。达成 8.5 的「血条/归属/徽标不依赖文案」目标，代价是 PvP 客侧日志行仍带 PvE 人称。开局/结束两条播报由房主以中立措辞写入引擎日志，双端看到同一句话。

`mirrorStore` 加 `isDuel / duelOpponent / duelResult / duelResultRecorded`（`begin`/`reset` L90-97、L112-120 同步清理）+ `view` computed（`isDuel ? projectDuelView(...) : { myUnits: members, opponentUnits: enemies }`）。`NetCombatMirrorPopup.vue` 只改数据源为 `view`（L113-190 两块），加规则徽标、隐藏目标选择器、`duelResult` 结算卡。

---

## 五、零奖励与战绩

**零奖励四重数据口径**（不新增发奖旁路）：① `expReward/goldReward=0` → `calculateVictoryRewards`（enemy/service.ts L208）累加为 0；② `lootPool:null` → `handleLoot`（[store.ts#L257-259](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L252-L259)）非 Boss 空池不掉；③ `dataId=''` → 任务上报天然排除；④ `startCombat` options 新增**唯一一位** `noRewards?: boolean`，`endCombat` 三处消费：跳过 `gainExp/gainGold`（L241-244，**关键**：`gainExp(0)` 仍会触发行文写档）、跳过 handleLoot 循环、跳过 quest 上报；并把 PvE 措辞分支化（开局 `遭遇 X！`→`与 X 开始对战！`；胜利不再输出「获得 0 经验值和 0 金币」）。缺省 false → 单机与协作逐字不变。

**PvP 不走 `sendSettlements`**：hostRuntime 的 `COMBAT_RESULT_FINALIZED` 分支 `isDuel` 时**早退**，改发 `duel_result`。这不是「数值为 0」的小事——照现路走下去客侧 `applySettlement`（guestRuntime L72-86）会**照跑 `persistCharacter()`** 并置 `mirror.settlement` 非空 → 遮罩被「0 收益结算」点亮、出现「已到账」语义，等于一次无意义写档 + 一次谎报风险。**必须加用例锁死「pvp 下 `combat_settlement` 发送次数为 0」。**

**战绩各记各的**：房主在 duel 的 `COMBAT_RESULT_FINALIZED` 里 `addLogEntry({type:'combat', message:'对战 对手·X：胜利（本局不计收益）'})`（[log/store.ts#L94-L126](file:///d:/openSource/wow_dnd/src/modules/log/store.ts#L94-L126)）；客侧 `guestRuntime` 收 `duel_result` 时记一条；**中断战绩由存活一侧本地自行判定**（收到 bye / `NET_PEER_LEFT` / 本机离房），双方各记 `interrupted`，不做二次协商。
落库口径写清：`addLogEntry` 返回 `Promise<void>` 且内部吞异常，调用方无法确证 → UI 文案一律用「战绩已记录（本机）」而非「已保存」；本局零收益故客侧**不调** `persistCharacter()`（无角色数值变更，调它反而制造「已落库」假象）。这条要写进注释块，防将来误抄成「已按 P21-052 校验」。

---

## 六、文件清单

**新增源**：`combat/composables/useRemoteEnemyAction.ts`｜`net/netAvatar.ts`｜`net/duelView.ts`｜`composables/useNetDuel.ts`（面板 PvP 逻辑，按「超 50 行抽 composable」红线从 `NetRoomPopup.vue` 抽离）
**改 combat**：`useCombatState.ts`（远控集合）｜`useInitiative.ts`（新分支 + 抽清理函数 + holder）｜`useEnemyAction.ts`（导出 `applyEnemyDefend` + 远控守卫）｜`store.ts`（装配执行器、暴露 `applyRemoteEnemyAction`/`setRemoteEnemyUnits`、`noRewards` 消费）｜`types.ts`
**改 enemy/bus**：`enemy/store.ts` + `enemy/index.ts`（`registerEnemyInstance` 显式命名导出）｜`bus/types.ts`
**改 net**：`types.ts`｜`protocol.ts`｜`roomStore.ts`｜`hostRuntime.ts`｜`guestRuntime.ts`｜`mirrorStore.ts`｜`index.ts`
**改 UI**：`NetRoomPopup.vue`（协作/对战二选一，现 L397 `createRoom` 未传 mode；2 人上限提示；「开始对战」按钮与中文明示禁用原因）｜`NetCombatMirrorPopup.vue`｜`useGameActions.ts`（duel 遮罩仍走现成 L213-220）
**不改** `CombatPopup.vue`（靠化身 `name` + `turn==='remote'` 现成态达成语义）

红线自查：combat 不 import net；跨模块只走 EventBus + `onGroup('net')`/`clearGroup('net')`；禁 `export *`；组件/composable 只从 `@/modules/net` 入口导入；不联机时零新初始化。

---

## 七、测试计划

**新增**：
- `test/modules/net/netAvatar.test.ts`：零奖励字段全套（`dataId===''`/`0`/`[]`）、`stats.dex` 透传、`attackType` 三例、**化身普攻确切伤害值**（seeded rng）、`isBoss` 缺省使 `initBossFeatures` 空转
- `test/modules/net/duelView.test.ts`：**视角翻转正确**（myUnitId 命中 enemies→myUnits、self→opponentUnits、party 空）、`classifyLogSide` 三例、代词映射表驱动 +「不含『你』原样返回」
- `test/modules/combat/useRemoteEnemyAction.test.ts`（核心，fake timers）：轮到化身**不推进**（`initiativeOrder`/`index` 不变、`turn==='remote'`）；注入意图后**恰好推进一格**；四道门禁各一例且均不推进；**同回合迟到意图被拒不双算**；化身已死占顺位 → 走清理不挂死；击杀→`endCombat('victory')` 且不再 advance；法力不足不扣蓝；非伤害型技能拒；防御效果 id；无执行器按防御代打不跳顺位
- `test/modules/combat/store.duel.test.ts`：`noRewards` 胜利后 `expGained/goldGained===0`、`gainExp/gainGold`/`handleLoot`/quest 均未被调、`combatLoot` 空、出现「你战胜了…」且不出现「获得 0 经验」；**缺省时 PvE 逐字不变（回归锚）**
- 扩 `net/protocol.test.ts`（pvp 全分支 + coop 回归 + `maxMembers:2` 第三人拒入）、`net/roomStore.test.ts`（capacity/canInvite/acceptAnswer/mode 透传/avatarUnitId 稳定）、`net/mirrorStore.test.ts`（isDuel 翻转、myUnitId=化身时 isMyTurn、begin/reset 清 duel 字段）、`net/hostRuntime.test.ts`（duel_start、`NET_ENEMY_TURN`→等待→超时代打、掉线立即代打、pvp 下 `setPartyUnits([])`、**`combat_settlement` 发送 0 次**、dispose 清远控集合）、`enemy/store.test.ts`（register 幂等 + 冷却表初始化 + cleanup 回收化身）

**既有测试波及评估**（已核）：
| 文件 | 风险 |
|---|---|
| `useInitiative.test.ts`(88) | 不传 `remoteEnemy` holder → 新分支恒不命中；但手写 state 缺 `isRemoteEnemyUnit` → **非可选调用会集体 TypeError**（最大风险点，实现后立即跑） |
| `useEnemyAction.test.ts`(80) | 守卫同样必须可选调用；`defend` 分支抽 `applyEnemyDefend` 后返回值/日志文本不变 → 应零改动 |
| `net/hostRuntime.test.ts` | 整体 mock `@/modules/combat` 为 `combatView` 对象 → 需补几个 no-op；mode 默认 coop → 既有断言不受损 |
| `net/protocol.test.ts`·`roomStore.test.ts` | 新增均为可选参数，coop 用例零改动 |
| `combat/store*.test.ts` | `noRewards` 缺省 false → 发奖链不变；需检查是否有 `toEqual(options)` 类断言 |

**贯穿**：`npx vitest run` 全绿 → `--coverage`（net 纯函数 100% 行）→ `npx vue-tsc --noEmit` 干净 → `npx eslint <改动文件>` 0 error；不触网、真实等待一律 fake timers。

---

## 八、风险与处置

1. **化身被 AI 误触发**（静默、直接改变对局结果）：结构性消除（分流在 advanceToNextUnit，链路根本喂不到）＋ `enemyAction` 入口中文 warn 守卫 ＋ 不加 manual 枚举 ＋ 用例「注入意图前该顺位不产生任何伤害」常驻。
2. **房主面板把对手当普通怪**：`name='对手·<nick>'` + `dataId=''` + `isBoss` 缺省 + `turn==='remote'` 现成态 + 空 lootPool → `CombatPopup` 零改动即可用。**残留**：仍用怪物血条样式渲染、仍播受击/暴击演出。v1 接受，对战专属 UI 样式留下一轮。
3. **`sendSettlements` 均分经验必须跳过**：见第五节，配锁死用例。
4. **`state.isRemoteEnemyUnit?.()` 可选调用**：写错即掀 88 例。
5. **阵亡化身占顺位导致停摆**：抽 `removeUnitFromOrderAndAdvance` + 专项用例。
6. **双灭平局**：`resolveCombatOutcome` 的 `draw` 在 PvP 真实可达，`duel_result.outcome` 含 `'draw'`，需覆盖用例。
7. **客侧快照未到位即开局**：startCombat 前硬校验，按钮禁用原因中文明示（本地态提示，不进 `NET_ERROR_MESSAGES`）。
8. **本轮信任自报快照**（已知限制）：对战模式面板灰置一行「本版本友谊赛不校验对手面板数值」，复算留下一轮。

## Verification
1. 分文件先跑：`useInitiative` / `useEnemyAction` / `hostRuntime`（风险表四行）→ 全量 `npx vitest run` → `--coverage` → `npx vue-tsc --noEmit` → `npx eslint <改动文件>`。
2. 手工双机冒烟：`npm run dev` 起站点，队友经 `http://<局域网IP>:端口` 打开同源页面 → 房主建「对战」房 → 走 N4 自动信令（`npm run net-relay`）或人工粘贴连接码建链 → 房主点「开始对战」→ 双方互打至一方阵亡 → 核对：双方血条/回合条一致、房主面板显示「等待远程行动」、结算面板无任何经验金币条目、冒险日志各出现一条战绩、关掉房主页面客侧显示明确中文提示且存档无损。
3. 单人回归：不开联机打一局 PvE，确认发奖/掉落/日志文案逐字不变。
