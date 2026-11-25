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
        <div class="secondary-item dodge">
          <BaseIcon name="dodge" gradient="dodge" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">闪避率</div>
            <div class="secondary-value">{{ attributes.dodgeChance }}<span class="pct-suffix">%</span></div>
          </div>
        </div>
        <div class="secondary-item heal">
          <BaseIcon name="healing" gradient="heal" :size="14" />
          <div class="secondary-info">
            <div class="secondary-label">治疗增效</div>
            <div class="secondary-value">{{ attributes.healBonus }}<span class="pct-suffix">%</span></div>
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
 *              P21-012：暴击率不再直接显示 `attributes.critChance`（只由基础属性派生），
 *              改为与战斗结算同源的 `resolvePlayerCritChance`——面板显示的数就是
 *              `rollPlayerCrit` 判定用的数，职业被动 / 已选天赋 / 已穿套装三类词条
 *              不再只进结算不进面板。悬浮提示给出各来源的贡献值。
 */
import { computed, onMounted, ref } from 'vue';
import { useCharacterStore } from '@/modules/character';
import type { Attributes, PassiveSkill } from '@/modules/character';
import { useTalentStore } from '@/modules/character/talents';
import { useBaseStore } from '@/modules/base';
import { useEquipmentStore } from '@/modules/equipment';
import { configCache } from '@/modules/config';
import { ResourceSystemFactory } from '@/modules/combat/resources';
import { playerStatModifierGroups, flattenStatModifierGroups } from '@/modules/combat/composables/helpers/playerStatModifiers';
import { extractCritChancePoints, resolvePlayerCritChance } from '@/modules/combat/composables/helpers/critCalc';
import { errorHandler } from '@/services/ErrorHandler';
import { useToast } from '@/composables/useToast';
import Tag from '../../common/Tag.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';

const characterStore = useCharacterStore();
const baseStore = useBaseStore();
const talentStore = useTalentStore();
const equipmentStore = useEquipmentStore();
const toast = useToast();

const character = computed(() => characterStore.character);
const attributes = computed<Attributes>(() => characterStore.attributes);
const showManaBar = computed(() => !ResourceSystemFactory.replacesMana(character.value?.classId || ''));

/**
 * 职业被动列表（战斗外需自行加载被动配置）
 *
 * 战斗内由 `usePassiveSkills.loadPassives()` 在开战时加载，面板侧没有那个实例，
 * 故在此加载同一份缓存。加载失败按空列表降级，与战斗内「宁可不带被动开局，
 * 也不能沿用上一场/上一职业被动」同一口径。
 */
const passives = ref<PassiveSkill[]>([]);

/** 词条分组（被动 / 天赋 / 套装）：与战斗结算共用 playerStatModifiers 的构造函数 */
const statModifierGroups = computed(() => playerStatModifierGroups({
  passives: passives.value,
  talents: talentStore.effectSummary.statModifiers,
  sets: equipmentStore.activeSetBonuses,
  condition: {
    hpRatio: characterStore.maxHp > 0 ? characterStore.hp / characterStore.maxHp : 0,
    mpRatio: characterStore.maxMana > 0 ? characterStore.mana / characterStore.maxMana : 0,
  },
}));

/**
 * 面板暴击率 = 战斗结算的暴击率
 *
 * 取整口径沿用基础属性侧的向下取整（`calculateCritChance` 亦为 `Math.floor`）：
 * 词条换算出来的百分点是浮点乘积（0.08 × 100 = 8.000000000000002），
 * 不取整会把浮点尾数直接印到界面上。钳制 [0,100] 由 `resolvePlayerCritChance` 负责，
 * 展示侧不重写。
 */
const critChance = computed(() =>
  Math.floor(resolvePlayerCritChance(attributes.value, flattenStatModifierGroups(statModifierGroups.value))),
);

/** 百分点文案（去掉浮点尾数，如 8.000000000000002 → 8） */
function pointsText(points: number): string {
  return String(Math.round(points * 100) / 100);
}

/** 暴击率来源分解（悬浮提示）：只列非零来源，合计不做第二次加法 */
const critTooltip = computed(() => {
  const groups = statModifierGroups.value;
  const parts = [`基础 ${attributes.value.critChance}%`];
  const contributed: Array<[string, number]> = [
    ['被动', extractCritChancePoints(groups.passive)],
    ['天赋', extractCritChancePoints(groups.talent)],
    ['套装', extractCritChancePoints(groups.set)],
  ];
  for (const [label, points] of contributed) {
    if (points !== 0) parts.push(`${label} +${pointsText(points)}%`);
  }
  return `暴击率（与战斗结算同源）：${parts.join(' ｜ ')}`;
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
