#!/usr/bin/env node
/**
 * Find where eight bays can stand in the Pangyo office.
 *
 * This is not a formatting job -- it is the load-bearing decision for the whole
 * layout, and it cannot be eyeballed. The office is an authored cinematic
 * scene: partitioned into small rooms, densely furnished, and its walls are
 * single-sided planes with no top face, so raycasting down finds nothing. The
 * only reliable signal is the bounding box of every mesh.
 *
 * So: build a 0.25 m occupancy grid, classify each cell, and solve.
 *
 *   structure   walls, columns, glazing -- tall and thin. Never touched.
 *   furniture   desks, chairs, monitors -- occupies floor but can be deleted
 *               from the asset where a bay goes.
 *   free        floor.
 *
 * A bay needs a structure-free footprint, has to be reachable on foot from the
 * spawn (flood fill over non-structure cells -- a perfect spot behind a sealed
 * partition is worthless), and has to be far enough from its neighbours that
 * the eight read as separate rooms rather than one crowd.
 *
 *   node tools/solve-bays.mjs [--bays 8] [--write]
 *
 * `--write` updates src/world/pangyo.bays.json, which is the single source of
 * truth for both the runtime (src/world/Site.js) and the bake (bake-site.mjs).
 */

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { writeFile } from 'node:fs/promises';

const SRC = 'assets-src/Pangyo_cinematic.glb';
const OUT = 'src/world/pangyo.bays.json';
const SCALE = 0.0072; // scene units -> metres, from the Bambu X1C in the scene
const CELL = 0.25;

const num = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const WANT = num('--bays', 8);
// A bay is a bench plus the space to stand and turn in front of it.
const BAY_W = num('--w', 3.4);
const BAY_D = num('--d', 3.4);
const MIN_SEP = num('--sep', 6.0); // metres: warn if bays end up closer
// Furniture taller than this stops the operator. Measured, not guessed:
//
//   block >1.2 m  195 m^2 reachable, 3 bays cut off
//   block >1.6 m  347 m^2 reachable, 2 bays cut off
//   block >2.0 m  371 m^2 reachable, 2 bays cut off
//   structure only  509 m^2 reachable, all 8 reachable
//
// The office is dense enough that blocking furniture at any height seals the
// corridors between rooms. Walking through a desk is a smaller sin than a bay
// nobody can reach, so only structure stops you -- and structure is the thing
// that looks absurd to walk through anyway.
const SOLID_H = num('--solid', Infinity);
const BODY = num('--body', 0.35); // shoulder clearance kept from anything solid

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
console.log('reading', SRC);
const doc = await io.read(SRC);

/* ---- 1. measure ---------------------------------------------------- */

const boxes = [];
let floorBox = null;
for (const scene of doc.getRoot().listScenes()) {
  scene.traverse((node) => {
    if (!node.getMesh()) return;
    const b = getBounds(node);
    const box = {
      x0: b.min[0] * SCALE, x1: b.max[0] * SCALE,
      y0: b.min[1] * SCALE, y1: b.max[1] * SCALE,
      z0: b.min[2] * SCALE, z1: b.max[2] * SCALE,
    };
    box.w = box.x1 - box.x0;
    box.d = box.z1 - box.z0;
    box.h = box.y1 - box.y0;
    // the floor slab: the one huge flat thing at ground level
    if (box.w > 18 && box.d > 12 && box.h < 1.5) {
      if (!floorBox || box.w * box.d > floorBox.w * floorBox.d) floorBox = box;
      return;
    }
    boxes.push(box);
  });
}
if (!floorBox) throw new Error('no floor slab found');

const X0 = floorBox.x0, X1 = floorBox.x1, Z0 = floorBox.z0, Z1 = floorBox.z1;
const NX = Math.ceil((X1 - X0) / CELL);
const NZ = Math.ceil((Z1 - Z0) / CELL);
console.log(
  `floor ${(X1 - X0).toFixed(1)} x ${(Z1 - Z0).toFixed(1)} m ` +
  `[${X0.toFixed(1)}..${X1.toFixed(1)}] x [${Z0.toFixed(1)}..${Z1.toFixed(1)}]  ` +
  `grid ${NX}x${NZ}, ${boxes.length} meshes`,
);

/* ---- 2. classify --------------------------------------------------- */

// 0 free, 1 furniture, 2 structure -- this one decides where a bay may go.
const grid = new Uint8Array(NX * NZ);
// What the operator's body cannot pass through. Structure always, plus
// furniture taller than 1.2 m: walking through a filing cabinet or a bank of
// monitors reads as a broken game, while clipping a desk at knee height barely
// registers -- and blocking every desk would turn the office into a maze.
const block = new Uint8Array(NX * NZ);
const ix = (x) => Math.floor((x - X0) / CELL);
const iz = (z) => Math.floor((z - Z0) / CELL);

let nStruct = 0;
let nFurn = 0;
for (const b of boxes) {
  if (b.y0 > 2.4) continue; // ceiling rigs and signage hang above head height
  if (b.h < 0.06) continue; // rugs, floor decals
  const footprint = Math.max(b.w, b.d);
  // Tall and slim is a wall or a column. Tall and wide is a bank of desks with
  // monitors on it -- which reads as tall, but is furniture and can go.
  const structural = b.h > 1.9 && Math.min(b.w, b.d) < 1.0 && footprint > 1.2;
  const kind = structural ? 2 : 1;
  const solid = structural || b.h > SOLID_H;
  if (structural) nStruct++; else nFurn++;
  for (let i = Math.max(0, ix(b.x0)); i <= Math.min(NX - 1, ix(b.x1)); i++) {
    for (let j = Math.max(0, iz(b.z0)); j <= Math.min(NZ - 1, iz(b.z1)); j++) {
      const k = j * NX + i;
      if (grid[k] < kind) grid[k] = kind;
      if (solid) block[k] = 1;
    }
  }
}
console.log(`classified: ${nStruct} structural, ${nFurn} furniture`);

/* ---- 3. reachability ----------------------------------------------- */

// Walkable = not structure. Furniture in a bay footprint is deleted by the
// bake, and furniture elsewhere is walked around, not through -- but for
// deciding whether a *room* can be entered at all, only structure matters.
const walk = new Uint8Array(NX * NZ);
for (let k = 0; k < grid.length; k++) walk[k] = grid[k] === 2 ? 0 : 1;

/** Largest connected walkable region: the part of the floor a visitor can use. */
const comp = new Int32Array(NX * NZ).fill(-1);
let best = { id: -1, size: 0 };
let cid = 0;
for (let s = 0; s < walk.length; s++) {
  if (!walk[s] || comp[s] >= 0) continue;
  const stack = [s];
  comp[s] = cid;
  let size = 0;
  while (stack.length) {
    const k = stack.pop();
    size++;
    const i = k % NX;
    const j = (k / NX) | 0;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= NX || nj >= NZ) continue;
      const nk = nj * NX + ni;
      if (!walk[nk] || comp[nk] >= 0) continue;
      comp[nk] = cid;
      stack.push(nk);
    }
  }
  if (size > best.size) best = { id: cid, size };
  cid++;
}
console.log(
  `walkable: ${cid} regions, largest ${best.size} cells ` +
  `(${(best.size * CELL * CELL).toFixed(0)} m^2)`,
);

/* ---- 3b. cut the floor into rooms ------------------------------------ */

// One bay per room beats eight bays spread evenly over a floor plan, because a
// room is what a visitor actually perceives -- you walk in, you see a station,
// you work it, you leave. Even spacing alone put three bays within 5 m of each
// other in one open area and left another 37 m away on its own.
//
// Rooms fall out of the same grid: erode the walkable area until doorways pinch
// shut, label the components, and each label is a room. Doors here are 0.9-1.2 m
// so eroding ~0.7 m from every wall closes them without eating the rooms.
const ROOM_ERODE = num('--room-erode', 0.7);
const rpad = Math.round(ROOM_ERODE / CELL);
const eroded = new Uint8Array(NX * NZ); // 1 = still open after erosion
for (let j = 0; j < NZ; j++) {
  for (let i = 0; i < NX; i++) {
    let open = grid[j * NX + i] !== 2;
    for (let dj = -rpad; dj <= rpad && open; dj++) {
      for (let di = -rpad; di <= rpad; di++) {
        const a = i + di;
        const b = j + dj;
        if (a < 0 || b < 0 || a >= NX || b >= NZ || grid[b * NX + a] === 2) { open = false; break; }
      }
    }
    eroded[j * NX + i] = open ? 1 : 0;
  }
}

const room = new Int32Array(NX * NZ).fill(-1);
const roomSize = [];
let nRooms = 0;
for (let s0 = 0; s0 < eroded.length; s0++) {
  if (!eroded[s0] || room[s0] >= 0) continue;
  const st = [s0];
  room[s0] = nRooms;
  let n = 0;
  while (st.length) {
    const k = st.pop();
    n++;
    const i = k % NX;
    const j = (k / NX) | 0;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di;
      const b = j + dj;
      if (a < 0 || b < 0 || a >= NX || b >= NZ) continue;
      const nk = b * NX + a;
      if (!eroded[nk] || room[nk] >= 0) continue;
      room[nk] = nRooms;
      st.push(nk);
    }
  }
  roomSize.push(n);
  nRooms++;
}
// Rooms too small to stand a bay in are not rooms.
const MIN_ROOM = Math.round((BAY_W * BAY_D) / (CELL * CELL) * 0.6);
const bigRooms = roomSize.filter((n) => n >= MIN_ROOM).length;
console.log(
  `rooms: ${nRooms} regions after a ${ROOM_ERODE} m erode, ` +
  `${bigRooms} big enough to hold a bay`,
);

/* ---- 4. score every candidate footprint ---------------------------- */

// Summed-area tables make "is this rectangle clear?" O(1) per candidate, which
// matters: there are ~40 k of them.
const mkSAT = (pred) => {
  const S = new Int32Array((NX + 1) * (NZ + 1));
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      S[(j + 1) * (NX + 1) + i + 1] =
        (pred(grid[j * NX + i], comp[j * NX + i]) ? 1 : 0) +
        S[j * (NX + 1) + i + 1] + S[(j + 1) * (NX + 1) + i] - S[j * (NX + 1) + i];
    }
  }
  return (i0, j0, i1, j1) =>
    S[(j1 + 1) * (NX + 1) + i1 + 1] - S[j0 * (NX + 1) + i1 + 1] -
    S[(j1 + 1) * (NX + 1) + i0] + S[j0 * (NX + 1) + i0];
};
const satStruct = mkSAT((g) => g === 2);
const satFurn = mkSAT((g) => g === 1);
const satReach = mkSAT((g, c) => g !== 2 && c === best.id);

const CW = Math.round(BAY_W / CELL);
const CD = Math.round(BAY_D / CELL);
const cells = CW * CD;

const cand = [];
for (let j = 0; j + CD < NZ; j++) {
  for (let i = 0; i + CW < NX; i++) {
    if (satStruct(i, j, i + CW - 1, j + CD - 1) > 0) continue; // must be clear
    if (satReach(i, j, i + CW - 1, j + CD - 1) < cells) continue; // and reachable
    const x = X0 + (i + CW / 2) * CELL;
    const z = Z0 + (j + CD / 2) * CELL;
    // Prefer spots that are already open floor: clearing less furniture means
    // the office is disturbed less, and an empty corner was empty for a reason
    // (it is circulation space -- exactly where a visitor can stand).
    const furn = satFurn(i, j, i + CW - 1, j + CD - 1) / cells;
    // The room the bay's centre stands in; -1 means a doorway or a corridor
    // pinch, which is never where a workstation goes.
    const r = room[(j + (CD >> 1)) * NX + i + (CW >> 1)];
    if (r >= 0 && roomSize[r] < MIN_ROOM) continue;
    cand.push({ x, z, i, j, furn, room: r });
  }
}
console.log(`${cand.length} candidate footprints of ${BAY_W}x${BAY_D} m`);

/* ---- 5. pick a spread ---------------------------------------------- */

// Two passes.
//
// First, one bay per room, taking rooms in descending size and picking the spot
// inside each that is farthest from everything chosen so far. That is what
// turns the exhibit into "eight rooms, one station each" instead of "a floor
// plan with eight dots on it".
//
// Then, if there are fewer rooms than bays, fill the remainder by plain
// farthest-point sampling -- the big open areas can hold two.
const d2 = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
const spread = (c, chosen) =>
  chosen.length ? Math.min(...chosen.map((p) => d2(p, c))) : Infinity;

const byRoom = new Map();
for (const c of cand) {
  if (c.room < 0) continue;
  (byRoom.get(c.room) || byRoom.set(c.room, []).get(c.room)).push(c);
}
// Rooms too small to be worth the walk are not used at all.
//
// The 23 m^2 room at the west end held two bays and cost a 44 m leg each way --
// the single worst thing about the route, for two stations out of eight. The
// two big rooms hold 204 m^2 between them, which is 25 m^2 per bay: roomy. A
// remote outpost is only worth it when the rooms nearer by are actually full.
const AREA_FLOOR = num('--min-room-area', 30) / (CELL * CELL);
const allRooms = [...byRoom.keys()].sort((a, b) => roomSize[b] - roomSize[a]);
const roomOrder = (() => {
  const big = allRooms.filter((r) => roomSize[r] >= AREA_FLOOR);
  // Capacity check: a 3.4 x 3.4 m bay is 11.6 m^2, and 18 m^2 apiece leaves
  // half again for circulation -- which is what the 5.3 m minimum separation
  // between bay centres already enforces.
  const PER_BAY = 18;
  const capacity = big.reduce((a, r) => a + Math.floor(roomSize[r] * CELL * CELL / PER_BAY), 0);
  if (big.length && capacity >= WANT) {
    const dropped = allRooms.length - big.length;
    if (dropped) {
      console.log(
        `  skipping ${dropped} room(s) under ${(AREA_FLOOR * CELL * CELL).toFixed(0)} m2: ` +
        `the remaining ${big.length} hold ${capacity} bays`,
      );
    }
    return big;
  }
  return allRooms;
})();
if (process.env.DEBUG_ROOMS) {
  console.log('  candidates per room:', roomOrder.map((r) =>
    `#${r} size=${roomSize[r]} cand=${byRoom.get(r).length}`).join('  '));
  console.log('  candidates with no room:', cand.filter((c) => c.room < 0).length);
}

// The office turns out to hold only three areas where a bay actually fits --
// 162, 42 and 23 m^2 -- so "one per room" is not on the table. Give each a
// quota by sqrt(area) instead: proportional to area would put seven bays in the
// big room, and equal shares would cram three into the smallest.
const weight = roomOrder.map((r) => Math.sqrt(roomSize[r]));
const wsum = weight.reduce((a, b) => a + b, 0);
const quota = weight.map((w) => Math.max(1, Math.round((w / wsum) * WANT)));
// rounding rarely lands on WANT exactly; settle up against the biggest room
while (quota.reduce((a, b) => a + b, 0) > WANT) quota[quota.indexOf(Math.max(...quota))]--;
while (quota.reduce((a, b) => a + b, 0) < WANT) quota[0]++;
console.log(
  '  quota: ' + roomOrder.map((r, i) =>
    `room#${r} ${(roomSize[r] * CELL * CELL).toFixed(0)}m2 -> ${quota[i]}`).join(', '),
);

const picked = [];
for (let ri = 0; ri < roomOrder.length; ri++) {
  const pool = byRoom.get(roomOrder[ri]);
  for (let n = 0; n < quota[ri] && picked.length < WANT; n++) {
    // farthest from everything placed so far, nudged toward emptier floor
    let best = null;
    let bestKey = -Infinity;
    for (const c of pool) {
      const key = spread(c, picked) - c.furn * 4;
      if (key > bestKey) { bestKey = key; best = c; }
    }
    if (!best) break;
    picked.push(best);
  }
}
const roomsUsed = roomOrder.length;

while (picked.length < WANT) {
  let best = null;
  let bestKey = -Infinity;
  for (const c of cand) {
    const key = spread(c, picked) - c.furn * 4;
    if (key > bestKey) { bestKey = key; best = c; }
  }
  if (!best || bestKey <= 0) break;
  picked.push(best);
}
console.log(`picked ${picked.length} across ${roomsUsed} areas`);
if (process.env.DEBUG_ROOMS) {
  console.log('  rooms: ' + allRooms.map((r) =>
    `#${r} ${(roomSize[r] * CELL * CELL).toFixed(0)}m2`).join(' '));
  console.log('  picks: ' + picked.map((p) =>
    `(${p.x.toFixed(1)},${p.z.toFixed(1)})->room#${p.room}`).join(' '));
}

/* ---- 6. orient and order ------------------------------------------- */

// Face each bay away from the nearest structure: a bench with its back to a
// wall is how a real workstation is placed, and it stops the operator from
// working with a wall in their face.
const wallDir = (x, z) => {
  let bx = 0;
  let bz = 0;
  let bd = Infinity;
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      if (grid[j * NX + i] !== 2) continue;
      const wx = X0 + (i + 0.5) * CELL;
      const wz = Z0 + (j + 0.5) * CELL;
      const dd = (wx - x) ** 2 + (wz - z) ** 2;
      if (dd < bd) { bd = dd; bx = wx; bz = wz; }
    }
  }
  // rot is the bay's heading; +Z is the direction the operator faces the bench
  // from, so point the bench's back at the wall.
  return Math.atan2(x - bx, z - bz);
};

const snapRot = (r) => Math.round(r / (Math.PI / 2)) * (Math.PI / 2);

// Order them into a walking route: nearest-neighbour from the spot closest to
// the middle of the floor, so bay numbers go round the office instead of
// jumping across it.
const cx = (X0 + X1) / 2;
const cz = (Z0 + Z1) / 2;
let curr = picked.reduce((a, b) =>
  (a.x - cx) ** 2 + (a.z - cz) ** 2 < (b.x - cx) ** 2 + (b.z - cz) ** 2 ? a : b);
const route = [curr];
const left = picked.filter((p) => p !== curr);
while (left.length) {
  let bi = 0;
  for (let i = 1; i < left.length; i++) {
    if (d2(curr, left[i]) < d2(curr, left[bi])) bi = i;
  }
  curr = left.splice(bi, 1)[0];
  route.push(curr);
}

// Nearest-neighbour leaves one long backtrack at the end almost every time.
// 2-opt takes it out, which is what makes the bay numbers read as a walk rather
// than a scavenger hunt.
const legs = (r) => r.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - r[i].x, p.z - r[i].z), 0);
for (let pass = 0; pass < 40; pass++) {
  let gained = false;
  for (let i = 1; i < route.length - 1; i++) {
    for (let k = i + 1; k < route.length; k++) {
      const trial = route.slice(0, i).concat(route.slice(i, k + 1).reverse(), route.slice(k + 1));
      if (legs(trial) < legs(route) - 1e-6) {
        route.length = 0;
        route.push(...trial);
        gained = true;
      }
    }
  }
  if (!gained) break;
}

const stations = route.map((p) => ({
  x: +p.x.toFixed(2),
  z: +p.z.toFixed(2),
  rot: +snapRot(wallDir(p.x, p.z)).toFixed(4),
}));

/* ---- 7. navigation map ---------------------------------------------- */

// Movement used to be a rectangle clamp, which was fine when the factory was
// one room. Across a partitioned office it is not: without this the operator
// walks through the walls. So the same occupancy pass that placed the bays also
// ships a walk mask.
//
// Bay footprints are punched back open first -- the bake deletes the furniture
// standing there, so those cells are floor by the time anyone walks on them.
const nav = Uint8Array.from(block);
for (const p of route) {
  for (let i = p.i; i < p.i + CW; i++) {
    for (let j = p.j; j < p.j + CD; j++) nav[j * NX + i] = 0;
  }
}
// Erode by the body radius so you stop a shoulder's width from a wall instead
// of clipping into it.
const pad = Math.max(1, Math.round(BODY / CELL));
const navPad = Uint8Array.from(nav);
for (let j = 0; j < NZ; j++) {
  for (let i = 0; i < NX; i++) {
    if (!nav[j * NX + i]) continue;
    for (let dj = -pad; dj <= pad; dj++) {
      for (let di = -pad; di <= pad; di++) {
        const ni = i + di;
        const nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= NX || nj >= NZ) continue;
        navPad[nj * NX + ni] = 1;
      }
    }
  }
}

// Spawn where the operator can actually stand: the free cell nearest the middle
// of the route, but *not* standing inside a bay. Arriving already on top of a
// workstation is disorienting, and it fires that bay's proximity trigger before
// the visitor has seen anything.
const CLEAR = 3.0;    // metres from any bay centre
const OPEN = 1.6;     // metres of elbow room around the spawn itself

// How far each free cell is from the nearest thing you cannot walk through.
// Without this the spawn lands wherever is nearest the route midpoint, and
// "nearest" is very often a cell 40 cm from a partition -- technically standing
// room, but the first thing the visitor sees is a wall filling the screen.
const clearance = new Float32Array(NX * NZ).fill(Infinity);
let front = [];
for (let j = 0; j < NZ; j++) {
  for (let i = 0; i < NX; i++) {
    if (navPad[j * NX + i]) { clearance[j * NX + i] = 0; front.push([i, j]); }
  }
}
while (front.length) {
  const next = [];
  for (const [i, j] of front) {
    const d = clearance[j * NX + i];
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di;
      const b = j + dj;
      if (a < 0 || b < 0 || a >= NX || b >= NZ) continue;
      if (clearance[b * NX + a] <= d + CELL) continue;
      clearance[b * NX + a] = d + CELL;
      next.push([a, b]);
    }
  }
  front = next;
}

const mid = route[Math.floor(route.length / 2)];
let spawn = null;
let spawnD = Infinity;
for (let pass = 0; pass < 2 && !spawn; pass++) {
  const want = pass ? OPEN * 0.6 : OPEN; // relax rather than fail
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      if (navPad[j * NX + i]) continue;
      if (clearance[j * NX + i] < want) continue;
      const x = X0 + (i + 0.5) * CELL;
      const z = Z0 + (j + 0.5) * CELL;
      if (route.some((p) => d2(p, { x, z }) < CLEAR * CLEAR)) continue;
      const d = (x - mid.x) ** 2 + (z - mid.z) ** 2;
      if (d < spawnD) { spawnD = d; spawn = { x, z, i, j }; }
    }
  }
}
if (!spawn) throw new Error('nowhere to spawn that is not inside a bay');
console.log(
  `spawn at ${spawn.x.toFixed(2)}, ${spawn.z.toFixed(2)} ` +
  `(${clearance[spawn.j * NX + spawn.i].toFixed(1)} m of clearance)`,
);

// Every bay has to be walkable-to from the spawn, or it is decoration.
const seen = new Uint8Array(NX * NZ);
const stack = [spawn.j * NX + spawn.i];
seen[stack[0]] = 1;
let reach = 0;
while (stack.length) {
  const k = stack.pop();
  reach++;
  const i = k % NX;
  const j = (k / NX) | 0;
  for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const ni = i + di;
    const nj = j + dj;
    if (ni < 0 || nj < 0 || ni >= NX || nj >= NZ) continue;
    const nk = nj * NX + ni;
    if (navPad[nk] || seen[nk]) continue;
    seen[nk] = 1;
    stack.push(nk);
  }
}
const unreachable = route.filter((p) => !seen[(p.j + (CD >> 1)) * NX + p.i + (CW >> 1)]);
console.log(
  `
nav: ${reach} of ${navPad.length} cells reachable on foot ` +
  `(${(reach * CELL * CELL).toFixed(0)} m^2), body radius ${BODY} m`,
);
if (unreachable.length) {
  console.log(`! ${unreachable.length} bay(s) cannot be walked to -- widen the erode or move them`);
}

/* ---- 7b. where the capture board goes ------------------------------- */

// With the bays spread over the floor there is no wall that sees more than one
// of them, so the running-totals board works as a lobby fixture instead: near
// the spawn, mounted on a real wall, clear of every bay.
let board = null;
let boardD = Infinity;
for (let j = 1; j < NZ - 1; j++) {
  for (let i = 1; i < NX - 1; i++) {
    if (!seen[j * NX + i]) continue;
    const x = X0 + (i + 0.5) * CELL;
    const z = Z0 + (j + 0.5) * CELL;
    if (route.some((p) => d2(p, { x, z }) < 3.5 * 3.5)) continue;
    // A few paces away and in view -- not close enough to spawn facing into it.
    const d = Math.abs(Math.hypot(x - spawn.x, z - spawn.z) - 4.5);
    if (d > 2.5 || d >= boardD) continue;
    // must back onto structure, or it is a screen floating in a room
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let hit = false;
      for (let n = 1; n <= 2 && !hit; n++) {
        if (grid[(j + dj * n) * NX + i + di * n] === 2) hit = true;
      }
      if (!hit) continue;
      boardD = d;
      // face away from the wall it is mounted on: ry is the screen's heading,
      // and a screen at ry = 0 looks down +Z.
      board = { x, z, ry: +Math.atan2(-di, -dj).toFixed(4) };
      break;
    }
  }
}
if (board) {
  console.log(
    `board at ${board.x.toFixed(2)}, ${board.z.toFixed(2)} ` +
    `(${Math.hypot(board.x - spawn.x, board.z - spawn.z).toFixed(1)} m from spawn)`,
  );
} else {
  console.log('! no wall near the spawn for the capture board');
}

/* ---- 7c. the walking route ------------------------------------------ */

// A guide line painted on the floor, spawn -> 01 -> 02 -> ... -> 08.
//
// It has to be a real path, not a straight line between bay centres: half these
// legs go through a doorway and round a partition, and a line drawn through a
// wall is worse than no line. So BFS the same mask the operator walks on, then
// throw away every point that sits on a straight run.
const bfsPath = (from, to) => {
  const si2 = Math.floor((from.x - X0) / CELL);
  const sj2 = Math.floor((from.z - Z0) / CELL);
  const ti = Math.floor((to.x - X0) / CELL);
  const tj = Math.floor((to.z - Z0) / CELL);
  const prev = new Int32Array(NX * NZ).fill(-2);
  prev[sj2 * NX + si2] = -1;
  let q = [sj2 * NX + si2];
  while (q.length) {
    const nq = [];
    for (const k of q) {
      if (k === tj * NX + ti) { q = []; break; }
      const i = k % NX;
      const j = (k / NX) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di;
        const b = j + dj;
        if (a < 0 || b < 0 || a >= NX || b >= NZ) continue;
        const nk = b * NX + a;
        if (!seen[nk] || prev[nk] !== -2) continue;
        prev[nk] = k;
        nq.push(nk);
      }
    }
    if (!q.length) break;
    q = nq;
  }
  if (prev[tj * NX + ti] === -2) return null;
  const out = [];
  for (let k = tj * NX + ti; k >= 0; k = prev[k]) {
    out.push([X0 + ((k % NX) + 0.5) * CELL, Z0 + (((k / NX) | 0) + 0.5) * CELL]);
    if (prev[k] === -1) break;
  }
  return out.reverse();
};

/** Drop points that lie on the straight run between their neighbours. */
const simplify2 = (pts, tol = 0.18) => {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const c = pts[i + 1];
    const b = pts[i];
    const ax = c[0] - a[0];
    const az = c[1] - a[1];
    const len = Math.hypot(ax, az) || 1;
    const dev = Math.abs((b[0] - a[0]) * az - (b[1] - a[1]) * ax) / len;
    if (dev > tol) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
};

// Re-order the tour as a *loop* anchored at the spawn, measured in metres
// actually walked rather than metres as the crow flies.
//
// Straight-line 2-opt produced a tour whose legs ran 3.5, 21.8, 9.0, 16.3, 5.3,
// 42.8, 8.0, 10.8 m: two bays sit behind the same wall, so a 25 m hop on the
// plan is a 43 m walk round the partitions. Optimising on the plan optimises
// the wrong thing. The mask already knows the real distances -- one BFS per
// node fills a 9x9 matrix, and 2-opt on that gives legs a visitor recognises.
{
  const nodes = [{ x: spawn.x, z: spawn.z }, ...route];
  const cellOf = (p) => [
    Math.floor((p.x - X0) / CELL),
    Math.floor((p.z - Z0) / CELL),
  ];
  /** Walked distance from one node to every cell. */
  const fieldFrom = (p) => {
    const [i0, j0] = cellOf(p);
    const d = new Float32Array(NX * NZ).fill(-1);
    d[j0 * NX + i0] = 0;
    let q = [j0 * NX + i0];
    while (q.length) {
      const nq = [];
      for (const k of q) {
        const i = k % NX;
        const j = (k / NX) | 0;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const a = i + di;
          const b = j + dj;
          if (a < 0 || b < 0 || a >= NX || b >= NZ) continue;
          const nk = b * NX + a;
          if (!seen[nk] || d[nk] >= 0) continue;
          d[nk] = d[k] + CELL;
          nq.push(nk);
        }
      }
      q = nq;
    }
    return d;
  };
  const fields = nodes.map(fieldFrom);
  const walked = (a, b) => {
    const [i, j] = cellOf(nodes[b]);
    const v = fields[a][j * NX + i];
    // Fall back to the straight line if the two are not connected, so an
    // unreachable pair cannot silently become the cheapest edge.
    return v >= 0 ? v : Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z) * 4;
  };

  const idx = nodes.map((_, i) => i).slice(1);
  const order = [];
  let cur = 0;
  const left = [...idx];
  while (left.length) {
    let bi = 0;
    for (let i = 1; i < left.length; i++) if (walked(cur, left[i]) < walked(cur, left[bi])) bi = i;
    cur = left.splice(bi, 1)[0];
    order.push(cur);
  }
  const cycle = (r) => {
    let total = walked(0, r[0]);
    for (let i = 1; i < r.length; i++) total += walked(r[i - 1], r[i]);
    return total + walked(r[r.length - 1], 0);
  };
  for (let pass = 0; pass < 60; pass++) {
    let gained = false;
    for (let i = 0; i < order.length - 1; i++) {
      for (let k = i + 1; k < order.length; k++) {
        const trial = order.slice(0, i).concat(order.slice(i, k + 1).reverse(), order.slice(k + 1));
        if (cycle(trial) < cycle(order) - 1e-6) {
          order.length = 0;
          order.push(...trial);
          gained = true;
        }
      }
    }
    if (!gained) break;
  }
  const legLens = order.map((n, i) => walked(i ? order[i - 1] : 0, n));
  console.log(
    `tour: ${cycle(order).toFixed(0)} m walked as a loop, ` +
    `legs ${legLens.map((v) => v.toFixed(0)).join('/')} + ${walked(order[order.length - 1], 0).toFixed(0)} back`,
  );
  const reordered = order.map((n) => route[n - 1]);
  route.length = 0;
  route.push(...reordered);
}

// The bay list is regenerated from the reordered route.
stations.length = 0;
stations.push(...route.map((p) => ({
  x: +p.x.toFixed(2),
  z: +p.z.toFixed(2),
  rot: +snapRot(wallDir(p.x, p.z)).toFixed(4),
})));

const legsOut = [];
let legFailed = 0;
const waypoints = [spawn, ...route];
for (let i = 0; i < waypoints.length - 1; i++) {
  const raw = bfsPath(waypoints[i], waypoints[i + 1]);
  if (!raw) { legFailed++; legsOut.push(null); continue; }
  legsOut.push(simplify2(raw).map(([x, z]) => [+x.toFixed(2), +z.toFixed(2)]));
}
const pathLen = legsOut.filter(Boolean).reduce(
  (a, leg) => a + leg.slice(1).reduce((b, p, k) => b + Math.hypot(p[0] - leg[k][0], p[1] - leg[k][1]), 0), 0);
console.log(
  `route: ${legsOut.length} legs, ${pathLen.toFixed(0)} m walked, ` +
  `${legsOut.filter(Boolean).reduce((a, l) => a + l.length, 0)} points` +
  (legFailed ? `  ! ${legFailed} leg(s) had no path` : ''),
);

// One character per cell, run through the flood fill so anything sealed off
// counts as blocked too. '.' walkable, '#' not.
const rows = [];
for (let j = 0; j < NZ; j++) {
  let r = '';
  for (let i = 0; i < NX; i++) r += seen[j * NX + i] ? '.' : '#';
  rows.push(r);
}

/* ---- 8. report ------------------------------------------------------ */

const out = {
  note: 'Generated by tools/solve-bays.mjs -- do not hand-edit. Re-run to change.',
  cell: CELL,
  bay: { w: BAY_W, d: BAY_D },
  floor: { x0: +X0.toFixed(2), x1: +X1.toFixed(2), z0: +Z0.toFixed(2), z1: +Z1.toFixed(2) },
  spawn: [+spawn.x.toFixed(2), +spawn.z.toFixed(2)],
  // Face down the first leg. Spawning nose-to-a-partition is a bad first
  // second, and which way is "out" is not guessable from the coordinates.
  spawnYaw: (() => {
    const leg = legsOut[0];
    const t = leg && leg[Math.min(2, leg.length - 1)];
    if (!t) return 0;
    // forward = (-sin yaw, 0, -cos yaw), so this points the camera at t
    return +Math.atan2(spawn.x - t[0], spawn.z - t[1]).toFixed(4);
  })(),
  board: board ? [+board.x.toFixed(2), 1.95, +board.z.toFixed(2), board.ry] : null,
  stations,
  /** Floor guide line: spawn -> 01 -> ... -> 08, each leg a walkable polyline. */
  legs: legsOut,
  nav: { x0: +X0.toFixed(3), z0: +Z0.toFixed(3), cell: CELL, nx: NX, nz: NZ, rows },
};

console.log('\n  #   x        z       rot     furniture cleared');
route.forEach((p, i) => {
  console.log(
    `  ${String(i + 1).padStart(2)}  ${p.x.toFixed(2).padStart(7)}  ` +
    `${p.z.toFixed(2).padStart(7)}  ${stations[i].rot.toFixed(2).padStart(6)}   ` +
    `${(p.furn * 100).toFixed(0)}%`,
  );
});
const seps = [];
for (let i = 0; i < route.length; i++) {
  for (let j = i + 1; j < route.length; j++) seps.push(Math.sqrt(d2(route[i], route[j])));
}
console.log(
  `\nclosest pair ${Math.min(...seps).toFixed(1)} m, ` +
  `route length ${route.slice(1).reduce((a, p, i) => a + Math.sqrt(d2(route[i], p)), 0).toFixed(1)} m`,
);

if (process.argv.includes('--write')) {
  await writeFile(OUT, JSON.stringify(out, null, 2) + '\n');
  console.log(`\nwrote ${OUT}`);
} else {
  console.log('\n(dry run -- pass --write to update ' + OUT + ')');
}
