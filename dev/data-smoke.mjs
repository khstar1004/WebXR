/**
 * Smoke test for the data layer, in Node: episode grading and the automatic
 * segmentation, driven with synthetic episodes whose faults are known.
 *
 *   node dev/data-smoke.mjs
 */
import { scoreEpisode, gradeHistogram } from '../src/data/Quality.js';
import { autoSegments, qualityReport } from '../src/data/Annotations.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};

/** A recording of a smooth hand, with faults injected on request. */
function synth({ dur = 10, hz = 30, jumps = [], noHands = false, freeze = 0, events = [], outcome = 'success', violations = [], idle = false } = {}) {
  const frames = [];
  for (let i = 0; i * (1 / hz) <= dur; i++) {
    const t = i / hz;
    let p = idle
      ? [0.2, 1.0, -0.5]
      : [0.3 * Math.sin(t), 1.0 + 0.1 * Math.cos(t * 0.7), -0.5 + 0.05 * t];
    if (freeze && t >= 4 && t < 4 + freeze) p = [0.3 * Math.sin(4), 1.0 + 0.1 * Math.cos(2.8), -0.3];
    if (jumps.includes(i)) p = [p[0] + 3, p[1], p[2]];
    const hand = { id: 'right', k: 'controller', p, q: [0, 0, 0, 1], g: 0, held: null };
    if (!noHands) hand.j = new Array(25 * 7).fill(0);
    frames.push({ t: 'f', ts: Math.round(t * 1e4) / 1e4, head: [0, 1.6, 0, 0, 0, 0, 1], hands: noHands ? [] : [hand], obj: {}, ctrl: {} });
  }
  return { id: 'ep', task: 't01', hz, duration: dur, result: outcome === 'aborted' ? 'aborted' : 'success', outcome, violations, frames, events };
}

/* ---- grading ---------------------------------------------------------- */
const good = scoreEpisode(synth());
check('a clean run grades A', good.grade === 'A' && good.flags.length === 0, `score ${good.score} ${good.flags.join(',')}`);

const short = scoreEpisode(synth({ dur: 2 }));
check('a two-second run is rejected', short.grade === 'X' && short.flags.includes('short'));

const blind = scoreEpisode(synth({ noHands: true }));
check('a run with no hands is rejected', blind.grade === 'X' && blind.flags.includes('no_hands'));

const jumpy = scoreEpisode(synth({ jumps: [60, 61, 120, 121, 180, 181] }));
check('tracker teleports are flagged and cost the grade', jumpy.flags.includes('tracking_jumps') && jumpy.grade !== 'A', `score ${jumpy.score} ${jumpy.grade}`);

const frozen = scoreEpisode(synth({ freeze: 1.0 }));
check('a frozen second is flagged', frozen.flags.includes('frozen'), `frozenMax ${frozen.metrics.frozenMax}`);

const lazy = scoreEpisode(synth({ idle: true }));
check('a run where the hand never moves is flagged idle', lazy.flags.includes('idle') && lazy.score < good.score, `score ${lazy.score}`);

const unsafe = scoreEpisode(synth({ outcome: 'aborted', violations: [{ kind: 'safety', reason: 'x', t: 3 }] }));
check('an aborted run with a safety fault is kept, graded down', unsafe.grade === 'C' && unsafe.flags.includes('safety') && unsafe.flags.includes('aborted'), `score ${unsafe.score}`);

const h = gradeHistogram([{ quality: good }, { quality: short }, { quality: jumpy }, { quality: unsafe }]);
check('histogram counts every grade', h.A === 1 && h.X === 1 && h.C === 1 && h.A + h.B + h.C + h.X === 4, JSON.stringify(h));

/* ---- segmentation ------------------------------------------------------ */
const ev = (ts, e, d) => ({ t: 'e', ts, e, d });
const ep = synth({
  events: [
    ev(1.0, 'grasp', { object: 'battery' }),
    ev(3.0, 'misalign', { object: 'battery', zone: 'bay' }),
    ev(3.5, 'error', { reason: 'x' }),
    ev(4.0, 'align', { object: 'battery', zone: 'bay' }),
    ev(5.0, 'snap', { object: 'battery', zone: 'bay', primitive: 'insert' }),
    ev(6.0, 'grasp', { object: 'plug' }),
    ev(7.0, 'snap', { object: 'plug', zone: 'port', primitive: 'plug' }),
    ev(8.0, 'grasp', { object: 'meter' }),
    ev(9.0, 'release', { object: 'meter' }),
    ev(9.5, 'press', { id: 'btn' }),
  ],
});
const segs = autoSegments(ep);
const find = (prim, obj) => segs.find((s) => s.primitive === prim && (!obj || s.object === obj));
const carry = find('carry', 'battery');
const align = find('align', 'battery');
const insert = find('insert', 'battery');
check('carry runs from the grasp to the first alignment contact', !!carry && carry.t0 === 1 && carry.t1 === 3, carry && `${carry.t0}-${carry.t1}`);
check('align runs from there to the seat', !!align && align.t0 === 3 && align.t1 === 5, align && `${align.t0}-${align.t1}`);
check('the seat is named by the socket (insert)', !!insert && insert.t1 > 5 && insert.t0 < 5);
check('a fault inside a span marks it', !!align?.error && !carry?.error);
check('a plug socket names its seat plug', !!find('plug', 'plug'));
check('a release closes a carry', !!find('carry', 'meter'));
check('a press is its own short span', !!find('press'));

const report = qualityReport({ instruction: 'pick the battery and insert it into the bay now', stream: { sync: 1, drop: 0 }, quality: short, segments: segs.map((s) => ({ ...s, reviewed: true })) });
check('a rejected episode is never trainable, however well labelled', report.trainable === false && report.grade === 'X');
const report2 = qualityReport({ instruction: 'pick the battery and insert it into the bay now', stream: { sync: 1, drop: 0 }, quality: good, segments: segs.map((s) => ({ ...s, reviewed: true })) });
check('...and a clean, labelled one is', report2.trainable === true && report2.grade === 'A');

const failed = results.filter((r) => !r).length;
console.log(failed ? `\ndata smoke: ${failed} FAILURES` : '\nall data smoke tests passed');
process.exit(failed ? 1 : 0);
