import * as THREE from 'three';

/**
 * Over-the-shoulder camera for watching the work from outside.
 *
 * The point of this mode is not sightseeing -- it is that the whole exhibit is
 * about *the action*, and an operator watching their own hands reach into a
 * bay is the clearest statement of that there is. So the framing rules are
 * about keeping the hands in shot, not about looking cinematic:
 *
 *   - the boom sits behind and to the aiming shoulder's side, which puts the
 *     work diagonally across frame instead of hidden behind the head;
 *   - it pulls in as the operator gets close to what they are holding, so a
 *     bench task fills the frame and walking across the hall does not;
 *   - it aims at a point between the head's forward axis and the actual hand,
 *     so the hand is always in shot even when it is off to one side.
 *
 * Aiming stays on the head. The mouse still turns the operator and the ray
 * still leaves the eye, which is what keeps the tasks playable from back here
 * -- the crosshair just has to be reprojected, since it is no longer at the
 * centre of the picture.
 */
export class ThirdPerson {
  /** @param {import('./Engine.js').Engine} engine */
  constructor(engine) {
    this.engine = engine;
    this.enabled = false;

    this.camera = new THREE.PerspectiveCamera(
      54,
      engine.camera.aspect,
      0.05,
      engine.camera.far,
    );
    this.camera.name = 'thirdPersonCamera';
    engine.scene.add(this.camera);

    // boom, in the rig's yaw frame: +x toward the aiming shoulder, +z behind
    // Tuned by measurement, not by eye: the operator is rendered alone, the
    // framebuffer read back, and the bounding box of what is left checked
    // against where it should sit. These numbers put the robot in the lower
    // left, spanning about two thirds of frame height, with its right edge at
    // the centre line so it never covers the point being aimed at.
    //
    // Note the boom offset barely moves the robot *within* the frame -- the
    // shot is aimed at a point just in front of the robot, so its screen
    // position is set by that offset, and side/dist only choose how close the
    // camera gets before scenery stops it.
    this.side = 0.9;
    this.height = 0.26;
    this.dist = 1.45;
    this.minDist = 0.95;

    this._pos = new THREE.Vector3();
    this._want = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._lookWant = new THREE.Vector3();
    this._ray = new THREE.Raycaster();
    this._ray.far = 6;
    this._first = true;
    this._blockers = [];
    /** True when the boom had to come in so far that it is inside the body. */
    this.tooClose = false;
  }

  /** Scenery the boom should not pass through (walls, benches, the site). */
  setBlockers(list) {
    this._blockers = list.filter(Boolean);
  }

  /**
   * A cheap "is this floor space open?" test, if the site has one.
   *
   * Strongly preferred over the raycast below. Casting a ray through the whole
   * building every frame measured at 12.7 ms of a 13.3 ms frame -- third person
   * cost twenty times first person, and essentially all of it was re-asking
   * where the walls are, of geometry that had not moved. The movement code
   * already has this answer as a lookup; marching a few samples along the boom
   * gives the same result for nothing.
   */
  setWalkable(fn) {
    this._walkable = fn;
  }

  /** The ground, on a terrain site: the boom must not sink into a rise behind the operator. */
  setGround(fn) {
    this._ground = fn;
  }

  setEnabled(on) {
    if (this.enabled === on) return;
    if (!on) this.tooClose = false;
    this.enabled = on;
    this._first = true; // snap rather than sweep across the room
    this.engine.setViewCamera(on ? this.camera : null);
  }

  /**
   * @param {number} dt
   * @param {THREE.Vector3} handWorld where the live hand is, for framing
   * @param {THREE.Vector3} [subject] the robot's own head, if there is one
   */
  update(dt, handWorld, subject) {
    if (!this.enabled) return;
    const eye = this.engine.camera;
    eye.updateWorldMatrix(true, false);
    eye.getWorldPosition(_head);
    eye.getWorldQuaternion(_q);
    // Frame the body, not the eye. They are a few centimetres apart, but
    // anchoring on something that exists in the scene means the shot cannot
    // drift away from the subject however the head is being driven.
    const anchor = subject || _head;

    // Forward with pitch (what the operator is looking at) and the flat yaw
    // frame the boom lives in.
    _fwd.set(0, 0, -1).applyQuaternion(_q);
    _flat.copy(_fwd).setY(0);
    if (_flat.lengthSq() < 1e-6) _flat.set(0, 0, -1);
    _flat.normalize();
    _right.set(-_flat.z, 0, _flat.x); // forward x up, i.e. the operator's right

    // Close work pulls the camera in; the alternative is a bench task played
    // from across the room.
    const reach = handWorld ? anchor.distanceTo(handWorld) : 1;
    const pull = THREE.MathUtils.clamp((reach - 0.35) / 0.9, 0, 1);
    const dist = THREE.MathUtils.lerp(this.minDist, this.dist, pull);

    this._want
      .copy(anchor)
      .addScaledVector(_right, this.side)
      .addScaledVector(_flat, -dist)
      .setY(anchor.y + this.height - Math.max(0, -_fwd.y) * 0.35);

    // Keep the boom out of the scenery -- and above the hillside.
    const blocked = this._collide(_head, this._want);
    if (this._ground) blocked.y = Math.max(blocked.y, this._ground(blocked.x, blocked.z) + 0.4);

    // Aim at the *subject* -- the space between the operator's head and their
    // hand -- rather than at a point projected out in front of them. Aiming
    // forward was the first attempt and it framed the room beautifully with the
    // operator sliding off the bottom edge: the camera was looking two metres
    // past the only thing worth watching.
    _target.copy(anchor).addScaledVector(_fwd, 0.55);
    if (handWorld) _target.lerp(handWorld, 0.5);
    _target.y -= 0.05; // a little below the hand, so the bench is in shot
    this._lookWant.copy(_target);

    if (this._first) {
      this._pos.copy(blocked);
      this._look.copy(this._lookWant);
      this._first = false;
    } else {
      const k = 1 - Math.exp(-16 * dt);
      this._pos.lerp(blocked, k);
      this._look.lerp(this._lookWant, 1 - Math.exp(-22 * dt));
    }

    this.camera.position.copy(this._pos);
    this.camera.lookAt(this._look);
    this.tooClose = this._pos.distanceTo(anchor) < 1.05;
  }

  _collide(from, to) {
    _dir.subVectors(to, from);
    const len = _dir.length();
    if (len < 1e-4) return to;
    _dir.divideScalar(len);

    if (this._walkable) {
      // March out from the head and stop at the last open sample. Eight steps
      // over a couple of metres is finer than the smoothing that follows.
      let reach = len;
      for (let i = 1; i <= 8; i++) {
        const t = (len * i) / 8;
        if (!this._walkable(from.x + _dir.x * t, from.z + _dir.z * t)) {
          reach = Math.max(0.28, (len * (i - 1)) / 8);
          break;
        }
      }
      return _out.copy(from).addScaledVector(_dir, reach);
    }

    if (!this._blockers.length) return to;
    this._ray.set(from, _dir);
    this._ray.far = len;
    const hit = this._ray.intersectObjects(this._blockers, true)[0];
    if (!hit) return to;
    // Stop short of the surface. The floor here has to be small: bays back
    // onto walls, and a boom that refuses to come closer than a metre simply
    // parks itself inside the plasterboard.
    const d = Math.max(0.28, hit.distance - 0.16);
    return _out.copy(from).addScaledVector(_dir, d);
  }

  /**
   * Where the aim point lands on screen, in normalised device coords, so the
   * crosshair can follow it out of the centre of the picture.
   * @returns {{x:number,y:number,behind:boolean}}
   */
  projectAim(aimWorld) {
    _proj.copy(aimWorld).project(this.camera);
    return { x: _proj.x, y: _proj.y, behind: _proj.z > 1 };
  }
}

const _head = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _flat = new THREE.Vector3();
const _right = new THREE.Vector3();
const _target = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _out = new THREE.Vector3();
const _proj = new THREE.Vector3();
