#!/usr/bin/env node
/**
 * Relay between the WebXR field and the operations console's Simulation
 * Gateway, so the robots on the 양평 field show on the console's map live.
 *
 *   npm run twin:bridge -- [--ws 8791] [--tcp 9092] [--host 127.0.0.1]
 *   open the field with  ?twin=ws://localhost:8791/twin
 *   on the console side  SIM_GATEWAY_SIM=mujoco MUJOCO_BRIDGE_PORT=9092 npm run gateway
 *
 * The page (`src/net/TwinLink.js`) streams poses already converted to the
 * gateway's ENU metres (`src/net/twinFrame.js`) over a WebSocket. This
 * process speaks the gateway's line protocol to its `mujoco` adapter --
 * newline-delimited JSON over TCP, the bridge being the server -- exactly as
 * the reference `gateway/mujoco_bridge.py` does:
 *
 *   bridge  -> gateway  {"type":"state","simTime":t,"robots":{"ID":{x,y,z,yaw,v,w}}}
 *   gateway -> bridge   {"type":"cmd",...} {"type":"mode",...} {"type":"add",...}
 *
 * Commands are passed to the page, which records and shows them; it does not
 * obey them -- the operator is driving that robot, and the actors keep their
 * own right-of-way rules. A robot the page has not reported for a second is
 * dropped from the state rather than repeated: the gateway derives link
 * quality from pose age, and a relay re-sending an old pose would turn an
 * offline robot into a perfect link.
 */
import net from 'node:net';
import { WebSocketServer } from 'ws';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const WS_PORT = Number(arg('--ws', process.env.TWIN_WS_PORT || 8791));
const TCP_PORT = Number(arg('--tcp', process.env.TWIN_TCP_PORT || 9092));
const HOST = arg('--host', '127.0.0.1');
const STALE_MS = 1000;
const RATE_HZ = 10;

const robots = new Map(); // id -> { pose, at }
let simTime = 0;
const pages = new Set();
const gateways = new Set();
const log = (m) => console.log(`[twin-bridge] ${m}`);

const wss = new WebSocketServer({ host: HOST, port: WS_PORT, path: '/twin' });
wss.on('connection', (ws) => {
  pages.add(ws);
  log(`page connected (${pages.size})`);
  ws.on('message', (data) => {
    let m;
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    if (m.t === 'poses' && m.robots && typeof m.robots === 'object') {
      const now = Date.now();
      if (Number.isFinite(m.simTime)) simTime = m.simTime;
      for (const [id, p] of Object.entries(m.robots)) {
        if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(p?.yaw)) robots.set(id, { pose: p, at: now });
      }
    }
  });
  ws.on('close', () => {
    pages.delete(ws);
    log(`page disconnected (${pages.size})`);
  });
});

const tcp = net.createServer((sock) => {
  gateways.add(sock);
  sock.setEncoding('utf8');
  sock.setNoDelay(true);
  log(`gateway connected from ${sock.remoteAddress}`);
  let buf = '';
  sock.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      // cmd / mode / add from the console, handed to the page to record.
      const msg = JSON.stringify({ t: 'console', ...m });
      for (const p of pages) p.readyState === 1 && p.send(msg);
    }
    if (buf.length > 1_000_000) buf = '';
  });
  sock.on('close', () => gateways.delete(sock));
  sock.on('error', () => gateways.delete(sock));
});
tcp.listen(TCP_PORT, HOST, () => log(`ws://${HOST}:${WS_PORT}/twin  <->  tcp://${HOST}:${TCP_PORT} (gateway mujoco adapter)`));

setInterval(() => {
  if (!gateways.size) return;
  const now = Date.now();
  const out = {};
  for (const [id, r] of robots) {
    if (now - r.at > STALE_MS) continue;
    const { x, y, z = 0, yaw, v = 0, w = 0 } = r.pose;
    out[id] = { x, y, z, yaw, v, w };
  }
  if (!Object.keys(out).length) return;
  const line = JSON.stringify({ type: 'state', simTime: Math.round(simTime * 1000) / 1000, robots: out }) + '\n';
  for (const g of gateways) g.write(line);
}, 1000 / RATE_HZ);

const shutdown = () => {
  wss.close();
  tcp.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
