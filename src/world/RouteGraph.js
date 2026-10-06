/**
 * Mission routes across the 양평 field: which way each platform should go
 * between the named places, and what that way costs.
 *
 * The guide ribbon already walks the twin's route *time* for one platform on
 * the 0.5 m walk mask -- right for the last hundred metres to a bay, wrong as a
 * plan, because a unit crossing a training area takes the road until the road
 * stops being useful and stays where it can still be commanded. The operations
 * console plans that with the twin's `app/route-graph.ts`; a mission recorded
 * here should be laid against the same route.
 *
 * Ported from the twin, not reinvented: the Nav2 Route Server arrangement
 * (Macenski, `nav2_route`) -- a coarse lattice of the cells the platform can be
 * on, eight-connected, each edge measured for distance, steepest grade and
 * road share, and scored by a list of scorers that each return **seconds** (or
 * veto): traversal time at the mobility model's speed-made-good, 0.06 s per
 * off-road metre, 0.9 s per link-quality point below direct, and a ceiling at
 * 85 % of the platform's gradeability. Dijkstra, not A*, for the twin's reason:
 * a radio shadow has no admissible distance heuristic.
 *
 * This app's: the lattice is in the field's true metres (3 m, the twin's 24
 * cells over its 2.9 km AO would be 8 m cells here and miss the road), the
 * search keeps a binary heap rather than scanning the frontier, a NO-GO cell
 * the traversability filters found (a road-deck break) vetoes like any other,
 * and a plan is assessed with the rest of this field's models -- the energy it
 * costs (`Energy.js`), the worst footing on it (`traversabilityAlong`) and the
 * worst link it crosses.
 *
 * Pure module: no three.js, no DOM, no clock.
 */

import { PLATFORMS, traversabilityAlong, MIN_DIRECT_LINK_QUALITY } from './FieldAnalysis.js';
import { routeEnergy } from './Energy.js';

export const ROUTE_CELL_M = 3;

/* ---- scorers: seconds, or undefined to veto -------------------------- */

export const traversalScorer = {
  id: 'TRAVERSAL',
  score: (edge, ctx) => {
    const v = ctx.speedAt((edge.ax + edge.bx) / 2, (edge.az + edge.bz) / 2);
    return v > 0 ? edge.distanceM / Math.max(0.05, v) : undefined;
  },
};
export const roadScorer = (secondsPerOffRoadM = 0.06) => ({
  id: 'ROAD',
  score: (edge) => edge.distanceM * (1 - edge.roadRatio) * secondsPerOffRoadM,
});
export const linkScorer = (secondsPerPoint = 0.9) => ({
  id: 'LINK',
  score: (edge, ctx) => (ctx.linkAt ? Math.max(0, MIN_DIRECT_LINK_QUALITY - Math.min(ctx.linkAt(edge.a), ctx.linkAt(edge.b))) * secondsPerPoint : 0),
});
export const gradeCeilingScorer = (share = 0.85) => ({
  id: 'GRADE',
  score: (edge, ctx) => (edge.maxGrade > ctx.platform.maxGrade * share ? undefined : 0),
});
export const DEFAULT_SCORERS = [traversalScorer, roadScorer(), gradeCeilingScorer()];
export const MISSION_SCORERS = [traversalScorer, roadScorer(), linkScorer(), gradeCeilingScorer()];

/* ---- the graph ---------------------------------------------------------- */

/**
 * Lattice nodes on the cells a platform can stand on (its mobility raster,
 * which now carries the step NO-GO too), edges to the eight neighbours.
 * @param {import('./FieldAnalysis.js').FieldAnalysis} analysis
 */
export function buildRouteGraph(analysis, platformId, { cell = ROUTE_CELL_M, key = 'dry' } = {}) {
  const f = analysis.field;
  const b = f.bounds;
  const mob = analysis.mobilityMap(platformId, key);
  const look = (x, z) => {
    const c = Math.min(mob.nx - 1, Math.max(0, Math.round((x - b.minX) / mob.cell)));
    const r = Math.min(mob.nz - 1, Math.max(0, Math.round((z - b.minZ) / mob.cell)));
    return r * mob.nx + c;
  };
  const nx = Math.floor(f.w / cell);
  const nz = Math.floor(f.d / cell);
  const id = new Int32Array(nx * nz).fill(-1);
  const nodes = [];
  for (let r = 0; r < nz; r++) {
    for (let c = 0; c < nx; c++) {
      const x = b.minX + (c + 0.5) * cell;
      const z = b.minZ + (r + 0.5) * cell;
      if (mob.cls[look(x, z)] === 2) continue;
      id[r * nx + c] = nodes.length;
      nodes.push({ i: nodes.length, x, z, onRoad: f.surfaceAt(x, z) === 'road' });
    }
  }
  const edges = [];
  const adj = nodes.map(() => []);
  for (let r = 0; r < nz; r++) {
    for (let c = 0; c < nx; c++) {
      const a = id[r * nx + c];
      if (a < 0) continue;
      for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr >= nz || cc < 0 || cc >= nx) continue;
        const o = id[rr * nx + cc];
        if (o < 0) continue;
        const e = measureEdge(f, nodes[a], nodes[o]);
        // A NO-GO cell between two good ones (a deck edge, a cut bank) is
        // still a wall: the edge is dropped, not just charged.
        if (edgeCrossesNoGo(mob, look, nodes[a], nodes[o])) continue;
        adj[a].push(edges.length);
        adj[o].push(edges.length);
        edges.push(e);
      }
    }
  }
  return {
    platform: platformId,
    key,
    cell,
    nodes,
    edges,
    adj,
    speedAt: (x, z) => {
      const i = look(x, z);
      return mob.cls[i] === 2 ? 0 : (mob.ratio[i] / 100) * PLATFORMS[platformId].maxSpeedMps;
    },
  };
}

function edgeCrossesNoGo(mob, look, a, b) {
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (mob.cell * 0.5)));
  for (let k = 1; k < n; k++) if (mob.cls[look(a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n)] === 2) return true;
  return false;
}

/** Walk an edge: distance over the ground, steepest grade, share on the road. */
export function measureEdge(field, a, b) {
  const span = Math.hypot(b.x - a.x, b.z - a.z);
  const steps = Math.max(2, Math.round(span / field.cell));
  const run = span / steps;
  let prev = field.groundY(a.x, a.z);
  let maxGrade = 0;
  let road = 0;
  let dist = 0;
  for (let k = 1; k <= steps; k++) {
    const x = a.x + ((b.x - a.x) * k) / steps;
    const z = a.z + ((b.z - a.z) * k) / steps;
    const y = field.groundY(x, z);
    maxGrade = Math.max(maxGrade, Math.abs(y - prev) / run);
    dist += Math.hypot(run, y - prev);
    prev = y;
    if (field.surfaceAt(x, z) === 'road') road++;
  }
  return { a: a.i, b: b.i, ax: a.x, az: a.z, bx: b.x, bz: b.z, distanceM: dist, maxGrade, roadRatio: road / steps };
}

export function nearestNode(graph, x, z) {
  let best = null;
  let d = Infinity;
  for (const n of graph.nodes) {
    const e = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (e < d) {
      d = e;
      best = n;
    }
  }
  return best;
}

/* ---- the search --------------------------------------------------------- */

/**
 * Dijkstra over the scored graph, from (x, z) to (x, z), both snapped to the
 * nearest node. `linkAt(nodeIndex)` feeds the LINK scorer when it is used.
 * @returns {null | {nodes:number[], waypoints:Array<[number,number]>, distanceM:number, costS:number, roadRatio:number, maxGrade:number, breakdown:Record<string,number>}}
 */
export function planRoute(graph, from, to, { scorers = DEFAULT_SCORERS, linkAt = null } = {}) {
  const s = nearestNode(graph, from.x, from.z);
  const g = nearestNode(graph, to.x, to.z);
  if (!s || !g) return null;
  const ctx = { platform: PLATFORMS[graph.platform], speedAt: graph.speedAt, linkAt };
  const n = graph.nodes.length;
  const cost = new Float64Array(n).fill(Infinity);
  const prevEdge = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const edgeCost = new Map();
  const heap = new MinHeap();
  cost[s.i] = 0;
  heap.push(0, s.i);
  while (heap.size) {
    const [c, u] = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === g.i) break;
    for (const ei of graph.adj[u]) {
      const e = graph.edges[ei];
      const v = e.a === u ? e.b : e.a;
      if (done[v]) continue;
      let parts = edgeCost.get(ei);
      if (parts === undefined) {
        parts = { total: 0, by: {} };
        for (const sc of scorers) {
          const val = sc.score(e, ctx);
          if (val === undefined) {
            parts = null;
            break;
          }
          parts.by[sc.id] = val;
          parts.total += val;
        }
        edgeCost.set(ei, parts);
      }
      if (!parts) continue;
      if (c + parts.total < cost[v]) {
        cost[v] = c + parts.total;
        prevEdge[v] = ei;
        heap.push(cost[v], v);
      }
    }
  }
  if (!Number.isFinite(cost[g.i])) return null;
  const nodes = [g.i];
  const breakdown = {};
  let dist = 0;
  let road = 0;
  let maxGrade = 0;
  for (let u = g.i; prevEdge[u] >= 0; ) {
    const e = graph.edges[prevEdge[u]];
    dist += e.distanceM;
    road += e.distanceM * e.roadRatio;
    maxGrade = Math.max(maxGrade, e.maxGrade);
    for (const [k, v] of Object.entries(edgeCost.get(prevEdge[u]).by)) breakdown[k] = (breakdown[k] || 0) + v;
    u = e.a === u ? e.b : e.a;
    nodes.push(u);
  }
  nodes.reverse();
  return {
    platform: graph.platform,
    nodes,
    waypoints: nodes.map((i) => [graph.nodes[i].x, graph.nodes[i].z]),
    distanceM: dist,
    costS: cost[g.i],
    roadRatio: dist > 0 ? road / dist : 0,
    maxGrade,
    breakdown,
  };
}

/** The corners of a dense node path, the twin's `thinCorridor`: the information is in the turns. */
export function thinCorridor(points, maxStops) {
  if (points.length <= 2) return [...points];
  const kept = points
    .slice(1, -1)
    .map((p, i) => {
      const a = points[i];
      const c = points[i + 2];
      let turn = Math.abs(Math.atan2(c[1] - p[1], c[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]));
      if (turn > Math.PI) turn = 2 * Math.PI - turn;
      return { p, i: i + 1, turn };
    })
    .filter((e) => e.turn > 0.25)
    .sort((x, y) => y.turn - x.turn)
    .slice(0, Math.max(0, maxStops - 1))
    .sort((x, y) => x.i - y.i)
    .map((e) => e.p);
  return [...kept, points[points.length - 1]];
}

/**
 * What a plan means for the platform: the twin's ETA and cost breakdown, and
 * this field's energy, worst footing and worst link along it.
 * @param {import('./FieldAnalysis.js').FieldAnalysis} analysis
 */
export function assessRoute(analysis, plan) {
  if (!plan) return null;
  const f = analysis.field;
  const energy = routeEnergy(f, plan.waypoints, plan.platform, (x, z) => analysis.surfaceAt(x, z));
  let minTrav = 1;
  let trav = 'slope';
  let worstLink = 100;
  for (let i = 1; i < plan.waypoints.length; i++) {
    const [ax, az] = plan.waypoints[i - 1];
    const [bx, bz] = plan.waypoints[i];
    const t = traversabilityAlong(f, { x: ax, z: az }, { x: bx, z: bz }, plan.platform, 6);
    if (t.minIndex < minTrav) {
      minTrav = t.minIndex;
      trav = t.limiting;
    }
  }
  for (const [x, z] of plan.waypoints) worstLink = Math.min(worstLink, analysis.linkToRelay(x, z)?.quality ?? 100);
  const r = (v, k = 10) => Math.round(v * k) / k;
  return {
    platform: plan.platform,
    distance_m: r(plan.distanceM),
    eta_s: Math.round(plan.breakdown.TRAVERSAL ?? plan.costS),
    cost_s: Math.round(plan.costS),
    breakdown_s: Object.fromEntries(Object.entries(plan.breakdown).map(([k, v]) => [k, Math.round(v)])),
    road_pct: Math.round(plan.roadRatio * 100),
    max_grade_pct: Math.round(plan.maxGrade * 100),
    wh: r(energy.wh),
    soc_pct: r(energy.socPct, 100),
    min_trav: r(minTrav, 100),
    trav_limit: trav,
    worst_link: worstLink,
    stops: thinCorridor(plan.waypoints, 8).map(([x, z]) => [r(x), r(z)]),
  };
}

/** A binary heap keyed on cost. */
class MinHeap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(k, v) {
    const a = this.k;
    const b = this.v;
    let i = a.length;
    a.push(k);
    b.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p] <= a[i]) break;
      [a[p], a[i]] = [a[i], a[p]];
      [b[p], b[i]] = [b[i], b[p]];
      i = p;
    }
  }
  pop() {
    const a = this.k;
    const b = this.v;
    const top = [a[0], b[0]];
    const lk = a.pop();
    const lv = b.pop();
    if (a.length) {
      a[0] = lk;
      b[0] = lv;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l] < a[m]) m = l;
        if (r < a.length && a[r] < a[m]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        [b[m], b[i]] = [b[i], b[m]];
        i = m;
      }
    }
    return top;
  }
}
