#!/usr/bin/env node
/**
 * Check a WebXR synthetic batch against the same twin rendered another way.
 *
 *   npm run synth:compare -- --batch dataset-synthetic [--stage dist/isaac/yangpyeong]
 *                            [--out <batch>/compare-usd] [--blender <blender.exe>]
 *
 * Every batch sample is a viewpoint and a rig the Isaac stage also has a
 * camera for (`npm run actors:tracks` records them, `npm run export:isaac --
 * --actors dist/isaac/actors --width W --height H` writes them at the batch's
 * size). Blender renders the stage's class and view-depth maps from those
 * cameras (`tools/blender/usd_labels.py`), and this compares them with the
 * batch's own `class.npy` / `depth_cm.npy`:
 *
 *   agree       pixel agreement of the class maps
 *   near        the same, within 30 m of the camera (where a missing tree is a
 *               defect, not a level of detail -- WebXR draws far trees with
 *               lighter models past 30 m)
 *   IoU         per class
 *   depth       median and 90th-percentile relative error where both agree
 *
 * Left out, because they cannot agree: what the twin does not have (station
 * equipment, task objects, the replay humanoid, the operator's hands, the
 * backdrop outside the block), and the moving actors, which the batch caught
 * wherever they were. Snow, ice and mud count as either ground class.
 *
 * A sample is flagged when `near` < 0.85 or `agree` < 0.8. That is the
 * signature of the defect this was built after: a jump-cut capture that drew
 * the wood of the previous viewpoint (rnd008: near 0.66-0.70 before the fix, 0.999 after).
 * Writes `report.json` and a side-by-side class picture per flagged sample.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { readNpy } from './npy.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BATCH = path.resolve(arg('--batch', 'dataset-synthetic'));
const STAGE = path.resolve(arg('--stage', 'dist/isaac/yangpyeong'));
const OUT = path.resolve(arg('--out', path.join(BATCH, 'compare-usd')));
const BLENDER = arg('--blender', process.env.BLENDER || ['C:/Program Files/Blender Foundation/Blender 5.2/blender.exe', 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe', '/usr/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender'].find(existsSync));
const NEAR_M = 30;
const FLAG = { near: 0.85, agree: 0.8 };

const CLASSES = JSON.parse(await readFile(path.join(BATCH, 'meta', 'classes.json'), 'utf8'));
const NAME = Object.fromEntries(CLASSES.map((c) => [c.id, c.name]));
const SKIP_WEBXR = new Set([7, 8, 9, 10, 11, 16, 17, 18]);
const SKIP_USD = new Set([16, 17, 18]);
const GROUNDISH = new Set([13, 14, 15]); // mud, snow, ice: either ground class
const COLOR = { 0: [0, 0, 0], 1: [140, 109, 70], 2: [128, 128, 128], 3: [46, 139, 58], 4: [154, 205, 50], 5: [107, 100, 89], 6: [210, 105, 30], 7: [70, 130, 180], 11: [61, 74, 47], 12: [255, 69, 0], 13: [90, 70, 50], 14: [232, 237, 242], 15: [159, 211, 230], 16: [255, 20, 147], 17: [138, 43, 226], 18: [0, 206, 209] };

const rows = (await readFile(path.join(BATCH, 'meta', 'samples.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
if (!rows.length) throw new Error(`no samples in ${BATCH}`);
const W = rows[0].width;
const H = rows[0].height;
const man = JSON.parse(await readFile(path.join(STAGE, 'manifest.json'), 'utf8'));
if (!man.cameras) throw new Error(`the stage has no cameras: npm run actors:tracks, then npm run export:isaac -- --actors dist/isaac/actors --width ${W} --height ${H}`);
if (man.cameras.width !== W || man.cameras.height !== H) throw new Error(`stage cameras are ${man.cameras.width}x${man.cameras.height}, the batch is ${W}x${H}: re-export with --width ${W} --height ${H}`);
if (!BLENDER) throw new Error('no Blender found; pass --blender <path> or set BLENDER');

const cams = [...new Set(rows.map((r) => `${r.view}_${r.rig}`.replace(/-/g, '_')))];
await mkdir(OUT, { recursive: true });
const ref = path.join(OUT, 'usd');
console.log(`synth:compare  ${rows.length} samples, ${cams.length} cameras, ${W}x${H}, Blender ${path.basename(path.dirname(BLENDER))}`);
const r = spawnSync(BLENDER, ['-b', '--factory-startup', '-P', 'tools/blender/usd_labels.py', '--', path.join(STAGE, man.stage), ref, String(W), String(H), '0', ...cams], { encoding: 'utf8', maxBuffer: 64 << 20 });
const rendered = new Set((r.stdout.match(/\[usd-labels\] (\S+)$/gm) || []).map((l) => l.split(' ')[1]));
if (r.status !== 0 || !rendered.size) throw new Error(`Blender failed:\n${(r.stderr || r.stdout).slice(-1500)}`);

const load = async (p) => readNpy(await readFile(p)).data;
const report = [];
for (const s of rows) {
  const cam = `${s.view}_${s.rig}`.replace(/-/g, '_');
  if (!rendered.has(cam)) {
    report.push({ id: s.id, view: s.view, rig: s.rig, skipped: 'no such camera on the stage' });
    continue;
  }
  const wc = await load(path.join(BATCH, s.files.class));
  const wd = await load(path.join(BATCH, s.files.depth_cm));
  const uc = await load(path.join(ref, `${cam}_class.npy`));
  const ud = await load(path.join(ref, `${cam}_depth_cm.npy`));
  let n = 0;
  let same = 0;
  let nn = 0;
  let nsame = 0;
  const inter = {};
  const union = {};
  const rel = [];
  for (let i = 0; i < wc.length; i++) {
    const a = wc[i];
    const b = uc[i];
    if (SKIP_WEBXR.has(a) || SKIP_USD.has(b)) continue;
    const ok = a === b || (GROUNDISH.has(a) && (b === 1 || b === 2));
    n++;
    if (ok) same++;
    if (wd[i] && wd[i] < NEAR_M * 100) {
      nn++;
      if (ok) nsame++;
    }
    const ka = GROUNDISH.has(a) ? b : a;
    union[ka] = (union[ka] || 0) + 1;
    if (b !== ka) union[b] = (union[b] || 0) + 1;
    if (ok) inter[ka] = (inter[ka] || 0) + 1;
    if (ok && wd[i] && ud[i]) rel.push(Math.abs(wd[i] - ud[i]) / ud[i]);
  }
  rel.sort((p, q) => p - q);
  const q = (f) => (rel.length ? Math.round(rel[Math.min(rel.length - 1, Math.floor(f * rel.length))] * 1e4) / 1e4 : null);
  const iou = Object.fromEntries(Object.keys(union).filter((k) => union[k] > 50).map((k) => [NAME[k] ?? k, Math.round(((inter[k] || 0) / union[k]) * 1000) / 1000]));
  const row = { id: s.id, condition: s.condition, view: s.view, rig: s.rig, pixels: n, agree: n ? Math.round((same / n) * 1000) / 1000 : null, near: nn > 200 ? Math.round((nsame / nn) * 1000) / 1000 : null, iou, depth_rel_median: q(0.5), depth_rel_p90: q(0.9) };
  row.flag = (row.near != null && row.near < FLAG.near) || (row.agree != null && row.agree < FLAG.agree);
  if (row.flag) {
    // WebXR | stage, side by side.
    const img = Buffer.alloc(W * 2 * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        img.set(COLOR[wc[i]] || [255, 255, 255], (y * W * 2 + x) * 3);
        img.set(COLOR[uc[i]] || [255, 255, 255], (y * W * 2 + W + x) * 3);
      }
    }
    row.picture = `${cam}_${s.id}.png`;
    await sharp(img, { raw: { width: W * 2, height: H, channels: 3 } }).png().toFile(path.join(OUT, row.picture));
  }
  report.push(row);
}

const done = report.filter((x) => !x.skipped);
const mean = (k) => Math.round((done.reduce((a, x) => a + (x[k] ?? 0), 0) / Math.max(1, done.filter((x) => x[k] != null).length)) * 1000) / 1000;
const summary = { batch: BATCH, stage: STAGE, samples: done.length, skipped: report.length - done.length, flagged: done.filter((x) => x.flag).length, mean_agree: mean('agree'), mean_near: mean('near'), thresholds: FLAG, near_m: NEAR_M };
await writeFile(path.join(OUT, 'report.json'), JSON.stringify({ summary, samples: report }, null, 1));
for (const x of done) console.log(`  ${x.flag ? 'FLAG' : 'ok  '} ${x.view.padEnd(7)} ${x.rig.padEnd(9)} agree ${x.agree?.toFixed(3)}  near ${x.near?.toFixed(3) ?? '  -  '}  depth ${x.depth_rel_median != null ? (x.depth_rel_median * 100).toFixed(1) + ' %' : '-'}  tree ${x.iou.tree ?? '-'}`);
console.log(`\n${summary.samples} compared, ${summary.flagged} flagged, mean agree ${summary.mean_agree}, near ${summary.mean_near}  ->  ${path.join(OUT, 'report.json')}`);
process.exit(0);
