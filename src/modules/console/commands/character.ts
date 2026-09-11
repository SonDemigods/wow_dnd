/**
 * @fileoverview 角色类控制台命令（character category）
 * @description 包含角色属性查看与修改、状态操作命令：
 *   stats    - 显示角色完整属性
 *   gold     - 添加金币
 *   exp      - 添加经验值
 *   hp       - 设置生命值
 *   mp       - 设置法力值
 *   heal     - 满血满蓝
 *   level    - 设置等级
 *   resurrect - 复活角色
 *   buff     - 应用临时属性加成
 *   resetChar - 重置角色
 * @module console/commands/character
 */
import { useCharacterStore } from '@/modules/character';
import type { Character, Stats } from '@/modules/character';
import { useTalentStore } from '@/modules/character/talents';
import { eventBus, GameEvents } from '@/modules/bus';
import { MAX_LEVEL, POINTS_PER_LEVEL } from '@/config/character';
import { getExpForLevel } from '@/utils/calculations';
import {
  registerCommand,
  requireCharacter,
  logTag
} from '../framework';

// ============================================================
// 等级变更辅助
// ============================================================

/** 六维属性键（统计升级层已分配点数用） */
const STAT_KEYS: (keyof Stats)[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** 统计升级层（allocatedStats）已消耗的点数总和 */
function sumAllocatedStats(allocated: Stats): number {
  return STAT_KEYS.reduce((sum, key) => sum + (allocated[key] || 0), 0);
}

/**
 * 降级：把等级、经验、升级点池与天赋点预算全部按新等级重算
 *
 * P15-950 修复：原实现只改 level/exp 后 persist，导致
 * - 升级点池 unallocatedPoints 仍保留高等级额度，可越预算继续分配属性；
 * - talentStore.currentLevel 未同步，totalPoints 仍按旧高等级计算，超预算天赋随存档固化；
 * - 未发 CHARACTER_LEVEL_UP，技能等级解锁检查不触发。
 *
 * 处理顺序：等级/经验/升级点 → HP/MP 重算 → 持久化 → 天赋点上限重算与溢出回收。
 * CHARACTER_LEVEL_UP 由调用方在本函数返回后发送，确保订阅方看到一致状态。
 *
 * @param store - 角色 Store
 * @param toLevel - 目标等级（低于当前等级）
 * @returns 需要提示给用户的回收说明（用于拼装命令消息）
 */
async function applyLevelDown(
  store: ReturnType<typeof useCharacterStore>,
  toLevel: number,
): Promise<string[]> {
  const notes: string[] = [];
  const char = store.character;
  if (!char) return notes;

  // 升级点预算按新等级重算：升到 N 级累计 (N-1) * POINTS_PER_LEVEL 点，已分配部分照旧占用
  const budget = (toLevel - 1) * POINTS_PER_LEVEL;
  const allocatedTotal = sumAllocatedStats(char.allocatedStats);
  // 已分配属性点超出新等级预算：按既有"免费洗点"语义整体回收，不静默保留超预算属性
  const resetAllocated = allocatedTotal > budget;
  if (resetAllocated) {
    notes.push(`已分配属性点 ${allocatedTotal} 超出预算，已洗点回收为 ${budget} 点`);
  }

  const { computeEffectiveStats, recalculateHpMp } = await import('@/modules/character/service');
  const pending: Character = {
    ...char,
    level: toLevel,
    exp: 0,
    expToNextLevel: getExpForLevel(toLevel + 1),
    allocatedStats: resetAllocated
      ? { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 }
      : char.allocatedStats,
    unallocatedPoints: resetAllocated ? budget : budget - allocatedTotal,
  };
  // P14-715：降级后 maxHp/maxMana 需与新等级属性一致（recalculateHpMp 同时截断当前值）
  const effStats = computeEffectiveStats(
    pending.stats,
    pending.potionStats,
    pending.allocatedStats,
    store.bonusStats
  );
  store.character = recalculateHpMp(pending, effStats);
  await store.persistCharacter();

  // 天赋点上限按新等级重算（talentStore.totalPoints 派生自 currentLevel）
  const talentStore = useTalentStore();
  talentStore.updateLevel(toLevel);
  if (!talentStore.currentClassId) {
    if (Object.keys(char.talentAllocations ?? {}).length > 0) {
      console.warn('[level] 天赋系统未初始化，已分配天赋未按新等级预算回收，请打开天赋面板检查');
      notes.push('天赋未初始化，未回收超预算天赋点');
    }
    return notes;
  }

  const overflow = talentStore.spentPoints - talentStore.totalPoints;
  if (overflow <= 0) return notes;

  // 天赋投入超出新等级预算：按 unlearn 语义从高层向低层逐点回收，保留低层前置依赖链
  const tierById = new Map<string, number>();
  for (const tree of talentStore.talentTrees) {
    for (const talent of tree.talents) tierById.set(talent.id, talent.tier);
  }
  let remaining = overflow;
  let reclaimed = 0;
  while (remaining > 0) {
    const candidates = Object.entries(talentStore.allocations)
      .filter(([, rank]) => rank > 0)
      .sort((a, b) => (tierById.get(b[0]) ?? 0) - (tierById.get(a[0]) ?? 0));
    const target = candidates.find(([talentId]) => talentStore.canUnlearn(talentId));
    if (!target || !(await talentStore.unlearn(target[0]))) break;
    reclaimed++;
    remaining--;
  }
  if (reclaimed > 0) notes.push(`回收超预算天赋点 ${reclaimed}`);
  if (remaining > 0) {
    console.warn(`[level] 仍有 ${remaining} 点天赋超出新等级预算但受前置依赖限制无法回收，请手动调整天赋`);
    notes.push(`天赋仍超预算 ${remaining} 点`);
  }
  return notes;
}

// ============================================================
// 属性查看与修改
// ============================================================

/**
 * 显示角色属性
 *
 * 输出当前角色的完整属性面板，包括基础信息、战斗属性和金币/经验值。
 * 需确保已选中角色，否则返回失败。
 */
registerCommand({
  name: 'stats',
  category: 'character',
  description: '显示当前角色完整属性',
  usage: 'stats',
  handler() {
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const info = req.character;
    const stats = useCharacterStore().effectiveStats;
    const attrs = useCharacterStore().attributes;

    logTag('stats', `${info.name}  Lv.${info.level}  ${info.factionId}/${info.raceId}/${info.classId}`);
    console.log(`  HP ${info.hp}/${info.maxHp}  |  MP ${info.mana}/${info.maxMana}  |  金币 ${info.gold}`);
    console.log(`  EXP ${info.exp}/${info.expToNextLevel}`);
    console.log(`  ── 基础 ──  力量 ${stats.str}  敏捷 ${stats.dex}  体质 ${stats.con}`);
    console.log(`             智力 ${stats.int}  感知 ${stats.wis}  魅力 ${stats.cha}`);
    console.log(`  ── 战斗 ──  物攻 ${attrs.physicalAttack}  物防 ${attrs.physicalDefense}`);
    console.log(`             魔攻 ${attrs.magicAttack}  魔防 ${attrs.magicDefense}`);
    console.log(`             暴击 ${attrs.critChance}%  闪避 ${attrs.dodgeChance}%`);
    return { success: true, message: '已在上方显示角色完整属性' };
  }
});

/**
 * 添加金币
 *
 * 调用 gainGold() 为当前角色增加指定数量的金币。
 *
 * @param {string[]} args - args[0] 为数量（整数）
 */
registerCommand({
  name: 'gold',
  category: 'character',
  description: '添加金币',
  usage: 'gold <数量>',
  async handler(args) {
    // P11-506 修复：添加 requireCharacter 前置检查
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const amount = parseInt(args[0], 10);
    if (isNaN(amount) || amount <= 0) {
      return { success: false, message: '请输入有效的正整数' };
    }
    await useCharacterStore().gainGold(amount);
    return { success: true, message: `已添加 ${amount} 金币` };
  }
});

/**
 * 添加经验值
 *
 * 调用 gainExp() 为当前角色增加经验值，自动处理升级逻辑。
 * 如果发生升级，消息中会标注等级变化。
 *
 * @param {string[]} args - args[0] 为经验值数量（正整数）
 *
 * @see useCharacterStore().gainExp
 */
registerCommand({
  name: 'exp',
  category: 'character',
  description: '添加经验值（自动处理升级）',
  usage: 'exp <数量>',
  async handler(args) {
    // P14-711 修复：添加 requireCharacter 前置检查
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const amount = parseInt(args[0], 10);
    if (isNaN(amount) || amount <= 0) {
      return { success: false, message: '请输入有效的正整数' };
    }
    const oldLevel = useCharacterStore().level;
    await useCharacterStore().gainExp(amount);
    const newLevel = useCharacterStore().level;
    const msg = newLevel > oldLevel
      ? `已添加 ${amount} 经验值，从 ${oldLevel} 级升到 ${newLevel} 级！`
      : `已添加 ${amount} 经验值`;
    return { success: true, message: msg };
  }
});

/**
 * 设置生命值
 *
 * 直接将当前角色的 HP 设置为指定值。
 * 不受 maxHp 上限约束，允许超出最大值。
 *
 * @param {string[]} args - args[0] 为目标生命值
 */
registerCommand({
  name: 'hp',
  category: 'character',
  description: '设置当前生命值',
  usage: 'hp <数值>',
  async handler(args) {
    // P11-506 修复：添加 requireCharacter 前置检查
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const value = parseInt(args[0], 10);
    if (isNaN(value)) {
      return { success: false, message: '请输入有效的数字' };
    }
    await useCharacterStore().setHp(value);
    return { success: true, message: `生命值已设置为 ${value}` };
  }
});

/**
 * 设置法力值
 *
 * 直接将当前角色的 MP 设置为指定值。
 *
 * @param {string[]} args - args[0] 为目标法力值
 */
registerCommand({
  name: 'mp',
  category: 'character',
  description: '设置当前法力值',
  usage: 'mp <数值>',
  async handler(args) {
    // P11-506 修复：添加 requireCharacter 前置检查
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const value = parseInt(args[0], 10);
    if (isNaN(value)) {
      return { success: false, message: '请输入有效的数字' };
    }
    await useCharacterStore().setMp(value);
    return { success: true, message: `法力值已设置为 ${value}` };
  }
});

// ============================================================
// 状态操作
// ============================================================

/**
 * 满血满蓝
 *
 * 将当前角色的 HP 恢复至 maxHp，MP 恢复至 maxMana。
 */
registerCommand({
  name: 'heal',
  category: 'character',
  description: '恢复满生命值和法力值',
  usage: 'heal',
  async handler() {
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const info = req.character;
    await useCharacterStore().setHp(info.maxHp);
    await useCharacterStore().setMp(info.maxMana);
    return { success: true, message: `已恢复满 HP(${info.maxHp}) 和 MP(${info.maxMana})` };
  }
});

/**
 * 设置等级
 *
 * 将角色等级调整为指定值（1 至 MAX_LEVEL）。
 * 降低等级时按新等级重算经验值、升级点池与天赋点预算（不调用 reset()）；
 * 升高等级时直接累加差额经验。
 *
 * @param {string[]} args - args[0] 为目标等级（1-MAX_LEVEL）
 *
 * @see applyLevelDown
 * @see useCharacterStore().reset
 * @see getExpForLevel
 */
registerCommand({
  name: 'level',
  category: 'character',
  description: `设置角色等级（1-${MAX_LEVEL}）`,
  usage: 'level <等级>',
  async handler(args) {
    // P14-713 修复：添加 requireCharacter 前置检查
    const req = requireCharacter();
    if (!req.ok) return req.result;
    const targetLevel = parseInt(args[0], 10);
    if (isNaN(targetLevel) || targetLevel < 1 || targetLevel > MAX_LEVEL) {
      return { success: false, message: `等级必须在 1-${MAX_LEVEL} 之间` };
    }

    const currentLevel = useCharacterStore().level;
    if (targetLevel === currentLevel) {
      return { success: true, message: `当前已经是 ${targetLevel} 级` };
    }

    let message = `等级已从 ${currentLevel} 变为 ${targetLevel}`;
    if (targetLevel < currentLevel) {
      // P11-503 修复：降级时仅调整等级和经验值，不调用 reset() 清空装备/技能/进度
      // P15-950 修复：改走 applyLevelDown，按新等级重算升级点与天赋点预算
      const notes = await applyLevelDown(useCharacterStore(), targetLevel);
      // P15-950 修复：广播等级变更，与升级共用同一条重算链路
      // （useGameActions.onLevelUp → talentStore.updateLevel + skillStore.checkLevelUnlocks）
      eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel: currentLevel, newLevel: targetLevel });
      if (notes.length > 0) message += `（${notes.join('；')}）`;
    } else {
      let totalExp = 0;
      for (let i = currentLevel + 1; i <= targetLevel; i++) {
        totalExp += getExpForLevel(i);
      }
      await useCharacterStore().gainExp(totalExp);
    }

    return { success: true, message };
  }
});

/**
 * 复活角色
 *
 * 将阵亡角色复活并恢复 50% 的最大生命值和法力值。
 * 需确保已选中角色。
 *
 * @see useCharacterStore().resurrect
 */
registerCommand({
  name: 'resurrect',
  category: 'character',
  description: '复活当前角色（恢复50%生命法力）',
  usage: 'resurrect',
  async handler() {
    if (!useCharacterStore().currentCharacterId) {
      return { success: false, message: '当前没有选中角色' };
    }
    await useCharacterStore().resurrect();
    return { success: true, message: '角色已复活（恢复50% HP/MP）' };
  }
});

/**
 * 属性加成
 *
 * 为当前角色应用临时属性加成（str/dex/con/int/wis/cha），
 * 加成值通过 applyBonus() 写入 store，影响 effectiveStats 计算。
 *
 * @param {string[]} args - args[0] 为属性名（str/dex/con/int/wis/cha），args[1] 为加值
 *
 * @see useCharacterStore().applyBonus
 */
registerCommand({
  name: 'buff',
  category: 'character',
  description: '应用临时属性加成',
  usage: 'buff <属性名> <数值>  (属性: str/dex/con/int/wis/cha)',
  async handler(args) {
    // P14-712 修复：添加 requireCharacter 前置检查
    const req = requireCharacter();
    if (!req.ok) return req.result;
    if (args.length < 2) {
      return { success: false, message: '用法: buff <属性名> <数值>，如 buff str 10' };
    }
    const attr = args[0].toLowerCase();
    const value = parseInt(args[1], 10);
    if (isNaN(value)) {
      return { success: false, message: '请输入有效的数值' };
    }
    const validAttrs = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;
    if (!validAttrs.includes(attr as typeof validAttrs[number])) {
      return { success: false, message: `无效属性: ${attr}，可选: ${validAttrs.join(', ')}` };
    }
    const bonus: Partial<Record<typeof validAttrs[number], number>> = {};
    bonus[attr as typeof validAttrs[number]] = value;
    await useCharacterStore().applyBonus(bonus);
    return { success: true, message: `已应用加成: ${attr}+${value}` };
  }
});

/**
 * 重置角色
 *
 * 将当前角色重置为初始状态（等级 1、初始属性），所有装备、技能、进度均清空。
 * 此操作不可逆，使用时请谨慎。
 *
 * @see useCharacterStore().reset
 */
registerCommand({
  name: 'resetChar',
  category: 'character',
  description: '重置角色到初始状态（危险操作！）',
  usage: 'resetChar',
  async handler() {
    if (!useCharacterStore().currentCharacterId) {
      return { success: false, message: '当前没有选中角色' };
    }
    await useCharacterStore().reset();
    return { success: true, message: '角色已重置为初始状态' };
  }
});

/** 命令模块标记导出，便于汇总注册器识别 */
export const __characterCommandsLoaded = true;
