import * as THREE from 'three';
import { TUNING, PRIMITIVES as P } from '../config.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const FRICTION = 6.5; // m/s^2 taken off a sliding object once it is on a surface

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function tagMeshes(root, key, value) {
  root.traverse((o) => {
    if (o.isMesh) o.userData[key] = value;
  });
}

function cacheEmissive(root) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    o.userData._emis = mats.map((m) => (m.emissive ? m.emissive.getHex() : null));
    o.userData._emisI = mats.map((m) => (m.emissiveIntensity ?? 1));
  });
}

function setHighlight(root, color, intensity) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material || !o.userData._emis) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m, i) => {
      if (o.userData._emis[i] === null) return;
      if (color === null) {
        m.emissive.setHex(o.userData._emis[i]);
        m.emissiveIntensity = o.userData._emisI[i];
      } else {
        m.emissive.setHex(color);
        m.emissiveIntensity = intensity;
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* Grabbable                                                           */
/* ------------------------------------------------------------------ */

export class Grabbable {
  /**
   * @param {THREE.Object3D} object
   * @param {{tag?:string,label?:string,mass?:number,snapOffset?:THREE.Vector3,
   *          gravity?:boolean,onGrab?:Function,onRelease?:Function}} opts
   */
  constructor(object, opts = {}) {
    this.object = object;
    this.tag = opts.tag || object.name || 'object';
    this.label = opts.label || this.tag;
    this.gravity = opts.gravity !== false;
    this.enabled = true;
    this.held = null; // Hand
    this.lockedIn = null; // SnapZone it settled into
    this.frozen = false; // ignored by grab search
    this.opts = opts;

    this.homeParent = object.parent;
    this.homePos = object.position.clone();
    this.homeQuat = object.quaternion.clone();

    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    this.restOffset = Math.max(0.01, object.position.y - box.min.y);
    this.radius = Math.max(size.x, size.y, size.z) * 0.5;

    // Kilograms. Not simulated as force -- there is no physics engine here --
    // but it is what makes a battery pack feel like a battery pack: a heavy
    // object follows the hand with a lag, throws short, and lands without a
    // bounce, and the number goes into the episode so the policy that learns
    // from it knows the lag was the object's and not the operator's.
    this.mass = opts.mass ?? 0.6;
    // An authored hold for tools: where the handle sits in the palm and which
    // way the head points, so a wrench grabbed from across the bench arrives
    // held like a wrench rather than in whatever attitude it lay in.
    this.grip = opts.grip
      ? {
          pos: new THREE.Vector3().fromArray(opts.grip.pos || [0, 0, 0]),
          quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(...(opts.grip.euler || [0, 0, 0]))),
        }
      : null;

    this._grabOffsetPos = new THREE.Vector3();
    this._grabOffsetQuat = new THREE.Quaternion();
    this._vy = 0;
    this._vel = new THREE.Vector3(); // horizontal carry-over after a release
    this._grounded = false;
    this._settle = null; // rotation easing onto the surface after a landing
    this._alignedZone = null;
    this._misT = -1e9;
    this._tween = null;
    this._travel = 0;

    object.userData.grabbable = this;
    tagMeshes(object, 'grabbable', this);
    cacheEmissive(object);
  }

  get position() {
    return this.object.getWorldPosition(_v2).clone();
  }

  highlight(color, intensity = 0.55) {
    setHighlight(this.object, color, intensity);
  }

  reset() {
    if (this.held) {
      this.held.held = null;
      this.held = null;
    }
    if (this.lockedIn) {
      this.lockedIn.contents = this.lockedIn.contents.filter((c) => c !== this);
      this.lockedIn = null;
    }
    this.frozen = false;
    this.enabled = true;
    this._tween = null;
    this._vy = 0;
    this._vel.set(0, 0, 0);
    this._grounded = false;
    this._settle = null;
    this._alignedZone = null;
    this._travel = 0;
    this._justLeft = null;
    if (this.homeParent && this.object.parent !== this.homeParent) {
      this.homeParent.add(this.object);
    }
    this.object.position.copy(this.homePos);
    this.object.quaternion.copy(this.homeQuat);
    this.object.visible = true;
    this.highlight(null);
  }

  /** Move the home pose to wherever it currently sits. */
  anchorHere() {
    this.homePos.copy(this.object.position);
    this.homeQuat.copy(this.object.quaternion);
  }

  tweenTo(pos, quat, dur = 0.18, onDone) {
    this._tween = {
      t: 0,
      dur,
      fromP: this.object.position.clone(),
      fromQ: this.object.quaternion.clone(),
      toP: pos.clone(),
      toQ: quat.clone(),
      onDone,
    };
  }
}

/* ------------------------------------------------------------------ */
/* SnapZone                                                            */
/* ------------------------------------------------------------------ */

export class SnapZone {
  /**
   * @param {THREE.Object3D} anchor  empty placed at the final resting pose
   * @param {{accepts:string|string[],radius?:number,label?:string,multi?:number,
   *          showGhost?:boolean,onSnap?:Function,requireUpright?:boolean}} opts
   */
  constructor(anchor, opts = {}) {
    this.anchor = anchor;
    this.accepts = [].concat(opts.accepts || []);
    this.radius = (opts.radius ?? 0.13) * TUNING.snapAssist;
    this.label = opts.label || '';
    this.multi = opts.multi || 0; // 0 = single slot, N = holds N items
    this.contents = [];
    this.enabled = true;
    this.opts = opts;
    // Radians the object may be off the socket's attitude and still seat.
    // Null seats at any attitude, which is right for a bin and wrong for a
    // battery bay: a pack offered upside down does not go in, and a policy
    // that never had to turn it never learns the `align` half of `insert`.
    // `keyed: true` counts rotation about the insertion axis as well, for
    // connectors with a key.
    this.alignTol = opts.alignTol ?? null;
    this._mis = false;

    if (opts.showGhost !== false) {
      const r = Math.max(0.06, this.radius * 0.85);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r, r * 0.055, 6, 28),
        new THREE.MeshBasicMaterial({ color: 0x31c8ff, transparent: true, opacity: 0 }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 3;
      anchor.add(ring);
      this.ghost = ring;
    }
  }

  get occupied() {
    return this.multi ? this.contents.length >= this.multi : this.contents.length > 0;
  }

  accepting(tag) {
    return this.enabled && !this.occupied && this.accepts.includes(tag);
  }

  worldPos(out = new THREE.Vector3()) {
    return this.anchor.getWorldPosition(out);
  }

  /** Slot pose for the next item (grid layout when multi). */
  slotPose(index) {
    const pos = this.anchor.getWorldPosition(new THREE.Vector3());
    const quat = this.anchor.getWorldQuaternion(new THREE.Quaternion());
    if (this.multi > 1) {
      const cols = Math.ceil(Math.sqrt(this.multi));
      const gx = (index % cols) - (cols - 1) / 2;
      const gz = Math.floor(index / cols) - (Math.ceil(this.multi / cols) - 1) / 2;
      const step = this.opts.slotStep ?? 0.13;
      // Local temp on purpose: _snapCheck holds the grabbable's position in the
      // shared _v while it calls this, and clobbering it breaks every bin.
      pos.add(new THREE.Vector3(gx * step, 0, gz * step).applyQuaternion(quat));
    }
    return { pos, quat };
  }

  clear() {
    this.contents = [];
  }
}

/* ------------------------------------------------------------------ */
/* Knob  (rotary control -- also used for bolts / valves)              */
/* ------------------------------------------------------------------ */

export class Knob {
  /**
   * @param {THREE.Object3D} object
   * @param {{axis?:THREE.Vector3,min?:number,max?:number,detents?:number,
   *          label?:string,turns?:number,onTurn?:Function,onDetent?:Function}} opts
   */
  constructor(object, opts = {}) {
    this.object = object;
    this.axis = (opts.axis || UP.clone()).normalize();
    this.min = opts.min ?? 0;
    this.max = opts.max ?? Math.PI * 2;
    this.detents = opts.detents || 0;
    this.label = opts.label || object.name || 'knob';
    this.angle = opts.start ?? this.min;
    this.baseQuat = object.quaternion.clone();
    this.enabled = true;
    this.opts = opts;
    this.gain = opts.gain ?? 1.0;
    this.held = null;
    this._lastHandAngle = 0;
    this._lastDetent = null;
    this.radius = opts.radius ?? 0.09;

    object.userData.knob = this;
    tagMeshes(object, 'knob', this);
    cacheEmissive(object);
    this._apply();
  }

  get normalized() {
    return (this.angle - this.min) / (this.max - this.min || 1);
  }

  _apply() {
    _q.setFromAxisAngle(this.axis, this.angle);
    this.object.quaternion.copy(this.baseQuat).multiply(_q);
  }

  addAngle(d) {
    const before = this.angle;
    this.angle = THREE.MathUtils.clamp(this.angle + d * this.gain, this.min, this.max);
    if (this.angle !== before) {
      this._apply();
      this.opts.onTurn?.(this);
      if (this.detents) {
        const step = (this.max - this.min) / this.detents;
        const d0 = Math.round((this.angle - this.min) / step);
        if (d0 !== this._lastDetent) {
          this._lastDetent = d0;
          this.opts.onDetent?.(d0, this);
        }
      }
    }
    return this.angle !== before;
  }

  highlight(c, i) {
    setHighlight(this.object, c, i);
  }

  reset() {
    this.angle = this.opts.start ?? this.min;
    this._lastDetent = null;
    this._reportDet = null;
    this._reportT = null;
    this._endReported = null;
    this.held = null;
    this._apply();
    this.highlight(null);
  }
}

/* ------------------------------------------------------------------ */
/* PushButton                                                          */
/* ------------------------------------------------------------------ */

export class PushButton {
  /**
   * @param {THREE.Object3D} object
   * @param {{label?:string,radius?:number,travel?:number,axis?:THREE.Vector3,
   *          onPress?:Function}} opts
   */
  constructor(object, opts = {}) {
    this.object = object;
    this.label = opts.label || 'button';
    this.radius = opts.radius ?? 0.045;
    this.travel = opts.travel ?? 0.012;
    // Direction the cap sinks, in the parent's frame. Front-mounted buttons
    // pass e.g. (0,0,-1) so they push into the face rather than downward.
    this.axis = (opts.axis || new THREE.Vector3(0, -1, 0)).clone().normalize();
    this.enabled = true;
    this.opts = opts;
    this.restPos = object.position.clone();
    this._armed = true;
    this._pressT = 0;

    object.userData.button = this;
    tagMeshes(object, 'button', this);
    cacheEmissive(object);
  }

  press() {
    if (!this.enabled || !this._armed) return false;
    this._armed = false;
    this._pressT = 0.16;
    this.opts.onPress?.(this);
    return true;
  }

  highlight(c, i) {
    setHighlight(this.object, c, i);
  }

  reset() {
    this._armed = true;
    this._pressT = 0;
    this.object.position.copy(this.restPos);
    this.enabled = true;
    this.highlight(null);
  }

  update(dt, tips) {
    if (this._pressT > 0) {
      this._pressT -= dt;
      this.object.position.copy(this.restPos).addScaledVector(this.axis, this.travel);
      if (this._pressT <= 0) this.object.position.copy(this.restPos);
    }
    // Re-arm once every fingertip has left the button volume.
    if (!this._armed && this._pressT <= 0) {
      const p = this.object.getWorldPosition(_v);
      const near = tips.some((t) => t.distanceTo(p) < this.radius * 1.9);
      if (!near) this._armed = true;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Latch / lever -- two-state toggle                                   */
/* ------------------------------------------------------------------ */

export class Latch {
  constructor(object, opts = {}) {
    this.object = object;
    this.label = opts.label || 'latch';
    this.axis = (opts.axis || new THREE.Vector3(1, 0, 0)).normalize();
    this.openAngle = opts.openAngle ?? Math.PI * 0.55;
    this.baseQuat = object.quaternion.clone();
    this.open = false;
    this.enabled = true;
    this.radius = opts.radius ?? 0.07;
    this.opts = opts;
    this._t = 0;
    object.userData.latch = this;
    tagMeshes(object, 'latch', this);
    cacheEmissive(object);
  }

  toggle() {
    if (!this.enabled) return false;
    this.open = !this.open;
    this.opts.onToggle?.(this.open, this);
    return true;
  }

  highlight(c, i) {
    setHighlight(this.object, c, i);
  }

  reset() {
    this.open = false;
    this._t = 0;
    this.enabled = true;
    this.object.quaternion.copy(this.baseQuat);
    this.highlight(null);
  }

  update(dt) {
    const target = this.open ? 1 : 0;
    this._t += (target - this._t) * Math.min(1, dt * 11);
    _q.setFromAxisAngle(this.axis, this._t * this.openAngle);
    this.object.quaternion.copy(this.baseQuat).multiply(_q);
  }
}

/* ------------------------------------------------------------------ */
/* World registry                                                      */
/* ------------------------------------------------------------------ */

export class InteractionWorld {
  constructor(engine, hands, logger) {
    this.engine = engine;
    this.hands = hands;
    this.logger = logger;
    this.scene = engine.scene;

    this.grabbables = [];
    this.zones = [];
    this.knobs = [];
    this.buttons = [];
    this.latches = [];
    this.colliders = []; // meshes a dropped object can rest on
    /** `(x, z) => y`: the terrain under a free object, on a site that has one. */
    this.groundAt = null;

    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = TUNING.grabRange;
    this._tips = [];
    this._events = {};
    this.hoverInfo = null;
    /**
     * Multiplayer hook. Called for every event this machine *originated* --
     * never for one it is replaying from a peer, which is what `applyingRemote`
     * marks -- with the object the event is about, so the sender can name it
     * by registry index rather than by a label that might not be unique.
     * @type {((evt: string, payload: object, ref: any) => void) | null}
     */
    this.onLocalEvent = null;
    this.applyingRemote = false;
  }

  on(evt, fn) {
    (this._events[evt] ||= []).push(fn);
    return this;
  }
  emit(evt, payload, ref = null) {
    // Log first, dispatch second. A listener may end the episode (the final
    // button press completes the task), and anything logged after that is lost.
    this.logger?.event(evt, payload);
    if (!this.applyingRemote) this.onLocalEvent?.(evt, payload, ref);
    (this._events[evt] || []).forEach((f) => f(payload));
  }

  addGrabbable(obj, opts) {
    // Free-floating items are always world-space children so that gravity,
    // the home pose and the snap tweens all share one frame of reference.
    if (obj.parent !== this.scene) this.scene.attach(obj);
    const g = new Grabbable(obj, opts);
    this.grabbables.push(g);
    this.logger?.track(g);
    return g;
  }
  addZone(anchor, opts) {
    const z = new SnapZone(anchor, opts);
    this.zones.push(z);
    return z;
  }
  addKnob(obj, opts) {
    const k = new Knob(obj, opts);
    this.knobs.push(k);
    this.logger?.trackControl(k);
    return k;
  }
  addButton(obj, opts) {
    const b = new PushButton(obj, opts);
    this.buttons.push(b);
    return b;
  }
  addLatch(obj, opts) {
    const l = new Latch(obj, opts);
    this.latches.push(l);
    this.logger?.trackControl(l);
    return l;
  }
  addCollider(mesh) {
    this.colliders.push(mesh);
    return mesh;
  }

  /** Remove everything registered by a task teardown. */
  unregister(list) {
    for (const item of list) {
      for (const arr of [this.grabbables, this.zones, this.knobs, this.buttons, this.latches]) {
        const i = arr.indexOf(item);
        if (i >= 0) arr.splice(i, 1);
      }
      if (item instanceof Grabbable) this.logger?.untrack(item);
    }
  }

  /* -------------------------------------------------------------- */

  update(dt) {
    this._now = (this._now || 0) + dt;
    const hands = this.hands.active;
    // Peers' hands are in `hands` so that tasks can see them holding things,
    // but nothing below acts for them: their owner grabs, pokes and turns on
    // their own machine and the result arrives as an event.
    this._tips = hands.filter((h) => h.active && h.kind !== 'remote').map((h) => h.tip);

    for (const h of hands) {
      if (!h.active || h.kind === 'remote') continue;
      this._handHover(h);
      if (h.kind === 'desktop') {
        if (h.pressStart) this._desktopClick(h);
      } else {
        if (h.grabStart) this._tryGrab(h);
        if (h.grabEnd && h.held) this._release(h);
      }
      if (h.grabEnd && h.knob) {
        this.emit('knob_release', { id: h.knob.label, hand: h.id }, h.knob);
        h.knob.highlight(null);
        h.knob = null;
      }
      if (h.knob && h.grab) this._turnKnob(h, dt);
    }

    // A hand that has gone away -- controller put down, battery out, tracking
    // lost behind the back -- is no longer in `active`, so the loop above never
    // sees its `grabEnd`. Whatever it held stayed held: the tool hung in the
    // air where the hand vanished and nothing could take it, because a
    // grabbable only accepts a grab when free. Drop it the way a real hand
    // going limp would.
    for (const h of this.hands.xrHands || []) {
      if (h.active || h.kind === 'remote') continue;
      if (h.held) this._release(h);
      if (h.knob) {
        this.emit('knob_release', { id: h.knob.label, hand: h.id }, h.knob);
        h.knob.highlight(null);
        h.knob = null;
      }
    }

    for (const g of this.grabbables) this._updateGrabbable(g, dt);
    for (const z of this.zones) this._updateZone(z);
    for (const b of this.buttons) b.update(dt, this._tips);
    for (const l of this.latches) l.update(dt);

    this._snapCheck();
    this._pokeCheck();
  }

  /* ---- hover ---------------------------------------------------- */

  _handHover(h) {
    if (h.knob) {
      this.hoverInfo = null;
      h.hoverKind = 'knob';
      return;
    }
    // While something is carried we still hover controls -- that is what lets
    // you keep the wrench in hand and still turn a bolt -- but not other props.
    const hit = this._pick(h);
    const prev = h.hoverTarget;
    const now = hit?.item || null;
    if (prev && prev !== now) prev.highlight?.(null);
    if (now && now !== prev) now.highlight?.(0x39d98a, 0.5);
    h.hoverTarget = now;
    h.hoverKind = hit?.type || null;
    if (h.kind === 'desktop') {
      this.hoverInfo = hit ? { type: hit.type, label: hit.item.label } : null;
    }
  }

  /** Find whatever this hand would interact with right now. */
  _pick(h) {
    // 1. VR direct touch beats everything: nearest item whose own reach we are inside.
    if (h.kind !== 'desktop') {
      let best = null;
      let bestD = Infinity;
      const check = (item, obj, type, extra = 0) => {
        const d = obj.getWorldPosition(_v).distanceTo(h.position);
        if (d <= TUNING.handGrabRadius + extra && d < bestD) {
          bestD = d;
          best = { item, type, direct: true };
        }
      };
      for (const g of this.grabbables) {
        if (!g.enabled || g.frozen || g.held) continue;
        check(g, g.object, 'grab', g.radius);
      }
      for (const k of this.knobs) if (k.enabled) check(k, k.object, 'knob', k.radius);
      for (const l of this.latches) if (l.enabled) check(l, l.object, 'latch', l.radius);
      if (best) return best;
    }

    // 2. Ray pick (desktop crosshair, or VR far-grab).
    if (!h.ray) return null;
    this.raycaster.set(h.ray.origin, h.ray.dir);
    this.raycaster.far = TUNING.grabRange;
    const targets = [];
    if (!h.held) {
      for (const g of this.grabbables) if (g.enabled && !g.frozen && !g.held) targets.push(g.object);
    }
    for (const k of this.knobs) if (k.enabled) targets.push(k.object);
    for (const b of this.buttons) if (b.enabled) targets.push(b.object);
    for (const l of this.latches) if (l.enabled) targets.push(l.object);
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const u = hit.object.userData;
      if (u.grabbable && !u.grabbable.frozen) return { item: u.grabbable, type: 'grab', point: hit.point };
      if (u.knob) return { item: u.knob, type: 'knob', point: hit.point };
      if (u.button) return { item: u.button, type: 'button', point: hit.point };
      if (u.latch) return { item: u.latch, type: 'latch', point: hit.point };
    }
    return null;
  }

  /* ---- grab / release ------------------------------------------- */

  /**
   * One mouse button, four meanings -- resolved by what the crosshair is on.
   * Controls win over carrying, so a click on a button never drops your tool.
   */
  _desktopClick(h) {
    const hit = this._pick(h);

    if (hit?.type === 'button') {
      if (hit.item.press()) this.emit('press', { id: hit.item.label, primitive: P.PRESS }, hit.item);
      return;
    }
    if (hit?.type === 'latch') {
      if (hit.item.toggle()) {
        this.emit('latch', {
          id: hit.item.label,
          state: hit.item.open ? 'open' : 'closed',
          primitive: P.LATCH,
        }, hit.item);
      }
      return;
    }
    if (hit?.type === 'knob') {
      // Turning is done with the wheel; a click just reports what it is.
      this.emit('knob_grab', { id: hit.item.label, hand: h.id }, hit.item);
      return;
    }
    if (h.held) {
      this._release(h);
      return;
    }
    if (hit?.type === 'grab') this._tryGrab(h);
  }

  _tryGrab(h) {
    const hit = this._pick(h);
    if (!hit) return;

    if (hit.type === 'grab') {
      const g = hit.item;
      if (g.held || g.frozen) return;
      g.held = h;
      h.held = g;
      g._tween = null;
      g._vy = 0;
      g._travel = 0;
      if (g.lockedIn) {
        const z = g.lockedIn;
        z.contents = z.contents.filter((c) => c !== g);
        g.lockedIn = null;
        // Without this the zone re-captures the item on the very next frame and
        // nothing can ever be taken back out of a socket, tray or bin.
        g._justLeft = z;
        this.emit('extract', { object: g.tag, zone: z.label, primitive: P.EXTRACT }, { g, z });
      }
      // Grabbables always live in world space while free -- keeps the gravity
      // settle and the home pose in one consistent frame.
      if (g.object.parent !== this.scene) this.scene.attach(g.object);
      // Preserve relative orientation; pull position into the hand.
      _q.copy(h.quaternion).invert();
      g._grabOffsetQuat.copy(_q).multiply(g.object.getWorldQuaternion(new THREE.Quaternion()));
      if (h.kind === 'desktop') {
        g._grabOffsetPos.set(0, 0, 0);
      } else if (hit.direct) {
        // Touched: hold it exactly where the fingers closed on it.
        g.object.getWorldPosition(_v).sub(h.position).applyQuaternion(_q);
        g._grabOffsetPos.copy(_v);
      } else {
        // Pointed at with the laser and triggered from across the bench. The
        // relative offset is the whole distance to the object, so keeping it
        // left the thing "held" two metres out in the air on the end of an
        // invisible pole. Pull it in instead; the held-object lerp in
        // `_updateGrabbable` turns that into a short flight into the hand.
        g._grabOffsetPos.set(0, 0, -0.05);
      }
      // A tool that was not physically closed on arrives in its working grip.
      // A direct grab keeps whatever hold the fingers actually took.
      if (g.grip && (h.kind === 'desktop' || !hit.direct)) {
        g._grabOffsetQuat.copy(g.grip.quat);
        if (h.kind !== 'desktop') g._grabOffsetPos.copy(g.grip.pos);
      }
      g._settle = null;
      g._grounded = false;
      g.highlight(0x31c8ff, 0.4);
      g.opts.onGrab?.(g, h);
      this.emit('grasp', {
        object: g.tag,
        label: g.label,
        hand: h.id,
        primitive: P.GRASP,
        mass: g.mass,
        pos: g.position.toArray().map(r3),
      }, g);
      return;
    }

    if (hit.type === 'knob') {
      const k = hit.item;
      h.knob = k;
      k.held = h;
      k.highlight(0x31c8ff, 0.5);
      k._lastHandAngle = this._handAngleAround(k, h);
      this.emit('knob_grab', { id: k.label, hand: h.id }, k);
      return;
    }

    if (hit.type === 'latch') {
      if (hit.item.toggle()) {
        this.emit('latch', {
          id: hit.item.label,
          state: hit.item.open ? 'open' : 'closed',
          primitive: P.LATCH,
        }, hit.item);
      }
      return;
    }

    // A button under the laser. Poking is still the intended way to press one,
    // but the ray hover already lights the cap green, and a visitor who sees a
    // highlighted button at the end of their laser pulls the trigger -- and
    // then, when nothing happens, decides the exhibit is broken. Direct touch
    // never reaches here (buttons are only ever ray-picked), so this cannot
    // double-fire with `_pokeCheck`.
    if (hit.type === 'button') {
      if (hit.item.press()) this.emit('press', { id: hit.item.label, primitive: P.PRESS }, hit.item);
    }
  }

  _release(h) {
    const g = h.held;
    h.held = null;
    g.held = null;
    g.highlight(null);
    g.opts.onRelease?.(g, h);
    // Toss velocity feeds the settle. Set before the event so a peer replaying
    // the release gets the same throw. The crosshair hand swings with the
    // view, so on a monitor only the drop is real; in a headset the throw is
    // the operator's own, scaled down by what the object weighs.
    if (h.kind === 'desktop') {
      g._vel.set(0, 0, 0);
      g._vy = Math.max(-6, Math.min(3, h.velocity.y * 0.4));
    } else {
      const s = Math.min(1, 3.5 / (1 + g.mass));
      g._vel.copy(h.velocity).multiplyScalar(0.85 * s);
      if (g._vel.length() > 4.5) g._vel.setLength(4.5);
      g._vy = Math.max(-6, Math.min(3.5, g._vel.y));
      g._vel.y = 0;
    }
    g._grounded = false;
    this.emit('release', {
      object: g.tag,
      hand: h.id,
      primitive: P.RELEASE,
      travel: r3(g._travel),
      pos: g.position.toArray().map(r3),
    }, g);
  }

  /* ---- per-object motion ---------------------------------------- */

  _updateGrabbable(g, dt) {
    const o = g.object;

    if (g._tween) {
      const t = g._tween;
      t.t += dt;
      const k = Math.min(1, t.t / t.dur);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      o.position.lerpVectors(t.fromP, t.toP, e);
      o.quaternion.slerpQuaternions(t.fromQ, t.toQ, e);
      if (k >= 1) {
        const done = t.onDone;
        g._tween = null;
        done?.();
      }
      return;
    }

    if (g.held) {
      const h = g.held;
      _v.copy(g._grabOffsetPos).applyQuaternion(h.quaternion).add(h.position);
      _q.copy(h.quaternion).multiply(g._grabOffsetQuat);
      // The heavier it is, the further it trails the hand: 0.3 kg is on the
      // fingertips, a 6 kg battery pack comes along a beat behind them.
      const k = 1 - Math.exp((-22 / (1 + g.mass * 0.35)) * dt);
      const before = _v2.copy(o.position);
      o.position.lerp(_v, k);
      o.quaternion.slerp(_q, k);
      g._travel += before.distanceTo(o.position);
      return;
    }

    if (g.lockedIn || g.frozen || !g.gravity) return;

    // Free: fall, and carry whatever sideways speed the release left it with,
    // scrubbed off by friction once it is on something.
    g._vy -= 9.8 * dt;
    o.position.y += g._vy * dt;
    if (g._vel.lengthSq() > 1e-6) {
      o.position.x += g._vel.x * dt;
      o.position.z += g._vel.z * dt;
      if (g._grounded) {
        const sp = g._vel.length();
        const dec = FRICTION * dt;
        if (sp <= dec) g._vel.set(0, 0, 0);
        else g._vel.multiplyScalar((sp - dec) / sp);
      }
    }
    let onSurface = false;
    // What is under it: the nearest collider below (a bench top, a pallet),
    // or the ground itself. On a terrain site the ground is a function, not a
    // mesh -- 131 k triangles under a ray per free object per frame is what
    // that function exists to avoid -- and it is asked directly.
    let floor = -Infinity;
    if (this.colliders.length) {
      _v.copy(o.position);
      _v.y += 1.2;
      this.raycaster.set(_v, DOWN);
      this.raycaster.far = 3.5;
      const hits = this.raycaster.intersectObjects(this.colliders, false);
      if (hits.length) floor = hits[0].point.y;
    }
    if (this.groundAt) floor = Math.max(floor, this.groundAt(o.position.x, o.position.z));
    {
      if (floor > -Infinity) {
        const restY = floor + g.restOffset;
        if (o.position.y <= restY) {
          o.position.y = restY;
          // A light object dropped from height skips once; a heavy one, or a
          // gentle set-down, just stops.
          if (g._vy < -1.8 && g.mass < 2.5) {
            g._vy = -g._vy * 0.28;
          } else {
            g._vy = 0;
            onSurface = true;
          }
        }
      }
    }
    if (onSurface && !g._grounded) {
      g._grounded = true;
      this._startSettle(g);
    } else if (!onSurface) {
      g._grounded = false;
    }
    if (g._settle) {
      const s = g._settle;
      s.t += dt;
      const k = Math.min(1, s.t / s.dur);
      o.quaternion.slerpQuaternions(s.from, s.to, 1 - (1 - k) * (1 - k));
      if (k >= 1) g._settle = null;
    }
    // fell off the world
    if (o.position.y < (this.groundAt ? this.groundAt(o.position.x, o.position.z) - 3 : -2)) g.reset();
  }

  /**
   * Ease a landed object onto its base. Whatever attitude it fell in, it ends
   * up resting the way it was authored to rest, turned to the heading it
   * landed at -- which is what a box, a pack or a tool actually does on a
   * bench, minus the clatter.
   */
  _startSettle(g) {
    const o = g.object;
    _v.set(0, 0, 1).applyQuaternion(o.quaternion).setY(0);
    _v2.set(0, 0, 1).applyQuaternion(g.homeQuat).setY(0);
    const to = new THREE.Quaternion().copy(g.homeQuat);
    if (_v.lengthSq() > 1e-4 && _v2.lengthSq() > 1e-4) {
      const yaw = Math.atan2(_v.x, _v.z) - Math.atan2(_v2.x, _v2.z);
      to.premultiply(_q.setFromAxisAngle(UP, yaw));
    }
    if (o.quaternion.angleTo(to) < 0.02) return;
    g._settle = { from: o.quaternion.clone(), to, t: 0, dur: 0.22 };
  }

  /* ---- knob turning --------------------------------------------- */

  _handAngleAround(k, h) {
    const c = k.object.getWorldPosition(_v);
    const axis = _v2.copy(k.axis).applyQuaternion(k.object.parent.getWorldQuaternion(_q)).normalize();
    const rel = new THREE.Vector3().subVectors(h.position, c);
    rel.projectOnPlane(axis);
    // Build a stable basis on the plane.
    const ref = Math.abs(axis.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP.clone();
    const x = new THREE.Vector3().crossVectors(ref, axis).normalize();
    const y = new THREE.Vector3().crossVectors(axis, x).normalize();
    return Math.atan2(rel.dot(y), rel.dot(x));
  }

  /**
   * Rotation is continuous, so reporting every frame would bury the episode in
   * near-duplicate rows. Emit on detent crossings and at ~10 Hz otherwise; the
   * exact angle is still sampled into every logger frame via `ctrl`.
   */
  _reportKnob(k) {
    const n = k.normalized;
    // Reaching an end stop is a state change, never a throttled sample --
    // it is usually the thing a task step is waiting for.
    const atEnd = n >= 0.999 || n <= 0.001;
    const force = atEnd && k._endReported !== n;
    const det = k.detents ? Math.round(n * k.detents) : null;
    const now = this._now;
    if (!force && det === k._reportDet && now - (k._reportT || -1e9) < 0.1) return;
    k._endReported = atEnd ? n : null;
    k._reportDet = det;
    k._reportT = now;
    this.emit('knob_turn', {
      id: k.label,
      angle: r3(k.angle),
      norm: r3(k.normalized),
      primitive: P.KNOB_TURN,
    }, k);
  }

  _turnKnob(h, dt) {
    const k = h.knob;
    const a = this._handAngleAround(k, h);
    let d = a - k._lastHandAngle;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    k._lastHandAngle = a;
    if (Math.abs(d) < 1e-4) return;
    if (k.addAngle(-d)) this._reportKnob(k);
  }

  /** Desktop convenience: scroll wheel nudges a hovered knob. */
  scrollKnob(h, amount) {
    const t = h.hoverTarget;
    if (t instanceof Knob && t.addAngle(amount)) {
      this._reportKnob(t);
      return true;
    }
    return false;
  }

  /* ---- snapping -------------------------------------------------- */

  _snapCheck() {
    for (const z of this.zones) z._mis = false;
    for (const g of this.grabbables) {
      // A peer's object snaps when *their* machine says so, or two clients
      // decide differently about a socket a centimetre apart.
      if (!g.held || g.held.kind === 'remote' || g.lockedIn || g._tween) continue;
      const gp = g.object.getWorldPosition(_v).clone();
      // Nearest accepting zone wins, not the first one registered. Sockets on
      // a patch panel sit closer together than the snap radius, so registry
      // order would let a cable land in its neighbour's port.
      let bestZ = null;
      let bestSlot = null;
      let bestD = Infinity;
      let nearAligned = null;
      for (const z of this.zones) {
        if (!z.accepting(g.tag)) continue;
        const slot = z.slotPose(z.contents.length);
        const d = gp.distanceTo(slot.pos);
        if (g._justLeft === z) {
          // Re-arm only once the item has clearly been carried away.
          if (d > z.radius * 1.8) g._justLeft = null;
          continue;
        }
        if (z.alignTol !== null && d < z.radius * 2.2) {
          const mis = this._misalign(g, slot, z);
          if (mis > z.alignTol) {
            // Offered wrong way up. Show it on the ring, and record the
            // attempt -- a misaligned approach is exactly the segment the
            // `align` primitive is meant to teach.
            z._mis = true;
            if (d <= z.radius && this._now - g._misT > 2) {
              g._misT = this._now;
              this.emit('misalign', {
                object: g.tag,
                zone: z.label,
                angle: r3(mis),
                primitive: P.ALIGN,
              }, { g, z });
            }
            continue;
          }
          nearAligned = z;
        }
        if (d > z.radius || d >= bestD) continue;
        bestD = d;
        bestZ = z;
        bestSlot = slot;
      }
      // Aligned on the approach: say so once per approach, before the insert.
      if (nearAligned && g._alignedZone !== nearAligned) {
        g._alignedZone = nearAligned;
        this.emit('align', { object: g.tag, zone: nearAligned.label, primitive: P.ALIGN }, { g, z: nearAligned });
      } else if (!nearAligned) {
        g._alignedZone = null;
      }
      if (bestZ) this._doSnap(g, bestZ, bestSlot);
    }
  }

  /** Radians between the object's attitude and the socket's. */
  _misalign(g, slot, z) {
    g.object.getWorldQuaternion(_q);
    if (z.opts.keyed) {
      const d = Math.min(1, Math.abs(_q.dot(slot.quat)));
      return 2 * Math.acos(d);
    }
    // After a snap the object's frame *is* the slot's frame, so "its up
    // matches the socket's up" is the same question for every prop.
    _v.set(0, 1, 0).applyQuaternion(_q);
    _v2.set(0, 1, 0).applyQuaternion(slot.quat);
    return Math.acos(THREE.MathUtils.clamp(_v.dot(_v2), -1, 1));
  }

  _doSnap(g, z, slot) {
    const h = g.held;
    if (h) {
      h.held = null;
      g.held = null;
    }
    g.highlight(null);
    g.lockedIn = z;
    z.contents.push(g);

    // Re-parent so the item rides with the fixture it snapped into.
    // attach() keeps the current world pose, so the tween starts where the
    // player let go and eases into the socket -- that easing IS the "snap" feel.
    z.anchor.attach(g.object);
    const localPos = z.anchor.worldToLocal(slot.pos.clone());
    const localQuat = z.anchor
      .getWorldQuaternion(new THREE.Quaternion())
      .invert()
      .multiply(slot.quat);
    g.tweenTo(localPos, localQuat, 0.17, () => {
      g.frozen = !!z.opts.lock;
    });

    this.emit('snap', {
      object: g.tag,
      label: g.label,
      zone: z.label,
      primitive: z.opts.primitive || P.INSERT,
      slot: z.contents.length - 1,
    }, { g, z, slot: z.contents.length - 1 });
    z.opts.onSnap?.(g, z);
  }

  _updateZone(z) {
    if (!z.ghost) return;
    let want = 0;
    if (z.enabled && !z.occupied) {
      for (const h of this.hands.active) {
        if (h.held && z.accepts.includes(h.held.tag)) {
          const d = h.held.object.getWorldPosition(_v).distanceTo(z.worldPos(_v2));
          want = Math.max(want, d < z.radius * 2.4 ? 0.9 : 0.35);
        }
      }
    }
    const m = z.ghost.material;
    m.opacity += (want - m.opacity) * 0.16;
    z.ghost.visible = m.opacity > 0.02;
    // Amber while the offered object is the wrong way up, the usual cyan
    // once it would seat.
    m.color.setHex(z._mis ? 0xffb02e : 0x31c8ff);
    const s = 1 + (want > 0.6 ? Math.sin(performance.now() * (z._mis ? 0.014 : 0.006)) * 0.07 : 0);
    z.ghost.scale.setScalar(s);
  }

  /* ---- physical poke (VR) ---------------------------------------- */

  _pokeCheck() {
    if (this.engine.mode !== 'xr') return;
    for (const b of this.buttons) {
      if (!b.enabled) continue;
      const p = b.object.getWorldPosition(_v);
      for (const t of this._tips) {
        if (t.distanceTo(p) < b.radius) {
          if (b.press()) this.emit('press', { id: b.label, primitive: P.PRESS }, b);
          break;
        }
      }
    }
    for (const l of this.latches) {
      if (!l.enabled) continue;
      const p = l.object.getWorldPosition(_v);
      for (const t of this._tips) {
        if (t.distanceTo(p) < l.radius && !l._cool) {
          l._cool = 0.6;
          if (l.toggle()) {
            this.emit('latch', { id: l.label, state: l.open ? 'open' : 'closed', primitive: P.LATCH }, l);
          }
          break;
        }
      }
      if (l._cool) l._cool = Math.max(0, l._cool - 1 / 60);
    }
  }

  /** Drop everything currently held (used on task reset). */
  dropAll() {
    for (const h of this.hands.active) {
      if (h.held) {
        h.held.held = null;
        h.held = null;
      }
      if (h.knob) {
        h.knob.held = null;
        h.knob = null;
      }
      if (h.hoverTarget) {
        h.hoverTarget.highlight?.(null);
        h.hoverTarget = null;
      }
    }
  }
}

const r3 = (n) => Math.round(n * 1000) / 1000;
