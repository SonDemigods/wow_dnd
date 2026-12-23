/**
 * @fileoverview 本机角色快照构造（联机上报用）
 * @description 把 character / skill / equipment store 打包成 `NetCharacterSnapshot`。
 *
 *              口径（设计稿 4.3 + 8.3）：派生面板照旧取 character store 的
 *              `attributes` / `effectiveStats` 计算属性（保证与本机面板永远同值）；
 *              N6 起**同时附上原始构建数据 `build`**——对战房主要的是可复算的输入，
 *              复算与区间校验全在房主侧（`panelVerify`），本文件只负责如实装配。
 * @module net
 */
import { useCharacterStore } from '../character';
import { useEquipmentStore } from '../equipment';
import type { EquipmentSlot } from '../equipment';
import { getPetOwnerByClassId, usePetStore } from '../combat/pets';
import { useSkillStore } from '../skill';
import type { NetCharacterBuild, NetCharacterSnapshot, NetPetBuild } from './types';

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
 * 装配宠物构建数据（N6 余项：客侧宠物并入对战）
 *
 * 数据源取 petStore 的角色级状态：解锁列表由 `importPetData` 在角色挂载时恢复、
 * 天赋学习即时 `unlockPet` 同步（talents/store.ts:417），战斗外也是最新值；
 * 养成表同理。非召唤职业或无解锁时省略该字段（房主据此判定「无宠物」）。
 * 只如实装配，区间与归属校验全在房主（`panelVerify`）。
 */
function collectPetBuild(classId: string): NetPetBuild | null {
  if (!getPetOwnerByClassId(classId)) return null;
  const petStore = usePetStore();
  const unlocked = petStore.state.unlockedPets;
  if (unlocked.length === 0) return null;
  const growth = petStore.growth;
  return {
    unlockedPets: [...unlocked],
    growth: unlocked.map(petId => ({
      petId,
      bonusLevel: growth[petId]?.bonusLevel ?? 0,
      affinity: growth[petId]?.affinity ?? 0
    }))
  };
}

/**
 * 装配原始构建数据（N6 面板复算的输入）
 *
 * 全部取自既有存档字段与装备槽位明细，不做任何数值推导；装备数据缺失时返回 null
 * （房主对战开局据此按「数据未就绪」拒开，协作不受影响）。
 */
export function collectCharacterBuild(): NetCharacterBuild | null {
  const character = useCharacterStore();
  const char = character.character;
  if (!char) return null;
  const slots: NetCharacterBuild['equipmentSlots'] = [];
  const equipment = useEquipmentStore().equipment;
  for (const slot of Object.keys(equipment ?? {}) as EquipmentSlot[]) {
    const entry = equipment[slot];
    if (entry?.item?.id) slots.push({ slot, templateId: entry.item.id });
  }
  const pet = collectPetBuild(char.classId);
  return {
    raceId: char.raceId,
    classId: char.classId,
    level: char.level,
    potionStats: { ...char.potionStats },
    allocatedStats: { ...char.allocatedStats },
    // 内存聚合值（含坐骑/套装/历史残留），房主按区间校验而非逐层全等
    bonusStats: { ...character.bonusStats },
    equipmentSlots: slots,
    mountChoices: [...(char.mountChoices ?? [])],
    talentAllocations: { ...(char.talentAllocations ?? {}) },
    // N6 余项：宠物构建数据（非召唤职业/无解锁时省略）
    ...(pet ? { pet } : {})
  };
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
  const build = collectCharacterBuild();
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
    mounted: (character.character?.mountChoices ?? []).some(choice => choice !== null),
    // N6：原始构建数据（对战面板复算的输入；装配不出来就省略，对战开局侧自行拒开）
    ...(build ? { build } : {})
  };
}
