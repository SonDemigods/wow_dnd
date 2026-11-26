/**
 * 对战（PvP）面板编排 composable（N5）
 *
 * 从 `NetRoomPopup.vue` 抽出来，原因有二：
 * 1. 面板红线「组件逻辑超 50 行抽 composable」；
 * 2. 建房类型选择、开局门禁、禁用原因、结果文案这几条要同时被「未入房入口」和
 *    「房间内房主视图」两块模板用到，留在组件里就会写两份。
 *
 * 开局动作本身在 `net/hostRuntime.startDuel()`（房主权威：注册化身 → 登记远控单位 →
 * 开战 → 通知对手），本文件只负责**能不能点**和**点完说什么**。
 *
 * v1 已知限制（必须对用户诚实，见面板文案）：本轮信任对手自报面板，**不做面板复算**
 * （设计稿 8.3 留下一轮），也不做回合时限 / 投降 / 等级带拒入。
 */
import { computed, ref } from 'vue';
import {
  getActiveNetHostRuntime,
  NET_PVP_CONSUMABLES_DISABLED,
  useNetRoomStore
} from '@/modules/net';

/** 建房类型（未入房时的选择项） */
export type NetRoomModeChoice = 'coop' | 'pvp';

export function useNetDuel() {
  const room = useNetRoomStore();

  /** 建房类型选择：默认协作副本（保持既有默认行为不变） */
  const modeChoice = ref<NetRoomModeChoice>('coop');
  /** 开局动作进行中（await 期间禁用按钮，避免重复开局） */
  const duelBusy = ref(false);
  /** 开局反馈 / 禁用原因（中文，直接展示在按钮旁） */
  const duelHint = ref('');

  /** 当前房间是否为对战房间 */
  const isDuelRoom = computed(() => room.mode === 'pvp');

  /** 规则徽标（对战面板明示，让「为什么没有战利品」一眼可懂） */
  const duelRuleTags = computed(() => {
    const tags: string[] = [];
    if (NET_PVP_CONSUMABLES_DISABLED) tags.push('消耗品已禁用');
    tags.push('本局不计经验金币掉落');
    tags.push('本版本不校验对手面板数值');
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

  return {
    modeChoice,
    duelBusy,
    duelHint,
    isDuelRoom,
    duelRuleTags,
    duelBlockReason,
    canStartDuel,
    startDuel
  };
}
