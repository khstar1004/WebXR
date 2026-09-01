import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Collapse a bay's inert decoration into one mesh per material.
 *
 * A station is mostly scenery -- sign frames, pedestal legs, pylons, bench
 * frames -- and every one of those was its own draw call. Merging them is worth
 * roughly a 3x reduction across eight bays, which is the difference between
 * "fine on a desktop" and "runs on a headset".
 *
 * The hard part is knowing what is *not* scenery. Rather than guess, everything
 * the game can touch is collected explicitly and left alone:
 *
 *   - anything registered as a grabbable, knob, button or latch (and its
 *     descendants -- a knob is a group of parts)
 *   - anything registered as a collider, because dropped objects raycast it
 *   - anything a prop exposed through `userData.parts` (lamps, lids, displays,
 *     bolts: task code swaps their materials and moves them)
 *   - labels and any non-MeshStandardMaterial, since those carry unique canvas
 *     textures or get their material replaced at runtime
 */
export function collectProtected(world, extra = []) {
  const keep = new Set();
  const mark = (o) => o && o.traverse((c) => keep.add(c));

  for (const g of world.grabbables) mark(g.object);
  for (const k of world.knobs) mark(k.object);
  for (const b of world.buttons) mark(b.object);
  for (const l of world.latches) mark(l.object);
  for (const c of world.colliders) mark(c);
  for (const o of extra) mark(o);
  return keep;
}

/** Mark every object a prop published through `userData.parts` / `anchors`. */
export function collectExposed(root) {
  const out = [];
  root.traverse((o) => {
    const parts = o.userData?.parts;
    if (!parts) return;
    for (const v of Object.values(parts)) {
      if (Array.isArray(v)) out.push(...v);
      else if (v?.isObject3D) out.push(v);
    }
  });
  return out;
}

/**
 * @param {THREE.Object3D} root   subtree to compact (one station)
 * @param {Set<THREE.Object3D>} keep  objects that must survive untouched
 * @param {Set<THREE.Object3D>} [stopAt]  subtrees to not descend into at all
 * @returns {{before:number, after:number}}
 */
export function mergeStatics(root, keep, stopAt = null) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();

  /** @type {Map<THREE.Material, {geos: THREE.BufferGeometry[], meshes: THREE.Mesh[]}>} */
  const groups = new Map();
  let before = 0;

  // Hand-rolled walk rather than traverse(): a merge must be able to stop at a
  // subtree boundary. Pulling a bay's task props up into the bay group would
  // silently defeat the distance culling that hides them.
  const walk = (o, fn) => {
    if (stopAt?.has(o)) return;
    fn(o);
    for (const c of o.children) walk(c, fn);
  };

  walk(root, (o) => {
    if (!o.isMesh) return;
    before++;
    if (keep.has(o)) return;
    if (o.isInstancedMesh || o.isSkinnedMesh) return;
    if (o.userData?.isLabel) return;
    if (Array.isArray(o.material) || !o.material?.isMeshStandardMaterial) return;
    if (!o.geometry?.attributes?.position) return;
    // a mesh with children carries a transform others depend on
    if (o.children.length) return;

    const entry = groups.get(o.material) || { geos: [], meshes: [] };
    const g = o.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    // merging needs a consistent attribute set
    for (const name of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const n = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    }
    entry.geos.push(g);
    entry.meshes.push(o);
    groups.set(o.material, entry);
  });

  let after = before;
  for (const [material, { geos, meshes }] of groups) {
    if (geos.length < 2) {
      geos.forEach((g) => g.dispose());
      continue;
    }
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;

    const mesh = new THREE.Mesh(merged, material);
    mesh.name = 'merged_static';
    mesh.castShadow = meshes.some((m) => m.castShadow);
    mesh.receiveShadow = true;
    root.add(mesh);
    for (const m of meshes) m.removeFromParent();
    after -= meshes.length - 1;
  }
  return { before, after };
}
