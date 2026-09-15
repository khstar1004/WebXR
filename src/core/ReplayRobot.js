import * as THREE from 'three';
import { Operator } from './Operator.js';
import { mat, glow, makeLabel, setLabelText } from '../world/materials.js';
import { box, cyl, sph } from '../world/props.js';
import { PALETTE } from '../config.js';

/**
 * The humanoid that plays your work back to you.
 *
 * Every episode already carries the Unitree G1's joint angles, thirty times a
 * second, because the live operator robot is solved onto the visitor's hands
 * while they work (see `ActionLogger._robot`). That makes the recording a
 * joint-space command stream, and the honest way to show "this is what a
 * robot learns from you" is to feed it back into the same robot and watch it
 * move. No retargeting, no interpretation: the angles in the file, on the
 * machine they were written for.
 *
 * This is a second G1 -- the same asset the operator is -- mounted from the
 * waist up on a column in the lobby, like the bimanual demonstrators that
 * stand in robotics labs. Every task in the hall is upper-body work, so the
 * legs would only ever have stood still; taking them off puts the arms at bench
 * height for a visitor walking up to it and says plainly that what is being
 * reproduced is the manipulation, not the walk to the bay.
 *
 * Alongside the arms it stages the objects the episode touched as translucent
 * ghosts, carried into its own frame by the base pose the logger writes with
 * every robot record (`r.b`). So the radio the visitor picked up appears in
 * front of *this* robot's hands, and the hands close on it where they closed
 * the first time.
 *
 * Nothing here is networked or recorded: it is a viewer for the archive, the
 * last stop on the perform -> record -> label -> train loop the exhibit draws.
 */

// Links taken off the model: everything below the pelvis.
const LEGS = /^(left|right)_(hip|knee|ankle)/;
// Seconds the final pose is held before the arms come home, and how long
// the return takes.
const HOLD = 0.7;
const RETURN = 0.9;

const UP = new THREE.Vector3(0, 1, 0);
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

export class ReplayRobot {
  /**
   * Stand a replay unit in the scene. Rejects if `g1.glb` is missing, exactly
   * as `Operator.load` does -- there is no fallback figure.
   *
   * @param {THREE.Object3D} scene
   * @param {{x:number,y?:number,z:number,yaw?:number}} place floor point + heading
   * @param {{world?:import('./Interactables.js').InteractionWorld}} [opts]
   *   the interaction world, for cloning the props an episode touched
   */
  static async load(scene, place, opts = {}) {
    const group = new THREE.Group();
    group.name = 'replayRobot';
    group.position.set(place.x, place.y ?? 0, place.z);
    group.rotation.y = place.yaw ?? 0;
    scene.add(group);
    const op = await Operator.load(group);
    return new ReplayRobot(group, op, opts);
  }

  constructor(group, operator, { world = null, accent = PALETTE.accent } = {}) {
    this.group = group;
    this.op = operator;
    this.world = world;
    this.accent = accent;
    /** @type {null|{ep:object,frames:object[],t:number,i:number,dur:number,t0:number,speed:number,ghosts:Map}} */
    this.playing = null;
    this._ease = 0;
    this._from = null;
    this._breath = Math.random() * 10;
    this._count = 0;
    // The lobby column is home. A replay at a bay moves the whole robot -- the
    // column included -- to the recorded base and brings it back afterwards;
    // the console with the button stays put, because that is where the
    // visitor who pressed it is standing.
    this.home = { pos: group.position.clone(), yaw: group.rotation.y };
    this._away = false;

    // Whole robot drawn -- this one is never stood inside -- legs excepted.
    operator.setThirdPerson(true);
    operator.setLinkFilter(LEGS);
    operator.setGrip('left', 0.25);
    operator.setGrip('right', 0.25);
    this.rest = this._angles();

    this.group.updateWorldMatrix(true, true);
    this._buildStand();

    this.ghostRoot = new THREE.Group();
    this.ghostRoot.name = 'replayGhosts';
    group.add(this.ghostRoot);
    this.ghostMat = new THREE.MeshStandardMaterial({
      color: accent,
      emissive: accent,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      roughness: 0.6,
      metalness: 0.1,
    });
    // ...brighter while the recorded hand had hold of it.
    this.heldMat = this.ghostMat.clone();
    this.heldMat.opacity = 0.72;
    this.heldMat.emissiveIntensity = 0.9;

    this.setIdle(0);
  }

  /* ---------------------------------------------------------------- */
  /* furniture                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * Column, base plate, a console post with the REPLAY button, and a sign
   * over the head that says what is playing.
   */
  _buildStand() {
    const g = this.group;
    const steel = mat(0x8a929c, 0.45, 0.7);
    const dark = mat(0x22282f, 0.7, 0.4);

    // Column top: just under the pelvis block, measured off the mesh itself so
    // a different bake of the model still lands the torso on the post.
    const pelvis = this.op.links.get('pelvis');
    let colH = 0.78;
    if (pelvis?.isMesh) {
      pelvis.geometry.computeBoundingBox();
      _box.copy(pelvis.geometry.boundingBox).applyMatrix4(pelvis.matrixWorld);
      _v.set(0, _box.min.y, 0);
      g.worldToLocal(_v);
      colH = Math.max(0.3, _v.y + 0.03);
    }
    g.add(cyl(0.3, 0.04, dark, 0, 0.02, 0));
    g.add(cyl(0.065, colH, steel, 0, colH / 2, 0));
    g.add(cyl(0.12, 0.05, dark, 0, colH - 0.025, 0));
    const plate = makeLabel('UNITREE G1  ·  REPLAY UNIT', {
      width: 0.34,
      height: 0.05,
      color: '#8b9aab',
      px: 140,
    });
    plate.position.set(0, colH * 0.55, -0.068);
    plate.rotation.y = Math.PI;
    g.add(plate);

    // The console: the same post the bays start from, turned to face whoever
    // walks up. Its head tilts toward the visitor, who stands on -z. It hangs
    // off the scene at the home pose, not off the robot, so it stays in the
    // lobby while the robot is away at a bay.
    this.console = new THREE.Group();
    this.console.name = 'replayConsole';
    this.console.position.copy(this.home.pos);
    this.console.rotation.y = this.home.yaw;
    (g.parent || g).add(this.console);
    const post = new THREE.Group();
    post.add(cyl(0.14, 0.04, dark, 0, 0.02, 0));
    post.add(cyl(0.05, 0.92, dark, 0, 0.46, 0));
    const head = box(0.26, 0.07, 0.2, dark, 0, 0.95, 0);
    head.rotation.x = -0.3;
    post.add(head);
    this.button = cyl(0.05, 0.032, mat(0x1e7a4a, 0.5, 0.2), 0, 0.995, 0.02);
    this.button.rotation.x = -0.3;
    post.add(this.button);
    const lbl = makeLabel('REPLAY', { width: 0.17, height: 0.045, color: '#39d98a', px: 120 });
    lbl.position.set(0, 0.972, 0.13);
    lbl.rotation.x = -Math.PI / 2 + 0.3;
    post.add(lbl);
    this.lamp = sph(0.014, glow(0x6b7783, 0.9), 0.1, 0.99, 0.04);
    post.add(this.lamp);
    post.position.set(0, 0, -0.66);
    post.rotation.y = Math.PI;
    this.console.add(post);
    this.post = post;

    // Sign over the head. Height read off the robot, not assumed.
    this.op.headWorld(_v);
    g.worldToLocal(_v);
    const signY = _v.y + 0.34;
    this.sign = makeLabel('동작 재현', {
      width: 1.0,
      height: 0.26,
      sub: 'HUMANOID REPLAY',
      px: 320,
      accent: '#39d98a',
    });
    this.sign.position.set(0, signY, 0);
    this.sign.rotation.y = Math.PI;
    g.add(this.sign);

    // Progress under it, growing to the visitor's right.
    this.barPivot = new THREE.Group();
    this.barPivot.position.set(0.48, signY - 0.16, 0);
    this.bar = box(0.96, 0.016, 0.012, glow(this.accent, 0.9), -0.48, 0, 0);
    this.barPivot.add(this.bar);
    this.barPivot.scale.x = 0.001;
    g.add(this.barPivot);
    const rail = box(0.96, 0.004, 0.006, glow(0x6b7783, 0.5), 0, signY - 0.16, 0.004);
    g.add(rail);
  }

  /**
   * Repaint the sign. The full option set goes every time: `setLabelText`
   * only carries what it is given, and a repaint at the default size would
   * stretch the texture across the plate.
   */
  _sign(text, sub, accent) {
    setLabelText(this.sign, text, { width: 1.0, height: 0.26, px: 320, sub, accent });
  }

  /* ---------------------------------------------------------------- */
  /* state                                                             */
  /* ---------------------------------------------------------------- */

  get busy() {
    return !!this.playing;
  }

  /** 0..1 through the current episode, or 0. */
  get progress() {
    const p = this.playing;
    return p && p.dur > 0 ? clamp(p.t / p.dur, 0, 1) : 0;
  }

  /**
   * Nothing playing: say how much there is to play.
   * @param {number} count episodes on file
   * @param {boolean} fresh a new one just landed
   */
  setIdle(count, fresh = false) {
    this._count = count;
    if (this.playing) return;
    const sub = !count
      ? 'NO EPISODES YET  ·  임무를 하나 완료하십시오'
      : fresh
        ? `NEW EPISODE  ·  ${count} ON FILE  ·  PRESS REPLAY`
        : `${count} EPISODE${count === 1 ? '' : 'S'} ON FILE  ·  PRESS REPLAY`;
    this._sign('동작 재현', sub, fresh ? '#ffb547' : '#39d98a');
    this.lamp.material = glow(fresh ? PALETTE.warn : 0x6b7783, 0.9);
  }

  /**
   * Play an episode from the archive. Returns false if it carries no robot
   * frames -- a checkout without `g1.glb`, or a run from before the robot
   * loaded -- in which case there is nothing for this machine to do.
   *
   * By default the robot performs *where the episode was recorded*: the group
   * is moved to the recorded base every frame, so the arms work at the bench
   * they were recorded at and the ghosts land on the real props. `inPlace`
   * keeps it on the lobby column and brings the props to it instead.
   *
   * @param {object} ep an entry of `ActionLogger.archive`
   * @param {{speed?:number,inPlace?:boolean}} [opts]
   */
  play(ep, { speed = 1, inPlace = false } = {}) {
    const frames = (ep?.frames || []).filter((f) => f.r?.qR?.length === 7 && f.r?.qL?.length === 7);
    if (frames.length < 2) return false;
    if (this.playing) this._clearGhosts();
    this._ease = 0;
    this._from = null;

    const tags = new Set();
    for (const f of frames) for (const k in f.obj || {}) tags.add(k);
    const ghosts = new Map();
    for (const tag of tags) {
      const ghost = this._ghostFor(tag);
      if (ghost) ghosts.set(tag, ghost);
    }

    const t0 = frames[0].ts;
    const dur = Math.max(0.001, frames[frames.length - 1].ts - t0);
    this.playing = { ep, frames, t: 0, i: 0, dur, t0, speed, ghosts, inPlace };
    if (inPlace) this._goHome();
    else this._away = true;
    this._sign(
      ep.title || ep.task || '동작 재현',
      `REPLAY  ·  ${frames.length} FRAMES  ·  ${dur.toFixed(1)} s${ep.rank ? `  ·  RANK ${ep.rank}` : ''}`,
      '#39d98a',
    );
    this.lamp.material = glow(this.accent, 1);
    this.barPivot.scale.x = 0.001;
    this._pose(frames[0], frames[0], 0);
    return true;
  }

  /** Stop wherever it is and come home. */
  stop() {
    if (!this.playing) return false;
    this._finish();
    return true;
  }

  /** Back on the lobby column, facing the spawn. */
  _goHome() {
    this.group.position.copy(this.home.pos);
    this.group.rotation.y = this.home.yaw;
    this._away = false;
  }

  _finish() {
    this._clearGhosts();
    this.playing = null;
    this._from = this._angles();
    this._ease = RETURN;
    this.barPivot.scale.x = 0.001;
    this.setIdle(this._count);
  }

  /* ---------------------------------------------------------------- */
  /* per frame                                                         */
  /* ---------------------------------------------------------------- */

  update(dt) {
    const p = this.playing;
    if (p) {
      p.t += dt * p.speed;
      const ts = p.t0 + p.t;
      const fr = p.frames;
      // Frames are in order; the playhead only ever moves forward, so this is
      // a step or two a frame, not a search.
      while (p.i < fr.length - 2 && fr[p.i + 1].ts <= ts) p.i++;
      const a = fr[p.i];
      const b = fr[Math.min(p.i + 1, fr.length - 1)];
      const span = b.ts - a.ts;
      const k = span > 1e-6 ? clamp((ts - a.ts) / span, 0, 1) : 1;
      this._pose(a, b, k);
      this.barPivot.scale.x = Math.max(0.001, this.progress);
      if (p.t > p.dur + HOLD) this._finish();
      return;
    }

    if (this._ease > 0 && this._from) {
      this._ease = Math.max(0, this._ease - dt);
      const s = 1 - this._ease / RETURN;
      const e = s * s * (3 - 2 * s);
      this._blend(this._from, this.rest, e);
      if (this._ease <= 0) {
        this._from = null;
        // Arms folded at the bench; now back to the lobby column.
        if (this._away) this._goHome();
      }
      return;
    }

    // At rest: a breath, so a machine waiting for a button does not read as a
    // mannequin.
    this._breath += dt;
    const w = Math.sin(this._breath * 1.3);
    const R = this.rest;
    for (const arm of [this.op.armL, this.op.armR]) {
      const q = arm === this.op.armL ? R.L : R.R;
      arm.chain[0].set(q[0] + w * 0.012);
      arm.chain[3].set(q[3] + w * 0.01);
    }
    this.op.setGrip('left', 0.25 + w * 0.02);
    this.op.setGrip('right', 0.25 + w * 0.02);
  }

  /** Current joint state, in the shape `_blend` takes. */
  _angles() {
    const op = this.op;
    return {
      L: op.armL.chain.map((j) => j.angle),
      R: op.armR.chain.map((j) => j.angle),
      W: op.waist.map((j) => j.angle),
      gL: op.handL[0] ? op.handL[0].joint.angle / op.handL[0].closed : 0.25,
      gR: op.handR[0] ? op.handR[0].joint.angle / op.handR[0].closed : 0.25,
    };
  }

  _blend(from, to, k) {
    const op = this.op;
    op.armL.chain.forEach((j, i) => j.set(lerp(from.L[i], to.L[i], k)));
    op.armR.chain.forEach((j, i) => j.set(lerp(from.R[i], to.R[i], k)));
    op.waist.forEach((j, i) => j.set(lerp(from.W[i] ?? 0, to.W[i] ?? 0, k)));
    op.setGrip('left', lerp(from.gL, to.gL, k));
    op.setGrip('right', lerp(from.gR, to.gR, k));
  }

  /** Pose the robot and its ghosts between two recorded frames. */
  _pose(a, b, k) {
    const op = this.op;
    const ra = a.r;
    const rb = b.r;
    op.armL.chain.forEach((j, i) => j.set(lerp(ra.qL[i], rb.qL[i], k)));
    op.armR.chain.forEach((j, i) => j.set(lerp(ra.qR[i], rb.qR[i], k)));
    if (ra.qW && rb.qW) op.waist.forEach((j, i) => j.set(lerp(ra.qW[i] ?? 0, rb.qW[i] ?? 0, k)));
    op.setGrip('left', lerp(ra.gL ?? 0, rb.gL ?? 0, k));
    op.setGrip('right', lerp(ra.gR ?? 0, rb.gR ?? 0, k));

    const p = this.playing;
    if (!p) return;

    // The robot's own frame at this instant: where the recorded root stood and
    // which way it faced. Everything the episode touched is expressed relative
    // to that, then hung off this robot's root, which is the group origin.
    baseOf(a, _baseA);
    baseOf(b, _baseB);
    _basePos.set(lerp(_baseA[0], _baseB[0], k), lerp(_baseA[1], _baseB[1], k), lerp(_baseA[2], _baseB[2], k));
    let dy = _baseB[3] - _baseA[3];
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const yaw = _baseA[3] + dy * k;
    _unyaw.setFromAxisAngle(UP, -yaw);

    // At the bay: the group *is* the recorded base, so the ghosts computed
    // below in base coordinates land exactly where the real props were.
    if (!p.inPlace) {
      this.group.position.copy(_basePos);
      this.group.rotation.y = yaw;
    }
    if (!p.ghosts.size) return;

    for (const [tag, ghost] of p.ghosts) {
      const pa = a.obj?.[tag];
      const pb = b.obj?.[tag];
      if (!pa && !pb) {
        ghost.node.visible = false;
        continue;
      }
      const from = pa || pb;
      const to = pb || pa;
      ghost.node.visible = true;
      _gp.set(lerp(from[0], to[0], k), lerp(from[1], to[1], k), lerp(from[2], to[2], k));
      _qa.set(from[3], from[4], from[5], from[6]);
      _qb.set(to[3], to[4], to[5], to[6]);
      _qa.slerp(_qb, k);
      _gp.sub(_basePos).applyQuaternion(_unyaw);
      ghost.node.position.copy(_gp);
      ghost.node.quaternion.copy(_unyaw).multiply(_qa);
      const held = (k < 0.5 ? from[7] : to[7]) === 1;
      if (held !== ghost.held) {
        ghost.held = held;
        for (const m of ghost.meshes) m.material = held ? this.heldMat : this.ghostMat;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* ghosts                                                            */
  /* ---------------------------------------------------------------- */

  /**
   * A translucent copy of the prop with this tag, built mesh by mesh off the
   * live object. `Object3D.clone` is not used: the interactables hang
   * themselves off the meshes' `userData`, which a clone would try to
   * serialise. The copy's meshes sit where the originals sit relative to the
   * object's own position and heading, which is the frame the logger recorded.
   */
  _ghostFor(tag) {
    const src = this.world?.grabbables?.find((g) => g.tag === tag);
    if (!src) return null;
    const obj = src.object;
    obj.updateWorldMatrix(true, true);
    obj.getWorldPosition(_v);
    obj.getWorldQuaternion(_q);
    _frameInv.compose(_v, _q, _one).invert();

    const node = new THREE.Group();
    node.name = `ghost_${tag}`;
    const meshes = [];
    obj.traverse((o) => {
      if (!o.isMesh || !o.visible || !o.geometry) return;
      if (o.isSprite || o.isLine || o.isPoints) return;
      const m = new THREE.Mesh(o.geometry, this.ghostMat);
      m.matrixAutoUpdate = false;
      m.matrix.multiplyMatrices(_frameInv, o.matrixWorld);
      m.castShadow = false;
      m.receiveShadow = false;
      m.renderOrder = 2;
      node.add(m);
      meshes.push(m);
    });
    if (!meshes.length) return null;
    node.visible = false;
    this.ghostRoot.add(node);
    return { node, meshes, held: false };
  }

  _clearGhosts() {
    const p = this.playing;
    if (!p) return;
    for (const { node } of p.ghosts.values()) this.ghostRoot.remove(node);
    p.ghosts.clear();
  }

  stats() {
    return {
      playing: this.playing?.ep.id || null,
      progress: +this.progress.toFixed(3),
      ghosts: this.playing?.ghosts.size || 0,
      onFile: this._count,
    };
  }
}

/**
 * The recorded robot base for a frame: `[x, y, z, yaw]`. Episodes from before
 * the logger wrote `r.b` fall back to the head -- on desktop the rig, and so
 * the body, stood under the head, so it is close.
 */
function baseOf(frame, out) {
  const b = frame.r?.b;
  if (b && b.length === 4) {
    out[0] = b[0];
    out[1] = b[1];
    out[2] = b[2];
    out[3] = b[3];
    return out;
  }
  const h = frame.head || [0, 0, 0, 0, 0, 0, 1];
  _q.set(h[3], h[4], h[5], h[6]);
  _v.set(0, 0, -1).applyQuaternion(_q);
  out[0] = h[0];
  out[1] = 0;
  out[2] = h[2];
  out[3] = Math.atan2(-_v.x, -_v.z);
  return out;
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _box = new THREE.Box3();
const _frameInv = new THREE.Matrix4();
const _baseA = [0, 0, 0, 0];
const _baseB = [0, 0, 0, 0];
const _basePos = new THREE.Vector3();
const _unyaw = new THREE.Quaternion();
const _gp = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
