/**
 * The Isaac Sim export, end to end: write the stage from the baked package,
 * check what can be checked in Node, then open it with OpenUSD itself
 * (`dev/isaac_check.py`) when a Python with `pxr` is around -- set
 * WEBXR_USD_PYTHON to one (pip install usd-core), else `python` is tried
 * and the USD checks skip if it has no `pxr`.
 *
 *   node dev/isaac-smoke.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { twinFrame, toEnu } from '../src/net/twinFrame.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};

const SITE = 'public/site/yangpyeong';
const out = await mkdtemp(path.join(tmpdir(), 'webxr-isaac-'));
const t0 = Date.now();
const ex = spawnSync(process.execPath, ['tools/export-isaac.mjs', '--out', out], { encoding: 'utf8' });
check('the exporter writes the stage', ex.status === 0, ex.status === 0 ? `${((Date.now() - t0) / 1000).toFixed(1)} s` : (ex.stderr || ex.stdout).slice(-400));
if (ex.status !== 0) process.exit(1);

const meta = JSON.parse(await readFile(`${SITE}/terrain.json`, 'utf8'));
const man = JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8'));
const usda = await readFile(path.join(out, 'yangpyeong.usda'), 'utf8');
const g = meta.grid;
check('the whole 513² grid becomes ground, road-edge cells quartered by nearest node', man.ground.terrain.faces + man.ground.road.faces === (g - 1) ** 2 + 3 * man.grid.roadEdgeCellsSplit && man.grid.roadEdgeCellsSplit > 1000 && man.ground.road.faces > 7000, `${man.ground.road.faces} road quads, ${man.grid.roadEdgeCellsSplit} edge cells split`);
check('the stage is Z-up metres', /upAxis = "Z"/.test(usda) && /metersPerUnit = 1\n/.test(usda));
// The bake already leaves out their rows; nothing of them may come back here.
const unrecorded = /k9_thunder|km900|mannequin/i;
const written = (await readdir(path.join(out, 'models'))).filter((n) => unrecorded.test(n));
check('the three models with unrecorded provenance stay out', !written.length && !unrecorded.test(usda), written.join(', '));
check("the wood is all there: every tree row, plus the artist's trunks the scatter missed", (man.instancers.tree_leafyA?.instances ?? 0) + (man.instancers.tree_leafyB?.instances ?? 0) + (man.instancers.tree_leafyC?.instances ?? 0) + (man.instancers.tree_canopyBroad?.instances ?? 0) >= meta.scatter.rows.filter((r) => /^tree/.test(meta.scatter.models[r[0]].id)).length);
check('no texture is left as WebP (Isaac will not load it)', !/\.webp@/.test(usda));
const ortho = await stat(path.join(out, 'textures/ortho.jpg')).catch(() => null);
check('the orthophoto ships as JPEG', !!ortho && ortho.size > 500_000, ortho ? `${(ortho.size / 1e6).toFixed(1)} MB` : 'missing');
const f = twinFrame(meta.bounds);
check("the console's frame is recorded with the stage", Math.abs(man.frame.scale - f.scale) < 1e-12 && Math.abs(man.frame.scaleNorth - f.scaleNorth) < 1e-12, man.frame.scale.toFixed(4));

// Python: the frame helper (plain), then the stage (pxr).
const candidates = [process.env.WEBXR_USD_PYTHON, 'python', 'python3'].filter(Boolean);
const run = (py, args, input) => spawnSync(py, args, { encoding: 'utf8', input, maxBuffer: 64 << 20 });
const anyPy = candidates.find((p) => run(p, ['-c', 'print(1)']).status === 0);
if (anyPy) {
  // Points walked in the field, through the Isaac-side helper vs. TwinLink's own conversion.
  const pts = [
    [f.cx + 10, 12.5, f.cz, Math.PI / 2],
    [500, 9.1, 20, 0.3],
    [meta.bounds.minX + 1, 8, meta.bounds.minZ + 1, -2.4],
  ];
  const stagePts = pts.map(([x, y, z, yaw]) => [x - f.cx, -(z - f.cz), y, Math.atan2(-Math.cos(yaw), Math.sin(yaw))]);
  const code = `import json,sys; sys.path.insert(0,'tools/isaac'); from yangpyeong_frame import to_console
fr=json.load(open(sys.argv[1]))['frame']; print(json.dumps([to_console(fr,*p) for p in json.loads(sys.stdin.read())]))`;
  const r = run(anyPy, ['-c', code, path.join(out, 'manifest.json')], JSON.stringify(stagePts));
  const got = r.status === 0 ? JSON.parse(r.stdout) : null;
  const want = pts.map(([x, y, z, yaw]) => toEnu(f, { x, y, z, yaw }));
  const err = got ? Math.max(...got.map((g2, i) => Math.max(Math.abs(g2[0] - want[i].x), Math.abs(g2[1] - want[i].y), Math.abs(g2[2] - want[i].z), Math.abs(g2[3] - want[i].yaw)))) : Infinity;
  check("a stage pose, through the Isaac-side helper, is what TwinLink sends the console", err < 0.002, got ? `max ${err.toExponential(1)}` : r.stderr.slice(-300));
} else console.log('  (no python: frame-helper check skipped)');

const usdPy = candidates.find((p) => run(p, ['-c', 'import pxr']).status === 0);
if (usdPy) {
  const r = run(usdPy, ['dev/isaac_check.py', out, SITE]);
  let rep = null;
  try {
    rep = JSON.parse(r.stdout.trim().split('\n').at(-1));
  } catch {}
  if (!rep) check('OpenUSD opens and checks the stage', false, (r.stderr || r.stdout).slice(-600));
  else for (const c of rep.checks) check(`[usd] ${c.name}`, c.ok, c.ok ? (c.detail.length < 90 ? c.detail : '') : c.detail);
  const noise = (r.stderr || '').split('\n').filter((l) => /Warning|Error/.test(l));
  check('[usd] OpenUSD prints no warnings opening it', !noise.length, noise.slice(0, 2).join(' | ').slice(0, 300));
} else console.log('  (no python with pxr -- pip install usd-core, or set WEBXR_USD_PYTHON: OpenUSD checks skipped)');

await rm(out, { recursive: true, force: true });
const failed = results.filter((r) => !r).length;
console.log(failed ? `\nisaac smoke: ${failed} FAILURES` : '\nall isaac smoke tests passed');
process.exit(failed ? 1 : 0);
