/**
 * 对战（N5）协议层增量单元测试
 *
 * 只跑纯函数：`validateIntent` 的 pvp 分支与 coop 回归、`validateHello` 在两人上限
 * 下拒入第三人。零副作用，不建链路、不碰 Pinia。
 */
import { describe, expect, it } from 'vitest';
import { validateHello, validateIntent } from '@/modules/net/protocol';
import { NET_PROTOCOL_VERSION, type NetHandshakeCheck, type NetIntentCheck } from '@/modules/net/types';

const AVATAR = 'net-avatar:p2';

function check(over: Partial<NetIntentCheck> = {}): NetIntentCheck {
  return {
    payload: { unitId: AVATAR, kind: 'attack' },
    unitId: AVATAR,
    skillIds: ['sk_hit'],
    mode: 'pvp',
    ...over
  };
}

describe('validateIntent：对战分支', () => {
  it('普攻不要求 targetId（目标由房主侧单点决定）', () => {
    const r = validateIntent(check());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.targetId).toBeUndefined();
  });

  it('即便客侧塞了 targetId 也不采信（不透传、不因其非法而拒）', () => {
    const r = validateIntent(check({ payload: { unitId: AVATAR, kind: 'attack', targetId: 'mob_boss' } }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.targetId).toBeUndefined();
  });

  it('技能仍走白名单：池内放行且只带 skillId，池外拒绝', () => {
    const ok = validateIntent(check({ payload: { unitId: AVATAR, kind: 'skill', skillId: 'sk_hit' } }));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.skillId).toBe('sk_hit');
      expect(ok.data.targetId).toBeUndefined();
    }
    const bad = validateIntent(check({ payload: { unitId: AVATAR, kind: 'skill', skillId: 'sk_nuke' } }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('illegal_intent');
  });

  it('缺 skillId 拒绝；defend / skip 直接放行；未知动作拒绝', () => {
    expect(validateIntent(check({ payload: { unitId: AVATAR, kind: 'skill' } })).ok).toBe(false);
    expect(validateIntent(check({ payload: { unitId: AVATAR, kind: 'defend' } })).ok).toBe(true);
    expect(validateIntent(check({ payload: { unitId: AVATAR, kind: 'skip' } })).ok).toBe(true);
    expect(validateIntent(check({ payload: { unitId: AVATAR, kind: 'flee' } })).ok).toBe(false);
  });

  it('summon 对战放行且只带 petId；缺 petId / 空串拒绝（N6 余项）', () => {
    const ok = validateIntent(check({ payload: { unitId: AVATAR, kind: 'summon', petId: 'imp' } }));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.kind).toBe('summon');
      expect(ok.data.petId).toBe('imp');
    }
    const missing = validateIntent(check({ payload: { unitId: AVATAR, kind: 'summon' } }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('illegal_intent');
    expect(validateIntent(check({ payload: { unitId: AVATAR, kind: 'summon', petId: '' } })).ok).toBe(false);
  });

  it('单位归属仍是第一道门禁（伪装成别人的化身即拒）', () => {
    const r = validateIntent(check({ payload: { unitId: 'party:p9', kind: 'attack' } }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('not_member');
  });

  it('载荷不是对象 → bad_payload', () => {
    expect(validateIntent(check({ payload: 'attack' })).ok).toBe(false);
  });
});

describe('validateIntent：协作路径回归（缺省 mode 逐字不变）', () => {
  const COOP = 'party:p2';

  function coopCheck(over: Partial<NetIntentCheck> = {}): NetIntentCheck {
    return { payload: { unitId: COOP, kind: 'attack', targetId: 'mob_1' }, unitId: COOP, skillIds: ['sk_hit'], ...over };
  }

  it('缺 mode 时普攻仍必须带 targetId', () => {
    expect(validateIntent(coopCheck()).ok).toBe(true);
    const missing = validateIntent(coopCheck({ payload: { unitId: COOP, kind: 'attack' } }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('illegal_intent');
  });

  it('缺 mode 时技能仍要求 targetId + skillId + 白名单', () => {
    const ok = validateIntent(
      coopCheck({ payload: { unitId: COOP, kind: 'skill', targetId: 'mob_1', skillId: 'sk_hit' } })
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.targetId).toBe('mob_1');
      expect(ok.data.skillId).toBe('sk_hit');
    }
    expect(
      validateIntent(coopCheck({ payload: { unitId: COOP, kind: 'skill', skillId: 'sk_hit' } })).ok
    ).toBe(false);
  });

  it('surrender 在协议校验层必然被拒（房主在回合门禁前拦截，这里是漏拦时的最后防线）', () => {
    const r = validateIntent(check({ payload: { unitId: AVATAR, kind: 'surrender' } }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('illegal_intent');
  });

  it('summon 房型无关放行，但 petId 必填（N6 收尾：协作客侧宠物已并入房主引擎）', () => {
    const ok = validateIntent(coopCheck({ payload: { unitId: COOP, kind: 'summon', petId: 'imp' } }));
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.data.petId).toBe('imp');
    const missing = validateIntent(coopCheck({ payload: { unitId: COOP, kind: 'summon' } }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('illegal_intent');
  });
});

describe('validateHello：两人上限', () => {
  function handshake(over: Partial<NetHandshakeCheck> = {}): NetHandshakeCheck {
    return {
      version: NET_PROTOCOL_VERSION,
      mode: 'pvp',
      expectedMode: 'pvp',
      peerId: 'p3',
      knownPeerIds: ['host', 'p2'],
      memberCount: 2,
      maxMembers: 2,
      ...over
    };
  }

  it('已有两人时第三人被拒（room_full 由 roomStore 映射成对战专用文案）', () => {
    const r = validateHello(handshake());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('room_full');
  });

  it('只有一人时放行', () => {
    expect(validateHello(handshake({ knownPeerIds: ['host'], memberCount: 1 })).ok).toBe(true);
  });

  it('模式不匹配优先于容量判定', () => {
    const r = validateHello(handshake({ expectedMode: 'coop' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('mode_mismatch');
  });
});
