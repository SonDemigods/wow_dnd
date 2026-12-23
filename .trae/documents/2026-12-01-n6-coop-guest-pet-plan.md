# N6 收尾：协作模式客侧宠物并入房主引擎

## Context

TODO 最后一项联机待做：协作（coop）模式的客侧宠物未并入房主引擎（8.8 节留待与本项同批，观战已先行落地）。对战（pvp）客侧宠物已在 N6 第二阶段落地（设计稿 8.8 节），其引擎原语——宠物实体挂 enemyStore + `remotePetUnits` 注册表、房主 AI 代走、轮头 tick、重召冷却、`outcomeEnemies` 胜负剔除、`build.pet` 上报通道、第五道 `verifyPetBuild`——**全部房型无关**，协作缺的是：意图放行、召唤处理、执行方向（宠要打敌人）、友伤守卫、结算守卫、客侧镜像归属与召唤入口。

## 已确认口径（用户拍板）

- **近乎免伤**：敌方 AI 不选协作宠物（与「不选队友」v1 先例一致）；玩家侧被守卫禁止误伤；唯一伤害源 = Boss 反击/反伤（回调落宠物实体），重召冷却由该路径激活。
- **房主网格不显示**：与 pvp 现状一致（中途入场宠物不分配站位），房主只在战斗日志辨认（`宠物名·昵称`），房主本机 UI 零改动。
- **召唤占回合**：与对战逐字对齐——「召唤成立 = 本回合行动」，合法拒绝保留回合。
- 协议保持 v2（coop 放行 summon 无新字段；旧房主对 coop summon 回执 `illegal_intent`，无静默路径）。
- v1 不做：客侧操作宠物技能选择（房主 AI 代走）、敌方 AI 选中远端单位。

## 关键既有事实（调研已验证）

- 宠物实体统一挂 enemyStore（`net-pet:<peerId>`）+ `remotePetUnits` 注册表；`outcomeEnemies`（useCombatState L207-211）剔宠物做胜负判定，房型无关，协作零改动受益。
- `summonRemotePet`（combat/store.ts L471-486）、`useRemotePetAction`（runUnitTurn/tickUnits/executePetTurn/departPet/冷却表）、轮头 tick（useInitiative L263-286）全部可复用。
- `build.pet` 通道房型无关（snapshot.ts `collectPetBuild` 无条件装配）；`verifyPetBuild`（panelVerify.ts L118-164）纯函数，导出即用。
- 协作队友回合：intent 驱动（NET_PARTY_TURN 等意图）；队友打敌人原语 `useRemotePartyAction.dealDamageToEnemy`（L93-189 管线全套）。
- 协作信任模型：队友数值直接采信自报 `member.character` → coop 宠物派生值同取自报值，不过四道面板复算。
- 敌 AI 目标集 `getPlayerSideUnits()`（useEnemyAction L474-491）天然不含远端单位（免伤口径免费成立）。
- 宠物表 AOE 技能共 3 个（魔暴龙 2、末日守卫 1），friendly 路径按单机口径照常可用（AOE 乘数 `PET_SUMMON_CONFIG.aoeDamageMultiplier` 0.8 逐目标）。

## 四大风险与对策（Plan 调研新发现）

1. **友伤面**：宠物挂 enemyStore 会进 `aliveEnemies`，而它是房主锁定目标/回落/AOE/普攻顺劈/本机宠物目标/客侧点目标（`dealDamageToEnemy` 按 targetId 查 enemies）的共同源头 → 新增 `attackableEnemies`（`aliveEnemies` 减 friendly 宠；无 friendly 宠时**恒等**引用返回），集中收口替换；`dealDamageToEnemy` 加房主侧权威守卫（targetId 命中 friendly 宠 → 拒且**不消耗回合**）。
2. **结算幻影掉落**：`endCombat` 胜利分支对 `state.enemies` 逐个 `handleLoot`（不认死亡也不认宠物）→ 存活协作宠会多 roll 区域掉落 → 该循环与 `enemyNames` 文案、`calculateVictoryRewards` 入参改 `outcomeEnemies`。
3. **回合三角竞态**：summon 与队友回合超时代打防御、回合保留语义并存 → 时序对位 `handleDuelSummon` L810-816 教训：定时器清理在门禁全过之后；新增 `finishRemotePartyTurn(unitId)` 收口入口（归属校验 + settleTurn，不写 skip 日志）。
4. **旧对象兼容**：`side` 字段可选缺省 hostile，pvp/手写测试对象不破坏；`protocol.duel.test.ts` 的「coop summon 拒」旧断言按新口径改。

## 实施阶段

### 阶段 1：协议与房主意图面（引擎零改动）

- `src/modules/net/protocol.ts`：`validateIntent` summon 分支 coop 放行（L439-445），petId 必填不变，注释同步。
- `src/modules/net/panelVerify.ts`：`verifyPetBuild` 私有改导出。
- `src/modules/net/hostRuntime.ts`：新增 `handleCoopSummon(peerId, seq, unitId, petId)`——成员存在 → `build` 存在 → `verifyPetBuild` 过 → petId∈解锁集 → 无存活宠 → 冷却清零 → **惰性派生上下文**（`calculatePetOwnerAttackBonus`/`calculatePetCritChance`/`calculateTalentEffects` 取自报 attributes/stats/talentAllocations，现算现用不缓存；`avatarEnemyId` 填 `room.partyUnitId(peerId)`、`ownerName` 填昵称）→ `createPetInstance` + `buildRemotePetEnemy`（coop 名称变体，不带「对手」字样）→ `registerEnemyInstance` → `combat.summonRemotePet({..., side:'friendly', ownerName})` → 失败回滚删实例 → 成功后 `clearTurnTimer()`/`awaitingUnitId=''`/清连击 → `combat.finishRemotePartyTurn(unitId)`。`handleIntent` coop 分支在四动作收窄前分流 summon，合法拒保留回合；`handleDuelSummon` 不传 side（缺省 hostile）。离房时该 peer 携宠离场收口。
- `src/modules/combat/composables/useRemotePartyAction.ts`：新增 `finishUnitTurn(unitId)`（归属校验 + settleTurn，无日志）。
- `src/modules/combat/store.ts`：暴露 `finishRemotePartyTurn`；`summonRemotePet` 播报名回落 `unit.ownerName`。

### 阶段 2：引擎方向与守卫

- `src/modules/combat/types.ts`：`CombatRemotePetUnit` 加 `side?: 'hostile' | 'friendly'`、`ownerName?: string`。
- `useCombatState.ts`：新增 `attackableEnemies` computed；`currentTarget`、`retargetIfDead` 改用它。
- `usePlayerSkill.ts` / `usePlayerAction.ts` / `usePetAction.ts`：AOE 与目标选择集合换 `attackableEnemies`（先读语义再换）。
- `useRemotePartyAction.ts`：`dealDamageToEnemy` 开头 friendly 宠守卫（拒且不耗回合）。
- `useRemotePetAction.ts`：`executePetTurn` 按 `unit.side === 'friendly'` 分叉到新函数 `executeFriendlyPetTurn`——照单机 `usePetAction.petTakeTurn` 口径打敌人：目标集 `attackableEnemies`；AOE 全体逐目标闪避、每目标 ×0.8；管线（攻方容器 `enemyEffects[petId]`）→ 天赋倍率（钳上限）→ 逐目标暴击 → Boss 防御/复活 → **Boss 反击回调用宠物实体承伤**；附带效果映射 `enemy`→怪、`self`→宠、`owner`→`enemyEffects['party:<peer>']`；事件 actorType='pet'。`runUnitTurn`/`tickUnits`/冷却共享不动。pvp 路径逐字节不动。
- `store.ts`：`endCombat` 的 `handleLoot` 循环、`enemyNames`、`calculateVictoryRewards` 入参 → `outcomeEnemies`。

### 阶段 3：客侧视图与召唤入口

- `src/components/popup/NetCombatMirrorPopup.vue`（coop 分支）：`foeUnits` 滤 `pet` 条目；`ourPets` 按 `pet.ownerPeerId === selfPeer`（roomStore.selfId）取；新增队友宠只读行；目标 watch 与 `onPickTarget` 排除宠物；`summonablePets` 去 `!isDuel` 早退、coop 放行（观战 `isMyTurn` 恒假自然无入口）；`waitingLabel` 补 coop 宠文案。
- `guestRuntime.ts` / `duelView.ts` / `spectatorRuntime.ts`：预期零改动，验证性用例覆盖。

### 阶段 4：文档与回归

- 设计稿增补 8.10 节（协作宠物口径：占回合、惰性派生、免伤平衡说明、房主网格不显示的 v1 取舍）；TODO.md 收尾。
- 提交拆笔（待用户批准）：feat(战斗引擎) / feat(联机) / feat(联机UI) / test / docs 或按实际聚合为 feat/test/docs 三笔。

## 测试清单

- `protocol.duel.test.ts`：coop summon 拒 → 放行；coop petId 缺失仍拒。
- `hostRuntime.test.ts` 新 describe「协作客侧宠物」（复用 `createHostHarness({}, 'coop')`，PEER_CHARACTER 带 build）：门禁逐个拒且回合保留、成立=队友回合并结束（先攻序含 `net-pet:<peer>` 与 `party:<peer>` 双顺位）、非召唤职业/表外/跨职业 petId 拒、多 peer 各自独立召唤、同 peer 双宠拒、冷却中拒、非本人回合拒、离房携宠收口。
- `test/modules/combat/`：`attackableEnemies` 恒等（无宠/仅 hostile）；房主普攻/技能/本机宠物 AOE 均跳过 friendly 宠；currentTarget 回落不落 friendly 宠；friendly 宠回合执行（单体数值、AOE×0.8、owner 效果落 party 容器、Boss 反击杀宠→冷却→可再召）；`dealDamageToEnemy` 友宠拒且不耗回合；`endCombat` 存活 friendly 宠不 roll 掉落、文案不含宠名。
- `test/components/popup/`：coop 宠不渲染进敌区/不可点选、我方宠与队友宠渲染、召唤按钮时机、观战无入口。

## 验证四件套

```
npx vue-tsc --noEmit -p tsconfig.json
npx eslint <全部改动文件>
npx vitest run test/modules/net test/modules/combat test/components/popup
npx vitest run          # 全量基线：300 文件 / 8319 例
```

PowerShell 5：无 `&&`，用 `;` + `if ($LASTEXITCODE -eq 0)`。全程中文注释/文案；未经用户指令不提交。
