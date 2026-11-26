/**
 * @fileoverview 联机 TURN 中继配置的本地读写（联机面板「高级」区）
 * @description 公网对称 NAT 打洞失败时，玩家需要自建 TURN 并把地址 / 用户名 / 凭据填进
 *              联机面板。本文件只做三件事：本地持久化、把它喂给 `useNetRoomStore`、
 *              给出可读的校验反馈，**不含任何部署逻辑**（设计稿 2.1：静态部署红线，
 *              TURN 服务器由玩家自行架设与运维）。
 *
 *              为什么放在 composables 而非 `net` 模块内：`net` 模块不碰浏览器存储
 *              （单元测试零副作用，见 code_rule 第五章），而「配置存哪」属于界面层策略。
 */
import { computed, reactive, type ComputedRef } from 'vue';
import { NET_DEFAULT_STUN, useNetRoomStore, type NetTurnConfig } from '@/modules/net';

/** 本地存储键（与 `wow_dnd_error_log` 同一命名前缀） */
const STORAGE_KEY = 'wow_dnd_net_ice';

/** 面板上可编辑的中继配置形态（地址列表 + 可选的 STUN 覆盖） */
export interface NetTurnForm {
  /** STUN 地址列表，逗号 / 换行分隔；留空回落默认 STUN */
  stuns: string;
  /** TURN 地址列表，逗号 / 换行分隔；留空表示不用中继 */
  urls: string;
  username: string;
  credential: string;
}

/** 落盘形态 */
interface NetIceStorage {
  stuns: string[];
  turn: NetTurnConfig | null;
}

/** 按逗号 / 换行切分并去掉空项（粘贴多行候选时也能用） */
function splitList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map(item => item.trim())
    .filter(item => item.length > 0);
}

/** 读取本地配置（存储不可用 / 内容损坏时按「未配置」处理，绝不让面板打不开） */
export function readNetIceStorage(): NetIceStorage {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { stuns: [], turn: null };
    const parsed = JSON.parse(raw) as Partial<NetIceStorage> | null;
    if (!parsed || typeof parsed !== 'object') return { stuns: [], turn: null };
    const turn = parsed.turn;
    return {
      stuns: Array.isArray(parsed.stuns) ? parsed.stuns.filter((item): item is string => typeof item === 'string') : [],
      turn:
        turn && typeof turn.urls === 'string'
          ? { urls: turn.urls, username: turn.username ?? '', credential: turn.credential ?? '' }
          : null
    };
  } catch {
    return { stuns: [], turn: null };
  }
}

/** 写入本地配置（隐私模式 / 配额满时静默失败：中继配置丢了可以再填，不能崩在保存上） */
function writeNetIceStorage(value: NetIceStorage): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // 忽略：下一次建房仍会从面板当前输入取用
  }
}

/** 联机中继配置句柄 */
export interface NetTurnConfigHandle {
  /** 面板输入（双向绑定） */
  form: NetTurnForm;
  /** 是否已配置生效中的 TURN 中继 */
  hasTurn: ComputedRef<boolean>;
  /** 生效中的 STUN 列表（含默认回落） */
  activeStuns: ComputedRef<string[]>;
  /** 从本地存储载入面板输入，并把配置应用到房间 Store（未建房时调用） */
  restore(): void;
  /** 保存并应用；返回中文错误文案，`null` 表示成功 */
  save(): string | null;
  /** 清除 TURN 中继（保留 STUN 设置）并应用 */
  clearTurn(): void;
}

/**
 * 创建联机中继配置句柄
 *
 * 口径：`roomStore.setTurn` 只在**未入房**时生效（链路参数在建房时冻结），
 * 因此面板只在 `!room.isActive` 时提供这些输入。
 */
export function useNetTurnConfig(): NetTurnConfigHandle {
  const room = useNetRoomStore();
  const stored = readNetIceStorage();

  const form = reactive<NetTurnForm>({
    stuns: stored.stuns.join('\n'),
    urls: stored.turn?.urls ?? '',
    username: stored.turn?.username ?? '',
    credential: stored.turn?.credential ?? ''
  });

  const activeStuns = computed(() => {
    const list = splitList(form.stuns);
    return list.length > 0 ? list : [NET_DEFAULT_STUN];
  });

  const hasTurn = computed(() => splitList(form.urls).length > 0);

  /** 把当前输入应用到房间 Store（建房 / 加房时读取的就是这两项） */
  function apply(): void {
    room.setIceServers(activeStuns.value);
    const urls = splitList(form.urls);
    room.setTurn(urls.length > 0 ? { urls: urls.join(','), username: form.username.trim(), credential: form.credential } : null);
  }

  function restore(): void {
    const latest = readNetIceStorage();
    form.stuns = latest.stuns.join('\n');
    form.urls = latest.turn?.urls ?? '';
    form.username = latest.turn?.username ?? '';
    form.credential = latest.turn?.credential ?? '';
    apply();
  }

  function save(): string | null {
    const urls = splitList(form.urls);
    // 只校验 scheme：匿名 TURN（不配用户名/凭据）是合法部署，交回浏览器判失败即可
    if (urls.some(item => !item.startsWith('turn'))) return 'TURN 地址需以 turn: 开头，例如 turn:turn.example.org:3478';
    writeNetIceStorage({
      stuns: activeStuns.value,
      turn: urls.length > 0 ? { urls: urls.join(','), username: form.username.trim(), credential: form.credential } : null
    });
    apply();
    return null;
  }

  function clearTurn(): void {
    form.urls = '';
    form.username = '';
    form.credential = '';
    writeNetIceStorage({ stuns: activeStuns.value, turn: null });
    apply();
  }

  return { form, hasTurn, activeStuns, restore, save, clearTurn };
}
