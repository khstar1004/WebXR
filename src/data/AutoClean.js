/**
 * The first pass of the fab's cleaning pipeline, run on every episode as it
 * is filed: find the stretches of the recording that are the sensor's fault
 * rather than the operator's, and say where they are.
 *
 * Three things a field recording brings home that a training set must not:
 *
 *   tracker_jump    the hand teleported -- a tracker relocalising, not a hand
 *   camera_shake    the head turned faster than a neck can; a bumped rig
 *   tracking_loss   no skeleton for a stretch: the hands left the cameras
 *
 * Each becomes a span with a small margin either side. The frames inside
 * are not deleted -- the file is the file -- but the spans travel in the
 * header, the converter can mask them, and the card reports what fraction
 * of the recording survived. `Quality.js` grades the episode; this says
 * which seconds of it to use.
 */

const JUMP_MPS = 4.5; // the same threshold Quality.js flags on
const SHAKE_RPS = 5.0; // rad/s of head rotation between frames
const LOSS_S = 0.3; // seconds without a skeleton before it is a loss
const MARGIN_S = 0.2;

const r2 = (n) => Math.round(n * 100) / 100;

/** Angle between two unit quaternions [x, y, z, w], radians. */
function quatAngle(a, b) {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, dot));
}

/**
 * @param {object} ep an episode as `ActionLogger.stop` builds it
 * @returns {{spans:{t0:number,t1:number,reason:string}[], keptFrac:number, removedS:number, counts:object}}
 */
export function cleanEpisode(ep) {
  const frames = ep?.frames || [];
  const dur = ep?.duration || (frames.length ? frames[frames.length - 1].ts : 0);
  const raw = [];
  const counts = { tracker_jump: 0, camera_shake: 0, tracking_loss: 0 };

  // hands, per id, frame to frame
  const prevHand = new Map();
  let prevHead = null;
  let prevTs = 0;
  let lossStart = null;
  for (const f of frames) {
    const dt = Math.max(1e-3, f.ts - prevTs);
    for (const h of f.hands || []) {
      if (h.k === 'remote') continue;
      const p = prevHand.get(h.id);
      if (p) {
        const v = Math.hypot(h.p[0] - p[0], h.p[1] - p[1], h.p[2] - p[2]) / dt;
        if (v > JUMP_MPS) {
          raw.push({ t0: f.ts - MARGIN_S, t1: f.ts + MARGIN_S, reason: 'tracker_jump' });
          counts.tracker_jump++;
        }
      }
      prevHand.set(h.id, h.p);
    }
    if (f.head && prevHead && f.head.length >= 7) {
      const w = quatAngle(f.head.slice(3, 7), prevHead.slice(3, 7)) / dt;
      if (w > SHAKE_RPS) {
        raw.push({ t0: f.ts - MARGIN_S, t1: f.ts + MARGIN_S, reason: 'camera_shake' });
        counts.camera_shake++;
      }
    }
    prevHead = f.head;
    const skel = (f.hands || []).some((h) => h.k !== 'remote' && h.j?.length);
    if (!skel) {
      if (lossStart === null) lossStart = f.ts;
    } else if (lossStart !== null) {
      if (f.ts - lossStart >= LOSS_S) {
        raw.push({ t0: lossStart, t1: f.ts, reason: 'tracking_loss' });
        counts.tracking_loss++;
      }
      lossStart = null;
    }
    prevTs = f.ts;
  }
  if (lossStart !== null && dur - lossStart >= LOSS_S && frames.length) {
    raw.push({ t0: lossStart, t1: dur, reason: 'tracking_loss' });
    counts.tracking_loss++;
  }

  // clamp and merge overlapping spans of the same reason
  raw.sort((a, b) => a.t0 - b.t0);
  const spans = [];
  for (const s of raw) {
    const t0 = Math.max(0, s.t0);
    const t1 = Math.min(dur || s.t1, s.t1);
    const last = spans[spans.length - 1];
    if (last && t0 <= last.t1 && last.reason === s.reason) last.t1 = Math.max(last.t1, t1);
    else spans.push({ t0, t1, reason: s.reason });
  }
  // total time under any span, without double counting overlaps across reasons
  let removed = 0;
  let cursor = -1;
  for (const s of [...spans].sort((a, b) => a.t0 - b.t0)) {
    const a = Math.max(s.t0, cursor);
    if (s.t1 > a) removed += s.t1 - a;
    cursor = Math.max(cursor, s.t1);
  }
  const keptFrac = dur > 0 ? Math.max(0, 1 - removed / dur) : 1;
  return {
    spans: spans.map((s) => ({ t0: r2(s.t0), t1: r2(s.t1), reason: s.reason })),
    keptFrac: r2(keptFrac),
    removedS: r2(removed),
    counts,
  };
}

/** Does a labelled segment overlap a cleaned span? For the annotation bench. */
export function segmentDirty(seg, clean) {
  return !!clean?.spans?.some((s) => s.t0 < seg.t1 && s.t1 > seg.t0);
}
