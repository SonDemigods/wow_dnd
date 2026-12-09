# 3D 表现人工验收清单

> 制定日期：2026-12-08 · 归属：3D 化改造 D4（设计稿 `doc/plans/2026-11-25-3d-conversion-design.md` §五 D4 的交付物）
> 适用对象：`src/components/three/**`（探索场景 / 战斗舞台 / 预览窗）与 2D 降级档
> 为什么需要它：jsdom 没有 WebGL，`project(camera)`、帧时钟、材质着色这类"数字对不对"在单测与
> `vue-tsc` 里永远是绿的。真机五轮验收共揪出十个单测全盲的表现层缺陷（见设计稿 LQ-10 ~ LQ-22）。
> **本清单的每一条都要留下数值或截图，不接受"看着还行"。**

---

## 0. 执行环境与取证口径

| 事项 | 要求 |
|---|---|
| 启动 | `pnpm dev`，浏览器打开本地地址（勿用生产包，改动看不到） |
| 档位 | 系统设置 · 画面渲染 → 渲染模式设为「强制 3D」，画质按待测项选择 |
| 渲染有效性 | 先确认 `document.querySelector('canvas')` 的上下文是 **WebGL 2.0**；不是 WebGL2 时下面全部结论无效 |
| `readPixels` | **必须在 `requestAnimationFrame` 回调内**调用（在回调外读到的是已交换出去的后缓冲，常得全 0） |
| 页面可见性 | 采集前确认 `document.visibilityState === 'visible'`；后台标签页 rAF 停摆，相机与特效全部冻结 |
| 相机稳定性 | 采样前连续多次读 `camera.position`，位移 < 0.004 才算"静止基线" |
| 探针 | 只读；自写的全局变量与调试 DOM（含为模拟窄屏挂的 iframe）采集完必须清掉 |
| 窄屏模拟 | 无设备时用**同源 iframe**（`width=390 height=844`）承载应用，并确认 `matchMedia('(max-width: 640px)').matches === true`，否则媒体查询没命中、测的不是移动端分支 |
| 判定记录 | 每条给出：结论（PASS / FAIL / BLOCKED）+ 关键数值 + 截图路径 |

**"非背景像素占比"**：在 rAF 内 `readPixels` 整帧读回，按场景背景色 ±6 容差剔除背景后
`非背景像素 / 总像素`。这是判断"模型 / 特效到底画没画出来"的最低成本硬指标。

---

## 1. 档位与降级（双路径共存）

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 1.1 | 渲染模式 自动 / 2D / 3D 可切换 | 切换后探索与战斗立即换档；刷新页面后设置保持 | 系统设置弹窗 + 刷新复验 |
| 1.2 | 强制 2D 无损降级 | 探索为 CSS 等距网格、战斗为卡片对峙；无 canvas 残留；同一剧本的战斗结果与 3D 档一致 | 对照两次战斗日志 |
| 1.3 | 不支持 WebGL2 的设备自动落 2D | `probeWebgl2() === false` 时 `tier === '2d'`，且系统面板给出禁用提示 | 关硬件加速 / 注入桩上下文 |
| 1.4 | 画质 高 / 中 / 低 生效 | `preset` 的阴影、雾、dpr、装饰物、可视格子上限逐项变化可见 | `TresCanvas` 的 `:dpr` 与场景装饰物数量对比 |
| 1.5 | 2D 档不背 3D 依赖 | 生产包中 three / TresJS 独立成 chunk，2D 弹窗 chunk 内不含 three | `pnpm build` 后查 `dist/assets`，见 §6 |

---

## 2. 3D 探索场景

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 2.1 | 网格真的被初始化 | 四类实例场 `count > 0`；非背景像素占比 ≥ 5% | 场景非空是 LQ-9 的现场教训（3D 档曾恒为空网格） |
| 2.2 | 迷雾推进 | 已揭示格点亮、未揭示为迷雾瓦、**未揭示且非前沿的格子不进画面**（两档同口径，LQ-17） | 截图对比开局 / 推进若干步 |
| 2.3 | 边界墙完整 | 上、左、**右、下**四面都画（LQ-16：内部右/下墙靠相邻格去重，边界处没人补就会缺口） | 斜 3/4 视角截图 |
| 2.4 | 十类格子事件 | `monster/treasure/trap/event/rest/shop/board/boss/start/empty` 的结果与 2D 档同种子一致，且两档共用唯一入口 | **已自动化收口**（`test/components/three/explorationCellParity.test.ts`，见执行记录）：源码守卫钉住"两档都只经 `useExplorationMove.moveTo`、3D 侧不含结算逻辑"，行为侧对十类格子做同种子两遍的返回值 / RNG 消耗序列 / 副作用序列 / 事件总线上线逐字节对照。残留人工部分：真机点格子确认该类格子的**交互 UI 被弹出**（画面表现） |
| 2.5 | 点击 = 移动 | 点已揭示 / 前沿格走 `useExplorationMove.moveTo`；拖拽超过 6px 不算点击 | 观察玩家棋子是否换位 |
| 2.6 | 手势（桌面） | 左键拖拽转视角、滚轮缩放、右键或 Shift 拖拽平移；俯仰夹在 30°~70° | 操作后读 `camera` 位姿 |
| 2.7 | 手势（触控） | 单指 = 轨道；双指捏合 = 缩放（抖动 8px 内不抖动视距）；双指拖动 = 平移；第三指落下不驱动相机 | 真机，或按 `pointerId` 派发合成 pointer 事件序列 |
| 2.8 | HUD 提示与设备匹配 | 触控设备出现"单指 / 双指"字样且无"滚轮 / 右键"；鼠标档反之（LQ-28） | 读 `.scene-hint` 文本 |
| 2.9 | 容器内浮层不被手势吞掉 | 区域切换确认弹窗的「确定 / 取消」可点击（`setPointerCapture` 会把 click 重定向到容器，LQ 现场踩过） | 真机点按 |

---

## 3. 3D 战斗舞台

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 3.1 | 舞台高度 | 宽屏 `.combat-stage-slot` = **300px**；`max-width:640px` 下 = **420px** | `getComputedStyle` 取 computed 值（尺寸必须由外层槽位容器给，见 LQ-19） |
| 3.2 | 人物够大 | 1 我 3 敌：最高单位屏高占比 **≥ 30%**；混合高度场每单位 **≥ 24%** | "脚部 y=0 投影 → 头顶 y=可见身高投影"的像素差 ÷ 舞台高度 |
| 3.3 | 矮怪不被埋没 | 剧毒蜘蛛（配方身高 0.55）占比 **≥ 22%**（`MIN_VISIBLE_HEIGHT = 1.3`，LQ-21） | 单独一场 `spawn('mob_poison_spider')` 量占比与 `view.scale` |
| 3.4 | 头顶标签内容 | 名字 + 生命条 + **至多一条主资源**，且每条都**显式数值**（`120/200`），资源名走 `RESOURCE_TYPE_NAMES` 单源 | 截图 + DOM 文本 |
| 3.5 | 头顶标签不互压 | 任意两个 `.unit-label` 矩形交集面积 = **0**（容差 1px） | `getBoundingClientRect` 两两比对（宽屏与窄屏各测一次） |
| 3.6 | 标签不被顶出画面 | 标签矩形上沿 ≥ 舞台顶（`planLabelLifts` 的竖直预算生效） | 同 3.5 一并记录 rect |
| 3.7 | 目标热区可点且不互压 | 任意两个 `.unit-hit` 交集 = 0；点热区确实切换 `targetEnemyId` 并描金边 | `getBoundingClientRect` + 点选后读 store |
| 3.8 | 三维特效真的画出来 | 出手瞬间非背景像素峰值显著上升（参考量级 **≥ 3000px²**），且顿帧期间特效不僵在半空 | rAF 内 `readPixels`（LQ-14：不能只靠 2D 窗口抖动） |
| 3.9 | 演出与数值解耦 | 同种子 RNG 下 2D / 3D 两档战斗日志、掉落、结算逐字节一致 | **已自动化收口**（`test/components/three/animDecoupling.test.ts`）：渲染层源码守卫（不得 import `@/utils/rng`、不得 `eventBus.emit(`、不得调用 `endCombat(` / `takeDamage(` / `gainExp(` / `gainGold(` / `addItem(` / `receiveHeal(`，唯一随机是相机抖动那一行且必须与 `CAMERA_SHAKE` 同行）+ 挂载动画导演并逐帧排空后观察者事件流与不挂载时逐字节一致 + 同一脚本两次挂载指令序列一致 + 卸载后不残留监听。残留人工部分：演出时序观感（顿帧、震屏、倒地→消失、结算面板切换），见 3.10 |
| 3.10 | 死亡与结算 | 死亡单位先播倒地再消失（不凭空蒸发）；胜负演出后 0.8s 切结算面板，不卡顿 | 观察 + 截图 |
| 3.11 | 首帧淡入 | 首帧前 canvas 不露黑屏，`is-ready` 后淡入 | 加载瞬间截图 / `getComputedStyle(canvas).opacity` |

---

## 4. 图鉴与 3D 预览窗

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 4.1 | 角色概览预览窗 | 高约 220px、非背景像素占比 **≥ 5%**、能看出立体人形（头 / 躯干 / 腿 / 接地阴影），自转在跑（两次采样结果不同） | rAF 内 `readPixels` + 行列直方图 |
| 4.2 | 已穿戴挂件 | 换装 / 卸装后预览里的武器、盾、头盔同步出现或消失（**2026-12-09 先判 FAIL 后修复复验 PASS**：`CharacterModelBundle` 的 weapon / offhand / helm 此前渲染层无人消费，现由 `characterEquipAttachments` + `ProceduralModel` 的挂点挂载补齐，预览窗与战斗舞台同时接上，见执行记录） | 更换装备后重测 |
| 4.3 | 宠物图鉴预览窗 | 点选卡片展开约 180px 详情区、非背景像素 **≥ 5%**、形体制符合宠物（四足 / 球体等）；再次点同一卡片或关窗清选中 | 同 4.1 |
| 4.4 | 2D 档不渲染预览 | 渲染模式设为 2D 后，两处预览窗整块不出现，原头像 / 图标照常 | 切档复验 |
| 4.5 | 懒加载不被破坏 | 预览窗打开前后，2D 弹窗 chunk 不应把 three 拉进来（见 §6）；占位组件 `common/Scene3DStatus.vue` 必须零 three 依赖 | `pnpm build` 产物分析 |
| 4.6 | 怪物图鉴（显式占位） | 项目里没有怪物图鉴 UI，**不作为 FAIL**；模型覆盖由 `ModelRegistry` 校验闸单测保证（LQ-23 / LQ-24） | 见 `test/components/three/registry/ModelRegistry.test.ts` |

---

## 5. 移动端与加载过渡（D4 新增）

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 5.1 | 窄视口战斗构图 | 390×844 下舞台 420px、三个单位标签两两不相交、`.is-compact` 生效（`.bar-name` 的 `display: none`） | 同源 iframe，见 §0 |
| 5.2 | 窄视口可读性 | 紧凑档下生命 / 资源**数值仍可读**（紧凑只去条名，不去数值） | 截图 |
| 5.3 | 双指手势不打架 | 双指捏合时相机只缩放 + 平移，**不出现绕圈的抖动**（LQ-25 的直接动因） | 真机或合成 pointer 事件 |
| 5.4 | 触控热区可用 | 敌方热区最小宽度 ≥ 44px，点得中且不点到邻居 | 读 `.unit-hit` 的 `offsetWidth` |
| 5.5 | 加载占位 | 3D 分块加载中显示旋转指示 + 文案，而不是裸文本"加载中…"；占位尺寸与舞台一致、不塌陷 | 弱网 / 节流下截图 |
| 5.6 | 失败出口 | 分块加载失败时给出「重新加载」按钮（点击能重试）与"切回 2D"的文字指引，不是一句死文案 | 断网或改坏 import 路径触发 |
| 5.7 | 首帧淡入 | 探索场景与战斗舞台都是首帧后淡入，无黑屏闪现 | 加载瞬间录像 / 截图 |

---

## 6. 性能与包体

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 6.1 | 帧率 | 中档笔记本 3D 档 **≥ 30fps**（探索满图与 3 敌战斗两个场景各测一次） | 连续 5s 计帧 |
| 6.2 | 弱机自动降档 | 无 WebGL2 自动落 2D；低画质档下阴影 / 雾 / 装饰物关闭生效 | 对照 1.3 / 1.4 |
| 6.3 | 包体预算 | 首屏新增下载 ≤ 3MB、模型总包 ≤ 10MB（程序化低模为 0MB，见 LQ-1） | `pnpm build` 统计 |
| 6.4 | 3D 依赖隔离 | three + TresJS 独立 chunk；**任何 2D 侧文件不得 import `@/components/three` 桶文件或场景 `.vue`**（LQ-24） | 产物分析 + 代码检索 |
| 6.5 | 无运行期外部依赖 | 断网（除本地 dev 外）可玩，模型与解码器全随包 | 离线复验 |

---

## 7. 联机镜像战场（D2 余项新增）

| # | 检查项 | 判据 | 取证方法 |
|---|---|---|---|
| 7.1 | 3D 档挂载 | 镜像弹窗在 3D 档挂出 `.rm-stage-slot` + canvas，根节点带 `is-ready`；2D 档两张单位列表原样在位 | 快照 + `readPixels` |
| 7.2 | 数值不串号 | 头顶血条 / 法力条是**我自己**的数值（协作下不是房主的），阵亡队友显示倒地且数值归零，宠物各自带值 | 读 `.unit-label` 的 `.bar-num` 与镜像快照逐条对照 |
| 7.3 | 宠物不站错边 | 我的宠与队友的宠在**我方**站位带且不可点选；对手的宠在敌方位；敌人列表里查不到任何 `pet` 条目 | 读 `planStageUnits` 产物的 `side` / `selectable` |
| 7.4 | 视角翻转正确 | 对战下我在左、房主在右且按**人形**渲染（不是怪物晶体）；观战不翻转（房主在左） | 协作 / 对战 / 观战三态各测一次 |
| 7.5 | 行动反馈 | `turnOwner` 是本方时玩家位 `is-acting` 点亮；是队友 / 宠物时不打在我方玩家位（LQ-29） | 读 `.unit-label.is-acting` |

> 已知边界（房主权威模型的既定取舍，见设计稿第八章遗留 2）：玩家外观不过网 ⇒ 联机双方一律默认人形；战斗事件不过网 ⇒ 3D 档不播出手 / 受击 / 法术特效；房主自己的出战宠不在快照里 ⇒ 客侧看不到；重名怪物走显式占位。

---

## 最近一次执行记录

| 日期 | 项 | 结论 | 关键数值 / 证据 |
|---|---|---|---|
| 2026-12-08 | 2.1 / 2.2 / 2.3 / 2.5 / 2.6 | PASS | 3D 探索场景实例场非空、迷雾推进、含右与下边界墙、点击移动与相机手势正常（真机第 1 ~ 3 轮） |
| 2026-12-08 | 3.1 | PASS | `.combat-stage-slot` computed 高度 300px（第 5 轮） |
| 2026-12-08 | 3.2 | PASS | 1 我 3 敌最高单位 **32.5%**（含高模型那场 38.2%）；最低单位 ≥ 24% |
| 2026-12-08 | 3.3 | PASS | 剧毒蜘蛛（0.55，scale 2.36）**23.02%** |
| 2026-12-08 | 3.4 / 3.5 / 3.7 | PASS | 头顶标签与目标热区两两矩形交集 = 0；资源条带数值 |
| 2026-12-08 | 3.8 | PASS | 出手瞬间非背景像素峰值 3277px² |
| 2026-12-08 | 1.2 | PASS | 2D 档左右对峙、按实际敌人数排行、无空位占位（3+1 与 2+2 两种分配） |
| 2026-12-08 | 4.1 | PASS | 角色概览预览窗 578×220，非背景像素 **11.56%**，列直方图左右对称、行直方图头窄腿宽；帧间采样变化（自转在跑）；0 console error |
| 2026-12-08 | 4.3 | PASS | 宠物图鉴点选「地狱犬」→ 预览窗 500×180，非背景像素 **23.96%**，包围盒 429×171（宽扁四足形态）；帧间采样变化 |
| 2026-12-08 | 3.1 / 3.5 / 5.1 / 5.2 | PASS | 同源 iframe 390×844：舞台 computed 高度 **420.00px**；三个 `.unit-label` 两两不相交；`.bar-name` 4 个全部 `display:none`；舞台根节点 class = `is-ready is-compact` |
| 2026-12-08 | 7.1 / 7.2 / 7.3 / 7.5 | PASS | 真机第 8 轮（协作态，`netMirror.applySnapshot` 注入 8 单位）：`.rm-stage-slot` 684×320、canvas 1026×480、根节点 `combat-stage-3d is-ready`；非背景像素 **32578 / 6.62%**、包围盒 **907×179**；我的术士 `52/88` + `30/120`（不是房主的 `96/120`）、阵亡队友 `is-dead` + `0/90`、我的狼与队友的熊都在我方位且不在敌人列表、选中骷髅 `is-target`、轮到我了 `is-acting` 命中；0 console error / 0 Vue warn |
| 2026-12-08 | 7.4 | PASS | 真机第 8 轮（对战态 `beginDuel` + `myUnitId = net-avatar:p2`）：3 单位（我的化身 `33/90` + `8/40` 在左并 `is-acting`、我的狼在左、房主在右）；非背景 **3.56%**、包围盒 **784×193**；房主按人形渲染（`kind: 'character'`），目标行文案为"对战只有一个对手…" |
| 2026-12-08 | 7.4 观战态 | PASS | 真机第 9 轮（观战席位 + 对战快照）：房主在玩家位并 `is-acting`、挑战者与其战熊在敌方位（**不翻转**，宠物按归属归到敌方）；`readPixels`（rAF 内）非背景 **27869 / 5.66%**、包围盒 **920×202**；三条热区在只读席位全部隐藏（`target-pickable=false`）；提示行为"观战席位：只读镜像，点模型不下目标"；0 console error |
| 2026-12-08 | 7.3（缺陷修复复验） | PASS | 真机第 9 轮（对战态，对手带宠）：四条热区中仅"攻击 房主骑士"可见，对手宠物「战熊」虽在敌方位但热区隐藏 —— 可点选判据（存活敌方非宠物）下沉到 `planStageUnits` 的 `selectable`，与 2D 侧 `!u.pet` 过滤同源；补 1 条单测钉住 |
| 2026-12-08 | 2.4 | PASS（自动化收口） | 新增 `test/components/three/explorationCellParity.test.ts` 共 20 条：三条源码守卫（两档都从 `@/composables/useExplorationMove` 取入口、3D 侧不得出现 `dispatchCellEvent` / `cellEventHandlers` / `applyEventEffect` / `revealGrid(` / `movePlayer(`、2D 侧同口径）+ 十类格子逐类对照。四类可立即结算的格子同种子跑两遍，**返回值 / 随机消耗序列 / 副作用序列 / eventBus 上线**四项全等；换种子必得不同结果（反空断言）；事件格两条分支（多选项 / 普通随机）都可驱动；其余六类零结算、零随机消耗、零事件。`generate*` 替身改为真实消费 rng —— 沿用既有单测的常量替身会让"同种子一致"退化成"常量一致" |
| 2026-12-08 | 3.9 | PASS（自动化收口） | 新增 `test/components/three/animDecoupling.test.ts` 共 9 条。渲染层文件全集扫描（先断言扫到 >10 个文件，防空集合自证）：无 `@/utils/rng`、无 `eventBus.emit(`、无战斗写动作调用；`Math.random` 全仓渲染层只允许 1 行且该行含 `CAMERA_SHAKE`（相机抖动）。行为侧用覆盖导演九个订阅的固定事件脚本：只挂观察者 vs 先挂动画导演再挂观察者并逐帧 `next()` 排空，事件流逐字节一致；同一脚本两次挂载的指令序列一致；`scope.stop()` 后事件流与裸挂一致（不残留监听） |
| 2026-12-08 | 6.3 | PASS（`pnpm build` 统计） | 构建 EXIT=0。`dist/assets` 78 个文件共 **4,279.6KB**。首屏 = `index.js` 897.1 + `vendor-vue` 114.3 + `vendor-db` 94.1 + `vendor-scroller` 34.6 + `vendor-iconify` 18.1 + `index.css` 12.5 = **1,170.5KB**，而 `index.html` 只 modulepreload 这四个 vendor，**不含 three / TresJS / draco / tone** ⇒ 3D 相对 2D 的**首屏新增下载 0KB**。3D 档按需新增 `vendor-three` 787.7 + `CombatStage3D` 26.1 + `ExplorationScene3D` 13.6 + `ModelViewer` 1.9 = **829.3KB**；连 GLTF / Draco 分支全量（解码器 702.5 + 279.0 + 187.9 + wrapper 57.4 + 57.1 + `DRACOLoader` 7.3 + `GLTFLoader` 45.9 = 1,337.2KB）一并计入也只有 **2.2MB** ≤ 3MB。模型总包 **0MB**：仓库内无任何 `.glb` / `.gltf`、无 `public/` 目录，`ModelEntry.path` 全站零使用，全部走 `recipe` 程序化配方 |
| 2026-12-08 | 6.4 | PASS（自动化收口） | 独立 chunk 由 `vite.config.ts` 的 `manualChunks` 保证；新增 `test/components/three/renderIsolation.test.ts` 共 11 条：① 全仓库零引用渲染层桶文件（含 3D 侧自身）；② 渲染层场景 `.vue` 在 2D 侧只以 `import()` 出现（并自证三个场景入口确实各被动态引用一处）；③ 2D 侧静态 import 白名单只有 `composables/useRenderMode` 与 `registry/ModelRegistry`（并自证两个入口都在用）；④ `src/modules/**` 对渲染层零依赖（连白名单都不许）；⑤ 2D 侧任何文件不得出现 `three` / `three/*` / `@tresjs/*`（含动态）；⑥ 白名单两个入口沿静态 import 链展开的闭包（可达 `parts.ts` / `stylePresets.ts` / `pets/index.ts`）内无任何文件引入 three 系包、且不含 `.vue`；⑦ `vendor-three` 分包与 `index.html` 不预加载 3D 资源。四条引用守卫经**变异验证**：临时插入桶引用 / 场景静态引用 / 非白名单入口 / `import * as T from 'three'` ⇒ 恰好 4 条失败；把 `three` 塞进闭包内的 `registry/parts.ts` ⇒ 闭包守卫失败 —— 守卫不是空转 |
| 2026-12-08 | 6.5 | PASS（静态取证 + 边界记录） | `src/components/three/**` 内 `https?://` / `unpkg` / `jsdelivr` / `cdn` / `fetch(` 全部 0 命中；three 与 Draco 解码器均本地随包（`dist/assets/draco_decoder-*`）；模型程序化生成 ⇒ 渲染层零资产网络请求。**已知边界（仅在将来投放 glb 时生效）**：`useModelLoader` 的 `DRACO_DECODER_PATH = '/assets/draco/'` 是占位常量，仓库既无 `public/assets/draco/`，vite 实际产出的解码器又是带 hash 的 `draco_decoder-*` 文件名，与该目录对不上；当前无 `path` 条目 ⇒ GLTF / Draco 分支不可达（也因此不进首屏）。真投放 Draco 压缩 glb 前须先把解码器落到该目录（或改用 DRACOLoader 自解析 URL），否则解码失败会被 `preloadOne` 的 catch 静默回落成程序化配方，表现为"资产没生效也不报错"—— 已记入 TODO.md |
| 2026-12-08 | 2.7 / 5.3 | PASS（合成 pointer 事件 + 相机矩阵取证 + 接线单测） | 真机第 10 轮（3D 探索场景，`http://localhost:5199/`，WebGL 2.0 (OpenGL ES 3.0 Chromium)，`document.visibilityState=visible`）：按 `pointerId` 派发合成 touch 指针事件后读 `camera.position` / `camera.quaternion` —— **单指拖拽**位移 **7.915** 单位、四元数分量最大变化 **0.3838**（轨道生效）；**双指对称张开 200px** 位移 **3.128** 而**四元数变化 0**（只缩放不绕圈，LQ-25 的直接判据）；**5px 抖动**位移 **0.043**（远小于一次缩放步进，画面不呼吸）；**第三指落下**后连动三指位移 **0** / 四元数 **0**。补 10 条 DOM 接线单测 `test/components/three/composables/useSceneCameraDom.test.ts`（判定函数的纯函数侧原已在 `useSceneProjection.test.ts`，本文件只补监听接线与缓动这段既有测试没碰的部分）。仍属人工：真手指的跟手与粘滞手感 |
| 2026-12-08 | 2.9 | PASS（自动化收口） | 既有测试只证明 `isOverlayTarget` 认得出按钮，没证明 `attach` 真的据此跳过捕获。新增 3 条守卫：在 `.popup-footer-btn` 与 `[data-scene-ui]` 上起手 → 方位角零变化且 **`setPointerCapture` 未被调用**（一旦捕获，click 会被重定向到容器，"确定 / 取消"点了没反应）；普通区域起手则 `setPointerCapture(4)` / `releasePointerCapture(4)` 成对出现 |
| 2026-12-08 | 5.4 | PASS（自动化，判据即 `planHitWidths`） | 热区宽度由装配层夹在 `[HIT_MIN_WIDTH=44, HIT_MAX_WIDTH=96]`，且收紧到"与最近邻屏幕间距 × 0.92"以内；高度固定 `HIT_HEIGHT=132`（触屏手指面积优先于像素贴合）。既有 `useSceneProjection.test.ts` 的「目标热区宽度」5 条钉住夹取与不重叠。仍属人工：真手指点按是否点得中 |
| 2026-12-08 | 5.5 / 5.6 / 4.5 | PASS（自动化收口） | 新增 `test/components/three/scene3dStatus.test.ts` 共 11 条（项目组件测试惯例不挂 Vue，判据落在模板结构 / 接线 / 样式下限 / 挂载点）：加载态必须有 `.status-ring`（`aria-hidden`）+ 可配置 `label`，缺省文案含"3D"且不是裸"加载中…"；样式必须 `width/height:100%` + `min-height` 下限（不塌陷）；`@keyframes` 真的接在 `.status-ring` 的 `animation` 上（不写没人用的动画）；失败态必须有 `class="status-retry"` + `@click="onRetry"` + "重新加载" + `v-if="canRetry"` 门禁（宿主没给 retry 就不摆假按钮）+ 含"系统设置 / 2D / 数值"的降级指引；失败态与加载态互斥；占位组件零 `three` / `@tresjs` / `@/components/three`；三处懒加载宿主（GameMain / CombatPopup / NetCombatMirrorPopup）都同时挂 `loadingComponent` 与 `errorComponent`，两处图鉴预览窗都走动态 `import('.../ModelViewer.vue')` + 同一占位。仍属人工：弱网下占位出现的时机观感 |
| 2026-12-08 | 1.4 / 6.2 | PASS | 真机第 10 轮逐档切换 `gameSettings.renderQuality` 并读 preset 与画布：`high` → dpr **2**（5056×2340）、shadows ✓、fog ✓、装饰物 **4** 个、可视格子 400、aa ✓；`medium` → dpr **1.5**（3792×1755）、shadows ✗、fog ✓、装饰物 **4**、格子 256；`low` → dpr **1**（2528×1170）、shadows ✗、fog ✗、装饰物 **0 个**、格子 160、aa ✗。三档 preset 逐项变化可见，装饰物从 4 归零证明 `decorations` 真被场景消费而不只是表里的数字 |
| 2026-12-08 | 6.1 帧率 | 本机 PASS / 集显待人工 | 同机连续 1.2s rAF 计帧（3D 探索场景，初始局部视野，非满图）：`high` **36fps**、`medium` **45fps**、`low` **56fps**，三档均 ≥30fps。**清单原判据"中档笔记本 + 探索满图 + 3 敌战斗"未满足**：本轮数据来自本机独显与局部视野，集显机器与满图 / 战斗两档仍需人工各测一次 |
| 2026-12-08 | 2.8 | PASS（分支判定）/ 待人工确认硬件 | 本机 `navigator.maxTouchPoints = 10`、`matchMedia('(pointer: coarse)').matches = false` → 命中 `maxTouchPoints > 0` 的触控分支，`.scene-hint` 实测为"单指拖拽转视角 · 双指捏合缩放 · 双指拖动平移 · 点击格子移动"，**不含**滚轮 / 右键字样；鼠标档文案由单测钉住不含"双指"。待人工：确认本机是否真有触摸屏（若为纯鼠标机却被上报可触摸，属 `detectCoarsePointer` 的判定口径需收窄） |
| 2026-12-08 | 5.7 首帧淡入 | 部分 PASS | 探索场景 `ready=true` 后 `getComputedStyle(canvas).opacity = 1`；淡入实现为 canvas 自身 `opacity:0 → 1` + `transition: opacity .28s`（两档场景各一处，容器不动）。**"加载瞬间不闪黑屏"是时序观感，仍需人工录像复核** |
| 2026-12-09 | 3.10 | FAIL（修复后复验 PASS） | **首次取证判 FAIL**：真机逐 rAF 采样 1 敌战斗，敌人 hp 归零后 **38ms** 单位连同头顶标签整体消失（store 侧 `enemies` 被 `endCombat` 的 `cleanup()` 清空），结算面板与单位消失**同帧**，`.stage-banner` 六秒内零次出现 —— "先播倒地再消失"与"演出后 0.8s 切面板"两条子判据都不成立。根因三条：`store.ts` 在 `emit(COMBAT_END)` 同一批就 `cleanup()`（渲染层是纯投影，没有播放窗口）；`ProceduralModel` **完全不消费 `alive`**（倒地从未实现）；面板 `v-if="combatStore.combatResult"` 与结果同步置位。**修复**（不动 `src/modules/combat/**`，只改渲染层与展示时机）：`useCombatStage3D` 加收尾保留窗 `STAGE_END_HOLD_MS=1100` + 倒地映射 `fallTransform`（绕 X 轴 -1.45rad / 下沉 -0.25 / 缩小 12%，**不用材质 opacity** —— 材质跨实例共享引用，淡出会把同类单位全淡掉）+ 冻结快照按 `combatResult` 归一化死亡态（避免冻到击杀前的陈旧血条）+ `armed` 一次性闩锁；`ProceduralModel` 新增 `rotationX`；面板延迟 `RESULT_OVERLAY_DELAY_MS=800` 挂在 `COMBAT_RESULT_FINALIZED` 上。<br>**复验**：`views` 侧时间线 → hp 归零 → `rotationX` 由 -0.14 单调推到 -1.38（easeOut，500ms）→ store 清空后单位仍在场 → 面板在 **840ms** 出现 → **1670ms** 到期放行且此后 3.5 秒内不再闪现（闩锁修掉了我第一轮发现的"尸体每 1.1 秒闪现"）。截图肉眼复核：远古守护者（h1.8）与半人马可汗（h2.3）**倒地肉眼可辨**（躯干横躺，与站姿截然不同）。<br>**保留意见**：矮怪（狗头人 hp20、蛙人）倒地后在画面上几乎只剩标签 —— 那是"矮怪在 3D 舞台本来就只占约 11% 屏高"的既有议题（清单 2.1 / 2.2 范畴），不是本次修复引入；`.stage-banner` 只服务 Boss 登场与阶段转换、不服务胜负，胜负演出由倒地 + 动画导演的 victory / defeat 指令承担 |
| 2026-12-09 | 6.1 帧率（探索满图 + 3 敌战斗） | 本机 PASS / 集显待人工 | **先核实"3 敌"是否真可达**：产品内四个开战入口全部只传一个敌人（`useGameActions.handleBattleTriggered` → `createEnemy` 单敌 → `startCombat([enemy])`；控制台 `spawn` 同口径；联机 `hostRuntime` 传 `[avatar]`），真正的多敌路径是 **Boss 召唤机制**（`config_bosses` 的 `summon_minions` → `useBossMechanics.spawnMinions`，存活数受 `MAX_ALIVE_BOSS_SUMMONS` 钳制）。真机走真实入口验证：`spawn boss_murloc_chieftain` → 打到 hp 33/110（低于 0.4 阶段阈值）→ `skipTurn` 推进 1 回合即落两只 `origin:'summon'` 蛙人，`enemies.length = 3`（蛙人酋长 + 2 蛙人）、舞台 `views` 4 条 —— **3 敌战斗在当前构建真实可达，非注入**。帧率（连续 1.2~1.5s rAF 计帧，`visibilityState=visible`）：探索满图（`revealall` 摊满地图、装饰物 78）`high` **54.8fps**（canvas 5056×2340）/ `medium` **75.6**（3792×1755）/ `low` **115.5**（2528×1170、装饰物 0、可视格子 160）；真实 3 敌战斗 `high` **48.7 / 49.4**（两次采样，1340×596）/ `medium` **67.5 / 67.0**（1005×447）/ `low` **88.8**（670×298）；另用 `startCombat([boss_centaur_khan, mob_defias, mob_gnoll])` 注入一组混合高度 3 敌复测得 `high 46.2 / medium 49~63.4 / low 72.5`。六组数字全部 ≥30fps，`high` 档也远未打满 vsync 75Hz ⇒ 本机有余量。**仍待人工**：集显笔记本按同样两档场景各测一次 |
| 2026-12-09 | 4.2 已穿戴挂件 | **FAIL（渲染层未接线，非偶发）** | 走**真实 UI**（背包点物品 → 详情面板「装备」，不是 store 直调）分别穿戴 橡木法杖（`oak_staff`→weapon1）、皮盔（`leather_cap`→helm），与空手基线对照：预览窗 578×220 / canvas 867×330，非背景像素 **12467px / 4.36%**（空手）、**10431px / 3.65%**（皮盔）、**10137px / 3.54%**（法杖），包围盒宽度始终 **70~87px**（≈躯干宽度），手持位与头顶**没有任何新增体块**；三张截图（`42_before.jpg` / `42_helm.jpg` / `42_staff.jpg`）肉眼复核与空手无差。根因静态即成立：`resolveCharacterModel` 产出的 `CharacterModelBundle` 里 `weapon` / `offhand` / `helm` 三件**渲染层无人消费** —— `characterPreviewEntry()` 只取 `.body`（`useModelPreview.ts` 第 88 行）、战斗舞台的 `resolveCharacterEntry()` 也只取 `.body`（`useCombatStage.ts` 第 414 行），而 `ProceduralModel` 的 props 只有单个 `entry`，没有挂件挂载点 ⇒ 登记表里的 `equip:weapon1:*` 等挂件条目从来没进过画面。预览窗与战斗舞台同一条根因。**待改造**（挂件挂载点 + 两个宿主改传整个 bundle + 纯函数侧单测）后重测 |
| 2026-12-09 | 5.7 首帧淡入（时序侧） | PASS（客观判据）/ 观感待人工 | 用「2D→3D 重挂载」复现首帧瞬间（比刷新页面更早抓到挂载点），逐 rAF 采样 canvas 计算样式：探索场景 t = 203 / 324 / 587ms 三段 `opacity` 恒为 **0**、`is-ready` 到 **t=587** 才挂上，随后 0 → 0.9967 → 1（t=805，跨度 ≈218ms，与 `transition: opacity .28s` 吻合）；战斗舞台给出 12 点完整单调轨迹 **0 → 0.016 → 0.126 → 0.448 → 0.565 → 0.778 → 0.919 → 0.968 → 0.993 → 1**（跨度 312ms）。两处 canvas 自身背景均为 `rgba(0,0,0,0)`，容器底色 `rgb(16,16,26)`（探索）/ `rgb(13,13,22)`（战斗），与弹窗底色同族**而非纯黑** ⇒ 淡入期间露出的是容器底色，"不透明黑帧一闪"在客观上不成立。**仍属人工**：肉眼是否察觉到一次跳变 |
| 2026-12-09 | 4.2 已穿戴挂件（缺陷修复后复验） | PASS（像素级 A/B）/ 观感待人工 | **修复**：渲染层补上"谁消费挂件"这一环 —— ① 人形挂点表补 `shield`（与 `weapon` 镜像的另一侧手掌）；② 新增纯函数 `characterEquipAttachments(bundle)` 把 `weapon`/`offhand`/`helm` 映射到 `weapon`/`shield`/`helm` 挂点（空槽不进清单，不给 `[]` 占位）；③ `ProceduralModel` 新增 `attachments` prop，按挂点名 `findSocket` 把 `acquire` 来的挂件副本 `socket.add()` 挂进本体树（本体没有该挂点 ⇒ 跳过这一件，宁可少画也不塞在脚边），随本体 `scale` / `rotationY` / `rotationX` 一起变换；④ `ModelViewer` 透传 `attachments`、`CharacterOverview` 经 `characterPreviewAttachments` 产出；⑤ 顺带把战斗舞台也接上（`useCombatStage3D` 从 `equipmentStore` 取已穿戴三槽填进快照的 `player.equipment`，站位层随单位产出 `attachments`），此前舞台上的玩家永远是素体。<br>**复验（同一份取数路径的 A/B，rAF 内 `readPixels`）**：角色预览窗 未穿戴 `fg 12513`、包围盒 `87×220` → 穿上 橡木法杖 + 皮盔 `fg 13536`、包围盒 `100×255`（头顶高出 35px、横向加宽 13px）；战斗舞台 素体 `fg 9313` / `704×155` → 穿上 `fg 9951` / `704×176` → **卸回素体恰好回到 `9313` / `704×155`**（"换装出现、卸装消失"两个方向都成立）。<br>**取证方式与边界**：穿戴这一步走的是真实背包 UI（点物品 →「装备」，已证 `equipment.weapon1 = oak_staff` 确实置位），但因**同一天发现的存档层回滚缺陷**（见下一行）会把刚穿的装备在 1~2 秒内清回背包，为了拿到稳定帧做 A/B，像素对照期间的穿戴值直接写在 `equipmentStore.equipment` 上 —— 渲染层读的就是这个字段，与真实穿戴落点同一处，不影响本条判据成立。盾（`weapon2`）本轮未在真机复现：`CLASS_VISUALS.warlock.offhand = false`，测试角色不带副手，改由单测钉住"盾只给带副手的职业出条目"。**仍属人工**：挂件的观感（大小 / 是否穿模 / 手持角度）—— 截图本轮不可用（浏览器标签页在后台，`browser_take_screenshot` 报 offscreen），需把窗口切到前台再复核 |
| 2026-12-09 | 附带发现（非 3D 范围）：穿戴落库失败即回滚 | FAIL（待立项） | 做 4.2 时用真实 UI 连穿两件复现：**第二件穿戴成功后前一件被清空并退回背包**，界面弹「装备失败（进度未能保存），已回滚，请重试」，`equipmentStore.persistError` = `Failed to execute 'put' on 'IDBObjectStore': [object Array] could not be cloned. DataCloneError`（并伴随 `[toRawData] structuredClone 失败，回退到 JSON 序列化` 警告）。链路清楚：`useEquipmentOps.equipItem` 末尾 `await persist()` 抛错 → 命中"进度未能保存"回滚分支 → `equipment.value[slot] = null` + 物品回包 ⇒ **穿戴只在内存里成立，刷新必丢**。疑似 `equipment` 状态里的 Vue 响应式 Proxy 数组被直接交给 IDB，而 `toRawData` 的 JSON 回退没覆盖到嵌套数组。属存档层缺陷，与 3D 改造无关，待用户决定是否立项 |
| 2026-12-09 | 附带发现（非 3D 范围）：穿戴落库失败即回滚（修复后复验） | PASS（真机端到端） | **根因不是** 上一行猜测的"`toRawData` 的 JSON 回退没覆盖嵌套数组"，而是这两条写库通路**根本没走** `toRawData`：`src/modules/equipment/db.ts` 的 `saveEquipment` / `saveEquipmentTemplate` 是 `gameDb.xxx.put()` 的 **Dexie 直调**，不像其余表那样经 `BaseDbService.save`（那条自带 `toRawData`）。于是 Store 传下来的 `appliedSetBonuses.value`（reactive 数组）与装备模板的 `slots` / `occupies` / `effects` / `capabilities` 代理数组被直传 IndexedDB ⇒ `DataCloneError: [object Array] could not be cloned` ⇒ 被 `equipItem` 末尾的 `await persist()` 捕获 ⇒ 走"进度未能保存"回滚分支（穿戴只在内存里成立）。<br>**修复**：两处 `put()` 的实参套上 `toRawData`，与其余 db service 同一口径（不新增第二套清洗逻辑）。<br>**回归测试**：`test/modules/equipment/db.test.ts` +3 条（35 passed）。判据不看"有没有抛错"—— fake-indexeddb 对 Proxy 比浏览器宽容，据此判会自欺；改为 `vi.spyOn(db.char_equipment, 'put')` + `isReactive()` **直接查交给 Dexie 的实参**（`appliedSetBonuses` / `equipment` / 模板的 `slots` / `occupies` / `capabilities` 都必须是 `isReactive === false`），另有一条钉住**清洗不等于丢字段**（reactive 快照落库后 `getAppliedSetBonuses` 等值读回）。<br>**变异验证**：`git stash push -- src/modules/equipment/db.ts` → **恰好这 3 条新用例 FAIL**（3 failed / 32 passed），`stash pop` 后回到 35 passed ⇒ 守卫不空转。<br>**真机端到端复验（真实背包 UI，不是 store 直调）**：连穿 橡木法杖（`oak_staff`→weapon1）+ 皮盔（`leather_cap`→helm）→ 两件**同时**在 `equipment` 里、`persistError = null`、**无**「装备失败（进度未能保存）」toast（只有「已装备 橡木法杖 到 主手」/「已装备 皮盔 到 头部」）；`browser_navigate` 重载后两件**仍在**且背包里不再有它们 ⇒ 真落库；直读 IndexedDB `wow_dnd_game_v1.char_equipment` 原始记录：字段齐全 `characterId / equipment / updatedAt / appliedSetBonuses`，`appliedSetBonuses` 以**普通数组** `[]` 落库（不再是代理）。<br>**取证边界（如实记录）**：真机这次落库的 `appliedSetBonuses` 是**空数组代理** —— 测试角色是 Lv2 术士，凑不出套装件（仓库里唯一可得的 `warrior_t1` 需 Lv8，控制台 `item` 命令在控制台未初始化时也未注册），**非空**套装加成的代理剥离由单测第 2 条钉住。另：`toRawData` 在收到 Proxy 时走的是 JSON 回退分支（`structuredClone` 不认 Proxy，会 warn 一句），与其余表的既有行为一致，本轮未改动 |
| 2026-12-09 | 模型质感批次（用户反馈"模型太粗糙、风格不统一，尤其商店的模型"） | PASS（真机 A/B + 截图 + 守卫） | **先澄清取证对象**：`ShopPopup` 全程只用 2D 图标（全仓 31 个 3D 挂载点里没有它），用户看到的"商店模型"是**探索场景里的摊位道具**（`CellType='shop'` → `parts.ts` 的 `shop_stall`）；另核实到 `wall` / `rock` 两条配方**根本不进画面**（墙体由 `sceneObjects` 的 `InstancedMesh` + `createWallGeometry()` 的单个盒子几何画出，`rock` 只挂在 `invisible` 的 `empty` 上）⇒ 探索场景真正渲染的道具只有八个。<br>**摊位重写**：旧配方 9 件 / 3 基元 / **0 金属**，真机截图复核是"一副球门"（两根柱 + 一块平板顶，无篷无货无招牌，且与路牌格**同 palette**）。现按十组结构装配到 43 件 / 6 基元 / 5 金属 / 3 自发光。<br>**真机才暴露的问题（静态改配方看不出来）**：第一版把货物放在柜台正上方、招牌挂在篷下，**主相机约 26° 俯角下被篷面（前缘 z≈0.5）整个遮住** —— 件件都在配方里、落到画面里等于没画。改为货物摊到篷前缘之外（z ≥ 0.55）、招牌立到篷顶之上（`height` 1.9 → 2.0）。<br>**真机 A/B（同一浏览器会话、相机缓动收敛后取数，两轮机位实测同为 `7.1 / 11.15 / 7.1`；中心 386×386 设备像素窗，rAF 内 `readPixels`）**：`fg 99068 → 100869`、覆盖率 `66.49% → 67.70%`、**色桶（3bit 量化）32 → 39**、**亮像素（R+G+B>500）0 → 455**、**金色发光像素（R≥200∧G≥160∧B≤150）0 → 75**。最有说服力的是后两条：**改前整个窗口里没有一个亮点**，摊位改进后有了金属反光与发光招牌这个视觉锚点。截图肉眼复核：`31_shop_before.jpg`（球门）→ `31_shop_v2.jpg`（条纹篷 + 顶牌 + 前摊货物）。<br>**陷阱重写**（真机上第二刺眼项："一块灰盘插六根等长白锥"＝一地白米粒；且铁器 0 金属）：现 15 件 = 铁底盘 + 内嵌触发板 + 两半夹臂 + 八齿交错长短 + 警讯宝石 + 铆钉，齿与夹臂 `metalness 0.8`，调色板补 `emissive` 槽（旧调色板没有 emissive，配方写了 `emissiveIntensity` 也不亮）。截图复核已从白米粒变成可辨的圆形捕兽夹。<br>**守卫**：新增 `test/components/three/styleConsistency.test.ts` 5 条（八个可见道具的部件 / 基元水位线、摊位专项四项含篷顶高度、陷阱金属件不得为零、道具两两不得同「原型+调色板」、商店与路牌必须分色）。**变异验证**：`git stash` 摘掉配方改动 → **恰好摊位 / 陷阱 / 分色这 3 条失败**，两条水位线守卫正确地不受影响 ⇒ 守卫不是空转。<br>**如实记录的代价**：满图 + 高画质（dpr 2、5056×2340）道具网格 **373 → 535 个**，中位帧率 **44.1 → 37.9fps**（三采样 43.2/44.8/44.1 vs 38.3/37.9/37.8），仍满足清单 ≥30fps 预算；若集显机器实测不达标，首选杠杆是关闭道具投影或合并齿几何，而不是把模型改回去。<br>**仍属人工 / 未处理**：画面整体偏暗（物件对比度低，根在 `stylePresets` 的光照与 `AreaTheme` 配色，不属配方问题，已单列 TODO）；其余六个道具仍停在 4 件 / 2 基元的水位线；`slime` 仅 4 件 / 1 基元；摊位在该尺度仍偏小（清单 2.1 / 2.2 议题） |
| 2026-12-09 | 模型质感批次（第二批：其余六个格子道具） | PASS（真机逐格同机位取证 + 守卫上调 + 变异验证） | 对象仍是**探索场景真正渲染的八个道具**（墙体 / 岩石配方不进画面，见上一行）。六个配方全部重写：`chest` 4→7（前后双金属箍 + 底台 + 锁孔微光）、`shrine` 4→9（台阶 + 柱 + 供台 + 尖顶盖 + 两侧幡 + 供品）、`crystal` 4→6（碎石台 + 悬浮碎片 + 符文环）、`signpost` 4→11（土堆 + 双指向牌 + 横担 + 吊牌 + 铆钉）、`portal` 4→14（双柱 + 双环 + 门体 + 漩涡核心 + 上升焰 + 拱石 + 浮石 + 地脉）、`campfire` 12→17（灰烬盘 + 火星 + 烤架 + 原木）。<br>**易混对专项**：神龛与 Boss 门曾同为紫色系（`#8a7ad2` / `#8a3ad2`）的"深色立柱 + 亮顶"，真机要靠猜。现按**轮廓 + 色相双重区分**：神龛 = 青石 + 暖金灯火的实心塔（尖顶盖 + 两侧幡），Boss 门 = 邪紫的空心门（双柱 + 竖环 + 门体平面）。<br>**真机取证方法（可复现）**：`revealAllCells` 摊满地图 → 逐个把玩家落到该格（相机自然跟随）→ **等相机缓动收敛**（连续 3 次采样位移 < 0.01 才取数，否则两轮机位不同、数字不可比）→ rAF 内对中心 386×386 设备像素窗 `readPixels`。色桶数六个**全部上升**：宝箱 `61→75`、神龛 `66→75`、水晶 `54→67`、路牌 `66→78`、传送门 `72→108`、篝火 `67→78`；亮像素宝箱 `617→1053`、神龛 `2321→3137`、水晶 `4882→5547`、篝火 `2299→2557`。<br>**两处负面数据（不藏）**：① 路牌亮像素 `4438→3962`、传送门首版 `4944→3816` —— 新增深色结构件遮住亮点、门体半透明叠加把最亮区压暗。传送门已修（门体 `opacity 0.6→0.8`、漩涡核心 `0.55→0.75`、发光强度上调），复测 `4944→11765`；路牌的降幅是可接受代价（色桶 +12、金色像素 +8%），**未回滚**。② 陷阱齿 8→6 后亮像素 `2073→1336`（金属齿变少），色桶仍 `64→68`。<br>**肉眼层面的诚实结论**：截图复核 —— 陷阱（圆形捕兽夹带齿环）、神龛（青石塔 + 金顶）、篝火（成营地）、传送门（发光的门）**肉眼可辨**；宝箱的箍条、水晶的符文环与悬浮件在该尺度下**几乎不可辨**，改善只体现在可量化维度；画面整体仍偏暗（另列一轮）。<br>**帧率账**：满图 + 高画质道具网格 `535 → 724`（中位 34.6fps）→ 视觉无损回收（陷阱齿 8→6；一张图 16 个陷阱、每个都进阴影 pass）→ `692` 个 / 中位 **37.1fps**（四采样 36.6/37.4/37.1/37.5，与本轮开工前 38.5 基本持平）。守卫已给高频格子（怪物 / 宝箱，一张图 20 多个实例）**封顶 10 件**。**集显风险明显上升**，实测 <30fps 时的回退顺序：①低档（已关阴影）②陷阱齿 6→4 ③宝箱双箍改单箍 —— **不得删回可读性结构件**。<br>**守卫上调**：水位 部件 `≥4 → ≥6`、基元 `≥2 → ≥3`，新增「每个道具至少一个视觉锚点（金属或自发光）」「高频格子件数封顶」「宝箱必须有箍与锁孔微光」「水晶必须有悬浮件」「路牌必须有两块以上指向牌」「神龛 / 传送门双重可分（原型 + 调色板 + 尖顶锥 / 门体平面 + 高度差 ≥0.6）」，共 11 条。 |
| 2026-12-09 | 画面整体偏暗（探索场景光照 / 曝光，用户反馈"模型太粗糙"的另一半成因） | PASS（真机同帧 A/B + 截图 + 守卫 + 变异验证） | **量化确认"暗"是事实而非观感**：赤岩谷（wasteland）满图、高画质、地图居中构图下，整帧均值亮度 **32.30 / 255**、p50 = 27（正好是 clear color `#241a10` 的亮度，即一半以上屏幕是空底）、**p90 只有 35**、非背景像素 **8.25%**、色桶 107；把 `.scene-vignette` 那层 CSS 暗角按 `opacity` 合成进去（`readPixels` 读不到 DOM 覆盖层，只看 canvas 会高估）后只有 **30.55**。<br>**取证方法（本轮改法，比 rAF 更硬）**：浏览器标签页在后台时 rAF 被节流到约 2fps（实测 1.4s 只有 2 帧），`browser_take_screenshot` 直接挂死（408s 后失败），于是改成**手动渲染 + 同任务 `readPixels`**：从 `TresCanvas.exposed.context.renderer.instance` 取到 `WebGLRenderer`，每档配置先 `renderer.render(scene, camera)` 再**同一 JS 任务内** `readPixels`（不依赖 `preserveDrawingBuffer`、也不受 rAF 节流影响），机位由脚本显式给定 ⇒ 两档之间像素级严格可比。截图走 canvas→离屏 2D→`toDataURL`→POST 到本地落盘服务，再把 CSS 暗角层按同样的 `radial-gradient(ellipse at center, transparent 45%, #000 130%)` 画进离屏画布，量到的是**用户真正看到的那一帧**。<br>**扫参结论（同帧逐档扫，非拍脑袋）**：以 wasteland 为基准扫了曝光 / 三盏光 / 色调映射 / 雾 / 底色五类杠杆。**保留 ACES 电影级色调映射**（换成线性或 Neutral 虽然亮度接近，但金色发光像素从 3403 崩到 245~624，色彩被冲灰）；**不动背景色**（把 clear color 抬亮只是把 p50 从 27 抬到 34，覆盖率一点没涨，等于把底色和物件一起糊回去）；**不动暗角**（`AreaTheme.vignette` 是 2D / 3D 共用单源，且本图里暗角只吃掉 1.75 亮度，不在关键路径上）。最终取 **环境光 0.85→1.5、主平行光 1.7→2.8、半球光 0.35→0.7（原先硬编码在模板里，preset 管不到）、曝光 1.0→1.5（`toneMappingExposure` 此前根本没人传，一直是默认值 1）**；再往上一档（光量 ×1.8 + 曝光 1.7）截图上墙面的受光面 / 背光面开始被冲平，退回。<br>**同帧 A/B（高画质 dpr2 / 5056×2340 / 同机位 / 同帧）**：全画幅均值亮度 `32.30 → 44.34`（+37.3%）、p90 `35 → 77`（+120%）、p95 `47 → 99`、亮像素（亮度>100）`27267 → 63664`（+133%）、**非背景覆盖率 `8.25% → 28.06%`（×3.4）**、色桶 `107 → 130`；中心 386×386 窗均值 `43.80 → 86.33`（+97%）、色桶 `51 → 70`；含暗角合成均值 `30.55 → 42.59`（+39.4%）。过曝占比 `0.124% → 0.154%`，**没有过曝**。<br>**帧率代价**：高画质满图 707 个网格 / 1058 次 draw call（含阴影 pass）下，单帧渲染耗时 `7.74ms → 7.79ms`，即 **+0.05ms／等于没有**（光照不动几何与片元量，此前 37.1fps 的中位帧率不受影响）。注意这是"连续渲染吞吐"口径（后台标签页量不了真 rAF 帧率），不是 6.1 的帧率结论本身。<br>**顺带揪出并修掉的死配置**：`SceneEnvironment.fogDensity` 给 11 个主题都写了指数雾密度，但渲染层挂的是 `<TresFog>`（**线性**雾，参数是 color/near/far）—— `density` 从来没被读过一次，改它画面纹丝不动还会让人以为调过了；实测 fog 实际是 `near 18 / far 64`，而可见地图半径不到 18，**等于全程没雾**。现删除 `fogDensity`，改导出 `SCENE_FOG_NEAR = 18` / `SCENE_FOG_FAR = 64` 两个常量并由模板接走，画面行为不变。<br>**其余 10 个主题按同一倍率平移**，保住原有明暗次序（corrupt 3.40 / hive 3.55 仍是最暗两档、plains 4.90 / wasteland 5.00 最亮），腐化区靠曝光 1.6 而不是靠"更黑"维持压迫感。<br>**守卫**：`test/components/three/registry/stylePresets.test.ts` 由 8 条扩到 **17 条** —— 新增「光照水位下限（环境光 ≥1.0、主平行光 ≥1.8、半球光 ≥0.45、曝光 ≥1.3、总光量 ≥3.2）」「主平行光必须强于环境光（否则丢立体感）」「明暗次序：corrupt/hive 最暗、plains/wasteland 最亮」「背景色钉死不得变亮（要改配色先重跑亮度取证）」，以及**死配置守卫**：预设表不得再出现 `fogDensity`，且 `SceneEnvironment` 的每个字段（除显式豁免的诊断字段 `theme`）都必须在渲染层源码里被真正读到 —— 后者是本轮教训的制度化，"配了没人接"从此会被 CI 抓住。<br>**变异验证**：把 wasteland 环境光改回 0.85 → **恰好 2 条失败**（下限条 + 明暗次序条）；摘掉模板里的 `:tone-mapping-exposure` 绑定 → **恰好 2 条失败**（字段消费条 + 模板接线条）；复原后 17 条全绿 ⇒ 守卫不空转。<br>**仍待人工**：暗角与整体观感的主观评价（本轮截图为离线合成帧，非真实前台截图）；其余 10 个主题的真机亮度只做了同倍率推算，未逐主题重新取证 |
| — | 2.7 / 2.9 / 5.3 真手指手感 / 4.2 挂件观感 / 4.5 产物侧 / 5.5 / 5.6 弱网时机 / 5.7 观感 / 6.1 集显 / 6.2 观感 | 待执行 | 必须真机手测：真实手指的跟手与点按手感、弱网下占位出现时机（5.5 / 5.6）、加载瞬间是否闪黑屏的**观感**（5.7，客观判据已过）、集显笔记本帧率（6.1，满图与 3 敌战斗两档本机已过）、低画质档的观感（6.2）；4.2 的像素级 A/B 已过，剩"挂件大小 / 穿模 / 手持角度"的肉眼观感复核（需把浏览器标签页切到前台才截得到图）。自动化只能覆盖到合成事件、相机矩阵、preset 数值、像素统计与计算样式这一层 |

> 记法：每轮执行后在本表**追加**一行（不要覆盖历史），并注明是哪一轮、改了哪几处（引用设计稿 LQ 编号）。
> FAIL 项按 `fix_rule` 的流程走：先补一条能钉住该缺陷的单测（纯函数侧），再改实现，再复测。
