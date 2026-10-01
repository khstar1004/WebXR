/**
 * The field-to-console link, end to end in Node: `tools/twin-bridge.mjs`
 * between a stand-in page (WebSocket) and the operations console's own
 * gateway adapter (`gateway/adapters/mujoco-adapter.ts`, imported from the
 * sibling twin repository), so what is checked is what the console's gateway
 * will actually decode.
 *
 *   node dev/twin-smoke.mjs     (the twin checks skip if the repo is absent)
 */
import { spawn } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { twinFrame, toEnu, fromEnu } from '../src/net/twinFrame.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TWIN = 'C:/Users/USER/Desktop/ufs-physical-ai-operations-repo';
const meta = JSON.parse(await readFile('public/site/yangpyeong/terrain.json', 'utf8'));
const f = twinFrame(meta.bounds);

/* ---- the frame ---------------------------------------------------------- */
const cx = f.cx;
const cz = f.cz;
const centre = toEnu(f, { x: cx, z: cz, yaw: Math.PI / 2 });
check("the block's centre is the console map's centre, facing east is ENU yaw 0", Math.abs(centre.x) < 1e-6 && Math.abs(centre.y) < 1e-6 && Math.abs(centre.yaw) < 1e-6);
const east = toEnu(f, { x: meta.bounds.maxX, z: cz, yaw: 0 });
const north = toEnu(f, { x: cx, z: meta.bounds.minZ, yaw: Math.PI });
check('the block edges land on the AO edges (half of 2909.75 m)', Math.abs(east.x - 1454.875) < 0.01 && Math.abs(north.y - 1454.875) < 0.01, `${east.x} / ${north.y}`);
check('facing south is ENU -pi/2, facing north +pi/2', Math.abs(east.yaw + Math.PI / 2) < 1e-4 && Math.abs(north.yaw - Math.PI / 2) < 1e-4);
const back = fromEnu(f, toEnu(f, { x: 500, z: 20 }));
check('ENU converts back to the field exactly', Math.abs(back.x - 500) < 1e-3 && Math.abs(back.z - 20) < 1e-3);

/* ---- the relay, against the console's own adapter ------------------------ */
const haveTwin = await access(`${TWIN}/gateway/adapters/mujoco-adapter.ts`).then(() => true, () => false);
const WS_PORT = 18791;
const TCP_PORT = 19092;
const bridge = spawn(process.execPath, ['tools/twin-bridge.mjs', '--ws', String(WS_PORT), '--tcp', String(TCP_PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => bridge.stdout.once('data', r));
const page = new WebSocket(`ws://127.0.0.1:${WS_PORT}/twin`);
await new Promise((r, j) => {
  page.once('open', r);
  page.once('error', j);
});
const fromConsole = [];
page.on('message', (d) => fromConsole.push(JSON.parse(String(d))));
const pose = (x, z, yaw, speed = 1.2) => toEnu(f, { x, y: 10, z, yaw, speed });
let sending = true;
const feed = (async () => {
  let t = 0;
  while (sending) {
    page.send(JSON.stringify({ t: 'poses', simTime: t, robots: { 'WEBXR-OP': pose(cx + 10, cz, Math.PI / 2), 'PATROL-Q1': pose(cx, cz - 20, 0) } }));
    t += 0.1;
    await sleep(100);
  }
})();

if (haveTwin) {
  const { MujocoSimulationAdapter } = await import(pathToFileURL(`${TWIN}/gateway/adapters/mujoco-adapter.ts`).href);
  const { simPoseToScene } = await import(pathToFileURL(`${TWIN}/app/robot-control/gatewayContract.ts`).href).catch(() => ({}));
  const poses = {};
  let clock = null;
  let status = null;
  const adapter = new MujocoSimulationAdapter({ host: '127.0.0.1', port: TCP_PORT, robots: [], engine: 'isaac-sim' });
  adapter.start({
    onPose: (id, s) => (poses[id] = s),
    onClock: (t) => (clock = t),
    onCamera: () => {},
    onTopic: () => {},
    onStatus: (ok, d) => (status = { ok, d }),
  });
  await sleep(800);
  const op = poses['WEBXR-OP'];
  check("the console's gateway adapter connects to the relay", !!status?.ok, status?.d);
  check('...and decodes the operator and the patrol robot with the clock', !!op && !!poses['PATROL-Q1'] && clock > 0, Object.keys(poses).join(' '));
  check('the decoded pose is the converted field pose', op && Math.abs(op.xMeters - 10 * f.scale) < 0.01 && Math.abs(op.yMeters) < 0.01 && Math.abs(op.yawRad) < 1e-4 && Math.abs(op.linearMps - 1.2 * f.scale) < 0.01, op ? `${op.xMeters.toFixed(1)} m E, ${op.linearMps.toFixed(1)} m/s` : 'none');
  if (simPoseToScene) {
    const sc = simPoseToScene(op, { anchorX: 0, anchorZ: 0, metersPerSceneUnit: 8, originEastMeters: 0, originNorthMeters: 0, headingOffsetRad: 0 });
    const q = simPoseToScene(poses['PATROL-Q1'], { anchorX: 0, anchorZ: 0, metersPerSceneUnit: 8, originEastMeters: 0, originNorthMeters: 0, headingOffsetRad: 0 });
    // 20 m north of centre in the block is 20*S m north in the AO: scene z negative (south-positive axis).
    check("the console places them where the field has them (its own simPoseToScene)", Math.abs(sc.x - (10 * f.scale) / 8) < 0.01 && Math.abs(q.z + (20 * f.scaleNorth) / 8) < 0.01, `op x ${sc.x.toFixed(1)} u, robot z ${q.z.toFixed(1)} u`);
  }
  adapter.sendVelocity({ robotId: 'WEBXR-OP', handle: 'op' }, 0.5, 0.1);
  adapter.sendMode({ robotId: 'PATROL-Q1', handle: 'q' }, 'HOLD');
  await sleep(300);
  check("the console's commands reach the page", fromConsole.some((m) => m.type === 'cmd' && m.robot === 'WEBXR-OP') && fromConsole.some((m) => m.type === 'mode' && m.mode === 'HOLD'), fromConsole.map((m) => m.type).join(','));
  sending = false;
  await feed;
  const lastSeen = JSON.stringify(poses);
  await sleep(1800);
  check('a page gone quiet is not reported as live', JSON.stringify(poses) === lastSeen);
  adapter.stop();
} else {
  console.log('  (twin repository not found: console-side checks skipped)');
  sending = false;
  await feed;
}
page.close();
bridge.kill();

const failed = results.filter((r) => !r).length;
console.log(failed ? `\ntwin smoke: ${failed} FAILURES` : '\nall twin smoke tests passed');
process.exit(failed ? 1 : 0);
