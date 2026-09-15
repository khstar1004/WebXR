/**
 * The party relay.
 *
 * Two operators in two places share one hall by talking through this: a
 * WebSocket room per `?room=` name, every message from one member forwarded to
 * the others verbatim, plus who-is-here bookkeeping. It knows nothing about the
 * scene -- the clients agree among themselves who owns what (see
 * `src/net/Multiplayer.js`) -- which is what keeps it small enough to ride
 * inside the Vite dev server, so `npm run dev` / `dev:funnel` / `preview` all
 * serve it on the same port and the Tailscale funnel config never changes.
 *
 * Standalone, for a static deployment of `dist/`:
 *
 *   node server/party.mjs            # http://0.0.0.0:8080, ws at /party
 *   PORT=9000 node server/party.mjs
 *
 * Protocol (JSON, one object per frame):
 *
 *   client -> { t:'hello', name, mode }         first message, joins the room
 *   server -> { t:'welcome', id, room, code, peers }  your id, who was here first
 *   server -> { t:'join', id, name, mode }       someone arrived
 *   server -> { t:'leave', id }                  someone left
 *   client -> { t:'new_code' }                   ask for a five-digit session code
 *   server -> { t:'code', code }                 ...here it is (or the room's own)
 *   server -> { t:'denied', reason }             the code on the socket URL is not live
 *   anything else is relayed to the room with `from` stamped on it, or only
 *   to `msg.to` when that is set (used for the late-joiner state snapshot).
 *
 * Codes. A room can be named (`?room=`) or reached by a five-digit code
 * (`?code=48213`), which is the pairing story for a headset and a monitor:
 * the PC asks for a code, reads it out, and the other device types it in.
 * A coded room's id is `code:NNNNN`; there is no other way in. Codes are
 * issued by the relay so two rooms can never share one, live while the room
 * has anyone in it, and an issued code nobody has used yet lapses after
 * `CODE_TTL_MS` so the number space does not silt up.
 */
import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { networkInterfaces, tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { WebSocketServer } from 'ws';

const NAME_MAX = 24;
const ROOM_MAX = 40;
const HEARTBEAT_MS = 15_000;
const CODE_TTL_MS = 15 * 60_000;
const CODE_RE = /^\d{5}$/;

/**
 * @param {import('node:http').Server} httpServer
 * @param {{path?: string, log?: (s: string) => void}} [opts]
 */
/**
 * @param {import('node:http').Server} httpServer
 * @param {{path?: string, log?: (s: string) => void, codesFile?: string|false}} [opts]
 *   `codesFile` is where issued codes are kept across restarts; `false` keeps
 *   them in memory only (tests).
 */
export function attachParty(httpServer, { path = '/party', log = () => {}, codesFile = defaultCodesFile() } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  /** @type {Map<string, Map<string, {ws: import('ws').WebSocket, id: string, name: string, mode: string}>>} */
  const rooms = new Map();
  /** code -> when it was issued; a live room keeps its code regardless */
  const codes = new Map();
  let nextId = 1;

  // A restart must not strand a session: the PC shows a code, the headset
  // types it, and the relay in between was bounced for a rebuild. Codes are
  // written to a small file as they change and read back on start with a
  // fresh TTL, so the clients' own reconnects find their room again.
  if (codesFile) {
    try {
      const saved = JSON.parse(readFileSync(codesFile, 'utf8'));
      const now = Date.now();
      for (const c of Array.isArray(saved) ? saved : []) if (CODE_RE.test(String(c))) codes.set(String(c), now);
      if (codes.size) log(`[party] ${codes.size} session code(s) restored from ${codesFile}`);
    } catch {
      /* first run, or nothing saved */
    }
  }
  let saving = null;
  const saveCodes = () => {
    if (!codesFile || saving) return;
    saving = writeFile(codesFile, JSON.stringify([...codes.keys()]))
      .catch(() => {})
      .finally(() => (saving = null));
  };

  // The page may have been opened as `localhost`, which is no address to
  // type into a headset. The relay knows the machine's LAN addresses; the
  // client swaps one in when it builds the link the other device will open.
  // The address the rest of the world reaches this machine on: the Tailscale
  // Funnel, which is where the HTTPS a headset insists on comes from. Read
  // off `tailscale funnel status` (falling back to the node's MagicDNS name),
  // cached and re-read every minute so turning the funnel on while the server
  // runs is picked up. `PUBLIC_URL` overrides it for any other reverse proxy.
  let publicUrl = process.env.PUBLIC_URL || null;
  let publicUrlAt = 0;
  const TS_BIN = [
    'tailscale',
    'C:/Program Files/Tailscale/tailscale.exe',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/bin/tailscale',
  ];
  const run = (bin, args) =>
    new Promise((resolve) => execFile(bin, args, { timeout: 4000, windowsHide: true }, (err, out) => resolve(err ? null : String(out))));
  const tailscale = async (args) => {
    for (const bin of TS_BIN) {
      const out = await run(bin, args);
      if (out !== null) return out;
    }
    return null;
  };
  const refreshPublicUrl = async () => {
    if (process.env.PUBLIC_URL) return;
    if (Date.now() - publicUrlAt < 60_000) return;
    publicUrlAt = Date.now();
    const fs = await tailscale(['funnel', 'status']);
    const m = fs && fs.match(/(https:\/\/[\w.-]+\.ts\.net)(?::\d+)?\s*\(Funnel on\)/);
    if (m) {
      if (publicUrl !== m[1]) log(`[party] public address ${m[1]} (Tailscale Funnel)`);
      publicUrl = m[1];
      return;
    }
    const st = await tailscale(['status', '--json']);
    try {
      const dns = st && JSON.parse(st)?.Self?.DNSName;
      if (dns) {
        const url = `https://${String(dns).replace(/\.$/, '')}`;
        if (publicUrl !== url) log(`[party] tailnet address ${url} (funnel not detected -- run: tailscale funnel 5173)`);
        publicUrl = url;
        return;
      }
    } catch {
      /* not tailscale, or not running */
    }
    publicUrl = null;
  };
  refreshPublicUrl();

  const lanHosts = () => {
    const out = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const n of list || []) {
        if (n.family !== 'IPv4' && n.family !== 4) continue;
        if (n.internal) continue;
        // Wi-Fi / Ethernet ahead of virtual adapters, by the usual ranges: a
        // home or office LAN is 192.168.x or 10.x; 172.16-31 is what Docker,
        // WSL and Hyper-V hand out; 100.64-127 is CGNAT, i.e. Tailscale --
        // reachable from a headset on the tailnet, not one on the Wi-Fi.
        const a = n.address;
        const o = a.split('.').map(Number);
        const score = a.startsWith('192.168.') ? 0
          : o[0] === 10 ? 1
          : o[0] === 172 && o[1] >= 16 && o[1] <= 31 ? 3
          : o[0] === 100 && o[1] >= 64 && o[1] <= 127 ? 4
          : 2;
        out.push({ address: a, score });
      }
    }
    return out.sort((a, b) => a.score - b.score).map((n) => n.address);
  };

  const codeRoom = (code) => `code:${code}`;
  const codeIsLive = (code) => {
    if (!codes.has(code)) return false;
    if (rooms.has(codeRoom(code))) return true;
    if (Date.now() - codes.get(code) > CODE_TTL_MS) {
      codes.delete(code);
      return false;
    }
    return true;
  };
  const issueCode = () => {
    for (let i = 0; i < 200; i++) {
      const code = String(10000 + Math.floor(Math.random() * 90000));
      if (codeIsLive(code)) continue;
      codes.set(code, Date.now());
      saveCodes();
      return code;
    }
    return null;
  };

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://relay');
    // Anything else on this server -- Vite's own HMR socket in particular --
    // is somebody else's upgrade to handle.
    if (url.pathname !== path) return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/', 'http://relay');
    const code = url.searchParams.get('code');
    let roomId = (url.searchParams.get('room') || 'main').slice(0, ROOM_MAX);
    if (code !== null) {
      // By code only: a wrong or lapsed code gets told so and nothing else.
      if (!CODE_RE.test(code) || !codeIsLive(code)) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'denied', reason: 'code' }));
        ws.close();
        log(`[party] denied code ${code}`);
        return;
      }
      roomId = codeRoom(code);
    }
    const roomCode = code !== null ? code : roomId.startsWith('code:') ? roomId.slice(5) : null;
    let room = rooms.get(roomId);
    if (!room) {
      room = new Map();
      rooms.set(roomId, room);
    }
    const id = 'p' + nextId++;
    const me = { ws, id, name: '', mode: '' };
    const others = () => [...room.values()].filter((p) => p !== me);
    const send = (p, obj) => {
      if (p.ws.readyState === 1) p.ws.send(JSON.stringify(obj));
    };
    const brief = (p) => ({ id: p.id, name: p.name, mode: p.mode });

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;

      if (msg.t === 'hello') {
        if (room.has(id)) return;
        me.name = String(msg.name || '').slice(0, NAME_MAX) || id;
        me.mode = String(msg.mode || '').slice(0, 16);
        room.set(id, me);
        send(me, { t: 'welcome', id, room: roomId, code: roomCode, publicUrl, hosts: lanHosts(), peers: others().map(brief) });
        refreshPublicUrl();
        for (const p of others()) send(p, { t: 'join', ...brief(me) });
        log(`[party] ${roomId}: ${me.name} (${id}) joined, ${room.size} in room`);
        return;
      }
      if (!room.has(id)) return; // no hello yet
      // Round trip for the client's own latency readout; never relayed.
      if (msg.t === 'ping') {
        send(me, { t: 'pong', n: msg.n, ts: Date.now() });
        return;
      }
      // A session code for the other device to type in. The room this
      // socket is in keeps its own if it already has one.
      if (msg.t === 'new_code') {
        const c = roomCode || issueCode();
        send(me, { t: 'code', code: c });
        if (c) log(`[party] ${roomId}: ${me.name} (${id}) issued code ${c}`);
        return;
      }
      if (msg.t === 'mode') me.mode = String(msg.mode || '').slice(0, 16);
      msg.from = id;
      if (typeof msg.to === 'string') {
        const p = room.get(msg.to);
        if (p) send(p, msg);
        return;
      }
      for (const p of others()) send(p, msg);
    });

    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('close', () => {
      if (!room.delete(id)) return;
      for (const p of room.values()) send(p, { t: 'leave', id });
      log(`[party] ${roomId}: ${me.name} (${id}) left, ${room.size} in room`);
      if (room.size === 0) {
        rooms.delete(roomId);
        if (roomCode) {
          codes.delete(roomCode);
          saveCodes();
        }
      }
    });
    ws.on('error', () => ws.close());
  });

  // A headset that goes to sleep does not close its socket; it just stops
  // answering. Without this its ghost stays in the room holding whatever it
  // held, and the next arrival is told to ask it for the state of the world.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  wss.on('close', () => clearInterval(heartbeat));

  return wss;
}

function defaultCodesFile() {
  return process.env.PARTY_CODES || join(tmpdir(), 'aaf-party-codes.json');
}

/* ---- standalone: static `dist/` + the relay ------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown',
};

async function serveStatic(root, req, res) {
  const url = new URL(req.url || '/', 'http://static');
  let file = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(normalize(root))) {
    res.writeHead(403).end();
    return;
  }
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.env.ROOT || 'dist';
  const port = Number(process.env.PORT) || 8080;
  const server = createServer((req, res) => serveStatic(root, req, res));
  attachParty(server, { log: console.log });
  server.listen(port, () => console.log(`serving ${root}/ and /party on :${port}`));
}
