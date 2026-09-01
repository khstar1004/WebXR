import * as THREE from 'three';
import { JOINT_ORDER } from '../data/ActionLogger.js';

/**
 * Shows the operator what is actually being recorded.
 *
 * The exhibit already visualised the *fact* of recording -- a marker dropped
 * per frame, a ghost replay afterwards. What it never showed was the shape of
 * the data: a visitor is told their hand becomes robot training data and has to
 * take it on faith.
 *
 * So this draws two things, and both are read straight out of the frame the
 * logger just wrote rather than off the scene graph. If the skeleton on screen
 * is right, the skeleton in the dataset is right, and if the logger stops
 * writing joints the drawing stops with it. Anything sampled independently
 * would be a second implementation that could agree with the recording while
 * the recording was wrong.
 *
 *   skeleton   the 25 WebXR hand joints, as points and bones
 *   dof strip  the Unitree G1's 7 arm joints per side, each as a bar within its
 *              own URDF limit, plus the grip scalar
 *
 * The strip is the part that lands with an audience: it is visibly *joint
 * commands for a robot*, not a picture of a hand.
 */

/** Bone pairs, as indices into JOINT_ORDER. Wrist to each metacarpal, then along. */
const BONES = (() => {
  const idx = Object.fromEntries(JOINT_ORDER.map((n, i) => [n, i]));
  const out = [];
  const chain = (names) => {
    for (let i = 0; i < names.length - 1; i++) {
      const a = idx[names[i]];
      const b = idx[names[i + 1]];
      if (a !== undefined && b !== undefined) out.push(a, b);
    }
  };
  chain(['wrist', 'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip']);
  for (const f of ['index-finger', 'middle-finger', 'ring-finger', 'pinky-finger']) {
    chain([
      'wrist',
      `${f}-metacarpal`,
      `${f}-phalanx-proximal`,
      `${f}-phalanx-intermediate`,
      `${f}-phalanx-distal`,
      `${f}-tip`,
    ]);
  }
  return out;
})();

const MAX_HANDS = 2;
const PANEL_W = 620;
const PANEL_H = 372;
/** Seconds of history in the traces, sampled at the logger's own rate. */
const TRACE_SECONDS = 4;

/**
 * Events worth a tick on the trace.
 *
 * Not every event: `step_start` and the per-frame chatter would fill the strip
 * with lines and say nothing. These are the ones that bound an action span.
 */
const MARKED = new Set(['grasp', 'release', 'snap', 'extract', 'press', 'knob_turn', 'plug', 'screw']);
const MARK_COLOR = {
  grasp: '#39d98a',
  release: '#8b9aab',
  snap: '#31c8ff',
  extract: '#ffb547',
  press: '#ff5f6d',
};

export class SkeletonScope {
  /**
   * @param {import('../core/Engine.js').Engine} engine
   * @param {import('../data/ActionLogger.js').ActionLogger} logger
   */
  constructor(engine, logger) {
    this.engine = engine;
    this.logger = logger;
    this.enabled = false;
    this._t = 0;

    this.root = new THREE.Group();
    this.root.name = 'skeletonScope';
    this.root.visible = false;
    this.root.frustumCulled = false;
    engine.scene.add(this.root);

    /* ---- bones and joints ------------------------------------------ */

    // Fixed-size buffers written in place: the joint count per frame is
    // constant, and reallocating geometry at 30 Hz is how a visualiser ends up
    // costing more than the thing it visualises.
    const nBones = (BONES.length / 2) * MAX_HANDS;
    const bonePos = new Float32Array(nBones * 2 * 3);
    this.boneGeo = new THREE.BufferGeometry();
    this.boneGeo.setAttribute('position', new THREE.BufferAttribute(bonePos, 3));
    this.boneGeo.setDrawRange(0, 0);
    this.bones = new THREE.LineSegments(
      this.boneGeo,
      new THREE.LineBasicMaterial({ color: 0x31c8ff, transparent: true, opacity: 0.9, depthTest: false, toneMapped: false }),
    );
    this.bones.renderOrder = 900;
    this.bones.frustumCulled = false;
    this.root.add(this.bones);

    const jointPos = new Float32Array(JOINT_ORDER.length * MAX_HANDS * 3);
    this.jointGeo = new THREE.BufferGeometry();
    this.jointGeo.setAttribute('position', new THREE.BufferAttribute(jointPos, 3));
    this.jointGeo.setDrawRange(0, 0);
    this.joints = new THREE.Points(
      this.jointGeo,
      new THREE.PointsMaterial({ color: 0xa8ecff, size: 0.008, sizeAttenuation: true, depthTest: false, toneMapped: false }),
    );
    this.joints.renderOrder = 901;
    this.joints.frustumCulled = false;
    this.root.add(this.joints);

    /* ---- DOF strip -------------------------------------------------- */

    this.canvas = document.createElement('canvas');
    this.canvas.width = PANEL_W;
    this.canvas.height = PANEL_H;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.panel = new THREE.Mesh(
      new THREE.PlaneGeometry(0.44, 0.44 * (PANEL_H / PANEL_W)),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, toneMapped: false }),
    );
    this.panel.renderOrder = 902;
    this.panel.frustumCulled = false;
    this.root.add(this.panel);

    this._head = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._off = new THREE.Vector3();

    // A ring buffer per action dimension. Bars alone show a pose; what makes
    // this read as *action data* is seeing the numbers move, so each joint
    // carries its own recent history and is drawn as a trace.
    this.hz = 1 / (logger.interval || 1 / 30);
    this.N = Math.max(16, Math.round(TRACE_SECONDS * this.hz));
    this.hist = null; // allocated once the action width is known
    this.cursor = 0;
    this.filled = 0;
    this._sampleAcc = 0;

    // Recent discrete events, kept as trace-sample indices. Without these the
    // traces are numbers wiggling; with them you can see the grasp that starts
    // a span and the insert that ends it, which is the whole claim the exhibit
    // makes about turning motion into labelled action data.
    this.marks = [];
    logger.onEvent((name) => {
      if (!MARKED.has(name)) return;
      this.marks.push({ name, at: this.written });
      if (this.marks.length > 24) this.marks.shift();
    });
    /** Total trace samples ever written; `marks` are stamped against it. */
    this.written = 0;
  }

  _ensureHist(dim) {
    if (this.hist && this.hist.length === dim) return;
    this.hist = Array.from({ length: dim }, () => new Float32Array(this.N));
    this.cursor = 0;
    this.filled = 0;
  }

  /** Newest-last view of one dimension's history. */
  _series(i, out) {
    const buf = this.hist[i];
    const n = this.filled;
    for (let k = 0; k < n; k++) {
      out[k] = buf[(this.cursor - n + k + this.N * 2) % this.N];
    }
    return n;
  }

  toggle(on = !this.enabled) {
    this.enabled = on;
    this.root.visible = on;
    return on;
  }

  update(dt) {
    if (!this.enabled) return;
    this._t += dt;

    // Sample the world now rather than reading the last row the logger wrote.
    //
    // Reading `logger.frames` was the obvious thing and it was wrong: the
    // logger only writes while a task is running, so between tasks the scope
    // sat frozen on whatever pose the last episode ended in. It is the same
    // function either way -- `logger.sample()` is what `logger.update()` calls
    // to build a row -- so "what you see is what gets written" still holds; the
    // difference is only whether the row is also being kept.
    const frame = this.logger.sample();
    if (!frame) {
      this.boneGeo.setDrawRange(0, 0);
      this.jointGeo.setDrawRange(0, 0);
      this.panel.visible = false;
      return;
    }

    if (frame.r) {
      const act = [...frame.r.qL, frame.r.gL, ...frame.r.qR, frame.r.gR];
      this._ensureHist(act.length);
      // Advance the trace at the logger's rate, not the frame rate: the traces
      // then show exactly the samples the dataset would contain.
      this._sampleAcc += dt;
      while (this._sampleAcc >= 1 / this.hz) {
        this._sampleAcc -= 1 / this.hz;
        for (let i = 0; i < act.length; i++) this.hist[i][this.cursor] = act[i];
        this.cursor = (this.cursor + 1) % this.N;
        this.written++;
        if (this.filled < this.N) this.filled++;
        // drop marks that have scrolled off the left edge
        while (this.marks.length && this.marks[0].at < this.written - this.N) this.marks.shift();
      }
    }

    /* ---- skeleton, straight from the frame -------------------------- */

    const bp = this.boneGeo.attributes.position.array;
    const jp = this.jointGeo.attributes.position.array;
    let bi = 0;
    let ji = 0;
    for (const hand of frame.hands) {
      const j = hand.j;
      if (!j) continue;
      for (const p of j) {
        if (!p) continue;
        jp[ji++] = p[0];
        jp[ji++] = p[1];
        jp[ji++] = p[2];
      }
      for (let k = 0; k < BONES.length; k += 2) {
        const a = j[BONES[k]];
        const b = j[BONES[k + 1]];
        if (!a || !b) continue;
        bp[bi++] = a[0]; bp[bi++] = a[1]; bp[bi++] = a[2];
        bp[bi++] = b[0]; bp[bi++] = b[1]; bp[bi++] = b[2];
      }
    }
    this.boneGeo.attributes.position.needsUpdate = true;
    this.jointGeo.attributes.position.needsUpdate = true;
    this.boneGeo.setDrawRange(0, bi / 3);
    this.jointGeo.setDrawRange(0, ji / 3);

    /* ---- the strip -------------------------------------------------- */

    // Redrawn at 12 Hz, not every frame: it is a canvas upload, and nothing on
    // it moves fast enough to need 60.
    if (this._t > 1 / 12) {
      this._t = 0;
      this._drawStrip(frame);
      this.tex.needsUpdate = true;
    }

    // Carried at the bottom left of view like a wrist monitor, billboarded so
    // it stays readable from either eye in a headset. The placement is boxed in
    // on three sides: the bay's own world panel hangs off the right, the step
    // list covers the upper left, and the hand itself works bottom centre.
    this.engine.headPosition(this._head);
    this.engine.headQuaternion(this._q);
    this._off.set(-0.42, -0.4, -0.75).applyQuaternion(this._q);
    this.panel.position.copy(this._head).add(this._off);
    this.panel.quaternion.copy(this._q);
    this.panel.visible = true;
  }

  _drawStrip(frame) {
    const g = this.ctx;
    const spec = this.logger.episode?.robot || this.logger._armSpec;
    const rec = this.logger.recording;

    g.clearRect(0, 0, PANEL_W, PANEL_H);
    g.fillStyle = 'rgba(8,13,18,0.9)';
    g.fillRect(0, 0, PANEL_W, PANEL_H);
    g.strokeStyle = rec ? 'rgba(255,95,109,0.55)' : '#1d2b33';
    g.lineWidth = 2;
    g.strokeRect(1, 1, PANEL_W - 2, PANEL_H - 2);

    /* ---- header ---------------------------------------------------- */

    g.fillStyle = '#39d98a';
    g.font = '600 15px ui-monospace, monospace';
    g.fillText('ACTION VECTOR', 14, 26);

    // Recording or not is the thing a visitor most needs to know, and the
    // scope is useful in both states -- it is a live readout that sometimes
    // also happens to be writing to disk.
    const tag = rec ? '● REC' : '○ LIVE';
    g.fillStyle = rec ? '#ff5f6d' : '#5c6b78';
    g.font = '600 13px ui-monospace, monospace';
    const tw = g.measureText(tag).width;
    g.fillText(tag, PANEL_W - 14 - tw, 26);

    g.fillStyle = '#6b7d8a';
    g.font = '11px ui-monospace, monospace';
    const nJ = frame.hands.reduce((a, h) => a + (h.j ? h.j.length : 0), 0);
    g.fillText(
      `${spec?.model || 'no robot'}   ${frame.hands.length} hand${frame.hands.length === 1 ? '' : 's'}` +
      `   ${nJ} joints   ${this.hz.toFixed(0)} Hz` +
      (rec ? `   ${this.logger.frames.length} frames` : ''),
      14, 44,
    );

    if (!frame.r || !spec) {
      g.fillStyle = '#8b9aab';
      g.font = '12px ui-monospace, monospace';
      g.fillText('robot joint stream unavailable', 14, 76);
      return;
    }

    /* ---- one row per degree of freedom ------------------------------ */

    const short = (n) => n.replace(/^(left|right)_/, '').replace(/_joint$/, '');
    const rows = [
      ...spec.left.map((j, i) => ({ n: short(j.name), lo: j.limit[0], hi: j.limit[1], k: i })),
      { n: 'grip', lo: 0, hi: 1, k: spec.left.length, grip: true },
      ...spec.right.map((j, i) => ({ n: short(j.name), lo: j.limit[0], hi: j.limit[1], k: spec.left.length + 1 + i })),
      { n: 'grip', lo: 0, hi: 1, k: spec.left.length * 2 + 1, grip: true },
    ];
    const per = rows.length / 2;
    const buf = new Float32Array(this.N);

    const drawRow = (r, x, y, w) => {
      const span = r.hi - r.lo || 1;
      const H = 22;
      g.fillStyle = '#5c6b78';
      g.font = '10px ui-monospace, monospace';
      g.fillText(r.n, x, y + 8);

      const tx = x + 92;
      const tw2 = w - 92 - 46;
      g.fillStyle = '#0d1419';
      g.fillRect(tx, y - 3, tw2, H);
      // where zero sits inside this joint's own range
      const zy = y - 3 + H * (1 - (0 - r.lo) / span);
      g.strokeStyle = '#22303a';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(tx, zy);
      g.lineTo(tx + tw2, zy);
      g.stroke();

      // event ticks first, so the trace draws over them
      for (const m of this.marks) {
        const age = this.written - m.at;
        if (age < 0 || age >= this.N) continue;
        const mx = tx + ((this.N - 1 - age) / (this.N - 1)) * tw2;
        g.strokeStyle = MARK_COLOR[m.name] || '#4a5a66';
        g.globalAlpha = 0.55;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(mx, y - 3);
        g.lineTo(mx, y - 3 + H);
        g.stroke();
        g.globalAlpha = 1;
      }

      const n = this._series(r.k, buf);
      if (n > 1) {
        g.strokeStyle = r.grip ? '#ffb547' : '#31c8ff';
        g.lineWidth = 1.6;
        g.beginPath();
        for (let i = 0; i < n; i++) {
          const px = tx + (i / (this.N - 1)) * tw2;
          const t = Math.min(1, Math.max(0, (buf[i] - r.lo) / span));
          const py = y - 3 + H * (1 - t);
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.stroke();

        // the live head of the trace
        const last = buf[n - 1];
        const t = Math.min(1, Math.max(0, (last - r.lo) / span));
        const hx = tx + ((n - 1) / (this.N - 1)) * tw2;
        const hy = y - 3 + H * (1 - t);
        g.fillStyle = r.grip ? '#ffb547' : '#a8ecff';
        g.beginPath();
        g.arc(hx, hy, 2.4, 0, Math.PI * 2);
        g.fill();

        g.fillStyle = '#9fb4c2';
        g.font = '11px ui-monospace, monospace';
        g.fillText(last.toFixed(2).padStart(5), tx + tw2 + 6, y + 9);
      }
    };

    const colW = (PANEL_W - 28 - 16) / 2;
    ['L ARM', 'R ARM'].forEach((title, c) => {
      const x = 14 + c * (colW + 16);
      g.fillStyle = '#c9d6e0';
      g.font = '600 12px ui-monospace, monospace';
      g.fillText(title, x, 66);
      for (let i = 0; i < per; i++) {
        drawRow(rows[c * per + i], x, 88 + i * 34, colW);
      }
    });
  }
}
