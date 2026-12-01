# N6 余项实施计划：观战模式（spectator）

> 日期：2026-11-30
> 设计稿依据：doc/plans/2026-11-25-ip-multiplayer-design.md L140（「另行设计」）
> 前置：N6 第二阶段（客侧宠物并入）已入库（c6f5964 / fc50826 / 5609703）
> 已确认口径：本轮**只做观战**（协作宠物再下一轮）；**协作 + 对战房都可观战**；
> 观战走**人工邀请码**接入（自动信令中继零改动）。

## 一、目标与口径

让第三方玩家以**只读身份**进入任意房间，实时观看战斗镜像（快照 + 中文日志流 +
对局开始/结果横幅），不能行动、不算人数、不参与结算。已确认口径：

1. **席位独立**：普通成员容量不变（coop 4 / pvp 2），观战席位另设
   `NET_MAX_SPECTATORS = 2`（两种房型共用）；pvp 第三人以观战身份可入，
   普通身份仍 `pvp_room_full` 拒。
2. **只读**：观战者的一切战斗意图在房主侧显式拒（新错误码 `read_only`，
   「观战者不能行动」）；客侧观战运行时根本不产生意图上行。
3. **不算人**：观战者**不进** `guestMembers`（战斗注入、开局门禁 `length!==1`、
   逐人结算、等级带校验全部自动绕开），新增 `spectatorMembers` 独立视图。
4. **可聊天**：房间/队伍聊天对观战开放（复用现有通道，零协议改动）。
5. **视角中立**：观战镜像不做 `projectDuelView` 翻转（没有「我方」），
   直接渲染 `self+party` 为「房主侧」、`enemies` 为「对手侧」；对局结果
   用「房主胜/客方胜/平局」中立词（复用 `NET_DUEL_END_REASONS` 同一词表）。
6. **协议保持 v2**：新增字段全部可选、新错误码对旧端只会显示未知码不会错乱；
   观战位对旧房主被忽略 → 第三人被当普通成员收编（协作房语义可接受、
   对战房旧房主仍按 `pvp_room_full` 拒），无静默危险路径。
7. **中继零改动**：`scripts/net-relay` 的 `lastAnswer` 单槽只服务自动信令的
   配对邀请；观战者明确走人工邀请码/应答码流程（UI 上「以观战身份加入」
   仅存在于人工流程），中继不扩协议。

## 二、现状锚点（已核实）

- 成员模型：`roomStore.ts` 单一 `members: NetMember[]`（L183），`NetMember`
  无角色位；`guestMembers`（L211）与 `capacity`（L205）都从这里派生——
  **观战位加在 `NetMember` 上并在两个 computed 处过滤**，其余消费方零改动。
- 握手门禁单点：`protocol.ts validateHello`（L360，pvp 满员拒入 L549-567 文案、
  `mode_mismatch`/`duplicate_peer`）；`roomStore.applyHello`（L544）拒时发
  `bye`。`NetHelloPayload`（types.ts L378）与 `NetMemberWire`（L318）是载体。
- 下行：`broadcastSnapshot`/`broadcastCombatLog`（roomStore L1023-1042）是
  全员广播，观战者在 members 里即自动收到；迟入追平 `catchUpPeer`
  （hostRuntime L404，`NET_PEER_CONNECTED` 触发）同理由自动覆盖。
  但 `sendDuelStart`（L618）/`sendDuelResult`（L913）/`sendSettlements`
  （L870）是**定向**发送，需分别裁决：开局含观战、结果含观战、结算不含。
- 上行：`guestRuntime` 全部动作走 `sendIntent`（isMyTurn 门禁）；房主侧
  `handleIntent`（协作）与 `handleDuelIntent`（对战）是唯二入口。
- 镜像：`mirrorStore`（active/snapshot/logs/view…）；`NetCombatMirrorPopup`
  的「我方区」= `isDuel ? view.myUnits : members`（L170 附近）；弹窗由
  `useGameActions` 的 `mirror.active` watch 抢占式打开（L213-220，观战延用
  同判据：看到战斗才弹，合理）。
- 运行时创建：`useGameActions.ts` L199-210（`role==='guest'` 建 guestRuntime）；
  观战需要在此分叉。
- UI：`NetRoomPopup.vue` 加入区（昵称→房型→邀请码→应答码，L46-52）；
  成员列表 L139-151；容量满提示 L176-179。

## 三、实施方案

### 阶段 1：协议与成员模型

- `types.ts`：`NetHelloPayload` 加 `spectator?: true`；`NetMemberWire` /
  `NetMember` 加 `spectator?: boolean`；常量 `NET_MAX_SPECTATORS = 2`；
  错误码加 `spectator_full`（「观战席位已满」）与 `read_only`（「观战者不能
  行动，请让位给选手」）；`NET_PVP_MAX_MEMBERS` 注释补「观战席位另计」。
- `protocol.ts validateHello`：`spectator===true` 时——跳过 mode 比对、
  按观战位占用数判 `spectator_full`、`duplicate_peer` 照常；否则现行逻辑不变。
- `roomStore.ts`：`NetMember` 透传 spectator；`guestMembers` 过滤
  `!spectator`，新增 `spectatorMembers`；`capacity` 文案位新增
  `spectatorCapacity`；广播成员表的 `room_state` 线格式带上 spectator 位。

### 阶段 2：房主侧收口

- `hostRuntime.ts`：`handleIntent` / `handleDuelIntent` 开头查
  `room.members` 中该 peer 的 spectator 位 → `sendIntentReject(peerId,
  'read_only', seq)`（单点各一处，不进引擎）。
- `sendDuelStart`：循环全体 guest（不含观战，`myUnitId` 语义不同）之外，
  对观战者**也发**一帧 `duel_start`，`myUnitId` 传空串（客侧观战运行时不
  消费它，见阶段 3）；或新增 `spectator: true` 载荷位——取后者，语义显式。
- `duel_result` 含观战：对观战者发 `spectator: true` 帧，`outcome` 按房主
  视角原值 + 双方昵称，客侧按中立词渲染（`duelOutcomeLogText` 已有视角
  中立文案可借）。`sendSettlements` 与逐人结算**不动**（天然不含观战）。
- 开局门禁（`startDuel` 的 `guestMembers.length !== 1` 等）因阶段 1 的
  过滤自动无视观战——补一条注释锚定该语义。

### 阶段 3：观战运行时与镜像

- 新文件 `net/spectatorRuntime.ts`（仿 guestRuntime 骨架，约 120 行）：
  `createNetSpectatorRuntime` / `getActiveNetSpectatorRuntime`；订阅
  `combat_snapshot` / `combat_log`（喂 `mirror.begin`（仅 `!hasContent` 时）
  → `applySnapshot` / `appendLog`）、`duel_start`（存 `duelStart` 展示横幅，
  **不** `beginDuel`、不置 isDuel、不设 myUnitId → `isMyTurn` 恒 false）、
  `duel_result`（`setDuelResult` 中立渲染）、房主断链 → 收口提示；
  `dispose()` 同套路。无回合倒计时、无任何上行。
- `mirrorStore.ts`：加 `spectator` ref（观战运行时置真，`reset` 清）。
- `useGameActions.ts`：入房完成后，`helloAck` 里本机 spectator → 建观战
  运行时而非 guest 运行时；`showNetCombat` 的 watch 判据不变（观战同判据
  自动弹出，符合「进来就看到战斗」）。
- `NetCombatMirrorPopup.vue`：`mirror.spectator` 时——分区标题改
  「房主侧 / 对手侧」、行动条与召唤入口整体不渲染（isMyTurn 已恒 false，
  标题与徽标补中立措辞即可）、结果横幅用中立词。

### 阶段 4：加入 UI

- `NetRoomPopup.vue`：加入区加「以观战身份加入」勾选（勾选后房型选择置灰、
  说明文案「观战不占战斗席位，可随时进入」）；应答码流程复用；成员列表
  观战者加「观战中」徽标；容量行展示「选手 X/N · 观战 Y/2」；房主侧邀请
  区文案不变（邀请码通用）。
- 观战者被拒（`spectator_full` 等）复用 `lastError` 展示链路。

### 阶段 5：测试与验证

- `protocol.test`：观战 hello——pvp 第三人带 spectator 放行（观战位未满）、
  不带仍 `pvp_room_full`、观战位满给 `spectator_full`、mode 不匹配不影响
  观战、`duplicate_peer` 照常。
- `roomStore.test`：`guestMembers`/`spectatorMembers` 过滤、room_state 线
  格式带 spectator 位、观战不入 `partyUnitId` 消费链。
- `hostRuntime.test`：观战 intent → `read_only`（两种房型各一）；
  duel_start/duel_result 含观战帧（spectator 载荷位）；结算定向不含观战。
- `spectatorRuntime.test`：快照/日志入镜像、不设 myUnitId（isMyTurn 恒
  假）、duel_start 不置 isDuel、断链收口、dispose 幂等。
- 回归锚：全部既有联机/战斗用例零改动通过（`guestMembers` 语义变化是唯一
  触碰点，旧房间无 spectator 位时恒等）。
- 四件套：`npx vue-tsc --noEmit -p tsconfig.json` / `npx eslint <改动文件>`
  / `npx vitest run test/modules/net` / 全量 `npx vitest run`。
- 人工联调限制声明：本地两设备场景观战需第三台设备/浏览器实例，浏览器
  自动化不做三端联调（口径写入设计稿 8.9）。
- 文档：TODO.md 联机行收敛（观战完成，N6 余项清零）；设计稿新增 8.9 节
  落地口径。

## 四、风险与对策

| 风险 | 对策 |
| --- | --- |
| `guestMembers` 过滤影响既有消费方 | 旧报文恒无 spectator 位 → 过滤恒等；全量回归兜底 |
| 观战收到 duel_start 后误入 duel 视角 | 载荷显式 `spectator: true`，观战运行时独立实现不吃 `beginDuel` |
| 旧客/旧房主混跑语义漂移 | v2 未发布，两端同版本迭代；口径写入 8.9 节 |
| 观战聊天刷屏对战双方 | v1 允许并声明；如成问题下一轮加「观战静默」规则位 |
