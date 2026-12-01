<template>
  <BasePopup
    :visible="visible"
    title="联机房间"
    max-width="640px"
    :show-footer-close="false"
    @close="$emit('close')"
  >
    <!-- ==================== 未入房：建房 / 加房入口 ==================== -->
    <div v-if="!room.isActive" class="net-body">
      <div class="net-row">
        <span class="net-label">联机昵称</span>
        <input v-model="nickInput" class="net-input" maxlength="12" placeholder="给旅伴看的名字" />
      </div>

      <div class="net-row">
        <span class="net-label">房间类型</span>
        <button
          :class="['popup-footer-btn', { confirm: modeChoice === 'coop' }]"
          :disabled="busy || spectatorJoin"
          @click="modeChoice = 'coop'"
        >
          协作副本
        </button>
        <button
          :class="['popup-footer-btn', { confirm: modeChoice === 'pvp' }]"
          :disabled="busy || spectatorJoin"
          @click="modeChoice = 'pvp'"
        >
          对战（1 对 1）
        </button>
      </div>
      <p v-if="modeChoice === 'pvp'" class="net-hint">
        对战只支持 2 人、没有探索网格，胜负只记战绩：不发经验、金币与掉落。
      </p>

      <div class="net-actions">
        <button class="popup-footer-btn confirm" :disabled="busy" @click="onCreateRoom">
          {{ modeChoice === 'pvp' ? '创建对战房间' : '创建房间' }}
        </button>
        <button class="popup-footer-btn" :disabled="busy" @click="joinPanelOpen = !joinPanelOpen">
          {{ joinPanelOpen ? '收起' : '加入房间' }}
        </button>
      </div>

      <div v-if="joinPanelOpen" class="net-block">
        <label class="net-row net-check">
          <input v-model="spectatorJoin" type="checkbox" :disabled="busy" />
          <span>以观战身份加入</span>
        </label>
        <p v-if="spectatorJoin" class="net-hint">
          观战不占战斗席位（观战席上限 {{ NET_MAX_SPECTATORS }} 人），可进入任意房型，
          只读观看战斗镜像与聊天，不能行动或开局；对战房第三人也能以观战身份进入。
        </p>
        <p v-else class="net-hint">粘贴房主给你的「邀请连接码」，生成应答码后再发回给房主。</p>
        <textarea v-model="offerInput" class="net-code-area" placeholder="粘贴邀请连接码"></textarea>
        <button class="popup-footer-btn confirm" :disabled="busy || !offerInput.trim()" @click="onJoinRoom">
          {{ spectatorJoin ? '生成观战应答码' : '生成应答码' }}
        </button>
      </div>

      <!-- 高级：自建 TURN 中继（公网对称 NAT 打洞失败时的兜底，设计稿 2.1） -->
      <div class="net-block">
        <button class="popup-footer-btn" @click="advancedOpen = !advancedOpen">
          {{ advancedOpen ? '收起高级设置' : '高级：自建 TURN 中继' }}
        </button>
        <template v-if="advancedOpen">
          <p class="net-hint">
            局域网或能直连的公网无需设置。只有在「双方都能出码却连不通」时才需要自建 TURN，
            把地址与凭据填在这里；配置只存本机浏览器，且在下次建房 / 加房时生效。
          </p>
          <textarea
            v-model="turnForm.urls"
            class="net-code-area"
            placeholder="turn:turn.example.org:3478（可多行）"
          ></textarea>
          <div class="net-row">
            <span class="net-label">用户名</span>
            <input v-model="turnForm.username" class="net-input" maxlength="64" placeholder="匿名中继可留空" />
          </div>
          <div class="net-row">
            <span class="net-label">凭据</span>
            <input v-model="turnForm.credential" class="net-input" maxlength="128" type="password" />
          </div>
          <div class="net-row">
            <span class="net-label">STUN</span>
            <input v-model="turnForm.stuns" class="net-input" maxlength="160" :placeholder="NET_DEFAULT_STUN" />
          </div>
          <p class="net-hint">生效中的 STUN：{{ activeStuns.join('、') }}</p>
          <div class="net-actions">
            <button class="popup-footer-btn confirm" @click="onSaveTurn">保存并启用</button>
            <button v-if="hasTurn" class="popup-footer-btn" @click="onClearTurn">停用中继</button>
          </div>
          <p v-if="turnError" class="net-error">{{ turnError }}</p>
        </template>
      </div>

      <!-- 自动信令（可选）：自选运行本地小工具后，两边填同一会议号即可免复制粘贴 -->
      <div class="net-block">
        <div class="net-row">
          <span class="net-label">信令中继</span>
          <input
            v-model="relayForm.baseUrl"
            class="net-input"
            maxlength="120"
            placeholder="http://192.168.1.10:5360（不用则留空）"
          />
        </div>
        <div class="net-row">
          <span class="net-label">会议号</span>
          <input v-model="relayForm.room" class="net-input" maxlength="12" placeholder="双方填同一个" />
          <button class="popup-footer-btn" @click="rollRelayRoom">换一个</button>
        </div>
        <div class="net-actions">
          <button
            class="popup-footer-btn"
            :disabled="busy || relayBusy || !relayReady"
            :title="relayReady ? '' : '先填中继地址与会议号'"
            @click="onRelayJoin"
          >
            用信令加入
          </button>
          <button v-if="relayState !== 'idle'" class="popup-footer-btn" @click="onRelayStop">断开信令</button>
        </div>
        <p v-if="relayHint" class="net-hint">{{ relayHint }}</p>
        <p class="net-hint">
          跑法：在一台双方都连得上的机器上执行 npm run net-relay，照它打印的地址与会议号填两边即可；
          不跑它时，上面的手工粘贴连接码照常可用。
        </p>
      </div>

      <p class="net-note">
        全程无需服务器：连接码里带着建链所需的信息，你们手动互发即可完成连接。
      </p>
    </div>

    <!-- ==================== 房间内 ==================== -->
    <div v-else class="net-body">
      <div class="net-row net-status">
        <span class="net-tag">{{ room.isHost ? '房主' : room.isSpectator ? '观战' : '队友' }}</span>
        <span class="net-tag">{{ phaseLabel }}</span>
        <span class="net-tag">{{ room.mode === 'coop' ? '协作副本' : '对战' }}</span>
        <span class="net-tag">房间号 {{ room.roomId }}</span>
      </div>

      <!-- 成员表 -->
      <div class="net-block">
        <h3 class="net-section-title">
          选手 {{ room.playerCount }} / {{ room.capacity }} · 观战 {{ room.spectatorCount }} / {{ NET_MAX_SPECTATORS }}
        </h3>
        <ul class="net-members">
          <li v-for="m in room.members" :key="m.peerId" class="net-member">
            <span :class="['net-lamp', `lamp-${m.connectionState}`]"></span>
            <span class="net-member-name">{{ m.nick }}</span>
            <span v-if="m.isHost" class="net-badge">房主</span>
            <span v-if="m.spectator" class="net-badge">观战中</span>
            <span v-if="m.isSelf" class="net-badge net-badge-self">我</span>
            <span v-if="m.character" class="net-member-sub">Lv.{{ m.character.level }} {{ m.character.className }}</span>
            <span class="net-member-latency">{{ latencyLabel(m) }}</span>
          </li>
        </ul>
      </div>

      <!-- 对战（N5 / N6）：房主开局，双端时限与投降 -->
      <div v-if="isDuelRoom" class="net-block">
        <h3 class="net-section-title">对战</h3>
        <p class="net-hint">{{ duelRuleTags.join(' · ') }}</p>
        <template v-if="room.isHost">
          <button class="popup-footer-btn confirm" :disabled="!canStartDuel" @click="onStartDuel">
            开始对战
          </button>
          <button v-if="inHostDuel" class="popup-footer-btn" @click="onForfeitDuel">
            {{ forfeitArmed ? '确认投降判负？' : '投降' }}
          </button>
          <p v-if="hostIsMyTurn && hostTurnRemainSec >= 0" class="net-hint">
            你的回合剩余 {{ hostTurnRemainSec }} 秒（超时按防御代打，连续两次判负）
          </p>
          <p v-if="duelBlockReason" class="net-hint">{{ duelBlockReason }}</p>
          <p v-else-if="duelHint" class="net-hint">{{ duelHint }}</p>
        </template>
        <p v-else-if="room.isSpectator" class="net-hint">你以观战身份观看本局对战，不能行动。</p>
        <p v-else class="net-hint">等房主点「开始对战」；对局中可在战斗镜像里投降。</p>
      </div>

      <!-- 房主：邀请码 -->
      <div v-if="room.isHost" class="net-block">
        <h3 class="net-section-title">邀请</h3>
        <p v-if="!room.canInvite" class="net-hint">
          席位已满（选手 {{ room.capacity }} 人、观战 {{ NET_MAX_SPECTATORS }} 人全部占满）。
        </p>
        <button v-else class="popup-footer-btn confirm" :disabled="busy" @click="onCreateInvite">
          新建邀请码
        </button>
        <div v-for="invite in room.invites" :key="invite.id" class="net-invite">
          <div class="net-invite-head">
            <span :class="['net-tag', `state-${invite.state}`]">{{ inviteStateLabel(invite) }}</span>
            <button
              v-if="invite.state !== 'connected'"
              class="popup-footer-btn"
              @click="copyText(invite.code)"
            >
              复制邀请码
            </button>
          </div>
          <textarea v-if="invite.state !== 'connected'" class="net-code-area" readonly :value="invite.code"></textarea>
          <div v-if="invite.state === 'pending'" class="net-row">
            <input v-model="answers[invite.id]" class="net-input" placeholder="粘贴对方的应答码" />
            <button
              class="popup-footer-btn confirm"
              :disabled="busy || !(answers[invite.id] || '').trim()"
              @click="onAcceptAnswer(invite.id)"
            >
              接受
            </button>
          </div>
          <p v-if="invite.error" class="net-error">{{ invite.error }}</p>
        </div>
      </div>

      <!-- 队友：应答码 -->
      <div v-else class="net-block">
        <h3 class="net-section-title">你的应答码</h3>
        <p class="net-hint">把下面这段发给房主，等房主点「接受」后即可入房。</p>
        <textarea class="net-code-area" readonly :value="room.localAnswerCode"></textarea>
        <button class="popup-footer-btn confirm" @click="copyText(room.localAnswerCode)">复制应答码</button>
      </div>

      <!-- 房主：把待应答的邀请码投进会议号，队友的应答码自动回来 -->
      <div v-if="room.isHost" class="net-block">
        <h3 class="net-section-title">自动信令（可选）</h3>
        <div class="net-row">
          <span class="net-label">信令中继</span>
          <input
            v-model="relayForm.baseUrl"
            class="net-input"
            maxlength="120"
            placeholder="http://192.168.1.10:5360（不用则留空）"
          />
        </div>
        <div class="net-row">
          <span class="net-label">会议号</span>
          <input v-model="relayForm.room" class="net-input" maxlength="12" placeholder="队友填同一个" />
          <button class="popup-footer-btn" @click="rollRelayRoom">换一个</button>
        </div>
        <div class="net-actions">
          <button
            class="popup-footer-btn"
            :disabled="busy || relayBusy || !relayReady"
            :title="relayReady ? '' : '先填中继地址与会议号'"
            @click="onRelayHost"
          >
            用信令送达邀请
          </button>
          <button v-if="relayState !== 'idle'" class="popup-footer-btn" @click="onRelayStop">断开信令</button>
        </div>
        <p v-if="relayHint" class="net-hint">{{ relayHint }}</p>
      </div>

      <!-- 聊天 -->
      <div class="net-block">
        <h3 class="net-section-title">队伍频道</h3>
        <ul ref="chatListRef" class="net-chat">
          <li v-for="entry in room.chat" :key="entry.id" :class="['net-chat-item', { self: entry.self }]">
            <span class="net-chat-nick">{{ entry.nick }}：</span>{{ entry.text }}
          </li>
          <li v-if="room.chat.length === 0" class="net-hint">还没有消息。</li>
        </ul>
        <div class="net-row">
          <input
            v-model="chatInput"
            class="net-input"
            maxlength="120"
            placeholder="说点什么"
            @keyup.enter="onSendChat"
          />
          <button class="popup-footer-btn confirm" @click="onSendChat">发送</button>
        </div>
      </div>

      <div v-if="room.lastError" class="net-error">{{ room.lastError.message }}</div>

      <div class="net-actions">
        <button
          v-if="!room.isHost && !room.isSpectator && room.phase === 'dungeon'"
          class="popup-footer-btn confirm"
          @click="$emit('openGrid')"
        >
          查看共享地图
        </button>
        <button class="popup-footer-btn danger" @click="onLeave">离开房间</button>
      </div>
    </div>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 联机房间面板
 * @description 建房 / 加房、连接码复制与应答、成员表与连接灯、队伍聊天、离房，
 *              「高级」区的自建 TURN 中继配置（`useNetTurnConfig`），以及可选的
 *              「自动信令」区（`useNetRelaySignaling`：配合本地小工具免掉复制粘贴）。
 *              UI 只读写 `useNetRoomStore` 与 `buildCharacterSnapshot`，不直接触传输层
 *              （eslint 约束：组件只允许从 `@/modules/net` 入口导入）。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import BasePopup from '../common/BasePopup.vue';
import { useNetTurnConfig } from '@/composables/useNetTurnConfig';
import { useNetRelaySignaling } from '@/composables/useNetRelaySignaling';
import { useNetDuel } from '@/composables/useNetDuel';
import {
  createNetRelayRoomCode,
  NET_DEFAULT_STUN,
  NET_MAX_SPECTATORS,
  buildCharacterSnapshot,
  useNetRoomStore,
  type NetInvite,
  type NetMember
} from '@/modules/net';

defineProps<{ visible: boolean }>();
defineEmits<{ (e: 'close'): void; (e: 'openGrid'): void }>();

const room = useNetRoomStore();

/** 对战（N5）：建房类型选择、开局门禁与提示文案 */
const {
  modeChoice,
  duelHint,
  isDuelRoom,
  duelRuleTags,
  duelBlockReason,
  canStartDuel,
  startDuel,
  hostIsMyTurn,
  inHostDuel,
  hostTurnRemainSec,
  forfeitArmed,
  forfeitDuel
} = useNetDuel();

const nickInput = ref('');
const offerInput = ref('');
const chatInput = ref('');
const joinPanelOpen = ref(false);
/** 以观战身份加入（N6 余项：只读席位，不进战斗成员容量，房型无关） */
const spectatorJoin = ref(false);
/** 异步动作进行中（建房 / 加房 / 生成信令都要 await，期间禁用按钮防重复触发） */
const busy = ref(false);
/** 每条邀请对应的应答码输入 */
const answers = reactive<Record<string, string>>({});
const chatListRef = ref<HTMLElement | null>(null);

/** 「高级」区展开状态与保存反馈 */
const advancedOpen = ref(false);
const turnError = ref('');
// 解构成顶层绑定：模板只对顶层 ref 自动解包，挂在对象里的 `ComputedRef` 取不到值
const { form: turnForm, hasTurn, activeStuns, restore: restoreTurn, save: saveTurn, clearTurn } = useNetTurnConfig();

// 面板打开即把本地中继配置应用到房间 Store：建房 / 加房只读这两项，
// 而 `setTurn` / `setIceServers` 入房后不再生效，因此必须在未入房的这一屏完成
restoreTurn();

function onSaveTurn(): void {
  turnError.value = saveTurn() ?? '';
}

function onClearTurn(): void {
  turnError.value = '';
  clearTurn();
}

/** 自动信令（N4 可选通路）：与人工粘贴共用同一套连接码，中继不可达就退回人工 */
const {
  form: relayForm,
  state: relayState,
  hint: relayHint,
  busy: relayBusy,
  ready: relayReady,
  restore: restoreRelay,
  hostPendingInvite,
  joinFromRelay,
  stop: stopRelay
} = useNetRelaySignaling();
restoreRelay();
// 面板卸载即断开信令接入，不留长连接（人工粘贴那条路不受影响）
onBeforeUnmount(stopRelay);

function rollRelayRoom(): void {
  relayForm.room = createNetRelayRoomCode();
  relayHint.value = '';
}

function onRelayJoin(): void {
  void joinFromRelay(nickInput.value.trim());
}

function onRelayHost(): void {
  void hostPendingInvite();
}

function onRelayStop(): void {
  stopRelay();
  relayHint.value = '';
}

const PHASE_LABELS: Record<string, string> = {
  idle: '未在房间',
  hosting: '等待队友',
  joining: '连接中',
  lobby: '大厅',
  dungeon: '副本中',
  closing: '关闭中'
};
const phaseLabel = computed(() => PHASE_LABELS[room.phase] ?? room.phase);

function inviteStateLabel(invite: NetInvite): string {
  if (invite.state === 'connected') return '已连接';
  if (invite.state === 'failed') return '失败';
  return '等待应答';
}

function latencyLabel(member: NetMember): string {
  if (member.isSelf) return '本机';
  if (member.connectionState !== 'connected') return member.connectionState === 'connecting' ? '连接中' : '离线';
  return member.latency >= 0 ? `${member.latency}ms` : '延迟测量中';
}

// 聊天新消息自动滚到底
watch(
  () => room.chat.length,
  async () => {
    await nextTick();
    const el = chatListRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  }
);

async function copyText(text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 非安全上下文（http://192.168.x.x 局域网访问）没有 clipboard API，退化为选中让用户手动复制
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand?.('copy');
    document.body.removeChild(el);
  }
}

async function runGuarded(action: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await action();
  } finally {
    busy.value = false;
  }
}

function onCreateRoom(): void {
  void runGuarded(async () => {
    const snapshot = buildCharacterSnapshot(nickInput.value.trim());
    if (!snapshot) {
      room.leaveRoom();
      return;
    }
    room.setSelfCharacter(snapshot);
    await room.createRoom({ nick: nickInput.value.trim() || snapshot.name, mode: modeChoice.value });
  });
}

/** 房主点「开始对战」（真正的门禁在 hostRuntime.startDuel 内） */
function onStartDuel(): void {
  void startDuel();
}

/** 房主点「投降」（两步确认，执行体在 hostRuntime.forfeitDuel：确定生效，不是概率制脱离） */
function onForfeitDuel(): void {
  forfeitDuel();
}

function onJoinRoom(): void {
  void runGuarded(async () => {
    const snapshot = buildCharacterSnapshot(nickInput.value.trim());
    if (!snapshot) return;
    room.setSelfCharacter(snapshot);
    await room.joinRoom(offerInput.value, nickInput.value.trim() || snapshot.name, {
      spectator: spectatorJoin.value
    });
    joinPanelOpen.value = false;
  });
}

function onCreateInvite(): void {
  void runGuarded(async () => {
    await room.createInvite();
  });
}

function onAcceptAnswer(inviteId: string): void {
  void runGuarded(async () => {
    await room.acceptAnswer(inviteId, answers[inviteId] ?? '');
    answers[inviteId] = '';
  });
}

function onSendChat(): void {
  const text = chatInput.value.trim();
  if (!text) return;
  room.sendChat(text);
  chatInput.value = '';
}

function onLeave(): void {
  room.leaveRoom();
  joinPanelOpen.value = false;
  offerInput.value = '';
}
</script>

<style lang="less" scoped>
.net-body {
  .flex-col();
  gap: @spacing-md;
}

.net-row {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
}

.net-label {
  min-width: 76px;
  color: @text-primary;
  font-size: @font-small;
}

.net-check {
  cursor: pointer;
  font-size: @font-small;
  color: @text-primary;

  input {
    cursor: pointer;
  }
}

.net-input {
  flex: 1;
  padding: @spacing-xs @spacing-sm;
  border: @border-card;
  border-radius: 4px;
  background: @primary-bg;
  color: @text-primary;
}

.net-actions {
  display: flex;
  gap: @spacing-sm;
}

.net-block {
  .flex-col();
  gap: @spacing-xs;
  padding: @spacing-sm;
  border: @border-card;
  border-radius: 6px;
}

.net-section-title {
  margin: 0;
  font-size: @font-small;
  color: @accent-color;
}

.net-hint {
  margin: 0;
  font-size: @font-small;
  color: @text-primary;
  opacity: 0.7;
}

.net-note {
  margin: 0;
  font-size: @font-small;
  opacity: 0.6;
}

.net-code-area {
  width: 100%;
  min-height: 68px;
  padding: @spacing-xs;
  border: @border-card;
  border-radius: 4px;
  background: @primary-bg;
  color: @text-primary;
  font-family: monospace;
  font-size: @font-tiny;
  resize: vertical;
}

.net-status {
  flex-wrap: wrap;
}

.net-tag {
  padding: 2px 6px;
  border-radius: 3px;
  background: @primary-bg;
  border: @border-card;
  font-size: @font-tiny;
  color: @text-primary;

  &.state-connected {
    border-color: @accent-color;
    color: @accent-color;
  }

  &.state-failed {
    border-color: @danger-color;
    color: @danger-color;
  }
}

.net-members {
  margin: 0;
  padding: 0;
  list-style: none;
  .flex-col();
  gap: 2px;
}

.net-member {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  font-size: @font-small;
  color: @text-primary;
}

.net-lamp {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: @text-primary;
  opacity: 0.4;

  &.lamp-connected {
    background: @accent-color;
    opacity: 1;
  }

  &.lamp-disconnected,
  &.lamp-closed {
    background: @danger-color;
    opacity: 1;
  }
}

.net-member-name {
  font-weight: bold;
}

.net-member-sub,
.net-member-latency {
  font-size: @font-tiny;
  opacity: 0.7;
}

.net-badge {
  padding: 0 4px;
  border-radius: 3px;
  border: @border-card;
  font-size: @font-tiny;
  color: @accent-color;
}

.net-badge-self {
  color: @text-primary;
}

.net-invite {
  .flex-col();
  gap: @spacing-xs;
  padding-top: @spacing-xs;
  border-top: @border-card;
}

.net-invite-head {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
}

.net-chat {
  max-height: 140px;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
  .flex-col();
  gap: 2px;
  font-size: @font-small;
  color: @text-primary;
}

.net-chat-item.self {
  opacity: 0.75;
}

.net-chat-nick {
  color: @accent-color;
}

.net-error {
  padding: @spacing-xs @spacing-sm;
  border: 1px solid @danger-color;
  border-radius: 4px;
  color: @danger-color;
  font-size: @font-small;
}
</style>
