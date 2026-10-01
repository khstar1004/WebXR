import { PRIMITIVES, BRAND } from '../config.js';

/**
 * The annotation layer: what turns a recording into a labelled sample.
 *
 * An episode as the logger writes it is poses and events. What a training
 * pipeline actually consumes is that stream plus (a) one natural-language
 * instruction for the whole episode and (b) a segmentation of the timeline into
 * labelled action primitives. Both are produced here -- proposed automatically
 * from the events the world already emits, then corrected by the operator in
 * the headset, which is exactly the loop a human annotator runs in an MLOps
 * console, only from inside the data instead of beside it.
 */

/** Display name + colour for every primitive the factory can label. */
export const PRIMITIVE_INFO = {
  [PRIMITIVES.GRASP]: { ko: '잡기', color: '#8fd45f' },
  [PRIMITIVES.RELEASE]: { ko: '놓기', color: '#a09c86' },
  [PRIMITIVES.TRANSLATE]: { ko: '이동', color: '#d8c28a' },
  [PRIMITIVES.ROTATE]: { ko: '회전', color: '#d8c28a' },
  [PRIMITIVES.ALIGN]: { ko: '정렬', color: '#ffb02e' },
  [PRIMITIVES.INSERT]: { ko: '삽입', color: '#ffb02e' },
  [PRIMITIVES.EXTRACT]: { ko: '분리', color: '#ffb02e' },
  [PRIMITIVES.PLACE]: { ko: '배치', color: '#8fd45f' },
  [PRIMITIVES.CARRY]: { ko: '운반', color: '#d8c28a' },
  [PRIMITIVES.PRESS]: { ko: '누르기', color: '#ffd24a' },
  [PRIMITIVES.KNOB_TURN]: { ko: '노브 조작', color: '#ffd24a' },
  [PRIMITIVES.LATCH]: { ko: '잠금', color: '#ffd24a' },
  [PRIMITIVES.PLUG]: { ko: '체결', color: '#ffb02e' },
  [PRIMITIVES.SCREW]: { ko: '조임', color: '#ffb02e' },
  [PRIMITIVES.INSPECT]: { ko: '점검', color: '#c8703a' },
  [PRIMITIVES.CLASSIFY]: { ko: '판정', color: '#c8703a' },
  [PRIMITIVES.SORT]: { ko: '분류', color: '#c8703a' },
};

export const PRIMITIVE_KEYS = Object.keys(PRIMITIVE_INFO);

const EVENT_PRIMITIVE = {
  grasp: PRIMITIVES.GRASP,
  release: PRIMITIVES.RELEASE,
  snap: PRIMITIVES.PLACE,
  extract: PRIMITIVES.EXTRACT,
  press: PRIMITIVES.PRESS,
  knob_turn: PRIMITIVES.KNOB_TURN,
  latch: PRIMITIVES.LATCH,
  plug: PRIMITIVES.PLUG,
  screw: PRIMITIVES.SCREW,
  inspect: PRIMITIVES.INSPECT,
  classify: PRIMITIVES.CLASSIFY,
};

/**
 * Propose a segmentation of one episode.
 *
 * A grasp opens a span and the matching release or snap closes it -- that span
 * is the manipulation, and it is what a policy is actually asked to imitate.
 * Discrete acts (a press, a latch, a knob) become short spans of their own so
 * the timeline reads as a sentence rather than a scatter of dots.
 */
export function autoSegments(ep) {
  if (!ep) return [];
  const dur = ep.duration || 0;
  const out = [];
  const errors = (ep.events || []).filter((e) => e.e === 'error').map((e) => e.ts);
  let open = null;

  for (const e of ep.events || []) {
    const name = e.e;
    const ts = e.ts;
    const what = e.d?.object || e.d?.id || e.d?.tag || '';
    if (name === 'grasp') {
      if (open) {
        open.t1 = ts;
        out.push(open);
      }
      open = { t0: ts, t1: ts, primitive: PRIMITIVES.GRASP, object: what, auto: true, alignT0: null };
      continue;
    }
    // The socket refusing the part, or accepting its attitude: from the first
    // of these until the seat, the hand was aligning, not carrying. That is
    // the span the `align` primitive names, and it only exists as a label
    // because the world now measures it.
    if (open && (name === 'misalign' || name === 'align') && open.alignT0 === null) {
      open.alignT0 = ts;
      continue;
    }
    if (open && (name === 'release' || name === 'snap' || name === 'extract')) {
      open.object = open.object || what;
      if (name === 'snap') {
        // Seated. Split the hold into the carry and, if the socket cared
        // about attitude, the alignment before it; the seat itself is a short
        // span named by what the socket is for (insert / plug / place / ...).
        const seatPrim = SNAP_PRIMITIVE[e.d?.primitive] || PRIMITIVES.PLACE;
        if (open.alignT0 !== null && open.alignT0 > open.t0 + 0.15) {
          out.push({ ...open, t1: open.alignT0, primitive: PRIMITIVES.CARRY });
          out.push({ t0: open.alignT0, t1: ts, primitive: PRIMITIVES.ALIGN, object: open.object, auto: true });
        } else {
          out.push({ ...open, t1: ts, primitive: open.alignT0 !== null ? PRIMITIVES.ALIGN : seatPrim });
        }
        if (open.alignT0 !== null) {
          out.push({ t0: Math.max(open.t0, ts - 0.2), t1: ts + 0.3, primitive: seatPrim, object: open.object, auto: true });
        }
      } else {
        // Dropped, or pulled out of a fixture.
        out.push({ ...open, t1: ts, primitive: name === 'extract' ? PRIMITIVES.EXTRACT : PRIMITIVES.CARRY });
      }
      open = null;
      continue;
    }
    const prim = EVENT_PRIMITIVE[name];
    if (prim && !['grasp', 'release', 'snap', 'extract'].includes(name)) {
      out.push({ t0: Math.max(0, ts - 0.25), t1: ts + 0.35, primitive: prim, object: what, auto: true });
    }
  }
  if (open) {
    open.t1 = dur;
    open.primitive = PRIMITIVES.CARRY;
    out.push(open);
  }

  out.sort((a, b) => a.t0 - b.t0);
  return out.map((s, i) => {
    const t0 = round2(s.t0);
    const t1 = round2(Math.max(s.t1, s.t0 + 0.2));
    return {
      id: i,
      t0,
      t1,
      primitive: s.primitive,
      object: s.object || '',
      text: '',
      auto: true,
      reviewed: false,
      // A fault landed inside this span. The recovery that follows is the
      // part a policy trained only on clean runs has never seen, so it is
      // worth being able to find.
      error: errors.some((t) => t >= t0 && t <= t1),
    };
  });
}

/** What a seat is called, by what the socket was registered for. */
const SNAP_PRIMITIVE = {
  insert: PRIMITIVES.INSERT,
  plug: PRIMITIVES.PLUG,
  place: PRIMITIVES.PLACE,
  classify: PRIMITIVES.CLASSIFY,
  sort: PRIMITIVES.SORT,
};

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * What the recording itself was worth, measured once when it is filed: how
 * tightly the frame interval held to the target rate, and how often a frame
 * carried no hand skeleton at all. Both are properties of the stream, so they
 * are computed from the raw episode and then travel with the annotation --
 * the frames themselves are far too heavy to keep in local storage.
 */
export function streamMetrics(ep) {
  const frames = ep?.frames || [];
  const hz = ep?.hz || 30;
  let jitter = 0;
  let n = 0;
  for (let i = 1; i < frames.length; i++) {
    jitter += Math.abs(frames[i].ts - frames[i - 1].ts - 1 / hz);
    n++;
  }
  const sync = n ? Math.max(0, 1 - (jitter / n) * hz * 1.6) : 0;
  const dropped = frames.filter((f) => !f.hands?.some((h) => h.j?.length)).length;
  const drop = frames.length ? dropped / frames.length : 1;
  return { sync, drop };
}

/**
 * The four checks the console runs before a dataset is called trainable.
 * Every number here is measured off the episode itself -- nothing is decorative.
 */
export function qualityReport(ann) {
  const instruction = (ann?.instruction || '').trim();
  const segs = ann?.segments || [];

  // 1. prompt completeness -- a usable instruction names an object and an action
  const words = instruction.split(/\s+/).filter(Boolean).length;
  const prompt = Math.max(0, Math.min(1, words / 6));

  // 2/3. stream health, measured at record time
  const { sync = 0, drop = 1 } = ann?.stream || {};

  // 4. labelling -- segments a human has actually confirmed
  const reviewed = segs.filter((s) => s.reviewed).length;
  const labels = segs.length ? reviewed / segs.length : 0;

  // 5. the episode's own grade, from data/Quality.js
  const q = ann?.quality || null;
  const grade = q?.grade || null;

  return {
    rows: [
      { label: '프롬프트 완성도', value: pct(prompt), frac: prompt, color: '#8fd45f' },
      { label: '프레임 동기화', value: pct(sync), frac: sync, color: '#ffb02e' },
      { label: '관절 결측치', value: pct(drop), frac: 1 - drop, color: drop > 0.08 ? '#ffd24a' : '#8fd45f', invert: true },
      {
        label: '액션 레이블',
        value: segs.length ? `${reviewed}/${segs.length}` : '없음',
        frac: labels,
        color: labels >= 1 ? '#8fd45f' : '#ffd24a',
      },
    ],
    grade,
    score: q?.score ?? null,
    flags: q?.flags || [],
    trainable:
      prompt >= 0.5 && sync > 0.5 && drop < 0.25 && labels >= 0.999 && segs.length > 0 && grade !== 'X',
  };
}

const pct = (f) => `${Math.round(f * 100)}%`;

/**
 * Everything the operator has typed or labelled this session, keyed by episode.
 * Survives a reload so an exhibition machine does not lose a morning's work to
 * a stray refresh.
 */
export class AnnotationStore {
  constructor() {
    this.dataset = {
      name: `${BRAND.id}_ar07_pick_place`,
      robot: 'AR-07',
      facility: BRAND.en,
      format: 'JSONL → LeRobot v2',
      instruction: 'Pick the red block and place it in the right bin.',
      fps: 30,
      target: 5,
      options: { hub: true, private: false, optimized: true, warnings: true },
    };
    /** @type {Map<string, object>} */
    this.byEpisode = new Map();
    this.order = [];
    this._load();
    this._listeners = [];
  }

  on(fn) {
    this._listeners.push(fn);
  }
  _emit() {
    this._listeners.forEach((f) => f(this));
  }

  /** Register a freshly recorded episode and propose its segmentation. */
  attach(ep, spec) {
    if (!ep) return null;
    const ann = {
      id: ep.id,
      task: ep.task,
      title: spec?.title || ep.title || ep.task,
      duration: ep.duration,
      result: ep.result,
      rank: ep.rank,
      frames: ep.frames?.length || 0,
      events: ep.events?.length || 0,
      at: Date.now(),
      instruction: this.dataset.instruction,
      note: '',
      verdict: 'keep', // keep | redo
      stream: streamMetrics(ep),
      quality: ep.quality || null,
      segments: autoSegments(ep),
      _ep: ep,
    };
    this.byEpisode.set(ep.id, ann);
    this.order.push(ep.id);
    this.save();
    this._emit();
    return ann;
  }

  get(id) {
    return this.byEpisode.get(id) || null;
  }

  get list() {
    return this.order.map((id) => this.byEpisode.get(id)).filter(Boolean);
  }

  get latest() {
    return this.byEpisode.get(this.order[this.order.length - 1]) || null;
  }

  get labelledCount() {
    return this.list.filter((a) => a.segments.length && a.segments.every((s) => s.reviewed)).length;
  }

  /** Export shape: one object per episode, merged into the JSONL by the logger. */
  metaFor(epId) {
    const a = this.byEpisode.get(epId);
    if (!a) return null;
    return {
      dataset: this.dataset.name,
      robot: this.dataset.robot,
      format: this.dataset.format,
      instruction: a.instruction,
      note: a.note,
      verdict: a.verdict,
      segments: a.segments.map(({ t0, t1, primitive, object, text, reviewed, error }) => ({
        t0, t1, primitive, object, text, reviewed, ...(error ? { error: true } : {}),
      })),
    };
  }

  save() {
    try {
      const slim = this.list.map(({ _ep, ...rest }) => rest);
      localStorage.setItem(
        'aaf.annotations',
        JSON.stringify({ dataset: this.dataset, episodes: slim }),
      );
    } catch {
      /* a full quota is not worth losing the session over */
    }
  }

  _load() {
    try {
      const raw = JSON.parse(localStorage.getItem('aaf.annotations') || 'null');
      if (!raw) return;
      Object.assign(this.dataset, raw.dataset || {});
      for (const a of raw.episodes || []) {
        this.byEpisode.set(a.id, a);
        this.order.push(a.id);
      }
    } catch {
      /* ignore a corrupt store */
    }
  }

  clear() {
    this.byEpisode.clear();
    this.order.length = 0;
    localStorage.removeItem('aaf.annotations');
    this._emit();
  }
}
