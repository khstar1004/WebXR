import * as THREE from 'three';
import { nearestWalkable } from './Locomotion.js';

/**
 * Teleport locomotion for the headset.
 *
 * Stick walking is the locomotion most people reach for and the one most
 * likely to make a first-time visitor ill: the view slides while the inner ear
 * reports standing still. The vignette (see Comfort.js) takes most of the sting
 * out; this removes it entirely. Push the right stick forward and an arc leaves
 * the controller, lands on the floor, and shows a disc where you would stand.
 * Let go and you are there -- no motion in between, just a short blink so the
 * cut does not read as a glitch.
 *
 * Where you may land is the same question the stick walk asks: the site's walk
 * mask and the rectangle around it. The arc answers it live, green for yes and
 * red for no, so nobody has to try and fail to learn where the walls are.
 *
 * Moving is done about the *head*, not the rig origin. Someone who has stepped
 * a metre across their guardian is a metre from the rig; if the rig were put on
 * the disc they would land a metre off it. The rig is placed so that the head
 * ends up on the disc, and the roomscale offset survives the jump.
 *
 * The arc is a projectile: it leaves along the controller's ray at a fixed speed
 * and falls under a fixed gravity, which gives a comfortable reach (~5 m when
 * aimed a little up) and a landing that is under the pointer rather than at the
 * end of a laser stabbing the floor at a grazing angle.
 */

const SEGMENTS = 28;
const SPEED = 6.5;      // m/s launch speed
const GRAVITY = 9.8;    // m/s^2
const STEP = 0.045;     // s per sample
const ARM = 0.7;        // stick deflection that starts aiming
const DISARM = 0.35;    // ...and that ends it (release fires the jump)

const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _head = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _f = new THREE.Vector3();
const FACE_DEAD = 0.35; // rad off straight-ahead before the facing changes

export class Teleport {
  /**
   * @param {import('./Engine.js').Engine} engine
   * @param {object} o
   * @param {(x: number, z: number) => boolean} [o.walkable] the walk mask
   * @param {() => {x0:number,x1:number,z0:number,z1:number}} [o.bounds]
   * @param {number} [o.floorY]
   * @param {(x:number,z:number)=>number} [o.floorAt] the ground under a point, on a terrain site
   * @param {() => void} [o.onJump] fired after the rig moves (blink, haptics)
   */
  constructor(engine, { walkable = null, bounds = null, floorY = 0, floorAt = null, onJump = null } = {}) {
    this.engine = engine;
    this.walkable = walkable;
    this.bounds = bounds;
    this.floorY = floorY;
    this.floorAt = floorAt;
    this.onJump = onJump;

    this.aiming = false;
    this.valid = false;
    this.target = new THREE.Vector3();
    this._hand = null;
    this._armed = true;

    // The arc: a polyline whose vertices are rewritten every frame it is up.
    const pts = new Float32Array((SEGMENTS + 1) * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    this.arc = new THREE.Line(
      geo,
      new THREE.LineBasicMaterial({ color: 0x39d98a, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.arc.name = 'teleportArc';
    this.arc.renderOrder = 50;
    this.arc.frustumCulled = false;
    this.arc.visible = false;

    // The landing disc: a ring flat on the floor, with a soft fill.
    this.disc = new THREE.Group();
    this.disc.name = 'teleportDisc';
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.3, 40),
      new THREE.MeshBasicMaterial({ color: 0x39d98a, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthTest: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(0.22, 40),
      new THREE.MeshBasicMaterial({ color: 0x39d98a, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthTest: false }),
    );
    fill.rotation.x = -Math.PI / 2;
    // The facing arrow: a chevron just outside the ring, pointing the way you
    // will be looking when you land.
    const chevron = new THREE.Shape();
    chevron.moveTo(0, -0.46);
    chevron.lineTo(0.085, -0.33);
    chevron.lineTo(0.035, -0.33);
    chevron.lineTo(0, -0.37);
    chevron.lineTo(-0.035, -0.33);
    chevron.lineTo(-0.085, -0.33);
    chevron.closePath();
    const arrow = new THREE.Mesh(
      new THREE.ShapeGeometry(chevron),
      new THREE.MeshBasicMaterial({ color: 0x39d98a, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthTest: false }),
    );
    // ShapeGeometry lies in XY with +Y up the page; lay it flat so page-up
    // becomes -Z, which is "forward" for a yaw of zero.
    arrow.rotation.x = -Math.PI / 2;
    this._arrowPivot = new THREE.Group();
    this._arrowPivot.add(arrow);
    this._arrow = arrow;
    // renderOrder does not inherit from a Group; it goes on the meshes.
    ring.renderOrder = fill.renderOrder = arrow.renderOrder = 50;
    this.disc.add(ring, fill, this._arrowPivot);
    this.disc.visible = false;
    /** Yaw to land facing, or null to keep the current one. */
    this.facing = null;
    this._ring = ring;
    this._fill = fill;

    engine.scene.add(this.arc, this.disc);
  }

  /**
   * Feed the right stick (WebXR gamepad axes[2], axes[3]; -1 on y is forward)
   * and the hand it belongs to, once per frame while in XR. Returns true when a
   * jump was made this frame.
   *
   * Pushing forward starts the aim. Once aiming, the stick's *direction* picks
   * which way you will be facing when you land: straight ahead keeps the
   * facing you have, rolled to the right lands you turned right, rolled all
   * the way round lands you facing back the way you came. It is the one
   * gesture that makes teleporting to a bench and turning to face it a single
   * move instead of a jump and two snaps. Letting the stick go is the release.
   */
  input(ax, ay, hand) {
    const push = -ay;
    const mag = Math.hypot(ax, ay);
    if (!this.aiming) {
      if (this._armed && push > ARM && hand?.ray) {
        this.aiming = true;
        this._armed = false;
        this._hand = hand;
        this.facing = null;
      }
      if (mag < DISARM) this._armed = true;
      return false;
    }
    // Aiming. Held by deflection, not by forward push, so the stick can be
    // rolled round to choose a facing without dropping out.
    if (mag < DISARM) {
      this.aiming = false;
      const jump = this.valid;
      if (jump) this._jump();
      this._hide();
      return jump;
    }
    // Stick angle: 0 straight ahead, positive to the right.
    const roll = Math.atan2(ax, -ay);
    // Inside the cone in front the facing is left alone -- a straight push
    // with a little wobble must not turn you.
    this.facing = Math.abs(roll) < FACE_DEAD ? null : this._headYaw() - roll;
    return false;
  }

  /** Yaw the head is facing, in the rig's convention (0 = -Z, positive = left). */
  _headYaw() {
    this.engine.headQuaternion(_q);
    _f.set(0, 0, -1).applyQuaternion(_q).setY(0);
    if (_f.lengthSq() < 1e-6) return this.engine.rig.rotation.y;
    return Math.atan2(-_f.x, -_f.z);
  }

  /** Recompute the arc from the aiming hand. Call every frame. */
  update() {
    if (!this.aiming || !this._hand?.ray) {
      if (this.aiming) this._hide();
      this.aiming = false;
      return;
    }
    const ray = this._hand.ray;
    _o.copy(ray.origin);
    _v.copy(ray.dir).multiplyScalar(SPEED);

    const pos = this.arc.geometry.attributes.position;
    let landed = false;
    let n = 0;
    _p.copy(_o);
    for (let i = 0; i <= SEGMENTS; i++) {
      pos.setXYZ(i, _p.x, _p.y, _p.z);
      n = i + 1;
      if (i === SEGMENTS) break;
      // step the projectile
      _v.y -= GRAVITY * STEP;
      _d.copy(_v).multiplyScalar(STEP);
      const ny = _p.y + _d.y;
      // On a hillside the floor is wherever the ground is under the sample;
      // a flat plane otherwise.
      const floor = this.floorAt ? this.floorAt(_p.x + _d.x, _p.z + _d.z) : this.floorY;
      if (ny <= floor) {
        // Land exactly on the floor, not a step below it.
        const t = (_p.y - floor) / Math.max(1e-6, _p.y - ny);
        _p.addScaledVector(_d, Math.min(1, Math.max(0, t)));
        _p.y = floor;
        pos.setXYZ(i + 1, _p.x, _p.y, _p.z);
        n = i + 2;
        landed = true;
        break;
      }
      _p.add(_d);
    }
    // Pad the unused tail onto the last point so the line has no stray segment.
    for (let i = n; i <= SEGMENTS; i++) pos.setXYZ(i, _p.x, _p.y, _p.z);
    pos.needsUpdate = true;
    this.arc.geometry.computeBoundingSphere();

    this.valid = landed && this._allowed(_p.x, _p.z);
    // An arc that meets a trunk or a tent wall lands beside it, not nowhere:
    // the nearest allowed ground within a stride, and the disc moves there.
    // Only for a point *inside* the site that the mask refuses -- a trunk, a
    // tent -- never for one past the edge of the floor; that stays refused.
    if (landed && !this.valid && this.walkable && this._inBounds(_p.x, _p.z)) {
      const near = nearestWalkable((x, z) => this._allowed(x, z), _p.x, _p.z, 2.0, 0.2);
      if (near) {
        _p.x = near.x;
        _p.z = near.z;
        if (this.floorAt) _p.y = this.floorAt(_p.x, _p.z);
        this.valid = true;
      }
    }
    if (landed) this.target.copy(_p);

    const color = this.valid ? 0x39d98a : 0xff5a4e;
    this.arc.material.color.setHex(color);
    this._ring.material.color.setHex(color);
    this._fill.material.color.setHex(color);
    this.arc.visible = true;
    this.disc.visible = landed;
    if (landed) {
      this.disc.position.set(_p.x, _p.y + 0.005, _p.z);
      // The chevron shows the landing facing -- the chosen one, or the current
      // one when the stick is straight, so the disc always says which way is
      // "ahead" once you are there.
      this._arrowPivot.rotation.y = this.facing ?? this._headYaw();
      this._arrow.material.color.setHex(color);
      this._arrow.material.opacity = this.facing == null ? 0.45 : 0.95;
    }
  }

  _inBounds(x, z) {
    const b = this.bounds?.();
    return !b || (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1);
  }

  _allowed(x, z) {
    if (this.walkable && !this.walkable(x, z)) return false;
    return this._inBounds(x, z);
  }

  _jump() {
    // Put the head on the disc: move the rig by the same vector.
    const rig = this.engine.rig;
    const head = this.engine.headPosition(_head);
    rig.position.x += this.target.x - head.x;
    rig.position.z += this.target.z - head.z;
    // Then turn to the chosen facing -- about the head, which is now on the
    // disc, so the turn does not swing it off again.
    if (this.facing != null) {
      const angle = this.facing - this._headYaw();
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const dx = rig.position.x - this.target.x;
      const dz = rig.position.z - this.target.z;
      rig.position.x = this.target.x + dx * c + dz * s;
      rig.position.z = this.target.z - dx * s + dz * c;
      rig.rotation.y += angle;
    }
    this.onJump?.(this._hand);
  }

  _hide() {
    this.arc.visible = false;
    this.disc.visible = false;
    this.valid = false;
    this._hand = null;
  }
}
