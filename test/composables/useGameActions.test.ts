/**
 * @fileoverview useGameActions 组合式函数单元测试
 *
 * 聚焦 P15-1001 修复：战斗弹窗懒加载失败时的退出收口 handleCombatLoadFailure。
 * CombatPopup 是全屏遮罩，errorComponent 无出口时 showCombat 恒为 true、
 * 探索侧 pendingBattleCell 常驻，整个界面死锁。handleCombatLoadFailure 负责：
 *  - 关闭战斗遮罩（showCombat=false）
 *  - 战斗未进入回合（isInCombat=false）时，显式调用 exploration.onBattleResult(false)
 *    揭示格子、回退位置并清空 pendingBattleCell
 *
 * 隔离策略：createStubPinia stub 所有 Store action（onBattleResult/endCombat 均为 spy），
 * 只断言被调用的分支与参数，不触碰真实 DB / EventBus 副作用。
 */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { setActivePinia, type Pinia } from 'pinia';
import { useGameActions } from '@/composables/useGameActions';
import { useExplorationStore, type EventChoice } from '@/modules/exploration';
import { useCombatStore } from '@/modules/combat';
import { useEnemyStore, type EnemyInstance } from '@/modules/enemy';
import { useSkillStore } from '@/modules/skill';
import { useLogStore } from '@/modules/log';
import { useQuestStore, type QuestInstance } from '@/modules/quest';
import { flushPromises } from '@vue/test-utils';
import { errorReporter } from '@/utils/errorReport';
import { useToast } from '@/composables/useToast';
import { eventBus, GameEvents } from '@/modules/bus';
import { createStubPinia } from '../utils/setup';

describe('useGameActions - handleCombatLoadFailure（P15-1001）', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
  });

  it('战斗未进入回合时关闭遮罩并以失败收尾探索挂起格', async () => {
    const explorationStore = useExplorationStore(pinia);
    const combatStore = useCombatStore(pinia);
    // 战斗未进入回合：isInCombat 默认 false，走 exploration 收尾兜底分支
    expect(combatStore.isInCombat).toBe(false);

    const actions = useGameActions(() => {});
    // 模拟战斗遮罩已打开
    actions.showCombat.value = true;

    const closedSpy = vi.fn();
    eventBus.on(GameEvents.UI_PANEL_CLOSED, closedSpy);

    await actions.handleCombatLoadFailure();

    // 关闭全屏遮罩
    expect(actions.showCombat.value).toBe(false);
    // 通知探索模块按失败结算（揭示格子 / 清空 pendingBattleCell）
    expect(explorationStore.onBattleResult).toHaveBeenCalledTimes(1);
    expect(explorationStore.onBattleResult).toHaveBeenCalledWith(false);
    // 面板关闭事件已发出
    expect(closedSpy).toHaveBeenCalledWith({ panel: 'combat' });
    // 未进入回合时不应调用 combatStore.endCombat
    expect(combatStore.endCombat).not.toHaveBeenCalled();
  });
});

describe('useGameActions - handleEventChoice（P15-982）', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
  });

  it('连点事件选项时 applyEventChoice 只被调用一次', async () => {
    const explorationStore = useExplorationStore(pinia);
    // 首个 applyEventChoice 挂起，模拟效果结算的 await 窗口（弹窗尚未关闭）
    let resolveApply!: () => void;
    vi.mocked(explorationStore.applyEventChoice).mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveApply = resolve; })
    );
    const actions = useGameActions(() => {});
    const choice: EventChoice = {
      label: '触碰祭坛',
      effect: { type: 'exp', amount: 30 },
    };

    // Act：不 await 首个调用直接发起第二次（模拟弹窗上的二次点击）
    const first = actions.handleEventChoice(choice);
    const second = actions.handleEventChoice(choice);
    resolveApply();
    await Promise.all([first, second]);

    // Assert：结算入口只走一次，弹窗状态正常收口
    expect(explorationStore.applyEventChoice).toHaveBeenCalledTimes(1);
    expect(actions.showMultiOptionEvent.value).toBe(false);
    expect(actions.currentMultiOptionEvent.value).toBeNull();
  });
});

describe('useGameActions - handleMultiOptionEventClose（P15-611）', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
  });

  // P15-611：关闭弹窗=事件未处理而非放弃，不得清除事件格 pending 守卫（否则同格可重摇新事件）
  it('关闭多选项事件弹窗只收起 UI，不清除探索侧 pending 守卫', () => {
    // Arrange
    const explorationStore = useExplorationStore(pinia);
    const actions = useGameActions(() => {});
    actions.showMultiOptionEvent.value = true;
    actions.currentMultiOptionEvent.value = {
      message: '发现一座古老祭坛',
      icon: 'game-icons:star-altar',
      choices: [{ label: '触碰祭坛', effect: { type: 'exp', amount: 30 } }],
    };

    // Act
    actions.handleMultiOptionEventClose();

    // Assert：弹窗状态收起，但 pending 守卫保持（P13-004 的 clearPendingEventCell 调用已移除）
    expect(actions.showMultiOptionEvent.value).toBe(false);
    expect(actions.currentMultiOptionEvent.value).toBeNull();
    expect(explorationStore.clearPendingEventCell).not.toHaveBeenCalled();
  });
});

describe('useGameActions - handleBattleTriggered（P15-600）', () => {
  let pinia: Pinia;
  let reportSpy: Mock;

  /** 战斗触发事件参数：与探索模块 BATTLE_TRIGGERED 载荷结构一致 */
  const battleData = {
    eventData: { monsterId: 'goblin_01', areaLevel: 3, lootPool: null },
  };

  /** 构造最小可用敌人实例（stub 场景仅需非空引用） */
  const makeEnemy = (): EnemyInstance =>
    ({ id: 'enemy_1', name: '哥布林' }) as unknown as EnemyInstance;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
    // 拦截真实错误上报，仅断言调用次数与原始错误对象
    reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
    useToast().close();
  });

  it('createEnemy 返回 null 时按失败收口并提示与上报', async () => {
    // Arrange
    const explorationStore = useExplorationStore(pinia);
    const combatStore = useCombatStore(pinia);
    const enemyStore = useEnemyStore(pinia);
    vi.mocked(enemyStore.createEnemy).mockResolvedValueOnce(null);
    const actions = useGameActions(() => {});

    // Act
    await actions.handleBattleTriggered(battleData);

    // Assert：挂起格按战斗失败结算，解除 pendingBattleCell 死锁
    expect(explorationStore.onBattleResult).toHaveBeenCalledTimes(1);
    expect(explorationStore.onBattleResult).toHaveBeenCalledWith(false);
    expect(combatStore.startCombat).not.toHaveBeenCalled();
    expect(actions.showCombat.value).toBe(false);
    // 用户提示 + 异常上报
    const toast = useToast();
    expect(toast.message.value).toBe('战斗触发失败，请重试');
    expect(toast.type.value).toBe('danger');
    expect(reportSpy).toHaveBeenCalledTimes(1);
  });

  it('startCombat 未实际建立战斗（isInCombat 仍为 false）时按失败收口', async () => {
    // Arrange
    const explorationStore = useExplorationStore(pinia);
    const combatStore = useCombatStore(pinia);
    const enemyStore = useEnemyStore(pinia);
    vi.mocked(enemyStore.createEnemy).mockResolvedValueOnce(makeEnemy());
    // stub 版 startCombat 默认什么都不做：isInCombat 保持 false，模拟开战静默失败
    const actions = useGameActions(() => {});
    expect(combatStore.isInCombat).toBe(false);

    // Act
    await actions.handleBattleTriggered(battleData);

    // Assert
    expect(combatStore.startCombat).toHaveBeenCalledTimes(1);
    expect(explorationStore.onBattleResult).toHaveBeenCalledTimes(1);
    expect(explorationStore.onBattleResult).toHaveBeenCalledWith(false);
    expect(actions.showCombat.value).toBe(false);
    expect(reportSpy).toHaveBeenCalledTimes(1);
  });

  it('startCombat 抛出异常时按失败收口并上报原始错误', async () => {
    // Arrange
    const explorationStore = useExplorationStore(pinia);
    const combatStore = useCombatStore(pinia);
    const enemyStore = useEnemyStore(pinia);
    vi.mocked(enemyStore.createEnemy).mockResolvedValueOnce(makeEnemy());
    const boom = new Error('IndexedDB 写入失败');
    vi.mocked(combatStore.startCombat).mockRejectedValueOnce(boom);
    const actions = useGameActions(() => {});

    // Act
    await actions.handleBattleTriggered(battleData);

    // Assert
    expect(explorationStore.onBattleResult).toHaveBeenCalledTimes(1);
    expect(explorationStore.onBattleResult).toHaveBeenCalledWith(false);
    expect(actions.showCombat.value).toBe(false);
    expect(reportSpy).toHaveBeenCalledTimes(1);
    // 异常路径上报的应是原始错误对象
    expect(reportSpy.mock.calls[0][0]).toBe(boom);
  });

  it('战斗成功建立时打开战斗遮罩且不触发失败收口', async () => {
    // Arrange
    const explorationStore = useExplorationStore(pinia);
    const combatStore = useCombatStore(pinia);
    const enemyStore = useEnemyStore(pinia);
    vi.mocked(enemyStore.createEnemy).mockResolvedValueOnce(makeEnemy());
    vi.mocked(combatStore.startCombat).mockImplementationOnce(async () => {
      // 模拟战斗状态机真正进入回合（isInCombat 为真实 computed）
      combatStore.state = 'fighting';
    });
    const actions = useGameActions(() => {});

    // Act
    await actions.handleBattleTriggered(battleData);

    // Assert
    expect(actions.showCombat.value).toBe(true);
    expect(explorationStore.onBattleResult).not.toHaveBeenCalled();
    expect(reportSpy).not.toHaveBeenCalled();
  });
});

/**
 * P21-029 修复：控制台 `spawn` 等绕过探索流程的开战路径，通过 UI_REQUEST_COMBAT_OVERLAY
 * 请求战斗遮罩。遮罩由本 composable 独占持有，缺这条入口时战斗在后台照常推进，
 * 屏幕上却没有战斗界面。
 */
describe('useGameActions - 战斗遮罩跨入口请求（P21-029）', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
    useToast().close();
  });

  /** 无当前角色时 init 跳过 bootstrap，仅完成监听注册（同 P15-988 用例的入口） */
  async function initActions() {
    const actions = useGameActions(() => {});
    await actions.init();
    useToast().close();
    return actions;
  }

  it('收到遮罩请求时打开战斗界面', async () => {
    const actions = await initActions();
    expect(actions.showCombat.value).toBe(false);

    // Act
    eventBus.emit(GameEvents.UI_REQUEST_COMBAT_OVERLAY, { source: 'console_spawn' });

    // Assert
    expect(actions.showCombat.value).toBe(true);
  });

  it('cleanup 后遮罩请求不再生效（监听与 init 成对解除）', async () => {
    const actions = await initActions();
    actions.cleanup();
    actions.showCombat.value = false;

    // Act
    eventBus.emit(GameEvents.UI_REQUEST_COMBAT_OVERLAY, { source: 'console_spawn' });

    // Assert：卸载后不再写组件状态
    expect(actions.showCombat.value).toBe(false);
  });
});

// P15-988 修复：升级自动解锁技能失败不得静默丢失（原 void 无 catch）
describe('useGameActions - onLevelUp 自动解锁失败兜底（P15-988）', () => {
  let pinia: Pinia;
  let reportSpy: Mock;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
    // 拦截真实错误上报，仅断言调用次数与参数
    reportSpy = vi.spyOn(errorReporter, 'report').mockImplementation(() => {});
    useToast().close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 无当前角色时 init 跳过 bootstrap，仅完成 CHARACTER_LEVEL_UP 监听注册 */
  async function initLevelUpListener() {
    const actions = useGameActions(() => {});
    await actions.init();
    useToast().close(); // 清除 init 阶段的无关 toast，隔离断言目标
    return actions;
  }

  it('P15-988：checkLevelUnlocks 拒绝时上报监控并 toast 提示手动检查', async () => {
    // Arrange：升级自动解锁模拟持久化失败
    const skillStore = useSkillStore(pinia);
    const boom = new Error('IndexedDB 解锁技能写入失败');
    vi.mocked(skillStore.checkLevelUnlocks).mockRejectedValue(boom);
    await initLevelUpListener();

    // Act：emit 升级事件，等待自动解锁异步链结算
    eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel: 1, newLevel: 2 });
    await flushPromises();

    // Assert：拒绝被 .catch 捕获 → 上报被调用（携带原始错误与中文 context）+ 失败 toast
    expect(skillStore.checkLevelUnlocks).toHaveBeenCalledWith(true);
    expect(reportSpy).toHaveBeenCalledTimes(1);
    expect(reportSpy.mock.calls[0][0]).toBe(boom);
    expect(reportSpy.mock.calls[0][2]).toMatchObject({
      context: expect.stringContaining('升级后自动解锁技能失败'),
    });
    const toast = useToast();
    expect(toast.message.value).toContain('自动解锁技能失败，请手动检查');
    expect(toast.type.value).toBe('danger');
  });

  it('P15-988：checkLevelUnlocks 成功时不上报、不弹失败提示', async () => {
    // Arrange：自动解锁成功路径
    const skillStore = useSkillStore(pinia);
    vi.mocked(skillStore.checkLevelUnlocks).mockResolvedValue(undefined);
    await initLevelUpListener();

    // Act
    eventBus.emit(GameEvents.CHARACTER_LEVEL_UP, { oldLevel: 1, newLevel: 2 });
    await flushPromises();

    // Assert：成功仅保留"升级了！"通知，无上报、无失败 toast
    expect(skillStore.checkLevelUnlocks).toHaveBeenCalledWith(true);
    expect(reportSpy).not.toHaveBeenCalled();
    const toast = useToast();
    expect(toast.message.value).toBe('升级了！');
  });
});

// P15-1020 修复：进度徽章只随日志未读变化，接任务不再让底部角标常驻
describe('useGameActions - progressBadge（P15-1020）', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createStubPinia();
    setActivePinia(pinia);
    eventBus.clearAll();
    vi.clearAllMocks();
  });

  it('badge 只随未读变化：有进行中任务但无未读时为 0，未读增加时随之增加', () => {
    // Arrange：注入一个进行中任务实例（activeCount>0），未读为 0
    const questStore = useQuestStore(pinia);
    const logStore = useLogStore(pinia);
    const activeQuest: QuestInstance = {
      questId: 'q_active',
      status: 'in_progress',
      progress: [],
      acceptedAt: Date.now(),
    };
    questStore.$patch({ questInstances: new Map([['q_active', activeQuest]]) });
    logStore.$patch({ unreadCount: 0 });
    expect(questStore.activeCount).toBeGreaterThan(0);

    const actions = useGameActions(() => {});

    // Assert：进行中任务不再计入 badge（原实现此处会是 1）
    expect(actions.progressBadge.value).toBe(0);

    // Act：日志新增未读
    logStore.$patch({ unreadCount: 3 });

    // Assert：badge 只随未读变化
    expect(actions.progressBadge.value).toBe(3);
  });
});
