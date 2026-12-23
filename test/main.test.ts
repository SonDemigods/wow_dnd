/**
 * P15-1013：入口文件全局错误兜底注册时序的静态验证
 *
 * main.ts 底部会立即执行 initApp()（触发 db.open 等副作用），无法在测试中
 * 直接 import 执行。按任务约定采用源码静态顺序断言：读取入口源码，验证
 * window 级错误监听注册发生在 db.open 之前、Vue 应用级兜底仍在 mount 之前，
 * 且数据库打开失败时有原生 DOM 用户提示。若未来改动破坏该时序，本测试会失败。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// vitest 的 cwd 为项目根目录；jsdom 下 import.meta.url 非 file 协议，故用 path 解析
const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf-8');

describe('P15-1013：入口错误兜底注册时序', () => {
  // 行锚定匹配真实调用语句（避免函数定义行与 JSDoc 注释文本干扰 indexOf）
  it('setupWindowErrorListeners 调用位置先于 await db.open()', () => {
    // Arrange：取源码中两处真实调用语句的位置
    const listeners = mainSource.match(/^\s*setupWindowErrorListeners\(\);?$/m);
    const dbOpen = mainSource.match(/^\s*await db\.open\(\);?$/m);

    // Assert：两者均存在，且监听注册调用在前
    expect(listeners).not.toBeNull();
    expect(dbOpen).not.toBeNull();
    expect(listeners!.index).toBeLessThan(dbOpen!.index);
  });

  it('Vue 应用级兜底 setupGlobalErrorHandlers(app) 仍在 app.mount 之前', () => {
    // Arrange
    const handlers = mainSource.match(/^\s*setupGlobalErrorHandlers\(app\);?$/m);
    const mount = mainSource.match(/^\s*app\.mount\('#app'\);?$/m);

    // Assert
    expect(handlers).not.toBeNull();
    expect(mount).not.toBeNull();
    expect(handlers!.index).toBeLessThan(mount!.index);
  });

  it('数据库打开失败分支包含原生 DOM 用户提示', () => {
    // Assert：catch 内调用 showStartupFailureNotice 给出可见提示
    expect(mainSource).toContain("showStartupFailureNotice('数据库初始化失败，请刷新页面重试')");
  });
});
