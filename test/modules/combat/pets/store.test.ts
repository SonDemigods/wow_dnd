/**
 * @fileoverview 术士召唤系统 Pinia Store 单元测试（store.ts）
 *
 * 覆盖 usePetStore 的：
 * 1. State：state（PetSystemState）/ currentLevel / currentOwner 初始值
 * 2. Getters：activePet / hasActivePet / unlockedPets / allPets /
 *    activePetDefinition / activePetSoulShardCost
 * 3. Actions：
 *    - initialize（warlock 默认 / hunter 加载猎人物 / 传 logFn / 按 owner 过滤保留解锁）
 *    - reset（只清本场态，owner 与解锁列表属角色级数据不受影响，P20-009）
 *    - resetForCharacter（角色切换连 owner / 解锁列表 / 养成一并清空，P20-009）
 *    - setLogCallback / updateLevel
 *    - unlockPet / lockPet（锁定激活宠物时一并解散）
 *    - canSummon（解锁 / 资源 / 已有激活）
 *    - summon（成功 / 资源不足 / 未解锁 / 已有激活）
 *    - dismiss
 *    - takeDamage（扣血 / 致死清空）
 *    - petTakeAction（返回技能 + 设置冷却 / 无激活返回 null）
 *    - tickTurn（冷却推进 / 限时到期清理）
 *    - getSummonable（按资源过滤 / 按解锁过滤 / 猎人分支）
 *
 * Mock 策略（遵循 code_rule 隔离原则）：
 *  - store.ts 不直接依赖外部 store，纯函数逻辑全部委托给 service.ts，
 *    因此无需 vi.mock，service / warlockPets / hunterPets 均为真实实现。
 *  - 使用 createTestPinia 创建真实 Pinia 实例，覆盖 setActivePinia。
 *  - 每个 it 前通过 createTestPinia + initialize 初始化，确保状态隔离。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WARLOCK_PETS, DEFAULT_UNLOCKED_PETS } from '@/modules/combat/pets/warlockPets';
import { HUNTER_PETS, DEFAULT_UNLOCKED_HUNTER_PETS } from '@/modules/combat/pets/hunterPets';
import { usePetStore } from '@/modules/combat/pets/store';
import type { PetType } from '@/modules/combat/pets/types';
import { eventBus, GameEvents } from '@/modules/bus';
import { createTestPinia } from '../../../utils/setup';

describe('usePetStore 宠物召唤 Store', () => {
  let store: ReturnType<typeof usePetStore>;

  beforeEach(() => {
    createTestPinia();
    store = usePetStore();
  });

  // ============================================================
  // State & Getters 初始值
  // ============================================================

  describe('初始状态', () => {
    it('state 无激活宠物，默认解锁 imp 和 voidwalker', () => {
      expect(store.state.activePet).toBeNull();
      expect(store.state.unlockedPets).toEqual(DEFAULT_UNLOCKED_PETS);
      expect(store.state.unlockedPets).toEqual(['imp', 'voidwalker']);
    });

    it('currentLevel 初始为 1', () => {
      expect(store.currentLevel).toBe(1);
    });

    it('currentOwner 初始为 warlock', () => {
      expect(store.currentOwner).toBe('warlock');
    });

    it('activePet 无激活时为 null', () => {
      expect(store.activePet).toBeNull();
    });

    it('hasActivePet 无激活时为 false', () => {
      expect(store.hasActivePet).toBe(false);
    });

    it('unlockedPets 返回默认解锁的宠物定义（2 个）', () => {
      const pets = store.unlockedPets;
      expect(pets).toHaveLength(2);
      expect(pets.map(p => p.id)).toEqual(['imp', 'voidwalker']);
      expect(pets[0]).toBe(WARLOCK_PETS.imp);
      expect(pets[1]).toBe(WARLOCK_PETS.voidwalker);
    });

    it('allPets 返回全部 5 种术士宠物', () => {
      const pets = store.allPets;
      expect(pets).toHaveLength(5);
      const ids = pets.map(p => p.id).sort();
      expect(ids).toEqual(['doomguard', 'felhunter', 'imp', 'succubus', 'voidwalker']);
    });

    it('activePetDefinition 无激活时为 null', () => {
      expect(store.activePetDefinition).toBeNull();
    });

    it('activePetSoulShardCost 无激活时为 0', () => {
      expect(store.activePetSoulShardCost).toBe(0);
    });
  });

  // ============================================================
  // initialize
  // ============================================================

  describe('initialize', () => {
    it('设置等级和 owner，并创建初始状态', () => {
      store.initialize(10);
      expect(store.currentLevel).toBe(10);
      expect(store.currentOwner).toBe('warlock');
      expect(store.state.activePet).toBeNull();
      expect(store.state.unlockedPets).toEqual(['imp', 'voidwalker']);
    });

    it('owner 为 hunter 时加载猎人宠物', () => {
      store.initialize(5, undefined, 'hunter');
      expect(store.currentOwner).toBe('hunter');
      expect(store.state.unlockedPets).toEqual(DEFAULT_UNLOCKED_HUNTER_PETS);
      expect(store.state.unlockedPets).toEqual(['wolf', 'bear']);
      expect(store.allPets.map(p => p.id).sort()).toEqual(
        ['bear', 'boar', 'cat', 'devilsaur', 'wolf']
      );
    });

    it('传入 logFn 时设置日志回调', () => {
      const logFn = vi.fn();
      store.initialize(1, logFn);
      // 通过 summon 触发日志验证回调已注入
      const ok = store.summon('imp', 10);
      expect(ok).toBe(true);
      expect(logFn).toHaveBeenCalled();
    });

    it('不传 owner 时默认 warlock', () => {
      store.initialize(3);
      expect(store.currentOwner).toBe('warlock');
    });
  });

  // ============================================================
  // reset / setLogCallback / updateLevel
  // ============================================================

  describe('reset', () => {
    it('清空本场态并恢复默认等级，owner 与解锁列表属角色级数据不受影响', () => {
      store.initialize(15, undefined, 'hunter');
      store.updateLevel(20);
      store.unlockPet('cat');
      store.summon('wolf', 100);

      store.reset();

      expect(store.currentLevel).toBe(1);
      expect(store.activePet).toBeNull();
      // P20-009 修复：原断言（reset 把 owner 回写 warlock、解锁列表回写术士默认）正是缺陷本体，
      // 与新契约「战斗级 reset 不得改写 owner 与角色级解锁列表」直接冲突，按新契约改写为：
      // owner 与解锁列表由 initialize / resetForCharacter 管理，reset 只清本场态
      expect(store.currentOwner).toBe('hunter');
      expect(store.state.unlockedPets).toEqual(['wolf', 'bear', 'cat']);
    });

    it('清空已注入的日志回调', () => {
      const logFn = vi.fn();
      store.setLogCallback(logFn);
      store.reset();
      const ok = store.summon('imp', 10);
      expect(ok).toBe(true);
      expect(logFn).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // P20-009：owner 与解锁列表的角色级归属
  // ============================================================

  describe('P20-009：owner 与解锁列表的角色级归属', () => {
    it('战斗结束（reset）不改变 owner：猎人打完一场仍是 hunter', () => {
      // Arrange
      store.initialize(10, undefined, 'hunter');
      store.summon('wolf', 100);

      // Act
      store.reset();

      // Assert
      expect(store.currentOwner).toBe('hunter');
    });

    it('同 owner 连打两场：已解锁列表（含驯服所得 boar）逐场保留', () => {
      // Arrange：第一场——驯服所得野猪（onCombatEnd 驯服链路写入的就是 unlockPet 同一入口）
      store.initialize(10, undefined, 'hunter');
      store.unlockPet('boar');
      store.summon('boar', 100);
      store.onCombatEnd(200, true);

      // Act：第一场结束 → 第二场开始
      store.reset();
      store.initialize(10, undefined, 'hunter');

      // Assert
      expect(store.state.unlockedPets).toEqual(['wolf', 'bear', 'boar']);
    });

    it('驯服所得宠物跨三场战斗不丢失（含落库口径）', () => {
      // Arrange：随机源固定为 0 → tameChance(0.35) 必中，保证断言确定性
      const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      store.initialize(10, undefined, 'hunter');
      store.summon('wolf', 100);

      // Act & Assert：连续三场，每场结束即落库（exportPetData 即 persistCharacter 的数据源）
      for (let battle = 1; battle <= 3; battle++) {
        store.onCombatEnd(200, true, ['mob_boar']);
        store.reset();
        store.initialize(10, undefined, 'hunter');
        expect(store.exportPetData().unlockedPets).toContain('boar');
      }
      expect(store.exportPetData().unlockedPets).toEqual(['wolf', 'bear', 'boar']);
      randomSpy.mockRestore();
    });

    it('战斗结束后立即落库不再写入术士默认解锁列表', () => {
      // Arrange
      store.initialize(10, undefined, 'hunter');
      store.unlockPet('devilsaur');
      store.summon('wolf', 100);

      // Act：战斗结束，窗口内触发 persistCharacter
      store.reset();

      // Assert：落库的是猎人自己的解锁列表，而非术士默认 ['imp', 'voidwalker']
      expect(store.exportPetData().unlockedPets).toEqual(['wolf', 'bear', 'devilsaur']);
    });

    it('跨 owner 切换不把上一 owner 的默认列表写进本角色存档', () => {
      // Arrange：术士打完一场
      store.initialize(10, undefined, 'warlock');
      store.unlockPet('succubus');
      store.reset();

      // Act：切到猎人进场
      store.initialize(10, undefined, 'hunter');

      // Assert
      expect(store.currentOwner).toBe('hunter');
      expect(store.state.unlockedPets).toEqual(['wolf', 'bear']);
      expect(store.exportPetData().unlockedPets).not.toContain('imp');
      expect(store.exportPetData().unlockedPets).not.toContain('succubus');
    });

    it('反向跨 owner（猎人 → 术士）同样只保留本职业解锁', () => {
      store.initialize(10, undefined, 'hunter');
      store.unlockPet('cat');
      store.reset();

      store.initialize(10, undefined, 'warlock');

      expect(store.state.unlockedPets).toEqual(['imp', 'voidwalker']);
      expect(store.exportPetData().unlockedPets).not.toContain('wolf');
      expect(store.exportPetData().unlockedPets).not.toContain('cat');
    });

    it('解锁列表中的未知宠物 ID（存档脏数据）进场时被剔除', () => {
      // Arrange：importPetData 的解锁列表是 string[]，历史存档可能写入已不存在的 ID
      store.importPetData({ unlockedPets: ['imp', 'voidwalker', 'mob_wolf'], growth: {}, lastPetType: null });
      expect(store.state.unlockedPets).toContain('mob_wolf');

      // Act
      store.initialize(10, undefined, 'warlock');

      // Assert：无定义表的 ID 归属未知，一律剔除，避免继续落库或被召唤链路取到空定义
      expect(store.state.unlockedPets).toEqual(['imp', 'voidwalker']);
    });

    it('owner 标记滞后于解锁列表时（历史脏存档）仍保留本职业解锁', () => {
      // Arrange：读档链路先恢复解锁列表，此时 currentOwner 仍是默认的 warlock
      store.importPetData({
        unlockedPets: ['wolf', 'bear', 'cat'],
        growth: {},
        lastPetType: null,
      });
      expect(store.currentOwner).toBe('warlock');

      // Act：猎人进场
      store.initialize(10, undefined, 'hunter');

      // Assert：旧实现按 previousOwner !== owner 判定直接丢弃整份解锁，现按宠物归属过滤
      expect(store.state.unlockedPets).toEqual(['wolf', 'bear', 'cat']);
    });

    it('resetForCharacter 清空解锁列表与 owner，既不残留上一角色也不回填术士默认', () => {
      // Arrange
      store.initialize(10, undefined, 'hunter');
      store.unlockPet('boar');
      store.importPetData({ unlockedPets: ['boar'], growth: {}, lastPetType: 'boar' });

      // Act：角色切换
      store.resetForCharacter();

      // Assert
      expect(store.currentOwner).toBe('warlock');
      expect(store.state.unlockedPets).toEqual([]);
      expect(store.exportPetData().unlockedPets).toEqual([]);
    });

    it('resetForCharacter 后新角色进场得到本职业默认列表（无上一角色残留）', () => {
      store.initialize(10, undefined, 'hunter');
      store.unlockPet('boar');
      store.resetForCharacter();

      store.initialize(7, undefined, 'warlock');

      expect(store.state.unlockedPets).toEqual(['imp', 'voidwalker']);
      expect(store.growth).toEqual({});
    });
  });

  describe('clear（P1-2 非宠物职业门禁）', () => {
    it('清空全部宠物状态且不生成默认解锁', () => {
      store.initialize(5, undefined, 'hunter');
      store.unlockPet('cat');
      store.summon('wolf', 100);

      store.clear();

      expect(store.activePet).toBeNull();
      expect(store.state.unlockedPets).toEqual([]);
      expect(store.hasActivePet).toBe(false);
    });

    it('清空日志回调与等级', () => {
      const logFn = vi.fn();
      store.initialize(5, logFn);
      store.clear();
      const ok = store.summon('imp', 10);
      expect(ok).toBe(false);
      expect(logFn).not.toHaveBeenCalled();
      expect(store.currentLevel).toBe(1);
    });

    it('clear 后可正常 initialize 恢复宠物职业状态', () => {
      store.clear();
      store.initialize(3, undefined, 'hunter');
      expect(store.currentOwner).toBe('hunter');
      expect(store.state.unlockedPets).toEqual(['wolf', 'bear']);
    });
  });

  // ============================================================
  // P2-1：养成（经验/亲密度）
  // ============================================================

  describe('P2-1：养成（经验/亲密度）', () => {
    beforeEach(() => {
      store.initialize(10);
    });

    it('onCombatEnd 胜利：参战宠物获得经验与亲密度', () => {
      store.summon('imp', 10);
      store.onCombatEnd(200, true);
      const growth = store.growth.imp;
      expect(growth.exp).toBe(100); // 200 × expGainRatio(0.5)
      expect(growth.affinity).toBe(1);
    });

    it('onCombatEnd 失败：参战宠物不获得经验与亲密度', () => {
      store.summon('imp', 10);
      store.onCombatEnd(200, false);
      // 失败场不产生养成记录（视为全 0）
      const growth = store.growth.imp ?? { exp: 0, bonusLevel: 0, affinity: 0 };
      expect(growth.exp).toBe(0);
      expect(growth.affinity).toBe(0);
    });

    it('onCombatEnd：未参战的已解锁宠物亲密度衰减', () => {
      store.summon('imp', 10);
      store.onCombatEnd(200, true);
      // voidwalker 已解锁但未参战 → 衰减至 0（下限）
      expect(store.growth.voidwalker?.affinity ?? 0).toBe(0);

      store.growth.voidwalker = { exp: 0, bonusLevel: 0, affinity: 10 };
      store.onCombatEnd(200, true);
      expect(store.growth.voidwalker.affinity).toBe(9);
    });

    it('阵亡损失亲密度（死亡衰减）', () => {
      store.summon('imp', 10);
      store.growth.imp = { exp: 0, bonusLevel: 0, affinity: 20 };
      store.takeDamage(store.activePet!.maxHp);
      expect(store.growth.imp.affinity).toBe(15);
    });

    it('宠物等级 = 主人等级 + 额外养成等级（打破等级恒等于主人等级）', () => {
      store.growth.imp = { exp: 299, bonusLevel: 1, affinity: 0 };
      store.summon('imp', 10);
      expect(store.activePet?.level).toBe(11);
    });

    it('亲密度系数影响召唤属性（满亲密度 maxHp 提升 20%）', () => {
      const impLevel10Hp = store.canSummon('imp', 10).canSummon; // 触发读取无副作用
      expect(impLevel10Hp).toBe(true);
      store.growth.imp = { exp: 0, bonusLevel: 0, affinity: 100 };
      store.summon('imp', 10);
      // imp level 10：baseHp 30 × (1+0.06×9) = 37 → ×1.2 = 44
      expect(store.activePet?.maxHp).toBe(Math.floor(30 * (1 + 0.06 * 9) * 1.2));
    });

    it('growth 为长线数据，reset 后保留', () => {
      store.growth.imp = { exp: 50, bonusLevel: 2, affinity: 30 };
      store.reset();
      expect(store.growth.imp).toEqual({ exp: 50, bonusLevel: 2, affinity: 30 });
    });

    it('setGrowth 加载外部养成数据（P2-2 持久化恢复）', () => {
      store.setGrowth({ imp: { exp: 10, bonusLevel: 1, affinity: 5 } });
      expect(store.growth.imp).toEqual({ exp: 10, bonusLevel: 1, affinity: 5 });
    });
  });

  // ============================================================
  // P2-2：宠物数据持久化（exportPetData / importPetData）
  // ============================================================

  describe('P2-2：宠物数据持久化', () => {
    it('exportPetData 导出解锁列表、养成数据与最近宠物', () => {
      store.initialize(10);
      store.summon('imp', 10);
      store.onCombatEnd(200, true);
      const data = store.exportPetData();
      expect(data.unlockedPets).toEqual(['imp', 'voidwalker']);
      expect(data.growth.imp).toEqual({ exp: 100, bonusLevel: 0, affinity: 1 });
      expect(data.lastPetType).toBe('imp');
    });

    it('exportPetData 导出深拷贝（不受后续变更影响）', () => {
      store.initialize(10);
      store.summon('imp', 10);
      store.onCombatEnd(200, true);
      const data = store.exportPetData();
      store.onCombatEnd(200, true);
      expect(data.growth.imp).toEqual({ exp: 100, bonusLevel: 0, affinity: 1 });
    });

    it('importPetData 恢复养成与解锁（解除对天赋重建的单依赖）', () => {
      store.importPetData({
        unlockedPets: ['wolf', 'bear', 'cat'],
        growth: { cat: { exp: 10, bonusLevel: 1, affinity: 40 } },
        lastPetType: 'cat',
      });
      expect(store.state.unlockedPets).toEqual(expect.arrayContaining(['wolf', 'bear', 'cat']));
      expect(store.growth.cat).toEqual({ exp: 10, bonusLevel: 1, affinity: 40 });
    });

    it('importPetData 空数据不改动现有状态', () => {
      store.initialize(5);
      store.importPetData(null);
      expect(store.state.unlockedPets).toEqual(['imp', 'voidwalker']);
      expect(store.growth).toEqual({});
    });

    it('exportPetData → importPetData 往返一致', () => {
      store.initialize(10);
      store.summon('imp', 10);
      store.onCombatEnd(500, true);
      const data = store.exportPetData();

      createTestPinia();
      const fresh = usePetStore();
      fresh.importPetData(data);
      expect(fresh.exportPetData()).toEqual(data);
    });
  });

  // ============================================================
  // P3-1：宠物指令（姿态/目标/技能）
  // ============================================================

  describe('P3-1：宠物指令', () => {
    beforeEach(() => {
      store.initialize(10);
    });

    it('setStance 切换姿态并写日志', () => {
      const logFn = vi.fn();
      store.setLogCallback(logFn);
      store.setStance('defensive');
      expect(store.stance).toBe('defensive');
      expect(logFn.mock.calls.some(c => String(c[0]).includes('防御'))).toBe(true);
    });

    it('setCommandTarget / setCommandSkill 写入指令', () => {
      store.setCommandTarget('e1');
      store.setCommandSkill('firebolt');
      expect(store.commandTarget).toBe('e1');
      expect(store.commandSkill).toBe('firebolt');
    });

    it('initialize 重置姿态与指令（每场战斗独立）', () => {
      store.setStance('passive');
      store.setCommandTarget('e1');
      store.setCommandSkill('firebolt');
      store.initialize(10);
      expect(store.stance).toBe('active');
      expect(store.commandTarget).toBeNull();
      expect(store.commandSkill).toBeNull();
    });

    it('petTakeAction：指令技能就绪时优先使用并自动清除指令', () => {
      store.summon('imp', 10);
      store.setCommandSkill('fire_shield');
      const skill = store.petTakeAction();
      expect(skill?.id).toBe('fire_shield');
      expect(store.commandSkill).toBeNull();
    });

    it('petTakeAction：指令技能冷却中时保持指令并按 AI 行动', () => {
      store.summon('imp', 10);
      store.setCommandSkill('fire_shield');
      store.petTakeAction(); // 第一次使用 fire_shield（进入冷却）
      store.setCommandSkill('fire_shield'); // 再次指令同一技能
      const skill = store.petTakeAction(); // 冷却中 → AI 选择
      expect(skill?.id).not.toBe('fire_shield');
      expect(store.commandSkill).toBe('fire_shield');
    });
  });

  // ============================================================
  // P3-3：演出反馈信号
  // ============================================================

  describe('P3-3：演出反馈信号', () => {
    beforeEach(() => {
      store.initialize(10);
    });

    it('召唤成功广播 PET_SUMMONED', () => {
      const spy = vi.fn();
      eventBus.on(GameEvents.PET_SUMMONED, spy);
      store.summon('imp', 10);
      expect(spy).toHaveBeenCalledWith({ name: '小鬼' });
      eventBus.off(GameEvents.PET_SUMMONED, spy);
    });

    it('阵亡广播 PET_DIED', () => {
      store.summon('imp', 10);
      const spy = vi.fn();
      eventBus.on(GameEvents.PET_DIED, spy);
      store.takeDamage(store.activePet!.maxHp);
      expect(spy).toHaveBeenCalledWith({ name: '小鬼' });
      eventBus.off(GameEvents.PET_DIED, spy);
    });

    it('重召冷却归零广播 PET_RESUMMON_READY', () => {
      store.summon('imp', 10);
      store.takeDamage(store.activePet!.maxHp); // 阵亡 → 冷却 3 回合
      const spy = vi.fn();
      eventBus.on(GameEvents.PET_RESUMMON_READY, spy);
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      expect(spy).toHaveBeenCalled();
      eventBus.off(GameEvents.PET_RESUMMON_READY, spy);
    });

    it('未阵亡的正常回合不广播 PET_RESUMMON_READY', () => {
      store.summon('imp', 10);
      const spy = vi.fn();
      eventBus.on(GameEvents.PET_RESUMMON_READY, spy);
      store.tickTurn();
      store.tickTurn();
      expect(spy).not.toHaveBeenCalled();
      eventBus.off(GameEvents.PET_RESUMMON_READY, spy);
    });
  });

  describe('setLogCallback', () => {
    it('注入日志回调后 summon 会调用', () => {
      const logFn = vi.fn();
      store.setLogCallback(logFn);
      store.summon('imp', 10);
      expect(logFn).toHaveBeenCalled();
      expect(logFn.mock.calls[0][0]).toContain('召唤了');
    });
  });

  describe('updateLevel', () => {
    it('更新当前等级', () => {
      store.initialize(1);
      store.updateLevel(12);
      expect(store.currentLevel).toBe(12);
    });
  });

  // ============================================================
  // unlockPet / lockPet
  // ============================================================

  describe('unlockPet', () => {
    it('添加宠物到解锁列表', () => {
      store.initialize(1);
      store.unlockPet('succubus');
      expect(store.state.unlockedPets).toContain('succubus');
      expect(store.state.unlockedPets).toHaveLength(3);
    });

    it('重复解锁不增加', () => {
      store.initialize(1);
      store.unlockPet('imp'); // 已默认解锁
      expect(store.state.unlockedPets).toHaveLength(2);
    });

    it('返回是否解锁成功：成功为 true 并写入列表（P21-009）', () => {
      store.initialize(1);
      expect(store.unlockPet('succubus')).toBe(true);
      expect(store.state.unlockedPets).toContain('succubus');
    });

    it('owner 匹配的宠物正常解锁（P21-009）', () => {
      store.initialize(1, undefined, 'warlock');
      expect(store.unlockPet('succubus', 'warlock')).toBe(true);
      expect(store.state.unlockedPets).toContain('succubus');
    });

    it('owner 不匹配时拒绝解锁并返回 false（P21-009：任务奖励混装两职业宠物）', () => {
      store.initialize(1, undefined, 'warlock');
      const before = [...store.state.unlockedPets];
      expect(store.unlockPet('boar', 'warlock')).toBe(false);
      expect(store.state.unlockedPets).toEqual(before);
      expect(store.unlockPet('boar', null)).toBe(false);
      expect(store.state.unlockedPets).toEqual(before);
    });

    it('术士不能解锁猎人宠物、猎人不能解锁术士宠物（P21-009 双向）', () => {
      store.initialize(1, undefined, 'hunter');
      expect(store.unlockPet('boar', 'hunter')).toBe(true);
      expect(store.unlockPet('succubus', 'hunter')).toBe(false);
      expect(store.state.unlockedPets).not.toContain('succubus');
    });

    it('未知宠物 ID 一律拒绝（P21-009：不把不存在的宠物烤进存档）', () => {
      store.initialize(1);
      const before = [...store.state.unlockedPets];
      expect(store.unlockPet('not_a_pet' as unknown as PetType)).toBe(false);
      expect(store.unlockPet('not_a_pet' as unknown as PetType, 'warlock')).toBe(false);
      expect(store.state.unlockedPets).toEqual(before);
    });

    it('省略 owner 时只校验存在性（天赋链路按职业树解锁，语义不变）', () => {
      store.initialize(1, undefined, 'warlock');
      expect(store.unlockPet('boar')).toBe(true);
      expect(store.state.unlockedPets).toContain('boar');
    });
  });

  describe('lockPet', () => {
    it('从解锁列表移除宠物', () => {
      store.initialize(1);
      store.unlockPet('succubus');
      store.lockPet('succubus');
      expect(store.state.unlockedPets).not.toContain('succubus');
      expect(store.state.unlockedPets).toHaveLength(2);
    });

    it('锁定当前激活宠物时一并解散', () => {
      store.initialize(1);
      store.summon('imp', 10);
      expect(store.activePet).not.toBeNull();
      store.lockPet('imp');
      expect(store.activePet).toBeNull();
      expect(store.state.unlockedPets).not.toContain('imp');
    });
  });

  // ============================================================
  // canSummon
  // ============================================================

  describe('canSummon', () => {
    beforeEach(() => {
      store.initialize(1);
    });

    it('已解锁且资源足够返回 canSummon=true', () => {
      const result = store.canSummon('imp', 1);
      expect(result.canSummon).toBe(true);
      expect(result.reason).toBe('');
    });

    it('未解锁的宠物返回 canSummon=false', () => {
      const result = store.canSummon('succubus', 5);
      expect(result.canSummon).toBe(false);
      expect(result.reason).toContain('尚未解锁');
    });

    it('资源不足返回 canSummon=false', () => {
      // imp 需要 1 碎片
      const result = store.canSummon('imp', 0);
      expect(result.canSummon).toBe(false);
      expect(result.reason).toContain('灵魂碎片不足');
    });

    it('已有激活宠物返回 canSummon=false', () => {
      store.summon('imp', 10);
      const result = store.canSummon('voidwalker', 10);
      expect(result.canSummon).toBe(false);
      expect(result.reason).toContain('已有激活');
    });

    it('重召冷却期间返回 canSummon=false（P1-3）', () => {
      // 召唤后击杀进入冷却
      store.summon('imp', 10);
      store.takeDamage(store.activePet!.maxHp);
      const result = store.canSummon('imp', 10);
      expect(result.canSummon).toBe(false);
      expect(result.reason).toContain('重新召唤');
    });
  });

  // ============================================================
  // summon
  // ============================================================

  describe('summon', () => {
    beforeEach(() => {
      store.initialize(1);
    });

    it('成功邀请返回 true 并设置 activePet', () => {
      const ok = store.summon('imp', 10);
      expect(ok).toBe(true);
      expect(store.activePet).not.toBeNull();
      expect(store.activePet?.petId).toBe('imp');
      expect(store.activePet?.name).toBe('小鬼');
      expect(store.activePet?.level).toBe(1);
    });

    it('activePet 等级等于当前等级', () => {
      store.updateLevel(8);
      store.summon('imp', 10);
      expect(store.activePet?.level).toBe(8);
    });

    it('hasActivePet 召唤后为 true', () => {
      store.summon('imp', 10);
      expect(store.hasActivePet).toBe(true);
    });

    it('资源不足返回 false 且不激活', () => {
      const ok = store.summon('imp', 0);
      expect(ok).toBe(false);
      expect(store.activePet).toBeNull();
    });

    it('未解锁的宠物返回 false', () => {
      const ok = store.summon('succubus', 10);
      expect(ok).toBe(false);
      expect(store.activePet).toBeNull();
    });

    it('已有激活宠物时返回 false', () => {
      store.summon('imp', 10);
      const ok = store.summon('voidwalker', 10);
      expect(ok).toBe(false);
      expect(store.activePet?.petId).toBe('imp');
    });

    it('summon 后 activePetSoulShardCost 反映宠物消耗', () => {
      store.summon('imp', 10);
      expect(store.activePetSoulShardCost).toBe(1);
    });
  });

  // ============================================================
  // dismiss
  // ============================================================

  describe('dismiss', () => {
    it('解散激活宠物，activePet 置 null', () => {
      store.initialize(1);
      store.summon('imp', 10);
      store.dismiss();
      expect(store.activePet).toBeNull();
      expect(store.hasActivePet).toBe(false);
    });

    it('无激活宠物时无副作用', () => {
      store.initialize(1);
      store.dismiss();
      expect(store.activePet).toBeNull();
    });
  });

  // ============================================================
  // takeDamage
  // ============================================================

  describe('takeDamage', () => {
    beforeEach(() => {
      store.initialize(1);
      store.summon('imp', 10);
    });

    it('减少宠物 HP', () => {
      const before = store.activePet!.hp;
      store.takeDamage(10);
      expect(store.activePet!.hp).toBe(before - 10);
    });

    it('HP 降为 0 时清空 activePet（死亡）', () => {
      store.takeDamage(store.activePet!.maxHp);
      expect(store.activePet).toBeNull();
      expect(store.hasActivePet).toBe(false);
    });

    it('死亡后进入重召冷却并写日志提示（P1-3）', () => {
      const logFn = vi.fn();
      store.setLogCallback(logFn);
      store.takeDamage(store.activePet!.maxHp);
      expect(store.state.resummonCooldown).toBe(3);
      // 日志提示冷却回合
      const messages = logFn.mock.calls.map(c => c[0] as string);
      expect(messages.some(m => m.includes('重新召唤'))).toBe(true);
    });

    it('无激活宠物时无副作用', () => {
      store.dismiss();
      store.takeDamage(50);
      expect(store.activePet).toBeNull();
    });
  });

  // ============================================================
  // petTakeAction
  // ============================================================

  describe('petTakeAction', () => {
    it('返回选择的技能并设置冷却', () => {
      store.initialize(1);
      store.summon('imp', 10);
      const skill = store.petTakeAction();
      // P15-030 修复：特色技能优先于普攻 —— 选中可用特色技能中最高优先级的 fire_shield
      //（旧断言 firebolt 是"普攻恒最高优先级"缺陷下的产物）
      expect(skill).not.toBeNull();
      expect(skill!.id).toBe('fire_shield');
      expect(skill!.cooldown).toBeGreaterThan(0);
    });

    it('无激活宠物时返回 null', () => {
      store.initialize(1);
      expect(store.petTakeAction()).toBeNull();
    });
  });

  // ============================================================
  // tickTurn
  // ============================================================

  describe('tickTurn', () => {
    beforeEach(() => {
      store.initialize(1);
    });

    it('减少限时宠物的持续时间', () => {
      store.unlockPet('doomguard');
      store.summon('doomguard', 10);
      expect(store.activePet?.durationRemaining).toBe(10);
      store.tickTurn();
      expect(store.activePet?.durationRemaining).toBe(9);
    });

    it('持续时间到期时清空 activePet', () => {
      store.unlockPet('doomguard');
      store.summon('doomguard', 10);
      // 推进到剩余 1，再 tick 一次即到期
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      // 现在剩余 2
      expect(store.activePet?.durationRemaining).toBe(2);
      store.tickTurn(); // 剩余 1
      expect(store.activePet?.durationRemaining).toBe(1);
      store.tickTurn(); // 到期清空
      expect(store.activePet).toBeNull();
    });

    it('永续宠物（duration=0）不减少持续时间', () => {
      store.summon('imp', 10);
      store.tickTurn();
      expect(store.activePet?.durationRemaining).toBe(0);
    });

    it('无激活宠物时无副作用', () => {
      store.tickTurn();
      expect(store.activePet).toBeNull();
    });

    it('死亡后 tickTurn 推进重召冷却，归零时日志提示可重新召唤（P1-3）', () => {
      const logFn = vi.fn();
      store.setLogCallback(logFn);
      store.summon('imp', 10);
      store.takeDamage(store.activePet!.maxHp); // 死亡 → 冷却 3
      expect(store.state.resummonCooldown).toBe(3);

      store.tickTurn();
      store.tickTurn();
      expect(store.state.resummonCooldown).toBe(1);
      store.tickTurn(); // 归零
      expect(store.state.resummonCooldown).toBe(0);

      const messages = logFn.mock.calls.map(c => c[0] as string);
      expect(messages.some(m => m.includes('可以重新召唤'))).toBe(true);
    });

    it('冷却结束后可重新召唤满血宠物（P1-3 禁止死亡即免费满血重召）', () => {
      store.summon('imp', 10);
      store.takeDamage(store.activePet!.maxHp);
      // 冷却期间召唤失败
      expect(store.summon('imp', 10)).toBe(false);
      expect(store.activePet).toBeNull();
      // 冷却推进 3 回合后可召唤
      store.tickTurn();
      store.tickTurn();
      store.tickTurn();
      expect(store.summon('imp', 10)).toBe(true);
      expect(store.hasActivePet).toBe(true);
    });
  });

  // ============================================================
  // getSummonable
  // ============================================================

  describe('getSummonable', () => {
    beforeEach(() => {
      store.initialize(1);
    });

    it('按资源数量过滤可召唤宠物', () => {
      // 默认解锁 imp(1) voidwalker(1)；1 碎片时两者都可召唤
      const pets = store.getSummonable(1);
      expect(pets.map(p => p.id).sort()).toEqual(['imp', 'voidwalker']);
    });

    it('资源不足时返回空数组', () => {
      expect(store.getSummonable(0)).toEqual([]);
    });

    it('过滤掉未解锁的宠物（即使资源足够）', () => {
      // succubus 未解锁（消耗 2），但给足够资源仍不可召唤
      const pets = store.getSummonable(10);
      const ids = pets.map(p => p.id);
      expect(ids).not.toContain('succubus');
      expect(ids).not.toContain('felhunter');
      expect(ids).not.toContain('doomguard');
    });

    it('猎人职业时返回猎人可召唤宠物', () => {
      store.initialize(1, undefined, 'hunter');
      // 默认解锁 wolf(30) bear(30)
      const pets = store.getSummonable(30);
      expect(pets.map(p => p.id).sort()).toEqual(['bear', 'wolf']);
      expect(store.getSummonable(30)[0]).toBe(HUNTER_PETS.wolf);
    });
  });

  // ============================================================
  // Getters 关联 activePet
  // ============================================================

  describe('activePet 相关 Getters', () => {
    it('activePetDefinition 返回激活宠物的定义', () => {
      store.initialize(1);
      store.summon('imp', 10);
      expect(store.activePetDefinition).toBe(WARLOCK_PETS.imp);
    });

    it('activePetSoulShardCost 返回激活宠物的消耗', () => {
      store.initialize(1);
      store.unlockPet('doomguard');
      store.summon('doomguard', 10);
      expect(store.activePetSoulShardCost).toBe(3);
    });

    it('allPets 返回的条目均为合法 Pet 定义', () => {
      store.initialize(1);
      for (const pet of store.allPets) {
        expect(pet).toBeDefined();
        expect(pet.id).toBeTruthy();
      }
    });
  });

  // ============================================================
  // 完整战斗流程
  // ============================================================

  describe('完整召唤-战斗-解散流程', () => {
    it('召唤 → 行动 → 受伤未死 → 解散', () => {
      store.initialize(1);
      expect(store.summon('imp', 10)).toBe(true);
      expect(store.hasActivePet).toBe(true);

      const skill = store.petTakeAction();
      expect(skill).not.toBeNull();

      store.takeDamage(10);
      expect(store.hasActivePet).toBe(true);

      store.dismiss();
      expect(store.hasActivePet).toBe(false);
      expect(store.activePet).toBeNull();
    });
  });

  // ============================================================
  // P19-007：养成数据的生命周期
  // ============================================================

  describe('养成数据生命周期（P19-007）', () => {
    const growthFixture = { imp: { exp: 120, bonusLevel: 2, affinity: 50 } };
    const saveFixture = {
      unlockedPets: ['imp'],
      growth: growthFixture,
      lastPetType: 'imp',
    } as const;

    it('reset（一场战斗结束）保留养成数据，避免落库把空养成写回存档', () => {
      store.initialize(1, undefined, 'warlock');
      store.importPetData(saveFixture);

      store.reset();

      const exported = store.exportPetData();
      expect(exported.growth).toEqual(growthFixture);
      expect(exported.lastPetType).toBe('imp');
    });

    it('resetForCharacter（角色切换）连养成与最近参战宠物一并清空', () => {
      store.initialize(1, undefined, 'warlock');
      store.importPetData(saveFixture);

      store.resetForCharacter();

      const exported = store.exportPetData();
      expect(exported.growth).toEqual({});
      expect(exported.lastPetType).toBeNull();
    });

    it('importPetData 空数据即重置养成（新角色不再继承上一角色的亲密度与经验）', () => {
      store.initialize(1, undefined, 'warlock');
      store.importPetData(saveFixture);

      store.importPetData(undefined);

      const exported = store.exportPetData();
      expect(exported.growth).toEqual({});
      expect(exported.lastPetType).toBeNull();
    });

    it('importPetData 有存档时按快照覆盖养成', () => {
      store.initialize(1, undefined, 'warlock');
      store.setGrowth({ voidwalker: { exp: 1, bonusLevel: 0, affinity: 3 } });

      store.importPetData(saveFixture);

      expect(store.exportPetData().growth).toEqual(growthFixture);
    });
  });
});