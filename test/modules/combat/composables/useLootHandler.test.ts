/**
 * @fileoverview useLootHandler Composable 单元测试（QA-9）
 *
 * 直接测试 useLootHandler（不通过 usePlayerAction 编排），覆盖：
 *   - 无 drops 时无操作
 *   - drops 成功掉落时调用 addItem 并记录冒险日志
 *   - dropRate=0 时不触发掉落
 *   - amount<=0 时跳过
 *   - addItem 返回值小于 amount 时发射 INVENTORY_FULL 事件
 *   - getItemInfo 返回 null 时不调用 addItem
 *   - 多个 drops 逐个处理
 *   - DB-4：注入确定性 RNG 可复现掉落结果
 *   - itemInfo.name 为空时回退中文「未知物品」（不回显英文 itemId）
 *   - P20-014：Boss 机制召唤物 / 分裂体不参与任何掉落结算
 *   - P20-030：满包差额按物品价值折现，且一件未入时不写「获得物品 x0！」
 *   - P20-027：入袋结果记入 combatLoot 明细（全额/部分/一件未入/模板缺失不记）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useLootHandler } from '@/modules/combat/composables/useLootHandler';
import type { ICombatContext } from '@/modules/combat/combatContext';
import type { CombatLootEntry } from '@/modules/combat/types';
import type { EnemyInstance } from '@/modules/enemy/types';
import type { Rng } from '@/utils/rng';
import type { AreaLootPool } from '@/modules/exploration/types';
import { generateLogId } from '@/modules/log/service';
import { MONSTER_DROP_CHANCE } from '@/config/loot';

// ==================== Mock 模块 ====================

const characterMock = {
  name: '英雄', hp: 100, maxHp: 100,
  // P21-013 / 015：入袋门禁需要等级与职业语境，夹具必须提供（缺省会让门禁静默跳过）
  level: 5, classId: 'warrior',
  attributes: { critChance: 0, dodgeChance: 0 } as never,
  effectiveStats: { dex: 10 } as never,
  takeDamage: vi.fn(),
  gainExp: vi.fn(), gainGold: vi.fn(), handleDeath: vi.fn(),
  receiveHeal: vi.fn(), changeMp: vi.fn(),
};
vi.mock('@/modules/character/store', () => ({
  useCharacterStore: vi.fn(() => characterMock),
}));

const enemyStoreMock = {
  getEnemyById: vi.fn(() => null),
  takeDamage: vi.fn(() => false),
};
vi.mock('@/modules/enemy/store', () => ({
  useEnemyStore: vi.fn(() => enemyStoreMock),
}));

const inventoryStoreMock = {
  getItemInfo: vi.fn(() => null),
  useItem: vi.fn().mockResolvedValue(undefined),
  addItem: vi.fn(),
};
vi.mock('@/modules/inventory/store', () => ({
  useInventoryStore: vi.fn(() => inventoryStoreMock),
}));

const logStoreMock = { addLogEntry: vi.fn() };
vi.mock('@/modules/log/store', () => ({
  useLogStore: vi.fn(() => logStoreMock),
}));

vi.mock('@/modules/log/service', () => ({
  generateLogId: vi.fn(() => 'log-id'),
}));

// mock eventBus（vi.hoisted 避免 vi.mock 提升导致的 ReferenceError）
const eventBusEmitMock = vi.hoisted(() => vi.fn());
vi.mock('@/modules/bus', () => ({
  eventBus: { emit: eventBusEmitMock },
  GameEvents: {
    COMBAT_DEAL_DAMAGE: 'combat:deal-damage',
    COMBAT_CRITICAL_HIT: 'combat:critical-hit',
    COMBAT_DODGE: 'combat:dodge',
    COMBAT_CAST_HEAL: 'combat:cast-heal',
    INVENTORY_FULL: 'inventory_full',
  },
}));

// ==================== 测试数据构造 helper ====================

function makeEnemy(o: Partial<EnemyInstance> = {}): EnemyInstance {
  return {
    id: 'e1',
    dataId: 'slime',
    name: '史莱姆',
    icon: 'icon',
    maxHp: 50,
    hp: 50,
    damage: [3, 6],
    xp: 10,
    gold: 5,
    dangerLevel: 'low',
    level: 1,
    stats: { str: 5, dex: 5, con: 5, int: 5, wis: 5, cha: 5 },
    expReward: 10,
    goldReward: 5,
    ...o,
  } as EnemyInstance;
}

function makeLogMock() {
  return {
    addCombatLog: vi.fn(),
    saveLogs: vi.fn().mockResolvedValue(undefined),
    createPlayerEffectContext: vi.fn(),
    createEnemyEffectContext: vi.fn(),
  } as never;
}

function makeMockCtx(): ICombatContext {
  return {
    character: {
      get name() { return characterMock.name; },
      get classId() { return characterMock.classId as never; },
      get level() { return characterMock.level; },
      get hp() { return characterMock.hp; },
      get maxHp() { return characterMock.maxHp; },
      get attributes() { return characterMock.attributes; },
      get effectiveStats() { return characterMock.effectiveStats; },
      takeDamage: characterMock.takeDamage,
      gainExp: characterMock.gainExp,
      gainGold: characterMock.gainGold,
      handleDeath: characterMock.handleDeath,
      receiveHeal: characterMock.receiveHeal,
      changeMp: characterMock.changeMp,
    },
    skill: {
      getSkill: vi.fn(), castSkill: vi.fn(),
      tickCooldowns: vi.fn(), resetCooldowns: vi.fn(),
    },
    enemy: {
      getEnemyById: enemyStoreMock.getEnemyById,
      takeDamage: enemyStoreMock.takeDamage,
      deleteEnemy: vi.fn(), createEnemy: vi.fn(),
      getAvailableSkills: vi.fn(), useSkill: vi.fn(),
      calculateDamage: vi.fn(), tickCooldowns: vi.fn(),
    },
    quest: { onEnemyKilled: vi.fn() },
    log: { addLogEntry: logStoreMock.addLogEntry },
    inventory: {
      getItemInfo: inventoryStoreMock.getItemInfo,
      useItem: inventoryStoreMock.useItem,
      addItem: inventoryStoreMock.addItem,
    },
    talent: { damageMultiplier: 0, damageReduction: 0, resourceBonuses: {}, skillEnhancements: [], unlockedPets: [] },
    form: { damageMultiplier: 1, defenseMultiplier: 1, speedMultiplier: 1 },
  } as unknown as ICombatContext;
}

/** 构造确定性 Rng mock */
function makeRngMock(opts: { boolResult?: boolean; intResult?: number } = {}): Rng {
  return {
    bool: vi.fn(() => opts.boolResult ?? true),
    int: vi.fn(() => opts.intResult ?? 1),
    float: vi.fn(() => 0),
    pick: vi.fn(),
  } as unknown as Rng;
}

// ==================== 测试用例 ====================

describe('useLootHandler - 战利品处理 Composable（QA-9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inventoryStoreMock.getItemInfo.mockReturnValue(null);
    inventoryStoreMock.addItem.mockReturnValue(0);
  });

  it('返回包含 handleLoot 方法的对象', () => {
    const loot = useLootHandler(makeLogMock(), makeMockCtx());
    expect(typeof loot.handleLoot).toBe('function');
  });

  describe('掉落判定', () => {
    it('无 drops 时无操作', () => {
      const enemy = makeEnemy();
      // 不设置 drops

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
      expect(logStoreMock.addLogEntry).not.toHaveBeenCalled();
    });

    it('drops 成功掉落时调用 addItem 并记录冒险日志', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 2, maxAmount: 2 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水' });
      inventoryStoreMock.addItem.mockReturnValue(2);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('item1', 2);
      expect(logStoreMock.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'item',
        message: expect.stringContaining('药水'),
      }));
    });

    it('dropRate=0 时不触发掉落', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 0, minAmount: 2, maxAmount: 2 }],
      } as Partial<EnemyInstance>);
      const rng = makeRngMock({ boolResult: false });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, null, rng);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    it('amount<=0 时跳过不掉落', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 0, maxAmount: 0 }],
      } as Partial<EnemyInstance>);
      const rng = makeRngMock({ boolResult: true, intResult: 0 });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, null, rng);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    it('getItemInfo 返回 null 时不调用 addItem', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 2, maxAmount: 2 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue(null);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    // ==================== P21-013 / 2026-11-25 口径：Boss inline drops 的入袋门禁只判职业 ====================

    it('Boss 掉落高出角色穿戴等级的装备照常入包（2026-11-25 口径：掉落等级与角色等级无关）', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'mithril_sword', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      // 夹具语境等级 5，`mithril_sword` 需 Lv10（对应 config_bosses 的 dragon_whelp 掉落）
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '秘银之剑', kind: 'equipment', levelRequirement: 10,
      });
      inventoryStoreMock.addItem.mockReturnValue(1);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      // 越级挑战掉到暂时穿不上的装备是收益（留着等升级或卖店），穿戴侧另行拒绝
      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('mithril_sword', 1);
    });

    it('Boss 掉落本职业永久穿不上的装备被挡下：不入包、不写「获得物品」日志（P21-013）', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'mage_robe', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      // 夹具语境职业 warrior，法师生装在任何等级都穿不上，属纯垃圾而非越级收益
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '奥术长袍', kind: 'equipment', levelRequirement: 5, classRestriction: ['mage'],
      });
      const log = makeLogMock();

      useLootHandler(log, makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
      const messages = log.addCombatLog.mock.calls
        .map(call => String((call[0] as { message?: string })?.message ?? ''))
        .join('\n');
      // 挡下发生在任何玩家可见声明之前，不得出现"获得了但穿不上"的谎报
      expect(messages).not.toContain('获得物品');
    });

    it('穿戴等级满足的 Boss 掉落照常入包（门禁不误伤，P21-013）', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'iron_sword', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '铁剑', kind: 'equipment', levelRequirement: 5,
      });
      inventoryStoreMock.addItem.mockReturnValue(1);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('iron_sword', 1);
    });

    it('非装备掉落（材料 / 消耗品）不受穿戴等级门禁影响（P21-013）', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'herb', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      // 收集类材料带推算 level，但门禁只认 levelRequirement，不得把材料一起挡下
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '草药', kind: 'material', level: 12,
      });
      inventoryStoreMock.addItem.mockReturnValue(1);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('herb', 1);
    });
  });

  describe('背包满与多掉落', () => {
    it('addItem 返回值小于 amount 时发射 INVENTORY_FULL 事件', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 5, maxAmount: 5 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '材料' });
      inventoryStoreMock.addItem.mockReturnValue(3);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(eventBusEmitMock).toHaveBeenCalledWith(
        'inventory_full',
        expect.objectContaining({
          itemName: '材料',
          actualAmount: 3,
          expectedAmount: 5,
        }),
      );
    });

    it('P20-030：部分入包时差额按物品价值折现，实收与折现分别记日志', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'rune_carved_sword', dropRate: 1, minAmount: 5, maxAmount: 5 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '符文剑', value: 200 });
      inventoryStoreMock.addItem.mockReturnValue(3);
      const addCombatLog = vi.fn();
      const logMock = {
        addCombatLog,
        saveLogs: vi.fn(), createPlayerEffectContext: vi.fn(), createEnemyEffectContext: vi.fn(),
      } as never;

      useLootHandler(logMock, makeMockCtx()).handleLoot(enemy);

      // 差额 2 件 × 价值 200 = 400 金币入账
      expect(characterMock.gainGold).toHaveBeenCalledWith(400);
      // 实收部分照常记日志
      expect(addCombatLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: '获得物品 符文剑 x3！' })
      );
      // 差额记「背包已满」并写明折现额
      expect(addCombatLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: '背包已满，符文剑 x2 未能入包，已折现为 400 金币' })
      );
      expect(logStoreMock.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'item',
          message: '史莱姆 掉落的 符文剑 x2 因背包已满未能入包，已折现为 400 金币',
        })
      );
    });

    it('P20-030：一件也放不下时不再写「获得物品 x0！」，全额折现并记遗失日志', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'rune_carved_sword', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '符文剑', value: 380 });
      inventoryStoreMock.addItem.mockReturnValue(0);
      const addCombatLog = vi.fn();
      const logMock = {
        addCombatLog,
        saveLogs: vi.fn(), createPlayerEffectContext: vi.fn(), createEnemyEffectContext: vi.fn(),
      } as never;

      useLootHandler(logMock, makeMockCtx()).handleLoot(enemy);

      expect(characterMock.gainGold).toHaveBeenCalledWith(380);
      // 不再出现「获得物品 ... x0！」
      const messages = addCombatLog.mock.calls.map(c => (c[0] as { message: string }).message);
      expect(messages.some(m => m.includes('获得物品'))).toBe(false);
      expect(logStoreMock.addLogEntry.mock.calls
        .map(c => (c[0] as { message: string }).message)
        .some(m => m.includes('获得 符文剑 x0'))).toBe(false);
      // 改为明确告知未入包
      expect(addCombatLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: '背包已满，符文剑 x1 未能入包，已折现为 380 金币' })
      );
      expect(logStoreMock.addLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'item',
          message: '史莱姆 掉落的 符文剑 x1 因背包已满未能入包，已折现为 380 金币',
        })
      );
    });

    it('P20-030 回归：全额入包不折现、不发 INVENTORY_FULL、不记遗失日志', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 2, maxAmount: 2 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水', value: 50 });
      inventoryStoreMock.addItem.mockReturnValue(2);
      const addCombatLog = vi.fn();
      const logMock = {
        addCombatLog,
        saveLogs: vi.fn(), createPlayerEffectContext: vi.fn(), createEnemyEffectContext: vi.fn(),
      } as never;

      useLootHandler(logMock, makeMockCtx()).handleLoot(enemy);

      expect(characterMock.gainGold).not.toHaveBeenCalled();
      expect(eventBusEmitMock).not.toHaveBeenCalled();
      expect(addCombatLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: '获得物品 药水 x2！' })
      );
      expect(logStoreMock.addLogEntry).toHaveBeenCalledTimes(1);
    });

    it('多个 drops 逐个处理', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [
          { itemId: 'item1', dropRate: 1, minAmount: 1, maxAmount: 1 },
          { itemId: 'item2', dropRate: 1, minAmount: 2, maxAmount: 2 },
        ],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '物品' });
      inventoryStoreMock.addItem.mockReturnValue(99);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('item1', 1);
      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('item2', 2);
    });
  });

  describe('名称回退', () => {
    it('itemInfo.name 为空时日志回退中文「未知物品」，不回显英文 itemId', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'mat1', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      // itemInfo 存在但 name 为空字符串（falsy）
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '' });
      inventoryStoreMock.addItem.mockReturnValue(1);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(logStoreMock.addLogEntry).toHaveBeenCalledWith(expect.objectContaining({
        type: 'item',
        message: expect.stringContaining('未知物品'),
      }));
      const messages = [
        ...logStoreMock.addLogEntry.mock.calls.map(c => String((c[0] as { message?: string })?.message ?? '')),
      ].join('\n');
      expect(messages).not.toContain('mat1');
    });
  });

  describe('DB-4：RNG 注入', () => {
    it('未注入 RNG 时使用 defaultRng（不抛错）', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '物品' });
      inventoryStoreMock.addItem.mockReturnValue(1);

      // 不传 rng 参数，应使用默认 defaultRng
      expect(() => useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy)).not.toThrow();
    });

    it('注入确定性 RNG 可控制掉落判定结果', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 0.5, minAmount: 2, maxAmount: 5 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '物品' });
      inventoryStoreMock.addItem.mockReturnValue(99);

      // RNG 返回 true（掉落）+ 固定 int=3（minAmount=2, span=3, int(2,5) 返回 3）
      const rng = makeRngMock({ boolResult: true, intResult: 3 });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, null, rng);

      // rng.bool 被调用，入参为 dropRate=0.5
      expect(rng.bool).toHaveBeenCalledWith(0.5);
      // rng.int 被调用，入参为 (minAmount, minAmount + span) = (2, 5)
      expect(rng.int).toHaveBeenCalledWith(2, 5);
      // addItem 入参为 intResult=3
      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('item1', 3);
    });

    it('注入 RNG 返回 false 时不掉落', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 0.5, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      const rng = makeRngMock({ boolResult: false });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, null, rng);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
      expect(rng.int).not.toHaveBeenCalled();
    });

    it('maxAmount < minAmount 时 span 归零防止负数掉落（P2-4）', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 5, maxAmount: 3 }],
      } as Partial<EnemyInstance>);
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '物品' });
      inventoryStoreMock.addItem.mockReturnValue(99);
      const rng = makeRngMock({ boolResult: true, intResult: 5 });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, null, rng);

      // span = max(0, 3-5) = 0，int 入参为 (5, 5+0) = (5, 5)
      expect(rng.int).toHaveBeenCalledWith(5, 5);
    });
  });

  // ==================== 普通怪物掉落（区域掉落池） ====================

  describe('普通怪物掉落（AreaLootPool）', () => {
    /** 构建测试用区域掉落池 */
    function makeLootPool(overrides: Partial<AreaLootPool> = {}): AreaLootPool {
      return {
        areaLevel: 3,
        consumables: ['small_health_potion', 'small_mana_potion'],
        materials: ['magic_dust', 'iron_ore'],
        equipmentByRarity: {
          common: ['iron_sword'],
          uncommon: ['steel_sword'],
        },
        ...overrides,
      };
    }

    it('非 Boss 无 lootPool 时不掉落', () => {
      const enemy = makeEnemy(); // 非 Boss，无 drops

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, null);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    it('dropChance 未命中时无掉落', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool();
      const rng = makeRngMock({ boolResult: false });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool, rng);

      expect(rng.bool).toHaveBeenCalledWith(MONSTER_DROP_CHANCE);
      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    it('掉落消耗品时从 consumables 池中选取', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool();
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '小治疗药水' });
      inventoryStoreMock.addItem.mockReturnValue(1);
      // bool(MONSTER_DROP_CHANCE) → true, next() → 0 (consumable weight=60), pick → first, int(1,2) → 1
      const rng: Rng = {
        next: vi.fn(() => 0),
        bool: vi.fn(() => true),
        int: vi.fn(() => 1),
        float: vi.fn(() => 0),
        pick: vi.fn(<T>(arr: readonly T[]): T => arr[0]),
        shuffle: vi.fn(<T>(arr: readonly T[]): T[] => [...arr]),
      } as unknown as Rng;

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool, rng);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('small_health_potion', 1);
    });

    // ==================== P21-015：掉落 roll 的可穿戴门禁 ====================

    /** 构造"必然掉装备"的确定性 Rng（next 归零 → 权重选择恒取首个可用项） */
    function makeEquipDropRng(): Rng {
      return {
        next: vi.fn(() => 0),
        bool: vi.fn(() => true),
        int: vi.fn(() => 1),
        float: vi.fn(() => 0),
        pick: vi.fn(<T>(arr: readonly T[]): T => arr[0]),
        shuffle: vi.fn(<T>(arr: readonly T[]): T[] => [...arr]),
      } as unknown as Rng;
    }

    it('带职业限制的装备不参与 roll，只掉本职业可用的那件（P21-015）', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool({
        areaLevel: 8,
        consumables: [],
        materials: [],
        equipmentByRarity: { rare: ['warrior_helm_t1', 'any_helm'] },
      });
      inventoryStoreMock.getItemInfo.mockImplementation((id: string) => (
        id === 'warrior_helm_t1'
          // 穿戴等级 5 = 夹具语境等级，确保被挡下的原因只有"职业不符"这一个
          ? { name: '战士战盔', kind: 'equipment', levelRequirement: 5, classRestriction: ['warrior'] }
          : { name: '通用头盔', kind: 'equipment', levelRequirement: 5 }
      ));
      inventoryStoreMock.addItem.mockReturnValue(1);
      // 玩家是猎人：战士套装件应被挡下（修复前它会照常进 roll 池）
      const ctx = makeMockCtx();
      Object.defineProperty(ctx.character, 'classId', { get: () => 'hunter' });

      useLootHandler(makeLogMock(), ctx).handleLoot(enemy, pool, makeEquipDropRng());

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('any_helm', 1);
      expect(inventoryStoreMock.addItem).not.toHaveBeenCalledWith('warrior_helm_t1', 1);
    });

    it('池内候选全被门禁挡下时本次不掉落（不塞穿不上的装备，P21-015）', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool({
        areaLevel: 8,
        consumables: [],
        materials: [],
        equipmentByRarity: { rare: ['warrior_helm_t1'] },
      });
      inventoryStoreMock.getItemInfo.mockReturnValue({
        name: '战士战盔', kind: 'equipment', levelRequirement: 5, classRestriction: ['warrior'],
      });
      const ctx = makeMockCtx();
      Object.defineProperty(ctx.character, 'classId', { get: () => 'hunter' });

      useLootHandler(makeLogMock(), ctx).handleLoot(enemy, pool, makeEquipDropRng());

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();

      // 反向对照：同一件装备给战士玩家就会照常掉出，证明上面被挡下的原因是职业而非别的门禁
      inventoryStoreMock.addItem.mockReturnValue(1);
      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool, makeEquipDropRng());
      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('warrior_helm_t1', 1);
    });

    it('掉落材料时从 materials 池中选取', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool();
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '魔法粉尘' });
      inventoryStoreMock.addItem.mockReturnValue(2);
      // bool → true, next() → 0.7 (material weight=25, total=100, 0.7*100=70 → past consumable(60), into material)
      const rng: Rng = {
        next: vi.fn(() => 0.7),
        bool: vi.fn(() => true),
        int: vi.fn(() => 2),
        float: vi.fn(() => 0),
        pick: vi.fn(<T>(arr: readonly T[]): T => arr[0]),
        shuffle: vi.fn(<T>(arr: readonly T[]): T[] => [...arr]),
      } as unknown as Rng;

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool, rng);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('magic_dust', 2);
    });

    it('低等级区域不掉史诗和传说装备', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool({
        areaLevel: 3, // low bracket: epic=0, legendary=0
        equipmentByRarity: {
          common: ['iron_sword'],
          epic: ['epic_sword'],
          legendary: ['legendary_sword'],
        },
      });
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '铁剑' });
      inventoryStoreMock.addItem.mockReturnValue(1);
      // bool → true, next() → 0.95 (equipment weight=15, total=100, 0.95*100=95 → equipment)
      // Then rarity pick: low bracket weights: common=100, uncommon=30, rare=5, epic=0, legendary=0
      // Only common is available with weight > 0 → common
      const rng: Rng = {
        next: vi.fn(() => 0.95),
        bool: vi.fn(() => true),
        int: vi.fn(() => 1),
        float: vi.fn(() => 0),
        pick: vi.fn(<T>(arr: readonly T[]): T => arr[0]),
        shuffle: vi.fn(<T>(arr: readonly T[]): T[] => [...arr]),
      } as unknown as Rng;

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool, rng);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('iron_sword', 1);
    });

    it('空掉落池时不掉落', () => {
      const enemy = makeEnemy();
      const pool = makeLootPool({
        consumables: [],
        materials: [],
        equipmentByRarity: {},
      });
      const rng = makeRngMock({ boolResult: true });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool, rng);

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    it('Boss 敌人忽略 lootPool 使用自身 drops', () => {
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'boss_drop', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
      const pool = makeLootPool({ consumables: ['should_not_be_used'] });
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: 'Boss掉落' });
      inventoryStoreMock.addItem.mockReturnValue(1);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy, pool);

      // 应该掉落 Boss 的 drops，而不是 lootPool 中的物品
      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('boss_drop', 1);
      expect(inventoryStoreMock.addItem).not.toHaveBeenCalledWith('should_not_be_used', 1);
    });
  });

  // ==================== P20-014：机制召唤物不掉掉落 ====================

  describe('P20-014 机制召唤物 / 分裂体不参与掉落结算', () => {
    /** 可稳定 roll 出 consumable 的最小区域掉落池 */
    const POOL = {
      areaLevel: 3,
      consumables: ['small_health_potion'],
      materials: [],
      equipmentByRarity: {},
    } as unknown as AreaLootPool;

    /** 带 drops 的机制来源敌人（drops 用于验证"连 Boss 式 inline drops 也不掉"） */
    function makeSummon(origin: 'summon' | 'split'): EnemyInstance {
      return makeEnemy({
        origin,
        dataId: 'mob_skeleton',
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);
    }

    it('summon 来源即使配了 drops 也不掉落', () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水' });
      inventoryStoreMock.addItem.mockReturnValue(1);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(makeSummon('summon'));

      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
      expect(logStoreMock.addLogEntry).not.toHaveBeenCalled();
    });

    it('split 来源即使面对可用 lootPool 也不 roll', () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水' });
      inventoryStoreMock.addItem.mockReturnValue(1);
      const rng = makeRngMock({ boolResult: true });

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(makeSummon('split'), POOL, rng);

      // MONSTER_DROP_CHANCE 判定都没发生，说明守卫在 roll 之前
      expect(rng.bool).not.toHaveBeenCalled();
      expect(inventoryStoreMock.addItem).not.toHaveBeenCalled();
    });

    it('原生怪（origin native）掉落行为不变（对照组）', () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水' });
      inventoryStoreMock.addItem.mockReturnValue(1);
      const enemy = makeEnemy({
        origin: 'native',
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 1, maxAmount: 1 }],
      } as Partial<EnemyInstance>);

      useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(enemy);

      expect(inventoryStoreMock.addItem).toHaveBeenCalledWith('item1', 1);
    });
  });

  // -------------------- P20-027：本局战利品明细（结算面板数据源） --------------------
  describe('P20-027 combatLoot 明细收集', () => {
    /** 最小 combatLoot 收集器（与 useCombatState 的 ref 同形） */
    interface LootCollector {
      combatLoot: { value: CombatLootEntry[] };
    }
    function makeLootState(): LootCollector {
      return { combatLoot: { value: [] } };
    }

    function dropOnce(state: LootCollector, amountInBag: number, itemValue = 20) {
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水', value: itemValue } as never);
      inventoryStoreMock.addItem.mockReturnValue(amountInBag);
      const enemy = makeEnemy({
        isBoss: true,
        drops: [{ itemId: 'item1', dropRate: 1, minAmount: 2, maxAmount: 2 }],
      } as Partial<EnemyInstance>);
      useLootHandler(makeLogMock(), makeMockCtx(), state as never).handleLoot(enemy);
    }

    it('全额入包：记 amount=2 / lostAmount=0 / salvageGold=0', () => {
      const state = makeLootState();
      dropOnce(state, 2);

      expect(state.combatLoot.value).toHaveLength(1);
      expect(state.combatLoot.value[0]).toMatchObject({
        itemId: 'item1',
        itemName: '药水',
        sourceName: '史莱姆',
        amount: 2,
        lostAmount: 0,
        salvageGold: 0,
      });
    });

    it('部分入包：差额与折现一并记账（面板据此标红并说明去向）', () => {
      const state = makeLootState();
      dropOnce(state, 1);

      expect(state.combatLoot.value[0]).toMatchObject({ amount: 1, lostAmount: 1, salvageGold: 20 });
    });

    it('一件未入：仍记录 amount=0 的条目，不再是面板上凭空消失', () => {
      const state = makeLootState();
      dropOnce(state, 0);

      expect(state.combatLoot.value).toHaveLength(1);
      expect(state.combatLoot.value[0]).toMatchObject({ amount: 0, lostAmount: 2, salvageGold: 40 });
    });

    it('模板缺失不记条目（配置缺陷只进战斗日志，不列给玩家）', () => {
      const state = makeLootState();
      inventoryStoreMock.getItemInfo.mockReturnValue(null);

      useLootHandler(makeLogMock(), makeMockCtx(), state as never).handleLoot(
        makeEnemy({ isBoss: true, drops: [{ itemId: 'nope', dropRate: 1, minAmount: 1, maxAmount: 1 }] } as Partial<EnemyInstance>),
      );

      expect(state.combatLoot.value).toHaveLength(0);
    });

    it('未注入收集器时不抛错（战斗外掉落结算口径）', () => {
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水', value: 20 } as never);
      inventoryStoreMock.addItem.mockReturnValue(1);

      expect(() =>
        useLootHandler(makeLogMock(), makeMockCtx()).handleLoot(
          makeEnemy({ isBoss: true, drops: [{ itemId: 'item1', dropRate: 1, minAmount: 1, maxAmount: 1 }] } as Partial<EnemyInstance>),
        ),
      ).not.toThrow();
    });

    it('每条带独立 id 供 v-for key 使用（不掺数组下标）', () => {
      const state = makeLootState();
      inventoryStoreMock.getItemInfo.mockReturnValue({ name: '药水', value: 20 } as never);
      inventoryStoreMock.addItem.mockReturnValue(1);
      // 默认 mock 恒返回同一 id，这里换成自增序列才能真正验证"条目间不撞 key"
      let seq = 0;
      vi.mocked(generateLogId).mockImplementation(() => `id-${++seq}`);

      const enemy = makeEnemy({
        isBoss: true,
        drops: [
          { itemId: 'item1', dropRate: 1, minAmount: 1, maxAmount: 1 },
          { itemId: 'item2', dropRate: 1, minAmount: 1, maxAmount: 1 },
        ],
      } as Partial<EnemyInstance>);
      useLootHandler(makeLogMock(), makeMockCtx(), state as never).handleLoot(enemy);

      const ids = state.combatLoot.value.map(l => l.id);
      expect(ids).toHaveLength(2);
      expect(ids[0]).toBeTruthy();
      expect(new Set(ids).size).toBe(2);
    });
  });
});
