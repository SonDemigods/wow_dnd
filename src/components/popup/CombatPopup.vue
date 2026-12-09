<template>
  <div class="combat-overlay">
    <div class="combat-container">
      <!-- 屏幕闪白遮罩（暴击特效） -->
      <div ref="screenFlashRef" v-show="screenFlash" :class="['screen-flash', screenFlashType]"></div>

      <!-- Boss 出场演出遮罩（统一风格） -->
      <div v-if="showBossIntro" ref="bossIntroOverlayRef" class="boss-intro-overlay">
        <div class="boss-intro-content">
          <div ref="bossIntroIconRef" class="boss-intro-icon"><BaseIcon :name="bossIntroIcon" gradient="dragon" :size="48" /></div>
          <div ref="bossIntroNameRef" class="boss-intro-name">{{ bossIntroName }}</div>
          <div v-for="(line, i) in bossIntroLines" :key="line + '-' + i" :ref="(el) => { if (el) bossIntroLineRefs[i] = el as HTMLElement }" :class="['boss-intro-line', 'line-' + i]">
            {{ line }}
          </div>
        </div>
      </div>

      <!-- Boss 阶段转换特效 -->
      <div v-if="showPhaseTransition" :class="['phase-transition', 'phase-transition-' + phaseTransitionEffect]">
        <div ref="phaseBackdropRef" class="phase-transition-backdrop"></div>
        <div ref="phaseContentRef" class="phase-transition-content">
          <div class="phase-transition-label">阶段转换</div>
          <div class="phase-transition-text">{{ phaseTransitionName }}</div>
        </div>
      </div>

      <!-- 标题 -->
      <div class="combat-header">
        <span class="combat-title">{{ combatStore.hasBossEnemy ? '首领战斗！' : '遭遇战斗！' }}</span>
        <button class="speed-toggle" @click="toggleSpeed" :title="combatSpeed === 1 ? '切换2倍速' : '切换1倍速'">
          <BaseIcon :name="combatSpeed === 1 ? 'single-arrow' : 'double-arrow'" gradient="lightning" :size="16" />
          {{ combatSpeed === 1 ? '1x' : '2x' }}
        </button>
        <span class="combat-turn">第 {{ turnCount }} 回合</span>
      </div>

      <!-- 战斗区域：敌人 + 玩家 -->
      <div class="combat-arena" :class="{ 'is-3d': combatIn3D }">
        <!-- 3D 档：敌人网格 / VS 分隔 / 玩家头像三块演出层交给 TresJS 舞台，点热区即选目标。
             尺寸必须由**外层槽位容器**给：直接把 .combat-stage-slot 挂到组件根节点上，
             会与子组件自己的 .combat-stage-3d{height:100%} 同元素竞争（同特异性、子样式表
             在后），300px 被压成 min-height 的 200px，人物跟着小一圈 -->
        <div v-if="combatIn3D" class="combat-stage-slot">
          <CombatStage3D
            :target-enemy-id="combatStore.targetEnemyId"
            @select-enemy="selectTarget"
          />
        </div>
        <!-- 敌人区域：一排一个容器，一排 N 个敌人 N 张卡（空排整排不渲染）。
             与 3D 档同一构图 —— 我方在左、敌方在右，左右关系见 .combat-arena 的 order -->
        <div v-else class="enemy-grid">
          <div
            v-for="group in enemyRows"
            :key="group.row"
            :class="['enemy-row', `enemy-row-${group.row}`]"
          >
            <div
              v-for="e in group.enemies"
              :key="e.id"
              class="enemy-slot"
            >
                <div
                  :class="['combatant', 'enemy-side', {
                    'shake': enemyShakes[e.id],
                    'crit-shake': enemyCritShakes[e.id],
                    'dodge-blink': enemyDodgeBlinks[e.id],
                    'defeated': e.hp <= 0,
                    'is-avatar': combatStore.isRemoteEnemyUnit(e.id),
                    'targeted': combatStore.targetEnemyId === e.id && e.hp > 0
                  }]"
                  :data-enemy-shake="e.id"
                  @click="selectTarget(e.id)"
                >
                  <div class="combatant-avatar"><BaseIcon :name="e.icon || 'dragon-head'" :size="28" /></div>
                  <div class="combatant-info">
                    <div class="combatant-name">{{ e.name }}</div>
                    <div class="combatant-level">Lv.{{ e.level || 1 }}</div>
                    <div v-if="e.isBoss" class="boss-badge"><BaseIcon :name="COMMON_ICONS.crownedSkull" gradient="gold" :size="12" /> 首领</div>
                    <!-- N6：玩家化身专属徽章（对战对手不是「怪物」，一眼区分于普通敌方卡） -->
                    <div v-else-if="combatStore.isRemoteEnemyUnit(e.id)" class="avatar-badge">玩家</div>
                  </div>
                  <div class="combatant-bars">
                    <ResourceBar icon="health-normal" iconGradient="blood" name="生命" :current="e.hp" :max="e.maxHp" :percent="getHpPercent(e)" type="hp" />
                  </div>
                  <!-- Buff/Debuff 效果指示器 -->
                  <div v-if="getEnemyEffectCount(e.id) > 0" class="effects-indicator enemy-effects">
                    <span v-for="eff in getEnemyEffects(e.id)" :key="eff.id" :class="['effect-badge', 'effect-' + eff.type, isBuffEffect(eff.type) ? 'effect-buff' : 'effect-debuff']">
                      <BaseIcon :name="getEffectIcon(eff.type)" :gradient="isBuffEffect(eff.type) ? 'buff' : 'debuff'" :size="12" /> {{ getEffectTypeName(eff.type) }} {{ formatEffectValue(eff.type, eff.value) }} {{ eff.remainingTurns }}回合
                    </span>
                  </div>
                  <!-- P20-024：只读状态徽章。站位标签解释「同属性打后排比打前排少 20%」的差额来源；
                       无敌/护盾来自 Boss 引擎运行时（不进效果容器，故效果徽章里看不到），
                       不标注时玩家面对"血条不动 + 画面零反馈"只能翻日志猜原因。 -->
                  <div
                    v-if="getRowTagLabel(e.id) || getDefenseLabel(e.id)"
                    class="effects-indicator enemy-effects state-indicator"
                  >
                    <span
                      v-if="getRowTagLabel(e.id)"
                      :class="['effect-badge', 'row-tag', combatStore.getEnemyRowLabel(e.id) === 'front' ? 'row-front' : 'row-back']"
                    >{{ getRowTagLabel(e.id) }}</span>
                    <span v-if="getDefenseLabel(e.id)" class="effect-badge defense-tag">
                      <BaseIcon :name="getEffectIcon('shield')" gradient="buff" :size="12" /> {{ getDefenseLabel(e.id) }}
                    </span>
                  </div>
                  <!-- 浮动伤害数字（每个敌人独立） -->
                  <div v-show="enemyFloatings[e.id]" :data-enemy-float="e.id" :class="['floating-damage', enemyFloatings[e.id]?.type || '']">
                    {{ enemyFloatings[e.id]?.text || '' }}
                  </div>
                </div>
            </div>
          </div>
        </div>

        <!-- VS 分隔（3D 档由舞台的两军对峙构图承担，不再放分隔线） -->
        <div v-if="!combatIn3D" ref="vsDividerRef" class="vs-divider" :class="{ 'flash': vsFlash }"><BaseIcon :name="COMMON_ICONS.crossedSwords" gradient="physical" :size="20" /></div>

        <!-- 玩家区域：3D 档只留状态条与宠物指令（头像 / 名字 / 飘字交给舞台的 billboard） -->
        <div class="combatant player-side" :class="{ 'shake': playerShake, 'crit-shake': playerCritShake, 'dodge-blink': playerDodgeBlink }">
          <div v-if="!combatIn3D" class="combatant-avatar"><BaseIcon :name="playerIcon" :size="28" /></div>
          <div v-if="!combatIn3D" class="combatant-info">
            <div class="combatant-name">{{ playerName }}</div>
            <div class="combatant-level">Lv.{{ playerLevel }}</div>
          </div>
          <div class="combatant-bars">
            <ResourceBar icon="health-normal" iconGradient="blood" name="生命" :current="playerHp" :max="playerMaxHp" :percent="playerHpPercent" type="hp" />
            <ResourceBar v-if="showManaBar" icon="magic-palm" iconGradient="mana" name="法力" :current="playerMp" :max="playerMaxMp" :percent="playerMpPercent" type="mp" />
            <!-- 职业专属资源条（怒气/能量/连击点/灵魂碎片/真气等） -->
            <ClassResourceBar
              v-for="sys in combatStore.resourceSystems"
              :key="sys.type"
              :resource-system="sys"
            />
            <!-- P3-156：宠物 HP 条（仅当有激活的召唤物时显示） -->
            <div :class="['pet-unit', petFx]">
              <PetHpBar v-if="combatStore.hasActivePet && combatStore.activePet" :pet="combatStore.activePet" :affinity="petAffinity" />
            <!-- P3-1：宠物指令面板（姿态/锁定目标/指令技能） -->
            <div v-if="hasActivePet" class="pet-command-bar">
              <button
                v-for="s in petStanceOptions"
                :key="s.id"
                :class="['pet-cmd-btn', { 'cmd-active': petStore.stance === s.id }]"
                :title="s.tips"
                :disabled="!canAct"
                @click="petStore.setStance(s.id)"
              >{{ s.label }}</button>
              <button
                class="pet-cmd-btn"
                :disabled="!canAct || !currentTarget"
                title="宠物持续攻击当前选中的敌人"
                @click="lockPetTarget"
              >锁敌</button>
              <select
                class="pet-cmd-select"
                :disabled="!canAct"
                :value="petStore.commandSkill ?? ''"
                @change="onPetSkillCommand"
              >
                <option value="">技能·自动</option>
                <option v-for="s in activePetSkillOptions" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            </div>
            <!-- Buff/Debuff 效果指示器 -->
            <template v-if="combatStore.playerEffects.effects.length > 0">
              <div class="effects-indicator">
                <span v-for="eff in combatStore.playerEffects.effects" :key="eff.id" :class="['effect-badge', 'effect-' + eff.type, isBuffEffect(eff.type) ? 'effect-buff' : 'effect-debuff']">
                  <BaseIcon :name="getEffectIcon(eff.type)" :gradient="isBuffEffect(eff.type) ? 'buff' : 'debuff'" :size="12" /> {{ getEffectTypeName(eff.type) }} {{ formatEffectValue(eff.type, eff.value) }} {{ eff.remainingTurns }}回合
                </span>
              </div>
            </template>
          </div>
          <!-- 浮动伤害数字（3D 档由舞台的 billboard 飘字承担，避免同一条伤害飘两次） -->
          <div v-show="playerFloating && !combatIn3D" :class="['floating-damage', playerFloating?.type || '']">
            {{ playerFloating?.text || '' }}
          </div>
        </div>
      </div>

      <!-- 战斗日志 -->
      <div class="combat-log" ref="logRef">
        <div v-for="log in logsReversed" :key="log.battleLogId" :class="['log-entry', 'log-' + log.actorType]">
          <span class="log-turn">[{{ log.turn }}]</span>
          <span class="log-msg">{{ log.message }}</span>
          <span v-if="log.damage && log.damage > 0" :class="['log-damage', getDamageTypeClass(log)]">
            {{ getDamageTypeIcon(log) }} -{{ log.damage }}
          </span>
          <span v-if="log.heal && log.heal > 0" class="log-heal"><BaseIcon name="health-increase" gradient="heal" :size="12" /> +{{ log.heal }}</span>
          <span v-if="log.isCrit" class="log-crit">暴击！</span>
          <span v-if="log.isDodge" class="log-dodge">闪避！</span>
        </div>
        <!-- P20-026：超出渲染上限的更早日志折叠提示（日志已倒序，故占位在底部） -->
        <div v-if="collapsedLogCount > 0" class="log-collapsed">更早日志已折叠（{{ collapsedLogCount }} 条）</div>
        <div v-if="logs.length === 0" class="log-empty">战斗即将开始...</div>
      </div>

      <!-- 行动按钮区域 -->
      <div class="combat-actions">
        <div class="action-row primary-actions">
          <button class="action-btn attack-btn" @click="doAction('attack')" :disabled="!canAct">
            <BaseIcon name="sword-clash" gradient="physical" :size="16" /> 普通攻击
          </button>
          <!-- P3-156：召唤宠物按钮（仅术士显示） -->
          <button v-if="isPetClass" :class="['action-btn', 'pet-btn', petBtnFx]" @click="openPetSummonModal" :disabled="!canAct">
            <BaseIcon name="game-icons:imp" gradient="buff" :size="16" /> {{ hasActivePet ? '宠物' : '召唤' }}
          </button>
          <!-- P17-024：防御姿态（挂 defend_stance 减伤，结束回合） -->
          <button class="action-btn defend-btn" @click="doAction('defend')" :disabled="!canAct">
            <BaseIcon name="game-icons:shield" gradient="metal" :size="16" /> 防御
          </button>
          <button class="action-btn item-btn" @click="openItemModal" :disabled="!canAct || !hasConsumables">
            <BaseIcon name="potion-ball" gradient="heal" :size="16" /> 物品
          </button>
          <button class="action-btn skip-btn" @click="doSkip" :disabled="!canAct">
            <BaseIcon name="next-button" gradient="metal" :size="16" /> 跳过
          </button>
          <button class="action-btn flee-btn" @click="doAction('flee')" :disabled="!canAct || combatStore.hasBossEnemy">
            <BaseIcon name="run" gradient="dodge" :size="16" /> 逃跑
          </button>
        </div>
        <!-- P20-002：德鲁伊形态切换入口（职业门禁口径同「宠物仅猎人/术士」；切换消耗当前回合，冷却中/未解锁禁用） -->
        <div v-if="isDruidClass && switchableForms.length > 0" class="action-row form-actions">
          <button
            v-for="form in switchableForms"
            :key="form.id"
            :class="['action-btn', 'form-btn', { 'on-cooldown': formCooldownRemaining > 0 }]"
            :disabled="!canAct || formCooldownRemaining > 0"
            :title="form.description"
            @click="doFormSwitch(form.id)"
          >
            <BaseIcon :name="form.icon" gradient="buff" :size="16" /> {{ form.name }}
            <span v-if="formCooldownRemaining > 0" class="form-cooldown">冷却 {{ formCooldownRemaining }}</span>
          </button>
        </div>
        <!-- P20-025：被沉默时给出可见原因，并同步置灰全部技能按钮（判定与 playerAction 的施放门禁同源） -->
        <div v-if="isPlayerSilenced" class="skill-blocked-tip">沉默中，无法施放技能</div>
        <div class="action-row skill-actions" v-if="equippedSkills.length > 0">
          <button
            v-for="skill in equippedSkills"
            :key="skill.id"
            class="action-btn skill-btn"
            :class="{ 'no-mp': !canCastSkill(skill), 'on-cooldown': skillsStore.isOnCooldown(skill.id), 'silenced': isPlayerSilenced }"
            @click="doSkill(skill.id)"
            :disabled="!canAct || isPlayerSilenced || !canCastSkill(skill) || skillsStore.isOnCooldown(skill.id)"
          >
            <span class="skill-icon"><BaseIcon :name="skill.icon" :size="18" /></span>
            <span class="skill-name">{{ skill.name }}</span>
            <span :class="['skill-effect', `skill-effect-${skill.type}`]">{{ getSkillEffectText(skill) }}</span>
            <span class="skill-cost">{{ getSkillCostText(skill) }}</span>
            <span v-if="getTargetTypeText(skill.targetType)" class="skill-target">{{ getTargetTypeText(skill.targetType) }}</span>
            <span v-if="skillsStore.isOnCooldown(skill.id)" class="skill-cooldown">
              冷却 {{ skillsStore.getCooldownRemaining(skill.id) }}
            </span>
          </button>
        </div>
        <!-- 敌人回合遮罩 -->
        <div v-if="!isPlayerTurn && isFighting" class="enemy-turn-overlay">
          <span class="enemy-turn-text"><BaseIcon :name="COMMON_ICONS.uncertainty" gradient="shadow" :size="16" /> 敌人行动中...</span>
        </div>
      </div>
    </div>

    <!-- 战斗结果弹窗：延迟到死亡 / 胜负演出播过一段之后再盖上（见 RESULT_OVERLAY_DELAY_MS） -->
    <div v-if="combatStore.combatResult && resultOverlayVisible" class="result-overlay">
      <div ref="resultPopupRef" class="result-popup">
        <div ref="resultIconRef" class="result-icon"><BaseIcon :name="resultIconName" :gradient="resultIconGradient" :size="24" /></div>
        <div ref="resultTextRef" :class="['result-text', 'result-' + combatStore.combatResult]">
          {{ resultText }}
        </div>
        <div class="result-rewards" v-if="combatStore.combatResult === 'victory'">
          <div v-if="combatStore.expGained > 0" class="reward-item"><BaseIcon name="star-formation" gradient="gold" :size="14" /> +{{ combatStore.expGained }} 经验</div>
          <div v-if="combatStore.goldGained > 0" class="reward-item"><BaseIcon :name="COMMON_ICONS.gold" gradient="gold" :size="14" /> +{{ combatStore.goldGained }} 金币</div>
          <!-- P20-027：战利品明细（原本只有一行战斗日志，3 秒自动关闭后无处回看） -->
          <div v-for="loot in combatStore.combatLoot" :key="loot.id" :class="['reward-item', 'loot-item', loot.lostAmount > 0 ? 'loot-lost' : '']">
            <BaseIcon name="backpack" gradient="gold" :size="14" /> {{ loot.itemName }} x{{ loot.amount }}
            <span v-if="loot.lostAmount > 0" class="loot-lost-note">
              （{{ loot.lostAmount }} 件背包已满未入包{{ loot.salvageGold > 0 ? `，已折现 ${loot.salvageGold} 金币` : '' }}）
            </span>
          </div>
        </div>
        <div class="result-countdown" v-if="autoCloseCountdown > 0">
          {{ autoCloseCountdown }} 秒后自动关闭
        </div>
        <button class="result-close-btn" @click="handleClose">确定</button>
      </div>
    </div>

    <!-- 物品选择弹窗 -->
    <div v-if="showItemModal" class="item-modal-overlay" @click.self="showItemModal = false">
      <div class="item-modal">
        <div class="item-modal-header">
          <span>选择物品</span>
          <button class="item-modal-close" @click="showItemModal = false; eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_item_modal_close' })"><BaseIcon :name="COMMON_ICONS.cancel" :size="16" /></button>
        </div>
        <div class="item-modal-body">
          <!-- C3：装备技能分区（已装备魔法武器主动技能） -->
          <template v-if="equippedUsableItems.length > 0">
            <div class="item-section-label">装备技能</div>
            <div
              v-for="item in equippedUsableItems"
              :key="'eq_' + item.itemId"
              class="item-option item-option-equipped"
              @click="useItem(item.itemId, item.index)"
            >
              <ItemIcon :icon="item.icon" :rarity="item.rarity" size="md" />
              <div class="item-info">
                <span class="item-name">{{ item.name }}</span>
                <span class="item-desc">{{ item.description }}</span>
              </div>
              <span class="item-count item-count-equipped">已装备</span>
            </div>
          </template>
          <!-- 消耗品分区 -->
          <template v-if="consumableItems.length > 0">
            <div class="item-section-label">消耗品</div>
            <div
              v-for="item in consumableItems"
              :key="item.itemId"
              class="item-option"
              @click="useItem(item.itemId, item.index)"
            >
              <ItemIcon :icon="item.icon" :rarity="item.rarity" size="md" />
              <div class="item-info">
                <span class="item-name">{{ item.name }}</span>
                <span class="item-desc">{{ item.description }}</span>
              </div>
              <span class="item-count">x{{ item.count }}</span>
            </div>
          </template>
          <div v-if="itemMenuEntries.length === 0" class="item-empty">没有可用的物品</div>
        </div>
      </div>
    </div>

    <!-- P3-156：宠物召唤选择弹窗 -->
    <PetSummonPopup
      v-if="showPetSummonModal"
      :unlocked-pets="unlockedWarlockPets"
      :current-resource="petResourceCurrent"
      :max-resource="petResourceMax"
      :resource-name="petResourceName"
      :has-active-pet="!!combatStore.hasActivePet"
      :active-pet-id="combatStore.activePet?.petId ?? null"
      :class-id="characterStore.classId"
      :resummon-cooldown="combatStore.petResummonCooldown"
      @summon="handlePetSummon"
      @dismiss="handlePetDismiss"
      @close="showPetSummonModal = false"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * @fileoverview 战斗弹窗组件
 * @description 回合制战斗界面，支持普通攻击、技能释放、物品使用和逃跑等行动，包含回合日志、伤害浮动数字和战斗结果展示
 */

import { ref, computed, watch, nextTick, onMounted, onUnmounted, defineAsyncComponent } from 'vue';
import { errorHandler } from '@/services/ErrorHandler';
import { useToast } from '@/composables/useToast';
import { useCombatStore } from '@/modules/combat';
import { usePetStore } from '@/modules/combat/pets';
// P20-002：形态切换动作的目标形态类型
import type { DruidFormType } from '@/modules/combat/forms';
import { ResourceSystemFactory } from '@/modules/combat/resources';
import { useCharacterStore } from '@/modules/character';
import { useSkillStore } from '@/modules/skill';
import { useInventoryStore } from '@/modules/inventory';
import { useEquipmentStore } from '@/modules/equipment';
import { useCombatUiHelpers } from '@/composables/useCombatUiHelpers';
import { eventBus, GameEvents } from '@/modules/bus';
// P21-023：notifyRejectedAction 入参放宽为 { message?: string }，本组件不再直接引用 CombatActionResult
import type { CombatResult, CombatActionType } from '@/modules/combat';
import type { Skill } from '@/modules/skill';
import type { ItemRarity } from '@/modules/inventory';
import { describeEffect } from '@/modules/item/descriptors';
import { hasCapability } from '@/modules/item/capabilityRegistry';
import ResourceBar from '@/components/common/ResourceBar.vue';
import ClassResourceBar from '@/components/common/ClassResourceBar.vue';
import PetHpBar from '@/components/common/PetHpBar.vue';
import ItemIcon from '@/components/common/ItemIcon.vue';
import BaseIcon from '@/components/common/BaseIcon.vue';
import Scene3DStatus from '@/components/common/Scene3DStatus.vue';
import { COMMON_ICONS } from '@/config/icons';
import PetSummonPopup from '@/components/popup/PetSummonPopup.vue';
import { animateResultPopup } from '@/modules/animation';
// QA-5 阶段四：抽离的 4 个 composable（通过 combat 模块公共入口导入，符合 ARCH-4 规范）
import { useCombatSpeed, useCombatAutoClose, useBossIntroOverlay, useCombatAnimations } from '@/modules/combat';
// 3D 化改造 D2：只取档位决策，直接从组合式文件导入 —— 走 components/three 桶文件会把
// three + TresJS 静态拉进本弹窗 chunk，懒加载就失去意义
import { useRenderMode } from '@/components/three/composables/useRenderMode';

/** 3D 战斗舞台按需懒加载：three + TresJS 约 600KB，只在 3D 档进网络 */
// D4：占位与失败出口交给 3D 专用组件（旋转指示 + 重新加载 + 切回 2D 的指引）
const CombatStage3D = defineAsyncComponent({
  loader: () => import('@/components/three/CombatStage3D.vue'),
  loadingComponent: Scene3DStatus,
  errorComponent: Scene3DStatus,
  delay: 200,
  timeout: 20000,
});

const emit = defineEmits<{
  (e: 'close', result?: CombatResult): void;
}>();

/**
 * 3D 化改造 D2：战斗舞台的渲染档位
 *
 * 与 GameMain 同一判据（档位为 3D 且设备真能建出 WebGL2 上下文）。3D 档只替换
 * **演出层**（敌人网格 / VS 分隔 / 玩家头像）为 TresJS 舞台，资源条、宠物指令、
 * 战斗日志、技能栏等操作面板一律保留 DOM，两条档位共用同一套 Store 与结算路径。
 */
const render = useRenderMode();
const combatIn3D = computed(() => render.is3D.value && render.webgl2Supported.value);

/** 组件是否已卸载，防止异步回调在卸载后修改状态触发 Vue DOM 错误 */
const isUnmounted = ref(false);

/**
 * 动画定时器集合
 *
 * 收集所有短时动画 setTimeout（浮动数字、震动、闪避、屏幕闪白、Boss 介绍等），
 * 在 onUnmounted 中统一清理，防止组件卸载后定时器仍触发并访问已卸载组件的响应式状态
 * （触发 Vue "unmounted component" 警告或状态不一致）。
 */
const animationTimers = new Set<ReturnType<typeof setTimeout>>();

/**
 * 注册动画定时器
 *
 * 包装 setTimeout：定时器执行后自动从集合中移除；
 * 组件卸载时通过 clearAllAnimationTimers 统一清理未触发的定时器。
 */
function setAnimTimer(fn: () => void, delay: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    animationTimers.delete(timer);
    fn();
  }, delay);
  animationTimers.add(timer);
  return timer;
}

/** 清理所有未触发的动画定时器（onUnmounted 调用） */
function clearAllAnimationTimers(): void {
  animationTimers.forEach(t => clearTimeout(t));
  animationTimers.clear();
}

/** 撤销一个还没触发的动画定时器（结果面板延迟被新一场战斗打断时用） */
function cancelAnimTimer(timer: ReturnType<typeof setTimeout> | null): void {
  if (timer == null) return;
  animationTimers.delete(timer);
  clearTimeout(timer);
}

/**
 * 结算面板盖上前的演出留白（毫秒）
 *
 * 清单 3.10 判据「胜负演出后才切结算面板」：`combatResult` 在 `endCombat` 内同步赋值，
 * 面板若直接跟着它渲染，就与单位消失挤在同一帧（真机取证同为 548ms），玩家看不到任何
 * 倒地过程。这里把面板挂到 `COMBAT_RESULT_FINALIZED` 之后再延迟这么久才盖上。
 *
 * 与 3D 舞台的收尾保留窗 `STAGE_END_HOLD_MS = 1100ms` 是一对配套常量，必须满足
 * **本延迟 < 保留窗**，让玩家先看见单位倒下、再被面板盖住；面板反过来若晚于保留窗结束，
 * 玩家就会先看见空场再看见面板。
 *
 * 前提（已核实，不需要额外加门禁）：所有行动按钮都吃 `:disabled="!canAct"`，
 * 而 `canAct` 里已含 `!combatStore.combatResult`，所以这 800ms 内按钮本来就是灰的，
 * 延迟不会给玩家留出"点了没反应"的窗口。
 */
const RESULT_OVERLAY_DELAY_MS = 800;

const characterStore = useCharacterStore();
const skillsStore = useSkillStore();
const inventoryStore = useInventoryStore();
const equipmentStore = useEquipmentStore();
const combatStore = useCombatStore();
const logRef = ref<HTMLElement | null>(null);
const isAnimating = ref(false);
/**
 * 结算面板是否已盖上
 *
 * `combatResult` 置位的那一刻不渲染面板，先让 3D 舞台播完倒地 / 胜负演出，
 * 延迟 `RESULT_OVERLAY_DELAY_MS` 后才由 `COMBAT_RESULT_FINALIZED` 的处理链翻真；
 * `combatResult` 回到 null（新一场战斗开打）时复位。
 */
const resultOverlayVisible = ref(false);
/** 结算面板延迟定时器（挂在 animationTimers 池里，卸载由 clearAllAnimationTimers 清理） */
let resultOverlayTimer: ReturnType<typeof setTimeout> | null = null;
const showItemModal = ref(false);
// P3-156：宠物召唤弹窗状态
const showPetSummonModal = ref(false);
// ==================== QA-5 阶段四：Composable 调用 ====================

// 倍速切换（combatSpeed + toggleSpeed）
const { combatSpeed, toggleSpeed } = useCombatSpeed();

// 自动关闭倒计时（autoCloseCountdown + scheduleAutoClose + clearAutoClose）
const {
  autoCloseCountdown,
  scheduleAutoClose,
  clearAutoClose: clearAutoCloseTimer,
  handleClose: handleCloseAutoClose,
} = useCombatAutoClose(() => {
  emit('close', combatStore.combatResult || undefined);
});

// 当前目标敌人 ID（animations 依赖注入需要，提前声明）
const currentTarget = computed(() => combatStore.currentTarget);

// Boss 出场演出（showBossIntro + onBossIntro + dispose）
const {
  showBossIntro,
  bossIntroIcon,
  bossIntroName,
  bossIntroLines,
  bossIntroOverlayRef,
  bossIntroIconRef,
  bossIntroNameRef,
  bossIntroLineRefs,
  onBossIntro,
  dispose: disposeBossIntro,
} = useBossIntroOverlay({
  getCombatSpeed: () => combatSpeed.value,
  setAnimTimer,
  isUnmounted,
});

// 战斗视觉特效（震动/闪避/浮动数字/屏幕闪白/VS 闪光/Boss 阶段转换 + 事件处理）
const {
  enemyShakes,
  enemyCritShakes,
  enemyDodgeBlinks,
  enemyFloatings,
  playerShake,
  playerCritShake,
  playerDodgeBlink,
  vsFlash,
  playerFloating,
  screenFlash,
  screenFlashType,
  showPhaseTransition,
  phaseTransitionEffect,
  phaseTransitionName,
  screenFlashRef,
  phaseBackdropRef,
  phaseContentRef,
  vsDividerRef,
  PHYSICAL_PARTICLES,
  HEAL_PARTICLES,
  MANA_PARTICLES,
  CRIT_PARTICLES,
  showFloating,
  triggerShake,
  triggerCritShake,
  triggerHealGlow,
  triggerManaGlow,
  triggerCritBorderFlash,
  triggerParticles,
  triggerVsFlash,
  applyCombatDamageEffects,
  onCritHit,
  onEnemyDealDamage,
  onPetDealDamage,
  onDamageBlocked,
  onDodge,
  onBossPhase,
  dispose: disposeCombatAnimations,
} = useCombatAnimations({
  getCombatSpeed: () => combatSpeed.value,
  setAnimTimer,
  isUnmounted,
  getCurrentTargetId: () => currentTarget.value?.id,
});

// vue-tsc 无法检测解构后的模板 ref 在 <template> 中的使用，需显式标记
void [bossIntroOverlayRef, bossIntroIconRef, bossIntroNameRef, screenFlashRef, phaseBackdropRef, phaseContentRef, vsDividerRef];

// 战斗状态 - 直接从 Combat Store 响应式数据派生
const turn = computed(() => combatStore.turn);
const turnCount = computed(() => combatStore.turnCount);
const logs = computed(() => combatStore.combatLogs);

/**
 * P20-026：日志面板单帧渲染上限（条）
 *
 * 日志区只有 `max-height: 160px` 的滚动窗口，但原实现把 Store 里的**全部**日志一次性铺进
 * DOM：挂几百回合（或反复点「跳过」）就能堆到上千个 `.log-entry` 节点，滚动与 patch 成本
 * 随回合线性上涨。展示侧只渲染最近这些条，更早的出折叠占位。
 *
 * 注意与 P20-018 的口径分离：**Store 仍保留全量日志**（增量落库指针 `lastSavedIndex` 依赖
 * 数组不被就地裁剪，落库范围也必须完整），本上限只作用于渲染，不改变数据。
 */
const MAX_RENDERED_LOGS = 300;

/**
 * 战斗日志倒序（最新在最上面），并裁剪到最近 `MAX_RENDERED_LOGS` 条（P20-026）
 *
 * P13-015：addCombatLog 用 push 不替换数组引用，故不能用"引用是否变化"做缓存。
 * `slice` 返回新数组，`reverse` 原地反转的是这个副本，不会污染 Store 里的日志顺序。
 */
const logsReversed = computed(() => logs.value.slice(-MAX_RENDERED_LOGS).reverse());

/** P20-026：未渲染的更早日志条数（0 = 无折叠，不出占位） */
const collapsedLogCount = computed(() => Math.max(0, logs.value.length - MAX_RENDERED_LOGS));

// 动画状态、Boss 出场演出状态、Boss 阶段转换状态、模板 refs 已迁移至 useCombatAnimations / useBossIntroOverlay

// 结果弹窗模板 refs（用于结果弹窗动画，保留在组件中）
const resultPopupRef = ref<HTMLElement | null>(null);
const resultIconRef = ref<HTMLElement | null>(null);
const resultTextRef = ref<HTMLElement | null>(null);

// 玩家数据（从 characterStore 读取，与主界面一致）
const playerName = computed(() => characterStore.name);
const playerLevel = computed(() => characterStore.level);
const playerIcon = computed(() => characterStore.raceIcon || 'person');
const playerHp = computed(() => characterStore.hp);
const playerMaxHp = computed(() => characterStore.maxHp);
const playerMp = computed(() => characterStore.mana);
const playerMaxMp = computed(() => characterStore.maxMana);
// P12-021 修复：除零保护，max<=0 时返回 0 避免 NaN
const playerHpPercent = computed(() => playerMaxHp.value <= 0 ? 0 : Math.max(0, Math.min(100, (playerHp.value / playerMaxHp.value) * 100)));
const playerMpPercent = computed(() => playerMaxMp.value <= 0 ? 0 : Math.max(0, Math.min(100, (playerMp.value / playerMaxMp.value) * 100)));

/** 是否显示 MP 资源条（战士/盗贼/猎人等替代型资源职业隐藏 MP 条） */
const showManaBar = computed(() => !ResourceSystemFactory.replacesMana(characterStore.classId));

// P3-163：UI 辅助函数抽离到 useCombatUiHelpers composable
const {
  getSkillCostText, canCastSkill, getHpPercent,
  getEnemiesInRow, getEnemyEffects, getEnemyEffectCount,
  buildItemDescription, getSkillEffectText, getTargetTypeText,
  getDamageTypeClass, getDamageTypeIcon,
  isBuffEffect, formatEffectValue, getEffectIcon, getEffectTypeName,
} = useCombatUiHelpers();

/**
 * 2D 档的敌人排布（后排在上、前排在下，与"我方在左、敌方在右"的对峙构图配套）
 *
 * 只有真的有敌人的排才出现在列表里：旧版固定渲染 3×2 六格并给空位画"空位"占位卡，
 * 遭遇一两只怪时画面一半是灰卡，信息密度极低。
 */
const enemyRows = computed<Array<{ row: 'back' | 'front'; enemies: ReturnType<typeof getEnemiesInRow> }>>(() =>
  (['back', 'front'] as const)
    .map(row => ({ row, enemies: getEnemiesInRow(row) }))
    .filter(group => group.enemies.length > 0),
);

/**
 * P20-024：敌人卡站位标签文案（前排 / 后排）。
 * 站位减伤对玩家是"同属性却少打 20%"的隐形规则，标注后差额可自证。
 */
function getRowTagLabel(enemyId: string): string {
  const row = combatStore.getEnemyRowLabel(enemyId);
  return row === 'front' ? '前排' : row === 'back' ? '后排' : '';
}

/** P20-024：Boss 防御机制的只读徽章文案（无敌 / 护盾 N），无则空串 */
function getDefenseLabel(enemyId: string): string {
  // P21-035 修复：`?? { invulnerable: false, shield: 0 }` 与 `playerDisabledActions`
  // 同一组件测试口径——`createStubPinia` 把 setup store 的方法替成返回 undefined 的 spy，
  // 渲染期直接取 `.invulnerable` 会让每个挂载用例抛 TypeError（敌卡上有徽章表达式）。
  // 真实 Store 恒返回 `EnemyDefenseState` 对象，兜底只影响测试环境，不改变线上语义。
  const defense = combatStore.getEnemyDefenseState(enemyId) ?? { invulnerable: false, shield: 0 };
  if (defense.invulnerable) return '无敌';
  if (defense.shield > 0) return `护盾 ${defense.shield}`;
  return '';
}

// 状态
const isPlayerTurn = computed(() => turn.value === 'player');
const isFighting = computed(() => !combatStore.combatResult);
const canAct = computed(() => isPlayerTurn.value && isFighting.value && !isAnimating.value);

/**
 * P20-025：玩家当前被控制效果禁用的行动类型（沉默 → 'skill'，眩晕/冻结 → 全禁）。
 *
 * 判定取自效果注册表（Store 的 `getPlayerDisabledActions`），与 `playerAction` 的拒绝分支同源，
 * UI 不再自己维护「哪些效果算沉默」。`?? []` 是组件测试口径：`createStubPinia` 会把 Store
 * 方法替换成返回 undefined 的 spy，渲染期直接取 `.types` 会让每个用例抛 TypeError。
 */
const playerDisabledActions = computed<string[]>(
  () => combatStore.getPlayerDisabledActions()?.types ?? []
);
/** P20-025：被沉默时技能按钮必须置灰并给出原因，原先 4 个按钮全亮、点击零反馈 */
const isPlayerSilenced = computed(() => playerDisabledActions.value.includes('skill'));

// 可用技能：使用 skillsStore 响应式数据，确保角色切换后自动更新
const equippedSkills = computed<Skill[]>(() => {
  try {
    const equipped = skillsStore.equippedSkills;
    if (equipped && equipped.length > 0) return equipped.filter((s): s is Skill => s !== null).slice(0, 4);
    const unlocked = skillsStore.unlockedSkills;
    return (unlocked || []).slice(0, 4);
  } catch (e) {
    console.error(e);
    errorHandler.report(e);
    return [];
  }
});

// 消耗品物品：使用 inventoryStore 响应式数据
const consumableItems = computed(() => {
  try {
    const inventory = inventoryStore.inventory;
    return inventory
      .map((invItem, index) => {
        const info = inventoryStore.getItemInfo(invItem.itemId);
        if (!info || info.kind !== 'consumable') return null;
        return {
          index,
          itemId: invItem.itemId,
          count: invItem.count,
          name: info.name,
          icon: info.icon || 'backpack',
          description: buildItemDescription(info),
          rarity: info.rarity
        };
      })
      .filter(Boolean) as { index: number; itemId: string; count: number; name: string; icon: string; description: string; rarity: ItemRarity }[];
  } catch (e) {
    console.error(e);
    errorHandler.report(e);
    return [];
  }
});

/**
 * 已装备的可使用物品（C3：复合物品 — 魔法武器主动技能）
 *
 * 从 equipmentStore.equipment 读取所有已装备物品，过滤声明了 'usable' 能力的
 * （当前仅法杖）。这些物品不在背包中，但可在战斗中通过物品菜单施放主动技能。
 * 设计语义：持杖施法 — 法杖必须装备到武器槽后才能在战斗中使用。
 * 与 consumableItems 的差异：来源 equipmentStore（不在背包）；数量恒为 1；使用不消耗。
 */
const equippedUsableItems = computed(() => {
  try {
    const result: { index: number; itemId: string; count: number; name: string; icon: string; description: string; rarity: ItemRarity }[] = [];
    Object.values(equipmentStore.equipment).forEach((equippedItem) => {
      if (!equippedItem) return;
      const item = equippedItem.item;
      if (!hasCapability(item, 'usable')) return;
      result.push({
        index: -1,  // 装备不在背包索引中，useItem 传入 index=-1 标识装备来源
        itemId: item.id,
        count: 1,
        name: item.name,
        icon: item.icon || 'backpack',
        description: item.effects?.map(describeEffect).join('，') || item.description,
        rarity: item.rarity,
      });
    });
    return result;
  } catch (e) {
    console.error(e);
    errorHandler.report(e);
    return [];
  }
});

/** 物品菜单条目（合并已装备可使用物品 + 消耗品，装备技能优先展示） */
const itemMenuEntries = computed(() => [
  ...equippedUsableItems.value,
  ...consumableItems.value,
]);

// C3：含已装备可使用物品或消耗品时均可打开物品菜单
const hasConsumables = computed(() => itemMenuEntries.value.length > 0);

// ==================== P3-156：宠物系统 UI 辅助 ====================

/** 宠物 Store（P3-2：读取养成数据/亲密度） */
const petStore = usePetStore();

/** 当前职业是否为宠物职业（术士或猎人） */
const isPetClass = computed(() => characterStore.classId === 'warlock' || characterStore.classId === 'hunter');

// ==================== P20-002：德鲁伊形态切换 UI 辅助 ====================

/**
 * 当前职业是否为德鲁伊
 * 门禁口径与上方 `isPetClass` 完全一致（组件层只按 `characterStore.classId` 判定显隐，
 * 真正的拒绝由 combat store 的 `playerSwitchForm` 兜底），避免出现第三套职业判断。
 */
const isDruidClass = computed(() => characterStore.classId === 'druid');

/** 可切换形态列表（不含当前形态，数据源为形态 Store → 战斗上下文 → 战斗 Store） */
const switchableForms = computed(() => combatStore.switchableForms);

/** 形态切换冷却剩余回合数（>0 时按钮禁用） */
const formCooldownRemaining = computed(() => combatStore.formCooldownRemaining);

/** 当前是否有激活的宠物 */
const hasActivePet = computed(() => !!combatStore.hasActivePet);

/** 当前宠物亲密度（P3-2：养成数据，供 PetHpBar 展示属性加成） */
const petAffinity = computed(() => {
  const pet = combatStore.activePet;
  if (!pet) return undefined;
  return petStore.growth[pet.petId]?.affinity ?? 0;
});

/** 已解锁的宠物列表（供 PetSummonPopup 展示，术士/猎人通用） */
const unlockedWarlockPets = computed(() => combatStore.unlockedPets || []);

/** 宠物召唤资源类型（术士=灵魂碎片，猎人=集中值） */
const petResourceType = computed(() => characterStore.classId === 'hunter' ? 'focus' : 'soul_shard');

/** 宠物召唤资源系统 */
const petResourceSystem = computed(() =>
  combatStore.resourceSystems.find(sys => sys.type === petResourceType.value)
);

/** 当前资源数量 */
const petResourceCurrent = computed(() => petResourceSystem.value?.currentValue ?? 0);

/** 资源上限 */
const petResourceMax = computed(() => petResourceSystem.value?.maxValue ?? 0);

/** 资源名称 */
const petResourceName = computed(() => characterStore.classId === 'hunter' ? '集中值' : '灵魂碎片');

/** 打开宠物召唤弹窗 */
function openPetSummonModal(): void {
  if (!canAct.value) return;
  showPetSummonModal.value = true;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_pet_summon_btn' });
}

// ==================== P3-1：宠物指令面板 ====================

/** 宠物姿态选项 */
const petStanceOptions = [
  { id: 'active' as const, label: '主动', tips: '按宠物习性自主选择目标并攻击' },
  { id: 'defensive' as const, label: '防御', tips: '护卫主人，优先攻击正在攻击你的敌人' },
  { id: 'passive' as const, label: '被动', tips: '不主动行动，仅响应指令' },
];

/** 当前宠物可指令的技能列表 */
const activePetSkillOptions = computed(() => combatStore.activePet?.skills ?? []);

/** 锁定目标：宠物持续攻击当前选中敌人 */
function lockPetTarget(): void {
  const target = currentTarget.value;
  if (!target) return;
  petStore.setCommandTarget(target.id);
  eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_pet_lock_target_btn' });
}

/** 指令技能选择（空值 = 取消指令，恢复自动） */
function onPetSkillCommand(e: Event): void {
  const value = (e.target as HTMLSelectElement).value;
  petStore.setCommandSkill(value || null);
}

// ==================== P3-3：宠物演出反馈 ====================

/** 宠物区域演出动效类（召唤弹出） */
const petFx = ref('');
/** 召唤按钮演出动效类（阵亡警示/可重召脉冲） */
const petBtnFx = ref('');
let petFxTimer: ReturnType<typeof setTimeout> | null = null;
let petBtnFxTimer: ReturnType<typeof setTimeout> | null = null;

function triggerPetFx(cls: string, duration = 900): void {
  petFx.value = cls;
  if (petFxTimer) clearTimeout(petFxTimer);
  petFxTimer = setTimeout(() => { petFx.value = ''; }, duration);
}

function triggerPetBtnFx(cls: string, duration = 900): void {
  petBtnFx.value = cls;
  if (petBtnFxTimer) clearTimeout(petBtnFxTimer);
  petBtnFxTimer = setTimeout(() => { petBtnFx.value = ''; }, duration);
}

/** 召唤成功：宠物区弹出动效 + 提示 */
function onPetSummoned(data: { name: string }): void {
  triggerPetFx('pet-fx-summon');
  useToast().show({ message: `${data.name} 加入战斗`, type: 'success' });
}

/** 阵亡：召唤按钮红闪警示 + 提示 */
function onPetDied(data: { name: string }): void {
  triggerPetBtnFx('pet-btn-fx-death');
  useToast().show({ message: `${data.name} 阵亡`, type: 'warning' });
}

/** 重召冷却结束：召唤按钮绿色脉冲 + 提示 */
function onPetResummonReady(): void {
  triggerPetBtnFx('pet-btn-fx-ready');
  useToast().show({ message: '宠物已可以重新召唤', type: 'info' });
}

/** 处理宠物召唤 */
function handlePetSummon(petType: import('@/modules/combat/pets').PetType): void {
  const result = combatStore.summonPet(petType);
  if (result.success) {
    showPetSummonModal.value = false;
  } else {
    // P15-991 修复：召唤失败原为静默（result.success=false 时不做任何反馈），
    // 玩家点击召唤后无响应。补 danger toast 透出失败原因并关闭召唤选择窗。
    useToast().show({ message: result.message || '召唤宠物失败', type: 'danger' });
    showPetSummonModal.value = false;
  }
}

/** 处理宠物解散 */
function handlePetDismiss(): void {
  const result = combatStore.dismissPet();
  if (result.success) {
    showPetSummonModal.value = false;
  } else {
    // P18-009 修复：与 handlePetSummon（P15-991）对称补失败反馈并关窗。
    // dismissPet 的四条拒绝（非本回合 / 初始化中 / 正在执行行动 / 被控制）都带中文 message，
    // 原实现全部丢弃 → 玩家点击「解散当前宠物」后既无提示也不关窗，表现为界面卡死。
    useToast().show({ message: result.message || '解散宠物失败', type: 'danger' });
    showPetSummonModal.value = false;
  }
}

const resultText = computed(() => {
  switch (combatStore.combatResult) {
    case 'victory': return '战斗胜利！';
    case 'defeat': return '战斗失败...';
    case 'fled': return '成功逃跑！';
    default: return '';
  }
});

/** 战斗结果图标名称 */
const resultIconName = computed(() => {
  if (combatStore.combatResult === 'victory') return 'laurel-crown';
  if (combatStore.combatResult === 'defeat') return 'death-skull';
  return 'run';
});

/** 战斗结果图标渐变 */
const resultIconGradient = computed(() => {
  if (combatStore.combatResult === 'victory') return 'gold';
  if (combatStore.combatResult === 'defeat') return 'debuff';
  return 'dodge';
});

/** P14-802 修复：watch logs.length 而非 logs 引用（P13-015 后 addCombatLog 用 push 不替换引用，watch 不触发） */
watch(() => logs.value.length, () => {
  nextTick(() => scrollToTop());
});

function scrollToTop() {
  if (logRef.value) {
    logRef.value.scrollTop = 0;
  }
}

// 视觉特效触发函数（showFloating / triggerShake / triggerCritShake / triggerDodgeBlink /
// triggerScreenFlash / triggerMagicPulse / triggerHealGlow / triggerManaGlow /
// triggerCritBorderFlash / triggerParticles / triggerVsFlash）、粒子配置常量
// （PHYSICAL_PARTICLES / MAGIC_PARTICLES / HEAL_PARTICLES / MANA_PARTICLES / CRIT_PARTICLES）、
// 事件处理（onCritHit / onEnemyDealDamage / onDodge / onBossIntro / onBossPhase）、
// 编排函数（applyCombatDamageEffects）已迁移至 useCombatAnimations / useBossIntroOverlay

// 选择攻击目标
function selectTarget(enemyId: string) {
  if (!canAct.value) return;
  const e = combatStore.enemies.find(en => en.id === enemyId);
  if (e && e.hp > 0) {
    // P15-991 修复：原直写 combatStore.targetEnemyId 绕过 action，改走公开 action 统一收口
    combatStore.setTargetEnemy(enemyId);
  }
}

/**
 * P20-025：玩家行动被 Store 拒绝时的统一反馈
 *
 * `playerAction` 的每一条拒绝分支（不是你的回合 / 战斗初始化中 / 正在执行行动中 /
 * 被控制 / 被沉默 / 没有可攻击的目标 / 资源不足）都带中文 message，但 `doAction`、
 * `doSkill`、`useItem` 三处调用点原来只复位 `isAnimating` 就 `return`，把原因整段丢弃，
 * 玩家表现为「点了没反应」，只能反复点。口径对齐召唤/解散宠物（P15-991 / P18-009）：
 * 失败必弹 toast。
 */
// P21-023：入参放宽为「带 message 的任意行动结果」，使 skipTurn 的 SkipTurnResult 也能复用同一收口
function notifyRejectedAction(result: { message?: string }, fallback: string): void {
  useToast().show({ message: result.message || fallback, type: 'warning' });
}

// 执行玩家动作（普通攻击/逃跑）
async function doAction(type: CombatActionType) {
  if (!canAct.value) return;
  eventBus.emit(GameEvents.UI_CLICK, { source: `combat_${type}` });
  isAnimating.value = true;
  triggerVsFlash();

  try {
    const result = await combatStore.playerAction({ type });

    if (isUnmounted.value) return;

    if (!result.success) {
      notifyRejectedAction(result, '行动失败');
      isAnimating.value = false;
      return;
    }

    // 视觉特效：伤害效果提取为 applyCombatDamageEffects
    // 暴击特效（critShake / screenFlash）由 COMBAT_CRITICAL_HIT EventBus 事件驱动，避免双重触发
    // 闪避特效由 COMBAT_DODGE EventBus 事件驱动
    applyCombatDamageEffects(result);

    if (combatStore.combatResult) {
      // 战斗结束（击败/逃跑失败等）
      isAnimating.value = false;
    }
    // P14-907 修复：若 playerAction resolve 后仍为玩家回合（如 buff/防御无回合切换），主动复位 isAnimating
    else if (combatStore.turn === 'player') {
      isAnimating.value = false;
    }
    // 否则 isAnimating 由 watch(turn) 在敌人回合结束后恢复
  } catch (e) {
    isAnimating.value = false;
    errorHandler.report(e instanceof Error ? e : new Error(String(e)));
    useToast().show({ message: '战斗操作异常，请重试', type: 'danger' });
  }
}

/**
 * P20-002：切换德鲁伊形态
 *
 * 走 `combatStore.playerAction({ type:'form' })` 分发链（不在组件内直调形态 Store），
 * 成功即消耗当前回合；失败按项目口径弹 toast 且不消耗回合。
 *
 * @param formType - 目标形态
 */
async function doFormSwitch(formType: DruidFormType) {
  if (!canAct.value) return;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_form' });
  isAnimating.value = true;
  triggerVsFlash();

  try {
    const result = await combatStore.playerAction({ type: 'form', formType });

    if (isUnmounted.value) return;

    if (!result.success) {
      notifyRejectedAction(result, '形态切换失败！');
      isAnimating.value = false;
      return;
    }

    // 切换成功已结束玩家回合，isAnimating 由 watch(turn) 在敌人回合后恢复；
    // 若仍为玩家回合则立即复位，避免按钮永久禁用（口径同 P14-907）
    if (combatStore.combatResult || combatStore.turn === 'player') {
      isAnimating.value = false;
    }
  } catch (e) {
    isAnimating.value = false;
    errorHandler.report(e instanceof Error ? e : new Error(String(e)));
    useToast().show({ message: '形态切换异常，请重试', type: 'danger' });
  }
}

// 使用技能
async function doSkill(skillId: string) {
  if (!canAct.value) return;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_skill' });
  isAnimating.value = true;
  triggerVsFlash();

  try {
    const result = await combatStore.playerAction({ type: 'skill', skillId });

    if (isUnmounted.value) return;

    if (!result.success) {
      notifyRejectedAction(result, '技能施放失败');
      isAnimating.value = false;
      return;
    }

    // 根据技能类型判断伤害类型
    const unlockeds = skillsStore.unlockedSkills;
    const equippeds = skillsStore.equippedSkills;
    const allSkills = [...(unlockeds ?? []), ...((equippeds ?? []).filter(s => s != null) as NonNullable<typeof unlockeds>)];
    const skill = allSkills.find(s => s.id === skillId);
    const skillType = skill?.type || 'physical_damage';
    const dmgType: 'physical' | 'magic' = skillType === 'magic_damage' ? 'magic' : 'physical';

    // 视觉特效：伤害效果使用公共函数
    applyCombatDamageEffects(result, dmgType);
    if (result.heal && result.heal > 0) {
      // P8-007 修复：mana_restore 显示为法力恢复而非生命恢复
      // P19-002：施放链已随结果返回 healType（与物品侧 P14-902 同口径），优先采信；
      // 缺省时仍按 skillType 兜底，兼容未返回该字段的其他动作路径
      const isManaHeal = result.healType === 'mana' || (result.healType === undefined && skillType === 'mana_restore');
      if (isManaHeal) {
        showFloating('player', `MP+${result.heal}`, 'heal-mp');
        triggerManaGlow();
        triggerParticles('player', MANA_PARTICLES);
      } else {
        showFloating('player', `+${result.heal}`, 'heal-hp');
        triggerHealGlow();
        triggerParticles('player', HEAL_PARTICLES);
      }
    }

    if (combatStore.combatResult) {
      isAnimating.value = false;
    }
    // P14-907 修复：若 playerAction resolve 后仍为玩家回合，主动复位 isAnimating
    else if (combatStore.turn === 'player') {
      isAnimating.value = false;
    }
  } catch (e) {
    isAnimating.value = false;
    errorHandler.report(e instanceof Error ? e : new Error(String(e)));
    useToast().show({ message: '技能施放异常，请重试', type: 'danger' });
  }
}

// 跳过回合
function doSkip() {
  if (!canAct.value) return;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_skip' });
  isAnimating.value = true;
  // skipTurn 内部调用 endPlayerTurn → 自动调度敌人回合
  // P13-013 修复：try/catch 包裹，失败时复位 isAnimating，避免永久锁定
  // P21-023 修复：跳过回合是第五个行动入口，此前 skipTurn 返 void 且四条拒绝路径静默，
  // turn 未变化 → watch(turn) 不复位 isAnimating，全部行动按钮永久禁用。
  // 现按显式契约处理：拒绝即提示原因并复位门禁（口径同 playerAction / 形态 / 技能 / 物品）
  try {
    const result = combatStore.skipTurn();
    if (!result.success) {
      notifyRejectedAction(result, '跳过回合失败');
      isAnimating.value = false;
      return;
    }
  } catch (e) {
    console.error('[CombatPopup] 跳过回合失败:', e);
    isAnimating.value = false;
    useToast().show({ message: '跳过回合失败', type: 'danger', duration: 2000 });
  }
  // isAnimating 由 watch(turn) 在敌人回合结束后恢复
}

// 使用物品
function openItemModal() {
  if (hasConsumables.value) {
    showItemModal.value = true;
    eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_item_btn' });
  }
}

async function useItem(itemId: string, index: number) {
  if (!canAct.value) return;
  eventBus.emit(GameEvents.UI_CLICK, { source: 'combat_use_item' });
  showItemModal.value = false;
  isAnimating.value = true;

  try {
    // P10-029 修复：不再忽略 index 参数，传入 playerAction 以便按索引使用指定物品组
    const result = await combatStore.playerAction({ type: 'item', itemId, index });

    if (isUnmounted.value) return;

    // P8-501 修复：物品使用失败时复位动画状态，避免战斗卡死（与 doAction/doSkill 一致）
    if (!result.success) {
      notifyRejectedAction(result, '物品使用失败');
      isAnimating.value = false;
      return;
    }

    if (!combatStore.combatResult) {
      // 伤害型物品的视觉特效（卷轴等）
      if (result.damage && result.damage > 0) {
        triggerVsFlash();
        if (result.isCrit) {
          triggerCritShake('enemy', currentTarget.value?.id);
          triggerCritBorderFlash('enemy', currentTarget.value?.id);
        } else {
          triggerShake('enemy', currentTarget.value?.id);
        }
        showFloating('enemy', `-${result.damage}`, result.isCrit ? 'crit' : 'physical', currentTarget.value?.id);
        triggerParticles('enemy', result.isCrit ? CRIT_PARTICLES : PHYSICAL_PARTICLES, currentTarget.value?.id);
      }

      // P14-902 修复：恢复飘字改用行动返回值中的实际恢复量（healType 区分生命/法力），
      // 原 HP/MP 差值计算会被 await 期间同时到来的敌人回合伤害抵消，导致飘字数值错误
      if (result.heal && result.heal > 0) {
        if (result.healType === 'mana') {
          showFloating('player', `MP+${result.heal}`, 'heal-mp');
          triggerManaGlow();
          triggerParticles('player', MANA_PARTICLES);
        } else {
          showFloating('player', `+${result.heal}`, 'heal-hp');
          triggerHealGlow();
          triggerParticles('player', HEAL_PARTICLES);
        }
      }
    }
    // P14-907 修复：若 playerAction resolve 后仍为玩家回合或战斗已结束，主动复位 isAnimating
    if (combatStore.combatResult || combatStore.turn === 'player') {
      isAnimating.value = false;
    }
    // 否则 isAnimating 由 watch(turn) 在敌人回合结束后恢复
  } catch (e) {
    isAnimating.value = false;
    errorHandler.report(e instanceof Error ? e : new Error(String(e)));
    useToast().show({ message: '物品使用异常，请重试', type: 'danger' });
  }
}

// ========== 敌人回合动画监听（替代 runEnemyTurn 编排） ==========

// 监听 turn 切换：玩家回合恢复后可操作
watch(() => combatStore.turn, (newTurn, oldTurn) => {
  // 仅在战斗中、结果未出、且刚进入玩家回合时恢复操作。
  // P21-001 修复：守卫不能枚举 oldTurn。`turn` 是三态（player / enemy / pet），
  // 原条件 `oldTurn === 'enemy'` 漏掉了「宠物 → 玩家」这条转场：宠物先攻恒为 baseSpeed 6，
  // 玩家带装备 dex 通常更高，宠物落在先攻末位时回绕后必然直接接玩家，
  // 于是 isAnimating 永不复位（四处 resolve 期兜底读的是行动 resolve 当时的 turn，那时早已切走），
  // canAct 被一票否决，普攻/技能/物品/防御/跳过/逃跑全灰且 turn 此后不再变化，只能刷新页面。
  // 语义要的只是「刚进入玩家回合」，与从哪个态过来无关，故只判 newTurn 并排除自身重入。
  if (newTurn === 'player' && oldTurn !== 'player' && !combatStore.combatResult) {
    isAnimating.value = false;
  }
});

// 监听 combatResult：战斗结束时解开动画锁
watch(() => combatStore.combatResult, (result) => {
  if (result) {
    isAnimating.value = false;
    // P21-033 修复：`scheduleAutoClose()` 从此处移走，改挂 COMBAT_RESULT_FINALIZED。
    // `combatResult` 在结算链里会被写两次（victory 分支在 `gainExp/gainGold` 之前先写一次，
    // `cleanup()` 清成 null 后在收尾处再写一次），本 watch 因此在"奖励还没入账、掉落还没 roll、
    // 战斗日志还没落库"时就启动了倒计时。倒计时时长只有 2~3 秒，结算尾部（IndexedDB 落库 /
    // 任务上报 / 掉落）一旦超过它，弹窗就在结算未完时 `emit('close')` 卸载。
    // 展示（弹窗动画）留在本 watch 里跟着首次置位走，排程（关闭）交给最终盖章信号。
    //
    // 清单 3.10 再次修正：面板本身也不再跟着"首次置位"渲染（它要多等一个
    // `RESULT_OVERLAY_DELAY_MS`，见 `onCombatResultFinalized`），因此这里连入场动画都不能
    // 起播 —— 那一刻 refs 还是 null，anime.js 会静默跳过。入场动画改由
    // `watch(resultOverlayVisible)` 在面板真的挂出来之后触发。
  } else {
    // 新一场战斗开打（`startCombat` 把结果清回 null）：撤掉还没触发的延迟，面板退回未盖上，
    // 否则上一场的"确定"按钮会带着上一场的结算文案留在屏幕上。
    cancelAnimTimer(resultOverlayTimer);
    resultOverlayTimer = null;
    resultOverlayVisible.value = false;
  }
});

/**
 * 结果弹窗的入场动画（由 `watch(resultOverlayVisible)` 在面板挂出来之后调用）
 */
function playResultAnimation(): void {
  if (resultPopupRef.value && resultIconRef.value && resultTextRef.value) {
    // P3 TS-13 修复：使用 instanceof 守卫收窄 HTMLElement 类型，替代 as 断言
    const rewardEls = Array.from(
      resultPopupRef.value.querySelectorAll('.reward-item')
    ).filter((el): el is HTMLElement => el instanceof HTMLElement);
    animateResultPopup(resultPopupRef.value, resultIconRef.value, resultTextRef.value, rewardEls, combatSpeed.value);
  }
}

// 面板挂出来（refs 存在）之后再播入场动画
watch(resultOverlayVisible, (visible) => {
  if (!visible) return;
  nextTick(() => playResultAnimation());
});

/**
 * P21-033：结果最终盖章 → 启动自动关闭倒计时
 *
 * 信号由 combatStore 在三条收口路径（无敌人早退 / 正常收尾 / 结算异常）的
 * cleanup 与结果回填之后发出，此时 `combatResult / expGained / goldGained / combatLoot`
 * 均已定型，倒计时覆盖的就是玩家看到完整结果的时间。
 */
function onCombatResultFinalized(): void {
  scheduleAutoClose();
  // 清单 3.10：盖章才是"结果定型"的唯一信号（`combatResult` 会被写两次，第一次时奖励
  // 还没入账），面板挂在这里再延迟 `RESULT_OVERLAY_DELAY_MS`，让 3D 舞台先播完倒地 /
  // 胜负演出。定时器挂在 animationTimers 池里，卸载时由 clearAllAnimationTimers 统一清理。
  cancelAnimTimer(resultOverlayTimer);
  resultOverlayTimer = setAnimTimer(() => {
    resultOverlayTimer = null;
    resultOverlayVisible.value = true;
  }, RESULT_OVERLAY_DELAY_MS);
}

// scheduleAutoClose / clearAutoClose 已迁移至 useCombatAutoClose
// （解构为 scheduleAutoClose / clearAutoCloseTimer）

/** 用户点击"确定"关闭结果弹窗 */
function handleClose() {
  handleCloseAutoClose();
  emit('close', combatStore.combatResult || undefined);
}

onMounted(async () => {
  // P15-986 修复：监听注册必须先于 await initialize（首战需读 IndexedDB）。
  // 原实现在 initialize 之后才 eventBus.on，注册前 emit 的事件全部丢失
  // （Boss 出场演出延迟 300ms、首批暴击/闪避特效缺失）。
  // 各 handler 内部均为惰性读取 Store 最新状态，不依赖 initialize 的完成时序
  // 事件处理函数来自 useCombatAnimations / useBossIntroOverlay
  eventBus.on(GameEvents.COMBAT_CRITICAL_HIT, onCritHit);
  eventBus.on(GameEvents.COMBAT_DEAL_DAMAGE, onEnemyDealDamage);
  // P20-021：宠物造成的伤害走同一事件，由 onPetDealDamage 渲染到被击中的敌人卡
  eventBus.on(GameEvents.COMBAT_DEAL_DAMAGE, onPetDealDamage);
  eventBus.on(GameEvents.COMBAT_DODGE, onDodge);
  // P20-024：无敌/护盾把伤害归零时的「免疫 / 吸收 N」飘字（发射点在 applyBossDefenseMechanics）
  eventBus.on(GameEvents.COMBAT_DAMAGE_BLOCKED, onDamageBlocked);
  eventBus.on(GameEvents.COMBAT_BOSS_INTRO, onBossIntro);
  eventBus.on(GameEvents.COMBAT_BOSS_PHASE, onBossPhase);
  // P3-3：宠物演出反馈信号
  eventBus.on(GameEvents.PET_SUMMONED, onPetSummoned);
  eventBus.on(GameEvents.PET_DIED, onPetDied);
  eventBus.on(GameEvents.PET_RESUMMON_READY, onPetResummonReady);
  // P21-033：结果最终盖章 → 启动自动关闭倒计时（结算收尾完成后才收到）
  eventBus.on(GameEvents.COMBAT_RESULT_FINALIZED, onCombatResultFinalized);
  // P9-105 修复：改 async + await skillsStore.initialize + try-catch
  try {
    // 确保技能 Store 已初始化（上方监听已生效，此处的异步加载不阻塞事件接收）
    const id = characterStore.currentCharacterId;
    if (id) {
      await skillsStore.initialize(id);
    }
  } catch (err) {
    console.error('[CombatPopup] skillsStore.initialize 失败:', err);
  }
});

onUnmounted(() => {
  isUnmounted.value = true;
  eventBus.off(GameEvents.COMBAT_CRITICAL_HIT, onCritHit);
  eventBus.off(GameEvents.COMBAT_DEAL_DAMAGE, onEnemyDealDamage);
  eventBus.off(GameEvents.COMBAT_DEAL_DAMAGE, onPetDealDamage);
  eventBus.off(GameEvents.COMBAT_DODGE, onDodge);
  eventBus.off(GameEvents.COMBAT_DAMAGE_BLOCKED, onDamageBlocked);
  eventBus.off(GameEvents.COMBAT_BOSS_INTRO, onBossIntro);
  eventBus.off(GameEvents.COMBAT_BOSS_PHASE, onBossPhase);
  // P3-3：宠物演出反馈信号
  eventBus.off(GameEvents.PET_SUMMONED, onPetSummoned);
  eventBus.off(GameEvents.PET_DIED, onPetDied);
  eventBus.off(GameEvents.PET_RESUMMON_READY, onPetResummonReady);
  // P21-033：与 onMounted 成对解除
  eventBus.off(GameEvents.COMBAT_RESULT_FINALIZED, onCombatResultFinalized);
  // P3-3：清理宠物演出动效定时器
  if (petFxTimer) clearTimeout(petFxTimer);
  if (petBtnFxTimer) clearTimeout(petBtnFxTimer);
  // 清理自动关闭定时器（来自 useCombatAutoClose）
  clearAutoCloseTimer();
  // 清理所有未触发的动画定时器，防止卸载后访问响应式状态
  // （清单 3.10 的结果面板盖上定时器也在这个池里，一并被清）
  clearAllAnimationTimers();
  resultOverlayTimer = null;
  // P2-60 修复：取消 Boss 出场演出动画控制器（来自 useBossIntroOverlay）
  disposeBossIntro();
  // P15-967 修复：卸载时统一 cancel 进行中的粒子爆发与阶段转换时间线
  // （来自 useCombatAnimations，此前 dispose 未被调用导致粒子 DOM 泄漏）
  disposeCombatAnimations();
});

</script>

<style lang="less" scoped>
.combat-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: rgba(0, 0, 0, 0.92);
  z-index: @z-combat-overlay;
  .flex-center();
  animation: fadeIn 0.3s ease;
}

.combat-container {
  position: relative;
  width: 95%;
  max-width: 700px;
  max-height: 95vh;
  background: @gradient-panel;
  border: @border-card;
  border-radius: 16px;
  .flex-col();
  overflow: hidden;
  box-shadow: 0 8px 32px @overlay-dark;
  position: relative;
}

/* 屏幕闪白遮罩 */
.screen-flash {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 50;
  pointer-events: none;
  border-radius: 14px;
  background: transparent;
}

/* 标题 */
.combat-header {
  .flex-between();
  padding: 14px 20px;
  background: @overlay-dim;
  border-bottom: 1px solid @color-dark-line;
}

.combat-title { font-size: @font-xl; font-weight: @font-weight-bold; color: @color-danger-accent; }
.combat-turn { font-size: 13px; color: @color-dodge; }

/* 战斗区域：与 3D 档同一构图 —— 我方在左、敌方在右
 * （DOM 顺序仍是"演出层在前"，3D 档的舞台要占第一块，所以左右关系用 order 表达） */
.combat-arena {
  display: flex;
  align-items: stretch;
  padding: 16px;
  gap: @spacing-xl;

  .player-side {
    order: 1;
    flex: 0 0 260px;
  }

  .vs-divider {
    order: 2;
  }

  .enemy-grid {
    order: 3;
  }
}

/* 3D 档：舞台独占上方演出区，玩家状态条压到舞台下方成一条横排 */
.combat-arena.is-3d {
  flex-direction: column;
  gap: @spacing-lg;
  padding: 12px;

  .combatant.player-side {
    flex: none;
    padding: 10px 12px;
    gap: @spacing-sm;
  }
}

.combat-stage-slot {
  flex: none;
  /* 舞台要给足高度：人物大小由取景距离决定，但画面越扁人物相对越小 */
  height: 300px;
  min-height: 240px;
  border: 1px solid @color-dark-line;
  border-radius: @radius-xl;
  overflow: hidden;
}

/* D4 移动端：窄视口下舞台又扁又矮 —— 取景按宽度反解会把相机推远，头顶标签也没有
 * 竖直错位的空间（planLabelLifts 的档位预算直接由舞台高度决定）。窄屏抬高舞台，
 * 人物与标签一起受益；上限 420px 免得把操作面板挤出屏幕 */
@media (max-width: 640px) {
  .combat-stage-slot {
    height: 420px;
    min-height: 320px;
  }
}

.combatant {
  flex: 1;
  background: @overlay-light;
  border-radius: @radius-xl;
  padding: 14px;
  .flex-col();
  gap: @spacing-lg;
  border: 1px solid @color-dark-line;
  position: relative;
  transition: transform 0.1s;
}

.enemy-side { border-color: @color-danger-accent; }
.player-side { border-color: @color-ally; }

/* 敌人 3×2 网格容器 */
.enemy-grid {
  flex: 1.5;
  .flex-col();
  gap: @spacing-sm;
}

/* 一排一个容器：列数由该排实际敌人数量决定（旧的固定三列在两只怪时留两格空白），
 * 后排在上、前排在下，读起来就是"敌方阵型" */
.enemy-row {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: @spacing-sm;
}

/* 敌人槽位 */
.enemy-slot {
  min-height: 96px;
  display: flex;
  align-items: stretch;
}

.enemy-slot .combatant {
  flex: 1;
  min-width: 96px;
  /* 卡片收紧一档：敌人卡与玩家卡抢纵向空间是 2D 档布局的老毛病 */
  padding: @spacing-md;
  gap: @spacing-xs;
  cursor: pointer;
  transition: border-color 0.2s, box-shadow 0.2s, transform 0.1s;
}

.enemy-slot .combatant:hover {
  border-color: @damage-physical;
}

/* 选中目标高亮 */
.combatant.targeted {
  border-color: @accent-color !important;
  box-shadow: 0 0 12px rgba(255, 215, 0, 0.5);
}

.enemy-slot .combatant.targeted:hover {
  border-color: @accent-color !important;
}

/* Boss 徽章 */
.boss-badge {
  font-size: @font-xs;
  color: #ff6b5a;
  margin-top: 2px;
  font-weight: @font-weight-bold;
}

/* N6：玩家化身（对战对手）——冷金描边 + 专属徽章，与首领的赤红区分；
   受击演出刻意保留：那是行动反馈不是怪物语义 */
.combatant.enemy-side.is-avatar {
  border-color: #6fb3ff;
  box-shadow: 0 0 6px rgba(111, 179, 255, 0.35);
}

.avatar-badge {
  display: inline-block;
  font-size: @font-xs;
  color: #6fb3ff;
  border: 1px solid rgba(111, 179, 255, 0.6);
  border-radius: 3px;
  padding: 0 4px;
  margin-top: 2px;
  font-weight: @font-weight-bold;
}

.combatant.defeated {
  opacity: 0.4;
  filter: grayscale(0.8);
}

/* 浮动伤害数字 */
.floating-damage {
  position: absolute;
  top: 10%;
  left: 50%;
  transform: translateX(-50%);
  font-size: @font-3xl;
  font-weight: @font-weight-heavy;
  pointer-events: none;
  z-index: 10;
  text-shadow: 0 2px 4px @overlay-mid;
  /* 动画由 anime.js animateFloating 处理 */
}

.floating-damage.physical { color: @damage-physical; }
.floating-damage.magic { color: @damage-magic; }
.floating-damage.heal-hp { color: @heal-hp; }
.floating-damage.heal-mp { color: @heal-mp; }
.floating-damage.crit {
  color: @damage-crit;
  font-size: 30px;
  text-shadow: 0 0 12px rgba(255, 215, 0, 0.8), 0 2px 6px @overlay-dark;
}
.floating-damage.dodge {
  color: @color-dodge;
  font-size: @font-3xl;
  font-style: italic;
}

.combatant-avatar { font-size: 36px; text-align: center; }
.combatant-info { text-align: center; }
.combatant-name { font-size: @font-lg; font-weight: @font-weight-bold; color: @text-primary; }
.combatant-level { font-size: @font-sm; color: @accent-color; margin-top: 2px; }

.combatant-bars { .flex-col(); gap: @spacing-md; }

.vs-divider {
  display: flex;
  align-items: center;
  font-size: @font-4xl;
  color: @accent-color;
  transition: transform 0.2s;
}

/* 战斗日志 */
.combat-log {
  flex: 1;
  min-height: 100px;
  max-height: 160px;
  margin: 0 16px;
  padding: 10px 12px;
  background: @overlay-dim;
  border-radius: @radius-lg;
  overflow-y: auto;
  border: 1px solid @bg-mid-dark;
}

.log-entry {
  padding: 3px 0;
  font-size: 13px;
  line-height: 1.5;
  color: #ccc;
  display: flex;
  align-items: center;
  gap: @spacing-sm;
  flex-wrap: wrap;
}

.log-player .log-msg { color: @log-player; }
.log-enemy .log-msg { color: @log-enemy; }
.log-system .log-msg { color: @log-system; }
.log-pet .log-msg { color: @log-pet; }

.log-turn { color: @color-dim-gray; font-size: @font-xs; }
.log-damage { font-weight: @font-weight-bold; font-size: @font-md; }
.log-damage.physical-damage { color: @damage-physical; }
.log-damage.magic-damage { color: @damage-magic; }
.log-damage.crit-damage { color: @damage-crit; }
.log-heal { color: @heal-hp; font-weight: @font-weight-bold; font-size: @font-md; }
.log-crit { color: @damage-crit; font-weight: @font-weight-bold; font-size: @font-sm; }
.log-dodge { color: @color-dodge; font-weight: @font-weight-bold; font-size: @font-sm; }
.log-empty { color: @color-mid-gray; text-align: center; padding: @spacing-4xl 0; font-style: italic; }
/* P20-026：折叠占位（弱化处理，不与日志正文抢注意力） */
.log-collapsed {
  color: @color-mid-gray;
  font-size: @font-xs;
  text-align: center;
  padding: @spacing-sm 0;
  font-style: italic;
}

/* 行动按钮区域 */
.combat-actions {
  padding: 14px 16px;
  .flex-col();
  gap: @spacing-md;
  position: relative;
}

.action-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: @spacing-md;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: @spacing-lg @spacing-md;
  border: @border-card;
  border-radius: @radius-lg;
  background: @white-05;
  color: @popup-text-color;
  font-size: 13px;
  font-weight: @font-weight-semibold;
  cursor: pointer;
  transition: all @transition-quick;
}

.action-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.12); border-color: @color-dim-gray; }
.action-btn:disabled { opacity: @opacity-disabled; cursor: not-allowed; }
.attack-btn:hover:not(:disabled) { border-color: @color-danger-accent; background: rgba(233, 69, 96, 0.15); }
.defend-btn:hover:not(:disabled) { border-color: @skill-blue; background: rgba(0, 153, 255, 0.15); }
.item-btn:hover:not(:disabled) { border-color: @heal-hp; background: rgba(76, 175, 80, 0.15); }
.skip-btn:hover:not(:disabled) { border-color: @log-system; background: rgba(251, 191, 36, 0.15); }
.flee-btn:hover:not(:disabled) { border-color: @color-dodge; background: rgba(136, 136, 136, 0.15); }
.pet-btn:hover:not(:disabled) { border-color: @log-pet; background: rgba(74, 222, 128, 0.15); }

/* P3-1：宠物指令面板 */
.pet-command-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 2px 0 4px;
}

.pet-cmd-btn {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: @radius-xs;
  border: 1px solid rgba(74, 222, 128, 0.25);
  background: rgba(0, 0, 0, 0.35);
  color: #a7f3d0;
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover:not(:disabled) {
    border-color: @log-pet;
    background: rgba(74, 222, 128, 0.15);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  &.cmd-active {
    border-color: @log-pet;
    background: rgba(74, 222, 128, 0.28);
    color: #fff;
  }
}

.pet-cmd-select {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: @radius-xs;
  border: 1px solid rgba(74, 222, 128, 0.25);
  background: rgba(0, 0, 0, 0.35);
  color: #a7f3d0;
  max-width: 96px;

  &:disabled {
    opacity: 0.45;
  }
}

/* P3-3：宠物演出反馈动效 */
.pet-unit {
  transition: filter 0.3s ease;

  &.pet-fx-summon {
    animation: pet-summon-anim 0.9s ease;
  }
}

@keyframes pet-summon-anim {
  0% { transform: scale(0.85); filter: brightness(2); }
  40% { transform: scale(1.04); filter: brightness(1.4); }
  100% { transform: scale(1); filter: brightness(1); }
}

.pet-btn {
  &.pet-btn-fx-death {
    animation: pet-btn-death-anim 0.9s ease;
  }

  &.pet-btn-fx-ready {
    animation: pet-btn-ready-anim 0.9s ease;
  }
}

@keyframes pet-btn-death-anim {
  0%, 100% { box-shadow: none; transform: translateX(0); }
  20%, 60% { border-color: #f87171; box-shadow: 0 0 10px rgba(248, 113, 113, 0.7); transform: translateX(-2px); }
  40%, 80% { border-color: #f87171; box-shadow: 0 0 10px rgba(248, 113, 113, 0.7); transform: translateX(2px); }
}

@keyframes pet-btn-ready-anim {
  0%, 100% { box-shadow: none; }
  50% { border-color: #4ade80; box-shadow: 0 0 12px rgba(74, 222, 128, 0.8); }
}

.skill-btn {
  border-color: @skill-purple;
  .flex-col-center();
  gap: 2px;
  padding: 8px 6px;
}

.skill-btn:hover:not(:disabled) { background: rgba(139, 92, 246, 0.15); border-color: #a78bfa; }
.skill-btn.no-mp { border-color: @color-mid-gray; }
/* P20-025：沉默态的原因提示与置灰描边（原因可见，避免"点了没反应"） */
.skill-blocked-tip {
  font-size: @font-sm;
  color: @debuff-color;
  text-align: center;
}
.skill-btn.silenced { border-color: @color-mid-gray; }
.skill-icon { font-size: @font-xl; }
.skill-name { font-size: @font-sm; font-weight: @font-weight-semibold; }
.skill-effect { font-size: @font-2xs; }
.skill-effect-physical_damage { color: @damage-physical; }
.skill-effect-magic_damage { color: @damage-magic; }
.skill-effect-health_restore { color: @heal-hp; }
.skill-effect-mana_restore { color: @heal-mp; }
.skill-effect-buff { color: @buff-color; }
.skill-effect-debuff { color: @debuff-color; }
.skill-cost {
  font-size: @font-2xs;
  color: @heal-mp;
  background: rgba(110, 155, 255, 0.15);
  border-radius: @radius-xs;
  padding: 0 4px;
}
.skill-target {
  font-size: @font-2xs;
  color: #a064ff;
  background: rgba(160, 100, 255, 0.15);
  border-radius: @radius-xs;
  padding: 0 4px;
}

/* 敌人回合遮罩 */
.enemy-turn-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.75);
  border-radius: @radius-lg;
  .flex-center();
  z-index: 5;
  animation: fadeIn 0.3s ease;
}

.enemy-turn-text {
  color: @log-system;
  font-size: @font-xl;
  font-weight: @font-weight-bold;
  animation: pulse 1.2s infinite;
}

/* 战斗结果弹窗 */
.result-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: @overlay-heavy;
  .flex-center();
  z-index: @z-item-modal;
  animation: fadeIn 0.3s ease;
}

.result-popup {
  background: @gradient-panel;
  border: @border-card;
  border-radius: 20px;
  padding: 40px 50px;
  text-align: center;
  min-width: 300px;
  box-shadow: 0 12px 40px @overlay-dark;
  /* 入场动画由 anime.js animateResultPopup 处理 */
}

.result-icon {
  font-size: 64px;
  margin-bottom: 16px;
  /* 弹跳动画由 anime.js animateResultPopup 处理 */
}

.result-text { font-size: @font-5xl; font-weight: @font-weight-bold; margin-bottom: 16px; /* 动画初始状态：隐藏 + 下移 16px，由 anime.js animateResultPopup 驱动 */ opacity: 0; transform: translateY(16px); }
.result-victory { color: @accent-color; text-shadow: 0 0 20px rgba(255, 215, 0, 0.5); }
.result-defeat { color: @color-danger-accent; text-shadow: 0 0 20px rgba(233, 69, 96, 0.3); }
.result-fled { color: @color-dodge; }

.result-rewards {
  .flex-col();
  gap: @spacing-md;
  margin-bottom: 20px;
}

.reward-item {
  font-size: @font-xl;
  color: @accent-color;
  /* 滑入动画由 anime.js animateResultPopup 处理 */
}

/* P20-027：战利品明细条目 */
.loot-item {
  font-size: @font-lg;
  .loot-lost-note {
    font-size: @font-sm;
    color: @color-dodge;
  }
}
/* 背包已满导致未入包的条目标红（P20-027） */
.loot-item.loot-lost {
  color: @damage-crit;
  .loot-lost-note { color: @damage-crit; }
}

.result-countdown { font-size: 13px; color: @color-dodge; margin-bottom: 16px; }

.result-close-btn {
  padding: 10px 36px;
  background: @gold-bg-hover;
  border: 2px solid @accent-color;
  border-radius: @radius-lg;
  color: @accent-color;
  font-size: 15px;
  font-weight: @font-weight-semibold;
  cursor: pointer;
  transition: all @transition-quick;
}

.result-close-btn:hover {
  background: @gold-bg-strong;
}

/* 物品选择弹窗 */
.item-modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: @overlay-deep;
  z-index: @z-combat-result;
  .flex-center();
}

.item-modal {
  width: 90%;
  max-width: 400px;
  max-height: 60vh;
  background: @gradient-panel;
  border: @border-card;
  border-radius: @radius-xl;
  .flex-col();
  overflow: hidden;
}

.item-modal-header {
  .flex-between();
  padding: 14px 16px;
  background: @overlay-dim;
  border-bottom: 1px solid @color-dark-line;
  font-size: @font-lg;
  font-weight: @font-weight-bold;
  color: @accent-color;
}

.item-modal-close { background: none; border: none; color: @color-dodge; font-size: @font-xl; cursor: pointer; padding: @spacing-xs @spacing-md; }
.item-modal-close:hover { color: @popup-text-color; }

.item-modal-body { flex: 1; overflow-y: auto; padding: 8px; .flex-col(); gap: @spacing-md; }

.item-option {
  display: flex;
  align-items: center;
  gap: @spacing-xl;
  padding: 10px 14px;
  background: @white-05;
  border-radius: @radius-lg;
  cursor: pointer;
  transition: all @transition-quick;
}

.item-option:hover { background: @white-10; }
.item-option .item-info { flex: 1; min-width: 0; .flex-col(); gap: 2px; }
.item-option .item-name { font-size: @font-md; color: @popup-text-color; font-weight: @font-weight-bold; }
.item-option .item-desc { font-size: @font-sm; color: @color-dodge; }
.item-option .item-count { font-size: 13px; color: @accent-color; font-weight: @font-weight-bold; flex-shrink: 0; }
.item-empty { text-align: center; padding: 24px; color: @color-mid-gray; font-style: italic; }

// C3：装备技能分区样式
.item-section-label {
  padding: 4px 8px;
  font-size: @font-sm;
  color: @color-dodge;
  font-weight: @font-weight-bold;
  border-top: 1px solid @white-10;
  &:first-child { border-top: none; }
}
.item-option-equipped { background: rgba(168, 85, 247, 0.08); }
.item-option-equipped:hover { background: rgba(168, 85, 247, 0.16); }
.item-count-equipped { font-size: @font-sm; color: #a855f7; }

/* 动画 —— 战斗动画已迁移至 @/modules/animation/combat-effects.ts (anime.js) */

/* 移动端 */
@media (max-width: 600px) {
  .combat-arena { flex-direction: column; padding: 10px; gap: 8px; }
  .vs-divider { display: none; }
  .enemy-grid { flex: 1; }
  .enemy-row { grid-template-columns: repeat(3, 1fr); gap: 4px; }
  .enemy-slot { min-height: 80px; }
  .enemy-slot .combatant { padding: 6px; min-width: 60px; }
  .combatant-avatar { font-size: 28px; }
  .combat-log { min-height: 80px; max-height: 120px; }
  .action-row { grid-template-columns: repeat(4, 1fr); gap: 6px; }
  .action-btn { font-size: 11px; padding: 8px 4px; }
  .skill-btn { padding: 6px 4px; }
  .skill-icon { font-size: 16px; }
  .skill-name { font-size: 10px; }
  .skill-effect { font-size: 9px; }
  .skill-cost { font-size: 9px; }
  .floating-damage { font-size: 18px; }
  .floating-damage.crit { font-size: 24px; }
  .floating-damage.dodge { font-size: 18px; }
}

/* 技能冷却 */
.skill-btn.on-cooldown {
  opacity: @opacity-dimmed;
  position: relative;
}
.skill-cooldown {
  font-size: @font-2xs;
  color: #ffa500;
  background: rgba(255, 165, 0, 0.15);
  border-radius: @radius-xs;
  padding: 0 4px;
  display: inline-block;
  margin-top: 2px;
}

/* 速度切换按钮 */
.speed-toggle {
  background: @gold-bg-hover;
  border: 1px solid @accent-color;
  color: @accent-color;
  border-radius: @radius-md;
  padding: 2px 10px;
  font-size: @font-sm;
  font-weight: @font-weight-bold;
  cursor: pointer;
  transition: all @transition-quick;
}
.speed-toggle:hover {
  background: rgba(255, 215, 0, 0.3);
}

/* Buff/Debuff 效果指示器 */
.effects-indicator {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
  padding: 4px 0;
}

/* P20-024：只读状态徽章（站位 / Boss 无敌·护盾）。刻意比效果徽章弱一档，
   它们是解释性上下文而非战斗事件，不能与增益减益抢注意力。 */
.state-indicator {
  margin-top: 2px;
  padding: 0;
  gap: 4px;

  .row-tag,
  .defense-tag {
    font-size: @font-2xs;
    padding: 1px 6px;
    border-radius: @radius-xs;
  }

  .row-tag {
    &.row-front {
      color: #f0a020;
      background: rgba(240, 160, 32, 0.12);
      border: 1px solid rgba(240, 160, 32, 0.28);
    }

    &.row-back {
      color: #9aa5b1;
      background: rgba(154, 165, 177, 0.12);
      border: 1px solid rgba(154, 165, 177, 0.24);
    }
  }

  .defense-tag {
    color: #4ade80;
    background: rgba(74, 222, 128, 0.12);
    border: 1px solid rgba(74, 222, 128, 0.28);
  }
}

.effect-badge {
  font-size: @font-xs;
  font-weight: @font-weight-semibold;
  border-radius: 5px;
  padding: 2px 8px;
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 3px;
}

/* 增益（Buff）- 绿色系 */
.effect-badge.effect-shield,
.effect-badge.effect-attack_up,
.effect-badge.effect-defense_up,
.effect-badge.effect-speed_up,
.effect-badge.effect-regen,
.effect-badge.effect-thorn {
  background: @buff-bg;
  border: 1px solid @buff-border;
  color: @buff-color;
}

/* 减益（Debuff）- 红色系 */
.effect-badge.effect-poison,
.effect-badge.effect-burn,
.effect-badge.effect-stun,
.effect-badge.effect-freeze,
.effect-badge.effect-silence,
.effect-badge.effect-attack_down,
.effect-badge.effect-defense_down,
.effect-badge.effect-speed_down,
.effect-badge.effect-vulnerable {
  background: @debuff-bg;
  border: 1px solid @debuff-border;
  color: @debuff-color;
}

/* 各效果细分配色（保持辨识度） */
.effect-badge.effect-poison { background: @poison-bg; border-color: @poison-border; color: @poison-color; }
.effect-badge.effect-burn { background: @burn-bg; border-color: @burn-border; color: @burn-color; }
.effect-badge.effect-stun { background: @stun-bg; border-color: @stun-border; color: @stun-color; }
.effect-badge.effect-freeze { background: @freeze-bg; border-color: @freeze-border; color: @freeze-color; }
.effect-badge.effect-silence { background: @silence-bg; border-color: @silence-border; color: @silence-color; }
.effect-badge.effect-vulnerable { background: @vulnerable-bg; border-color: @vulnerable-border; color: @vulnerable-color; }

/* ========== Boss 出场演出遮罩 ========== */
.boss-intro-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 60;
  .flex-center();
  border-radius: 14px;
  /* 统一暗色遮罩 + 虚化底层 */
  background: rgba(0, 0, 0, 0.82);
  backdrop-filter: blur(4px);
  /* 动画初始状态：完全透明，由 anime.js 驱动淡入 */
  opacity: 0;
}

.boss-intro-content {
  text-align: center;
  z-index: 2;
  /* 半透明暗色背景增强文字对比度 */
  background: @overlay-mid;
  padding: 32px 48px;
  border-radius: @radius-xl;
}

.boss-intro-icon {
  font-size: 72px;
  /* 图标发光增强辨识度 */
  filter: drop-shadow(0 0 16px rgba(255, 255, 255, 0.5));
  /* 动画初始状态：隐藏 + 缩放为 0，由 anime.js 驱动弹入 */
  opacity: 0;
  transform: scale(0);
}

.boss-intro-name {
  font-size: @font-5xl;
  font-weight: @font-weight-heavy;
  color: @accent-color;
  margin-top: 12px;
  text-shadow: @text-glow-gold, 0 0 24px rgba(255, 215, 0, 0.6);
  /* 动画初始状态：隐藏 + 下移 20px，由 anime.js 驱动滑入 */
  opacity: 0;
  transform: translateY(20px);
}

.boss-intro-line {
  font-size: @font-lg;
  color: @popup-text-color;
  margin-top: 8px;
  text-shadow: 0 0 8px @overlay-deep, 0 1px 2px @overlay-mid;
  /* 动画初始状态：隐藏 + 下移 10px，由 anime.js 驱动滑入 */
  opacity: 0;
  transform: translateY(10px);
}

/* ========== Boss 阶段转换特效 ========== */
.phase-transition {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 55;
  pointer-events: none;
  .flex-center();
  border-radius: 14px;
  overflow: hidden;
}

/* 全屏闪过遮罩 */
.phase-transition-backdrop {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  /* 动画初始状态：完全透明，由 anime.js 驱动闪现 */
  opacity: 0;
}

/* 默认暗色遮罩 */
.phase-transition-darken .phase-transition-backdrop {
  background: radial-gradient(ellipse at center, @overlay-dim 0%, rgba(0, 0, 0, 0.85) 80%);
}
.phase-transition-flame .phase-transition-backdrop {
  background: radial-gradient(ellipse at center, rgba(80, 0, 0, 0.5) 0%, rgba(40, 0, 0, 0.9) 80%);
}
.phase-transition-freeze .phase-transition-backdrop {
  background: radial-gradient(ellipse at center, rgba(0, 40, 80, 0.5) 0%, rgba(0, 0, 30, 0.9) 80%);
}
.phase-transition-lightning .phase-transition-backdrop {
  background: radial-gradient(ellipse at center, rgba(30, 0, 60, 0.5) 0%, rgba(0, 0, 20, 0.9) 80%);
}
.phase-transition-shake .phase-transition-backdrop {
  background: radial-gradient(ellipse at center, rgba(60, 20, 0, 0.5) 0%, rgba(20, 0, 0, 0.9) 80%);
}

/* 阶段转换文字内容 */
.phase-transition-content {
  position: relative;
  z-index: 2;
  text-align: center;
  /* 动画初始状态：隐藏 + 缩小，由 anime.js 驱动缩放进入 */
  opacity: 0;
  transform: scale(0.7);
}

.phase-transition-label {
  font-size: @font-md;
  font-weight: @font-weight-semibold;
  color: rgba(255, 255, 255, 0.6);
  text-transform: uppercase;
  letter-spacing: 3px;
  margin-bottom: 6px;
}

.phase-transition-text {
  font-size: @font-6xl;
  font-weight: @font-weight-heavy;
  color: @accent-color;
  text-shadow: @text-glow-gold, 0 0 64px rgba(255, 100, 0, 0.4);
  white-space: nowrap;
}

/* 各特效的文字颜色 */
.phase-transition-darken .phase-transition-text { color: @accent-color; text-shadow: @text-glow-gold; }
.phase-transition-flame .phase-transition-text { color: #ff4500; text-shadow: 0 0 12px @overlay-heavy, 0 0 32px rgba(255, 69, 0, 0.7), 0 0 64px rgba(255, 0, 0, 0.5); }
.phase-transition-freeze .phase-transition-text { color: #00bcd4; text-shadow: 0 0 12px @overlay-heavy, 0 0 32px rgba(0, 188, 212, 0.7), 0 0 64px rgba(0, 255, 255, 0.4); }
.phase-transition-lightning .phase-transition-text { color: @damage-magic; text-shadow: 0 0 12px @overlay-heavy, 0 0 32px rgba(168, 85, 247, 0.7), 0 0 64px rgba(200, 100, 255, 0.5); }
.phase-transition-shake .phase-transition-text { color: #ff6347; text-shadow: 0 0 12px @overlay-heavy, 0 0 32px rgba(255, 99, 71, 0.7), 0 0 64px rgba(255, 50, 0, 0.5); }

/* Boss 出场和阶段转换动画已迁移至 @/modules/animation/combat-effects.ts (anime.js) */

</style>
