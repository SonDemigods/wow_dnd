/**
 * @fileoverview 游戏全局状态模块类型定义
 * @description 定义 GameStore 持有的全局状态类型。
 *   GameSettings 收敛原 GameStateStorage.settings（未使用）与 audio_settings 键的音频设置，
 *   统一作为 GameStore 的 gameSettings 字段持久化到 runtime_gameState 表。
 * @module game
 */

/**
 * 渲染模式（3D 化改造 D0）
 *
 * - `auto`：按设备 WebGL2 能力自动决定（支持则 3D，不支持则 2D）
 * - `2d`：强制走原有 CSS 等距渲染路径（低端设备降级 / 人工对比基准）
 * - `3d`：强制走实时 3D 场景（即使探测失败也尝试，失败时由场景组件自行回落）
 *
 * 口径：任何档位下玩法数值路径完全同一，本字段只影响表现层。
 */
export type RenderMode = 'auto' | '2d' | '3d';

/**
 * 渲染画质档位（3D 化改造 D0）
 *
 * 决定 dpr 上限、是否投影、雾密度与实例化密度；`low` 档用于集成显卡与移动端。
 */
export type RenderQuality = 'high' | 'medium' | 'low';

/**
 * 游戏设置（含音频设置）
 *
 * 合并原 `GameStateStorage.settings`（soundEnabled/musicEnabled/autoSave/difficulty，
 * 历史上未实际使用）与 `audio_settings` 键的 AudioSettings。
 * 迁移后：
 * - 音频相关字段（masterVolume/sfxVolume/bgmVolume/muted/sfxEnabled/bgmEnabled）来自原 audio_settings
 * - autoSave/difficulty 保留为可选字段，供未来功能使用
 * - soundEnabled/musicEnabled 废弃（已被 sfxEnabled/bgmEnabled 替代），迁移时不写入
 */
export interface GameSettings {
  // 音频设置（原 audio_settings 键）
  masterVolume: number;
  sfxVolume: number;
  bgmVolume: number;
  muted: boolean;
  sfxEnabled: boolean;
  bgmEnabled: boolean;
  // 游戏设置（原 GameStateStorage.settings，保留供未来使用）
  autoSave?: boolean;
  difficulty?: string;
  // 渲染档位（3D 化改造 D0）：缺省等价 'auto' / 'medium'，旧存档无需迁移
  renderMode?: RenderMode;
  renderQuality?: RenderQuality;
}

/**
 * GameStore 运行时状态结构
 *
 * 对应 runtime_gameState 表 id='gameState' 的记录，
 * 但 gameSettings 字段合并了原 audio_settings 键的数据。
 */
export interface GameRuntimeState {
  currentCharacterId: string | null;
  currentShopId: string | null;
  lastPlayedAt: string;
  initializedAt: string;
  gameSettings: GameSettings;
}

/**
 * 默认游戏设置
 *
 * 音频默认值与原 DEFAULT_AUDIO_SETTINGS 保持一致，确保迁移前后行为一致。
 */
export const DEFAULT_GAME_SETTINGS: GameSettings = {
  masterVolume: 0.7,
  sfxVolume: 0.8,
  bgmVolume: 0.5,
  muted: false,
  sfxEnabled: true,
  bgmEnabled: true,
  autoSave: true,
  difficulty: 'normal',
  renderMode: 'auto',
  renderQuality: 'medium',
};
