/**
 * Field -> relay -> the operations console's real Simulation Gateway ->
 * a console client, end to end. Starts `gateway/server.ts --mujoco` from the
 * twin repository with this field's robots bound, feeds it from a stand-in
 * page through `tools/twin-bridge.mjs`, and connects as the console does
 * (`hello` with the shared token), the way the twin's own
 * `scripts/gateway-smoke-test.mjs` drives it.
 *
 *   node dev/twin-gateway-e2e.mjs     (skips if the twin repo is absent)
 */
import { spawn } from 'node:child_process';
import { readFile, access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { twinFrame, toEnu } from '../src/net/twinFrame.js';

const TWIN = 'C:/Users/USER/Desktop/ufs-physical-ai-operations-repo';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred, list, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const hit = list.find(pred);
    if (hit) return hit;
    await sleep(25);
  }
  return null;
};

if (!(await access(`${TWIN}/gateway/server.ts`).then(() => true, () => false))) {
  console.log('  (twin repository not found: skipped)');
  process.exit(0);
}

const meta = JSON.parse(await readFile('public/site/yangpyeong/terrain.json', 'utf8'));
const f = twinFrame(meta.bounds);
const WS = 18795;
const TCP = 19096;
const GW = 19397;
const TOKEN = 'webxr-e2e-token';
const procs = [];
const runRoot = await mkdtemp(path.join(tmpdir(), 'webxr-gw-'));

const bridge = spawn(process.execPath, ['tools/twin-bridge.mjs', '--ws', String(WS), '--tcp', String(TCP)], { stdio: ['ignore', 'pipe', 'inherit'] });
procs.push(bridge);
await new Promise((r) => bridge.stdout.once('data', r));

const gwLog = { s: '' };
const gw = spawn(process.execPath, ['--experimental-strip-types', 'gateway/server.ts', '--mujoco'], {
  cwd: TWIN,
  env: {
    ...process.env,
    SIM_GATEWAY_PORT: String(GW),
    SIM_GATEWAY_HOST: '127.0.0.1',
    SIM_GATEWAY_TOKEN: TOKEN,
    SIM_GATEWAY_ROBOTS: 'WEBXR-OP=/webxr_op,PATROL-Q1=/patrol_q1',
    MUJOCO_BRIDGE_HOST: '127.0.0.1',
    MUJOCO_BRIDGE_PORT: String(TCP),
    SIM_GATEWAY_TELEMETRY_HZ: '10',
    SIM_GATEWAY_CAMERA: '0',
    SIM_GATEWAY_RUN_ROOT: runRoot,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});
procs.push(gw);
gw.stdout.on('data', (d) => (gwLog.s += d));
gw.stderr.on('data', (d) => (gwLog.s += d));
const t0 = Date.now();
while (!gwLog.s.includes('listening on') && Date.now() - t0 < 20000 && gw.exitCode === null) await sleep(50);
check('the console gateway starts in line-protocol mode with the field robots bound', gwLog.s.includes('listening on'), gwLog.s.includes('listening on') ? '' : gwLog.s.slice(-300));

// The field page.
const page = new WebSocket(`ws://127.0.0.1:${WS}/twin`);
await new Promise((r, j) => (page.once('open', r), page.once('error', j)));
const atPage = [];
page.on('message', (d) => atPage.push(JSON.parse(String(d))));
let feeding = true;
const OP = { x: f.cx + 10, z: f.cz };
const feed = (async () => {
  let t = 0;
  while (feeding) {
    page.send(JSON.stringify({ t: 'poses', simTime: t, robots: { 'WEBXR-OP': toEnu(f, { x: OP.x, y: 10, z: OP.z, yaw: Math.PI / 2, speed: 0 }), 'PATROL-Q1': toEnu(f, { x: f.cx, y: 10, z: f.cz - 20, yaw: 0, speed: 1.2 }) } }));
    t += 0.1;
    await sleep(100);
  }
})();

// The console.
const consoleWs = new WebSocket(`ws://127.0.0.1:${GW}/`);
const got = [];
consoleWs.on('message', (d) => {
  try {
    got.push(JSON.parse(String(d)));
  } catch {}
});
await new Promise((r, j) => (consoleWs.once('open', r), consoleWs.once('error', j)));
consoleWs.send(JSON.stringify({ type: 'hello', protocolVersion: 1, token: TOKEN, operatorId: 'webxr-e2e', clientId: 'webxr-e2e' }));
const welcome = await waitFor((m) => m.type === 'welcome', got);
check('the console is welcomed with the field robots and the 양평 frame', !!welcome && welcome.robots?.some((r) => r.robotId === 'WEBXR-OP') && welcome.sceneFrameId === 'yangpyeong-training-site', welcome ? `${welcome.simulator} · ${welcome.robots?.map((r) => r.robotId).join(' ')}` : 'no welcome');
const tele = await waitFor((m) => m.type === 'telemetry' && m.pose && (m.robotId === 'WEBXR-OP' || m.robot === 'WEBXR-OP'), got);
check('telemetry reaches the console with the field pose in gateway ENU', !!tele && Math.abs(tele.pose.xMeters - 10 * f.scale) < 0.05 && Math.abs(tele.pose.yMeters) < 0.05, tele ? `${tele.pose.xMeters.toFixed(1)} m E, ${tele.pose.yMeters.toFixed(1)} m N` : JSON.stringify(got.map((m) => m.type)).slice(0, 200));
const teleQ = await waitFor((m) => m.type === 'telemetry' && m.pose && (m.robotId === 'PATROL-Q1' || m.robot === 'PATROL-Q1'), got);
check('...and for the patrol robot, 20 m north of the block centre', !!teleQ && Math.abs(teleQ.pose.yMeters - 20 * f.scaleNorth) < 0.05, teleQ ? `${teleQ.pose.yMeters.toFixed(1)} m N` : 'none');

// A console command, through the gateway, to the field.
const issuedAt = Date.now();
consoleWs.send(JSON.stringify({ type: 'command', commandId: 'WEBXR-E2E-1', robotId: 'WEBXR-OP', operatorId: 'webxr-e2e', operation: 'COMMAND', channel: '/WEBXR-OP/cmd_vel', payload: { command_type: 'velocity', command: { linear: { x: 0.5 }, angular: { z: 0.1 } } }, issuedAt, expiresAt: issuedAt + 2000, attempt: 1 }));
const ack = await waitFor((m) => m.commandId === 'WEBXR-E2E-1', got, 5000);
const atField = await waitFor((m) => m.t === 'console' && m.type === 'cmd' && m.robot === 'WEBXR-OP', atPage, 5000);
check('a console command is accepted by the gateway and reaches the field page', !!ack && ack.accepted !== false && !!atField, ack ? `${ack.type} ${ack.detail || ''} · field got v=${atField?.v}` : 'no answer');

// Quiet page: the gateway keeps re-publishing the last pose, as it should --
// and grades the link down by pose age, which the relay makes honest by not
// re-sending what the field has not reported.
feeding = false;
await feed;
const n0 = got.filter((m) => m.type === 'telemetry' && m.robotId === 'WEBXR-OP').length;
await sleep(2500);
const later = got.filter((m) => m.type === 'telemetry' && m.robotId === 'WEBXR-OP');
const live = later[n0 - 1];
const quiet = later.at(-1);
check('when the field goes quiet the console sees the link die, not a healthy robot', live?.linkQuality >= 80 && quiet?.linkQuality === 0 && quiet?.lifecycle !== 'READY', `link ${live?.linkQuality} ${live?.lifecycle} -> ${quiet?.linkQuality} ${quiet?.lifecycle}`);

consoleWs.close();
page.close();
for (const p of procs) {
  try {
    p.stdin?.end?.();
    p.kill();
  } catch {}
}
await sleep(300);
await rm(runRoot, { recursive: true, force: true }).catch(() => {});
const failed = results.filter((r) => !r).length;
console.log(failed ? `\ntwin gateway e2e: ${failed} FAILURES` : '\nall twin gateway e2e tests passed');
process.exit(failed ? 1 : 0);
