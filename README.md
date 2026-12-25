# 战争艺术：地下城（Art of War: Dungeons）

一款基于西方魔幻世界观的回合制地下城冒险 Web 游戏。扮演冒险者深入地下城，在回合制战斗中运用技能与策略击败敌人，探索未知区域，完成任务，收集装备，书写属于你的冒险传奇。

纯前端应用，所有游戏数据存储在浏览器 IndexedDB 中，单人模式无需任何服务器，打开即玩。v1.2.0 是**从 v1.0 起的累计发布**，在单机玩法之上提供：

- **全实时 3D 表现**：探索场景、战斗舞台与角色/宠物预览可选 3D 档（three.js + TresJS 程序化低模），2D 档永久保留为降级路径。
- **浏览器点对点联机**：基于 WebRTC DataChannel 的协作副本（2~4 人）、1v1 对战与只读观战，无游戏服务端；信令走连接码人工复制粘贴，另附一个可选的零依赖本地信令小工具 `scripts/net-relay`。
- **N13 Boss 等级缩放**：16 个散布 Boss 按出现等级档中点锚定，全域 TTK 落在 5~13 回合。
- **C3 附魔 / 分解**：铁匠铺附魔页签 + 背包分解入口，实例级装备、快照词条、5 档材料返还与旧档兼容。

> 本轮发布版本：**v1.2.0（REL-002，累计发布）**。v1.1.0 从未部署，已被 v1.2.0 覆盖，不再单独发布。dev 已就绪，main 合并与 tag 由用户执行；发布单、发布说明、检查表与回滚方案见 [`doc/release/`](doc/release/)。

---

## 功能特性

### 角色系统
- 创建角色时自由选择种族（人类、矮人、暮精灵等 20+ 种族）、职业（战士、法师、潜行者等 13 个职业）和阵营（光辉盟约、铁血盟约、中立）
- 六维基础属性：力量、敏捷、体质、智力、感知、魅力
- 等级成长系统（最高 20 级），包含经验值累积与自动升级机制
- 衍生的战斗属性：物理攻击/防御、魔法攻击/防御、暴击率、闪避率

### 回合制战斗
- 与普通怪物和 Boss 进行策略回合制对战
- 敌人 AI 决策系统：根据自身类型智能选择攻击、防御或使用技能
- 技能栏系统：固定 4 个技能槽位，可自由搭配技能组合
- Boss 多阶段战斗机制，阶段切换时改变战斗模式与技能
- 战斗日志实时展示每回合的攻防详情

### 地图与探索
- 支持地图总览与区域探索双视图切换
- 三大大陆可供探索：暮光大陆、辉石大陆、寒霜废土
- 探索区域以网格形式呈现，逐步揭示未知格子
- 每个格子可能触发战斗、发现宝箱、遭遇 NPC 或触发特殊事件

### 装备系统
- 7 个装备槽位：主手、副手、头部、胸部、手套、腿部、鞋子
- 装备品质分级：普通、优秀、稀有、史诗、传说
- 装备提供基础属性加成与战斗属性提升
- 套装系统：穿戴同套装部件达到指定件数激活额外奖励
- 职业专属装备：每个职业有专属装备套装
- 支持装备/卸下/替换操作

### 物品与背包
- 消耗品：药水、卷轴等可使用的即时道具
- 物品能力系统：统一的能力标签（attribute_potion / equipment / etc.）驱动物品行为
- 物品堆叠机制，同类物品自动合并
- 背包容量管理，支持搜索、筛选（稀有度/类型）、排序（名称/稀有度/类型）

### 天赋系统
- 三系六层网状天赋树，10 级起每级 2 点，20 级共 22 点
- 天赋效果类型：属性加成、伤害倍率、减伤、资源加成、技能强化
- 暴击率由职业主属性推导，天赋分配持久化到角色数据

### 任务系统
- NPC 发布的主线与支线任务
- 任务目标类型：击杀怪物、收集物品、探索区域
- 任务状态流转：可接取 → 进行中 → 已完成（待提交）→ 已提交
- 提交任务后可获取经验值、金币、装备奖励

### 商店交易
- 不同类型商店（武器店、防具店、杂货店等）
- 支持物品买卖，价格根据稀有度浮动
- 商店库存独立管理，支持卖出物品回购

### 冒险日志
- 完整记录冒险旅程中的关键事件
- 按类型筛选：战斗、任务、物品、升级、信息等
- 时间戳记录，支持翻阅历史日志

### 音频系统
- 基于 Tone.js 的 Web Audio 音频引擎（懒加载，首屏不加载）
- 战斗、探索、UI 交互均有对应的音效反馈
- BGM 场景交叉淡变 + SFX 力度随机抖动 + 同类型节流

### 后台管理
- 内嵌配置管理后台，支持全部 15 张配置表的可视化 CRUD
- 通用表格：分页、排序、列显隐、批量选择、行详情、行克隆
- 通用表单：8 种字段类型、5 种校验规则、键盘快捷键
- 数据导入/导出（JSON/CSV）、单表重置默认值、引用完整性检查
- 仪表盘：数据统计概览、全局备份/恢复/重置

### 3D 场景与模型（可选渲染档，v1.2.0 累计）

- 系统设置 →「画面渲染」可选 **自动 / 2D / 3D**，画质可选 **高 / 中 / 低**；设备不支持 WebGL2 时自动回退 2D，2D 是永久保留的降级档
- 两条档位共用同一套 Store 与数值结算路径，3D 只替换表现层，不改变玩法结果
- 3D 探索场景：实例化地形瓦、迷雾与右/下边界墙；八类格子道具（宝箱、陷阱、神龛、篝火、商店摊位、路牌、传送门、水晶）；11 个区域主题的光照/雾/色调；轨道相机、点击移动与移动端触控（单指旋转、双指捏合缩放与平移）
- 3D 战斗舞台：按先攻序投影站位，DOM billboard 名字/血条/主资源条与可点选热区，冲锋、受击、暴击顿帧、震屏、Boss 阶段与胜负演出；技能栏/日志等操作面板仍为 DOM
- 模型体系：three.js + TresJS 的**程序化低模**，`ModelRegistry` 单源登记（种族/职业/怪物/Boss/宠物/格子/装备槽），几何与材质按配方指纹共享并用 LRU 缓存；角色概览与宠物图鉴提供 3D 预览窗，已穿戴的武器/盾/头盔挂到角色挂点
- 加载与降级：3D 代码与 `vendor-three` 独立分包懒加载，首屏不加载 three；Draco 解码器随包本地化（不走 CDN）；加载占位、失败重试与「切回 2D」出口统一为 `Scene3DStatus`
- 性能口径：目标为集显笔记本 ≥30fps；开发机独显实测探索满图与 3 敌战斗三档均 ≥30fps，集显真机项仍待人工验收（见 [`3D_REAL_DEVICE_CHECKLIST.md`](doc/project/3D_REAL_DEVICE_CHECKLIST.md)）

### 联机：协作副本 / 对战 / 观战（可选，v1.2.0 累计）

- **协作副本**：2~4 人（房主 + 至多 3 名队友），共享探索网格与回合制战斗；房主浏览器运行现有单机引擎，队友只发送意图并接收事件流与快照
- **对战（1v1）**：固定 2 名选手，没有探索网格；胜负只记战绩，不发经验、金币与掉落；固定禁用消耗品；房主侧对客侧面板做复算校验，改面板数字会被拒
- **观战**：独立只读席位，最多 2 人，两种房型都可加入；不进战斗、不参与结算、零上行
- **拓扑与权威**：星型 WebRTC（只有房主 ↔ 队友链路，队友之间不直连），房主权威；两条 DataChannel：`ctl` 有序可靠（握手/心跳/意图/结算）、`snap` 可靠可跳序（回合快照，晚到者以最新快照追平）
- **协议**：`NET_PROTOCOL_VERSION = 2`，全部报文带版本字段；版本不一致在握手期显式拒绝并提示「双方需同版本」；心跳 2s，连续 5 拍（10s）判掉线，30s 未恢复从成员表清除
- **信令**：连接码 = `base64url(JSON(SDP + ICE + 版本 + 昵称 + 房间规则))`，默认人工复制粘贴，无服务端；默认 STUN 为 Google 公共 STUN，公网对称 NAT 可在联机面板「高级」填入自建 TURN
- **收益落本地**：联机收益由各自客户端在收到结算事件后写本地存档，写库未成功不宣称到账
- **边界**：房主关闭页面即对局中断，v1 不做房主迁移；协作定位为「信任队友角色面板」，管理后台的多人权限仍属后续项

#### 可选：net-relay 本地信令中继

`scripts/net-relay` 是一个**零依赖、不进前端构建**的 Node 小工具，只负责在同一个会议号下搬运 offer/answer 连接码，省去公网环境下来回粘贴。它不承载账号、存档或任何长期凭据，也没有内置 TLS 与鉴权。

```bash
# 任选一种启动方式（Node 20+）
pnpm net-relay
node scripts/net-relay/server.mjs --port 5360 --host 0.0.0.0 --room ABCD12
```

启动后按打印出的地址填写：本机用 `http://127.0.0.1:5360`，局域网队友用 `http://<本机IP>:5360`；双方在联机面板「自动信令」区填**相同的中继地址与会议号**即可自动握手。不启动中继时，人工复制粘贴连接码的路径完全可用。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 探活与协议标识 |
| GET | `/stream?room=<会议号>` | 打开 SSE；首帧 `relay` 带 `peer` 令牌，随后回放已发生的步骤 |
| POST | `/publish?room=<会议号>` | 投递 `{ peer, kind, forId, code, nick }`；`kind` 为 `offer` / `answer` / `relay-error` |
| GET | `/` | 纯文本状态页：在场会议号与人数 |

部署要点：

- 中继必须跑在**双方都能访问**的机器上（局域网 IP，或公网主机/反向代理）；它和静态站点彼此独立，`dist/` 不需要包含它
- **一个会议号 = 一条邀请链路（1 房主 ↔ 1 队友）**；多人请各开一个会议号，或继续使用人工邀请码
- 中继只在内存登记，**重启即失效**；会议号 30 分钟空闲回收，最多 64 个会议号，单个连接码上限 64KB，请求体上限 96KB
- 页面若跑在 HTTPS 下，HTTP 中继会被浏览器按混合内容拦截；需要把中继放到 HTTPS 反向代理之后（脚本本身不提供 TLS）
- 局域网场景不要求公网；公网跨对称 NAT 仍建议自建 TURN，而不是把中继当作数据中继（它只搬运信令）

### N13：Boss 等级缩放（v1.2.0）

- 16 个散布 Boss 的属性面板按 `baseLevel`（出现等级档中点）锚定：`k = clamp(levelScale(L) / levelScale(baseLevel), 0.5, 1.5)`，运行时遭遇等级仍是区域等级
- 幼龙 Lv1 由 22 回合降到 9 回合、Lv17 由 6 回合升到 9 回合；全域 Boss TTK 落在 **5~13 回合**
- 老存档首次启动做一次 `baseLevel` 幂等回填（`SEED_FIELD_BACKFILL_VERSION 1→2`），只补缺、不覆盖后台改值
- Boss 阶段、召唤、护盾、狂暴与奖励口径不变；手感仍需真人试玩验收

### C3：附魔 / 分解（v1.2.0）

- **附魔**：铁匠铺「附魔」页签，选装备 → 选条目 → 确认三步完成；3 档卷轴、5 条附魔条目；失败只消耗 1 份材料；已有附魔覆盖前二次确认、旧附魔不返还
- **分解**：背包装备详情新增「分解」；5 档返还比例 30/40/45/55/65%，只产出 `rarity ≤ rare` 材料；已附魔件可分解但二次确认点明附魔损失
- **实例级数据**：同模板装备各自持有 `instanceId` 与附魔快照，面板、背包展示、售价互不影响；卸下/替换/换角色/刷新不残留、不翻倍
- **版本线**：`DB_SCHEMA_VERSION 3→4`（新增 `config_enchant_definitions`、`config_deconstruct_rules`；从 v1.0 升级按 1→2→3→4 逐级）、`DATA_VERSION 1→2`、`SEED_FIELD_BACKFILL_VERSION 2→3`、备份 `backupVersion v1.6`
- **旧档兼容**：缺实例字段按「未附魔」处理，老档首启自动补种与回填；旧备份 v1.0/v1.1/v1.5 仍可导入
- **已知缺口**：批量分解 store 已实现且有单测，但**多选 UI 入口未提供**（P2 已接受，本次只能逐件分解）
- 附魔入口只在铁匠铺（`weapon_shop`），防具商行不提供附魔；分解入口在背包详情；已穿戴装备需先卸下
- 附魔件出售有 30% 成本溢价；分解收益不高于直接出售的 70%
- 本轮不做交易/邮寄、宝石镶嵌、附魔拆卸/转移、后台批量导入附魔表

---

## 技术栈

| 类别 | 技术 | 版本 |
|------|------|------|
| 前端框架 | Vue 3（Composition API + `<script setup>`） | ^3.4.0 |
| 3D 渲染 | three.js + TresJS（程序化低模，按需懒加载） | 0.187.0 / 5.12.0 |
| 联机 | 原生 WebRTC DataChannel（无新增依赖） | — |
| 构建工具 | Vite | ^6.0.0 |
| 类型系统 | TypeScript（strict 严格模式） | ^5.5.0 |
| 状态管理 | Pinia | ^2.1.7 |
| CSS 预处理 | Less（全局变量自动注入） | ^4.2.0 |
| 数据持久化 | Dexie（IndexedDB 封装） | ^4.4.2 |
| 动画 | @vueuse/motion + anime.js | ^3.0.3 / ^4.4.1 |
| 音频 | Tone.js（Web Audio 框架） | ^15.1.22 |
| 图标 | @iconify/vue | ^5.0.1 |
| 列表渲染 | vue-virtual-scroller（虚拟滚动） | ^2.0.0-beta.8 |
| 单元测试 | Vitest + @vue/test-utils + fake-indexeddb | ^4.1.10 |
| E2E 测试 | Playwright | ^1.61.1 |
| 包管理器 | pnpm | 11.x |
| 模块系统 | ES Module（`"type": "module"`） | — |
| 路径别名 | `@/` → `src/` | — |

---

## 运行、构建与测试

**环境**：Node.js 20+（本轮验证使用 22.23.4）、pnpm 11（`packageManager` 锁定 `pnpm@11.17.0`）。首次使用建议先 `corepack enable`。

```bash
# 安装依赖（严格按锁文件）
pnpm install --frozen-lockfile

# 开发服务器（默认 http://localhost:5173）
pnpm dev

# 类型检查（vue-tsc）+ 生产构建，产物在 dist/
pnpm build

# 本地预览 dist
pnpm preview

# 单元测试（Vitest + jsdom + fake-indexeddb）
pnpm test                 # 单次全量
pnpm test:watch           # 监听模式
pnpm test:coverage        # 覆盖率（v8）
pnpm test:ui              # 可视化面板
pnpm test -- test/modules/net   # 只跑某个目录/文件

# 性能基准（独立配置）
pnpm bench

# 代码检查
pnpm lint
pnpm lint:fix
```

### 脚本清单

| 脚本 | 作用 | 备注 |
| --- | --- | --- |
| `pnpm dev` | 启动 Vite 开发服务器 | 3D 改动必须用真实浏览器看，`dist/` 看不到未重新构建的改动 |
| `pnpm build` | `vue-tsc` 类型检查 + `vite build` | 产物 `dist/`；Draco 解码器会随包写入 `dist/assets/draco/` |
| `pnpm preview` | 预览生产构建 | 可用于局域网静态站点验证 |
| `pnpm test` | 全量单元测试 | 326 个测试文件，耗时见下方说明 |
| `pnpm test:watch` | 监听模式 | 开发时使用 |
| `pnpm test:coverage` | 覆盖率报告 | 全局阈值 statements/lines/functions 90%、branches 85% |
| `pnpm test:ui` | Vitest UI | 需要浏览器面板 |
| `pnpm bench` | 性能基准 | 独立 `vitest.bench.config.ts` |
| `pnpm net-relay` | 启动本地信令中继 | 零依赖 Node 脚本，见上节 |
| `pnpm lint` / `pnpm lint:fix` | ESLint 检查/修复 | 当前 0 error、131 warning |

### 测试与 CI

- 全量单测 **326 个文件、8929 个用例**，在本机（Node 22 / 无 GPU 的 jsdom 环境）**单次约 23 分钟量级**；耗时主要来自 `test/components/` 与 `test/modules/` 的大量环境初始化。
- 因此仓库提供 **最小 CI**：[`scripts/ci.sh`](scripts/ci.sh) 串行执行 `install → build → lint → 测试子集`，测试子集优先覆盖纯逻辑与发布关键面（`test/modules/net`、`test/scripts`、`test/utils`、`test/config`、`test/data`），实测 81 个文件 / 1723 个用例、整条流水线约 18 分钟（Vitest 子集 980.75s）。全量测试仍应在发布前本地或夜间流水线执行，不能用工位子集替代放行结论。
- Gitee Go 流水线配置见 [`.workflow/ci.yml`](.workflow/ci.yml)；若仓库未启用 Gitee Go，可直接在任意 CI 中执行 `bash scripts/ci.sh`（需自行安装 Node 20+ 与 pnpm）。
- Playwright 配置与 `test/e2e/` 用例仍在仓库中，但**当前 e2e 辅助函数与现界面入口脱节**（`.add-character` → `.menu-btn-start`），且没有 npm 脚本；本轮不把 e2e 作为发布门禁，详见「已知限制」。

---

## 项目结构

```
wow_dnd/
├── index.html                    # HTML 入口，定义全局样式与字体
├── package.json                  # 项目依赖与脚本
├── pnpm-lock.yaml                # pnpm 依赖锁定文件
├── tsconfig.json                 # TypeScript 编译配置（ES2020 / strict）
├── tsconfig.node.json            # Node 端 TypeScript 配置
├── vite.config.ts                # Vite 构建配置（Vue 插件 + Less 变量注入 + 路径别名）
├── vitest.config.ts              # Vitest 单元测试配置
├── vitest.bench.config.ts        # 性能基准测试配置
├── playwright.config.ts          # Playwright E2E 测试配置
├── eslint.config.js              # ESLint 扁平化配置
├── scripts/
│   ├── ci.sh                     # 最小 CI：install → build → lint → 测试子集
│   └── net-relay/                # 可选零依赖信令中继（Node 原生，不进前端构建）
├── .workflow/ci.yml              # Gitee Go 流水线（调用 scripts/ci.sh）
├── doc/                          # 设计、验收与发布文档
│   ├── module/                   # 模块设计文档（13 个）
│   ├── UI/                       # UI 设计规格（3 个）
│   ├── project/                  # 项目信息 / 3D 人工验收 / 基准图
│   ├── plans/                    # 3D 化与联机实现方案
│   ├── release/                  # REL-001 发布单、发布说明、检查表、回滚方案
│   └── fixed/                    # 修复记录
├── test/                         # 测试代码（单元测试 + e2e，按模块镜像 src 结构）
└── src/
    ├── main.ts                   # 应用入口：初始化 DB → 导入数据 → 创建 Vue 应用 → 挂载控制台命令
    ├── App.vue                   # 根组件：管理三大视图切换（角色选择 / 游戏 / 管理后台）
    ├── env.d.ts                  # Vite 环境类型声明（含 Window.__gameState 扩展）
    ├── composables/              # Vue 组合式函数（13 个）
    │   ├── useToast.ts           # Toast 提示
    │   ├── useSkillDisplay.ts    # 技能展示
    │   ├── useResponsiveGrid.ts  # 响应式网格（虚拟滚动列数计算）
    │   ├── useGameActions.ts     # 游戏动作调度（弹窗打开/关闭、跨弹窗跳转）
    │   ├── useCharacterCreation.ts # 角色创建流程
    │   ├── useCharacterMounts.ts  # 角色坐骑管理
    │   ├── useCombatUiHelpers.ts  # 战斗 UI 辅助
    │   ├── useExplorationMove.ts / useExplorationSession.ts # 探索移动意图与进入区域
    │   ├── useModelPreview.ts     # 3D 预览窗挂载控制
    │   ├── useNetDuel.ts / useNetTurnConfig.ts # 对战运行时与回合规则
    │   └── useNetRelaySignaling.ts # 联机面板「自动信令」编排
    ├── config/                   # 全局配置常量（14 个文件）
    │   ├── character.ts          # 角色等级/属性/经验值配置
    │   ├── combat.ts             # 战斗配置
    │   ├── combat-colors.ts      # 战斗颜色配置
    │   ├── console-style.ts      # 控制台样式配置
    │   ├── database.ts           # 数据库配置
    │   ├── exploration.ts        # 探索配置（含等距渲染参数）
    │   ├── inventory.ts          # 背包配置
    │   ├── log.ts                # 日志配置
    │   ├── audio.ts              # 音频配置（抖动/节流/交叉淡变）
    │   ├── icons.ts              # 系统级公共图标常量
    │   ├── map.ts                # 地图配置
    │   ├── talentLayout.ts       # 天赋树网状布局配置
    │   ├── version.ts            # 游戏版本号
    │   └── credits.ts            # 制作人员名单
    ├── data/                     # 游戏静态数据（18 个 config_* + index.ts + validate.ts）
    │   ├── config_classes.ts     # 职业数据
    │   ├── config_races.ts       # 种族数据
    │   ├── config_factions.ts    # 阵营数据
    │   ├── config_skills.ts      # 技能模板数据
    │   ├── config_items.ts       # 物品模板数据
    │   ├── config_equipment_items.ts # 装备模板数据
    │   ├── config_set_definitions.ts # 套装规则数据
    │   ├── config_set_parts.ts   # 套装部件数据
    │   ├── config_mobs.ts        # 怪物模板数据
    │   ├── config_bosses.ts      # Boss 模板数据
    │   ├── config_locations.ts   # 区域/地点数据
    │   ├── config_quests.ts      # 任务定义数据
    │   ├── config_shops.ts       # 商店数据
    │   ├── config_class_equipment.ts # 职业专属装备数据
    │   ├── config_class_passives.ts  # 职业被动数据
    │   ├── config_class_talents.ts   # 职业天赋树数据
    │   ├── config_mounts.ts      # 坐骑配置数据（程序化生成，不入 DB）
    │   ├── config_area_events.ts # 区域事件模板（含函数，不入 DB）
    │   ├── index.ts              # 静态数据统一导出
    │   └── validate.ts           # 静态数据校验
    ├── images/                   # 静态图片资源
    ├── styles/                   # 全局样式
    │   ├── variables.less        # Less 全局变量（颜色/字体/间距）
    │   ├── animations.less       # 全局动画定义
    │   ├── mixins.less           # 全局混合宏
    │   ├── popup.less            # 弹窗通用样式
    │   └── icon-gradients.less   # 图标渐变样式
    ├── utils/                    # 工具函数
    │   ├── calculations.ts       # 数值计算（经验曲线、伤害公式、属性推导等）
    │   ├── db-helpers.ts         # IndexedDB 操作辅助函数
    │   ├── errorReport.ts        # 全局错误上报（errorReporter）
    │   ├── fileDownload.ts       # 文件下载辅助
    │   ├── exportData.ts         # 数据导出（JSON/CSV，供 admin 模块使用）
    │   ├── importData.ts         # 数据导入（JSON/CSV 解析，供 admin 模块使用）
    │   ├── rng.ts                # 随机数工具
    │   └── index.ts              # 工具函数统一导出
    ├── services/                 # 跨模块服务层（4 个服务）
    │   ├── GameBootstrap.ts      # 游戏初始化编排（按依赖分层初始化各模块 Store）
    │   ├── CharacterLifecycleService.ts # 角色生命周期服务（创建/选择/登出）
    │   ├── CrossModuleQuery.ts   # 跨模块查询服务
    │   └── ErrorHandler.ts       # 统一错误处理服务
    ├── components/               # Vue 组件
    │   ├── GameMain.vue          # 游戏主界面（顶栏状态 + 地图/探索 + 底栏功能菜单）
    │   ├── CharacterSelect.vue   # 角色选择界面（已有角色列表）
    │   ├── CharacterCreate.vue   # 角色创建弹窗（种族/职业/阵营选择）
    │   ├── MapView.vue           # 地图视图组件
    │   ├── ExplorationView.vue   # 探索视图组件（网格探索）
    │   ├── common/               # 通用组件（15 个）
    │   │   ├── BasePopup.vue       # 通用弹窗基座
    │   │   ├── ConfirmPopup.vue    # 确认弹窗
    │   │   ├── AlertPopup.vue      # 提示弹窗
    │   │   ├── Toast.vue           # Toast 提示组件
    │   │   ├── ResourceBar.vue     # 资源条展示（HP/MP/EXP）
    │   │   ├── ClassResourceBar.vue # 职业专属资源条
    │   │   ├── ItemIcon.vue        # 物品图标组件
    │   │   ├── BaseIcon.vue        # 基础图标组件（iconify + 回退）
    │   │   ├── Tag.vue / SkillTags.vue / EffectTag.vue # 标签类组件
    │   │   ├── EmptyState.vue      # 空状态占位
    │   │   ├── RiskIndicator.vue   # 风险指示器
    │   │   ├── MenuBadge.vue       # 菜单角标组件
    │   │   └── PetHpBar.vue        # 宠物血条组件
    │   ├── popup/                # 弹窗组件（20 个 + panels/ 8 个面板子组件）
    │   │   ├── CharacterInfoPopup.vue # 角色详情弹窗（分段：概览/属性/装备/坐骑）
    │   │   ├── InventoryPopup.vue     # 背包弹窗（搜索/筛选/排序）
    │   │   ├── CombatPopup.vue        # 战斗界面弹窗
    │   │   ├── BuildPopup.vue        # 构筑弹窗（技能 + 天赋分段标签）
    │   │   ├── ProgressPopup.vue     # 进度弹窗（任务 + 日志分段标签）
    │   │   ├── ShopPopup.vue          # 商店交易弹窗
    │   │   ├── QuestBoardPopup.vue    # 任务板弹窗
    │   │   ├── AdventureLogPopup.vue  # 冒险日志弹窗
    │   │   ├── PetSummonPopup.vue     # 宠物召唤弹窗
    │   │   ├── PetCodexPopup.vue      # 宠物图鉴（含 3D 预览）
    │   │   ├── NetRoomPopup.vue       # 联机房间面板（建房/加房/观战/自动信令）
    │   │   ├── NetCombatMirrorPopup.vue # 队友/对手/观战的战斗镜像
    │   │   ├── NetGridMirrorPopup.vue # 协作副本的共享网格镜像
    │   │   ├── ArchiveManagerPopup.vue # 存档管理弹窗（备份/导入）
    │   │   ├── MultiOptionEventPopup.vue # 多选项事件弹窗
    │   │   ├── CharacterSelectPopup.vue # 角色选择确认弹窗
    │   │   ├── AboutPopup.vue        # 关于弹窗
    │   │   ├── SystemPopup.vue        # 系统设置弹窗
    │   │   ├── AudioSettingsPopup.vue # 音频设置弹窗
    │   │   ├── SkillsPopup.vue        # 技能管理弹窗
    │   │   ├── QuestPopup.vue         # 任务弹窗
    │   │   └── panels/              # 面板子组件（分段标签内容，无 BasePopup 外壳）
    │   │       ├── CharacterOverview / CharacterAttributes / CharacterEquipment / CharacterMounts
    │   │       ├── SkillsPanel / TalentsPanel / QuestPanel / LogPanel
    │   ├── three/                # 3D 渲染层（只读 Store 投影，不写业务状态）
    │   │   ├── ExplorationScene3D.vue / CombatStage3D.vue / ModelViewer.vue
    │   │   ├── ProceduralModel.vue  # 程序化低模装配与挂点
    │   │   ├── registry/           # ModelRegistry（单源登记）/ parts（配方）/ stylePresets（主题）
    │   │   ├── primitives/         # 场景几何、墙体、战斗特效
    │   │   └── composables/        # 场景/相机/模型加载/事件动画/镜像快照投影
    │   └── admin/                # 后台管理组件
    │       ├── AdminLayout.vue     # 管理后台布局（一级/二级菜单）
    │       ├── DashboardPanel.vue  # 仪表盘（统计/概览/快捷操作）
    │       ├── ConfigManager.vue   # 配置表管理（CRUD/导入/导出/重置/批量删除）
    │       ├── AdminTable.vue      # 通用表格（分页/排序/列显隐/批量选择/行详情/行克隆）
    │       ├── AdminForm.vue       # 通用表单（8 种字段类型 + 校验 + 键盘快捷键）
    │       ├── ImportDialog.vue    # 导入预览弹窗（JSON/CSV）
    │       ├── fields/             # 字段子组件（7 个：Text/Textarea/Select/Multiselect/Switch/Color/Json）
    │       ├── composables/        # 后台管理组合式函数（useConfigTableMeta / useConfigCrud / useFormValidation）
    │       └── config-meta/        # 配置元信息（columns / formFields / dictionaries）
    └── modules/                  # 核心业务模块（24 个模块，每个模块独立封装）
        ├── index.ts              # 模块统一导出（显式命名导出）
        ├── admin/                # 后台管理模块（配置表 CRUD + AdminQueryService + referenceGraph + defaultData）
        ├── animation/            # 动画特效模块
        ├── audio/                # 音频模块（Tone.js 封装，service 懒加载，无独立 db）
        ├── base/                 # 基础数据模块（阵营、种族、职业定义）
        ├── boss/                 # Boss 模块（多阶段 Boss 战）
        ├── bus/                  # 事件总线模块（发布/订阅模式，46 个游戏事件）
        ├── character/            # 角色模块（创建/选择/属性/等级成长）
        ├── combat/               # 战斗模块（回合制 + AI 策略 + 效果系统）
        ├── config/               # 配置缓存模块（ConfigCache 懒加载 + Promise 去重）
        ├── console/              # 开发控制台模块（framework + commands/ 命令子模块）
        ├── data/                 # 数据核心模块（DB 初始化、数据导入/导出、全局状态）
        ├── enemy/                # 敌人模块（普通怪物管理）
        ├── equipment/            # 装备模块
        ├── exploration/          # 探索模块（网格探索/事件触发/等距 2.5D 渲染）
        ├── game/                 # 全局游戏状态模块（GameStore，无 db/service）
        ├── inventory/            # 背包/物品模块
        ├── item/                 # 物品能力系统（capability/descriptor/type 注册表）
        ├── item-template/        # 物品模板模块（模板缓存与查询）
        ├── log/                  # 冒险日志模块
        ├── map/                  # 地图/区域模块
        ├── net/                  # 联机模块（协议 v2 / 房间状态机 / WebRTC / 房主与客侧运行时 / 中继客户端）
        ├── quest/                # 任务模块
        ├── shop/                 # 商店模块
        └── skill/                # 技能模块（技能解锁/装备/使用）
```

---

## 架构设计

### 数据持久化

采用 **Pinia（内存状态）+ IndexedDB（持久化）** 双存储方式。各模块 Store 在状态变更时通过自身 `db.ts` 的 Dexie 表操作显式持久化到对应数据表；全局游戏状态（当前角色 ID、当前商店 ID、游戏设置等）由 `useGameStore` 统一收敛，经 `data` 模块的 `gameStateHelper`（`getGameState` / `saveGameState`，事务性读改写保证原子性）持久化到 `runtime_gameState` 表（`id='gameState'`）。页面刷新或重新打开后，游戏进度不丢失。

数据库表按三类组织：

| 分类 | 表 | 说明 |
|------|----|------|
| 配置表（config_*） | config_factions / config_races / config_classes / config_items / config_equipment_items / config_mobs / config_bosses / config_quests / config_skills / config_locations / config_shops / config_class_equipment / config_class_passives / config_class_talents / config_set_definitions | 游戏定义数据，所有角色共享 |
| 角色表（char_*） | char_data / char_inventory / char_equipment / char_skills / char_quests / char_exploration | 绑定角色 ID，每个角色独立 |
| 运行时表（runtime_*） | runtime_gameState / runtime_combatLogs / runtime_adventureLogs / runtime_mapState / runtime_shopItems / runtime_shopSoldItems | 日志与全局状态 |

### 模块间通信

模块间交互主要通过以下三种机制，按使用频率从高到低排列：

**1. 直接 Store Action 调用（主要方式）**

绝大多数模块间交互通过直接调用目标模块的 Store Action 完成。例如：
- 探索模块 → 角色模块：`characterStore.spendGold()` / `gainExp()`
- 探索模块 → 背包模块：`inventoryStore.addItem()` / `removeItem()`
- 商店模块 → 角色模块：`characterStore.spendGold()` / `gainGold()`
- 商店模块 → 背包模块：`inventoryStore.addItem()` / `removeItem()`
- 战斗模块 → 角色模块：`characterStore.takeDamage()` / `receiveHeal()`
- 战斗模块 → 任务模块：`questStore.onEnemyKilled()`

**2. 接口注入（解耦循环依赖）**

部分模块间存在循环依赖风险，通过接口注入切断：
- **combat 模块**：通过 `createCombatContext()` 聚合 6 个外部 Store（character / skill / talent / enemy / quest / log / inventory / forms）为 `ICombatContext`（读写分离的 `ICombatQuery` + `ICombatCommand`），combat 内部所有 composable 通过此上下文访问外部数据，不直接 import Store（S2 修复）
- **equipment ↔ inventory**：通过 `setInventoryCallbacks` / `setInventoryExternalCallbacks` 回调注入，消除双向静态依赖（A1/G1 修复）
- **quest ↔ inventory**：通过 `setQuestExternalCallbacks` 回调注入（ARCH-2 修复）

**3. 服务层收口（跨模块查询）**

部分跨模块查询通过 `src/services/` 聚合层收口，避免直接 import 其他模块的 DbService：
- `CrossModuleQuery`：收口探索模块对 map/inventory/quest/shop 的跨模块查询
- `CharacterLifecycleService`：收口角色创建（`initializeCharacterSkills`）与删除（`cascadeDeleteCharacter`）流程中对 6 个模块 DbService 的级联操作（CHR-4）
- `AdminQueryService`（位于 `modules/admin/queryService.ts`）：收口控制台命令对 enemy/boss/inventory/equipment 模板的查询（CHR-5）

### 事件总线

基于发布/订阅模式，定义了 46 个游戏事件枚举（`GameEvents`），涵盖角色、战斗、探索、商店、任务、技能、UI、物品、Boss、存档等各模块的交互事件，支持类型安全的 payload 传递。各业务模块在状态变更时 emit 事件，由音频服务（`audioService` 监听战斗/探索/商店等事件触发音效与 BGM 切换）、UI 层（`useGameActions` 监听升级事件触发弹窗）等消费方订阅。

### 模块化架构

每个业务模块遵循统一的分层结构：

```
modules/<模块名>/
├── index.ts    # 统一导出（聚合 Store、Service、DB 的公开 API）
├── types.ts    # 类型定义（接口、枚举、类型别名）
├── db.ts       # IndexedDB 操作封装（Dexie 表操作）
├── store.ts    # Pinia Store（响应式状态管理 + 显式持久化）
└── service.ts  # 业务逻辑服务层（纯函数/类，不依赖 UI）
```

个别模块依据职责裁剪该分层：

- `game` 模块：无 db.ts/service.ts，全局状态经 `data` 模块的 `gameStateHelper` 持久化
- `audio` 模块：音频设置收敛至 GameStore 的 gameSettings（原 audio_settings 键迁移合并），无独立 db.ts；`audioService` 采用懒加载，首次用户交互时才动态 import Tone.js
- `console` 模块：由 `framework.ts`（命令框架）+ `commands/`（命令子模块）构成
- `config` 模块：ConfigCache 懒加载 + Promise 去重，统一从 DB 读取天赋树/被动/套装定义
- `item` 模块：物品能力系统（capability/descriptor/type 注册表），无 db/store
- `admin` 模块：含 queryService（收口控制台跨模块查询）/ referenceGraph（引用完整性检查）/ defaultData（源码默认值映射），AdminQueryService 原位于 src/services/ 已迁入

### 视图切换

不使用 Vue Router 路由库。通过 `gameState` 响应式变量在三个顶层视图间切换，配合 Vue `<Transition>`（`view-forward` / `view-back` 方向）实现进出场动画：

| gameState 值 | 对应视图 | 渲染组件 |
|-------------|---------|---------|
| `character-select` | 主菜单（角色选择 / 创建） | `CharacterSelect` + `CharacterCreate` 弹窗 |
| `game` | 游戏主界面 | `GameMain`（地图 + 探索 + 战斗等） |
| `admin` | 后台管理系统 | `AdminLayout` |

上述四个视图组件（`CharacterSelect` / `CharacterCreate` / `GameMain` / `AdminLayout`）均通过 `defineAsyncComponent` 懒加载（delay=200ms，timeout=10s），首屏仅加载主菜单所需代码。

**视图切换流程**：

| 触发条件 | 方向 | 说明 |
|----------|------|------|
| 应用启动时存在 `currentCharacterId` 且无版本不匹配 | → `game` | App.vue onMounted 自动进入 |
| 应用启动时版本不匹配（`gameStore.versionMismatch`） | 停留 `character-select` | 需用户手动数据迁移后才可选角色 |
| 用户在角色选择界面选择角色 | → `game` | `handleCharacterSelect` → `characterStore.selectCharacter` 成功后切换 |
| 用户点击退出按钮并确认 | → `character-select` | `confirmExit` → `characterStore.logout` 后切换 |
| 开发者控制台 `cmd.admin()` | → `admin` | 通过 `window.__gameState` 修改 |
| 后台管理界面点击"返回游戏" | → `character-select` | `handleAdminExit` 直接切换 |

开发环境下 `gameState` 暴露到 `window.__gameState`，供控制台命令切换视图。应用初始化期间显示 loading 屏幕遮罩，Store 初始化完成后解除。

### 启动流程

```
应用启动（main.ts initApp）
  ├── db.open() 打开 IndexedDB 数据库（失败则阻止挂载）
  ├── dataInitializer.initializeData() 初始化游戏数据（mount 前完成，P3-127）
  │    └── 若 DB 为空：从 config_*.ts 静态常量 bulkPut 到 15 张配置表
  ├── 创建 Vue 应用实例
  │    ├── 注册 Pinia（状态管理）
  │    ├── 注册 MotionPlugin（动画）
  │    ├── 注册 VueVirtualScroller（虚拟滚动）
  │    └── 注册全局错误捕获（setupGlobalErrorHandlers 三层兜底：Vue 错误 / unhandledrejection / window.onerror）
  ├── app.mount('#app') 挂载应用
  ├── initConsole() 挂载开发控制台命令到 window.cmd
  ├── setupLazyAudioInit() 音频懒加载初始化
  │    └── 监听首次 pointerdown/keydown → 动态 import audioService → init()
  │       （P3-141：Tone.js gzip 后约 50KB+，首屏不加载；P9-094：失败重试最多 3 次）
  │
  └── App.vue onMounted 按序初始化全局 Store（串行，有依赖关系）
       ├── gameStore.initialize()（恢复全局状态，迁移旧 audio_settings 键 → gameSettings）
       ├── baseStore.initialize()（阵营/种族/职业基础数据）
       ├── characterStore.initialize()（从 DB 加载角色列表）
       └── 若存在 currentCharacterId 且无版本不匹配 → gameState = 'game'（自动进入游戏）
          否则停留在 'character-select'

选中角色进入游戏时
  └── GameBootstrap.initialize(characterId) 按依赖分层并行初始化各模块 Store
       │
       ├── Layer 0: 预加载配置缓存
       │    └── Promise.all([configCache.loadAll(), initEnemyNameMap()])
       │         （天赋树/被动/套装定义/敌人名称从 DB 加载到内存缓存）
       │
       ├── Layer 1: log + inventory 并行（互不依赖）
       │
       ├── Layer 1.5: 注入所有回调（同步，在 inventory 完成后、Layer 2 前）
       │    ├── setInventoryCallbacks（装备→背包，A1/G1 + DB-1/DB-2）
       │    ├── setInventoryExternalCallbacks / setQuestExternalCallbacks（inventory↔quest，ARCH-2）
       │    ├── setFormContext（形态系统→character/log，P9-077）
       │    └── setBossCreateFn（enemy→boss 创建回调，TS-2）
       │
       ├── Layer 2: equipment + skill + map 并行（互不依赖）
       │
       ├── Layer 3: exploration（依赖 log + map）
       │
       ├── Layer 3.5: talent 初始化（依赖 character store 已加载）
       │    └── talentStore.initialize + setPetCallbacks（宠物解锁/锁定回调）
       │
       └── Layer 4: quest（依赖 inventory 回调 + exploration）
```

---

## 开发控制台

在浏览器 DevTools 中可直接调用 `window.cmd` 对象下的调试命令（共 29 个），辅助开发与测试：

| 命令 | 类别 | 用途 |
|------|------|------|
| `cmd.help()` | 系统 | 显示所有可用命令（可按类别或命令名筛选） |
| `cmd.admin()` | 系统 | 进入游戏后台管理系统 |
| `cmd.game()` | 系统 | 从后台返回游戏界面 |
| `cmd.shops()` | 系统 | 查看可用商店列表 |
| `cmd.log(数量, 类型)` | 系统 | 查看最近冒险日志 |
| `cmd.stats()` | 角色 | 显示当前角色完整属性 |
| `cmd.gold(数量)` | 角色 | 添加金币 |
| `cmd.exp(数量)` | 角色 | 添加经验值（自动处理升级） |
| `cmd.hp(数值)` | 角色 | 设置当前生命值 |
| `cmd.mp(数值)` | 角色 | 设置当前法力值 |
| `cmd.heal()` | 角色 | 恢复满生命值和法力值 |
| `cmd.level(等级)` | 角色 | 设置角色等级（1-20） |
| `cmd.resurrect()` | 角色 | 复活当前角色（恢复 50% 生命法力） |
| `cmd.buff(属性, 数值)` | 角色 | 应用临时属性加成（str/dex/con/int/wis/cha） |
| `cmd.resetChar()` | 角色 | 重置角色到初始状态（危险操作） |
| `cmd.spawn(敌人ID)` | 战斗 | 生成敌人并进入战斗 |
| `cmd.win()` | 战斗 | 强制结束当前战斗（胜利） |
| `cmd.flee()` | 战斗 | 强制结束当前战斗（逃跑） |
| `cmd.kill()` | 战斗 | 使当前敌人立即死亡 |
| `cmd.item(物品ID, 数量)` | 物品 | 添加物品到背包 |
| `cmd.bag()` | 物品 | 显示背包物品 |
| `cmd.clearBag()` | 物品 | 清空背包 |
| `cmd.equips()` | 物品 | 查看当前装备状态 |
| `cmd.skills(技能ID, 槽位)` | 技能 | 查看技能列表或装备技能 |
| `cmd.mount <子命令>` | 坐骑 | 坐骑配置管理（query 查询 / list 列出 / set 设置 / reset 重置，5 档选择） |
| `cmd.quests()` | 任务 | 查看任务状态或操作任务 |
| `cmd.goto(地点ID)` | 探索 | 传送到指定地点 |
| `cmd.revealAll()` | 探索 | 揭示当前探索区域的所有格子 |
| `cmd.resetExplore()` | 探索 | 重置当前区域的探索状态 |

---

## 已知限制

以下条目均为**本轮明确保留**的现状，不是遗漏；发布单 REL-001 与验收文档里有对应登记。

### 数据与部署

- **纯前端、本地存档**：无账号、无云同步。数据在浏览器 IndexedDB（库名 `wow_dnd_game_v1`），清理站点数据/换浏览器/换设备都不会自动带走；请用「存档管理」手动导出备份。
- **静态部署**：`pnpm build` 的 `dist/` 可放到任意静态服务器；没有后端进程、没有服务端监控与告警。上线后的可用性依赖托管平台的静态文件服务与访问日志。
- **回滚有数据代际约束**：v1.2.0 的 `DB_SCHEMA_VERSION = 4`、备份 `backupVersion v1.6`，上一版 1.0.0 为 schema `1`。Dexie 不支持版本降级，直接把静态站点回滚到 1.0.0 后，浏览器里已有的 schema 4 库会打不开；回滚前必须导出存档，回滚时清理站点数据或导入升级前备份。详见 [REL-002 回滚方案](doc/release/REL-002_ROLLBACK.md)。
- **C3 批量分解 UI 未提供**：`batchDeconstruct` 已实现并有单测，但背包多选入口按 P2 延后；铁匠铺三项交互（入口 / 三步附魔 / 480px 取消回退）仍需手工验收。

### 3D 表现

- **需要 WebGL2**：不支持 WebGL2 的设备自动回退 2D；软件渲染（如 SwiftShader）只能用于构图/明暗比对，不代表真机色彩与帧率。
- **程序化低模，无外部 glb**：本轮不引入外部 glb 资产，模型由 `parts.ts` 配方程序化装配；加载器保留了 glb 路径与 Draco 解码，但发布资产不使用。
- **画面接受现状**：墙面偏平/偏冷、墙根 AO 段间层次弱、远景墙面细节少，是程序化低模 + 无 IBL 的既定上限，按 [3D 验收清单 §8](doc/project/3D_MANUAL_ACCEPTANCE.md) 接受，不再作为缺陷。
- **亮度余量变薄**：全画幅过曝约 0.215%~0.273%（预算 0.5%）、中心窗最高 110.8；任何再加光/提曝光的改动必须先复核这两个数。
- **真机六项未执行**：触控手感、已穿戴挂件观感、弱网加载占位、首帧闪黑、集显帧率、低画质观感需要真实设备人工验收，沙箱无法替代。步骤与判定见 [3D 真机手测清单](doc/project/3D_REAL_DEVICE_CHECKLIST.md)。
- **调试命令已知报错**：`cmd.revealAll()` 之后地图落库会出现 `DataCloneError`（`[map] 保存地图状态失败`）；**仅该调试命令可触发**，正常点击探索不复现，本轮不修。
- **构建体积**：构建会提示存在 >500KB 的 chunk（`vendor-three` 约 806KB、入口约 919KB，均为未压缩）；three 已独立分包并在 3D 档按需加载，首屏不加载 three，但首屏基础体积仍然偏大。

### 联机

- **房主权威且无迁移**：房主关闭页面即对局中断，v1 不做房主迁移、不做断线重连后的局面恢复（迟入者以最新快照追平）。
- **NAT 与信令**：公网对称 NAT 可能打洞失败，需要玩家自建 TURN；`net-relay` 只是可选信令搬运工具，不提供 TLS/鉴权、不做数据中继、重启即失效。
- **协议不跨版本兼容**：当前 `NET_PROTOCOL_VERSION = 2`，版本不一致会在握手期被拒绝；本轮不做协议 v3。
- **PvP 规则**：固定 2 人、无探索网格、无经验/金币/掉落、禁用消耗品；胜负只记战绩。观战最多 2 人且只读。
- **协作信任模型**：协作侧接受「信任队友角色面板」，房主侧做区间校验；管理后台的多人权限中间件仍属后续项。

### 工程与测试

- **全量测试耗时**：326 个测试文件、8929 个用例，单次全量在无 GPU 的 jsdom 环境约 23 分钟量级；CI 只跑关键子集，全量需在发布前另行执行。
- **E2E 与现界面脱节**：`test/e2e/helpers.ts` 仍按旧入口 `.add-character` 编写，当前入口是 `.menu-btn-start` → `CharacterSelectPopup`；5 条 e2e 用例会在第一步卡住，且没有 npm 脚本，本轮不作为发布门禁。
- **Boss 难度手感待真人验收**：N13 后全域 Boss TTK 落在 5~13 回合；幼龙 Lv1 由 22 降到 9 回合，幅度较大，需试玩确认是否偏轻松。
- **本轮范围外**：交易/邮寄、宝石镶嵌、附魔拆卸/转移、Boss 单档多面板方案、联机协议 v3、外部 glb 资产均不在 v1.2.0 范围内。

---

## 设计文档

项目的模块设计、UI 规格和项目信息文档位于 `doc/` 目录：

### 模块设计文档（doc/module/，13 个）
- [数据架构总览](doc/module/DATA_ARCHITECTURE_OVERVIEW.md)
- [后台管理模块设计](doc/module/ADMIN_MODULE_DESIGN.md)
- [角色模块设计](doc/module/CHARACTER_MODULE_DESIGN.md)
- [战斗模块设计](doc/module/COMBAT_MODULE_DESIGN.md)
- [背包模块设计](doc/module/INVENTORY_MODULE_DESIGN.md)
- [装备模块设计](doc/module/EQUIPMENT_MODULE_DESIGN.md)
- [技能模块设计](doc/module/SKILLS_MODULE_DESIGN.md)
- [任务模块设计](doc/module/QUEST_MODULE_DESIGN.md)
- [地图模块设计](doc/module/MAP_MODULE_DESIGN.md)
- [探索模块设计](doc/module/EXPLORATION_MODULE_DESIGN.md)
- [商店模块设计](doc/module/SHOP_MODULE_DESIGN.md)
- [事件总线设计](doc/module/EVENT_BUS_DESIGN.md)
- [冒险日志模块设计](doc/module/ADVENTURE_LOG_MODULE_DESIGN.md)

### UI 设计规格（doc/UI/）
- [通用组件 UI 规格](doc/UI/UI_DESIGN_SPEC_COMMON.md)
- [主界面 UI 规格](doc/UI/UI_DESIGN_SPEC_MAIN.md)
- [弹窗 UI 规格](doc/UI/UI_DESIGN_SPEC_POPUPS.md)

### 项目信息文档（doc/project/）
- [各模块功能整理](doc/project/MODULE_FUNCTIONS.md)
- [架构图](doc/project/ARCHITECTURE_DIAGRAMS.md)
- [业务流程](doc/project/BUSINESS_PROCESSES.md)
- [数据流](doc/project/DATA_FLOW.md)
- [依赖关系图](doc/project/DEPENDENCY_GRAPH.md)
- [3D 真机验收清单（六项）](doc/project/3D_REAL_DEVICE_CHECKLIST.md)
- [3D 人工验收判据与执行记录](doc/project/3D_MANUAL_ACCEPTANCE.md)

### 实现方案（doc/plans/）
- [3D 化实现方案](doc/plans/2026-11-25-3d-conversion-design.md)
- [IP 联机实现方案](doc/plans/2026-11-25-ip-multiplayer-design.md)

### 发布文档（doc/release/）
- [REL-002 发布单（v1.2.0，当前）](doc/release/REL-002.md)
- [v1.2.0 发布说明（面向用户）](doc/release/REL-002_RELEASE_NOTES.md)
- [REL-002 发布检查表](doc/release/REL-002_CHECKLIST.md)
- [REL-002 回滚方案](doc/release/REL-002_ROLLBACK.md)
- [REL-001 发布单（v1.1.0，已被 v1.2.0 覆盖）](doc/release/REL-001.md)
- [v1.1.0 发布说明（历史）](doc/release/REL-001_RELEASE_NOTES.md)
- [REL-001 发布检查表（历史）](doc/release/REL-001_CHECKLIST.md)
- [REL-001 回滚方案（历史）](doc/release/REL-001_ROLLBACK.md)
