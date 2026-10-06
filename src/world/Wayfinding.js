import * as THREE from 'three';
import { makeLabel } from './materials.js';

/**
 * How you find the next station in a 40 m office.
 *
 * When all eight bays stood in one room this did not exist, and did not need
 * to: you could see the whole factory from the door. Spread across a
 * partitioned floor they are invisible to each other -- six of the eight are
 * behind a wall from any given spot -- so the exhibit needs to tell a visitor
 * where to go, in the world rather than in the HUD, because in VR there is no
 * HUD to read.
 *
 * Three pieces, each answering a different question:
 *
 *   ribbon  "which way now?"    a guide line painted on the floor, following
 *                               the walkable path the solver found, not a
 *                               straight line through the walls
 *   totem   "where is it?"      a lit number on a 3.4 m mast, above the
 *                               partitions and readable across the building
 *   ring    "have I done it?"   colour state, matching the bay's own lamp
 */

const IDLE = new THREE.Color(0x6b7783);
const NEXT = new THREE.Color(0x31c8ff);
const DONE = new THREE.Color(0x39d98a);

const RIBBON_W = 0.34;
const TOTEM_H = 3.4;

/** A chevron pointing along +U, tiled down the ribbon. */
function chevronTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 128, 128);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 15;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(38, 30);
  g.lineTo(88, 64);
  g.lineTo(38, 98);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 4;
  return t;
}

/**
 * A flat strip along a polyline, UVs running down its length.
 *
 * Drawn as one geometry per leg rather than per segment: a leg is up to twenty
 * points after simplification, and twenty draw calls of two triangles each is
 * the kind of thing that quietly costs more than everything it guides you to.
 */
export function ribbonGeometry(points, width, y, groundAt = null) {
  const half = width / 2;
  const pos = [];
  const uv = [];
  const idx = [];
  let run = 0;

  // On a hillside the strip has to follow the ground between the solver's
  // corners, or it cuts through every rise: resample at a metre.
  if (groundAt) {
    const dense = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
      for (let k = 1; k <= n; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    points = dense;
  }

  const n = points.length;
  for (let i = 0; i < n; i++) {
    const [x, z] = points[i];
    const yy = groundAt ? groundAt(x, z) + 0.05 : y;
    // The joint normal is the average of the two segment directions, which
    // keeps the strip a constant width round a corner instead of pinching.
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    if (i > 0) run += Math.hypot(x - points[i - 1][0], z - points[i - 1][1]);
    const u = run / width;
    pos.push(x - dz * half, yy, z + dx * half);
    pos.push(x + dz * half, yy, z - dx * half);
    uv.push(u, 0, u, 1);
    if (i < n - 1) {
      const k = i * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.userData.length = run;
  return g;
}

export class Wayfinding {
  /**
   * @param {THREE.Object3D} parent
   * @param {object} opts
   * @param {Array<Array<[number,number]>|null>} opts.legs solver output: leg i
   *   walks to station i (leg 0 starts at the spawn)
   * @param {Array<{x:number,z:number}>} opts.stations
   * @param {Array<object>} opts.tasks task specs, for titles and colours
   * @param {number} opts.floorY
   * @param {(x:number,z:number)=>number} [opts.groundAt] the terrain, if there is one
   */
  constructor(parent, { legs, stations, tasks, floorY = 0, groundAt = null }) {
    this.root = new THREE.Group();
    this.root.name = 'wayfinding';
    parent.add(this.root);

    this.tex = chevronTexture();
    this.legs = [];
    this.totems = [];
    this.target = 0;
    this._t = 0;

    const y = floorY + 0.012;

    (legs || []).forEach((pts, i) => {
      if (!pts || pts.length < 2) {
        this.legs.push(null);
        return;
      }
      const color = new THREE.Color(tasks[i]?.color || '#31c8ff');
      const mat = new THREE.MeshBasicMaterial({
        map: this.tex,
        color,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        toneMapped: false,
      });
      // Its own texture clone: each leg scrolls at its own phase, and they are
      // dimmed independently.
      mat.map = this.tex.clone();
      mat.map.needsUpdate = true;
      const mesh = new THREE.Mesh(ribbonGeometry(pts, RIBBON_W, y, groundAt), mat);
      mesh.name = 'guide_leg_' + i;
      mesh.renderOrder = 2;
      mesh.userData.isLabel = true; // never merge: the material animates
      this.root.add(mesh);
      this.legs.push(mesh);
    });

    stations.forEach((st, i) => {
      const spec = tasks[i];
      const g = new THREE.Group();
      // Off to the bay's back-left corner, not its centre -- the centre is
      // where the workbench stands, and a 3.4 m mast through the middle of the
      // bench is not the kind of landmark anyone wants.
      const c = Math.cos(st.rot || 0);
      const sn = Math.sin(st.rot || 0);
      const ox = -1.45;
      const oz = -1.05;
      const tx = st.x + ox * c + oz * sn;
      const tz = st.z - ox * sn + oz * c;
      g.position.set(tx, groundAt ? groundAt(tx, tz) : floorY, tz);
      g.name = 'totem_' + i;

      const mast = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.055, TOTEM_H, 8),
        new THREE.MeshStandardMaterial({ color: 0x2b3138, roughness: 0.55, metalness: 0.5 }),
      );
      mast.position.y = TOTEM_H / 2;
      mast.castShadow = true;
      g.add(mast);

      // The number is the thing you read from 20 m; the title is for when you
      // are close enough that it means something.
      // The bay's own number, the same one on its sign -- not its position in
      // the tour. Two different numbers for one station is worse than none.
      const no = String(spec?.index ?? i + 1).padStart(2, '0');
      const panel = makeLabel(no, {
        width: 0.62,
        height: 0.44,
        color: '#0b1015',
        bg: '#e8f2fa',
        sub: spec?.en || '',
        accent: spec?.color || '#31c8ff',
        px: 240,
      });
      panel.position.y = TOTEM_H - 0.34;
      const back = panel.clone();
      back.rotation.y = Math.PI;
      back.position.z = -0.008;
      g.add(panel, back);

      // A ring under the panel carries the state colour: visible from any angle,
      // unlike the panel, and cheap enough to leave on every bay.
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.17, 0.028, 6, 20),
        new THREE.MeshBasicMaterial({ color: IDLE, toneMapped: false }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = TOTEM_H - 0.74;
      g.add(ring);

      this.root.add(g);
      this.totems.push({ group: g, ring, panel, back });
    });

    this.setTarget(0);
  }

  /**
   * Which bay the visitor is being sent to.
   *
   * Only that leg is lit. Showing all eight at once was the first thing tried
   * and it reads as a subway map on the floor -- every direction looks equally
   * like the answer.
   */
  setTarget(i) {
    this.target = i;
    this.legs.forEach((leg, k) => {
      if (!leg) return;
      const active = k === i;
      leg.material.opacity = active ? 0.62 : 0.1;
      leg.visible = k <= i + 0.5; // legs beyond the target are not walked yet
    });
  }

  /** cleared / active / idle, mirroring the station's own lamp. */
  setState(i, state) {
    const t = this.totems[i];
    if (!t) return;
    t.ring.material.color.copy(
      state === 'cleared' ? DONE : state === 'active' ? NEXT : IDLE,
    );
  }

  update(dt) {
    this._t += dt;
    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i];
      if (!leg) continue;
      // Chevrons crawl toward the target at walking pace, so the line reads as
      // a direction rather than as decoration.
      leg.material.map.offset.x = -this._t * 0.35;
      if (i === this.target) {
        leg.material.opacity = 0.5 + Math.sin(this._t * 2.2) * 0.14;
      }
    }
    const t = this.totems[this.target];
    if (t) t.ring.scale.setScalar(1 + Math.sin(this._t * 3) * 0.06);
  }
}
