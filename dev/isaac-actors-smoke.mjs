/**
 * The field's moving actors on the Isaac Sim stage: record them twice from
 * the headless field (`tools/actor-tracks.mjs`), check the two runs are the
 * same run (and the same batch viewpoints), export the stage with them and
 * their rig cameras, and -- when a Python has `pxr`
 * (WEBXR_USD_PYTHON or `python`) -- open it with OpenUSD and check every
 * actor against its recording (`dev/isaac_check.py`).
 *
 *   node dev/isaac-actors-smoke.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};
const root = await mkdtemp(path.join(tmpdir(), 'webxr-isaac-actors-'));
const runs = [];
for (const k of [0, 1]) {
  const out = path.join(root, `actors-${k}`);
  // One after the other: page smokes share Vite and must not overlap.
  const r = spawnSync(process.execPath, ['tools/actor-tracks.mjs', '--out', out, '--seconds', '90'], { encoding: 'utf8' });
  for (const line of (r.stdout || '').split('\n')) if (/\[smoke\] (ok|FAIL)/.test(line)) console.log('  [page] ' + line.replace(/^.*\[smoke\] /, ''));
  check(`the field records its actors (run ${k + 1})`, r.status === 0, r.status === 0 ? '' : (r.stderr || r.stdout).slice(-400));
  if (r.status !== 0) process.exit(1);
  runs.push({ out, text: await readFile(path.join(out, 'tracks.json'), 'utf8'), views: await readFile(path.join(out, 'viewpoints.json'), 'utf8') });
}
const rec = JSON.parse(runs[0].text);
check('the same ticks give the same run, right-of-way included -- and the same viewpoints', runs[0].text === runs[1].text && runs[0].views === runs[1].views, `${rec.actors.length} actors, ${rec.deconflict.length} right-of-way events`);

// Bodies face where they go: heading against the direction of travel (from
// the samples either side), while giving way (YIELD to RESUME + 3 s) and
// otherwise. Backing up straight is facing the way of travel too.
{
  const windows = {};
  const open = {};
  for (const e of rec.deconflict) {
    if (e.kind === 'YIELD') open[e.actor] = e.t;
    if (e.kind === 'RESUME' && open[e.actor] != null) ((windows[e.actor] ||= []).push([open[e.actor], e.t + 3]), delete open[e.actor]);
  }
  for (const [k, v] of Object.entries(open)) (windows[k] ||= []).push([v, Infinity]);
  const tally = { yield: [0, 0], other: [0, 0] };
  for (const a of rec.actors) {
    const s = a.samples;
    for (let i = 1; i < s.length - 1; i++) {
      const dx = s[i + 1][1] - s[i - 1][1];
      const dz = s[i + 1][2] - s[i - 1][2];
      if (Math.hypot(dx, dz) < 0.15) continue;
      let d = Math.abs(((((Math.atan2(dx, dz) - s[i][3]) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      d = Math.min(d, Math.PI - d);
      const t = (windows[a.id] || []).some(([p, q]) => s[i][0] >= p && s[i][0] <= q) ? tally.yield : tally.other;
      t[1]++;
      if (d > 0.24) t[0]++;
    }
  }
  const pct = ([b, n]) => (n ? (100 * b) / n : 0);
  const bad = rec.actors.flatMap((a) => a.samples.filter((s) => !s.every(Number.isFinite)).map((s) => `${a.id}@${s[0]}`));
  check('every recorded pose is finite', !bad.length, bad.slice(0, 3).join(' '));
  // Before bodies turned to where they went: 54 % while giving way, 3.0 % otherwise.
  check('giving way, a body turns to where it steps instead of sliding sideways', tally.yield[1] > 50 && pct(tally.yield) < 30, `${pct(tally.yield).toFixed(0)} % of ${tally.yield[1]} moving samples >14° off`);
  check('...and on its way it faces along its path as before', pct(tally.other) < 4, `${pct(tally.other).toFixed(1)} % of ${tally.other[1]}`);
}

const stage = path.join(root, 'stage');
const ex = spawnSync(process.execPath, ['tools/export-isaac.mjs', '--out', stage, '--step', '4', '--actors', runs[0].out], { encoding: 'utf8' });
check('the stage is written with the actors', ex.status === 0 && /5 actors|\d+ actors over/.test(ex.stdout), (ex.stdout || ex.stderr).trim().split('\n').at(-1));
const man = JSON.parse(await readFile(path.join(stage, 'manifest.json'), 'utf8'));
check('...on a clock as long as the run', man.actors?.endTimeCode === Math.round(rec.durationS * rec.hz), `${man.actors?.endTimeCode} codes @ ${man.actors?.hz} Hz`);

const candidates = [process.env.WEBXR_USD_PYTHON, 'python', 'python3'].filter(Boolean);
const usdPy = candidates.find((p) => spawnSync(p, ['-c', 'import pxr']).status === 0);
if (usdPy) {
  const r = spawnSync(usdPy, ['dev/isaac_check.py', stage, 'public/site/yangpyeong', runs[0].out], { encoding: 'utf8', maxBuffer: 64 << 20 });
  let rep = null;
  try {
    rep = JSON.parse(r.stdout.trim().split('\n').at(-1));
  } catch {}
  if (!rep) check('OpenUSD opens and checks the stage', false, (r.stderr || r.stdout).slice(-600));
  // The ground checks are the plain smoke's; here the actors and the whole stage's health.
  else for (const c of rep.checks.filter((c) => /actor|clock|kinematic|rolls|vehicle|label|composition|validators|camera|field of view|rig|UAV/.test(c.name))) check(`[usd] ${c.name}`, c.ok, c.detail.length < 140 ? c.detail : '');
  // The Replicator script's pure half against what WebXR writes.
  const y = spawnSync(usdPy, ['dev/isaac_synth_check.py', stage, runs[0].out], { encoding: 'utf8' });
  let ys = null;
  try {
    ys = JSON.parse(y.stdout.trim().split('\n').at(-1));
  } catch {}
  if (!ys) check('the Replicator helpers check out', false, (y.stderr || y.stdout).slice(-600));
  else for (const c of ys.checks) check(`[replicator] ${c.name}`, c.ok, c.detail.length < 140 ? c.detail : '');
} else console.log('  (no python with pxr -- pip install usd-core, or set WEBXR_USD_PYTHON: OpenUSD checks skipped)');

await rm(root, { recursive: true, force: true });
const failed = results.filter((r) => !r).length;
console.log(failed ? `\nisaac actors smoke: ${failed} FAILURES` : '\nall isaac actors smoke tests passed');
process.exit(failed ? 1 : 0);
