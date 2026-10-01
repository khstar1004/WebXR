/**
 * Headless smoke test for the spatial console's paint routines.
 *
 *   node dev/paint-smoke.mjs
 *
 * Every window is a canvas painted by a `paint(d)` routine, and a typo in one
 * of those throws inside the render loop where it is easy to miss and hard to
 * read. None of that code needs a GPU: it needs a 2D context and some data. So
 * this builds each panel against a recording stub of CanvasRenderingContext2D,
 * paints it in the states that matter -- empty, populated, focused, hovered --
 * and fails loudly on the first exception.
 *
 * It also checks the two invariants that silently ruin a panel: every widget
 * must register a hit box inside the canvas, and the content must not run off
 * the bottom edge.
 */

import * as THREE from 'three';

/* ---- headless canvas ------------------------------------------------ */

const GRADIENT = { addColorStop() {} };

function makeCtx() {
  const state = { ops: 0, letterSpacing: '0px', font: '', fillStyle: '', strokeStyle: '' };
  return new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'canvas') return { width: 0, height: 0 };
      if (k === 'measureText') return (s) => ({ width: String(s).length * 9 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => GRADIENT;
      if (typeof k === 'string') {
        return (...a) => {
          t.ops++;
          void a;
        };
      }
      return undefined;
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  });
}

const ctx = makeCtx();
globalThis.document = {
  createElement: () => ({ getContext: () => ctx, width: 0, height: 0 }),
  fonts: { ready: Promise.resolve() },
  addEventListener() {},
};
globalThis.location = { search: '' };
globalThis.performance = globalThis.performance || { now: () => 1000 };
globalThis.addEventListener = () => {};
globalThis.localStorage = {
  _m: new Map(),
  getItem(k) {
    return this._m.get(k) ?? null;
  },
  setItem(k, v) {
    this._m.set(k, v);
  },
  removeItem(k) {
    this._m.delete(k);
  },
};

/* ---- fixtures -------------------------------------------------------- */

const { AnnotationStore } = await import('../src/data/Annotations.js');
const { CapturePanel } = await import('../src/ui/xr/panels/CapturePanel.js');
const { AnnotatePanel } = await import('../src/ui/xr/panels/AnnotatePanel.js');
const { DatasetPanel } = await import('../src/ui/xr/panels/DatasetPanel.js');
const { CameraPanel } = await import('../src/ui/xr/panels/CameraPanel.js');
const { CardPanel } = await import('../src/ui/xr/panels/CardPanel.js');
const { QuestPanel } = await import('../src/ui/xr/panels/QuestPanel.js');
const { ConditionsPanel } = await import('../src/ui/xr/panels/ConditionsPanel.js');
const { CoveragePanel } = await import('../src/ui/xr/panels/CoveragePanel.js');
const { IncidentReviewPanel } = await import('../src/ui/xr/panels/IncidentReviewPanel.js');
const { CollectionCampaign } = await import('../src/data/Campaign.js');
const { IncidentReviewStore } = await import('../src/data/IncidentReview.js');
const { QuestBoard } = await import('../src/data/Quests.js');
const { buildSessionCard, buildEpisodeCard, sessionSettings } = await import('../src/data/DatasetCard.js');
const { Keyboard3D } = await import('../src/ui/xr/Keyboard3D.js');
const { WristMenu } = await import('../src/ui/xr/WristMenu.js');

function fakeEpisode(id = 'demo-1') {
  const frames = [];
  for (let i = 0; i < 180; i++) {
    const ts = i / 30;
    frames.push({
      t: 'f',
      ts,
      head: [0, 1.6, 0, 0, 0, 0, 1],
      hands: [{ id: 'right', k: 'hand', p: [0, 1.2, 0.4], q: [0, 0, 0, 1], g: 0, j: new Array(25).fill([0, 1, 0]) }],
      obj: {},
      ctrl: {},
    });
  }
  const events = [
    { t: 'e', ts: 0.1, e: 'episode_start', d: { task: 't01' } },
    { t: 'e', ts: 1.2, e: 'grasp', d: { object: 'ammo_box' } },
    { t: 'e', ts: 2.8, e: 'snap', d: { object: 'ammo_box' } },
    { t: 'e', ts: 3.3, e: 'press', d: { id: 'start_t01' } },
    { t: 'e', ts: 3.9, e: 'grasp', d: { object: 'wrench' } },
    { t: 'e', ts: 5.1, e: 'release', d: { object: 'wrench' } },
    { t: 'e', ts: 5.6, e: 'latch', d: { id: 'case_latch' } },
  ];
  return { id, task: 't01', title: '무전기 결속', duration: 6, result: 'success', rank: 'A', hz: 30, frames, events, schema: 2 };
}

const logger = {
  recording: false,
  archive: [{
    ...fakeEpisode('coverage-1'), task: 'field-1', quality: { grade: 'A' },
    environment: { visibility_m: 420 },
    scenario: { id: 'SCN-PAINT', profileId: 'visibility' },
    scenarioReport: {
      status: 'review',
      incidents: [{ id: 'VIS-LOSS-01', event: 'whiteout', started_s: 1.2, acknowledged_s: 2.1, ack_latency_s: 0.9, action: 'continue', resolution: 'timer' }],
    },
  }],
  totals: { episodes: 3, frames: 5400, events: 42, joints: 135000, perTask: {} },
  stats: { duration: 12.5, frames: 375, events: 12, tracked: 4, episodes: 3, live: false },
  hands: { active: [{ active: true, held: null, position: new THREE.Vector3() }] },
};
const panelSpecs = Array.from({ length: 8 }, (_, i) => ({
  id: `field-${i + 1}`,
  title: `야전 수집 과업 ${i + 1}`,
  mission: { officialId: `B-H${String(18 + i).padStart(3, '0')}` },
}));
const campaign = new CollectionCampaign({ logger, specs: panelSpecs, siteId: 'paint', scenarioDirector: { available: true, assign: () => true } });
const incidentReviews = new IncidentReviewStore({ storage: localStorage, key: 'paint.incident-reviews' });

const capture = {
  replay: { paused: false },
  replayTime: 2.4,
  replayDuration: 6,
  replayPaused: false,
  replayId: 'demo-1',
  ghostAnchor: new THREE.Vector3(),
  startReplay: () => true,
  scrub() {},
  setPaused() {},
  setSpeed() {},
  stopReplay() {},
};

const multicam = {
  rate: 1 / 8,
  enabled: false,
  feeds: ['head_rgb', 'head_depth', 'left_rgb', 'right_rgb', 'third_rgb'].map((name, i) => ({
    name,
    label: name,
    kind: i === 1 ? 'depth' : 'rgb',
    fresh: i < 3,
    rt: { texture: new THREE.Texture() },
  })),
};

/* ---- run -------------------------------------------------------------- */

const store = new AnnotationStore();
const ann = store.attach(fakeEpisode(), { title: '무전기 결속' });

// The dataset card and quest board read live off a "site" the fixtures stand
// in for -- a card built with `site: null` is the hangar/indoor shape.
const cardCtx = {
  site: null,
  siteId: 'pangyo',
  weather: null,
  engine: { mode: 'desktop' },
  hands: {},
  logger: { archive: [{ ...fakeEpisode(), task: 't01_radio', started: new Date().toISOString(), quality: { grade: 'A', score: 96 }, clean: { keptFrac: 0.92, removedS: 1.4, spans: [1], counts: { jitter: 1 } } }], interval: 1 / 30 },
  annotations: store,
  session: sessionSettings(new URLSearchParams('unit=테스트분대&day=1')),
  specOf: () => ({ id: 't01_radio', title: '무전기 준비', desc: '통신 점검', load: 2, taxonomy: 'M002' }),
  stationOf: () => null,
};
const quests = new QuestBoard('yangpyeong');
quests.clear();
quests.accept('Q-M003-04');

const panels = [
  ['capture', new CapturePanel({ store, logger, onStart: () => true, onAbort: () => true, onExport: () => true })],
  ['annotate', new AnnotatePanel({ store, capture, onOpenDataset() {}, onToast() {} })],
  ['dataset', new DatasetPanel({ store, logger, specs: panelSpecs, campaign, onOpenEpisode() {}, onExport() {}, onToast() {} })],
  ['coverage', new CoveragePanel({ logger, specs: panelSpecs, campaign, onGoTo() {}, onAssign() {}, onToast() {} })],
  ['incidents', new IncidentReviewPanel({ logger, reviews: incidentReviews, onOpenEpisode() {} })],
  ['cameras', new CameraPanel({ multicam, logger, store })],
  ['card', new CardPanel({ sessionCard: () => buildSessionCard(cardCtx), episodeCard: () => buildEpisodeCard(cardCtx.logger.archive[0], cardCtx), onExport() {}, onToast() {} })],
  ['quests', new QuestPanel({ board: quests, onToast() {}, onGoTo() {} })],
  ['conditions', new ConditionsPanel({
    available: true,
    get: () => ({ preset: 'fog', ko: '안개', en: 'fog', visibility: 42, rainRate: 0.2, wind: 0.6, dust: 0.3, light: 0.5, conditionEvent: { id: 'whiteout', ko: '시야 상실', en: 'WHITEOUT', remaining: 4.2 } }),
    setPreset: () => true,
    adjust: () => true,
    trigger: () => true,
    clear: () => true,
    getScenario: () => ({
      selected: 'visibility',
      run: { id: 'SCN-DEMO01', profileId: 'visibility', status: 'running' },
      incident: { id: 'VIS-LOSS-01', acknowledged_s: null, ack_latency_s: null },
    }),
    selectScenario: () => true,
    acknowledgeScenario: () => true,
  })],
  ['keyboard', new Keyboard3D()],
  ['wrist', new WristMenu({ logger, store, onPick() {} })],
];

// Panels reach back through `host` for the focused field.
const host = { keyTarget: null, focusField(t) { host.keyTarget = t; } };
for (const [, p] of panels) p.host = host;
panels.find(([n]) => n === 'annotate')[1].setEpisode(ann, { play: false });
panels.find(([n]) => n === 'keyboard')[1].target = {
  get: () => '안녕 dataset_ar07',
  set() {},
  panel: panels[0][1],
  label: '작업 지시문',
};

let failures = 0;
const check = (name, cond, msg) => {
  if (cond) return;
  failures++;
  console.error(`  FAIL ${name}: ${msg}`);
};

for (const [name, p] of panels) {
  for (const pass of ['plain', 'hovered', 'focused']) {
    if (pass === 'hovered') p.hover = p.d.hits[Math.floor(p.d.hits.length / 2)]?.id ?? null;
    if (pass === 'focused') {
      p.focused = true;
      host.keyTarget = { id: 'f:instruction', panel: p };
    }
    try {
      p.render();
    } catch (e) {
      failures++;
      console.error(`  FAIL ${name} (${pass}): ${e.message}\n${e.stack.split('\n')[1]}`);
      continue;
    }
    const hits = p.d.hits;
    check(name, hits.length > 0, `${pass}: painted no hit boxes at all`);
    const out = hits.filter((h) => h.x < 0 || h.y < 0 || h.x + h.w > p.W + 1 || h.y + h.h > p.H + 1);
    check(name, out.length === 0, `${pass}: ${out.length} widget(s) outside the canvas -- first is ${out[0]?.id} at y=${Math.round(out[0]?.y)} of ${p.H}`);
    const dupes = hits.map((h) => h.id).filter((id, i, a) => id && a.indexOf(id) !== i);
    check(name, dupes.length === 0, `${pass}: duplicate hit ids ${[...new Set(dupes)].join(', ')}`);
  }
  host.keyTarget = null;
  p.focused = false;
  console.log(`  ok   ${name.padEnd(9)} ${p.W}x${p.H}  ${p.d.hits.length} widgets`);
}

/* ---- the empty states, which are the ones nobody looks at ------------- */

const empty = new AnnotationStore();
empty.clear();
const emptyCardCtx = { ...cardCtx, logger: { archive: [], interval: 1 / 30 } };
// No posted quest names this site, which is the "no bounties" branch of the panel.
const emptyQuests = new QuestBoard('none');
emptyQuests.clear();
const emptyPanels = [
  ['annotate(empty)', new AnnotatePanel({ store: empty, capture: null, onOpenDataset() {}, onToast() {} })],
  ['dataset(empty)', new DatasetPanel({ store: empty, logger: { ...logger, archive: [] }, specs: panelSpecs, onOpenEpisode() {}, onExport() {}, onToast() {} })],
  ['coverage(empty)', new CoveragePanel({ logger: { archive: [] }, specs: panelSpecs, onGoTo() {} })],
  ['incidents(empty)', new IncidentReviewPanel({ logger: { archive: [] }, reviews: new IncidentReviewStore({ storage: localStorage, key: 'paint.incident-empty' }), onOpenEpisode() {} })],
  ['card(empty)', new CardPanel({ sessionCard: () => buildSessionCard(emptyCardCtx), episodeCard: () => null, onExport() {}, onToast() {} })],
  ['quests(empty)', new QuestPanel({ board: emptyQuests, onToast() {}, onGoTo() {} })],
];
for (const [name, p] of emptyPanels) {
  p.host = host;
  try {
    p.render();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.error(`  FAIL ${name}: ${e.message}`);
  }
}

/* ---- the in-world task placard ---------------------------------------- */

const { WorldPanel } = await import('../src/ui/WorldPanel.js');
try {
  const board = new WorldPanel({ add() {} });
  board.draw(
    { id: 't01', index: 1, title: '무전기 결속', en: 'radio stow', color: '#8d9a5b' },
    [
      { label: '배터리 삽입', state: 'done' },
      { label: '안테나 체결', state: 'active' },
      { label: '케이스 잠금', state: 'todo' },
    ],
    '탄약통을 두 손으로 들어 올려 지정 위치에 놓으십시오.',
    12.4,
  );
  board.draw({ index: 0 }, [], '', 0); // the degenerate case: no spec, no steps
  console.log('  ok   placard');
} catch (e) {
  failures++;
  console.error(`  FAIL placard: ${e.message} @ ${e.stack.split('\n')[1]}`);
}

/* ---- the Hangul composer --------------------------------------------- */

const { Hangul } = await import('../src/ui/xr/Keyboard3D.js');
const compose = (jamos) => {
  const h = new Hangul();
  let out = '';
  let pending = '';
  for (const j of jamos) {
    const r = h.push(j);
    out = out.slice(0, out.length - pending.length) + r.commit + r.pending;
    pending = r.pending;
  }
  return out;
};
const cases = [
  [['ㅇ', 'ㅏ', 'ㄴ', 'ㄴ', 'ㅕ', 'ㅇ'], '안녕'],
  [['ㄱ', 'ㅏ', 'ㅂ', 'ㅅ'], '값'],
  [['ㅎ', 'ㅏ', 'ㄱ', 'ㅅ', 'ㅡ', 'ㅂ'], '학습'],
  [['ㄷ', 'ㅔ', 'ㅇ', 'ㅣ', 'ㅌ', 'ㅓ'], '데이터'],
  [['ㄱ', 'ㅗ', 'ㅏ'], '과'],
];
for (const [jamos, want] of cases) {
  const got = compose(jamos);
  check('hangul', got === want, `${jamos.join('')} -> "${got}", expected "${want}"`);
  if (got === want) console.log(`  ok   hangul    ${jamos.join('')} -> ${got}`);
}

console.log(failures ? `\n${failures} failure(s)` : '\nall paint smoke tests passed');
process.exit(failures ? 1 : 0);
