/**
 * @fileoverview ModelRegistry 登记完整性测试（3D 化改造 D0 校验闸）
 * @description 把「业务 id 必须登记模型」固化为 CI 门禁：
 *   1. 期望 id 集派生自数据表本身（RACES / CLASSES / MOBS / BOSSES / 宠物表 / 格子表 / 槽位表），
 *      新增数据忘记登记模型即失败，而不是等运行时出现灰人；
 *   2. 每个登记条目的配方必须能展开出非空部件树；
 *   3. 未登记 id 必须落到显式占位体（`usedFallback`），不允许 undefined 泄漏到渲染层；
 *   4. 角色解析永远不返回占位体（角色不该是灰胶囊），怪物未登记才走占位体。
 */

import { describe, it, expect } from 'vitest';
import { RACES } from '@/data/config_races';
import { CLASSES } from '@/data/config_classes';
import { MOBS } from '@/data/config_mobs';
import { BOSSES } from '@/data/config_bosses';
import { HUNTER_PETS, WARLOCK_PETS } from '@/modules/combat/pets';
import { CELL_ICONS, SLOT_ICONS } from '@/config/icons';
import {
  findMissingIds,
  getExpectedIdSets,
  inspectModelRegistry,
  listModelEntries,
  modelEntryCount,
  resolveCellProp,
  resolveCharacterModel,
  resolveEnemyModel,
  resolveModel,
  resolvePetModel,
  validateModelRegistry,
} from '@/components/three/registry/ModelRegistry';

describe('ModelRegistry 全量登记（校验闸）', () => {
  it('inspectModelRegistry 无缺失登记、无空配方', () => {
    const report = inspectModelRegistry();
    expect(report.missing).toEqual([]);
    expect(report.emptyRecipes).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('validateModelRegistry 通过并返回同一份报告', () => {
    const report = validateModelRegistry();
    expect(report.ok).toBe(true);
    expect(report.total).toBe(modelEntryCount());
  });

  it('全部种族登记为角色模型', () => {
    const missing = findMissingIds('character', RACES.map(r => r.id));
    expect(missing).toEqual([]);
  });

  it('全部小怪与 Boss 模板登记为怪物模型', () => {
    const ids = [...MOBS.map(m => m.id), ...BOSSES.map(b => b.id)];
    expect(findMissingIds('monster', ids)).toEqual([]);
  });

  it('全部宠物类型登记为宠物模型', () => {
    const ids = [...Object.keys(HUNTER_PETS), ...Object.keys(WARLOCK_PETS)];
    expect(findMissingIds('pet', ids)).toEqual([]);
  });

  it('全部格子类型（含墙体）登记为道具模型', () => {
    expect(findMissingIds('prop', [...Object.keys(CELL_ICONS), 'wall'])).toEqual([]);
  });

  it('全部装备槽位登记为装备挂件', () => {
    expect(findMissingIds('equip', Object.keys(SLOT_ICONS))).toEqual([]);
  });

  it('期望 id 集与数据表条数一致（防止数据表被裁但校验口径没跟上）', () => {
    const expected = getExpectedIdSets();
    expect(expected.races).toHaveLength(RACES.length);
    expect(expected.classes).toHaveLength(CLASSES.length);
    expect(expected.monsters).toHaveLength(MOBS.length + BOSSES.length);
    expect(expected.pets).toHaveLength(Object.keys(HUNTER_PETS).length + Object.keys(WARLOCK_PETS).length);
  });

  it('每个登记条目都能展开出非空部件树且高度为正', () => {
    const entries = listModelEntries();
    expect(entries.length).toBeGreaterThan(100);
    for (const entry of entries) {
      expect(entry.recipe.parts.length, `${entry.kind}:${entry.id} 配方为空`).toBeGreaterThan(0);
      expect(entry.recipe.height, `${entry.kind}:${entry.id} 高度非法`).toBeGreaterThan(0);
    }
  });

  it('每个部件都带合法形状名（保证 builder 能命中几何分支）', () => {
    const legalShapes = new Set(['box', 'sphere', 'capsule', 'cylinder', 'cone', 'icosahedron', 'torus', 'plane']);
    const walk = (parts: { shape: string; children?: unknown[] }[], where: string): void => {
      for (const p of parts) {
        expect(legalShapes.has(p.shape), `${where} 出现非法形状 ${p.shape}`).toBe(true);
        if (Array.isArray(p.children)) walk(p.children as { shape: string; children?: unknown[] }[], where);
      }
    };
    for (const entry of listModelEntries()) walk(entry.recipe.parts as never[], `${entry.kind}:${entry.id}`);
  });
});

describe('ModelRegistry 解析行为', () => {
  it('未登记 id 落到显式占位体而不是 undefined', () => {
    const resolved = resolveModel('monster', 'mob_not_exist');
    expect(resolved.usedFallback).toBe(true);
    expect(resolved.entry.placeholder).toBe(true);
    expect(resolved.entry.recipe.parts.length).toBeGreaterThan(0);
  });

  it('已登记 id 不触发回退', () => {
    const resolved = resolveModel('monster', 'mob_gnoll');
    expect(resolved.usedFallback).toBe(false);
    expect(resolved.entry.placeholder).toBeUndefined();
  });

  it('怪物解析按 boss_ 前缀区分兜底体量', () => {
    const mob = resolveEnemyModel('mob_unknown_x');
    const boss = resolveEnemyModel('boss_unknown_x');
    expect(mob.usedFallback).toBe(true);
    expect(boss.usedFallback).toBe(true);
    expect(boss.entry.recipe.height).toBeGreaterThan(mob.entry.recipe.height);
  });

  it('角色解析永远不返回占位体（未知种族也给出人形外观）', () => {
    const bundle = resolveCharacterModel('unknown_race', 'unknown_class');
    expect(bundle.usedFallback).toBe(true);
    expect(bundle.body.placeholder).toBeUndefined();
    expect(bundle.body.recipe.archetype).toBe('biped');
    expect(bundle.weapon).toBeNull();
    expect(bundle.helm).toBeNull();
  });

  it('角色解析按职业覆写护甲色并决定是否带盾', () => {
    const warrior = resolveCharacterModel('human', 'warrior', { weapon1: 'x', weapon2: 'y', helm: 'z' });
    const hunter = resolveCharacterModel('human', 'hunter', { weapon1: 'x', weapon2: 'y', helm: 'z' });
    expect(warrior.body.recipe.palette.secondary).not.toBe(hunter.body.recipe.palette.secondary);
    expect(warrior.offhand).not.toBeNull();
    expect(hunter.offhand).toBeNull();
    expect(warrior.weapon).not.toBeNull();
    expect(warrior.helm).not.toBeNull();
  });

  it('稀有度档位决定装备挂件（传奇档发光）', () => {
    const legendary = resolveCharacterModel('human', 'warrior', {
      weapon1: 'sword',
      rarities: { weapon1: 'legendary' },
    });
    const common = resolveCharacterModel('human', 'warrior', {
      weapon1: 'sword',
      rarities: { weapon1: 'common' },
    });
    expect(legendary.weapon?.recipe.palette.emissive).toBeTruthy();
    expect(common.weapon?.recipe.palette.emissive).toBeFalsy();
  });

  it('未知稀有度退回槽位基础档而不是 undefined', () => {
    const bundle = resolveCharacterModel('human', 'warrior', {
      weapon1: 'sword',
      rarities: { weapon1: 'mythic' },
    });
    expect(bundle.weapon).not.toBeNull();
    expect(bundle.weapon?.id).toBe('weapon1');
  });

  it('宠物与格子道具解析可用', () => {
    expect(resolvePetModel('wolf').entry.recipe.archetype).toBe('quadruped');
    expect(resolveCellProp('treasure').entry.recipe.archetype).toBe('chest');
    expect(resolveCellProp('boss').entry.recipe.archetype).toBe('portal');
  });

  it('空格登记为「刻意不渲染」而不是缺登记', () => {
    const empty = resolveCellProp('empty');
    expect(empty.usedFallback).toBe(false);
    expect(empty.entry.invisible).toBe(true);
  });
});
