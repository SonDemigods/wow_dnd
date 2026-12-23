/**
 * @fileoverview 联机 TURN 中继配置（composables/useNetTurnConfig.ts）单元测试
 *
 * 覆盖范围：
 * 1. 无本地配置时的默认形态（回落默认 STUN、不启用中继）
 * 2. 本地配置的载入、多行 / 逗号切分、损坏内容按未配置处理
 * 3. 保存：地址 scheme 校验、写盘、应用到房间 Store
 * 4. 停用中继（保留 STUN 设置）
 * 5. 存储不可用（隐私模式 / 配额满）时静默降级，不抛错
 * 6. 入房后应用不再生效（房间参数在建房时冻结）
 *
 * 零网络：只驱动房间 Store 的配置位与 jsdom 的 localStorage。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useNetTurnConfig } from '@/composables/useNetTurnConfig';
import { NET_DEFAULT_STUN, useNetRoomStore } from '@/modules/net';

const STORAGE_KEY = 'wow_dnd_net_ice';

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('useNetTurnConfig 默认形态', () => {
  it('无本地配置时回落默认 STUN 且不启用中继', () => {
    const room = useNetRoomStore();
    const { form, hasTurn, activeStuns, restore } = useNetTurnConfig();
    restore();

    expect(form.urls).toBe('');
    expect(form.username).toBe('');
    expect(hasTurn.value).toBe(false);
    expect(activeStuns.value).toEqual([NET_DEFAULT_STUN]);
    expect(room.iceServers).toEqual([NET_DEFAULT_STUN]);
    expect(room.turn).toBeNull();
  });
});

describe('useNetTurnConfig 载入本地配置', () => {
  it('已存配置会填回面板并应用到房间 Store，多条地址按逗号归一', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        stuns: ['stun:a.example.org', 'stun:b.example.org'],
        turn: { urls: 'turn:a.example.org,turn:b.example.org', username: 'wow', credential: 'secret' }
      })
    );
    const room = useNetRoomStore();
    const { form, hasTurn, activeStuns, restore } = useNetTurnConfig();
    restore();

    expect(form.stuns).toBe('stun:a.example.org\nstun:b.example.org');
    expect(form.username).toBe('wow');
    expect(form.credential).toBe('secret');
    expect(hasTurn.value).toBe(true);
    expect(activeStuns.value).toEqual(['stun:a.example.org', 'stun:b.example.org']);
    expect(room.iceServers).toEqual(['stun:a.example.org', 'stun:b.example.org']);
    expect(room.turn).toEqual({
      urls: 'turn:a.example.org,turn:b.example.org',
      username: 'wow',
      credential: 'secret'
    });
  });

  it.each([
    ['空内容', ''],
    ['不是 JSON', '{ 坏掉的'],
    ['顶层是数组', '[]'],
    ['缺少 turn 字段类型', '{"stuns":"不是数组","turn":{"urls":123}}']
  ] as const)('%s 时按未配置处理', (_label, raw) => {
    localStorage.setItem(STORAGE_KEY, raw);

    const { form, hasTurn, activeStuns, restore } = useNetTurnConfig();
    restore();

    expect(form.urls).toBe('');
    expect(hasTurn.value).toBe(false);
    expect(activeStuns.value).toEqual([NET_DEFAULT_STUN]);
  });
});

describe('useNetTurnConfig 保存与停用', () => {
  it('TURN 地址 scheme 非法时给出中文提示且不写盘', () => {
    const { form, save } = useNetTurnConfig();
    form.urls = 'http://turn.example.org';

    expect(save()).toBe('TURN 地址需以 turn: 开头，例如 turn:turn.example.org:3478');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('多行输入保存后写盘并应用，匿名中继允许留空凭据', () => {
    const room = useNetRoomStore();
    const { form, save } = useNetTurnConfig();
    form.stuns = 'stun:a.example.org, stun:b.example.org';
    form.urls = 'turn:a.example.org:3478\nturn:b.example.org:5349';
    form.username = '';
    form.credential = '';

    expect(save()).toBeNull();

    expect(room.iceServers).toEqual(['stun:a.example.org', 'stun:b.example.org']);
    expect(room.turn).toEqual({
      urls: 'turn:a.example.org:3478,turn:b.example.org:5349',
      username: '',
      credential: ''
    });
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(stored.turn.urls).toBe('turn:a.example.org:3478,turn:b.example.org:5349');
    expect(stored.stuns).toEqual(['stun:a.example.org', 'stun:b.example.org']);
  });

  it('清空地址后保存即停用中继，STUN 设置保留', () => {
    const room = useNetRoomStore();
    const { form, save, clearTurn, hasTurn } = useNetTurnConfig();
    form.stuns = 'stun:a.example.org';
    form.urls = 'turn:a.example.org';
    form.credential = 'secret';
    save();
    expect(room.turn).not.toBeNull();

    clearTurn();

    expect(room.turn).toBeNull();
    expect(room.iceServers).toEqual(['stun:a.example.org']);
    expect(hasTurn.value).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').turn).toBeNull();
  });

  it('localStorage 写入失败时仍把配置应用到房间 Store', () => {
    const room = useNetRoomStore();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const { form, save } = useNetTurnConfig();
    form.urls = 'turn:a.example.org';
    form.username = 'wow';

    expect(save()).toBeNull();
    expect(room.turn?.urls).toBe('turn:a.example.org');
    expect(spy).toHaveBeenCalled();
  });

  it('已入房时房间参数冻结，保存只落盘不改配置', () => {
    const room = useNetRoomStore();
    room.setPhase('lobby');
    const { form, save } = useNetTurnConfig();
    form.urls = 'turn:a.example.org';

    expect(save()).toBeNull();

    expect(room.turn).toBeNull();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').turn?.urls).toBe('turn:a.example.org');
  });
});
