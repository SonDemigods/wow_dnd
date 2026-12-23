/**
 * @fileoverview 各模块 DbService 公共聚合入口（P17-018 断环）
 * @description 统一 re-export 各模块的 DbService 单例（仅数据层叶子，不含 Store），
 *              供 services 层（CharacterLifecycleService / CrossModuleQuery）与
 *              跨模块聚合层（item-template）引用。
 *
 * ## 为什么需要本入口（P17-018）
 *
 * 各模块的公共入口（modules/<x>/index.ts）会 re-export Store 层；services 直接经
 * 公共入口引用 DbService 时，会把 Store 层拉入 services 的依赖闭包，
 * 与「Store → services」方向构成目录级值导入互指环（character/store →
 * CharacterLifecycleService → modules/x/index → x/store → …），
 * 形成 ESM 初始化顺序隐患（靠函数级调用才侥幸安全）。
 *
 * 本入口只从各模块 db.ts 叶子文件 re-export DbService 单例，
 * 依赖方向严格单向：使用者 → 本入口 → 各模块 db.ts（数据层），
 * 不触达任何 Store / 业务层文件，从结构上消除互指环。
 *
 * P17-028 口径说明：本文件对各模块 db.ts 的引用保持叶路径（不走模块根入口）——
 * 模块根入口会 re-export Store 层，经本入口进入依赖闭包即重建互指环。
 * 「跨模块引用走聚合入口」的收敛口径针对模块根入口之间，db 聚合层属叶子特例。
 *
 * @module modules/db
 */
export { inventoryDbService } from '../inventory/db';
export { equipmentDbService } from '../equipment/db';
export { skillsDbService } from '../skill/db';
export { explorationDbService } from '../exploration/db';
export { adventureLogDbService } from '../log/db';
export { questDbService } from '../quest/db';
export { mapDbService } from '../map/db';
export { combatDbService } from '../combat/db';
export { shopDbService } from '../shop/db';
