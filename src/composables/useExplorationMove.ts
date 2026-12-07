/**
 * @fileoverview 探索移动意图（2D / 3D 共用的唯一入口）
 * @description 3D 化改造 D1：点击格子后"该不该动、往哪动"的判定原先只长在 `ExplorationView.vue` 里。
 *   3D 场景必须复用同一入口，否则两条渲染路径会各自演化出不同的封印门禁与联机分支
 *   —— 那正是设计稿验收标准 1（"2D/3D 两档跑同一剧本逐字节一致"）最容易破的地方。
 *
 *   本组合式只做两件事：封印门禁提示 + 把移动意图交给 Store（联机副本内改走房主运行时）。
 *   不改任何业务状态，也不新增事件。
 * @module composables/useExplorationMove
 */

import { useExplorationStore, type ExplorationCell } from '@/modules/exploration';
import { getActiveNetGridHostRuntime } from '@/modules/net';
import { useToast } from '@/composables/useToast';
import { COMMON_ICONS } from '@/config/icons';

/** Boss 格是否仍处于封印状态（解锁前点击只提示、不触发战斗） */
export function isCellBossSealed(cell: ExplorationCell, bossSealBroken: boolean): boolean {
  return cell.type === 'boss' && cell.sealed === true && !bossSealBroken;
}

/** 移动意图结果（供调用方决定是否播拾取音效 / 高亮） */
export type MoveOutcome = 'moved' | 'blocked-by-seal' | 'failed';

/** 探索移动句柄 */
export interface ExplorationMoveHandle {
  /** 点击格子：封印门禁 → 移动（联机副本内走房主统一入口） */
  moveTo(cell: ExplorationCell): Promise<MoveOutcome>;
  /** 封印门禁判定（UI 侧也用来决定画锁还是画门） */
  isBossSealed(cell: ExplorationCell): boolean;
}

/** 创建探索移动句柄 */
export function useExplorationMove(): ExplorationMoveHandle {
  const explorationStore = useExplorationStore();
  const toast = useToast();

  function isBossSealed(cell: ExplorationCell): boolean {
    return isCellBossSealed(cell, explorationStore.bossSealBroken);
  }

  async function moveTo(cell: ExplorationCell): Promise<MoveOutcome> {
    if (isBossSealed(cell)) {
      toast.show({
        message: '封印尚未解除，继续探索以解锁 Boss 挑战',
        type: 'warning',
        icon: COMMON_ICONS.padlock,
        duration: 2500,
      });
      return 'blocked-by-seal';
    }
    try {
      // 联机副本内改走房主侧运行时（同一套 movePlayer 校验，额外把本格收益按在场人数均分给队友）；
      // 未建房时该入口为空，行为与单机完全一致。
      const hostGrid = getActiveNetGridHostRuntime();
      if (hostGrid) await hostGrid.moveAsHost(cell.x, cell.y);
      else await explorationStore.movePlayer(cell.x, cell.y);
      return 'moved';
    } catch (err) {
      console.error('[useExplorationMove] moveTo 失败:', err);
      toast.show({ message: '移动失败，请重试', type: 'danger' });
      return 'failed';
    }
  }

  return { moveTo, isBossSealed };
}
