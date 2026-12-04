'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const root = path.resolve(__dirname, '..');
let child;
let baseUrl;
let wsUrl;

function waitForServer(proc) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Server did not start. Output: ${output}`)), 8000);
    const onData = chunk => {
      output += chunk.toString();
      const match = output.match(/listening on http:\/\/0\.0\.0\.0:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        proc.stdout.off('data', onData);
        resolve(Number(match[1]));
      }
    };
    proc.stdout.on('data', onData);
    proc.once('error', error => { clearTimeout(timeout); reject(error); });
    proc.once('exit', code => {
      if (!baseUrl) { clearTimeout(timeout); reject(new Error(`Server exited early (${code}). ${output}`)); }
    });
  });
}

function connect(origin = baseUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl, { origin });
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function nextMessage(socket, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);
    const onMessage = raw => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(message)) return;
      clearTimeout(timeout);
      socket.off('message', onMessage);
      resolve(message);
    };
    socket.on('message', onMessage);
  });
}

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', APP_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const port = await waitForServer(child);
  baseUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/ws`;
});

after(() => {
  if (child && !child.killed) child.kill('SIGTERM');
});

test('health endpoint responds and sends security headers', async () => {
  const response = await fetch(`${baseUrl}/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'mini-tokyo-online' });
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
});

test('same-origin clients can create a room, join, and sync player state', async () => {
  const host = await connect();
  const hostWelcomePromise = nextMessage(host, msg => msg.type === 'welcome');
  host.send(JSON.stringify({ type: 'create', name: 'Host' }));
  const hostWelcome = await hostWelcomePromise;
  assert.match(hostWelcome.room, /^[A-HJ-NP-Z2-9]{8}$/);

  const guest = await connect();
  const guestWelcomePromise = nextMessage(guest, msg => msg.type === 'welcome');
  const hostJoinedPromise = nextMessage(host, msg => msg.type === 'player-joined');
  guest.send(JSON.stringify({ type: 'join', room: hostWelcome.room, name: 'Guest' }));
  const [guestWelcome, hostJoined] = await Promise.all([guestWelcomePromise, hostJoinedPromise]);
  assert.equal(guestWelcome.room, hostWelcome.room);
  assert.equal(guestWelcome.players.length, 1);
  assert.equal(hostJoined.state.name, 'Guest');

  const hostStatePromise = nextMessage(host, msg => msg.type === 'player-state');
  guest.send(JSON.stringify({ type: 'state', state: {
    x: 44, y: 1, z: -21, angle: 0.8, driving: true, vehicleType: 'car', speed: 14,
    name: 'HACKED NAME', color: 1
  } }));
  const remoteState = await hostStatePromise;
  assert.equal(remoteState.state.x, 44);
  assert.equal(remoteState.state.name, 'Guest');
  assert.notEqual(remoteState.state.color, 1);

  host.close();
  guest.close();
});

test('cross-origin WebSocket handshakes are rejected', async () => {
  const result = await new Promise(resolve => {
    const socket = new WebSocket(wsUrl, { origin: 'https://attacker.invalid' });
    socket.once('open', () => { socket.close(); resolve('opened'); });
    socket.once('unexpected-response', (_request, response) => resolve(response.statusCode));
    socket.once('error', () => resolve('rejected'));
  });
  assert.notEqual(result, 'opened');
});