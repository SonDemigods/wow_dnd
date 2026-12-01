/**
 * @fileoverview 游戏主界面业务 Composable（P3-163 拆分自 GameMain.vue）
 * @description 封装游戏主界面的面板管理、探索回调、战斗触发、升级动画等业务逻辑。
 * @module composables
 */
import { ref, reactive, computed, watch } from 'vue';
import { useCharacterStore } from '@/modules/character';
import { useTalentStore } from '@/modules/character/talents';
import { useMapStore } from '@/modules/map';
import { useShopStore } from '@/modules/shop';
import { useSkillStore } from '@/modules/skill';
import { useExplorationStore, type MultiOptionEventResult, type EventChoice, type AreaLootPool } from '@/modules/exploration';
import { gameBootstrap } from '@/bootstrap/GameBootstrap';
import { eventBus, GameEvents } from '@/modules/bus';
import { useEnemyStore } from '@/modules/enemy';
import { useCombatStore } from '@/modules/combat';
import { ResourceSystemFactory } from '@/modules/combat/resources';
import { useToast } from '@/composables/useToast';
import { errorReporter } from '@/utils/errorReport';
import { useLogStore } from '@/modules/log';
import { INVENTORY_SIZE } from '@/modules/inventory/service';
import { useInventoryStore } from '@/modules/inventory';
import type { CombatResult } from '@/modules/combat';
// N0/N1：联机（房间状态机 + 双端运行时 + 远程战斗镜像）
import {
  createNetGuestRuntime,
  createNetHostRuntime,
  createNetSpectatorRuntime,
  useNetGridStore,
  useNetMirrorStore,
  useNetRoomStore,
  type NetGuestRuntime,
  type NetHostRuntime,
  type NetSpectatorRuntime
} from '@/modules/net';

export function useGameActions(onExit: () => void) {
  const characterStore = useCharacterStore();
  const mapStore = useMapStore();
  const shopStore = useShopStore();
  const toast = useToast();

  const currentContentTab = ref('map');
  const loading = ref(true);
  /**
   * P15-1002 修复：初始化失败标记。
   * init 异常时 gameBootstrap 已 dispose（UI 回调与升级监听均已解除），
   * 若仍把 loading 置 false，界面会呈现"假活"状态：地图可点但所有回调指向空实现。
   * 保持 true 并置本标记，由 GameMain 渲染错误提示 + 返回主菜单入口。
   */
  const initError = ref(false);
  const showCharacterInfo = ref(false);
  const showInventory = ref(false);
  const showBuild = ref(false);
  const showProgress = ref(false);
  const showShop = ref(false);
  const showQuestBoard = ref(false);
  const showCombat = ref(false);
  const showAudioSettings = ref(false);
  const showSystem = ref(false);
  /** 联机面板 */
  const showNet = ref(false);
  /**
   * 队友侧远程战斗镜像遮罩
   *
   * 队友本机 combatStore 全程 idle，`showCombat` 不会亮起；镜像 Store 一旦收到
   * 快照即置 active，这里据此开遮罩，是「联机期间战斗视图切远程数据源」的落点。
   */
  const showNetCombat = ref(false);
  /**
   * 队友侧共享地图遮罩（N2）
   *
   * 与战斗镜像不同：地图不抢焦点，进副本时只 toast 提示，由队友自己决定何时打开。
   */
  const showNetGrid = ref(false);
  const showMultiOptionEvent = ref(false);
  const currentMultiOptionEvent = ref<MultiOptionEventResult | null>(null);
  /**
   * 弹窗挂载门（懒挂载 + 关闭即卸载）
   *
   * P12-035 说明（澄清语义，非缺陷修复）：`popupMounted.x` 与 `showX` 看似矛盾
   *（"已挂载"却在 @close 里被置回 false），实为两个不同职责：
   * - `popupMounted.x`：控制组件是否被创建（v-if）。首次点击才挂载，避免首屏
   *   实例化全部弹窗；关闭时置 false 卸载，使弹窗内状态与已加载数据随组件销毁，
   *   下次打开重新 initialize —— 这是刻意的"关闭即卸载"设计（弹窗数据每次打开都需刷新）。
   * - `showX`：传给弹窗的 `visible`，控制遮罩可见性。
   * 已知取舍：两者在同一 handler 内同时置 false，组件被同步卸载，
   * BasePopup 的 `.popup-leave-active` 出场动画因此不播放（只有进场动画）。
   * 若要恢复出场动画，需改为"关闭仅置 visible=false，待 Transition after-leave
   * 再卸载"，涉及 BasePopup 与全部弹窗的事件透传，不在 P3 范围内。
   */
  const popupMounted = reactive({
    characterInfo: false, inventory: false, build: false, progress: false,
    shop: false, questBoard: false,
    audioSettings: false, system: false, net: false, netGrid: false,
  });
  /**
   * 联机运行时（房主侧 / 队友侧二选一，随房间角色切换）
   *
   * 持有在 useGameActions 而非弹窗内：弹窗遵循「关闭即卸载」，而运行时必须跨越
   * 弹窗开关一直活着，否则关掉面板就等于断线。
   */
  let netRuntime: NetHostRuntime | NetGuestRuntime | NetSpectatorRuntime | null = null;
  const netRoom = useNetRoomStore();
  const netMirror = useNetMirrorStore();
  const netGrid = useNetGridStore();
  const levelUpTriggered = ref(false);
  let levelUpTimerId: ReturnType<typeof setTimeout> | null = null;

  // P9-024/P9-025：升级时同步天赋点与自动学习技能
  const talentStore = useTalentStore();
  const skillStore = useSkillStore();

  // P6-153 修复：回退对象包含完整的 Character 必要字段，避免下游访问 undefined
  const character = computed(() => characterStore.character || {
    name: '...', level: 1, classId: '', raceId: '', factionId: '',
  });
  const currentHp = computed(() => characterStore.hp);
  const maxHp = computed(() => characterStore.maxHp);
  const currentMp = computed(() => characterStore.mana);
  const maxMp = computed(() => characterStore.maxMana);
  const hpPercent = computed(() => characterStore.hpPercentage);
  const mpPercent = computed(() => characterStore.manaPercentage);
  const showManaBar = computed(() => !ResourceSystemFactory.replacesMana(characterStore.classId));
  const classResourceSystems = computed(() => ResourceSystemFactory.getManaReplacingSystems(characterStore.classId));
  const exp = computed(() => characterStore.exp);
  const expToNext = computed(() => characterStore.expToNextLevel);
  const expPercent = computed(() => characterStore.expPercentage);
  const gold = computed(() => characterStore.gold);
  const currentArea = computed(() => mapStore.getCurrentLocation?.name || '未知区域');
  const hasCurrentLocation = computed(() => !!mapStore.getCurrentLocation);
  const raceIcon = computed(() => characterStore.raceIcon);

  // ==================== 菜单徽章 ====================
  const logStore = useLogStore();
  const inventoryStore = useInventoryStore();

  /** 角色徽章：未分配属性点 */
  const characterBadge = computed(() => characterStore.character?.unallocatedPoints ?? 0);
  /** 背包徽章：满度 ≥ 90% 显示红点（count=-1） */
  const inventoryBadge = computed(() => {
    const used = inventoryStore.inventory.length;
    return used >= INVENTORY_SIZE * 0.9 ? -1 : 0;
  });
  /** 构筑徽章：未分配天赋点 */
  const buildBadge = computed(() => talentStore.availablePoints);
  /**
   * 进度徽章：仅统计日志未读数。
   * P15-1020 修复：原 `activeCount + unreadCount` 把"进行中任务数"计入角标，
   * 接任务后 activeCount 常驻 → 底部进度角标永不消失，失去"有新内容待查看"的提示语义。
   * 任务数展示已由 ProgressPopup 任务分段角标承接，此处只保留"未读"这一可清零事件。
   */
  const progressBadge = computed(() => logStore.unreadCount);

  function showNotif(message: string, type: 'info' | 'success' | 'warning' | 'danger' = 'info') {
    toast.show({ message, type });
  }

  function handleExit() { onExit(); }

  function onClickPanel(name: string) {
    eventBus.emit(GameEvents.UI_CLICK, { source: `nav_${name}` });
    onPanelOpen(name);
  }
  function onPanelOpen(name: string) {
    eventBus.emit(GameEvents.UI_PANEL_OPENED, { panel: name });
  }
  function onPanelClose(name: string) {
    eventBus.emit(GameEvents.UI_PANEL_CLOSED, { panel: name });
  }

  function openAudioFromSystem() {
    popupMounted.audioSettings = true;
    showAudioSettings.value = true;
    onPanelOpen('audio_settings');
  }

  function openNetFromSystem() {
    popupMounted.net = true;
    showNet.value = true;
    onPanelOpen('net');
  }

  /** N2：打开共享地图（由联机面板的「查看共享地图」按钮触发） */
  function openNetGrid() {
    popupMounted.netGrid = true;
    showNetGrid.value = true;
    onPanelOpen('net_grid');
  }

  // ==================== 联机运行时生命周期 ====================

  /**
   * 房间角色 → 运行时的唯一绑定点
   *
   * 房主起 `hostRuntime`（收意图、跑引擎、广播日志与快照、下发结算），队友起
   * `guestRuntime`（发意图、写镜像、结算落本地档）；离房（role 回 null）即销毁。
   * 两者都只创建一次，重复的 role 变化（同值）不重建。
   */
  let netRoleBound: 'host' | 'guest' | null = null;
  watch(
    () => netRoom.role,
    role => {
      if (netRoleBound === role) return;
      netRuntime?.dispose();
      netRuntime = null;
      netRoleBound = role;
      if (role === 'host') netRuntime = createNetHostRuntime();
      // N6 余项：观战席位同为 guest，但运行时是纯只读订阅（无意图、无网格、无结算）
      else if (role === 'guest') netRuntime = netRoom.isSpectator ? createNetSpectatorRuntime() : createNetGuestRuntime();
      else netMirror.reset();
    }
  );

  // 镜像有内容就亮遮罩；结算面板留在遮罩内展示，故以 active||settlement 而非 active 作判据
  watch(
    () => netMirror.active || netMirror.settlement !== null,
    visible => {
      showNetCombat.value = visible;
      if (visible) onPanelOpen('net_combat_mirror');
      else onPanelClose('net_combat_mirror');
    }
  );

  // N2：房主进副本时提示队友去看共享地图（不自动弹窗，避免打断队友自己的操作）
  watch(
    () => netGrid.exploring,
    exploring => {
      if (!exploring || netRoom.isHost) return;
      showNotif(`房主已进入${netGrid.areaName || '副本'}，可在联机面板打开共享地图`, 'info');
    }
  );

  function handleMapTabClick() {
    currentContentTab.value = 'map';
    eventBus.emit(GameEvents.UI_CLICK, { source: 'tab_map' });
    mapStore.saveCurrentTab('map');
  }

  function handleExploreTabClick() {
    if (!hasCurrentLocation.value) {
      showNotif('请先在地图上选择一个区域', 'info');
      return;
    }
    currentContentTab.value = 'explore';
    eventBus.emit(GameEvents.UI_CLICK, { source: 'tab_explore' });
    mapStore.saveCurrentTab('explore');
  }

  async function handleCellExplored(data: { cellType?: string; interactionId?: string }) {
    const cellType = data?.cellType;
    if (cellType === 'shop') {
      const shopId = data?.interactionId || '';
      if (!shopId) { console.warn('[GameMain] 商店交互ID为空，无法打开商店'); return; }
      // P10-007 修复：try/catch 防止 openShop 失败时 unhandled rejection 且无反馈
      try {
        await shopStore.openShop(shopId);
      } catch (e) {
        console.error('[GameActions] 打开商店失败:', e);
        showNotif('打开商店失败，请重试', 'danger');
        return;
      }
      popupMounted.shop = true;
      showShop.value = true;
      onPanelOpen('shop');
    } else if (cellType === 'board') {
      popupMounted.questBoard = true;
      showQuestBoard.value = true;
      onPanelOpen('quest_board');
    }
  }

  /**
   * P15-600 修复：战斗未实际建立时的探索侧收口（三条失败路径共用）。
   *
   * revealGrid 触发战斗前会无条件写入 pendingBattleCell（movePlayer 期间持续拦截移动），
   * 原实现 createEnemy 返回 null 时静默跳过、startCombat 抛错仅 toast，均不清理挂起格，
   * 导致本会话探索死锁（只能刷新页面恢复）。
   * 这里复用 handleCombatLoadFailure（P15-1001）的收口方式：按"逃跑"结算挂起格 ——
   * exploration.onBattleResult(false) 会揭示格子、回退玩家位置并清空 pendingBattleCell；
   * 同时 toast 提示用户并通过 errorReporter 上报，保证异常可监测。
   *
   * @param reason - 失败原因描述（写入上报 context）
   * @param err    - 触发失败的异常（若有），无异常场景以 reason 构造 Error 上报
   */
  async function abortUnstartedBattle(reason: string, err?: unknown): Promise<void> {
    errorReporter.report(err ?? new Error(reason), 'manual', {
      context: `战斗未建立，按失败结算探索挂起格：${reason}`,
    });
    showNotif('战斗触发失败，请重试', 'danger');
    try {
      await useExplorationStore().onBattleResult(false);
    } catch (cleanupErr) {
      console.error('[GameActions] 战斗未建立时探索挂起格收尾异常:', cleanupErr);
    }
  }

  async function handleBattleTriggered(data: { eventData: { monsterId: string; areaLevel: number; lootPool?: AreaLootPool | null } }) {
    const { monsterId, areaLevel, lootPool } = data.eventData;
    // P7-033 修复：try/catch 防止创建/启动战斗失败时静默无反馈
    try {
      const enemy = await useEnemyStore().createEnemy(monsterId, areaLevel);
      // P15-600 修复：怪物创建为空 → 战斗不会建立，立即收口挂起格，避免 movePlayer 永久被拦截
      if (!enemy) {
        await abortUnstartedBattle(`怪物 "${monsterId}" 创建失败（createEnemy 返回空）`);
        return;
      }
      await useCombatStore().startCombat([enemy], { lootPool: lootPool ?? null });
      // P15-600 修复：startCombat 未抛错但战斗未实际进入回合（非法入参被内部拒绝等）→ 同样收口，
      // 且只有战斗真正建立后才打开战斗遮罩
      if (!useCombatStore().isInCombat) {
        await abortUnstartedBattle(`战斗未进入回合（怪物 "${monsterId}"）`);
        return;
      }
      openCombatOverlay();
    } catch (err) {
      console.error('[GameActions] 战斗触发失败:', err);
      // P15-600 修复：异常路径同样收口（原实现仅 toast，挂起格残留导致探索死锁）
      await abortUnstartedBattle('战斗触发异常', err);
    }
  }

  /**
   * P21-029：打开战斗遮罩的唯一写入点。
   *
   * 战斗遮罩只由本 composable 持有，任何"战斗已真实建立"的信号都应经此打开界面，
   * 而不是各处直接改 `showCombat`——绕过本入口的旁路（此前的控制台 `spawn`）会造出
   * "战斗状态机在跑、屏幕上没有战斗界面"的半截状态。
   */
  function openCombatOverlay(): void {
    showCombat.value = true;
  }

  /** P21-029：跨入口的"请展示战斗界面"请求（由绕过探索流程的开战路径 emit） */
  function handleRequestCombatOverlay(): void {
    openCombatOverlay();
  }

  function handleItemFound(data: { itemId: string; count: number; itemName: string }) {
    showNotif(`发现物品: ${data.itemName} x${data.count}`, 'success');
  }
  function handleTrapTriggered(data: { damage: number; trapType: string }) {
    showNotif(`触发${data.trapType}，受到 ${data.damage} 点伤害`, 'danger');
  }
  function handleRandomEvent(data: { message: string; icon: string }) {
    showNotif(data.message, 'info');
  }
  function handleMultiOptionEvent(data: MultiOptionEventResult) {
    // P5-003 修复：不再自动应用第一项，改为弹出选项界面供玩家选择
    currentMultiOptionEvent.value = data;
    showMultiOptionEvent.value = true;
  }

  /**
   * P15-982 修复：事件选项结算 in-flight 标志。
   * applyEventChoice 先应用效果后标 completed，await 期间弹窗尚未关闭，
   * 二次点击会使奖励/伤害重复结算。重复点击在此直接忽略。
   */
  let eventChoiceInFlight = false;

  async function handleEventChoice(choice: EventChoice) {
    if (eventChoiceInFlight) return;
    eventChoiceInFlight = true;
    const explorationStore = useExplorationStore();
    // P10-006 修复：try/catch 防止 applyEventChoice 失败时弹窗永久卡死
    try {
      await explorationStore.applyEventChoice(choice);
    } catch (e) {
      console.error('[GameActions] 事件选择应用失败:', e);
      showNotif('事件处理失败，请重试', 'danger');
    } finally {
      eventChoiceInFlight = false;
      showMultiOptionEvent.value = false;
      currentMultiOptionEvent.value = null;
    }
  }

  function handleMultiOptionEventClose() {
    showMultiOptionEvent.value = false;
    currentMultiOptionEvent.value = null;
    // P15-611 修复：关闭弹窗=事件"未处理"而非"放弃"，不再调用 clearPendingEventCell 清守卫。
    // 原 P13-004 清守卫会让玩家"关闭弹窗→走回同格重摇新事件"规避负面选项；
    // 现在事件格保持 pending，再次点击该格会由 exploration store 重投同一事件供玩家选择。
  }

  function handleCombatClose(_result?: CombatResult) {
    showCombat.value = false;
    onPanelClose('combat');
  }

  /**
   * P15-1001 修复：战斗弹窗懒加载失败（chunk 拉取失败 / 10s 超时）时的退出收口。
   *
   * CombatPopup 是全屏遮罩，errorComponent 无关闭入口时 showCombat 恒为 true，
   * 探索侧 pendingBattleCell 也常驻（movePlayer 被永久阻塞），只能刷新页面。
   * 这里按"逃跑"结算这场未播放的战斗：
   * - combatStore.endCombat('fled') 内部 emit COMBAT_END，
   *   exploration 模块的既有监听（setupCombatListener → onBattleResult(false)）
   *   会揭示格子、回退玩家位置并清空 pendingBattleCell，无需新增跨模块调用；
   * - 战斗未进入回合（isInCombat 为 false，endCombat 会直接 return 且不发事件）时，
   *   直接调用 exploration 的既有 action 收尾，避免挂起格残留。
   */
  async function handleCombatLoadFailure(): Promise<void> {
    showCombat.value = false;
    onPanelClose('combat');
    showNotif('战斗界面加载失败，已退出战斗', 'danger');

    const combatStore = useCombatStore();
    const wasFighting = combatStore.isInCombat;
    if (wasFighting) {
      try {
        await combatStore.endCombat('fled');
      } catch (e) {
        console.error('[GameActions] 战斗弹窗加载失败后结算逃跑异常:', e);
      }
      return;
    }
    // 兜底：战斗未进入回合，COMBAT_END 不会发出，显式收尾探索挂起状态
    try {
      await useExplorationStore().onBattleResult(false);
    } catch (e) {
      console.error('[GameActions] 战斗弹窗加载失败后探索挂起格收尾异常:', e);
    }
  }

  // P11-701 修复：包裹 try/catch，防止 closeShop 失败导致未捕获 rejection
  async function handleShopClose() {
    showShop.value = false;
    popupMounted.shop = false; // P5-029 修复：关闭时复位挂载标记
    onPanelClose('shop');
    try {
      await shopStore.closeShop();
    } catch (e) {
      console.error('[GameActions] 关闭商店失败:', e);
    }
  }

  function onLevelUp(payload: { oldLevel: number; newLevel: number }): void {
    levelUpTriggered.value = true;
    showNotif('升级了！', 'success');
    // P9-024 修复：同步天赋等级到 talentStore，使天赋点立即更新
    talentStore.updateLevel(payload.newLevel);
    // P9-025 修复：升级后自动学习新等级解锁的技能
    // P15-988 修复：原 `void checkLevelUnlocks(true)` 无 catch，自动解锁失败静默丢失。
    // onLevelUp 为事件总线同步回调，此处不改变既有"同步调用 + 通知计时器"混用结构
    // （levelUpTimerId 仅管理升级横幅展示窗口，与解锁异步链路互不依赖），
    // 仅补 .catch 兜底：上报监控 + 中文 toast 提示用户手动检查
    skillStore.checkLevelUnlocks(true).catch((e: unknown) => {
      console.error('[GameActions] 升级自动解锁技能失败:', e);
      errorReporter.report(e instanceof Error ? e : new Error(String(e)), 'manual', {
        context: '升级后自动解锁技能失败，需要玩家手动检查技能面板',
      });
      showNotif('自动解锁技能失败，请手动检查', 'danger');
    });
    if (levelUpTimerId !== null) clearTimeout(levelUpTimerId);
    levelUpTimerId = setTimeout(() => {
      levelUpTimerId = null;
      levelUpTriggered.value = false;
    }, 1500);
  }

  // P5-016 修复：disposed 标记，防止异步 init 在组件卸载后仍注册监听器
  let disposed = false;

  async function init() {
    // P4-025 修复：包裹 try/catch 防止初始化失败导致 loading 卡死
    try {
      const explorationStore = useExplorationStore();
      explorationStore.registerUICallbacks({
        onCellExplored: handleCellExplored,
        onBattleTriggered: handleBattleTriggered,
        onItemFound: handleItemFound,
        onTrapTriggered: handleTrapTriggered,
        onRandomEvent: handleRandomEvent,
        onMultiOptionEvent: handleMultiOptionEvent
      });
      const cid = characterStore.currentCharacterId;
      if (cid) {
        await gameBootstrap.initialize(cid);
        // P5-016 修复：await 后检查 disposed，避免卸载后继续执行
        if (disposed) return;
        const savedTab = await mapStore.getCurrentTab();
        if (disposed) return;
        if (savedTab === 'explore' && hasCurrentLocation.value) {
          currentContentTab.value = 'explore';
        }
      }
      if (disposed) return;
      eventBus.on(GameEvents.CHARACTER_LEVEL_UP, onLevelUp);
      // P21-029：战斗遮罩的跨入口请求（控制台 spawn 等绕过探索流程的开战路径）
      eventBus.on(GameEvents.UI_REQUEST_COMBAT_OVERLAY, handleRequestCombatOverlay);
    } catch (err) {
      console.error('[GameMain] 初始化失败:', err);
      // P15-1002 修复：置错误态并保持 loading=true，
      // 由 GameMain 渲染"初始化失败 + 返回主菜单"提示，不再呈现可交互但无响应的界面
      initError.value = true;
      showNotif('游戏初始化失败，请返回主菜单重新进入', 'danger');
    } finally {
      // P15-1002 修复：失败时不解除 loading（保持错误态，不渲染可交互地图）
      if (!disposed && !initError.value) loading.value = false;
    }
  }

  function cleanup() {
    // P6-152 修复：幂等保护，多次调用安全
    if (disposed) return;
    disposed = true; // P5-016 修复：设置标记，阻止 init 后续执行
    eventBus.off(GameEvents.CHARACTER_LEVEL_UP, onLevelUp);
    // P21-029：与 init 的注册成对解除
    eventBus.off(GameEvents.UI_REQUEST_COMBAT_OVERLAY, handleRequestCombatOverlay);
    if (levelUpTimerId !== null) { clearTimeout(levelUpTimerId); levelUpTimerId = null; }
    // P10-044 修复：显式解除探索模块注册的 UI 回调，
    // 不再依赖 gameBootstrap.dispose()（其内部调用 explorationStore.dispose）间接清理。
    useExplorationStore().unregisterUICallbacks();
    // 联机：先销毁运行时（取消报文订阅与回合定时器），再关链路并清 'net' 事件组
    netRuntime?.dispose();
    netRuntime = null;
    netRoom.dispose();
    netMirror.reset();
    gameBootstrap.dispose();
  }

  return {
    // 状态
    currentContentTab, loading, initError,
    showCharacterInfo, showInventory, showBuild, showProgress,
    showShop, showQuestBoard, showCombat, showAudioSettings, showSystem,
    showNet, showNetCombat, showNetGrid,
    showMultiOptionEvent, currentMultiOptionEvent,
    popupMounted, levelUpTriggered,
    // 计算属性
    character, currentHp, maxHp, currentMp, maxMp, hpPercent, mpPercent,
    showManaBar, classResourceSystems, exp, expToNext, expPercent, gold,
    currentArea, hasCurrentLocation, raceIcon,
    // 菜单徽章
    characterBadge, inventoryBadge, buildBadge, progressBadge,
    // Actions
    // P12-034：面板"打开"侧埋点需与 onPanelClose 成对暴露，
    // 供非底部导航入口（如角色面板跳背包）补发 UI_PANEL_OPENED
    showNotif, handleExit, onClickPanel, onPanelOpen, onPanelClose,
    openAudioFromSystem, openNetFromSystem, openNetGrid, handleMapTabClick, handleExploreTabClick,
    handleCombatClose, handleCombatLoadFailure, handleShopClose,
    handleEventChoice, handleMultiOptionEventClose, handleBattleTriggered,
    // 生命周期
    init, cleanup,
  };
}
