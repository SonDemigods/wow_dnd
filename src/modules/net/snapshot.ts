/**
 * @fileoverview 本机角色快照构造（联机上报用）
 * @description 把 character / skill store 的派生结果打包成 `NetCharacterSnapshot`。
 *
 *              口径（设计稿 4.3）：**面板由队友侧既有派生链产出，房主不重算**。
 *              因此本函数只做「取值 + 挑字段」，不做任何数值推导——推导一律走
 *              character store 的 `attributes` / `effectiveStats` 计算属性，
 *              保证联机快照与本机面板永远同值。
 * @module net
 */
import { useCharacterStore } from '../character';
import { useSkillStore } from '../skill';
import type { NetCharacterSnapshot } from './types';

/**
 * 联机期间队友可上报的技能 id
 *
 * v1 队友只能打伤害，因此只上报 `physical_damage` / `magic_damage` 两型：
 * 上报白名单收窄到「房主真能执行的技能」，避免队友点了治疗技能才被房主回执拒绝。
 */
export function collectCombatSkillIds(): string[] {
  const skillStore = useSkillStore();
  return skillStore.skills
    .filter(skill => skill.type === 'physical_damage' || skill.type === 'magic_damage')
    .map(skill => skill.id);
}

/**
 * 构造本机角色快照
 *
 * @param nick 联机昵称（与角色名分开：昵称是本机自选的联机展示名）
 * @returns 快照；未登录角色（无角色面板）时返回 null，调用方据此拒绝建房 / 加房
 */
export function buildCharacterSnapshot(nick: string): NetCharacterSnapshot | null {
  const character = useCharacterStore();
  if (!character.isLoggedIn) return null;
  const stats = character.effectiveStats;
  const attrs = character.attributes;
  return {
    name: nick || character.name,
    level: character.level,
    className: character.className,
    raceName: character.raceName,
    stats: {
      str: stats.str,
      dex: stats.dex,
      con: stats.con,
      int: stats.int,
      wis: stats.wis,
      cha: stats.cha
    },
    attributes: {
      maxHp: attrs.maxHp,
      maxMana: attrs.maxMana,
      physicalAttack: attrs.physicalAttack,
      physicalDefense: attrs.physicalDefense,
      magicAttack: attrs.magicAttack,
      magicDefense: attrs.magicDefense,
      critChance: attrs.critChance,
      dodgeChance: attrs.dodgeChance
    },
    skillIds: collectCombatSkillIds(),
    // N2：陷阱减伤判据（房主替队友结算陷阱时要用），只透出一个布尔位
    mounted: (character.character?.mountChoices ?? []).some(choice => choice !== null)
  };
}
