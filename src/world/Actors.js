import * as THREE from 'three';
import { solvePath } from './Terrain.js';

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
 * They are not colliders: the operator can walk through them, and the record
 * says where they were (`frame.ac`).
 */

export const ACTOR_KINDS = {
  quadruped: { code: 0, ko: '순찰 사족로봇', cls: 18, speed: 1.2 },
  vehicle: { code: 1, ko: '지원 차량', cls: 17, speed: 3.5 },
  person: { code: 2, ko: '병력', cls: 16, speed: 1.3 },
};

const OLIVE = 0x4b5320;
const DARK = 0x2b2f26;

/** A polyline with cumulative length, sampled by distance. */
class Track {
  constructor(points, pingPong = false) {
    this.p = points.map(([x, z]) => [x, z]);
    this.cum = [0];
    for (let i = 1; i < this.p.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(this.p[i][0] - this.p[i - 1][0], this.p[i][1] - this.p[i - 1][1]));
    this.length = this.cum.at(-1) || 1;
    this.pingPong = pingPong;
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
    } else d = ((s % this.length) + this.length) % this.length;
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < d) i++;
    const a = this.p[i - 1];
    const b = this.p[i];
    const seg = Math.max(1e-6, this.cum[i] - this.cum[i - 1]);
    const t = Math.min(1, Math.max(0, (d - this.cum[i - 1]) / seg));
    const x = a[0] + (b[0] - a[0]) * t;
    const z = a[1] + (b[1] - a[1]) * t;
    const yaw = Math.atan2((b[0] - a[0]) * dir, (b[1] - a[1]) * dir);
    return { x, z, yaw };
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
  constructor(terrain, { soldiers = 3 } = {}) {
    this.terrain = terrain;
    this.root = new THREE.Group();
    this.root.name = 'field_actors';
    this.t = 0;
    this.actors = [];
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
    this.actors.push({ id, kind, K, obj, track, start, offset, x: 0, z: 0, yaw: 0 });
  }

  /** Advance field time and pose everyone for it. */
  update(dt) {
    this.t += dt;
    const T = this.terrain;
    for (const a of this.actors) {
      const s = a.start + this.t * a.K.speed;
      const p = a.track.at(s);
      let { x, z } = p;
      if (a.offset) {
        x += Math.cos(p.yaw) * a.offset;
        z -= Math.sin(p.yaw) * a.offset;
      }
      const y = T.groundY(x, z);
      a.obj.position.set(x, y, z);
      a.obj.rotation.set(0, p.yaw, 0);
      if (a.kind === 'vehicle') {
        // Pitch with the grade under the wheelbase.
        const fx = Math.sin(p.yaw) * 1.3;
        const fz = Math.cos(p.yaw) * 1.3;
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
      a.yaw = p.yaw;
    }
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
