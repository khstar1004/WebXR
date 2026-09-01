import * as THREE from 'three';
import { JOINT_ORDER } from '../data/ActionLogger.js';
import { makeLabel } from '../world/materials.js';

/**
 * Makes the recording visible in the world itself.
 *
 * Two things happen here, and both matter more in VR than on a monitor, where
 * there is no DOM overlay to read:
 *
 *  1. Every frame the logger writes drops a glowing marker at the wrist and at
 *     each moving object. One marker == one row in the dataset, so the trail
 *     behind your hand is literally the episode being written.
 *  2. When a task ends, that episode plays back as a ghost skeleton doing what
 *     you just did -- the after-action review that turns "I did a task" into
 *     "I produced training data".
 */

const CAP = 900; // markers alive at once
const LIFE = 6.0; // seconds before a marker fades out

// 24 bones connecting the 25 canonical joints.
const BONES = (() => {
  const idx = (n) => JOINT_ORDER.indexOf(n);
  const out = [];
  const chains = [
    ['wrist', 'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'],
    ['wrist', 'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip'],
    ['wrist', 'middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip'],
    ['wrist', 'ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip'],
    ['wrist', 'pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip'],
  ];
  for (const c of chains) {
    for (let i = 0; i < c.length - 1; i++) out.push([idx(c[i]), idx(c[i + 1])]);
  }
  return out;
})();

export class CaptureViz {
  constructor(scene, logger) {
    this.scene = scene;
    this.logger = logger;

    // ---- live sample markers -----------------------------------------
    const geo = new THREE.OctahedronGeometry(0.012, 0);
    // NOT vertexColors: that define makes the shader read a per-vertex `color`
    // attribute the geometry does not have, and every marker renders black.
    // InstancedMesh.instanceColor alone is what tints these.
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.95,
      toneMapped: false,
      depthWrite: false,
    });
    this.dots = new THREE.InstancedMesh(geo, mat, CAP);
    this.dots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dots.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
    this.dots.frustumCulled = false;
    this.dots.count = 0;
    this.dots.renderOrder = 2;
    scene.add(this.dots);

    this._pos = new Float32Array(CAP * 3);
    this._born = new Float32Array(CAP);
    this._hue = new Float32Array(CAP * 3);
    this._head = 0;
    this._live = 0;
    this._t = 0;
    this._lastFrameCount = 0;

    // ---- ghost replay -------------------------------------------------
    this.ghost = new THREE.Group();
    this.ghost.visible = false;
    scene.add(this.ghost);

    this.ghostJoints = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.016, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0x31c8ff, transparent: true, opacity: 0.95, toneMapped: false }),
      25,
    );
    this.ghostJoints.frustumCulled = false;
    this.ghost.add(this.ghostJoints);

    const boneGeo = new THREE.BufferGeometry();
    boneGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BONES.length * 6), 3));
    this.ghostBones = new THREE.LineSegments(
      boneGeo,
      new THREE.LineBasicMaterial({ color: 0x9fe6ff, transparent: true, opacity: 0.6, toneMapped: false }),
    );
    this.ghostBones.frustumCulled = false;
    this.ghost.add(this.ghostBones);

    this.ghostObjects = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.07, 0.07, 0.07),
      new THREE.MeshBasicMaterial({ color: 0x39d98a, transparent: true, opacity: 0.45, wireframe: true, toneMapped: false }),
      24,
    );
    this.ghostObjects.frustumCulled = false;
    this.ghost.add(this.ghostObjects);

    // Without a caption the ghost just looks like a glitch.
    this.tag = makeLabel('REPLAY', {
      width: 0.62,
      height: 0.17,
      color: '#31c8ff',
      sub: '방금 기록된 동작',
      bg: '#08131b',
      accent: '#31c8ff',
      px: 200,
    });
    this.ghost.add(this.tag);

    this.replay = null;
    this._m = new THREE.Matrix4();
    this._v = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3(1, 1, 1);
  }

  /* ---------------------------------------------------------------- */
  /* live capture markers                                              */
  /* ---------------------------------------------------------------- */

  _push(x, y, z, r, g, b) {
    const i = this._head;
    this._pos[i * 3] = x;
    this._pos[i * 3 + 1] = y;
    this._pos[i * 3 + 2] = z;
    this._born[i] = this._t;
    this._hue[i * 3] = r;
    this._hue[i * 3 + 1] = g;
    this._hue[i * 3 + 2] = b;
    this._head = (i + 1) % CAP;
    this._live = Math.min(CAP, this._live + 1);
  }

  /**
   * One marker per logged frame, so the trail is the dataset, not a metaphor.
   * Samples taken while a hand is parked are deduplicated -- a hundred markers
   * stacked on one spot reads as a blob, not as a trajectory.
   */
  _harvest() {
    const L = this.logger;
    if (!L.recording) return;
    const n = L.frames.length;
    if (n === this._lastFrameCount) return;
    const f = L.frames[n - 1];
    this._lastFrameCount = n;
    if (!f) return;

    for (const hd of f.hands) {
      const held = !!hd.held;
      const p = hd.j?.[0] || hd.p;
      if (p && this._moved('h' + hd.id, p)) {
        this._push(p[0], p[1], p[2], held ? 0.25 : 0.18, held ? 0.9 : 0.78, 1.0);
      }
    }
    for (const tag in f.obj) {
      const o = f.obj[tag];
      if (!o[7]) continue; // only trace objects while they are carried
      if (this._moved('o' + tag, o)) this._push(o[0], o[1], o[2], 0.22, 0.88, 0.5);
    }
  }

  _moved(key, p, min = 0.012) {
    this._last ||= new Map();
    const prev = this._last.get(key);
    if (prev) {
      const dx = p[0] - prev[0];
      const dy = p[1] - prev[1];
      const dz = p[2] - prev[2];
      if (dx * dx + dy * dy + dz * dz < min * min) return false;
    }
    this._last.set(key, [p[0], p[1], p[2]]);
    return true;
  }

  update(dt) {
    this._t += dt;
    this._harvest();

    if (!this._live) {
      this.dots.count = 0;
      this._updateReplay(dt);
      return;
    }

    let written = 0;
    const colors = this.dots.instanceColor.array;
    for (let k = 0; k < this._live; k++) {
      const i = (this._head - 1 - k + CAP * 2) % CAP;
      const age = this._t - this._born[i];
      if (age > LIFE) continue;
      const f = 1 - age / LIFE;
      const s = 0.35 + f * 0.85;
      this._v.set(this._pos[i * 3], this._pos[i * 3 + 1], this._pos[i * 3 + 2]);
      this._s.setScalar(s);
      this._m.compose(this._v, _IDQ, this._s);
      this.dots.setMatrixAt(written, this._m);
      colors[written * 3] = this._hue[i * 3] * f;
      colors[written * 3 + 1] = this._hue[i * 3 + 1] * f;
      colors[written * 3 + 2] = this._hue[i * 3 + 2] * f;
      written++;
    }
    this.dots.count = written;
    this.dots.instanceMatrix.needsUpdate = true;
    this.dots.instanceColor.needsUpdate = true;

    this._updateReplay(dt);
  }

  clear() {
    this._live = 0;
    this._head = 0;
    this.dots.count = 0;
    this._lastFrameCount = 0;
    this._last?.clear();
  }

  /* ---------------------------------------------------------------- */
  /* ghost replay                                                      */
  /* ---------------------------------------------------------------- */

  /** The caption billboards toward this camera during replay. */
  setCamera(cam) {
    this.camera = cam;
  }

  /** Play a finished episode back as a skeleton, in place. */
  startReplay(episode, { speed = 1.35, loops = 3, paused = false, label } = {}) {
    if (!episode?.frames?.length) return false;
    const frames = episode.frames.filter((f) => f.hands?.length);
    if (!frames.length) return false;
    this.replay = {
      id: episode.id,
      frames,
      t: 0,
      speed,
      loops,
      loop: 0,
      paused,
      duration: frames[frames.length - 1].ts - frames[0].ts || 1,
      t0: frames[0].ts,
    };
    if (label !== undefined) this.setTag(label);
    this.ghost.visible = true;
    return true;
  }

  /**
   * Park the ghost on one instant of the episode. This is what makes the
   * annotation timeline worth scrubbing: the pose under the playhead is the
   * pose you are labelling, standing in front of you at full size.
   */
  scrub(t) {
    const r = this.replay;
    if (!r) return;
    r.paused = true;
    r.t = Math.max(0, Math.min(r.duration, t));
  }

  setPaused(p) {
    if (this.replay) this.replay.paused = p;
  }

  setSpeed(s) {
    if (this.replay) this.replay.speed = s;
  }

  /** Seconds into the episode the ghost is currently posed at. */
  get replayTime() {
    return this.replay?.t ?? 0;
  }
  get replayDuration() {
    return this.replay?.duration ?? 0;
  }
  get replayPaused() {
    return !!this.replay?.paused;
  }
  get replayId() {
    return this.replay?.id ?? null;
  }

  /**
   * Where a window should attach a tether when it is talking about the ghost.
   * Null whenever there is no ghost to point at.
   */
  get ghostAnchor() {
    return this.replay && this.ghost.visible ? this.tag.position : null;
  }

  /** Retitle the floating caption above the ghost. */
  setTag(text, sub = '기록된 동작') {
    if (this._tagText === text) return;
    this._tagText = text;
    const next = makeLabel(text, {
      width: 0.62,
      height: 0.17,
      color: '#31c8ff',
      sub,
      bg: '#08131b',
      accent: '#31c8ff',
      px: 200,
    });
    next.position.copy(this.tag.position);
    this.ghost.remove(this.tag);
    this.tag.material?.map?.dispose?.();
    this.tag.material?.dispose?.();
    this.tag = next;
    this.ghost.add(this.tag);
  }

  stopReplay() {
    this.replay = null;
    this.ghost.visible = false;
  }

  get replaying() {
    return !!this.replay;
  }

  _updateReplay(dt) {
    const r = this.replay;
    if (!r) return;
    if (!r.paused) {
      r.t += dt * r.speed;
      if (r.t > r.duration) {
        r.loop++;
        if (r.loop >= r.loops) {
          this.stopReplay();
          return;
        }
        r.t = 0;
      }
    }

    // nearest recorded frame for the current playback time
    const target = r.t0 + r.t;
    let lo = 0;
    let hi = r.frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (r.frames[mid].ts < target) lo = mid + 1;
      else hi = mid;
    }
    const f = r.frames[lo];
    const hd = f.hands[0];
    if (!hd) return;

    const j = hd.j;
    let n = 0;
    if (j) {
      for (let i = 0; i < 25; i++) {
        const p = j[i];
        if (!p) continue;
        this._v.set(p[0], p[1], p[2]);
        this._m.compose(this._v, _IDQ, _ONE);
        this.ghostJoints.setMatrixAt(n++, this._m);
      }
      const bp = this.ghostBones.geometry.attributes.position;
      let b = 0;
      for (const [a, c] of BONES) {
        const pa = j[a];
        const pc = j[c];
        if (!pa || !pc) continue;
        bp.array[b++] = pa[0];
        bp.array[b++] = pa[1];
        bp.array[b++] = pa[2];
        bp.array[b++] = pc[0];
        bp.array[b++] = pc[1];
        bp.array[b++] = pc[2];
      }
      bp.needsUpdate = true;
      this.ghostBones.geometry.setDrawRange(0, b / 3);
    } else if (hd.p) {
      this._v.set(hd.p[0], hd.p[1], hd.p[2]);
      this._m.compose(this._v, _IDQ, _ONE);
      this.ghostJoints.setMatrixAt(n++, this._m);
      this.ghostBones.geometry.setDrawRange(0, 0);
    }
    this.ghostJoints.count = n;
    this.ghostJoints.instanceMatrix.needsUpdate = true;

    const wrist = j?.[0] || hd.p;
    if (wrist && this.camera) {
      this.tag.position.set(wrist[0], wrist[1] + 0.34, wrist[2]);
      this.tag.lookAt(this.camera.getWorldPosition(this._v));
    }

    let o = 0;
    for (const tag in f.obj) {
      const a = f.obj[tag];
      this._v.set(a[0], a[1], a[2]);
      this._q.set(a[3], a[4], a[5], a[6]);
      this._m.compose(this._v, this._q, _ONE);
      this.ghostObjects.setMatrixAt(o++, this._m);
      if (o >= 24) break;
    }
    this.ghostObjects.count = o;
    this.ghostObjects.instanceMatrix.needsUpdate = true;
  }
}

const _IDQ = new THREE.Quaternion();
const _ONE = new THREE.Vector3(1, 1, 1);
