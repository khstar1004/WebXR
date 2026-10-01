/**
 * Films the 양평 stations being worked, one frame at a time.
 *
 * Loaded by `dev/yp-film.mjs` over CDP. The engine's own loop is stopped and
 * every film frame is two 60 Hz sim steps plus one render, handed to the
 * driver as a screenshot before the next is made -- so the walk, the reach,
 * the logger's counters and the result card all play at the pace a person
 * would see them, however slow the capture is.
 *
 * The moves are the autotest solvers' (dev/autotest.js), made continuous: the
 * operator walks on the keys instead of teleporting and turns the head over a
 * few frames instead of snapping. Where the autotest probes for an aim point
 * the probe runs between frames, so it never shows.
 */
import * as THREE from 'three';
import { harness } from '/dev/autotest.js';

let h, A, E, D, H, W, HS, T, F;
let want = null; // advance() waiting for the next frame
let gate = null; // the film waiting for an advance()
let finished = false;
let status = '';

const V = () => new THREE.Vector3();
const ease = (t) => t * t * (3 - 2 * t);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

let silent = false;

async function frame() {
  if (silent) {
    h.tick(2);
    return;
  }
  if (!want) await new Promise((r) => (gate = r));
  h.tick(2);
  E.frame = null;
  E.renderFrame();
  const w = want;
  want = null;
  w(status || 'frame');
}

/** Driver side: make one frame, resolve once it is on the canvas. */
export function advance() {
  if (finished) return Promise.resolve('done ' + status);
  return new Promise((r) => {
    want = r;
    const g = gate;
    gate = null;
    g?.();
  });
}

const wait = async (n) => { for (let i = 0; i < n; i++) await frame(); };
const eye = () => E.rig.position.clone().add(new THREE.Vector3(0, 1.62, 0));
const anglesTo = (p) => {
  const d = p.clone().sub(eye());
  return [Math.atan2(-d.x, -d.z), Math.atan2(d.y, Math.hypot(d.x, d.z))];
};

/** Turn the head onto `p` over `n` frames, easing the reach with it. */
async function turnTo(p, n = 14, reach = null) {
  const [y1, p1] = anglesTo(p);
  const y0 = D.yaw, p0 = D.pitch, dy = wrap(y1 - y0);
  const r0 = HS.holdDist;
  const r1 = reach === null ? r0 : Math.min(1.5, Math.max(0.32, eye().distanceTo(p)));
  const steps = Math.max(1, Math.round(n * Math.min(1, 0.35 + (Math.abs(dy) + Math.abs(p1 - p0)) / 1.2)));
  for (let i = 1; i <= steps; i++) {
    const t = ease(i / steps);
    D.yaw = y0 + dy * t;
    D.pitch = p0 + (p1 - p0) * t;
    HS.holdDist = r0 + (r1 - r0) * t;
    HS._holder.position.z = -HS.holdDist;
    await frame();
  }
}

/** Walk on the keys to `standoff` metres from `p`, steering as you go. */
async function walkTo(p, standoff = 0.75, { run = false } = {}) {
  const r = E.rig.position;
  const dist = () => Math.hypot(p.x - r.x, p.z - r.z);
  if (dist() <= standoff + 0.08) return;
  const heading = () => Math.atan2(-(p.x - r.x), -(p.z - r.z));
  // face the way first, with the eyes a little down the path
  const y0 = D.yaw, p0 = D.pitch, dy = wrap(heading() - y0);
  const turn = Math.max(4, Math.round(Math.abs(dy) * 9));
  for (let i = 1; i <= turn; i++) {
    const t = ease(i / turn);
    D.yaw = y0 + dy * t;
    D.pitch = p0 + (-0.14 - p0) * t;
    await frame();
  }
  D.keys.add('KeyW');
  if (run) D.keys.add('ShiftLeft');
  let last = dist(), stuck = 0;
  for (let i = 0; i < 1800; i++) {
    const d = dist();
    if (d <= standoff + 0.3) D.keys.delete('KeyW');
    if (d <= standoff + 0.02) break;
    D.yaw += wrap(heading() - D.yaw) * 0.3;
    D.pitch += (-0.14 - D.pitch) * 0.1;
    await frame();
    const nd = dist();
    stuck = last - nd < 0.004 ? stuck + 1 : 0;
    last = nd;
    if (stuck > 8) {
      if (!D.keys.has('KeyW')) break; // stopped short in the last step
      r.x += ((p.x - r.x) / nd) * 0.04; // walked into something: shoulder past it
      r.z += ((p.z - r.z) / nd) * 0.04;
    }
  }
  D.keys.delete('KeyW');
  D.keys.delete('ShiftLeft');
  // the last few centimetres, so the reach the solvers expect is there
  const d = dist();
  if (d > standoff) {
    r.x += ((p.x - r.x) / d) * (d - standoff);
    r.z += ((p.z - r.z) / d) * (d - standoff);
  }
  await wait(4);
}

/** The first aim point on `obj` for which `ok()` holds, found between frames. */
function probeFor(obj, ok) {
  const y = D.yaw, pt = D.pitch;
  let found = null;
  for (const p of h.aimPoints(obj)) {
    h.aim(p);
    if (ok()) { found = p; break; }
  }
  D.yaw = y;
  D.pitch = pt;
  h.tick(1);
  return found;
}

async function click() {
  D._clickQueued = true;
  await frame();
}

async function release() {
  const c = eye();
  await turnTo(new THREE.Vector3(c.x - Math.sin(D.yaw) * 0.6, c.y - 3, c.z - Math.cos(D.yaw) * 0.6), 10);
  await click();
  await wait(4);
}

async function grab(tag) {
  const g = h.gOf(tag);
  if (!g) throw new Error('no grabbable ' + tag);
  if (H.held && H.held !== g) await release();
  for (const standoff of [0.75, 1.15, 1.6]) {
    await walkTo(h.aimPoints(g.object)[0], standoff);
    const p = probeFor(g.object, () => W._pick(H)?.item === g);
    if (!p) continue;
    await turnTo(p, 16, true);
    if (W._pick(H)?.item !== g) h.aim(p);
    h.setReach(p);
    await click();
    if (H.held === g) {
      await wait(6);
      return g;
    }
  }
  throw new Error('grab failed: ' + tag);
}

async function carryTo(label, tries = 3) {
  const z = h.zOf(label);
  if (!z) throw new Error('no zone ' + label);
  const g = H.held;
  for (let i = 0; i < tries; i++) {
    const slot = z.slotPose(z.contents.length);
    await walkTo(slot.pos);
    if (z.alignTol !== null) h.alignHeld(slot);
    await turnTo(slot.pos, 18, true);
    h.setReach(slot.pos);
    for (let k = 0; k < 24; k++) {
      await frame();
      if (g.lockedIn || z.contents.includes(g)) break;
    }
    if (g.lockedIn || z.contents.includes(g)) {
      await wait(8);
      return z;
    }
  }
  throw new Error('carry failed: ' + label);
}

async function press(item, kind) {
  if (!item) throw new Error('no ' + kind);
  await walkTo(h.wpos(item.object));
  const ok = () => W._pick(H)?.item === item;
  let p = probeFor(item.object, ok);
  if (!p) {
    // Something (an opened door) is between the eye and the control from
    // here: look for a place round it with a clear line, between frames,
    // then walk there.
    const r = E.rig.position, c = h.wpos(item.object);
    const x0 = r.x, z0 = r.z, a0 = Math.atan2(r.z - c.z, r.x - c.x);
    let spot = null;
    for (const rad of [0.75, 1.0, 1.3]) {
      for (const da of [0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.4, -2.4, Math.PI]) {
        r.x = c.x + Math.cos(a0 + da) * rad;
        r.z = c.z + Math.sin(a0 + da) * rad;
        h.tick(1);
        if (probeFor(item.object, ok)) { spot = { x: r.x, z: r.z }; break; }
      }
      if (spot) break;
    }
    r.x = x0;
    r.z = z0;
    h.tick(1);
    if (spot) {
      await walkTo(new THREE.Vector3(spot.x, 0, spot.z), 0.02);
      p = probeFor(item.object, ok);
    }
  }
  if (!p) {
    const hits = h.aimPoints(item.object).map((q) => { h.aim(q); const x = W._pick(H); return x ? `${x.type}:${x.item.tag || x.item.label}` : 'none'; });
    const bp = h.wpos(item.object), r = E.rig.position;
    throw new Error(`${kind} ${item.label} unreachable: rig ${r.x.toFixed(2)},${r.y.toFixed(2)},${r.z.toFixed(2)} target ${bp.x.toFixed(2)},${bp.y.toFixed(2)},${bp.z.toFixed(2)} enabled=${item.enabled} held=${H.held?.tag} hits=${hits.join('/')}`);
  }
  await turnTo(p, 14, true);
  if (W._pick(H)?.item !== item) h.aim(p);
  h.setReach(p);
  await click();
  await wait(kind === 'latch' ? 12 : 8);
}
const pressBtn = (label) => press(h.bOf(label), 'button');
const toggleLatch = (label) => press(h.lOf(label), 'latch');

async function goTo(p) {
  await walkTo(p, 0.08);
}

async function crouch(on, n) {
  if (on) D.keys.add('ControlLeft');
  else D.keys.delete('ControlLeft');
  await wait(n);
}

/* ---- the eight stations, as the autotest solves them --------------------- */

const SOLVERS = {
  async f01_patrol() {
    const r = h.ctxOf('f01_patrol').refs;
    for (const g of r.gates) await walkTo(g.pos, 0.08, { run: true });
    await walkTo(r.home.pos, 0.08, { run: true });
    await pressBtn('patrol_report');
  },
  async f02_litter() {
    await grab('litter');
    await carryTo('lz_drop');
    await pressBtn('evac_call');
  },
  async f03_radio() {
    await grab('fld_antenna');
    await carryTo('fld_antenna_port');
    const ctx = h.ctxOf('f03_radio');
    const k = h.kOf('fld_freq');
    await walkTo(h.wpos(k.object));
    const p = probeFor(k.object, () => H.hoverTarget === k);
    if (!p) throw new Error('freq knob not hoverable');
    await turnTo(p, 14);
    if (H.hoverTarget !== k) h.aim(p);
    const channelOf = (n) => Math.round(n * 7) + 1;
    for (let i = 0; i < 400 && channelOf(k.normalized) !== ctx.state.target; i++) {
      W.scrollKnob(H, 0.03);
      await frame();
    }
    await wait(10);
    await pressBtn('fld_ptt');
    await wait(80);
  },
  async f04_bounding() {
    const r = h.ctxOf('f04_bounding').refs;
    for (const c of r.covers) {
      await goTo(c.behind);
      await crouch(true, 45);
    }
    await crouch(false, 20);
    await pressBtn('bound_clear');
  },
  async f05_shell() {
    await pressBtn('shell_safety');
    for (let i = 0; i < 4; i++) {
      await grab('shell' + i);
      const free = [0, 1, 2, 3].find((j) => !h.zOf('shell_slot' + j).occupied);
      await carryTo('shell_slot' + free);
    }
    await pressBtn('shell_done');
  },
  async f06_haul() {
    await grab('haul_jerry');
    await carryTo('haul_drop');
    await grab('haul_ammo');
    await carryTo('haul_drop');
    await pressBtn('haul_done');
  },
  async f07_mine() {
    const r = h.ctxOf('f07_mine').refs;
    await grab('detector');
    for (const m of r.mines) {
      const p = m.anchor.position.clone();
      await walkTo(p, 0.45);
      await turnTo(p, 16, true);
      h.setReach(p);
      for (let k = 0; k < 40 && !m.found; k++) await frame();
      await wait(8);
      if (!m.found) throw new Error('mine not detected');
    }
    await release();
    for (let i = 0; i < r.mines.length; i++) {
      await grab('flag' + i);
      const free = r.mines.map((_, j) => j).find((j) => !h.zOf('mine_zone' + j).occupied);
      await carryTo('mine_zone' + free);
    }
    await pressBtn('lane_clear');
  },
  async f08_entry() {
    const r = h.ctxOf('f08_entry').refs;
    await goTo(r.outside.pos);
    await toggleLatch('bunker_door');
    await goTo(r.inside.pos);
    await grab('intel_docs');
    HS.holdDist = 0.33;
    HS._holder.position.z = -0.33;
    const p0 = D.pitch;
    for (let i = 1; i <= 12; i++) { D.pitch = p0 * (1 - ease(i / 12)); await frame(); }
    await wait(35);
    await release();
    await goTo(r.outside.pos);
    await pressBtn('entry_clear');
  },
};

/* ---- data management: the raw stream, then the registry panels ---------- */

/** World point of a panel control, by its hit id (the curved glass included). */
function panelPoint(p, id) {
  const r = p.d.hits.find((x) => x.id === id);
  if (!r) return null;
  const u = (r.x + r.w / 2) / p.W, v = (r.y + r.h / 2) / p.H;
  const lx = (u - 0.5) * p.width, ly = (0.5 - v) * p.height;
  const lz = -p.width * 0.045 * (2 * lx / p.width) ** 2;
  p.surface.updateWorldMatrix(true, false);
  return p.surface.localToWorld(new THREE.Vector3(lx, ly, lz + 0.003));
}

/** Put the crosshair on a panel control and click it, as the operator would. */
async function tap(p, id, { n = 16, after = 18, recentre = true } = {}) {
  await wait(1); // a repaint, so the hit list is current
  const pt = panelPoint(p, id);
  if (!pt) throw new Error(`no control ${id} on ${p.id} (${p.d.hits.map((x) => x.id).join(',')})`);
  await turnTo(pt, n);
  await wait(6); // the hover lights up
  // Windows read the mouse button's edges, not the world's click queue.
  D.mouseDown = true;
  await wait(3);
  D.mouseDown = false;
  await wait(after);
  if (recentre && p.visible) await facePanel(p, 12);
}

/**
 * Bring a panel to the middle of the picture. Solved on the camera itself
 * (project, correct, repeat -- between frames) rather than from an assumed eye
 * point, so the window lands centred whatever the eye height and bob are.
 */
async function facePanel(p, n = 18) {
  const cam = E.camera;
  p.surface.updateWorldMatrix(true, false);
  const c = p.surface.getWorldPosition(V());
  const y0 = D.yaw, p0 = D.pitch;
  let [ty, tp] = anglesTo(c);
  for (let k = 0; k < 4; k++) {
    D.yaw = ty;
    D.pitch = tp;
    h.tick(1);
    E.rig.updateMatrixWorld(true);
    const ndc = c.clone().project(cam);
    const vf = THREE.MathUtils.degToRad(cam.fov);
    const hf = 2 * Math.atan(Math.tan(vf / 2) * cam.aspect);
    ty -= ndc.x * hf / 2;
    tp += ndc.y * vf / 2;
  }
  D.yaw = y0;
  D.pitch = p0;
  h.tick(1);
  const dy = wrap(ty - y0);
  for (let i = 1; i <= n; i++) {
    const t = ease(i / n);
    D.yaw = y0 + dy * t;
    D.pitch = p0 + (tp - p0) * t;
    await frame();
  }
}

/** The session's JSONL, streamed into a terminal the way it is written. */
function rawStream(text) {
  const el = document.createElement('div');
  el.id = 'film-raw';
  const s = document.createElement('style');
  s.textContent = `
    #film-raw{position:fixed;inset:120px 330px 170px 330px;z-index:40;display:flex;flex-direction:column;
      background:rgba(10,14,20,.88);border:1px solid rgba(160,190,220,.25);border-radius:14px;
      box-shadow:0 20px 60px rgba(0,0,0,.5);backdrop-filter:blur(10px);overflow:hidden;transition:opacity .5s;
      font:12.5px/1.5 ui-monospace,Consolas,monospace;color:#c9d6e2}
    #film-raw header{display:flex;gap:18px;align-items:center;padding:12px 18px;border-bottom:1px solid rgba(160,190,220,.18);
      font:600 13px ui-monospace,monospace;letter-spacing:.04em;color:#9fd1ff}
    #film-raw header b{color:#fff;font-weight:700}
    #film-raw header i{margin-left:auto;font-style:normal;color:#8fd45f}
    #film-raw .rows{flex:1;padding:10px 18px;overflow:hidden;white-space:pre}
    #film-raw .k{color:#7fb6ff}#film-raw .n{color:#ffd27f}#film-raw .s{color:#a6e3a1}
    #film-raw .t-dataset,#film-raw .t-meta{background:rgba(127,182,255,.13)}
    #film-raw .t-ann{background:rgba(143,212,95,.14)}#film-raw .t-ev{background:rgba(255,176,46,.12)}
    #film-raw footer{display:flex;gap:26px;padding:10px 18px;border-top:1px solid rgba(160,190,220,.18);font:600 13px ui-monospace,monospace}
    #film-raw footer span b{color:#fff;font-size:16px;margin-right:6px}
    #film-raw.off{opacity:0}`;
  document.head.append(s);
  el.innerHTML = `<header>RAW · <b>yp-fld_session.jsonl</b><span>schema 3 · 30 Hz · 프레임·이벤트 단일 타임라인</span><i>● WRITING</i></header>
    <div class="rows"></div><footer></footer>`;
  document.body.append(el);
  const rows = el.querySelector('.rows'), foot = el.querySelector('footer');
  const lines = text.split('\n');
  const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const color = (x) => esc(x)
    .replace(/"([a-zA-Z_0-9]+)":/g, '<span class="k">"$1"</span>:')
    .replace(/:("[^"]*")/g, ':<span class="s">$1</span>')
    .replace(/(-?\d+\.\d+)/g, '<span class="n">$1</span>');
  const kind = (x) => {
    const t = (x.match(/^\{"t":"([a-z_]+)"/) || [])[1];
    return t === 'f' || t === 'meta' || t === 'ann' || t === 'dataset' ? t : 'ev';
  };
  const count = { f: 0, ev: 0, meta: 0, ann: 0 };
  let bytes = 0;
  const shown = [];
  return {
    total: lines.length,
    lines,
    kind,
    push(i) {
      const x = lines[i];
      if (x === undefined) return;
      const k = kind(x);
      if (k in count) count[k]++;
      bytes += x.length + 1;
      shown.push(`<div class="t-${k}">${color(x.length > 190 ? x.slice(0, 190) + ' …' : x)}</div>`);
      if (shown.length > 36) shown.shift();
    },
    draw() {
      rows.innerHTML = shown.join('');
      foot.innerHTML = `<span><b>${count.meta}</b>episodes</span><span><b>${count.f.toLocaleString()}</b>frames</span>` +
        `<span><b>${count.ev.toLocaleString()}</b>events</span><span><b>${count.ann}</b>ann lines</span>` +
        `<span style="margin-left:auto"><b>${(bytes / 1048576).toFixed(2)}</b>MB</span>`;
    },
    close() {
      el.classList.add('off');
      setTimeout(() => el.remove(), 600);
    },
  };
}

async function manageData(cap) {
  const P = A.panels;
  const L = A.logger;
  // off the mission board, onto a quiet patch of the field
  D._emit('keypress', 'Tab');
  A.hud.hideResult();
  A.spatial.openPanels.forEach((p) => p.close());
  // Opaque glass (the app's own high-contrast mode): frosted windows wash out against a noon sky.
  A.setHighContrast(true, true);
  document.getElementById('task-panel')?.classList.add('hidden');
  const st = F.stations[4];
  const sp = st.standPoint, c = st.position;
  const dx = sp.x - c.x, dz = sp.z - c.z, l = Math.hypot(dx, dz) || 1;
  E.rig.position.set(sp.x + (dx / l) * 2.2, 0, sp.z + (dz / l) * 2.2);
  D.yaw = Math.atan2(dx, dz);
  D.pitch = -0.05;
  await wait(10);

  /* 1. the raw record, as it lands on disk */
  cap('RAW DATA · 원시 기록', '프레임과 이벤트가 쌓이는 방식', '머리·손 25관절·물체 6DoF·지면 — 30 Hz, 한 줄에 한 프레임 (JSONL)');
  const raw = rawStream(L.toJSONL());
  const starts = raw.lines.map((x, i) => (raw.kind(x) === 'meta' ? i : -1)).filter((i) => i >= 0);
  let i = 0;
  const feed = async (upto, perFrame, frames) => {
    for (let f = 0; f < frames && i < upto; f++) {
      for (let k = 0; k < perFrame && i < upto; k++) raw.push(i++);
      raw.draw();
      await frame();
    }
  };
  // the dataset header, slowly; then each episode: its meta line and a run of its frames
  await feed(starts[0], 1, 20);
  for (let e = 0; e < starts.length; e++) {
    i = starts[e];
    const end = e + 1 < starts.length ? starts[e + 1] : raw.total;
    await feed(end, e === 0 ? 1 : 8, e === 0 ? 70 : 16);
  }
  await wait(30);
  raw.close();
  await wait(12);

  /* 2. the registry */
  cap('DATA MANAGEMENT · 데이터셋 레지스트리', '수집한 에피소드를 한곳에서 관리', '에피소드별 품질 등급 · 판독(라벨) 진행 · 충족도 · 반출');
  A.openPanel('dataset', true, { dist: 0.75, dy: 0.0 });
  await wait(4);
  await facePanel(P.datasetPanel);
  await wait(70);
  const shellEp = L.archive.find((x) => x.task === 'f05_shell') || L.archive.at(-1);
  if (P.datasetPanel.d.hits.some((x) => x.id === 'ls:down')) {
    await tap(P.datasetPanel, 'ls:down', { after: 20 });
    await tap(P.datasetPanel, 'ls:up', { after: 20 });
  }

  /* 3. one episode onto the annotation bench */
  cap('LABELING · 행동 판독', '자동 제안 구간을 사람이 확인', '잡기·운반·정렬·안착 — 판정하면 지도학습 샘플이 됩니다');
  if (!P.datasetPanel.d.hits.some((x) => x.id === `ep:${shellEp.id}`)) {
    for (let k = 0; k < 4 && !P.datasetPanel.d.hits.some((x) => x.id === `ep:${shellEp.id}`); k++) {
      await tap(P.datasetPanel, 'ls:down', { after: 10 });
    }
  }
  await tap(P.datasetPanel, `ep:${shellEp.id}`, { after: 16, recentre: false });
  P.datasetPanel.close();
  A.openPanel('annotate', true, { dist: 1.1, dy: 0.0 });
  await wait(4);
  await facePanel(P.annotatePanel);
  await wait(30);
  await tap(P.annotatePanel, 'tr:play', { after: 10 });
  await wait(50);
  const ann = P.annotatePanel.ann;
  // every proposed span gets a human verdict: slowly for the first few, then at a reviewer's pace
  const nSeg = ann?.segments?.length || 0;
  for (let k = 0; k < nSeg; k++) await tap(P.annotatePanel, 'e:ok', { ...(k < 3 ? { n: 10, after: 14 } : { n: 5, after: 5 }), recentre: k === nSeg - 1 });
  await tap(P.annotatePanel, 'act:save', { after: 40 });
  console.log(`[film] labelled ${ann?.segments.filter((x) => x.reviewed).length}/${ann?.segments.length} segments on ${shellEp.id}`);

  /* 4. back to the registry: the episode is now labelled */
  // on a monitor the bench's second button is the dataset browser ('act:next' opens it there)
  const back = P.annotatePanel.d.hits.some((x) => x.id === 'act:dataset') ? 'act:dataset' : 'act:next';
  await tap(P.annotatePanel, back, { after: 10, recentre: false });
  P.annotatePanel.close();
  A.openPanel('dataset', true, { dist: 0.75, dy: 0.0 });
  await wait(4);
  await facePanel(P.datasetPanel);
  cap('DATA MANAGEMENT · 데이터셋 레지스트리', '판독 결과가 레지스트리에 반영', '라벨이 붙은 에피소드부터 학습 세트로 넘어갑니다');
  await wait(70);
  P.datasetPanel.close();

  /* 5. coverage: what is still missing */
  cap('COVERAGE · 수집 충족도', '임무 × 조건 매트릭스', '어느 임무를 어떤 기상·지형에서 더 모아야 하는지');
  A.openPanel('coverage', true, { dist: 0.78, dy: 0.0 });
  await wait(4);
  await facePanel(P.coveragePanel);
  await wait(100);
  P.coveragePanel.close();

  /* 6. the dataset card */
  cap('DATASET CARD · 데이터셋 카드', '출처·센서 제원·데이터 구조를 함께 기록', '기상·지형·장비 값이 실시간으로 채워집니다');
  A.openPanel('card', true, { dist: 0.78, dy: 0.0 });
  await wait(4);
  await facePanel(P.cardPanel);
  await wait(100);
  P.cardPanel.close();

  /* 7. export */
  cap('EXPORT · 반출', '데이터셋을 JSONL로 반출', 'QC X 등급은 자동 제외 · LeRobot 변환은 npm run to-lerobot');
  A.openPanel('dataset', true, { dist: 0.75, dy: 0.0 });
  await wait(4);
  await facePanel(P.datasetPanel);
  await wait(20);
  await tap(P.datasetPanel, 'act:export', { after: 70 });
  console.log(`[film] exported ${JSON.stringify(L.lastExport)}`);
  P.datasetPanel.close();
  await wait(10);
  const eps = L.archive;
  const frames = eps.reduce((a, e) => a + e.frames.length, 0);
  cap('YP-FLD · 양평 훈련장 야전 데이터 수집소', '수행 → 기록 → 판독 → 반출',
    `에피소드 ${eps.length} · ${frames.toLocaleString()} 프레임 · 판독 ${P.datasetPanel.store.labelledCount}건 · JSONL ${L.lastExport?.written ?? 0}건 반출`);
  await wait(110);
}

/* ---- the film -------------------------------------------------------- */

function caption() {
  const el = document.createElement('div');
  el.id = 'film-cap';
  el.innerHTML = '<small></small><b></b><span></span>';
  const s = document.createElement('style');
  s.textContent = `
    #film-cap{position:fixed;left:32px;bottom:84px;z-index:50;display:flex;flex-direction:column;gap:4px;
      font-family:inherit;color:#fff;text-shadow:0 2px 10px rgba(0,0,0,.7);transition:opacity .4s;pointer-events:none}
    #film-cap small{font:600 13px/1 ui-monospace,monospace;letter-spacing:.14em;color:#9fd1ff}
    #film-cap b{font-size:34px;font-weight:800;letter-spacing:-.01em}
    #film-cap span{font-size:16px;opacity:.9}
    #film-cap.off{opacity:0}
    #crosshair{opacity:.55}`;
  document.head.append(s);
  document.body.append(el);
  return (kicker, title, sub) => {
    el.classList.toggle('off', !title);
    if (!title) return;
    el.querySelector('small').textContent = kicker;
    el.querySelector('b').textContent = title;
    el.querySelector('span').textContent = sub || '';
  };
}

export async function start({ stations = null, rehearse = false, manage = true } = {}) {
  A = window.AAF;
  h = harness();
  ({ E, D, H, W, HS, T, F } = h);
  // The film owns the clock from here.
  E.renderer.setAnimationLoop(null);
  E.running = false;
  D.freeMove = true;
  T.forceTier = 0;
  A.hud.setPrompt = () => {};
  document.getElementById('prompt')?.classList.add('hidden');
  const cap = caption();

  (async () => {
    try {
      const order = stations || F.stations.map((_, i) => i);
      silent = rehearse;
      for (const i of order) {
        const st = F.stations[i];
        const spec = st.spec;
        const id = spec.id;
        status = id;
        // arrive a few metres out and walk onto the pad
        const sp = st.standPoint, c = st.position;
        const dx = sp.x - c.x, dz = sp.z - c.z, l = Math.hypot(dx, dz) || 1;
        E.rig.position.set(sp.x + (dx / l) * 6, 0, sp.z + (dz / l) * 6);
        D.yaw = Math.atan2(dx, dz);
        D.pitch = -0.12;
        h.tick(2);
        const no = String(spec.index).padStart(2, '0');
        cap(`STATION ${no} · ${spec.taxonomy || spec.code || ''}`.replace(/ · $/, ''), spec.title, spec.en || '');
        await wait(12);
        await walkTo(sp, 0.05);
        await turnTo(new THREE.Vector3(c.x, E.rig.position.y + 0.9, c.z), 14);
        const before = A.logger.archive.length;
        T.start(st);
        cap(`STATION ${no} · 기록 중 REC`, spec.title, '작업자 동작 → 30 Hz 프레임 · 이벤트 로그');
        await wait(20);
        await SOLVERS[id]();
        await wait(20);
        const ep = A.logger.archive.length > before ? A.logger.archive[A.logger.archive.length - 1] : null;
        status = `${id} ${ep ? ep.result + ' ' + ep.frames.length + 'f ' + ep.events.length + 'e' : 'no-episode'}`;
        console.log('[film] ' + status);
        cap(`STATION ${no} · 에피소드 저장`, spec.title,
          ep ? `${ep.frames.length} 프레임 · ${ep.events.length} 이벤트 · ${ep.duration.toFixed(1)}s · 등급 ${ep.rank ?? '—'}` : '');
        await wait(75);
        if (T.active) T.abort();
        A.hud.hideResult();
        await wait(6);
      }
      // What the run left behind: the mission board and the totals.
      const eps = A.logger.archive;
      const frames = eps.reduce((a, e) => a + e.frames.length, 0);
      const events = eps.reduce((a, e) => a + e.events.length, 0);
      cap('DATASET · YP-FLD', `에피소드 ${eps.length}개 수집 완료`, `${frames.toLocaleString()} 프레임 · ${events.toLocaleString()} 이벤트 · LeRobot 30 Hz`);
      await wait(20);
      silent = false;
      D._emit('keypress', 'Tab');
      await wait(120);
      if (manage) await manageData(cap);
      status = `ok ${eps.length} episodes ${frames}f ${events}e`;
    } catch (e) {
      status = 'error ' + String((e && e.stack) || e).split('\n').slice(0, 2).join(' | ');
      console.error('[film] ' + status);
    }
    finished = true;
    const w = want;
    want = null;
    w?.('done ' + status);
  })();
}
