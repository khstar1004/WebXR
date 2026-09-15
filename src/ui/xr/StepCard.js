import * as THREE from 'three';
import { Draw, C, rgba } from './ui2d.js';

/**
 * The current step, under the gaze, for the headset.
 *
 * On a monitor the task panel sits in the corner of the screen and is read
 * without looking away from the work. In a headset the only place the steps
 * were written was the bay's signage, which is wherever the bay put it --
 * behind the operator once they turn to the bench, out of the frame once
 * they lean into a hatch. So every run in VR became "look up at the sign,
 * look back down, forget the hint". This is the corner of the screen,
 * brought into the room: a small card that eases after the head, hung low
 * enough to stay out of the hands' way, that says which step this is, what
 * it wants, and how long the run has been going.
 *
 * It is also where a bay says "press START" when you walk into it, and where
 * the result is held for a few seconds when you finish, so the operator never
 * has to go looking for either. Desktop draws nothing here; the DOM does.
 */

const W = 760;
const H = 168;
const WIDTH = 0.42; // metres
const RESULT_HOLD = 5; // seconds the completion card stays before the bay hint returns

const _head = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _target = new THREE.Vector3();
const _look = new THREE.Vector3();

export class StepCard {
  /** @param {import('../../core/Engine.js').Engine} engine */
  constructor(engine) {
    this.engine = engine;
    this.cv = document.createElement('canvas');
    this.cv.width = W;
    this.cv.height = H;
    this.g = this.cv.getContext('2d');
    this.d = new Draw(this.g, W, H);

    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(WIDTH, WIDTH * (H / W)),
      new THREE.MeshBasicMaterial({
        map: this.tex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.mesh.name = 'stepCard';
    this.mesh.renderOrder = 59; // under the toasts
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    engine.scene.add(this.mesh);

    /** @type {null|{kind:'task'|'armed', title:string, step?:number, total?:number, label:string, hint?:string, time?:number}} */
    this.info = null;
    this._result = null;
    this._resultT = 0;
    this._key = '';
    this._acc = 0;
    this._placed = false;
    this._shown = null;
  }

  /** What the card should say this frame; null hides it (unless a result is being held). */
  set(info) {
    this.info = info;
  }

  /** Hold the completion card for a few seconds. */
  flashResult(r) {
    this._result = {
      kind: 'result',
      title: r.spec.title,
      label: r.best ? '임무 완료 · 신기록' : '임무 완료',
      hint: `${r.time.toFixed(1)}s · 오류 ${r.errors} · 다시: START · 다음: 손목 메뉴`,
      rank: r.rank,
    };
    this._resultT = 0;
    this._key = '';
  }

  /** The card's content right now, for anyone asking (tests, the console). */
  get shown() {
    return this._shown;
  }

  update(dt) {
    if (this._result) {
      this._resultT += dt;
      if (this._resultT > RESULT_HOLD) this._result = null;
    }
    // A run starting while the result is up takes the card back at once.
    const show = this.info?.kind === 'task' ? this.info : this._result || this.info;
    this._shown = show;
    const on = this.engine.mode === 'xr' && !!show;
    if (!on) {
      this.mesh.visible = false;
      this._placed = false;
      this._key = '';
      return;
    }

    // Ahead and below the eyes, lower than the toasts so both can be up.
    const head = this.engine.headPosition(_head);
    this.engine.headQuaternion(_q);
    _fwd.set(0, 0, -1).applyQuaternion(_q).setY(0);
    if (_fwd.lengthSq() < 1e-4) _fwd.set(0, 0, -1);
    _fwd.normalize();
    _target.copy(head).addScaledVector(_fwd, 1.15);
    _target.y = head.y - 0.46;

    if (!this._placed) {
      this.mesh.position.copy(_target);
      this._placed = true;
    } else {
      // Slower than the toast: this one is always up, and a card that chases
      // every glance is a card you stop being able to read.
      this.mesh.position.lerp(_target, Math.min(1, dt * 3.2));
    }
    _look.subVectors(head, this.mesh.position);
    this.mesh.rotation.set(0, Math.atan2(_look.x, _look.z), 0);
    const flat = Math.hypot(_look.x, _look.z);
    this.mesh.rotateX(-THREE.MathUtils.clamp(Math.atan2(_look.y, flat) * 0.85, -0.7, 0.7));
    this.mesh.visible = true;

    // Repaint when the words change; the clock alone at 5 Hz.
    const key = `${show.kind}|${show.title}|${show.step}|${show.total}|${show.label}|${show.hint}|${show.rank}`;
    this._acc += dt;
    if (key !== this._key || (show.time !== undefined && this._acc > 0.2)) {
      this._key = key;
      this._acc = 0;
      this._paint(show);
    }
  }

  _paint(s) {
    const d = this.d;
    const g = this.g;
    d.reset();
    const color = s.kind === 'task' ? C.accent : s.kind === 'result' ? C.ok : C.sand;
    const x = 8;
    const y = 8;
    const w = W - 16;
    const h = H - 16;
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.5)';
    g.shadowBlur = 16;
    g.shadowOffsetY = 4;
    d.fillRR(x, y, w, h, 10, 'rgba(12,14,11,0.9)');
    g.shadowColor = 'transparent';
    d.strokeRR(x + 0.5, y + 0.5, w - 1, h - 1, 10, rgba(color, 0.5), 1.5);
    d.fillRR(x + 6, y + 12, 5, h - 24, 2.5, color);

    // Top line: the caption -- which step, or which bay, or the rank.
    const cap =
      s.kind === 'task'
        ? `STEP ${s.step}/${s.total}  ·  ${s.title}`
        : s.kind === 'result'
          ? `RANK ${s.rank}  ·  ${s.title}`
          : `BAY  ·  ${s.title}`;
    d.text(cap, x + 28, y + 30, { size: 17, weight: 700, mono: true, track: 1.4, color: rgba(color, 0.9), max: w - 200 });

    // The clock, top right, task only -- with the recording lamp beside it,
    // so "am I being recorded" is answered on the same card as "what now".
    if (s.time !== undefined) {
      d.text(`${s.time.toFixed(1)}s`, x + w - 22, y + 30, {
        size: 24, weight: 800, mono: true, color: C.text, align: 'right',
      });
      d.lamp(x + w - 150, y + 30, Math.floor(s.time * 2) % 2 === 0, C.bad, 6);
      d.text('REC', x + w - 138, y + 30, { size: 13, weight: 800, mono: true, track: 1.4, color: C.bad });
    }

    // The line that matters.
    d.text(s.label, x + 28, y + 76, { size: 36, weight: 800, color: C.text, max: w - 56 });
    if (s.hint) {
      d.text(s.hint, x + 28, y + 122, { size: 20, weight: 600, color: rgba(C.text, 0.72), max: w - 56 });
    }
    g.restore();
    this.tex.needsUpdate = true;
  }
}
