import * as THREE from 'three';
import BAYS from './pangyo.bays.json';

/**
 * A real captured location used as the environment, instead of the procedural
 * hangar.
 *
 * The Pangyo scene is an authored office floor: ~147 units per metre, no
 * ceiling (it was modelled open-top for a cinematic camera), and densely
 * furnished. Dropping a factory into it therefore needs a unit conversion, a
 * way to clear the desks out of the bay footprints, and a way to walk the
 * partitioned floor without passing through the walls.
 *
 * The ceiling stays off. Looking up out of the building is the whole reason to
 * use a real location rather than build another box.
 */

export const PANGYO = {
  id: 'pangyo',
  kind: 'building',
  name: '판교 데이터 수집 FAB',
  en: 'PANGYO DATA COLLECTION FAB',
  // Baked by `npm run bake:site`. The source stays out of the repo so the bake
  // can be re-run with different budgets.
  url: '/site/pangyo.opt.glb',
  /** The bake already deleted the furniture standing in each bay. */
  preCleared: true,
  // Derived from a known prop: the Bambu Lab X1C in the scene is 53.4 units
  // across and 389 mm in reality.
  scale: 0.0072,
  floorY: -0.03,

  /**
   * Eight bays spread across the whole floor -- one per room or open area,
   * found by `tools/solve-bays.mjs` and not by eye.
   *
   * The earlier version built a dedicated lab room and put all eight in it.
   * That read cleanly but it was one room: you arrived, worked a row of
   * benches, and never saw the rest of the building. Spreading them turns the
   * exhibit into a walk -- 70 m of route through a real office -- which is
   * what a factory floor actually feels like.
   */
  stations: BAYS.stations,
  spawn: BAYS.spawn,
  spawnYaw: BAYS.spawnYaw,
  /** The whole floor slab. Where you may actually stand comes from `nav`. */
  bounds: { x0: BAYS.floor.x0, x1: BAYS.floor.x1, z0: BAYS.floor.z0, z1: BAYS.floor.z1 },
  /** Occupancy mask for movement: see `Site.walkable()`. */
  nav: BAYS.nav,
  /**
   * Floor guide line, one polyline per leg: spawn -> 01 -> ... -> 08.
   *
   * Solved on the walk mask, so it goes through the doorways rather than
   * through the walls. `src/world/Wayfinding.js` paints it.
   */
  legs: BAYS.legs,
  /** Footprint the bake clears under each bay. */
  bay: BAYS.bay,
  /**
   * The capture readout stands at the spawn, not on a wall.
   *
   * With the bays spread over the whole floor there is no wall that sees more
   * than one of them, so the board works as a lobby: you read the running
   * totals on your way in and on your way past.
   */
  board: BAYS.board,
  /**
   * Where the replay humanoid stands: at the mouth of the corridor under the
   * board, a step clear of the wall, facing the spawn. First thing you meet on
   * the way in, and on the aisle every leg of the walk comes back along. The
   * heading is derived from the spawn at boot, not stored.
   */
  replay: { x: -4.1, z: -1.35 },
};

export class Site {
  constructor(engine, spec, root) {
    this.engine = engine;
    this.spec = spec;
    this.root = root;
    this.colliders = [];
    this.hidden = [];
  }

  // `onProgress` is optional and forwarded straight to the loader: the baked
  // site is ~12 MB, which is a long silence on a headset coming in over a
  // relay, and the boot card has nothing else to report during it.
  static async load(engine, spec = PANGYO, onProgress) {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    // The baked asset requires EXT_meshopt_compression.
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(spec.url, onProgress);
    const root = gltf.scene;
    root.name = 'site_' + spec.id;
    root.scale.setScalar(spec.scale);
    root.updateMatrixWorld(true);

    const site = new Site(engine, spec, root);
    site.gltf = gltf;
    site.prepare();
    engine.scene.add(root);
    return site;
  }

  prepare() {
    const { spec } = this;
    let floor = null;
    let floorArea = 0;

    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false; // the office is backdrop; only our props cast
      o.receiveShadow = true;
      // The authored materials come from Blender with no maps and often a
      // mirror-flat roughness, which reads as plastic under our lighting.
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || !m.isMeshStandardMaterial) continue;
        if (m.roughness < 0.35) m.roughness = 0.35 + m.roughness * 0.5;
        m.envMapIntensity = 0.6;
      }
      const box = new THREE.Box3().setFromObject(o);
      const size = box.getSize(new THREE.Vector3());
      // the walking surface is the single biggest near-flat mesh at floor level
      if (size.y < 0.25 && box.max.y < 0.4 && size.x * size.z > floorArea) {
        floorArea = size.x * size.z;
        floor = o;
      }
      o.userData._box = box;
    });

    this.floor = floor;
    if (floor) this.colliders.push(floor);
  }

  /**
   * Can the operator stand here?
   *
   * The mask comes from the same occupancy solve that placed the bays, already
   * eroded by a body radius and flood-filled from the spawn, so anything walled
   * off reads as blocked. Cells outside the mask are blocked too -- that is the
   * edge of the building.
   */
  /** A building has one floor; the terrain site answers this per point. */
  groundY() {
    return this.spec.floorY ?? 0;
  }
  slopeAt() {
    return 0;
  }
  surfaceAt() {
    return 'floor';
  }

  walkable(x, z) {
    const n = this.spec.nav;
    if (!n) return true;
    const i = Math.floor((x - n.x0) / n.cell);
    const j = Math.floor((z - n.z0) / n.cell);
    if (i < 0 || j < 0 || i >= n.nx || j >= n.nz) return false;
    return n.rows[j][i] === '.';
  }

  /**
   * Move the office out of the way where the bays go -- and only there.
   *
   * Clearing one big rectangle would gut half the floor; clearing each bay's
   * own footprint reads as "desks pushed aside to install a workstation" and
   * leaves the rest of the office exactly as it was. Structure is never
   * touched, so walls and columns still bound the space.
   */
  clearZone() {
    // The bake removes these nodes outright, because join() later merges meshes
    // and there would be nothing individual left to hide.
    if (this.spec.preCleared) return 0;
    const f = this.spec.bayFootprint;
    const boxes = this.spec.stations.map((st) => {
      const s = Math.sin(st.rot);
      const c = Math.cos(st.rot);
      const b = new THREE.Box3();
      for (const lx of [-f.halfW, f.halfW]) {
        for (const lz of [f.back, f.front]) {
          b.expandByPoint(
            new THREE.Vector3(st.x + lx * c + lz * s, 0, st.z - lx * s + lz * c),
          );
        }
      }
      b.min.y = -1;
      b.max.y = 1.9;
      return b;
    });

    const c = new THREE.Vector3();
    this.root.traverse((o) => {
      if (!o.isMesh || o === this.floor) return;
      const box = o.userData._box;
      if (!box) return;
      // structure (walls, columns) reaches well above head height
      if (box.max.y > 1.9) return;
      box.getCenter(c);
      if (!boxes.some((b) => b.containsPoint(c))) return;
      o.visible = false;
      this.hidden.push(o);
    });
    return this.hidden.length;
  }

  restoreZone() {
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
  }

  get stats() {
    let meshes = 0;
    let tris = 0;
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    return { meshes, tris: Math.round(tris), hidden: this.hidden.length };
  }
}
