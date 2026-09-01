import * as THREE from 'three';
import * as P from '../world/props.js';
import { makeLabel, glow } from '../world/materials.js';

/** Standard bench for a bay. Returns the working surface height (local Y). */
/**
 * The bench goes on the bay *shell*, not in the task's detail group. It is
 * furniture, not equipment: it has to still be there when the bay is far enough
 * away that its tools have been culled, or the booth reads as a signpost with a
 * stool next to it.
 */
export function addBench(ctx, { w = 2.1, d = 0.85, z = 0.3 } = {}) {
  const b = P.workbench(w, d, 0.92);
  b.position.set(0, 0, z);
  (ctx.station?.group || ctx.root).add(b);
  const lamp = P.deskLamp();
  lamp.position.set(-w * 0.36, b.userData.surfaceY, z - d * 0.26);
  lamp.rotation.y = 0.7;
  (ctx.station?.group || ctx.root).add(lamp);
  ctx.world.addCollider(b.userData.top);
  ctx.bench = b;
  return b.userData.surfaceY;
}

/** Small placard standing on the bench, for per-task instructions. */
export function placard(ctx, text, sub, { x = 0, y = 0, z = 0, w = 0.7 } = {}) {
  const g = new THREE.Group();
  g.add(P.box(w, 0.22, 0.015, glow(0x0d1319), 0, 0.13, 0));
  const l = makeLabel(text, {
    width: w - 0.04,
    height: 0.19,
    color: '#e6edf4',
    sub,
    accent: '#c9a227',
    bg: '#0d1319',
    px: 220,
  });
  l.position.set(0, 0.13, 0.009);
  g.add(l);
  g.add(P.box(w * 0.6, 0.012, 0.09, glow(0x1b222a), 0, 0.006, 0.03));
  g.position.set(x, y, z);
  g.rotation.x = -0.12;
  ctx.root.add(g);
  return g;
}

/** A labelled anchor: an empty plus a floor/deck caption. */
export function labeledAnchor(parent, name, text, x, y, z, { w = 0.24, color = '#31c8ff' } = {}) {
  const a = P.anchor(name, x, y, z);
  parent.add(a);
  if (text) {
    const l = makeLabel(text, { width: w, height: w * 0.28, color, px: 128 });
    l.rotation.x = -Math.PI / 2;
    l.position.set(x, y + 0.002, z + w * 0.32);
    parent.add(l);
  }
  return a;
}

/** Shuffle helper that is deterministic enough for an exhibition loop. */
export function shuffle(arr, seed = 1) {
  const a = [...arr];
  let s = seed * 9301 + 49297;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Set an emissive-ish indicator mesh colour. */
export function setLamp(mesh, hex, opacity = 0.95) {
  mesh.material = glow(hex, opacity);
}

export { P };
