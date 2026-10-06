import * as THREE from 'three';
import { solvePath } from './Terrain.js';
import { closestApproach, requiredSeparationM, ACTOR_SEPARATION } from './Deconflict.js';

/**
 * Things that move on the 양평 field besides the operator.
 *
 * The Physical AI plan asks the twin for static *and dynamic* objects, and a
 * perception dataset off an empty training area teaches nothing about the one
 * thing a field robot must not hit. These are deliberately simple and fully
 * deterministic -- each actor's pose is a function of field time, so a sample
 * or a replay at time t sees the same scene:
 *
 *  - a patrol quadruped on the twin's own Go2 patrol route, trotting;
 *  - a utility vehicle shuttling the same road, pitching with its grade;
 *  - soldiers walking between the twin's named places on walk-mask paths.
 *
 * Procedural meshes (no third-party asset), tagged with their class for the
 * synthetic labels (`userData.actorClass`) and an id for the instance table.
 * They are not colliders for the operator, who can walk through them; the
 * record says where they were (`frame.ac`). Among themselves they keep apart
 * (`Deconflict.js`): every quarter second each looks six seconds ahead, and
 * the one without right of way (vehicle > soldier > patrol robot) holds and
 * steps three metres to its left until the way is clear. With that state the
 * scene is deterministic for a given tick sequence rather than a pure
 * function of time; replays read the recorded positions.
 */

export const ACTOR_KINDS = {
  // turnRate: rad/s the body turns at to face where it is going.
  quadruped: { code: 0, ko: '순찰 사족로봇', cls: 18, speed: 1.2, turnRate: 6 },
  vehicle: { code: 1, ko: '지원 차량', cls: 17, speed: 3.5, turnRate: 2.5 },
  person: { code: 2, ko: '병력', cls: 16, speed: 1.3, turnRate: 8 },
};
/** Stepping aside past this change of heading turns the body at its rate rather than at once. */
const SNAP_RAD = (46 * Math.PI) / 180;

const OLIVE = 0x4b5320;
/** How fast an actor steps sideways, m/s; the planner predicts with the same rate. */
const LATERAL_RATE_MPS = 1.5;
/** Hysteresis on right of way: hold at least this long, resume only with room to spare, switch side only for a clear gain. */
const MIN_HOLD_S = 2;
const RESUME_MARGIN_M = 0.75;
const SIDE_SWITCH_MARGIN_M = 0.5;
/** Backing away is slower than going ahead. */
const REVERSE_FRACTION = 0.6;
const DARK = 0x2b2f26;

/** A polyline with cumulative length, sampled by distance. */
class Track {
  constructor(points, pingPong = false, clampEnds = false) {
    this.p = points.map(([x, z]) => [x, z]);
    this.cum = [0];
    for (let i = 1; i < this.p.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(this.p[i][0] - this.p[i - 1][0], this.p[i][1] - this.p[i - 1][1]));
    this.length = this.cum.at(-1) || 1;
    this.pingPong = pingPong;
    this.clampEnds = clampEnds;
  }
  /** Position and heading at a travelled distance; loops or bounces. */
  at(s) {
    let d = s;
    let dir = 1;
    if (this.pingPong) {
      const period = 2 * this.length;
      d = ((s % period) + period) % period;
      if (d > this.length) {
        d = period - d;
        dir = -1;
      }
    } else if (this.clampEnds) d = Math.min(this.length, Math.max(0, s));
    else d = ((s % this.length) + this.length) % this.length;
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < d) i++;
    const a = this.p[i - 1];
    const b = this.p[i];
    const seg = Math.max(1e-6, this.cum[i] - this.cum[i - 1]);
    const t = Math.min(1, Math.max(0, (d - this.cum[i - 1]) / seg));
    const x = a[0] + (b[0] - a[0]) * t;
    const z = a[1] + (b[1] - a[1]) * t;
    const yaw = Math.atan2((b[0] - a[0]) * dir, (b[1] - a[1]) * dir);
    // "Right" follows the road, not the direction of travel -- a lane, or a
    // side to step aside to, must not swap across the road when an
    // out-and-back track turns round -- and it bends smoothly into the next
    // segment, or an offset lane leaps sideways at every sharp vertex.
    let tx = (b[0] - a[0]) / seg;
    let tz = (b[1] - a[1]) / seg;
    if (i < this.p.length - 1) {
      const c = this.p[i + 1];
      const nl = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
      const w = t * t * (3 - 2 * t);
      tx += ((c[0] - b[0]) / nl - tx) * w;
      tz += ((c[1] - b[1]) / nl - tz) * w;
      const n = Math.hypot(tx, tz) || 1;
      tx /= n;
      tz /= n;
    }
    return { x, z, yaw, rightX: tz, rightZ: -tx };
  }
}

function mesh(geo, color, name) {
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.15 }));
  m.castShadow = true;
  m.name = name;
  return m;
}

function buildQuadruped() {
  const g = new THREE.Group();
  const body = mesh(new THREE.BoxGeometry(0.32, 0.14, 0.62), 0x3d3f3a, 'q_body');
  body.position.y = 0.36;
  const head = mesh(new THREE.BoxGeometry(0.2, 0.1, 0.14), 0x222420, 'q_head');
  head.position.set(0, 0.4, 0.36);
  g.add(body, head);
  g.userData.legs = [];
  for (const [lx, lz] of [[0.14, 0.24], [-0.14, 0.24], [0.14, -0.24], [-0.14, -0.24]]) {
    const leg = new THREE.Group();
    leg.position.set(lx, 0.33, lz);
    const upper = mesh(new THREE.BoxGeometry(0.05, 0.33, 0.05), DARK, 'q_leg');
    upper.position.y = -0.165;
    leg.add(upper);
    g.add(leg);
    g.userData.legs.push(leg);
  }
  return g;
}

function buildVehicle() {
  const g = new THREE.Group();
  // Heading first, then pitch about the vehicle's own axle. In three's default
  // XYZ order the pitch turns about world x, which rolls a vehicle driving east.
  g.rotation.order = 'YXZ';
  const bed = mesh(new THREE.BoxGeometry(1.9, 0.9, 2.6), OLIVE, 'v_bed');
  bed.position.set(0, 1.05, -0.7);
  const cab = mesh(new THREE.BoxGeometry(1.9, 1.3, 1.5), OLIVE, 'v_cab');
  cab.position.set(0, 1.25, 1.35);
  const glass = mesh(new THREE.BoxGeometry(1.7, 0.5, 0.05), 0x1c2630, 'v_glass');
  glass.position.set(0, 1.55, 2.11);
  g.add(bed, cab, glass);
  g.userData.wheels = [];
  for (const [wx, wz] of [[0.95, 1.3], [-0.95, 1.3], [0.95, -1.2], [-0.95, -1.2]]) {
    const w = mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 14), 0x161616, 'v_wheel');
    w.rotation.z = Math.PI / 2;
    w.position.set(wx, 0.42, wz);
    g.add(w);
    g.userData.wheels.push(w);
  }
  return g;
}

function buildPerson(seed) {
  const g = new THREE.Group();
  const torso = mesh(new THREE.CapsuleGeometry(0.19, 0.55, 4, 8), OLIVE, 'p_torso');
  torso.position.y = 1.2;
  const head = mesh(new THREE.SphereGeometry(0.12, 12, 8), 0xc9a27e, 'p_head');
  head.position.y = 1.68;
  const helmet = mesh(new THREE.SphereGeometry(0.135, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0x3c4325, 'p_helmet');
  helmet.position.y = 1.7;
  g.add(torso, head, helmet);
  g.userData.limbs = [];
  for (const [x, y, len, kind] of [[0.1, 0.85, 0.85, 'leg'], [-0.1, 0.85, 0.85, 'leg'], [0.26, 1.45, 0.62, 'arm'], [-0.26, 1.45, 0.62, 'arm']]) {
    const j = new THREE.Group();
    j.position.set(x, y, 0);
    const limb = mesh(new THREE.CapsuleGeometry(kind === 'leg' ? 0.075 : 0.055, len - 0.15, 3, 6), kind === 'leg' ? 0x3a4024 : OLIVE, `p_${kind}`);
    limb.position.y = -len / 2;
    j.add(limb);
    g.add(j);
    g.userData.limbs.push({ j, kind, side: x > 0 ? 1 : -1 });
  }
  g.userData.phase = seed * 1.7;
  return g;
}

export class ActorSystem {
  /**
   * @param {import('./Terrain.js').TerrainSite} terrain
   * @param {{count?:number}} [opts] soldiers to place
   */
  constructor(terrain, { soldiers = 3, deconflict = true } = {}) {
    this.terrain = terrain;
    this.root = new THREE.Group();
    this.root.name = 'field_actors';
    this.t = 0;
    this.actors = [];
    this.deconflict = deconflict;
    this.lookaheadS = 8;
    this.planStepS = 0.25;
    this._planT = Infinity;
    this.events = [];
    const route = terrain.meta.routes?.[0]?.points || [];
    if (route.length > 1) {
      // Out and back: the patrol route is not a loop, and wrapping would jump
      // the robot from one end of the road to the other.
      const q = new Track(route, true);
      this._add('quadruped', 'PATROL-Q1', buildQuadruped(), q, 0);
      // The vehicle shuttles the same road the other way round, offset to the right.
      const v = new Track(route, true);
      this._add('vehicle', 'UTIL-V1', buildVehicle(), v, v.length * 0.6, 2.2);
    }
    const places = terrain.analysis?.places || [];
    const legs = [
      ['CAMP', 'MOTOR-POOL'],
      ['CAMP', 'CHECKPOINT-1'],
      ['MOTOR-POOL', 'CHECKPOINT-0'],
    ];
    for (let k = 0; k < Math.min(soldiers, legs.length); k++) {
      const [a, b] = legs[k].map((id) => places.find((p) => p.id === id));
      if (!a || !b) continue;
      const go = solvePath(terrain.mask, nearOpen(terrain, a), nearOpen(terrain, b));
      if (!go || go.length < 2) continue;
      const track = new Track(go, true);
      this._add('person', `SQD-${k + 1}`, buildPerson(k), track, track.length * (0.3 * k));
    }
    this.update(0);
  }

  _add(kind, id, obj, track, start, offset = 0) {
    const K = ACTOR_KINDS[kind];
    obj.name = `actor_${id}`;
    obj.userData.actorClass = K.cls;
    obj.userData.actorId = id;
    this.root.add(obj);
    this.actors.push({ id, kind, K, obj, track, start, offset, s: start, lat: 0, latTarget: 0, holding: false, heldSince: 0, x: 0, z: 0, yaw: track.at(start).yaw, walked: start, turning: false });
  }

  /** Where an actor is at track distance `s` with a lateral offset `lat` (+ right). */
  _pose(a, s, lat = a.lat) {
    const p = a.track.at(s);
    const off = a.offset + lat;
    return { x: p.x + p.rightX * off, z: p.z + p.rightZ * off, yaw: p.yaw };
  }

  /** The next `lookaheadS` of an actor, sampled every `planStepS`: moving on, or held where it is. */
  _predict(a, { hold = a.holding, lat = a.latTarget, reverse = !!a.reverse } = {}) {
    const out = [];
    const n = Math.round(this.lookaheadS / this.planStepS);
    const rate = reverse ? -REVERSE_FRACTION : 1;
    for (let k = 0; k <= n; k++) {
      let s = hold || a.down ? a.s : a.s + rate * k * this.planStepS * a.K.speed;
      if (a.mission) s = Math.min(s, a.track.length);
      // The side-step takes time; predicting it as instant made every hold
      // look safe two seconds before it was.
      const latK = a.lat + Math.sign(lat - a.lat) * Math.min(Math.abs(lat - a.lat), LATERAL_RATE_MPS * k * this.planStepS);
      const p = this._pose(a, s, latK);
      out.push([p.x, p.z]);
    }
    return out;
  }

  /**
   * Right of way. For every pair, the lower-ranked actor checks its own path
   * on (and the other's as it is about to be); a predicted loss of separation
   * holds it and steps it aside, a clear prediction lets it go.
   */
  _plan() {
    const rankOf = (a) => ACTOR_SEPARATION[a.kind].rank;
    // Who yields to whom: lower rank to higher; among equals, a fixed order by id.
    const outranks = (b, a) => rankOf(b) > rankOf(a) || (rankOf(b) === rankOf(a) && b.id < a.id);
    const byRank = [...this.actors].sort((p, q) => rankOf(q) - rankOf(p) || (p.id < q.id ? -1 : 1));
    const futures = new Map(this.actors.map((a) => [a.id, this._predict(a)]));
    // How an option fares: the worst margin (separation - required) to everyone with way over it.
    const margin = (a, above, path) => {
      let worst = { m: Infinity };
      for (const b of above) {
        // A responder closing on its casualty is the point, not a conflict.
        if (a.mission?.target === b.id || b.mission?.target === a.id) continue;
        const ca = closestApproach(path, futures.get(b.id));
        const req = requiredSeparationM(a.kind, b.kind);
        if (ca.separationM - req < worst.m) worst = { m: ca.separationM - req, b, sep: ca.separationM, req, inS: ca.t * this.planStepS };
      }
      return worst;
    };
    // An actor stopped for someone below it goes again once moving on keeps
    // room to every one of them.
    for (const b of this.actors) {
      if (!b.stoppedFor?.size || this.t - b.heldSince < MIN_HOLD_S) continue;
      const path = this._predict(b, { hold: false, lat: b.latTarget });
      const ok = [...b.stoppedFor].every((id) => {
        const a = this.actors.find((x) => x.id === id);
        return closestApproach(path, futures.get(id)).separationM - requiredSeparationM(b.kind, a.kind) >= RESUME_MARGIN_M;
      });
      if (ok) {
        b.stoppedFor.clear();
        b.holding = false;
        this.events.push({ kind: 'RESUME', actor: b.id, held_s: Math.round((this.t - b.heldSince) * 10) / 10 });
        futures.set(b.id, this._predict(b));
      }
    }
    for (const a of byRank) {
      // A casualty has no options; the others give way to where they lie.
      if (a.down) continue;
      const above = this.actors.filter((b) => b !== a && outranks(b, a));
      if (!above.length) continue;
      const goOn = margin(a, above, this._predict(a, { hold: false, lat: 0 }));
      const yielding = a.holding || a.latTarget !== 0 || !!a.reverse;
      // Someone with way over this actor has stopped for it: holding as well
      // would be a deadlock, so it must move -- on a shoulder, or back.
      const mustMove = above.some((b) => b.stoppedFor?.has(a.id));
      if (yielding && goOn.m >= 0) {
        // Back to the line only after a minimum hold and with room to spare.
        if (this.t - a.heldSince >= MIN_HOLD_S && goOn.m >= RESUME_MARGIN_M) {
          a.holding = false;
          a.reverse = false;
          a.latTarget = 0;
          this.events.push({ kind: 'RESUME', actor: a.id, held_s: Math.round((this.t - a.heldSince) * 10) / 10 });
        }
      } else if (goOn.m >= 0) {
        // clear: nothing to do
      } else {
        // Hold on one side or the other, or carry on through -- whichever keeps
        // the most room. "Left" is the actor's own left, and an oncoming
        // vehicle's right-hand line is on it, so the side is chosen, not fixed.
        // ...or keep going on the shoulder: on a single-lane dead end someone
        // has to pass, and holding both is a deadlock.
        const options = [
          { hold: true, lat: -3 },
          { hold: true, lat: 3 },
          { hold: false, lat: -3 },
          { hold: false, lat: 3 },
          { hold: false, lat: 0 },
          { hold: false, lat: -3, reverse: true },
          { hold: false, lat: 3, reverse: true },
        ]
          .filter((o) => !mustMove || !o.hold)
          .map((o) => ({ reverse: false, ...o, r: margin(a, above, this._predict(a, o)) }));
        let best = options.sort((p, q) => q.r.m - p.r.m)[0];
        // Already holding on one side: change only for a clear gain, or the
        // side flips back and forth while the actor is still stepping over.
        if (yielding) {
          const current = options.find((o) => o.hold === a.holding && o.lat === a.latTarget && o.reverse === !!a.reverse);
          if (current && best !== current && best.r.m < current.r.m + SIDE_SWITCH_MARGIN_M) best = current;
        }
        // When no way of giving way makes room -- the end of a dead-end road,
        // with the vehicle turning in it -- the one with right of way stops
        // as well. Two held bodies keep the room they have.
        if (best.r.m < 0 && best.r.b && !best.r.b.stoppedFor?.has(a.id)) {
          const b = best.r.b;
          b.stoppedFor ||= new Set();
          if (!b.holding) b.heldSince = this.t;
          b.stoppedFor.add(a.id);
          b.holding = true;
          futures.set(b.id, this._predict(b));
          this.events.push({ kind: 'STOP', actor: b.id, for: a.id, predicted_sep_m: Math.round(best.r.sep * 100) / 100, required_m: Math.round(best.r.req * 100) / 100 });
        }
        if (best.hold || best.lat !== 0 || best.reverse) {
          if (!yielding) {
            a.heldSince = this.t;
            this.events.push({ kind: 'YIELD', actor: a.id, to: goOn.b.id, how: best.hold ? 'hold' : best.reverse ? 'back' : 'pass', side: best.lat < 0 ? 'left' : 'right', predicted_sep_m: Math.round(goOn.sep * 100) / 100, required_m: Math.round(goOn.req * 100) / 100, in_s: Math.round(goOn.inS * 10) / 10 });
          }
          a.holding = best.hold;
          a.reverse = best.reverse;
          a.latTarget = best.lat;
        } else if (yielding) {
          a.holding = false;
          a.reverse = false;
          a.latTarget = 0;
          this.events.push({ kind: 'RESUME', actor: a.id, held_s: Math.round((this.t - a.heldSince) * 10) / 10 });
        }
      }
      futures.set(a.id, this._predict(a));
    }
  }

  /** Advance field time and pose everyone for it. Returns the deconfliction events of the tick. */
  update(dt) {
    this.t += dt;
    const T = this.terrain;
    if (this.deconflict) {
      this._planT += dt;
      if (this._planT >= this.planStepS) {
        this._planT = 0;
        this._plan();
      }
    }
    for (const a of this.actors) {
      // Where the body is going this tick: along the track (back along it
      // when backing up) plus the side-step, which goes at a walking pace.
      let along = a.holding || a.down ? 0 : (a.reverse ? -REVERSE_FRACTION : 1) * a.K.speed;
      // A responder stops at the end of its path rather than going round.
      if (a.mission && a.s + along * dt >= a.track.length) {
        along = Math.max(0, (a.track.length - a.s) / Math.max(dt, 1e-6));
        a.mission.arrived = true;
      }
      const dl = a.latTarget - a.lat;
      const side = a.down ? 0 : Math.sign(dl) * Math.min(Math.abs(dl), LATERAL_RATE_MPS * dt);
      // Where the body goes is unchanged by any of the heading below: the
      // planner predicts positions, and free-running actors stay a function
      // of field time.
      a.s += along * dt;
      a.lat += side;
      a.walked += Math.abs(along * dt) + Math.abs(side);
      const p = this._pose(a, a.s);
      const { x, z } = p;
      // The body faces the track's way, as it always did -- except while it
      // steps aside or back, when it faces where it actually goes (track
      // direction plus the side-step; facing forward while backing up)
      // instead of sliding sideways. Those turns, and the turn back once the
      // step is done, go at the body's rate; ordinary bends are taken as they
      // come. Heading from the track, not from the offset point's displacement:
      // the vehicle's lane, 2.2 m off a polyline, swings at every sharp vertex.
      let want = p.yaw;
      if (side !== 0 && dt > 0) {
        const tp = a.track.at(a.s);
        const vx = Math.sin(tp.yaw) * along + (tp.rightX * side) / dt;
        const vz = Math.cos(tp.yaw) * along + (tp.rightZ * side) / dt;
        want = Math.atan2(vx, vz) + (a.reverse && along ? Math.PI : 0);
      }
      const err = Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw));
      if (side !== 0 && Math.abs(err) > SNAP_RAD) a.turning = true;
      if (a.turning) {
        a.yaw += Math.sign(err) * Math.min(Math.abs(err), a.K.turnRate * dt);
        if (side === 0 && Math.abs(err) <= a.K.turnRate * dt) a.turning = false;
      } else a.yaw = want;
      const s = a.walked;
      const y = T.groundY(x, z);
      a.obj.position.set(x, y, z);
      a.obj.rotation.set(0, a.yaw, 0);
      if (a.down) {
        // On their back, feet where they stood. Yaw first, then lie down.
        a.order0 ??= a.obj.rotation.order;
        a.obj.rotation.set(-Math.PI / 2, a.yaw, 0, 'YXZ');
        a.obj.position.y = y + 0.16;
        a.x = x;
        a.z = z;
        continue;
      }
      if (a.order0) {
        a.obj.rotation.order = a.order0;
        a.order0 = null;
      }
      if (a.kind === 'vehicle') {
        // Pitch with the grade under the wheelbase.
        const fx = Math.sin(a.yaw) * 1.3;
        const fz = Math.cos(a.yaw) * 1.3;
        a.obj.rotation.x = -Math.atan2(T.groundY(x + fx, z + fz) - T.groundY(x - fx, z - fz), 2.6);
        for (const w of a.obj.userData.wheels) w.rotation.x = s / 0.42;
      } else if (a.kind === 'quadruped') {
        const ph = s * 9;
        a.obj.userData.legs.forEach((leg, i) => (leg.rotation.x = Math.sin(ph + (i === 0 || i === 3 ? 0 : Math.PI)) * 0.45));
      } else {
        const ph = s * 4.2 + a.obj.userData.phase;
        for (const { j, kind, side } of a.obj.userData.limbs) j.rotation.x = Math.sin(ph) * (kind === 'leg' ? 0.5 : 0.4) * side * (kind === 'arm' ? -1 : 1);
      }
      a.x = x;
      a.z = z;
    }
    const ev = this.events;
    this.events = [];
    return ev;
  }

  /* ---- casualty drill (`Casualty.js`) ------------------------------------- */

  get(id) {
    return this.actors.find((a) => a.id === id) || null;
  }

  /** Put a person down where they stand: a casualty. They lie still until released. */
  down(id) {
    const a = this.get(id);
    if (!a || a.kind !== 'person' || a.down) return false;
    a.down = true;
    a.holding = true;
    a.reverse = false;
    a.latTarget = a.lat;
    a.stoppedFor?.clear();
    return true;
  }

  /**
   * Send an actor off its round along `path` ([x, z], from where it stands),
   * to attend `target`; it stops at the end of the path. The pair is left out
   * of right of way: the responder is meant to close on the casualty.
   */
  dispatch(id, path, target) {
    const a = this.get(id);
    if (!a || a.down || path.length < 2) return false;
    a.home ??= { track: a.track, s: a.s, offset: a.offset, lat: a.lat };
    a.track = new Track(path, false, true);
    a.s = 0;
    a.offset = 0;
    a.lat = 0;
    a.latTarget = 0;
    a.holding = false;
    a.reverse = false;
    a.stoppedFor?.clear();
    a.mission = { target, arrived: false };
    return true;
  }

  /** Back to the round: a responder resumes where it left it, a casualty gets up. */
  release(id) {
    const a = this.get(id);
    if (!a) return false;
    if (a.home) {
      Object.assign(a, { track: a.home.track, s: a.home.s, offset: a.home.offset, lat: a.home.lat, latTarget: 0 });
      a.home = null;
    }
    a.mission = null;
    a.down = false;
    a.holding = false;
    return true;
  }

  /** For the frame record: [kind code, x, z, yaw] per actor. */
  snapshot() {
    return this.actors.map((a) => [a.K.code, Math.round(a.x * 100) / 100, Math.round(a.z * 100) / 100, Math.round(a.yaw * 1000) / 1000]);
  }

  /** The roster, for an episode header. */
  get roster() {
    return this.actors.map((a) => ({ id: a.id, kind: a.kind, ko: a.K.ko, code: a.K.code }));
  }
}

/** The nearest walkable point to a place's centre, so a path can start there. */
function nearOpen(terrain, p) {
  for (let r = 0; r < 20; r += 1) {
    for (let a = 0; a < 16; a++) {
      const x = p.x + Math.cos((a / 16) * Math.PI * 2) * r;
      const z = p.z + Math.sin((a / 16) * Math.PI * 2) * r;
      if (terrain.mask.walkable(x, z)) return { x, z };
    }
  }
  return { x: p.x, z: p.z };
}
