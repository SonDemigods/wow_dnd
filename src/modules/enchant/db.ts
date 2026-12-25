/**
 * @fileoverview 附魔 / 分解配置持久化服务（Dexie）
 *
 * 只负责两张配置表的读写；运行时状态由 `enchant/store.ts` 编排。
 */
import type { Table } from 'dexie';
import { db } from '@/modules/data/core';
import { ENCHANT_DEFINITIONS, DECONSTRUCT_RULES } from '@/data';
import type { DeconstructRuleStorage, EnchantDefinitionStorage } from './types';

/** 附魔 / 分解配置 DB 服务 */
export class EnchantDbService {
  private get enchantTable(): Table<EnchantDefinitionStorage, string> {
    return db.config_enchant_definitions;
  }

  private get deconstructTable(): Table<DeconstructRuleStorage, string> {
    return db.config_deconstruct_rules;
  }

  /**
   * 读取附魔条目
   *
   * 空表回退到源码种子（首次进入但 initializer 尚未补种时保证 UI 可用）。
   */
  async getEnchantDefinitions(): Promise<EnchantDefinitionStorage[]> {
    const rows = await this.enchantTable.toArray();
    return rows.length > 0 ? rows : [...ENCHANT_DEFINITIONS];
  }

  /** 覆盖保存附魔条目（后台保存路径） */
  async saveEnchantDefinitions(rows: EnchantDefinitionStorage[]): Promise<void> {
    await this.enchantTable.bulkPut(rows);
  }

  /**
   * 读取分解规则
   *
   * 空表回退到源码种子，理由同 `getEnchantDefinitions`。
   */
  async getDeconstructRules(): Promise<DeconstructRuleStorage[]> {
    const rows = await this.deconstructTable.toArray();
    return rows.length > 0 ? rows : [...DECONSTRUCT_RULES];
  }

  /** 覆盖保存分解规则 */
  async saveDeconstructRules(rows: DeconstructRuleStorage[]): Promise<void> {
    await this.deconstructTable.bulkPut(rows);
  }
}

/** 单例 */
export const enchantDbService = new EnchantDbService();
