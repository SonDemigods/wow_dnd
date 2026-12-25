<template>
  <div class="character-overview" v-if="character">
    <div class="character-basic">
      <div class="char-row">
        <div class="char-avatar">
          <BaseIcon :name="getRaceIcon(character.raceId)" :size="28" />
        </div>
        <div class="char-main-info">
          <div class="char-name">{{ character.name }}</div>
          <div class="char-level">Lv.{{ character.level }}</div>
        </div>
      </div>
      <div class="char-details">
        <Tag type="faction" :text="getFactionName(character.factionId)" :color="getFactionColor(character.factionId)" />
        <Tag type="race" :text="getRaceName(character.raceId)" />
        <Tag type="class" :text="getClassName(character.classId)" :color="getClassColor(character.classId)" />
      </div>
      <!-- 3D 预览小窗：展示当前角色的种族职业体 + 已穿戴武器 / 盾 / 头盔挂件；
           2D 档或设备不支持时整块不渲染，上方 2D 头像照常显示 -->
      <div v-if="previewIn3D && previewEntry" class="char-preview">
        <ModelViewer :entry="previewEntry" :attachments="previewAttachments" :height-px="220" />
      </div>
    </div>

    <!-- 次级属性 -->
    <div class="secondary-section">
      <h3>次级属性</h3>
      <div class="secondary-grid">
        <div class="secondary-item attack">
          <BaseIcon name="sword-clash" gradient="physical" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">物理强度</div>
            <div class="secondary-value">{{ attributes.physicalAttack }}</div>
          </div>
        </div>
        <div class="secondary-item defense">
          <BaseIcon name="shield" gradient="earth" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">物理韧性</div>
            <div class="secondary-value">{{ attributes.physicalDefense }}</div>
          </div>
        </div>
        <div class="secondary-item magic-attack">
          <BaseIcon name="magic-swirl" gradient="magic" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">魔法强度</div>
            <div class="secondary-value">{{ attributes.magicAttack }}</div>
          </div>
        </div>
        <div class="secondary-item magic-defense">
          <BaseIcon name="magic-shield" gradient="magic" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">魔法韧性</div>
            <div class="secondary-value">{{ attributes.magicDefense }}</div>
          </div>
        </div>
        <div class="secondary-item crit" :title="critTooltip">
          <BaseIcon name="explosion-rays" gradient="crit" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">暴击率</div>
            <div class="secondary-value">{{ critChance }}<span class="pct-suffix">%</span></div>
          </div>
        </div>
        <div class="secondary-item dodge" :title="dodgeTooltip">
          <BaseIcon name="dodge" gradient="dodge" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">闪避率</div>
            <div class="secondary-value">{{ dodgeChance }}<span class="pct-suffix">%</span></div>
          </div>
        </div>
        <div class="secondary-item heal" :title="healTooltip">
          <BaseIcon name="healing" gradient="heal" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">治疗增效</div>
            <div class="secondary-value">{{ healBonus }}<span class="pct-suffix">%</span></div>
          </div>
        </div>
      </div>
      <div class="resource-stats">
        <div class="resource-item">
          <BaseIcon name="health-normal" gradient="blood" :size="16" />
          <span class="resource-label">最大生命</span>
          <span class="resource-value">{{ attributes.maxHp }}</span>
        </div>
        <div v-if="showManaBar" class="resource-item">
          <BaseIcon name="magic-palm" gradient="mana" :size="16" />
          <span class="resource-label">最大法力</span>
          <span class="resource-value">{{ attributes.maxMana }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 角色概览面板（无 BasePopup 外壳）
 * @description 展示角色基本信息（头像/名/等级/阵营种族职业 Tag）与次级属性网格。
 *              资源条（HP/MP/经验）已删除——与 GameMain 顶部 HUD 重复。
 *
 *              P21-012 / P21-059：次级属性里的暴击率、闪避率、治疗增效不再直接显示
 *              `attributes.*`（只由主属性派生），改为各走战斗结算的同一个合成函数
 *              （`resolvePlayerCritChance` / `resolvePlayerDodgeChancePoints` /
 *              `resolvePlayerHealBonusPercent`）——面板显示的数就是判定与结算用的数，
 *              职业被动 / 已选天赋 / 已穿套装三类词条不再只进结算不进面板。
 *              三项均带悬浮提示，给出各来源的贡献值。
 */
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import { useCharacterStore } from '@/modules/character';
import { useModelPreview3D, toCharacterEquipSummary, characterPreviewEntry, characterPreviewAttachments } from '@/composables/useModelPreview';
import type { Attributes, PassiveSkill } from '@/modules/character';
import { useTalentStore } from '@/modules/character/talents';
import { useBaseStore } from '@/modules/base';
import { useEquipmentStore } from '@/modules/equipment';
import { configCache } from '@/modules/config';
import { ResourceSystemFactory } from '@/modules/combat/resources';
import {
  flattenStatModifierGroups,
  playerStatModifierGroups,
  resolvePlayerHealBonusPercent,
  setPassiveModifiers,
} from '@/modules/combat/composables/helpers/playerStatModifiers';
import { extractCritChancePoints, resolvePlayerCritChance } from '@/modules/combat/composables/helpers/critCalc';
import { resolvePlayerDodgeChancePoints } from '@/modules/combat/composables/helpers/dodgeCalc';
// 深路径 import：不经 `effects` 桶文件，避免把整个效果层拉进面板的依赖图
import { extractDodgeChancePoints, extractHealBonusPoints } from '@/modules/combat/effects/statModifierKeys';
import { errorHandler } from '@/services/ErrorHandler';
import { useToast } from '@/composables/useToast';
import Tag from '../../common/Tag.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import Scene3DStatus from '@/components/common/Scene3DStatus.vue';

const characterStore = useCharacterStore();
const baseStore = useBaseStore();
const talentStore = useTalentStore();
const equipmentStore = useEquipmentStore();
const toast = useToast();

const character = computed(() => characterStore.character);
const attributes = computed<Attributes>(() => characterStore.attributes);

/**
 * 3D 预览窗（D3）：懒加载渲染层的通用预览组件，避免把 three + TresJS 静态拉进本弹窗 chunk。
 * 占位用的 Scene3DStatus 是 common 下的纯 DOM 组件（不 import 任何 three / TresJS），
 * 因此可以静态引用；D4 起加载态有旋转指示、失败态有重新加载与"切回 2D"指引。
 * 只有 3D 档真正可用（最终档位 3D 且设备支持 WebGL2）且已创建角色时才挂载，
 * 否则下面的头像 / 图标按 2D 原样显示。取数沿用本面板既有的 characterStore（种族 / 职业）
 * 与 equipmentStore（已穿戴三槽挂件），不新增取数路径。
 */
const ModelViewer = defineAsyncComponent({
  loader: () => import('@/components/three/ModelViewer.vue'),
  loadingComponent: Scene3DStatus,
  errorComponent: Scene3DStatus,
  delay: 200,
  timeout: 20000,
});
const previewIn3D = useModelPreview3D();
/** 已穿戴摘要（武器 / 盾 / 头盔三槽）：本体与挂件两条投影共用同一份，避免两处取数口径分叉 */
const previewEquip = computed(() => toCharacterEquipSummary(equipmentStore.equipment));
const previewEntry = computed(() =>
  characterPreviewEntry(
    character.value?.raceId,
    character.value?.classId,
    previewEquip.value,
  ),
);
/** 已穿戴挂件的挂载清单（换装 / 卸装立即反映到预览窗；三槽全空时是空数组，一件都不挂） */
const previewAttachments = computed(() =>
  characterPreviewAttachments(
    character.value?.raceId,
    character.value?.classId,
    previewEquip.value,
  ),
);
const showManaBar = computed(() => !ResourceSystemFactory.replacesMana(character.value?.classId || ''));

/**
 * 职业被动列表（战斗外需自行加载被动配置）
 *
 * 战斗内由 `usePassiveSkills.loadPassives()` 在开战时加载，面板侧没有那个实例，
 * 故在此加载同一份缓存。加载失败按空列表降级，与战斗内「宁可不带被动开局，
 * 也不能沿用上一场/上一职业被动」同一口径。
 */
const passives = ref<PassiveSkill[]>([]);

/** 词条分组（被动 / 天赋 / 套装 / 附魔）：与战斗结算共用 playerStatModifiers 的构造函数 */
const statModifierGroups = computed(() => playerStatModifierGroups({
  passives: passives.value,
  talents: talentStore.effectSummary.statModifiers,
  sets: equipmentStore.activeSetBonuses,
  // C3：附魔词条第四来源，面板与战斗结算同源
  enchants: equipmentStore.equippedEnchantModifiers,
  condition: {
    hpRatio: characterStore.maxHp > 0 ? characterStore.hp / characterStore.maxHp : 0,
    mpRatio: characterStore.maxMana > 0 ? characterStore.mana / characterStore.maxMana : 0,
  },
}));

/** 词条扁平列表（顺序：被动 → 天赋 → 套装，由共用函数负责） */
const statModifiers = computed(() => flattenStatModifierGroups(statModifierGroups.value));

/** 套装 `passive` 聚合：治疗加成只在这里拿得到（它不进 `stat_modifier` 词条） */
const setAggregates = computed(() => setPassiveModifiers(equipmentStore.activeSetBonuses));

/**
 * 展示侧取整统一用四舍五入
 *
 * 三个来源都是整数百分点（基础值由 `Math.floor` 派生，词条与套装配置都是两位小数×100），
 * 但 `0.29 × 100 = 28.999999999999996` 这类浮点尾数用向下取整会少显示一个百分点，
 * 而钳制（`[0,100]` / 治疗乘区无上限）由各自的同源函数负责，此处只做显示格式化。
 */

/** 面板暴击率 = 战斗结算的暴击率（同一个 `resolvePlayerCritChance`） */
const critChance = computed(() => Math.round(resolvePlayerCritChance(attributes.value, statModifiers.value)));

/** 面板闪避率 = 受击判定的闪避率（P21-059，同一个 `resolvePlayerDodgeChancePoints`） */
const dodgeChance = computed(() => Math.round(resolvePlayerDodgeChancePoints(attributes.value, statModifiers.value)));

/** 面板治疗增效 = 治疗量乘区（P21-059，同一个 `resolvePlayerHealBonusPercent`） */
const healBonus = computed(() => Math.round(
  resolvePlayerHealBonusPercent(attributes.value, statModifiers.value, setAggregates.value.healBonus),
));

/** 百分点文案（去掉浮点尾数，如 8.000000000000002 → 8） */
function pointsText(points: number): string {
  return String(Math.round(points * 100) / 100);
}

/**
 * 来源分解提示：只列非零来源
 *
 * 合计行刻意不写——把「基础 + 各来源」再自己加一遍就等于在展示侧复制一次合成算式，
 * 那正是本文件要消灭的东西。合计只由同源函数产出。
 */
function sourceTooltip(title: string, base: number, contributed: Array<[string, number]>): string {
  const parts = [`基础 ${base}%`];
  for (const [label, points] of contributed) {
    if (points !== 0) parts.push(`${label} +${pointsText(points)}%`);
  }
  return `${title}：${parts.join(' ｜ ')}`;
}

const critTooltip = computed(() => {
  const g = statModifierGroups.value;
  return sourceTooltip('暴击率（与战斗结算同源）', attributes.value.critChance, [
    ['被动', extractCritChancePoints(g.passive)],
    ['天赋', extractCritChancePoints(g.talent)],
    ['套装', extractCritChancePoints(g.set)],
    ['附魔', extractCritChancePoints(g.enchant)],
  ]);
});

const dodgeTooltip = computed(() => {
  const g = statModifierGroups.value;
  return sourceTooltip('闪避率（与受击判定同源）', attributes.value.dodgeChance, [
    ['被动', extractDodgeChancePoints(g.passive)],
    ['天赋', extractDodgeChancePoints(g.talent)],
    ['套装', extractDodgeChancePoints(g.set)],
    ['附魔', extractDodgeChancePoints(g.enchant)],
  ]);
});

/** 治疗加成三源：面板 / 词条 / 套装（套装是加性小数，×100 与同源函数同式） */
const healTooltip = computed(() => {
  const g = statModifierGroups.value;
  return sourceTooltip('治疗增效（与治疗量乘区同源）', attributes.value.healBonus, [
    ['被动', extractHealBonusPoints(g.passive)],
    ['天赋', extractHealBonusPoints(g.talent)],
    ['套装', setAggregates.value.healBonus * 100],
    ['附魔', extractHealBonusPoints(g.enchant)],
  ]);
});

const factions = computed(() => baseStore.factions);
const races = computed(() => baseStore.races);
const classes = computed(() => baseStore.classes);

function getRaceIcon(raceId: string) {
  return races.value.find(r => r.id === raceId)?.icon || 'person';
}
function getRaceName(raceId: string) {
  return races.value.find(r => r.id === raceId)?.name || '';
}
function getFactionName(factionId: string) {
  return factions.value.find(f => f.id === factionId)?.name || '';
}
function getFactionColor(factionId: string) {
  return factions.value.find(f => f.id === factionId)?.color || '#9d9d9d';
}
function getClassName(classId: string) {
  return classes.value.find(c => c.id === classId)?.name || '';
}
function getClassColor(classId: string) {
  return classes.value.find(c => c.id === classId)?.color || '#9d9d9d';
}

async function loadData() {
  try {
    await baseStore.loadAllData();
  } catch (e) {
    console.error('[CharacterOverview] loadData 失败:', e);
    errorHandler.report(e);
    toast.show({ message: '加载角色数据失败，请重试', type: 'danger' });
  }
}

/** 加载被动配置（P21-012：面板要在战斗外复现结算词条列表，缺它只能少算被动那一档） */
async function loadPassives() {
  try {
    await configCache.loadPassives();
    passives.value = character.value ? configCache.getPassivesByClassId(character.value.classId) : [];
  } catch (e) {
    // 失败即清空而非沿用：面板宁缺被动，不可显示上一职业/上一次加载的词条
    passives.value = [];
    console.error('[CharacterOverview] loadPassives 失败:', e);
    errorHandler.report(e);
  }
}

onMounted(async () => {
  await loadData();
  await loadPassives();
});
</script>

<style lang="less" scoped>
.character-overview {
  display: flex;
  flex-direction: column;
  gap: @spacing-xl;
}

.character-basic {
  display: flex;
  flex-direction: column;
  gap: @spacing-lg;
  padding: @spacing-xl;
  background: @white-05;
  border-radius: @radius-lg;
}

.char-row {
  display: flex;
  align-items: center;
  gap: 14px;
}

.char-avatar {
  width: 52px;
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: @gold-bg-hover;
  border: 2px solid rgba(255, 215, 0, 0.3);
  border-radius: 10px;
  flex-shrink: 0;
}

.char-main-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.char-name {
  font-size: 22px;
  color: @text-primary;
  font-weight: @font-weight-bold;
  line-height: 1.2;
}

.char-level {
  font-size: @font-md;
  color: @accent-color;
  font-weight: @font-weight-bold;
  background: @gold-bg;
  padding: @spacing-2xs @spacing-md;
  border-radius: @radius-sm;
  display: inline-block;
  width: fit-content;
}

.char-details {
  display: flex;
  gap: @spacing-xs;
  flex-wrap: wrap;
}

.char-preview {
  width: 100%;
  overflow: hidden;
  border-radius: @radius-md;
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.secondary-section h3 {
  font-size: @font-md;
  color: @accent-color;
  margin-bottom: @spacing-lg;
  font-weight: @font-weight-bold;
}

.secondary-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: @spacing-md;
  margin-bottom: @spacing-xl;
}

.secondary-item {
  display: flex;
  align-items: center;
  gap: @spacing-lg;
  padding: @spacing-lg @spacing-xl;
  background: @white-05;
  border-radius: @radius-md;
  border-left: 3px solid transparent;
}

.secondary-item.attack { border-left-color: @damage-physical; }
.secondary-item.defense { border-left-color: #4ecdc4; }
.secondary-item.magic-attack { border-left-color: #a29bfe; }
.secondary-item.magic-defense { border-left-color: #fd79a8; }
.secondary-item.crit { border-left-color: #fdcb6e; }
.secondary-item.dodge { border-left-color: #74b9ff; }
.secondary-item.heal { border-left-color: #2ecc71; }

.secondary-info { flex: 1; }
.secondary-label { font-size: @font-sm; color: @text-secondary; margin-bottom: 2px; }
.secondary-value { font-size: @font-md; color: @text-primary; font-weight: @font-weight-bold; }
.pct-suffix { font-size: @font-xs; color: @text-secondary; font-weight: normal; margin-left: 6px; }

.resource-stats {
  display: flex;
  gap: @spacing-md;
}

.resource-stats .resource-item {
  flex: 1;
  display: flex;
  align-items: center;
  gap: @spacing-sm;
  padding: @spacing-sm @spacing-lg;
  background: @white-05;
  border-radius: @radius-md;
}

.resource-stats .resource-label { font-size: @font-xs; color: @text-secondary; flex: 1; }
.resource-stats .resource-value { font-size: @font-sm; color: @text-primary; font-weight: @font-weight-bold; }
</style>
