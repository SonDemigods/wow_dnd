/**
 * @fileoverview 天赋类控制台命令单元测试（P17-030）
 *
 * 覆盖 talent 命令的 4 个子命令：
 *   默认面板 / learn / unlearn / reset
 *
 * Mock 策略：
 *  - 全量 mock useCharacterStore（getCharacterData 供 requireCharacter 判定）
 *  - 全量 mock useTalentStore（learn/unlearn/resetAllAllocations/getTalentRank/面板字段）
 *  - 通过 @/modules/console/commands/talent 触发命令注册
 *  - 直接调用 exec() 验证命令行为，不依赖 window.cmd 挂载
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ==================== Mock ====================

const characterMock = {
  getCharacterData: vi.fn(),
};

vi.mock('@/modules/character/store', () => ({
  useCharacterStore: () => characterMock,
}));

interface MockTalentNode {
  id: string;
  name: string;
  tier: number;
  col?: number;
  maxRank: number;
}

const talentMock = {
  learn: vi.fn(),
  unlearn: vi.fn(),
  resetAllAllocations: vi.fn().mockResolvedValue(undefined),
  getTalentRank: vi.fn(() => 0),
  availablePoints: 5,
  totalPoints: 10,
  spentPoints: 5,
  talentTrees: [] as Array<{ id: string; name: string; talents: MockTalentNode[] }>,
};

vi.mock('@/modules/character/talents', () => ({
  useTalentStore: () => talentMock,
}));

// 触发 talent 命令注册
import '@/modules/console/commands/talent';
import { exec, getCommands } from '@/modules/console/framework';

// ==================== 测试用例 ====================

describe('console/commands/talent - 天赋类命令', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    talentMock.talentTrees = [];
    talentMock.getTalentRank.mockReturnValue(0);
    talentMock.availablePoints = 5;
    talentMock.totalPoints = 10;
    talentMock.spentPoints = 5;
    characterMock.getCharacterData.mockReturnValue({ name: 'TestHero', level: 12 });
  });

  // -------------------- 命令注册验证 --------------------
  describe('命令注册验证', () => {
    it('talent 命令已注册', () => {
      expect(getCommands().has('talent')).toBe(true);
    });

    it('命令定义包含正确的元数据', () => {
      const cmd = getCommands().get('talent');
      expect(cmd).toBeDefined();
      expect(cmd!.category).toBe('character');
      expect(cmd!.description).toContain('天赋');
      expect(cmd!.usage).toContain('learn');
      expect(cmd!.usage).toContain('unlearn');
      expect(cmd!.usage).toContain('reset');
    });
  });

  // -------------------- 无角色 --------------------
  describe('无角色守卫', () => {
    it('无角色时返回失败', async () => {
      characterMock.getCharacterData.mockReturnValue(null);
      const result = await exec('talent');
      expect(result).toEqual({ success: false, message: '当前没有选中角色' });
    });
  });

  // -------------------- learn --------------------
  describe('learn - 学习天赋', () => {
    it('缺少天赋 ID 时返回用法提示', async () => {
      const result = await exec('talent learn');
      expect(result.success).toBe(false);
      expect(result.message).toContain('用法');
    });

    it('学习成功时返回当前等级', async () => {
      talentMock.learn.mockResolvedValue(true);
      talentMock.getTalentRank.mockReturnValue(2);
      const result = await exec('talent learn warrior_arms_t1');
      expect(result.success).toBe(true);
      expect(result.message).toContain('已学习天赋 warrior_arms_t1');
      expect(result.message).toContain('2');
      expect(talentMock.learn).toHaveBeenCalledWith('warrior_arms_t1');
    });

    it('学习失败时返回原因提示', async () => {
      talentMock.learn.mockResolvedValue(false);
      const result = await exec('talent learn warrior_arms_t6');
      expect(result.success).toBe(false);
      expect(result.message).toContain('无法学习天赋');
    });
  });

  // -------------------- unlearn --------------------
  describe('unlearn - 取消天赋', () => {
    it('缺少天赋 ID 时返回用法提示', async () => {
      const result = await exec('talent unlearn');
      expect(result.success).toBe(false);
      expect(result.message).toContain('用法');
    });

    it('取消成功时返回当前等级', async () => {
      talentMock.unlearn.mockResolvedValue(true);
      talentMock.getTalentRank.mockReturnValue(1);
      const result = await exec('talent unlearn warrior_arms_t1');
      expect(result.success).toBe(true);
      expect(result.message).toContain('已取消天赋 warrior_arms_t1');
      expect(talentMock.unlearn).toHaveBeenCalledWith('warrior_arms_t1');
    });

    it('取消失败时返回原因提示', async () => {
      talentMock.unlearn.mockResolvedValue(false);
      const result = await exec('talent unlearn warrior_arms_t1');
      expect(result.success).toBe(false);
      expect(result.message).toContain('无法取消天赋');
    });
  });

  // -------------------- reset --------------------
  describe('reset - 重置天赋', () => {
    it('调用 resetAllAllocations 并返回成功', async () => {
      const result = await exec('talent reset');
      expect(result.success).toBe(true);
      expect(result.message).toContain('重置');
      expect(talentMock.resetAllAllocations).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- 默认面板 --------------------
  describe('默认 - 显示天赋面板', () => {
    it('无天赋树数据时返回失败', async () => {
      talentMock.talentTrees = [];
      const result = await exec('talent');
      expect(result.success).toBe(false);
      expect(result.message).toBe('未找到当前职业的天赋树数据');
    });

    it('有天赋树时输出面板并返回成功', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      talentMock.talentTrees = [
        {
          id: 'warrior_arms',
          name: '武器',
          talents: [
            { id: 'warrior_arms_t1', name: '强化猛击', tier: 1, col: 1, maxRank: 2 },
            { id: 'warrior_arms_t6', name: '剑刃风暴', tier: 6, col: 1, maxRank: 1 },
          ],
        },
      ];
      talentMock.getTalentRank.mockImplementation((id: string) => (id === 'warrior_arms_t1' ? 2 : 0));

      const result = await exec('talent');

      expect(result.success).toBe(true);
      expect(result.message).toBe('已在上方显示天赋面板');
      // 面板包含树名与节点 ID
      const allOutput = logSpy.mock.calls.map(c => c.join(' ')).join('\n');
      expect(allOutput).toContain('武器');
      expect(allOutput).toContain('warrior_arms_t1');
      expect(allOutput).toContain('warrior_arms_t6');
      logSpy.mockRestore();
    });
  });
});
