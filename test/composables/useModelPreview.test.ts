/**
 * @fileoverview useModelPreview 单元测试（3D 化改造 D3）
 * @description 只测纯函数：档位降级判定、「业务对象 → ModelEntry」映射。
 *   3D 组件本体不做 jsdom 渲染断言（无 WebGL，测了是假绿），故本文件不挂载任何 .vue。
 */
import { describe, it, expect } from 'vitest';
import {
  shouldRenderPreview,
  toCharacterEquipSummary,
  characterPreviewEntry,
  petPreviewEntry,
} from '@/composables/useModelPreview';

describe('shouldRenderPreview 预览窗降级判定', () => {
  it('最终 3D 档且支持 WebGL2 才渲染', () => {
    expect(shouldRenderPreview(true, true)).toBe(true);
  });

  it('非 3D 档或不支持 WebGL2 一律不渲染（宿主保持 2D 原样）', () => {
    expect(shouldRenderPreview(false, true)).toBe(false);
    expect(shouldRenderPreview(true, false)).toBe(false);
    expect(shouldRenderPreview(false, false)).toBe(false);
  });
});

describe('toCharacterEquipSummary 已穿戴装备 → 三槽挂件摘要', () => {
  it('无装备（空槽）时三槽与稀有度全为空', () => {
    expect(toCharacterEquipSummary(undefined)).toEqual({
      weapon1: null,
      weapon2: null,
      helm: null,
      rarities: {},
    });
    expect(toCharacterEquipSummary({ weapon1: null, weapon2: null, helm: null })).toEqual({
      weapon1: null,
      weapon2: null,
      helm: null,
      rarities: {},
    });
  });

  it('已穿戴槽位取物品 id 作真值，稀有度按档位带入', () => {
    const summary = toCharacterEquipSummary({
      weapon1: { item: { id: 'sword_a', rarity: 'rare' } },
      weapon2: { item: { id: 'shield_b', rarity: 'epic' } },
      helm: null,
    });
    expect(summary.weapon1).toBe('sword_a');
    expect(summary.weapon2).toBe('shield_b');
    expect(summary.helm).toBeNull();
    expect(summary.rarities).toEqual({ weapon1: 'rare', weapon2: 'epic' });
  });

  it('稀有度缺失时该槽位不进 rarities（仍保留槽位真值）', () => {
    const summary = toCharacterEquipSummary({ weapon1: { item: { id: 'staff_c' } } });
    expect(summary.weapon1).toBe('staff_c');
    expect(summary.rarities).toEqual({});
  });
});

describe('characterPreviewEntry 角色 → 预览条目', () => {
  it('无种族（未创建角色）返回 null，交由宿主保持 2D', () => {
    expect(characterPreviewEntry(undefined, 'warrior')).toBeNull();
    expect(characterPreviewEntry('', 'warrior')).toBeNull();
  });

  it('已知种族职业出人体条目，携带装备挂件摘要', () => {
    const entry = characterPreviewEntry('human', 'warrior', {
      weapon1: 'sword_a',
      weapon2: null,
      helm: null,
      rarities: { weapon1: 'rare' },
    });
    expect(entry).not.toBeNull();
    expect(entry?.kind).toBe('character');
    expect(entry?.id).toBe('human:warrior');
  });

  it('未知种族职业也兜底成正常角色体（不是灰占位）', () => {
    const entry = characterPreviewEntry('__unknown_race__', '__unknown_class__');
    expect(entry?.kind).toBe('character');
    expect(entry?.placeholder).toBeFalsy();
  });
});

describe('petPreviewEntry 宠物 → 预览条目', () => {
  it('未选中宠物返回 null', () => {
    expect(petPreviewEntry(null)).toBeNull();
    expect(petPreviewEntry(undefined)).toBeNull();
    expect(petPreviewEntry('')).toBeNull();
  });

  it('已知 petType 出宠物条目', () => {
    const entry = petPreviewEntry('wolf');
    expect(entry).not.toBeNull();
    expect(entry?.kind).toBe('pet');
    expect(entry?.id).toBe('wolf');
  });
});
