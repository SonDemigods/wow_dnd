/**
 * @fileoverview useExplorationSession 探索会话单元测试
 *
 * 锁住两条口径：
 *   1. 区域切换的进度覆盖确认只在"真的有进度可丢"时才弹（0% 免确认）；
 *   2. 确认 / 取消 / 落库失败三条路径的 Store 写入各只有一处，不重复也不遗漏。
 *
 * Mock 策略：四个依赖（探索 / 角色 / 地图 store 与 toast）全部换成对象 mock，
 * 本文件只验证会话层的编排，不拉起 IndexedDB 与真实网格生成。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useExplorationSession } from '@/composables/useExplorationSession';

interface FakeCell {
  explored: boolean;
}

const storeMocks = vi.hoisted(() => ({
  exploration: {
    currentAreaId: null as string | null,
    persistFailed: false,
    hasIncompleteExploration: false,
    state: { grid: [] as FakeCell[][] },
    init: vi.fn(async () => {}),
    enterArea: vi.fn(async () => {}),
    clearPersistError: vi.fn(),
  },
  character: { currentCharacterId: 'char-1' as string | null },
  map: {
    getCurrentLocation: null as { id: string } | null,
    revertLocation: vi.fn(() => true),
  },
  toast: { show: vi.fn() },
}));

vi.mock('@/modules/exploration', () => ({ useExplorationStore: () => storeMocks.exploration }));
vi.mock('@/modules/character', () => ({ useCharacterStore: () => storeMocks.character }));
vi.mock('@/modules/map', () => ({ useMapStore: () => storeMocks.map }));
vi.mock('@/composables/useToast', () => ({ useToast: () => storeMocks.toast }));

/** 造一张 n×n 网格，前 `exploredCount` 格标记为已揭开 */
function makeGrid(size: number, exploredCount: number): FakeCell[][] {
  let left = exploredCount;
  return Array.from({ length: size }, () =>
    Array.from({ length: size }, () => ({ explored: left-- > 0 })),
  );
}

describe('useExplorationSession - 区域切换确认', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeMocks.exploration.currentAreaId = 'durotar';
    storeMocks.exploration.persistFailed = false;
    storeMocks.exploration.hasIncompleteExploration = true;
    storeMocks.exploration.state.grid = makeGrid(4, 3);
    storeMocks.character.currentCharacterId = 'char-1';
    storeMocks.map.getCurrentLocation = { id: 'azuremyst' };
    storeMocks.map.revertLocation.mockReturnValue(true);
  });

  it('已经揭开过格子：切区先弹确认，不直接 enterArea', async () => {
    // Arrange
    const session = useExplorationSession();

    // Act
    await session.start();

    // Assert
    expect(session.showAreaSwitchConfirm.value).toBe(true);
    expect(session.pendingSwitchAreaId.value).toBe('azuremyst');
    expect(storeMocks.exploration.enterArea).not.toHaveBeenCalled();
  });

  it('0% 进度（一格都没揭开）免确认，直接进新区域', async () => {
    // Arrange
    storeMocks.exploration.state.grid = makeGrid(4, 0);
    const session = useExplorationSession();

    // Act
    await session.start();

    // Assert
    expect(session.showAreaSwitchConfirm.value).toBe(false);
    expect(storeMocks.exploration.enterArea).toHaveBeenCalledWith('azuremyst');
  });

  it('空网格同样不弹确认（尚未真正探索过）', async () => {
    // Arrange
    storeMocks.exploration.state.grid = [];
    const session = useExplorationSession();

    // Act
    await session.start();

    // Assert
    expect(session.showAreaSwitchConfirm.value).toBe(false);
    expect(storeMocks.exploration.enterArea).toHaveBeenCalledWith('azuremyst');
  });

  it('同一区域不重复生成网格', async () => {
    // Arrange
    storeMocks.map.getCurrentLocation = { id: 'durotar' };
    const session = useExplorationSession();

    // Act
    await session.start();

    // Assert
    expect(storeMocks.exploration.enterArea).not.toHaveBeenCalled();
    expect(session.showAreaSwitchConfirm.value).toBe(false);
  });

  it('确认后只进一次新区域并收起弹窗', async () => {
    // Arrange
    const session = useExplorationSession();
    await session.start();
    storeMocks.exploration.enterArea.mockClear();

    // Act
    await session.confirmAreaSwitch();

    // Assert
    expect(storeMocks.exploration.enterArea).toHaveBeenCalledTimes(1);
    expect(storeMocks.exploration.enterArea).toHaveBeenCalledWith('azuremyst');
    expect(session.pendingSwitchAreaId.value).toBeNull();
  });

  it('取消时不 enterArea，只把地图侧当前区域回退到仍在探索的区域（P18-008）', async () => {
    // Arrange
    const session = useExplorationSession();
    await session.start();
    storeMocks.exploration.enterArea.mockClear();

    // Act
    session.cancelAreaSwitch();

    // Assert
    expect(storeMocks.exploration.enterArea).not.toHaveBeenCalled();
    expect(session.pendingSwitchAreaId.value).toBeNull();
    expect(storeMocks.map.revertLocation).toHaveBeenCalledWith('durotar');
  });

  it('区域落库失败只提示一次，不把异常抛给宿主', async () => {
    // Arrange
    storeMocks.exploration.state.grid = makeGrid(4, 0);
    storeMocks.exploration.enterArea.mockRejectedValueOnce(new Error('db down'));
    const session = useExplorationSession();

    // Act
    await expect(session.start()).resolves.toBeUndefined();

    // Assert
    expect(storeMocks.toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'danger' }));
  });

  it('载入进度时检测到落库失败标记，提示后清除标记（P15-1022）', async () => {
    // Arrange
    storeMocks.exploration.persistFailed = true;
    const session = useExplorationSession();

    // Act
    await session.start();

    // Assert
    expect(storeMocks.exploration.init).toHaveBeenCalledWith('char-1');
    expect(storeMocks.toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
    expect(storeMocks.exploration.clearPersistError).toHaveBeenCalled();
  });
});
