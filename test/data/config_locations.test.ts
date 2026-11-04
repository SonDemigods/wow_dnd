/**
 * @fileoverview 区域可达性回归测试（P17-001/002/003）
 *
 * 验证探索掉落池与任务目标的可达性闭环，防止三类玩法断点回归：
 * 1. 每个区域的宝箱物品池非空（防 P17-001：等级口径失配导致高级区池空转）
 * 2. kill 任务的目标怪在任务板区域的怪物池内（防 P17-003：目标怪不可达）
 * 3. collect 任务的目标物在任务板区域的掉落池内（防 P17-002：收集物不可得）
 */
import { describe, it, expect } from 'vitest';
import { QUESTS } from '@/data/config_quests';
import { LOCATIONS } from '@/data/config_locations';
import { LOOT_ITEMS } from '@/data/config_items';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { CLASS_EQUIPMENT } from '@/data/config_class_equipment';
import { SET_PARTS } from '@/data/config_set_parts';
import { buildItemPool, buildLootPool } from '@/modules/exploration';

/** 统一物品模板全集（与 UnifiedItemTemplateCache 合并口径一致：普通物品 + 全部装备） */
const ALL_ITEMS = [...LOOT_ITEMS, ...EQUIPMENT_ITEMS, ...CLASS_EQUIPMENT, ...SET_PARTS];

describe('区域掉落池与任务目标可达性（P17）', () => {
  it('每个区域的宝箱物品池非空（P17-001 回归）', () => {
    for (const loc of LOCATIONS) {
      const [minLevel, maxLevel] = loc.levelRange;
      const pool = buildItemPool(ALL_ITEMS, minLevel, maxLevel);
      // 兜底 ID 单独出现即视为池空转
      expect(pool.length, `区域 ${loc.id} 的宝箱物品池为空`).toBeGreaterThan(1);
    }
  });

  it('kill 任务的目标怪在任务板区域的怪物池内（P17-003 回归）', () => {
    for (const quest of QUESTS) {
      for (const obj of quest.objectives) {
        if (obj.type !== 'kill') continue;
        const loc = LOCATIONS.find(l => l.id === quest.boardId);
        expect(loc, `任务 ${quest.id} 的 boardId "${quest.boardId}" 不存在`).toBeDefined();
        expect(
          loc!.enemies,
          `任务 ${quest.id} 的目标怪 ${obj.enemyId} 不在区域 ${loc!.id} 的怪物池内`
        ).toContain(obj.enemyId);
      }
    }
  });

  it('collect 任务的目标物在任务板区域的掉落池内（P17-002 回归）', () => {
    for (const quest of QUESTS) {
      for (const obj of quest.objectives) {
        if (obj.type !== 'collect') continue;
        const loc = LOCATIONS.find(l => l.id === quest.boardId);
        expect(loc, `任务 ${quest.id} 的 boardId "${quest.boardId}" 不存在`).toBeDefined();
        const [minLevel, maxLevel] = loc!.levelRange;
        const pool = buildLootPool(ALL_ITEMS, minLevel, maxLevel);
        const reachable = [
          ...pool.consumables,
          ...pool.materials,
          ...Object.values(pool.equipmentByRarity).flat(),
        ];
        expect(
          reachable,
          `任务 ${quest.id} 的收集目标 ${obj.itemId} 不在区域 ${loc!.id} 的掉落池内`
        ).toContain(obj.itemId);
      }
    }
  });
});
