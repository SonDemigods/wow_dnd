/**
 * @fileoverview 任务模块 —— 纯函数层
 *
 * 本文件仅包含纯计算函数，遵循以下原则：
 * - **不持有状态**：无 ref、reactive、全局变量
 * - **不调用 DB**：无任何 IndexedDB / Dexie 操作
 * - **不触发事件**：无 eventBus.emit() 调用
 * - **无副作用**：相同输入永远返回相同输出
 *
 * 所有函数由 Store 层调用，在 Action 中编排业务逻辑：
 *
 *   Store Action
 *     ├── 调用 service 纯函数（计算、校验）
 *     ├── 更新 Store 响应式状态
 *     ├── 调用 db 持久化
 *     └── 触发事件 / 记录日志
 *
 * @module quest/service
 */

import type {
  QuestDefinition,
  QuestInstance,
  QuestObjectiveProgress
} from './types';

/**
 * 按任务定义归一化实例进度（P15-520 从 checkQuestProgress 中抽出）
 *
 * 两步归一化：
 * 1. 过滤掉不在 `definition.objectives` 中的过期条目（P10-005）—— 定义被精简后，
 *    残留条目因 current<target 且永远无法累加，会让任务永不自动完成；
 * 2. 补建定义新增但实例缺失的条目（P7-019）—— 否则 `every` 会跳过缺失条目，
 *    把"新增目标从未推进"的任务直接判为完成。
 *
 * 引用语义：无需改动时**原样返回入参数组**，调用方可用引用比较判断"是否发生变化"，
 * 从而只在真的需要归一化时才落库（P15-520 的落库门禁依赖此语义）。
 *
 * @param quest      - 任务实例（读取 progress）
 * @param definition - 任务定义（读取 objectives 作为唯一权威目标清单）
 * @returns 归一化后的进度数组（无变化时为入参原数组）
 */
export function normalizeQuestProgress(
  quest: QuestInstance,
  definition: QuestDefinition
): QuestObjectiveProgress[] {
  const validKeys = new Set(definition.objectives.map(o => o.key));
  const hasStaleEntry = quest.progress.some(p => !validKeys.has(p.objectiveKey));
  const missingObjectives = definition.objectives.filter(
    obj => !quest.progress.some(p => p.objectiveKey === obj.key)
  );

  // 已完全一致 → 返回原数组引用，调用方可据此跳过写库
  if (!hasStaleEntry && missingObjectives.length === 0) return quest.progress;

  const normalized = quest.progress
    .filter(p => validKeys.has(p.objectiveKey))
    .map(p => ({ ...p }));
  for (const obj of missingObjectives) {
    normalized.push({ objectiveKey: obj.key, current: 0, target: obj.target });
  }
  return normalized;
}

/**
 * 检查任务进度
 *
 * 根据外部事件（击杀敌人或收集物品）判断哪些任务目标需要更新，计算新进度。
 * 纯计算函数 —— 不修改传入的对象，返回新的进度数组。
 *
 * **匹配逻辑**：
 * - 传入 enemyId → 查找 type='kill' 且 enemyId 匹配的目标
 * - 传入 itemId  → 查找 type='collect' 且 itemId 匹配的目标
 * - 传入 explored=true → 查找 type='explore' 的目标（可选 locationId 限定区域）
 * - 上述可同时传入，分别匹配各自类型的目标
 *
 * **边界情况**：
 * - 没有任何目标匹配 → 返回 null（调用方应忽略此次事件的进度变化）
 * - 进度已满 → current 不会超过 target（由 Math.min 保证）
 * - 所有目标 current >= target → isComplete = true
 *
 * P15-520 语义说明：返回 null 仅代表"本次事件未命中任何目标、进度无变化"，
 * **不代表实例进度已归一化**。进度条目的补建/过滤规则已抽到 `normalizeQuestProgress`，
 * 调用方（Store）在无匹配事件时也要执行归一化并落库，否则定义新增目标后
 * 旧实例的缺失条目永不补建，`every` 会跳过缺失条目误判完成。
 *
 * @param quest       - 任务实例（用于读取当前进度）
 * @param definition  - 任务定义（用于读取目标列表）
 * @param relevantData - 触发本次检查的事件数据
 * @param relevantData.enemyId - 被击杀的敌人ID
 * @param relevantData.itemId  - 被收集的物品ID
 * @param relevantData.explored - 是否为新探索格（explore 任务触发标志）
 * @param relevantData.locationId - 当前探索区域ID（explore 任务可选过滤）
 * @param relevantData.amount  - 数量（默认 1）
 * @returns 新进度 + 是否全部完成；无匹配目标时返回 null
 */
export function checkQuestProgress(
  quest: QuestInstance,
  definition: QuestDefinition,
  relevantData: { enemyId?: string; itemId?: string; explored?: boolean; locationId?: string; amount?: number }
): { isComplete: boolean; progress: QuestObjectiveProgress[] } | null {
  // 未显式提供数量时，每次击杀/收集计 1
  const amount = relevantData.amount ?? 1;

  // P15-520 修复：过滤过期条目（P10-005）+ 补建缺失条目（P7-019）已抽为
  // normalizeQuestProgress，与本 Store 的完成判定共用同一份归一化规则。
  // 归一化后再深拷贝，保持"纯函数不修改入参"的约定（归一化无变化时会返回入参原数组）。
  const newProgress: QuestObjectiveProgress[] = normalizeQuestProgress(quest, definition)
    .map(p => ({ ...p }));

  let matched = false;

  // 遍历任务定义中的所有目标，检查是否匹配当前事件
  for (const objective of definition.objectives) {
    // 直接比较原始 enemyId（版本号基线重构后配置 ID 已统一，无需别名映射）
    const isKillMatch = relevantData.enemyId && objective.type === 'kill'
      && objective.enemyId !== undefined
      && objective.enemyId === relevantData.enemyId;
    const isCollectMatch = relevantData.itemId && objective.type === 'collect' && objective.itemId === relevantData.itemId;
    // explore：explored=true 时触发；locationId 为空则任意区域新格均计数，否则仅匹配指定区域
    const isExploreMatch = objective.type === 'explore' && relevantData.explored === true
      && (objective.locationId === undefined || objective.locationId === relevantData.locationId);

    if (isKillMatch || isCollectMatch || isExploreMatch) {
      // 在进度数组中查找对应的进度条目
      const idx = newProgress.findIndex(p => p.objectiveKey === objective.key);
      if (idx !== -1) {
        newProgress[idx] = {
          ...newProgress[idx],
          // 累加进度，上限为目标值
          current: Math.min(newProgress[idx].current + amount, newProgress[idx].target)
        };
        matched = true;
      }
    }
  }

  // 没有任何目标被匹配，说明此事件与当前任务无关
  if (!matched) return null;

  // 检查所有目标是否均已达成
  const isComplete = newProgress.every(p => p.current >= p.target);
  return { isComplete, progress: newProgress };
}

/**
 * 计算任务奖励
 *
 * 从任务定义中提取奖励信息并转换为统一格式。
 * 实际发放由 Store._grantQuestRewards() 调用 characterStore / inventoryStore 执行。
 *
 * @param definition - 任务定义
 * @returns 奖励对象（经验值、金币、物品列表）
 */
export function calculateQuestRewards(definition: QuestDefinition): {
  exp: number;
  gold: number;
  items: { itemId: string; count: number }[];
} {
  return {
    exp: definition.xpReward,
    gold: definition.goldReward,
    // 确保 itemRewards 为空时返回空数组，避免 undefined
    items: (definition.itemRewards || []).map(r => ({ itemId: r.itemId, count: r.count }))
  };
}

/**
 * 检查前置任务是否全部完成（BIZ-19）
 *
 * 校验规则：
 * - `definition.prerequisiteQuests` 不存在或为空数组 → 视为无前置任务，返回 true
 * - 否则要求 `activeQuests` 中存在每个前置任务的实例，且状态为 `completed` 或 `turned_in`
 * - 任一前置任务缺失实例或未完成 → 返回 false
 *
 * 注意：`abandoned` 状态视为未完成（玩家放弃后须重新完成才能解锁后续任务）。
 *
 * @param definition   - 任务定义（读取 prerequisiteQuests 字段）
 * @param activeQuests - 当前角色的所有任务实例
 * @returns `true` = 所有前置任务均已完成（或无前置任务）
 *
 * @see canAcceptQuest 接取条件判定中调用本函数
 */
export function checkPrerequisiteQuests(
  definition: QuestDefinition,
  activeQuests: QuestInstance[]
): boolean {
  const prereqs = definition.prerequisiteQuests;
  // 无前置任务字段或空数组 → 直接通过
  if (!prereqs || prereqs.length === 0) return true;

  // 逐个校验：必须存在实例且状态为 completed / turned_in
  for (const prereqId of prereqs) {
    const inst = activeQuests.find(q => q.questId === prereqId);
    if (!inst) return false;
    if (inst.status !== 'completed' && inst.status !== 'turned_in') return false;
  }
  return true;
}

/**
 * 检查任务板是否已清空（P17-015：任务 → 解锁新区域联动）
 *
 * 判定规则：
 * - 任务板（boardId）下必须存在任务定义，否则返回 false
 * - 板上每个任务都必须存在实例，且状态为 `completed` 或 `turned_in`
 *   （`abandoned` / `in_progress` / 无实例均视为未清空）
 *
 * 清空后由调用方触发 mapStore.unlockNextTierZones(boardId) 解锁下一等级段区域。
 *
 * @param boardDefs   - 该任务板（boardId）下的全部任务定义
 * @param instances   - 当前角色的任务实例表（questId → 实例）
 * @returns `true` = 任务板全部任务均已完成/已提交
 */
export function isBoardCleared(
  boardDefs: QuestDefinition[],
  instances: Map<string, QuestInstance>
): boolean {
  if (boardDefs.length === 0) return false;
  return boardDefs.every(d => {
    const inst = instances.get(d.id);
    return inst?.status === 'completed' || inst?.status === 'turned_in';
  });
}

/**
 * 检查是否可以接受任务
 *
 * 判定条件：
 * 1. 角色等级 ≥ 任务等级要求
 * 2. 该任务不存在活跃实例（in_progress / completed / turned_in）
 * 3. 例外：已放弃的任务可以重新接取（仍需满足前置任务）
 * 4. 前置任务全部完成（BIZ-19）
 *
 * @param definition    - 任务定义
 * @param characterLevel - 当前角色等级
 * @param activeQuests  - 当前角色的所有任务实例
 * @returns 是否可以接受该任务
 */
export function canAcceptQuest(
  definition: QuestDefinition,
  characterLevel: number,
  activeQuests: QuestInstance[]
): boolean {
  // 等级不足
  if (characterLevel < definition.levelRequirement) return false;

  // 检查是否已存在实例
  const existing = activeQuests.find(i => i.questId === definition.id);
  if (existing) {
    // 只有已放弃的任务可以重新接取；其他状态均拒绝
    if (existing.status !== 'abandoned') return false;
  }

  // BIZ-19: 前置任务校验（已放弃任务重新接取时同样需要满足）
  if (!checkPrerequisiteQuests(definition, activeQuests)) return false;

  return true;
}

/**
 * 生成任务实例
 *
 * 从任务定义创建一个全新的 QuestInstance，状态为 in_progress。
 * 初始化所有目标的进度为 0。
 *
 * @param definition - 任务定义
 * @returns 新创建的任务实例（status = in_progress, 所有 progress.current = 0）
 */
export function generateQuestInstance(
  definition: QuestDefinition
): QuestInstance {
  return {
    questId: definition.id,
    status: 'in_progress',
    // 按 objective 顺序初始化进度条目
    progress: definition.objectives.map(obj => ({
      objectiveKey: obj.key,
      current: 0,
      target: obj.target
    })),
    acceptedAt: Date.now()
  };
}

/**
 * 获取默认任务模板
 *
 * **仅在数据库为空时作为回退使用。**
 * 正常流程：data/service.ts 在初始化时将 QUESTS 常量写入 config_quests 表，
 * 此后本函数永不被调用。
 *
 * 提供 4 个涵盖击杀和收集类型的演示任务，便于开发和测试。
 *
 * @returns 默认任务定义列表（4 个模板任务）
 */
export function getDefaultQuests(): QuestDefinition[] {
  return [
    {
      id: 'quest_kill_gnoll',
      title: '消灭豺狼人',
      description: '村庄附近出现了一群豺狼人，村民们非常害怕。请你前往东边的森林，消灭10只豺狼人。',
      type: 'kill',
      objectives: [
        { key: 'kill_gnoll', type: 'kill', target: 10, enemyId: 'mob_gnoll' }
      ],
      levelRequirement: 1,
      xpReward: 100,
      goldReward: 50,
      boardId: 'village'
    },
    {
      id: 'quest_collect_herbs',
      title: '采集草药',
      description: '药剂师需要一些草药来制作生命药水。请前往草药田采集15株草药。',
      type: 'collect',
      objectives: [
        { key: 'collect_herb', type: 'collect', target: 15, itemId: 'item_herb' }
      ],
      levelRequirement: 1,
      xpReward: 80,
      goldReward: 30,
      boardId: 'village'
    },
    {
      id: 'quest_kill_wolf',
      title: '狼群威胁',
      description: '最近有狼群在村庄周边活动，已经造成了一些损失。请消灭5只狼。',
      type: 'kill',
      objectives: [
        { key: 'kill_wolf', type: 'kill', target: 5, enemyId: 'mob_gray_wolf' }
      ],
      levelRequirement: 2,
      xpReward: 150,
      goldReward: 80,
      boardId: 'village'
    },
    {
      id: 'quest_kill_boss_orc',
      title: '兽人首领',
      description: '一个强大的兽人首领带领着他的部下占领了矿山。请你前去击败他，夺回矿山！',
      type: 'kill',
      objectives: [
        { key: 'kill_orc_minion', type: 'kill', target: 3, enemyId: 'mob_orc_grunt' },
        { key: 'kill_orc_boss', type: 'kill', target: 1, enemyId: 'mob_ogre' }
      ],
      levelRequirement: 5,
      xpReward: 500,
      goldReward: 300,
      boardId: 'village'
    },
    {
      id: 'quest_explore_forest',
      title: '探索幽暗密林',
      description: '村庄北方的幽暗密林隐藏着无数秘密，据说深处有古代遗迹的踪迹。请前往探索，揭开它的面纱。',
      type: 'explore',
      objectives: [
        { key: 'explore_forest', type: 'explore', target: 10 }
      ],
      levelRequirement: 1,
      xpReward: 90,
      goldReward: 40,
      boardId: 'village'
    }
  ];
}
