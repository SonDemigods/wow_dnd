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
| LQ-10 | 帧间隔按毫秒调参（§3.3 隐含） | `TresCanvas` 的 `@loop` 载荷 `ctx.delta` 是**秒**（THREE.Timer/Clock），新增 `loopDelta.ts::deltaToMs` 作为帧间隔唯一换算出口，战斗舞台 / 探索场景 / 模型预览三处装配层统一接入 | 实测把秒当毫秒用让演出整体慢 1000 倍：前冲只挪 0.06、飘字久留不散、跟随相机永不收敛；换算收口在一个纯函数里，两侧不再各自漂移 |
| LQ-11 | 同侧单位沿 Z 轴按先攻序居中展开（§3.3 站位） | 同侧在站位带内沿**世界 X（= 屏幕横向）**摊开，Z 只做 `DEPTH_STAGGER` 前后错落；单位过多时自动收窄同侧间距，保证两军间隙 ≥ `MIN_FRONT_GAP` | 相机在 +Z 侧看原点，Z 是进深：沿 Z 排开的多个单位在屏幕上叠成一列互相遮挡（真机验收反馈"人物太小且有重叠"的直接来源） |
| LQ-12 | 战斗相机固定一个机位（§3.3 隐含） | 新增纯函数 `planStageFraming(units, fovDeg, aspect)`：按"最外侧单位 + 最高模型的头顶标签"反解距离，夹在 `[MIN_FRAME_DISTANCE, MAX_FRAME_DISTANCE]`，俯角由 `CAMERA_ELEVATION_RATIO` 决定 | 固定机位（z=11.5）下人物只占画面高度约 18%，且敌人一变多就不再居中 |
| LQ-13 | 头顶 billboard 只有一条血条（§3.3） | 资源条由纯函数 `planUnitBars` 投影：生命条恒在 + **至多一条主资源**（法力或职业主资源，连击点这类副资源不占位），名称走 `RESOURCE_TYPE_NAMES` 单源，条上显式印出 `当前/上限` | 只靠条长读不出还剩多少（验收反馈"资源条要正确显示内容"）；完整资源面板仍在 2D 侧栏，头顶不复制第二块面板 |
| LQ-14 | 战斗反馈以"震屏 + 顿帧"为主（§3.3） | 新增 `composables/stageEffects.ts`（纯数据：指令 → 特效清单 + 每帧变换）与 `primitives/combatEffects.ts`（three 对象工厂）：法球 / 挥击弧光 / 命中爆点 / 暴击爆裂 / 治疗光柱 / 护盾圈 / 扬尘 / 召唤法阵 / 阶段波纹；`shake_camera` 幅度 0.22 → 0.08 退居配角 | 验收反馈"3D 档沿用的还是 2D 的窗口抖动，没有 3D 的法术效果"；运动曲线留在可单测的纯函数层，抖动过大本身也易晕 |
| LQ-15 | 2D 档沿用"敌人 3×2 六格 + 空位占位卡" | 与 3D 同构图：我方在左、敌方在右（`.combat-arena` 用 `order` 表达）；一排一个容器、列数由该排实际敌人数决定、空排整排不渲染、敌人卡内边距收一档；`getEnemiesInSlot(row, col)` 换成 `getEnemiesInRow(row)` | 固定六格在只有一两只怪时一半画面是灰掉的"空位"卡，真正有信息的卡片被挤到一角 |
| LQ-16 | 墙只画 `top` / `left`（§3.4 隐含"相邻去重"） | 内部右/下墙由相邻格的 left/top 覆盖（重复画会共面 Z-fighting），但**地图外边界**的右列 / 下行补画：3D 各加一个实例场、2D 各加一条下垂 6px 的 `.wall-face` | 迷宫生成只在界内邻居间开洞，右列 `walls.right` 与下行 `walls.bottom` 恒为 true 却没人画，地图右下看起来是敞开的 |
| LQ-17 | 2D 档整张地图常驻（§3.4"2D 侧保持原样"） | 两档同口径：未揭示且非前沿的格子**整块不进 DOM**；前沿判定收口成 `@/modules/exploration` 的 `isFrontierCell` 单源，3D 侧删除本地副本 | 2D 档原来给未揭示格也画暗色菱形，玩家一眼看到全图形状；判定同源可杜绝两条渲染路径再次分叉（2D 组件不 import 3D 层，避免 three 进 2D chunk） |
| LQ-18 | 切区一律弹进度覆盖确认（P15-601） | 只在"真的揭开过格子"时才弹，0% 进度直接切区 | `hasIncompleteExploration` 只看区域目标是否达成，刚进区域 0% 时同样为 true，此时弹"将丢弃未完成的探索进度"纯属摩擦 |
| LQ-19 | 3D 舞台尺寸由宿主用 `class` 传给组件根节点 | `CombatPopup` 改成外层 `<div class="combat-stage-slot">` 包一层，**尺寸只由槽位容器决定**，组件根节点不再自带 `height`/`min-height` 的最终裁决权 | `class` 落在子组件根节点上，`.combat-stage-slot[data-v-父]` 与子组件自己的 `.combat-stage-3d[data-v-子]{height:100%}` **同一元素**竞争：特异性相同（类 + 属性）、子样式表在后胜出，`height:100%` 落在无定高的 flex 父上退化成 auto，最终由 `min-height:200px` 兜住 —— 300px 的舞台被压成 200px，人物跟着小一圈。scoped 样式跨组件同元素竞争不会报任何错，只能靠真机 `getComputedStyle` |
| LQ-20 | 相机注视点 = 全部单位位置的均值（§3.3 隐含"居中"） | `stageCameraTarget` 取**包围盒中点**（最外侧两单位的中间），`planStageFraming` 的半宽随之按包围盒算 | 敌我数量天然不对称（1 我 + 3 敌最常见），均值被单位多的一侧拽到 x=1.7 ⇒ 孤身在左的玩家离注视点 5.1 远 ⇒ 半宽被这段"人物与空位的距离"撑到 5.85 ⇒ 相机退到 7.86 ⇒ 最高人物只占画面 29.1%。"居中"的语义应该是**包围盒居中**，不是质心居中 |
| LQ-21 | 模型按配方身高原样渲染（§3.2） | 新增 `MIN_VISIBLE_HEIGHT = 1.3` 与 `StageUnit.scale`：低于门槛的模型在**舞台侧**整体放大到门槛（不动配方、不动任何战斗数值），并新增 `stageVisibleHeight(unit)` 作为"配方身高 × 舞台缩放"的**唯一读取口** —— 取景的竖直余量、特效锚点（手 0.72 / 胸口 0.52）、头顶标签的投影基准三处全部改读它 | 取景按最高模型算距离 ⇒ 剧毒蜘蛛（配方 0.55）实测只占屏高 11%，玩家找不到目标；且若特效仍按原始身高定位，火球会从放大后的蜘蛛头顶飞过去。占比本质是**相对量**（分母是最高模型决定的取景距离），所以第 5 轮里配方 1.28、完全没被放大的狗头人反而只有 20.79%，比被放大 2.36 倍的蜘蛛还小，门槛因此从 0.95 一路定到 1.3 |
| LQ-22 | 头顶标签同一条水平线 + 目标热区固定 96px 宽（§3.3） | ~~标签按同侧序号奇偶两档抬升~~（D4 起被 LQ-26 取代）；`.unit-label` 去掉 `min-width`、`.bar-track` 收档；热区宽度改由纯函数 `planHitWidths(screenXs)` 按同帧屏幕投影间距算（`min(96, max(44, 最近邻 × 0.92))`） | 三敌屏幕间距仅 48px 时：标签两两矩形交集达 1351px²（读不出名字），固定 96px 热区大面积互压，点中间那个命中的是压在上面的邻居。当时的"两档而非三档"是因为**错位量必须大于最高标签自身高度**（45px）才真能分开矩形，三档要把最上档抬到 92px、直接顶出 300px 的舞台 —— 这条竖直约束在 D4 由「竖直预算 + 贪心分档」接管，见 LQ-26 |
| LQ-23 | 「角色面板」= `CharacterInfoPopup.vue`（§3.4 按弹窗粒度描述） | 3D 预览小窗实际落在 `panels/CharacterOverview.vue`（该弹窗的「概览」段），预览只在概览 tab 出现 | 装备取数路径（`useEquipmentStore().equipment` 的 `weapon1/weapon2/helm`）只存在于概览子组件里，`CharacterInfoPopup.vue` 本身只有 `characterStore`。要"角色体 + 已穿戴挂件"就必须在持有装备 store 的那一层出条目，否则得为了一个预览窗新开一条取数路径 |
| LQ-24 | 跨模块依赖一律走公开 `index.ts`（工程约定） | 2D 宿主需要模型解析时**深导入**渲染层的纯数据文件（`three/registry/ModelRegistry`、`three/composables/useRenderMode`），不走 `@/components/three` 桶文件；预览窗本体一律 `defineAsyncComponent(() => import('.../ModelViewer.vue'))` | 桶文件同时导出三个 `.vue` 场景组件，静态导入桶文件等于把 three + TresJS（约 600KB）拉进 2D 弹窗 chunk，懒加载彻底失效。深导入之所以安全是因为已核实 `registry/**` 与 `useRenderMode` **零** three/@tresjs/`.vue` 依赖 —— 这条"走 index.ts"的例外要连同前提一起记下，否则日后有人往 registry 里加一句 `import * as THREE` 就会无声地把 2D 包撑大 |
| LQ-25 | §3.2 相机"可拖拽轨道 + 滚轮/双指缩放"（未规定手势实现） | 手势收进 `useSceneCamera` 的**纯函数状态机** `startGesture`/`gestureDown`/`gestureMove`/`gestureUp`：按 `pointerId` 分别记录活动指针，单指 = 轨道、双指 = 捏合缩放（过 `TOUCH_ZOOM_DEADZONE = 8` 死区才动视距）+ 中点平移、三指及以上不驱动；缩放不再另挂 `touchmove` | 旧实现所有触点共用一份 `lastX/lastY`，手机上两指的 `pointermove` 交替改写它 → 捏合缩放的同时相机被乱甩；且缩放走 `touchmove`、轨道走 `pointermove`，同一次手势被两套事件各算一遍。改成 pointer 单轨 + 按编号跟踪后，判定逻辑脱离 DOM 可单测（9 条），也顺手把"双指拖动 = 平移"补成手机上唯一的平移入口（桌面右键/Shift 拖拽在手机上不存在） |
| LQ-26 | 头顶标签同一条水平线、目标热区固定宽度（§3.3，即被取代的 LQ-22 原口径） | 标签与热区都按**同帧屏幕位置**排布：热区 `planHitWidths`；标签 `planLabelLifts` 按屏幕 X 排序贪心分档（同档内两两不压住，放不下才升一档），档位上限由"头顶投影点到舞台上沿的竖直预算"决定，封顶 `LABEL_MAX_TIERS = 4`；容器宽 < `NARROW_STAGE_PX = 560` 再启用紧凑档（隐藏条名、轨道 34→22、字号降一档），`.combat-stage-slot` 在 `max-width: 640px` 下由 300px 抬到 420px | 第 5 轮取证在 2560 宽屏做的，横向间距对宽屏乐观：手机竖屏 390px 下舞台 aspect 只有 ~0.9，取景按宽度反解把相机推远，人物与标签一起遭殃，而"奇偶两档"是**与屏幕位置无关**的死规则 —— 宽屏白白把标签抬高一档、窄屏两档又不够用。改成按实测位置贪心分档后宽屏全部同高（观感更整齐）、窄屏自动多用档位；竖直预算这一层保证"宁可轻微压住也不把标签顶出画面" |
| LQ-27 | D4"加载过渡动画"未规定形式；懒加载 3D 分块原先沿用弹窗的裸文本"加载中…"占位 | 新增 `common/Scene3DStatus.vue` 同时充当 `loadingComponent` 与 `errorComponent`（Vue 会往 errorComponent 注入 `error`/`retry`/`delay`，一个组件兼任两态），接入探索场景、战斗舞台与两处图鉴预览窗；场景组件加 `ready`（首帧 `sizes` 有效后置真），CSS `:deep(canvas){opacity}` 做首帧淡入 | 裸文本在 300~420px 高的舞台里既不居中也不动，看起来像卡死；失败态只有一句"加载失败"没有任何出口（LQ 里那条 Vite 504 事故的现场表现就是它）。占位组件必须放 `common/` 且**零** three 依赖 —— 它被 2D 宿主静态引用，一旦 import 渲染层就把 LQ-24 辛苦保住的懒加载又打回原形。淡入只作用在 canvas 上（不动容器），免得连带淡入就地渲染的确认弹窗 |
| LQ-28 | 场景操作提示固定一句"拖拽转视角 · 滚轮缩放 · 右键平移" | `sceneHint(coarse)` 按设备换词，触控档换成手指词；设备判定 `detectCoarsePointer(matchMedia, maxTouchPoints)`（先看触点、再问 `(pointer: coarse)`，探测失败按鼠标档） | 手机上出现"滚轮""右键"是无效的误导；判定放成可注入的纯函数（与 `detectWebgl2Support` 同一口径）以便单测。调用点必须 `window.matchMedia.bind(window)` —— 裸调是 Illegal Invocation，会被内部的 try/catch 静默吞掉，触控档永远探测不出来 |
| LQ-29 | §七 风险表只写"`CombatStage3D` 数据源做成投影接口，两方案共用组件"（未规定镜像侧的字段口径） | 新增 `three/composables/netStageSnapshot.ts` 纯函数适配器（协作 / 对战 / 观战三条路径），并给 `CombatStageSnapshot` 补两个**可选**字段：`pets`（双侧宠物，带 `side`）与 `enemies[].kind`（`'character'` 用于对战里的对手化身）；`useCombatStage3D` 开 `netSource` 入口，`CombatStage3D.vue` 开 `net` prop，`NetCombatMirrorPopup` 在 3D 档用 `defineAsyncComponent` 挂同一个舞台组件替换两张单位列表 | 三条坑都来自"房主引擎的布局 ≠ 客侧应该看到的布局"：① 宠物在房主引擎里是**敌人实体**，照搬进 `enemies` 会把队友宠送到对面、还渲染成可点选的进攻目标（房主守卫会拒这类意图，等于发一个点了打不出的按钮）；② 对战时我在房主引擎里挂在敌人列表里，不翻转会看到自己站在对面，而翻转必须复用 net 侧的 `projectDuelView`（唯一锚点是单位 ID），观战则**不得**翻转；③ 房主自身单位的协议 ID 就是 `player`，与舞台的玩家位同名，一个舞台里出现两个 `player` 会让血条、行动高亮、`v-for` 键一起错乱。另外房主只下发实例 ID（`enemy_<随机>`）与展示名，对不上 `ModelRegistry` 的模板 id，故怪物模型走**展示名唯一命中数据表**回落，重名（「幼龙」既是小怪也是 Boss）整条剔除不猜、交 Registry 出显式占位；行动键还要把镜像的 `party:<peer>` / `net-avatar:<peer>` 换算成 `player`，否则"轮到我了"在联机里永远不亮（真机取证第一轮现场发现） |

**dev 环境注意（易踩）**：3D 层整条链是懒加载的（`defineAsyncComponent`），three 与 TresJS 不在静态入口图上，Vite 依赖扫描器扫不到 —— 浏览器首次请求 3D chunk 时才"发现新依赖"并触发二次预打包，期间对 `deps/@tresjs_core.js` 的在途请求返回 **504 Outdated Optimize Dep**，`defineAsyncComponent` 落到 `errorComponent` → 界面显示「加载失败」。因此 `vite.config.ts` 必须保留 `optimizeDeps.include: ['three', '@tresjs/core', 'GLTFLoader', 'DRACOLoader']`；同时因 `TresCanvas` 只从 `@tresjs/core` 具名导入，未使用的 `@tresjs/cientos` 已从依赖中移除（相机与 DOM 覆盖层均为自建，见 LQ-3/LQ-4）。

**混合渲染的落地边界**（§3.3"DOM 面板保持 HTML 覆盖"的具体切分）：3D 档下 `CombatPopup` 只把**敌人网格、VS 分隔、玩家头像/名字/飘字**三块演出层交给 `CombatStage3D`；资源条、职业资源条、宠物血条与指令面板、战斗日志、技能栏、物品栏一律保留既有 DOM。因此战斗的操作语义在两档下完全相同。

**真机验收后的补漏（第二 ~ 第五轮，2026-12-08）**：探索场景与战斗舞台都已在真实浏览器（WebGL2）逐项验收，五轮共揪出十个单测与 `vue-tsc` 全盲的表现层缺陷，口径落进上表的 LQ-10 ~ LQ-22。共同教训与前一轮一致 —— **3D 的真实表现只能靠浏览器实测取证**：jsdom 没有 WebGL，`project(camera)` 与帧时钟这类"数字对不对"在单测里永远绿。

战斗舞台最后三轮的取证口径（写在这里，避免后来人拿"看着还行"当结论）：

| 指标 | 第 3 轮 | 第 4 轮 | 第 5 轮（最终） |
|---|---|---|---|
| `.combat-stage-slot` computed 高度 | 200px ❌ | 300px ✅ | 300px ✅ |
| 最高单位屏高占比（1 我 3 敌） | — | 29.1% ❌ | **32.5%**（含高模型那场 38.2%）✅ |
| 最低单位屏高占比（同场） | — | 20.79% | **≥ 24%**（门槛提到 1.3 后）✅ |
| 矮怪占比（剧毒蜘蛛 0.55） | 11.1% ❌ | 17.97% ❌ | **23.02%**（scale 2.36）✅ |
| 头顶标签两两矩形交集 | 1351px² ❌ | 0 ✅ | 0 ✅ |
| 目标热区两两矩形交集 | — | 0 ✅ | 0 ✅ |
| 出手瞬间非背景像素峰值 | 2106px ✅ | 3277px ✅ | 不再复测 |
| 2D 档左右对峙 / 无空位占位 | BLOCKED | — | **PASS**（2+2 构图，player right 1208 < enemy left 1252）✅ |

其中"占比"这一项后来也钉进了单测（`test/components/three/composables/useSceneProjection.test.ts` 的「战斗舞台取景」：按真机实测的 `fov 42` / `aspect 2.248` 反解 `planStageFraming`，断言最高单位 ≥ 30%、矮怪 ≥ 22%、混合高度场每单位 ≥ 24%）—— 阈值调一次就要重跑一轮浏览器的东西，值得用纯函数锁住。

**尚未验证 / 遗留**：

1. 探索场景、3D 战斗舞台、2D 档战斗布局三者均已在真实浏览器人工验收通过（第五轮 A/B/C/D/E 全 PASS，应用侧 0 console error / 0 Vue warn）：网格 / 墙体（含新增的右、下边界墙）/ 迷雾 / 道具实例场 / 站位 / 头顶资源条 / 三维特效 / 相机跟随与热区点选均正常，2D 档左右对峙与"按实际敌人数排行"也已实测（含 3+1 与 2+2 两种分配）。**窄视口已在 D4 补齐**（390×844 同源 iframe：舞台 computed 高度 420px、三个 `.unit-label` 两两不相交、`.is-compact` 下 `.bar-name` 全部 `display:none`，见 LQ-26）。人工项全部收敛到 **`doc/project/3D_MANUAL_ACCEPTANCE.md`**（D4 交付物《3D 表现人工验收清单》，含每轮的数值记录表）。
2. 联机镜像的战斗舞台适配器**已落**（2026-12-08，见 LQ-29）：`netStageSnapshot()` 纯函数把 `NetCombatSnapshot` 投影成同一形状的 `CombatStageSnapshot`，`NetCombatMirrorPopup` 在 3D 档懒加载复用本机的 `CombatStage3D`（占位与失败出口同为 `common/Scene3DStatus.vue`），2D 档两张单位列表原样不动；适配器 27 条单测覆盖协作 / 对战 / 观战三条路径与脏数据。真机取证（2026-12-08 第 8 轮，WebGL2 真实上下文 + `readPixels`）：协作 8 单位（我 + 房主 + 阵亡队友 + 我的狼 + 队友的熊 + 三敌）非背景像素 **6.62%**、包围盒 907×179，头顶血条 / 法力条数值与镜像逐条一致（我的术士 `52/88`、`30/120`，不是房主的 `96/120`），阵亡队友 `is-dead`、选中目标 `is-target`、轮到我时 `is-acting` 全部命中；对战 3 单位（我的化身 + 我的狼 + 房主）非背景 **3.56%**、包围盒 784×193，我在左、房主在右且按**人形**渲染。两档均 0 console error / 0 Vue warn / 0 THREE 报错。**已知边界（房主权威模型下的既定取舍，不是缺陷）**：① 玩家外观（种族 / 职业 / 穿戴）不过网，联机双方一律默认人形；② 战斗事件不过网（只有日志文本），3D 档不播冲锋 / 受击 / 法术特效，血条与站位倒地随快照刷新；③ 房主自己的出战宠不在快照敌人列表里，客侧看不到；④ 重名怪物走显式占位。要突破 ① ② 需动线格式（新增可选 `dataId` / 外观字段 / 事件帧），属协议变更，另立计划。
3. `ModelViewer.vue` 已接入**角色概览**（种族职业体 + 已穿戴武器 / 盾 / 头盔挂件，220px 自转预览）与**宠物图鉴**（点选卡片展开 180px 详情区，按 petType 出模型）；两处均 `defineAsyncComponent` 懒加载、只在 `is3D && webgl2Supported` 时挂载，2D 档原样不动（见 LQ-23 / LQ-24）。**怪物图鉴 UI 项目里不存在**（`ProgressPopup` 只有任务与日志两个 tab），故 §3.4 的"怪物图鉴 3D 化"按 §六.4 的**显式占位规则**收口：全部敌人 / Boss 模板的模型由 `ModelRegistry` 校验闸与 `listModelEntries` 保证覆盖，玩家侧暂无浏览入口。若日后要做怪物图鉴弹窗，直接复用 `resolveEnemyModel(templateId).entry` + `ModelViewer` 即可，不需要新的渲染层代码。预览窗的真机表现已于 2026-12-08 取证通过：角色概览 578×220 非背景像素 **11.56%**、列直方图左右对称（人形）；宠物图鉴点选「地狱犬」500×180 非背景像素 **23.96%**、包围盒 429×171（宽扁四足），两次采样结果不同 ⇒ 自转循环在跑，0 console error。挂件随穿戴变化（4.2）与 2D 档不渲染（4.4）仍待补测，见清单。
4. 移动端触控与加载过渡已落（LQ-25 ~ LQ-28，2026-12-08）：手势按触点编号分别跟踪并收进纯函数、双指捏合缩放 + 中点平移、窄屏标签贪心分档与紧凑排布、懒加载占位与失败出口统一成 `common/Scene3DStatus.vue`、首帧淡入。**真机已验**：390×844 下舞台 420px / 标签两两不相交 / 紧凑档生效。**仍待真机**：真实触摸屏下的双指手势（清单 2.7 / 5.3，本轮用同源 iframe 模拟视口，指针事件为合成派发）与弱网下的加载占位观感（5.5 / 5.7）。
