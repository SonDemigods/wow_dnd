/**
 * @fileoverview 音频服务核心
 * @description 基于 Tone.js 的音频合成服务，负责所有音效和背景音乐的生成与播放。
 * 所有音效通过代码合成，无需外部音频文件，完全离线可用。
 *
 * 架构（QA-6 拆分后）：
 * - service.ts：生命周期协调、事件绑定、公共 API（本文件）
 * - effectChains.ts：Tone.js 节点工厂、效果链连接、动态路由
 * - synth/sfxSynth.ts：51 种 SfxType 的音效合成
 * - synth/bgmSynth.ts：6 种 BgmScene 的管风琴背景音乐合成
 *
 * 优化升级：
 * - BGM 使用管风琴加法合成，产生史诗感
 * - 中古调式体系（多利亚、弗里吉亚、利底亚）
 * - 教堂混响、Shimmer、Chorus、Phaser 等奇幻效果器
 * - 动态效果路由，不同音效走不同效果链
 */

import * as Tone from 'tone';
import { eventBus, GameEvents } from '@/modules/bus';
import type { EventCallback, GameEventPayloadMap } from '@/modules/bus';
import { useAudioStore } from './store';
import { MASTER_HEADROOM_DB } from './types';
import type { IAudioService, SfxType, BgmScene, AudioSettings } from './types';
// P17-028：服务层不再静态引用 composables/useToast（跨层值依赖），
// 改用类型导入 + 回调注入（ARCH-2 模式，由应用装配点 main.ts 注入）
import type { ToastOptions } from '@/composables/useToast';
import {
  createAudioNodes,
  connectEffectChains,
  disposeAudioNodes,
  type AudioNodes,
} from './effectChains';
import { SfxSynth } from './synth/sfxSynth';
import { BgmSynth } from './synth/bgmSynth';
import { STEP_THROTTLE_MS, PENDING_SFX_MAX_SIZE, PENDING_SFX_TTL_MS } from '@/config/audio';

/** 服务层 toast 回调（P17-028：由应用装配点 main.ts 注入，未注入时静默跳过） */
let serviceToast: ((options: ToastOptions) => void) | null = null;

/**
 * 注入服务层 toast 回调（应用装配点调用，传 null 清除）
 *
 * 注意：本函数位于 service.ts（顶部静态 import Tone.js），按 P3-141 口径不得
 * 经 @/modules/audio 入口 re-export；main.ts 在动态 import 本模块时一并调用。
 */
export function setAudioServiceToast(show: ((options: ToastOptions) => void) | null): void {
  serviceToast = show;
}

/**
 * 音频服务实现类
 *
 * 仅持有生命周期与协调状态，节点构造与合成逻辑委托给子模块。
 * 节点实例由 createAudioNodes() 创建，并共享给 SfxSynth / BgmSynth。
 */
class AudioService implements IAudioService {
  // ==================== 节点与合成器 ====================
  /**
   * 音频节点集合
   *
   * 在 init() 首次调用时通过 createAudioNodes() 创建；
   * destroy() 时通过 disposeAudioNodes() 释放并置 null，允许后续重新 init 重建。
   */
  private nodes: AudioNodes | null = null;

  /** SFX 合成器（playSfx 委托对象） */
  private sfxSynth: SfxSynth | null = null;

  /** BGM 合成器（setBgmScene/stopBgm 委托对象） */
  private bgmSynth: BgmSynth | null = null;

  // ==================== 状态 ====================
  /** 是否已执行 init()（生命周期标志，非 AudioContext 状态） */
  private initialized = false;

  /** AudioContext 是否已通过 Tone.start() 启动 */
  private contextReady = false;

  /** 四个 Reverb 节点的脉冲响应是否已生成 */
  private reverbReady = false;

  /**
   * AudioContext 启动失败时是否已通过 toast 通知过用户
   *
   * tryResume 在每次 playSfx/setBgmScene 调用时都可能触发，
   * 若 Tone.start() 持续失败（如浏览器策略限制），
   * 仅首次失败时通过 toast 提示用户，避免反复打扰。
   * 成功后重置该标志，下次失败可再次提示。
   */
  private resumeFailedNotified = false;

  /**
   * P8-023 修复：pending 音效类型去重队列
   * P15-963 修复：由 Set 改为带时间戳的有界 Map —— key 为音效类型（保留去重语义），
   * value 为入队时间戳。AudioContext suspended（如页面后台化）期间入队的音效，
   * 在 flushPendingSfx 重放时按时间戳丢弃超过时效（PENDING_SFX_TTL_MS）的过期条目，
   * 且队列容量上限 PENDING_SFX_MAX_SIZE、超限丢弃最旧，
   * 防止回前台一次性重放最多整条队列的过期音效造成爆音与内容错序。
   */
  private pendingSfxTypes = new Map<SfxType, number>();

  /** P8-023 修复：pending BGM 场景（同一场景去重） */
  private pendingBgmScene: BgmScene | null = null;

  /**
   * P10-023 修复：tryResume 节流时间戳
   *
   * AudioContext 恒不可启动时（如浏览器策略限制），每次 playSfx 都会触发 tryResume，
   * 导致 pendingSfxTypes 无限累积。通过 5 秒节流避免频繁重试。
   */
  private lastResumeAttempt = 0;

  /** 脚步声节流时间戳（探索移动时避免每格都播放脚步声） */
  private lastStepTime = 0;

  /** 事件总线监听器记录（用于销毁时取消订阅） */
  private eventHandlers: { event: string; handler: EventCallback }[] = [];

  /** P9-085 修复：DOM 事件监听器记录（用于销毁时移除） */
  private domListeners: { event: string; handler: EventListener }[] = [];

  constructor() {
    // 构造函数中不启动音频上下文，等待用户交互
    // 节点延迟到 init() 创建，避免在未启动 AudioContext 时构造 Reverb 等节点
  }

  /**
   * 初始化音频服务
   *
   * 流程：创建节点 → 同步音量 → 绑定事件 → 监听首次交互。
   * 重复调用会直接返回（幂等）。
   *
   * P3-116 修复：音频设置由 GameStore.initialize 统一加载（在 App.vue 中先于本服务调用），
   * 本服务无需再调用 store.loadFromDb()。
   *
   * P15-960 修复：移除 store.$subscribe 订阅 — audioStore 为 setup 式，settings 仅是
   * 派生 computed、$state 近空，$subscribe 永远不会因设置变更触发。音量同步改由
   * bindEvents 中监听 AUDIO_SETTINGS_CHANGED 事件驱动（audioStore.updateSettings 发布）。
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    // 创建节点与合成器
    this.nodes = createAudioNodes();
    this.sfxSynth = new SfxSynth(this.nodes);
    this.bgmSynth = new BgmSynth(this.nodes, this.sfxSynth);

    // 按当前 store 设置同步一次音量
    this.applyVolume();

    // 绑定游戏事件（含 AUDIO_SETTINGS_CHANGED 音量同步监听）
    this.bindEvents();

    // P15-964 修复：冲刷"模块加载→init 完成"窗口内暂存的开场/场景 BGM 请求
    this.flushPreInitBgm();

    // 监听首次用户交互以启动 AudioContext
    this.listenForFirstInteraction();

    this.initialized = true;
    if (import.meta.env.DEV) {
      console.log('[AudioService] 音频服务已就绪，等待用户交互启动 AudioContext');
    }
  }

  /**
   * 冲刷模块级"待初始化开场/场景 BGM"暂存槽（P15-964 修复）
   *
   * init 完成 bindEvents 后调用：注销模块求值时注册的轻量捕获监听，
   * 关闭捕获窗口（此后由 bindEvents 常规订阅处理场景事件），
   * 并把窗口内暂存的最后一次 BGM 场景请求经 setBgmScene 应用
   * （此时 nodes 已创建但未启动 AudioContext，setBgmScene 会走 pending 队列，
   *  待首次交互 flush，语义与常规调用一致）。
   */
  private flushPreInitBgm(): void {
    // P16-R02 修复：只关窗、不注销捕获监听（监听随模块常驻，见 rearmPreInitBgmCapture 说明）
    preInitBgmCaptureActive = false;
    if (preInitBgmScene) {
      const scene = preInitBgmScene;
      preInitBgmScene = null;
      this.setBgmScene(scene);
    }
  }

  /** 监听首次用户交互事件 */
  private listenForFirstInteraction(): void {
    const resume = async () => {
      if (this.contextReady) return;

      try {
        await Tone.start();
        this.contextReady = true;

        // 生成混响脉冲响应并建立效果链（需要在 AudioContext 运行后）
        await this.ensureReverbReady();

        // P14-707 修复：首次交互启动成功后，重放未就绪期间排队的音效
        // （此前 pending 音效仅靠 playSfx 内部的 tryResume 回调重放，
        //  经此监听器启动的路径会丢失 pending）
        if (this.isReady()) {
          this.flushPendingSfx();
        }

        if (import.meta.env.DEV) {
          console.log('[AudioService] AudioContext 已启动，效果链已连接');
        }
      } catch (e) {
        console.warn('[AudioService] AudioContext 启动失败:', e);
      }
    };

    // 架构边界说明：service 层原则上不操作 DOM，但 Tone.js 要求 AudioContext.resume()
    // 必须在用户手势回调中调用（浏览器 Autoplay Policy），此处注册一次性交互监听
    // 是音频服务的必要边界例外。监听器使用 { once: true } 自动注销，无泄漏风险。
    // P15-964 修复：监听口径与 main.ts setupLazyAudioInit 统一为 pointerdown + keydown。
    // 原实现监听 click/touchstart/keydown，与 main 的 pointerdown 不一致——
    // main 的首次 pointerdown 会触发动态 import+init，init 完成后本监听才注册，
    // 此时同一次手势的 click 已派发完毕，导致本监听错过首次手势、需等第二次交互才启动 AudioContext。
    // 统一为 pointerdown 后两处响应同一交互，最大化首交互启动成功率。
    const events = ['pointerdown', 'keydown'] as const;
    for (const event of events) {
      // P9-085 修复：记录 DOM 监听器，destroy 时移除未触发的监听器
      this.domListeners.push({ event, handler: resume as EventListener });
      document.addEventListener(event, resume, { once: true });
    }
  }

  /** 尝试恢复 AudioContext（首次失败时通过 toast 提示用户） */
  private async tryResume(): Promise<void> {
    if (this.contextReady) return;

    try {
      await Tone.start();
      this.contextReady = true;
      // 重置通知标志：成功后下次失败可再次提示用户
      this.resumeFailedNotified = false;
      await this.ensureReverbReady();
    } catch (e) {
      console.warn('[AudioService] AudioContext 启动失败（可能需用户先与页面交互）:', e);
      // 首次失败时通过 toast 提示用户交互后才能播放音效，避免反复打扰
      if (!this.resumeFailedNotified) {
        this.resumeFailedNotified = true;
        try {
          serviceToast?.({
            message: '音效未能启动，请点击页面以启用音频',
            type: 'warning',
            duration: 3000,
          });
        } catch (toastErr) {
          // toast 回调抛错时不影响音频服务主流程
          console.warn('[AudioService] Toast 提示失败:', toastErr);
        }
      }
    }
  }

  /**
   * 重放未就绪期间排队的音效（P14-707 修复）
   *
   * AudioContext 就绪后调用：将 pendingSfxTypes 中排队的音效逐一经 sfxSynth 播放后清空。
   * 由首次交互启动成功路径与 playSfx 的 tryResume 成功回调共同调用；两者都以播放后清空
   * 收敛，故先后顺序不会造成重复播放。BGM 场景（pendingBgmScene）由 setBgmScene 的就绪回调
   * 独立重放，不在本方法范围内。
   *
   * P15-963 修复：先快照再清空，按队列（插入）顺序重放，并丢弃入队时间超过
   * PENDING_SFX_TTL_MS 的过期条目 —— 依据：回前台时入队已超过 2 秒的音效
   * 已与实际画面脱节，重放无意义且会造成爆音与内容错序。
   */
  private flushPendingSfx(): void {
    if (this.pendingSfxTypes.size === 0) return;
    const now = Date.now();
    const entries = [...this.pendingSfxTypes];
    this.pendingSfxTypes.clear();
    for (const [type, queuedAt] of entries) {
      // P15-963：过期条目静默丢弃，不再重放
      if (now - queuedAt > PENDING_SFX_TTL_MS) continue;
      this.sfxSynth?.playSfx(type);
    }
  }

  /** 生成混响脉冲响应并建立效果链（需在 AudioContext 运行后调用） */
  // P14-702 修复：in-flight Promise 去重，防止并发调用重复 connectEffectChains
  private reverbReadyPromise: Promise<void> | null = null;

  private async ensureReverbReady(): Promise<void> {
    if (this.reverbReady || !this.nodes) return;
    if (this.reverbReadyPromise) return this.reverbReadyPromise;
    this.reverbReadyPromise = this.doEnsureReverbReady();
    return this.reverbReadyPromise;
  }

  private async doEnsureReverbReady(): Promise<void> {
    if (!this.nodes) return;
    try {
      await Promise.all([
        this.nodes.sfxReverb.generate(),
        this.nodes.cathedralReverb.generate(),
        this.nodes.combatReverb.generate(),
        this.nodes.bgmReverb.generate(),
      ]);
      this.reverbReady = true;
      connectEffectChains(this.nodes);
    } finally {
      this.reverbReadyPromise = null;
    }
  }

  /** 检查音频服务是否已初始化并可用 */
  isReady(): boolean {
    return (
      this.initialized &&
      this.contextReady &&
      this.reverbReady &&
      Tone.getContext().state === 'running'
    );
  }

  // ==================== 音量控制 ====================

  /**
   * 应用音量设置到各通道
   *
   * P15-960：由 init 初始同步与 AUDIO_SETTINGS_CHANGED 事件共同调用，
   * 公开以支持测试断言及未来设置重载场景（始终从 store 读取最新设置）。
   */
  applyVolume(): void {
    if (!this.nodes || !this.bgmSynth) return;
    const store = useAudioStore();

    // 主音量：用户线性音量 dB（20·log10(v)，v=0 时固定 -80dB）叠加限幅余量 MASTER_HEADROOM_DB
    // P15-965 修复：原注释"映射到 -30..0 dB"与实现（20·log10）不符；且此前直接以用户 dB 覆写
    // createAudioNodes 预留的 -6dB 余量。现改为相加，余量与用户音量在最终值并存。
    const masterDb = MASTER_HEADROOM_DB + this.dbFromLinear(store.settings.masterVolume);
    this.nodes.masterVolume.volume.value = masterDb;

    // P7-024 修复：使用 effectiveBgmVolume/effectiveSfxVolume（含 muted 标志）做 dB 计算
    // BGM 通道额外衰减（委托 BgmSynth）
    const bgmDb = this.dbFromLinear(store.effectiveBgmVolume);
    this.bgmSynth.applyBgmVolume(bgmDb);

    // SFX 各通道（muted 时 effectiveSfxVolume=0，dB=-Infinity 静音）
    const sfxDb = this.dbFromLinear(store.effectiveSfxVolume);
    this.nodes.magicChannel.volume.value = sfxDb;
    this.nodes.combatChannel.volume.value = sfxDb;
    this.nodes.uiChannel.volume.value = sfxDb;
    this.nodes.explorationChannel.volume.value = sfxDb;
    this.nodes.characterChannel.volume.value = sfxDb;
    this.nodes.standardChannel.volume.value = sfxDb;

    // BGM 静音时停止振荡器；非静音且已有场景时启动振荡器
    if (store.effectiveBgmVolume === 0) {
      this.bgmSynth.stopBgmOscillator();
    } else if (this.bgmSynth.getCurrentScene() && !this.bgmSynth.isBgmOscRunning()) {
      // P12-016 修复：传入当前场景对应的振荡器频率，而非使用默认值 37
      const sceneFreq = this.getSceneOscillatorFreq(this.bgmSynth.getCurrentScene());
      this.bgmSynth.startBgmOscillator(sceneFreq);
    }
  }

  /** 线性值（0-1）转 dB */
  private dbFromLinear(value: number): number {
    if (value <= 0) return -80; // P10-022 修复：固定最小 dB，避免 -Infinity 传给 Tone.js 导致异常
    return 20 * Math.log10(value);
  }

  /** P12-016 修复：获取场景对应的 BGM 振荡器频率（与 bgmSynth 各场景实现中的频率一致） */
  private getSceneOscillatorFreq(scene: string | null): number {
    switch (scene) {
      case 'main_menu': return 36;
      case 'exploration': return 37;
      case 'combat': return 33;
      case 'shop': return 44;
      case 'victory': return 37;
      case 'defeat': return 33;
      default: return 37;
    }
  }

  // ==================== 公共 API ====================

  /** 播放指定音效（未就绪时入队并尝试启动 AudioContext） */
  playSfx(type: SfxType): void {
    if (this.isReady()) {
      this.sfxSynth?.playSfx(type);
      return;
    }
    // P14-707 修复：未就绪时"先入队再判节流"——节流窗口内的音效不再被静默丢弃，
    // 而是保留在 pendingSfxTypes，待任一就绪路径经 flushPendingSfx 重放。
    // P8-023 修复：用 pendingSfxTypes 去重，防止就绪后多次重放同一音效
    if (this.pendingSfxTypes.has(type)) return;
    // P15-963：容量上限控制 —— 队列已满时丢弃最旧的入队条目
    //（Map 迭代顺序即插入顺序，keys().next() 即最早入队类型），
    // 并记录本次入队时间戳供 flushPendingSfx 做时效过滤
    if (this.pendingSfxTypes.size >= PENDING_SFX_MAX_SIZE) {
      const oldest = this.pendingSfxTypes.keys().next();
      if (!oldest.done) this.pendingSfxTypes.delete(oldest.value);
    }
    this.pendingSfxTypes.set(type, Date.now());
    // P10-023 修复：节流 tryResume 调用，AudioContext 恒不可启动时避免频繁重试。
    // 节流仅决定是否触发本次重试，不再决定音效是否入队（入队已完成）
    if (Date.now() - this.lastResumeAttempt < 5000) return;
    this.lastResumeAttempt = Date.now();
    // P7-025 修复：tryResume 后若 context 就绪则重放排队的音效，避免首次手势音效被吞
    this.tryResume().then(() => {
      if (this.isReady()) {
        this.flushPendingSfx();
      }
    });
  }

  /** 切换 BGM 场景（未就绪时调用 tryResume 尝试启动 AudioContext） */
  setBgmScene(scene: BgmScene): void {
    if (!this.isReady()) {
      // P8-023 修复：同一场景 pending 去重，防止 contextReady 后多次重放
      if (this.pendingBgmScene === scene) return;
      this.pendingBgmScene = scene;
      // P7-025 修复：tryResume 后若 context 就绪则重放本次请求
      this.tryResume().then(() => {
        // P16-R01 修复：只应用"仍是当前 pending"的场景。
        // 原回调无条件把 pendingBgmScene 置 null 并应用自身闭包里的 scene：
        // 未就绪期间连切两次场景（A→B）会产生两个在途回调，先完成的那个会把
        // pending 抹成 null 并应用旧场景 A；若两个 tryResume 的完成顺序与入队
        // 顺序相反（一个走 in-flight 复用、一个走新发起的 resume 时即可能），
        // 最终停在旧场景 A，B 的场景请求被静默丢弃。
        // 现：已被更新请求取代则让位给该次回调；自己已被应用过则不重复应用。
        if (this.pendingBgmScene !== scene) return;
        this.pendingBgmScene = null;
        if (this.isReady()) {
          this.bgmSynth?.setBgmScene(scene);
        }
      });
      return;
    }
    this.bgmSynth?.setBgmScene(scene);
  }

  /** 停止 BGM 播放并清理资源 */
  stopBgm(): void {
    this.bgmSynth?.stopBgm();
  }

  /** 从 store 获取当前设置快照 */
  getSettings(): AudioSettings {
    return { ...useAudioStore().settings };
  }

  /**
   * 更新设置（自动持久化由 store 负责）
   *
   * P3-116 修复：store.updateSettings 已改为 async（委托 GameStore 持久化）。
   * 本方法保持 void 返回值以兼容 IAudioService 接口，内部以 fire-and-forget
   * 方式调用，持久化失败由 GameStore 内部 errorReporter 兜底。
   */
  updateSettings(settings: Partial<AudioSettings>): void {
    useAudioStore().updateSettings(settings).catch(err => {
      console.error('[AudioService] updateSettings 持久化失败:', err);
    });
  }

  // ==================== 事件绑定 ====================

  /** 绑定游戏事件到音效与 BGM 切换 */
  private bindEvents(): void {
    // 辅助方法：注册事件并记录，以便销毁时取消订阅
    const onEvent = <K extends keyof GameEventPayloadMap>(
      event: K,
      handler: (data: GameEventPayloadMap[K]) => void,
    ) => {
      eventBus.on(event, handler);
      // P10-045：类型断言设计取舍 — handler 的泛型签名 (GameEventPayloadMap[K]) => void
      // 被擦除为统一的 EventCallback 以便存入 eventHandlers 数组。运行时行为正确
      // （eventBus.on/off 按 event 名分发，handler 闭包捕获了正确的 payload 类型），
      // 此处类型安全弱化是有意设计以简化泛型约束，避免为每个事件类型维护独立数组。
      this.eventHandlers.push({ event, handler: handler as EventCallback });
    };

    // -- 战斗事件 --
    onEvent(GameEvents.COMBAT_START, () => {
      this.playSfx('combat_start');
      this.setBgmScene('combat');
    });

    onEvent(GameEvents.COMBAT_END, (data) => {
      switch (data.result) {
        case 'victory':
          this.playSfx('combat_victory');
          this.setBgmScene('victory');
          break;
        case 'defeat':
          this.playSfx('combat_defeat');
          this.setBgmScene('defeat');
          break;
        default:
          this.playSfx('combat_flee');
          this.setBgmScene('exploration');
          break;
      }
    });

    onEvent(GameEvents.COMBAT_DEAL_DAMAGE, (data) => {
      if (data.damageType === 'magic') {
        this.playSfx('magic_damage');
      } else if (data.actorType === 'player') {
        this.playSfx('attack_hit');
      } else if (data.actorType === 'enemy') {
        this.playSfx('enemy_hurt');
      } else {
        this.playSfx('physical_damage');
      }
    });

    onEvent(GameEvents.COMBAT_CAST_HEAL, (data) => {
      this.playSfx(data.healType === 'mana' ? 'mana_restore' : 'health_restore');
    });

    onEvent(GameEvents.COMBAT_CRITICAL_HIT, () => {
      this.playSfx('attack_crit');
    });

    onEvent(GameEvents.COMBAT_DODGE, () => {
      this.playSfx('attack_miss');
    });

    // -- 角色事件 --
    onEvent(GameEvents.CHARACTER_LEVEL_UP, () => {
      this.playSfx('level_up');
    });

    onEvent(GameEvents.CHARACTER_DEATH, () => {
      this.playSfx('death');
    });

    onEvent(GameEvents.CHARACTER_RESURRECTED, () => {
      this.playSfx('resurrect');
    });

    // -- 探索事件 --
    onEvent(GameEvents.EXPLORATION_CELL_EXPLORED, () => {
      const now = Date.now();
      if (now - this.lastStepTime < STEP_THROTTLE_MS) return;
      this.lastStepTime = now;
      this.playSfx('step');
    });

    onEvent(GameEvents.EXPLORATION_ITEM_FOUND, () => {
      this.playSfx('item_pickup');
    });

    onEvent(GameEvents.EXPLORATION_TRAP_TRIGGERED, () => {
      this.playSfx('trap_trigger');
    });

    onEvent(GameEvents.EXPLORATION_BATTLE_TRIGGERED, () => {
      this.setBgmScene('combat');
    });

    onEvent(GameEvents.ZONE_ENTERED, () => {
      this.playSfx('door_open');
    });

    onEvent(GameEvents.EXPLORATION_CAMP_USED, () => {
      this.playSfx('camp_rest');
    });

    onEvent(GameEvents.EXPLORATION_RANDOM_EVENT, () => {
      this.playSfx('random_event');
    });

    // -- 商店事件 --
    onEvent(GameEvents.SHOP_OPENED, () => {
      this.playSfx('shop_open');
      this.setBgmScene('shop');
    });

    onEvent(GameEvents.SHOP_TRANSACTION, (data) => {
      // P15-961 修复：按交易方向分流播放，出售不再误播购买音。
      // 载荷类型无 action 字段：购买路径 emit 携带 totalPrice，出售路径 emit 携带 sellPrice
      // （见 shop/store.ts 的 buyItem / sellItem），故以 sellPrice 是否存在判型。
      this.playSfx(data.sellPrice !== undefined ? 'shop_sell' : 'shop_buy');
    });

    onEvent(GameEvents.SHOP_CLOSED, () => {
      this.setBgmScene('exploration');
    });

    // -- 任务事件 --
    onEvent(GameEvents.QUEST_ACCEPTED, () => {
      this.playSfx('quest_accept');
    });

    onEvent(GameEvents.QUEST_COMPLETED, () => {
      this.playSfx('quest_complete');
    });

    onEvent(GameEvents.QUEST_REWARDED, () => {
      this.playSfx('quest_reward');
    });

    // -- 技能事件 --
    onEvent(GameEvents.SKILL_CAST, (data) => {
      // P15-961 修复：仅施法成功（success === true）时播放施法音，失败不再误播
      if (data.success === true) {
        this.playSfx('spell_cast');
      }
    });

    onEvent(GameEvents.SKILL_LEARNED, () => {
      this.playSfx('level_up');
    });

    // -- 探索开始/结束时控制 BGM --
    onEvent(GameEvents.EXPLORATION_START, () => {
      this.setBgmScene('exploration');
    });

    onEvent(GameEvents.EXPLORATION_END, () => {
      this.stopBgm();
    });

    // -- 音频设置变更（P15-960 修复）--
    // audioStore.updateSettings 在 gameSettings 写入后发布本事件，
    // 立即从 store 读取最新设置应用音量，无需刷新页面即可生效
    onEvent(GameEvents.AUDIO_SETTINGS_CHANGED, () => {
      this.applyVolume();
    });

    // -- UI 面板事件 --
    onEvent(GameEvents.UI_PANEL_OPENED, () => {
      this.playSfx('ui_open');
    });

    onEvent(GameEvents.UI_PANEL_CLOSED, () => {
      this.playSfx('ui_close');
    });

    onEvent(GameEvents.UI_CLICK, () => {
      this.playSfx('ui_click');
    });

    // -- 确认/取消事件 --
    onEvent(GameEvents.CONFIRM_CONFIRMED, () => {
      this.playSfx('confirm');
    });

    onEvent(GameEvents.CONFIRM_CANCELED, () => {
      this.playSfx('cancel');
    });

    // -- 物品丢弃事件 --
    onEvent(GameEvents.ITEM_DROPPED, () => {
      this.playSfx('item_drop');
    });

    // -- 角色创建事件 --
    onEvent(GameEvents.CHARACTER_CREATED, () => {
      this.playSfx('character_create');
    });

    // -- 跳过回合事件 --
    onEvent(GameEvents.COMBAT_SKIP_TURN, () => {
      this.playSfx('combat_skip');
    });

    // -- 存档事件 --
    onEvent(GameEvents.DATA_EXPORTED, () => {
      this.playSfx('data_export');
    });

    onEvent(GameEvents.DATA_IMPORTED, () => {
      this.playSfx('data_import');
    });

    // -- 退出事件 --
    onEvent(GameEvents.CHARACTER_LOGOUT, () => {
      this.playSfx('exit_menu');
      this.setBgmScene('main_menu');
    });
  }

  // ==================== 销毁 ====================

  /** 销毁音频服务，清理所有资源和事件订阅 */
  destroy(): void {
    // 1. 停止 BGM 并清理 BGM 资源（Pattern/Loop/振荡器/LFO/定时器）
    this.bgmSynth?.dispose();

    // 2. 取消所有事件总线监听（含 P15-960 的 AUDIO_SETTINGS_CHANGED 音量同步监听）
    // P10-045：event 存储为 string，此处断言回 keyof GameEventPayloadMap 以满足
    // eventBus.off 的类型签名。运行时按字符串名匹配，类型断言不影响分发行为。
    for (const { event, handler } of this.eventHandlers) {
      eventBus.off(event as keyof GameEventPayloadMap, handler as (data: unknown) => void);
    }
    this.eventHandlers = [];

    // P9-085 修复：移除未触发的 DOM 事件监听器
    for (const { event, handler } of this.domListeners) {
      document.removeEventListener(event, handler);
    }
    this.domListeners = [];

    // 3. 释放 SFX 调度状态
    this.sfxSynth?.dispose();

    // 4. dispose 所有 Tone.js 节点（HMR/重复 init 时避免泄漏）
    if (this.nodes) {
      disposeAudioNodes(this.nodes);
      this.nodes = null;
    }

    this.sfxSynth = null;
    this.bgmSynth = null;

    // 5. 重置初始化标志，允许 destroy 后重新 init 重建节点
    // （否则 init() 会因 initialized === true 直接 return，
    //  后续 playSfx 调用已 dispose 节点会抛异常）
    this.initialized = false;
    this.contextReady = false;
    this.reverbReady = false;
    this.resumeFailedNotified = false;
    // P8-023 修复：清理 pending 状态
    this.pendingSfxTypes.clear();
    this.pendingBgmScene = null;
    // P10-023 修复：重置节流时间戳，允许 destroy 后重新尝试 tryResume
    this.lastResumeAttempt = 0;
    this.lastStepTime = 0;

    // P16-R02 修复：重新武装模块级 BGM 捕获窗口。
    // destroy 后 init 可被再次调用（见上方 initialized 重置），
    // 而捕获窗口在首次 flushPreInitBgm 时已关闭并注销监听，
    // 不重武装则二次 init 的「模块已加载 → init 完成」窗口内
    // 开场/场景 BGM 事件会再次被静默丢弃。
    rearmPreInitBgmCapture();
  }
}

/**
 * P15-964 修复：模块级"待初始化开场/场景 BGM"暂存槽
 *
 * 背景：音频模块经 main.ts setupLazyAudioInit 在首次交互时才动态 import，
 * 且 import 完成后才调用 init()。bindEvents 内的事件→setBgmScene 订阅仅在 init 后才生效，
 * 于是"模块已加载、init 尚未执行/尚未 bindEvents"这一窗口内 emit 的开场/场景类 BGM 事件
 * 会被静默丢弃（首屏进入探索/主菜单等场景的 BGM 永久丢失）。
 *
 * 方案：模块求值时（import 完成即执行）在 eventBus 上注册一组轻量捕获监听，
 * 记录窗口内最后一次请求的 BGM 场景（BGM 场景是状态量，后到覆盖先到，
 * 单槽去重天然有界、无积压风险），init 完成后冲刷（见 AudioService.flushPreInitBgm）。
 * 音效类（离散事件）不在此捕获范围——按最小方案仅覆盖开场/场景 BGM。
 *
 * 已知边界：受懒加载设计限制，模块被 import 之前（首次交互之前）emit 的事件本模块尚未加载、
 * 无法捕获；本队列只覆盖"模块已加载→init 完成"窗口。配合 listenForFirstInteraction 与
 * main.ts 统一 pointerdown 口径，最大化首交互启动成功率。
 */
let preInitBgmScene: BgmScene | null = null;
/**
 * 捕获窗口是否激活：init 冲刷后置 false（改由 bindEvents 常规订阅处理），
 * destroy 时经 rearmPreInitBgmCapture 重新置 true，覆盖二次 init 的同类窗口。
 */
let preInitBgmCaptureActive = true;
/** 开场/场景类 BGM 事件 → 目标场景映射（与 bindEvents 内 setBgmScene 场景保持一致） */
const PRE_INIT_BGM_SCENE_EVENTS: Array<[keyof GameEventPayloadMap, BgmScene]> = [
  [GameEvents.EXPLORATION_START, 'exploration'],
  [GameEvents.COMBAT_START, 'combat'],
  [GameEvents.SHOP_OPENED, 'shop'],
  [GameEvents.CHARACTER_LOGOUT, 'main_menu'],
];
for (const [event, scene] of PRE_INIT_BGM_SCENE_EVENTS) {
  const handler: EventCallback = () => {
    // 关窗（flushPreInitBgm / destroy 之外）后仅做一次布尔判断即返回，不产生副作用；
    // 监听本身随模块常驻，避免"注销—重注册" churn 与漏注册窗口（见 P16-R02 修复说明）。
    if (preInitBgmCaptureActive) preInitBgmScene = scene;
  };
  // 修复 TS2345：同 flushPreInitBgm，EventCallback 对泛型载荷逆变兼容，无需 never 断言
  eventBus.on(event, handler);
}

/**
 * P16-R02 修复：重新开启模块级 BGM 捕获窗口（供 destroy 调用）。
 *
 * 原实现在 flushPreInitBgm 里把 preInitBgmCaptureActive 置 false 并注销捕获监听，
 * 之后 destroy() → init() 的二次生命周期内既不重激活也不重注册，
 * 「模块已加载 → init 完成」窗口重新变成静默丢弃（正是本机制要覆盖的场景）。
 *
 * 现方案：捕获监听只随模块求值注册一次、永不注销（4 个轻量监听，关窗后仅剩一次
 * 布尔判断），窗口的开/关完全由本函数与 flushPreInitBgm 通过标志位控制。
 * 这样 destroy 能可靠重开窗口，且 eventBus 上的注册数恒定，
 * 不破坏"destroy 注销数 == 注册数"的防泄漏约定。
 */
function rearmPreInitBgmCapture(): void {
  preInitBgmScene = null;
  preInitBgmCaptureActive = true;
}

/** 音频服务单例 */
export const audioService = new AudioService();

// P4-023 修复：HMR 时销毁旧实例，避免 document 事件监听器残留
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    audioService.destroy();
  });
}
