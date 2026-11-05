/**
 * @fileoverview 任务配置数据完整性测试（P3-136）
 *
 * 验证：
 * 1. 任务 ID 唯一性
 * 2. 任务类型分布包含 collect 和 explore（非全部 kill）
 * 3. collect 任务的 itemId 在 LOOT_ITEMS 中存在
 * 4. explore 任务结构合法（target > 0、必须有 locationId）
 * 5. 每个任务具备必要字段
 */
import { describe, it, expect } from 'vitest';
import { QUESTS } from '@/data/config_quests';
import { LOCATIONS } from '@/data/config_locations';
import { LOOT_ITEMS } from '@/data/config_items';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';

/** 所有有效物品 ID 集合（消耗品/材料 + 装备） */
const ALL_ITEM_IDS = new Set<string>([
  ...LOOT_ITEMS.map(i => i.id),
  ...EQUIPMENT_ITEMS.map(i => i.id),
]);

describe('任务配置数据完整性（P3-136）', () => {
  it('所有任务 ID 唯一', () => {
    const ids = QUESTS.map(q => q.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size, `发现重复 ID: ${ids.filter((id, i) => ids.indexOf(id) !== i)}`).toBe(ids.length);
  });

  it('任务类型分布包含 collect 和 explore（非全部 kill）', () => {
    const types = QUESTS.map(q => q.type);
    const killCount = types.filter(t => t === 'kill').length;
    const collectCount = types.filter(t => t === 'collect').length;
    const exploreCount = types.filter(t => t === 'explore').length;

    expect(collectCount, '应至少有 1 个 collect 任务').toBeGreaterThan(0);
    expect(exploreCount, '应至少有 1 个 explore 任务').toBeGreaterThan(0);
    // kill 仍占多数
    expect(killCount, 'kill 任务应仍存在').toBeGreaterThan(0);
  });

  it('collect 任务的 itemId 在物品配置中存在', () => {
    const collectQuests = QUESTS.filter(q => q.type === 'collect');
    expect(collectQuests.length, '应有多于 5 个 collect 任务').toBeGreaterThan(5);

    for (const quest of collectQuests) {
      for (const obj of quest.objectives) {
        expect(obj.itemId, `任务 ${quest.id} 的 collect 目标缺少 itemId`).toBeDefined();
        expect(ALL_ITEM_IDS.has(obj.itemId!), `任务 ${quest.id} 的 itemId "${obj.itemId}" 在物品配置中不存在`).toBe(true);
      }
    }
  });

  it('explore 任务结构合法', () => {
    const exploreQuests = QUESTS.filter(q => q.type === 'explore');
    expect(exploreQuests.length, '应有多于 5 个 explore 任务').toBeGreaterThan(5);

    for (const quest of exploreQuests) {
      for (const obj of quest.objectives) {
        expect(obj.target, `任务 ${quest.id} 的 explore 目标 target 应 > 0`).toBeGreaterThan(0);
        // P17-026：explore 目标必须限定区域，否则任意区域的探索格都会计入进度
        expect(obj.locationId, `任务 ${quest.id} 的 explore 目标必须有 locationId`).toBeDefined();
        expect(typeof obj.locationId, `任务 ${quest.id} 的 locationId 应为字符串`).toBe('string');
        expect(obj.locationId!.length, `任务 ${quest.id} 的 locationId 不应为空`).toBeGreaterThan(0);
      }
    }
  });

  it('每个任务具备必要字段', () => {
    for (const q of QUESTS) {
      expect(q.id, '任务 id 不应为空').toBeTruthy();
      expect(q.title, `任务 ${q.id} title 不应为空`).toBeTruthy();
      expect(q.description, `任务 ${q.id} description 不应为空`).toBeTruthy();
      expect(q.objectives.length, `任务 ${q.id} 应至少有 1 个目标`).toBeGreaterThan(0);
      expect(q.levelRequirement, `任务 ${q.id} levelRequirement 应 > 0`).toBeGreaterThan(0);
      expect(q.xpReward, `任务 ${q.id} xpReward 应 > 0`).toBeGreaterThan(0);
      expect(q.boardId, `任务 ${q.id} boardId 不应为空`).toBeTruthy();
    }
  });

  it('collect 任务数量 >= 8', () => {
    const collectCount = QUESTS.filter(q => q.type === 'collect').length;
    expect(collectCount, 'collect 任务应不少于 8 个').toBeGreaterThanOrEqual(8);
  });

  it('explore 任务数量 >= 8', () => {
    const exploreCount = QUESTS.filter(q => q.type === 'explore').length;
    expect(exploreCount, 'explore 任务应不少于 8 个').toBeGreaterThanOrEqual(8);
  });
});

describe('P17-026 回归防线：任务链与 explore 地点限定', () => {
  it('每个任务板按 QUESTS 数组出现顺序串成线性任务链', () => {
    /** 按 boardId 分组，组内保持数组出现顺序 */
    const groups = new Map<string, typeof QUESTS>();
    for (const quest of QUESTS) {
      const group = groups.get(quest.boardId) ?? [];
      group.push(quest);
      groups.set(quest.boardId, group);
    }
    expect(groups.size, '应存在多个任务板').toBeGreaterThan(1);

    for (const [boardId, group] of groups) {
      group.forEach((quest, index) => {
        if (index === 0) {
          expect(quest.prerequisiteQuests, `任务板 ${boardId} 的首个任务 ${quest.id} 不应有前置任务`).toBeUndefined();
        } else {
          const prevId = group[index - 1].id;
          expect(quest.prerequisiteQuests, `任务 ${quest.id} 应配置前置任务`).toBeDefined();
          expect(
            quest.prerequisiteQuests,
            `任务 ${quest.id} 的前置任务应恰好指向前一个任务 ${prevId}`
          ).toEqual([prevId]);
        }
      });
    }
  });

  it('前置任务引用有效：存在、无自引用、无环', () => {
    const indexById = new Map(QUESTS.map((q, i) => [q.id, i]));

    for (const quest of QUESTS) {
      for (const pre of quest.prerequisiteQuests ?? []) {
        expect(indexById.has(pre), `任务 ${quest.id} 的前置任务 ${pre} 不存在于 QUESTS`).toBe(true);
        expect(pre, `任务 ${quest.id} 不应自引用`).not.toBe(quest.id);
        expect(
          indexById.get(pre)!,
          `任务 ${quest.id} 的前置任务 ${pre} 应出现在其之前（避免成环）`
        ).toBeLessThan(indexById.get(quest.id)!);
      }
    }
  });

  it('explore 目标必须限定 locationId 且存在于区域配置', () => {
    const locationIds = new Set(LOCATIONS.map(l => l.id));

    for (const quest of QUESTS.filter(q => q.type === 'explore')) {
      for (const obj of quest.objectives) {
        expect(obj.locationId, `任务 ${quest.id} 的 explore 目标必须限定 locationId`).toBeDefined();
        expect(
          locationIds.has(obj.locationId!),
          `任务 ${quest.id} 的 locationId "${obj.locationId}" 在 LOCATIONS 中不存在`
        ).toBe(true);
      }
    }
  });
});
