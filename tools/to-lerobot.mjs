#!/usr/bin/env node
/**
 * Turn an exported session into a LeRobot-shaped dataset.
 *
 * The app writes one JSONL file per session: interleaved `meta` / `f` / `e`
 * records, one block per episode. That is the right shape for recording -- it
 * streams, it survives a crash mid-episode, and a human can read it -- and the
 * wrong shape for training, which wants one flat table per episode with fixed
 * column widths.
 *
 * This is the step between. It was missing: the dataset window said "LeRobot"
 * and "PyTorch compatible" next to a file that was neither, which is a claim
 * the repository should either back or stop making.
 *
 *   node tools/to-lerobot.mjs session.jsonl [outdir] [--synthetic set.jsonl]
 *
 * Output follows the LeRobot v3 layout:
 *
 *   meta/info.json        feature spec, fps, counts, path templates
 *   meta/stats.json       per-feature mean/std/min/max -- v3 expects these and
 *                         the standard training recipes normalise with them,
 *                         so a dataset without them is not loadable as-is
 *   meta/tasks.jsonl      task index -> language instruction
 *   meta/episodes.jsonl   episode index -> length, task, outcome, provenance
 *   data/chunk-000/episode_000000.csv
 *
 * The frame tables are CSV rather than parquet because writing parquet needs a
 * dependency this repo does not otherwise have, and the conversion is one line
 * of pandas at the other end:
 *
 *   df = pd.read_csv(p); df.to_parquet(p.with_suffix('.parquet'))
 *
 * ## The action vector
 *
 * `action` is the robot's joint command, not the human's hand position: the 7
 * arm joints per side plus a grip scalar per side, in the URDF's own order and
 * units (radians, and 0..1 for grip). That is what a policy for this robot has
 * to output. The hand skeleton is carried alongside as an observation, because
 * it is what a retargeting or a hand-conditioned model would want instead.
 *
 * Episodes recorded before the robot existed have no `r` block. They are
 * skipped with a note rather than padded with zeros -- a zero-filled action
 * column is indistinguishable from a robot holding still, and would quietly
 * teach exactly that.
 *
 * ## The field site
 *
 * A 양평 session carries the ground under every frame (`g`), the twin's
 * reading of it (`m`: mobility per platform, relay link, GNSS) and the
 * conditions (`env`). They become `observation.terrain`, `observation.field`
 * and `observation.env` columns -- the context a locomotion or perception
 * policy is conditioned on. A channel an older recording lacks is left blank,
 * never zero, for the reason above.
 *
 * ## Synthetic perception
 *
 * `--synthetic yp-synthetic-*.jsonl` (the set the app saves next to the
 * session) unpacks each sample beside the episode it was captured in:
 *
 *   synthetic/chunk-000/episode_000000/sample_000_rgb.png
 *   ..._depth_cm.npy  ..._depth_noisy_cm.npy  ..._thermal_ck.npy  ..._class.npy  ..._instance.npy
 *   meta/synthetic.jsonl   one row per sample: episode, nearest frame, rig,
 *                          intrinsics, pose, class histogram, files
 *   meta/synthetic_classes.json
 *
 * `.npy` because numpy reads it with no dependency at either end.
 */

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { npy } from './npy.mjs';

const argv = process.argv.slice(2);
const synthAt = argv.indexOf('--synthetic');
const SYNTH = synthAt >= 0 ? argv[synthAt + 1] : null;
const [src, outArg] = argv.filter((a, i) => !a.startsWith('-') && !(synthAt >= 0 && i === synthAt + 1));
if (!src) {
  console.error('usage: node tools/to-lerobot.mjs <session.jsonl> [outdir]');
  process.exit(1);
}
const OUT = outArg || 'dataset-lerobot';

/* ---- 1. split the stream into episodes ------------------------------ */

const lines = (await readFile(src, 'utf8')).split('\n').filter((l) => l.trim());
const episodes = [];
let cur = null;
for (const line of lines) {
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    continue; // a truncated tail is normal if the session was cut short
  }
  if (rec.t === 'meta') {
    cur = { meta: rec, frames: [], events: [] };
    episodes.push(cur);
  } else if (!cur) {
    continue;
  } else if (rec.t === 'f') {
    cur.frames.push(rec);
  } else if (rec.t === 'e') {
    cur.events.push(rec);
  }
}
console.log(`read ${episodes.length} episodes from ${src}`);

// Episodes the collector graded X are not demonstrations (too short, no
// hands, or the skeleton gone for most of it). The exporter already leaves
// them out; a file made with `includeRejected` still carries the grade, and
// they are dropped here too unless `--all` says otherwise.
const ALL = process.argv.includes('--all');
const graded = episodes.filter((e) => ALL || e.meta.quality?.grade !== 'X');
if (graded.length !== episodes.length) {
  console.log(`skipping ${episodes.length - graded.length} episode(s) graded X (pass --all to keep them)`);
}

/* ---- 2. work out the feature widths --------------------------------- */

const withRobot = graded.filter((e) => e.frames.some((f) => f.r));
const skipped = graded.length - withRobot.length;
if (!withRobot.length) {
  console.error(
    'none of these episodes carry a robot joint block (`r`).\n' +
    'They were recorded before the operator robot existed, or without g1.glb.',
  );
  process.exit(2);
}
if (skipped) console.log(`skipping ${skipped} episode(s) with no robot block`);

const specProbe = withRobot.find((e) => e.meta.action_space)?.meta.action_space;
if (!specProbe?.left?.length) {
  // Refuse rather than write an empty dataset.
  //
  // Without the action-space header the column widths are unknown, every frame
  // fails the width check, and the run finishes "successfully" having written
  // 24 episodes of zero rows. A converter that exits 0 on a dataset nobody can
  // train on is worse than one that stops.
  console.error(
    'episodes carry robot frames but no `action_space` header. ' +
    'Older recordings named it `robot`, which the annotation layer ' +
    'overwrote with a display name -- re-export from a current build.',
  );
  process.exit(3);
}

const spec = withRobot.find((e) => e.meta.action_space)?.meta.action_space;
const armL = spec?.left?.map((j) => j.name) || [];
const armR = spec?.right?.map((j) => j.name) || [];
const ACTION_NAMES = [...armL, 'left_grip', ...armR, 'right_grip'];
const ACTION_DIM = ACTION_NAMES.length;

// Hand skeletons vary: desktop records one hand, a headset records two. Pad to
// the widest seen so every episode in the set has the same column count, and
// say so in info.json rather than letting a model discover it.
const MAX_HANDS = Math.max(
  ...withRobot.map((e) => Math.max(...e.frames.map((f) => f.hands?.length || 0))),
);
const JOINTS = 25;

// Indices into the WebXR 25-joint order.
const WRIST = 0;
const TIPS = { thumb: 4, index: 9, middle: 14, ring: 19, pinky: 24 };

/**
 * Palm-to-fingertip vectors, five per hand.
 *
 * The robot joint angles are specific to this G1. Anyone retargeting to a
 * different hand needs a representation that is not -- and the one the current
 * literature has settled on is the set of vectors from the palm to the five
 * fingertips. It is derived from joints we already have, so it costs a
 * subtraction per finger and nothing at collection time, and it is the
 * difference between a dataset that is useful only to us and one that is not.
 */
function fingerVectors(j) {
  const w = j?.[WRIST];
  if (!w) return null;
  const out = [];
  for (const k of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
    const t = j[TIPS[k]];
    out.push(t ? t[0] - w[0] : '', t ? t[1] - w[1] : '', t ? t[2] - w[2] : '');
  }
  return out;
}

/* ---- 3. tasks --------------------------------------------------------- */

// A LeRobot task is a language instruction. Ours come from the annotation pass
// when there is one, and fall back to the mission title.
const taskIndex = new Map();
const taskRow = (text) => {
  if (!taskIndex.has(text)) taskIndex.set(text, taskIndex.size);
  return taskIndex.get(text);
};

/* ---- 4. write ---------------------------------------------------------- */

await rm(OUT, { recursive: true, force: true });
await mkdir(path.join(OUT, 'data', 'chunk-000'), { recursive: true });
await mkdir(path.join(OUT, 'meta'), { recursive: true });

const header = [
  'timestamp',
  'frame_index',
  'episode_index',
  'index',
  'task_index',
  ...ACTION_NAMES.map((n) => `action.${n}`),
  ...ACTION_NAMES.map((n) => `observation.state.${n}`),
  'observation.ee.left.x', 'observation.ee.left.y', 'observation.ee.left.z',
  'observation.ee.right.x', 'observation.ee.right.y', 'observation.ee.right.z',
  'observation.head.x', 'observation.head.y', 'observation.head.z',
  'observation.head.qx', 'observation.head.qy', 'observation.head.qz', 'observation.head.qw',
];
for (let hi = 0; hi < MAX_HANDS; hi++) {
  for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
    header.push(`observation.fingers${hi}.${f}.x`, `observation.fingers${hi}.${f}.y`, `observation.fingers${hi}.${f}.z`);
  }
}
for (let hi = 0; hi < MAX_HANDS; hi++) {
  for (let j = 0; j < JOINTS; j++) {
    header.push(`observation.hand${hi}.j${j}.x`, `observation.hand${hi}.j${j}.y`, `observation.hand${hi}.j${j}.z`);
  }
}

// The field site's context, when any episode has it.
const FIELD = withRobot.some((e) => e.frames.some((f) => f.g));
const MOB = ['humanoid', 'quadruped', 'ugv', 'tracked'];
const ENV_KEYS = ['visibility_m', 'fog', 'rain', 'dust', 'wind', 'wet', 'light', 'sun_alt_deg', 'sun_az_deg', 'lux', 'leaf_on', 'temperature_c'];
if (FIELD) {
  header.push('observation.terrain.elevation_m', 'observation.terrain.slope_deg', 'observation.terrain.surface');
  header.push(...MOB.map((m) => `observation.field.mobility_${m}`), 'observation.field.relay_link', 'observation.field.gnss_fix', 'observation.field.gnss_hdop', 'observation.field.gnss_sats', 'observation.field.ew_noise_rise_db', 'observation.field.link_cause', 'observation.field.link_effective', 'observation.field.contact_state', 'observation.field.contingency', 'observation.field.commands_delivered', 'observation.field.proximity_level', 'observation.field.proximity_kind', 'observation.field.proximity_clearance_m', 'observation.field.proximity_ttc_s', ...MOB.map((m) => `observation.field.trav_${m}`), 'observation.field.energy_wh', 'observation.field.soc_pct', 'observation.field.power_w', 'observation.field.loc_sigma_m', 'observation.field.loc_source', 'observation.field.loc_grade', 'observation.field.tracks_tracked', 'observation.field.tracks_coasting', 'observation.field.rgb_fps', 'observation.field.rgb_status', 'observation.field.memory_live', 'observation.field.memory_furthest_m', 'observation.field.intervention_critical', 'observation.field.intervention_warning', 'observation.field.span_load');
  header.push(...ENV_KEYS.map((k) => `observation.env.${k}`));
}
const fieldCells = (f) => {
  const g = f.g || [];
  const m = f.m || [];
  const e = f.env || {};
  const at = (a, i) => (a[i] === undefined || a[i] === null ? '' : a[i]);
  return [
    at(g, 0), at(g, 1), at(g, 2),
    ...MOB.map((_, i) => at(m, i)),
    at(m, 4),
    at(m, 5),
    m[6] === undefined ? '' : m[6] < 0 ? '' : m[6] / 10,
    at(m, 7),
    m[8] === undefined ? '' : m[8] / 10,
    m[9] === undefined || m[9] < 0 ? '' : m[9],
    at(m, 10),
    ...[0, 1, 2].map((i) => (f.lc && f.lc[i] !== undefined && f.lc[i] >= 0 ? f.lc[i] : '')),
    f.px ? f.px[0] : '',
    f.px && f.px[1] >= 0 ? f.px[1] : '',
    f.px && f.px[2] >= 0 ? f.px[2] / 100 : '',
    f.px && f.px[3] >= 0 ? f.px[3] / 10 : '',
    ...MOB.map((_, i) => (m[11 + i] === undefined ? '' : m[11 + i] / 100)),
    f.en ? f.en[0] / 100 : '',
    f.en ? f.en[1] / 10 : '',
    f.en ? f.en[2] : '',
    f.lz ? f.lz[0] / 100 : '',
    f.lz ? f.lz[1] : '',
    f.lz ? f.lz[2] : '',
    f.tk ? f.tk.filter((t) => t[1] !== 2).length : '',
    f.tk ? f.tk.filter((t) => t[1] === 2).length : '',
    f.ps ? f.ps[1] : '',
    f.ps ? f.ps[0] : '',
    f.dm ? f.dm[0] : '',
    f.dm ? f.dm[3] / 10 : '',
    f.iq ? f.iq[0] : '',
    f.iq ? f.iq[1] : '',
    f.iq ? f.iq[4] / 100 : '',
    ...ENV_KEYS.map((k) => (typeof e[k] === 'number' ? e[k] : '')),
  ];
};

const epRows = [];
let globalIndex = 0;
let epIndex = 0;
/** Our episode id -> [episode_index, frame timestamps], for the synthetic join. */
const epById = new Map();

/**
 * Running per-column statistics.
 *
 * LeRobot v3 wants `meta/stats.json`, and it is not decoration: the standard
 * training recipes normalise inputs and outputs with these, so a dataset
 * shipped without them cannot be loaded as-is. Accumulated in one pass with
 * Welford rather than by keeping every value -- a long session is tens of
 * millions of numbers and there is no reason to hold them.
 */
const stats = header.map(() => ({ n: 0, mean: 0, m2: 0, min: Infinity, max: -Infinity }));
const observe = (cells) => {
  for (let i = 0; i < cells.length; i++) {
    const v = cells[i];
    if (v === '' || v === null || !Number.isFinite(+v)) continue;
    const x = +v;
    const s0 = stats[i];
    s0.n++;
    const d = x - s0.mean;
    s0.mean += d / s0.n;
    s0.m2 += d * (x - s0.mean);
    if (x < s0.min) s0.min = x;
    if (x > s0.max) s0.max = x;
  }
};

for (const ep of withRobot) {
  const instruction = ep.meta.instruction || ep.meta.title || ep.meta.task || 'unspecified';
  const ti = taskRow(instruction);
  const rows = [header.join(',')];
  const tsList = [];
  let n = 0;

  for (const f of ep.frames) {
    if (!f.r) continue; // a frame before the robot loaded; not paddable
    const act = [...f.r.qL, f.r.gL, ...f.r.qR, f.r.gR];
    if (act.length !== ACTION_DIM) continue;
    const cells = [
      f.ts, n, epIndex, globalIndex, ti,
      ...act,
      // Teleoperation: the commanded joints and the observed joints are the
      // same numbers this frame. They are written twice on purpose -- policies
      // are trained on (state -> action) pairs, and a dataset that omits state
      // cannot be loaded by the standard recipes.
      ...act,
      ...(f.r.eL || [0, 0, 0]),
      ...(f.r.eR || [0, 0, 0]),
      ...f.head,
    ];
    for (let hi = 0; hi < MAX_HANDS; hi++) {
      const v = fingerVectors(f.hands?.[hi]?.j);
      if (v) cells.push(...v);
      else for (let k = 0; k < 15; k++) cells.push('');
    }
    for (let hi = 0; hi < MAX_HANDS; hi++) {
      const j = f.hands?.[hi]?.j;
      for (let k = 0; k < JOINTS; k++) {
        const p = j?.[k];
        cells.push(p ? p[0] : '', p ? p[1] : '', p ? p[2] : '');
      }
    }
    if (FIELD) cells.push(...fieldCells(f));
    observe(cells);
    rows.push(cells.join(','));
    tsList.push(f.ts);
    n++;
    globalIndex++;
  }
  epById.set(ep.meta.id, [epIndex, tsList]);

  const name = `episode_${String(epIndex).padStart(6, '0')}`;
  await writeFile(path.join(OUT, 'data', 'chunk-000', `${name}.csv`), rows.join('\n') + '\n');
  epRows.push({
    episode_index: epIndex,
    tasks: [instruction],
    length: n,
    // Keep the provenance: our own episode id, the variant seed and the tier,
    // so a row in the training set can be traced back to the run that made it.
    source_id: ep.meta.id,
    seed: ep.meta.seed ?? null,
    tier: ep.meta.tier ?? 0,
    result: ep.meta.result ?? null,
    // success / recovered / aborted. `recovered` is a completed run that had
    // errors in it, and it is the most useful kind: clean demonstrations never
    // show a policy what to do after a mistake.
    outcome: ep.meta.outcome ?? (ep.meta.result === 'success' ? 'success' : 'aborted'),
    errors: ep.meta.errors ?? 0,
    // The condition this episode was collected under. Carried through so the
    // training set can be filtered or balanced by it -- recording the draw in
    // the episode header and then dropping it at conversion would have been
    // the same as never drawing it.
    augment: ep.meta.augment ?? null,
    // The collector's own grade and what it flagged, so a training recipe can
    // weight or filter without re-deriving it from the frames.
    quality: ep.meta.quality?.grade ?? null,
    quality_score: ep.meta.quality?.score ?? null,
    quality_flags: ep.meta.quality?.flags ?? [],
    violations: ep.meta.violations?.length ?? 0,
  });
  epIndex++;
}

const fps = withRobot[0].meta.hz || 30;
const info = {
  codebase_version: 'v3.0',
  robot_type: spec?.model || 'unknown',
  total_episodes: epRows.length,
  total_frames: globalIndex,
  total_tasks: taskIndex.size,
  chunks_size: 1000,
  fps,
  splits: { train: `0:${epRows.length}` },
  data_path: 'data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.csv',
  features: {
    action: {
      dtype: 'float32',
      shape: [ACTION_DIM],
      names: ACTION_NAMES,
      // The limits travel with the data: a policy that outputs an angle the
      // URDF forbids is a bug you want to catch at eval, not on hardware.
      limits: [
        ...(spec?.left || []).map((j) => j.limit),
        [0, 1],
        ...(spec?.right || []).map((j) => j.limit),
        [0, 1],
      ],
    },
    'observation.state': { dtype: 'float32', shape: [ACTION_DIM], names: ACTION_NAMES },
    'observation.ee': { dtype: 'float32', shape: [6], names: ['left_x', 'left_y', 'left_z', 'right_x', 'right_y', 'right_z'] },
    'observation.head': { dtype: 'float32', shape: [7], names: ['x', 'y', 'z', 'qx', 'qy', 'qz', 'qw'] },
    'observation.hands': {
      dtype: 'float32',
      shape: [MAX_HANDS, JOINTS, 3],
      note:
        'WebXR hand joint order. Desktop sessions record one hand; a headset ' +
        'records two. Columns are padded to the widest episode in this set.',
    },
    ...(FIELD
      ? {
          'observation.terrain': {
            dtype: 'float32',
            shape: [3],
            names: ['elevation_m', 'slope_deg', 'surface'],
            note: "Ground under the head in the twin's metre frame (mapled). surface: 0 terrain, 1 road, 2 mud.",
          },
          'observation.field': {
            dtype: 'float32',
            shape: [32],
            names: [...MOB.map((m) => `mobility_${m}`), 'relay_link', 'gnss_fix', 'gnss_hdop', 'gnss_sats', 'ew_noise_rise_db', 'link_cause', 'link_effective', 'contact_state', 'contingency', 'commands_delivered', 'proximity_level', 'proximity_kind', 'proximity_clearance_m', 'proximity_ttc_s', ...MOB.map((m) => `trav_${m}`), 'energy_wh', 'soc_pct', 'power_w', 'loc_sigma_m', 'loc_source', 'loc_grade', 'tracks_tracked', 'tracks_coasting', 'rgb_fps', 'rgb_status', 'memory_live', 'memory_furthest_m', 'intervention_critical', 'intervention_warning', 'span_load'],
            note: 'The twin analysis at the head: mobility 0 GO / 1 SLOW-GO / 2 NO-GO; relay link 0..100; GNSS fix 0 none..4 RTK fixed; EW noise rise dB and link cause (0 nominal, 1 terrain mask, 2 jammed, 3 equipment; blank when no drill) with the effective link; lost comms: contact 0 in contact / 1 degraded / 2 autonomous / 3 uncommanded, contingency 0 continue-then-hold / 1 return to contact / 2 move to relay / 3 hold, commands_delivered 0 while out of contact -- train on those frames knowing the robot never received them; proximity to the nearest moving actor: level 0 clear..4 contact, kind 0 quadruped / 1 vehicle / 2 person, clearance m, TTC s (blank when not closing) -- filter or penalise level >= 3; footprint traversability 0..1 per platform (slope, step and roughness filters, ETH traversability_estimation via the twin), 0 where the platform cannot stand; energy: Wh the operator robot (charged as the humanoid, Open-RMF energy integral via the twin) has used this session, its state of charge % and its draw W; localization: the robot own one-sigma position error m (odometry + GNSS Kalman filter, from the twin), source 0 fused / 1 dead reckoning / 2 no solution, grade 0 OK / 1 WARN / 2 ERROR against its router clearance; perception (the console perception stack): moving actors tracked (NEW or TRACKED) and coasting, front RGB stream fps and status 0 nominal / 1 degraded / 2 lost over the link; detection memory (the twin detection memory): actors the camera detected and still believes in after the tracker dropped them (belief decays on the class half-life: person 4 min, robot 3 min, vehicle 6 min), and the furthest range anything was really detected at, m; intervention queue (the twin intervention queue) over the operator humanoid and the patrol quadruped: critical and warning flags open (safety stop, link cut off or below direct send, battery bands, no reachable charger) and the span-of-control load, assigned robots over the fan-out one operator can sustain (above 1 = robots waiting on a human); blank where the recording predates it.',
          },
          'observation.env': { dtype: 'float32', shape: [ENV_KEYS.length], names: ENV_KEYS },
        }
      : {}),
  },
};

/* ---- 5. synthetic perception, if given -------------------------------- */

let synthRows = [];
let synthClasses = null;
if (SYNTH) {
  const sl = (await readFile(SYNTH, 'utf8')).split('\n').filter((l) => l.trim()).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  });
  const head = sl.find((r) => r?.t === 'synthetic_set');
  synthClasses = head?.classes || null;
  const per = new Map();
  let unmatched = 0;
  for (const r of sl) {
    if (r?.t !== 'synthetic') continue;
    const hit = epById.get(r.meta.episode);
    if (!hit) {
      unmatched++;
      continue;
    }
    const [ei, ts] = hit;
    // The nearest written frame on the episode clock.
    let fi = 0;
    for (let k = 1; k < ts.length; k++) if (Math.abs(ts[k] - r.meta.ts) < Math.abs(ts[fi] - r.meta.ts)) fi = k;
    const k = per.get(ei) || 0;
    per.set(ei, k + 1);
    const dir = path.join('synthetic', 'chunk-000', `episode_${String(ei).padStart(6, '0')}`);
    await mkdir(path.join(OUT, dir), { recursive: true });
    const base = path.join(dir, `sample_${String(k).padStart(3, '0')}`);
    const { width: W, height: H } = r.meta;
    const files = {};
    const put = async (suffix, buf) => {
      const rel = `${base}_${suffix}`.split(path.sep).join('/');
      await writeFile(path.join(OUT, rel), buf);
      files[suffix.replace(/\.\w+$/, '')] = rel;
    };
    const raw = (b) => Buffer.from(b, 'base64');
    if (r.rgb_png) await put('rgb.png', raw(r.rgb_png.slice(r.rgb_png.indexOf(',') + 1)));
    const u16 = (b) => {
      const buf = raw(b);
      return new Uint16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    };
    await put('depth_cm.npy', npy(u16(r.depth_cm_u16_b64), [H, W], '<u2'));
    if (r.depth_noisy_cm_u16_b64) await put('depth_noisy_cm.npy', npy(u16(r.depth_noisy_cm_u16_b64), [H, W], '<u2'));
    if (r.thermal_ck_u16_b64) await put('thermal_ck.npy', npy(u16(r.thermal_ck_u16_b64), [H, W], '<u2'));
    await put('class.npy', npy(new Uint8Array(raw(r.class_u8_b64)), [H, W], '|u1'));
    await put('instance.npy', npy(u16(r.instance_u16_b64), [H, W], '<u2'));
    synthRows.push({
      episode_index: ei,
      frame_index: fi,
      timestamp: r.meta.ts,
      sample_id: r.meta.id,
      rig: r.meta.rig || 'eye',
      width: W,
      height: H,
      camera: r.meta.camera,
      depth: r.meta.depth,
      depth_noisy: r.meta.depth_noisy || null,
      thermal: r.meta.thermal || null,
      histogram: r.meta.semantic?.histogram || null,
      detections: r.meta.detections?.objects ?? null,
      files,
    });
  }
  console.log(`synthetic: ${synthRows.length} samples joined to ${per.size} episode(s)${unmatched ? `, ${unmatched} from episodes not in this set` : ''}`);
  info.synthetic = {
    samples: synthRows.length,
    index: 'meta/synthetic.jsonl',
    classes: 'meta/synthetic_classes.json',
    channels: { rgb: 'png sRGB', depth_cm: 'npy uint16 (H,W) view depth cm, 0 = none', depth_noisy_cm: 'npy uint16, simulated stereo RGB-D', thermal_ck: 'npy uint16 LWIR apparent temperature, centikelvin (approximation, see meta)', class: 'npy uint8 class id', instance: 'npy uint16 instance id' },
  };
}

const statsOut = {};
header.forEach((name, k) => {
  const s0 = stats[k];
  if (!s0.n) return; // a column empty in every frame says nothing
  statsOut[name] = {
    mean: s0.mean,
    std: s0.n > 1 ? Math.sqrt(s0.m2 / (s0.n - 1)) : 0,
    min: s0.min,
    max: s0.max,
    count: s0.n,
  };
});
await writeFile(path.join(OUT, 'meta', 'stats.json'), JSON.stringify(statsOut, null, 2) + '\n');
// The console's event taxonomy over each field episode's own frames
// (src/data/TwinEvents.js): one row per event span, keyed to the episode.
if (FIELD) {
  const { episodeEvents, EVENT_TAXONOMY_VERSION } = await import('../src/data/TwinEvents.js');
  const evRows = withRobot.flatMap((ep, i) => episodeEvents({ frames: ep.frames, events: ep.events, duration: ep.meta.duration }).map((s) => ({ episode_index: i, taxonomy_version: EVENT_TAXONOMY_VERSION, ...s })));
  await writeFile(path.join(OUT, 'meta', 'twin_events.jsonl'), evRows.map((r) => JSON.stringify(r)).join('\n') + (evRows.length ? '\n' : ''));
  console.log(`twin events: ${evRows.length} span(s) under taxonomy v${EVENT_TAXONOMY_VERSION}`);
}

await writeFile(path.join(OUT, 'meta', 'info.json'), JSON.stringify(info, null, 2) + '\n');
if (SYNTH) {
  await writeFile(path.join(OUT, 'meta', 'synthetic.jsonl'), synthRows.map((r) => JSON.stringify(r)).join('\n') + (synthRows.length ? '\n' : ''));
  await writeFile(path.join(OUT, 'meta', 'synthetic_classes.json'), JSON.stringify(synthClasses, null, 2) + '\n');
}
await writeFile(
  path.join(OUT, 'meta', 'tasks.jsonl'),
  [...taskIndex].map(([task, task_index]) => JSON.stringify({ task_index, task })).join('\n') + '\n',
);
await writeFile(
  path.join(OUT, 'meta', 'episodes.jsonl'),
  epRows.map((r) => JSON.stringify(r)).join('\n') + '\n',
);

console.log(
  `\nwrote ${OUT}\n` +
  `  ${epRows.length} episodes, ${globalIndex} frames @ ${fps} Hz\n` +
  `  action ${ACTION_DIM}-dim (${spec?.model || '?'}), hands ${MAX_HANDS} x ${JOINTS} joints\n` +
  `  ${taskIndex.size} language instruction(s)
` +
  `  outcomes: ${['success', 'recovered', 'aborted']
    .map((o) => `${o} ${epRows.filter((r) => r.outcome === o).length}`).join(', ')}`,
);
