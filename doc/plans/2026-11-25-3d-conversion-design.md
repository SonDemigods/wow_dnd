# 3D 化实现方案设计（全实时 3D / TresJS / 免费低模资产）

> 制定日期：2026-11-25
> 范围：探索网格与战斗舞台全实时 3D 化 + 角色/装备/宠物模型体系；静态部署与业务逻辑零改动
> 状态：设计稿（待评审）

**目标：** 将探索场景与战斗舞台从 CSS 2.5D 升级为实时 3D 场景（相机运镜、拾取交互、模型动画），角色 / 装备 / 宠物 / 怪物全面模型化；业务逻辑（exploration / combat / character 等 Store）与静态文件部署方式**零改动**。

**架构：** TresJS（three.js 的 Vue3 声明式封装）作为渲染层挂在 UI 层之下 —— 3D 场景组件只**读取**既有 Store 投影 + 转发用户意图（reveal 格 / 战斗动作回放），不写任何业务状态；模型经 `ModelRegistry` 由 `raceId / classId / petType / enemyId / item` 映射到 glb 资产；保留 2D 渲染路径作为低端设备降级方案（双路径共存，开关切换）。

**技术栈：** `three` + `@tresjs/core` + `@tresjs/cientos`（OrbitControls / Html / useGLTF）；CC0 低模资产包（Quaternius 人物·怪物·动物 + Kenney tiny dungeon 场景件）+ Draco 压缩；`public/assets/models/**` 静态随包分发。

---

## 一、现状检查结论

### 1.1 渲染现状（全部 2D，替换面清晰）

| 对象 | 现状 | 位置 | 3D 化后处置 |
|---|---|---|---|
| 角色 | Iconify SVG 种族图标 + CSS 边框 | [CharacterOverview.vue](file:///d:/openSource/wow_dnd/src/components/popup/panels/CharacterOverview.vue) | 战斗舞台模型 + 面板 3D 预览窗 |
| 装备 | `ItemIcon.vue`/`BaseIcon.vue` SVG + 稀有度发光 | [ItemIcon.vue](file:///d:/openSource/wow_dnd/src/components/common/ItemIcon.vue) | 背包/商店仍用图标；穿戴外观进模型挂点（3.4） |
| 宠物 | game-icons 图标 + 血条组件 | [PetHpBar.vue](file:///d:/openSource/wow_dnd/src/components/common/PetHpBar.vue) | 3D 模型 + billboard 血条（Html） |
| 探索场景 | CSS `clip-path` 等距 2.5D 网格 | [ExplorationView.vue](file:///d:/openSource/wow_dnd/src/components/ExplorationView.vue) | 全量替换为 3D 网格场景（3.2） |
| 世界地图 | 平面底图 + HTML 定位标记 | [MapView.vue](file:///d:/openSource/wow_dnd/src/components/map/MapView.vue) | **保持 2D**（3D 化收益低、导航反而变差；列为可选项） |
| 3D 依赖 | 无（vue/pinia/animejs/tone/dexie 等，[package.json](file:///d:/openSource/wow_dnd/package.json#L19-L24)） | — | 新增 three + TresJS（Vue ^3.4 兼容版本锁定） |
| 战斗演出 | animejs / CSS 动效 + 事件总线驱动 | CombatPopup 等 | 事件改驱动 3D 动画（3.3），DOM 面板保留 |

### 1.2 关键架构事实（决定设计边界）

| 事实 | 位置 | 对 3D 化的意义 |
|---|---|---|
| 探索格子状态机与交互入口 `revealGrid(x,y)`，格子类型十种（`monster/treasure/trap/event/rest/shop/board/boss/start/empty`） | [exploration/store.ts](file:///d:/openSource/wow_dnd/src/modules/exploration/store.ts#L630-L663)、types.ts `CellType` | 3D 场景只需"渲染格子状态 + 点击转发"，业务零改动 |
| 战斗事件/日志经 EventBus + `log.message` 驱动 UI | bus/types.ts、CombatPopup | 3D 动画直接订阅同一事件组（伤害/暴击/闪避/阶段转换），无需战斗侧改造 |
| UI 与 Store 解耦走回调注册（`registerUICallbacks`） | exploration/store.ts | 3D 场景组件按同口径注册回调，不新增旁路 |
| 数据层 DEV 校验文化（配置错漏开发期点名） | `src/data/validate.ts` | 新增"模型映射完整性 + 资产文件存在性"校验沿用同闸 |
| 测试基线 7600+、jsdom 无 WebGL | vitest 全量 | 3D 组件以"纯函数映射层单测 + 场景浅挂载"覆盖，渲染表现靠人工清单（五） |

---

## 二、设计原则

1. **渲染层只读**：3D 层（`src/components/three/**` 与 `ModelRegistry`）只 import Store 读投影、只 emit 用户意图；业务 Store 不得 import 3D 层（对齐 [DEPENDENCY_GRAPH.md](file:///d:/openSource/wow_dnd/doc/project/DEPENDENCY_GRAPH.md#L291-L301) 上→下方向）。
2. **双路径共存**：2D 渲染路径保留并作为降级档（设备能力探测 + 设置开关），任何档位下玩法数值路径完全同一（3D 只影响表现）。
3. **资产即配置**：模型映射 `ModelRegistry` 是单源表（沿用本项目"登记制 + 校验闸"口径）：全量 `raceId / enemy 模板 id / petType / 装备槽位档` 必须登记，缺失开发期点名，回退占位体（灰阶胶囊）。
4. **性能预算前置**：探索场景实例化渲染（InstancedMesh）、仅渲染已揭示格 + 前沿格；单帧目标 ≥30fps（集成显卡笔记本）；模型包预算：首屏包 ≤3MB、按场景懒加载、全局 ≤10MB（Draco）。
5. **不写 shader 炫技**：v1 只用标准材质（MeshStandardMaterial + 方向光/环境光 + 雾），动画用 three 剪辑与补间（复用 animejs 亦可），杜绝着色器债务。

---

## 三、总体设计

### 3.1 资产与映射体系

```
public/assets/models/
  characters/   mini-characters 系列（职业/种族变体，Quaternius CC0）
  monsters/     怪物与 Boss 低模（Quaternius animated）
  pets/         动物低模（狼/豹/龙幼体等，按 petType 映射）
  props/        Kenney tiny-dungeon：地形瓦/宝箱/陷阱/篝火/告示板等
  equipment/    武器/头盔低模（按槽位 × 档位档）
```

- `src/components/three/registry/ModelRegistry.ts`：单源映射 `{ kind:'character'|'monster'|'pet'|'prop'|'equip', id → { path, scale, anchor, clipNames, fallback } }`；`raceId+classId` 组合缺条目回退职业默认体。
- 装备视觉档（v1）：`levelRequirement 档 × 稀有度` → 武器/头盔模型档 + 材质色/发光（`legendary` 微发光），不做逐件建模；套装件 v2 以换贴图扩档。
- **校验闸**：vitest 用例遍历 Registry（含派生自数据表的全量 id 集）断言 ① 每个 id 有登记或显式回退；② 登记路径文件 `fs.existsSync` 存在（与 `validateBossDropLevels` 同风格）。

### 3.2 3D 探索场景（替换 iso-grid）

- `ExplorationScene3D.vue`（TresCanvas）：网格渲染为地形瓦 + 格子中心道具标记（宝箱/篝火/陷阱柱/洞窟门…按 `CellType` 映射 prop）；未揭示格为统一迷雾瓦（雾面 + 压暗），已揭示格点亮。
- 相机：可拖拽轨道相机（OrbitControls，限制俯仰角 30°~70°，仿原等距观感），当前角色棋子模型立于起点格，揭示推进时相机平滑跟随。
- 交互：格子 `@click/@pointerover` → `store.revealGrid(x, y)` / 悬停高亮，与原 DOM 行为一一对应；八方向邻接可达性由既有网格状态判定，不可达格显示暗边。
- 事件表现：陷阱=红闪+抖镜头、宝箱=开箱动画+物品飞起 billboard、战斗触发=拉镜至怪物格 + 覆盖层切战斗；全部**只播放**、不改业务（`pendingBattleCell` 等语义原样留在 Store）。
- 区域风格：`location.id → 光照/雾色/地形瓦色调` 预设表（如赤岩谷暖橙、寒冰荒原冷蓝），数据取自既有 LOCATIONS 颜色字段复用。

### 3.3 3D 战斗舞台

- `CombatStage3D.vue`：横版对峙舞台——玩家+宠物在左、敌群在右，站位由 `initiativeOrder` 投影；血条/飘字用 cientos `Html` 挂世界坐标。
- 动画驱动（订阅既有事件组，零 Store 改动）：`COMBAT_DEAL_DAMAGE`→冲锋+受击抖动；`COMBAT_CRITICAL_HIT`→顿帧+震屏；DOT→粒子贴地；Boss `COMBAT_BOSS_PHASE`→拉镜+阶段滤镜（复用现有 transitionEffect 语义）；召唤物/分裂体从出生点弹出。
- DOM 面板（日志、技能栏、物品栏）保持 HTML 覆盖在 Canvas 之上（混合渲染，TresJS 官方推荐模式），不动既有组件结构。
- 死亡/胜利演出后 0.8s 切结算面板（现路径）。

### 3.4 角色 / 装备 / 宠物展示

- 角色面板与图鉴新增 3D 预览小窗组件 `ModelViewer.vue`（独立小 Canvas，自转 + 待机动画，懒加载、离屏即销毁）：角色=种族职业体+已穿戴装备挂件；宠物图鉴=逐 petType 模型；怪物图鉴=逐 enemy 模板模型（顺带覆盖"图鉴 3D 化"）。
- 装备挂点：角色模型 `socket/weapon`、`socket/helm` 空节点挂 3.1 档位件；未穿戴不挂。
- 战斗内宠物：3D 模型 + 既有 `PetHpBar` 语义迁为 billboard 血条（等级/名字 HTML）。

### 3.5 降级与设置

- 设备探测：WebGL2 可用性 → `high | low | off` 三档；`off`=现有 2D 路径原样工作（代码删除红线：D0~D4 全程不删 2D 组件）。
- 设置项：渲染模式（自动/强制2D/强制3D）、画质（阴影/雾/像素比 dpr 上限）、相机灵敏度。默认自动。

---

## 四、模块与文件布局

```
src/components/three/
  ExplorationScene3D.vue     3D 探索场景（读 exploration store 投影）
  CombatStage3D.vue          3D 战斗舞台（订阅战斗事件组）
  ModelViewer.vue            通用单模型预览窗（角色/图鉴）
  registry/ModelRegistry.ts  单源映射表 + 校验导出函数
  registry/stylePresets.ts   区域光照/雾/色调预设
  composables/useModelLoader.ts   GLTF+Draco 加载缓存（同路径去重、LRU 逐出）
  composables/useEventAnimDirector.ts  战斗事件→动画指令调度（队列/优先级/互斥）
  primitives/                地形瓦、迷雾瓦、billboard 血条等小组件
```

- 入口切换：`AppMain` 处按渲染档位条件挂载 2D/3D 场景组件，弹窗体系（战斗面板等）不受影响。
- 依赖新增（版本锁定）：`three`、`@tresjs/core`、`@tresjs/cientos`；Draco 解码器随包本地化（禁 CDN 运行依赖）。
- EventBus 不新增事件：3D 层全部订阅既有事件（`COMBAT_*`、`EXPLORATION_*`），监听按 `'three'` 组登记、卸载 `clearGroup`（杜绝内存泄漏红线）。

---

## 五、分阶段路线图

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **D0 底座** | 依赖接入 + Canvas 骨架 + `useModelLoader` + `ModelRegistry`（先覆盖 主角/史莱姆/基础地形/一件武器）+ 渲染档位开关；Registry 校验测试 | 3D 空景可见可交互；三档切换正常；全量回归零失败；Registry 校验用例进 CI |
| **D1 3D 探索** | 网格/迷雾/道具标记/相机跟随/点击揭示全量替换；区域风格预设；实例化渲染与仅渲染前沿格的性能架构 | 3D 下完成区域探索全部十类格子事件；集成显卡笔记本 ≥30fps；2D 档回归无损 |
| **D2 3D 战斗** | 战斗舞台 + 动画导演（普攻/暴击/受击/DOT/眩晕/治疗/阶段转换/胜负）+ billboard 血条 + DOM 覆盖层拼装 | 完整战斗演出齐全且数值路径与 2D 完全同结果（同种子 RNG 对照跑）；死亡/结算切换不卡顿 |
| **D3 模型完备** | 怪物全量映射、宠物逐型、装备档位挂接、`ModelViewer` 进角色面板/三类图鉴 | Registry 全量 id 覆盖（校验闸零回退告警）；图鉴/档案 3D 预览可用；包体 ≤10MB 预算内 |
| **D4 打磨** | 画质档与移动端适配、模型 LOD 简化（低端机去阴影/降 dpr）、加载过渡动画、性能巡检清单固化 | 移动端可玩中画质；弱机自动降档生效；输出《3D 表现人工验收清单》执行一遍 |

**贯穿要求**：全量 `vitest` + `vue-tsc` 全绿进每阶段门禁；3D 组件不写 jsdom 渲染断言（无 WebGL），表现层用人工清单；映射/调度纯函数（Registry、事件→动画队列、LRU）单测覆盖 ≥90%。

---

## 六、验收标准（整体）

1. 玩法数值零漂移：同种子 RNG 下 2D/3D 两档跑同一剧本，战斗日志、掉落、结算逐字节一致。
2. 静态部署不变：`vite build` 产物直接发布即可玩，模型/解码器全部随包本地资源，无新增运行期外部依赖。
3. 降级无损：关掉 3D 后现有 2D 表现与交互与今日一致（双路径共存）。
4. 表现完整：十类探索格、全部敌人/Boss 模板、全部宠物、角色面板与三类图鉴均有 3D 呈现或显式占位规则。
5. 性能达标：中档笔记本 3D 档 ≥30fps；首屏新增下载 ≤3MB；模型总包 ≤10MB（CI 体积闸）。

---

## 七、风险与兼容性

| 风险 | 影响 | 缓解 |
|---|---|---|
| TresJS 与 Vue `^3.4` 版本适配 / 三方库升级节奏 | 构建或运行期碎裂 | `three`/`@tresjs/*` 精确锁版本入 lockfile；升级单列 chore 提交回归 |
| CC0 资产风格不统一（Quaternius × Kenney 混拼） | 观感割裂 | 统一色调滤镜（区域预设统一色温）+ 挑选同风格子系列优先；资产选型表评审后冻结 |
| 模型体积失控（贪婪加模型/未压缩） | 首屏变慢 | 体积预算进 CI；导出规范固定（低模 + Draco + 贴图 ≤1K）；按场景懒加载分包 |
| 大量格子/敌群掉帧 | 低端机不可玩 | 实例化 + 前沿渲染（D1 即做）+ 画质三档 + 自动降级探测 |
| jsdom 无法单测渲染，回归盲区 | 视觉回归靠人肉 | 人工验收清单固化进 D4；动画导演/Registry 等可测面拉高单测覆盖 |
| 与联机镜像渲染耦合（联机文档 mirrorStore 只读投影） | 双 3D 场景重复实现 | `CombatStage3D` 数据源做成投影接口（本机 combatStore / 联机 mirrorStore 同形状），两方案共用组件 |
| animejs 与 three 动画双系统 | 演出时序打架 | 3D 舞台内动画统一归 `useEventAnimDirector`，animejs 仅保留 DOM 面板用途 |

**兼容性**：不改存档、不改业务 Store 语义、不动数据表；删除红线——D4 前不得移除任何 2D 组件与样式；`package.json` 仅新增渲染依赖三项。

> 与《IP 联机方案》的关系：3D 战斗舞台的数据源以"投影接口"实现，天然兼容联机的 `mirrorStore` 只读镜像（其风险表"CombatPopup 深绑本机 store"一条同样受益），两份设计可并行推进，接口对齐点仅在 `CombatStage3D` 数据源协议。

---

## 八、落地口径（实现期对设计稿的偏离）

实现过程中相对本稿 §3 有 8 处口径调整，均为**降低风险或去除人工依赖**，不改变验收标准。逐条记录如下，后续接手者以本节为准。

| 编号 | 设计稿原口径 | 落地口径 | 理由 |
|---|---|---|---|
| LQ-1 | §3.1 下载 Quaternius / Kenney 的 `.glb` 低模 | **程序化低模**：`parts.ts` 用 three 基元（box/sphere/capsule/cone/…）按 33 个 `BodyArchetype` 在代码里拼装人形、四足、史莱姆、龙、恶魔、宝箱、篝火等 | 本仓库无人工美术验收环节，混拼两套 CC0 系列必然风格割裂；配方是纯数据可单测、包体 0MB、改数值即改外观。`ModelEntry.path` 字段保留，未来替换 glb 只需填 `path` 走 GLTFLoader 分支，调用方零改动 |
| LQ-2 | §3.1 校验闸断言"登记路径文件 `fs.existsSync` 存在" | 改为断言**配方非空 + 全量 id 有登记或显式回退 + 部件形状/尺寸合法**（`inspectModelRegistry`，调用点包 `import.meta.env.DEV`） | 没有磁盘文件可校验；等价强度落在"每个 id 都能解析出可渲染部件树"上，且能在 CI 发现配置漂移 |
| LQ-3 | §3.2 用 cientos `OrbitControls` | **自建 30 行球坐标轨道相机**（`useSceneCamera`：`clampPose`/`poseToEye`/`orbitBy`/`stepZoom`/`panBy` 全纯函数） | 少一个三方运行时依赖；纯函数可单测（俯仰夹 30°~70° 复刻原 2:1 等距观感）；阻尼与跟随系数可逐项调 |
| LQ-4 | §3.3 血条/飘字用 cientos `Html` 挂世界坐标 | **自建 DOM 覆盖层**：装配层每帧把单位世界坐标 `project(camera)` 成容器像素，DOM 标签按 `transform` 定位 | 不引 cientos 运行时；投影结果是普通数据，可断言；标签样式与既有 HTML 面板同源 |
| LQ-5 | 点击格子的门禁与联机分支留在 `ExplorationView.vue` | 抽 `src/composables/useExplorationMove.ts` 作为**唯一移动入口**，2D/3D 共用 | 直接支撑验收标准 1"两档跑同一剧本逐字节一致"——两条路径不可能各自漂移出第二套封印判定与联机分支 |
| LQ-6 | 战斗事件键 = 站位键（隐含假设） | 新增 `stageCommandKeys(unit)` 别名集合：敌方认 `enemy:<名字>`/`enemy:<实例id>`/裸 id，宠物认 `pet`/`pet:<名字>`/`pet:pet` | 实测发现 `COMBAT_DEAL_DAMAGE` 多数发射点**只带 targetName 不带 enemyId**，而站位键来自先攻序的实例 id；不对齐则敌人与宠物的出手/受击动画永远匹配不上 |
| LQ-7 | §3.5 "WebGL2 → `high\|low\|off` 三档" | 拆成两个正交设置：`renderMode`(`auto/2d/3d`) + `renderQuality`(`high/medium/low`)；能力探测**只认 WebGL2**（three r163 起弃 WebGL1），`auto` 按能力落档、强制 3D 而设备不支持时落回 2D | 画质与能力是两件事，合并成三档会让"弱机但支持 WebGL2"无档可選；设置项进系统弹窗"画面渲染"区块 |
| LQ-8 | 画质档 dpr 在 `@ready` 里 `renderer.setPixelRatio` | 走 `TresCanvas :dpr` prop 声明式设置 | `TresContext.renderer` 是 `UseRendererManagerReturn` 而非 renderer 实例，手写 `setPixelRatio` 既类型不符也易与 TresJS 自身的尺寸同步打架 |
| LQ-9 | 探索页初始化（载入进度 + `enterArea` 生成网格 + 区域切换确认）留在 `ExplorationView.onMounted` | 抽 `src/composables/useExplorationSession.ts`，2D/3D 两档各自在挂载时调 `start()` | 实测首轮 3D 场景是**空的**：3D 档不挂载 `ExplorationView`，没人调 `enterArea`，Store 的 `grid` 长度 0 → 四类实例场 count 全 0，画布亮像素仅 0.35%（只剩玩家棋子）。修后 ground count 7 / visible true，亮像素 50.4%，进度 4% |

**dev 环境注意（易踩）**：3D 层整条链是懒加载的（`defineAsyncComponent`），three 与 TresJS 不在静态入口图上，Vite 依赖扫描器扫不到 —— 浏览器首次请求 3D chunk 时才"发现新依赖"并触发二次预打包，期间对 `deps/@tresjs_core.js` 的在途请求返回 **504 Outdated Optimize Dep**，`defineAsyncComponent` 落到 `errorComponent` → 界面显示「加载失败」。因此 `vite.config.ts` 必须保留 `optimizeDeps.include: ['three', '@tresjs/core', 'GLTFLoader', 'DRACOLoader']`；同时因 `TresCanvas` 只从 `@tresjs/core` 具名导入，未使用的 `@tresjs/cientos` 已从依赖中移除（相机与 DOM 覆盖层均为自建，见 LQ-3/LQ-4）。

**混合渲染的落地边界**（§3.3"DOM 面板保持 HTML 覆盖"的具体切分）：3D 档下 `CombatPopup` 只把**敌人 3×2 网格、VS 分隔、玩家头像/名字/飘字**三块演出层交给 `CombatStage3D`；资源条、职业资源条、宠物血条与指令面板、战斗日志、技能栏、物品栏一律保留既有 DOM。因此战斗的操作语义在两档下完全相同。

**尚未验证 / 遗留**：

1. 探索场景已在真实浏览器（headless Chromium + WebGL2/SwiftShader）人工验收通过：网格 / 墙体 / 迷雾 / 道具实例场正常渲染，HUD 进度正确，0 控制台报错。**战斗舞台与相机交互（拖拽转视角 / 滚轮缩放 / 热区点选目标）尚未逐项验收**，D1/D2 的"表现完整"验收标准仍待人工清单执行。
2. 联机镜像的战斗舞台适配器未写（`CombatStageSnapshot` 接缝已留，本机路径已按该形状适配）。
3. `ModelViewer.vue` 已可用但尚未接入角色面板与三类图鉴（D3 剩余项）。
4. 移动端触控与加载过渡未做（D4 剩余项）。
