/**
 * Headless smoke test for the DOM overlay HUD.
 *
 *   node dev/hud-smoke.mjs
 *
 * The overlay is the one part of the exhibit that cannot be checked by looking
 * at the 3D scene, and its failure mode is quiet: a renamed id, a payload that
 * overruns its column, a toast that dereferences an element it never created.
 * So the real `index.html` is parsed into a tiny DOM, the real `Hud` is driven
 * against it, and the results are asserted.
 *
 * Parsing the shipped markup rather than a fixture is the point: if an id in
 * the HTML and an id in the JS ever disagree, this fails instead of the HUD.
 */

import { readFileSync } from 'node:fs';

/* ---- a DOM, in the smallest useful amount of code -------------------- */

class Node {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = text;
    this.children = [];
  }
}

class El {
  constructor(tag, attrs = {}) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.children = [];
    this.parentElement = null;
    this.style = { _p: {}, setProperty(k, v) { this._p[k] = v; } };
    this.offsetWidth = 100;
    this._cls = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    this.onclick = null;
  }

  get id() { return this.attrs.id || ''; }

  get classList() {
    const c = this._cls;
    return {
      add: (...n) => n.forEach((x) => c.add(x)),
      remove: (...n) => n.forEach((x) => c.delete(x)),
      contains: (x) => c.has(x),
      toggle: (x, force) => {
        const on = force ?? !c.has(x);
        on ? c.add(x) : c.delete(x);
        return on;
      },
    };
  }

  set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._cls].join(' '); }

  get textContent() {
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [new Node(String(v))];
  }

  set innerHTML(html) { this.children = parse(String(html), this); }
  get innerHTML() { return this._html ?? ''; }

  append(...n) { n.forEach((c) => { c.parentElement = this; this.children.push(c); }); }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...n) { this.children = []; this.append(...n); }
  remove() {
    const p = this.parentElement;
    if (p) p.children = p.children.filter((c) => c !== this);
  }
  get firstChild() { return this.children[0] || null; }

  *walk() {
    for (const c of this.children) {
      if (c.nodeType !== 1) continue;
      yield c;
      yield* c.walk();
    }
  }

  matches(sel) {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this._cls.has(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  querySelector(sel) {
    for (const el of this.walk()) if (el.matches(sel)) return el;
    return null;
  }
  querySelectorAll(sel) {
    return [...this.walk()].filter((el) => el.matches(sel));
  }
}

const VOID = new Set(['br', 'img', 'input', 'meta', 'link', 'hr']);

function parse(html, parent = null) {
  const root = new El('root');
  root.parentElement = parent;
  const stack = [root];
  const re =
    /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const [all, close, open, attrStr, selfClose, text] = m;
    if (all.startsWith('<!--')) continue;
    const top = stack[stack.length - 1];
    if (close) {
      if (stack.length > 1) stack.pop();
    } else if (open) {
      const attrs = {};
      for (const a of attrStr.matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
      const el = new El(open, attrs);
      top.append(el);
      if (!selfClose && !VOID.has(open.toLowerCase())) stack.push(el);
    } else if (text && text.trim()) {
      top.append(new Node(text.replace(/&nbsp;/g, ' ')));
    }
  }
  const kids = root.children;
  kids.forEach((k) => (k.parentElement = parent));
  return kids;
}

/* ---- mount the real markup ------------------------------------------ */

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bodyHtml = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
const doc = new El('body');
doc.append(...parse(bodyHtml, doc));

globalThis.document = {
  body: doc,
  getElementById: (id) => [...doc.walk()].find((e) => e.id === id) || null,
  querySelector: (s) => doc.querySelector(s),
  createElement: (t) => new El(t),
};

/* ---- drive it -------------------------------------------------------- */

const { Hud } = await import('../src/ui/Hud.js');

let failures = 0;
const check = (name, cond, msg = '') => {
  if (cond) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures++;
  console.error(`  FAIL ${name}${msg ? ': ' + msg : ''}`);
};

const hud = new Hud();

// every element the HUD reaches for must exist in the shipped markup
const missing = Object.entries(hud.el).filter(([, v]) => !v).map(([k]) => k);
check('markup bindings', missing.length === 0, `unbound: ${missing.join(', ')}`);

hud.show();
hud.showTask({ index: 3, title: '무전기 결속' }, [
  { label: '배터리 삽입', state: 'done' },
  { label: '안테나 체결', state: 'active', hint: '안테나를 시계 방향으로 돌리십시오' },
  { label: '케이스 잠금', state: 'todo' },
]);
hud.setTimer(12.4);
check('task panel', hud.el.title.textContent === '무전기 결속' && hud.el.steps.children.length === 3);
check('step states',
  hud.el.steps.children.some((li) => li._cls.has('active')) &&
  hud.el.steps.children.some((li) => li._cls.has('done')));

hud.setStats({ frames: 1584, events: 76, tracked: 4, recording: true, episodes: 2 });
check('rec pill live', hud.el.rec._cls.has('live') && hud.el.rec.textContent === '기록 중');
hud.setStats({ frames: 1584, events: 76, tracked: 4, recording: false, episodes: 2 });
check('rec pill idle', !hud.el.rec._cls.has('live') && hud.el.rec.textContent === '2 EP');

/* the ledger: the payload dump that started all this ------------------- */

const events = [
  ['episode_end', { result: 'success', steps: 5, errors: 0, rank: 'S', score: 95 }],
  ['step_complete', { task: 't01_radio', step: 'insert_battery', index: 0 }],
  ['press', { id: 'comms_check', primitive: 'press' }],
  ['knob_turn', { id: 'radio_power', angle: 2.14, detent: 3 }],
  ['grasp', { object: 'radio_battery', hand: 'right', primitive: 'grasp' }],
  ['error', { task: 't01_radio', reason: '배터리 방향이 반대입니다' }],
];
for (const [n, d] of events) hud.pushLog(n, d);

const rows = hud.el.log.children;
check('ledger rows', rows.length === events.length);
check('ledger shape', rows.every((li) => li.children.length === 2 && li.children[0].tagName === 'B'));
const details = rows.map((li) => li.children[1].textContent);
check('no raw dumps', details.every((t) => !/[{}"]|\w+:\w/.test(t)), JSON.stringify(details));
check('detail length', details.every((t) => t.length <= 40), JSON.stringify(details.filter((t) => t.length > 40)));
check('name length', rows.every((li) => li.children[0].textContent.length <= 9));
check('families', rows.some((li) => li._cls.has('ev-bad')) && rows.some((li) => li._cls.has('ev-grip')));
check('age index', rows.every((li, i) => li.style._p['--i'] === i));

// the ledger must not grow without bound
for (let i = 0; i < 30; i++) hud.pushLog('press', { id: `btn_${i}` });
check('ledger capped', hud.el.log.children.length <= 9);

/* toasts ---------------------------------------------------------------- */

for (const [msg, kind, sub] of [
  ['임무 완료', '', '5 SEGMENTS'],
  ['라벨링 대기', 'info', '4 SEGMENTS PROPOSED'],
  ['임무 중단', 'warn', ''],
  ['VR 세션 시작 실패', 'bad', 'NotSupportedError'],
]) {
  hud.toast(msg, kind, sub);
}
const toasts = hud.el.toasts.children;
check('toast stack', toasts.length === 4);
check('toast body', toasts.every((t) => t.querySelector('b')?.textContent.length > 0));
check('toast severity', toasts[3]._cls.has('bad') && toasts[2]._cls.has('warn'));
check('toast timer', toasts.every((t) => !!t.querySelector('.t-timer')));
// text arrives as text, never as markup
hud.toast('<img src=x onerror=alert(1)>', 'info');
const last = hud.el.toasts.children.at(-1);
check('toast escapes text', last.querySelector('b').children.every((c) => c.nodeType === 3));

/* command strip --------------------------------------------------------- */

hud.setPrompt(
  '<kbd>WASD</kbd> 이동 &nbsp; <kbd>Tab</kbd> 임무 목록 &nbsp; <kbd>C</kbd> 수집 &nbsp; <kbd>H</kbd> 창 정리',
);
check('prompt segments', hud.el.prompt.children.length === 4,
  `got ${hud.el.prompt.children.length}`);
check('prompt keeps keycaps', hud.el.prompt.querySelectorAll('kbd').length === 4);
hud.setPrompt(
  '<kbd>E</kbd> 무전기 결속 시작 &nbsp;·&nbsp; 또는 받침대의 START 버튼을 클릭 &nbsp;·&nbsp; <kbd>V</kbd> 3인칭',
);
check('prompt · separators', hud.el.prompt.children.length === 3,
  `got ${hud.el.prompt.children.length}`);

/* mission board and result card ------------------------------------------ */

hud.buildList(
  [
    { id: 't01', index: 1, title: '무전기 결속', en: 'radio stow', desc: '무전기를 결속한다',
      primitives: ['grasp', 'insert'], difficulty: 2, par: 45 },
  ],
  { t01: { time: 38.2, rank: 'A' } },
  () => {},
);
check('mission board', hud.el.grid.children.length === 1 && hud.el.grid.children[0]._cls.has('cleared'));

hud.showResult({
  spec: { title: '무전기 결속', en: 'radio stow' },
  rank: 'S', time: 38.2, errors: 0, frames: 1140, best: true, primitives: ['grasp', 'insert'],
});
check('result card', hud.el.result.querySelector('.rs-rank').textContent === 'S' && !hud.el.result._cls.has('hidden'));

console.log(failures ? `\n${failures} failure(s)` : '\nall HUD smoke tests passed');
process.exit(failures ? 1 : 0);
