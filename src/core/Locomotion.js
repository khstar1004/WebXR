/**
 * How a body gets past what is in its way.
 *
 * Shared by the desktop walk and the headset's stick, and written without
 * three.js so the smoke tests can drive it in Node. Three problems, three
 * functions:
 *
 *   tryMove          the step you asked for, or the nearest one the mask
 *                    allows: along one axis, then deflected 30° and 60° to
 *                    either side. A person walking into a tree trunk at an
 *                    angle goes round it; they do not stop dead.
 *   nearestWalkable  where to stand when where you are is not allowed --
 *                    after a reload landed the rig in a tent, or a teleport
 *                    arc met a trunk.
 *   Smoother         a walk that starts and stops over a few frames instead
 *                    of switching, which is the difference between "sliding"
 *                    and "walking" under the hand.
 */

const DEFLECT = [0, 0.52, -0.52, 1.05, -1.05]; // radians: straight, ±30°, ±60°

/**
 * @param {((x:number,z:number)=>boolean)|null} walkable
 * @param {number} x @param {number} z where the body is
 * @param {number} dx @param {number} dz the step wanted
 * @returns {{x:number, z:number, moved:boolean, slid:boolean}}
 */
export function tryMove(walkable, x, z, dx, dz) {
  if (!walkable) return { x: x + dx, z: z + dz, moved: true, slid: false };
  const len = Math.hypot(dx, dz);
  if (len < 1e-9) return { x, z, moved: false, slid: false };
  // 1. the step itself
  if (walkable(x + dx, z + dz)) return { x: x + dx, z: z + dz, moved: true, slid: false };
  // 2. one axis at a time: a diagonal into a wall slides along it
  if (walkable(x + dx, z)) return { x: x + dx, z, moved: true, slid: true };
  if (walkable(x, z + dz)) return { x, z: z + dz, moved: true, slid: true };
  // 3. deflect round it, at a little less than full pace
  const a0 = Math.atan2(dz, dx);
  for (let i = 1; i < DEFLECT.length; i++) {
    const a = a0 + DEFLECT[i];
    const k = i < 3 ? 0.85 : 0.6;
    const nx = x + Math.cos(a) * len * k;
    const nz = z + Math.sin(a) * len * k;
    if (walkable(nx, nz)) return { x: nx, z: nz, moved: true, slid: true };
  }
  return { x, z, moved: false, slid: false };
}

/**
 * The nearest allowed point within `radius`, searched on rings of `step`,
 * or null. Cheap: a 3 m radius at 0.25 m is under 500 tests.
 */
export function nearestWalkable(walkable, x, z, radius = 3, step = 0.25) {
  if (!walkable) return { x, z };
  if (walkable(x, z)) return { x, z };
  for (let r = step; r <= radius + 1e-6; r += step) {
    const n = Math.max(8, Math.round((2 * Math.PI * r) / step));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const nx = x + Math.cos(a) * r;
      const nz = z + Math.sin(a) * r;
      if (walkable(nx, nz)) return { x: nx, z: nz };
    }
  }
  return null;
}

/**
 * A velocity that eases toward what the stick or the keys ask for. Attack is
 * quick (a step starts within ~0.1 s), release quicker still (letting go
 * stops you within a stride), and neither is a switch.
 */
export class Smoother {
  constructor({ attack = 0.09, release = 0.06 } = {}) {
    this.attack = attack;
    this.release = release;
    this.vx = 0;
    this.vz = 0;
  }

  /** @returns {[number, number]} the velocity to move with this frame */
  update(dt, wantX, wantZ) {
    const wantMag = Math.hypot(wantX, wantZ);
    const haveMag = Math.hypot(this.vx, this.vz);
    const tau = wantMag > haveMag ? this.attack : this.release;
    const k = 1 - Math.exp(-dt / Math.max(1e-3, tau));
    this.vx += (wantX - this.vx) * k;
    this.vz += (wantZ - this.vz) * k;
    if (Math.hypot(this.vx, this.vz) < 1e-4 && wantMag === 0) this.vx = this.vz = 0;
    return [this.vx, this.vz];
  }

  reset() {
    this.vx = this.vz = 0;
  }

  get speed() {
    return Math.hypot(this.vx, this.vz);
  }
}
