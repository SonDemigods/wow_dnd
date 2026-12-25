/**
 * @fileoverview Migration 1 → 2：C3 装备实例与附魔/分解配置落地（恒等迁移）
 *
 * 本次数据版本 +1 只做**加法**：
 * - 新增附魔凭据 3 行 + `crystal_shard` 1 行（幂等补种）；
 * - `char_inventory.items[]` / `char_equipment` 新增可选实例字段；
 * - 新增两张配置表（Dexie schema 4 负责建表）。
 *
 * 既有字段语义**没有任何换算**，因此迁移体必须是恒等纯函数：
 * 不修改入参、不改写任何字段。登记它只为满足 P21-058
 * 「DATA_VERSION 每 +1 必须有一条对应迁移」的版本闸门。
 *
 * @module data/migrations
 */
import type { Migration } from './types';

export const migration_001_c3_equipment_instances: Migration = {
  from: 1,
  to: 2,
  description: 'C3：装备实例/附魔字段与附魔分解配置（恒等迁移，无字段换算）',
  migrate: (data) => data,
};
