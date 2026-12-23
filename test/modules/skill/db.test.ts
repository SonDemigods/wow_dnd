/**
 * @fileoverview 技能模块数据层（skill/db.ts）内存级 CRUD 测试
 *
 * 使用 fake-indexeddb 在内存中真实执行 Dexie 操作，覆盖：
 *  - saveSkillsData / getSkillsData / deleteSkillsData：角色技能表 char_skills 的 CRUD
 *    + 防御性校验（skills / skillBar.slots 非数组时回退默认值）
 *  - saveSkillTemplate / getSkillTemplate / getAllSkillTemplates / deleteSkillTemplate：
 *    技能模板表 config_skills 的 CRUD + toSkill 字段映射
 *  - getSkillTemplatesByClass：where('classRestriction').equals() 索引查询
 *  - getMonsterSkillTemplates：where('usableBy').anyOf('enemy','both') 查询
 *
 * 设计说明（遵循 code_rule 红线）：
 *  - 顶部 `import 'fake-indexeddb/auto'` 注入 IndexedDB shim
 *  - beforeEach 清空 char_skills 与 config_skills 两张表，避免用例间污染
 *  - 不 mock db service，确保 put/get/delete/toArray/where 真实执行
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { skillsDbService } from '@/modules/skill/db';
import { db } from '@/modules/data/core';
import type { Skill, SkillsData, SkillTemplateStorage, SkillBuffEffect } from '@/modules/skill/types';

// ==================== 测试数据构造 helper ====================

function makeSkill(o: Partial<Skill> = {}): Skill {
  return {
    id: 'skill-1',
    name: '猛击',
    icon: 'game-icons:sword-brandish',
    description: '对敌人造成物理伤害',
    mpCost: 5,
    type: 'physical_damage',
    effect: { type: 'physical_damage', value: 20 },
    unlockLevel: 1,
    ...o,
  } as Skill;
}

function makeSkillsData(o: Partial<SkillsData> = {}): SkillsData {
  return {
    characterId: 'char-1',
    skills: ['skill-1', 'skill-2'],
    skillBar: { slots: ['skill-1', null, null, null] },
    currentClass: 'warrior',
    updatedAt: 1700000000000,
    skillRanks: {},
    ...o,
  };
}

// ==================== 测试用例 ====================

describe('SkillsDbService - 技能数据层（fake-indexeddb 真实 CRUD）', () => {
  beforeEach(async () => {
    // 清空两张相关表，确保每个用例从空库开始
    await Promise.all([
      db.char_skills.clear(),
      db.config_skills.clear(),
    ]);
  });

  // -------------------- 角色技能表 char_skills --------------------

  describe('saveSkillsData / getSkillsData：角色技能数据读写', () => {
    it('保存后可读回完整数据', async () => {
      // Arrange
      const data = makeSkillsData();
      // Act
      await skillsDbService.saveSkillsData(data);
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert
      expect(result).toEqual(data);
    });

    it('角色不存在时返回默认空数据（skills=[]、slots 全空、currentClass=null）', async () => {
      // Arrange & Act
      const result = await skillsDbService.getSkillsData('non-existent');
      // Assert
      expect(result.characterId).toBe('non-existent');
      expect(result.skills).toEqual([]);
      expect(result.skillBar.slots).toEqual([null, null, null, null]);
      expect(result.currentClass).toBeNull();
      expect(result.updatedAt).toBeTypeOf('number');
    });
  });

  describe('getSkillsData 防御性校验', () => {
    it('skills 不是数组时回退为 []', async () => {
      // Arrange：直接写入损坏数据，模拟旧版本/数据异常
      await db.char_skills.put({
        characterId: 'char-1',
        skills: 'not-an-array',
        skillBar: { slots: [null, null, null, null] },
        currentClass: null,
        updatedAt: 1700000000000,
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert
      expect(result.skills).toEqual([]);
    });

    it('skillBar.slots 不是数组时回退为全空槽位', async () => {
      // Arrange：skillBar.slots 字段格式异常
      await db.char_skills.put({
        characterId: 'char-1',
        skills: ['skill-1'],
        skillBar: { slots: 'broken' },
        currentClass: 'warrior',
        updatedAt: 1700000000000,
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert
      expect(result.skillBar.slots).toEqual([null, null, null, null]);
      expect(result.skills).toEqual(['skill-1']);
    });

    // P15-422 修复：读档时槽位长度规范化为 4（不足补 null、超长截断），
    // 避免异常长度随下一次 persist 原样写回库被固化
    it('skillBar.slots 长度不足 4 时用 null 补齐', async () => {
      // Arrange：只有 2 个槽位的脏存档
      await db.char_skills.put({
        characterId: 'char-1',
        skills: ['skill-1'],
        skillBar: { slots: ['skill-1', 'skill-2'] },
        currentClass: 'warrior',
        updatedAt: 1700000000000,
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert：补齐为 4 槽，原有槽位顺序保持不变
      expect(result.skillBar.slots).toEqual(['skill-1', 'skill-2', null, null]);
    });

    it('skillBar.slots 长度超过 4 时截断多余槽位', async () => {
      // Arrange：6 个槽位的脏存档（含一个越界的非法 skillId）
      await db.char_skills.put({
        characterId: 'char-1',
        skills: ['skill-1'],
        skillBar: { slots: ['skill-1', 'skill-2', null, null, 'ghost-5', 'ghost-6'] },
        currentClass: 'warrior',
        updatedAt: 1700000000000,
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert：截断为前 4 槽，越界的幽灵槽位被丢弃
      expect(result.skillBar.slots).toEqual(['skill-1', 'skill-2', null, null]);
    });
  });

  describe('skillRanks 技能等级表（P17-010）', () => {
    it('保存后可读回 skillRanks（含多技能等级）', async () => {
      // Arrange
      const data = makeSkillsData({ skillRanks: { 'skill-1': 3, 'skill-2': 5 } });
      // Act
      await skillsDbService.saveSkillsData(data);
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert
      expect(result.skillRanks).toEqual({ 'skill-1': 3, 'skill-2': 5 });
    });

    it('脏值过滤：越界/非整数/非数字 rank 丢弃，合法条目保留', async () => {
      // Arrange：直接写入损坏数据（超上限、低于 1、非数字）
      await db.char_skills.put({
        characterId: 'char-1',
        skills: ['skill-1'],
        skillBar: { slots: [null, null, null, null] },
        currentClass: 'warrior',
        updatedAt: 1700000000000,
        skillRanks: { 'skill-1': 3, 'too-big': 99, 'too-small': -2, 'not-num': 'bad', '': 2, 'frac': 2.7 },
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert：2.7 向下取整为 2 合法保留；99/-2/'bad'/空键丢弃
      expect(result.skillRanks).toEqual({ 'skill-1': 3, 'frac': 2 });
    });

    it('skillRanks 非对象（字段损坏）时回退为 {}', async () => {
      // Arrange
      await db.char_skills.put({
        characterId: 'char-1',
        skills: ['skill-1'],
        skillBar: { slots: [null, null, null, null] },
        currentClass: 'warrior',
        updatedAt: 1700000000000,
        skillRanks: 'broken',
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert
      expect(result.skillRanks).toEqual({});
    });

    it('旧存档无 skillRanks 字段时回退为 {}（向后兼容）', async () => {
      // Arrange：不写 skillRanks 字段
      await db.char_skills.put({
        characterId: 'char-1',
        skills: ['skill-1'],
        skillBar: { slots: [null, null, null, null] },
        currentClass: 'warrior',
        updatedAt: 1700000000000,
      } as unknown as SkillsData);
      // Act
      const result = await skillsDbService.getSkillsData('char-1');
      // Assert
      expect(result.skillRanks).toEqual({});
    });
  });

  describe('deleteSkillsData：删除角色技能数据', () => {
    it('删除后 getSkillsData 返回默认空数据', async () => {
      // Arrange
      await skillsDbService.saveSkillsData(makeSkillsData());
      expect((await skillsDbService.getSkillsData('char-1')).skills).toHaveLength(2);
      // Act
      await skillsDbService.deleteSkillsData('char-1');
      // Assert
      const result = await skillsDbService.getSkillsData('char-1');
      expect(result.skills).toEqual([]);
      expect(result.skillBar.slots).toEqual([null, null, null, null]);
    });

    it('删除不存在记录不抛错', async () => {
      // Arrange & Act & Assert
      await expect(skillsDbService.deleteSkillsData('non-existent')).resolves.toBeUndefined();
    });
  });

  // -------------------- 技能模板表 config_skills --------------------

  describe('saveSkillTemplate / getSkillTemplate：模板读写与 toSkill 字段转换', () => {
    it('保存后可读回，字段类型被 toSkill 正确转换', async () => {
      // Arrange
      const skill = makeSkill({
        id: 'warrior_skill_1',
        name: '顺劈斩',
        targetType: 'all_enemies',
        usableBy: 'player',
        cooldown: 3,
      });
      await skillsDbService.saveSkillTemplate(skill, 'warrior');
      // Act
      const result = await skillsDbService.getSkillTemplate('warrior_skill_1');
      // Assert
      expect(result).not.toBeNull();
      expect(result!.id).toBe('warrior_skill_1');
      expect(result!.name).toBe('顺劈斩');
      expect(result!.type).toBe('physical_damage');
      expect(result!.effect).toEqual({ type: 'physical_damage', value: 20 });
      expect(result!.targetType).toBe('all_enemies');
      expect(result!.usableBy).toBe('player');
      expect(result!.cooldown).toBe(3);
    });

    it('dispel 字段经白名单保存后读回不丢失（P17-006）', async () => {
      // Arrange：驱散技能（含 dispel 配置）
      const skill = makeSkill({
        id: 'priest_dispel_magic',
        name: '驱散',
        dispel: { kind: 'debuff', count: 2 },
      });
      await skillsDbService.saveSkillTemplate(skill, 'priest');
      // Act
      const result = await skillsDbService.getSkillTemplate('priest_dispel_magic');
      // Assert：P15-420 白名单教训——新字段必须进保存映射，否则读回退化丢失
      expect(result!.dispel).toEqual({ kind: 'debuff', count: 2 });
    });

    it('模板不存在时 getSkillTemplate 返回 null', async () => {
      // Arrange & Act
      const result = await skillsDbService.getSkillTemplate('non-existent');
      // Assert
      expect(result).toBeNull();
    });

    it('effect 缺失时默认为物理伤害回退（value=0）', async () => {
      // Arrange：直接写入缺失 effect 的模板，模拟旧版本数据
      await db.config_skills.put({
        id: 'no-effect',
        name: '无效果技能',
        icon: 'icon',
        description: '',
        mpCost: 0,
        type: 'physical_damage',
        unlockLevel: 1,
        classRestriction: null,
      } as unknown as SkillTemplateStorage);
      // Act
      const result = await skillsDbService.getSkillTemplate('no-effect');
      // Assert
      expect(result).not.toBeNull();
      expect(result!.effect).toEqual({ type: 'physical_damage', value: 0 });
    });

    it('buffs 为 null 时转换为 undefined', async () => {
      // Arrange：直接写入 buffs=null 的模板
      await db.config_skills.put({
        id: 'buff-null',
        name: '增益技能',
        icon: 'icon',
        description: '',
        mpCost: 5,
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        unlockLevel: 1,
        classRestriction: null,
        buffs: null,
      } as unknown as SkillTemplateStorage);
      // Act
      const result = await skillsDbService.getSkillTemplate('buff-null');
      // Assert
      expect(result).not.toBeNull();
      expect(result!.buffs).toBeUndefined();
    });

    it('buffs 正常数组时被浅拷贝返回', async () => {
      // Arrange
      const buffs: SkillBuffEffect[] = [
        { type: 'attack_up', value: 10, turns: 3 },
      ];
      const skill = makeSkill({
        id: 'buff-normal',
        type: 'buff',
        effect: { type: 'buff', value: 0 },
        buffs,
      });
      await skillsDbService.saveSkillTemplate(skill);
      // Act
      const result = await skillsDbService.getSkillTemplate('buff-normal');
      // Assert
      expect(result!.buffs).toEqual([{ type: 'attack_up', value: 10, turns: 3 }]);
    });

    it('cooldown 为 0 时保持 0（用 ?? 而非 ||，避免误判为 falsy）', async () => {
      // Arrange
      const skill = makeSkill({ id: 'zero-cd', cooldown: 0 });
      await skillsDbService.saveSkillTemplate(skill);
      // Act
      const result = await skillsDbService.getSkillTemplate('zero-cd');
      // Assert
      expect(result!.cooldown).toBe(0);
    });

    it('cooldown 未提供时默认为 0', async () => {
      // Arrange：saveSkillTemplate 内部 cooldown ?? 0，未提供则存 0
      const skill = makeSkill({ id: 'default-cd' });
      await skillsDbService.saveSkillTemplate(skill);
      // Act
      const result = await skillsDbService.getSkillTemplate('default-cd');
      // Assert
      expect(result!.cooldown).toBe(0);
    });
  });

  // P15-415 修复：classRestriction 三态语义（未传=保留库内原值 / null=清除 / 字符串=设为该职业专属）
  describe('saveSkillTemplate：classRestriction 三态语义（P15-415）', () => {
    it('未传 classRestriction 时保留库内原职业限制', async () => {
      // Arrange：先写入带职业限制的模板
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-1', name: '猛击' }), 'warrior');
      // Act：模拟"编辑一次名称"这类不带职业字段的保存
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-1', name: '猛击·改' }));
      // Assert：职业限制未被抹掉
      const stored = await db.config_skills.get('s-1');
      expect(stored!.classRestriction).toBe('warrior');
      expect(stored!.name).toBe('猛击·改');
    });

    it('显式传 null 时清除职业限制（全职业可用）', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-2' }), 'warrior');
      // Act
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-2' }), null);
      // Assert
      const stored = await db.config_skills.get('s-2');
      expect(stored!.classRestriction).toBeNull();
    });

    it('传字符串时设置为该职业专属（可改写既有职业）', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-3' }), 'warrior');
      // Act
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-3' }), 'mage');
      // Assert
      const stored = await db.config_skills.get('s-3');
      expect(stored!.classRestriction).toBe('mage');
    });

    it('库内无记录且未传 classRestriction 时写入 null（新模板默认全职业）', async () => {
      // Arrange & Act
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-4' }));
      // Assert
      const stored = await db.config_skills.get('s-4');
      expect(stored!.classRestriction).toBeNull();
    });

    it('未传 classRestriction 时仍可通过职业查询命中（保留限制生效）', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-5' }), 'warrior');
      // Act：不带职业参数再保存一次
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 's-5' }));
      // Assert：mage 查询不应命中，warrior 查询应命中
      expect(await skillsDbService.getSkillTemplatesByClass('mage')).toHaveLength(0);
      expect(await skillsDbService.getSkillTemplatesByClass('warrior')).toHaveLength(1);
    });
  });

  // P15-420 修复：saveSkillTemplate 字段白名单补齐 requiresActivePet / specialAction /
  // scalingResource / scalingMultiplier / generatesResource，
  // 原白名单漏项导致后台保存一次就把这些字段静默抹掉
  describe('saveSkillTemplate：宠物联动与资源缩放字段不丢失（P15-420）', () => {
    it('5 个字段保存后读回完整保留', async () => {
      // Arrange：带全部 5 个易丢字段的模板
      const skill = makeSkill({
        id: 'rogue_finisher',
        name: '终结碎击',
        requiresActivePet: true,
        specialAction: 'summon_pet',
        scalingResource: 'combo_point',
        scalingMultiplier: 2.5,
        generatesResource: { type: 'combo_point', amount: 2 },
      });
      await skillsDbService.saveSkillTemplate(skill, 'rogue');
      // Act
      const result = await skillsDbService.getSkillTemplate('rogue_finisher');
      // Assert：运行时对象字段读回不丢
      expect(result).not.toBeNull();
      expect(result!.requiresActivePet).toBe(true);
      expect(result!.specialAction).toBe('summon_pet');
      expect(result!.scalingResource).toBe('combo_point');
      expect(result!.scalingMultiplier).toBe(2.5);
      expect(result!.generatesResource).toEqual({ type: 'combo_point', amount: 2 });
      // Assert：库内原始行同样保留（白名单未漏项）
      const stored = await db.config_skills.get('rogue_finisher');
      expect(stored!.scalingResource).toBe('combo_point');
      expect(stored!.generatesResource).toEqual({ type: 'combo_point', amount: 2 });
    });

    it('读回后再次保存（模拟后台编辑一次名称）字段仍不丢', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(
        makeSkill({
          id: 'monk_finisher',
          scalingResource: 'combo_point',
          scalingMultiplier: 1.5,
          requiresActivePet: false,
        }),
        'monk',
      );
      // Act：读回 → 改名 → 原样保存（后台典型操作路径）
      const loaded = await skillsDbService.getSkillTemplate('monk_finisher');
      await skillsDbService.saveSkillTemplate({ ...loaded!, name: '终结碎击·改' });
      // Assert：字段未因这次保存被抹掉
      const again = await skillsDbService.getSkillTemplate('monk_finisher');
      expect(again!.name).toBe('终结碎击·改');
      expect(again!.scalingResource).toBe('combo_point');
      expect(again!.scalingMultiplier).toBe(1.5);
      expect(again!.requiresActivePet).toBe(false);
    });
  });

  describe('getAllSkillTemplates：批量读取', () => {
    it('空表返回空数组', async () => {
      // Arrange & Act
      const result = await skillsDbService.getAllSkillTemplates();
      // Assert
      expect(result).toEqual([]);
    });

    it('多模板全部返回，且字段被 toSkill 转换', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'a', name: 'A' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'b', name: 'B' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'c', name: 'C' }));
      // Act
      const result = await skillsDbService.getAllSkillTemplates();
      // Assert
      expect(result).toHaveLength(3);
      const ids = result.map(s => s.id).sort();
      expect(ids).toEqual(['a', 'b', 'c']);
    });
  });

  describe('getSkillTemplatesByClass：按职业索引查询', () => {
    it('使用 classRestriction 索引，只返回指定职业的技能', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'w-1' }), 'warrior');
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'w-2' }), 'warrior');
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'm-1' }), 'mage');
      // Act
      const result = await skillsDbService.getSkillTemplatesByClass('warrior');
      // Assert
      expect(result).toHaveLength(2);
      const ids = result.map(s => s.id).sort();
      expect(ids).toEqual(['w-1', 'w-2']);
    });

    it('该职业无技能时返回空数组', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'w-1' }), 'warrior');
      // Act
      const result = await skillsDbService.getSkillTemplatesByClass('mage');
      // Assert
      expect(result).toEqual([]);
    });

    it('classRestriction 为 null（通用技能）会被所有职业查询命中（P1-18 修复）', async () => {
      // Arrange：不传 classRestriction 时存储为 null
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'common-1' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'w-1' }), 'warrior');
      // Act
      const result = await skillsDbService.getSkillTemplatesByClass('warrior');
      // Assert：P1-18 修复后，通用技能（classRestriction=null）也会被命中
      expect(result).toHaveLength(2);
      const ids = result.map(s => s.id).sort();
      expect(ids).toEqual(['common-1', 'w-1']);
    });

    it('usableBy=enemy 的怪物技能不会被 getSkillTemplatesByClass 返回', async () => {
      // Arrange：怪物技能 classRestriction=null + usableBy=enemy
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'monster-1', usableBy: 'enemy' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'w-1' }), 'warrior');
      // Act
      const result = await skillsDbService.getSkillTemplatesByClass('warrior');
      // Assert：怪物技能虽 classRestriction=null，但 usableBy=enemy 应被排除
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('w-1');
    });
  });

  describe('getMonsterSkillTemplates：怪物技能查询', () => {
    it('返回 usableBy 为 enemy 或 both 的技能', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'p-1', usableBy: 'player' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'e-1', usableBy: 'enemy' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'b-1', usableBy: 'both' }));
      // Act
      const result = await skillsDbService.getMonsterSkillTemplates();
      // Assert
      expect(result).toHaveLength(2);
      const ids = result.map(s => s.id).sort();
      expect(ids).toEqual(['b-1', 'e-1']);
    });

    it('无怪物技能时返回空数组', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'p-1', usableBy: 'player' }));
      // Act
      const result = await skillsDbService.getMonsterSkillTemplates();
      // Assert
      expect(result).toEqual([]);
    });
  });

  describe('deleteSkillTemplate：删除模板', () => {
    it('删除后 getSkillTemplate 返回 null', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'del' }));
      expect(await skillsDbService.getSkillTemplate('del')).not.toBeNull();
      // Act
      await skillsDbService.deleteSkillTemplate('del');
      // Assert
      expect(await skillsDbService.getSkillTemplate('del')).toBeNull();
    });

    it('删除不影响其他模板', async () => {
      // Arrange
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'a' }));
      await skillsDbService.saveSkillTemplate(makeSkill({ id: 'b' }));
      // Act
      await skillsDbService.deleteSkillTemplate('a');
      // Assert
      expect(await skillsDbService.getSkillTemplate('a')).toBeNull();
      expect(await skillsDbService.getSkillTemplate('b')).not.toBeNull();
      expect(await skillsDbService.getAllSkillTemplates()).toHaveLength(1);
    });

    it('删除不存在的模板不抛错', async () => {
      // Arrange & Act & Assert
      await expect(skillsDbService.deleteSkillTemplate('non-existent')).resolves.toBeUndefined();
    });
  });
});
