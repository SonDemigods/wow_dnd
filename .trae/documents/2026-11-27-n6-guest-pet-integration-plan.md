# N6 余项实施计划：客侧宠物并入房主引擎（对战）

> 日期：2026-11-27
> 设计稿依据：doc/plans/2026-11-25-ip-multiplayer-design.md 8.4 / 8.7
> 前置：N6 第一阶段已入库（00da26e / 7d219f2 / fc70716）

## 一、目标与口径

让猎人与术士的宠物在对战中**随客侧玩家进入房主引擎**，替代现行
「只有房主宠物能上场」的不对称口径（types.ts `NET_PVP_CONSUMABLES_DISABLED`
注释已预告本轮）。已确认口径：

1. **宠物是 AI 自动单位**（单机即如此：玩家只有姿态/指令目标三个干预位），
   客侧宠物由房主引擎按 `aiBehavior` 代走，客侧 v1 **不开放**姿态/指令意图。
2. **召唤占回合、阵亡有冷却**：客侧经新增 `summon` 意图召唤（与单机
   `summonPet` 对称，消耗该玩家一个回合）；宠物阵亡/持续耗尽后按单机
   `resummonCooldown` 同口径限制再召。
3. **宠物不判胜负**：对战胜负只看化身生死；客侧宠物存活而化身已死时
   房主引擎必须正常收场（不能让一只宠物拖着对局不走）。
4. **数据可复算**：宠物数值 = `createPetInstance(petType, ownerLevel+bonusLevel,
   growth)`（pets/service.ts:228，纯函数）；主人继承攻强取房主复算面板；
   宠物天赋倍率由 `build.talentAllocations` 复算；形态倍率恒 1（宠物主人
   只可能是猎人/术士）。客侧只上报 `unlockedPets + 养成(bonusLevel/affinity)`，
   区间校验后由房主自建实例，**不吃客侧数值**。
5. **本轮只做对战**：协作模式的客侧宠物不并入（敌方 AI v1 根本不选队友
   单位，useInitiative.ts:116 注释），留下一轮随观战一起排期。
6. **协议版本保持 v2**：本轮新增字段全部可选、新意图种类对旧房主显式
   回执 `illegal_intent`，无静默错乱路径；同一开发里程碑内不再跳版本，
   发布前统一冻结。

## 二、引擎现状锚点（已核实）

- 先攻：`useInitiative.buildInitiativeOrder`（:139-187）按 `enemies` 全量插入，
  宠物是玩家侧 `'pet'` 字面量（:151）；回合分支 `advanceToNextUnit` 对
  remote 化身已有专用分支（:317-330）。
- 化身执行件 `useRemoteEnemyAction`：attack 复用 `enemy.enemyBasicAttack`、
  skill 走玩家公式；目标选择复用 `selectEnemyAttackTarget`，
  **已会打房主宠物**（`getPlayerSideUnits()` = `['player','pet']`）。
- 宠物行动件 `usePetAction.petTakeTurn`（:268）：目标按 `aiBehavior`/嘲讽，
  伤害 = `(pet.damage + 主人攻×继承比) × 技能倍率 × 宠物天赋倍率(≤上限)`
  → `processDamagePipeline` → 暴击（:359-437）；宠物天赋倍率与 statModifiers
  读 `ctx.talent`（主人天赋的产物）。
- 宠物 tick（冷却/持续）在 `useInitiative.ts:267 petTickTurn`，走 petStore。
- 客侧对战视图 `duelView.projectDuelView`：`enemies.id===myUnitId`→myUnits，
  其余 enemies+self→opponentUnits；无任何宠物位。

## 三、实施方案

### 阶段 1：协议与构建数据

- `types.ts`：
  - `NetCharacterBuild` 增 `pet?: { unlockedPets: string[]; growth: { petId: string; bonusLevel: number; affinity: number }[] }`；
  - `NetCombatIntentKind` 增 `'summon'`，意图线增 `petId?`；
  - `NetEnemyState` 增可选 `pet?: { ownerPeerId: string }`（客侧归类用）；
  - 错误码无需新增（召唤非法走 `illegal_intent`，数据非法走 `panel_mismatch`）。
- `snapshot.ts`：客侧装配 `build.pet`（从本机 petStore 读 `unlockedPets` 与
  养成表；非猎人/术士不带该字段）。
- `protocol.ts`：`validateIntent` 放行 `summon`（带 petId）；`validateHello`
  不变。

### 阶段 2：房主侧复算（panelVerify 扩展）

- `panelVerify.ts` 增校验（在既有四道之后追加一道宠物道）：
  - `getPetOwnerByClassId(classId)` 与 `unlockedPets` 一致性（非召唤职业
    带 pet 即拒）；
  - petType 必须在定义表且在该职业解锁集内；
  - `bonusLevel ∈ [0, bonusLevelCap]`、`affinity ∈ [0, 100]` 区间校验。
- `character/talents`（或既有导出就近）增纯函数：从 `talentAllocations`
  复算 `petDamageMultiplier` 与宠物暴击相关 statModifiers；若现结构已能
  直接产出 `ctx.talent` 同形状则只做导出封装，不新建推导链。

### 阶段 3：combat 引擎——客侧宠物单位（引擎级，改动最重）

- 表示：客侧宠物**合成进 `state.enemies`**（EnemyInstance 形状：hp/maxHp/
  speed/dex 等取自复算 PetInstance），并新增平行注册表
  `remotePetUnits: { enemyId, peerId, instance: PetInstance, resummonCooldown }[]`
  + `findRemotePetUnit / isRemotePetUnit`（与 `remoteEnemyUnits` 同一套路，
  `useCombatState.ts`）。收益：玩家点选目标、AOE、快照投影、死亡清理
  全部零改动免费获得。
- 先攻：敌人在 `enemies` 里天然入序，无需动 `buildInitiativeOrder`
  （`getUnitSpeed` 走敌人 dex 口径，宠物速度即 `PetInstance.speed`）。
- 回合分支：`advanceToNextUnit` 在 remote 化身分支旁增 `isRemotePetUnit`
  分支 → 新文件 `useRemotePetAction.ts`：
  - 行动选择：复用 pets 层的 `selectPetAction` 决策（必要时从 petStore
    提纯为 pets/service 层纯函数，store 反向调用，单机行为逐帧不变）；
  - 目标选择：玩家侧集合仍 `['player','pet']`（房主宠物可被选中），
    嘲讽优先、否则 `ENEMY_ATTACK_PET_CHANCE`，复用既有函数；
  - 伤害：与 `usePetAction` 同公式，主人攻强取该 peer 化身的
    physical/magicAttack，倍率取阶段 2 复算值，形态倍率 1；
  - tick：轮头对 `remotePetUnits` 逐个降冷却/降 `durationRemaining`，
    持续耗尽 → 摘除并设 `resummonCooldown`；
  - 死亡：hp≤0 → 走既有尸体清理 + 设 `resummonCooldown`。
- 日志文案与房主宠物同风格，行动者 `actorType:'pet'`、actorId 用宠物
  单位 ID（客侧镜像着色按 peerId 归类，不靠文案）。

### 阶段 4：hostRuntime 接线

- 开局：面板复算通过后，若 `build.pet` 存在则按复算值预建实例
  （**不自动上场**，等 `summon` 意图）；化身注册与 `remotePetUnits` 同批清空。
- `handleDuelIntent` 增 `summon` 分支：门禁 = 轮到该 peer 化身行动、
  无存活宠物、`resummonCooldown=0`、petId ∈ 已校验解锁集；通过则建单位、
  计入该回合行动（清零超时连击）、广播快照；否则 `intent_reject`。
- 胜负口径：对局收场判定改为「化身死亡即分胜负」，敌方侧仅剩客侧宠物
  时不得维持 victory 判定（覆盖 `resolveCombatOutcome` 的「全敌死亡」口径，
  以 `duelEnemyId` 存活为准）。
- `buildSnapshot`：enemies 投影对宠物条目带 `pet:{ownerPeerId}`（与化身
  mana/level 同一处判据：查 `remotePetUnits`）。

### 阶段 5：客侧视图与操作

- `duelView.projectDuelView`：`enemy.pet.ownerPeerId === 我` → 归 myUnits
  （我方可视宠物卡），`turnOwner` 为该宠物时不算我方回合（倒计时自然
  不亮）；新增 `myPetUnitId` 透出。
- `NetCombatMirrorPopup.vue`：我方区渲染宠物卡（血条/名字）；轮到我方
  化身回合且「猎人/术士 + 有解锁 + 无存活宠 + 冷却 0」时显示「召唤宠物」
  按钮（宠物名可多个时取列表首个/下拉，v1 从简：多解锁时弹小列表选 petId）；
  `guestRuntime.ts` 增 `summon(petId)`。
- 房主侧 `CombatPopup.vue`：敌方宠物卡天然出现（就在 enemies 里），
  无需改动即获得「可点选/被 AOE」；确认卡面无化身徽章误挂。

### 阶段 6：测试与验证

- 单测：panelVerify 宠物道（区间/职业不符/表外 petId）；`useRemotePetAction`
  （行动选择、伤害与单机同参同果、tick 耗尽、嘲讽转火）；hostRuntime
  （summon 门禁四连拒、召唤占回合清连击、仅宠物存活时正常收场、
  重召冷却）；duelView（宠物归类 myUnits、回合归属）；snapshot build.pet
  装配；protocol summon 意图校验。
- 回归锚：单机宠物伤害逐帧不变（提纯重构后跑既有宠物全量用例）；
  协作模式零宠物路径零影响。
- 四件套：vue-tsc / eslint / vitest 全量 / coverage 抽查。

## 四、风险与对策

| 风险 | 对策 |
| --- | --- |
| `selectPetAction` 提纯动到 petStore，牵单机回归 | 提纯为纯函数 + store 反向调用，既有宠物全量用例当回归锚逐帧对齐 |
| 「仅剩客侧宠物」的收场口径与单机胜利判定绞缠 | 判定只在 hostRuntime 对战分支内改写，不碰 `resolveCombatOutcome` 本体 |
| 宠物天赋倍率复算链与 `ctx.talent` 形状不符 | 阶段 2 先核实形状，若无法低成本复算则 v1 宠物倍率取 1 并在口径中显式声明 |
| 客侧多解锁宠选择 UI 复杂度 | v1 小列表选 petId，不做编队/切换 |

## 五、验收

1. 双端猎人/术士对战：客侧可召唤宠物，房主战斗弹窗可见并可集火；
2. 宠物行动/伤害/嘲讽转火与单机同参同果（房主侧日志可见）；
3. 客侧镜像中自己的宠物显示在我方区，召唤按钮时机正确；
4. 化身死亡即时分胜负（宠物存活不收场）；宠物阵亡后进冷却可再召；
5. 非召唤职业带 pet 数据 → `panel_mismatch` 拒开；旧版本房主收到
   `summon` 意图 → `illegal_intent` 显式回执；
6. 四件套全绿，单机宠物路径回归零差异。
