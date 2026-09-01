/**
 * Headless smoke test for the realism pass.
 *
 *   node dev/realism-smoke.mjs
 *
 * Every failure mode in `Realism.js` is silent and catastrophic: a material
 * with `vertexColors` over a geometry that has none renders pure black, and
 * `RoundedBoxGeometry` reports itself as a `BoxGeometry` carrying the
 * parameters of a unit cube -- so a second chamfer pass would quietly resize
 * every prop in the hall to one metre. None of that needs a GPU to catch.
 */

import * as THREE from 'three';

globalThis.document = {
  createElement: () => ({
    width: 0,
    height: 0,
    getContext: () => ({
      createRadialGradient: () => ({ addColorStop() {} }),
      fillRect() {},
      set fillStyle(_v) {},
    }),
  }),
};

const { chamferEdges, dressMaterials, tuneShadows, ContactShadows } = await import(
  '../src/world/Realism.js'
);

let failures = 0;
const check = (name, cond, msg = '') => {
  if (cond) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures++;
  console.error(`  FAIL ${name}${msg ? ': ' + msg : ''}`);
};

const size = (o) => {
  const b = new THREE.Box3().setFromObject(o);
  const v = new THREE.Vector3();
  b.getSize(v);
  return v;
};

/* ---- chamfer ---------------------------------------------------------- */

function boxScene() {
  const root = new THREE.Group();
  const plain = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.25, 0.3),
    new THREE.MeshStandardMaterial({ color: 0x888888 }),
  );
  plain.name = 'plain';
  const textured = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.25, 0.3),
    new THREE.MeshStandardMaterial({ map: new THREE.Texture() }),
  );
  textured.name = 'textured';
  const tiny = new THREE.Mesh(
    new THREE.BoxGeometry(0.004, 0.004, 0.004),
    new THREE.MeshStandardMaterial(),
  );
  tiny.name = 'tiny';
  const multi = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), [
    new THREE.MeshStandardMaterial(),
    new THREE.MeshStandardMaterial(),
  ]);
  multi.name = 'multi';
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.3), new THREE.MeshStandardMaterial());
  cyl.name = 'cyl';
  const optOut = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial());
  optOut.name = 'optOut';
  optOut.userData.noChamfer = true;
  root.add(plain, textured, tiny, multi, cyl, optOut);
  return root;
}

const scene = boxScene();
const before = Object.fromEntries(scene.children.map((c) => [c.name, size(c).toArray()]));
const n1 = await chamferEdges(scene);
check('chamfers untextured boxes only', n1 === 1, `chamfered ${n1}`);

const plain = scene.getObjectByName('plain');
const after = size(plain).toArray();
check(
  'keeps the prop the size it was',
  after.every((v, i) => Math.abs(v - before.plain[i]) < 1e-6),
  `${before.plain} -> ${after}`,
);
check('adds real geometry', plain.geometry.attributes.position.count > 8);
check('leaves textured boxes alone', scene.getObjectByName('textured').geometry.type === 'BoxGeometry' &&
  scene.getObjectByName('textured').geometry.attributes.position.count === 24);
check('skips opted-out meshes', scene.getObjectByName('optOut').geometry.attributes.position.count === 24);

// the one that would destroy the hall
const n2 = await chamferEdges(scene);
const twice = size(plain).toArray();
check('is idempotent', n2 === 0 && twice.every((v, i) => Math.abs(v - before.plain[i]) < 1e-6),
  `second pass chamfered ${n2}, size now ${twice}`);

/* ---- material dressing ------------------------------------------------ */

const dressScene = new THREE.Group();
const shared = new THREE.MeshStandardMaterial({ color: 0x778866, roughness: 0.6 });
const sharedRough = shared.roughness;
for (let i = 0; i < 8; i++) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 0.4), shared);
  m.position.set(i * 1.3, 0, (i % 3) * 0.7);
  dressScene.add(m);
}
// a dense mesh the grime pass must decline, and a skinned one it must not touch
const dense = new THREE.Mesh(new THREE.SphereGeometry(1, 160, 160), shared);
dense.name = 'dense';
dressScene.add(dense);
const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(0.3, 1.2, 0.3), shared);
skinned.name = 'skinned';
dressScene.add(skinned);
dressScene.updateMatrixWorld(true);

const touched = dressMaterials(dressScene);
check('dresses every standard material', touched === 10, `touched ${touched}`);
check('does not mutate the shared original', shared.roughness === sharedRough && !shared.vertexColors);

const variants = new Set();
dressScene.traverse((o) => o.isMesh && variants.add(o.material.uuid));
check('varies without exploding the material count', variants.size > 1 && variants.size <= 8,
  `${variants.size} variants for 10 meshes`);

let blackRisk = 0;
dressScene.traverse((o) => {
  if (o.isMesh && o.material.vertexColors && !o.geometry.attributes.color) blackRisk++;
});
check('never enables vertexColors without the attribute', blackRisk === 0, `${blackRisk} mesh(es) would render black`);
check('declines dense geometry', !dense.geometry.attributes.color);
check('leaves skinned meshes undeformed', !skinned.geometry.attributes.color);

const grimed = dressScene.children.find((c) => c.geometry.attributes.color);
const col = grimed.geometry.attributes.color;
check('darkens toward the base', col.getX(0) !== col.getX(col.count - 1) &&
  Math.min(...col.array) > 0.4 && Math.max(...col.array) <= 1.0001);

/* ---- shadow tuning ---------------------------------------------------- */

const lit = new THREE.Group();
const dir = new THREE.DirectionalLight();
dir.castShadow = true;
const off = new THREE.PointLight();
lit.add(dir, off);
const tuned = tuneShadows(lit, { size: 2048 });
check('tunes only casting lights', tuned === 1 && dir.shadow.mapSize.x === 2048 && dir.shadow.normalBias > 0);

/* ---- contact shadows --------------------------------------------------- */

const world = new THREE.Scene();
const cs = new ContactShadows(world, 16);
const props = [];
for (let i = 0; i < 5; i++) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshStandardMaterial());
  m.position.set(i * 0.8, 0.15, 0);
  world.add(m);
  props.push(m);
  cs.add(m);
}
const speck = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), new THREE.MeshStandardMaterial());
world.add(speck);
check('ignores specks', cs.add(speck) === false);
check('registered the props', cs.entries.length === 5);

world.updateMatrixWorld(true);
cs.update(0);
check('draws one blob per prop', cs.mesh.count === 5);
check('has a per-instance alpha attribute', !!cs.mesh.geometry.getAttribute('aAlpha'));

const m4 = new THREE.Matrix4();
cs.mesh.getMatrixAt(0, m4);
check('places blobs on the floor', m4.elements.every(Number.isFinite) && Math.abs(m4.elements[13]) < 0.02,
  `y=${m4.elements[13]}`);

// carried objects: the shadow stays down, shrinks away, and finally drops out
props[0].position.y = 0.6;
props[1].position.y = 3.0;
world.updateMatrixWorld(true);
cs.update(0);
check('fades a lifted prop', cs.mesh.count === 4 && cs.mesh.geometry.getAttribute('aAlpha').getX(0) < 0.9,
  `count=${cs.mesh.count}`);

props.forEach((p) => (p.visible = false));
cs.update(0);
check('drops hidden props', cs.mesh.count === 0);

console.log(failures ? `\n${failures} failure(s)` : '\nall realism smoke tests passed');
process.exit(failures ? 1 : 0);
