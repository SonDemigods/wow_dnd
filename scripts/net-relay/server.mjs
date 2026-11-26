#!/usr/bin/env node
/**
 * @fileoverview 本地一键信令小工具（HTTP 外壳）
 * @description 玩家自选运行的零依赖小工具：`node scripts/net-relay/server.mjs`
 *              （或 `npm run net-relay`）后，双方联机面板填同一个会议号，
 *              offer / answer 两条连接码由本工具代为搬运，省掉公网环境下来回复制粘贴。
 *
 *              定位与红线：
 *              - **不进前端构建**：这是 `.mjs` 原生模块 + Node 标准库，前端产物里不含它，
 *                也不新增任何 npm 依赖（设计稿 2.1 静态部署红线的例外由玩家自选承担）；
 *              - 不承载游戏数据：只搬运临时 SDP / ICE 与一句失败原因，无账号、无存档；
 *              - 不要求常驻：没跑本工具时，人工粘贴连接码这条路径完全不受影响。
 *
 *              协议（与 `src/modules/net/relaySignal.ts` 一一对应）：
 *              | 方法 | 路径 | 说明 |
 *              | --- | --- | --- |
 *              | GET | `/health` | 探活与协议标识 |
 *              | GET | `/stream?room=会议号` | 打开 SSE；首帧 `relay` 带 `peer` 令牌，随后回放已发生的步骤 |
 *              | POST | `/publish?room=会议号` | 请求体是 JSON 文本：`{ peer, kind, forId, code, nick }` |
 *              | GET | `/` | 纯文本状态页：在场会议号与人数，便于确认工具还活着 |
 *
 *              SSE 事件：`relay`（开流 / 保活回执）、`offer`、`answer`、`relay-error`。
 * @module scripts/net-relay
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import {
  createRelayRegistry,
  createRoomCode,
  formatSse,
  formatSseComment,
  normalizeRoomCode
} from './relay.mjs';

/** 默认端口（避开常见开发端口，且低于注册端口段） */
export const DEFAULT_PORT = 5360;

/** 请求体上限：连接码本体有中继侧的 64KB 上限，这里留出 JSON 包裹的余量 */
export const MAX_BODY_BYTES = 96 * 1024;

/** SSE 保活注释帧间隔（小于常见代理的 60 秒空闲切断阈值） */
export const KEEP_ALIVE_MS = 20000;

const HELP = `本地一键信令中继（零依赖，只搬运临时连接码）

用法：node scripts/net-relay/server.mjs [选项]

选项：
  --port <端口>     监听端口，默认 ${DEFAULT_PORT}
  --host <地址>     监听地址，默认 0.0.0.0（局域网队友也能连）
  --room <会议号>   启动时打印一个建议会议号（仅提示用，不预占）
  --help           显示本帮助

跑起来后，双方联机面板「自动信令」区填同样的中继地址与会议号即可自动握手；
本工具退出后，人工复制粘贴连接码的老路径照常可用。`;

/** 解析命令行参数（只认这几个，其余忽略，避免小工具变成配置黑洞） */
export function parseArgs(argv) {
  const options = { port: DEFAULT_PORT, host: '0.0.0.0', room: '', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[(index += 1)] ?? '';
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--port') options.port = Number.parseInt(next(), 10) || DEFAULT_PORT;
    else if (arg === '--host') options.host = next() || options.host;
    else if (arg === '--room') options.room = normalizeRoomCode(next());
  }
  return options;
}

/** 本机局域网 IPv4（给玩家抄的地址，省得去查 ipconfig） */
export function lanAddresses() {
  const list = [];
  for (const group of Object.values(networkInterfaces())) {
    for (const item of group ?? []) {
      if (item.family === 'IPv4' && !item.internal) list.push(item.address);
    }
  }
  return list;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(text);
}

/** 读取请求体（带上限，超限直接断掉，不给手滑留口子） */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * 创建中继服务（不监听，便于测试与将来嵌入）
 */
export function createRelayServer() {
  const registry = createRelayRegistry();
  /** @type {Map<string, import('node:http').ServerResponse>} */
  const streams = new Map();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const room = normalizeRoomCode(url.searchParams.get('room'));

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600'
      });
      res.end();
      return;
    }

    if (url.pathname === '/health') {
      sendJson(res, 200, { ok: true, protocol: 'wow-dnd-net-relay', rooms: registry.snapshot().length });
      return;
    }

    if (url.pathname === '/') {
      const rows = registry.snapshot();
      const lines = rows.length > 0
        ? rows.map(item => `${item.room}  在场 ${item.peers} 人  连接码 ${item.hasOffer ? 'offer✓' : '—'}${item.hasAnswer ? ' answer✓' : ''}`)
        : ['（暂无进行中的会议）'];
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(['本地信令中继运行中（只搬运临时连接码，不存游戏数据）', '', ...lines, ''].join('\n'));
      return;
    }

    if (url.pathname === '/publish' && req.method === 'POST') {
      if (!room) {
        sendJson(res, 400, { ok: false, error: '会议号不合法' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(await readBody(req));
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : '请求体无法解析' });
        return;
      }
      const result = registry.publish({
        room,
        peer: String(payload?.peer ?? ''),
        kind: String(payload?.kind ?? ''),
        forId: String(payload?.forId ?? ''),
        code: String(payload?.code ?? ''),
        nick: String(payload?.nick ?? ''),
        message: String(payload?.message ?? '')
      });
      if (!result.ok) {
        sendJson(res, 400, { ok: false, error: result.error });
        return;
      }
      let written = 0;
      for (const item of result.delivered) {
        const stream = streams.get(item.peer);
        if (!stream || stream.writableEnded) continue;
        stream.write(formatSse(item.envelope.kind, item.envelope));
        written += 1;
      }
      sendJson(res, 200, { ok: true, delivered: written });
      return;
    }

    if (url.pathname === '/stream' && req.method === 'GET') {
      if (!room) {
        sendJson(res, 400, { ok: false, error: '会议号不合法' });
        return;
      }
      const peer = randomUUID();
      const joined = registry.join({ room, peer });
      if (!joined.ok) {
        sendJson(res, 409, { ok: false, error: joined.error });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(formatSseComment(`会议号 ${room} 已接入`));
      res.write(formatSse('relay', { state: 'open', room, peer }));
      for (const envelope of joined.replay) res.write(formatSse(envelope.kind, envelope));
      req.socket.setTimeout(0);
      req.socket.setKeepAlive(true);
      streams.set(peer, res);

      const cleanup = () => {
        if (streams.get(peer) === res) streams.delete(peer);
        registry.leave({ room, peer });
      };
      req.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    sendJson(res, 404, { ok: false, error: '未知路径' });
  });

  // SSE 是长连接：关掉 Node 的请求超时，否则两分钟就被自己掐了
  server.requestTimeout = 0;
  server.keepAliveTimeout = 70000;

  const heartbeat = setInterval(() => {
    registry.sweep();
    for (const [peer, stream] of streams) {
      if (stream.writableEnded) {
        streams.delete(peer);
        continue;
      }
      stream.write(formatSseComment('ping'));
    }
  }, KEEP_ALIVE_MS);
  heartbeat.unref?.();
  server.on('close', () => clearInterval(heartbeat));

  server.on('connection', socket => {
    socket.setKeepAlive(true, KEEP_ALIVE_MS);
  });

  return { server, registry, streams };
}

/** 入口：仅在直接执行时监听（被 import 时不产生副作用） */
function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  const { server } = createRelayServer();
  server.on('error', error => {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`启动失败：${detail}\n端口 ${options.port} 可能被占用，试 --port 换一个\n`);
    process.exitCode = 1;
  });
  server.listen(options.port, options.host, () => {
    const ips = lanAddresses();
    const suggested = options.room || createRoomCode();
    process.stdout.write(
      [
        '本地信令中继已启动（只搬运临时连接码，不存游戏数据，关掉即失效）',
        `  监听      ${options.host}:${options.port}`,
        `  本机填    http://127.0.0.1:${options.port}`,
        ...(ips.length > 0 ? ips.map(ip => `  队友填    http://${ip}:${options.port}`) : ['  队友填    （没找到局域网 IPv4，请手填本机 IP）']),
        `  会议号    ${suggested}`,
        '',
        '双方在联机面板「自动信令」区填相同的中继地址与会议号即可自动握手。',
        ' Ctrl+C 退出；不跑本工具时，人工复制粘贴连接码照常可用。',
        ''
      ].join('\n')
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
