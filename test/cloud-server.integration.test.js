import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';

test('remote MCP endpoint enforces bearer auth and accepts initialize', { timeout: 15_000 }, async (t) => {
  const port = 18_787;
  const roomPort = 19_092;
  const token = 'integration-test-token-1234567890';
  const roomServer = new WebSocketServer({ port: roomPort });
  roomServer.on('connection', (socket) => {
    socket.on('message', () => socket.send(JSON.stringify({ code: 1013 })));
  });
  t.after(() => roomServer.close());
  const child = spawn(process.execPath, ['src/cloud-server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      MCP_API_TOKEN: token,
      SETUP_PASSWORD: 'integration-setup-password-12345',
      SVAKOM_ROOM_WS_URL: `ws://127.0.0.1:${roomPort}`,
      TOY_ACTUATION_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGTERM'));
  await waitForReady(child);

  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);

  const setup = await fetch(`http://127.0.0.1:${port}/setup`);
  assert.equal(setup.status, 200);
  assert.match(await setup.text(), /开始会话/);

  const setupSession = await fetch(`http://127.0.0.1:${port}/setup/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      password: 'integration-setup-password-12345',
      room_id: '123456789',
      confirmed: 'yes',
    }),
  });
  assert.equal(setupSession.status, 200);
  const setupBody = await setupSession.text();
  assert.match(setupBody, /会话已准备好/);
  assert.doesNotMatch(setupBody, /123456789/);

  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'integration-test', version: '1' },
    },
  };
  const unauthorized = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  assert.equal(unauthorized.status, 401);

  const authorized = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
  });
  assert.equal(authorized.status, 200);
  const response = await readMcpResponse(authorized);
  assert.equal(response.result.serverInfo.name, 'svakom-safe-room-bridge');
});

async function readMcpResponse(response) {
  const text = await response.text();
  if (response.headers.get('content-type')?.includes('application/json')) return JSON.parse(text);
  const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
  if (!dataLine) throw new Error('Missing MCP response data');
  return JSON.parse(dataLine.slice(6));
}

function waitForReady(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server did not start')), 8_000);
    child.once('exit', (code) => reject(new Error(`server exited early: ${code}`)));
    child.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('listening on')) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
}
