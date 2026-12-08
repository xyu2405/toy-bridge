import crypto from 'node:crypto';
import http from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { CloudRoomClient } from './cloud-room.js';
import { createToyMcpHandler } from './cloud-mcp.js';
import { SafeRoomController } from './cloud-safety.js';

const port = integerEnv('PORT', 8787, 1, 65_535);
const token = requiredSecret('MCP_API_TOKEN');
const setupPassword = requiredSecret('SETUP_PASSWORD');
const roomClient = new CloudRoomClient({ serverUrl: roomServerUrl() });
const controller = new SafeRoomController({
  roomClient,
  actuationEnabled: booleanEnv('TOY_ACTUATION_ENABLED', false),
  allowedChannels: csvEnv('TOY_ALLOWED_CHANNELS'),
  commandLeaseMs: integerEnv('TOY_COMMAND_LEASE_MS', 30_000, 2_000, 120_000),
  sessionTtlMs: integerEnv('TOY_SESSION_TTL_MS', 1_800_000, 60_000, 86_400_000),
});
const mcpHandler = createToyMcpHandler(controller);
const nodeHandler = toNodeHandler(mcpHandler);

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/health') {
    return sendJson(response, 200, { ok: true, actuationEnabled: controller.status().actuationEnabled });
  }
  if (request.method === 'GET' && url.pathname === '/setup') return sendHtml(response, 200, setupPage());
  if (request.method === 'POST' && url.pathname === '/setup/session') {
    return void handleSetupSession(request, response);
  }
  if (request.method === 'POST' && url.pathname === '/setup/end') {
    return void handleSetupEnd(request, response);
  }
  if (url.pathname !== '/mcp') return sendJson(response, 404, { error: 'not found', mcpPath: '/mcp' });
  if (!authorized(request, token)) return sendJson(response, 401, { error: 'unauthorized' });
  void nodeHandler(request, response);
});

async function handleSetupSession(request, response) {
  const clientKey = request.socket.remoteAddress ?? 'unknown';
  if (setupAuthLimiter.isBlocked(clientKey)) {
    return sendHtml(response, 429, setupPage('尝试次数过多，请稍后再试。'));
  }
  try {
    const form = await readForm(request);
    if (!safeEqual(form.get('password') ?? '', setupPassword)) {
      setupAuthLimiter.recordFailure(clientKey);
      return sendHtml(response, 401, setupPage('密码不正确。'));
    }
    setupAuthLimiter.reset(clientKey);
    if (form.get('confirmed') !== 'yes') return sendHtml(response, 400, setupPage('请先勾选本次会话授权。'));
    await controller.startSession({ roomId: form.get('room_id') ?? '', confirmed: true });
    return sendHtml(response, 200, setupPage('会话已准备好。现在可以切回 ChatGPT；房间号不会显示给 MCP。', true));
  } catch (error) {
    return sendHtml(response, 400, setupPage(`无法开始：${String(error?.message ?? error)}`));
  }
}

async function handleSetupEnd(request, response) {
  const clientKey = request.socket.remoteAddress ?? 'unknown';
  if (setupAuthLimiter.isBlocked(clientKey)) {
    return sendHtml(response, 429, setupPage('尝试次数过多，请稍后再试。'));
  }
  try {
    const form = await readForm(request);
    if (!safeEqual(form.get('password') ?? '', setupPassword)) {
      setupAuthLimiter.recordFailure(clientKey);
      return sendHtml(response, 401, setupPage('密码不正确。'));
    }
    setupAuthLimiter.reset(clientKey);
    const result = await controller.endSession('local_setup_end');
    const message = result.requiresPhysicalStop
      ? '会话已结束，但网络停止未能发送；请立即使用玩具实体电源键。'
      : '已发送全停并结束会话。';
    return sendHtml(response, 200, setupPage(message));
  } catch (error) {
    return sendHtml(response, 400, setupPage(`停止失败：${String(error?.message ?? error)}`));
  }
}

server.listen(port, '0.0.0.0', () => {
  console.log(`Safe SVAKOM room bridge listening on ${port}; actuation=${controller.status().actuationEnabled}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    try {
      await controller.endSession(`server_${signal.toLowerCase()}`);
    } finally {
      await mcpHandler.close();
      server.close(() => process.exit(0));
    }
  });
}

function authorized(request, expected) {
  const header = request.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice(7), expected);
}

function safeEqual(actualValue, expectedValue) {
  const actual = Buffer.from(String(actualValue));
  const expected = Buffer.from(String(expectedValue));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function requiredSecret(name) {
  const value = process.env[name];
  if (!value || value.length < 24) throw new Error(`${name} must be at least 24 characters`);
  return value;
}

function roomServerUrl() {
  const value = process.env.SVAKOM_ROOM_WS_URL;
  if (!value) throw new Error('SVAKOM_ROOM_WS_URL is required');
  const parsed = new URL(value);
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error('SVAKOM_ROOM_WS_URL must use ws:// or wss://');
  }
  return parsed.toString();
}

function booleanEnv(name, fallback) {
  const value = process.env[name];
  return value == null ? fallback : value.toLowerCase() === 'true';
}

function integerEnv(name, fallback, minimum, maximum) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function csvEnv(name) {
  return String(process.env[name] ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

function sendHtml(response, status, body) {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  });
  response.end(body);
}

async function readForm(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8_192) throw new Error('请求过大');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function setupPage(message = '', sessionReady = false) {
  const notice = message ? `<p class="notice">${escapeHtml(message)}</p>` : '';
  const startForm = sessionReady ? '' : `
    <form method="post" action="/setup/session" autocomplete="off">
      <label>会话密码<input type="password" name="password" required autocomplete="current-password"></label>
      <label>SVAKOM 九位房间号<input type="text" name="room_id" inputmode="numeric" pattern="[0-9]{9}" maxlength="9" required autocomplete="off"></label>
      <label class="check"><input type="checkbox" name="confirmed" value="yes" required> 我明确授权本次会话</label>
      <button type="submit">开始会话</button>
    </form>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>玩具安全会话</title><style>
    :root{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#201f27;background:#f6f3f8}body{margin:0;padding:28px 18px}.card{max-width:460px;margin:8vh auto;background:#fff;border-radius:24px;padding:24px;box-shadow:0 16px 50px #39244a18}h1{font-size:25px;margin:0 0 8px}p{color:#676170;line-height:1.55}.notice{background:#f0e9f6;color:#422b54;padding:12px 14px;border-radius:14px}label{display:block;margin:16px 0 8px;font-weight:650}input[type=text],input[type=password]{box-sizing:border-box;width:100%;margin-top:7px;padding:13px;border:1px solid #d8d2dd;border-radius:13px;font-size:18px}.check{font-weight:500;display:flex;gap:9px;align-items:center}button{width:100%;border:0;border-radius:15px;padding:14px;font-size:18px;font-weight:700;background:#5f4770;color:#fff}.stop{margin-top:12px;background:#8f2d3a}small{display:block;color:#827b88;margin-top:16px;line-height:1.5}</style></head><body><main class="card"><h1>安全会话</h1><p>房间号只保存在服务器内存中，不会交给聊天模型；服务器重启或结束会话后即清除。</p>${notice}${startForm}<form method="post" action="/setup/end"><label>会话密码<input type="password" name="password" required autocomplete="current-password"></label><button class="stop" type="submit">立即全停并结束</button></form><small>异常时优先使用玩具实体电源键。首次测试最多 20% 强度、2 秒；持续指令默认 30 秒自动停止，必须重新发送才能续期。</small></main></body></html>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

class SetupAuthLimiter {
  constructor({ maximumFailures = 5, windowMs = 10 * 60_000, blockMs = 15 * 60_000 } = {}) {
    this.maximumFailures = maximumFailures;
    this.windowMs = windowMs;
    this.blockMs = blockMs;
    this.entries = new Map();
  }

  isBlocked(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (entry.blockedUntil > Date.now()) return true;
    if (Date.now() - entry.startedAt > this.windowMs) this.entries.delete(key);
    return false;
  }

  recordFailure(key) {
    const now = Date.now();
    const current = this.entries.get(key);
    const entry = !current || now - current.startedAt > this.windowMs
      ? { failures: 0, startedAt: now, blockedUntil: 0 }
      : current;
    entry.failures += 1;
    if (entry.failures >= this.maximumFailures) entry.blockedUntil = now + this.blockMs;
    this.entries.set(key, entry);
  }

  reset(key) {
    this.entries.delete(key);
  }
}

const setupAuthLimiter = new SetupAuthLimiter();
