/**
 * 地图模块纯逻辑函数
 *
 * 提供地点查询、解锁检查、区域状态判定、数据转换、工具函数等纯函数，不含状态和副作用
 */
import type { LocationData, MapState, ZoneStatus, LocationStorage, ZoneRewards } from './types';
import {
  ZONE_REWARD_EXP_BASE,
  ZONE_REWARD_EXP_PER_LEVEL,
  ZONE_REWARD_GOLD_BASE,
  ZONE_REWARD_GOLD_PER_LEVEL
} from '@/config/map';

/**
 * 根据 ID 从地点集合中查找地点
 */
export function getLocationById(
  locations: Map<string, LocationData>,
  id: string
): LocationData | undefined {
  return locations.get(id);
}

/**
 * 检查地点是否对指定等级角色可访问
 */
export function isLocationAccessible(location: LocationData, characterLevel: number): boolean {
  return characterLevel >= location.levelRange[0];
}

/**
 * 获取区域状态
 * 优先级：已完成 > 已解锁（unlockedZones）> 等级满足自动解锁 > 锁定
 *
 * P17-015 说明：unlockedZones 已由任务板清空 / 区域通关链路真实写入
 * （map/store.ts unlockNextTierZones），完成状态 completedZones 由
 * markZoneCompleted 写入（P15-612）。等级门槛之外的解锁即"提前开放"。
 */
export function getZoneStatus(
  state: MapState,
  zoneId: string,
  location: LocationData,
  characterLevel: number
): ZoneStatus {
  if (state.completedZones?.includes(zoneId)) return 'completed';
  if (state.unlockedZones?.includes(zoneId)) return 'unlocked';
  if (isLocationAccessible(location, characterLevel)) return 'unlocked';
  return 'locked';
}

/**
 * 计算区域通关一次性奖励（P17-015：通关成就感）
 *
 * 按区域等级上限线性标定：
 * exp  = ZONE_REWARD_EXP_BASE  + ZONE_REWARD_EXP_PER_LEVEL  * maxLevel
 * gold = ZONE_REWARD_GOLD_BASE + ZONE_REWARD_GOLD_PER_LEVEL * maxLevel
 *
 * @param location - 已完成的区域
 * @returns 通关奖励（经验 + 金币）
 */
export function computeZoneCompletionRewards(location: LocationData): ZoneRewards {
  const maxLevel = Math.max(location.levelRange[0], location.levelRange[1]);
  return {
    exp: ZONE_REWARD_EXP_BASE + ZONE_REWARD_EXP_PER_LEVEL * maxLevel,
    gold: ZONE_REWARD_GOLD_BASE + ZONE_REWARD_GOLD_PER_LEVEL * maxLevel
  };
}

/**
 * 计算完成某区域（通关或清空任务板）后应解锁的后续区域（P17-015：任务/通关 → 解锁新区域）
 *
 * 规则：同大陆内 levelRange[0] 严格大于当前区域 levelRange[0] 的最小等级段
 * （即"下一等级段"）的全部区域。段内并列区域一并解锁。
 *
 * @param locations - 全部地点数据
 * @param zoneId - 已推进的区域 ID（找不到时返回空数组）
 * @returns 应解锁的区域 ID 列表
 */
export function getUnlockedZonesAfterCompletion(
  locations: Map<string, LocationData>,
  zoneId: string
): string[] {
  const source = locations.get(zoneId);
  if (!source) return [];

  const baseLevel = source.levelRange[0];
  let nextTierLevel = Number.POSITIVE_INFINITY;
  const result: string[] = [];

  locations.forEach(loc => {
    if (loc.continent !== source.continent) return;
    const minLevel = loc.levelRange[0];
    if (minLevel <= baseLevel) return;
    if (minLevel < nextTierLevel) {
      nextTierLevel = minLevel;
      result.length = 0;
      result.push(loc.id);
    } else if (minLevel === nextTierLevel) {
      result.push(loc.id);
    }
  });

  return result;
}

/**
 * 获取指定大陆下的所有地点
 */
export function getLocationsByContinent(
  locations: Map<string, LocationData>,
  continentId: string
): LocationData[] {
  const result: LocationData[] = [];
  locations.forEach(location => {
    if (location.continent === continentId) {
      result.push(location);
    }
  });
  return result;
}

/**
 * 根据角色ID生成地图状态存储键
 */
export function getMapStateKey(characterId: string): string {
  return `map_${characterId}`;
}

/**
 * 将存储格式转换为 LocationData 业务类型
 */
export function mapToLocationData(storage: LocationStorage): LocationData {
  return {
    id: storage.id,
    name: storage.name,
    icon: storage.icon,
    description: storage.description,
    continent: storage.continent ?? '',
    enemies: storage.enemies,
    bosses: storage.bosses,
    quests: storage.quests,
    levelRange: storage.levelRange ?? [1, 1],
    color: storage.color ?? '#000000',
    mapX: storage.mapX ?? 0,
    mapY: storage.mapY ?? 0,
    type: 'location' as const
  };
}

/** 数值钳制到 [min, max] 区间 */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
