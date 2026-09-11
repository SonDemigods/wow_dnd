/**
 * @fileoverview 战斗类控制台命令单元测试（QA-1）
 *
 * 覆盖 combat 命令子模块的 4 个命令：
 *   spawn / win / flee / kill
 *
 * Mock 策略：
 *  - mock useCombatStore（isInCombat / startCombat / endCombat / currentTarget）
 *  - mock useEnemyStore（createEnemy / takeDamage）
 *  - mock adminQueryService（queryAllEnemyTemplates）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ==================== Mock ====================
// vi.hoisted 保证 mock 变量在 vi.mock 工厂提升到文件顶部时已初始化，
// 避免 TDZ（Temporal Dead Zone）错误。adminQueryService 是直接导出的对象（非工厂函数），
// 工厂被调用时立即访问 adminQueryMock，必须用 vi.hoisted。

const { combatMock, enemyMock, adminQueryMock } = vi.hoisted(() => ({
  combatMock: {
    isInCombat: false,
    currentTarget: null as { id: string; name: string } | null,
    aliveEnemies: [],
    startCombat: vi.fn().mockResolvedValue(undefined),
    endCombat: vi.fn(),
  },
  enemyMock: {
    createEnemy: vi.fn(),
    takeDamage: vi.fn(),
  },
  adminQueryMock: {
    queryAllEnemyTemplates: vi.fn(),
  },
}));

vi.mock('@/modules/combat/store', () => ({
  useCombatStore: () => combatMock,
}));

vi.mock('@/modules/enemy/store', () => ({
  useEnemyStore: () => enemyMock,
}));

vi.mock('@/modules/admin', () => ({
  adminQueryService: adminQueryMock,
}));

// 触发 combat 命令注册
import '@/modules/console/commands/combat';
import { exec, getCommands } from '@/modules/console/framework';

// ==================== 测试用例 ====================

describe('console/commands/combat - 战斗类命令', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    combatMock.isInCombat = false;
    combatMock.currentTarget = null;
  });

  // -------------------- spawn --------------------
  describe('spawn - 生成敌人并进入战斗', () => {
    it('无参数时列出可用敌人列表', async () => {
      adminQueryMock.queryAllEnemyTemplates.mockResolvedValue({
        mobs: [
          { id: 'goblin', name: '哥布林', maxHp: 50 },
          { id: 'wolf', name: '野狼', maxHp: 80 },
        ],
        bosses: [
          { id: 'dragon', name: '巨龙', maxHp: 5000 },
        ],
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const result = await exec('spawn');
      expect(result.success).toBe(true);
      expect(result.message).toContain('已在上方列出所有可用怪物和Boss');
      expect(adminQueryMock.queryAllEnemyTemplates).toHaveBeenCalled();
      expect(logSpy.mock.calls.length).toBeGreaterThan(3);
      logSpy.mockRestore();
    });

    it('空敌人列表时仍返回成功', async () => {
      adminQueryMock.queryAllEnemyTemplates.mockResolvedValue({ mobs: [], bosses: [] });
      const result = await exec('spawn');
      expect(result.success).toBe(true);
    });

    it('有效敌人 ID 时生成并进入战斗', async () => {
      const enemy = { id: 'goblin', name: '哥布林', hp: 50 };
      enemyMock.createEnemy.mockResolvedValue(enemy);
      const result = await exec('spawn goblin');
      expect(result).toEqual({ success: true, message: '已生成 哥布林 (HP:50) 并进入战斗' });
      expect(enemyMock.createEnemy).toHaveBeenCalledWith('goblin');
      expect(combatMock.startCombat).toHaveBeenCalledWith([enemy]);
    });

    it('createEnemy 返回 null 时返回失败', async () => {
      enemyMock.createEnemy.mockResolvedValue(null);
      const result = await exec('spawn unknown');
      expect(result.success).toBe(false);
      expect(result.message).toContain('未找到敌人: unknown');
    });

    it('createEnemy 抛错时返回失败（catch 分支）', async () => {
      enemyMock.createEnemy.mockRejectedValue(new Error('DB error'));
      const result = await exec('spawn broken');
      expect(result.success).toBe(false);
      expect(result.message).toContain('未找到敌人: broken');
    });

    // P15-952 修复：战斗中 spawn 会经 startCombat → state.reset() 静默丢弃上一场战斗
    // 且不 emit COMBAT_END，守卫口径须与 win/kill 一致（拒绝 + 中文提示）
    it('P15-952：战斗中 spawn 被拒绝且不开战', async () => {
      // Arrange：正处于战斗中
      combatMock.isInCombat = true;
      enemyMock.createEnemy.mockResolvedValue({ id: 'goblin', name: '哥布林', hp: 50 });

      // Act
      const result = await exec('spawn goblin');

      // Assert：拒绝且完全不触碰敌人创建与 startCombat（不会触发 state.reset 丢弃上一场）
      expect(result).toEqual({ success: false, message: '战斗中无法召唤新敌人，请先结束当前战斗' });
      expect(enemyMock.createEnemy).not.toHaveBeenCalled();
      expect(combatMock.startCombat).not.toHaveBeenCalled();
    });

    it('P15-952：无参数列出敌人列表不受战斗中守卫影响（只读查询）', async () => {
      // Arrange
      combatMock.isInCombat = true;
      adminQueryMock.queryAllEnemyTemplates.mockResolvedValue({ mobs: [], bosses: [] });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      // Act
      const result = await exec('spawn');

      // Assert
      expect(result.success).toBe(true);
      expect(adminQueryMock.queryAllEnemyTemplates).toHaveBeenCalled();
      logSpy.mockRestore();
    });
  });

  // -------------------- win --------------------
  describe('win - 强制胜利', () => {
    it('未在战斗中时返回失败', async () => {
      combatMock.isInCombat = false;
      const result = await exec('win');
      expect(result).toEqual({ success: false, message: '当前没有在战斗中' });
      expect(combatMock.endCombat).not.toHaveBeenCalled();
    });

    it('在战斗中时以 victory 结束战斗', async () => {
      combatMock.isInCombat = true;
      const result = await exec('win');
      expect(result).toEqual({ success: true, message: '战斗已强制胜利' });
      expect(combatMock.endCombat).toHaveBeenCalledWith('victory');
    });

    // P15-953 修复：endCombat 是 async（经验/金币/掉落/存档/清理都在结算内），
    // 命令必须 await 它，否则命令返回时结算未完成，窗口内再 spawn 会把结算作用于新战斗
    it('P15-953：win 命令 resolve 时 endCombat 结算已完成', async () => {
      // Arrange：endCombat 延迟 resolve 并在结算结束时打点
      combatMock.isInCombat = true;
      const settleOrder: string[] = [];
      combatMock.endCombat.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        settleOrder.push('结算完成');
      });

      // Act
      const result = await exec('win');

      // Assert：命令返回前结算打点已写入（未 await 时此处数组仍为空）
      expect(settleOrder).toEqual(['结算完成']);
      expect(result.success).toBe(true);
    });
  });

  // -------------------- flee --------------------
  describe('flee - 强制逃跑', () => {
    it('未在战斗中时返回失败', async () => {
      combatMock.isInCombat = false;
      const result = await exec('flee');
      expect(result).toEqual({ success: false, message: '当前没有在战斗中' });
    });

    it('在战斗中时以 fled 结束战斗', async () => {
      combatMock.isInCombat = true;
      const result = await exec('flee');
      expect(result).toEqual({ success: true, message: '已从战斗中逃跑' });
      expect(combatMock.endCombat).toHaveBeenCalledWith('fled');
    });

    it('P15-953：flee 命令同样 await endCombat 结算后才返回', async () => {
      // Arrange
      combatMock.isInCombat = true;
      const settleOrder: string[] = [];
      combatMock.endCombat.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        settleOrder.push('结算完成');
      });

      // Act
      await exec('flee');

      // Assert
      expect(settleOrder).toEqual(['结算完成']);
      expect(combatMock.endCombat).toHaveBeenCalledWith('fled');
    });
  });

  // -------------------- kill --------------------
  describe('kill - 敌人立即死亡', () => {
    it('未在战斗中时返回失败', async () => {
      combatMock.isInCombat = false;
      const result = await exec('kill');
      expect(result).toEqual({ success: false, message: '当前没有在战斗中' });
    });

    it('无 currentTarget 时返回失败', async () => {
      combatMock.isInCombat = true;
      combatMock.currentTarget = null;
      const result = await exec('kill');
      expect(result).toEqual({ success: false, message: '没有存活的敌人' });
    });

    it('有目标时造成 99999 伤害并以胜利结束', async () => {
      combatMock.isInCombat = true;
      combatMock.currentTarget = { id: 'goblin1', name: '哥布林' };
      const result = await exec('kill');
      expect(result.success).toBe(true);
      expect(result.message).toContain('哥布林 已被消灭');
      expect(enemyMock.takeDamage).toHaveBeenCalledWith('goblin1', 99999);
      expect(combatMock.endCombat).toHaveBeenCalledWith('victory');
    });
  });

  // -------------------- 注册验证 --------------------
  describe('命令注册验证', () => {
    it('combat 类命令全部已注册', () => {
      const expected = ['spawn', 'win', 'flee', 'kill'];
      for (const name of expected) {
        expect(getCommands().has(name)).toBe(true);
      }
    });
  });
});
