#!/usr/bin/env bash
#
# 最小发布流水线（REL-001）
#   依赖安装 -> 类型检查 + 生产构建 -> ESLint -> 单元测试关键子集
#
# 设计口径：
#   1. 全量单测 321 个文件、8844 个用例，在无 GPU 的 jsdom 环境实测约 23 分钟
#      （用例本身仅 61.83 秒，其余是环境与模块导入开销），不适合每次推送都跑；
#      本脚本只跑与发布关键面相关的子集，全量测试仍在发布前单独执行。
#   2. 子集覆盖：联机协议/房间/中继、中继脚本、纯工具、配置、静态数据校验。
#   3. 本脚本不启动浏览器、不触网；Playwright e2e 当前与界面脱节，未纳入门禁。
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export CI=true

log() { printf '\n==> %s\n' "$*"; }

log "环境检查"
node -e '
const major = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(major) || major < 20) {
  console.error(`需要 Node.js 20+，当前 ${process.version}`);
  process.exit(1);
}
console.log(`Node ${process.version}`);
'

if ! command -v pnpm >/dev/null 2>&1; then
  log "未找到 pnpm，尝试 corepack enable"
  corepack enable
fi
pnpm --version

log "安装依赖（严格按锁文件）"
pnpm install --frozen-lockfile

log "类型检查 + 生产构建"
pnpm build

log "ESLint（0 error 为通过；warning 不阻塞）"
pnpm lint

log "单元测试关键子集"
pnpm exec vitest run --reporter=dot \
  test/modules/net \
  test/scripts \
  test/utils \
  test/config \
  test/data

log "CI 通过：build + lint + 测试子集全部成功"
