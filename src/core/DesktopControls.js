import * as THREE from 'three';
import { TUNING, LAYOUT } from '../config.js';

/**
 * Pointer-lock FPS controls for the headset-free preview.
 *
 * Yaw lives on the rig (so it stays valid if an XR session takes over the
 * camera later), pitch lives on the camera.
 */
export class DesktopControls {
  constructor(engine) {
    this.engine = engine;
    this.enabled = false;
    this.keys = new Set();
    this.mouseDown = false;
    this.locked = false;
    /** Metres added to the standing eye height; negative brings the view down. */
    this.eyeOffset = 0;

    this.yaw = 0;
    this.pitch = 0;
    /**
     * 0 standing, 1 fully crouched -- smoothed, because both the eye and the
     * robot's knees read off it and a step change in either looks like a
     * teleport rather than a squat.
     */
    this.crouch = 0;
    /**
     * Ignore the walk mask entirely.
     *
     * Not a gameplay feature -- a setup one. The office is a real floor plan
     * with real walls, and when you are placing bays or filming the exhibit you
     * sometimes need to be on the other side of one without walking round.
     */
    this.freeMove = false;
    // Default to the procedural hall; a site overrides this.
    this.bounds = {
      x0: -LAYOUT.hallW / 2 + 0.9, x1: LAYOUT.hallW / 2 - 0.9,
      z0: -LAYOUT.hallD / 2 + 0.9, z1: LAYOUT.hallD / 2 - 0.9,
    };
    this._clickQueued = false;
    this._wheel = 0;
    this._listeners = {};

    const dom = engine.renderer.domElement;
    this.dom = dom;

    dom.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (!this.locked) {
        this.lock();
        return;
      }
      if (e.button === 0) {
        this.mouseDown = true;
        this._clickQueued = true;
      }
      if (e.button === 2) this._emit('rightclick');
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    this._rotDX = 0;
    this._rotDY = 0;

    addEventListener('mousemove', (e) => {
      if (!this.locked || !this.enabled) return;
      // Holding R turns the mouse into an object-rotation gizmo instead of a
      // look control -- that is how you get to the underside of a part.
      if (this.keys.has('KeyR')) {
        this._rotDX += e.movementX * 0.008;
        this._rotDY += e.movementY * 0.008;
        return;
      }
      this.yaw -= e.movementX * TUNING.mouseSens;
      this.pitch -= e.movementY * TUNING.mouseSens;
      this.pitch = THREE.MathUtils.clamp(this.pitch, -1.45, 1.45);
    });

    dom.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled || !this.locked) return;
        e.preventDefault();
        this._wheel += -Math.sign(e.deltaY) * 0.06;
      },
      { passive: false },
    );

    addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      const k = e.code;
      if (!this.keys.has(k)) this._emit('keypress', k);
      this.keys.add(k);
      if (['Space', 'Tab'].includes(k)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDown = false;
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === dom;
      this._emit('lockchange', this.locked);
      if (!this.locked) {
        this.keys.clear();
        this.mouseDown = false;
      }
    });
  }

  on(evt, fn) {
    (this._listeners[evt] ||= []).push(fn);
    return this;
  }
  _emit(evt, ...a) {
    (this._listeners[evt] || []).forEach((f) => f(...a));
  }

  setBounds({ x0, x1, z0, z1 }) {
    this.bounds = { x0: x0 + 0.6, x1: x1 - 0.6, z0: z0 + 0.6, z1: z1 - 0.6 };
  }

  /**
   * Optional walkability test, `fn(x, z) -> boolean`.
   *
   * A rectangle was enough when the factory was one room. Across a partitioned
   * office it is not -- without this you walk through the walls between the
   * bays.
   */
  setWalkable(fn) {
    this._walkable = fn;
  }

  lock() {
    this.dom.requestPointerLock?.();
  }
  unlock() {
    document.exitPointerLock?.();
  }

  consumeClick() {
    const c = this._clickQueued;
    this._clickQueued = false;
    return c;
  }
  consumeWheel() {
    const w = this._wheel;
    this._wheel = 0;
    return w;
  }
  consumeRotate() {
    const r = [this._rotDX, this._rotDY];
    this._rotDX = this._rotDY = 0;
    return r;
  }

  update(dt) {
    const { rig, camera } = this.engine;
    if (this.engine.mode === 'xr' || !this.enabled) return;

    rig.rotation.y = this.yaw;

    // Crouch. Held rather than toggled: you duck under a header and stand
    // straight back up, and nobody has to remember they left themselves down
    // there. Tracked even while unlocked so the pose does not snap on lock.
    const wantCrouch = this.keys.has('ControlLeft') || this.keys.has('ControlRight') ? 1 : 0;
    this.crouch += (wantCrouch - this.crouch) * Math.min(1, dt * 9);
    // `eyeOffset` is the operator's own adjustment: the hall is built for a
    // 1.62 m eye, and someone who finds that too tall to work a bench from
    // can bring it down (see `setEyeOffset` in main.js).
    const eye = THREE.MathUtils.lerp(TUNING.eyeHeight, TUNING.crouchEyeHeight, this.crouch) + (this.eyeOffset || 0);

    // Head bob: decays to zero when standing, so it costs nothing visually
    // when you are working at a bench and reads as walking when you move.
    this._bobT = (this._bobT || 0) + dt;
    this._bobAmt = (this._bobAmt || 0) * (1 - Math.min(1, dt * 6));
    const bob = Math.sin(this._bobT * 11) * 0.016 * this._bobAmt;
    const sway = Math.sin(this._bobT * 5.5) * 0.012 * this._bobAmt;
    camera.rotation.set(this.pitch, 0, sway);
    camera.position.y = eye + bob;

    if (!this.locked) return;

    const k = this.keys;
    let fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    let str = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    if (!fwd && !str) return;

    const running = (k.has('ShiftLeft') || k.has('ShiftRight')) && this.crouch < 0.5;
    const speed = THREE.MathUtils.lerp(
      running ? TUNING.runSpeed : TUNING.walkSpeed,
      TUNING.crouchSpeed,
      this.crouch,
    );
    this._bobAmt = Math.min(1, (this._bobAmt || 0) + dt * 7) * (running ? 1.5 : 1);
    const len = Math.hypot(fwd, str) || 1;
    fwd /= len;
    str /= len;

    const dir = new THREE.Vector3(str, 0, -fwd).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    const step = speed * dt;
    const px = rig.position.x;
    const pz = rig.position.z;

    // Move each axis separately so a diagonal into a wall slides along it
    // instead of stopping dead. Cheap, and it is the difference between an
    // office you can walk and one you get stuck in every doorway.
    const ok = this.freeMove ? null : this._walkable;
    const nx = px + dir.x * step;
    const nz = pz + dir.z * step;
    rig.position.x = !ok || ok(nx, pz) ? nx : px;
    rig.position.z = !ok || ok(rig.position.x, nz) ? nz : pz;

    // The rectangle still backstops it: the mask has no opinion outside the
    // building, and neither does the floor.
    const b = this.bounds;
    rig.position.x = THREE.MathUtils.clamp(rig.position.x, b.x0, b.x1);
    rig.position.z = THREE.MathUtils.clamp(rig.position.z, b.z0, b.z1);
  }

  teleport(x, z, lookAtX, lookAtZ) {
    this.engine.rig.position.set(x, 0, z);
    if (lookAtX !== undefined) {
      // forward = (-sin yaw, 0, -cos yaw) must point at the look-at target
      this.yaw = Math.atan2(x - lookAtX, z - lookAtZ);
    }
  }
}
