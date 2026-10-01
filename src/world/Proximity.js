/**
 * How close the operator's robot came to everything else that moves.
 *
 * A demonstration that walks into a vehicle's path is not a good
 * demonstration, and a policy imitating it learns to do the same. With moving
 * actors on the field (`Actors.js`) every frame can say how near the nearest
 * one was and how soon, at the current motions, the two would touch -- the
 * time-to-collision a collision-avoidance stack would act on -- so unsafe
 * stretches are labelled in the data rather than left for a reviewer to spot.
 *
 * Geometry: discs (a vehicle's is its half-diagonal), straight-line relative
 * motion. Clearance is the gap between the discs; TTC is the smaller root of
 * |p + v t| = R for closing motion, none when they are not closing.
 *
 * Levels (thresholds are this app's, sized to the actors' speeds -- a 3.5 m/s
 * vehicle needs room a walker does not):
 *   0 clear; 1 CAUTION (inside the caution distance, or TTC < 5 s);
 *   2 WARNING (inside warning distance, or TTC < 3 s);
 *   3 DANGER  (inside danger distance, or TTC < 1.5 s); 4 CONTACT.
 *
 * Pure module.
 */

export const OPERATOR_RADIUS_M = 0.35;
/** Disc radius and [caution, warning, danger] clearances, metres, per actor kind. */
export const PROXIMITY_RULES = {
  vehicle: { radius: 2.4, clear: [12, 6, 2.5] },
  quadruped: { radius: 0.45, clear: [4, 2, 0.8] },
  person: { radius: 0.35, clear: [3, 1.5, 0.6] },
};
export const TTC_LEVELS = [5, 3, 1.5];
export const LEVEL_NAMES = ['CLEAR', 'CAUTION', 'WARNING', 'DANGER', 'CONTACT'];
export const LEVEL_KO = ['이격 양호', '주의', '경고', '위험', '접촉'];

/** Time until two discs touch under straight-line relative motion, or null. */
export function timeToCollision(px, pz, vx, vz, R) {
  const a = vx * vx + vz * vz;
  const b = 2 * (px * vx + pz * vz);
  const c = px * px + pz * pz - R * R;
  if (c <= 0) return 0;
  if (a < 1e-9 || b >= 0) return null; // not closing
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null; // passes clear
  return (-b - Math.sqrt(disc)) / (2 * a);
}

/** One actor against the operator: clearance, TTC and the level they make. */
export function assess(kind, rel, relVel) {
  const rule = PROXIMITY_RULES[kind] || PROXIMITY_RULES.person;
  const R = rule.radius + OPERATOR_RADIUS_M;
  const dist = Math.hypot(rel[0], rel[1]);
  const clearance = dist - R;
  const ttc = timeToCollision(rel[0], rel[1], relVel[0], relVel[1], R);
  let level = 0;
  if (clearance <= 0) level = 4;
  else {
    for (let k = 0; k < 3; k++) {
      if (clearance < rule.clear[k] || (ttc != null && ttc < TTC_LEVELS[k])) level = k + 1;
    }
  }
  return { clearance, ttc, level };
}

/**
 * Folds samples into a per-frame reading and rising-edge events. CAUTION and
 * WARNING must hold for `holdS` before they are reported, so a single sample
 * at a boundary does not chatter; DANGER and CONTACT report immediately;
 * falling back is immediate.
 */
export class ProximityMonitor {
  constructor({ holdS = 0.4 } = {}) {
    this.holdS = holdS;
    this.prev = null;
    this.level = 0;
    this.reported = 0;
    this._pendingSince = null;
    this.nearest = null;
    this.peak = 0;
  }

  /**
   * @param {number} t seconds
   * @param {{x:number,z:number}} op operator position
   * @param {Array<{id:string, kind:string, x:number, z:number}>} actors
   */
  step(t, op, actors) {
    const events = [];
    const dt = this.prev ? t - this.prev.t : 0;
    const opV = this.prev && dt > 0 ? [(op.x - this.prev.op.x) / dt, (op.z - this.prev.op.z) / dt] : [0, 0];
    let best = null;
    for (const a of actors) {
      const pa = this.prev?.actors.get(a.id);
      const aV = pa && dt > 0 ? [(a.x - pa.x) / dt, (a.z - pa.z) / dt] : [0, 0];
      const r = assess(a.kind, [a.x - op.x, a.z - op.z], [aV[0] - opV[0], aV[1] - opV[1]]);
      if (!best || r.level > best.level || (r.level === best.level && r.clearance < best.clearance)) best = { ...r, id: a.id, kind: a.kind };
    }
    this.prev = { t, op: { x: op.x, z: op.z }, actors: new Map(actors.map((a) => [a.id, { x: a.x, z: a.z }])) };
    this.nearest = best;
    this.level = best ? best.level : 0;
    if (this.level > this.peak) this.peak = this.level;
    if (this.level > this.reported) {
      this._pendingSince ??= t;
      // DANGER and CONTACT are reported at once: a vehicle passing within a
      // couple of metres is over in a fraction of a second, and a near miss
      // swallowed by a debounce is the one record that must not be lost.
      if (t - this._pendingSince >= this.holdS || this.level >= 3) {
        this.reported = this.level;
        this._pendingSince = null;
        events.push({ kind: 'RISE', level: this.level, name: LEVEL_NAMES[this.level], ko: LEVEL_KO[this.level], actor: best.id, actor_kind: best.kind, clearance_m: Math.round(best.clearance * 100) / 100, ttc_s: best.ttc == null ? null : Math.round(best.ttc * 10) / 10 });
      }
    } else {
      this._pendingSince = null;
      // One encounter, one report per level: the reported level holds at its
      // peak until the actor is back out to CAUTION or clear, so a pass that
      // flickers between WARNING and DANGER is one DANGER, not five.
      if (this.level < this.reported && this.level <= 1) {
        if (this.reported >= 2) events.push({ kind: 'CLEARED', level: this.level, name: LEVEL_NAMES[this.level], actor: best?.id ?? null, peak: LEVEL_NAMES[this.reported] });
        this.reported = this.level;
      }
    }
    return events;
  }

  /** For the frame record: [level, nearest kind code, clearance cm, TTC x10 or -1]. */
  codes(kindCode) {
    const n = this.nearest;
    if (!n) return [0, -1, -1, -1];
    return [n.level, kindCode(n.kind), Math.max(0, Math.round(n.clearance * 100)), n.ttc == null ? -1 : Math.min(9999, Math.round(n.ttc * 10))];
  }
}
