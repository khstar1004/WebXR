#!/usr/bin/env node
/**
 * Record the 양평 field's moving actors for the Isaac Sim stage.
 *
 *   npm run actors:tracks -- [--out dist/isaac/actors] [--seconds 120] [--hz 10]
 *   npm run export:isaac -- --actors dist/isaac/actors
 *
 * Runs the field headless (`dev/page-smoke.mjs` + `dev/actor-tracks.js`),
 * steps a fresh ActorSystem from t = 0 and writes
 *
 *   tracks.json        per actor: id, kind, class, [t, x, z, yaw, pitch, holding]
 *                      in mapled metres and WebXR heading, plus the
 *                      right-of-way events of the run
 *   models/<kind>.glb  the procedural mesh of each kind, at rest
 *   viewpoints.json    the synthetic batch's viewpoints (--views, --seed as
 *                      synth:batch) with each body rig's camera there
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const OUT = path.resolve(arg('--out', 'dist/isaac/actors'));
const SECONDS = Number(arg('--seconds', 120));
const HZ = Number(arg('--hz', 10));
const VIEWS = Number(arg('--views', 4));
const SEED = Number(arg('--seed', 7));

await rm(OUT, { recursive: true, force: true });
await mkdir(path.join(OUT, 'models'), { recursive: true });

const child = spawn(process.execPath, ['dev/page-smoke.mjs', 'dev/actor-tracks.js'], {
  env: {
    ...process.env,
    // No trees drawn (the actors do not need them), no party relay.
    SMOKE_QUERY: `site=yangpyeong&real=0&veg=0&party=0&tracks=${SECONDS},${HZ}&views=${VIEWS},${SEED}`,
    SMOKE_BUDGET_MS: process.env.SMOKE_BUDGET_MS || '300000',
    SMOKE_PORT: process.env.SMOKE_PORT || '5196',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});

const parts = new Map();
const written = [];
let buf = '';
let done = false;
let pending = Promise.resolve();
child.stdout.on('data', (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    const m = /\[smoke\] (tracks|views|model:\w+) (\d+)\/(\d+) (\S+)/.exec(line);
    if (m) {
      const [, kind, k, n, chunk] = m;
      let p = parts.get(kind);
      if (!p) parts.set(kind, (p = []));
      p[Number(k)] = decodeURIComponent(escape(Buffer.from(chunk, 'base64').toString('latin1')));
      if (p.filter((x) => x !== undefined).length === Number(n)) {
        const text = p.join('');
        parts.delete(kind);
        const json = kind === 'tracks' || kind === 'views';
        const file = json ? `${kind === 'views' ? 'viewpoints' : kind}.json` : `models/${kind.slice(6)}.glb`;
        const data = json ? JSON.stringify(JSON.parse(text), null, 1) : Buffer.from(text, 'base64');
        pending = pending.then(() => writeFile(path.join(OUT, file), data)).then(() => written.push(file));
      }
    } else if (/\[smoke\] (ok|FAIL|done)/.test(line)) {
      console.log(line.trim());
      if (/done: 1\/1/.test(line)) done = true;
    }
  }
});
const code = await new Promise((r) => child.on('close', r));
await pending;
console.log(`actors:tracks -> ${OUT}: ${written.sort().join(', ') || 'nothing'}`);
process.exit(code === 0 && done && written.includes('tracks.json') ? 0 : 1);
