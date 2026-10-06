/**
 * Where the field's robots get their charge back, and when they have to go.
 *
 * `Energy.js` makes a battery run down honestly; without this it only ever
 * runs down. The operations console answers the other half with the twin's
 * `app/charging-network.ts`, built round 기회충전 (opportunity charging): a
 * top-up in the 20-80 % band buys the most range per minute, and an asset
 * that is standing on a pad anyway charges there instead of being sent away.
 *
 * Ported from the twin, not reinvented:
 *  - stations from the site works, by role: the motor pool is the depot (DC
 *    fast, 4 x 60 kW on a 45 kW supply), the camp a forward pad (AC, 2 x 22 kW
 *    on 30), the range, the relay and the checkpoints opportunity pads
 *    (inductive, 1 bay, 11 or 6 kW); the engage radius is 35 % of the clearing.
 *  - acceptance: constant current at the pack's own C-rate to the 80 % knee,
 *    then a taper (floor 6 %), derated by pack temperature (cold plates
 *    lithium, hot cells are at their limit); the pack heats with 7 % of the
 *    power and cools to ambient.
 *  - the policy: release at 85 % on a depot or pad, 90 % on an opportunity
 *    pad; dispatch when the charge left over the trip to the best station
 *    falls to 12 %; 4 s of standing on a pad engages it.
 *  - stations ranked by time -- travel + wait for a bay + charge -- the
 *    number the choice is actually made on.
 *
 * This app's: the trip is not a straight line at a flat draw. For each
 * station the cheapest way in, in joules, is solved once over the route graph
 * (`RouteGraph.js`) with the energy model's own terms (`Energy.js`: hotel
 * load over the mobility model's time, cost of transport, surface drag for
 * wheels, the real climb of each edge) -- a reverse Dijkstra, so "what does it
 * cost to get home from here" is a lookup at any point, any frame, and the
 * dispatch follows that same cheapest path. A pad is sited on the walk mask:
 * the nearest point of the twin's ring in the clearing (never the centre, where
 * the works stand) with 3 m of open ground round it.
 *
 * The pack ages (`Energy.js`, the twin's Wang et al. model): an aged pack
 * holds fewer kWh, so the same trip is more of it and the reserve trips
 * sooner; charge throughput wears it like discharge does; every plan says
 * what its charge would cost the pack's life, and every charge records what
 * it did.
 *
 * Pure: no three.js, no DOM, no clock.
 */

import { CHASSIS, PACKS, packWh, usableWh, createPackHealth, stepPackHealth, chargeDegradationCost } from './Energy.js';
import { SURFACES } from './FieldAnalysis.js';

const GRAVITY = 9.81;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const POLICY = {
  opportunityCeilingPercent: 90,
  depotCeilingPercent: 85,
  reserveMarginPercent: 12,
  rechargeThresholdPercent: 30,
  engageDwellSeconds: 4,
  dwellSpeedMps: 0.2,
};
export const CV_KNEE_PERCENT = 80;
export const TAPER_FLOOR = 0.06;
const CHARGE_LOSS_FRACTION = 0.07;
const PACK_THERMAL_MASS_J_PER_K_PER_KWH = 6000;
const PACK_COOLING_W_PER_K_PER_KWH = 12;
const ENGAGE_CLEARING_FRACTION = 0.35;

/** The twin's `STATION_TEMPLATES`, by site-work role. */
export const STATION_TEMPLATES = {
  'motor-pool': { kind: 'DEPOT', connector: 'DC_FAST', bays: 4, bayPowerKw: 60, supplyKw: 45, label: '정비반 급속 충전소', offsetFraction: 0.62 },
  camp: { kind: 'FORWARD_PAD', connector: 'AC_STANDARD', bays: 2, bayPowerKw: 22, supplyKw: 30, label: '숙영지 전방 충전대', offsetFraction: 0.62 },
  range: { kind: 'OPPORTUNITY', connector: 'INDUCTIVE', bays: 1, bayPowerKw: 11, supplyKw: 11, label: '사격장 기회충전 패드', offsetFraction: 0.55 },
  relay: { kind: 'OPPORTUNITY', connector: 'INDUCTIVE', bays: 1, bayPowerKw: 6, supplyKw: 6, label: '중계소 기회충전 패드', offsetFraction: 0.5 },
  checkpoint: { kind: 'OPPORTUNITY', connector: 'INDUCTIVE', bays: 1, bayPowerKw: 11, supplyKw: 11, label: '검문소 기회충전 패드', offsetFraction: 0.5 },
};
export const CONNECTOR_KO = { DC_FAST: 'DC 급속', AC_STANDARD: 'AC 표준', INDUCTIVE: '무선' };

/* ---- the pack ------------------------------------------------------------ */

export const packKwh = (id) => packWh(id) / 1000;
export const packChargeCRate = (id) => PACKS[id].chargingCurrentA / PACKS[id].capacityAh;

export function thermalDerate(tempC) {
  if (tempC <= 0) return 0.05;
  if (tempC < 12) return 0.05 + (tempC / 12) * 0.95;
  if (tempC <= 40) return 1;
  if (tempC >= 58) return 0;
  return clamp(1 - (tempC - 40) / 18, 0, 1);
}

/** What the pack takes now, kW: constant current to the knee, then a taper, derated by temperature. */
export function chargeAcceptanceKw(id, socPercent, tempC = 25) {
  const soc = clamp(socPercent, 0, 100);
  if (soc >= 100) return 0;
  const cc = packKwh(id) * packChargeCRate(id);
  const taper = soc <= CV_KNEE_PERCENT ? 1 : clamp((100 - soc) / (100 - CV_KNEE_PERCENT), TAPER_FLOOR, 1);
  return Math.max(0, cc * taper * thermalDerate(tempC));
}

export function stepPackTemperature(id, tempC, powerKw, ambientC, dt) {
  const cap = Math.max(0.05, packKwh(id));
  const heat = Math.max(0, powerKw) * 1000 * CHARGE_LOSS_FRACTION;
  const cool = cap * PACK_COOLING_W_PER_K_PER_KWH * (tempC - ambientC);
  return tempC + ((heat - cool) * dt) / (cap * PACK_THERMAL_MASS_J_PER_K_PER_KWH);
}

/** Minutes from one charge to another at the acceptance curve, one point at a time (a point of an aged pack is fewer kWh). */
export function chargeMinutes(id, from, to, limitKw, tempC = 25, health = null) {
  const kwh = usableWh(id, health) / 1000;
  let min = 0;
  for (let soc = clamp(from, 0, 100); soc < clamp(to, 0, 100); soc += 1) {
    const kw = Math.min(limitKw, chargeAcceptanceKw(id, soc, tempC));
    if (kw <= 0) return Infinity;
    min += ((kwh * 0.01) / kw) * 60;
  }
  return min;
}

/* ---- the stations -------------------------------------------------------- */

/**
 * A station per site work, the pad on the walk mask: the nearest point on the
 * twin's ring inside the clearing (24 bearings at 55-100 % of the pad offset)
 * with 3 m of open ground round it (1.5 m if none has), so a robot can be
 * routed onto it and it does not stand among the works.
 * @param {Array<{id:string, role:string, ko:string, x:number, z:number, r:number}>} places
 * @param {{walkable:(x:number,z:number)=>boolean}} mask
 */
export function deriveChargingStations(places, mask) {
  const counters = {};
  const out = [];
  for (const p of places) {
    const t = STATION_TEMPLATES[p.role];
    if (!t) continue;
    const clearing = Math.max(4, p.r || 12);
    // Open ground for `r` metres round, on the walk mask (twelve bearings).
    const room = (x, z, r) => mask.walkable(x, z) && Array.from({ length: 12 }, (_, k) => (k * Math.PI) / 6).every((a) => mask.walkable(x + Math.cos(a) * r, z + Math.sin(a) * r) && mask.walkable(x + Math.cos(a) * r * 0.5, z + Math.sin(a) * r * 0.5));
    // Not the centre: the ingest put the works there. The twin's ring, nearest first.
    const ring = [];
    for (const f of [0.55, 0.7, 0.85, 1]) {
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        const r = clearing * t.offsetFraction * f;
        ring.push({ x: p.x + Math.cos(a) * r, z: p.z + Math.sin(a) * r });
      }
    }
    const pad = ring.find((c) => room(c.x, c.z, 3)) ?? ring.find((c) => room(c.x, c.z, 1.5)) ?? null;
    if (!pad) continue;
    const seq = (counters[t.kind] = (counters[t.kind] ?? 0) + 1);
    const prefix = t.kind === 'DEPOT' ? 'CHG-DEPOT' : t.kind === 'FORWARD_PAD' ? 'CHG-FWD' : 'CHG-OPP';
    out.push({
      id: `${prefix}-${String(seq).padStart(2, '0')}`,
      name: p.role === 'checkpoint' ? `${t.label} ${seq}` : t.label,
      kind: t.kind,
      connector: t.connector,
      x: pad.x,
      z: pad.z,
      bays: t.bays,
      bayPowerKw: t.bayPowerKw,
      supplyKw: t.supplyKw,
      engageRadiusM: clearing * ENGAGE_CLEARING_FRACTION,
      place: p.id,
    });
  }
  return out;
}

/* ---- the way home, in joules ---------------------------------------------- */

/**
 * For one station: the cheapest energy from every graph node to it, the time
 * that path takes, and the next node along it. Reverse Dijkstra over the
 * route graph with each edge priced in the direction of travel.
 * @param {ReturnType<import('./RouteGraph.js').buildRouteGraph>} graph
 */
export function energyFieldTo(graph, field, station, surfaceAt = (x, z) => field.surfaceAt(x, z)) {
  const id = graph.platform;
  const ch = CHASSIS[id];
  const w = ch.massKg * GRAVITY;
  const n = graph.nodes.length;
  const y = Float64Array.from(graph.nodes, (nd) => field.groundY(nd.x, nd.z));
  const J = new Float64Array(n).fill(Infinity);
  const S = new Float64Array(n).fill(Infinity);
  const next = new Int32Array(n).fill(-1);
  let goal = -1;
  let best = Infinity;
  for (const nd of graph.nodes) {
    const d = (nd.x - station.x) ** 2 + (nd.z - station.z) ** 2;
    if (d < best) {
      best = d;
      goal = nd.i;
    }
  }
  if (goal < 0) return null;
  const edgeCost = (e, from) => {
    const mx = (e.ax + e.bx) / 2;
    const mz = (e.az + e.bz) / 2;
    const v = graph.speedAt(mx, mz);
    if (!(v > 0)) return null;
    const to = e.a === from ? e.b : e.a;
    const sec = e.distanceM / Math.max(0.05, v);
    const drag = ch.wheeled ? Math.max(0, (SURFACES[surfaceAt(mx, mz)] || SURFACES.terrain).rollingResistance - SURFACES.road.rollingResistance) : 0;
    return { sec, j: ch.idleW * sec + (ch.cot + drag) * w * e.distanceM + w * Math.max(0, y[to] - y[from]) };
  };
  // Settle from the station outwards; each relaxation prices the edge as
  // walked *towards* the station (from the neighbour to the settled node).
  const heap = [[0, goal]];
  J[goal] = 0;
  S[goal] = 0;
  const done = new Uint8Array(n);
  const push = (k, v) => {
    heap.push([k, v]);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [c, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    for (const ei of graph.adj[u]) {
      const e = graph.edges[ei];
      const v = e.a === u ? e.b : e.a;
      if (done[v]) continue;
      const k = edgeCost(e, v);
      if (!k) continue;
      if (c + k.j < J[v]) {
        J[v] = c + k.j;
        S[v] = S[u] + k.sec;
        next[v] = u;
        push(J[v], v);
      }
    }
  }
  const nearest = (x, z) => {
    let bi = -1;
    let bd = Infinity;
    for (const nd of graph.nodes) {
      const d = (nd.x - x) ** 2 + (nd.z - z) ** 2;
      if (d < bd) {
        bd = d;
        bi = nd.i;
      }
    }
    return bi;
  };
  return {
    station,
    platform: id,
    /** Wh and seconds to get to the station from (x, z), or null when it cannot. */
    costFrom(x, z) {
      const i = nearest(x, z);
      return i < 0 || !Number.isFinite(J[i]) ? null : { wh: J[i] / 3600, seconds: S[i], node: i };
    },
    /** The cheapest path from (x, z) to the pad, as [x, z] points. */
    pathFrom(x, z) {
      let i = nearest(x, z);
      if (i < 0 || !Number.isFinite(J[i])) return null;
      const pts = [[x, z]];
      for (let guard = 0; i >= 0 && guard < n; guard++) {
        pts.push([graph.nodes[i].x, graph.nodes[i].z]);
        if (i === goal) break;
        i = next[i];
      }
      pts.push([station.x, station.z]);
      return pts;
    },
  };
}

/**
 * Every station the unit can reach, cheapest in time first: travel + wait
 * for a bay + charge to the release target. One the unit cannot reach with
 * the charge it has is not an expensive option, it is not an option.
 * @param {{kind:string, soc:number, x:number, z:number}} unit
 * @param {Array<ReturnType<typeof energyFieldTo>>} fields
 * @param {(stationId:string)=>number} busyBays
 */
export function rankStations(unit, fields, busyBays = () => 0, tempC = 25) {
  const out = [];
  for (const f of fields) {
    const s = f.station;
    const onPad = Math.hypot(unit.x - s.x, unit.z - s.z) <= s.engageRadiusM;
    const cost = onPad ? { wh: 0, seconds: 0 } : f.costFrom(unit.x, unit.z);
    if (!cost) continue;
    const costPercent = (cost.wh / usableWh(unit.kind, unit.health)) * 100;
    const margin = unit.soc - costPercent;
    if (margin <= 0 && !onPad) continue;
    const target = s.kind === 'OPPORTUNITY' ? POLICY.opportunityCeilingPercent : POLICY.depotCeilingPercent;
    const limit = Math.min(s.bayPowerKw, s.supplyKw);
    const charge = chargeMinutes(unit.kind, Math.max(0, margin), target, limit, tempC, unit.health);
    // What this plan's charge costs the pack's life, at the rate this bay would deliver.
    const cRate = Math.min(limit, chargeAcceptanceKw(unit.kind, Math.max(0, margin), tempC)) / packKwh(unit.kind);
    const degradationPercent = chargeDegradationCost(unit.kind, unit.health ?? createPackHealth(), Math.max(0, margin), target, cRate, tempC);
    const wait = busyBays(s.id) >= s.bays ? charge : 0;
    out.push({ station: s, onPad, costPercent, marginPercent: margin, travelMinutes: cost.seconds / 60, waitMinutes: wait, chargeMinutes: charge, totalMinutes: cost.seconds / 60 + wait + charge, targetPercent: target, limitKw: limit, degradationPercent });
  }
  out.sort((a, b) => a.totalMinutes - b.totalMinutes || (a.station.id < b.station.id ? -1 : 1));
  return out;
}

export const SESSION_CODES = { EN_ROUTE: 1, QUEUED: 2, CHARGING: 3, RETURNING: 4 };
export const SESSION_KO = { EN_ROUTE: '충전소 이동', QUEUED: '대기', CHARGING: '충전 중', RETURNING: '복귀' };

/**
 * One robot's charging, start to finish. The caller owns the body (`go`,
 * `home`) and the pack (`soc` get/set); this decides when to go, where, how
 * fast the charge comes back and when to release.
 */
export class ChargeController {
  /**
   * @param {{kind:string, fields:()=>Array, soc:()=>number, addSoc:(pct:number)=>void, position:()=>{x:number,z:number}, go:(path:Array, why:string)=>void, home:()=>void, arrived:()=>boolean, busy:()=>boolean, ambientC:()=>number, onEvent:(e:object)=>void}} io
   */
  constructor(io) {
    this.io = io;
    this.kind = io.kind;
    this.session = null;
    this.packTempC = null;
    this.dwell = 0;
    this._last = null;
    this._checkT = 0;
  }

  get state() {
    return this.session?.state ?? null;
  }

  /** Is this robot tied up with its charge (not free for other work)? */
  get engaged() {
    return !!this.session;
  }

  /** The figure the trigger reads: charge left over the cheapest trip to a station. */
  reserve() {
    const p = this.io.position();
    const r = rankStations({ kind: this.kind, soc: this.io.soc(), x: p.x, z: p.z, health: this.io.health?.() }, this.io.fields(), () => 0, this.packTempC ?? this.io.ambientC());
    let best = null;
    for (const x of r) if (!best || x.marginPercent > best.marginPercent) best = x;
    return { best, ranked: r };
  }

  _open(rank, trigger, path) {
    const h0 = this.io.health?.()?.healthFraction ?? 1;
    this.session = { state: 'EN_ROUTE', trigger, station: rank.station, targetPercent: rank.targetPercent, limitKw: rank.limitKw, startPercent: this.io.soc(), deliveredKwh: 0, chargeS: 0, peakTempC: this.packTempC ?? this.io.ambientC(), health0: h0, ah: 0, ahT: 0 };
    this.io.onEvent({ kind: 'OPENED', trigger, station: rank.station.id, name: rank.station.name, soc: Math.round(this.io.soc() * 10) / 10, trip_pct: Math.round(rank.costPercent * 10) / 10, margin_pct: Math.round(rank.marginPercent * 10) / 10, total_min: Math.round(rank.totalMinutes * 10) / 10, health_pct: Math.round(h0 * 10000) / 100, plan_fade_pct: rank.degradationPercent != null ? Number(rank.degradationPercent.toPrecision(3)) : null });
    if (path) this.io.go(path, 'charge');
  }

  /** Force a dispatch now (the operator, or a test). */
  dispatch(trigger = 'OPERATOR') {
    if (this.session || this.io.busy()) return false;
    const p = this.io.position();
    const { ranked } = this.reserve();
    const pick = ranked.find((r) => !r.onPad) ?? ranked[0];
    // Nothing to put back: a pack already over the release target is not sent.
    if (!pick || this.io.soc() >= pick.targetPercent) return false;
    const f = this.io.fields().find((x) => x.station.id === pick.station.id);
    this._open(pick, trigger, pick.onPad ? null : f.pathFrom(p.x, p.z));
    if (pick.onPad) this.session.state = 'CHARGING';
    return true;
  }

  step(dt) {
    if (!(dt > 0)) return;
    const io = this.io;
    const amb = io.ambientC();
    if (this.packTempC === null) this.packTempC = amb;
    const p = io.position();
    const speed = this._last ? Math.hypot(p.x - this._last.x, p.z - this._last.z) / dt : 0;
    this._last = { x: p.x, z: p.z };
    const s = this.session;
    if (!s) {
      this.packTempC = stepPackTemperature(this.kind, this.packTempC, 0, amb, dt);
      if (io.busy()) return;
      // 기회충전: standing on a pad anyway engages it.
      this.dwell = speed < POLICY.dwellSpeedMps ? this.dwell + dt : 0;
      if (this.dwell >= POLICY.engageDwellSeconds && io.soc() < POLICY.opportunityCeilingPercent) {
        const pad = io.fields().map((f) => f.station).find((st) => Math.hypot(p.x - st.x, p.z - st.z) <= st.engageRadiusM);
        if (pad) {
          const target = pad.kind === 'OPPORTUNITY' ? POLICY.opportunityCeilingPercent : POLICY.depotCeilingPercent;
          this._open({ station: pad, targetPercent: target, limitKw: Math.min(pad.bayPowerKw, pad.supplyKw), costPercent: 0, marginPercent: io.soc(), totalMinutes: 0 }, 'OPPORTUNITY', null);
          this.session.state = 'CHARGING';
          io.onEvent({ kind: 'STARTED', station: pad.id, soc: Math.round(io.soc() * 10) / 10 });
          return;
        }
      }
      // The point of no return, checked twice a second: go when the charge
      // left over the cheapest trip falls to the reserve margin.
      this._checkT += dt;
      if (this._checkT < 0.5) return;
      this._checkT = 0;
      const { best } = this.reserve();
      if (best && best.marginPercent <= POLICY.reserveMarginPercent) {
        const pick = this.reserve().ranked.find((r) => !r.onPad && r.marginPercent > 0) ?? best;
        const f = io.fields().find((x) => x.station.id === pick.station.id);
        this._open(pick, 'RESERVE', f.pathFrom(p.x, p.z));
      }
      return;
    }
    if (s.state === 'EN_ROUTE') {
      if (io.arrived() || Math.hypot(p.x - s.station.x, p.z - s.station.z) <= Math.min(1, s.station.engageRadiusM)) {
        s.state = 'CHARGING';
        io.onEvent({ kind: 'ARRIVED', station: s.station.id, soc: Math.round(io.soc() * 10) / 10 });
        io.onEvent({ kind: 'STARTED', station: s.station.id, soc: Math.round(io.soc() * 10) / 10 });
      }
      this.packTempC = stepPackTemperature(this.kind, this.packTempC, 0, amb, dt);
      return;
    }
    if (s.state === 'CHARGING') {
      const kw = Math.min(s.limitKw, chargeAcceptanceKw(this.kind, io.soc(), this.packTempC));
      const pct = ((kw * dt) / 3600 / (usableWh(this.kind, io.health?.()) / 1000)) * 100;
      io.addSoc(pct);
      s.deliveredKwh += (kw * dt) / 3600;
      // The charge wears the pack: fold its ampere-hours in every few seconds.
      if (io.health && io.setHealth) {
        s.ah += (kw * 1000 * dt) / PACKS[this.kind].voltageV / 3600;
        s.ahT += dt;
        if (s.ahT >= 5) {
          io.setHealth(stepPackHealth(this.kind, io.health(), { ampereHours: s.ah, cRate: kw / packKwh(this.kind), temperatureC: this.packTempC, depthOfDischarge: (100 - s.startPercent) / 100 }));
          s.ah = 0;
          s.ahT = 0;
        }
      }
      s.chargeS += dt;
      this.packTempC = stepPackTemperature(this.kind, this.packTempC, kw, amb, dt);
      s.peakTempC = Math.max(s.peakTempC, this.packTempC);
      if (io.soc() >= s.targetPercent || kw <= 0) {
        const h1 = io.health?.()?.healthFraction ?? 1;
        io.onEvent({ kind: 'COMPLETED', station: s.station.id, soc: Math.round(io.soc() * 10) / 10, delivered_kwh: Math.round(s.deliveredKwh * 1000) / 1000, minutes: Math.round((s.chargeS / 60) * 10) / 10, peak_temp_c: Math.round(s.peakTempC * 10) / 10, health_pct: Math.round(h1 * 10000) / 100, session_fade_pct: Number(((s.health0 - h1) * 100).toPrecision(3)) });
        s.state = 'RETURNING';
        io.home();
      }
      return;
    }
    if (s.state === 'RETURNING' && io.arrived()) {
      io.onEvent({ kind: 'RETURNED', station: s.station.id, soc: Math.round(io.soc() * 10) / 10 });
      this.session = null;
      this.dwell = 0;
    }
  }

  /** For the frame: [session code (0 none), charge % x10, pack temp x10]. */
  codes() {
    return [this.session ? SESSION_CODES[this.session.state] : 0, Math.round(this.io.soc() * 10), Math.round((this.packTempC ?? 25) * 10)];
  }
}
