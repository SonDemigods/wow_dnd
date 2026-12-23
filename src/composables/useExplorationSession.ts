/**
 * @fileoverview 探索会话生命周期共用入口（2D / 3D 双档）
 * @description 承载"进入探索页 → 载入角色探索进度 → 按地图当前区域生成网格"这一段初始化，
 *              以及 P15-601 的区域切换进度覆盖确认。3D 化改造 D1 前这段逻辑只写在
 *              ExplorationView 的 onMounted 里，而 3D 档根本不挂载该组件，导致 3D 场景
 *              拿到空网格（grid 长度 0、实例场 count 0）—— 画面只剩玩家棋子与空地。
 *              与 useExplorationMove 同一口径：两条渲染档共用一份会话初始化，杜绝两写漂移。
 * @module composables/useExplorationSession
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { useExplorationStore } from '@/modules/exploration';
import { useCharacterStore } from '@/modules/character';
import { useMapStore } from '@/modules/map';
import { useToast } from '@/composables/useToast';

/** 会话句柄 */
export interface ExplorationSessionHandle {
  /** P15-601：待确认切换的目标区域（非空表示已弹出覆盖确认，等待用户决定） */
  pendingSwitchAreaId: Ref<string | null>;
  /** 是否展示区域切换覆盖确认弹窗 */
  showAreaSwitchConfirm: ComputedRef<boolean>;
  /** 载入探索进度并按地图当前区域生成网格（宿主在 onMounted 里调用） */
  start: () => Promise<void>;
  /** 用户确认放弃未完成进度后执行区域切换（取消则不调用 enterArea） */
  confirmAreaSwitch: () => Promise<void>;
  /** 取消区域切换：把地图侧的「当前区域」回退到仍在探索的区域（P18-008） */
  cancelAreaSwitch: () => void;
}

/**
 * 建立探索会话
 *
 * 必须在 setup 中调用（内部取 Store 与 toast）。宿主组件只负责在挂载时 `void start()`、
 * 并把 `showAreaSwitchConfirm` / `confirmAreaSwitch` / `cancelAreaSwitch` 接到确认弹窗上。
 */
export function useExplorationSession(): ExplorationSessionHandle {
  const explorationStore = useExplorationStore();
  const characterStore = useCharacterStore();
  const mapStore = useMapStore();
  const toast = useToast();

  const pendingSwitchAreaId = ref<string | null>(null);
  const showAreaSwitchConfirm = computed(() => pendingSwitchAreaId.value !== null);

  /**
   * 是否有"丢了会疼"的进度（口径与界面右上角的探索进度百分比一致：按已揭开格数算）
   *
   * 刚进入区域、一格都没揭开时进度是 0%，此时没有任何可丢弃的东西，
   * 弹「将丢弃未完成的探索进度」只是摩擦（`hasIncompleteExploration` 只看目标是否达成，
   * 0% 时同样为 true），因此确认弹窗只在真的揭开过格子后才出现。
   */
  function hasDiscardableProgress(): boolean {
    return explorationStore.state.grid.some(row => row.some(cell => cell.explored));
  }

  /** 载入当前区域网格：仅在区域变化时重新生成，未完成进度先弹确认 */
  async function initExploration(): Promise<void> {
    const currentLocation = mapStore.getCurrentLocation;

    // 未选择区域时无需操作（computed grid 会自动返回空数组）
    if (!currentLocation) return;

    const targetArea = currentLocation.id;

    // 只有切换区域时才重新生成探索网格
    if (explorationStore.currentAreaId === targetArea) return;

    // P15-601 修复：char_exploration 每角色单行，enterArea 会直接覆盖旧区域进度；
    // 有未完成进度时先弹确认，用户放弃则保持原区域进度不被清除
    if (explorationStore.hasIncompleteExploration && hasDiscardableProgress()) {
      pendingSwitchAreaId.value = targetArea;
      return;
    }
    await enterAreaSafely(targetArea, '进入区域失败，请重试');
  }

  /** enterArea 的统一收口：P15-955 该调用在区域关键内容查询异常时会抛错并保持未落库 */
  async function enterAreaSafely(areaId: string, failMessage: string): Promise<void> {
    try {
      await explorationStore.enterArea(areaId);
    } catch (err) {
      console.error('[useExplorationSession] enterArea 失败:', err);
      toast.show({ message: failMessage, type: 'danger' });
    }
  }

  async function start(): Promise<void> {
    // P5-017 修复：包裹 try/catch，避免初始化失败导致未捕获 rejection
    try {
      const characterId = characterStore.currentCharacterId;
      if (characterId) {
        // P15-1022 修复：init 会从 DB 重载并整体覆盖内存网格。若此前 persistState 落库失败
        // （内存有未写入 DB 的进度），此次重载会把网格回滚成 DB 旧快照且无任何提示。
        // 择小方案：不改回滚逻辑，仅在检测到失败标记时 toast 告知玩家"进度可能未完全保存"，
        // 并清除标记，避免同一失败每次切回探索页重复提示。
        const hadPersistError = explorationStore.persistFailed;
        await explorationStore.init(characterId);
        if (hadPersistError) {
          toast.show({ message: '探索进度可能未完全保存', type: 'warning' });
          explorationStore.clearPersistError();
        }
      }
      await initExploration();
    } catch (err) {
      console.error('[useExplorationSession] 初始化失败:', err);
      toast.show({ message: '探索初始化失败', type: 'danger' });
    }
  }

  async function confirmAreaSwitch(): Promise<void> {
    const targetArea = pendingSwitchAreaId.value;
    pendingSwitchAreaId.value = null;
    if (!targetArea) return;
    await enterAreaSafely(targetArea, '进入区域失败，请重试');
  }

  /**
   * 取消区域切换：把地图侧的「当前区域」回退到仍在探索的区域（P18-008）
   *
   * 进入流程是「地图页确认 → enterZone 已改 currentLocation 并落库 → 探索页才弹进度确认」，
   * 因此只把 pendingSwitchAreaId 置空并不等于取消：顶栏「区域:」与进度弹窗仍显示新区域，
   * 网格与配色主题仍是旧区域，且每次切回探索页都会重复弹同一确认。
   */
  function cancelAreaSwitch(): void {
    pendingSwitchAreaId.value = null;
    const stillExploringAreaId = explorationStore.currentAreaId;
    if (!stillExploringAreaId) return;
    if (!mapStore.revertLocation(stillExploringAreaId)) {
      toast.show({ message: '区域回退失败，请重新进入该区域', type: 'warning' });
    }
  }

  return { pendingSwitchAreaId, showAreaSwitchConfirm, start, confirmAreaSwitch, cancelAreaSwitch };
}
