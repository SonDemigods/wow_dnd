/**
 * @fileoverview 3D 战斗舞台站位投影
 * @description 3D 化改造 D2：把战斗状态投影成"谁站在哪里、朝向哪、血条多少"，
 *   渲染层只消费投影结果。数据源走**快照接口**而不是直连 combatStore，
 *   因此本机战斗（combatStore）与联机镜像（net mirrorStore）可以共用同一个舞台组件
 *   —— 两边各自把状态适配成 `CombatStageSnapshot` 即可。
 * @module components/three/composables/useCombatStage
 */

import { characterEquipAttachments, resolveCharacterModel, resolveEnemyModel, resolveModel } from '../registry/ModelRegistry';
import type { ModelAttachment } from '../registry/ModelRegistry';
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
 * 相邻档位的垂直错位（像素），同时用作头顶标签的估算盒高
 *
 * 错位量必须**大于最高标签的自身高度**，两个矩形才真的在竖直方向分开；最高的标签是
 * "名字 + 生命 + 主资源"三行 ≈ 45px（真机验收第二轮：三敌屏幕间距仅 48px、标签宽
 * 109px，矩形两两相交）。
 *
 * 口径变更（D4）：不再固定"奇偶两档"。屏幕位置只有投影后才知道，因此改由
 * `planLabelLifts` 每帧按**实际屏幕位置 + 估算标签宽度**贪心分档，档位上限再由
 * "头顶到舞台顶的竖直余量"决定（见 `LABEL_MAX_TIERS`）—— 宽屏挤得开就全部同高，
 * 窄屏挤不开才逐档抬高。常量本身既是步长也是盒高，二者本就该相等。
 */
export const LABEL_STAGGER_PX = 46;
/** 头顶标签最多分几档（再往上抬就顶出舞台，宁可轻微压住也不要看不全） */
export const LABEL_MAX_TIERS = 4;
/** 标签顶到舞台上沿的最小余量（像素） */
export const LABEL_TOP_MARGIN_PX = 4;
/** 同一档内两个标签之间至少保留的水平间隙（像素） */
export const LABEL_GAP_PX = 6;
/** 中文/名字按整宽估（11px 字号下的 CJK 字宽） */
const LABEL_CJK_CHAR_PX = 11;
/** 标签内边距（左右各 6px） */
const LABEL_PAD_PX = 12;
/** 资源条轨道的最小宽度（像素，与样式里的 min-width 同源） */
const LABEL_BAR_TRACK_PX = 34;
/** 紧凑档下资源条轨道的宽度（像素，窄屏让位给名字） */
const LABEL_BAR_TRACK_COMPACT_PX = 22;
/** 资源条数值段的宽度（按"120/200"这类三位数对估，10px 字号下的数字半宽 × 7 字） */
const LABEL_AMOUNT_PX = 42;
/**
 * 窄舞台阈值（像素）
 *
 * 手机竖屏下战斗舞台只有 ~360px 宽，而标签是固定像素的 DOM 覆盖层：同样的站位在
 * 2560 宽屏上绰绰有余的间距，在这里连一个标签都塞不下。低于该宽度就换紧凑排布
 * （字号降一档、资源条隐藏"生命/法力"字样、轨道收窄），先保证横向不互相压住。
 */
export const NARROW_STAGE_PX = 560;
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

/** 窄舞台判定（纯函数）：容器宽低于阈值就用紧凑标签排布，脏值按宽屏处理 */
export function shouldCompactLabels(canvasWidth: number): boolean {
  return Number.isFinite(canvasWidth) && canvasWidth > 0 && canvasWidth < NARROW_STAGE_PX;
}

/** 估宽用的最小文本单元（只需要 label 一个字段，方便调用方传 StageBar） */
export interface LabelText {
  label: string;
}

/** 文本估宽：CJK 整宽、数字半宽（取字符数的较大者，宁可高估也不要压住） */
function estimateTextWidth(text: string, perChar: number): number {
  return Math.max(0, Math.round(String(text ?? '').length * perChar));
}

/**
 * 头顶标签的估算宽度（像素）
 *
 * 标签宽度由内容撑开（`.unit-label` 不给 min-width），排布时必须先知道它有多宽才能
 * 判断两个标签会不会横向压住。宽度取"名字"与"最宽的一条资源条"两者的较大者再加内边距；
 * 资源条是 `名称 + 轨道 + 数值` 三段，紧凑档去掉名称、轨道收窄。
 */
export function estimateLabelWidth(label: string, bars: readonly LabelText[], compact: boolean): number {
  const name = estimateTextWidth(label, LABEL_CJK_CHAR_PX);
  let bar = 0;
  for (const item of bars) {
    if (!item) continue;
    const text = estimateTextWidth(item.label, LABEL_CJK_CHAR_PX);
    const track = compact ? LABEL_BAR_TRACK_COMPACT_PX : LABEL_BAR_TRACK_PX;
    // 数值按"三位数 / 三位数"估（120/200 ≈ 42px），三段之间还有两个 3px 间隙
    bar = Math.max(bar, (compact ? 0 : text) + track + LABEL_AMOUNT_PX + 6);
  }
  return Math.max(name, bar) + LABEL_PAD_PX;
}

/** 一个头顶标签的排布输入（投影后的屏幕位置 + 估算宽度） */
export interface LabelSlot {
  /** 标签中心的屏幕 X（未投影时为 NaN，此时不抬升） */
  x: number;
  /** 头顶投影点的屏幕 Y，标签从这里向上抬 */
  headY: number;
  /** 估算宽度（像素） */
  width: number;
}

/** 该头顶点最多允许抬到第几档（抬出舞台就没有意义了） */
function allowedTiers(headY: number, stageHeight: number): number {
  const room = Math.min(stageHeight, headY) - LABEL_TOP_MARGIN_PX - LABEL_STAGGER_PX;
  return Math.max(1, Math.min(LABEL_MAX_TIERS, Math.floor(room / LABEL_STAGGER_PX) + 1));
}

/**
 * 头顶标签的垂直错位排布（纯函数，D4 窄视口核心）
 *
 * 贪心分档：按屏幕 X 从左到右逐个放，能放进"同档内互不压住"的最低档就放它；
 * 一档都放不下时选冲突最少的档（宁可轻微压住，也不把标签顶出舞台顶）。
 *
 * 与旧的"奇偶两档"相比：宽屏单位开得下 → 全部同档同高，不再无谓抬高；
 * 窄屏挤不下 → 自动多用几档，且受 `allowedTiers` 的竖直预算约束。
 */
export function planLabelLifts(slots: readonly LabelSlot[], stageHeight: number): number[] {
  const lifts = new Array<number>(slots.length).fill(0);
  const height = Number.isFinite(stageHeight) && stageHeight > 0 ? stageHeight : 0;
  if (!height) return lifts;

  const order = slots
    .map((slot, index) => ({ slot, index }))
    .filter(item => Number.isFinite(item.slot.x) && Number.isFinite(item.slot.headY) && item.slot.width > 0)
    .sort((a, b) => a.slot.x - b.slot.x)
    .map(item => item.index);
  if (!order.length) return lifts;

  const tiers: number[][] = [];
  const overlaps = (a: LabelSlot, b: LabelSlot): boolean =>
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 + LABEL_GAP_PX;

  for (const index of order) {
    const slot = slots[index];
    const maxTier = allowedTiers(slot.headY, height);
    let chosen = -1;
    let bestConflicts = Number.POSITIVE_INFINITY;
    for (let tier = 0; tier < maxTier; tier += 1) {
      const members = tiers[tier];
      let conflicts = 0;
      if (members) {
        for (const other of members) {
          if (overlaps(slot, slots[other])) conflicts += 1;
        }
      }
      if (conflicts === 0) {
        chosen = tier;
        break;
      }
      if (conflicts < bestConflicts) {
        bestConflicts = conflicts;
        chosen = tier;
      }
    }
    if (chosen < 0) chosen = 0;
    if (!tiers[chosen]) tiers[chosen] = [];
    tiers[chosen].push(index);
    lifts[index] = chosen * LABEL_STAGGER_PX;
  }
  return lifts;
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
  /**
   * 挂件挂载清单（角色按已穿戴三槽产出；怪物 / 宠物 / 未穿戴一律为空）
   *
   * 与 `entry` 同源于 `resolveCharacterModel`，只是把被丢掉的那三件（武器 / 盾 / 头盔）
   * 也带给渲染层。挂在本体身上，故随本体的 `scale`（矮怪放大）与 `facing` 一起变换。
   */
  attachments?: ModelAttachment[];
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
  /**
   * 是否可被点选为攻击目标（存活的敌方**非宠物**单位）
   *
   * 判据放在站位层而不是渲染组件里：这条规则必须与 2D 侧「敌方列表用 `!u.pet` 过滤」
   * 同源，而且要能在纯函数单测里钉住。对手的宠物在房主引擎里虽是敌人实体，
   * 但这个游戏里打不到它 —— 给它一个热区等于发一个点了没反应的按钮。
   */
  selectable: boolean;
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

/**
 * 舞台上的宠物单位（除 `CombatStageSnapshot.pet` 那条以外的宠物）
 *
 * 本机路径不用这个字段（出战宠永远走 `pet`）。联机镜像必须用它：
 * 房主引擎里**所有**宠物都是敌人实体，镜像若照搬进 `enemies`，队友的宠物与
 * 对手的宠物就会站到对面去、还被渲染成可点选的进攻目标（协作侧房主守卫会拒
 * 这类意图，等于给玩家一个点了也打不出的按钮）。带上 `side` 才能按归属归位。
 */
export interface StagePetEntry {
  /** 单位键（联机取房主侧的宠物敌人实例 ID，一位玩家至多一只存活宠） */
  id: string;
  /** 模型 id（宠物类型）；解析不到时由 Registry 落显式占位 */
  petId: string;
  name: string;
  hp: number;
  maxHp: number;
  alive?: boolean;
  /** 归属侧：决定站哪条站位带、能否被点选 */
  side: 'ally' | 'enemy';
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
    /**
     * 敌方实体的种类（缺省 `monster`）
     *
     * 对战镜像需要它：客侧玩家在房主引擎里挂在**敌人列表**里（那是房主权威引擎的
     * 布局，不是视角结论），照 `monster` 解析会把一个玩家渲染成红色晶体。
     * 标成 `character` 后按人形兜底外观渲染。
     */
    kind?: 'monster' | 'character';
  }>;
  /** 宠物（当前出战的一只） */
  pet?: { petId: string; name: string; hp: number; maxHp: number; alive?: boolean } | null;
  /** 其它宠物（联机：队友宠 / 对手宠），见 `StagePetEntry`；本机路径不填 */
  pets?: StagePetEntry[];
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

/** 角色挂件挂载清单（怪物 / 宠物没有挂件可言；角色按已穿戴三槽产出，空槽不进清单） */
function unitAttachments(unit: StageUnitInput): ModelAttachment[] {
  if (unit.kind !== 'character') return [];
  return characterEquipAttachments(
    resolveCharacterModel(unit.modelId || 'human', unit.classId ?? '', unit.equipment ?? {}),
  );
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
 * - 死亡单位保留在队列里（`alive: false`），由渲染层播放倒地动画后随收尾保留窗一起
 *   退场（保留窗与倒地映射见 `useCombatStage3D` 的 `STAGE_END_HOLD_MS` / `fallTransform`），
 *   避免"人凭空消失"。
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

  for (const companion of snapshot.pets ?? []) {
    inputs.push({
      unitId: companion.id,
      side: companion.side,
      kind: 'pet',
      modelId: companion.petId,
      label: companion.name,
      hp: companion.hp,
      maxHp: companion.maxHp,
      alive: companion.alive ?? true,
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
    const humanoid = enemy.kind === 'character';
    inputs.push({
      unitId: enemy.id,
      side: 'enemy',
      kind: humanoid ? 'character' : 'monster',
      // 人形敌方（对战里的对手化身）没有外观字段过网，按默认人形渲染
      modelId: humanoid ? 'human' : enemy.dataId ?? enemy.id,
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
      const attachments = unitAttachments(unit);
      return {
        unitId: unit.unitId,
        side,
        kind: unit.kind,
        label: unit.label,
        entry,
        // 只在真穿了东西时才带这个字段：怪物 / 宠物 / 空槽一律不给空数组占位
        ...(attachments.length ? { attachments } : {}),
        position: [center + offset, 0, depth],
        facing: side === 'ally' ? FACING_RIGHT : FACING_LEFT,
        hpPercent: clampHpPercent(unit.hp, unit.maxHp),
        alive: unit.alive,
        acting: snapshot.activeUnitId === unit.unitId,
        selectable: side === 'enemy' && unit.alive && unit.kind !== 'pet',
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

// ==================== 舞台身份层（氛围道具） ====================

/**
 * 舞台氛围道具的摆位（2026-12-10 战斗舞台身份批次）
 *
 * 起因是这一组真机数据：镜头里的可见地面只到 z ≈ +2.5、横向只到 x = ±3.6（相机距离
 * 5.88、fov 42、宽高比 2.25 反解出来的四个下边角点），而地台本身宽 26 深 14 ——
 * 于是画面下沿那一整片是**地台远端的硬边**（z = −7 那条直线），硬边以上是纯背景色。
 * 地台表面六个采样窗的色桶数清一色为 **1**（均值 72~75、红蓝差 −46 到 −47），
 * 后场两个窗量到 (13,13,22)、覆盖率 0%。合起来就是人工验收说的那句话：
 * "灯够亮之后，像桌面上摆了两个玩具"。
 *
 * 三层各治一件事，位置全部是常量或哈希，**与战斗状态无关**（一场仗里道具不该挪位置）：
 * - 火盆：两军外侧各一只，给全台唯一的暖色发光源（改前满图红蓝差 −33.9，无一处是暖的）；
 * - 残柱：沿远端一排，柱顶抬到 y ≈ 2.1 高出原来的硬边，把"黑幕前的桌面"变成场地；
 * - 碎石：在可见地面带上按哈希铺若干簇贴地碎石，补地面纹理（改前那是一片纯色）。
 */

/** 氛围道具类别（同时决定它是否参与投影、是否受低画质档裁剪） */
export type StagePropKind = 'brazier' | 'monolith' | 'grit';

/** 一件挂上舞台的氛围道具 */
export interface StagePropItem {
  /** 稳定键（`v-for` 用，绝不能用随机数或数组下标之外的可变值） */
  key: string;
  kind: StagePropKind;
  /** `prop` 命名空间下的登记 id（渲染层用它 `resolveModel('prop', modelId)`） */
  modelId: string;
  position: [number, number, number];
  rotationY: number;
  /**
   * 实例缩放（缺省 1）
   *
   * 只为**消重**而存在：第一轮六根残柱同尺寸同形，真机截图里读出来是一排复制粘贴的
   * 墓碑栅栏。同一份配方靠 ±20% 的缩放错开，比再写两条配方便宜得多，也更符合"残柱
   * 本来就有高有矮"。绝不用它去改观感水位（守卫钉在 0.75~1.3）。
   */
  scale: number;
  /**
   * 是否参与投影
   *
   * 只有火盆投影：它有 1.16 的身高，一道落在地台上的铁脚影子能把"摆在场上"这件事说实。
   * 残柱与碎石一律不投影 —— 残柱在远端，投影会把阴影甩进两军的站位带；碎石是贴地件，
   * 自己压自己脚下那圈像素，只会把刚补上的地面纹理糊成黑斑（与探索侧装饰层同一条理由）。
   */
  castShadow: boolean;
}

/** 火盆的横向位置（两军外侧）。取 4.3 而不是站位带外的 5+：真机可见地面横向只有 ±3.6，
 *  但那是**画面下沿**（z = +2.5）的宽度；火盆摆在 z = −3.6，同一条视线在更远处摊得更开，
 *  ±4.3 落在画面内且不与任何单位重叠。 */
export const STAGE_BRAZIER_X = 4.3;
/** 火盆的进深：略在单位身后，既不被两军整个挡住，又不至于挡在两军中间那条对峙线上 */
export const STAGE_BRAZIER_Z = -3.6;
/** 残柱排的进深（改前这里是纯背景，两个后场窗量到 13,13,22 / 覆盖率 0%） */
export const STAGE_MONOLITH_Z = -6.3;
/** 残柱的横向位置（左右对称但数值不对称，避免整排像复制粘贴） */
export const STAGE_MONOLITH_XS: readonly number[] = [-8.6, -5.8, -3.0, 3.0, 5.9, 8.5];
/** 碎石铺点网格的列数与行数（世界 X / Z），格距见下面两个常量 */
export const STAGE_GRIT_COLS = 11;
export const STAGE_GRIT_ROWS = 6;
/** 碎石网格的起点与格距 */
export const STAGE_GRIT_X0 = -8.4;
export const STAGE_GRIT_Z0 = -5.6;
export const STAGE_GRIT_DX = 1.55;
export const STAGE_GRIT_DZ = 1.4;
/** 碎石簇的数量上限（件数封顶：一簇 5 件，再多就是拿帧率换纹理） */
export const MAX_STAGE_GRIT = 10;
/** 碎石不得进入的进深带（|z| 小于该值就是两军脚下，碎石会从模型脚边戳出来） */
export const STAGE_GRIT_LANE_ABS_Z = 1.2;
/** 碎石与火盆 / 残柱的最小水平距离（免得碎石从道具身体里长出来） */
export const STAGE_GRIT_MIN_CLEARANCE = 0.95;

/**
 * 碎石格子的确定性哈希（0~1）
 *
 * 必须确定性：`stageProps` 是 computed，站位一变就整表重算，用 `Math.random()` 会让
 * 碎石每帧换位置（画面闪烁）。与探索侧 `decorCellHit` 同一条纪律，只是这里要的是
 * **可排序的标量**（按哈希值取最小的 N 个格子），而不是一次性的布尔命中。
 */
export function stageCellHash01(i: number, j: number): number {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/**
 * 摆出舞台氛围道具（纯函数，同参数必得同一份清单）
 *
 * @param gritCount 碎石簇数量（0 = 不铺；超过上限按上限截断）—— 由画质档决定，
 *   低画质档传 0（铺点层最先砍，火盆与残柱是身份锚点，砍掉等于这批没做）
 */
export function planStageProps(gritCount: number = MAX_STAGE_GRIT): StagePropItem[] {
  const items: StagePropItem[] = [];

  for (const side of [-1, 1] as const) {
    items.push({
      key: `brazier-${side}`,
      kind: 'brazier',
      modelId: 'stage_brazier',
      position: [side * STAGE_BRAZIER_X, 0, STAGE_BRAZIER_Z],
      // 两只盆口稍稍朝向场地中心：完全同朝向时两只火盆像镜像复制
      rotationY: side < 0 ? 0.32 : -0.28,
      scale: 1,
      castShadow: true,
    });
  }

  STAGE_MONOLITH_XS.forEach((x, index) => {
    // 进深按列做 ±0.42 的错落，一整排同进深的柱子会读成一面墙
    const z = STAGE_MONOLITH_Z + (index % 3) * 0.42 - 0.42;
    // 高度与朝向都按列错开：第一轮六根同尺寸同形，真机上是一排复制粘贴的墓碑
    const h = stageCellHash01(index, 7);
    items.push({
      key: `monolith-${index}`,
      kind: 'monolith',
      modelId: 'stage_monolith',
      position: [x, 0, z],
      // 15° 一档而不是 45° 一档：45° 档里柱身的正面对称，转过去也看不出转了
      rotationY: ((index * 7) % 24) * (Math.PI / 12),
      scale: 0.78 + h * 0.42,
      castShadow: false,
    });
  });

  const wanted = Math.max(0, Math.min(MAX_STAGE_GRIT, Math.floor(Number.isFinite(gritCount) ? gritCount : 0)));
  if (wanted > 0) {
    const blockers: Array<[number, number]> = items.map(item => [item.position[0], item.position[2]]);
    const cells: Array<{ i: number; j: number; h: number }> = [];
    for (let j = 0; j < STAGE_GRIT_ROWS; j += 1) {
      const z = STAGE_GRIT_Z0 + j * STAGE_GRIT_DZ;
      if (Math.abs(z) < STAGE_GRIT_LANE_ABS_Z) continue;
      for (let i = 0; i < STAGE_GRIT_COLS; i += 1) {
        const x = STAGE_GRIT_X0 + i * STAGE_GRIT_DX;
        if (Math.abs(x) < 0.45) continue; // 中线接缝上不放，放了就把那条线打断
        if (blockers.some(([bx, bz]) => Math.abs(bx - x) < STAGE_GRIT_MIN_CLEARANCE && Math.abs(bz - z) < STAGE_GRIT_MIN_CLEARANCE)) continue;
        cells.push({ i, j, h: stageCellHash01(i, j) });
      }
    }
    // 按哈希升序取前 N 个：位置与散布都由哈希决定，重算永远得到同一批
    cells.sort((a, b) => a.h - b.h);
    for (const cell of cells.slice(0, wanted)) {
      const x = STAGE_GRIT_X0 + cell.i * STAGE_GRIT_DX;
      const z = STAGE_GRIT_Z0 + cell.j * STAGE_GRIT_DZ;
      items.push({
        key: `grit-${cell.i},${cell.j}`,
        kind: 'grit',
        modelId: 'stage_grit',
        position: [x, 0, z],
        rotationY: ((cell.i * 7 + cell.j * 13) % 8) * (Math.PI / 4),
        scale: 0.8 + cell.h * 0.5,
        castShadow: false,
      });
    }
  }

  return items;
}
