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
 *   node tools/to-lerobot.mjs session.jsonl [outdir]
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
 */

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const [src, outArg] = process.argv.slice(2).filter((a) => !a.startsWith('-'));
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

const epRows = [];
let globalIndex = 0;
let epIndex = 0;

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
    observe(cells);
    rows.push(cells.join(','));
    n++;
    globalIndex++;
  }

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
  },
};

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

await writeFile(path.join(OUT, 'meta', 'info.json'), JSON.stringify(info, null, 2) + '\n');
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
