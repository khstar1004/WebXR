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
