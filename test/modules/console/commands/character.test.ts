/**
 * @fileoverview 角色类控制台命令单元测试（QA-1）
 *
 * 覆盖 character 命令子模块的 10 个命令：
 *   stats / gold / exp / hp / mp / heal / level / resurrect / buff / resetChar
 *
 * Mock 策略：
 *  - 全量 mock useCharacterStore（gainGold/setHp/setMp/gainExp/reset/applyBonus/resurrect 等）
 *  - 通过 @/modules/console/commands/character 触发命令注册
 *  - 直接调用 exec() 验证命令行为，不依赖 window.cmd 挂载
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestPinia } from '../../../utils/setup';
import { eventBus, GameEvents } from '@/modules/bus';

// ==================== Mock ====================

/**
 * P15-950：level 降级链路会调用真实 talentStore（updateLevel / canUnlearn / unlearn），
 * 天赋 service 依赖 configCache 读取天赋树，故此处以固定夹具替换配置缓存。
 */
const { warriorTalentTrees } = vi.hoisted(() => ({
  warriorTalentTrees: [
    {
      id: 'warrior_fire',
      name: '火焰',
      classId: 'warrior',
      icon: 'game-icons:flame',
      description: '测试天赋树',
      talents: [
        {
          id: 'w_t1',
          name: '强化力量',
          description: '',
          icon: 'game-icons:strength',
          tier: 1,
          maxRank: 2,
          effects: [{ type: 'stat_bonus', stat: 'str', valuePerRank: 1 }],
        },
        {
          id: 'w_t2',
          name: '强化敏捷',
          description: '',
          icon: 'game-icons:agility',
          tier: 2,
          maxRank: 2,
          requires: ['w_t1'],
          effects: [],
        },
      ],
    },
  ],
}));

vi.mock('@/modules/config', () => ({
  configCache: {
    getTalentTreesByClassId: (classId: string) =>
      classId === 'warrior' ? warriorTalentTrees : [],
    getTalentById: (talentId: string) => {
      for (const tree of warriorTalentTrees) {
        const talent = tree.talents.find(t => t.id === talentId);
        if (talent) return { talent, tree };
      }
      return undefined;
    },
    loadTalentTrees: vi.fn(() => Promise.resolve()),
    loadAll: vi.fn(() => Promise.resolve()),
  },
}));

const characterMock = {
  getCharacterData: vi.fn(),
  gainGold: vi.fn().mockResolvedValue(undefined),
  gainExp: vi.fn().mockResolvedValue(undefined),
  setHp: vi.fn().mockResolvedValue(undefined),
  setMp: vi.fn().mockResolvedValue(undefined),
  reset: vi.fn().mockResolvedValue(undefined),
  resurrect: vi.fn().mockResolvedValue(undefined),
  applyBonus: vi.fn().mockResolvedValue(undefined),
  removeBonus: vi.fn().mockResolvedValue(undefined),
  persistCharacter: vi.fn().mockResolvedValue(undefined),
  character: null as Record<string, unknown> | null,
  level: 1,
  currentCharacterId: 'c1',
  bonusStats: {},
  effectiveStats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  attributes: {
    physicalAttack: 5, physicalDefense: 5,
    magicAttack: 5, magicDefense: 5,
    critChance: 5, dodgeChance: 5,
  },
};

vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => characterMock,
}));

// 触发 character 命令注册
import '@/modules/console/commands/character';
import { exec, getCommands } from '@/modules/console/framework';
import { useTalentStore } from '@/modules/character/talents';

// ==================== 测试用例 ====================

describe('console/commands/character - 角色类命令', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // P15-950：level 降级链路使用真实 talentStore，需要激活 Pinia
    createTestPinia();
    eventBus.clearAll();
    // 重置 character mock 的 level 默认值
    characterMock.level = 1;
    characterMock.currentCharacterId = 'c1';
    // P11-503：level 降级命令按 store.character 重算等级/点数
    // P14-715：降级后调用 recalculateHpMp，需提供完整字段
    const zeroStats = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    characterMock.character = {
      id: 'c1', name: 'Hero',
      level: 5, exp: 100, expToNextLevel: 500,
      hp: 50, maxHp: 100, mana: 30, maxMana: 60, gold: 200,
      factionId: 'alliance', raceId: 'human', classId: 'warrior',
      stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
      potionStats: { ...zeroStats },
      allocatedStats: { ...zeroStats },
      unallocatedPoints: 0,
      talentAllocations: {},
    };
    // 与真实 store 对齐：getCharacterData 与 character 同源
    // （talentStore.unlearn 会经 getCharacterData 回写 character，两者不同源会丢字段）
    characterMock.getCharacterData.mockImplementation(() => characterMock.character);
  });

  // -------------------- stats --------------------
  describe('stats - 显示角色属性', () => {
    it('无角色时返回失败', async () => {
      characterMock.getCharacterData.mockReturnValue(null);
      const result = await exec('stats');
      expect(result).toEqual({ success: false, message: '当前没有选中角色' });
    });

    it('有角色时输出属性面板', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const result = await exec('stats');
      expect(result.success).toBe(true);
      expect(result.message).toContain('已在上方显示角色完整属性');
      // 验证调用了多次 console.log（属性面板多行输出）
      expect(logSpy.mock.calls.length).toBeGreaterThan(5);
      logSpy.mockRestore();
    });
  });

  // -------------------- gold --------------------
  describe('gold - 添加金币', () => {
    it('有效数量时调用 gainGold', async () => {
      const result = await exec('gold 100');
      expect(result).toEqual({ success: true, message: '已添加 100 金币' });
      expect(characterMock.gainGold).toHaveBeenCalledWith(100);
    });

    it('负数返回失败（P11-506：gold 需正整数）', async () => {
      const result = await exec('gold -50');
      expect(result.success).toBe(false);
      expect(result.message).toBe('请输入有效的正整数');
      expect(characterMock.gainGold).not.toHaveBeenCalled();
    });

    it('非数字参数返回失败', async () => {
      const result = await exec('gold abc');
      expect(result).toEqual({ success: false, message: '请输入有效的正整数' });
      expect(characterMock.gainGold).not.toHaveBeenCalled();
    });

    it('缺少参数时 parseInt 返回 NaN 失败', async () => {
      const result = await exec('gold');
      expect(result.success).toBe(false);
      expect(result.message).toBe('请输入有效的正整数');
    });
  });

  // -------------------- exp --------------------
  describe('exp - 添加经验值', () => {
    it('有效正整数时调用 gainExp', async () => {
      const result = await exec('exp 500');
      expect(result.success).toBe(true);
      expect(result.message).toBe('已添加 500 经验值');
      expect(characterMock.gainExp).toHaveBeenCalledWith(500);
    });

    it('0 经验值返回失败（必须为正整数）', async () => {
      const result = await exec('exp 0');
      expect(result).toEqual({ success: false, message: '请输入有效的正整数' });
      expect(characterMock.gainExp).not.toHaveBeenCalled();
    });

    it('负数经验值返回失败', async () => {
      const result = await exec('exp -100');
      expect(result).toEqual({ success: false, message: '请输入有效的正整数' });
    });

    it('非数字参数返回失败', async () => {
      const result = await exec('exp abc');
      expect(result).toEqual({ success: false, message: '请输入有效的正整数' });
    });

    it('升级时消息包含等级变化', async () => {
      characterMock.level = 5;
      // 模拟 gainExp 后 level 变为 7
      characterMock.gainExp.mockImplementationOnce(async () => {
        characterMock.level = 7;
      });
      const result = await exec('exp 1000');
      expect(result.success).toBe(true);
      expect(result.message).toContain('从 5 级升到 7 级');
    });
  });

  // -------------------- hp --------------------
  describe('hp - 设置生命值', () => {
    it('有效数值时调用 setHp', async () => {
      const result = await exec('hp 80');
      expect(result).toEqual({ success: true, message: '生命值已设置为 80' });
      expect(characterMock.setHp).toHaveBeenCalledWith(80);
    });

    it('非数字参数返回失败', async () => {
      const result = await exec('hp xyz');
      expect(result).toEqual({ success: false, message: '请输入有效的数字' });
    });
  });

  // -------------------- mp --------------------
  describe('mp - 设置法力值', () => {
    it('有效数值时调用 setMp', async () => {
      const result = await exec('mp 50');
      expect(result).toEqual({ success: true, message: '法力值已设置为 50' });
      expect(characterMock.setMp).toHaveBeenCalledWith(50);
    });

    it('非数字参数返回失败', async () => {
      const result = await exec('mp foo');
      expect(result).toEqual({ success: false, message: '请输入有效的数字' });
    });
  });

  // -------------------- heal --------------------
  describe('heal - 满血满蓝', () => {
    it('无角色时返回失败', async () => {
      characterMock.getCharacterData.mockReturnValue(null);
      const result = await exec('heal');
      expect(result).toEqual({ success: false, message: '当前没有选中角色' });
    });

    it('有角色时恢复至 maxHp/maxMana', async () => {
      const result = await exec('heal');
      expect(result.success).toBe(true);
      expect(result.message).toContain('已恢复满 HP(100) 和 MP(60)');
      expect(characterMock.setHp).toHaveBeenCalledWith(100);
      expect(characterMock.setMp).toHaveBeenCalledWith(60);
    });
  });

  // -------------------- level --------------------
  describe('level - 设置等级', () => {
    it('非数字返回失败', async () => {
      const result = await exec('level abc');
      expect(result.success).toBe(false);
      expect(result.message).toContain('等级必须在 1');
    });

    it('等级 < 1 返回失败', async () => {
      const result = await exec('level 0');
      expect(result.success).toBe(false);
    });

    it('等级 > MAX_LEVEL 返回失败', async () => {
      const result = await exec('level 999');
      expect(result.success).toBe(false);
    });

    it('目标等级等于当前等级时直接返回成功', async () => {
      characterMock.level = 5;
      const result = await exec('level 5');
      expect(result).toEqual({ success: true, message: '当前已经是 5 级' });
      expect(characterMock.reset).not.toHaveBeenCalled();
      expect(characterMock.gainExp).not.toHaveBeenCalled();
    });

    it('降低等级时仅调整等级和经验值（P11-503：不调用 reset）', async () => {
      characterMock.level = 10;
      const result = await exec('level 3');
      expect(result.success).toBe(true);
      expect(characterMock.reset).not.toHaveBeenCalled();
      expect(characterMock.persistCharacter).toHaveBeenCalled();
    });

    it('升高等级时直接累加差额经验', async () => {
      characterMock.level = 5;
      const result = await exec('level 8');
      expect(result.success).toBe(true);
      expect(characterMock.reset).not.toHaveBeenCalled();
      expect(characterMock.gainExp).toHaveBeenCalled();
    });

    // -------------------- P15-950：降级重算预算 --------------------
    describe('降级重算升级点与天赋点预算（P15-950）', () => {
      /** 构造降级链路需要的完整角色字段（缺字段会掩盖重算逻辑） */
      function makeCharacter(overrides: Record<string, unknown> = {}): Record<string, unknown> {
        const zero = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
        return {
          id: 'c1', name: 'Hero', gold: 200,
          factionId: 'alliance', raceId: 'human', classId: 'warrior',
          level: 20, exp: 0, expToNextLevel: 0,
          hp: 100, maxHp: 100, mana: 50, maxMana: 50,
          stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
          potionStats: { ...zero },
          allocatedStats: { ...zero },
          unallocatedPoints: 57,
          talentAllocations: {},
          ...overrides,
        };
      }

      it('未超预算时按新等级重算 unallocatedPoints 并保留已分配属性', async () => {
        // Arrange
        characterMock.level = 20;
        characterMock.character = makeCharacter({
          allocatedStats: { str: 6, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
          unallocatedPoints: 51,
        });
        const talentStore = useTalentStore();
        await talentStore.initialize('warrior', 20, { w_t1: 2, w_t2: 1 });
        expect(talentStore.totalPoints).toBe(22);

        // Act
        const result = await exec('level 12');

        // Assert：预算 (12-1)*3=33，已分配 6 → 未分配 27；天赋上限 (12-10+1)*2=6
        expect(result.success).toBe(true);
        const char = characterMock.character as Record<string, unknown>;
        expect(char.level).toBe(12);
        expect(char.exp).toBe(0);
        expect(char.unallocatedPoints).toBe(27);
        expect(char.allocatedStats).toEqual({ str: 6, dex: 0, con: 0, int: 0, wis: 0, cha: 0 });
        expect(talentStore.totalPoints).toBe(6);
        expect(talentStore.spentPoints).toBe(3);
        expect(characterMock.persistCharacter).toHaveBeenCalled();
      });

      it('超预算时回收属性点并逐点回收天赋点', async () => {
        // Arrange：等级 20 已分配 30 属性点 + 4 天赋点，降到 5 级预算仅 12 点 / 0 天赋点
        characterMock.level = 20;
        characterMock.character = makeCharacter({
          allocatedStats: { str: 20, dex: 10, con: 0, int: 0, wis: 0, cha: 0 },
          unallocatedPoints: 27,
          talentAllocations: { w_t1: 2, w_t2: 2 },
        });
        const talentStore = useTalentStore();
        await talentStore.initialize('warrior', 20, { w_t1: 2, w_t2: 2 });
        expect(talentStore.spentPoints).toBe(4);

        // Act
        const result = await exec('level 5');

        // Assert
        expect(result.success).toBe(true);
        const char = characterMock.character as Record<string, unknown>;
        expect(char.unallocatedPoints).toBe(12);
        expect(char.allocatedStats).toEqual({ str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 });
        expect(talentStore.totalPoints).toBe(0);
        expect(talentStore.spentPoints).toBe(0);
        expect(talentStore.allocations).toEqual({});
        expect(result.message).toContain('回收超预算天赋点 4');
      });

      it('降级后发送 CHARACTER_LEVEL_UP 事件', async () => {
        // Arrange
        const onLevelUp = vi.fn();
        eventBus.on(GameEvents.CHARACTER_LEVEL_UP, onLevelUp);
        characterMock.level = 10;

        // Act
        await exec('level 3');

        // Assert
        expect(onLevelUp).toHaveBeenCalledWith({ oldLevel: 10, newLevel: 3 });
        eventBus.off(GameEvents.CHARACTER_LEVEL_UP, onLevelUp);
      });
    });
  });

  // -------------------- resurrect --------------------
  describe('resurrect - 复活角色', () => {
    it('无选中角色时返回失败', async () => {
      characterMock.currentCharacterId = '';
      const result = await exec('resurrect');
      expect(result).toEqual({ success: false, message: '当前没有选中角色' });
    });

    it('有选中角色时调用 resurrect', async () => {
      const result = await exec('resurrect');
      expect(result.success).toBe(true);
      expect(result.message).toContain('角色已复活');
      expect(characterMock.resurrect).toHaveBeenCalled();
    });
  });

  // -------------------- buff --------------------
  describe('buff - 属性加成', () => {
    it('缺少参数时返回用法提示', async () => {
      const result = await exec('buff str');
      expect(result.success).toBe(false);
      expect(result.message).toContain('用法: buff <属性名> <数值>');
    });

    it('无效属性返回失败', async () => {
      const result = await exec('buff unknown 10');
      expect(result.success).toBe(false);
      expect(result.message).toContain('无效属性: unknown');
    });

    it('非数值返回失败', async () => {
      const result = await exec('buff str abc');
      expect(result.success).toBe(false);
      expect(result.message).toBe('请输入有效的数值');
    });

    it('有效属性与数值时调用 applyBonus', async () => {
      const result = await exec('buff str 10');
      expect(result).toEqual({ success: true, message: '已应用加成: str+10' });
      expect(characterMock.applyBonus).toHaveBeenCalledWith({ str: 10 });
    });

    it('支持全部 6 种基础属性', async () => {
      const attrs = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
      for (const attr of attrs) {
        const result = await exec(`buff ${attr} 5`);
        expect(result.success).toBe(true);
      }
    });

    it('属性名大小写不敏感', async () => {
      const result = await exec('buff STR 10');
      expect(result.success).toBe(true);
      expect(characterMock.applyBonus).toHaveBeenCalledWith({ str: 10 });
    });
  });

  // -------------------- resetChar --------------------
  describe('resetChar - 重置角色', () => {
    it('无选中角色时返回失败', async () => {
      characterMock.currentCharacterId = '';
      const result = await exec('resetChar');
      expect(result).toEqual({ success: false, message: '当前没有选中角色' });
    });

    it('有选中角色时调用 reset', async () => {
      const result = await exec('resetChar');
      expect(result).toEqual({ success: true, message: '角色已重置为初始状态' });
      expect(characterMock.reset).toHaveBeenCalled();
    });
  });

  // -------------------- 注册验证 --------------------
  describe('命令注册验证', () => {
    it('character 类命令全部已注册', () => {
      const expected = ['stats', 'gold', 'exp', 'hp', 'mp', 'heal', 'level', 'resurrect', 'buff', 'resetchar'];
      for (const name of expected) {
        expect(getCommands().has(name)).toBe(true);
      }
    });
  });
});
