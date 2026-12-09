/**
 * @fileoverview 业务对象 → 3D 预览条目 的投影与档位闸门
 * @description 3D 化改造 D3：把「角色 / 宠物」翻译成 ModelViewer 只认得的 `ModelEntry`，
 *   并统一「当前档位是否真正支持 3D」的判定，供角色概览与宠物图鉴两个宿主复用。
 *
 *   依赖红线：本文件只从渲染层深导入**纯数据**的模型登记（`registry/ModelRegistry`）
 *   与档位组合式（`composables/useRenderMode`），绝不触碰 `@/components/three` 桶文件
 *   或任何 `.vue` 场景组件 —— 后者会把 three + TresJS（约 600KB）静态拉进 2D 弹窗 chunk。
 *   预览窗本体由宿主用 `defineAsyncComponent` 懒加载，本层只负责出条目与出判定。
 * @module composables/useModelPreview
 */

import { computed, type ComputedRef } from 'vue';
import { useRenderMode } from '@/components/three/composables/useRenderMode';
import { characterEquipAttachments, resolveCharacterModel, resolvePetModel } from '@/components/three/registry/ModelRegistry';
import type { CharacterEquipSummary, ModelAttachment } from '@/components/three/registry/ModelRegistry';
import type { ModelEntry } from '@/components/three/registry/model-types';

export type { CharacterEquipSummary, ModelAttachment };

/**
 * 装备槽里 3D 只关心「有没有 + 什么稀有度」
 *
 * 用最小结构描述输入，避免把整个装备模块的类型（EquipmentItem 判别联合）拖进本层，
 * 也让映射函数可脱离 Pinia / DB 直接单测。真实 Store 的 `{ item }` 结构与此兼容。
 */
export interface PreviewEquipSlotView {
  item?: { id?: string; rarity?: string } | null;
}

/** 预览所需的三槽穿戴输入（weapon1 / weapon2 / helm 的已装备映射，其余护甲不进 3D） */
export type PreviewEquipSource =
  | Partial<Record<'weapon1' | 'weapon2' | 'helm', PreviewEquipSlotView | null>>
  | null
  | undefined;

/**
 * 预览窗是否渲染（纯判定）
 *
 * 口径与 CombatPopup 的 `combatIn3D` 一致：最终档位为 3D **且**设备支持 WebGL2 才渲染，
 * 否则宿主保持 2D 原样（头像 / 图标照常显示）。抽出纯函数便于脱离 Pinia 单测这条降级线。
 */
export function shouldRenderPreview(is3D: boolean, webgl2Supported: boolean): boolean {
  return is3D && webgl2Supported;
}

/** 响应式的 3D 预览可用性（组合 `useRenderMode` 的档位与设备探测） */
export function useModelPreview3D(): ComputedRef<boolean> {
  const render = useRenderMode();
  return computed(() => shouldRenderPreview(render.is3D.value, render.webgl2Supported.value));
}

/**
 * 已穿戴装备 → 角色模型的三槽挂件摘要（纯函数）
 *
 * 角色面板只展示武器 / 盾 / 头盔三件挂件。槽位有物品即视为穿戴（取 id 作真值占位，
 * 触发登记表对应的挂件分支），稀有度按档位选更亮的金属件；空槽一律 null。
 */
export function toCharacterEquipSummary(source: PreviewEquipSource): CharacterEquipSummary {
  const slotItem = (slot?: PreviewEquipSlotView | null) => slot?.item ?? null;
  const weapon1 = slotItem(source?.weapon1);
  const weapon2 = slotItem(source?.weapon2);
  const helm = slotItem(source?.helm);
  const rarities: NonNullable<CharacterEquipSummary['rarities']> = {};
  if (weapon1?.rarity) rarities.weapon1 = weapon1.rarity;
  if (weapon2?.rarity) rarities.weapon2 = weapon2.rarity;
  if (helm?.rarity) rarities.helm = helm.rarity;
  return {
    weapon1: weapon1?.id ?? null,
    weapon2: weapon2?.id ?? null,
    helm: helm?.id ?? null,
    rarities,
  };
}

/**
 * 角色 → 预览条目（纯函数）
 *
 * 无种族（尚未创建角色）返回 null，交由宿主保持 2D 原样；有种族即出人体，
 * 未知种族 / 职业由登记表兜底成正常外观（不是灰胶囊），故不需要额外空值分支。
 */
export function characterPreviewEntry(
  raceId: string | undefined,
  classId: string | undefined,
  equipment?: CharacterEquipSummary,
): ModelEntry | null {
  if (!raceId) return null;
  return resolveCharacterModel(raceId, classId ?? '', equipment ?? {}).body;
}

/** 宠物 → 预览条目（纯函数）；未选中宠物返回 null，宿主据此不渲染预览窗 */
export function petPreviewEntry(petType: string | null | undefined): ModelEntry | null {
  if (!petType) return null;
  return resolvePetModel(petType).entry;
}

/**
 * 角色 → 挂件挂载清单（纯函数）
 *
 * 与 `characterPreviewEntry` 成对：本体走 `entry`、已穿戴的武器 / 盾 / 头盔走这份清单，
 * 两条一起才拼得出"穿了什么"。同一份 `resolveCharacterModel` 产出，宿主不必自己判断
 * 哪个槽位挂哪个挂点（对应关系收在渲染层的 `characterEquipAttachments` 里）。
 * 无种族（未创建角色）返回空数组 —— 本体都不渲染，挂件更没有可挂的地方。
 */
export function characterPreviewAttachments(
  raceId: string | undefined,
  classId: string | undefined,
  equipment?: CharacterEquipSummary,
): ModelAttachment[] {
  if (!raceId) return [];
  return characterEquipAttachments(resolveCharacterModel(raceId, classId ?? '', equipment ?? {}));
}
