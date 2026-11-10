/**
 * @fileoverview 资源系统抽象基类
 * @description 提供 ResourceSystem 接口的通用实现，子类只需关注资源生成规则和事件钩子。
 *              避免每个资源系统重复编写 consume/hasEnough/valueRef 等通用逻辑。
 * @module combat/resources
 */
import { ref, type Ref } from 'vue';
import type { ResourceSystem, ResourceSource } from './types';

/**
 * 资源系统抽象基类
 *
 * 封装通用的资源值管理逻辑：
 * - 维护响应式 `value` 和 `maxValue`
 * - `consume` / `hasEnough` 通用实现
 * - `reset` 重置为初始值
 *
 * 子类需实现：
 * - `generate(amount, source)`：按来源差异化生成资源
 * - 可选重写事件钩子（onTurnStart / onAttack / onDamaged 等）
 */
export abstract class BaseResourceSystem implements ResourceSystem {
  abstract readonly type: ResourceSystem['type'];
  /** 是否为整数型资源，子类可在构造时通过 `isInteger` 参数指定 */
  readonly isInteger: boolean;
  /** P3-181：是否为副资源（区别于替代 MP 的主资源），构造时指定 */
  readonly isSecondary: boolean;

  protected _value: Ref<number>;
  protected _maxValue: Ref<number>;
  /** 战斗开始时的初始值 */
  protected readonly initialValue: number;
  /** 基础上限（不含天赋 addMaxBonus 加成），reset 时恢复 */
  protected readonly baseMaxValue: number;

  constructor(options: {
    maxValue: number;
    initialValue?: number;
    isInteger?: boolean;
    isSecondary?: boolean;
  }) {
    this._maxValue = ref(options.maxValue);
    this.baseMaxValue = options.maxValue;
    this.initialValue = options.initialValue ?? 0;
    this._value = ref(this.initialValue);
    this.isInteger = options.isInteger ?? false;
    this.isSecondary = options.isSecondary ?? false;
  }

  get currentValue(): number {
    return this._value.value;
  }

  get maxValue(): number {
    return this._maxValue.value;
  }

  get valueRef(): Ref<number> {
    return this._value;
  }

  get maxValueRef(): Readonly<Ref<number>> {
    return this._maxValue;
  }

  /**
   * 生成资源的通用入口，子类实现具体规则。
   * 已内置边界裁剪（不超过上限，不为负），子类无需重复处理。
   */
  abstract generate(amount: number, source: ResourceSource): void;

  /**
   * 外部授予（被动 / 套装 / 机制的一次性资源给予）的默认实现（P20-004~007）
   *
   * 刻意**不经过** `generate`：子类的 `generate` 承担的是「技能积攒」节流
   * （副资源只认 `'skill'`、符文每来源 +1 等），被动/套装借用它会被静默丢弃。
   * 这里只复用与 `generate` 相同的上限钳制（`applyGeneration` 内含 maxValue 裁剪、
   * 整数化与 NaN/负数防御，maxValue 已含天赋 `addMaxBonus` 的派生上限），
   * 因此 `rage`/`fury`/`energy`/`focus`/`runic_power` 这些原本 CAPS 表就放行
   * `'passive'`（Infinity）的资源，授予量与改造前逐项相同。
   *
   * @returns 实际授予量，0 表示已达上限或入参非法
   */
  grant(amount: number): number {
    const before = this._value.value;
    this.applyGeneration(amount);
    return this._value.value - before;
  }

  /**
   * 内部生成资源的辅助方法，应用整数化和边界约束。
   * 子类的 `generate` 实现应通过此方法实际增加值。
   */
  protected applyGeneration(amount: number): void {
    // P9-072 修复：对 NaN/Infinity 做防御，避免脏数据导致资源值变为 NaN
    if (!Number.isFinite(amount) || amount <= 0) return;
    let next = this._value.value + amount;
    if (this.isInteger) next = Math.floor(next);
    this._value.value = Math.min(this._maxValue.value, next);
  }

  consume(amount: number): boolean {
    // P12-005 修复：防御负数消耗导致资源值无限增加
    if (amount <= 0) return false;
    if (!this.hasEnough(amount)) return false;
    let next = this._value.value - amount;
    if (this.isInteger) next = Math.floor(next);
    this._value.value = Math.max(0, next);
    return true;
  }

  hasEnough(amount: number): boolean {
    return this._value.value >= amount;
  }

  /**
   * 重置到战斗初始状态
   *
   * P15-007 修复：上限以 baseMaxValue 为基准重算，不保留上一场的 addMaxBonus 累加值。
   * 工厂按 classId 缓存实例且生产环境不 clearCache，而 startCombat 的顺序是
   * create → reset → 应用天赋 resource_bonus；若 reset 不动上限，
   * 每场战斗都会再叠一次天赋加成，带 *_max 天赋的职业资源上限随场次线性膨胀。
   * （P14-023 关注的"战斗中丢失天赋加成"不成立：reset 的唯一调用点在 startCombat
   * 应用天赋之前，战斗中不会被调用。）
   */
  reset(): void {
    this._value.value = this.initialValue;
    this._maxValue.value = this.baseMaxValue;
  }

  /**
   * 增加资源上限（P3-175：替代 as unknown as 直接访问 _maxValue）
   *
   * 用于天赋 resource_bonus 叠加非 mana 类资源上限（rage_max/energy_max 等）。
   * 不修改当前值，仅提升上限。
   */
  addMaxBonus(bonus: number): void {
    if (bonus > 0) {
      this._maxValue.value += bonus;
    }
  }
}
