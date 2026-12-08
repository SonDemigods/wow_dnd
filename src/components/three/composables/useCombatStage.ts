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

/** 我方站位带的中心 X（横版对峙，我方在左） */
export const ALLY_X = -3.4;
/** 敌方站位带的中心 X（敌方在右） */
export const ENEMY_X = 3.4;
/**
 * 同侧单位沿**屏幕横向（世界 X）**的间距
 *
 * 旧口径把同侧单位沿 Z 轴（= 相机视轴方向）排开，于是多个单位在屏幕上叠成一列、
 * 剪影完全重合（真机验收第 2 轮「人物太小且有重叠」的直接来源）。对峙构图里
 * "一排"应该走屏幕横向，Z 只用来做很小的前后错落。
 */
export const SIDE_SPACING = 2.1;
/** 同侧单位前后错开的深度（世界 Z），让相邻剪影不完全压在一起 */
export const DEPTH_STAGGER = 0.55;
/**
 * 舞台上的最小可见身高（世界单位）
 *
 * 取景按"最高模型"算距离，于是剧毒蜘蛛（配方身高 0.55）在屏幕上只占 11%，
 * 玩家根本找不到它在哪。矮于该值的模型在**舞台侧**整体放大到该身高
 * （只改缩放，不改配方与任何数值），高模型不受影响。
 *
 * 取值按真机反推：0.95 时蜘蛛实测 17.97% 屏高（验收线 22%），1.2 时蜘蛛 23.02% 达标；
 * 但第 5 轮暴露出"按最高模型取景 ⇒ 占比是相对量"这件事 —— 同一场里狗头人（配方 1.28，
 * 本来就高于 1.2 的门槛、完全没被放大）只占 20.79%，比被放大 2.18 倍的蜘蛛还小。
 * 提到 1.3 后该场景实测每个单位都 ≥ 24%（最低是狗头人），最高单位仍 32.5%。
 *
 * 副作用是有意的：四足类（0.95 ⇒ 1.37 倍）与昆虫类（0.55 ⇒ 2.36 倍）会被明显放大，
 * 剪影的真实感让位于"一眼看清战场"。1.3 仍只有玩家（1.72）的 76%，怪物不会比英雄高。
 * 若人工验收觉得蜘蛛过大，只需回调这一个常量。
 */
export const MIN_VISIBLE_HEIGHT = 1.3;
/** 缺省身高（配方没给 height 时的兜底） */
export const DEFAULT_STAGE_HEIGHT = 1.7;
/**
 * 相邻同侧头顶标签的垂直错位（像素）—— **两档**循环
 *
 * 错位量必须**大于最高标签的自身高度**，两个矩形才真的在竖直方向分开；最高的标签是
 * "名字 + 生命 + 主资源"三行 ≈ 45px（真机验收第二轮：三敌屏幕间距仅 48px、标签宽
 * 109px，矩形两两相交）。
 *
 * 只做两档而不是三档：两档的最高抬升 = 一个错位量（46px），三档要抬 92px 会把标签顶出
 * 300px 高的舞台；代价是同层单位必须隔得更开（最小屏幕间距 = 2 × 同侧间距），
 * 因此 `SIDE_SPACING` 相应放宽。
 */
export const LABEL_STAGGER_PX = 46;
/** 两军站位带之间至少保留的水平间隙（单位很多时靠收窄同侧间距来保证） */
export const MIN_FRONT_GAP = 1.2;
/** 单位朝向：面朝 +X（我方） */
export const FACING_RIGHT = Math.PI / 2;
/** 单位朝向：面朝 -X（敌方） */
export const FACING_LEFT = -Math.PI / 2;
/** 取景时的单位水平半径（比实际剪影宽一点，避免贴着画面边） */
export const UNIT_HALF_WIDTH = 0.75;
/** 头顶 billboard 标签需要的竖直余量（世界单位） */
export const LABEL_HEADROOM = 1.15;
/** 取景距离下限（再近就顶到模型，透视也失真） */
export const MIN_FRAME_DISTANCE = 5.6;
/** 取景距离上限（再远人物就小成一撮） */
export const MAX_FRAME_DISTANCE = 15;
/** 相机相对注视点抬高的比例（决定俯视角度） */
export const CAMERA_ELEVATION_RATIO = 0.34;
/** 取景余量系数（给受击位移、特效留呼吸空间） */
export const FRAME_MARGIN = 1.16;
/** 目标热区最大宽度（像素） */
export const HIT_MAX_WIDTH = 96;
/** 目标热区最小宽度（像素）：再窄就点不准了 */
export const HIT_MIN_WIDTH = 44;

/**
 * 按屏幕横向位置算各单位的可点热区宽度（纯函数）
 *
 * 热区是固定宽度的 DOM 按钮，同侧挤得紧时（实测三敌屏幕间距仅 48px）
 * 相邻热区大面积重叠，点中间那个会命中压在上面的邻居。这里把宽度压到
 * "与最近邻的间距 × 0.92" 以内，让热区彼此不重叠；孤立单位仍给满宽。
 */
export function planHitWidths(screenXs: readonly number[]): number[] {
  const valid = screenXs.filter(x => Number.isFinite(x));
  return screenXs.map(x => {
    if (!Number.isFinite(x) || valid.length <= 1) return HIT_MAX_WIDTH;
    let nearest = Number.POSITIVE_INFINITY;
    for (const other of valid) {
      if (other === x) continue;
      const gap = Math.abs(other - x);
      if (gap < nearest) nearest = gap;
    }
    if (!Number.isFinite(nearest)) return HIT_MAX_WIDTH;
    return Math.min(HIT_MAX_WIDTH, Math.max(HIT_MIN_WIDTH, nearest * 0.92));
  });
}

/** 头顶资源条的一条（生命 / 法力 / 职业专属资源） */
export interface StageBar {
  /** v-for 稳定键 */
  key: string;
  /** 中文名（生命 / 法力 / 怒气…，来自 `RESOURCE_TYPE_NAMES` 单源） */
  label: string;
  /** 当前值（已净化为非负有限数） */
  current: number;
  /** 上限（已净化；非法时为 0，此时条按空条渲染） */
  max: number;
  /** 0~1 填充比例 */
  percent: number;
  /** 配色语义：生命 / 法力 / 职业资源 */
  tone: 'hp' | 'mp' | 'resource';
}

/** 单条资源（由 Store 适配器给出，只带展示所需的三个数） */
export interface StageResource {
  /** 资源类型（`rage` / `energy` / `mana` …） */
  type: string;
  /** 中文名 */
  label: string;
  current: number;
  max: number;
}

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
  /** 头顶资源条（生命 + 至多一条主资源），由 `planUnitBars` 产出 */
  bars: StageBar[];
  /**
   * 舞台侧缩放（≥1）
   *
   * 取景按最高模型算距离，蜘蛛（身高 0.55）这类矮怪因此只有 11% 屏高。
   * 矮于 `MIN_VISIBLE_HEIGHT` 的模型在舞台上整体放大到该身高 —— 只动缩放，
   * 不改配方与任何战斗数值。
   */
  scale: number;
  /** 头顶标签的垂直错位（像素）：相邻同侧单位错开，避免窄屏下标签矩形互压 */
  labelLift: number;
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
  /** 头顶资源条用的资源（仅我方角色给；敌方只有一条生命条） */
  resources?: StageResource[];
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
    /** 法力 / 职业专属资源（怒气、能量…）；缺省只画生命条 */
    resources?: StageResource[];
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

/** 读取配方可用身高（缺失 / 非有限 / ≤0 一律按缺省身高，杜绝除零与 NaN） */
function recipeHeight(raw: number | undefined): number {
  return Number.isFinite(raw) && (raw ?? 0) > 0 ? (raw as number) : DEFAULT_STAGE_HEIGHT;
}

/**
 * 单位在舞台上的**实际可见身高**（配方身高 × 舞台缩放）
 *
 * 取景距离、特效锚点（手 / 胸口高度）、头顶标签的投影基准都必须用这个值而不是
 * 配方身高 —— 矮怪在舞台侧被放大后，若特效仍按原始身高定位，火球会从蜘蛛头顶飞过去。
 */
export function stageVisibleHeight(unit: StageUnit): number {
  const scale = Number.isFinite(unit.scale) && unit.scale > 0 ? unit.scale : 1;
  return recipeHeight(unit.entry?.recipe?.height) * scale;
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
    resources: snapshot.player?.resources,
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

  /** 同侧间距：单位多到快要撞上对面那一侧时自动收窄，保证两军始终有对峙间隙 */
  function sideSpacing(count: number): number {
    if (count <= 1) return SIDE_SPACING;
    const maxSpread = Math.abs(ENEMY_X - ALLY_X) - MIN_FRONT_GAP;
    return Math.min(SIDE_SPACING, Math.max(0.6, maxSpread / (count - 1)));
  }

  /**
   * 同侧站位：以站位带中心为轴沿**屏幕横向（世界 X）**摊开，Z 只做轻微前后错落
   *
   * 相机在 +Z 侧看原点，世界 X 才是屏幕左右、世界 Z 是进深。旧口径把同侧单位沿 Z
   * 排开（`UNIT_SPACING = 2.2`），于是三个敌人在屏幕上叠成一列、互相遮挡。
   */
  const place = (list: StageUnitInput[], side: 'ally' | 'enemy'): StageUnit[] => {
    const center = side === 'ally' ? ALLY_X : ENEMY_X;
    const spacing = sideSpacing(list.length);
    return list.map((unit, index) => {
      const offset = (index - (list.length - 1) / 2) * spacing;
      // 前后错落只在多单位时生效，孤身一个就站在中线上
      const depth = list.length > 1 ? (index % 2 === 0 ? -1 : 1) * DEPTH_STAGGER : 0;
      const entry = unitEntry(unit);
      const natural = recipeHeight(entry?.recipe?.height);
      return {
        unitId: unit.unitId,
        side,
        kind: unit.kind,
        label: unit.label,
        entry,
        position: [center + offset, 0, depth],
        facing: side === 'ally' ? FACING_RIGHT : FACING_LEFT,
        hpPercent: clampHpPercent(unit.hp, unit.maxHp),
        alive: unit.alive,
        acting: snapshot.activeUnitId === unit.unitId,
        bars: planUnitBars(unit.hp, unit.maxHp, unit.resources),
        scale: natural < MIN_VISIBLE_HEIGHT ? MIN_VISIBLE_HEIGHT / natural : 1,
        // 奇偶两档错位：相邻单位一高一低，同层单位之间至少隔 2 × 同侧间距
        labelLift: (index % 2) * LABEL_STAGGER_PX,
      };
    });
  };

  return [...place(allies, 'ally'), ...place(enemies, 'enemy')];
}

/** 展示用数值净化：非有限 → 0，负数 → 0，小数截断（血条不显示半格） */
function toDisplayAmount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * 头顶资源条投影（纯函数）
 *
 * 口径：生命条永远存在；资源条**至多一条**（我方角色的主资源 —— 法力或职业专属资源），
 * 三条一起堆在头顶会把模型压没，资源的完整面板仍由 2D 侧栏承担。
 * 敌方与宠物没有资源输入，因此只有生命条。
 */
export function planUnitBars(hp: number, maxHp: number, resources?: readonly StageResource[]): StageBar[] {
  const bars: StageBar[] = [
    {
      key: 'hp',
      label: '生命',
      current: toDisplayAmount(hp),
      max: toDisplayAmount(maxHp),
      percent: clampHpPercent(hp, maxHp),
      tone: 'hp',
    },
  ];
  const primary = (resources ?? []).find(item => item && Number.isFinite(item.max) && item.max > 0);
  if (primary) {
    const current = toDisplayAmount(primary.current);
    const max = toDisplayAmount(primary.max);
    bars.push({
      key: `res:${primary.type}`,
      label: primary.label || '资源',
      current,
      max,
      percent: max > 0 ? Math.min(1, Math.max(0, current / max)) : 0,
      tone: primary.type === 'mana' ? 'mp' : 'resource',
    });
  }
  return bars;
}

/** 舞台取景结果（相机摆放参数，装配层直接拿来用） */
export interface StageFraming {
  /** 相机世界坐标 */
  position: [number, number, number];
  /** 注视点 */
  lookAt: [number, number, number];
  /** 相机到注视点的距离（真机调参与单测断言用） */
  distance: number;
}

/** 夹取到合法范围的竖直视野角（度） */
function safeFov(fovDeg: number): number {
  return Number.isFinite(fovDeg) ? Math.min(90, Math.max(20, fovDeg)) : 42;
}

/** 夹取到合法范围的宽高比 */
function safeAspect(aspect: number): number {
  return Number.isFinite(aspect) && aspect > 0.4 ? Math.min(8, aspect) : 1.6;
}

/**
 * 按全场单位算出"把两军都框进画面且人物尽量大"的相机位（纯函数）
 *
 * 旧实现把相机固定在 z = 11.5 / y = 4.6，两个毛病：人物只占画面高度约 18%（真机验收
 * 反馈"太小"），且敌人一变多就不再居中。这里按"最外侧单位 + 最高模型头顶标签"反解
 * 距离，再夹在 [MIN_FRAME_DISTANCE, MAX_FRAME_DISTANCE] 之间，远近都不会失控。
 *
 * @param units - `planStageUnits` 的产物
 * @param fovDeg - 相机竖直视野角（度）
 * @param aspect - 画布宽高比（战斗舞台是宽扁条，横向通常不是约束）
 */
export function planStageFraming(units: readonly StageUnit[], fovDeg: number, aspect: number): StageFraming {
  const lookAt = stageCameraTarget([...units]);
  if (!units.length) {
    const distance = MIN_FRAME_DISTANCE;
    return { position: [0, lookAt[1] + distance * CAMERA_ELEVATION_RATIO, distance], lookAt, distance };
  }

  let halfWidth = 1.6;
  let top = 1;
  for (const unit of units) {
    halfWidth = Math.max(halfWidth, Math.abs(unit.position[0] - lookAt[0]) + UNIT_HALF_WIDTH);
    // 用放大后的可见身高：矮怪被撑到 MIN_VISIBLE_HEIGHT 后取景也要把它整个框进来
    top = Math.max(top, stageVisibleHeight(unit) + LABEL_HEADROOM);
  }

  const tan = Math.tan((safeFov(fovDeg) * Math.PI) / 360);
  const verticalNeed = Math.max(top - lookAt[1], 1.2) * FRAME_MARGIN;
  const byHeight = verticalNeed / tan;
  const byWidth = (halfWidth * FRAME_MARGIN) / (tan * safeAspect(aspect));
  const distance = Math.min(MAX_FRAME_DISTANCE, Math.max(MIN_FRAME_DISTANCE, Math.max(byHeight, byWidth)));
  const elevation = distance * CAMERA_ELEVATION_RATIO;
  const forward = Math.sqrt(Math.max(0.01, distance * distance - elevation * elevation));

  return {
    position: [lookAt[0], lookAt[1] + elevation, lookAt[2] + forward],
    lookAt,
    distance,
  };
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

/**
 * 舞台相机注视点（两军之中）—— 取**包围盒中点**而不是单位均值
 *
 * 敌我数量天然不对称（我方 1 人 + 敌方 3 人很常见）。均值会被单位多的那一侧拽偏：
 * 实测三敌一我时均值把注视点拖到 x = 1.7，孤身在左的玩家于是离注视点 5.1 远，
 * `planStageFraming` 的半宽被这条"人物与空位之间的距离"撑大，相机退到 7.86，
 * 最高的人物只占画面 29.1%（真机验收第 4 轮 A 项 FAIL）。
 * 包围盒中点只关心"最外侧的两个单位在哪"，半宽从 5.85 降到 5.2，人物回到三成以上。
 */
export function stageCameraTarget(units: readonly StageUnit[]): [number, number, number] {
  if (!units.length) return [0, 0.8, 0];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const unit of units) {
    const [x, , z] = unit.position;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [(minX + maxX) / 2, 0.8, (minZ + maxZ) / 2];
}
