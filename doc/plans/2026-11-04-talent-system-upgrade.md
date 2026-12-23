# 天赋系统升级方案

> 制定日期：2026-11-04
> 范围：`src/modules/character/talents/**`、`src/data/config_class_talents.ts`、天赋消费方（combatContext / useSkillCasting / usePlayerAction / usePlayerSkill / usePlayerItem）、`TalentsPanel.vue`、`data/validate.ts`
> 状态：待评审。本方案为分阶段路线图（roadmap）；每个阶段开工前另行编写含完整代码的细步实施计划。

**目标：** 将天赋系统从"千篇一律的数值堆叠"升级为有决策深度的构筑系统——伤害加成按类型生效、机制型天赋改变玩法、UI 可解释收益、配置可治理不伤档。

**架构：** 保持现有分层（types → config_class_talents 静态数据 → service 纯函数 → store 状态 → 消费方桥接）。新机制优先复用已有管线：伤害管线的 damageType 分流、usePassiveSkills 的 stat_modifier/条件评估、combat/effects 效果系统，不平行造轮子。

**技术栈：** Vue 3 + Pinia + TypeScript + Vitest。

---

## 一、现状检查结论

### 1.1 架构现状（合理，保留）

- 分层清晰：[types.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/types.ts)（可辨识联合效果类型）→ [config_class_talents.ts](file:///d:/openSource/wow_dnd/src/data/config_class_talents.ts)（13 职业 × 18 节点静态数据，落 DB `config_class_talents` 表，[initializer.ts:456](file:///d:/openSource/wow_dnd/src/modules/data/initializer.ts#L456)）→ [service.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/service.ts)（可学习性校验/效果聚合纯函数）→ [store.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts)（状态 + stat_bonus delta 施加，P9-006）→ 消费方（[combatContext.ts:294-299](file:///d:/openSource/wow_dnd/src/modules/combat/combatContext.ts#L294-L299)、[useSkillCasting.ts:116-128](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillCasting.ts#L116-L128)、[combat/store.ts:392](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L392)）。
- 校验闭环：[validate.ts:329-392](file:///d:/openSource/wow_dnd/src/data/validate.ts#L329-L392) 结构校验 + store.initialize 存档等级钳制（P11-108）。
- 解耦良好：`unlock_pet` 经回调注入（P3-172）避免 talents → combat/pets 循环依赖。
- 测试覆盖较全：[service.test.ts](file:///d:/openSource/wow_dnd/test/character/talents/service.test.ts)、[store.test.ts](file:///d:/openSource/wow_dnd/test/character/talents/store.test.ts)。

### 1.2 问题清单（按优先级）

| # | 优先级 | 问题 | 位置 | 影响 |
|---|--------|------|------|------|
| 1 | P0 | 效果维度单薄、全职业同质化：290 个效果中 `damage_multiplier` 119 + `stat_bonus` 99 + `damage_reduction` 39 ≈ 88%，`skill_enhance`/`crit_bonus`/`special` 均为 0 处；13 棵树清一色 6 行 × 3 列、行 1-5 maxRank 2 / 行 6 maxRank 1 的纯数值堆叠 | [config_class_talents.ts](file:///d:/openSource/wow_dnd/src/data/config_class_talents.ts) 全文 | 职业构筑只有数值差异、没有机制差异，加点决策退化为"哪个数字大" |
| 2 | P0 | `damage_multiplier` 语义与描述不符：配置描述写"物理伤害提升"，实际普攻、全部技能伤害（物理/魔法）、道具伤害甚至治疗都吃同一乘区 | [usePlayerAction.ts:230-233](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerAction.ts#L230-L233)、[usePlayerSkill.ts:289-292](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerSkill.ts#L289-L292)、[usePlayerSkill.ts:628-631](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerSkill.ts#L628-L631)（P4-017 治疗也乘）、[usePlayerItem.ts:142-143](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePlayerItem.ts#L142-L143) | 无法设计"火系/冰系专精"类天赋；"物理伤害提升"放大治疗，数值失真 |
| 3 | P0 | 与技能/被动系统联动弱：`skill_enhance` 消费逻辑存在但配置 0 处使用（永远空转）；无冷却缩减/资源消耗减免/触发（proc）/主动技能解锁等机制型效果；`usePassiveSkills` 的 stat_modifier（crit_chance / crit_damage_multiplier / target_hp 条件）已接入伤害管线（P3-146），天赋未复用这套机制 | [useSkillCasting.ts:116-122](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillCasting.ts#L116-L122)、[usePassiveSkills.ts:462](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePassiveSkills.ts#L462)、[pipeline.ts:18](file:///d:/openSource/wow_dnd/src/modules/combat/effects/pipeline.ts#L18) | 天赋改不了玩法节奏，只能加减数字 |
| 4 | P1 | 死效果类型：`crit_bonus`（配置 0 处）、`special`（配置 0 处且无任何消费方，聚合进 `specialEffects` 后无人读取） | [types.ts:41-50](file:///d:/openSource/wow_dnd/src/modules/character/talents/types.ts#L41-L50)、[service.ts:273-278](file:///d:/openSource/wow_dnd/src/modules/character/talents/service.ts#L273-L278) | `TalentEffectSummary.specialEffects/critBonus` 是死代码，误导配置者 |
| 5 | P1 | UI 信息量低：详情只显示静态 description，无当前/下一级数值、无本构筑效果总览、无锁定原因解释（缺几点/缺什么前置）、无推荐加点/方案预设；左键直接学习无预览 | [TalentsPanel.vue:63-90](file:///d:/openSource/wow_dnd/src/components/popup/panels/TalentsPanel.vue#L63-L90) | 玩家无法评估加点收益，构筑决策靠猜 |
| 6 | P1 | 洗点零成本：`resetAllAllocations` 免费任意重置，注释自认"实际游戏中可能需要消耗道具或金币，此处仅实现纯逻辑" | [store.ts:390-402](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L390-L402) | 加点决策无重量，随时重置消灭构筑差异 |
| 7 | P2 | 天赋 UI 双份死代码：`TalentPopup.vue`（15KB）已被 `TalentsPanel.vue` 取代，src 内无任何引用（仅 `test/components/popup/TalentPopup.test.ts`） | [TalentPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/TalentPopup.vue) | 双份维护，改动易漏一处 |
| 8 | P2 | 点数曲线与解锁规则缺标定：10 级起每级 2 点、20 级封顶 22 点；单列点满 11 点、全树满级 33 点；`rowUnlockRequirements [0,3,6,9,12,15]` 是全树累计口径，`requires` 又限同列链式（行 4-5 允许跨列），两套规则混用且无文档化口径 | [types.ts:244-253](file:///d:/openSource/wow_dnd/src/modules/character/talents/types.ts#L244-L253)、[service.ts:72-81](file:///d:/openSource/wow_dnd/src/modules/character/talents/service.ts#L72-L81) | 玩家无从理解解锁逻辑；22 点的分布策略缺乏引导 |
| 9 | P2 | 配置变更无迁移机制：存档天赋等级越界仅钳制 + warn，天赋删除/改名/树重构时点数被直接回收，无洗点补偿、无配置版本号 | [store.ts:151-178](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L151-L178) | 每次调平衡都可能伤档，改动投鼠忌器 |
| 10 | P3 | 无长线目标：无天赋成就/解锁奖励，无构筑分享（导入导出） | — | 满级后天赋系统无留存价值 |

---

## 二、升级目标与设计原则

1. **先机制差异化，再数值平衡，最后 UI/养成**：每个阶段独立可玩、可测试。
2. **复用现有管线**：伤害类型走 `processDamagePipeline` 的 damageType 通道；暴击/条件效果并入 `usePassiveSkills` 的 stat_modifier 通道；触发效果复用 combat/effects，不造新轮子。
3. **保持分层**：service.ts 纯函数不接触 store；带副作用的消费逻辑放消费方；配置驱动（`config_class_talents` + DB）。
4. **兼容旧存档**：`TalentAllocation = Record<string, number>` 结构不动，新效果只增不改语义；配置变更走版本化迁移（T4-1）。
5. **与职业强关联**：天赋机制体现职业定位（战士斩杀、法师元素专精、猎人宠物协同），与宠物方案 P1-1"职业强关联"同一思路；`hunter_beast`/`warlock_demon` 的 `petDamageMultiplier` 独立口径保持不变。
6. **描述即契约**：天赋描述与实际生效口径严格一致（修复问题 #2 的"物理伤害提升"实为全类型）。

---

## 三、分阶段路线图

### 阶段 T0：清债与基线（结构，先做）

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| T0-1 删除天赋 UI 死代码 | 确认 src 无引用后删除 `TalentPopup.vue`，必要用例迁移到 TalentsPanel 测试，删除 `test/components/popup/TalentPopup.test.ts`；`talentLayout.ts` 保留 | [TalentPopup.vue](file:///d:/openSource/wow_dnd/src/components/popup/TalentPopup.vue)、`test/components/popup/TalentPopup.test.ts` |
| T0-2 死效果类型处置 | 删除 `special`（联合类型、`accumulateEffect` 分支、`TalentEffectSummary.specialEffects`、store 兜底字段）；`crit_bonus` 不删，改为 T1-2 复活为 crit 通道（过渡期在 types.ts 标注废弃） | [types.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/types.ts)、[service.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/service.ts)、[store.ts](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts) |
| T0-3 `skill_enhance` 落地 | 13 职业树各补 1-2 个 `skill_enhance` 节点（与 T2-2 重平衡合并做），消费逻辑 [useSkillCasting.ts:116](file:///d:/openSource/wow_dnd/src/modules/skill/composables/useSkillCasting.ts#L116) 不再空转 | [config_class_talents.ts](file:///d:/openSource/wow_dnd/src/data/config_class_talents.ts) |
| T0-4 测试补全 | 全量 `vitest` 通过；`special` 全库 grep 清零 | `test/character/talents/**` |

### 阶段 T1：效果管线升级（机制核心）

#### T1-1 伤害倍率按类型细分（对应问题 #2）

- **文件**：`talents/types.ts`、`talents/service.ts`、`combatContext.ts`、`usePlayerAction.ts`、`usePlayerSkill.ts`、`usePlayerItem.ts`、`usePetAction.ts`
- **要点**：
  - `damage_multiplier` 效果增加可选 `damageType?: DamageSchool`（physical/fire/frost/shadow/arcane/holy/nature，与伤害管线 damageType 对齐）；**缺省 = 全类型**，旧配置行为不变。
  - `TalentEffectSummary` 拆分乘区：`damageMultiplier`（全类型池）+ `damageMultipliersByType: Partial<Record<DamageSchool, number>>`；`combatContext.talent` 暴露 `getDamageMultiplier(type: DamageSchool)`。
  - 消费方按实际伤害类型取值；治疗改走 `healing_multiplier` 专乘区（移除 P4-017 让"物理伤害提升"放大治疗的行为）。
- **测试**：同一天赋对 physical 加成 10%、对 fire 技能 0%；无 damageType 的旧配置对全类型生效；治疗不再吃 damageMultiplier。
- **验收**：法师火系专精不影响冰系技能；描述与口径一致。

#### T1-2 天赋接入 stat_modifier 通道（对应问题 #3/#4）

- **文件**：`talents/service.ts`、`usePassiveSkills.ts`（或管线合并点）、`critCalc.ts`
- **要点**：`TalentEffectSummary` 新增 `statModifiers: Array<{ stat: string; value: number }>`（crit_chance / crit_damage_multiplier 等），与 `usePassiveSkills.getStatModifiers()` 合并后传入 `processDamagePipeline`/`rollPlayerCrit`；`crit_bonus` 复活为该通道的效果类型。
- **测试**：天赋 crit_chance 进入暴击判定；与被动 stat_modifier 叠加正确。
- **验收**：天赋可影响暴击率/暴击伤害，管线单一口径。

#### T1-3 新增机制型效果类型（对应问题 #3）

每个类型过四关：types 联合 → service 聚合 → validate.ts → 消费方。

| 效果类型 | 语义 | 消费方接入点 |
|----------|------|--------------|
| `cooldown_reduction` | 技能冷却 -X% | `useSkillCasting` 冷却计算 |
| `resource_cost_reduction` | MP/怒气/能量/集中值消耗 -X% | `useSkillCasting` 扣费、`usePetAction` 召唤/技能消耗 |
| `proc` | 触发：命中/受击/暴击时 X% 概率施加 effects 效果或附加伤害（target/turns 复用 `combat/effects`） | 伤害管线后置钩子 |
| `active_unlock` | 解锁主动技能（进入技能可用列表） | `skill` 模块技能列表 |
| `skill_enhance` | 已有类型，T0-3 补配置 | `useSkillCasting.ts:116` |

- **测试**：每类型数值生效且有边界（proc 概率钳制 0-1、减免钳制上限）。
- **验收**：至少一个新类型在实机构筑中产生可感知的玩法差异。

#### T1-4 效果描述数据化

- **要点**：`TalentEffect` 增加渲染数据（每级值 → "当前 X / 下一级 Y"），UI（T3-1）直接消费，替代手写静态 description 数字。
- **验收**：描述数字与实际值同源，配置改动不再产生文案漂移。

### 阶段 T2：构筑差异化与数值平衡（对应问题 #1/#8）

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| T2-1 关键天赋（key talent） | 每列 1-2 个改变玩法的节点，用 T1-3 效果实现。例：战士"斩杀"（目标低血增伤，复用被动 target_hp 条件）、法师"元素专精"（限定系别大幅增伤）、猎人"野兽协同"（宠物连携，联动 `petDamageMultiplier`）、牧师"救赎"（低血治疗增益） | [config_class_talents.ts](file:///d:/openSource/wow_dnd/src/data/config_class_talents.ts)、条件评估复用 [usePassiveSkills.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePassiveSkills.ts) |
| T2-2 13 职业树重平衡 | 效果分布目标：数值型 ≤60%、机制型 ≥40%；建立数值基线表（每点数的 DPS/EHP 预期增量），与技能等级、装备属性曲线对齐（与 TODO"装备掉落应符合角色等级"共用等级曲线基准） | [config_class_talents.ts](file:///d:/openSource/wow_dnd/src/data/config_class_talents.ts) |
| T2-3 点数与解锁规则标定 | `TALENT_POINT_RULES` 重定标：`rowUnlockRequirements` 与 22 点总量/单列 11 点匹配；requires 跨列规则文档化；若放宽树形态（当前 `tier: 1-6`、`col: 1-3` 与 UI 网格 `gridWidth/gridHeight` 硬编码 3×6），同步 [talentLayout.ts](file:///d:/openSource/wow_dnd/src/config/talentLayout.ts) 与 TalentsPanel 网格计算 | [types.ts:244-253](file:///d:/openSource/wow_dnd/src/modules/character/talents/types.ts#L244-L253)、[TalentsPanel.vue](file:///d:/openSource/wow_dnd/src/components/popup/panels/TalentsPanel.vue) |
| T2-4（可选）构筑槽 | 双天赋/多套 build 切换（存档扩展） | `character/types.ts`（CharacterDataStorage） |

### 阶段 T3：UI 与交互（对应问题 #5/#6）

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| T3-1 详情与总览增强 | 节点详情显示当前/下一级 delta（消费 T1-4 数据）；新增 build 效果总览面板（按属性/伤害乘区/减伤/资源/特殊分组展示 `effectSummary`）；锁定原因提示（缺 N 点/缺前置天赋 X/需第 N 层解锁） | [TalentsPanel.vue](file:///d:/openSource/wow_dnd/src/components/popup/panels/TalentsPanel.vue) |
| T3-2 推荐加点与预设 | 职业推荐 build 数据配置、一键应用（逐点校验点数与前置）、方案保存/读取随存档 | `config_class_talents`（或新配置表）、`talents/store.ts`、`character/db.ts` |
| T3-3 洗点成本 | 重置消耗金币（随等级递增），余额校验失败即拒绝；对齐经济产出（shop/exploration） | [store.ts:390-402](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L390-L402)、`shop` 模块 |
| T3-4（可选）分享与长线目标 | 构筑导入导出（方案码）；天赋成就/解锁奖励（外观/称号） | `talents/store.ts`、UI 新增 |

### 阶段 T4：配置治理与持久化（对应问题 #9）

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| T4-1 配置版本化迁移 | `config_class_talents` 增加数据版本号 + 天赋 ID 映射表（改名/删除映射到新 ID 或按点数退还金币），替代静默钳制；迁移日志可感知 | [store.ts:151-178](file:///d:/openSource/wow_dnd/src/modules/character/talents/store.ts#L151-L178)、`data/initializer.ts` |
| T4-2 平衡校验扩展 | validate.ts 增加数值规则：单列伤害乘区总和上限、proc 概率上限、减免上限；admin 天赋表单同步新效果字段 | [validate.ts](file:///d:/openSource/wow_dnd/src/data/validate.ts)、[formFields.ts](file:///d:/openSource/wow_dnd/src/components/admin/config-meta/formFields.ts) |
| T4-3 文档同步 | 按 [design_rule](file:///d:/openSource/wow_dnd/.trae/rules/design_rule.md) 严格按源码重写 `CHARACTER_MODULE_DESIGN.md` 天赋章节，同步 `COMBAT_MODULE_DESIGN.md` 天赋联动段落 | `doc/module/CHARACTER_MODULE_DESIGN.md`、`doc/module/COMBAT_MODULE_DESIGN.md` |

### 贯穿重构（可与 T1 并行）

- **R-1 `TalentEffectSummary` 结构收敛**：移除 `specialEffects`、`critBonus` 并入 statModifiers、新增按伤害类型乘区；`combatContext.talent` 接口与全部消费方同步（消费点见 T1-1）。
- **R-2 死代码清理**：T0-1/T0-2 的删除动作落实后全库 grep 复核。

---

## 四、验收标准（整体）

1. 各职业构筑有机制差异：每列至少 1 个机制型节点可举例，不同 build 的战斗行为可感知不同。
2. 伤害加成按类型生效；描述与实际一致（"物理伤害提升"不再加成治疗/法术）。
3. 无死效果类型、无空转消费逻辑（`skill_enhance` 有配置，`special` 已删）。
4. UI 展示当前/下一级收益与 build 总览；锁定原因可解释；有推荐加点。
5. 洗点有成本；配置改版不丢档（ID 映射或点数退还）。
6. `vitest` 全量通过；设计文档与源码一致。

## 五、风险与兼容性

- `TalentAllocation` 结构不变，旧档直接可读；改动集中在配置侧与效果聚合层。
- **damage_multiplier 分型是平衡地震**：119 处配置需补 `damageType`，迁移期缺省 = 全类型保持现行为，再逐步收紧，避免一次性重排全部职业手感。
- `proc`/`active_unlock` 跨模块（effects/skill），需排查消费点：`processDamagePipeline`、`useSkillCasting`、[combat/store.ts:392](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L392)、[validate.ts:329](file:///d:/openSource/wow_dnd/src/data/validate.ts#L329)、admin 表单。
- 洗点成本依赖金币产出节奏，需同步定价防止前期卡死。
- T2-3 放宽树形态时，`Talent.tier/col` 联合类型、TalentsPanel 网格计算与 `talentLayout.ts` 必须同步改。
- 数值基线与 TODO"装备掉落应符合角色等级"共用等级曲线基准，避免两处调参打架；宠物分支乘区（`petDamageMultiplier`）保持独立口径不受分型影响。
