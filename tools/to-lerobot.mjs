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
 * Output follows the LeRobot v2 layout:
 *
 *   meta/info.json        feature spec, fps, counts
 *   meta/tasks.jsonl      task index -> language instruction
 *   meta/episodes.jsonl   episode index -> length, task, our own id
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

/* ---- 2. work out the feature widths --------------------------------- */

const withRobot = episodes.filter((e) => e.frames.some((f) => f.r));
const skipped = episodes.length - withRobot.length;
if (!withRobot.length) {
  console.error(
    'none of these episodes carry a robot joint block (`r`).\n' +
    'They were recorded before the operator robot existed, or without g1.glb.',
  );
  process.exit(2);
}
if (skipped) console.log(`skipping ${skipped} episode(s) with no robot block`);

const spec = withRobot.find((e) => e.meta.robot)?.meta.robot;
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
  for (let j = 0; j < JOINTS; j++) {
    header.push(`observation.hand${hi}.j${j}.x`, `observation.hand${hi}.j${j}.y`, `observation.hand${hi}.j${j}.z`);
  }
}

const epRows = [];
let globalIndex = 0;
let epIndex = 0;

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
      const j = f.hands?.[hi]?.j;
      for (let k = 0; k < JOINTS; k++) {
        const p = j?.[k];
        cells.push(p ? p[0] : '', p ? p[1] : '', p ? p[2] : '');
      }
    }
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
  });
  epIndex++;
}

const fps = withRobot[0].meta.hz || 30;
const info = {
  codebase_version: 'v2.0',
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
  `  ${taskIndex.size} language instruction(s)`,
);
