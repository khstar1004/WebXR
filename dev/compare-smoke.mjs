/**
 * `npm run synth:compare` end to end: record the batch viewpoints' cameras,
 * export the stage as the WebXR field draws it, take a small WebXR batch at
 * the same viewpoints, and check it against Blender's render of the stage.
 * Skips without Blender (set BLENDER to one).
 *
 *   node dev/compare-smoke.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BLENDER = process.env.BLENDER || ['C:/Program Files/Blender Foundation/Blender 5.2/blender.exe', 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe', '/usr/bin/blender'].find(existsSync);
if (!BLENDER) {
  console.log('  (no Blender: synth:compare skipped)');
  process.exit(0);
}
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};
const root = await mkdtemp(path.join(tmpdir(), 'webxr-compare-'));
const run = (args, what) => {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, BLENDER } });
  check(what, r.status === 0, r.status === 0 ? '' : (r.stderr || r.stdout).slice(-500));
  if (r.status !== 0) process.exit(1);
  return r.stdout;
};
// One random viewpoint after the eight bays: the batch's rnd008, a long jump from bay08.
run(['tools/actor-tracks.mjs', '--out', path.join(root, 'actors'), '--seconds', '10', '--views', '1'], 'the viewpoint cameras are recorded');
run(['tools/export-isaac.mjs', '--out', path.join(root, 'stage'), '--actors', path.join(root, 'actors'), '--width', '320', '--height', '200', '--as-webxr'], 'the stage is exported as the WebXR field draws it');
run(['tools/synth-batch.mjs', '--out', path.join(root, 'batch'), '--presets', 'clear', '--dates', '2026-07-15', '--times', '12:00', '--views', '1', '--rigs', 'eye', '--size', '320x200'], 'a WebXR batch is taken at the same viewpoints');
run(['tools/compare-usd.mjs', '--batch', path.join(root, 'batch'), '--stage', path.join(root, 'stage')], 'Blender renders the stage and the two are compared');
const { summary, samples } = JSON.parse(await readFile(path.join(root, 'batch', 'compare-usd', 'report.json'), 'utf8'));
check('every batch sample has a stage camera', summary.samples === 9 && summary.skipped === 0, `${summary.samples} compared`);
check('the batch agrees with the stage: no sample flagged', summary.flagged === 0, samples.filter((s) => s.flag).map((s) => `${s.view} near ${s.near}`).join(', '));
check('class maps agree, closely within 30 m', summary.mean_agree > 0.9 && summary.mean_near > 0.95, `agree ${summary.mean_agree}, near ${summary.mean_near}`);
const far = samples.find((s) => s.view === 'rnd008');
check('the long jump to rnd008 has its near wood (the defect this tool was built after)', far && far.near > 0.95 && far.iou.tree > 0.5, far ? `near ${far.near}, tree IoU ${far.iou.tree}` : 'no rnd008');
check('view depth agrees where the classes do', samples.every((s) => s.depth_rel_median != null && s.depth_rel_median < 0.02), `worst median ${Math.max(...samples.map((s) => s.depth_rel_median ?? 1))}`);
await rm(root, { recursive: true, force: true });
const failed = results.filter((r) => !r).length;
console.log(failed ? `\ncompare smoke: ${failed} FAILURES` : '\nall compare smoke tests passed');
process.exit(failed ? 1 : 0);
