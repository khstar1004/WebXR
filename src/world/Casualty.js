/**
 * KASROS on the 양평 field: a soldier goes down, and a robot has to carry a
 * medical kit to them across this ground.
 *
 * The operations console runs this as the twin's `app/casualty-response.ts`:
 * the request lands on a *person* standing on the site, not on bare ground;
 * the responder is the best platform class that can carry a kit, nearest
 * first, with charge to spare; the operator authorises the move; arrival is
 * measured from the responder's own position against a handover radius, never
 * assumed from a timer. Here the people are the field's own moving soldiers
 * (`Actors.js`), the robot that answers is the patrol quadruped actually
 * leaving its round, and "the router refused" is not something discovered
 * after the goal is issued -- the twin's route server (`RouteGraph.js`) says
 * up front whether the platform can get there, so a refusal walks the
 * approach ring and then the roster exactly as the twin's does.
 *
 * Ported: the state machine (REPORTED / ASSIGNED / EN_ROUTE / ONSCENE), the
 * person profiles and the 6.4 kg kit, the responder preference (quadruped,
 * humanoid, wheeled; nothing that cannot hand a kit over) and the 25 % charge
 * floor, the approach ring tried before an asset is written off, the measured
 * closing rate (EMA 0.3, no ETA under 0.4 m/s, samples over 10 s apart are a
 * pause), and the banner wording. This app's: everything in true metres --
 * the twin's 7 % handover ring is ~200 m of its scaled AO; here the responder
 * stands beside the casualty, so 2.5 m, with the approach ring at 1.2 and 2.2 m.
 *
 * Pure: no three.js, no DOM; every entry point takes the time.
 */

export const HANDOVER_RADIUS_M = 2.5;
export const APPROACH_RADII_M = [1.2, 2.2];
export const APPROACH_BEARINGS = 8;
export const MIN_RESPONDER_BATTERY = 25;
export const CLOSING_EMA_ALPHA = 0.3;
export const CLOSING_MIN_MPS = 0.4;
export const CLOSING_MAX_GAP_MS = 10000;
export const MEDICAL_KIT = { name: '응급의료키트', massKg: 6.4 };
export const STATE_CODES = { REPORTED: 0, ASSIGNED: 1, EN_ROUTE: 2, ONSCENE: 3 };

const PERSON_PROFILES = {
  'SQD-1': { triage: '긴급', injury: '미상 인원 외상 · 대량 출혈 의심 · 자력 이동 불가' },
};
const DEFAULT_PROFILE = { triage: '응급', injury: '인원 부상 · 자력 이동 불가' };
export const RESPONDER_PREFERENCE = { QUADRUPED: 0, HUMANOID: 1, UGV: 2 };
const RESPONDER_REASONS = {
  QUADRUPED: '4족 보행 · 야지·계단 접근 가능',
  HUMANOID: '2족 보행 · 좁은 통로 접근 가능',
  UGV: '차륜 주행 · 도로 접근 구간 우선',
};

const r1 = (v) => Math.round(v * 10) / 10;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** A casualty site on a person: where they are, and the ring a responder may stand on. */
export function casualtySite(person) {
  const candidates = APPROACH_RADII_M.flatMap((r) =>
    Array.from({ length: APPROACH_BEARINGS }, (_, k) => {
      const b = (k / APPROACH_BEARINGS) * Math.PI * 2;
      return { x: person.x + Math.cos(b) * r, z: person.z + Math.sin(b) * r };
    }),
  );
  return { id: `CAS-${person.id}`, personId: person.id, name: person.name, position: { x: person.x, z: person.z }, candidates, handoverRadiusM: HANDOVER_RADIUS_M };
}

/** The next request; `sequence` walks the people so a rehearsal replays identically. */
export function openCasualtyEvent(people, sequence, atMs) {
  if (!people.length) return null;
  const person = people[((sequence % people.length) + people.length) % people.length];
  const profile = PERSON_PROFILES[person.id] ?? DEFAULT_PROFILE;
  return {
    id: `KASROS-MED-${String(sequence + 1).padStart(3, '0')}`,
    site: casualtySite(person),
    reportedAt: atMs,
    triage: profile.triage,
    injury: profile.injury,
    patients: 1,
    payload: MEDICAL_KIT,
    state: 'REPORTED',
  };
}

/**
 * Who goes: platform class first (it decides whether the delivery can happen),
 * then distance, among assets that are ready, not refused, with charge.
 * @param {Array<{id:string,name:string,kind:string,battery:number,ready:boolean,position:{x:number,z:number}}>} candidates
 */
export function selectMedicalResponder(candidates, event) {
  const refused = new Set(event.refusedBy ?? []);
  const ok = candidates.filter((c) => RESPONDER_PREFERENCE[c.kind] !== undefined && !refused.has(c.id) && c.ready && c.battery >= MIN_RESPONDER_BATTERY);
  if (!ok.length) return null;
  ok.sort((a, b) => RESPONDER_PREFERENCE[a.kind] - RESPONDER_PREFERENCE[b.kind] || dist(a.position, event.site.position) - dist(b.position, event.site.position) || (a.id < b.id ? -1 : 1));
  const c = ok[0];
  return { unitId: c.id, unitName: c.name, kind: c.kind, distanceM: r1(dist(c.position, event.site.position)), reason: RESPONDER_REASONS[c.kind] };
}

export function assignCasualtyResponder(event, choice, atMs) {
  if (event.state === 'ONSCENE') return event;
  return { ...event, state: 'ASSIGNED', responderId: choice.unitId, responderName: choice.unitName, responderKind: choice.kind, assignedAt: atMs, remainingM: choice.distanceM };
}

export function markCasualtyDispatched(event, atMs) {
  if (event.state === 'ONSCENE') return event;
  return { ...event, state: 'EN_ROUTE', dispatchedAt: atMs };
}

/** Where the responder is aimed: the casualty, or a point of the ring round them. */
export function casualtyApproachPoint(event) {
  const i = event.approachIndex;
  return i === undefined ? event.site.position : event.site.candidates[i] ?? event.site.position;
}

/**
 * The route server will not take this asset to the point it is aimed at. While
 * the ring has points left the aim moves and the asset keeps the job; once it
 * is exhausted the asset is written off for this request and not offered again.
 */
export function noteCasualtyRefusal(event, unitId, atMs) {
  if (event.state === 'ONSCENE') return event;
  const next = event.approachIndex === undefined ? 0 : event.approachIndex + 1;
  if (next < event.site.candidates.length) return { ...event, state: 'ASSIGNED', approachIndex: next, assignedAt: atMs };
  if ((event.refusedBy ?? []).includes(unitId)) return event;
  return {
    ...event,
    state: 'ASSIGNED',
    refusedBy: [...(event.refusedBy ?? []), unitId],
    reassignments: (event.reassignments ?? 0) + 1,
    approachIndex: undefined,
    responderId: undefined,
    responderName: undefined,
    responderKind: undefined,
    assignedAt: atMs,
  };
}

/**
 * Where the responder has got to: ONSCENE once inside the handover radius,
 * otherwise the gap (to 0.1 m) and an ETA off the measured closing rate. The
 * same object comes back when the gap did not change.
 */
export function stepCasualtyEvent(event, position, atMs) {
  if (!event.responderId || event.state === 'ONSCENE' || event.state === 'REPORTED' || !position) return event;
  const gap = dist(position, event.site.position);
  const remainingM = r1(gap);
  if (gap <= event.site.handoverRadiusM) {
    return { ...event, state: 'ONSCENE', arrivedAt: atMs, remainingM: 0, etaS: undefined, standoffM: remainingM };
  }
  if (remainingM === event.remainingM) return event;
  const elapsed = event.measuredAt === undefined ? 0 : atMs - event.measuredAt;
  let ema = event.closingMpsEma;
  if (event.remainingM !== undefined && elapsed > 0 && elapsed <= CLOSING_MAX_GAP_MS) {
    const rate = (event.remainingM - remainingM) / (elapsed / 1000);
    ema = ema === undefined ? rate : ema + (rate - ema) * CLOSING_EMA_ALPHA;
  }
  const toHandover = Math.max(0, remainingM - event.site.handoverRadiusM);
  const etaS = ema !== undefined && ema >= CLOSING_MIN_MPS ? Math.round(toHandover / ema) : undefined;
  return { ...event, remainingM, closingMpsEma: ema, measuredAt: atMs, etaS };
}

/**
 * End a path `r` metres short of the person. The twin's router keeps every
 * platform its footprint clear of a figure, so a responder stops beside the
 * casualty; this route server plans to a point, and without this the robot
 * would walk onto the person it came to help.
 */
export function trimToStandoff(path, person, r) {
  const d = (p) => Math.hypot(p[0] - person.x, p[1] - person.z);
  if (path.length < 2 || d(path[0]) <= r) return path;
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (d(b) > r) {
      out.push(b);
      continue;
    }
    // The first point of this segment inside the ring: bisect for the crossing.
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2;
      if (d([a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m]) > r) lo = m;
      else hi = m;
    }
    out.push([a[0] + (b[0] - a[0]) * lo, a[1] + (b[1] - a[1]) * lo]);
    break;
  }
  return out;
}

export function formatCasualtyEta(s) {
  if (s === undefined || !Number.isFinite(s) || s < 0) return '—';
  if (s < 60) return `${Math.max(1, Math.round(s))}초`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return rest === 0 ? `${m}분` : `${m}분 ${rest}초`;
}

/** The twin's banner copy, so the field and the console read one wording. */
export function casualtyBanner(event, nominated) {
  const onscene = event.state === 'ONSCENE';
  const responder = event.responderName ?? nominated;
  const reassigned = (event.reassignments ?? 0) > 0;
  return {
    kicker: onscene ? 'KASROS · 응급의료 지원 완료' : 'KASROS · 응급의료 지원 요청',
    headline: onscene ? `${event.site.name} 환자 인계 완료 · ${event.payload.name} 전달` : `${event.site.name} 위치에 환자 ${event.patients}명 발생 · ${event.triage}`,
    detail: onscene
      ? `${responder ?? '대응 자산'}이(가) 환자 발생 지점 ${r1(event.standoffM ?? 0)} m 이내에 도달해 ${event.payload.name}(${event.payload.massKg} kg)를 인계했습니다.`
      : `${event.injury}. 이동형 로봇으로 ${event.payload.name}(${event.payload.massKg} kg)를 현장까지 수송해야 합니다.`,
    action: onscene
      ? '후속 후송 절차는 KASROS가 인수합니다'
      : event.state === 'EN_ROUTE'
        ? `${responder ?? '대응 자산'} 수송 중 · ${event.etaS === undefined ? '지형 최소경로로 이동하고 있습니다' : `현재 접근 속도로 ${formatCasualtyEta(event.etaS)} 후 도착 예정`}`
        : responder
          ? `${reassigned ? `경로 불가로 대응 자산 재지정 ${event.reassignments}회 · ` : ''}대응 자산 ${responder} · 출동을 승인하십시오`
          : reassigned
            ? `대응 가능한 자산이 모두 경로 불가입니다 · 재지정 ${event.reassignments}회 · 지형 기동 가능도를 확인하십시오`
            : '대응 가능한 이동형 로봇이 없습니다 · 충전·정비 상태를 확인하십시오',
  };
}

/**
 * The drill on the field: the soldiers are the people, the responders are
 * whatever the caller lists (the patrol quadruped, the operator's robot), and
 * the route server decides whether a responder can get there.
 *
 * `plan(kind, from, to)` returns a path [[x, z], ...] or null (`TerrainSite.missionRoute`);
 * `send(responder, path, event)` makes it go (an actor leaves its round; the operator is told).
 */
export class CasualtyDrill {
  constructor({ people, responders, plan, send, down, release }) {
    this.people = people;
    this.responders = responders;
    this.plan = plan;
    this.send = send;
    this.down = down;
    this.release = release;
    this.sequence = 0;
    this.event = null;
    this.route = null;
  }

  /** KASROS sends a request: a soldier goes down, and the console picks who goes. */
  report(atMs) {
    if (this.event) return null;
    const ev = openCasualtyEvent(this.people(), this.sequence++, atMs);
    if (!ev) return null;
    this.down(ev.site.personId);
    this.event = ev;
    this._assign(atMs);
    return this.event;
  }

  _assign(atMs) {
    const choice = selectMedicalResponder(this.responders(), this.event);
    if (choice) this.event = assignCasualtyResponder(this.event, choice, atMs);
    return choice;
  }

  /**
   * The operator authorises the move. The route server is asked for each aim
   * in turn; a refusal walks the ring, then hands the job to the next asset.
   */
  authorise(atMs) {
    const ev = this.event;
    if (!ev || ev.state !== 'ASSIGNED') return null;
    for (let guard = 0; guard < 64 && this.event.state === 'ASSIGNED'; guard++) {
      const r = this.responders().find((c) => c.id === this.event.responderId);
      if (!r) {
        if (!this._assign(atMs)) return null;
        continue;
      }
      const aim = casualtyApproachPoint(this.event);
      const path = this.plan(r.kind, r.position, aim);
      if (!path) {
        this.event = noteCasualtyRefusal(this.event, r.id, atMs);
        if (!this.event.responderId && !this._assign(atMs)) return null;
        continue;
      }
      const full = trimToStandoff([[r.position.x, r.position.z], ...path.slice(1, -1), [aim.x, aim.z]], this.event.site.position, APPROACH_RADII_M[0]);
      this.route = { responder: r.id, kind: r.kind, path: full, lengthM: full.reduce((d, p, i) => (i ? d + Math.hypot(p[0] - full[i - 1][0], p[1] - full[i - 1][1]) : 0), 0) };
      this.send(r, full, this.event);
      this.event = markCasualtyDispatched(this.event, atMs);
    }
    return this.event.state === 'EN_ROUTE' ? this.event : null;
  }

  /** Measure the responder; returns the event when its state changed. */
  step(atMs) {
    const ev = this.event;
    if (!ev || ev.state !== 'EN_ROUTE') return null;
    const r = this.responders().find((c) => c.id === ev.responderId);
    const next = stepCasualtyEvent(ev, r?.position, atMs);
    this.event = next;
    return next.state !== ev.state ? next : null;
  }

  /** The drill ends: the casualty gets up, the responder goes back to its round. */
  clear() {
    const ev = this.event;
    if (!ev) return null;
    this.release(ev.site.personId, ev.responderId);
    this.event = null;
    this.route = null;
    return ev;
  }

  /** For the frame: [state code, metres to go x10, ETA s (-1 none)], or null with no request open. */
  codes() {
    const ev = this.event;
    if (!ev) return null;
    return [STATE_CODES[ev.state], Math.round((ev.remainingM ?? 0) * 10), ev.etaS ?? -1];
  }
}
