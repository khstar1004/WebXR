#!/usr/bin/env node
/**
 * Synthetic perception data in bulk, off the 양평 twin.
 *
 *   npm run synth:batch -- [--out dir] [--presets clear,rain,fog,snow,night]
 *        [--dates 2026-01-15,2026-07-15] [--times 07:00,12:00,18:30]
 *        [--views 4] [--max-views N] [--rigs eye,quadruped,uav] [--size 320x200] [--seed 7]
 *        [--detail full|lod]
 *
 * Runs the field headless (`dev/page-smoke.mjs` + `dev/synth-batch.js`),
 * walks every (preset x date x time) condition and every viewpoint -- the
 * eight bays facing their benches, then `--views` seeded walkable points --
 * and writes one sample per rig:
 *
 *   <out>/samples/<cond>/<view>_<rig>_{rgb.png, depth_cm.npy, depth_noisy_cm.npy,
 *                                      thermal_ck.npy, class.npy, instance.npy}
 *   <out>/meta/samples.jsonl    one row per sample: condition, view, rig,
 *                               intrinsics, pose, histograms, thermal stats, files
 *   <out>/meta/classes.json     the fixed class table
 *   <out>/meta/detections_coco.json  the actors' boxes as COCO annotations
 *   <out>/meta/info.json        the plan, counts per condition and class totals
 *
 * The same plan and seed give the same viewpoints; sensor noise is seeded
 * per sample and recorded.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { npy, u16FromB64 } from './npy.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const list = (k, d) => arg(k, d).split(',').map((s) => s.trim()).filter(Boolean);
const OUT = arg('--out', 'dataset-synthetic');
const [w, h] = arg('--size', '320x200').split('x').map(Number);
const plan = {
  presets: list('--presets', 'clear,rain,snow'),
  dates: list('--dates', '2026-01-15,2026-07-15'),
  times: list('--times', '07:30,12:00'),
  views: Number(arg('--views', '4')),
  maxViews: arg('--max-views') ? Number(arg('--max-views')) : undefined,
  rigs: list('--rigs', 'eye'),
  size: [w, h],
  seed: Number(arg('--seed', '7')),
  // 'lod' (default): as the view draws it; 'full': every tree detailed and none culled, about twice as slow for a small gain (synth:compare tree IoU 0.880 -> 0.891).
  detail: arg('--detail', 'lod'),
};
const perCond = (plan.maxViews ?? 8 + plan.views) * plan.rigs.length;
const expected = plan.presets.length * plan.dates.length * plan.times.length * perCond;
console.log(`synth:batch -> ${OUT}: ${plan.presets.length} presets x ${plan.dates.length} dates x ${plan.times.length} times x ${perCond} views*rigs = ${expected} samples`);

await rm(OUT, { recursive: true, force: true });
await mkdir(path.join(OUT, 'meta'), { recursive: true });

const batch = Buffer.from(JSON.stringify(plan)).toString('base64');
const child = spawn(process.execPath, ['dev/page-smoke.mjs', 'dev/synth-batch.js'], {
  env: {
    ...process.env,
    SMOKE_QUERY: `site=yangpyeong&real=1&veg=1&party=0&batch=${encodeURIComponent(batch)}`,
    // Software GL draws a sample in a second or two; allow for the grid.
    SMOKE_BUDGET_MS: String(Math.max(300000, expected * 8000)),
    SMOKE_PORT: process.env.SMOKE_PORT || '5197',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});

const parts = new Map(); // sample index -> chunks
const rows = [];
const perCondition = {};
const classTotals = {};
let pending = Promise.resolve();
let buf = '';
let done = false;

async function writeSample(json) {
  const s = JSON.parse(json);
  const m = s.meta;
  const c = m.condition;
  const cond = `${c.preset}_${c.date}_${c.time.replace(':', '')}`;
  const dir = path.join('samples', cond);
  await mkdir(path.join(OUT, dir), { recursive: true });
  const base = `${m.view}_${m.rig}`;
  const files = {};
  const put = async (suffix, data) => {
    const rel = path.join(dir, `${base}_${suffix}`).split(path.sep).join('/');
    await writeFile(path.join(OUT, rel), data);
    files[suffix.replace(/\.\w+$/, '')] = rel;
  };
  const { width: W, height: H } = m;
  if (s.rgb_png) await put('rgb.png', Buffer.from(s.rgb_png.slice(s.rgb_png.indexOf(',') + 1), 'base64'));
  await put('depth_cm.npy', npy(u16FromB64(s.depth_cm_u16_b64), [H, W], '<u2'));
  if (s.depth_noisy_cm_u16_b64) await put('depth_noisy_cm.npy', npy(u16FromB64(s.depth_noisy_cm_u16_b64), [H, W], '<u2'));
  if (s.thermal_ck_u16_b64) await put('thermal_ck.npy', npy(u16FromB64(s.thermal_ck_u16_b64), [H, W], '<u2'));
  await put('class.npy', npy(new Uint8Array(Buffer.from(s.class_u8_b64, 'base64')), [H, W], '|u1'));
  await put('instance.npy', npy(u16FromB64(s.instance_u16_b64), [H, W], '<u2'));
  rows.push({
    id: m.id,
    condition: c,
    view: m.view,
    rig: m.rig,
    width: W,
    height: H,
    camera: m.camera,
    depth: m.depth,
    depth_noisy: m.depth_noisy,
    thermal: m.thermal,
    histogram: m.semantic.histogram,
    environment: m.context?.environment ?? null,
    detections: m.detections?.objects ?? [],
    files,
  });
  perCondition[cond] = (perCondition[cond] || 0) + 1;
  for (const [k, v] of Object.entries(m.semantic.histogram)) classTotals[k] = (classTotals[k] || 0) + v;
  if (rows.length % 10 === 0) console.log(`  ${rows.length}/${expected} samples`);
  return m.semantic.classes;
}

let classes = null;
child.stdout.on('data', (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    const mm = /\[smoke\] synth (\d+) (\d+)\/(\d+) (\S+)/.exec(line);
    if (mm) {
      const [, idx, k, n, chunk] = mm;
      let p = parts.get(idx);
      if (!p) parts.set(idx, (p = []));
      p[Number(k)] = decodeURIComponent(escape(Buffer.from(chunk, 'base64').toString('latin1')));
      if (p.filter((x) => x !== undefined).length === Number(n)) {
        const json = p.join('');
        parts.delete(idx);
        pending = pending.then(() => writeSample(json)).then((cl) => (classes ||= cl));
      }
    } else if (/\[smoke\] (ok|FAIL|done)/.test(line)) {
      console.log(line.trim());
      if (/done:/.test(line)) done = true;
    }
  }
});

const code = await new Promise((r) => child.on('close', r));
await pending;
await writeFile(path.join(OUT, 'meta', 'samples.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
await writeFile(path.join(OUT, 'meta', 'classes.json'), JSON.stringify(classes, null, 2) + '\n');
// The actors' boxes as COCO detection annotations: bbox is the amodal box
// (the whole object, projected); the modal box, the 3D cuboid, the visible
// share and the detector's report ride along as extra fields.
{
  const coco = { info: { description: 'WebXR 양평 synthetic detections (src/viz/Detections.js)', bbox: 'amodal [x, y, w, h] px' }, images: [], annotations: [], categories: [] };
  const used = new Map();
  rows.forEach((r, i) => {
    coco.images.push({ id: i + 1, file_name: r.files.rgb ?? null, width: r.width, height: r.height, sample_id: r.id });
    for (const d of r.detections) {
      used.set(d.class_id, d.kind);
      coco.annotations.push({
        id: coco.annotations.length + 1,
        image_id: i + 1,
        category_id: d.class_id,
        bbox: d.amodal_box_px,
        area: Math.round(d.amodal_box_px[2] * d.amodal_box_px[3] * 10) / 10,
        iscrowd: 0,
        track_id: d.id,
        modal_bbox: d.modal_box_px,
        visibility: d.visibility,
        truncated: d.truncated,
        cuboid: d.cuboid,
        cuboid_corners_px: d.corners_px,
        detector: d.detector,
      });
    }
  });
  coco.categories = [...used].sort((a, b) => a[0] - b[0]).map(([id, kind]) => ({ id, name: (classes || []).find((c) => c.id === id)?.name ?? kind, supercategory: 'actor' }));
  await writeFile(path.join(OUT, 'meta', 'detections_coco.json'), JSON.stringify(coco) + '\n');
}
await writeFile(
  path.join(OUT, 'meta', 'info.json'),
  JSON.stringify(
    {
      source: '양평 digital twin (ufs-physical-ai-operations mapled), WebXR field site',
      frame: 'mapled',
      plan,
      samples: rows.length,
      expected,
      per_condition: perCondition,
      class_pixel_totals: classTotals,
      channels: {
        rgb: 'png sRGB, tone-mapped as rendered',
        depth_cm: 'npy uint16 (H,W) view depth cm, 0 = none',
        depth_noisy_cm: 'npy uint16, stereo D435-class noise model',
        thermal_ck: 'npy uint16 LWIR apparent temperature, centikelvin (engineering approximation)',
        class: 'npy uint8 class id (meta/classes.json)',
        instance: 'npy uint16 instance id (scatter rows traced to terrain.json)',
      },
    },
    null,
    2,
  ) + '\n',
);
console.log(`\nwrote ${rows.length}/${expected} samples to ${OUT}${code || !done ? ' (page run did not finish cleanly)' : ''}`);
process.exit(code || rows.length !== expected ? 1 : 0);
