import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mat, glow, M, makeLabel } from './materials.js';
import { PALETTE } from '../config.js';

/* ---------------------------------------------------------------- */
/* primitives                                                        */
/* ---------------------------------------------------------------- */

const _boxGeo = new THREE.BoxGeometry(1, 1, 1);
const _cylGeo = new THREE.CylinderGeometry(1, 1, 1, 20);
const _sphGeo = new THREE.SphereGeometry(1, 16, 12);

export function box(w, h, d, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(_boxGeo, material);
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  return m;
}
export function cyl(r, h, material, x = 0, y = 0, z = 0, rt = r) {
  const m = new THREE.Mesh(_cylGeo, material);
  m.scale.set(r, h, r);
  if (rt !== r) {
    m.geometry = new THREE.CylinderGeometry(rt / r, 1, 1, 20);
    m.scale.set(r, h, r);
  }
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  return m;
}
export function sph(r, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(_sphGeo, material);
  m.scale.setScalar(r);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
const _roundCache = new Map();

/**
 * A box with an actual chamfer.
 *
 * Perfectly sharp 90-degree edges are the loudest remaining CG tell on
 * hand-scale props: real machined and moulded parts always catch a highlight
 * along their edges. Used only for objects the operator gets close to --
 * structural boxes keep the shared, cheaper geometry.
 */
export function bbox(w, h, d, material, x = 0, y = 0, z = 0, r) {
  const rad = Math.min(r ?? Math.min(w, h, d) * 0.16, Math.min(w, h, d) * 0.42);
  const key = `${w.toFixed(4)}|${h.toFixed(4)}|${d.toFixed(4)}|${rad.toFixed(4)}`;
  let geo = _roundCache.get(key);
  if (!geo) {
    geo = new RoundedBoxGeometry(w, h, d, 2, rad);
    _roundCache.set(key, geo);
  }
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  return m;
}

export function anchor(name, x = 0, y = 0, z = 0, ry = 0) {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(x, y, z);
  o.rotation.y = ry;
  return o;
}
function group(name, ...kids) {
  const g = new THREE.Group();
  g.name = name;
  if (kids.length) g.add(...kids);
  g.userData.anchors = {};
  return g;
}

/* ---------------------------------------------------------------- */
/* optional GLB overrides                                            */
/* ---------------------------------------------------------------- */

const OVERRIDES = new Map();

/** Called by assets.js once a GLB from the manifest has loaded. */
export function registerModel(id, object3D) {
  OVERRIDES.set(id, object3D);
}

/**
 * Return a fresh instance of an authored model, or null to fall back to the
 * procedural builder. Empties named `anchor_x` and objects named `part_x` are
 * lifted into userData so task code binds to them exactly as before.
 */
function fromModel(id) {
  const src = OVERRIDES.get(id);
  if (!src) return null;
  const g = src.clone(true);
  g.name = id;
  const anchors = {};
  const parts = {};
  g.traverse((o) => {
    if (o.name.startsWith('anchor_')) anchors[o.name.slice(7)] = o;
    else if (o.name.startsWith('part_')) parts[o.name.slice(5)] = o;
  });
  // Collect the indexed / keyed conventions the task code expects.
  const slots = [];
  for (const [k, v] of Object.entries(anchors)) {
    const m = /^slot(\d+)$/.exec(k);
    if (m) slots[Number(m[1])] = v;
  }
  if (slots.length) anchors.slots = slots;

  const ports = {};
  for (const [k, v] of Object.entries(anchors)) {
    const m = /^port_(.+)$/.exec(k);
    if (m) ports[m[1]] = v;
  }
  if (Object.keys(ports).length) anchors.ports = ports;

  // ---- make a downloaded model behave like the procedural one it replaces --
  //
  // Task code assumes props sit with their base at the origin and that
  // anything you can put an object on exposes `userData.top` (a collider) and
  // `userData.surfaceY`. A model from an asset library knows nothing about
  // that, so both are derived from its bounds.
  const bounds = new THREE.Box3().setFromObject(g);
  if (isFinite(bounds.min.y) && Math.abs(bounds.min.y) > 1e-4) {
    for (const c of g.children) c.position.y -= bounds.min.y;
    bounds.translate(new THREE.Vector3(0, -bounds.min.y, 0));
  }

  if (parts.top) {
    g.userData.top = parts.top;
    g.userData.surfaceY = anchors.surface
      ? anchors.surface.position.y
      : new THREE.Box3().setFromObject(parts.top).max.y;
  } else if (anchors.surface) {
    g.userData.surfaceY = anchors.surface.position.y;
  } else {
    // Nothing authored: use the top of the model as the working surface and
    // give it an invisible collider so dropped objects rest on it.
    const size = bounds.getSize(new THREE.Vector3());
    const c = bounds.getCenter(new THREE.Vector3());
    const top = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(0.02, size.x), 0.01, Math.max(0.02, size.z)),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    top.position.set(c.x, bounds.max.y, c.z);
    top.visible = false;
    g.add(top);
    g.userData.top = top;
    g.userData.surfaceY = bounds.max.y;
  }
  g.userData.bounds = bounds;

  g.userData.anchors = anchors;
  g.userData.parts = parts;
  g.userData.fromGLB = true;
  return g;
}

/* ---------------------------------------------------------------- */
/* authored shells                                                   */
/* ---------------------------------------------------------------- */

/**
 * Scale an authored model to fit inside a box, keeping its proportions. The
 * model's base stays on y = 0 (fromModel put it there) and its bounds are
 * refreshed into `userData.bounds`.
 */
function fitBox(g, maxW = Infinity, maxH = Infinity, maxD = Infinity) {
  const b = new THREE.Box3().setFromObject(g);
  const s = b.getSize(new THREE.Vector3());
  const k = Math.min(maxW / (s.x || 1e-6), maxH / (s.y || 1e-6), maxD / (s.z || 1e-6));
  if (!isFinite(k) || k <= 0) return g;
  g.scale.multiplyScalar(k);
  g.userData.bounds = new THREE.Box3().setFromObject(g);
  return g;
}

/** Bounds of the bulkiest visible mesh in a model: the body, not its loose bits. */
function bodyBounds(model) {
  model.updateMatrixWorld(true);
  let best = null;
  let bestV = -1;
  const s = new THREE.Vector3();
  model.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    const b = new THREE.Box3().setFromObject(o);
    b.getSize(s);
    const v = s.x * s.y * s.z;
    if (v > bestV) {
      bestV = v;
      best = b;
    }
  });
  return best;
}

/**
 * Which way a library model faces. The hybrid builders below bolt their
 * interactive parts onto a model's *front* (+Z), and a photogrammetry scan
 * faces whichever way it was scanned. Yaw applied before the parts are placed.
 */
const SHELL_YAW = {
  radioShell: 0,
  meterShell: 0,
  cardBoard: 0,
  sensorHead: 0,
};

/**
 * A photographed object standing in for a plain one, sized to fit.
 *
 * Bay dressing and the shells of the hybrid props both come through here:
 * `null` when the model is not in the manifest, so every caller has a plain
 * fallback and an asset-free checkout still builds the whole hall.
 *
 * @param {string} id  manifest id
 * @param {number} [maxW] @param {number} [maxH] @param {number} [maxD]  metres
 */
export function authored(id, maxW, maxH, maxD) {
  const m = fromModel(id);
  if (!m) return null;
  if (SHELL_YAW[id]) m.rotation.y = SHELL_YAW[id];
  fitBox(m, maxW, maxH, maxD);
  m.userData.noDress = false;
  return m;
}

/** Whether a shell is available, for builders that size their fixtures to it. */
export function hasModel(id) {
  return OVERRIDES.has(id);
}

/* ---------------------------------------------------------------- */
/* furniture                                                         */
/* ---------------------------------------------------------------- */

/**
 * Scale an authored model into the footprint the task code assumes.
 *
 * A library model is whatever size its author made it, while the props that go
 * on top sit at hard-coded offsets -- so the furniture has to meet them
 * halfway. Height is capped as well as width: a shelf unit scaled to 1.65 m
 * wide came out 2.93 m tall and went straight through the ceiling.
 */
function fitSize(g, w, maxH = Infinity) {
  const b = new THREE.Box3().setFromObject(g);
  const cw = b.max.x - b.min.x;
  const ch = b.max.y - b.min.y;
  if (cw < 1e-4 || ch < 1e-4) return g;
  const k = Math.min(w / cw, maxH / ch);
  g.scale.multiplyScalar(k);
  const nb = new THREE.Box3().setFromObject(g);
  g.userData.surfaceY = nb.max.y;
  if (g.userData.top) {
    // The collider is a child of the scaled group, so its height is set in
    // the group's own units: `nb.max.y` is a world height, and writing it
    // straight into a local position put the desk's collider 5-6 cm above
    // the desk -- every object set down on it hovered by that much. The
    // 1 cm plate is placed with its *top face* on the surface, and its
    // footprint is left to scale with the furniture it belongs to.
    const top = g.userData.top;
    top.position.y = nb.max.y / (g.scale.y || 1) - 0.005;
    top.scale.set(1, 1, 1);
  }
  return g;
}

export function workbench(w = 2.0, d = 0.85, h = 0.92) {
  const _m = fromModel('workbench');
  if (_m) return fitSize(_m, w, h * 1.05);
  const g = group('workbench');
  const top = bbox(w, 0.055, d, mat(0x555c66, 0.5, 0.55), 0, h, 0, 0.008);
  g.add(top);
  g.add(box(w * 0.98, 0.05, d * 0.95, M.metalDark, 0, h - 0.06, 0));
  const legR = 0.045;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      g.add(box(legR * 2, h - 0.06, legR * 2, M.metalDark, sx * (w / 2 - 0.09), (h - 0.06) / 2, sz * (d / 2 - 0.09)));
    }
  }
  g.add(box(w * 0.9, 0.03, 0.03, M.metalDark, 0, 0.16, d / 2 - 0.09));
  g.add(box(w * 0.9, 0.03, 0.03, M.metalDark, 0, 0.16, -d / 2 + 0.09));
  // lower shelf
  g.add(box(w * 0.9, 0.03, d * 0.7, mat(0x3d444d, 0.8, 0.3), 0, 0.3, 0));
  g.userData.top = top;
  g.userData.surfaceY = h + 0.028;
  return g;
}

export function crate(w = 0.7, h = 0.5, d = 0.5, color = PALETTE.olive) {
  const _m = fromModel('crate');
  if (_m) return _m;
  const g = group('crate');
  const body = mat(color, 0.9, 0.03);
  g.add(bbox(w, h, d, body, 0, h / 2, 0, 0.014));
  const edge = mat(0x2b3128, 0.9, 0.1);
  for (const sy of [0.06, h - 0.06]) {
    g.add(box(w * 1.01, 0.035, d * 1.01, edge, 0, sy, 0));
  }
  g.add(box(w * 0.36, 0.028, d * 1.012, edge, 0, h * 0.5, 0));
  g.userData.top = box(w, 0.01, d, body, 0, h, 0);
  g.userData.top.visible = false;
  g.add(g.userData.top);
  g.userData.surfaceY = h;
  return g;
}

export function shelfUnit(w = 1.6, h = 2.1, d = 0.45) {
  const _m = fromModel('shelfUnit');
  if (_m) return fitSize(_m, w, h);
  const g = group('shelf');
  const f = M.metalDark;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      g.add(box(0.05, h, 0.05, f, sx * (w / 2 - 0.03), h / 2, sz * (d / 2 - 0.03)));
    }
  }
  for (let i = 0; i < 4; i++) {
    const y = 0.28 + i * ((h - 0.4) / 3);
    g.add(box(w, 0.035, d, mat(0x4a525c, 0.6, 0.5), 0, y, 0));
  }
  g.add(box(w, h, 0.02, mat(0x1d2229, 0.95, 0.1), 0, h / 2, -d / 2));
  return g;
}

export function lockerBank(units = 3) {
  const _m = fromModel('lockerBank');
  if (_m) return _m;
  const g = group('lockers');
  const w = 0.44;
  for (let i = 0; i < units; i++) {
    const x = (i - (units - 1) / 2) * (w + 0.015);
    g.add(box(w, 1.85, 0.44, mat(0x39424d, 0.75, 0.4), x, 0.925, 0));
    g.add(box(w * 0.9, 0.02, 0.02, M.metal, x, 1.0, 0.225));
    g.add(box(0.09, 0.09, 0.008, glow(0x39d98a, 0.5), x, 1.5, 0.226));
  }
  return g;
}

/* ---------------------------------------------------------------- */
/* TASK 01 -- tactical radio                                         */
/* ---------------------------------------------------------------- */

export function radio() {
  const _m = fromModel('radio');
  if (_m) return _m;
  const g = group('radio');
  const authoredShell = authored('radioShell', 0.52, 0.3, 0.38);
  if (authoredShell) return radioOnShell(g, authoredShell);
  const shell = mat(0x2f3a30, 0.82, 0.15);
  const W = 0.15,
    H = 0.3,
    D = 0.085;
  g.add(bbox(W, H, D, shell, 0, H / 2, 0, 0.009));

  // Everything the operator touches lives on the +Z face or the top, so the
  // whole sequence is reachable from one standing position.

  // speaker grille
  g.add(box(W * 0.62, 0.05, 0.006, mat(0x14180f, 0.95, 0.05), 0, H * 0.88, D / 2));
  for (let i = 0; i < 5; i++) {
    g.add(box(W * 0.56, 0.004, 0.008, mat(0x0a0d08, 0.95, 0.05), 0, H * 0.88 - 0.016 + i * 0.008, D / 2 + 0.001));
  }

  // display
  const disp = box(W * 0.7, 0.05, 0.006, glow(0x0d2a1c), 0, H * 0.72, D / 2 + 0.002);
  g.add(disp);
  const dispText = makeLabel('- - -', { width: 0.095, height: 0.03, color: '#39d98a', px: 128 });
  dispText.position.set(0, H * 0.72, D / 2 + 0.007);
  g.add(dispText);

  // link indicator lamp
  const lamp = sph(0.012, glow(0x2a2f36), 0.052, H * 0.6, D / 2 + 0.004);
  g.add(lamp);
  g.add(cyl(0.017, 0.004, M.metalDark, 0.052, H * 0.6, D / 2 + 0.001).rotateX(Math.PI / 2));

  // comms-check button
  const btn = cyl(0.018, 0.014, mat(0x8a2b2b, 0.5, 0.2), 0, H * 0.6, D / 2 + 0.006);
  btn.rotation.x = Math.PI / 2;
  g.add(btn);
  g.add(cyl(0.024, 0.005, M.metalDark, 0, H * 0.6, D / 2 + 0.001).rotateX(Math.PI / 2));
  const btnLbl = makeLabel('CHK', { width: 0.05, height: 0.016, color: '#8b9aab', px: 80 });
  btnLbl.position.set(0, H * 0.6 - 0.03, D / 2 + 0.002);
  g.add(btnLbl);

  // ---- battery bay: a recess in the lower front face -------------------
  const bayY = H * 0.25;
  const bayD = 0.026;
  g.add(box(0.112, 0.132, 0.004, mat(0x14180f, 0.95, 0.05), 0, bayY, D / 2 - bayD));
  for (const sx of [-1, 1]) {
    g.add(box(0.007, 0.14, bayD, mat(0x1a2018, 0.9, 0.2), sx * 0.0595, bayY, D / 2 - bayD / 2));
  }
  g.add(box(0.126, 0.007, bayD, mat(0x1a2018, 0.9, 0.2), 0, bayY - 0.0705, D / 2 - bayD / 2));
  g.add(box(0.126, 0.007, bayD, mat(0x1a2018, 0.9, 0.2), 0, bayY + 0.0705, D / 2 - bayD / 2));
  for (const sx of [-1, 1]) {
    g.add(box(0.013, 0.013, 0.004, mat(0xc9a227, 0.35, 0.9), sx * 0.03, bayY + 0.05, D / 2 - bayD + 0.003));
  }

  // ---- antenna port + power knob on the top deck ------------------------
  g.add(cyl(0.017, 0.024, M.metal, -0.045, H + 0.012, 0));
  g.add(cyl(0.012, 0.006, mat(0xc9a227, 0.3, 0.9), -0.045, H + 0.026, 0));

  const knob = group('knob');
  knob.add(cyl(0.025, 0.032, mat(0x22282a, 0.55, 0.5), 0, 0.016, 0));
  knob.add(box(0.008, 0.034, 0.022, mat(0xdfe7ef, 0.4, 0.2), 0, 0.018, 0.015));
  knob.add(cyl(0.029, 0.006, M.metalDark, 0, 0.003, 0));
  knob.position.set(0.045, H, 0);
  g.add(knob);
  for (let i = 0; i < 4; i++) {
    const a = (i / 3) * Math.PI * 0.9 - Math.PI * 0.45;
    g.add(box(0.004, 0.002, 0.008, glow(0x8b9aab), 0.045 + Math.sin(a) * 0.038, H + 0.001, Math.cos(a) * 0.038));
  }

  // PTT on the side
  g.add(box(0.008, 0.055, 0.032, mat(0x1a2018, 0.9, 0.1), W / 2, H * 0.55, 0));

  // battery slides in along +Z: origin sits at the bottom of the recess
  const aBattery = anchor('batteryBay', 0, bayY - 0.062, D / 2 - 0.016);
  const aAntenna = anchor('antennaPort', -0.045, H + 0.012, 0);
  g.add(aBattery, aAntenna);
  g.userData.anchors = { battery: aBattery, antenna: aAntenna };
  g.userData.parts = { knob, button: btn, lamp, display: dispText, displayPanel: disp };
  return g;
}

/**
 * The radio on a photographed housing.
 *
 * The scan supplies what no procedural builder can -- dented paint, a worn
 * handle, real knurling on its own dials. What the task needs from a radio is
 * a battery bay, an antenna port, a power knob, a CHK button, a link lamp
 * and a readout, and those are bolted on: a battery dock on the lower front
 * face, the port and knob on the top deck, the button, lamp and LCD on a
 * small panel at the right. Every anchor and part keeps the name the
 * procedural radio publishes, so `t01_radio.js` does not know the difference.
 */
function radioOnShell(g, shell) {
  g.add(shell);
  // The scan comes with its handset and key laid out beside the set; the
  // parts go on the set itself, so measure the largest piece, not the lot.
  const b = bodyBounds(shell) || shell.userData.bounds;
  const W = b.max.x - b.min.x;
  const H = b.max.y;
  const zf = b.max.z; // the face the operator works
  const zc = (b.min.z + b.max.z) / 2;

  // ---- battery dock, lower left of the front ------------------------
  const dockX = b.min.x + W * 0.27;
  const rail = mat(0x1e2420, 0.85, 0.25);
  const dock = new THREE.Group();
  dock.name = 'batteryDock';
  dock.add(box(0.124, 0.146, 0.006, mat(0x14180f, 0.95, 0.05), dockX, 0.083, zf + 0.003));
  for (const sx of [-1, 1]) dock.add(box(0.008, 0.146, 0.038, rail, dockX + sx * 0.06, 0.083, zf + 0.019));
  dock.add(box(0.128, 0.008, 0.038, rail, dockX, 0.014, zf + 0.019));
  for (const sx of [-1, 1]) {
    dock.add(box(0.013, 0.013, 0.004, mat(0xc9a227, 0.35, 0.9), dockX + sx * 0.03, 0.135, zf + 0.008));
  }
  const dockLbl = makeLabel('BATT', { width: 0.05, height: 0.016, color: '#8b9aab', px: 80 });
  dockLbl.position.set(dockX, 0.166, zf + 0.004);
  dock.add(dockLbl);
  g.add(dock);
  const aBattery = anchor('batteryBay', dockX, 0.018, zf + 0.019);

  // ---- control panel, right of the front ------------------------------
  const px = b.max.x - W * 0.24;
  g.add(box(0.11, 0.2, 0.006, mat(0x1a1f22, 0.8, 0.3), px, 0.15, zf + 0.003));
  const disp = box(0.095, 0.036, 0.004, glow(0x0d2a1c), px, 0.215, zf + 0.008);
  g.add(disp);
  const dispText = makeLabel('- - -', { width: 0.095, height: 0.03, color: '#39d98a', px: 128 });
  dispText.position.set(px, 0.215, zf + 0.011);
  g.add(dispText);

  const lamp = sph(0.011, glow(0x2a2f36), px + 0.03, 0.163, zf + 0.009);
  g.add(lamp);
  g.add(cyl(0.016, 0.004, M.metalDark, px + 0.03, 0.163, zf + 0.006).rotateX(Math.PI / 2));
  const lampLbl = makeLabel('LINK', { width: 0.04, height: 0.014, color: '#8b9aab', px: 64 });
  lampLbl.position.set(px + 0.03, 0.14, zf + 0.007);
  g.add(lampLbl);

  const btn = cyl(0.017, 0.014, mat(0x8a2b2b, 0.5, 0.2), px - 0.025, 0.163, zf + 0.012);
  btn.rotation.x = Math.PI / 2;
  g.add(btn);
  g.add(cyl(0.023, 0.005, M.metalDark, px - 0.025, 0.163, zf + 0.006).rotateX(Math.PI / 2));
  const btnLbl = makeLabel('CHK', { width: 0.04, height: 0.014, color: '#8b9aab', px: 64 });
  btnLbl.position.set(px - 0.025, 0.14, zf + 0.007);
  g.add(btnLbl);

  // ---- antenna port + power knob on the top deck ----------------------
  const ax = b.min.x + 0.07;
  g.add(cyl(0.02, 0.006, M.metalDark, ax, H + 0.003, zc));
  g.add(cyl(0.017, 0.024, M.metal, ax, H + 0.012, zc));
  g.add(cyl(0.012, 0.006, mat(0xc9a227, 0.3, 0.9), ax, H + 0.026, zc));
  const aAntenna = anchor('antennaPort', ax, H + 0.012, zc);

  const kx = b.max.x - 0.07;
  const knob = group('knob');
  knob.add(cyl(0.025, 0.032, mat(0x22282a, 0.55, 0.5), 0, 0.016, 0));
  knob.add(box(0.008, 0.034, 0.022, mat(0xdfe7ef, 0.4, 0.2), 0, 0.018, 0.015));
  knob.add(cyl(0.029, 0.006, M.metalDark, 0, 0.003, 0));
  knob.position.set(kx, H, zc);
  g.add(knob);
  g.add(cyl(0.04, 0.004, mat(0x1a1f22, 0.8, 0.3), kx, H + 0.002, zc));
  for (let i = 0; i < 4; i++) {
    const a = (i / 3) * Math.PI * 0.9 - Math.PI * 0.45;
    g.add(box(0.004, 0.002, 0.008, glow(0x8b9aab), kx + Math.sin(a) * 0.036, H + 0.005, zc + Math.cos(a) * 0.036));
  }
  const knobLbl = makeLabel('PWR', { width: 0.04, height: 0.014, color: '#8b9aab', px: 64 });
  knobLbl.rotation.x = -Math.PI / 2;
  knobLbl.position.set(kx, H + 0.006, zc + 0.05);
  g.add(knobLbl);

  g.add(aBattery, aAntenna);
  g.userData.anchors = { battery: aBattery, antenna: aAntenna };
  g.userData.parts = { knob, button: btn, lamp, display: dispText, displayPanel: disp };
  return g;
}

/** Angled bench cradle that holds a radio at a comfortable working height. */
export function radioCradle() {
  const _m = fromModel('radioCradle');
  if (_m) return _m;
  const g = group('cradle');
  // wide enough for whichever housing the radio has
  const W = hasModel('radioShell') ? 0.42 : 0.3;
  const D = hasModel('radioShell') ? 0.34 : 0.24;
  g.add(box(W, 0.03, D, M.metalDark, 0, 0.015, 0));
  g.add(box(W * 0.63, 0.12, 0.02, M.metalDark, 0, 0.075, -D * 0.42));
  for (const sx of [-1, 1]) g.add(box(0.015, 0.09, D * 0.58, M.metalDark, sx * (W / 2 - 0.06), 0.06, -0.02));
  g.add(box(W - 0.02, 0.012, D - 0.02, M.rubber, 0, 0.036, 0));
  return g;
}

export function radioBattery() {
  const _m = fromModel('radioBattery');
  if (_m) return _m;
  const g = group('battery');
  const W = 0.1,
    H = 0.12,
    D = 0.028;
  g.add(bbox(W, H, D, mat(0x23282c, 0.7, 0.3), 0, H / 2, 0, 0.006));
  g.add(box(W * 0.85, 0.02, D * 1.05, mat(0x39d98a, 0.5, 0.1), 0, H * 0.82, 0));
  for (const sx of [-1, 1]) {
    g.add(box(0.012, 0.012, 0.005, mat(0xc9a227, 0.3, 0.9), sx * 0.028, H - 0.014, D / 2 + 0.001));
  }
  const lbl = makeLabel('BB-2590', { width: 0.075, height: 0.02, color: '#dfe7ef', px: 96 });
  lbl.position.set(0, H * 0.45, D / 2 + 0.002);
  g.add(lbl);
  // grip ridges
  for (let i = 0; i < 3; i++) {
    g.add(box(W * 0.7, 0.005, 0.004, mat(0x14181b, 0.95, 0.1), 0, H * 0.2 + i * 0.012, D / 2 + 0.001));
  }
  return g;
}

export function antenna() {
  const _m = fromModel('antenna');
  if (_m) return _m;
  const g = group('antenna');
  g.add(cyl(0.014, 0.03, mat(0x2a2f34, 0.6, 0.6), 0, 0.015, 0));
  g.add(cyl(0.011, 0.012, mat(0xc9a227, 0.3, 0.9), 0, -0.006, 0));
  g.add(cyl(0.007, 0.26, mat(0x1a1d21, 0.9, 0.1), 0, 0.16, 0));
  g.add(cyl(0.005, 0.06, mat(0x39d98a, 0.6, 0.1), 0, 0.32, 0));
  // flex joint bands
  for (let i = 0; i < 4; i++) {
    g.add(cyl(0.009, 0.006, mat(0x3a4048, 0.6, 0.5), 0, 0.06 + i * 0.06, 0));
  }
  return g;
}

/* ---------------------------------------------------------------- */
/* TASK 02 -- medical resupply                                       */
/* ---------------------------------------------------------------- */

export function medCase() {
  const _m = fromModel('medCase');
  if (_m) return _m;
  const g = group('medcase');
  const W = 0.62,
    H = 0.16,
    D = 0.4;
  const shell = mat(0x2c3327, 0.85, 0.05);
  g.add(box(W, 0.02, D, shell, 0, 0.01, 0));
  for (const sx of [-1, 1]) g.add(box(0.02, H, D, shell, sx * (W / 2 - 0.01), H / 2, 0));
  for (const sz of [-1, 1]) g.add(box(W, H, 0.02, shell, 0, H / 2, sz * (D / 2 - 0.01)));
  // interior dividers -> 4 slots
  g.add(box(0.012, H * 0.7, D * 0.9, mat(0x1e2419, 0.9, 0.05), 0, H * 0.35, 0));
  g.add(box(W * 0.9, H * 0.7, 0.012, mat(0x1e2419, 0.9, 0.05), 0, H * 0.35, 0));
  // red cross on the open lid, laid flat behind the case
  const lid = box(W, 0.02, D, shell, 0, 0.01, -D - 0.02);
  g.add(lid);
  const cross = new THREE.Group();
  cross.add(box(0.19, 0.004, 0.06, glow(0xd94040), 0, 0.013, 0));
  cross.add(box(0.06, 0.004, 0.19, glow(0xd94040), 0, 0.013, 0));
  cross.position.set(0, 0, -D - 0.02);
  g.add(cross);

  const slots = [];
  const sx = [-1, 1];
  const sz = [-1, 1];
  let i = 0;
  for (const zz of sz) {
    for (const xx of sx) {
      const a = anchor(`slot${i}`, xx * W * 0.24, 0.055, zz * D * 0.24);
      g.add(a);
      slots.push(a);
      i++;
    }
  }
  g.userData.anchors = { slots };
  return g;
}

const MED_ITEMS = {
  bandage: { c: 0xdfe0d8, label: '압박붕대', en: 'PRESSURE BANDAGE' },
  tourniquet: { c: 0x1f2429, label: '지혈대', en: 'TOURNIQUET' },
  saline: { c: 0x9fd4e8, label: '수액백', en: 'IV SALINE' },
  gauze: { c: 0xe4dcc4, label: '거즈', en: 'HEMOSTATIC GAUZE' },
  splint: { c: 0x3a6ea8, label: '부목', en: 'SPLINT' },
  syringe: { c: 0xc8ccd2, label: '주사기', en: 'AUTOINJECTOR' },
};

export function medItem(kind) {
  const _m = fromModel('med_' + kind);
  if (_m) return _m;
  const spec = MED_ITEMS[kind] || MED_ITEMS.bandage;
  const g = group('med_' + kind);
  const body = mat(spec.c, 0.8, 0.03);
  if (kind === 'saline') {
    g.add(box(0.09, 0.14, 0.035, mat(spec.c, 0.35, 0.0, { transparent: true, opacity: 0.75 }), 0, 0.07, 0));
    g.add(cyl(0.012, 0.03, M.white, 0, 0.15, 0));
  } else if (kind === 'tourniquet') {
    g.add(box(0.11, 0.035, 0.075, body, 0, 0.018, 0));
    g.add(cyl(0.008, 0.13, mat(0x1a1d21, 0.9, 0.1), 0, 0.045, 0).rotateZ(Math.PI / 2));
    g.add(box(0.02, 0.02, 0.09, mat(0xffb547, 0.7, 0.05), 0.05, 0.045, 0));
  } else if (kind === 'syringe') {
    g.add(cyl(0.017, 0.12, body, 0, 0.06, 0));
    g.add(cyl(0.02, 0.014, mat(0xffb547, 0.6, 0.1), 0, 0.125, 0));
  } else if (kind === 'splint') {
    g.add(box(0.13, 0.02, 0.05, body, 0, 0.01, 0));
    g.add(box(0.125, 0.006, 0.045, mat(0xdfe0d8, 0.7, 0.2), 0, 0.023, 0));
  } else {
    g.add(cyl(0.042, 0.075, body, 0, 0.037, 0).rotateZ(Math.PI / 2));
    g.add(box(0.078, 0.012, 0.05, mat(0xd94040, 0.7, 0.02), 0, 0.037, 0));
  }
  const lbl = makeLabel(spec.label, { width: 0.1, height: 0.026, color: '#0b0e12', bg: '#c8ccd2', px: 96 });
  lbl.position.set(0, 0.002, 0.05);
  lbl.rotation.x = -Math.PI / 2;
  g.add(lbl);
  g.userData.spec = spec;
  return g;
}
export { MED_ITEMS };

export function litter() {
  const _m = fromModel('litter');
  if (_m) return _m;
  const g = group('litter');
  const pole = mat(0x2a2f34, 0.6, 0.6);
  for (const sx of [-1, 1]) g.add(cyl(0.02, 1.9, pole, sx * 0.28, 0.42, 0).rotateX(Math.PI / 2));
  g.add(box(0.56, 0.03, 1.75, mat(0x3d4736, 0.92, 0.02), 0, 0.42, 0));
  for (const sz of [-1, 1]) {
    for (const sx of [-1, 1]) {
      g.add(cyl(0.018, 0.42, pole, sx * 0.26, 0.21, sz * 0.72));
    }
  }
  // casualty silhouette
  g.add(box(0.34, 0.11, 1.2, mat(0x4a5240, 0.95, 0.0), 0, 0.49, -0.05));
  g.add(sph(0.085, mat(0x8a6f52, 0.9, 0.0), 0, 0.5, 0.68));
  return g;
}

/* ---------------------------------------------------------------- */
/* TASK 03 -- UGV battery swap                                       */
/* ---------------------------------------------------------------- */

export function ugv() {
  const _m = fromModel('ugv');
  if (_m) return _m;
  const g = group('ugv');
  const hull = mat(0x3a4232, 0.82, 0.15);
  g.add(bbox(0.86, 0.26, 1.12, hull, 0, 0.42, 0, 0.026));
  g.add(bbox(0.7, 0.1, 0.9, mat(0x2b3227, 0.85, 0.2), 0, 0.6, -0.02, 0.018));
  // tracks
  for (const sx of [-1, 1]) {
    const t = new THREE.Group();
    t.add(box(0.19, 0.3, 1.16, M.rubber, 0, 0.22, 0));
    for (let i = 0; i < 5; i++) {
      t.add(cyl(0.13, 0.21, mat(0x2a2f34, 0.7, 0.5), 0, 0.22, -0.46 + i * 0.23).rotateZ(Math.PI / 2));
    }
    for (let i = 0; i < 14; i++) {
      t.add(box(0.2, 0.015, 0.055, mat(0x121417, 0.95, 0.05), 0, 0.06, -0.55 + i * 0.085));
    }
    t.position.x = sx * 0.46;
    g.add(t);
  }
  // sensor head
  g.add(cyl(0.07, 0.12, M.metalDark, 0, 0.71, -0.3));
  g.add(box(0.2, 0.09, 0.07, mat(0x14181b, 0.7, 0.4), 0, 0.79, -0.3));
  g.add(box(0.16, 0.05, 0.008, glow(0x31c8ff, 0.85), 0, 0.79, -0.336));

  // battery bay on the top deck, lid on a latch
  const bayY = 0.55;
  const bay = anchor('bay', 0, bayY, 0.3);
  g.add(bay);
  const bayFloor = box(0.34, 0.02, 0.3, mat(0x14181b, 0.9, 0.1), 0, bayY - 0.02, 0.3);
  g.add(bayFloor);
  for (const sx of [-1, 1]) g.add(box(0.02, 0.14, 0.3, mat(0x222a1e, 0.9, 0.2), sx * 0.17, bayY + 0.05, 0.3));
  g.add(box(0.34, 0.14, 0.02, mat(0x222a1e, 0.9, 0.2), 0, bayY + 0.05, 0.16));
  for (const sx of [-1, 1]) {
    g.add(box(0.03, 0.012, 0.03, mat(0xc9a227, 0.3, 0.9), sx * 0.09, bayY - 0.005, 0.2));
  }

  // hinged lid + latch handle
  const lid = new THREE.Group();
  lid.add(box(0.38, 0.025, 0.34, hull, 0, 0, 0.17));
  lid.add(box(0.09, 0.045, 0.05, M.metal, 0, 0.03, 0.33));
  lid.position.set(0, bayY + 0.13, 0.13);
  g.add(lid);

  const status = box(0.1, 0.04, 0.008, glow(0xff5f6d), 0, 0.66, 0.561);
  g.add(status);

  g.userData.anchors = { bay };
  g.userData.parts = { lid, status, bayFloor };
  return g;
}

export function ugvBattery(charged = true) {
  const _m = fromModel(charged ? 'ugvBattery_charged' : 'ugvBattery_dead');
  if (_m) return _m;
  const g = group(charged ? 'battery_fresh' : 'battery_dead');
  const c = charged ? 0x2b3a2b : 0x3a2b2b;
  g.add(bbox(0.3, 0.12, 0.26, mat(c, 0.75, 0.2), 0, 0.06, 0, 0.012));
  g.add(box(0.26, 0.02, 0.22, mat(0x14181b, 0.9, 0.1), 0, 0.125, 0));
  // handle
  g.add(box(0.14, 0.018, 0.03, M.metal, 0, 0.145, 0));
  for (const sx of [-1, 1]) g.add(box(0.018, 0.04, 0.03, M.metal, sx * 0.065, 0.126, 0));
  // contacts
  for (const sx of [-1, 1]) g.add(box(0.03, 0.014, 0.03, mat(0xc9a227, 0.3, 0.9), sx * 0.09, 0.005, -0.1));
  // charge bar
  const bars = charged ? 4 : 1;
  for (let i = 0; i < 4; i++) {
    g.add(box(0.028, 0.012, 0.006, glow(i < bars ? (charged ? 0x39d98a : 0xff5f6d) : 0x2a2f36), -0.05 + i * 0.034, 0.08, 0.131));
  }
  const lbl = makeLabel(charged ? 'CHARGED' : 'DEPLETED', {
    width: 0.14,
    height: 0.03,
    color: charged ? '#39d98a' : '#ff5f6d',
    px: 96,
  });
  lbl.position.set(0, 0.045, 0.132);
  g.add(lbl);
  return g;
}

/* ---------------------------------------------------------------- */
/* TASK 04/05 -- gear items, bins, vest                              */
/* ---------------------------------------------------------------- */

const GEAR = {
  helmet: { label: '방탄헬멧', en: 'HELMET' },
  magazine: { label: '탄창', en: 'MAGAZINE' },
  canteen: { label: '수통', en: 'CANTEEN' },
  nvg: { label: '야시경', en: 'NVG' },
  ifak: { label: '개인구급낭', en: 'IFAK' },
  compass: { label: '나침반', en: 'COMPASS' },
  flashlight: { label: '손전등', en: 'FLASHLIGHT' },
  radioSet: { label: '무전기', en: 'RADIO' },
};

export function gearItem(kind, defective = false) {
  const spec = GEAR[kind] || GEAR.magazine;
  const _m = fromModel('gear_' + kind + (defective ? '_defect' : ''));
  if (_m) {
    // A baked model still has to carry what the inspection bay reads off it --
    // its spec and a way to flip the fault flag -- or t04 throws on the missing
    // `userData.spec.label` and takes the whole hall down with it.
    _m.userData.spec = { ...spec, kind, defective };
    _m.userData.setDefective = (v) => { _m.userData.spec.defective = !!v; };
    return _m;
  }
  const g = group('gear_' + kind);
  const olive = mat(0x4a5240, 0.88, 0.03);
  // A photographed item when the library has one; the fault marker and the
  // spec below are added either way, which is what the inspection bay reads.
  const shell = authored('gear_' + kind, 0.24, 0.22, 0.24);
  if (shell) g.add(shell);
  switch (shell ? '__authored' : kind) {
    case '__authored':
      break;
    case 'helmet': {
      const shell = new THREE.Mesh(
        new THREE.SphereGeometry(0.115, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
        olive,
      );
      shell.castShadow = true;
      shell.position.y = 0.05;
      g.add(shell);
      g.add(box(0.2, 0.012, 0.22, mat(0x2b3128, 0.9, 0.05), 0, 0.05, 0));
      g.add(box(0.05, 0.03, 0.012, M.metalDark, 0, 0.1, 0.11));
      break;
    }
    case 'magazine':
      g.add(bbox(0.032, 0.19, 0.075, mat(0x22272b, 0.8, 0.1), 0, 0.095, 0, 0.006));
      g.add(box(0.034, 0.02, 0.077, mat(0x14181b, 0.9, 0.1), 0, 0.195, 0));
      for (let i = 0; i < 5; i++) g.add(box(0.034, 0.004, 0.06, mat(0x3a4048, 0.7, 0.3), 0, 0.03 + i * 0.03, 0.039));
      break;
    case 'canteen':
      g.add(cyl(0.052, 0.17, olive, 0, 0.085, 0));
      g.add(cyl(0.02, 0.03, mat(0x1a1d21, 0.85, 0.05), 0, 0.18, 0));
      g.add(box(0.09, 0.09, 0.02, mat(0x3d4736, 0.92, 0.02), 0, 0.08, 0.05));
      break;
    case 'nvg':
      g.add(bbox(0.11, 0.06, 0.05, mat(0x2b3128, 0.8, 0.15), 0, 0.03, 0, 0.009));
      for (const sx of [-1, 1]) g.add(cyl(0.023, 0.085, mat(0x1a1d21, 0.6, 0.4), sx * 0.03, 0.03, 0.06).rotateX(Math.PI / 2));
      for (const sx of [-1, 1]) g.add(cyl(0.019, 0.006, glow(0x2fd07a, 0.7), sx * 0.03, 0.03, 0.104).rotateX(Math.PI / 2));
      break;
    case 'ifak':
      g.add(bbox(0.13, 0.09, 0.06, mat(0x3d4736, 0.92, 0.02), 0, 0.045, 0, 0.012));
      g.add(box(0.04, 0.008, 0.012, glow(0xd94040), 0, 0.062, 0.031));
      g.add(box(0.012, 0.008, 0.04, glow(0xd94040), 0, 0.062, 0.031));
      break;
    case 'compass':
      g.add(cyl(0.037, 0.018, mat(0x2b3128, 0.8, 0.2), 0, 0.009, 0));
      g.add(cyl(0.03, 0.004, glow(0xd8dee6, 0.9), 0, 0.019, 0));
      g.add(box(0.006, 0.002, 0.024, glow(0xd94040), 0, 0.022, 0.006));
      break;
    case 'flashlight':
      g.add(cyl(0.019, 0.13, mat(0x22272b, 0.7, 0.4), 0, 0.065, 0));
      g.add(cyl(0.026, 0.028, M.metalDark, 0, 0.14, 0));
      g.add(cyl(0.021, 0.005, glow(0xffe9b0, 0.9), 0, 0.153, 0));
      break;
    default:
      g.add(box(0.1, 0.17, 0.06, mat(0x2f3a30, 0.85, 0.1), 0, 0.085, 0));
      g.add(cyl(0.006, 0.14, mat(0x1a1d21, 0.9, 0.1), 0.035, 0.24, 0));
  }

  // The fault marker is always built and then shown or hidden, rather than
  // built only when needed: which items are defective is drawn fresh for every
  // run, and a task cannot re-model its props between attempts.
  const fault = new THREE.Group();
  fault.name = 'defect';
  const tape = box(0.12, 0.004, 0.02, glow(0xffb547), 0, 0.001, 0);
  tape.rotation.y = Math.PI / 4;
  fault.add(tape);
  const crack = box(0.006, 0.05, 0.002, glow(0xff5f6d), 0.03, 0.06, 0.04);
  crack.rotation.z = 0.5;
  fault.add(crack);
  fault.visible = defective;
  g.add(fault);

  g.userData.parts = { ...(g.userData.parts || {}), defect: fault };
  g.userData.spec = { ...spec, kind, defective };
  g.userData.setDefective = (v) => {
    fault.visible = !!v;
    g.userData.spec.defective = !!v;
  };
  return g;
}
export { GEAR };

export function bin(color, label, sub) {
  const g = group('bin');
  const W = 0.5,
    H = 0.3,
    D = 0.42;
  // A bin sitting on the floor puts its opening ~1.5 m below the eye, which is
  // outside arm's reach: you cannot drop anything in without crouching. Real
  // sorting stations stand them on a frame, and so does this one.
  const STAND = 0.44;
  const frame = mat(0x3a4048, 0.6, 0.5);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      g.add(box(0.035, STAND, 0.035, frame, sx * (W / 2 - 0.05), STAND / 2, sz * (D / 2 - 0.05)));
    }
  }
  g.add(box(W - 0.06, 0.025, D - 0.06, frame, 0, STAND - 0.012, 0));

  const body = mat(color, 0.85, 0.05);
  g.add(box(W, 0.02, D, body, 0, STAND + 0.01, 0));
  for (const sx of [-1, 1]) g.add(box(0.02, H, D, body, sx * (W / 2 - 0.01), STAND + H / 2, 0));
  for (const sz of [-1, 1]) g.add(box(W, H, 0.02, body, 0, STAND + H / 2, sz * (D / 2 - 0.01)));
  const lbl = makeLabel(label, {
    width: W * 0.85,
    height: 0.13,
    color: '#ffffff',
    sub,
    px: 200,
  });
  lbl.position.set(0, STAND + H * 0.6, D / 2 + 0.012);
  g.add(lbl);
  const a = anchor('drop', 0, STAND + H * 0.55, 0);
  g.add(a);
  g.userData.anchors = { drop: a };
  return g;
}

export function vestRig() {
  const _m = fromModel('vestRig');
  if (_m) return _m;
  const g = group('vest');
  const cloth = mat(0x4a5240, 0.93, 0.02);
  g.add(box(0.42, 0.5, 0.1, cloth, 0, 0.25, 0));
  g.add(box(0.46, 0.1, 0.12, mat(0x3d4736, 0.93, 0.02), 0, 0.44, 0));
  // MOLLE webbing
  for (let i = 0; i < 6; i++) {
    g.add(box(0.4, 0.008, 0.006, mat(0x3a4235, 0.95, 0.02), 0, 0.08 + i * 0.07, 0.052));
  }
  const slots = [];
  const pos = [
    [-0.12, 0.32],
    [0.12, 0.32],
    [-0.12, 0.16],
    [0.12, 0.16],
  ];
  pos.forEach(([x, y], i) => {
    g.add(box(0.15, 0.13, 0.02, mat(0x3d4736, 0.93, 0.02), x, y, 0.056));
    const a = anchor(`pouch${i}`, x, y, 0.1);
    g.add(a);
    slots.push(a);
  });
  // stand
  g.add(cyl(0.03, 0.55, M.metalDark, 0, -0.28, 0));
  g.add(cyl(0.2, 0.02, M.metalDark, 0, -0.55, 0));
  g.userData.anchors = { slots };
  return g;
}

/* ---------------------------------------------------------------- */
/* TASK 06 -- sensor mast & cabling                                  */
/* ---------------------------------------------------------------- */

const PORT_COLORS = { power: 0xd94040, data: 0x31c8ff, antenna: 0x39d98a, ground: 0xffb547 };

export function sensorMast() {
  const _m = fromModel('sensorMast');
  if (_m) return _m;
  const g = group('mast');
  g.add(cyl(0.28, 0.05, M.metalDark, 0, 0.025, 0));
  g.add(cyl(0.055, 1.25, mat(0x3a4232, 0.8, 0.3), 0, 0.62, 0));
  // The sensor head: a photographed camera on its bracket when the library
  // has one, a plain housing with two lenses otherwise.
  const cam = authored('sensorHead', 0.34, 0.34, 0.34);
  if (cam) {
    // The bracket is at the camera's rear and bottom: it sits on the pole cap
    // and the housing reaches forward over the patch panel.
    const hb = cam.userData.bounds;
    g.add(cyl(0.05, 0.05, M.metalDark, 0, 1.27, 0));
    cam.position.set(-(hb.min.x + hb.max.x) / 2, 1.295, -hb.min.z - 0.03);
    g.add(cam);
  } else {
    const head = box(0.34, 0.24, 0.22, mat(0x2b3227, 0.82, 0.2), 0, 1.36, 0);
    g.add(head);
    g.add(box(0.28, 0.1, 0.01, glow(0x14181b), 0, 1.42, 0.111));
    for (const sx of [-1, 1]) g.add(cyl(0.035, 0.06, mat(0x14181b, 0.5, 0.5), sx * 0.08, 1.42, 0.13).rotateX(Math.PI / 2));
  }

  // Patch panel with four keyed ports. Spacing has to clear the snap radius or
  // a plug will settle into the socket next door.
  const panel = box(0.44, 0.32, 0.03, mat(0x22272b, 0.75, 0.35), 0, 1.05, 0.055);
  g.add(panel);
  const ports = {};
  const order = ['power', 'data', 'antenna', 'ground'];
  order.forEach((k, i) => {
    const x = -0.15 + (i % 2) * 0.3;
    const y = 1.16 - Math.floor(i / 2) * 0.22;
    g.add(cyl(0.026, 0.02, mat(0x14181b, 0.8, 0.3), x, y, 0.075).rotateX(Math.PI / 2));
    g.add(cyl(0.019, 0.008, glow(PORT_COLORS[k], 0.8), x, y, 0.086).rotateX(Math.PI / 2));
    const a = anchor(`port_${k}`, x, y, 0.105);
    a.rotation.x = -Math.PI / 2;
    g.add(a);
    ports[k] = a;
  });
  const status = box(0.3, 0.03, 0.008, glow(0x2a2f36), 0, 0.94, 0.072);
  g.add(status);
  g.userData.anchors = { ports };
  g.userData.parts = { status };
  return g;
}

export function cablePlug(kind) {
  const _m = fromModel('cablePlug_' + kind);
  if (_m) return _m;
  const c = PORT_COLORS[kind] || 0x888888;
  const g = group('cable_' + kind);
  g.add(cyl(0.023, 0.05, mat(0x22272b, 0.7, 0.35), 0, 0.025, 0));
  g.add(cyl(0.018, 0.026, mat(c, 0.5, 0.3), 0, 0.062, 0));
  g.add(cyl(0.012, 0.02, mat(0xc9a227, 0.3, 0.9), 0, 0.083, 0));
  // strain relief + a short drooping cable
  g.add(cyl(0.016, 0.05, M.rubber, 0, -0.02, 0));
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.04, 0),
    new THREE.Vector3(0.04, -0.11, 0.05),
    new THREE.Vector3(0.02, -0.15, 0.16),
    new THREE.Vector3(-0.05, -0.16, 0.26),
  ]);
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.011, 6, false), mat(c, 0.85, 0.05));
  tube.castShadow = true;
  g.add(tube);
  g.userData.kind = kind;
  return g;
}
export { PORT_COLORS };

/* ---------------------------------------------------------------- */
/* TASK 07 -- field generator maintenance                            */
/* ---------------------------------------------------------------- */

export function genset() {
  const _m = fromModel('genset');
  if (_m) return _m;
  const g = group('genset');
  const hull = mat(0x4a5240, 0.85, 0.12);
  g.add(bbox(1.15, 0.72, 0.72, hull, 0, 0.5, 0, 0.024));
  g.add(box(1.2, 0.06, 0.76, mat(0x2b3128, 0.9, 0.15), 0, 0.87, 0));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) g.add(box(0.08, 0.14, 0.08, M.metalDark, sx * 0.5, 0.07, sz * 0.28));
  }
  // exhaust + vents
  g.add(cyl(0.05, 0.34, M.metalDark, -0.42, 1.05, -0.2));
  for (let i = 0; i < 7; i++) {
    g.add(box(0.012, 0.26, 0.62, mat(0x2b3128, 0.9, 0.2), -0.24 + i * 0.08, 0.5, -0.365));
  }
  // access panel mounts here; the panel itself is a separate removable part
  const panelAnchor = anchor('panelMount', 0, 0.5, 0.372);
  g.add(panelAnchor);
  const bolts = [];
  const bp = [
    [-0.19, 0.66],
    [0.19, 0.66],
    [-0.19, 0.34],
    [0.19, 0.34],
  ];
  bp.forEach(([x, y], i) => {
    const b = new THREE.Group();
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.022, 6), M.metal);
    head.rotation.x = Math.PI / 2;
    head.castShadow = true;
    b.add(head);
    b.add(cyl(0.008, 0.01, mat(0x14181b, 0.8, 0.4), 0, 0, 0.013).rotateX(Math.PI / 2));
    b.position.set(x, y, 0.395);
    b.name = 'bolt' + i;
    g.add(b);
    bolts.push(b);
  });
  // interior filter housing, revealed once the panel is removed
  const housing = anchor('filterBay', 0, 0.5, 0.24);
  g.add(housing);
  g.add(box(0.3, 0.3, 0.02, mat(0x14181b, 0.9, 0.1), 0, 0.5, 0.2));
  const gauge = box(0.18, 0.05, 0.008, glow(0xff5f6d), 0, 0.79, 0.36);
  g.add(gauge);
  const lbl = makeLabel('MEP-803A', { width: 0.3, height: 0.06, color: '#8b9aab', px: 128 });
  lbl.position.set(0, 0.79, -0.361);
  lbl.rotation.y = Math.PI;
  g.add(lbl);

  g.userData.anchors = { filterBay: housing, panelMount: panelAnchor };
  g.userData.parts = { bolts, gauge };
  return g;
}

export function accessPanel() {
  const _m = fromModel('accessPanel');
  if (_m) return _m;
  const g = group('panel');
  g.add(bbox(0.5, 0.42, 0.03, mat(0x3d4736, 0.8, 0.2), 0, 0, 0, 0.008));
  g.add(box(0.44, 0.36, 0.008, mat(0x2b3128, 0.85, 0.25), 0, 0, 0.02));
  for (const [x, y] of [[-0.19, 0.16], [0.19, 0.16], [-0.19, -0.16], [0.19, -0.16]]) {
    g.add(cyl(0.012, 0.036, mat(0x14181b, 0.8, 0.4), x, y, 0).rotateX(Math.PI / 2));
  }
  return g;
}

export function filterCartridge(clogged = false) {
  const _m = fromModel(clogged ? 'filter_clogged' : 'filter_new');
  if (_m) return _m;
  const g = group(clogged ? 'filter_clogged' : 'filter_new');
  const c = clogged ? 0x6b5a3a : 0xd8dee6;
  g.add(cyl(0.085, 0.2, mat(c, 0.9, 0.02), 0, 0.1, 0));
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    g.add(box(0.012, 0.19, 0.012, mat(c === 0xd8dee6 ? 0xc4cad2 : 0x5a4b30, 0.92, 0.02), Math.cos(a) * 0.082, 0.1, Math.sin(a) * 0.082));
  }
  g.add(cyl(0.09, 0.016, M.metalDark, 0, 0.2, 0));
  g.add(cyl(0.09, 0.016, M.metalDark, 0, 0.008, 0));
  const lbl = makeLabel(clogged ? 'CLOGGED' : 'NEW', {
    width: 0.11,
    height: 0.03,
    color: clogged ? '#ffb547' : '#39d98a',
    px: 96,
  });
  lbl.position.set(0, 0.1, 0.088);
  g.add(lbl);
  return g;
}

export function wrench() {
  const _m = fromModel('wrench');
  if (_m) return _m;
  const g = group('wrench');
  g.add(box(0.028, 0.24, 0.014, M.metal, 0, 0.12, 0));
  g.add(box(0.07, 0.05, 0.016, M.metal, 0, 0.245, 0));
  g.add(box(0.028, 0.028, 0.02, mat(0x14181b, 0.9, 0.1), 0, 0.245, 0));
  g.add(box(0.034, 0.1, 0.026, mat(0xd94040, 0.85, 0.05), 0, 0.05, 0));
  return g;
}

/* ---------------------------------------------------------------- */
/* TASK 08 -- fault isolation rack                                   */
/* ---------------------------------------------------------------- */

export function commsRack() {
  const _m = fromModel('commsRack');
  if (_m) return _m;
  const g = group('rack');
  const frame = mat(0x2b3227, 0.82, 0.25);
  g.add(bbox(0.9, 1.0, 0.5, frame, 0, 0.6, 0, 0.02));
  g.add(box(0.94, 0.05, 0.54, mat(0x22272b, 0.85, 0.3), 0, 1.13, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(box(0.07, 0.12, 0.07, M.metalDark, sx * 0.38, 0.06, sz * 0.19));
  g.add(box(0.8, 0.86, 0.02, mat(0x14181b, 0.9, 0.1), 0, 0.6, 0.25));

  const slots = [];
  for (let i = 0; i < 4; i++) {
    const y = 0.24 + i * 0.245;
    g.add(box(0.76, 0.015, 0.4, mat(0x22272b, 0.8, 0.3), 0, y - 0.1, 0.05));
    const a = anchor(`slot${i}`, 0, y, 0.16);
    g.add(a);
    slots.push(a);
  }
  const readout = box(0.7, 0.09, 0.008, glow(0x0d1a22), 0, 1.19, 0.1);
  readout.rotation.x = -0.35;
  g.add(readout);
  g.userData.anchors = { slots };
  g.userData.parts = { readout };
  return g;
}

export function lineCard(index, faulty = false) {
  const _m = fromModel(faulty ? 'lineCard_faulty' : 'lineCard');
  if (_m) return _m;
  const g = group('card' + index);
  // A real board on a sled when the library has one: tray, side rails and
  // the front bezel are sheet metal, the electronics are photographed.
  const board = authored('cardBoard', 0.6, 0.1, 0.26);
  if (board) {
    const sled = mat(0x3a4048, 0.6, 0.5);
    g.add(box(0.7, 0.012, 0.3, sled, 0, -0.069, 0));
    for (const sx of [-1, 1]) g.add(box(0.016, 0.07, 0.3, sled, sx * 0.342, -0.04, 0));
    const bb = board.userData.bounds;
    board.position.set(-(bb.min.x + bb.max.x) / 2, -0.063, -(bb.min.z + bb.max.z) / 2 - 0.02);
    g.add(board);
  } else {
    g.add(bbox(0.7, 0.15, 0.3, mat(0x2f3a30, 0.8, 0.2), 0, 0, 0, 0.01));
  }
  g.add(box(0.72, 0.13, 0.02, mat(0x22272b, 0.7, 0.35), 0, 0, 0.15));
  for (const sx of [-1, 1]) g.add(box(0.03, 0.09, 0.03, M.metal, sx * 0.31, 0, 0.17));
  // status LEDs -- the faulty card is the one showing red
  const leds = [];
  for (let i = 0; i < 3; i++) {
    const led = sph(0.011, glow(i === 0 ? 0x39d98a : 0x2a2f36), -0.18 + i * 0.03, 0.03, 0.162);
    leds.push(led);
    g.add(led);
  }
  const lbl = makeLabel(`LC-0${index + 1}`, { width: 0.16, height: 0.045, color: '#8b9aab', px: 96 });
  lbl.position.set(0.14, 0.0, 0.162);
  g.add(lbl);
  // Built once, shown per run -- which card has failed is drawn fresh every
  // attempt, so it cannot be baked into the geometry.
  const scorch = sph(0.03, mat(0x14100c, 0.98, 0.0), -0.02, 0.076, 0.02);
  // `sph` carries its radius in the mesh scale, so squashing the blob has to
  // multiply that scale, not replace it. Replacing it made a 3.2 m slab: it was
  // invisible, because only the faulty card ever showed one, but three.js
  // raycasts invisible meshes all the same -- so the card that happened to be
  // faulty silently swallowed every grab aimed at the rack behind it.
  scorch.scale.multiply(new THREE.Vector3(1.6, 0.12, 1.0));
  g.add(scorch);

  g.userData.parts = { ...(g.userData.parts || {}), leds, scorch };
  g.userData.spec = { index, faulty };
  g.userData.setFaulty = (v) => {
    const on = !!v;
    scorch.visible = on;
    leds[1].material = glow(on ? 0xff5f6d : 0x2a2f36);
    leds[0].material = glow(on ? 0x2a2f36 : 0x39d98a);
    g.userData.spec.faulty = on;
  };
  g.userData.setFaulty(faulty);
  return g;
}

export function testMeter() {
  const _m = fromModel('testMeter');
  if (_m) return _m;
  const g = group('meter');
  // A photographed bench multimeter with a digital readout fitted to its
  // face; the readout is the part every task writes to.
  const shell = authored('meterShell', 0.17, 0.22, 0.17);
  if (shell) {
    const b = shell.userData.bounds;
    shell.position.x = -(b.min.x + b.max.x) / 2;
    shell.position.z = -(b.min.z + b.max.z) / 2;
    g.add(shell);
    const zf = (b.max.z - b.min.z) / 2;
    const dy = b.max.y * 0.7;
    g.add(box(0.11, 0.045, 0.006, mat(0x1a1f22, 0.8, 0.3), 0, dy, zf + 0.002));
    g.add(box(0.1, 0.036, 0.004, glow(0x0d1a10), 0, dy, zf + 0.006));
    const t = makeLabel('0.00', { width: 0.1, height: 0.035, color: '#39d98a', px: 128 });
    t.position.set(0, dy, zf + 0.009);
    g.add(t);
    g.userData.parts = { display: t };
    return g;
  }
  g.add(bbox(0.14, 0.2, 0.05, mat(0xffb547, 0.8, 0.05), 0, 0.1, 0, 0.009));
  g.add(box(0.11, 0.06, 0.008, glow(0x0d1a10), 0, 0.155, 0.027));
  const t = makeLabel('0.00', { width: 0.1, height: 0.035, color: '#39d98a', px: 128 });
  t.position.set(0, 0.155, 0.033);
  g.add(t);
  for (let i = 0; i < 6; i++) {
    g.add(box(0.022, 0.014, 0.006, mat(0x22272b, 0.8, 0.2), -0.04 + (i % 3) * 0.04, 0.09 - Math.floor(i / 3) * 0.025, 0.027));
  }
  g.add(cyl(0.028, 0.012, mat(0x22272b, 0.6, 0.4), 0, 0.045, 0.027).rotateX(Math.PI / 2));
  g.userData.parts = { display: t };
  return g;
}

/* ---------------------------------------------------------------- */
/* shared fixtures                                                   */
/* ---------------------------------------------------------------- */

export function toolCart() {
  const _m = fromModel('toolCart');
  if (_m) return fitSize(_m, 0.82, 1.0);
  const g = group('cart');
  g.add(box(0.7, 0.04, 0.45, mat(0x555c66, 0.5, 0.6), 0, 0.85, 0));
  g.add(bbox(0.66, 0.5, 0.42, mat(0xd94040, 0.7, 0.15), 0, 0.58, 0, 0.016));
  for (let i = 0; i < 3; i++) {
    g.add(box(0.6, 0.02, 0.02, M.metal, 0, 0.42 + i * 0.14, 0.215));
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    g.add(cyl(0.055, 0.04, M.rubber, sx * 0.26, 0.055, sz * 0.16).rotateZ(Math.PI / 2));
  }
  g.add(box(0.02, 0.3, 0.02, M.metal, -0.34, 1.0, 0));
  g.add(box(0.02, 0.3, 0.02, M.metal, 0.34, 1.0, 0));
  g.add(box(0.7, 0.02, 0.02, M.metal, 0, 1.15, 0));
  g.userData.surfaceY = 0.87;
  g.userData.top = box(0.7, 0.01, 0.45, mat(0x555c66, 0.5, 0.6), 0, 0.87, 0);
  g.userData.top.visible = false;
  g.add(g.userData.top);
  return g;
}

/* ---------------------------------------------------------------- */
/* booth dressing -- authored models with a plain fallback           */
/* ---------------------------------------------------------------- */

/**
 * These exist only to be replaced. Each returns the library model when one is
 * listed in the manifest and a deliberately plain stand-in otherwise, so the
 * booth still reads correctly on an asset-free checkout.
 */
export function stool() {
  const m = fromModel('stool');
  if (m) return fitSize(m, 0.36, 0.62);
  const g = group('stool');
  g.add(cyl(0.16, 0.04, M.metalDark, 0, 0.44, 0));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    g.add(cyl(0.016, 0.44, M.metal, Math.cos(a) * 0.13, 0.22, Math.sin(a) * 0.13));
  }
  return g;
}

export function deskLamp() {
  const m = fromModel('deskLamp');
  if (m) return fitSize(m, 0.3, 0.5);
  const g = group('deskLamp');
  g.add(cyl(0.07, 0.02, M.metalDark, 0, 0.01, 0));
  g.add(cyl(0.012, 0.34, M.metal, 0, 0.17, 0));
  g.add(cyl(0.055, 0.06, M.metalDark, 0.05, 0.34, 0));
  return g;
}

export function fireExtinguisher() {
  const m = fromModel('fireExtinguisher');
  if (m) return fitSize(m, 0.2, 0.62);
  const g = group('fireExtinguisher');
  g.add(cyl(0.08, 0.42, mat(0xb2251f, 0.6, 0.2), 0, 0.21, 0));
  g.add(cyl(0.03, 0.08, M.metalDark, 0, 0.45, 0));
  return g;
}

export function plant() {
  const m = fromModel('plant');
  if (m) return fitSize(m, 0.55, 1.1);
  const g = group('plant');
  g.add(cyl(0.16, 0.28, mat(0x8a7a68, 0.9, 0.02), 0, 0.14, 0));
  g.add(sph(0.26, mat(0x3f6b3a, 0.95, 0.0), 0, 0.5, 0));
  return g;
}
