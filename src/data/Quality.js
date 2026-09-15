/**
 * One grade per episode, measured off the recording itself.
 *
 * A dataset is only as good as its worst-labelled episode, and the things that
 * make an episode bad are not things a person notices while performing it: a
 * frame rate that sagged under the site geometry, a hand the tracker lost for
 * a second and then found across the room, a stretch where nothing moved. So
 * every episode is scored the moment it is filed, from the same frames that
 * go into the file, and the grade rides in the header where the converter and
 * the console can read it:
 *
 *   A   train on it
 *   B   usable; something is off (a few dropped frames, a long idle)
 *   C   keep, but weigh it -- an aborted run, a safety fault, poor tracking
 *   X   not a demonstration: too short, no hands, or the skeleton was gone for
 *       most of it. Excluded from export unless asked for.
 *
 * Nothing here is decorative. Each metric is defined below in terms of the
 * records it is computed from, so a number in the report can be checked
 * against the file.
 */

const JUMP_SPEED = 4.5; // m/s between consecutive frames: a tracker teleport, not a hand
const IDLE_SPEED = 0.03; // m/s: the hand is parked
const FROZEN_S = 0.5; // s of an identical pose: the tracker froze
const MIN_S = 3; // shorter than this is a mis-click, not a run
const MIN_FRAMES = 45;

const r3 = (n) => Math.round(n * 1000) / 1000;

/**
 * @param {object} ep  an episode as `ActionLogger.stop` builds it
 * @returns {{score:number, grade:'A'|'B'|'C'|'X', flags:string[], metrics:object}}
 */
export function scoreEpisode(ep) {
  const frames = ep?.frames || [];
  const hz = ep?.hz || 30;
  const dur = ep?.duration || (frames.length ? frames[frames.length - 1].ts : 0);
  const flags = [];

  // ---- stream: did the recorder keep up, and did it have hands to record --
  const expected = Math.max(1, dur * hz);
  const coverage = Math.min(1, frames.length / expected);
  let jitter = 0;
  for (let i = 1; i < frames.length; i++) jitter += Math.abs(frames[i].ts - frames[i - 1].ts - 1 / hz);
  const sync = frames.length > 1 ? Math.max(0, 1 - (jitter / (frames.length - 1)) * hz * 1.6) : 0;
  const noSkel = frames.filter((f) => !f.hands?.some((h) => h.j?.length)).length;
  const drop = frames.length ? noSkel / frames.length : 1;
  const anyHand = frames.some((f) => f.hands?.length);

  // ---- motion: follow the primary hand frame to frame ----------------------
  // The primary hand is whichever local hand appears most: on a monitor the
  // one pointer, in a headset usually the right. Peers' hands are skipped.
  const counts = new Map();
  for (const f of frames) for (const h of f.hands || []) if (h.k !== 'remote') counts.set(h.id, (counts.get(h.id) || 0) + 1);
  const primary = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  let jumps = 0;
  let idle = 0;
  let moving = 0;
  let frozenRun = 0;
  let frozenMax = 0;
  let prev = null;
  let prevTs = 0;
  for (const f of frames) {
    const h = (f.hands || []).find((x) => x.id === primary);
    if (!h) {
      prev = null;
      continue;
    }
    if (prev) {
      const dt = Math.max(1e-3, f.ts - prevTs);
      const d = Math.hypot(h.p[0] - prev[0], h.p[1] - prev[1], h.p[2] - prev[2]);
      const v = d / dt;
      moving++;
      if (v > JUMP_SPEED) jumps++;
      if (v < IDLE_SPEED && !h.held) idle++;
      if (d === 0) {
        frozenRun += dt;
        frozenMax = Math.max(frozenMax, frozenRun);
      } else frozenRun = 0;
    }
    prev = h.p;
    prevTs = f.ts;
  }
  const jumpFrac = moving ? jumps / moving : 0;
  const idleFrac = moving ? idle / moving : 0;

  // ---- procedure: what the run was, and how cleanly it went ---------------
  const outcome = ep?.outcome || (ep?.result === 'success' ? 'success' : 'aborted');
  const violations = ep?.violations || [];
  const safety = violations.filter((v) => v.kind === 'safety').length;

  // ---- flags -----------------------------------------------------------------
  if (dur < MIN_S || frames.length < MIN_FRAMES) flags.push('short');
  if (!anyHand) flags.push('no_hands');
  if (drop > 0.08) flags.push('skeleton_drop');
  if (jumpFrac > 0.01) flags.push('tracking_jumps');
  if (frozenMax >= FROZEN_S) flags.push('frozen');
  if (idleFrac > 0.5) flags.push('idle');
  if (coverage < 0.85) flags.push('frame_rate');
  if (safety) flags.push('safety');
  if (outcome === 'aborted') flags.push('aborted');

  // ---- score -----------------------------------------------------------------
  // Deductions from 100, each one nameable, so "why is this a B" has an
  // answer in the report: a weighted mean let one teleport and a safety
  // fault both hide behind a clean frame rate.
  const deductions = {
    coverage: 40 * (1 - coverage),
    sync: 15 * (1 - sync),
    skeleton: 60 * drop,
    jumps: Math.min(30, jumps * 4 + jumpFrac * 300),
    frozen: frozenMax >= FROZEN_S ? Math.min(25, 15 + (frozenMax - FROZEN_S) * 10) : 0,
    idle: (25 * Math.max(0, idleFrac - 0.4)) / 0.6,
    outcome: outcome === 'aborted' ? 25 : outcome === 'recovered' ? 5 : 0,
    violations: violations.length * 5 + safety * 10,
  };
  const score = Math.max(0, Math.round(100 - Object.values(deductions).reduce((a, b) => a + b, 0)));
  let grade;
  if (flags.includes('short') || flags.includes('no_hands') || drop > 0.5) grade = 'X';
  else if (score >= 85) grade = 'A';
  else if (score >= 65) grade = 'B';
  else grade = 'C';

  return {
    score,
    grade,
    flags,
    deductions: Object.fromEntries(Object.entries(deductions).filter(([, v]) => v > 0).map(([k, v]) => [k, Math.round(v)])),
    metrics: {
      duration: r3(dur),
      frames: frames.length,
      coverage: r3(coverage),
      sync: r3(sync),
      drop: r3(drop),
      jumpFrac: r3(jumpFrac),
      idleFrac: r3(idleFrac),
      frozenMax: r3(frozenMax),
      violations: violations.length,
      safety,
      outcome,
      primaryHand: primary,
    },
  };
}

/** Grade → colour the consoles agree on. */
export const GRADE_COLOR = { A: '#8fd45f', B: '#ffb02e', C: '#ffd24a', X: '#e8503a' };

/** Count grades across a list of things that carry `quality`. */
export function gradeHistogram(list) {
  const h = { A: 0, B: 0, C: 0, X: 0 };
  for (const it of list) {
    const g = it?.quality?.grade;
    if (g && g in h) h[g]++;
  }
  return h;
}
