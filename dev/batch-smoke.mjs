/**
 * `npm run synth:batch` end to end, at its smallest: one condition, one
 * view, two rigs, into a temp directory -- the driver, the page script, the
 * console stream and the dataset writer all have to agree for this to pass.
 *
 *   node dev/batch-smoke.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};

const out = await mkdtemp(path.join(tmpdir(), 'synth-batch-'));
const r = spawnSync(process.execPath, ['tools/synth-batch.mjs', '--out', out, '--presets', 'snow', '--dates', '2026-01-15', '--times', '12:00', '--max-views', '1', '--rigs', 'eye,uav', '--size', '160x100'], { encoding: 'utf8', timeout: 600000 });
check('the batch runs to completion', r.status === 0, r.status ? (r.stdout + r.stderr).split('\n').slice(-4).join(' | ') : /wrote (\S+)/.exec(r.stdout)?.[1]);
if (r.status === 0) {
  const info = JSON.parse(await readFile(path.join(out, 'meta', 'info.json'), 'utf8'));
  const rows = (await readFile(path.join(out, 'meta', 'samples.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  check('every planned sample is written and indexed', info.samples === 2 && info.expected === 2 && rows.length === 2 && rows.every((x) => x.condition.preset === 'snow' && x.view === 'bay01'));
  const files = rows.flatMap((x) => Object.values(x.files));
  const sizes = await Promise.all(files.map((f) => stat(path.join(out, f)).then((s) => s.size, () => 0)));
  check('every channel file exists', files.length === 12 && sizes.every((s) => s > 0), `${files.length} files`);
  const npyHead = (buf) => buf.subarray(10, 10 + buf.readUInt16LE(8)).toString('latin1');
  const cls = await readFile(path.join(out, rows[0].files.class));
  check('arrays are numpy with the sample shape', cls.subarray(0, 6).toString('latin1') === '\x93NUMPY' && /\(100, 160\)/.test(npyHead(cls)));
  check('a January snow batch is labelled as snow', (rows[0].histogram.snow || 0) > 0 && rows[0].condition.precip === 'snow');
  check('the UAV sample is the overhead one', rows.some((x) => x.rig === 'uav' && x.camera.position[1] > 25));
  const coco = JSON.parse(await readFile(path.join(out, 'meta', 'detections_coco.json'), 'utf8'));
  const anns = coco.annotations;
  check("the actors' boxes are written as COCO, one image per sample", coco.images.length === rows.length && rows.every((x) => Array.isArray(x.detections)) && anns.length === rows.reduce((n, x) => n + x.detections.length, 0) && anns.every((a) => a.bbox.length === 4 && a.cuboid?.size.length === 3 && coco.categories.some((c) => c.id === a.category_id)), `${anns.length} boxes over ${coco.images.length} images`);
}
await rm(out, { recursive: true, force: true });

const failed = results.filter((x) => !x).length;
console.log(failed ? `\nbatch smoke: ${failed} FAILURES` : '\nall batch smoke tests passed');
process.exit(failed ? 1 : 0);
