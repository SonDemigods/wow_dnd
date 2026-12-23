/**
 * @fileoverview 配置表默认数据映射（admin/defaultData.ts）单元测试
 *
 * 重点覆盖 P15-930：config_locations 由 initializer 以 LOCATIONS + CONTINENTS 双源补种，
 * DEFAULT_DATA_MAP['config_locations'] 必须返回两类数据的合并，
 * 否则侧栏"重置"后仅回写大陆，全部 type='location' 行丢失、quests.boardId 悬空。
 *
 * 另覆盖 P18-003（同一模式的漏网）：config_equipment_items 由 initializer 以
 * EQUIPMENT_ITEMS + SET_PARTS 双源补种，重置默认值漏 SET_PARTS 会让 195 件
 * 套装部件永久消失。为此增加"逐表比对 DEFAULT_DATA_MAP 与真实补种落库结果"的
 * 防回归用例——漏源问题的通用特征是"重置后少一批 id"，用 id 集合对称差统一拦截。
 *
 * 遵循 code_rule：Dexie 用例走 fake-indexeddb 真实落库，AAA 模式，每个用例至少一个有意义 expect。
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { DEFAULT_DATA_MAP } from '@/modules/admin/defaultData';
import { db } from '@/modules/data/core';
import { DataInitializer } from '@/modules/data/initializer';
import { CONTINENTS, LOCATIONS } from '@/data/config_locations';
import { EQUIPMENT_ITEMS } from '@/data/config_equipment_items';
import { SET_PARTS } from '@/data/config_set_parts';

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

describe('DEFAULT_DATA_MAP - config_equipment_items 默认数据（P18-003）', () => {
  const getter = DEFAULT_DATA_MAP['config_equipment_items'];

  it('返回值同时包含普通装备与套装部件（EQUIPMENT_ITEMS + SET_PARTS 合并）', () => {
    const rows = getter();

    // 数量口径与 initializer 补种完全一致：EQUIPMENT_ITEMS + SET_PARTS
    expect(rows).toHaveLength(EQUIPMENT_ITEMS.length + SET_PARTS.length);

    const ids = new Set(rows.map(r => r.id));
    EQUIPMENT_ITEMS.forEach(i => expect(ids.has(i.id)).toBe(true));
    // 套装部件保留（原实现 195 件全部丢失）
    SET_PARTS.forEach(p => expect(ids.has(p.id)).toBe(true));
  });

  it('修复前回归：结果不再仅为普通装备（原缺陷：只回写 EQUIPMENT_ITEMS）', () => {
    const rows = getter();
    expect(rows.length).toBeGreaterThan(EQUIPMENT_ITEMS.length);
    const equipmentOnly = rows.length === EQUIPMENT_ITEMS.length;
    expect(equipmentOnly).toBe(false);
  });
});

/**
 * P18-003 防回归：逐表比对"恢复默认值的数据源"与"启动补种真实落库的结果"。
 *
 * 漏源缺陷（P15-930 config_locations、P18-003 config_equipment_items）的通用特征是
 * "重置后少一批 id"。这里先跑一次真实补种，再把每张表的 id 集合与 DEFAULT_DATA_MAP
 * 的 id 集合做对称差比对，任何一侧漏源都会被拦下。
 */
describe('DEFAULT_DATA_MAP 与 initializer 补种口径逐表一致（P18-003 防回归）', () => {
  const TABLES = Object.keys(DEFAULT_DATA_MAP);

  beforeAll(async () => {
    await new DataInitializer().initializeData();
  });

  it.each(TABLES)('%s 的默认数据 id 集合与补种落库集合一致', async (table) => {
    // Arrange：真实补种后的表内容
    const seeded = (await db.table(table).toArray()) as Array<Record<string, unknown>>;
    const seededIds = seeded.map(r => String(r.id)).sort();
    const defaultIds = DEFAULT_DATA_MAP[table]().map(r => String(r.id)).sort();

    // Assert：两侧 id 集合完全相等（重置既不多出补种没有的行，也不少任何一行）
    expect(defaultIds).toEqual(seededIds);
  });
});
