# IP 联机（组队副本协作）实现方案设计

> 制定日期：2026-11-25
> 范围：新增 `net` 模块 + 战斗/探索联机改造，不改变构建与部署方式
> 状态：设计稿（待评审）

**目标：** 在不引入任何服务端部署的前提下，让 2~4 名玩家通过「IP / 连接码」直连，支持两种玩法：**协作副本**（组队进同一区域探索 + 回合制战斗）与 **PvP 对战**（1v1 玩家对决，N5 阶段）；单人玩法与静态文件部署零影响。

**架构：** WebRTC DataChannel 点对点 + 房主权威（host-authoritative）——房主浏览器运行现有单机引擎（combat / exploration store 原样复用），队友/对手只发送意图、接收事件流与回合快照渲染；本地 Dexie 存档口径不变，联机收益各自落本地档。房间分两种类型：`coop`（协作）与 `pvp`（对战），共用同一套连接码、协议与镜像渲染层。

**技术栈：** 原生 `RTCPeerConnection`（零新依赖）+ 既有 Pinia / EventBus / Dexie；连接码 = base64(SDP + ICE)，人工复制粘贴完成信令。

---

## 一、现状检查结论

### 1.1 架构现状（对联机友好，保留）

| 事实 | 位置 | 对联机的意义 |
|---|---|---|
| 战斗唯一对外入口 `startCombat(enemies, {lootPool})` / `endCombat(result)` | [store.ts](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L414-L420) | 房主侧执行引擎无需改造调用面，只是"由谁触发"变了 |
| 战斗结果经 `COMBAT_END { result }` + 盖章事件 `COMBAT_RESULT_FINALIZED` 广播 | [store.ts](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L161-L166) | 联机结果分发可挂同一事件组，不新增旁路 |
| 探索战斗触发链 `triggerBattle → EXPLORATION_BATTLE_TRIGGERED { monsterId, areaLevel, lootPool }` | [store.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L978-L989) | 该载荷即"联机开局报文"的现成形状 |
| 战斗 UI 主要由 `log.message` 驱动（只读中文消息渲染） | CombatPopup / LogPanel | 队友侧"远程战斗渲染"可以事件流 + 快照镜像实现，无需跑引擎 |
| 角色存档 `CharacterDataStorage` + `persistCharacter(): boolean` | [types.ts](file:///d:/openSource/wow_dnd/src/modules/character/types.ts#L745)、[store.ts](file:///d:/openSource/wow_dnd/src/modules/character/store.ts#L291) | 联机收益写回本地走既有口径，存档结构零变更 |
| EventBus `onGroup/clearGroup` 分组订阅 | [core.ts](file:///d:/openSource/wow_dnd/src/modules/bus/core.ts#L103-L124) | `net` 模块生命周期监听按 `'net'` 组管理，dispose 一次清空 |
| 依赖方向：上→下允许、同层经 EventBus/Store、`services` 单向收口 | [DEPENDENCY_GRAPH.md](file:///d:/openSource/wow_dnd/doc/project/DEPENDENCY_GRAPH.md#L291-L301) | `net` 放在与 UI 相邻的上层，向下调各 Store，不反向 |
| Admin 已知缺口 DISC-1：联机场景需补权限中间件 | [ADMIN_MODULE_DESIGN.md](file:///d:/openSource/wow_dnd/doc/module/ADMIN_MODULE_DESIGN.md#L38) | 本方案以"回合归属校验"覆盖协作场景最小需求，见 5.4 |

### 1.2 问题清单（按优先级）

| # | 优先级 | 问题 | 位置/影响 | 
|---|---|---|---|
| 1 | 高 | 全项目零网络能力：无 WebSocket/WebRTC 代码、数据只在浏览器 IndexedDB | 网络层与对等身份需从零建 |
| 2 | 高 | 战斗 UI 与本机 `combatStore` 深绑定，队友无引擎可跑 | 需新增只读"远程战斗镜像"数据源（N1 主工程量） |
| 3 | 中 | 探索网格为单角色私有（`char_exploration` 按 characterId 落库） | 联机副本需"共享网格"实例，与单人网格隔离 |
| 4 | 中 | 事件载荷口径为"最小信号"，不含完整业务对象 | 联机报文协议独立成层，不塞进 EventBus 载荷 |
| 5 | 低 | 浏览器无法监听端口，纯静态部署无信令通道 | 信令用"连接码人工交换"绕开；LAN 场景经 IP 直接访问房主页面获取房间码 |

---

## 二、设计原则

1. **静态部署红线**：前端仍是 `vite build` 产物，可直接放任意静态服务器 / file 级 HTTP；联机零服务端进程。公网打洞失败时文档指引自建 TURN（部署例外由玩家自担，不进构建）。
2. **房主权威**：一切数值（伤害、掉落、奖励）只在房主浏览器计算，队友仅发送意图 + 自己的角色快照；从根上消灭双引擎状态漂移，也天然满足"队友掉线不污染战斗"。
3. **单机零侵入**：不联机时 `net` 模块完全不初始化（懒加载 `RTCPeerConnection`），现有单测与行为不受影响；联机改造以"新增旁路"而非"改写既有 action"为准。
4. **单源口径延续**：掉落/穿戴/日志等既有单源判据（如 `checkEquipWearable`、掉落等级只跟地图等级）在房主侧原样生效，队友侧只做展示与本地记账。
5. **收益落本地**：经验/金币/物品/装备由队友客户端在收到"结算事件"后写自己的 store 并 `persistCharacter()`，失败按既有 P21-052 口径"未到账不宣称"。

---

## 三、总体架构

### 3.1 连接拓扑与建连流程（"IP 联机"落地形态）

```
房主(H) ── RTCPeerConnection ── 队友A(G1)      均为浏览器标签页
       └── RTCPeerConnection ── 队友B(G2)      DataChannel：ordered + reliable
```

- **局域网**：房主把自己机器上的静态站点地址（`http://192.168.x.x:端口`）发给队友 → 同源自页面 → 页内「创建房间」生成房间码（含 offer SDP+ICE），队友「加入房间」粘贴房间码 → 生成应答码回传房主 → 完成握手续连。IP 用于拿到同源页面，连接码只承担信令。
- **公网**：同一套连接码流程（双方各自部署/打开同一版本页面即可），依赖 STUN 收集 ICE 直连；对称 NAT 场景按文档自建 TURN（配置项进联机面板"高级"）。
- **握手报文**携带：协议版本（构建 hash）、角色快照摘要、昵称、**房间类型与规则**（`mode: coop | pvp`；pvp 附带规则位：等级带、是否允许消耗品、回合时限）；类型/版本不一致直接拒绝并提示"双方需同版本 / 非本房间邀请"。

### 3.2 双通道消息设计

| 通道 | 语义 | 内容 |
|---|---|---|
| `ctl`（有序可靠） | 会话控制 + 低频状态 | 握手、心跳(2s)、离房、意图（action）、结算事件、网格揭示结果 |
| `snap`（可靠、可跳序 `ordered:false`） | 回合快照 | 全队 HP/法力/资源、敌人 HP/状态、先攻序、回合数、本回合结果日志尾巴（晚到成员以最新快照追平） |

信封统一：`{ v, room, ch, seq, from, type, payload }`；`seq` 单调递增用于重连去重与断点补发（可靠通道内仅做幂等，不重传业务）。

### 3.3 状态与权威模型

- 房间状态机：`idle → hosting/joining → lobby → dungeon(combat|explore) | duel(combat) → closing`。
- 房主持有：副本网格实例（coop）或竞技场战斗实例（pvp）、战斗引擎（既有 combatStore）、结算裁决。
- 队友持有：本机单人 store 全部照常（自己的角色/背包/任务），联机期间战斗与网格视图切换为"远程镜像只读模式"。
- 意图校验（房主侧）：`from` 必须是入房成员；action 必须属于当前回合拥有者；探索揭示必须指向可达格。违规意图丢弃并回执 `NET_REJECT(reason)`。

---

## 四、模块设计（新增 `src/modules/net/`）

```
net/
  types.ts        报文协议 v1、NetMessage 信封、角色快照 NetCharacterSnapshot、错误码
  protocol.ts     连接码编解码（base64url JSON：SDP+ICE+ver+nick）、握手校验
  transport.ts    RTCPeerConnection 封装（每队友一条 PC，双 DataChannel，重连/ICE 重试）
  roomStore.ts    Pinia：房间状态机、成员表、连接状态 UI 投影
  hostRuntime.ts  房主侧：接收意图 → 调既有 engine → 组播事件/快照（N1/N2 主战场）
  guestRuntime.ts 队友侧：发意图、收事件/快照 → 写 RemoteMirror
  mirrorStore.ts  远程战斗/网格只读镜像（供 UI 在联机模式渲染，字段形状对齐 combatStore 投影）
  index.ts        显式命名导出（对齐 modules 层命名约定）
```

- **bus 集成**：新增 `GameEvents.NET_*` 组（`NET_PEER_CONNECTED / NET_PEER_LEFT / NET_ROOM_STATE / NET_COMBAT_SNAPSHOT / NET_INTENT_REJECTED / NET_SETTLEMENT_APPLIED …`），全部进 `GameEventPayloadMap`，载荷最小信号（如 `{ peerId }`），UI 自行查 `roomStore/mirrorStore`。
- **依赖方向**：`net` 与 UI 同层偏上，可 import combat/exploration/character store（上→下）；被 import 仅限 UI 组件与 GameBootstrap。不新增 services 出口。
- **UI 新增**：联机面板弹窗（创建/加入、连接码文本框、成员列表与连接灯、延迟显示、断开/踢出）；战斗与探索界面以 `roomStore.mode` 切换数据源（本机 store ↔ mirrorStore），组件结构不动。

### 4.1 战斗协作时序（N1 核心）

```
Guest                          Host
  │ intent: useSkill(301,target) │
  ├──────── ctl ────────────────▶│ 回合归属校验 → combatStore 执行
  │                              │ 正常产出 addCombatLog / 状态变化
  │◀────── ctl: 战斗日志事件 ×N ──┤（log entry 序列化，含中文消息）
  │◀────── snap: 回合快照 ───────┤（每次敌人/成员状态净变化合并广播）
  │        …重复至 endCombat     │
  │◀── ctl: COMBAT_SETTLEMENT ───┤ P20-027/030 口径的 per-玩家结算
  │ 本地落账 + persistCharacter  │（false → UI「未到账，稍后重试」）
```

- 房主自身的行动直接走本机路径，不经网络。
- 掉线成员：回合跳过（保留先攻位，超时 N 秒视为防御），重连后补最新快照。

### 4.2 探索协作时序（N2）

- 副本网格由房主 `enterArea` 生成并持有；队友发 `reveal(x,y)` 意图，房主以**触发者身份**执行 `revealGrid`（陷阱/宝箱事件归属触发者，掉落归触发者）。
- 战斗格触发时按 4.1 开局；`pendingBattleCell` 语义只存在于房主侧。
- 队友的网格视图 = 房主广播的格子增量（类型/状态/坐标），本地不落 `char_exploration`（联机副本结束即弃，个人收益已落各人档）。

### 4.3 角色快照与数值一致性

- 入房时队友提交 `NetCharacterSnapshot`：等级、职业、种族、六维、面板（pAtk/mAtk/def/crit/dodge…）、装备栏摘要、技能列表、宠物配置。房主据此建战斗成员，**不重算面板**（面板由队友侧既有派生链产出，房主信任 + 显示校验，符合协作定位）。
- 战斗中途换装/升级（联机窗口内 UI 禁改装备，避免快照过期）。

---

## 五、分阶段路线图

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **N0 骨架** | `net` 模块 + 协议 v1 + 连接码编解码 + 联机面板；握手/心跳/断开；房间成员列表与联机聊天 | 两浏览器标签互见在线；断开 30s 内自动重连；单人模式全量回归零失败 |
| **N1 战斗协作** | 意图上行、房主执行、日志事件流 + 回合快照下行、`mirrorStore` 远程渲染、per-玩家结算落本地 | 2 人跨机击败 1 个 Boss：双方日志/血条/资源一致；经验金币物品各自到账并落盘；回合归属违规意图被拒 |
| **N2 探索协作** | 共享网格增量、队友揭示意图、陷阱/宝箱/事件归属触发者、掉线跳过回合 | 2 人协作通关 1 个区域；掉线成员归队后可继续揭示 |
| **N3 健壮性** | join-in-progress（战斗中迟入补快照）、心跳调优、TURN 配置入口、版本握手拒绝文案、弱网（模拟 300ms/2% 丢包） | 弱网下战斗不卡死、不双算；迟入者 3s 内追平画面 |
| **N5 PvP 对战** | `pvp` 房间类型：1v1 竞技场、对手实体化（manual 敌方单位 + 远程意图）、面板复算校验、回合计时/投降、友谊赛结算（详见第八章） | 跨机 1v1 完整打完一局：双方画面一致、改数据方被复算拒入、超时判防/判负规则生效 |
| **N4 可选扩展** | 本地一键信令小工具（玩家自选运行，不进前端构建）解决公网信令；观战模式（PvP 优先受益） | 另行设计，不阻塞 N0~N3/N5 |

**贯穿要求**：每阶段 `npx vitest run` 全绿 + `vue-tsc` 干净；`net` 协议纯函数（protocol/编解码/意图校验）100% 单测，store 级 ≥80%；EventBus 监听一律 `onGroup('net')` 并在 dispose `clearGroup`。

---

## 六、验收标准（整体）

1. 单人游玩路径行为与性能零变化（`net` 懒加载，无联机时不创建任何 PC/定时器）。
2. 静态产物部署（任意 http-server）即可双人跨机联机通关副本，全程无自研服务端。
3. 战斗结果、掉落、日志文案与单人完全同构（房主与队友看到同一中文日志流；掉落等级仍只跟地图等级绑定）。
4. 任一方关闭页面：另一方收到明确中文提示并可正常结束/继续，存档无损。
5. 协议报文全部有版本字段；旧版本连接码给出「双方需同版本」中文提示而非静默失败。
6. PvP 对局：未通过面板复算的对手无法入场；对局全程双方渲染一致；改面板数字的客户端在复算下必然被拒。

---

## 七、风险与兼容性

| 风险 | 影响 | 缓解 |
|---|---|---|
| WebRTC 对称 NAT 打洞失败（公网） | 公网部分玩家连不上 | 局域网为主场景；文档给 TURN 自建指引（部署例外玩家自担）；N4 信令工具兜底 |
| 房主关页面 = 战斗中止 | 体验受损 | v1 明确"房主退出需重新开局"，收益按最后结算点发放；房主迁移列为远期另案 |
| `CombatPopup` 等 UI 深绑本机 combatStore | mirrorStore 需对齐投影字段 | N1 先以"日志流 + 最小快照"渲染（不追求逐帧动画一致），复杂演出降级为简化版 |
| 队友面板作弊（自报快照） | 协作公平性 | 协作定位接受"信任自己角色"；房主侧显示区间校验；管理端权限归 DISC-1 后续 |
| DataChannel 消息体积（快照过大） | 弱网卡顿 | 快照字段白名单 + 仅净变化；战斗日志分条流式发送 |
| 与既有 P21-052 落库口径冲突 | "宣称到账"谎报回归 | 结算写回严格 `await persistCharacter()` 判 false，复用既有告警文案 |

**兼容性**：不改存档结构、不改事件既有语义、不新增 npm 依赖；`admin` 配置表与数据校验全链路不受影响；本方案兑现 [ADMIN_MODULE_DESIGN.md](file:///d:/openSource/wow_dnd/doc/module/ADMIN_MODULE_DESIGN.md#L38) DISC-1 中"联机场景需补充权限中间件"的最小协作子集（回合归属校验），管理后台多人权限仍留作后续。

---

## 八、PvP 对战模式设计（N5）

### 8.1 对局结构

- **1v1 竞技场**：`pvp` 房间固定两人，无探索网格，lobby 就绪后由房主直接开一场"竞技场战斗"——无掉落、无经验，纯胜负判定。
- **中立场地**：双方等级/属性不做地图缩放（与 PvE 的"敌人按区域等级建实例"不同），按各自面板原值进场；房间卡声明**等级带**（推荐 ±3），入房校验不符即拒。
- **规则开关**（房主在房间卡声明，随握手协商确认）：消耗品 允许/禁用、回合时限（默认 30s）。宠物**不设开关**：宠物是猎人/术士专属机制，不是人人可得的收益，为它削平职业差异没有意义。

### 8.2 引擎复用：对手 = manual 敌方单位 + 远程意图

- 复用现有 `startCombat([enemy], ...)` 调用面：客侧玩家由 `NetPlayerCombatantFactory` 依 `NetCharacterSnapshot` 构造成敌方侧 `EnemyInstance` 形状的战斗实体（stats / 技能池 / 暴击闪避 均取自复算面板）。
- 新增 `aiStrategy: 'manual'`：[useEnemyAction](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useEnemyAction.ts) 的决策入口遇 `manual` 单位时**不做 AI 判定**，改为挂起等待该单位的远程意图（普攻/技能/防御/消耗品），由 hostRuntime 注入既有技能执行链——执行、先攻、效果容器、日志全部走现路径，与协作模式同一条引擎。
- 双方回合都在先攻序内；`manual` 单位回合开始即启动回合计时器，快照广播"等待对手行动 + 剩余秒数"。
- 房主自身仍是玩家侧角色，其行动路径与单人完全一致（不经网络）。
- **宠物不设禁用位**（决策修订 2026-11-26）：宠物是猎人/术士专属，不是人人可得的收益，禁用它会平白削掉这两个职业的一半战斗循环。v1 的实际形状由引擎决定——客侧玩家在房主引擎里是单个敌方侧化身实例，**没有宠物位**，故只有房主自己的宠物能上场；对称化（给客侧也挂宠物单位）留待 v2。

### 8.3 公平性：面板复算而非自报（PvP 关键差异）

协作模式信任"自己角色的自报面板"（4.3），**PvP 不接受自报**：

1. 客侧提交的是**原始构建数据**：装备栏明细、天赋配置、种族职业等级、消耗品清单（而非派生面板）；
2. 房主用同版本 character 模块的派生链**本地重算**对阵面板，与客侧声明面板比对，偏差超容差（±1%）→ 拒入并提示"面板校验失败"；
3. 校验通过后，敌方实体数值一律采用**房主计算值**；
4. 技能合法性由房主按同版本数据表裁决（客侧意图里的 skillId 必须在复算出的技能列表内）。
5. 房间卡与结算面板明示"校验通过"徽标；消耗品若允许，仅限复算清单内的物品与数量。

> 残余风险：原始构建数据仍可能填表外的假装备（配置表内的合法 id + 异常组合）。v1 接受该风险（局域网友谊赛定位），复算已封死"直接改面板数字"这条最廉价作弊路径。

### 8.4 胜负与结算

- 判负条件：阵营全灭 / 投降（`intent: surrender`）/ 连续 2 次回合超时（1 次超时=强制防御）。
- **v1 友谊赛：零奖励**——不落经验金币物品，双方各自本地记 `战绩（胜/负/中断）` 一条到冒险日志；避免"自报结算可刷奖励"的 exploit。
- 排名/竞技场奖励留待有服务端后另案。
- 中断处理沿用风险表"房主退出=对局中止"口径：按最后快照记"中断"，不计胜负。

### 8.5 镜像渲染

PvP 复用队友侧 `mirrorStore` 只读渲染，但**双方画面视角不同**：房主看本机战斗 UI（敌=对手实体）；客侧 mirror 需做"视角翻转"投影（自己显示在玩家侧、对手在敌方侧），日志消息由房主以中立视角产出、客侧按 `actorId` 本地重定位显示，不依赖消息文案改写。

### 8.6 PvP 专属风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 意图延迟导致回合等待体验差 | 对局节奏拖沓 | 回合计时 + 快照心跳；LAN 内实测；公网弱网提示 |
| 原始构建数据造假（表内合法 id 的异常组合） | 数值不公平 | v1 明示友谊赛；后续可加"组合合法性校验器"（装备槽位/等级门槛复核） |
| 视角翻转渲染错位 | 客侧看错目标/血条 | mirror 投影以 `actorId` 为唯一锚点，N5 验收含双机截图比对 |
| 只有房主侧宠物能上场 | 猎/术对手感到不对等 | v1 明示「对手宠物不参战」，v2 给客侧挂宠物单位；不对宠物设全局禁用位（会误伤两个职业） |
