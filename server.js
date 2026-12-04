'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PLAYERS_PER_ROOM = 12;
const MAX_ROOMS = 100;
const MAX_CONNECTIONS = 250;
const MAX_MESSAGE_BYTES = 8 * 1024;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symbols = 40 random bits at 8 characters.
const rooms = new Map();
const rateLimits = new Map();
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.woff2': 'font/woff2'
};

const PALETTE = [0x37c9cb, 0xe95aa8, 0x75a6ff, 0xf2b84b, 0x9be36a, 0xb17cff, 0xff875c];
let activeConnections = 0;

function getClientIp(req) {
  // On Render and similar managed hosts, the first X-Forwarded-For entry is the client IP.
  // For a direct/local run, fall back to the socket address.
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim().slice(0, 64);
  return String(req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let entry = rateLimits.get(key);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    rateLimits.set(key, entry);
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}

function getExpectedOrigin(req) {
  const configured = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL;
  if (configured) {
    try { return new URL(configured).origin; } catch { return null; }
  }
  const host = req.headers.host;
  if (!host) return null;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http'))
    .split(',')[0].trim().toLowerCase();
  if (!['http', 'https'].includes(forwardedProto)) return null;
  return `${forwardedProto}://${host}`;
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    return parsed.origin === getExpectedOrigin(req);
  } catch {
    return false;
  }
}

function securityHeaders(req) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  };
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https' || req.socket.encrypted) {
    headers['Strict-Transport-Security'] = 'max-age=31536000';
  }
  return headers;
}

const server = http.createServer((req, res) => {
  const commonHeaders = securityHeaders(req);
  for (const [key, value] of Object.entries(commonHeaders)) res.setHeader(key, value);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }

  let parsedUrl;
  try { parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch { res.writeHead(400).end('Bad request'); return; }

  if (parsedUrl.pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, service: 'mini-tokyo-online' }));
    return;
  }

  let pathname;
  try { pathname = decodeURIComponent(parsedUrl.pathname); }
  catch { res.writeHead(400).end('Bad request'); return; }
  if (pathname === '/') pathname = '/index.html';
  if (pathname.split('/').some(part => part.startsWith('.'))) {
    res.writeHead(404).end('Not found');
    return;
  }

  const filePath = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err.code === 'ENOENT' ? 'Not found' : 'Server error');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_MESSAGE_BYTES,
  perMessageDeflate: false,
  maxPendingAutoPongs: 4
});

function rejectUpgrade(socket, status, reason) {
  if (socket.destroyed) return;
  const body = `${reason}\n`;
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

server.on('upgrade', (req, socket, head) => {
  let pathname;
  try { pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname; }
  catch { rejectUpgrade(socket, 400, 'Bad Request'); return; }
  if (pathname !== '/ws') { rejectUpgrade(socket, 404, 'Not Found'); return; }
  const ip = getClientIp(req);
  if (activeConnections >= MAX_CONNECTIONS) { rejectUpgrade(socket, 503, 'Service Unavailable'); return; }
  if (!isAllowedOrigin(req)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
  if (!rateLimit(`handshake:${ip}`, 30, 60_000)) { rejectUpgrade(socket, 429, 'Too Many Requests'); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

const send = (ws, data) => {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 64 * 1024) {
    ws.close(1013, 'Slow connection');
    return;
  }
  ws.send(JSON.stringify(data));
};
const broadcast = (room, data, except) => {
  for (const client of room || []) if (client !== except) send(client, data);
};
const cleanName = value => String(value || 'Player').replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 16) || 'Player';
const finite = (value, fallback, min, max) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

function makeRoomCode() {
  let code;
  do {
    code = Array.from({ length: 8 }, () => ROOM_ALPHABET[crypto.randomInt(0, ROOM_ALPHABET.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function leaveRoom(ws) {
  const code = ws.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  ws.roomCode = null;
  ws.playerState = null;
  if (!room) return;
  room.delete(ws);
  broadcast(room, { type: 'player-left', id: ws.playerId });
  if (room.size === 0) rooms.delete(code);
}

function assignToRoom(ws, code, room, name) {
  if (ws.roomCode) leaveRoom(ws);
  ws.roomCode = code;
  ws.playerId = crypto.randomUUID();
  ws.playerState = {
    name: cleanName(name), color: PALETTE[crypto.randomInt(0, PALETTE.length)],
    x: 0, y: 1, z: 12, angle: Math.PI, driving: false, vehicleType: 'foot', speed: 0
  };
  const players = [...room].filter(client => client !== ws && client.playerState)
    .map(client => ({ id: client.playerId, state: client.playerState }));
  room.add(ws);
  send(ws, { type: 'welcome', id: ws.playerId, room: code, players });
  broadcast(room, { type: 'player-joined', id: ws.playerId, state: ws.playerState }, ws);
}

function handleCreate(ws, msg) {
  if (!rateLimit(`create:${ws.clientIp}`, 4, 10 * 60_000)) {
    send(ws, { type: 'error', message: 'Too many rooms created from this connection. Please try again later.' });
    return;
  }
  if (rooms.size >= MAX_ROOMS) {
    send(ws, { type: 'error', message: 'The server is busy creating rooms. Try again in a little while.' });
    return;
  }
  const code = makeRoomCode();
  const room = new Set();
  rooms.set(code, room);
  assignToRoom(ws, code, room, msg.name);
}

function handleJoin(ws, msg) {
  if (!rateLimit(`join:${ws.clientIp}`, 20, 5 * 60_000)) {
    send(ws, { type: 'error', message: 'Too many join attempts. Please wait a few minutes.' });
    return;
  }
  const code = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
    send(ws, { type: 'error', message: 'Enter the eight-character room code.' });
    return;
  }
  const room = rooms.get(code);
  if (!room) {
    send(ws, { type: 'error', message: 'That room code does not exist. Ask the host for the current code.' });
    return;
  }
  if (ws.roomCode === code && ws.playerState) {
    const players = [...room].filter(client => client !== ws && client.playerState)
      .map(client => ({ id: client.playerId, state: client.playerState }));
    send(ws, { type: 'welcome', id: ws.playerId, room: code, players });
    return;
  }
  if (room.size >= MAX_PLAYERS_PER_ROOM) {
    send(ws, { type: 'error', message: `That room is full (${MAX_PLAYERS_PER_ROOM} players maximum).` });
    return;
  }
  assignToRoom(ws, code, room, msg.name);
}

wss.on('connection', (ws, req) => {
  activeConnections += 1;
  ws.clientIp = getClientIp(req);
  ws.roomCode = null;
  ws.playerId = null;
  ws.playerState = null;
  ws.lastStateAt = 0;
  ws.messageWindowAt = Date.now();
  ws.messageCount = 0;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    const now = Date.now();
    if (now - ws.messageWindowAt >= 1000) {
      ws.messageWindowAt = now;
      ws.messageCount = 0;
    }
    ws.messageCount += 1;
    if (ws.messageCount > 24) {
      ws.close(1008, 'Message rate exceeded');
      return;
    }

    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { send(ws, { type: 'error', message: 'Invalid message.' }); return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') return;

    if (msg.type === 'create') {
      handleCreate(ws, msg);
      return;
    }
    if (msg.type === 'join') {
      handleJoin(ws, msg);
      return;
    }
    if (msg.type === 'leave') {
      ws.close(1000, 'Left room');
      return;
    }
    if (msg.type === 'state') {
      if (!ws.roomCode || !ws.playerState || !msg.state || typeof msg.state !== 'object' || Array.isArray(msg.state)) return;
      if (now - ws.lastStateAt < 70) return;
      ws.lastStateAt = now;
      const old = ws.playerState;
      const s = msg.state;
      const allowedVehicles = ['foot', 'car', 'motorcycle', 'bus', 'van', 'plane', 'helicopter', 'sports', 'supercar', 'tuner', 'muscle', 'drift', 'rally', 'hatchback', 'boxtruck'];
      const vehicleType = allowedVehicles.includes(s.vehicleType) ? s.vehicleType : 'car';
      ws.playerState = {
        name: old.name,
        color: old.color,
        x: finite(s.x, old.x, -1400, 1400),
        y: finite(s.y, old.y, -100, 600),
        z: finite(s.z, old.z, -1400, 1400),
        angle: finite(s.angle, old.angle, -1000, 1000),
        driving: !!s.driving,
        vehicleType,
        speed: finite(s.speed, 0, 0, 100)
      };
      broadcast(rooms.get(ws.roomCode), { type: 'player-state', id: ws.playerId, state: ws.playerState }, ws);
    }
  });

  ws.on('close', () => {
    activeConnections = Math.max(0, activeConnections - 1);
    leaveRoom(ws);
  });
  ws.on('error', () => { /* close handler performs cleanup */ });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);
heartbeat.unref();

const rateLimitCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, value] of rateLimits) if (value.resetAt <= now) rateLimits.delete(key);
}, 60_000);
rateLimitCleanup.unref();

server.listen(PORT, HOST, () => {
  const address = server.address();
  console.log(`Mini Tokyo Online listening on http://${HOST}:${address.port}`);
  console.log(`WebSocket endpoint: /ws · max ${MAX_PLAYERS_PER_ROOM} players per room`);
});

server.on('close', () => {
  clearInterval(heartbeat);
  clearInterval(rateLimitCleanup);
});