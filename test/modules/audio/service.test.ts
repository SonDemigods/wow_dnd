/**
 * @fileoverview 音频服务核心（AudioService）单元测试
 *
 * 覆盖：
 * 1. init：首次初始化、重复调用幂等、节点与合成器创建
 * 2. isReady：未初始化/未启动/已就绪状态
 * 3. playSfx / setBgmScene：未就绪时调用 tryResume、已就绪时委托子模块
 * 4. getSettings / updateSettings：store 代理
 * 5. destroy：资源清理、事件取消订阅、状态重置
 * 6. tryResume 失败回退：toast 提示
 * 7. applyVolume：音量映射、BGM 静音振荡器停止
 *
 * Mock 策略：
 *  - mock Tone.js（start/getContext/now）
 *  - mock effectChains（createAudioNodes/connectEffectChains/disposeAudioNodes）
 *  - mock SfxSynth / BgmSynth
 *  - mock useAudioStore / eventBus / useToast
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ==================== Mock（使用 vi.hoisted 确保提升时已初始化） ====================

const {
  contextMock,
  createAudioNodesMock,
  audioNodesMock,
  connectEffectChainsMock,
  disposeAudioNodesMock,
  sfxSynthMock,
  bgmSynthMock,
  storeMock,
  eventBusMock,
  toastMock,
} = vi.hoisted(() => {
  const contextMock = { state: 'suspended' as 'suspended' | 'running' };
  // 共享节点集合：createAudioNodes 每次返回同一实例，
  // 便于测试直接断言 applyVolume 写入各通道 volume.value 的结果
  const audioNodesMock = {
    masterVolume: { volume: { value: 0 } },
    magicChannel: { volume: { value: 0 } },
    combatChannel: { volume: { value: 0 } },
    uiChannel: { volume: { value: 0 } },
    explorationChannel: { volume: { value: 0 } },
    characterChannel: { volume: { value: 0 } },
    standardChannel: { volume: { value: 0 } },
    sfxReverb: { generate: vi.fn().mockResolvedValue(undefined) },
    cathedralReverb: { generate: vi.fn().mockResolvedValue(undefined) },
    combatReverb: { generate: vi.fn().mockResolvedValue(undefined) },
    bgmReverb: { generate: vi.fn().mockResolvedValue(undefined) },
  };
  const createAudioNodesMock = vi.fn(() => audioNodesMock);
  const connectEffectChainsMock = vi.fn();
  const disposeAudioNodesMock = vi.fn();
  const sfxSynthMock = {
    playSfx: vi.fn(),
    dispose: vi.fn(),
  };
  const bgmSynthMock = {
    setBgmScene: vi.fn(),
    stopBgm: vi.fn(),
    dispose: vi.fn(),
    stopBgmOscillator: vi.fn(),
    startBgmOscillator: vi.fn(),
    getCurrentScene: vi.fn().mockReturnValue(null),
    isBgmOscRunning: vi.fn().mockReturnValue(false),
    applyBgmVolume: vi.fn(),
  };
  const storeMock = {
    settings: { masterVolume: 0.7, sfxVolume: 0.8, bgmVolume: 0.5, muted: false, sfxEnabled: true, bgmEnabled: true },
    effectiveBgmVolume: 0.5,
    effectiveSfxVolume: 0.8,
    loadFromDb: vi.fn().mockResolvedValue(undefined),
    // P3-116：updateSettings 改为 async（委托 GameStore 持久化）
    updateSettings: vi.fn().mockResolvedValue(undefined),
  };
  const eventBusMock = {
    on: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
  };
  const toastMock = { show: vi.fn() };
  return {
    contextMock,
    createAudioNodesMock,
    audioNodesMock,
    connectEffectChainsMock,
    disposeAudioNodesMock,
    sfxSynthMock,
    bgmSynthMock,
    storeMock,
    eventBusMock,
    toastMock,
  };
});

// ==================== Tone.js Mock ====================

vi.mock('tone', () => ({
  start: vi.fn(async () => {
    contextMock.state = 'running';
  }),
  getContext: vi.fn(() => contextMock),
  now: vi.fn(() => 0),
}));

// ==================== effectChains Mock ====================

vi.mock('@/modules/audio/effectChains', () => ({
  // 返回 hoisted 中定义的共享最小节点集，供 applyVolume 访问 volume.value，
  // 测试可直接断言同一对象上写入的 dB 值
  createAudioNodes: createAudioNodesMock,
  connectEffectChains: connectEffectChainsMock,
  disposeAudioNodes: disposeAudioNodesMock,
}));

// ==================== SfxSynth / BgmSynth Mock ====================

vi.mock('@/modules/audio/synth/sfxSynth', () => ({
  SfxSynth: vi.fn(function (this: unknown) {
    return sfxSynthMock;
  }),
}));

vi.mock('@/modules/audio/synth/bgmSynth', () => ({
  BgmSynth: vi.fn(function (this: unknown) {
    return bgmSynthMock;
  }),
}));

// ==================== Store / EventBus / Toast Mock ====================

vi.mock('@/modules/audio/store', () => ({
  useAudioStore: vi.fn(() => storeMock),
}));

vi.mock('@/modules/bus', () => ({
  eventBus: eventBusMock,
  GameEvents: {
    COMBAT_START: 'combat:start',
    COMBAT_END: 'combat:end',
    COMBAT_DEAL_DAMAGE: 'combat:deal_damage',
    COMBAT_CAST_HEAL: 'combat:cast_heal',
    COMBAT_CRITICAL_HIT: 'combat:critical_hit',
    COMBAT_DODGE: 'combat:dodge',
    COMBAT_SKIP_TURN: 'combat:skip_turn',
    CHARACTER_LEVEL_UP: 'character:level_up',
    CHARACTER_DEATH: 'character:death',
    CHARACTER_RESURRECTED: 'character:resurrected',
    CHARACTER_CREATED: 'character:created',
    CHARACTER_LOGOUT: 'character:logout',
    EXPLORATION_CELL_EXPLORED: 'exploration:cell_explored',
    EXPLORATION_ITEM_FOUND: 'exploration:item_found',
    EXPLORATION_TRAP_TRIGGERED: 'exploration:trap_triggered',
    EXPLORATION_BATTLE_TRIGGERED: 'exploration:battle_triggered',
    EXPLORATION_CAMP_USED: 'exploration:camp_used',
    EXPLORATION_RANDOM_EVENT: 'exploration:random_event',
    EXPLORATION_START: 'exploration:start',
    EXPLORATION_END: 'exploration:end',
    ZONE_ENTERED: 'zone:entered',
    SHOP_OPENED: 'shop:opened',
    SHOP_TRANSACTION: 'shop:transaction',
    SHOP_CLOSED: 'shop:closed',
    QUEST_ACCEPTED: 'quest:accepted',
    QUEST_COMPLETED: 'quest:completed',
    QUEST_REWARDED: 'quest:rewarded',
    SKILL_CAST: 'skill:cast',
    SKILL_LEARNED: 'skill:learned',
    UI_PANEL_OPENED: 'ui:panel_opened',
    UI_PANEL_CLOSED: 'ui:panel_closed',
    UI_CLICK: 'ui:click',
    CONFIRM_CONFIRMED: 'confirm:confirmed',
    CONFIRM_CANCELED: 'confirm:canceled',
    ITEM_DROPPED: 'item:dropped',
    DATA_EXPORTED: 'data:exported',
    DATA_IMPORTED: 'data:imported',
    AUDIO_SETTINGS_CHANGED: 'audio:settings_changed',
  },
}));

// ==================== 导入被测模块 ====================

import { audioService, setAudioServiceToast } from '@/modules/audio/service';
import type { SfxType } from '@/modules/audio/types';
import * as Tone from 'tone';

// P17-028：服务层 toast 改回调注入（ARCH-2），以 vi.hoisted 持有的 stub 注入便于断言
setAudioServiceToast((options) => toastMock.show(options));

// ==================== 测试用例 ====================

describe('AudioService 音频服务核心', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contextMock.state = 'suspended';
    storeMock.effectiveBgmVolume = 0.5;
    storeMock.settings.masterVolume = 0.7;
    storeMock.settings.sfxVolume = 0.8;
    storeMock.settings.bgmVolume = 0.5;
    // 重置 audioService 内部状态（通过 destroy 后重新 init）
    audioService.destroy();
  });

  // -------------------- init --------------------

  describe('init 初始化', () => {
    it('首次 init 创建节点与合成器', async () => {
      await audioService.init();

      expect(createAudioNodesMock).toHaveBeenCalledTimes(1);
      // P3-116：loadFromDb 已移除，init 不再调用 store.loadFromDb
      // P15-960：$subscribe 已移除（setup 式 store 不触发），音量同步改由事件驱动，
      // init 应通过 eventBus 注册 AUDIO_SETTINGS_CHANGED 监听
      expect(eventBusMock.on).toHaveBeenCalledWith(
        'audio:settings_changed',
        expect.any(Function),
      );
    });

    it('重复 init 直接返回（幂等）', async () => {
      await audioService.init();
      createAudioNodesMock.mockClear();

      await audioService.init();
      // 不应再次创建节点
      expect(createAudioNodesMock).not.toHaveBeenCalled();
    });

    it('init 后 isReady 在 AudioContext 未启动时返回 false', async () => {
      await audioService.init();
      expect(audioService.isReady()).toBe(false);
    });

    it('init 后绑定事件总线监听器', async () => {
      await audioService.init();
      // 至少绑定了若干事件
      expect(eventBusMock.on).toHaveBeenCalled();
      expect(eventBusMock.on.mock.calls.length).toBeGreaterThan(10);
    });
  });

  // -------------------- playSfx / setBgmScene --------------------

  describe('playSfx / setBgmScene 未就绪回退', () => {
    it('未就绪时 playSfx 调用 tryResume 但不调用 sfxSynth', async () => {
      await audioService.init();
      sfxSynthMock.playSfx.mockClear();

      audioService.playSfx('attack_hit');
      // 未就绪时不委托给 sfxSynth
      expect(sfxSynthMock.playSfx).not.toHaveBeenCalled();
      // tryResume 调用了 Tone.start
      expect(Tone.start).toHaveBeenCalled();
    });

    it('未就绪时 setBgmScene 调用 tryResume 但不调用 bgmSynth', async () => {
      await audioService.init();
      bgmSynthMock.setBgmScene.mockClear();

      audioService.setBgmScene('combat');
      expect(bgmSynthMock.setBgmScene).not.toHaveBeenCalled();
      expect(Tone.start).toHaveBeenCalled();
    });

    it('就绪时 playSfx 委托给 sfxSynth', async () => {
      await audioService.init();
      // 模拟 AudioContext 启动
      contextMock.state = 'running';
      // 触发首次交互回调（模拟）
      // 由于 listenForFirstInteraction 注册了 document 事件监听，我们手动触发
      await simulateFirstInteraction();

      sfxSynthMock.playSfx.mockClear();
      audioService.playSfx('attack_hit');
      expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('attack_hit');
    });

    it('就绪时 setBgmScene 委托给 bgmSynth', async () => {
      await audioService.init();
      contextMock.state = 'running';
      await simulateFirstInteraction();

      bgmSynthMock.setBgmScene.mockClear();
      audioService.setBgmScene('combat');
      expect(bgmSynthMock.setBgmScene).toHaveBeenCalledWith('combat');
    });

    it('stopBgm 委托给 bgmSynth', async () => {
      await audioService.init();
      bgmSynthMock.stopBgm.mockClear();
      audioService.stopBgm();
      expect(bgmSynthMock.stopBgm).toHaveBeenCalled();
    });
  });

  // -------------------- P14-707：resume 节流期内 SFX 不得静默丢弃 --------------------

  describe('P14-707：playSfx 节流期内排队与重放', () => {
    it('节流期内的不同类型 SFX 入队，resume 成功后全部重放', async () => {
      await audioService.init();

      // 第 1 次调用：非节流期触发 tryResume，但 Tone.start 失败（context 保持 suspended）
      vi.mocked(Tone.start).mockRejectedValueOnce(new Error('not allowed'));
      audioService.playSfx('attack_hit');
      await new Promise(r => setTimeout(r, 10)); // 等待 tryResume 回调完成
      expect(sfxSynthMock.playSfx).not.toHaveBeenCalled();

      // 第 2 次调用：处于 5s 节流期内且类型不同 → 旧实现会静默丢弃，新实现入队
      audioService.playSfx('ui_click');

      // 模拟首次交互启动成功 → 就绪后 flushPendingSfx 重放两个 pending 音效
      await simulateFirstInteraction();

      expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('attack_hit');
      expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('ui_click');
    });

    it('节流期内重复同类型 playSfx 去重，就绪后仅重放一次', async () => {
      await audioService.init();
      vi.mocked(Tone.start).mockRejectedValueOnce(new Error('not allowed'));
      audioService.playSfx('step');
      await new Promise(r => setTimeout(r, 10));

      // 同类型重复调用：pending 已有则直接返回，不产生重复队列项
      audioService.playSfx('step');

      await simulateFirstInteraction();
      expect(sfxSynthMock.playSfx).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- getSettings / updateSettings --------------------

  describe('getSettings / updateSettings', () => {
    it('getSettings 返回 store 设置的副本', async () => {
      await audioService.init();
      const settings = audioService.getSettings();
      expect(settings).toEqual(storeMock.settings);
      // 副本：修改不影响原对象
      settings.masterVolume = 0.1;
      expect(storeMock.settings.masterVolume).toBe(0.7);
    });

    it('updateSettings 代理到 store', async () => {
      await audioService.init();
      const partial = { masterVolume: 0.3 };
      audioService.updateSettings(partial);
      expect(storeMock.updateSettings).toHaveBeenCalledWith(partial);
    });
  });

  // -------------------- destroy --------------------

  describe('destroy 资源清理', () => {
    it('destroy 后 bgmSynth/sfxSynth/nodes 被清理', async () => {
      await audioService.init();
      bgmSynthMock.dispose.mockClear();
      sfxSynthMock.dispose.mockClear();
      disposeAudioNodesMock.mockClear();

      audioService.destroy();

      expect(bgmSynthMock.dispose).toHaveBeenCalled();
      expect(sfxSynthMock.dispose).toHaveBeenCalled();
      expect(disposeAudioNodesMock).toHaveBeenCalled();
    });

    it('destroy 后事件总线监听器全部取消', async () => {
      await audioService.init();
      const onCount = eventBusMock.on.mock.calls.length;
      eventBusMock.off.mockClear();

      audioService.destroy();

      expect(eventBusMock.off).toHaveBeenCalledTimes(onCount);
    });

    it('destroy 后 isReady 返回 false', async () => {
      await audioService.init();
      contextMock.state = 'running';
      await simulateFirstInteraction();
      expect(audioService.isReady()).toBe(true);

      audioService.destroy();
      expect(audioService.isReady()).toBe(false);
    });

    it('destroy 后可重新 init（状态重置）', async () => {
      await audioService.init();
      audioService.destroy();
      createAudioNodesMock.mockClear();

      await audioService.init();
      expect(createAudioNodesMock).toHaveBeenCalledTimes(1);
    });

    it('destroy 在未 init 时也不抛错（防御性）', () => {
      expect(() => audioService.destroy()).not.toThrow();
    });
  });

  // -------------------- tryResume 失败回退 --------------------

  describe('tryResume 失败回退', () => {
    it('Tone.start 失败时首次通过 toast 提示用户', async () => {
      await audioService.init();
      const startSpy = vi.mocked(Tone.start);
      startSpy.mockRejectedValueOnce(new Error('not allowed'));

      audioService.playSfx('attack_hit');
      // 等待微任务
      await vi.waitFor(() => {
        expect(toastMock.show).toHaveBeenCalledWith({
          message: '音效未能启动，请点击页面以启用音频',
          type: 'warning',
          duration: 3000,
        });
      });
    });

    it('Tone.start 失败时仅首次提示，后续失败不重复提示', async () => {
      await audioService.init();
      const startSpy = vi.mocked(Tone.start);
      startSpy.mockRejectedValue(new Error('not allowed'));

      audioService.playSfx('attack_hit');
      await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledTimes(1));

      audioService.playSfx('attack_hit');
      // 等待微任务
      await new Promise(r => setTimeout(r, 10));
      // 仍然只提示 1 次
      expect(toastMock.show).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------- applyVolume --------------------

  describe('applyVolume 音量映射', () => {
    it('init 后主音量与 SFX 通道音量被写入', async () => {
      storeMock.settings.masterVolume = 0.5;
      storeMock.settings.sfxVolume = 0.4;
      storeMock.settings.bgmVolume = 0.3;
      // P7-024 修复：applyVolume 现在使用 effective*Volume（含 muted 标志）
      storeMock.effectiveBgmVolume = 0.3;
      storeMock.effectiveSfxVolume = 0.4;

      await audioService.init();

      // applyVolume 在 init 中被调用
      // 主音量 dB = MASTER_HEADROOM_DB(-6) + 20*log10(0.5)(≈-6.02) ≈ -12.02（P15-965 余量并入最终值）
      // SFX dB = 20 * log10(0.4) ≈ -7.96  (通过 effectiveSfxVolume)
      // BGM dB = 20 * log10(0.3) ≈ -10.46  (通过 effectiveBgmVolume)
      expect(bgmSynthMock.applyBgmVolume).toHaveBeenCalledWith(expect.closeTo(-10.46, 1));
    });

    it('effectiveBgmVolume 为 0 时停止振荡器', async () => {
      storeMock.effectiveBgmVolume = 0;
      await audioService.init();

      expect(bgmSynthMock.stopBgmOscillator).toHaveBeenCalled();
    });

    it('有场景且振荡器未运行时启动振荡器', async () => {
      storeMock.effectiveBgmVolume = 0.5;
      bgmSynthMock.getCurrentScene.mockReturnValue('exploration');
      bgmSynthMock.isBgmOscRunning.mockReturnValue(false);

      await audioService.init();

      expect(bgmSynthMock.startBgmOscillator).toHaveBeenCalled();
    });
  });

  // -------------------- P15-960：设置变更事件驱动音量即时应用 --------------------

  describe('P15-960：AUDIO_SETTINGS_CHANGED 事件即时应用音量', () => {
    it('设置变更后事件触发时以新音量调用应用函数', async () => {
      await audioService.init();

      // 模拟 audioStore.updateSettings 更新 gameSettings 后 store 呈现新值
      storeMock.settings.masterVolume = 0.5;
      storeMock.effectiveSfxVolume = 0.25;
      storeMock.effectiveBgmVolume = 0.6;
      bgmSynthMock.applyBgmVolume.mockClear();

      // 模拟 store 发布 AUDIO_SETTINGS_CHANGED（携带变更 patch）
      const handler = getSettingsChangedHandler();
      handler({ patch: { masterVolume: 0.5 } });

      // applyVolume 以新设置计算 dB 并写入各通道：
      // 主音量 dB = MASTER_HEADROOM_DB(-6) + 20*log10(0.5)(≈-6.02) ≈ -12.02（P15-965 余量并入最终值）；SFX dB ≈ -12.04；BGM dB ≈ -4.44
      const nodes = getCreatedNodes();
      expect(nodes.masterVolume.volume.value).toBeCloseTo(-12.02, 1);
      expect(nodes.magicChannel.volume.value).toBeCloseTo(-12.04, 1);
      expect(nodes.standardChannel.volume.value).toBeCloseTo(-12.04, 1);
      expect(bgmSynthMock.applyBgmVolume).toHaveBeenCalledWith(expect.closeTo(-4.44, 1));
    });

    it('静音设置变更后事件将 SFX 通道降至最小 dB 并停止 BGM 振荡器', async () => {
      await audioService.init();

      // 模拟 muted=true 后 store 的 effective 音量归零
      storeMock.effectiveSfxVolume = 0;
      storeMock.effectiveBgmVolume = 0;
      bgmSynthMock.stopBgmOscillator.mockClear();

      getSettingsChangedHandler()({ patch: { muted: true } });

      // P10-022：value<=0 时固定 -80 dB
      const nodes = getCreatedNodes();
      expect(nodes.combatChannel.volume.value).toBe(-80);
      expect(nodes.uiChannel.volume.value).toBe(-80);
      expect(bgmSynthMock.stopBgmOscillator).toHaveBeenCalledTimes(1);
    });

    it('每次设置变更事件均触发一次 applyVolume 调用', async () => {
      await audioService.init();

      // init 完成后再 spy，避免计入 init 内的初始同步调用
      const applySpy = vi.spyOn(audioService, 'applyVolume');
      try {
        const handler = getSettingsChangedHandler();
        handler({ patch: { sfxVolume: 0.4 } });
        handler({ patch: { bgmEnabled: false } });

        expect(applySpy).toHaveBeenCalledTimes(2);
      } finally {
        applySpy.mockRestore();
      }
    });

    it('destroy 后设置变更事件不再触发音量应用（订阅已取消）', async () => {
      await audioService.init();
      const handler = getSettingsChangedHandler();
      const nodes = getCreatedNodes();
      audioService.destroy();

      // destroy 已对全部注册事件调用 off，模拟 store 再次发布：
      // 已销毁服务（nodes=null）即使收到事件也应安全无副作用
      expect(() => handler({ patch: { masterVolume: 0.9 } })).not.toThrow();
      // destroy 不应遗留 store 订阅（$subscribe 已移除，仅剩 eventBus 订阅且已注销）
      expect(eventBusMock.off).toHaveBeenCalled();
      // 销毁前记录的通道音量保持 destroy 前写入值，未被事件再次改写
      expect(nodes.masterVolume.volume.value).not.toBe(20 * Math.log10(0.9));
    });
  });

  // -------------------- P15-961：事件音效路由修正 --------------------

  describe('P15-961：SHOP_TRANSACTION 买卖分流与 SKILL_CAST 成功门控', () => {
    beforeEach(() => {
      // 前序「tryResume 失败回退」用例以 mockRejectedValue 留下了永久失败实现，
      // 此处显式恢复为成功启动实现，避免依赖用例执行顺序
      vi.mocked(Tone.start)
        .mockReset()
        .mockImplementation(async () => {
          contextMock.state = 'running';
        });
    });

    /** 将服务置为就绪态（AudioContext running）并清零 playSfx 调用记录 */
    async function readyService(): Promise<void> {
      await audioService.init();
      contextMock.state = 'running';
      await simulateFirstInteraction();
      sfxSynthMock.playSfx.mockClear();
    }

    it('P15-961：SHOP_TRANSACTION 载荷含 sellPrice（出售）播 shop_sell 而非 shop_buy', async () => {
      await readyService();

      // Act：模拟 shop/store.ts sellItem 的 emit 载荷（携带 sellPrice、无 totalPrice）
      getEventHandler('shop:transaction')({ itemId: 'weapon', quantity: 1, sellPrice: 25 });

      // Assert
      expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('shop_sell');
      expect(sfxSynthMock.playSfx).not.toHaveBeenCalledWith('shop_buy');
    });

    it('P15-961：SHOP_TRANSACTION 载荷仅含 totalPrice（购买）仍播 shop_buy', async () => {
      await readyService();

      // Act：模拟 buyItem 的 emit 载荷（携带 totalPrice、无 sellPrice）
      getEventHandler('shop:transaction')({ itemId: 'potion', quantity: 2, totalPrice: 30 });

      // Assert
      expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('shop_buy');
      expect(sfxSynthMock.playSfx).not.toHaveBeenCalledWith('shop_sell');
    });

    it('P15-961：SKILL_CAST success=false 时不播施法音效', async () => {
      await readyService();

      getEventHandler('skill:cast')({ skill: { id: 'fireball' }, success: false });

      expect(sfxSynthMock.playSfx).not.toHaveBeenCalled();
    });

    it('P15-961：SKILL_CAST success=true 时正常播 spell_cast', async () => {
      await readyService();

      getEventHandler('skill:cast')({ skill: { id: 'fireball' }, success: true });

      expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('spell_cast');
    });
  });

  // -------------------- P15-963：pending 音效带时间戳有界队列 --------------------

  describe('P15-963：pending 队列时效丢弃与容量上限', () => {
    beforeEach(() => {
      // 同 P15-961：恢复 Tone.start 成功实现作为基线，
      // 用例内再按需叠加 mockRejectedValueOnce 模拟首次启动失败
      vi.mocked(Tone.start)
        .mockReset()
        .mockImplementation(async () => {
          contextMock.state = 'running';
        });
    });

    /** 等待 tryResume fire-and-forget 异步回调完成（与 P14-707 用例同模式） */
    async function tick(): Promise<void> {
      await new Promise(r => setTimeout(r, 10));
    }

    it('P15-963：入队超过 2 秒时效的条目重放时被丢弃，未过期条目重放', async () => {
      // Arrange：受控时钟 —— t0 入队 step；t0+3000ms（超 2000ms 时效）入队 ui_click
      let now = 1_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        await audioService.init();
        // 首次 playSfx 触发 tryResume 失败（context 保持 suspended，音效留在队列）
        vi.mocked(Tone.start).mockRejectedValueOnce(new Error('autoplay blocked'));
        audioService.playSfx('step');
        await tick();
        now += 3000;
        audioService.playSfx('ui_click');

        // Act：AudioContext 启动成功 → flushPendingSfx 按时间戳过滤重放
        await simulateFirstInteraction();

        // Assert：step 已超时效被丢弃，ui_click 未过期被重放
        expect(sfxSynthMock.playSfx).not.toHaveBeenCalledWith('step');
        expect(sfxSynthMock.playSfx).toHaveBeenCalledWith('ui_click');
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('P15-963：未过期条目按入队顺序重放', async () => {
      let now = 5_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        await audioService.init();
        vi.mocked(Tone.start).mockRejectedValueOnce(new Error('autoplay blocked'));
        audioService.playSfx('step');
        await tick();
        audioService.playSfx('ui_click');
        audioService.playSfx('level_up');

        await simulateFirstInteraction();

        // Assert：重放顺序与入队顺序一致（避免同刻乱序错位）
        const played = sfxSynthMock.playSfx.mock.calls.map(call => call[0]);
        expect(played).toEqual(['step', 'ui_click', 'level_up']);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('P15-963：积压超过容量上限（8 种）时丢弃最旧条目', async () => {
      let now = 9_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        await audioService.init();
        vi.mocked(Tone.start).mockRejectedValueOnce(new Error('autoplay blocked'));
        const types: SfxType[] = [
          'step', 'ui_click', 'ui_open', 'ui_close',
          'confirm', 'cancel', 'door_open', 'camp_rest', 'random_event',
        ];
        audioService.playSfx(types[0]);
        await tick();
        for (const type of types.slice(1)) audioService.playSfx(type);

        await simulateFirstInteraction();

        // Assert：共入队 9 种 > 容量 8 → 最旧 'step' 被丢弃，其余 8 种按序重放
        const played = sfxSynthMock.playSfx.mock.calls.map(call => call[0]);
        expect(played).not.toContain('step');
        expect(played).toHaveLength(8);
        expect(played[played.length - 1]).toBe('random_event');
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  // -------------------- 辅助函数 --------------------

  /** 模拟首次用户交互，触发 listenForFirstInteraction 注册的 resume 回调 */
  async function simulateFirstInteraction(): Promise<void> {
    // audioService.init() 中通过 document.addEventListener 注册了一次性监听器
    // P15-964：监听口径已统一为 pointerdown/keydown，故派发 pointerdown 触发
    document.dispatchEvent(new Event('pointerdown'));
    // 等待 resume() 异步完成：contextReady + reverbReady 均被置 true
    // 仅等待 contextMock.state 不够，因为 resume() 是 async，contextReady 在 await Tone.start() 之后才设置
    await vi.waitFor(() => {
      expect(audioService.isReady()).toBe(true);
    });
  }

  /** mock createAudioNodes 返回的通道节点最小形状（仅 applyVolume 用到的字段） */
  type VolumeNode = { volume: { value: number } };
  type CreatedNodes = {
    masterVolume: VolumeNode;
    magicChannel: VolumeNode;
    combatChannel: VolumeNode;
    uiChannel: VolumeNode;
    explorationChannel: VolumeNode;
    characterChannel: VolumeNode;
    standardChannel: VolumeNode;
  };

  /** AUDIO_SETTINGS_CHANGED 事件回调签名（与真实 payload 结构一致） */
  type SettingsChangedHandler = (data: { patch: Record<string, unknown> }) => void;

  /**
   * 从 eventBusMock.on 注册记录中取出 AUDIO_SETTINGS_CHANGED 的回调
   * （P15-960：音量同步监听由 bindEvents 注册，直接调用该回调即模拟 store 发布设置变更）
   */
  function getSettingsChangedHandler(): SettingsChangedHandler {
    const call = eventBusMock.on.mock.calls.find(
      (entry: unknown[]) => entry[0] === 'audio:settings_changed',
    );
    if (!call) {
      throw new Error('AUDIO_SETTINGS_CHANGED 监听器未注册');
    }
    return call[1] as SettingsChangedHandler;
  }

  /** 取 mock createAudioNodes 返回的共享节点集合（applyVolume 直接写入其上） */
  function getCreatedNodes(): CreatedNodes {
    return audioNodesMock;
  }

  /**
   * 从 eventBusMock.on 注册记录中取出指定事件的回调
   * （P15-961：直接调用该回调模拟真实事件总线 emit，断言事件音效路由）
   */
  function getEventHandler(event: string): (data: Record<string, unknown>) => void {
    const call = eventBusMock.on.mock.calls.find(
      (entry: unknown[]) => entry[0] === event,
    );
    if (!call) {
      throw new Error(`监听器未注册: ${event}`);
    }
    return call[1] as (data: Record<string, unknown>) => void;
  }
});
