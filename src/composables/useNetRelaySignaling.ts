/**
 * @fileoverview 自动信令编排（联机面板「自动信令」区的逻辑）
 * @description 把本地信令中继（`scripts/net-relay`）接到既有联机三步握手上：
 *              房主把「待应答邀请」的连接码投进会议号，队友从会议号取码加入并回投应答码，
 *              房主收到应答即自动 `acceptAnswer`。**连接码本身与人工粘贴时完全一致**，
 *              `roomStore` 不感知这条通路的存在，中继挂了就用回人工粘贴。
 *
 *              为什么单独成 composable：面板只负责输入框与按钮，「投码 / 取码 / 回执」
 *              这套带异步与生命周期的状态机放这里才测得动（code_rule：组件逻辑超五十行抽组合式函数）。
 *
 *              一个会议号 = 一条自动配对的邀请链路（1 房主 ↔ 1 队友），与既有
 *              「一邀请一链路」模型对齐。要给更多人：各开一个会议号，或继续用人工邀请码。
 *
 *              本地存储只存中继地址与会议号（`wow_dnd_net_ice` 的同族键），
 *              连接码不落盘——它是一次性的临时建链材料，留着只会让人误以为可复用。
 */
import { computed, reactive, ref, type ComputedRef, type Ref } from 'vue';
import {
  createNetRelayClient,
  normalizeNetRelayBaseUrl,
  normalizeNetRelayRoom,
  useNetRoomStore,
  type NetRelayClient,
  type NetRelayDeps,
  type NetRelayEnvelope,
  type NetRelayState
} from '@/modules/net';

/** 本地存储键（与 `wow_dnd_net_ice`、`wow_dnd_error_log` 同前缀） */
const STORAGE_KEY = 'wow_dnd_net_relay';

/** 等中继开流的上限：超时就直接给中文提示回人工，不让玩家干等 */
const OPEN_TIMEOUT_MS = 4000;

/** 面板输入 */
export interface NetRelayForm {
  /** 中继地址，形如 `http://192.168.1.10:5360` */
  baseUrl: string;
  /** 会议号 */
  room: string;
}

/** 自动信令句柄 */
export interface NetRelaySignalingHandle {
  /** 面板输入（双向绑定） */
  form: NetRelayForm;
  /** 中继接入状态 */
  state: Ref<NetRelayState>;
  /** 状态 / 错误提示（中文，直接显示给玩家） */
  hint: Ref<string>;
  /** 动作进行中（禁用按钮防重复触发） */
  busy: Ref<boolean>;
  /** 会议号里的另一方是否已到过（用于把「等待对方」与「已接入」区分开） */
  peerSeen: Ref<boolean>;
  /** 输入是否已具备发起条件 */
  ready: ComputedRef<boolean>;
  /** 从本地存储载入输入 */
  restore(): void;
  /** 校验并持久化；返回中文错误文案，`null` 表示通过 */
  save(): string | null;
  /** 房主：把当前待应答邀请投进会议号并等应答 */
  hostPendingInvite(): Promise<void>;
  /** 队友：从会议号取房主的码加入，并回投本机应答码 */
  joinFromRelay(nick: string): Promise<void>;
  /** 断开中继接入（幂等；不影响人工粘贴那条路） */
  stop(): void;
}

/** 可注入的客户端工厂（单测换成替身，实现零网络） */
export interface NetRelaySignalingDeps {
  clientFactory?: (
    options: {
      baseUrl: string;
      room: string;
      onEnvelope: (envelope: NetRelayEnvelope) => void;
      onState?: (state: NetRelayState, detail: string) => void;
    },
    deps?: NetRelayDeps
  ) => NetRelayClient;
  /** 透传给客户端的依赖注入点（`EventSource` / `fetch` 替身） */
  relayDeps?: NetRelayDeps;
}

function readStored(): NetRelayForm {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { baseUrl: '', room: '' };
    const parsed = JSON.parse(raw) as Partial<NetRelayForm> | null;
    if (!parsed || typeof parsed !== 'object') return { baseUrl: '', room: '' };
    return {
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      room: typeof parsed.room === 'string' ? parsed.room : ''
    };
  } catch {
    return { baseUrl: '', room: '' };
  }
}

function writeStored(form: NetRelayForm): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(form));
  } catch {
    // 隐私模式 / 配额满：下次再填就是了，不能崩在保存上
  }
}

/** 等开流（带超时）：中继不可达时要能明确失败，而不是挂在 SSE 的自动重连上 */
function waitOpen(state: Ref<NetRelayState>, timeoutMs: number): Promise<boolean> {
  if (state.value === 'open') return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearInterval(watcher);
      clearTimeout(timer);
      resolve(ok);
    };
    const watcher = setInterval(() => {
      if (state.value === 'open') finish(true);
    }, 30);
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

/**
 * 创建自动信令句柄
 *
 * 生命周期：`onScopeDispose` 里自动断开，面板关掉不留连接。
 */
export function useNetRelaySignaling(deps: NetRelaySignalingDeps = {}): NetRelaySignalingHandle {
  const room = useNetRoomStore();
  const stored = readStored();

  const form = reactive<NetRelayForm>({ baseUrl: stored.baseUrl, room: stored.room });
  const state = ref<NetRelayState>('idle');
  const hint = ref('');
  const busy = ref(false);
  const peerSeen = ref(false);

  const clientFactory = deps.clientFactory ?? createNetRelayClient;
  let client: NetRelayClient | null = null;

  const ready = computed(() => {
    const checked = normalizeNetRelayBaseUrl(form.baseUrl);
    return checked.ok && normalizeNetRelayRoom(form.room).length > 0;
  });

  const stop = (): void => {
    client?.close();
    client = null;
    state.value = 'idle';
    peerSeen.value = false;
  };

  /**
   * 发起一次接入
   *
   * `onEnvelope` 收到的是中继搬运的一步（offer / answer / 对方转发的失败原因），
   * 具体怎么接回房间 Store 由两个动作各自决定。
   */
  const start = (
    baseUrl: string,
    roomCode: string,
    onEnvelope: (envelope: NetRelayEnvelope) => void
  ): NetRelayClient | null => {
    stop();
    client = clientFactory(
      {
        baseUrl,
        room: roomCode,
        onEnvelope: envelope => {
          if (envelope.kind !== 'relay-error') peerSeen.value = true;
          onEnvelope(envelope);
        },
        onState: next => {
          state.value = next;
        }
      },
      deps.relayDeps
    );
    return client;
  };

  /** 校验 + 落盘，返回可直接显示的中文错误 */
  const save = (): string | null => {
    const checked = normalizeNetRelayBaseUrl(form.baseUrl);
    if (!checked.ok) {
      hint.value = checked.message;
      return checked.message;
    }
    const code = normalizeNetRelayRoom(form.room);
    if (!code) {
      hint.value = '会议号不合法：请用 4-12 位字母、数字或连字符';
      return hint.value;
    }
    form.baseUrl = checked.url;
    form.room = code;
    writeStored({ baseUrl: checked.url, room: code });
    return null;
  };

  const hostPendingInvite = async (): Promise<void> => {
    if (busy.value) return;
    const failure = save();
    if (failure) return;
    if (!room.isHost) {
      hint.value = '只有房主能用信令送达邀请，请先创建房间';
      return;
    }
    const invite = room.invites.find(item => item.state === 'pending' && item.code);
    if (!invite) {
      hint.value = '没有待应答的邀请码，请先点「新建邀请码」';
      return;
    }
    busy.value = true;
    try {
      const opened = start(form.baseUrl, form.room, envelope => {
        if (envelope.kind === 'relay-error') {
          hint.value = `对方中继报错：${envelope.message || '未知原因'}`;
          return;
        }
        if (envelope.kind !== 'answer' || envelope.forId !== invite.id) return;
        void acceptRelayAnswer(invite.id, envelope.code, envelope.nick);
      });
      if (!opened) return;
      hint.value = '正在接入中继…';
      if (!(await waitOpen(state, OPEN_TIMEOUT_MS))) {
        hint.value = '连不上中继：请核对地址与会议号（队友也可改用人工粘贴连接码）';
        stop();
        return;
      }
      const sent = await opened.publish({ kind: 'offer', forId: invite.id, code: invite.code, nick: room.nick });
      hint.value = sent.ok ? `邀请已投到会议号 ${form.room}，等队友点「用信令加入」` : sent.message;
      if (!sent.ok) stop();
    } finally {
      busy.value = false;
    }
  };

  /** 房主侧：队友的应答码到达，接回既有 `acceptAnswer` */
  const acceptRelayAnswer = async (inviteId: string, code: string, nick: string): Promise<void> => {
    const result = await room.acceptAnswer(inviteId, code);
    if (!result.ok) {
      hint.value = `接受应答失败：${result.message}`;
      return;
    }
    hint.value = `${nick || '队友'}已接入`;
    stop();
  };

  const joinFromRelay = async (nick: string): Promise<void> => {
    if (busy.value) return;
    const failure = save();
    if (failure) return;
    if (room.isActive) {
      hint.value = '已在房间里，无需再用信令加入';
      return;
    }
    const trimmed = nick.trim();
    if (!trimmed) {
      hint.value = '请先填昵称';
      return;
    }
    busy.value = true;
    try {
      const opened = start(form.baseUrl, form.room, envelope => {
        if (envelope.kind === 'relay-error') {
          hint.value = `房主中继报错：${envelope.message || '未知原因'}`;
          return;
        }
        if (envelope.kind !== 'offer' || !envelope.code) return;
        if (room.isActive) return;
        void joinWithOffer(envelope, trimmed);
      });
      if (!opened) return;
      hint.value = '正在接入中继…';
      if (!(await waitOpen(state, OPEN_TIMEOUT_MS))) {
        hint.value = '连不上中继：请核对地址与会议号（也可改用人工粘贴连接码）';
        stop();
        return;
      }
      hint.value = '已接入，等房主出码…';
    } finally {
      busy.value = false;
    }
  };

  /** 队友侧：拿到房主的码就走既有 `joinRoom`，再把本机应答码投回去 */
  const joinWithOffer = async (offer: NetRelayEnvelope, nick: string): Promise<void> => {
    const target = client;
    const joined = await room.joinRoom(offer.code, nick);
    if (!joined.ok) {
      hint.value = `加入失败：${joined.message}`;
      return;
    }
    if (!target) {
      hint.value = '中继接入已断开，应答码没能投回去，请改用人工粘贴';
      return;
    }
    const sent = await target.publish({ kind: 'answer', forId: offer.forId, code: room.localAnswerCode, nick });
    hint.value = sent.ok ? '应答码已回投，等房主接受' : `应答码回投失败：${sent.message}`;
  };

  const restore = (): void => {
    const latest = readStored();
    form.baseUrl = latest.baseUrl;
    form.room = latest.room;
  };

  return { form, state, hint, busy, peerSeen, ready, restore, save, hostPendingInvite, joinFromRelay, stop };
}
