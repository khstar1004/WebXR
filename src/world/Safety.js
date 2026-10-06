/**
 * The training area's safety envelope: where the robot must not go, what is
 * true about its safety right now, and a stop that stays stopped.
 *
 * The operations console holds this in the twin's `app/safety-envelope.ts`.
 * Ported, not reinvented:
 *  - 양평's authored keep-out set (`TRAINING_KEEPOUT_ZONES`): the EOD hazard
 *    and the live-fire lane (NO-GO), the river bank's soft ground (CAUTION)
 *    and the area-of-operations boundary (GEOFENCE, inverted: outside is the
 *    breach). Authored in the console's map percent, which is this block's own
 *    percent -- the console lays the block over its AO as a uniform scale
 *    model, and the twin's placement bundle records both (a rock at x 404.78,
 *    z 7.891 is 7.4921 / 49.7405 %) -- so the zones land here unmoved.
 *  - the conditions as a pure function of state, worst first; edges, not
 *    frames, so a breach is logged once when it starts and once when it ends;
 *    the thresholds (contact 0.45 m, collision course 2.5 m while moving, link
 *    lost under 25); the latched emergency stop that will not release into a
 *    live critical hazard; the posture (SAFE / CAUTION / UNSAFE / STOPPED).
 *
 * One authored zone is carried but off: the AO boundary. Drawn at 44 % of the
 * map round its centre, it leaves out two of this field's training bays (7 by
 * 5.8 m, 8 by 1.2 m) and the twin's own relay mast and checkpoints, so every
 * episode there would read as a critical geofence breach; the measured field
 * is the boundary here. (The authored live-fire lane also sits ~100 m west of
 * the twin's own range site work; it is kept where the twin drew it.)
 *
 * Left out, because nothing here measures them: the body conditions (fall,
 * balance, joint load and heat, motor faults), payload and grasp slip, and
 * policy confidence. The operator's own body is a person, not a modelled robot.
 *
 * Pure: no three.js, no DOM.
 */

export const COLLISION_IMMINENT_M = 2.5;
export const COLLISION_CONTACT_M = 0.45;
export const LINK_LOSS_QUALITY = 25;

export const SAFETY_CODE_LABELS = {
  COLLISION_IMMINENT: '충돌 임박',
  COLLISION: '충돌 감지',
  KEEPOUT_BREACH: '접근금지구역 진입',
  GEOFENCE_BREACH: '작전구역 이탈',
  LINK_LOSS: '통신 두절',
  E_STOP: '비상 정지',
};
const SEVERITY_ORDER = { CRITICAL: 0, WARNING: 1, INFO: 2 };
export const POSTURE_CODES = { SAFE: 0, CAUTION: 1, UNSAFE: 2, STOPPED: 3 };

/** The twin's authored 양평 keep-out set, in its map percent. */
export const TRAINING_KEEPOUT_ZONES = [
  { id: 'eod-hazard', label: 'EOD HAZARD / FOXTROT-3', korean: '폭발물 위험 구역', kind: 'NO_GO', center: { left: 72, top: 30 }, radiusPercent: 7 },
  { id: 'live-fire', label: 'LIVE FIRE LANE', korean: '실사격 통제선', kind: 'NO_GO', center: { left: 24, top: 22 }, radiusPercent: 9 },
  { id: 'river-bank', label: 'RIVER BANK / SOFT GROUND', korean: '하천 연약지반', kind: 'CAUTION', center: { left: 48, top: 82 }, radiusPercent: 11 },
  { id: 'ao-boundary', label: 'AO BOUNDARY / YANGPYEONG', korean: '작전구역 경계', kind: 'GEOFENCE', center: { left: 50, top: 50 }, radiusPercent: 44 },
];

/** The zones in the block's metres. Percent of width for the radius, as the twin measures it. */
export function zonesInFrame(bounds, zones = TRAINING_KEEPOUT_ZONES) {
  const w = bounds.maxX - bounds.minX;
  const d = bounds.maxZ - bounds.minZ;
  return zones.map((z) => ({
    id: z.id,
    label: z.label,
    korean: z.korean,
    kind: z.kind,
    x: bounds.minX + (z.center.left / 100) * w,
    z: bounds.minZ + (z.center.top / 100) * d,
    r: (z.radiusPercent / 100) * w,
    // The AO circle cuts the field's own bays and site works; see the header.
    active: z.kind !== 'GEOFENCE',
  }));
}

/** Distance to each active zone's edge, metres (negative = inside); a geofence is breached outside. */
export function evaluateZones(zones, p) {
  return zones
    .filter((z) => z.active)
    .map((z) => {
      const margin = Math.hypot(p.x - z.x, p.z - z.z) - z.r;
      return { zone: z, marginM: margin, inside: z.kind === 'GEOFENCE' ? margin > 0 : margin < 0 };
    })
    .sort((a, b) => a.marginM - b.marginM);
}

/**
 * Every hazard true this instant, worst first.
 * @param {{speedMps:number, obstacleDistanceM:number, obstacleSource:string, linkQuality:number, breaches:Array, emergencyStop:object}} s
 */
export function detectSafetyConditions(s) {
  const out = [];
  const speed = Math.abs(s.speedMps || 0);
  const obstacle = Number.isFinite(s.obstacleDistanceM) ? s.obstacleDistanceM : Infinity;
  if (s.emergencyStop?.engaged) out.push({ code: 'E_STOP', severity: 'CRITICAL', korean: SAFETY_CODE_LABELS.E_STOP, detail: `${s.emergencyStop.reason || '운용자 비상 정지'} · 해제 전까지 모든 기동 명령이 차단됩니다`, source: s.emergencyStop.source || 'OPERATOR' });
  if (obstacle <= COLLISION_CONTACT_M) out.push({ code: 'COLLISION', severity: 'CRITICAL', korean: SAFETY_CODE_LABELS.COLLISION, detail: `접촉 거리 ${obstacle.toFixed(2)} m · ${s.obstacleSource}`, source: 'PERCEPTION' });
  else if (obstacle <= COLLISION_IMMINENT_M && speed > 0.1) out.push({ code: 'COLLISION_IMMINENT', severity: 'WARNING', korean: SAFETY_CODE_LABELS.COLLISION_IMMINENT, detail: `전방 ${obstacle.toFixed(1)} m · 접근 속도 ${speed.toFixed(1)} m/s · ${s.obstacleSource}`, source: 'PERCEPTION' });
  for (const b of s.breaches || []) {
    if (!b.inside) continue;
    const geo = b.zone.kind === 'GEOFENCE';
    out.push({
      code: geo ? 'GEOFENCE_BREACH' : 'KEEPOUT_BREACH',
      severity: b.zone.kind === 'CAUTION' ? 'WARNING' : 'CRITICAL',
      korean: geo ? SAFETY_CODE_LABELS.GEOFENCE_BREACH : SAFETY_CODE_LABELS.KEEPOUT_BREACH,
      detail: `${b.zone.korean} · 경계 ${Math.abs(b.marginM).toFixed(1)} m ${geo ? '이탈' : '침범'}`,
      source: 'GEOFENCE',
      zone: b.zone.id,
    });
  }
  if (s.linkQuality < LINK_LOSS_QUALITY) out.push({ code: 'LINK_LOSS', severity: 'CRITICAL', korean: SAFETY_CODE_LABELS.LINK_LOSS, detail: `링크 ${Math.round(s.linkQuality)}% · lost-link 정책에 따라 정지 유지`, source: 'LINK' });
  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

/** Edges: what appeared and what went away. Keyed by code and zone, so two zones are two conditions. */
export function diffSafetyConditions(previousKeys, current) {
  const key = (c) => (c.zone ? `${c.code}:${c.zone}` : c.code);
  const keys = current.map(key);
  const prev = new Set(previousKeys);
  const now = new Set(keys);
  return { raised: current.filter((c) => !prev.has(key(c))), cleared: previousKeys.filter((k) => !now.has(k)), keys };
}

export const createEmergencyStop = () => ({ engaged: false, latched: false, source: 'NONE', reason: '', count: 0 });

export function engageEmergencyStop(st, { source = 'OPERATOR', reason = '' } = {}) {
  if (st.engaged) return st;
  return { engaged: true, latched: true, source, reason, count: st.count + 1 };
}

/** Release a latched stop -- refused while any other critical condition is still true. */
export function clearEmergencyStop(st, blocking) {
  if (!st.engaged) return { state: st, cleared: false, reason: '비상 정지 상태가 아닙니다' };
  const live = blocking.filter((c) => c.severity === 'CRITICAL' && c.code !== 'E_STOP');
  if (live.length) return { state: st, cleared: false, reason: `${live[0].korean} 해소 후 해제할 수 있습니다` };
  return { state: { ...st, engaged: false, latched: false, source: 'NONE', reason: '' }, cleared: true, reason: '비상 정지를 해제했습니다' };
}

export function safetyPosture(conditions, estop) {
  const critical = conditions.filter((c) => c.severity === 'CRITICAL' && c.code !== 'E_STOP').length;
  const warning = conditions.filter((c) => c.severity === 'WARNING').length;
  if (estop?.engaged) return { level: 'STOPPED', korean: '비상 정지', critical, warning, motionInhibited: true };
  if (critical) return { level: 'UNSAFE', korean: '위험 · 기동 제한', critical, warning, motionInhibited: true };
  if (warning) return { level: 'CAUTION', korean: '주의', critical, warning, motionInhibited: false };
  return { level: 'SAFE', korean: '정상', critical, warning, motionInhibited: false };
}

/**
 * The operator's robot's envelope over a session: feed it state, get the
 * edges to log; it keeps the latch and the posture.
 */
export class SafetyMonitor {
  constructor(zones) {
    this.zones = zones;
    this.estop = createEmergencyStop();
    this.keys = [];
    this.conditions = [];
    this.posture = safetyPosture([], this.estop);
  }

  /** @returns {{raised:Array, cleared:string[]}} */
  step({ x, z, speedMps, obstacleDistanceM, obstacleSource = '', linkQuality = 100 }) {
    const breaches = evaluateZones(this.zones, { x, z });
    this.breaches = breaches;
    this.conditions = detectSafetyConditions({ speedMps, obstacleDistanceM, obstacleSource, linkQuality, breaches, emergencyStop: this.estop });
    const d = diffSafetyConditions(this.keys, this.conditions);
    this.keys = d.keys;
    this.posture = safetyPosture(this.conditions, this.estop);
    return d;
  }

  engage(reason = '운용자 비상 정지', source = 'OPERATOR') {
    const before = this.estop.engaged;
    this.estop = engageEmergencyStop(this.estop, { source, reason });
    return !before && this.estop.engaged;
  }

  release() {
    const r = clearEmergencyStop(this.estop, this.conditions);
    this.estop = r.state;
    return r;
  }

  /** For the frame: [posture code, critical count, warning count, nearest zone margin m x10 (-1 none), e-stop count]. */
  codes() {
    const near = this.breaches?.find((b) => b.zone.kind !== 'GEOFENCE');
    return [POSTURE_CODES[this.posture.level], this.posture.critical, this.posture.warning, near ? Math.round(near.marginM * 10) : -1, this.estop.count];
  }
}
