/**
 * @fileoverview 亡灵骑士符文资源系统
 * @description 符文是亡灵骑士的辅助资源，每回合缓慢恢复，核心技能消耗。
 *              设计要点：
 *              - 战斗开始时 6 符文（满）
 *              - 每回合开始恢复 1 符文
 *              - 击杀敌人恢复 1 符文
 *              - 上限 6 符文
 *              符文消耗于核心技能（如符文打击、暗影之拥）。
 *              消耗符文的技能会额外生成符能（主资源）。
 * @module combat/resources
 */
import { BaseResourceSystem } from './BaseResourceSystem';
import type { ResourceSource } from './types';

export class RuneSystem extends BaseResourceSystem {
  readonly type = 'rune' as const;

  constructor(initialValue: number = 6) {
    super({ maxValue: 6, initialValue, isInteger: true, isSecondary: true });
  }

  generate(amount: number, source: ResourceSource): void {
    let actual = amount;
    switch (source) {
      case 'turn':
        actual = Math.min(amount, 1); // 每回合恢复 1 符文
        break;
      case 'kill':
        actual = Math.min(amount, 1); // 击杀恢复 1 符文
        break;
      default:
        // 其他来源不恢复符文
        return;
    }
    this.applyGeneration(actual);
  }

  /**
   * 外部授予显式覆写（P20-005）
   *
   * 覆写的目的不是改变算法（与基类默认实现同源），而是把「符文的外部授予必须绕过
   * 本类 `generate` 的每来源 +1 节流」这条契约钉死在拥有该节流的类里：
   * `Math.min(amount, 1)` 是给原生节奏（onTurnStart 每回合 1 符文、onKill 每击杀 1 符文）
   * 设计的，而 `config_set_definitions.ts:602/620/638` 的死骑 T1/T2/T3 四件套文案是
   * 「每回合**额外**恢复 1/2/3 点符文」——语义上应叠加在原生 1 点之上。
   * 若套装授予走 `generate(amount,'turn')`，T2/T3 的 2/3 点会被重新钳回 1 点。
   * 故此处直连基类的上限钳制写入，仅受 `maxValue` 约束。
   */
  grant(amount: number): number {
    return super.grant(amount);
  }

  onTurnStart(): void {
    this.generate(1, 'turn');
  }

  onKill(): void {
    this.generate(1, 'kill');
  }
}
