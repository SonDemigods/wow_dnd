/**
 * @fileoverview 效果类型单源表测试（P19-015 / P20-023 / P21-031）
 *
 * 验证 BUFF / DEBUFF 分类表作为「全库唯一 buff/debuff 分类来源」的完整性：
 * 驱散（usePlayerAction / usePetAction）、战斗弹窗（useCombatUiHelpers）、
 * 宠物状态条（PetHpBar）三处共用本表，任一条目漏归类都会让同一效果在不同入口语义相反。
 * 同时验证面向玩家的效果中文名表与效果图标表（`config/icons.ts`）覆盖 EffectType 全集。
 */
import { describe, expect, it } from 'vitest';
import {
  BUFF_EFFECT_TYPES,
  DEBUFF_EFFECT_TYPES,
  EFFECT_TYPE_NAMES,
  getEffectTypeName,
  isBuffEffectType,
  isDebuffEffectType,
  isEffectType,
} from '@/modules/combat/effects';
import { EFFECT_ICONS, EFFECT_ICON_FALLBACK } from '@/config/icons';

/** EffectType 全集（与 src/modules/combat/effects/effect-type.ts 的类型定义逐值对齐） */
const ALL_EFFECT_TYPES = [
  'poison', 'burn', 'stun', 'freeze', 'silence', 'shield',
  'attack_up', 'attack_down', 'defense_up', 'defense_down',
  'speed_up', 'speed_down', 'regen', 'vulnerable', 'thorn', 'taunt', 'defend_stance',
] as const;

describe('效果分类表（P19-015）', () => {
  it('分类表覆盖全部 EffectType，无漏归类', () => {
    const uncovered = ALL_EFFECT_TYPES.filter(
      t => !isBuffEffectType(t) && !isDebuffEffectType(t)
    );
    expect(uncovered).toEqual([]);
  });

  it('增益表与减益表互不重叠', () => {
    const overlapped = ALL_EFFECT_TYPES.filter(t => isBuffEffectType(t) && isDebuffEffectType(t));
    expect(overlapped).toEqual([]);
  });

  it('分类表条目均为合法 EffectType（防拼写错误静默生效）', () => {
    for (const type of [...BUFF_EFFECT_TYPES, ...DEBUFF_EFFECT_TYPES]) {
      expect(isEffectType(type)).toBe(true);
    }
  });

  it('P19-015：thorn / defend_stance 归增益（原 UI 清单缺失，既不加 + 也不加 −）', () => {
    expect(isBuffEffectType('thorn')).toBe(true);
    expect(isBuffEffectType('defend_stance')).toBe(true);
    expect(isDebuffEffectType('thorn')).toBe(false);
    expect(isDebuffEffectType('defend_stance')).toBe(false);
  });

  it('P19-015：taunt 归减益（以 target: enemy 挂在敌人容器上，限制其目标选择）', () => {
    expect(isDebuffEffectType('taunt')).toBe(true);
    expect(isBuffEffectType('taunt')).toBe(false);
  });

  it('未知类型两表均不命中（UI 侧按中性展示）', () => {
    expect(isBuffEffectType('not_a_real_type')).toBe(false);
    expect(isDebuffEffectType('not_a_real_type')).toBe(false);
  });

  it('分类表为只读集合导出的同一实例（消费方不得各自维护清单）', () => {
    expect(BUFF_EFFECT_TYPES.has('shield')).toBe(true);
    expect(DEBUFF_EFFECT_TYPES.has('poison')).toBe(true);
    expect(BUFF_EFFECT_TYPES.size + DEBUFF_EFFECT_TYPES.size).toBe(ALL_EFFECT_TYPES.length);
  });
});

/**
 * P20-023：效果中文名表作为「全库唯一面向玩家的效果名来源」。
 * 原库内有三份私有名字表（CombatPopup 组件私有表 / useSkillDisplay 表 / effects 层），
 * 措辞不同且组件表缺 taunt，导致敌人徽章直接渲染出 `taunt -0`、宠物状态条同一效果显示「嘲讽」。
 */
describe('效果中文名表（P20-023）', () => {
  it('中文名表覆盖全部 EffectType，无漏登记', () => {
    const unnamed = ALL_EFFECT_TYPES.filter(t => !(t in EFFECT_TYPE_NAMES));
    expect(unnamed).toEqual([]);
  });

  it('中文名表无多余键（不得登记非法 EffectType）', () => {
    const extra = Object.keys(EFFECT_TYPE_NAMES).filter(t => !isEffectType(t));
    expect(extra).toEqual([]);
  });

  it('中文名均为纯中文（面向玩家的文案不得混入英文枚举）', () => {
    for (const name of Object.values(EFFECT_TYPE_NAMES)) {
      expect(name).toMatch(/^[\u4e00-\u9fa5A-Za-z0-9]+$/);
      expect(name).not.toMatch(/[a-z]+_[a-z]+/);
    }
  });

  it('taunt 有中文名（原组件私有表缺该项，徽章直接渲染英文 key）', () => {
    expect(getEffectTypeName('taunt')).toBe('嘲讽');
  });

  it('thorn / defend_stance 有中文名（原组件私有表与 useSkillDisplay 表措辞不一致）', () => {
    expect(getEffectTypeName('thorn')).toBe('反伤');
    expect(getEffectTypeName('defend_stance')).toBe('防御姿态');
  });

  it('未知类型原样返回（脏数据便于定位，不静默变成空串）', () => {
    expect(getEffectTypeName('unknown_effect')).toBe('unknown_effect');
  });
});

/**
 * P21-031：效果图标表与 EffectType 的单源一致性。
 *
 * `EFFECT_ICONS` 是 `Record<string, string>`（非 `Record<EffectType, string>`），
 * 编译期不强制补键，漏项只表现为「图标静默退化成通用火花」，与 P20-023 的中文名表
 * 漏 `taunt` 是同一类缺陷。本组断言把图标表钉在 EffectType 全集上。
 */
describe('效果图标表（P21-031）', () => {
  it('图标表覆盖全部 EffectType，无漏登记', () => {
    const uniconed = ALL_EFFECT_TYPES.filter(t => !(t in EFFECT_ICONS));
    expect(uniconed).toEqual([]);
  });

  it('图标表无多余键（不得登记非法 EffectType）', () => {
    const extra = Object.keys(EFFECT_ICONS).filter(t => !isEffectType(t));
    expect(extra).toEqual([]);
  });

  it('每个图标名均为非空且不带 game-icons 前缀（前缀由 BaseIcon 统一补全）', () => {
    for (const [type, icon] of Object.entries(EFFECT_ICONS)) {
      expect(icon.length).toBeGreaterThan(0);
      expect(icon).not.toMatch(/^game-icons:/);
      expect(icon, `效果 ${type} 的图标不得等于回退图标`).not.toBe(
        EFFECT_ICON_FALLBACK.replace(/^game-icons:/, '')
      );
    }
  });

  it('taunt 有专属图标（原表缺该项，嘲讽徽章渲染成通用火花）', () => {
    expect(EFFECT_ICONS.taunt).toBeTruthy();
    expect(EFFECT_ICONS.taunt).not.toBe('game-icons:sparkles');
  });
});
