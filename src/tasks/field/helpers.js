import * as THREE from 'three';
import * as P from '../../world/props.js';
import { makeLabel, glow, M, mat } from '../../world/materials.js';

/**
 * What a field task builds with that a bench task never needed.
 *
 * The indoor tasks happen within arm's reach of one bench. The field ones
 * happen across ground: walk to there, crouch behind that, carry this up the
 * slope. So the vocabulary here is about places -- a gate to reach, a cover
 * to get behind, a drop point on a hillside -- and every one of them sits on
 * the measured ground rather than at y = 0.
 *
 * Positions are given in the station's frame (metres, +Z toward the
 * operator, like every bay), and converted to the world with the ground
 * height read off the site. A gate 18 m out on a 6° slope lands on the slope.
 */

const _p = new THREE.Vector3();
const _w = new THREE.Vector3();

/** Station-local (x, z) -> world position on the ground. */
export function worldAt(ctx, lx, lz, lift = 0) {
  const st = ctx.station;
  const c = Math.cos(st.rot);
  const s = Math.sin(st.rot);
  const x = st.position.x + lx * c + lz * s;
  const z = st.position.z - lx * s + lz * c;
  return new THREE.Vector3(x, ctx.api.groundY(x, z) + lift, z);
}

/** World -> station-local (x, z). */
export function localAt(ctx, wx, wz) {
  const st = ctx.station;
  const c = Math.cos(st.rot);
  const s = Math.sin(st.rot);
  const dx = wx - st.position.x;
  const dz = wz - st.position.z;
  return [dx * c - dz * s, dx * s + dz * c];
}

/**
 * A place to reach: a ring on the ground and a numbered flag on a pole,
 * readable from the station. `check()` is true while the head is inside.
 *
 * @param {object} ctx
 * @param {number} lx @param {number} lz station-local
 * @param {{label?:string, radius?:number, color?:string, flag?:boolean}} o
 */
export function gate(ctx, lx, lz, { label = '', radius = 1.6, color = '#31c8ff', flag = true, sub = '', world = false } = {}) {
  // `world: true` when the point comes from the twin (a road, a route) rather
  // than from the station's own layout.
  const pos = world ? new THREE.Vector3(lx, ctx.api.groundY(lx, lz), lz) : worldAt(ctx, lx, lz);
  const g = new THREE.Group();
  g.name = 'gate_' + label;
  const col = new THREE.Color(color);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius - 0.06, radius, 40),
    new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.04;
  ring.renderOrder = 2;
  ring.userData.isLabel = true;
  g.add(ring);
  let panel = null;
  if (flag) {
    const pole = P.cyl(0.018, 1.9, M.metalDark, 0, 0.95, 0);
    g.add(pole);
    panel = makeLabel(label || '●', {
      width: 0.52,
      height: 0.28,
      color: '#0b1015',
      bg: color,
      sub,
      accent: '#0b1015',
      px: 200,
    });
    panel.position.set(0.27, 1.78, 0);
    const back = panel.clone();
    back.rotation.y = Math.PI;
    back.position.z = -0.006;
    g.add(panel, back);
  }
  // A light on the pole, so the next gate reads from the previous one.
  const lamp = P.sph(0.06, glow(col.getHex(), 0.9), 0, 1.98, 0);
  g.add(lamp);
  g.position.copy(pos);
  ctx.world.scene.add(g);
  (ctx.station.extras ||= []).push(g);
  const api = {
    group: g,
    pos,
    radius,
    ring,
    lamp,
    /** Is the operator's head over the ring? */
    check: () => {
      ctx.api.head(_p);
      return Math.hypot(_p.x - pos.x, _p.z - pos.z) <= radius;
    },
    setState(state) {
      const c = state === 'done' ? 0x39d98a : state === 'active' ? col.getHex() : 0x6b7783;
      ring.material.color.setHex(c);
      ring.material.opacity = state === 'idle' ? 0.22 : 0.6;
      lamp.material = glow(c, state === 'idle' ? 0.35 : 0.95);
    },
  };
  api.setState('idle');
  return api;
}

/**
 * Something to get behind: a run of sandbags or a jersey barrier, 1.1 m
 * high, with a crouch line painted on the ground in front of it. Blocks
 * nothing (the walk mask is baked); it is a place the head must be low at.
 */
export function cover(ctx, lx, lz, { yaw = 0, width = 2.4, kind = 'sandbag', label = '' } = {}) {
  const pos = worldAt(ctx, lx, lz);
  const g = new THREE.Group();
  g.name = 'cover_' + label;
  if (kind === 'jersey') {
    const b = P.box(width, 0.82, 0.5, mat(0x8f8f88, 0.9, 0.05), 0, 0.41, 0);
    b.castShadow = true;
    g.add(b);
    g.add(P.box(width, 0.28, 0.72, mat(0x84847d, 0.9, 0.05), 0, 0.14, 0));
  } else {
    // three courses of bags, staggered
    const bag = mat(0x8a7a52, 0.95, 0.02, { detail: 'fabric' });
    const n = Math.round(width / 0.58);
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < n; i++) {
        const x = -width / 2 + 0.29 + i * 0.58 + (row % 2 ? 0.29 : 0);
        if (x + 0.29 > width / 2 + 0.05) continue;
        const b = P.box(0.56, 0.24, 0.34, bag, x, 0.12 + row * 0.23, (row % 2) * 0.03);
        b.rotation.y = (Math.sin(i * 3.1 + row) * 0.06);
        b.castShadow = true;
        g.add(b);
      }
    }
  }
  const line = makeLabel(label ? `엄폐 ${label}` : '엄폐', { width: 0.9, height: 0.22, color: '#ffd24a', px: 140, font: 800 });
  line.rotation.x = -Math.PI / 2;
  line.position.set(0, 0.03, 0.55);
  g.add(line);
  g.position.copy(pos);
  g.rotation.y = ctx.station.rot + yaw;
  ctx.world.scene.add(g);
  (ctx.station.extras ||= []).push(g);
  // the spot behind the cover the operator is meant to be in
  const behind = new THREE.Vector3(0, 0, 0.75).applyAxisAngle(_UP, g.rotation.y).add(pos);
  behind.y = ctx.api.groundY(behind.x, behind.z);
  return {
    group: g,
    pos,
    behind,
    /** Head within reach of the cover and below its top. */
    lowAt: (headRadius = 1.3, maxHead = 1.25) => {
      ctx.api.head(_p);
      const d = Math.hypot(_p.x - behind.x, _p.z - behind.z);
      return d <= headRadius && _p.y - ctx.api.groundY(_p.x, _p.z) <= maxHead;
    },
    nearAt: (r = 1.6) => {
      ctx.api.head(_p);
      return Math.hypot(_p.x - behind.x, _p.z - behind.z) <= r;
    },
  };
}

/**
 * A wooden pallet on the ground: what supply comes on and goes back on. The
 * top is a collider so things can be set down on it.
 */
export function pallet(ctx, lx, lz, { w = 1.2, d = 1.0, yaw = 0 } = {}) {
  const pos = worldAt(ctx, lx, lz);
  const g = new THREE.Group();
  g.name = 'pallet';
  const wood = mat(0x8a6f45, 0.9, 0.02);
  for (let i = 0; i < 5; i++) g.add(P.box(w, 0.022, 0.1, wood, 0, 0.13, -d / 2 + 0.06 + (i * (d - 0.12)) / 4));
  for (const x of [-w / 2 + 0.06, 0, w / 2 - 0.06]) g.add(P.box(0.1, 0.1, d, wood, x, 0.07, 0));
  const top = P.box(w, 0.01, d, new THREE.MeshBasicMaterial({ visible: false }), 0, 0.142, 0);
  top.visible = false;
  g.add(top);
  ctx.world.addCollider(top);
  g.position.copy(pos);
  g.rotation.y = ctx.station.rot + yaw;
  ctx.world.scene.add(g);
  (ctx.station.extras ||= []).push(g);
  g.userData.surfaceY = 0.145;
  return { group: g, pos, top, surfaceY: pos.y + 0.145 };
}

/**
 * A 155 mm projectile: 0.9 m long, 43 kg of it, ogive forward (+Z local).
 * Olive body, yellow band, a fuze well at the nose.
 */
export function shell155(label = '') {
  const g = new THREE.Group();
  g.name = 'shell155';
  const body = mat(0x4f5a3c, 0.55, 0.35, { detail: 'paint' });
  const band = glow(0xd8b530, 1);
  const L = 0.62;
  const R = 0.0775;
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(R, R * 0.92, L, 24), body);
  cyl.rotation.x = Math.PI / 2;
  cyl.position.z = -0.12;
  cyl.castShadow = true;
  g.add(cyl);
  // ogive: a lathe from the body radius to the fuze
  const pts = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    pts.push(new THREE.Vector2(R * Math.sqrt(1 - t * t) * (1 - 0.15 * t) + 0.012 * t, t * 0.3));
  }
  const nose = new THREE.Mesh(new THREE.LatheGeometry(pts, 24), body);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = L / 2 - 0.12;
  nose.castShadow = true;
  g.add(nose);
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.002, R + 0.002, 0.03, 24), band);
  ring.rotation.x = Math.PI / 2;
  ring.position.z = 0.06;
  g.add(ring);
  const fuze = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.05, 12), M.metal);
  fuze.rotation.x = Math.PI / 2;
  fuze.position.z = L / 2 - 0.12 + 0.3 + 0.02;
  g.add(fuze);
  // driving band at the base
  const drive = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.004, R + 0.004, 0.02, 24), mat(0xb08a4a, 0.4, 0.8));
  drive.rotation.x = Math.PI / 2;
  drive.position.z = -0.12 - L / 2 + 0.05;
  g.add(drive);
  if (label) {
    const l = makeLabel(label, { width: 0.16, height: 0.04, color: '#e6edf4', px: 110 });
    l.position.set(0, R + 0.001, -0.05);
    l.rotation.x = -Math.PI / 2;
    g.add(l);
  }
  // rests on its side: lift so the body sits on the ground
  for (const c of g.children) c.position.y += R;
  g.userData.spec = { label: label || '155mm HE' };
  return g;
}

/**
 * An ammunition rack with N keyed cradles, the way shells ride in a K9's
 * bustle: each cradle is an anchor the shell must be laid into nose-forward.
 */
export function shellRack(n = 4) {
  const g = new THREE.Group();
  g.name = 'shellRack';
  const frame = mat(0x3a3f36, 0.7, 0.5);
  const W = 0.32 * n + 0.1;
  g.add(P.box(W, 0.05, 0.9, frame, 0, 0.3, 0));
  g.add(P.box(W, 0.05, 0.9, frame, 0, 0.62, 0));
  for (const x of [-W / 2 + 0.03, W / 2 - 0.03]) {
    g.add(P.box(0.05, 0.66, 0.05, frame, x, 0.33, -0.42));
    g.add(P.box(0.05, 0.66, 0.05, frame, x, 0.33, 0.42));
  }
  const slots = [];
  for (let i = 0; i < n; i++) {
    const x = -W / 2 + 0.21 + i * 0.32;
    // saddle: two rails the shell settles between
    for (const dx of [-0.09, 0.09]) g.add(P.box(0.03, 0.06, 0.86, M.metalDark, x + dx, 0.68, 0));
    const a = P.anchor('slot' + i, x, 0.67, 0);
    g.add(a);
    slots.push(a);
    const num = makeLabel(String(i + 1), { width: 0.1, height: 0.06, color: '#ffd24a', px: 100 });
    num.position.set(x, 0.71, 0.47);
    g.add(num);
  }
  // Which way the nose goes, stencilled where the hands land.
  const nose = makeLabel('▲ 탄두 NOSE ▲', { width: 0.5, height: 0.06, color: '#e6edf4', px: 160, font: 700 });
  nose.rotation.x = -Math.PI / 2;
  nose.position.set(0, 0.655, -0.3);
  g.add(nose);
  g.userData.anchors = { slots };
  return g;
}

/**
 * An invisible box the crosshair can find.
 *
 * A thin object -- a detector shaft, a flag stake -- has a bounding box that
 * is mostly air, and a ray through its centre hits nothing. Raycasts do not
 * care about visibility, so a hidden box round the thin part is what makes
 * the thing pickable at all on a monitor, and it costs no draw call.
 */
export function pickVolume(w, h, d, x = 0, y = 0, z = 0) {
  const m = P.box(w, h, d, new THREE.MeshBasicMaterial({ visible: false }), x, y, z);
  m.visible = false;
  m.castShadow = m.receiveShadow = false;
  return m;
}

/**
 * A hand-held detector: a shaft with a grip at the back and a search head
 * at the front, and a lamp that the task drives.
 */
export function mineDetector() {
  const g = new THREE.Group();
  g.name = 'mineDetector';
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.15, 10), mat(0x2f3430, 0.5, 0.6));
  shaft.rotation.x = Math.PI / 2 - 0.35;
  shaft.position.set(0, 0.19, -0.2);
  g.add(shaft);
  const grip = P.box(0.04, 0.05, 0.16, mat(0x1a1d21, 0.9, 0.05, { detail: 'rubber' }), 0, 0.4, -0.72);
  g.add(grip);
  const arm = P.box(0.05, 0.03, 0.16, mat(0x2f3430, 0.5, 0.6), 0, 0.36, -0.55);
  g.add(arm);
  const head = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.025, 28), mat(0x6c7a5c, 0.8, 0.1, { detail: 'plastic' }));
  head.position.set(0, 0.02, 0.33);
  head.castShadow = true;
  g.add(head);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.008, 6, 28), M.metalDark);
  rim.rotation.x = Math.PI / 2;
  rim.position.set(0, 0.02, 0.33);
  g.add(rim);
  const lamp = P.sph(0.016, glow(0x2a2f36, 1), 0, 0.42, -0.62);
  g.add(lamp);
  // the shaft, as something a ray can meet
  const vol = pickVolume(0.09, 0.12, 1.2, 0, 0.2, -0.2);
  vol.rotation.x = -0.35;
  g.add(vol);
  const a = P.anchor('head', 0, 0.02, 0.33);
  g.add(a);
  g.userData.parts = { lamp, head };
  g.userData.anchors = { head: a };
  g.userData.spec = { label: '지뢰 탐지기' };
  return g;
}

/** A marker flag: a wire stake with a small triangular pennant. */
export function markerFlag(color = 0xe8503a) {
  const g = new THREE.Group();
  g.name = 'markerFlag';
  const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.42, 6), M.metal);
  stake.position.y = 0.21;
  g.add(stake);
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(0.09, 0.035);
  shape.lineTo(0, 0.07);
  shape.closePath();
  const pennant = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshStandardMaterial({ color, roughness: 0.8, side: THREE.DoubleSide }));
  pennant.position.set(0.004, 0.34, 0);
  g.add(pennant);
  g.add(pickVolume(0.1, 0.42, 0.06, 0.03, 0.21, 0));
  g.userData.spec = { label: '표지 깃발' };
  return g;
}

/**
 * A field field-desk: an ammo crate with a lid, at knee height, for a
 * placard and a button. Cheap enough to stand at every station.
 */
export function crateDesk(ctx, lx, lz, { yaw = 0 } = {}) {
  const pos = worldAt(ctx, lx, lz);
  const c = P.crate(0.9, 0.62, 0.55);
  c.position.copy(pos);
  c.rotation.y = ctx.station.rot + yaw;
  ctx.world.scene.add(c);
  (ctx.station.extras ||= []).push(c);
  const top = P.box(0.9, 0.01, 0.55, new THREE.MeshBasicMaterial({ visible: false }), 0, 0.625, 0);
  top.visible = false;
  c.add(top);
  ctx.world.addCollider(top);
  return { group: c, pos, surfaceY: pos.y + 0.62 };
}

/** A push button standing on a short post, for REPORT / CLEAR calls. */
export function fieldButton(ctx, lx, lz, label, text, { color = 0x1e7a4a, textColor = '#39d98a', height = 0.92 } = {}) {
  const pos = worldAt(ctx, lx, lz);
  const g = new THREE.Group();
  g.add(P.cyl(0.05, height, M.metalDark, 0, height / 2, 0));
  g.add(P.cyl(0.045, 0.008, M.metalDark, 0, height + 0.004, 0));
  const btn = P.cyl(0.032, 0.018, mat(color, 0.5, 0.2), 0, height + 0.017, 0);
  g.add(btn);
  const l = makeLabel(text, { width: 0.16, height: 0.045, color: textColor, px: 120 });
  l.rotation.x = -Math.PI / 2;
  l.position.set(0, height + 0.006, 0.11);
  g.add(l);
  g.position.copy(pos);
  g.rotation.y = ctx.station.rot;
  ctx.world.scene.add(g);
  (ctx.station.extras ||= []).push(g);
  const b = ctx.world.addButton(btn, { label, radius: 0.06, travel: 0.01 });
  return { group: g, button: b, pos };
}

/** The station's own placard, on a stake, station-local. */
export function fieldPlacard(ctx, text, sub, { x = 1.3, z = 0.7 } = {}) {
  const g = new THREE.Group();
  g.add(P.cyl(0.02, 1.1, M.metalDark, 0, 0.55, 0));
  const l = makeLabel(text, { width: 0.66, height: 0.2, color: '#e6edf4', sub, accent: '#d8b530', bg: '#0d1319', px: 220 });
  l.position.set(0, 1.18, 0.012);
  g.add(P.box(0.7, 0.24, 0.015, glow(0x0d1319), 0, 1.18, 0));
  g.add(l);
  g.position.set(x, 0, z);
  g.rotation.y = 0.15;
  ctx.root.add(g);
  return g;
}

/** Seconds the head has been low; a small stateful helper for crouch checks. */
export function crouchTimer() {
  let t = 0;
  return {
    update(dt, low) {
      t = low ? t + dt : 0;
      return t;
    },
    reset() {
      t = 0;
    },
    get t() {
      return t;
    },
  };
}

/** Head height above the ground under it, in metres. */
export function headAboveGround(ctx) {
  ctx.api.head(_w);
  return _w.y - ctx.api.groundY(_w.x, _w.z);
}

const _UP = new THREE.Vector3(0, 1, 0);

export { P };
