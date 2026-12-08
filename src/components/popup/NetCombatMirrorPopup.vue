<template>
  <BasePopup
    :visible="visible"
    :title="`${mirror.spectator ? '观战' : mirror.isDuel ? '对战' : '远程战斗'} · 第 ${mirror.turnCount} 回合`"
    max-width="720px"
    :show-close="false"
    :show-footer-close="false"
    @close="$emit('close')"
  >
    <div class="rm-body">
      <!-- ==================== 战场（3D 档：TresJS 舞台，替掉下面两张单位列表） ==================== -->
      <!-- 两军对峙的空间关系（谁在打谁、谁已倒地、轮到谁）由舞台的站位与 billboard 承担；
           列表在 3D 档整体让位，避免同一批单位渲染两遍。操作面板（行动/投降/结算/日志）不动 -->
      <div v-if="stageIn3D" class="rm-section">
        <h3 class="rm-title">{{ mirror.spectator ? '战场（只读席位）' : '战场（点击敌方模型选中目标）' }}</h3>
        <!-- 尺寸由外层槽位容器给：挂到组件根节点上会与子组件自己的 .combat-stage-3d{height:100%}
             同元素竞争，高度被 min-height 压掉一档，人物跟着小一圈 -->
        <div class="rm-stage-slot">
          <CombatStage3D
            :target-enemy-id="pickedTarget"
            :net="netSource"
            :target-pickable="!mirror.spectator"
            @select-enemy="onPickTarget"
          />
        </div>
        <p class="rm-wait">{{ targetSummary }}</p>
      </div>
      <template v-else>
      <!-- ==================== 本方成员（房主 + 队友） ==================== -->
      <div class="rm-section">
        <!-- 观战视角中立：没有「我方」，直接按房主引擎的真实布局分区 -->
        <h3 class="rm-title">{{ mirror.spectator ? '房主侧' : '我方' }}</h3>
        <ul class="rm-units">
          <li v-for="unit in ourUnits" :key="unit.id" class="rm-unit">
            <div class="rm-unit-head">
              <span class="rm-unit-name">{{ unit.name }}</span>
              <span v-if="unit.id === mirror.myUnitId" class="rm-badge">我</span>
              <span v-if="mirror.snapshot?.turnOwner === unit.id" class="rm-badge rm-badge-turn">行动中</span>
              <span v-if="!unit.alive" class="rm-badge rm-badge-dead">阵亡</span>
            </div>
            <div class="rm-bar">
              <div class="rm-bar-fill hp" :style="{ width: percent(unit.hp, unit.maxHp) }"></div>
              <span class="rm-bar-text">{{ unit.hp }} / {{ unit.maxHp }}</span>
            </div>
            <div v-if="unit.maxMana > 0" class="rm-bar rm-bar-mana">
              <div class="rm-bar-fill mp" :style="{ width: percent(unit.mana, unit.maxMana) }"></div>
              <span class="rm-bar-text">{{ unit.mana }} / {{ unit.maxMana }}</span>
            </div>
          </li>
          <!-- 宠物卡（N6 余项我的宠物 / N6 收尾队友宠物）：房主引擎里的敌方侧实体，按归属翻回我方渲染 -->
          <li v-for="entry in sidePets" :key="entry.pet.id" class="rm-unit">
            <div class="rm-unit-head">
              <span class="rm-unit-name">{{ entry.pet.name }}</span>
              <span class="rm-badge">{{ entry.mine ? '宠物' : '队友宠物' }}</span>
              <span v-if="mirror.snapshot?.turnOwner === entry.pet.id" class="rm-badge rm-badge-turn">行动中</span>
              <span v-if="!entry.pet.alive" class="rm-badge rm-badge-dead">阵亡</span>
            </div>
            <div class="rm-bar">
              <div class="rm-bar-fill hp" :style="{ width: percent(entry.pet.hp, entry.pet.maxHp) }"></div>
              <span class="rm-bar-text">{{ entry.pet.hp }} / {{ entry.pet.maxHp }}</span>
            </div>
          </li>
        </ul>
      </div>

      <!-- ==================== 敌人 ==================== -->
      <div class="rm-section">
        <h3 class="rm-title">{{ mirror.spectator ? '对手侧' : mirror.isDuel ? '对手' : '敌方（点击选中为目标）' }}</h3>
        <ul class="rm-enemies">
          <li
            v-for="enemy in foeUnits"
            :key="enemy.id"
            :class="['rm-enemy', { dead: !enemy.alive, picked: !mirror.isDuel && enemy.id === targetId }]"
            @click="onPickTarget(enemy.id)"
          >
            <div class="rm-unit-head">
              <span class="rm-unit-name">{{ enemy.name }}</span>
              <span v-if="mirror.isDuel && typeof enemy.level === 'number'" class="rm-badge">Lv.{{ enemy.level }}</span>
              <span v-if="!enemy.alive" class="rm-badge rm-badge-dead">已击败</span>
            </div>
            <div class="rm-bar">
              <div class="rm-bar-fill hp" :style="{ width: percent(enemy.hp, enemy.maxHp) }"></div>
              <span class="rm-bar-text">{{ enemy.hp }} / {{ enemy.maxHp }}</span>
            </div>
          </li>
        </ul>
      </div>

      </template>

      <!-- ==================== 行动条（仅轮到本机时可用） ==================== -->
      <div v-if="mirror.isMyTurn && !mirror.settlement && !mirror.duelResult" class="rm-actions">
        <select v-model="selectedSkillId" class="rm-select">
          <option value="">普通攻击</option>
          <option v-for="skill in ourSkills" :key="skill.id" :value="skill.id">{{ skill.name }}</option>
        </select>
        <button class="popup-footer-btn confirm" :disabled="needTarget && !targetId" @click="onAttack">
          {{ selectedSkillId ? '施放' : '攻击' }}
        </button>
        <button class="popup-footer-btn" @click="onDefend">防御</button>
        <button class="popup-footer-btn" @click="onSkip">跳过</button>
        <!-- 召唤宠物（N6 余项）：占本回合行动；冷却/门禁由房主裁决，被拒回合保留 -->
        <template v-if="canSummon">
          <select v-if="summonablePets.length > 1" v-model="summonPetId" class="rm-select">
            <option v-for="pet in summonablePets" :key="pet.id" :value="pet.id">{{ pet.name }}</option>
          </select>
          <button class="popup-footer-btn" @click="onSummon">召唤宠物</button>
        </template>
      </div>
      <p v-else-if="!mirror.settlement && !mirror.duelResult && !mirror.isFinished" class="rm-wait">
        {{ waitingLabel }}
      </p>

      <!-- ==================== 对战回合时限与倒计时（N6） ==================== -->
      <p v-if="mirror.isDuel && !mirror.duelResult && mirror.turnRemainMs >= 0" class="rm-wait">
        你的回合剩余约 {{ Math.ceil(mirror.turnRemainMs / 1000) }} 秒（超时按防御代打，连续两次判负）
      </p>

      <!-- ==================== 对战规则明示（N5）／观战说明（N6 余项） ==================== -->
      <p v-if="mirror.isDuel" class="rm-wait">
        消耗品已禁用 · 本局不计经验、金币与掉落
        <template v-if="mirror.duelStart">｜对手 {{ mirror.duelStart.opponentName }}（Lv.{{ mirror.duelStart.opponentLevel }}）</template>
      </p>
      <p v-else-if="mirror.spectator" class="rm-wait">
        观战模式 · 只读席位，不产生任何本机记录
        <template v-if="mirror.duelStart">｜挑战者 {{ mirror.duelStart.opponentName }}（Lv.{{ mirror.duelStart.opponentLevel }}）</template>
      </p>

      <!-- ==================== 投降（N6：房主在回合门禁前受理，任意时刻可发） ==================== -->
      <div v-if="mirror.isDuel && !mirror.duelResult" class="rm-actions">
        <button class="popup-footer-btn" @click="onSurrender">
          {{ surrenderArmed ? '确认投降判负？' : '投降' }}
        </button>
        <span v-if="surrenderHint" class="rm-wait">{{ surrenderHint }}</span>
      </div>

      <!-- ==================== 对战结果（N5） ==================== -->
      <div v-if="mirror.duelResult" class="rm-settle">
        <h3 class="rm-title">{{ duelTitle }}</h3>
        <p class="rm-settle-line">
          {{ mirror.spectator ? '你以观战身份观看本局，不记战绩、不计收益。' : '本局不计经验、金币与掉落，只记一条战绩。' }}
        </p>
        <p v-if="mirror.duelResult.reason" class="rm-settle-line">{{ mirror.duelResult.reason }}</p>
        <p v-if="!mirror.spectator" class="rm-settle-line">{{ duelRecordLine }}</p>
      </div>

      <!-- ==================== 结算 ==================== -->
      <div v-if="mirror.settlement" class="rm-settle">
        <h3 class="rm-title">{{ settleTitle }}</h3>
        <p class="rm-settle-line">经验 +{{ mirror.settlement.exp }} / 金币 +{{ mirror.settlement.gold }}</p>
        <p v-if="mirror.settlement.loot.length" class="rm-settle-line">
          战利品：{{ lootSummary }}
        </p>
        <p v-if="!mirror.settlementPersisted" class="rm-error">收益未到账，稍后请重新打开联机面板确认。</p>
      </div>

      <!-- ==================== 日志流 ==================== -->
      <div class="rm-section">
        <h3 class="rm-title">战斗记录</h3>
        <ul ref="logListRef" class="rm-logs">
          <li
            v-for="entry in logEntries"
            :key="entry.key"
            :class="['rm-log', mirror.isDuel ? `log-${entry.side}` : '']"
          >
            <span class="rm-log-turn">{{ entry.turn }}</span>{{ entry.message }}
          </li>
        </ul>
      </div>
    </div>
  </BasePopup>
</template>

<script setup lang="ts">
/**
 * @fileoverview 队友侧远程战斗镜像
 * @description 战斗数值跑在房主浏览器，本机不跑引擎，本组件是 `mirrorStore` 的只读投影
 *              + 意图上行入口（普攻 / 伤害型技能 / 防御 / 跳过）。
 *
 *              与本机 `CombatPopup` 完全分开：后者深绑本机 combatStore，改造面大且会
 *              波及单人路径；这里用「日志流 + 最小快照」渲染（设计稿 7 章既定取舍：
 *              不追求逐帧演出一致）。
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import BasePopup from '../common/BasePopup.vue';
import Scene3DStatus from '@/components/common/Scene3DStatus.vue';
import { useSkillStore } from '@/modules/skill';
import { useCharacterStore } from '@/modules/character';
import { getPetOwnerByClassId, usePetStore } from '@/modules/combat/pets';
import { duelOutcomeTitle, duelOutcomeTitleForSpectator, getActiveGuestRuntime, NET_PET_UNIT_PREFIX, toDuelLogView, useNetMirrorStore } from '@/modules/net';
// 3D 化改造 D2 余项：只取档位决策与适配器**类型**（`import type` 编译期即擦除），
// 走 components/three 桶文件或静态引入适配器会把 three + TresJS 静态拉进本弹窗 chunk
import { useRenderMode } from '@/components/three/composables/useRenderMode';
import type { NetStageSource } from '@/components/three/composables/netStageSnapshot';

defineProps<{ visible: boolean }>();
defineEmits<{ (e: 'close'): void }>();

/** 3D 战场按需懒加载：three + TresJS 约 600KB，只在 3D 档进网络（占位与失败出口同 `CombatPopup`） */
const CombatStage3D = defineAsyncComponent({
  loader: () => import('@/components/three/CombatStage3D.vue'),
  loadingComponent: Scene3DStatus,
  errorComponent: Scene3DStatus,
  delay: 200,
  timeout: 20000,
});

const mirror = useNetMirrorStore();
const skillStore = useSkillStore();
const characterStore = useCharacterStore();
const petStore = usePetStore();

const targetId = ref('');
const selectedSkillId = ref('');
const logListRef = ref<HTMLElement | null>(null);

/** 本机可上报的技能（与快照上报的白名单同一判据：只有伤害型） */
const skills = computed(() =>
  skillStore.skills.filter(skill => skill.type === 'physical_damage' || skill.type === 'magic_damage')
);

/**
 * 可选技能
 *
 * 对战下以开局通知下发的白名单为准（与房主意图白名单同源），避免本机改过技能栏后
 * 点了才被房主拒绝；协作模式仍用本机伤害型技能全集。
 */
const ourSkills = computed(() => {
  if (!mirror.isDuel) return skills.value;
  const allowed = mirror.duelSkillIds;
  return skills.value.filter(skill => allowed.includes(skill.id));
});

/** 我方单位：对战走视角翻转投影（自己是玩家侧），协作走成员表 */
const ourUnits = computed(() => (mirror.isDuel ? mirror.view.myUnits : mirror.members));
/**
 * 我方一侧的宠物卡（含队友的，N6 收尾）
 *
 * 对战：视角翻转把「我的宠物」从敌方侧翻回我方（对战没有队友，`mine` 恒真）。
 * 协作：宠物在快照里是敌人条目，按归属分区后一并渲染在我方区——队友的宠物
 * 只做**只读**展示（`mine: false`），既不可点选也不是我的召唤位。
 */
const sidePets = computed(() => [
  ...mirror.view.myPetUnits.map(pet => ({ pet, mine: true as const })),
  ...mirror.coopPets.mine.map(pet => ({ pet, mine: true as const })),
  ...mirror.coopPets.allies.map(pet => ({ pet, mine: false as const }))
]);
/** 我的宠物（召唤入口据此判断「场上已有我的宠」；队友宠不占我的召唤位） */
const ourPets = computed(() => sidePets.value.filter(entry => entry.mine).map(entry => entry.pet));
/**
 * 本机可召唤的宠物（N6 余项：对战；N6 收尾：协作同样开放）
 *
 * 数据源是本机 petStore（解锁集在入房快照里已按第五道送房主校验过，这里只做展示）；
 * 非召唤职业恒为空数组，召唤入口随之整体隐藏。观战没有行动条（`isMyTurn` 恒假），
 * 本列表再长也不会出现召唤按钮。
 */
const summonablePets = computed(() => {
  if (!getPetOwnerByClassId(characterStore.character?.classId ?? '')) return [];
  return petStore.unlockedPets;
});
/**
 * 召唤入口显隐：有解锁宠物且场上无存活宠物（外层行动条已限定我方回合）
 *
 * v1 简化：阵亡后的重召冷却由房主单点裁决——冷却未到时点召唤会被
 * `intent_reject` 显式回执（回合保留，可改走防御/普攻），本机不再镜像一份冷却。
 */
const canSummon = computed(() => summonablePets.value.length > 0 && ourPets.value.length === 0);
const summonPetId = ref('');
function onSummon(): void {
  const petId = summonPetId.value || summonablePets.value[0]?.id;
  if (!petId) return;
  getActiveGuestRuntime()?.summon(petId);
}
/** 对手单位（协作即敌人列表，已减去双方宠物） */
const foeUnits = computed(() => (mirror.isDuel ? mirror.view.opponentUnits : mirror.attackableEnemies));
/** 是否需要选目标：对战只有一个可达目标，由房主侧单点决定，本机不必选 */
const needTarget = computed(() => !mirror.isDuel);

/**
 * 3D 战场档位（D2 余项：联机镜像复用本机的 `CombatStage3D`）
 *
 * 与 `CombatPopup` 同一判据（档位为 3D 且设备真能建出 WebGL2 上下文），
 * 数据源从本机 combatStore 换成 `mirrorStore` 的四个展示字段，站位/取景/标签排布
 * 全部由舞台自己按同一套纯函数投影 —— 两个战斗界面共用一个组件，没有第二套 3D 场景。
 *
 * 已知取舍：房主只下发实例 ID 与展示名，因此
 * ① 怪物模型靠展示名唯一命中数据表，重名（如「幼龙」既是小怪也是 Boss）落显式占位；
 * ② 玩家外观（种族 / 职业 / 穿戴）不过网，双方一律渲染成默认人形；
 * ③ 战斗事件不过网（只有日志文本），因此 3D 档不播冲锋 / 受击 / 法术特效，
 *    血条、站位、倒地、行动高亮随快照实时刷新。
 */
const render = useRenderMode();
const stageIn3D = computed(() => render.is3D.value && render.webgl2Supported.value);
/** 镜像切片（必须是 `computed`：稳定引用才能让舞台的站位 watch 不在每轮都判定为变化） */
const netSource = computed<NetStageSource>(() => ({
  snapshot: mirror.snapshot,
  myUnitId: mirror.myUnitId,
  isDuel: mirror.isDuel,
  spectator: mirror.spectator,
}));
/** 传给舞台描金边的目标键（未选中给 null，空串会让热区永远不描边但也永远不为 null） */
const pickedTarget = computed<string | null>(() => targetId.value || null);
/** 3D 档的目标提示：列表被舞台替掉后，"选没选中目标"只剩这一行能说清 */
const targetSummary = computed(() => {
  if (mirror.spectator) return '观战席位：只读镜像，点模型不下目标';
  if (mirror.isDuel) return '对战只有一个对手，目标由房主侧单点决定';
  const picked = foeUnits.value.find(enemy => enemy.id === targetId.value);
  return picked ? `当前目标：${picked.name}` : '尚未选中目标：点击右侧敌方模型选中';
});

/** 日志显示条目：对战按 actorId 判侧向 + 做代名词映射，协作原样展示 */
const logEntries = computed(() =>
  mirror.logs.map(entry => {
    if (!mirror.isDuel) {
      return { key: entry.battleLogId, turn: entry.turn, side: 'system' as const, message: entry.message };
    }
    const view = toDuelLogView(entry, mirror.myUnitId);
    return { key: entry.battleLogId, turn: entry.turn, side: view.side, message: view.message };
  })
);

// 观战结果不取反（outcome 恒房主视角），走「房主胜/客方胜」中立词表
const duelTitle = computed(() =>
  mirror.duelResult
    ? mirror.spectator
      ? duelOutcomeTitleForSpectator(mirror.duelResult.outcome)
      : duelOutcomeTitle(mirror.duelResult.outcome)
    : ''
);
/**
 * 战绩提示文案
 *
 * 只说「已记录（本机）」：`addLogEntry` 内部吞异常、调用方无从确证落库，
 * 按 P21-052 的反面口径不得宣称「已保存」。
 */
const duelRecordLine = computed(() =>
  mirror.duelResultRecorded ? '战绩已记录（本机冒险日志）' : '战绩未能写入本机日志'
);

const waitingLabel = computed(() => {
  const owner = mirror.snapshot?.turnOwner ?? '';
  if (!owner) return '等待房主开始战斗…';
  if (owner === 'player') return '等待房主行动…';
  if (owner.startsWith('party:')) {
    const member = mirror.members.find(unit => unit.id === owner);
    return `等待 ${member?.name ?? '队友'} 行动…`;
  }
  // N6 余项：宠物顺位由房主引擎代走（不等网络意图），按归属给出中立的等待文案；
  // N6 收尾：协作宠也在同一前缀下，按 `coopPets` 分区区分我的 / 队友的
  if (owner.startsWith(NET_PET_UNIT_PREFIX)) {
    return sidePets.value.some(entry => entry.mine && entry.pet.id === owner)
      ? '我的宠物行动中…'
      : mirror.isDuel
        ? '对手的宠物行动中…'
        : '队友的宠物行动中…';
  }
  return '等待敌方行动…';
});

const settleTitle = computed(() => {
  const result = mirror.settlement?.result;
  if (result === 'victory') return '战斗胜利';
  if (result === 'defeat') return '战斗失败';
  if (result === 'fled') return '已撤离';
  return '战斗结束';
});

const lootSummary = computed(() =>
  (mirror.settlement?.loot ?? []).map(entry => `${entry.itemName} ×${entry.count}`).join('、')
);

function percent(value: number, total: number): string {
  if (total <= 0) return '0%';
  return `${Math.max(0, Math.min(100, (value / total) * 100))}%`;
}

function onAttack(): void {
  const runtime = getActiveGuestRuntime();
  if (!runtime) return;
  // 对战：不带 targetId，目标由房主侧单点决定（采信客侧目标只会增加作弊面）
  if (mirror.isDuel) {
    if (selectedSkillId.value) runtime.castSkill(selectedSkillId.value);
    else runtime.attack();
    return;
  }
  if (!targetId.value) return;
  if (selectedSkillId.value) runtime.castSkill(selectedSkillId.value, targetId.value);
  else runtime.attack(targetId.value);
}

/** 点击敌人选中目标（对战下无目标可选；观战只读，点击无意义） */
function onPickTarget(id: string): void {
  if (mirror.isDuel || mirror.spectator) return;
  targetId.value = id;
}

function onDefend(): void {
  getActiveGuestRuntime()?.defend();
}

function onSkip(): void {
  getActiveGuestRuntime()?.skip();
}

/** 投降的两步确认态（首点置备并起 5 秒回退，再点才真正上行） */
const surrenderArmed = ref(false);
const surrenderHint = ref('');
let surrenderReset: ReturnType<typeof setTimeout> | null = null;
function clearSurrenderReset(): void {
  if (surrenderReset !== null) {
    clearTimeout(surrenderReset);
    surrenderReset = null;
  }
}
function onSurrender(): void {
  if (!surrenderArmed.value) {
    surrenderArmed.value = true;
    surrenderHint.value = '投降立刻判本局负，再点一次确认';
    clearSurrenderReset();
    surrenderReset = setTimeout(() => {
      surrenderArmed.value = false;
      surrenderHint.value = '';
    }, 5000);
    return;
  }
  clearSurrenderReset();
  surrenderArmed.value = false;
  const sent = getActiveGuestRuntime()?.surrender() ?? false;
  surrenderHint.value = sent ? '已发出投降，等房主收场…' : '投降未能发出，请稍候重试';
}
// 对局分出胜负即撤掉待确认态与提示
watch(
  () => mirror.duelResult,
  result => {
    if (!result) return;
    clearSurrenderReset();
    surrenderArmed.value = false;
    surrenderHint.value = '';
  }
);
onBeforeUnmount(clearSurrenderReset);

// 日志新条目自动置底
watch(
  () => mirror.logs.length,
  async () => {
    await nextTick();
    const el = logListRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  }
);

// 目标被击败后自动换到下一个存活敌人，避免按钮一直因「目标不存在」被拒
// N6 收尾：回落集合取 `attackableEnemies`（已减去宠物）——宠物不是可打目标，
// 回落上去会让「攻击」按钮把 targetId 指向友方宠，被房主以 `illegal_intent` 拒绝
watch(
  () => mirror.snapshot,
  () => {
    if (mirror.isDuel) return;
    const alive = mirror.attackableEnemies.filter(enemy => enemy.alive);
    if (!alive.some(enemy => enemy.id === targetId.value)) {
      targetId.value = alive[0]?.id ?? '';
    }
  },
  { immediate: true }
);
</script>

<style lang="less" scoped>
.rm-body {
  .flex-col();
  gap: @spacing-md;
}

.rm-section {
  .flex-col();
  gap: @spacing-xs;
}

.rm-title {
  margin: 0;
  font-size: @font-sm;
  color: @accent-color;
}

/* 3D 战场槽位：高度必须由**外层容器**给（子组件根节点是 height:100%，需要参照物）。
 * 观战与对战共用同一尺寸口径，窄屏加高 —— 舞台变窄时两军横向挤拢，靠竖直余量把
 * 头顶标签的贪心分档空间换回来（见 planLabelLifts 的竖直预算） */
.rm-stage-slot {
  width: 100%;
  height: 320px;
  min-height: 240px;
}

@media (max-width: 640px) {
  .rm-stage-slot {
    height: 420px;
    min-height: 320px;
  }
}

.rm-units,
.rm-enemies,
.rm-logs {
  margin: 0;
  padding: 0;
  list-style: none;
  .flex-col();
  gap: @spacing-xs;
}

.rm-unit,
.rm-enemy {
  .flex-col();
  gap: 2px;
  padding: @spacing-xs;
  border: @border-card;
  border-radius: 6px;
}

.rm-enemy {
  cursor: pointer;

  &.picked {
    border-color: @accent-color;
  }

  &.dead {
    opacity: 0.45;
    cursor: default;
  }
}

.rm-unit-head {
  display: flex;
  align-items: center;
  gap: @spacing-xs;
  font-size: @font-sm;
  color: @text-primary;
}

.rm-unit-name {
  font-weight: bold;
}

.rm-badge {
  padding: 0 4px;
  border-radius: 3px;
  border: @border-card;
  font-size: @font-2xs;
  color: @accent-color;
}

.rm-badge-turn {
  border-color: @accent-color;
}

.rm-badge-dead {
  border-color: @danger-color;
  color: @danger-color;
}

.rm-bar {
  position: relative;
  height: 16px;
  border: @border-card;
  border-radius: 4px;
  overflow: hidden;
}

.rm-bar-mana {
  height: 12px;
}

.rm-bar-fill {
  height: 100%;
  background: @accent-color;
  transition: width 0.2s ease;

  &.mp {
    opacity: 0.6;
  }
}

.rm-bar-text {
  position: absolute;
  inset: 0;
  .flex-center();
  font-size: @font-2xs;
  color: @text-primary;
}

.rm-actions {
  display: flex;
  align-items: center;
  gap: @spacing-sm;
}

.rm-select {
  flex: 1;
  padding: @spacing-xs @spacing-sm;
  border: @border-card;
  border-radius: 4px;
  background: @primary-bg;
  color: @text-primary;
}

.rm-wait {
  margin: 0;
  font-size: @font-sm;
  opacity: 0.7;
}

.rm-settle {
  .flex-col();
  gap: 2px;
  padding: @spacing-sm;
  border: @border-card;
  border-radius: 6px;
}

.rm-settle-line {
  margin: 0;
  font-size: @font-sm;
  color: @text-primary;
}

.rm-logs {
  max-height: 180px;
  overflow-y: auto;
  font-size: @font-sm;
  color: @text-primary;
}

.rm-log {
  line-height: 1.4;
}

/* 对战侧向着色：按 actorId 判定，不依赖日志文案内容（设计稿 8.5） */
.log-self {
  color: @success-color;
}

.log-opponent {
  color: @danger-color;
}

.log-system {
  opacity: 0.7;
}

.rm-log-turn {
  margin-right: @spacing-xs;
  font-size: @font-2xs;
  opacity: 0.5;
}

.rm-error {
  margin: 0;
  padding: @spacing-xs @spacing-sm;
  border: 1px solid @danger-color;
  border-radius: 4px;
  color: @danger-color;
  font-size: @font-sm;
}
</style>
