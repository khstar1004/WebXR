/**
 * 임무 후검토 for a field session: which stretches of what was recorded are
 * worth training on, and what they were.
 *
 * The recording says what happened; the dataset card and the event labels say
 * what the models saw. Neither says the one thing only a person who was there
 * can: *this stretch is a clean obstacle crossing, this one is the robot
 * losing the link where it should not have, and here is why*. The operations
 * console asks that with the twin's `app/aar-review.ts`; this is the same
 * review over a WebXR session's episodes.
 *
 * Ported, not reinvented: the review as **clips** (an interval, an outcome, a
 * cause, a natural-language instruction, a task family, tags), the TC 25-20 /
 * FM 7-0 narrative (intent, what happened, sustain, improve), the outcome and
 * cause vocabularies and the closed tag list, the machine *proposing* clips --
 * safety transitions, undelivered commands, mission legs, stalls, degraded
 * link and low power, each a run of at least 6 s, padded by the twin's pre-
 * and post-roll, plus the event detector's spans as seeds that suppress a
 * derived proposal they cover by 70 % -- ranked by the seconds of unreviewed
 * recording each would put under a verdict; trainability (judged, explained
 * unless a success, instructed, routed to a family); the eight gates, each
 * decided on a measured figure, none tickable by hand; sign-off refused while
 * any is red.
 *
 * Two rules the twin states and this keeps: a proposal never carries a
 * verdict, and never writes its own instruction -- the basis describes what
 * the console *observed*, an instruction says what the robot was *trying to
 * do*. The panel offers the episode's own task instruction (written by the
 * task's author) as a one-press starting point, which makes using it a choice
 * somebody made.
 *
 * This app's: a seed suppresses a derived proposal only on the same channel
 * (suggested cause) as well as by overlap -- without RTK the localization
 * drift span runs the whole episode and would otherwise swallow every other
 * proposal in it. And a clip lives inside one episode (seconds on its clock), and its
 * task family is that episode's task class (`Taxonomy.js`) -- here every
 * stretch belongs to a defined task, which a console field clip does not.
 *
 * Pure: no DOM, no clock (times are passed in).
 */

import { episodeEvents } from './TwinEvents.js';

export const AAR_OUTCOMES = ['SUCCESS', 'PARTIAL', 'FAILURE', 'ABORTED'];
export const AAR_OUTCOME_LABELS = { SUCCESS: '성공', PARTIAL: '부분 성공', FAILURE: '실패', ABORTED: '중단', UNLABELED: '미판정' };
export const AAR_CAUSES = ['PERCEPTION', 'PLANNING', 'CONTROL', 'LOCALIZATION', 'COMMS', 'POWER', 'COMPUTE', 'SAFETY', 'OPERATOR', 'ENVIRONMENT'];
export const AAR_CAUSE_LABELS = { PERCEPTION: '인지', PLANNING: '경로 계획', CONTROL: '기동 제어', LOCALIZATION: '측위', COMMS: '통신', POWER: '전력', COMPUTE: '연산', SAFETY: '안전 장치', OPERATOR: '운용자 판단', ENVIRONMENT: '지형·환경', NONE: '해당 없음' };
export const AAR_TAGS = [
  { id: 'obstacle-tree', label: '수목 장애', group: '지형' },
  { id: 'obstacle-structure', label: '구조물 장애', group: '지형' },
  { id: 'slope', label: '경사 기동', group: '지형' },
  { id: 'soft-ground', label: '연약 지반', group: '지형' },
  { id: 'narrow-pass', label: '협로 통과', group: '지형' },
  { id: 'route-refused', label: '경로 거부', group: '기동' },
  { id: 'route-replan', label: '경로 재계획', group: '기동' },
  { id: 'deadlock', label: '상호 정지', group: '기동' },
  { id: 'extraction', label: '탈출 기동', group: '기동' },
  { id: 'handover', label: '권한 인계', group: '운용' },
  { id: 'teleop', label: '원격 개입', group: '운용' },
  { id: 'group-command', label: '군집 명령', group: '운용' },
  { id: 'vla-plan', label: '자연어 계획', group: '운용' },
  { id: 'casualty', label: '환자 후송', group: '임무' },
  { id: 'charging', label: '충전 전환', group: '임무' },
  { id: 'recon', label: '정찰', group: '임무' },
  { id: 'relay', label: '중계 전개', group: '임무' },
  { id: 'link-loss', label: '링크 상실', group: '통신' },
  { id: 'queued-command', label: '명령 지연', group: '통신' },
];
const TAG_IDS = new Set(AAR_TAGS.map((t) => t.id));

export const MIN_CLIP_S = 2;
export const CLIP_PRE_ROLL_S = 12;
export const CLIP_POST_ROLL_S = 18;
export const CONDITION_MIN_S = 6;
export const STALL_SPEED_MPS = 0.08;
export const MIN_LEG_S = 8;
export const SEED_SUPPRESSION_RATIO = 0.7;
export const COVERAGE_TARGET_PERCENT = 80;
const MIN_DIRECT_LINK_QUALITY = 80;
const BATTERY_CRITICAL = 25;

const overlap = (a, b) => Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
function mergeIntervals(list) {
  const out = [];
  for (const iv of [...list].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && iv.from <= last.to) last.to = Math.max(last.to, iv.to);
    else out.push({ ...iv });
  }
  return out;
}
/** Maximal runs of frames satisfying a predicate, as [from, to] seconds. */
function runsWhere(frames, pred) {
  const runs = [];
  let open = null;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (pred(f, i)) {
      if (open) open.to = f.ts;
      else open = { from: f.ts, to: f.ts };
    } else if (open) {
      runs.push(open);
      open = null;
    }
  }
  if (open) runs.push(open);
  return runs;
}

/** Ground speed at each frame, from the head's track. */
function speeds(frames) {
  return frames.map((f, i) => {
    const p = frames[i - 1];
    if (!p || !f.head || !p.head || f.ts <= p.ts) return 0;
    return Math.hypot(f.head[0] - p.head[0], f.head[2] - p.head[2]) / (f.ts - p.ts);
  });
}

/**
 * Everything one episode's recording says is worth a look. Arrives with a
 * suggested cause, never a verdict, never an instruction.
 */
export function episodeProposals(ep) {
  const frames = ep.frames || [];
  const events = ep.events || [];
  const end = ep.duration ?? frames.at(-1)?.ts ?? 0;
  const out = [];
  const push = (p) => {
    const from = Math.max(0, p.from);
    const to = Math.min(end, p.to);
    if (to - from < MIN_CLIP_S) return;
    out.push({ ...p, episodeId: ep.id, from: Math.round(from * 100) / 100, to: Math.round(to * 100) / 100, tags: (p.tags || []).filter((t) => TAG_IDS.has(t)) });
  };
  // A -- a safety transition: a hazard met or a gate moved.
  for (const e of events) {
    if (e.e !== 'safety' || e.d?.edge !== 'RAISED') continue;
    push({ key: `${ep.id}:safety:${e.ts}`, from: e.ts - CLIP_PRE_ROLL_S, to: e.ts + CLIP_POST_ROLL_S, title: `안전 · ${e.d.ko ?? e.d.code}`, basis: `안전 채널 기록 · ${e.d.detail ?? e.d.code}`, cause: 'SAFETY', tags: e.d.code === 'LINK_LOSS' ? ['link-loss'] : [] });
  }
  // B -- commands that could not be delivered (out of contact under lost comms).
  for (const r of runsWhere(frames, (f) => f.lc && f.lc[2] === 0)) {
    if (r.to - r.from < CONDITION_MIN_S) continue;
    push({ key: `${ep.id}:command:${r.from}`, from: r.from - CLIP_PRE_ROLL_S, to: r.to + CLIP_POST_ROLL_S, title: '명령 전달 불가 구간', basis: `교신 두절 ${Math.round(r.to - r.from)}초 · 명령 미전달`, cause: 'COMMS', tags: ['queued-command'] });
  }
  // C -- mission legs: a casualty dispatch to its handover, a charge run to its return.
  const legs = [['casualty', 'dispatch', 'arrive', 'casualty', '환자 후송 구간'], ['charge', 'OPENED', 'RETURNED', 'charging', '충전 전환 구간']];
  for (const [name, open, close, tag, title] of legs) {
    let start = null;
    for (const e of events) {
      if (e.e !== name) continue;
      const k = e.d?.kind;
      if (k === open) start = e;
      else if (k === close && start) {
        if (e.ts - start.ts >= MIN_LEG_S) push({ key: `${ep.id}:leg:${name}:${start.ts}`, from: start.ts - 2, to: e.ts + 4, title, basis: `${name} ${open} → ${close} · ${Math.round(e.ts - start.ts)}초`, cause: 'NONE', tags: [tag] });
        start = null;
      }
    }
  }
  // D -- stopped at a moving actor's STOP distance or worse.
  const v = speeds(frames);
  for (const r of runsWhere(frames, (f, i) => f.px && f.px[0] >= 3 && v[i] < STALL_SPEED_MPS)) {
    if (r.to - r.from < CONDITION_MIN_S) continue;
    push({ key: `${ep.id}:stall:${r.from}`, from: r.from - CLIP_PRE_ROLL_S, to: r.to + 6, title: '정지 구간', basis: `근접 감시 정지 ${Math.round(r.to - r.from)}초 · 속도 ${STALL_SPEED_MPS} m/s 미만`, cause: 'ENVIRONMENT', tags: ['deadlock'] });
  }
  // E -- a link under direct, and a robot pack at or under critical.
  for (const r of runsWhere(frames, (f) => f.m && f.m[10] >= 0 && f.m[10] < MIN_DIRECT_LINK_QUALITY)) {
    if (r.to - r.from < CONDITION_MIN_S) continue;
    push({ key: `${ep.id}:link:${r.from}`, from: r.from - 4, to: r.to + 4, title: '링크 저하 구간', basis: `링크 ${MIN_DIRECT_LINK_QUALITY}% 미만 ${Math.round(r.to - r.from)}초 · 저장 후 전달 구간`, cause: 'COMMS', tags: ['link-loss'] });
  }
  for (const r of runsWhere(frames, (f) => f.en && f.en[1] / 10 <= BATTERY_CRITICAL)) {
    if (r.to - r.from < CONDITION_MIN_S) continue;
    push({ key: `${ep.id}:power:${r.from}`, from: r.from - 4, to: r.to + 4, title: '저전력 기동', basis: `잔량 ${BATTERY_CRITICAL}% 이하 ${Math.round(r.to - r.from)}초`, cause: 'POWER', tags: ['charging'] });
  }
  // Seeds: the event detector's spans, already cut to their cards' windows.
  const CAUSE_OF = { MOB: 'ENVIRONMENT', RDY: 'POWER', COM: 'COMMS', PER: 'PERCEPTION' };
  const seeds = [];
  for (const s of episodeEvents(ep)) {
    const before = out.length;
    push({ key: `${ep.id}:event:${s.code}:${s.start_s}`, from: s.capture[0], to: s.capture[1], title: `${s.name} (${s.code})`, basis: `사건 탐지 · ${s.detail} · 신뢰도 ${s.confidence}`, cause: s.code === 'RDY_LOCALIZATION_DRIFT' ? 'LOCALIZATION' : CAUSE_OF[s.code.slice(0, 3)] ?? 'NONE', tags: s.code.startsWith('COM_') ? ['link-loss'] : s.code === 'MOB_SLOPE_UNSAFE' ? ['slope'] : [], eventCode: s.code });
    if (out.length > before) seeds.push(out.at(-1));
  }
  // A seed replaces a derived proposal about the same thing: overlap, and the
  // same channel (suggested cause). Overlap alone let a run-long localization
  // drift -- every run without RTK -- erase an unrelated safety raise.
  return out.filter((p) => p.eventCode || !seeds.some((s) => s.cause === p.cause && overlap(p, s) / Math.max(1e-9, p.to - p.from) >= SEED_SUPPRESSION_RATIO));
}

/**
 * The session's proposals, each scored by the seconds of recording it would
 * put under a verdict that no clip already covers; best first.
 */
export function proposeClips(episodes, clips = []) {
  const all = episodes.flatMap((ep) => episodeProposals(ep));
  const seen = new Set();
  const out = [];
  for (const p of all) {
    if (seen.has(p.key)) continue;
    seen.add(p.key);
    const mine = mergeIntervals(clips.filter((c) => c.episodeId === p.episodeId).map((c) => ({ from: c.from, to: c.to })));
    const already = mine.reduce((n, b) => n + overlap(b, p), 0);
    const span = p.to - p.from;
    out.push({ ...p, covered: span > 0 ? Math.min(1, already / span) : 1, score: Math.max(0, span - already) });
  }
  return out.sort((a, b) => b.score - a.score || a.from - b.from);
}

/* ---- the review ------------------------------------------------------------ */

export function createReview({ id, siteId, siteName = '', operator = '', at }) {
  return { id, siteId, siteName, operator, clips: [], sequence: 0, intent: '', narrative: '', sustain: [], improve: [], signOff: null, createdAt: at, updatedAt: at };
}

/** Accept a proposal as a clip: unlabeled, no instruction, the episode's task family. */
export function acceptProposal(review, p, action, at) {
  if (review.clips.some((c) => c.key === p.key)) return review;
  const seq = review.sequence + 1;
  const clip = { id: `CLIP-${String(seq).padStart(3, '0')}`, key: p.key, episodeId: p.episodeId, from: p.from, to: p.to, title: p.title, basis: p.basis, instruction: '', outcome: 'UNLABELED', cause: p.cause ?? 'NONE', action: action ?? null, tags: [...(p.tags || [])], eventCode: p.eventCode ?? null, origin: 'PROPOSED', note: '', createdAt: at, updatedAt: at };
  return { ...review, clips: [...review.clips, clip], sequence: seq, updatedAt: at };
}

export function updateClip(review, clipId, patch, at) {
  return { ...review, clips: review.clips.map((c) => (c.id === clipId ? { ...c, ...patch, tags: (patch.tags ?? c.tags).filter((t) => TAG_IDS.has(t)), updatedAt: at } : c)), updatedAt: at };
}

/** A verdict; a success needs no cause. */
export const judgeClip = (review, clipId, outcome, cause, at) => updateClip(review, clipId, { outcome, cause: outcome === 'SUCCESS' ? 'NONE' : cause }, at);
export const isLabeled = (c) => c.outcome !== 'UNLABELED';
export const isTrainable = (c) => isLabeled(c) && c.instruction.trim().length > 0 && !!c.action && (c.outcome === 'SUCCESS' || c.cause !== 'NONE');

/** What in the session demanded a look: safety raises and event-detector spans (at their peak). */
export function notableMoments(episodes) {
  const out = [];
  for (const ep of episodes) {
    for (const e of ep.events || []) if (e.e === 'safety' && e.d?.edge === 'RAISED') out.push({ episodeId: ep.id, at: e.ts, what: e.d.code });
    for (const s of episodeEvents(ep)) out.push({ episodeId: ep.id, at: s.peak_s, what: s.code });
  }
  return out;
}

export function reviewCoverage(review, episodes) {
  const notable = notableMoments(episodes);
  const inClip = (m) => review.clips.some((c) => c.episodeId === m.episodeId && m.at >= c.from && m.at <= c.to);
  const covered = notable.filter(inClip).length;
  const labeled = review.clips.filter(isLabeled);
  const trainable = review.clips.filter(isTrainable);
  return {
    clips: review.clips.length,
    labeled: labeled.length,
    trainable: trainable.length,
    trainableSeconds: Math.round(trainable.reduce((n, c) => n + (c.to - c.from), 0)),
    notableEvents: notable.length,
    coveredEvents: covered,
    eventPercent: notable.length ? Math.round((covered / notable.length) * 100) : 100,
  };
}

export function reviewTally(review) {
  const outcomes = { SUCCESS: 0, PARTIAL: 0, FAILURE: 0, ABORTED: 0, UNLABELED: 0 };
  const causes = Object.fromEntries([...AAR_CAUSES, 'NONE'].map((c) => [c, 0]));
  for (const c of review.clips) {
    outcomes[c.outcome]++;
    causes[c.cause]++;
  }
  return { outcomes, causes };
}

/** The twin's eight gates, each decided on the figure it reports. */
export function reviewGates(review, cov) {
  const unexplained = review.clips.filter((c) => isLabeled(c) && c.outcome !== 'SUCCESS' && c.cause === 'NONE');
  const uninstructed = review.clips.filter((c) => !c.instruction.trim());
  const unrouted = review.clips.filter((c) => !c.action);
  const narrative = !!review.intent.trim() && !!review.narrative.trim() && (review.sustain.length > 0 || review.improve.length > 0);
  return [
    { id: 'CLIPPED', label: '구간 지정', pass: cov.clips > 0, measured: `${cov.clips}건` },
    { id: 'LABELED', label: '판정 완료', pass: cov.clips > 0 && cov.labeled === cov.clips, measured: `${cov.labeled}/${cov.clips}` },
    { id: 'EXPLAINED', label: '원인 지정', pass: unexplained.length === 0, measured: `${unexplained.length}건 누락` },
    { id: 'INSTRUCTED', label: '지시문 작성', pass: cov.clips > 0 && uninstructed.length === 0, measured: `${uninstructed.length}건 누락` },
    { id: 'ROUTED', label: '작업 유형', pass: cov.clips > 0 && unrouted.length === 0, measured: `${unrouted.length}건 누락` },
    { id: 'COVERAGE', label: '주요 사건 반영', pass: cov.eventPercent >= COVERAGE_TARGET_PERCENT, measured: `${cov.eventPercent}% (${cov.coveredEvents}/${cov.notableEvents})` },
    { id: 'NARRATIVE', label: '검토 기술', pass: narrative, measured: narrative ? '작성' : '미작성' },
    { id: 'SIGNED', label: '지휘관 서명', pass: !!review.signOff, measured: review.signOff ? review.signOff.by : '미서명' },
  ];
}

export const canSignOff = (gates) => gates.filter((g) => g.id !== 'SIGNED').every((g) => g.pass);

export function signReview(review, by, note, at, gates) {
  if (!canSignOff(gates)) return review;
  return { ...review, signOff: { by, at, note }, updatedAt: at };
}

/** The review as one record: what was judged, what can be trained on, what still blocks it. */
export function buildAarPackage(review, episodes) {
  const cov = reviewCoverage(review, episodes);
  const gates = reviewGates(review, cov);
  return {
    kind: 'aar',
    version: 1,
    doctrine: 'TC 25-20 / FM 7-0 (intent, what happened, sustain, improve)',
    source: 'ufs-physical-ai-operations aar-review.ts',
    review: { id: review.id, site: review.siteId, operator: review.operator, intent: review.intent, narrative: review.narrative, sustain: review.sustain, improve: review.improve, sign_off: review.signOff },
    coverage: cov,
    tally: reviewTally(review),
    gates,
    trainable: canSignOff(gates) && !!review.signOff,
    clips: review.clips.map((c) => ({ ...c, trainable: isTrainable(c) })),
  };
}

/**
 * The session's review, kept apart from the recording it judges (which is
 * never edited) and saved in the browser like the incident reviews.
 */
export class AarReviewStore {
  constructor({ storage = null, key = 'aaf.aar-review.v1', siteId = '', siteName = '', operator = '' } = {}) {
    this.storage = storage;
    this.key = key;
    this._listeners = [];
    let saved = null;
    try {
      saved = JSON.parse((this.storage || localStorage).getItem(this.key) || 'null');
    } catch {
      /* private mode / node */
    }
    this.review = saved && saved.clips ? saved : createReview({ id: `AAR-${Date.now().toString(36)}`, siteId, siteName, operator, at: Date.now() });
  }

  on(fn) {
    this._listeners.push(fn);
  }

  set(review) {
    this.review = review;
    try {
      (this.storage || localStorage).setItem(this.key, JSON.stringify(review));
    } catch {
      /* private mode / node */
    }
    this._listeners.forEach((f) => f(review));
    return review;
  }
}
