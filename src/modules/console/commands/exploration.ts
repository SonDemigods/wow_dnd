/**
 * @fileoverview 探索类控制台命令（exploration category）
 * @description 包含探索状态与传送命令：
 *   resetExplore - 重置当前区域的探索状态
 *   goto        - 传送到指定地点
 *   revealAll   - 揭示当前探索区域的所有格子
 * @module console/commands/exploration
 */
import { useExplorationStore } from '@/modules/exploration';
import { useMapStore } from '@/modules/map';
import { useCharacterStore } from '@/modules/character';
import { db } from '@/modules/data';
import { registerCommand, logTag, STYLE } from '../framework';
import { errorReporter } from '@/utils/errorReport';

/**
 * 重置探索
 *
 * 重置当前区域的探索状态，所有已揭示的格子恢复为未探索。
 *
 * @see useExplorationStore().reset
 */
registerCommand({
  name: 'resetExplore',
  category: 'exploration',
  description: '重置当前区域的探索状态',
  usage: 'resetExplore',
  // P16-R03 修复：reset 为 async，原同步 handler 不 await 即返回成功，
  // 落库可能未完成（fire-and-forget）
  async handler() {
    await useExplorationStore().reset();
    return { success: true, message: '探索状态已重置' };
  }
});

/**
 * 传送到指定地点
 *
 * 将角色传送到指定地点 ID，跨大陆传送。
 * 无参数时列出所有可用地点。
 *
 * P15-616 修复：补等级门槛（读当前角色等级传入 enterZone），与普通进入路径
 * （MapView/onConfirmEnter→enterZone）一致，避免低等级角色经 goto 绕过区域等级限制；
 * 失败时区分"地点不存在"与"等级不足"并给出中文提示。
 *
 * @param {string[]} args - args[0] 为地点 ID（空则列出可用列表）
 *
 * @see useMapStore().enterZone
 */
registerCommand({
  name: 'goto',
  category: 'exploration',
  description: '传送到指定地点',
  usage: 'goto <地点ID>',
  async handler(args) {
    if (args.length === 0) {
      // 从 DB 查询所有大陆，再通过 mapStore 获取各地大陆下的地点
      const mapStore = useMapStore();
      const continents = await db.config_locations.where('type').equals('continent').toArray();
      const allLocations = continents.flatMap(
        continent => mapStore.getLocationsByContinent(continent.id)
      );
      logTag('goto', '═══ 可用地点 ═══');
      for (const loc of allLocations) {
        console.log(`  %c${loc.id.padEnd(24)}%c ${loc.name}`, STYLE.label, STYLE.value);
      }
      return { success: true, message: '已在上方列出所有可用地点' };
    }

    const locationId = args[0];
    const mapStore = useMapStore();
    // P15-616：先判地点是否存在，以区分"未找到地点"与"等级不足"两种失败
    const location = mapStore.getLocationData(locationId);
    if (!location) {
      return { success: false, message: `未找到地点: ${locationId}，输入 goto 查看可用列表` };
    }

    // P15-616：读取当前角色等级传入 enterZone，命中等级门槛则拒绝
    const playerLevel = useCharacterStore().level;
    const success = mapStore.enterZone(locationId, playerLevel);
    if (success) {
      // BUG-003：enterZone 只改 mapStore.currentLocation，而 3D 场景主题与探索网格取自
      // explorationStore.currentAreaId。只传送不进区时会出现"顶栏写着熔火平原、画面仍是
      // 蓝晶岛配色"（基准图取证就是这么踩到的）。这里补一次真实进入，保证两端一致。
      // 调试命令直接覆盖当前探索进度，不弹"丢弃进度"确认（玩家路径仍走 MapView）。
      try {
        await useExplorationStore().enterArea(locationId);
      } catch (err) {
        errorReporter.report(err, 'manual', {
          context: `goto 已切换地点但进入探索区域失败（locationId=${locationId}）`,
        });
        return { success: false, message: `已切换地点，但进入探索区域失败: ${(err as Error).message}` };
      }
      return { success: true, message: `已传送到 ${locationId}` };
    }
    return {
      success: false,
      message: `等级不足，无法传送到 ${locationId}（需达到 ${location.levelRange[0]} 级）`,
    };
  }
});

/**
 * 揭示当前探索区域所有格子
 *
 * 将当前探索区域的所有格子标记为已揭示状态。
 * 需确保当前处于探索中（isExploring 为 true）。
 *
 * @see useExplorationStore().revealAllCells
 */
registerCommand({
  name: 'revealAll',
  category: 'exploration',
  description: '揭示当前探索区域的所有格子',
  usage: 'revealAll',
  async handler() {
    if (!useExplorationStore().isExploring) {
      return { success: false, message: '当前没有在探索中' };
    }
    await useExplorationStore().revealAllCells();
    return { success: true, message: '所有探索格子已揭示' };
  }
});

/** 命令模块标记导出，便于汇总注册器识别 */
export const __explorationCommandsLoaded = true;
