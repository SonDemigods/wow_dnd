/**
 * 对战（PvP）面板编排 composable（N5 / N6）
 *
 * 从 `NetRoomPopup.vue` 抽出来，原因有二：
 * 1. 面板红线「组件逻辑超 50 行抽 composable」；
 * 2. 建房类型选择、开局门禁、禁用原因、结果文案这几条要同时被「未入房入口」和
 *    「房间内房主视图」两块模板用到，留在组件里就会写两份。
 *
 * 开局动作本身在 `net/hostRuntime.startDuel()`（房主权威：注册化身 → 登记远控单位 →
 * 开战 → 通知对手），本文件只负责**能不能点**和**点完说什么**。
 *
 * N6 起对局规则已落地：双端回合时限（连续两次超时判负）、投降（房主本地 / 客侧意图）、
 * 等级带拒入、面板复算（对手上报原始构建数据，房主本地重算比对）。
 * 已知限制只剩「宠物对称化（客侧化身无宠物位）与观战未做」。
 */
import { computed, onScopeDispose, ref, watch } from 'vue';
import type { ComputedRef } from 'vue';
import { useCombatStore } from '@/modules/combat';
import {
  getActiveNetHostRuntime,
  NET_PVP_CONSUMABLES_DISABLED,
  useNetRoomStore
} from '@/modules/net';

/** 建房类型（未入房时的选择项） */
export type NetRoomModeChoice = 'coop' | 'pvp';

/**
 * 回合倒计时（房主面板本地起算；客侧的倒计时在 mirrorStore，由 guestRuntime 驱动）
 *
 * 权威代打永远在房主运行时的定时器上，这里的秒数只是给玩家看的进度条，
 * 归零不做任何本地判定。
 */
export function useNetDuelCountdown(
  isMyTurn: () => boolean,
  timeoutMs: () => number
): { remainSec: Readonly<ComputedRef<number>> } {
  const remainMs = ref(-1);
  let ticker: ReturnType<typeof setInterval> | null = null;
  function stop(): void {
    if (ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
    remainMs.value = -1;
  }
  watch(isMyTurn, myTurn => {
    stop();
    const total = timeoutMs();
    if (!myTurn || !(total > 0)) return;
    const deadline = Date.now() + total;
    remainMs.value = total;
    ticker = setInterval(() => {
      const left = deadline - Date.now();
      if (left <= 0) {
        remainMs.value = 0;
        stop();
        return;
      }
      remainMs.value = left;
    }, 1000);
  });
  onScopeDispose(stop);
  return { remainSec: computed(() => (remainMs.value < 0 ? -1 : Math.ceil(remainMs.value / 1000))) };
}

export function useNetDuel() {
  const room = useNetRoomStore();
  const combat = useCombatStore();

  /** 建房类型选择：默认协作副本（保持既有默认行为不变） */
  const modeChoice = ref<NetRoomModeChoice>('coop');
  /** 开局动作进行中（await 期间禁用按钮，避免重复开局） */
  const duelBusy = ref(false);
  /** 开局反馈 / 禁用原因（中文，直接展示在按钮旁） */
  const duelHint = ref('');

  /** 当前房间是否为对战房间 */
  const isDuelRoom = computed(() => room.mode === 'pvp');

  /** 房主自己的回合（对战房间内，本机引擎轮到 player 侧） */
  const hostIsMyTurn = computed(
    () => room.isHost && isDuelRoom.value && combat.isInCombat && combat.turn === 'player'
  );
  /** 房主视角「对局进行中」（对战房间 + 本机引擎在战斗中），投降按钮的显示位 */
  const inHostDuel = computed(() => room.isHost && isDuelRoom.value && combat.isInCombat);
  /** 房主侧回合剩余秒数（非我方回合为 -1） */
  const { remainSec: hostTurnRemainSec } = useNetDuelCountdown(
    () => hostIsMyTurn.value,
    () => room.rules.turnTimeoutMs
  );

  /** 房主投降的两步确认态（首点置真，再点才执行；对局结束自动解除） */
  const forfeitArmed = ref(false);

  /** 规则徽标（对战面板明示，让「为什么没有战利品」一眼可懂） */
  const duelRuleTags = computed(() => {
    const tags: string[] = [];
    if (NET_PVP_CONSUMABLES_DISABLED) tags.push('消耗品已禁用');
    tags.push('本局不计经验金币掉落');
    tags.push('对手面板由房主复算校验');
    tags.push(`回合时限 ${Math.max(1, Math.round(room.rules.turnTimeoutMs / 1000))} 秒，连续两次超时判负`);
    return tags;
  });

  /**
   * 房主能否开始对战（附中文原因）
   *
   * 判据与 `startDuel()` 内部的权威校验一致，但这里的职责只是**提前把按钮置灰并说明理由**；
   * 真正的门禁仍在运行时侧（网络状态随时可能变化，置灰不是安全边界）。
   */
  const duelBlockReason = computed(() => {
    if (!room.isHost) return '只有房主能开始对战';
    if (!isDuelRoom.value) return '当前房间不是对战房间';
    if (room.guestMembers.length !== 1) return '对战需要一名对手，请先邀请一名队友连入';
    if (room.guestMembers[0]?.connectionState !== 'connected') return '对手链路尚未就绪，请稍候';
    if (!room.guestMembers[0]?.character) return '对手角色数据尚未就绪，请稍候';
    return '';
  });

  const canStartDuel = computed(() => !duelBusy.value && duelBlockReason.value === '');

  /** 点「开始对战」 */
  async function startDuel(): Promise<void> {
    if (duelBusy.value) return;
    duelBusy.value = true;
    duelHint.value = duelBlockReason.value;
    try {
      const runtime = getActiveNetHostRuntime();
      if (!runtime) {
        duelHint.value = '房主运行时未就绪，请重新创建房间';
        return;
      }
      const result = await runtime.startDuel();
      duelHint.value = result.ok ? '' : result.message;
    } finally {
      duelBusy.value = false;
    }
  }

  /** 对局收场（战斗离开进行中态）即解除投降的待确认态 */
  watch(
    () => combat.isInCombat,
    inCombat => {
      if (!inCombat) forfeitArmed.value = false;
    }
  );

  /**
   * 点「投降」（两步确认：首点置备，再点执行）
   *
   * 执行体在 `hostRuntime.forfeitDuel()`——确定生效的 `endCombat('defeat')`，
   * 不是概率制的脱离战斗。
   */
  function forfeitDuel(): void {
    if (!forfeitArmed.value) {
      forfeitArmed.value = true;
      return;
    }
    forfeitArmed.value = false;
    const runtime = getActiveNetHostRuntime();
    if (runtime && runtime.forfeitDuel()) duelHint.value = '已按投降判负收场';
  }

  return {
    modeChoice,
    duelBusy,
    duelHint,
    isDuelRoom,
    hostIsMyTurn,
    inHostDuel,
    hostTurnRemainSec,
    forfeitArmed,
    duelRuleTags,
    duelBlockReason,
    canStartDuel,
    startDuel,
    forfeitDuel
  };
}
