import * as THREE from 'three';
import { Draw, C, rgba } from './ui2d.js';

/**
 * The toasts, for the headset.
 *
 * Everything short and urgent in this app -- "walk into a bay", the reason a
 * step was failed, "nothing to label yet", the augmentation that was drawn for
 * this run -- goes out through `Hud.toast`, which writes to a DOM overlay. A
 * DOM overlay is not composited into an immersive session, so in VR every one
 * of those messages was simply lost: the error tone played and nothing said
 * why. This is the same strip, painted to a canvas and hung in the room.
 *
 * It sits a metre ahead of the eyes and a little below them, and it *follows*
 * the head rather than being bolted to it: a head-locked sheet is the one
 * thing in VR that reads as "stuck to my face", and a sheet that eases after
 * the gaze reads as a notification card the room is holding up for you. It is
 * drawn with depth testing off so a bench between you and it cannot cut it in
 * half, and it draws nothing at all outside an XR session -- the DOM strip is
 * still the right answer on a monitor.
 */

const W = 720;
const H = 200;
const WIDTH = 0.46; // metres
const LIFE = 2.6; // seconds a toast stays up, matching the DOM one
const ROW = 88; // canvas px per toast
const KIND = {
  ok: { color: C.ok, mark: '✓' },
  info: { color: C.accent, mark: 'i' },
  warn: { color: C.warn, mark: '▲' },
  bad: { color: C.bad, mark: '✕' },
};

const _head = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _target = new THREE.Vector3();
const _look = new THREE.Vector3();

export class Toast3D {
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
    this.mesh.name = 'toast3d';
    this.mesh.renderOrder = 60;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    engine.scene.add(this.mesh);

    /** @type {{msg:string,kind:string,sub:string,t:number}[]} newest first */
    this.items = [];
    this._dirty = false;
    this._acc = 0;
    this._placed = false;
  }

  push(msg, kind = '', sub = '') {
    this.items.unshift({ msg: String(msg), kind, sub: String(sub || ''), t: 0 });
    if (this.items.length > 2) this.items.length = 2;
    this._dirty = true;
  }

  update(dt) {
    for (const it of this.items) it.t += dt;
    const n = this.items.length;
    this.items = this.items.filter((it) => it.t < LIFE);
    if (this.items.length !== n) this._dirty = true;

    const on = this.engine.mode === 'xr' && this.items.length > 0;
    if (!on) {
      this.mesh.visible = false;
      this._placed = false;
      return;
    }

    // Where it wants to be: ahead of the eyes on the horizontal, just below
    // the line of sight, so it is read without lowering the head far enough to
    // lose what the hands are doing.
    const head = this.engine.headPosition(_head);
    this.engine.headQuaternion(_q);
    _fwd.set(0, 0, -1).applyQuaternion(_q).setY(0);
    if (_fwd.lengthSq() < 1e-4) _fwd.set(0, 0, -1);
    _fwd.normalize();
    _target.copy(head).addScaledVector(_fwd, 1.05);
    _target.y = head.y - 0.3;

    if (!this._placed) {
      this.mesh.position.copy(_target);
      this._placed = true;
    } else {
      this.mesh.position.lerp(_target, Math.min(1, dt * 5));
    }
    // Always squared to the head, upright, tipped to meet the line of sight.
    _look.subVectors(head, this.mesh.position);
    this.mesh.rotation.set(0, Math.atan2(_look.x, _look.z), 0);
    const flat = Math.hypot(_look.x, _look.z);
    // The card hangs below the eyes, so the head is *above* it and its face
    // has to tip *up* to meet the gaze. A positive rotation about local X
    // turns the +Z face downward (right-hand rule), so the angle goes in
    // negated -- without that the card leaned away from the reader by the
    // same amount it should have leaned toward them.
    this.mesh.rotateX(-THREE.MathUtils.clamp(Math.atan2(_look.y, flat) * 0.85, -0.6, 0.6));
    this.mesh.visible = true;

    // The fade is painted, so repaint at a modest rate while anything is up.
    this._acc += dt;
    if (this._dirty || this._acc > 1 / 20) {
      this._acc = 0;
      this._dirty = false;
      this._paint();
    }
  }

  _paint() {
    const d = this.d;
    const g = this.g;
    d.reset();
    this.items.forEach((it, i) => {
      const k = KIND[it.kind] || KIND.ok;
      // in over 120 ms, hold, out over the last 350 ms
      const a = Math.min(1, it.t / 0.12) * Math.min(1, (LIFE - it.t) / 0.35);
      if (a <= 0) return;
      const y = 8 + i * (ROW + 8);
      const x = 8;
      const w = W - 16;
      g.save();
      g.globalAlpha = a;
      // rises into place as it appears
      g.translate(0, (1 - Math.min(1, it.t / 0.12)) * 10);
      g.shadowColor = 'rgba(0,0,0,0.55)';
      g.shadowBlur = 18;
      g.shadowOffsetY = 4;
      d.fillRR(x, y, w, ROW, 8, 'rgba(14,16,12,0.92)');
      g.shadowColor = 'transparent';
      d.strokeRR(x + 0.5, y + 0.5, w - 1, ROW - 1, 8, rgba(k.color, 0.55), 1.5);
      // signal rail down the leading edge
      d.fillRR(x + 6, y + 10, 5, ROW - 20, 2.5, k.color);
      // glyph in a stamped well
      d.fillRR(x + 24, y + ROW / 2 - 22, 44, 44, 6, 'rgba(0,0,0,0.45)');
      d.text(k.mark, x + 46, y + ROW / 2 + 1, {
        size: 24,
        weight: 800,
        mono: true,
        color: k.color,
        align: 'center',
        glow: k.color,
        glowBlur: 12,
      });
      const hasSub = !!it.sub;
      d.text(it.msg, x + 84, y + ROW / 2 - (hasSub ? 13 : 0), {
        size: 30,
        weight: 800,
        color: C.text,
        max: w - 100,
      });
      if (hasSub) {
        d.text(it.sub, x + 86, y + ROW / 2 + 19, {
          size: 16,
          weight: 700,
          mono: true,
          track: 1.6,
          color: rgba(k.color, 0.85),
          max: w - 100,
        });
      }
      g.restore();
    });
    this.tex.needsUpdate = true;
  }
}
