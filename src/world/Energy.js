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

/* ---- the pack's life: Wang et al. (2011), as the twin states it -------- */

/**
 * Capacity fade, the twin's `battery-model.ts` port of Wang et al., "Cycle-life
 * model for graphite-LiFePO4 cells", J. Power Sources 196 (2011) 3942:
 *
 *   Q_loss[%] = B(DoD) . exp[(-31 700 + 370.3 C) / (R T)] . Ah^0.55
 *
 * Throughput wears the pack and it is sublinear (three times the cycling is
 * about 1.8 times the fade); C-rate and temperature accelerate it through the
 * Arrhenius term; depth of discharge sets B. The exponent and the Arrhenius
 * constants are the paper's; B against depth is the twin's table, kept so
 * the field and the console age a pack alike. Note the twin's comment says
 * that table puts a pack at 80 % after about two thousand full-depth
 * equivalents; its numbers give 94.6 % there (0.5C, 25 C) -- the code, not
 * the comment, is what is ported. Ah is one 2.2 Ah reference cell's
 * throughput, counted as equivalent full cycles, so a big pack is not read as
 * a worn one.
 */
const GAS_CONSTANT = 8.314;
export const CAPACITY_FADE_EXPONENT = 0.55;
export const CAPACITY_FADE_ACTIVATION_J_PER_MOL = 31700;
export const CAPACITY_FADE_C_RATE_COEFFICIENT = 370.3;
export const REFERENCE_CELL_CAPACITY_AH = 2.2;
const FADE_PRE_EXPONENTIAL = [
  [0.1, 31630],
  [0.2, 21681],
  [0.5, 12934],
  [0.8, 15512],
  [1, 17800],
];

export function fadePreExponential(dod) {
  const d = clamp(dod, 0, 1);
  if (d <= FADE_PRE_EXPONENTIAL[0][0]) return FADE_PRE_EXPONENTIAL[0][1];
  for (let i = 1; i < FADE_PRE_EXPONENTIAL.length; i++) {
    const [d0, b0] = FADE_PRE_EXPONENTIAL[i - 1];
    const [d1, b1] = FADE_PRE_EXPONENTIAL[i];
    if (d <= d1) return b0 + ((b1 - b0) * (d - d0)) / (d1 - d0);
  }
  return FADE_PRE_EXPONENTIAL.at(-1)[1];
}

/** Percent of nominal capacity lost. */
export function capacityFadePercent({ equivalentFullCycles, cRate, temperatureC, depthOfDischarge }) {
  const cycles = Math.max(0, equivalentFullCycles || 0);
  if (cycles <= 0) return 0;
  const kelvin = clamp(temperatureC ?? 25, -40, 90) + 273.15;
  const exponent = (-CAPACITY_FADE_ACTIVATION_J_PER_MOL + CAPACITY_FADE_C_RATE_COEFFICIENT * clamp(cRate ?? 0.5, 0, 10)) / (GAS_CONSTANT * kelvin);
  return fadePreExponential(depthOfDischarge ?? 0.5) * Math.exp(exponent) * Math.pow(cycles * REFERENCE_CELL_CAPACITY_AH, CAPACITY_FADE_EXPONENT);
}

/** What a pack has been through; means are throughput-weighted. */
export function createPackHealth(over = {}) {
  return { ampereHourThroughput: 0, equivalentFullCycles: 0, meanCRate: 0.5, meanTemperatureC: 25, meanDepthOfDischarge: 0.5, healthFraction: 1, ...over };
}

/**
 * Fold one stretch of use into a pack's history. Throughput-weighted, not
 * time-weighted: a pack parked a month and fast-charged an hour was worn by
 * the hour. Health is floored at 0.5, as the twin floors it.
 */
export function stepPackHealth(id, health, { ampereHours, cRate, temperatureC, depthOfDischarge }) {
  const ah = Math.max(0, ampereHours || 0);
  if (ah <= 0) return health;
  const total = health.ampereHourThroughput + ah;
  const blend = (prev, v, fb) => (prev * health.ampereHourThroughput + clamp(Number.isFinite(v) ? v : fb, 0, 200) * ah) / total;
  const meanCRate = blend(health.meanCRate, cRate, 0.5);
  const meanTemperatureC = blend(health.meanTemperatureC, temperatureC, 25);
  const meanDepthOfDischarge = clamp(blend(health.meanDepthOfDischarge, depthOfDischarge, 0.5), 0, 1);
  const equivalentFullCycles = total / (PACKS[id].capacityAh * 2);
  const fade = capacityFadePercent({ equivalentFullCycles, cRate: meanCRate, temperatureC: meanTemperatureC, depthOfDischarge: meanDepthOfDischarge });
  return { ampereHourThroughput: total, equivalentFullCycles, meanCRate, meanTemperatureC, meanDepthOfDischarge, healthFraction: clamp(1 - fade / 100, 0.5, 1) };
}

/** A pack that has already been through `cycles` full equivalents (`?patrolCycles=`). */
export function agedPackHealth(id, cycles, { cRate = 0.5, temperatureC = 25, depthOfDischarge = 0.5 } = {}) {
  return stepPackHealth(id, createPackHealth(), { ampereHours: Math.max(0, cycles) * PACKS[id].capacityAh * 2, cRate, temperatureC, depthOfDischarge });
}

/** Usable energy after ageing, Wh. */
export const usableWh = (id, health) => packWh(id) * clamp(health?.healthFraction ?? 1, 0.01, 1);

/**
 * What one charge from `from` % to `to` % costs the pack's life, percent of
 * nominal capacity: the twin's `chargeDegradationCost`, the figure the
 * 기회충전 argument is settled in.
 */
export function chargeDegradationCost(id, health, from, to, cRate, temperatureC) {
  const a = clamp(from, 0, 100);
  const b = clamp(to, a, 100);
  const ah = ((b - a) / 100) * PACKS[id].capacityAh * clamp(health.healthFraction, 0.01, 1);
  if (ah <= 0) return 0;
  const before = capacityFadePercent({ equivalentFullCycles: health.equivalentFullCycles, cRate: health.meanCRate, temperatureC: health.meanTemperatureC, depthOfDischarge: health.meanDepthOfDischarge });
  const next = stepPackHealth(id, health, { ampereHours: ah, cRate, temperatureC, depthOfDischarge: (100 - a) / 100 });
  const after = capacityFadePercent({ equivalentFullCycles: next.equivalentFullCycles, cRate: next.meanCRate, temperatureC: next.meanTemperatureC, depthOfDischarge: next.meanDepthOfDischarge });
  return Math.max(0, after - before);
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
  constructor(platformId = 'HUMANOID', { socPct = 100, tau = 0.35, health = null, temperatureC = 25 } = {}) {
    this.platform = platformId;
    /** The pack's history (`stepPackHealth`); an aged pack holds less, so each joule is more of it. */
    this.health = health ?? createPackHealth();
    this.temperatureC = temperatureC;
    this._ah = 0;
    this._ahT = 0;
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
    const frac = socFraction(this.platform, e.total) / clamp(this.health.healthFraction, 0.01, 1);
    this.socPct = Math.max(0, this.socPct - frac * 100);
    // Discharge wears the pack too: fold its ampere-hours in about once a second.
    this._ah += e.total / PACKS[this.platform].voltageV / 3600;
    this._ahT += span;
    if (this._ahT >= 1) {
      const cRate = this._ah / this._ahT * 3600 / PACKS[this.platform].capacityAh;
      this.health = stepPackHealth(this.platform, this.health, { ampereHours: this._ah, cRate, temperatureC: this.temperatureC, depthOfDischarge: (100 - this.socPct) / 100 });
      this._ah = 0;
      this._ahT = 0;
    }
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
      health_pct: Math.round(this.health.healthFraction * 10000) / 100,
      distance_m: Math.round(this.distanceM * 10) / 10,
      terms_wh: Object.fromEntries(Object.entries(this.terms).map(([k, v]) => [k, r(v / 3600)])),
    };
  }
}
