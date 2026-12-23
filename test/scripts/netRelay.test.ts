/**
 * @fileoverview 本地一键信令小工具核心逻辑（scripts/net-relay/relay.mjs）单元测试
 *
 * 覆盖范围：
 * 1. 会议号：归一化（大小写 / 空白）、合法字符集与长度、随机号不含易混字符
 * 2. 订阅：回放已发生的 offer / answer、连接位上限、退订即回收空会议号
 * 3. 转发：只发给同会议号的其他人、不返给发送者自己、报文盖章与截断
 * 4. 校验：未知类型 / 空码 / 超长码的中文拒绝原因
 * 5. 容量与过期：会议号上限按「最不活跃」淘汰、空闲超 TTL 回收
 * 6. SSE 成帧：单行 data、换行兜底、注释保活帧
 *
 * 本文件只驱动纯逻辑，不建任何 socket、不发任何请求（code_rule 第五章红线）。
 */
import { describe, it, expect } from 'vitest';
import {
  MAX_CODE_BYTES,
  MAX_ROOMS,
  RELAY_KINDS,
  createRelayRegistry,
  createRoomCode,
  formatSse,
  formatSseComment,
  normalizeRoomCode
} from '../../scripts/net-relay/relay.mjs';

const HOST = 'peer-host';
const GUEST = 'peer-guest';

describe('net-relay 会议号', () => {
  it('大写归一、剔除空白，非法输入返回空串', () => {
    expect(normalizeRoomCode(' a1b2 ')).toBe('A1B2');
    expect(normalizeRoomCode('ab\tcd-ef')).toBe('ABCD-EF');
    expect(normalizeRoomCode('')).toBe('');
    expect(normalizeRoomCode(null)).toBe('');
    expect(normalizeRoomCode('AB')).toBe('');
    expect(normalizeRoomCode('-ABC')).toBe('');
    expect(normalizeRoomCode('ABC DEF!')).toBe('');
    expect(normalizeRoomCode('A'.repeat(13))).toBe('');
  });

  it('生成的会议号落在合法字符集内且不含易混字符', () => {
    const code = createRoomCode();

    expect(code).toHaveLength(6);
    expect(normalizeRoomCode(code)).toBe(code);
    // 口述 / 手抄最容易认错的是 O/0 与 I/1，这两个字符对被剔干净
    expect(code).not.toMatch(/[OI01]/);
  });

  it('随机源固定时结果可复现', () => {
    expect(createRoomCode(() => 0)).toBe('AAAAAA');
    expect(createRoomCode(() => 0.9999)).toBe('999999');
  });

  it('随机源返回越界值也不会取到字符集之外', () => {
    expect(createRoomCode(() => 1)).toHaveLength(6);
    expect(normalizeRoomCode(createRoomCode(() => 1))).toBe(createRoomCode(() => 1));
  });
});

describe('net-relay 订阅与回放', () => {
  it('非法会议号直接拒绝接入', () => {
    const registry = createRelayRegistry();

    expect(registry.join({ room: 'AB', peer: HOST })).toMatchObject({ ok: false, error: '会议号不合法' });
  });

  it('接入时回放该会议号已发生的步骤，并标记为补发', () => {
    const registry = createRelayRegistry();
    registry.join({ room: 'ABCD', peer: HOST });
    registry.publish({ room: 'ABCD', peer: HOST, kind: 'offer', forId: 'inv-1', code: 'CODE-1', nick: '房主' });

    const joined = registry.join({ room: 'ABCD', peer: GUEST });

    expect(joined.ok).toBe(true);
    expect(joined.replay).toHaveLength(1);
    expect(joined.replay[0]).toMatchObject({ kind: 'offer', forId: 'inv-1', code: 'CODE-1', replayed: true });
  });

  it('同一会议号的接入人数有上限', () => {
    const registry = createRelayRegistry({ maxSubscribers: 2 });
    registry.join({ room: 'ABCD', peer: HOST });
    registry.join({ room: 'ABCD', peer: GUEST });

    expect(registry.join({ room: 'ABCD', peer: 'peer-3' })).toMatchObject({ ok: false, error: '该会议号的连接位已满' });
  });

  it('最后一人退订即回收会议号', () => {
    const registry = createRelayRegistry();
    registry.join({ room: 'ABCD', peer: HOST });
    registry.join({ room: 'ABCD', peer: GUEST });

    registry.leave({ room: 'ABCD', peer: HOST });
    expect(registry.snapshot()).toHaveLength(1);
    registry.leave({ room: 'ABCD', peer: GUEST });

    expect(registry.snapshot()).toEqual([]);
    expect(registry.leave({ room: 'ABCD', peer: GUEST }).ok).toBe(true);
    expect(registry.leave({ room: 'AB', peer: GUEST }).ok).toBe(false);
  });
});

describe('net-relay 转发', () => {
  it('只发给同会议号里的其他人，不回给发送者', () => {
    const registry = createRelayRegistry();
    registry.join({ room: 'ABCD', peer: HOST });
    registry.join({ room: 'ABCD', peer: GUEST });
    registry.join({ room: 'EFGH', peer: 'peer-别人' });

    const result = registry.publish({ room: 'ABCD', peer: HOST, kind: 'answer', forId: 'inv-1', code: 'CODE-2' });

    expect(result.ok).toBe(true);
    expect(result.delivered).toHaveLength(1);
    expect(result.delivered[0]?.peer).toBe(GUEST);
    expect(result.envelope).toMatchObject({ kind: 'answer', room: 'ABCD', forId: 'inv-1', code: 'CODE-2' });
  });

  it('报文由中继盖章时间，昵称与错误文案按上限截断', () => {
    const registry = createRelayRegistry({ now: () => 1234 });
    const result = registry.publish({
      room: 'ABCD',
      peer: HOST,
      kind: 'offer',
      code: 'C',
      nick: '很长的昵称很长的昵称很长的昵称很长的昵称很长的昵称',
      message: 'x'.repeat(200)
    });

    expect(result.envelope?.at).toBe(1234);
    expect(result.envelope?.nick).toHaveLength(24);
    expect(result.envelope?.message).toHaveLength(120);
  });

  it('未知类型、空连接码、超长连接码给出中文拒绝原因', () => {
    const registry = createRelayRegistry();

    expect(registry.publish({ room: 'ABCD', peer: HOST, kind: 'nonsense' })).toMatchObject({
      ok: false,
      error: '未知报文类型：nonsense'
    });
    expect(registry.publish({ room: 'ABCD', peer: HOST, kind: 'offer', code: '' })).toMatchObject({
      ok: false,
      error: '缺少连接码'
    });
    expect(
      registry.publish({ room: 'ABCD', peer: HOST, kind: 'offer', code: 'A'.repeat(MAX_CODE_BYTES + 1) }).error
    ).toBe('连接码超出长度上限');
    expect(registry.publish({ room: 'AB', peer: HOST, kind: 'offer', code: 'C' }).error).toBe('会议号不合法');
  });

  it('失败原因走 relay-error，不要求连接码', () => {
    const registry = createRelayRegistry();
    registry.join({ room: 'ABCD', peer: GUEST });

    const result = registry.publish({ room: 'ABCD', peer: HOST, kind: 'relay-error', message: '双方版本不一致' });

    expect(result.ok).toBe(true);
    expect(result.delivered[0]?.envelope).toMatchObject({ kind: 'relay-error', message: '双方版本不一致', code: '' });
    expect(RELAY_KINDS).toContain('relay-error');
  });

  it('同一会议号重复出码以最新一条作为回放内容', () => {
    const registry = createRelayRegistry();
    registry.publish({ room: 'ABCD', peer: HOST, kind: 'offer', forId: 'inv-1', code: 'OLD' });
    registry.publish({ room: 'ABCD', peer: HOST, kind: 'offer', forId: 'inv-2', code: 'NEW' });

    const joined = registry.join({ room: 'ABCD', peer: GUEST });

    expect(joined.replay[0]).toMatchObject({ forId: 'inv-2', code: 'NEW' });
  });
});

describe('net-relay 容量与过期', () => {
  it('会议号数量到上限时淘汰最不活跃的那个', () => {
    let clock = 1000;
    const registry = createRelayRegistry({ now: () => clock, maxRooms: 2 });
    registry.join({ room: 'AAAA', peer: HOST });
    registry.join({ room: 'BBBB', peer: HOST });
    clock = 2000;
    registry.join({ room: 'CCCC', peer: HOST });

    expect(registry.snapshot().map(item => item.room)).toEqual(['BBBB', 'CCCC']);
  });

  it('空闲超过存活时长的会议号被清扫', () => {
    let clock = 0;
    const registry = createRelayRegistry({ now: () => clock, ttlMs: 1000 });
    registry.join({ room: 'ABCD', peer: HOST });
    clock = 900;
    expect(registry.sweep()).toBe(0);
    clock = 1500;

    expect(registry.sweep()).toBe(1);
    expect(registry.snapshot()).toEqual([]);
  });

  it('默认上限与既有约定一致', () => {
    const registry = createRelayRegistry();

    for (let index = 0; index < MAX_ROOMS + 5; index += 1) {
      registry.join({ room: `ROOM${String(index).padStart(4, '0')}`.slice(0, 10), peer: HOST });
    }

    expect(registry.snapshot().length).toBeLessThanOrEqual(MAX_ROOMS);
  });
});

describe('net-relay SSE 成帧', () => {
  it('一帧两行，载荷里的换行被 JSON 转义后仍能原样还原', () => {
    const frame = formatSse('offer', { code: 'CODE', nick: '房\n主' });

    expect(frame.startsWith('event: offer\ndata: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    // 帧体内不得再出现裸换行，否则一帧会被劈成两帧
    expect(frame.split('\n').filter(line => line.length > 0)).toHaveLength(2);
    expect(JSON.parse(frame.split('\n')[1].slice(6))).toEqual({ code: 'CODE', nick: '房\n主' });
  });

  it('注释帧的正文压成单行（注释没有 JSON 那样的转义救命）', () => {
    expect(formatSseComment('ping')).toBe(': ping\n\n');
    expect(formatSseComment('伪\n\n事件: offer')).toBe(': 伪  事件: offer\n\n');
  });
});
