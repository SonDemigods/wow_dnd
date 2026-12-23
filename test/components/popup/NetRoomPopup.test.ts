/**
 * @fileoverview NetRoomPopup 联机房间面板组件单元测试
 *
 * 覆盖 NetRoomPopup.vue 的：
 * 1. 入口态：昵称输入 + 建房 / 加房按钮，加房面板可开合，应答码为空时「生成应答码」禁用
 * 2. 无角色快照（未登录）时拒绝建房，停留在入口态
 * 3. 建房后进入房主视图：房主标签、阶段文案、成员表首行、自动产出的第一条邀请码
 * 4. 「新建邀请码」追加邀请；成员满员时邀请按钮消失并提示房间已满
 * 5. 成员表状态灯 class、延迟文案（本机 / 毫秒 / 延迟测量中 / 连接中 / 离线）与角色子行
 * 6. 粘贴非法应答码：透出 `NET_ERROR_MESSAGES` 文案并清空输入、邀请保持待应答
 * 7. 队友侧：展示本机应答码而非邀请区
 * 8. 聊天：trim 后为空不发送；非空回显为 self 条目并清空输入
 * 9. 离开房间回到入口态；关闭按钮透出 close
 * 10. 复制邀请码走 clipboard
 * 11. 「高级」区：保存 / 停用 TURN 中继（写本地存储 + 应用到房间 Store + 中文校验提示）
 * 12. 「自动信令」区：入口态输入与跑法提示、换一个会议号、房主的送达按钮与回信提示、
 *     卸载即断开（组合式函数整体替身，绝不去真连中继）
 *
 * 遵循 code_rule：
 *  - 不断言计算后 CSS 样式值（红线），仅断言 class、文本、store 状态与调用参数。
 *  - 传输层注入内存回环工厂，**不触任何真实网络 / WebRTC**。
 *  - 角色快照构造（`buildCharacterSnapshot`）以替身承接：其真实行为由
 *    `test/modules/net/snapshot.test.ts` 覆盖，组件测试不牵入 character / skill store。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import NetRoomPopup from '@/components/popup/NetRoomPopup.vue';
import {
  NET_DEFAULT_RULES,
  NET_ERROR_MESSAGES,
  NET_MAX_MEMBERS,
  NET_MAX_SPECTATORS,
  NET_PROTOCOL_VERSION,
  createLoopbackSessionFactory,
  encodeConnectCode,
  useNetRoomStore,
  type NetCharacterSnapshot,
  type NetMember
} from '@/modules/net';

/** 角色快照替身（避免组件测试牵入 character / skill store 与配置缓存） */
const snapshotMock = vi.hoisted(() => vi.fn());

/** 自动信令组合式函数替身：组件测试里绝不能真去连中继 */
const relaySpy = vi.hoisted(() => ({
  restore: vi.fn(),
  save: vi.fn(),
  hostPendingInvite: vi.fn(),
  joinFromRelay: vi.fn(),
  stop: vi.fn(),
  /** 每次挂载重建的状态，测试借此改提示与链路状态 */
  box: {} as { hint: { value: string }; state: { value: string } }
}));

vi.mock('@/composables/useNetRelaySignaling', async () => {
  const { reactive, ref } = await import('vue');
  return {
    useNetRelaySignaling: () => {
      const hint = ref('');
      const state = ref('idle');
      relaySpy.box = { hint, state };
      return {
        form: reactive({ baseUrl: 'http://127.0.0.1:5360', room: 'AB2CDE' }),
        state,
        hint,
        busy: ref(false),
        ready: ref(true),
        restore: relaySpy.restore,
        save: relaySpy.save,
        hostPendingInvite: relaySpy.hostPendingInvite,
        joinFromRelay: relaySpy.joinFromRelay,
        stop: relaySpy.stop
      };
    }
  };
});

/** 中继配置的本地存储键（与 `useNetTurnConfig` 保持一致） */
const STORAGE_KEY = 'wow_dnd_net_ice';

vi.mock('@/modules/net/snapshot', () => ({
  buildCharacterSnapshot: (nick: string) => snapshotMock(nick),
  collectCombatSkillIds: () => ['skill-smite']
}));

const SNAPSHOT: NetCharacterSnapshot = {
  name: '铁匠',
  level: 7,
  className: '战士',
  raceName: '人类',
  stats: { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 9 },
  attributes: {
    maxHp: 100,
    maxMana: 30,
    physicalAttack: 22,
    physicalDefense: 15,
    magicAttack: 4,
    magicDefense: 6,
    critChance: 5,
    dodgeChance: 8
  },
  skillIds: ['skill-smite']
};

let pinia: Pinia;

function mountPopup() {
  return mount(NetRoomPopup, { props: { visible: true }, global: { plugins: [pinia] } });
}

/** 取一份注入回环传输的房间 Store（严禁触真实网络） */
function prepareRoomStore() {
  const room = useNetRoomStore();
  room.setTransportFactory(createLoopbackSessionFactory());
  return room;
}

function makeMember(patch: Partial<NetMember> & { peerId: string }): NetMember {
  return {
    nick: '旅伴',
    isHost: false,
    isSelf: false,
    connectionState: 'connected',
    lastSeen: Date.now(),
    latency: -1,
    character: null,
    ...patch
  };
}

/** 按可见文案点击按钮（弹窗内按钮无稳定 class，文案是唯一稳定锚点） */
async function clickButton(wrapper: ReturnType<typeof mountPopup>, text: string): Promise<void> {
  const button = wrapper.findAll('button').find(item => item.text() === text);
  if (!button) throw new Error(`未找到按钮：${text}`);
  await button.trigger('click');
  await flushPromises();
}

/** 走真实建房路径（回环链路，邀请码由 SDP 替身编码而来） */
async function createHostRoom(wrapper: ReturnType<typeof mountPopup>, nick = '铁匠'): Promise<void> {
  await wrapper.find('input.net-input').setValue(nick);
  await clickButton(wrapper, '创建房间');
}

describe('NetRoomPopup 联机房间面板', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    snapshotMock.mockReturnValue(SNAPSHOT);
    pinia = createPinia();
    setActivePinia(pinia);
  });

  afterEach(() => {
    useNetRoomStore().dispose();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('未建房时展示入口态，加房面板默认收起且空码禁用生成', async () => {
    const wrapper = mountPopup();

    expect(wrapper.find('.popup-title').text()).toBe('联机房间');
    expect(wrapper.find('.net-note').exists()).toBe(true);
    expect(wrapper.find('.net-code-area').exists()).toBe(false);
    const entry = wrapper.findAll('.net-actions button').map(item => item.text());
    expect(entry).toEqual(['创建房间', '加入房间', '用信令加入']);

    const findGenerate = () => wrapper.findAll('button').find(item => item.text() === '生成应答码');

    await clickButton(wrapper, '加入房间');
    expect(wrapper.find('.net-code-area').exists()).toBe(true);
    expect(findGenerate()?.attributes('disabled')).toBeDefined();

    await wrapper.find('textarea.net-code-area').setValue('  ');
    expect(findGenerate()?.attributes('disabled')).toBeDefined();

    await clickButton(wrapper, '收起');
    expect(wrapper.find('.net-code-area').exists()).toBe(false);
  });

  it('无角色快照时拒绝建房，停留在入口态', async () => {
    snapshotMock.mockReturnValue(null);
    const room = prepareRoomStore();
    const wrapper = mountPopup();

    await createHostRoom(wrapper);

    expect(room.isActive).toBe(false);
    expect(room.phase).toBe('idle');
    expect(wrapper.find('.net-note').exists()).toBe(true);
  });

  it('建房后进入房主视图：标签、成员首行与自动产出的邀请码', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();

    await createHostRoom(wrapper, '铁匠');

    const tags = wrapper.findAll('.net-tag').map(item => item.text());
    expect(tags).toContain('房主');
    expect(tags).toContain('等待队友');
    expect(tags).toContain('协作副本');
    expect(tags).toContain(`房间号 ${room.roomId}`);

    const members = wrapper.findAll('.net-member');
    expect(members).toHaveLength(1);
    expect(members[0].text()).toContain('铁匠');
    expect(members[0].find('.net-badge').text()).toBe('房主');
    expect(members[0].find('.net-badge-self').text()).toBe('我');
    expect(members[0].find('.net-member-latency').text()).toBe('本机');
    expect(members[0].find('.net-lamp').classes()).toContain('lamp-connected');

    expect(room.invites).toHaveLength(1);
    expect(room.invites[0].state).toBe('pending');
    expect(room.invites[0].code.length).toBeGreaterThan(0);
    expect(wrapper.find('.net-invite textarea.net-code-area').element.value).toBe(room.invites[0].code);
    expect(wrapper.find('.net-invite .net-badge').exists()).toBe(false);
  });

  it('新建邀请码追加一条待应答邀请', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    await clickButton(wrapper, '新建邀请码');

    expect(room.invites).toHaveLength(2);
    expect(wrapper.findAll('.net-invite')).toHaveLength(2);
  });

  it('选手席满但观战席有余仍可出码；两类席位全满才收起并提示（N6 余项口径）', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    const makeSlot = (index: number, spectator = false) =>
      makeMember({
        peerId: index === 0 ? room.selfId : `peer-${index}`,
        isSelf: index === 0,
        isHost: index === 0,
        ...(spectator ? { spectator: true } : {})
      });

    room.$patch({ members: Array.from({ length: NET_MAX_MEMBERS }, (_, index) => makeSlot(index)) });
    await flushPromises();

    expect(wrapper.find('.net-section-title').text()).toBe(
      `选手 ${NET_MAX_MEMBERS} / ${NET_MAX_MEMBERS} · 观战 0 / ${NET_MAX_SPECTATORS}`
    );
    expect(wrapper.findAll('button').some(item => item.text() === '新建邀请码')).toBe(true);

    room.$patch({
      members: [
        ...Array.from({ length: NET_MAX_MEMBERS }, (_, index) => makeSlot(index)),
        makeSlot(100, true),
        makeSlot(101, true)
      ]
    });
    await flushPromises();

    expect(wrapper.find('.net-section-title').text()).toBe(
      `选手 ${NET_MAX_MEMBERS} / ${NET_MAX_MEMBERS} · 观战 ${NET_MAX_SPECTATORS} / ${NET_MAX_SPECTATORS}`
    );
    expect(wrapper.text()).toContain(
      `席位已满（选手 ${NET_MAX_MEMBERS} 人、观战 ${NET_MAX_SPECTATORS} 人全部占满）`
    );
    expect(wrapper.findAll('button').some(item => item.text() === '新建邀请码')).toBe(false);
  });

  it('成员表按连接状态与延迟渲染状态文案', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    room.$patch({
      members: [
        makeMember({ peerId: room.selfId, nick: '铁匠', isSelf: true, isHost: true, latency: 0 }),
        makeMember({ peerId: 'peer-a', nick: '法师甲', latency: 42 }),
        makeMember({ peerId: 'peer-b', nick: '法师乙', latency: -1 }),
        makeMember({ peerId: 'peer-c', nick: '盗贼丙', connectionState: 'connecting' })
      ]
    });
    await flushPromises();

    const latency = wrapper.findAll('.net-member-latency').map(item => item.text());
    expect(latency).toEqual(['本机', '42ms', '延迟测量中', '连接中']);
  });

  it('掉线成员标离线，带角色快照的成员展示等级与职业', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    room.$patch({
      members: [
        makeMember({ peerId: room.selfId, nick: '铁匠', isSelf: true, isHost: true }),
        makeMember({
          peerId: 'peer-a',
          nick: '法师甲',
          connectionState: 'disconnected',
          character: { ...SNAPSHOT, level: 9, className: '法师' }
        })
      ]
    });
    await flushPromises();

    const guest = wrapper.findAll('.net-member')[1];
    expect(guest.text()).toContain('离线');
    expect(guest.find('.net-member-sub').text()).toBe('Lv.9 法师');
    expect(guest.find('.net-lamp').classes()).toContain('lamp-disconnected');
    expect(guest.find('.net-badge').exists()).toBe(false);
  });

  it('粘贴非法应答码：透出错误文案、清空输入并保持邀请待应答', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    await wrapper.find('.net-invite input.net-input').setValue('这不是连接码');
    await clickButton(wrapper, '接受');

    expect(wrapper.find('.net-error').text()).toBe(NET_ERROR_MESSAGES.bad_base64);
    expect(room.lastError?.code).toBe('bad_base64');
    expect(wrapper.find('.net-invite input.net-input').element.value).toBe('');
    expect(room.invites[0].state).toBe('pending');
  });

  it('队友侧展示本机应答码而非邀请区', async () => {
    const room = prepareRoomStore();
    const offer = encodeConnectCode({
      k: 'offer',
      v: NET_PROTOCOL_VERSION,
      room: 'room-test',
      mode: 'coop',
      nick: '房主',
      peerId: 'peer-host',
      sdp: 'sdp-host',
      ice: [],
      rules: { ...NET_DEFAULT_RULES }
    });
    const joined = await room.joinRoom(offer, '队友法师');
    expect(joined.ok).toBe(true);

    const wrapper = mountPopup();

    const tags = wrapper.findAll('.net-tag').map(item => item.text());
    expect(tags).toContain('队友');
    expect(tags).toContain('连接中');
    expect(wrapper.find('.net-invite').exists()).toBe(false);
    expect(wrapper.find('textarea.net-code-area[readonly]').element.value).toBe(room.localAnswerCode);
    expect(wrapper.findAll('button').some(item => item.text() === '复制应答码')).toBe(true);
  });

  it('聊天：空白消息不发送，非空消息回显为本人条目并清空输入', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    const chatInput = wrapper.findAll('input.net-input').at(-1)!;
    const send = wrapper.findAll('button').find(item => item.text() === '发送')!;

    await chatInput.setValue('   ');
    await send.trigger('click');
    await flushPromises();
    expect(room.chat).toHaveLength(0);
    expect(wrapper.text()).toContain('还没有消息。');

    await chatInput.setValue('  集合进本  ');
    await send.trigger('click');
    await flushPromises();

    expect(room.chat).toHaveLength(1);
    expect(room.chat[0].text).toBe('集合进本');
    expect(room.chat[0].self).toBe(true);
    const entry = wrapper.find('.net-chat-item');
    expect(entry.classes()).toContain('self');
    expect(entry.text()).toBe('铁匠：集合进本');
    expect(chatInput.element.value).toBe('');
  });

  it('复制邀请码调用 clipboard 写入邀请码', async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    await clickButton(wrapper, '复制邀请码');

    expect(writeText).toHaveBeenCalledWith(room.invites[0].code);
  });

  it('高级区：保存 TURN 中继即写盘并生效，非法地址只给中文提示', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();

    await clickButton(wrapper, '高级：自建 TURN 中继');
    expect(wrapper.find('textarea.net-code-area').exists()).toBe(true);

    const inputs = wrapper.findAll('input.net-input');
    await inputs[1].setValue('wow');
    await inputs[2].setValue('secret');
    await wrapper.find('textarea.net-code-area').setValue('turn:relay.example.org:3478');
    await clickButton(wrapper, '保存并启用');

    expect(room.turn).toEqual({ urls: 'turn:relay.example.org:3478', username: 'wow', credential: 'secret' });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').turn.urls).toBe('turn:relay.example.org:3478');
    expect(wrapper.findAll('button').some(item => item.text() === '停用中继')).toBe(true);

    await wrapper.find('textarea.net-code-area').setValue('relay.example.org');
    await clickButton(wrapper, '保存并启用');

    expect(wrapper.find('.net-error').text()).toContain('turn:');
    expect(room.turn?.urls).toBe('turn:relay.example.org:3478');

    await clickButton(wrapper, '停用中继');

    expect(room.turn).toBeNull();
    expect(wrapper.findAll('button').some(item => item.text() === '停用中继')).toBe(false);
  });

  it('高级区默认收起，本地已有配置时展开即回填', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ stuns: ['stun:relay.example.org'], turn: { urls: 'turn:relay.example.org', username: 'wow', credential: '' } })
    );
    const room = prepareRoomStore();
    const wrapper = mountPopup();

    // 未展开时不该把中继配置藏起来误导玩家：入房前的这一屏就已把它应用到房间 Store
    expect(room.turn?.urls).toBe('turn:relay.example.org');
    expect(room.iceServers).toEqual(['stun:relay.example.org']);

    await clickButton(wrapper, '高级：自建 TURN 中继');

    expect(wrapper.find('textarea.net-code-area').element.value).toBe('turn:relay.example.org');
    expect(wrapper.findAll('input.net-input')[1].element.value).toBe('wow');
    expect(wrapper.text()).toContain('生效中的 STUN：stun:relay.example.org');
  });

  it('自动信令区：入口态给出地址与会议号输入、跑法提示，卸载即断开', async () => {
    const wrapper = mountPopup();

    expect(relaySpy.restore).toHaveBeenCalledTimes(1);
    const inputs = wrapper.findAll('input.net-input');
    expect(inputs[1].element.value).toBe('http://127.0.0.1:5360');
    expect(inputs[2].element.value).toBe('AB2CDE');
    expect(wrapper.text()).toContain('npm run net-relay');

    await wrapper.find('input.net-input').setValue('队友');
    await clickButton(wrapper, '用信令加入');
    expect(relaySpy.joinFromRelay).toHaveBeenCalledWith('队友');

    await clickButton(wrapper, '换一个');
    expect(wrapper.findAll('input.net-input')[2].element.value).toHaveLength(6);

    wrapper.unmount();
    expect(relaySpy.stop).toHaveBeenCalledTimes(1);
  });

  it('房主视图提供「用信令送达邀请」，回信提示直接回显', async () => {
    prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    expect(wrapper.findAll('button').some(item => item.text() === '用信令送达邀请')).toBe(true);
    await clickButton(wrapper, '用信令送达邀请');
    expect(relaySpy.hostPendingInvite).toHaveBeenCalledTimes(1);

    relaySpy.box.hint.value = '邀请已投到会议号 AB2CDE，等队友点「用信令加入」';
    await flushPromises();
    expect(wrapper.text()).toContain('邀请已投到会议号 AB2CDE');

    relaySpy.box.state.value = 'open';
    await flushPromises();
    await clickButton(wrapper, '断开信令');
    expect(relaySpy.stop).toHaveBeenCalled();
  });

  it('离开房间回到入口态，关闭按钮透出 close', async () => {
    const room = prepareRoomStore();
    const wrapper = mountPopup();
    await createHostRoom(wrapper);

    await clickButton(wrapper, '离开房间');
    expect(room.isActive).toBe(false);
    expect(room.phase).toBe('idle');
    expect(wrapper.find('.net-note').exists()).toBe(true);

    await wrapper.find('.popup-close-btn').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
