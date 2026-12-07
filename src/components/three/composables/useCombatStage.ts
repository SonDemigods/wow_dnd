/**
 * @fileoverview 3D 战斗舞台站位投影
 * @description 3D 化改造 D2：把战斗状态投影成"谁站在哪里、朝向哪、血条多少"，
 *   渲染层只消费投影结果。数据源走**快照接口**而不是直连 combatStore，
 *   因此本机战斗（combatStore）与联机镜像（net mirrorStore）可以共用同一个舞台组件
 *   —— 两边各自把状态适配成 `CombatStageSnapshot` 即可。
 * @module components/three/composables/useCombatStage
 */

import { resolveCharacterModel, resolveEnemyModel, resolveModel } from '../registry/ModelRegistry';
import type { ModelEntry } from '../registry/model-types';

/** 我方站位 X（横版对峙，我方在左） */
export const ALLY_X = -3.4;
/** 敌方站位 X（敌方在右） */
export const ENEMY_X = 3.4;
/** 同侧单位沿 Z 轴的间隔 */
export const UNIT_SPACING = 2.2;
/** 单位朝向：面朝 +X（我方） */
export const FACING_RIGHT = Math.PI / 2;
/** 单位朝向：面朝 -X（敌方） */
export const FACING_LEFT = -Math.PI / 2;

/** 舞台单位（渲染层拿到即可直接摆位） */
export interface StageUnit {
  /** 单位键（`player` / `pet` / `party:<peer>` / 敌人 id） */
  unitId: string;
  /** 阵营 */
  side: 'ally' | 'enemy';
  /** 模型类别 */
  kind: 'character' | 'monster' | 'pet';
  /** 展示名 */
  label: string;
  /** 模型登记条目 */
  entry: ModelEntry;
  /** 世界坐标 */
  position: [number, number, number];
  /** 绕 Y 轴朝向（弧度） */
  facing: number;
  /** 血量百分比 0~1（已夹取） */
  hpPercent: number;
  /** 是否存活（false 时渲染层播放倒地而不是直接消失） */
  alive: boolean;
  /** 是否轮到它行动 */
  acting: boolean;
}

/** 舞台输入单位（由 Store 适配器产出，不含模型与坐标） */
export interface StageUnitInput {
  unitId: string;
  side: 'ally' | 'enemy';
  kind: 'character' | 'monster' | 'pet';
  /** 模型 id：角色取 raceId、怪物取模板 id、宠物取 petType */
  modelId: string;
  /** 角色职业（决定护甲色与是否带盾） */
  classId?: string;
  label: string;
  hp: number;
  maxHp: number;
  alive: boolean;
  /** 穿戴摘要（仅角色需要，决定武器 / 盾 / 头盔挂件） */
  equipment?: StageEquipment;
}

/** 穿戴摘要（3D 只需要"有没有武器 / 盾 / 头盔"与稀有度档） */
export interface StageEquipment {
  weapon1?: string | null;
  weapon2?: string | null;
  helm?: string | null;
  rarities?: { weapon1?: string; weapon2?: string; helm?: string };
}

/** 战斗舞台快照（本机与联机镜像各自的适配目标） */
export interface CombatStageSnapshot {
  /** 先攻序（与 `combatStore.initiativeOrder` 同形：`player` / `pet` / `party:*` / 敌人 id） */
  initiativeOrder: string[];
  /** 当前行动单位 */
  activeUnitId?: string | null;
  /** 玩家 */
  player: {
    name: string;
    hp: number;
    maxHp: number;
    raceId?: string;
    classId?: string;
    alive?: boolean;
    equipment?: StageEquipment;
  };
  /** 敌方（含 Boss 召唤物与分裂体） */
  enemies: Array<{
    id: string;
    /** 数据模板 id（派生模型用），缺省退回 id */
    dataId?: string;
    name: string;
    hp: number;
    maxHp: number;
    alive?: boolean;
  }>;
  /** 宠物（当前出战的一只） */
  pet?: { petId: string; name: string; hp: number; maxHp: number; alive?: boolean } | null;
  /** 联机队友 */
  partyUnits?: Array<{ id: string; name: string; hp: number; maxHp: number; raceId?: string; classId?: string; alive?: boolean }>;
}

/** 夹取血量百分比（脏数据 / maxHp 为 0 时不产出 NaN） */
export function clampHpPercent(hp: number, maxHp: number): number {
  if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return 0;
  return Math.min(1, Math.max(0, hp / maxHp));
}

/** 按先攻序给同侧单位编号（未进入先攻序的排到最后，保持原相对顺序） */
function orderIndex(order: string[], unitId: string): number {
  const index = order.indexOf(unitId);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

/** 角色条目（走完整解析：职业覆写护甲色 + 稀有度档位挂件；未知种族也给正常身体而不是灰胶囊） */
function characterEntry(
  raceId: string | undefined,
  classId: string | undefined,
  equipment?: StageEquipment,
): ModelEntry {
  return resolveCharacterModel(raceId ?? 'human', classId ?? '', equipment ?? {}).body;
}

/** 按类别解析模型条目（怪物查怪物表、宠物查宠物表、角色走完整角色解析） */
function unitEntry(unit: StageUnitInput): ModelEntry {
  if (unit.kind === 'monster') return resolveEnemyModel(unit.modelId).entry;
  if (unit.kind === 'pet') return resolveModel('pet', unit.modelId).entry;
  return characterEntry(unit.modelId, unit.classId, unit.equipment);
}

/**
 * 快照 → 站位单位（纯函数）
 *
 * 站位规则（横版对峙）：
 * - 我方一律在 x = ALLY_X、敌方在 x = ENEMY_X，沿 Z 轴按先攻序居中展开；
 * - 我方朝 +X、敌方朝 -X，形成面对面对峙；
 * - 死亡单位保留在队列里（`alive: false`），由渲染层播放倒地动画后淡出，避免"人凭空消失"。
 */
export function planStageUnits(snapshot: CombatStageSnapshot): StageUnit[] {
  const inputs: StageUnitInput[] = [];
  const order = snapshot.initiativeOrder ?? [];

  inputs.push({
    unitId: 'player',
    side: 'ally',
    kind: 'character',
    modelId: snapshot.player?.raceId ?? 'human',
    classId: snapshot.player?.classId,
    label: snapshot.player?.name ?? '勇者',
    hp: snapshot.player?.hp ?? 0,
    maxHp: snapshot.player?.maxHp ?? 1,
    alive: snapshot.player?.alive ?? true,
    equipment: snapshot.player?.equipment,
  });

  const pet = snapshot.pet;
  if (pet) {
    inputs.push({
      unitId: 'pet',
      side: 'ally',
      kind: 'pet',
      modelId: pet.petId,
      label: pet.name,
      hp: pet.hp,
      maxHp: pet.maxHp,
      alive: pet.alive ?? true,
    });
  }

  for (const member of snapshot.partyUnits ?? []) {
    inputs.push({
      unitId: member.id,
      side: 'ally',
      kind: 'character',
      modelId: member.raceId ?? 'human',
      classId: member.classId,
      label: member.name,
      hp: member.hp,
      maxHp: member.maxHp,
      alive: member.alive ?? true,
    });
  }

  for (const enemy of snapshot.enemies ?? []) {
    inputs.push({
      unitId: enemy.id,
      side: 'enemy',
      kind: 'monster',
      modelId: enemy.dataId ?? enemy.id,
      label: enemy.name,
      hp: enemy.hp,
      maxHp: enemy.maxHp,
      alive: enemy.alive ?? true,
    });
  }

  const allies = inputs.filter(u => u.side === 'ally').sort((a, b) => orderIndex(order, a.unitId) - orderIndex(order, b.unitId));
  const enemies = inputs.filter(u => u.side === 'enemy').sort((a, b) => orderIndex(order, a.unitId) - orderIndex(order, b.unitId));

  const place = (list: StageUnitInput[], side: 'ally' | 'enemy'): StageUnit[] =>
    list.map((unit, index) => {
      const offset = (index - (list.length - 1) / 2) * UNIT_SPACING;
      return {
        unitId: unit.unitId,
        side,
        kind: unit.kind,
        label: unit.label,
        entry: unitEntry(unit),
        position: [side === 'ally' ? ALLY_X : ENEMY_X, 0, offset],
        facing: side === 'ally' ? FACING_RIGHT : FACING_LEFT,
        hpPercent: clampHpPercent(unit.hp, unit.maxHp),
        alive: unit.alive,
        acting: snapshot.activeUnitId === unit.unitId,
      };
    });

  return [...place(allies, 'ally'), ...place(enemies, 'enemy')];
}

/**
 * 舞台单位可接收的动画指令键（别名集合）
 *
 * 动画导演的指令键是从**事件负载**推导的（`enemy:<enemyId||name>` / `pet:<name>` / `player`），
 * 而事件层多数负载只带名字不带 id，站位单位键又来自先攻序（敌人实例 id / `'pet'`）。
 * 两边必须在这里对齐，否则敌人与宠物的出手 / 受击动画永远匹配不上。
 */
export function stageCommandKeys(unit: StageUnit): string[] {
  if (unit.unitId === 'player') return ['player'];
  if (unit.kind === 'pet') return ['pet', `pet:${unit.label}`, 'pet:pet'];
  if (unit.side === 'enemy') return [`enemy:${unit.label}`, `enemy:${unit.unitId}`, unit.unitId];
  return [unit.unitId];
}

/** 舞台相机注视点（两军之中） */
export function stageCameraTarget(units: readonly StageUnit[]): [number, number, number] {
  if (!units.length) return [0, 0.8, 0];
  let sumX = 0;
  let sumZ = 0;
  for (const unit of units) {
    sumX += unit.position[0];
    sumZ += unit.position[2];
  }
  return [sumX / units.length, 0.8, sumZ / units.length];
}
