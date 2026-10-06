/**
 * How well the operator's robot knows where it is on the 양평 ground.
 *
 * The field already solves a GNSS fix at every point (`Gnss.js`: the
 * heightfield's skyline and the planted crowns mask the constellation) and
 * records it per frame. A fix is not a position estimate: between fixes a
 * robot dead-reckons on its odometry, the error grows with distance and with
 * slip, and under the wood there is no fix for a while. The operations console
 * answers "how far off could it be" with the twin's `app/localization.ts`;
 * an episode recorded here should carry the same figure.
 *
 * Ported from the twin, not reinvented: the three-block Kalman filter over
 * horizontal position error -- an isotropic odometry walk per root metre, a
 * heading block propagated with the exact discretisation (`q.s^3/3`, step-size
 * invariant), the share of a fix's error successive fixes cannot average away
 * (`CORRELATED_FIX_ERROR_FRACTION`), and the grade against the router's
 * clearance (1 sigma at the margin WARN, 2 sigma ERROR, 45 s uncorrected WARN).
 * The per-class odometry coefficients are the twin's; the inertial block is
 * left out because nothing on this field flies.
 *
 * Two things are this app's:
 *  - the margin. The twin's router radii are in scene units scaled 15x into its
 *    AO; here they are read as what they are on the ground, metres of body
 *    clearance (humanoid 0.34 m). Standalone GNSS (sigma ~3 m) cannot hold that
 *    and grades ERROR everywhere, which is the honest answer and the reason a
 *    field robot carries RTK -- `?rtk=1` gives the field corrections.
 *  - slip. The twin's locomotion models publish one; here it is the traction
 *    the ground asks for over the traction it offers (`tractionDemand`), the
 *    same quantities the mobility model's TRACTION NO-GO compares.
 *
 * Pure module: no clock (every entry point takes the time), no DOM.
 */

import { PLATFORMS, SURFACES } from './FieldAnalysis.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The twin's `ODOMETRY_ERROR_MODELS` (UGV is its WHEELED class). */
export const ODOMETRY = {
  HUMANOID: { posPerRootM: 0.068, headingPerRootM: 0.027, slipGain: 3 },
  QUADRUPED: { posPerRootM: 0.048, headingPerRootM: 0.019, slipGain: 3 },
  UGV: { posPerRootM: 0.02, headingPerRootM: 0.006, slipGain: 3.5 },
  TRACKED: { posPerRootM: 0.028, headingPerRootM: 0.034, slipGain: 4 },
};

/** The twin router's clearance radii, read as metres on this true-scale field. */
export const NAV_MARGIN_M = { HUMANOID: 0.34, QUADRUPED: 0.5, UGV: 0.42, TRACKED: 1.9 };

export const INITIAL_POSITION_SIGMA_M = 5;
export const INITIAL_HEADING_SIGMA_RAD = 0.05;
export const MAX_HEADING_VARIANCE_RAD2 = (Math.PI / 2) ** 2;
export const FIX_FRESH_MS = 15000;
export const CORRELATED_FIX_ERROR_FRACTION = 0.65;
export const MARGIN_RATIO_WARN = 1;
export const MARGIN_RATIO_ERROR = 2;
export const DEAD_RECKONING_WARN_SECONDS = 45;
export const SOURCE_CODES = { FUSED: 0, DEAD_RECKONING: 1, NONE: 2 };
export const GRADE_CODES = { OK: 0, WARN: 1, ERROR: 2 };
export const SOURCE_KO = { FUSED: '융합', DEAD_RECKONING: '추측항법', NONE: '측위 해 없음' };

/**
 * Traction demand, 0..1: the friction the grade and the rolling resistance ask
 * for over what the surface and the running gear give. Near 1 the platform is
 * at the edge of the TRACTION NO-GO and its odometry counts metres it did not
 * make; on dry road it is a few percent.
 */
export function tractionDemand(platformId, grade, surfaceId) {
  const p = PLATFORMS[platformId];
  const s = SURFACES[surfaceId] || SURFACES.terrain;
  const t = Math.atan(Math.abs(grade || 0));
  const required = Math.sin(t) / Math.max(0.05, Math.cos(t)) + s.rollingResistance;
  return clamp(required / (s.friction * p.traction), 0, 1);
}

export function createLocalization(atMs = 0) {
  return {
    odoVar: INITIAL_POSITION_SIGMA_M ** 2,
    headPosVar: 0,
    headCov: 0,
    headVar: INITIAL_HEADING_SIGMA_RAD ** 2,
    lastFixAtMs: undefined,
    deadReckonedM: 0,
    lastCorrectionM: 0,
    correctionAfterS: undefined,
    updatedAtMs: atMs,
  };
}

export const positionSigmaM = (s) => Math.sqrt(Math.max(0, s.odoVar + s.headPosVar));

/**
 * One filter step: propagate on the odometry over `distanceM`, then update on
 * the fix if there is one (`gnssSigmaM` finite and positive; anything else is
 * no fix). The twin's `stepLocalization`, ground block only.
 */
export function stepLocalization(prev, { platform, distanceM = 0, slip = 0, gnssSigmaM }, atMs) {
  const m = ODOMETRY[platform];
  const ds = Math.max(0, distanceM || 0);
  const deg = 1 + m.slipGain * clamp(slip || 0, 0, 1);
  let odoVar = prev.odoVar;
  let headPosVar = prev.headPosVar;
  let headCov = prev.headCov;
  let headVar = prev.headVar;
  if (ds > 0) {
    const drift = m.posPerRootM * deg;
    odoVar += drift * drift * ds;
    // Phi = [[1, ds], [0, 1]], Q = q[[ds^3/3, ds^2/2], [ds^2/2, ds]]: closed
    // form in ds, so splitting a leg into more steps gives the same answer.
    const q = (m.headingPerRootM * deg) ** 2;
    const nPos = headPosVar + 2 * ds * headCov + ds * ds * headVar + (q * ds ** 3) / 3;
    const nCov = headCov + ds * headVar + (q * ds * ds) / 2;
    headVar += q * ds;
    headPosVar = nPos;
    headCov = nCov;
  }
  if (headVar > MAX_HEADING_VARIANCE_RAD2) {
    headCov *= Math.sqrt(MAX_HEADING_VARIANCE_RAD2 / headVar);
    headVar = MAX_HEADING_VARIANCE_RAD2;
  }
  const deadReckonedM = prev.deadReckonedM + ds;
  const sigma = gnssSigmaM;
  if (!(Number.isFinite(sigma) && sigma > 0)) {
    return { ...prev, odoVar, headPosVar, headCov, headVar, deadReckonedM, updatedAtMs: atMs };
  }
  // H observes position only; heading is corrected through its covariance.
  const r = sigma * sigma;
  const prior = Math.max(0, odoVar + headPosVar);
  const innov = prior + r;
  const keep = 1 - prior / innov;
  // The fix's correlated part is a floor on how good fixes make the estimate,
  // never a penalty for receiving one: bounded by the prior.
  const floor = Math.min((CORRELATED_FIX_ERROR_FRACTION * sigma) ** 2, prior);
  const shortfall = Math.max(0, floor - prior * keep);
  return {
    odoVar: odoVar * keep + shortfall,
    headPosVar: headPosVar * keep,
    headCov: headCov * keep,
    headVar: Math.max(0, headVar - (headCov * headCov) / innov),
    lastFixAtMs: atMs,
    deadReckonedM: 0,
    lastCorrectionM: (prior / innov) * Math.sqrt(innov),
    correctionAfterS: prev.lastFixAtMs === undefined ? undefined : Math.max(0, (atMs - prev.lastFixAtMs) / 1000),
    updatedAtMs: atMs,
  };
}

/** The twin's `summarizeLocalization`: sigma, source, the margin it eats, the grade. */
export function summarizeLocalization(s, platform, hasFix, nowMs) {
  const sigmaM = positionSigmaM(s);
  const sinceFixS = s.lastFixAtMs === undefined ? Infinity : Math.max(0, (nowMs - s.lastFixAtMs) / 1000);
  const marginM = NAV_MARGIN_M[platform];
  const marginRatio = sigmaM / marginM;
  const source = s.lastFixAtMs === undefined && !hasFix ? 'NONE' : sinceFixS <= FIX_FRESH_MS / 1000 ? 'FUSED' : 'DEAD_RECKONING';
  const grade = marginRatio >= MARGIN_RATIO_ERROR ? 'ERROR' : marginRatio >= MARGIN_RATIO_WARN || sinceFixS >= DEAD_RECKONING_WARN_SECONDS ? 'WARN' : 'OK';
  return {
    platform,
    sigmaM,
    headingSigmaDeg: (Math.sqrt(Math.max(0, s.headVar)) * 180) / Math.PI,
    source,
    deadReckonedM: s.deadReckonedM,
    sinceFixS,
    marginM,
    marginRatio,
    grade,
    // A correction is a pose jump only after the estimate went uncorrected;
    // a cold prior being pulled in is the estimate arriving.
    poseJumpM: s.correctionAfterS !== undefined && s.correctionAfterS * 1000 >= FIX_FRESH_MS ? s.lastCorrectionM : 0,
  };
}

/**
 * The operator's robot's filter over a session. Fixes arrive at 1 Hz, a GNSS
 * receiver's own rate -- the correlated floor makes the figure insensitive to
 * that, the odometry block is step-size invariant by construction.
 */
export class LocalizationTracker {
  constructor(platform = 'HUMANOID', { fixHz = 1 } = {}) {
    this.platform = platform;
    this.fixPeriodMs = 1000 / fixHz;
    this.state = null;
    this._nextFixMs = 0;
    this._hasFix = false;
    this.summary = null;
  }

  /**
   * @param {number} nowMs field clock
   * @param {number} distanceM ground covered since the last call
   * @param {number} slip 0..1
   * @param {() => number|null} fixSigma one-sigma of the fix here, null/Infinity for none
   */
  step(nowMs, distanceM, slip, fixSigma) {
    if (!this.state) this.state = createLocalization(nowMs);
    let sigma;
    if (nowMs >= this._nextFixMs) {
      this._nextFixMs = nowMs + this.fixPeriodMs;
      const s = fixSigma();
      this._hasFix = Number.isFinite(s) && s > 0;
      sigma = this._hasFix ? s : undefined;
    }
    this.state = stepLocalization(this.state, { platform: this.platform, distanceM, slip, gnssSigmaM: sigma }, nowMs);
    this.summary = summarizeLocalization(this.state, this.platform, this._hasFix, nowMs);
    return this.summary;
  }

  /** For the frame: [sigma cm, source code, grade code, seconds since fix (-1 never), dead-reckoned m x10]. */
  codes() {
    const s = this.summary;
    if (!s) return null;
    return [
      Math.min(99999, Math.round(s.sigmaM * 100)),
      SOURCE_CODES[s.source],
      GRADE_CODES[s.grade],
      Number.isFinite(s.sinceFixS) ? Math.round(s.sinceFixS) : -1,
      Math.round(s.deadReckonedM * 10),
    ];
  }
}
