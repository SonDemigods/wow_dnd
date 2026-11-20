/**
 * @fileoverview referenceGraph 关联完整性检查单元测试
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { adminDbService } from '@/modules/admin/db';
import { db } from '@/modules/data/core';
import { errorReporter } from '@/utils/errorReport';
import { checkReferences, formatReferenceWarning } from '@/modules/admin/referenceGraph';

describe('referenceGraph 关联完整性检查', () => {
  beforeEach(async () => {
    await Promise.all([
      db.config_factions.clear(),
      db.config_races.clear(),
      db.config_classes.clear(),
      db.config_skills.clear(),
      // P15-933：新增引用关系涉及的表，一并清理避免用例间污染
      db.config_quests.clear(),
      db.config_locations.clear(),
      db.config_mobs.clear(),
      db.config_bosses.clear(),
      db.config_items.clear(),
      db.config_equipment_items.clear(),
      // P19-012：技能引用边的引用方表
      db.config_class_talents.clear(),
      db.config_set_definitions.clear(),
    ]);
  });

  describe('checkReferences', () => {
    it('无引用关系的表返回 hasReferences=false', async () => {
      // P15-933 后 config_items 已纳入引用图，改用图中确无入边的 config_shops 验证"无条目"分支
      const result = await checkReferences('config_shops', 'shop_1');
      expect(result.hasReferences).toBe(false);
      expect(result.details).toEqual([]);
    });

    it('阵营被种族引用时返回 hasReferences=true', async () => {
      // 插入一条引用 alliance 阵营的种族
      await adminDbService.add('config_races', {
        id: 'human',
        name: '人类',
        factionId: 'alliance',
      }, 'human');

      const result = await checkReferences('config_factions', 'alliance');
      expect(result.hasReferences).toBe(true);
      expect(result.details).toHaveLength(1);
      expect(result.details[0].table).toBe('config_races');
      expect(result.details[0].field).toBe('factionId');
      expect(result.details[0].count).toBe(1);
    });

    it('阵营被职业引用（数组字段 factionsIds）', async () => {
      await adminDbService.add('config_classes', {
        id: 'warrior',
        name: '战士',
        factionsIds: ['alliance', 'horde'],
      }, 'warrior');

      const result = await checkReferences('config_factions', 'alliance');
      expect(result.hasReferences).toBe(true);
      // config_races + config_classes 都可能引用
      const classRefs = result.details.find(d => d.table === 'config_classes');
      expect(classRefs).toBeDefined();
      expect(classRefs!.count).toBe(1);
    });

    it('未被任何表引用的记录返回 hasReferences=false', async () => {
      await adminDbService.add('config_races', {
        id: 'human',
        name: '人类',
        factionId: 'alliance',
      }, 'human');

      const result = await checkReferences('config_factions', 'horde');
      expect(result.hasReferences).toBe(false);
    });

    it('职业被技能引用（classRestriction 字段）', async () => {
      await adminDbService.add('config_skills', {
        id: 'skill_1',
        name: '斩击',
        classRestriction: 'warrior',
      }, 'skill_1');

      const result = await checkReferences('config_classes', 'warrior');
      expect(result.hasReferences).toBe(true);
      expect(result.details[0].table).toBe('config_skills');
    });

    // -------------------- P19-012：技能的删除引用边 --------------------
    it('P19-012：技能被天赋 active_unlock.skillId 引用（talents[].effects[] 嵌套路径）', async () => {
      await adminDbService.add('config_class_talents', {
        id: 'warrior_arms',
        classId: 'warrior',
        talents: [
          { id: 't1', name: '怒吼', tier: 1, maxRank: 1, effects: [{ type: 'active_unlock', skillId: 'warrior_roar' }] },
        ],
      }, 'warrior_arms');

      const result = await checkReferences('config_skills', 'warrior_roar');
      expect(result.hasReferences).toBe(true);
      expect(result.details.some(d => d.table === 'config_class_talents' && d.field === 'talents.effects.skillId')).toBe(true);
    });

    it('P19-012：技能被天赋 skill_enhance.targetSkill 引用', async () => {
      await adminDbService.add('config_class_talents', {
        id: 'mage_fire',
        classId: 'mage',
        talents: [
          { id: 't2', name: '烈焰强化', tier: 2, maxRank: 3, effects: [{ type: 'skill_enhance', targetSkill: 'mage_fireball', value: 0.2 }] },
        ],
      }, 'mage_fire');

      const result = await checkReferences('config_skills', 'mage_fireball');
      expect(result.hasReferences).toBe(true);
      expect(result.details.some(d => d.field === 'talents.effects.targetSkill')).toBe(true);
    });

    it('P19-012：技能被首领 skillPool 引用（删除后技能池被静默掏空）', async () => {
      await adminDbService.add('config_bosses', {
        id: 'dragon',
        name: '巨龙',
        skillPool: ['dragon_breath', 'tail_swipe'],
      }, 'dragon');

      const result = await checkReferences('config_skills', 'dragon_breath');
      expect(result.hasReferences).toBe(true);
      expect(result.details.some(d => d.table === 'config_bosses' && d.field === 'skillPool')).toBe(true);
    });

    it('P19-012：未被任何天赋 / 首领引用的技能可删除', async () => {
      await adminDbService.add('config_bosses', {
        id: 'dragon',
        name: '巨龙',
        skillPool: ['dragon_breath'],
      }, 'dragon');

      const result = await checkReferences('config_skills', 'unused_skill');
      expect(result.hasReferences).toBe(false);
    });

    it('P19-012：装备被套装部件 parts.itemId 引用（删除部件会把套装进度永久卡住）', async () => {
      await adminDbService.add('config_set_definitions', {
        id: 'warrior_t1',
        name: '铁壁套装',
        classRestriction: 'warrior',
        parts: [
          { slot: 'helm', itemId: 'warrior_helm_t1' },
          { slot: 'chest', itemId: 'warrior_chest_t1' },
        ],
        bonusTiers: [],
      }, 'warrior_t1');

      const result = await checkReferences('config_equipment_items', 'warrior_helm_t1');
      expect(result.hasReferences).toBe(true);
      expect(result.details.some(d => d.table === 'config_set_definitions' && d.field === 'parts.itemId')).toBe(true);
    });
  });

  // -------------------- P15-933：补全的引用关系 --------------------
  describe('checkReferences：P15-933 补全条目（mobs/bosses/items/equipment）', () => {
    it('被任务击杀目标（objectives.enemyId 嵌套路径）引用的怪物删除时报引用', async () => {
      // 1. Arrange：插入被 mob_poison_spider 引用的任务（与 data/config_quests.ts 同构）
      await adminDbService.add('config_quests', {
        id: 'q_kill',
        title: '讨伐毒蛛',
        type: 'kill',
        objectives: [{ key: 'kill_spider', type: 'kill', target: 5, enemyId: 'mob_poison_spider' }],
        levelRequirement: 1,
        xpReward: 80,
        goldReward: 40,
        boardId: 'teldrassil',
      }, 'q_kill');

      // 2. Act
      const result = await checkReferences('config_mobs', 'mob_poison_spider');

      // 3. Assert
      expect(result.hasReferences).toBe(true);
      expect(result.details).toHaveLength(1);
      expect(result.details[0].table).toBe('config_quests');
      expect(result.details[0].field).toBe('objectives.enemyId');
      expect(result.details[0].count).toBe(1);
    });

    it('未被任务引用的怪物删除时不报引用（嵌套路径不误报）', async () => {
      // 1. Arrange
      await adminDbService.add('config_quests', {
        id: 'q_kill',
        title: '讨伐毒蛛',
        type: 'kill',
        objectives: [{ key: 'kill_spider', type: 'kill', target: 5, enemyId: 'mob_poison_spider' }],
        boardId: 'teldrassil',
      }, 'q_kill');

      // 2. Act
      const result = await checkReferences('config_mobs', 'mob_gnoll');

      // 3. Assert
      expect(result.hasReferences).toBe(false);
    });

    it('被地点 Boss 分布（bosses 数组）引用的首领删除时报引用', async () => {
      // 1. Arrange：config_locations.bosses 为 string[]（与 data/config_locations.ts 同构）
      await adminDbService.add('config_locations', {
        id: 'the_barrens',
        name: '荒羽之地',
        type: 'location',
        bosses: ['boss_hogger', 'boss_murloc_chieftain'],
      }, 'the_barrens');

      // 2. Act
      const result = await checkReferences('config_bosses', 'boss_hogger');

      // 3. Assert
      expect(result.hasReferences).toBe(true);
      const locRefs = result.details.find(d => d.table === 'config_locations');
      expect(locRefs).toBeDefined();
      expect(locRefs!.field).toBe('bosses');
      expect(locRefs!.count).toBe(1);
    });

    it('被任务收集目标与物品奖励引用的物品删除时报引用', async () => {
      // 1. Arrange：objectives[].itemId（收集目标）+ itemRewards[].itemId（奖励）双引用
      await adminDbService.add('config_quests', {
        id: 'q_collect',
        title: '收集魔法粉尘',
        type: 'collect',
        objectives: [{ key: 'collect_dust', type: 'collect', target: 5, itemId: 'magic_dust' }],
        boardId: 'teldrassil',
      }, 'q_collect');
      await adminDbService.add('config_quests', {
        id: 'q_reward',
        title: '奖励发放',
        type: 'kill',
        objectives: [{ key: 'kill', type: 'kill', target: 1, enemyId: 'mob_gnoll' }],
        itemRewards: [{ itemId: 'magic_dust', count: 2 }],
        boardId: 'teldrassil',
      }, 'q_reward');

      // 2. Act
      const result = await checkReferences('config_items', 'magic_dust');

      // 3. Assert：同一引用表的不同字段分别计数
      expect(result.hasReferences).toBe(true);
      expect(result.details.some(d => d.table === 'config_quests' && d.field === 'objectives.itemId')).toBe(true);
      expect(result.details.some(d => d.table === 'config_quests' && d.field === 'itemRewards.itemId')).toBe(true);
    });

    it('被首领掉落（drops.itemId 嵌套路径）引用的装备模板删除时报引用', async () => {
      // 1. Arrange：与 data/config_bosses.ts 同构（boss 掉装备 mithril_sword）
      await adminDbService.add('config_bosses', {
        id: 'boss_dragon_whelp',
        name: '龙崽',
        drops: [{ itemId: 'mithril_sword', minAmount: 1, maxAmount: 2, dropRate: 1.0 }],
      }, 'boss_dragon_whelp');

      // 2. Act：删除被掉落的装备模板
      const result = await checkReferences('config_equipment_items', 'mithril_sword');

      // 3. Assert
      expect(result.hasReferences).toBe(true);
      const dropRefs = result.details.find(d => d.table === 'config_bosses');
      expect(dropRefs).toBeDefined();
      expect(dropRefs!.field).toBe('drops.itemId');
      expect(dropRefs!.count).toBe(1);
    });

    it('被怪物掉落引用的普通物品删除时报引用', async () => {
      // 1. Arrange
      await adminDbService.add('config_mobs', {
        id: 'mob_gnoll',
        name: '豺狼人',
        drops: [{ itemId: 'magic_dust', minAmount: 1, maxAmount: 1, dropRate: 0.3 }],
      }, 'mob_gnoll');

      // 2. Act
      const result = await checkReferences('config_items', 'magic_dust');

      // 3. Assert
      expect(result.hasReferences).toBe(true);
      expect(result.details.some(d => d.table === 'config_mobs' && d.field === 'drops.itemId')).toBe(true);
    });
  });

  // -------------------- P18-013：config_class_equipment 退出引用图 --------------------
  describe('checkReferences：P18-013 职业装备镜像表', () => {
    beforeEach(async () => {
      await Promise.all([
        db.config_class_equipment.clear(),
        db.config_equipment_items.clear(),
      ]);
    });

    it('删除职业不再被镜像表（config_class_equipment）的 classRestriction 阻断', async () => {
      // 1. Arrange：镜像表中存在引用 warrior 的职业专属装备（后台已不可编辑该表）
      await adminDbService.add('config_class_equipment', {
        id: 'warrior_sword_1',
        name: '战士之剑',
        classRestriction: ['warrior'],
      }, 'warrior_sword_1');

      // 2. Act
      const result = await checkReferences('config_classes', 'warrior');

      // 3. Assert：该表不参与引用门禁，否则删除会被改不动的行永久阻断
      expect(result.hasReferences).toBe(false);
      expect(result.details).toEqual([]);
    });

    it('删除套装定义时被装备表（config_equipment_items）的 setId 部件阻断', async () => {
      // 1. Arrange：套装部件与装备同表落库（initializer.initEquipmentItems）
      await adminDbService.add('config_equipment_items', {
        id: 'warrior_helm_1',
        name: '战士头盔',
        setId: 'warrior_might',
      }, 'warrior_helm_1');

      // 2. Act
      const result = await checkReferences('config_set_definitions', 'warrior_might');

      // 3. Assert：引用边由镜像表改指向运行时真正读取的装备表
      expect(result.hasReferences).toBe(true);
      const setIdRef = result.details.find(d => d.table === 'config_equipment_items');
      expect(setIdRef).toBeDefined();
      expect(setIdRef!.field).toBe('setId');
      expect(setIdRef!.count).toBe(1);
    });
  });

  // -------------------- P21-020：补三条高危删除边 --------------------

  describe('checkReferences：P21-020 补全的三条删除边', () => {
    it('删除小怪时被区域遭遇列表（config_locations.enemies）阻断', async () => {
      // 缺这条边的后果：删完区域遭遇为空，进区打不到怪、击杀类任务永久卡死且零提示
      await adminDbService.add('config_locations', {
        id: 'loc_1', name: '幽暗森林', enemies: ['mob_1', 'mob_2'],
      }, 'loc_1');

      const result = await checkReferences('config_mobs', 'mob_1');

      expect(result.hasReferences).toBe(true);
      const ref = result.details.find(d => d.table === 'config_locations');
      expect(ref?.field).toBe('enemies');
      expect(ref?.count).toBe(1);
    });

    it('删除小怪时被 Boss 阶段召唤目标（phases[].mechanics[].params.minionId）阻断', async () => {
      // 缺这条边的后果：useBossMechanics 的 `if (minion)` 静默不召唤，召唤机制整场空转
      await adminDbService.add('config_bosses', {
        id: 'boss_1',
        name: '亡者领主',
        phases: [{
          name: '亡者大军',
          hpThreshold: 0.6,
          mechanics: [{ type: 'summon_minions', intervalTurns: 2, params: { minionId: 'mob_1' } }],
        }],
      }, 'boss_1');

      const result = await checkReferences('config_mobs', 'mob_1');

      expect(result.hasReferences).toBe(true);
      const ref = result.details.find(d => d.table === 'config_bosses');
      expect(ref?.field).toBe('phases.mechanics.params.minionId');
      expect(ref?.count).toBe(1);
    });

    it('删除技能时被小怪技能池（config_mobs.skillPool）阻断', async () => {
      // 缺这条边的后果：小怪技能池被静默过滤，危险档小怪退化为纯普攻
      await adminDbService.add('config_mobs', {
        id: 'mob_9', name: '骷髅武士', skillPool: ['sk_dread'],
      }, 'mob_9');

      const result = await checkReferences('config_skills', 'sk_dread');

      expect(result.hasReferences).toBe(true);
      const ref = result.details.find(d => d.table === 'config_mobs');
      expect(ref?.field).toBe('skillPool');
      expect(ref?.count).toBe(1);
    });
  });

  // -------------------- P15-935：引用查询失败不再静默跳过 --------------------
  describe('checkReferences：P15-935 查询失败路径', () => {
    it('引用方表查询失败时上报 errorReporter 并计入 queryFailedTables', async () => {
      // 1. Arrange：静音 errorReporter（同时用于断言上报），模拟引用方表 config_quests 查询失败
      const reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
      const getAllSpy = vi
        .spyOn(adminDbService, 'getAll')
        .mockRejectedValue(new Error('模拟查询失败'));

      // 2. Act：删除怪物前检查引用
      const result = await checkReferences('config_mobs', 'mob_1');

      // 3. Assert：不静默跳过——失败表计入"引用未知"，且中文上报含表名
      expect(result.hasReferences).toBe(false);
      // P21-020：config_mobs 的引用边从 1 条补到 3 条（任务击杀目标 / 区域遭遇 /
      // Boss 阶段召唤目标），三条全部查询失败时都要计入"引用未知"
      expect(result.queryFailedTables).toEqual(['config_quests', 'config_locations', 'config_bosses']);
      expect(reportSpy).toHaveBeenCalledTimes(3);
      const reported = reportSpy.mock.calls.map(c => String((c[0] as Error).message)).join('\n');
      expect(reported).toContain('引用检查查询失败');
      for (const table of ['config_quests', 'config_locations', 'config_bosses']) {
        expect(reported).toContain(table);
      }

      // Cleanup
      getAllSpy.mockRestore();
      reportSpy.mockRestore();
    });
  });

  describe('formatReferenceWarning', () => {
    it('无引用时返回空字符串', () => {
      expect(formatReferenceWarning({ hasReferences: false, details: [] })).toBe('');
    });

    it('有引用时返回可读文本', () => {
      const text = formatReferenceWarning({
        hasReferences: true,
        details: [
          { table: 'config_races', field: 'factionId', count: 2 },
          { table: 'config_classes', field: 'factionsIds', count: 1 },
        ],
      });
      expect(text).toContain('种族');
      expect(text).toContain('职业');
      expect(text).toContain('2');
      expect(text).toContain('1');
    });

    it('P15-935：仅存在查询失败表时也输出保守拒绝文案', () => {
      // Arrange：未发现显式引用，但引用方表查询失败（引用状态未知）
      const result = {
        hasReferences: false,
        details: [],
        queryFailedTables: ['config_quests'],
      };

      // Act
      const text = formatReferenceWarning(result);

      // Assert：文案提示按保守拒绝，且包含失败表名供定位
      expect(text).toContain('引用查询失败按保守拒绝');
      expect(text).toContain('config_quests');
    });
  });
});
