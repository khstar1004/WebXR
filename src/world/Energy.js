/**
 * What moving across the 양평 ground costs a machine's battery.
 *
 * The mobility model says how fast each platform can make way and the
 * traversability filters say where it cannot stand; neither says what the
 * trip cost. The operations console answers that with the twin's
 * `app/battery-model.ts`, and an episode recorded here should carry the same
 * figure so it lines up against a mission planned there.
 *
 * Ported from the twin, not reinvented:
 *  - the energy integral is Open-RMF's `SimpleMotionPowerSink`
 *    (`open-rmf/rmf_battery`, Apache-2.0) as the twin states it -- acceleration
 *    work m.a.v + I.alpha.omega and friction f.m.g.v -- plus the twin's climb
 *    term m.g.max(0, grade).v: free downhill, never a credit (it brakes).
 *  - the hotel load a platform pays standing still (`IDLE_POWER_W`), the
 *    chassis (`PLATFORM_PROFILES` mass and yaw inertia, `COST_OF_TRANSPORT`
 *    as RMF's friction coefficient) and the packs (`BATTERY_SYSTEMS`, voltage
 *    x ampere-hours), all the twin's figures. The twin's TRACKED class is its
 *    54 t hybrid drive; that is the platform the mobility model's TRACKED
 *    limits already describe.
 *  - charge is RMF's conversion: joules over nominal voltage over capacity in
 *    ampere-seconds.
 *
 * One term is ours: the twin charges a wheel the same drag on mud as on
 * asphalt. Here wheels and tracks also pay the surface's rolling resistance
 * above the road's (`SURFACES`, the mobility model's own figures), so the
 * rain that turns the meadow to mud costs the UGV energy as well as speed.
 * Legs get no such term -- there is nothing published to put there.
 *
 * Pure module: no three.js, no DOM, no clock.
 */

import { PLATFORMS, SURFACES, mobilityAt } from './FieldAnalysis.js';

const GRAVITY = 9.81;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The chassis per platform, the twin's `PLATFORM_PROFILES` / `COST_OF_TRANSPORT` / `IDLE_POWER_W`. */
export const CHASSIS = {
  HUMANOID: { massKg: 78, inertiaKgM2: 5.5, cot: 0.9, idleW: 210, wheeled: false },
  QUADRUPED: { massKg: 34, inertiaKgM2: 2.4, cot: 0.9, idleW: 96, wheeled: false },
  UGV: { massKg: 210, inertiaKgM2: 62, cot: 0.14, idleW: 175, wheeled: true },
  TRACKED: { massKg: 54000, inertiaKgM2: 210000, cot: 0.14, idleW: 4200, wheeled: true },
};

/**
 * The packs, the twin's `BATTERY_SYSTEMS` (UGV is its WHEELED class):
 * voltage, capacity and the current a bay can push in, whose ratio to the
 * capacity is the pack's charge C-rate (`Charging.js`).
 */
export const PACKS = {
  HUMANOID: { voltageV: 48, capacityAh: 31.25, chargingCurrentA: 37.5 },
  QUADRUPED: { voltageV: 48, capacityAh: 12.917, chargingCurrentA: 19.4 },
  UGV: { voltageV: 48, capacityAh: 50, chargingCurrentA: 100 },
  TRACKED: { voltageV: 600, capacityAh: 160, chargingCurrentA: 128 },
};

export const packWh = (id) => PACKS[id].voltageV * PACKS[id].capacityAh;

/** Watt-hours as a fraction of the pack, RMF's conversion. */
export const socFraction = (id, joules) => joules / PACKS[id].voltageV / (PACKS[id].capacityAh * 3600);

/** Rolling resistance a wheel pays above the road's on this surface. */
const surfaceDrag = (ch, surfaceId) => (ch.wheeled ? Math.max(0, (SURFACES[surfaceId] || SURFACES.terrain).rollingResistance - SURFACES.road.rollingResistance) : 0);

/**
 * Joules for `dt` seconds of motion, split by term so a trip can say *why*
 * it cost what it cost.
 * @param {{speedMps:number, accelMps2?:number, yawRate?:number, yawAccel?:number, grade?:number, surface?:string}} s
 */
export function motionEnergy(platformId, s, dt) {
  const ch = CHASSIS[platformId];
  if (!(dt > 0)) return { idle: 0, friction: 0, climb: 0, accel: 0, total: 0 };
  const v = Math.max(0, s.speedMps || 0);
  const w = ch.massKg * GRAVITY;
  const idle = ch.idleW * dt;
  const friction = (ch.cot + surfaceDrag(ch, s.surface)) * w * v * dt;
  const climb = Math.max(0, clamp(s.grade || 0, -1.5, 1.5)) * w * v * dt;
  const accel = (ch.massKg * Math.abs(s.accelMps2 || 0) * v + ch.inertiaKgM2 * Math.abs(s.yawAccel || 0) * Math.abs(s.yawRate || 0)) * dt;
  return { idle, friction, climb, accel, total: idle + friction + climb + accel };
}

/**
 * What a polyline costs a platform driven at its speed-made-good: time from
 * the mobility model, energy from the integral above with the climb taken
 * from the real rise of each metre. Constant speed, so no acceleration term:
 * this is the planning figure, the twin's `estimateEndurance` on a route.
 * `feasible` is false as soon as the route crosses NO-GO ground for it.
 * @param {Array<[number, number]>} points [x, z] in the twin's frame
 */
export function routeEnergy(field, points, platformId, surfaceAt = (x, z) => field.surfaceAt(x, z), stepM = 1) {
  const ch = CHASSIS[platformId];
  const p = PLATFORMS[platformId];
  const out = { platform: platformId, distanceM: 0, seconds: 0, climbM: 0, wh: 0, socPct: 0, feasible: true, terms: { idle: 0, friction: 0, climb: 0 } };
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / stepM));
    for (let k = 0; k < n; k++) {
      const t0 = k / n;
      const t1 = (k + 1) / n;
      const x0 = ax + (bx - ax) * t0;
      const z0 = az + (bz - az) * t0;
      const x1 = ax + (bx - ax) * t1;
      const z1 = az + (bz - az) * t1;
      const xm = (x0 + x1) / 2;
      const zm = (z0 + z1) / 2;
      const d = len / n;
      const surface = surfaceAt(xm, zm);
      const m = mobilityAt(field, xm, zm, p, surface);
      if (m.cls === 'NO_GO') out.feasible = false;
      const v = Math.max(0.05, m.speedMps || 0.05);
      const sec = d / v;
      const rise = Math.max(0, field.groundY(x1, z1) - field.groundY(x0, z0));
      out.terms.idle += ch.idleW * sec;
      out.terms.friction += (ch.cot + surfaceDrag(ch, surface)) * ch.massKg * GRAVITY * d;
      out.terms.climb += ch.massKg * GRAVITY * rise;
      out.distanceM += d;
      out.seconds += sec;
      out.climbM += rise;
    }
  }
  const j = out.terms.idle + out.terms.friction + out.terms.climb;
  out.wh = j / 3600;
  out.socPct = socFraction(platformId, j) * 100;
  for (const k of Object.keys(out.terms)) out.terms[k] /= 3600;
  return out;
}

/**
 * The operator's robot's battery over a session, integrated from where the
 * body actually went. The operator stands in for the humanoid, so that is the
 * platform it is charged as.
 *
 * The head is not the body: it sways over a workbench and bobs with every
 * step, and m.a.v on that jitter would bill a robot for nodding. So the
 * ground track is low-passed (tau 0.35 s) before speed and acceleration are
 * taken, and speed under 0.15 m/s is standing. A jump the body could not have
 * made (a VR teleport) is charged as the walk it skipped, at the platform's
 * pace, with no acceleration spike.
 */
export class EnergyMeter {
  constructor(platformId = 'HUMANOID', { socPct = 100, tau = 0.35 } = {}) {
    this.platform = platformId;
    this.tau = tau;
    this.socPct = socPct;
    this.joules = 0;
    this.terms = { idle: 0, friction: 0, climb: 0, accel: 0 };
    this.powerW = 0;
    this.distanceM = 0;
    this._p = null;
    this._v = 0;
    this._a = 0;
    this._yaw = null;
    this._w = 0;
  }

  /**
   * Advance by dt with the body over (x, z).
   * @param {(x:number,z:number)=>number} groundY
   * @param {(x:number,z:number)=>string} [surfaceAt]
   */
  step(dt, x, z, groundY, surfaceAt = null) {
    if (!(dt > 0)) return;
    if (!this._p) {
      this._p = { x, z, y: groundY(x, z) };
      return;
    }
    const p = this._p;
    const vmax = PLATFORMS[this.platform].maxSpeedMps;
    const jump = Math.hypot(x - p.x, z - p.z);
    const surface = surfaceAt ? surfaceAt(x, z) : 'terrain';
    let e;
    let span = dt;
    if (jump > Math.max(1.5, 2 * vmax * dt)) {
      // A teleport: the walk it skipped, at the platform's own pace.
      const y = groundY(x, z);
      span = jump / vmax;
      e = motionEnergy(this.platform, { speedMps: vmax, grade: Math.max(0, y - p.y) / jump, surface }, span);
      this._p = { x, z, y };
      this.distanceM += jump;
      this._v = 0;
      this._a = 0;
    } else {
      const k = 1 - Math.exp(-dt / this.tau);
      const nx = p.x + (x - p.x) * k;
      const nz = p.z + (z - p.z) * k;
      const ny = groundY(nx, nz);
      const d = Math.hypot(nx - p.x, nz - p.z);
      const raw = d / dt;
      const v = raw < 0.15 ? 0 : raw;
      const a = (v - this._v) / dt;
      this._a += (a - this._a) * k;
      let yawRate = 0;
      let yawAccel = 0;
      if (v > 0) {
        const yaw = Math.atan2(nx - p.x, nz - p.z);
        if (this._yaw !== null) {
          const dy = Math.atan2(Math.sin(yaw - this._yaw), Math.cos(yaw - this._yaw));
          const w = this._w + (dy / dt - this._w) * k;
          yawAccel = (w - this._w) / dt;
          this._w = w;
          yawRate = w;
        }
        this._yaw = yaw;
      }
      e = motionEnergy(this.platform, { speedMps: v, accelMps2: this._a, yawRate, yawAccel, grade: d > 1e-4 ? (ny - p.y) / d : 0, surface }, dt);
      this._v = v;
      this._p = { x: nx, z: nz, y: ny };
      if (v > 0) this.distanceM += d;
    }
    this.joules += e.total;
    for (const t of Object.keys(this.terms)) this.terms[t] += e[t];
    this.powerW = e.total / span;
    this.socPct = Math.max(0, this.socPct - socFraction(this.platform, e.total) * 100);
  }

  get wh() {
    return this.joules / 3600;
  }

  /** For the frame: [Wh used this session x100, state of charge % x10, power W, distance m x10]. */
  codes() {
    return [Math.round(this.wh * 100), Math.round(this.socPct * 10), Math.round(this.powerW), Math.round(this.distanceM * 10)];
  }

  /** Readable totals, Wh by term. */
  snapshot() {
    const r = (v) => Math.round(v * 100) / 100;
    return {
      platform: this.platform,
      wh: r(this.wh),
      soc_pct: Math.round(this.socPct * 10) / 10,
      distance_m: Math.round(this.distanceM * 10) / 10,
      terms_wh: Object.fromEntries(Object.entries(this.terms).map(([k, v]) => [k, r(v / 3600)])),
    };
  }
}
