/**
 * Smoke test for the data layer, in Node: episode grading and the automatic
 * segmentation, driven with synthetic episodes whose faults are known.
 *
 *   node dev/data-smoke.mjs
 */
import { scoreEpisode, gradeHistogram } from '../src/data/Quality.js';
import { autoSegments, qualityReport } from '../src/data/Annotations.js';
import { cleanEpisode, segmentDirty } from '../src/data/AutoClean.js';
import { classOf, describeClass, datasetCode, CLASS_CODES, TASK_CLASS, MISSION_TASKS, DEFENCE_TASK_TAXONOMY, missionOf } from '../src/data/Taxonomy.js';
import { buildEpisodeCard, buildSessionCard, cardMarkdown, cardRows, outcomeContext, environmentContext } from '../src/data/DatasetCard.js';
import { QuestBoard, QUESTS } from '../src/data/Quests.js';
import { FIELD_TASKS } from '../src/tasks/field/index.js';
import { TASKS as INDOOR_TASKS } from '../src/tasks/index.js';
import { ScenarioDirector } from '../src/data/ScenarioDirector.js';
import { coverageMatrix, episodeCoverage, incidentResponse } from '../src/data/Coverage.js';
import { CollectionCampaign } from '../src/data/Campaign.js';
import { IncidentReviewStore, incidentRows } from '../src/data/IncidentReview.js';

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

/* ---- auto-clean --------------------------------------------------------- */
const cleanGood = cleanEpisode(synth());
check('a clean run keeps every second', cleanGood.spans.length === 0 && cleanGood.keptFrac === 1);
const cleanJumpy = cleanEpisode(synth({ jumps: [60, 61, 180] }));
check('tracker jumps become excluded spans with a margin', cleanJumpy.counts.tracker_jump >= 2 && cleanJumpy.spans.every((s) => s.t1 - s.t0 >= 0.39) && cleanJumpy.keptFrac < 1, `${cleanJumpy.spans.length} spans, kept ${cleanJumpy.keptFrac}`);
check('...and the frames stay in the file', synth({ jumps: [60] }).frames.length === synth().frames.length);
const shaky = synth();
for (let i = 90; i < 96; i++) shaky.frames[i].head = [0, 1.6, 0, ...(i % 2 ? [0, 0.7071, 0, 0.7071] : [0, 0, 0, 1])];
const cleanShaky = cleanEpisode(shaky);
check('a head whipping round is camera shake', cleanShaky.counts.camera_shake > 0 && cleanShaky.spans.some((s) => s.reason === 'camera_shake'));
const lossy = synth();
for (let i = 120; i < 150; i++) lossy.frames[i].hands = [];
const cleanLossy = cleanEpisode(lossy);
const loss = cleanLossy.spans.find((s) => s.reason === 'tracking_loss');
check('a second without a skeleton is a tracking loss', !!loss && loss.t0 >= 3.9 && loss.t1 <= 5.1, loss ? `${loss.t0}-${loss.t1}` : 'none');
check('a segment over a cleaned span is marked dirty', segmentDirty({ t0: 4.2, t1: 4.6 }, cleanLossy) && !segmentDirty({ t0: 1, t1: 2 }, cleanLossy));

/* ---- taxonomy ------------------------------------------------------------- */
check('every field task names a class that exists', FIELD_TASKS.every((t) => CLASS_CODES.includes(t.taxonomy)), FIELD_TASKS.map((t) => t.taxonomy).join(' '));
check('the field covers all three series', new Set(FIELD_TASKS.map((t) => t.taxonomy[0])).size === 3);
check('every indoor bay is filed', Object.keys(TASK_CLASS).length === 8 && Object.values(TASK_CLASS).every((c) => CLASS_CODES.includes(c)));
check('a class describes its series', describeClass('M001')?.domain === '군수' && describeClass('L003')?.seriesEn === 'Locomotion');
check('the dataset code reads like the reference platform', datasetCode('M001') === '[군수-M001]' && datasetCode('W002') === '[전술-W002]');
check('classOf accepts a spec or an id', classOf(FIELD_TASKS[4]) === 'M001' && classOf('t07_maintenance') === 'M003' && classOf('nope') === null);
const executable = [...INDOOR_TASKS, ...FIELD_TASKS];
check('all 16 executable stations map to an official mission row', executable.length === 16 && executable.every((t) => missionOf(t)), `${executable.length}/16`);
check('official task identifiers follow the supplied scheme', Object.values(MISSION_TASKS).every((m) => /^[BCN]-[HDQU]\d{3}$/.test(m.officialId)));
check('every mission defines sequence, modules, metrics and stop criteria', Object.values(MISSION_TASKS).every((m) => m.sequence.length >= 5 && m.sensors.length && m.metrics.length && m.stop.length));
check('the supplied taxonomy totals remain explicit', DEFENCE_TASK_TAXONOMY.total === 216 && Object.values(DEFENCE_TASK_TAXONOMY.platforms).reduce((a, b) => a + b, 0) === 216 && Object.values(DEFENCE_TASK_TAXONOMY.categories).reduce((a, b) => a + b, 0) === 216);
check('the two taxonomy axes remain separate', missionOf('f01_patrol').officialId === 'B-H018' && classOf(FIELD_TASKS[0]) === 'L001');
const envCoverage = environmentContext([{
  environment: { preset: 'clear', visibility_m: 420, rain: 0, dust: 0, wind: 0.2 },
  frames: [
    { env: { preset: 'clear', visibility_m: 420, rain: 0, dust: 0, wind: 0.2 } },
    { env: { preset: 'clear', event: 'whiteout', visibility_m: 9, rain: 0, dust: 1, wind: 0.8 } },
  ],
  events: [{ e: 'environment_change', d: { event: 'whiteout' } }],
}]);
check('environment coverage exposes low-visibility samples', envCoverage.min_visibility_m === 9 && envCoverage.events.includes('whiteout') && envCoverage.changes === 1);

/* ---- repeatable scenario + collection coverage ---------------------------- */
const scenarioEvents = [];
const fakeTerrain = {
  weather: { preset: 'clear' },
  conditionEvent: null,
  setConditions(id) { this.weather.preset = id; return true; },
  triggerConditionEvent(id, duration) { this.conditionEvent = { id, duration, remaining: duration }; return true; },
  clearConditionEvent() { this.conditionEvent = null; return true; },
};
const scenarioLogger = {
  recording: true,
  t: 0,
  event(e, d) { scenarioEvents.push({ e, d }); },
};
const director = new ScenarioDirector({ terrain: fakeTerrain, logger: scenarioLogger });
director.select('visibility');
const scenarioEntry = { spec: { id: 'f01_patrol' }, ctx: { run: { seed: 1234 } } };
const plan = director.prepare(scenarioEntry);
const scenarioTasks = { active: scenarioEntry, stepIndex: 0, time: 1.2 };
director.update(1 / 30, scenarioTasks);
scenarioLogger.t = scenarioTasks.time = 1.9;
director.acknowledge('continue', scenarioTasks.time);
fakeTerrain.conditionEvent = null;
scenarioLogger.t = scenarioTasks.time = 9.3;
director.update(1 / 30, scenarioTasks);
const scenarioReport = director.finish('success', scenarioTasks.time);
check('a scenario plan is deterministic and starts at its scheduled task step', plan.id === 'SCN-0A6DC825' && scenarioReport.injected === 1 && scenarioReport.incidents[0].event === 'whiteout', plan.id);
check('scenario response lifecycle and latency are explicit', scenarioEvents.map((x) => x.d.state).filter(Boolean).join('>') === 'candidate>corroborated>acknowledged>responding>resolved>review' && scenarioReport.incidents[0].ack_latency_s === 0.7);
director.assign({ taskId: 'f01_patrol', profileId: 'visibility', policyId: 'operational', policyLabel: '운용 수집', policyTarget: 3, reason: 'B-H018 · 상황 0/3' });
const assignedPlan = director.prepare(scenarioEntry);
check('a campaign assignment is consumed into the immutable scenario plan', assignedPlan.campaign?.policyId === 'operational' && assignedPlan.campaign?.policyTarget === 3 && director.state.assignment === null);

const baseCoverageEp = { task: 'f01_patrol', result: 'success', quality: { grade: 'A' }, environment: { visibility_m: 420 }, frames: [], events: [] };
const degradedCoverageEp = { task: 'f01_patrol', result: 'success', quality: { grade: 'A' }, environment: { visibility_m: 55 }, frames: [], events: [] };
const incidentCoverageEp = {
  task: 'f01_patrol', result: 'success', quality: { grade: 'A' }, environment: { visibility_m: 120 },
  frames: [{ env: { visibility_m: 9, event: 'whiteout' } }], events: [],
  scenarioReport: { incidents: [{ event: 'whiteout', ack_required: true, acknowledged_s: 1.9, ack_latency_s: 0.7 }] },
};
const matrix = coverageMatrix([baseCoverageEp, degradedCoverageEp, incidentCoverageEp], [{ id: 'f01_patrol', title: '경계 순찰', mission: { officialId: 'B-H018' } }]);
check('mission-condition coverage requires five distinct evidence gates', matrix.completeSlots === 5 && matrix.readyTasks === 1 && matrix.rows[0].officialId === 'B-H018');
check('episode coverage distinguishes degraded and resilient incident runs', episodeCoverage(degradedCoverageEp).degraded && episodeCoverage(incidentCoverageEp).resilient);
const response = incidentResponse([incidentCoverageEp]);
check('incident response aggregates acknowledgement and resilience', response.incidents === 1 && response.acknowledged === 1 && response.median_ack_s === 0.7 && response.resilient_completions === 1);
const operationalMatrix = coverageMatrix([baseCoverageEp, degradedCoverageEp, incidentCoverageEp], [{ id: 'f01_patrol', title: '경계 순찰' }], { target: 3 });
check('operational coverage requires repeated evidence, not one checkmark', operationalMatrix.score === 33 && operationalMatrix.readyTasks === 0 && operationalMatrix.targetUnits === 15, `${operationalMatrix.score}%`);
let assigned = null;
const campaign = new CollectionCampaign({
  logger: { archive: [baseCoverageEp] },
  specs: [{ id: 'f01_patrol', title: '경계 순찰', mission: { officialId: 'B-H018' } }],
  siteId: 'unit',
  storage: { getItem: () => null, setItem() {} },
  scenarioDirector: { available: true, assign(a) { assigned = a; return true; } },
});
const assignment = campaign.assign();
check('the campaign planner assigns the largest evidence deficit', assignment?.taskId === 'f01_patrol' && assignment.profileId === 'visibility' && assignment.policyTarget === 3 && assigned?.reason.includes('B-H018'), JSON.stringify(assignment));

const reviewStorage = { value: '{}', getItem() { return this.value; }, setItem(_k, v) { this.value = v; } };
const reviewStore = new IncidentReviewStore({ storage: reviewStorage, key: 'unit.review' });
const reviewedEp = { ...incidentCoverageEp, id: 'ep-review', title: '경계 순찰', scenario: { profileId: 'visibility' }, mission: { officialId: 'B-H018' }, scenarioReport: { incidents: [{ id: 'VIS-LOSS-01', event: 'whiteout', started_s: 1.2, acknowledged_s: 1.9, ack_latency_s: 0.7, resolution: 'timer' }] } };
reviewStore.cycleValidity('ep-review', 'VIS-LOSS-01');
reviewStore.cycleResponse('ep-review', 'VIS-LOSS-01');
const reviewSummary = reviewStore.summary([reviewedEp]);
check('human AAR labels remain separate and complete the review gate', reviewSummary.reviewed === 1 && reviewSummary.valid === 1 && reviewSummary.effective === 1 && incidentRows([reviewedEp], reviewStore)[0].review.reviewedAt);

/* ---- dataset card ---------------------------------------------------------- */
const fakeSite = {
  spec: { id: 'yangpyeong', kind: 'terrain', spawn: [432, 40] },
  groundY: () => 8.8,
  slopeAt: () => 0.1,
  surfaceAt: () => 'mud',
};
const session = { unit: '제3사단 데이터라벨링분대', day: 3, t0: Date.now() - 20 * 60000 };
const shellEp = { ...synth({ events: [ev(2, 'task_custom', { name: 'slip', object: 'shell0' }), ev(2.1, 'error', { reason: 'x' })] }), id: 'f05_shell-abc', task: 'f05_shell', started: '2026-09-16T00:00:00Z', outcome: 'recovered', hz: 30, action_space: { model: 'unitree_g1' }, seed: 7, tier: 0 };
shellEp.scenario = { id: 'SCN-DEMO', profileId: 'visibility', label: '시야 상실 대응' };
shellEp.scenarioReport = { status: 'review', incidents: [{ event: 'whiteout', ack_required: true, acknowledged_s: 2.8, ack_latency_s: 0.8 }] };
shellEp.quality = scoreEpisode(shellEp);
shellEp.clean = cleanEpisode(shellEp);
const ctx = {
  site: fakeSite, siteId: 'yangpyeong', weather: { id: 'rain', ko: '우천', en: 'rain' },
  engine: { mode: 'desktop' }, hands: { xrHands: [] }, logger: { archive: [shellEp], interval: 1 / 30 },
  annotations: { get: () => ({ segments: [1, 2, 3] }) }, session,
  specOf: (id) => FIELD_TASKS.find((t) => t.id === id) || null,
  stationOf: () => ({ x: 458, z: 86 }),
};
const card = buildEpisodeCard(shellEp, ctx);
check('the episode card carries the five blocks', ['basic', 'context', 'sensors', 'structure', 'outcome'].every((k) => card[k]));
check('the episode card carries official mission governance', card.basic.official_task_id === 'B-H024' && card.mission.sequence.length >= 5 && card.mission.metrics.length && card.mission.stop.length && card.mission.implementation === 'executable_analogue');
check('required modules are not misreported as recorded channels', card.sensors.required_modules.includes('RGB-D') && !card.sensors.channels.some((c) => /카메라 5채널/.test(c)) && /내장하지 않음/.test(card.sensors.limitations));
check('...titled by its class', card.basic.code === '[군수-M001]' && /155mm/.test(card.basic.name) && card.basic.unit === session.unit);
check('...with the load and the mud', card.context.load_kg === 43 && card.context.terrain.surface === 'mud' && card.context.terrain.slope_deg === 5.7 && card.context.weather.id === 'rain');
check('...the fatigue proxy', card.context.fatigue.day === 3 && card.context.fatigue.session_min >= 20);
check('...and the recovery it holds', card.outcome.recovered === 1 && card.outcome.slips === 1 && card.outcome.faults === 1 && card.outcome.recoveryFrac === 100);
check('...and the scenario response it holds', card.context.scenario.id === 'SCN-DEMO' && card.context.response.acknowledged === 1 && card.context.response.median_ack_s === 0.8);
check('the clean pass is on the card', card.structure.clean && card.structure.clean.kept_frac === 1);
const sc = buildSessionCard(ctx);
check('the session card aggregates', sc.kind === 'session' && sc.outcome.runs === 1 && sc.basic.byClass.M001 === 1 && sc.structure.episodes === 1);
const md = cardMarkdown(card);
check('the card renders as Markdown with every block', ['## 기본 정보', '## 맥락 정보', '## 센서 제원', '## 데이터 구조', '## 성공 / 실패'].every((h) => md.includes(h)) && md.includes('우천') && md.includes('43 kg'));
check('...and as rows for a panel', cardRows(card).length >= 15 && cardRows(sc).some((r) => r[1] === '규모'));
check('outcomes count what they say', outcomeContext([shellEp, { ...shellEp, id: 'b', result: 'aborted', outcome: 'aborted' }]).aborted === 1);

/* ---- bounty board ----------------------------------------------------------- */
globalThis.localStorage = { _m: new Map(), getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } };
const board = new QuestBoard('yangpyeong');
check('every bounty names real tasks and classes', QUESTS.every((q) => q.taxonomy.every((c) => CLASS_CODES.includes(c)) && q.target > 0 && q.reward.mileage > 0));
check('the field board lists only field bounties', board.list.length >= 5 && board.list.every((q) => q.site === 'yangpyeong' && q.here));
check('a bounty can be accepted once', board.accept('Q-M001-03') && !board.accept('Q-M001-03'));
const goodEp = { ...shellEp, result: 'success', outcome: 'success', quality: { grade: 'A' } };
let m = board.match(goodEp, { weather: 'rain' });
check('a clean qualifying run counts', m.length === 1 && m[0].count === 1 && !m[0].completed);
m = board.match({ ...goodEp, quality: { grade: 'C' } });
check('a run under the grade floor does not', m.length === 0 && board.get('Q-M001-03').count === 1);
m = board.match({ ...goodEp, task: 'f01_patrol' });
check('a run of another task does not', m.length === 0);
for (let i = 0; i < 3; i++) m = board.match({ ...goodEp, id: 'g' + i });
check('the target alone is not enough when recovery is required', board.get('Q-M001-03').count === 4 && !board.get('Q-M001-03').done);
m = board.match({ ...goodEp, id: 'r', outcome: 'recovered' });
check('...a recovered run completes it and pays', m[0]?.completed === true && board.ledger.mileage === 150 && board.ledger.leave.length === 1, `mileage ${board.ledger.mileage}`);
const again = new QuestBoard('yangpyeong');
check('the board survives a reload', again.get('Q-M001-03').done && again.ledger.mileage === 150);
check('a finished bounty cannot be abandoned', !again.abandon('Q-M001-03'));

const failed = results.filter((r) => !r).length;
console.log(failed ? `\ndata smoke: ${failed} FAILURES` : '\nall data smoke tests passed');
process.exit(failed ? 1 : 0);
