/**
 * @fileoverview 配置表默认数据映射（admin/defaultData.ts）单元测试
 *
 * 重点覆盖 P15-930：config_locations 由 initializer 以 LOCATIONS + CONTINENTS 双源补种，
 * DEFAULT_DATA_MAP['config_locations'] 必须返回两类数据的合并，
 * 否则侧栏"重置"后仅回写大陆，全部 type='location' 行丢失、quests.boardId 悬空。
 *
 * 遵循 code_rule：纯函数测试，AAA 模式，每个用例至少一个有意义 expect。
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_DATA_MAP } from '@/modules/admin/defaultData';
import { CONTINENTS, LOCATIONS } from '@/data/config_locations';

describe('DEFAULT_DATA_MAP - config_locations 默认数据（P15-930）', () => {
  const getter = DEFAULT_DATA_MAP['config_locations'];

  it('config_locations 存在默认数据映射函数', () => {
    expect(typeof getter).toBe('function');
  });

  it('返回值同时包含地点与大陆（LOCATIONS + CONTINENTS 合并）', () => {
    const rows = getter();

    // 数量口径与 initializer 补种完全一致：LOCATIONS + CONTINENTS
    expect(rows).toHaveLength(LOCATIONS.length + CONTINENTS.length);

    const ids = new Set(rows.map(r => r.id));
    // 大陆行保留（type='continent'）
    CONTINENTS.forEach(c => expect(ids.has(c.id)).toBe(true));
    // 地点行保留（type='location'，原实现全部丢失）
    LOCATIONS.forEach(l => expect(ids.has(l.id)).toBe(true));
  });

  it('结果中同时存在 type=continent 与 type=location 两类行', () => {
    const types = new Set(getter().map(r => r.type));
    expect(types.has('continent')).toBe(true);
    expect(types.has('location')).toBe(true);
  });

  it('修复前回归：结果不再仅为大陆（原缺陷：只回写 CONTINENTS）', () => {
    const rows = getter();
    const continentOnly = rows.length === CONTINENTS.length;
    // 断言绝非"只剩大陆"，且确有多于大陆的行
    expect(continentOnly).toBe(false);
    expect(rows.length).toBeGreaterThan(CONTINENTS.length);
  });
});
