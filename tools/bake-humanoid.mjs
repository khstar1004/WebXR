#!/usr/bin/env node
/**
 * Turn the Unitree G1 URDF + 36 binary STLs into one articulated .glb.
 *
 * A URDF is a robotics description, not a graphics asset: 19 MB of unindexed
 * STL, Z-up, one file per link, no materials, and ~400k triangles of machining
 * detail meant for a CAD viewer. This bakes it into something a browser can
 * open in one request while keeping the only part that matters at runtime --
 * the joint tree. Every movable link stays its own glTF node, named after its
 * URDF link, with the joint's axis and limits carried in `extras`, so the app
 * can drive the robot by joint name instead of guessing at a rig.
 *
 * What it does, in order:
 *   - collapses `fixed` joints into their parent link (logo, sensors, covers);
 *     those never move, so they are draw calls with nothing to show for them
 *   - bakes each visual's origin into its vertices, leaving the node transform
 *     to mean exactly "the joint"
 *   - rotates the root from ROS (Z-up, X-forward) into glTF (Y-up, -Z-forward)
 *   - throws away STL's per-face normals before welding and regenerates them
 *     after decimation (see readSTL -- this is the whole ballgame)
 *   - welds, simplifies and meshopt-packs
 *
 *   npm run bake:humanoid
 */

import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, normals, prune, simplify, unweld, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import * as THREE from 'three';
import path from 'node:path';

const SRC = 'assets-src/humanoid';
const URDF = 'g1_29dof_with_hand_rev_1_0.urdf';
const OUT = 'public/humanoid';
const GLB = path.join(OUT, 'g1.glb');
// The figure is watched from 1.5-3 m and glanced at over your own shoulder, so
// the CAD detail is almost entirely wasted. The error budget is what actually
// governs this -- left at a CAD-like tolerance the simplifier refuses to touch
// anything and 380k triangles come out the other end unchanged.
const RATIO = 0.07;
const ERROR = 0.06; // fraction of each mesh's own extent

/* ------------------------------------------------------------------ */
/* URDF                                                                */
/* ------------------------------------------------------------------ */

const attr = (s, name) => {
  const m = s.match(new RegExp(`${name}="([^"]*)"`));
  return m ? m[1] : null;
};
const nums = (s, fallback) => (s ? s.trim().split(/\s+/).map(Number) : fallback);

/** URDF rpy is fixed-axis roll-pitch-yaw, i.e. Rz(y) * Ry(p) * Rx(r). */
function originMatrix(block) {
  const o = block?.match(/<origin[^>]*\/?>/)?.[0];
  const xyz = nums(o && attr(o, 'xyz'), [0, 0, 0]);
  const rpy = nums(o && attr(o, 'rpy'), [0, 0, 0]);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...xyz),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rpy[0], rpy[1], rpy[2], 'ZYX')),
    new THREE.Vector3(1, 1, 1),
  );
}

function parseURDF(text) {
  const links = new Map();
  for (const m of text.matchAll(/<link\s+name="([^"]+)"([\s\S]*?)<\/link>/g)) {
    const visuals = [];
    for (const v of m[2].matchAll(/<visual>([\s\S]*?)<\/visual>/g)) {
      const mesh = v[1].match(/<mesh[^>]*>/)?.[0];
      if (!mesh) continue;
      visuals.push({
        file: attr(mesh, 'filename'),
        scale: nums(attr(mesh, 'scale'), [1, 1, 1]),
        matrix: originMatrix(v[1]),
      });
    }
    links.set(m[1], { name: m[1], visuals, children: [] });
  }

  const joints = [];
  for (const m of text.matchAll(/<joint\s+name="([^"]+)"\s+type="([^"]+)"([\s\S]*?)<\/joint>/g)) {
    const body = m[3];
    const parent = attr(body.match(/<parent[^>]*>/)?.[0] || '', 'link');
    const child = attr(body.match(/<child[^>]*>/)?.[0] || '', 'link');
    const axisTag = body.match(/<axis[^>]*>/)?.[0];
    const lim = body.match(/<limit[^>]*>/)?.[0];
    joints.push({
      name: m[1],
      type: m[2],
      parent,
      child,
      matrix: originMatrix(body),
      axis: nums(axisTag && attr(axisTag, 'xyz'), [0, 0, 1]),
      limit: lim ? [Number(attr(lim, 'lower')), Number(attr(lim, 'upper'))] : null,
    });
  }
  return { links, joints };
}

/* ------------------------------------------------------------------ */
/* binary STL                                                          */
/* ------------------------------------------------------------------ */

function readSTL(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tris = dv.getUint32(80, true);
  if (84 + tris * 50 !== buf.byteLength) throw new Error('not a binary STL');
  // Normals are deliberately dropped. STL stores one per face, so welding
  // splits every vertex three ways and the mesh reaches the simplifier as 380k
  // disconnected triangles it cannot collapse a single edge of -- which is
  // exactly what happened the first time this ran. Welding on position alone
  // gives it a real surface; normals are regenerated at the end, flat, which is
  // what a machined part wants anyway.
  const position = new Float32Array(tris * 9);
  for (let t = 0; t < tris; t++) {
    const o = 84 + t * 50;
    for (let v = 0; v < 3; v++) {
      const i = (t * 3 + v) * 3;
      position[i] = dv.getFloat32(o + 12 + v * 12, true);
      position[i + 1] = dv.getFloat32(o + 16 + v * 12, true);
      position[i + 2] = dv.getFloat32(o + 20 + v * 12, true);
    }
  }
  return { position, tris };
}

/** Apply a 4x4 to a position stream, in place. */
function transform(geo, matrix) {
  const v = new THREE.Vector3();
  for (let i = 0; i < geo.position.length; i += 3) {
    v.set(geo.position[i], geo.position[i + 1], geo.position[i + 2]).applyMatrix4(matrix);
    geo.position[i] = v.x;
    geo.position[i + 1] = v.y;
    geo.position[i + 2] = v.z;
  }
  return geo;
}

const concat = (parts) => {
  const total = parts.reduce((n, p) => n + p.position.length, 0);
  const out = { position: new Float32Array(total), tris: 0 };
  let at = 0;
  for (const p of parts) {
    out.position.set(p.position, at);
    at += p.position.length;
    out.tris += p.tris;
  }
  return out;
};

/* ------------------------------------------------------------------ */
/* surfacing                                                           */
/* ------------------------------------------------------------------ */

// The G1 is a white shell over dark actuator housings, with black rubber
// hands. Splitting on link name gets that read for three materials rather than
// painting 36 identical white parts.
const SHELL = /pelvis|torso|head|logo|waist_support|contour/;
const RUBBER = /rubber_hand/;
function surfaceOf(link) {
  if (RUBBER.test(link)) return 'rubber';
  if (SHELL.test(link)) return 'shell';
  return 'actuator';
}

/* ------------------------------------------------------------------ */

const urdf = await readFile(path.join(SRC, URDF), 'utf8');
const { links, joints } = parseURDF(urdf);

// A fixed joint means the child never moves relative to its parent, so fold it
// in -- logo plates, sensor mounts and covers are draw calls with nothing to
// show for them. The head is the exception: it has to be hideable on its own,
// because in first person the camera sits inside it.
const KEEP_FIXED = new Set(['head_link']);
const byChild = new Map(joints.map((j) => [j.child, j]));
const owner = (link) => {
  let node = link;
  const chain = [];
  for (;;) {
    if (KEEP_FIXED.has(node)) return { root: node, chain };
    const j = byChild.get(node);
    if (!j || j.type !== 'fixed') return { root: node, chain };
    chain.unshift(j.matrix);
    node = j.parent;
  }
};

/** link -> {geo, surface} for every link that ends up drawing something. */
const baked = new Map();
let srcTris = 0;
for (const link of links.values()) {
  if (!link.visuals.length) continue;
  const { root, chain } = owner(link.name);
  const toRoot = new THREE.Matrix4();
  for (const m of chain) toRoot.multiply(m);

  for (const v of link.visuals) {
    const buf = await readFile(path.join(SRC, v.file));
    const geo = readSTL(buf);
    srcTris += geo.tris;
    const m = new THREE.Matrix4()
      .copy(toRoot)
      .multiply(v.matrix)
      .multiply(new THREE.Matrix4().makeScale(...v.scale));
    transform(geo, m);
    const key = `${root}|${surfaceOf(link.name)}`;
    if (!baked.has(key)) baked.set(key, { root, surface: surfaceOf(link.name), parts: [] });
    baked.get(key).parts.push(geo);
  }
}

/* ---- glTF ---------------------------------------------------------- */

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const doc = new Document();
doc.createBuffer();
const scene = doc.createScene('g1');

const mats = {
  shell: doc.createMaterial('g1_shell').setBaseColorFactor([0.82, 0.83, 0.85, 1]).setMetallicFactor(0.15).setRoughnessFactor(0.42),
  actuator: doc.createMaterial('g1_actuator').setBaseColorFactor([0.10, 0.11, 0.12, 1]).setMetallicFactor(0.55).setRoughnessFactor(0.38),
  rubber: doc.createMaterial('g1_rubber').setBaseColorFactor([0.06, 0.06, 0.07, 1]).setMetallicFactor(0.0).setRoughnessFactor(0.85),
};

const nodes = new Map();
const nodeFor = (name) => {
  if (!nodes.has(name)) nodes.set(name, doc.createNode(name));
  return nodes.get(name);
};

// One node per movable link (plus any fixed link we chose to keep),
// transform = the joint that places it.
for (const j of joints) {
  if (j.type === 'floating') continue;
  if (j.type === 'fixed' && !KEEP_FIXED.has(j.child)) continue;
  const n = nodeFor(j.child);
  const t = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  j.matrix.decompose(t, q, s);
  n.setTranslation(t.toArray()).setRotation(q.toArray());
  // What the app needs to drive it, travelling with the asset rather than
  // duplicated in a table that can silently drift out of date.
  n.setExtras({ joint: j.name, axis: j.axis, limit: j.limit, parent: j.parent });
}

// Parent links to each other, walking through any fixed joints in between.
for (const j of joints) {
  if (j.type === 'floating') continue;
  if (j.type === 'fixed' && !KEEP_FIXED.has(j.child)) continue;
  const { root } = owner(j.parent);
  const parentNode = nodes.has(root) ? nodes.get(root) : null;
  if (parentNode && parentNode !== nodes.get(j.child)) parentNode.addChild(nodes.get(j.child));
}

// pelvis is the base; anything not parented above hangs off it
const base = nodeFor('pelvis');
base.setExtras({ joint: 'base', axis: [0, 0, 1], limit: null, parent: null });
for (const [name, n] of nodes) {
  if (n === base) continue;
  if (!n.getParentNode || n.getParentNode() === null) {
    if (!base.listChildren().includes(n) && !isDescendant(base, n)) base.addChild(n);
  }
}
function isDescendant(root, n) {
  for (const c of root.listChildren()) if (c === n || isDescendant(c, n)) return true;
  return false;
}

// ROS is Z-up / X-forward; glTF is Y-up / -Z-forward.
const root = doc.createNode('g1_root');
const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)).premultiply(
  new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
);
root.setRotation(rot.toArray());
root.addChild(base);
scene.addChild(root);

for (const { root: link, surface, parts } of baked.values()) {
  const geo = concat(parts);
  const pos = doc
    .createAccessor()
    .setType('VEC3')
    .setArray(geo.position)
    .setBuffer(doc.getRoot().listBuffers()[0]);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', pos)
    .setMaterial(mats[surface]);
  const mesh = doc.createMesh(`${link}_${surface}`).addPrimitive(prim);
  nodeFor(link).setMesh(mesh);
}

await doc.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: RATIO, error: ERROR, lockBorder: false }),
  // Split the seams back apart so the generated normals come out flat. A
  // smooth-shaded G1 reads as melted plastic; faceted reads as machined.
  unweld(),
  normals({ overwrite: true }),
  // ...and weld once more, which now merges on (position, normal) and so keeps
  // every hard edge while giving the index buffer back. `quantize` is
  // deliberately absent: it re-parents each mesh under a node carrying the
  // dequantization transform, and those nodes sit exactly where the joint
  // drive expects to find nothing.
  weld(),
  dedup(),
  prune(),
);

let outTris = 0;
for (const mesh of doc.getRoot().listMeshes()) {
  for (const p of mesh.listPrimitives()) {
    const idx = p.getIndices();
    outTris += (idx ? idx.getCount() : p.getAttribute('POSITION').getCount()) / 3;
  }
}

doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
  method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
});

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

await mkdir(OUT, { recursive: true });
const glb = await io.writeBinary(doc);
await writeFile(GLB, glb);
await copyFile(path.join(SRC, 'LICENSE'), path.join(OUT, 'LICENSE-unitree_ros.txt'));

const movable = joints.filter((j) => j.type === 'revolute' || j.type === 'continuous').length;
console.info(
  `[humanoid] ${srcTris} -> ${Math.round(outTris)} triangles, ` +
    `${doc.getRoot().listMeshes().length} meshes, ${movable} joints, ` +
    `${(glb.length / 1e6).toFixed(2)} MB -> ${GLB}`,
);
