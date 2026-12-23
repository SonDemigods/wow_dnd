# 宠物系统升级方案

> 制定日期：2026-11-03
> 范围：`src/modules/combat/pets/**`、`usePetAction`、`useEnemyAction`（目标选择）、`effects`（宠物效果容器）、宠物相关 UI
> 状态：待评审。本方案为分阶段路线图（roadmap）；每个阶段开工前另行编写含完整代码的细步实施计划。

**目标：** 将宠物系统从"无风险的额外输出"升级为真正的战斗单位（可承伤、技能有效、AI 可用），再补齐成长、持久化与交互。宠物系统为**猎人/术士专属**，宠物的属性、技能、伤害类型与主人职业强关联。

**架构：** 保持现有分层（types → 静态数据 → service 纯函数 → store → usePetAction 战斗桥接），宠物技能效果复用现有 effects 系统，不平行造轮子。

**技术栈：** Vue 3 + Pinia + TypeScript + Vitest。

---

## 一、现状检查结论

### 1.1 架构现状（合理，保留）

- 分层清晰：[types.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/types.ts)（类型）→ [warlockPets.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/warlockPets.ts) / [hunterPets.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/hunterPets.ts)（静态数据）→ [service.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/service.ts)（纯函数）→ [store.ts](file:///d:/openSource/wow_dnd/src/modules/combat/pets/store.ts)（状态）→ [usePetAction.ts](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts)（战斗桥接）。
- 已接入战斗主循环：先攻顺序含宠物（[useInitiative.ts:125-130](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L125-L130)）、每轮状态推进（[useInitiative.ts:216](file:///d:/openSource/wow_dnd/src/modules/combat/composables/useInitiative.ts#L216)）、召唤/解散资源闭环（[usePetAction.ts:286-338](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L286-L338)）。
- 天赋联动已解耦（`unlock_pet` 效果 + `setPetCallbacks`，[GameBootstrap.ts:169-174](file:///d:/openSource/wow_dnd/src/services/GameBootstrap.ts#L169-L174)）。
- 测试有一定覆盖：`test/combat/pets.test.ts`、`test/combat/hunterPets.test.ts`、`test/combat/pets/store.test.ts`、`test/combat/composables/usePetAction.test.ts`。

### 1.2 问题清单（按优先级）

| # | 优先级 | 问题 | 位置 | 影响 |
|---|--------|------|------|------|
| 1 | P0 | 敌人从不攻击宠物，宠物事实无敌 | [usePetAction.ts:11](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L11)（自认"阶段 1 敌人不攻击宠物，嘲讽留待阶段 3"）；useEnemyAction 全部伤害硬编码 `targetType: 'player'` | 坦克型宠物（虚空行者/战熊）定位完全失效，宠物=零风险额外 DPS |
| 2 | P0 | 嘲讽技能是纯文字：`torment`（折磨）、`growl`（低吼）无任何实际效果 | [warlockPets.ts:90](file:///d:/openSource/wow_dnd/src/modules/combat/pets/warlockPets.ts#L90)、[hunterPets.ts:98](file:///d:/openSource/wow_dnd/src/modules/combat/pets/hunterPets.ts#L98) | 与问题 1 互为因果 |
| 3 | P0 | 约 2/3 宠物技能是"假技能"：buff/control/heal 类仅写日志，不施加任何效果 | [usePetAction.ts:168-179](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L168-L179) | 魅惑、沉默、眩晕、驱散、护盾、加攻等（seduction/spell_lock/charge/fire_shield/howl/thick_hide 等）全部空转 |
| 4 | P0 | AI 目标选择与设计脱节：`PET_AI_TARGET_PRIORITY` 定义 5 种策略但从未使用，实际只是"跟随玩家目标" | [types.ts:254-260](file:///d:/openSource/wow_dnd/src/modules/combat/pets/types.ts#L254-L260)、[usePetAction.ts:85-89](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L85-L89) | aggressive/defensive/controller/support 行为无差异 |
| 5 | P1 | 宠物无法承载效果：`PetInstance` 无效果容器；`EffectContext.ownerType` 只有 `player/enemy`，宠物被迫冒充 `player` | [types.ts:198-214](file:///d:/openSource/wow_dnd/src/modules/combat/pets/types.ts#L198-L214)、[effects/types.ts:41](file:///d:/openSource/wow_dnd/src/modules/combat/effects/types.ts#L41)、[usePetAction.ts:59-77](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L59-L77) | 问题 3 的结构根因 |
| 6 | P1 | 宠物死亡零惩罚：死亡即清空，可立即免费重召满血 | [store.ts:243-256](file:///d:/openSource/wow_dnd/src/modules/combat/pets/store.ts#L243-L256) | 死亡无意义，无限轮换 |
| 7 | P1 | 宠物伤害不吃暴击（`isCrit` 恒 false）、不继承玩家属性/装备，仅按等级线性成长 | [usePetAction.ts:217-229](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L217-L229)、[service.ts:89-135](file:///d:/openSource/wow_dnd/src/modules/combat/pets/service.ts#L89-L135) | 数值与玩家成长曲线脱节 |
| 8 | P2 | 无宠物养成：无独立经验/亲密度，等级恒等于主人等级 | [store.ts:213](file:///d:/openSource/wow_dnd/src/modules/combat/pets/store.ts#L213) | 缺长线目标 |
| 9 | P2 | 解锁状态无独立持久化，仅靠天赋 allocations 在开局重建 | [combat/store.ts:427-435](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L427-L435)；`CharacterDataStorage` 无宠物字段 | 解锁来源一旦超出天赋（任务/道具）即丢失 |
| 10 | P3 | 无宠物主动指令（指定目标/技能/姿态）；PetHpBar 仅 HP+持续时间 | [PetHpBar.vue](file:///d:/openSource/wow_dnd/src/components/common/PetHpBar.vue) | 交互体验粗糙 |
| 11 | 结构 | `WarlockPet`/`HunterPet` 接口重复，取消耗靠 `resourceType` 分支 + 运行时防御校验（P15-091） | [service.ts:47-52](file:///d:/openSource/wow_dnd/src/modules/combat/pets/service.ts#L47-L52)、[usePetAction.ts:300-307](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L300-L307) | 维护成本高、易配置不一致 |
| 12 | P1 | 宠物职业门禁不严：非宠物职业（战士/法师等）仍按 `'warlock'` 初始化整套术士宠物数据 | [combat/store.ts:414](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L414)（`classId === 'hunter' ? 'hunter' : 'warlock'` 兜底） | 与"宠物为猎人/术士专属"的设计冲突，非宠物职业残留无用状态 |
| 13 | P1 | 宠物技能伤害类型硬编码 `'physical'`，与职业脱钩：术士恶魔的火球/末日之矢等法术伤害被当物理结算 | [usePetAction.ts:194](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L194) | 术士宠物不吃法术加成/法防减免，职业定位失真 |

---

## 二、升级目标与设计原则

1. **先战斗闭环，再养成，最后 UI**：每个阶段独立可玩、可测试。
2. **复用 effects 系统**：宠物技能效果映射到已有 `EffectType`（stun/silence/shield/attack_up 等），仅必要时新增（如 `taunt`）。
3. **保持分层**：service.ts 纯函数不接触 registry/store；效果 tick 等带副作用逻辑放 usePetAction / store。
4. **单宠物约束保留**（与魔兽一致），`instanceId` 机制不动。
5. **宠物系统为猎人/术士专属**：非宠物职业不初始化、不渲染任何宠物状态与入口；`PetOwner` 是宠物系统的第一等概念。
6. **属性、技能与职业强关联**：
   - 猎人宠物：伤害类型 `physical`，属性继承主人物理攻击/敏捷向加成（装备、天赋 `damage_multiplier`），资源消耗集中值；
   - 术士宠物：伤害类型 `magical`，属性继承主人法术强度/智力向加成（`magicAttack`），资源消耗灵魂碎片；
   - 技能数值随主人职业成长线缩放，天赋树（`hunter_beast`/`warlock_demon`）的加成对宠物同样生效。

---

## 三、分阶段路线图

### 阶段 P0：宠物成为真正的战斗单位（核心）

#### P0-1 宠物效果容器与 EffectContext 扩展

- **文件**：`src/modules/combat/effects/types.ts`、`src/modules/combat/pets/types.ts`、`src/modules/combat/pets/service.ts`、`src/modules/combat/composables/usePetAction.ts`
- **要点**：
  - `EffectContext.ownerType` 联合类型增加 `'pet'`（[effects/types.ts:41](file:///d:/openSource/wow_dnd/src/modules/combat/effects/types.ts#L41)）。
  - `PetInstance` 增加 `effects: EffectContainer` 字段；`createPetInstance` 初始化为空容器（[service.ts:146-174](file:///d:/openSource/wow_dnd/src/modules/combat/pets/service.ts#L146-L174)）。
  - `createPetEffectContext` 改用宠物自己的效果容器（[usePetAction.ts:62-77](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L62-L77)）。
  - 宠物效果 tick 挂在 `petTickTurn`（usePetAction 侧，持有 effectRegistry），不放 service 纯函数层。
- **测试**：PetInstance 含空效果容器；宠物身上 shield/defense_up 能修正其攻防管线。
- **验收**：宠物受击可被自身护盾吸收。

#### P0-2 宠物技能效果数据化与落地

- **文件**：`src/modules/combat/pets/types.ts`、`warlockPets.ts`、`hunterPets.ts`、`usePetAction.ts`
- **要点**：
  - `PetSkill` 增加可选字段 `effects?: PetSkillEffect[]`，`PetSkillEffect = { type: EffectType; value: number; turns: number; target: 'enemy' | 'self' | 'owner' }`。
  - 为全部非伤害技能补效果映射（对应问题清单 #3）：

    | 技能 | 效果 | 目标 |
    |------|------|------|
    | torment / growl（嘲讽） | `taunt`（P0-3 新增）2 回合 | enemy |
    | seduction（魅惑） | `stun` 2 回合 | enemy |
    | spell_lock（法术封锁） | `silence` 3 回合 | enemy |
    | charge（冲撞） | `stun` 1 回合 | enemy |
    | whip / whiplash（鞭击） | `speed_down` | enemy |
    | intimidating_presence（威吓） | `attack_down` | enemy |
    | cripple（残废） | `attack_down` + `defense_down` | enemy |
    | terrifying_roar（恐惧咆哮） | `attack_down` | enemy |
    | devour_magic（吞噬魔法） | 驱散自身 1 个负面 + `regen` | self |
    | thick_hide / shadow_bulwark | `defense_up` 3-4 回合 | self |
    | frenzy（狂乱） | `attack_up` + `speed_up` | self |
    | fire_shield（火焰护盾） | `shield` | owner |
    | blood_pact（血之契约） | `regen` | owner |
    | howl（嗥叫） | `attack_up` | owner |

  - [usePetAction.ts:168-179](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L168-L179) 的"仅写日志"分支改为实际施加效果（enemy → `enemyEffects[target.id]`，self → `pet.effects`，owner → `playerEffects`），日志注明效果。
- **测试**：每个映射技能施加正确 EffectType/value/turns；控制类技能使敌人跳过回合/禁技能。
- **验收**：全部宠物技能描述与实际行为一致，无"假技能"。

#### P0-3 嘲讽机制与敌人攻击宠物

- **文件**：`src/modules/combat/effects/effect-type.ts`、`effects/handlers/`（新增 `tauntHandler`）、`useEnemyAction.ts`、`combat/types.ts`（确认 `targetType` 支持 `'pet'`）
- **要点**：
  - 新增 `EffectType 'taunt'`（标记型，无数值钩子），施加在**敌人**效果容器上（source=宠物），到期自动解除。
  - `useEnemyAction` 目标选择参数化：敌人带 `taunt` 效果且宠物存活 → 必打宠物；无嘲讽时按固定概率（建议 30%）攻击宠物；否则打玩家。替换现有硬编码 `targetType: 'player'` 的伤害/日志/事件路径。
  - 敌人对宠物的伤害走 `processDamagePipeline`（宠物为 defender，含防御/护盾），再 `petTakeDamage(finalDamage)`；宠物死亡时嘲讽自然失效、日志反馈。
- **测试**：嘲讽期间敌人只打宠物；嘲讽到期回落玩家；宠物死亡后敌人不再以它为目标；伤害管线对宠物正确结算。
- **验收**：坦克宠有实际承伤价值；问题清单 #1/#2 关闭。

#### P0-4 宠物 AI 目标选择接通

- **文件**：`usePetAction.ts`（`selectPetTarget`）
- **要点**：按 `pet.aiBehavior` 落地 `PET_AI_TARGET_PRIORITY`（[types.ts:254-260](file:///d:/openSource/wow_dnd/src/modules/combat/pets/types.ts#L254-L260)）：aggressive→最低 HP 敌人、defensive→最近攻击主人的敌人、caster→最高 HP 敌人、controller/support→敌方施法者。
- **测试**：5 种行为在多敌人场景选择符合策略。
- **验收**：不同宠物行为差异可感知。

#### P0-5 测试补全与文档同步

- 全量 `vitest` 通过；按 [design_rule](file:///d:/openSource/wow_dnd/.trae/rules/design_rule.md) 更新 `doc/module/COMBAT_MODULE_DESIGN.md` 宠物章节（严格按源码重写，非追加）。

### 阶段 P1：职业强关联、数值闭环与死亡惩罚

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| P1-1 宠物属性与职业强关联 | 伤害类型按职业区分：猎人宠物 `physical`、术士宠物 `magical`（替换硬编码 [usePetAction.ts:194](file:///d:/openSource/wow_dnd/src/modules/combat/composables/usePetAction.ts#L194)）；猎人宠物攻击力继承主人物理攻击/敏捷加成，术士宠物继承主人 `magicAttack`（智力向）；`hunter_beast`/`warlock_demon` 天赋树的 `damage_multiplier` 对宠物生效；宠物暴击接入管线（猎人受敏捷、术士受智力影响） | `service.ts`、`usePetAction.ts`、`combatContext` |
| P1-2 宠物职业门禁收紧 | 非宠物职业（非 hunter/warlock）不初始化宠物系统（替换 [combat/store.ts:414](file:///d:/openSource/wow_dnd/src/modules/combat/store.ts#L414) 的 `'warlock'` 兜底）；UI 入口沿用 `isPetClass` 门禁；非宠物职业不显示、不生成任何宠物状态 | `combat/store.ts`、`pets/store.ts` |
| P1-3 死亡惩罚 | 死亡后进入重召冷却（N 回合）或重召消耗递增，禁止"死亡即免费满血重召"；复活/重召日志与 UI 提示 | `pets/store.ts`、`usePetAction.ts`、`combat/store.ts` |
| P1-4 成长曲线校准 | `PET_SUMMON_CONFIG` 系数对照玩家等级曲线与职业成长线重调（与 TODO"装备掉落应符合角色等级"同思路） | [types.ts:234-247](file:///d:/openSource/wow_dnd/src/modules/combat/pets/types.ts#L234-L247) |

### 阶段 P2：养成与持久化

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| P2-1 宠物经验/亲密度 | 战斗获得经验/亲密度，亲密度系数影响属性；死亡/不参战衰减 | `pets/types.ts`、`service.ts`、`store.ts` |
| P2-2 持久化 | `CharacterDataStorage` 增加宠物字段（unlockedPets、活跃宠物、亲密度/等级），存取随角色存档；解除对天赋重建的单依赖 | [character/types.ts:713](file:///d:/openSource/wow_dnd/src/modules/character/types.ts#L713)、`character/db.ts`、`GameBootstrap.ts` |
| P2-3（可选）宠物图鉴 | 收集/查看全部宠物 | UI 新增 |

### 阶段 P3：指令与 UI

| 任务 | 要点 | 涉及文件 |
|------|------|----------|
| P3-1 宠物指令面板 | 指定攻击目标/技能、姿态切换（主动/防御/被动） | `CombatPopup.vue`、`PetSummonPopup.vue`、`pets/store.ts` |
| P3-2 PetHpBar 增强 | 显示效果/持续时间/技能冷却/等级与亲密度 | [PetHpBar.vue](file:///d:/openSource/wow_dnd/src/components/common/PetHpBar.vue) |
| P3-3 演出反馈 | 召唤/死亡/复活动效与提示 | `CombatPopup.vue`、动画模块 |

### 贯穿重构（可与 P0 并行）

- **R-1 统一宠物定义接口**：合并 `WarlockPet`/`HunterPet` 为单一 `PetDefinition`（`cost` 单字段 + `resourceType`），删除 `getPetResourceCost` 分支与 P15-091 运行时校验的必要性；同步合并 `warlockPets`/`hunterPets` 查询函数。迁移期间保持 `index.ts` 导出兼容。

---

## 四、验收标准（整体）

1. 宠物系统仅猎人/术士可用：其他职业无宠物入口、无宠物状态初始化。
2. 宠物属性、伤害类型、技能数值与主人职业强关联（猎人→物理/敏捷，术士→魔法/智力），职业天赋加成对宠物生效。
3. 宠物可被敌人攻击、可承伤死亡，嘲讽有效。
4. 不存在"仅日志无效果"的宠物技能。
5. 5 种 AI 行为目标选择有差异。
6. 宠物死亡有惩罚，重召有成本。
7. 宠物解锁与养成数据随角色存档持久化。
8. `vitest` 全量通过；设计文档与源码一致。

## 五、风险与兼容性

- `EffectContext.ownerType` 扩展为 `'pet'` 需排查所有按 ownerType 分支的消费方（效果 handlers、日志着色、UI 图标映射如 [useSkillDisplay.ts:76](file:///d:/openSource/wow_dnd/src/composables/useSkillDisplay.ts#L76)）。
- 敌人目标选择变更会影响既有战斗平衡与 `useEnemyAction` 测试，需同步回归 [usePlayerAction.test.ts](file:///d:/openSource/wow_dnd/test/combat/usePlayerAction.test.ts) 等相邻用例。
- 新增 `taunt` EffectType 需同步 `validate.ts`、技能展示映射等 EffectType 消费点。
- P2-2 持久化涉及存档结构变更，需考虑旧存档缺字段的默认值兼容。
