/**
 * @fileoverview 联机协议层（net/protocol.ts）单元测试
 *
 * 覆盖范围：
 * 1. 标识生成：`createRoomId` / `createPeerId` 的前缀、长度、唯一性与随机数回退分支
 * 2. 连接码编解码：base64url 往返（含中文与余数分支）、逐层收窄的失败分类
 * 3. 信封编解码：`buildEnvelope` 注版本、`encodeEnvelope` / `parseEnvelope` 往返、信封层校验
 * 4. `validateHello`：四类拒绝分支与固定判定顺序
 * 5. `validateIntent`：单位归属 / 动作枚举 / 目标必填 / 技能白名单
 * 6. `createSequencer` / `createDeduper`：单调递增与按发送方分桶的严格递增去重
 * 7. `asByeErrorCode`：协议拒绝原因与自由离房文案的区分（N3 文案透出）
 *
 * 零副作用：本文件只跑纯函数，不建链路、不碰 Pinia、不发网络。
 */
import { describe, it, expect } from 'vitest';
import {
  asByeErrorCode,
  buildEnvelope,
  createDeduper,
  createPeerId,
  createRoomId,
  createSequencer,
  decodeConnectCode,
  encodeConnectCode,
  encodeEnvelope,
  parseEnvelope,
  validateHello,
  validateIntent
} from '@/modules/net/protocol';
import {
  NET_ERROR_MESSAGES,
  NET_MAX_MEMBERS,
  NET_MAX_SPECTATORS,
  NET_PARTY_TURN_TIMEOUT_MS,
  NET_PROTOCOL_VERSION,
  type NetConnectCodePayload,
  type NetHandshakeCheck,
  type NetIntentCheck,
  type NetRoomRules
} from '@/modules/net/types';

// ============================================================================
// 测试辅助
// ============================================================================

const RULES: NetRoomRules = { turnTimeoutMs: 30000, allowConsumables: true, levelBand: 5 };

/** 把任意文本转成 base64url（构造「合法 base64 但内容非法」的连接码用） */
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  bytes.forEach(byte => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/** 构造一份字段齐全的连接码载荷 */
function codePayload(overrides: Partial<NetConnectCodePayload> = {}): NetConnectCodePayload {
  return {
    k: 'offer',
    v: NET_PROTOCOL_VERSION,
    room: 'room-abcd1234',
    mode: 'coop',
    nick: '银月法师',
    peerId: 'peer-11223344',
    sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n',
    ice: [{ candidate: 'candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 }],
    rules: { ...RULES },
    ...overrides
  };
}

/** 把任意 JSON 值编码成连接码文本（用于喂非法结构） */
function rawCode(value: unknown): string {
  return toBase64Url(JSON.stringify(value));
}

/** 握手校验入参（默认全部通过，用例只改需要的那一项） */
function helloCheck(overrides: Partial<NetHandshakeCheck> = {}): NetHandshakeCheck {
  return {
    version: NET_PROTOCOL_VERSION,
    mode: 'coop',
    expectedMode: 'coop',
    peerId: 'peer-new',
    knownPeerIds: ['peer-host'],
    memberCount: 1,
    ...overrides
  };
}

// ============================================================================
// 标识生成
// ============================================================================

describe('net/protocol 标识生成', () => {
  it('createRoomId 产出 room- 前缀的定长标识且多次调用不重复', () => {
    const first = createRoomId();
    const second = createRoomId();

    expect(first).toMatch(/^room-[a-z0-9]{8}$/);
    expect(second).toMatch(/^room-[a-z0-9]{8}$/);
    expect(first).not.toBe(second);
  });

  it('createPeerId 产出 peer- 前缀的定长标识', () => {
    expect(createPeerId()).toMatch(/^peer-[a-z0-9]{8}$/);
  });

  it('无 WebCrypto 时回退 Math.random 仍能产出可用标识', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(createRoomId()).toMatch(/^room-[a-z0-9]{8}$/);
      expect(createPeerId()).toMatch(/^peer-[a-z0-9]{8}$/);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
      else delete (globalThis as { crypto?: unknown }).crypto;
    }
  });
});

// ============================================================================
// 连接码编解码
// ============================================================================

describe('net/protocol 连接码编码解码', () => {
  it('编码后解码可得等价载荷（中文昵称无损）', () => {
    const payload = codePayload();

    const result = decodeConnectCode(encodeConnectCode(payload));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual(payload);
  });

  it('连接码只含 base64url 字母表字符（可直接粘贴到聊天窗口）', () => {
    expect(encodeConnectCode(codePayload())).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([1, 2, 3])('UTF-8 字节长度余数为 %i 时仍无损往返', size => {
    const payload = codePayload({ nick: '昵称'.repeat(size) });

    const result = decodeConnectCode(encodeConnectCode(payload));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.nick).toBe(payload.nick);
  });

  it('首尾空白不影响解析', () => {
    const code = `  ${encodeConnectCode(codePayload())}\n`;

    expect(decodeConnectCode(code).ok).toBe(true);
  });

  it.each([
    ['空字符串', ''],
    ['纯空白', '   \t '],
    ['长度模 4 余 1', 'A'],
    ['含非 base64url 字符', 'abcd!@#$'],
    ['误粘入中文（越界字符码）', '连接码']
  ])('%s 判为 bad_base64', (_label, code) => {
    const result = decodeConnectCode(code);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_base64');
  });

  it('base64 解出的字节不是合法 UTF-8 时判为 bad_base64', () => {
    const code = btoa(String.fromCharCode(0xff, 0xfe, 0xfd)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

    const result = decodeConnectCode(code);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_base64');
  });

  it('base64 合法但不是 JSON 时判为 bad_json', () => {
    const result = decodeConnectCode(toBase64Url('这不是 JSON'));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_json');
  });

  it.each([
    ['JSON 标量', '"纯字符串"'],
    ['JSON 数组', '[1,2,3]'],
    ['JSON 数字', '42']
  ])('%s 判为 bad_payload', (_label, json) => {
    const result = decodeConnectCode(toBase64Url(json));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_payload');
  });

  it.each([
    ['方向 k 非法', { k: 'invite' }],
    ['缺少 room', { room: '' }],
    ['缺少 peerId', { peerId: '' }],
    ['房间类型非法', { mode: 'raid' }],
    ['缺少昵称', { nick: '' }],
    ['缺少 sdp', { sdp: '' }],
    ['ice 不是数组', { ice: 'x' }],
    ['rules 不是对象', { rules: null }],
    ['版本不是数字', { v: '1' }]
  ])('%s 判为 bad_payload', (_label, override) => {
    const result = decodeConnectCode(encodeConnectCode(codePayload(override as Partial<NetConnectCodePayload>)));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad_payload');
  });

  it('协议版本不一致判为 unsupported_version', () => {
    const result = decodeConnectCode(encodeConnectCode(codePayload({ v: NET_PROTOCOL_VERSION + 1 })));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported_version');
  });

  it('应答码可原样解码（k 保留 answer）', () => {
    const payload = codePayload({ k: 'answer' });

    const result = decodeConnectCode(encodeConnectCode(payload));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.k).toBe('answer');
  });

  it('ICE 脏项被过滤、缺字段补 null，规则缺字段回落默认值', () => {
    const code = rawCode({
      k: 'offer',
      v: NET_PROTOCOL_VERSION,
      room: 'room-1',
      mode: 'coop',
      nick: '法',
      peerId: 'peer-1',
      sdp: 'sdp',
      ice: [
        { candidate: 'candidate:keep', sdpMid: '0', sdpMLineIndex: 1 },
        { sdpMid: '2' },
        '脏项',
        null
      ],
      rules: { turnTimeoutMs: 'bad', allowConsumables: 'yes', levelBand: 3 }
    });

    const result = decodeConnectCode(code);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.ice).toEqual([
      { candidate: 'candidate:keep', sdpMid: '0', sdpMLineIndex: 1 },
      { candidate: '', sdpMid: '2', sdpMLineIndex: null }
    ]);
    expect(result.data.rules).toEqual({ turnTimeoutMs: NET_PARTY_TURN_TIMEOUT_MS, allowConsumables: false, levelBand: 3 });
  });

  it('回合时限为 0 或负数时同样兜底为默认时限（0 会让队友回合被立即代打）', () => {
    const zero = decodeConnectCode(
      rawCode(codePayload({ rules: { turnTimeoutMs: 0, allowConsumables: false, levelBand: 0 } }))
    );
    expect(zero.ok).toBe(true);
    if (!zero.ok) return;
    expect(zero.data.rules.turnTimeoutMs).toBe(NET_PARTY_TURN_TIMEOUT_MS);

    const negative = decodeConnectCode(
      rawCode(codePayload({ rules: { turnTimeoutMs: -5, allowConsumables: false, levelBand: 0 } }))
    );
    expect(negative.ok).toBe(true);
    if (!negative.ok) return;
    expect(negative.data.rules.turnTimeoutMs).toBe(NET_PARTY_TURN_TIMEOUT_MS);
  });
});

// ============================================================================
// 信封编解码
// ============================================================================

describe('net/protocol 信封编解码', () => {
  it('buildEnvelope 由协议层注入版本号并透传其余字段', () => {
    const env = buildEnvelope({
      room: 'room-1',
      ch: 'ctl',
      from: 'peer-1',
      seq: 7,
      type: 'chat',
      payload: { nick: '法', text: '你好' }
    });

    expect(env.v).toBe(NET_PROTOCOL_VERSION);
    expect(env.room).toBe('room-1');
    expect(env.ch).toBe('ctl');
    expect(env.seq).toBe(7);
    expect(env.from).toBe('peer-1');
    expect(env.type).toBe('chat');
    expect(env.payload).toEqual({ nick: '法', text: '你好' });
  });

  it('编码后解析可还原信封（快照通道同样可达）', () => {
    const env = buildEnvelope({
      room: 'room-1',
      ch: 'snap',
      from: 'peer-1',
      seq: 3,
      type: 'heartbeat',
      payload: { sentAt: 111, echoAt: null }
    });

    const result = parseEnvelope(encodeEnvelope(env));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual(env);
  });

  it.each([
    ['不是 JSON', 'not-json'],
    ['JSON 数组', '[1,2]'],
    ['JSON 标量', '"文本"']
  ])('%s 无法解析为信封', (_label, text) => {
    expect(parseEnvelope(text).ok).toBe(false);
  });

  it.each([
    ['版本不符', { v: 99 }, 'unsupported_version'],
    ['房间号空', { room: '' }, 'bad_payload'],
    ['发送方空', { from: '' }, 'bad_payload'],
    ['通道非法', { ch: 'other' }, 'bad_payload'],
    ['序号为负', { seq: -1 }, 'bad_payload'],
    ['类型未知', { type: 'mystery' }, 'bad_payload'],
    ['载荷不是对象', { payload: [] }, 'bad_payload']
  ] as const)('信封字段 %s 被拒绝', (_label, patch, code) => {
    const env = {
      ...buildEnvelope({
        room: 'room-1',
        ch: 'ctl',
        from: 'peer-1',
        seq: 1,
        type: 'chat',
        payload: { nick: '法', text: 'hi' }
      }),
      ...patch
    };

    const result = parseEnvelope(JSON.stringify(env));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe(code);
  });
});

// ============================================================================
// 握手与意图校验
// ============================================================================

describe('net/protocol validateHello', () => {
  it('同版本同类型的新访客可入房', () => {
    expect(validateHello(helloCheck())).toEqual({ ok: true, data: null });
  });

  it.each([
    ['版本不符', { version: 99 }, 'unsupported_version'],
    ['房间类型不符', { mode: 'pvp' as const }, 'mode_mismatch'],
    ['访客已在册', { peerId: 'peer-host', knownPeerIds: ['peer-host'] }, 'duplicate_peer'],
    ['房间已满', { memberCount: NET_MAX_MEMBERS }, 'room_full']
  ] as const)('%s 时返回对应错误码', (_label, patch, code) => {
    const result = validateHello(helloCheck(patch as Partial<NetHandshakeCheck>));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe(code);
  });

  it('判定顺序为版本 → 类型 → 重复 → 容量', () => {
    const everythingWrong = validateHello(
      helloCheck({ version: 99, mode: 'pvp', peerId: 'peer-host', knownPeerIds: ['peer-host'], memberCount: 99 })
    );
    const duplicateAndFull = validateHello(
      helloCheck({ peerId: 'peer-host', knownPeerIds: ['peer-host'], memberCount: 99 })
    );

    if (!everythingWrong.ok) expect(everythingWrong.code).toBe('unsupported_version');
    if (!duplicateAndFull.ok) expect(duplicateAndFull.code).toBe('duplicate_peer');
  });

  it('未显式给容量上限时按 NET_MAX_MEMBERS 判定', () => {
    const justBeforeFull = validateHello(helloCheck({ memberCount: NET_MAX_MEMBERS - 1 }));

    expect(justBeforeFull.ok).toBe(true);
  });

  it('显式容量上限优先于默认值', () => {
    const result = validateHello(helloCheck({ memberCount: 2, maxMembers: 2 }));

    if (!result.ok) expect(result.code).toBe('room_full');
    expect(result.ok).toBe(false);
  });
});

describe('net/protocol validateHello 观战分支（N6 余项）', () => {
  it('观战者跳过房型比对：对战第三人带 spectator 放行', () => {
    const result = validateHello(
      helloCheck({ mode: 'pvp', expectedMode: 'pvp', memberCount: 2, maxMembers: 2, spectator: true, spectatorCount: 0 })
    );

    expect(result.ok).toBe(true);
  });

  it('对战第三人不带 spectator 仍按选手容量拒绝', () => {
    const result = validateHello(helloCheck({ mode: 'pvp', expectedMode: 'pvp', memberCount: 2, maxMembers: 2 }));

    if (!result.ok) expect(result.code).toBe('room_full');
    expect(result.ok).toBe(false);
  });

  it('观战不看选手容量：选手全满也放行（观战席有余）', () => {
    const result = validateHello(
      helloCheck({ memberCount: NET_MAX_MEMBERS, spectator: true, spectatorCount: NET_MAX_SPECTATORS - 1 })
    );

    expect(result.ok).toBe(true);
  });

  it('观战席位已满时拒 spectator_full', () => {
    const result = validateHello(helloCheck({ spectator: true, spectatorCount: NET_MAX_SPECTATORS }));

    if (!result.ok) expect(result.code).toBe('spectator_full');
    expect(result.ok).toBe(false);
  });

  it('观战的重复与版本门禁照常（顺序：版本 → 重复 → 观战容量）', () => {
    const duplicate = validateHello(helloCheck({ peerId: 'peer-host', knownPeerIds: ['peer-host'], spectator: true }));
    const wrongVersion = validateHello(helloCheck({ version: 99, spectator: true, spectatorCount: 99 }));

    if (!duplicate.ok) expect(duplicate.code).toBe('duplicate_peer');
    if (!wrongVersion.ok) expect(wrongVersion.code).toBe('unsupported_version');
  });

  it('观战的显式观战上限优先于默认值', () => {
    const result = validateHello(helloCheck({ spectator: true, spectatorCount: 1, maxSpectators: 1 }));

    if (!result.ok) expect(result.code).toBe('spectator_full');
    expect(result.ok).toBe(false);
  });
});

describe('net/protocol validateIntent', () => {
  const UNIT_ID = 'party:peer-1';

  /** 构造意图校验入参（技能白名单默认只放行 skill-1） */
  function intentCheck(payload: unknown, skillIds: readonly string[] = ['skill-1']): NetIntentCheck {
    return { payload, unitId: UNIT_ID, skillIds };
  }

  it.each([
    ['载荷不是对象', '文本'],
    ['载荷为 null', null],
    ['单位归属不符', { unitId: 'party:peer-2', kind: 'defend' }]
  ])('%s 被拒绝', (label, payload) => {
    const result = validateIntent(intentCheck(payload));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe(label === '单位归属不符' ? 'not_member' : 'bad_payload');
  });

  it.each([
    ['动作枚举非法', { unitId: UNIT_ID, kind: 'item' }],
    ['攻击缺目标', { unitId: UNIT_ID, kind: 'attack' }],
    ['攻击目标为空串', { unitId: UNIT_ID, kind: 'attack', targetId: '' }],
    ['技能缺 skillId', { unitId: UNIT_ID, kind: 'skill', targetId: 'enemy-1' }],
    ['技能不在白名单', { unitId: UNIT_ID, kind: 'skill', targetId: 'enemy-1', skillId: 'skill-9' }],
    ['治疗型技能不在白名单', { unitId: UNIT_ID, kind: 'skill', targetId: 'player', skillId: 'heal' }]
  ] as const)('%s 判为 illegal_intent', (_label, payload) => {
    const result = validateIntent(intentCheck(payload));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('illegal_intent');
  });

  it('防御与跳过无需目标即可通过，并规整掉多余字段', () => {
    const defend = validateIntent(intentCheck({ unitId: UNIT_ID, kind: 'defend', targetId: 'enemy-1' }));
    const skip = validateIntent(intentCheck({ unitId: UNIT_ID, kind: 'skip', skillId: 'skill-1' }));

    expect(defend.ok).toBe(true);
    if (defend.ok) expect(defend.data).toEqual({ unitId: UNIT_ID, kind: 'defend' });
    expect(skip.ok).toBe(true);
    if (skip.ok) expect(skip.data).toEqual({ unitId: UNIT_ID, kind: 'skip' });
  });

  it('攻击通过时以归属单位为准并丢弃载荷多余字段', () => {
    const result = validateIntent(
      intentCheck({ unitId: UNIT_ID, kind: 'attack', targetId: 'enemy-1', skillId: 'skill-1', extra: '脏字段' })
    );

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ unitId: UNIT_ID, kind: 'attack', targetId: 'enemy-1' });
  });

  it('白名单内技能通过并保留 skillId', () => {
    const result = validateIntent(intentCheck({ unitId: UNIT_ID, kind: 'skill', targetId: 'enemy-1', skillId: 'skill-1' }));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ unitId: UNIT_ID, kind: 'skill', targetId: 'enemy-1', skillId: 'skill-1' });
  });
});

// ============================================================================
// 序号与去重
// ============================================================================

describe('net/protocol 序号与去重', () => {
  it('序号发生器从 1 开始单调递增，current 不改变计数', () => {
    const seq = createSequencer();

    expect(seq.current()).toBe(0);
    expect(seq.next()).toBe(1);
    expect(seq.next()).toBe(2);
    expect(seq.current()).toBe(2);
  });

  it('序号发生器支持自定义起点', () => {
    const seq = createSequencer(10);

    expect(seq.next()).toBe(11);
  });

  it('去重器按发送方分桶，只接受严格递增的序号', () => {
    const deduper = createDeduper();

    expect(deduper.lastSeq('peer-1')).toBe(-1);
    expect(deduper.shouldProcess('peer-1', 5)).toBe(true);
    expect(deduper.shouldProcess('peer-1', 6)).toBe(true);
    expect(deduper.shouldProcess('peer-1', 6)).toBe(false);
    expect(deduper.shouldProcess('peer-1', 3)).toBe(false);
    expect(deduper.shouldProcess('peer-2', 1)).toBe(true);
    expect(deduper.lastSeq('peer-1')).toBe(6);
    expect(deduper.lastSeq('peer-2')).toBe(1);
  });

  it('mark 可外部推进水位，reset 清空全部记录', () => {
    const deduper = createDeduper();
    deduper.mark('peer-1', 20);

    expect(deduper.shouldProcess('peer-1', 20)).toBe(false);
    expect(deduper.shouldProcess('peer-1', 21)).toBe(true);

    deduper.reset();

    expect(deduper.lastSeq('peer-1')).toBe(-1);
    expect(deduper.shouldProcess('peer-1', 1)).toBe(true);
  });
});

// ============================================================================
// bye 原因还原
// ============================================================================

describe('net/protocol asByeErrorCode', () => {
  it('协议拒绝原因还原为错误码，自由文案返回 null', () => {
    expect(asByeErrorCode('unsupported_version')).toBe('unsupported_version');
    expect(asByeErrorCode('room_full')).toBe('room_full');
    expect(asByeErrorCode('房主关闭房间')).toBeNull();
    expect(asByeErrorCode('leave')).toBeNull();
    expect(asByeErrorCode('')).toBeNull();
  });

  it('还原出的错误码一定能翻出中文文案（与文案表单源同步）', () => {
    const code = asByeErrorCode('duplicate_peer');

    expect(code).not.toBeNull();
    expect(code ? NET_ERROR_MESSAGES[code] : '').toBe('该访客已在房间内，请勿重复接受');
  });
});
