/**
 * @fileoverview 音频系统配置常量
 * @description 集中管理音频系统的可调参数，避免魔法数字散落在源码中
 */

/** SFX 力度随机抖动幅度（±百分比，0.05 = ±5%） */
export const SFX_VELOCITY_JITTER = 0.05;

/** SFX 同类型节流间隔（毫秒，同一 SfxType 在此间隔内只播放一次） */
export const SFX_TYPE_THROTTLE_MS = 80;

/** 脚步声节流间隔（毫秒，探索移动时脚步声的最小间隔） */
export const STEP_THROTTLE_MS = 200;

/** BGM 场景切换交叉淡变时间（秒） */
export const BGM_CROSSFADE_SEC = 0.6;

/**
 * P15-963 修复：未就绪期间 pending 音效队列容量上限（种）
 *
 * 后台化导致 AudioContext suspended 期间，playSfx 全部入队；
 * 超限丢弃最旧条目，防止回前台一次性重放整条过期队列造成爆音与内容错序。
 */
export const PENDING_SFX_MAX_SIZE = 8;

/**
 * P15-963 修复：pending 音效重放时效上限（毫秒）
 *
 * 时效取 2000ms 的依据：回前台时入队已超过 2 秒的音效
 * 已与实际画面脱节，重放无意义且造成音爆与错序，直接丢弃。
 */
export const PENDING_SFX_TTL_MS = 2000;
